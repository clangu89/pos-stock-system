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
    const msg = err && err.message ? err.message : String(err);
    if (msg.indexOf('UNAUTHORIZED:') === 0) {
      output = { ok: false, error: 'UNAUTHORIZED', message: msg.replace(/^UNAUTHORIZED:\s*/, '') };
    } else if (msg.indexOf('FORBIDDEN:') === 0) {
      output = { ok: false, error: 'FORBIDDEN', message: msg.replace(/^FORBIDDEN:\s*/, '') };
    } else {
      output = { ok: false, error: msg, message: msg };
    }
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
    const branchId = data.branchId || session.activeBranchId || (session.branchIds && session.branchIds.find(b => b && b !== '*')) || 'B01';
    requireBranchAccess_(session, branchId);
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
    if (!hasPermission(session, 'sales', 'view') && !hasPermission(session, 'stock', 'view')) {
      requireAuth(token, 'sales', 'view');
    }
    const branchId = data.branchId ? (requireBranchAccess_(session, data.branchId), data.branchId) : (session.activeBranchId || 'B01');
    return { ok: true, products: getProductsWithStock(branchId) };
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
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return receiveStock(data, session);
  }

  if (action === 'stock:adjust') {
    requireAuth(token, 'stock', 'adjust');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return adjustStock(data, session);
  }

  if (action === 'stock:transfer') {
    requireAuth(token, 'stock', 'transfer');
    requireBranchAccess_(session, data.fromBranchId);
    if (data.toBranchId) requireBranchAccess_(session, data.toBranchId);
    return transferStock(data, session);
  }

  if (action === 'stock:card') {
    requireAuth(token, 'stock', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, movements: getStockCard(data.sku, branchId, data.limit) };
  }

  if (action === 'stock:init') {
    requireAuth(token, 'stock', 'view');
    const branchId = data.branchId || session.activeBranchId || (session.branchIds && session.branchIds.find(b => b && b !== '*')) || 'B01';
    requireBranchAccess_(session, branchId);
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
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return checkoutSale(data, session);
  }

  if (action === 'sales:void') {
    requireAuth(token, 'sales', 'void');
    return voidReceipt(data.receiptNo, data.reason, session);
  }

  if (action === 'sales:recent') {
    requireAuth(token, 'sales', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, sales: getRecentSales(branchId, data.limit) };
  }

  if (action === 'sales:receipt') {
    if (!hasPermission(session, 'sales', 'view') && !hasPermission(session, 'reports', 'view')) {
      requireAuth(token, 'sales', 'view');
    }
    const receipt = getReceiptDetails(data.receiptNo);
    if (receipt && receipt.branchId) {
      requireBranchAccess_(session, receipt.branchId);
    }
    return { ok: true, receipt: receipt };
  }

  if (action === 'sales:todayReceipts') {
    requireAuth(token, 'sales', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, receipts: getTodaySalesForVoid(branchId, data.date) };
  }

  // --- Reports ---
  if (action === 'reports:init') {
    requireAuth(token, 'reports', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return {
      ok: true,
      branches: getBranchesList(),
      daily: getDailySalesReport(data.startDate, data.endDate, branchId),
      topSelling: getTopSellingReport(data.startDate, data.endDate, branchId, data.limit)
    };
  }

  if (action === 'reports:daily') {
    requireAuth(token, 'reports', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, data: getDailySalesReport(data.startDate, data.endDate, branchId) };
  }

  if (action === 'reports:topSelling') {
    requireAuth(token, 'reports', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, data: getTopSellingReport(data.startDate, data.endDate, branchId, data.limit) };
  }

  if (action === 'reports:stockValuation') {
    requireAuth(token, 'reports', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, data: getStockValuationReport(branchId) };
  }

  if (action === 'reports:receipts') {
    requireAuth(token, 'reports', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return {
      ok: true,
      data: getReceiptsList(
        data.startDate,
        data.endDate,
        branchId,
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
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, data: getFinanceOverview(data.startDate, data.endDate, branchId) };
  }

  if (action === 'finance:txns') {
    requireAuth(token, 'finance', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return { ok: true, data: getFinanceTxns(Object.assign({}, data, { branchId: branchId })) };
  }

  if (action === 'finance:createTxn') {
    requireAuth(token, 'finance', 'create');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return createFinanceTxn(data, session);
  }

  if (action === 'finance:voidTxn') {
    requireAuth(token, 'finance', 'void');
    return voidFinanceTxn(data, session);
  }

  if (action === 'finance:closingPreview') {
    requireAuth(token, 'finance', 'view');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    const preview = getCashClosingPreview(data.closeDate, data.branchId);
    return { ok: true, data: preview, ...preview };
  }

  if (action === 'finance:saveClosing') {
    requireAuth(token, 'finance', 'close');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    const result = saveCashClosing(data, session);
    const closingId = (result.closing && result.closing.closingId) || result.closingId || '';
    return { ok: true, data: result, closingId: closingId, ...result };
  }

  if (action === 'finance:closings') {
    requireAuth(token, 'finance', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    const result = getCashClosingsList(Object.assign({}, data, { branchId: branchId }));
    return { ok: true, data: result, ...result };
  }

  if (action === 'finance:getSettings') {
    requireAuth(token, 'finance', 'view');
    if (data.branchId) requireBranchAccess_(session, data.branchId);
    return getFinanceSettings(data.branchId);
  }

  if (action === 'finance:saveSettings') {
    requireAuth(token, 'finance', 'settings');
    if (data.branchId) requireBranchAccess_(session, data.branchId);
    return saveFinanceSettings(data, session);
  }

  if (action === 'finance:resetBranchSettings') {
    requireAuth(token, 'finance', 'settings');
    requireBranchAccess_(session, data.branchId);
    return resetBranchFinanceSettings(data.branchId, session);
  }

  // --- Day Control & Cash Drawer Operations ---
  if (action === 'finance:init') {
    if (!hasPermission(session, 'finance', 'view') && !hasPermission(session, 'sales', 'view')) {
      requireAuth(token, 'finance', 'view');
    }
    if (data.branchId) requireBranchAccess_(session, data.branchId);
    return getFinanceInitBundle(data, session);
  }

  if (action === 'finance:dayStatus') {
    if (!hasPermission(session, 'sales', 'view') && !hasPermission(session, 'finance', 'view')) {
      requireAuth(token, 'sales', 'view');
    }
    const branchId = data.branchId || session.activeBranchId || (session.branchIds && session.branchIds.find(b => b && b !== '*')) || 'B01';
    requireBranchAccess_(session, branchId);
    const stationId = data.stationId || 'POS-01';
    return getDayAndDrawerStatus(branchId, stationId, data.businessDate);
  }

  if (action === 'finance:openDay') {
    requireAuth(token, 'finance', 'dayControl');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return openBusinessDay(data, session);
  }

  if (action === 'finance:dayClosePreview') {
    requireAuth(token, 'finance', 'dayControl');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return getBusinessDayClosePreview(data);
  }

  if (action === 'finance:closeDay') {
    requireAuth(token, 'finance', 'dayControl');
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
    return closeBusinessDay(data, session);
  }

  if (action === 'finance:daysHistory') {
    requireAuth(token, 'finance', 'view');
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return getBusinessDaysHistory(Object.assign({}, data, { branchId: branchId }));
  }

  if (action === 'finance:openDrawer') {
    if (!hasPermission(session, 'sales', 'drawer') && !hasPermission(session, 'finance', 'close')) {
      requireAuth(token, 'sales', 'drawer');
    }
    requireBranchAccess_(session, data.branchId || session.activeBranchId || 'B01');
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
    return getCashDrawerClosePreview(data.drawerId, session);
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
    const branchId = resolveScopedBranchId_(session, data.branchId);
    return getCashDrawersList(Object.assign({}, data, { branchId: branchId }));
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
    requireAuth(token, 'admin', 'config');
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
    requireAuth(token, 'admin', 'config');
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
    if (!hasPermission(session, 'stock', 'view') && !hasPermission(session, 'admin', 'config')) {
      requireAuth(token, 'stock', 'view');
    }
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
    if (!hasPermission(session, 'stock', 'view') && !hasPermission(session, 'admin', 'config')) {
      requireAuth(token, 'stock', 'view');
    }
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
    requireAuth(token, 'admin', 'printer');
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
    requireAuth(token, 'admin', 'config');
    return {
      ok: true,
      preview: previewReceiptFormat(data.format, data.prefix, data.branch, data.runVal)
    };
  }

  throw new Error(`ไม่พบคำสั่ง (Action) [${action}] ในระบบ`);
}

function resolveScopedBranchId_(session, requestedBranchId) {
  const req = String(requestedBranchId || '').trim();
  if (req) {
    requireBranchAccess_(session, req);
    return req;
  }
  const userBranchIds = Array.isArray(session.branchIds)
    ? session.branchIds
    : String(session.branchIds || '').split(',').map(b => b.trim()).filter(Boolean);
  if (userBranchIds.includes('*') || session.roleId === 'admin' || session.roleName === 'Admin') {
    return '';
  }
  return session.activeBranchId || userBranchIds.find(b => b && b !== '*') || 'B01';
}
