/**
 * Db.gs - Helper functions for Google Sheets Database operations
 */

const SHEETS = {
  USERS: 'Users',
  ROLES: 'Roles',
  SESSIONS: 'Sessions',
  BRANCHES: 'Branches',
  CATEGORIES: 'Categories',
  UNITS: 'Units',
  PRODUCTS: 'Products',
  STOCK_BALANCE: 'StockBalance',
  STOCK_MOVEMENTS: 'StockMovements',
  STOCK_DOCS: 'StockDocs',
  SALES: 'Sales',
  SALE_ITEMS: 'SaleItems',
  COUNTERS: 'Counters',
  CONFIG: 'Config',
  RECEIPT_TEXTS: 'ReceiptTexts',
  PRINT_PROFILES: 'PrintProfiles',
  AUDIT_LOG: 'AuditLog',
  FINANCE_TXNS: 'FinanceTxns',
  CASH_CLOSINGS: 'CashClosings',
  BUSINESS_DAYS: 'BusinessDays',
  CASH_DRAWERS: 'CashDrawers'
};

const DEFAULT_SPREADSHEET_ID = '1YEVUjb74z9BmGPalcmOS7mfX9TzvUGx0sXKFfzgiYJc';

// Request-scoped in-memory caches (ลดการเปิด Spreadsheet และการอ่านชีตซ้ำๆ ใน 1 คำขอ)
let _cachedSpreadsheet = null;
let _sheetCache = {};
let _headersCache = {};
let _configCache = null;
let _tableCache = {};
let _scriptLockDepth = 0;

function acquireScriptLock_(timeoutMs) {
  if (_scriptLockDepth > 0) {
    _scriptLockDepth++;
    return {
      releaseLock: function() {
        _scriptLockDepth = Math.max(0, _scriptLockDepth - 1);
      }
    };
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(timeoutMs || 15000)) {
    throw new Error('ระบบกำลังประมวลผลรายการอื่น กรุณาลองใหม่อีกครั้ง');
  }
  _scriptLockDepth = 1;
  return {
    releaseLock: function() {
      _scriptLockDepth = Math.max(0, _scriptLockDepth - 1);
      if (_scriptLockDepth === 0) {
        lock.releaseLock();
      }
    }
  };
}

const SCRIPT_CACHE_KEYS = {
  PRODUCTS: 'cache_table_products',
  BRANCHES: 'cache_table_branches',
  RECEIPT_TEXTS: 'cache_table_receipt_texts',
  CONFIG: 'cache_table_config',
  ROLES: 'cache_table_roles',
  CATEGORIES: 'cache_table_categories',
  UNITS: 'cache_table_units',
  PRINT_PROFILES: 'cache_table_print_profiles'
};

const TABLE_SCRIPT_CACHE_MAP = {
  [SHEETS.PRODUCTS]: SCRIPT_CACHE_KEYS.PRODUCTS,
  [SHEETS.BRANCHES]: SCRIPT_CACHE_KEYS.BRANCHES,
  [SHEETS.RECEIPT_TEXTS]: SCRIPT_CACHE_KEYS.RECEIPT_TEXTS,
  [SHEETS.ROLES]: SCRIPT_CACHE_KEYS.ROLES,
  [SHEETS.CATEGORIES]: SCRIPT_CACHE_KEYS.CATEGORIES,
  [SHEETS.UNITS]: SCRIPT_CACHE_KEYS.UNITS,
  [SHEETS.PRINT_PROFILES]: SCRIPT_CACHE_KEYS.PRINT_PROFILES
};

const CACHE_CHUNK_SIZE = 80000;
const CACHE_CHUNK_THRESHOLD = 90000;

function getScriptCacheJson_(key) {
  try {
    if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return null;
    const cache = CacheService.getScriptCache();
    const str = cache.get(key);
    if (!str) return null;
    const parsed = JSON.parse(str);
    if (parsed && parsed.__chunked === true && typeof parsed.count === 'number') {
      const chunkKeys = [];
      for (let i = 0; i < parsed.count; i++) {
        chunkKeys.push(key + '__chunk_' + i);
      }
      let parts;
      if (typeof cache.getAll === 'function') {
        const map = cache.getAll(chunkKeys);
        parts = chunkKeys.map(k => map[k]);
      } else {
        parts = chunkKeys.map(k => cache.get(k));
      }
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]) return null;
      }
      return JSON.parse(parts.join(''));
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

function setScriptCacheJson_(key, obj, ttlSeconds) {
  try {
    if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return;
    const cache = CacheService.getScriptCache();
    const ttl = ttlSeconds || 1800;
    const str = JSON.stringify(obj);
    if (str.length < CACHE_CHUNK_THRESHOLD) {
      cache.put(key, str, ttl);
      return;
    }
    const count = Math.ceil(str.length / CACHE_CHUNK_SIZE);
    const batch = {};
    batch[key] = JSON.stringify({ __chunked: true, count: count });
    for (let i = 0; i < count; i++) {
      batch[key + '__chunk_' + i] = str.slice(i * CACHE_CHUNK_SIZE, (i + 1) * CACHE_CHUNK_SIZE);
    }
    if (typeof cache.putAll === 'function') {
      cache.putAll(batch, ttl);
    } else {
      Object.keys(batch).forEach(k => cache.put(k, batch[k], ttl));
    }
  } catch (e) {}
}

function removeScriptCacheKey_(key) {
  try {
    if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return;
    const cache = CacheService.getScriptCache();
    const raw = cache.get(key);
    if (raw && raw.indexOf('"__chunked":true') >= 0) {
      try {
        const meta = JSON.parse(raw);
        if (meta && meta.__chunked && meta.count > 0) {
          const chunkKeys = [];
          for (let i = 0; i < meta.count; i++) chunkKeys.push(key + '__chunk_' + i);
          if (typeof cache.removeAll === 'function') cache.removeAll(chunkKeys);
          else chunkKeys.forEach(k => cache.remove(k));
        }
      } catch (e) {}
    }
    cache.remove(key);
  } catch (e) {}
}

function clearExecutionContextCache() {
  _cachedSpreadsheet = null;
  _sheetCache = {};
  _headersCache = {};
  _configCache = null;
  _tableCache = {};
  _receiptTextsEnsured = false;
  _scriptLockDepth = 0;
}

function getSpreadsheet() {
  if (_cachedSpreadsheet) return _cachedSpreadsheet;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss) {
      _cachedSpreadsheet = ss;
      return ss;
    }
  } catch (e) {}

  // Fallback for standalone script or Web App execution
  const props = PropertiesService.getScriptProperties();
  const dbId = props.getProperty('DB_ID') || DEFAULT_SPREADSHEET_ID;
  if (dbId) {
    _cachedSpreadsheet = SpreadsheetApp.openById(dbId);
    return _cachedSpreadsheet;
  }
  throw new Error('Spreadsheet not found. Please bind this script to a Google Sheet or set DB_ID script property.');
}

function getSheet(sheetName) {
  if (_sheetCache[sheetName]) return _sheetCache[sheetName];
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    if (typeof DB_SCHEMAS !== 'undefined' && DB_SCHEMAS[sheetName]) {
      const headers = DB_SCHEMAS[sheetName];
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#2C3E50').setFontColor('#FFFFFF');
      sheet.setFrozenRows(1);
    }
  }
  _sheetCache[sheetName] = sheet;
  return sheet;
}

function getSheetHeaders_(sheetName, sheet) {
  if (_headersCache[sheetName]) return _headersCache[sheetName];
  const s = sheet || getSheet(sheetName);
  const lastCol = Math.max(1, s.getLastColumn());
  const headerData = s.getRange(1, 1, 1, lastCol).getValues()[0];
  const headers = headerData.map(h => String(h).trim());
  _headersCache[sheetName] = headers;
  return headers;
}

function ensureSheetColumns_(sheetName, requiredColumns) {
  if (!requiredColumns || requiredColumns.length === 0) return;
  const flagKey = 'schema_col_' + sheetName;
  let cachedCols = [];
  let cache = null;
  try {
    if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
      cache = CacheService.getScriptCache();
      const raw = cache.get(flagKey);
      if (raw) {
        cachedCols = raw.split(',').filter(Boolean);
        if (requiredColumns.every(col => cachedCols.indexOf(col) >= 0)) {
          return;
        }
      }
    }
  } catch (e) {}

  const sheet = getSheet(sheetName);
  const headers = getSheetHeaders_(sheetName, sheet);
  const missing = requiredColumns.filter(col => !headers.includes(col));
  if (missing.length > 0) {
    const startCol = headers.length + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    try {
      sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold').setBackground('#2C3E50').setFontColor('#FFFFFF');
    } catch (e) {}
    delete _headersCache[sheetName];
  }

  if (cache) {
    try {
      const merged = Array.from(new Set(cachedCols.concat(requiredColumns)));
      cache.put(flagKey, merged.join(','), 3600);
    } catch (e) {}
  }
}

function getTable(sheetName) {
  if (_tableCache[sheetName]) return _tableCache[sheetName];

  const cacheKey = TABLE_SCRIPT_CACHE_MAP[sheetName];
  if (cacheKey) {
    const cached = getScriptCacheJson_(cacheKey);
    if (cached) {
      _tableCache[sheetName] = cached;
      return cached;
    }
  }

  const sheet = getSheet(sheetName);
  const data = sheet.getDataRange().getValues();
  if (!data || data.length === 0) {
    const emptyRes = { headers: [], rows: [] };
    _tableCache[sheetName] = emptyRes;
    return emptyRes;
  }
  const headers = data[0].map(h => String(h).trim());
  _headersCache[sheetName] = headers;
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = data[i][j];
    }
    row._rowIndex = i + 1; // 1-based index in sheet
    rows.push(row);
  }
  const result = { headers, rows };
  _tableCache[sheetName] = result;

  if (cacheKey) {
    setScriptCacheJson_(cacheKey, result);
  }

  return result;
}

/**
 * อ่านแถวล่าสุดแบบ Bottom-up tail-read (ลดการอ่านทั้งชีต)
 */
function getRecentRows_(sheetName, limit = 200) {
  const sheet = getSheet(sheetName);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const headers = getSheetHeaders_(sheetName, sheet);
  if (!headers || headers.length === 0) return [];
  const numRows = Math.min(limit, lastRow - 1);
  if (numRows <= 0) return [];
  const startRow = lastRow - numRows + 1;
  const values = sheet.getRange(startRow, 1, numRows, headers.length).getValues();

  const rows = [];
  for (let i = 0; i < values.length; i++) {
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = values[i][j];
    }
    row._rowIndex = startRow + i;
    rows.push(row);
  }
  return rows;
}

/**
 * ค้นหาแถวจากค่าที่ตรงกันในคอลัมน์ด้วย TextFinder (และ fallback เป็น findRows สำหรับ MockSheet)
 */
function findRowsByText_(sheetName, colName, value) {
  const strVal = String(value === undefined || value === null ? '' : value);
  if (!strVal) return [];

  if (_tableCache[sheetName]) {
    return _tableCache[sheetName].rows.filter(r => String(r[colName]) === strVal);
  }

  const sheet = getSheet(sheetName);
  if (typeof sheet.createTextFinder !== 'function') {
    return findRows(sheetName, r => String(r[colName]) === strVal);
  }

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const headers = getSheetHeaders_(sheetName, sheet);
  const colIdx = headers.indexOf(colName);
  if (colIdx < 0) return [];

  const matches = sheet.getRange(2, colIdx + 1, lastRow - 1, 1)
    .createTextFinder(strVal)
    .matchEntireCell(true)
    .findAll();

  if (!matches || matches.length === 0) return [];

  const seenRows = {};
  const rows = [];
  for (let i = 0; i < matches.length; i++) {
    const rowIdx = matches[i].getRow();
    if (seenRows[rowIdx]) continue;
    seenRows[rowIdx] = true;
    const rowVals = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = rowVals[j];
    }
    row._rowIndex = rowIdx;
    rows.push(row);
  }
  return rows;
}

function findRows(sheetName, predicate) {
  const table = getTable(sheetName);
  return table.rows.filter(predicate);
}

function findRow(sheetName, predicate) {
  const table = getTable(sheetName);
  for (let i = 0; i < table.rows.length; i++) {
    if (predicate(table.rows[i])) {
      return table.rows[i];
    }
  }
  return null;
}

function invalidateSheetCaches_(sheetName) {
  delete _tableCache[sheetName];
  if (sheetName === SHEETS.CONFIG) {
    _configCache = null;
    removeScriptCacheKey_(SCRIPT_CACHE_KEYS.CONFIG);
  } else {
    const cacheKey = TABLE_SCRIPT_CACHE_MAP[sheetName];
    if (cacheKey) removeScriptCacheKey_(cacheKey);
  }
}

function appendRows(sheetName, rowObjs) {
  if (!rowObjs || rowObjs.length === 0) return;
  invalidateSheetCaches_(sheetName);
  const sheet = getSheet(sheetName);
  const headers = getSheetHeaders_(sheetName, sheet);

  const matrix = rowObjs.map(rowObj => {
    return headers.map(h => {
      const v = rowObj[h];
      return v === undefined || v === null ? '' : v;
    });
  });

  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, matrix.length, headers.length).setValues(matrix);
}

function appendRow(sheetName, rowObj) {
  appendRows(sheetName, [rowObj]);
}

function updateRows(sheetName, predicate, updaterFn) {
  const sheet = getSheet(sheetName);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return 0;

  const headers = data[0].map(h => String(h).trim());
  let updatedCount = 0;

  for (let i = 1; i < data.length; i++) {
    const rowObj = {};
    for (let j = 0; j < headers.length; j++) {
      rowObj[headers[j]] = data[i][j];
    }
    rowObj._rowIndex = i + 1;

    if (predicate(rowObj)) {
      const updated = updaterFn(rowObj) || rowObj;
      for (let j = 0; j < headers.length; j++) {
        const v = updated[headers[j]];
        data[i][j] = v === undefined || v === null ? '' : v;
      }
      updatedCount++;
    }
  }

  if (updatedCount > 0) {
    invalidateSheetCaches_(sheetName);
    sheet.getRange(1, 1, data.length, headers.length).setValues(data);
  }
  return updatedCount;
}

/**
 * อัปเดตเฉพาะแถวที่ระบุด้วย 1-based _rowIndex (หลีกเลี่ยงการอ่านและเขียนทับทั้งชีต)
 */
function updateRowByIndex(sheetName, rowIndex, patchOrFn) {
  if (!rowIndex || rowIndex < 2) return false;
  const lock = acquireScriptLock_(15000);
  try {
    const sheet = getSheet(sheetName);
    const headers = getSheetHeaders_(sheetName, sheet);
    if (!headers || headers.length === 0) return false;

    const rowValues = sheet.getRange(rowIndex, 1, 1, headers.length).getValues()[0];
    const rowObj = {};
    for (let j = 0; j < headers.length; j++) {
      rowObj[headers[j]] = rowValues[j];
    }
    rowObj._rowIndex = rowIndex;

    const updated = typeof patchOrFn === 'function'
      ? (patchOrFn(rowObj) || rowObj)
      : Object.assign({}, rowObj, patchOrFn || {});

    const outRow = headers.map(h => {
      const v = updated[h];
      return v === undefined || v === null ? '' : v;
    });
    sheet.getRange(rowIndex, 1, 1, headers.length).setValues([outRow]);
    invalidateSheetCaches_(sheetName);
    return updated;
  } finally {
    lock.releaseLock();
  }
}

function deleteRows(sheetName, predicate) {
  const sheet = getSheet(sheetName);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return 0;

  const headers = data[0].map(h => String(h).trim());
  let deletedCount = 0;

  // Delete from bottom up to maintain correct row index
  for (let i = data.length - 1; i >= 1; i--) {
    const rowObj = {};
    for (let j = 0; j < headers.length; j++) {
      rowObj[headers[j]] = data[i][j];
    }
    if (predicate(rowObj)) {
      sheet.deleteRow(i + 1);
      deletedCount++;
    }
  }
  if (deletedCount > 0) {
    invalidateSheetCaches_(sheetName);
  }
  return deletedCount;
}

/**
 * ปัดเศษเงินเป็น 2 ตำแหน่ง (กันเศษทศนิยมลอย เช่น 3 x 0.1 = 0.30000000000000004)
 */
function round2_(n) {
  const v = Number(n);
  if (!isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/**
 * ล็อกคอลัมน์ที่ระบุให้เป็น "ข้อความ" (Plain Text) ป้องกัน Google Sheets แปลงเป็นตัวเลข
 * จนเลข 0 นำหน้า (เลขผู้เสียภาษี / เบอร์โทร) หาย
 */
function setTextColumns_(sheetName, headerNames) {
  if (!headerNames || headerNames.length === 0) return;
  const flagKey = 'text_col_' + sheetName;
  let cachedCols = [];
  let cache = null;
  try {
    if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
      cache = CacheService.getScriptCache();
      const raw = cache.get(flagKey);
      if (raw) {
        cachedCols = raw.split(',').filter(Boolean);
        if (headerNames.every(h => cachedCols.indexOf(h) >= 0)) {
          return;
        }
      }
    }
  } catch (e) {}

  const sheet = getSheet(sheetName);
  const headers = getSheetHeaders_(sheetName, sheet);
  const maxRows = typeof sheet.getMaxRows === 'function' ? sheet.getMaxRows() : Math.max(sheet.getLastRow(), 1000);
  headerNames.forEach(h => {
    const idx = headers.indexOf(h);
    if (idx >= 0) {
      sheet.getRange(1, idx + 1, maxRows, 1).setNumberFormat('@');
    }
  });

  if (cache) {
    try {
      const merged = Array.from(new Set(cachedCols.concat(headerNames)));
      cache.put(flagKey, merged.join(','), 3600);
    } catch (e) {}
  }
}

/**
 * เลขประจำตัวผู้เสียภาษี: ตัวเลขล้วนที่สั้นกว่า 13 หลัก (เลข 0 นำหน้าหาย) -> เติม 0 ให้ครบ 13 หลัก
 */
function normalizeThaiTaxId_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^\d+$/.test(s) && s.length < 13 ? s.padStart(13, '0') : s;
}

/**
 * เบอร์โทร: ตัวเลขล้วน 8-10 หลักที่ไม่ขึ้นต้นด้วย 0 (เลข 0 นำหน้าหาย) -> เติม 0 นำหน้า
 */
function normalizeThaiPhone_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^[1-9]\d{7,9}$/.test(s) ? '0' + s : s;
}

function loadAllConfigs_() {
  if (_configCache) return _configCache;
  const cached = getScriptCacheJson_(SCRIPT_CACHE_KEYS.CONFIG);
  if (cached) {
    _configCache = cached;
    return _configCache;
  }
  const table = getTable(SHEETS.CONFIG);
  const map = {};
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i];
    if (r.key) {
      map[r.key] = r.value;
    }
  }
  _configCache = map;
  setScriptCacheJson_(SCRIPT_CACHE_KEYS.CONFIG, map, 1800);
  return _configCache;
}

function getConfig(key, defaultValue = '') {
  const configs = loadAllConfigs_();
  return configs[key] !== undefined ? configs[key] : defaultValue;
}

function setConfig(key, value, desc = '') {
  _configCache = null; // Invalidate cache on write
  const count = updateRows(SHEETS.CONFIG, r => r.key === key, r => {
    r.value = value;
    if (desc) r.description = desc;
    r.updatedAt = new Date().toISOString();
    return r;
  });
  if (count === 0) {
    appendRow(SHEETS.CONFIG, {
      key: key,
      value: value,
      description: desc,
      updatedAt: new Date().toISOString()
    });
  }
}

function logAudit(userId, action, target, detail = '') {
  try {
    appendRow(SHEETS.AUDIT_LOG, {
      ts: new Date().toISOString(),
      userId: userId || 'SYSTEM',
      action: action,
      target: target,
      detail: typeof detail === 'object' ? JSON.stringify(detail) : String(detail)
    });
  } catch (e) {
    console.error('Audit log failed:', e);
  }
}
