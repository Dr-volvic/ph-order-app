/**
 * PH Order App - GAS Web App API (Stage 4)
 *
 * Script Properties required (never committed to GitHub):
 *   APP_SHEET_ID      : App database spreadsheet ID
 *   SKU_SHEET_ID      : PRE-ORDERS copy spreadsheet ID (read-only, SKU_COPY tab)
 *   PIN_SHEET_ID      : MASTER_OF_SCHEDULE spreadsheet ID (read-only, 暗証番号 tab)
 *   EMPLOYEE_SHEET_ID : 社員名簿 spreadsheet ID (read-only, 社員名簿 tab)
 *   TOKEN_SECRET      : Auto-generated HMAC secret if missing
 */

var TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
var MAX_PIN_FAILS = 5;
var PIN_LOCK_SEC = 15 * 60; // 15 minutes

function doGet(e) {
  if (e && e.parameter && e.parameter.mode === 'planb') {
    return HtmlService.createHtmlOutputFromFile('PlanB_Index')
      .setTitle('PH Order App - Plan B')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return jsonOutput_({
    ok: true,
    message: 'PH Order App GAS Web App is running (Stage 4).'
  });
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);
    return jsonOutput_(handleAction_(payload));
  } catch (err) {
    return jsonOutput_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function handleAction_(payload) {
  var startMs = Date.now();
  var action = payload && payload.action ? String(payload.action) : '';

  if (action === 'ping') {
    return {
      ok: true,
      action: 'ping',
      message: 'pong',
      serverTimeMs: Date.now() - startMs
    };
  }

  if (action === 'login') {
    return handleLogin_(payload, startMs);
  }

  var user = verifyToken_(payload.token);
  if (!user) {
    return {
      ok: false,
      authError: true,
      error: 'Session expired or invalid. Please log in again.',
      serverTimeMs: Date.now() - startMs
    };
  }

  if (action === 'init') {
    return handleInit_(payload, user, startMs);
  }

  if (action === 'submitOrders') {
    return handleSubmitOrders_(payload, user, startMs);
  }

  return {
    ok: false,
    error: 'Unknown action: ' + action,
    serverTimeMs: Date.now() - startMs
  };
}

// ---------- Authentication ----------

function handleLogin_(payload, startMs) {
  var empRaw = String(payload.employeeId || '').trim();
  var pin = String(payload.pin || '').trim();
  var emp = normEmp_(empRaw);

  if (!emp || !pin) {
    return { ok: false, error: 'Employee ID and PIN are required.', serverTimeMs: Date.now() - startMs };
  }

  var cache = CacheService.getScriptCache();
  var lockKey = 'PIN_LOCK_' + emp;
  var failKey = 'PIN_FAIL_' + emp;
  if (cache.get(lockKey)) {
    return {
      ok: false,
      error: 'Too many failed PIN attempts. Locked for 15 minutes.',
      serverTimeMs: Date.now() - startMs
    };
  }

  var auth = authenticateUser_(emp, pin);
  if (!auth.ok) {
    var fails = Number(cache.get(failKey) || 0) + 1;
    if (fails >= MAX_PIN_FAILS) {
      cache.put(lockKey, '1', PIN_LOCK_SEC);
      cache.remove(failKey);
      return {
        ok: false,
        error: 'Too many failed PIN attempts. Locked for 15 minutes.',
        serverTimeMs: Date.now() - startMs
      };
    }
    cache.put(failKey, String(fails), PIN_LOCK_SEC);
    return {
      ok: false,
      error: auth.error || 'Invalid Employee ID or PIN.',
      serverTimeMs: Date.now() - startMs
    };
  }

  cache.remove(failKey);
  var user = auth.user;
  var token = issueToken_(user);
  appendHistory_(user.empId, 'LOGIN', user.site, '', user.role);

  return {
    ok: true,
    action: 'login',
    token: token,
    user: user,
    serverTimeMs: Date.now() - startMs
  };
}

function authenticateUser_(emp, pin) {
  var appUser = findAppUser_(emp);
  if (appUser && !appUser.active) {
    return { ok: false, error: 'This user account is disabled.' };
  }

  // If app user has a dedicated PIN hash in 利用者 sheet, verify against it
  if (appUser && appUser.pinHash && appUser.pinHash !== '共通PIN連携') {
    if (hashPin_(emp, pin) !== appUser.pinHash && appUser.pinHash !== pin) {
      return { ok: false, error: 'Invalid Employee ID or PIN.' };
    }
    return {
      ok: true,
      user: {
        empId: appUser.empId,
        name: appUser.name,
        site: appUser.site || 'PH',
        role: appUser.role || 'PH_ADMIN'
      }
    };
  }

  // Otherwise verify against 社員名簿 + MASTER_OF_SCHEDULE (暗証番号)
  var empName = findEmployeeName_(emp);
  if (!empName) {
    return { ok: false, error: 'Employee ID not found or inactive.' };
  }
  var expectedPin = findMasterPin_(emp);
  if (!expectedPin || expectedPin !== pin) {
    return { ok: false, error: 'Invalid Employee ID or PIN.' };
  }

  return {
    ok: true,
    user: {
      empId: empRawPad_(emp),
      name: (appUser && appUser.name) || empName,
      site: (appUser && appUser.site) || 'JP',
      role: (appUser && appUser.role) || 'JP_INPUT'
    }
  };
}

function findAppUser_(emp) {
  var sh = appSheet_('利用者');
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return null;
  var vals = sh.getRange(2, 1, lastRow - 1, 6).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (normEmp_(r[0]) === emp) {
      var activeStr = String(r[5] || '').trim().toUpperCase();
      var isActive = activeStr === '' || activeStr === 'TRUE' || activeStr === '1' || activeStr === '有効';
      return {
        empId: String(r[0]).trim(),
        name: String(r[1] || '').trim(),
        site: String(r[2] || '').trim(),
        role: String(r[3] || '').trim(),
        pinHash: String(r[4] || '').trim(),
        active: isActive
      };
    }
  }
  return null;
}

function findEmployeeName_(emp) {
  var empSheetId = getProp_('EMPLOYEE_SHEET_ID', false);
  if (!empSheetId) return null;
  var ss = SpreadsheetApp.openById(empSheetId);
  var sh = ss.getSheetByName('社員名簿');
  if (!sh || sh.getLastRow() < 2) return null;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).toUpperCase() === 'TRUE' && normEmp_(vals[i][1]) === emp) {
      return String(vals[i][2] || '').trim();
    }
  }
  return null;
}

function findMasterPin_(emp) {
  var pinSheetId = getProp_('PIN_SHEET_ID', false);
  if (!pinSheetId) return null;
  var ss = SpreadsheetApp.openById(pinSheetId);
  var sh = ss.getSheetByName('暗証番号');
  if (!sh || sh.getLastRow() < 2) return null;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (normEmp_(vals[i][0]) === emp) {
      return String(vals[i][1] || '').trim();
    }
  }
  return null;
}

// ---------- Init & Data Read ----------

function handleInit_(payload, user, startMs) {
  var masterData = readSkuMaster_();
  var clientVer = String(payload.masterVersion || '');
  var sendSkus = clientVer !== masterData.version;

  var containers = readContainers_();
  var summary = buildContainerSummary_();

  return {
    ok: true,
    action: 'init',
    user: user,
    masterVersion: masterData.version,
    skus: sendSkus ? masterData.skus : null,
    containers: containers,
    containerItems: summary,
    serverTimeMs: Date.now() - startMs
  };
}

function readSkuMaster_() {
  var skuSheetId = getProp_('SKU_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(skuSheetId);
  var sh = ss.getSheetByName('SKU_COPY');
  if (!sh) throw new Error('SKU_COPY sheet not found.');
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 2) return { version: 'empty', skus: [] };

  var vals = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var headers = vals[0].map(function (h) {
    return String(h || '').trim().toUpperCase().replace(/\s+/g, '');
  });

  var colSku = findHeaderIdx_(headers, ['CODE(SKU)', 'CODE', 'SKU']);
  var colBrand = findHeaderIdx_(headers, ['BRANDNAME', 'BRAND']);
  var colModel = findHeaderIdx_(headers, ['MODEL']);
  var colParts = findHeaderIdx_(headers, ['PATSNAME', 'PARTSNAME', 'PARTNAME']);
  var colMat = findHeaderIdx_(headers, ['MATERIAL']);

  if (colSku < 0) throw new Error('CODE(SKU) column not found in SKU_COPY.');

  var skus = [];
  for (var i = 1; i < vals.length; i++) {
    var row = vals[i];
    var sku = String(row[colSku] || '').trim();
    if (!sku) continue;
    skus.push({
      sku: sku,
      brand: colBrand >= 0 ? String(row[colBrand] || '').trim() : '',
      model: colModel >= 0 ? String(row[colModel] || '').trim() : '',
      parts: colParts >= 0 ? String(row[colParts] || '').trim() : '',
      material: colMat >= 0 ? String(row[colMat] || '').trim() : ''
    });
  }

  var ver = skus.length + '_' + (skus[0] ? skus[0].sku : '') + '_' + (skus[skus.length - 1] ? skus[skus.length - 1].sku : '');
  return { version: ver, skus: skus };
}

function readContainers_() {
  var sh = appSheet_('コンテナ');
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var vals = sh.getRange(2, 1, lastRow - 1, 7).getDisplayValues();
  var list = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var id = String(r[0] || '').trim();
    if (!id) continue;
    list.push({
      id: id,
      status: String(r[1] || '').trim(),
      closeDate: String(r[2] || '').trim(),
      shipDate: String(r[3] || '').trim(),
      arriveDate: String(r[4] || '').trim()
    });
  }
  return list;
}

function buildContainerSummary_() {
  var map = {}; // key: containerId + '||' + sku

  // 1. Orders (注文明細)
  var ordSh = appSheet_('注文明細');
  var ordLast = ordSh.getLastRow();
  if (ordLast >= 2) {
    var ordVals = ordSh.getRange(2, 1, ordLast - 1, 9).getDisplayValues();
    for (var i = 0; i < ordVals.length; i++) {
      var r = ordVals[i];
      var cId = String(r[2] || '').trim();
      var sku = String(r[3] || '').trim();
      var delta = Number(r[4] || 0);
      if (!cId || !sku || isNaN(delta)) continue;
      var key = cId + '||' + sku;
      if (!map[key]) map[key] = { containerId: cId, sku: sku, orderQty: 0, actualQty: 0 };
      map[key].orderQty += delta;
    }
  }

  // 2. Actuals (実績)
  var actSh = appSheet_('実績');
  var actLast = actSh.getLastRow();
  if (actLast >= 2) {
    var actVals = actSh.getRange(2, 1, actLast - 1, 9).getDisplayValues();
    for (var j = 0; j < actVals.length; j++) {
      var ar = actVals[j];
      var acId = String(ar[1] || '').trim();
      var asku = String(ar[2] || '').trim();
      var qty = Number(ar[3] || 0);
      if (!acId || !asku || isNaN(qty)) continue;
      var akey = acId + '||' + asku;
      if (!map[akey]) map[akey] = { containerId: acId, sku: asku, orderQty: 0, actualQty: 0 };
      map[akey].actualQty += qty;
    }
  }

  return Object.keys(map).map(function (k) {
    var item = map[k];
    item.diff = item.actualQty - item.orderQty;
    return item;
  });
}

// ---------- Order Submission ----------

function handleSubmitOrders_(payload, user, startMs) {
  if (user.role !== 'JP_INPUT' && user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Permission denied for order entry.', serverTimeMs: Date.now() - startMs };
  }

  var submissionId = String(payload.submissionId || '').trim();
  var items = Array.isArray(payload.items) ? payload.items : [];
  if (!submissionId || items.length === 0) {
    return { ok: false, error: 'submissionId and items are required.', serverTimeMs: Date.now() - startMs };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var ordSh = appSheet_('注文明細');

    // Duplicate submission check by submissionId (送信番号 = col 9)
    var ordLast = ordSh.getLastRow();
    if (ordLast >= 2) {
      var subCol = ordSh.getRange(2, 9, ordLast - 1, 1).getDisplayValues();
      for (var s = 0; s < subCol.length; s++) {
        if (String(subCol[s][0] || '').trim() === submissionId) {
          return {
            ok: true,
            duplicate: true,
            addedCount: 0,
            submissionId: submissionId,
            containerItems: buildContainerSummary_(),
            serverTimeMs: Date.now() - startMs
          };
        }
      }
    }

    var containers = readContainers_();
    var containerMap = {};
    containers.forEach(function (c) { containerMap[c.id] = c; });

    var nowIso = new Date().toISOString();
    var rowsToAppend = [];

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var cId = String(it.containerId || '').trim();
      var sku = String(it.sku || '').trim();
      var qty = Number(it.qty);

      if (!cId || !sku || !Number.isInteger(qty) || qty < 1) {
        return { ok: false, error: 'Invalid item at index ' + i, serverTimeMs: Date.now() - startMs };
      }

      var c = containerMap[cId];
      if (!c) {
        return { ok: false, error: 'Container not found: ' + cId, serverTimeMs: Date.now() - startMs };
      }
      if (c.status !== '受付中') {
        return { ok: false, error: 'Container ' + cId + ' is not open (' + c.status + ').', serverTimeMs: Date.now() - startMs };
      }

      var detailId = 'ORD-' + Utilities.getUuid().slice(0, 8).toUpperCase();
      rowsToAppend.push([detailId, detailId, cId, sku, qty, '新規', user.empId, nowIso, submissionId]);
    }

    ordSh.getRange(ordSh.getLastRow() + 1, 1, rowsToAppend.length, 9).setValues(rowsToAppend);

    return {
      ok: true,
      action: 'submitOrders',
      addedCount: rowsToAppend.length,
      submissionId: submissionId,
      containerItems: buildContainerSummary_(),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Helpers ----------

function appSheet_(name) {
  var id = getProp_('APP_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('Sheet not found: ' + name);
  return sh;
}

function appendHistory_(empId, op, target, beforeVal, afterVal) {
  try {
    var sh = appSheet_('操作履歴');
    sh.appendRow([new Date().toISOString(), empId, op, target, beforeVal, afterVal]);
  } catch (e) {
    // Non-blocking
  }
}

function getProp_(key, required) {
  var val = PropertiesService.getScriptProperties().getProperty(key);
  if (required && !val) throw new Error('Script Property missing: ' + key);
  return val;
}

function normEmp_(s) {
  s = String(s || '').trim();
  return /^\d+$/.test(s) ? String(Number(s)) : s;
}

function empRawPad_(emp) {
  return /^\d+$/.test(emp) && emp.length < 4 ? ('0000' + emp).slice(-4) : emp;
}

function hashPin_(emp, pin) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, emp + ':' + pin);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function findHeaderIdx_(headers, candidates) {
  for (var c = 0; c < candidates.length; c++) {
    var idx = headers.indexOf(candidates[c]);
    if (idx >= 0) return idx;
  }
  return -1;
}

function getTokenSecret_() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('TOKEN_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty('TOKEN_SECRET', secret);
  }
  return secret;
}

function issueToken_(user) {
  var payloadObj = {
    empId: user.empId,
    name: user.name,
    site: user.site,
    role: user.role,
    exp: Date.now() + TOKEN_TTL_MS
  };
  var body = Utilities.base64EncodeWebSafe(JSON.stringify(payloadObj), Utilities.Charset.UTF_8);
  var sigBytes = Utilities.computeHmacSha256Signature(body, getTokenSecret_());
  var sig = Utilities.base64EncodeWebSafe(sigBytes);
  return body + '.' + sig;
}

function verifyToken_(token) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var body = parts[0];
  var sig = parts[1];
  var expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(body, getTokenSecret_())
  );
  if (sig !== expectedSig) return null;
  try {
    var json = Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString('UTF-8');
    var obj = JSON.parse(json);
    if (!obj || !obj.exp || Date.now() > obj.exp) return null;
    return obj;
  } catch (e) {
    return null;
  }
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
