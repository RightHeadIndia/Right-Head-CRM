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
const NON_RECRUITER_NAMES = new Set(['confirmed', 'awaiting confirmation', 'to be aligned', 'selected', 'rejected', 'shortlisted', 'interview', 'screening', 'offer', 'joining', 'joined', 'on hold', 'not selected', 'unassigned']);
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
  if (!value) return '';
  const raw = value instanceof Date ? value.toISOString() : String(value).trim();
  const dmy = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]), month = Number(dmy[2]), year = Number(dmy[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      : '';
  }
  const dateOnly = raw.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) {
    const date = new Date(`${dateOnly[1]}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === dateOnly[1] ? dateOnly[1] : '';
  }
  const localTimestamp = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
  if (localTimestamp) {
    const date = new Date(`${localTimestamp[1]}T00:00:00Z`);
    const [hour, minute, second] = localTimestamp.slice(2).map(value => value === undefined ? 0 : Number(value));
    return hour < 24 && minute < 60 && second < 60
      && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === localTimestamp[1] ? localTimestamp[1] : '';
  }
  const timestamp = new Date(raw);
  if (Number.isNaN(timestamp.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(timestamp);
  const part = name => parts.find(item => item.type === name)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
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
    date: dateKey(input.date),
    month: /^(0[1-9]|1[0-2])$/.test(String(input.month || '')) ? String(input.month) : '',
    year: /^\d{4}$/.test(String(input.year || '')) ? String(input.year) : '',
    startDate: dateKey(input.startDate),
    endDate: dateKey(input.endDate),
    excludeSunday: input.excludeSunday === true || input.excludeSunday === 'true',
    company: String(input.company || '').trim().slice(0, 200),
    recruiter: String(input.recruiter || '').trim().slice(0, 200)
  };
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

function stageDateFields(stage) {
  const key = Object.keys(STAGE_DATE_FIELDS).find(value => normalized(value) === normalized(stage));
  return key ? STAGE_DATE_FIELDS[key] : [];
}

function candidateStageDate(candidate, stage) {
  const fields = {
    shortlisted: ['shortlistedDate'],
    selected: ['selectedDate'],
    offer: ['offeredDate'],
    offered: ['offeredDate'],
    joined: ['doj'],
    joining: ['doj'],
    rejected: ['rejectedDate']
  }[normalized(stage)] || [];
  return fields.map(field => candidate[field]).find(Boolean) || '';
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
    const aliasNodes = new Map();
    for (const node of bucket) {
      for (const alias of node.aliases) {
        if (!aliasNodes.has(alias)) aliasNodes.set(alias, []);
        aliasNodes.get(alias).push(node);
      }
    }
    for (const [alias, matches] of aliasNodes) {
      const emails = new Set(matches.map(node => node.email).filter(Boolean));
      const phones = new Set(matches.map(node => node.phone).filter(Boolean));
      if (alias.startsWith('name:') && (emails.size > 1 || phones.size > 1)) continue;
      const first = matches[0];
      for (const node of matches.slice(1)) {
        if (compatible(node, first)) union(node.index, first.index);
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

function buildRecruitmentTracker({ candidates = [], cvShares = [], recruiters = [], filters: rawFilters = {}, now = new Date(), includeInactiveRecruiters = true } = {}) {
  const filters = filtersFrom(rawFilters);
  const { applications, candidateApplications } = buildApplications(candidates, cvShares);
  const counts = new Map();
  const activities = [];
  const metricNames = ['cvShared', 'cvShortlisted', 'interviewShortlisted', 'interviewsConducted', 'interviewApplications', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected'];
  const recruiterRecords = new Map(recruiters.filter(recruiter => isRecruiterName(recruiter?.name)).map(recruiter => [normalized(recruiter.name), recruiter]));
  const recruitersById = new Map(recruiters.filter(recruiter => recruiter?.id && isRecruiterName(recruiter.name)).map(recruiter => [normalized(recruiter.id), recruiter]));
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

  const todayKey = dateKey(now);
  const addUniqueMetric = (metric, key, recruiter, date, seen, company, details = {}) => {
    if (!dateMatches(date, filters)) return;
    const uniqueKey = `${metric}|${key}`;
    if (seen.has(uniqueKey)) return;
    seen.add(uniqueKey);
    const assignedRecruiter = recruiterLabel(recruiter);
    if (!recruiterMatches(assignedRecruiter)) return;
    ensure(assignedRecruiter)[metric]++;
    activities.push({
      metric,
      recruiter: assignedRecruiter,
      date: dateKey(date),
      company: String(company || '').trim(),
      candidate: String(details.candidate || '').trim(),
      role: String(details.role || '').trim(),
      stage: String(details.stage || '').trim(),
      sourceType: String(details.sourceType || '').trim(),
      sourceId: String(details.sourceId || '').trim()
    });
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
  const cvShortlistedSeen = new Set();
  const interviewShortlistedSeen = new Set();
  const interviewSeen = new Set();
  const interviewApplicationSeen = new Set();
  const statusSeen = new Set();
  const applicationByKey = new Map(applications.map(application => [application.key, application]));

  for (const application of applications) {
    if (!appInScope(application)) continue;
    const appKey = application.key;
    const shareRows = application.shares.slice().sort((a, b) => dateKey(a.sharedAt).localeCompare(dateKey(b.sharedAt)) || String(a.id || '').localeCompare(String(b.id || '')));
    const validShares = shareRows.filter(share => validMisShare(application, share));
    const applicationOwner = validShares.length
      ? misRecruiterName(validShares[0], recruitersById, recruiterRecords)
      : 'Unassigned';
    const sharesInPeriod = shareRows.filter(share => dateMatches(share.sharedAt, filters));
    for (const share of sharesInPeriod) {
      const recruiter = recruiterLabel(share.recruiter);
      const key = `cvShared|${appKey}`;
      if (cvSeen.has(key)) continue;
      cvSeen.add(key);
      if (!recruiterMatches(recruiter)) continue;
      ensure(recruiter).cvShared++;
      activities.push({
        metric: 'cvShared',
        recruiter,
        date: dateKey(share.sharedAt),
        company: application.company,
        candidate: share.candidateName || misCandidateName(application),
        role: application.role,
        stage: share.cvStage || 'Shared with client',
        sourceType: 'cvshare',
        sourceId: share.id || ''
      });
    }

    if (validShares.length) {
      const shareEntries = (targetStage, includeUndatedShareFallback) => {
        const entries = [];
        for (const share of validShares) {
          const shareStage = normalized(share.cvStage);
          const explicitDate = share.shortlistedAt || share.shortlistedDate;
          const historyEntries = Array.isArray(share.cvStageHistory)
            ? share.cvStageHistory.filter(event => normalized(event.stage) === targetStage)
            : [];
          if (explicitDate && (shareStage === targetStage || (!shareStage && targetStage === 'shortlisted'))) {
            entries.push({ date: explicitDate, share, stage: share.cvStage || (targetStage === 'shortlisted' ? 'Shortlisted' : 'Shortlisted for TI') });
          }
          for (const event of historyEntries) {
            if (event.at) entries.push({ date: event.at, share, stage: event.stage });
          }
          if (includeUndatedShareFallback && shareStage === targetStage && !explicitDate) {
            const hasHistoryMatchInFilter = historyEntries.some(event => dateMatches(event.at, filters));
            if (!hasHistoryMatchInFilter && dateMatches(share.sharedAt, filters)) {
              entries.push({ date: share.sharedAt, share, stage: share.cvStage });
            }
          }
        }
        return entries
          .filter(entry => dateMatches(entry.date, filters))
          .sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)));
      };

      // CV shares use both "Shortlisted" and "Shortlisted for TI" to record
      // a positive shortlist outcome. Keep both in the CV shortlist metric;
      // the TI stage is also reported separately as interview shortlisted.
      const cvShortlistedEntries = [
        ...shareEntries('shortlisted', true),
        ...shareEntries('shortlisted for ti', true)
      ].sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)));
      if (cvShortlistedEntries.length) {
        const chosen = cvShortlistedEntries[0];
        addUniqueMetric('cvShortlisted', appKey, recruiterLabel(chosen.share.recruiter) !== 'Unassigned' ? chosen.share.recruiter : applicationOwner, chosen.date, cvShortlistedSeen, application.company, {
          candidate: chosen.share.candidateName || misCandidateName(application),
          role: application.role,
          stage: chosen.stage || 'Shortlisted',
          sourceType: 'cvshare',
          sourceId: chosen.share.id || ''
        });
      }

      const tiShortlistedEntries = shareEntries('shortlisted for ti', true);
      if (tiShortlistedEntries.length) {
        const chosen = tiShortlistedEntries[0];
        addUniqueMetric('interviewShortlisted', appKey, recruiterLabel(chosen.share.recruiter) !== 'Unassigned' ? chosen.share.recruiter : applicationOwner, chosen.date, interviewShortlistedSeen, application.company, {
          candidate: chosen.share.candidateName || misCandidateName(application),
          role: application.role,
          stage: chosen.stage || 'Shortlisted for TI',
          sourceType: 'cvshare',
          sourceId: chosen.share.id || ''
        });
      }
    }

    const candidateInterviewShortlistEntries = [];
    for (const { candidate, interview } of application.interviews) {
      const statusText = [interview.candidateStatus, interview.clientStatus, interview.finalCall].map(v => String(v || '').trim()).join(' ').toLocaleLowerCase();
      if (/short.?list/.test(statusText) && !/not\s+short.?list/.test(statusText)) {
        // Attribute the shortlist outcome to the interview row's date, which
        // is the date recruiters see and filter in the Interview Tracker.
        const date = interview.date || interview.shortlistedDate || interview.completedAt || candidate.interviewDate || candidate.shortlistedDate || candidate.sharedDate || candidate.createdAt;
        if (dateMatches(date, filters)) {
          candidateInterviewShortlistEntries.push({
            date,
            recruiter: interview.recruiter || candidate.recruiter || applicationOwner,
            candidate: candidate?.name || misCandidateName(application),
            role: interview.role || application.role,
            stage: interview.candidateStatus || 'Shortlisted for TI',
            sourceType: 'candidate',
            sourceId: candidate?.id || ''
          });
        }
      }
    }
    for (const candidate of application.candidates.values()) {
      const legacyInterviewStatus = normalized(candidate.interviewStatus);
      if (/short.?list/.test(legacyInterviewStatus) && !/not\s+short.?list/.test(legacyInterviewStatus)) {
        const date = candidate.interviewDate || candidate.shortlistedDate || candidate.interviewCompletedAt || candidate.sharedDate || monthStartDate(candidate.month) || candidate.createdAt;
        if (dateMatches(date, filters)) {
          candidateInterviewShortlistEntries.push({
            date,
            recruiter: candidate.recruiter || applicationOwner,
            candidate: candidate.name || misCandidateName(application),
            role: candidate.role || application.role,
            stage: candidate.interviewStatus,
            sourceType: 'candidate',
            sourceId: candidate.id || ''
          });
        }
      }
      const historyShortlisted = (candidate.statusHistory || []).filter(event => isShortlistStage(event.stage));
      for (const event of historyShortlisted) {
        if (dateMatches(event.at, filters)) {
          candidateInterviewShortlistEntries.push({
            date: event.at,
            recruiter: event.recruiter || candidate.recruiter || applicationOwner,
            candidate: candidate.name || misCandidateName(application),
            role: event.role || candidate.role || application.role,
            stage: event.stage || 'Shortlisted',
            sourceType: 'candidate',
            sourceId: candidate.id || ''
          });
        }
      }
      if (isShortlistStage(candidate.stage)) {
        const date = candidate.shortlistedDate || candidate.interviewDate || candidate.sharedDate || monthStartDate(candidate.month) || candidate.createdAt;
        if (dateMatches(date, filters)) {
          candidateInterviewShortlistEntries.push({
            date,
            recruiter: candidate.recruiter || applicationOwner,
            candidate: candidate.name || misCandidateName(application),
            role: candidate.role || application.role,
            stage: candidate.stage || 'Shortlisted',
            sourceType: 'candidate',
            sourceId: candidate.id || ''
          });
        }
      }
    }
    if (candidateInterviewShortlistEntries.length && !interviewShortlistedSeen.has(`interviewShortlisted|${appKey}`)) {
      candidateInterviewShortlistEntries.sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)));
      const chosen = candidateInterviewShortlistEntries[0];
      addUniqueMetric('interviewShortlisted', appKey, chosen.recruiter, chosen.date, interviewShortlistedSeen, application.company, {
        candidate: chosen.candidate,
        role: chosen.role,
        stage: chosen.stage,
        sourceType: chosen.sourceType,
        sourceId: chosen.sourceId
      });
    }

    const appInterviews = application.interviews.slice();
    let interviewApplicationEntry = null;
    for (const { candidate, interview } of appInterviews) {
      const scheduledDay = dateKey(interview.date);
      const day = dateKey(Object.prototype.hasOwnProperty.call(interview, 'completedAt') ? interview.completedAt : interview.date);
      const completion = String(interview.completionStatus || '').trim();
      if (scheduledDay && scheduledDay <= todayKey && !completion) {
        quality.pastInterviewsWithoutCompletion.add(interviewRoundKey(application, candidate, interview));
      }
      if (completion === 'Completed' && !day) {
        quality.completedInterviewsWithoutDate.add(interviewRoundKey(application, candidate, interview));
        continue;
      }
      if (completion !== 'Completed' || day > todayKey || !dateMatches(day, filters)) continue;
      if (validShares.length && !interviewApplicationEntry) {
        interviewApplicationEntry = { date: day, candidate, interview };
      }
      const recruiter = recruiterLabel(interview.recruiter || candidate.recruiter);
      const key = interviewRoundKey(application, candidate, interview);
      if (interviewSeen.has(key)) continue;
      interviewSeen.add(key);
      if (!recruiterMatches(recruiter)) continue;
      ensure(recruiter).interviewsConducted++;
      activities.push({
        metric: 'interviewsConducted',
        recruiter,
        date: day,
        company: application.company,
        candidate: candidate?.name || misCandidateName(application),
        role: interview.role || application.role,
        stage: interview.candidateStatus || interview.completionStatus || 'Completed',
        sourceType: 'interview',
        sourceId: candidate?.id || ''
      });
    }
    if (interviewApplicationEntry) {
      addUniqueMetric('interviewApplications', appKey, applicationOwner, interviewApplicationEntry.date, interviewApplicationSeen, application.company, {
        candidate: interviewApplicationEntry.candidate?.name || misCandidateName(application),
        role: interviewApplicationEntry.interview?.role || application.role,
        stage: interviewApplicationEntry.interview?.candidateStatus || 'Interview completed',
        sourceType: 'interview',
        sourceId: interviewApplicationEntry.candidate?.id || ''
      });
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
      const interviewOutcome = [interview.candidateStatus, interview.clientStatus, interview.finalCall]
        .map(value => String(value || '').trim()).join(' ').toLocaleLowerCase();
      if (/reject|declin|not selected|not shortlisted|not joined/.test(interviewOutcome)) {
        const date = interview.rejectedDate || interview.completedAt || interview.date || candidate.interviewDate || candidate.rejectedDate;
        if (date) appStatusRows.push({ metric: 'rejected', date, recruiter: interview.recruiter || candidate.recruiter || 'Unassigned', source: 'interview' });
      }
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

    appStatusRows.sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)) || String(a.date).localeCompare(String(b.date)));
    const datedOutcomeRows = appStatusRows.filter(event => {
      if (!dateKey(event.date)) {
        quality.undatedMilestones.add(`${appKey}|${event.metric}`);
        return false;
      }
      return dateMatches(event.date, filters);
    });
    const outcomeMetrics = new Set(['shortlisted', 'selected', 'offered', 'joined', 'rejected']);
    const latestOutcome = datedOutcomeRows.filter(event => outcomeMetrics.has(event.metric)).at(-1);
    if (latestOutcome) {
      const milestoneDate = dateKey(latestOutcome.date);
      const hasPriorCvShare = application.shares.some(share => {
        const sharedDate = dateKey(share.sharedAt);
        return !sharedDate || sharedDate <= milestoneDate;
      });
      if (!hasPriorCvShare) quality.milestonesWithoutCvShare.add(`${appKey}|${latestOutcome.metric}`);
      addUniqueMetric(latestOutcome.metric, appKey, latestOutcome.recruiter, latestOutcome.date, statusSeen, application.company, {
        candidate: misCandidateName(application),
        role: application.role,
        stage: latestOutcome.metric,
        sourceType: latestOutcome.source === 'CV share' ? 'cvshare' : 'candidate',
        sourceId: [...application.candidates.keys()][0] || application.shares[0]?.id || ''
      });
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
      const supersededByOutcome = latestOutcome && dateKey(latestOutcome.date) >= latestStageDate;
      if (recruiterMatches(recruiter) && dateAllowed && hasPriorCvShare && !supersededByOutcome) {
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

function misStatusBucket(value) {
  const stage = normalized(value);
  if (stage === 'selected') return 'selected';
  if (['offer', 'offered', 'offer released'].includes(stage)) return 'offered';
  if (['joined', 'joining'].includes(stage)) return 'joined';
  if (['rejected', 'not shortlisted'].includes(stage)) return 'rejected';
  if ([...PENDING_STAGES].some(pendingStage => normalized(pendingStage) === stage)) return 'pending';
  return 'other';
}

function isShortlistStage(value) {
  return ['shortlisted', 'shortlisted for ti'].includes(normalized(value));
}

function eventTime(value) {
  const raw = String(value || '').trim();
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(raw)) {
    const date = dateKey(raw);
    return date ? Date.parse(`${date}T12:00:00+05:30`) : Number.NaN;
  }
  const timestamp = Date.parse(raw);
  if (Number.isFinite(timestamp)) return timestamp;
  const date = dateKey(raw);
  return date ? Date.parse(`${date}T12:00:00+05:30`) : Number.NaN;
}

function misRecruiterName(record, recruitersById, recruitersByName) {
  const source = record && typeof record === 'object' ? record : { recruiter: record };
  const id = String(source.recruiterId || source.taRecruiterId || '').trim();
  const name = String(source.recruiter || '').trim();
  const match = (id && recruitersById.get(normalized(id))) || recruitersById.get(normalized(name))
    || recruitersByName.get(normalized(name));
  if (match) return String(match.name).trim().replace(/\s+/g, ' ');
  return recruiterLabel(name);
}

function misCandidateName(application) {
  const names = new Set();
  for (const share of application.shares) {
    const name = String(share.candidateName || share.name || '').trim();
    if (name) names.add(name);
  }
  for (const candidate of application.candidates.values()) {
    if (candidate.name) names.add(String(candidate.name).trim());
  }
  for (const { candidate } of application.interviews) {
    if (candidate?.name) names.add(String(candidate.name).trim());
  }
  return [...names].sort((a, b) => a.localeCompare(b)).join(' / ') || 'Unknown candidate';
}

function validMisShare(application, share) {
  return Boolean(dateKey(share.sharedAt) && application.company && application.role && hasMisCandidateIdentity(share));
}

function hasMisCandidateIdentity(share) {
  return Boolean(
    String(share.candidateName || share.name || '').trim()
    || String(share.email || '').trim()
    || String(share.phone || '').replace(/\D/g, '').length >= 7
  );
}

function buildRecruitmentMisReport({ candidates = [], cvShares = [], recruiters = [], filters: rawFilters = {}, now = new Date() } = {}) {
  const filters = filtersFrom(rawFilters);
  const { applications, candidateApplications } = buildApplications(candidates, cvShares);
  const applicationByKey = new Map(applications.map(application => [application.key, application]));
  const recruitersById = new Map(recruiters.filter(item => item?.id && isRecruiterName(item.name)).map(item => [normalized(item.id), item]));
  const recruitersByName = new Map(recruiters.filter(item => isRecruiterName(item?.name)).map(item => [normalized(item.name), item]));
  const counts = new Map();
  const issueKeys = new Set();
  const dataIssues = [];
  const metricNames = ['cvShared', 'interviewsConducted', 'shortlisted', 'selected', 'offered', 'joined', 'pending', 'rejected', 'other'];
  const ensure = value => {
    const name = recruiterLabel(value);
    const key = normalized(name);
    if (!counts.has(key)) {
      const directory = recruitersByName.get(key);
      counts.set(key, {
        recruiter: name,
        recruiterId: directory?.id || '',
        ...Object.fromEntries(metricNames.map(metric => [metric, 0]))
      });
    }
    return counts.get(key);
  };
  const addIssue = (key, issue) => {
    if (issueKeys.has(key)) return;
    issueKeys.add(key);
    dataIssues.push({
      candidate: issue.candidate || 'Unknown candidate',
      company: issue.company || 'Not provided',
      position: issue.position || 'Not provided',
      recruiter: misRecruiterName(issue.recruiter, recruitersById, recruitersByName),
      reason: issue.reason,
      date: dateKey(issue.date) || '',
      source: issue.source || ''
    });
  };
  const companyMatches = application => !filters.company || normalized(application.company) === normalized(filters.company);
  const recruiterMatches = value => {
    if (!filters.recruiter) return true;
    const byId = recruitersById.get(normalized(filters.recruiter));
    const byName = recruitersByName.get(normalized(filters.recruiter));
    const selected = normalized(byId?.name || byName?.name || filters.recruiter);
    return normalized(value) === selected;
  };
  const baseApplications = [];
  for (const application of applications) {
    if (!companyMatches(application)) continue;
    for (const [index, share] of application.shares.entries()) {
      if (validMisShare(application, share)) continue;
      const missing = [];
      if (!dateKey(share.sharedAt)) missing.push('a valid CV-share date');
      if (!application.company) missing.push('a company');
      if (!application.role) missing.push('a position');
      if (!hasMisCandidateIdentity(share)) missing.push('candidate identity');
      addIssue(`${application.key}|invalid-share|${share.id || index}`, {
        candidate: share.candidateName || share.name || misCandidateName(application),
        company: application.company, position: application.role,
        recruiter: share, date: share.sharedAt, source: 'CV share',
        reason: `CV share is missing ${missing.join(', ')} and cannot be counted as a valid application.`
      });
    }
    const validShares = application.shares.filter(share => validMisShare(application, share) && dateMatches(share.sharedAt, filters));
    if (!validShares.length) continue;
    const orderedShares = application.shares
      .filter(share => dateKey(share.sharedAt))
      .slice()
      .sort((a, b) => dateKey(a.sharedAt).localeCompare(dateKey(b.sharedAt)) || String(a.id || '').localeCompare(String(b.id || '')));
    const owner = orderedShares.length ? misRecruiterName(orderedShares[0], recruitersById, recruitersByName) : 'Unassigned';
    if (!recruiterMatches(owner)) continue;
    baseApplications.push({ ...application, misOwner: owner });
  }

  const statusEventsFor = application => {
    const events = [];
    const add = (stage, date, recruiter, source, current = false) => {
      if (!String(stage || '').trim()) return;
      events.push({ stage: String(stage).trim(), date, recruiter: recruiter || application.misOwner, source, current });
    };
    for (const share of application.shares) {
      const history = Array.isArray(share.cvStageHistory) ? share.cvStageHistory : [];
      for (const event of history) {
        add(event.stage, event.at, event.recruiter || share.recruiter, 'CV share status history');
      }
      const currentStage = String(share.cvStage || '').trim();
      if (currentStage) {
        const historyDate = history
          .filter(event => normalized(event.stage) === normalized(currentStage) && dateKey(event.at))
          .sort((a, b) => eventTime(a.at) - eventTime(b.at))
          .at(-1)?.at;
        const currentDate = stageDateFields(currentStage).map(field => share[field]).find(Boolean) || historyDate;
        add(currentStage, currentDate, share.recruiter, 'CV share current status', true);
        if (!dateKey(currentDate)) addIssue(`${share.id || application.key}|undated-current-stage`, {
          candidate: share.candidateName || misCandidateName(application), company: application.company,
          position: application.role, recruiter: share, source: 'CV share current status',
          reason: `Current status "${currentStage}" has no reliable event date.`
        });
      }
      for (const [stage, date] of [
        ['Shortlisted', share.shortlistedAt || share.shortlistedDate],
        ['Selected', share.selectedAt || share.selectedDate],
        ['Offer', share.offeredAt || share.offeredDate],
        ['Joined', share.joinedAt],
        ['Rejected', share.rejectedAt || share.rejectedDate]
      ]) if (date) add(stage, date, share.recruiter, 'CV share milestone');
    }
    for (const { candidate, interview } of application.interviews) {
      for (const [stage, date] of [
        ['Shortlisted', interview.shortlistedDate],
        ['Selected', interview.selectedDate],
        ['Offer', interview.offeredDate],
        ['Rejected', interview.rejectedDate]
      ]) if (date) add(stage, date, interview.recruiter || candidate.recruiter, 'Interview milestone');
    }
    for (const candidate of application.candidates.values()) {
      const keys = candidateApplications.get(candidate.id) || new Set();
      for (const [index, event] of (candidate.statusHistory || []).entries()) {
        let target = null;
        if (event.company) {
          const matches = [...keys].map(key => applicationByKey.get(key)).filter(item =>
            item && normalized(item.company) === normalized(event.company)
            && (!event.role || normalized(item.role) === normalized(event.role))
          );
          if (matches.length === 1) target = matches[0];
          else if (matches.length > 1) {
            addIssue(`${candidate.id}|ambiguous-history|${index}`, {
              candidate: candidate.name, company: event.company, position: event.role,
              recruiter: event.recruiter || candidate.recruiter, date: event.at,
              source: 'Candidate status history',
              reason: `Status "${event.stage || 'Unknown'}" matches multiple company/position applications and cannot be assigned safely.`
            });
          } else {
            addIssue(`${candidate.id}|unmatched-history|${index}`, {
              candidate: candidate.name, company: event.company, position: event.role,
              recruiter: event.recruiter || candidate.recruiter, date: event.at,
              source: 'Candidate status history',
              reason: `Status "${event.stage || 'Unknown'}" cannot be assigned safely because its company/position does not match any known application.`
            });
          }
        } else if (keys.size === 1) {
          target = applicationByKey.get([...keys][0]);
        } else if (keys.size > 1) {
          addIssue(`${candidate.id}|ambiguous-history|${index}`, {
            candidate: candidate.name, company: '', position: '',
            recruiter: event.recruiter || candidate.recruiter, date: event.at,
            source: 'Candidate status history',
            reason: `Status "${event.stage || 'Unknown'}" has no company/position and this candidate has multiple applications.`
          });
        }
        if (target?.key === application.key) {
          add(event.stage, event.at, event.recruiter || candidate.recruiter, 'Candidate status history');
        }
        if (!dateKey(event.at)) {
          addIssue(`${candidate.id}|undated-history|${index}`, {
            candidate: candidate.name, company: event.company || candidate.company,
            position: event.role || candidate.role, recruiter: event.recruiter || candidate.recruiter,
            source: 'Candidate status history',
            reason: `Status "${event.stage || 'Unknown'}" has no valid event date.`
          });
        }
      }
      if (keys.size === 1 && keys.has(application.key)) {
        const historyDate = (candidate.statusHistory || [])
          .filter(event => normalized(event.stage) === normalized(candidate.stage)
            && dateKey(event.at)
            && (!event.company || (normalized(event.company) === normalized(application.company)
              && (!event.role || normalized(event.role) === normalized(application.role)))))
          .sort((a, b) => eventTime(a.at) - eventTime(b.at))
          .at(-1)?.at;
        const currentDate = candidateStageDate(candidate, candidate.stage) || historyDate;
        add(candidate.stage, currentDate, candidate.recruiter, 'Candidate current status', true);
        if (candidate.stage && !dateKey(currentDate)) addIssue(`${candidate.id}|undated-current-stage`, {
          candidate: candidate.name, company: candidate.company || application.company,
          position: candidate.role || application.role, recruiter: candidate.recruiter,
          source: 'Candidate current status',
          reason: `Current status "${candidate.stage}" has no reliable event date.`
        });
        for (const [stage, field] of [
          ['Shortlisted', 'shortlistedDate'],
          ['Selected', 'selectedDate'],
          ['Offer', 'offeredDate'],
          ['Joined', 'doj'],
          ['Rejected', 'rejectedDate']
        ]) if (candidate[field]) add(stage, candidate[field], candidate.recruiter, 'Candidate milestone');
      } else if (keys.size > 1 && candidate.stage) {
        addIssue(`${candidate.id}|ambiguous-current-stage`, {
          candidate: candidate.name, company: candidate.company, position: candidate.role,
          recruiter: candidate.recruiter, source: 'Candidate current status',
          reason: `Current status "${candidate.stage}" cannot be assigned safely across ${keys.size} applications.`
        });
      }
    }
    return events;
  };

  for (const application of applications) {
    const owner = application.shares.length
      ? misRecruiterName(application.shares.filter(share => dateKey(share.sharedAt)).slice().sort((a, b) => dateKey(a.sharedAt).localeCompare(dateKey(b.sharedAt)))[0], recruitersById, recruitersByName)
      : 'Unassigned';
    const candidateName = misCandidateName(application);
    const statusEvents = statusEventsFor(application);

    if (!application.shares.some(share => validMisShare(application, share))) {
      for (const [index, event] of statusEvents.entries()) {
        if (isShortlistStage(event.stage) || ['selected', 'offered', 'joined', 'rejected'].includes(misStatusBucket(event.stage))) {
          addIssue(`${application.key}|unlinked-status|${index}`, {
            candidate: candidateName, company: application.company, position: application.role,
            recruiter: event.recruiter || owner, date: event.date, source: event.source,
            reason: `Outcome "${event.stage}" has no matching CV share; excluded from MIS totals.`
          });
        }
      }
      for (const [index, { candidate, interview }] of application.interviews.entries()) {
        addIssue(`${application.key}|unlinked-interview|${index}`, {
          candidate: candidate?.name || candidateName, company: application.company, position: application.role,
          recruiter: interview.recruiter || candidate?.recruiter || owner, date: interview.completedAt || interview.date,
          source: 'Interview',
          reason: 'Interview has no matching CV share; excluded from MIS totals.'
        });
      }
    }

    for (const [index, { candidate, interview }] of application.interviews.entries()) {
      const completion = normalized(interview.completionStatus);
      const completionDate = dateKey(interview.completedAt);
      const scheduledDate = dateKey(interview.date);
      if (completion === 'completed' && !completionDate) {
        addIssue(`${application.key}|completed-without-date|${interview.id || index}`, {
          candidate: candidate?.name || candidateName, company: application.company, position: application.role,
          recruiter: interview.recruiter || candidate?.recruiter || owner, source: 'Interview',
          reason: 'Interview is marked Completed but has no valid actual completion date.'
        });
      }
      if (!completion && scheduledDate && scheduledDate <= dateKey(now)) {
        addIssue(`${application.key}|past-without-status|${interview.id || index}`, {
          candidate: candidate?.name || candidateName, company: application.company, position: application.role,
          recruiter: interview.recruiter || candidate?.recruiter || owner, date: interview.date, source: 'Interview',
          reason: 'Interview date is in the past but completion status is blank.'
        });
      }
    }
  }

  const metricsForApplication = application => {
    const row = ensure(application.misOwner);
    row.cvShared++;
    const interviews = new Map();
    for (const { candidate, interview } of application.interviews) {
      if (normalized(interview.completionStatus) !== 'completed') continue;
      const key = interview.id || [
        dateKey(interview.date), dateKey(interview.completedAt), normalized(interview.time), normalized(interview.mode),
        normalized(interview.company || application.company), normalized(interview.role || application.role)
      ].join('|');
      interviews.set(key, true);
    }
    if (interviews.size) row.interviewsConducted++;
    const statusEvents = statusEventsFor(application);
    if (statusEvents.some(event => isShortlistStage(event.stage))) row.shortlisted++;
    const datedEvents = statusEvents
      .map((event, index) => ({ ...event, index, time: eventTime(event.date) }))
      .filter(event => Number.isFinite(event.time));
    const latestDated = datedEvents.sort((a, b) => a.time - b.time || a.index - b.index).at(-1);
    const currentStatuses = statusEvents.filter(event => event.current);
    const latestCurrent = currentStatuses
      .filter(event => Number.isFinite(eventTime(event.date)))
      .sort((a, b) => eventTime(a.date) - eventTime(b.date))
      .at(-1) || currentStatuses.at(-1);
    const latest = latestCurrent || latestDated;
    const bucket = latest ? misStatusBucket(latest.stage) : 'other';
    row[bucket]++;
  };

  for (const application of baseApplications) metricsForApplication(application);

  const rows = [...counts.values()]
    .filter(row => normalized(row.recruiter) !== 'unassigned' || row.cvShared > 0)
    .filter(row => !filters.recruiter || recruiterMatches(row.recruiter))
    .sort((a, b) => a.recruiter.localeCompare(b.recruiter));
  const summary = Object.fromEntries(metricNames.map(metric => [metric, rows.reduce((total, row) => total + row[metric], 0)]));
  const companies = [...new Set(applications
    .filter(application => application.company && application.role
      && application.shares.some(share => validMisShare(application, share))
      && recruiterMatches(misRecruiterName(
        application.shares.filter(share => validMisShare(application, share)).slice()
          .sort((a, b) => dateKey(a.sharedAt).localeCompare(dateKey(b.sharedAt)))[0],
        recruitersById, recruitersByName
      )))
    .map(application => application.company).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  const visibleIssues = dataIssues.filter(issue =>
    (!filters.company || normalized(issue.company) === normalized(filters.company))
    && recruiterMatches(issue.recruiter)
    && (!hasDateFilter(filters) || !issue.date || dateMatches(issue.date, filters))
  );
  const qualityCounts = {
    pastInterviewsWithoutCompletion: visibleIssues.filter(issue => issue.reason.startsWith('Interview date is in the past')).length,
    completedInterviewsWithoutDate: visibleIssues.filter(issue => issue.reason.startsWith('Interview is marked Completed')).length,
    undatedMilestones: visibleIssues.filter(issue => issue.reason.includes('no valid event date')).length,
    milestonesWithoutCvShare: visibleIssues.filter(issue => issue.reason.includes('has no matching CV share')).length,
    ambiguousCompanyStatuses: visibleIssues.filter(issue => issue.reason.includes('multiple') || issue.reason.includes('cannot be assigned safely')).length
  };
  const notes = [];
  if (qualityCounts.pastInterviewsWithoutCompletion) notes.push(`${qualityCounts.pastInterviewsWithoutCompletion} past interview(s) have no completion status.`);
  if (qualityCounts.completedInterviewsWithoutDate) notes.push(`${qualityCounts.completedInterviewsWithoutDate} completed interview(s) have no actual completion date; they still count as conducted when linked to a CV share.`);
  if (qualityCounts.undatedMilestones) notes.push(`${qualityCounts.undatedMilestones} status event(s) have no valid event date.`);
  if (qualityCounts.milestonesWithoutCvShare) notes.push(`${qualityCounts.milestonesWithoutCvShare} outcome/interview record(s) have no matching CV share and are excluded from MIS totals.`);
  if (qualityCounts.ambiguousCompanyStatuses) notes.push(`${qualityCounts.ambiguousCompanyStatuses} legacy status record(s) cannot be assigned safely to one application.`);
  if (hasDateFilter(filters) && visibleIssues.some(issue => !issue.date)) notes.push('Undated data issues remain visible because they cannot be scoped safely to a date filter.');
  return { filters, summary, rows, companies, dataIssues: visibleIssues, dataQuality: { ...qualityCounts, notes } };
}

module.exports = {
  buildRecruitmentMis: buildRecruitmentTracker, buildRecruitmentMisReport, buildRecruitmentTracker, filtersFrom, dateKey, calendarWeeks,
  cvTargetForDay, cvTargetsForRange, isRecruiterName
};
