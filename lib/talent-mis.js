'use strict';

const PENDING_STAGES = new Set(['Shared with client', 'Awaiting feedback', 'Interview scheduled', 'Interview completed', 'On hold']);
const STATUS_METRICS = {
  shortlisted: new Set(['Shortlisted', 'Shortlisted for TI']),
  selected: new Set(['Selected']),
  offered: new Set(['Offer', 'Offered', 'Offer released']),
  rejected: new Set(['Rejected', 'Not shortlisted'])
};
const STAGE_DATE_FIELDS = {
  Shortlisted: ['shortlistedAt', 'shortlistedDate'],
  'Shortlisted for TI': ['shortlistedAt', 'shortlistedDate'],
  Selected: ['selectedAt', 'selectedDate'],
  Offer: ['offeredAt', 'offeredDate'],
  Offered: ['offeredAt', 'offeredDate'],
  'Offer released': ['offeredAt', 'offeredDate'],
  Rejected: ['rejectedAt', 'rejectedDate'],
  'Not shortlisted': ['rejectedAt', 'rejectedDate']
};
const NON_RECRUITER_NAMES = new Set(['confirmed', 'awaiting confirmation', 'to be aligned', 'selected', 'rejected', 'shortlisted', 'interview', 'screening', 'offer', 'joining', 'joined', 'on hold', 'not selected']);
function normalized(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function isRecruiterName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return name.length >= 2 && /[a-z]/i.test(name) && !/[\d@]/.test(name)
    && !/\b(?:gmail|yahoo|outlook|hotmail)\b/i.test(name)
    && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(name)
    && !NON_RECRUITER_NAMES.has(name.toLocaleLowerCase());
}

function recruiterLabel(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return isRecruiterName(name) ? name : 'Unassigned';
}

function dateKey(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return '';
  const date = new Date(`${match[1]}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === match[1] ? match[1] : '';
}

function monthStartDate(value) {
  const raw = String(value || '').trim();
  let match = raw.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (match && Number(match[2]) >= 1 && Number(match[2]) <= 12) return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-01`;
  match = raw.match(/^([a-z]{3,9})[\s,./-]+(\d{4})$/i) || raw.match(/^(\d{4})[\s,./-]+([a-z]{3,9})$/i);
  if (!match) return '';
  const monthNames = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const name = /^\d{4}$/.test(match[1]) ? match[2] : match[1];
  const year = /^\d{4}$/.test(match[1]) ? match[1] : match[2];
  const month = monthNames[name.slice(0, 3).toLowerCase()];
  return month ? `${year}-${String(month).padStart(2, '0')}-01` : '';
}

function filtersFrom(input = {}) {
  const filters = {
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) ? String(input.date) : '',
    month: /^(0[1-9]|1[0-2])$/.test(String(input.month || '')) ? String(input.month) : '',
    year: /^\d{4}$/.test(String(input.year || '')) ? String(input.year) : '',
    startDate: dateKey(input.startDate),
    endDate: dateKey(input.endDate),
    excludeSunday: input.excludeSunday === true || input.excludeSunday === 'true',
    company: String(input.company || '').trim().slice(0, 200),
    recruiter: String(input.recruiter || '').trim().slice(0, 200)
  };
  if (filters.date) {
    filters.month = filters.date.slice(5, 7);
    filters.year = filters.date.slice(0, 4);
  }
  return filters;
}

function dateMatches(value, filters) {
  const date = dateKey(value);
  if (!date) return false;
  return (!filters.date || date === filters.date)
    && (!filters.month || date.slice(5, 7) === filters.month)
    && (!filters.year || date.slice(0, 4) === filters.year)
    && (!filters.startDate || date >= filters.startDate)
    && (!filters.endDate || date <= filters.endDate)
    && (!filters.excludeSunday || new Date(`${date}T00:00:00Z`).getUTCDay() !== 0);
}

function hasDateFilter(filters) {
  return Boolean(filters.date || filters.month || filters.year || filters.startDate || filters.endDate);
}

function calendarWeeks(startValue, endValue) {
  const startDate = dateKey(startValue), endDate = dateKey(endValue);
  if (!startDate || !endDate || startDate > endDate) return [];
  const first = new Date(`${startDate}T00:00:00Z`), last = new Date(`${endDate}T00:00:00Z`);
  const cursor = new Date(first);
  cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
  const firstSaturday = new Date(cursor);
  firstSaturday.setUTCDate(firstSaturday.getUTCDate() + 5);
  if (firstSaturday < first) cursor.setUTCDate(cursor.getUTCDate() + 7);
  const weeks = [];
  while (cursor <= last) {
    const saturday = new Date(cursor);
    saturday.setUTCDate(saturday.getUTCDate() + 5);
    const from = cursor < first ? first : cursor;
    const through = saturday > last ? last : saturday;
    weeks.push({
      index: weeks.length + 1,
      weekStart: cursor.toISOString().slice(0, 10),
      startDate: from.toISOString().slice(0, 10),
      endDate: through.toISOString().slice(0, 10)
    });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return weeks;
}

function cvTargetForDay(value) {
  const date = dateKey(value);
  if (!date) return 0;
  const day = new Date(`${date}T00:00:00Z`);
  const weekday = day.getUTCDay();
  if (weekday === 0) return 0;
  if (weekday !== 6) return 4;
  const saturdayOfMonth = Math.ceil(day.getUTCDate() / 7);
  return saturdayOfMonth % 2 === 1 ? 2 : 0;
}

function cvTargetsForRange(startValue, endValue) {
  const start = dateKey(startValue), end = dateKey(endValue);
  if (!start || !end || start > end) return {};
  const targets = {};
  const day = new Date(`${start}T00:00:00Z`), last = new Date(`${end}T00:00:00Z`);
  while (day <= last) {
    const key = day.toISOString().slice(0, 10);
    targets[key] = cvTargetForDay(key);
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return targets;
}

function identityAliases(record) {
  const aliases = [];
  const email = normalized(record.email);
  const phone = String(record.phone || '').replace(/\D/g, '');
  const name = normalized(record.candidateName || record.name);
  const role = normalized(record.role || record.designation || record.profile);
  if (email) aliases.push(`email:${email}`);
  if (phone.length >= 7) aliases.push(`phone:${phone}`);
  if (name) aliases.push(`name:${name}|${role}`);
  return { aliases, email, phone: phone.length >= 7 ? phone : '', nameRole: name ? `${name}|${role}` : '' };
}

function compatible(left, right) {
  return !(left.email && right.email && left.email !== right.email)
    && !(left.phone && right.phone && left.phone !== right.phone);
}

function stageMetric(stage) {
  for (const [metric, stages] of Object.entries(STATUS_METRICS)) if (stages.has(stage)) return metric;
  return '';
}

function buildApplications(candidates, cvShares) {
  const nodes = [];
  const addNode = (record, type, candidate) => {
    const company = String(record.company || candidate?.company || '').trim();
    const role = String(record.role || record.designation || candidate?.role || '').trim();
    const person = identityAliases({
      candidateName: record.candidateName || candidate?.name,
      name: record.name || candidate?.name,
      email: record.email || candidate?.email,
      phone: record.phone || candidate?.phone,
      role,
      designation: record.designation
    });
    const node = {
      index: nodes.length, type, record, candidate,
      candidateId: candidate?.id || '',
      company, role, recruiter: String(record.recruiter || candidate?.recruiter || '').trim(),
      ...person
    };
    nodes.push(node);
    return node;
  };

  cvShares.forEach(share => addNode(share, 'share'));
  candidates.forEach(candidate => {
    const interviews = Array.isArray(candidate.interviews) ? candidate.interviews : [];
    if (interviews.length) interviews.forEach(interview => addNode(interview, 'interview', candidate));
    else if ([candidate.interviewDate, candidate.interviewCompletedAt, candidate.interviewMode, candidate.interviewTime, candidate.interviewStatus, candidate.interviewCompletionStatus].some(Boolean)) {
      addNode({
        ...candidate, date: candidate.interviewDate, completionStatus: candidate.interviewCompletionStatus,
        ...(candidate.interviewCompletedAt !== undefined ? { completedAt: candidate.interviewCompletedAt } : {})
      }, 'interview', candidate);
    } else if (candidate.name || candidate.company || candidate.role || candidate.email || candidate.phone) addNode(candidate, 'candidate', candidate);
  });

  const parents = nodes.map(node => node.index);
  const find = value => {
    let root = value;
    while (parents[root] !== root) root = parents[root];
    while (parents[value] !== value) {
      const next = parents[value];
      parents[value] = root;
      value = next;
    }
    return root;
  };
  const union = (left, right) => {
    const a = find(left), b = find(right);
    if (a !== b) parents[b] = a;
  };
  const buckets = new Map();
  for (const node of nodes) {
    const key = `${normalized(node.company)}|${normalized(node.role)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(node);
  }
  for (const bucket of buckets.values()) {
    const emails = new Set(bucket.map(node => node.email).filter(Boolean));
    const phones = new Set(bucket.map(node => node.phone).filter(Boolean));
    const aliasFirst = new Map();
    for (const node of bucket) {
      for (const alias of node.aliases) {
        const first = aliasFirst.get(alias);
        if (first === undefined) aliasFirst.set(alias, node.index);
        else {
          const other = nodes[first];
          if (alias.startsWith('email:') || alias.startsWith('phone:') ? compatible(node, other) : emails.size <= 1 && phones.size <= 1 && compatible(node, other)) {
            union(node.index, first);
          }
        }
      }
    }
  }

  const applications = new Map();
  const candidateApplications = new Map();
  for (const node of nodes) {
    const root = find(node.index);
    const key = `${root}|${normalized(node.company)}|${normalized(node.role)}`;
    if (!applications.has(key)) applications.set(key, {
      key, company: node.company, role: node.role, shares: [], interviews: [], candidates: new Map()
    });
    const application = applications.get(key);
    if (node.type === 'share') application.shares.push(node.record);
    if (node.type === 'interview') application.interviews.push({ candidate: node.candidate, interview: node.record });
    if (node.candidateId) {
      application.candidates.set(node.candidateId, node.candidate);
      if (!candidateApplications.has(node.candidateId)) candidateApplications.set(node.candidateId, new Set());
      candidateApplications.get(node.candidateId).add(key);
    }
  }
  return { applications: [...applications.values()], candidateApplications };
}

function buildRecruitmentMis({ candidates = [], cvShares = [], recruiters = [], filters: rawFilters = {}, now = new Date(), includeInactiveRecruiters = true } = {}) {
  const filters = filtersFrom(rawFilters);
  const { applications, candidateApplications } = buildApplications(candidates, cvShares);
  const counts = new Map();
  const activities = [];
  const metricNames = ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected'];
  const recruiterRecords = new Map(recruiters.filter(recruiter => isRecruiterName(recruiter?.name)).map(recruiter => [normalized(recruiter.name), recruiter]));
  const ensure = value => {
    const name = recruiterLabel(value);
    const key = normalized(name);
    const record = recruiterRecords.get(key);
    if (!counts.has(key)) counts.set(key, {
      recruiter: name,
      recruiterId: record?.id || '',
      weeklyCvTarget: Number.isInteger(record?.weeklyCvTarget) && record.weeklyCvTarget >= 0 ? record.weeklyCvTarget : null,
      monthlyCvTarget: Number.isInteger(record?.monthlyCvTarget) && record.monthlyCvTarget >= 0 ? record.monthlyCvTarget : null,
      ...Object.fromEntries(metricNames.map(metric => [metric, 0]))
    });
    return counts.get(key);
  };
  if (includeInactiveRecruiters) {
    for (const recruiter of recruiters) if (isRecruiterName(recruiter?.name)) ensure(recruiter.name);
    for (const share of cvShares) {
      if (isRecruiterName(share.recruiter)) ensure(share.recruiter);
      for (const event of share.cvStageHistory || []) if (isRecruiterName(event.recruiter)) ensure(event.recruiter);
    }
    for (const candidate of candidates) {
      if (isRecruiterName(candidate.recruiter)) ensure(candidate.recruiter);
      for (const interview of candidate.interviews || []) if (isRecruiterName(interview.recruiter)) ensure(interview.recruiter);
      for (const event of candidate.statusHistory || []) if (isRecruiterName(event.recruiter)) ensure(event.recruiter);
    }
  }
  const recruiterMatches = value => !filters.recruiter || normalized(recruiterLabel(value)) === normalized(filters.recruiter);
  const companyMatches = application => !filters.company || normalized(application.company) === normalized(filters.company);
  const appInScope = application => companyMatches(application);
  const quality = {
    pastInterviewsWithoutCompletion: new Set(),
    completedInterviewsWithoutDate: new Set(),
    undatedMilestones: new Set(),
    milestonesWithoutCvShare: new Set(),
    ambiguousCompanyStatuses: new Set()
  };
  const inPeriod = hasDateFilter(filters);

  const addUniqueMetric = (metric, key, recruiter, date, seen, company) => {
    if (!dateMatches(date, filters)) return;
    const uniqueKey = `${metric}|${key}`;
    if (seen.has(uniqueKey)) return;
    seen.add(uniqueKey);
    const assignedRecruiter = recruiterLabel(recruiter);
    if (!recruiterMatches(assignedRecruiter)) return;
    ensure(assignedRecruiter)[metric]++;
    activities.push({ metric, recruiter: assignedRecruiter, date: dateKey(date), company: String(company || '').trim() });
  };
  const interviewRoundKey = (application, candidate, interview) => {
    const round = interview.id || [
      dateKey(interview.date), dateKey(interview.completedAt), normalized(interview.time), normalized(interview.mode),
      normalized(interview.company || application.company), normalized(interview.role || application.role),
      normalized(interview.recruiter || candidate.recruiter), normalized(interview.candidateStatus),
      normalized(interview.clientStatus), normalized(interview.remarks), normalized(interview.completionStatus)
    ].join('|');
    return `${application.key}|${round}`;
  };
  const cvSeen = new Set();
  const interviewSeen = new Set();
  const statusSeen = new Set();
  const applicationByKey = new Map(applications.map(application => [application.key, application]));

  for (const application of applications) {
    if (!appInScope(application)) continue;
    const appKey = application.key;
    const shareRows = application.shares.slice().sort((a, b) => dateKey(a.sharedAt).localeCompare(dateKey(b.sharedAt)) || String(a.id || '').localeCompare(String(b.id || '')));
    const sharesInPeriod = shareRows.filter(share => dateMatches(share.sharedAt, filters));
    for (const share of sharesInPeriod) {
      const recruiter = recruiterLabel(share.recruiter);
      const key = `cvShared|${appKey}`;
      if (cvSeen.has(key)) continue;
      cvSeen.add(key);
      if (!recruiterMatches(recruiter)) continue;
      ensure(recruiter).cvShared++;
      activities.push({ metric: 'cvShared', recruiter, date: dateKey(share.sharedAt), company: application.company });
    }

    const appInterviews = application.interviews.slice();
    for (const { candidate, interview } of appInterviews) {
      const scheduledDay = dateKey(interview.date);
      const day = dateKey(Object.prototype.hasOwnProperty.call(interview, 'completedAt') ? interview.completedAt : interview.date);
      const completion = String(interview.completionStatus || '').trim();
      if (scheduledDay && scheduledDay <= now.toISOString().slice(0, 10) && !completion) {
        quality.pastInterviewsWithoutCompletion.add(interviewRoundKey(application, candidate, interview));
      }
      if (completion === 'Completed' && !day) {
        quality.completedInterviewsWithoutDate.add(interviewRoundKey(application, candidate, interview));
        continue;
      }
      if (completion !== 'Completed' || day > now.toISOString().slice(0, 10) || !dateMatches(day, filters)) continue;
      const recruiter = recruiterLabel(interview.recruiter || candidate.recruiter);
      const key = interviewRoundKey(application, candidate, interview);
      if (interviewSeen.has(key)) continue;
      interviewSeen.add(key);
      if (!recruiterMatches(recruiter)) continue;
      ensure(recruiter).interviewsConducted++;
      activities.push({ metric: 'interviewsConducted', recruiter, date: day, company: application.company });
    }

    const appStatusRows = [];
    for (const share of application.shares) {
      const history = Array.isArray(share.cvStageHistory) ? share.cvStageHistory : [];
      history.forEach(event => {
        const metric = stageMetric(String(event.stage || '').trim());
        if (metric) appStatusRows.push({ metric, date: event.at, recruiter: event.recruiter || share.recruiter || 'Unassigned', source: 'CV share' });
        if (event.stage === 'Joined' && !share.joinedAt) quality.undatedMilestones.add(`${appKey}|joined`);
      });
      for (const [metric, date] of [
        ['shortlisted', share.shortlistedAt || share.shortlistedDate],
        ['selected', share.selectedAt || share.selectedDate],
        ['offered', share.offeredAt || share.offeredDate],
        ['joined', share.joinedAt],
        ['rejected', share.rejectedAt || share.rejectedDate]
      ]) {
        if (date) appStatusRows.push({ metric, date, recruiter: share.recruiter || 'Unassigned', source: 'CV share' });
      }
      const stage = String(share.cvStage || '').trim();
      const metric = stageMetric(stage);
      if (metric) {
        const milestoneDate = (STAGE_DATE_FIELDS[stage] || []).map(field => share[field]).find(Boolean);
        if (milestoneDate) appStatusRows.push({ metric, date: milestoneDate, recruiter: share.recruiter || 'Unassigned', source: 'CV share' });
        else if (!history.some(event => event.stage === stage)) quality.undatedMilestones.add(`${appKey}|${stage}`);
      }
      if (stage === 'Joined' && !share.joinedAt && !history.some(event => event.stage === stage)) {
        quality.undatedMilestones.add(`${appKey}|joined`);
      }
    }
    for (const { interview, candidate } of application.interviews) {
      const interviewFields = [
        ['shortlisted', interview.shortlistedDate],
        ['selected', interview.selectedDate],
        ['offered', interview.offeredDate],
        ['rejected', interview.rejectedDate]
      ];
      for (const [metric, date] of interviewFields) if (date) appStatusRows.push({ metric, date, recruiter: interview.recruiter || candidate.recruiter || 'Unassigned', source: 'interview' });
    }

    for (const candidate of application.candidates.values()) {
      const history = Array.isArray(candidate.statusHistory) ? candidate.statusHistory : [];
      for (const event of history) {
        let target = null;
        const keys = candidateApplications.get(candidate.id) || new Set();
        if (event.company) {
          const matches = [...keys].map(key => applicationByKey.get(key)).filter(item => item && normalized(item.company) === normalized(event.company) && (!event.role || normalized(item.role) === normalized(event.role)));
          if (matches.length === 1) target = matches[0];
          else if (matches.length > 1) quality.ambiguousCompanyStatuses.add(`${candidate.id}|${event.stage}|${event.at}`);
        } else {
          if (keys.size === 1) target = application;
          else if (keys.size > 1 && ['Shortlisted', 'Selected', 'Offer', 'Rejected'].includes(event.stage)) quality.ambiguousCompanyStatuses.add(`${candidate.id}|${event.stage}|${event.at}`);
        }
        if (!target || target.key !== application.key) continue;
        const metric = event.stage === 'Shortlisted' ? 'shortlisted'
          : event.stage === 'Selected' ? 'selected'
          : event.stage === 'Offer' ? 'offered'
          : event.stage === 'Rejected' ? 'rejected' : '';
        if (metric) appStatusRows.push({ metric, date: event.at, recruiter: event.recruiter || candidate.recruiter || 'Unassigned', source: 'candidate history' });
        if (['Joined', 'Joining'].includes(event.stage) && !candidate.doj) quality.undatedMilestones.add(`${appKey}|joined`);
      }

      const keys = candidateApplications.get(candidate.id) || new Set();
      const singleApplication = keys.size === 1 && keys.has(application.key);
      const scopedRoot = singleApplication ? candidate : null;
      if (scopedRoot) {
        for (const [metric, field] of [['shortlisted', 'shortlistedDate'], ['selected', 'selectedDate'], ['offered', 'offeredDate'], ['rejected', 'rejectedDate']]) {
          if (scopedRoot[field]) appStatusRows.push({ metric, date: scopedRoot[field], recruiter: scopedRoot.recruiter || 'Unassigned', source: 'candidate record' });
        }
        if (['Joined', 'Joining'].includes(scopedRoot.stage)) {
          if (scopedRoot.doj) appStatusRows.push({ metric: 'joined', date: scopedRoot.doj, recruiter: scopedRoot.recruiter || 'Unassigned', source: 'candidate record' });
          else quality.undatedMilestones.add(`${appKey}|joined`);
        }
        const currentMilestone = {
          Shortlisted: ['shortlistedDate', 'shortlisted'],
          Offer: ['offeredDate', 'offered'],
          Rejected: ['rejectedDate', 'rejected']
        }[scopedRoot.stage];
        const hasDatedStageEvent = (scopedRoot.statusHistory || []).some(event => (event.stage === scopedRoot.stage || (scopedRoot.stage === 'Offer' && event.stage === 'Selected')) && dateKey(event.at));
        if (currentMilestone && !scopedRoot[currentMilestone[0]] && !hasDatedStageEvent) {
          if (scopedRoot.stage === 'Shortlisted') {
            const fallbackDate = monthStartDate(scopedRoot.month) || dateKey(scopedRoot.createdAt);
            if (fallbackDate) appStatusRows.push({ metric: currentMilestone[1], date: fallbackDate, recruiter: scopedRoot.recruiter || 'Unassigned', source: 'candidate record' });
            else quality.undatedMilestones.add(`${appKey}|${currentMilestone[1]}`);
          } else {
            quality.undatedMilestones.add(`${appKey}|${currentMilestone[1]}`);
          }
        }
      } else if (keys.size > 1 && (
        candidate.doj || candidate.offeredDate || candidate.shortlistedDate || candidate.rejectedDate ||
        ['Joined', 'Joining', 'Offer', 'Shortlisted', 'Rejected'].includes(candidate.stage)
      )) {
        quality.ambiguousCompanyStatuses.add(`${candidate.id}|${candidate.doj}|${candidate.offeredDate}|${candidate.shortlistedDate}|${candidate.rejectedDate}`);
      }
    }

    appStatusRows.sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)));
    for (const event of appStatusRows) {
      const date = event.date;
      if (!dateKey(date)) { quality.undatedMilestones.add(`${appKey}|${event.metric}`); continue; }
      const milestoneDate = dateKey(date);
      const hasPriorCvShare = application.shares.some(share => {
        const sharedDate = dateKey(share.sharedAt);
        return !sharedDate || sharedDate <= milestoneDate;
      });
      if (!hasPriorCvShare) quality.milestonesWithoutCvShare.add(`${appKey}|${event.metric}`);
      addUniqueMetric(event.metric, appKey, event.recruiter, date, statusSeen, application.company);
    }

    const latestStage = latestApplicationStage(application);
    if (latestStage && PENDING_STAGES.has(latestStage.stage)) {
      const recruiter = recruiterLabel(latestStage.recruiter);
      const latestStageDate = dateKey(latestStage.date);
      const hasPriorCvShare = application.shares.some(share => {
        const sharedDate = dateKey(share.sharedAt);
        return !sharedDate || (latestStageDate && sharedDate <= latestStageDate);
      });
      const dateAllowed = !inPeriod || dateMatches(latestStage.date, filters);
      if (recruiterMatches(recruiter) && dateAllowed && hasPriorCvShare) {
        const key = `pending|${appKey}`;
        if (!statusSeen.has(key)) { statusSeen.add(key); ensure(recruiter).pending++; }
      } else if (!hasPriorCvShare) {
        quality.milestonesWithoutCvShare.add(`${appKey}|pending`);
      } else if (inPeriod && !latestStage.date) quality.undatedMilestones.add(`${appKey}|pending`);
    }
  }

  const qualityCounts = Object.fromEntries(Object.entries(quality).map(([key, values]) => [key, values.size]));
  const rows = [...counts.values()]
    .filter(row => !filters.recruiter || normalized(row.recruiter) === normalized(filters.recruiter))
    .sort((a, b) => a.recruiter.localeCompare(b.recruiter));
  const cvTargetsByDate = Object.fromEntries(
    Object.entries(cvTargetsForRange(filters.startDate, filters.endDate))
      .filter(([date]) => dateMatches(date, filters))
  );
  const periodCvTarget = Object.values(cvTargetsByDate).reduce((total, target) => total + target, 0);
  rows.forEach(row => {
    row.cvTarget = Object.keys(cvTargetsByDate).length && normalized(row.recruiter) !== 'unassigned' ? periodCvTarget : null;
  });
  const summary = Object.fromEntries(metricNames.map(metric => [metric, rows.reduce((total, row) => total + row[metric], 0)]));
  summary.cvTarget = rows.reduce((total, row) => total + (row.cvTarget || 0), 0);
  const companies = [...new Set(applications.map(application => application.company).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const notes = [];
  if (qualityCounts.pastInterviewsWithoutCompletion) notes.push(`${qualityCounts.pastInterviewsWithoutCompletion} past interview record(s) lack an explicit completion status and are not counted as conducted.`);
  if (qualityCounts.completedInterviewsWithoutDate) notes.push(`${qualityCounts.completedInterviewsWithoutDate} completed interview record(s) lack an actual completion date and are excluded from dated totals.`);
  if (qualityCounts.undatedMilestones) notes.push(`${qualityCounts.undatedMilestones} status record(s) lack a reliable milestone date and are excluded from dated outcomes.`);
  if (qualityCounts.milestonesWithoutCvShare) notes.push(`${qualityCounts.milestonesWithoutCvShare} status outcome(s) have no matching CV share on or before the milestone date; they are included from candidate/interview status records.`);
  if (qualityCounts.ambiguousCompanyStatuses) notes.push(`${qualityCounts.ambiguousCompanyStatuses} legacy candidate status record(s) cannot be assigned safely across multiple company applications.`);
  notes.push('Dated candidate and interview status records are counted even when no matching CV-share record is linked.');
  notes.push('Joined counts use actual joining dates. Pending counts include only explicit Shared with client, Awaiting feedback, Interview scheduled, Interview completed, or On hold application statuses.');
  return { filters, summary, rows, companies, activities, cvTargetsByDate, dataQuality: { ...qualityCounts, notes } };
}

function latestApplicationStage(application) {
  const states = [];
  for (const share of application.shares) {
    for (const event of share.cvStageHistory || []) {
      if (event.stage) states.push({ stage: event.stage, date: dateKey(event.at), recruiter: event.recruiter || share.recruiter || '' });
    }
    if (share.cvStage) states.push({
      stage: String(share.cvStage).trim(),
      date: dateKey((STAGE_DATE_FIELDS[String(share.cvStage).trim()] || []).map(field => share[field]).find(Boolean) || share.sharedAt),
      recruiter: share.recruiter || ''
    });
  }
  return states.sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

module.exports = { buildRecruitmentMis, filtersFrom, calendarWeeks, cvTargetForDay, cvTargetsForRange, isRecruiterName };
