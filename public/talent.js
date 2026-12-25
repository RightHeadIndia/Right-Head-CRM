const STAGES = ['Screening', 'Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI', 'Interview', 'Awaiting Feedback', 'Selected', 'Offer', 'Offer released', 'Joined', 'Not shortlisted', 'Rejected', 'On hold', 'Withdrawn', 'Dropped', 'Blacklisted', 'Position Closed'];
const SHORTLISTED_CANDIDATE_STAGES = new Set(['Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI', 'Selected']);
const isShortlistedCandidateStage = stage => SHORTLISTED_CANDIDATE_STAGES.has(stage);
const stageLabel = stage => stage === 'Offer' ? 'Offered' : stage === 'Shortlisted' ? 'Interview shortlisted' : stage;
const $ = selector => document.querySelector(selector);
const SIDEBAR_VISIBILITY_KEY = 'righthead-sidebar-hidden';
function initSidebarToggle() {
  const button = $('#sidebarToggle');
  if (!button) return;
  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_VISIBILITY_KEY) === 'true'; } catch (_) {}
  const apply = value => {
    const desktop = window.matchMedia('(min-width: 1051px)').matches;
    document.body.classList.toggle('talent-sidebar-collapsed', value && desktop);
    document.body.classList.toggle('talent-sidebar-hidden', value && !desktop);
    button.setAttribute('aria-expanded', String(!value));
    const actionLabel = value ? (desktop ? 'Expand sidebar' : 'Show sidebar') : (desktop ? 'Collapse sidebar' : 'Hide sidebar');
    button.setAttribute('aria-label', actionLabel);
    button.title = actionLabel;
    const visibleLabel = button.querySelector('.sidebar-toggle-label');
    if (visibleLabel) visibleLabel.textContent = value ? 'Show sidebar' : 'Hide sidebar';
  };
  apply(collapsed);
  button.addEventListener('click', () => {
    collapsed = !collapsed;
    apply(collapsed);
    try { localStorage.setItem(SIDEBAR_VISIBILITY_KEY, String(collapsed)); } catch (_) {}
  });
  const breakpoint = window.matchMedia('(min-width: 1051px)');
  if (breakpoint.addEventListener) breakpoint.addEventListener('change', () => apply(collapsed));
  else breakpoint.addListener(() => apply(collapsed));
  document.querySelectorAll('#tracker-tabs [data-tab]').forEach(tab => {
    const label = tab.querySelector('span')?.textContent.trim();
    if (label) { tab.title = label; tab.setAttribute('aria-label', label); }
  });
}
initSidebarToggle();
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const notificationToggle = $('#notificationToggle');
const notificationPanel = $('#notificationPanel');
notificationToggle.addEventListener('click', () => {
  notificationPanel.hidden = !notificationPanel.hidden;
  notificationToggle.setAttribute('aria-expanded', String(!notificationPanel.hidden));
});
document.addEventListener('click', event => {
  if (!event.target.closest('.topbar-notifications') && !notificationPanel.hidden) {
    notificationPanel.hidden = true;
    notificationToggle.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !notificationPanel.hidden) {
    notificationPanel.hidden = true;
    notificationToggle.setAttribute('aria-expanded', 'false');
    notificationToggle.focus();
  }
});
function debounce(callback, delay = 180) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), delay); };
}
let candidates = [];
let cvShares = [];
let recruiterDirectory = [];
let talentSession = null;
const selectedCandidateIds = new Set();
const selectedCvShareIds = new Set();
const selectedImportArchiveIds = new Set();
const selectedImportedShareIds = new Set();
let cvSharePage = 0;
let importedSharePage = 0;
let visibleCvSharePageIds = [];
let visibleImportedSharePageIds = [];
let busy = false;
let cvStageDetectionSequence = 0;
let cvStageManuallySelected = false;
let talentRefreshPromise = null;
let hasLoadedTalentWorkspace = false;
let misRefreshSequence = 0;
let talentReportRefreshTimer = null;
let trackerReport = null;
let trackerRefreshSequence = 0;
let trackerPeriod = 'weekly';
let activeTrackerMetric = '';
const activeSectionMetrics = {};
const TALENT_VIEW_STATE_KEY = 'right-head-talent-view-state';
const TALENT_SCROLL_STATE_KEY = 'right-head-talent-scroll-y';
const TRACKER_TABS = ['pipeline', 'cvshares', 'interviews', 'offers', 'weekly', 'recruiters', 'importhistory'];
const HIRING_ANALYTICS_SECTIONS = {
  pipeline: '#candidateSectionMetrics',
  cvshares: '#cvShareSectionMetrics',
  interviews: '#interviewSectionMetrics',
  offers: '#shortlistedSectionMetrics',
  weekly: '#trackerMetrics',
  recruiters: '#recruiterAnalyticsMetrics',
  importhistory: '#importHistoryMetrics'
};
const CV_SHARE_STAGE_OPTIONS = ['Shared with client', 'Awaiting feedback', 'Shortlisted', 'Not shortlisted', 'Rejected', 'On hold', 'Withdrawn', 'Dropped', 'Blacklisted', 'Position Closed', 'Duplicate CV'];
const CV_SHARE_STAGE_REPORT_OPTIONS = ['Not set', ...CV_SHARE_STAGE_OPTIONS];
const cvShareStage = share => CV_SHARE_STAGE_OPTIONS.includes(String(share.cvStage || '').trim()) ? String(share.cvStage).trim() : 'Not set';
function readTalentViewState() {
  try { return JSON.parse(localStorage.getItem(TALENT_VIEW_STATE_KEY) || '{}'); }
  catch { return {}; }
}
const savedTalentViewState = readTalentViewState();
function saveTalentViewState(patch = {}) {
  try { localStorage.setItem(TALENT_VIEW_STATE_KEY, JSON.stringify({ ...readTalentViewState(), ...patch })); }
  catch { /* Keep the current view usable when storage is unavailable. */ }
}
const api = async (url, method = 'GET', body) => {
  const response = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (response.status === 401) {
    location.replace('/login.html?product=talent&next=%2Ftalent.html');
    throw new Error('Your session expired. Please sign in again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
};

function renderRecruiterOptions() {
  const nonNames = new Set(['confirmed', 'awaiting confirmation', 'to be aligned', 'selected', 'rejected', 'shortlisted', 'interview', 'screening', 'offer', 'joining', 'joined', 'on hold', 'not selected']);
  const isRecruiterName = value => {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    return name.length >= 2 && /[a-z]/i.test(name) && !/[\d@]/.test(name) && !/\b(?:gmail|yahoo|outlook|hotmail)\b/i.test(name) && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(name) && !nonNames.has(name.toLocaleLowerCase());
  };
  const assignedNames = [
    ...(candidates || []).flatMap(candidate => [candidate.recruiter, ...(candidate.interviews || []).map(interview => interview.recruiter), ...(candidate.statusHistory || []).map(event => event.recruiter)]),
    ...(cvShares || []).flatMap(share => [share.recruiter, ...(share.cvStageHistory || []).map(event => event.recruiter)])
  ].map(value => String(value || '').trim()).filter(isRecruiterName);
  const activeNames = [...new Set(assignedNames)].sort((a, b) => a.localeCompare(b));
  const sorted = [...new Set([...recruiterDirectory.map(person => person.name), ...activeNames])].sort((a, b) => a.localeCompare(b));

  const options = sorted.map(name => `<option value="${escapeHTML(name)}"></option>`).join('');
  if ($('#recruiterNames')) $('#recruiterNames').innerHTML = options;
  const filter = $('#recruiterFilter');
  if (filter) {
    const selected = filter.value || savedTalentViewState.recruiter || '';
    filter.innerHTML = `<option value="">All recruiters</option>${activeNames.map(name => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('')}`;
    if ([...filter.options].some(option => option.value === selected)) filter.value = selected;
  }
  const trackerFilter = $('#trackerRecruiterFilter');
  if (trackerFilter) {
    const selected = trackerFilter.value || savedTalentViewState.trackerRecruiter || '';
    trackerFilter.innerHTML = `<option value="">All recruiters</option>${sorted.map(name => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('')}`;
    if ([...trackerFilter.options].some(option => option.value === selected)) trackerFilter.value = selected;
    if (talentSession?.role === 'recruiter') trackerFilter.value = talentSession.recruiter?.name || '';
  }
  const misRecruiterFilter = $('#misRecruiterFilter');
  if (misRecruiterFilter) {
    const selected = misRecruiterFilter.value || savedTalentViewState.trackerRecruiter || savedTalentViewState.recruiter || '';
    misRecruiterFilter.innerHTML = `<option value="">All recruiters</option>${sorted.map(name => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('')}`;
    if ([...misRecruiterFilter.options].some(option => option.value === selected)) misRecruiterFilter.value = selected;
    if (talentSession?.role === 'recruiter') misRecruiterFilter.value = talentSession.recruiter?.name || '';
  }
  const directoryHTML = sorted.map(name => {
    const person = recruiterDirectory.find(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    return `<div class="recruiter-directory-row"><span>${person?.referenceCode ? `<strong class="ta-reference-code">${escapeHTML(person.referenceCode)}</strong> · ` : ''}${escapeHTML(name)}<small>${person?.email ? escapeHTML(person.email) : 'No login set'}</small></span>${person?.id ? `<button class="secondary-button" type="button" data-set-recruiter-login="${escapeHTML(person.id)}" data-recruiter-name="${escapeHTML(name)}" data-recruiter-email="${escapeHTML(person.email || '')}">${person.email ? 'Reset login' : 'Set login'}</button>` : ''}<button class="secondary-button" type="button" data-rename-recruiter="${escapeHTML(person?.id || '')}" data-recruiter-name="${escapeHTML(name)}">Rename</button><button class="action-button delete" type="button" data-delete-recruiter="${escapeHTML(person?.id || '')}" data-recruiter-name="${escapeHTML(name)}">Delete</button></div>`;
  }).join('') || '<p class="muted">No recruiters yet.</p>';
  const directory = $('#recruiterDirectory');
  if (directory) directory.innerHTML = directoryHTML;
}
async function loadRecruiters(refreshReports = true) {
  try {
    recruiterDirectory = await api('/ta-recruiters');
    renderRecruiterOptions(); renderWeekly();
    if (refreshReports) await Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]);
  }
  catch (error) { showError(error.message); }
}
async function fetchTalentWorkspaceData(showLoading = false) {
  if (showLoading && !candidates.length) $('#misTrackerDataQuality').textContent = 'Loading recruiter, CV share, and interview records…';
  try {
    const [nextCandidates, nextCvShares, nextRecruiters] = await Promise.all([
      api('/candidates'), api('/ta-cv-shares'), api('/ta-recruiters')
    ]);
    const currentSnapshot = JSON.stringify([candidates, cvShares, recruiterDirectory]);
    const nextSnapshot = JSON.stringify([nextCandidates, nextCvShares, nextRecruiters]);
    if (hasLoadedTalentWorkspace && currentSnapshot === nextSnapshot) {
      await Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]);
      return true;
    }
    candidates = Array.isArray(nextCandidates) ? nextCandidates : [];
    cvShares = Array.isArray(nextCvShares) ? nextCvShares : [];
    recruiterDirectory = Array.isArray(nextRecruiters) ? nextRecruiters : [];
    populateYearFilters();
    renderRecruiterOptions();
    render();
    await Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]);
    hasLoadedTalentWorkspace = true;
    return true;
  } catch (error) {
    $('#misTrackerDataQuality').textContent = `Recruitment MIS could not load: ${error.message}`;
    return false;
  }
}
function loadTalentWorkspaceData(showLoading = false) {
  if (talentRefreshPromise) return talentRefreshPromise;
  talentRefreshPromise = fetchTalentWorkspaceData(showLoading).finally(() => { talentRefreshPromise = null; });
  return talentRefreshPromise;
}
function recruitmentMisQuery(report = false) {
  const params = new URLSearchParams();
  if (report) params.set('report', 'mis');
  const range = currentTrackerRange();
  params.set('startDate', range.startDate);
  params.set('endDate', range.endDate);
  for (const [field, selector] of [['date', '#filterDate'], ['month', '#filterMonth'], ['year', '#filterYear']]) {
    const value = $(selector)?.value || '';
    if (value) params.set(field, value);
  }
  const recruiter = talentSession?.role === 'recruiter' ? talentSession.recruiter?.name : $('#misRecruiterFilter')?.value || $('#recruiterFilter')?.value;
  if (recruiter) params.set('recruiter', recruiter);
  if ($('#misCompanyFilter')?.value) params.set('company', $('#misCompanyFilter').value);
  return params.toString();
}
function addGlobalRecruitmentFilters(params) {
  for (const [field, selector] of [['date', '#filterDate'], ['month', '#filterMonth'], ['year', '#filterYear']]) {
    const value = $(selector)?.value || '';
    if (value) params.set(field, value);
  }
}
function renderSectionMetrics(selector, metrics) {
  const root = $(selector);
  if (!root) return;
  const targetTab = ({ '#candidateSectionMetrics': 'pipeline', '#cvShareSectionMetrics': 'cvshares', '#interviewSectionMetrics': 'interviews', '#shortlistedSectionMetrics': 'offers', '#importHistoryMetrics': 'importhistory' })[selector];
  root.innerHTML = metrics.map(([label, value]) => `<button type="button" class="mis-metric section-summary-card${activeSectionMetrics[selector] === label ? ' is-active' : ''}" data-summary-tab="${targetTab || ''}" data-summary-key="${escapeHTML(label)}" aria-pressed="${activeSectionMetrics[selector] === label}" aria-label="Show ${escapeHTML(label)} records">${metricIconMarkup(label)}<span>${escapeHTML(label)}</span><strong>${escapeHTML(value)}</strong><small>${activeSectionMetrics[selector] === label ? 'Showing records · click to clear' : 'View records →'}</small></button>`).join('');
  renderHiringAnalytics();
}
function renderHiringAnalytics() {
  const activeTab = $('#tracker-tabs [data-tab][aria-selected="true"]')?.dataset.tab || 'pipeline';
  const metricsRoot = $(HIRING_ANALYTICS_SECTIONS[activeTab] || HIRING_ANALYTICS_SECTIONS.pipeline);
  const analytics = $('#hiringAnalyticsData');
  if (!metricsRoot || !analytics) return;
  const metrics = Array.from(metricsRoot.children).map(card => ({
    label: card.querySelector('span:not(.kpi-icon)')?.textContent.trim(),
    value: card.querySelector('strong')?.textContent.trim()
  })).filter(metric => metric.label && metric.value);
  if (!metrics.length) {
    analytics.replaceChildren();
    return;
  }
  const [primary, ...secondary] = metrics;
  const visibleMetrics = secondary.slice(0, 6);
  const maxValue = Math.max(1, ...visibleMetrics.map(metric => Number.parseFloat(metric.value.replace(/,/g, '')) || 0));
  analytics.innerHTML = `<div class="analytics-total"><span>${escapeHTML(primary.label)}</span><strong>${escapeHTML(primary.value)}</strong></div>${visibleMetrics.length
    ? `<div class="analytics-stage-list">${visibleMetrics.map(metric => {
      const value = Number.parseFloat(metric.value.replace(/,/g, '')) || 0;
      const width = Math.max(3, Math.round(value / maxValue * 100));
      return `<div class="analytics-stage" data-stage="${escapeHTML(metric.label)}" aria-label="${escapeHTML(metric.label)}: ${escapeHTML(metric.value)}"><span class="analytics-stage-label">${escapeHTML(metric.label)}</span><strong class="analytics-stage-count">${escapeHTML(metric.value)}</strong><span class="analytics-progress" aria-hidden="true"><span style="width:${width}%"></span></span></div>`;
    }).join('')}</div>` : ''}`;
}
function metricIconMarkup(label) {
  const key = String(label).toLowerCase();
  const path = /interview|round/.test(key) ? '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18M8 14h3m-3 3h7"/>'
    : /cv|workbook|import|record/.test(key) ? '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8m-8 4h8"/>'
      : /joined|offer|selected|completed/.test(key) ? '<path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/><path d="m8 12 2.5 2.5L16 9"/>'
        : /shortlist/.test(key) ? '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>'
          : /recruiter|candidate/.test(key) ? '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>'
            : '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-5 5"/>';
  return `<span class="kpi-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${path}</svg></span>`;
}
function renderRecruitmentMis(report) {
  if (!report) return;
  $('#misDataIssueCount').textContent = `${report.dataIssues.length} diagnostic record${report.dataIssues.length === 1 ? '' : 's'} match these filters. This is a record count, not a unique-candidate count.`;
  $('#misDataIssueRows').innerHTML = report.dataIssues.map(issue => `<tr><td>${escapeHTML(issue.candidate)}</td><td>${escapeHTML(issue.company)}</td><td>${escapeHTML(issue.position)}</td><td>${escapeHTML(issue.recruiter)}</td><td>${escapeHTML(issue.reason)}</td><td>${escapeHTML(issue.date || 'No date recorded')}</td><td>${escapeHTML(issue.source)}</td></tr>`).join('');
  $('#misDataIssuesEmpty').hidden = report.dataIssues.length > 0;
}
async function loadRecruitmentMis() {
  const sequence = ++misRefreshSequence;
  const params = recruitmentMisQuery();
  $('#misTrackerMetrics').setAttribute('aria-busy', 'true');
  try {
    const report = await api(`/ta-mis${params ? `?${params}` : ''}`);
    if (sequence !== misRefreshSequence) return;
    const companySelect = $('#misCompanyFilter');
    const selectedCompany = companySelect.value || savedTalentViewState.misCompany || '';
    companySelect.innerHTML = `<option value="">All companies</option>${report.companies.map(company => `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`).join('')}`;
    if ([...companySelect.options].some(option => option.value === selectedCompany)) companySelect.value = selectedCompany;
    if ($('#misCompanyFilter').value !== $('#trackerCompanyFilter').value) {
      const company = $('#misCompanyFilter').value;
      if (company && ![...$('#trackerCompanyFilter').options].some(option => option.value === company)) $('#trackerCompanyFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`);
      $('#trackerCompanyFilter').value = company;
      persistTrackerViewState();
      loadRecruitmentTracker();
    }
    renderRecruitmentMis(report);
  } catch (error) {
    if (sequence !== misRefreshSequence) return;
    $('#misTrackerDataQuality').textContent = `Recruitment MIS could not load: ${error.message}`;
  } finally {
    if (sequence === misRefreshSequence) $('#misTrackerMetrics').removeAttribute('aria-busy');
  }
}
async function saveRecruiterName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name) return '';
  const existing = recruiterDirectory.find(person =>
    String(person.name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase()
  );
  if (existing) return existing.name;
  const saved = await api('/ta-recruiters', 'POST', { name });
  if (!recruiterDirectory.some(person => person.name.toLocaleLowerCase() === saved.name.toLocaleLowerCase())) recruiterDirectory.push(saved);
  recruiterDirectory.sort((a, b) => a.name.localeCompare(b.name));
  renderRecruiterOptions();
  return saved.name;
}
async function addRecruiterFromInput(inputId) {
  const input = $(inputId), name = input.value.trim();
  if (!name) { input.focus(); return; }
  try { await saveRecruiterName(name); input.value = ''; await loadRecruitmentTracker(); $('#trackerMessage').textContent = `${name} added to the recruiter directory.`; $('#trackerMessage').hidden = false; }
  catch (error) { $('#trackerMessage').textContent = error.message; $('#trackerMessage').hidden = false; }
}

function populateStageOptions() {
  $('#stageFilter').insertAdjacentHTML('beforeend', STAGES.map(stage => `<option value="${stage}">${stageLabel(stage)}</option>`).join(''));
  $('select[name="stage"]').innerHTML = STAGES.map(stage => `<option value="${stage}">${stageLabel(stage)}</option>`).join('');
}
function setBusy(value) {
  busy = value;
  $('#saveCandidate').disabled = value;
  $('#saveCandidate').textContent = value ? 'Saving…' : 'Save candidate';
}
function showError(message) {
  const box = $('#statusMessage');
  box.textContent = message;
  box.hidden = !message;
}
function displayDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '”?' : date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}
function formatInterviewDate(value) {
  const key = normalizedDateKey(value);
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '—';
  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) return '—';
  const monthLabel = new Intl.DateTimeFormat('en', { month: 'short' }).format(date);
  return `${day}/${monthLabel}/${year}`;
}
function formatInterviewTime(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw), fraction = serial >= 1 ? serial % 1 : serial;
    if (fraction >= 0 && fraction < 1 && serial < 100000) {
      const minutes = Math.round(fraction * 1440) % 1440;
      return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    }
  }
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i);
  if (!match) return raw;
  let hours = Number(match[1]);
  const suffix = match[3]?.toLowerCase();
  if (suffix) { if (hours === 12) hours = 0; if (suffix === 'pm') hours += 12; }
  if (hours > 23 || Number(match[2]) > 59) return raw;
  return `${String(hours).padStart(2, '0')}:${match[2]}`;
}
function normalizedDateKey(value) {
  if (!value) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : localDateKey(value);
  // Excel sheets and older tracker imports can expose dates as serial numbers.
  if (typeof value === 'number' && Number.isFinite(value) && value > 20000 && value < 100000) {
    const date = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }
  const text = String(value).trim();
  if (/^\d{4,6}(?:\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial >= 20000 && serial <= 100000) {
      const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    }
  }
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match && Number(match[2]) >= 1 && Number(match[2]) <= 12 && Number(match[3]) >= 1 && Number(match[3]) <= 31) return `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) {
    // Tracker sheets are day-first (DD/MM/YYYY); accept month-first when the
    // first component cannot be a month, and reject impossible calendar dates.
    let day = Number(match[1]), month = Number(match[2]);
    if (day > 12 && month <= 12) [day, month] = [month, day];
    const year = Number(match[3]), check = new Date(year, month - 1, day);
    if (year > 0 && check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === day) return `${match[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  match = text.match(/^(\d{1,2})[\s/-]+([a-z]{3,})[\s,/-]+(\d{4})$/i);
  if (match) {
    const month = new Date(`${match[2]} 1, 2000`).getMonth() + 1, day = Number(match[1]), year = Number(match[3]);
    const check = new Date(year, month - 1, day);
    if (month && check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === day) return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? '' : localDateKey(parsed);
}
function firstDateKey(...values) { return values.map(normalizedDateKey).find(Boolean) || ''; }
function candidateMonthKey(value) {
  const text = String(value || '').trim();
  let match = text.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (match && Number(match[2]) >= 1 && Number(match[2]) <= 12) return `${match[1]}-${String(match[2]).padStart(2, '0')}-01`;
  match = text.match(/^(\d{4})$/);
  if (match) return `${match[1]}-01-01`;
  return normalizedDateKey(text);
}
function candidateDate(candidate, entry) {
  return firstDateKey(entry?.date, candidate.interviewDate, candidate.sharedDate, candidate.doj, candidate.offeredDate, candidate.selectedDate, candidate.shortlistedDate, candidate.month, ...(candidate.interviews || []).map(item => item.date), ...(candidate.statusHistory || []).map(item => item.at || item.date), candidate.createdAt);
}
function candidateTableDate(candidate) {
  const interviewDates = candidateInterviewEntries(candidate).map(interview => normalizedDateKey(interview.date)).filter(Boolean).sort();
  return interviewDates.at(-1) || normalizedDateKey(candidate.interviewDate) || normalizedDateKey(candidate.createdAt);
}
function latestStatusHistoryDate(candidate, stages) {
  return (candidate.statusHistory || [])
    .filter(event => !event.supersededAt && stages.includes(String(event.stage || '').trim().toLocaleLowerCase()))
    .map(event => normalizedDateKey(event.at || event.date)).filter(Boolean).sort().at(-1) || '';
}
function offerDate(candidate) {
  if (candidate.stage === 'Joined') return firstDateKey(latestStatusHistoryDate(candidate, ['joined']), candidate.doj, candidate.month, candidate.createdAt);
  if (['Offer', 'Offer released'].includes(candidate.stage)) return firstDateKey(latestStatusHistoryDate(candidate, ['offer', 'offered', 'offer released']), candidate.offeredDate, latestStatusHistoryDate(candidate, ['selected']), candidate.selectedDate, candidate.month, candidate.createdAt);
  return shortlistCandidateDate(candidate);
}
function interviewShortlistDate(candidate, entry) {
  return firstDateKey(entry?.date, entry?.shortlistedDate, entry?.completedAt, candidate.interviewDate, candidate.shortlistedDate, candidate.sharedDate, candidateMonthKey(candidate.month), candidate.createdAt);
}
function interviewShortlistEntries(candidate) {
  return candidateInterviewEntries(candidate).filter(entry => {
    const status = [entry.candidateStatus, entry.clientStatus, entry.finalCall].join(' ').toLocaleLowerCase();
    return /short.?list/.test(status) && !/not\s+short.?list/.test(status);
  });
}
function shortlistCandidateDate(candidate) {
  const interviewDate = interviewShortlistEntries(candidate)
    .map(entry => interviewShortlistDate(candidate, entry)).find(Boolean);
  const anyInterviewDate = candidateInterviewEntries(candidate)
    .map(entry => firstDateKey(entry.date, entry.completedAt)).filter(Boolean).sort().at(-1) || '';
  return firstDateKey(interviewDate, latestStatusHistoryDate(candidate, ['shortlisted', 'shortlisted for ti']), candidate.shortlistedDate, anyInterviewDate, candidate.interviewDate, candidate.sharedDate, candidateMonthKey(candidate.month), candidate.createdAt);
}
function candidateMatchesDateFilter(candidate) {
  return dateFilterMatch(candidateTableDate(candidate));
}
function cvShareDate(share) { return firstDateKey(share.sharedAt, share.createdAt); }
function compareDates(left, right) {
  const a = normalizedDateKey(left), b = normalizedDateKey(right);
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  return ($('#dateSort').value === 'oldest' ? 1 : -1) * a.localeCompare(b);
}
function dateFilterMatch(value) {
  const key = normalizedDateKey(value), month = $('#filterMonth').value, date = $('#filterDate').value, year = $('#filterYear').value;
  if (!month && !date && !year) return true;
  if (!key) return false;
  return (!month || key.slice(5, 7) === month) && (!date || key === date) && (!year || key.slice(0, 4) === year);
}
function recruiterFilterMatches(value) {
  const selected = $('#recruiterFilter')?.value || '';
  return !selected || String(value || '').trim().toLocaleLowerCase() === selected.toLocaleLowerCase();
}
function candidateMatchesRecruiter(candidate) {
  const selected = $('#recruiterFilter')?.value || '';
  if (!selected) return true;
  const names = [candidate.recruiter, ...(candidate.interviews || []).map(row => row.recruiter), ...(candidate.statusHistory || []).map(row => row.recruiter)];
  return names.some(name => recruiterFilterMatches(name));
}
function sortByDate(rows) {
  return rows.sort((a, b) => compareDates(candidateDate(a.candidate || a, a.entry), candidateDate(b.candidate || b, b.entry)));
}
function populateYearFilters() {
  const current = $('#filterYear').value || savedTalentViewState.year || '';
  const dates = candidates.flatMap(candidate => [
    candidate.interviewDate, candidate.sharedDate, candidate.doj, candidate.offeredDate, candidate.selectedDate,
    candidate.shortlistedDate, candidate.rejectedDate, candidate.createdAt,
    candidate.month,
    ...(candidate.interviews || []).flatMap(item => [item.date, item.sharedDate, item.shortlistedDate, item.selectedDate, item.offeredDate, item.doj, item.rejectedDate]),
    ...(candidate.statusHistory || []).map(item => item.at || item.date)
  ]).concat(cvShares.flatMap(share => [cvShareDate(share), share.shortlistedAt, share.selectedAt, share.offeredAt, share.joinedAt, share.rejectedAt, ...(share.cvStageHistory || []).map(event => event.at)]));
  const years = [...new Set(dates.map(value => candidateMonthKey(value)).map(key => key.slice(0, 4)).filter(year => /^\d{4}$/.test(year)))].sort((a, b) => b.localeCompare(a));
  $('#filterYear').innerHTML = `<option value="">All years</option>${years.map(year => `<option value="${year}">${year}</option>`).join('')}`;
  const selected = current || '';
  $('#filterYear').value = years.includes(selected) ? selected : '';
  const trackerYear = $('#trackerYear');
  if (trackerYear) {
    const currentTrackerYear = String(new Date().getFullYear());
    const trackerYears = [...new Set([...years, currentTrackerYear])].sort((a, b) => b.localeCompare(a));
    const selectedTrackerYear = trackerYear.value || currentTrackerYear;
    trackerYear.innerHTML = trackerYears.map(year => `<option value="${year}">${year}</option>`).join('');
    trackerYear.value = trackerYears.includes(selectedTrackerYear) ? selectedTrackerYear : currentTrackerYear;
  }
}
function sortedCandidateInterviews(item) {
  // Order interviews chronologically so the "last" interview is by interview date.
  return candidateInterviewEntries(item)
    .map((interview, index) => ({ interview, index }))
    .sort((a, b) => String(normalizedDateKey(a.interview.date) || '9999-99-99').localeCompare(String(normalizedDateKey(b.interview.date) || '9999-99-99')) || a.index - b.index)
    .map(entry => entry.interview);
}
function candidateFinalStageFromLastInterview(item) {
  // The candidate's final status is fixed by the latest interview (by date):
  // take that interview's outcome; fall back to the candidate's own stage.
  const interviews = sortedCandidateInterviews(item);
  const last = interviews.at(-1);
  if (last) {
    const outcome = trackerOutcomeStage(item, last);
    if (outcome) return outcome;
  }
  if (['Rejected', 'Offer', 'Offer released', 'Joined'].includes(item.stage)) return item.stage === 'Offer released' ? 'Offer' : item.stage;
  return isShortlistedCandidateStage(item.stage) ? 'Shortlisted' : null;
}
function candidateDetailsMarkup(item) {
  const interviewsSorted = sortedCandidateInterviews(item);
  const finalStage = candidateFinalStageFromLastInterview(item);
  const dateValue = value => value ? formatInterviewDate(value) : '—';
  const field = (label, value, isDate = false) => `<div class="candidate-detail-field"><strong>${escapeHTML(label)}</strong><span>${escapeHTML(isDate ? dateValue(value) : (value || '—'))}</span></div>`;
  const identity = [
    ['Candidate ID', item.referenceCode], ['Name', item.name], ['Email', item.email], ['Phone', item.phone],
    ['Contact details', item.contactDetails], ['Position', item.role], ['Company', item.company], ['Recruiter', item.recruiter], ['Source', item.source]
  ];
  const outcomeDate = interviewsSorted.at(-1)?.date || item.interviewDate;
  const interviews = interviewsSorted.map((interview, index) => `<article class="candidate-interview-detail"><header><strong>Interview ${index + 1}</strong><span>${escapeHTML(dateValue(interview.date))}${interview.time ? ` · ${escapeHTML(formatInterviewTime(interview.time))}` : ''}</span></header><div class="candidate-detail-grid">${[
    ['Company', interview.company || item.company], ['Position', interview.role || item.role], ['Recruiter', interview.recruiter || item.recruiter], ['Mode', interview.mode || item.interviewMode],
    ['Completion', interview.completionStatus || interview.interviewCompletionStatus || item.interviewCompletionStatus], ['Completed on', interview.completedAt, true],
    ['Candidate status', interview.candidateStatus || item.interviewStatus], ['Client status', interview.clientStatus || item.clientStatus],
    ['Final outcome', candidateFinalStatusLabel(trackerOutcomeStage(item, interview))], ['Contact', interview.contactDetails || item.contactDetails], ['Remarks', interview.remarks || item.remarks || item.feedback]
  ].map(([label, value, isDate]) => field(label, value, isDate)).join('')}</div></article>`).join('');
  const history = (item.statusHistory || []).map(event => `<li><time>${escapeHTML(dateValue(event.at || event.date))}</time><span>${escapeHTML(event.fromStage ? `${stageLabel(event.fromStage)} → ${stageLabel(event.stage)}` : stageLabel(event.stage))}</span>${event.recruiter ? `<span>${escapeHTML(event.recruiter)}</span>` : ''}${event.notes ? `<p>${escapeHTML(event.notes)}</p>` : ''}</li>`).join('');
  const milestones = [['Shared', item.sharedDate], ['Shortlisted', item.shortlistedDate], ['Selected', item.selectedDate], ['Offer', item.offeredDate], ['Not shortlisted', item.rejectedDate], ['Joining', item.doj]];
  return `<div class="all-candidate-details"><section class="candidate-detail-section"><header><div><span class="eyebrow">CANDIDATE PROFILE</span><h3>${escapeHTML(item.name || 'Candidate')}</h3></div><span class="candidate-final-status">${escapeHTML(candidateFinalStatusLabel(finalStage))}</span></header><div class="candidate-detail-grid">${identity.map(([label, value]) => field(label, value)).join('')}${field('Added', item.createdAt, true)}${field('Month', item.month)}</div></section><section class="candidate-detail-section"><h4>Latest outcome</h4><div class="candidate-detail-grid">${field('Final status', candidateFinalStatusLabel(finalStage))}${field('Last interview date', outcomeDate, true)}${field('Final call', item.finalCall)}${field('Joining date', item.doj, true)}${field('Current stage', stageLabel(item.stage))}</div></section><section class="candidate-detail-section"><h4>Key dates</h4><div class="candidate-detail-grid">${milestones.map(([label, value]) => field(label, value, true)).join('')}</div></section><section class="candidate-detail-section"><h4>Interview history <span>${interviewsSorted.length}</span></h4>${interviews || '<p class="candidate-detail-empty">No interview history recorded.</p>'}</section><section class="candidate-detail-section"><h4>Feedback and notes</h4><div class="candidate-detail-grid">${field('Interview feedback', item.feedback)}${field('Remarks', item.remarks)}${field('Notes', item.notes)}</div></section>${history ? `<section class="candidate-detail-section"><h4>Status history</h4><ol class="candidate-status-history">${history}</ol></section>` : ''}</div>`;
}
function recruiterReferenceMarkup(name) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return '?';
  const person = recruiterDirectory.find(item => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase());
  return `${person?.referenceCode ? `<span class="ta-reference-code">${escapeHTML(person.referenceCode)}</span><span class="reference-code-separator"> · </span>` : ''}${escapeHTML(cleanName)}`;
}
function candidateReferenceMarkup(candidate) {
  return `${candidate?.referenceCode ? `<span class="ta-reference-code">${escapeHTML(candidate.referenceCode)}</span><span class="reference-code-separator"> · </span>` : ''}${escapeHTML(candidate?.name || '?')}`;
}
function render() {
  const query = $('#search').value.trim().toLowerCase();
  const stage = $('#stageFilter').value;
  const uniqueCandidates = [...new Map(candidates.map(item => [item.id, item])).values()];
  const displayStage = item => candidateFinalStageFromLastInterview(item) || item.stage;
  let visible = uniqueCandidates.filter(item => [item.referenceCode, item.name, item.role, item.email, item.phone, item.source, item.company, item.recruiter, item.contactDetails, item.notes, item.feedback, item.remarks].some(value => String(value || '').toLowerCase().includes(query)) && (!stage || stageLabel(displayStage(item)) === stage || (stage === 'Shortlisted' && isShortlistedCandidateStage(displayStage(item)))) && candidateMatchesDateFilter(item) && candidateMatchesRecruiter(item))
    .sort((a, b) => compareDates(candidateTableDate(a), candidateTableDate(b)) || String(a.name).localeCompare(String(b.name)));
  const interviewCandidates = visible.filter(item => candidateInterviewEntries(item).length > 0);
  renderSectionMetrics('#candidateSectionMetrics', [
    ['Candidates', interviewCandidates.length],
    ['Shortlisted', visible.filter(item => isShortlistedCandidateStage(displayStage(item))).length],
    ['In interview', visible.filter(item => ['Interview', 'Awaiting Feedback'].includes(displayStage(item))).length],
    ['Joined', visible.filter(item => displayStage(item) === 'Joined').length]
  ]);
  const candidateMetric = activeSectionMetrics['#candidateSectionMetrics'];
  if (candidateMetric === 'Candidates') visible = visible.filter(item => candidateInterviewEntries(item).length > 0);
  else if (candidateMetric === 'Shortlisted') visible = visible.filter(item => isShortlistedCandidateStage(displayStage(item)));
  else if (candidateMetric === 'In interview') visible = visible.filter(item => ['Interview', 'Awaiting Feedback'].includes(displayStage(item)));
  else if (candidateMetric === 'Joined') visible = visible.filter(item => displayStage(item) === 'Joined');
  $('#candidateRows').innerHTML = visible.map(item => {
    const rowStage = displayStage(item);
    return `<tr data-id="${escapeHTML(item.id)}">
    <td><input type="checkbox" data-candidate-select="${escapeHTML(item.id)}" aria-label="Select ${escapeHTML(item.name)}"></td>
    <td>${item.referenceCode ? `<span class="ta-reference-code">${escapeHTML(item.referenceCode)}</span><span class="reference-code-separator"> · </span>` : ''}<span class="candidate-name">${escapeHTML(item.name)}</span>${item.email ? `<span class="candidate-email">${escapeHTML(item.email)}</span>` : ''}</td>
    <td>${escapeHTML(item.role)}</td>
    <td>${escapeHTML(item.company || '”?')}</td>
    <td>${recruiterReferenceMarkup(item.recruiter)}</td>
    <td>${escapeHTML(item.source || '”?')}</td>
    <td><label class="sr-only" for="stage-${escapeHTML(item.id)}">Stage for ${escapeHTML(item.name)}</label><select class="stage-select stage-${escapeHTML(stageLabel(rowStage))}" id="stage-${escapeHTML(item.id)}" data-action="stage">${STAGES.map(option => `<option value="${option}" ${rowStage === option ? 'selected' : ''}>${stageLabel(option)}</option>`).join('')}</select></td>
    <td>${displayDate(candidateTableDate(item))}</td>
    <td><div class="row-actions"><button class="action-button" type="button" data-action="details" aria-expanded="false">Details</button><button class="action-button" type="button" data-action="edit">Edit</button><button class="action-button delete" type="button" data-action="delete">Delete</button></div></td>
  </tr><tr class="candidate-details-row" data-details-for="${escapeHTML(item.id)}" hidden><td colspan="9">${candidateDetailsMarkup(item)}</td></tr>`;
  }).join('');
  const isEmpty = uniqueCandidates.length === 0;
  $('#emptyState').hidden = !isEmpty;
  $('#noResults').hidden = isEmpty || visible.length > 0;
  $('#candidateRows').closest('table').hidden = isEmpty || visible.length === 0;
  renderTrackers();
  if ($('#tracker-tabs [data-tab][aria-selected="true"]')?.dataset.tab === 'recruiters') renderRecruiterAnalytics();
}
function refreshTalentReportsInBackground() {
  if (talentReportRefreshTimer) clearTimeout(talentReportRefreshTimer);
  talentReportRefreshTimer = setTimeout(() => {
    talentReportRefreshTimer = null;
    Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]).catch(() => {});
  }, 400);
}
function applyCandidateRecord(saved) {
  if (!saved || !saved.id) return;
  const index = candidates.findIndex(item => item.id === saved.id);
  if (index >= 0) candidates[index] = saved;
  else candidates.unshift(saved);
  renderRecruiterOptions();
  populateYearFilters();
  render();
  refreshTalentReportsInBackground();
}
function applyCandidateDelete(id) {
  const index = candidates.findIndex(item => item.id === id);
  if (index >= 0) candidates.splice(index, 1);
  selectedCandidateIds.delete(id);
  renderRecruiterOptions();
  populateYearFilters();
  render();
  refreshTalentReportsInBackground();
}
function applyCvShareRecord(saved) {
  if (!saved || !saved.id) return;
  const index = cvShares.findIndex(item => item.id === saved.id);
  if (index >= 0) cvShares[index] = saved;
  else cvShares.unshift(saved);
  renderRecruiterOptions();
  populateYearFilters();
  render();
  refreshTalentReportsInBackground();
}
function applyCvShareDelete(id) {
  const index = cvShares.findIndex(item => item.id === id);
  if (index >= 0) cvShares.splice(index, 1);
  selectedCvShareIds.delete(id);
  selectedImportedShareIds.delete(id);
  renderRecruiterOptions();
  populateYearFilters();
  render();
  refreshTalentReportsInBackground();
}
async function loadCandidates() {
  showError('');
  try {
    candidates = await api('/candidates');
    renderRecruiterOptions();
    populateYearFilters();
    const existingIds = new Set(candidates.map(candidate => candidate.id));
    for (const id of selectedCandidateIds) if (!existingIds.has(id)) selectedCandidateIds.delete(id);
    render();
    await Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]);
  } catch (error) {
    showError(error.message);
  }
}
function syncSelectionUI() {
  document.querySelectorAll('[data-candidate-select]').forEach(box => { box.checked = selectedCandidateIds.has(box.dataset.candidateSelect); });
  document.querySelectorAll('[data-select-all]').forEach(box => {
    const rows = [...box.closest('table').querySelectorAll('tbody [data-candidate-select]')];
    const checked = rows.filter(row => selectedCandidateIds.has(row.dataset.candidateSelect)).length;
    box.checked = rows.length > 0 && checked === rows.length;
    box.indeterminate = checked > 0 && checked < rows.length;
  });
  $('#selectedCandidateCount').textContent = selectedCandidateIds.size;
  $('#candidateBulkActions').hidden = selectedCandidateIds.size === 0 || !$('#cvsharesView').hidden;
  const keepSelect = $('#mergeKeepCandidate');
  const selected = candidates.filter(candidate => selectedCandidateIds.has(candidate.id));
  const previousKeep = keepSelect.value;
  keepSelect.innerHTML = selected.map(candidate => `<option value="${escapeHTML(candidate.id)}">${escapeHTML(candidate.referenceCode || candidate.id)} · ${escapeHTML(candidate.name)}</option>`).join('');
  if (selected.some(candidate => candidate.id === previousKeep)) keepSelect.value = previousKeep;
  $('#mergeSelectedCandidates').disabled = selected.length < 2;
  const selectedInterviewRows = [...$('#interviewRows').querySelectorAll('[data-interview-candidate]')]
    .filter(row => selectedCandidateIds.has(row.dataset.interviewCandidate));
  $('#selectedInterviewCount').textContent = selectedInterviewRows.length;
  $('#interviewBulkActions').hidden = selectedInterviewRows.length === 0 || $('#interviewsView').hidden;
}
async function deleteCandidate(candidate) {
  if (!confirm(`Delete ${candidate.name} and all of their interview history? This cannot be undone.`)) return;
  try {
    await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'DELETE');
    applyCandidateDelete(candidate.id);
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
}
function openDialog(candidate, interviewIndex) {
  const form = $('#candidateForm');
  form.reset();
  $('#formError').textContent = '';
  $('#addInterviewRoundField').hidden = !candidate;
  $('#addInterviewRound').checked = false;
  $('#clearInterviewDataField').hidden = !candidate;
  $('#clearInterviewData').checked = false;
  form.dataset.editInterviewIndex = candidate && Number.isInteger(interviewIndex) ? String(interviewIndex) : '';
  $('#candidateId').value = candidate?.id || '';
  $('#dialogTitle').textContent = candidate ? 'Edit candidate' : 'Add candidate';
  $('#saveCandidate').textContent = candidate ? 'Save changes' : 'Save candidate';
  if (candidate) {
      const entries = candidateInterviewEntries(candidate);
      const selectedInterview = Number.isInteger(interviewIndex) ? entries[interviewIndex] : entries.at(-1);
      const interview = selectedInterview || {};
      const interviewValues = {
        recruiter: interview.recruiter, company: interview.company, role: interview.role,
        interviewDate: interview.date, interviewCompletedAt: interview.completedAt || (interview.completionStatus === 'Completed' ? interview.date : ''), interviewMode: interview.mode, interviewTime: interview.time,
        interviewStatus: interview.candidateStatus, interviewCompletionStatus: interview.completionStatus || candidate.interviewCompletionStatus, clientStatus: interview.clientStatus,
        contactDetails: interview.contactDetails, email: interview.email, phone: interview.phone,
        remarks: interview.remarks
      };
      for (const field of ['referenceCode', 'name', 'role', 'stage', 'email', 'phone', 'source', 'notes', 'company', 'recruiter', 'month', 'interviewDate', 'interviewCompletedAt', 'interviewCompletionStatus', 'interviewMode', 'interviewTime', 'interviewStatus', 'clientStatus', 'contactDetails', 'sharedDate', 'shortlistedDate', 'selectedDate', 'offeredDate', 'rejectedDate', 'finalCall', 'doj', 'feedback', 'remarks']) {
      const value = ['company', 'role', 'recruiter', 'email', 'phone'].includes(field)
        ? (interviewValues[field] || candidate[field] || '')
        : (candidate[field] || interviewValues[field] || (field === 'stage' ? 'Screening' : ''));
      // Keep the stage select's stored value canonical (Offer, Rejected, etc.).
      // stageLabel() is display text and can differ from the option value.
      form.elements[field].value = field === 'interviewTime' ? formatInterviewTime(value) : field === 'interviewStatus' ? stageLabel(value) : value;
    }
    const interviewStatus = form.elements.interviewStatus;
    if (interviewStatus.value === '' && interviewValues.interviewStatus) {
      interviewStatus.insertAdjacentHTML('afterbegin', `<option value="${escapeHTML(interviewValues.interviewStatus)}" selected>${escapeHTML(interviewValues.interviewStatus)}</option>`);
    }
  } else {
    form.elements.stage.value = 'Screening';
    if (talentSession?.role === 'recruiter') form.elements.recruiter.value = talentSession.recruiter?.name || '';
  }
  $('#candidateDialog').showModal();
  form.elements.name.focus();
}
$('#addInterviewRound').addEventListener('change', event => {
  if (!event.target.checked) return;
  $('#clearInterviewData').checked = false;
  const form = $('#candidateForm');
  for (const field of ['interviewDate', 'interviewCompletedAt', 'interviewCompletionStatus', 'interviewMode', 'interviewTime', 'interviewStatus', 'clientStatus', 'contactDetails', 'feedback', 'remarks']) {
    if (field === 'interviewCompletionStatus' || field === 'interviewStatus') form.elements[field].value = '';
    else form.elements[field].value = '';
  }
  form.elements.interviewDate.focus();
});
async function submitCandidate(event) {
  event.preventDefault();
  if (busy) return;
  const form = $('#candidateForm');
  const values = Object.fromEntries(new FormData(form).entries());
  const editInterviewIndex = form.dataset.editInterviewIndex === '' ? -1 : Number(form.dataset.editInterviewIndex);
  const editingSpecificInterview = Number.isInteger(editInterviewIndex) && editInterviewIndex >= 0;
  let id = $('#candidateId').value;
  delete values.candidateId;
  if ($('#clearInterviewData').checked) values.clearInterviewData = true;
  if (values.interviewCompletionStatus === 'Completed' && !values.interviewCompletedAt) values.interviewCompletedAt = values.interviewDate || '';
  setBusy(true);
  $('#formError').textContent = '';
  try {
    values.recruiter = talentSession?.role === 'recruiter' ? talentSession.recruiter?.name || '' : await saveRecruiterName(values.recruiter);
    let existing = candidates.find(candidate => candidate.id === id);
    if (!existing) {
      const incomingEmail = String(values.email || '').trim().toLocaleLowerCase();
      const incomingPhone = String(values.phone || '').replace(/\D/g, '').slice(-10);
      const incomingReferenceCode = String(values.referenceCode || '').trim().toLocaleLowerCase();
      const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
      existing = candidates.find(candidate =>
        (incomingReferenceCode && String(candidate.referenceCode || '').trim().toLocaleLowerCase() === incomingReferenceCode)
        || (incomingEmail && String(candidate.email || '').trim().toLocaleLowerCase() === incomingEmail)
        || (incomingPhone.length >= 10 && String(candidate.phone || '').replace(/\D/g, '').slice(-10) === incomingPhone)
        || (!incomingEmail && incomingPhone.length < 10 && !candidate.email && String(candidate.phone || '').replace(/\D/g, '').length < 10
          && normalize(candidate.name) === normalize(values.name) && normalize(candidate.role) === normalize(values.role))
      );
      if (existing) {
        const message = `This candidate already exists as ${existing.referenceCode || existing.name}. Add the entered interview details as a new interview round?`;
        if (!confirm(message)) return;
        id = existing.id;
        values.addInterviewRound = true;
        $('#candidateId').value = id;
      }
    }
    if (existing) {
      const interviewFields = { interviewDate: 'date', interviewCompletedAt: 'completedAt', interviewCompletionStatus: 'completionStatus', interviewMode: 'mode', interviewTime: 'time', interviewStatus: 'candidateStatus', clientStatus: 'clientStatus', contactDetails: 'contactDetails' };
      const entries = candidateInterviewEntries(existing).map(interview => ({ ...interview }));
      const newRound = {
        ...Object.fromEntries(Object.entries(interviewFields).map(([formField, recordField]) => [recordField, values[formField] || ''])),
        recruiter: values.recruiter,
        company: values.company,
        role: values.role,
        email: values.email,
        phone: values.phone,
        remarks: values.remarks
      };
      if (values.addInterviewRound === true || values.addInterviewRound === 'true' || $('#addInterviewRound').checked) {
        values.interviews = [...entries, newRound];
      } else if (entries.length) {
        const targetIndex = editingSpecificInterview && entries[editInterviewIndex] ? editInterviewIndex : entries.length - 1;
        values.interviews = entries.map((interview, index) => index === targetIndex ? { ...interview, ...newRound } : interview);
        if (editingSpecificInterview && editInterviewIndex !== entries.length - 1) delete values.company;
      }
    }
    const savedCandidate = await api(id ? `/candidates/${encodeURIComponent(id)}` : '/candidates', id ? 'PUT' : 'POST', values);
    $('#candidateDialog').close();
    if (!id) {
      $('#search').value = '';
      $('#filterMonth').value = ''; $('#filterDate').value = ''; $('#filterYear').value = '';
      $('#recruiterFilter').value = talentSession?.role === 'recruiter' ? talentSession.recruiter?.name || '' : '';
      $('#stageFilter').value = '';
      persistDateFilters();
      activateTrackerTab('pipeline');
    }
    applyCandidateRecord(savedCandidate);
  } catch (error) {
    $('#formError').textContent = error.message;
  } finally {
    setBusy(false);
  }
}
$('#candidateRows').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const candidate = candidates.find(item => item.id === button.closest('tr').dataset.id);
  if (!candidate) return;
  if (button.dataset.action === 'details') {
    const details = $('#candidateRows').querySelector(`[data-details-for="${CSS.escape(candidate.id)}"]`);
    if (details) details.hidden = !details.hidden;
    button.setAttribute('aria-expanded', String(details && !details.hidden));
    button.textContent = details && !details.hidden ? 'Hide details' : 'Details';
    return;
  }
  if (button.dataset.action === 'edit') openDialog(candidate);
  if (button.dataset.action === 'delete') deleteCandidate(candidate);
});
$('#candidateRows').addEventListener('change', async event => {
  const select = event.target.closest('select[data-action="stage"]');
  if (!select) return;
  const candidate = candidates.find(item => item.id === select.closest('tr').dataset.id);
  if (!candidate) return;
  const previousStage = candidate.stage;
  select.disabled = true;
  try {
    const saved = await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'PUT', { stage: select.value });
    applyCandidateRecord(saved);
  } catch (error) {
    showError(error.message);
    select.value = previousStage;
  } finally {
    if (select.isConnected) select.disabled = false;
  }
});
document.body.addEventListener('change', event => {
  const selectAll = event.target.closest('[data-select-all]');
  if (selectAll) {
    const ids = [...selectAll.closest('table').querySelectorAll('tbody [data-candidate-select]')].map(box => box.dataset.candidateSelect);
    ids.forEach(id => selectAll.checked ? selectedCandidateIds.add(id) : selectedCandidateIds.delete(id));
    syncSelectionUI();
    return;
  }
  const checkbox = event.target.closest('[data-candidate-select]');
  if (!checkbox) return;
  if (checkbox.checked) selectedCandidateIds.add(checkbox.dataset.candidateSelect);
  else selectedCandidateIds.delete(checkbox.dataset.candidateSelect);
  syncSelectionUI();
});
$('#clearCandidateSelection').addEventListener('click', () => { selectedCandidateIds.clear(); syncSelectionUI(); });
$('#mergeSelectedCandidates').addEventListener('click', async event => {
  const ids = [...selectedCandidateIds];
  if (ids.length < 2) return;
  const keepId = $('#mergeKeepCandidate').value;
  const keeper = candidates.find(candidate => candidate.id === keepId);
  const removeCount = ids.length - 1;
  if (!keeper || !confirm(`Combine all selected candidate profiles and interview histories under ${keeper.referenceCode || keeper.name}? The other ${removeCount} record${removeCount === 1 ? '' : 's'} will be removed after their data is combined.`)) return;
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await api(`/candidates/${encodeURIComponent(keepId)}/merge`, 'POST', { sourceIds: ids.filter(id => id !== keepId) });
    ids.filter(id => id !== keepId).forEach(id => {
      const index = candidates.findIndex(candidate => candidate.id === id);
      if (index >= 0) candidates.splice(index, 1);
    });
    const keeperIndex = candidates.findIndex(candidate => candidate.id === keepId);
    if (keeperIndex >= 0 && result.candidate) candidates[keeperIndex] = result.candidate;
    selectedCandidateIds.clear();
    renderRecruiterOptions();
    populateYearFilters();
    render();
    refreshTalentReportsInBackground();
    $('#workspaceMessage').textContent = `Combined ${result.merged} candidate record${result.merged === 1 ? '' : 's'} under ${result.candidate.referenceCode || result.candidate.name}; ${result.interviews} interview rounds are now together.`;
    $('#workspaceMessage').hidden = false;
  } catch (error) {
    $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false;
  } finally { button.disabled = false; syncSelectionUI(); }
});
$('#updateSelectedInterviewCompletion').addEventListener('click', async event => {
  const button = event.currentTarget;
  const message = $('#interviewBulkMessage');
  button.disabled = true;
  message.hidden = false;
  try {
    const completionStatus = $('#bulkInterviewCompletion').value;
    const completedAt = $('#bulkInterviewCompletedAt').value;
    const clearCompletedAt = $('#clearBulkInterviewCompletedAt').checked;
    if (completionStatus === '__unchanged' && !completedAt && !clearCompletedAt) {
      message.textContent = 'Choose a completion status or actual date to update.';
      return;
    }
    const selectedRows = [...$('#interviewRows').querySelectorAll('[data-interview-candidate]')]
      .filter(row => selectedCandidateIds.has(row.dataset.interviewCandidate));
    const updates = new Map();
    for (const row of selectedRows) {
      const id = row.dataset.interviewCandidate;
      const candidate = candidates.find(item => item.id === id);
      const index = Number(row.dataset.interviewIndex);
      if (!candidate || !Number.isInteger(index)) continue;
      if (!updates.has(id)) updates.set(id, { candidate, rounds: [] });
      const update = updates.get(id);
      const interview = candidateInterviewEntries(candidate)[index];
      if (!interview) continue;
      const round = { index };
      if (completionStatus !== '__unchanged') {
        round.completionStatus = completionStatus;
        if (completionStatus === 'Completed' && !interview.completedAt && !completedAt && !clearCompletedAt) {
          round.completedAt = interview.date || candidate.interviewDate || '';
        }
      }
      if (completedAt) round.completedAt = completedAt;
      else if (clearCompletedAt) round.completedAt = '';
      update.rounds.push(round);
    }
    const updateEntries = [...updates.values()];
    if (!updateEntries.length) {
      message.textContent = 'Select one or more interview rounds first.';
      return;
    }
    const updatesPayload = updateEntries.map(({ candidate, rounds }) => ({ id: candidate.id, rounds }));
    const roundCount = updatesPayload.reduce((total, update) => total + update.rounds.length, 0);
    message.textContent = `Updating ${roundCount} interview rounds…`;
    const result = await api('/candidates/bulk-interview-update', 'POST', { updates: updatesPayload });
    updateEntries.forEach(({ candidate, rounds }) => {
      selectedCandidateIds.delete(candidate.id);
      const entries = candidate.interviews?.length ? candidate.interviews : [];
      rounds.forEach(round => {
        if (entries[round.index]) Object.assign(entries[round.index], Object.fromEntries(Object.entries(round).filter(([field]) => field !== 'index')));
      });
    });
    $('#bulkInterviewCompletion').value = '__unchanged';
    $('#bulkInterviewCompletedAt').value = '';
    $('#clearBulkInterviewCompletedAt').checked = false;
    message.textContent = `Updated ${result.updatedRounds} interview round${result.updatedRounds === 1 ? '' : 's'}; refreshing the tracker…`;
    render();
    refreshTalentReportsInBackground();
    message.textContent = `Updated completion details for ${result.updatedRounds} interview round${result.updatedRounds === 1 ? '' : 's'} across ${result.updatedCandidates} candidate${result.updatedCandidates === 1 ? '' : 's'}.`;
  } catch (error) {
    message.textContent = `Could not update interview completion: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});
$('#bulkCandidateStage').innerHTML = STAGES.map(stage => `<option value="${escapeHTML(stage)}">${escapeHTML(stageLabel(stage))}</option>`).join('');
$('#updateSelectedCandidateStage').addEventListener('click', async event => {
  const ids = [...selectedCandidateIds]; if (!ids.length) return;
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await api('/candidates/bulk-update', 'POST', { ids, stage: $('#bulkCandidateStage').value });
    const nextStage = $('#bulkCandidateStage').value;
    const timestamp = new Date().toISOString();
    ids.forEach(id => {
      const candidate = candidates.find(item => item.id === id);
      if (!candidate) return;
      candidate.statusHistory ||= [];
      if (candidate.stage !== nextStage) {
        candidate.statusHistory.push({ fromStage: candidate.stage, stage: nextStage, at: timestamp });
        candidate.statusHistory = candidate.statusHistory.slice(-100);
        candidate.stage = nextStage;
        candidate.updatedAt = timestamp;
      }
    });
    selectedCandidateIds.clear();
    render();
    refreshTalentReportsInBackground();
    $('#workspaceMessage').textContent = `Updated status for ${result.updated} candidate${result.updated === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  finally { button.disabled = false; }
});
$('#deleteSelectedCandidates').addEventListener('click', async () => {
  const ids = [...selectedCandidateIds];
  if (!ids.length || !confirm(`Delete ${ids.length} selected candidate${ids.length === 1 ? '' : 's'} and all linked interview history? This cannot be undone.`)) return;
  const button = $('#deleteSelectedCandidates'); button.disabled = true; button.textContent = 'Deleting…';
  try {
    const result = await api('/candidates', 'DELETE', { ids });
    ids.forEach(id => {
      const index = candidates.findIndex(candidate => candidate.id === id);
      if (index >= 0) candidates.splice(index, 1);
    });
    selectedCandidateIds.clear();
    $('#workspaceMessage').textContent = `Deleted ${result.deleted} candidate${result.deleted === 1 ? '' : 's'}.`;
    $('#workspaceMessage').hidden = false;
    renderRecruiterOptions();
    populateYearFilters();
    render();
    refreshTalentReportsInBackground();
  } catch (error) {
    $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false;
  } finally { button.disabled = false; button.textContent = 'Delete selected'; syncSelectionUI(); }
});
$('#candidateForm').addEventListener('submit', submitCandidate);
$('#lookupCandidateId').addEventListener('click', () => {
  const code = $('#search').value.trim().toLocaleLowerCase();
  const candidate = candidates.find(item => String(item.referenceCode || '').trim().toLocaleLowerCase() === code);
  if (!candidate) {
    $('#statusMessage').textContent = 'Enter an exact Unique ID, such as RH-C0273, to open the full candidate data.';
    $('#statusMessage').hidden = false;
    return;
  }
  $('#stageFilter').value = '';
  $('#filterMonth').value = ''; $('#filterDate').value = ''; $('#filterYear').value = ''; $('#recruiterFilter').value = '';
  activeSectionMetrics['#candidateSectionMetrics'] = '';
  persistDateFilters();
  render();
  const details = $('#candidateRows').querySelector(`[data-details-for="${CSS.escape(candidate.id)}"]`);
  const button = $('#candidateRows').querySelector(`tr[data-id="${CSS.escape(candidate.id)}"] [data-action="details"]`);
  if (details) details.hidden = false;
  if (button) { button.textContent = 'Hide details'; button.setAttribute('aria-expanded', 'true'); }
  details?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('#addCandidate').addEventListener('click', () => openDialog());
$('#emptyAdd').addEventListener('click', () => openDialog());
$('#addCvShare').addEventListener('click', () => openCvShareDialog());
$('#pasteCvShares').addEventListener('click', () => { $('#pasteCvSharesError').textContent = ''; $('#pasteCvSharesDialog').showModal(); $('#pasteCvSharesText').focus(); });
$('#pasteCvSharesForm').addEventListener('submit', importPastedCvShares);
$('#closePasteCvShares').addEventListener('click', () => $('#pasteCvSharesDialog').close());
$('#cancelPasteCvShares').addEventListener('click', () => $('#pasteCvSharesDialog').close());
$('#cvShareForm').addEventListener('submit', submitCvShare);
$('#closeCvShareDialog').addEventListener('click', () => $('#cvShareDialog').close());
$('#cancelCvShareDialog').addEventListener('click', () => $('#cvShareDialog').close());
$('#cvShareRows').addEventListener('click', async event => {
  const edit = event.target.closest('[data-edit-cv-share]'), remove = event.target.closest('[data-delete-cv-share]');
  if (edit) { const share = cvShares.find(item => item.id === edit.dataset.editCvShare); if (share) openCvShareDialog(share); return; }
  if (!remove) return;
  const share = cvShares.find(item => item.id === remove.dataset.deleteCvShare); if (!share || !confirm(`Delete the CV share for ${share.candidateName}?`)) return;
  try { await api(`/ta-cv-shares/${encodeURIComponent(share.id)}`, 'DELETE'); applyCvShareDelete(share.id); }
  catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
});
$('#cvShareRows').addEventListener('change', async event => {
  const stageSelect = event.target.closest('[data-cv-share-stage]');
  if (stageSelect) {
    const share = cvShares.find(item => item.id === stageSelect.dataset.cvShareStage);
    if (!share) return;
    const previousStage = String(share.cvStage || '').trim();
    const nextStage = stageSelect.value;
    if (nextStage === previousStage) return;
    share.cvStage = nextStage;
    share.updatedAt = new Date().toISOString();
    renderCvShares();
    try {
      Object.assign(share, await api(`/ta-cv-shares/${encodeURIComponent(share.id)}`, 'PUT', { cvStage: nextStage }));
      refreshTalentReportsInBackground();
      $('#workspaceMessage').textContent = 'CV stage updated.';
      $('#workspaceMessage').hidden = false;
    } catch (error) {
      stageSelect.value = previousStage;
      $('#workspaceMessage').textContent = error.message;
      $('#workspaceMessage').hidden = false;
    } finally {
      stageSelect.removeAttribute('aria-busy');
    }
    return;
  }
  const box = event.target.closest('[data-cv-share-select]'); if (!box) return;
  if (box.checked) selectedCvShareIds.add(box.dataset.cvShareSelect); else selectedCvShareIds.delete(box.dataset.cvShareSelect);
  renderCvShares();
});
$('#cvShareStageFilter').addEventListener('change', () => { cvSharePage = 0; renderCvShares(); });
$('#selectAllCvShares').addEventListener('change', event => {
  visibleCvSharePageIds.forEach(id => event.target.checked ? selectedCvShareIds.add(id) : selectedCvShareIds.delete(id));
  renderCvShares();
});
$('#cvSharePrevPage').addEventListener('click', () => { cvSharePage = Math.max(0, cvSharePage - 1); renderCvShares(); });
$('#cvShareNextPage').addEventListener('click', () => { cvSharePage++; renderCvShares(); });
$('#clearCvShareSelection').addEventListener('click', () => { selectedCvShareIds.clear(); renderCvShares(); });
$('#quickAddCvShare').addEventListener('click', () => {
  document.querySelector('[data-tab="cvshares"]').click();
  $('#addCvShare').click();
});
$('#quickImportCvShares').addEventListener('click', () => {
  document.querySelector('[data-tab="cvshares"]').click();
  document.querySelector('[data-tracker-import="cvshares"]').click();
});
$('#quickPasteCvShares').addEventListener('click', () => {
  document.querySelector('[data-tab="cvshares"]').click();
  $('#pasteCvShares').click();
});
$('#bulkCvShareStage').innerHTML = ['', ...CV_SHARE_STAGE_OPTIONS].map(stage => `<option value="${escapeHTML(stage)}">${escapeHTML(stage || 'Not set')}</option>`).join('');
$('#updateSelectedCvShareStage').addEventListener('click', async event => {
  const ids = [...selectedCvShareIds]; if (!ids.length) return;
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await api('/ta-cv-shares/bulk-update', 'POST', { ids, cvStage: $('#bulkCvShareStage').value });
    const nextStage = $('#bulkCvShareStage').value;
    ids.forEach(id => {
      const share = cvShares.find(item => item.id === id);
      if (share) share.cvStage = nextStage;
    });
    selectedCvShareIds.clear();
    renderCvShares();
    refreshTalentReportsInBackground();
    $('#workspaceMessage').textContent = `Updated CV stage for ${result.updated} share${result.updated === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  finally { button.disabled = false; }
});
$('#deleteSelectedCvShares').addEventListener('click', async event => {
  const ids = [...selectedCvShareIds]; if (!ids.length || !confirm(`Delete ${ids.length} selected CV share${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await api('/ta-cv-shares/bulk-delete', 'POST', { ids });
    ids.forEach(id => {
      const index = cvShares.findIndex(share => share.id === id);
      if (index >= 0) cvShares.splice(index, 1);
    });
    selectedCvShareIds.clear();
    renderCvShares();
    refreshTalentReportsInBackground();
    $('#workspaceMessage').textContent = `Deleted ${result.deleted} CV share${result.deleted === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  finally { button.disabled = false; }
});
$('#importedShareRows').addEventListener('click', async event => {
  const edit = event.target.closest('[data-edit-imported-share]'), remove = event.target.closest('[data-delete-imported-share]');
  if (edit) { const share = cvShares.find(item => item.id === edit.dataset.editImportedShare); if (share) openCvShareDialog(share); return; }
  if (!remove) return;
  const share = cvShares.find(item => item.id === remove.dataset.deleteImportedShare);
  if (!share || !confirm(`Delete the imported CV share for ${share.candidateName}? This also removes it from CV Shared.`)) return;
  try { await api(`/ta-cv-shares/${encodeURIComponent(share.id)}`, 'DELETE'); applyCvShareDelete(share.id); }
  catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
});
$('#importedShareRows').addEventListener('change', event => {
  const checkbox = event.target.closest('[data-imported-share-select]'); if (!checkbox) return;
  if (checkbox.checked) selectedImportedShareIds.add(checkbox.dataset.importedShareSelect); else selectedImportedShareIds.delete(checkbox.dataset.importedShareSelect);
  renderImportedShareHistory();
});
$('#selectAllImportedShares').addEventListener('change', event => {
  visibleImportedSharePageIds.forEach(id => event.target.checked ? selectedImportedShareIds.add(id) : selectedImportedShareIds.delete(id));
  renderImportedShareHistory();
});
$('#importedSharePrevPage').addEventListener('click', () => { importedSharePage = Math.max(0, importedSharePage - 1); renderImportedShareHistory(); });
$('#importedShareNextPage').addEventListener('click', () => { importedSharePage++; renderImportedShareHistory(); });
$('#deleteSelectedImportedShares').addEventListener('click', async event => {
  const ids = [...selectedImportedShareIds];
  if (!ids.length || !confirm(`Delete ${ids.length} selected imported CV share row${ids.length === 1 ? '' : 's'} from the live CV Shared tracker? This cannot be undone.`)) return;
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await api('/ta-cv-shares/bulk-delete', 'POST', { ids });
    selectedImportedShareIds.clear(); await loadCvShares();
    $('#workspaceMessage').textContent = `Deleted ${result.deleted} imported CV share row${result.deleted === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  finally { button.disabled = false; }
});
$('#historyAddRecruiter').addEventListener('click', async () => {
  const name = prompt('Recruiter / TA name');
  if (!name?.trim()) return;
  try { const saved = await saveRecruiterName(name); $('#importedShareRecruiter').value = saved; }
  catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
});
$('#assignImportedShareRecruiter').addEventListener('click', async event => {
  const typed = $('#importedShareRecruiter').value.trim(), ids = [...selectedImportedShareIds];
  if (!typed || !ids.length) { $('#workspaceMessage').textContent = 'Select imported rows and enter a recruiter name.'; $('#workspaceMessage').hidden = false; return; }
  const button = event.currentTarget; button.disabled = true;
  try {
    const recruiter = await saveRecruiterName(typed);
    const result = await api('/ta-cv-shares/bulk-update', 'POST', { ids, recruiter });
    selectedImportedShareIds.clear();
    $('#workspaceMessage').textContent = `Assigned ${recruiter} to ${result.updated} imported CV share row${result.updated === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false;
    await loadCvShares();
  } catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  finally { button.disabled = false; }
});
$('#historicalImportReports').addEventListener('change', event => {
  const checkbox = event.target.closest('[data-import-archive-select]'); if (!checkbox) return;
  if (checkbox.checked) selectedImportArchiveIds.add(checkbox.dataset.importArchiveSelect); else selectedImportArchiveIds.delete(checkbox.dataset.importArchiveSelect);
  loadImportReports();
});
$('#selectAllImportArchives').addEventListener('change', event => {
  importReports.forEach(item => event.target.checked ? selectedImportArchiveIds.add(item.id) : selectedImportArchiveIds.delete(item.id));
  loadImportReports();
});
$('#clearImportArchiveSelection').addEventListener('click', () => { selectedImportArchiveIds.clear(); loadImportReports(); });
$('#historicalImportReports').addEventListener('click', async event => {
  const rename = event.target.closest('[data-edit-import-archive]'), remove = event.target.closest('[data-delete-import-archive]');
  if (rename) {
    const item = importReports.find(report => report.id === rename.dataset.editImportArchive); if (!item) return;
    const sourceName = prompt('Edit archive name', item.sourceName); if (!sourceName?.trim() || sourceName.trim() === item.sourceName) return;
    try { await api(`/ta-imports/${encodeURIComponent(item.id)}`, 'PUT', { sourceName: sourceName.trim() }); await loadImportReports(); }
    catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
    return;
  }
  if (remove) {
    const item = importReports.find(report => report.id === remove.dataset.deleteImportArchive); if (!item || !confirm(`Delete the archived workbook "${item.sourceName}"? Imported tracker rows will remain in their trackers.`)) return;
    try { await api(`/ta-imports/${encodeURIComponent(item.id)}`, 'DELETE'); selectedImportArchiveIds.delete(item.id); await loadImportReports(); }
    catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
  }
});
$('#deleteSelectedImportArchives').addEventListener('click', async () => {
  const ids = [...selectedImportArchiveIds];
  if (!ids.length || !confirm(`Delete ${ids.length} archived workbook${ids.length === 1 ? '' : 's'}? Imported tracker rows will remain.`)) return;
  try { const result = await api('/ta-imports', 'DELETE', { ids }); selectedImportArchiveIds.clear(); await loadImportReports(); $('#workspaceMessage').textContent = `Deleted ${result.deleted} workbook archive${result.deleted === 1 ? '' : 's'}.`; $('#workspaceMessage').hidden = false; }
  catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
});
$('#refreshImportHistory').addEventListener('click', async () => { await Promise.all([loadImportReports(), loadCvShares()]); });
$('#search').addEventListener('input', debounce(render));
$('#stageFilter').addEventListener('change', render);
function persistDateFilters() {
  saveTalentViewState({ month: $('#filterMonth').value, date: $('#filterDate').value, year: $('#filterYear').value, recruiter: $('#recruiterFilter').value, sort: $('#dateSort').value, misCompany: $('#misCompanyFilter').value });
}
function persistTrackerViewState() {
  saveTalentViewState({
    trackerPeriod,
    trackerWeekStart: $('#trackerWeekStart').value,
    trackerMonth: $('#trackerMonth').value,
    trackerYear: $('#trackerYear').value,
    trackerRecruiter: $('#trackerRecruiterFilter').value,
    trackerCompany: $('#trackerCompanyFilter').value,
    trackerMetric: activeTrackerMetric
  });
}
['filterMonth', 'filterDate', 'filterYear', 'recruiterFilter', 'dateSort'].forEach(id => $(`#${id}`).addEventListener('change', () => {
  if (id === 'filterDate' && $('#filterDate').value) {
    const [year, month] = $('#filterDate').value.split('-');
    $('#filterMonth').value = month;
    if (![...$('#filterYear').options].some(option => option.value === year)) $('#filterYear').insertAdjacentHTML('beforeend', `<option value="${year}">${year}</option>`);
    $('#filterYear').value = year;
  } else if ((id === 'filterMonth' || id === 'filterYear') && (id === 'filterYear' || $('#filterMonth').value)) {
    $('#filterDate').value = '';
  }
  cvSharePage = 0; persistDateFilters(); render(); renderWeekly(); loadRecruitmentMis(); loadRecruitmentTracker();
}));
$('#clearDateFilters').addEventListener('click', () => {
  $('#filterMonth').value = ''; $('#filterDate').value = ''; $('#filterYear').value = ''; $('#recruiterFilter').value = ''; $('#dateSort').value = 'newest';
  $('#trackerRecruiterFilter').value = ''; $('#misRecruiterFilter').value = ''; $('#trackerCompanyFilter').value = ''; $('#misCompanyFilter').value = '';
  cvSharePage = 0; persistDateFilters(); persistTrackerViewState(); render(); renderWeekly(); loadRecruitmentMis(); loadRecruitmentTracker();
});
$('#closeDialog').addEventListener('click', () => $('#candidateDialog').close());
$('#cancelDialog').addEventListener('click', () => $('#candidateDialog').close());
$('#logout').addEventListener('click', async () => {
  try {
    await api('/auth/logout', 'POST', {});
    location.replace('/');
  } catch (error) {
    showError(error.message);
  }
});

const trackerSearch = name => document.querySelector(`[data-search="${name}"]`)?.value.trim().toLowerCase() || '';
const candidateMatch = (candidate, query) => {
  const recruiter = recruiterDirectory.find(item => item.name.toLocaleLowerCase() === String(candidate.recruiter || '').toLocaleLowerCase());
  return [candidate.referenceCode, candidate.name, candidate.company, candidate.role, candidate.recruiter, recruiter?.referenceCode, stageLabel(candidate.stage), candidate.feedback, candidate.remarks].some(value => String(value || '').toLowerCase().includes(query));
};
const td = value => `<td>${escapeHTML(value || '?')}</td>`;
const stageSelect = candidate => {
  const selectedStage = candidate.stage;
  return `<select class="stage-select" data-candidate-stage="${escapeHTML(candidate.id)}" aria-label="Status for ${escapeHTML(candidate.name)}">${STAGES.map(stage => `<option value="${stage}" ${stage === selectedStage ? 'selected' : ''}>${stageLabel(stage)}</option>`).join('')}</select>`;
};
const interviewContact = (interview, candidate) => {
  const details = String(interview.contactDetails || '').trim();
  const supplemental = [interview.email || candidate.email, interview.phone || candidate.phone]
    .map(value => String(value || '').trim()).filter(value => value && !details.toLowerCase().includes(value.toLowerCase()));
  return [details, ...new Set(supplemental)].filter(Boolean).join(' · ');
};
function candidateInterviewEntries(candidate) {
  if (candidate.interviews?.length) return candidate.interviews;
  const legacy = {
    date: candidate.interviewDate, company: candidate.company, role: candidate.role, recruiter: candidate.recruiter,
    mode: candidate.interviewMode, time: candidate.interviewTime, candidateStatus: candidate.interviewStatus,
    clientStatus: candidate.clientStatus, email: candidate.email, phone: candidate.phone,
    contactDetails: candidate.contactDetails, remarks: candidate.remarks || candidate.feedback,
    completionStatus: candidate.interviewCompletionStatus,
    ...(candidate.interviewCompletedAt !== undefined ? { completedAt: candidate.interviewCompletedAt } : {})
  };
  return candidate.stage === 'Interview' || [legacy.date, legacy.mode, legacy.time, legacy.candidateStatus, legacy.clientStatus, legacy.completionStatus, legacy.completedAt, legacy.remarks].some(Boolean) ? [legacy] : [];
}
function interviewStatus(entry) {
  return String(entry.completionStatus || entry.interviewCompletionStatus || '').trim().toLocaleLowerCase();
}
function trackerOutcomeStage(candidate, interview) {
  const candidateStatus = String(interview.candidateStatus || candidate.interviewStatus || '').trim().toLocaleLowerCase();
  if (/candidate\s+withdraw|withdrawn\s+by\s+client|\bwithdrawn\b/.test(candidateStatus)) return 'Withdrawn';
  if (/black.?list/.test(candidateStatus)) return 'Blacklisted';
  if (/\bdrop(?:ped)?\b/.test(candidateStatus)) return 'Dropped';
  if (/\bon\s+hold\b|^hold$/.test(candidateStatus)) return 'On hold';
  if (/resched/.test(candidateStatus)) return 'Rescheduled';
  if (/position closed/.test(candidateStatus)) return 'Position Closed';
  if (/await.*feedback/.test(candidateStatus)) return 'Awaiting Feedback';
  if (/not\s+short.?list|reject|declin|not selected|not offered|not joined|no[\s-]*show/.test(candidateStatus)) return 'Rejected';
  if (/\boffer(?:ed|s)?\b|\bjoined\b|\bhired\b/.test(candidateStatus)) return 'Offer';
  if (/short.?list|\bselected\b/.test(candidateStatus)) return 'Shortlisted';
  const status = [
    candidateStatus,
    interview.clientStatus || candidate.clientStatus,
    interview.finalCall || candidate.finalCall
  ].filter(Boolean).join(' ').toLocaleLowerCase();
  if (/position closed/.test(status)) return 'Position Closed';
  if (/candidate\s+withdraw|withdrawn\s+by\s+client|\bwithdrawn\b/.test(status)) return 'Withdrawn';
  if (/black.?list/.test(status)) return 'Blacklisted';
  if (/\bdrop(?:ped)?\b/.test(status)) return 'Dropped';
  if (/\bon\s+hold\b|^hold$/.test(status)) return 'On hold';
  if (/resched/.test(status)) return 'Rescheduled';
  if (/not\s+short.?list|reject|declin|not selected|not offered|not joined|no[\s-]*show/.test(status)) return 'Rejected';
  if (/\boffer(?:ed|s)?\b|\bjoined\b|\bhired\b/.test(status)) return 'Offer';
  if (/short.?list|\bselected\b/.test(status)) return 'Shortlisted';
  if (candidate.stage === 'Position Closed') return 'Position Closed';
  if (['Withdrawn', 'Blacklisted', 'Dropped', 'On hold'].includes(candidate.stage)) return candidate.stage;
  if (['Rejected', 'Not shortlisted'].includes(candidate.stage)) return 'Rejected';
  if (['Offer', 'Offer released', 'Joined'].includes(candidate.stage)) return 'Offer';
  return isShortlistedCandidateStage(candidate.stage) ? 'Shortlisted' : null;
}
function latestInterviewOutcome(candidate) {
  const entries = candidateInterviewEntries(candidate);
  const latest = entries.map((entry, index) => ({ entry, index, date: normalizedDateKey(entry.date || candidate.interviewDate) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index).at(-1);
  return latest ? trackerOutcomeStage(candidate, latest.entry) : trackerOutcomeStage(candidate, {});
}
function candidateFinalStatusLabel(stage) {
  const labels = { Shortlisted: 'Interview Shortlisted', Offer: 'Selected / Offered' };
  return stage ? (labels[stage] || stage) : 'In Progress';
}
function isUpcomingInterview(candidate, entry, today = localDateKey(new Date())) {
  const date = normalizedDateKey(entry.date || candidate.interviewDate);
  return Boolean(date && date >= today && !['completed', 'cancelled', 'no-show'].includes(interviewStatus(entry)));
}
function isCompletedInterview(candidate, entry, today = localDateKey(new Date())) {
  const date = normalizedDateKey(entry.completedAt !== undefined ? entry.completedAt : entry.date || candidate.interviewDate);
  return interviewStatus(entry) === 'completed' && Boolean(date && date <= today);
}
function interviewCompletionSelect(candidate, interview, index) {
  const value = interview.completionStatus || interview.interviewCompletionStatus || '';
  const statuses = [['', 'Not confirmed'], ['Scheduled', 'Scheduled'], ['Rescheduled', 'Rescheduled'], ['Completed', 'Completed'], ['Cancelled', 'Cancelled'], ['No-show', 'No-show']];
  if (value && !statuses.some(([status]) => status === value)) statuses.push([value, value]);
  return `<select class="interview-completion-select" data-interview-completion="${escapeHTML(candidate.id)}" data-interview-index="${index}" aria-label="Interview completion for ${escapeHTML(candidate.name)}">${statuses.map(([status, label]) => `<option value="${escapeHTML(status)}" ${value === status ? 'selected' : ''}>${escapeHTML(label)}</option>`).join('')}</select>`;
}
function interviewCandidateStatusSelect(candidate, interview, index) {
  const value = interview.candidateStatus || candidate.interviewStatus || '';
  const statuses = ['Shortlisted', 'Not Shortlisted', 'Rejected', 'Shortlisted for PI', 'Shortlisted for TI', 'Rescheduled', 'On Hold', 'Candidate Withdrawn', 'Withdrawn by Client', 'Blacklisted', 'No Show', 'Awaiting Feedback', 'Offered', 'Joined', 'Position Closed'];
  const trimmed = value.trim();
  const matches = status => status.toLocaleLowerCase() === trimmed.toLocaleLowerCase();
  if (trimmed && !statuses.some(matches)) statuses.push(trimmed);
  return `<select class="interview-candidate-status-select" data-interview-candidate-status="${escapeHTML(candidate.id)}" data-interview-index="${index}" aria-label="Candidate status for ${escapeHTML(candidate.name)}" title="${escapeHTML(value ? stageLabel(value) : 'Select status')}"><option value="" disabled ${!trimmed ? 'selected' : ''}>Select status</option>${statuses.map(status => `<option value="${escapeHTML(status)}" ${matches(status) ? 'selected' : ''}>${escapeHTML(status)}</option>`).join('')}</select>`;
}
function interviewCompletionDateInput(candidate, interview, index) {
  const completionStatus = interview.completionStatus || interview.interviewCompletionStatus || '';
  const date = interview.completedAt !== undefined ? interview.completedAt : completionStatus === 'Completed' ? interview.date || candidate.interviewDate : '';
  return `<input class="interview-completed-date" type="date" data-interview-completed-at="${escapeHTML(candidate.id)}" data-interview-index="${index}" aria-label="Actual completion date for ${escapeHTML(candidate.name)}" value="${escapeHTML(date || '')}" ${completionStatus === 'Completed' ? '' : 'disabled'}>`;
}
function recruiterIdentity(record, nameField = 'candidateName') {
  const email = String(record.email || '').trim().toLowerCase();
  const phone = String(record.phone || '').replace(/\D/g, '').slice(-10);
  return email ? `email:${email}` : phone ? `phone:${phone}` : `name:${String(record[nameField] || record.name || '').trim().toLowerCase()}|${String(record.role || record.profile || '').trim().toLowerCase()}|${String(record.company || '').trim().toLowerCase()}`;
}
function recruiterSaturdayTarget(date) {
  if (date.getDay() !== 6) return 4;
  const saturdayNumber = Math.ceil(date.getDate() / 7);
  return [2, 4].includes(saturdayNumber) ? 0 : 2;
}
function renderRecruiterWeekly(recruiters) {
  const root = $('#recruiterWeeklyAnalytics');
  if (!root) return;
  if (!recruiters.length) { root.innerHTML = '<p class="empty-state compact">Recruiter weekly totals will appear when recruiter records are available.</p>'; return; }
  const input = $('#recruiterWeekStart');
  if (!input.value) input.value = localDateKey(mondayFor(new Date()));
  const [year, month, day] = input.value.split('-').map(Number);
  const monday = new Date(year, month - 1, day);
  if (Number.isNaN(monday.getTime())) { root.innerHTML = '<p class="empty-state compact">Choose a valid Monday to view weekly recruiter data.</p>'; return; }
  const days = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(monday); date.setDate(date.getDate() + index);
    const key = localDateKey(date), included = dateFilterMatch(key);
    return { date, key, included, target: included ? recruiterSaturdayTarget(date) : 0 };
  });
  const normalize = value => String(value || '').trim().toLocaleLowerCase();
  const sameRecruiter = (value, name) => normalize(value) === normalize(name);
  const countsFor = recruiter => {
    const metrics = days.map(() => ({ shares: 0, cvStages: {}, shortlisted: new Set(), interviews: 0, offers: new Set(), joins: new Set(), rejected: new Set() }));
    const periodCandidates = { shortlisted: new Set(), offers: new Set(), joins: new Set(), rejected: new Set() };
    cvShares.forEach(share => {
      const date = cvShareDate(share), index = days.findIndex(item => item.included && item.key === date);
      if (index >= 0 && sameRecruiter(share.recruiter, recruiter)) {
        metrics[index].shares++;
        const stage = cvShareStage(share);
        metrics[index].cvStages[stage] = (metrics[index].cvStages[stage] || 0) + 1;
      }
    });
    candidates.forEach(candidate => {
      const events = candidateEvents(candidate);
      events.forEach(event => {
        const index = days.findIndex(item => item.included && item.key === normalizedDateKey(event.at || event.date));
        if (index < 0 || !sameRecruiter(event.recruiter || candidate.recruiter, recruiter)) return;
        if (event.stage === 'Shortlisted') { metrics[index].shortlisted.add(candidate.id); periodCandidates.shortlisted.add(candidate.id); }
        if (['Offer', 'Selected'].includes(event.stage)) { metrics[index].offers.add(candidate.id); periodCandidates.offers.add(candidate.id); }
        if (event.stage === 'Joined') { metrics[index].joins.add(candidate.id); periodCandidates.joins.add(candidate.id); }
        if (event.stage === 'Rejected') { metrics[index].rejected.add(candidate.id); periodCandidates.rejected.add(candidate.id); }
      });
      const legacy = candidate.interviewDate || candidate.interviewMode || candidate.interviewStatus || candidate.company || candidate.role
        ? [{ date: candidate.interviewDate, recruiter: candidate.recruiter, candidateStatus: candidate.interviewStatus, clientStatus: candidate.clientStatus, finalCall: candidate.finalCall }]
        : [];
      (candidate.interviews?.length ? candidate.interviews : legacy).forEach(interview => {
        const index = days.findIndex(item => item.included && item.key === normalizedDateKey(interview.date || candidate.interviewDate));
        if (index < 0 || !sameRecruiter(interview.recruiter || candidate.recruiter, recruiter)) return;
        if (days[index].key <= localDateKey(new Date())) metrics[index].interviews++;
      });
    });
    return metrics.map((item, index) => ({ ...item, shortlisted: item.shortlisted.size, offers: item.offers.size, joins: item.joins.size, rejected: item.rejected.size, target: days[index].target, periodCandidates }));
  };
  const labels = [['CV profiles shared', 'shares'], ['Candidates shortlisted', 'shortlisted'], ['Interviews conducted', 'interviews'], ['Offers / closures', 'offers'], ['Candidates joined', 'joins'], ['Candidates not shortlisted', 'rejected']];
  const metricValue = (item, key) => key.startsWith('cvStage:') ? item.cvStages[key.slice(8)] || 0 : item[key];
  root.innerHTML = recruiters.map(recruiter => {
    const values = countsFor(recruiter.name);
    const stageLabels = CV_SHARE_STAGE_REPORT_OPTIONS
      .filter(stage => cvShares.some(share => sameRecruiter(share.recruiter, recruiter.name) && cvShareStage(share) === stage && days.some(item => item.included && item.key === cvShareDate(share))))
      .map(stage => [`CV stage · ${stage}`, `cvStage:${stage}`]);
    const reportLabels = [...labels, ...stageLabels];
    const total = Object.fromEntries(reportLabels.map(([, key]) => [key, values.reduce((sum, item) => sum + metricValue(item, key), 0)]));
    const weeklyTarget = values.reduce((sum, item) => sum + item.target, 0);
    for (const key of ['shortlisted', 'offers', 'joins', 'rejected']) total[key] = values[0]?.periodCandidates[key].size || 0;
    const rows = reportLabels.map(([label, key]) => {
      const cells = values.map((item, index) => {
        if (key.startsWith('cvStage:')) return `<td>${metricValue(item, key)}</td>`;
        if (key !== 'shares') return `<td>${item[key]}</td>`;
        if (!days[index].included) return '<td><strong class="recruiter-day-count">0</strong><small>Outside filter</small></td>';
        const target = item.target;
        const state = target === 0 ? 'off' : item.shares >= target ? 'met' : '';
        return `<td><strong class="recruiter-day-count ${state}">${item.shares}</strong><small>${target ? `of ${target}` : 'Off'}</small></td>`;
      }).join('');
      const totalTarget = key === 'shares' ? `<strong class="recruiter-week-target">${total.shares} / ${weeklyTarget}</strong>` : `<strong>${total[key]}</strong>`;
      return `<tr><th scope="row">${label}</th>${cells}<td class="recruiter-week-total">${totalTarget}</td></tr>`;
    }).join('');
    const columns = days.map(item => `<th>${item.date.toLocaleDateString(undefined, { weekday: 'short' })}<small>${item.date.getDate()} ${item.date.toLocaleDateString(undefined, { month: 'short' })}${!item.included ? '<br>Outside filter' : item.date.getDay() === 6 ? `<br>${item.target ? 'Half day · target 2' : 'Off day'}` : '<br>Target 4 shares'}</small></th>`).join('');
    const targetScope = days.every(item => item.included) ? 'this week' : 'in selected dates';
    return `<article class="recruiter-weekly-card"><div class="recruiter-weekly-card-heading"><h4>${escapeHTML(recruiter.name)}</h4><span>Profile share target: ${weeklyTarget} ${targetScope}</span></div><div class="table-wrap recruiter-weekly-table-wrap"><table class="recruiter-weekly-table"><thead><tr><th>Weekly metric</th>${columns}<th>Week total</th></tr></thead><tbody>${rows}</tbody></table></div></article>`;
  }).join('');
}
function renderRecruiterMonthly(recruiters) {
  const root = $('#recruiterMonthlyAnalytics');
  if (!root) return;
  const input = $('#recruiterMonth');
  if (!input.value) input.value = localDateKey(new Date()).slice(0, 7);
  const monthKey = input.value;
  if (!/^\d{4}-\d{2}$/.test(monthKey)) { root.innerHTML = '<p class="empty-state compact">Choose a month to view recruiter activity.</p>'; return; }
  if (!recruiters.length) { root.innerHTML = '<p class="empty-state compact">Monthly recruiter totals will appear when recruiter records are available.</p>'; return; }
  const [year, month] = monthKey.split('-').map(Number);
  const monthDate = new Date(year, month - 1, 1);
  const monthEnd = new Date(year, month, 0).getDate();
  const days = Array.from({ length: monthEnd }, (_, index) => {
    const date = new Date(year, month - 1, index + 1);
    return { date, key: localDateKey(date), target: date.getDay() === 6 ? recruiterSaturdayTarget(date) : date.getDay() === 0 ? 0 : 4 };
  });
  const shareTarget = days.reduce((sum, item) => sum + item.target, 0);
  const sameRecruiter = value => String(value || '').trim().toLocaleLowerCase();
  const reportFor = recruiter => {
    const report = { shares: 0, profiles: new Set(), cvStages: {}, shortlisted: new Set(), interviews: 0, offers: new Set(), joins: new Set(), rejected: new Set() };
    cvShares.forEach(share => {
      const date = normalizedDateKey(cvShareDate(share));
      if (sameRecruiter(share.recruiter) !== sameRecruiter(recruiter.name) || !date.startsWith(`${monthKey}-`)) return;
      report.shares++;
      report.profiles.add(recruiterIdentity(share));
      const stage = cvShareStage(share);
      report.cvStages[stage] = (report.cvStages[stage] || 0) + 1;
    });
    candidates.forEach(candidate => {
      const events = candidateEvents(candidate);
      events.forEach(event => {
        const date = normalizedDateKey(event.at || event.date);
        if (sameRecruiter(event.recruiter || candidate.recruiter) !== sameRecruiter(recruiter.name) || !date.startsWith(`${monthKey}-`)) return;
        if (event.stage === 'Shortlisted') report.shortlisted.add(candidate.id || candidate.name);
        if (['Offer', 'Selected'].includes(event.stage)) report.offers.add(candidate.id || candidate.name);
        if (event.stage === 'Joined') report.joins.add(candidate.id || candidate.name);
        if (event.stage === 'Rejected') report.rejected.add(candidate.id || candidate.name);
      });
      const legacy = candidate.interviewDate || candidate.interviewMode || candidate.interviewStatus || candidate.company || candidate.role
        ? [{ date: candidate.interviewDate, recruiter: candidate.recruiter, candidateStatus: candidate.interviewStatus, clientStatus: candidate.clientStatus, finalCall: candidate.finalCall }]
        : [];
      (candidate.interviews?.length ? candidate.interviews : legacy).forEach(interview => {
        const date = normalizedDateKey(interview.date || candidate.interviewDate);
        if (sameRecruiter(interview.recruiter || candidate.recruiter) !== sameRecruiter(recruiter.name) || !date.startsWith(`${monthKey}-`)) return;
        const candidateId = candidate.id || candidate.name;
        if (date <= localDateKey(new Date())) report.interviews++;
      });
      if (normalizedDateKey(candidate.sharedDate).startsWith(`${monthKey}-`) && sameRecruiter(candidate.recruiter) === sameRecruiter(recruiter.name)) report.profiles.add(recruiterIdentity(candidate, 'name'));
    });
    report.profiles = report.profiles.size;
    return report;
  };
  const dailyFor = recruiter => {
    const rows = days.map(item => ({ ...item, shares: 0, cvStages: {}, shortlisted: new Set(), interviews: 0, offers: new Set(), joins: new Set(), rejected: new Set() }));
    cvShares.forEach(share => {
      const index = days.findIndex(item => item.key === normalizedDateKey(cvShareDate(share)));
      if (index >= 0 && sameRecruiter(share.recruiter) === sameRecruiter(recruiter.name)) {
        rows[index].shares++;
        const stage = cvShareStage(share);
        rows[index].cvStages[stage] = (rows[index].cvStages[stage] || 0) + 1;
      }
    });
    candidates.forEach(candidate => {
      const events = candidateEvents(candidate);
      events.forEach(event => {
        const index = days.findIndex(item => item.key === normalizedDateKey(event.at || event.date));
        if (index < 0 || sameRecruiter(event.recruiter || candidate.recruiter) !== sameRecruiter(recruiter.name)) return;
        const id = candidate.id || candidate.name;
        if (event.stage === 'Shortlisted') rows[index].shortlisted.add(id);
        if (['Offer', 'Selected'].includes(event.stage)) rows[index].offers.add(id);
        if (event.stage === 'Joined') rows[index].joins.add(id);
        if (event.stage === 'Rejected') rows[index].rejected.add(id);
      });
      const legacy = candidate.interviewDate || candidate.interviewMode || candidate.interviewStatus || candidate.company || candidate.role
        ? [{ date: candidate.interviewDate, recruiter: candidate.recruiter, candidateStatus: candidate.interviewStatus, clientStatus: candidate.clientStatus, finalCall: candidate.finalCall }]
        : [];
      (candidate.interviews?.length ? candidate.interviews : legacy).forEach(interview => {
        const index = days.findIndex(item => item.key === normalizedDateKey(interview.date || candidate.interviewDate));
        if (index < 0 || sameRecruiter(interview.recruiter || candidate.recruiter) !== sameRecruiter(recruiter.name)) return;
        if (days[index].key <= localDateKey(new Date())) rows[index].interviews++;
        const id = candidate.id || candidate.name;
      });
    });
    return rows.map(item => ({ ...item, shortlisted: item.shortlisted.size, offers: item.offers.size, joins: item.joins.size, rejected: item.rejected.size }));
  };
  const title = monthDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  root.innerHTML = recruiters.map(recruiter => {
    const report = reportFor(recruiter), sharePercent = shareTarget ? Math.min(100, Math.round(report.shares / shareTarget * 100)) : 0;
    const daily = dailyFor(recruiter);
    const metrics = [['CV profiles shared', report.shares], ['Unique profiles', report.profiles], ['Shortlisted', report.shortlisted.size], ['Interviews conducted', report.interviews], ['Offers / closures', report.offers.size], ['Candidates joined', report.joins.size], ['Candidates not shortlisted', report.rejected.size], ...Object.entries(report.cvStages).map(([stage, count]) => [`CV stage: ${stage}`, count])];
    const labels = [['CV profiles shared', 'shares'], ['Candidates shortlisted', 'shortlisted'], ['Interviews conducted', 'interviews'], ['Offers / closures', 'offers'], ['Candidates joined', 'joins'], ['Candidates not shortlisted', 'rejected'], ...Object.keys(report.cvStages).map(stage => [`CV stage: ${stage}`, `cvStage:${stage}`])];
    const headers = days.map(item => `<th>${item.date.toLocaleDateString(undefined, { weekday: 'short' })}<small>${item.date.getDate()} ${item.date.toLocaleDateString(undefined, { month: 'short' })}${item.date.getDay() === 6 ? `<br>${item.target ? 'Half day · target 2' : 'Off day'}` : item.date.getDay() === 0 ? '<br>Off day' : '<br>Target 4 shares'}</small></th>`).join('');
    const rows = labels.map(([label, key]) => {
      const stage = key.startsWith('cvStage:') ? key.slice(8) : '';
      const cells = daily.map(item => key === 'shares'
        ? `<td><strong class="recruiter-day-count ${item.target === 0 ? 'off' : item.shares >= item.target ? 'met' : ''}">${item.shares}</strong><small>${item.target ? `of ${item.target}` : 'Off'}</small></td>`
        : `<td>${stage ? item.cvStages[stage] || 0 : item[key]}</td>`).join('');
      const total = stage ? report.cvStages[stage] : key === 'shares' ? report.shares : key === 'interviews' ? report.interviews : report[key].size;
      const totalCell = key === 'shares' ? `<strong class="recruiter-week-target">${total} / ${shareTarget}</strong>` : `<strong>${total}</strong>`;
      return `<tr><th scope="row">${label}</th>${cells}<td class="recruiter-week-total">${totalCell}</td></tr>`;
    }).join('');
    return `<article class="recruiter-weekly-card recruiter-monthly-card"><div class="recruiter-weekly-card-heading"><h4>${escapeHTML(recruiter.name)} · ${escapeHTML(title)}</h4><span>Shares: ${report.shares} / ${shareTarget} monthly target</span></div><div class="recruiter-monthly-progress" role="img" aria-label="${sharePercent}% of monthly share target reached"><i style="width:${sharePercent}%"></i></div><div class="recruiter-monthly-metrics">${metrics.map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join('')}</div><div class="table-wrap recruiter-monthly-table-wrap"><table class="recruiter-weekly-table"><thead><tr><th>Monthly metric</th>${headers}<th>Month total</th></tr></thead><tbody>${rows}</tbody></table></div></article>`;
  }).join('');
}
function renderRecruiterAnalytics() {
  const people = new Map();
  const ensure = name => {
    const label = String(name || '').trim(); if (!label) return null;
    const key = label.toLocaleLowerCase();
    if (!people.has(key)) people.set(key, { name: label, cvShares: 0, profiles: new Set(), shortlisted: new Set(), interviews: 0, selected: new Set(), rejected: new Set() });
    return people.get(key);
  };
  candidates.forEach(candidate => {
    ensure(candidate.recruiter);
    (candidate.interviews || []).forEach(interview => ensure(interview.recruiter));
  });
  cvShares.forEach(share => ensure(share.recruiter));
  recruiterDirectory.forEach(person => ensure(person.name));
  // Use the same complete recruiter option list shown in the workspace filter.
  // This retains valid recruiters whose names also happen to match a candidate.
  [...($('#recruiterFilter')?.options || [])].forEach(option => { if (option.value) ensure(option.value); });
  cvShares.forEach(share => {
    const row = ensure(share.recruiter); if (!row || !dateFilterMatch(cvShareDate(share))) return;
    row.cvShares++;
    row.profiles.add(recruiterIdentity(share));
  });
  candidates.forEach(candidate => {
    const identity = recruiterIdentity(candidate, 'name');
    if (candidate.sharedDate && dateFilterMatch(candidate.sharedDate)) ensure(candidate.recruiter)?.profiles.add(identity);
    for (const event of latestCandidateOutcomeEvents(candidate)) {
      const row = ensure(event.recruiter || candidate.recruiter); if (!row) continue;
      const applicationKey = `${candidate.id || candidate.name}|${String(event.company || candidate.company || '').trim().toLocaleLowerCase()}|${String(event.role || candidate.role || '').trim().toLocaleLowerCase()}`;
      if (event.stage === 'Shortlisted') row.shortlisted.add(applicationKey);
      if (['Offer', 'Selected', 'Joined'].includes(event.stage)) row.selected.add(applicationKey);
      if (event.stage === 'Rejected') row.rejected.add(applicationKey);
    }
    const legacyInterview = candidate.interviewDate || candidate.interviewMode || candidate.interviewStatus || candidate.company || candidate.role
      ? [{ date: candidate.interviewDate, recruiter: candidate.recruiter, mode: candidate.interviewMode, candidateStatus: candidate.interviewStatus, clientStatus: candidate.clientStatus }]
      : [];
    const interviewRows = candidate.interviews?.length ? candidate.interviews : legacyInterview;
    interviewRows.forEach(interview => {
      const row = ensure(interview.recruiter || candidate.recruiter);
      const interviewDate = normalizedDateKey(interview.date || candidate.interviewDate);
      if (row && interviewDate && interviewDate <= localDateKey(new Date()) && dateFilterMatch(interviewDate)) row.interviews++;
    });
  });
  const rows = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  const selectedRecruiter = ($('#tracker-tabs [data-tab="recruiters"][aria-selected="true"]')
    ? $('#misRecruiterFilter')?.value
    : $('#recruiterFilter')?.value) || '';
  const visibleRows = selectedRecruiter
    ? rows.filter(row => row.name.toLocaleLowerCase() === selectedRecruiter.toLocaleLowerCase())
    : rows;
  const totals = visibleRows.reduce((sum, row) => ({ cvShares: sum.cvShares + row.cvShares, profiles: sum.profiles + row.profiles.size, shortlisted: sum.shortlisted + row.shortlisted.size, interviews: sum.interviews + row.interviews, selected: sum.selected + row.selected.size, rejected: sum.rejected + row.rejected.size }), { cvShares: 0, profiles: 0, shortlisted: 0, interviews: 0, selected: 0, rejected: 0 });
  const metricCards = [['CVs shared', totals.cvShares], ['Profiles shared', totals.profiles], ['Shortlisted', totals.shortlisted], ['Interviews conducted', totals.interviews], ['Selected / offered', totals.selected], ['Not shortlisted', totals.rejected]];
  $('#recruiterAnalyticsMetrics').innerHTML = metricCards.map(([label, value]) => `<article class="recruiter-analytics-metric"><span>${label}</span><strong>${value}</strong></article>`).join('');
  renderHiringAnalytics();
  if (!rows.length || !visibleRows.length) { $('#recruiterAnalytics').innerHTML = `<div class="empty-state compact"><strong>${selectedRecruiter ? 'No activity for this recruiter in the selected period' : 'No recruiter records yet'}</strong><p>${selectedRecruiter ? 'Change the date filters or choose another recruiter.' : 'Assign recruiters to candidates or CV shares to start building recruiter-wise totals.'}</p></div>`; renderRecruiterWeekly(visibleRows); renderRecruiterMonthly(visibleRows); return; }
  const metrics = [['CV shares', 'cvShares'], ['Shortlisted', 'shortlisted'], ['Interviews conducted', 'interviews'], ['Selected', 'selected'], ['Not shortlisted', 'rejected']];
  const maxByMetric = Object.fromEntries(metrics.map(([, key]) => [key, Math.max(1, ...visibleRows.map(row => key === 'shortlisted' || key === 'selected' || key === 'rejected' ? row[key].size : key === 'interviews' ? row.interviews : row.cvShares))]));
  $('#recruiterAnalytics').innerHTML = visibleRows.map(row => {
    const values = { cvShares: row.cvShares, profiles: row.profiles.size, shortlisted: row.shortlisted.size, interviews: row.interviews, selected: row.selected.size, rejected: row.rejected.size };
    const bars = metrics.map(([label, key]) => `<div class="recruiter-analytics-bar"><span>${label}</span><div class="riq-bar"><i style="width:${Math.round(values[key] / maxByMetric[key] * 100)}%"></i></div><strong>${values[key]}</strong></div>`).join('');
    const details = selectedRecruiter && row.name.toLocaleLowerCase() === selectedRecruiter.toLocaleLowerCase() ? renderRecruiterRecordDetails(row.name) : '';
    return `<article class="recruiter-analytics-card"><div class="recruiter-analytics-head"><h3>${escapeHTML(row.name)}</h3><span>${values.profiles} unique profiles shared</span></div><div class="recruiter-analytics-counts"><div><span>CV shares</span><strong>${values.cvShares}</strong></div><div><span>Shortlisted</span><strong>${values.shortlisted}</strong></div><div><span>Interviews</span><strong>${values.interviews}</strong></div><div><span>Selected</span><strong>${values.selected}</strong></div><div><span>Not shortlisted</span><strong>${values.rejected}</strong></div></div><div class="recruiter-analytics-bars">${bars}</div>${details}</article>`;
  }).join('');
  renderRecruiterWeekly(visibleRows);
  renderRecruiterMonthly(visibleRows);
}
function renderRecruiterRecordDetails(name) {
  const matches = value => String(value || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase();
  const shares = cvShares.filter(share => matches(share.recruiter) && dateFilterMatch(cvShareDate(share)));
  const statusRows = candidates.flatMap(candidate => {
    const events = candidateEvents(candidate);
    return events.filter(event => matches(event.recruiter || candidate.recruiter) && dateFilterMatch(event.at || event.date)).map(event => ({ date: event.at || event.date, candidate: candidate.name, company: candidate.company, profile: candidate.role, status: event.stage }));
  }).sort((a, b) => compareDates(a.date, b.date));
  const interviewRows = candidates.flatMap(candidate => {
    const entries = candidate.interviews?.length ? candidate.interviews : (candidate.interviewDate || candidate.interviewStatus ? [{ date: candidate.interviewDate, recruiter: candidate.recruiter, candidateStatus: candidate.interviewStatus, clientStatus: candidate.clientStatus }] : []);
    return entries.filter(interview => matches(interview.recruiter || candidate.recruiter) && dateFilterMatch(interview.date || candidate.interviewDate)).map(interview => ({ date: interview.date || candidate.interviewDate, candidate: candidate.name, company: interview.company || candidate.company, profile: interview.role || candidate.role, status: [interview.candidateStatus, interview.clientStatus, interview.finalCall].filter(Boolean).join(' · ') }));
  }).sort((a, b) => compareDates(a.date, b.date));
  const table = (title, rows, fields) => `<section class="recruiter-detail-group"><h4>${title} <span>${rows.length}</span></h4>${rows.length ? `<div class="table-wrap"><table><thead><tr>${fields.map(([label]) => `<th>${label}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${fields.map(([, key]) => `<td>${escapeHTML(key === 'date' ? (row[key] ? displayDate(row[key]) : '”?') : row[key] || '”?')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="recruiter-detail-empty">No matching records in this period.</p>'}</section>`;
  const shareRows = shares.map(share => ({ date: cvShareDate(share), candidate: share.candidateName, company: share.company, profile: share.role || share.designation, status: share.shareStatus }));
  return `<details class="recruiter-record-details"><summary>View all recruiter records</summary>${table('CV shares', shareRows, [['Date', 'date'], ['Candidate', 'candidate'], ['Company', 'company'], ['Profile', 'profile'], ['Share status', 'status']])}${table('Candidate status history', statusRows, [['Date', 'date'], ['Candidate', 'candidate'], ['Company', 'company'], ['Profile', 'profile'], ['Status', 'status']])}${table('Interview records', interviewRows, [['Date', 'date'], ['Candidate', 'candidate'], ['Company', 'company'], ['Profile', 'profile'], ['Outcome', 'status']])}</details>`;
}
function renderTrackers() {
  const interviewQuery = trackerSearch('interviews');
  let interviewRows = candidates.flatMap(candidate => candidateInterviewEntries(candidate).map((entry, index) => ({ candidate, entry, index })))
    .filter(({ candidate, entry }) => dateFilterMatch(candidateDate(candidate, entry)) && recruiterFilterMatches(entry.recruiter || candidate.recruiter) && candidateMatch({ ...candidate, company: entry.company || candidate.company, role: entry.role || candidate.role, recruiter: entry.recruiter || candidate.recruiter, stage: entry.candidateStatus || candidate.interviewStatus || candidate.stage, feedback: entry.remarks || candidate.feedback, remarks: entry.clientStatus || candidate.clientStatus }, interviewQuery));
  sortByDate(interviewRows);
  const today = localDateKey(new Date());
  const countInterviewRowsAtStages = stages => interviewRows
    .filter(({ candidate, entry }) => stages.includes(trackerOutcomeStage(candidate, entry))).length;
  renderSectionMetrics('#interviewSectionMetrics', [
    ['Total interviews', interviewRows.length],
    ['Shortlisted', countInterviewRowsAtStages(['Shortlisted'])],
    ['Offered', countInterviewRowsAtStages(['Offer', 'Offer released', 'Joined'])],
    ['Not shortlisted', countInterviewRowsAtStages(['Rejected'])],
    ['Position Closed', countInterviewRowsAtStages(['Position Closed'])],
    ['Withdrawn', countInterviewRowsAtStages(['Withdrawn'])],
    ['Awaiting feedback', countInterviewRowsAtStages(['Awaiting Feedback'])]
  ]);
  const interviewMetric = activeSectionMetrics['#interviewSectionMetrics'];
  if (interviewMetric === 'Awaiting feedback') interviewRows = interviewRows.filter(({ candidate, entry }) => trackerOutcomeStage(candidate, entry) === 'Awaiting Feedback');
  else if (interviewMetric && interviewMetric !== 'Total interviews') {
    const target = interviewMetric === 'Shortlisted' ? 'Shortlisted'
      : interviewMetric === 'Offered' ? 'Offer'
      : interviewMetric === 'Not shortlisted' ? 'Rejected'
      : interviewMetric === 'Position Closed' ? 'Position Closed'
      : interviewMetric === 'Withdrawn' ? 'Withdrawn' : '';
    if (target) {
      const matchingStages = interviewMetric === 'Offered' ? ['Offer', 'Offer released', 'Joined'] :
        interviewMetric === 'Shortlisted' ? ['Shortlisted'] : [target];
      interviewRows = interviewRows.filter(({ candidate, entry }) => matchingStages.includes(trackerOutcomeStage(candidate, entry)));
    }
  }
  $('#interviewRows').innerHTML = interviewRows.map(({ candidate, entry, index }) => `<tr data-interview-candidate="${escapeHTML(candidate.id)}" data-interview-index="${index}"><td><input type="checkbox" data-candidate-select="${escapeHTML(candidate.id)}" aria-label="Select ${escapeHTML(candidate.name)}"></td><td>${candidateReferenceMarkup(candidate)}</td><td>${recruiterReferenceMarkup(entry.recruiter || candidate.recruiter)}</td>${td(formatInterviewDate(entry.date || candidate.interviewDate))}<td>${interviewCompletionSelect(candidate, entry, index)}${interviewCompletionDateInput(candidate, entry, index)}</td>${td(entry.company || candidate.company)}${td(entry.role || candidate.role)}${td(entry.mode || candidate.interviewMode)}${td(formatInterviewTime(entry.time || candidate.interviewTime))}<td>${interviewCandidateStatusSelect(candidate, entry, index)}</td><td>${escapeHTML(candidateFinalStatusLabel(latestInterviewOutcome(candidate)))}</td>${td(entry.clientStatus || candidate.clientStatus)}${td(interviewContact(entry, candidate))}${td(entry.remarks || candidate.remarks || candidate.feedback)}<td><button class="action-button" type="button" data-edit-candidate="${escapeHTML(candidate.id)}" data-edit-interview-index="${index}">Edit</button><button class="action-button delete" type="button" data-delete-interview="${escapeHTML(candidate.id)}" data-interview-index="${index}" data-interview-date="${escapeHTML(formatInterviewDate(entry.date || candidate.interviewDate))}">Delete round</button></td></tr>`).join('');
  $('#interviewEmpty').hidden = interviewRows.length > 0;
  const offerQuery = trackerSearch('offers');
  let offerCandidates = candidates.filter(candidate => {
    return ['Selected', 'Offer', 'Offer released', 'Joined'].includes(candidate.stage)
      && (dateFilterMatch(shortlistCandidateDate(candidate)) || dateFilterMatch(offerDate(candidate)))
      && candidateMatchesRecruiter(candidate) && candidateMatch(candidate, offerQuery);
  });
  offerCandidates.sort((a, b) => compareDates(candidateMonthKey(a.month || shortlistCandidateDate(a)), candidateMonthKey(b.month || shortlistCandidateDate(b))) || String(a.name).localeCompare(String(b.name)));
  const shortlistInterviews = offerCandidates.flatMap(candidate => candidateInterviewEntries(candidate).filter(entry => isUpcomingInterview(candidate, entry, today)));
  const finalCallsRecorded = offerCandidates.filter(candidate => String(candidate.finalCall || '').trim()).length;
  const shortlistForRound = round => offerCandidates.filter(candidate => candidate.stage === `Shortlisted for ${round}`
    || candidateInterviewEntries(candidate).some(entry => new RegExp(`short.?list.*\\b${round.toLocaleLowerCase()}\\b`, 'i').test([entry.candidateStatus, entry.clientStatus, entry.finalCall].filter(Boolean).join(' ')))).length;
  const upcomingCandidateIds = new Set(shortlistInterviews.map(({ candidate }) => candidate.id));
  renderSectionMetrics('#shortlistedSectionMetrics', [
    ['Offered / not joined', offerCandidates.filter(candidate => ['Offer', 'Offer released'].includes(candidate.stage)).length],
    ['Joined', offerCandidates.filter(candidate => candidate.stage === 'Joined').length],
    ['Upcoming joining (next 30 days)', offerCandidates.filter(candidate => {
      if (!['Offer', 'Offer released', 'Joined'].includes(candidate.stage)) return false;
      const date = candidate.doj || shortlistCandidateDate(candidate);
      if (!date) return false;
      const joinDate = new Date(`${date}T12:00:00`);
      if (Number.isNaN(joinDate.getTime())) return false;
      const days = Math.ceil((joinDate - today) / 86400000);
      return days >= 0 && days <= 30;
    }).length],
    ['Missing joining date', offerCandidates.filter(candidate => ['Offer', 'Offer released'].includes(candidate.stage) && !normalizedDateKey(candidate.doj)).length]
  ]);
  const offerMetric = activeSectionMetrics['#shortlistedSectionMetrics'];
  if (offerMetric === 'Offered / not joined') offerCandidates = offerCandidates.filter(candidate => ['Offer', 'Offer released'].includes(candidate.stage));
  else if (offerMetric === 'Joined') offerCandidates = offerCandidates.filter(candidate => candidate.stage === 'Joined');
  else if (offerMetric === 'Upcoming joining (next 30 days)') offerCandidates = offerCandidates.filter(candidate => upcomingCandidateIds.has(candidate.id));
  else if (offerMetric === 'Missing joining date') offerCandidates = offerCandidates.filter(candidate => ['Offer', 'Offer released'].includes(candidate.stage) && !normalizedDateKey(candidate.doj));
  $('#offerRows').innerHTML = offerCandidates.map(c => `<tr><td><input type="checkbox" data-candidate-select="${escapeHTML(c.id)}" aria-label="Select ${escapeHTML(c.name)}"></td><td>${recruiterReferenceMarkup(c.recruiter)}</td>${td(c.month || shortlistCandidateDate(c)?.slice(0, 7) || '')}${td(c.company)}${td(c.role)}<td>${candidateReferenceMarkup(c)}</td><td>${stageSelect(c)}</td>${td(c.finalCall)}${td(c.doj)}${td(c.remarks || c.interviews?.at(-1)?.remarks)}<td><button class="action-button" type="button" data-edit-candidate="${escapeHTML(c.id)}">Edit</button><button class="action-button delete" type="button" data-delete-candidate="${escapeHTML(c.id)}">Delete</button></td></tr>`).join('');
  $('#offerEmpty').hidden = offerCandidates.length > 0;
  renderCvShares();
  renderImportedShareHistory();
  renderWeekly();
  syncSelectionUI();
}
function renderCvShares() {
  if (!$('#cvShareRows')) return;
  const query = trackerSearch('cvshares');
  const fields = ['recruiter', 'shareStatus', 'company', 'role', 'candidateName', 'designation', 'location', 'workLocation', 'experience', 'currentCompany', 'currentCtc', 'expectedCtc', 'noticePeriod', 'remarks', 'phone', 'email', 'cvStage'];
  const stageFilter = $('#cvShareStageFilter').value;
  let rows = cvShares.filter(share => (!stageFilter || cvShareStage(share) === stageFilter) && dateFilterMatch(cvShareDate(share)) && recruiterFilterMatches(share.recruiter) && fields.some(field => String(share[field] || '').toLowerCase().includes(query)));
  rows.sort((a, b) => compareDates(cvShareDate(a), cvShareDate(b)));
  renderSectionMetrics('#cvShareSectionMetrics', [
    ['CV shares', rows.length],
    ['Awaiting feedback', rows.filter(share => cvShareStage(share) === 'Awaiting feedback').length],
    ['Shortlisted', rows.filter(share => ['Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI'].includes(cvShareStage(share))).length],
    ['Not shortlisted', rows.filter(share => ['Rejected', 'Not shortlisted'].includes(cvShareStage(share))).length]
  ]);
  const cvMetric = activeSectionMetrics['#cvShareSectionMetrics'];
  if (cvMetric === 'Awaiting feedback') rows = rows.filter(share => cvShareStage(share) === 'Awaiting feedback');
  else if (cvMetric === 'Shortlisted') rows = rows.filter(share => ['Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI'].includes(cvShareStage(share)));
  else if (cvMetric === 'Not shortlisted') rows = rows.filter(share => ['Rejected', 'Not shortlisted'].includes(cvShareStage(share)));
  const pageSize = 200, pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  cvSharePage = Math.min(cvSharePage, pageCount - 1);
  const pageRows = rows.slice(cvSharePage * pageSize, (cvSharePage + 1) * pageSize);
  visibleCvSharePageIds = pageRows.map(share => share.id);
  const dateCounts = new Map();
  rows.forEach(share => { const date = cvShareDate(share); dateCounts.set(date, (dateCounts.get(date) || 0) + 1); });
  const cell = value => `<td>${escapeHTML(value || '”?')}</td>`;
  let lastDate = null;
  $('#cvShareRows').innerHTML = pageRows.map(share => {
    const date = cvShareDate(share), band = date !== lastDate ? `<tr class="date-band"><th colspan="20">${escapeHTML(date ? displayDate(`${date}T12:00:00`) : 'Date not set')} <span>${dateCounts.get(date)} CV shares</span></th></tr>` : '';
    const selectedStage = cvShareStage(share);
    const effectiveStage = CV_SHARE_STAGE_OPTIONS.includes(selectedStage) ? selectedStage : 'Not set';
    const stageOptions = `<option value="" ${effectiveStage === 'Not set' ? 'selected' : ''}>Not set</option>${CV_SHARE_STAGE_OPTIONS.map(stage => `<option value="${escapeHTML(stage)}" ${effectiveStage === stage ? 'selected' : ''}>${escapeHTML(stage)}</option>`).join('')}`;
    lastDate = date;
    return `${band}<tr><td><input type="checkbox" data-cv-share-select="${escapeHTML(share.id)}" aria-label="Select CV share for ${escapeHTML(share.candidateName)}" ${selectedCvShareIds.has(share.id) ? 'checked' : ''}></td>${cell(share.sharedAt)}${cell(share.recruiter)}${cell(share.shareStatus)}${cell(share.company)}${cell(share.role)}${cell(share.candidateName)}<td><label class="sr-only" for="cv-stage-${escapeHTML(share.id)}">CV stage for ${escapeHTML(share.candidateName)}</label><select class="stage-select cv-share-stage-select" id="cv-stage-${escapeHTML(share.id)}" data-cv-share-stage="${escapeHTML(share.id)}">${stageOptions}</select></td>${cell(share.designation)}${cell(share.location)}${cell(share.workLocation)}${cell(share.experience)}${cell(share.currentCompany)}${cell(share.currentCtc)}${cell(share.expectedCtc)}${cell(share.noticePeriod)}${cell(share.remarks)}${cell(share.phone)}${cell(share.email)}<td><button class="action-button" type="button" data-edit-cv-share="${escapeHTML(share.id)}">Edit</button><button class="action-button delete" type="button" data-delete-cv-share="${escapeHTML(share.id)}">Delete</button></td></tr>`;
  }).join('');
  $('#cvShareEmpty').hidden = rows.length > 0;
  const selectedVisible = pageRows.filter(share => selectedCvShareIds.has(share.id)).length;
  $('#selectAllCvShares').checked = pageRows.length > 0 && selectedVisible === pageRows.length;
  $('#selectAllCvShares').indeterminate = selectedVisible > 0 && selectedVisible < pageRows.length;
  $('#selectedCvShareCount').textContent = selectedCvShareIds.size;
  $('#cvShareBulkActions').hidden = selectedCvShareIds.size === 0 || $('#cvsharesView').hidden;
  $('#selectAllCvShares').disabled = pageRows.length === 0;
  $('#cvSharePagination').hidden = rows.length <= pageSize;
  $('#cvSharePageSummary').textContent = `${rows.length ? cvSharePage * pageSize + 1 : 0}–${Math.min((cvSharePage + 1) * pageSize, rows.length)} of ${rows.length}`;
  $('#cvSharePrevPage').disabled = cvSharePage === 0;
  $('#cvShareNextPage').disabled = cvSharePage >= pageCount - 1;
}
async function loadCvShares() {
  try {
    cvShares = await api('/ta-cv-shares'); renderRecruiterOptions();
    const stages = CV_SHARE_STAGE_OPTIONS;
    const filter = $('#cvShareStageFilter'), selected = filter.value;
    filter.innerHTML = '<option value="">All CV stages</option><option value="Not set">Not set</option>' + stages.map(stage => `<option value="${escapeHTML(stage)}">${escapeHTML(stage)}</option>`).join('');
    if ([...filter.options].some(option => option.value === selected)) filter.value = selected;
    $('#bulkCvShareStage').innerHTML = ['', ...stages].map(stage => `<option value="${escapeHTML(stage)}">${escapeHTML(stage || 'Not set')}</option>`).join('');
    const ids = new Set(cvShares.map(share => share.id)); for (const id of selectedCvShareIds) if (!ids.has(id)) selectedCvShareIds.delete(id); for (const id of selectedImportedShareIds) if (!ids.has(id)) selectedImportedShareIds.delete(id); populateYearFilters(); render(); await Promise.all([loadRecruitmentMis(), loadRecruitmentTracker()]);
  }
  catch (error) { $('#workspaceMessage').textContent = error.message; $('#workspaceMessage').hidden = false; }
}
function renderImportedShareHistory() {
  const root = $('#importedShareRows');
  if (!root) return;
  const query = trackerSearch('importedshares'), fields = ['recruiter', 'company', 'role', 'candidateName', 'location', 'workLocation', 'experience', 'shareStatus', 'email', 'phone'];
  const rows = cvShares.filter(share => share.imported && dateFilterMatch(cvShareDate(share)) && recruiterFilterMatches(share.recruiter) && fields.some(field => String(share[field] || '').toLocaleLowerCase().includes(query)));
  rows.sort((a, b) => compareDates(cvShareDate(a), cvShareDate(b)));
  const pageSize = 200, pages = Math.max(1, Math.ceil(rows.length / pageSize));
  importedSharePage = Math.min(importedSharePage, pages - 1);
  const pageRows = rows.slice(importedSharePage * pageSize, (importedSharePage + 1) * pageSize);
  visibleImportedSharePageIds = pageRows.map(share => share.id);
  root.innerHTML = pageRows.map(share => `<tr><td><input type="checkbox" data-imported-share-select="${escapeHTML(share.id)}" aria-label="Select imported CV share for ${escapeHTML(share.candidateName)}" ${selectedImportedShareIds.has(share.id) ? 'checked' : ''}></td><td>${escapeHTML(share.sharedAt || '-')}</td><td>${escapeHTML(share.recruiter || '-')}</td><td>${escapeHTML(share.company || '-')}</td><td>${escapeHTML(share.role || share.designation || '-')}</td><td>${escapeHTML(share.candidateName || '-')}</td><td>${escapeHTML(share.location || share.workLocation || '-')}</td><td>${escapeHTML(share.experience || '-')}</td><td>${escapeHTML(share.shareStatus || '-')}</td><td>${escapeHTML(share.cvStage || '-')}</td><td><div class="row-actions"><button class="action-button" type="button" data-edit-imported-share="${escapeHTML(share.id)}">Edit</button><button class="action-button delete" type="button" data-delete-imported-share="${escapeHTML(share.id)}">Delete</button></div></td></tr>`).join('');
  $('#importedShareRecordCount').textContent = `${rows.length} imported CV share row${rows.length === 1 ? '' : 's'}`;
  $('#importedShareEmpty').hidden = rows.length > 0;
  const selectedVisible = pageRows.filter(share => selectedImportedShareIds.has(share.id)).length;
  $('#selectAllImportedShares').checked = pageRows.length > 0 && selectedVisible === pageRows.length;
  $('#selectAllImportedShares').indeterminate = selectedVisible > 0 && selectedVisible < pageRows.length;
  $('#selectAllImportedShares').disabled = pageRows.length === 0;
  $('#selectedImportedShareCount').textContent = selectedImportedShareIds.size;
  $('#importedShareBulkActions').hidden = selectedImportedShareIds.size === 0;
  $('#importedSharePagination').hidden = rows.length <= pageSize;
  $('#importedSharePageSummary').textContent = `${rows.length ? importedSharePage * pageSize + 1 : 0} - ${Math.min((importedSharePage + 1) * pageSize, rows.length)} of ${rows.length}`;
  $('#importedSharePrevPage').disabled = importedSharePage === 0;
  $('#importedShareNextPage').disabled = importedSharePage >= pages - 1;
}
function localDateKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function mondayFor(date) { const result = new Date(date.getFullYear(), date.getMonth(), date.getDate()); result.setDate(result.getDate() - ((result.getDay() + 6) % 7)); return result; }
function candidateEvents(candidate) {
  const events = (candidate.statusHistory || []).filter(event => !event.supersededAt).map(event => ({ ...event, recruiter: event.recruiter || candidate.recruiter }));
  // Imported tracker workbooks often keep outcomes on interview rows instead
  // of candidate statusHistory. Turn those outcomes into dated funnel events
  // so analytics reflects the source records as well.
  for (const interview of candidate.interviews || []) {
    const outcome = [interview.candidateStatus, interview.clientStatus, interview.finalCall]
      .map(value => String(value || '').trim()).filter(Boolean);
    const text = outcome.join(' ').toLocaleLowerCase();
    const stage = /reject|declin|not selected|not shortlisted|not joined/.test(text) ? 'Rejected'
      : /join|hired/.test(text) ? 'Joined'
      : /\boffer(?:ed|s)?\b/.test(text) ? 'Offer'
      : /\bselected\b/.test(text) ? 'Selected'
      : /short.?list/.test(text) ? 'Shortlisted' : '';
    const stageDate = stage === 'Shortlisted' ? interview.shortlistedDate
      : stage === 'Selected' ? interview.selectedDate
      : stage === 'Offer' ? interview.offeredDate
      : stage === 'Joined' ? interview.doj
      : interview.rejectedDate;
    const date = normalizedDateKey(stageDate);
    if (stage && date && !events.some(event => event.stage === stage && normalizedDateKey(event.at || event.date) === date)) {
      events.push({ stage, at: `${date}T12:00:00`, recruiter: interview.recruiter || candidate.recruiter, company: interview.company || candidate.company, role: interview.role || candidate.role });
    }
  }
  const datedStages = [
    { stage: 'Shortlisted', date: candidate.shortlistedDate },
    { stage: 'Selected', date: candidate.selectedDate },
    { stage: 'Offer', date: candidate.offeredDate },
    { stage: 'Joined', date: candidate.stage === 'Joined' ? candidate.doj : '' },
    { stage: 'Rejected', date: candidate.rejectedDate }
  ];
  for (const item of datedStages) {
    const date = normalizedDateKey(item.date);
    if (date && !events.some(event => event.stage === item.stage && normalizedDateKey(event.at || event.date) === date)) events.push({ stage: item.stage, at: `${date}T12:00:00`, recruiter: candidate.recruiter, company: candidate.company, role: candidate.role });
  }
  return events;
}
function latestCandidateOutcomeEvents(candidate) {
  const outcomeStages = new Set(['Shortlisted', 'Selected', 'Offer', 'Joined', 'Rejected']);
  const latestByApplication = new Map();
  const events = candidateEvents(candidate);
  for (const event of events) {
    if (!outcomeStages.has(event.stage) || !dateFilterMatch(event.at || event.date)) continue;
    const key = `${String(event.company || candidate.company || '').trim().toLocaleLowerCase()}|${String(event.role || candidate.role || '').trim().toLocaleLowerCase()}`;
    const previous = latestByApplication.get(key);
    const eventDate = normalizedDateKey(event.at || event.date);
    const previousDate = previous ? normalizedDateKey(previous.at || previous.date) : '';
    const eventTime = Date.parse(String(event.at || event.date));
    const previousTime = previous ? Date.parse(String(previous.at || previous.date)) : NaN;
    if (!previous || eventDate > previousDate || (eventDate === previousDate && Number.isFinite(eventTime) && (!Number.isFinite(previousTime) || eventTime >= previousTime))) latestByApplication.set(key, event);
  }
  if (candidate.stage === 'Shortlisted' && !events.some(event => event.stage === 'Shortlisted' && normalizedDateKey(event.at || event.date))) {
    const date = firstDateKey(candidate.shortlistedDate, candidateMonthKey(candidate.month), candidate.createdAt);
    const key = `${String(candidate.company || '').trim().toLocaleLowerCase()}|${String(candidate.role || '').trim().toLocaleLowerCase()}`;
    if (date && dateFilterMatch(date) && !latestByApplication.has(key)) {
      latestByApplication.set(key, { stage: 'Shortlisted', at: date, recruiter: candidate.recruiter, company: candidate.company, role: candidate.role });
    }
  }
  return [...latestByApplication.values()];
}
function addCandidate() { openDialog(); }
const TRACKER_DETAIL_METRICS = [
  ['CV Shared', ['cvShared']],
  ['CV Shortlisted', ['cvShortlisted']],
  ['Interview Shortlisted', ['interviewShortlisted']],
  ['Interviews Conducted', ['interviewsConducted']],
  ['Offered / Joined', ['offered', 'joined']],
  ['CV Not shortlisted', ['cvRejected']],
  ['Interview Not shortlisted', ['interviewRejected']]
];
const trackerDateLabel = value => new Date(`${value}T12:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' });
function currentTrackerRange() {
  if (trackerPeriod === 'weekly') {
    const raw = $('#trackerWeekStart').value;
    const selected = raw ? new Date(`${raw}T12:00:00`) : new Date();
    const monday = mondayFor(selected);
    const saturday = new Date(monday); saturday.setDate(saturday.getDate() + 5);
    return { startDate: localDateKey(monday), endDate: localDateKey(saturday) };
  }
  const year = Number($('#trackerYear').value), month = Number($('#trackerMonth').value);
  const first = new Date(year, month - 1, 1), last = new Date(year, month, 0);
  return { startDate: localDateKey(first), endDate: localDateKey(last) };
}
function monthlyTrackerWeeks(startDate, endDate) {
  const first = new Date(`${startDate}T12:00:00`), last = new Date(`${endDate}T12:00:00`);
  const monday = mondayFor(first), firstSaturday = new Date(monday);
  firstSaturday.setDate(firstSaturday.getDate() + 5);
  if (firstSaturday < first) monday.setDate(monday.getDate() + 7);
  const weeks = [];
  for (let cursor = monday, index = 1; cursor <= last; cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 7), index++) {
    const saturday = new Date(cursor); saturday.setDate(saturday.getDate() + 5);
    const from = cursor < first ? first : cursor, to = saturday > last ? last : saturday;
    weeks.push({ label: `Week ${index}`, startDate: localDateKey(from), endDate: localDateKey(to) });
  }
  return weeks;
}
function activityValue(activities, recruiter, metrics, startDate, endDate) {
  const matching = activities.filter(event => event.recruiter.toLocaleLowerCase() === recruiter.toLocaleLowerCase()
    && metrics.includes(event.metric) && event.date >= startDate && event.date <= endDate);
  if (metrics.length === 2) return `${matching.filter(event => event.metric === metrics[0]).length} / ${matching.filter(event => event.metric === metrics[1]).length}`;
  return matching.length;
}
function cvTargetForRange(report, startDate, endDate, recruiter) {
  if (!report.cvTargetsByDate || recruiter.toLocaleLowerCase() === 'unassigned') return null;
  return Object.entries(report.cvTargetsByDate)
    .filter(([date]) => date >= startDate && date <= endDate)
    .reduce((total, [, target]) => total + target, 0);
}
function cvActivityMarkup(report, recruiter, startDate, endDate) {
  const actual = activityValue(report.activities, recruiter, ['cvShared'], startDate, endDate);
  const target = cvTargetForRange(report, startDate, endDate, recruiter);
  return `<strong>${actual}</strong><small>Target ${target === null ? 'N/A' : target}</small>`;
}
function cvTargetMarkup(row, target) {
  const hasTarget = Number.isInteger(target);
  const achievement = target > 0 ? `${Math.round(row.cvShared / target * 100)}%` : 'N/A';
  const remaining = target > 0 ? Math.max(0, target - row.cvShared) : 'N/A';
  const details = hasTarget ? `Target ${target} · ${achievement} · ${remaining} remaining` : 'Target N/A · N/A';
  return `<div class="tracker-cv-cell"><strong>${row.cvShared}</strong><small>${escapeHTML(details)}</small></div>`;
}
function refreshTrackerRecordMetrics(report) {
  if (!report) return;
  const metricNames = ['cvShortlisted', 'cvRejected', 'interviewShortlisted', 'interviewRejected'];
  const filters = report.filters || {};
  const inRange = value => {
    const date = normalizedDateKey(value);
    return Boolean(date && (!filters.startDate || date >= filters.startDate)
      && (!filters.endDate || date <= filters.endDate)
      && (!filters.date || date === filters.date)
      && (!filters.month || date.slice(5, 7) === filters.month)
      && (!filters.year || date.slice(0, 4) === filters.year)
      && (!filters.excludeSunday || new Date(`${date}T00:00:00`).getDay() !== 0));
  };
  const matchesRecruiter = value => !filters.recruiter || String(value || '').trim().toLocaleLowerCase() === String(filters.recruiter).trim().toLocaleLowerCase();
  const matchesCompany = value => !filters.company || String(value || '').trim().toLocaleLowerCase() === String(filters.company).trim().toLocaleLowerCase();
  const derived = Object.fromEntries(metricNames.map(metric => [metric, []]));
  for (const share of cvShares) {
    if (!matchesRecruiter(share.recruiter) || !matchesCompany(share.company)) continue;
    const stage = String(share.cvStage || '').trim().toLocaleLowerCase();
    const historyStages = (share.cvStageHistory || []).map(event => String(event.stage || '').trim().toLocaleLowerCase());
    const addShareMetric = (metric, stageLabel, activityDate = share.sharedAt) => derived[metric].push({
      metric, recruiter: share.recruiter || 'Unassigned', date: normalizedDateKey(activityDate),
      company: share.company || '', candidate: share.candidateName || '', role: share.role || share.designation || '',
      stage: stageLabel, sourceType: 'cvshare', sourceId: share.id || ''
    });
    if (inRange(share.sharedAt) && (['shortlisted', 'shortlisted for ti'].includes(stage) || historyStages.some(item => ['shortlisted', 'shortlisted for ti'].includes(item)))) {
      addShareMetric('cvShortlisted', share.cvStage || 'Shortlisted');
    }
    const isCvShortlisted = ['shortlisted', 'shortlisted for ti'].includes(stage)
      || historyStages.some(item => ['shortlisted', 'shortlisted for ti'].includes(item));
    if (!isCvShortlisted && inRange(share.sharedAt)) {
      addShareMetric('cvRejected', 'Not shortlisted', share.sharedAt);
    }
  }
  for (const candidate of candidates) {
    for (const [index, entry] of candidateInterviewEntries(candidate).entries()) {
      // Interview Tracker displays the candidate-level fields when an
      // interview row is missing its own date or candidate status. Use the
      // same fallbacks here so the summary includes those visible values.
      const date = entry.date || candidate.interviewDate;
      const recruiter = entry.recruiter || candidate.recruiter;
      const company = entry.company || candidate.company;
      if (!inRange(date) || !matchesRecruiter(recruiter) || !matchesCompany(company)) continue;
      const candidateStatus = entry.candidateStatus || candidate.interviewStatus || candidate.stage || '';
      const status = String(candidateStatus).trim().toLocaleLowerCase();
      const common = {
        recruiter: recruiter || 'Unassigned', date: normalizedDateKey(date), company: company || '',
        candidate: candidate.name || '', role: entry.role || candidate.role || '',
        stage: candidateStatus, sourceType: 'candidate', sourceId: candidate.id || ''
      };
      if ((/short.?list/.test(status) && !/not\s+short.?list/.test(status)) || /\bselected\b/.test(status)) derived.interviewShortlisted.push({
        metric: 'interviewShortlisted', ...common, sourceId: candidate.id || entry.id || `interview-${index}`
      });
      if (status === 'rejected' || /not\s+short.?list/.test(status)) derived.interviewRejected.push({
        metric: 'interviewRejected', ...common, sourceId: candidate.id || entry.id || `interview-${index}`
      });
    }
  }
  report.activities = (report.activities || []).filter(event => !metricNames.includes(event.metric)).concat(...metricNames.map(metric => derived[metric]));
  report.summary ||= {};
  for (const metric of metricNames) {
    report.summary[metric] = derived[metric].length;
    const counts = new Map();
    for (const event of derived[metric]) {
      const key = String(event.recruiter || 'Unassigned').toLocaleLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const row of report.rows || []) row[metric] = counts.get(String(row.recruiter || '').toLocaleLowerCase()) || 0;
    for (const [key, count] of counts) {
      if ((report.rows || []).some(row => String(row.recruiter || '').toLocaleLowerCase() === key)) continue;
      report.rows.push({ recruiter: derived[metric].find(event => String(event.recruiter || 'Unassigned').toLocaleLowerCase() === key)?.recruiter || 'Unassigned', cvShared: 0, cvTarget: null, cvShortlisted: 0, cvRejected: 0, interviewShortlisted: 0, interviewRejected: 0, interviewsConducted: 0, selected: 0, offered: 0, joined: 0, pending: 0, rejected: 0, [metric]: count });
    }
  }
  report.rows.sort((a, b) => String(a.recruiter).localeCompare(String(b.recruiter)));
}
function renderTrackerBreakdown(report, range) {
  const recruiters = report.rows.map(row => row.recruiter);
  if (trackerPeriod === 'weekly') {
    $('#recruiterWeekStart').value = range.startDate;
    const days = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(`${range.startDate}T12:00:00`); date.setDate(date.getDate() + index);
      return localDateKey(date);
    });
    $('#weeklyBreakdownHead').innerHTML = `<tr><th>Recruiter</th><th>Metric</th>${days.map(day => `<th>${new Date(`${day}T12:00:00`).toLocaleDateString('en', { weekday: 'long' })}<small>${escapeHTML(trackerDateLabel(day))}</small></th>`).join('')}<th>Weekly Total</th></tr>`;
    $('#weeklyBreakdownRows').innerHTML = recruiters.flatMap(recruiter => TRACKER_DETAIL_METRICS.map(([label, metrics]) => `<tr><th scope="row">${escapeHTML(recruiter)}</th><td>${escapeHTML(label)}</td>${days.map(day => `<td>${metrics[0] === 'cvShared' ? cvActivityMarkup(report, recruiter, day, day) : activityValue(report.activities, recruiter, metrics, day, day)}</td>`).join('')}<td>${metrics[0] === 'cvShared' ? cvActivityMarkup(report, recruiter, range.startDate, range.endDate) : activityValue(report.activities, recruiter, metrics, range.startDate, range.endDate)}</td></tr>`)).join('');
  } else {
    const weeks = monthlyTrackerWeeks(range.startDate, range.endDate);
    $('#monthlyBreakdownHead').innerHTML = `<tr><th>Recruiter</th><th>Metric</th>${weeks.map(week => `<th>${week.label}<small>${escapeHTML(trackerDateLabel(week.startDate))}–${escapeHTML(trackerDateLabel(week.endDate))}</small></th>`).join('')}<th>Monthly Total</th></tr>`;
    $('#monthlyBreakdownRows').innerHTML = recruiters.flatMap(recruiter => TRACKER_DETAIL_METRICS.map(([label, metrics]) => `<tr><th scope="row">${escapeHTML(recruiter)}</th><td>${escapeHTML(label)}</td>${weeks.map(week => `<td>${metrics[0] === 'cvShared' ? cvActivityMarkup(report, recruiter, week.startDate, week.endDate) : activityValue(report.activities, recruiter, metrics, week.startDate, week.endDate)}</td>`).join('')}<td>${metrics[0] === 'cvShared' ? cvActivityMarkup(report, recruiter, range.startDate, range.endDate) : activityValue(report.activities, recruiter, metrics, range.startDate, range.endDate)}</td></tr>`)).join('');
  }
}
const TRACKER_METRIC_CARDS = [
  { key: 'cvShared', label: 'CVs Shared', metrics: ['cvShared'], targetTab: 'cvshares', tabLabel: 'CV Shared', hint: 'View CV shares' },
  { key: 'cvShortlisted', label: 'CV Shortlisted', metrics: ['cvShortlisted'], targetTab: 'cvshares', tabLabel: 'CV Shared', hint: 'Linked CV shortlist data' },
  { key: 'interviewShortlisted', label: 'Interview Shortlisted', metrics: ['interviewShortlisted'], targetTab: 'interviews', tabLabel: 'Interview Tracker', hint: 'View interview shortlist statuses' },
  { key: 'interviewsConducted', label: 'Interviews Conducted', metrics: ['interviewsConducted'], targetTab: 'interviews', tabLabel: 'Interview Tracker', hint: 'View interview rounds' },
  { key: 'offeredJoined', label: 'Offered / Joined', metrics: ['offered', 'joined'], targetTab: 'offers', tabLabel: 'Shortlisted / Offered / Joined', hint: 'View offers' },
  { key: 'cvRejected', label: 'CV Not shortlisted', metrics: ['cvRejected'], targetTab: 'cvshares', tabLabel: 'CV Shared', hint: 'View CV shares not shortlisted' },
  { key: 'interviewRejected', label: 'Interview Not shortlisted', metrics: ['interviewRejected'], targetTab: 'interviews', tabLabel: 'Interview Tracker', hint: 'View candidates not shortlisted' }
];
function trackerCardValue(report, key) {
  if (key === 'offeredJoined') return `${report.summary.offered} / ${report.summary.joined}`;
  return trackerMetricCount(report, key);
}
function trackerMetricCount(report, metric, recruiter = '') {
  if (recruiter) {
    const row = (report?.rows || []).find(item => item.recruiter === recruiter);
    const rowValue = row?.[metric];
    if (Number.isFinite(Number(rowValue))) return Number(rowValue);
    return (report?.activities || []).filter(event => event.metric === metric
      && String(event.recruiter || '').toLocaleLowerCase() === recruiter.toLocaleLowerCase()).length;
  }
  const summaryValue = report?.summary?.[metric];
  if (Number.isFinite(Number(summaryValue))) return Number(summaryValue);
  return (report?.activities || []).filter(event => event.metric === metric).length;
}
function trackerCvAchievementMarkup(report) {
  const rows = report?.rows || [];
  if (!rows.some(row => Number.isInteger(row.cvTarget))) return '';
  const target = Number(report.summary?.cvTarget);
  if (!Number.isFinite(target) || target <= 0) return '';
  const actual = trackerMetricCount(report, 'cvShared');
  const percentage = Math.round(actual / target * 100);
  const chartPercentage = Math.min(100, Math.max(0, percentage));
  return `<div class="tracker-achievement-pie" style="--achievement:${chartPercentage}%" role="img" aria-label="${percentage}% of CV share target achieved" title="${actual} of ${target} CV shares"><span>${percentage}%</span></div>`;
}
function openLinkedTrackerTab(targetTab, searchValue = '') {
  const recruiter = $('#trackerRecruiterFilter')?.value || '';
  if (talentSession?.role !== 'recruiter' && recruiter && $('#recruiterFilter')) {
    if ([...$('#recruiterFilter').options].some(option => option.value.toLocaleLowerCase() === recruiter.toLocaleLowerCase())) {
      $('#recruiterFilter').value = [...$('#recruiterFilter').options].find(option => option.value.toLocaleLowerCase() === recruiter.toLocaleLowerCase()).value;
      persistDateFilters();
    }
  }
  if (targetTab === 'cvshares') {
    const input = document.querySelector('[data-search="cvshares"]');
    if (input) input.value = searchValue;
    cvSharePage = 0;
  } else if (targetTab === 'interviews' || targetTab === 'offers') {
    const input = document.querySelector(`[data-search="${targetTab}"]`);
    if (input) input.value = searchValue;
  } else if (targetTab === 'pipeline') {
    if ($('#search')) $('#search').value = searchValue;
    if ($('#stageFilter')) $('#stageFilter').value = searchValue ? '' : 'Not shortlisted';
  }
  render();
  activateTrackerTab(targetTab);
  document.getElementById(`${targetTab}View`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function renderTrackerMetricDetails(report = trackerReport, range = currentTrackerRange(), selector = '#trackerMetricDetails') {
  const panel = $(selector);
  if (!panel) return;
  const card = TRACKER_METRIC_CARDS.find(item => item.key === activeTrackerMetric);
  if (!report || !card) { panel.hidden = true; panel.replaceChildren(); return; }
  const rows = (report.activities || [])
    .filter(event => card.metrics.includes(event.metric))
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.candidate || '').localeCompare(String(b.candidate || '')));
  panel.hidden = false;
  panel.innerHTML = `<div class="tracker-metric-details-head"><div><strong>${escapeHTML(card.label)} · ${rows.length} linked record${rows.length === 1 ? '' : 's'}</strong><span>${escapeHTML(trackerDateLabel(range.startDate))} – ${escapeHTML(trackerDateLabel(range.endDate))}</span></div><div class="tracker-metric-details-actions"><button class="secondary-button" type="button" data-open-tracker-tab="${escapeHTML(card.targetTab)}">Open in ${escapeHTML(card.tabLabel)} →</button><button class="close-button" type="button" data-close-tracker-details aria-label="Close linked records">×</button></div></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Candidate</th><th>Recruiter</th><th>Company</th><th>Profile</th><th>Date</th><th>Stage / status</th><th></th></tr></thead><tbody>${rows.map(item => {
    const canEdit = item.sourceId && ((item.sourceType === 'cvshare' && cvShares.some(s => s.id === item.sourceId)) || (item.sourceType !== 'cvshare' && candidates.some(c => c.id === item.sourceId)));
    return `<tr><td><strong>${escapeHTML(item.candidate || '—')}</strong></td><td>${recruiterReferenceMarkup(item.recruiter)}</td><td>${escapeHTML(item.company || '—')}</td><td>${escapeHTML(item.role || '—')}</td><td>${escapeHTML(item.date ? formatInterviewDate(item.date) : '—')}</td><td>${escapeHTML(item.stage || card.label)}</td><td><div class="row-actions">${canEdit ? `<button class="action-button" type="button" data-open-linked-record="${escapeHTML(item.sourceId)}" data-linked-source="${escapeHTML(item.sourceType || 'candidate')}">Edit</button>` : ''}<button class="action-button" type="button" data-open-tracker-tab="${escapeHTML(card.targetTab)}" data-linked-query="${escapeHTML(item.candidate || item.company || '')}">View</button></div></td></tr>`;
  }).join('')}</tbody></table></div>` : `<p class="empty-state compact">No ${escapeHTML(card.label.toLowerCase())} records in this date/recruiter filter.</p>`}`;
}
function renderRecruitmentTracker(report = trackerReport) {
  if (!report || !$('#trackerRows')) return;
  const range = currentTrackerRange();
  $('#trackerMetrics').innerHTML = TRACKER_METRIC_CARDS.map(card => {
    const active = activeTrackerMetric === card.key;
    const icon = card.key === 'cvShared' ? trackerCvAchievementMarkup(report) || metricIconMarkup(card.label) : metricIconMarkup(card.label);
    return `<button type="button" class="mis-metric tracker-metric-card${active ? ' is-active' : ''}" data-tracker-metric="${escapeHTML(card.key)}" aria-pressed="${active}">${icon}<span>${escapeHTML(card.label)}</span><strong>${escapeHTML(trackerCardValue(report, card.key))}</strong><small>${escapeHTML(active ? 'Hide linked records' : card.hint)} →</small></button>`;
  }).join('');
  renderTrackerMetricDetails(report, range);
  $('#trackerDataQuality').textContent = '';
  const rows = report.rows || [];
  $('#trackerRows').innerHTML = rows.map(row => `<tr><th scope="row">${escapeHTML(row.recruiter)}</th><td>${cvTargetMarkup(row, row.cvTarget)}</td><td>${trackerMetricCount(report, 'cvShortlisted', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewShortlisted', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewsConducted', row.recruiter)}</td><td>${trackerMetricCount(report, 'offered', row.recruiter)} / ${trackerMetricCount(report, 'joined', row.recruiter)}</td><td>${trackerMetricCount(report, 'cvRejected', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewRejected', row.recruiter)}</td></tr>`).join('');
  $('#trackerTotals').innerHTML = `<tr><th scope="row">Overall totals</th><td>${cvTargetMarkup({ cvShared: report.summary.cvShared }, rows.some(row => Number.isInteger(row.cvTarget)) ? report.summary.cvTarget : null)}</td><td>${trackerMetricCount(report, 'cvShortlisted')}</td><td>${trackerMetricCount(report, 'interviewShortlisted')}</td><td>${trackerMetricCount(report, 'interviewsConducted')}</td><td>${trackerMetricCount(report, 'offered')} / ${trackerMetricCount(report, 'joined')}</td><td>${trackerMetricCount(report, 'cvRejected')}</td><td>${trackerMetricCount(report, 'interviewRejected')}</td></tr>`;
  $('#trackerEmpty').hidden = rows.length > 0;
  $('#weeklyBreakdown').hidden = trackerPeriod !== 'weekly';
  $('#monthlyBreakdown').hidden = trackerPeriod !== 'monthly';
  renderTrackerBreakdown(report, range);
  if (trackerPeriod === 'weekly') $('#trackerWeekRange').textContent = `${trackerDateLabel(range.startDate)} – ${trackerDateLabel(range.endDate)}`;
  else $('#trackerMonthRange').textContent = `${trackerDateLabel(range.startDate)} – ${trackerDateLabel(range.endDate)}`;
  renderHiringAnalytics();
}
function renderMisTrackerSummary(report = trackerReport) {
  if (!report || !$('#misTrackerMetrics')) return;
  const range = currentTrackerRange();
  syncMisControlsFromTracker();
  $('#misTrackerDataQuality').textContent = '';
  $('#misTrackerMetrics').innerHTML = TRACKER_METRIC_CARDS.map(card => {
    const active = activeTrackerMetric === card.key;
    const icon = card.key === 'cvShared' ? trackerCvAchievementMarkup(report) || metricIconMarkup(card.label) : metricIconMarkup(card.label);
    return `<button type="button" class="mis-metric tracker-metric-card${active ? ' is-active' : ''}" data-tracker-metric="${escapeHTML(card.key)}" aria-pressed="${active}">${icon}<span>${escapeHTML(card.label)}</span><strong>${escapeHTML(trackerCardValue(report, card.key))}</strong><small>${escapeHTML(active ? 'Hide linked records' : card.hint)} →</small></button>`;
  }).join('');
  renderTrackerMetricDetails(report, range, '#misTrackerMetricDetails');
  const rows = report.rows || [];
  $('#misTrackerRows').innerHTML = rows.map(row => `<tr><th scope="row">${escapeHTML(row.recruiter)}</th><td>${cvTargetMarkup(row, row.cvTarget)}</td><td>${trackerMetricCount(report, 'cvShortlisted', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewShortlisted', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewsConducted', row.recruiter)}</td><td>${trackerMetricCount(report, 'offered', row.recruiter)} / ${trackerMetricCount(report, 'joined', row.recruiter)}</td><td>${trackerMetricCount(report, 'cvRejected', row.recruiter)}</td><td>${trackerMetricCount(report, 'interviewRejected', row.recruiter)}</td></tr>`).join('');
  $('#misTrackerTotals').innerHTML = `<tr><th scope="row">Overall totals</th><td>${cvTargetMarkup({ cvShared: report.summary.cvShared }, rows.some(row => Number.isInteger(row.cvTarget)) ? report.summary.cvTarget : null)}</td><td>${trackerMetricCount(report, 'cvShortlisted')}</td><td>${trackerMetricCount(report, 'interviewShortlisted')}</td><td>${trackerMetricCount(report, 'interviewsConducted')}</td><td>${trackerMetricCount(report, 'offered')} / ${trackerMetricCount(report, 'joined')}</td><td>${trackerMetricCount(report, 'cvRejected')}</td><td>${trackerMetricCount(report, 'interviewRejected')}</td></tr>`;
  $('#misTrackerEmpty').hidden = rows.length > 0;
  if ($('#tracker-tabs [data-tab="recruiters"][aria-selected="true"]')) renderRecruiterAnalytics();
  renderHiringAnalytics();
}
function syncMisControlsFromTracker() {
  if (!$('#misWeekStart')) return;
  $('#misWeekStart').value = $('#trackerWeekStart').value;
  $('#misMonth').value = $('#trackerMonth').value;
  $('#misYear').innerHTML = $('#trackerYear').innerHTML;
  $('#misYear').value = $('#trackerYear').value;
  const recruiter = $('#trackerRecruiterFilter').value || $('#recruiterFilter').value;
  if ([...$('#misRecruiterFilter').options].some(option => option.value === recruiter)) $('#misRecruiterFilter').value = recruiter;
  const company = $('#trackerCompanyFilter').value;
  if (company && ![...$('#misCompanyFilter').options].some(option => option.value === company)) $('#misCompanyFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`);
  $('#misCompanyFilter').value = company;
  const range = currentTrackerRange();
  $('#misWeekRange').textContent = `${trackerDateLabel(range.startDate)} – ${trackerDateLabel(range.endDate)}`;
  $('#misMonthRange').textContent = `${trackerDateLabel(range.startDate)} – ${trackerDateLabel(range.endDate)}`;
  document.querySelectorAll('[data-mis-period]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.misPeriod === trackerPeriod)));
  $('#misWeeklyControls').hidden = trackerPeriod !== 'weekly';
  $('#misMonthlyControls').hidden = trackerPeriod !== 'monthly';
}
function applyMisControlsToTracker() {
  trackerPeriod = document.querySelector('[data-mis-period][aria-selected="true"]')?.dataset.misPeriod === 'monthly' ? 'monthly' : 'weekly';
  $('#trackerWeekStart').value = $('#misWeekStart').value;
  $('#trackerMonth').value = $('#misMonth').value;
  const year = $('#misYear').value;
  if (![...$('#trackerYear').options].some(option => option.value === year)) $('#trackerYear').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(year)}">${escapeHTML(year)}</option>`);
  $('#trackerYear').value = year;
  const recruiter = $('#misRecruiterFilter').value;
  if (recruiter && ![...$('#trackerRecruiterFilter').options].some(option => option.value === recruiter)) $('#trackerRecruiterFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(recruiter)}">${escapeHTML(recruiter)}</option>`);
  $('#trackerRecruiterFilter').value = recruiter;
  const company = $('#misCompanyFilter').value;
  if (company && ![...$('#trackerCompanyFilter').options].some(option => option.value === company)) $('#trackerCompanyFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`);
  $('#trackerCompanyFilter').value = company;
  document.querySelectorAll('[data-tracker-period]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.trackerPeriod === trackerPeriod)));
  $('#weeklyControls').hidden = trackerPeriod !== 'weekly';
  $('#monthlyControls').hidden = trackerPeriod !== 'monthly';
  persistTrackerViewState();
  loadRecruitmentTracker();
  loadRecruitmentMis();
}
function renderWeekly() { renderRecruitmentTracker(); }
async function loadRecruitmentTracker() {
  if (!$('#trackerRows')) return;
  const sequence = ++trackerRefreshSequence, range = currentTrackerRange(), params = new URLSearchParams(range);
  const recruiter = talentSession?.role === 'recruiter'
    ? talentSession.recruiter?.name
    : $('#trackerRecruiterFilter').value || $('#recruiterFilter').value;
  if (recruiter) params.set('recruiter', recruiter);
  if ($('#trackerCompanyFilter').value) params.set('company', $('#trackerCompanyFilter').value);
  addGlobalRecruitmentFilters(params);
  $('#trackerMessage').hidden = true;
  try {
    const report = await api(`/ta-recruitment-tracker?${params}`);
    if (sequence !== trackerRefreshSequence) return false;
    refreshTrackerRecordMetrics(report);
    trackerReport = report;
    const companySelect = $('#trackerCompanyFilter'), selectedCompany = companySelect.value || savedTalentViewState.trackerCompany || '';
    companySelect.innerHTML = `<option value="">All companies</option>${report.companies.map(company => `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`).join('')}`;
    if ([...companySelect.options].some(option => option.value === selectedCompany)) companySelect.value = selectedCompany;
    renderRecruitmentTracker(report);
    renderMisTrackerSummary(report);
    return true;
  } catch (error) {
    if (sequence !== trackerRefreshSequence) return false;
    $('#trackerMessage').textContent = `Recruitment Tracker could not load: ${error.message}`;
    $('#trackerMessage').hidden = false;
    return false;
  }
}
function exportExcel() {
  const weekStart = trackerPeriod === 'weekly' ? currentTrackerRange().startDate : localDateKey(mondayFor(new Date()));
  location.href = `/api/ta-export.xlsx?week=${encodeURIComponent(weekStart)}`;
}
function openCvShareDialog(share) {
  const form = $('#cvShareForm'); form.reset(); $('#cvShareFormError').textContent = '';
  cvStageDetectionSequence++;
  $('#saveCvShare').disabled = false;
  cvStageManuallySelected = false;
  $('#cvStageCvStatus').textContent = '';
  form.elements.id.value = share?.id || '';
  $('#cvShareDialogTitle').textContent = share ? 'Edit CV share' : 'Add CV share';
  $('#saveCvShare').textContent = share ? 'Save changes' : 'Save CV share';
  if (share) for (const field of ['sharedAt', 'recruiter', 'shareStatus', 'company', 'role', 'candidateName', 'designation', 'location', 'workLocation', 'experience', 'currentCompany', 'currentCtc', 'expectedCtc', 'noticePeriod', 'remarks', 'phone', 'email', 'cvStage', 'shortlistedAt', 'selectedAt', 'offeredAt', 'joinedAt', 'rejectedAt']) form.elements[field].value = share[field] || '';
  else { form.elements.sharedAt.value = localDateKey(new Date()); form.elements.cvStage.value = 'Shared with client'; if (talentSession?.role === 'recruiter') form.elements.recruiter.value = talentSession.recruiter?.name || ''; }
  $('#cvShareDialog').showModal();
  form.elements.candidateName.focus();
}
async function submitCvShare(event) {
  event.preventDefault();
  if ($('#saveCvShare').disabled) return;
  const form = $('#cvShareForm'), values = Object.fromEntries(new FormData(form).entries()), id = values.id;
  delete values.id;
  const button = $('#saveCvShare'); button.disabled = true;
  try {
    values.recruiter = talentSession?.role === 'recruiter' ? talentSession.recruiter?.name || '' : await saveRecruiterName(values.recruiter);
    const savedShare = await api(id ? `/ta-cv-shares/${encodeURIComponent(id)}` : '/ta-cv-shares', id ? 'PUT' : 'POST', values);
    $('#cvShareDialog').close(); applyCvShareRecord(savedShare);
    $('#workspaceMessage').textContent = id ? 'CV share updated.' : 'CV share saved.'; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#cvShareFormError').textContent = error.message; }
  finally { button.disabled = false; }
}
async function encodeCvFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
$('#cvShareForm').elements.cvStage.addEventListener('change', () => { cvStageManuallySelected = true; });
$('#cvStageCvFile').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  const requestId = ++cvStageDetectionSequence;
  const button = $('#saveCvShare'), status = $('#cvStageCvStatus');
  cvStageManuallySelected = false;
  button.disabled = true;
  status.textContent = 'Reading CV for an explicit stage/status…';
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('CV files must be 10 MB or smaller.');
    const result = await api('/ta-cv-shares/detect-stage', 'POST', { name: file.name, data: await encodeCvFile(file) });
    if (requestId !== cvStageDetectionSequence) return;
    if (result.stage) {
      if (!cvStageManuallySelected) $('#cvShareForm').elements.cvStage.value = result.stage;
      status.textContent = cvStageManuallySelected
        ? `CV mentions “${result.stage}”; your manual selection was kept.`
        : `Detected “${result.stage}”. Please review or change it before saving.`;
    } else {
      status.textContent = 'No single explicit CV stage/status was found; the current selection is unchanged.';
    }
  } catch (error) {
    if (requestId === cvStageDetectionSequence) status.textContent = error.message;
  } finally {
    if (requestId === cvStageDetectionSequence) button.disabled = false;
  }
});
function pastedShareDate(value) {
  const input = String(value || '').replace(/[\u200B\uFEFF]/g, '').trim();
  if (!input || /^[-–”?n/a]+$/i.test(input)) return '';
  if (/^\d{4,6}(?:\.\d+)?$/.test(input)) {
    const serial = Number(input);
    if (serial >= 20000 && serial <= 100000) {
      const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    }
  }
  let match = input.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = input.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (match) { let [, day, month, year] = match; if (Number(day) <= 12 && Number(month) > 12) [day, month] = [month, day]; if (Number(year) < 100) year = String(Number(year) < 50 ? 2000 + Number(year) : 1900 + Number(year)); return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`; }
  match = input.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s/.-]+([a-z]{3,9})[,.\s/-]+(\d{4})$/i);
  if (match) {
    const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const month = months[match[2].slice(0, 3).toLowerCase()], day = Number(match[1]), year = Number(match[3]);
    if (month) { const date = new Date(Date.UTC(year, month - 1, day)); if (year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; }
  }
  const parsed = Date.parse(input);
  return Number.isNaN(parsed) ? '' : localDateKey(new Date(parsed));
}
function pastedShareEmail(value) {
  const text = String(value || '').trim().replace(/^email\s*:\s*/i, '').trim();
  const address = text.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/i);
  return address ? address[0] : text;
}
function inferCvPasteOffset(row, dateIndex, emailIndex) {
  let bestOffset = 0, bestScore = 0;
  for (let offset = -2; offset <= 2; offset++) {
    let score = 0;
    if (pastedShareDate(row[dateIndex + offset])) score += 2;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pastedShareEmail(row[emailIndex + offset]))) score += 2;
    if (score > bestScore || (score === bestScore && score > 0 && Math.abs(offset) < Math.abs(bestOffset))) {
      bestScore = score; bestOffset = offset;
    }
  }
  return bestOffset;
}
function parsePastedCvShares(input) {
  const sourceRows = String(input || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.split('\t').map(value => value.trim()));
  const fields = ['sharedAt', 'recruiter', 'shareStatus', 'company', 'role', 'candidateName', 'designation', 'location', 'workLocation', 'experience', 'currentCompany', 'currentCtc', 'expectedCtc', 'noticePeriod', 'remarks', 'phone', 'email'];
  const headerAliases = {
    sharedAt: ['date', 'share date', 'shared date'], recruiter: ['recruiter', 'recruiter name', 'ta name'],
    shareStatus: ['share status', 'share status time', 'status time', 'status'], company: ['company', 'client'],
    role: ['profile', 'role', 'position'], candidateName: ['candidate', 'candidate name'], designation: ['designation', 'title'],
    location: ['location'], workLocation: ['work location'], experience: ['experience', 'total experience'],
    currentCompany: ['current company'], currentCtc: ['current ctc'], expectedCtc: ['expected ctc'],
    noticePeriod: ['notice period'], remarks: ['remarks', 'remark', 'comments'], phone: ['phone', 'mobile', 'contact'], email: ['email', 'email id']
  };
  const output = []; let currentDate = '', columnMap = null;
  for (let index = 0; index < sourceRows.length; index++) {
    let row = sourceRows[index];
    if (!row.some(Boolean)) continue;
    const normalized = row.map(normalizeHeader);
    if (normalized.some(value => ['candidate', 'candidate name'].includes(value))) {
      if (!normalized.some(value => headerAliases.recruiter.includes(value))) {
        return { rows: [], error: 'The header row must include a Recruiter or TA Name column.' };
      }
      columnMap = Object.fromEntries(fields.map(field => [field, normalized.findIndex(value => headerAliases[field].includes(value))]));
      const missing = fields.filter(field => columnMap[field] < 0);
      if (missing.length) return { rows: [], error: `The header row is missing these CV Shared columns: ${missing.join(', ')}.` };
      continue;
    }
    if (!columnMap && row[0] && row.slice(1).every(value => !value)) {
      const date = pastedShareDate(row[0]);
      if (date) { currentDate = date; continue; }
    }
    let leadingOffset = 0;
    // Some copied Excel ranges include one empty cell before the selected data.
    // Only discard it when the next cell is clearly the date column.
    if (!columnMap && row[0] === '' && pastedShareDate(row[1]) && row.length >= 17) leadingOffset = 1;
    if (leadingOffset) row = row.slice(leadingOffset);
    if (columnMap) {
      const dataOffset = inferCvPasteOffset(row, columnMap.sharedAt, columnMap.email);
      const record = Object.fromEntries(fields.map(field => [field, row[columnMap[field] + dataOffset] || '']));
      if (!record.candidateName) continue;
      record.sharedAt = pastedShareDate(record.sharedAt) || '';
      output.push(record);
      continue;
    }
    // Rows with a date in the first cell use all 17 expected columns. A date
    // band followed by the older 16-column layout remains supported as well.
    if (row.length > fields.length && row.slice(fields.length).every(value => !value)) row = row.slice(0, fields.length);
    if (row.length < 16 || row.length > fields.length) return { rows: [], error: `Row ${index + 1} must contain the 17 CV Shared columns in the expected order.` };
    const hasDateColumn = row.length === fields.length || Boolean(pastedShareDate(row[0]));
    while (row.length < fields.length) row.push('');
    const values = hasDateColumn ? row : [currentDate, ...row.slice(0, 16)];
    const record = Object.fromEntries(fields.map((field, fieldIndex) => [field, values[fieldIndex] || '']));
    if (!record.candidateName) continue;
    record.recruiter = '';
    record.sharedAt = pastedShareDate(record.sharedAt) || '';
    output.push(record);
  }
  return { rows: output, error: '' };
}
async function importPastedCvShares(event) {
  event.preventDefault();
  const textarea = $('#pasteCvSharesText'), button = $('#submitPasteCvShares'), errorBox = $('#pasteCvSharesError');
  errorBox.textContent = '';
  const parsed = parsePastedCvShares(textarea.value);
  if (parsed.error) { errorBox.textContent = parsed.error; return; }
  const rows = parsed.rows;
  if (!rows.length) { errorBox.textContent = 'No CV share rows found. Copy rows in the CV Shared worksheet layout, including the Candidate column.'; return; }
  if (rows.length > 10000) { errorBox.textContent = 'Paste up to 10,000 rows at a time.'; return; }
  button.disabled = true; button.textContent = `Importing ${rows.length} rows…`;
  try {
    const result = await api('/ta-cv-shares/import', 'POST', { rows });
    $('#pasteCvSharesDialog').close(); textarea.value = '';
    await Promise.all([loadCvShares(), loadRecruiters(false)]);
    $('#workspaceMessage').textContent = `Paste import complete: ${result.imported} imported, ${result.repaired || 0} corrected, ${result.removedHeaders || 0} shifted header rows removed, ${result.duplicates} duplicates skipped, ${result.blank} blank rows skipped.`;
    $('#workspaceMessage').hidden = false;
  } catch (error) { errorBox.textContent = error.message; }
  finally { button.disabled = false; button.textContent = 'Import pasted rows'; }
}
let importWorkbook = null, importFile = null, importFileBase64 = '', importSheets = [], activeImportSheet = '', importContextKind = '', importContextLabel = '';
const normalizeHeader = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function worksheetType(name) {
  const value = normalizeHeader(name);
  if (value.includes('cv') && value.includes('shared')) return 'CV sharing';
  if (value.includes('interview')) return 'Interview tracker';
  if (value.includes('shortlist') || value.includes('offer')) return 'Shortlisted / offered';
  if (value.includes('weekly')) return 'Weekly summary';
  if (value.includes('fint') || value.includes('sol')) return 'Candidate sourcing';
  return 'Historical worksheet';
}
function worksheetTypeLabel(kind, sheetName = '') {
  if (kind === 'Shortlisted / offered') {
    if (importContextLabel) return importContextLabel;
    return normalizeHeader(sheetName).includes('join') ? 'Joined / Offered' : 'Shortlisted';
  }
  return kind;
}
function worksheetHeader(grid, kind) {
  const aliases = kind === 'Interview tracker'
    ? [['candidate', 'candidate name', 'name'], ['recruiter', 'recruiter name', 'ta name']]
    : kind === 'Shortlisted / offered'
    ? [['ta name', 'recruiter'], ['candidate']]
    : kind === 'Candidate sourcing' ? [['candidate name', 'candidate'], ['skill', 'profile']] : [];
  let best = -1, score = 0;
  grid.forEach((row, index) => {
    const values = row.map(normalizeHeader), found = aliases.reduce((n, group) => n + Number(values.some(value => group.includes(value))), 0);
    if (found > score) { best = index; score = found; }
  });
  return best;
}
function previewInterviewRows(grid) {
  const aliases = {
    candidate: ['candidate', 'candidate name', 'name'], recruiter: ['recruiter', 'recruiter name', 'ta name'],
    date: ['interview date', 'date'], company: ['company', 'client'], profile: ['profile', 'role', 'position'],
    mode: ['mode', 'interview mode', 'interview type', 'type'], time: ['time', 'interview time'],
    candidateStatus: ['candidate status', 'candidate interview status', 'interview status', 'status'],
    clientStatus: ['client status', 'company status', 'client feedback'],
    contact: ['contact details', 'contact'], email: ['email', 'email id'], phone: ['phone', 'mobile', 'phone number'],
    remarks: ['remarks', 'remark', 'feedback', 'comments']
  };
  const headerIndex = grid.findIndex(row => {
    const values = row.map(normalizeHeader);
    return aliases.candidate.some(alias => values.includes(alias));
  });
  const find = (headers, field) => headers.findIndex(value => aliases[field].includes(value));
  const headers = headerIndex >= 0 ? grid[headerIndex].map(normalizeHeader) : [];
  const columns = headerIndex >= 0 ? {
    candidate: find(headers, 'candidate'), recruiter: find(headers, 'recruiter'), date: find(headers, 'date'),
    company: find(headers, 'company'), profile: find(headers, 'profile'), mode: find(headers, 'mode'), time: find(headers, 'time'),
    candidateStatus: find(headers, 'candidateStatus'), clientStatus: find(headers, 'clientStatus'),
    contact: find(headers, 'contact'), email: find(headers, 'email'), phone: find(headers, 'phone')
  } : { candidate: 0, recruiter: -1, date: 2, company: 3, profile: 4, mode: 5, time: 6, candidateStatus: 7, clientStatus: 8, contact: 9, email: -1, phone: -1 };
  const remarksColumns = headerIndex < 0 ? [10] : headers.map((value, index) => aliases.remarks.includes(value) ? index : -1).filter(index => index >= 0);
  const rows = [];
  (headerIndex >= 0 ? grid.slice(headerIndex + 1) : grid).forEach((source, index) => {
    const get = field => columns[field] < 0 ? '' : String(source[columns[field]] ?? '').trim();
    const candidate = get('candidate');
    if (!candidate || normalizeHeader(candidate).includes('candidate')) return;
    const date = get('date');
    const contactDetails = get('contact') || [get('email'), get('phone')].filter(Boolean).join(' · ');
    const remarks = [...new Set(remarksColumns.map(column => String(source[column] ?? '').trim()).filter(Boolean))].join('\n');
    rows.push({ excelRow: headerIndex >= 0 ? headerIndex + index + 2 : index + 1, candidate, recruiter: get('recruiter'), date: date ? pastedShareDate(date) || date : '', company: get('company'), profile: get('profile'), mode: get('mode'), time: formatInterviewTime(get('time')), candidateStatus: get('candidateStatus'), clientStatus: get('clientStatus'), contactDetails, remarks });
  });
  return { rows, headerIndex, hasRecruiterColumn: headerIndex >= 0 && columns.recruiter >= 0 };
}
function sheetGrid(sheet) {
  const originalRef = sheet['!ref']; let minRow = Infinity, minCol = Infinity, maxRow = -1, maxCol = -1;
  for (const address of Object.keys(sheet)) {
    if (address[0] === '!' || !/^[A-Z]{1,3}\d+$/.test(address)) continue;
    const cell = sheet[address]; if (!cell || (cell.v === undefined && !cell.f)) continue;
    const point = XLSX.utils.decode_cell(address); minRow = Math.min(minRow, point.r); minCol = Math.min(minCol, point.c); maxRow = Math.max(maxRow, point.r); maxCol = Math.max(maxCol, point.c);
  }
  if (maxRow >= 0) sheet['!ref'] = XLSX.utils.encode_range({ s: { r: minRow, c: minCol }, e: { r: maxRow, c: maxCol } });
  let grid;
  try { grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: true }); }
  finally { sheet['!ref'] = originalRef; }
  for (const merge of sheet['!merges'] || []) {
    const value = grid[merge.s.r]?.[merge.s.c];
    if (value === undefined || value === '') continue;
    for (let r = merge.s.r; r <= Math.min(merge.e.r, merge.s.r + 30); r++) {
      grid[r] ||= [];
      for (let c = merge.s.c; c <= Math.min(merge.e.c, merge.s.c + 30); c++) if (grid[r][c] === '' || grid[r][c] === undefined) grid[r][c] = value;
    }
  }
  return grid;
}
function previewCvSharedRows(grid) {
  const fields = ['sharedAt', 'recruiter', 'shareStatus', 'company', 'role', 'candidateName', 'designation', 'location', 'workLocation', 'experience', 'currentCompany', 'currentCtc', 'expectedCtc', 'noticePeriod', 'remarks', 'phone', 'email'];
  const aliases = {
    sharedAt: ['date', 'share date', 'shared date'], recruiter: ['recruiter', 'recruiter name', 'ta name'],
    shareStatus: ['share status', 'share status time', 'status time', 'status'], company: ['company', 'client'],
    role: ['profile', 'role', 'position'], candidateName: ['candidate', 'candidate name'], designation: ['designation', 'title'],
    location: ['location'], workLocation: ['work location'], experience: ['experience', 'total experience'],
    currentCompany: ['current company'], currentCtc: ['current ctc'], expectedCtc: ['expected ctc'],
    noticePeriod: ['notice period'], remarks: ['remarks', 'remark', 'comments'], phone: ['phone', 'mobile', 'contact'], email: ['email', 'email id']
  };
  const headerIndex = grid.findIndex((row, index) => index < 30 && ['sharedAt', 'recruiter', 'candidateName'].every(field => row.map(normalizeHeader).some(value => aliases[field].includes(value))));
  if (headerIndex < 0) return { rows: [], error: 'Could not find a CV Shared header with Date, Recruiter, and Candidate columns. Headerless imports leave recruiter unassigned.' };
  const headers = grid[headerIndex].map(normalizeHeader);
  const columns = Object.fromEntries(fields.map(field => [field, headers.findIndex(value => aliases[field].includes(value))]));
  const missing = fields.filter(field => columns[field] < 0);
  if (missing.length) return { rows: [], error: `The header row is missing: ${missing.join(', ')}.` };
  if (new Set(fields.map(field => columns[field])).size !== fields.length) return { rows: [], error: 'The header row must map each of the 17 CV Shared fields to a separate column.' };
  const rows = [];
  for (let index = headerIndex + 1; index < grid.length; index++) {
    const source = grid[index];
    if (!source.some(value => String(value ?? '').trim())) continue;
    if (['sharedAt', 'recruiter', 'candidateName'].every(field => source.map(normalizeHeader).some(value => aliases[field].includes(value)))) continue;
    const record = Object.fromEntries(fields.map(field => [field, String(source[columns[field]] ?? '').trim()]));
    if (!record.candidateName || normalizeHeader(record.candidateName) === 'candidate') continue;
    if (record.sharedAt && !pastedShareDate(record.sharedAt)) return { rows: [], error: `Excel row ${index + 1} has an invalid Date value: “${record.sharedAt}”?.` };
    record.sharedAt = pastedShareDate(record.sharedAt) || '';
    rows.push(record);
  }
  return { rows, error: '' };
}
function renderImportSheetList() {
  $('#importSheetChoices').innerHTML = importSheets.map(sheet => `<label class="import-sheet-choice"><input type="checkbox" data-import-worksheet="${escapeHTML(sheet.name)}" ${sheet.selected ? 'checked' : ''}><span>${escapeHTML(sheet.name)}${sheet.hidden ? ' (hidden)' : ''}</span><small>${escapeHTML(worksheetTypeLabel(sheet.kind, sheet.name))} — ${sheet.populatedRows} rows</small></label>`).join('');
  $('#importSheet').innerHTML = importSheets.map(sheet => `<option value="${escapeHTML(sheet.name)}" ${sheet.name === activeImportSheet ? 'selected' : ''}>${escapeHTML(sheet.name)}${sheet.hidden ? ' (hidden)' : ''}</option>`).join('');
  $('#confirmImport').disabled = !importSheets.some(sheet => sheet.selected);
  $('#confirmImportOne').disabled = !activeImportSheet;
  renderImportSheetPreview();
}
function renderImportSheetPreview() {
  const sheet = importSheets.find(item => item.name === activeImportSheet);
  if (!sheet) return;
  const nonempty = sheet.grid.map((row, index) => ({ row, index })).filter(item => item.row.some(value => String(value ?? '').trim()));
  const headerIndex = sheet.headerIndex;
  if (sheet.kind === 'Interview tracker') {
    const parsed = previewInterviewRows(sheet.grid);
    const fields = ['candidate', 'recruiter', 'date', 'company', 'profile', 'mode', 'time', 'candidateStatus', 'clientStatus', 'contactDetails', 'remarks'];
    const labels = ['Candidate', 'Recruiter', 'Interview Date', 'Company', 'Profile', 'Mode', 'Time', 'Candidate Status', 'Client Status', 'Contact Details', 'Remarks'];
    const recruiterNote = parsed.hasRecruiterColumn ? '' : ' Recruiter will remain unassigned because no Recruiter/TA Name header was found.';
    $('#importSheetDetails').textContent = `Interview tracker: mapped to the 11 tracker columns in order; ${parsed.rows.length} candidate interview rows ready.${recruiterNote}`;
    $('#importPreviewHead').innerHTML = `<tr><th>Excel row</th>${labels.map(label => `<th>${escapeHTML(label)}</th>`).join('')}</tr>`;
    $('#importPreviewRows').innerHTML = parsed.rows.slice(0, 18).map(row => `<tr><td>${row.excelRow}</td>${fields.map(field => `<td>${escapeHTML(row[field])}</td>`).join('')}</tr>`).join('');
    return;
  }
  if (sheet.kind === 'CV sharing') {
    const parsed = previewCvSharedRows(sheet.grid);
    if (parsed.error) {
      $('#importSheetDetails').textContent = parsed.error;
      $('#importPreviewHead').innerHTML = '';
      $('#importPreviewRows').innerHTML = '';
      return;
    }
    const labels = ['Date', 'Recruiter', 'Share status / time', 'Company', 'Profile', 'Candidate', 'Designation', 'Location', 'Work location', 'Experience', 'Current company', 'Current CTC', 'Expected CTC', 'Notice period', 'Remarks', 'Phone', 'Email'];
    const fields = ['sharedAt', 'recruiter', 'shareStatus', 'company', 'role', 'candidateName', 'designation', 'location', 'workLocation', 'experience', 'currentCompany', 'currentCtc', 'expectedCtc', 'noticePeriod', 'remarks', 'phone', 'email'];
    $('#importSheetDetails').textContent = `CV Shared: header mapped across all 17 columns; ${parsed.rows.length} candidate rows ready. Preview shows mapped values before import.`;
    $('#importPreviewHead').innerHTML = `<tr><th>Excel row</th>${labels.map(label => `<th>${escapeHTML(label)}</th>`).join('')}</tr>`;
    $('#importPreviewRows').innerHTML = parsed.rows.slice(0, 18).map((row, index) => `<tr><td>${headerIndex + index + 2}</td>${fields.map(field => `<td>${escapeHTML(row[field])}</td>`).join('')}</tr>`).join('');
    return;
  }
  let mapping = 'Detected layout: ' + worksheetTypeLabel(sheet.kind, sheet.name);
  if (sheet.kind === 'CV sharing') mapping += ' · date bands plus recruiter, share status/time, company, profile, candidate, designation, locations, experience, current company, CTC, notice period, remarks, phone and email';
  else if (sheet.kind === 'Interview tracker') mapping += ' · Candidate, recruiter, interview date, company, profile, mode, time, candidate status, client status, contact details and remarks mapped by heading';
  else if (sheet.kind === 'Shortlisted / offered') mapping += headerIndex >= 0
    ? ` — header row ${headerIndex + 1}; TA name, month, company, profile, candidate, status, final call, joining date and remarks mapped by heading`
    : ' — no header detected; standard column order will be used, but recruiter will remain unassigned';
  else if (sheet.kind === 'Candidate sourcing') mapping += headerIndex >= 0
    ? ` ? header row ${headerIndex + 1}; date, skill, candidate name, mobile, email and status/feedback mapped by heading`
    : ' ? no header detected; standard column order will be used';
  else if (sheet.kind === 'Weekly summary') mapping += ' ? original cells, merged ranges, row order and blank rows retained';
  $('#importSheetDetails').textContent = `${mapping}. ${sheet.merges} merged ranges preserved.`;
  const cols = Math.max(1, Math.min(14, ...[14, ...nonempty.slice(0, 8).map(item => item.row.length)]));
  const display = nonempty.slice(0, 18);
  $('#importPreviewHead').innerHTML = `<tr><th>Excel row</th>${Array.from({ length: cols }, (_, i) => `<th>${String.fromCharCode(65 + (i % 26))}${i >= 26 ? '?' : ''}</th>`).join('')}</tr>`;
  $('#importPreviewRows').innerHTML = display.map(({ row, index }) => `<tr><td>${index + 1}</td>${Array.from({ length: cols }, (_, i) => `<td>${escapeHTML(row[i] ?? '')}</td>`).join('')}</tr>`).join('');
}
async function loadImportFile(file) {
  $('#importError').textContent = '';
  $('#importWorkbookSummary').textContent = 'Reading workbook and preparing worksheet previews…';
  if (!window.XLSX) throw new Error('The Excel reader did not load. Refresh the page and try again.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Excel workbooks are limited to 20 MB.');
  const bytes = await file.arrayBuffer();
  importWorkbook = XLSX.read(bytes, { type: 'array', cellDates: true, bookSheets: false });
  if (!importWorkbook.SheetNames.length) throw new Error('This workbook has no worksheets.');
  importFile = file;
  const reader = new FileReader();
  importFileBase64 = await new Promise((resolve, reject) => { reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = () => reject(new Error('Could not read the selected workbook.')); reader.readAsDataURL(file); });
  importSheets = importWorkbook.SheetNames.map(name => {
    const sheet = importWorkbook.Sheets[name], grid = sheetGrid(sheet), kind = worksheetType(name), hidden = Boolean(importWorkbook.Workbook?.Sheets?.find(item => item.name === name)?.Hidden);
    const headerIndex = worksheetHeader(grid, kind);
    return { name, grid, kind, hidden, headerIndex, merges: sheet['!merges']?.length || 0, populatedRows: grid.filter(row => row.some(value => String(value ?? '').trim())).length, selected: !importContextKind || kind === importContextKind };
  });
  activeImportSheet = (importSheets.find(sheet => sheet.selected) || importSheets[0])?.name || '';
  $('#importWorkbookSummary').textContent = `${importSheets.length} worksheets detected, including hidden sheets. Select any combination to import.`;
  $('#importWorksheets').hidden = false;
  renderImportSheetList();
}
function preparePastedTracker() {
  $('#importError').textContent = '';
  const input = $('#trackerPasteText').value.trim();
  if (!input) { $('#importError').textContent = 'Copy cells from Excel and paste them into the box first.'; return; }
  if (!window.XLSX) { $('#importError').textContent = 'The Excel reader did not load. Refresh the page and try again.'; return; }
  const source = input.replace(/^\uFEFF/, ''), grid = [], row = []; let cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') { if (quoted && source[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (char === '\t' && !quoted) { row.push(cell.trim()); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) { if (char === '\r' && source[i + 1] === '\n') i++; row.push(cell.trim()); grid.push(row.splice(0)); cell = ''; }
    else cell += char;
  }
  if (cell || row.length) { row.push(cell.trim()); grid.push(row); }
  if (grid.length > 10000) { $('#importError').textContent = 'Paste up to 10,000 rows at a time.'; return; }
  const name = $('#trackerPasteType').value, workbook = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet(grid);
  XLSX.utils.book_append_sheet(workbook, sheet, name);
  const base64 = XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' });
  if (base64.length > 28_000_000) { $('#importError').textContent = 'This pasted sheet is over the 20 MB import limit. Paste fewer rows at a time.'; return; }
  importWorkbook = workbook; importFile = { name: `pasted-${name.replace(/\s+/g, '-').toLowerCase()}.xlsx` }; importFileBase64 = base64;
  const kind = worksheetType(name), headerIndex = worksheetHeader(grid, kind);
  importSheets = [{ name, grid, kind, hidden: false, headerIndex, merges: 0, populatedRows: grid.filter(row => row.some(value => String(value ?? '').trim())).length, selected: true }];
  activeImportSheet = name;
  $('#importWorkbookSummary').textContent = `1 pasted worksheet ready to import (${importSheets[0].populatedRows} populated rows).`;
  $('#importWorksheets').hidden = false;
  renderImportSheetList();
}
async function submitHistoricalImport(names, individual = false) {
  const button = individual ? $('#confirmImportOne') : $('#confirmImport');
  button.disabled = true; button.textContent = 'Importing…'; $('#importError').textContent = '';
  try {
    for (const name of names) {
      const sheet = importSheets.find(item => item.name === name);
      if (sheet?.kind !== 'CV sharing') continue;
      const preview = previewCvSharedRows(sheet.grid);
      if (preview.error) throw new Error(`${sheet.name}: ${preview.error}`);
    }
    const result = await api('/ta-imports', 'POST', { workbookBase64: importFileBase64, sourceName: importFile?.name || 'Historical workbook', sheets: names });
    const details = result.worksheets.map(sheet => {
      if (sheet.status === 'imported') return `${sheet.name}: ${sheet.recordsImported} records processed, ${sheet.candidatesCreated} new candidates, ${sheet.interviewsAdded} interviews${sheet.rowsSkippedMissingCandidate ? `, ${sheet.rowsSkippedMissingCandidate} row(s) skipped because Candidate was blank` : ''}`;
      const previous = result.report?.worksheets?.find(item => item.name === sheet.name);
      return `${sheet.name}: already imported (${previous?.candidatesCreated || 0} candidates and ${previous?.interviewsAdded || 0} interviews were imported earlier)`;
    }).join('\n');
    $('#trackerImportDialog').close();
    await loadTalentWorkspaceData(); await loadImportReports();
    const alreadyImported = result.worksheets.length > 0 && result.worksheets.every(sheet => sheet.status === 'already imported');
    const matchedExisting = !alreadyImported && result.candidatesCreated === 0 && result.interviewsAdded === 0 && (result.cvSharesAdded || 0) === 0 && result.duplicatesSkipped > 0;
    $('#workspaceMessage').textContent = alreadyImported
      ? `This workbook was imported earlier. No duplicate records were added; the existing records remain in your trackers.\n${details}`
      : matchedExisting
        ? `The worksheet rows were checked against existing records. No duplicates were added; existing candidate and interview data remains in your trackers.\n${details}`
        : `Historical import report\n${details}\nNew in this run: ${result.candidatesCreated} candidates, ${result.interviewsAdded} interview rounds and ${result.cvSharesAdded || 0} CV shares; ${result.duplicatesSkipped} exact duplicates skipped${result.rowsSkippedMissingCandidate ? `; ${result.rowsSkippedMissingCandidate} row(s) without a Candidate value skipped` : ''}. Original worksheet data was archived.`;
    $('#workspaceMessage').hidden = false;
  } catch (error) { $('#importError').textContent = error.message; }
  finally { button.textContent = individual ? 'Import this worksheet' : 'Import selected worksheets'; button.disabled = individual ? !activeImportSheet : !importSheets.some(sheet => sheet.selected); }
}
let importReports = [];
async function loadImportReports() {
  if (talentSession?.role === 'recruiter') return;
  try {
    importReports = await api('/ta-imports');
    const existing = new Set(importReports.map(item => item.id));
    for (const id of selectedImportArchiveIds) if (!existing.has(id)) selectedImportArchiveIds.delete(id);
    const importTotals = importReports.reduce((totals, item) => ({
      candidates: totals.candidates + (Number(item.report?.candidatesCreated) || 0),
      interviews: totals.interviews + (Number(item.report?.interviewsAdded) || 0),
      cvShares: totals.cvShares + (Number(item.report?.cvSharesAdded) || 0)
    }), { candidates: 0, interviews: 0, cvShares: 0 });
    renderSectionMetrics('#importHistoryMetrics', [
      ['Workbooks', importReports.length],
      ['Candidates imported', importTotals.candidates],
      ['Interview rounds', importTotals.interviews],
      ['CV shares', importTotals.cvShares]
    ]);
    const importMetric = activeSectionMetrics['#importHistoryMetrics'];
    const visibleReports = importReports.filter(item => importMetric === 'Candidates imported' ? Number(item.report?.candidatesCreated) > 0 : importMetric === 'Interview rounds' ? Number(item.report?.interviewsAdded) > 0 : importMetric === 'CV shares' ? Number(item.report?.cvSharesAdded) > 0 : true);
    $("#historicalImportReports").innerHTML = visibleReports.map(item => `<article class="historical-import-report"><label class="archive-select"><input type="checkbox" data-import-archive-select="${escapeHTML(item.id)}" ${selectedImportArchiveIds.has(item.id) ? "checked" : ""} aria-label="Select archived workbook ${escapeHTML(item.sourceName)}"></label><div class="archive-report-main"><strong>${escapeHTML(item.sourceName)}</strong><small>${escapeHTML(new Date(item.importedAt).toLocaleString())}</small><span>${(item.report?.worksheets || []).map(sheet => `${escapeHTML(sheet.name)} (${sheet.populatedRows} rows)`).join(" | ")}</span><small>${item.report?.candidatesCreated || 0} candidates | ${item.report?.interviewsAdded || 0} interview rounds | ${item.report?.cvSharesAdded || 0} CV shares | original workbook archived</small><div class="archive-report-actions"><a href="/api/ta-imports/${encodeURIComponent(item.id)}.xlsx">Download archived workbook</a><button class="action-button" type="button" data-edit-import-archive="${escapeHTML(item.id)}">Rename</button><button class="action-button delete" type="button" data-delete-import-archive="${escapeHTML(item.id)}">Delete archive</button></div></div></article>`).join("") || "<p class=\"empty-state compact\">No matching import records.</p>";
    $("#selectedImportArchiveCount").textContent = selectedImportArchiveIds.size;
    $("#clearImportArchiveSelection").disabled = selectedImportArchiveIds.size === 0;
    $("#deleteSelectedImportArchives").disabled = selectedImportArchiveIds.size === 0;
    $("#selectAllImportArchives").disabled = importReports.length === 0;
    const visibleIds = visibleReports.map(item => item.id), selectedVisible = visibleIds.filter(id => selectedImportArchiveIds.has(id)).length;
    $("#selectAllImportArchives").checked = visibleIds.length > 0 && selectedVisible === visibleIds.length;
    $("#selectAllImportArchives").indeterminate = selectedVisible > 0 && selectedVisible < visibleIds.length;
  } catch (error) {
    $('#importHistoryMetrics').replaceChildren();
    $('#historicalImportReports').innerHTML = `<p class="empty-state compact">Could not load import history: ${escapeHTML(error.message)}</p>`;
  }
}
function openHistoricalImport(contextKind = '', pasteType = '', displayLabel = '') {
  importContextKind = contextKind;
  importContextLabel = displayLabel;
  $('#trackerImportForm').reset(); $('#trackerImportFile').value = ''; $('#importError').textContent = ''; $('#importWorksheets').hidden = true; importWorkbook = null; importFile = null; importFileBase64 = ''; importSheets = []; activeImportSheet = '';
  if (pasteType) $('#trackerPasteType').value = pasteType;
  $('#confirmImport').disabled = true; $('#confirmImportOne').disabled = true; $('#trackerImportDialog').showModal();
}
$('#importTracker').addEventListener('click', () => openHistoricalImport());
const trackerImportContexts = {
  interviews: ['Interview tracker', 'Interview Tracker', 'Interview Tracker'],
  shortlisted: ['Shortlisted / offered', 'Shortlisted Offered', 'Shortlisted / Offered / Joined'],
  weekly: ['Weekly summary', 'Weekly Tracker', 'Weekly Summary'],
  cvshares: ['CV sharing', 'CV Shared', 'CV Shared']
};
document.querySelectorAll('[data-tracker-import]').forEach(button => button.addEventListener('click', () => {
  const [kind, pasteType, displayLabel] = trackerImportContexts[button.dataset.trackerImport] || ['', '', ''];
  openHistoricalImport(kind, pasteType, displayLabel);
}));
$('#trackerImportFile').addEventListener('change', async event => { const file = event.target.files?.[0]; if (!file) return; try { await loadImportFile(file); } catch (error) { $('#importError').textContent = error.message; } });
$('#preparePastedTracker').addEventListener('click', preparePastedTracker);
$('#importSheet').addEventListener('change', () => { activeImportSheet = $('#importSheet').value; renderImportSheetPreview(); $('#confirmImportOne').disabled = !activeImportSheet; });
$('#importSheetChoices').addEventListener('change', event => { const input = event.target.closest('[data-import-worksheet]'); if (!input) return; const sheet = importSheets.find(item => item.name === input.dataset.importWorksheet); if (sheet) sheet.selected = input.checked; $('#confirmImport').disabled = !importSheets.some(item => item.selected); });
$('#confirmImportOne').addEventListener('click', () => submitHistoricalImport([activeImportSheet], true));
$('#confirmImport').addEventListener('click', () => submitHistoricalImport(importSheets.filter(sheet => sheet.selected).map(sheet => sheet.name)));
$('#trackerImportDialog').addEventListener('close', () => { const result = $('#workspaceMessage'); if (result.textContent.startsWith('Historical import report')) result.hidden = false; });
function activateTrackerTab(selected, persist = true) {
  const active = TRACKER_TABS.includes(selected) ? selected : 'pipeline';
  const activeButton = document.querySelector(`[data-tab="${active}"]`);
  document.querySelectorAll('[data-tab]').forEach(tab => tab.setAttribute('aria-selected', String(tab === activeButton)));
  document.querySelectorAll('.tracker-view').forEach(view => { view.hidden = view.id !== `${active}View`; });
  $('#cvSharedFilterControls').hidden = active !== 'cvshares';
  $('#cvShareBulkActions').hidden = selectedCvShareIds.size === 0 || active !== 'cvshares';
  syncSelectionUI();
  if (active === 'recruiters') renderRecruiterAnalytics();
  else renderHiringAnalytics();
  if (persist) saveTalentViewState({ tab: active });
}
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => {
  activateTrackerTab(button.dataset.tab);
  if (button.dataset.tab === 'recruiters') loadRecruitmentMis();
  if (button.dataset.tab === 'importhistory') loadImportReports();
}));
$('#filterMonth').value = /^(0[1-9]|1[0-2])$/.test(savedTalentViewState.month || '') ? savedTalentViewState.month : '';
$('#filterDate').value = /^\d{4}-\d{2}-\d{2}$/.test(savedTalentViewState.date || '') ? savedTalentViewState.date : '';
// Year options are populated after candidate and share data loads. Keep the saved
// value available so populateYearFilters can restore it when that list is built.
$('#filterYear').value = savedTalentViewState.year || '';
$('#recruiterFilter').value = savedTalentViewState.recruiter || '';
$('#dateSort').value = savedTalentViewState.sort === 'oldest' ? 'oldest' : 'newest';
if (savedTalentViewState.misCompany) $('#misCompanyFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(savedTalentViewState.misCompany)}">${escapeHTML(savedTalentViewState.misCompany)}</option>`);
activateTrackerTab(savedTalentViewState.tab || 'cvshares', false);
document.querySelectorAll('[data-add-candidate]').forEach(button => button.addEventListener('click', addCandidate));
document.querySelectorAll('.section-summary-metrics').forEach(root => root.addEventListener('click', event => {
  const card = event.target.closest('[data-summary-tab]');
  if (!card?.dataset.summaryTab) return;
  const selector = `#${root.id}`;
  activeSectionMetrics[selector] = activeSectionMetrics[selector] === card.dataset.summaryKey ? '' : card.dataset.summaryKey;
  activateTrackerTab(card.dataset.summaryTab);
  if (card.dataset.summaryTab === 'importhistory') loadImportReports();
  else render();
}));
document.querySelectorAll('[data-export]').forEach(button => button.addEventListener('click', exportExcel));
document.querySelectorAll('[data-search]').forEach(input => input.addEventListener('input', debounce(() => { cvSharePage = 0; importedSharePage = 0; renderTrackers(); })));
document.querySelectorAll('#interviewRows, #offerRows').forEach(body => body.addEventListener('change', async event => {
  const candidateStatus = event.target.closest('select[data-interview-candidate-status]');
  if (candidateStatus) {
    const candidate = candidates.find(item => item.id === candidateStatus.dataset.interviewCandidateStatus);
    if (!candidate) return;
    const index = Number(candidateStatus.dataset.interviewIndex);
    const entries = candidateInterviewEntries(candidate).map(interview => ({ ...interview }));
    if (!Number.isInteger(index) || !entries[index]) return;
    entries[index].candidateStatus = candidateStatus.value;
    try { applyCandidateRecord(await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'PUT', { interviews: entries })); }
    catch (error) { showError(error.message); renderTrackers(); }
    return;
  }
  const completedDate = event.target.closest('input[data-interview-completed-at]');
  if (completedDate) {
    const candidate = candidates.find(item => item.id === completedDate.dataset.interviewCompletedAt);
    if (!candidate) return;
    const index = Number(completedDate.dataset.interviewIndex);
    const entries = candidateInterviewEntries(candidate).map(interview => ({ ...interview }));
    if (!Number.isInteger(index) || !entries[index]) return;
    entries[index].completedAt = completedDate.value;
    try { applyCandidateRecord(await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'PUT', { interviews: entries })); }
    catch (error) { showError(error.message); renderTrackers(); }
    return;
  }
  const completion = event.target.closest('select[data-interview-completion]');
  if (completion) {
    const candidate = candidates.find(item => item.id === completion.dataset.interviewCompletion);
    if (!candidate) return;
    const index = Number(completion.dataset.interviewIndex);
    const entries = candidateInterviewEntries(candidate).map(interview => ({ ...interview }));
    if (!Number.isInteger(index) || !entries[index]) return;
    entries[index].completionStatus = completion.value;
    if (completion.value === 'Completed' && !entries[index].completedAt) entries[index].completedAt = entries[index].date || candidate.interviewDate || '';
    try { applyCandidateRecord(await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'PUT', { interviews: entries })); }
    catch (error) { showError(error.message); renderTrackers(); }
    return;
  }
  const select = event.target.closest('select[data-candidate-stage]'); if (!select) return;
  const candidate = candidates.find(c => c.id === select.dataset.candidateStage); if (!candidate) return;
  try { applyCandidateRecord(await api(`/candidates/${encodeURIComponent(candidate.id)}`, 'PUT', { stage: select.value })); }
  catch (error) { showError(error.message); select.value = candidate.stage; }
}));
document.querySelectorAll('#interviewRows, #offerRows').forEach(body => body.addEventListener('click', event => {
  const deleteRound = event.target.closest('[data-delete-interview]');
  if (deleteRound) {
    const c = candidates.find(item => item.id === deleteRound.dataset.deleteInterview);
    if (!c) return;
    const index = Number(deleteRound.dataset.interviewIndex);
    const entries = candidateInterviewEntries(c).map(interview => ({ ...interview }));
    if (!Number.isInteger(index) || !entries[index]) return;
    const dateLabel = deleteRound.dataset.interviewDate || 'this date';
    if (!confirm(`Delete the interview round dated ${dateLabel} for ${c.name}? Earlier or later rounds will remain.`)) return;
    entries.splice(index, 1);
    (async () => {
      try {
        const payload = entries.length ? { interviews: entries } : { interviews: [], clearInterviewData: true };
        applyCandidateRecord(await api(`/candidates/${encodeURIComponent(c.id)}`, 'PUT', payload));
        $('#workspaceMessage').textContent = 'Interview round deleted.';
        $('#workspaceMessage').hidden = false;
      } catch (error) { showError(error.message); }
    })();
    return;
  }
  const button = event.target.closest('[data-edit-candidate], [data-delete-candidate]'); if (!button) return;
  const c = candidates.find(item => item.id === (button.dataset.editCandidate || button.dataset.deleteCandidate));
  if (!c) return;
  if (button.hasAttribute('data-edit-candidate')) {
    const interviewIndex = button.dataset.editInterviewIndex === undefined ? undefined : Number(button.dataset.editInterviewIndex);
    openDialog(c, Number.isInteger(interviewIndex) ? interviewIndex : undefined);
  } else deleteCandidate(c);
}));
$('#trackerWeekStart').value = localDateKey(mondayFor(new Date()));
$('#trackerMonth').value = String(new Date().getMonth() + 1).padStart(2, '0');
$('#trackerYear').innerHTML = `<option value="${new Date().getFullYear()}">${new Date().getFullYear()}</option>`;
$('#trackerYear').value = String(new Date().getFullYear());
trackerPeriod = savedTalentViewState.trackerPeriod === 'monthly' ? 'monthly' : 'weekly';
if (/^\d{4}-\d{2}-\d{2}$/.test(savedTalentViewState.trackerWeekStart || '')) {
  $('#trackerWeekStart').value = localDateKey(mondayFor(new Date(`${savedTalentViewState.trackerWeekStart}T12:00:00`)));
}
if (/^(0[1-9]|1[0-2])$/.test(savedTalentViewState.trackerMonth || '')) $('#trackerMonth').value = savedTalentViewState.trackerMonth;
if (/^\d{4}$/.test(savedTalentViewState.trackerYear || '')) {
  if (![...$('#trackerYear').options].some(option => option.value === savedTalentViewState.trackerYear)) $('#trackerYear').insertAdjacentHTML('beforeend', `<option value="${savedTalentViewState.trackerYear}">${savedTalentViewState.trackerYear}</option>`);
  $('#trackerYear').value = savedTalentViewState.trackerYear;
}
$('#trackerRecruiterFilter').value = savedTalentViewState.trackerRecruiter || '';
$('#trackerCompanyFilter').value = savedTalentViewState.trackerCompany || '';
if (savedTalentViewState.trackerCompany) $('#trackerCompanyFilter').insertAdjacentHTML('beforeend', `<option value="${escapeHTML(savedTalentViewState.trackerCompany)}">${escapeHTML(savedTalentViewState.trackerCompany)}</option>`);
activeTrackerMetric = savedTalentViewState.trackerMetric === 'selectedOffered'
  ? 'offeredJoined'
  : ['cvShared', 'cvShortlisted', 'interviewShortlisted', 'interviewsConducted', 'offeredJoined', 'cvRejected', 'interviewRejected'].includes(savedTalentViewState.trackerMetric) ? savedTalentViewState.trackerMetric : '';
syncMisControlsFromTracker();
document.querySelectorAll('[data-mis-period]').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('[data-mis-period]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button)));
  applyMisControlsToTracker();
}));
$('#misWeekStart').addEventListener('change', () => {
  const date = new Date(`${$('#misWeekStart').value}T12:00:00`);
  if (!Number.isNaN(date.getTime())) { $('#misWeekStart').value = localDateKey(mondayFor(date)); applyMisControlsToTracker(); }
});
$('#misPreviousWeek').addEventListener('click', () => {
  const date = new Date(`${$('#misWeekStart').value}T12:00:00`); date.setDate(date.getDate() - 7);
  $('#misWeekStart').value = localDateKey(date); applyMisControlsToTracker();
});
$('#misNextWeek').addEventListener('click', () => {
  const date = new Date(`${$('#misWeekStart').value}T12:00:00`); date.setDate(date.getDate() + 7);
  $('#misWeekStart').value = localDateKey(date); applyMisControlsToTracker();
});
const shiftMisMonth = offset => {
  const date = new Date(Number($('#misYear').value), Number($('#misMonth').value) - 1 + offset, 1);
  $('#misMonth').value = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear());
  if (![...$('#misYear').options].some(option => option.value === year)) $('#misYear').insertAdjacentHTML('beforeend', `<option value="${year}">${year}</option>`);
  $('#misYear').value = year;
  applyMisControlsToTracker();
};
$('#misPreviousMonth').addEventListener('click', () => shiftMisMonth(-1));
$('#misNextMonth').addEventListener('click', () => shiftMisMonth(1));
$('#misMonth').addEventListener('change', applyMisControlsToTracker);
$('#misYear').addEventListener('change', applyMisControlsToTracker);
$('#misRecruiterFilter').addEventListener('change', applyMisControlsToTracker);
$('#misCompanyFilter').addEventListener('change', applyMisControlsToTracker);
document.querySelectorAll('[data-tracker-period]').forEach(button => button.addEventListener('click', () => {
  trackerPeriod = button.dataset.trackerPeriod;
  document.querySelectorAll('[data-tracker-period]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button)));
  $('#weeklyControls').hidden = trackerPeriod !== 'weekly';
  $('#monthlyControls').hidden = trackerPeriod !== 'monthly';
  persistTrackerViewState();
  loadRecruitmentTracker();
}));
document.querySelectorAll('[data-tracker-period]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.trackerPeriod === trackerPeriod)));
$('#weeklyControls').hidden = trackerPeriod !== 'weekly';
$('#monthlyControls').hidden = trackerPeriod !== 'monthly';
$('#trackerWeekStart').addEventListener('change', () => {
  const date = new Date(`${$('#trackerWeekStart').value}T12:00:00`);
  if (!Number.isNaN(date.getTime())) { $('#trackerWeekStart').value = localDateKey(mondayFor(date)); persistTrackerViewState(); loadRecruitmentTracker(); }
});
$('#recruiterWeekStart').addEventListener('change', () => {
  const date = new Date(`${$('#recruiterWeekStart').value}T12:00:00`);
  if (!Number.isNaN(date.getTime())) {
    const monday = localDateKey(mondayFor(date));
    $('#recruiterWeekStart').value = monday;
    $('#trackerWeekStart').value = monday;
    persistTrackerViewState();
    loadRecruitmentTracker();
  }
});
$('#previousTrackerPeriod').addEventListener('click', () => {
  const date = new Date(`${$('#trackerWeekStart').value}T12:00:00`); date.setDate(date.getDate() - 7);
  $('#trackerWeekStart').value = localDateKey(date); persistTrackerViewState(); loadRecruitmentTracker();
});
$('#nextTrackerPeriod').addEventListener('click', () => {
  const date = new Date(`${$('#trackerWeekStart').value}T12:00:00`); date.setDate(date.getDate() + 7);
  $('#trackerWeekStart').value = localDateKey(date); persistTrackerViewState(); loadRecruitmentTracker();
});
const changeTrackerMonth = offset => {
  const monthDate = new Date(Number($('#trackerYear').value), Number($('#trackerMonth').value) - 1 + offset, 1);
  $('#trackerMonth').value = String(monthDate.getMonth() + 1).padStart(2, '0');
  if (![...$('#trackerYear').options].some(option => option.value === String(monthDate.getFullYear()))) {
    $('#trackerYear').insertAdjacentHTML('beforeend', `<option value="${monthDate.getFullYear()}">${monthDate.getFullYear()}</option>`);
  }
  $('#trackerYear').value = String(monthDate.getFullYear());
  persistTrackerViewState();
  loadRecruitmentTracker();
};
$('#previousTrackerMonth').addEventListener('click', () => changeTrackerMonth(-1));
$('#nextTrackerMonth').addEventListener('click', () => changeTrackerMonth(1));
$('#trackerMonth').addEventListener('change', () => { persistTrackerViewState(); loadRecruitmentTracker(); });
$('#trackerYear').addEventListener('change', () => { persistTrackerViewState(); loadRecruitmentTracker(); });
$('#trackerRecruiterFilter').addEventListener('change', () => { persistTrackerViewState(); loadRecruitmentTracker(); });
$('#trackerCompanyFilter').addEventListener('change', () => {
  const company = $('#trackerCompanyFilter').value;
  const misCompany = $('#misCompanyFilter');
  if (company && ![...misCompany.options].some(option => option.value === company)) misCompany.insertAdjacentHTML('beforeend', `<option value="${escapeHTML(company)}">${escapeHTML(company)}</option>`);
  misCompany.value = company;
  persistDateFilters(); persistTrackerViewState();
  loadRecruitmentMis(); loadRecruitmentTracker();
});
const toggleTrackerMetric = event => {
  const card = event.target.closest('[data-tracker-metric]');
  if (!card) return;
  const key = card.dataset.trackerMetric;
  activeTrackerMetric = activeTrackerMetric === key ? '' : key;
  persistTrackerViewState();
  renderRecruitmentTracker();
  renderMisTrackerSummary();
};
$('#trackerMetrics').addEventListener('click', toggleTrackerMetric);
$('#misTrackerMetrics').addEventListener('click', toggleTrackerMetric);
const handleTrackerMetricDetailsClick = event => {
  if (event.target.closest('[data-close-tracker-details]')) {
    activeTrackerMetric = '';
    persistTrackerViewState();
    renderRecruitmentTracker();
    renderMisTrackerSummary();
    return;
  }
  const openRecord = event.target.closest('[data-open-linked-record]');
  if (openRecord) {
    const id = openRecord.dataset.openLinkedRecord;
    if (openRecord.dataset.linkedSource === 'cvshare') {
      const share = cvShares.find(item => item.id === id);
      if (share) openCvShareDialog(share);
    } else {
      const candidate = candidates.find(item => item.id === id);
      if (candidate) openDialog(candidate);
    }
    return;
  }
  const openTab = event.target.closest('[data-open-tracker-tab]');
  if (openTab) openLinkedTrackerTab(openTab.dataset.openTrackerTab, openTab.dataset.linkedQuery || '');
};
$('#trackerMetricDetails').addEventListener('click', handleTrackerMetricDetailsClick);
$('#misTrackerMetricDetails').addEventListener('click', handleTrackerMetricDetailsClick);
$('#createRecruiter')?.addEventListener('click', () => addRecruiterFromInput('#newRecruiterName'));
$('#exportRecruitmentMis').addEventListener('click', () => $('#exportTracker').click());
$('#exportTracker').addEventListener('click', () => {
  const range = currentTrackerRange(), params = new URLSearchParams({ report: 'tracker', view: trackerPeriod, ...range });
  if (talentSession?.role === 'recruiter') params.set('recruiter', talentSession.recruiter?.name || '');
  else if ($('#trackerRecruiterFilter').value) params.set('recruiter', $('#trackerRecruiterFilter').value);
  if ($('#trackerCompanyFilter').value) params.set('company', $('#trackerCompanyFilter').value);
  if (talentSession?.role !== 'recruiter' && !$('#trackerRecruiterFilter').value && $('#recruiterFilter').value) {
    params.set('recruiter', $('#recruiterFilter').value);
  }
  addGlobalRecruitmentFilters(params);
  location.href = `/api/ta-export.xlsx?${params}`;
});
document.querySelectorAll('[data-close-import]').forEach(button => button.addEventListener('click', () => $('#trackerImportDialog').close()));
const manageRecruiterDirectoryClick = async event => {
  const accountButton = event.target.closest('[data-set-recruiter-login]');
  if (accountButton) {
    $('#recruiterAccountId').value = accountButton.dataset.setRecruiterLogin;
    $('#recruiterAccountTitle').textContent = accountButton.dataset.recruiterEmail ? 'Reset recruiter login' : 'Set recruiter login';
    $('#recruiterAccountEmail').value = accountButton.dataset.recruiterEmail || '';
    $('#recruiterAccountPassword').value = ''; $('#recruiterAccountError').textContent = '';
    $('#recruiterAccountDialog').showModal();
    return;
  }
  const rename = event.target.closest('[data-rename-recruiter]'), remove = event.target.closest('[data-delete-recruiter]');
  try {
    if (rename) { const nextName = prompt('New recruiter name', rename.dataset.recruiterName); if (!nextName?.trim() || !rename.dataset.renameRecruiter) return; await api(`/ta-recruiters/${encodeURIComponent(rename.dataset.renameRecruiter)}`, 'PATCH', { name: nextName }); }
    else if (remove) { if (!remove.dataset.deleteRecruiter) return alert('This recruiter is from existing records and cannot be deleted from the directory yet.'); if (!confirm(`Delete ${remove.dataset.recruiterName} and its weekly entries? Assigned candidate, interview, and CV share records must be reassigned first.`)) return; await api(`/ta-recruiters/${encodeURIComponent(remove.dataset.deleteRecruiter)}`, 'DELETE'); }
    else return;
    await loadTalentWorkspaceData();
  } catch (error) { $('#trackerMessage').textContent = error.message; $('#trackerMessage').hidden = false; }
};
$('#recruiterDirectory')?.addEventListener('click', manageRecruiterDirectoryClick);
document.querySelectorAll('[data-close-recruiter-account]').forEach(button => button.addEventListener('click', () => $('#recruiterAccountDialog').close()));
$('#recruiterAccountForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#saveRecruiterAccount'); button.disabled = true;
  try {
    await api(`/ta-recruiters/${encodeURIComponent($('#recruiterAccountId').value)}/account`, 'PUT', { email: $('#recruiterAccountEmail').value, password: $('#recruiterAccountPassword').value });
    $('#recruiterAccountDialog').close(); await loadTalentWorkspaceData();
    $('#workspaceMessage').textContent = 'Recruiter login saved. Share the temporary password securely.'; $('#workspaceMessage').hidden = false;
  } catch (error) { $('#recruiterAccountError').textContent = error.message; }
  finally { button.disabled = false; }
});
function applyTalentRole() {
  const isRecruiter = talentSession?.role === 'recruiter';
  $('#profileName').textContent = talentSession?.recruiter?.name || 'Talent Acquisition';
  $('#profileRole').textContent = isRecruiter ? 'Recruiter' : 'Administrator';
  if (!isRecruiter) return;
  document.body.classList.add('recruiter-account');
  document.querySelector('.page-heading p').textContent = `Signed in as ${talentSession.recruiter?.name || 'recruiter'} — this workspace shows your assigned records.`;
  $('#importTracker').hidden = true;
  document.querySelector('.historical-imports').hidden = true;
  document.querySelector('.historical-imported-records h2').textContent = 'Your imported CV share records';
  document.querySelector('.historical-imported-records .panel-heading p').textContent = 'Review imported CV share rows assigned to your recruiter account. Historical workbook archives remain available to the Talent Acquisition administrator.';
  $('#historyAddRecruiter').hidden = true;
  $('#importedShareRecruiter').parentElement.hidden = true;
  $('#assignImportedShareRecruiter').hidden = true;
  document.querySelector('.recruiter-filter').hidden = true;
  $('#trackerRecruiterFilter').parentElement.hidden = true;
  document.querySelectorAll('.recruiter-management').forEach(section => { section.hidden = true; });
  $('#recruiterFilter').disabled = true;
  $('#recruiterFilter').value = talentSession.recruiter?.name || '';
  const candidateRecruiter = $('#candidateForm').elements.recruiter;
  candidateRecruiter.value = talentSession.recruiter?.name || ''; candidateRecruiter.readOnly = true;
  const shareRecruiter = $('#cvShareForm').elements.recruiter;
  shareRecruiter.value = talentSession.recruiter?.name || ''; shareRecruiter.readOnly = true;
  $('#importedShareBulkActions').hidden = true;
  if (['recruiters', 'importhistory'].includes(readTalentViewState().tab)) activateTrackerTab('pipeline');
}
$('#recruiterAccountDialog').addEventListener('close', () => { $('#recruiterAccountForm').reset(); $('#recruiterAccountError').textContent = ''; });
populateStageOptions();
(async () => {
  try { talentSession = await api('/auth/session'); }
  catch (_) { talentSession = null; }
  applyTalentRole();
  const initialLoads = [loadTalentWorkspaceData(true)];
  if (talentSession?.role !== 'recruiter') initialLoads.push(loadImportReports());
  await Promise.all(initialLoads);
  const savedScroll = Number(sessionStorage.getItem(TALENT_SCROLL_STATE_KEY) || 0);
  if (savedScroll > 0) requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, savedScroll)));
  if (talentSession?.role === 'recruiter') {
    const filter = $('#recruiterFilter');
    filter.value = talentSession.recruiter?.name || '';
    $('#trackerRecruiterFilter').value = talentSession.recruiter?.name || '';
    render(); renderWeekly();
  }
})();
window.addEventListener('beforeunload', () => {
  try { sessionStorage.setItem(TALENT_SCROLL_STATE_KEY, String(window.scrollY)); } catch { /* Ignore unavailable session storage. */ }
  persistDateFilters();
  persistTrackerViewState();
});
