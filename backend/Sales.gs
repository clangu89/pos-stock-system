/**
 * Sales.gs - Sales Checkout (Atomic with LockService), Voiding, and Receipts
 */

/**
 * สร้างลายนิ้วมือรายการสินค้า (sku:qty:unitPrice:discount) เพื่อแยกแยะ
 * "การส่งซ้ำเพราะเน็ตสะดุด" ออกจาก "บิลใหม่ที่บังเอิญติด clientTxnId ค้างมาจาก localStorage"
 */
function buildItemsSignature_(list) {
  return (list || [])
    .map(it => {
      const q = round2_(parseFloat(it.qty) || 0);
      const p = round2_(parseFloat(it.unitPrice) || 0);
      const d = round2_(Math.max(0, parseFloat(it.discount) || 0));
      return `${String(it.sku || '').trim()}:${q}:${p}:${d}`;
    })
    .join('|');
}

function checkoutSale(payload, sessionUser) {
  const lock = acquireScriptLock_(15000);
  try {
    const branchId = payload.branchId || 'B01';
    const stationId = payload.stationId || 'POS-01';
    const items = payload.items || [];
    const clientTxnId = String(payload.clientTxnId || '').trim();

    if (items.length === 0) {
      throw new Error('ไม่พบรายการสินค้าในบิล');
    }

    let now = new Date().toISOString();
    if (payload.ts) {
      const parsedTs = new Date(payload.ts);
      if (!isNaN(parsedTs.getTime())) {
        now = parsedTs.toISOString();
      }
    }
    const targetDate = Utilities.formatDate(new Date(now), 'Asia/Bangkok', 'yyyy-MM-dd');

    // Day & Drawer policy resolution
    let dayId = payload.dayId || '';
    let drawerId = payload.drawerId || '';

    const finSettings = (typeof getFinanceSettings === 'function' ? getFinanceSettings(branchId).settings : null) || {};
    const policy = finSettings.posDayDrawerPolicy || 'WARN';
    const lockAfterClose = finSettings.lockLedgerAfterDayClose !== false;

    // 1) Closed day lock enforcement
    let cachedOpenDay = undefined;
    if (lockAfterClose) {
      const closedDay = findRow(SHEETS.BUSINESS_DAYS, r => r.branchId === branchId && r.businessDate === targetDate && r.status === 'CLOSED');
      cachedOpenDay = findRow(SHEETS.BUSINESS_DAYS, r => r.branchId === branchId && r.status === 'OPEN');
      if (closedDay && !cachedOpenDay) {
        throw new Error(`ไม่สามารถทำรายการขายได้: วันทำการ [${targetDate}] ของสาขานี้ได้ถูกปิดวันเรียบร้อยแล้ว`);
      }
    }

    // 2) Resolve active day
    let activeDay = null;
    if (dayId) {
      activeDay = (cachedOpenDay && cachedOpenDay.dayId === dayId)
        ? cachedOpenDay
        : findRow(SHEETS.BUSINESS_DAYS, r => r.dayId === dayId);
    } else {
      activeDay = cachedOpenDay !== undefined
        ? cachedOpenDay
        : findRow(SHEETS.BUSINESS_DAYS, r => r.branchId === branchId && r.status === 'OPEN');
      if (activeDay) dayId = activeDay.dayId;
    }

    // 3) Resolve active drawer
    let activeDrawer = null;
    if (drawerId) {
      activeDrawer = findRow(SHEETS.CASH_DRAWERS, r => r.drawerId === drawerId);
    } else {
      activeDrawer = findRow(SHEETS.CASH_DRAWERS, r => r.branchId === branchId && r.stationId === stationId && r.status === 'OPEN');
      if (activeDrawer) drawerId = activeDrawer.drawerId;
    }

    // 4) Enforce STRICT policy if configured
    if (policy === 'STRICT') {
      if (!activeDay || activeDay.status !== 'OPEN') {
        throw new Error('ไม่สามารถคิดเงินได้: ระบบตั้งค่านโยบายเข้มงวด (STRICT) ต้องเปิดวันทำการก่อนเริ่มขาย');
      }
      if (!activeDrawer || activeDrawer.status !== 'OPEN') {
        throw new Error(`ไม่สามารถคิดเงินได้: ลิ้นชักของเครื่องจุดขาย [${stationId}] ยังไม่ได้เปิดกะ`);
      }
    }

    // Read current products for cost prices & item metadata
    const products = getTable(SHEETS.PRODUCTS).rows;
    const productMap = {};
    for (let i = 0; i < products.length; i++) {
      productMap[products[i].sku] = products[i];
    }

    // 1. Calculate Bill Totals First (เพื่อใช้เทียบความตรงกันใน Idempotency Check ด้วย)
    let subtotal = 0;
    const preparedItems = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const qty = parseFloat(it.qty);
      if (!it.sku || isNaN(qty) || qty <= 0) {
        throw new Error(`จำนวนสินค้าต้องมากกว่า 0 (SKU: ${it.sku || '-'})`);
      }

      const pInfo = productMap[it.sku] || {};
      const rawUnitPrice = (it.unitPrice !== undefined && it.unitPrice !== null && it.unitPrice !== '')
        ? parseFloat(it.unitPrice)
        : (pInfo.salePrice !== undefined ? parseFloat(pInfo.salePrice) : 0);
      if (isNaN(rawUnitPrice) || rawUnitPrice < 0) {
        throw new Error(`ราคาสินค้าต้องไม่ติดลบ (SKU: ${it.sku})`);
      }
      const unitPrice = round2_(rawUnitPrice);
      const discount = round2_(Math.max(0, parseFloat(it.discount) || 0));

      const hasPriceOverride = pInfo.salePrice !== undefined && pInfo.salePrice !== '' &&
        round2_(unitPrice) !== round2_(parseFloat(pInfo.salePrice));
      if ((discount > 0 || hasPriceOverride) && !hasPermission(sessionUser, 'sales', 'discount')) {
        throw new Error('FORBIDDEN: คุณไม่มีสิทธิ์ให้ส่วนลดหรือแก้ไขราคาสินค้า');
      }

      const amount = round2_(Math.max(0, (qty * unitPrice) - discount));
      subtotal = round2_(subtotal + amount);

      const unitCost = parseFloat(pInfo.costPrice) || 0;

      preparedItems.push({
        lineNo: i + 1,
        sku: it.sku,
        barcode: it.barcode || pInfo.barcode || '',
        name: it.name || pInfo.name || it.sku,
        qty: qty,
        unitPrice: unitPrice,
        unitCost: unitCost,
        discount: discount,
        amount: amount
      });
    }

    // ส่วนลดท้ายบิลต้องไม่ติดลบ และไม่เกินยอดรวมรายการ
    const billDiscount = round2_(Math.min(Math.max(0, parseFloat(payload.discount) || 0), subtotal));
    if (billDiscount > 0 && !hasPermission(sessionUser, 'sales', 'discount')) {
      throw new Error('FORBIDDEN: คุณไม่มีสิทธิ์ให้ส่วนลดท้ายบิล');
    }
    const totalAfterDiscount = round2_(Math.max(0, subtotal - billDiscount));

    // VAT
    const vatRate = parseFloat(getConfig('VAT_RATE', '0')) || 0;
    let vatAmount = 0;
    let grandTotal = totalAfterDiscount;
    if (vatRate > 0) {
      vatAmount = round2_(grandTotal * (vatRate / (100 + vatRate)));
    }

    const payMethod = payload.payMethod || 'CASH'; // CASH, TRANSFER, QR, CARD
    const hasExplicitReceived = payload.received !== undefined && payload.received !== null && payload.received !== '';
    let received = hasExplicitReceived ? round2_(parseFloat(payload.received)) : grandTotal;
    if (isNaN(received) || received < 0) {
      throw new Error('ยอดเงินที่รับมาไม่ถูกต้อง');
    }
    if (payMethod === 'CASH') {
      if (received < grandTotal) {
        throw new Error('ยอดเงินที่รับมาน้อยกว่ายอดที่ต้องชำระ');
      }
    } else {
      // โอน / QR / บัตร: รับเงินเท่ายอดบิลเสมอ ไม่มีเงินทอน
      received = grandTotal;
    }
    const change = round2_(Math.max(0, received - grandTotal));

    // 2. Smart Idempotency Check (เช็คลายนิ้วมือบิล + ยอด + วิธีชำระ + เวลาไม่เกิน 5 นาที)
    let effectiveClientTxnId = clientTxnId || ('TXN_SRV_' + Utilities.getUuid().slice(0, 12));
    if (clientTxnId) {
      // Fast path: ตรวจสอบ CacheService ก่อน (ใช้เวลา ~10ms ไม่ต้องอ่าน Google Sheets)
      const cachedTxn = getScriptCacheJson_('txn_' + clientTxnId);
      if (cachedTxn && cachedTxn.receiptNo && cachedTxn.sale) {
        const isSameCached =
          cachedTxn.sale.status !== 'VOID' &&
          String(cachedTxn.sale.branchId) === String(branchId) &&
          String(cachedTxn.sale.payMethod) === String(payMethod) &&
          round2_(cachedTxn.sale.total) === grandTotal &&
          buildItemsSignature_(cachedTxn.items) === buildItemsSignature_(preparedItems);

        if (isSameCached) {
          const copy = JSON.parse(JSON.stringify(cachedTxn));
          copy.isDuplicate = true;
          return copy;
        }
      }

      // ค้นหาเฉพาะ 50 บิลล่าสุดจากท้ายตาราง
      const recentSales = getRecentSalesRows_(50);
      const matchedSales = recentSales.filter(r => String(r.clientTxnId || '') === clientTxnId);
      const existingSale = matchedSales.length > 0 ? matchedSales[matchedSales.length - 1] : null;
      if (existingSale) {
        const saleItems = findRows(SHEETS.SALE_ITEMS, r => r.receiptNo === existingSale.receiptNo);
        const existingTs = existingSale.ts ? new Date(existingSale.ts).getTime() : 0;
        const isRecent = existingTs > 0 && Math.abs(Date.now() - existingTs) <= 5 * 60 * 1000;
        const isSamePayload =
          existingSale.status !== 'VOID' &&
          String(existingSale.branchId) === String(branchId) &&
          String(existingSale.payMethod) === String(payMethod) &&
          round2_(existingSale.total) === grandTotal &&
          buildItemsSignature_(saleItems) === buildItemsSignature_(preparedItems);

        if (isRecent && isSamePayload) {
          return {
            ok: true,
            isDuplicate: true,
            receiptNo: existingSale.receiptNo,
            sale: existingSale,
            items: saleItems,
            store: getReceiptStoreInfo(existingSale.branchId || branchId)
          };
        }

        // clientTxnId ชนกับบิลเก่าคนละรายการ/คนละยอด (เช่น ค้างมาจาก localStorage เดิม) -> ออกรหัสใหม่เพื่อให้บันทึกบิลนี้ได้ตามปกติ
        effectiveClientTxnId = `${clientTxnId}_${Utilities.getUuid().slice(0, 8)}`;
      }
    }

    // 3. Fetch Branch info
    const branch = findRow(SHEETS.BRANCHES, r => r.branchId === branchId) || {
      branchId: branchId,
      code: 'MAIN',
      name: 'สำนักงานใหญ่'
    };

    // 4. Stock Availability Pre-Check BEFORE incrementing receipt counter or writing sheets
    const allowNegative = getConfig('ALLOW_NEGATIVE_STOCK', 'false') === 'true';
    const nameMap = {};
    for (let i = 0; i < preparedItems.length; i++) {
      nameMap[preparedItems[i].sku] = preparedItems[i].name || preparedItems[i].sku;
    }
    const stockTable = getTable(SHEETS.STOCK_BALANCE);
    if (!allowNegative) {
      const balanceBySku = {};
      for (let i = 0; i < stockTable.rows.length; i++) {
        const r = stockTable.rows[i];
        if (r.branchId === branchId) {
          balanceBySku[r.sku] = (balanceBySku[r.sku] || 0) + (parseFloat(r.qty) || 0);
        }
      }
      const reqBySku = {};
      for (let i = 0; i < preparedItems.length; i++) {
        const it = preparedItems[i];
        reqBySku[it.sku] = (reqBySku[it.sku] || 0) + it.qty;
      }
      Object.keys(reqBySku).forEach(sku => {
        const curr = balanceBySku[sku] || 0;
        const reqQty = reqBySku[sku];
        if (reqQty > curr) {
          throw new Error(`สินค้า "${nameMap[sku] || sku}" มีสต๊อกคงเหลือไม่พอ (คงเหลือ ${curr}, ขอซื้อ ${reqQty})`);
        }
      });
    }

    // 5. Generate Receipt Number
    const receiptNo = generateReceiptNo(branch.code || 'MAIN');

    // 6. Record Sale
    const saleRecord = {
      receiptNo: receiptNo,
      ts: now,
      branchId: branchId,
      stationId: stationId,
      userId: sessionUser.userId,
      cashierName: sessionUser.name || sessionUser.username,
      subtotal: subtotal,
      discount: billDiscount,
      vat: vatAmount,
      total: grandTotal,
      received: received,
      change: change,
      payMethod: payMethod,
      status: 'PAID',
      voidBy: '',
      voidAt: '',
      voidReason: '',
      clientTxnId: effectiveClientTxnId,
      dayId: dayId,
      drawerId: drawerId
    };
    appendRow(SHEETS.SALES, saleRecord);

    // Update real-time drawer stats if open (targeted single-row update)
    if (activeDrawer && activeDrawer.drawerId) {
      const applyDrawerSaleDelta = r => {
        const pm = String(payMethod || '').toUpperCase();
        if (pm === 'CASH') {
          r.cashSales = round2_((parseFloat(r.cashSales) || 0) + grandTotal);
          r.expectedCash = round2_((parseFloat(r.expectedCash) || 0) + grandTotal);
        } else if (pm === 'TRANSFER') {
          r.transferSales = round2_((parseFloat(r.transferSales) || 0) + grandTotal);
        } else if (pm === 'QR') {
          r.qrSales = round2_((parseFloat(r.qrSales) || 0) + grandTotal);
        } else {
          r.otherSales = round2_((parseFloat(r.otherSales) || 0) + grandTotal);
        }
        r.saleCount = (parseInt(r.saleCount) || 0) + 1;
        return r;
      };
      if (activeDrawer._rowIndex) {
        updateRowByIndex(SHEETS.CASH_DRAWERS, activeDrawer._rowIndex, applyDrawerSaleDelta);
      } else {
        updateRows(SHEETS.CASH_DRAWERS, r => r.drawerId === activeDrawer.drawerId, applyDrawerSaleDelta);
      }
    }

    // Update real-time day stats if open (targeted single-row update)
    if (activeDay && activeDay.dayId) {
      const applyDaySaleDelta = r => {
        const pm = String(payMethod || '').toUpperCase();
        if (pm === 'CASH') {
          r.cashSales = round2_((parseFloat(r.cashSales) || 0) + grandTotal);
        } else if (pm === 'TRANSFER') {
          r.transferSales = round2_((parseFloat(r.transferSales) || 0) + grandTotal);
        } else if (pm === 'QR') {
          r.qrSales = round2_((parseFloat(r.qrSales) || 0) + grandTotal);
        } else {
          r.otherSales = round2_((parseFloat(r.otherSales) || 0) + grandTotal);
        }
        return r;
      };
      if (activeDay._rowIndex) {
        updateRowByIndex(SHEETS.BUSINESS_DAYS, activeDay._rowIndex, applyDaySaleDelta);
      } else {
        updateRows(SHEETS.BUSINESS_DAYS, r => r.dayId === activeDay.dayId, applyDaySaleDelta);
      }
    }

    // 7. Record Sale Items
    const saleItemRows = preparedItems.map(it => ({
      receiptNo: receiptNo,
      lineNo: it.lineNo,
      sku: it.sku,
      barcode: it.barcode,
      name: it.name,
      qty: it.qty,
      unitPrice: it.unitPrice,
      unitCost: it.unitCost,
      discount: it.discount,
      amount: it.amount
    }));
    appendRows(SHEETS.SALE_ITEMS, saleItemRows);

    // 8. Deduct Stock via Movements (ตรวจสอบสต๊อกและตัดสต๊อกในรอบเดียว)
    const stockMovements = preparedItems.map(it => ({
      branchId: branchId,
      sku: it.sku,
      type: 'SALE',
      qtyIn: 0,
      qtyOut: it.qty,
      refDoc: receiptNo,
      note: `ขายสินค้า บิลเลขที่ ${receiptNo}`
    }));
    applyStockMovements(stockMovements, sessionUser.userId, {
      checkAvailability: !allowNegative,
      nameMap: nameMap,
      skipLock: true,
      preloadedStockTable: stockTable
    });

    logAudit(sessionUser.userId, 'CHECKOUT_SALE', 'Sales', { receiptNo, total: grandTotal, items: preparedItems.length });

    // Store config info for printing resolved via ReceiptTexts
    const storeInfo = getReceiptStoreInfo(branchId);

    const result = {
      ok: true,
      receiptNo: receiptNo,
      sale: saleRecord,
      items: saleItemRows,
      store: storeInfo
    };

    if (clientTxnId) {
      setScriptCacheJson_('txn_' + clientTxnId, result, 300);
    }

    return result;
  } finally {
    lock.releaseLock();
  }
}

function voidReceipt(receiptNo, reason, sessionUser) {
  if (!receiptNo || !reason) {
    throw new Error('กรุณาระบุเลขที่ใบเสร็จและเหตุผลในการยกเลิก');
  }

  const lock = acquireScriptLock_(15000);
  try {
    const sale = typeof findRowsByText_ === 'function'
      ? (findRowsByText_(SHEETS.SALES, 'receiptNo', receiptNo)[0] || null)
      : findRow(SHEETS.SALES, r => r.receiptNo === receiptNo);
    if (!sale) {
      throw new Error(`ไม่พบใบเสร็จเลขที่ ${receiptNo}`);
    }
    requireBranchAccess_(sessionUser, sale.branchId);

    if (sale.status === 'VOID') {
      throw new Error(`ใบเสร็จเลขที่ ${receiptNo} ได้ถูกยกเลิกไปแล้วก่อนหน้านี้`);
    }

    // Enforce lockLedgerAfterDayClose if day is CLOSED
    if (typeof getFinanceSettings === 'function') {
      const settingsRes = getFinanceSettings(sale.branchId || 'B01');
      const st = settingsRes.effective || {};
      if (st.lockLedgerAfterDayClose) {
        let closedDay = null;
        if (sale.dayId) {
          closedDay = findRow(SHEETS.BUSINESS_DAYS, r => r.dayId === sale.dayId && r.status === 'CLOSED');
        } else if (sale.ts) {
          let saleDateStr = '';
          try {
            saleDateStr = Utilities.formatDate(new Date(sale.ts), 'Asia/Bangkok', 'yyyy-MM-dd');
          } catch (e) {
            saleDateStr = new Date(new Date(sale.ts).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
          }
          closedDay = findRow(SHEETS.BUSINESS_DAYS, r => r.branchId === sale.branchId && r.businessDate === saleDateStr && r.status === 'CLOSED');
        }
        if (closedDay) {
          throw new Error(`ไม่สามารถยกเลิกใบเสร็จได้: วันทำการ [${closedDay.businessDate}] ได้ถูกปิดวันเรียบร้อยแล้ว`);
        }
      }
    }

    const now = new Date().toISOString();

    // Mark as VOID (targeted row write)
    const voidPatch = {
      status: 'VOID',
      voidBy: sessionUser.userId,
      voidAt: now,
      voidReason: reason
    };
    if (sale._rowIndex) {
      updateRowByIndex(SHEETS.SALES, sale._rowIndex, voidPatch);
    } else {
      updateRows(SHEETS.SALES, r => r.receiptNo === receiptNo, r => Object.assign(r, voidPatch));
    }

    // Decrement open drawer & business day totals to keep Z-Report and drawer cash accurate
    const saleTotal = round2_(parseFloat(sale.total) || 0);
    const pm = String(sale.payMethod || '').toUpperCase();

    if (sale.drawerId) {
      const drw = findRow(SHEETS.CASH_DRAWERS, r => r.drawerId === sale.drawerId);
      if (drw) {
        const revertDrawerSale = r => {
          if (pm === 'CASH') {
            r.cashSales = round2_(Math.max(0, (parseFloat(r.cashSales) || 0) - saleTotal));
            r.expectedCash = round2_(Math.max(0, (parseFloat(r.expectedCash) || 0) - saleTotal));
          } else if (pm === 'TRANSFER') {
            r.transferSales = round2_(Math.max(0, (parseFloat(r.transferSales) || 0) - saleTotal));
          } else if (pm === 'QR') {
            r.qrSales = round2_(Math.max(0, (parseFloat(r.qrSales) || 0) - saleTotal));
          } else {
            r.otherSales = round2_(Math.max(0, (parseFloat(r.otherSales) || 0) - saleTotal));
          }
          r.saleCount = Math.max(0, (parseInt(r.saleCount) || 0) - 1);
          if (r.status === 'CLOSED') {
            r.variance = round2_((parseFloat(r.actualCash) || 0) - (parseFloat(r.expectedCash) || 0));
          }
          return r;
        };
        if (drw._rowIndex) updateRowByIndex(SHEETS.CASH_DRAWERS, drw._rowIndex, revertDrawerSale);
        else updateRows(SHEETS.CASH_DRAWERS, r => r.drawerId === drw.drawerId, revertDrawerSale);
      }
    }

    if (sale.dayId) {
      const bDay = findRow(SHEETS.BUSINESS_DAYS, r => r.dayId === sale.dayId);
      if (bDay && bDay.status === 'OPEN') {
        const revertDaySale = r => {
          if (pm === 'CASH') r.cashSales = round2_(Math.max(0, (parseFloat(r.cashSales) || 0) - saleTotal));
          else if (pm === 'TRANSFER') r.transferSales = round2_(Math.max(0, (parseFloat(r.transferSales) || 0) - saleTotal));
          else if (pm === 'QR') r.qrSales = round2_(Math.max(0, (parseFloat(r.qrSales) || 0) - saleTotal));
          else r.otherSales = round2_(Math.max(0, (parseFloat(r.otherSales) || 0) - saleTotal));
          return r;
        };
        if (bDay._rowIndex) updateRowByIndex(SHEETS.BUSINESS_DAYS, bDay._rowIndex, revertDaySale);
        else updateRows(SHEETS.BUSINESS_DAYS, r => r.dayId === bDay.dayId, revertDaySale);
      }
    }

    // Return items back into stock
    const saleItems = typeof findRowsByText_ === 'function'
      ? findRowsByText_(SHEETS.SALE_ITEMS, 'receiptNo', receiptNo)
      : findRows(SHEETS.SALE_ITEMS, r => r.receiptNo === receiptNo);
    const returnMovements = saleItems.map(it => ({
      branchId: sale.branchId,
      sku: it.sku,
      type: 'VOID',
      qtyIn: parseFloat(it.qty) || 0,
      qtyOut: 0,
      refDoc: receiptNo,
      note: `ยกเลิกบิล ${receiptNo}: ${reason}`
    }));

    if (returnMovements.length > 0) {
      applyStockMovements(returnMovements, sessionUser.userId, { skipLock: true });
    }

    logAudit(sessionUser.userId, 'VOID_RECEIPT', 'Sales', { receiptNo, reason });

    return {
      ok: true,
      receiptNo: receiptNo,
      message: `ยกเลิกใบเสร็จเลขที่ ${receiptNo} เรียบร้อยแล้ว (คืนสต๊อกสำเร็จ)`
    };
  } finally {
    lock.releaseLock();
  }
}

function getRecentSalesRows_(limit = 100) {
  const sheet = getSheet(SHEETS.SALES);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const headers = getSheetHeaders_(SHEETS.SALES, sheet);
  const numRows = Math.min(limit, lastRow - 1);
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

function getRecentSales(branchId = '', limit = 50) {
  const fetchLimit = Math.max(250, parseInt(limit, 10) || 50);
  const recentRows = typeof getRecentRows_ === 'function'
    ? getRecentRows_(SHEETS.SALES, fetchLimit)
    : getRecentSalesRows_(fetchLimit);
  const sales = branchId ? recentRows.filter(r => r.branchId === branchId) : recentRows;
  return sales.reverse().slice(0, limit);
}

function getReceiptDetails(receiptNo) {
  const sale = typeof findRowsByText_ === 'function'
    ? (findRowsByText_(SHEETS.SALES, 'receiptNo', receiptNo)[0] || null)
    : findRow(SHEETS.SALES, r => r.receiptNo === receiptNo);
  if (!sale) throw new Error('ไม่พบข้อมูลใบเสร็จ');

  const items = typeof findRowsByText_ === 'function'
    ? findRowsByText_(SHEETS.SALE_ITEMS, 'receiptNo', receiptNo)
    : findRows(SHEETS.SALE_ITEMS, r => r.receiptNo === receiptNo);
  const storeInfo = getReceiptStoreInfo(sale.branchId);

  return {
    sale: sale,
    items: items,
    store: storeInfo
  };
}

function getTodaySalesForVoid(branchId = '', dateStr = '') {
  let targetDate = dateStr;
  if (!targetDate) {
    try {
      targetDate = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
    } catch (e) {
      const bkk = new Date(Date.now() + (7 * 3600 * 1000));
      targetDate = bkk.toISOString().slice(0, 10);
    }
  }

  const recentRows = typeof getRecentRows_ === 'function'
    ? getRecentRows_(SHEETS.SALES, 250)
    : getRecentSalesRows_(250);
  const sales = recentRows.filter(r => {
    if (branchId && r.branchId !== branchId) return false;
    if (!r.ts) return false;
    let rowDate = '';
    try {
      rowDate = Utilities.formatDate(new Date(r.ts), 'Asia/Bangkok', 'yyyy-MM-dd');
    } catch (e) {
      const bkk = new Date(new Date(r.ts).getTime() + (7 * 3600 * 1000));
      rowDate = bkk.toISOString().slice(0, 10);
    }
    return rowDate === targetDate;
  });

  sales.sort((a, b) => new Date(b.ts || 0) - new Date(a.ts || 0));

  return sales.map(s => ({
    receiptNo: s.receiptNo,
    ts: s.ts,
    branchId: s.branchId,
    stationId: s.stationId || 'POS-01',
    dayId: s.dayId || '',
    drawerId: s.drawerId || '',
    userId: s.userId || '',
    cashierName: s.cashierName || s.userId || '-',
    subtotal: parseFloat(s.subtotal || 0),
    discount: parseFloat(s.discount || 0),
    total: parseFloat(s.total || 0),
    received: parseFloat(s.received || 0),
    change: parseFloat(s.change || 0),
    payMethod: s.payMethod || 'CASH',
    status: s.status || 'PAID',
    voidBy: s.voidBy || '',
    voidAt: s.voidAt || '',
    voidReason: s.voidReason || ''
  }));
}
