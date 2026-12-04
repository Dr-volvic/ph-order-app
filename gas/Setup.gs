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
    textCols: [1]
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
  var pinMap = buildMasterPinExistsMap_(pinIdSheet);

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
  var sh = SpreadsheetApp.openById(empSheetId).getSheetByName('社員名簿');
  if (!sh || sh.getLastRow() < 2) return map;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).toUpperCase() === 'TRUE') {
      var k = normEmp_(vals[i][1]);
      if (k) map[k] = String(vals[i][2] || '').trim();
    }
  }
  return map;
}

function buildMasterPinExistsMap_(pinSheetId) {
  var map = {};
  if (!pinSheetId) return map;
  var sh = SpreadsheetApp.openById(pinSheetId).getSheetByName('暗証番号');
  if (!sh || sh.getLastRow() < 2) return map;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var k = normEmp_(vals[i][0]);
    if (k && String(vals[i][1] || '').trim()) {
      map[k] = true;
    }
  }
  return map;
}
