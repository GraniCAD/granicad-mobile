/*
 * ГраниCAD — мобильный клиент.
 * Только просмотр: заказы и монтаж. Изменяющих запросов здесь нет.
 */
(function () {
  'use strict';

  const API_URL = 'https://script.google.com/macros/s/AKfycbzLg3-fDs_zxL4h8PElG0SOMAUxYBsBJ6snBl5gvXxdnluN7M_q1lq9VELD4C92jm9A/exec';
  const CLIENT_ID = '371498668485-71gdnc0aob2jkhikss1j8n3gnak7uq87.apps.googleusercontent.com';
  const SESSION_KEY = 'granicad_mobile_session_v1';
  const DEVICE_KEY = 'granicad_mobile_device_v1';
  const ORG_KEY = 'granicad_mobile_org_v1';
  const CACHE_PREFIX = 'granicad_mobile_cache_v1_';
  const $ = id => document.getElementById(id);
  const ROLE_LABEL = { owner: 'Владелец', manager: 'Менеджер', master: 'Мастер' };
  const STATUS_LABEL = {
    draft: 'Черновик', new: 'Новый', work: 'В работе', approved: 'Согласован', production: 'В производстве',
    ready: 'Готов', installed: 'Установлен', done: 'Завершён', canceled: 'Отменён', archived: 'Архив'
  };
  const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

  let session = null;
  let googleStarted = false;
  let orgs = [];
  let orgId = '';
  let orders = [];
  let mountState = { months: {}, overrides: {}, orderOrder: {}, brigades: [], assignments: {} };
  let activeView = 'orders';
  let activeOrderTab = 'cur';
  let selectedYear = new Date().getFullYear();
  let loading = false;
  let lastLoadedAt = 0;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; } catch (e) { return fallback; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function deviceId() {
    let id = '';
    try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch (e) {}
    if (!id) {
      id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('mobile-' + Date.now() + '-' + Math.random().toString(36).slice(2));
      try { localStorage.setItem(DEVICE_KEY, id); } catch (e) {}
    }
    return id;
  }
  function jsonp(params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const cb = 'gcm_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      const script = document.createElement('script');
      let timer = setTimeout(() => finish(new Error('Таймаут ответа сервера')), timeoutMs || 15000);
      function finish(err, data) {
        clearTimeout(timer);
        try { delete window[cb]; } catch (e) {}
        try { script.remove(); } catch (e) {}
        if (err) reject(err); else resolve(data);
      }
      window[cb] = data => finish(null, data);
      const query = Object.keys(params).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
      script.src = API_URL + '?' + query + '&callback=' + encodeURIComponent(cb);
      script.onerror = () => finish(new Error('Сервер недоступен'));
      document.body.appendChild(script);
    });
  }
  function saveSession(value) {
    session = value;
    writeJson(SESSION_KEY, value);
  }
  function sessionValid() {
    if (!session || !session.token || !session.offlineUntil) return false;
    return new Date(session.offlineUntil).getTime() > Date.now();
  }
  function loadSession() {
    session = readJson(SESSION_KEY, null);
  }
  async function refreshSession() {
    if (!session || !session.refreshToken) return false;
    try {
      const data = await jsonp({ action: 'session.refresh', refreshToken: session.refreshToken, deviceId: deviceId(), deviceType: 'mobile' }, 20000);
      if (!data || !data.ok) return false;
      saveSession(Object.assign({}, session, {
        token: data.token,
        role: data.role,
        mode: 'read',
        deviceType: 'mobile',
        org: data.org || session.org || null,
        offlineUntil: data.offlineUntil || session.offlineUntil,
        serverTime: data.serverTime || session.serverTime
      }));
      return true;
    } catch (e) { return false; }
  }
  async function api(action, extra, retried) {
    if (!sessionValid()) throw new Error('Нужен вход через Google');
    const data = await jsonp(Object.assign({ action: action, token: session.token }, extra || {}));
    if (!data || !data.ok) {
      const msg = (data && (data.message || data.error)) || 'Ошибка сервера';
      if (/сессия|session|доступ отключ|организация изменилась/i.test(msg) && !retried && await refreshSession()) {
        return api(action, extra, true);
      }
      throw new Error(msg);
    }
    return data;
  }

  function setLoginMessage(text) { if ($('loginMsg')) $('loginMsg').textContent = text || ''; }
  function showLogin() {
    if ($('login')) $('login').hidden = false;
    if ($('app')) $('app').hidden = true;
  }
  function showApp() {
    if ($('login')) $('login').hidden = true;
    if ($('app')) $('app').hidden = false;
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    setLoginMessage('Вход…');
    try {
      const data = await jsonp({
        action: 'session.login',
        idToken: response.credential,
        deviceId: deviceId(),
        deviceType: 'mobile'
      }, 20000);
      if (!data || !data.ok) {
        setLoginMessage(data && (data.message || data.error) || 'Не удалось войти');
        return;
      }
      saveSession(Object.assign({}, data, { mode: 'read', deviceType: 'mobile' }));
      setLoginMessage('');
      await enterApp();
    } catch (e) {
      setLoginMessage(e.message || 'Ошибка входа');
    }
  }

  function startGoogle() {
    if (googleStarted) return;
    if (!window.google || !google.accounts || !google.accounts.id) {
      setTimeout(startGoogle, 250);
      return;
    }
    googleStarted = true;
    google.accounts.id.initialize({ client_id: CLIENT_ID, callback: onGoogleCredential, auto_select: false });
    google.accounts.id.renderButton($('googleBtn'), {
      type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', locale: 'ru', width: 280
    });
  }

  function roleText() {
    return ROLE_LABEL[session && session.role] || (session && session.role) || '';
  }
  function orgName() {
    const found = orgs.find(o => String(o.id) === String(orgId));
    return found ? found.name : (session && session.org && session.org.name) || '';
  }

  async function enterApp() {
    showApp();
    $('userEmail').textContent = session.email || session.org && session.org.name || '';
    $('userRole').textContent = roleText();
    $('readBadge').textContent = 'Только просмотр';
    try {
      const data = await api('mobile.orgs');
      orgs = Array.isArray(data.orgs) ? data.orgs : [];
      if (!orgs.length && session.org) orgs = [session.org];
      if (!orgs.length) {
        $('ordersCount').textContent = 'Нет доступных организаций';
        $('mountCount').textContent = '';
        $('ordersList').innerHTML = '<div class="empty">Для аккаунта не найдено организаций.</div>';
        $('mountList').innerHTML = '';
        $('syncStatus').textContent = 'Нет доступных организаций';
        return;
      }
      let saved = '';
      try { saved = localStorage.getItem(ORG_KEY) || ''; } catch (e) {}
      orgId = orgs.some(o => String(o.id) === String(saved)) ? saved : (orgs[0] ? String(orgs[0].id) : '');
      renderOrgSelect();
      await loadData(true);
      startAutoRefresh();
      registerServiceWorker();
    } catch (e) {
      $('syncStatus').textContent = e.message || 'Не удалось загрузить данные';
    }
  }

  function renderOrgSelect() {
    const wrap = $('orgWrap'), select = $('orgSelect');
    if (!wrap || !select) return;
    if (orgs.length <= 1 && session.role !== 'owner') {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    select.innerHTML = orgs.map(o => '<option value="' + esc(o.id) + '"' + (String(o.id) === String(orgId) ? ' selected' : '') + '>' + esc(o.name || o.id) + '</option>').join('');
  }

  function paramsForOrg() { return orgId ? { orgId: orgId } : {}; }

  function normalizeOrder(raw) {
    const text = raw && raw.text && typeof raw.text === 'object' ? raw.text : {};
    return {
      id: String(raw && raw.id || ''),
      no: String(raw && (raw.number || raw.no || raw.order_no) || ''),
      fio: String(raw && (raw.customer || raw.fio) || ''),
      phone: String(raw && raw.phone || ''),
      date: String(raw && (raw.installDate || raw.date) || ''),
      place: String(raw && (raw.address || raw.anniversary || raw.ann || raw.place) || ''),
      status: String(raw && raw.status || 'new').toLowerCase(),
      orgId: String(raw && (raw.orgId || raw.org_id) || ''),
      managerEmail: String(raw && (raw.managerEmail || raw.createdBy) || ''),
      area: Number(raw && (raw.areaM2 || raw.area) || 0),
      totalUsd: Number(raw && (raw.totalUsd || raw.usd) || 0),
      totalByn: Number(raw && (raw.totalByn || raw.byn) || 0),
      note: String(raw && (raw.note || text.note) || ''),
      items: Array.isArray(raw && raw.items) ? raw.items : (Array.isArray(raw && raw.lines) ? raw.lines : []),
      createdAt: String(raw && (raw.createdAt || raw.created) || ''),
      raw: raw || {}
    };
  }
  function isActive(o) { return o && !['done', 'canceled', 'cancelled', 'archived'].includes(o.status); }
  function isWork(o) { return isActive(o) && o.status === 'work'; }
  function isArch(o) { return o && ['done', 'canceled', 'cancelled', 'archived'].includes(o.status); }

  function normalizeMount(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      months: s.months && typeof s.months === 'object' ? s.months : {},
      overrides: s.overrides && typeof s.overrides === 'object' ? s.overrides : {},
      orderOrder: s.orderOrder && typeof s.orderOrder === 'object' ? s.orderOrder : {},
      brigades: Array.isArray(s.brigades) ? s.brigades : [],
      assignments: s.assignments && typeof s.assignments === 'object' ? s.assignments : {}
    };
  }

  function cacheKey() {
    return CACHE_PREFIX + [session && session.email, session && session.role, orgId || 'all'].join('_');
  }
  function saveCache() {
    writeJson(cacheKey(), { at: new Date().toISOString(), orders: orders, mount: mountState, orgId: orgId });
  }
  function loadCache() {
    const c = readJson(cacheKey(), null);
    if (!c) return false;
    orders = Array.isArray(c.orders) ? c.orders : [];
    mountState = normalizeMount(c.mount);
    lastLoadedAt = c.at ? new Date(c.at).getTime() : 0;
    return true;
  }

  async function loadData(manual) {
    if (loading) return;
    loading = true;
    const refresh = $('refreshBtn');
    if (refresh) { refresh.disabled = true; refresh.textContent = '…'; }
    $('syncStatus').textContent = 'Обновление…';
    try {
      const p = paramsForOrg();
      const results = await Promise.all([
        api('orders.list', p),
        api('mount.get', p)
      ]);
      orders = (results[0].orders || []).map(normalizeOrder);
      mountState = normalizeMount(results[1].state);
      lastLoadedAt = Date.now();
      saveCache();
      $('syncStatus').textContent = 'Обновлено ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      renderAll();
    } catch (e) {
      if (loadCache()) {
        renderAll();
        $('syncStatus').textContent = 'Нет сети · данные от ' + new Date(lastLoadedAt).toLocaleString('ru-RU');
      } else if (manual) {
        $('syncStatus').textContent = e.message || 'Не удалось загрузить данные';
      }
    } finally {
      loading = false;
      if (refresh) { refresh.disabled = false; refresh.textContent = '⟳'; }
    }
  }

  function orderMatchesSearch(o, terms) {
    if (!terms.length) return true;
    const hay = [o.no, o.fio, o.phone, o.place, o.date, STATUS_LABEL[o.status] || o.status, o.managerEmail].join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  }
  function currentList() {
    const active = orders.filter(isActive);
    if (activeOrderTab === 'work') return active.filter(isWork);
    if (activeOrderTab === 'arch') return orders.filter(isArch);
    if (activeOrderTab === 'cur') return active.filter(o => !isWork(o));
    return [];
  }
  function renderOrderTabs() {
    const active = orders.filter(isActive);
    const counts = {
      cur: active.filter(o => !isWork(o)).length,
      work: active.filter(isWork).length,
      arch: orders.filter(isArch).length,
      cutter: 0,
      artist: 0
    };
    const selected = currentList().length;
    $('ordersCount').textContent = (selected ? selected + ' ' + plural(selected, 'заказ', 'заказа', 'заказов') : 'Нет заказов') +
      (activeOrderTab === 'cur' ? ' · всего активных: ' + active.length : '');
    document.querySelectorAll('[data-otab]').forEach(b => {
      b.classList.toggle('on', b.dataset.otab === activeOrderTab);
      b.textContent = ({ cur: 'Текущие', work: 'В работе', arch: 'Архив', cutter: 'Резчику', artist: 'Художнику' })[b.dataset.otab] +
        (counts[b.dataset.otab] ? ' · ' + counts[b.dataset.otab] : '');
    });
  }
  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }
  function statusText(s) { return STATUS_LABEL[s] || s || '—'; }
  function fmtDate(value) {
    const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[3] + '.' + m[2] + '.' + m[1] : String(value || '—');
  }
  function money(n) { return Number(n || 0) ? Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' $' : '—'; }

  function orderCard(o) {
    const total = session.role === 'master' ? '' : money(o.totalUsd);
    return '<article class="order-card" data-order-open="' + esc(o.id) + '">' +
      '<div class="order-card-top"><span class="order-no">№ ' + esc(o.no || '—') + '</span><span class="order-status">' + esc(statusText(o.status)) + '</span></div>' +
      '<h3 class="order-fio">' + esc(o.fio || 'Без имени') + '</h3>' +
      '<p class="order-place">' + esc(o.place || 'Место не указано') + '</p>' +
      '<div class="order-meta"><span>Срок: <b>' + esc(fmtDate(o.date)) + '</b></span><span>Площадь: <b>' + (o.area ? Number(o.area).toFixed(2) + ' м²' : '—') + '</b></span>' +
      '<span>Менеджер: <b>' + esc(o.managerEmail || '—') + '</b></span><span>' + (o.phone ? 'Тел.: <b>' + esc(o.phone) + '</b>' : '') + '</span></div>' +
      '<div class="order-foot"><span>' + (o.items.length ? o.items.length + ' ' + plural(o.items.length, 'позиция', 'позиции', 'позиций') : 'Состав не указан') + '</span><strong>' + esc(total) + '</strong></div>' +
      '</article>';
  }

  function renderOrders() {
    renderOrderTabs();
    const box = $('ordersList');
    if (!box) return;
    if (activeOrderTab === 'cutter' || activeOrderTab === 'artist') {
      box.innerHTML = '<div class="empty">Раздел пока не заполнен.</div>';
      return;
    }
    const terms = String(($('orderSearch') && $('orderSearch').value) || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    const list = currentList().filter(o => orderMatchesSearch(o, terms));
    $('ordersCount').textContent = (list.length ? list.length + ' ' + plural(list.length, 'заказ', 'заказа', 'заказов') : 'Нет заказов') +
      (activeOrderTab === 'cur' ? ' · всего активных: ' + orders.filter(isActive).length : '');
    if (!list.length) {
      box.innerHTML = '<div class="empty">' + (terms.length ? 'Ничего не найдено.' : (activeOrderTab === 'arch' ? 'Архив пуст.' : 'Заказов нет.')) + '</div>';
      return;
    }
    box.innerHTML = list.map(orderCard).join('');
  }

  function monthOfOrder(o) {
    const ov = mountState.overrides[String(o.id)];
    if (ov && ov.year != null && ov.month != null) return { y: Number(ov.year), m: Number(ov.month) };
    const m = String(o.date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? { y: Number(m[1]), m: Number(m[2]) - 1 } : null;
  }
  function activeOrders() { return orders.filter(isActive); }
  function ordersForMonth(y, m) {
    const base = activeOrders().filter(o => { const d = monthOfOrder(o); return d && d.y === y && d.m === m; });
    base.sort((a, b) => {
      const da = monthOfOrder(a) || { y: 0, m: 0 };
      const db = monthOfOrder(b) || { y: 0, m: 0 };
      return String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no), 'ru', { numeric: true });
    });
    const key = y + '-' + m;
    const saved = mountState.orderOrder[key];
    if (!Array.isArray(saved) || !saved.length) return base;
    const map = new Map(base.map(o => [String(o.id), o]));
    const out = [];
    saved.forEach(id => { const o = map.get(String(id)); if (o && !out.includes(o)) out.push(o); });
    base.forEach(o => { if (!out.includes(o)) out.push(o); });
    return out;
  }
  function yearsWithMonths() {
    const out = [];
    Object.keys(mountState.months || {}).forEach(y => { if (Number(y) >= 2000 && Number(y) <= 2100) out.push(Number(y)); });
    return out.length ? out.sort((a, b) => a - b) : [new Date().getFullYear()];
  }
  function selectedMonths() {
    const a = mountState.months[String(selectedYear)];
    return Array.isArray(a) ? a.map(Number).filter(m => m >= 0 && m < 12).sort((a, b) => a - b) : [];
  }
  function brigadeName(id) {
    const b = (mountState.brigades || []).find(x => String(x.id) === String(id));
    return b ? b.name : (id ? 'Назначен' : '—');
  }
  function assignmentLabels(o) {
    const a = mountState.assignments[String(o.id)] || {};
    const out = [];
    if (a.installer) out.push('Установщик: ' + brigadeName(a.installer));
    if (a.vase) out.push('Ваза: выбрана');
    if (a.lamp) out.push('Лампада: выбрана');
    if (a.decor) out.push('Декор: выбран');
    return out.length ? out : ['Назначения не заданы'];
  }
  function landLines(o) {
    const out = [];
    (o.items || []).forEach(l => {
      if (!l || typeof l !== 'object') return;
      const s = String(l.group || '') + ' ' + String(l.name || '') + ' ' + String(l.material || '');
      if (!/плитк|бордюр|подсып|лавк|скам|благоустрой/i.test(s)) return;
      const bits = [];
      if (l.name) bits.push(String(l.name));
      if (l.size && String(l.size) !== '—') bits.push(String(l.size));
      if (Number(l.qty) > 1) bits.push('× ' + Number(l.qty));
      else if (Number(l.area_m2 || l.area) > 0) bits.push(Number(l.area_m2 || l.area).toFixed(2) + ' м²');
      if (bits.length) out.push(bits.join(' · '));
    });
    return out;
  }

  function renderMount() {
    const box = $('mountList');
    if (!box) return;
    const years = yearsWithMonths();
    if (!years.includes(selectedYear)) selectedYear = years[0] || new Date().getFullYear();
    $('yearLabel').textContent = String(selectedYear);
    const months = selectedMonths();
    const total = months.reduce((n, m) => n + ordersForMonth(selectedYear, m).length, 0);
    $('mountCount').textContent = total ? total + ' ' + plural(total, 'заказ', 'заказа', 'заказов') : 'Заказов нет';
    if (!months.length) {
      box.innerHTML = '<div class="empty">На этот год месяцы ещё не открыты.</div>';
      return;
    }
    box.innerHTML = months.map(m => {
      const list = ordersForMonth(selectedYear, m);
      const cards = list.length ? list.map(o => {
        const d = monthOfOrder(o);
        const bad = !!d && (d.y !== selectedYear || d.m !== m);
        const assigns = assignmentLabels(o).map(text => '<span>' + esc(text) + '</span>').join('');
        const blag = landLines(o);
        return '<div class="mount-order" data-order-open="' + esc(o.id) + '">' +
          '<div class="mount-order-line"><span class="mount-order-no">№ ' + esc(o.no || '—') + '</span><span class="mount-date' + (bad ? ' bad' : '') + '">' + esc(fmtDate(o.date)) + '</span></div>' +
          '<div class="mount-order-name">' + esc(o.fio || 'Без имени') + '</div>' +
          '<div class="mount-order-sub">' + esc(o.place || 'Место не указано') + '</div>' +
          '<div class="mount-assign">' + assigns + '</div>' +
          (blag.length ? '<div class="mount-order-sub">Благоустройство: ' + esc(blag.join('; ')) + '</div>' : '') +
          '</div>';
      }).join('') : '<div class="mount-empty">Заказов нет.</div>';
      return '<section class="month-block"><div class="month-head"><span>' + MONTHS[m] + ' ' + selectedYear + '</span><small>' + list.length + ' ' + plural(list.length, 'заказ', 'заказа', 'заказов') + '</small></div><div class="month-orders">' + cards + '</div></section>';
    }).join('');
  }

  function renderAll() {
    renderOrders();
    renderMount();
  }

  function openOrder(id) {
    const o = orders.find(x => String(x.id) === String(id));
    if (!o) return;
    $('sheetTitle').textContent = 'Заказ № ' + (o.no || '—');
    const items = (o.items || []).map(l => {
      const bits = [l.name, l.size, l.material].filter(Boolean).join(' · ');
      return '<div class="sheet-item">' + esc(bits || 'Позиция') + '<small>' + esc([l.qty ? 'Кол-во: ' + l.qty : '', l.area_m2 || l.area ? 'Площадь: ' + Number(l.area_m2 || l.area).toFixed(2) + ' м²' : ''].filter(Boolean).join(' · ')) + '</small></div>';
    }).join('');
    const blag = landLines(o);
    const finance = session.role === 'master' ? '' :
      '<div class="sheet-section"><div class="sheet-label">Стоимость</div><div class="sheet-row"><span>USD</span><b>' + esc(money(o.totalUsd)) + '</b></div><div class="sheet-row"><span>BYN</span><b>' + esc(o.totalByn ? Number(o.totalByn).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' BYN' : '—') + '</b></div></div>';
    $('sheetBody').innerHTML =
      '<div class="sheet-section">' +
      '<div class="sheet-row"><span>Заказчик</span><b>' + esc(o.fio || '—') + '</b></div>' +
      '<div class="sheet-row"><span>Телефон</span><b>' + esc(o.phone || '—') + '</b></div>' +
      '<div class="sheet-row"><span>Дата установки</span><b>' + esc(fmtDate(o.date)) + '</b></div>' +
      '<div class="sheet-row"><span>Место</span><b>' + esc(o.place || '—') + '</b></div>' +
      '<div class="sheet-row"><span>Статус</span><b>' + esc(statusText(o.status)) + '</b></div>' +
      '<div class="sheet-row"><span>Менеджер</span><b>' + esc(o.managerEmail || '—') + '</b></div>' +
      '</div>' +
      (items ? '<div class="sheet-section"><div class="sheet-label">Состав заказа</div><div class="sheet-items">' + items + '</div></div>' : '') +
      (blag.length ? '<div class="sheet-section"><div class="sheet-label">Благоустройство</div><div class="sheet-note">' + esc(blag.join('\n')) + '</div></div>' : '') +
      (o.note ? '<div class="sheet-section"><div class="sheet-label">Примечание</div><div class="sheet-note">' + esc(o.note) + '</div></div>' : '') +
      finance;
    $('orderSheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    $('orderSheet').hidden = true;
    document.body.style.overflow = '';
  }

  function startAutoRefresh() {
    if (window.__gcMobileTimer) clearInterval(window.__gcMobileTimer);
    window.__gcMobileTimer = setInterval(() => { if (!document.hidden && sessionValid()) loadData(false); }, 60000);
  }
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});
    }
  }

  function setView(view) {
    activeView = view === 'mount' ? 'mount' : 'orders';
    $('ordersView').hidden = activeView !== 'orders';
    $('mountView').hidden = activeView !== 'mount';
    document.querySelectorAll('#mainTabs [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === activeView));
  }

  function initEvents() {
    $('mainTabs').addEventListener('click', e => {
      const b = e.target.closest('[data-view]');
      if (b) setView(b.dataset.view);
    });
    $('orderTabs').addEventListener('click', e => {
      const b = e.target.closest('[data-otab]');
      if (!b) return;
      activeOrderTab = b.dataset.otab;
      renderOrders();
    });
    $('orderSearch').addEventListener('input', renderOrders);
    $('refreshBtn').addEventListener('click', () => loadData(true));
    $('yearPrev').addEventListener('click', () => { selectedYear--; renderMount(); });
    $('yearNext').addEventListener('click', () => { selectedYear++; renderMount(); });
    $('orgSelect').addEventListener('change', async e => {
      orgId = String(e.target.value || '');
      try { localStorage.setItem(ORG_KEY, orgId); } catch (err) {}
      await loadData(true);
    });
    document.addEventListener('click', e => {
      const open = e.target.closest('[data-order-open]');
      if (open) { openOrder(open.dataset.orderOpen); return; }
      if (e.target.closest('[data-sheet-close]')) closeSheet();
    });
    $('logoutBtn').addEventListener('click', () => {
      if (!confirm('Выйти из мобильного просмотра?')) return;
      try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
      session = null;
      if (window.__gcMobileTimer) clearInterval(window.__gcMobileTimer);
      if (window.google && google.accounts && google.accounts.id) { try { google.accounts.id.disableAutoSelect(); } catch (e) {} }
      showLogin();
    });
    window.addEventListener('online', () => { $('syncStatus').textContent = 'Сеть появилась · обновление'; if (sessionValid()) loadData(true); });
    window.addEventListener('offline', () => { $('syncStatus').textContent = 'Нет сети · показаны последние данные'; });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && sessionValid() && Date.now() - lastLoadedAt > 30000) loadData(false);
    });
  }

  async function init() {
    initEvents();
    registerServiceWorker();
    loadSession();
    startGoogle();
    if (!sessionValid() && session && session.refreshToken) {
      await refreshSession();
    }
    if (sessionValid()) {
      showApp();
      if (!session.mode) session.mode = 'read';
      await enterApp();
    } else {
      if (session) { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} session = null; }
      showLogin();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
