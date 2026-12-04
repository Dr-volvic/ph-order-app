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
