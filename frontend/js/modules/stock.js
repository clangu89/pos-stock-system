/**
 * stock.js - Inventory Management, Catalog CRUD, Receive, Adjust, Transfer, and Stock Card
 */

const StockModule = {
  currentTab: 'products',
  products: [],
  categories: [],
  units: [],
  branches: [],
  activeBranchId: 'B01',
  productsPage: 1,
  productsPageSize: 50,
  _searchTimer: null,

  async activate() {
    this.activeBranchId = localStorage.getItem(CONFIG.STORAGE_KEYS.BRANCH_ID) || CONFIG.DEFAULT_BRANCH_ID;
    this.setupTabNavigation();
    await this.loadInitialData();
  },

  refreshData() {
    return this.loadInitialData();
  },

  setupTabNavigation() {
    const tabs = document.querySelectorAll('.stock-tab-btn');
    tabs.forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.tab;
        this.switchTab(tab);
      };
    });
  },

  switchTab(tabName) {
    this.currentTab = tabName;
    document.querySelectorAll('.stock-tab-btn').forEach(b => {
      const isAct = b.dataset.tab === tabName;
      b.className = isAct
        ? 'stock-tab-btn w-full px-3.5 py-2.5 rounded-2xl font-bold text-xs flex items-center gap-2.5 transition text-left cursor-pointer bg-emerald-600 text-white shadow-md'
        : 'stock-tab-btn w-full px-3.5 py-2.5 rounded-2xl font-bold text-xs flex items-center gap-2.5 transition text-left cursor-pointer text-slate-600 hover:text-slate-900 hover:bg-slate-100/80';
    });

    const mobileSelect = document.getElementById('stockMobileTabSelect');
    if (mobileSelect && mobileSelect.value !== tabName) {
      mobileSelect.value = tabName;
    }

    document.querySelectorAll('.stock-tab-content').forEach(c => {
      c.classList.add('hidden');
    });

    const target = document.getElementById(`stockTab_${tabName}`);
    if (target) target.classList.remove('hidden');

    if (tabName === 'products') this.renderProductsTable();
    else if (tabName === 'receive') this.initReceiveTab();
    else if (tabName === 'adjust') this.initAdjustTab();
    else if (tabName === 'transfer') this.initTransferTab();
    else if (tabName === 'card') this.initStockCardTab();
  },

  async loadInitialData() {
    UI.showLoading('กำลังโหลดข้อมูลสต๊อกสินค้า...');
    let res = null;
    try {
      res = await Api.call('stock:init', { branchId: this.activeBranchId });
    } catch (_) {
      res = null;
    }
    if (!res || !res.ok) {
      res = await Api.call('pos:init', { branchId: this.activeBranchId });
    }
    UI.hideLoading();

    if (res && res.ok) {
      this.products = res.products || [];
      this.categories = res.categories || [];
      this.units = res.units || [];
      this.branches = res.branches || [];
      this.productsPage = 1;

      this.populateBranchDropdowns();
      this.populateCategoryFilter();
      this.ensureProductDatalist();
      this.renderProductsTable(true);
    }
  },

  ensureProductDatalist() {
    let dl = document.getElementById('stockProductDatalist');
    if (!dl) {
      dl = document.createElement('datalist');
      dl.id = 'stockProductDatalist';
      document.body.appendChild(dl);
    }
    dl.innerHTML = this.products.map(p => {
      const safeSku = typeof escapeHtml === 'function' ? escapeHtml(p.sku) : p.sku;
      const safeName = typeof escapeHtml === 'function' ? escapeHtml(p.name) : p.name;
      return `<option value="${safeSku}">${safeSku} - ${safeName} (คงเหลือ: ${p.stockQty ?? 0})</option>`;
    }).join('');
  },

  populateBranchDropdowns() {
    const selects = ['stockBranchFilter', 'receiveBranchSelect', 'adjustBranchSelect', 'transferFromBranch', 'transferToBranch', 'cardBranchSelect'];
    selects.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = this.branches.map(b => `
        <option value="${b.branchId}" ${b.branchId === this.activeBranchId ? 'selected' : ''}>${b.name} (${b.code})</option>
      `).join('');
    });
  },

  populateCategoryFilter() {
    const select = document.getElementById('stockCategoryFilter');
    if (!select) return;
    select.innerHTML = '<option value="ALL">ทุกหมวดหมู่</option>' + this.categories.map(c => `
      <option value="${c.categoryId}">${c.name}</option>
    `).join('');
  },

  renderProductsTable(immediate = false) {
    if (!immediate && typeof document !== 'undefined' && document.activeElement && document.activeElement.id === 'stockSearchInput') {
      if (this._searchTimer) clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => {
        this.productsPage = 1;
        this._renderProductsTableNow();
      }, 150);
      return;
    }
    if (immediate) {
      this.productsPage = 1;
    }
    this._renderProductsTableNow();
  },

  setProductsPage(page) {
    this.productsPage = Math.max(1, page);
    this._renderProductsTableNow();
  },

  _renderProductsTableNow() {
    const tbody = document.getElementById('stockProductsTableBody');
    if (!tbody) return;

    const catFilter = document.getElementById('stockCategoryFilter')?.value || 'ALL';
    const search = (document.getElementById('stockSearchInput')?.value || '').toLowerCase().trim();
    const lowStockOnly = document.getElementById('stockLowStockOnlyCheck')?.checked || false;

    let list = this.products;

    if (catFilter !== 'ALL') {
      list = list.filter(p => p.categoryId === catFilter);
    }
    if (search) {
      list = list.filter(p =>
        (p.name && p.name.toLowerCase().includes(search)) ||
        (p.sku && p.sku.toLowerCase().includes(search)) ||
        (p.barcode && p.barcode.toLowerCase().includes(search))
      );
    }
    if (lowStockOnly) {
      list = list.filter(p => (p.stockQty || 0) <= (p.minStock || 0));
    }

    const total = list.length;
    const pageSize = this.productsPageSize || 50;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (this.productsPage > totalPages) this.productsPage = totalPages;
    if (this.productsPage < 1) this.productsPage = 1;

    if (total === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-400">ไม่พบรายการสินค้า</td></tr>`;
      this.renderProductsPagination(0, 1, 1);
      return;
    }

    const startIdx = (this.productsPage - 1) * pageSize;
    const pageItems = list.slice(startIdx, startIdx + pageSize);

    tbody.innerHTML = pageItems.map((p) => {
      const stock = p.stockQty !== undefined ? p.stockQty : 0;
      const min = p.minStock || 0;
      const isLow = stock <= min;

      return `
        <tr class="border-b border-slate-100 hover:bg-slate-50 text-sm">
          <td class="py-3 px-3 font-mono font-bold text-slate-600">${p.sku}</td>
          <td class="py-3 px-3 font-mono text-xs text-slate-400">${p.barcode || '-'}</td>
          <td class="py-3 px-3 font-bold text-slate-900">${p.name}</td>
          <td class="py-3 px-3 text-slate-600 text-xs">${p.unit || 'ชิ้น'}</td>
          <td class="py-3 px-3 text-right font-mono text-slate-600">฿${(parseFloat(p.costPrice) || 0).toFixed(2)}</td>
          <td class="py-3 px-3 text-right font-mono font-bold text-blue-600">฿${(parseFloat(p.salePrice) || 0).toFixed(2)}</td>
          <td class="py-3 px-3 text-center">
            <span class="px-2.5 py-1 rounded-full font-extrabold text-xs ${isLow ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}">
              ${stock}
            </span>
          </td>
          <td class="py-3 px-3 text-right">
            <button onclick="StockModule.openProductModal('${p.sku}')" class="px-2 py-1 text-xs font-bold text-blue-600 hover:bg-blue-50 rounded-lg">แก้ไข</button>
            <button onclick="StockModule.deleteProduct('${p.sku}')" class="px-2 py-1 text-xs font-bold text-rose-600 hover:bg-rose-50 rounded-lg ml-1">ลบ</button>
          </td>
        </tr>
      `;
    }).join('');

    this.renderProductsPagination(total, this.productsPage, totalPages);
  },

  renderProductsPagination(total, page, totalPages) {
    const tbody = document.getElementById('stockProductsTableBody');
    if (!tbody) return;
    let pagEl = document.getElementById('stockProductsPagination');
    if (!pagEl) {
      const tableWrap = tbody.closest('.overflow-x-auto') || tbody.closest('table');
      if (!tableWrap || !tableWrap.parentNode) return;
      pagEl = document.createElement('div');
      pagEl.id = 'stockProductsPagination';
      pagEl.className = 'flex items-center justify-between pt-3 text-xs text-slate-500';
      tableWrap.parentNode.insertBefore(pagEl, tableWrap.nextSibling);
    }
    if (total === 0) {
      pagEl.innerHTML = '';
      return;
    }
    const prevDisabled = page <= 1 ? 'disabled class="px-3 py-1 rounded-lg border border-slate-200 text-slate-300 cursor-not-allowed"' : 'class="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"';
    const nextDisabled = page >= totalPages ? 'disabled class="px-3 py-1 rounded-lg border border-slate-200 text-slate-300 cursor-not-allowed"' : 'class="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"';
    pagEl.innerHTML = `
      <span>แสดง ${((page - 1) * (this.productsPageSize || 50)) + 1}-${Math.min(page * (this.productsPageSize || 50), total)} จาก ${total.toLocaleString()} รายการ</span>
      <div class="flex items-center gap-2">
        <button type="button" onclick="StockModule.setProductsPage(${page - 1})" ${prevDisabled}>◀ ก่อนหน้า</button>
        <span class="font-bold text-slate-700">หน้า ${page} / ${totalPages}</span>
        <button type="button" onclick="StockModule.setProductsPage(${page + 1})" ${nextDisabled}>ถัดไป ▶</button>
      </div>
    `;
  },

  // --- Product Modal CRUD ---
  openProductModal(sku = '') {
    const isEdit = !!sku;
    document.getElementById('productModalTitle').textContent = isEdit ? 'แก้ไขข้อมูลสินค้า' : 'เพิ่มสินค้าใหม่';

    // Populate Category & Unit Select in Modal
    const catSelect = document.getElementById('prodModalCategory');
    if (catSelect) {
      catSelect.innerHTML = this.categories.map(c => `<option value="${c.categoryId}">${c.name}</option>`).join('');
    }

    const unitSelect = document.getElementById('prodModalUnit');
    if (unitSelect) {
      unitSelect.innerHTML = this.units.map(u => `<option value="${u.name}">${u.name}</option>`).join('');
    }

    if (isEdit) {
      const p = this.products.find(x => x.sku === sku);
      if (!p) return;
      document.getElementById('prodModalSku').value = p.sku;
      document.getElementById('prodModalSku').disabled = true;
      document.getElementById('prodModalBarcode').value = p.barcode || '';
      document.getElementById('prodModalName').value = p.name || '';
      document.getElementById('prodModalCategory').value = p.categoryId || '';
      document.getElementById('prodModalUnit').value = p.unit || 'ชิ้น';
      document.getElementById('prodModalCost').value = p.costPrice || 0;
      document.getElementById('prodModalPrice').value = p.salePrice || 0;
      document.getElementById('prodModalMin').value = p.minStock || 0;
    } else {
      document.getElementById('prodModalSku').value = 'P' + (1000 + this.products.length + 1);
      document.getElementById('prodModalSku').disabled = false;
      document.getElementById('prodModalBarcode').value = '';
      document.getElementById('prodModalName').value = '';
      document.getElementById('prodModalCost').value = '0';
      document.getElementById('prodModalPrice').value = '0';
      document.getElementById('prodModalMin').value = '10';
    }

    UI.openModal('productEditModal');
  },

  async saveProductModal() {
    const sku = document.getElementById('prodModalSku').value.trim();
    const name = document.getElementById('prodModalName').value.trim();
    if (!sku || !name) {
      UI.showToast('กรุณากรอกรหัสสินค้าและชื่อสินค้า', 'warning');
      return;
    }

    const payload = {
      sku: sku,
      barcode: document.getElementById('prodModalBarcode').value.trim(),
      name: name,
      categoryId: document.getElementById('prodModalCategory').value,
      unit: document.getElementById('prodModalUnit').value,
      costPrice: parseFloat(document.getElementById('prodModalCost').value) || 0,
      salePrice: parseFloat(document.getElementById('prodModalPrice').value) || 0,
      minStock: parseFloat(document.getElementById('prodModalMin').value) || 0,
      active: true
    };

    UI.showLoading('กำลังบันทึกสินค้า...');
    let res;
    try {
      res = await Api.call('products:save', payload);
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok) {
      UI.closeModal('productEditModal');
      UI.showToast('บันทึกสินค้าเรียบร้อยแล้ว', 'success');
      const idx = this.products.findIndex(p => p.sku === payload.sku);
      if (idx >= 0) {
        this.products[idx] = { ...this.products[idx], ...payload, ...(res.product || {}) };
      } else {
        this.products.push({ stockQty: 0, ...payload, ...(res.product || {}) });
      }
      this.ensureProductDatalist();
      this.renderProductsTable(true);
    } else {
      UI.showToast(`บันทึกไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  },

  async deleteProduct(sku) {
    const ok = await UI.confirmDialog('ยืนยันลบสินค้า', `คุณต้องการลบสินค้า SKU ${sku} ใช่หรือไม่?`);
    if (!ok) return;

    UI.showLoading('กำลังลบสินค้า...');
    let res;
    try {
      res = await Api.call('products:delete', { sku });
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok) {
      UI.showToast('ลบสินค้าสำเร็จ', 'success');
      this.products = this.products.filter(p => p.sku !== sku);
      this.ensureProductDatalist();
      this._renderProductsTableNow();
    } else {
      UI.showToast(`ลบไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  },

  // --- Receive Stock ---
  receiveItems: [],
  initReceiveTab() {
    this.receiveItems = [];
    this.renderReceiveItemsTable();
  },

  addReceiveItemRow() {
    if (this.products.length === 0) return;
    const p = this.products[0];
    this.receiveItems.push({
      sku: p.sku,
      qty: 10,
      costPrice: p.costPrice || 0
    });
    this.renderReceiveItemsTable();
  },

  renderReceiveItemsTable() {
    const tbody = document.getElementById('receiveItemsTableBody');
    if (!tbody) return;

    this.ensureProductDatalist();

    if (this.receiveItems.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center py-6 text-slate-400">ยังไม่มีรายการ กดปุ่ม "+ เพิ่มรายการรับเข้า" ด้านบน</td></tr>`;
      return;
    }

    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v ?? ''));
    tbody.innerHTML = this.receiveItems.map((it, idx) => {
      const prod = this.products.find(p => p.sku === it.sku);
      return `
      <tr class="border-b border-slate-100">
        <td class="py-2 px-3">
          <input type="text" list="stockProductDatalist" value="${esc(it.sku)}" oninput="StockModule.updateReceiveItem(${idx}, 'sku', this.value)" placeholder="พิมพ์/เลือก SKU..." class="w-full text-xs p-1.5 rounded-lg border border-slate-200 font-mono">
          <div id="receive_name_${idx}" class="text-[10px] text-slate-400 truncate mt-0.5">${prod ? esc(prod.name) : 'ไม่พบ SKU ในระบบ'}</div>
        </td>
        <td class="py-2 px-3">
          <input type="number" step="1" min="1" value="${it.qty}" oninput="StockModule.updateReceiveItem(${idx}, 'qty', this.value)" class="w-24 text-right text-xs p-1.5 rounded-lg border border-slate-200">
        </td>
        <td class="py-2 px-3">
          <input type="number" id="receive_cost_${idx}" step="0.5" min="0" value="${it.costPrice}" oninput="StockModule.updateReceiveItem(${idx}, 'costPrice', this.value)" class="w-24 text-right text-xs p-1.5 rounded-lg border border-slate-200">
        </td>
        <td id="receive_total_${idx}" class="py-2 px-3 text-right font-mono font-bold text-xs">
          ฿${((it.qty || 0) * (it.costPrice || 0)).toFixed(2)}
        </td>
        <td class="py-2 px-3 text-center">
          <button onclick="StockModule.removeReceiveItem(${idx})" class="text-rose-500 font-bold hover:bg-rose-50 px-2 py-1 rounded">✕</button>
        </td>
      </tr>
    `;
    }).join('');
  },

  updateReceiveItem(idx, key, value) {
    const it = this.receiveItems[idx];
    if (!it) return;
    if (key === 'qty') {
      it.qty = parseFloat(value) || 0;
    } else if (key === 'costPrice') {
      it.costPrice = parseFloat(value) || 0;
    } else if (key === 'sku') {
      it.sku = String(value || '').trim();
      const p = this.products.find(x => x.sku === it.sku);
      const nameEl = document.getElementById(`receive_name_${idx}`);
      if (nameEl) nameEl.textContent = p ? p.name : 'ไม่พบ SKU ในระบบ';
      if (p) {
        it.costPrice = p.costPrice || 0;
        const costEl = document.getElementById(`receive_cost_${idx}`);
        if (costEl) costEl.value = it.costPrice;
      }
    }
    const totalEl = document.getElementById(`receive_total_${idx}`);
    if (totalEl) {
      totalEl.textContent = `฿${((it.qty || 0) * (it.costPrice || 0)).toFixed(2)}`;
    }
  },

  removeReceiveItem(idx) {
    this.receiveItems.splice(idx, 1);
    this.renderReceiveItemsTable();
  },

  async submitReceiveStock() {
    if (this.receiveItems.length === 0) {
      UI.showToast('ไม่มีรายการสินค้าที่รับเข้า', 'warning');
      return;
    }

    for (let i = 0; i < this.receiveItems.length; i++) {
      const it = this.receiveItems[i];
      if (!it.sku || !this.products.some(p => p.sku === it.sku)) {
        UI.showToast(`รายการที่ ${i + 1}: ไม่พบ SKU "${it.sku || '-'}" ในระบบ`, 'warning');
        return;
      }
      if (!(parseFloat(it.qty) > 0)) {
        UI.showToast(`รายการที่ ${i + 1} (${it.sku}): จำนวนรับเข้าต้องมากกว่า 0`, 'warning');
        return;
      }
    }

    const branchId = document.getElementById('receiveBranchSelect').value;
    const noteEl = document.getElementById('receiveNoteInput');
    const note = noteEl ? noteEl.value : '';

    UI.showLoading('กำลังบันทึกการรับสินค้าเข้าสต๊อก...');
    let res;
    try {
      res = await Api.call('stock:receive', {
        branchId,
        items: this.receiveItems,
        note
      });
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok) {
      UI.showToast(`รับสินค้าเข้าสต๊อกสำเร็จ! เลขที่ใบรับ: ${res.docNo}`, 'success');
      if (branchId === this.activeBranchId) {
        this.receiveItems.forEach(it => {
          const p = this.products.find(x => x.sku === it.sku);
          if (p) {
            p.stockQty = (parseFloat(p.stockQty) || 0) + (parseFloat(it.qty) || 0);
          }
        });
      }
      if (noteEl) noteEl.value = '';
      this.initReceiveTab();
      this.ensureProductDatalist();
      this._renderProductsTableNow();
    } else {
      UI.showToast(`บันทึกไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  },

  // --- Adjust Stock ---
  initAdjustTab() {
    const tbody = document.getElementById('adjustItemsTableBody');
    if (!tbody) return;

    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v ?? ''));
    tbody.innerHTML = this.products.map((p, idx) => `
      <tr class="border-b border-slate-100 text-sm">
        <td class="py-2.5 px-3 font-mono font-bold">${esc(p.sku)}</td>
        <td class="py-2.5 px-3 font-bold">${esc(p.name)}</td>
        <td class="py-2.5 px-3 text-center font-bold text-slate-700">${p.stockQty || 0}</td>
        <td class="py-2.5 px-3 text-center">
          <input type="number" id="adj_actual_${idx}" data-sku="${esc(p.sku)}" data-curr="${p.stockQty || 0}"
                 value="${p.stockQty || 0}" onchange="StockModule.calcAdjustDiff(${idx})"
                 class="w-24 text-center p-1.5 rounded-lg border border-slate-200 font-bold">
        </td>
        <td class="py-2.5 px-3 text-center font-mono font-extrabold text-xs" id="adj_diff_${idx}">
          0
        </td>
        <td class="py-2.5 px-3">
          <input type="text" id="adj_note_${idx}" placeholder="ระบุเหตุผล (ถ้ามี)" class="w-full text-xs p-1.5 rounded-lg border border-slate-200">
        </td>
      </tr>
    `).join('');
  },

  calcAdjustDiff(idx) {
    const actualInput = document.getElementById(`adj_actual_${idx}`);
    const diffEl = document.getElementById(`adj_diff_${idx}`);
    if (!actualInput || !diffEl) return;

    const actual = parseFloat(actualInput.value) || 0;
    const curr = parseFloat(actualInput.dataset.curr) || 0;
    const diff = actual - curr;

    if (diff > 0) {
      diffEl.textContent = `+${diff}`;
      diffEl.className = 'py-2.5 px-3 text-center font-mono font-extrabold text-xs text-emerald-600';
    } else if (diff < 0) {
      diffEl.textContent = `${diff}`;
      diffEl.className = 'py-2.5 px-3 text-center font-mono font-extrabold text-xs text-rose-600';
    } else {
      diffEl.textContent = '0';
      diffEl.className = 'py-2.5 px-3 text-center font-mono font-extrabold text-xs text-slate-400';
    }
  },

  async submitAdjustStock() {
    const branchId = document.getElementById('adjustBranchSelect').value;
    const noteEl = document.getElementById('adjustGeneralNote');
    const note = noteEl ? noteEl.value : '';

    const items = [];
    this.products.forEach((p, idx) => {
      const actualInput = document.getElementById(`adj_actual_${idx}`);
      const noteInput = document.getElementById(`adj_note_${idx}`);
      if (actualInput) {
        const actual = parseFloat(actualInput.value);
        const curr = parseFloat(actualInput.dataset.curr) || 0;
        if (!isNaN(actual) && actual !== curr) {
          items.push({
            sku: p.sku,
            actualQty: actual,
            note: noteInput ? noteInput.value : ''
          });
        }
      }
    });

    if (items.length === 0) {
      UI.showToast('ไม่มีรายการที่มีผลต่างการตรวจนับ', 'info');
      return;
    }

    const ok = await UI.confirmDialog('ยืนยันปรับยอดสต๊อก', `พบสินค้าที่มีผลต่างจำนวน ${items.length} รายการ ต้องการปรับปรุงยอดใช่หรือไม่?`);
    if (!ok) return;

    UI.showLoading('กำลังบันทึกการปรับปรุงยอดสต๊อก...');
    let res;
    try {
      res = await Api.call('stock:adjust', { branchId, items, note });
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok) {
      UI.showToast(`ปรับปรุงยอดสำเร็จ ${res.adjustedCount} รายการ! เลขที่: ${res.docNo}`, 'success');
      if (branchId === this.activeBranchId) {
        items.forEach(it => {
          const p = this.products.find(x => x.sku === it.sku);
          if (p) p.stockQty = it.actualQty;
        });
      }
      if (noteEl) noteEl.value = '';
      this.ensureProductDatalist();
      this._renderProductsTableNow();
      this.initAdjustTab();
    } else {
      UI.showToast(`ปรับปรุงยอดไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  },

  // --- Transfer Stock ---
  transferItems: [],
  initTransferTab() {
    this.transferItems = [];
    this.renderTransferItemsTable();
  },

  addTransferRow() {
    if (this.products.length === 0) return;
    this.transferItems.push({
      sku: this.products[0].sku,
      qty: 5
    });
    this.renderTransferItemsTable();
  },

  renderTransferItemsTable() {
    const tbody = document.getElementById('transferItemsTableBody');
    if (!tbody) return;

    this.ensureProductDatalist();

    if (this.transferItems.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="text-center py-6 text-slate-400">ยังไม่มีรายการโอนย้าย กด "+ เพิ่มรายการโอน"</td></tr>`;
      return;
    }

    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v ?? ''));
    tbody.innerHTML = this.transferItems.map((it, idx) => {
      const prod = this.products.find(p => p.sku === it.sku);
      return `
      <tr class="border-b border-slate-100">
        <td class="py-2 px-3">
          <input type="text" list="stockProductDatalist" value="${esc(it.sku)}" oninput="StockModule.updateTransferItem(${idx}, 'sku', this.value)" placeholder="พิมพ์/เลือก SKU..." class="w-full text-xs p-1.5 rounded-lg border border-slate-200 font-mono">
          <div id="transfer_name_${idx}" class="text-[10px] text-slate-400 truncate mt-0.5">${prod ? `${esc(prod.name)} (คงเหลือ: ${prod.stockQty ?? 0})` : 'ไม่พบ SKU ในระบบ'}</div>
        </td>
        <td class="py-2 px-3">
          <input type="number" min="1" value="${it.qty}" oninput="StockModule.updateTransferItem(${idx}, 'qty', this.value)" class="w-24 text-right text-xs p-1.5 rounded-lg border border-slate-200">
        </td>
        <td class="py-2 px-3 text-center">
          <button onclick="StockModule.transferItems.splice(${idx}, 1); StockModule.renderTransferItemsTable();" class="text-rose-500 font-bold hover:bg-rose-50 px-2 py-1 rounded">✕</button>
        </td>
      </tr>
    `;
    }).join('');
  },

  updateTransferItem(idx, key, value) {
    const it = this.transferItems[idx];
    if (!it) return;
    if (key === 'qty') {
      it.qty = parseFloat(value) || 0;
    } else if (key === 'sku') {
      it.sku = String(value || '').trim();
      const prod = this.products.find(p => p.sku === it.sku);
      const nameEl = document.getElementById(`transfer_name_${idx}`);
      if (nameEl) {
        nameEl.textContent = prod ? `${prod.name} (คงเหลือ: ${prod.stockQty ?? 0})` : 'ไม่พบ SKU ในระบบ';
      }
    }
  },

  async submitTransferStock() {
    const fromBranchId = document.getElementById('transferFromBranch').value;
    const toBranchId = document.getElementById('transferToBranch').value;
    const noteEl = document.getElementById('transferNoteInput');
    const note = noteEl ? noteEl.value : '';

    if (fromBranchId === toBranchId) {
      UI.showToast('สาขาต้นทางและปลายทางต้องไม่เป็นสาขาเดียวกัน', 'warning');
      return;
    }

    if (this.transferItems.length === 0) {
      UI.showToast('ไม่มีรายการสินค้าที่ต้องการโอนย้าย', 'warning');
      return;
    }

    for (let i = 0; i < this.transferItems.length; i++) {
      const it = this.transferItems[i];
      if (!it.sku || !this.products.some(p => p.sku === it.sku)) {
        UI.showToast(`รายการที่ ${i + 1}: ไม่พบ SKU "${it.sku || '-'}" ในระบบ`, 'warning');
        return;
      }
      if (!(parseFloat(it.qty) > 0)) {
        UI.showToast(`รายการที่ ${i + 1} (${it.sku}): จำนวนโอนย้ายต้องมากกว่า 0`, 'warning');
        return;
      }
    }

    UI.showLoading('กำลังบันทึกการโอนย้ายสินค้าระหว่างสาขา...');
    let res;
    try {
      res = await Api.call('stock:transfer', {
        fromBranchId,
        toBranchId,
        items: this.transferItems,
        note
      });
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok) {
      UI.showToast(`โอนย้ายสินค้าสำเร็จ! เลขที่เอกสาร: ${res.docNo}`, 'success');
      this.transferItems.forEach(it => {
        const p = this.products.find(x => x.sku === it.sku);
        if (!p) return;
        const qty = parseFloat(it.qty) || 0;
        if (fromBranchId === this.activeBranchId) {
          p.stockQty = (parseFloat(p.stockQty) || 0) - qty;
        } else if (toBranchId === this.activeBranchId) {
          p.stockQty = (parseFloat(p.stockQty) || 0) + qty;
        }
      });
      if (noteEl) noteEl.value = '';
      this.initTransferTab();
      this.ensureProductDatalist();
      this._renderProductsTableNow();
    } else {
      UI.showToast(`โอนย้ายไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  },

  // --- Stock Card Ledger ---
  initStockCardTab() {
    const select = document.getElementById('cardProductSelect');
    if (select) {
      const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v ?? ''));
      select.innerHTML = '<option value="">-- เลือกสินค้า --</option>' + this.products.map(p => `
        <option value="${esc(p.sku)}">${esc(p.sku)} - ${esc(p.name)}</option>
      `).join('');
    }
  },

  async loadStockCard() {
    const sku = document.getElementById('cardProductSelect').value;
    const branchId = document.getElementById('cardBranchSelect').value;
    const tbody = document.getElementById('stockCardTableBody');
    if (!tbody) return;

    if (!sku) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-slate-400">กรุณาเลือกสินค้า</td></tr>`;
      return;
    }

    UI.showLoading('กำลังโหลด Stock Card...');
    let res;
    try {
      res = await Api.call('stock:card', { sku, branchId, limit: 100 });
    } finally {
      UI.hideLoading();
    }

    if (res && res.ok && res.movements) {
      if (res.movements.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-slate-400">ไม่พบประวัติการเคลื่อนไหว</td></tr>`;
        return;
      }

      const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v ?? ''));
      tbody.innerHTML = res.movements.map(m => `
        <tr class="border-b border-slate-100 text-xs">
          <td class="py-2 px-3 text-slate-500">${new Date(m.ts).toLocaleString('th-TH')}</td>
          <td class="py-2 px-3 font-bold">${esc(m.type)}</td>
          <td class="py-2 px-3 font-mono">${esc(m.refDoc || '-')}</td>
          <td class="py-2 px-3 text-right font-bold text-emerald-600">${parseFloat(m.qtyIn) > 0 ? `+${m.qtyIn}` : '-'}</td>
          <td class="py-2 px-3 text-right font-bold text-rose-600">${parseFloat(m.qtyOut) > 0 ? `-${m.qtyOut}` : '-'}</td>
          <td class="py-2 px-3 text-right font-extrabold text-slate-900">${m.balanceAfter}</td>
          <td class="py-2 px-3 text-slate-500">${esc(m.note || '-')} (${esc(m.userId)})</td>
        </tr>
      `).join('');
    } else {
      UI.showToast(`โหลด Stock Card ไม่สำเร็จ: ${res?.error || res?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  }
};
