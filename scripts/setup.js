// Creates .env with a generated shared password and encryption key. Never overwrites an existing .env.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const file = path.join(__dirname, '..', '.env');
if (fs.existsSync(file)) {
  console.log('.env already exists, so nothing was changed.');
  process.exit(0);
}
const password = crypto.randomBytes(18).toString('base64url');
const key = crypto.randomBytes(32).toString('base64');
fs.writeFileSync(file, `DATABASE_URL=\nSUPABASE_DB_URL=\nAPP_PASSWORD=${password}\nCRM_ENCRYPTION_KEY=${key}\nCRM_LOGIN_PASSWORD=\nTALENT_LOGIN_PASSWORD=\n`, { mode: 0o600 });
console.log(`Created .env

  Session signing secret : ${password}
  Encryption key : ${key}

Save BOTH in your company password manager.
Backups can only be opened with the same encryption key. If you lose it, the data cannot be recovered.
Set DATABASE_URL to the Main CRM Supabase PostgreSQL URL and SUPABASE_DB_URL to the separate Talent Acquisition Supabase URL. Add the existing CRM_LOGIN_PASSWORD and TALENT_LOGIN_PASSWORD values; setup never creates or resets user accounts. If connecting to existing encrypted data, use its original CRM_ENCRYPTION_KEY. Never change that key without re-encrypting the data.\nNext: npm start   then open http://localhost:3000`);
