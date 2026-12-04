'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecruitmentMis, buildRecruitmentMisReport, buildRecruitmentTracker, calendarWeeks, dateKey } = require('../lib/talent-mis');

const today = new Date('2026-03-15T12:00:00Z');
const misStatusBuckets = ['pending', 'rejected', 'selected', 'offered', 'joined', 'other'];
const assertMisReconciles = report => {
  for (const metric of ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected', 'other']) {
    assert.equal(report.rows.reduce((total, row) => total + row[metric], 0), report.summary[metric]);
  }
  assert.equal(misStatusBuckets.reduce((total, metric) => total + report.summary[metric], 0), report.summary.cvShared);
  assert.ok(report.summary.interviewsConducted <= report.summary.cvShared);
  assert.ok(report.summary.shortlisted <= report.summary.cvShared);
  for (const row of report.rows) {
    assert.ok(row.interviewsConducted <= row.cvShared);
    assert.ok(row.shortlisted <= row.cvShared);
    assert.equal(misStatusBuckets.reduce((total, metric) => total + row[metric], 0), row.cvShared);
  }
};

test('counts distinct company applications once and keeps them separate for one candidate', () => {
  const report = buildRecruitmentMis({
    now: today,
    recruiters: [{ name: 'Asha' }, { name: 'Bala' }],
    candidates: [{
      id: 'candidate-1',
      name: 'Jordan Lee',
      email: 'jordan@example.test',
      recruiter: 'Asha',
      interviews: [
        { id: 'acme-interview', company: 'Acme', role: 'Engineer', recruiter: 'Asha', date: '2026-03-10', completionStatus: 'Completed' },
        { id: 'beta-interview', company: 'Beta', role: 'Engineer', recruiter: 'Bala', date: '2026-03-11', completionStatus: 'Completed' }
      ]
    }],
    cvShares: [
      { id: 'acme-share-1', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-09' },
      { id: 'acme-share-2', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-12' },
      { id: 'beta-share', company: 'Beta', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Bala', sharedAt: '2026-03-10' }
    ]
  });

  assert.equal(report.summary.cvShared, 2, 'repeat shares of one application count once for the period');
  assert.equal(report.summary.interviewsConducted, 2);
  assert.deepEqual(report.rows.map(row => [row.recruiter, row.cvShared, row.interviewsConducted]), [
    ['Asha', 1, 1],
    ['Bala', 1, 1]
  ]);
  const acme = buildRecruitmentMis({
    now: today,
    candidates: [{
      id: 'candidate-1', name: 'Jordan Lee', email: 'jordan@example.test',
      interviews: [
        { id: 'acme-interview', company: 'Acme', role: 'Engineer', recruiter: 'Asha', date: '2026-03-10', completionStatus: 'Completed' },
        { id: 'beta-interview', company: 'Beta', role: 'Engineer', recruiter: 'Bala', date: '2026-03-11', completionStatus: 'Completed' }
      ]
    }],
    cvShares: [
      { company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-09' },
      { company: 'Beta', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Bala', sharedAt: '2026-03-10' }
    ],
    filters: { company: 'Acme', date: '2026-03-10', recruiter: 'Asha' }
  });
  assert.equal(acme.summary.cvShared, 0, 'CV share date filters use the actual shared date');
  assert.equal(acme.summary.interviewsConducted, 1);
});

test('counts only completed past interview rounds and includes explicit legacy completion', () => {
  const candidates = [
    {
      id: 'rounds', name: 'Jordan Lee', company: 'Acme', role: 'Engineer', recruiter: 'Asha',
      interviews: [
        { id: 'completed-1', date: '2026-03-10', company: 'Acme', role: 'Engineer', recruiter: 'Asha', completionStatus: 'Completed' },
        { id: 'scheduled', date: '2026-03-10', company: 'Acme', role: 'Engineer', recruiter: 'Asha', completionStatus: 'Scheduled' },
        { id: 'unmarked', date: '2026-03-11', company: 'Acme', role: 'Engineer', recruiter: 'Asha' },
        { id: 'future', date: '2026-03-20', company: 'Acme', role: 'Engineer', recruiter: 'Asha', completionStatus: 'Completed' },
        { id: 'rescheduled', date: '2026-03-20', completedAt: '2026-03-13', company: 'Acme', role: 'Engineer', recruiter: 'Asha', completionStatus: 'Completed' },
        { id: 'completed-undated', date: '2026-03-12', completedAt: '', company: 'Acme', role: 'Engineer', recruiter: 'Asha', completionStatus: 'Completed' }
      ]
    },
    {
      id: 'legacy', name: 'Taylor Kim', company: 'Acme', role: 'Designer', recruiter: 'Asha',
      interviewDate: '2026-03-12', interviewCompletionStatus: 'Completed'
    }
  ];
  const report = buildRecruitmentMis({ now: today, candidates });

  assert.equal(report.summary.interviewsConducted, 3);
  assert.ok(report.dataQuality.pastInterviewsWithoutCompletion >= 1);
  assert.equal(report.dataQuality.completedInterviewsWithoutDate, 1);
  const actualCompletionDay = buildRecruitmentMis({ now: today, candidates, filters: { date: '2026-03-13' } });
  assert.equal(actualCompletionDay.summary.interviewsConducted, 1, 'completed interviews are attributed to the actual completion date');
});

test('uses dated application milestones, retains pending status, and deduplicates metrics', () => {
  const report = buildRecruitmentMis({
    now: today,
    recruiters: [{ name: 'Asha' }],
    cvShares: [
      {
        id: 'share-1', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
        recruiter: 'Asha', sharedAt: '2026-03-01', cvStage: 'Shortlisted for TI',
        cvStageHistory: [
          { stage: 'Shortlisted for TI', at: '2026-03-04T10:00:00Z', recruiter: 'Asha' },
          { stage: 'Shortlisted for TI', at: '2026-03-05T10:00:00Z', recruiter: 'Asha' }
        ],
        selectedAt: '2026-03-06', offeredAt: '2026-03-07', joinedAt: '2026-03-08',
        rejectedAt: '2026-03-09'
      },
      {
        id: 'share-2', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
        recruiter: 'Asha', sharedAt: '2026-03-02', cvStage: 'Shortlisted for TI',
        shortlistedAt: '2026-03-04', selectedAt: '2026-03-06'
      },
      { company: 'Beta', role: 'Designer', candidateName: 'Taylor Kim', recruiter: 'Asha', sharedAt: '2026-03-03', cvStage: 'Awaiting feedback' }
    ]
  });

  assert.deepEqual(
    ['cvShared', 'shortlisted', 'selected', 'offered', 'joined', 'rejected', 'pending'].map(metric => report.summary[metric]),
    [2, 0, 0, 0, 0, 1, 1]
  );
  assert.equal(report.summary.selected, 0);
  assert.equal(report.summary.offered, 0);
});

test('does not infer outcomes without dates and does not count withdrawn or dropped as rejected', () => {
  const report = buildRecruitmentMis({
    now: today,
    candidates: [{
      id: 'legacy', name: 'Jordan Lee', company: 'Acme', role: 'Engineer', recruiter: 'Asha',
      stage: 'Withdrawn', statusHistory: [{ stage: 'Withdrawn', at: '2026-03-01', recruiter: 'Asha', company: 'Acme' }]
    }],
    cvShares: [{
      company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', recruiter: 'Asha',
      sharedAt: '2026-03-01', cvStage: 'Dropped'
    }]
  });

  assert.equal(report.summary.rejected, 0);
  assert.equal(report.summary.joined, 0);
  assert.equal(report.summary.selected, 0);
});

test('weekly and monthly date windows reconcile on dated activity and exclude Sundays', () => {
  const candidates = [{
    id: 'tracker-candidate',
    name: 'Jordan Lee',
    email: 'jordan@example.test',
    recruiter: 'Asha',
    interviews: [
      { id: 'round-monday', company: 'Acme', role: 'Engineer', recruiter: 'Asha', date: '2026-03-09', completionStatus: 'Completed' },
      { id: 'round-saturday', company: 'Acme', role: 'Engineer', recruiter: 'Asha', date: '2026-03-14', completionStatus: 'Completed' },
      { id: 'round-future', company: 'Acme', role: 'Engineer', recruiter: 'Asha', date: '2026-03-16', completionStatus: 'Completed' }
    ],
    statusHistory: [
      { stage: 'Shortlisted', at: '2026-03-10', recruiter: 'Asha', company: 'Acme', role: 'Engineer' },
      { stage: 'Selected', at: '2026-03-14', recruiter: 'Asha', company: 'Acme', role: 'Engineer' },
      { stage: 'Rejected', at: '2026-03-15', recruiter: 'Asha', company: 'Acme', role: 'Engineer' }
    ]
  }];
  const cvShares = [
    { id: 'share-1', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-09' },
    { id: 'share-repeat', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-12' },
    { id: 'share-sunday', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-15' },
    { id: 'share-saturday', company: 'Beta', role: 'Designer', candidateName: 'Taylor Kim', recruiter: 'Asha', sharedAt: '2026-03-14' }
  ];
  const filters = { startDate: '2026-03-09', endDate: '2026-03-15', excludeSunday: true };
  const weekly = buildRecruitmentMis({ now: today, candidates, cvShares, filters });
  const monthlyRange = buildRecruitmentMis({ now: today, candidates, cvShares, filters });

  assert.deepEqual(
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected'].map(metric => weekly.summary[metric]),
    [2, 2, 0, 1, 0, 0, 0]
  );
  assert.deepEqual(
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected'].map(metric => weekly.summary[metric]),
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected'].map(metric => monthlyRange.summary[metric])
  );
  const activityTotals = ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected']
    .map(metric => weekly.activities.filter(event => event.metric === metric).length);
  assert.deepEqual(activityTotals, [2, 2, 0, 1, 0, 0, 0]);
});

test('candidate outcomes count even without a linked CV-share record', () => {
  const candidate = {
    id: 'funnel-candidate',
    name: 'Jordan Lee',
    email: 'jordan@example.test',
    company: 'Acme',
    role: 'Engineer',
    recruiter: 'Asha',
    statusHistory: [{ stage: 'Shortlisted', at: '2026-03-10', recruiter: 'Asha', company: 'Acme', role: 'Engineer' }]
  };
  const range = { startDate: '2026-03-09', endDate: '2026-03-14', excludeSunday: true };
  const noShare = buildRecruitmentMis({ now: today, candidates: [candidate], filters: range });
  assert.equal(noShare.summary.shortlisted, 1);
  assert.equal(noShare.dataQuality.milestonesWithoutCvShare, 1);

  const nameOnly = buildRecruitmentMis({
    now: today,
    candidates: [{
      id: 'name-only-candidate', name: 'Taylor Kim', recruiter: 'Asha',
      statusHistory: [{ stage: 'Shortlisted', at: '2026-03-10', recruiter: 'Asha' }]
    }],
    filters: range
  });
  assert.equal(nameOnly.summary.shortlisted, 1, 'candidate-only rows are not dropped when company/profile/contact fields are empty');

  const undatedCurrentStage = buildRecruitmentMis({
    now: today,
    candidates: [{
      id: 'legacy-shortlisted', name: 'Morgan Lee', stage: 'Shortlisted', month: 'March 2026',
      createdAt: '2026-02-20T10:00:00Z', recruiter: 'Asha'
    }],
    filters: { startDate: '2026-03-01', endDate: '2026-03-31' }
  });
  assert.equal(undatedCurrentStage.summary.shortlisted, 1, 'current shortlist records use the same month fallback as the Shortlisted section');

  const earlierShare = buildRecruitmentMis({
    now: today,
    candidates: [candidate],
    cvShares: [{
      id: 'earlier-share', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
      email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-02'
    }],
    filters: { ...range, date: '2026-03-10' }
  });
  assert.equal(earlierShare.summary.cvShared, 0);
  assert.equal(earlierShare.summary.shortlisted, 1);

  const laterShare = buildRecruitmentMis({
    now: today,
    candidates: [candidate],
    cvShares: [{
      id: 'later-share', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
      email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-11'
    }],
    filters: range
  });
  assert.equal(laterShare.summary.shortlisted, 1);
  assert.equal(laterShare.dataQuality.milestonesWithoutCvShare, 1);
});

test('recruiter filtering attributes an application outcome to its latest event', () => {
  const records = {
    now: today,
    candidates: [{
      id: 'attributed-candidate', name: 'Jordan Lee', email: 'jordan@example.test',
      company: 'Acme', role: 'Engineer', recruiter: 'Asha',
      statusHistory: [
        { stage: 'Shortlisted', at: '2026-03-10', recruiter: 'Asha', company: 'Acme', role: 'Engineer' },
        { stage: 'Shortlisted', at: '2026-03-12', recruiter: 'Bala', company: 'Acme', role: 'Engineer' }
      ]
    }],
    cvShares: [
      { company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-09' },
      { company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Bala', sharedAt: '2026-03-12' }
    ],
    filters: { startDate: '2026-03-09', endDate: '2026-03-14' }
  };
  const overall = buildRecruitmentMis(records);
  const filtered = buildRecruitmentMis({ ...records, filters: { ...records.filters, recruiter: 'Bala' } });

  assert.equal(overall.summary.cvShared, 1);
  assert.equal(overall.summary.shortlisted, 1);
  assert.equal(filtered.summary.cvShared, 0);
  assert.equal(filtered.summary.shortlisted, 1);
});

test('calendar breakdown uses real Monday-to-Saturday weeks, including fifth and sixth weeks', () => {
  assert.deepEqual(calendarWeeks('2025-02-01', '2025-02-28').map(week => [week.index, week.startDate, week.endDate]), [
    [1, '2025-02-01', '2025-02-01'],
    [2, '2025-02-03', '2025-02-08'],
    [3, '2025-02-10', '2025-02-15'],
    [4, '2025-02-17', '2025-02-22'],
    [5, '2025-02-24', '2025-02-28']
  ]);
  assert.equal(calendarWeeks('2022-01-01', '2022-01-31').length, 6);
  assert.deepEqual(calendarWeeks('2026-03-08', '2026-03-14').map(week => [week.startDate, week.endDate]), [
    ['2026-03-09', '2026-03-14']
  ]);
});

test('CV targets follow the weekday and Saturday schedule for weekly and monthly ranges', () => {
  const monthly = buildRecruitmentMis({
    now: today,
    recruiters: [{ name: 'Asha' }, { name: 'Bala' }],
    filters: { startDate: '2026-10-01', endDate: '2026-10-31' }
  });
  assert.deepEqual(
    ['2026-10-03', '2026-10-10', '2026-10-17', '2026-10-24', '2026-10-31', '2026-10-04']
      .map(date => monthly.cvTargetsByDate[date]),
    [2, 0, 2, 0, 2, 0]
  );
  assert.equal(monthly.rows.find(row => row.recruiter === 'Asha').cvTarget, 94);
  assert.equal(monthly.summary.cvTarget, 188);

  const weekly = buildRecruitmentMis({
    now: today,
    recruiters: [{ name: 'Asha' }],
    filters: { startDate: '2026-10-26', endDate: '2026-10-31', excludeSunday: true }
  });
  assert.equal(weekly.rows[0].cvTarget, 22);
  assert.equal(weekly.summary.cvTarget, 22);

  const singleDay = buildRecruitmentMis({
    now: today,
    recruiters: [{ name: 'Asha' }],
    filters: { startDate: '2026-10-26', endDate: '2026-10-31', date: '2026-10-28', excludeSunday: true }
  });
  assert.deepEqual(singleDay.cvTargetsByDate, { '2026-10-28': 4 });
  assert.equal(singleDay.summary.cvTarget, 4);
});

test('excludes import artifacts from recruiter rows without losing attributed activity', () => {
  const report = buildRecruitmentMis({
    now: today,
    recruiters: [
      { name: 'Asha' },
      { name: '22-11-2024' },
      { name: 'A +91 8368707461 annuseepal@example.test' },
      { name: 'Awaiting confirmation' }
    ],
    cvShares: [{
      company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
      recruiter: '22-11-2024', sharedAt: '2026-03-10'
    }]
  });

  assert.deepEqual(report.rows.map(row => row.recruiter), ['Asha', 'Unassigned']);
  assert.equal(report.summary.cvShared, 1);
  assert.equal(report.rows.find(row => row.recruiter === 'Unassigned').cvShared, 1);
});

test('MIS can omit directory recruiters with no activity in the selected report period', () => {
  const records = {
    now: today,
    recruiters: [{ name: 'Priyasi' }, { name: 'Rashi' }],
    cvShares: [{
      company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee',
      recruiter: 'Rashi', sharedAt: '2026-03-10'
    }],
    filters: { date: '2026-03-15' }
  };
  const report = buildRecruitmentMis({ ...records, includeInactiveRecruiters: false });

  assert.deepEqual(report.rows, []);
  assert.equal(report.summary.cvShared, 0);
});

test('tracker counts CV shortlist events and linked completed applications once', () => {
  const report = buildRecruitmentTracker({
    now: today,
    recruiters: [{ id: 'r-asha', name: 'Asha' }, { id: 'r-bala', name: 'Bala' }],
    filters: { startDate: '2026-03-02', endDate: '2026-03-08', recruiter: 'Asha' },
    candidates: [{
      id: 'tracker-card-candidate', name: 'Jordan Lee', email: 'jordan@example.test',
      company: 'Acme', role: 'Engineer', recruiter: 'Bala',
      interviews: [
        { id: 'completed-one', company: 'Acme', role: 'Engineer', completionStatus: 'Completed', completedAt: '2026-03-05', recruiter: 'Bala' },
        { id: 'completed-two', company: 'Acme', role: 'Engineer', completionStatus: 'Completed', completedAt: '2026-03-06', recruiter: 'Bala' },
        { id: 'scheduled', company: 'Acme', role: 'Engineer', completionStatus: 'Scheduled', date: '2026-03-06', recruiter: 'Bala' }
      ]
    }],
    cvShares: [
      { id: 'share-one', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-01', cvStageHistory: [{ stage: 'Shortlisted for TI', at: '2026-03-04' }] },
      { id: 'share-two', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: 'Asha', sharedAt: '2026-03-02', cvStageHistory: [{ stage: 'Shortlisted for TI', at: '2026-03-04' }] }
    ]
  });

  assert.equal(report.summary.cvShortlisted, 1);
  assert.equal(report.summary.interviewApplications, 1);
  assert.equal(report.summary.interviewsConducted, 0, 'interview rounds keep their existing interviewer attribution');
  assert.equal(report.rows.find(row => row.recruiter === 'Asha').cvShortlisted, 1);
  assert.equal(report.rows.find(row => row.recruiter === 'Asha').interviewApplications, 1);
  assert.equal(report.activities.filter(activity => activity.metric === 'cvShortlisted').length, 1);
  assert.equal(report.activities.filter(activity => activity.metric === 'interviewApplications').length, 1);
  assert.equal(report.activities.find(activity => activity.metric === 'cvShortlisted').candidate, 'Jordan Lee');
  assert.equal(report.activities.find(activity => activity.metric === 'cvShortlisted').sourceId, 'share-one');
  assert.equal(report.activities.find(activity => activity.metric === 'interviewApplications').candidate, 'Jordan Lee');
  assert.equal(report.activities.find(activity => activity.metric === 'interviewApplications').sourceId, 'tracker-card-candidate');
});

test('MIS metrics use only deduplicated CV-share applications and the sharing recruiter', () => {
  const report = buildRecruitmentMisReport({
    now: today,
    recruiters: [{ id: 'r1', name: 'Asha Patel' }, { id: 'r2', name: 'Bala' }],
    candidates: [
      {
        id: 'multi-company', name: 'Jordan Lee', email: 'jordan@example.test',
        interviews: [
          { id: 'acme-completed', company: 'Acme', role: 'Engineer', completionStatus: 'Completed', completedAt: '', recruiter: 'Bala' },
          { id: 'acme-completed-round-two', company: 'Acme', role: 'Engineer', completionStatus: 'Completed', completedAt: '2026-04-04', recruiter: 'Bala' },
          { id: 'beta-completed', company: 'Beta', role: 'Designer', completionStatus: 'Completed', completedAt: '2026-04-03T02:00:00Z', recruiter: 'Bala' }
        ],
        statusHistory: [
          { stage: 'Shortlisted', at: '2026-04-10T10:00:00Z', company: 'Acme', role: 'Engineer', recruiter: 'Bala' },
          { stage: 'Rejected', at: '2026-04-11T10:00:00Z', company: 'Acme', role: 'Engineer', recruiter: 'Bala' },
          { stage: 'Offer', at: '2026-04-02T10:00:00Z', company: 'Beta', role: 'Designer', recruiter: 'Bala' }
        ]
      },
      {
        id: 'unlinked', name: 'Taylor Kim', company: 'Acme', role: 'Engineer',
        recruiter: 'Asha Patel', stage: 'Shortlisted',
        statusHistory: [{ stage: 'Shortlisted', at: '2026-04-12', company: 'Acme', role: 'Engineer', recruiter: 'Asha Patel' }]
      }
    ],
    cvShares: [
      { id: 'acme-first', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiter: '  asha   patel ', sharedAt: '2026-03-09' },
      { id: 'acme-duplicate', company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiterId: 'r2', recruiter: 'stale name', sharedAt: '2026-03-11' },
      { id: 'beta-share', company: 'Beta', role: 'Designer', candidateName: 'Jordan Lee', email: 'jordan@example.test', recruiterId: 'r2', sharedAt: '2026-04-02' }
    ]
  });

  assert.deepEqual(
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected', 'other']
      .map(metric => report.summary[metric]),
    [2, 2, 1, 0, 1, 0, 0, 1, 0]
  );
  assert.deepEqual(report.rows.map(row => [row.recruiter, row.cvShared, row.interviewsConducted, row.shortlisted, row.offered, row.rejected]), [
    ['Asha Patel', 1, 1, 1, 0, 1],
    ['Bala', 1, 1, 0, 1, 0]
  ]);
  assert.ok(report.dataIssues.some(issue => issue.candidate === 'Taylor Kim' && issue.reason.includes('no matching CV share')));
  assert.ok(report.dataIssues.some(issue => issue.candidate === 'Jordan Lee' && issue.reason.includes('no valid actual completion date')));
  assert.equal(report.summary.interviewsConducted <= report.summary.cvShared, true);
  assert.equal(report.summary.shortlisted <= report.summary.cvShared, true);
  assert.equal(
    report.summary.pending + report.summary.rejected + report.summary.selected
      + report.summary.offered + report.summary.joined + report.summary.other,
    report.summary.cvShared
  );
  for (const metric of ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected', 'other']) {
    assert.equal(report.rows.reduce((total, row) => total + row[metric], 0), report.summary[metric]);
  }
  for (const row of report.rows) {
    assert.ok(row.interviewsConducted <= row.cvShared);
    assert.ok(row.shortlisted <= row.cvShared);
    assert.equal(row.pending + row.rejected + row.selected + row.offered + row.joined + row.other, row.cvShared);
  }
});

test('MIS links interviews by name and application without unrelated email collisions', () => {
  const interview = {
    id: 'round-1', company: 'Acme', role: 'Engineer',
    completionStatus: 'Completed', completedAt: '2026-04-04'
  };
  const linked = buildRecruitmentMisReport({
    candidates: [
      { id: 'jordan', name: 'Jordan Lee', company: 'Acme', role: 'Engineer', interviews: [interview] },
      { id: 'casey', name: 'Casey Park', email: 'casey@example.test', company: 'Acme', role: 'Engineer' }
    ],
    cvShares: [
      { id: 'jordan-share', candidateName: 'Jordan Lee', email: 'jordan@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Asha', sharedAt: '2026-04-03' },
      { id: 'casey-share', candidateName: 'Casey Park', email: 'casey@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Asha', sharedAt: '2026-04-03' }
    ]
  });
  assert.equal(linked.summary.cvShared, 2);
  assert.equal(linked.summary.interviewsConducted, 1);

  const ambiguous = buildRecruitmentMisReport({
    candidates: [{ id: 'ambiguous', name: 'Jordan Lee', company: 'Acme', role: 'Engineer', interviews: [interview] }],
    cvShares: [
      { id: 'jordan-one', candidateName: 'Jordan Lee', email: 'one@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Asha', sharedAt: '2026-04-03' },
      { id: 'jordan-two', candidateName: 'Jordan Lee', email: 'two@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Asha', sharedAt: '2026-04-03' }
    ]
  });
  assert.equal(ambiguous.summary.cvShared, 2);
  assert.equal(ambiguous.summary.interviewsConducted, 0);
});

test('MIS applies date, month, year, recruiter, and company as intersecting CV-share filters', () => {
  const input = {
    recruiters: [{ id: 'r1', name: 'Asha Patel' }, { id: 'r2', name: 'Bala' }],
    candidates: [{
      id: 'filtered-outcome', name: 'Jordan Lee', email: 'jordan@example.test',
      company: 'Acme', role: 'Engineer',
      statusHistory: [{ stage: 'Rejected', at: '2026-04-15', company: 'Acme', role: 'Engineer', recruiter: 'Bala' }]
    }],
    cvShares: [
      { id: 'first', candidateName: 'Jordan Lee', email: 'jordan@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Asha Patel', sharedAt: '2026-03-09' },
      { id: 'repeat', candidateName: 'Jordan Lee', email: 'jordan@example.test', company: 'Acme', role: 'Engineer', recruiter: 'Bala', sharedAt: '2026-03-11' },
      { id: 'other-company', candidateName: 'Jordan Lee', email: 'jordan@example.test', company: 'Beta', role: 'Designer', recruiter: 'Bala', sharedAt: '2026-04-02' }
    ]
  };
  const report = filters => buildRecruitmentMisReport({ ...input, filters });
  const filterCombinations = [
    { date: '2026-03-11' },
    { month: '04', year: '2026', company: 'Beta', recruiter: 'Bala' },
    { date: '2026-03-11', month: '04', year: '2026' },
    { date: '2026-03-11', recruiter: 'Bala' },
    { date: '2026-03-11', company: 'Beta' }
  ];
  for (const filters of filterCombinations) assertMisReconciles(report(filters));

  assert.equal(report(filterCombinations[0]).summary.cvShared, 1);
  assert.equal(report(filterCombinations[0]).summary.rejected, 1, 'outcomes follow the selected CV-share application even when the outcome date is outside the selected period');
  assert.equal(report(filterCombinations[1]).summary.cvShared, 1);
  assert.equal(report(filterCombinations[2]).summary.cvShared, 0);
  assert.equal(report(filterCombinations[3]).summary.cvShared, 0, 'duplicate applications remain attributed to the first CV-share recruiter');
  assert.equal(report(filterCombinations[4]).summary.cvShared, 0);
});

test('MIS data issues respect date, recruiter, and company filters', () => {
  const input = {
    candidates: [{
      id: 'unlinked-status', name: 'Jordan Lee', company: 'Acme', role: 'Engineer',
      recruiter: 'Asha Patel',
      statusHistory: [{ stage: 'Rejected', at: '2026-03-10', company: 'Acme', role: 'Engineer' }]
    }]
  };
  const report = filters => buildRecruitmentMisReport({ ...input, filters });

  const filterCombinations = [
    { date: '2026-03-10', recruiter: 'Asha Patel', company: 'Acme' },
    { date: '2026-03-11', recruiter: 'Asha Patel', company: 'Acme' },
    { date: '2026-03-10', recruiter: 'Bala', company: 'Acme' },
    { date: '2026-03-10', recruiter: 'Asha Patel', company: 'Beta' }
  ];
  for (const filters of filterCombinations) {
    const filtered = report(filters);
    assertMisReconciles(filtered);
  }
  assert.equal(report(filterCombinations[0]).dataIssues.length, 1);
  assert.equal(report(filterCombinations[1]).dataIssues.length, 0);
  assert.equal(report(filterCombinations[2]).dataIssues.length, 0);
  assert.equal(report(filterCombinations[3]).dataIssues.length, 0);
});

test('MIS date parsing handles dd-mm-yyyy and Asia/Kolkata timestamps', () => {
  assert.equal(dateKey('10-03-2026'), '2026-03-10');
  assert.equal(dateKey('2026-12-03T20:17:00Z'), '2026-12-04');
  const report = buildRecruitmentMisReport({
    cvShares: [{ company: 'Acme', role: 'Engineer', candidateName: 'Jordan Lee', recruiter: 'Asha', sharedAt: '10-03-2026' }],
    filters: { date: '10-03-2026' }
  });
  assert.equal(report.summary.cvShared, 1);
});

test('MIS normalizes stored status variants and puts Screening and Shortlisted in Other', () => {
  const report = buildRecruitmentMisReport({
    cvShares: ['Awaiting Feedback', 'Not Shortlisted', 'Screening', 'Shortlisted'].map((cvStage, index) => ({
      id: `stage-${index}`, candidateName: `Candidate ${index}`, company: 'Acme', role: 'Engineer',
      recruiter: 'Asha', sharedAt: '2026-03-10', cvStage
    }))
  });

  assert.deepEqual(
    ['cvShared', 'shortlisted', 'pending', 'rejected', 'other']
      .map(metric => report.summary[metric]),
    [4, 1, 1, 1, 2]
  );
});

test('MIS uses the current status without treating updatedAt as a status-event date', () => {
  const report = buildRecruitmentMisReport({
    cvShares: [{
      id: 'current-stage', candidateName: 'Jordan Lee', company: 'Acme', role: 'Engineer',
      recruiter: 'Asha', sharedAt: '2026-03-10', updatedAt: '2026-04-04',
      cvStage: 'Rejected', cvStageHistory: [{ stage: 'Shortlisted', at: '2026-03-12' }]
    }]
  });

  assert.equal(report.summary.shortlisted, 1);
  assert.equal(report.summary.rejected, 1);
  assert.equal(report.dataIssues.some(issue => issue.reason.includes('Current status "Rejected" has no reliable event date.')), true);
});
