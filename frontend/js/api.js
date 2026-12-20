/* Set this to your deployed Express API origin when frontend and backend are hosted separately.
   Keep it as '' when the frontend and API share the same origin. */
window.API_BASE_URL = window.API_BASE_URL || 'https://extolpharmacy-api.onrender.com';

(() => {
  const TOKEN_KEY = 'pharmcare_token';
  const USER_KEY = 'pharmcare_user';

  const money = (amount) => new Intl.NumberFormat('en-NG', {
    style: 'currency', currency: 'NGN', maximumFractionDigits: 2
  }).format(Number(amount || 0));

  function toast(message, type = 'info') {
    let host = document.getElementById('toast-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toast-host';
      host.className = 'toast-host';
      document.body.appendChild(host);
    }
    const item = document.createElement('div');
    item.className = `toast toast-${type}`;
    item.textContent = message;
    host.appendChild(item);
    requestAnimationFrame(() => item.classList.add('show'));
    setTimeout(() => {
      item.classList.remove('show');
      setTimeout(() => item.remove(), 250);
    }, 3500);
  }

  async function api(path, options = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${window.API_BASE_URL}${path}`, {
      ...options, headers,
      body: options.body && typeof options.body !== 'string'
        ? JSON.stringify(options.body) : options.body
    });

    let payload = {};
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      payload = await response.json().catch(() => ({}));
    } else {
      payload.message = await response.text().catch(() => '');
    }

    if (response.status === 401 && !location.pathname.endsWith('/login.html')) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      location.href = '/login.html';
      throw new Error('Your session has expired. Please sign in again.');
    }
    if (!response.ok) {
      const message = payload.error || payload.message || `Request failed (${response.status})`;
      throw new Error(message);
    }
    return payload;
  }

  function saveSession(data) {
    if (!data || !data.token || !data.user) throw new Error('Invalid login response');
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
  }

  function currentUser() {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); }
    catch { return null; }
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    location.href = '/login.html';
  }

  window.PharmAPI = { api, money, toast, saveSession, currentUser, logout, TOKEN_KEY, USER_KEY };
})();
