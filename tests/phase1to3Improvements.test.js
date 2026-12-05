const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createGasMockContext } = require('./backend.mock.test.js');

test('Phase 1-3 Backend: finance:init bundle, updateRowByIndex, and Auth activeBranchId persistence', () => {
  const { sandbox } = createGasMockContext();
  sandbox.setupDatabase();
  const manager = sandbox.loginUser('admin', 'Admin1234!');

  // 1. finance:init returns dayDrawerStatus, settings, branches, lastClosedDay in 1 call
  const initRes = sandbox.routeAction('finance:init', manager.token, { branchId: 'B01' }, {});
  assert.strictEqual(initRes.ok, true);
  assert.ok(initRes.dayDrawerStatus);
  assert.ok(initRes.settings);
  assert.ok(Array.isArray(initRes.branches) && initRes.branches.length >= 1);

  // 2. updateRowByIndex updates a single row without rewriting whole sheet
  const p1 = sandbox.findRow('Products', r => r.sku === 'P1001');
  assert.ok(p1._rowIndex >= 2);
  const patched = sandbox.updateRowByIndex('Products', p1._rowIndex, { name: 'น้ำดื่มสิงห์ 600 มล. (อัปเดต)' });
  assert.strictEqual(patched.name, 'น้ำดื่มสิงห์ 600 มล. (อัปเดต)');
  const p1After = sandbox.findRow('Products', r => r.sku === 'P1001');
  assert.strictEqual(p1After.name, 'น้ำดื่มสิงห์ 600 มล. (อัปเดต)');

  // 3. Session sheet persists activeBranchId
  const sessRow = sandbox.findRow('Sessions', r => r.token === manager.token);
  assert.strictEqual(sessRow.activeBranchId, 'B01');

  // 4. normalizeRolePermissions_ includes dayControl
  const norm = sandbox.normalizeRolePermissions_('manager', { finance: { view: true } });
  assert.strictEqual(norm.finance.dayControl, true);
  assert.strictEqual(norm.finance.settings, true);
});

test('Phase 1-3 Backend: voidReceipt enforces lockLedgerAfterDayClose & decrements open drawer/day totals', () => {
  const { sandbox } = createGasMockContext();
  sandbox.setupDatabase();
  const manager = sandbox.loginUser('admin', 'Admin1234!');
  const cashier = sandbox.loginUser('cashier', 'Cashier1234!');

  // Open day + drawer on POS-01
  const dayRes = sandbox.openBusinessDay({ branchId: 'B01', businessDate: '2026-12-05', openingFloat: 1000 }, manager.user);
  const drwRes = sandbox.openCashDrawer({ branchId: 'B01', stationId: 'POS-01', shift: 'กะเช้า', openingFloat: 500 }, cashier.user);
  assert.strictEqual(drwRes.drawer.shiftLabel, 'กะเช้า');

  const p1 = sandbox.getTable('Products').rows.find(p => p.sku === 'P1001');
  const sale = sandbox.checkoutSale({
    branchId: 'B01',
    stationId: 'POS-01',
    payMethod: 'CASH',
    ts: '2026-12-05T04:00:00.000Z',
    received: 50,
    subtotal: 50,
    discount: 0,
    vat: 0,
    total: 50,
    change: 0,
    items: [{ sku: 'P1001', name: p1.name, unitPrice: 10, qty: 5, discount: 0, amount: 50 }]
  }, cashier.user);

  // Verify drawer cashSales = 50, expectedCash = 550
  let drw = sandbox.findRow('CashDrawers', r => r.drawerId === drwRes.drawer.drawerId);
  assert.strictEqual(drw.cashSales, 50);
  assert.strictEqual(drw.expectedCash, 550);

  // Void receipt while drawer & day are OPEN -> must decrement drawer & day totals
  const voidRes = sandbox.voidReceipt(sale.receiptNo, 'ลูกค้ายกเลิก', manager.user);
  assert.strictEqual(voidRes.ok, true);

  drw = sandbox.findRow('CashDrawers', r => r.drawerId === drwRes.drawer.drawerId);
  assert.strictEqual(drw.cashSales, 0);
  assert.strictEqual(drw.expectedCash, 500);
  assert.strictEqual(drw.saleCount, 0);

  const bDay = sandbox.findRow('BusinessDays', r => r.dayId === dayRes.day.dayId);
  assert.strictEqual(bDay.cashSales, 0);

  // Checkout another bill, close drawer & close day, then verify voidReceipt is blocked by lockLedgerAfterDayClose
  const sale2 = sandbox.checkoutSale({
    branchId: 'B01',
    stationId: 'POS-01',
    payMethod: 'CASH',
    ts: '2026-12-05T05:00:00.000Z',
    received: 20,
    subtotal: 20,
    discount: 0,
    vat: 0,
    total: 20,
    change: 0,
    items: [{ sku: 'P1001', name: p1.name, unitPrice: 10, qty: 2, discount: 0, amount: 20 }]
  }, cashier.user);

  sandbox.closeCashDrawer({ drawerId: drwRes.drawer.drawerId, actualCash: 520, cashDrop: 20 }, cashier.user);
  sandbox.closeBusinessDay({ branchId: 'B01', dayId: dayRes.day.dayId }, manager.user);

  assert.throws(() => {
    sandbox.voidReceipt(sale2.receiptNo, 'ขอยกเลิกย้อนหลัง', manager.user);
  }, /ได้ถูกปิดวันเรียบร้อยแล้ว/);
});

test('Phase 1-3 Backend: getBusinessDayClosePreview reconciles unassigned WARN-mode sales & enforces allowEditOpeningFloat', () => {
  const { sandbox } = createGasMockContext();
  sandbox.setupDatabase();
  const manager = sandbox.loginUser('admin', 'Admin1234!');
  const cashier = sandbox.loginUser('cashier', 'Cashier1234!');

  // Lock allowEditOpeningFloat = false
  sandbox.saveFinanceSettings({
    branchId: 'B01',
    settings: { allowEditOpeningFloat: false, openingFloatAmount: 1000, posDayDrawerPolicy: 'WARN' }
  }, manager.user);

  // Open day with manipulated float 9999 -> must be forced to 1000
  const dayRes = sandbox.openBusinessDay({ branchId: 'B01', businessDate: '2026-12-05', openingFloat: 9999 }, manager.user);
  assert.strictEqual(dayRes.day.openingFloat, 1000);

  // Open drawer on POS-01 only
  sandbox.openCashDrawer({ branchId: 'B01', stationId: 'POS-01', shift: 'กะเช้า', openingFloat: 500 }, cashier.user);

  const p1 = sandbox.getTable('Products').rows.find(p => p.sku === 'P1001');
  // Sale 1 on POS-01 (with drawer) = 30 THB
  sandbox.checkoutSale({
    branchId: 'B01',
    stationId: 'POS-01',
    payMethod: 'CASH',
    ts: '2026-12-05T06:00:00.000Z',
    received: 30, subtotal: 30, discount: 0, vat: 0, total: 30, change: 0,
    items: [{ sku: 'P1001', name: p1.name, unitPrice: 10, qty: 3, discount: 0, amount: 30 }]
  }, cashier.user);

  // Sale 2 on POS-02 (no drawer opened, WARN mode) = 40 THB
  sandbox.checkoutSale({
    branchId: 'B01',
    stationId: 'POS-02',
    payMethod: 'CASH',
    ts: '2026-12-05T06:05:00.000Z',
    received: 40, subtotal: 40, discount: 0, vat: 0, total: 40, change: 0,
    items: [{ sku: 'P1001', name: p1.name, unitPrice: 10, qty: 4, discount: 0, amount: 40 }]
  }, cashier.user);

  const preview = sandbox.getBusinessDayClosePreview({ branchId: 'B01', dayId: dayRes.day.dayId });
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.unassignedSales.cashSales, 40);
  assert.strictEqual(preview.cashSales, 70, 'Day close preview must include both POS-01 drawer sales (30) and POS-02 unassigned sales (40)');
});

test('Phase 1-3 Frontend: Expanded POS Layout, Finance Hub/Sub-screens, and Modals', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
  const routerJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'router.js'), 'utf8');
  const salesJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'modules', 'sales.js'), 'utf8');
  const financeJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'modules', 'finance.js'), 'utf8');
  const uiJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'ui.js'), 'utf8');

  // 1. Expanded POS layout & modals
  assert.ok(indexHtml.includes('id="mainContainer"'));
  assert.ok(indexHtml.includes('id="mainHeaderInner"'));
  assert.ok(indexHtml.includes('lg:grid-cols-[30%_minmax(0,1fr)]'));
  assert.ok(indexHtml.includes('id="posProductGrid" class="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 gap-1.5'));
  assert.ok(indexHtml.includes('id="posBillDiscountModal"'));
  assert.ok(indexHtml.includes('id="posSwitchStationModal"'));
  assert.ok(indexHtml.includes('id="posDrawerMovementModal"'));
  assert.ok(indexHtml.includes('id="financeVoidTxnModal"'));

  // 2. Finance Hub & Sub-screen cards
  assert.ok(indexHtml.includes('id="financeHubPanel"'));
  assert.ok(indexHtml.includes('id="financeBackToHubBtn"'));
  assert.ok(indexHtml.includes('id="financeHubCard_openday"'));
  assert.ok(indexHtml.includes('id="financeHubCard_drawers"'));
  assert.ok(indexHtml.includes('id="financeHubCard_closeday"'));
  assert.ok(indexHtml.includes('id="financeHubCard_pettycash"'));
  assert.ok(indexHtml.includes('id="financeHubCard_summary"'));
  assert.ok(indexHtml.includes('id="financeHubCard_settings"'));

  // 3. Router full-bleed & finance sub-route support
  assert.ok(routerJs.includes("hash.startsWith('finance')"));
  assert.ok(routerJs.includes("viewName.startsWith('finance_')"));
  assert.ok(routerJs.includes("FinanceModule.activate(financeSubScreen)"));

  // 4. SalesModule inline qty, modals & no duplicate keydown
  assert.ok(salesJs.includes('setItemQty('));
  assert.ok(salesJs.includes('openBillDiscountModal('));
  assert.ok(salesJs.includes('confirmSwitchStation('));
  assert.ok(salesJs.includes('confirmDrawerMovement('));
  assert.ok(salesJs.includes('window._posGlobalKeydownBound'));

  // 5. FinanceModule sub-screen & init bundle
  assert.ok(financeJs.includes('loadFinanceInitBundle('));
  assert.ok(financeJs.includes('applyFinanceSubScreen('));
  assert.ok(financeJs.includes('confirmVoidTxn('));

  // 6. UI ref-counter & safe toast
  assert.ok(uiJs.includes('loadingCount'));
  assert.ok(uiJs.includes('msgSpan.textContent'));
});
