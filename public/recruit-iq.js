'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const SIDEBAR_VISIBILITY_KEY = 'righthead-sidebar-hidden';
function initSidebarToggle() {
  const button = $('#sidebarToggle');
  if (!button) return;
  let hidden = false;
  try { hidden = localStorage.getItem(SIDEBAR_VISIBILITY_KEY) === 'true'; } catch (_) {}
  const apply = value => {
    document.body.classList.toggle('talent-sidebar-hidden', value);
    button.setAttribute('aria-expanded', String(!value));
    button.setAttribute('aria-label', value ? 'Show sidebar' : 'Hide sidebar');
    button.title = value ? 'Show sidebar' : 'Hide sidebar';
    const label = button.querySelector('.sidebar-toggle-label');
    if (label) label.textContent = value ? 'Show sidebar' : 'Hide sidebar';
  };
  apply(hidden);
  button.addEventListener('click', () => {
    hidden = !document.body.classList.contains('talent-sidebar-hidden');
    apply(hidden);
    try { localStorage.setItem(SIDEBAR_VISIBILITY_KEY, String(hidden)); } catch (_) {}
  });
}
initSidebarToggle();
const STATUSES = ['Shortlisted', 'Hold', 'Rejected', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'];
const DIMENSIONS = [
  'Skills',
  'Relevant domain experience',
  'Job responsibilities',
  'Relevant experience duration',
  'Education',
  'Location and availability',
  'CTC compatibility'
];
const DEFAULT_WEIGHTS = [30, 25, 20, 10, 5, 5, 5];
let state = { dashboard: {}, jobs: [], candidates: [], matches: [], processing: [] };
let editingJobId = '';
let currentPage = 'jobs';
let activeResultCandidateIds = null;
const debounce = (callback, delay = 180) => {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), delay); };
};
const selectedForCompare = new Set();
const selectedForDelete = { jobs: new Set(), candidates: new Set(), matches: new Set() };
const BULK_TYPES = { jobs: ['job opening', '/jobs/bulk-delete'], candidates: ['candidate', '/candidates/bulk-delete'], matches: ['match report', '/matches/bulk-delete'] };
function bulkToolbar(type) {
  const [label] = BULK_TYPES[type];
  return `<div class="riq-bulk-actions" data-bulk-toolbar="${type}" hidden><strong><span data-bulk-count="${type}">0</span> ${label}(s) selected</strong><button type="button" class="secondary-button" data-bulk-clear="${type}">Clear selection</button><button type="button" class="danger-button" data-bulk-delete="${type}">Delete selected</button></div>`;
}
function syncBulkActions() {
  for (const type of Object.keys(BULK_TYPES)) {
    const ids = selectedForDelete[type];
    $$(`[data-bulk-toolbar="${type}"]`).forEach(bar => { bar.hidden = ids.size === 0; });
    $$(`[data-bulk-count="${type}"]`).forEach(count => { count.textContent = ids.size; });
    $$(`[data-bulk-all="${type}"]`).forEach(all => {
      const visible = [...all.closest('table').querySelectorAll(`[data-bulk-select="${type}"]`)];
      const checked = visible.filter(box => ids.has(box.dataset.id)).length;
      all.checked = visible.length > 0 && visible.length === checked;
      all.indeterminate = checked > 0 && checked < visible.length;
    });
    $$(`[data-bulk-select="${type}"]`).forEach(box => { box.checked = ids.has(box.dataset.id); });
  }
}
async function deleteBulkRecords(type) {
  const [label, path] = BULK_TYPES[type], ids = [...selectedForDelete[type]];
  const consequence = type === 'candidates' ? ' Linked match reports and processed upload records will also be removed.' : type === 'jobs' ? ' Saved match reports will remain as archived results.' : '';
  if (!ids.length || !confirm(`Delete ${ids.length} selected ${label}${ids.length === 1 ? '' : 's'}?${consequence} This cannot be undone.`)) return;
  try {
    const result = await api(path, { method: 'POST', body: JSON.stringify({ ids }) });
    selectedForDelete[type].clear();
    await refresh();
    alert(`Deleted ${result.deleted} ${label}${result.deleted === 1 ? '' : 's'}.`);
  } catch (error) { alert(error.message); }
}
async function api(path = '', options = {}) {
  const response = await fetch(`/api/recruit-iq${path}`, {
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options
  });
  if (response.status === 401) { location.replace('/login.html?product=talent&next=%2Frecruit-iq.html'); throw new Error('Sign in to Talent Acquisition to continue.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}
function setMessage(selector, message, error = false) {
  const node = $(selector);
  node.textContent = message || '';
  node.style.color = error ? 'var(--danger)' : 'var(--muted)';
}
function splitLines(value) { return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean); }
function setLines(selector, value) { $(selector).value = Array.isArray(value) ? value.join('\n') : ''; }
function fillWeights(weights = {}) {
  const sum = DIMENSIONS.reduce((total, name) => total + (Number(weights[name]) || 0), 0);
  const useDefault = sum !== 100;
  $('#weightFields').innerHTML = DIMENSIONS.map((name, index) => `<label>${escapeHtml(name)} %<input type="number" min="0" max="100" data-weight="${escapeHtml(name)}" value="${useDefault ? DEFAULT_WEIGHTS[index] : (Number(weights[name]) || 0)}"></label>`).join('');
}
function currentRequirements() {
  return {
    weights: Object.fromEntries($$('[data-weight]').map(input => [input.dataset.weight, Number(input.value)])),
    minExperience: $('#minExperience').value.trim(), skills: splitLines($('#jobSkills').value), preferredSkills: splitLines($('#jobPreferredSkills').value),
    mandatory: splitLines($('#jobMandatory').value), education: splitLines($('#jobEducation').value),
    industries: splitLines($('#jobIndustries').value), responsibilities: splitLines($('#jobResponsibilities').value),
    tools: splitLines($('#jobTools').value), certifications: []
  };
}
async function saveJobRecord(body) {
  if (!editingJobId) return api('/jobs', { method: 'POST', body: JSON.stringify(body) });
  try {
    return await api(`/jobs/${encodeURIComponent(editingJobId)}`, { method: 'PUT', body: JSON.stringify(body) });
  } catch (error) {
    if (!/job not found/i.test(error.message)) throw error;
    editingJobId = '';
    return api('/jobs', { method: 'POST', body: JSON.stringify(body) });
  }
}
function renderMetrics(dashboard) {
  const values = [
    ['Total Jobs', dashboard.totalJobs], ['Active Jobs', dashboard.activeJobs],
    ['Total CVs Uploaded', dashboard.totalCVs], ['Successfully Processed CVs', dashboard.processedCVs],
    ['Failed Processing', dashboard.failedProcessing], ['Excellent Matches', dashboard.excellentMatches],
    ['Good Matches', dashboard.goodMatches], ['Shortlisted Candidates', dashboard.shortlisted],
    ['Interviews Scheduled', dashboard.interviewsScheduled], ['Selected Candidates', dashboard.selected]
  ];
  $('#metrics').innerHTML = values.map(([label, count]) => `<article class="riq-metric"><span>${escapeHtml(label)}</span><strong>${Number(count || 0)}</strong></article>`).join('');
  const distribution = [['Excellent Match', '#1f8d62'], ['Good Match', '#1f61b3'], ['Moderate Match', '#c17a16'], ['Low Match', '#a33d36']];
  const max = Math.max(1, ...distribution.map(([name]) => dashboard.distribution?.[name] || 0));
  $('#distribution').innerHTML = distribution.map(([name, color]) => {
    const count = dashboard.distribution?.[name] || 0;
    return `<div class="riq-chart-row"><span>${escapeHtml(name)}</span><div class="riq-bar"><i style="width:${Math.round(count / max * 100)}%;background:${color}"></i></div><b>${count}</b></div>`;
  }).join('') || '<p class="riq-empty">No match reports saved yet.</p>';
  $('#jobStats').innerHTML = dashboard.jobs?.length ? `<table class="riq-table"><thead><tr><th>Job opening</th><th>Candidates</th><th>Excellent matches</th><th>Shortlisted</th></tr></thead><tbody>${dashboard.jobs.map(job => `<tr><td>${escapeHtml(job.title)}</td><td>${job.candidates}</td><td>${job.excellent}</td><td>${job.shortlisted}</td></tr>`).join('')}</tbody></table>` : '<p class="riq-empty">Create a job opening to see job-wise screening statistics.</p>';
  const maxFunnel = Math.max(1, ...(dashboard.funnel || []).map(item => item.count));
  $('#funnel').innerHTML = (dashboard.funnel || []).map(item => `<div class="riq-chart-row"><span>${escapeHtml(item.status)}</span><div class="riq-bar"><i style="width:${Math.round(item.count / maxFunnel * 100)}%"></i></div><b>${item.count}</b></div>`).join('') || '<p class="riq-empty">No candidates in the funnel yet.</p>';
}
function renderJobs() {
  const options = state.jobs.map(job => `<option value="${escapeHtml(job.id)}">${escapeHtml(job.title)}${job.status === 'Active' ? '' : ' (Closed)'}</option>`).join('');
  const activeOptions = state.jobs.filter(job => job.status === 'Active').map(job => `<option value="${escapeHtml(job.id)}">${escapeHtml(job.title)}</option>`).join('');
  const previousUploadJob = $('#uploadJob').value;
  $('#uploadJob').innerHTML = `<option value="">Save CVs for later matching</option>${activeOptions}`;
  if (state.jobs.some(job => job.id === previousUploadJob && job.status === 'Active')) $('#uploadJob').value = previousUploadJob;
  else if (state.jobs.some(job => job.status === 'Active')) $('#uploadJob').value = state.jobs.find(job => job.status === 'Active').id;
  const previousMatchJob = $('#matchJobChoice').value || $('#matchJobFilter').value;
  const activeJobs = state.jobs.filter(job => job.status === 'Active');
  $('#matchJobChoice').innerHTML = activeJobs.map(job => `<option value="${escapeHtml(job.id)}">${escapeHtml(job.title)}</option>`).join('') || '<option value="">Save an active JD first</option>';
  $('#matchJobFilter').innerHTML = `<option value="">All job openings</option>${options}`;
  if (state.jobs.some(job => job.id === previousMatchJob && job.status === 'Active')) {
    $('#matchJobChoice').value = previousMatchJob;
    $('#matchJobFilter').value = previousMatchJob;
  }
  if (currentPage === 'reports') {
    $('#exportJob').innerHTML = `<option value="">All job openings</option>${options}`;
    $('#exportCandidate').innerHTML = `<option value="">All candidates</option>${state.candidates.map(candidate => `<option value="${escapeHtml(candidate.id)}">${escapeHtml(candidate.name)}</option>`).join('')}`;
  }
  if (currentPage !== 'jobs') return;
  const rows = state.jobs.map(job => `<tr><td><input type="checkbox" data-bulk-select="jobs" data-id="${escapeHtml(job.id)}" aria-label="Select ${escapeHtml(job.title)}"></td><td><strong>${escapeHtml(job.title)}</strong></td><td>${Number(job.candidates || 0)}</td><td>${job.requirements?.skills?.length || 0}</td><td><span class="riq-badge">${escapeHtml(job.status)}</span></td><td><button class="action-button" type="button" data-edit-job="${escapeHtml(job.id)}">Edit</button><button class="action-button" type="button" data-toggle-job="${escapeHtml(job.id)}">${job.status === 'Active' ? 'Close' : 'Reopen'}</button></td></tr>`).join('');
  $('#jobList').innerHTML = rows ? `${bulkToolbar('jobs')}<table class="riq-table"><thead><tr><th><input type="checkbox" data-bulk-all="jobs" aria-label="Select all visible jobs"></th><th>Job opening</th><th>Candidates</th><th>Skills</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="riq-empty">No job openings saved yet.</p>';
  syncBulkActions();
}
function candidateFor(id) { return state.candidates.find(candidate => candidate.id === id); }
function jobFor(id) { return state.jobs.find(job => job.id === id); }
function renderExistingCandidates() {
  const list = $('#existingCandidateList');
  if (!list) return;
  const previouslySelected = new Set($$('[data-select-candidate]:checked').map(input => input.dataset.selectCandidate));
  const available = state.candidates.filter(candidate => candidate.hasCv).length;
  $('.riq-candidate-list-head strong').textContent = `Saved candidates and CVs (${available} with CVs)`;
  list.innerHTML = state.candidates.length ? state.candidates.map(candidate => {
    const profile = candidate.profile || {};
    const summary = [profile.location, profile.totalExperience, (profile.skills || []).slice(0, 4).join(', '), (profile.education || []).join(', ')].filter(Boolean).join(' · ') || 'Profile details are extracted after matching';
    return `<div class="riq-candidate-row"><input type="checkbox" data-select-candidate="${escapeHtml(candidate.id)}" aria-label="Select ${escapeHtml(candidate.name)}" ${previouslySelected.has(candidate.id) ? 'checked' : ''} ${candidate.hasCv ? '' : 'disabled'}><strong>${escapeHtml(candidate.name || 'Unnamed candidate')}</strong><span>${escapeHtml(summary)}</span><span class="riq-inline"><span class="riq-badge ${candidate.hasCv ? '' : 'alert'}">${candidate.hasCv ? 'CV saved' : 'No CV'}</span>${candidate.hasCv ? `<button class="action-button" type="button" data-view-cv="${escapeHtml(candidate.id)}">View CV</button>` : ''}</span></div>`;
  }).join('') : '<p class="riq-empty">No saved candidates yet. Add candidates or upload CVs first.</p>';
}
async function showCandidateCv(candidateId) {
  const candidate = candidateFor(candidateId);
  if (!candidate) return;
  $('#cvPreviewTitle').textContent = `${candidate.name || 'Candidate'} · CV`;
  $('#cvPreviewText').textContent = 'Loading saved CV…';
  $('#cvPreviewDialog').showModal();
  try {
    const detail = await api(`/candidates/${encodeURIComponent(candidateId)}`);
    $('#cvPreviewText').textContent = detail.cvText || 'No saved CV text is available for this candidate.';
  } catch (error) {
    $('#cvPreviewText').textContent = error.message;
  }
}
function renderSimpleCandidates() {
  const target = $('#simpleCandidateList');
  if (!target) return;
  const jobId = $('#matchJobChoice').value || state.jobs.find(job => job.status === 'Active')?.id;
  const candidates = state.candidates || [];
  target.innerHTML = candidates.length ? `<table class="riq-table"><thead><tr><th>Candidate</th><th>CV</th><th>Total score</th></tr></thead><tbody>${candidates.map(candidate => {
    const match = state.matches.find(row => row.candidateId === candidate.id && row.jobId === jobId);
    return `<tr><td><strong>${escapeHtml(candidate.name || 'Unnamed candidate')}</strong>${candidate.email ? `<span class="candidate-email">${escapeHtml(candidate.email)}</span>` : ''}</td><td>${candidate.hasCv ? 'Ready' : 'No CV'}</td><td>${match ? `<span class="riq-badge">${Number(match.total) || 0}%</span>` : 'Not matched'}</td></tr>`;
  }).join('')}</tbody></table>` : '<p class="riq-empty">No candidates yet. Upload CVs or add a candidate to get started.</p>';
}
function uploadResult(item) {
  if (item.status !== 'processed' || !item.matchId) return '';
  const match = state.matches.find(row => row.id === item.matchId);
  const candidate = match && candidateFor(match.candidateId);
  const job = jobFor(item.jobId);
  if (!match || !candidate) return '';
  const profile = candidate.profile || {};
  const dimension = name => match.dimensions?.find(row => row.name.toLowerCase() === name.toLowerCase())?.score;
  const educationScore = dimension('Education');
  const fitScore = dimension('Relevant domain experience');
  const summaryFact = (label, value) => `<div class="riq-result-fact"><span>${label}</span><strong>${safeText(value)}</strong></div>`;
  const scoreBars = (match.dimensions || []).map((row, index) => `<div class="riq-result-score riq-result-score-${index % 6}"><span>${escapeHtml(row.name)}</span><div class="riq-bar"><i style="width:${Math.max(0, Math.min(100, Number(row.score) || 0))}%"></i></div><strong>${Number(row.score) || 0}%</strong></div>`).join('');
  const listItems = (values, empty) => values?.length ? `<ul>${values.map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul>` : `<p>${empty}</p>`;
  const score = Math.max(0, Math.min(100, Number(match.total) || 0));
  return `<section class="riq-upload-result" aria-label="${escapeHtml(candidate.name)} screening result"><div class="riq-result-banner"><div class="riq-result-donut" style="--score:${score}" role="img" aria-label="${score}% overall job match"><span>${score}%</span></div><div class="riq-result-title"><span class="riq-result-kicker">SCREENING COMPLETE · ${escapeHtml(match.category)}</span><h3>${escapeHtml(candidate.name)}</h3><p>${escapeHtml(job?.title || 'Job opening')} · ${match.mandatoryMet ? 'Mandatory requirements met' : 'Mandatory requirement gaps to review'}</p></div><button type="button" class="secondary-button" data-match-detail="${escapeHtml(match.id)}">View full report</button></div><div class="riq-result-facts">${summaryFact('Location', profile.location)}${summaryFact('Total experience', profile.totalExperience)}${summaryFact('Relevant experience', match.relevantExperience || profile.relevantExperience)}${summaryFact('Domain experience fit', fitScore === undefined ? 'Not Mentioned' : `${fitScore}%`)}${summaryFact('Education', (profile.education || []).join(', '))}${summaryFact('Education match', educationScore === undefined ? 'Not Mentioned' : `${educationScore}%`)}</div><div class="riq-result-detail-grid"><div class="riq-result-scorecard"><h4>JD pointer match <span>Score by requirement area</span></h4>${scoreBars}<div class="riq-result-skill-block"><strong>Matched skills</strong><div class="riq-skill-chips">${(match.matchedSkills || []).map(value => `<span class="matched">${escapeHtml(value)}</span>`).join("") || "<span>None identified</span>"}</div></div><div class="riq-result-skill-block"><strong>Skills to verify</strong><div class="riq-skill-chips">${(match.missingSkills || []).map(value => `<span class="missing">${escapeHtml(value)}</span>`).join("") || "<span>None identified</span>"}</div></div></div><div class="riq-result-insights"><article><h4>Strengths</h4>${listItems(match.strengths, 'No strengths identified in the evidence.')}</article><article><h4>Gaps to review</h4>${listItems(match.weaknesses, 'No gaps identified in the evidence.')}<p><strong>Missing skills:</strong> ${escapeHtml((match.missingSkills || []).join(', ') || 'None identified')}</p></article></div></div><p class="riq-result-recommendation"><strong>Recruiter summary:</strong> ${escapeHtml(match.recommendation || 'Review the cited evidence with the candidate.')}</p></section>`;
}
function renderProcessing() {
  $('#uploadList').innerHTML = state.processing.length ? state.processing.map(item => {
    const candidate = item.candidateId ? candidateFor(item.candidateId) : null;
    const name = candidate?.name && candidate.name !== 'Not Mentioned' ? candidate.name : item.fileName;
    return `<article class="riq-upload-card"><div class="riq-upload-row"><div class="riq-upload-name"><strong>${escapeHtml(name)}</strong>${candidate ? `<small>CV file: ${escapeHtml(item.fileName)}</small>` : ''}</div><span class="riq-badge ${item.status === 'failed' ? 'alert' : ''}">${escapeHtml(item.status)}</span><span>${escapeHtml(item.error || (item.matchId ? `Saved report for ${jobFor(item.jobId)?.title || 'job'}` : item.candidateId ? `Saved as ${candidate.name || 'candidate CV'}; ready to select for matching` : ''))}</span><span>${item.status === 'failed' ? `<button class="action-button" type="button" data-retry="${escapeHtml(item.id)}">Retry</button>` : escapeHtml(new Date(item.createdAt).toLocaleString())}</span></div>${uploadResult(item)}</article>`;
  }).join('') : '<p class="riq-empty">No CV files uploaded yet.</p>';
}
function candidateRows(candidates, matchesByCandidate = null) {
  return candidates.map(candidate => {
    const profile = candidate.profile || {};
    const loc = profile.location && profile.location !== 'Not Mentioned' ? profile.location : 'Not Mentioned';
    const skills = (profile.skills || []).slice(0, 5).join(', ') || 'Not Mentioned';
    const candidateMatches = matchesByCandidate ? matchesByCandidate.get(candidate.id) || [] : [];
    const best = candidateMatches.slice().sort((a, b) => b.total - a.total)[0];
    return { candidate, profile, loc, skills, best, candidateMatches };
  });
}

function updateRecruiterFilterOptions() {
  const recruiters = new Set();
  (state.candidates || []).forEach(c => {
    if (c.recruiter && c.recruiter.trim()) recruiters.add(c.recruiter.trim());
  });
  const sorted = [...recruiters].sort((a, b) => a.localeCompare(b));
  
  const populate = (id, label) => {
    const el = $(id);
    if (!el) return;
    const current = el.value;
    el.innerHTML = `<option value="">${label}</option>${sorted.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('')}`;
    if (sorted.includes(current)) el.value = current;
  };

  populate('#candidateRecruiterFilter', 'All recruiters');
  populate('#matchRecruiterFilter', 'All recruiters');
  populate('#shortlistRecruiterFilter', 'All recruiters');
}

function renderCandidates() {
  const query = $('#candidateSearch').value.trim().toLowerCase();
  const location = $('#candidateLocation').value.trim().toLowerCase();
  const experience = $('#candidateExperience').value.trim().toLowerCase();
  const designation = $('#candidateDesignation').value.trim().toLowerCase();
  const skill = $('#candidateSkill').value.trim().toLowerCase();
  const education = $('#candidateEducation').value.trim().toLowerCase();
  const minimum = Number($('#candidateMinimum').value || 0);
  const maximum = $('#candidateMaximum').value === '' ? 100 : Number($('#candidateMaximum').value);
  const status = $('#candidateStatusFilter').value;
  const recruiter = $('#candidateRecruiterFilter') ? $('#candidateRecruiterFilter').value.trim().toLowerCase() : '';
  const matchMap = new Map();
  for (const match of state.matches) matchMap.set(match.candidateId, [...(matchMap.get(match.candidateId) || []), match]);
  const rows = candidateRows(state.candidates, matchMap).filter(({ candidate, profile, loc, skills }) => {
    const contactText = `${candidate.name} ${candidate.email} ${candidate.phone}`.toLowerCase();
    const candidateMatches = matchMap.get(candidate.id) || [];
    const score = Math.max(0, ...candidateMatches.map(match => match.total));
    const candRecruiter = String(candidate.recruiter || '').trim().toLowerCase();
    return (!query || contactText.includes(query)) && (!location || loc.toLowerCase().includes(location)) &&
      (!experience || String(profile.totalExperience || '').toLowerCase().includes(experience)) &&
      (!designation || String(profile.designation || '').toLowerCase().includes(designation)) &&
      (!education || (profile.education || []).join(' ').toLowerCase().includes(education)) &&
      (!skill || `${skills} ${(profile.skills || []).join(' ')}`.toLowerCase().includes(skill)) &&
      score >= minimum && score <= maximum && (!status || candidate.status === status) &&
      (!recruiter || candRecruiter === recruiter);
  });
  $('#candidateList').innerHTML = rows.length ? `${bulkToolbar('candidates')}<table class="riq-table"><thead><tr><th><input type="checkbox" data-bulk-all="candidates" aria-label="Select all visible candidates"></th><th>Candidate</th><th>Experience / location</th><th>Skills</th><th>Best match</th><th>Recruiter status</th><th>Actions</th></tr></thead><tbody>${rows.map(({ candidate, profile, loc, skills, best }) => `<tr><td><input type="checkbox" data-bulk-select="candidates" data-id="${escapeHtml(candidate.id)}" aria-label="Select ${escapeHtml(candidate.name)}"></td><td><strong>${escapeHtml(candidate.name)}</strong><span class="candidate-email">${escapeHtml(candidate.email || 'Not Mentioned')} · ${escapeHtml(candidate.phone || 'Not Mentioned')}</span></td><td>${escapeHtml(profile.totalExperience || 'Not Mentioned')}<span class="candidate-email">${escapeHtml(loc)}</span></td><td>${escapeHtml(skills)}</td><td>${best ? `${best.total}% · ${escapeHtml(best.category)}${best.mandatoryMet ? '' : ' · Mandatory gap'}` : 'Not matched'}</td><td><select class="riq-status" data-status-id="${escapeHtml(candidate.id)}">${statusOptions(candidate.status)}</select></td><td><button class="action-button" type="button" data-profile-candidate="${escapeHtml(candidate.id)}">Profile</button><button class="action-button" type="button" data-edit-candidate="${escapeHtml(candidate.id)}">Notes / history</button><button class="action-button" type="button" data-export-candidate="${escapeHtml(candidate.id)}">Export</button><button class="action-button primary-match-btn" type="button" data-open-match="${escapeHtml(candidate.id)}" style="background:var(--brand-soft);color:var(--brand);border-color:var(--brand);font-weight:700">⚡ AI Match</button><div class="riq-inline" style="margin-top:4px"><select class="riq-status" aria-label="Select job for ${escapeHtml(candidate.name)}" data-rematch-job="${escapeHtml(candidate.id)}">${state.jobs.filter(job => job.status === 'Active').map(job => `<option value="${escapeHtml(job.id)}">${escapeHtml(job.title)}</option>`).join('') || '<option value="">No active jobs</option>'}</select><button class="action-button" type="button" data-rematch-candidate="${escapeHtml(candidate.id)}" ${state.jobs.some(job => job.status === 'Active') ? '' : 'disabled'}>Quick match</button></div></td></tr>`).join('')}</tbody></table>` : '<p class="riq-empty">No candidate records match these filters.</p>';
  syncBulkActions();
}
function statusOptions(selected) { return STATUSES.map(status => `<option ${status === selected ? 'selected' : ''}>${escapeHtml(status)}</option>`).join(''); }
function renderMatches() {
  const jobId = $('#matchJobChoice').value || $('#matchJobFilter').value;
  const rows = state.matches.filter(match => !jobId || match.jobId === jobId)
    .map(match => ({ match, candidate: candidateFor(match.candidateId), job: jobFor(match.jobId) }))
    .filter(({ match, candidate }) => candidate && (!activeResultCandidateIds || activeResultCandidateIds.has(candidate.id)))
    .sort((a, b) => b.match.total - a.match.total);
  const matchedCandidates = new Set(state.matches.filter(match => !jobId || match.jobId === jobId).map(match => match.candidateId));
  const pending = state.candidates.filter(candidate => candidate.hasCv && !matchedCandidates.has(candidate.id)).length;
  const scoreOf = match => Math.max(0, Math.min(100, Number(match.total) || 0));
  const bandFor = score => score >= 80 ? 'Strong Match' : score >= 60 ? 'Moderate Match' : score >= 40 ? 'Weak Match' : 'Not Suitable';
  const bands = [
    { name: 'Strong', color: '#13845b', count: 0 },
    { name: 'Moderate', color: '#2878c8', count: 0 },
    { name: 'Weak', color: '#d18b16', count: 0 },
    { name: 'Low', color: '#c34a53', count: 0 }
  ];
  const bandIndex = score => score >= 80 ? 0 : score >= 60 ? 1 : score >= 40 ? 2 : 3;
  for (const { match } of rows) bands[bandIndex(scoreOf(match))].count++;
  let chartPosition = 0;
  const chartSegments = bands.map(band => {
    const start = chartPosition;
    chartPosition += rows.length ? band.count / rows.length * 360 : 0;
    return `${band.color} ${start}deg ${chartPosition}deg`;
  }).join(', ') || '#dce5eb 0deg 360deg';
  const average = rows.length ? Math.round(rows.reduce((sum, row) => sum + scoreOf(row.match), 0) / rows.length) : 0;
  const reviewCount = rows.filter(({ match }) => !match.mandatoryMet).length;
  const dimensions = DIMENSIONS.map(name => {
    const scores = rows.map(({ match }) => (match.dimensions || []).find(item => item.name === name)?.score)
      .filter(value => Number.isFinite(Number(value))).map(Number);
    return { name, score: scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : 0 };
  });
  const info = value => {
    const clean = String(value || '').trim();
    return !clean || ['unknown', 'not mentioned', 'not captured'].includes(clean.toLowerCase()) ? 'Not stated in CV' : clean;
  };
  const isKnown = value => {
    const clean = String(value || '').trim().toLowerCase();
    return Boolean(clean) && !['unknown', 'not mentioned', 'not captured'].includes(clean);
  };
  const joinKnown = values => (values || []).filter(isKnown).join(' · ');
  const listSection = (label, values) => {
    const items = Array.isArray(values) ? values.filter(Boolean) : [];
    return `<section class="riq-profile-section"><h4>${label}</h4>${items.length ? `<ul>${items.map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul>` : '<p>Not captured in this CV.</p>'}</section>`;
  };
  const distribution = `<section class="riq-results-overview" aria-label="Match results overview">
    <div class="riq-results-overview-head"><div><span class="riq-results-eyebrow">GEMINI SCREENING OVERVIEW</span><h3>${escapeHtml(jobFor(jobId)?.title || 'All job openings')}</h3><p>${rows.length} assessed candidate${rows.length === 1 ? '' : 's'}${pending ? ` · ${pending} CV${pending === 1 ? '' : 's'} still need matching` : ''}</p></div><span class="riq-results-updated">Evidence-based · Recruiter review required</span></div>
    <div class="riq-results-kpis">
      <article><span>Candidates assessed</span><strong>${rows.length}</strong><small>For this selection</small></article>
      <article><span>Average match</span><strong>${average}%</strong><small>Across assessed CVs</small></article>
      <article><span>Strong matches</span><strong>${bands[0].count}</strong><small>80%+ evidence score</small></article>
      <article><span>Needs requirement review</span><strong>${reviewCount}</strong><small>Mandatory evidence gaps</small></article>
    </div>
    <div class="riq-results-charts">
      <section class="riq-results-chart"><div class="riq-chart-title"><h4>Match score distribution</h4><span>Score bands</span></div><div class="riq-distribution-content"><div class="riq-match-pie" role="img" aria-label="Match score distribution: ${bands.map(band => `${band.name} ${band.count}`).join(', ')}" style="--match-pie:conic-gradient(${chartSegments})"><div><strong>${rows.length}</strong><span>candidates</span></div></div><div class="riq-match-legend">${bands.map(band => `<div><span><i style="--legend-color:${band.color}"></i>${band.name}</span><strong>${band.count}</strong></div>`).join('')}</div></div></section>
      <section class="riq-results-chart"><div class="riq-chart-title"><h4>Average fit by area</h4><span>0–100%</span></div><div class="riq-criteria-chart">${dimensions.map(item => `<div class="riq-criteria-row"><span>${escapeHtml(item.name)}</span><div class="riq-criteria-track" role="meter" aria-label="${escapeHtml(item.name)} average" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${item.score}"><i style="width:${item.score}%"></i></div><strong>${item.score}%</strong></div>`).join('')}</div></section>
    </div>
  </section>`;
  const cards = rows.map(({ match, candidate, job }, index) => {
    const p = candidate.profile || {};
    const score = scoreOf(match);
    const category = match.category || bandFor(score);
    const contact = [candidate.email || p.email, candidate.phone || p.phone].filter(isKnown);
    const facts = [
      ['Current role', p.designation], ['Company', p.currentCompany], ['Location', p.location],
      ['Total experience', p.totalExperience], ['Relevant experience', match.relevantExperience || p.relevantExperience],
      ['Education', joinKnown(p.education)], ['Notice period', p.noticePeriod],
      ['Current / expected CTC', joinKnown([p.currentCtc, p.expectedCtc])]
    ];
    const scoreRows = (match.dimensions || []).map(item => {
      const value = Math.max(0, Math.min(100, Number(item.score) || 0));
      return `<div class="riq-candidate-score"><span>${escapeHtml(item.name)}</span><div class="riq-criteria-track" role="meter" aria-label="${escapeHtml(item.name)} score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><i style="width:${value}%"></i></div><strong>${value}%</strong></div>`;
    }).join('');
    const employment = Array.isArray(p.employmentHistory) && p.employmentHistory.length
      ? `<section class="riq-profile-section riq-employment-section"><h4>Employment history</h4><div class="riq-employment-list">${p.employmentHistory.map(item => `<article><strong>${escapeHtml(info(item.designation))}</strong><span>${escapeHtml(info(item.company))} · ${escapeHtml(info(item.duration))}</span>${item.responsibilities?.length ? `<small>${escapeHtml(item.responsibilities.join(' · '))}</small>` : ''}</article>`).join('')}</div></section>`
      : '';
    const evidence = Array.isArray(p.evidence) ? p.evidence.slice(0, 10) : [];
    const evidenceHtml = evidence.length ? `<section class="riq-profile-section riq-evidence-section"><h4>Source evidence from CV</h4><ul>${evidence.map(item => `<li><strong>${escapeHtml(item.field)}:</strong> “${escapeHtml(item.quote)}”</li>`).join('')}</ul></section>` : '';
    return `<article class="riq-candidate-result">
      <div class="riq-candidate-result-head"><label class="riq-compare-toggle"><input type="checkbox" data-compare="${escapeHtml(match.id)}" ${selectedForCompare.has(match.id) ? 'checked' : ''} aria-label="Select ${escapeHtml(candidate.name)} to compare"><span>#${String(index + 1).padStart(2, '0')}</span></label>
        <div class="riq-candidate-identity"><h3>${escapeHtml(candidate.name || p.name || 'Unnamed candidate')}</h3><p>${escapeHtml(info(joinKnown([p.designation, p.currentCompany])))}${job?.title ? ` <span>for ${escapeHtml(job.title)}</span>` : ''}</p><div class="riq-contact-line">${contact.length ? contact.map(item => `<span>${escapeHtml(item)}</span>`).join('') : '<span>Contact details not captured</span>'}</div></div>
        <div class="riq-candidate-score-main"><div class="riq-candidate-donut" style="--score:${score}" role="img" aria-label="${score}% match"><span>${score}%</span></div><div><strong>${escapeHtml(category)}</strong><span class="${match.mandatoryMet ? 'riq-evidence-ok' : 'riq-evidence-review'}">${match.mandatoryMet ? 'Mandatory evidence verified' : 'Review mandatory requirements'}</span></div></div>
        <div class="riq-candidate-actions"><button class="action-button" type="button" data-view-cv="${escapeHtml(candidate.id)}">View CV</button><button class="primary-button" type="button" data-match-detail="${escapeHtml(match.id)}">Full report</button></div>
      </div>
      <div class="riq-candidate-facts">${facts.map(([label, value]) => `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(info(value))}</strong></div>`).join('')}</div>
      <div class="riq-candidate-eval"><section><div class="riq-candidate-section-title"><h4>Match by job requirement</h4><span>Score with source-checked evidence</span></div>${scoreRows || '<p class="riq-empty">No scoring dimensions available.</p>'}</section>
        <section class="riq-highlight-box"><h4>Skills fit</h4><div class="riq-skill-tags">${(match.matchedSkills || []).slice(0, 10).map(skill => `<span>${escapeHtml(skill)}</span>`).join('') || '<span class="riq-empty-tag">No verified skill matches</span>'}</div><h4 class="riq-review-title">Skills to review</h4><div class="riq-skill-tags riq-skill-tags-review">${(match.missingSkills || []).slice(0, 8).map(skill => `<span>${escapeHtml(skill)}</span>`).join('') || '<span class="riq-empty-tag">No listed skill gaps</span>'}</div><p class="riq-recruiter-summary">${escapeHtml(match.recommendation || 'Review CV evidence with the candidate.')}</p></section>
      </div>
      <details class="riq-full-profile"><summary>View all extracted CV details and evidence</summary><div class="riq-profile-grid">${employment}
        ${listSection('Education', p.education)}${listSection('Skills', p.skills)}${listSection('Industries', p.industries)}${listSection('Certifications', p.certifications)}${listSection('Tools', p.tools)}${listSection('Responsibilities', p.responsibilities)}${listSection('Achievements', p.achievements)}${evidenceHtml}
      </div></details>
    </article>`;
  }).join('');
  const decisionSummary = `<section class="riq-decision-summary" aria-label="Quick candidate comparison">
    <div class="riq-decision-heading"><div><h4>Quick candidate comparison</h4><p>Scan the key details, then shortlist candidates to review further.</p></div><span>${rows.length} assessed</span></div>
    <div class="riq-decision-grid">${rows.map(({ match, candidate, job }, index) => {
      const profile = candidate.profile || {};
      const matched = (match.matchedSkills || []).slice(0, 3);
      const missing = (match.missingSkills || []).slice(0, 2);
      const relevantExperience = match.relevantExperience || profile.relevantExperience;
      const experience = [
        isKnown(profile.totalExperience) ? `${profile.totalExperience} total` : '',
        isKnown(relevantExperience) ? `${relevantExperience} relevant` : ''
      ].filter(Boolean).join(' · ') || 'Not stated in CV';
      const shortlisted = candidate.status === 'Shortlisted';
      return `<article class="riq-decision-card">
        <div class="riq-decision-card-head"><div><span class="riq-decision-rank">#${String(index + 1).padStart(2, '0')} · ${escapeHtml(job?.title || 'Selected job')}</span><strong>${escapeHtml(candidate.name || profile.name || 'Unnamed candidate')}</strong><small>${escapeHtml(info(joinKnown([profile.designation, profile.currentCompany])))}</small></div><span class="riq-decision-score">${scoreOf(match)}%</span></div>
        <div class="riq-decision-facts"><div><span>Location</span><strong>${escapeHtml(info(profile.location))}</strong></div><div><span>Total / relevant experience</span><strong>${escapeHtml(experience)}</strong></div></div>
        <div class="riq-decision-skills">${matched.map(skill => `<span class="riq-decision-skill">${escapeHtml(skill)}</span>`).join('') || '<span class="riq-decision-muted">No matched skills</span>'}${missing.map(skill => `<span class="riq-decision-gap">Review: ${escapeHtml(skill)}</span>`).join('')}</div>
        <div class="riq-decision-footer"><span class="${match.mandatoryMet ? 'riq-evidence-ok' : 'riq-evidence-review'}">${match.mandatoryMet ? 'Mandatory evidence verified' : 'Review mandatory requirements'}</span>${shortlisted ? '<span class="riq-decision-shortlisted">Shortlisted</span>' : `<button class="action-button" type="button" data-shortlist-candidate="${escapeHtml(candidate.id)}">Shortlist</button>`}</div>
      </article>`;
    }).join('')}</div>
  </section>`;
  $('#matchList').innerHTML = rows.length ? `${distribution}${decisionSummary}<div class="riq-candidate-results">${cards}</div>` : `<p class="riq-empty">${state.matches.some(match => !jobId || match.jobId === jobId) ? 'No results match this filter.' : `No match results yet. ${state.candidates.some(candidate => candidate.hasCv) ? 'Upload a job description and match the saved CVs.' : 'No saved candidate CVs are available yet.'}`}</p>`;
  syncBulkActions();
}
function renderShortlist() {
  const statuses = ['Shortlisted', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'];
  const q = $('#shortlistSearch') ? $('#shortlistSearch').value.trim().toLowerCase() : '';
  const recruiter = $('#shortlistRecruiterFilter') ? $('#shortlistRecruiterFilter').value.trim().toLowerCase() : '';
  const statusFilter = $('#shortlistStatusFilter') ? $('#shortlistStatusFilter').value : '';
  const candidates = state.candidates.filter(candidate => {
    if (!statuses.includes(candidate.status)) return false;
    if (statusFilter && candidate.status !== statusFilter) return false;
    if (recruiter && String(candidate.recruiter || '').trim().toLowerCase() !== recruiter) return false;
    if (q && !`${candidate.name} ${candidate.email} ${candidate.phone}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const matchMap = new Map();
  for (const match of state.matches) matchMap.set(match.candidateId, [...(matchMap.get(match.candidateId) || []), match]);
  const rows = candidateRows(candidates, matchMap);
  $('#shortlistList').innerHTML = rows.length ? `${bulkToolbar('candidates')}<table class="riq-table"><thead><tr><th><input type="checkbox" data-bulk-all="candidates" aria-label="Select all visible shortlisted candidates"></th><th>Candidate</th><th>Job match</th><th>Status</th><th>Recruiter</th><th>Follow-up</th><th>Actions</th></tr></thead><tbody>${rows.map(({ candidate, best }) => `<tr><td><input type="checkbox" data-bulk-select="candidates" data-id="${escapeHtml(candidate.id)}" aria-label="Select ${escapeHtml(candidate.name)}"></td><td><strong>${escapeHtml(candidate.name)}</strong><span class="candidate-email">${escapeHtml(candidate.email || '')} · ${escapeHtml(candidate.phone || '')}</span></td><td>${best ? `${best.total}% · ${escapeHtml(jobFor(best.jobId)?.title || 'Archived job')}` : 'Not matched'}</td><td>${escapeHtml(candidate.status)}</td><td>${escapeHtml(candidate.recruiter || 'Not assigned')}</td><td>${escapeHtml(candidate.followUpDate || '—')}</td><td><button class="action-button" type="button" data-edit-candidate="${escapeHtml(candidate.id)}">Update</button></td></tr>`).join('')}</tbody></table>` : '<p class="riq-empty">No candidates have recruiter statuses in the shortlist funnel.</p>';
  syncBulkActions();
}
function renderAll() {
  updateRecruiterFilterOptions();
  renderJobs();
  renderExistingCandidates();
  renderSimpleCandidates();
  renderProcessing();
  renderMatches();
  if (currentPage === 'dashboard') renderMetrics(state.dashboard || {});
  else if (currentPage === 'uploads') renderProcessing();
  else if (currentPage === 'candidates') renderCandidates();
  else if (currentPage === 'matches') renderMatches();
  else if (currentPage === 'shortlisted') renderShortlist();
}
async function refresh() {
  const view = currentPage;
  const next = await api(`?view=${encodeURIComponent(view)}`);
  state = { ...state, ...next };
  const validIds = {
    jobs: new Set((next.jobs || []).map(job => job.id)),
    candidates: new Set((next.candidates || []).map(candidate => candidate.id)),
    matches: new Set((next.matches || []).map(match => match.id))
  };
  for (const type of Object.keys(selectedForDelete)) if (next[type]) for (const id of selectedForDelete[type]) if (!validIds[type].has(id)) selectedForDelete[type].delete(id);
  if (next.matches) for (const id of selectedForCompare) if (!validIds.matches.has(id)) selectedForCompare.delete(id);
  renderAll();
}
function choosePage(page) {
  currentPage = page;
  $$('.tracker-tabs [role=tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.page === page)));
  $$('[data-view]').forEach(view => { view.hidden = view.dataset.view !== page; });
  return refresh().catch(error => alert(error.message));
}
function loadJobIntoForm(job) {
  editingJobId = job?.id || '';
  $('#saveJobButton').textContent = editingJobId ? 'Update JD and continue to CVs' : 'Save JD and continue to CVs';
  $('#jobTitle').value = job?.title || '';
  $('#jobDescription').value = job?.description || '';
  const req = job?.requirements || {};
  $('#minExperience').value = req.minExperience || '';
  setLines('#jobSkills', req.skills);
  setLines('#jobPreferredSkills', req.preferredSkills);
  setLines('#jobMandatory', req.mandatory);
  setLines('#jobEducation', req.education);
  setLines('#jobIndustries', req.industries);
  setLines('#jobResponsibilities', req.responsibilities);
  setLines('#jobTools', [...(req.tools || []), ...(req.certifications || [])]);
  fillWeights(req.weights);
  $('#jobForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function openCandidateDialog(id) {
  const candidate = candidateFor(id);
  if (!candidate) return;
  $('#candidateDialogTitle').textContent = candidate.name;
  $('#dialogCandidateId').value = id;
  $('#dialogStatus').innerHTML = statusOptions(candidate.status);
  $('#dialogRecruiter').value = candidate.recruiter || '';
  $('#dialogFollowUp').value = candidate.followUpDate || '';
  $('#dialogComments').value = candidate.comments || '';
  $('#dialogInterviewNotes').value = candidate.interviewNotes || '';
  $('#dialogRejectionReason').value = candidate.rejectionReason || '';
  $('#dialogMessage').textContent = '';
  $('#candidateDialog').showModal();
}
function safeText(value) { return escapeHtml(value || 'Not Mentioned'); }
function renderCompare() {
  const selected = [...selectedForCompare].slice(0, 2).map(id => state.matches.find(match => match.id === id)).filter(Boolean);
  if (selected.length !== 2) { $('#compareResult').innerHTML = selected.length ? '<p class="riq-empty">Select one more result to compare side by side.</p>' : ''; return; }
  $('#compareResult').innerHTML = `<div class="riq-compare">${selected.map(match => {
    const candidate = candidateFor(match.candidateId), job = jobFor(match.jobId);
    return `<article><h3>${safeText(candidate?.name)} · ${match.total}%</h3><p>${safeText(job?.title)} · ${safeText(match.category)}</p><p><strong>Relevant experience:</strong> ${safeText(match.relevantExperience)}</p><p><strong>Education:</strong> ${safeText(match.educationMatch)}</p><p><strong>Industry:</strong> ${safeText(match.industryMatch)}</p><p><strong>Matched skills:</strong> ${safeText((match.matchedSkills || []).join(', '))}</p><p><strong>Missing skills:</strong> ${safeText((match.missingSkills || []).join(', '))}</p><p><strong>Mandatory:</strong> ${match.mandatoryMet ? 'Met' : 'Gap to review'}</p></article>`;
  }).join('')}</div>`;
}
function showMatchDetail(id) {
  const match = state.matches.find(item => item.id === id);
  if (!match) return;
  const candidate = candidateFor(match.candidateId), job = jobFor(match.jobId);
  const profile = candidate?.profile || {};
  const domain = match.domainAnalysis || {};
  const skillsInfo = match.skillsAnalysis || {};
  const breakdown = Array.isArray(match.requirementBreakdown) ? match.requirementBreakdown : [];
  const gaps = match.gaps?.length ? match.gaps : match.weaknesses;
  const recommendations = match.recommendations?.length ? match.recommendations : (match.recommendation ? [match.recommendation] : []);
  $('#candidateDialogTitle').textContent = `${candidate?.name || 'Candidate'} · ${match.total}% match`;
  $('#dialogCandidateId').value = candidate?.id || '';
  $('#dialogStatus').innerHTML = statusOptions(candidate?.status || 'Hold');
  $('#dialogRecruiter').value = candidate?.recruiter || '';
  $('#dialogFollowUp').value = candidate?.followUpDate || '';
  $('#dialogComments').value = candidate?.comments || '';
  $('#dialogInterviewNotes').value = candidate?.interviewNotes || '';
  $('#dialogRejectionReason').value = candidate?.rejectionReason || '';
  const previous = $('#dialogMessage');
  const fact = (label, value) => `<div class="riq-fact"><small>${label}</small><strong>${safeText(value)}</strong></div>`;
  const dimensions = (match.dimensions || []).map(item => `<div class="riq-report-dim"><span>${escapeHtml(item.name)} <small>${Number(item.weight) || 0}% weight</small></span><div class="riq-bar"><i style="width:${Math.max(0, Math.min(100, Number(item.score) || 0))}%"></i></div><strong>${Number(item.score) || 0}%</strong></div>`).join('');
  const mandatory = (match.mandatoryRequirements || []).map(item => `<p><strong>${item.met ? '✓ Met' : 'Review'}:</strong> ${escapeHtml(item.requirement)} <span class="riq-report-evidence">${escapeHtml(item.evidence)}</span></p>`).join('') || '<p>No mandatory requirements listed.</p>';
  const bullets = items => items?.length ? `<ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>Not mentioned in the CV/JD evidence.</p>';
  const breakdownHtml = breakdown.length ? `<article class="riq-report-box"><h3>Evidence-based requirement breakdown</h3>${breakdown.map(item => `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #e4edf2"><strong>${escapeHtml(item.requirement)}</strong> · <span>${escapeHtml(item.matchLevel)}</span>${item.relevantYears && item.relevantYears !== 'UNKNOWN' ? ` · <small>${escapeHtml(item.relevantYears)}</small>` : ''}<div class="riq-report-evidence"><strong>CV evidence:</strong> ${escapeHtml(item.cvEvidence)}</div>${item.missingInfo && item.missingInfo !== 'None' ? `<div class="riq-report-evidence"><strong>Missing:</strong> ${escapeHtml(item.missingInfo)}</div>` : ''}<div class="riq-report-evidence"><strong>Reason:</strong> ${escapeHtml(item.reason)}</div></div>`).join('')}</article>` : '';
  const domainHtml = `<article class="riq-report-box"><h3>Domain experience accuracy</h3><p><strong>Previous industries:</strong> ${escapeHtml((domain.previousIndustries || profile.industries || []).join(', ') || 'UNKNOWN')}</p><p><strong>Total relevant domain experience:</strong> ${escapeHtml(domain.totalRelevantDomainExperience || 'UNKNOWN')}</p><p><strong>Transferable experience:</strong> ${escapeHtml(domain.transferableExperience || 'UNKNOWN')}</p><p><strong>Missing domain requirements:</strong> ${escapeHtml((domain.missingDomainRequirements || []).join(', ') || 'None identified')}</p>${(domain.companyDomains || []).length ? `<div><strong>Company &amp; domain evidence:</strong><ul>${domain.companyDomains.map(cd => `<li><strong>${escapeHtml(cd.company)}</strong>: ${escapeHtml(cd.domain)} — <span class="riq-report-evidence">${escapeHtml(cd.evidence)}</span></li>`).join('')}</ul></div>` : ''}</article>`;
  const skillsHtml = (skillsInfo.mandatoryMatched?.length || skillsInfo.mandatoryMissing?.length || skillsInfo.preferredMatched?.length || skillsInfo.preferredMissing?.length || skillsInfo.keywordOnlyMentions?.length || skillsInfo.practicalSkills?.length) ? `<article class="riq-report-box"><h3>Skills verification (practical vs keyword-only)</h3>${skillsInfo.mandatoryMatched?.length ? `<p><strong>Required skills matched:</strong> ${escapeHtml(skillsInfo.mandatoryMatched.join(', '))}</p>` : ''}${skillsInfo.mandatoryMissing?.length ? `<p><strong>Required skills missing:</strong> ${escapeHtml(skillsInfo.mandatoryMissing.join(', '))}</p>` : ''}${skillsInfo.preferredMatched?.length ? `<p><strong>Preferred skills matched:</strong> ${escapeHtml(skillsInfo.preferredMatched.join(', '))}</p>` : ''}${skillsInfo.preferredMissing?.length ? `<p><strong>Preferred skills missing:</strong> ${escapeHtml(skillsInfo.preferredMissing.join(', '))}</p>` : ''}${skillsInfo.practicalSkills?.length ? `<p><strong>Practical evidence:</strong> ${skillsInfo.practicalSkills.map(s => `${escapeHtml(s.skill)} (${escapeHtml(s.evidence)})`).join('; ')}</p>` : ''}${skillsInfo.keywordOnlyMentions?.length ? `<p><strong>Keyword-only mentions (no practical evidence):</strong> ${escapeHtml(skillsInfo.keywordOnlyMentions.join(', '))}</p>` : ''}</article>` : '';
  const experienceGapHtml = `<article class="riq-report-box"><h3>Experience gap</h3><p>${escapeHtml(match.experienceGap || 'Not Mentioned')}</p></article>`;
  previous.innerHTML = `<section class="riq-report"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><div><strong>${escapeHtml(job?.title || 'Archived job')}</strong><div class="riq-report-evidence">${escapeHtml(match.category)} · AI supported screening for recruiter review</div></div><button type="button" class="secondary-button" data-rerun-match="${escapeHtml(match.id)}">Re-run AI evaluation</button></div><div class="riq-report-head"><div class="riq-donut" style="--score:${Math.max(0, Math.min(100, Number(match.total) || 0))}"><span>${Number(match.total) || 0}%</span></div><div><strong>Overall JD match</strong><p>${escapeHtml(match.recommendation || 'Review the source evidence with the candidate.')}</p></div></div><div class="riq-facts">${fact('Candidate location', profile.location)}${fact('Total experience', profile.totalExperience)}${fact('JD relevant experience', match.relevantExperience || profile.relevantExperience)}${fact('Location & availability', match.locationAvailabilityMatch || profile.noticePeriod)}${fact('CTC compatibility', match.ctcMatch || [profile.currentCtc, profile.expectedCtc].filter(Boolean).join(' → '))}${fact('Education match', match.educationMatch)}</div><div><h3>Match by JD area</h3>${dimensions}</div><div class="riq-report-cols"><article class="riq-report-box"><h3>Strengths</h3>${bullets(match.strengths)}</article><article class="riq-report-box"><h3>Gaps &amp; missing requirements</h3>${bullets(gaps)}<p><strong>Missing skills:</strong> ${escapeHtml((match.missingSkills || []).join(', ') || 'None identified')}</p></article></div>${experienceGapHtml}${domainHtml}${skillsHtml}${breakdownHtml}<article class="riq-report-box"><h3>Mandatory JD requirements</h3>${mandatory}</article><article class="riq-report-box"><h3>Evidence by scoring area</h3>${(match.dimensions || []).map(item => `<p><strong>${escapeHtml(item.name)} (${Number(item.score) || 0}%):</strong> <span class="riq-report-evidence">${escapeHtml(item.evidence)}</span></p>`).join('')}</article><article class="riq-report-box"><h3>Recruiter recommendations &amp; interview verification</h3>${bullets(recommendations)}${match.verifyInInterview?.length ? `<h4>Verify in interview</h4>${bullets(match.verifyInInterview)}` : ''}</article></section>`;
  $('#candidateDialog').showModal();
}
function showCandidateProfile(id) {
  const candidate = candidateFor(id);
  if (!candidate) return;
  const profile = candidate.profile || {};
  $('#candidateDialogTitle').textContent = `${candidate.name} · CV profile`;
  $('#dialogCandidateId').value = id;
  $('#dialogStatus').innerHTML = statusOptions(candidate.status);
  $('#dialogRecruiter').value = candidate.recruiter || '';
  $('#dialogFollowUp').value = candidate.followUpDate || '';
  $('#dialogComments').value = candidate.comments || '';
  $('#dialogInterviewNotes').value = candidate.interviewNotes || '';
  $('#dialogRejectionReason').value = candidate.rejectionReason || '';
  const employmentHistory = (profile.employmentHistory || []).map(item => `${item.designation || 'Role not stated'} · ${item.company || 'Company not stated'} · ${item.duration || 'Dates not stated'}${item.responsibilities?.length ? ` · ${item.responsibilities.join('; ')}` : ''}`).join(' | ') || 'Not stated in CV';
  $('#dialogMessage').innerHTML = `<strong>Talent Acquisition record</strong>: ${candidate.talentCandidateId ? 'Linked' : 'No existing record linked'}<br><strong>Contact</strong>: ${safeText(profile.phone)} · ${safeText(profile.email)}<br><strong>Location</strong>: ${safeText(profile.location)}<br><strong>Current role / company</strong>: ${safeText(profile.designation)} · ${safeText(profile.currentCompany)}<br><strong>Total / relevant experience</strong>: ${safeText(profile.totalExperience)} · ${safeText(profile.relevantExperience)}<br><strong>Employment history</strong>: ${safeText(employmentHistory)}<br><strong>Education</strong>: ${safeText((profile.education || []).join(', '))}<br><strong>Skills</strong>: ${safeText((profile.skills || []).join(', '))}<br><strong>Industries</strong>: ${safeText((profile.industries || []).join(', '))}<br><strong>Certifications / tools</strong>: ${safeText([...(profile.certifications || []), ...(profile.tools || [])].join(', '))}<br><strong>Notice period / CTC</strong>: ${safeText(profile.noticePeriod)} · ${safeText(profile.currentCtc)} · ${safeText(profile.expectedCtc)}<br><strong>Responsibilities</strong>: ${safeText((profile.responsibilities || []).join('; '))}<br><strong>Achievements</strong>: ${safeText((profile.achievements || []).join('; '))}<br><strong>Evidence from CV</strong>: ${(profile.evidence || []).map(item => `${escapeHtml(item.field)}: “${escapeHtml(item.quote)}”`).join('; ') || 'Not Mentioned'}<br><strong>History</strong>: ${(candidate.history || []).map(item => `${escapeHtml(item.at)} ${escapeHtml(item.type)}`).join('; ') || 'No history'}`;
  $('#candidateDialog').showModal();
}
async function encodeFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
function printReport() {
  const jobId = $('#exportJob').value;
  const candidateId = $('#exportCandidate').value;
  const rows = state.matches.filter(match => (!jobId || match.jobId === jobId) && (!candidateId || match.candidateId === candidateId)).slice().sort((a, b) => b.total - a.total).map(match => {
    const candidate = candidateFor(match.candidateId) || {}, job = jobFor(match.jobId) || {};
    return `<tr><td>${escapeHtml(candidate.name || 'Not Mentioned')}<br>${escapeHtml(candidate.email || '')}<br>${escapeHtml(candidate.phone || '')}</td><td>${escapeHtml(job.title || 'Archived job')}</td><td>${match.total}% · ${escapeHtml(match.category)}<br>${match.mandatoryMet ? 'Mandatory met' : 'Mandatory gap'}</td><td>${escapeHtml((match.matchedSkills || []).join(', ') || 'None')}</td><td>${escapeHtml((match.missingSkills || []).join(', ') || 'None')}</td><td>${escapeHtml(match.relevantExperience || 'Not Mentioned')}<br>${escapeHtml(match.recommendation || '')}</td></tr>`;
  }).join('');
  const report = window.open('', '_blank');
  if (!report) return alert('Allow pop-ups to print the RecruitIQ report.');
  report.document.write(`<!doctype html><html><head><title>RecruitIQ screening report</title><style>body{font:12px Arial,sans-serif;color:#172d3c;padding:24px}h1{font-size:20px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccd7de;padding:8px;text-align:left;vertical-align:top}th{background:#eef4f7}small{color:#60717a}@media print{body{padding:0}}</style></head><body><h1>RecruitIQ screening report</h1><p>${candidateId ? escapeHtml(candidateFor(candidateId)?.name || 'Selected candidate') : jobId ? escapeHtml(jobFor(jobId)?.title || 'Selected job') : 'All job openings'} · Generated ${escapeHtml(new Date().toLocaleString())}</p><table><thead><tr><th>Candidate contact</th><th>Job</th><th>Match</th><th>Matched skills</th><th>Missing skills</th><th>Experience / recommendation</th></tr></thead><tbody>${rows || '<tr><td colspan="6">No saved match reports.</td></tr>'}</tbody></table><script>window.onload=()=>window.print();<` + `/script></body></html>`);
  report.document.close();
}
async function openMatchModal(candidateId) {
  const candidate = candidateFor(candidateId);
  if (!candidate) return;
  const activeJobs = state.jobs.filter(j => j.status === 'Active');
  if (!activeJobs.length) {
    alert('There are no active job openings available. Create an active job first.');
    return;
  }
  $('#matchCandidateId').value = candidateId;
  $('#matchDialogTitle').textContent = `AI Match · ${candidate.name}`;
  $('#matchDialogSubtitle').textContent = `Match ${candidate.name} against an active job opening to evaluate ATS score, required skills, and mandatory criteria.`;
  $('#matchSelectJob').innerHTML = activeJobs.map(j => `<option value="${escapeHtml(j.id)}">${escapeHtml(j.title)}</option>`).join('');
  $('#matchCandidateMessage').textContent = '';
  $('#matchCandidateCv').value = '';
  try {
    const detail = await api(`/candidates/${encodeURIComponent(candidateId)}`);
    if (detail?.cvText) {
      $('#matchCandidateCv').value = detail.cvText;
    }
  } catch (_) {}
  $('#matchCandidateDialog').showModal();
}

function init() {
  fillWeights();
  $('#matchScope').addEventListener('change', event => {
    $('.riq-existing-candidates').classList.toggle('select-mode', event.target.value === 'selected');
    $('#runSelectedMatch').textContent = event.target.value === 'all' ? 'Match all candidates with Gemini' : 'Match selected candidates with Gemini';
  });
  $('#selectAllCvCandidates').addEventListener('change', event => {
    $$('[data-select-candidate]:not(:disabled)').forEach(input => { input.checked = event.target.checked; });
  });
  document.body.addEventListener('click', event => {
    const button = event.target.closest('[data-view-cv]');
    if (button) showCandidateCv(button.dataset.viewCv);
  });
  $('#candidateStatusFilter').innerHTML = `<option value="">All statuses</option>${STATUSES.map(status => `<option>${escapeHtml(status)}</option>`).join('')}`;
  $('#dialogStatus').innerHTML = statusOptions('Hold');
  $$('.tracker-tabs [role=tab]').forEach(button => button.addEventListener('click', () => choosePage(button.dataset.page)));
  document.body.addEventListener('change', event => {
    const selectAll = event.target.closest('[data-bulk-all]');
    if (selectAll) {
      const type = selectAll.dataset.bulkAll;
      selectAll.closest('table').querySelectorAll(`[data-bulk-select="${type}"]`).forEach(box => {
        if (selectAll.checked) selectedForDelete[type].add(box.dataset.id);
        else selectedForDelete[type].delete(box.dataset.id);
      });
      syncBulkActions();
      return;
    }
    const checkbox = event.target.closest('[data-bulk-select]');
    if (!checkbox) return;
    const ids = selectedForDelete[checkbox.dataset.bulkSelect];
    if (checkbox.checked) ids.add(checkbox.dataset.id); else ids.delete(checkbox.dataset.id);
    syncBulkActions();
  });
  document.body.addEventListener('click', event => {
    const remove = event.target.closest('[data-bulk-delete]'), clear = event.target.closest('[data-bulk-clear]');
    if (remove) deleteBulkRecords(remove.dataset.bulkDelete);
    if (clear) { selectedForDelete[clear.dataset.bulkClear].clear(); syncBulkActions(); }
  });
  $('#refreshButton').addEventListener('click', () => refresh().catch(error => alert(error.message)));
  $('#matchJobChoice').addEventListener('change', event => {
    $('#matchJobFilter').value = event.target.value;
    activeResultCandidateIds = null;
    renderMatches();
  });
  $('#runSelectedMatch').addEventListener('click', async event => {
    const button = event.currentTarget;
    const jobId = $('#matchJobChoice').value;
    const matchAll = $('#matchScope').value === 'all';
    const selectedIds = new Set($$('[data-select-candidate]:checked').map(input => input.dataset.selectCandidate));
    const candidates = state.candidates.filter(candidate => candidate.hasCv && (matchAll || selectedIds.has(candidate.id)));
    if (!jobId) return setMessage('#matchRunMessage', 'Save or select an active job description first.', true);
    if (!matchAll && !selectedIds.size) return setMessage('#matchRunMessage', 'Select at least one candidate CV.', true);
    if (!candidates.length) return setMessage('#matchRunMessage', 'No selected candidates have readable saved CVs.', true);
    button.disabled = true;
    activeResultCandidateIds = new Set(candidates.map(candidate => candidate.id));
    $('#matchJobFilter').value = jobId;
    renderMatches();
    try {
      const ai = await api('/ai-status');
      if (!ai.configured) throw new Error('Gemini AI is not connected. Add GEMINI_API_KEY on the server or configure a Gemini key in AI Settings.');
      if (ai.provider !== 'gemini') throw new Error(`RecruitIQ requires Gemini. The configured provider is ${ai.provider}; select Gemini in AI Settings.`);
      let completed = 0, failed = 0;
      const failures = [];
      for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        setMessage('#matchRunMessage', `Gemini is matching ${candidate.name} (${index + 1} of ${candidates.length})…`);
        try {
          for (let attempt = 0; ; attempt++) {
            try {
              await api(`/jobs/${encodeURIComponent(jobId)}/match/${encodeURIComponent(candidate.id)}`, { method: 'POST', body: '{}' });
              break;
            } catch (error) {
              const throttled = /rate limit|too many ai requests/i.test(error.message) && !/quota exhausted/i.test(error.message);
              if (!throttled || attempt > 0) throw error;
              setMessage('#matchRunMessage', 'Gemini rate limit reached. Waiting one minute, then retrying this CV…');
              await new Promise(resolve => setTimeout(resolve, 61000));
            }
          }
          completed++;
        } catch (error) {
          failed++;
          failures.push(`${candidate.name}: ${error.message}`);
        }
        if (index < candidates.length - 1) await new Promise(resolve => setTimeout(resolve, 1600));
      }
      await refresh();
      $('#matchJobFilter').value = jobId;
      $('#matchJobChoice').value = jobId;
      renderMatches();
      setMessage('#matchRunMessage', `Completed ${completed} of ${candidates.length} CV matches${failed ? `. ${failures.slice(0, 3).join('; ')}` : ''}.`);
    } catch (error) {
      setMessage('#matchRunMessage', error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  $('#jobForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || event.target.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const body = { title: $('#jobTitle').value.trim(), description: $('#jobDescription').value.trim(), requirements: currentRequirements() };
      const job = await saveJobRecord(body);
      editingJobId = '';
      event.target.reset();
      $('#saveJobButton').textContent = 'Save JD and continue to CVs';
      fillWeights();
      await refresh();
      $('#uploadJob').value = job.id;
      setMessage('#jobMessage', 'JD saved. Add CVs, then select candidates and run Gemini matching.');
      await choosePage('uploads');
    } catch (error) { setMessage('#jobMessage', error.message, true); }
    finally { button.disabled = false; }
  });
  $('#extractJobButton').addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true; setMessage('#jobMessage', 'Extracting requirements…');
    try {
      const extracted = await api('/jobs/extract', { method: 'POST', body: JSON.stringify({ description: $('#jobDescription').value }) });
      if (extracted.title) $('#jobTitle').value = extracted.title;
      const req = extracted.requirements || {};
      $('#minExperience').value = req.minExperience || '';
      setLines('#jobSkills', req.skills); setLines('#jobMandatory', req.mandatory); setLines('#jobEducation', req.education);
      setLines('#jobPreferredSkills', req.preferredSkills);
      setLines('#jobIndustries', req.industries); setLines('#jobResponsibilities', req.responsibilities);
      setLines('#jobTools', [...(req.tools || []), ...(req.certifications || [])]); fillWeights(req.weights);
      setMessage('#jobMessage', 'Review and edit extracted requirements before saving.');
    } catch (error) { setMessage('#jobMessage', error.message, true); }
    finally { button.disabled = false; }
  });
  $('#jobFile').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!$('#jobTitle').value.trim()) $('#jobTitle').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    if (file.size > 10 * 1024 * 1024) { setMessage('#jobMessage', 'Job-description file must be 10 MB or smaller.', true); event.target.value = ''; return; }
    const saveButton = $('#saveJobButton');
    saveButton.disabled = true;
    setMessage('#jobMessage', 'Reading and saving the job description...');
    try {
      const description = await api('/jobs/read-document', { method: 'POST', body: JSON.stringify({ name: file.name, data: await encodeFile(file) }) });
      $('#jobDescription').value = description.description;
      const body = { title: $('#jobTitle').value.trim(), description: description.description, requirements: currentRequirements() };
      const job = await saveJobRecord(body);
      editingJobId = job.id;
      $('#saveJobButton').textContent = 'Update JD and continue to CVs';
      await refresh();
      $('#uploadJob').value = job.id;
      setMessage('#jobMessage', `JD saved to the database as "${job.title}". Review or edit it, then click Update JD and continue to CVs.`);
    } catch (error) {
      setMessage('#jobMessage', `${error.message} The JD text stays in the form; click Save JD and continue to CVs to retry saving.`, true);
    } finally {
      saveButton.disabled = false;
    }
  });
  $('#jobList').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-job]'), toggle = event.target.closest('[data-toggle-job]');
    try {
      if (edit) loadJobIntoForm(jobFor(edit.dataset.editJob));
      if (toggle) {
        const job = jobFor(toggle.dataset.toggleJob);
        await api(`/jobs/${encodeURIComponent(job.id)}`, { method: 'PUT', body: JSON.stringify({ status: job.status === 'Active' ? 'Closed' : 'Active' }) });
        await refresh();
      }
    } catch (error) { alert(error.message); }
  });
  $('#uploadForm').addEventListener('submit', async event => {
    event.preventDefault();
    const files = [...$('#cvFiles').files], jobId = $('#uploadJob').value;
    if (!files.length) return setMessage('#uploadMessage', 'Choose at least one CV file.', true);
    if (files.length > 25) return setMessage('#uploadMessage', 'Upload no more than 25 files at a time.', true);
    if (files.some(file => file.size > 10 * 1024 * 1024)) return setMessage('#uploadMessage', 'Each file must be 10 MB or smaller.', true);
    if (files.reduce((total, file) => total + file.size, 0) > 20 * 1024 * 1024) return setMessage('#uploadMessage', 'Keep each batch at or below 20 MB total; split larger batches into smaller uploads.', true);
    const button = $('#uploadButton'); button.disabled = true; setMessage('#uploadMessage', 'Preparing files…');
    try {
      const encoded = await Promise.all(files.map(async file => ({ name: file.name, data: await encodeFile(file) })));
      const rows = await api('/uploads', { method: 'POST', body: JSON.stringify({ ...(jobId ? { jobId } : {}), files: encoded }) });
      setMessage('#uploadMessage', jobId
        ? `Queued ${rows.length} file(s). Processing status will update automatically.`
        : `Queued ${rows.length} file(s). They will be saved to your candidate database and can be matched after you add a JD.`);
      event.target.reset();
      await refresh();
      if (jobId) {
        choosePage('matches');
        $('#matchJobFilter').value = jobId;
        $('#matchJobChoice').value = jobId;
        renderMatches();
      }
    } catch (error) { setMessage('#uploadMessage', error.message, true); }
    finally { button.disabled = false; }
  });
  $('#uploadList').addEventListener('click', async event => {
    const reportButton = event.target.closest('[data-match-detail]');
    if (reportButton) { showMatchDetail(reportButton.dataset.matchDetail); return; }
    const button = event.target.closest('[data-retry]');
    if (!button) return;
    button.disabled = true;
    try { await api(`/uploads/${encodeURIComponent(button.dataset.retry)}/retry`, { method: 'POST', body: '{}' }); await refresh(); }
    catch (error) { alert(error.message); }
  });
  if ($('#shortlistStatusFilter')) {
    $('#shortlistStatusFilter').innerHTML = `<option value="">All shortlist statuses</option>${['Shortlisted', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'].map(s => `<option value="${s}">${s}</option>`).join('')}`;
  }
  ['#candidateSearch', '#candidateLocation', '#candidateExperience', '#candidateDesignation', '#candidateSkill', '#candidateEducation', '#candidateMinimum', '#candidateMaximum', '#candidateStatusFilter', '#candidateRecruiterFilter'].forEach(selector => {
    const el = $(selector);
    if (el) {
      el.addEventListener('input', debounce(renderCandidates));
      el.addEventListener('change', renderCandidates);
    }
  });
  ['#shortlistSearch', '#shortlistRecruiterFilter', '#shortlistStatusFilter'].forEach(selector => {
    const el = $(selector);
    if (el) {
      el.addEventListener('input', debounce(renderShortlist));
      el.addEventListener('change', renderShortlist);
    }
  });
  $('#candidateList').addEventListener('change', async event => {
    const select = event.target.closest('[data-status-id]');
    if (!select) return;
    try { await api(`/candidates/${encodeURIComponent(select.dataset.statusId)}`, { method: 'PUT', body: JSON.stringify({ status: select.value }) }); await refresh(); }
    catch (error) { alert(error.message); await refresh(); }
  });
  $('#candidateList').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-candidate]'), profile = event.target.closest('[data-profile-candidate]'), exportCandidate = event.target.closest('[data-export-candidate]'), rematch = event.target.closest('[data-rematch-candidate]'), openMatch = event.target.closest('[data-open-match]');
    if (openMatch) openMatchModal(openMatch.dataset.openMatch);
    if (edit) openCandidateDialog(edit.dataset.editCandidate);
    if (profile) showCandidateProfile(profile.dataset.profileCandidate);
    if (exportCandidate) location.href = `/api/recruit-iq/export.xlsx?candidateId=${encodeURIComponent(exportCandidate.dataset.exportCandidate)}`;
    if (rematch) {
      const jobId = rematch.closest('tr').querySelector('[data-rematch-job]').value;
      if (!jobId) return alert('Select an active job opening.');
      rematch.disabled = true;
      api(`/jobs/${encodeURIComponent(jobId)}/match/${encodeURIComponent(rematch.dataset.rematchCandidate)}`, { method: 'POST', body: '{}' })
        .then(async () => { await refresh(); choosePage('matches'); $('#matchJobFilter').value = jobId; $('#matchJobChoice').value = jobId; renderMatches(); })
        .catch(error => {
          if (error.message.includes('CV text')) {
            openMatchModal(rematch.dataset.rematchCandidate);
          } else {
            alert(error.message);
          }
        })
        .finally(() => { rematch.disabled = false; });
    }
  });
  $('#addCandidateButton').addEventListener('click', () => { $('#addCandidateMessage').textContent = ''; $('#addCandidateDialog').showModal(); });
  $('#addCandidateForm').addEventListener('submit', async event => {
    event.preventDefault(); const button = event.submitter; button.disabled = true;
    try {
      await api('/candidates', { method: 'POST', body: JSON.stringify({
        name: $('#newName').value, email: $('#newEmail').value, phone: $('#newPhone').value,
        recruiter: $('#newRecruiter').value, cvText: $('#newCvText') ? $('#newCvText').value : ''
      }) });
      $('#addCandidateDialog').close(); event.target.reset(); await refresh();
    } catch (error) { $('#addCandidateMessage').textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('#matchCandidateForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#runMatchButton');
    const msg = $('#matchCandidateMessage');
    const candidateId = $('#matchCandidateId').value;
    const jobId = $('#matchSelectJob').value;
    const cvText = $('#matchCandidateCv').value.trim();
    if (!jobId) { msg.textContent = 'Please select a job opening.'; return; }
    button.disabled = true;
    msg.textContent = 'Analyzing and running AI match assessment…';
    try {
      await api(`/jobs/${encodeURIComponent(jobId)}/match/${encodeURIComponent(candidateId)}`, {
        method: 'POST',
        body: JSON.stringify({ cvText })
      });
      $('#matchCandidateDialog').close();
      await refresh();
      choosePage('matches');
      $('#matchJobFilter').value = jobId;
      $('#matchJobChoice').value = jobId;
      renderMatches();
    } catch (error) {
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  $('#candidateForm').addEventListener('submit', async event => {
    event.preventDefault(); const button = event.submitter; button.disabled = true;
    try {
      await api(`/candidates/${encodeURIComponent($('#dialogCandidateId').value)}`, { method: 'PUT', body: JSON.stringify({
        status: $('#dialogStatus').value, recruiter: $('#dialogRecruiter').value, followUpDate: $('#dialogFollowUp').value,
        comments: $('#dialogComments').value, interviewNotes: $('#dialogInterviewNotes').value, rejectionReason: $('#dialogRejectionReason').value
      }) });
      $('#candidateDialog').close(); await refresh();
    } catch (error) { $('#dialogMessage').textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('#matchJobFilter').addEventListener('change', renderMatches);
  if ($('#matchRecruiterFilter')) $('#matchRecruiterFilter').addEventListener('change', renderMatches);
  $('#matchSearch').addEventListener('input', debounce(renderMatches));
  $('#matchMinimum').addEventListener('input', debounce(renderMatches));
  $('#matchList').addEventListener('change', event => {
    const checkbox = event.target.closest('[data-compare]'); if (!checkbox) return;
    if (checkbox.checked && selectedForCompare.size >= 2) { checkbox.checked = false; return alert('Select no more than two results.'); }
    if (checkbox.checked) selectedForCompare.add(checkbox.dataset.compare); else selectedForCompare.delete(checkbox.dataset.compare);
  });
  $('#compareButton').addEventListener('click', renderCompare);
  $('#matchList').addEventListener('click', async event => {
    const reportButton = event.target.closest('[data-match-detail]');
    if (reportButton) { showMatchDetail(reportButton.dataset.matchDetail); return; }
    const shortlistButton = event.target.closest('[data-shortlist-candidate]');
    if (!shortlistButton) return;
    shortlistButton.disabled = true;
    try {
      await api(`/candidates/${encodeURIComponent(shortlistButton.dataset.shortlistCandidate)}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'Shortlisted' })
      });
      await refresh();
    } catch (error) {
      alert(error.message);
      shortlistButton.disabled = false;
    }
  });
  $('#candidateDialog').addEventListener('click', async event => {
    const button = event.target.closest('[data-rerun-match]');
    if (!button) return;
    const matchId = button.dataset.rerunMatch;
    button.disabled = true;
    button.textContent = 'Re-evaluating…';
    try {
      const res = await api(`/matches/${encodeURIComponent(matchId)}/rerun`, { method: 'POST' });
      await refresh();
      if (res?.match?.id) showMatchDetail(res.match.id);
    } catch (error) {
      button.disabled = false;
      button.textContent = 'Re-run AI evaluation';
      alert(error.message);
    }
  });
  $('#shortlistList').addEventListener('click', event => { const button = event.target.closest('[data-edit-candidate]'); if (button) openCandidateDialog(button.dataset.editCandidate); });
  $('#exportButton').addEventListener('click', () => {
    const jobId = $('#exportJob').value;
    const candidateId = $('#exportCandidate').value;
    const params = new URLSearchParams();
    if (jobId) params.set('jobId', jobId);
    if (candidateId) params.set('candidateId', candidateId);
    const query = params.toString();
    location.href = `/api/recruit-iq/export.xlsx${query ? `?${query}` : ''}`;
  });
  $('#printButton').addEventListener('click', printReport);
  $$('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  $('#logout').addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.replace('/'); });
  refresh().catch(error => { $('#metrics').innerHTML = `<p class="status-message">${escapeHtml(error.message)}</p>`; });
  setInterval(() => {
    if (!document.hidden && state.processing.some(item => ['queued', 'processing'].includes(item.status))) refresh().catch(() => {});
  }, 2500);
  api('/ai-status').then(data => {
    const note = data.configured && data.provider === 'gemini' ? `Gemini AI connected${data.model ? ` · ${data.model}` : ''}.` : data.configured ? `AI is configured for ${data.provider}; select Gemini in Settings to match CVs with Gemini.` : 'Gemini is not connected. Add GEMINI_API_KEY on the server or configure an AI key in Settings.';
    $('#simpleAiStatus').textContent = note;
    if ($('#aiConfig')) $('#aiConfig').textContent = note;
  }).catch(() => { $('#simpleAiStatus').textContent = 'Could not check the AI connection.'; });
}
init();
