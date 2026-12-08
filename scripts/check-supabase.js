'use strict';
const { Client } = require('pg');
const { postgresConnectionOptions } = require('../lib/database-postgres');

async function main() {
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('SUPABASE_DB_URL is not set. Add the Supabase PostgreSQL connection string to your environment.');
  const client = new Client(postgresConnectionOptions(url));
  try {
    await client.connect();
    const result = await client.query(`SELECT to_regclass('public.records') AS records, to_regclass('public.meta') AS meta`);
    const status = result.rows[0];
    console.log('Supabase connection: OK');
    console.log(`CRM tables: ${status.records && status.meta ? 'present' : 'missing'}`);
    if (status.records && status.meta) {
      const counts = await client.query(`SELECT (SELECT COUNT(*)::int FROM public.records) AS record_count, (SELECT COUNT(*)::int FROM public.meta) AS metadata_count`);
      console.log(`Encrypted records: ${counts.rows[0].record_count}; metadata entries: ${counts.rows[0].metadata_count}`);
    }
    else console.log('Next: run database/schema.sql in the Supabase SQL Editor.');
  } finally {
    await client.end();
  }
}

main().catch(error => { console.error('Supabase check failed:', error.message); process.exitCode = 1; });
