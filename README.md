# Company CRM

A CRM for a sales / outreach team: lead and communication statuses, calling, follow-up reminders, client replies, onboarding, red zone, mass mailing and automated sequences, tasks, deals, reports, templates, CSV/Excel import and export, and configurable AI. CRM persistence uses the existing PostgreSQL database through `DATABASE_URL`; Talent Acquisition can use a separate Supabase project. The existing SQLite adapter remains for local development and isolated compatibility tests. Existing record payloads and saved integration credentials remain encrypted with AES-256-GCM.

## Quick start

1. Install **Node.js 22.16 or newer** (24 recommended) from https://nodejs.org.
2. Set `DATABASE_URL` to Main CRM Supabase Project 1 and `SUPABASE_DB_URL` to Talent Acquisition Supabase Project 2, plus the existing `APP_PASSWORD`, `CRM_LOGIN_PASSWORD`, `TALENT_LOGIN_PASSWORD`, and `CRM_ENCRYPTION_KEY`. Preserve existing authentication values when migrating.
3. Run `database/schema.sql` in the SQL Editor of both Supabase projects. The schema uses `CREATE TABLE IF NOT EXISTS` and does not delete existing records.
4. Install and start:

```
npm install
npm start
```

Open http://localhost:3000 for the Right Head Management workspace selector. CRM signs in as `contact@righthead.in`; Talent Acquisition signs in as `avvni.sharrma@righthead.in`. HR Health Check is hosted in this app and saves completed reports in the encrypted database.

## Deploy on Render

The repository includes `render.yaml` for a Render web service. Push the repository to GitHub, then in Render choose **New → Blueprint** and connect that repository. During setup, provide the six prompted environment values from your private `.env`: `DATABASE_URL`, `SUPABASE_DB_URL`, `APP_PASSWORD`, `CRM_LOGIN_PASSWORD`, `TALENT_LOGIN_PASSWORD`, and `CRM_ENCRYPTION_KEY`. Keep the two database URLs pointed at their separate Supabase projects. `NODE_ENV` is set to `production` by the Blueprint, and Render supplies `PORT` automatically. The free plan may spin down when idle; choose a paid instance in Render if the app needs to stay continuously available.

**Moving from Neon to two Supabase projects:** the old `migrate-supabase` command is a full-database, single-target migration and is blocked when `SUPABASE_DB_URL` is configured. Do not use it for this split. First restore access to Neon, review the available exports, approve the collection/file mapping, and then use a collection-specific migration. No records are copied automatically at startup. Preserve the exact existing `CRM_ENCRYPTION_KEY` and authentication settings.

`npm test` runs the automated SQLite compatibility tests in an isolated temporary database. `npm run check` checks JavaScript syntax.

### Database notes
Production requires both `DATABASE_URL` and `SUPABASE_DB_URL` and does not fall back to SQLite. `DATABASE_URL` is Main CRM Supabase Project 1; `SUPABASE_DB_URL` is Talent Acquisition Supabase Project 2. Local development uses `data/crm.sqlite` for Main CRM when `DATABASE_URL` is absent. Both PostgreSQL projects use the same encrypted record format and the `records` and `meta` tables.

If the CRM PostgreSQL service is temporarily unavailable but Talent Acquisition must remain online, set `TALENT_ONLY_MODE=1` in the hosting environment. The app then serves Talent Acquisition from Supabase and returns HTTP 503 for CRM workspace routes; it does not write CRM changes to temporary local storage. Remove this flag after the CRM database is accessible again.

**Separate Talent Acquisition database.** Set `SUPABASE_DB_URL` to the Supabase PostgreSQL connection string for Talent Acquisition. CRM data continues using `DATABASE_URL`. Both connections use separate PostgreSQL pools. TA records use the same `CRM_ENCRYPTION_KEY`; the app never moves records between projects automatically.

## Supabase connection

- In each Supabase project's Settings → **Database**, copy its PostgreSQL connection string. Set Project 1 as `DATABASE_URL` and Project 2 as `SUPABASE_DB_URL`. Keep both URLs private.
- Set `CRM_ENCRYPTION_KEY` to the original key if reusing an existing encrypted database. For a new empty database, generate a 32-byte base64 key and store it securely.
- Set `APP_PASSWORD` to a strong password of at least 12 characters.
- Render: add both project URLs and the unchanged authentication/encryption variables in the service's **Environment** settings. Missing or broken production connections stop startup rather than using a local database.
- Run `database/schema.sql` in both Supabase SQL Editors, or allow the server to create the same tables on startup.
- Check Project 1 with `npm run check-main-db` and Project 2 with `npm run check-supabase`.

## Using it

**Management portal.** The home page links to CRM, Talent Acquisition, HR Health Check, and RecruitIQ. The public HR Health Check saves scored answers in the encrypted database and emails the section scores and priorities to `contact@righthead.in` using the existing Gmail API, SMTP, or Resend mail configuration. It still saves the report if mail delivery is not configured or fails and shows whether the email was sent. Talent Acquisition and RecruitIQ require the Talent Acquisition sign-in.

**RecruitIQ.** The Talent Acquisition workspace includes RecruitIQ Dashboard, Job Openings, Upload CVs, Candidate Database, AI Matching Results, Shortlisted Candidates, and Reports & Settings. Recruiters can create/edit multiple jobs, upload a JD or paste it, edit extracted requirements and per-job scoring weights, then bulk-upload up to 25 PDF/DOC/DOCX/text CVs (10 MB each, 20 MB total per batch) for an active job. Processing and failure state is saved per file; failed files can be retried. Searchable PDF and Word documents use the installed parsers. For scanned PDFs, install `pdftoppm` and `tesseract` on the server and optionally set `PDFTOPPM_CMD`, `TESSERACT_CMD`, and `OCR_LANG` (default language `eng`); without those executables, scanned files fail with an actionable message.

RecruitIQ AI extraction and matching use the server-side configured provider described under [AI features](#ai-features-groq-by-default). CV profile fields are kept only when supported by text in the CV; mandatory evidence is checked against the CV text. Scores are computed server-side from validated dimension scores and the job's weights. Default weights are Skills 30%, Relevant experience 20%, Industry experience 15%, Role and responsibilities 15%, Education 10%, Tools and certifications 10%; custom weights must total 100%. A missing mandatory requirement is flagged regardless of score. AI recommendations are advisory and never change a candidate's recruiter status.

RecruitIQ candidate profiles, CV text, processing records, job requirements and per-job match reports are stored in the existing encrypted record database, without a new SQL migration. Candidate deduplication uses normalized CV text, email or phone; records with a matching email link to the existing Talent Acquisition candidate without changing its pipeline workflow. One RecruitIQ candidate can have a separate report for every job, and an uploaded CV can be re-matched from the candidate database. Recruiter status, notes, rejection reason, owner and follow-up date are stored with candidate history. Excel export includes screening rankings, candidate records, shortlist and evidence sheets. **Print / Save PDF** opens the browser print dialog for the selected screening report. RecruitIQ shares the app's single Talent Acquisition login and its access control.

**CRM dashboard** and sidebar pages: All Clients, Calling Status, Follow-up Reminders, Replies (blue), Onboarded (green), Red Zone (red), Tasks, Deals Pipeline, Reports, Mass Mailing, Email Templates, AI Assistant, Settings & Import.

**Colour zones.** A client starts as New. Setting a call status makes them Contacted. "Client replied" turns them blue. Onboarded is green and Said No is red; both clear the reminder. Red Zone clients are never mailed.

**Client records.** In All Clients or another client list, use the row checkboxes to select multiple clients, then apply a shared stage, communication/call status, follow-up date, location, source, or notes update. Blank fields are left unchanged; use the clear checkboxes to clear supported details. The table scrolls horizontally on narrow screens to keep columns aligned.

**History.** Open History in the sidebar to review when client records were added, imported, changed, or deleted. Record changes show the previous and new values; search by client or value, or switch to all activity. New history is recorded from this update onward; older activity remains available, but past field values were not captured retroactively.

**Reminders.** Set "Next follow-up" on a client. It shows on the dashboard when due and the browser notifies you (checked every minute while the tab is open).

**Notification center.** Use the bell in the header to review due or overdue client follow-ups and tasks, recent client replies (last 30 days), and email campaigns with failures, interrupted sends, or uncertain delivery. Select a notification to open the related CRM page; mark items read individually or clear the unread count with **Mark all read**. Notifications refresh every minute while the tab is open, and read status is saved in that browser.

**Email follow-ups.** A one-to-one email automatically continues the latest email conversation for the selected client address. Follow-ups are numbered from 1, keep the original subject with `Re:`, and use the saved message/thread headers; choose **Start a new email conversation** to reset the count. For a mixed batch, choose **Choose individual clients**, select email addresses, and enable **Use a different message for each client’s next reminder number**. Or choose **Due follow-up reminders** and enable the same option to send each due client the message matching their next reminder number, across client stages. Write or choose templates for reminder #1–#4. The preview groups recipients by the next reminder number and shows why others will be skipped. Leave the option off to use the existing one-time, stage-specific reminder messages. At send time, the CRM rechecks each address's saved thread, due date, and reply status; it sends only the matching next reminder when due, skips clients who have replied or are not due, and locks each email thread while sending to prevent overlapping sends. Reminder #1 is the first follow-up after the initial email. Mass mail can also continue each recipient's latest thread with one shared message, and automated sequence reminders stay in the thread after the initial email. Messages sent before thread tracking was added may not have a saved message ID, so their `Re:` subject may not be enough for every email provider to group them. Sending a follow-up does not mark a client as Replied/Blue; record an actual client response with **Client replied**.

**Email sequences.** In Mass Mailing, select an audience (including **Due follow-up reminders**) and enable **Create a sequence with a different email for each follow-up**. Compose a separate subject and message for each of the five emails, or choose a saved template for each step. The initial email sends when you select Start, followed by reminders every 48 hours. A sequence starts paused; select Start to activate it. Existing sequences on the prior schedule are migrated when the server next starts; active sequences that have not sent their initial email become due immediately, while active reminders retain their interval anchor and paused sequences use the new schedule when resumed. After the final email, the CRM waits two days for a reply or onboarding; during that wait there is no client follow-up reminder. If neither is recorded, it moves the client to Red Zone and stops further follow-ups. A reply moves the client to Blue and stops the sequence; mark onboarded clients Green. The server scheduler continues while the browser is closed and resumes persisted schedules after a restart. Failures retry up to three times. Email replies must be logged with **Client replied**; automatic inbound email detection requires a separately configured mailbox/webhook integration.

**Communication.** Click-to-call opens the device's phone app and logs an attempt; choose a phone call outcome: Connected, No answer, Busy, or Call back. Communication status includes **Not interested in communication**, which suppresses outbound email, sequences, WhatsApp, and calling actions without marking a legal opt-out. **Email shared** and **Credentials shared** are separate Yes/No fields on a client row or in the client editor; they are also available for bulk updates and CSV export. The dashboard shows live totals and the six most recently updated clients for each sharing flag. Selecting **Call back** creates a high-priority task and reminder. WhatsApp links open the installed app; when Meta WhatsApp Cloud API credentials and a public webhook are configured in Settings, the CRM can send a message and record Meta delivery status. LinkedIn profile visits and drafted messages are recorded, while sending remains in LinkedIn because outbound messaging depends on LinkedIn's approved API permissions. A browser `tel:` link cannot choose the caller ID; use a configured phone or calling provider for that.

**Themes.** Use the Dark/Light mode toggle on the portal, sign-in, CRM, or Talent Acquisition workspace. The browser preference is shared across these pages; changing it in CRM also saves the account preference.

**Tasks.** To-dos with due date, priority and an optional client; filter by open / due today / overdue / done.

**Deals Pipeline.** Lead, Qualified, Proposal sent, Negotiation, Won, Lost. Drag cards between columns. Stage changes are logged on the client. Deleting a client keeps their deals (unlinked) so revenue history stays.

**Reports.** 7 / 30 / 90 days or 12 months: response rate, conversion, pipeline, weighted forecast (weights in `DEAL_WEIGHT`, `lib/tools.js`), won revenue, win rate, calling outcomes, activity, sources, tasks.

**Email Templates.** Save subject + message with `{{name}}` / `{{company}}`; load them in Mass Mailing or for one client. Outgoing emails automatically include the hosted Right Head logo beneath the message. Email clients that block external images may require the recipient to choose “Display images.”

**Export.** CSV for clients, deals, tasks and the activity log (spreadsheet formulas are neutralised).

### Importing clients (CSV or Excel)
Settings & Import > choose a `.csv`, `.xlsx` or `.xls` file > Import. Row 1 must be headings. Columns are matched **by heading**, ignoring capitals, spaces and dots: Name / Full Name / Client Name, Company / Company Name, Phone / Phone No. / Mobile, Email / Email ID, Source, Link, Status, Location / City, Remark, Notes, Meeting Status, Reminder 1..12, Follow Up, and more. Only the first Excel sheet is read.

- Columns it does not recognise are saved inside **Notes**, so nothing is lost.
- A row with no person name uses the company name; a row needs at least a name, company, email or phone.
- A bad value (two emails in one cell, "NA", a text phone number, an invalid date) is moved to Notes instead of rejecting the client.
- Duplicates are skipped by email, or by phone (the last 10 digits, so `+91 98765 43210` and `9876543210` match).
- When it finishes you get a summary: rows read, imported, skipped and why.

### Mass mailing and SMTP
Settings & Import > Email (SMTP). Gmail: host `smtp.gmail.com`, port `587`, username = your Gmail address, password = an **App Password**. The host must be a server name (not an email address) and "From" looks like `Company <you@company.com>`. Each client can have a primary email and additional addresses. In Mass Mailing, choose **Due follow-up reminders (today or overdue)** to send to clients whose reminder is due by the end of today. The CRM groups these clients by stage (New, Contacted, or Replied) and lets you write a separate subject and message for each stage; each client receives the version matching their stage. Onboarded, Red Zone, and opted-out clients are excluded from the due-reminder audience. This stage-based option sends a one-time campaign; automated sequences and regular campaigns remain available for other audiences. Alternatively, choose **Choose individual clients** to search clients across pipeline stages and select exact email addresses; **Select visible** chooses only each client's primary address. Until SMTP is configured, campaigns run in **simulation mode** (logged, nothing sent). Send only to people who agreed to hear from you and follow anti-spam law (India's DPDP Act, CAN-SPAM, GDPR). Gmail limits personal accounts to about 500 emails a day.

Add a client's additional email addresses in the client editor, one per line. CSV/Excel imports can provide multiple addresses in the Email column (separated by commas, semicolons, or slashes) or use an `Email 2` / `Alternate Emails` column.

## AI features (Google Gemini by default)
Settings & Import > General & AI > select Google Gemini or an OpenAI-compatible provider, set a model and API key, then Test AI Connection. Gemini uses `https://generativelanguage.googleapis.com/v1beta/openai` by default; the default model is `gemini-3.5-flash`. Or set `GEMINI_API_KEY` on the server. No AI API calls occur until a user clicks an AI feature. Model availability and limits can change; choose a model enabled for your account.

| Where | What it does |
|---|---|
| RecruitIQ | Extract job requirements and CV facts; weighted job matching and evidence-backed recommendations |
| Client > Summarize client | Summary, key points, open items, risk, next step |
| Client > Draft message | Email / WhatsApp / SMS draft; you edit, then copy, open WhatsApp or send |
| Client > Analyze reply | Sentiment, intent, next step, suggested reply, one-click Apply (stage + follow-up) |
| Mass Mailing / Templates > Write with AI | 1-3 campaign versions |
| AI Assistant page | Ask about clients, deals, tasks and results; it can create tasks and set reminders when asked, but cannot send, edit or delete |

When you use an AI button, the required client details (name, company, contact info, notes, recent activity and messages) are sent to the selected provider; the assistant can read any client you ask about. Drafts can be wrong: check names, facts and any `[bracketed]` blanks before sending. Client messages are treated as data, not instructions, and the server limits AI calls to 40 per minute. Groq model availability and limits can change; choose a model enabled for your account.

## Security and backups
- CRM and Talent Acquisition have separate email/password logins (`CRM_LOGIN_PASSWORD` and `TALENT_LOGIN_PASSWORD`, each at least 12 characters and different). `APP_PASSWORD` signs session tokens and should also be a strong secret. Sessions last 12 hours and use an HttpOnly SameSite cookie; 5 wrong attempts lock the login for 15 minutes. HR Health Check is public; its report submission is rate-limited and stored in the encrypted database.
- Every record and setting is encrypted at rest with AES-256-GCM using `CRM_ENCRYPTION_KEY`, which is never stored in the database. `GEMINI_API_KEY` and other provider keys set in the environment stay outside the database; keys entered in Settings are encrypted with the CRM settings.
- **Settings & Import > Download backup** regularly and store it securely. PostgreSQL mode exports a JSON backup of the CRM data; treat it as sensitive because the export contains decrypted record values. SQLite compatibility mode downloads an encrypted SQLite backup.
- Behind an HTTPS reverse proxy set `CRM_TRUST_PROXY=1`. Never commit `.env`; `.gitignore` excludes it. Configure environment variables in Render rather than uploading `.env`.
- If two people edit the same client at once, the later save gets a "changed by someone else" message instead of overwriting. After a PostgreSQL conflict, the server refreshes its cached records so later requests can continue.

## How it is optimized
- Encrypted records are decrypted once at startup and served from a process cache.
- PostgreSQL writes use parameterized queries, transactions, and version checks; only changed records are written.
- The existing SQLite adapter remains for isolated automated compatibility tests only; production requires Neon.
- Large lists draw 200 rows at a time ("Show more"); search waits for a pause in typing; the background refresh pauses when the tab is hidden.
- The Excel reader is served from this app (no internet needed) and imports upload in batches.

## Project structure
```
server.js              API, login, mass mail, backup (Express, Nodemailer)
lib/database.js        SQLite compatibility adapter for tests
lib/database-postgres.js Neon PostgreSQL adapter with encrypted records and version checks
database/schema.sql    Repeatable Neon schema setup
lib/tools.js           tasks, deals, templates, reports, CSV export
lib/ai.js              Gemini/OpenAI-compatible AI features and validated RecruitIQ prompts
lib/recruit-iq.js      RecruitIQ job, upload, candidate, match and report APIs
public/portal.html     product selector for CRM, Talent Acquisition, HR Health Check, and RecruitIQ
public/talent.*        authenticated candidate pipeline
public/recruit-iq.*    RecruitIQ dashboard, jobs, CV uploads, candidates, matching and exports
public/index.html      app shell        public/login.*   sign-in page
public/app.js          dashboard, clients, mass mail, settings, import
public/tools.js        tasks, deals board, reports, templates pages
public/ai.js           AI buttons, campaign writer, assistant chat
scripts/setup.js       creates .env       test/   automated tests
data/crm.sqlite        created on first run (back it up)
```

## API (for developers; all routes need a signed-in session)
`POST /api/auth/login|logout`, `GET /api/auth/session`; public HR Health Check submission: `POST /api/health-assessments`; RecruitIQ (Talent Acquisition session): `GET /api/recruit-iq`, `GET/POST /api/recruit-iq/jobs`, `PUT /api/recruit-iq/jobs/:id`, `POST /api/recruit-iq/jobs/{extract|read-document}`, `POST /api/recruit-iq/uploads`, `GET /api/recruit-iq/uploads`, `POST /api/recruit-iq/uploads/:id/retry`, `GET/POST /api/recruit-iq/candidates`, `PUT /api/recruit-iq/candidates/:id`, `POST /api/recruit-iq/jobs/:id/match/:candidateId`, and `GET /api/recruit-iq/export.xlsx`; existing Talent Acquisition: `GET/POST /api/candidates`, `PUT/DELETE /api/candidates/:id`; CRM: `GET/POST /api/clients`, `PUT/DELETE /api/clients/:id`, `GET /api/clients/:id/activities`, `POST /api/clients/:id/activity`, `POST /api/clients/import` (array); `GET /api/dashboard`; `GET/PUT /api/settings`; tasks, deals, templates: `GET/POST /api/{tasks|deals|templates}`, `PUT/DELETE /api/{...}/:id`; `GET /api/reports?days=30`; `GET /api/export/{clients|deals|tasks|activities}.csv`; `POST /api/mail/send`, `/api/mail/send-one`; `GET /api/mail/audience/:key`, `GET /api/campaigns`; `GET /api/backup`; `GET /api/ai/status`, `POST /api/ai/{test|draft|summary|analyze-reply|campaign|assistant}`.

## Ideas for next steps
Per-employee accounts and roles, click-to-call (Exotel / Knowlarity), WhatsApp Business API, email open tracking, and shared cache/locking for multi-instance deployments.
