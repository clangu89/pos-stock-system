/**
 * Reports.gs - Sales Analysis, Daily Summaries, Top Selling, and Stock Valuation
 */

function getDailySalesReport(startDateStr, endDateStr, branchId = '') {
  const salesTable = getTable(SHEETS.SALES);
  const itemsTable = getTable(SHEETS.SALE_ITEMS);

  const start = startDateStr ? new Date(startDateStr + 'T00:00:00+07:00') : new Date(Date.now() - 30 * 86400000);
  const end = endDateStr ? new Date(endDateStr + 'T23:59:59.999+07:00') : new Date();

  // Single-pass filter for valid & void sales
  const validSales = [];
  const validReceiptNos = new Set();
  let voidBills = 0;
  let voidAmount = 0;

  for (let i = 0; i < salesTable.rows.length; i++) {
    const s = salesTable.rows[i];
    if (branchId && s.branchId !== branchId) continue;
    const sDate = new Date(s.ts);
    if (sDate < start || sDate > end) continue;

    if (s.status === 'VOID') {
      voidBills++;
      voidAmount += parseFloat(s.total) || 0;
    } else {
      validSales.push(s);
      validReceiptNos.add(s.receiptNo);
    }
  }

  // Map receipt costs from items
  const receiptCostMap = {};
  for (let i = 0; i < itemsTable.rows.length; i++) {
    const it = itemsTable.rows[i];
    if (validReceiptNos.has(it.receiptNo)) {
      const lineCost = (parseFloat(it.qty) || 0) * (parseFloat(it.unitCost) || 0);
      receiptCostMap[it.receiptNo] = (receiptCostMap[it.receiptNo] || 0) + lineCost;
    }
  }

  // Aggregate by Date (yyyy-MM-dd)
  const dailyMap = {};
  let overallTotal = 0;
  let overallCost = 0;
  let overallDiscount = 0;
  let cashTotal = 0;
  let transferTotal = 0;

  for (let i = 0; i < validSales.length; i++) {
    const s = validSales[i];
    const dayKey = Utilities.formatDate(new Date(s.ts), 'Asia/Bangkok', 'yyyy-MM-dd');
    if (!dailyMap[dayKey]) {
      dailyMap[dayKey] = {
        date: dayKey,
        billsCount: 0,
        subtotal: 0,
        discount: 0,
        total: 0,
        cost: 0,
        profit: 0
      };
    }

    const t = parseFloat(s.total) || 0;
    const sub = parseFloat(s.subtotal) || 0;
    const disc = parseFloat(s.discount) || 0;
    const cost = receiptCostMap[s.receiptNo] || 0;

    dailyMap[dayKey].billsCount += 1;
    dailyMap[dayKey].subtotal += sub;
    dailyMap[dayKey].discount += disc;
    dailyMap[dayKey].total += t;
    dailyMap[dayKey].cost += cost;
    dailyMap[dayKey].profit += (t - cost);

    overallTotal += t;
    overallCost += cost;
    overallDiscount += disc;

    if (s.payMethod === 'CASH') {
      cashTotal += t;
    } else {
      transferTotal += t;
    }
  }

  const daysList = Object.keys(dailyMap).sort().map(k => {
    const d = dailyMap[k];
    d.subtotal = round2_(d.subtotal);
    d.discount = round2_(d.discount);
    d.total = round2_(d.total);
    d.cost = round2_(d.cost);
    d.profit = round2_(d.profit);
    return d;
  });

  return {
    summary: {
      totalBills: validSales.length,
      totalSales: round2_(overallTotal),
      totalCost: round2_(overallCost),
      totalProfit: round2_(overallTotal - overallCost),
      totalDiscount: round2_(overallDiscount),
      cashSales: round2_(cashTotal),
      transferSales: round2_(transferTotal),
      voidBills: voidBills,
      voidAmount: round2_(voidAmount),
      grossBills: validSales.length + voidBills
    },
    dailyList: daysList
  };
}

function getTopSellingReport(startDateStr, endDateStr, branchId = '', limit = 15) {
  const salesTable = getTable(SHEETS.SALES);
  const itemsTable = getTable(SHEETS.SALE_ITEMS);

  const start = startDateStr ? new Date(startDateStr + 'T00:00:00+07:00') : new Date(Date.now() - 30 * 86400000);
  const end = endDateStr ? new Date(endDateStr + 'T23:59:59.999+07:00') : new Date();

  const validReceipts = new Set();
  salesTable.rows.forEach(s => {
    if (s.status !== 'VOID') {
      if (!branchId || s.branchId === branchId) {
        const sDate = new Date(s.ts);
        if (sDate >= start && sDate <= end) {
          validReceipts.add(s.receiptNo);
        }
      }
    }
  });

  const productAgg = {};
  itemsTable.rows.forEach(it => {
    if (validReceipts.has(it.receiptNo)) {
      if (!productAgg[it.sku]) {
        productAgg[it.sku] = {
          sku: it.sku,
          name: it.name,
          barcode: it.barcode,
          qtySold: 0,
          totalRevenue: 0,
          totalCost: 0
        };
      }
      const q = parseFloat(it.qty) || 0;
      const amt = parseFloat(it.amount) || 0;
      const c = (parseFloat(it.unitCost) || 0) * q;
      productAgg[it.sku].qtySold += q;
      productAgg[it.sku].totalRevenue += amt;
      productAgg[it.sku].totalCost += c;
    }
  });

  const list = Object.keys(productAgg).map(k => {
    const item = productAgg[k];
    item.totalRevenue = round2_(item.totalRevenue);
    item.totalCost = round2_(item.totalCost);
    item.profit = round2_(item.totalRevenue - item.totalCost);
    return item;
  });

  list.sort((a, b) => b.totalRevenue - a.totalRevenue);
  return list.slice(0, limit);
}

function getStockValuationReport(branchId = '') {
  const products = getTable(SHEETS.PRODUCTS).rows;
  const balances = getTable(SHEETS.STOCK_BALANCE).rows;

  const stockMap = {};
  balances.forEach(b => {
    if (!branchId || b.branchId === branchId) {
      stockMap[b.sku] = (stockMap[b.sku] || 0) + (parseFloat(b.qty) || 0);
    }
  });

  let totalSkus = 0;
  let totalUnits = 0;
  let totalCostValue = 0;
  let totalRetailValue = 0;
  const lowStockItems = [];

  products.forEach(p => {
    if (String(p.active) !== 'false') {
      const q = stockMap[p.sku] !== undefined ? stockMap[p.sku] : 0;
      const cost = parseFloat(p.costPrice) || 0;
      const price = parseFloat(p.salePrice) || 0;
      const min = parseFloat(p.minStock) || 0;

      totalSkus += 1;
      totalUnits += q;
      totalCostValue += (q * cost);
      totalRetailValue += (q * price);

      if (q <= min) {
        lowStockItems.push({
          sku: p.sku,
          name: p.name,
          barcode: p.barcode,
          qty: q,
          minStock: min,
          unit: p.unit
        });
      }
    }
  });

  return {
    totalSkus,
    totalUnits,
    totalCostValue: round2_(totalCostValue),
    totalRetailValue: round2_(totalRetailValue),
    estimatedGrossProfit: round2_(totalRetailValue - totalCostValue),
    lowStockCount: lowStockItems.length,
    lowStockItems
  };
}

/**
 * ดึงรายการใบเสร็จรับเงินตามเงื่อนไข พร้อมข้อมูลสรุปยอด สำหรับหน้าจอตรวจสอบและพิมพ์ซ้ำ
 */
function getReceiptsList(startDateStr, endDateStr, branchId = '', status = '', payMethod = '', search = '', limit = 100) {
  const maxLimit = Math.max(1, parseInt(limit, 10) || 100);
  const rows = (!startDateStr && typeof getRecentRows_ === 'function')
    ? getRecentRows_(SHEETS.SALES, Math.max(300, maxLimit))
    : (getTable(SHEETS.SALES).rows || []);

  const start = startDateStr ? new Date(startDateStr + 'T00:00:00+07:00') : null;
  const end = endDateStr ? new Date(endDateStr + 'T23:59:59.999+07:00') : null;
  const searchLower = search ? String(search).trim().toLowerCase() : '';

  const matched = [];
  let totalAmount = 0;
  let paidBills = 0;
  let voidBills = 0;
  let voidAmount = 0;

  for (let i = 0; i < rows.length; i++) {
    const s = rows[i];
    if (!s || !s.receiptNo) continue;

    // กรองตามสาขา
    if (branchId && s.branchId !== branchId) continue;

    // กรองตามช่วงวันที่
    if (s.ts) {
      const sDate = new Date(s.ts);
      if (start && sDate < start) continue;
      if (end && sDate > end) continue;
    }

    // กรองตามสถานะ (PAID / VOID)
    const sStatus = String(s.status || 'PAID').toUpperCase();
    if (status && sStatus !== String(status).toUpperCase()) continue;

    // กรองตามวิธีชำระเงิน
    if (payMethod && String(s.payMethod || '').toUpperCase() !== String(payMethod).toUpperCase()) continue;

    // กรองตามคำค้นหา (เลขที่ใบเสร็จ, แคชเชียร์, รหัสผู้ใช้)
    if (searchLower) {
      const rNo = String(s.receiptNo || '').toLowerCase();
      const cName = String(s.cashierName || '').toLowerCase();
      const uId = String(s.userId || '').toLowerCase();
      if (!rNo.includes(searchLower) && !cName.includes(searchLower) && !uId.includes(searchLower)) {
        continue;
      }
    }

    matched.push(s);

    const amt = parseFloat(s.total) || 0;
    if (sStatus === 'VOID') {
      voidBills++;
      voidAmount += amt;
    } else {
      paidBills++;
      totalAmount += amt;
    }
  }

  // เรียงลำดับจากบิลล่าสุดไปเก่าสุด
  matched.sort((a, b) => {
    const tA = a.ts ? new Date(a.ts).getTime() : 0;
    const tB = b.ts ? new Date(b.ts).getTime() : 0;
    if (tB !== tA) return tB - tA;
    return (b._rowIndex || 0) - (a._rowIndex || 0);
  });

  const totalBills = matched.length;
  const receipts = matched.slice(0, maxLimit);

  return {
    receipts: receipts,
    summary: {
      totalBills: totalBills,
      paidBills: paidBills,
      voidBills: voidBills,
      totalAmount: round2_(totalAmount),
      voidAmount: round2_(voidAmount)
    }
  };
}
