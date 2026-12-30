/* Company CRM front-end (vanilla JS, no build step) */
const $ = s => document.querySelector(s);
const SIDEBAR_VISIBILITY_KEY = 'righthead-sidebar-hidden';
function initSidebarToggle() {
  const button = $('#sidebarToggle');
  if (!button) return;
  const label = button.querySelector('.sidebar-toggle-label');
  const setHidden = hidden => {
    document.body.classList.toggle('crm-sidebar-hidden', hidden);
    button.setAttribute('aria-expanded', String(!hidden));
    button.setAttribute('aria-label', hidden ? 'Show sidebar' : 'Hide sidebar');
    button.title = hidden ? 'Show sidebar' : 'Hide sidebar';
    if (label) label.textContent = hidden ? 'Show sidebar' : 'Hide sidebar';
  };
  let hidden = false;
  try { hidden = localStorage.getItem(SIDEBAR_VISIBILITY_KEY) === 'true'; } catch (_) {}
  setHidden(hidden);
  button.addEventListener('click', () => {
    hidden = !document.body.classList.contains('crm-sidebar-hidden');
    setHidden(hidden);
    try { localStorage.setItem(SIDEBAR_VISIBILITY_KEY, String(hidden)); } catch (_) {}
  });
}
initSidebarToggle();
const api = async (url, method = 'GET', body) => {
  const r = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  if (r.status === 401) { location.replace('/login.html?product=crm&next=%2Findex.html'); throw new Error('Please sign in again.'); }
  let data;
  let rawText = '';
  try {
    rawText = await r.text();
    data = rawText ? JSON.parse(rawText) : {};
  } catch (_) {
    data = {
      error: rawText
        ? `The server returned an unreadable response (HTTP ${r.status}): ${rawText.slice(0, 300)}`
        : `The server returned an unreadable or empty response (HTTP ${r.status}).`
    };
  }
  if (!r.ok) {
    const error = new Error(data.error || 'The request could not be completed.');
    error.name = 'ApiError'; error.status = r.status;
    error.data = data;
    throw error;
  }
  return data;
};
async function logout() { await api('/auth/logout', 'POST', {}); location.replace('/login.html'); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const STAGES = { new: 'New', contacted: 'Contacted', connect_later: 'Connect later (Orange)', replied: 'Replied (Blue)', onboarded: 'Onboarded (Green)', rejected: 'Said No (Red)' };
const CALLS = { not_called: 'Not called', connected: 'Connected', no_answer: 'No answer', busy: 'Busy', callback: 'Call back', invalid: 'Invalid', not_reachable: 'Not reachable' };
const COMMUNICATION = {
  not_contacted: 'Not received',
  connected: 'Connected',
  interested: 'Interested',
  not_interested: 'Not interested',
  connect_later: 'Connect later',
  busy: 'Busy',
  own_software_team: 'Their own software and team',
  currently_not_looking: 'Currently not looking',
  cut_the_call: 'Cut the call',
  invalid_no: 'Invalid No',
  not_reachable: 'Not reachable',
  opted_out: 'Opted out'
};
const clientCallStatus = c => Object.hasOwn(CALLS, c?.callStatus) ? c.callStatus : 'not_called';
const clientCommunicationStatus = c => {
  if (c?.optedOut || c?.communicationStatus === 'opted_out' || c?.communicationStatus === 'not_interested') return 'not_interested';
  if (c?.communicationStatus === 'replied') return 'interested';
  return Object.hasOwn(COMMUNICATION, c?.communicationStatus) ? c.communicationStatus : 'not_contacted';
};
const communicationSelectOptions = (selected = 'not_contacted', { includeBlank = '' } = {}) => {
  const blank = includeBlank ? `<option value="">${esc(includeBlank)}</option>` : '';
  return blank + Object.keys(COMMUNICATION).map(k => `<option value="${k}" ${selected === k ? 'selected' : ''}>${COMMUNICATION[k]}</option>`).join('');
};
const isClientNotInterested = c => clientCommunicationStatus(c) === 'not_interested';
const isClientInterested = c => !isClientNotInterested(c) && (clientCommunicationStatus(c) === 'interested' || c?.stage === 'replied' || c?.stage === 'onboarded');
const isClientContacted = c => {
  // Every progressed stage counts as contacted, including replied, onboarded,
  // and said-no clients. New clients count when a communication was logged.
  return (c?.stage || 'new') !== 'new' || clientCommunicationStatus(c) !== 'not_contacted';
};
const clientWebsiteUrl = value => {
  const text = String(value || '').trim();
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) return /^([a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(text) ? `https://${text}` : '';
  try {
    const url = new URL(text);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch (_) { return ''; }
};
function communicationSummaryCard({ total = 0, notReceived = 0, interested = 0, notInterested = 0, connectLater = 0, outcomes = {}, activeFilter = '', onSelect = 'filterCommunicationSummary' } = {}) {
  return `<section class="comm-summary-card" aria-label="Communication summary">
    <div class="comm-summary-head">
      <div><strong>Communication Summary</strong><small>Communication outcomes</small></div>
      <div class="comm-summary-totals">
        <button type="button" class="comm-highlight total${activeFilter === 'contacted_group' ? ' is-active' : ''}" onclick="${onSelect}('contacted_group')"><span>Total communication</span><b>${Number(total || 0)}</b></button>
        <button type="button" class="comm-highlight not-received${activeFilter === 'not_contacted' ? ' is-active' : ''}" onclick="${onSelect}('not_contacted')"><span>Not received</span><b>${Number(notReceived || 0)}</b></button>
        <button type="button" class="comm-highlight interested${activeFilter === 'interested' ? ' is-active' : ''}" onclick="${onSelect}('interested')"><span>Interested</span><b>${Number(interested || 0)}</b></button>
        <button type="button" class="comm-highlight not-interested${activeFilter === 'not_interested' ? ' is-active' : ''}" onclick="${onSelect}('not_interested')"><span>Not interested</span><b>${Number(notInterested || 0)}</b></button>
        <button type="button" class="comm-highlight connect-later${activeFilter === 'connect_later' ? ' is-active' : ''}" onclick="${onSelect}('connect_later')"><span>Connect later</span><b>${Number(connectLater || 0)}</b></button>
      </div>
    </div>
  </section>`;
}
function filterCommunicationSummary(value) {
  if (page === 'clients') {
    const select = $('#communicationF');
    if (select) {
      select.value = select.value === value ? '' : value;
      renderList();
      return;
    }
  }
  openClientsWithFilter({ communication: value, ...(page === 'dashboard' && dashDateRange.from && dashDateRange.from === dashDateRange.to ? { dateAdded: dashDateRange.from } : {}) });
}
const CLIENT_TABLE_WIDTH_KEY = 'righthead-crm-client-table-widths-v15';
const CLIENT_TABLE_DEFAULT_WIDTHS = [48, 220, 200, 130, 135, 220, 170, 190, 155, 155, 240, 220, 260, 220];
const CLIENT_TABLE_MIN_WIDTHS = [38, 120, 130, 100, 82, 150, 95, 120, 110, 110, 140, 220, 190, 220];
const CLIENT_TABLE_MAX_WIDTHS = [90, 520, 600, 230, 260, 340, 230, 300, 300, 250, 600, 220, 400, 600];
function clientTableWidths() {
  try {
    const saved = JSON.parse(localStorage.getItem(CLIENT_TABLE_WIDTH_KEY) || 'null');
    if (Array.isArray(saved) && saved.length === CLIENT_TABLE_DEFAULT_WIDTHS.length) {
      return saved.map((width, index) => Math.max(CLIENT_TABLE_MIN_WIDTHS[index], Math.min(CLIENT_TABLE_MAX_WIDTHS[index], Number(width) || CLIENT_TABLE_DEFAULT_WIDTHS[index])));
    }
  } catch (_) {}
  return [...CLIENT_TABLE_DEFAULT_WIDTHS];
}
function initClientTableColumnResizers() {
  const table = $('.client-table');
  if (!table) return;
  const widths = clientTableWidths();
  const columns = [...table.querySelectorAll('col[data-client-column]')];
  const applyWidth = (index, width) => {
    widths[index] = Math.max(CLIENT_TABLE_MIN_WIDTHS[index], Math.min(CLIENT_TABLE_MAX_WIDTHS[index], width));
    if (columns[index]) columns[index].style.width = `${widths[index]}px`;
  };
  columns.forEach((_, index) => applyWidth(index, widths[index]));
  const persist = () => { try { localStorage.setItem(CLIENT_TABLE_WIDTH_KEY, JSON.stringify(widths)); } catch (_) {} };
  table.querySelectorAll('[data-resize-client-column]').forEach(handle => {
    const index = Number(handle.dataset.resizeClientColumn);
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX, startWidth = widths[index];
      document.body.classList.add('resizing-client-column');
      const move = moveEvent => applyWidth(index, startWidth + moveEvent.clientX - startX);
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        document.body.classList.remove('resizing-client-column');
        persist();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish, { once: true });
      window.addEventListener('pointercancel', finish, { once: true });
    });
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      applyWidth(index, widths[index] + (event.key === 'ArrowRight' ? 12 : -12));
      persist();
    });
  });
}
const awaitingFinalReminderOutcome = c => Boolean(c.finalReminderAt) && c.stage !== 'replied' && c.stage !== 'onboarded' && c.stage !== 'rejected' && !['replied', 'not_interested'].includes(c.communicationStatus);
const hasActiveFollowUp = c => c.followUp && !awaitingFinalReminderOutcome(c) && c.stage !== 'onboarded' && c.stage !== 'rejected' && !(c.emailShared && c.credentialsShared);
const followUpBucket = c => {
  if (!c.followUp) return '';
  const due = new Date(c.followUp);
  if (Number.isNaN(due.getTime())) return '';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return due < today ? 'overdue' : due < tomorrow ? 'today' : 'upcoming';
};
const badge = s => { const stage = Object.hasOwn(STAGES, s) ? s : 'new'; return `<span class="badge b-${stage}">${STAGES[stage].split(' ')[0] === 'Said' ? 'Said No' : STAGES[stage].split(' ')[0]}</span>`; };
const CLIENT_ACTION_ICONS = {
  open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5"/><path d="M19 5l-8.5 8.5"/><path d="M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/></svg>',
  delete: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7V4h8v3"/><path d="M5 7h14l-1 13H6L5 7Z"/><path d="M9 11v5M15 11v5M3 7h18"/></svg>',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 13.5l3-3"/><path d="M8 16H6a4 4 0 0 1 0-8h3"/><path d="M16 8h2a4 4 0 0 1 0 8h-3"/></svg>',
  website: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9S14.4 18.5 12 21M12 3C9.6 5.5 8.4 8.5 8.4 12S9.6 18.5 12 21"/></svg>',
  whatsapp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.7A8.2 8.2 0 0 1 8 18.8L4 20l1.3-4A8.2 8.2 0 1 1 20 11.7Z"/><path d="M8.2 7.8c.3-.7.7-.7 1-.1l.9 2c.1.3.1.5-.1.8l-.6.7c.7 1.4 1.8 2.5 3.2 3.1l.8-.8c.2-.2.5-.3.8-.1l2 1c.4.2.4.6.3 1-.3 1-1.2 1.6-2.3 1.5-3.4-.3-6.5-3.4-6.8-6.8-.1-1.1.3-2 1-2.3Z"/></svg>',
  linkedin: '<span class="action-brand-icon" aria-hidden="true">in</span>',
  call: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 3H4.5C3.7 3 3 3.7 3 4.5 3 14.7 11.3 21 19.5 21c.8 0 1.5-.7 1.5-1.5v-2.7l-5-1.2-1.5 2.1c-3.1-1.4-5.6-3.9-7-7l2.1-1.5L7.2 3Z"/></svg>',
  email: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>'
};
const fmt = d => d ? new Date(d).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
const isLate = d => d && new Date(d) < new Date();
const toLocalInput = d => { if (!d) return ''; const t = new Date(d); t.setMinutes(t.getMinutes() - t.getTimezoneOffset()); return t.toISOString().slice(0, 16); };
const toDateInput = value => {
  const raw = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(raw)) return raw.slice(0, 10);
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};
const clientDateAdded = client => {
  const value = client.dateAdded || client.createdAt;
  return value ? toDateInput(value) : '';
};
const displayDate = (value, includeTime = false) => {
  if (!value) return '-';
  const raw = String(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString([], includeTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' });
};
const displayClientDateAdded = client => displayDate(clientDateAdded(client));

let clients = [];
let page = location.hash.slice(1) || 'dashboard';
let settings = {};
let openTaskCount;
let notifications = [];
let notificationLoadError = '';
let notificationPanelOpen = false;
const NOTIFICATION_READ_KEY = 'crm-read-notifications';
let readNotificationIds = new Set();
try {
  const savedNotifications = JSON.parse(localStorage.getItem(NOTIFICATION_READ_KEY) || '[]');
  if (Array.isArray(savedNotifications)) readNotificationIds = new Set(savedNotifications.filter(id => typeof id === 'string'));
} catch (_) {}
function applyTheme(theme) {
  const selected = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = selected;
  try { localStorage.setItem('crm-theme', selected); } catch (_) {}
  const button = $('#themeToggle');
  if (button) button.textContent = selected === 'dark' ? 'Light mode' : 'Dark mode';
}
function renderBrandName(company) {
  const companyName = String(company || 'Company').trim() || 'Company';
  const companyLabel = document.createElement('span');
  companyLabel.className = companyName.toLowerCase() === 'right head' ? 'brand-orange' : '';
  companyLabel.textContent = companyName;
  const productLabel = document.createElement('span');
  productLabel.className = 'brand-blue';
  productLabel.textContent = ' HR Consultants';
  $('#brandName').replaceChildren(companyLabel, productLabel);
  document.title = $('#brandName').textContent;
}
async function toggleTheme() {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(theme);
  try { await api('/settings', 'PUT', { theme }); settings.theme = theme; }
  catch (e) { toast('Theme saved on this device; account preference could not be saved.'); }
}
window.addEventListener('storage', event => {
  if (event.key === 'crm-theme') applyTheme(event.newValue);
});

const PAGES = {
  dashboard: { title: 'Dashboard', icon: '&#9638;' },
  clients: { title: 'All Clients', icon: '&#9776;', filter: () => true },
  calls: { title: 'Calling Status', icon: '&#9742;', filter: c => c.stage === 'new' || c.stage === 'contacted' || c.callStatus !== 'not_called' },
  processing: { title: 'Processing Clients', icon: '&#8635;', dot: '#d97706', filter: c => c.stage === 'contacted' },
  followups: { title: 'Follow-up Reminders', icon: '&#9200;', filter: hasActiveFollowUp, sort: (a, b) => a.followUp.localeCompare(b.followUp) },
  replied: { title: 'Replies (Blue Zone)', icon: '&#9993;', dot: '#2563eb', filter: c => c.stage === 'replied' },
  onboarded: { title: 'Onboarded Clients', icon: '&#10003;', dot: '#16a34a', filter: c => c.stage === 'onboarded' },
  redzone: { title: 'Red Zone (Said No)', icon: '&#10005;', dot: '#dc2626', filter: c => c.stage === 'rejected' },
  connectlater: { title: 'Connect Later (Orange)', icon: '&#8635;', dot: '#f97316', filter: c => c.stage === 'connect_later' },
  tasks: { title: 'Tasks', icon: '&#9745;' },
  deals: { title: 'Deals Pipeline', icon: '&#36;' },
  reports: { title: 'Reports', icon: '&#9636;' },
  history: { title: "Today's Activity", icon: '&#8635;' },
  mail: { title: 'Mass Mailing', icon: '&#9993;' },
  templates: { title: 'Email Templates', icon: '&#9998;' },
  assistant: { title: 'AI Assistant', icon: '&#10024;' },
  settings: { title: 'Settings & Import', icon: '&#9881;' }
};

let refreshSequence = 0;
async function refresh() {
  const sequence = ++refreshSequence;
  const [nextClients, tasks] = await Promise.all([
    api('/clients'),
    api('/tasks').catch(() => null),
    refreshNotifications()
  ]);
  // A slower request started before a save must not replace the newer list.
  if (sequence !== refreshSequence) return;
  clients = nextClients;
  if (tasks) openTaskCount = tasks.filter(task => !task.done).length;
}

function renderNav() {
  const cnt = {
    replied: clients.filter(PAGES.replied.filter).length, onboarded: clients.filter(PAGES.onboarded.filter).length,
    redzone: clients.filter(PAGES.redzone.filter).length, followups: clients.filter(PAGES.followups.filter).length,
    clients: clients.length, processing: clients.filter(PAGES.processing.filter).length, tasks: openTaskCount
  };
  const item = k => `<a data-p="${k}" class="${page === k ? 'active' : ''}" onclick="go('${k}')">
    ${PAGES[k].dot ? `<span class="dot" style="background:${PAGES[k].dot}"></span>` : `<span>${PAGES[k].icon}</span>`}
    ${PAGES[k].title}${cnt[k] !== undefined ? `<span class="count">${cnt[k]}</span>` : ''}</a>`;
  $('#nav').innerHTML = `<div class="sep">Overview</div>${item('dashboard')}
    <div class="sep">Pipeline</div>${item('clients')}${item('processing')}${item('followups')}
    <div class="sep">Zones</div>${item('replied')}${item('onboarded')}${item('redzone')}${item('connectlater')}
    <div class="sep">Sales tools</div>${item('tasks')}${item('deals')}${item('reports')}${item('history')}
    <div class="sep">Outreach</div>${item('mail')}${item('templates')}
    <div class="sep">AI</div>${item('assistant')}
    <div class="sep">System</div>${item('settings')}`;
}

function unreadNotificationCount() {
  return notifications.filter(notification => !readNotificationIds.has(notification.id)).length;
}
function saveReadNotifications() {
  try { localStorage.setItem(NOTIFICATION_READ_KEY, JSON.stringify([...readNotificationIds])); } catch (_) {}
}
function renderNotificationButton() {
  const button = $('#notificationButton'), countBadge = $('#notificationCount');
  if (!button || !countBadge) return;
  const count = unreadNotificationCount();
  countBadge.hidden = count === 0;
  countBadge.textContent = count > 99 ? '99+' : String(count);
  button.setAttribute('aria-label', count ? `Notifications, ${count} unread` : 'Notifications');
  button.setAttribute('aria-expanded', String(notificationPanelOpen));
}
function renderNotificationPanel() {
  const panel = $('#notificationPanel');
  if (!panel) return;
  const icons = { followup: '&#9200;', task: '&#9745;', reply: '&#9993;', campaign: '&#9993;' };
  const unread = unreadNotificationCount();
  panel.innerHTML = `<div class="notification-panel-head"><b>Notifications</b><button type="button" class="notification-mark-read" onclick="markAllNotificationsRead()" ${unread ? '' : 'disabled'}>Mark all read</button></div>
    ${notificationLoadError ? `<div class="notification-error">${esc(notificationLoadError)}</div>` : ''}
    <div class="notification-list">${notifications.map(notification => `<button type="button" class="notification-item ${readNotificationIds.has(notification.id) ? 'read' : 'unread'}" onclick="openNotification('${esc(notification.id)}')">
      <span class="notification-icon notification-icon-${esc(notification.type)}">${icons[notification.type] || '&#8226;'}</span>
      <span class="notification-copy"><b>${esc(notification.title)}</b><span>${esc(notification.detail || '')}</span><small>${fmt(notification.at)}</small></span>
      ${readNotificationIds.has(notification.id) ? '' : '<span class="notification-unread-dot" aria-label="Unread"></span>'}
    </button>`).join('') || (!notificationLoadError ? '<div class="notification-empty">You’re all caught up.</div>' : '')}</div>`;
}
async function refreshNotifications() {
  try {
    notifications = await api('/notifications');
    notificationLoadError = '';
    const activeIds = new Set(notifications.map(notification => notification.id));
    const nextReadIds = [...readNotificationIds].filter(id => activeIds.has(id));
    if (nextReadIds.length !== readNotificationIds.size) {
      readNotificationIds = new Set(nextReadIds);
      saveReadNotifications();
    }
  } catch (error) {
    notificationLoadError = error.message || 'Could not load notifications.';
    console.error('Could not load notifications:', error);
  }
  renderNotificationButton();
  if (notificationPanelOpen) renderNotificationPanel();
}
async function toggleNotifications() {
  notificationPanelOpen = !notificationPanelOpen;
  const panel = $('#notificationPanel');
  if (!panel) return;
  panel.hidden = !notificationPanelOpen;
  renderNotificationButton();
  if (notificationPanelOpen) {
    await refreshNotifications();
    panel.hidden = false;
    renderNotificationPanel();
  }
}
function markAllNotificationsRead() {
  notifications.forEach(notification => readNotificationIds.add(notification.id));
  saveReadNotifications();
  renderNotificationButton();
  renderNotificationPanel();
}
async function openNotification(id) {
  const notification = notifications.find(item => item.id === id);
  if (!notification) return;
  readNotificationIds.add(notification.id);
  saveReadNotifications();
  notificationPanelOpen = false;
  $('#notificationPanel').hidden = true;
  renderNotificationButton();
  if (notification.type === 'followup') go('followups');
  else if (notification.type === 'task') go('tasks');
  else if (notification.type === 'campaign') go('mail');
  else if (notification.clientId) {
    if (page !== 'clients') go('clients');
    await openClient(notification.clientId);
  }
}
document.addEventListener('click', event => {
  if (notificationPanelOpen && !event.target.closest('.notification-anchor')) {
    notificationPanelOpen = false;
    $('#notificationPanel').hidden = true;
    renderNotificationButton();
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && notificationPanelOpen) {
    notificationPanelOpen = false;
    $('#notificationPanel').hidden = true;
    renderNotificationButton();
    $('#notificationButton').focus();
  }
});

let listLimit = 200; // rows drawn at once; "Show more" adds 200 (keeps big lists fast)
const CLIENT_DATE_FILTER_KEY = 'righthead-crm-client-date-filter';
let clientDateFilter = (() => {
  try { return localStorage.getItem(CLIENT_DATE_FILTER_KEY) || ''; } catch (_) { return ''; }
})();
function setClientDateFilter(value) {
  clientDateFilter = value || '';
  try { localStorage.setItem(CLIENT_DATE_FILTER_KEY, clientDateFilter); } catch (_) {}
  renderList();
}
const selectedClientIds = new Set();
let followUpViewFilter = 'today';
let renderedClientIds = [];
let pendingClientFilters = null;
function go(p) {
  if (page !== p) selectedClientIds.clear();
  page = p; listLimit = 200; location.hash = p; render();
}
let dashDateRange = { preset: 'all', from: '', to: '' };
function setDashboardPreset(preset) {
  const today = toDateInput(new Date());
  if (preset === 'today') dashDateRange = { preset, from: today, to: today };
  else if (preset === 'week') {
    const start = new Date();
    start.setDate(start.getDate() - 6);
    dashDateRange = { preset, from: toDateInput(start), to: today };
  } else if (preset === 'month') {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    dashDateRange = { preset, from: toDateInput(monthStart), to: today };
  } else {
    dashDateRange = { preset: 'all', from: '', to: '' };
  }
  renderDashboard();
}
function applyDashboardCustomDate() {
  const from = $('#dashFrom')?.value || '';
  const to = $('#dashTo')?.value || '';
  dashDateRange = { preset: from || to ? 'custom' : 'all', from, to };
  renderDashboard();
}
function openClientsWithFilter(filters = {}) {
  pendingClientFilters = { stage: '', communication: '', ...filters };
  if (page === 'dashboard') {
    pendingClientFilters.dashboardFilter = true;
    pendingClientFilters.dateFrom = dashDateRange.from;
    pendingClientFilters.dateTo = dashDateRange.to;
  }
  go('clients');
}
function openEmailActivityHistory() {
  historyPeriod = 'day';
  historyType = 'mail';
  historyDate = dashDateRange.from || toDateInput(new Date());
  historyLimit = 10000;
  go('history');
}
function openProcessingClients() {
  pendingClientFilters = { stage: '', communication: '', processing: true, dashboardFilter: true };
  if (dashDateRange.from || dashDateRange.to) {
    pendingClientFilters.dateFrom = dashDateRange.from;
    pendingClientFilters.dateTo = dashDateRange.to;
  }
  go('processing');
}
function setFollowUpViewFilter(filter) {
  if (!['today', 'overdue', 'upcoming'].includes(filter)) return;
  followUpViewFilter = filter;
  selectedClientIds.clear();
  listLimit = 200;
  renderList();
}
window.addEventListener('hashchange', () => {
  const nextPage = location.hash.slice(1) || 'dashboard';
  if (page !== nextPage) selectedClientIds.clear();
  page = nextPage; listLimit = 200; render();
});

async function render() {
  $('#pageTitle').textContent = PAGES[page]?.title || 'Dashboard';
  renderNav();
  if (page === 'dashboard') return renderDashboard();
  if (page === 'mail') return renderMail();
  if (page === 'tasks') return renderTasks();
  if (page === 'deals') return renderDeals();
  if (page === 'reports') return renderReports();
  if (page === 'history') return renderHistory();
  if (page === 'templates') return renderTemplates();
  if (page === 'assistant') return renderAssistant();
  if (page === 'settings') return renderSettings();
  renderList();
}

// ---------- dashboard ----------
const listItems = (arr, extra) => arr.length ? arr.map(c => `<div class="item" onclick="openClient('${c.id}')"><b>${esc(c.name)}</b> ${esc(c.company ? '· ' + c.company : '')}
  <small>${extra(c)}</small></div>`).join('') : '<div class="empty">Nothing here yet.</div>';

async function renderDashboard() {
  const params = new URLSearchParams();
  if (dashDateRange.from) params.set('from', dashDateRange.from);
  if (dashDateRange.to) params.set('to', dashDateRange.to);
  const query = params.toString();
  const d = await api('/dashboard' + (query ? '?' + query : ''));
  const commCounts = Object.keys(COMMUNICATION).map(k => Number(d.communication?.[k] || 0));
  const maxCommunication = Math.max(1, ...commCounts);
  const dateFilterParam = d.from && d.from === d.to ? d.from : '';
  const rangeLabel = d.from || d.to
    ? `${d.from ? displayDate(d.from) : 'Start'} - ${d.to ? displayDate(d.to) : 'Today'} · ${d.total} client(s)`
    : `All dates · ${d.total} client(s)`;
  $('#view').innerHTML = `
  <div class="dash-date-bar" role="region" aria-label="Dashboard date filter">
    <div class="dash-date-presets">
      <button type="button" class="dash-date-pill${dashDateRange.preset === 'all' ? ' is-active' : ''}" onclick="setDashboardPreset('all')">All dates</button>
      <button type="button" class="dash-date-pill${dashDateRange.preset === 'today' ? ' is-active' : ''}" onclick="setDashboardPreset('today')">Today</button>
      <button type="button" class="dash-date-pill${dashDateRange.preset === 'week' ? ' is-active' : ''}" onclick="setDashboardPreset('week')">Last 7 days</button>
      <button type="button" class="dash-date-pill${dashDateRange.preset === 'month' ? ' is-active' : ''}" onclick="setDashboardPreset('month')">This month</button>
    </div>
    <div class="dash-date-inputs">
      <label>From <input id="dashFrom" type="date" value="${esc(dashDateRange.from)}" onchange="applyDashboardCustomDate()"></label>
      <label>To <input id="dashTo" type="date" value="${esc(dashDateRange.to)}" onchange="applyDashboardCustomDate()"></label>
      ${(dashDateRange.from || dashDateRange.to) ? '<button type="button" class="btn small" onclick="setDashboardPreset(\'all\')">Clear</button>' : ''}
    </div>
    <span class="dash-date-count">${esc(rangeLabel)}</span>
  </div>
  <div class="dash-summary-label">Client totals · New + Processing + Replies + Onboarded + Connect later + Red zone = Total clients</div>
  <div class="dash-summary-label secondary">After reminder #4, clients with no reply move to Red zone after 48 hours.</div>
  <div class="grid stats dash-stage-cards">
    <div class="stat" onclick="openClientsWithFilter({dateAdded:'${dateFilterParam}'})"><b>${d.total}</b><span>Total clients</span></div>
    <div class="stat" onclick="openClientsWithFilter({stage:'new'})"><b>${d.stages.new || 0}</b><span>New clients</span></div>
    <div class="stat processing" onclick="openProcessingClients()"><b>${d.stages.contacted || 0}</b><span>Processing · contacted</span></div>
    <div class="stat blue" onclick="openClientsWithFilter({stage:'replied'})"><b>${d.stages.replied || 0}</b><span>Replies</span></div>
    <div class="stat green" onclick="openClientsWithFilter({stage:'onboarded'})"><b>${d.stages.onboarded}</b><span>Onboarded</span></div>
    <div class="stat orange" onclick="openClientsWithFilter({stage:'connect_later'})"><b>${d.stages.connect_later || 0}</b><span>Connect later</span></div>
    <div class="stat red" onclick="openClientsWithFilter({stage:'rejected'})"><b>${d.stages.rejected}</b><span>Red zone (said no)</span></div>
  </div>
  <div class="dash-summary-label secondary">Additional activity · these counts can overlap stage totals</div>
  <div class="grid stats dash-activity-cards">
    <div class="stat amber" onclick="go('followups')"><b>${d.overdue + d.dueToday}</b><span>Follow-ups due (${d.overdue} overdue)</span></div>
    <button type="button" class="stat email-shared-card" onclick="openEmailActivityHistory()"><b>${d.emailSent ?? d.emailShared}</b><span>Emails sent · open email activity</span></button>
  </div>
  ${communicationSummaryCard({
    total: d.communicationSummary?.totalCommunication ?? d.communicationSummary?.contacted ?? 0,
    notReceived: d.communicationSummary?.outcomes?.not_contacted ?? d.communication?.not_contacted ?? 0,
    interested: d.communicationSummary?.interested ?? 0,
    notInterested: d.communicationSummary?.notInterested ?? 0,
    connectLater: d.communicationSummary?.connectLater ?? 0,
    outcomes: d.communication || d.communicationSummary?.outcomes || {}
  })}
  <div class="grid cols">
    <div class="panel amber dash-card dash-followups"><h3><span>Follow-up Reminders <small class="dash-followup-count">${d.overdue + d.dueToday} due</small></span><a onclick="go('followups')">view all</a></h3>
      ${listItems(d.reminders.slice(0, 4), c => `<span class="${isLate(c.followUp) ? 'late' : ''}">${isLate(c.followUp) ? 'Overdue' : 'Today'} · ${fmt(c.followUp)}</span>${c.phone ? ` · ${esc(c.phone)}` : ''}`)}
      ${d.reminders.length > 4 ? `<button class="dash-more-link" onclick="go('followups')">View ${d.reminders.length - 4} more due reminders</button>` : ''}
      ${d.upcoming?.length ? `<div class="dash-upcoming"><b>Coming up</b>${listItems(d.upcoming.slice(0, 2), c => `${fmt(c.followUp)}${c.phone ? ` · ${esc(c.phone)}` : ''}`)}</div>` : ''}
    </div>
    <div class="panel blue dash-card"><h3>Client Replies (Blue) <a onclick="go('replied')">view all</a></h3>
      ${listItems(d.replied, c => esc(c.lastReply || 'Client replied').slice(0, 90))}
    </div>
    <div class="panel green dash-card"><h3>Onboarded Clients <a onclick="go('onboarded')">view all</a></h3>
      ${listItems(d.onboarded, c => `Onboarded ${fmt(c.updatedAt)}`)}
    </div>
    <div class="panel red dash-card"><h3>Red Zone - Said No <a onclick="go('redzone')">view all</a></h3>
      ${listItems(d.rejected, c => esc(c.notes || 'Not interested').slice(0, 90))}
    </div>
    <div class="panel dash-card"><h3>Mass Mailing <a onclick="go('mail')">open</a></h3>
      ${d.campaigns.length ? d.campaigns.map(m => `<div class="item"><b>${esc(m.subject)}</b><small>${fmt(m.at)} · ${m.sent}/${m.total} sent${m.simulated ? ' (simulated)' : ''}${m.failed ? ' · ' + m.failed + ' failed' : ''}${m.skipped ? ' · ' + m.skipped + ' skipped' : ''}${m.status === 'sending' ? ' · sending' : m.status === 'interrupted' ? ' · interrupted' : ''}</small></div>`).join('') : '<div class="empty">No campaigns sent yet.</div>'}
      <div class="actions"><button class="btn primary small" onclick="go('mail')">New campaign</button></div>
    </div>
  </div>`;
}

// ---------- list pages ----------
function renderList() {
  // Re-rendering replaces the table, which would otherwise reset the scroll
  // position. Remember where the user was scrolled to and restore it after.
  const scrollBefore = window.scrollY;
  const tableWrapBefore = $('.client-table-wrap')?.scrollTop || 0;
  const cfg = PAGES[page] || PAGES.clients;
  const q = $('#search').value.trim().toLocaleLowerCase();
  let rows = clients.filter(cfg.filter);
  if (q) rows = rows.filter(c => [c.name, c.company, c.phone, c.email, ...(c.alternateEmails || []), c.location, c.website, c.source, c.notes, c.stage, STAGES[c.stage], clientCommunicationStatus(c), COMMUNICATION[clientCommunicationStatus(c)]]
    .some(value => String(value || '').toLocaleLowerCase().includes(q)));
  rows.sort(cfg.sort || ((a, b) => String(a.createdAt || a.updatedAt || '').localeCompare(String(b.createdAt || b.updatedAt || '')) || String(a.name).localeCompare(String(b.name))));
  if (page === 'followups') rows = rows.filter(c => followUpBucket(c) === followUpViewFilter);
  const isClientList = page === 'clients' || page === 'calls' || page === 'processing';
  const presetFilters = pendingClientFilters;
  pendingClientFilters = null;
  const selected = id => $(`#${id}`)?.value || '';
  const stage = presetFilters ? presetFilters.stage : selected('stageF');
  const communication = presetFilters ? presetFilters.communication : selected('communicationF');
  const emailShared = selected('emailSharedF'), credentialsShared = selected('credentialsSharedF'), followUp = selected('followUpF');
  const hasPresetDate = presetFilters && Object.hasOwn(presetFilters, 'dateAdded');
  if (hasPresetDate) {
    clientDateFilter = presetFilters.dateAdded || '';
    try { localStorage.setItem(CLIENT_DATE_FILTER_KEY, clientDateFilter); } catch (_) {}
  }
  const dateAdded = hasPresetDate ? clientDateFilter : (presetFilters?.dashboardFilter ? '' : (selected('dateAddedF') || clientDateFilter));
  const dateFrom = presetFilters?.dateFrom || '';
  const dateTo = presetFilters?.dateTo || '';
  const stageFilter = isClientList ? `<div class="client-filter-row"><select id="stageF" aria-label="Filter by stage" onchange="renderList()"><option value="">All stages</option>${Object.keys(STAGES).map(k => `<option value="${k}" ${stage === k ? 'selected' : ''}>${STAGES[k]}</option>`).join('')}</select>
    <select id="communicationF" aria-label="Filter by communication status" onchange="renderList()"><option value="">All communication</option><option value="contacted_group" ${communication === 'contacted_group' ? 'selected' : ''}>Contacted (All)</option><option value="interested_group" ${communication === 'interested_group' ? 'selected' : ''}>Interested (All)</option><option value="not_interested_group" ${communication === 'not_interested_group' ? 'selected' : ''}>Not interested</option>${Object.keys(COMMUNICATION).map(k => `<option value="${k}" ${communication === k ? 'selected' : ''}>${COMMUNICATION[k]}</option>`).join('')}</select>
    <select id="emailSharedF" aria-label="Filter by email shared" onchange="renderList()"><option value="">Email shared: any</option><option value="true" ${emailShared === 'true' ? 'selected' : ''}>Email shared: yes</option><option value="false" ${emailShared === 'false' ? 'selected' : ''}>Email shared: no</option></select>
    <select id="credentialsSharedF" aria-label="Filter by credentials shared" onchange="renderList()"><option value="">Credentials: any</option><option value="true" ${credentialsShared === 'true' ? 'selected' : ''}>Credentials: yes</option><option value="false" ${credentialsShared === 'false' ? 'selected' : ''}>Credentials: no</option></select>
    <select id="followUpF" aria-label="Filter by follow-up" onchange="renderList()"><option value="">Follow-up: any</option><option value="set" ${followUp === 'set' ? 'selected' : ''}>Follow-up set</option><option value="none" ${followUp === 'none' ? 'selected' : ''}>No follow-up</option><option value="overdue" ${followUp === 'overdue' ? 'selected' : ''}>Overdue</option><option value="today" ${followUp === 'today' ? 'selected' : ''}>Due today</option></select>
    <label class="client-date-filter">Date Added<input id="dateAddedF" type="date" aria-label="Date added" value="${esc(dateAdded)}" onchange="setClientDateFilter(this.value)"></label>
    <button class="btn small" type="button" onclick="clearClientFilters()">Clear filters</button></div>` : '';
  const followUpFilterBar = page === 'followups' ? `<div class="followup-view-filter" role="group" aria-label="Follow-up date filter"><button type="button" class="btn${followUpViewFilter === 'today' ? ' primary' : ''}" aria-pressed="${followUpViewFilter === 'today'}" onclick="setFollowUpViewFilter('today')">Due today (${clients.filter(c => hasActiveFollowUp(c) && followUpBucket(c) === 'today').length})</button><button type="button" class="btn${followUpViewFilter === 'overdue' ? ' primary' : ''}" aria-pressed="${followUpViewFilter === 'overdue'}" onclick="setFollowUpViewFilter('overdue')">Overdue (${clients.filter(c => hasActiveFollowUp(c) && followUpBucket(c) === 'overdue').length})</button><button type="button" class="btn${followUpViewFilter === 'upcoming' ? ' primary' : ''}" aria-pressed="${followUpViewFilter === 'upcoming'}" onclick="setFollowUpViewFilter('upcoming')">Upcoming (${clients.filter(c => hasActiveFollowUp(c) && followUpBucket(c) === 'upcoming').length})</button><span class="followup-filter-note">Select clients below to send them an email.</span></div>` : '';
  if (isClientList) {
    if (stage) rows = rows.filter(c => (Object.hasOwn(STAGES, c.stage) ? c.stage : 'new') === stage);
    const processingFilter = c => c.stage === 'contacted';
    if (presetFilters?.processing === true) rows = rows.filter(processingFilter);
    if (communication === 'contacted_group') rows = rows.filter(isClientContacted);
    else if (communication === 'interested_group') rows = rows.filter(isClientInterested);
    else if (communication === 'not_interested_group') rows = rows.filter(isClientNotInterested);
    else if (communication) rows = rows.filter(c => clientCommunicationStatus(c) === communication);
    if (emailShared) rows = rows.filter(c => Boolean(c.emailShared) === (emailShared === 'true'));
    if (credentialsShared) rows = rows.filter(c => Boolean(c.credentialsShared) === (credentialsShared === 'true'));
    if (dateAdded) rows = rows.filter(c => clientDateAdded(c) === dateAdded);
    if (dateFrom || dateTo) rows = rows.filter(c => {
      const added = clientDateAdded(c);
      return added && (!dateFrom || added >= dateFrom) && (!dateTo || added <= dateTo);
    });
    if (followUp === 'set') rows = rows.filter(c => Boolean(c.followUp));
    if (followUp === 'none') rows = rows.filter(c => !c.followUp);
    if (followUp === 'overdue' || followUp === 'today') rows = rows.filter(c => {
      if (!c.followUp || ['onboarded', 'rejected'].includes(c.stage)) return false;
      const due = new Date(c.followUp), now = new Date();
      return followUp === 'overdue' ? due < new Date(now.getFullYear(), now.getMonth(), now.getDate()) : due >= new Date(now.getFullYear(), now.getMonth(), now.getDate()) && due < new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    });
  }
  const total = rows.length;
  rows = rows.slice(0, listLimit);
  renderedClientIds = rows.map(client => client.id);
  const clientHeader = (index, title, content = title) => `<th>${content}<button type="button" class="client-column-resizer" data-resize-client-column="${index}" aria-label="Resize ${title} column" title="Drag to resize · use arrow keys"></button></th>`;
  const listCommSummary = page === 'clients' ? communicationSummaryCard({
    total: rows.filter(isClientContacted).length,
    notReceived: rows.filter(c => clientCommunicationStatus(c) === 'not_contacted').length,
    interested: rows.filter(isClientInterested).length,
    notInterested: rows.filter(isClientNotInterested).length,
    connectLater: rows.filter(c => clientCommunicationStatus(c) === 'connect_later').length,
    outcomes: Object.fromEntries(Object.keys(COMMUNICATION).map(status => [
      status,
      rows.filter(c => clientCommunicationStatus(c) === status).length
    ])),
    activeFilter: communication
  }) : '';
  $('#view').innerHTML = `${listCommSummary}${followUpFilterBar}<div class="toolbar">${stageFilter}<span style="color:var(--muted)">${total} record(s)</span>${page === 'clients' ? `<button class="btn" onclick="go('settings')">&#128229; Import clients</button>` + exportBtn('clients') : ''}</div>
  <div class="bulk-status-toolbar" id="bulkStatusToolbar" hidden>
    <span class="bulk-selected-count" id="bulkSelectedCount"></span>
    <span class="bulk-note">Same values apply to every selected record. Blank fields stay unchanged.</span>
    <label class="bulk-field">Stage<select id="bulkStage"><option value="">Keep current</option>${Object.entries(STAGES).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></label>
    <label class="bulk-field">Communication status<select id="bulkCommunication">${communicationSelectOptions('', { includeBlank: 'Keep current' })}</select></label>
    <label class="bulk-field">Email shared<select id="bulkEmailShared"><option value="">Keep current</option><option value="true">Yes</option><option value="false">No</option></select></label>
    <label class="bulk-field">Credentials shared<select id="bulkCredentialsShared"><option value="">Keep current</option><option value="true">Yes</option><option value="false">No</option></select></label>
    <label class="bulk-field">Follow-up<input id="bulkFollowUp" type="datetime-local"></label>
    <label class="bulk-clear"><input id="bulkClearFollowUp" type="checkbox"> Clear follow-up</label>
    <label class="bulk-field">Location<input id="bulkLocation" maxlength="200" placeholder="Leave blank to keep"></label>
    <label class="bulk-clear"><input id="bulkClearLocation" type="checkbox"> Clear location</label>
    <label class="bulk-field">Website<input id="bulkWebsite" maxlength="500" placeholder="Leave blank to keep"></label>
    <label class="bulk-clear"><input id="bulkClearWebsite" type="checkbox"> Clear website</label>
    <label class="bulk-field">Source / link<input id="bulkSource" maxlength="500" placeholder="Leave blank to keep"></label>
    <label class="bulk-clear"><input id="bulkClearSource" type="checkbox"> Clear source</label>
    <label class="bulk-field bulk-notes">Notes<textarea id="bulkNotes" maxlength="6000" rows="2" placeholder="Leave blank to keep"></textarea></label>
    <label class="bulk-clear"><input id="bulkClearNotes" type="checkbox"> Clear notes</label>
    <div class="bulk-actions">
      <button class="btn primary" id="bulkSendMailButton" onclick="openBulkSendMailModal()" style="background:#2563eb;border-color:#2563eb" hidden><b>&#9993; Send mail to ${selectedClientIds.size} selected client(s)</b></button>
      <button class="btn primary" id="bulkApplyButton" onclick="applyBulkClientStatus()">Apply to selected</button>
      <button class="btn danger" id="bulkDeleteClientsButton" onclick="deleteSelectedClients()">Delete selected</button>
      <button class="btn" onclick="clearClientSelection()">Clear selection</button>
    </div>
  </div>
  <div class="table-wrap client-table-wrap"><table class="client-table"><colgroup>${CLIENT_TABLE_DEFAULT_WIDTHS.map((_, index) => `<col data-client-column="${index}">`).join('')}</colgroup><thead><tr>${clientHeader(0, 'Select', '<input id="selectVisibleClients" type="checkbox" aria-label="Select all visible clients" title="Select all visible clients" onchange="toggleVisibleClientSelection(this.checked)">')}${clientHeader(1, 'Client')}${clientHeader(2, 'Contact')}${clientHeader(3, 'Date Added')}${clientHeader(4, 'Stage')}${clientHeader(5, 'Communication status')}${clientHeader(6, 'Email shared')}${clientHeader(7, 'Credentials shared')}${clientHeader(8, 'Next follow-up')}${clientHeader(9, 'Last Updated')}${clientHeader(10, 'Remarks')}${clientHeader(11, 'Total Turns')}${clientHeader(12, 'Additional Details')}${clientHeader(13, 'Actions')}</tr></thead><tbody>
  ${rows.map(c => `<tr class="row-${Object.hasOwn(STAGES, c.stage) ? c.stage : 'new'}">
    <td class="client-select-cell"><input class="client-row-select" type="checkbox" value="${esc(c.id)}" aria-label="Select ${esc(c.name)}" ${selectedClientIds.has(c.id) ? 'checked' : ''} onchange="toggleClientSelection('${c.id}',this.checked)"></td>
    <td><b>${esc(c.name)}</b><br><small style="color:var(--muted)">${esc(c.company)}${c.location ? ' · ' + esc(c.location) : ''}</small></td>
    <td>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a><br>` : ''}<small${c.invalidEmailAddress && sameEmail(c.invalidEmailAddress, c.email) ? ' style="display:inline-block;color:#b42318;background:#fff1f0;border:1px solid #f2a7a1;border-radius:4px;padding:2px 5px" title="Email address delivery failed"' : ''}>${esc(c.email)}${c.alternateEmails?.length ? ` (+${c.alternateEmails.length} additional)` : ''}</small></td>
    <td>${displayClientDateAdded(c)}</td>
    <td><select class="client-stage-select b-${Object.hasOwn(STAGES, c.stage) ? c.stage : 'new'}" aria-label="Stage for ${esc(c.name)}" onchange="quick('${c.id}',{stage:this.value})">${Object.entries(STAGES).map(([key, label]) => `<option value="${key}" ${(c.stage || 'new') === key ? 'selected' : ''}>${label}</option>`).join('')}</select></td>
    <td><select class="client-comm-select" aria-label="Communication status for ${esc(c.name)}" onchange="quick('${c.id}',{communicationStatus:this.value})">${communicationSelectOptions(clientCommunicationStatus(c))}</select></td>
    <td><select aria-label="Email shared with ${esc(c.name)}" onchange="quick('${c.id}',{emailShared:this.value === 'true'})"><option value="false" ${c.emailShared ? '' : 'selected'}>No</option><option value="true" ${c.emailShared ? 'selected' : ''}>Yes</option></select></td>
    <td><select aria-label="Credentials shared with ${esc(c.name)}" onchange="quick('${c.id}',{credentialsShared:this.value === 'true'})"><option value="false" ${c.credentialsShared ? '' : 'selected'}>No</option><option value="true" ${c.credentialsShared ? 'selected' : ''}>Yes</option></select></td>
    <td class="${isLate(c.followUp) ? 'late' : ''}">${displayDate(c.followUp, true)}</td>
    <td>${displayDate(c.updatedAt || c.createdAt)}</td>
    <td><textarea class="client-remarks-input" aria-label="Remarks for ${esc(c.name)}" placeholder="Add remarks..." maxlength="6000" rows="2" onchange="quick('${c.id}',{notes:this.value})">${esc(c.notes || '')}</textarea></td>
    <td><input class="client-total-turns-input" type="number" min="0" max="100000" step="1" aria-label="Total turns for ${esc(c.name)}" value="${Number.isInteger(Number(c.totalTurns)) ? Number(c.totalTurns) : 0}" onchange="quick('${c.id}',{totalTurns:this.value === '' ? 0 : Number(this.value)})"></td>
    <td><textarea class="client-remarks-input" aria-label="Additional details for ${esc(c.name)}" placeholder="Add details..." maxlength="6000" rows="2" onchange="quick('${c.id}',{details:this.value})">${esc(c.details || '')}</textarea></td>
    <td class="client-actions-cell"><div class="client-actions">
      <button class="btn small icon-action client-action-open" onclick="openClient('${c.id}')" title="Open client" aria-label="Open client">${CLIENT_ACTION_ICONS.open}</button>
      ${clientWebsiteUrl(c.website) ? `<a class="btn small icon-action client-action-website" href="${esc(clientWebsiteUrl(c.website))}" target="_blank" rel="noopener" title="Visit website" aria-label="Visit website">${CLIENT_ACTION_ICONS.website}</a>` : ''}
      ${c.source && /^https?:\/\//i.test(c.source) && !/linkedin\.com/i.test(c.source) ? `<a class="btn small icon-action client-action-link" href="${esc(c.source)}" target="_blank" rel="noopener" title="Open link" aria-label="Open link">${CLIENT_ACTION_ICONS.link}</a>` : ''}
      ${c.source && /linkedin\.com/i.test(c.source) ? `<a class="btn small icon-action client-action-linkedin" href="${esc(c.source)}" target="_blank" rel="noopener" onclick="logTouch('${c.id}','linkedin','LinkedIn profile opened')" title="LinkedIn" aria-label="LinkedIn">${CLIENT_ACTION_ICONS.linkedin}</a>` : ''}
      ${c.phone ? `<a class="btn small icon-action client-action-whatsapp" href="https://wa.me/${esc(c.phone.replace(/\D/g, ''))}" target="_blank" onclick="logTouch('${c.id}','whatsapp','WhatsApp opened')" title="WhatsApp" aria-label="WhatsApp">${CLIENT_ACTION_ICONS.whatsapp}</a>` : ''}
      ${c.phone ? `<a class="btn small icon-action client-action-call" href="tel:${esc(c.phone)}" onclick="logCall('${c.id}', event)" title="Call" aria-label="Call">${CLIENT_ACTION_ICONS.call}</a>` : ''}
      ${clientSendableEmailAddresses(c).length && !c.optedOut ? `<button class="btn small icon-action client-action-email" onclick="openSendMailModal('${c.id}')" title="Send email" aria-label="Send email">${CLIENT_ACTION_ICONS.email}</button>` : ''}
      <button class="btn small icon-action danger client-action-delete" onclick="delClient('${c.id}')" title="Delete client" aria-label="Delete client">${CLIENT_ACTION_ICONS.delete}</button>
    </div></td>
  </tr>`).join('') || '<tr><td colspan="14" class="empty">No clients in this view.</td></tr>'}</tbody></table></div>${total > rows.length ? `<div class="actions" style="justify-content:center"><button class="btn" onclick="listLimit+=200;renderList()">Show more (${total - rows.length} not shown)</button></div>` : ''}`;
  initClientTableColumnResizers();
  updateClientSelectionUI();
  const tableWrapAfter = $('.client-table-wrap');
  if (tableWrapAfter && tableWrapBefore) tableWrapAfter.scrollTop = tableWrapBefore;
  else if (scrollBefore) window.scrollTo(0, scrollBefore);
}
function clearClientFilters() {
  setClientDateFilter('');
  ['stageF', 'communicationF', 'emailSharedF', 'credentialsSharedF', 'followUpF', 'dateAddedF'].forEach(id => { const input = $(`#${id}`); if (input) input.value = ''; });
  renderList();
}
function updateClientSelectionUI() {
  const toolbar = $('#bulkStatusToolbar');
  if (!toolbar) return;
  toolbar.hidden = selectedClientIds.size === 0;
  $('#bulkSelectedCount').textContent = `${selectedClientIds.size} selected`;
  const sendMailButton = $('#bulkSendMailButton');
  if (sendMailButton) {
    sendMailButton.hidden = selectedClientIds.size === 0;
    sendMailButton.innerHTML = `<b>&#9993; Send mail to ${selectedClientIds.size} selected client(s)</b>`;
  }
  const visibleSelected = renderedClientIds.filter(id => selectedClientIds.has(id)).length;
  const selectVisible = $('#selectVisibleClients');
  if (selectVisible) {
    selectVisible.checked = renderedClientIds.length > 0 && visibleSelected === renderedClientIds.length;
    selectVisible.indeterminate = visibleSelected > 0 && visibleSelected < renderedClientIds.length;
  }
}
function toggleClientSelection(id, checked) {
  if (checked) selectedClientIds.add(id); else selectedClientIds.delete(id);
  updateClientSelectionUI();
}
function toggleVisibleClientSelection(checked) {
  renderedClientIds.forEach(id => checked ? selectedClientIds.add(id) : selectedClientIds.delete(id));
  document.querySelectorAll('.client-row-select').forEach(input => { input.checked = checked; });
  updateClientSelectionUI();
}
function clearClientSelection() {
  selectedClientIds.clear();
  document.querySelectorAll('.client-row-select').forEach(input => { input.checked = false; });
  updateClientSelectionUI();
}
async function deleteSelectedClients() {
  const ids = [...selectedClientIds];
  if (!ids.length || !confirm(`Delete ${ids.length} selected client${ids.length === 1 ? '' : 's'} and their linked tasks? This cannot be undone.`)) return;
  const button = $('#bulkDeleteClientsButton');
  button.disabled = true;
  try {
    const result = await api('/clients/bulk-delete', 'POST', { ids });
    selectedClientIds.clear();
    const deleted = new Set(ids);
    clients = clients.filter(client => !deleted.has(client.id));
    toast(`Deleted ${result.deleted} client${result.deleted === 1 ? '' : 's'}`);
    renderNav(); render();
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}
async function applyBulkClientStatus() {
  const ids = [...selectedClientIds];
  const stage = $('#bulkStage')?.value || '';
  const communicationStatus = $('#bulkCommunication')?.value || '';
  const emailShared = $('#bulkEmailShared')?.value || '';
  const credentialsShared = $('#bulkCredentialsShared')?.value || '';
  const followUpInput = $('#bulkFollowUp')?.value || '';
  const location = $('#bulkLocation')?.value.trim() || '';
  const website = $('#bulkWebsite')?.value.trim() || '';
  const source = $('#bulkSource')?.value.trim() || '';
  const notes = $('#bulkNotes')?.value || '';
  const patch = {};
  if (stage) patch.stage = stage;
  if (communicationStatus) patch.communicationStatus = communicationStatus;
  if (emailShared) patch.emailShared = emailShared === 'true';
  if (credentialsShared) patch.credentialsShared = credentialsShared === 'true';
  if (followUpInput) {
    const localFollowUp = new Date(followUpInput);
    if (!Number.isFinite(localFollowUp.getTime())) return toast('Enter a valid follow-up date and time.');
    patch.followUp = localFollowUp.toISOString();
  }
  if ($('#bulkClearFollowUp')?.checked) patch.followUp = '';
  if (location) patch.location = location;
  if ($('#bulkClearLocation')?.checked) patch.location = '';
  if (website) patch.website = website;
  if ($('#bulkClearWebsite')?.checked) patch.website = '';
  if (source) patch.source = source;
  if ($('#bulkClearSource')?.checked) patch.source = '';
  if (notes.trim()) patch.notes = notes;
  if ($('#bulkClearNotes')?.checked) patch.notes = '';
  if (!ids.length || !Object.keys(patch).length) return toast('Choose at least one field to update.');
  if (!confirm(`Apply these changes to ${ids.length} selected client(s)?`)) return;

  const button = $('#bulkApplyButton');
  if (button) button.disabled = true;
  try {
    const versions = Object.fromEntries(ids.map(id => {
      const current = clients.find(item => item.id === id);
      return [id, current?.updatedAt || current?.createdAt || ''];
    }));
    const result = await api('/clients/bulk-update', 'POST', { ids, patch, versions });
    const updatedIds = new Set((result.clients || []).map(client => client.id));
    [...(result.clients || []), ...(result.failures || []).flatMap(failure => failure.latest ? [failure.latest] : [])]
      .forEach(updated => {
        const index = clients.findIndex(client => client.id === updated.id);
        if (index >= 0) clients[index] = updated;
      });
    updatedIds.forEach(id => selectedClientIds.delete(id));
    renderNav();
    render();
    const failures = result.failures || [];
    if (failures.length) {
      const details = failures.slice(0, 3).map(failure => `${failure.name || failure.id}: ${failure.error}`).join('; ');
      toast(`Updated ${updatedIds.size} of ${ids.length}. Failed: ${details}${failures.length > 3 ? `; and ${failures.length - 3} more` : ''}`);
    } else toast(`Updated ${updatedIds.size} client(s).`);
  } catch (error) {
    toast(error.message || 'Could not update the selected clients.');
  } finally {
    if (button) button.disabled = false;
  }
}
let searchTimer;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer); // wait for a pause in typing before redrawing
  searchTimer = setTimeout(() => {
    listLimit = 200;
    if (page === 'tasks') renderTasks(); else if (page === 'deals') renderDeals(); else if (page === 'history') renderHistory();
    else if (!['dashboard', 'mail', 'settings', 'reports', 'templates', 'assistant'].includes(page)) renderList();
  }, 150);
});

async function quick(id, patch) {
  try {
    const current = clients.find(c => c.id === id);
    const updated = await api('/clients/' + id, 'PUT', { ...patch, expectedUpdatedAt: current?.updatedAt || current?.createdAt || '' });
    const index = clients.findIndex(c => c.id === id);
    if (index >= 0) clients[index] = updated;
    if (editingClientUpdatedAt && id === $('#modalBox')?.dataset?.clientId) {
      editingClientUpdatedAt = updated.updatedAt || updated.createdAt || '';
    }
    renderNav(); render();
    toast('Updated');
  } catch (error) {
    if (error.status === 409) {
      const latest = error.data?.latest;
      const index = clients.findIndex(c => c.id === id);
      if (latest && index >= 0) clients[index] = latest;
      await refresh().catch(() => {}); renderNav(); render();
      toast('Another user changed this client. Latest data loaded; review it and reapply your change if appropriate.');
      return;
    }
    toast(error.message || 'Could not save this change');
    await refresh(); render();
  }
}
let historyType = '';
let historyPeriod = 'day';
// A single day can contain more than the usual first page of events. Load the
// full daily activity window up front so the overview counts and timeline agree.
let historyLimit = 10000;
let historyDate = toDateInput(new Date());
function historyValue(value) {
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return value === '' || value === null || value === undefined ? '—' : String(value);
}
function historyEventName(type) {
  return ({ created: 'Record added', record: 'Record updated', deleted: 'Record deleted', stage: 'Stage changed', call: 'Call status', reply: 'Client reply', mail: 'Email', note: 'Note', task: 'Task', whatsapp: 'WhatsApp', linkedin: 'LinkedIn' })[type] || type;
}

// Format a single client activity for the per-client activity timeline.
// Shows which mail/reminder was sent to which client, with email address, subject, delivery status, etc.
function formatClientActivity(a) {
  const time = a.at ? new Date(a.at).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const sequenceReminder = (a.note || '').match(/sequence follow-up after (\d+) days/i);
  const reminderNumber = a.followUpNumber || Number((a.note || '').match(/follow-up #(\d+)/i)?.[1]) || 0;
  const mailType = a.type === 'mail'
    ? (reminderNumber ? `Reminder #${reminderNumber}` : sequenceReminder ? `Sequence reminder (${sequenceReminder[1]} days)` : 'Initial email')
    : '';
  const label = a.type === 'mail' && (a.massMail || /^Mass mail to /i.test(a.note || '') || /: Mass mail to /i.test(a.note || ''))
    ? `Mass mailing · ${mailType}`
    : mailType || historyEventName(a.type);
  const status = a.deliveryStatus ? ` <span style="color:var(--muted);font-size:11px">· ${esc(a.deliveryStatus)}</span>` : '';
  const followUp = a.isFollowUp && a.followUpNumber ? ` <span style="color:var(--muted);font-size:11px">· Follow-up #${a.followUpNumber}</span>` : '';
  let detail = esc(a.note || '');
  if (a.type === 'mail' && a.emailAddress) {
    detail = `<span style="color:var(--muted);font-size:11px">To: ${esc(a.emailAddress)}</span><br>${detail}`;
  }
  if (a.type === 'mail' && a.emailSubject && !a.note?.includes(a.emailSubject)) {
    detail = `<div style="font-size:11px;color:var(--muted);margin-bottom:2px">Subject: ${esc(a.emailSubject)}</div>${detail}`;
  }
  if (a.type === 'mail') {
    detail += `<details class="client-email-content"><summary>View sent message</summary><div>${a.emailBody ? esc(a.emailBody) : 'Message content was not saved for this older email.'}</div></details>`;
  }
  const changes = a.details?.changes || [];
  if (changes.length) {
    detail += `<div style="margin-top:4px">${changes.map(change => {
      const before = historyValue(change.before);
      const after = historyValue(change.after);
      return `<div><b>${esc(change.label || change.field)}:</b> ${esc(before)} <span aria-hidden="true">&rarr;</span> ${esc(after)}</div>`;
    }).join('')}</div>`;
  }
  return `<div class="client-activity-entry">
    <div class="client-activity-meta"><small>${time}</small><span class="badge">${esc(label)}${status}${followUp}</span></div>
    <div class="client-activity-detail">${detail}</div>
  </div>`;
}
async function renderHistory() {
  const query = $('#search').value.trim();
  const [year, month, day] = historyDate.split('-').map(Number);
  const anchor = new Date(year, month - 1, day);
  let start = new Date(anchor), end;
  if (historyPeriod === 'week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end = new Date(start); end.setDate(end.getDate() + 7);
  } else if (historyPeriod === 'month') {
    start = new Date(year, month - 1, 1); end = new Date(year, month, 1);
  } else if (historyPeriod === 'year') {
    start = new Date(year, 0, 1); end = new Date(year + 1, 0, 1);
  } else {
    end = new Date(year, month - 1, day + 1);
  }
  const from = start.toISOString();
  const to = end.toISOString();
  const periodLabel = historyPeriod === 'day' ? 'day' : historyPeriod === 'week' ? 'week' : historyPeriod;
  const result = await api(`/history?limit=${historyLimit}&type=${encodeURIComponent(historyType)}&q=${encodeURIComponent(query)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  // Older running server processes may not return the summary field yet. The
  // activity list is still the same day-wide event stream, so use it as a
  // fallback instead of rendering misleading zeroes.
  const daySummary = result.summary || result.activities.reduce((counts, activity) => {
    counts[activity.type] = (counts[activity.type] || 0) + 1;
    return counts;
  }, {});
  const countType = type => Number(daySummary[type] || 0);
  const totalDayActions = Object.values(daySummary).reduce((sum, count) => sum + Number(count || 0), 0);
  const recordValues = activity => {
    if (activity.type === 'mail') return `<div class="history-mail-summary"><b>To:</b> ${esc(activity.emailAddress || 'Address not recorded')}${activity.emailSubject ? `<br><b>Subject:</b> ${esc(activity.emailSubject)}` : ''}${activity.deliveryStatus ? `<br><b>Delivery:</b> ${esc(activity.deliveryStatus)}` : ''}${activity.emailBody ? `<details><summary>View sent message</summary><div>${esc(activity.emailBody)}</div></details>` : ''}</div>`;
    const changes = activity.details?.changes || [];
    if (!changes.length) return `<div class="history-note">${esc(activity.note || '')}</div>`;
    return `<div class="history-changes">${changes.map(change => {
      const before = change.before === undefined ? null : historyValue(change.before);
      const after = change.after === undefined ? null : historyValue(change.after);
      return `<div class="history-change"><b>${esc(change.label || change.field)}</b><span>${before === null ? esc(after) : `${esc(before)} <span aria-hidden="true">&rarr;</span> ${esc(after)}`}</span></div>`;
    }).join('')}</div>`;
  };
  $('#view').innerHTML = `<section class="panel today-activity-panel">
    <div class="today-activity-head"><div><h2>Activity by ${periodLabel}</h2><p>Complete activity log for the selected ${periodLabel}, including client changes, emails, calls, replies, and reminders.</p></div><div class="toolbar"><label>Period<select aria-label="Activity period" onchange="historyPeriod=this.value;historyLimit=10000;renderHistory()"><option value="day" ${historyPeriod === 'day' ? 'selected' : ''}>Day</option><option value="week" ${historyPeriod === 'week' ? 'selected' : ''}>Week</option><option value="month" ${historyPeriod === 'month' ? 'selected' : ''}>Month</option><option value="year" ${historyPeriod === 'year' ? 'selected' : ''}>Year</option></select></label><label class="today-activity-date">${historyPeriod === 'year' ? 'Choose year' : 'Choose date'}<input type="${historyPeriod === 'year' ? 'number' : 'date'}" id="historyDate" ${historyPeriod === 'year' ? `min="2000" max="2100" value="${year}" onchange="historyDate=this.value+'-01-01';historyLimit=10000;renderHistory()"` : `value="${esc(historyDate)}" onchange="historyDate=this.value;historyLimit=10000;renderHistory()"`}></label>
    <select aria-label="Activity type" onchange="historyType=this.value;historyLimit=10000;renderHistory()">
      <option value="" ${historyType === '' ? 'selected' : ''}>All activity</option>
      <option value="records" ${historyType === 'records' ? 'selected' : ''}>Record changes</option>
      <option value="mail" ${historyType === 'mail' ? 'selected' : ''}>Emails</option>
      <option value="call" ${historyType === 'call' ? 'selected' : ''}>Calls</option>
      <option value="reply" ${historyType === 'reply' ? 'selected' : ''}>Replies</option>
      <option value="note" ${historyType === 'note' ? 'selected' : ''}>Notes</option>
      <option value="task" ${historyType === 'task' ? 'selected' : ''}>Reminders</option>
      <option value="whatsapp" ${historyType === 'whatsapp' ? 'selected' : ''}>WhatsApp</option>
      <option value="linkedin" ${historyType === 'linkedin' ? 'selected' : ''}>LinkedIn</option>
    </select>
    <span class="history-count">${result.total} matching activities</span></div></div>
    <div class="today-activity-summary"><span><b>${totalDayActions}</b> total actions</span><span><b>${countType('created')}</b> clients added</span><span><b>${countType('mail')}</b> emails shared</span><span><b>${countType('call')}</b> calls</span></div>
  <div class="history-list">${result.activities.map(activity => `<article class="history-entry">
    <div class="history-meta"><time datetime="${esc(activity.at)}">${new Date(activity.at).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time><span class="badge history-badge">${esc(historyEventName(activity.type))}</span></div>
    <h3>${clients.some(client => client.id === activity.clientId)
      ? `<button class="history-client-link" onclick="openClient('${esc(activity.clientId)}')">${esc(activity.clientName)}</button>`
      : esc(activity.clientName)}</h3>
    ${recordValues(activity)}
  </article>`).join('') || '<div class="empty">No activity recorded for this date.</div>'}</div></section>
  ${result.total > result.activities.length ? `<div class="empty">This ${periodLabel} has more than 10,000 recorded activities. Use the activity type filter or search to narrow the list.</div>` : ''}`;
}
async function logCall(id, event) {
  // Let the browser launch the phone app immediately, and log the attempt in CRM.
  const c = clients.find(x => x.id === id);
  if (!c) return;
  if (c.communicationStatus === 'not_interested') return toast('This client is marked not interested in communication.');
  api(`/clients/${id}/activity`, 'POST', { type: 'call', note: `Call initiated to ${c.phone}` })
    .then(() => refresh()).then(() => { renderNav(); if (page === 'dashboard') render(); })
    .catch(() => toast('Call opened; activity could not be saved'));
}
async function logTouch(id, type, note) {
  api(`/clients/${id}/activity`, 'POST', { type, note }).catch(() => toast(`${type} opened; activity could not be saved`));
}

// ---------- client modal ----------
let editingClientUpdatedAt = '';
async function openClient(id) {
  const c = id ? clients.find(x => x.id === id) : {};
  editingClientUpdatedAt = id ? (c?.updatedAt || c?.createdAt || '') : '';
  $('#modalBox').dataset.clientId = id || '';
  const acts = id ? await api(`/clients/${id}/activities`) : [];
  const sentEmails = acts.filter(activity => activity.type === 'mail').sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const latestEmail = sentEmails[0];
  const latestReminder = latestEmail ? (Number(latestEmail.followUpNumber) || Number((latestEmail.note || '').match(/follow-up #(\d+)/i)?.[1]) || 0) : 0;
  $('#modalBox').innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
    <h2 style="margin:0">${id ? esc(c.name) : 'Add Client'}</h2>
    <button class="btn small" onclick="closeModal()" title="Close" style="border:0;background:transparent;font-size:22px;cursor:pointer;color:var(--muted);padding:0 6px;line-height:1">&times;</button>
  </div>
  <div id="f_saveError" class="form-error" role="alert" hidden></div>
  <div class="form">
    <div><label>Name *</label><input id="f_name" value="${esc(c.name)}"></div>
    <div><label>Company</label><input id="f_company" value="${esc(c.company)}"></div>
    <div><label>Date added *</label><input id="f_dateAdded" type="date" required value="${toDateInput(c.dateAdded || c.createdAt)}"></div>
    <div><label>Phone</label><input id="f_phone" value="${esc(c.phone)}"></div>
    <div><label>Primary email</label><div style="display:flex;gap:6px"><input id="f_email" value="${esc(c.email)}" style="flex:1;border-color:${c.invalidEmailAddress && sameEmail(c.invalidEmailAddress, c.email) ? '#d92d20' : ''};background:${c.invalidEmailAddress && sameEmail(c.invalidEmailAddress, c.email) ? '#fff1f0' : ''}" title="${c.invalidEmailAddress && sameEmail(c.invalidEmailAddress, c.email) ? 'Email address not found or rejected' : ''}">${id && clientSendableEmailAddresses(c).length && !c.optedOut ? `<button type="button" class="btn small primary" onclick="openSendMailModal('${id}')" title="Send email to this client" style="white-space:nowrap">&#9993; Send Mail</button>` : ''}</div></div>
    <div class="full"><label>Additional email addresses (one per line)</label><textarea id="f_alternateEmails" placeholder="accounts@example.com&#10;owner@example.com">${esc((c.alternateEmails || []).join('\n'))}</textarea></div>
    ${c.invalidEmailAddress ? `<div class="full" style="color:#b42318;background:#fff1f0;border:1px solid #f2a7a1;border-radius:6px;padding:8px 10px"><b>Invalid email - do not send:</b> ${esc(c.invalidEmailAddress)}. Replace or remove this address before emailing again.</div>` : ''}
    <div><label>Location</label><input id="f_location" value="${esc(c.location || '')}"></div>
    <div><label>Website ${clientWebsiteUrl(c.website) ? `<a href="${esc(clientWebsiteUrl(c.website))}" target="_blank" rel="noopener" style="font-size:11px;margin-left:6px">&#x2197; Open</a>` : ''}</label><input id="f_website" type="url" placeholder="https://example.com" value="${esc(c.website || '')}"></div>
    <div><label>Source / Link ${c.source && /^https?:\/\//i.test(c.source) ? `<a href="${esc(c.source)}" target="_blank" rel="noopener" style="font-size:11px;margin-left:6px">&#x2197; Open</a>` : ''}</label><input id="f_source" value="${esc(c.source || '')}"></div>
    <div><label>Stage</label><select id="f_stage">${Object.keys(STAGES).map(k => `<option value="${k}" ${(c.stage || 'new') === k ? 'selected' : ''}>${STAGES[k]}</option>`).join('')}</select></div>
    <div><label>Communication status</label><select id="f_comm">${id ? communicationSelectOptions(clientCommunicationStatus(c)) : communicationSelectOptions('', { includeBlank: 'Select status' })}</select></div>
    <div><label>Email shared</label><select id="f_emailShared"><option value="false" ${c.emailShared ? '' : 'selected'}>No</option><option value="true" ${c.emailShared ? 'selected' : ''}>Yes</option></select></div>
    <div><label>Credentials shared</label><select id="f_credentialsShared"><option value="false" ${c.credentialsShared ? '' : 'selected'}>No</option><option value="true" ${c.credentialsShared ? 'selected' : ''}>Yes</option></select></div>
    <div class="full"><label>Next follow-up (reminder)</label><input type="datetime-local" id="f_follow" value="${toLocalInput(c.followUp)}"></div>
    <div class="full"><label>Remarks</label><textarea id="f_notes">${esc(c.notes)}</textarea></div>
    <div><label>Total Turns</label><input id="f_totalTurns" type="number" min="0" max="100000" step="1" value="${Number.isInteger(Number(c.totalTurns)) ? Number(c.totalTurns) : 0}"></div>
    <div class="full"><label>Additional Details</label><textarea id="f_details" maxlength="6000" placeholder="Add extra information, conversation details, or custom notes">${esc(c.details || '')}</textarea></div>
    <div class="full"><label style="display:flex;gap:8px;align-items:center"><input id="f_optedOut" type="checkbox" style="width:auto" ${c.optedOut ? 'checked' : ''}> Do not email this lead (opted out)</label></div>
  </div>
  <div class="actions">
    ${id && clientSendableEmailAddresses(c).length && !c.optedOut ? `<button type="button" class="btn" onclick="openSendMailModal('${id}')">&#9993; Send email</button>` : ''}
    ${id && c.phone && settings.whatsapp?.accessToken && c.communicationStatus !== 'not_interested' ? `<button type="button" class="btn" onclick="sendWhatsApp('${id}')">WhatsApp Business</button>` : ''}
    ${id ? `<button class="btn danger" onclick="delClient('${id}')">Delete client</button>` : ''}
    <button class="btn" onclick="closeModal()">Close</button>
    <button class="btn primary" onclick="saveClient('${id || ''}')">Save</button>
  </div>
  ${id ? clientAiPanel(id) + await clientExtras(id) : ''}
  ${id ? `<div class="timeline"><b>Complete client activity history</b>
    <div class="note" style="margin:8px 0">${c.followUp ? `Next scheduled reminder: ${esc(new Date(c.followUp).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }))}` : 'No reminder is currently scheduled.'}</div>
    <div class="note" style="margin:8px 0"><b>Latest email:</b> ${latestEmail ? `${esc(latestEmail.emailAddress || c.email || 'Address not recorded')} · ${latestReminder ? `Reminder #${latestReminder}` : 'Initial email'}${latestEmail.emailSubject ? ` · ${esc(latestEmail.emailSubject)}` : ''}${latestEmail.deliveryStatus ? ` · ${esc(latestEmail.deliveryStatus)}` : ''}<br><b>Next reminder:</b> ${latestReminder >= 4 ? 'Numbered reminders #1–#4 complete' : latestReminder ? `#${latestReminder + 1}` : '#1 (after the initial email)'}${c.followUp ? ` · due ${esc(new Date(c.followUp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}` : ' · no due date set'}<div style="margin-top:8px"><b>Message shared:</b><div style="margin-top:4px;white-space:pre-wrap">${latestEmail.emailBody ? esc(latestEmail.emailBody) : 'Message content was not saved for this older email.'}</div></div>` : 'No email has been sent or logged yet. The next email will be the initial email.'}</div>
    <div style="color:var(--muted);font-size:12px;margin:6px 0 10px">Sent emails and follow-ups, replies, notes, calls, and client record changes appear below, newest first.</div>
    <div style="margin:10px 0"><b>Log activity / client reply</b></div>
    <div style="display:flex;gap:8px;margin:10px 0"><input id="a_note" style="flex:1" placeholder="Type note or paste the client's message...">
    <button class="btn small" onclick="addAct('${id}','note')">Add note</button>
    <button class="btn small primary" onclick="addAct('${id}','reply')">Client replied</button></div>
    ${acts.map(a => formatClientActivity(a)).join('') || '<div class="empty">No activity yet.</div>'}</div>` : ''}`;
  $('#modal').classList.remove('hidden');
}
function closeModal() {
  $('#modal').classList.add('hidden');
  delete $('#modalBox').dataset.clientId;
}
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

async function saveClient(id) {
  const existingWarning = $('#f_saveError');
  if (existingWarning) existingWarning.hidden = true;
  const saveButton = [...$('#modalBox').querySelectorAll('button')].find(button => button.textContent.trim() === 'Save');
  if (saveButton?.disabled) return;
  if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Saving…'; }
  const body = {
    name: $('#f_name').value.trim(), company: $('#f_company').value, phone: $('#f_phone').value, email: $('#f_email').value,
    alternateEmails: $('#f_alternateEmails').value.split(/[\s,;]+/).filter(Boolean),
    location: $('#f_location') ? $('#f_location').value : '', website: $('#f_website') ? $('#f_website').value : '', source: $('#f_source') ? $('#f_source').value : '',
    dateAdded: $('#f_dateAdded').value,
    stage: $('#f_stage').value, notes: $('#f_notes').value, details: $('#f_details').value,
    totalTurns: $('#f_totalTurns').value === '' ? 0 : Number($('#f_totalTurns').value),
    optedOut: $('#f_optedOut').checked,
    emailShared: $('#f_emailShared').value === 'true', credentialsShared: $('#f_credentialsShared').value === 'true',
    followUp: $('#f_follow').value ? new Date($('#f_follow').value).toISOString() : '',
    ...($('#f_comm').value ? { communicationStatus: $('#f_comm').value } : {})
  };
  if (!body.name) {
    if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save'; }
    return toast('Name is required');
  }
  if (!body.dateAdded) {
    if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save'; }
    return toast('Date added is required');
  }
  // Moving to a closed stage clears reminders on the server; otherwise keep the picked date
  let savedClient;
  try { savedClient = id ? await api('/clients/' + id, 'PUT', body) : await api('/clients', 'POST', body); }
  catch (error) {
    if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save'; }
    if (error.status === 409) {
      const latest = error.data?.latest;
      if (latest) {
        const index = clients.findIndex(client => client.id === id);
        if (index >= 0) clients[index] = latest;
        editingClientUpdatedAt = latest.updatedAt || latest.createdAt || '';
      }
      const warning = $('#f_saveError');
      if (warning) {
        warning.textContent = 'This client changed after the form opened. Your unsaved fields are still here. Review the latest value if needed, then click Save again.';
        warning.hidden = false;
      }
      toast('Client changed. Your edits are retained; save again to continue.');
      return;
    }
    toast(error.message || 'Could not save this client');
    return;
  }
  if (savedClient.error) return toast(savedClient.error);
  const savedIndex = clients.findIndex(client => client.id === savedClient.id);
  if (savedIndex >= 0) clients[savedIndex] = savedClient;
  else clients.unshift(savedClient);
  editingClientUpdatedAt = savedClient.updatedAt || savedClient.createdAt || '';
  closeModal();
  if (!id) { $('#search').value = ''; page = 'clients'; location.hash = 'clients'; }
  renderNav(); render();
  toast('Saved');
}
async function delClient(id) {
  if (!confirm('Delete this client permanently?')) return;
  await api('/clients/' + id, 'DELETE');
  closeModal();
  clients = clients.filter(client => client.id !== id);
  renderNav(); render();
}
async function addAct(id, type) {
  const note = $('#a_note').value.trim(); if (!note) return;
  const result = await api(`/clients/${id}/activity`, 'POST', { type, note });
  if (result.error) return toast(result.error);
  openClient(id); renderNav();
}
async function sendWhatsApp(id) {
  const c = clients.find(x => x.id === id); if (!c) return;
  const message = prompt(`WhatsApp message to ${c.name}:`, `Hi ${c.name}, following up from Right Head.`);
  if (!message?.trim()) return;
  if (!confirm(`Send this WhatsApp message to ${c.phone}?`)) return;
  try {
    const result = await api('/whatsapp/send', 'POST', { clientId: id, message });
    toast(result.status === 'accepted' ? 'WhatsApp message accepted by Meta' : 'WhatsApp message sent');
    openClient(id); renderNav();
  } catch (e) { toast(e.message); }
}

// ---------- mass mail ----------
let mailTpls = [];
let singleMailThread = null;
let selectedMailAddresses = new Set();
let mailSelectionQuery = '';
let mailSelectionStage = '';
let mailChoiceLimit = 100;
let stageMailDrafts = {};
let numberedFollowUpDrafts = {};
let numberedFollowUpPreviewRequest = 0;
const clientEmailAddresses = c => {
  const seen = new Set();
  return [c.email, ...(Array.isArray(c.alternateEmails) ? c.alternateEmails : [])]
    .filter(email => typeof email === 'string' && email.trim())
    .map(email => email.trim())
    .filter(email => {
      const normalized = email.toLowerCase();
      if (seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    });
};
const sameEmail = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const clientSendableEmailAddresses = c => clientEmailAddresses(c).filter(email => !sameEmail(email, c.invalidEmailAddress));
const mailAddressKey = (id, email) => `${id}\n${email.toLowerCase()}`;
const canMailClient = c => clientSendableEmailAddresses(c).length && c.stage !== 'rejected' && !c.optedOut && c.communicationStatus !== 'opted_out' && !awaitingFinalReminderOutcome(c);

async function reconcileGmailBounces() {
  try {
    const result = await api('/mail/reconcile-bounces', 'POST', {});
    if (!result.configured) {
      toast('Gmail bounce checking is not configured. Add Gmail OAuth credentials in Render settings.');
      return;
    }
    if (result.error) {
      toast(`Bounce check failed: ${result.error}`);
      return;
    }
    await refresh();
    await renderMail();
    toast(result.markedInvalid
      ? `Bounce check complete: ${result.markedInvalid} address(es) marked invalid and skipped.`
      : `Bounce check complete: ${result.scanned} bounce message(s) checked; no new invalid address(es) found.`);
  } catch (error) {
    toast(error.message);
  }
}

async function renderMail() {
  const [camps, templates, nextSettings] = await Promise.all([
    api('/campaigns'),
    api('/templates'),
    api('/settings')
  ]);
  mailTpls = templates;
  settings = nextSettings;
  let mailStatus = { configured: Boolean(settings.smtp?.host && settings.smtp?.user && settings.smtp?.pass), from: settings.smtp?.from || settings.smtp?.user || '', method: 'SMTP' };
  try { mailStatus = await api('/mail/status'); } catch { /* allow this page to render before the server restart */ }
  $('#view').innerHTML = `
  <div class="note">${mailStatus.configured
    ? `Connected sender: <b>${esc(mailStatus.from || 'Configured sender')}</b> via ${esc(mailStatus.method || 'email provider')}. Mass Mailing and selected-client email use this same connection. <button class="btn small" onclick="go('settings')">Email settings</button> <button class="btn small" onclick="reconcileGmailBounces()">Check Gmail bounced addresses</button>`
    : `Email sending is not configured. Connect a provider in Settings before sending. <button class="btn small" onclick="go('settings')">Set up email</button>`}</div>
  <div class="grid cols">
    <div class="panel"><h3>New campaign</h3>
      <div class="note"><b>Email workflow:</b> Choose an audience below. For a group, select individual client email addresses; the CRM sends a separate email to each address (not a shared CC). Use a regular campaign for one shared message, due reminders for different messages by client stage, numbered reminders for different messages by each recipient’s next follow-up number, or a sequence for five custom emails sent 48 hours apart. Numbered reminders show a preview of who is due and who will be skipped.</div>
      <label>Audience</label>
      <select id="m_aud" onchange="changeMailAudience()"><option value="all">All eligible clients (excluding Red Zone)</option>
        <option value="due_followups">Due follow-up reminders (today or overdue)</option>
        <option value="selected">Choose individual clients</option>
        ${Object.keys(STAGES).filter(k => k !== 'rejected').map(k => `<option value="${k}">${STAGES[k]}</option>`).join('')}
        <option value="rejected">Red Zone (Said No)</option></select>
      <div id="m_cnt" class="empty"></div>
      <div id="m_redzone_note" class="note" style="display:none">Red Zone clients are included only when explicitly selected. Opted-out and not-interested clients remain excluded. Sequences and follow-up reminders are not available for this audience.</div>
      <div id="m_selection" style="display:none">
        <div id="m_selection_context" class="note">Choose the saved email addresses to receive this campaign.</div>
        <label style="margin-top:8px;display:block">Filter by stage</label>
        <select id="m_client_stage" onchange="mailSelectionStage=this.value;mailChoiceLimit=100;renderMailSelection()"><option value="">All stages</option>${Object.keys(STAGES).filter(k => k !== 'rejected').map(k => `<option value="${k}" ${mailSelectionStage === k ? 'selected' : ''}>${STAGES[k]}</option>`).join('')}</select>
        <label style="margin-top:8px;display:block">Find clients</label>
        <input id="m_client_search" type="search" placeholder="Search name, company, or email" value="${esc(mailSelectionQuery)}" oninput="mailSelectionQuery=this.value;mailChoiceLimit=100;renderMailSelection()">
        <div class="actions">
          <label>Bulk select<input id="m_bulk_select_count" type="number" min="1" max="1000" value="50" style="width:72px;margin-left:6px"></label>
          <button class="btn small" onclick="selectMatchingMailClients()">Select first N primary emails</button>
          <button class="btn small" onclick="selectVisibleMailClients()">Select visible</button>
          <button class="btn small" onclick="clearMailClientSelection()">Clear selection</button>
        </div>
        <div id="m_client_summary" class="empty"></div>
        <div id="m_client_choices" class="mail-client-picker"></div>
        <div class="note">Red Zone and opted-out clients are excluded. A Not interested call or communication status does not block email; only the explicit email opt-out does.</div>
      </div>
      <label id="m_numbered_followup_option" class="mail-thread-option" style="margin-top:12px"><input id="m_numbered_followups" type="checkbox" onchange="toggleNumberedFollowups()"> Send as a due reminder (#1–#4) to eligible recipients in this audience</label>
      <div id="m_numbered_followup_editor" class="full" style="display:none"></div>
      <div id="m_standard_composer">
        <label>Start from a template</label>
        <select id="m_tpl" onchange="loadTemplate(this.value)"><option value="">- none -</option>${mailTpls.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>
        <label style="margin-top:8px;display:block">Subject</label><input id="m_sub" placeholder="e.g. Hello {{name}}, a quick update from us">
        <label style="margin-top:8px;display:block">Message (use {{name}}, {{company}})</label>
        <textarea id="m_body" style="min-height:180px" placeholder="Hi {{name}},&#10;&#10;..."></textarea>
        ${aiWriterBox('m_sub', 'm_body')}
      </div>
      <div id="m_stage_composers" class="full" style="display:none"></div>
      <label class="mail-thread-option"><input id="m_replyToLast" type="checkbox"> Continue each recipient’s last email thread</label>
      <div class="empty">This controls threading, not message content. Each automated sequence step can have its own subject and message; when continuing a thread, follow-up subjects stay with that conversation.</div>
      <div id="m_sequence_controls">
        <label style="display:flex;gap:8px;align-items:center;margin-top:12px"><input id="m_sequence" type="checkbox" style="width:auto" onchange="toggleSequenceEditor()"> Create a sequence with a different email for each follow-up (5 emails total)</label>
        <div class="empty">Edit each email separately below or choose a saved template for each step. The first sends when you select Start; the next four send every 48 hours. Clients who don’t reply or onboard are moved to Red Zone 2 days after the final follow-up.</div>
        <div id="sequenceEditor" class="full"></div>
      </div>
      <div class="actions"><button id="m_save_template" class="btn" onclick="saveAsTemplate()">Save as template</button><button id="mailSendBtn" class="btn primary" ${mailStatus.configured ? '' : 'disabled'} onclick="sendMail()">Send campaign</button></div>
    </div>
    <div class="panel"><h3>Campaign history</h3>
      ${camps.map(m => `<div class="item"><b>${esc(m.subject)}</b><small>${fmt(m.at)} · audience: ${esc(m.audience)} · ${m.type === 'sequence' ? `${m.sent || 0} email(s), ${m.total} leads · ${m.recipients?.filter(r => r.status === 'awaiting_outcome').length || 0} awaiting final response · ` : `${m.sent}/${m.total} sent · `}${m.simulated ? 'simulation mode · ' : ''}Status: ${esc(m.status)}${m.nextRunAt ? ` · next run ${fmt(m.nextRunAt)}` : ''}${m.failed ? ` · ${m.failed} failed` : ''}${m.errors?.filter(error => String(error).includes('Address problem:')).length ? ` · <b style="color:#dc2626">${m.errors.filter(error => String(error).includes('Address problem:')).length} address problem(s)</b>` : ''}${m.skipped ? ` · ${m.skipped} skipped` : ''}${m.recipients?.filter(r => r.status === 'review').length ? ` · ${m.recipients.filter(r => r.status === 'review').length} uncertain delivery(ies)` : ''}</small>
        ${m.type === 'sequence'
          ? `<div class="actions"><button class="btn small" onclick="sequenceAction('${m.id}','${m.status === 'active' ? 'pause' : m.status === 'paused' ? (m.startedAt ? 'resume' : 'start') : ''}')" ${['active','paused'].includes(m.status) ? '' : 'disabled'}>${m.status === 'active' ? 'Pause' : m.status === 'paused' ? (m.startedAt ? 'Resume' : 'Start') : 'Start'}</button><button class="btn small" onclick="rescheduleSequence('${m.id}')" ${['active','paused','interrupted'].includes(m.status) ? '' : 'disabled'}>Schedule</button><button class="btn small" onclick="editSequence('${m.id}')" ${['paused','stopped'].includes(m.status) ? '' : 'disabled'}>Edit</button><button class="btn small danger" onclick="sequenceAction('${m.id}','stop')" ${['active','paused'].includes(m.status) ? '' : 'disabled'}>Stop</button></div>`
          : ['sending','interrupted','failed','stopped','resumed','paused'].includes(m.status) && m.sent < m.total ? `<div class="actions"><button class="btn small primary" onclick="resumeMassCampaign('${m.id}')">Resume unsent emails</button></div>` : ''}
        ${m.errors && m.errors.length ? `<details><summary>${m.errors.filter(error => String(error).includes('Address problem:')).length ? `${m.errors.filter(error => String(error).includes('Address problem:')).length} address problem(s) · ` : ''}${m.errors.length} send error(s)</summary>${m.errors.map(e => `<div class="empty"${String(e).includes('Address problem:') ? ' style="border-left:3px solid #dc2626;padding-left:10px;color:#b91c1c"' : ''}>${esc(e)}</div>`).join('')}</details>` : ''}</div>`).join('') || '<div class="empty">No campaigns yet.</div>'}
    </div>
  </div>`;
  changeMailAudience();
}
function mailSelectionMatches() {
  const query = mailSelectionQuery.trim().toLowerCase();
  const dueAudience = $('#m_aud')?.value === 'due_followups';
  return clients.filter(canMailClient).filter(c => (!dueAudience || ['today', 'overdue'].includes(followUpBucket(c))))
    .filter(c => (!mailSelectionStage || (c.stage || 'new') === mailSelectionStage) &&
    (!query || [c.name, c.company, ...clientEmailAddresses(c)].some(value => String(value || '').toLowerCase().includes(query)))
  );
}
function renderMailSelection() {
  const choices = $('#m_client_choices');
  if (!choices) return;
  const matches = mailSelectionMatches();
  const visible = matches.slice(0, mailChoiceLimit);
  const selectedCount = getSelectedMailRecipients().length;
  $('#m_client_summary').textContent = `${selectedCount} address(es) selected · showing ${visible.length} of ${matches.length} eligible clients`;
  choices.innerHTML = visible.map(c => {
    const addresses = clientSendableEmailAddresses(c);
    return `<div class="mail-client-option">
      <b>${esc(c.name || c.company || addresses[0])}</b><small>${esc(c.company || '')}${c.company ? ' · ' : ''}${esc(STAGES[c.stage] || c.stage || 'New')}</small>
      <div class="mail-client-addresses">${addresses.map((email, index) => `<label class="mail-address-option">
        <input type="checkbox" value="${esc(email)}" ${selectedMailAddresses.has(mailAddressKey(c.id, email)) ? 'checked' : ''} onchange="toggleMailAddress('${esc(c.id)}',this.value,this.checked)">
        <span>${esc(email)}${index === 0 ? ' · primary' : ''}</span>
      </label>`).join('')}</div>
    </div>`;
  }).join('') || '<div class="empty">No eligible clients match this search.</div>';
  if (matches.length > visible.length) {
    choices.insertAdjacentHTML('beforeend', `<button class="btn small" style="margin:8px" onclick="showMoreMailClients()">Show more clients</button>`);
  }
}
function changeMailAudience() {
  const audience = $('#m_aud').value;
  const redZone = audience === 'rejected';
  if (redZone && $('#m_sequence')?.checked) {
    $('#m_sequence').checked = false;
    $('#sequenceEditor').innerHTML = '';
  }
  const redZoneNote = $('#m_redzone_note');
  if (redZoneNote) redZoneNote.style.display = redZone ? '' : 'none';
  const selection = $('#m_selection');
  if (selection) selection.style.display = ['selected', 'due_followups'].includes(audience) ? '' : 'none';
  const selectionContext = $('#m_selection_context');
  if (selectionContext) selectionContext.textContent = audience === 'due_followups'
    ? 'Select the email addresses to send to from clients whose follow-up is due today or overdue. Only selected recipients will be sent this reminder.'
    : 'Choose the saved email addresses to receive this campaign.';
  const numberedOption = $('#m_numbered_followup_option');
  const numberedSupported = ['selected', 'due_followups'].includes(audience);
  if (numberedOption) numberedOption.style.display = numberedSupported ? '' : 'none';
  if (!numberedSupported && $('#m_numbered_followups')?.checked) $('#m_numbered_followups').checked = false;
  const numberedEditor = $('#m_numbered_followup_editor');
  if (numberedEditor && !$('#m_numbered_followups')?.checked) numberedEditor.style.display = 'none';
  if ($('#m_numbered_followups')?.checked) renderNumberedFollowupEditors();
  updateMailComposerVisibility();
  if (['selected', 'due_followups'].includes(audience)) renderMailSelection();
  audCount();
}
function updateMailComposerVisibility() {
  const audience = $('#m_aud')?.value;
  const dueFollowups = audience === 'due_followups';
  const redZone = audience === 'rejected';
  const sequence = $('#m_sequence')?.checked;
  const numberedFollowups = $('#m_numbered_followups')?.checked;
  $('#m_standard_composer').style.display = dueFollowups || sequence || numberedFollowups ? 'none' : '';
  $('#m_stage_composers').style.display = dueFollowups && !sequence && !numberedFollowups ? '' : 'none';
  $('#m_save_template').style.display = dueFollowups || sequence || numberedFollowups ? 'none' : '';
  $('#m_sequence_controls').style.display = numberedFollowups || redZone ? 'none' : '';
  const editor = $('#m_numbered_followup_editor');
  if (editor) editor.style.display = numberedFollowups ? '' : 'none';
}
function toggleNumberedFollowups() {
  const enabled = $('#m_numbered_followups')?.checked;
  if (enabled && !['selected', 'due_followups'].includes($('#m_aud')?.value)) {
    $('#m_numbered_followups').checked = false;
    updateMailComposerVisibility();
    return toast('Numbered reminders are available for selected clients or due follow-ups.');
  }
  if (enabled && $('#m_sequence')?.checked) {
    $('#m_sequence').checked = false;
    $('#sequenceEditor').innerHTML = '';
  }
  if (enabled) $('#m_replyToLast').checked = true;
  updateMailComposerVisibility();
  if (enabled) renderNumberedFollowupEditors();
}
function renderNumberedFollowupEditors() {
  const box = $('#m_numbered_followup_editor');
  if (!box) return;
  const audience = $('#m_aud')?.value || 'all';
  const audienceLabel = audience === 'selected' ? 'selected clients' : audience === 'due_followups' ? 'clients with follow-ups due' : audience === 'all' ? 'all eligible clients' : `${STAGES[audience] || audience} clients`;
  box.innerHTML = `<div class="note">The CRM checks ${audienceLabel} for an unreplied status and a follow-up date due today or earlier. It continues a saved email thread when available. If no email thread is saved, it sends the configured Reminder #1 as a new email. Recipients without a due date, with a reply, or beyond Reminder #4 are skipped.</div><div id="m_followup_preview" class="empty">Checking follow-up recipients…</div>${[1, 2, 3, 4].map(number => {
    const body = numberedFollowUpDrafts[number] || '';
    return `<section class="panel" style="margin-top:12px">
      <h3>Reminder #${number}</h3>
      <label>Start from a saved template</label><select onchange="loadNumberedFollowupTemplate(${number},this.value)"><option value="">Write a different message</option>${mailTpls.map(template => `<option value="${esc(template.id)}">${esc(template.name)}</option>`).join('')}</select>
      <label style="margin-top:8px;display:block">Message (use {{name}}, {{company}})</label>
      <textarea id="m_followup_body_${number}" style="min-height:120px" placeholder="Write reminder #${number}..." oninput="numberedFollowUpDrafts[${number}]=this.value">${esc(body)}</textarea>
    </section>`;
  }).join('')}`;
  refreshNumberedFollowupPreview();
}
async function refreshNumberedFollowupPreview() {
  const box = $('#m_followup_preview');
  if (!box || !$('#m_numbered_followups')?.checked) return;
  const requestId = ++numberedFollowUpPreviewRequest;
  const audience = $('#m_aud')?.value || 'all';
  const selectedAudience = ['selected', 'due_followups'].includes(audience);
  const recipients = selectedAudience ? getSelectedMailRecipients() : null;
  if (selectedAudience && !recipients.length) {
    box.textContent = 'Select client email addresses to preview their next due reminder.';
    return;
  }
  box.textContent = 'Checking this audience for due reminders…';
  try {
    const result = await api('/mail/follow-up-preview', 'POST', { audience, ...(recipients ? { recipients } : {}) });
    if (requestId !== numberedFollowUpPreviewRequest || !$('#m_numbered_followups')?.checked || audience !== $('#m_aud')?.value) return;
    const rows = result.recipients || [];
    const due = rows.filter(item => item.eligible);
    const byNumber = [1, 2, 3, 4].map(number =>
      `${number}: ${due.filter(item => item.nextFollowUpNumber === number).length}`
    ).join(' · ');
    const skipped = rows.filter(item => !item.eligible);
    box.innerHTML = `<b>${due.length} due and unreplied</b> · ${esc(byNumber)}${result.ignored ? ` · ${result.ignored} unavailable or ineligible` : ''}${skipped.length ? `<details style="margin-top:6px"><summary>${skipped.length} ${selectedAudience ? 'selected address(es)' : 'audience recipient(s)'} will be skipped</summary>${skipped.map(item => `<div>${esc(item.clientName)} (${esc(item.email)}): ${esc(item.reason)}</div>`).join('')}</details>` : ''}<div>Only reminder numbers with a message above will be sent.</div>`;
  } catch (error) {
    if (requestId === numberedFollowUpPreviewRequest) box.textContent = `Could not check follow-ups: ${error.message}`;
  }
}
function loadNumberedFollowupTemplate(number, templateId) {
  const template = mailTpls.find(item => item.id === templateId);
  if (!template) return;
  const bodyInput = $(`#m_followup_body_${number}`);
  bodyInput.value = template.body;
  numberedFollowUpDrafts[number] = template.body;
}
async function resumeMassCampaign(id) {
  if (!confirm('Resume this campaign and send only the unsent or failed addresses? Already sent addresses will be skipped.')) return;
  try {
    const result = await api(`/campaigns/${encodeURIComponent(id)}/resume-mass`, 'POST', {});
    toast(`Campaign resumed: ${result.sent || 0} sent, ${result.failed || 0} failed, ${result.skipped || 0} skipped`);
    await refresh();
    await renderMail();
  } catch (error) {
    toast(error.message);
  }
}
function renderStageMailEditors(byStage) {
  const box = $('#m_stage_composers');
  if (!box) return;
  const stages = Object.keys(STAGES).filter(stage => !['onboarded', 'rejected'].includes(stage) && byStage[stage] > 0);
  if (!stages.length) {
    box.innerHTML = '<div class="empty">No clients with an eligible email address have a follow-up reminder due today or overdue.</div>';
    return;
  }
  box.innerHTML = `<div class="note">Write a separate reminder for each stage with clients due. Each client will receive the message for their stage when the campaign is sent.</div>${stages.map(stage => {
    const draft = stageMailDrafts[stage] || {
      subject: `Following up, {{name}}`,
      body: `Hi {{name}},\n\nI wanted to follow up on our previous conversation. Please let me know if you are available to connect.\n\nRegards,\nRight Head`
    };
    stageMailDrafts[stage] = draft;
    return `<section class="panel" style="margin-top:12px">
      <h3>${esc(STAGES[stage])} · ${byStage[stage]} client(s)</h3>
      <label>Subject</label><input id="m_stage_sub_${stage}" value="${esc(draft.subject || '')}" placeholder="Subject for ${esc(STAGES[stage])}" oninput="updateStageMailDraft('${stage}')">
      <label style="margin-top:8px;display:block">Message (use {{name}}, {{company}})</label>
      <textarea id="m_stage_body_${stage}" style="min-height:140px" placeholder="Write the reminder for ${esc(STAGES[stage])} clients..." oninput="updateStageMailDraft('${stage}')">${esc(draft.body || '')}</textarea>
    </section>`;
  }).join('')}`;
}
function updateStageMailDraft(stage) {
  stageMailDrafts[stage] = {
    subject: $(`#m_stage_sub_${stage}`).value,
    body: $(`#m_stage_body_${stage}`).value
  };
}
function toggleMailAddress(id, email, checked) {
  const key = mailAddressKey(id, email);
  if (checked) selectedMailAddresses.add(key);
  else selectedMailAddresses.delete(key);
  renderMailSelection();
  audCount();
  if ($('#m_numbered_followups')?.checked) refreshNumberedFollowupPreview();
}
function selectMatchingMailClients() {
  const requested = Number($('#m_bulk_select_count')?.value);
  if (!Number.isInteger(requested) || requested < 1) return toast('Enter a number of clients to select');
  mailSelectionMatches().slice(0, requested).forEach(c => {
    const primary = clientSendableEmailAddresses(c)[0];
    if (primary) selectedMailAddresses.add(mailAddressKey(c.id, primary));
  });
  renderMailSelection();
  audCount();
  if ($('#m_numbered_followups')?.checked) refreshNumberedFollowupPreview();
}
function selectVisibleMailClients() {
  mailSelectionMatches().slice(0, mailChoiceLimit).forEach(c => {
    const primary = clientSendableEmailAddresses(c)[0];
    if (primary) selectedMailAddresses.add(mailAddressKey(c.id, primary));
  });
  renderMailSelection();
  audCount();
  if ($('#m_numbered_followups')?.checked) refreshNumberedFollowupPreview();
}
function clearMailClientSelection() {
  selectedMailAddresses.clear();
  renderMailSelection();
  audCount();
  if ($('#m_numbered_followups')?.checked) refreshNumberedFollowupPreview();
}
function getSelectedMailRecipients() {
  const selected = [], seenEmails = new Set();
  const dueAudience = $('#m_aud')?.value === 'due_followups';
  clients.filter(canMailClient).filter(c => !dueAudience || ['today', 'overdue'].includes(followUpBucket(c))).forEach(c => {
    clientSendableEmailAddresses(c).forEach(email => {
      if (!selectedMailAddresses.has(mailAddressKey(c.id, email)) || seenEmails.has(email.toLowerCase())) return;
      seenEmails.add(email.toLowerCase());
      selected.push({ clientId: c.id, email });
    });
  });
  return selected;
}
function showMoreMailClients() {
  mailChoiceLimit += 100;
  renderMailSelection();
}
function loadTemplate(id) {
  const t = mailTpls.find(x => x.id === id); if (!t) return;
  if (($('#m_sub').value || $('#m_body').value) && !confirm('Replace the current subject and message with this template?')) return;
  $('#m_sub').value = t.subject; $('#m_body').value = t.body;
}
async function saveAsTemplate() {
  const subject = $('#m_sub').value.trim(), body = $('#m_body').value.trim();
  if (!subject && !body) return toast('Write a subject or message first');
  const name = prompt('Template name:', subject.slice(0, 50)); if (!name) return;
  const r = await api('/templates', 'POST', { name, subject, body });
  if (r.error) return toast(r.error);
  toast('Saved as template'); renderMail();
}
function toggleSequenceEditor() {
  const box = $('#sequenceEditor');
  if (!$('#m_sequence')?.checked) {
    box.innerHTML = '';
    updateMailComposerVisibility();
    return;
  }
  if ($('#m_numbered_followups')?.checked) {
    $('#m_numbered_followups').checked = false;
    $('#m_numbered_followup_editor').style.display = 'none';
  }
  updateMailComposerVisibility();
  const subject = $('#m_sub').value.trim() || 'Following up, {{name}}';
  const body = $('#m_body').value.trim() || 'Hi {{name}},\n\nI wanted to introduce Right Head and learn whether our services may be relevant to your team.\n\nRegards,\nRight Head';
  const followUpBodies = [
    'Hi {{name}},\n\nI wanted to follow up on my earlier email. Would you be available to discuss this further?\n\nRegards,\nRight Head',
    'Hi {{name}},\n\nI wanted to check whether you had a chance to review my previous email. Please let me know if you have any questions.\n\nRegards,\nRight Head',
    'Hi {{name}},\n\nWould a brief conversation be useful? I would be happy to work around your schedule.\n\nRegards,\nRight Head',
    'Hi {{name}},\n\nI will close the loop for now. If this is relevant in the future, feel free to reply and I will be glad to reconnect.\n\nRegards,\nRight Head'
  ];
  box.innerHTML = [0, 2, 4, 6, 8].map((day, i) => `<details ${i === 0 ? 'open' : ''} style="margin:10px 0"><summary>${i === 0 ? 'Email 1 · Initial email · Send now' : `Email ${i + 1} · Follow-up ${i} · After ${day * 24} hours`}</summary>
    <label>Start from a saved template</label><select onchange="loadSequenceTemplate(${i},this.value)"><option value="">Write a different message</option>${mailTpls.map(template => `<option value="${esc(template.id)}">${esc(template.name)}</option>`).join('')}</select>
    <label style="margin-top:8px;display:block">Subject</label><input id="seq_sub_${i}" value="${esc(i ? `Re: ${subject}` : subject)}">
    <label style="margin-top:8px;display:block">Message (use {{name}}, {{company}})</label><textarea id="seq_body_${i}" style="min-height:120px">${esc(i ? followUpBodies[i - 1] : body)}</textarea></details>`).join('');
}
function loadSequenceTemplate(index, templateId) {
  const template = mailTpls.find(item => item.id === templateId);
  if (!template) return;
  $(`#seq_sub_${index}`).value = template.subject;
  $(`#seq_body_${index}`).value = template.body;
}
async function sequenceAction(id, action) {
  if (!action) return;
  if (action === 'stop' && !confirm('Stop this follow-up sequence for all remaining recipients?')) return;
  try {
    if (action === 'resume') {
      const campaign = (await api('/campaigns')).find(c => c.id === id);
      const review = campaign?.recipients?.filter(r => r.status === 'review').length || 0;
      if (review && !confirm(`${review} message delivery status is unknown after a restart. Resume will skip those messages to avoid sending duplicates. Continue?`)) return;
    }
    await api(`/campaigns/${id}/action`, 'POST', { action }); toast(`Sequence ${action}d`); await renderMail();
  }
  catch (e) { toast(e.message); }
}
async function editSequence(id) {
  const campaign = (await api('/campaigns')).find(c => c.id === id);
  if (!campaign) return;
  const steps = campaign.steps.map(s => ({ ...s }));
  for (let i = 0; i < steps.length; i++) {
    const schedule = steps[i].day === 0 ? 'Send now' : `After ${steps[i].day * 24} hours`;
    const subject = prompt(`${schedule} subject`, steps[i].subject); if (subject === null) return;
    const body = prompt(`${schedule} message`, steps[i].body); if (body === null) return;
    steps[i] = { subject, body };
  }
  try { await api(`/campaigns/${id}/action`, 'POST', { action: 'edit', steps }); toast('Sequence updated'); await renderMail(); }
  catch (e) { toast(e.message); }
}
async function rescheduleSequence(id) {
  const campaign = (await api('/campaigns')).find(c => c.id === id);
  if (!campaign) return;
  const current = campaign.nextRunAt ? toLocalInput(campaign.nextRunAt).replace('T', ' ') : '';
  const value = prompt(
    'Enter the next run date and time.\nFormat: YYYY-MM-DD HH:mm\nExample: 2026-12-26 15:30\n\nLater follow-ups remain 48 hours apart.',
    current
  );
  if (!value) return;
  const normalized = value.trim().replace(' ', 'T');
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return toast('Enter a valid date and time.');
  try {
    await api(`/campaigns/${encodeURIComponent(id)}/schedule`, 'POST', { nextRunAt: date.toISOString() });
    toast(`Next run changed to ${fmt(date.toISOString())}`);
    await renderMail();
  } catch (error) { toast(error.message); }
}
async function audCount() {
  const audience = $('#m_aud')?.value;
  if (!audience) return;
  if (audience === 'selected') {
    const count = getSelectedMailRecipients().length;
    $('#m_cnt').textContent = `${count} selected email address(es)`;
    return;
  }
  const r = await api('/mail/audience/' + audience);
  if ($('#m_aud')?.value !== audience) return;
  $('#m_cnt').textContent = audience === 'due_followups'
    ? `${getSelectedMailRecipients().length} selected of ${r.count} client(s) with an email and a follow-up reminder due today or overdue`
    : `${r.count} recipient(s) with an eligible email address`;
  if (audience === 'due_followups' && !$('#m_numbered_followups')?.checked) renderStageMailEditors(r.byStage || {});
}
async function sendMail() {
  const audience = $('#m_aud').value;
  const sequence = $('#m_sequence')?.checked || false;
  const numberedFollowups = ['selected', 'due_followups'].includes(audience) && $('#m_numbered_followups')?.checked;
  const stageFollowupCampaign = audience === 'due_followups' && !sequence && !numberedFollowups;
  const subject = stageFollowupCampaign ? '' : $('#m_sub').value.trim();
  const body = stageFollowupCampaign ? '' : $('#m_body').value.trim();
  if (!stageFollowupCampaign && !numberedFollowups && (!subject || !body)) return toast('Subject and message are required');
  const stageMessages = {};
  if (stageFollowupCampaign) {
    Object.keys(STAGES).filter(stage => !['onboarded', 'rejected'].includes(stage)).forEach(stage => {
      const subjectInput = $(`#m_stage_sub_${stage}`);
      const bodyInput = $(`#m_stage_body_${stage}`);
      if (subjectInput && bodyInput) {
        stageMessages[stage] = { subject: subjectInput.value.trim(), body: bodyInput.value.trim() };
        stageMailDrafts[stage] = stageMessages[stage];
      }
    });
    if (!Object.keys(stageMessages).length) return toast('There are no eligible clients with due follow-up reminders.');
    const missingStage = Object.entries(stageMessages).find(([, message]) => !message.subject || !message.body);
    if (missingStage) return toast(`Add a subject and message for the ${STAGES[missingStage[0]]} stage.`);
  }
  const recipients = ['selected', 'due_followups'].includes(audience)
    ? getSelectedMailRecipients()
    : undefined;
  if (['selected', 'due_followups'].includes(audience) && !recipients.length) return toast('Select at least one email address');
  const followUpMessages = numberedFollowups
    ? Object.fromEntries([1, 2, 3, 4]
      .map(number => [number, $(`#m_followup_body_${number}`)?.value.trim() || ''])
      .filter(([, message]) => message)
      .map(([number, message]) => [number, { body: message }]))
    : null;
  if (numberedFollowups && !Object.keys(followUpMessages).length) return toast('Write a message for at least one reminder number.');
  const sequenceSteps = sequence
    ? [0, 2, 4, 6, 8].map((day, i) => ({ day, subject: $(`#seq_sub_${i}`).value.trim(), body: $(`#seq_body_${i}`).value.trim() }))
    : null;
  const missingStep = sequenceSteps?.findIndex(step => !step.subject || !step.body) ?? -1;
  if (missingStep !== -1) return toast(`Add a subject and message for Email ${missingStep + 1}.`);
  const recipientLabel = audience === 'selected'
    ? `${recipients.length} selected email address(es)`
    : audience === 'due_followups' ? `${recipients.length} selected due follow-up email address(es)` : audience === 'all' ? 'all eligible clients' : `${STAGES[audience] || audience} clients`;
  const replyToLast = numberedFollowups || $('#m_replyToLast')?.checked || false;
  const sendDescription = numberedFollowups
    ? ' as numbered reminders (saved email threads continue; clients without a saved thread receive a new email)'
    : replyToLast ? ' in each recipient’s last email thread' : '';
  if (!confirm(numberedFollowups
    ? `Send the configured reminder message to eligible recipients in ${recipientLabel} whose next reminder number matches? Recipients without a configured message, whose reminder is not due, or who have replied will be skipped.`
    : sequence ? `Create this automated email sequence for ${recipientLabel}${sendDescription}? The first email sends when you press Start, then follow-ups send every 48 hours.` : `Send this campaign to ${recipientLabel}${sendDescription} now?`)) return;
  const button = $('#mailSendBtn');
  if (button) button.disabled = true;
  try {
  toast('Sending... please wait');
  const r = sequence
    ? await api('/sequences', 'POST', { audience, ...(recipients ? { recipients } : {}), replyToLast, steps: sequenceSteps })
    : await api('/mail/send', 'POST', {
      audience,
      ...(recipients ? { recipients } : {}),
      ...(numberedFollowups ? { followUpMessages } : {}),
      ...(stageFollowupCampaign ? { stageMessages } : { subject, body }),
      replyToLast
    });
  if (r.error) return toast(r.error);
  toast(sequence ? 'Sequence saved as paused. Press Start to send the first email now.' : `Done: ${r.sent}/${r.total} ${r.simulated ? 'simulated' : 'sent'}${r.failed ? ', ' + r.failed + ' failed' : ''}${r.skipped ? ', ' + r.skipped + ' skipped' : ''}`);
  await refresh(); render();
  } catch (e) {
    toast(e.message);
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------- bulk send mail to selected clients ----------

async function openBulkSendMailModal() {
  const ids = [...selectedClientIds];
  if (!ids.length) return toast('Select at least one client first');

  // Build recipient list from selected clients (primary email only)
  const recipients = [];
  let missingEmail = 0;
  for (const id of ids) {
    const c = clients.find(x => x.id === id);
    if (!c) continue;
    const addresses = clientSendableEmailAddresses(c);
    if (!addresses.length) { missingEmail++; continue; }
    recipients.push({ clientId: c.id, name: c.name, email: addresses[0], company: c.company });
  }
  if (!recipients.length) return toast('None of the selected clients have an email address');
  if (missingEmail) toast(`${missingEmail} selected client(s) have no email address and were skipped`);

  // Load templates if not loaded yet
  if (!mailTpls || !mailTpls.length) {
    try { mailTpls = await api('/templates'); } catch { mailTpls = []; }
  }
  let mailStatus = { configured: false, from: '', method: '' };
  try { mailStatus = await api('/mail/status'); } catch { /* the send endpoint still reports provider errors */ }

  const recipientRows = recipients.map(r =>
    `<label class="bulk-mail-recipient">
      <input type="checkbox" checked disabled>
      <span class="bulk-mail-recipient-name"><b>${esc(r.name)}</b>${r.company ? `<small>${esc(r.company)}</small>` : ''}</span>
      <span class="bulk-mail-recipient-email">${esc(r.email)}</span>
    </label>`
  ).join('');

  $('#modalBox').innerHTML = `
  <div class="bulk-mail-modal">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
    <h2 style="margin:0">&#9993; Send Mail to ${recipients.length} Selected Client(s)</h2>
    <button class="btn small" onclick="closeModal()" title="Close" style="border:0;background:transparent;font-size:22px;cursor:pointer;color:var(--muted);padding:0 6px;line-height:1">&times;</button>
  </div>
  <div style="background:var(--grey-bg,#f8fafc);border:1px solid var(--border,#e2e8f0);padding:10px 14px;border-radius:var(--radius,8px);margin-bottom:14px;font-size:13px;display:flex;gap:16px;flex-wrap:wrap">
    <div><b>Recipients:</b> ${recipients.length} email address(es) — each gets a separate email (no shared recipient list)</div>
  </div>
  <div class="note" style="margin-bottom:14px">${mailStatus.configured
    ? `Connected to ${esc(mailStatus.method || 'email')} · sending from <b>${esc(mailStatus.from || 'configured sender')}</b>. This uses the same mail connection as Mass Mailing.`
    : `Email sending is not configured yet. Connect the sender in Settings before sending. <button class="btn small" type="button" onclick="closeModal();go('settings')">Open email settings</button>`}</div>
  <div class="form" style="display:block">
    <div style="margin:8px 0"><b>Recipient email addresses:</b></div>
    <div class="bulk-mail-recipient-list">${recipientRows}</div>
    <div style="margin-bottom:12px">
      <label>Choose a Template (optional)</label>
      <select id="bsm_tpl" onchange="applyTemplateToBulkMail(this.value)" style="width:100%">
        <option value="">- none (start from scratch) -</option>
        ${(mailTpls || []).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}
      </select>
    </div>
    <div style="margin-bottom:12px">
      <label>Subject *</label>
      <input id="bsm_subject" style="width:100%" placeholder="e.g. Follow-up from Right Head regarding..." oninput="this.dataset.edited='true'">
    </div>
    <div style="margin-bottom:12px">
      <label>Message * (supports {{Client Name}}, {{Company Name}}, {{Contact Person}}, {{name}}, {{company}}, {{email}}, {{phone}})</label>
      <textarea id="bsm_body" style="width:100%;min-height:170px" placeholder="Hi {{Client Name}},&#10;&#10;..."></textarea>
      ${typeof aiWriterBox === 'function' ? aiWriterBox('bsm_subject', 'bsm_body') : ''}
    </div>
    <div style="margin-bottom:12px">
      <label>Attachments (optional)</label>
      <input id="bsm_files" type="file" multiple style="width:100%">
      <small id="bsm_files_note" style="color:var(--muted);font-size:11px">No file chosen.</small>
    </div>
  </div>
  <div id="bsm_progress" class="empty" style="display:none;margin-bottom:12px"></div>
  <div class="actions">
    <button class="btn" onclick="closeModal()">Cancel</button>
    <button id="bsm_sendBtn" class="btn primary" ${mailStatus.configured ? '' : 'disabled'} onclick="sendBulkMail(${JSON.stringify(recipients.map(r => ({ clientId: r.clientId, email: r.email })))})">Send Mail to ${recipients.length}</button>
  </div>
  </div>`;
  const fileInput = $('#bsm_files'), fileNote = $('#bsm_files_note');
  if (fileInput && fileNote) {
    fileInput.addEventListener('change', () => {
      const files = fileInput.files || [];
      fileNote.textContent = files.length ? `${files.length} file(s): ${[...files].map(f => f.name).join(', ')}` : 'No file chosen.';
    });
  }
  $('#modal').classList.remove('hidden');
}

function applyTemplateToBulkMail(tplId) {
  const t = (mailTpls || []).find(x => x.id === tplId);
  if (!t) return;
  const sub = $('#bsm_subject'), body = $('#bsm_body');
  if ((sub.value || body.value) && !confirm('Replace current subject and message with this template?')) return;
  sub.value = t.subject;
  body.value = t.body;
}

function filesToAttachments() {
  const input = $('#bsm_files');
  if (!input || !input.files || !input.files.length) return [];
  const files = [...input.files];
  return files.map(file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      const data = comma >= 0 ? result.slice(comma + 1) : result;
      resolve({ filename: file.name, contentType: file.type || 'application/octet-stream', data });
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  }));
}

async function sendBulkMail(recipientsArg) {
  const subject = $('#bsm_subject').value.trim();
  const body = $('#bsm_body').value.trim();
  if (!subject || !body) return toast('Subject and message are required');

  const btn = $('#bsm_sendBtn');
  const progress = $('#bsm_progress');
  const total = recipientsArg.length;
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
  if (progress) { progress.style.display = ''; progress.innerHTML = `Sending to ${total} client(s)...`; }

  try {
    const attachments = await filesToAttachments();
    const r = await api('/mail/send', 'POST', {
      audience: 'selected',
      recipients: recipientsArg,
      subject,
      body,
      replyToLast: false,
      ...(attachments.length ? { attachments } : {})
    });
    if (r.error) { if (progress) progress.style.display = 'none'; return toast('Failed: ' + r.error); }

    const results = r.results || [];
    const sentCount = results.filter(x => x.status === 'sent').length;
    const failedCount = results.filter(x => x.status === 'failed').length;
    const skippedCount = results.filter(x => x.status === 'skipped').length;
    const html = `<b>Done:</b> ${sentCount} sent · ${failedCount} failed · ${skippedCount} skipped${r.simulated ? ' (simulated mode)' : ''}
      ${failedCount ? `<div style="margin-top:8px"><b>${failedCount} failed:</b></div>
        <div style="max-height:220px;overflow:auto;font-size:12px">${results.filter(x => x.status === 'failed').map(x => `<div>${esc(x.email)}${x.reason ? ' — ' + esc(x.reason) : ''}</div>`).join('')}</div>` : ''}`;
    if (progress) progress.innerHTML = html;
    if (failedCount) {
      const retryBtn = document.createElement('button');
      retryBtn.className = 'btn small';
      retryBtn.textContent = 'Retry failed only';
      retryBtn.onclick = () => {
        const failed = results.filter(x => x.status === 'failed');
        progress.style.display = 'none';
        sendBulkMail(failed);
      };
      progress.appendChild(retryBtn);
    } else {
      toast(`Done: ${r.sent}/${r.total} ${r.simulated ? 'simulated' : 'sent'}${r.failed ? ', ' + r.failed + ' failed' : ''}${r.skipped ? ', ' + r.skipped + ' skipped' : ''}`);
      closeModal();
      await refresh(); render(); renderNav();
    }
  } catch (e) {
    if (progress) progress.style.display = 'none';
    toast(e.message || 'Unknown error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = `Send Mail to ${total}`; }
  }
}

// ---------- settings & import ----------
async function renderSettings() {
  const [nextSettings, aiStatus] = await Promise.all([api('/settings'), api('/ai/status')]);
  settings = nextSettings; const s = settings.smtp;
  const w = settings.whatsapp || {};
  const general = await aiSettingsPanel(aiStatus, settings);
  const smtpConfigured = Boolean(s.host && s.user && s.pass);
  $('#view').innerHTML = `<div class="settings-grid">
    <!-- Block 1: General & AI Settings -->
    ${general}

    <!-- Block 2: Email (SMTP) Outreach -->
    <div class="panel">
      <h3>
        <span>✉️ Email (SMTP) Outreach</span>
        <span class="badge ${smtpConfigured ? 'b-onboarded' : 'b-contacted'}">${smtpConfigured ? 'SMTP Active' : 'Setup needed'}</span>
      </h3>
      <div class="form">
        <div><label>SMTP Host</label><input id="s_host" value="${esc(s.host)}" placeholder="smtp.gmail.com"></div>
        <div><label>Port</label><input id="s_port" value="${esc(s.port)}"></div>
        <div><label>Username</label><input id="s_user" value="${esc(s.user)}"></div>
        <div><label>Password / App Password</label><input id="s_pass" type="password" value="${esc(s.pass)}"></div>
        <div class="full"><label>From Address (e.g. Right Head &lt;you@company.com&gt;)</label><input id="s_from" value="${esc(s.from)}"></div>
        <div class="full"><label>Connection Type</label><select id="s_secure"><option value="false" ${s.secure ? '' : 'selected'}>No (STARTTLS, port 587)</option><option value="true" ${s.secure ? 'selected' : ''}>Yes (port 465)</option></select></div>
      </div>
      <div style="background:var(--grey-bg);padding:10px 12px;border-radius:var(--radius-md);margin-top:12px;border:1px solid var(--line);font-size:12px;color:var(--muted);line-height:1.45">
        ${smtpConfigured ? 'Outgoing mail server is configured.' : 'Email will not be sent until you enter your provider SMTP details and successfully test the connection.'}
      </div>
      <div class="actions">
        <button class="btn primary" onclick="saveSettings()">Save Email Settings</button>
        <button class="btn" id="smtpTestBtn" onclick="testSmtp()">Save &amp; Test Connection</button>
      </div>
    </div>

    <div class="panel">
      <h3><span>WhatsApp Business Cloud API</span><span class="badge ${w.accessToken && w.phoneNumberId ? 'b-onboarded' : 'b-new'}">${w.accessToken && w.phoneNumberId ? 'Configured' : 'Setup needed'}</span></h3>
      <div class="form">
        <div class="full"><label>Permanent access token</label><input id="w_token" type="password" value="${esc(w.accessToken)}" placeholder="Paste Meta access token" autocomplete="new-password"></div>
        <div><label>Phone number ID</label><input id="w_phoneId" value="${esc(w.phoneNumberId || '')}"></div>
        <div><label>Graph API version</label><input id="w_version" value="${esc(w.apiVersion || '')}" placeholder="vXX.X"></div>
        <div><label>Webhook verify token</label><input id="w_verify" type="password" value="${esc(w.verifyToken)}" autocomplete="new-password"></div>
        <div><label>Meta app secret</label><input id="w_secret" type="password" value="${esc(w.appSecret)}" autocomplete="new-password"></div>
      </div>
      <div class="note">Secrets are encrypted in CRM storage. Webhook URL for delivery tracking: <code>${esc(location.origin)}/api/webhooks/whatsapp</code>. Configure the WhatsApp messages webhook in Meta. API accepted messages are marked delivered only when Meta confirms by webhook. Use approved templates as required by Meta.</div>
      <div class="actions"><button class="btn primary" onclick="saveSettings()">Save WhatsApp Settings</button><button class="btn" onclick="testWhatsApp(this)">Test Connection</button></div>
    </div>

    <!-- Block 3: Database Backup & Security -->
    <div class="panel">
      <h3>
        <span>🛡️ Database &amp; Security</span>
        <span class="badge b-onboarded">AES-256 Encrypted</span>
      </h3>
      <div style="display:flex;flex-direction:column;gap:10px;margin-top:4px;">
        <div style="display:flex;gap:12px;align-items:center;background:var(--grey-bg);padding:10px 14px;border-radius:var(--radius-md);border:1px solid var(--line);">
          <div style="font-size:22px;line-height:1">💾</div>
          <div style="flex:1;">
            <div style="font-weight:600;font-size:13px;color:var(--ink);">Encrypted CRM Database</div>
            <div style="font-size:11.5px;color:var(--muted);">Neon PostgreSQL in production; SQLite remains available for isolated compatibility tests.</div>
          </div>
        </div>
        <div style="display:flex;gap:12px;align-items:center;background:var(--grey-bg);padding:10px 14px;border-radius:var(--radius-md);border:1px solid var(--line);">
          <div style="font-size:22px;line-height:1">🔒</div>
          <div style="flex:1;">
            <div style="font-weight:600;font-size:13px;color:var(--ink);">Field-Level AES-256-GCM Encryption</div>
            <div style="font-size:11.5px;color:var(--muted);">Every client, activity, task, deal, and password is encrypted at rest.</div>
          </div>
        </div>
        <div style="font-size:12px;color:var(--muted);line-height:1.45;margin-top:2px;">
          Store backups as confidential; production exports include decrypted record values. Keep the encryption key separately in your company password manager.
        </div>
      </div>
      <div class="actions">
        <a class="btn primary" href="/api/backup" style="width:100%;justify-content:center;">Download CRM Backup</a>
      </div>
    </div>

    <!-- Block 4: Import Clients Studio -->
    <div class="panel">
      <h3>
        <span>📥 Import Clients Studio</span>
        <span class="badge b-replied">Google Sheets / CSV / Excel</span>
      </h3>
      <div style="margin-bottom:10px;">
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px;">Auto-matched columns:</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          <span class="badge b-new" style="font-size:10.5px;">S No.</span>
          <span class="badge b-new" style="font-size:10.5px;">Date Added</span>
          <span class="badge b-new" style="font-size:10.5px;">Name</span>
          <span class="badge b-new" style="font-size:10.5px;">Website</span>
          <span class="badge b-new" style="font-size:10.5px;">Link</span>
          <span class="badge b-new" style="font-size:10.5px;">Company Name</span>
          <span class="badge b-new" style="font-size:10.5px;">Location</span>
          <span class="badge b-new" style="font-size:10.5px;">Phone No</span>
          <span class="badge b-new" style="font-size:10.5px;">Email</span>
          <span class="badge b-new" style="font-size:10.5px;">Credentials Shared</span>
          <span class="badge b-new" style="font-size:10.5px;">Sales Stage</span>
          <span class="badge b-new" style="font-size:10.5px;">Communication</span>
          <span class="badge b-new" style="font-size:10.5px;">Call Outcome</span>
          <span class="badge b-new" style="font-size:10.5px;">Email Shared</span>
          <span class="badge b-new" style="font-size:10.5px;">Additional Details</span>
          <span class="badge b-new" style="font-size:10.5px;">Total Turns</span>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 10px;align-items:center;">
        <span style="font-size:12px;color:var(--muted);">Defaults for columns missing from the file or paste:</span>
        <label>Sales stage <select id="importDefaultStage">${Object.entries(STAGES).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
        <label>Communication status <select id="importDefaultCommunication">${communicationSelectOptions('not_contacted')}</select></label>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div style="background:var(--grey-bg);padding:10px 12px;border-radius:var(--radius-md);border:1px solid var(--line);">
          <label style="font-weight:600;font-size:12px;display:block;margin-bottom:4px;">Option 1: Upload CSV / Excel File</label>
          <input type="file" id="importFile" accept=".csv,.tsv,.xlsx,.xls" style="background:#fff;padding:6px 10px;font-size:12.5px;">
          <div style="display:flex;gap:8px;margin-top:6px;">
            <button class="btn primary small" onclick="importFile()">Upload &amp; Import</button>
            <a class="btn small" href="data:text/csv;charset=utf-8,S%20No.%2CDate%20Added%2CName%2CWebsite%2CLink%2CCompany%20Name%2CLocation%2CPhone%20No%2CEmail%2CCredentials%20Shared%20Y%2F%20N%2CAdditional%20Details%2CTotal%20Turns%0A1%2C2026-10-18%2CAmit%20Sharma%2Chttps%3A%2F%2Fabc.com%2Chttps%3A%2F%2Flinkedin.com%2Fin%2Famit%2CABC%20Traders%2CMumbai%2C9876543210%2Camit%40abc.com%2CY%2CInterested%20in%20the%20manager%20role%2C3" download="sample_client_data.csv">Sample CSV</a>
          </div>
        </div>
        <div>
          <label style="font-weight:600;font-size:12px;display:block;margin-bottom:4px;">Option 2: Direct Paste from Google Sheets (Ctrl+V)</label>
          <textarea id="importPaste" style="min-height:65px;font-family:monospace;font-size:11.5px;padding:6px 8px;" placeholder="Select rows in Google Sheets, copy (Ctrl+C), and paste here..."></textarea>
          <div style="margin-top:6px;">
            <button class="btn primary small" onclick="importPastedText()">Import Pasted Rows</button>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}
async function saveSettings() {
  await api('/settings', 'PUT', { smtp: { host: $('#s_host').value, port: $('#s_port').value, user: $('#s_user').value, pass: $('#s_pass').value, from: $('#s_from').value, secure: $('#s_secure').value === 'true' }, whatsapp: { accessToken: $('#w_token').value, phoneNumberId: $('#w_phoneId').value, apiVersion: $('#w_version').value, verifyToken: $('#w_verify').value, appSecret: $('#w_secret').value } });
  settings = await api('/settings');
  toast('Settings saved');
}
async function testWhatsApp(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Testing...'; }
  try { await saveSettings(); const r = await api('/whatsapp/test', 'POST', {}); toast(`WhatsApp connected${r.phone ? `: ${r.phone}` : ''}`); }
  catch (e) { toast(e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Test Connection'; } }
}
async function testSmtp() {
  const btn = $('#smtpTestBtn'); btn.disabled = true; btn.textContent = 'Testing...';
  try {
    await saveSettings();
    await api('/mail/test', 'POST', {});
    toast('SMTP connection works - login accepted');
  } catch (e) { toast(e.message); }
  btn.disabled = false; btn.textContent = 'Save & Test Connection';
}
// ---------- header matching for CSV / Excel import ----------
const HEADER_ALIASES = {
  name: ['name', 'fullname', 'clientname', 'customername', 'contactname', 'contactperson', 'person'],
  company: ['company', 'companyname', 'organization', 'organisation', 'business', 'businessname', 'firm'],
  phone: ['phone', 'phoneno', 'phonenumber', 'mobile', 'mobileno', 'mobilenumber', 'contactno', 'contactnumber', 'whatsapp', 'whatsappnumber', 'cell', 'telephone', 'tel'],
  email: ['email', 'emailid', 'emailaddress', 'mail', 'mailid'],
  alternateEmails: ['alternateemails', 'additionalemail', 'otheremail', 'secondaryemail', 'email2'],
  source: ['source', 'leadsource'],
  website: ['website', 'companywebsite', 'businesswebsite', 'websitelink', 'url', 'weburl', 'homepage'],
  link: ['link', 'links', 'linkedin', 'profile', 'profileurl', 'profilelink', 'sheetlink'],
  stage: ['status', 'clientstatus', 'leadstatus', 'stage', 'stages', 'salesstage', 'salesstatus', 'leadstage', 'pipelinestage'],
  communicationStatus: ['communication', 'communicationstatus', 'communicationstage', 'communicationyesno', 'outreachstatus', 'contactstatus', 'contactcommunication'],
  followUp: ['followup', 'nextfollowup', 'followupdate', 'nextfollowupdate'],
  lastReply: ['lastreply', 'latestreply'], callStatus: ['callstatus', 'callingstatus', 'calloutcome', 'callingoutcome', 'callresult', 'calling'],
  sno: ['sno', 'srno', 'slno', 'serialno', 'serialnumber'],
  dateadded: ['dateadded', 'date', 'addedon', 'addeddate', 'dateaddedon', 'entrydate', 'createddate', 'datecreated'],
  location: ['location', 'city', 'address', 'place', 'state', 'country', 'region'],
  credentialsShared: [
    'credentialsshared', 'credentialssharedyn', 'credentialssharedyorn', 'credentialssharedyesno',
    'credentialssharedyesorn', 'credentialshared', 'credentialsharedyn', 'credentialsharedyesno',
    'credentials', 'credentialsyn', 'credentialsyesno', 'credential', 'credentialsstatus', 'credsshared'
  ],
  emailShared: ['emailshared', 'emailsharedyn', 'emailsharedyesno', 'emailsharedyesorn'],
  remark: ['remark', 'remarks'], notes: ['notes', 'note', 'comments', 'comment'],
  details: ['details', 'extradetails', 'additionaldetails', 'customdetails', 'otherdetails', 'clientdetails', 'information'],
  totalTurns: ['totalturn', 'totalturns', 'totaltalkturn', 'turn', 'turns', 'turncount', 'numberofturns', 'contactturn', 'contactturns'],
  meetingStatus: ['meetingstatus'], kanakNotes: ['kanaknotes'], avvniNotes: ['avvninotes'], emailSent: ['emailsent', 'emailsentyn']
};
for (let n = 1; n <= 12; n++) HEADER_ALIASES['reminder' + n] = ['reminder' + n];
const HEADER_LOOKUP = {};
Object.entries(HEADER_ALIASES).forEach(([field, list]) => list.forEach(a => { HEADER_LOOKUP[a] = field; }));
const STAGE_ALIASES = { new_lead: 'new', fresh: 'new', replied: 'replied', reply: 'replied', converted: 'onboarded', customer: 'onboarded', said_no: 'rejected', not_interested: 'rejected', lost: 'rejected' };
const COMMUNICATION_ALIASES = {
  yes: 'contacted', y: 'contacted', true: 'contacted',
  no: 'not_contacted', n: 'not_contacted', false: 'not_contacted',
  interested: 'interested',
  not_interested: 'not_interested', not_interested_in_communication: 'not_interested',
  not_interested_to_communicate: 'not_interested', do_not_contact: 'not_interested',
  dont_contact: 'not_interested', no_communication: 'not_interested',
  connect_later: 'connect_later', call_later: 'connect_later', follow_up_later: 'connect_later',
  their_own_software_and_team: 'own_software_team', own_software_and_team: 'own_software_team', own_software_team: 'own_software_team', own_software: 'own_software_team',
  currently_not_looking: 'currently_not_looking', not_looking: 'currently_not_looking',
  cut_the_call: 'cut_the_call', cut_call: 'cut_the_call',
  invalid_no: 'invalid_no', invalid_number: 'invalid_no',
  red: 'red', red_zone: 'red',
  opt_out: 'opted_out', optedout: 'opted_out', unsubscribed: 'opted_out',
  no_contact: 'not_contacted', not_contacted_yet: 'not_contacted'
};

function parseFlexibleDate(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (!s) return '';
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date((parseFloat(s) - 25569) * 86400 * 1000);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    const day = parseInt(dmy[1], 10), month = parseInt(dmy[2], 10) - 1, year = parseInt(dmy[3], 10);
    const hour = parseInt(dmy[4] || 0, 10), min = parseInt(dmy[5] || 0, 10), sec = parseInt(dmy[6] || 0, 10);
    const d = new Date(Date.UTC(year, month, day, hour, min, sec));
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  const iso = new Date(s);
  if (!isNaN(iso.getTime())) return iso.toISOString();
  return '';
}

function parseSharedFlag(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'shared'].includes(normalized)) return true;
  if (['no', 'n', 'false', '0', 'not shared', 'not_shared'].includes(normalized)) return false;
  return null;
}

// table = [headerRow, ...dataRows] -> array of objects. Headings are matched ignoring case, spaces, dots and symbols.
// Columns that are not recognised are kept in r.other so nothing is lost.
function rowsToObjects(table) {
  if (!table.length) throw new Error('The file is empty');
  const clean = h => String(h ?? '').replace(/^\uFEFF/, '').trim();
  const heads = table.shift().map(clean);
  const fields = heads.map(h => HEADER_LOOKUP[h.toLowerCase().replace(/[^a-z0-9]/g, '')] || '');
  return table.map(r => {
    const o = { other: [] };
    heads.forEach((h, i) => {
      const value = String(r[i] ?? '').trim(), f = fields[i];
      if (!value) return;
      if (f === 'alternateEmails') { (o.alternateEmails ||= []).push(value); return; }
      if (!f || o[f]) { if (h) o.other.push(`${h}: ${value}`); return; } // unknown or repeated column
      if (f === 'stage') {
        const s = value.toLowerCase().replace(/\s*\([^)]*\)\s*/g, '').trim().replace(/[\s-]+/g, '_');
        o[f] = STAGE_ALIASES[s] || s;
      }
      else if (f === 'communicationStatus') {
        const s = value.toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '');
        o[f] = COMMUNICATION_ALIASES[s] || s;
      }
      else if (f === 'callStatus') o[f] = value.toLowerCase().replace(/[\s-]+/g, '_');
      else o[f] = value;
    });
    return o;
  });
}

function parseCsv(text) {
  const firstLine = (text.match(/^[^\r\n]*/)?.[0] || '');
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delimiter = tabCount > commaCount && tabCount > semiCount ? '\t'
                  : semiCount > commaCount && semiCount > tabCount ? ';'
                  : ',';

  const rows = []; let cur = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (ch === '"') q = false;
      else f += ch;
    } else if (ch === '"') {
      q = true;
    } else if (ch === delimiter) {
      cur.push(f); f = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      cur.push(f); f = '';
      if (cur.some(x => x.trim())) rows.push(cur);
      cur = [];
    } else {
      f += ch;
    }
  }
  cur.push(f);
  if (cur.some(x => x.trim())) rows.push(cur);
  return rowsToObjects(rows);
}

function prepareImportRows(rawRows, defaults = {}) {
  return rawRows.map(r => {
    const extras = [];
    const sharedFlags = {};
    for (const [field, label] of [['emailShared', 'Email Shared'], ['credentialsShared', 'Credentials Shared']]) {
      if (!r[field]) continue;
      const value = parseSharedFlag(r[field]);
      if (value === null) extras.push(`${label}: ${r[field]}`);
      else sharedFlags[field] = value;
    }
    if (r.remark) extras.push(`Remark: ${r.remark}`);
    for (let n = 1; n <= 12; n++) {
      const v = r['reminder' + n];
      if (v) extras.push(`Reminder ${n}: ${v}`);
    }
    if (r.meetingStatus) extras.push(`Meeting Status: ${r.meetingStatus}`);
    if (r.kanakNotes) extras.push(`Kanak Notes: ${r.kanakNotes}`);
    if (r.avvniNotes) extras.push(`Avvni Notes: ${r.avvniNotes}`);
    if (r.emailSent) extras.push(`Email Sent: ${r.emailSent}`);
    const existingNotes = r.notes ? String(r.notes).trim() : '';
    const notes = [existingNotes, ...extras, ...(r.other || [])].filter(Boolean).join(' | ');
    const validStage = Object.keys(STAGES).includes(r.stage) ? r.stage : (Object.hasOwn(STAGES, defaults.stage) ? defaults.stage : 'new');
    const importedCallStatus = String(r.callStatus || '').toLowerCase().replace(/[\s-]+/g, '_');
    if (importedCallStatus === 'email_shared' && sharedFlags.emailShared === undefined) sharedFlags.emailShared = true;
    if (importedCallStatus === 'credentials_shared' && sharedFlags.credentialsShared === undefined) sharedFlags.credentialsShared = true;
    const validCall = Object.keys(CALLS).includes(importedCallStatus) ? importedCallStatus : (Object.hasOwn(CALLS, defaults.callStatus) ? defaults.callStatus : 'not_called');
    const importedCommunicationStatus = String(r.communicationStatus || '').toLowerCase().replace(/[\s-]+/g, '_');
    const defaultCommunication = Object.hasOwn(COMMUNICATION, defaults.communicationStatus) && defaults.communicationStatus !== 'not_contacted'
      ? defaults.communicationStatus
      : 'not_contacted';
    const validCommunication = Object.hasOwn(COMMUNICATION, importedCommunicationStatus)
      ? importedCommunicationStatus
      : defaultCommunication;
    const row = {};
    if (r.name) row.name = r.name;
    if (r.company) row.company = r.company;
    if (r.phone) row.phone = r.phone;
    if (r.email) row.email = r.email;
    if (r.alternateEmails) row.alternateEmails = r.alternateEmails.flatMap(value => String(value).split(/[\s,;]+/)).filter(Boolean);
    Object.assign(row, sharedFlags);
    if (r.location) row.location = r.location;
    if (r.website) row.website = r.website;
    if (r.source || r.link) row.source = r.source || r.link || '';
    if (r.details) row.details = r.details;
    if (r.totalTurns !== undefined) {
      const totalTurns = Number(r.totalTurns);
      if (Number.isInteger(totalTurns) && totalTurns >= 0 && totalTurns <= 100000) row.totalTurns = totalTurns;
      else if (r.totalTurns) row.notes = [row.notes, `Total Turns as written: ${r.totalTurns}`].filter(Boolean).join(' | ');
    }
    if (r.dateadded) {
      const parsedDate = parseFlexibleDate(r.dateadded);
      if (parsedDate) row.createdAt = parsedDate;
    }
    if (notes) row.notes = notes;
    row.stage = validStage;
    row.callStatus = validCall;
    row.communicationStatus = validCommunication;
    if (r.followUp) row.followUp = r.followUp;
    return row;
  });
}

async function executeImport(preparedRows) {
  let added = 0, updated = 0, skipped = 0; const reasons = {};
  try {
    for (let i = 0; i < preparedRows.length; i += 500) {
      const result = await api('/clients/import', 'POST', preparedRows.slice(i, i + 500));
      added += result.added; skipped += result.skipped;
      updated += result.updated || 0;
      Object.entries(result.reasons || {}).forEach(([k, v]) => { reasons[k] = (reasons[k] || 0) + v; });
    }
  } catch (error) {
    toast(`Partial import: ${added} imported, ${skipped} skipped before the error. ${error.message}`);
    await refresh(); renderNav(); render();
    return;
  }
  const why = Object.entries(reasons).map(([k, v]) => `  ${v} x ${k}`).join('\n');
  alert(`Rows read from file/paste: ${preparedRows.length}\nImported: ${added}\nUpdated: ${updated}\nSkipped: ${skipped}${why ? '\n' + why : ''}`);
  await refresh(); renderNav(); render();
}

function selectedImportDefaults() {
  const defaults = {
    stage: $('#importDefaultStage')?.value || 'new',
    communicationStatus: $('#importDefaultCommunication')?.value || 'not_contacted',
    callStatus: $('#importDefaultCall')?.value || 'not_called'
  };
  if (defaults.stage === 'contacted' && defaults.communicationStatus === 'not_contacted') defaults.communicationStatus = 'contacted';
  return defaults;
}

async function importFile() {
  const input = $('#importFile');
  const f = input.files[0]; if (!f) return toast('Choose a CSV or Excel file first');
  const name = f.name.toLowerCase();
  let rawRows;
  try {
    if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) {
      rawRows = parseCsv(await f.text());
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      if (typeof XLSX === 'undefined') throw new Error('The Excel reader did not load. Refresh the page (Ctrl+F5) or save the file as CSV.');
      const ab = await f.arrayBuffer();
      const workbook = XLSX.read(ab, { type: 'array' });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, raw: false, defval: '' });
      rawRows = rowsToObjects(json);
    } else {
      return toast('Please choose a .csv, .tsv, .xlsx or .xls file');
    }
  } catch (error) {
    return toast('Failed to read file: ' + error.message);
  }
  await executeImport(prepareImportRows(rawRows, selectedImportDefaults()));
}

async function importPastedText() {
  const text = ($('#importPaste')?.value || '').trim();
  if (!text) return toast('Please paste your Google Sheet data into the box first');
  let rawRows;
  try {
    rawRows = parseCsv(text);
  } catch (error) {
    return toast('Failed to parse pasted data: ' + error.message);
  }
  await executeImport(prepareImportRows(rawRows, selectedImportDefaults()));
}

// ---------- reminders (browser notifications) ----------
let notified = new Set();
function checkReminders() {
  const due = clients.filter(c => hasActiveFollowUp(c) && new Date(c.followUp) <= new Date() && !notified.has(c.id + c.followUp));
  due.forEach(c => {
    notified.add(c.id + c.followUp);
    toast(`Follow-up due: ${c.name}`);
    if ('Notification' in window && Notification.permission === 'granted') new Notification('Follow-up due', { body: `${c.name} ${c.phone || ''}` });
  });
}
function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}
window.addEventListener('unhandledrejection', event => {
  console.error('CRM request failed:', event.reason);
  event.preventDefault();
  toast(event.reason && event.reason.message ? event.reason.message : 'The request could not be completed.');
});

(async function init() {
  const [nextSettings] = await Promise.all([api('/settings'), refresh()]);
  settings = nextSettings;
  let savedTheme = '';
  try { savedTheme = localStorage.getItem('crm-theme') || ''; } catch (_) {}
  applyTheme(savedTheme || settings.theme || 'light');
  renderBrandName(settings.company || 'Company');
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  render(); checkReminders();
  setInterval(async () => { if (document.hidden) return; await refresh(); checkReminders(); renderNav(); if (page === 'dashboard') renderDashboard(); }, 60000);
})();

// ---------- individual client email composer ----------
async function openSendMailModal(clientId, preferredEmail) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return toast('Client not found');
  singleMailThread = null;
  const addresses = clientSendableEmailAddresses(c);
  if (!addresses.length) return toast('This client has no email address');
  const defaultEmail = addresses.find(email => email.toLowerCase() === String(preferredEmail || '').toLowerCase()) ||
    addresses.find(email => email.toLowerCase() === String(c.email || '').toLowerCase()) || addresses[0];

  // Load templates if not loaded yet
  if (!mailTpls || !mailTpls.length) {
    try { mailTpls = await api('/templates'); } catch { mailTpls = []; }
  }

  $('#modalBox').innerHTML = `
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
    <h2 style="margin:0">&#9993; Send Email to ${esc(c.name)}</h2>
    <button class="btn small" onclick="openClient('${clientId}')" title="Back to client" style="border:0;background:transparent;font-size:22px;cursor:pointer;color:var(--muted);padding:0 6px;line-height:1">&times;</button>
  </div>
  <div style="background:var(--grey-bg, #f8fafc);border:1px solid var(--border, #e2e8f0);padding:10px 14px;border-radius:var(--radius, 8px);margin-bottom:14px;font-size:13px;display:flex;gap:16px;flex-wrap:wrap">
    <div><b>Recipient:</b> ${esc(c.name)}</div>
    ${c.company ? `<div><b>Company:</b> ${esc(c.company)}</div>` : ''}
    ${c.stage ? `<div><b>Stage:</b> ${STAGES[c.stage] || c.stage}</div>` : ''}
  </div>
  <div class="form" style="display:block">
    <div style="margin-bottom:12px">
      <label>Email address</label>
      <select id="sm_to" onchange="refreshSingleMailThread('${clientId}')">${addresses.map(email => `<option value="${esc(email)}" ${email === defaultEmail ? 'selected' : ''}>${esc(email)}${email === defaultEmail ? ' · primary' : ''}</option>`).join('')}</select>
    </div>
    <div style="margin-bottom:12px">
      <label>Choose a Template (optional)</label>
      <select id="sm_tpl" onchange="applyTemplateToSingleMail('${clientId}', this.value)" style="width:100%">
        <option value="">- none (start from scratch) -</option>
        ${(mailTpls || []).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}
      </select>
    </div>
    <div style="margin-bottom:12px">
      <label>Subject *</label>
      <input id="sm_subject" style="width:100%" placeholder="e.g. Follow-up from Right Head regarding..." oninput="this.dataset.edited='true'">
    </div>
    <div id="sm_thread_notice" class="mail-thread-notice" aria-live="polite"></div>
    <label id="sm_new_thread_row" class="mail-thread-option" hidden><input id="sm_new_thread" type="checkbox" onchange="updateSingleMailThreadNotice()"> Start a new email conversation</label>
    <div style="margin-bottom:12px">
      <label>Message * (supports {{name}}, {{company}})</label>
      <textarea id="sm_body" style="width:100%;min-height:170px" placeholder="Hi ${esc(c.name || 'there')},&#10;&#10;..."></textarea>
      ${typeof aiWriterBox === 'function' ? aiWriterBox('sm_subject', 'sm_body') : ''}
    </div>
  </div>
  <div class="actions">
    <button class="btn" onclick="openClient('${clientId}')">Back to Client</button>
    <button id="sm_sendBtn" class="btn primary" onclick="sendSingleMail('${clientId}')" disabled>Send Email</button>
  </div>`;
  $('#modal').classList.remove('hidden');
  await refreshSingleMailThread(clientId);
}

async function refreshSingleMailThread(clientId) {
  const email = $('#sm_to')?.value;
  if (!email) return;
  const sendButton = $('#sm_sendBtn');
  if (sendButton) sendButton.disabled = true;
  try {
    const thread = await api(`/mail/thread?clientId=${encodeURIComponent(clientId)}&email=${encodeURIComponent(email)}`);
    if ($('#sm_to')?.value !== email) return;
    singleMailThread = { ...thread, email };
    updateSingleMailThreadNotice(true);
    if (sendButton) sendButton.disabled = false;
  } catch (error) {
    singleMailThread = null;
    const notice = $('#sm_thread_notice');
    if (notice) notice.textContent = `Could not load this email’s follow-up history: ${error.message}`;
  }
}
function updateSingleMailThreadNotice(resetSubject = false) {
  const thread = singleMailThread;
  const notice = $('#sm_thread_notice'), newThreadRow = $('#sm_new_thread_row'), newThread = $('#sm_new_thread');
  const subject = $('#sm_subject');
  if (!thread || !notice || !newThreadRow || !newThread || !subject) return;
  const continuing = thread.hasHistory && !newThread.checked;
  newThreadRow.hidden = !thread.hasHistory;
  subject.readOnly = continuing;
  if (continuing) {
    const n = thread.nextFollowUpNumber;
    notice.textContent = thread.canReply
      ? `Follow-up #${n}: this message will reply in the existing email thread.`
      : `Follow-up #${n}: the previous email has no saved thread ID, so this uses Re: and may appear as a new conversation.`;
  } else {
    notice.textContent = thread.hasHistory ? 'This email will start a new conversation.' : 'This is the first email to this address.';
  }
  if (resetSubject || !subject.dataset.edited) {
    subject.value = continuing ? `Re: ${thread.threadSubject}` : '';
    delete subject.dataset.edited;
  }
}

function applyTemplateToSingleMail(clientId, tplId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  const t = (mailTpls || []).find(x => x.id === tplId);
  if (!t) return;
  const sub = $('#sm_subject'), body = $('#sm_body');
  if ((sub.value || body.value) && !confirm('Replace current subject and message with this template?')) return;
  const fill = (str) => String(str || '').replace(/{{\s*(name|company|email|phone)\s*}}/gi, (_, k) => c[k.toLowerCase()] || '');
  const continuing = Boolean(singleMailThread?.hasHistory && !$('#sm_new_thread')?.checked);
  sub.value = continuing ? `Re: ${singleMailThread.threadSubject}` : fill(t.subject);
  body.value = fill(t.body);
}

async function sendSingleMail(clientId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return toast('Client not found');
  const subject = $('#sm_subject').value.trim();
  const body = $('#sm_body').value.trim();
  const email = $('#sm_to').value;
  if (!singleMailThread || singleMailThread.email !== email) return toast('Wait for this email address’s follow-up history to load.');
  if (!subject || !body) return toast('Subject and message are required');
  const replyToLast = Boolean(singleMailThread?.hasHistory && !$('#sm_new_thread')?.checked);
  const followUpNumber = replyToLast ? singleMailThread.nextFollowUpNumber : 0;

  if (c.stage === 'rejected' && !confirm(`${c.name} is in the Red Zone (said no). Send anyway?`)) return;
  if (!confirm(replyToLast
    ? `Send follow-up #${followUpNumber} to ${email} in the existing email thread?`
    : `Send this email to ${email}?`)) return;

  const btn = $('#sm_sendBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }

  try {
    const res = await api('/mail/send-one', 'POST', { clientId, email, subject, body, replyToLast });
    if (res.error) return toast('Failed: ' + res.error);

    toast(res.simulated
      ? `Simulated ${res.isFollowUp ? `follow-up #${res.followUpNumber}` : 'email'} to ${email} (logged in activity)`
      : res.isFollowUp ? `Follow-up #${res.followUpNumber} sent to ${email}` : `Email sent to ${email}`);
    await refresh();
    openClient(clientId);
    renderNav();
    if (page === 'dashboard') renderDashboard();
  } catch (err) {
    const msg = err.message || 'Unknown error';
    if (err.data?.addressProblem) {
      await refresh();
      await openClient(clientId);
      toast(`Email address not found or rejected: ${err.data.invalidEmailAddress || email}`);
    } else if (msg.includes('Sandbox') || msg.includes('resend.com/domains') || msg.includes('only send testing emails')) {
      alert(msg);
    } else {
      toast('Error: ' + msg);
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Send Email'; }
  }
}
