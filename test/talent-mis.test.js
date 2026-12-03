'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecruitmentMis, calendarWeeks } = require('../lib/talent-mis');

const today = new Date('2026-03-15T12:00:00Z');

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
    [2, 1, 1, 1, 1, 1, 1]
  );
  assert.equal(report.summary.selected, 1);
  assert.equal(report.summary.offered, 1);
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
    [2, 2, 1, 1, 0, 0, 0]
  );
  assert.deepEqual(
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected'].map(metric => weekly.summary[metric]),
    ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected'].map(metric => monthlyRange.summary[metric])
  );
  const activityTotals = ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'rejected']
    .map(metric => weekly.activities.filter(event => event.metric === metric).length);
  assert.deepEqual(activityTotals, [2, 2, 1, 1, 0, 0, 0]);
});

test('recruiter filtering preserves the first activity attribution when an application has duplicates', () => {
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
  assert.equal(filtered.summary.shortlisted, 0);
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
