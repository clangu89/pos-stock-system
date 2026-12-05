/**
 * launcher.js - Post-login Focus Workspace Launcher with Clean Quick Launch Bar
 */

const LauncherModule = {
  render() {
    const container = document.getElementById('launcherCardsContainer');
    if (!container) return;

    const greetingEl = document.getElementById('launcherGreeting');
    if (greetingEl && typeof Auth !== 'undefined') {
      const user = Auth.getUser ? Auth.getUser() : null;
      const branch = Auth.activeBranch || null;
      const userName = (user && (user.name || user.username)) || '';
      const branchName = (branch && branch.name) || '';
      if (userName || branchName) {
        greetingEl.textContent = [
          userName ? `สวัสดี, ${userName}` : '',
          branchName ? `สาขา: ${branchName}` : ''
        ].filter(Boolean).join(' • ');
      }
    }

    const canFinance = Auth.hasPerm('finance', 'view');

    const modules = [
      {
        id: 'sales',
        title: 'ระบบงานขายหน้าร้าน (POS)',
        desc: 'สแกนบาร์โค้ด คิดเงินหลายบิล พิมพ์ใบเสร็จ และยกเลิกบิล',
        icon: '🛒',
        tint: 'bg-blue-50 text-blue-600 border-blue-100',
        allowed: Auth.hasPerm('sales', 'view')
      },
      {
        id: 'stock',
        title: 'ระบบสต๊อกสินค้า',
        desc: 'จัดการสินค้า รับเข้า ปรับยอด และโอนย้ายสาขา',
        icon: '📦',
        tint: 'bg-emerald-50 text-emerald-600 border-emerald-100',
        allowed: Auth.hasPerm('stock', 'view')
      },
      {
        id: 'reports',
        title: 'ระบบรายงาน',
        desc: 'ยอดขายรายวัน สินค้าขายดี มูลค่าสต๊อก และใบเสร็จ',
        icon: '📊',
        tint: 'bg-amber-50 text-amber-600 border-amber-100',
        allowed: Auth.hasPerm('reports', 'view')
      },
      {
        id: 'finance',
        title: 'ระบบการเงิน',
        desc: 'เปิด-ปิดวัน ลิ้นชักจุดขาย รับ-จ่าย และกระแสเงินสด',
        icon: '💰',
        tint: 'bg-purple-50 text-purple-600 border-purple-100',
        allowed: canFinance
      },
      {
        id: 'admin',
        title: 'ผู้ดูแลระบบ (Admin)',
        desc: 'ผู้ใช้ สิทธิ์ สาขา เครื่องพิมพ์ และสำรองข้อมูล',
        icon: '⚙️',
        tint: 'bg-slate-100 text-slate-700 border-slate-200',
        allowed: Auth.hasPerm('admin', 'view')
      },
      {
        id: 'manual',
        title: 'คู่มือการใช้งาน',
        desc: 'วิธีใช้งานระบบและตารางคีย์ลัด (F1)',
        icon: '📖',
        tint: 'bg-sky-50 text-sky-600 border-sky-100',
        allowed: true
      }
    ];

    const allowedModules = modules.filter(m => m.allowed);
    const salesModule = allowedModules.find(m => m.id === 'sales');
    const secondaryModules = allowedModules.filter(m => m.id !== 'sales');

    let html = '';

    // 1. Focus Workspace Hero Card (POS)
    if (salesModule) {
      html += `
        <div onclick="Router.navigate('sales')"
             class="col-span-full group bg-white border border-slate-200/90 hover:border-blue-400 rounded-3xl p-5 sm:p-6 shadow-xs hover:shadow-lg transition-all duration-200 cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div class="flex items-center gap-4">
            <div class="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white flex items-center justify-center text-2xl shadow-md group-hover:scale-105 transition-transform flex-shrink-0">
              ${salesModule.icon}
            </div>
            <div>
              <div class="flex items-center gap-2">
                <h3 class="text-lg sm:text-xl font-black text-slate-900 group-hover:text-blue-700 transition-colors">${salesModule.title}</h3>
                <span class="hidden sm:inline-block px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10px] font-bold border border-blue-100">งานหน้าร้าน</span>
              </div>
              <p class="text-xs sm:text-sm text-slate-500 mt-0.5">${salesModule.desc}</p>
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap md:flex-nowrap flex-shrink-0">
            ${canFinance ? `
              <button type="button" onclick="event.stopPropagation(); Router.navigate('finance_openday');"
                      class="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 text-xs font-bold transition cursor-pointer">
                🌅 เปิดวัน
              </button>
              <button type="button" onclick="event.stopPropagation(); Router.navigate('finance_drawers');"
                      class="px-3 py-2 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200/80 text-xs font-bold transition cursor-pointer">
                🗄️ ลิ้นชัก
              </button>
            ` : ''}
            <span class="px-4 py-2 rounded-xl bg-blue-600 group-hover:bg-blue-700 text-white text-xs font-extrabold shadow-sm flex items-center gap-1.5 transition">
              <span>เปิดหน้าขาย</span>
              <span class="group-hover:translate-x-0.5 transition-transform">➔</span>
            </span>
          </div>
        </div>
      `;
    }

    // 2. Section Label for Back-Office Compact Tiles
    if (salesModule && secondaryModules.length > 0) {
      html += `
        <div class="col-span-full pt-1 flex items-center justify-between">
          <span class="text-[11px] font-extrabold text-slate-400 uppercase tracking-wider">ระบบจัดการและรายงาน</span>
        </div>
      `;
    }

    // 3. Compact Secondary Tiles
    html += secondaryModules.map(m => `
      <div onclick="Router.navigate('${m.id}')"
           class="group bg-white border border-slate-200/80 hover:border-slate-300 rounded-2xl p-4 shadow-xs hover:shadow-md transition-all duration-150 cursor-pointer flex items-center gap-3.5">
        <div class="w-11 h-11 rounded-xl ${m.tint} border flex items-center justify-center text-xl flex-shrink-0 group-hover:scale-105 transition-transform">
          ${m.icon}
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-extrabold text-slate-900 group-hover:text-blue-600 transition-colors truncate">${m.title}</h3>
            <span class="text-slate-300 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all text-xs flex-shrink-0">➔</span>
          </div>
          <p class="text-[11px] text-slate-500 truncate mt-0.5">${m.desc}</p>
        </div>
      </div>
    `).join('');

    container.innerHTML = html;
  }
};
