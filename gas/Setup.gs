/**
 * Stage 3 & 4: App Spreadsheet Setup & Seeding
 * Creates the 6 required sheets (Chapter 7 of requirements) in a dedicated spreadsheet
 * and stores its ID in Script Properties (APP_SHEET_ID).
 * Safe to re-run: existing sheets and data are preserved.
 */

var APP_SHEET_DEFS = [
  {
    name: 'コンテナ',
    headers: ['コンテナ番号', '状態', '締め日', '出港日', '到着日', '更新者', '更新日時'],
    textCols: [1]
  },
  {
    name: '注文明細',
    headers: ['明細ID', '元の注文ID', 'コンテナ番号', 'SKU', '増減数', '種別', '入力者', '日時', '送信番号'],
    textCols: [1, 2, 3, 4, 7, 9]
  },
  {
    name: '実績',
    headers: ['実績ID', 'コンテナ番号', 'SKU', '数', '入力者', '確認者', '確認日時', '日時', '箱番号'],
    textCols: [1, 2, 3, 5, 6, 9]
  },
  {
    name: '棚卸し調整',
    headers: ['調整ID', 'SKU', 'コンテナ番号', '調整数', '理由', '入力者', '日時'],
    textCols: [1, 2, 3, 6]
  },
  {
    name: '操作履歴',
    headers: ['日時', '社員番号', '操作', '対象', '変更前', '変更後'],
    textCols: [2]
  },
  {
    name: '利用者',
    headers: ['社員番号', '名前', '拠点', '役割', 'PIN（ハッシュ）', '有効'],
    textCols: [1, 5]
  }
];

/**
 * Run once from the GAS editor to create/verify the 6 sheets.
 */
function setupAppDatabase() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('APP_SHEET_ID');
  var ss = sheetId
    ? SpreadsheetApp.openById(sheetId)
    : SpreadsheetApp.create('フィリピン発注管理アプリ_DB');

  if (!sheetId) {
    props.setProperty('APP_SHEET_ID', ss.getId());
  }

  APP_SHEET_DEFS.forEach(function (def) {
    var sh = ss.getSheetByName(def.name);
    if (!sh) {
      sh = ss.insertSheet(def.name);
    }
    if (sh.getLastRow() === 0) {
      var headerRange = sh.getRange(1, 1, 1, def.headers.length);
      headerRange.setValues([def.headers]);
      headerRange.setFontWeight('bold');
      headerRange.setBackground('#f3f4f6');
      sh.setFrozenRows(1);
    }
    def.textCols.forEach(function (colIdx) {
      sh.getRange(1, colIdx, sh.getMaxRows(), 1).setNumberFormat('@');
    });
  });

  ['シート1', 'Sheet1'].forEach(function (defaultName) {
    var defSh = ss.getSheetByName(defaultName);
    if (defSh && defSh.getLastRow() === 0 && ss.getSheets().length > APP_SHEET_DEFS.length) {
      ss.deleteSheet(defSh);
    }
  });

  Logger.log('APP_SHEET_ID: ' + ss.getId());
  Logger.log('Spreadsheet URL: ' + ss.getUrl());
  return { id: ss.getId(), url: ss.getUrl() };
}

/**
 * Stage 4: Seed containers 0172, 0173, 0174 as 受付中 if not already present.
 * Safe to re-run.
 */
function seedInitialContainers() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('APP_SHEET_ID');
  if (!sheetId) throw new Error('APP_SHEET_ID is not set in Script Properties.');
  var ss = SpreadsheetApp.openById(sheetId);
  var sh = ss.getSheetByName('コンテナ');
  if (!sh) throw new Error('コンテナ sheet not found.');

  var existing = {};
  var lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    var vals = sh.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    vals.forEach(function (r) {
      var id = String(r[0] || '').trim();
      if (id) existing[id] = true;
    });
  }

  var now = new Date().toISOString();
  var targets = ['0172', '0173', '0174'];
  var toAdd = [];
  targets.forEach(function (cId) {
    if (!existing[cId]) {
      toAdd.push([cId, '受付中', '', '', '', 'SETUP', now]);
    }
  });

  if (toAdd.length > 0) {
    sh.getRange(sh.getLastRow() + 1, 1, toAdd.length, 7).setValues(toAdd);
  }
  Logger.log('Seeded containers: ' + toAdd.length);
  return { added: toAdd.length };
}

/**
 * Fill 名前 / 拠点 / 役割 / PIN（ハッシュ）='共通PIN連携' / 有効 in 利用者 sheet
 * from 社員名簿 + MASTER_OF_SCHEDULE (暗証番号) for rows that have 社員番号.
 * Never copies plain PINs; leaves PIN認証 linked to MASTER_OF_SCHEDULE.
 */
function fillUsersFromMaster() {
  var props = PropertiesService.getScriptProperties();
  var appId = props.getProperty('APP_SHEET_ID');
  var empIdSheet = props.getProperty('EMPLOYEE_SHEET_ID');
  var pinIdSheet = props.getProperty('PIN_SHEET_ID');
  if (!appId) throw new Error('APP_SHEET_ID is not set.');

  var appSh = SpreadsheetApp.openById(appId).getSheetByName('利用者');
  var lastRow = appSh.getLastRow();
  if (lastRow < 2) return { updated: 0 };

  var empMap = buildEmpNameMap_(empIdSheet);
  var pinMap = buildMasterPinExistsMap_(empIdSheet);

  var range = appSh.getRange(2, 1, lastRow - 1, 6);
  var vals = range.getDisplayValues();
  var updated = 0;

  // Duplicate check on column A (normalized employee ID)
  var counts = {};
  vals.forEach(function (r) {
    var k = normEmp_(r[0]);
    if (k) counts[k] = (counts[k] || 0) + 1;
  });

  var empColRange = appSh.getRange(2, 1, lastRow - 1, 1);
  var bgs = [];
  var notes = [];
  var dupCount = 0;

  for (var i = 0; i < vals.length; i++) {
    var row = vals[i];
    var rawEmp = String(row[0] || '').trim();
    var norm = normEmp_(rawEmp);

    if (norm && counts[norm] > 1) {
      bgs.push(['#fee2e2']);
      notes.push(['Duplicate Employee ID']);
      dupCount += 1;
    } else {
      bgs.push([null]);
      notes.push(['']);
    }

    if (!rawEmp) continue;
    var changed = false;

    if (!String(row[1] || '').trim() && empMap[norm]) {
      row[1] = empMap[norm];
      changed = true;
    }
    if (!String(row[2] || '').trim() && (empMap[norm] || pinMap[norm])) {
      row[2] = 'JP';
      changed = true;
    }
    if (!String(row[3] || '').trim()) {
      row[3] = 'JP_INPUT';
      changed = true;
    }
    if (!String(row[4] || '').trim() && pinMap[norm]) {
      row[4] = '共通PIN連携';
      changed = true;
    }
    if (!String(row[5] || '').trim()) {
      row[5] = 'TRUE';
      changed = true;
    }
    if (changed) updated += 1;
  }

  empColRange.setBackgrounds(bgs);
  empColRange.setNotes(notes);

  if (updated > 0) {
    range.setValues(vals);
  }
  Logger.log('Updated user rows: ' + updated + ', duplicates: ' + dupCount);
  return { updated: updated, duplicates: dupCount };
}

/**
 * Installable onEdit trigger handler for フィリピン発注管理アプリ_DB.
 * Run installUserSheetEditTrigger() once from the GAS editor to enable auto-fill on edit.
 */
function onUserSheetEdit(e) {
  if (!e || !e.range) return;
  var sh = e.range.getSheet();
  if (sh.getName() !== '利用者') return;
  if (e.range.getColumn() !== 1 || e.range.getRow() < 2) return;
  fillUsersFromMaster();
}

function installUserSheetEditTrigger() {
  var appId = PropertiesService.getScriptProperties().getProperty('APP_SHEET_ID');
  if (!appId) throw new Error('APP_SHEET_ID is not set.');
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'onUserSheetEdit') {
      return { alreadyInstalled: true };
    }
  }
  ScriptApp.newTrigger('onUserSheetEdit')
    .forSpreadsheet(appId)
    .onEdit()
    .create();
  return { installed: true };
}

function buildEmpNameMap_(empSheetId) {
  var map = {};
  if (!empSheetId) return map;
  var ss = SpreadsheetApp.openById(empSheetId);
  var sh = ss.getSheetByName('社員名簿');
  if (!sh) {
    var sheets = ss.getSheets();
    for (var s = 0; s < sheets.length; s++) {
      if (sheets[s].getSheetId() === 1428384148) { sh = sheets[s]; break; }
    }
  }
  if (!sh || sh.getLastRow() < 2) return map;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var k = normEmp_(vals[i][1]);
    var gName = String(vals[i][6] || '').trim();
    if (k && gName) map[k] = gName;
  }
  return map;
}

function buildMasterPinExistsMap_(empSheetId) {
  var map = {};
  if (!empSheetId) return map;
  var ss = SpreadsheetApp.openById(empSheetId);
  var sh = ss.getSheetByName('社員名簿');
  if (!sh) {
    var sheets = ss.getSheets();
    for (var s = 0; s < sheets.length; s++) {
      if (sheets[s].getSheetId() === 1428384148) { sh = sheets[s]; break; }
    }
  }
  if (!sh || sh.getLastRow() < 2) return map;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var k = normEmp_(vals[i][1]);
    var gName = String(vals[i][6] || '').trim();
    if (k && gName && String(vals[i][4] || '').trim()) {
      map[k] = true;
    }
  }
  return map;
}

/**
 * Populate the 権限説明 sheet with role definitions, container status rules,
 * and 利用者 sheet usage notes. Safe to re-run.
 */
function writeRoleGuideSheet() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('APP_SHEET_ID');
  if (!sheetId) throw new Error('APP_SHEET_ID is not set.');
  var ss = SpreadsheetApp.openById(sheetId);
  var sh = ss.getSheetByName('権限説明');
  if (!sh) {
    sh = ss.insertSheet('権限説明');
  }
  sh.clear();

  var rows = [
    ['役割コード', '名称', '拠点', 'できること（画面・操作）', '利用対象・備考'],
    ['JP_INPUT', '日本・入力者', 'JP', 'Order Entry（注文入力）、自分が受付中コンテナに入れた注文の修正・取消、By Container・By Item閲覧', '日本側の一般入力担当。MASTER_OF_SCHEDULEと共通PIN連携'],
    ['JP_ADMIN', '日本・管理者', 'JP', 'JP_INPUTの全操作 ＋ 全員の注文修正（受付中・締め済み）、コンテナ登録・状態/日付変更、BO List、Adjust（棚卸し調整・承認・打ち消し）、Input Actuals（締め済み）、棚ロック', '日本側の管理者。誤操作防止の承認・監査機能を利用可能'],
    ['PH_ADMIN', 'フィリピン・管理者', 'PH', 'By Container・By Item・BO List閲覧、Input Actuals（締め済みコンテナの実績入力・確認）、棚ロック', 'フィリピン工場の管理者。注文入力・棚卸し調整・コンテナ状態変更は不可'],
    ['PH_INPUT', 'フィリピン・作業者（将来用）', 'PH', '現在は閲覧のみ（将来：1日の終わりの箱詰め実績入力のみ実装予定）', '初期リリースでは未使用。PH_ADMINのみで運用開始'],
    ['', '', '', '', ''],
    ['コンテナ状態', '注文入力・修正/取消', '実績入力（PH）', '棚卸し調整（JP_ADMIN）', '備考'],
    ['受付中', '本人・JP_ADMINのみ可', '不可', '可（BO調整のみ）', '日本側からの注文受付中の状態'],
    ['締め済み', 'JP_ADMINのみ可（黄色警告）', 'PH_ADMIN・JP_ADMIN可', '可（BO調整のみ）', 'フィリピン側で生産・実績入力を行う状態'],
    ['出港済み', '全員不可（変更禁止）', '全員不可（変更禁止）', '可（BOのずれ補正のみ）', '出港後は注文・実績ともにロック'],
    ['', '', '', '', ''],
    ['項目', '利用者シートの入力ルール', '', '', ''],
    ['A列: 社員番号', '4桁の数字（例：0001）。重複すると赤背景で警告されます。', '', '', ''],
    ['B〜F列: 日本側', '社員番号を入れると社員名簿＋暗証番号から自動補完されます（PINは「共通PIN連携」となりコピーされません）。', '', '', ''],
    ['テスト / PH側', 'E列（PIN）に直接4桁数字（またはSHA-256ハッシュ）を入れ、C列=PH・D列=PH_ADMIN・F列=TRUE でログインできます。', '', '', '']
  ];

  sh.getRange(1, 1, rows.length, 5).setValues(rows);
  sh.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  sh.getRange(7, 1, 1, 5).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  sh.getRange(12, 1, 1, 5).setFontWeight('bold').setBackground('#e2e8f0');
  sh.getRange(1, 1, rows.length, 5).setWrap(true).setVerticalAlignment('top');
  sh.setColumnWidth(1, 140);
  sh.setColumnWidth(2, 180);
  sh.setColumnWidth(3, 180);
  sh.setColumnWidth(4, 380);
  sh.setColumnWidth(5, 320);
  sh.setFrozenRows(1);

  return { ok: true, sheet: '権限説明', rows: rows.length };
}

/**
 * Unlock 15-min PIN lock and inspect how employee 2050 is read from 利用者 & 社員名簿.
 */
function debugAuth2050() {
  var emp = '2050';
  var cache = CacheService.getScriptCache();
  cache.remove('PIN_LOCK_' + emp);
  cache.remove('PIN_FAIL_' + emp);

  var appUser = findAppUser_(emp);
  var empRec = findEmployeeRecord_(emp);
  var empSheetId = PropertiesService.getScriptProperties().getProperty('EMPLOYEE_SHEET_ID');
  var info = {
    unlocked: true,
    employeeSheetId: empSheetId,
    appUser: appUser,
    empRecFound: Boolean(empRec),
    empRecName: empRec ? empRec.name : null,
    empRecPinLength: empRec && empRec.pin ? empRec.pin.length : 0
  };
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}
