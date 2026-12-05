/**
 * Stock.gs - Inventory Management, Ledger Movements, Adjustments, Transfers
 */

function applyStockMovements(movements, userId = 'SYSTEM', options = {}) {
  if (!movements || movements.length === 0) return [];
  const opts = options || {};
  const lock = (!opts.skipLock && typeof acquireScriptLock_ === 'function')
    ? acquireScriptLock_(15000)
    : null;

  try {
    const now = new Date().toISOString();
    const stockTable = (opts.preloadedStockTable && Array.isArray(opts.preloadedStockTable.rows))
      ? opts.preloadedStockTable
      : getTable(SHEETS.STOCK_BALANCE);

    // Group current balances: key = branchId + '\u0001' + sku
    const stockKey_ = (bId, sku) => `${String(bId || '')}\u0001${String(sku || '')}`;
    const balanceMap = {};
    for (let i = 0; i < stockTable.rows.length; i++) {
      const r = stockTable.rows[i];
      const key = stockKey_(r.branchId, r.sku);
      balanceMap[key] = {
        branchId: r.branchId,
        sku: r.sku,
        qty: parseFloat(r.qty) || 0,
        rowIndex: r._rowIndex || null
      };
    }

    // Pre-validate stock availability in-memory if requested (aggregate duplicate SKUs per branch)
    if (opts.checkAvailability) {
      const nameMap = opts.nameMap || {};
      const requiredByKey = {};
      const keyMeta = {};
      for (let i = 0; i < movements.length; i++) {
        const m = movements[i];
        const reqQty = parseFloat(m.qtyOut) || 0;
        if (reqQty > 0) {
          const key = stockKey_(m.branchId, m.sku);
          requiredByKey[key] = (requiredByKey[key] || 0) + reqQty;
          keyMeta[key] = m.sku;
        }
      }
      Object.keys(requiredByKey).forEach(key => {
        const totalReq = requiredByKey[key];
        const curr = balanceMap[key] ? balanceMap[key].qty : 0;
        if (totalReq > curr) {
          const sku = keyMeta[key];
          const itemName = nameMap[sku] || sku;
          throw new Error(`สินค้า "${itemName}" มีสต๊อกคงเหลือไม่พอ (คงเหลือ ${curr}, ขอซื้อ ${totalReq})`);
        }
      });
    }

    const ledgerEntries = [];
    const balanceAppends = [];
    const touchedKeys = new Set();

    for (let i = 0; i < movements.length; i++) {
      const m = movements[i];
      const key = stockKey_(m.branchId, m.sku);
      touchedKeys.add(key);
      const curr = balanceMap[key] ? balanceMap[key].qty : 0;
      const qtyIn = parseFloat(m.qtyIn) || 0;
      const qtyOut = parseFloat(m.qtyOut) || 0;
      const newBalance = curr + qtyIn - qtyOut;

      balanceMap[key] = {
        branchId: m.branchId,
        sku: m.sku,
        qty: newBalance,
        rowIndex: balanceMap[key] ? balanceMap[key].rowIndex : null
      };

      const movId = 'MOV_' + Utilities.getUuid().substring(0, 8).toUpperCase();
      ledgerEntries.push({
        movId: movId,
        ts: now,
        branchId: m.branchId,
        sku: m.sku,
        type: m.type,
        qtyIn: qtyIn,
        qtyOut: qtyOut,
        balanceAfter: newBalance,
        refDoc: m.refDoc || '',
        userId: userId,
        note: m.note || ''
      });
    }

    // Update ONLY touched rows in StockBalance; queue new rows for append
    touchedKeys.forEach(key => {
      const item = balanceMap[key];
      if (item && item.rowIndex) {
        updateRowByIndex(SHEETS.STOCK_BALANCE, item.rowIndex, {
          qty: item.qty,
          updatedAt: now
        });
      } else {
        balanceAppends.push({
          branchId: item.branchId,
          sku: item.sku,
          qty: item ? item.qty : 0,
          updatedAt: now
        });
      }
    });

    if (balanceAppends.length > 0) {
      appendRows(SHEETS.STOCK_BALANCE, balanceAppends);
    }

    // Append movements to ledger
    if (ledgerEntries.length > 0) {
      appendRows(SHEETS.STOCK_MOVEMENTS, ledgerEntries);
    }

    return ledgerEntries;
  } finally {
    if (lock) lock.releaseLock();
  }
}

function receiveStock(payload, sessionUser) {
  const branchId = payload.branchId;
  const items = payload.items || [];
  const note = payload.note || '';

  if (!branchId || items.length === 0) {
    throw new Error('กรุณาระบุสาขาและรายการสินค้าที่รับเข้า');
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const qty = parseFloat(item.qty);
    if (!item.sku || isNaN(qty) || qty <= 0) {
      throw new Error(`จำนวนรับเข้าต้องมากกว่า 0 (SKU: ${item.sku || '-'})`);
    }
    if (item.costPrice !== undefined && item.costPrice !== '' && (isNaN(parseFloat(item.costPrice)) || parseFloat(item.costPrice) < 0)) {
      throw new Error(`ราคาทุนต้องไม่ติดลบ (SKU: ${item.sku})`);
    }
  }

  const docNo = 'RCV-' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().substring(0, 4).toUpperCase();
  const lock = typeof acquireScriptLock_ === 'function' ? acquireScriptLock_(15000) : null;
  try {
    const movements = [];
    const hasCostUpdates = items.some(it => it.costPrice && parseFloat(it.costPrice) > 0);
    const productBySku = {};
    if (hasCostUpdates) {
      const prodRows = getTable(SHEETS.PRODUCTS).rows;
      for (let i = 0; i < prodRows.length; i++) {
        productBySku[prodRows[i].sku] = prodRows[i];
      }
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const qty = parseFloat(item.qty);

      movements.push({
        branchId: branchId,
        sku: item.sku,
        type: 'RECEIVE',
        qtyIn: qty,
        qtyOut: 0,
        refDoc: docNo,
        note: note
      });

      // Optionally update cost price on product via targeted row write
      if (item.costPrice && parseFloat(item.costPrice) > 0) {
        const prod = productBySku[item.sku];
        if (prod && prod._rowIndex) {
          updateRowByIndex(SHEETS.PRODUCTS, prod._rowIndex, {
            costPrice: parseFloat(item.costPrice),
            updatedAt: new Date().toISOString()
          });
        }
      }
    }

    applyStockMovements(movements, sessionUser.userId, { skipLock: true });

    appendRow(SHEETS.STOCK_DOCS, {
      docNo: docNo,
      type: 'RECEIVE',
      branchId: branchId,
      toBranchId: '',
      status: 'COMPLETED',
      itemsJson: JSON.stringify(items),
      userId: sessionUser.userId,
      note: note,
      createdAt: new Date().toISOString()
    });
  } finally {
    if (lock) lock.releaseLock();
  }

  logAudit(sessionUser.userId, 'RECEIVE_STOCK', 'Stock', { docNo, branchId, itemCount: items.length });
  return { ok: true, docNo: docNo };
}

function adjustStock(payload, sessionUser) {
  const branchId = payload.branchId;
  const items = payload.items || [];
  const note = payload.note || 'ปรับปรุงยอดตรวจนับ';

  if (!branchId || items.length === 0) {
    throw new Error('กรุณาระบุสาขาและรายการสินค้าที่ต้องการปรับปรุง');
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const actualQty = parseFloat(item.actualQty);
    if (!item.sku || isNaN(actualQty) || actualQty < 0) {
      throw new Error(`จำนวนตรวจนับต้องไม่ติดลบ (SKU: ${item.sku || '-'})`);
    }
  }

  const docNo = 'ADJ-' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().substring(0, 4).toUpperCase();
  const lock = typeof acquireScriptLock_ === 'function' ? acquireScriptLock_(15000) : null;
  const movements = [];
  try {
    const stockTable = getTable(SHEETS.STOCK_BALANCE);
    const currentBalances = stockTable.rows;
    const balanceMap = {};
    for (let i = 0; i < currentBalances.length; i++) {
      const r = currentBalances[i];
      if (r.branchId === branchId) {
        balanceMap[r.sku] = parseFloat(r.qty) || 0;
      }
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const actualQty = parseFloat(item.actualQty);

      const currQty = balanceMap[item.sku] !== undefined ? balanceMap[item.sku] : 0;
      const diff = actualQty - currQty;

      if (diff > 0) {
        movements.push({
          branchId: branchId,
          sku: item.sku,
          type: 'ADJUST',
          qtyIn: diff,
          qtyOut: 0,
          refDoc: docNo,
          note: `นับได้จริง ${actualQty} (เดิม ${currQty}): ${item.note || note}`
        });
      } else if (diff < 0) {
        movements.push({
          branchId: branchId,
          sku: item.sku,
          type: 'ADJUST',
          qtyIn: 0,
          qtyOut: Math.abs(diff),
          refDoc: docNo,
          note: `นับได้จริง ${actualQty} (เดิม ${currQty}): ${item.note || note}`
        });
      }
    }

    if (movements.length > 0) {
      applyStockMovements(movements, sessionUser.userId, {
        skipLock: true,
        preloadedStockTable: stockTable
      });
    }

    appendRow(SHEETS.STOCK_DOCS, {
      docNo: docNo,
      type: 'ADJUST',
      branchId: branchId,
      toBranchId: '',
      status: 'COMPLETED',
      itemsJson: JSON.stringify(items),
      userId: sessionUser.userId,
      note: note,
      createdAt: new Date().toISOString()
    });
  } finally {
    if (lock) lock.releaseLock();
  }

  logAudit(sessionUser.userId, 'ADJUST_STOCK', 'Stock', { docNo, branchId, itemCount: items.length });
  return { ok: true, docNo: docNo, adjustedCount: movements.length };
}

function transferStock(payload, sessionUser) {
  const fromBranchId = payload.fromBranchId;
  const toBranchId = payload.toBranchId;
  const items = payload.items || [];
  const note = payload.note || '';

  if (!fromBranchId || !toBranchId || fromBranchId === toBranchId || items.length === 0) {
    throw new Error('กรุณาระบุสาขาต้นทาง สาขาปลายทาง (ต้องไม่ซ้ำกัน) และรายการสินค้า');
  }

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const qty = parseFloat(it.qty);
    if (!it.sku || isNaN(qty) || qty <= 0) {
      throw new Error(`จำนวนโอนย้ายต้องมากกว่า 0 (SKU: ${it.sku || '-'})`);
    }
  }

  // Check sufficient balance at fromBranch
  const allowNegative = getConfig('ALLOW_NEGATIVE_STOCK', 'false') === 'true';
  const docNo = 'TRF-' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().substring(0, 4).toUpperCase();
  const lock = typeof acquireScriptLock_ === 'function' ? acquireScriptLock_(15000) : null;
  try {
    const stockTable = getTable(SHEETS.STOCK_BALANCE);
    const currentBalances = stockTable.rows;
    const fromBalanceMap = {};
    for (let i = 0; i < currentBalances.length; i++) {
      const r = currentBalances[i];
      if (r.branchId === fromBranchId) {
        fromBalanceMap[r.sku] = parseFloat(r.qty) || 0;
      }
    }

    if (!allowNegative) {
      const totalReqBySku = {};
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const reqQty = parseFloat(it.qty) || 0;
        totalReqBySku[it.sku] = (totalReqBySku[it.sku] || 0) + reqQty;
      }
      Object.keys(totalReqBySku).forEach(sku => {
        const reqQty = totalReqBySku[sku];
        const curr = fromBalanceMap[sku] || 0;
        if (reqQty > curr) {
          throw new Error(`สินค้า SKU ${sku} ในสาขาต้นทางมีไม่พอสำหรับโอนย้าย (มี ${curr}, ขอโอน ${reqQty})`);
        }
      });
    }

    const movements = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const qty = parseFloat(it.qty);

      // TRANSFER OUT
      movements.push({
        branchId: fromBranchId,
        sku: it.sku,
        type: 'TRANSFER_OUT',
        qtyIn: 0,
        qtyOut: qty,
        refDoc: docNo,
        note: `โอนไปสาขา ${toBranchId}: ${note}`
      });

      // TRANSFER IN
      movements.push({
        branchId: toBranchId,
        sku: it.sku,
        type: 'TRANSFER_IN',
        qtyIn: qty,
        qtyOut: 0,
        refDoc: docNo,
        note: `รับโอนมาจากสาขา ${fromBranchId}: ${note}`
      });
    }

    applyStockMovements(movements, sessionUser.userId, {
      skipLock: true,
      preloadedStockTable: stockTable
    });

    appendRow(SHEETS.STOCK_DOCS, {
      docNo: docNo,
      type: 'TRANSFER',
      branchId: fromBranchId,
      toBranchId: toBranchId,
      status: 'COMPLETED',
      itemsJson: JSON.stringify(items),
      userId: sessionUser.userId,
      note: note,
      createdAt: new Date().toISOString()
    });
  } finally {
    if (lock) lock.releaseLock();
  }

  logAudit(sessionUser.userId, 'TRANSFER_STOCK', 'Stock', { docNo, fromBranchId, toBranchId, itemCount: items.length });
  return { ok: true, docNo: docNo };
}

function getStockCard(sku, branchId, limit = 100) {
  let movs;
  if (sku) {
    movs = findRowsByText_(SHEETS.STOCK_MOVEMENTS, 'sku', sku);
    if (branchId) {
      movs = movs.filter(r => r.branchId === branchId);
    }
  } else {
    movs = getRecentRows_(SHEETS.STOCK_MOVEMENTS, Math.max(300, limit));
    if (branchId) {
      movs = movs.filter(r => r.branchId === branchId);
    }
  }

  return movs.reverse().slice(0, limit);
}
