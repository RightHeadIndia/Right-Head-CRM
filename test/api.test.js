const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { dateKey } = require('../lib/talent-mis');
const healthCheckData = require('../public/health-check-data');

const PASSWORD = 'test-password-123456';
const CRM_PASSWORD = 'crm-login-password-123456';
const TALENT_PASSWORD = 'talent-login-password-123456';
let proc, base, cookie = '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-api-'));

async function call(method, url, body, opts = {}) {
  const r = await fetch(base + url, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(opts.nocookie ? {} : { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch (_) { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
}

test.before(async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), APP_PASSWORD: PASSWORD, CRM_LOGIN_PASSWORD: CRM_PASSWORD, TALENT_LOGIN_PASSWORD: TALENT_PASSWORD, CRM_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), CRM_DB_FILE: path.join(dir, 'crm.sqlite'), GROQ_API_KEY: '', AI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 15000);
    proc.stdout.on('data', d => { if (String(d).includes('CRM running')) { clearTimeout(t); resolve(); } });
    proc.stderr.on('data', d => { if (/Error/.test(String(d))) { clearTimeout(t); reject(new Error(String(d))); } });
  });
});
test.after(() => { if (proc) proc.kill(); });

test('everything requires login', async () => {
  assert.equal((await call('GET', '/api/clients', undefined, { nocookie: true })).status, 401);
  assert.equal((await call('GET', '/api/candidates', undefined, { nocookie: true })).status, 401);
  const page = await call('GET', '/', undefined, { nocookie: true });
  assert.equal(page.status, 200);
  assert.match(page.text, /Talent Acquisition/);
  assert.match(page.text, /HR Health Check/);
  assert.equal((await call('GET', '/portal.css', undefined, { nocookie: true })).status, 200);
  const theme = await call('GET', '/theme.js', undefined, { nocookie: true });
  assert.equal(theme.status, 200);
  assert.match(theme.headers.get('content-type'), /javascript/);
  const talent = await call('GET', '/talent.html', undefined, { nocookie: true });
  assert.equal(talent.status, 302);
  assert.equal(talent.headers.get('location'), '/login.html?product=talent&next=%2Ftalent.html');
  assert.equal((await call('GET', '/login.html', undefined, { nocookie: true })).status, 200);
  assert.match((await call('GET', '/login.html', undefined, { nocookie: true })).text, /type="email"/);
  assert.deepEqual((await call('GET', '/api/auth/session', undefined, { nocookie: true })).json.loginEmails, {
    crm: 'contact@righthead.in',
    talent: 'avvni.sharrma@righthead.in'
  });
  assert.equal((await call('GET', '/api/backup', undefined, { nocookie: true })).status, 401);
  assert.equal((await call('GET', '/api/notifications', undefined, { nocookie: true })).status, 401);
});

test('wrong password is refused, right password signs in', async () => {
  assert.equal((await call('POST', '/api/auth/login', { product: 'crm', email: 'contact@righthead.in', password: 'nope' }, { nocookie: true })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { product: 'crm', email: 'wrong@righthead.in', password: CRM_PASSWORD }, { nocookie: true })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { product: 'talent', email: 'contact@righthead.in', password: CRM_PASSWORD }, { nocookie: true })).status, 401);
  const ok = await call('POST', '/api/auth/login', { product: 'crm', email: 'contact@righthead.in', password: CRM_PASSWORD }, { nocookie: true });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/auth/session')).json.authenticated, true);
  assert.equal((await call('GET', '/api/auth/session')).json.product, 'crm');
  assert.match((await call('GET', '/')).text, /Talent Acquisition/);
  assert.match((await call('GET', '/index.html')).text, /id="view"/);
  assert.equal((await call('GET', '/api/candidates')).status, 401);
  assert.equal((await call('GET', '/talent.html')).headers.get('location'), '/login.html?product=talent&next=%2Ftalent.html');
});

test('HR Health Check requires all 70 ratings, keeps business impact unscored, and protects consultant editing', async () => {
  const login = await call('POST', '/api/auth/login', { product: 'crm', email: 'contact@righthead.in', password: CRM_PASSWORD }, { nocookie: true });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const answers = Object.fromEntries(healthCheckData.sections.flatMap(([, questions], section) => questions.map((_, question) => [`${section}-${question}`, 1])));
  const businessImpact = Object.fromEntries(healthCheckData.businessImpactQuestions.map((_, index) => [index, ['Yes', 'No', 'Not Sure'][index % 3]]));
  const payload = { company: 'Health Check API', industry: 'Services', employees: '51–200', contact: 'Test Contact', email: 'health@example.test', answers, businessImpact, scores: [10, 5, 8, 6, 8, 6, 8, 5, 6, 8], overall: 70 };
  const incomplete = { ...payload, answers: { ...answers } }; delete incomplete.answers['9-7'];
  assert.equal((await call('POST', '/api/health-assessments', incomplete, { nocookie: true })).status, 400);
  const submitted = await call('POST', '/api/health-assessments', payload, { nocookie: true });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.json.overall, 70);
  assert.equal(submitted.json.maximumScore, 350);
  assert.equal(submitted.json.status, 'Immediate Attention Recommended');
  assert.equal(submitted.json.sections.length, 10);
  assert.equal(submitted.json.businessImpactQuestions.length, 7);
  assert.equal(submitted.json.businessImpactQuestions[0].answer, 'Yes');
  const unauthorized = await call('GET', '/api/health-assessments', undefined, { nocookie: true });
  assert.equal(unauthorized.status, 401);
  const fields = Object.fromEntries(healthCheckData.consultantFields.map((_, index) => [index, `Consultant note ${index + 1}`]));
  const updated = await call('PATCH', `/api/health-assessments/${submitted.json.id}`, { consultantObservations: fields });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.consultantObservations[8], 'Consultant note 9');
  const reports = await call('GET', '/api/health-assessments');
  assert.equal(reports.status, 200);
  assert.ok(reports.json.some(record => record.id === submitted.json.id));
});

test('candidate pipeline supports validation, updates, and deletion', async () => {
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/recruit-iq/ai-status')).json.configured, false);
  assert.equal((await call('GET', '/talent.html')).status, 200);
  assert.equal((await call('GET', '/api/clients')).status, 401);
  assert.equal((await call('POST', '/api/candidates', { role: 'Designer' })).status, 400);
  assert.equal((await call('POST', '/api/candidates', { name: 'Asha', role: 'Designer', email: 'bad', stage: 'Unknown' })).status, 400);
  const created = await call('POST', '/api/candidates', {
    name: ' Asha Sharma ', role: 'Product Designer', email: 'asha@example.com', source: 'Referral', notes: 'Portfolio received'
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.name, 'Asha Sharma');
  assert.equal(created.json.stage, 'Screening');
  assert.ok(created.json.id);

  const updated = await call('PUT', `/api/candidates/${created.json.id}`, { stage: 'Interview', notes: 'Interview scheduled' });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.stage, 'Interview');
  const bulkInterviewUpdate = await call('POST', '/api/candidates/bulk-interview-update', {
    updates: [{ id: created.json.id, rounds: [{ index: 0, completionStatus: 'Completed', completedAt: '2026-12-17' }] }]
  });
  assert.equal(bulkInterviewUpdate.status, 200);
  assert.deepEqual(bulkInterviewUpdate.json, { updatedCandidates: 1, updatedRounds: 1 });
  const updatedInterviewCandidate = (await call('GET', '/api/candidates')).json.find(candidate => candidate.id === created.json.id);
  assert.equal(updatedInterviewCandidate.interviews[0].completionStatus, 'Completed');
  assert.equal(updatedInterviewCandidate.interviews[0].completedAt, '2026-12-17');
  assert.equal((await call('POST', '/api/candidates/bulk-interview-update', {
    updates: [{ id: created.json.id, rounds: [{ index: 0, completionStatus: 'Not a valid status' }] }]
  })).status, 400);
  const rescheduledInterview = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...updatedInterviewCandidate.interviews[0], completionStatus: 'Rescheduled' }]
  });
  assert.equal(rescheduledInterview.status, 200);
  assert.equal(rescheduledInterview.json.interviews[0].completionStatus, 'Rescheduled');
  const interviewTransition = rescheduledInterview.json.statusHistory.find(event => event.fromStage === 'Screening');
  assert.equal(interviewTransition.stage, 'Interview');
  const trackerStatusUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...rescheduledInterview.json.interviews[0], candidateStatus: 'Shortlisted for TI' }]
  });
  assert.equal(trackerStatusUpdate.status, 200);
  assert.equal(trackerStatusUpdate.json.stage, 'Shortlisted');
  assert.equal(trackerStatusUpdate.json.statusHistory.at(-1).fromStage, 'Interview');
  assert.equal(trackerStatusUpdate.json.statusHistory.at(-1).stage, 'Shortlisted');
  const holdStatusUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...trackerStatusUpdate.json.interviews[0], candidateStatus: 'Hold' }]
  });
  assert.equal(holdStatusUpdate.json.stage, 'Shortlisted');
  const notShortlistedUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...holdStatusUpdate.json.interviews[0], candidateStatus: 'Not Shortlisted, Poor communication' }]
  });
  assert.equal(notShortlistedUpdate.json.stage, 'Rejected');
  const noShowUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...notShortlistedUpdate.json.interviews[0], candidateStatus: 'NO show' }]
  });
  assert.equal(noShowUpdate.json.stage, 'Rejected');
  const offeredUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...noShowUpdate.json.interviews[0], candidateStatus: 'Offered' }]
  });
  assert.equal(offeredUpdate.json.stage, 'Offer');
  const selectedUpdate = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...offeredUpdate.json.interviews[0], candidateStatus: 'Selected' }]
  });
  assert.equal(selectedUpdate.json.stage, 'Shortlisted');
  const legacyJoined = await call('PUT', `/api/candidates/${created.json.id}`, { stage: 'Joining' });
  assert.equal(legacyJoined.status, 200);
  assert.equal(legacyJoined.json.stage, 'Joined');
  assert.equal((await call('PUT', `/api/candidates/${created.json.id}`, { stage: 'Unknown' })).status, 400);
  const listedCandidates = await call('GET', '/api/candidates');
  assert.equal(listedCandidates.json[0].id, created.json.id);
  assert.equal(listedCandidates.json[0].stage, 'Joined', 'a newer manual stage is not replaced by an older tracker outcome');
  assert.equal((await call('DELETE', `/api/candidates/${created.json.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/candidates/${created.json.id}`)).status, 404);
  const staleTrackerCandidate = await call('POST', '/api/candidates', {
    name: 'Tracker Outcome Reconciliation', role: 'Engineer', recruiter: 'Rashi', stage: 'Screening',
    interviews: [{ date: '2026-07-10', recruiter: 'Rashi', candidateStatus: 'Shortlisted for TI' }]
  });
  assert.equal(staleTrackerCandidate.status, 200);
  assert.equal(staleTrackerCandidate.json.stage, 'Screening');
  const reconciledCandidate = (await call('GET', '/api/candidates')).json.find(candidate => candidate.id === staleTrackerCandidate.json.id);
  assert.equal(reconciledCandidate.stage, 'Shortlisted');
  assert.equal(reconciledCandidate.statusHistory.at(-1).stage, 'Shortlisted');
  assert.equal((await call('DELETE', `/api/candidates/${staleTrackerCandidate.json.id}`)).status, 200);
  const legacyTrackerOutcome = await call('POST', '/api/candidates', {
    name: 'Legacy Tracker Outcome', role: 'Engineer', recruiter: 'Rashi', stage: 'Screening',
    interviewStatus: 'Shortlisted for TI',
    interviews: [{ date: '2026-07-11', recruiter: 'Rashi' }]
  });
  assert.equal(legacyTrackerOutcome.status, 200);
  const reconciledLegacyOutcome = (await call('GET', '/api/candidates')).json.find(candidate => candidate.id === legacyTrackerOutcome.json.id);
  assert.equal(reconciledLegacyOutcome.stage, 'Shortlisted');
  assert.equal((await call('DELETE', `/api/candidates/${legacyTrackerOutcome.json.id}`)).status, 200);
  const crmLogin = await call('POST', '/api/auth/login', {
    product: 'crm', email: 'contact@righthead.in', password: CRM_PASSWORD
  });
  assert.equal(crmLogin.status, 200);
  cookie = crmLogin.headers.get('set-cookie').split(';')[0];
});

test('recruiter candidate access follows the primary recruiter assignment', async () => {
  const adminLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
  cookie = adminCookie;

  const password = 'recruiter-isolation-password-123';
  const addRecruiter = async (name, email) => {
    const created = await call('POST', '/api/ta-recruiters', { name });
    assert.equal(created.status, 200);
    assert.equal((await call('PUT', `/api/ta-recruiters/${created.json.id}/account`, { email, password })).status, 200);
    return { ...created.json, email };
  };
  const primary = await addRecruiter('Exclusive Primary Recruiter', 'exclusive-primary@example.test');
  const activityOnly = await addRecruiter('Exclusive Activity Recruiter', 'exclusive-activity@example.test');
  const created = await call('POST', '/api/candidates', {
    name: 'Exclusive Ownership Candidate',
    role: 'Engineer',
    email: 'exclusive-ownership@example.test',
    recruiter: primary.name,
    stage: 'Interview',
    interviews: [{
      id: 'activity-only-interview',
      date: '2025-02-03',
      company: 'Exclusive Test Company',
      role: 'Engineer',
      recruiter: activityOnly.name
    }]
  });
  assert.equal(created.status, 200);

  const secondaryLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: activityOnly.email, password
  });
  assert.equal(secondaryLogin.status, 200);
  cookie = secondaryLogin.headers.get('set-cookie').split(';')[0];
  const secondaryCandidates = await call('GET', '/api/candidates');
  assert.equal(secondaryCandidates.status, 200);
  assert.equal(secondaryCandidates.json.some(candidate => candidate.id === created.json.id), false);
  assert.equal((await call('PUT', `/api/candidates/${created.json.id}`, { stage: 'Offer' })).status, 404);
  assert.equal((await call('DELETE', `/api/candidates/${created.json.id}`)).status, 404);

  const primaryLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: primary.email, password
  });
  assert.equal(primaryLogin.status, 200);
  cookie = primaryLogin.headers.get('set-cookie').split(';')[0];
  const primaryCandidates = await call('GET', '/api/candidates');
  const ownedCandidate = primaryCandidates.json.find(candidate => candidate.id === created.json.id);
  assert.ok(ownedCandidate);
  assert.equal(ownedCandidate.interviews[0].recruiter, activityOnly.name);
  const updated = await call('PUT', `/api/candidates/${created.json.id}`, {
    interviews: [{ ...ownedCandidate.interviews[0], completedAt: '2025-02-04' }]
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.interviews[0].recruiter, activityOnly.name);
  cookie = adminCookie;
});

test('CV share pipeline stage validates and persists', async () => {
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];

  assert.equal((await call('POST', '/api/ta-cv-shares/detect-stage', {
    name: 'candidate.txt', data: Buffer.from('Candidate: Jordan Lee\nCurrent Status: Awaiting feedback').toString('base64')
  }, { nocookie: true })).status, 401);
  const detected = await call('POST', '/api/ta-cv-shares/detect-stage', {
    name: 'candidate.txt', data: Buffer.from('Candidate: Jordan Lee\nCurrent Status: Awaiting feedback').toString('base64')
  });
  assert.equal(detected.status, 200);
  assert.deepEqual(detected.json, { stage: 'Awaiting feedback' });
  const notDetected = await call('POST', '/api/ta-cv-shares/detect-stage', {
    name: 'candidate.txt', data: Buffer.from('Jordan joined a new company after being shortlisted for a scholarship.').toString('base64')
  });
  assert.equal(notDetected.json.stage, null);

  const created = await call('POST', '/api/ta-cv-shares', {
    sharedAt: '2026-12-02', recruiter: 'Rashi', candidateName: 'CV Stage Candidate',
    cvStage: 'Shortlisted'
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.cvStage, 'Shortlisted');

  const invalid = await call('PUT', `/api/ta-cv-shares/${created.json.id}`, { cvStage: 'Unrecognized stage' });
  assert.equal(invalid.status, 400);
  const invalidDate = await call('PUT', `/api/ta-cv-shares/${created.json.id}`, { selectedAt: '2026-02-31' });
  assert.equal(invalidDate.status, 400);
  assert.equal((await call('GET', '/api/ta-mis?date=2026-02-31')).status, 400);

  const updated = await call('PUT', `/api/ta-cv-shares/${created.json.id}`, { cvStage: 'Awaiting feedback' });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.cvStage, 'Awaiting feedback');
  const listed = await call('GET', '/api/ta-cv-shares');
  assert.equal(listed.json.find(share => share.id === created.json.id).cvStage, 'Awaiting feedback');
});

test('Recruitment MIS applies filters, keeps company applications distinct, and exports matching totals', async () => {
  assert.equal((await call('GET', '/api/ta-mis', undefined, { nocookie: true })).status, 401);
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];

  const date = dateKey(new Date());
  const cvShare = {
    sharedAt: date, recruiter: 'MIS API Recruiter', candidateName: 'MIS API Candidate',
    email: 'mis-api@example.test', role: 'Engineer', cvStage: 'Offer released',
    selectedAt: date, offeredAt: date
  };
  const createdShares = [];
  for (const company of ['Acme MIS', 'Acme MIS', 'Beta MIS']) {
    const response = await call('POST', '/api/ta-cv-shares', { ...cvShare, company });
    assert.equal(response.status, 201);
    createdShares.push(response.json);
  }
  const candidate = await call('POST', '/api/candidates', {
    name: 'MIS API Candidate', email: 'mis-api@example.test', role: 'Engineer',
    company: 'Acme MIS', recruiter: 'MIS API Recruiter', stage: 'Offer',
    interviews: [
      { id: 'mis-acme-complete', date, company: 'Acme MIS', role: 'Engineer', recruiter: 'MIS API Recruiter', completionStatus: 'Completed' },
      { id: 'mis-beta-complete', date, company: 'Beta MIS', role: 'Engineer', recruiter: 'MIS API Recruiter', completionStatus: 'Completed' },
      { id: 'mis-acme-scheduled', date, company: 'Acme MIS', role: 'Engineer', recruiter: 'MIS API Recruiter', completionStatus: 'Scheduled' }
    ]
  });
  assert.equal(candidate.status, 200);

  const filters = `company=${encodeURIComponent('Acme MIS')}&recruiter=${encodeURIComponent('MIS API Recruiter')}&date=${date}`;
  const response = await call('GET', `/api/ta-mis?${filters}`);
  assert.equal(response.status, 200);
  assert.equal(response.json.summary.cvShared, 1, 'duplicate shares of one application count once');
  assert.equal(response.json.summary.interviewsConducted, 1, 'scheduled interview is excluded');
  assert.equal(response.json.summary.selected, 0);
  assert.equal(response.json.summary.offered, 1);
  assert.equal(response.json.summary.pending, 0);
  assert.equal(response.json.summary.other, 0);
  assert.equal(response.json.rows.length, 1);
  assert.equal(
    response.json.summary.pending + response.json.summary.rejected + response.json.summary.selected
      + response.json.summary.offered + response.json.summary.joined + response.json.summary.other,
    response.json.summary.cvShared
  );
  for (const metric of ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected', 'other']) {
    assert.equal(response.json.rows.reduce((total, row) => total + row[metric], 0), response.json.summary[metric]);
  }

  const noActivityCompany = `No MIS activity ${Date.now()}`;
  const noActivity = await call('GET', `/api/ta-mis?company=${encodeURIComponent(noActivityCompany)}&date=${date}`);
  assert.equal(noActivity.status, 200);
  assert.deepEqual(noActivity.json.rows, [], 'directory recruiters without matching activity are not shown');
  assert.equal(noActivity.json.summary.cvShared, 0);

  const exported = await fetch(`${base}/api/ta-export.xlsx?report=mis&${filters}`, { headers: { cookie } });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /spreadsheetml/);
  const XLSX = require('xlsx');
  const workbook = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['Recruitment MIS'], { header: 1, defval: '' });
  assert.deepEqual(rows[17], ['Overall totals', 1, 1, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(rows[16], ['Recruiter', 'CV Shared', 'Interviews Conducted', 'Shortlisted', 'Selected', 'Offered', 'Joined', 'Pending', 'Rejected', 'Other / In Progress']);
  assert.deepEqual(rows[18], [
    response.json.rows[0].recruiter, response.json.rows[0].cvShared, response.json.rows[0].interviewsConducted,
    response.json.rows[0].shortlisted, response.json.rows[0].selected, response.json.rows[0].offered,
    response.json.rows[0].joined, response.json.rows[0].pending, response.json.rows[0].rejected, response.json.rows[0].other
  ]);
  assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets['Data Issues'], { header: 1, defval: '' }).length - 1, response.json.dataIssues.length);
  assert.ok(workbook.Sheets['Data Issues']);

  assert.equal((await call('DELETE', `/api/candidates/${candidate.json.id}`)).status, 200);
  for (const share of createdShares) assert.equal((await call('DELETE', `/api/ta-cv-shares/${share.id}`)).status, 200);
});

test('Recruitment Tracker filters dated activity, saves targets, and exports weekly and monthly summaries', async () => {
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];

  const monday = new Date();
  monday.setUTCHours(0, 0, 0, 0);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 7);
  const dateKey = offset => {
    const date = new Date(monday);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const recruiter = 'Tracker API Recruiter';
  const application = {
    company: 'Tracker API Company', role: 'Engineer', candidateName: 'Tracker API Candidate',
    email: 'tracker-api@example.test', recruiter
  };
  const shortlist = { cvStage: 'Shortlisted for TI', shortlistedAt: dateKey(2) };
  const share1 = await call('POST', '/api/ta-cv-shares', { ...application, ...shortlist, sharedAt: dateKey(0) });
  const share2 = await call('POST', '/api/ta-cv-shares', { ...application, ...shortlist, sharedAt: dateKey(1) });
  assert.equal(share1.status, 201);
  assert.equal(share2.status, 201);
  const candidate = await call('POST', '/api/candidates', {
    name: application.candidateName, email: application.email, company: application.company,
    role: application.role, recruiter, stage: 'Interview',
    interviews: [{ id: 'tracker-completed-round', company: application.company, role: application.role, recruiter, date: dateKey(5), completedAt: dateKey(2), completionStatus: 'Completed' }]
  });
  assert.equal(candidate.status, 200);
  assert.equal((await call('PUT', `/api/candidates/${candidate.json.id}`, {
    interviews: [{ ...candidate.json.interviews[0], completedAt: '2026-02-31' }]
  })).status, 400);

  const recruiterRecord = (await call('GET', '/api/ta-recruiters')).json.find(person => person.name === recruiter);
  assert.ok(recruiterRecord?.id);
  assert.equal((await call('PUT', `/api/ta-recruiters/${recruiterRecord.id}/targets`, { weeklyCvTarget: 5, monthlyCvTarget: 12 })).status, 200);
  assert.equal((await call('PUT', `/api/ta-recruiters/${recruiterRecord.id}/targets`, { weeklyCvTarget: 1.5 })).status, 400);

  const filters = new URLSearchParams({
    startDate: dateKey(0), endDate: dateKey(5), recruiter, company: application.company
  });
  assert.equal((await call('GET', `/api/ta-recruitment-tracker?${filters}`)).status, 200);
  const tracker = (await call('GET', `/api/ta-recruitment-tracker?${filters}`)).json;
  assert.equal(tracker.summary.cvShared, 1, 'repeat CV shares for one application count once in the period');
  assert.equal(tracker.summary.cvShortlisted, 1, 'repeat shortlist events for one application count once');
  assert.equal(tracker.summary.interviewsConducted, 1, 'completed interview rounds use their actual dates');
  assert.equal(tracker.summary.interviewApplications, 1, 'completed rounds count as one linked application');
  assert.equal(tracker.rows[0].cvShortlisted, 1);
  assert.equal(tracker.rows[0].interviewApplications, 1);
  assert.equal(tracker.rows[0].weeklyCvTarget, 5);
  assert.equal(tracker.rows[0].monthlyCvTarget, 12);
  assert.equal(tracker.rows[0].cvTarget, Object.values(tracker.cvTargetsByDate).reduce((total, target) => total + target, 0));
  assert.notEqual(tracker.rows[0].cvTarget, tracker.rows[0].weeklyCvTarget, 'automatic schedule targets are independent of legacy manual targets');
  const actualCompletionDay = await call('GET', `/api/ta-recruitment-tracker?${new URLSearchParams({
    startDate: dateKey(0), endDate: dateKey(5), date: dateKey(2), recruiter, company: application.company
  })}`);
  assert.equal(actualCompletionDay.json.summary.interviewsConducted, 1);
  assert.equal(actualCompletionDay.json.summary.cvShortlisted, 1);
  assert.equal(actualCompletionDay.json.summary.interviewApplications, 1);
  assert.equal(actualCompletionDay.json.summary.cvShared, 0);
  assert.equal(actualCompletionDay.json.filters.date, dateKey(2), 'the global date filter intersects the tracker week');
  assert.deepEqual(Object.keys(actualCompletionDay.json.cvTargetsByDate), [dateKey(2)]);
  assert.equal((await call('GET', '/api/ta-recruitment-tracker?startDate=2026-02-31&endDate=2026-03-01')).status, 400);
  assert.equal((await call('GET', `/api/ta-recruitment-tracker?${new URLSearchParams({
    startDate: dateKey(0), endDate: dateKey(5), year: '20'
  })}`)).status, 400, 'global date filters are validated by the tracker endpoint');

  const XLSX = require('xlsx');
  const weeklyExport = await fetch(`${base}/api/ta-export.xlsx?report=tracker&view=weekly&${filters}`, { headers: { cookie } });
  assert.equal(weeklyExport.status, 200);
  const weeklyWorkbook = XLSX.read(Buffer.from(await weeklyExport.arrayBuffer()), { type: 'buffer' });
  assert.ok(weeklyWorkbook.SheetNames.includes('Daily Breakdown'));
  const weeklyRows = XLSX.utils.sheet_to_json(weeklyWorkbook.Sheets['Weekly Tracker'], { header: 1, defval: '' });
  const weeklyCvTotal = weeklyRows.find(row => row[0] === 'CVs Shared');
  assert.deepEqual(weeklyCvTotal.slice(0, 2), ['CVs Shared', 1]);
  assert.deepEqual(weeklyRows.find(row => row[0] === 'CV Shortlisted').slice(0, 2), ['CV Shortlisted', 1]);
  assert.deepEqual(weeklyRows.find(row => row[0] === 'Interview Applications').slice(0, 2), ['Interview Applications', 1]);
  const dailyRows = XLSX.utils.sheet_to_json(weeklyWorkbook.Sheets['Daily Breakdown'], { header: 1, defval: '' });
  const overallDailyShares = dailyRows.find(row => row[0] === 'Overall totals' && row[1] === 'CV Shared (actual / target)');
  assert.equal(overallDailyShares.at(-1), `1 / ${tracker.summary.cvTarget}`);

  const monthlyExport = await fetch(`${base}/api/ta-export.xlsx?report=tracker&view=monthly&${filters}`, { headers: { cookie } });
  assert.equal(monthlyExport.status, 200);
  const monthlyWorkbook = XLSX.read(Buffer.from(await monthlyExport.arrayBuffer()), { type: 'buffer' });
  assert.ok(monthlyWorkbook.SheetNames.includes('Weekly Breakdown'));
  const monthlyRows = XLSX.utils.sheet_to_json(monthlyWorkbook.Sheets['Monthly Tracker'], { header: 1, defval: '' });
  assert.deepEqual(monthlyRows.find(row => row[0] === 'CVs Shared').slice(0, 2), weeklyCvTotal.slice(0, 2));
  const monthlyBreakdownRows = XLSX.utils.sheet_to_json(monthlyWorkbook.Sheets['Weekly Breakdown'], { header: 1, defval: '' });
  const overallMonthlyShares = monthlyBreakdownRows.find(row => row[0] === 'Overall totals' && row[1] === 'CV Shared (actual / target)');
  assert.equal(overallMonthlyShares.at(-1), `1 / ${tracker.summary.cvTarget}`);

  const adminCookie = cookie;
  assert.equal((await call('PUT', `/api/ta-recruiters/${recruiterRecord.id}/account`, {
    email: 'tracker-recruiter@example.test', password: 'tracker-recruiter-password'
  })).status, 200);
  const recruiterLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'tracker-recruiter@example.test', password: 'tracker-recruiter-password'
  });
  assert.equal(recruiterLogin.status, 200);
  cookie = recruiterLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('PUT', `/api/ta-recruiters/${recruiterRecord.id}/targets`, { weeklyCvTarget: 8 })).status, 403);
  const scopedTracker = await call('GET', `/api/ta-recruitment-tracker?${new URLSearchParams({
    startDate: dateKey(0), endDate: dateKey(5), recruiter: 'Another Recruiter'
  })}`);
  assert.equal(scopedTracker.status, 200);
  assert.deepEqual(scopedTracker.json.rows.map(row => row.recruiter), [recruiter]);
  cookie = adminCookie;

  assert.equal((await call('DELETE', `/api/candidates/${candidate.json.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/ta-cv-shares/${share1.json.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/ta-cv-shares/${share2.json.id}`)).status, 200);
});

test('Interview Tracker export uses the ordered eleven fields for existing and newly imported records', async () => {
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];
  const existing = await call('POST', '/api/candidates', {
    name: 'Existing Interview Record', role: 'Consultant', stage: 'Interview', company: 'Acme', recruiter: 'Alex Kim',
    interviewDate: '2024-10-03', interviewMode: 'Phone', interviewTime: '0.375', interviewStatus: 'Shortlisted',
    clientStatus: 'Feedback pending', contactDetails: 'existing@example.test · 9876543210', remarks: 'Existing remarks'
  });
  assert.equal(existing.status, 200);
  const imported = await call('POST', '/api/candidates/import', { rows: [{
    name: 'New Interview Record', role: 'Designer', stage: 'Interview', recruiter: 'Maya Shah', company: 'Globex',
    interview: { date: '2024-10-04', company: 'Globex', role: 'Designer', recruiter: 'Maya Shah', mode: 'Video', time: '0.5', candidateStatus: 'Interviewed', clientStatus: 'Selected', contactDetails: 'new@example.test · 9876501234', remarks: 'New remarks' }
  }] });
  assert.equal(imported.status, 200);

  const response = await fetch(`${base}/api/ta-export.xlsx?week=2026-11-23`, { headers: { cookie } });
  assert.equal(response.status, 200);
  const XLSX = require('xlsx');
  const workbook = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['Interview Tracker'], { header: 1, defval: '' });
  assert.deepEqual(rows[0], ['Candidate', 'Recruiter', 'Interview Date', 'Company', 'Profile', 'Mode', 'Time', 'Candidate Status', 'Client Status', 'Contact Details', 'Remarks']);
  assert.deepEqual(rows[1], ['Existing Interview Record', 'Alex Kim', '03/Oct/2024', 'Acme', 'Consultant', 'Phone', '09:00', 'Shortlisted', 'Feedback pending', 'existing@example.test · 9876543210', 'Existing remarks']);
  assert.deepEqual(rows[2], ['New Interview Record', 'Maya Shah', '04/Oct/2024', 'Globex', 'Designer', 'Video', '12:00', 'Interviewed', 'Selected', 'new@example.test · 9876501234', 'New remarks']);
});

test('RecruitIQ jobs, central candidate records, processing states, and exports use Talent access', async () => {
  const noAccess = await call('GET', '/api/recruit-iq', undefined, { nocookie: true });
  assert.equal(noAccess.status, 401);
  const talentLogin = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(talentLogin.status, 200);
  cookie = talentLogin.headers.get('set-cookie').split(';')[0];

  const invalid = await call('POST', '/api/recruit-iq/jobs', { title: 'Engineer', description: 'Too short' });
  assert.equal(invalid.status, 400);
  const created = await call('POST', '/api/recruit-iq/jobs', {
    title: 'RecruitIQ Test Engineer',
    description: 'We require an engineer with five years of experience building reliable software systems.',
    requirements: { skills: ['Node.js'], mandatory: ['Five years of experience'] }
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.requirements.weights.Skills, 30);
  assert.equal((await call('PUT', `/api/recruit-iq/jobs/${created.json.id}`, {
    requirements: { weights: { Skills: 29, 'Relevant experience': 20, 'Industry experience': 15, 'Role and responsibilities': 15, Education: 10, 'Tools and certifications': 10 } }
  })).status, 400);

  const taCandidate = await call('POST', '/api/candidates', { name: 'Existing Talent Candidate', role: 'Engineer', email: 'recruitiq-test@example.com' });
  assert.equal(taCandidate.status, 200);
  const candidate = await call('POST', '/api/recruit-iq/candidates', { name: 'RecruitIQ Test Candidate', email: 'recruitiq-test@example.com', phone: '9876543210' });
  assert.equal(candidate.status, 200);
  assert.equal(candidate.json.talentCandidateId, taCandidate.json.id);
  assert.equal((await call('POST', '/api/recruit-iq/candidates', { name: 'Duplicate', email: 'recruitiq-test@example.com' })).status, 409);
  const status = await call('PUT', `/api/recruit-iq/candidates/${candidate.json.id}`, {
    status: 'Interview Scheduled', recruiter: 'Test recruiter', comments: 'Review experience', followUpDate: '2026-12-01'
  });
  assert.equal(status.status, 200);
  assert.equal(status.json.status, 'Interview Scheduled');
  assert.equal((await call('PUT', `/api/recruit-iq/candidates/${candidate.json.id}`, { status: 'Auto Rejected' })).status, 400);
  const detail = await call('GET', `/api/recruit-iq/candidates/${candidate.json.id}`);
  assert.equal(detail.json.candidate.recruiter, 'Test recruiter');
  assert.match(detail.json.candidate.history.at(-1).type, /Status changed to Interview Scheduled/);

  const cv = Buffer.from('Candidate: Taylor Example\\nExperienced software engineer with eight years of hands-on Node.js development, designing reliable applications and mentoring teams.').toString('base64');
  const uploads = await call('POST', '/api/recruit-iq/uploads', { jobId: created.json.id, files: [{ name: 'candidate.txt', data: cv }] });
  assert.equal(uploads.status, 202);
  assert.equal(uploads.json[0].status, 'queued');
  assert.equal(Object.hasOwn(uploads.json[0], 'fileData'), false);
  let processing;
  for (let attempt = 0; attempt < 30; attempt++) {
    processing = await call('GET', '/api/recruit-iq/uploads');
    const item = processing.json.find(row => row.id === uploads.json[0].id);
    if (item?.status === 'processed' || item?.status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const processed = processing.json.find(row => row.id === uploads.json[0].id);
  assert.equal(processed.status, 'processed');
  assert.ok(processed.candidateId);
  assert.equal(processed.matchId, '');

  const overview = await call('GET', '/api/recruit-iq');
  assert.equal(overview.json.dashboard.totalJobs, 1);
  assert.equal(overview.json.dashboard.processedCVs, 1);
  assert.equal(overview.json.dashboard.failedProcessing, 0);
  assert.equal(Object.hasOwn(overview.json.processing[0], 'fileData'), false);
  const exportResult = await fetch(`${base}/api/recruit-iq/export.xlsx`, { headers: { cookie } });
  assert.equal(exportResult.status, 200);
  assert.match(exportResult.headers.get('content-type'), /spreadsheetml/);
  const XLSX = require('xlsx');
  const workbook = XLSX.read(Buffer.from(await exportResult.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, ['Screening report', 'Candidates', 'Shortlisted', 'Evidence']);
  assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets.Candidates)[0].Name, 'RecruitIQ Test Candidate');
  assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets.Shortlisted)[0].Status, 'Interview Scheduled');

  const crmLogin = await call('POST', '/api/auth/login', {
    product: 'crm', email: 'contact@righthead.in', password: CRM_PASSWORD
  });
  assert.equal(crmLogin.status, 200);
  cookie = crmLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/recruit-iq')).status, 401);
});

test('tracker import keeps historical interviews on one candidate, skips duplicates, and preserves explicit status dates', async () => {
  const login = await call('POST', '/api/auth/login', {
    product: 'talent', email: 'avvni.sharrma@righthead.in', password: TALENT_PASSWORD
  });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const row = {
    name: 'Historical Candidate', role: 'Backend Engineer', recruiter: 'Maya', company: 'Acme', email: 'history@example.com', stage: 'Offer',
    interview: { date: '2023-04-20', company: 'Acme', role: 'Backend Engineer', recruiter: 'Maya', mode: 'Video', time: '10:30 AM', candidateStatus: 'Offered', clientStatus: 'Selected', email: 'history@example.com', remarks: 'Original interview note', doj: '' }
  };
  const supplement = { ...row, interview: { ...row.interview, offeredDate: '2023-04-24', finalCall: 'Approved' } };
  const first = await call('POST', '/api/candidates/import', { rows: [row, supplement] });
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { rows: 2, candidatesCreated: 1, interviewsAdded: 1, duplicatesSkipped: 1, duplicateDetailsMerged: 1, invalidSkipped: 0 });
  const again = await call('POST', '/api/candidates/import', { rows: [supplement] });
  assert.equal(again.status, 200);
  assert.equal(again.json.interviewsAdded, 0);
  assert.equal(again.json.duplicatesSkipped, 1);
  const imported = (await call('GET', '/api/candidates')).json.find(candidate => candidate.email === 'history@example.com');
  assert.equal(imported.interviews.length, 1);
  assert.equal(imported.interviews[0].date, '2023-04-20');
  assert.equal(imported.interviews[0].remarks, 'Original interview note');
  assert.equal(imported.interviews[0].offeredDate, '2023-04-24');
  assert.equal(imported.doj || '', '');
  assert.equal(imported.finalCall, 'Approved');
  assert.deepEqual(imported.statusHistory.map(event => [event.stage, event.at.slice(0, 10)]), [['Offer', '2023-04-24']]);
  const bulkDelete = await call('DELETE', '/api/candidates', { ids: [imported.id, imported.id] });
  assert.equal(bulkDelete.status, 200);
  assert.equal(bulkDelete.json.deleted, 1);
  assert.equal((await call('GET', '/api/candidates')).json.some(candidate => candidate.id === imported.id), false);
  const crmLogin = await call('POST', '/api/auth/login', {
    product: 'crm', email: 'contact@righthead.in', password: CRM_PASSWORD
  });
  assert.equal(crmLogin.status, 200);
  cookie = crmLogin.headers.get('set-cookie').split(';')[0];
});

test('Excel reader is served locally (CSP blocks CDNs)', async () => {
  const r = await call('GET', '/vendor/xlsx.full.min.js');
  assert.equal(r.status, 200);
  assert.ok(r.text.length > 100000);
  const logo = await call('GET', '/Right%20head%20Logo.png');
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type'), /image\/png/);
});

test('client create / validate / update', async () => {
  assert.equal((await call('POST', '/api/clients', { name: '' })).status, 400);
  const c = await call('POST', '/api/clients', { name: 'Amit', email: 'amit@abc.com', alternateEmails: ['accounts@abc.com', 'amit@abc.com'], phone: '9876543210' });
  assert.equal(c.status, 200);
  assert.equal(c.json.stage, 'new');
  assert.equal(c.json.communicationStatus, 'not_contacted');
  assert.deepEqual(c.json.alternateEmails, ['accounts@abc.com']);
  assert.equal((await call('PUT', `/api/clients/${c.json.id}`, { alternateEmails: ['bad-address'] })).status, 400);
  const up = await call('PUT', '/api/clients/' + c.json.id, { callStatus: 'connected' });
  assert.equal(up.json.stage, 'contacted');
  assert.deepEqual(up.json.alternateEmails, ['accounts@abc.com']);
  const stageUpdate = await call('PUT', `/api/clients/${c.json.id}`, { stage: 'replied' });
  assert.equal(stageUpdate.status, 200);
  assert.equal(stageUpdate.json.stage, 'replied');
  const persistedStage = (await call('GET', '/api/clients')).json.find(client => client.id === c.json.id);
  assert.equal(persistedStage.stage, 'replied');
  const history = await call('GET', `/api/history?type=records&q=${encodeURIComponent(c.json.name)}`);
  assert.equal(history.status, 200);
  const added = history.json.activities.find(activity => activity.type === 'created');
  const updated = history.json.activities.find(activity => activity.type === 'record' && activity.details.changes.some(change => change.field === 'callStatus'));
  assert.ok(added.details.changes.some(change => change.field === 'name' && change.after === c.json.name));
  assert.ok(updated.details.changes.some(change => change.field === 'callStatus' && change.before === 'not_called' && change.after === 'connected'));
  assert.ok(updated.details.changes.some(change => change.field === 'stage' && change.before === 'new' && change.after === 'contacted'));
});

test('client date added can be set and edited without changing its system creation timestamp', async () => {
  const created = await call('POST', '/api/clients', {
    name: 'Editable date added client',
    dateAdded: '2026-12-01'
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.dateAdded, '2026-12-01');
  const createdAt = created.json.createdAt;

  const updated = await call('PUT', `/api/clients/${created.json.id}`, {
    dateAdded: '2026-12-05',
    expectedUpdatedAt: created.json.updatedAt
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.dateAdded, '2026-12-05');
  assert.equal(updated.json.createdAt, createdAt);
  assert.equal((await call('PUT', `/api/clients/${created.json.id}`, { dateAdded: '2026-02-30' })).status, 400);
});

test('client updates persist across records and reject stale edits without overwriting newer values', async () => {
  const first = await call('POST', '/api/clients', { name: 'Versioned client A', company: 'Original A' });
  const second = await call('POST', '/api/clients', { name: 'Versioned client B', company: 'Original B' });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  const updatedFirst = await call('PUT', `/api/clients/${first.json.id}`, {
    company: 'Saved A', expectedUpdatedAt: first.json.updatedAt
  });
  const updatedSecond = await call('PUT', `/api/clients/${second.json.id}`, {
    company: 'Saved B', expectedUpdatedAt: second.json.updatedAt
  });
  assert.equal(updatedFirst.status, 200);
  assert.equal(updatedSecond.status, 200);

  const stale = await call('PUT', `/api/clients/${first.json.id}`, {
    company: 'Stale overwrite', expectedUpdatedAt: first.json.updatedAt
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.conflict, true);
  assert.equal(stale.json.latest.company, 'Saved A');

  const concurrentBase = updatedFirst.json.updatedAt;
  const concurrent = await Promise.all([
    call('PUT', `/api/clients/${first.json.id}`, { company: 'Concurrent A', expectedUpdatedAt: concurrentBase }),
    call('PUT', `/api/clients/${first.json.id}`, { company: 'Concurrent B', expectedUpdatedAt: concurrentBase })
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
  const persisted = await call('GET', '/api/clients');
  assert.equal(persisted.status, 200);
  assert.equal(persisted.json.find(client => client.id === first.json.id).company,
    concurrent.find(result => result.status === 200).json.company);
  assert.equal(persisted.json.find(client => client.id === second.json.id).company, 'Saved B');
});

test('bulk client updates save selected clients in one request and report stale records', async () => {
  const first = await call('POST', '/api/clients', { name: 'Bulk stage client A' });
  const second = await call('POST', '/api/clients', { name: 'Bulk stage client B' });
  await call('PUT', `/api/clients/${second.json.id}`, { company: 'Changed elsewhere' });

  const result = await call('POST', '/api/clients/bulk-update', {
    ids: [first.json.id, second.json.id],
    patch: { stage: 'replied' },
    versions: {
      [first.json.id]: first.json.updatedAt,
      [second.json.id]: second.json.updatedAt
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.json.updated, 1);
  assert.equal(result.json.clients[0].stage, 'replied');
  assert.equal(result.json.clients[0].communicationStatus, 'replied');
  assert.equal(result.json.failures.length, 1);
  assert.equal(result.json.failures[0].id, second.json.id);
  assert.equal(result.json.failures[0].conflict, true);

  const persisted = await call('GET', '/api/clients');
  assert.equal(persisted.json.find(client => client.id === first.json.id).stage, 'replied');
  assert.equal(persisted.json.find(client => client.id === second.json.id).stage, 'new');
});

test('notifications include due follow-ups, open tasks, and recent client replies', async () => {
  const pastDue = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const client = await call('POST', '/api/clients', {
    name: 'Notification test',
    followUp: pastDue
  });
  assert.equal(client.status, 200);

  const task = await call('POST', '/api/tasks', {
    title: 'Review notification test',
    clientId: client.json.id,
    dueAt: pastDue
  });
  assert.equal(task.status, 200);
  const completedTask = await call('POST', '/api/tasks', {
    title: 'Completed notification test',
    clientId: client.json.id,
    dueAt: pastDue
  });
  await call('PUT', `/api/tasks/${completedTask.json.id}`, { done: true });
  await call('POST', `/api/clients/${client.json.id}/activity`, { type: 'reply', note: 'Recent reply notification' });

  const response = await call('GET', '/api/notifications');
  assert.equal(response.status, 200);
  assert.ok(response.json.some(item => item.type === 'followup' && item.clientId === client.json.id && item.title === 'Follow-up overdue'));
  assert.ok(response.json.some(item => item.type === 'task' && item.taskId === task.json.id && item.title === 'Task overdue'));
  assert.ok(response.json.some(item => item.type === 'reply' && item.clientId === client.json.id && item.detail.includes('Recent reply notification')));
  assert.ok(!response.json.some(item => item.taskId === completedTask.json.id));
  await call('DELETE', `/api/clients/${client.json.id}`);
});

test('email and credentials sharing flags are separate from phone call outcomes', async () => {
  const created = await call('POST', '/api/clients', {
    name: 'Sharing status test',
    emailShared: true,
    credentialsShared: false,
    callStatus: 'connected'
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.emailShared, true);
  assert.equal(created.json.credentialsShared, false);
  assert.equal(created.json.callStatus, 'connected');
  const firstDashboard = await call('GET', '/api/dashboard');
  assert.ok(firstDashboard.json.emailSharedClients.some(client => client.id === created.json.id));

  const updated = await call('PUT', `/api/clients/${created.json.id}`, {
    emailShared: false,
    credentialsShared: true
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.emailShared, false);
  assert.equal(updated.json.credentialsShared, true);
  assert.equal(updated.json.callStatus, 'connected');
  const dashboard = await call('GET', '/api/dashboard');
  const clients = (await call('GET', '/api/clients')).json;
  assert.equal(dashboard.json.emailShared, clients.filter(client => client.emailShared).length);
  assert.equal(dashboard.json.credentialsShared, clients.filter(client => client.credentialsShared).length);
  assert.ok(!dashboard.json.emailSharedClients.some(client => client.id === created.json.id));
  assert.ok(dashboard.json.credentialsSharedClients.some(client => client.id === created.json.id));

  const notReceived = await call('PUT', `/api/clients/${created.json.id}`, {
    communicationStatus: 'not_contacted'
  });
  assert.equal(notReceived.status, 200);
  assert.equal(notReceived.json.communicationStatus, 'not_contacted');
  assert.equal(notReceived.json.emailShared, false);
  const notReceivedList = (await call('GET', '/api/clients')).json;
  assert.ok(!notReceivedList.find(client => client.id === created.json.id).emailShared);

  const markedShared = await call('PUT', `/api/clients/${created.json.id}`, {
    emailShared: true
  });
  assert.equal(markedShared.status, 200);
  assert.equal(markedShared.json.emailShared, true);
  assert.equal(markedShared.json.communicationStatus, 'contacted');

  const invalid = await call('PUT', `/api/clients/${created.json.id}`, { credentialsShared: 'yes' });
  assert.equal(invalid.status, 400);
  assert.equal((await call('PUT', `/api/clients/${created.json.id}`, { callStatus: 'email_shared' })).status, 400);
});

test('today dashboard counts sent emails and communication status changes', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const created = await call('POST', '/api/clients', {
    name: 'Today Activity Test',
    email: 'today.activity@example.com',
    dateAdded: '2020-01-01'
  });
  assert.equal(created.status, 200);

  const sent = await call('POST', '/api/mail/send-one', {
    clientId: created.json.id,
    subject: 'Today dashboard test',
    body: 'This email should be counted for today.',
    replyToLast: false
  });
  assert.equal(sent.status, 200);
  const sentClient = (await call('GET', '/api/clients')).json.find(client => client.id === created.json.id);
  assert.equal(sentClient.stage, 'contacted');
  assert.equal(sentClient.communicationStatus, 'contacted');
  if (!sent.json.simulated) assert.equal(sentClient.emailShared, true);

  const firstDashboardCount = (await call('GET', `/api/dashboard?from=${today}&to=${today}`)).json.emailSent;
  const repeatedSend = await call('POST', '/api/mail/send-one', {
    clientId: created.json.id,
    subject: 'Repeated email',
    body: 'This follow-up must not increase the client email count.',
    replyToLast: false
  });
  assert.equal(repeatedSend.status, 200);
  const repeatedDashboard = await call('GET', `/api/dashboard?from=${today}&to=${today}`);
  assert.equal(repeatedDashboard.json.emailSent, firstDashboardCount);

  const marked = await call('PUT', `/api/clients/${created.json.id}`, {
    communicationStatus: 'not_interested'
  });
  assert.equal(marked.status, 200);
  assert.equal(marked.json.communicationStatus, 'not_interested');

  const dashboard = await call('GET', `/api/dashboard?from=${today}&to=${today}`);
  assert.equal(dashboard.status, 200);
  assert.ok(dashboard.json.emailSent >= 1);
  assert.ok(dashboard.json.communicationSummary.notInterested >= 1);
});

test('dashboard and report stage and call counts cover all client records', async () => {
  const invalidClient = await call('POST', '/api/clients', { name: 'Invalid Number Lead', callStatus: 'invalid' });
  assert.equal(invalidClient.status, 200);
  assert.equal(invalidClient.json.callStatus, 'invalid');
  const unreachableClient = await call('POST', '/api/clients', { name: 'Unreachable Lead', callStatus: 'not_reachable' });
  assert.equal(unreachableClient.status, 200);
  assert.equal(unreachableClient.json.callStatus, 'not_reachable');

  const dashboard = await call('GET', '/api/dashboard');
  assert.equal(dashboard.status, 200);
  assert.equal(Object.values(dashboard.json.stages).reduce((sum, count) => sum + count, 0), dashboard.json.total);
  assert.equal(Object.values(dashboard.json.calls).reduce((sum, count) => sum + count, 0), dashboard.json.total);
  assert.equal(Object.values(dashboard.json.communication).reduce((sum, count) => sum + count, 0), dashboard.json.total);
  assert.ok(dashboard.json.emailSent <= dashboard.json.total);
  assert.equal(typeof dashboard.json.communicationSummary?.interested, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.notInterested, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.connectLater, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.totalCommunication, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.outcomes?.busy, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.outcomes?.cut_the_call, 'number');
  assert.equal(typeof dashboard.json.communicationSummary?.outcomes?.not_reachable, 'number');
  assert.ok(dashboard.json.calls.invalid >= 1);
  assert.ok(dashboard.json.calls.not_reachable >= 1);
  const clients = (await call('GET', '/api/clients')).json;
  assert.equal(dashboard.json.emailShared, clients.filter(client => client.emailShared).length);
  assert.equal(dashboard.json.credentialsShared, clients.filter(client => client.credentialsShared).length);

  const report = await call('GET', '/api/reports?days=30');
  assert.equal(report.status, 200);
  assert.equal(Object.values(report.json.clients.stages).reduce((sum, count) => sum + count, 0), report.json.clients.total);
  assert.equal(Object.values(report.json.clients.calls).reduce((sum, count) => sum + count, 0), report.json.clients.total);
  assert.equal(Object.values(report.json.clients.communication).reduce((sum, count) => sum + count, 0), report.json.clients.total);
  assert.ok(report.json.clients.calls.invalid >= 1);
  assert.ok(report.json.clients.calls.not_reachable >= 1);
});

test('import is forgiving, skips duplicates and says why', async () => {
  const rows = [
    { company: 'ABC Traders', phone: '98 111 22233', email: 'a@abc.com / sales@abc.com', notes: 'Location: Pune' },
    { company: 'Junk Contact Ltd', email: 'NA', phone: 'call office' },
    { name: 'Dup of Amit', phone: '+91 98765 43210' },
    { name: 'Bad date', email: 'ok@x.in', followUp: 'someday', stage: 'weird' },
    {}, 'junk'
  ];
  const r = await call('POST', '/api/clients/import', rows);
  assert.equal(r.json.added, 3);
  assert.equal(r.json.skipped, 3);
  assert.ok(r.json.reasons['same email or phone already exists'] === 1);
  const all = (await call('GET', '/api/clients')).json;
  const abc = all.find(c => c.name === 'ABC Traders');
  assert.equal(abc.email, 'a@abc.com');
  assert.deepEqual(abc.alternateEmails, ['sales@abc.com']);
  assert.match(abc.notes, /Email as written: a@abc.com \/ sales@abc.com/);
  assert.equal(all.find(c => c.name === 'Bad date').stage, 'new');
  const junk = all.find(c => c.name === 'Junk Contact Ltd');
  assert.equal(junk.phone, '');
  assert.match(junk.notes, /Phone as written: call office/);
  assert.equal((await call('POST', '/api/clients/import', { not: 'array' })).status, 400);
});

test('import supports Google Sheet columns: location, link, and custom fields', async () => {
  const rows = [
    {
      name: 'Priya Sharma',
      company: 'NextGen Retail',
      phone: '9876599999',
      email: 'priya@nextgen.com',
      location: 'Bangalore',
      source: 'https://linkedin.com/in/priyasharma',
      details: 'Interested in the Pune sales opening',
      totalTurns: 4,
      notes: 'S No: 101 | Date Added: 18/10/2026 | Location: Bangalore | Credentials Shared: Y',
      dateAdded: '2026-10-18T00:00:00.000Z'
    }
  ];
  const r = await call('POST', '/api/clients/import', rows);
  assert.equal(r.status, 200);
  assert.equal(r.json.added, 1);
  const all = (await call('GET', '/api/clients')).json;
  const found = all.find(c => c.name === 'Priya Sharma');
  assert.ok(found);
  assert.equal(found.location, 'Bangalore');
  assert.equal(found.source, 'https://linkedin.com/in/priyasharma');
  assert.equal(found.details, 'Interested in the Pune sales opening');
  assert.equal(found.totalTurns, 4);
  assert.match(found.notes, /Credentials Shared: Y/);
  assert.equal(found.createdAt, '2026-10-18T00:00:00.000Z');
});

test('import updates website for an existing client matched by email or phone', async () => {
  const existing = (await call('GET', '/api/clients')).json.find(c => c.name === 'Priya Sharma');
  assert.ok(existing);
  const r = await call('POST', '/api/clients/import', [{
    name: 'Priya Sharma',
    email: 'priya@nextgen.com',
    website: 'https://nextgenretail.com'
  }]);
  assert.equal(r.status, 200);
  assert.equal(r.json.updated, 1);
  const updated = (await call('GET', '/api/clients')).json.find(c => c.id === existing.id);
  assert.equal(updated.website, 'https://nextgenretail.com');
});

test('tasks, deals, templates, reports, exports', async () => {
  const amit = (await call('GET', '/api/clients')).json.find(c => c.name === 'Amit');
  const t = await call('POST', '/api/tasks', { title: 'Send quote', clientId: amit.id, dueAt: '2026-10-20T10:00:00Z', priority: 'high' });
  assert.equal(t.status, 200);
  assert.equal((await call('PUT', '/api/tasks/' + t.json.id, { done: true })).json.done, true);
  const d = await call('POST', '/api/deals', { title: 'GST pkg', clientId: amit.id, value: 50000, stage: 'proposal' });
  assert.equal((await call('PUT', '/api/deals/' + d.json.id, { stage: 'won' })).json.stage, 'won');
  assert.equal((await call('POST', '/api/deals', { title: 'x', value: -1 })).status, 400);
  assert.equal((await call('POST', '/api/templates', { name: 'Intro', subject: 'Hi {{name}}', body: 'Hello' })).status, 200);
  const rep = (await call('GET', '/api/reports?days=30')).json;
  assert.equal(rep.deals.wonValue, 50000);
  const csv = await call('GET', '/api/export/clients.csv');
  assert.match(csv.text, /^\ufeff?name,company,phone/);
  assert.match(csv.text, /,location,website,stage,/);
  assert.match(csv.text, /callStatus,emailShared,credentialsShared/);
  assert.equal((await call('GET', '/api/export/hack')).status, 404);
  const del = await call('DELETE', '/api/clients/' + amit.id);
  assert.equal(del.status, 200);
  const history = await call('GET', `/api/history?type=records&q=${encodeURIComponent(amit.name)}`);
  assert.ok(history.json.activities.some(activity => activity.type === 'deleted' && activity.clientName === amit.name), 'deleted client history remains accessible');
  assert.equal((await call('GET', '/api/tasks')).json.length, 0, 'tasks of a deleted client are removed');
  assert.equal((await call('GET', '/api/deals')).json[0].clientId, '', 'deals are kept but unlinked');
});

test('mass mail runs in simulation mode and never mails the Red Zone', async () => {
  const ok = await call('POST', '/api/clients', { name: 'Reds', email: 'red@x.com', stage: 'rejected' });
  assert.equal(ok.status, 200);
  const r = await call('POST', '/api/mail/send', { audience: 'all', subject: 'Hi {{name}}', body: 'Hello' });
  assert.equal(r.status, 200);
  assert.equal(r.json.simulated, true);
  assert.equal(r.json.status, 'complete');
  assert.ok(r.json.sent >= 1);
  const acts = (await call('GET', '/api/clients/' + ok.json.id + '/activities')).json;
  assert.ok(!acts.some(a => a.type === 'mail'));
});

test('mass mail can explicitly target eligible Red Zone clients', async () => {
  const previousAudience = await call('GET', '/api/mail/audience/rejected');
  const eligible = await call('POST', '/api/clients', {
    name: 'Red Zone eligible',
    email: 'red-zone-eligible@test.example',
    stage: 'rejected'
  });
  const optedOut = await call('POST', '/api/clients', {
    name: 'Red Zone opted out',
    email: 'red-zone-opted-out@test.example',
    stage: 'rejected'
  });
  await call('POST', `/api/clients/${optedOut.json.id}/activity`, {
    type: 'reply',
    note: 'Please unsubscribe me and do not contact me again.'
  });

  const audience = await call('GET', '/api/mail/audience/rejected');
  assert.equal(audience.status, 200);
  assert.equal(audience.json.count, previousAudience.json.count + 1);
  const campaign = await call('POST', '/api/mail/send', {
    audience: 'rejected',
    subject: 'Red Zone update',
    body: 'Hello {{name}}'
  });
  assert.equal(campaign.status, 200);
  assert.equal(campaign.json.audience, 'rejected');
  assert.equal(campaign.json.total, audience.json.count);
  assert.equal(campaign.json.sent, audience.json.count);
  const activities = (await call('GET', `/api/clients/${eligible.json.id}/activities`)).json;
  assert.ok(activities.some(activity => activity.type === 'mail'));
  const savedEligible = (await call('GET', '/api/clients')).json.find(client => client.id === eligible.json.id);
  assert.equal(savedEligible.followUp, '');
  const optedOutActivities = (await call('GET', `/api/clients/${optedOut.json.id}/activities`)).json;
  assert.ok(!optedOutActivities.some(activity => activity.type === 'mail'));
});

test('mass mail can target clients with follow-up reminders due today or overdue', async () => {
  const due = await call('POST', '/api/clients', {
    name: 'Due reminder',
    email: 'due-reminder@test.example',
    followUp: new Date().toISOString()
  });
  const overdue = await call('POST', '/api/clients', {
    name: 'Overdue reminder',
    email: 'overdue-reminder@test.example',
    followUp: new Date(Date.now() - 86400000).toISOString()
  });
  const upcoming = await call('POST', '/api/clients', {
    name: 'Upcoming reminder',
    email: 'upcoming-reminder@test.example',
    followUp: new Date(Date.now() + 86400000).toISOString()
  });
  const onboarded = await call('POST', '/api/clients', {
    name: 'Onboarded reminder',
    email: 'onboarded-reminder@test.example',
    stage: 'onboarded',
    followUp: new Date(Date.now() - 86400000).toISOString()
  });
  const optedOut = await call('POST', '/api/clients', {
    name: 'Opted-out reminder',
    email: 'opted-out-reminder@test.example',
    followUp: new Date(Date.now() - 86400000).toISOString()
  });
  await call('POST', `/api/clients/${optedOut.json.id}/activity`, { type: 'reply', note: 'Please do not contact me again.' });

  const audience = await call('GET', '/api/mail/audience/due_followups');
  assert.equal(audience.status, 200);
  assert.equal(audience.json.count, 2);

  const campaign = await call('POST', '/api/mail/send', {
    audience: 'due_followups',
    subject: 'Following up, {{name}}',
    body: 'Hello {{name}}'
  });
  assert.equal(campaign.status, 200);
  assert.equal(campaign.json.audience, 'due_followups');
  assert.equal(campaign.json.total, 2);
  assert.equal(campaign.json.sent, 2);

  const clients = (await call('GET', '/api/clients')).json;
  assert.ok(clients.find(client => client.id === due.json.id).followUp);
  assert.ok(clients.find(client => client.id === overdue.json.id).followUp);
  assert.equal(clients.find(client => client.id === upcoming.json.id).followUp, upcoming.json.followUp);
  assert.equal(clients.find(client => client.id === onboarded.json.id).followUp, onboarded.json.followUp);
  assert.equal(clients.find(client => client.id === optedOut.json.id).followUp, optedOut.json.followUp);
});

test('due follow-up mass mail sends a separate message for each client stage', async () => {
  const stageClients = [];
  for (const stage of ['new', 'contacted', 'replied']) {
    const created = await call('POST', '/api/clients', {
      name: `${stage} stage reminder`,
      email: `${stage}-stage-reminder@test.example`,
      stage,
      followUp: new Date(Date.now() - 60000).toISOString()
    });
    assert.equal(created.status, 200);
    stageClients.push(created.json);
  }

  const stageMessages = {
    new: { subject: 'Introduction reminder for {{name}}', body: 'New lead message for {{name}}' },
    contacted: { subject: 'Checking in with {{name}}', body: 'Contacted message for {{name}}' },
    replied: { subject: 'Reply follow-up for {{name}}', body: 'Replied message for {{name}}' }
  };
  const missingStageMessage = await call('POST', '/api/mail/send', {
    audience: 'due_followups',
    stageMessages: { new: { subject: 'Only new', body: 'Only for new clients' } }
  });
  assert.equal(missingStageMessage.status, 400);
  assert.match(missingStageMessage.json.error, /each stage with due clients/);

  const campaign = await call('POST', '/api/mail/send', {
    audience: 'due_followups',
    stageMessages
  });
  assert.equal(campaign.status, 200);
  assert.equal(campaign.json.total, 3);
  assert.equal(campaign.json.sent, 3);
  assert.equal(campaign.json.stageSubjects.new, 'Introduction reminder for {{name}}');
  assert.equal(campaign.json.stageSubjects.contacted, 'Checking in with {{name}}');
  assert.equal(campaign.json.stageSubjects.replied, 'Reply follow-up for {{name}}');

  for (const client of stageClients) {
    const activities = (await call('GET', `/api/clients/${client.id}/activities`)).json;
    const email = activities.find(activity => activity.type === 'mail');
    assert.ok(email, `expected a reminder for the ${client.stage} client`);
    assert.equal(email.emailSubject, stageMessages[client.stage].subject.replace('{{name}}', client.name));
  }
});

test('due follow-up mass mail supports different messages for each next reminder number', async () => {
  const leads = [];
  for (const stage of ['new', 'contacted']) {
    const created = await call('POST', '/api/clients', {
      name: `${stage} numbered reminder`,
      email: `${stage}-numbered-reminder@test.example`,
      stage
    });
    assert.equal(created.status, 200);
    leads.push(created.json);
  }
  const recipients = leads.map(client => ({ clientId: client.id, email: client.email }));
  const initial = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients,
    subject: 'Initial email',
    body: 'Initial message',
    replyToLast: false
  });
  assert.equal(initial.json.sent, 2);

  const secondReminder = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients: [recipients[1]],
    subject: 'Follow-up',
    body: 'First reminder',
    replyToLast: true
  });
  assert.equal(secondReminder.json.sent, 1);
  for (const client of leads) {
    await call('PUT', `/api/clients/${client.id}`, { followUp: new Date(Date.now() - 60000).toISOString() });
  }

  const preview = await call('POST', '/api/mail/follow-up-preview', { audience: 'due_followups' });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[0].id).nextFollowUpNumber, 1);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[1].id).nextFollowUpNumber, 2);

  const campaign = await call('POST', '/api/mail/send', {
    audience: 'due_followups',
    replyToLast: true,
    followUpMessages: {
      1: { body: 'Reminder one for {{name}}' },
      2: { body: 'Reminder two for {{name}}' }
    }
  });
  assert.equal(campaign.status, 200);
  assert.equal(campaign.json.total, 2);
  assert.equal(campaign.json.sent, 2);
  assert.deepEqual(campaign.json.followUpNumbers, [1, 2]);

  for (const [index, followUpNumber] of [[0, 1], [1, 2]]) {
    const activities = (await call('GET', `/api/clients/${leads[index].id}/activities`)).json
      .filter(activity => activity.type === 'mail');
    assert.equal(activities[0].followUpNumber, followUpNumber);
    assert.match(activities[0].note, new RegExp(`Follow-up #${followUpNumber}:`));
  }
});

test('mass mail can target selected clients across stages but excludes Red Zone and opt-outs', async () => {
  const contacted = await call('POST', '/api/clients', {
    name: 'Selected Contacted',
    email: 'selected-contacted@test.example',
    alternateEmails: ['selected-alternate@test.example']
  });
  assert.equal((await call('PUT', `/api/clients/${contacted.json.id}`, { callStatus: 'connected' })).json.stage, 'contacted');
  const rejected = await call('POST', '/api/clients', { name: 'Selected Red Zone', email: 'selected-red@test.example', stage: 'rejected' });
  const optedOut = await call('POST', '/api/clients', { name: 'Selected Opt Out', email: 'selected-optout@test.example' });
  await call('POST', `/api/clients/${optedOut.json.id}/activity`, { type: 'reply', note: 'Please unsubscribe me and do not contact me again.' });

  const r = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients: [
      { clientId: contacted.json.id, email: 'selected-alternate@test.example' },
      { clientId: rejected.json.id, email: 'selected-red@test.example' },
      { clientId: optedOut.json.id, email: 'selected-optout@test.example' }
    ],
    subject: 'Following up, {{name}}',
    body: 'Hello {{name}}'
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.audience, 'selected');
  assert.equal(r.json.total, 1);
  assert.equal(r.json.sent, 1);
  const massMailClient = (await call('GET', '/api/clients')).json.find(c => c.id === contacted.json.id);
  const massMailFollowUpHours = (new Date(massMailClient.followUp).getTime() - Date.now()) / 3600000;
  assert.ok(Math.abs(massMailFollowUpHours - 48) < 0.02, 'mass mail follow-up is scheduled 48 hours after sending');
  const firstMailThread = await call('GET', `/api/mail/thread?clientId=${contacted.json.id}&email=selected-alternate%40test.example`);
  assert.equal(firstMailThread.status, 200);
  assert.equal(firstMailThread.json.hasHistory, true);
  assert.equal(firstMailThread.json.nextFollowUpNumber, 1, 'first reminder is automatically numbered 1');
  assert.equal(firstMailThread.json.threadSubject, 'Following up, Selected Contacted');
  const primaryMailThread = await call('GET', `/api/mail/thread?clientId=${contacted.json.id}&email=selected-contacted%40test.example`);
  assert.equal(primaryMailThread.json.hasHistory, false, 'follow-up history is isolated per email address');
  assert.equal((await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients: [{ clientId: contacted.json.id, email: 'not-saved@test.example' }],
    subject: 'Follow-up',
    body: 'Hello'
  })).status, 400);
  const singleAlternate = await call('POST', '/api/mail/send-one', {
    clientId: contacted.json.id,
    email: 'selected-alternate@test.example',
    subject: 'One-to-one follow-up',
    body: 'Hello {{email}}'
  });
  assert.equal(singleAlternate.status, 200);
  assert.equal(singleAlternate.json.email, 'selected-alternate@test.example');
  assert.equal(singleAlternate.json.isFollowUp, true);
  assert.equal(singleAlternate.json.followUpNumber, 1);
  let mailActivities = (await call('GET', `/api/clients/${contacted.json.id}/activities`)).json.filter(a => a.type === 'mail');
  assert.match(mailActivities[0].emailSubject, /^Re: Following up, Selected Contacted$/);
  assert.equal(mailActivities[0].isFollowUp, true);
  assert.equal(mailActivities[0].followUpNumber, 1);
  const secondFollowUp = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients: [{ clientId: contacted.json.id, email: 'selected-alternate@test.example' }],
    subject: 'Another subject (thread subject stays unchanged)',
    body: 'Second reminder',
    replyToLast: true
  });
  assert.equal(secondFollowUp.status, 200);
  assert.equal(secondFollowUp.json.sent, 1);
  mailActivities = (await call('GET', `/api/clients/${contacted.json.id}/activities`)).json.filter(a => a.type === 'mail');
  assert.match(mailActivities[0].emailSubject, /^Re: Following up, Selected Contacted$/);
  assert.equal(mailActivities[0].followUpNumber, 2);
  assert.equal(mailActivities[0].isFollowUp, true);

  const freshThread = await call('POST', '/api/mail/send-one', {
    clientId: contacted.json.id,
    email: 'selected-alternate@test.example',
    subject: 'A new topic',
    body: 'A new conversation',
    replyToLast: false
  });
  assert.equal(freshThread.status, 200);
  assert.equal(freshThread.json.isFollowUp, false, 'a new conversation starts a fresh reminder count');
  const newThread = await call('GET', `/api/mail/thread?clientId=${contacted.json.id}&email=selected-alternate%40test.example`);
  assert.equal(newThread.json.nextFollowUpNumber, 1);
  assert.equal(newThread.json.threadSubject, 'A new topic');
  const singleMailClient = (await call('GET', '/api/clients')).json.find(c => c.id === contacted.json.id);
  const singleMailFollowUpHours = (new Date(singleMailClient.followUp).getTime() - Date.now()) / 3600000;
  assert.ok(Math.abs(singleMailFollowUpHours - 48) < 0.02, 'single email follow-up is scheduled 48 hours after sending');
  assert.equal((await call('POST', '/api/mail/send-one', {
    clientId: contacted.json.id,
    email: 'not-saved@test.example',
    subject: 'Follow-up',
    body: 'Hello'
  })).status, 400);

  const contactedActivities = (await call('GET', `/api/clients/${contacted.json.id}/activities`)).json;
  const rejectedActivities = (await call('GET', `/api/clients/${rejected.json.id}/activities`)).json;
  const optedOutActivities = (await call('GET', `/api/clients/${optedOut.json.id}/activities`)).json;
  assert.ok(contactedActivities.some(a => a.type === 'mail'));
  assert.ok(!rejectedActivities.some(a => a.type === 'mail'));
  assert.ok(!optedOutActivities.some(a => a.type === 'mail'));

  const steps = [0, 2, 4, 6, 8].map(day => ({ day, subject: `Follow-up ${day}`, body: `Hello {{name}}` }));
  const sequence = await call('POST', '/api/sequences', {
    audience: 'selected',
    recipients: [{ clientId: contacted.json.id, email: 'selected-alternate@test.example' }],
    steps
  });
  assert.equal(sequence.status, 200);
  assert.equal(sequence.json.total, 1);
  assert.deepEqual(sequence.json.finalOutcome, { action: 'move_to_red_zone_if_no_reply', waitDays: 2 });
  assert.equal(sequence.json.recipients[0].clientId, contacted.json.id);
  assert.equal(sequence.json.recipients[0].email, 'selected-alternate@test.example');

  const noneEligible = await call('POST', '/api/mail/send', {
    audience: 'selected',
    clientIds: [rejected.json.id, optedOut.json.id],
    subject: 'Follow-up',
    body: 'Hello'
  });
  assert.equal(noneEligible.status, 400);
});

test('selected mass mail routes different reminders by each recipient thread number', async () => {
  const leads = await Promise.all(['One', 'Two', 'Three', 'Four', 'Replied'].map((name, index) =>
    call('POST', '/api/clients', {
      name: `Reminder ${name}`,
      email: `reminder-${name.toLowerCase()}@test.example`,
      ...(index === 2 ? { stage: 'contacted' } : {})
    })
  ));
  const recipients = leads.map(({ json }) => ({ clientId: json.id, email: json.email }));
  const initial = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients,
    subject: 'Initial outreach',
    body: 'Initial message',
    replyToLast: false
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.json.sent, 5);

  const sendPreviousReminders = async (leadIndexes, count) => {
    for (let reminder = 0; reminder < count; reminder++) {
      const sent = await call('POST', '/api/mail/send', {
        audience: 'selected',
        recipients: leadIndexes.map(index => recipients[index]),
        subject: 'Follow-up',
        body: `Already sent reminder ${reminder + 1}`,
        replyToLast: true
      });
      assert.equal(sent.status, 200);
      assert.equal(sent.json.sent, leadIndexes.length);
    }
  };
  await sendPreviousReminders([1], 1);
  await sendPreviousReminders([2], 2);
  await sendPreviousReminders([3], 3);
  const earlyPreview = await call('POST', '/api/mail/follow-up-preview', { recipients });
  assert.equal(earlyPreview.json.recipients.find(item => item.clientId === leads[1].json.id).reason, 'follow-up is not due yet');
  for (const { json: lead } of leads) {
    await call('PUT', `/api/clients/${lead.id}`, { followUp: new Date(Date.now() - 60000).toISOString() });
  }
  await call('POST', `/api/clients/${leads[4].json.id}/activity`, { type: 'reply', note: 'Thanks, we are interested.' });

  const preview = await call('POST', '/api/mail/follow-up-preview', { recipients });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[1].json.id).nextFollowUpNumber, 2);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[2].json.id).nextFollowUpNumber, 3);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[3].json.id).nextFollowUpNumber, 4);
  assert.equal(preview.json.recipients.find(item => item.clientId === leads[4].json.id).reason, 'client replied');

  const campaign = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients,
    replyToLast: true,
    followUpMessages: {
      2: { body: 'Second follow-up message for {{name}}' },
      3: { body: 'Third follow-up message for {{name}}' },
      4: { body: 'Fourth follow-up message for {{name}}' }
    }
  });
  assert.equal(campaign.status, 200);
  assert.equal(campaign.json.total, 5);
  assert.equal(campaign.json.sent, 3);
  assert.equal(campaign.json.skipped, 2, 'unconfigured reminder and replied client are skipped');
  assert.deepEqual(campaign.json.followUpNumbers, [2, 3, 4]);

  for (const [index, followUpNumber] of [[1, 2], [2, 3], [3, 4]]) {
    const activities = (await call('GET', `/api/clients/${leads[index].json.id}/activities`)).json
      .filter(activity => activity.type === 'mail');
    assert.equal(activities[0].followUpNumber, followUpNumber);
    assert.match(activities[0].note, new RegExp(`Follow-up #${followUpNumber}:`));
  }
  const skippedActivities = (await call('GET', `/api/clients/${leads[0].json.id}/activities`)).json
    .filter(activity => activity.type === 'mail');
  assert.equal(skippedActivities.length, 1);
  const repliedActivities = (await call('GET', `/api/clients/${leads[4].json.id}/activities`)).json
    .filter(activity => activity.type === 'mail');
  assert.equal(repliedActivities.length, 1, 'no follow-up is sent after a reply');
  const repeatedCampaign = await call('POST', '/api/mail/send', {
    audience: 'selected',
    recipients,
    replyToLast: true,
    followUpMessages: {
      2: { body: 'Second follow-up message for {{name}}' },
      3: { body: 'Third follow-up message for {{name}}' },
      4: { body: 'Fourth follow-up message for {{name}}' }
    }
  });
  assert.equal(repeatedCampaign.status, 400, 'recently sent reminders are not eligible to be sent again');
});

test('AI endpoints explain what is missing instead of crashing', async () => {
  const s = await call('GET', '/api/ai/status');
  assert.equal(s.json.configured, false);
  const any = (await call('GET', '/api/clients')).json[0];
  const r = await call('POST', '/api/ai/summary', { clientId: any.id });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'no_key');
});

test('communication opt-out blocks email and callback outcomes create a reminder task', async () => {
  const c = await call('POST', '/api/clients', { name: 'Callback Test', email: 'callback@test.example', phone: '919876543210' });
  assert.equal(c.status, 200);
  const markedContacted = await call('PUT', '/api/clients/' + c.json.id, { communicationStatus: 'contacted' });
  assert.equal(markedContacted.json.communicationStatus, 'contacted');
  assert.equal((await call('GET', '/api/clients')).json.find(x => x.id === c.json.id).communicationStatus, 'contacted', 'communication status persists across list reloads');
  for (const outcome of ['interested', 'connect_later', 'own_software_team', 'currently_not_looking', 'cut_the_call']) {
    const savedOutcome = await call('PUT', '/api/clients/' + c.json.id, { communicationStatus: outcome });
    assert.equal(savedOutcome.status, 200);
    assert.equal(savedOutcome.json.communicationStatus, outcome);
  }
  const dashAfterOutcome = await call('GET', '/api/dashboard');
  assert.ok(dashAfterOutcome.json.communication.cut_the_call >= 1);
  assert.equal(Object.keys(dashAfterOutcome.json.communication).length, 9);
  const filteredDash = await call('GET', '/api/dashboard?from=2099-01-01&to=2099-01-01');
  assert.equal(filteredDash.status, 200);
  assert.equal(filteredDash.json.total, 0);
  const callback = await call('PUT', '/api/clients/' + c.json.id, { callStatus: 'callback' });
  assert.equal(callback.json.callStatus, 'callback');
  assert.ok(callback.json.followUp, 'callback sets a reminder date');
  const callbackFollowUp = new Date(callback.json.followUp);
  assert.ok(![0, 6].includes(callbackFollowUp.getDay()), 'callback follow-up is moved off weekends');
  const tasks = (await call('GET', '/api/tasks')).json;
  assert.ok(tasks.some(t => t.clientId === c.json.id && /Call back/.test(t.title) && !t.done));
  const reply = await call('POST', '/api/clients/' + c.json.id + '/activity', { type: 'reply', note: 'Please unsubscribe me and do not contact me again.' });
  assert.equal(reply.json.optedOut, true);
  assert.equal(reply.json.communicationStatus, 'opted_out');
  assert.equal((await call('POST', '/api/mail/send-one', { clientId: c.json.id })).status, 409);
  const restored = await call('PUT', '/api/clients/' + c.json.id, { communicationStatus: 'contacted' });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.optedOut, false);
  assert.equal(restored.json.communicationStatus, 'contacted');
});

test('due follow-up audience can create a sequence with distinct email content at each step', async () => {
  const lead = await call('POST', '/api/clients', {
    name: 'Due Sequence Test',
    email: 'due-sequence@test.example',
    followUp: new Date(Date.now() - 60000).toISOString()
  });
  const steps = [0, 2, 4, 6, 8].map((day, index) => ({
    day,
    subject: `Unique subject ${index + 1}`,
    body: `Unique message body ${index + 1}`
  }));
  const created = await call('POST', '/api/sequences', {
    audience: 'due_followups',
    replyToLast: true,
    steps
  });

  assert.equal(created.status, 200);
  assert.equal(created.json.audience, 'due_followups');
  assert.equal(created.json.status, 'paused');
  assert.ok(created.json.total >= 1);
  assert.ok(created.json.recipients.some(recipient => recipient.clientId === lead.json.id));
  assert.deepEqual(created.json.steps.map(({ day, subject, body }) => ({ day, subject, body })), steps);
});

test('follow-up sequences support controls, edits, and stop on a reply or replied stage', async () => {
  const lead = await call('POST', '/api/clients', { name: 'Sequence Test', email: 'sequence@test.example' });
  const steps = [0, 2, 4, 6, 8].map(day => ({ day, subject: `Day ${day} for {{name}}`, body: `Hello {{name}}, this is day ${day}.` }));
  const created = await call('POST', '/api/sequences', { audience: 'new', clientIds: [lead.json.id], steps });
  assert.equal(created.status, 200);
  assert.equal(created.json.status, 'paused');
  assert.deepEqual(created.json.steps.map(step => step.day), [0, 2, 4, 6, 8]);
  const startedAt = Date.now();
  let action = await call('POST', `/api/campaigns/${created.json.id}/action`, { action: 'start' });
  assert.equal(action.json.status, 'active');
  const firstStepDelay = Date.parse(action.json.recipients[0].runAt) - startedAt;
  assert.ok(firstStepDelay >= 0 && firstStepDelay < 5000, 'initial email is due immediately');
  action = await call('POST', `/api/campaigns/${created.json.id}/action`, { action: 'pause' });
  assert.equal(action.json.status, 'paused');
  action = await call('POST', `/api/campaigns/${created.json.id}/schedule`, {
    nextRunAt: '2026-12-26T10:30:00.000Z'
  });
  assert.equal(action.status, 200);
  assert.equal(action.json.nextRunAt, '2026-12-26T10:30:00.000Z');
  assert.equal(action.json.recipients[0].runAt, '2026-12-26T10:30:00.000Z');
  steps[0].subject = 'Edited initial email for {{name}}';
  action = await call('POST', `/api/campaigns/${created.json.id}/action`, { action: 'edit', steps });
  assert.equal(action.json.steps[0].subject, steps[0].subject);
  await call('POST', `/api/campaigns/${created.json.id}/action`, { action: 'resume' });
  const stageReply = await call('PUT', `/api/clients/${lead.json.id}`, { stage: 'replied' });
  assert.equal(stageReply.json.communicationStatus, 'replied');
  let campaign = (await call('GET', '/api/campaigns')).json.find(c => c.id === created.json.id);
  assert.equal(campaign.recipients[0].status, 'stopped', 'moving to Replied stops remaining sequence emails');
  const reply = await call('POST', '/api/clients/' + lead.json.id + '/activity', { type: 'reply', note: 'I am interested.' });
  assert.equal(reply.status, 200);
  campaign = (await call('GET', '/api/campaigns')).json.find(c => c.id === created.json.id);
  assert.equal(campaign.status, 'complete');
  assert.equal(campaign.recipients[0].status, 'stopped');
});

test('WhatsApp credentials are masked and signed inbound webhook replies are recorded', async () => {
  const secret = 'test-meta-app-secret';
  await call('PUT', '/api/settings', { theme: 'dark', whatsapp: { accessToken: 'private-token', phoneNumberId: '123456789', apiVersion: 'v21.0', verifyToken: 'verify-me', appSecret: secret } });
  const settings = (await call('GET', '/api/settings')).json;
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.whatsapp.accessToken, '********');
  assert.equal(settings.whatsapp.appSecret, '********');
  assert.equal((await call('GET', '/api/whatsapp/status')).json.configured, true);
  const lead = await call('POST', '/api/clients', { name: 'WhatsApp Test', phone: '919999111222', email: 'wa@test.example' });
  const verify = await call('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=challenge-value');
  assert.equal(verify.text, 'challenge-value');
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '919999111222', text: { body: 'STOP' } }] } }] }] });
  const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const event = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw });
  assert.equal(event.status, 200);
  const updated = (await call('GET', '/api/clients')).json.find(c => c.id === lead.json.id);
  assert.equal(updated.optedOut, true);
  assert.equal(updated.stage, 'replied');
});

test('AI settings retain the Gemini default and mask provider keys', async () => {
  await call('PUT', '/api/settings', { ai: { provider: 'gemini', model: 'gemini-3.5-flash', apiKey: 'test-provider-key' } });
  const settings = (await call('GET', '/api/settings')).json;
  assert.equal(settings.ai.provider, 'gemini');
  assert.equal(settings.ai.apiKey, '********');
  const status = (await call('GET', '/api/ai/status')).json;
  assert.equal(status.provider, 'gemini');
  await call('PUT', '/api/settings', { ai: { apiKey: '' } });
});

test('backup downloads a SQLite file', async () => {
  const r = await fetch(base + '/api/backup', { headers: { cookie } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok(!buf.includes('Reds'), 'backup is encrypted');
});
