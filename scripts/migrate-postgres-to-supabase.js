'use strict';
const { Client } = require('pg');
const { postgresConnectionOptions } = require('../lib/database-postgres');

async function main() {
  if (process.env.SUPABASE_DB_URL) {
    throw new Error('This legacy migrator copies every collection into one database and is unsafe for separate CRM and TA Supabase projects. No data was copied. Use a collection-specific migration only after its mapping is approved.');
  }
  const sourceUrl = process.env.DATABASE_URL;
  const targetUrl = process.env.SUPABASE_DB_URL;
  if (!sourceUrl) throw new Error('DATABASE_URL must contain the source Neon PostgreSQL connection string.');
  if (!targetUrl) throw new Error('SUPABASE_DB_URL must contain the target Supabase PostgreSQL connection string.');
  const sourceAddress = new URL(sourceUrl), targetAddress = new URL(targetUrl);
  if (sourceAddress.host === targetAddress.host && sourceAddress.pathname === targetAddress.pathname) {
    throw new Error('Source and target point to the same database. Migration stopped.');
  }

  const source = new Client(postgresConnectionOptions(sourceUrl));
  const target = new Client(postgresConnectionOptions(targetUrl));
  try {
    await Promise.all([source.connect(), target.connect()]);
    const sourceTables = await source.query(`SELECT to_regclass('public.records') AS records, to_regclass('public.meta') AS meta`);
    if (!sourceTables.rows[0].records || !sourceTables.rows[0].meta) throw new Error('Source is missing CRM tables. No data was copied.');
    await target.query(`CREATE TABLE IF NOT EXISTS public.records (collection TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id)); CREATE TABLE IF NOT EXISTS public.meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_records_collection ON public.records(collection);`);

    const records = await source.query('SELECT collection, id, version, data FROM public.records ORDER BY collection, id');
    const metadata = await source.query('SELECT k, v FROM public.meta ORDER BY k');
    console.log(`Source rows: ${records.rowCount} records and ${metadata.rowCount} metadata entries.`);

    await target.query('BEGIN');
    try {
      const existing = await target.query(`SELECT (SELECT COUNT(*)::int FROM public.records) AS records, (SELECT COUNT(*)::int FROM public.meta) AS metadata`);
      if (existing.rows[0].records || existing.rows[0].metadata) throw new Error('Supabase target is not empty. Migration stopped to protect its data.');
      for (let offset = 0; offset < records.rows.length; offset += 500) {
        const batch = records.rows.slice(offset, offset + 500), values = [];
        const tuples = batch.map((row, i) => {
          const n = i * 4;
          values.push(row.collection, row.id, row.version, row.data);
          return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4})`;
        });
        if (tuples.length) await target.query(`INSERT INTO public.records (collection, id, version, data) VALUES ${tuples.join(', ')}`, values);
      }
      for (const item of metadata.rows) await target.query('INSERT INTO public.meta (k, v) VALUES ($1, $2)', [item.k, item.v]);
      const verify = await target.query(`SELECT (SELECT COUNT(*)::int FROM public.records) AS records, (SELECT COUNT(*)::int FROM public.meta) AS metadata`);
      if (verify.rows[0].records !== records.rowCount || verify.rows[0].metadata !== metadata.rowCount) throw new Error('Target verification counts do not match source. Transaction will be rolled back.');
      await target.query('COMMIT');
      console.log(`Migration complete. Supabase has ${verify.rows[0].records} records and ${verify.rows[0].metadata} metadata entries.`);
      console.log('Keep the existing CRM_ENCRYPTION_KEY when switching the app to Supabase.');
    } catch (error) {
      await target.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    await Promise.all([source.end().catch(() => {}), target.end().catch(() => {})]);
  }
}

main().catch(error => { console.error('Supabase migration failed:', error.message); process.exitCode = 1; });
