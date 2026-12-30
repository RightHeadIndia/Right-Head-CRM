
// Company CRM - Express server with encrypted Supabase/Neon PostgreSQL persistence and an isolated SQLite compatibility mode.
const express = require('express');
const fs = require('node:fs');
const path = require('path');
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { backup: sqliteBackup } = require('node:sqlite');
const { openDatabase: openSQLiteDatabase, readDatabase: readSQLiteDatabase, writeDatabase: writeSQLiteDatabase, readRecord: readSQLiteRecord, updateRecords: updateSQLiteRecords } = require('./lib/database');
const { openDatabase: openPostgresDatabase, readDatabase: readPostgresDatabase, readFreshDatabase: readFreshPostgresDatabase, writeDatabase: writePostgresDatabase, readRecord: readPostgresRecord, updateRecords: updatePostgresRecords, flush: flushPostgres, closeDatabase, tryAdvisoryLock } = require('./lib/database-postgres');
const { waitForPostgresWrites } = require('./lib/postgres-response-barrier');
const { mergeDatabaseViews, splitDatabaseViews } = require('./lib/database-merge');
const { importWorkbook: importHistoricalWorkbook, rebuildWorkbook: rebuildHistoricalWorkbook, extractWorkbook: extractHistoricalWorkbook, dateOnly, finalInterviewStage } = require('./lib/talent-history-import');
const { buildRecruitmentMisReport, buildRecruitmentTracker, filtersFrom: talentMisFiltersFrom, dateKey: talentMisDateKey, calendarWeeks } = require('./lib/talent-mis');
const { inferExplicitCvStage } = require('./lib/cv-stage');
const recruitIq = require('./lib/recruit-iq');
const { extractFile } = recruitIq;
const HEALTH_CHECK_DATA = require('./public/health-check-data');

const PORT = process.env.PORT || 3000;
function normalizePostgresUrl(value, key) {
  const raw = String(value || '').trim();
  const normalized = raw.replace(/\\+$/, '');
  if (normalized !== raw) console.warn(`${key} ended with a stray backslash; removed it before connecting.`);
  return normalized;
}
const APP_PASSWORD = process.env.APP_PASSWORD || '';
if (!APP_PASSWORD) throw new Error('Set APP_PASSWORD before starting the CRM.');
if (APP_PASSWORD.length < 12) throw new Error('APP_PASSWORD must be at least 12 characters long.');
const LOGIN_CREDENTIALS = {
  crm: { email: 'contact@righthead.in', password: process.env.CRM_LOGIN_PASSWORD || '' },
  talent: { email: 'avvni.sharrma@righthead.in', password: process.env.TALENT_LOGIN_PASSWORD || '' }
};
for (const [product, credentials] of Object.entries(LOGIN_CREDENTIALS)) {
  if (credentials.password.length < 12) throw new Error(`Set ${product === 'crm' ? 'CRM_LOGIN_PASSWORD' : 'TALENT_LOGIN_PASSWORD'} to at least 12 characters.`);
}
if (LOGIN_CREDENTIALS.crm.password === LOGIN_CREDENTIALS.talent.password) {
  throw new Error('CRM_LOGIN_PASSWORD and TALENT_LOGIN_PASSWORD must be different.');
}
async function startCRM() {
// Production uses Neon for CRM and Supabase for Talent Acquisition. When
// TALENT_ONLY_MODE=1, an unavailable Neon database pauses CRM routes while
// keeping Talent Acquisition online against its independent Supabase database.
const crmPostgresUrl = normalizePostgresUrl(process.env.DATABASE_URL, 'DATABASE_URL');
let usingPostgres = Boolean(crmPostgresUrl);
const talentPostgresUrl = normalizePostgresUrl(process.env.SUPABASE_DB_URL, 'SUPABASE_DB_URL');
const DB_FILE = process.env.CRM_DB_FILE || path.join(__dirname, 'data', 'crm.sqlite');
const LEGACY_DB_FILE = path.join(__dirname, 'data', 'db.json');
let talentDatabase = null;
if (talentPostgresUrl) {
  try { talentDatabase = await openPostgresDatabase(talentPostgresUrl); }
  catch (error) {
    throw new Error(`Could not connect to the Talent Acquisition PostgreSQL database (SUPABASE_DB_URL): ${error.message}`);
  }
}
const talentOnlyMode = process.env.TALENT_ONLY_MODE === '1';
if (process.env.NODE_ENV === 'production' && !talentDatabase) {
  throw new Error('SUPABASE_DB_URL is required in production for the separate Talent Acquisition database.');
}
if (process.env.NODE_ENV === 'production' && !usingPostgres && !talentOnlyMode) {
  if (talentDatabase) await closeDatabase(talentDatabase);
  throw new Error('DATABASE_URL is required in production for the existing CRM database. Set TALENT_ONLY_MODE=1 only when the CRM database is temporarily unavailable.');
}
if (talentOnlyMode && !talentDatabase) throw new Error('TALENT_ONLY_MODE requires SUPABASE_DB_URL (or TALENT_SUPABASE_DB_URL).');
let crmUnavailable = false;
let database;
if (usingPostgres) {
  try { database = await openPostgresDatabase(crmPostgresUrl); }
  catch (error) {
    if (!talentOnlyMode || !talentDatabase) {
      if (talentDatabase) await closeDatabase(talentDatabase).catch(() => {});
      throw error;
    }
    console.error('CRM database is unavailable; CRM routes are paused while Talent Acquisition stays online:', error.message);
    usingPostgres = false;
    crmUnavailable = true;
    database = openSQLiteDatabase(DB_FILE, null);
  }
} else {
  crmUnavailable = talentOnlyMode;
  database = openSQLiteDatabase(DB_FILE, LEGACY_DB_FILE);
}
const readDatabase = usingPostgres ? readPostgresDatabase : readSQLiteDatabase;
const writeDatabase = usingPostgres ? writePostgresDatabase : writeSQLiteDatabase;
const readRecord = usingPostgres ? readPostgresRecord : readSQLiteRecord;
const updateRecords = usingPostgres ? updatePostgresRecords : updateSQLiteRecords;
const TA_COLLECTIONS = new Set(['candidates', 'weeklyReports', 'taHistoricalImports', 'taCvShares', 'taRecruiters', 'recruitIqAssessments', 'recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs']);
const flush = async db => {
  if (usingPostgres) await flushPostgres(db);
  if (talentDatabase) await flushPostgres(talentDatabase);
};
const flushTalentDatabase = async () => {
  if (talentDatabase) await flushPostgres(talentDatabase);
  else if (usingPostgres) await flushPostgres(database);
};
const sessions = new Map();
const revokedSessions = new Set();
const loginFailures = new Map();
const SESSION_MS = 12 * 60 * 60 * 1000;
const COOKIE_NAME = 'crm_session';
let massMailInProgress = false;
const activeMailThreads = new Set();
const healthSubmissionWindows = new Map();

async function acquireMailThreadLock(clientId, email) {
  const key = `${clientId}\n${String(email).toLowerCase()}`;
  if (activeMailThreads.has(key)) return null;
  activeMailThreads.add(key);
  try {
    const releaseDatabaseLock = usingPostgres
      ? await tryAdvisoryLock(database, `righthead-crm-mail-thread:${key}`)
      : null;
    if (usingPostgres && !releaseDatabaseLock) {
      activeMailThreads.delete(key);
      return null;
    }
    return async () => {
      try {
        if (releaseDatabaseLock) await releaseDatabaseLock();
      } finally {
        activeMailThreads.delete(key);
      }
    };
  } catch (error) {
    activeMailThreads.delete(key);
    throw error;
  }
}

const app = express();
if (process.env.CRM_TRUST_PROXY === '1' || process.env.NODE_ENV === 'production' || process.env.RENDER) app.set('trust proxy', 1);
app.use(express.json({ limit: '30mb', verify(req, res, buffer) { req.rawBody = Buffer.from(buffer); } }));
app.use('/api', (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  next();
});
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  });
  next();
});

app.use((req, res, next) => {
  if (req.path === '/index.html' || req.path === '/app.js') {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  next();
});

// Ensure queued PostgreSQL writes have committed before a response is sent.
app.use((req, res, next) => {
  if (!usingPostgres) return next();
  waitForPostgresWrites(req, res, () => flush(database));
  next();
});

function createSessionToken(product, role = 'admin', subject = '-') {
  const rand = crypto.randomBytes(16).toString('hex');
  const exp = Date.now() + SESSION_MS;
  const payload = `${rand}.${exp}.${product}.${role}.${subject}`;
  const sig = crypto.createHmac('sha256', APP_PASSWORD).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function sessionId(req) {
  const cookie = req.headers.cookie || '';
  const part = cookie.split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE_NAME + '='));
  return part ? decodeURIComponent(part.slice(COOKIE_NAME.length + 1)) : '';
}

function sessionIdentity(req) {
  const token = sessionId(req);
  if (!token || revokedSessions.has(token)) return null;

  const parts = token.split('.');
  if (parts.length === 6 || parts.length === 4 || parts.length === 3) {
    const [rand, expStr, product, role, subject, sig] = parts.length === 6
      ? parts
      : parts.length === 4
        ? [parts[0], parts[1], parts[2], 'admin', '-', parts[3]]
        : [parts[0], parts[1], 'crm', 'admin', '-', parts[2]];
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp <= Date.now() || !['crm', 'talent'].includes(product) || !['admin', 'recruiter'].includes(role)) return null;
    const payload = parts.length === 6 ? `${rand}.${expStr}.${product}.${role}.${subject}` : parts.length === 4 ? `${rand}.${expStr}.${product}` : `${rand}.${expStr}`;
    const expectedSig = crypto.createHmac('sha256', APP_PASSWORD).update(payload).digest('hex');
    try {
      if (crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedSig, 'hex'))) {
        return { product, role, recruiterId: role === 'recruiter' ? subject : '' };
      }
    } catch {
      return null;
    }
  }

  const expires = sessions.get(token);
  if (!expires) return null;
  if (expires <= Date.now()) { sessions.delete(token); return null; }
  return { product: 'crm', role: 'admin', recruiterId: '' };
}
function sessionProduct(req) { return sessionIdentity(req)?.product || ''; }
function isTalentAdmin(req) { const identity = sessionIdentity(req); return identity?.product === 'talent' && identity.role === 'admin'; }
function recruiterAccount(db, req) {
  const identity = sessionIdentity(req);
  return identity?.product === 'talent' && identity.role === 'recruiter'
    ? (db.taRecruiters || []).find(person => person.id === identity.recruiterId && person.passwordHash && person.passwordSalt)
    : null;
}
function recruiterOwns(candidate, recruiterName) {
  const key = String(recruiterName || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  if (!key) return false;
  return String(candidate?.recruiter || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase() === key;
}
function scopedCandidate(candidate, recruiterName) {
  const key = String(recruiterName || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const matches = name => String(name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase() === key;
  return { ...candidate, recruiter: recruiterName,
    ...(Array.isArray(candidate.interviews) ? { interviews: candidate.interviews.filter(row => matches(row.recruiter || candidate.recruiter)) } : {}),
    ...(Array.isArray(candidate.statusHistory) ? { statusHistory: candidate.statusHistory.filter(event => matches(event.recruiter || candidate.recruiter)) } : {})
  };
}
function recruiterOnly(req, res, db) {
  const identity = sessionIdentity(req);
  if (identity?.role === 'admin') return null;
  const account = recruiterAccount(db, req);
  if (!account) { res.status(403).json({ error: 'A recruiter account is required for this action.' }); return false; }
  return account;
}
function productForPath(pathname) {
  return ['/talent.html', '/talent.css', '/talent.js', '/recruit-iq.html', '/recruit-iq.js'].includes(pathname) || pathname === '/api/recruit-iq' || pathname.startsWith('/api/recruit-iq/') ||
    pathname === '/api/candidates' || pathname.startsWith('/api/candidates/') ||
    pathname === '/api/ta-weekly' || pathname.startsWith('/api/ta-weekly/') || pathname === '/api/ta-recruiters' || pathname.startsWith('/api/ta-recruiters/') || pathname === '/api/ta-mis' || pathname === '/api/ta-recruitment-tracker' || pathname === '/api/ta-export.xlsx' || pathname === '/api/ta-imports' || pathname.startsWith('/api/ta-imports/') || pathname === '/api/ta-cv-shares' || pathname.startsWith('/api/ta-cv-shares/')
    ? 'talent'
    : 'crm';
}
function loginUrl(product, pathname = '') {
  const next = product === 'talent' ? (pathname === '/recruit-iq.html' ? '/recruit-iq.html' : '/talent.html') : '/index.html';
  return `/login.html?product=${product}&next=${encodeURIComponent(next)}`;
}
function equalHash(value, expected) {
  const actualHash = crypto.createHash('sha256').update(String(value || '')).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

function setSessionCookie(req, res, id) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const secure = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure}`);
}
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

app.get('/api/auth/session', (req, res) => {
  const identity = sessionIdentity(req), product = identity?.product || '';
  const recruiter = identity?.role === 'recruiter' ? (load().taRecruiters || []).find(row => row.id === identity.recruiterId) : null;
  res.json({
    authenticated: Boolean(product),
    product,
    role: identity?.role || '',
    recruiter: recruiter ? { id: recruiter.id, name: recruiter.name, email: recruiter.email || '' } : null,
    loginEmails: Object.fromEntries(Object.entries(LOGIN_CREDENTIALS).map(([name, credentials]) => [name, credentials.email]))
  });
});
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  for (const [id, expires] of sessions) if (expires <= Date.now()) sessions.delete(id);
  const product = req.body?.product;
  const submittedPassword = String(req.body?.password || '');
  const credentials = Object.hasOwn(LOGIN_CREDENTIALS, product) ? LOGIN_CREDENTIALS[product] : null;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const key = `${ip}:${product || 'unknown'}:${email}`;
  const current = loginFailures.get(key) || { count: 0, until: 0 };
  if (current.until > Date.now()) {
    const retryAfter = Math.max(1, Math.ceil((current.until - Date.now()) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil(retryAfter / 60)} minute${retryAfter >= 120 ? 's' : ''}.` });
  }
  const adminMatches = Boolean(submittedPassword.length <= 256 && credentials && equalHash(email, credentials.email) && equalHash(submittedPassword, credentials.password));
  let recruiter = null;
  if (product === 'talent' && !adminMatches) {
    const db = await loadFresh(['taRecruiters']);
    const possible = (db.taRecruiters || []).find(row => String(row.email || '').toLowerCase() === email && row.passwordHash && row.passwordSalt);
    if (possible) {
      const derived = submittedPassword.length <= 256 ? crypto.scryptSync(submittedPassword, possible.passwordSalt, 64) : Buffer.alloc(0);
      const stored = Buffer.from(possible.passwordHash, 'hex');
      if (stored.length === derived.length && crypto.timingSafeEqual(stored, derived)) recruiter = possible;
    }
  }
  if (!adminMatches && !recruiter) {
    current.count++;
    if (current.count >= 5) { current.count = 0; current.until = Date.now() + 15 * 60 * 1000; }
    loginFailures.set(key, current);
    return res.status(401).json({ error: 'Incorrect email or password for this workspace.' });
  }
  loginFailures.delete(key);
  const id = createSessionToken(product, recruiter ? 'recruiter' : 'admin', recruiter?.id || '-');
  sessions.set(id, Date.now() + SESSION_MS);
  setSessionCookie(req, res, id);
  res.json({ ok: true, role: recruiter ? 'recruiter' : 'admin' });
}));

app.post('/api/auth/logout', (req, res) => {
  const id = sessionId(req);
  if (id) {
    revokedSessions.add(id);
    sessions.delete(id);
  }
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`);
  res.json({ ok: true });
});

app.get('/favicon.ico', (req, res) => res.status(204).end()); // no icon file; stops the browser's 404/redirect
app.use((req, res, next) => {
  let decodedPath = req.path;
  try { decodedPath = decodeURIComponent(req.path); } catch (_) {}

  if (req.path === '/') return res.sendFile(path.join(__dirname, 'public', 'portal.html'));
  const isPublic =
    ['/login.html', '/login.js', '/login.css', '/portal.html', '/portal.css', '/theme.js', '/health-check.html', '/health-check-data.js', '/Right head Logo.png', '/logo.png'].includes(decodedPath) ||
    ['/Right head Logo.png', '/logo.png'].includes(req.path) ||
    /\.(png|jpg|jpeg|svg|ico|webp|gif)$/i.test(decodedPath) ||
    decodedPath.startsWith('/vendor/');

  if (crmUnavailable && (req.path === '/api/webhooks/whatsapp' || req.path === '/api/health-assessments')) {
    return res.status(503).json({ error: 'The CRM database is unavailable. This action is paused until CRM database access is restored.' });
  }
  if (req.path === '/api/webhooks/whatsapp' || req.path === '/api/health-assessments') return next();
  if (isPublic) return next();
  const requiredProduct = productForPath(decodedPath);
  if (crmUnavailable && requiredProduct === 'crm') {
    const message = 'The CRM database is unavailable. CRM workspace access is paused; Talent Acquisition remains available.';
    if (req.path.startsWith('/api/')) return res.status(503).json({ error: message });
    return res.status(503).send(message);
  }
  const identity = sessionIdentity(req);
  if (identity?.product === requiredProduct) {
    if (requiredProduct === 'talent' && identity.role === 'recruiter' && (decodedPath.startsWith('/recruit-iq') || decodedPath.startsWith('/api/recruit-iq'))) {
      if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'Recruiter accounts cannot access RecruitIQ.' });
      return res.redirect('/talent.html');
    }
    return next();
  }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: `Sign in to the ${requiredProduct === 'talent' ? 'Talent Acquisition' : 'CRM'} workspace to continue.` });
  res.redirect(loginUrl(requiredProduct, decodedPath));
});
// The Excel reader is served from node_modules because the Content-Security-Policy above blocks scripts from other sites.
app.get('/vendor/xlsx.full.min.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js')));
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
}));

// Keep the existing route modules' load/save interface while persisting every
// collection in SQLite transactions. The database module imports db.json once.
const load = collections => {
  if (!talentDatabase) return readDatabase(database, collections);
  const requested = collections || ['clients', 'activities', 'campaigns', 'tasks', 'deals', 'templates', 'candidates', 'weeklyReports', 'taHistoricalImports', 'taCvShares', 'taRecruiters', 'healthAssessments', 'recruitIqAssessments', 'recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs'];
  const crmCollections = requested.filter(name => !TA_COLLECTIONS.has(name));
  const talentCollections = requested.filter(name => TA_COLLECTIONS.has(name));
  const crmData = readDatabase(database, crmCollections);
  const talentData = readPostgresDatabase(talentDatabase, talentCollections);
  return mergeDatabaseViews(crmData, talentData, TA_COLLECTIONS);
};
const loadFresh = async collections => {
  if (!usingPostgres && !talentDatabase) return load(collections);
  if (!talentDatabase) return usingPostgres ? readFreshPostgresDatabase(database, collections) : Promise.resolve(load(collections));
  const requested = collections || ['clients', 'activities', 'campaigns', 'tasks', 'deals', 'templates', 'candidates', 'weeklyReports', 'taHistoricalImports', 'taCvShares', 'taRecruiters', 'healthAssessments', 'recruitIqAssessments', 'recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs'];
  const crmCollections = requested.filter(name => !TA_COLLECTIONS.has(name));
  const talentCollections = requested.filter(name => TA_COLLECTIONS.has(name));
  const crmRead = usingPostgres ? readFreshPostgresDatabase(database, crmCollections) : Promise.resolve(readDatabase(database, crmCollections));
  const [crmData, talentData] = await Promise.all([crmRead, readFreshPostgresDatabase(talentDatabase, talentCollections)]);
  return mergeDatabaseViews(crmData, talentData, TA_COLLECTIONS);
};
const loadTalentFresh = async () => {
  const collections = [...TA_COLLECTIONS];
  if (talentDatabase) return readFreshPostgresDatabase(talentDatabase, collections);
  if (usingPostgres) return readFreshPostgresDatabase(database, collections);
  return readSQLiteDatabase(database, collections);
};
const save = db => {
  if (!talentDatabase) return writeDatabase(database, db);
  const { crmData, talentData } = splitDatabaseViews(db, TA_COLLECTIONS);
  writeDatabase(database, crmData);
  writePostgresDatabase(talentDatabase, talentData, false);
};
const saveTalentCollections = (db, collections) => {
  const selected = new Set(collections);
  const talentData = Object.fromEntries([...selected].map(name => [name, db[name] || []]));
  talentData.settings = db.settings;
  talentData.__versions = new Map([...db.__versions].filter(([key]) => selected.has(key.split('/')[0]) || key.startsWith('settings/')));
  if (talentDatabase) writePostgresDatabase(talentDatabase, talentData, false);
  else if (usingPostgres) writePostgresDatabase(database, talentData, false);
  else writeDatabase(database, talentData);
};
const acquireTalentImportLock = async () => {
  // Keep large TA imports from racing across Render instances that share the
  // same PostgreSQL database. All workbook and pasted CV imports use one lock.
  const lockDatabase = talentDatabase || (usingPostgres ? database : null);
  if (!lockDatabase) return async () => {};
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const release = await tryAdvisoryLock(lockDatabase, 'righthead-ta-imports');
    if (release) return release;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const error = new Error('Another Talent Acquisition import is still running. Please try again shortly.');
  error.code = 'CRM_DATABASE_RECOVERING';
  throw error;
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => new Date().toISOString();
const touchUpdatedAt = record => {
  const previous = Date.parse(record.updatedAt || '') || 0;
  record.updatedAt = new Date(Math.max(Date.now(), previous + 1)).toISOString();
  return record.updatedAt;
};

function safeText(value, max = 300) { return String(value ?? '').trim().slice(0, max); }
function escapeHtml(value) { return safeText(value, 10000).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }

app.post('/api/health-assessments', asyncRoute(async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = healthSubmissionWindows.get(ip) || { count: 0, until: Date.now() + 60 * 60 * 1000 };
  if (rate.until <= Date.now()) { rate.count = 0; rate.until = Date.now() + 60 * 60 * 1000; }
  if (rate.count >= 10) return res.status(429).json({ error: 'Too many assessments were submitted from this connection. Please try again later.' });
  const b = req.body || {}, company = safeText(b.company, 200), contact = safeText(b.contact, 200), email = safeText(b.email, 254);
  const sections = HEALTH_CHECK_DATA.sections.map(([name, questions]) => ({ name, questions }));
  const answers = b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? b.answers : {};
  const expectedKeys = sections.flatMap((section, s) => section.questions.map((_, q) => `${s}-${q}`));
  if (!company || !safeText(b.industry, 200) || !safeText(b.employees, 50) || !contact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || Object.keys(answers).length !== 70 || expectedKeys.some(key => !Number.isInteger(Number(answers[key])) || Number(answers[key]) < 1 || Number(answers[key]) > 5)) {
    return res.status(400).json({ error: 'Complete the required company details and all 70 HR maturity questions using a rating from 1 to 5.' });
  }
  const businessImpact = b.businessImpact && typeof b.businessImpact === 'object' && !Array.isArray(b.businessImpact) ? b.businessImpact : {};
  if (Object.keys(businessImpact).length !== 7 || HEALTH_CHECK_DATA.businessImpactQuestions.some((_, index) => !HEALTH_CHECK_DATA.businessImpactOptions.includes(businessImpact[index]))) return res.status(400).json({ error: 'Answer all 7 Business Impact Assessment questions with Yes, No, or Not Sure.' });
  const scores = sections.map((section, s) => section.questions.reduce((sum, _, q) => sum + Number(answers[`${s}-${q}`]), 0));
  if (Array.isArray(b.scores) && (b.scores.length !== 10 || b.scores.some((score, index) => Number(score) !== scores[index]))) return res.status(400).json({ error: 'Section scores did not match the submitted answers.' });
  const overall = scores.reduce((sum, score) => sum + score, 0);
  if (Number(b.overall) !== overall) return res.status(400).json({ error: 'Assessment score did not match the submitted answers.' });
  const maturity = HEALTH_CHECK_DATA.maturityLevels.find(level => overall >= level.min && overall <= level.max);
  const createdAt = now(), id = crypto.randomUUID();
  const questionAnswers = sections.flatMap((section, s) => section.questions.map((question, q) => {
    const rating = Number(answers[`${s}-${q}`]);
    return { section: section.name, question, rating, ratingLabel: HEALTH_CHECK_DATA.ratingOptions.find(option => option.value === rating).label };
  }));
  const record = {
    id, createdAt, company, contact, email, phone: safeText(b.phone, 50), industry: safeText(b.industry, 200),
    employees: safeText(b.employees, 50), locations: safeText(b.locations, 500), yearsInBusiness: safeText(b.yearsInBusiness, 50),
    hrTeamSize: safeText(b.hrTeamSize, 50), annualStaffTurnover: safeText(b.annualStaffTurnover, 50), averageHiresPerYear: safeText(b.averageHiresPerYear, 50),
    answers, questionAnswers,
    sections: sections.map((section, index) => ({ name: section.name, score: scores[index], maxScore: section.questions.length * 5, percentage: Math.round(scores[index] / (section.questions.length * 5) * 100) })),
    businessImpact: { ...businessImpact }, businessImpactQuestions: HEALTH_CHECK_DATA.businessImpactQuestions.map((question, index) => ({ question, answer: businessImpact[index] })),
    overall, maximumScore: 350, status: maturity.title, summary: maturity.description, analysis: null,
    consultantObservations: Object.fromEntries(HEALTH_CHECK_DATA.consultantFields.map((_, index) => [index, '']))
  };
  const db = load(['settings', 'healthAssessments']);
  db.healthAssessments.push(record); save(db); await flush(database);
  rate.count++; healthSubmissionWindows.set(ip, rate);
  try {
    record.analysis = await ai.analyzeHealthAssessment({ load: () => load() }, record);
    save(db); await flush(database);
  } catch (error) { console.error('Health assessment AI analysis failed:', error.message); }
  let emailSent = false, emailStatus = 'not_configured';
  const smtp = db.settings.smtp || {};
  const textReport = `HR Health Check — ${company}\nContact: ${contact} <${email}>\nOverall: ${overall}/350 — ${record.status}\n${record.summary}\n\n${record.sections.map(section => `${section.name}: ${section.score}/${section.maxScore}`).join('\n')}\n\nBusiness Impact Assessment:\n${record.businessImpactQuestions.map(item => `${item.question} ${item.answer}`).join('\n')}\n\nAssessment ID: ${id}`;
  const reportRows = record.sections.map(section => `<tr><td style="padding:8px;border-bottom:1px solid #ddd">${escapeHtml(section.name)}</td><td style="padding:8px;border-bottom:1px solid #ddd">${section.score}/${section.maxScore}</td></tr>`).join('');
  const report = `<h2>HR Health Check — ${escapeHtml(company)}</h2><p>Contact: ${escapeHtml(contact)} (${escapeHtml(email)})</p><p>Industry: ${escapeHtml(record.industry)} · Employees: ${escapeHtml(record.employees)}</p><p><strong>Overall score: ${overall}/350 — ${escapeHtml(record.status)}</strong></p><p>${escapeHtml(record.summary)}</p><table style="border-collapse:collapse;width:100%">${reportRows}</table><h3>Business Impact Assessment (separate from score)</h3><ul>${record.businessImpactQuestions.map(item => `<li>${escapeHtml(item.question)} ${escapeHtml(item.answer)}</li>`).join('')}</ul><p>Assessment ID: ${id}<br>Submitted: ${createdAt}</p>`;
  const useGmail = gmailConfigured(), smtpConfigured = Boolean(smtp.host && smtp.user && smtp.pass), resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());
  if (useGmail || smtpConfigured || resendConfigured) {
    try {
      const mail = { to: 'contact@righthead.in', replyTo: email, subject: `HR Health Check: ${company} (${overall}/350)`, text: textReport, html: report };
      if (useGmail) await sendWithGmail(mail); else if (smtpConfigured) await buildTransport(smtp).sendMail({ ...mail, from: smtp.from || smtp.user, replyTo: email }); else await sendWithResend(mail);
      emailSent = true; emailStatus = 'sent';
    } catch (error) { emailStatus = 'failed'; console.error('Health assessment email failed:', error.message); }
  }
  res.json({ ...record, ok: true, emailSent, emailStatus });
}));

app.get('/api/health-assessments', asyncRoute(async (req, res) => {
  const identity = sessionIdentity(req);
  if (identity?.product !== 'crm' || identity.role !== 'admin') return res.status(401).json({ error: 'Sign in to the CRM to review consultant assessments.' });
  const db = await loadFresh(['healthAssessments']);
  res.set('Cache-Control', 'no-store').json(db.healthAssessments.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
}));

app.patch('/api/health-assessments/:id', asyncRoute(async (req, res) => {
  const identity = sessionIdentity(req);
  if (identity?.product !== 'crm' || identity.role !== 'admin') return res.status(403).json({ error: 'Only authorised RightHead CRM users can edit consultant observations.' });
  const db = load(['healthAssessments']), record = db.healthAssessments.find(item => item.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Assessment not found.' });
  const submitted = req.body?.consultantObservations;
  if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted) || HEALTH_CHECK_DATA.consultantFields.some((_, index) => typeof submitted[index] !== 'string')) return res.status(400).json({ error: 'Provide all ten consultant observation fields.' });
  record.consultantObservations = Object.fromEntries(HEALTH_CHECK_DATA.consultantFields.map((_, index) => [index, safeText(submitted[index], index >= 8 ? 5000 : 1500)]));
  record.consultantUpdatedAt = now(); save(db); await flush(database); res.json(record);
}));
const STAGES = ['new', 'contacted', 'connect_later', 'replied', 'onboarded', 'rejected'];
const CANDIDATE_STAGES = ['Screening', 'Interview', 'Awaiting Feedback', 'Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI', 'Selected', 'Offer', 'Offer released', 'Joined', 'Not shortlisted', 'Rejected', 'On hold', 'Blacklisted', 'Withdrawn', 'Dropped', 'Position Closed'];
const LEGACY_CANDIDATE_STAGES = { Unspecified: 'Screening', Applied: 'Screening', Hired: 'Joined', Joining: 'Joined' };
function candidateImportStage(stage) {
  const value = String(stage || '').trim(), key = value.toLocaleLowerCase();
  const exact = CANDIDATE_STAGES.find(item => item.toLocaleLowerCase() === key);
  if (exact) return exact;
  if (LEGACY_CANDIDATE_STAGES[value]) return LEGACY_CANDIDATE_STAGES[value];
  if (/black.?list/.test(key)) return 'Blacklisted';
  if (/withdraw/.test(key)) return 'Withdrawn';
  if (/drop/.test(key)) return 'Dropped';
  if (/not shortlisted/.test(key)) return 'Not shortlisted';
  if (/reject|declin|not selected|not offered|not joined/.test(key)) return 'Rejected';
  if (/on hold|hold/.test(key)) return 'On hold';
  if (/shortlisted for ti/.test(key)) return 'Shortlisted for TI';
  if (/shortlisted for pi/.test(key)) return 'Shortlisted for PI';
  if (/join|hired/.test(key)) return 'Joined';
  if (/offer released/.test(key)) return 'Offer released';
  if (/offer|offered|selected/.test(key)) return 'Offer';
  if (/short.?list/.test(key)) return 'Shortlisted';
  if (/interview/.test(key)) return 'Interview';
  return 'Screening';
}
function candidateStageFromInterviewStatus(value) {
  const text = String(value || '').trim(), key = text.toLocaleLowerCase();
  const exact = CANDIDATE_STAGES.find(stage => stage.toLocaleLowerCase() === key);
  if (exact) return exact;
  if (/offer released/.test(key)) return 'Offer released';
  if (/\b(joined|hired)\b/.test(key)) return 'Joined';
  if (/\boffer(?:ed|s)?\b/.test(key)) return 'Offer';
  if (/\bselected\b/.test(key)) return 'Selected';
  if (/shortlisted for ti/.test(key)) return 'Shortlisted for TI';
  if (/shortlisted for pi/.test(key)) return 'Shortlisted for PI';
  if (/not\s+short.?list/.test(key)) return 'Not shortlisted';
  if (/reject|declin|not selected|not offered|not joined|no[\s-]*show/.test(key)) return 'Rejected';
  if (/short.?list/.test(key)) return 'Shortlisted';
  if (/await.*feedback/.test(key)) return 'Awaiting Feedback';
  if (/interview|resched/.test(key)) return 'Interview';
  if (/on hold|\bhold\b/.test(key)) return 'On hold';
  if (/withdraw/.test(key)) return 'Withdrawn';
  if (/black.?list/.test(key)) return 'Blacklisted';
  if (/\bdrop/.test(key)) return 'Dropped';
  return null;
}
function candidateStageRank(value) {
  const mapped = candidateStageFromInterviewStatus(value);
  return ({ Shortlisted: 1, 'Shortlisted for TI': 1, 'Shortlisted for PI': 1, Selected: 2, Offer: 3, 'Offer released': 3, Joined: 4 })[mapped] || 0;
}
function latestFinalInterviewOutcome(candidate) {
  const legacy = {
    date: candidate.interviewDate,
    candidateStatus: candidate.interviewStatus,
    clientStatus: candidate.clientStatus,
    finalCall: candidate.finalCall
  };
  const interviews = Array.isArray(candidate.interviews) && candidate.interviews.length
    ? candidate.interviews
    : [legacy];
  return interviews.map((interview, index) => ({
    interview,
    index,
    date: dateOnly(interview.date || candidate.interviewDate),
    stage: candidateStageFromInterviewStatus(interview.candidateStatus || candidate.interviewStatus)
      || candidateStageFromInterviewStatus(interview.clientStatus || candidate.clientStatus)
      || candidateStageFromInterviewStatus(interview.finalCall || candidate.finalCall)
  })).filter(item => item.stage)
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)
    .at(-1) || null;
}
const CV_SHARE_STAGES = [
  'Shared with client', 'Awaiting feedback', 'Shortlisted', 'Not shortlisted', 'On hold', 'Withdrawn', 'Dropped', 'Blacklisted', 'Position Closed', 'Duplicate CV'
];
function validDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function cleanCvShareInput(value, partial = false, validateEmail = true) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'CV share data must be an object' };
  const limits = { sharedAt: 10, recruiter: 200, shareStatus: 250, company: 200, role: 200, candidateName: 200, designation: 200, location: 200, workLocation: 250, experience: 100, currentCompany: 200, currentCtc: 100, expectedCtc: 100, noticePeriod: 120, remarks: 3000, phone: 50, email: 254, cvStage: 80, shortlistedAt: 10, selectedAt: 10, offeredAt: 10, joinedAt: 10, rejectedAt: 10 };
  const clean = {};
  for (const [field, max] of Object.entries(limits)) {
    if (value[field] === undefined) continue;
    if (value[field] !== null && typeof value[field] !== 'string') return { error: `${field} must be text` };
    clean[field] = String(value[field] || '').trim().slice(0, max);
  }
  if (!partial && !clean.candidateName) return { error: 'Candidate name is required.' };
  if (validateEmail && clean.email && !EMAIL_PATTERN.test(clean.email)) return { error: 'Email is not valid.' };
  if (clean.sharedAt && !validDateOnly(clean.sharedAt)) return { error: 'Choose a valid share date.' };
  if (clean.cvStage && !CV_SHARE_STAGES.includes(clean.cvStage)) return { error: 'Choose a valid CV stage.' };
  for (const field of ['shortlistedAt', 'selectedAt', 'offeredAt', 'joinedAt', 'rejectedAt']) {
    if (clean[field] && !validDateOnly(clean[field])) return { error: `Choose a valid ${field.replace(/At$/, '')} date.` };
  }
  return { clean };
}
const CALLS = ['not_called', 'connected', 'no_answer', 'busy', 'callback', 'invalid', 'not_reachable'];
const EMAIL_FOLLOW_UP_HOURS = 48;
const LEGACY_SEQUENCE_DAYS = [1, 2, 4, 7, 10];
const PREVIOUS_SEQUENCE_DAYS = [1, 3, 5, 7, 9];
const SEQUENCE_DAYS = [0, 2, 4, 6, 8];

function workingFollowUpDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  if (date.getDay() === 6) date.setDate(date.getDate() + 2);
  else if (date.getDay() === 0) date.setDate(date.getDate() + 1);
  return date;
}
function workingFollowUpIso(value) {
  const date = workingFollowUpDate(value);
  return date ? date.toISOString() : '';
}
const CLIENT_TEXT_LIMITS = { name: 200, company: 200, phone: 50, email: 254, website: 500, source: 500, location: 200, notes: 6000, details: 6000, followUp: 40, lastReply: 6000 };
const COMMUNICATION_BUCKETS = [
  'not_contacted',
  'connected',
  'interested',
  'not_interested',
  'connect_later',
  'busy',
  'own_software_team',
  'currently_not_looking',
  'cut_the_call',
  'invalid_no',
  'not_reachable',
  'opted_out'
];
const COMMUNICATION = [
  ...COMMUNICATION_BUCKETS,
  'contacted',
  'replied'
];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizedCommunicationStatus = value => String(value || '').trim().toLocaleLowerCase().replace(/[\s-]+/g, '_');
const isEmailShared = client => client.emailShared === true || ['true', 'yes', '1'].includes(String(client.emailShared || '').trim().toLocaleLowerCase());
const communicationStatusOf = client => {
  const status = normalizedCommunicationStatus(client.communicationStatus);
  if (client.optedOut || status === 'opted_out' || ['opt_out', 'unsubscribed'].includes(status)) return 'opted_out';
  if (['not_interested_in_communication', 'not_interested_to_communicate'].includes(status)) return 'not_interested';
  if (status === 'replied') return 'interested';
  return COMMUNICATION_BUCKETS.includes(status) ? status : 'not_contacted';
};
const isCommunicationNotInterested = client => communicationStatusOf(client) === 'not_interested';
const isCommunicationInterested = client => {
  if (['not_interested', 'opted_out'].includes(communicationStatusOf(client))) return false;
  return communicationStatusOf(client) === 'interested' || client.stage === 'replied' || client.stage === 'onboarded';
};
function emailAddresses(client) {
  return [...new Set([client.email, ...(Array.isArray(client.alternateEmails) ? client.alternateEmails : [])]
    .filter(email => typeof email === 'string' && EMAIL_PATTERN.test(email.trim()))
    .map(email => email.trim()))];
}
function sendableEmailAddresses(client) {
  return emailAddresses(client).filter(email => !sameEmail(email, client.invalidEmailAddress));
}
function sameEmail(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }
function cleanClientInput(value, partial = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'client data must be an object' };
  const fields = { name: 200, company: 200, location: 200, phone: 50, email: 254, website: 500, source: 500, notes: 6000, details: 6000, followUp: 40, lastReply: 6000 };
  const clean = {};
  for (const field of ['emailShared', 'credentialsShared']) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'boolean') return { error: `${field} must be true or false` };
    clean[field] = value[field];
  }
  if (value.optedOut !== undefined) {
    if (typeof value.optedOut !== 'boolean') return { error: 'optedOut must be true or false' };
    clean.optedOut = value.optedOut;
  }
  if (value.communicationStatus !== undefined) {
    if (!COMMUNICATION.includes(value.communicationStatus)) return { error: 'communicationStatus is not valid' };
    clean.communicationStatus = value.communicationStatus;
  }
  for (const [field, max] of Object.entries(fields)) {
    if (value[field] === undefined) continue;
    if (value[field] === null) { clean[field] = ''; continue; }
    if (typeof value[field] !== 'string' && typeof value[field] !== 'number') return { error: `${field} must be text` };
    clean[field] = String(value[field]).trim().slice(0, max);
  }
  if (value.totalTurns !== undefined) {
    if (value.totalTurns === null || value.totalTurns === '') {
      clean.totalTurns = 0;
    } else if (typeof value.totalTurns !== 'number' && typeof value.totalTurns !== 'string') {
      return { error: 'totalTurns must be a whole number' };
    } else {
      const totalTurns = Number(value.totalTurns);
      if (!Number.isInteger(totalTurns) || totalTurns < 0 || totalTurns > 100000) return { error: 'totalTurns must be a whole number from 0 to 100000' };
      clean.totalTurns = totalTurns;
    }
  }
  if (!partial && !clean.name) return { error: 'name is required' };
  if (clean.name !== undefined && !clean.name) return { error: 'name is required' };
  if (clean.email && !EMAIL_PATTERN.test(clean.email)) return { error: 'email is not valid' };
  if (value.dateAdded !== undefined) {
    if (value.dateAdded !== null && typeof value.dateAdded !== 'string') return { error: 'dateAdded must be text' };
    clean.dateAdded = String(value.dateAdded || '').trim();
    if (clean.dateAdded && !validDateOnly(clean.dateAdded)) return { error: 'dateAdded must be a valid date' };
  }
  if (value.alternateEmails !== undefined) {
    if (!Array.isArray(value.alternateEmails) || value.alternateEmails.length > 20) return { error: 'alternateEmails must be a list of up to 20 email addresses' };
    const addresses = [];
    for (const rawEmail of value.alternateEmails) {
      if (typeof rawEmail !== 'string') return { error: 'alternate email addresses must be text' };
      const email = rawEmail.trim();
      if (!email || sameEmail(email, clean.email) || addresses.some(existing => sameEmail(existing, email))) continue;
      if (email.length > 254 || !EMAIL_PATTERN.test(email)) return { error: `alternate email address is not valid: ${email.slice(0, 100)}` };
      addresses.push(email);
    }
    clean.alternateEmails = addresses;
  }
  if (clean.followUp && Number.isNaN(new Date(clean.followUp).getTime())) return { error: 'followUp is not a valid date-time' };
  if (value.stage !== undefined) {
    if (!STAGES.includes(value.stage)) return { error: 'stage is not valid' };
    clean.stage = value.stage;
  }
  if (value.callStatus !== undefined) {
    if (!CALLS.includes(value.callStatus)) return { error: 'callStatus is not valid' };
    clean.callStatus = value.callStatus;
  }
  return { clean };
}
function cleanCandidateInput(value, partial = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'candidate data must be an object' };
  const clean = {};
  const fields = { referenceCode: 40, name: 200, role: 200, email: 254, phone: 50, source: 200, notes: 6000, company: 200, recruiter: 200, month: 10, interviewDate: 30, interviewCompletedAt: 30, interviewStatus: 100, interviewCompletionStatus: 30, interviewMode: 100, interviewTime: 100, clientStatus: 200, contactDetails: 500, feedback: 6000, finalCall: 200, doj: 30, remarks: 6000, sharedDate: 10, shortlistedDate: 10, selectedDate: 10, offeredDate: 10, rejectedDate: 10 };
  for (const [field, max] of Object.entries(fields)) {
    if (value[field] === undefined) continue;
    if (value[field] !== null && typeof value[field] !== 'string') return { error: `${field} must be text` };
    clean[field] = String(value[field] || '').trim().slice(0, max);
  }
  if (!partial && !clean.name) return { error: 'name is required' };
  if (!partial && !clean.role) return { error: 'role is required' };
  if (clean.name !== undefined && !clean.name) return { error: 'name is required' };
  if (clean.role !== undefined && !clean.role) return { error: 'role is required' };
  if (clean.referenceCode !== undefined && clean.referenceCode && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(clean.referenceCode)) return { error: 'Unique ID can use letters, numbers, dots, underscores, and hyphens.' };
  if (clean.email && !EMAIL_PATTERN.test(clean.email)) return { error: 'email is not valid' };
  if (clean.interviewCompletedAt && !validDateOnly(clean.interviewCompletedAt)) return { error: 'Choose a valid interview completion date.' };
  if (value.stage !== undefined) {
    const stage = LEGACY_CANDIDATE_STAGES[value.stage] || value.stage;
    if (!CANDIDATE_STAGES.includes(stage)) return { error: 'stage is not valid' };
    clean.stage = stage;
  }
  if (value.statusHistory !== undefined) {
    if (!Array.isArray(value.statusHistory) || value.statusHistory.length > 100) return { error: 'status history is not valid' };
    clean.statusHistory = value.statusHistory.flatMap(entry => {
      const stage = entry && (LEGACY_CANDIDATE_STAGES[entry.stage] || entry.stage);
      const fromStage = entry && (LEGACY_CANDIDATE_STAGES[entry.fromStage] || entry.fromStage);
      return entry && CANDIDATE_STAGES.includes(stage) && typeof entry.at === 'string'
        ? [{ stage, ...(CANDIDATE_STAGES.includes(fromStage) ? { fromStage } : {}), at: entry.at, ...(typeof entry.recruiter === 'string' && entry.recruiter.trim() ? { recruiter: entry.recruiter.trim().slice(0, 200) } : {}), ...(typeof entry.company === 'string' && entry.company.trim() ? { company: entry.company.trim().slice(0, 200) } : {}) }]
        : [];
    });
  }
  if (value.imported !== undefined) clean.imported = Boolean(value.imported);
  if (value.interviews !== undefined) {
    if (!Array.isArray(value.interviews) || value.interviews.length > 500) return { error: 'interviews must be an array of at most 500 records' };
    const interviewFields = { id: 100, date: 30, completedAt: 30, company: 200, role: 200, recruiter: 200, mode: 100, time: 100, completionStatus: 30, candidateStatus: 200, clientStatus: 200, email: 254, phone: 50, contactDetails: 500, remarks: 6000, sharedDate: 30, shortlistedDate: 30, selectedDate: 30, offeredDate: 30, doj: 30, rejectedDate: 30, finalCall: 200 };
    clean.interviews = value.interviews.map(interview => Object.fromEntries(Object.entries(interviewFields).flatMap(([field, max]) => {
      if (interview?.[field] === undefined || interview[field] === null) return [];
      return [[field, String(interview[field]).trim().slice(0, max)]];
    })));
    if (clean.interviews.some(interview => interview.completionStatus && !['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No-show'].includes(interview.completionStatus))) return { error: 'Interview completion status must be Scheduled, Rescheduled, Completed, Cancelled, or No-show.' };
    if (clean.interviews.some(interview => interview.completedAt && !validDateOnly(interview.completedAt))) return { error: 'Choose a valid interview completion date.' };
  }
  if (value.interviewCompletionStatus !== undefined && value.interviewCompletionStatus && !['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No-show'].includes(clean.interviewCompletionStatus)) return { error: 'Interview completion status must be Scheduled, Rescheduled, Completed, Cancelled, or No-show.' };
  return { clean };
}
function log(db, clientId, type, note, details) {
  const client = db.clients.find(item => item.id === clientId);
  db.activities.push({ id: uid(), clientId, ...(client ? { clientName: client.name } : {}), type, note: String(note || ''), ...(details ? { details } : {}), at: now() });
}
const CLIENT_AUDIT_FIELDS = ['name', 'company', 'location', 'phone', 'email', 'alternateEmails', 'website', 'source', 'dateAdded', 'stage', 'callStatus', 'communicationStatus', 'emailShared', 'credentialsShared', 'followUp', 'notes', 'details', 'totalTurns', 'optedOut', 'lastReply'];
const CLIENT_AUDIT_LABELS = {
  name: 'Name', company: 'Company', location: 'Location', phone: 'Phone', email: 'Email',
  alternateEmails: 'Additional emails', website: 'Website', source: 'Source', dateAdded: 'Date added', stage: 'Stage', callStatus: 'Call status',
  communicationStatus: 'Communication status', emailShared: 'Email shared', credentialsShared: 'Credentials shared', followUp: 'Follow-up', notes: 'Notes', details: 'Additional details', totalTurns: 'Total turns',
  optedOut: 'Email opt-out', lastReply: 'Last reply'
};
function clientAuditSnapshot(client) {
  return Object.fromEntries(CLIENT_AUDIT_FIELDS.map(field => [
    field, field === 'emailShared' || field === 'credentialsShared'
      ? Boolean(client[field])
      : field === 'dateAdded'
        ? client.dateAdded || String(client.createdAt || '').slice(0, 10)
        : Array.isArray(client[field]) ? [...client[field]] : client[field] ?? ''
  ]));
}
function clientAuditChanges(before, after, includeEmpty = false) {
  return CLIENT_AUDIT_FIELDS.flatMap(field => {
    const previous = before?.[field];
    const current = after?.[field];
    if (JSON.stringify(previous) === JSON.stringify(current)) return [];
    if (!before && !includeEmpty && (current === '' || current === false || (Array.isArray(current) && !current.length))) return [];
    return [{ field, label: CLIENT_AUDIT_LABELS[field], ...(before ? { before: previous } : {}), ...(after ? { after: current } : {}) }];
  });
}
function stopClientSequences(db, clientId, reason) {
  let changed = false;
  for (const campaign of db.campaigns) {
    if (campaign.type !== 'sequence' || !['active', 'paused'].includes(campaign.status)) continue;
    const recipients = campaign.recipients?.filter(r => r.clientId === clientId && ['active', 'retry', 'sending', 'awaiting_outcome'].includes(r.status)) || [];
    if (!recipients.length) continue;
    recipients.forEach(recipient => { recipient.status = 'stopped'; recipient.stopReason = reason; });
    changed = true;
    if (!campaign.recipients.some(r => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(r.status))) { campaign.status = 'complete'; campaign.finishedAt = now(); campaign.nextRunAt = ''; }
  }
  return changed;
}
function applyClientUpdate(db, client, patch) {
  const before = clientAuditSnapshot(client);
  const invalidEmailAddress = client.invalidEmailAddress || '';
  const fields = [
    'name', 'company', 'location', 'phone', 'email', 'alternateEmails', 'website', 'source',
    'notes', 'details', 'totalTurns', 'followUp', 'lastReply', 'dateAdded', 'optedOut', 'communicationStatus',
    'emailShared', 'credentialsShared'
  ];
  fields.forEach(field => { if (patch[field] !== undefined) client[field] = patch[field]; });

  if (invalidEmailAddress && (patch.email !== undefined || patch.alternateEmails !== undefined)) {
    const invalidAddressStillSaved = [client.email, ...(Array.isArray(client.alternateEmails) ? client.alternateEmails : [])]
      .some(email => typeof email === 'string' && sameEmail(email, invalidEmailAddress));
    if (!invalidAddressStillSaved) client.invalidEmailAddress = '';
  }

  if (patch.communicationStatus === 'not_contacted') {
    client.emailShared = false;
  } else if (patch.emailShared === true && !patch.communicationStatus &&
      communicationStatusOf(client) === 'not_contacted') {
    client.communicationStatus = 'contacted';
  }

  if (patch.emailShared === true && !before.emailShared) {
    sendSharedEmailNotification(db, client, 'email');
  }
  if (patch.emailShared === true && (client.stage || 'new') === 'new') {
    client.stage = 'contacted';
  }
  if (patch.credentialsShared === true && !before.credentialsShared) {
    sendSharedEmailNotification(db, client, 'credentials');
  }

  if (patch.optedOut === undefined && patch.communicationStatus !== undefined && patch.communicationStatus !== 'opted_out') {
    client.optedOut = false;
  }
  if (client.communicationStatus === 'opted_out') client.optedOut = true;
  if (client.optedOut) {
    client.communicationStatus = 'opted_out';
    stopClientSequences(db, client.id, 'opted out');
  } else if (client.communicationStatus === 'not_interested') {
    stopClientSequences(db, client.id, 'not interested in communication');
  } else if (client.communicationStatus === 'replied' || client.stage === 'replied') {
    stopClientSequences(db, client.id, 'replied');
  }

  if (patch.stage && patch.stage !== client.stage) {
    log(db, client.id, 'stage', `Stage: ${client.stage} -> ${patch.stage}`);
    client.stage = patch.stage;
    if (patch.stage === 'replied') {
      client.communicationStatus = 'replied';
      stopClientSequences(db, client.id, 'replied');
    } else if (patch.stage === 'onboarded' || patch.stage === 'rejected') {
      client.followUp = '';
      stopClientSequences(db, client.id, patch.stage);
    }
  }

  if (patch.callStatus && patch.callStatus !== client.callStatus) {
    log(db, client.id, 'call', `Call status: ${patch.callStatus}`);
    client.callStatus = patch.callStatus;
    if (client.stage === 'new') client.stage = 'contacted';
    if (patch.callStatus === 'callback') {
      const dueAt = workingFollowUpIso(client.followUp || new Date(Date.now() + 864e5));
      client.followUp = dueAt;
      db.tasks.push({
        id: uid(), title: `Call back ${client.name}`, clientId: client.id, dueAt,
        priority: 'high', notes: 'Automatically created from the callback call outcome.',
        done: false, doneAt: '', createdAt: now(), updatedAt: now()
      });
      log(db, client.id, 'task', `Callback reminder created for ${dueAt}`);
    }
  }

  const changes = clientAuditChanges(before, clientAuditSnapshot(client));
  if (changes.length) log(db, client.id, 'record', 'Client record updated', { changes });
  touchUpdatedAt(client);
  return client;
}

// Migrate legacy statuses and recover interrupted campaigns during startup.
// Another CRM process may update a client or campaign while this instance is
// starting. Re-read the latest snapshot and retry the idempotent migration if
// PostgreSQL reports an optimistic concurrency conflict.
async function migrateStartupData() {
  for (let attempt = 0; attempt < 5; attempt++) {
const startupDb = await loadFresh();
let startupDataChanged = false;
const emailedClientIds = new Set(
  startupDb.activities
    .filter(activity => activity.type === 'mail' && activity.deliveryStatus !== 'simulated' && activity.clientId)
    .map(activity => activity.clientId)
);
for (const client of startupDb.clients) {
  if (client.invalidEmailAddress) {
    client.emailShared = false;
    startupDataChanged = true;
  }
  if (client.followUp) {
    const workingDate = workingFollowUpIso(client.followUp);
    if (workingDate && workingDate !== client.followUp) {
      client.followUp = workingDate;
      startupDataChanged = true;
    }
  }
  if (communicationStatusOf(client) === 'not_contacted' && isEmailShared(client)) {
    client.emailShared = false;
    startupDataChanged = true;
  }
  if (isEmailShared(client) && (client.stage || 'new') === 'new') {
    client.stage = 'contacted';
    startupDataChanged = true;
  }
  if (emailedClientIds.has(client.id) && !isEmailShared(client)) {
    client.emailShared = true;
    if ((client.stage || 'new') === 'new') client.stage = 'contacted';
    startupDataChanged = true;
  }
  if (client.callStatus === 'email_shared') {
    client.emailShared = true;
    client.callStatus = 'not_called';
    startupDataChanged = true;
  } else if (client.callStatus === 'credentials_shared') {
    client.credentialsShared = true;
    client.callStatus = 'not_called';
    startupDataChanged = true;
  }
}
for (const campaign of startupDb.campaigns) {
  if (campaign.type === 'sequence') {
    for (const recipient of campaign.recipients || []) {
      for (const field of ['runAt', 'retryAt']) {
        if (!recipient[field]) continue;
        const workingDate = workingFollowUpIso(recipient[field]);
        if (workingDate && workingDate !== recipient[field]) {
          recipient[field] = workingDate;
          startupDataChanged = true;
        }
      }
    }
    updateSequenceNextRun(campaign);
  }
  const isLegacySequence = campaign.type === 'sequence' &&
    Array.isArray(campaign.steps) &&
    campaign.steps.length === LEGACY_SEQUENCE_DAYS.length &&
    campaign.steps.every((step, index) => step.day === LEGACY_SEQUENCE_DAYS[index]);
  if (isLegacySequence) {
    campaign.steps = campaign.steps.map((step, index) => ({ ...step, day: PREVIOUS_SEQUENCE_DAYS[index] }));
    if (['active', 'paused'].includes(campaign.status)) {
      for (const recipient of campaign.recipients || []) {
        const nextStep = recipient.nextStep;
        const oldRunAt = recipient.runAt && new Date(recipient.runAt).getTime();
        if (recipient.status !== 'active' || !Number.isInteger(nextStep) || nextStep < 1 || nextStep >= PREVIOUS_SEQUENCE_DAYS.length || !Number.isFinite(oldRunAt)) continue;
        const previousSentAt = oldRunAt - (LEGACY_SEQUENCE_DAYS[nextStep] - LEGACY_SEQUENCE_DAYS[nextStep - 1]) * 864e5;
        recipient.runAt = workingFollowUpIso(new Date(previousSentAt + (PREVIOUS_SEQUENCE_DAYS[nextStep] - PREVIOUS_SEQUENCE_DAYS[nextStep - 1]) * 864e5));
      }
      updateSequenceNextRun(campaign);
    }
    campaign.updatedAt = now();
    startupDataChanged = true;
  }
  const isPreviousSequence = campaign.type === 'sequence' &&
    Array.isArray(campaign.steps) &&
    campaign.steps.length === PREVIOUS_SEQUENCE_DAYS.length &&
    campaign.steps.every((step, index) => step.day === PREVIOUS_SEQUENCE_DAYS[index]);
  if (isPreviousSequence) {
    campaign.steps = campaign.steps.map((step, index) => ({ ...step, day: SEQUENCE_DAYS[index] }));
    if (campaign.status === 'active') {
      for (const recipient of campaign.recipients || []) {
        const nextStep = recipient.nextStep;
        const oldRunAt = recipient.runAt && new Date(recipient.runAt).getTime();
        if (recipient.status !== 'active' || !Number.isInteger(nextStep) || nextStep < 0 || nextStep >= SEQUENCE_DAYS.length) continue;
        if (nextStep === 0) {
          recipient.runAt = now();
        } else if (Number.isFinite(oldRunAt)) {
          const previousSentAt = oldRunAt - (PREVIOUS_SEQUENCE_DAYS[nextStep] - PREVIOUS_SEQUENCE_DAYS[nextStep - 1]) * 864e5;
          recipient.runAt = workingFollowUpIso(new Date(previousSentAt + (SEQUENCE_DAYS[nextStep] - SEQUENCE_DAYS[nextStep - 1]) * 864e5));
        }
      }
      updateSequenceNextRun(campaign);
    }
    campaign.updatedAt = now();
    startupDataChanged = true;
  }
  if (campaign.status === 'sending') {
    campaign.status = 'interrupted';
    if (campaign.recipients) {
      campaign.recipients.forEach(recipient => {
        if (recipient.status === 'sending') recipient.status = 'pending';
      });
    }
    campaign.finishedAt = now();
    startupDataChanged = true;
  }
  if (campaign.type === 'sequence' && campaign.recipients?.some(r => r.status === 'sending')) {
    // The remote mail server may or may not have accepted the in-flight message
    // before the process stopped. Hold for review instead of risking a duplicate.
    campaign.status = 'paused';
    campaign.recipients.forEach(r => { if (r.status === 'sending') { r.status = 'review'; r.stopReason = 'delivery uncertain after restart'; } });
    campaign.updatedAt = now(); startupDataChanged = true;
  }
}
if (!startupDataChanged) return;
try {
  save(startupDb);
  if (usingPostgres) await flush(database);
  return;
} catch (error) {
  if (error?.code !== 'CRM_CONCURRENT_UPDATE' || attempt === 4) throw error;
  await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
}
  }
}
await migrateStartupData();

app.get('/api/backup', asyncRoute(async (req, res) => {
  let backupFile = '';
  try {
    const date = new Date().toISOString().slice(0, 10);
    if (!usingPostgres) {
      backupFile = `${DB_FILE}.backup-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
      await sqliteBackup(database, backupFile);
      const contents = fs.readFileSync(backupFile);
      res.set({ 'Content-Type': 'application/vnd.sqlite3', 'Content-Disposition': `attachment; filename="company-crm-${date}.sqlite"`, 'Cache-Control': 'no-store' });
      return res.send(contents);
    }
    await flush(database);
    const contents = JSON.stringify({ exportedAt: new Date().toISOString(), format: 'right-head-crm-json-v1', data: load() }, null, 2);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="right-head-crm-${date}.json"`, 'Cache-Control': 'no-store' });
    return res.send(contents);
  } catch (error) {
    console.error('CRM backup failed:', error.message);
    if (!res.headersSent) res.status(500).json({ error: 'Could not create the CRM backup.' });
  } finally {
    if (backupFile) try { fs.rmSync(backupFile, { force: true }); } catch (error) { console.error('CRM temporary backup cleanup failed:', error.message); }
  }
}));

function assignTaReferenceCodes(db) {
  let changed = false;
  for (const [collection, prefix] of [['taRecruiters', 'RH-R'], ['candidates', 'RH-C']]) {
    const records = Array.isArray(db[collection]) ? db[collection] : (db[collection] = []);
    const used = new Set();
    let sequence = 0;
    for (const record of records) {
      const code = String(record.referenceCode || '');
      const match = code.match(new RegExp(`^${prefix}(\\d+)$`));
      if (code && /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(code) && !used.has(code.toLocaleLowerCase())) {
        used.add(code.toLocaleLowerCase());
        if (match) sequence = Math.max(sequence, Number(match[1]) || 0);
      } else if (code) {
        record.referenceCode = '';
        changed = true;
      }
    }
    for (const record of records) {
      if (record.referenceCode) continue;
      let code;
      do { sequence++; code = `${prefix}${String(sequence).padStart(4, '0')}`; } while (used.has(code.toLocaleLowerCase()));
      record.referenceCode = code;
      used.add(code.toLocaleLowerCase());
      changed = true;
    }
  }
  return changed;
}

app.get('/api/candidates', asyncRoute(async (req, res) => {
  const db = await loadFresh(['candidates', 'taRecruiters']), candidates = db.candidates;
  const account = recruiterOnly(req, res, db); if (account === false) return;
  let migrated = assignTaReferenceCodes(db);
  for (const candidate of candidates) {
    if (LEGACY_CANDIDATE_STAGES[candidate.stage]) { candidate.stage = LEGACY_CANDIDATE_STAGES[candidate.stage]; migrated = true; }
    for (const event of candidate.statusHistory || []) if (LEGACY_CANDIDATE_STAGES[event.stage]) { event.stage = LEGACY_CANDIDATE_STAGES[event.stage]; migrated = true; }
    const outcome = latestFinalInterviewOutcome(candidate);
    if (outcome) {
      let outcomeChanged = false;
      for (const field of ['candidateStatus', 'clientStatus', 'finalCall']) {
        if (outcome.interview[field] !== undefined && candidate[field === 'candidateStatus' ? 'interviewStatus' : field] !== outcome.interview[field]) {
          candidate[field === 'candidateStatus' ? 'interviewStatus' : field] = outcome.interview[field];
          outcomeChanged = true;
        }
      }
      if (outcome.stage !== candidate.stage) {
        const at = now();
        candidate.statusHistory ||= [];
        const currentRank = candidateStageRank(outcome.stage);
        candidate.statusHistory = candidate.statusHistory.map(event => !event.supersededAt && candidateStageRank(event.stage) > currentRank
          ? { ...event, supersededAt: at }
          : event);
        candidate.statusHistory.push({
          fromStage: candidate.stage, stage: outcome.stage, at,
          ...(outcome.interview.recruiter || candidate.recruiter ? { recruiter: outcome.interview.recruiter || candidate.recruiter } : {}),
          ...(outcome.interview.company || candidate.company ? { company: outcome.interview.company || candidate.company } : {})
        });
        candidate.statusHistory = candidate.statusHistory.slice(-100);
        candidate.stage = outcome.stage;
        outcomeChanged = true;
      }
      if (outcomeChanged) {
        candidate.updatedAt = now();
        migrated = true;
      }
    }
  }
  if (migrated) { save(db); await flush(database); }
  const visible = account ? candidates.filter(row => recruiterOwns(row, account.name)) : candidates;
  res.json(visible.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))));
}));

app.post('/api/candidates', asyncRoute(async (req, res) => {
  const db = load();
  const account = recruiterOnly(req, res, db); if (account === false) return;
  const result = cleanCandidateInput(account ? { ...req.body, recruiter: account.name } : req.body);
  if (result.error) return res.status(400).json({ error: result.error });
  if (result.clean.referenceCode && db.candidates.some(item => String(item.referenceCode || '').toLocaleLowerCase() === result.clean.referenceCode.toLocaleLowerCase())) return res.status(409).json({ error: 'That Unique ID is already assigned to another candidate.' });
  const codesAssigned = assignTaReferenceCodes(db);
  const incomingEmail = String(result.clean.email || '').trim().toLocaleLowerCase();
  const incomingPhone = String(result.clean.phone || '').replace(/\D/g, '').slice(-10);
  const normalizeCandidateText = value => String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const duplicate = db.candidates.find(item =>
    (incomingEmail && String(item.email || '').trim().toLocaleLowerCase() === incomingEmail) ||
    (incomingPhone.length >= 10 && String(item.phone || '').replace(/\D/g, '').slice(-10) === incomingPhone) ||
    (!incomingEmail && incomingPhone.length < 10 && !item.email && String(item.phone || '').replace(/\D/g, '').length < 10 &&
      normalizeCandidateText(item.name) === normalizeCandidateText(result.clean.name) && normalizeCandidateText(item.role) === normalizeCandidateText(result.clean.role))
  );
  if (duplicate) {
    if (req.body?.addInterviewRound === true) {
      duplicate.interviews ||= [];
      if (duplicate.interviews.length >= 500) return res.status(400).json({ error: 'A candidate can have at most 500 interview rounds.' });
      const round = {
        id: uid(),
        date: result.clean.interviewDate || '',
        completedAt: result.clean.interviewCompletedAt || '',
        completionStatus: result.clean.interviewCompletionStatus || '',
        mode: result.clean.interviewMode || '',
        time: result.clean.interviewTime || '',
        candidateStatus: result.clean.interviewStatus || '',
        clientStatus: result.clean.clientStatus || '',
        contactDetails: result.clean.contactDetails || '',
        email: result.clean.email || '',
        phone: result.clean.phone || '',
        recruiter: account ? account.name : result.clean.recruiter || duplicate.recruiter || '',
        company: result.clean.company || duplicate.company || '',
        role: result.clean.role || duplicate.role || '',
        remarks: result.clean.remarks || result.clean.feedback || ''
      };
      duplicate.interviews.push(round);
      if (result.clean.role) duplicate.role = result.clean.role;
      if (result.clean.company) duplicate.company = result.clean.company;
      if (result.clean.recruiter) duplicate.recruiter = result.clean.recruiter;
      if (result.clean.stage && result.clean.stage !== duplicate.stage) {
        duplicate.statusHistory ||= [];
        duplicate.statusHistory.push({ fromStage: duplicate.stage, stage: result.clean.stage, at: now(), ...(duplicate.recruiter ? { recruiter: duplicate.recruiter } : {}), ...(duplicate.company ? { company: duplicate.company } : {}) });
        duplicate.statusHistory = duplicate.statusHistory.slice(-100);
        duplicate.stage = result.clean.stage;
      }
      duplicate.updatedAt = now();
      save(db);
      await flush(database);
      return res.json(duplicate);
    }
    if (codesAssigned) { save(db); await flush(database); }
    return res.status(409).json({ error: `This candidate already exists as ${duplicate.referenceCode || duplicate.name}. Open that record to update their details.` });
  }
  if (account) (result.clean.interviews || []).forEach(interview => { interview.recruiter = account.name; });
  const candidate = {
    id: uid(),
    ...result.clean,
    stage: result.clean.stage || 'Screening',
    createdAt: now(),
    updatedAt: now(),
    ...(Array.isArray(result.clean.interviews) ? { interviews: result.clean.interviews.map(interview => ({ ...interview, id: interview.id || uid() })) } : {}),
    statusHistory: [{ stage: result.clean.stage || 'Screening', at: now(), ...(result.clean.recruiter ? { recruiter: result.clean.recruiter } : {}), ...(result.clean.company ? { company: result.clean.company } : {}) }]
  };
  db.candidates.push(candidate);
  assignTaReferenceCodes(db);
  save(db);
  await flush(database);
  res.json(candidate);
}));

app.post('/api/candidates/import', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  let referenceCodesAdded = assignTaReferenceCodes(db);
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || rows.length > 5000) return res.status(400).json({ error: 'Import between 1 and 5000 previewed rows at a time.' });
  const result = { rows: rows.length, candidatesCreated: 0, interviewsAdded: 0, duplicatesSkipped: 0, duplicateDetailsMerged: 0, invalidSkipped: 0 };
  const norm = value => String(value || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  const fingerprint = interview => {
    const identity = [interview.date, interview.company, interview.role, interview.recruiter, interview.mode, interview.time].map(norm);
    return (identity.some(Boolean) ? identity : [interview.candidateStatus, interview.clientStatus, interview.email, interview.phone, interview.contactDetails, interview.remarks].map(norm)).join('|');
  };
  const addReliableStatusDates = (record, interview, recruiter) => {
    const statusDates = [
      { stage: 'Shortlisted', at: interview.shortlistedDate },
      { stage: 'Selected', at: interview.selectedDate },
      { stage: 'Offer', at: interview.offeredDate },
      { stage: 'Joined', at: interview.doj },
      { stage: 'Rejected', at: interview.rejectedDate }
    ];
    record.statusHistory ||= [];
    let changed = false;
    for (const event of statusDates) if (event.at && !record.statusHistory.some(item => item.stage === event.stage && String(item.at).slice(0, 10) === event.at.slice(0, 10) && norm(item.recruiter || record.recruiter) === norm(recruiter || record.recruiter) && norm(item.company) === norm(interview.company || record.company))) {
      record.statusHistory.push({ stage: event.stage, at: `${event.at.slice(0, 10)}T12:00:00.000Z`, ...(recruiter ? { recruiter } : {}), ...(interview.company || record.company ? { company: interview.company || record.company } : {}) });
      changed = true;
    }
    return changed;
  };
  for (const source of rows) {
    const raw = source && typeof source === 'object' ? source : {};
    const interview = raw.interview && typeof raw.interview === 'object' ? raw.interview : {};
    const fields = { name: raw.name, company: raw.company || '', recruiter: account ? account.name : (raw.recruiter || ''), email: raw.email || '', phone: raw.phone || '', month: raw.month || '', stage: candidateImportStage(raw.stage), imported: true, sharedDate: interview.sharedDate || '', shortlistedDate: interview.shortlistedDate || '', selectedDate: interview.selectedDate || '', offeredDate: interview.offeredDate || '', doj: interview.doj || '', rejectedDate: interview.rejectedDate || '', finalCall: interview.finalCall || '' };
    if (raw.role) fields.role = raw.role;
    const checked = cleanCandidateInput(fields, true);
    const cleanInterview = cleanCandidateInput({ interviews: [account ? { ...interview, recruiter: account.name } : interview] }, true);
    if (checked.error || cleanInterview.error || !checked.clean.name) { result.invalidSkipped++; continue; }
    const clean = checked.clean;
    const matchingRecord = db.candidates.find(item => {
      if (clean.email) return norm(item.email) === norm(clean.email);
      if (clean.phone) return norm(item.phone).replace(/\D/g, '').slice(-10) === norm(clean.phone).replace(/\D/g, '').slice(-10);
      return norm(item.name) === norm(clean.name) && norm(item.role) === norm(clean.role);
    });
    if (account && matchingRecord && !recruiterOwns(matchingRecord, account.name)) { result.invalidSkipped++; continue; }
    const candidate = matchingRecord;
    const incomingInterview = cleanInterview.clean.interviews[0];
    const record = candidate || {
      id: uid(), name: clean.name, role: clean.role || '', company: clean.company || '', recruiter: clean.recruiter || '', email: clean.email || '', phone: clean.phone || '', month: clean.month || '', stage: clean.stage,
      imported: true, createdAt: now(), updatedAt: now(), statusHistory: [], interviews: []
    };
    const currentInterviews = record.interviews || [];
    const legacyInterview = record.interviewDate || record.company || record.role || record.interviewStatus || record.feedback ? [{ date: record.interviewDate, company: record.company, role: record.role, recruiter: record.recruiter, mode: record.interviewMode, time: record.interviewTime, candidateStatus: record.interviewStatus, clientStatus: record.clientStatus, email: record.email, phone: record.phone, contactDetails: record.contactDetails, remarks: record.remarks || record.feedback }] : [];
    const key = fingerprint(incomingInterview);
    const matchingInterview = currentInterviews.find(item => fingerprint(item) === key);
    const matchingLegacy = !matchingInterview && legacyInterview.some(item => fingerprint(item) === key);
    if (matchingInterview || matchingLegacy) {
      result.duplicatesSkipped++;
      let enriched = false;
      if (matchingInterview) {
        for (const [field, value] of Object.entries(incomingInterview)) if (value && !matchingInterview[field]) { matchingInterview[field] = value; enriched = true; }
      }
      const candidateFields = { sharedDate: incomingInterview.sharedDate, shortlistedDate: incomingInterview.shortlistedDate, selectedDate: incomingInterview.selectedDate, offeredDate: incomingInterview.offeredDate, doj: incomingInterview.doj, rejectedDate: incomingInterview.rejectedDate, finalCall: incomingInterview.finalCall };
      for (const [field, value] of Object.entries(candidateFields)) if (value && !record[field]) { record[field] = value; enriched = true; }
      if (clean.stage !== 'Screening' && record.stage !== clean.stage) { record.stage = clean.stage; enriched = true; }
      if (!record.month && clean.month) { record.month = clean.month; enriched = true; }
      if (matchingLegacy) {
        for (const [field, value] of Object.entries({ interviewMode: incomingInterview.mode, interviewTime: incomingInterview.time, interviewStatus: incomingInterview.candidateStatus, clientStatus: incomingInterview.clientStatus, contactDetails: incomingInterview.contactDetails, remarks: incomingInterview.remarks })) if (value && !record[field]) { record[field] = value; enriched = true; }
      }
      if (!record.recruiter && (incomingInterview.recruiter || clean.recruiter)) { record.recruiter = incomingInterview.recruiter || clean.recruiter; enriched = true; }
      if (addReliableStatusDates(record, incomingInterview, incomingInterview.recruiter || clean.recruiter || record.recruiter)) enriched = true;
      if (enriched) { record.updatedAt = now(); result.duplicateDetailsMerged++; }
      continue;
    }
    if (currentInterviews.length >= 500) { result.invalidSkipped++; continue; }
    if (!candidate) { db.candidates.push(record); result.candidatesCreated++; }
    for (const field of ['role', 'company', 'recruiter', 'email', 'phone']) if (!record[field] && clean[field]) record[field] = clean[field];
    if (!record.month && clean.month) record.month = clean.month;
    if (clean.stage !== 'Screening') record.stage = clean.stage;
    if (incomingInterview.sharedDate && !record.sharedDate) record.sharedDate = incomingInterview.sharedDate;
    if (incomingInterview.shortlistedDate && !record.shortlistedDate) record.shortlistedDate = incomingInterview.shortlistedDate;
    if (incomingInterview.offeredDate && !record.offeredDate) record.offeredDate = incomingInterview.offeredDate;
    if (incomingInterview.selectedDate && !record.selectedDate) record.selectedDate = incomingInterview.selectedDate;
    if (incomingInterview.doj && !record.doj) record.doj = incomingInterview.doj;
    if (incomingInterview.rejectedDate && !record.rejectedDate) record.rejectedDate = incomingInterview.rejectedDate;
    if (incomingInterview.finalCall && !record.finalCall) record.finalCall = incomingInterview.finalCall;
    record.interviews = currentInterviews;
    if (!incomingInterview.id) incomingInterview.id = uid();
    record.interviews.push(incomingInterview);
    addReliableStatusDates(record, incomingInterview, incomingInterview.recruiter || clean.recruiter || record.recruiter);
    record.updatedAt = now();
    result.interviewsAdded++;
  }
  referenceCodesAdded = assignTaReferenceCodes(db) || referenceCodesAdded;
  if (result.candidatesCreated || result.interviewsAdded || result.duplicateDetailsMerged || referenceCodesAdded) { save(db); await flush(database); }
  res.json(result);
}));

app.put('/api/candidates/:id', asyncRoute(async (req, res) => {
  const db = await loadFresh(['candidates', 'taRecruiters']);
  const candidate = db.candidates.find(item => item.id === req.params.id);
  if (!candidate) return res.status(404).json({ error: 'not found' });
  const account = recruiterOnly(req, res, db); if (account === false) return;
  if (account && !recruiterOwns(candidate, account.name)) return res.status(404).json({ error: 'not found' });
  const result = cleanCandidateInput(account ? { ...req.body, recruiter: account.name } : req.body, true);
  if (result.error) return res.status(400).json({ error: result.error });
  if (!Object.keys(result.clean).length) return res.status(400).json({ error: 'candidate changes are required' });
  if (result.clean.referenceCode && db.candidates.some(item => item.id !== candidate.id && String(item.referenceCode || '').toLocaleLowerCase() === result.clean.referenceCode.toLocaleLowerCase())) return res.status(409).json({ error: 'That Unique ID is already assigned to another candidate.' });
  if (req.body?.clearInterviewData === true) {
    result.clean.interviews = [];
    result.clean.interviewDate = '';
    result.clean.interviewCompletedAt = '';
    result.clean.interviewCompletionStatus = '';
    result.clean.interviewMode = '';
    result.clean.interviewTime = '';
    result.clean.interviewStatus = '';
    result.clean.clientStatus = '';
    result.clean.feedback = '';
  }
  if (Array.isArray(result.clean.interviews)) {
    const previous = candidate.interviews || [];
    const usedIds = new Set();
    result.clean.interviews = result.clean.interviews.map((interview, index) => {
      const existingInterview = (interview.id && previous.find(item => item.id === interview.id)) || (!interview.id && previous[index]);
      const existingId = existingInterview?.id;
      const id = existingId && !usedIds.has(existingId) ? existingId : uid();
      usedIds.add(id);
      return { ...interview, ...(account ? { recruiter: existingInterview?.recruiter || account.name } : {}), id };
    });
    const stageWasExplicitlyChanged = result.clean.stage !== undefined && result.clean.stage !== candidate.stage;
    if (!stageWasExplicitlyChanged) {
      const latestOutcome = result.clean.interviews.map((interview, index) => ({
        interview,
        index,
        date: dateOnly(interview.date || candidate.interviewDate),
        stage: candidateStageFromInterviewStatus(interview.candidateStatus)
          || candidateStageFromInterviewStatus(interview.clientStatus)
          || candidateStageFromInterviewStatus(interview.finalCall)
      })).filter(item => item.stage)
        .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)
        .at(-1);
      if (latestOutcome) {
        result.clean.stage = latestOutcome.stage;
        if (latestOutcome.interview.candidateStatus !== undefined) result.clean.interviewStatus = latestOutcome.interview.candidateStatus;
        if (latestOutcome.interview.clientStatus !== undefined) result.clean.clientStatus = latestOutcome.interview.clientStatus;
        if (latestOutcome.interview.finalCall !== undefined) result.clean.finalCall = latestOutcome.interview.finalCall;
      }
    }
    // Remember every interview-round status change in the tracker, even when
    // the mapped candidate stage does not change (for example shortlisted
    // from TI, then PI, then back to TI). The save date is the tracker event date.
    result.clean.trackerRounds = result.clean.interviews.flatMap(interview => {
      const existing = previous.find(item => item.id === interview.id) || null;
      const previousStatus = [existing?.candidateStatus, existing?.clientStatus, existing?.finalCall].filter(Boolean).map(value => String(value).trim()).join(' / ');
      const nextStatus = [interview.candidateStatus, interview.clientStatus, interview.finalCall].filter(Boolean).map(value => String(value).trim()).join(' / ');
      if (!nextStatus || previousStatus === nextStatus) return [];
      return [{ interview, previousStatus, nextStatus }];
    });
  }
  const trackerRounds = result.clean.trackerRounds || [];
  const eventExtras = round => ({
    ...(round.interview?.company || candidate.company ? { company: round.interview?.company || candidate.company } : {}),
    ...(round.interview?.role || candidate.role ? { role: round.interview?.role || candidate.role } : {}),
    ...(round.interview?.recruiter || candidate.recruiter ? { recruiter: round.interview?.recruiter || candidate.recruiter } : {})
  });
  // Recruitment Tracker measures when the status was changed. Using the
  // interview's original scheduled date made a status updated today disappear
  // from the current weekly/monthly tracker and date-filtered Offered view.
  const statusUpdatedAt = now();
  const roundEvent = (round, stage) => ({
    fromStage: stageChanged && round === latestStageRound ? candidate.stage : round.previousStatus,
    stage,
    at: statusUpdatedAt,
    candidateStatus: round.nextStatus,
    ...eventExtras(round)
  });
  const stageChanged = result.clean.stage && result.clean.stage !== candidate.stage;
  const latestStageRound = stageChanged ? [...trackerRounds].reverse().find(round => candidateStageFromInterviewStatus(round.nextStatus) === result.clean.stage) : null;
  let history = [...(candidate.statusHistory || [])];
  if (stageChanged) {
    // When an interview status is corrected back to an earlier stage, retire
    // later outcome events so Offered/Joined reports follow the current status.
    const currentRank = candidateStageRank(result.clean.stage);
    history = history.map(event => !event.supersededAt && candidateStageRank(event.stage) > currentRank
      ? { ...event, supersededAt: statusUpdatedAt }
      : event);
    if (latestStageRound) history.push(roundEvent(latestStageRound, result.clean.stage));
    else {
      const eventRecruiter = result.clean.recruiter || candidate.recruiter;
      const company = result.clean.company || candidate.company;
      history.push({ fromStage: candidate.stage, stage: result.clean.stage, at: statusUpdatedAt, ...(eventRecruiter ? { recruiter: eventRecruiter } : {}), ...(company ? { company } : {}) });
    }
  }
  // Round transitions that do not change the mapped stage (for example
  // shortlisted from TI, then PI, then back to TI) still get their own dated
  // tracker events so the tracker keeps the full TI -> PI -> TI trail.
  for (const round of trackerRounds) {
    if (stageChanged && round === latestStageRound) continue;
    history.push(roundEvent(round, round.nextStatus));
  }
  if (stageChanged || trackerRounds.length) result.clean.statusHistory = history.slice(-100);
  delete result.clean.trackerRounds;
  Object.assign(candidate, result.clean, { updatedAt: now() });
  saveTalentCollections(db, ['candidates']);
  await flushTalentDatabase();
  res.json(candidate);
}));

app.delete('/api/candidates', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000) return res.status(400).json({ error: 'Select between 1 and 5000 candidates to delete.' });
  const uniqueIds = [...new Set(ids.filter(id => typeof id === 'string' && id.length <= 100))];
  if (!uniqueIds.length) return res.status(400).json({ error: 'No valid candidate IDs were provided.' });
  const selected = new Set(uniqueIds), releaseImportLock = await acquireTalentImportLock();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const db = await loadTalentFresh(), account = recruiterOnly(req, res, db); if (account === false) return;
        if (account && uniqueIds.some(id => { const candidate = db.candidates.find(row => row.id === id); return candidate && !recruiterOwns(candidate, account.name); })) return res.status(404).json({ error: 'One or more selected candidates were not found.' });
        const before = db.candidates.length;
        db.candidates = db.candidates.filter(candidate => !selected.has(candidate.id));
        const deleted = before - db.candidates.length;
        if (!deleted) return res.status(404).json({ error: 'No selected candidates were found.' });
        saveTalentCollections(db, ['candidates']);
        await flushTalentDatabase();
        return res.json({ ok: true, deleted });
      } catch (error) {
        if (error.code === 'CRM_CONCURRENT_UPDATE' && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  } finally { await releaseImportLock(); }
}));

app.post('/api/candidates/bulk-interview-update', asyncRoute(async (req, res) => {
  const updates = req.body?.updates;
  if (!Array.isArray(updates) || !updates.length || updates.length > 5000) return res.status(400).json({ error: 'Select between 1 and 5000 candidates to update.' });
  const db = await loadFresh(['candidates', 'taRecruiters']), account = recruiterOnly(req, res, db); if (account === false) return;
  const seenCandidates = new Set(), prepared = [];
  let totalRounds = 0;
  for (const update of updates) {
    if (!update || typeof update.id !== 'string' || !update.id || update.id.length > 100 || seenCandidates.has(update.id)) return res.status(400).json({ error: 'Candidate updates must have unique, valid IDs.' });
    if (!Array.isArray(update.rounds) || !update.rounds.length || update.rounds.length > 500) return res.status(400).json({ error: 'Each candidate update must include between 1 and 500 interview rounds.' });
    seenCandidates.add(update.id);
    totalRounds += update.rounds.length;
    if (totalRounds > 5000) return res.status(400).json({ error: 'Update no more than 5000 interview rounds at a time.' });
    const candidate = db.candidates.find(row => row.id === update.id);
    if (!candidate || (account && !recruiterOwns(candidate, account.name))) return res.status(404).json({ error: 'One or more selected candidates were not found.' });
    const legacy = {
      date: candidate.interviewDate, company: candidate.company, role: candidate.role, recruiter: candidate.recruiter,
      mode: candidate.interviewMode, time: candidate.interviewTime, candidateStatus: candidate.interviewStatus,
      clientStatus: candidate.clientStatus, email: candidate.email, phone: candidate.phone,
      contactDetails: candidate.contactDetails, remarks: candidate.remarks || candidate.feedback,
      completionStatus: candidate.interviewCompletionStatus,
      ...(candidate.interviewCompletedAt !== undefined ? { completedAt: candidate.interviewCompletedAt } : {})
    };
    const hasLegacyInterview = candidate.stage === 'Interview'
      || [legacy.date, legacy.mode, legacy.time, legacy.candidateStatus, legacy.clientStatus, legacy.completionStatus, legacy.completedAt, legacy.remarks].some(Boolean);
    const interviews = candidate.interviews?.length ? candidate.interviews : hasLegacyInterview ? [legacy] : [];
    const seenIndexes = new Set();
    const rounds = [];
    for (const round of update.rounds) {
      if (!round || !Number.isInteger(round.index) || round.index < 0 || round.index >= interviews.length || seenIndexes.has(round.index)) return res.status(400).json({ error: 'One or more selected interview rounds are no longer available. Refresh and try again.' });
      if (!Object.prototype.hasOwnProperty.call(round, 'completionStatus') && !Object.prototype.hasOwnProperty.call(round, 'completedAt')) return res.status(400).json({ error: 'Each interview round needs a completion status or actual date update.' });
      const completionStatus = round.completionStatus;
      if (completionStatus !== undefined && (typeof completionStatus !== 'string' || completionStatus.length > 30 || (completionStatus && !['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No-show'].includes(completionStatus)))) return res.status(400).json({ error: 'Interview completion status must be Scheduled, Rescheduled, Completed, Cancelled, or No-show.' });
      if (round.completedAt !== undefined && (typeof round.completedAt !== 'string' || round.completedAt.length > 30 || (round.completedAt && !validDateOnly(round.completedAt)))) return res.status(400).json({ error: 'Choose a valid interview completion date.' });
      seenIndexes.add(round.index);
      rounds.push({ index: round.index, ...(round.completionStatus !== undefined ? { completionStatus: round.completionStatus } : {}), ...(round.completedAt !== undefined ? { completedAt: round.completedAt } : {}) });
    }
    prepared.push({ candidate, interviews: interviews.map(interview => ({ ...interview })), rounds });
  }
  const timestamp = now();
  for (const update of prepared) {
    for (const round of update.rounds) {
      Object.assign(update.interviews[round.index], Object.fromEntries(Object.entries(round).filter(([field]) => field !== 'index')));
    }
    update.candidate.interviews = update.interviews;
    update.candidate.updatedAt = timestamp;
  }
  saveTalentCollections(db, ['candidates']);
  await flushTalentDatabase();
  res.json({ updatedCandidates: prepared.length, updatedRounds: totalRounds });
}));

app.post('/api/candidates/bulk-update', asyncRoute(async (req, res) => {
  const ids = req.body?.ids, stage = req.body?.stage;
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 5000 candidates to update.' });
  if (!CANDIDATE_STAGES.includes(stage)) return res.status(400).json({ error: 'Choose a valid candidate status.' });
  const db = await loadFresh(['candidates', 'taRecruiters']), account = recruiterOnly(req, res, db); if (account === false) return;
  if (account && ids.some(id => { const candidate = db.candidates.find(row => row.id === id); return candidate && !recruiterOwns(candidate, account.name); })) return res.status(404).json({ error: 'One or more selected candidates were not found.' });
  const selected = new Set(ids), timestamp = now(); let updated = 0;
  for (const candidate of db.candidates) if (selected.has(candidate.id) && candidate.stage !== stage) {
    candidate.statusHistory ||= [];
    candidate.statusHistory.push({ fromStage: candidate.stage, stage, at: timestamp, ...(candidate.recruiter ? { recruiter: candidate.recruiter } : {}), ...(candidate.company ? { company: candidate.company } : {}) });
    candidate.statusHistory = candidate.statusHistory.slice(-100);
    candidate.stage = stage; candidate.updatedAt = timestamp; updated++;
  }
  if (updated) { saveTalentCollections(db, ['candidates']); await flushTalentDatabase(); }
  res.json({ updated });
}));
app.delete('/api/candidates/:id', asyncRoute(async (req, res) => {
  const db = await loadFresh(['candidates', 'taRecruiters']), account = recruiterOnly(req, res, db); if (account === false) return;
  if (account && !db.candidates.some(row => row.id === req.params.id && recruiterOwns(row, account.name))) return res.status(404).json({ error: 'not found' });
  const remaining = db.candidates.filter(item => item.id !== req.params.id);
  if (remaining.length === db.candidates.length) return res.status(404).json({ error: 'not found' });
  db.candidates = remaining;
  saveTalentCollections(db, ['candidates']);
  await flushTalentDatabase();
  res.json({ ok: true });
}));

app.post('/api/candidates/:id/merge', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  const keeper = db.candidates.find(row => row.id === req.params.id);
  const sourceIds = req.body?.sourceIds;
  if (!keeper) return res.status(404).json({ error: 'The candidate to keep was not found.' });
  if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > 100 || sourceIds.includes(keeper.id) || sourceIds.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Choose at least one other candidate to combine.' });
  const uniqueSourceIds = [...new Set(sourceIds)];
  const sources = uniqueSourceIds.map(id => db.candidates.find(row => row.id === id));
  if (sources.some(row => !row) || (account && [keeper, ...sources].some(row => !recruiterOwns(row, account.name)))) return res.status(404).json({ error: 'One or more selected candidates were not found.' });
  const allRecords = [keeper, ...sources];
  for (const field of ['name', 'role', 'email', 'phone', 'source', 'notes', 'company', 'recruiter', 'month', 'interviewDate', 'interviewCompletedAt', 'interviewStatus', 'interviewCompletionStatus', 'interviewMode', 'interviewTime', 'clientStatus', 'contactDetails', 'feedback', 'finalCall', 'doj', 'remarks', 'sharedDate', 'shortlistedDate', 'selectedDate', 'offeredDate', 'rejectedDate']) {
    if (!String(keeper[field] || '').trim()) keeper[field] = allRecords.find(row => String(row[field] || '').trim())?.[field] || '';
  }
  const seenInterviewIds = new Set();
  keeper.interviews = allRecords.flatMap(row => Array.isArray(row.interviews) && row.interviews.length ? row.interviews : (row.interviewDate || row.interviewStatus ? [{ date: row.interviewDate, completedAt: row.interviewCompletedAt, completionStatus: row.interviewCompletionStatus, mode: row.interviewMode, time: row.interviewTime, candidateStatus: row.interviewStatus, clientStatus: row.clientStatus, company: row.company, role: row.role, recruiter: row.recruiter, email: row.email, phone: row.phone, contactDetails: row.contactDetails, remarks: row.remarks }] : []))
    .map(interview => ({ ...interview, id: interview.id || uid() }))
    .filter(interview => { if (seenInterviewIds.has(interview.id)) interview.id = uid(); seenInterviewIds.add(interview.id); return true; })
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  keeper.statusHistory = allRecords.flatMap(row => row.statusHistory || []).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  keeper.imported = allRecords.some(row => row.imported);
  keeper.createdAt = allRecords.map(row => row.createdAt).filter(Boolean).sort()[0] || keeper.createdAt;
  keeper.updatedAt = now();
  const removed = new Set(uniqueSourceIds);
  db.candidates = db.candidates.filter(row => !removed.has(row.id));
  save(db); await flush(database);
  res.json({ candidate: keeper, merged: sources.length, interviews: keeper.interviews.length });
}));

const TA_METRICS = ['Candidate Shared', 'Candidate Shortlisted', 'Candidate Offered', 'Candidate Joined (Name)'];
const TA_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function validWeekStart(value) { return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && new Date(`${value}T00:00:00Z`).getUTCDay() === 1; }
app.get('/api/ta-recruiters', asyncRoute(async (req, res) => {
  const db = await loadFresh(['taRecruiters', 'candidates', 'taCvShares', 'weeklyReports']);
  db.taRecruiters ||= [];
  let changed = assignTaReferenceCodes(db);
  const signedInRecruiter = recruiterAccount(db, req);
  if (signedInRecruiter) {
    if (changed) { save(db); await flush(database); }
    return res.json([{ id: signedInRecruiter.id, referenceCode: signedInRecruiter.referenceCode, name: signedInRecruiter.name, email: signedInRecruiter.email || '' }]);
  }
  const nonNames = new Set(['confirmed', 'awaiting confirmation', 'to be aligned', 'selected', 'rejected', 'shortlisted', 'interview', 'screening', 'offer', 'joining', 'joined', 'on hold', 'not selected']);
  const isRecruiterName = value => {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    return name.length >= 2 && /[a-z]/i.test(name) && !/[\d@]/.test(name) && !/\b(?:gmail|yahoo|outlook|hotmail)\b/i.test(name) && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(name) && !nonNames.has(name.toLocaleLowerCase());
  };
  const names = [
    ...db.taRecruiters.map(row => row.name),
    ...db.candidates.flatMap(candidate => [candidate.recruiter, ...(candidate.interviews || []).map(interview => interview.recruiter), ...(candidate.statusHistory || []).map(event => event.recruiter)]),
    ...(db.taCvShares || []).flatMap(share => [share.recruiter, ...(share.cvStageHistory || []).map(event => event.recruiter)]),
    ...db.weeklyReports.map(report => report.recruiter)
  ].map(value => String(value || '').trim().replace(/\s+/g, ' ')).filter(isRecruiterName);
  const existing = new Map(db.taRecruiters.map(row => [String(row.name || '').trim().toLocaleLowerCase(), row]));
  for (const name of names) {
    const key = name.toLocaleLowerCase();
    if (!existing.has(key)) { const record = { id: uid(), name, createdAt: now() }; db.taRecruiters.push(record); existing.set(key, record); changed = true; }
  }
  changed = assignTaReferenceCodes(db) || changed;
  const filtered = db.taRecruiters.filter(row => isRecruiterName(row.name));
  if (changed) { save(db); await flush(database); }
  res.json(filtered.slice().sort((a, b) => a.name.localeCompare(b.name)).map(({ passwordHash, passwordSalt, ...person }) => person));
}));
app.post('/api/ta-recruiters', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Only the Talent Acquisition administrator can manage recruiters.' });
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!name) return res.status(400).json({ error: 'Enter the recruiter name.' });
  const db = await loadFresh(['taRecruiters']); db.taRecruiters ||= [];
  let record = db.taRecruiters.find(row => String(row.name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase());
  if (!record) {
    record = { id: uid(), name, createdAt: now() };
    db.taRecruiters.push(record);
  }
  if (assignTaReferenceCodes(db)) { save(db); await flush(database); }
  const { passwordHash, passwordSalt, ...safeRecord } = record;
  res.status(200).json(safeRecord);
}));
app.put('/api/ta-recruiters/:id/targets', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Only the Talent Acquisition administrator can manage recruiter targets.' });
  const fields = ['weeklyCvTarget', 'monthlyCvTarget'];
  const updates = {};
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(req.body || {}, field)) continue;
    const raw = req.body[field];
    if (raw === null || raw === '') { updates[field] = null; continue; }
    if (!(typeof raw === 'number' || typeof raw === 'string' && /^\d+$/.test(raw))) return res.status(400).json({ error: 'CV sharing targets must be whole numbers between 0 and 100000, or left blank.' });
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 100000) return res.status(400).json({ error: 'CV sharing targets must be whole numbers between 0 and 100000, or left blank.' });
    updates[field] = value;
  }
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Provide a weekly or monthly CV sharing target.' });
  const db = await loadFresh(['taRecruiters']);
  db.taRecruiters ||= [];
  const record = db.taRecruiters.find(row => row.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Recruiter not found.' });
  Object.assign(record, updates, { updatedAt: now() });
  save(db); await flush(database);
  const { passwordHash, passwordSalt, ...safeRecord } = record;
  res.json(safeRecord);
}));
app.patch('/api/ta-recruiters/:id', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Only the Talent Acquisition administrator can manage recruiters.' });
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!name) return res.status(400).json({ error: 'Enter the recruiter name.' });
  const db = load(); db.taRecruiters ||= [];
  const record = db.taRecruiters.find(row => row.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Recruiter not found.' });
  if (db.taRecruiters.some(row => row.id !== record.id && row.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return res.status(409).json({ error: 'A recruiter with that name already exists.' });
  const oldName = record.name, key = oldName.toLocaleLowerCase();
  db.candidates.forEach(candidate => {
    if (String(candidate.recruiter || '').toLocaleLowerCase() === key) candidate.recruiter = name;
    (candidate.interviews || []).forEach(interview => { if (String(interview.recruiter || '').toLocaleLowerCase() === key) interview.recruiter = name; });
    (candidate.statusHistory || []).forEach(event => { if (String(event.recruiter || '').toLocaleLowerCase() === key) event.recruiter = name; });
  });
  (db.taCvShares || []).forEach(share => {
    if (String(share.recruiter || '').toLocaleLowerCase() === key) share.recruiter = name;
    (share.cvStageHistory || []).forEach(event => { if (String(event.recruiter || '').toLocaleLowerCase() === key) event.recruiter = name; });
  });
  db.weeklyReports.forEach(report => { if (String(report.recruiter || '').toLocaleLowerCase() === key) report.recruiter = name; });
  record.name = name; record.updatedAt = now(); save(db); await flush(database);
  const { passwordHash, passwordSalt, ...safeRecord } = record; res.json(safeRecord);
}));
app.delete('/api/ta-recruiters/:id', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Only the Talent Acquisition administrator can manage recruiters.' });
  const db = load(); db.taRecruiters ||= [];
  const record = db.taRecruiters.find(row => row.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Recruiter not found.' });
  const key = String(record.name || '').toLocaleLowerCase();
  const assigned = db.candidates.some(candidate => String(candidate.recruiter || '').toLocaleLowerCase() === key || (candidate.interviews || []).some(interview => String(interview.recruiter || '').toLocaleLowerCase() === key) || (candidate.statusHistory || []).some(event => String(event.recruiter || '').toLocaleLowerCase() === key)) || (db.taCvShares || []).some(share => String(share.recruiter || '').toLocaleLowerCase() === key);
  if (assigned) return res.status(409).json({ error: 'This recruiter is assigned to candidate, interview, or CV share records. Reassign those records before deleting the recruiter.' });
  db.taRecruiters = db.taRecruiters.filter(row => row.id !== record.id);
  db.weeklyReports = db.weeklyReports.filter(report => String(report.recruiter || '').toLocaleLowerCase() !== key);
  save(db); await flush(database); res.json({ ok: true });
}));
app.put('/api/ta-recruiters/:id/account', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Only the Talent Acquisition administrator can set recruiter logins.' });
  const email = String(req.body?.email || '').trim().toLowerCase(), password = String(req.body?.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid recruiter work email.' });
  if (password.length < 12 || password.length > 256) return res.status(400).json({ error: 'Recruiter passwords must be between 12 and 256 characters.' });
  if (Object.values(LOGIN_CREDENTIALS).some(item => item.email.toLowerCase() === email)) return res.status(409).json({ error: 'That email is already used by a workspace administrator.' });
  const db = await loadFresh(['taRecruiters']); db.taRecruiters ||= [];
  const record = db.taRecruiters.find(row => row.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Recruiter not found.' });
  if (db.taRecruiters.some(row => row.id !== record.id && String(row.email || '').toLowerCase() === email)) return res.status(409).json({ error: 'That email is already assigned to another recruiter.' });
  const salt = crypto.randomBytes(16).toString('hex');
  record.email = email; record.passwordSalt = salt; record.passwordHash = crypto.scryptSync(password, salt, 64).toString('hex'); record.updatedAt = now();
  save(db); await flush(database);
  res.json({ id: record.id, name: record.name, email: record.email, loginEnabled: true });
}));
app.get('/api/ta-weekly', asyncRoute(async (req, res) => {
  const weekStart = String(req.query.week || '');
  if (!validWeekStart(weekStart)) return res.status(400).json({ error: 'Choose a Monday as the week start.' });
  const db = await loadFresh(['weeklyReports', 'taRecruiters']), account = recruiterOnly(req, res, db); if (account === false) return;
  res.json(db.weeklyReports.filter(report => report.weekStart === weekStart && (!account || String(report.recruiter || '').toLowerCase() === account.name.toLowerCase())));
}));
app.put('/api/ta-weekly', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  const { weekStart, recruiter, manual } = req.body || {};
  if (!validWeekStart(weekStart)) return res.status(400).json({ error: 'Choose a Monday as the week start.' });
  const cleanRecruiter = account ? account.name : String(recruiter || '').trim().slice(0, 200);
  if (!cleanRecruiter) return res.status(400).json({ error: 'Recruiter is required.' });
  const cleanManual = {};
  for (const metric of TA_METRICS) {
    cleanManual[metric] = {};
    for (const day of TA_DAYS) {
      const cell = manual?.[metric]?.[day] || {};
      cleanManual[metric][day] = {};
      for (const field of ['target', 'achievement']) {
        const raw = cell[field];
        if (raw !== '' && raw !== undefined && (!Number.isFinite(Number(raw)) || Number(raw) < 0 || Number(raw) > 100000)) return res.status(400).json({ error: 'Targets and achievements must be between 0 and 100000.' });
        cleanManual[metric][day][field] = raw === '' || raw === undefined ? '' : Number(raw);
      }
    }
  }
  const existing = db.weeklyReports.find(row => row.weekStart === weekStart && row.recruiter.toLowerCase() === cleanRecruiter.toLowerCase());
  const record = existing || { id: uid(), weekStart, recruiter: cleanRecruiter };
  record.weekStart = weekStart; record.recruiter = cleanRecruiter; record.manual = cleanManual; record.updatedAt = now();
  if (!existing) db.weeklyReports.push(record);
  save(db);
  await flush(database);
  res.json(record);
}));
app.delete('/api/ta-weekly/:id', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  const selected = db.weeklyReports.find(row => row.id === req.params.id);
  if (account && (!selected || String(selected.recruiter || '').toLowerCase() !== account.name.toLowerCase())) return res.status(404).json({ error: 'Weekly recruiter entry not found.' });
  const originalLength = db.weeklyReports.length;
  db.weeklyReports = db.weeklyReports.filter(row => row.id !== req.params.id);
  if (db.weeklyReports.length === originalLength) return res.status(404).json({ error: 'Weekly recruiter entry not found.' });
  save(db);
  await flush(database);
  res.json({ ok: true });
}));
app.get('/api/ta-cv-shares', asyncRoute(async (req, res) => {
  const db = await loadFresh(['taCvShares', 'taRecruiters']), account = recruiterOnly(req, res, db); if (account === false) return;
  const rows = db.taCvShares.filter(row => !account || String(row.recruiter || '').toLowerCase() === account.name.toLowerCase()).slice().sort((a, b) => String(b.sharedAt || '').localeCompare(String(a.sharedAt || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.json(rows);
}));
app.post('/api/ta-cv-shares/detect-stage', asyncRoute(async (req, res) => {
  let cvText;
  try { cvText = await extractFile({ name: req.body?.name, data: req.body?.data }); }
  catch (error) { error.status ||= 400; throw error; }
  res.json({ stage: inferExplicitCvStage(cvText) });
}));
app.post('/api/ta-cv-shares', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  const { clean, error } = cleanCvShareInput(account ? { ...req.body, recruiter: account.name } : req.body);
  if (error) return res.status(400).json({ error });
  db.taCvShares ||= [];
  const stageHistory = clean.cvStage
    ? [{
      stage: clean.cvStage,
      at: clean.shortlistedAt || clean.selectedAt || clean.offeredAt || clean.joinedAt || clean.rejectedAt || now(),
      recruiter: clean.recruiter || ''
    }]
    : [];
  const record = { id: uid(), ...clean, ...(stageHistory.length ? { cvStageHistory: stageHistory } : {}), imported: false, createdAt: now(), updatedAt: now() };
  db.taCvShares.push(record); save(db); await flush(database); res.status(201).json(record);
}));
app.post('/api/ta-cv-shares/import', asyncRoute(async (req, res) => {
  // Imports can touch thousands of rows and run on any Render instance. Start
  // from current PostgreSQL versions so an old process cache is not mistaken
  // for a real concurrent edit when the imported rows are saved.
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000) return res.status(400).json({ error: 'Paste between 1 and 10,000 CV share rows.' });
  const releaseImportLock = await acquireTalentImportLock();
  try {
  const db = await loadFresh(), account = recruiterOnly(req, res, db); if (account === false) return;
  db.taCvShares ||= [];
  const headerKey = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const isLegacyHeader = share => share.imported && headerKey(share.recruiter) === 'date' && headerKey(share.shareStatus) === 'recruiter' && headerKey(share.candidateName) === 'profile';
  const oldLength = db.taCvShares.length;
  db.taCvShares = db.taCvShares.filter(share => !isLegacyHeader(share));
  const removedHeaders = oldLength - db.taCvShares.length;
  const normalizeShare = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const key = row => [row.sharedAt, row.recruiter, row.shareStatus, row.company, row.role, row.candidateName].map(normalizeShare).join('|');
  const existing = new Set(db.taCvShares.map(key));
  const timestamp = now(); let imported = 0, repaired = 0, duplicates = 0, blank = 0;
  for (let index = 0; index < rows.length; index++) {
    if (!String(rows[index]?.candidateName || '').trim()) { blank++; continue; }
    const { clean, error } = cleanCvShareInput(account ? { ...rows[index], recruiter: account.name } : rows[index], false, false);
    if (error) return res.status(400).json({ error: `Row ${index + 1}: ${error}` });
    const rowKey = key(clean);
    if (existing.has(rowKey)) { duplicates++; continue; }
    // Older paste imports treated an empty leading Excel cell as the Date
    // column. Repair those saved rows in place using the corrected pasted row.
    const shifted = db.taCvShares.find(share => share.imported && (!account || String(share.recruiter || '').toLowerCase() === account.name.toLowerCase()) && !share.sharedAt && /^\d{4}-\d{2}-\d{2}/.test(String(share.recruiter || '')) && normalizeShare(share.designation) === normalizeShare(clean.candidateName) && normalizeShare(share.role) === normalizeShare(clean.company));
    if (shifted) {
      Object.assign(shifted, clean, { updatedAt: timestamp });
      existing.add(rowKey); repaired++;
      continue;
    }
    existing.add(rowKey);
    db.taCvShares.push({ id: uid(), ...clean, imported: true, createdAt: timestamp, updatedAt: timestamp });
    imported++;
  }
  if (imported || repaired || removedHeaders) { saveTalentCollections(db, ['taCvShares']); await flushTalentDatabase(); }
  res.json({ imported, repaired, removedHeaders, duplicates, blank, total: rows.length });
  } finally { await releaseImportLock(); }
}));
app.post('/api/ta-cv-shares/bulk-delete', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 10,000 CV shares to delete.' });
  const selected = new Set(ids), releaseImportLock = await acquireTalentImportLock();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const db = await loadTalentFresh(), account = recruiterOnly(req, res, db); if (account === false) return;
        if (account && ids.some(id => { const row = db.taCvShares.find(item => item.id === id); return row && String(row.recruiter || '').toLowerCase() !== account.name.toLowerCase(); })) return res.status(404).json({ error: 'One or more selected CV shares were not found.' });
        const before = db.taCvShares.length;
        db.taCvShares = db.taCvShares.filter(share => !selected.has(share.id));
        const deleted = before - db.taCvShares.length;
        if (deleted) { saveTalentCollections(db, ['taCvShares']); await flushTalentDatabase(); }
        return res.json({ deleted });
      } catch (error) {
        if (error.code === 'CRM_CONCURRENT_UPDATE' && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  } finally { await releaseImportLock(); }
}));
app.post('/api/ta-cv-shares/bulk-update', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 10,000 CV shares to update.' });
  const db = await loadFresh(['taCvShares']), account = recruiterOnly(req, res, db); if (account === false) return;
  if (account && ids.some(id => { const row = db.taCvShares.find(item => item.id === id); return row && String(row.recruiter || '').toLowerCase() !== account.name.toLowerCase(); })) return res.status(404).json({ error: 'One or more selected CV shares were not found.' });
  const hasStage = typeof req.body?.cvStage === 'string';
  const { clean, error } = cleanCvShareInput(hasStage ? { cvStage: req.body.cvStage } : { recruiter: account ? account.name : req.body?.recruiter }, true);
  if (error || (!hasStage && !clean.recruiter)) return res.status(400).json({ error: error || 'Enter a recruiter name.' });
  const selected = new Set(ids), timestamp = now(); let updated = 0;
  for (const share of db.taCvShares) if (selected.has(share.id) && (hasStage || share.imported)) {
    if (hasStage) {
      if (clean.cvStage && clean.cvStage !== share.cvStage) {
        share.cvStageHistory ||= [];
        share.cvStageHistory.push({ stage: clean.cvStage, at: timestamp, recruiter: account?.name || share.recruiter || '' });
        share.cvStageHistory = share.cvStageHistory.slice(-100);
      }
      share.cvStage = clean.cvStage;
    } else share.recruiter = clean.recruiter;
    share.updatedAt = timestamp; updated++;
  }
  if (updated) { saveTalentCollections(db, ['taCvShares']); await flushTalentDatabase(); }
  res.json({ updated });
}));
app.put('/api/ta-cv-shares/:id', asyncRoute(async (req, res) => {
  const db = await loadFresh(['taCvShares']), account = recruiterOnly(req, res, db); if (account === false) return;
  const record = db.taCvShares.find(item => item.id === req.params.id);
  if (!record || (account && String(record.recruiter || '').toLowerCase() !== account.name.toLowerCase())) return res.status(404).json({ error: 'CV share was not found.' });
  const { clean, error } = cleanCvShareInput(account ? { ...req.body, recruiter: account.name } : req.body, true);
  if (error) return res.status(400).json({ error });
  if (clean.cvStage && clean.cvStage !== record.cvStage) {
    record.cvStageHistory ||= [];
    record.cvStageHistory.push({ stage: clean.cvStage, at: now(), recruiter: clean.recruiter || record.recruiter || '' });
    record.cvStageHistory = record.cvStageHistory.slice(-100);
  }
  Object.assign(record, clean, { updatedAt: now() }); saveTalentCollections(db, ['taCvShares']); await flushTalentDatabase(); res.json(record);
}));
app.delete('/api/ta-cv-shares/:id', asyncRoute(async (req, res) => {
  const db = load(), account = recruiterOnly(req, res, db); if (account === false) return;
  if (account && !db.taCvShares.some(item => item.id === req.params.id && String(item.recruiter || '').toLowerCase() === account.name.toLowerCase())) return res.status(404).json({ error: 'CV share was not found.' });
  const originalLength = db.taCvShares.length;
  db.taCvShares = db.taCvShares.filter(item => item.id !== req.params.id);
  if (db.taCvShares.length === originalLength) return res.status(404).json({ error: 'CV share was not found.' });
  save(db); await flush(database); res.json({ ok: true });
}));
app.get('/api/ta-imports', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Historical workbook archives are available to the Talent Acquisition administrator only.' });
  const db = await loadFresh(['taHistoricalImports']);
  res.json(db.taHistoricalImports.slice().sort((a, b) => String(b.updatedAt || b.importedAt).localeCompare(String(a.updatedAt || a.importedAt))).map(({ id, sourceName, importedAt, updatedAt, report }) => ({ id, sourceName, importedAt, updatedAt, report })));
}));
app.delete('/api/ta-imports', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Historical workbook archives are available to the Talent Acquisition administrator only.' });
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/i.test(id))) return res.status(400).json({ error: 'Select between 1 and 1,000 workbook archives.' });
  const selected = new Set(ids), db = load(), before = db.taHistoricalImports.length;
  db.taHistoricalImports = db.taHistoricalImports.filter(item => !selected.has(item.id));
  const deleted = before - db.taHistoricalImports.length;
  if (deleted) { save(db); await flush(database); }
  res.json({ deleted });
}));
app.put('/api/ta-imports/:id', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Historical workbook archives are available to the Talent Acquisition administrator only.' });
  const sourceName = String(req.body?.sourceName || '').trim().slice(0, 255);
  if (!sourceName) return res.status(400).json({ error: 'Enter a workbook archive name.' });
  const db = load(), archive = db.taHistoricalImports.find(item => item.id === req.params.id);
  if (!archive) return res.status(404).json({ error: 'Historical workbook was not found.' });
  archive.sourceName = sourceName; archive.updatedAt = now();
  save(db); await flush(database);
  res.json({ id: archive.id, sourceName: archive.sourceName, importedAt: archive.importedAt, updatedAt: archive.updatedAt, report: archive.report });
}));
app.delete('/api/ta-imports/:id', asyncRoute(async (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Historical workbook archives are available to the Talent Acquisition administrator only.' });
  const db = load(), before = db.taHistoricalImports.length;
  db.taHistoricalImports = db.taHistoricalImports.filter(item => item.id !== req.params.id);
  if (db.taHistoricalImports.length === before) return res.status(404).json({ error: 'Historical workbook was not found.' });
  save(db); await flush(database); res.json({ ok: true });
}));
app.get('/api/ta-imports/:id.xlsx', (req, res) => {
  if (!isTalentAdmin(req)) return res.status(403).json({ error: 'Historical workbook archives are available to the Talent Acquisition administrator only.' });
  const archive = load().taHistoricalImports.find(item => item.id === req.params.id);
  if (!archive) return res.status(404).json({ error: 'Historical workbook was not found.' });
  const XLSX = require('xlsx'), workbook = rebuildHistoricalWorkbook(archive);
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${path.basename(archive.sourceName, path.extname(archive.sourceName)).replace(/[^a-z0-9_-]+/gi, '-')}-archive.xlsx"`, 'Cache-Control': 'no-store' });
  res.send(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
});
function recruitmentMisFilters(query) {
  const date = String(query.date || ''), month = String(query.month || ''), year = String(query.year || '');
  const dateIsValid = !date || Boolean(talentMisDateKey(date));
  if (!dateIsValid) return { error: 'Choose a valid date for the Recruitment MIS filter.' };
  if (month && !/^(0[1-9]|1[0-2])$/.test(month)) return { error: 'Choose a valid month for the Recruitment MIS filter.' };
  if (year && !/^\d{4}$/.test(year)) return { error: 'Choose a valid year for the Recruitment MIS filter.' };
  return { filters: talentMisFiltersFrom({ date, month, year, company: query.company, recruiter: query.recruiter }) };
}
function recruitmentTrackerFilters(query) {
  const startDate = String(query.startDate || ''), endDate = String(query.endDate || '');
  const validDate = value => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!validDate(startDate) || !validDate(endDate)) return { error: 'Choose a valid start and end date for the Recruitment Tracker.' };
  if (startDate > endDate) return { error: 'The Recruitment Tracker end date must be on or after its start date.' };
  const globalFilters = recruitmentMisFilters(query);
  if (globalFilters.error) return globalFilters;
  return {
    filters: talentMisFiltersFrom({
      ...globalFilters.filters, startDate, endDate, excludeSunday: true
    })
  };
}
app.get('/api/ta-mis', asyncRoute(async (req, res) => {
  const parsed = recruitmentMisFilters(req.query);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const db = await loadFresh(['candidates', 'taCvShares', 'taRecruiters']);
  const account = recruiterOnly(req, res, db); if (account === false) return;
  const filters = { ...parsed.filters, recruiter: account?.name || parsed.filters.recruiter };
  const recruiters = account ? [account] : db.taRecruiters;
  const report = buildRecruitmentMisReport({ candidates: db.candidates, cvShares: db.taCvShares, recruiters, filters });
  res.json(report);
}));
app.get('/api/ta-recruitment-tracker', asyncRoute(async (req, res) => {
  const parsed = recruitmentTrackerFilters(req.query);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const db = await loadFresh(['candidates', 'taCvShares', 'taRecruiters']);
  const account = recruiterOnly(req, res, db); if (account === false) return;
  const filters = { ...parsed.filters, recruiter: account?.name || parsed.filters.recruiter };
  const candidates = account ? db.candidates.filter(row => recruiterOwns(row, account.name)).map(row => scopedCandidate(row, account.name)) : db.candidates;
  const cvShares = db.taCvShares.filter(share => !account || String(share.recruiter || '').toLowerCase() === account.name.toLowerCase());
  res.json(buildRecruitmentTracker({ candidates, cvShares, recruiters: account ? [account] : db.taRecruiters, filters }));
}));
app.post('/api/ta-imports', asyncRoute(async (req, res) => {
  const encoded = req.body?.workbookBase64, selected = req.body?.sheets;
  if (typeof encoded !== 'string' || encoded.length > 28_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return res.status(400).json({ error: 'Upload a valid Excel workbook up to 20 MB.' });
  if (!Array.isArray(selected) || !selected.length || selected.length > 50 || selected.some(name => typeof name !== 'string')) return res.status(400).json({ error: 'Select one or more worksheets to import.' });
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length > 20 * 1024 * 1024) return res.status(413).json({ error: 'Excel workbooks are limited to 20 MB.' });
  let cvSharedOnlyRequest = false;
  try {
    const selectedSheets = extractHistoricalWorkbook(buffer).sheets.filter(sheet => selected.includes(sheet.name));
    cvSharedOnlyRequest = selectedSheets.length === selected.length && selectedSheets.every(sheet => sheet.type === 'cv-shared');
  } catch (error) {
    return res.status(400).json({ error: `Could not read this workbook: ${error.message}` });
  }
  let result, releaseImportLock;
  try { releaseImportLock = await acquireTalentImportLock(); }
  catch (error) { return res.status(503).json({ error: error.message }); }
  try {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Each attempt starts from current versions and rebuilds the import from
      // the original workbook. A concurrent write therefore cannot cause a
      // blind overwrite or leave a partial import.
      const db = cvSharedOnlyRequest ? await loadTalentFresh() : await loadFresh();
      const account = recruiterOnly(req, res, db); if (account === false) return;
      if (cvSharedOnlyRequest && !account) {
        const importId = crypto.createHash('sha256').update(buffer).digest('hex');
        const archived = db.taHistoricalImports.find(item => item.id === importId);
        const priorSheets = archived?.report?.worksheets || [];
        if (archived && selected.every(name => archived.sheets?.some(sheet => sheet.name === name))) {
          result = {
            importId,
            worksheets: selected.map(name => ({
              ...(priorSheets.find(sheet => sheet.name === name) || { name, type: 'cv-shared' }),
              status: 'already imported'
            })),
            candidatesCreated: 0, interviewsAdded: 0, duplicatesSkipped: 0, cvSharesAdded: 0,
            sourcingRows: 0, weeklyRows: 0, report: archived.report
          };
          break;
        }
      }
      if (account) {
        const scoped = {
          ...db,
          candidates: db.candidates.filter(row => recruiterOwns(row, account.name)).map(row => structuredClone(row)),
          taCvShares: (db.taCvShares || []).filter(row => String(row.recruiter || '').toLowerCase() === account.name.toLowerCase()).map(row => structuredClone(row)),
          weeklyReports: db.weeklyReports.filter(row => String(row.recruiter || '').toLowerCase() === account.name.toLowerCase()).map(row => structuredClone(row)),
          taRecruiters: [structuredClone(account)],
          taHistoricalImports: []
        };
        result = importHistoricalWorkbook(scoped, buffer, selected, req.body.sourceName || 'Historical workbook', {
          repairShiftedCvShares: !cvSharedOnlyRequest
        });
        scoped.candidates.forEach(candidate => {
          candidate.recruiter = account.name;
          (candidate.interviews || []).forEach(interview => { interview.recruiter = account.name; });
          (candidate.statusHistory || []).forEach(event => { event.recruiter = account.name; });
        });
        scoped.taCvShares.forEach(share => { share.recruiter = account.name; });
        db.candidates = db.candidates.filter(row => !recruiterOwns(row, account.name)).concat(scoped.candidates);
        db.taCvShares = (db.taCvShares || []).filter(row => String(row.recruiter || '').toLowerCase() !== account.name.toLowerCase()).concat(scoped.taCvShares);
        db.weeklyReports = db.weeklyReports.filter(row => String(row.recruiter || '').toLowerCase() !== account.name.toLowerCase()).concat(scoped.weeklyReports);
      } else result = importHistoricalWorkbook(db, buffer, selected, req.body.sourceName || 'Historical workbook', {
        repairShiftedCvShares: !cvSharedOnlyRequest
      });
      if (result.worksheets.some(sheet => sheet.status === 'imported')) {
        const cvSharedOnly = result.worksheets.every(sheet => sheet.type === 'cv-shared');
        if (cvSharedOnly) {
          saveTalentCollections(db, ['taCvShares', 'taHistoricalImports']);
          await flushTalentDatabase();
        } else {
          save(db);
          await flush(database);
        }
      }
      break;
    } catch (error) {
      if (error.code === 'CRM_CONCURRENT_UPDATE' && attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
        continue;
      }
      if (error.code === 'CRM_CONCURRENT_UPDATE') {
        return res.status(409).json({ error: 'Another update overlapped this workbook import. No changes were overwritten; please retry the import.' });
      }
      return res.status(400).json({ error: `Could not import this workbook: ${error.message}` });
    }
  }
  res.json(result);
  } finally { await releaseImportLock(); }
}));
app.get('/api/ta-export.xlsx', asyncRoute(async (req, res) => {
  if (String(req.query.report || '') === 'tracker') {
    const parsed = recruitmentTrackerFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const view = String(req.query.view || '');
    if (!['weekly', 'monthly'].includes(view)) return res.status(400).json({ error: 'Choose a weekly or monthly Recruitment Tracker export.' });
    const db = await loadFresh(['candidates', 'taCvShares', 'taRecruiters']);
    const account = recruiterOnly(req, res, db); if (account === false) return;
    const filters = { ...parsed.filters, recruiter: account?.name || parsed.filters.recruiter };
    const candidates = account ? db.candidates.filter(row => recruiterOwns(row, account.name)).map(row => scopedCandidate(row, account.name)) : db.candidates;
    const cvShares = db.taCvShares.filter(share => !account || String(share.recruiter || '').toLowerCase() === account.name.toLowerCase());
    const report = buildRecruitmentTracker({ candidates, cvShares, recruiters: account ? [account] : db.taRecruiters, filters });
    const XLSX = require('xlsx'), workbook = XLSX.utils.book_new();
    const metricRows = [
      ['CV Shared (actual / target)', ['cvShared']],
      ['CV Shortlisted', ['cvShortlisted']],
      ['Interview Shortlisted', ['interviewShortlisted']],
      ['Interviews Conducted', ['interviewsConducted']],
      ['Offered / Joined', ['offered', 'joined']],
      ['CV Rejected', ['cvRejected']],
      ['Interview Rejected', ['interviewRejected']]
    ];
    const targetValue = row => Number.isInteger(row.cvTarget) && row.cvTarget >= 0 ? row.cvTarget : null;
    const achievement = (actual, target) => target ? `${Math.round(actual / target * 100)}%` : 'N/A';
    const summaryRows = [
      [`Recruitment Tracker - ${view === 'weekly' ? 'Weekly' : 'Monthly'}`],
      ['Date range', `${filters.startDate} to ${filters.endDate}`],
      ['Company', filters.company || 'All companies'],
      ['Recruiter', filters.recruiter || 'All recruiters'],
      ['CV target schedule', '4 on weekdays; 2 on 1st/3rd/5th Saturdays; 0 on 2nd/4th/6th Saturdays and Sundays'],
      ['Reporting days', 'Monday to Saturday; Sundays excluded from activity totals'],
      [],
      ['Metric', 'Total'],
      ['CVs Shared', report.summary.cvShared],
      ['CV Shortlisted', report.summary.cvShortlisted],
      ['Interview Shortlisted', report.summary.interviewShortlisted],
      ['Interviews Conducted', report.summary.interviewsConducted],
      ['Offered / Joined', `${report.summary.offered} / ${report.summary.joined}`],
      ['CV Rejected', report.summary.cvRejected],
      ['Interview Rejected', report.summary.interviewRejected],
      [],
      ['Recruiter', 'CV Shared', 'CV Target', 'Achievement %', 'Remaining Target', 'CV Shortlisted', 'Interview Shortlisted', 'Interviews Conducted', 'Offered / Joined', 'CV Rejected', 'Interview Rejected']
    ];
    const totalTarget = report.rows.reduce((sum, row) => sum + (targetValue(row) || 0), 0);
    const totalTargetConfigured = report.rows.some(row => targetValue(row) !== null);
    summaryRows.push([
      'Overall totals', report.summary.cvShared, totalTargetConfigured ? totalTarget : 'N/A',
      achievement(report.summary.cvShared, totalTarget),
      totalTargetConfigured ? Math.max(0, totalTarget - report.summary.cvShared) : 'N/A',
      report.summary.cvShortlisted, report.summary.interviewShortlisted, report.summary.interviewsConducted,
      `${report.summary.offered} / ${report.summary.joined}`, report.summary.cvRejected, report.summary.interviewRejected
    ]);
    report.rows.forEach(row => {
      const target = targetValue(row);
      summaryRows.push([
        row.recruiter, row.cvShared, target === null ? 'N/A' : target, achievement(row.cvShared, target),
        target === null ? 'N/A' : Math.max(0, target - row.cvShared), row.cvShortlisted, row.interviewShortlisted, row.interviewsConducted,
        `${row.offered} / ${row.joined}`, row.cvRejected, row.interviewRejected
      ]);
    });
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [{ wch: 28 }, { wch: 15 }, { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 16 }, { wch: 20 }, { wch: 22 }, { wch: 20 }, { wch: 16 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, view === 'weekly' ? 'Weekly Tracker' : 'Monthly Tracker');

    const from = new Date(`${filters.startDate}T00:00:00Z`), through = new Date(`${filters.endDate}T00:00:00Z`);
    const periodColumns = [];
    if (view === 'weekly') {
      for (let day = new Date(from); day <= through; day.setUTCDate(day.getUTCDate() + 1)) {
        if (day.getUTCDay() === 0) continue;
        const key = day.toISOString().slice(0, 10);
        periodColumns.push({ key, startDate: key, endDate: key, label: `${day.toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' })} ${key}` });
      }
    } else {
      calendarWeeks(filters.startDate, filters.endDate).forEach(week => {
        periodColumns.push({ key: week.weekStart, startDate: week.startDate, endDate: week.endDate, label: `Week ${week.index} (${week.startDate} to ${week.endDate})` });
      });
    }
    const activityCount = (recruiter, metrics, column) => report.activities.filter(event =>
      (recruiter === 'Overall totals' || event.recruiter.toLocaleLowerCase() === recruiter.toLocaleLowerCase())
      && metrics.includes(event.metric)
      && event.date >= column.startDate && event.date <= column.endDate
    ).length;
    const targetForColumn = (recruiter, column) => {
      const targetRows = recruiter === 'Overall totals'
        ? report.rows.filter(row => Number.isInteger(row.cvTarget))
        : report.rows.filter(row => row.recruiter.toLocaleLowerCase() === recruiter.toLocaleLowerCase() && Number.isInteger(row.cvTarget));
      if (!targetRows.length) return null;
      const dailyTarget = Object.entries(report.cvTargetsByDate || {})
        .filter(([date]) => date >= column.startDate && date <= column.endDate)
        .reduce((total, [, target]) => total + target, 0);
      return dailyTarget * targetRows.length;
    };
    const breakdownRows = [['Recruiter', 'Metric', ...periodColumns.map(column => column.label), view === 'weekly' ? 'Weekly Total' : 'Monthly Total']];
    for (const recruiter of [...report.rows.map(row => row.recruiter), 'Overall totals']) {
      for (const [label, metrics] of metricRows) {
        const values = periodColumns.map(column => {
          if (metrics[0] === 'cvShared') {
            const target = targetForColumn(recruiter, column);
            return `${activityCount(recruiter, metrics, column)} / ${target === null ? 'N/A' : target}`;
          }
          if (metrics.length === 2) {
            const first = activityCount(recruiter, [metrics[0]], column);
            const second = activityCount(recruiter, [metrics[1]], column);
            return `${first} / ${second}`;
          }
          return activityCount(recruiter, metrics, column);
        });
        const totals = metrics.map(metric => recruiter === 'Overall totals'
          ? report.summary[metric]
          : report.rows.find(row => row.recruiter.toLocaleLowerCase() === recruiter.toLocaleLowerCase())?.[metric] || 0);
        const totalTargetValue = recruiter === 'Overall totals'
          ? totalTargetConfigured ? totalTarget : null
          : targetValue(report.rows.find(row => row.recruiter.toLocaleLowerCase() === recruiter.toLocaleLowerCase()) || {});
        const total = metrics[0] === 'cvShared'
          ? `${totals[0]} / ${totalTargetValue === null ? 'N/A' : totalTargetValue}`
          : metrics.length === 2 ? `${totals[0]} / ${totals[1]}` : totals[0];
        breakdownRows.push([recruiter, label, ...values, total]);
      }
    }
    const breakdownSheet = XLSX.utils.aoa_to_sheet(breakdownRows);
    breakdownSheet['!cols'] = [{ wch: 26 }, { wch: 24 }, ...periodColumns.map(() => ({ wch: 22 })), { wch: 18 }];
    XLSX.utils.book_append_sheet(workbook, breakdownSheet, view === 'weekly' ? 'Daily Breakdown' : 'Weekly Breakdown');
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="recruitment-${view}-tracker-${filters.startDate}.xlsx"`, 'Cache-Control': 'no-store' });
    return res.send(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  }
  if (String(req.query.report || '') === 'mis') {
    const parsed = recruitmentMisFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const db = await loadFresh(['candidates', 'taCvShares', 'taRecruiters']);
    const account = recruiterOnly(req, res, db); if (account === false) return;
    const filters = { ...parsed.filters, recruiter: account?.name || parsed.filters.recruiter };
    const report = buildRecruitmentMisReport({ candidates: db.candidates, cvShares: db.taCvShares, recruiters: account ? [account] : db.taRecruiters, filters });
    const XLSX = require('xlsx'), workbook = XLSX.utils.book_new();
    const sheetRows = [
      ['Recruitment MIS'],
      ['Company', filters.company || 'All companies'],
      ['Recruiter', filters.recruiter || 'All recruiters'],
      ['Date filter', filters.date || (filters.month && filters.year ? `${filters.year}-${filters.month}` : filters.month || filters.year || 'All dates')],
      [],
      ['Management KPI', 'Total'],
      ['Total CVs Shared', report.summary.cvShared],
      ['Interviews Conducted', report.summary.interviewsConducted],
      ['Shortlisted', report.summary.shortlisted],
      ['Selected', report.summary.selected],
      ['Offered', report.summary.offered],
      ['Joined', report.summary.joined],
      ['Pending', report.summary.pending],
      ['Rejected', report.summary.rejected],
      ['Other / In Progress', report.summary.other],
      [],
      ['Recruiter', 'CV Shared', 'Interviews Conducted', 'Shortlisted', 'Selected', 'Offered', 'Joined', 'Pending', 'Rejected', 'Other / In Progress'],
      ['Overall totals', report.summary.cvShared, report.summary.interviewsConducted, report.summary.shortlisted, report.summary.selected, report.summary.offered, report.summary.joined, report.summary.pending, report.summary.rejected, report.summary.other],
      ...report.rows.map(row => [row.recruiter, row.cvShared, row.interviewsConducted, row.shortlisted, row.selected, row.offered, row.joined, row.pending, row.rejected, row.other]),
      [],
      ['Data quality notes'],
      ...report.dataQuality.notes.map(note => [note])
    ];
    const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
    sheet['!cols'] = [{ wch: 28 }, { wch: 18 }, { wch: 24 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(workbook, sheet, 'Recruitment MIS');
    const issues = XLSX.utils.aoa_to_sheet([
      ['Candidate', 'Company', 'Position', 'Recruiter', 'Reason', 'Date', 'Source'],
      ...report.dataIssues.map(issue => [issue.candidate, issue.company, issue.position, issue.recruiter, issue.reason, issue.date, issue.source])
    ]);
    issues['!cols'] = [{ wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 20 }, { wch: 72 }, { wch: 14 }, { wch: 26 }];
    XLSX.utils.book_append_sheet(workbook, issues, 'Data Issues');
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="recruitment-mis.xlsx"', 'Cache-Control': 'no-store' });
    return res.send(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  }
  const weekStart = String(req.query.week || '');
  if (!validWeekStart(weekStart)) return res.status(400).json({ error: 'Choose a Monday as the week start.' });
  const XLSX = require('xlsx');
  const db = await loadFresh(['candidates', 'taCvShares', 'weeklyReports', 'taRecruiters']), workbook = XLSX.utils.book_new();
  const account = recruiterOnly(req, res, db); if (account === false) return;
  if (account) {
    db.candidates = db.candidates.filter(candidate => recruiterOwns(candidate, account.name)).map(candidate => scopedCandidate(candidate, account.name));
    db.taCvShares = db.taCvShares.filter(share => String(share.recruiter || '').toLowerCase() === account.name.toLowerCase());
    db.weeklyReports = db.weeklyReports.filter(report => String(report.recruiter || '').toLowerCase() === account.name.toLowerCase());
  }
  const candidates = db.candidates;
  const stageOf = candidate => LEGACY_CANDIDATE_STAGES[candidate.stage] || candidate.stage;
  const formatInterviewDate = value => {
    const match = dateOnly(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return String(value || '');
    const [, year, month, day] = match;
    const monthName = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
    return `${day}/${monthName}/${year}`;
  };
  const interviewContact = (interview, candidate) => {
    const details = String(interview.contactDetails || '').trim();
    const supplemental = [interview.email || candidate.email, interview.phone || candidate.phone]
      .map(value => String(value || '').trim()).filter(value => value && !details.toLowerCase().includes(value.toLowerCase()));
    return [details, ...new Set(supplemental)].filter(Boolean).join(' Â· ');
  };
  const interviewTime = value => {
    const raw = String(value ?? '').trim();
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      const serial = Number(raw), fraction = serial >= 1 ? serial % 1 : serial;
      if (fraction >= 0 && fraction < 1 && serial < 100000) {
        const minutes = Math.round(fraction * 1440) % 1440;
        return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      }
    }
    const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i);
    if (!match) return raw;
    let hour = Number(match[1]);
    if (match[3]) { if (hour === 12) hour = 0; if (match[3].toLowerCase() === 'pm') hour += 12; }
    return hour <= 23 && Number(match[2]) <= 59 ? `${String(hour).padStart(2, '0')}:${match[2]}` : raw;
  };
  const interviewFinalStatus = (i, c) => {
    const outcome = finalInterviewStage([i.candidateStatus || c.interviewStatus, i.clientStatus || c.clientStatus, i.finalCall || c.finalCall].filter(Boolean).join(' '));
    if (outcome) return outcome;
    const stage = stageOf(c);
    return ['Not shortlisted', 'Rejected'].includes(stage) ? 'Rejected'
      : ['Offer', 'Offer released', 'Joined', 'Selected'].includes(stage) ? 'Selected / Offered'
      : ['Shortlisted', 'Shortlisted for TI', 'Shortlisted for PI'].includes(stage) ? 'Shortlisted'
      : 'In Progress';
  };
  const interviewRows = candidates.flatMap(c => (c.interviews?.length ? c.interviews : [{ date: c.interviewDate, company: c.company, role: c.role, recruiter: c.recruiter, mode: c.interviewMode, time: c.interviewTime, candidateStatus: c.interviewStatus || c.stage, clientStatus: c.clientStatus, email: c.email, phone: c.phone, contactDetails: c.contactDetails, remarks: c.remarks || c.feedback }]).map(i => ({
    Candidate: c.name || '', Recruiter: i.recruiter || c.recruiter || '', 'Interview Date': formatInterviewDate(i.date || c.interviewDate),
    Company: i.company || c.company || '', Profile: i.role || c.role || '', Mode: i.mode || c.interviewMode || '',
    Time: interviewTime(i.time || c.interviewTime), 'Candidate Status': i.candidateStatus || c.interviewStatus || stageOf(c) || '',
    'Client Status': i.clientStatus || c.clientStatus || '',
    'Final Status': interviewFinalStatus(i, c),
    'Contact Details': interviewContact(i, c),
    Remarks: i.remarks || c.remarks || c.feedback || ''
  })));
  const offerRows = candidates.filter(c => ['Shortlisted', 'Offer'].includes(stageOf(c))).map(c => ({ 'TA Name': c.recruiter || '', Month: c.month || (c.doj ? c.doj.slice(0, 7) : weekStart.slice(0, 7)), Company: c.company || '', Profile: c.role || '', Candidate: c.name, Status: stageOf(c), 'Final Call': c.finalCall || '', 'Joining Date': c.doj || '', Remarks: c.remarks || '' }));
  const joinedRows = candidates.filter(c => stageOf(c) === 'Joined').map(c => ({ 'TA Name': c.recruiter || '', Month: c.month || (c.doj ? c.doj.slice(0, 7) : weekStart.slice(0, 7)), Company: c.company || '', Profile: c.role || '', Candidate: c.name, Status: 'Joined', 'Joining Date': c.doj || '', Remarks: c.remarks || '' }));
  const cvShareRows = (db.taCvShares || []).map(share => ({ 'Share Date': share.sharedAt || '', Recruiter: share.recruiter || '', 'Share Status / Time': share.shareStatus || '', Company: share.company || '', Profile: share.role || '', Candidate: share.candidateName || '', Designation: share.designation || '', Location: share.location || '', 'Work Location': share.workLocation || '', Experience: share.experience || '', 'Current Company': share.currentCompany || '', 'Current CTC': share.currentCtc || '', 'Expected CTC': share.expectedCtc || '', 'Notice Period': share.noticePeriod || '', Remarks: share.remarks || '', Phone: share.phone || '', Email: share.email || '', 'CV Stage': share.cvStage || '' }));
  const reports = db.weeklyReports.filter(r => r.weekStart === weekStart);
  const weeklyRows = [];
  for (const recruiter of new Set([...candidates.flatMap(c => [c.recruiter, ...(c.interviews || []).map(i => i.recruiter)]).filter(Boolean), ...(db.taCvShares || []).map(share => share.recruiter).filter(Boolean), ...reports.map(r => r.recruiter)])) {
    for (const metric of TA_METRICS) {
      const row = { Recruiter: recruiter, Metric: metric };
      for (let offset = 0; offset < 6; offset++) {
        const date = new Date(`${weekStart}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + offset);
        const day = TA_DAYS[offset], dayKey = date.toISOString().slice(0, 10);
        const count = metric === TA_METRICS[0] ? (db.taCvShares || []).filter(share => String(share.recruiter || '').toLowerCase() === recruiter.toLowerCase() && String(share.sharedAt || '').slice(0, 10) === dayKey).length : candidates.filter(c => {
          const stage = metric === TA_METRICS[1] ? 'Shortlisted' : metric === TA_METRICS[2] ? 'Offer' : 'Joined';
          return (c.statusHistory || []).some(h => !h.supersededAt && String(h.recruiter || c.recruiter || '').toLowerCase() === recruiter.toLowerCase() && h.at.slice(0, 10) === dayKey && (LEGACY_CANDIDATE_STAGES[h.stage] || h.stage) === stage);
        }).length;
        const manual = reports.find(r => r.recruiter === recruiter)?.manual?.[metric]?.[day] || {};
        row[`${day} Count/Names`] = metric === TA_METRICS[3] ? candidates.filter(c => (c.statusHistory || []).some(h => !h.supersededAt && String(h.recruiter || c.recruiter || '').toLowerCase() === recruiter.toLowerCase() && h.at.slice(0, 10) === dayKey && (LEGACY_CANDIDATE_STAGES[h.stage] || h.stage) === 'Joined')).map(c => c.name).join(', ') : count;
        row[`${day} Target`] = manual.target ?? (metric === TA_METRICS[0] ? 4 : undefined);
        row[`${day} Achievement`] = manual.achievement;
        if (metric === TA_METRICS[0]) row[`${day} Target Ratio`] = Number(row[`${day} Target`]) > 0 ? `${Math.round(count / Number(row[`${day} Target`]) * 100)}%` : '';
      }
      weeklyRows.push(row);
    }
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(interviewRows), 'Interview Tracker');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(offerRows), 'Shortlisted Offered');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(joinedRows), 'Joined');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(weeklyRows), 'Weekly Tracker');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(cvShareRows), 'CV Shared');
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="talent-trackers-${weekStart}.xlsx"`, 'Cache-Control': 'no-store' });
  res.send(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
}));

app.get('/api/clients', asyncRoute(async (req, res) => {
  const db = await loadFresh(['clients']);
  res.json(db.clients);
}));

app.post('/api/clients', asyncRoute(async (req, res) => {
  const db = load();
  const raw = req.body || {};
  const result = cleanClientInput(raw);

  if (result.error) {
    return res.status(400).json({ error: result.error });
  }

  const b = result.clean;

  const createdAt =
    b.dateAdded
      ? new Date(`${b.dateAdded}T00:00:00.000Z`).toISOString()
      : now();

  const c = {
    id: uid(),
    name: b.name,
    company: b.company || '',
    location: b.location || '',
    website: b.website || '',
    phone: b.phone || '',
    email: b.email || '',
    alternateEmails: b.alternateEmails || [],
    optedOut: b.optedOut || false,
    communicationStatus: b.communicationStatus || (b.optedOut ? 'opted_out' : b.emailShared ? 'contacted' : 'not_contacted'),
    emailShared: b.emailShared || false,
    credentialsShared: b.credentialsShared || false,
    source: b.source || '',
    notes: b.notes || '',
    details: b.details || '',
    totalTurns: b.totalTurns ?? 0,
    stage: b.stage || 'new',
    callStatus: b.callStatus || 'not_called',
    followUp: b.followUp || '',
    lastReply: b.lastReply || '',
    dateAdded: b.dateAdded || createdAt.slice(0, 10),
    createdAt,
    updatedAt: now()
  };
  if (c.communicationStatus === 'not_contacted' && c.emailShared) c.emailShared = false;

  db.clients.push(c);
  log(db, c.id, 'created', 'Client record added', { changes: clientAuditChanges(null, clientAuditSnapshot(c)) });
  save(db);
  await flush(database);

  res.json(c);
}));

app.put('/api/clients/:id', asyncRoute(async (req, res) => {
  const result = cleanClientInput(req.body, true);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  const b = result.clean;
  const expectedUpdatedAt = typeof req.body?.expectedUpdatedAt === 'string' ? req.body.expectedUpdatedAt : '';
  let updatedClient;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Re-read the entire snapshot before each attempt because save() writes
      // related activity, task, campaign and client collections together.
      const db = await loadFresh(['clients', 'activities', 'tasks', 'deals', 'campaigns', 'templates']);
      const c = db.clients.find(x => x.id === req.params.id);
      if (!c) return res.status(404).json({ error: 'not found' });
      if (expectedUpdatedAt && expectedUpdatedAt !== (c.updatedAt || c.createdAt || '')) {
        return res.status(409).json({
          error: 'This client changed after you opened it. The latest record has been loaded; review it before trying again.',
          conflict: true,
          latest: c
        });
      }
      applyClientUpdate(db, c, b);
      save(db);
      await flush(database);
      updatedClient = c;
      break;
    } catch (error) {
      if (error.code !== 'CRM_CONCURRENT_UPDATE') throw error;
      if (attempt === 2) {
        const latestDb = await loadFresh().catch(() => null);
        const latest = latestDb?.clients.find(client => client.id === req.params.id) || null;
        return res.status(409).json({
          error: 'The CRM changed while saving. The latest data is available; review it and retry your change.',
          conflict: true,
          latest
        });
      }
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }

  res.json(updatedClient);
}));

app.post('/api/clients/bulk-update', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) {
    return res.status(400).json({ error: 'Select between 1 and 10,000 clients to update.' });
  }
  const result = cleanClientInput(req.body?.patch, true);
  if (result.error) return res.status(400).json({ error: result.error });
  const patch = result.clean;
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Provide at least one field to update.' });
  const versions = req.body?.versions;
  if (versions !== undefined && (!versions || typeof versions !== 'object' || Array.isArray(versions) || Object.values(versions).some(value => typeof value !== 'string'))) {
    return res.status(400).json({ error: 'Client versions are not valid.' });
  }

  const uniqueIds = [...new Set(ids)];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const db = await loadFresh(['clients', 'activities', 'tasks', 'deals', 'campaigns', 'templates']);
      const updatedClients = [], failures = [];
      for (const id of uniqueIds) {
        const client = db.clients.find(item => item.id === id);
        if (!client) {
          failures.push({ id, name: id, error: 'not found' });
          continue;
        }
        const expectedUpdatedAt = versions?.[id] || '';
        if (expectedUpdatedAt && expectedUpdatedAt !== (client.updatedAt || client.createdAt || '')) {
          failures.push({
            id, name: client.name,
            error: 'This client changed after you opened it. The latest record has been loaded; review it before trying again.',
            conflict: true, latest: client
          });
          continue;
        }
        updatedClients.push(applyClientUpdate(db, client, patch));
      }

      if (updatedClients.length) {
        save(db);
        await flush(database);
      }
      return res.json({ updated: updatedClients.length, clients: updatedClients, failures });
    } catch (error) {
      if (error.code !== 'CRM_CONCURRENT_UPDATE') throw error;
      if (attempt === 2) {
        return res.status(409).json({
          error: 'The CRM changed while saving. The latest data is available; review it and retry your changes.',
          conflict: true
        });
      }
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}));

app.post('/api/clients/bulk-delete', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) {
    return res.status(400).json({ error: 'Select between 1 and 10,000 clients to delete.' });
  }
  const selected = new Set(ids), db = load();
  const deletedClients = db.clients.filter(client => selected.has(client.id));
  if (!deletedClients.length) return res.json({ deleted: 0 });
  deletedClients.forEach(client => log(db, client.id, 'deleted', 'Client record deleted', {
    changes: Object.entries(clientAuditSnapshot(client)).map(([field, before]) => ({ field, label: CLIENT_AUDIT_LABELS[field] || field, before }))
  }));
  db.clients = db.clients.filter(client => !selected.has(client.id));
  db.tasks = db.tasks.filter(task => !selected.has(task.clientId));
  db.deals.forEach(deal => { if (selected.has(deal.clientId)) deal.clientId = ''; });
  save(db);
  await flush(database);
  res.json({ deleted: deletedClients.length });
}));

app.delete('/api/clients/:id', (req, res) => {
  const db = load();
  const client = db.clients.find(x => x.id === req.params.id);
  if (!client) return res.status(404).json({ error: 'not found' });
  log(db, client.id, 'deleted', 'Client record deleted', {
    changes: Object.entries(clientAuditSnapshot(client)).map(([field, before]) => ({ field, label: CLIENT_AUDIT_LABELS[field] || field, before }))
  });
  db.clients = db.clients.filter(x => x.id !== req.params.id);
  db.tasks = db.tasks.filter(t => t.clientId !== req.params.id);
  db.deals.forEach(d => {
    if (d.clientId === req.params.id) d.clientId = '';
  });
  save(db);
  res.json({ ok: true });
});

app.get('/api/clients/:id/activities', (req, res) => {
  const db = load(['activities']);
  res.json(
    db.activities
      .filter(a => a.clientId === req.params.id)
      .sort((a, b) => b.at.localeCompare(a.at))
  );
});

app.get('/api/history', (req, res) => {
  const db = load(['clients', 'activities']);
  const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const type = typeof req.query.type === 'string' ? req.query.type : '';
  const fromAt = typeof req.query.from === 'string' ? Date.parse(req.query.from) : NaN;
  const toAt = typeof req.query.to === 'string' ? Date.parse(req.query.to) : NaN;
  const limitValue = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(limitValue) ? Math.min(10000, Math.max(1, limitValue)) : 100;
  const clientsById = new Map(db.clients.map(client => [client.id, client]));
  const dayActivities = db.activities
    .map(activity => ({
      ...activity,
      clientName: activity.clientName || clientsById.get(activity.clientId)?.name || 'Deleted client'
    }))
    .filter(activity => {
      const at = Date.parse(activity.at || '');
      return (!Number.isFinite(fromAt) || at >= fromAt) && (!Number.isFinite(toAt) || at < toAt);
    });
  const summary = dayActivities.reduce((counts, activity) => {
    counts[activity.type] = (counts[activity.type] || 0) + 1;
    return counts;
  }, {});
  const activities = dayActivities
    .filter(activity => !type || (type === 'records'
      ? ['created', 'record', 'deleted'].includes(activity.type)
      : activity.type === type))
    .filter(activity => !query || [
      activity.clientName, activity.note,
      ...(activity.details?.changes || []).flatMap(change => [change.label, change.before, change.after])
    ].some(value => String(value ?? '').toLowerCase().includes(query)))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  res.json({ activities: activities.slice(0, limit), total: activities.length, limit, summary });
});

app.get('/api/notifications', (req, res) => {
  const db = load(['clients', 'tasks', 'activities', 'campaigns']);
  const notifications = [];
  const clientsById = new Map(db.clients.map(client => [client.id, client]));
  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const endToday = new Date();
  endToday.setHours(23, 59, 59, 999);
  const recentReplyCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;

  for (const client of db.clients) {
    const dueAt = Date.parse(client.followUp || '');
    if (!Number.isFinite(dueAt) || dueAt > endToday.getTime() || ['onboarded', 'rejected'].includes(client.stage) || (client.emailShared && client.credentialsShared)) continue;
    notifications.push({
      id: `followup:${client.id}:${client.followUp}`,
      type: 'followup',
      title: dueAt < startToday.getTime() ? 'Follow-up overdue' : 'Follow-up due today',
      detail: client.name || client.company || 'Client reminder',
      at: client.followUp,
      clientId: client.id
    });
  }

  for (const task of db.tasks) {
    const dueAt = Date.parse(task.dueAt || '');
    if (task.done || !Number.isFinite(dueAt) || dueAt > endToday.getTime()) continue;
    const client = clientsById.get(task.clientId);
    notifications.push({
      id: `task:${task.id}:${task.dueAt}`,
      type: 'task',
      title: dueAt < startToday.getTime() ? 'Task overdue' : 'Task due today',
      detail: `${task.title || 'Untitled task'}${client ? ` Â· ${client.name}` : ''}`,
      at: task.dueAt,
      taskId: task.id
    });
  }

  const latestReplies = new Map();
  for (const activity of db.activities) {
    const activityAt = Date.parse(activity.at);
    if (activity.type !== 'reply' || !Number.isFinite(activityAt) || activityAt < recentReplyCutoff) continue;
    const prior = latestReplies.get(activity.clientId);
    if (!prior || activityAt > Date.parse(prior.at)) latestReplies.set(activity.clientId, activity);
  }
  for (const activity of latestReplies.values()) {
    const client = clientsById.get(activity.clientId);
    if (!client) continue;
    notifications.push({
      id: `reply:${activity.id}`,
      type: 'reply',
      title: 'Client replied',
      detail: `${client.name || client.company || 'Client'}${activity.note ? ` Â· ${activity.note}` : ''}`,
      at: activity.at,
      clientId: client.id
    });
  }

  for (const campaign of db.campaigns) {
    const reviewCount = campaign.recipients?.filter(recipient => recipient.status === 'review').length || 0;
    if (!(campaign.failed > 0 || campaign.status === 'interrupted' || reviewCount > 0)) continue;
    const issues = [];
    if (campaign.failed > 0) issues.push(`${campaign.failed} failed`);
    if (reviewCount) issues.push(`${reviewCount} delivery status${reviewCount === 1 ? '' : 'es'} need review`);
    if (campaign.status === 'interrupted') issues.push('interrupted');
    notifications.push({
      id: `campaign:${campaign.id}:${campaign.failed || 0}:${reviewCount}:${campaign.status}`,
      type: 'campaign',
      title: 'Campaign needs attention',
      detail: `${campaign.subject || 'Email campaign'} Â· ${issues.join(', ')}`,
      at: campaign.updatedAt || campaign.finishedAt || campaign.at || now()
    });
  }

  notifications.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  res.json(notifications.slice(0, 100));
});

// Add a note / record a client reply. type: note | reply | call
app.post('/api/clients/:id/activity', (req, res) => {
  const db = load();
  const c = db.clients.find(x => x.id === req.params.id);

  if (!c) {
    return res.status(404).json({ error: 'not found' });
  }

  const { type = 'note', note = '' } = req.body || {};

  if (!['note', 'reply', 'call', 'whatsapp', 'linkedin'].includes(type)) {
    return res.status(400).json({ error: 'activity type is not valid' });
  }

  if (typeof note !== 'string' || note.length > 6000) {
    return res.status(400).json({
      error: 'activity note must be text no longer than 6000 characters'
    });
  }

  log(db, c.id, type, note);

  if (type === 'reply') {
    c.lastReply = note;

    if (c.stage !== 'onboarded' && c.stage !== 'rejected') {
      c.stage = 'replied';
    }
    if (/\b(unsubscribe|stop emailing|stop contacting|remove me|do not contact|don't contact|opt.?out)\b/i.test(note)) {
      c.optedOut = true;
      c.communicationStatus = 'opted_out';
      stopClientSequences(db, c.id, 'opted out');
    } else { c.communicationStatus = 'replied'; stopClientSequences(db, c.id, 'replied'); }
  }
  if (type === 'call') c.communicationStatus = c.optedOut ? 'opted_out' : 'contacted';
  if (type === 'whatsapp' || type === 'linkedin') c.communicationStatus = c.optedOut ? 'opted_out' : 'contacted';

  touchUpdatedAt(c);
  save(db);
  res.json(c);
});

 // Bulk import: [{name, company, phone, email, ...}]
// Forgiving by design: invalid values are moved into Notes instead of discarding the whole client.
app.post('/api/clients/import', (req, res) => {
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'request must be an array of clients' });
  }

  if (req.body.length > 10000) {
    return res.status(413).json({ error: 'import is limited to 10000 rows at a time' });
  }

  const db = load();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const reasons = {};

  const skip = why => {
    skipped++;
    reasons[why] = (reasons[why] || 0) + 1;
  };

  // Compare phone numbers using their last 10 digits.
  const digits = value => {
    const d = String(value || '').replace(/\D/g, '');
    return d.length > 10 ? d.slice(-10) : d;
  };

  req.body.forEach(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return skip('row is not valid');
    }

    const r = {};
    const extra = [];

    for (const [field, limit] of Object.entries(CLIENT_TEXT_LIMITS)) {
      if (raw[field] === undefined || raw[field] === null) continue;

      const text = String(raw[field]).trim();
      if (text) r[field] = text.slice(0, field === 'email' ? 5000 : limit);
    }

    const emailAsWritten = r.email || '';
    const foundEmails = emailAsWritten.match(/[^\s@,;/<>]+@[^\s@,;/<>]+\.[^\s@,;/<>]+/g) || [];
    if (foundEmails.length) {
      r.email = foundEmails[0];
      r.alternateEmails = [...new Set(foundEmails.slice(1).map(email => email.toLowerCase()))];
      if (foundEmails.length > 1 || emailAsWritten !== foundEmails[0]) extra.push(`Email as written: ${emailAsWritten}`);
    } else if (emailAsWritten) {
      extra.push(`Email as written: ${emailAsWritten}`);
      delete r.email;
    }

    if (raw.alternateEmails !== undefined) {
      const rawAlternates = Array.isArray(raw.alternateEmails) ? raw.alternateEmails : [raw.alternateEmails];
      for (const value of rawAlternates) {
        const text = String(value || '').trim();
        const matches = text.match(/[^\s@,;/<>]+@[^\s@,;/<>]+\.[^\s@,;/<>]+/g) || [];
        if (!matches.length && text) extra.push(`Alternate email as written: ${text}`);
        for (const email of matches) {
          if (!EMAIL_PATTERN.test(email) || email.length > 254) {
            extra.push(`Alternate email as written: ${email}`);
            continue;
          }
          r.alternateEmails ||= [];
          if (!sameEmail(email, r.email) && !r.alternateEmails.some(existing => sameEmail(existing, email))) r.alternateEmails.push(email);
        }
      }
    }
    if (r.alternateEmails?.length > 20) {
      extra.push(`${r.alternateEmails.length - 20} alternate email address(es) omitted`);
      r.alternateEmails = r.alternateEmails.slice(0, 20);
    }

    if (r.phone && !/\d/.test(r.phone)) {
      extra.push(`Phone as written: ${r.phone}`);
      delete r.phone;
    }

    if (r.followUp && Number.isNaN(new Date(r.followUp).getTime())) {
      extra.push(`Follow-up as written: ${r.followUp}`);
      delete r.followUp;
    }
    if (raw.details !== undefined && raw.details !== null) r.details = String(raw.details).trim().slice(0, 6000);
    if (raw.totalTurns !== undefined && raw.totalTurns !== null && raw.totalTurns !== '') {
      const totalTurns = Number(raw.totalTurns);
      if (Number.isInteger(totalTurns) && totalTurns >= 0 && totalTurns <= 100000) r.totalTurns = totalTurns;
      else extra.push(`Total Turns as written: ${raw.totalTurns}`);
    }

    if (extra.length) {
      r.notes = [r.notes, ...extra].filter(Boolean).join(' | ')
        .slice(0, CLIENT_TEXT_LIMITS.notes);
    }

    if (!r.name) r.name = r.company || r.email || r.phone || '';

    if (!r.name) {
      return skip('no name, company, email or phone in the row');
    }

    const incomingEmails = [r.email, ...(r.alternateEmails || [])].filter(Boolean);
    const phone = digits(r.phone);

    const dup = db.clients.find(c =>
      incomingEmails.some(email => emailAddresses(c).some(existing => sameEmail(existing, email))) ||
      (phone && digits(c.phone) === phone)
    );

    if (dup) {
      let changed = false;
      if (r.website !== undefined) {
        const website = r.website.trim();
        if (String(dup.website || '') !== website) {
          dup.website = website;
          changed = true;
        }
      }
      if (r.details !== undefined) {
        const details = r.details.trim();
        if (String(dup.details || '') !== details) {
          dup.details = details;
          changed = true;
        }
      }
      if (r.location !== undefined) {
        const location = r.location.trim();
        if (String(dup.location || '') !== location) {
          dup.location = location;
          changed = true;
        }
      }
      if (r.totalTurns !== undefined) {
        const totalTurns = Number(r.totalTurns);
        if (Number.isInteger(totalTurns) && totalTurns >= 0 && totalTurns <= 100000 && dup.totalTurns !== totalTurns) {
          dup.totalTurns = totalTurns;
          changed = true;
        }
      }
      if (changed) {
        touchUpdatedAt(dup);
        log(db, dup.id, 'record', 'Client record updated from spreadsheet import', {
          changes: clientAuditChanges(null, clientAuditSnapshot(dup))
        });
        updated++;
      } else {
        skip('same email or phone already exists');
      }
      return;
    }

    const createdAt =
      raw.dateAdded && !Number.isNaN(new Date(raw.dateAdded).getTime())
        ? new Date(raw.dateAdded).toISOString()
        : now();

    const c = {
      id: uid(),
      name: r.name,
      company: r.company || '',
      location: r.location || '',
      website: r.website || '',
      phone: r.phone || '',
      email: r.email || '',
      alternateEmails: r.alternateEmails || [],
      optedOut: false,
      communicationStatus: Object.hasOwn(COMMUNICATION, raw.communicationStatus) ? raw.communicationStatus : 'not_contacted',
      emailShared: r.emailShared || false,
      credentialsShared: r.credentialsShared || false,
      source: r.source || 'import',
      notes: r.notes || '',
      details: r.details || '',
      totalTurns: r.totalTurns ?? 0,
      stage: STAGES.includes(raw.stage) ? raw.stage : 'new',
      callStatus: CALLS.includes(raw.callStatus) ? raw.callStatus : 'not_called',
      followUp: r.followUp || '',
      lastReply: r.lastReply || '',
      createdAt,
      updatedAt: now()
    };

    db.clients.push(c);
    log(db, c.id, 'created', 'Client record imported', { changes: clientAuditChanges(null, clientAuditSnapshot(c)) });
    added++;
  });

  save(db);
  res.json({ added, updated, skipped, reasons });
});

// ---------- dashboard ----------
app.get('/api/dashboard', (req, res) => {
  const db = load(['clients', 'campaigns', 'activities']);
  const from = validDateOnly(String(req.query.from || '')) ? String(req.query.from) : '';
  const to = validDateOnly(String(req.query.to || '')) ? String(req.query.to) : '';
  const clientAddedDate = c => c.dateAdded || String(c.createdAt || '').slice(0, 10);
  const activityInRange = activity => {
    if (!from && !to) return true;
    const at = String(activity.at || '').slice(0, 10);
    return at && (!from || at >= from) && (!to || at <= to);
  };
  const cs = (from || to)
    ? db.clients.filter(c => {
        const added = clientAddedDate(c);
        return added && (!from || added >= from) && (!to || added <= to);
      })
    : db.clients;
  const campaigns = (from || to)
    ? db.campaigns.filter(c => {
        const at = String(c.at || '').slice(0, 10);
        return at && (!from || at >= from) && (!to || at <= to);
      })
    : db.campaigns;
  const today = new Date();
  today.setHours(23, 59, 59, 999);

  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);

  const active = cs.filter(c =>
    c.followUp && c.stage !== 'onboarded' && c.stage !== 'rejected' && !(c.emailShared && c.credentialsShared)
  );

  const due = active
    .filter(c => new Date(c.followUp) <= today)
    .sort((a, b) => a.followUp.localeCompare(b.followUp));

  const calls = {};
  CALLS.forEach(k => {
    calls[k] = cs.filter(c => CALLS.includes(c.callStatus) ? c.callStatus === k : k === 'not_called').length;
  });
  const communication = {};
  COMMUNICATION_BUCKETS.forEach(k => { communication[k] = cs.filter(c => communicationStatusOf(c) === k).length; });
  const communicationSummary = {
    totalCommunication: cs.filter(client => {
      const bucket = communicationStatusOf(client);
      return (client.stage || 'new') !== 'new' || bucket !== 'not_contacted';
    }).length,
    contacted: cs.filter(client => {
      // All progressed pipeline stages count as contacted, including replied,
      // onboarded and said-no clients. New clients count once touched.
      const bucket = communicationStatusOf(client);
      return (client.stage || 'new') !== 'new' || bucket !== 'not_contacted';
    }).length,
    interested: cs.filter(isCommunicationInterested).length,
    notInterested: (() => {
      if (!(from || to)) return cs.filter(isCommunicationNotInterested).length;
      const notInterestedClientIds = new Set();
      db.activities.filter(activityInRange).forEach(activity => {
        (activity.details?.changes || []).forEach(change => {
          if (change.field === 'communicationStatus' && change.after === 'not_interested' && activity.clientId) {
            notInterestedClientIds.add(activity.clientId);
          }
        });
      });
      return notInterestedClientIds.size;
    })(),
    connectLater: communication.connect_later,
    outcomes: communication
  };
  const currentClientIds = new Set(cs.map(client => client.id));
  const sentEmailClientIds = new Set(
    db.activities
      .filter(activity =>
        activity.type === 'mail' &&
        activity.deliveryStatus !== 'simulated' &&
        activityInRange(activity) &&
        typeof activity.clientId === 'string' &&
        currentClientIds.has(activity.clientId)
      )
      .map(activity => activity.clientId)
  );
  const sentEmailCount = (from || to)
    ? sentEmailClientIds.size
    : cs.filter(isEmailShared).length;

  const stages = {};
  STAGES.forEach(k => {
    stages[k] = cs.filter(c => STAGES.includes(c.stage) ? c.stage === k : k === 'new').length;
  });

  res.json({
    total: cs.length,
    from,
    to,
    emailShared: cs.filter(isEmailShared).length,
    emailSent: sentEmailCount,
    credentialsShared: cs.filter(c => c.credentialsShared === true).length,
    emailSharedClients: cs.filter(isEmailShared).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6),
    credentialsSharedClients: cs.filter(c => c.credentialsShared === true).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6),
    stages,
    processing: cs.filter(c => c.stage === 'contacted').length,
    calls,
    communication,
    communicationSummary,
    overdue: due.filter(c => new Date(c.followUp) < startToday).length,
    dueToday: due.filter(c => new Date(c.followUp) >= startToday).length,
    reminders: due.slice(0, 8),
    upcoming: active
      .filter(c => new Date(c.followUp) > today)
      .sort((a, b) => a.followUp.localeCompare(b.followUp))
      .slice(0, 5),
    replied: cs
      .filter(c => c.stage === 'replied')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6),
    onboarded: cs
      .filter(c => c.stage === 'onboarded')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6),
    rejected: cs
      .filter(c => c.stage === 'rejected')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6),
    campaigns: campaigns.slice(-4).reverse()
  });
});

// ---------- settings ----------
app.get('/api/settings', (req, res) => {
  const s = load(['settings']).settings;

  res.json({
    ...s,
    smtp: { ...s.smtp, pass: s.smtp.pass ? '********' : '' },
    whatsapp: { ...s.whatsapp, accessToken: s.whatsapp.accessToken ? '********' : '', verifyToken: s.whatsapp.verifyToken ? '********' : '', appSecret: s.whatsapp.appSecret ? '********' : '' },
    theme: s.theme || 'light',
    ai: {
      model: s.ai.model,
      provider: s.ai.provider === 'groq' ? 'gemini' : (s.ai.provider || 'gemini'),
      baseUrl: s.ai.baseUrl || '',
      apiKey: s.ai.apiKey ? '********' : '',
      envKeyConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.AI_API_KEY)
    }
  });
});

app.put('/api/settings', (req, res) => {
  const db = load();
  const b = req.body;

  if (!b || typeof b !== 'object' || Array.isArray(b)) {
    return res.status(400).json({ error: 'settings must be an object' });
  }

  if (b.company !== undefined) {
    if (typeof b.company !== 'string' || b.company.trim().length > 120) {
      return res.status(400).json({ error: 'company must be text no longer than 120 characters' });
    }
    db.settings.company = b.company.trim();
  }

  if (b.currency !== undefined) {
    if (typeof b.currency !== 'string' || !b.currency.trim() || b.currency.trim().length > 4) {
      return res.status(400).json({ error: 'currency must be 1 to 4 characters' });
    }
    db.settings.currency = b.currency.trim();
  }

  if (b.ai) {
    if (typeof b.ai !== 'object' || Array.isArray(b.ai)) {
      return res.status(400).json({ error: 'AI settings must be an object' });
    }

    if (b.ai.apiKey !== undefined && b.ai.apiKey !== '********') {
      if (typeof b.ai.apiKey !== 'string' || b.ai.apiKey.trim().length > 500) {
        return res.status(400).json({ error: 'AI key must be text no longer than 500 characters' });
      }
      db.settings.ai.apiKey = b.ai.apiKey.trim();
    }

    if (b.ai.model !== undefined) {
      if (typeof b.ai.model !== 'string' || b.ai.model.trim().length > 80) {
        return res.status(400).json({ error: 'AI model must be text no longer than 80 characters' });
      }
      db.settings.ai.model = b.ai.model.trim();
    }
    if (b.ai.provider !== undefined) {
      if (!['gemini', 'openai-compatible'].includes(b.ai.provider)) return res.status(400).json({ error: 'AI provider must be gemini or openai-compatible' });
      db.settings.ai.provider = b.ai.provider;
    }
    if (b.ai.baseUrl !== undefined) {
      if (typeof b.ai.baseUrl !== 'string' || b.ai.baseUrl.trim().length > 300) return res.status(400).json({ error: 'AI API URL must be text no longer than 300 characters' });
      const baseUrl = b.ai.baseUrl.trim().replace(/\/$/, '');
      if (baseUrl) {
        let parsed; try { parsed = new URL(baseUrl); } catch { return res.status(400).json({ error: 'AI API URL must be a valid HTTPS URL' }); }
        if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) return res.status(400).json({ error: 'AI API URL must use HTTPS' });
      }
      db.settings.ai.baseUrl = baseUrl;
    }
  }

  if (b.whatsapp) {
    if (typeof b.whatsapp !== 'object' || Array.isArray(b.whatsapp)) return res.status(400).json({ error: 'WhatsApp settings must be an object' });
    const fields = { accessToken: 2000, phoneNumberId: 100, apiVersion: 20, verifyToken: 200, appSecret: 500 };
    const next = { ...db.settings.whatsapp };
    for (const [field, max] of Object.entries(fields)) {
      const value = b.whatsapp[field];
      if (value === undefined || (['accessToken', 'verifyToken', 'appSecret'].includes(field) && value === '********')) continue;
      if (typeof value !== 'string' || value.length > max) return res.status(400).json({ error: `WhatsApp ${field} must be text no longer than ${max} characters` });
      next[field] = value.trim();
    }
    if (next.apiVersion && !/^v\d+\.\d+$/.test(next.apiVersion)) return res.status(400).json({ error: 'WhatsApp API version must look like vXX.X' });
    db.settings.whatsapp = next;
  }

  if (b.theme !== undefined) {
    if (!['light', 'dark'].includes(b.theme)) return res.status(400).json({ error: 'theme must be light or dark' });
    db.settings.theme = b.theme;
  }

  if (b.smtp) {
    if (typeof b.smtp !== 'object' || Array.isArray(b.smtp)) {
      return res.status(400).json({ error: 'SMTP settings must be an object' });
    }

    const stringFields = { host: 255, user: 320, pass: 1000, from: 320 };
    const clean = {};

    for (const [field, limit] of Object.entries(stringFields)) {
      if (b.smtp[field] === undefined ||
          (field === 'pass' && b.smtp.pass === '********')) continue;

      if (typeof b.smtp[field] !== 'string' || b.smtp[field].length > limit) {
        return res.status(400).json({
          error: `${field} must be text no longer than ${limit} characters`
        });
      }

      clean[field] = field === 'pass' ? b.smtp[field] : b.smtp[field].trim();
    }

    if (b.smtp.port !== undefined) {
      const port = Number(b.smtp.port);

      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return res.status(400).json({ error: 'SMTP port must be between 1 and 65535' });
      }

      clean.port = port;
    }

    if (b.smtp.secure !== undefined) {
      if (typeof b.smtp.secure !== 'boolean') {
        return res.status(400).json({ error: 'SMTP secure must be true or false' });
      }

      clean.secure = b.smtp.secure;
    }

    const keepPass = b.smtp.pass === '********' || b.smtp.pass === undefined;

    db.settings.smtp = {
      ...db.settings.smtp,
      ...clean,
      pass: keepPass ? db.settings.smtp.pass : clean.pass
    };
  }

  save(db);
  res.json({ ok: true });
});

// Official WhatsApp Cloud API: credentials are kept in encrypted CRM settings.
function whatsappSettings() { return load().settings.whatsapp || {}; }
function whatsappConfigured(w) { return Boolean(w.accessToken && w.phoneNumberId && w.apiVersion); }
app.get('/api/whatsapp/status', (req, res) => {
  const w = whatsappSettings();
  res.json({ configured: whatsappConfigured(w), webhookConfigured: Boolean(w.appSecret && w.verifyToken), phoneNumberId: w.phoneNumberId || '' });
});
app.post('/api/whatsapp/test', asyncRoute(async (req, res) => {
  const w = whatsappSettings();
  if (!whatsappConfigured(w)) return res.status(400).json({ error: 'Save the WhatsApp access token, phone number ID, and API version in Settings first.' });
  const r = await fetch(`https://graph.facebook.com/${w.apiVersion}/${encodeURIComponent(w.phoneNumberId)}?fields=display_phone_number,verified_name`, { headers: { Authorization: `Bearer ${w.accessToken}` }, signal: AbortSignal.timeout(15000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return res.status(502).json({ error: data.error?.message || 'WhatsApp connection test failed.' });
  res.json({ ok: true, phone: data.display_phone_number || '', name: data.verified_name || '' });
}));
app.post('/api/whatsapp/send', asyncRoute(async (req, res) => {
  const { clientId, message = '' } = req.body || {};
  const db = load(), c = db.clients.find(x => x.id === clientId), w = db.settings.whatsapp || {};
  if (!c) return res.status(404).json({ error: 'client not found' });
  if (c.communicationStatus === 'not_interested') return res.status(409).json({ error: 'this client is marked not interested in communication' });
  if (!c.phone) return res.status(400).json({ error: 'this client has no phone number' });
  if (!message.trim() || message.length > 6000) return res.status(400).json({ error: 'message must be text no longer than 6000 characters' });
  if (!whatsappConfigured(w)) return res.status(400).json({ error: 'WhatsApp Cloud API is not configured in Settings.' });
  const cleanPhone = c.phone.replace(/\D/g, '');
  const digits = cleanPhone.length === 10 ? '91' + cleanPhone : cleanPhone;
  const response = await fetch(`https://graph.facebook.com/${w.apiVersion}/${encodeURIComponent(w.phoneNumberId)}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${w.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: digits, type: 'text', text: { preview_url: false, body: message.trim() } }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) return res.status(502).json({ error: result.error?.message || 'WhatsApp message was not accepted.' });
  const messageId = result.messages?.[0]?.id || '';
  const activity = { id: uid(), clientId: c.id, type: 'whatsapp', note: `WhatsApp API accepted message${messageId ? ` (${messageId})` : ''}: ${message.trim()}`, providerMessageId: messageId, deliveryStatus: 'accepted', at: now() };
  db.activities.push(activity); c.communicationStatus = 'contacted'; touchUpdatedAt(c); save(db);
  res.json({ ok: true, status: 'accepted', messageId });
}));

// Meta calls this public endpoint to verify subscriptions and deliver signed status updates.
app.get('/api/webhooks/whatsapp', (req, res) => {
  const w = whatsappSettings();
  if (req.query['hub.mode'] === 'subscribe' && w.verifyToken && req.query['hub.verify_token'] === w.verifyToken) return res.status(200).send(req.query['hub.challenge'] || '');
  res.sendStatus(403);
});
app.post('/api/webhooks/whatsapp', (req, res) => {
  const w = whatsappSettings(), signature = String(req.headers['x-hub-signature-256'] || ''), secret = w.appSecret || '';
  if (!secret || !signature.startsWith('sha256=')) return res.sendStatus(401);
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody || Buffer.alloc(0)).digest('hex');
  const a = Buffer.from(signature), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
  const db = load(); let changed = false;
  for (const entry of req.body?.entry || []) for (const change of entry.changes || []) {
    for (const status of change.value?.statuses || []) {
      const activity = db.activities.find(a => a.type === 'whatsapp' && a.providerMessageId === status.id);
      if (activity) { activity.deliveryStatus = status.status; activity.statusAt = status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : now(); changed = true; }
    }
    for (const message of change.value?.messages || []) {
      const phone = String(message.from || '').replace(/\D/g, '');
      if (!phone || !message.text?.body) continue;
      const client = db.clients.find(c => {
        const savedPhone = String(c.phone || '').replace(/\D/g, '');
        return savedPhone && (savedPhone.endsWith(phone) || phone.endsWith(savedPhone));
      });
      if (!client) continue;
      client.lastReply = message.text.body;
      if (!['onboarded', 'rejected'].includes(client.stage)) client.stage = 'replied';
      client.communicationStatus = /\b(unsubscribe|stop|remove me|do not contact|don't contact|opt.?out)\b/i.test(message.text.body) ? 'opted_out' : 'replied';
      client.optedOut = client.communicationStatus === 'opted_out'; touchUpdatedAt(client);
      log(db, client.id, 'reply', `WhatsApp reply: ${message.text.body}`);
      stopClientSequences(db, client.id, client.optedOut ? 'opted out' : 'replied'); changed = true;
    }
  }
  if (changed) save(db);
  res.sendStatus(200);
});

 // ---------- mass mailing ----------
function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments)) return [];
  return attachments.map(att => {
    if (!att || typeof att !== 'object') return null;
    const data = typeof att.data === 'string' ? att.data : '';
    if (!data) return null;
    return {
      filename: String(att.filename || 'attachment'),
      contentType: String(att.contentType || att.content_type || 'application/octet-stream'),
      data
    };
  }).filter(Boolean).slice(0, 10);
}

const fill = (t, c) =>
  String(t).replace(/{{\s*(name|company|email|phone|client\s*name|company\s*name|contact\s*person)\s*}}/gi,
    (_, k) => {
      const key = String(k).toLowerCase().replace(/\s+/g, ' ');
      if (key === 'client name') return c.name || '';
      if (key === 'company name') return c.company || '';
      if (key === 'contact person') return c.name || '';
      return c[key] || '';
    });

const esc = s =>
  String(s).replace(/[&<>]/g, m => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;'
  }[m]));

function emailHtml(text) {
  const message = esc(text).replace(/\n/g, '<br>');
  return `<div style="font-family:Arial,sans-serif;line-height:1.5">${message}</div><div style="margin-top:20px"><a href="https://rightheadindia.in" style="text-decoration:none"><img src="https://i0.wp.com/rightheadindia.in/wp-content/uploads/2021/10/footer-logo.png?fit=139%2C75&amp;ssl=1" alt="Right Head" width="139" height="75" style="display:block;width:139px;height:75px;border:0"></a></div>`;
}

function formatMailDeliveryProblem(email, error) {
  const detail = String(error || 'Email delivery failed');
  const addressFailure = isMailAddressProblem(error);
  return `${email}: ${addressFailure ? 'Address problem: ' : ''}${detail}`;
}

function isMailAddressProblem(error) {
  const detail = error?.message ? String(error.message) : String(error || '');
  return /address not found|delivery (?:incomplete|failed)|(?:invalid|unknown|non.?existent|not found|no such|bad|routable|undeliverable).{0,40}(?:recipient|user|mailbox|email|address)|(?:recipient|user|mailbox|email|address).{0,40}(?:invalid|unknown|non.?existent|not found|no such|rejected|undeliverable)|\b5\.1\.[0-9]\b|\b550(?:\s|$)/i.test(detail);
}

function followUpDueToday(client) {
  if (!client.followUp || ['onboarded', 'rejected'].includes(client.stage) || isFinalReminderPending(client)) return false;
  const endToday = new Date();
  endToday.setHours(23, 59, 59, 999);
  const workingDate = workingFollowUpDate(client.followUp);
  return workingDate && workingDate <= endToday;
}

const FINAL_REMINDER_NUMBER = 4;
const FINAL_REMINDER_WAIT_HOURS = 48;
function isFinalReminderPending(client) {
  if (!client?.finalReminderAt || ['replied', 'onboarded', 'rejected'].includes(client.stage) || ['replied', 'not_interested'].includes(client.communicationStatus)) return false;
  const sentAt = Date.parse(client.finalReminderAt);
  return Number.isFinite(sentAt);
}
function hasReplyAfter(db, clientId, sentAt) {
  const sentTime = Date.parse(sentAt || '');
  if (!Number.isFinite(sentTime)) return false;
  return db.activities.some(activity => activity.clientId === clientId && activity.type === 'reply' && Date.parse(activity.at || '') >= sentTime);
}

function mailStage(client) {
  return STAGES.includes(client?.stage) ? client.stage : 'new';
}

function audience(db, audienceKey) {
  let list = db.clients.filter(c => sendableEmailAddresses(c).length && (audienceKey === 'rejected' || c.stage !== 'rejected') && !c.optedOut && c.communicationStatus !== 'opted_out' && !isFinalReminderPending(c));
  if (audienceKey === 'all' || audienceKey === 'selected') return list;
  if (audienceKey === 'due_followups') {
    return list.filter(followUpDueToday);
  }
  return list.filter(c => c.stage === audienceKey);
}
function resolveMailTargets(db, audienceKey, options = {}) {
  const eligible = audience(db, audienceKey);
  const eligibleById = new Map(eligible.map(client => [client.id, client]));
  const requested = Array.isArray(options.recipients) && options.recipients.length
    ? options.recipients
    : Array.isArray(options.clientIds)
      ? options.clientIds.map(clientId => ({ clientId }))
      : eligible.map(client => ({ clientId: client.id }));
  if (!requested.length) return { error: 'Select at least one client email address.' };
  if (requested.length > 5000) return { error: 'A campaign is limited to 5000 recipient addresses.' };
  const targets = [], seenEmails = new Set();
  for (const item of requested) {
    if (!item || typeof item !== 'object' || typeof item.clientId !== 'string') return { error: 'Each recipient must include a valid client.' };
    const client = eligibleById.get(item.clientId);
    if (!client) continue;
    const available = sendableEmailAddresses(client);
    const email = item.email === undefined ? available[0] : typeof item.email === 'string' ? item.email.trim() : '';
    if (!email || !available.some(address => sameEmail(address, email))) return { error: `Email address is not saved for ${client.name}.` };
    const normalizedEmail = email.toLowerCase();
    if (seenEmails.has(normalizedEmail)) continue;
    seenEmails.add(normalizedEmail);
    targets.push({ client, email });
  }
  return { targets };
}

app.get('/api/mail/audience/:key', (req, res) => {
  const eligible = audience(load(), req.params.key);
  if (req.params.key !== 'due_followups') return res.json({ count: eligible.length });
  const byStage = Object.fromEntries(STAGES.filter(stage => !['onboarded', 'rejected'].includes(stage)).map(stage => [stage, 0]));
  eligible.forEach(client => { byStage[mailStage(client)]++; });
  res.json({ count: eligible.length, byStage });
});

// The selected-client mail dialog and Mass Mailing share this sending setup.
// Expose only readiness and the visible sender address, never provider secrets.
app.get('/api/mail/status', (req, res) => {
  const smtp = load().settings.smtp || {};
  const gmail = gmailConfigured();
  const smtpReady = Boolean(smtp.host && smtp.user && smtp.pass);
  const resend = Boolean((process.env.RESEND_API_KEY || '').trim());
  const configured = gmail || smtpReady || resend;
  const from = gmail
    ? ((process.env.GMAIL_FROM || '').trim() || 'contact@righthead.in')
    : smtpReady
      ? (smtp.from || smtp.user)
      : resend
        ? ((process.env.RESEND_FROM_EMAIL || '').trim() || '')
        : '';
  res.json({ configured, from, method: gmail ? 'Gmail' : smtpReady ? 'SMTP' : resend ? 'Resend' : '' });
});

app.get('/api/campaigns', (req, res) => {
  res.json(load(['campaigns']).campaigns.slice().reverse());
});

app.get('/api/mail/thread', (req, res) => {
  const { clientId = '', email = '' } = req.query || {};
  const db = load();
  const client = db.clients.find(item => item.id === clientId);
  if (!client) return res.status(404).json({ error: 'client not found' });
  if (typeof email !== 'string' || !emailAddresses(client).some(address => sameEmail(address, email))) {
    return res.status(400).json({ error: 'choose an email address saved for this client' });
  }
  const thread = mailThreadContext(db, client.id, email);
  res.json({
    hasHistory: thread.hasHistory,
    nextFollowUpNumber: thread.nextFollowUpNumber,
    threadSubject: thread.threadSubject,
    canReply: Boolean(thread.messageId || thread.gmailThreadId)
  });
});

app.post('/api/mail/follow-up-preview', (req, res) => {
  const db = load();
  const audienceKey = typeof req.body?.audience === 'string' ? req.body.audience : 'selected';
  const requested = req.body?.recipients;
  if (!['all', 'selected', 'due_followups', ...STAGES.filter(stage => stage !== 'rejected')].includes(audienceKey)) {
    return res.status(400).json({ error: 'Choose a valid audience to preview reminders.' });
  }
  if (audienceKey === 'selected' && (!Array.isArray(requested) || !requested.length)) {
    return res.status(400).json({ error: 'Select at least one client email address.' });
  }
  const resolved = resolveMailTargets(db, audienceKey, audienceKey === 'selected' ? { recipients: requested } : {});
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const recipients = resolved.targets.map(({ client, email }) => ({
    clientId: client.id,
    clientName: client.name || client.company || email,
    ...numberedFollowUpStatus(db, client, email, { 1: true, 2: true, 3: true, 4: true })
  }));
  res.json({ recipients, ignored: audienceKey === 'selected' ? requested.length - recipients.length : 0 });
});

const FINAL_REPLY_WAIT_DAYS = 2;
function updateSequenceNextRun(campaign) {
  const dates = (campaign.recipients || [])
    .filter(r => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(r.status))
    .map(r => r.retryAt || r.runAt || campaign.nextRunAt)
    .filter(Boolean)
    .filter(value => Number.isFinite(new Date(value).getTime()))
    .map(value => workingFollowUpIso(value))
    .filter(Boolean);
  campaign.nextRunAt = dates.sort()[0] || '';
}
function sameSequenceRecipient(a, b) {
  return a.clientId === b.clientId && sameEmail(a.email || '', b.email || '');
}
function validSequenceSteps(steps) {
  return Array.isArray(steps) && steps.length === SEQUENCE_DAYS.length && steps.every(s =>
    s && typeof s.subject === 'string' && s.subject.trim() && s.subject.length <= 300 &&
    typeof s.body === 'string' && s.body.trim() && s.body.length <= 20000
  );
}
app.post('/api/sequences', (req, res) => {
  const b = req.body || {};
  const key = b.audience || 'all';
  if (!['all', 'selected', 'due_followups', ...STAGES.filter(stage => stage !== 'rejected')].includes(key)) return res.status(400).json({ error: 'unknown audience' });
  if (!validSequenceSteps(b.steps)) return res.status(400).json({ error: 'Provide five personalized sequence emails for the initial email and four 48-hour follow-ups.' });
  if (b.replyToLast !== undefined && typeof b.replyToLast !== 'boolean') return res.status(400).json({ error: 'replyToLast must be true or false' });
  if (key === 'selected' && !((Array.isArray(b.recipients) && b.recipients.length) || (Array.isArray(b.clientIds) && b.clientIds.length))) {
    return res.status(400).json({ error: 'Select at least one eligible client for this sequence.' });
  }
  const db = load();
  const result = resolveMailTargets(db, key, b);
  if (result.error) return res.status(400).json({ error: result.error });
  const list = result.targets;
  if (key === 'selected' && !list.length) return res.status(400).json({ error: 'No selected clients have an eligible email address. Red Zone and opted-out clients cannot be mailed.' });
  const campaign = {
    id: uid(), at: now(), subject: b.steps[0].subject.trim(), audience: key, total: list.length,
    sent: 0, failed: 0, skipped: 0, errors: [], simulated: false,
    replyToLast: b.replyToLast === true,
    type: 'sequence', status: list.length ? 'paused' : 'complete', steps: b.steps.map((s, i) => ({ day: SEQUENCE_DAYS[i], subject: s.subject.trim(), body: s.body.trim() })),
    finalOutcome: { action: 'move_to_red_zone_if_no_reply', waitDays: FINAL_REPLY_WAIT_DAYS },
    recipients: list.map(({ client, email }) => ({ clientId: client.id, email, nextStep: 0, status: 'active', attempts: 0, retryAt: '', runAt: '' })),
    createdAt: now(), finishedAt: '', nextRunAt: ''
  };
  db.campaigns.push(campaign); save(db); res.json(campaign);
});
app.post('/api/campaigns/:id/schedule', asyncRoute(async (req, res) => {
  const db = load();
  const campaign = db.campaigns.find(item => item.id === req.params.id && item.type === 'sequence');
  if (!campaign) return res.status(404).json({ error: 'sequence not found' });
  if (!['active', 'paused', 'interrupted'].includes(campaign.status)) {
    return res.status(409).json({ error: 'Only an active or paused sequence can be rescheduled.' });
  }
  const raw = req.body?.nextRunAt;
  const nextRun = typeof raw === 'string' ? new Date(raw) : null;
  if (!nextRun || Number.isNaN(nextRun.getTime())) {
    return res.status(400).json({ error: 'Choose a valid next run date and time.' });
  }
  const normalizedNextRun = workingFollowUpDate(nextRun);
  const remaining = campaign.recipients.filter(recipient =>
    ['active', 'retry', 'awaiting_outcome'].includes(recipient.status)
  );
  if (!remaining.length) return res.status(409).json({ error: 'This sequence has no remaining email steps.' });
  const firstStepDay = Math.min(...remaining.map(recipient =>
    campaign.steps[recipient.nextStep]?.day ?? 0
  ));
  for (const recipient of remaining) {
    const dueDay = campaign.steps[recipient.nextStep]?.day ?? 0;
    recipient.retryAt = '';
    recipient.runAt = workingFollowUpIso(new Date(normalizedNextRun.getTime() + (dueDay - firstStepDay) * 864e5));
  }
  campaign.nextRunAt = normalizedNextRun.toISOString();
  campaign.updatedAt = now();
  save(db);
  await flush(database);
  res.json(campaign);
}));
app.post('/api/campaigns/:id/action', (req, res) => {
  const db = load(), c = db.campaigns.find(x => x.id === req.params.id);
  if (!c || c.type !== 'sequence') return res.status(404).json({ error: 'sequence not found' });
  const { action } = req.body || {};
  if (action === 'reschedule') {
    if (!['active', 'paused', 'interrupted'].includes(c.status)) return res.status(409).json({ error: 'Only an active or paused sequence can be rescheduled.' });
    const raw = req.body?.nextRunAt;
    const nextRun = typeof raw === 'string' ? new Date(raw) : null;
    if (!nextRun || Number.isNaN(nextRun.getTime())) return res.status(400).json({ error: 'Choose a valid next run date and time.' });
    const normalizedNextRun = workingFollowUpDate(nextRun);
    const remaining = c.recipients.filter(r => ['active', 'retry', 'awaiting_outcome'].includes(r.status));
    if (!remaining.length) return res.status(409).json({ error: 'This sequence has no remaining email steps.' });
    const baseStepDay = Math.min(...remaining.map(r => c.steps[r.nextStep]?.day ?? 0));
    for (const recipient of remaining) {
      const dueDay = c.steps[recipient.nextStep]?.day ?? 0;
      recipient.retryAt = '';
      recipient.runAt = workingFollowUpIso(new Date(normalizedNextRun.getTime() + (dueDay - baseStepDay) * 864e5));
    }
    c.nextRunAt = normalizedNextRun.toISOString();
  } else if (action === 'edit') {
    if (!validSequenceSteps(req.body.steps)) return res.status(400).json({ error: 'Provide five valid sequence emails.' });
    if (!['paused', 'stopped'].includes(c.status)) return res.status(409).json({ error: 'Pause the sequence before editing it.' });
    c.steps = req.body.steps.map((s, i) => ({ day: SEQUENCE_DAYS[i], subject: s.subject.trim(), body: s.body.trim() }));
    c.subject = c.steps[0].subject;
    if (c.status === 'stopped') {
      c.recipients.forEach(r => { if (r.status === 'stopped' && r.nextStep < c.steps.length) r.status = 'active'; });
      c.status = 'paused'; c.finishedAt = '';
    }
  } else if (action === 'start' || action === 'resume') {
    if (!['paused', 'interrupted'].includes(c.status)) return res.status(409).json({ error: 'Only a paused sequence can be started or resumed.' });
    const uncertain = c.recipients.filter(r => r.status === 'review');
    uncertain.forEach(r => { r.status = 'skipped'; r.stopReason = 'uncertain delivery skipped to prevent duplicate'; });
    c.skipped = (c.skipped || 0) + uncertain.length;
    const remaining = c.recipients.find(r => ['active', 'retry', 'awaiting_outcome'].includes(r.status));
    if (!remaining) { c.status = 'complete'; c.finishedAt = now(); c.nextRunAt = ''; c.updatedAt = now(); save(db); return res.json(c); }
    c.status = 'active'; c.startedAt ||= now();
    const startMs = Date.now();
    for (const r of c.recipients) {
      if (r.status !== 'active') continue;
      const dueDay = c.steps[r.nextStep]?.day ?? 0;
      const previousDay = c.steps[r.nextStep - 1]?.day ?? 0;
      r.runAt = workingFollowUpIso(new Date(startMs + (dueDay - previousDay) * 864e5));
    }
    updateSequenceNextRun(c);
    c.finishedAt = '';
  } else if (action === 'pause') {
    if (c.status !== 'active') return res.status(409).json({ error: 'Only an active sequence can be paused.' });
    c.status = 'paused';
  } else if (action === 'stop') {
    c.status = 'stopped'; c.finishedAt = now();
    c.recipients.forEach(r => {
      if (['active', 'retry', 'awaiting_outcome'].includes(r.status)) {
        r.status = 'stopped'; r.runAt = ''; r.retryAt = '';
      }
    });
    c.nextRunAt = '';
  } else return res.status(400).json({ error: 'action must be start, pause, resume, stop or edit' });
  c.updatedAt = now(); save(db); res.json(c);
  if (action === 'start' || action === 'resume') setImmediate(() => { void runSequenceScheduler(); });
});

function buildTransport(s) {
  const port = Number(s.port) || 587;
  const host = String(s.host || '').trim();
  const secure = port === 465 ? true :
    (port === 587 || port === 25 ? false : !!s.secure);
  const pass = /gmail|googlemail/i.test(host)
    ? String(s.pass || '').replace(/\s+/g, '')
    : String(s.pass || '');

  return nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: !secure && port !== 25,
    auth: { user: String(s.user || '').trim(), pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    tls: { servername: host }
  });
}

function smtpErrorMessage(e) {
  const code = e && e.code;
  const resp = (e && e.response) || '';
  const msg = String((e && e.message) || 'unknown error');

  if (code === 'EAUTH' || /535|534|auth/i.test(resp + msg)) {
    return 'Login rejected. For Gmail use an App Password, not your normal password.';
  }
  if (code === 'ENOTFOUND' || code === 'EDNS') {
    return 'SMTP host not found. Check the server name, e.g. smtp.gmail.com.';
  }
  if (code === 'ECONNREFUSED') {
    return 'Connection refused. Check port 587 or 465 and hosting restrictions.';
  }
  if (/timed? ?out/i.test(msg)) {
    return 'Connection timed out. Check the SMTP host, port, and hosting restrictions.';
  }
  if (/wrong version number|ssl routines|packet length/i.test(msg)) {
    return 'SSL/TLS mismatch. Use port 587 with Secure = No, or port 465 with Secure = Yes.';
  }
  if (/self.signed|certificate|altnames/i.test(msg)) {
    return 'Mail server certificate error: ' + msg;
  }
  if (code === 'EENVELOPE' || (/Invalid (recipient|sender)|From/i.test(msg) && /address/i.test(msg))) {
    return 'Sender or recipient address is invalid: ' + msg;
  }
  return msg.slice(0, 300);
}

function smtpTransport(db) {
  const s = db.settings.smtp;
  if (!(s.host && s.user && s.pass)) return null;
  return buildTransport(s);
}

// ---------- Gmail API sender (free, HTTPS, no SMTP port issues) ----------
function gmailConfigured() {
  return Boolean(
    (process.env.GMAIL_CLIENT_ID || '').trim() &&
    (process.env.GMAIL_CLIENT_SECRET || '').trim() &&
    (process.env.GMAIL_REFRESH_TOKEN || '').trim()
  );
}

async function sendSharedEmailNotification(db, client, type) {
  const s = db.settings.smtp || {};
  const smtpConfigured = Boolean(s.host && s.user && s.pass);
  const useGmail = gmailConfigured();
  const resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());
  const configured = useGmail || smtpConfigured || resendConfigured;

  if (!configured) return false;

  const clientEmail = (client.email || '').trim();
  if (!clientEmail) return false;

  const clientName = client.name || client.company || 'Client';
  const companyName = db.settings.company || 'Our Company';

  let subject, html;
  if (type === 'shared') {
    subject = `${companyName} has shared information with you`;
    html = `<p>Dear ${clientName},</p>
<p>We have shared some information with you. Please log in to your client portal to view the details.</p>
<p>If you have any questions, please don't hesitate to reach out.</p>
<p>Best regards,<br>${companyName}</p>`;
  } else if (type === 'credentials') {
    subject = `${companyName} has shared your credentials`;
    html = `<p>Dear ${clientName},</p>
<p>Your login credentials have been shared with you. Please check your email for the details and log in to your client portal.</p>
<p>For security reasons, we recommend changing your password after your first login.</p>
<p>Best regards,<br>${companyName}</p>`;
  } else {
    return false;
  }

  const mail = {
    from: s.from || s.user || process.env.RESEND_FROM_EMAIL || 'noreply@righthead.in',
    to: clientEmail,
    subject,
    html
  };

  try {
    if (useGmail) await sendWithGmail(mail);
    else if (smtpConfigured) await buildTransport(s).sendMail({ ...mail, from: s.from || s.user, replyTo: s.from || s.user });
    else await sendWithResend(mail);
    return true;
  } catch (error) {
    console.error(`Failed to send ${type} email notification:`, error.message);
    return false;
  }
}

async function sendWithGmail({ to, subject, text, html, replyTo = '', threading = {}, attachments = [] }) {
  const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.GMAIL_REFRESH_TOKEN || '').trim();
  const from = (process.env.GMAIL_FROM || '').trim() || 'contact@righthead.in';
  const messageId = threading.messageId || createMailMessageId();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, or GMAIL_REFRESH_TOKEN environment variable.');
  }

  // Step 1: Get a fresh access token using the refresh token
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(10000)
  });

  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error('Gmail OAuth2 token refresh failed: ' + (tokenData.error_description || tokenData.error || tokenRes.status));
  }

  const accessToken = tokenData.access_token;

  // Step 2: Build an RFC 2822 email message
  const boundary = `alternative_${Date.now().toString(36)}`;
  const encodedSubject = `=?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`;
  const rawMessage = [
    `From: ${from}`,
    `To: ${to}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodedSubject}`,
    `Message-ID: ${messageId}`,
    ...(threading.inReplyTo ? [`In-Reply-To: ${threading.inReplyTo}`] : []),
    ...(threading.references?.length ? [`References: ${threading.references.join(' ')}`] : []),
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    '',
    text,
    '',
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    '',
    html,
    '',
    ...(attachments.length ? attachments.map(att => [
      `--${boundary}`,
      `Content-Type: ${att.contentType || 'application/octet-stream'}; name="${att.filename.replace(/"/g, '_')}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${att.filename.replace(/"/g, '_')}"`,
      '',
      Buffer.from(att.data || '').toString('base64'),
      ''
    ]) : []),
    `--${boundary}--`
  ].join('\r\n');

  // Step 3: Base64url encode and send via Gmail API (HTTPS, port 443)
  const encoded = Buffer.from(rawMessage)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ raw: encoded, ...(threading.gmailThreadId ? { threadId: threading.gmailThreadId } : {}) }),
    signal: AbortSignal.timeout(20000)
  });

  const sendData = await sendRes.json().catch(() => ({}));
  if (!sendRes.ok) {
    const errMsg = sendData.error?.message || sendData.error?.status || `Gmail API error ${sendRes.status}`;
    throw new Error('Gmail API send failed: ' + errMsg);
  }

  return { ...sendData, rfcMessageId: messageId };
}

async function getGmailAccessToken() {
  const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.GMAIL_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) return '';

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(10000)
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  return tokenRes.ok ? String(tokenData.access_token || '') : '';
}

function gmailPayloadText(payload) {
  if (!payload) return '';
  const parts = [];
  if (typeof payload.body?.data === 'string') {
    parts.push(Buffer.from(payload.body.data, 'base64').toString('utf8'));
  }
  for (const part of payload.parts || []) parts.push(gmailPayloadText(part));
  return parts.join('\n');
}

const seenGmailBounceIds = new Set();
let gmailBounceScanRunning = false;
async function runGmailBounceScanner() {
  if (!gmailConfigured()) return { configured: false, scanned: 0, markedInvalid: 0 };
  if (gmailBounceScanRunning) return { configured: true, scanned: 0, markedInvalid: 0, running: true };
  gmailBounceScanRunning = true;
  let scanned = 0;
  let markedInvalid = 0;
  try {
    const accessToken = await getGmailAccessToken();
    if (!accessToken) return { configured: false, scanned: 0, markedInvalid: 0 };
    const listRes = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=' +
      encodeURIComponent('(from:mailer-daemon OR from:postmaster OR subject:"Delivery Status Notification" OR subject:"Address not found" OR subject:"Mail Delivery failed" OR "Delivery incomplete") newer_than:365d') +
      '&maxResults=500',
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15000) }
    );
    const listData = await listRes.json().catch(() => ({}));
    if (!listRes.ok) return { configured: true, scanned: 0, markedInvalid: 0 };

    for (const messageRef of listData.messages || []) {
      if (seenGmailBounceIds.has(messageRef.id)) continue;
      seenGmailBounceIds.add(messageRef.id);
      scanned++;

      const messageRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageRef.id)}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15000) }
      );
      const message = await messageRes.json().catch(() => ({}));
      if (!messageRes.ok) continue;

      const subject = String(message.payload?.headers?.find(header => header.name?.toLowerCase() === 'subject')?.value || '');
      const text = [subject, gmailPayloadText(message.payload)].join('\n');
      if (!isMailAddressProblem(text)) continue;

      const db = load();
      let changed = false;
      for (const client of db.clients) {
        if (client.invalidEmailAddress) continue;
        for (const email of emailAddresses(client)) {
          if (text.toLowerCase().includes(email.toLowerCase())) {
            client.invalidEmailAddress = email;
            client.emailShared = false;
            client.followUp = '';
            client.communicationStatus = 'not_contacted';
            touchUpdatedAt(client);
            stopClientSequences(db, client.id, 'email address rejected');
            for (const campaign of db.campaigns) {
              if (campaign.type === 'sequence') continue;
              for (const recipient of campaign.recipients || []) {
                if (recipient.clientId === client.id && sameEmail(recipient.email, email) &&
                    ['pending', 'sending', 'failed'].includes(recipient.status)) {
                  recipient.status = 'skipped';
                  recipient.stopReason = 'email address bounced';
                  campaign.skipped = (Number(campaign.skipped) || 0) + 1;
                }
              }
            }
            db.activities.push({
              id: uid(), clientId: client.id, type: 'mail',
              note: `Email address rejected by the mail server: ${email}`,
              deliveryStatus: 'bounced', emailAddress: email, at: now()
            });
            changed = true;
            markedInvalid++;
            break;
          }
        }
      }
      if (changed) {
        save(db);
        await flush(database);
      }
    }
    return { configured: true, scanned, markedInvalid };
  } catch (error) {
    console.error('Gmail bounce scan failed:', error.message);
    return { configured: true, scanned, markedInvalid, error: error.message };
  } finally {
    gmailBounceScanRunning = false;
  }
}

app.post('/api/mail/reconcile-bounces', asyncRoute(async (req, res) => {
  seenGmailBounceIds.clear();
  const result = await runGmailBounceScanner();
  res.json(result);
}));

async function sendWithResend({ to, subject, text, html, replyTo = '', threading = {}, attachments = [] }) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.RESEND_FROM || '').trim() || 'onboarding@resend.dev';
  const sandboxTo = (process.env.RESEND_SANDBOX_REDIRECT_TO || '').trim();

  if (!apiKey) {
    throw new Error(
      'Missing RESEND_API_KEY environment variable.'
    );
  }

  const finalTo = sandboxTo || to;
  const finalSubject = sandboxTo ? `[Test for ${to}] ${subject}` : subject;
  const finalHtml = sandboxTo
    ? `<div style="background:#fef3c7;border:1px solid #f59e0b;padding:8px 12px;margin-bottom:14px;border-radius:6px;font-size:13px;color:#92400e;"><strong>Resend Sandbox Mode:</strong> Originally intended for <code>${to}</code></div>${html}`
    : html;
  const finalText = sandboxTo
    ? `[Resend Sandbox Mode - Originally intended for: ${to}]\n\n${text}`
    : text;

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from,
      to: finalTo,
      ...(replyTo ? { reply_to: replyTo } : {}),
        subject: finalSubject,
        text: finalText,
        html: finalHtml,
        ...(attachments.length ? {
          attachments: attachments.map(att => ({
            filename: att.filename,
            content: att.data,
            ...(att.contentType ? { content_type: att.contentType } : {})
          }))
        } : {}),
        headers: {
        'Message-ID': threading.messageId,
        ...(threading.inReplyTo ? { 'In-Reply-To': threading.inReplyTo } : {}),
        ...(threading.references?.length ? { References: threading.references.join(' ') } : {})
      }
    }),
    signal: AbortSignal.timeout(20000)
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    let errorMsg =
      result.message ||
      (typeof result.error === 'string' ? result.error : result.error?.message) ||
      `Resend API error: ${response.status}`;

    if (errorMsg.includes('only send testing emails to your own email address')) {
      const registeredEmail = errorMsg.match(/\(([^)]+)\)/)?.[1] || 'your registered account email';
      errorMsg = `Resend Sandbox Restriction: Resend is using onboarding@resend.dev, which can only send to ${registeredEmail}. To send to real clients, verify your domain at resend.com/domains and set RESEND_FROM in Render (e.g. Right Head <contact@righthead.in>). For testing other clients right now, you can set RESEND_SANDBOX_REDIRECT_TO=${registeredEmail} in Render.`;
    }
    throw new Error(errorMsg);
  }

  return result;
}

function emailFromMailActivity(activity, db) {
  if (typeof activity.emailAddress === 'string') return activity.emailAddress;
  const match = String(activity.note || '').match(/^(?:Email|Mass mail|Sequence[^:]*?) to ([^:]+):/i);
  if (match) return match[1].trim();
  if (/^Sequence day \d+:/i.test(String(activity.note || ''))) {
    const client = db.clients.find(item => item.id === activity.clientId);
    const addresses = client ? emailAddresses(client) : [];
    if (addresses.length === 1) {
      const campaign = db.campaigns
        .filter(item => item.type === 'sequence' && new Date(item.at || item.createdAt) <= new Date(activity.at) &&
          item.recipients?.some(recipient => recipient.clientId === activity.clientId && sameEmail(recipient.email, addresses[0])))
        .sort((a, b) => String(b.at || b.createdAt).localeCompare(String(a.at || a.createdAt)))[0];
      if (campaign) return addresses[0];
    }
  }
  return '';
}
function subjectFromMailActivity(activity) {
  if (typeof activity.emailSubject === 'string' && activity.emailSubject) return activity.emailSubject;
  const match = String(activity.note || '').match(/^(?:Email to [^:]+|Mass mail to [^:]+|Sequence day \d+):\s*(.*?)(?: \(simulated\))?$/i);
  return match?.[1]?.trim() || '';
}
function mailThreadContext(db, clientId, email) {
  const allMessages = db.activities
    .filter(activity => activity.clientId === clientId && activity.type === 'mail' && sameEmail(emailFromMailActivity(activity, db), email))
    .sort((a, b) => a.at.localeCompare(b.at));
  const latestActivity = allMessages.at(-1);
  const threadKey = latestActivity?.threadKey || (latestActivity ? `legacy:${clientId}:${email.toLowerCase()}` : '');
  const messages = threadKey.startsWith('legacy:')
    ? allMessages.filter(activity => !activity.threadKey || activity.threadKey === threadKey)
    : threadKey ? allMessages.filter(activity => activity.threadKey === threadKey) : allMessages;
  const last = messages.at(-1);
  const latestThreaded = messages.slice().reverse().find(activity => activity.messageId);
  const subject = last?.threadSubject || last?.emailSubject || subjectFromMailActivity(last || {});
  const priorReferences = latestThreaded?.references || [];
  const references = [...new Set([...priorReferences, ...(latestThreaded?.messageId ? [latestThreaded.messageId] : [])])].slice(-20);
  return {
    hasHistory: messages.length > 0,
    nextFollowUpNumber: messages.length
      ? Math.max(messages.length, ...messages.map(activity => {
        const recordedNumber = Number(activity.followUpNumber) || Number((activity.note || '').match(/follow-up #([1-4])/i)?.[1]) || 0;
        return recordedNumber ? recordedNumber + 1 : 0;
      }))
      : 0,
    threadSubject: subject.replace(/^(?:\s*re:\s*)+/i, '').trim(),
    threadKey,
    messageId: latestThreaded?.messageId || '',
    gmailThreadId: messages.slice().reverse().find(activity => activity.gmailThreadId)?.gmailThreadId || '',
    references
  };
}
function numberedFollowUpStatus(db, client, email, configuredMessages) {
  const context = mailThreadContext(db, client.id, email);
  const nextFollowUpNumber = context.hasHistory ? context.nextFollowUpNumber : 1;
  const latestMail = db.activities
    .filter(activity => activity.clientId === client.id && activity.type === 'mail' && sameEmail(emailFromMailActivity(activity, db), email))
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  let reason = '';
  if (client.optedOut || client.communicationStatus === 'opted_out') reason = 'opted out';
  else if (client.communicationStatus === 'replied' || client.stage === 'replied') reason = 'client replied';
  else if (latestMail && hasReplyAfter(db, client.id, latestMail.at)) reason = 'client replied to the last email';
  else if (['onboarded', 'rejected'].includes(client.stage)) reason = 'client is in a closed stage';
  else if (nextFollowUpNumber < 1 || nextFollowUpNumber > 4) reason = 'no follow-up remains';
  else if (!configuredMessages[nextFollowUpNumber]) reason = `no message configured for reminder #${nextFollowUpNumber}`;
  else {
    const dueAt = Date.parse(client.followUp || '');
    if (!Number.isFinite(dueAt)) reason = 'no follow-up date is scheduled';
    else if (!followUpDueToday(client)) reason = 'follow-up is not due yet';
  }
  return {
    email,
    nextFollowUpNumber,
    dueAt: client.followUp || '',
    eligible: !reason,
    reason
  };
}
function createMailMessageId() {
  return `<${crypto.randomBytes(16).toString('hex')}@rightheadindia.in>`;
}
function replySubject(subject) {
  const clean = String(subject || '').replace(/^(?:\s*re:\s*)+/i, '').trim();
  return clean ? `Re: ${clean}` : 'Re: Follow-up';
}
function makeMailThreading(context, messageId, shouldReply = true) {
  const replyContext = shouldReply ? context : {};
  return {
    messageId,
    ...(replyContext.messageId ? { inReplyTo: replyContext.messageId } : {}),
    references: replyContext.references || [],
    ...(replyContext.gmailThreadId ? { gmailThreadId: replyContext.gmailThreadId } : {})
  };
}
function mailActivityFields({ email, subject, body = '', context, replyToLast, threading, delivery, numberedReminderNumber = 0 }) {
  const isFollowUp = replyToLast && context.hasHistory;
  const isNumberedReminder = Number.isInteger(numberedReminderNumber) && numberedReminderNumber >= 1 && numberedReminderNumber <= 4;
  const threadSubject = isFollowUp ? context.threadSubject : subject;
  return {
    emailAddress: email,
    emailSubject: subject,
    emailBody: String(body || '').slice(0, 20000),
    threadSubject,
    threadKey: isFollowUp && context.threadKey ? context.threadKey : threading.messageId,
    followUpNumber: isNumberedReminder ? numberedReminderNumber : isFollowUp ? context.nextFollowUpNumber : 0,
    isFollowUp: isFollowUp || isNumberedReminder,
    messageId: delivery ? (delivery.rfcMessageId || threading.messageId) : '',
    providerMessageId: delivery?.id || '',
    gmailThreadId: delivery?.threadId || (isFollowUp ? context.gmailThreadId : ''),
    references: isFollowUp ? [...context.references, ...(context.messageId ? [context.messageId] : [])].slice(-20) : []
  };
}

let sequenceTickRunning = false;
async function runSequenceScheduler() {
  if (sequenceTickRunning || massMailInProgress) return;
  sequenceTickRunning = true;
  let releaseLock = null;
  try {
    if (usingPostgres) {
      releaseLock = await tryAdvisoryLock(database, 'righthead-crm-email-sequences');
      if (!releaseLock) return;
    }
    const startDb = load();
    let finalizedClients = false;
    for (const client of startDb.clients) {
      const finalReminderAt = Date.parse(client.finalReminderAt || '');
      if (!Number.isFinite(finalReminderAt) || finalReminderAt + FINAL_REMINDER_WAIT_HOURS * 60 * 60 * 1000 > Date.now() || ['replied', 'onboarded', 'rejected'].includes(client.stage) || ['replied', 'not_interested'].includes(client.communicationStatus) || hasReplyAfter(startDb, client.id, client.finalReminderAt)) continue;
      const finalized = startDb.clients.find(item => item.id === client.id);
      if (!finalized || finalized.stage === 'rejected') continue;
      log(startDb, finalized.id, 'stage', `Stage: ${finalized.stage} -> rejected (48 hours after final reminder, no reply)`);
      finalized.stage = 'rejected';
      finalized.followUp = '';
      touchUpdatedAt(finalized);
      finalizedClients = true;
    }
    if (finalizedClients) { save(startDb); await flush(database); }
    const dueCampaigns = startDb.campaigns.filter(c => c.type === 'sequence' && c.status === 'active' && c.nextRunAt && new Date(c.nextRunAt) <= new Date());
    for (const candidate of dueCampaigns) {
      let campaign = load().campaigns.find(c => c.id === candidate.id);
      if (!campaign || campaign.status !== 'active') continue;
      for (const initialRecipient of campaign.recipients || []) {
        campaign = load().campaigns.find(c => c.id === candidate.id);
        if (!campaign || campaign.status !== 'active') break;
        const recipientState = campaign.recipients.find(r => sameSequenceRecipient(r, initialRecipient));
        if (!recipientState || !['active', 'retry', 'awaiting_outcome'].includes(recipientState.status)) continue;
        const recipientDueAt = recipientState.retryAt || recipientState.runAt || campaign.nextRunAt;
        if (recipientDueAt && new Date(recipientDueAt) > new Date()) continue;
        const client = readRecord(database, 'clients', recipientState.clientId);
        const step = campaign.steps?.[recipientState.nextStep];
        const destination = recipientState.email || client?.email || '';
        const addressStillSaved = client && sendableEmailAddresses(client).some(email => sameEmail(email, destination));
        if (recipientState.status === 'awaiting_outcome') {
          const db = load();
          const saved = db.campaigns.find(c => c.id === candidate.id);
          const state = saved?.recipients.find(r => sameSequenceRecipient(r, recipientState));
          const current = db.clients.find(c => c.id === recipientState.clientId);
          if (state && state.status === 'awaiting_outcome') {
            if (!current || current.optedOut || ['opted_out', 'not_interested'].includes(current.communicationStatus) || !addressStillSaved) {
              state.status = 'stopped';
              state.stopReason = current?.communicationStatus === 'not_interested'
                ? 'not interested in communication'
                : current?.optedOut || current?.communicationStatus === 'opted_out'
                ? 'opted out'
                : 'client or email address is no longer available';
            } else if (!sendableEmailAddresses(current).some(email => sameEmail(email, destination))) {
              state.status = 'stopped';
              state.stopReason = 'client email address changed';
            } else if (['replied', 'onboarded', 'rejected'].includes(current.stage) || ['replied', 'not_interested'].includes(current.communicationStatus) || hasReplyAfter(db, current.id, current.finalReminderAt)) {
              state.status = 'complete';
            } else {
              log(db, current.id, 'stage', `Stage: ${current.stage} -> rejected (no reply after final follow-up)`);
              current.stage = 'rejected';
              current.followUp = '';
              touchUpdatedAt(current);
              stopClientSequences(db, current.id, 'no reply after final follow-up');
            }
            if (saved) {
              const pending = saved.recipients.some(r => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(r.status));
              if (!pending) { saved.status = 'complete'; saved.finishedAt = now(); }
              updateSequenceNextRun(saved);
              save(db); await flush(database);
            }
          }
          continue;
        }
        if (!client || !addressStillSaved || client.optedOut || ['opted_out', 'not_interested', 'replied'].includes(client.communicationStatus) || ['replied', 'onboarded', 'rejected'].includes(client.stage) || !step) {
          const db = load(), saved = db.campaigns.find(c => c.id === candidate.id), r = saved?.recipients.find(x => sameSequenceRecipient(x, recipientState));
          if (r) { r.status = !step ? 'complete' : 'stopped'; r.runAt = ''; r.retryAt = ''; }
          if (saved) {
            saved.skipped = (saved.skipped || 0) + (step ? 1 : 0);
            const pending = saved.recipients.some(x => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(x.status));
            if (!pending) { saved.status = 'complete'; saved.finishedAt = now(); }
            updateSequenceNextRun(saved); save(db); await flush(database);
          }
          continue;
        }

        // Persist a claim before I/O so a restart or overlapping tick will not send the same step twice.
        const claimDb = load(), claimCamp = claimDb.campaigns.find(c => c.id === candidate.id), claim = claimCamp?.recipients.find(r => sameSequenceRecipient(r, recipientState));
        if (!claim || !['active', 'retry'].includes(claim.status)) continue;
        claim.status = 'sending'; claim.retryAt = ''; save(claimDb); await flush(database);

        const smtp = load().settings.smtp;
        const useGmail = gmailConfigured();
        const smtpConfigured = Boolean(smtp.host && smtp.user && smtp.pass);
        const resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());
        const configured = useGmail || smtpConfigured || resendConfigured;
        try {
          const mailClient = { ...client, email: destination };
          const threadContext = mailThreadContext(load(), client.id, destination);
          const replyToLast = Boolean(candidate.replyToLast || recipientState.nextStep > 0);
          const isFollowUp = replyToLast && threadContext.hasHistory;
          const subject = isFollowUp ? replySubject(threadContext.threadSubject) : fill(step.subject, mailClient);
          const body = fill(step.body, mailClient);
          const threading = makeMailThreading(threadContext, createMailMessageId(), isFollowUp);
          let delivery = null;
          if (configured) {
            const html = emailHtml(body);
            if (useGmail) delivery = await sendWithGmail({ to: destination, subject, text: body, html, threading });
            else if (smtpConfigured) {
              const info = await buildTransport(smtp).sendMail({
                from: smtp.from || smtp.user, to: destination, subject, text: body, html,
                messageId: threading.messageId,
                ...(threading.inReplyTo ? { inReplyTo: threading.inReplyTo } : {}),
                ...(threading.references.length ? { references: threading.references } : {})
              });
              delivery = { rfcMessageId: info.messageId };
            } else delivery = await sendWithResend({ to: destination, subject, text: body, html, threading });
          }
          const mailFields = mailActivityFields({
            email: destination, subject, body, context: threadContext, replyToLast,
            threading, delivery
          });
          const db = load(), c = db.clients.find(x => x.id === client.id), saved = db.campaigns.find(x => x.id === candidate.id);
          const r = saved?.recipients.find(x => sameSequenceRecipient(x, recipientState));
          if (r && r.status === 'sending') {
            r.attempts = 0; r.nextStep++; r.status = r.nextStep >= saved.steps.length ? 'awaiting_outcome' : 'active';
            r.retryAt = '';
            saved.sent = (saved.sent || 0) + 1; saved.simulated = saved.simulated || !configured;
            const activity = {
              id: uid(), clientId: client.id, type: 'mail',
              note: `${mailFields.isFollowUp ? `Follow-up #${mailFields.followUpNumber}: ` : ''}${step.day === 0 ? 'Initial sequence email' : `Sequence follow-up after ${step.day} days`}: ${subject}${configured ? '' : ' (simulated)'}`,
              deliveryStatus: configured ? 'accepted' : 'simulated',
              at: now(),
              ...mailFields
            };
            db.activities.push(activity);
            if (c) {
              if (c.stage === 'new') c.stage = 'contacted';
              c.communicationStatus = 'contacted';
              if (configured) c.emailShared = true;
              if (configured) c.invalidEmailAddress = '';
              c.followUp = r.status === 'awaiting_outcome'
                ? ''
                : workingFollowUpIso(new Date(Date.now() + (saved.steps[r.nextStep].day - step.day) * 864e5));
              if (r.status === 'awaiting_outcome') c.finalReminderAt = now();
              touchUpdatedAt(c);
            }
            const nextActive = saved.recipients.some(x => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(x.status));
            r.runAt = r.status === 'awaiting_outcome'
              ? workingFollowUpIso(new Date(Date.now() + FINAL_REPLY_WAIT_DAYS * 864e5))
              : workingFollowUpIso(new Date(Date.now() + (saved.steps[r.nextStep].day - step.day) * 864e5));
            if (!nextActive) { saved.status = 'complete'; saved.finishedAt = now(); }
            updateSequenceNextRun(saved);
            save(db); await flush(database);
            await new Promise(resolve => setTimeout(resolve, 500));
          }
        } catch (e) {
          const db = load(), saved = db.campaigns.find(x => x.id === candidate.id), r = saved?.recipients.find(x => sameSequenceRecipient(x, recipientState));
          if (isMailAddressProblem(e)) {
            const failedClient = db.clients.find(x => x.id === recipientState.clientId);
            if (failedClient) {
              failedClient.invalidEmailAddress = recipientState.email;
              failedClient.emailShared = false;
              touchUpdatedAt(failedClient);
            }
          }
          if (r && r.status === 'sending') {
            r.attempts = (r.attempts || 0) + 1;
            if (r.attempts >= 3) { r.status = 'failed'; r.runAt = ''; saved.failed = (saved.failed || 0) + 1; }
            else { r.status = 'retry'; r.retryAt = new Date(Date.now() + r.attempts * 5 * 60000).toISOString(); r.runAt = ''; }
            saved.errors = [...(saved.errors || []).slice(-18), formatMailDeliveryProblem(destination, e.message)];
            const pending = saved.recipients.filter(x => ['active', 'retry', 'sending', 'awaiting_outcome'].includes(x.status));
            if (!pending.length) { saved.status = 'complete'; saved.finishedAt = now(); saved.nextRunAt = ''; }
            updateSequenceNextRun(saved);
            save(db); await flush(database);
          }
        }
      }
    }
  } catch (e) { console.error('Sequence scheduler error:', e.message); }
  finally {
    if (releaseLock) { try { await releaseLock(); } catch (e) { console.error('Could not release sequence scheduler lock:', e.message); } }
    sequenceTickRunning = false;
  }
}


app.post('/api/mail/test', asyncRoute(async (req, res) => {
  const db = load();
  const s = db.settings.smtp;
  const smtpConfigured = Boolean(s.host && s.user && s.pass);
  const useGmail = gmailConfigured();
  const resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());

  // --- Gmail API test (preferred â€” free, HTTPS, works on Render) ---
  if (useGmail) {
    const testTo = (req.body?.to || process.env.GMAIL_FROM || '').trim().replace(/.*<|>/g, '');
    try {
      await sendWithGmail({
        to: testTo,
        subject: 'Right Head CRM - Test Email',
        text: 'Your Right Head CRM email integration is working. Emails will send from contact@righthead.in.',
        html: emailHtml('Your Right Head CRM email integration is working. Emails will send from contact@righthead.in.')
      });
      res.json({ ok: true, message: 'Gmail API verified. Email sent from ' + (process.env.GMAIL_FROM || 'contact@righthead.in') + '.' });
    } catch (e) {
      console.error('Gmail API test failed:', e.message);
      res.status(502).json({ error: 'Gmail API test failed: ' + e.message });
    }
    return;
  }

  // --- SMTP test (if SMTP configured in Settings) ---
  if (smtpConfigured) {
    try {
      const transporter = buildTransport(s);
      await transporter.verify();
      res.json({ ok: true, message: 'SMTP connection verified. Emails will send from ' + (s.from || s.user) + '.' });
    } catch (e) {
      console.error('SMTP test failed:', e.code || '', e.message);
      res.status(502).json({ error: smtpErrorMessage(e) });
    }
    return;
  }

  // --- Resend test (fallback) ---
  if (!resendConfigured) {
    return res.status(400).json({
      error: 'No email method configured. Set GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET + GMAIL_REFRESH_TOKEN in Render to use Gmail (free), or fill in SMTP settings.'
    });
  }

  const testTo = (req.body?.to || process.env.RESEND_TEST_TO || '').trim();
  if (!testTo) {
    return res.status(400).json({
      error: 'Set RESEND_TEST_TO in Render environment variables or provide a recipient in the request body.'
    });
  }

  try {
    await sendWithResend({
      to: testTo,
      subject: 'Right Head CRM - Test Email',
      text: 'Your Right Head CRM email integration is working.',
      html: emailHtml('Your Right Head CRM email integration is working.')
    });
    res.json({ ok: true, message: 'Test email accepted by Resend.' });
  } catch (error) {
    console.error('Resend test failed:', error.message);
    res.status(502).json({ error: 'Email test failed: ' + error.message });
  }
}));


app.post('/api/mail/send-one', asyncRoute(async (req, res) => {
  let db = load();
  const { clientId, email: requestedEmail, subject = '', body = '', replyToLast = true } = req.body || {};
  let c = db.clients.find(x => x.id === clientId);

  if (!c) return res.status(404).json({ error: 'client not found' });
  const availableEmails = sendableEmailAddresses(c);
  const email = requestedEmail === undefined ? availableEmails[0] : typeof requestedEmail === 'string' ? requestedEmail.trim() : '';
  if (!email || !availableEmails.some(address => sameEmail(address, email))) return res.status(400).json({ error: 'choose an email address saved for this client' });
  if (c.optedOut || c.communicationStatus === 'opted_out') return res.status(409).json({ error: 'this client opted out of email' });

  if (typeof subject !== 'string' || typeof body !== 'string' ||
      !subject.trim() || !body.trim()) {
    return res.status(400).json({ error: 'subject and message are required' });
  }

  if (subject.length > 300 || body.length > 20000) {
    return res.status(400).json({ error: 'subject or message is too long' });
  }
  if (typeof replyToLast !== 'boolean') return res.status(400).json({ error: 'replyToLast must be true or false' });

  const releaseThreadLock = await acquireMailThreadLock(c.id, email);
  if (!releaseThreadLock) return res.status(409).json({ error: 'An email is already being sent in this client thread. Wait and try again.' });
  try {
  db = load();
  c = db.clients.find(x => x.id === clientId);
  if (!c) return res.status(404).json({ error: 'client not found' });
  if (!sendableEmailAddresses(c).some(address => sameEmail(address, email))) return res.status(409).json({ error: 'This email address is no longer available for sending.' });
  if (c.optedOut || c.communicationStatus === 'opted_out') return res.status(409).json({ error: 'this client opted out of email' });
  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  const threadContext = mailThreadContext(db, c.id, email);
  const isFollowUp = replyToLast && threadContext.hasHistory;
  const cleanThreadSubject = isFollowUp ? replySubject(threadContext.threadSubject) : cleanSubject;
  const threading = makeMailThreading(threadContext, createMailMessageId(), isFollowUp);
  const s = db.settings.smtp;
  const smtpConfigured = Boolean(s.host && s.user && s.pass);
  const useGmail = gmailConfigured();
  const resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());
  const configured = useGmail || smtpConfigured || resendConfigured;
  let delivery = null;
  const personalizedBody = fill(body, { ...c, email });

  if (configured) {
    try {
      const mailClient = { ...c, email };
      const personalizedSubject = isFollowUp ? cleanThreadSubject : fill(cleanSubject, mailClient);
      if (useGmail) {
        // Best option: Gmail API (free, HTTPS, sends from contact@righthead.in)
        delivery = await sendWithGmail({
          to: email,
          subject: personalizedSubject,
          text: personalizedBody,
          html: emailHtml(personalizedBody),
          threading
        });
      } else if (smtpConfigured) {
        // SMTP fallback
        const transporter = buildTransport(s);
        const info = await transporter.sendMail({
          from: s.from || s.user,
          to: email,
          subject: personalizedSubject,
          text: personalizedBody,
          html: emailHtml(personalizedBody),
          messageId: threading.messageId,
          ...(threading.inReplyTo ? { inReplyTo: threading.inReplyTo } : {}),
          ...(threading.references.length ? { references: threading.references } : {})
        });
        delivery = { rfcMessageId: info.messageId };
      } else {
        // Resend API fallback
        delivery = await sendWithResend({
          to: email,
          subject: personalizedSubject,
          text: personalizedBody,
          html: emailHtml(personalizedBody),
          threading
        });
      }
    } catch (error) {
      console.error('Single email send failed:', error.message);
      if (isMailAddressProblem(error)) {
        const latest = load();
        const failedClient = latest.clients.find(x => x.id === c.id);
        if (failedClient) {
          failedClient.invalidEmailAddress = email;
          failedClient.emailShared = false;
          touchUpdatedAt(failedClient);
          save(latest);
          await flush(database);
        }
      }
      return res.status(502).json({
        error: 'Email send failed: ' + (smtpConfigured && !useGmail ? smtpErrorMessage(error) : error.message),
        ...(isMailAddressProblem(error) ? { addressProblem: true, invalidEmailAddress: email } : {})
      });
    }
  }

  const latest = load();
  const current = latest.clients.find(x => x.id === c.id);

  const personalizedSubject = isFollowUp ? cleanThreadSubject : fill(cleanSubject, { ...c, email });
  const mailFields = mailActivityFields({
    email, subject: personalizedSubject, body: personalizedBody, context: threadContext, replyToLast,
    threading, delivery
  });
  const activity = {
    id: uid(), clientId: c.id, type: 'mail',
    note: `${isFollowUp ? `Follow-up #${threadContext.nextFollowUpNumber}: ` : ''}Email to ${email}: ${personalizedSubject}${configured ? '' : ' (simulated)'}`,
    deliveryStatus: configured ? 'accepted' : 'simulated',
    at: now(),
    ...mailFields
  };
  latest.activities.push(activity);

  if (current) {
    if (current.stage === 'new') current.stage = 'contacted';
    current.communicationStatus = 'contacted';
    if (configured) current.emailShared = true;
    if (configured) current.invalidEmailAddress = '';
    if (mailFields.followUpNumber === FINAL_REMINDER_NUMBER) {
      current.followUp = '';
      current.finalReminderAt = now();
    } else {
      current.followUp = workingFollowUpIso(new Date(Date.now() + EMAIL_FOLLOW_UP_HOURS * 60 * 60 * 1000));
    }
    touchUpdatedAt(current);
  }

  save(latest);
  if (usingPostgres) await flush(database);
  res.json({
    ok: true,
    simulated: !configured,
    email,
    isFollowUp,
    followUpNumber: isFollowUp ? threadContext.nextFollowUpNumber : 0,
    clientDeleted: !current
  });
  } finally {
    await releaseThreadLock();
  }
}));

function setMassRecipientStatus(campaignId, clientId, email, status) {
  updateRecords(database, ({ get, set }) => {
    const campaign = get('campaigns', campaignId);
    if (!campaign) return;
    const recipient = (campaign.recipients || []).find(item =>
      item.clientId === clientId && sameEmail(item.email, email)
    );
    if (recipient) recipient.status = status;
    set('campaigns', campaign);
  });
}

async function sendMassMail(req, res) {
  const db = load();
  const request = req.body || {};
  const {
    audience: key = 'all',
    subject = '',
    body = '',
    dryRun,
    replyToLast = false
  } = request;
  const stageMessages = request.stageMessages;
  const followUpMessages = request.followUpMessages;
  const attachments = normalizeAttachments(request.attachments);
  const useNumberedFollowUpMessages = followUpMessages !== undefined;
  const useStageMessages = key === 'due_followups' && stageMessages !== undefined;
  const validStages = STAGES.filter(stage => !['onboarded', 'rejected'].includes(stage));

  if (useNumberedFollowUpMessages) {
    if (!['all', 'selected', 'due_followups', ...STAGES.filter(stage => stage !== 'rejected')].includes(key)) return res.status(400).json({ error: 'Choose a valid audience for numbered follow-up reminders.' });
    if (useStageMessages) return res.status(400).json({ error: 'Choose numbered reminders or stage-specific reminders, not both.' });
    if (replyToLast !== true) return res.status(400).json({ error: 'Numbered follow-up messages must continue the existing email thread.' });
    if (!followUpMessages || typeof followUpMessages !== 'object' || Array.isArray(followUpMessages) ||
        Object.keys(followUpMessages).some(number => !/^[1-4]$/.test(number))) {
      return res.status(400).json({ error: 'followUpMessages must contain reminder numbers from 1 to 4.' });
    }
    if (!Object.keys(followUpMessages).length) return res.status(400).json({ error: 'Provide a message for at least one reminder number.' });
    for (const [number, message] of Object.entries(followUpMessages)) {
      if (!message || typeof message.body !== 'string' || !message.body.trim()) {
        return res.status(400).json({ error: `A message is required for reminder #${number}.` });
      }
      if (message.body.length > 20000) return res.status(400).json({ error: `Reminder #${number} message is too long.` });
    }
  } else if (useStageMessages) {
    if (!stageMessages || typeof stageMessages !== 'object' || Array.isArray(stageMessages) ||
        Object.keys(stageMessages).some(stage => !validStages.includes(stage))) {
      return res.status(400).json({ error: 'stageMessages must contain valid follow-up stages.' });
    }
    for (const [stage, message] of Object.entries(stageMessages)) {
      if (!message || typeof message.subject !== 'string' || typeof message.body !== 'string' ||
          !message.subject.trim() || !message.body.trim()) {
        return res.status(400).json({ error: `A subject and message are required for the ${stage} stage.` });
      }
      if (message.subject.length > 300 || message.body.length > 20000) {
        return res.status(400).json({ error: `The ${stage} stage subject or message is too long.` });
      }
    }
  } else if (typeof subject !== 'string' || typeof body !== 'string' ||
      !subject.trim() || !body.trim()) {
    if (key === 'due_followups') {
      return res.status(400).json({ error: 'Write a subject and message for each stage in the due follow-up reminder.' });
    }
    return res.status(400).json({ error: 'Add both a subject and message before sending this email campaign.' });
  } else if (subject.length > 300 || body.length > 20000) {
    return res.status(400).json({ error: 'subject or message is too long' });
  }
  if (typeof replyToLast !== 'boolean') return res.status(400).json({ error: 'replyToLast must be true or false' });

  if (!['all', 'selected', 'due_followups', ...STAGES].includes(key)) {
    return res.status(400).json({ error: 'unknown audience' });
  }

  const { clientIds, recipients } = req.body || {};
  if (key === 'selected' && !((Array.isArray(recipients) && recipients.length) || (Array.isArray(clientIds) && clientIds.length))) {
    return res.status(400).json({ error: 'Select at least one eligible client for this campaign.' });
  }

  if (massMailInProgress) {
    return res.status(409).json({
      error: 'A mass-mail campaign is already running. Wait for it to finish before starting another.'
    });
  }

  const resolved = resolveMailTargets(db, key, { clientIds, recipients });
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const list = resolved.targets.map(({ client, email }) => ({ ...client, mailTo: email }));
  if (key === 'selected' && !list.length) return res.status(400).json({ error: 'No selected clients have an eligible email address. Red Zone and opted-out clients cannot be mailed.' });
  if (useStageMessages) {
    const missingStages = [...new Set(list.map(client => mailStage(client)).filter(stage => !stageMessages[stage]))];
    if (missingStages.length) return res.status(400).json({ error: `Add a subject and message for each stage with due clients: ${missingStages.join(', ')}.` });
  }
  const cleanFollowUpMessages = useNumberedFollowUpMessages
    ? Object.fromEntries(Object.entries(followUpMessages).map(([number, message]) => [number, { body: message.body.trim() }]))
    : null;
  if (useNumberedFollowUpMessages && !list.some(client =>
    numberedFollowUpStatus(db, client, client.mailTo, cleanFollowUpMessages).eligible
  )) {
    return res.status(400).json({ error: 'None of the selected clients has a due, unreplied follow-up with a configured message. No emails were sent.' });
  }
  const cleanSubject = useNumberedFollowUpMessages
    ? `Follow-up reminders by number (#${Object.keys(cleanFollowUpMessages).join(', #')})`
    : useStageMessages
      ? `Follow-up reminders by stage (${[...new Set(list.map(mailStage))].join(', ')})`
    : subject.replace(/[\r\n]+/g, ' ').trim();
  const cleanStageMessages = useStageMessages
    ? Object.fromEntries(Object.entries(stageMessages).map(([stage, message]) => [
      stage,
      { subject: message.subject.replace(/[\r\n]+/g, ' ').trim(), body: message.body.trim() }
    ]))
    : null;
  const s = db.settings.smtp;
  const smtpConfigured = Boolean(s.host && s.user && s.pass);
  const useGmail = gmailConfigured();
  const resendConfigured = Boolean((process.env.RESEND_API_KEY || '').trim());
  const configured = useGmail || smtpConfigured || resendConfigured;
  if (!configured && dryRun !== true) {
    return res.status(503).json({
      error: 'Email was not sent. Configure SMTP in CRM Settings (host, username, password/app password, and From address), then use Save & Test Connection.'
    });
  }
  const simulate = dryRun === true;
  const transporter = smtpConfigured && !useGmail && !simulate ? buildTransport(s) : null;

  massMailInProgress = true;

  try {
    const resumeCampaignId = typeof request.resumeCampaignId === 'string' ? request.resumeCampaignId : '';
    const existingCampaign = resumeCampaignId
      ? load().campaigns.find(item => item.id === resumeCampaignId)
      : null;
    const camp = existingCampaign || {
      id: uid(),
      at: now(),
      subject: cleanSubject,
      audience: key,
      total: list.length,
      sent: 0,
      failed: 0,
      skipped: 0,
      errors: [],
      simulated: !!simulate,
      replyToLast,
      ...(useNumberedFollowUpMessages ? { followUpNumbers: Object.keys(cleanFollowUpMessages).map(Number) } : {}),
      ...(useStageMessages ? { stageSubjects: Object.fromEntries(Object.entries(cleanStageMessages).map(([stage, message]) => [stage, message.subject])) } : {}),
      recipients: list.map(client => ({ clientId: client.id, email: client.mailTo, status: 'pending' })),
      resumePayload: {
        audience: key,
        subject: useNumberedFollowUpMessages || useStageMessages ? '' : subject,
        body: useNumberedFollowUpMessages || useStageMessages ? '' : body,
        replyToLast,
        ...(useNumberedFollowUpMessages ? { followUpMessages } : {}),
        ...(useStageMessages ? { stageMessages } : {})
      },
      status: list.length ? 'sending' : 'complete',
      finishedAt: list.length ? '' : now()
    };

    const initial = load();
    if (!existingCampaign) {
      initial.campaigns.push(camp);
    } else {
      camp.status = 'sending';
      camp.finishedAt = '';
    }
    save(initial);

    let sent = Number(camp.sent) || 0;
    let failed = Number(camp.failed) || 0;
    let skipped = Number(camp.skipped) || 0;
    const errors = Array.isArray(camp.errors) ? camp.errors.slice() : [];
    const results = [];

    for (const c of list) {
      const releaseThreadLock = useNumberedFollowUpMessages
        ? await acquireMailThreadLock(c.id, c.mailTo)
        : null;
      if (useNumberedFollowUpMessages && !releaseThreadLock) {
        skipped++;
        setMassRecipientStatus(camp.id, c.id, c.mailTo, 'skipped');
        results.push({ clientId: c.id, email: c.mailTo, status: 'skipped', reason: 'thread locked' });
        updateRecords(database, ({ get, set }) => {
          const running = get('campaigns', camp.id);
          if (!running) return;
          running.sent = sent;
          running.failed = failed;
          running.skipped = skipped;
          if (sent + failed + skipped >= camp.total) {
            running.status = 'complete';
            running.finishedAt = now();
          }
          set('campaigns', running);
        });
        continue;
      }
      try {
      const recipient = readRecord(database, 'clients', c.id);
      const recipientDb = load();
      const threadContext = recipient ? mailThreadContext(recipientDb, recipient.id, c.mailTo) : null;
      const followUpStatus = useNumberedFollowUpMessages && recipient
        ? numberedFollowUpStatus(recipientDb, recipient, c.mailTo, cleanFollowUpMessages)
        : null;
      const numberedMessage = useNumberedFollowUpMessages && followUpStatus?.eligible
        ? cleanFollowUpMessages[followUpStatus.nextFollowUpNumber]
        : null;
      const stageEligible = key === 'rejected'
        ? recipient?.stage === 'rejected'
        : recipient?.stage !== 'rejected' && (key === 'all' || key === 'selected' || recipient?.stage === key || (key === 'due_followups' && followUpDueToday(recipient) && (!useStageMessages || cleanStageMessages[mailStage(recipient)])));
      const eligible = recipient && sendableEmailAddresses(recipient).some(email => sameEmail(email, c.mailTo)) && !recipient.optedOut && recipient.communicationStatus !== 'opted_out' && !isFinalReminderPending(recipient) &&
        stageEligible &&
        (!useNumberedFollowUpMessages || numberedMessage);

      if (!eligible) {
        skipped++;
        setMassRecipientStatus(camp.id, c.id, c.mailTo, 'skipped');
        results.push({ clientId: c.id, email: c.mailTo, status: 'skipped', reason: 'client or email not eligible' });

        updateRecords(database, ({ get, set }) => {
          const running = get('campaigns', camp.id);
          if (!running) return;

          running.sent = sent;
          running.failed = failed;
          running.skipped = skipped;

          if (sent + failed + skipped >= camp.total) {
            running.status = 'complete';
            running.finishedAt = now();
          }

          set('campaigns', running);
        });

        continue;
      }

      let delivered = false;
      let mailFields = null;
      let personalizedBody = '';
      setMassRecipientStatus(camp.id, c.id, c.mailTo, 'sending');
      const isFollowUp = replyToLast && threadContext.hasHistory;
      const threading = makeMailThreading(threadContext, createMailMessageId(), isFollowUp);
      const message = useNumberedFollowUpMessages
        ? numberedMessage
        : useStageMessages ? cleanStageMessages[mailStage(recipient)] : { subject: cleanSubject, body };
      const freshNumberedSubject = `Following up with ${recipient.name || recipient.company || 'you'}`;
      const personalizedSubject = isFollowUp
        ? replySubject(threadContext.threadSubject)
        : fill(message.subject || (useNumberedFollowUpMessages ? freshNumberedSubject : ''), { ...recipient, email: c.mailTo });

      try {
        personalizedBody = fill(message.body, { ...recipient, email: c.mailTo });
        if (!simulate) {
          let delivery;

          if (useGmail && !simulate) {
            delivery = await sendWithGmail({
              to: c.mailTo,
              subject: personalizedSubject,
              text: personalizedBody,
              html: emailHtml(personalizedBody),
              threading,
              attachments
            });
          } else if (transporter) {
            // Send via SMTP (directly from contact@righthead.in)
            const info = await transporter.sendMail({
              from: s.from || s.user,
              to: c.mailTo,
              subject: personalizedSubject,
              text: personalizedBody,
              html: emailHtml(personalizedBody),
              attachments: attachments.map(a => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.data, 'base64') })),
              messageId: threading.messageId,
              ...(threading.inReplyTo ? { inReplyTo: threading.inReplyTo } : {}),
              ...(threading.references.length ? { references: threading.references } : {})
            });
            delivery = { rfcMessageId: info.messageId };
          } else {
            // Fallback to Resend API
            delivery = await sendWithResend({
              to: c.mailTo,
              subject: personalizedSubject,
              text: personalizedBody,
              html: emailHtml(personalizedBody),
              threading,
              attachments
            });
          }

          mailFields = mailActivityFields({
            email: c.mailTo, subject: personalizedSubject, body: personalizedBody, context: threadContext,
            replyToLast, threading, delivery,
            numberedReminderNumber: useNumberedFollowUpMessages ? followUpStatus.nextFollowUpNumber : 0
          });
          await new Promise(resolve => setTimeout(resolve, 500));
        } else {
          mailFields = mailActivityFields({
            email: c.mailTo, subject: personalizedSubject, body: personalizedBody, context: threadContext,
            replyToLast, threading, delivery: null,
            numberedReminderNumber: useNumberedFollowUpMessages ? followUpStatus.nextFollowUpNumber : 0
          });
        }

        sent++;
        setMassRecipientStatus(camp.id, c.id, c.mailTo, 'sent');
        delivered = true;
      } catch (e) {
        failed++;
        setMassRecipientStatus(camp.id, c.id, c.mailTo, 'failed');
        console.error(`Mass mail send failed for ${c.mailTo}:`, e.message);
        const deliveryProblem = transporter ? smtpErrorMessage(e) : e.message;
        if (isMailAddressProblem(deliveryProblem)) {
          updateRecords(database, ({ get, set }) => {
            const failedRecipient = get('clients', c.id);
            if (!failedRecipient) return;
            failedRecipient.invalidEmailAddress = c.mailTo;
            failedRecipient.emailShared = false;
            failedRecipient.updatedAt = now();
            set('clients', failedRecipient);
          });
        }
        errors.push(formatMailDeliveryProblem(c.mailTo, deliveryProblem));
      }

      results.push({ clientId: c.id, email: c.mailTo, status: delivered ? 'sent' : 'failed', reason: delivered ? '' : 'send failed' });

      updateRecords(database, ({ get, set }) => {
        const running = get('campaigns', camp.id);

        if (running) {
          running.sent = sent;
          running.failed = failed;
          running.skipped = skipped;
          running.errors = errors.slice(0, 20);

          if (sent + failed + skipped >= camp.total) {
            running.status = 'complete';
            running.finishedAt = now();
          }

          set('campaigns', running);
        }

        const latestRecipient = get('clients', recipient.id);

        if (delivered && latestRecipient) {
          const at = now();

          set('activities', {
            id: uid(),
            clientId: latestRecipient.id,
            type: 'mail',
            note: `${mailFields?.isFollowUp ? `Follow-up #${mailFields.followUpNumber}: ` : ''}Mass mail to ${c.mailTo}: ${personalizedSubject}${simulate ? ' (simulated)' : ''}`,
            deliveryStatus: simulate ? 'simulated' : 'accepted',
            massMail: true,
            campaignId: camp.id,
            at,
            ...mailFields
          });

          if (mailStage(latestRecipient) === 'new') {
            latestRecipient.stage = 'contacted';
          }
          latestRecipient.communicationStatus = 'contacted';
          if (!simulate) latestRecipient.emailShared = true;
          if (!simulate) latestRecipient.invalidEmailAddress = '';

          if (latestRecipient.stage === 'rejected') {
            latestRecipient.followUp = '';
          } else if (mailFields?.followUpNumber === FINAL_REMINDER_NUMBER) {
            latestRecipient.followUp = '';
            latestRecipient.finalReminderAt = at;
          } else {
            latestRecipient.followUp = workingFollowUpIso(new Date(Date.now() + EMAIL_FOLLOW_UP_HOURS * 60 * 60 * 1000));
          }
          latestRecipient.updatedAt = at;
          set('clients', latestRecipient);
        }
      });
      if (useNumberedFollowUpMessages && usingPostgres) await flush(database);
      } finally {
        if (releaseThreadLock) await releaseThreadLock();
      }
    }

    const completed = load().campaigns.find(x => x.id === camp.id) || camp;
    res.json({ ...completed, results: results.slice(0, 500), errors: errors.slice(0, 5) });
  } finally {
    massMailInProgress = false;
  }
}

app.post('/api/mail/send', asyncRoute(sendMassMail));

app.post('/api/campaigns/:id/resume-mass', asyncRoute(async (req, res) => {
  if (massMailInProgress) {
    return res.status(409).json({ error: 'A mass-mail campaign is already running.' });
  }
  const db = load();
  const campaign = db.campaigns.find(item => item.id === req.params.id);
  if (!campaign || campaign.type === 'sequence') return res.status(404).json({ error: 'mass-mail campaign not found' });
  if (!['sending', 'interrupted', 'failed', 'stopped', 'resumed', 'paused'].includes(campaign.status)) {
    return res.status(409).json({ error: 'This campaign is complete or cannot be resumed.' });
  }

  let recipients = (campaign.recipients || [])
    .filter(recipient => ['pending', 'sending', 'failed'].includes(recipient.status))
    .map(recipient => ({ clientId: recipient.clientId, email: recipient.email }))
    .filter(recipient => recipient.clientId && recipient.email);

  const campaignActivities = db.activities.filter(activity =>
    activity.type === 'mail' && activity.campaignId === campaign.id
  );

  if (!recipients.length) {
    const sentIds = new Set(
      campaignActivities
        .map(activity => `${activity.clientId}\n${String(activity.emailAddress || '').toLowerCase()}`)
    );
    const fallbackRecipients = campaign.resumePayload?.recipients ||
      (campaign.audience === 'selected'
        ? campaignActivities.map(activity => ({ clientId: activity.clientId, email: activity.emailAddress || '' }))
        : []);
    const resolved = campaign.audience === 'selected'
      ? resolveMailTargets(db, 'selected', { recipients: fallbackRecipients })
      : resolveMailTargets(db, campaign.audience || 'all', {});
    recipients = (resolved.targets || [])
      .map(({ client, email }) => ({ clientId: client.id, email }))
      .filter(recipient => !sentIds.has(`${recipient.clientId}\n${recipient.email.toLowerCase()}`));
  }

  if (!recipients.length) {
    campaign.status = 'complete';
    campaign.finishedAt = now();
    save(db);
    await flush(database);
    return res.json({ ok: true, total: 0, sent: 0, failed: 0, skipped: 0, status: 'complete' });
  }

  campaign.status = 'resumed';
  campaign.finishedAt = now();
  save(db);
  await flush(database);

  let resumePayload = { ...(campaign.resumePayload || {}) };
  if (!campaign.resumePayload && Array.isArray(campaign.followUpNumbers) && campaign.followUpNumbers.length) {
    const fallbackBodies = {
      1: 'Hi {{name}},\n\nI wanted to follow up on my previous email. Would you be available to connect?\n\nRegards,\nRight Head',
      2: 'Hi {{name}},\n\nI wanted to check whether you had a chance to review my previous email. Please let me know if you have any questions.\n\nRegards,\nRight Head',
      3: 'Hi {{name}},\n\nWould a brief conversation be useful? I would be happy to work around your schedule.\n\nRegards,\nRight Head',
      4: 'Hi {{name}},\n\nI will close the loop for now. If this is relevant in the future, feel free to reply and I will reconnect.\n\nRegards,\nRight Head'
    };
    const followUpMessages = {};
    for (const number of campaign.followUpNumbers) {
      const savedActivity = campaignActivities
        .filter(activity => Number(activity.followUpNumber) === Number(number) && String(activity.emailBody || '').trim())
        .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0];
      followUpMessages[number] = { body: savedActivity?.emailBody || fallbackBodies[number] };
    }
    resumePayload = {
      audience: campaign.audience || 'due_followups',
      replyToLast: true,
      followUpMessages
    };
  }

  await sendMassMail({
    body: {
      ...resumePayload,
      audience: campaign.audience || 'all',
      recipients,
      resumeCampaignId: campaign.id
    }
  }, res);
}));

// ---------- CRM tools and configurable AI features ----------
const ctx = { load, save, uid, now, log, STAGES, CALLS, COMMUNICATION: COMMUNICATION_BUCKETS };

require('./lib/tools').mount(app, ctx);
const ai = require('./lib/ai');
ai.mount(app, ctx);
recruitIq.mount(app, {
  load, loadFresh, save, now,
  flush: () => flush(database),
  analyze: ai.analyzeRecruitIQ,
  extractJob: ai.extractRecruitIQJob,
  aiContext: ctx
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  console.error('CRM request failed:', error.message);

  const status = error.code === 'CRM_CONCURRENT_UPDATE' ? 409 : error.code === 'CRM_DATABASE_RECOVERING' ? 503 : 500;

  if (req.path.startsWith('/api/')) {
    return res.status(status).json({
      error: status === 500
        ? `The request could not be completed: ${error.message || 'unknown server error'}`
        : error.message
    });
  }

  res.status(status).send(
    status === 500
      ? 'The request could not be completed.'
      : error.message
  );
});

const server = app.listen(PORT, () => {
  console.log(`CRM running at http://localhost:${PORT}`);
});
const sequenceScheduler = setInterval(runSequenceScheduler, 60 * 1000);
sequenceScheduler.unref();
const gmailBounceScheduler = setInterval(runGmailBounceScanner, 5 * 60 * 1000);
gmailBounceScheduler.unref();
setTimeout(runSequenceScheduler, 1500).unref();
setTimeout(runGmailBounceScanner, 3000).unref();

function shutdown() {
  clearInterval(sequenceScheduler);
  clearInterval(gmailBounceScheduler);
  server.close(async () => {
    try {
      if (usingPostgres) await closeDatabase(database);
      else database.close();
      if (talentDatabase) await closeDatabase(talentDatabase);
    } catch (err) { console.error('Database shutdown error:', err.message); }
    process.exit(0);
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
}

startCRM().catch(err => {
  console.error('CRM startup failed:', err?.stack || err);
  process.exitCode = 1;
});
