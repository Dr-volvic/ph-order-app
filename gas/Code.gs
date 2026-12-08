/**
 * PH Order App - GAS Web App API (Stage 5)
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
var SHELF_LOCK_TTL_MS = 60 * 60 * 1000; // 60 minutes
var APPROVAL_DUE_MS = 24 * 60 * 60 * 1000; // 24 hours

function doGet(e) {
  if (e && e.parameter && e.parameter.mode === 'planb') {
    return HtmlService.createHtmlOutputFromFile('PlanB_Index')
      .setTitle('PH Order App - Plan B')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return jsonOutput_({
    ok: true,
    message: 'PH Order App GAS Web App is running (Stage 5).'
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
  if (action === 'modifyOrder') {
    return handleModifyOrder_(payload, user, startMs);
  }
  if (action === 'submitActuals') {
    return handleSubmitActuals_(payload, user, startMs);
  }
  if (action === 'submitAdjustment') {
    return handleSubmitAdjustment_(payload, user, startMs);
  }
  if (action === 'approveAdjustment' || action === 'rejectAdjustment' || action === 'escalateApproval') {
    return handleApprovalAction_(action, payload, user, startMs);
  }
  if (action === 'toggleShelfLock') {
    return handleToggleShelfLock_(payload, user, startMs);
  }
  if (action === 'manageContainer') {
    return handleManageContainer_(payload, user, startMs);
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
  var stateData = buildAppState_(payload.lastSeenAt || '');

  return {
    ok: true,
    action: 'init',
    user: user,
    masterVersion: masterData.version,
    skus: sendSkus ? masterData.skus : null,
    containers: stateData.containers,
    containerItems: stateData.containerItems,
    orders: stateData.orders,
    actuals: stateData.actuals,
    adjustments: stateData.adjustments,
    approvals: stateData.approvals,
    locks: stateData.locks,
    alerts: stateData.alerts,
    changesSinceCount: stateData.changesSinceCount,
    serverNow: new Date().toISOString(),
    serverTimeMs: Date.now() - startMs
  };
}

function buildAppState_(lastSeenAt) {
  var containers = readContainers_();
  var containerMap = {};
  containers.forEach(function (c) { containerMap[c.id] = c; });

  var userNameMap = buildUserNameMap_();
  var map = {}; // key: containerId + '||' + sku

  function ensureEntry(cId, sku) {
    var key = cId + '||' + sku;
    if (!map[key]) {
      map[key] = {
        containerId: cId,
        sku: sku,
        orderQty: 0,
        actualQty: 0,
        adjustQty: 0,
        diff: 0,
        hasIncrease: false,
        hasDecrease: false,
        hasWarning: false,
        lastModifiedAt: ''
      };
    }
    return map[key];
  }

  // 1. Orders (注文明細)
  var orders = [];
  var ordChangeCounts = {};
  var ordSh = appSheet_('注文明細');
  var ordLast = ordSh.getLastRow();
  if (ordLast >= 2) {
    var ordVals = ordSh.getRange(2, 1, ordLast - 1, 9).getDisplayValues();
    for (var i = 0; i < ordVals.length; i++) {
      var r = ordVals[i];
      var detailId = String(r[0] || '').trim();
      var origId = String(r[1] || '').trim();
      var cId = String(r[2] || '').trim();
      var sku = String(r[3] || '').trim();
      var delta = Number(r[4] || 0);
      var typ = String(r[5] || '').trim();
      var empId = String(r[6] || '').trim();
      var createdAt = String(r[7] || '').trim();
      if (!cId || !sku || isNaN(delta)) continue;

      var entry = ensureEntry(cId, sku);
      entry.orderQty += delta;
      if (typ === '修正' || typ === '取消' || typ === '締め後修正') {
        if (delta > 0) entry.hasIncrease = true;
        if (delta < 0) entry.hasDecrease = true;
        if (typ === '締め後修正') entry.hasWarning = true;
        var k = cId + '||' + sku;
        ordChangeCounts[k] = (ordChangeCounts[k] || 0) + 1;
        if (ordChangeCounts[k] >= 2) entry.hasWarning = true;
      }
      if (!entry.lastModifiedAt || createdAt > entry.lastModifiedAt) {
        entry.lastModifiedAt = createdAt;
      }

      orders.push({
        detailId: detailId,
        origId: origId,
        containerId: cId,
        sku: sku,
        qty: delta,
        type: typ,
        empId: empId,
        empName: userNameMap[normEmp_(empId)] || empId,
        createdAt: createdAt
      });
    }
  }

  // 2. Actuals (実績)
  var actuals = [];
  var actSh = appSheet_('実績');
  var actLast = actSh.getLastRow();
  if (actLast >= 2) {
    var actVals = actSh.getRange(2, 1, actLast - 1, 9).getDisplayValues();
    for (var j = 0; j < actVals.length; j++) {
      var ar = actVals[j];
      var actId = String(ar[0] || '').trim();
      var acId = String(ar[1] || '').trim();
      var asku = String(ar[2] || '').trim();
      var qty = Number(ar[3] || 0);
      var aEmp = String(ar[4] || '').trim();
      var confBy = String(ar[5] || '').trim();
      var confAt = String(ar[6] || '').trim();
      var aCreated = String(ar[7] || '').trim();
      if (!acId || !asku || isNaN(qty)) continue;

      var aentry = ensureEntry(acId, asku);
      aentry.actualQty += qty;
      if (!aentry.lastModifiedAt || aCreated > aentry.lastModifiedAt) {
        aentry.lastModifiedAt = aCreated;
      }

      actuals.push({
        actualId: actId,
        containerId: acId,
        sku: asku,
        qty: qty,
        empId: aEmp,
        empName: userNameMap[normEmp_(aEmp)] || aEmp,
        confirmedBy: confBy,
        confirmedAt: confAt,
        createdAt: aCreated
      });
    }
  }

  // 3. Adjustments (棚卸し調整)
  var adjustments = [];
  var adjSh = appSheet_('棚卸し調整');
  var adjLast = adjSh.getLastRow();
  if (adjLast >= 2) {
    var adjVals = adjSh.getRange(2, 1, adjLast - 1, 7).getDisplayValues();
    for (var a = 0; a < adjVals.length; a++) {
      var jr = adjVals[a];
      var adjId = String(jr[0] || '').trim();
      var jsku = String(jr[1] || '').trim();
      var jcId = String(jr[2] || '').trim();
      var jqty = Number(jr[3] || 0);
      var jreason = String(jr[4] || '').trim();
      var jemp = String(jr[5] || '').trim();
      var jcreated = String(jr[6] || '').trim();
      if (!jsku || isNaN(jqty)) continue;

      if (jcId) {
        var jentry = ensureEntry(jcId, jsku);
        jentry.adjustQty += jqty;
        if (!jentry.lastModifiedAt || jcreated > jentry.lastModifiedAt) {
          jentry.lastModifiedAt = jcreated;
        }
      }

      adjustments.push({
        adjId: adjId,
        sku: jsku,
        containerId: jcId,
        qty: jqty,
        reason: jreason,
        empId: jemp,
        empName: userNameMap[normEmp_(jemp)] || jemp,
        createdAt: jcreated
      });
    }
  }

  var containerItems = Object.keys(map).map(function (k) {
    var item = map[k];
    item.diff = (item.actualQty + item.adjustQty) - item.orderQty;
    return item;
  });

  // 4. Approvals & Shelf Locks
  var approvals = readApprovals_(userNameMap);
  var locks = readActiveLocks_(userNameMap);

  // 5. Alerts (corrections, multiple edits, post-close changes) & changesSinceCount
  var alerts = [];
  var changesSinceCount = 0;
  orders.forEach(function (o) {
    if (lastSeenAt && o.createdAt > lastSeenAt) changesSinceCount += 1;
    if (o.type === '修正' || o.type === '取消' || o.type === '締め後修正') {
      alerts.push({
        kind: o.type,
        containerId: o.containerId,
        sku: o.sku,
        qty: o.qty,
        empId: o.empId,
        empName: o.empName,
        createdAt: o.createdAt
      });
    }
  });
  adjustments.forEach(function (aj) {
    if (lastSeenAt && aj.createdAt > lastSeenAt) changesSinceCount += 1;
  });
  alerts.sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); });

  return {
    containers: containers,
    containerItems: containerItems,
    orders: orders.slice(-300),
    actuals: actuals.slice(-300),
    adjustments: adjustments.slice(-300),
    approvals: approvals,
    locks: locks,
    alerts: alerts.slice(0, 50),
    changesSinceCount: changesSinceCount
  };
}

function buildUserNameMap_() {
  var map = {};
  try {
    var sh = appSheet_('利用者');
    var lastRow = sh.getLastRow();
    if (lastRow >= 2) {
      var vals = sh.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
      vals.forEach(function (r) {
        var k = normEmp_(r[0]);
        if (k && r[1]) map[k] = String(r[1]).trim();
      });
    }
  } catch (e) {
    // Non-blocking
  }
  return map;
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

// ---------- Order Submission & Modification ----------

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

    if (hasSubmissionId_(ordSh, 9, submissionId)) {
      return {
        ok: true,
        duplicate: true,
        addedCount: 0,
        submissionId: submissionId,
        state: buildAppState_(''),
        serverTimeMs: Date.now() - startMs
      };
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
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

function handleModifyOrder_(payload, user, startMs) {
  if (user.role !== 'JP_INPUT' && user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Permission denied.', serverTimeMs: Date.now() - startMs };
  }

  var cId = String(payload.containerId || '').trim();
  var sku = String(payload.sku || '').trim();
  var delta = Number(payload.delta);
  var reason = String(payload.reason || '').trim();
  var submissionId = String(payload.submissionId || '').trim();
  var isCancel = Boolean(payload.isCancel);
  var force = Boolean(payload.force);

  if (!cId || !sku || !Number.isInteger(delta) || delta === 0 || !submissionId) {
    return { ok: false, error: 'Invalid modification parameters.', serverTimeMs: Date.now() - startMs };
  }
  if (!reason) {
    return { ok: false, error: 'Reason is required for order modification.', serverTimeMs: Date.now() - startMs };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var ordSh = appSheet_('注文明細');
    if (hasSubmissionId_(ordSh, 9, submissionId)) {
      return { ok: true, duplicate: true, state: buildAppState_(''), serverTimeMs: Date.now() - startMs };
    }

    var c = findContainer_(cId);
    if (!c) return { ok: false, error: 'Container not found: ' + cId, serverTimeMs: Date.now() - startMs };
    if (c.status === '出港済み') {
      return { ok: false, error: 'Shipped container cannot be modified.', serverTimeMs: Date.now() - startMs };
    }
    if (c.status === '締め済み' && user.role !== 'JP_ADMIN') {
      return { ok: false, error: 'Only JP_ADMIN can modify closed containers.', serverTimeMs: Date.now() - startMs };
    }

    // Check current order qty and ownership for JP_INPUT
    var curStats = getOrderStatsForSku_(ordSh, cId, sku);
    if (c.status === '受付中' && user.role === 'JP_INPUT') {
      if (!curStats.owners[normEmp_(user.empId)]) {
        return { ok: false, error: 'JP_INPUT can only modify own orders.', serverTimeMs: Date.now() - startMs };
      }
    }

    if (!force && payload.expectedOrderQty !== undefined && Number(payload.expectedOrderQty) !== curStats.orderQty) {
      return {
        ok: false,
        conflict: true,
        currentQty: curStats.orderQty,
        error: 'Order qty changed on server (now ' + curStats.orderQty + '). Confirm before retrying.',
        serverTimeMs: Date.now() - startMs
      };
    }

    if (curStats.orderQty + delta < 0) {
      return {
        ok: false,
        error: 'Resulting order quantity cannot be negative (current: ' + curStats.orderQty + ').',
        serverTimeMs: Date.now() - startMs
      };
    }

    var typ = c.status === '締め済み' ? '締め後修正' : (isCancel || curStats.orderQty + delta === 0 ? '取消' : '修正');
    var detailId = 'ORD-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    var origId = curStats.firstOrderId || detailId;
    var nowIso = new Date().toISOString();

    ordSh.appendRow([detailId, origId, cId, sku, delta, typ, user.empId, nowIso, submissionId]);
    appendHistory_(user.empId, 'ORDER_' + typ, cId + '/' + sku, String(curStats.orderQty), String(curStats.orderQty + delta) + ' (' + reason + ')');

    return {
      ok: true,
      action: 'modifyOrder',
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Actuals Input (Philippines / Admin) ----------

function handleSubmitActuals_(payload, user, startMs) {
  if (user.role !== 'PH_ADMIN' && user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Permission denied for actuals input.', serverTimeMs: Date.now() - startMs };
  }

  var submissionId = String(payload.submissionId || '').trim();
  var items = Array.isArray(payload.items) ? payload.items : [];
  var force = Boolean(payload.force);
  if (!submissionId || items.length === 0) {
    return { ok: false, error: 'submissionId and items are required.', serverTimeMs: Date.now() - startMs };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var actSh = appSheet_('実績');
    // Use box/submission col 9 for idempotency on actuals
    if (hasSubmissionId_(actSh, 9, submissionId)) {
      return { ok: true, duplicate: true, state: buildAppState_(''), serverTimeMs: Date.now() - startMs };
    }

    var containers = readContainers_();
    var containerMap = {};
    containers.forEach(function (c) { containerMap[c.id] = c; });

    var activeLocks = readActiveLocks_({});
    var currentState = buildAppState_('');
    var actualMap = {};
    currentState.containerItems.forEach(function (ci) {
      actualMap[ci.containerId + '||' + ci.sku] = ci.actualQty;
    });

    var nowIso = new Date().toISOString();
    var rowsToAppend = [];

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var cId = String(it.containerId || '').trim();
      var sku = String(it.sku || '').trim();
      var qty = Number(it.qty);

      if (!cId || !sku || !Number.isInteger(qty) || qty === 0) {
        return { ok: false, error: 'Invalid actuals item at index ' + i, serverTimeMs: Date.now() - startMs };
      }

      var c = containerMap[cId];
      if (!c) return { ok: false, error: 'Container not found: ' + cId, serverTimeMs: Date.now() - startMs };
      if (c.status !== '締め済み') {
        return { ok: false, error: 'Actuals can only be entered for closed (締め済み) containers.', serverTimeMs: Date.now() - startMs };
      }

      var lockOwner = findBlockingLock_(activeLocks, cId, sku, user.empId);
      if (lockOwner) {
        return { ok: false, error: 'Shelf locked by ' + lockOwner.empName + ' (' + lockOwner.targetKey + ').', serverTimeMs: Date.now() - startMs };
      }

      var curActual = actualMap[cId + '||' + sku] || 0;
      if (!force && it.expectedActualQty !== undefined && Number(it.expectedActualQty) !== curActual) {
        return {
          ok: false,
          conflict: true,
          currentQty: curActual,
          error: 'Actual qty for ' + sku + ' changed on server (now ' + curActual + '). Please review.',
          serverTimeMs: Date.now() - startMs
        };
      }

      if (curActual + qty < 0) {
        return { ok: false, error: 'Actual qty cannot become negative for ' + sku, serverTimeMs: Date.now() - startMs };
      }

      var actId = 'ACT-' + Utilities.getUuid().slice(0, 8).toUpperCase();
      rowsToAppend.push([actId, cId, sku, qty, user.empId, user.empId, nowIso, nowIso, submissionId]);
    }

    actSh.getRange(actSh.getLastRow() + 1, 1, rowsToAppend.length, 9).setValues(rowsToAppend);
    appendHistory_(user.empId, 'ACTUAL_INPUT', items[0].containerId, '', rowsToAppend.length + ' items');

    return {
      ok: true,
      action: 'submitActuals',
      addedCount: rowsToAppend.length,
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Inventory Adjustment & Approvals ----------

function handleSubmitAdjustment_(payload, user, startMs) {
  if (user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Only JP_ADMIN can submit inventory adjustments.', serverTimeMs: Date.now() - startMs };
  }

  var sku = String(payload.sku || '').trim();
  var cId = String(payload.containerId || '').trim();
  var qty = Number(payload.qty);
  var reason = String(payload.reason || '').trim();
  var submissionId = String(payload.submissionId || '').trim();
  var force = Boolean(payload.force);

  if (!sku || !Number.isInteger(qty) || qty === 0 || !reason || !submissionId) {
    return { ok: false, error: 'SKU, non-zero integer qty, reason, and submissionId are required.', serverTimeMs: Date.now() - startMs };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var activeLocks = readActiveLocks_({});
    var lockOwner = findBlockingLock_(activeLocks, cId || 'SKU:' + sku, sku, user.empId);
    if (lockOwner) {
      return { ok: false, error: 'Shelf locked by ' + lockOwner.empName + '.', serverTimeMs: Date.now() - startMs };
    }

    var state = buildAppState_('');
    // Compute current shipped BO balance for SKU
    var shippedNet = 0;
    var shippedMap = {};
    state.containers.forEach(function (c) {
      if (c.status === '出港済み') shippedMap[c.id] = true;
    });
    state.containerItems.forEach(function (ci) {
      if (ci.sku === sku && shippedMap[ci.containerId]) {
        shippedNet += (ci.actualQty - ci.orderQty);
      }
    });
    state.adjustments.forEach(function (aj) {
      if (aj.sku === sku) shippedNet += aj.qty;
    });

    if (!force && payload.expectedBoQty !== undefined && Number(payload.expectedBoQty) !== shippedNet) {
      return {
        ok: false,
        conflict: true,
        currentQty: shippedNet,
        error: 'Current BO balance changed on server (now ' + shippedNet + '). Confirm before retrying.',
        serverTimeMs: Date.now() - startMs
      };
    }

    // 1-day cumulative adjustment check + 50% threshold / negative-over check (12/5 decision)
    var todayPrefix = new Date().toISOString().slice(0, 10);
    var dailyCum = Math.abs(qty);
    state.adjustments.forEach(function (aj) {
      if (aj.sku === sku && aj.createdAt.indexOf(todayPrefix) === 0) {
        dailyCum += Math.abs(aj.qty);
      }
    });

    var baseMag = Math.abs(shippedNet);
    var isMigration = reason.indexOf('移行') >= 0 || reason.toLowerCase().indexOf('migration') >= 0;
    var needsApproval = !isMigration && baseMag > 0 && (dailyCum > baseMag * 0.5 || (shippedNet + qty > 0 && shippedNet < 0));

    var nowIso = new Date().toISOString();
    if (needsApproval) {
      var aprSh = ensureApprovalsSheet_();
      var aprId = 'APR-' + Utilities.getUuid().slice(0, 8).toUpperCase();
      var dueIso = new Date(Date.now() + APPROVAL_DUE_MS).toISOString();
      aprSh.appendRow([
        aprId, sku, cId, qty, reason, user.empId, nowIso, 'PENDING', dueIso, '', '', '', submissionId
      ]);
      appendHistory_(user.empId, 'ADJ_PENDING', sku, String(shippedNet), String(qty) + ' (' + reason + ')');
      return {
        ok: true,
        pendingApproval: true,
        approvalId: aprId,
        message: 'Adjustment exceeds 50% threshold or flips balance; sent for admin approval.',
        state: buildAppState_(''),
        serverTimeMs: Date.now() - startMs
      };
    }

    var adjSh = appSheet_('棚卸し調整');
    var adjId = 'ADJ-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    adjSh.appendRow([adjId, sku, cId, qty, reason, user.empId, nowIso]);
    appendHistory_(user.empId, 'ADJ_APPLIED', sku, String(shippedNet), String(shippedNet + qty) + ' (' + reason + ')');

    return {
      ok: true,
      action: 'submitAdjustment',
      adjId: adjId,
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

function handleApprovalAction_(action, payload, user, startMs) {
  if (user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Only JP_ADMIN can manage approvals.', serverTimeMs: Date.now() - startMs };
  }

  var aprId = String(payload.approvalId || '').trim();
  if (!aprId) return { ok: false, error: 'approvalId is required.', serverTimeMs: Date.now() - startMs };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var sh = ensureApprovalsSheet_();
    var lastRow = sh.getLastRow();
    if (lastRow < 2) return { ok: false, error: 'Approval not found.', serverTimeMs: Date.now() - startMs };

    var vals = sh.getRange(2, 1, lastRow - 1, 13).getDisplayValues();
    var rowIdx = -1;
    var row = null;
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() === aprId) {
        rowIdx = i + 2;
        row = vals[i];
        break;
      }
    }
    if (rowIdx < 0) return { ok: false, error: 'Approval not found: ' + aprId, serverTimeMs: Date.now() - startMs };

    var nowIso = new Date().toISOString();
    var curStatus = String(row[7] || '').trim();

    if (action === 'escalateApproval') {
      // ID-25: Escalate overdue approval with mandatory reason + photo evidence
      var escReason = String(payload.reason || '').trim();
      var photoNote = String(payload.photoName || '').trim();
      if (!escReason || !photoNote) {
        return { ok: false, error: 'Reason and photo attachment are required for overdue re-notification.', serverTimeMs: Date.now() - startMs };
      }
      var newDue = new Date(Date.now() + APPROVAL_DUE_MS).toISOString();
      sh.getRange(rowIdx, 8, 1, 5).setValues([['ESCALATED', newDue, user.empId, nowIso, escReason + ' [Photo: ' + photoNote + ']']]);
      appendHistory_(user.empId, 'APPROVAL_ESCALATED', aprId, curStatus, escReason);
    } else if (action === 'approveAdjustment') {
      if (curStatus !== 'PENDING' && curStatus !== 'ESCALATED') {
        return { ok: false, error: 'Approval already processed (' + curStatus + ').', serverTimeMs: Date.now() - startMs };
      }
      var adjSh = appSheet_('棚卸し調整');
      var adjId = 'ADJ-' + Utilities.getUuid().slice(0, 8).toUpperCase();
      adjSh.appendRow([adjId, row[1], row[2], Number(row[3]), row[4] + ' [Approved:' + aprId + ']', row[5], nowIso]);
      sh.getRange(rowIdx, 8).setValue('APPROVED');
      sh.getRange(rowIdx, 10, 1, 2).setValues([[user.empId, nowIso]]);
      appendHistory_(user.empId, 'APPROVAL_APPROVED', aprId, row[1], row[3]);
    } else if (action === 'rejectAdjustment') {
      sh.getRange(rowIdx, 8).setValue('REJECTED');
      sh.getRange(rowIdx, 10, 1, 3).setValues([[user.empId, nowIso, String(payload.reason || 'Rejected')]]);
      appendHistory_(user.empId, 'APPROVAL_REJECTED', aprId, row[1], row[3]);
    }

    return {
      ok: true,
      action: action,
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Shelf Lock (ID-26) ----------

function handleToggleShelfLock_(payload, user, startMs) {
  if (user.role !== 'JP_ADMIN' && user.role !== 'PH_ADMIN') {
    return { ok: false, error: 'Only admins can lock/unlock shelves.', serverTimeMs: Date.now() - startMs };
  }

  var targetKey = String(payload.targetKey || '').trim();
  var mode = String(payload.mode || 'lock').trim(); // 'lock' or 'unlock'
  if (!targetKey) return { ok: false, error: 'targetKey is required.', serverTimeMs: Date.now() - startMs };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var sh = ensureLocksSheet_();
    var lastRow = sh.getLastRow();
    var nowMs = Date.now();
    var nowIso = new Date(nowMs).toISOString();

    if (lastRow >= 2) {
      var vals = sh.getRange(2, 1, lastRow - 1, 6).getDisplayValues();
      for (var i = 0; i < vals.length; i++) {
        var r = vals[i];
        if (String(r[1] || '').trim() === targetKey && String(r[5] || '').trim() === 'ACTIVE') {
          if (mode === 'unlock') {
            sh.getRange(i + 2, 6).setValue('RELEASED');
            appendHistory_(user.empId, 'SHELF_UNLOCK', targetKey, 'ACTIVE', 'RELEASED');
            return { ok: true, action: 'toggleShelfLock', state: buildAppState_(''), serverTimeMs: Date.now() - startMs };
          }
          var expMs = Date.parse(r[4]);
          if (!isNaN(expMs) && expMs > nowMs) {
            return { ok: false, error: 'Already locked by ' + r[2] + ' until ' + r[4], serverTimeMs: Date.now() - startMs };
          }
          sh.getRange(i + 2, 6).setValue('EXPIRED');
        }
      }
    }

    if (mode === 'lock') {
      var lockId = 'LCK-' + Utilities.getUuid().slice(0, 8).toUpperCase();
      var expIso = new Date(nowMs + SHELF_LOCK_TTL_MS).toISOString();
      sh.appendRow([lockId, targetKey, user.empId, nowIso, expIso, 'ACTIVE']);
      appendHistory_(user.empId, 'SHELF_LOCK', targetKey, '', expIso);
    }

    return {
      ok: true,
      action: 'toggleShelfLock',
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Container Management (JP_ADMIN) ----------

function handleManageContainer_(payload, user, startMs) {
  if (user.role !== 'JP_ADMIN') {
    return { ok: false, error: 'Only JP_ADMIN can manage containers.', serverTimeMs: Date.now() - startMs };
  }

  var mode = String(payload.mode || '').trim(); // 'create' or 'update'
  var cId = String(payload.containerId || '').trim();
  if (!cId) return { ok: false, error: 'containerId is required.', serverTimeMs: Date.now() - startMs };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ok: false, error: 'Server is busy. Please retry.', serverTimeMs: Date.now() - startMs };
  }

  try {
    var sh = appSheet_('コンテナ');
    var lastRow = sh.getLastRow();
    var nowIso = new Date().toISOString();
    var closeDate = String(payload.closeDate || '').trim();
    var shipDate = String(payload.shipDate || '').trim();
    var arriveDate = String(payload.arriveDate || '').trim();

    if (mode === 'create') {
      if (findContainer_(cId)) {
        return { ok: false, error: 'Container ' + cId + ' already exists.', serverTimeMs: Date.now() - startMs };
      }
      sh.appendRow([cId, '受付中', closeDate, shipDate, arriveDate, user.empId, nowIso]);
      appendHistory_(user.empId, 'CONTAINER_CREATE', cId, '', '受付中');
    } else if (mode === 'update') {
      var newStatus = String(payload.status || '').trim();
      var validStatuses = { '受付中': 1, '締め済み': 2, '出港済み': 3 };
      if (!validStatuses[newStatus]) {
        return { ok: false, error: 'Invalid container status: ' + newStatus, serverTimeMs: Date.now() - startMs };
      }

      var vals = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, 7).getDisplayValues() : [];
      var targetRow = -1;
      var curStatus = '';
      for (var i = 0; i < vals.length; i++) {
        if (String(vals[i][0] || '').trim() === cId) {
          targetRow = i + 2;
          curStatus = String(vals[i][1] || '').trim();
          break;
        }
      }
      if (targetRow < 0) return { ok: false, error: 'Container not found: ' + cId, serverTimeMs: Date.now() - startMs };
      if (validStatuses[newStatus] < validStatuses[curStatus]) {
        return { ok: false, error: 'Cannot revert container status from ' + curStatus + ' to ' + newStatus, serverTimeMs: Date.now() - startMs };
      }

      sh.getRange(targetRow, 2, 1, 6).setValues([[newStatus, closeDate, shipDate, arriveDate, user.empId, nowIso]]);
      appendHistory_(user.empId, 'CONTAINER_UPDATE', cId, curStatus, newStatus);
    } else {
      return { ok: false, error: 'Invalid mode: ' + mode, serverTimeMs: Date.now() - startMs };
    }

    return {
      ok: true,
      action: 'manageContainer',
      state: buildAppState_(''),
      serverTimeMs: Date.now() - startMs
    };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Sheet & Data Helpers ----------

function ensureApprovalsSheet_() {
  var id = getProp_('APP_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName('承認待ち');
  if (!sh) {
    sh = ss.insertSheet('承認待ち');
    sh.getRange(1, 1, 1, 13).setValues([[
      '承認ID', 'SKU', 'コンテナ番号', '調整数', '理由', '申請者', '申請日時', '状態', '期限日時', '処理者', '処理日時', '再通知メモ', '送信番号'
    ]]);
    sh.getRange(1, 1, 1, 13).setFontWeight('bold').setBackground('#f3f4f6');
    sh.setFrozenRows(1);
    [1, 2, 3, 6, 10, 13].forEach(function (c) { sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat('@'); });
  }
  return sh;
}

function ensureLocksSheet_() {
  var id = getProp_('APP_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName('棚ロック');
  if (!sh) {
    sh = ss.insertSheet('棚ロック');
    sh.getRange(1, 1, 1, 6).setValues([['ロックID', '対象キー', 'ロック者', '開始日時', '有効期限', '状態']]);
    sh.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#f3f4f6');
    sh.setFrozenRows(1);
    [1, 2, 3].forEach(function (c) { sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat('@'); });
  }
  return sh;
}

function readApprovals_(userNameMap) {
  var id = getProp_('APP_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName('承認待ち');
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 13).getDisplayValues();
  var nowMs = Date.now();
  return vals.map(function (r) {
    var status = String(r[7] || '').trim();
    var dueAt = String(r[8] || '').trim();
    var overdue = (status === 'PENDING' || status === 'ESCALATED') && dueAt && Date.parse(dueAt) < nowMs;
    return {
      approvalId: String(r[0] || '').trim(),
      sku: String(r[1] || '').trim(),
      containerId: String(r[2] || '').trim(),
      qty: Number(r[3] || 0),
      reason: String(r[4] || '').trim(),
      empId: String(r[5] || '').trim(),
      empName: userNameMap[normEmp_(r[5])] || String(r[5] || '').trim(),
      createdAt: String(r[6] || '').trim(),
      status: status,
      dueAt: dueAt,
      overdue: overdue,
      note: String(r[11] || '').trim()
    };
  }).reverse().slice(0, 100);
}

function readActiveLocks_(userNameMap) {
  var id = getProp_('APP_SHEET_ID', true);
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName('棚ロック');
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getDisplayValues();
  var nowMs = Date.now();
  var list = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (String(r[5] || '').trim() !== 'ACTIVE') continue;
    var expMs = Date.parse(r[4]);
    if (!isNaN(expMs) && expMs <= nowMs) continue;
    list.push({
      lockId: String(r[0] || '').trim(),
      targetKey: String(r[1] || '').trim(),
      empId: String(r[2] || '').trim(),
      empName: userNameMap[normEmp_(r[2])] || String(r[2] || '').trim(),
      startedAt: String(r[3] || '').trim(),
      expiresAt: String(r[4] || '').trim()
    });
  }
  return list;
}

function findBlockingLock_(activeLocks, cId, sku, myEmpId) {
  for (var i = 0; i < activeLocks.length; i++) {
    var lk = activeLocks[i];
    if (normEmp_(lk.empId) === normEmp_(myEmpId)) continue;
    if (lk.targetKey === cId || lk.targetKey === (cId + '||' + sku) || lk.targetKey === ('SKU:' + sku)) {
      return lk;
    }
  }
  return null;
}

function hasSubmissionId_(sh, colIdx, submissionId) {
  var last = sh.getLastRow();
  if (last < 2) return false;
  var vals = sh.getRange(2, colIdx, last - 1, 1).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || '').trim() === submissionId) return true;
  }
  return false;
}

function findContainer_(cId) {
  var list = readContainers_();
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === cId) return list[i];
  }
  return null;
}

function getOrderStatsForSku_(ordSh, cId, sku) {
  var last = ordSh.getLastRow();
  var sum = 0;
  var owners = {};
  var firstOrderId = '';
  if (last >= 2) {
    var vals = ordSh.getRange(2, 1, last - 1, 9).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var r = vals[i];
      if (String(r[2] || '').trim() === cId && String(r[3] || '').trim() === sku) {
        if (!firstOrderId) firstOrderId = String(r[0] || '').trim();
        sum += Number(r[4] || 0);
        owners[normEmp_(r[6])] = true;
      }
    }
  }
  return { orderQty: sum, owners: owners, firstOrderId: firstOrderId };
}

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
