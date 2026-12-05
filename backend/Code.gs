/**
 * Code.gs - API Gateway, Action Router, and Request Handler
 */

function doGet(e) {
  const result = {
    ok: true,
    service: 'POS & Stock Management API',
    status: 'ONLINE',
    time: new Date().toISOString()
  };
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  clearExecutionContextCache();
  let output;
  try {
    let payload = {};
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    }

    const action = String(payload.action || '').trim();
    const token = payload.token || '';
    const data = payload.data || {};

    output = routeAction(action, token, data, e);
  } catch (err) {
    output = {
      ok: false,
      error: err.message || String(err)
    };
  }

  return ContentService.createTextOutput(JSON.stringify(output))
    .setMimeType(ContentService.MimeType.JSON);
}

function routeAction(action, token, data, reqContext) {
  // --- Public Actions ---
  if (action === 'ping') {
    return { ok: true, pong: true, time: new Date().toISOString() };
  }

  if (action === 'setup') {
    const usersSheet = getSheet(SHEETS.USERS);
    if (usersSheet.getLastRow() > 1) {
      const session = verifySession(token);
      if (!session || !hasPermission(session, 'admin', 'config')) {
        return {
          ok: false,
          error: 'UNAUTHORIZED',
          message: 'ระบบได้รับการติดตั้งเรียบร้อยแล้ว การรัน setup ใหม่ต้องใช้สิทธิ์ Admin เท่านั้น'
        };
      }
    }
    return setupDatabase();
  }

  if (action === 'public:branches') {
    const branches = getTable(SHEETS.BRANCHES).rows
      .filter(b => b.active !== false && String(b.active) !== 'false')
      .map(b => ({
        branchId: b.branchId,
        code: b.code,
        name: b.name
      }));
    return { ok: true, branches: branches };
  }

  if (action === 'login') {
    return loginUser(data.username, data.password, {
      userAgent: data.userAgent || '',
      ip: data.ip || '',
      branchId: data.branchId || ''
    });
  }

  // --- Protected Actions (Require valid session) ---
  const session = verifySession(token);
  if (!session) {
    return {
      ok: false,
      error: 'UNAUTHORIZED',
      message: 'เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่'
    };
  }

  // --- Auth Session Actions ---
  if (action === 'auth:verify') {
    return { ok: true, user: session };
  }

  if (action === 'auth:logout') {
    logoutUser(token);
    return { ok: true };
  }

  if (action === 'auth:switchBranch') {
    return switchActiveBranch(token, data.branchId);
  }

  // --- High-Speed Initial POS Load (Products + Branches + Config + Profiles in 1 Call) ---
  if (action === 'pos:init') {
    const branchId = data.branchId || (session.branchIds && session.branchIds[0]) || 'B01';
    const stationId = data.stationId || 'POS-01';
    return {
      ok: true,
      products: getProductsWithStock(branchId),
      branches: getBranchesList(),
      configs: getAllConfigs(),
      receiptTexts: getReceiptStoreInfo(branchId),
      printProfiles: getPrintProfilesList(),
      categories: getCategories(),
      units: getUnits(),
      dayDrawerStatus: getDayAndDrawerStatus(branchId, stationId)
    };
  }

  // --- Products Catalog ---
  if (action === 'products:list') {
    return { ok: true, products: getProductsWithStock(data.branchId) };
  }

  if (action === 'products:save') {
    requireAuth(token, 'stock', 'edit');
    return saveProduct(data, session);
  }

  if (action === 'products:delete') {
    requireAuth(token, 'stock', 'delete');
    return deleteProduct(data.sku, session);
  }

  // --- Stock Operations ---
  if (action === 'stock:receive') {
    requireAuth(token, 'stock', 'receive');
    return receiveStock(data, session);
  }

  if (action === 'stock:adjust') {
    requireAuth(token, 'stock', 'adjust');
    return adjustStock(data, session);
  }

  if (action === 'stock:transfer') {
    requireAuth(token, 'stock', 'transfer');
    return transferStock(data, session);
  }

  if (action === 'stock:card') {
    return { ok: true, movements: getStockCard(data.sku, data.branchId, data.limit) };
  }

  if (action === 'stock:init') {
    const branchId = data.branchId || session.activeBranchId || (session.branchIds && session.branchIds[0]) || 'B01';
    return {
      ok: true,
      products: getProductsWithStock(branchId),
      categories: getCategories(),
      units: getUnits(),
      branches: getBranchesList()
    };
  }

  // --- Sales Operations ---
  if (action === 'sales:checkout') {
    requireAuth(token, 'sales', 'create');
    return checkoutSale(data, session);
  }

  if (action === 'sales:void') {
    requireAuth(token, 'sales', 'void');
    return voidReceipt(data.receiptNo, data.reason, session);
  }

  if (action === 'sales:recent') {
    return { ok: true, sales: getRecentSales(data.branchId, data.limit) };
  }

  if (action === 'sales:receipt') {
    return { ok: true, receipt: getReceiptDetails(data.receiptNo) };
  }

  if (action === 'sales:todayReceipts') {
    requireAuth(token, 'sales', 'view');
    return { ok: true, receipts: getTodaySalesForVoid(data.branchId, data.date) };
  }

  // --- Reports ---
  if (action === 'reports:init') {
    requireAuth(token, 'reports', 'view');
    const branchId = data.branchId || '';
    return {
      ok: true,
      branches: getBranchesList(),
      daily: getDailySalesReport(data.startDate, data.endDate, branchId),
      topSelling: getTopSellingReport(data.startDate, data.endDate, branchId, data.limit)
    };
  }

  if (action === 'reports:daily') {
    requireAuth(token, 'reports', 'view');
    return { ok: true, data: getDailySalesReport(data.startDate, data.endDate, data.branchId) };
  }

  if (action === 'reports:topSelling') {
    requireAuth(token, 'reports', 'view');
    return { ok: true, data: getTopSellingReport(data.startDate, data.endDate, data.branchId, data.limit) };
  }

  if (action === 'reports:stockValuation') {
    requireAuth(token, 'reports', 'view');
    return { ok: true, data: getStockValuationReport(data.branchId) };
  }

  if (action === 'reports:receipts') {
    requireAuth(token, 'reports', 'view');
    return {
      ok: true,
      data: getReceiptsList(
        data.startDate,
        data.endDate,
        data.branchId,
        data.status,
        data.payMethod,
        data.search,
        data.limit
      )
    };
  }

  // --- Finance Operations ---
  if (action === 'finance:overview') {
    requireAuth(token, 'finance', 'view');
    return { ok: true, data: getFinanceOverview(data.startDate, data.endDate, data.branchId) };
  }

  if (action === 'finance:txns') {
    requireAuth(token, 'finance', 'view');
    return { ok: true, data: getFinanceTxns(data) };
  }

  if (action === 'finance:createTxn') {
    requireAuth(token, 'finance', 'create');
    return createFinanceTxn(data, session);
  }

  if (action === 'finance:voidTxn') {
    requireAuth(token, 'finance', 'void');
    return voidFinanceTxn(data, session);
  }

  if (action === 'finance:closingPreview') {
    requireAuth(token, 'finance', 'view');
    const preview = getCashClosingPreview(data.closeDate, data.branchId);
    return { ok: true, data: preview, ...preview };
  }

  if (action === 'finance:saveClosing') {
    requireAuth(token, 'finance', 'close');
    const result = saveCashClosing(data, session);
    const closingId = (result.closing && result.closing.closingId) || result.closingId || '';
    return { ok: true, data: result, closingId: closingId, ...result };
  }

  if (action === 'finance:closings') {
    requireAuth(token, 'finance', 'view');
    const result = getCashClosingsList(data);
    return { ok: true, data: result, ...result };
  }

  if (action === 'finance:getSettings') {
    requireAuth(token, 'finance', 'view');
    return getFinanceSettings(data.branchId);
  }

  if (action === 'finance:saveSettings') {
    requireAuth(token, 'finance', 'settings');
    return saveFinanceSettings(data, session);
  }

  if (action === 'finance:resetBranchSettings') {
    requireAuth(token, 'finance', 'settings');
    return resetBranchFinanceSettings(data.branchId, session);
  }

  // --- Day Control & Cash Drawer Operations ---
  if (action === 'finance:init') {
    if (!hasPermission(session, 'finance', 'view') && !hasPermission(session, 'sales', 'view')) {
      requireAuth(token, 'finance', 'view');
    }
    return getFinanceInitBundle(data, session);
  }

  if (action === 'finance:dayStatus') {
    if (!hasPermission(session, 'sales', 'view') && !hasPermission(session, 'finance', 'view')) {
      requireAuth(token, 'sales', 'view');
    }
    const branchId = data.branchId || (session.branchIds && session.branchIds[0]) || 'B01';
    const stationId = data.stationId || 'POS-01';
    return getDayAndDrawerStatus(branchId, stationId, data.businessDate);
  }

  if (action === 'finance:openDay') {
    requireAuth(token, 'finance', 'dayControl');
    return openBusinessDay(data, session);
  }

  if (action === 'finance:dayClosePreview') {
    requireAuth(token, 'finance', 'dayControl');
    return getBusinessDayClosePreview(data);
  }

  if (action === 'finance:closeDay') {
    requireAuth(token, 'finance', 'dayControl');
    return closeBusinessDay(data, session);
  }

  if (action === 'finance:daysHistory') {
    requireAuth(token, 'finance', 'view');
    return getBusinessDaysHistory(data);
  }

  if (action === 'finance:openDrawer') {
    if (!hasPermission(session, 'sales', 'drawer') && !hasPermission(session, 'finance', 'close')) {
      requireAuth(token, 'sales', 'drawer');
    }
    return openCashDrawer(data, session);
  }

  if (action === 'finance:drawerMovement') {
    if (!hasPermission(session, 'sales', 'drawer') && !hasPermission(session, 'finance', 'create')) {
      requireAuth(token, 'sales', 'drawer');
    }
    return recordDrawerMovement(data, session);
  }

  if (action === 'finance:drawerClosePreview') {
    if (!hasPermission(session, 'sales', 'drawer') && !hasPermission(session, 'finance', 'view')) {
      requireAuth(token, 'sales', 'drawer');
    }
    return getCashDrawerClosePreview(data.drawerId);
  }

  if (action === 'finance:closeDrawer') {
    if (!hasPermission(session, 'sales', 'drawer') && !hasPermission(session, 'finance', 'close')) {
      requireAuth(token, 'sales', 'drawer');
    }
    return closeCashDrawer(data, session);
  }

  if (action === 'finance:drawersList') {
    if (!hasPermission(session, 'sales', 'view') && !hasPermission(session, 'finance', 'view')) {
      requireAuth(token, 'finance', 'view');
    }
    return getCashDrawersList(data);
  }

  // --- Admin Operations ---
  if (action === 'admin:init') {
    return {
      ok: true,
      users: hasPermission(session, 'admin', 'users') ? getUsersList() : [],
      roles: hasPermission(session, 'admin', 'roles') ? getRolesList() : [],
      branches: getBranchesList(),
      configs: getAllConfigs(),
      printProfiles: getPrintProfilesList(),
      categories: getCategories(),
      units: getUnits()
    };
  }

  if (action === 'admin:users') {
    requireAuth(token, 'admin', 'users');
    return { ok: true, users: getUsersList() };
  }

  if (action === 'admin:saveUser') {
    requireAuth(token, 'admin', 'users');
    return saveUserAccount(data, session);
  }

  if (action === 'admin:roles') {
    requireAuth(token, 'admin', 'roles');
    return { ok: true, roles: getRolesList() };
  }

  if (action === 'admin:saveRole') {
    requireAuth(token, 'admin', 'roles');
    return saveRolePermissions(data, session);
  }

  if (action === 'admin:branches') {
    return { ok: true, branches: getBranchesList() };
  }

  if (action === 'admin:saveBranch') {
    requireAuth(token, 'admin', 'config');
    return saveBranchData(data, session);
  }

  if (action === 'admin:deleteBranch') {
    requireAuth(token, 'admin', 'config');
    return deleteBranchData(data.branchId, session);
  }

  if (action === 'admin:configs') {
    return { ok: true, configs: getAllConfigs() };
  }

  if (action === 'admin:configsTable') {
    requireAuth(token, 'admin', 'config');
    return { ok: true, configs: getConfigsTable() };
  }

  if (action === 'admin:saveConfigItem') {
    requireAuth(token, 'admin', 'config');
    return saveConfigItem(data, session);
  }

  if (action === 'admin:deleteConfigItem') {
    requireAuth(token, 'admin', 'config');
    return deleteConfigItem(data.key, session);
  }

  if (action === 'admin:saveConfigs') {
    requireAuth(token, 'admin', 'config');
    return saveBatchConfigs(data, session);
  }

  // --- Admin: Categories CRUD ---
  if (action === 'admin:categories') {
    return { ok: true, categories: getCategories() };
  }

  if (action === 'admin:saveCategory') {
    requireAuth(token, 'stock', 'edit');
    return saveCategory(data, session);
  }

  if (action === 'admin:deleteCategory') {
    requireAuth(token, 'stock', 'delete');
    return deleteCategory(data.categoryId, session);
  }

  // --- Admin: Units CRUD ---
  if (action === 'admin:units') {
    return { ok: true, units: getUnits() };
  }

  if (action === 'admin:saveUnit') {
    requireAuth(token, 'stock', 'edit');
    return saveUnit(data, session);
  }

  if (action === 'admin:deleteUnit') {
    requireAuth(token, 'stock', 'delete');
    return deleteUnit(data.unitId, session);
  }

  // --- Admin: Receipt Text Customizations ---
  if (action === 'admin:receiptTexts') {
    requireAuth(token, 'admin', 'config');
    return { ok: true, data: getReceiptTextsList() };
  }

  if (action === 'admin:saveReceiptTexts') {
    requireAuth(token, 'admin', 'config');
    return saveReceiptTexts(data, session);
  }

  if (action === 'admin:deleteReceiptTexts') {
    requireAuth(token, 'admin', 'config');
    return deleteBranchReceiptTexts(data.branchId, session);
  }

  if (action === 'admin:printProfiles') {
    return { ok: true, profiles: getPrintProfilesList() };
  }

  if (action === 'admin:savePrintProfile') {
    requireAuth(token, 'admin', 'printer');
    return savePrintProfileData(data, session);
  }

  if (action === 'admin:auditLogs') {
    requireAuth(token, 'admin', 'audit');
    return { ok: true, logs: getAuditLogsList(data.limit) };
  }


  // --- Admin: Database Backup & Restore ---
  if (action === 'admin:backupStatus') {
    requireAuth(token, 'admin', 'backup');
    return getBackupStatus();
  }

  if (action === 'admin:exportBackup') {
    requireAuth(token, 'admin', 'backup');
    return exportDatabaseBackup(data, session);
  }

  if (action === 'admin:restoreBackup') {
    requireAuth(token, 'admin', 'backup');
    return restoreDatabaseBackup(data, session, token);
  }
  if (action === 'admin:previewReceipt') {
    return {
      ok: true,
      preview: previewReceiptFormat(data.format, data.prefix, data.branch, data.runVal)
    };
  }

  throw new Error(`ไม่พบคำสั่ง (Action) [${action}] ในระบบ`);
}
