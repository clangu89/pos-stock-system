/**
 * router.js - Client-side Hash Router and View Switcher with Permission Guards
 */

const Router = {
  currentView: 'login',
  previousView: null,

  init() {
    window.addEventListener('hashchange', () => this.handleRoute());

    // Global System Shortcuts (F1: Manual, Esc: Return from Manual)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F1') {
        e.preventDefault();
        this.navigate('manual');
      } else if (e.key === 'Escape') {
        const openModals = Array.from(document.querySelectorAll('.fixed.inset-0.flex:not(.hidden)')).filter(m => m.id !== 'globalLoadingOverlay');
        if (openModals.length > 0) {
          e.preventDefault();
          const topModal = openModals[openModals.length - 1];
          if (topModal.id === 'confirmModal') {
            const cancelBtn = document.getElementById('confirmModalCancelBtn');
            if (cancelBtn) cancelBtn.click();
          } else if (typeof UI !== 'undefined' && typeof UI.closeModal === 'function') {
            UI.closeModal(topModal.id);
          } else {
            topModal.classList.remove('flex');
            topModal.classList.add('hidden');
          }
          return;
        }
        if (this.currentView === 'manual') {
          e.preventDefault();
          this.goBack();
        }
      }
    });

    this.handleRoute();
  },

  navigate(viewName) {
    if (this.currentView !== viewName && this.currentView !== 'manual') {
      this.previousView = this.currentView;
    }
    window.location.hash = `#${viewName}`;
  },

  goBack() {
    if (this.previousView && this.previousView !== 'manual') {
      this.navigate(this.previousView);
    } else {
      this.navigate(Auth.isLoggedIn() ? 'launcher' : 'login');
    }
  },

  handleRoute() {
    let hash = window.location.hash.replace('#', '').trim();
    if (!hash) {
      hash = Auth.isLoggedIn() ? 'launcher' : 'login';
    }

    // Support direct hash to topic e.g. #manual_sales
    if (hash.startsWith('manual_')) {
      const topicId = hash.replace('manual_', '');
      hash = 'manual';
      setTimeout(() => {
        if (typeof ManualModule !== 'undefined') {
          ManualModule.scrollToTopic(topicId);
        }
      }, 100);
    }

    // Auth Guard (exempt 'login' and 'manual' views)
    if (hash !== 'login' && hash !== 'manual' && !Auth.isLoggedIn()) {
      window.location.hash = '#login';
      return;
    }

    // Permission Guard
    if (hash === 'sales' && !Auth.hasPerm('sales', 'view')) {
      UI.showToast('คุณไม่มีสิทธิ์เข้าใช้งานระบบการขาย (POS)', 'warning');
      window.location.hash = '#launcher';
      return;
    }

    if (hash === 'stock' && !Auth.hasPerm('stock', 'view')) {
      UI.showToast('คุณไม่มีสิทธิ์เข้าใช้งานระบบสต๊อกสินค้า', 'warning');
      window.location.hash = '#launcher';
      return;
    }

    if (hash === 'reports' && !Auth.hasPerm('reports', 'view')) {
      UI.showToast('คุณไม่มีสิทธิ์เข้าใช้งานระบบรายงาน', 'warning');
      window.location.hash = '#launcher';
      return;
    }

    if (hash.startsWith('finance') && !Auth.hasPerm('finance', 'view')) {
      UI.showToast('คุณไม่มีสิทธิ์เข้าใช้งานระบบการเงิน', 'warning');
      window.location.hash = '#launcher';
      return;
    }

    if (hash === 'admin' && !Auth.hasPerm('admin', 'view')) {
      UI.showToast('คุณไม่มีสิทธิ์เข้าใช้งานระบบผู้ดูแลระบบ (Admin)', 'warning');
      window.location.hash = '#launcher';
      return;
    }

    this.switchView(hash);
  },

  switchView(viewName) {
    if (this.currentView !== viewName && this.currentView !== 'manual') {
      this.previousView = this.currentView;
    }
    this.currentView = viewName;

    const isFinanceSub = viewName.startsWith('finance_');
    const domViewName = (viewName === 'finance' || isFinanceSub) ? 'finance' : viewName;
    const financeSubScreen = isFinanceSub ? viewName.replace('finance_', '') : 'hub';

    // Hide all view containers
    const views = document.querySelectorAll('.view-screen');
    views.forEach(v => {
      v.classList.add('hidden');
      v.classList.remove('block', 'flex');
    });

    // Show target view container
    const target = document.getElementById(`view_${domViewName}`);
    if (target) {
      target.classList.remove('hidden');
      target.classList.add(domViewName === 'sales' ? 'flex' : 'block');
    }

    // Full-bleed viewport layout for POS sales screen
    const mainEl = document.getElementById('mainContainer') || document.querySelector('main');
    const headerInner = document.getElementById('mainHeaderInner');
    if (mainEl) {
      if (domViewName === 'sales') {
        mainEl.className = 'flex-1 w-full max-w-none p-2 sm:p-3 flex flex-col';
      } else {
        mainEl.className = 'flex-1 w-full max-w-7xl mx-auto p-4 sm:p-6 lg:p-8 flex flex-col';
      }
    }
    if (headerInner) {
      if (domViewName === 'sales') {
        headerInner.className = 'w-full max-w-none px-3 sm:px-4 h-12 flex items-center justify-between gap-3';
      } else {
        headerInner.className = 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4';
      }
    }

    // Update Header
    this.updateHeaderUI();

    // Trigger module lifecycle
    if (domViewName === 'launcher' && typeof LauncherModule !== 'undefined') {
      LauncherModule.render();
    } else if (domViewName === 'sales' && typeof SalesModule !== 'undefined') {
      SalesModule.activate();
    } else if (domViewName === 'stock' && typeof StockModule !== 'undefined') {
      StockModule.activate();
    } else if (domViewName === 'reports' && typeof ReportsModule !== 'undefined') {
      ReportsModule.activate();
    } else if (domViewName === 'finance' && typeof FinanceModule !== 'undefined') {
      FinanceModule.activate(financeSubScreen);
    } else if (domViewName === 'admin' && typeof AdminModule !== 'undefined') {
      AdminModule.activate();
    } else if (domViewName === 'manual' && typeof ManualModule !== 'undefined') {
      ManualModule.activate();
    }
  },

  updateHeaderUI() {
    const header = document.getElementById('mainHeader');
    if (!header) return;

    // Header is always visible so user manual and system branding are accessible from all views
    header.classList.remove('hidden');

    const isLoggedIn = typeof Auth !== 'undefined' && Auth.isLoggedIn && Auth.isLoggedIn();
    const launcherBtn = document.getElementById('headerLauncherBtn');
    const branchContainer = document.getElementById('headerBranchContainer');
    const userContainer = document.getElementById('headerUserContainer');
    const logoutBtn = document.getElementById('headerLogoutBtn');

    if (launcherBtn) launcherBtn.style.display = isLoggedIn ? '' : 'none';
    if (branchContainer) branchContainer.style.display = isLoggedIn ? '' : 'none';
    if (userContainer) userContainer.style.display = isLoggedIn ? '' : 'none';
    if (logoutBtn) logoutBtn.style.display = isLoggedIn ? '' : 'none';

    if (isLoggedIn) {
      const user = Auth.getUser();
      const userNameEl = document.getElementById('headerUserName');
      const userRoleEl = document.getElementById('headerUserRole');
      if (userNameEl) userNameEl.textContent = user.name || user.username;
      if (userRoleEl) userRoleEl.textContent = user.roleName || user.roleId;
    }

    if (typeof SoundManager !== 'undefined' && SoundManager.updateStatusBadge) {
      SoundManager.updateStatusBadge();
    }
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Router };
}
