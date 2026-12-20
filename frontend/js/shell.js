(() => {
  const user = window.PharmAPI?.currentUser();
  const path = location.pathname.replace('.html', '').replace(/\/$/, '') || '/dashboard';
  const routes = [
    ['/dashboard', 'LayoutDashboard', 'Dashboard'],
    ['/checkout', 'ShoppingCart', 'Checkout'],
    ['/dispensary', 'ClipboardList', 'Dispensary'],
    ['/customers', 'Users', 'Customers'],
    ['/inventory', 'Package', 'Inventory'],
    ['/procurement', 'Truck', 'Procurement'],
    ['/reports', 'ChartNoAxesCombined', 'Reports'],
    ['/settings', 'Settings', 'Settings']
  ];
  const title = routes.find(([url]) => url === path)?.[2] || 'Dashboard';

  document.body.classList.add('app-page');
  const shell = document.createElement('div');
  shell.className = 'app-shell';
  shell.innerHTML = `
    <aside class="sidebar" id="sidebar">
      <a class="brand" href="/dashboard.html">
        <span class="brand-mark"><i data-lucide="cross"></i></span>
        <span><strong>ExtolPharmacy</strong><small>PHARMACY MANAGEMENT</small></span>
      </a>
      <div class="nav-label">WORKSPACE</div>
      <nav class="side-nav">
        ${routes.map(([url, icon, label]) => `
          <a class="nav-link ${path === url ? 'active' : ''}" href="${url}.html">
            <i data-lucide="${icon}"></i><span>${label}</span>
          </a>`).join('')}
      </nav>
      <div class="sidebar-bottom">
        <div class="support-card"><i data-lucide="shield-check"></i><div><b>Clinical workspace</b><small>Secure staff access</small></div></div>
        <button class="nav-link logout-button" id="logout-button"><i data-lucide="log-out"></i><span>Sign out</span></button>
      </div>
    </aside>
    <main class="main-area">
      <header class="topbar">
        <button class="icon-button mobile-menu" id="menu-toggle" aria-label="Toggle navigation"><i data-lucide="menu"></i></button>
        <div><div class="eyebrow">EXTOLPHARMACY / WORKSPACE</div><h1>${title}</h1></div>
        <div class="topbar-right">
          <span class="live-indicator"><i></i> System active</span>
          <div class="staff-badge"><span class="avatar">${(user?.full_name || 'S').slice(0,1).toUpperCase()}</span>
            <span><b>${escapeHTML(user?.full_name || 'Staff')}</b><small>${escapeHTML(user?.role || 'staff')}</small></span>
          </div>
        </div>
      </header>
      <section class="page-content" id="page-content">${document.getElementById('page-content')?.innerHTML || ''}</section>
    </main>`;
  document.body.innerHTML = '';
  document.body.appendChild(shell);
  document.getElementById('logout-button').addEventListener('click', () => window.PharmAPI.logout());
  document.getElementById('menu-toggle').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('open'));
  window.lucide?.createIcons();
  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
})();
