(() => {
  const user = window.PharmAPI?.currentUser();
  const path = location.pathname.replace('.html', '').replace(/\/$/, '') || '/dashboard';
  const routes = [
    ['/dashboard', 'LayoutDashboard', 'Dashboard'],
    ['/checkout', 'ShoppingCart', 'Checkout'],
    ['/finance', 'ArrowLeftRight', 'Other Income & Expenses'],
    ['/customers', 'Users', 'Customers'],
    ['/inventory', 'Package', 'Inventory'],
    ['/procurement', 'Truck', 'Procurement'],
    ['/reports', 'ChartNoAxesCombined', 'Reports'],
    ['/settings', 'Settings', 'Settings']
  ];
  const isSuperAdmin = String(user?.email || '').toLowerCase() === 'extolpharmacy@gmail.com';
  const role = isSuperAdmin ? 'administrator' : (user?.role || 'cashier');
  const access = {
    administrator: routes.map(r => r[0]),
    pharmacist: routes.filter(r => r[0] !== '/settings').map(r => r[0]),
    cashier: ['/dashboard','/checkout','/customers','/inventory'],
    accountant: ['/dashboard','/finance','/reports','/procurement']
  };
  const visibleRoutes = routes.filter(([url]) => (access[role] || []).includes(url));
  if (!(access[role] || []).includes(path)) {
    location.replace('/dashboard.html');
    return;
  }
  const title = routes.find(([url]) => url === path)?.[2] || 'Dashboard';

  const savedTheme = localStorage.getItem('extol-theme') || 'light';
  document.documentElement.dataset.theme = savedTheme;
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
        ${visibleRoutes.map(([url, icon, label]) => `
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
          <button class="icon-button theme-toggle" id="theme-toggle" type="button" aria-label="Switch to dark mode" title="Switch theme"><i data-lucide="moon"></i></button>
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
  const sidebar=document.getElementById('sidebar');
  const menuToggle=document.getElementById('menu-toggle');
  menuToggle.addEventListener('click', event => { event.stopPropagation(); sidebar.classList.toggle('open'); });
  document.addEventListener('click', event => { if (sidebar.classList.contains('open') && !sidebar.contains(event.target) && !menuToggle.contains(event.target)) sidebar.classList.remove('open'); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') sidebar.classList.remove('open'); });
  sidebar.querySelectorAll('.nav-link').forEach(link => link.addEventListener('click', () => sidebar.classList.remove('open')));
  const themeButton = document.getElementById('theme-toggle');
  const renderThemeButton = () => { const dark = document.documentElement.dataset.theme === 'dark'; themeButton.innerHTML = `<i data-lucide="${dark ? 'sun' : 'moon'}"></i>`; themeButton.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode'); window.lucide?.createIcons(); };
  themeButton.addEventListener('click', () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next; localStorage.setItem('extol-theme', next); renderThemeButton(); });
  renderThemeButton();
  window.lucide?.createIcons();
  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
})();
