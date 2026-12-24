// PostgreSQL-backed adapter for the existing CRM data model.
// Encrypted payload format and key derivation are intentionally compatible with lib/database.js.
'use strict';
const crypto = require('node:crypto');
const { Pool } = require('pg');

const COLLECTIONS = ['clients', 'activities', 'campaigns', 'tasks', 'deals', 'templates', 'candidates', 'weeklyReports', 'taHistoricalImports', 'taCvShares', 'taRecruiters', 'healthAssessments', 'recruitIqAssessments', 'recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs'];
const SETTINGS = 'settings', SETTINGS_ID = 'main';
const ALL = [...COLLECTIONS, SETTINGS];
const states = new WeakMap();
const defaultSettings = () => ({ smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' }, company: 'Right Head', currency: '₹', ai: { apiKey: '', model: '', provider: 'gemini', baseUrl: '' }, theme: 'light', whatsapp: { accessToken: '', phoneNumberId: '', apiVersion: '', verifyToken: '', appSecret: '' } });
function normalizeSettings(s) { const d = defaultSettings(), x = s && typeof s === 'object' ? s : {}, ai = { ...d.ai, ...(x.ai || {}) }; if (!x.ai?.provider && /^sk-ant-/.test(ai.apiKey || '')) { ai.legacyAnthropicApiKey = ai.apiKey; ai.apiKey = ''; } return { ...d, ...x, smtp: { ...d.smtp, ...(x.smtp || {}) }, whatsapp: { ...d.whatsapp, ...(x.whatsapp || {}) }, ai }; }
function conflict() { const e = new Error('This record was changed by someone else a moment ago. Reload the page and try again.'); e.code = 'CRM_CONCURRENT_UPDATE'; return e; }
function isConnectionError(error) {
  const code = String(error.code || '');
  return code.startsWith('08')
    || ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', '57P01', '57P02', '57P03'].includes(code)
    || /connection terminated unexpectedly|connection terminated|socket hang up|connection reset|broken pipe|timeout expired/i.test(error.message || '');
}
function watchCheckedOutClient(client) {
  // node-postgres reports socket failures on the Client instance as well as
  // rejecting the active query. Clients held for transactions or advisory
  // locks are checked out of the pool, so the pool's idle-client error handler
  // cannot catch these events for us.
  client.on('error', error => {
    if (isConnectionError(error)) console.warn('Checked-out PostgreSQL connection was closed:', error.message);
    else console.error('Unexpected checked-out PostgreSQL client error:', error.message);
  });
}
async function queryWithConnectionRetry(pool, query, values) {
  try { return await pool.query(query, values); }
  catch (error) {
    if (!isConnectionError(error)) throw error;
    return pool.query(query, values);
  }
}
function loadKey() { const raw = process.env.CRM_ENCRYPTION_KEY || ''; if (!raw) throw new Error('Set CRM_ENCRYPTION_KEY before starting the CRM.'); const key = Buffer.from(raw, 'base64'); if (key.length !== 32) throw new Error('CRM_ENCRYPTION_KEY must be a base64-encoded 32-byte key.'); return key; }
function encrypt(key, aad, text) { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(aad)); const body = Buffer.concat([c.update(text, 'utf8'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64'); }
function decrypt(key, aad, value) { if (typeof value !== 'string' || !value.startsWith('v1:')) throw new Error('unknown record format'); const buf = Buffer.from(value.slice(3), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12)); d.setAAD(Buffer.from(aad)); d.setAuthTag(buf.subarray(12, 28)); return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'); }
function postgresConnectionOptions(connectionString = process.env.DATABASE_URL, sslmodeEnv = process.env.PGSSLMODE) {
  const parsed = new URL(connectionString);
  const compatibility = parsed.searchParams.get('uselibpqcompat') === 'true';
  const mode = parsed.searchParams.get('sslmode');
  if (!compatibility && ['prefer', 'require', 'verify-ca'].includes(mode)) parsed.searchParams.set('sslmode', 'verify-full');
  const hasUrlSslConfig = ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some(key => parsed.searchParams.has(key));
  const options = { connectionString: parsed.toString() };
  if (sslmodeEnv === 'disable') options.ssl = false;
  else if (!hasUrlSslConfig) options.ssl = { rejectUnauthorized: false };
  return options;
}

async function openDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required for the main CRM PostgreSQL connection.');
  const key = loadKey();
  const pool = new Pool({
    ...postgresConnectionOptions(connectionString),
    max: Number(process.env.PGPOOL_MAX || 10),
    connectionTimeoutMillis: 15000,
    // Recycle quiet or long-lived pooler sockets before hosted PostgreSQL
    // gateways close them without warning. TCP keepalive also detects dead
    // paths sooner when a checked-out client is held for a lock or transaction.
    idleTimeoutMillis: 30000,
    maxLifetimeSeconds: 300,
    keepAlive: true,
    keepAliveInitialDelayMillis: 1000,
    application_name: 'right-head-crm'
  });
  try {
  pool.on('error', err => {
    if (isConnectionError(err)) console.warn('Idle PostgreSQL connection was closed; the pool will reconnect on demand:', err.message);
    else console.error('Unexpected idle PostgreSQL client error:', err.message);
  });
  await pool.query('SELECT 1');
  await pool.query(`CREATE TABLE IF NOT EXISTS public.records (collection TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id)); CREATE TABLE IF NOT EXISTS public.meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_records_collection ON public.records(collection);`);
  const keyCheck = await pool.query('SELECT v FROM public.meta WHERE k = $1', ['key_check']);
  if (keyCheck.rowCount) {
    try { if (decrypt(key, 'meta/key_check', keyCheck.rows[0].v) !== 'crm-ok') throw new Error('mismatch'); }
    catch { throw new Error('CRM_ENCRYPTION_KEY does not match this PostgreSQL database. Use the original key; do not change or regenerate it.'); }
  } else {
    // Add the marker only when this is a new/compatible empty metadata table.
    await pool.query('INSERT INTO public.meta (k, v) VALUES ($1, $2) ON CONFLICT (k) DO NOTHING', ['key_check', encrypt(key, 'meta/key_check', 'crm-ok')]);
    const verified = await pool.query('SELECT v FROM public.meta WHERE k = $1', ['key_check']);
    try { if (decrypt(key, 'meta/key_check', verified.rows[0].v) !== 'crm-ok') throw new Error('mismatch'); }
    catch { throw new Error('The database contains an incompatible key_check. No records were modified.'); }
  }
  const state = { key, pool, records: Object.fromEntries(ALL.map(c => [c, new Map()])), queue: Promise.resolve(), generation: 0, recovering: null, failed: null };
  const rows = await pool.query('SELECT collection, id, version, data FROM public.records ORDER BY collection, id');
  for (const row of rows.rows) {
    if (!state.records[row.collection]) continue;
    try { state.records[row.collection].set(row.id, { json: decrypt(key, `${row.collection}/${row.id}`, row.data), version: Number(row.version) }); }
    catch (err) { throw new Error(`Could not decrypt record ${row.collection}/${row.id}. Verify CRM_ENCRYPTION_KEY. No data was changed.`); }
  }
  states.set(pool, state);
  return pool;
  } catch (err) {
    await pool.end().catch(() => {});
    if (err.code === '28P01') throw new Error('PostgreSQL rejected the configured database credentials. For Talent Acquisition, reset the Supabase database password and update SUPABASE_DB_URL with a fresh connection string.');
    throw err;
  }
}
const stateOf = database => { const s = states.get(database); if (!s) throw new Error('database is not open'); if (s.failed) throw new Error('Database persistence failed; restart the CRM after resolving the PostgreSQL issue.'); if (s.recovering) { const e = new Error('The database is refreshing after a concurrent update. Please retry shortly.'); e.code = 'CRM_DATABASE_RECOVERING'; throw e; } return s; };
function readDatabase(database, collections = COLLECTIONS) { const st = stateOf(database), out = {}, versions = new Map(), requested = new Set([...collections, SETTINGS]); for (const coll of COLLECTIONS) { out[coll] = []; if (!requested.has(coll)) continue; for (const [id, e] of st.records[coll]) { out[coll].push(JSON.parse(e.json)); versions.set(`${coll}/${id}`, e.version); } } const s = st.records[SETTINGS].get(SETTINGS_ID); out.settings = normalizeSettings(s ? JSON.parse(s.json) : null); delete out.settings.id; if (s) versions.set(`${SETTINGS}/${SETTINGS_ID}`, s.version); Object.defineProperty(out, '__versions', { value: versions }); return out; }
async function readFreshDatabase(database, collections = COLLECTIONS) {
  const st = stateOf(database);
  await flush(database);
  const requested = [...new Set([...collections, SETTINGS])];
  const result = await queryWithConnectionRetry(st.pool, 'SELECT collection, id, version, data FROM public.records WHERE collection = ANY($1::text[]) ORDER BY collection, id', [requested]);
  const records = Object.fromEntries(ALL.map(collection => [collection, new Map()]));
  for (const row of result.rows) {
    if (!records[row.collection]) continue;
    const version = Number(row.version);
    const existing = st.records[row.collection] && st.records[row.collection].get(row.id);
    if (existing && existing.version === version) {
      records[row.collection].set(row.id, existing);
    } else {
      records[row.collection].set(row.id, { json: decrypt(st.key, `${row.collection}/${row.id}`, row.data), version });
    }
  }
  // Keep the write cache aligned with the same database snapshot returned to
  // readers. Otherwise a later save compares fresh UI data against stale
  // in-memory versions and reports a false concurrent-update conflict.
  for (const collection of requested) st.records[collection] = records[collection];
  const out = {}, versions = new Map();
  for (const coll of COLLECTIONS) {
    out[coll] = [];
    const sourceMap = requested.includes(coll) ? records[coll] : (st.records[coll] || new Map());
    for (const [id, entry] of sourceMap) { out[coll].push(JSON.parse(entry.json)); versions.set(`${coll}/${id}`, entry.version); }
  }
  const settings = records[SETTINGS].get(SETTINGS_ID);
  out.settings = normalizeSettings(settings ? JSON.parse(settings.json) : null);
  delete out.settings.id;
  if (settings) versions.set(`${SETTINGS}/${SETTINGS_ID}`, settings.version);
  Object.defineProperty(out, '__versions', { value: versions });
  return out;
}
function readRecord(database, collection, id) { const st = stateOf(database); const e = st.records[collection] && st.records[collection].get(id); return e ? JSON.parse(e.json) : null; }
async function reloadRecords(database, st) {
  const result = await queryWithConnectionRetry(st.pool, 'SELECT collection, id, version, data FROM public.records ORDER BY collection, id');
  const records = Object.fromEntries(ALL.map(collection => [collection, new Map()]));
  for (const row of result.rows) {
    if (!records[row.collection]) continue;
    const version = Number(row.version);
    const existing = st.records[row.collection] && st.records[row.collection].get(row.id);
    if (existing && existing.version === version) {
      records[row.collection].set(row.id, existing);
    } else {
      records[row.collection].set(row.id, {
        json: decrypt(st.key, `${row.collection}/${row.id}`, row.data),
        version
      });
    }
  }
  st.records = records;
}
async function recoverRecords(database, st) {
  st.generation++;
  let recovery;
  recovery = reloadRecords(database, st)
    .catch(err => { st.failed = err; throw err; })
    .finally(() => { if (st.recovering === recovery) st.recovering = null; });
  st.recovering = recovery;
  await recovery;
}
function persistChanges(database, st, changes) {
  const generation = st.generation;
  const operation = st.queue.catch(() => {}).then(async () => {
    if (st.failed) throw st.failed;
    if (generation !== st.generation) throw conflict();
    let client;
    let failure = null;
    try {
      client = await st.pool.connect();
      watchCheckedOutClient(client);
      await client.query('BEGIN');
      // Bulk historical imports can create thousands of independent records.
      // Batch inserts to avoid one database round trip per imported CV share.
      const inserts = changes.filter(c => c.type === 'put' && c.expectedVersion === null);
      for (let offset = 0; offset < inserts.length; offset += 1000) {
        const batch = inserts.slice(offset, offset + 1000), values = [];
        const tuples = batch.map((c, index) => {
          const base = index * 4;
          values.push(c.coll, c.id, c.version, encrypt(st.key, `${c.coll}/${c.id}`, c.json));
          return `($${base + 1},$${base + 2},$${base + 3},$${base + 4})`;
        });
        try { await client.query(`INSERT INTO public.records (collection,id,version,data) VALUES ${tuples.join(',')}`, values); }
        catch (err) { if (err.code === '23505') throw conflict(); throw err; }
      }
      for (const c of changes) {
        if (c.type === 'put') {
          if (c.expectedVersion === null) continue;
          const encrypted = encrypt(st.key, `${c.coll}/${c.id}`, c.json);
          const r = await client.query('UPDATE public.records SET version=$1, data=$2 WHERE collection=$3 AND id=$4 AND version=$5', [c.version, encrypted, c.coll, c.id, c.expectedVersion]);
          if (r.rowCount !== 1) throw conflict();
        } else {
          const r = await client.query('DELETE FROM public.records WHERE collection=$1 AND id=$2 AND version=$3', [c.coll,c.id,c.expectedVersion]);
          if (r.rowCount !== 1) throw conflict();
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      if (client) try { await client.query('ROLLBACK'); } catch {}
      failure = err;
    }
    finally { if (client) client.release(failure || undefined); }
    if (!failure) return;
    if (failure.code === 'CRM_CONCURRENT_UPDATE') {
      await recoverRecords(database, st);
    } else if (isConnectionError(failure)) {
      await recoverRecords(database, st);
    } else {
      st.failed = failure;
    }
    throw failure;
  });
  st.queue = operation;
  operation.catch(() => { if (st.queue === operation) st.queue = Promise.resolve(); });
  return st.queue;
}
function writeDatabase(database, db, includeSettings = true) {
  const st = stateOf(database), base = db && db.__versions;
  if (!base) throw new Error('writeDatabase needs an object returned by readDatabase');
  const changes = [], present = new Set();
  const consider = (coll, obj) => {
    if (!obj || typeof obj !== 'object' || typeof obj.id !== 'string' || !obj.id) throw new Error(`a ${coll} record has no id`);
    const key = coll + '/' + obj.id; present.add(key); const json = JSON.stringify(obj), cur = st.records[coll].get(obj.id);
    if (!cur) { if (base.has(key)) throw conflict(); changes.push({ type:'put', coll, id:obj.id, json, version:1, expectedVersion:null }); return; }
    if (cur.json === json) return;
    if (base.get(key) !== cur.version) throw conflict();
    changes.push({ type:'put', coll, id:obj.id, json, version:cur.version+1, expectedVersion:cur.version });
  };
  for (const coll of COLLECTIONS) for (const obj of db[coll] || []) consider(coll,obj);
  if (includeSettings) consider(SETTINGS,{...normalizeSettings(db.settings),id:SETTINGS_ID});
  for (const [key, ver] of base) { if (present.has(key)) continue; const i=key.indexOf('/'), coll=key.slice(0,i), id=key.slice(i+1), cur=st.records[coll] && st.records[coll].get(id); if (!cur) continue; if (cur.version !== ver) throw conflict(); changes.push({type:'del',coll,id,expectedVersion:ver}); }
  for (const c of changes) { if (c.type==='put') st.records[c.coll].set(c.id,{json:c.json,version:c.version}); else st.records[c.coll].delete(c.id); }
  if (changes.length) { const p = persistChanges(database,st,changes); for (const c of changes) { if(c.type==='put') base.set(c.coll+'/'+c.id,c.version); else base.delete(c.coll+'/'+c.id); } p.catch(()=>{}); }
  return undefined;
}
function updateRecords(database, fn) { const st=stateOf(database), staged=new Map(); const get=(coll,id)=>{const s=staged.get(coll+'/'+id);if(s)return JSON.parse(s.json);const e=st.records[coll]&&st.records[coll].get(id);return e?JSON.parse(e.json):undefined;}; const set=(coll,obj)=>{if(!st.records[coll])throw new Error('unknown collection '+coll);if(!obj||typeof obj.id!=='string'||!obj.id)throw new Error(`a ${coll} record has no id`);const key=coll+'/'+obj.id,cur=st.records[coll].get(obj.id),prev=staged.get(key);staged.set(key,{type:'put',coll,id:obj.id,json:JSON.stringify(obj),version:(prev?prev.version:cur?cur.version:0)+1,expectedVersion:prev?prev.version:cur?cur.version:null});}; fn({get,set}); const changes=[...staged.values()]; for(const c of changes)st.records[c.coll].set(c.id,{json:c.json,version:c.version}); if(changes.length)persistChanges(database,st,changes).catch(()=>{}); }
async function flush(database) { const st = states.get(database); if (!st) return; await st.queue; if (st.failed) throw st.failed; if (st.recovering) await st.recovering; }
async function closeDatabase(database) { const st = states.get(database); if (!st) return; try { await flush(database); } finally { await st.pool.end(); states.delete(database); } }
async function tryAdvisoryLock(database, name) {
  const st = stateOf(database), client = await st.pool.connect();
  watchCheckedOutClient(client);
  try {
    const result = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [String(name)]);
    if (!result.rows[0]?.locked) { client.release(); return null; }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try { await client.query('SELECT pg_advisory_unlock(hashtext($1))', [String(name)]); }
      finally { client.release(); }
    };
  } catch (err) { client.release(); throw err; }
}
module.exports = { openDatabase, readDatabase, readFreshDatabase, writeDatabase, readRecord, updateRecords, flush, closeDatabase, tryAdvisoryLock, postgresConnectionOptions, COLLECTIONS };
