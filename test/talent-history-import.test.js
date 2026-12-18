'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { extractWorkbook, importWorkbook, rebuildWorkbook } = require('../lib/talent-history-import');
const { buildRecruitmentMis } = require('../lib/talent-mis');

function fixtureWorkbook() {
  const workbook = XLSX.utils.book_new();
  const interview = XLSX.utils.aoa_to_sheet([
    ['Recruiter', 'Company', 'Profile', 'Candidate', 'Mode', 'Time', 'Remarks', 'Feedback', 'Email'],
    ['Alex', 'Acme', 'Engineer', 'Jordan Lee', 'PI', '10:00 AM', 'Round one feedback', '', 'jordan@example.test'],
    ['Alex', 'Acme', 'Engineer', 'Jordan Lee', 'Technical', '11:00 AM', 'Round two feedback', '', 'jordan@example.test'],
    ['Alex', 'Acme', 'Engineer', 'Jordan Lee', 'Technical', '11:00 AM', 'Round two feedback', '', 'jordan@example.test'],
    ['03-10-2024']
  ]);
  interview['!merges'] = [XLSX.utils.decode_range('A5:A6')];
  XLSX.utils.book_append_sheet(workbook, interview, 'Interview Tracker');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Shortlisted / Offer Awaited'], ['TA Name', 'Month', 'Company', 'Profile', 'Candidate', 'Status', 'Final Call', 'DOJ', 'Remarks'],
    ['Alex', 'May', 'Acme', 'Engineer', 'Jordan Lee', 'Offered', 'Accepted', '', 'Offer notes']
  ]), 'Shortlisted Offered');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Week 1', 'Week Date: 1st May - 7th May'], ['Recruiter', 'Metric', 'Monday', 'Tuesday'], ['Alex', 'Candidate Shared', 2, 1], [], ['Target', 5, 4]
  ]), 'Weekly Tracker');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Date', 'Skill', 'Candidate Name', 'Mobile', 'Email', 'Status / Feedback'], ['1st May 2024', 'Engineer', 'Sam Patel', '9876543210', 'sam@example.test', 'Available soon']
  ]), 'Fint Sol');
  workbook.Workbook = { Sheets: workbook.SheetNames.map((name, index) => ({ name, Hidden: index === 3 ? 1 : 0 })) };
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

test('detects visible and hidden sheets and retains their sparse workbook structure', () => {
  const info = extractWorkbook(fixtureWorkbook());
  assert.deepEqual(info.detected.map(sheet => sheet.name), ['Interview Tracker', 'Shortlisted Offered', 'Weekly Tracker', 'Fint Sol']);
  assert.equal(info.detected[3].hidden, true);
  assert.equal(info.detected[0].merges, 1);
  assert.equal(info.sheets.find(sheet => sheet.name === 'Weekly Tracker').rows[3].length, 0, 'blank row position is retained');
});

test('imports candidate and weekly sheets with exact duplicate safety and distinct interview rounds', () => {
  const buffer = fixtureWorkbook(), db = { candidates: [], taHistoricalImports: [] };
  const selected = extractWorkbook(buffer).detected.map(sheet => sheet.name);
  const report = importWorkbook(db, buffer, selected, 'fixture.xlsx');
  const jordan = db.candidates.find(candidate => candidate.name === 'Jordan Lee');
  assert.equal(jordan.interviews.length, 2, 'separate interview rounds remain separate; an exact repeated row is skipped');
  assert.equal(jordan.interviews[0].date, '2024-10-03', 'a date separator applies to the rows immediately above it');
  assert.equal(jordan.interviews[0].recruiter, 'Alex', 'headed interview imports read recruiter from the Recruiter column');
  assert.ok(db.candidates.some(candidate => candidate.name === 'Sam Patel'), 'hidden sourcing sheet is imported');
  assert.equal(report.duplicatesSkipped, 1);
  assert.equal(report.worksheets.find(sheet => sheet.type === 'weekly').archived, true);
  assert.equal(db.taHistoricalImports[0].sheets.length, 4);
  assert.equal(db.taHistoricalImports[0].sheets.find(sheet => sheet.type === 'weekly').rows[3].length, 0);
  const archived = XLSX.read(XLSX.write(rebuildWorkbook(db.taHistoricalImports[0]), { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  assert.equal(archived.Sheets['Weekly Tracker']['D3'].v, 1);
  assert.equal(archived.Sheets['Interview Tracker']['!merges'].length, 1);
  assert.equal(archived.Workbook.Sheets.find(sheet => sheet.name === 'Fint Sol').Hidden, 1);
});

test('finds the candidate header in a Joined Offered sheet after the first 30 rows', () => {
  const workbook = XLSX.utils.book_new();
  const rows = Array.from({ length: 31 }, (_, index) => [`Workbook notes ${index + 1}`]);
  rows.push(['TA Name', 'Month', 'Company', 'Profile', 'Candidate', 'Status', 'Joining date', 'Remarks']);
  rows.push(['Priyasi', 'April 2026', 'Automat', 'Sales Head Water Meter', 'Vineet Saini', 'Vikas in Discussion', '25 May 2026', 'Offered Accepted']);
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Joined Offered');

  const db = { candidates: [], taHistoricalImports: [] };
  const report = importWorkbook(db, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), ['Joined Offered'], 'joined.xlsx');

  assert.equal(db.candidates[0].name, 'Vineet Saini');
  assert.equal(db.candidates[0].source, 'Joined Offered');
  assert.equal(report.candidatesCreated, 1);
});

test('imports headerless Joined Offered rows in the standard eight-column order', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Priyasi', 'April 2026', 'Automat', 'Sales Head Water Meter', 'Vineet Saini', 'Vikas in Discussion', '25 May 2026', 'Offered Accepted 23 Fixed and 3 Lakh Variable']
  ]), 'Joined Offered');

  const db = { candidates: [], taHistoricalImports: [] };
  const report = importWorkbook(db, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), ['Joined Offered'], 'pasted-joined.xlsx');
  const [candidate] = db.candidates;

  assert.equal(candidate.name, 'Vineet Saini');
  assert.equal(candidate.recruiter, '', 'the first positional value is not treated as a recruiter without a Recruiter/TA Name header');
  assert.equal(candidate.company, 'Automat');
  assert.equal(candidate.doj, '2026-05-25');
  assert.equal(candidate.remarks, 'Offered Accepted 23 Fixed and 3 Lakh Variable');
  assert.equal(report.candidatesCreated, 1);
});

test('keeps selected separate from offered and does not infer outcomes from a sheet name or joining date', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['TA Name', 'Month', 'Company', 'Profile', 'Candidate', 'Status', 'Final Call', 'DOJ', 'Remarks'],
    ['Asha', '2026-03', 'Acme', 'Engineer', 'Selected Candidate', 'Selected', '', '', ''],
    ['Asha', '', 'Acme', 'Engineer', 'Undated Selected Candidate', 'Selected', '', '', '']
  ]), 'Shortlisted Offered');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['TA Name', 'Month', 'Company', 'Profile', 'Candidate', 'Status', 'Joining date', 'Remarks'],
    ['Asha', '2026-03', 'Acme', 'Engineer', 'Discussion Candidate', 'In Discussion', '2026-03-10', ''],
    ['Asha', '2026-03', 'Acme', 'Engineer', 'Joining Candidate', 'Joining', '2026-03-11', '']
  ]), 'Joined Offered');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Candidate', 'Company', 'Profile', 'Interview Date', 'Candidate Status', 'Client Status', 'Selected Date', 'Offered Date', 'Recruiter'],
    ['Interview Selected', 'Acme', 'Engineer', '2026-03-05', 'Interviewed', 'Selected', '2026-03-06', '', 'Asha'],
    ['Interview Offered', 'Acme', 'Engineer', '2026-03-05', 'Offered', 'Offer released', '', '2026-03-07', 'Asha']
  ]), 'Interview Tracker');

  const db = { candidates: [], taHistoricalImports: [] };
  const names = extractWorkbook(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })).detected.map(sheet => sheet.name);
  importWorkbook(db, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), names, 'outcomes.xlsx');

  const selected = db.candidates.find(candidate => candidate.name === 'Selected Candidate');
  const discussion = db.candidates.find(candidate => candidate.name === 'Discussion Candidate');
  const joining = db.candidates.find(candidate => candidate.name === 'Joining Candidate');
  assert.equal(selected.stage, 'Offer', 'the pipeline stage remains compatible with existing candidate views');
  assert.equal(selected.statusHistory[0].stage, 'Selected');
  assert.equal(discussion.stage, 'Screening');
  assert.equal(joining.stage, 'Joined');

  const report = buildRecruitmentMis({ now: new Date('2026-03-15T12:00:00Z'), candidates: db.candidates });
  assert.equal(report.summary.selected, 2);
  assert.equal(report.summary.offered, 1);
  assert.equal(report.summary.joined, 1);
  assert.ok(report.dataQuality.undatedMilestones > 0, 'an outcome without a reliable date is not assigned to the import date');
});

test('imports CV shares without assigning a positional value as recruiter when no recruiter header exists', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['2026-10-01', 'Asha', '10:00 AM', 'Acme', 'Engineer', 'Jordan Lee', 'Engineer', 'Pune', 'Hybrid', '5 years', 'Northwind', '8 LPA', '10 LPA', '30 days', '', '9876543210', 'jordan@example.test']
  ]), 'CV Shared');

  const db = { candidates: [], taCvShares: [], taHistoricalImports: [] };
  importWorkbook(db, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), ['CV Shared'], 'cv-shares.xlsx');

  assert.equal(db.taCvShares[0].candidateName, 'Jordan Lee');
  assert.equal(db.taCvShares[0].company, 'Acme');
  assert.equal(db.taCvShares[0].recruiter, '');
});

test('does not infer interview recruiter from another column when the recruiter header is absent', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Candidate', 'Company', 'Profile', 'Interview Date', 'Mode', 'Time', 'Candidate Status', 'Client Status', 'Contact Details', 'Remarks'],
    ['Jordan Lee', 'Acme', 'Engineer', '2024-10-04', 'Video', '09:00', 'Interviewed', 'Feedback pending', 'jordan@example.test', 'Round notes']
  ]), 'Interview Tracker');
  const db = { candidates: [], taHistoricalImports: [] };
  importWorkbook(db, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), ['Interview Tracker'], 'interviews.xlsx');
  const candidate = db.candidates[0];

  assert.equal(candidate.name, 'Jordan Lee');
  assert.equal(candidate.company, 'Acme');
  assert.equal(candidate.recruiter, '');
});

test('Interview Tracker imports set only final candidate outcomes and preserve stages for in-progress statuses', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Candidate', 'Company', 'Profile', 'Candidate Status', 'Client Status'],
    ['Shortlisted Sam', 'Acme', 'Engineer', 'Shortlisted for TI', ''],
    ['Selected Alex', 'Acme', 'Engineer', 'Selected', ''],
    ['Offer May', 'Acme', 'Engineer', 'Offered', ''],
    ['Rejected Pat', 'Acme', 'Engineer', 'Not shortlisted, poor communication', ''],
    ['No-show Lee', 'Acme', 'Engineer', 'NO show', ''],
    ['Progress Kim', 'Acme', 'Engineer', 'Hold', '']
  ]), 'Interview Tracker');
  const db = {
    candidates: [{ id: 'existing-offer', name: 'Progress Kim', company: 'Acme', role: 'Engineer', stage: 'Offer', interviews: [], statusHistory: [] }],
    taHistoricalImports: []
  };
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  importWorkbook(db, buffer, ['Interview Tracker'], 'outcomes.xlsx');
  const stageOf = name => db.candidates.find(candidate => candidate.name === name).stage;

  assert.equal(stageOf('Shortlisted Sam'), 'Shortlisted');
  assert.equal(stageOf('Selected Alex'), 'Shortlisted');
  assert.equal(stageOf('Offer May'), 'Offer');
  assert.equal(stageOf('Rejected Pat'), 'Rejected');
  assert.equal(stageOf('No-show Lee'), 'Rejected');
  assert.equal(stageOf('Progress Kim'), 'Offer');
});

test('reimporting an already imported workbook checks its rows without duplicating archive or candidate rows', () => {
  const buffer = fixtureWorkbook(), db = { candidates: [], taHistoricalImports: [] }, names = extractWorkbook(buffer).detected.map(sheet => sheet.name);
  importWorkbook(db, buffer, names, 'fixture.xlsx');
  const before = db.candidates.length;
  const again = importWorkbook(db, buffer, names, 'fixture.xlsx');
  assert.equal(db.candidates.length, before);
  assert.equal(db.taHistoricalImports.length, 1);
  assert.ok(again.worksheets.every(sheet => sheet.status === 'imported'));
  assert.ok(again.duplicatesSkipped >= 2, 'existing interviews are recognized and skipped');
});

test('reprocesses an archived worksheet whose previous import report recorded zero rows', () => {
  const buffer = fixtureWorkbook(), db = { candidates: [], taHistoricalImports: [] }, names = extractWorkbook(buffer).detected.map(sheet => sheet.name);
  importWorkbook(db, buffer, names, 'fixture.xlsx');
  db.candidates = [];
  db.taHistoricalImports[0].report.worksheets = db.taHistoricalImports[0].report.worksheets.map(sheet => ({ ...sheet, recordsImported: 0, candidatesCreated: 0, interviewsAdded: 0, cvSharesAdded: 0 }));
  const retried = importWorkbook(db, buffer, names, 'fixture.xlsx');
  assert.ok(db.candidates.some(candidate => candidate.name === 'Jordan Lee'));
  assert.ok(retried.candidatesCreated > 0);
  assert.ok(retried.worksheets.every(sheet => sheet.status === 'imported'));
});
