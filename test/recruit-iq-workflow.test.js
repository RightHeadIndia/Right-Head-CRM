'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { mount } = require('../lib/recruit-iq');

const cvFixtures = [
  {
    file: 'asha-sharma.txt', name: 'Asha Sharma', scores: [90, 90, 85, 100, 100, 100],
    text: 'Asha Sharma. Location Bengaluru. 6 years total experience and 4 years in banking domain. Skills Python and SQL. Built fraud analytics models for bank transaction monitoring. Education BSc Statistics. Bachelor degree completed.'
  },
  {
    file: 'rohan-mehta.txt', name: 'Rohan Mehta', scores: [70, 40, 60, 50, 80, 75],
    text: 'Rohan Mehta. Location Pune. 8 years total experience and 2 years in banking domain. Skills Python and Excel. Prepared weekly reports for a bank operations team. Education Bachelor degree in Commerce. Bachelor degree completed.'
  },
  {
    file: 'dev-iyer.txt', name: 'Dev Iyer', scores: [95, 95, 90, 100, 100, 100],
    text: 'Dev Iyer. Location Bengaluru. 7 years total experience and 5 years in banking domain. Skills Python and SQL. Built and deployed fraud analytics models for bank transaction monitoring. Education Bachelor degree in Computer Science. Bachelor degree completed.'
  }
];

function createTextPdf(text) {
  const safeText = text.replace(/[()\\]/g, '\\$&');
  const stream = `BT /F1 12 Tf 40 750 Td (${safeText}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'ascii');
}

function mockAnalysis(cvText) {
  const row = cvFixtures.find(fixture => cvText.includes(fixture.name));
  const [skillsScore, domainScore, responsibilitiesScore, experienceScore, educationScore, locationScore] = row.scores;
  const evidence = [
    'Skills Python and SQL',
    `${row.name === 'Asha Sharma' ? '4' : row.name === 'Rohan Mehta' ? '2' : '5'} years in banking domain`,
    row.name === 'Rohan Mehta' ? 'Prepared weekly reports for a bank operations team' : 'Built fraud analytics models for bank transaction monitoring',
    `${row.name === 'Asha Sharma' ? '6' : row.name === 'Rohan Mehta' ? '8' : '7'} years total experience`,
    'Bachelor degree completed',
    'Location Bengaluru'
  ];
  return {
    profile: {
      name: row.name,
      location: row.name === 'Rohan Mehta' ? 'Pune' : 'Bengaluru',
      totalExperience: `${row.name === 'Asha Sharma' ? '6' : row.name === 'Rohan Mehta' ? '8' : '7'} years total experience`,
      relevantExperience: evidence[1],
      skills: row.name === 'Rohan Mehta' ? ['Python', 'Excel'] : ['Python', 'SQL'],
      industries: ['Banking'],
      education: [row.name === 'Asha Sharma' ? 'BSc Statistics' : row.name === 'Rohan Mehta' ? 'Bachelor degree in Commerce' : 'Bachelor degree in Computer Science']
    },
    matching: {
      dimensions: [
        { name: 'Skills', score: skillsScore, evidence: evidence[0] },
        { name: 'Relevant domain experience', score: domainScore, evidence: evidence[1] },
        { name: 'Job responsibilities', score: responsibilitiesScore, evidence: evidence[2] },
        { name: 'Relevant experience duration', score: experienceScore, evidence: evidence[3] },
        { name: 'Education', score: educationScore, evidence: evidence[4] },
        { name: 'Location and availability', score: locationScore, evidence: evidence[5] },
        { name: 'CTC compatibility', score: 0, evidence: '' }
      ],
      matchedSkills: ['Python', 'SQL'], missingSkills: ['Scala'],
      skillsAnalysis: { practicalSkills: [
        { skill: 'Python', evidence: 'Skills Python and SQL', practicalExperience: true, required: true },
        { skill: 'SQL', evidence: 'Skills Python and SQL', practicalExperience: true, required: true }
      ] },
      domainAnalysis: { previousIndustries: ['Banking'], relevantDomainExperience: evidence[1], totalRelevantDomainYears: row.name === 'Asha Sharma' ? 4 : row.name === 'Rohan Mehta' ? 2 : 5, totalRelevantDomainExperience: evidence[1], transferableExperience: [], missingDomainRequirements: [] },
      mandatoryRequirements: [{ requirement: 'Bachelor degree', met: true, evidence: 'Bachelor degree completed' }],
      strengths: [evidence[2]], weaknesses: ['5 years banking domain experience'],
      experienceGap: 'Not Mentioned', recommendation: `${row.name} has evidence to review against the JD.`
    }
  };
}

async function startWorkflowServer(t, { failOnName = '', conflictJobTitle = '' } = {}) {
  let db = {
    recruitIqJobs: [], recruitIqCandidates: [], recruitIqMatches: [], recruitIqProcessingJobs: [],
    candidates: [], settings: { ai: { provider: 'gemini', apiKey: 'test-key' } }
  };
  let aiCalls = 0;
  let freshLoads = 0, conflictPending = Boolean(conflictJobTitle);
  const app = express();
  app.use(express.json({ limit: '30mb' }));
  mount(app, {
    load: () => db,
    loadFresh: async () => { freshLoads++; return structuredClone(db); },
    save: next => {
      if (conflictPending && next.recruitIqJobs.some(job => job.title === conflictJobTitle)) {
        conflictPending = false;
        const error = new Error('Simulated concurrent write.');
        error.code = 'CRM_CONCURRENT_UPDATE';
        throw error;
      }
      db = next;
    },
    flush: async () => {},
    now: () => new Date().toISOString(),
    analyze: async (_aiContext, input) => {
      aiCalls++;
      if (failOnName && input.cvText.includes(failOnName)) throw Object.assign(new Error('Mock Gemini unavailable.'), { status: 502 });
      return mockAnalysis(input.cvText);
    },
    extractJob: async () => ({ title: '', requirements: {} }),
    aiContext: { load: () => db }
  });
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { response, data: await response.json() };
  };
  return { request, getDb: () => db, getAiCalls: () => aiCalls, getFreshLoads: () => freshLoads };
}

test('JD creation reloads fresh data and retries a transient concurrent-write conflict', async t => {
  const { request, getDb, getFreshLoads } = await startWorkflowServer(t, { conflictJobTitle: 'Conflict Retry Engineer' });
  const saved = await request('/api/recruit-iq/jobs', {
    title: 'Conflict Retry Engineer',
    description: 'Engineer required to build reliable software systems and collaborate with product teams.'
  });
  assert.equal(saved.response.status, 200);
  assert.equal(getFreshLoads(), 2);
  assert.equal(getDb().recruitIqJobs.length, 1);
  assert.equal(getDb().recruitIqJobs[0].id, saved.data.id);
});

test('JD and three CV upload flow saves candidates, matches only selections, ranks them, and caches individual reports', async t => {
  const { request, getDb, getAiCalls } = await startWorkflowServer(t);
  const jdText = 'Banking fraud analyst requiring Python, SQL, practical fraud analytics, banking domain experience and a bachelor degree.';
  const readJd = await request('/api/recruit-iq/jobs/read-document', {
    name: 'banking-fraud-analyst.pdf', data: createTextPdf(jdText).toString('base64')
  });
  assert.equal(readJd.response.status, 200);
  assert.match(readJd.data.description, /practical fraud analytics/);
  const jd = await request('/api/recruit-iq/jobs', {
    title: 'Banking Fraud Analyst',
    description: readJd.data.description,
    requirements: { skills: ['Python', 'SQL'], preferredSkills: ['Scala'], industries: ['Banking'], responsibilities: ['fraud analytics'], mandatory: ['Bachelor degree'] }
  });
  assert.equal(jd.response.status, 200);
  const savedJobs = await request('/api/recruit-iq/jobs');
  assert.equal(savedJobs.response.status, 200);
  assert.equal(savedJobs.data.length, 1, 'the uploaded JD should be stored and visible after the save request');
  assert.equal(savedJobs.data[0].title, 'Banking Fraud Analyst');
  assert.match(savedJobs.data[0].description, /practical fraud analytics/);

  const uploaded = await request('/api/recruit-iq/uploads', {
    jobId: jd.data.id,
    files: cvFixtures.map(fixture => ({ name: fixture.file, data: Buffer.from(fixture.text).toString('base64') }))
  });
  assert.equal(uploaded.response.status, 202);
  const deadline = Date.now() + 10000;
  let candidates = [];
  while (Date.now() < deadline) {
    const snapshot = await request('/api/recruit-iq?view=matches');
    candidates = snapshot.data.candidates.filter(candidate => candidate.hasCv);
    if (candidates.length === 3 && snapshot.data.processing.every(item => item.status === 'processed')) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(candidates.length, 3, 'all three CVs should be extracted and saved');
  assert.deepEqual(candidates.map(candidate => candidate.name).sort(), cvFixtures.map(fixture => fixture.name).sort());

  const selected = candidates.filter(candidate => candidate.name !== 'Rohan Mehta');
  for (const candidate of selected) {
    const result = await request(`/api/recruit-iq/jobs/${jd.data.id}/match/${candidate.id}`, {});
    assert.equal(result.response.status, 200);
    assert.ok(result.data.match.total >= 0 && result.data.match.total <= 100);
    assert.equal(result.data.candidate.name, candidate.name);
  }

  const resultSnapshot = await request('/api/recruit-iq?view=matches');
  const selectedReports = resultSnapshot.data.matches.filter(match => match.jobId === jd.data.id);
  assert.equal(selectedReports.length, 2, 'the unselected candidate should not receive a report');
  const ranked = selectedReports.map(match => ({ match, candidate: resultSnapshot.data.candidates.find(candidate => candidate.id === match.candidateId) })).sort((a, b) => b.match.total - a.match.total);
  assert.deepEqual(ranked.map(row => row.candidate.name), ['Dev Iyer', 'Asha Sharma']);
  assert.ok(ranked[0].match.total > ranked[1].match.total);
  assert.ok(ranked[0].match.dimensions.some(dimension => dimension.name === 'Skills' && dimension.evidence !== 'No supporting evidence found in the CV; this area receives 0 points.'));

  const callsBeforeCache = getAiCalls();
  const cached = await request(`/api/recruit-iq/jobs/${jd.data.id}/match/${ranked[0].candidate.id}`, {});
  assert.equal(cached.data.cached, true);
  assert.equal(getAiCalls(), callsBeforeCache, 'unchanged JD/CV should use the saved assessment cache');
  assert.equal(getDb().recruitIqMatches.length, 2);
});

test('CVs can be saved before a job is created and matched after the JD is added', async t => {
  const { request, getDb } = await startWorkflowServer(t);
  const fixture = cvFixtures[0];
  const uploaded = await request('/api/recruit-iq/uploads', {
    files: [{ name: fixture.file, data: Buffer.from(fixture.text).toString('base64') }]
  });
  assert.equal(uploaded.response.status, 202);
  assert.equal(uploaded.data[0].jobId, '');

  const deadline = Date.now() + 10000;
  let candidate;
  while (Date.now() < deadline) {
    const snapshot = await request('/api/recruit-iq?view=matches');
    candidate = snapshot.data.candidates.find(item => item.hasCv);
    if (candidate) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(candidate?.name, fixture.name);

  const jd = await request('/api/recruit-iq/jobs', {
    title: 'Banking Fraud Analyst',
    description: 'Banking fraud analyst requiring Python, SQL, practical fraud analytics, banking domain experience and a bachelor degree.',
    requirements: { skills: ['Python', 'SQL'], industries: ['Banking'], responsibilities: ['fraud analytics'], mandatory: ['Bachelor degree'] }
  });
  assert.equal(jd.response.status, 200);
  const result = await request(`/api/recruit-iq/jobs/${jd.data.id}/match/${candidate.id}`, {});
  assert.equal(result.response.status, 200);
  assert.ok(result.data.match.total >= 0 && result.data.match.total <= 100);
  assert.equal(getDb().recruitIqMatches[0].jobId, jd.data.id);
});

test('CV header name replaces a generic upload filename after matching', async t => {
  const { request } = await startWorkflowServer(t);
  const fixture = cvFixtures[0];
  const uploaded = await request('/api/recruit-iq/uploads', {
    files: [{ name: 'resume-final-2026.txt', data: Buffer.from(fixture.text).toString('base64') }]
  });
  assert.equal(uploaded.response.status, 202);

  const deadline = Date.now() + 10000;
  let candidate;
  while (Date.now() < deadline) {
    const snapshot = await request('/api/recruit-iq?view=matches');
    candidate = snapshot.data.candidates.find(item => item.hasCv);
    if (candidate) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(candidate?.name, 'Not Mentioned', 'generic filename labels should not be presented as a candidate name');

  const jd = await request('/api/recruit-iq/jobs', {
    title: 'Banking Fraud Analyst',
    description: 'Banking fraud analyst requiring Python, SQL, practical fraud analytics, banking domain experience and a bachelor degree.',
    requirements: {}
  });
  const result = await request(`/api/recruit-iq/jobs/${jd.data.id}/match/${candidate.id}`, {});
  assert.equal(result.response.status, 200);
  assert.equal(result.data.candidate.name, fixture.name, 'the source-supported name in the CV should replace the filename fallback');
});

test('candidate names are cleaned from descriptive CV filenames', async t => {
  const { request } = await startWorkflowServer(t);
  const fixture = cvFixtures[0];
  const uploaded = await request('/api/recruit-iq/uploads', {
    files: [{ name: 'resume-asha-sharma-cv-2026.txt', data: Buffer.from(fixture.text).toString('base64') }]
  });
  assert.equal(uploaded.response.status, 202);

  const deadline = Date.now() + 10000;
  let candidate;
  while (Date.now() < deadline) {
    const snapshot = await request('/api/recruit-iq?view=matches');
    candidate = snapshot.data.candidates.find(item => item.hasCv);
    if (candidate) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(candidate?.name, 'Asha Sharma');
});

test('a failed Gemini assessment creates no saved match or fake score', async t => {
  const { request, getDb } = await startWorkflowServer(t, { failOnName: 'Failure Candidate' });
  const jd = await request('/api/recruit-iq/jobs', {
    title: 'Operations Analyst',
    description: 'Operations analyst with reporting experience, data analysis, and a bachelor degree required.',
    requirements: {}
  });
  const cv = 'Failure Candidate. Location Delhi. 5 years total experience. Reporting and data analysis. Bachelor degree completed.';
  const uploaded = await request('/api/recruit-iq/uploads', { jobId: jd.data.id, files: [{ name: 'failure-candidate.txt', data: Buffer.from(cv).toString('base64') }] });
  assert.equal(uploaded.response.status, 202);
  const deadline = Date.now() + 10000;
  let candidate;
  while (Date.now() < deadline) {
    const snapshot = await request('/api/recruit-iq?view=matches');
    candidate = snapshot.data.candidates.find(item => item.hasCv);
    if (candidate) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(candidate, 'CV should be saved before matching');
  const result = await request(`/api/recruit-iq/jobs/${jd.data.id}/match/${candidate.id}`, {});
  assert.equal(result.response.status, 502);
  assert.equal(getDb().recruitIqMatches.length, 0);
});
