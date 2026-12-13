'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const runFile = promisify(execFile);
const PDFParse = require('pdf-parse').PDFParse;
const mammoth = require('mammoth');
const WordExtractor = require('word-extractor');

const STATUSES = ['Shortlisted', 'Hold', 'Rejected', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'];
const SHORTLIST_STATUSES = ['Shortlisted', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'];
const DIMENSIONS = [
  'Skills',
  'Relevant domain experience',
  'Job responsibilities',
  'Relevant experience duration',
  'Education',
  'Location and availability',
  'CTC compatibility'
];
const DEFAULT_WEIGHTS = {
  Skills: 30,
  'Relevant domain experience': 25,
  'Job responsibilities': 20,
  'Relevant experience duration': 10,
  Education: 5,
  'Location and availability': 5,
  'CTC compatibility': 5
};
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 25;
const MAX_EXTRACTED_CHARS = 100000;

const text = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const candidateNameFromFilename = value => {
  const fileName = path.basename(text(value, 240));
  const stem = fileName.slice(0, -path.extname(fileName).length);
  const ignored = new Set(['candidate', 'copy', 'cv', 'curriculum', 'document', 'final', 'latest', 'new', 'profile', 'resume', 'updated', 'vitae']);
  const words = stem.split(/[ ._-]+/).filter(word => word && !ignored.has(word.toLowerCase()) && !/^(?:\d+|v\d+)$/i.test(word)).slice(0, 3);
  if (!words.length) return 'Not Mentioned';
  return words.map(word => word === word.toUpperCase()
    ? `${word[0]}${word.slice(1).toLowerCase()}`
    : `${word[0].toUpperCase()}${word.slice(1)}`).join(' ');
};
const validBase64 = value => typeof value === 'string' && value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value) && Buffer.from(value, 'base64').toString('base64') === value;
const extractedText = value => {
  const result = String(value || '').trim();
  if (result.length > MAX_EXTRACTED_CHARS) throw new Error(`Extracted text is over ${MAX_EXTRACTED_CHARS.toLocaleString()} characters. Split the file into smaller documents so no content is silently omitted.`);
  return result;
};
const list = (value, maxItems = 40, maxText = 300) => Array.isArray(value) ? [...new Set(value.map(item => text(item, maxText)).filter(Boolean))].slice(0, maxItems) : [];
const nowIso = () => new Date().toISOString();
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const normalizePhone = value => String(value || '').replace(/\D/g, '').slice(-10);
const privateEmail = value => {
  const email = text(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
};

function cleanRequirements(value = {}) {
  const rawWeights = value.weights && typeof value.weights === 'object' ? value.weights : {};
  const candidateWeights = Object.fromEntries(DIMENSIONS.map(name => [name, Math.max(0, Math.min(100, Number(rawWeights[name]) || 0))]));
  const weightSum = Object.values(candidateWeights).reduce((sum, item) => sum + item, 0);
  if (weightSum !== 100 && Object.keys(rawWeights).length > 0) {
    throw new Error('Custom matching weights must add up to 100%.');
  }
  const weights = weightSum === 100 ? candidateWeights : { ...DEFAULT_WEIGHTS };
  return {
    minExperience: text(value.minExperience, 100),
    location: text(value.location, 150),
    ctcBudget: text(value.ctcBudget, 100),
    education: list(value.education),
    skills: list(value.skills),
    preferredSkills: list(value.preferredSkills),
    industries: list(value.industries),
    responsibilities: list(value.responsibilities),
    tools: list(value.tools),
    certifications: list(value.certifications),
    mandatory: list(value.mandatory),
    weights
  };
}

function hashRequirements(requirements, jobDescription = '') {
  return crypto.createHash('sha256').update(JSON.stringify({ requirements: cleanRequirements(requirements), jobDescription: text(jobDescription, 100000) })).digest('hex');
}

function scoreCategory(total) {
  if (total >= 80) return 'Strong Match';
  if (total >= 60) return 'Moderate Match';
  if (total >= 40) return 'Weak Match';
  return 'Not Suitable';
}

const MONTH_MAP = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };

function parseMonthYear(token, isEnd = false) {
  const clean = String(token || '').trim().toLowerCase();
  if (!clean) return null;
  if (/(present|current|till\s*date|now|ongoing)/.test(clean)) {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth() + 1;
  }
  const m1 = clean.match(/([a-z]{3,9})[\s,'/-]*(\d{4})/);
  if (m1 && MONTH_MAP[m1[1]] !== undefined) return Number(m1[2]) * 12 + MONTH_MAP[m1[1]] + (isEnd ? 1 : 0);
  const m2 = clean.match(/(\d{1,2})[/-](\d{4})/);
  if (m2) {
    const mo = Math.max(1, Math.min(12, Number(m2[1]))) - 1;
    return Number(m2[2]) * 12 + mo + (isEnd ? 1 : 0);
  }
  const y = clean.match(/\b(19\d{2}|20\d{2})\b/);
  if (y) return Number(y[1]) * 12 + (isEnd ? 12 : 0);
  return null;
}

function mergeEmploymentMonths(history = []) {
  const intervals = [];
  for (const item of Array.isArray(history) ? history : []) {
    const dur = String(item?.duration || '');
    const parts = dur.split(/\s*(?:-|–|—|to)\s*/i);
    if (parts.length < 2) continue;
    const start = parseMonthYear(parts[0], false);
    const end = parseMonthYear(parts.slice(1).join(' '), true);
    if (start !== null && end !== null && end >= start && end - start <= 600) intervals.push([start, end]);
  }
  if (!intervals.length) return null;
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [intervals[0].slice()];
  for (let i = 1; i < intervals.length; i++) {
    const prev = merged[merged.length - 1];
    if (intervals[i][0] <= prev[1]) prev[1] = Math.max(prev[1], intervals[i][1]);
    else merged.push(intervals[i].slice());
  }
  const totalMonths = merged.reduce((sum, [s, e]) => sum + (e - s), 0);
  return { totalMonths, years: Number((totalMonths / 12).toFixed(1)), hadOverlaps: intervals.length > merged.length };
}

function verifyMatch(aiResult, rawRequirements, cvText, jobDescription) {
  if (!aiResult || typeof aiResult !== 'object' || !aiResult.profile || !aiResult.matching) {
    throw Object.assign(new Error('The AI response was incomplete and could not be verified.'), { status: 502 });
  }
  const requirements = cleanRequirements(rawRequirements);
  const cvNorm = normalize(cvText);
  const jobNorm = normalize(`${jobDescription || ''} ${JSON.stringify(requirements)}`);
  const inCv = value => {
    const n = normalize(value);
    if (!n || n.length < 2) return false;
    if (cvNorm.includes(n)) return true;
    const tokens = n.split(' ').filter(t => t.length >= 3);
    return tokens.length >= 2 && tokens.filter(t => cvNorm.includes(t)).length >= Math.ceil(tokens.length * 0.7);
  };
  const inJob = value => {
    const n = normalize(value);
    return n.length >= 2 && jobNorm.includes(n);
  };

  const rawDimensions = Array.isArray(aiResult.matching.dimensions) ? aiResult.matching.dimensions : [];
  const dimensions = DIMENSIONS.map(name => {
    const item = rawDimensions.find(row => String(row?.name || '').trim().toLowerCase() === name.toLowerCase());
    const rawScore = Number(item?.score);
    if (!item || !Number.isFinite(rawScore) || rawScore < 0 || rawScore > 100) {
      throw Object.assign(new Error(`The AI response did not contain a valid ${name} score. Retry the assessment.`), { status: 502 });
    }
    const evidence = text(item.evidence, 600);
    const evidenceVerified = Boolean(evidence && inCv(evidence));
    return {
      name,
      weight: requirements.weights[name],
      score: evidenceVerified ? Math.round(rawScore) : 0,
      evidence: evidenceVerified ? evidence : 'No supporting evidence found in the CV; this area receives 0 points.'
    };
  });
  const profile = aiResult.profile;
  const match = aiResult.matching;
  const sourced = (value, max = 300, fallback = 'Not Mentioned') => {
    const clean = text(value, max);
    if (!clean || clean.toUpperCase() === 'UNKNOWN' || clean.toLowerCase() === 'not mentioned') return fallback;
    return inCv(clean) ? clean : fallback;
  };
  const sourcedList = (value, maxItems = 40, maxText = 300) => list(value, maxItems, maxText).filter(inCv);

  const rawEmail = privateEmail(profile.email);
  const email = rawEmail && inCv(rawEmail) ? rawEmail : 'Not Mentioned';
  const rawPhone = text(profile.phone, 50);
  const phone = rawPhone && normalizePhone(rawPhone) && normalize(cvText).replace(/\D/g, '').includes(normalizePhone(rawPhone)) ? rawPhone : 'Not Mentioned';
  const history = Array.isArray(profile.employmentHistory) ? profile.employmentHistory.slice(0, 30).map(item => ({
    company: sourced(item.company, 200),
    designation: sourced(item.designation, 200),
    duration: sourced(item.duration, 120),
    industry: text(item.industry, 150).toUpperCase() === 'UNKNOWN' ? 'UNKNOWN' : sourced(item.industry, 150, 'UNKNOWN'),
    responsibilities: sourcedList(item.responsibilities, 10)
  })) : [];

  const mergedExp = mergeEmploymentMonths(history);
  const statedExp = sourced(profile.totalExperience, 100, 'UNKNOWN');
  const computedExp = mergedExp
    ? `${mergedExp.years} ${mergedExp.years === 1 ? 'year' : 'years'}${mergedExp.hadOverlaps ? ' (overlapping roles counted once)' : ''}`
    : 'UNKNOWN';
  const totalExpText = statedExp !== 'UNKNOWN'
    ? statedExp
    : computedExp;

  const reqBreakdown = Array.isArray(match.requirementBreakdown) ? match.requirementBreakdown.slice(0, 60).map(item => {
    const reqName = text(item?.requirement, 300);
    const ev = text(item?.cvEvidence, 500);
    const evidenced = Boolean(ev && ev.toUpperCase() !== 'UNKNOWN' && inCv(ev));
    const levelRaw = text(item?.matchLevel, 40);
    const matchLevel = ['Strong', 'Partial', 'None', 'UNKNOWN'].includes(levelRaw) ? levelRaw : (evidenced ? 'Partial' : 'None');
    const yrs = item?.relevantYears !== null && item?.relevantYears !== undefined && Number.isFinite(Number(item.relevantYears)) ? Math.max(0, Number(item.relevantYears)) : null;
    return {
      requirement: reqName || 'Requirement',
      category: text(item?.category, 80) || 'General',
      cvEvidence: evidenced ? ev : 'UNKNOWN',
      matchLevel: evidenced ? matchLevel : (matchLevel === 'UNKNOWN' ? 'UNKNOWN' : 'None'),
      relevantYears: evidenced ? yrs : null,
      missingInfo: text(item?.missingInfo, 300) || (evidenced ? 'None' : 'No supporting evidence found in CV'),
      reason: text(item?.reason, 500) || 'Evaluated against CV evidence.'
    };
  }).filter(item => item.requirement) : [];

  const mandatoryFromJob = requirements.mandatory.map(requirement => {
    const source = (match.mandatoryRequirements || []).find(item => String(item?.requirement || '').toLowerCase() === requirement.toLowerCase());
    const breakdownItem = reqBreakdown.find(item => item.requirement.toLowerCase() === requirement.toLowerCase());
    const quote = text(source?.evidence || breakdownItem?.cvEvidence, 500);
    const evidenced = quote && quote.toUpperCase() !== 'UNKNOWN' && inCv(quote);
    return { requirement, met: Boolean(source?.met && evidenced), evidence: evidenced ? quote : 'Not evidenced in CV' };
  });
  const mandatoryMet = mandatoryFromJob.every(item => item.met);

  const skillsIn = match.skillsAnalysis && typeof match.skillsAnalysis === 'object' ? match.skillsAnalysis : {};
  const verifiedSkillRows = (rows) => Array.isArray(rows) ? rows.slice(0, 40).map(row => {
    const skill = text(row?.skill, 150);
    const ev = text(row?.evidence, 400);
    const quoteVerified = Boolean(ev && inCv(ev));
    const skillMentioned = inCv(skill);
    return skill ? {
      skill,
      required: row?.required !== false,
      practicalExperience: Boolean(row?.practicalExperience && quoteVerified),
      keywordOnly: Boolean(skillMentioned && (!row?.practicalExperience || !quoteVerified)),
      evidence: quoteVerified ? ev : skillMentioned ? `Keyword mention only: ${skill}` : 'Not evidenced in CV',
      years: Number.isFinite(Number(row?.years)) ? Math.max(0, Number(row.years)) : null
    } : null;
  }).filter(Boolean) : [];

  const practicalSkills = verifiedSkillRows(skillsIn.practicalSkills);
  const keywordOnlySkills = verifiedSkillRows(skillsIn.keywordOnlySkills);
  const mandatorySkills = verifiedSkillRows(skillsIn.mandatorySkills);
  const preferredSkills = verifiedSkillRows(skillsIn.preferredSkills);

  const evidenceMatchedNames = new Set([
    ...practicalSkills.filter(s => s.practicalExperience && s.evidence !== 'Not evidenced in CV').map(s => normalize(s.skill)),
    ...mandatorySkills.filter(s => s.practicalExperience && s.evidence !== 'Not evidenced in CV').map(s => normalize(s.skill)),
    ...reqBreakdown.filter(r => r.matchLevel === 'Strong' || r.matchLevel === 'Partial').map(r => normalize(r.requirement))
  ]);

  const skillRequirements = [...requirements.skills, ...requirements.preferredSkills];
  const matchedSkills = skillRequirements.length
    ? skillRequirements.filter(skill => evidenceMatchedNames.has(normalize(skill)))
    : list(match.matchedSkills).filter(skill => evidenceMatchedNames.has(normalize(skill)) && (inJob(skill) || inCv(skill)));
  const missingSkills = skillRequirements.length
    ? skillRequirements.filter(skill => !matchedSkills.some(m => normalize(m) === normalize(skill)))
    : list(match.missingSkills).filter(skill => inJob(skill) && !inCv(skill));
  const missingRequiredSkills = requirements.skills.filter(skill => !matchedSkills.some(m => normalize(m) === normalize(skill)));
  const missingPreferredSkills = requirements.preferredSkills.filter(skill => !matchedSkills.some(m => normalize(m) === normalize(skill)));

  if (skillRequirements.length) {
    const matchedRequired = requirements.skills.filter(skill => matchedSkills.some(m => normalize(m) === normalize(skill))).length;
    const matchedPreferred = requirements.preferredSkills.filter(skill => matchedSkills.some(m => normalize(m) === normalize(skill))).length;
    const requiredWeight = requirements.skills.length ? 0.8 : 0;
    const preferredWeight = requirements.preferredSkills.length ? 0.2 : 0;
    const activeWeight = requiredWeight + preferredWeight;
    const supportedCoverage = Math.round(100 * (
      (requirements.skills.length ? requiredWeight * matchedRequired / requirements.skills.length : 0) +
      (requirements.preferredSkills.length ? preferredWeight * matchedPreferred / requirements.preferredSkills.length : 0)
    ) / activeWeight);
    const skillDimension = dimensions.find(item => item.name === 'Skills');
    if (skillDimension && supportedCoverage < skillDimension.score) {
      skillDimension.score = supportedCoverage;
      skillDimension.evidence = supportedCoverage
        ? `${matchedRequired} of ${requirements.skills.length} required and ${matchedPreferred} of ${requirements.preferredSkills.length} preferred skills have verified practical CV evidence.`
        : 'No required or preferred skills had verifiable practical evidence in the CV; this area receives 0 points.';
    }
  }
  const total = Math.round(dimensions.reduce((sum, item) => sum + item.weight * item.score, 0) / 100);

const domainIn = match.domainAnalysis && typeof match.domainAnalysis === 'object' ? match.domainAnalysis : {};
  const rawRelevantDomainExperience = text(domainIn.relevantDomainExperience, 500);
  const relevantDomainExperience = rawRelevantDomainExperience && inCv(rawRelevantDomainExperience) ? rawRelevantDomainExperience : 'UNKNOWN';
  const citedDomainYears = relevantDomainExperience.match(/(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i);
  const requestedDomainYears = Number(domainIn.totalRelevantDomainYears);
  const totalRelevantDomainYears = citedDomainYears && Number.isFinite(requestedDomainYears) && Number(citedDomainYears[1]) === requestedDomainYears ? requestedDomainYears : null;
  const totalRelevantDomainExperience = totalRelevantDomainYears !== null
    ? `${totalRelevantDomainYears} year${totalRelevantDomainYears !== 1 ? 's' : ''} ${relevantDomainExperience.replace(/^.*?(\d+).*/, '').trim() || 'of relevant domain experience'}`
    : (inCv(domainIn.totalRelevantDomainExperience) ? text(domainIn.totalRelevantDomainExperience, 500) : 'UNKNOWN');
  const domainAnalysis = {
    previousIndustries: list(domainIn.previousIndustries, 20).filter(ind => ind.toUpperCase() === 'UNKNOWN' || inCv(ind)),
    companyDomains: Array.isArray(domainIn.companyDomains) ? domainIn.companyDomains.slice(0, 25).map(item => ({
      company: sourced(item?.company, 200, 'UNKNOWN'),
      domain: text(item?.domain, 150).toUpperCase() === 'UNKNOWN' ? 'UNKNOWN' : (inCv(item?.evidence) ? text(item?.domain, 150) : 'UNKNOWN'),
      evidence: inCv(item?.evidence) ? text(item?.evidence, 400) : 'UNKNOWN',
      relevantToJd: Boolean(item?.relevantToJd && inCv(item?.evidence))
    })) : [],
    relevantDomainExperience,
    totalRelevantDomainYears,
    totalRelevantDomainExperience,
    transferableExperience: list(domainIn.transferableExperience, 15).filter(item => inCv(item) || inJob(item)),
    missingDomainRequirements: list(domainIn.missingDomainRequirements, 15)
  };
  if (!domainAnalysis.previousIndustries.length) domainAnalysis.previousIndustries = ['UNKNOWN'];

  const strengths = list(match.strengths, 12).filter(item => inCv(item) || inJob(item));
  const gaps = list(match.gaps || match.weaknesses, 12).filter(item => inCv(item) || inJob(item));
  const experienceGap = text(match.experienceGap, 500);

  return {
    profile: {
      ...profile,
      name: sourced(profile.name, 200),
      phone,
      email,
      location: sourced(profile.location, 200, 'UNKNOWN'),
      currentCompany: sourced(profile.currentCompany, 200),
      designation: sourced(profile.designation, 200),
      totalExperience: totalExpText,
      relevantExperience: sourced(profile.relevantExperience, 100, 'UNKNOWN'),
      noticePeriod: sourced(profile.noticePeriod, 100, 'UNKNOWN'),
      currentCtc: sourced(profile.currentCtc, 100, 'UNKNOWN'),
      expectedCtc: sourced(profile.expectedCtc, 100, 'UNKNOWN'),
      skills: sourcedList(profile.skills),
      industries: sourcedList(profile.industries),
      education: sourcedList(profile.education),
      employmentHistory: history,
      certifications: sourcedList(profile.certifications),
      tools: sourcedList(profile.tools),
      responsibilities: sourcedList(profile.responsibilities),
      achievements: sourcedList(profile.achievements),
      evidence: Array.isArray(profile.evidence) ? profile.evidence.slice(0, 60).map(item => ({ field: text(item.field, 100), quote: text(item.quote, 500) })).filter(item => item.quote && inCv(item.quote)) : []
    },
    matching: {
      total,
      category: scoreCategory(total),
      mandatoryMet,
      dimensions,
      matchedSkills,
      missingSkills,
      skillsAnalysis: {
        mandatorySkills, preferredSkills, practicalSkills, keywordOnlySkills,
        mandatoryMatched: requirements.skills.filter(skill => !missingRequiredSkills.includes(skill)),
        mandatoryMissing: missingRequiredSkills,
        preferredMatched: requirements.preferredSkills.filter(skill => !missingPreferredSkills.includes(skill)),
        preferredMissing: missingPreferredSkills,
        keywordOnlyMentions: keywordOnlySkills.map(item => item.skill)
      },
      domainAnalysis,
      requirementBreakdown: reqBreakdown,
      relevantExperience: inCv(match.relevantExperience) ? text(match.relevantExperience, 500) : (domainAnalysis.relevantDomainExperience || 'UNKNOWN'),
      experienceGap: experienceGap && (inCv(experienceGap) || inJob(experienceGap)) ? experienceGap : 'UNKNOWN',
      educationMatch: inCv(match.educationMatch) || inJob(match.educationMatch) ? text(match.educationMatch, 500) : 'UNKNOWN',
      industryMatch: inCv(match.industryMatch) || inJob(match.industryMatch) ? text(match.industryMatch, 500) : 'UNKNOWN',
      locationAvailabilityMatch: inCv(match.locationAvailabilityMatch) || inJob(match.locationAvailabilityMatch) ? text(match.locationAvailabilityMatch, 400) : 'UNKNOWN',
      ctcMatch: inCv(match.ctcMatch) || inJob(match.ctcMatch) ? text(match.ctcMatch, 400) : 'UNKNOWN',
      mandatoryRequirements: mandatoryFromJob,
      strengths,
      gaps,
      weaknesses: gaps,
      verifyInInterview: list(match.verifyInInterview, 12),
      recommendations: list(match.recommendations, 10),
      recommendation: text(match.recommendation, 1000) || 'Review the cited evidence with the candidate.',
      assessedAt: nowIso()
    }
  };
}
async function extractFile(file) {
  const name = path.basename(text(file.name, 240));
  const extension = path.extname(name).toLowerCase();
  const allowed = ['.pdf', '.doc', '.docx', '.txt', '.md', '.html'];
  if (!allowed.includes(extension)) throw new Error('Unsupported file type. Upload PDF, DOC, DOCX, TXT, MD or HTML.');
  if (!validBase64(file.data)) throw new Error('The uploaded file data is invalid.');
  const buffer = Buffer.from(file.data, 'base64');
  if (!buffer.length || buffer.length > MAX_FILE_BYTES) throw new Error('Each file must be between 1 byte and 10 MB.');
  if (file.data.length > Math.ceil(MAX_FILE_BYTES * 4 / 3) + 8) throw new Error('Each file must be 10 MB or smaller.');

  if (extension === '.pdf') {
    const parser = new PDFParse({ data: buffer });
    let result;
    try { result = await parser.getText(); }
    finally { await parser.destroy(); }
    let extracted = String(result?.text || '').trim();
    if (extracted.replace(/\s/g, '').length < 20) extracted = await runPdfOcr(buffer);
    if (!extracted.trim()) throw new Error('No readable text was found. This may be a scanned PDF; configure pdftoppm and tesseract for OCR or upload an OCR-processed copy.');
    return extractedText(extracted);
  }
  if (extension === '.docx') {
    const result = await mammoth.extractRawText({ buffer });
    return extractedText(result.value);
  }
  if (extension === '.doc') {
    const extractor = new WordExtractor();
    const document = await extractor.extract(buffer);
    return extractedText(document.getBody());
  }
  let result = buffer.toString('utf8');
  if (extension === '.html') result = result.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return extractedText(result);
}

async function runPdfOcr(buffer) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recruitiq-ocr-'));
  try {
    const input = path.join(directory, 'upload.pdf');
    const prefix = path.join(directory, 'page');
    await fs.writeFile(input, buffer, { mode: 0o600 });
    await runFile(process.env.PDFTOPPM_CMD || 'pdftoppm', ['-r', '160', '-png', input, prefix], { timeout: 120000, maxBuffer: 1024 * 1024 });
    const pages = (await fs.readdir(directory)).filter(name => /^page-\d+\.png$/i.test(name)).sort();
    const outputs = [];
    for (const page of pages) {
      const { stdout } = await runFile(process.env.TESSERACT_CMD || 'tesseract', [path.join(directory, page), 'stdout', '-l', process.env.OCR_LANG || 'eng'], { timeout: 30000, maxBuffer: 1024 * 1024 });
      outputs.push(stdout);
    }
    return extractedText(outputs.join('\n'));
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw new Error('OCR could not read this scanned PDF. Check the pdftoppm/tesseract installation and try again.');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function mount(app, ctx) {
  const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(error => {
    if (!res.headersSent && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    return next(error);
  });
  const loadFresh = collections => typeof ctx.loadFresh === 'function'
    ? ctx.loadFresh(collections)
    : Promise.resolve(ctx.load(collections));
  const saveWithRetry = async mutate => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const db = await loadFresh();
        const result = mutate(db);
        if (result === null) return null;
        ctx.save(db);
        await ctx.flush();
        return result;
      } catch (error) {
        if (error.code !== 'CRM_CONCURRENT_UPDATE' || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
      }
    }
    throw new Error('Could not save the job description after repeated concurrent updates.');
  };
  const uploadQueue = [];
  let activeWorkers = 0;
  const runUploadQueue = () => {
    while (activeWorkers < 2 && uploadQueue.length) {
      const id = uploadQueue.shift();
      activeWorkers++;
      processUpload(id).catch(error => console.error(`RecruitIQ upload worker failed (${id}):`, error.message)).finally(() => {
        activeWorkers--;
        runUploadQueue();
      });
    }
  };
  const enqueueUpload = id => { uploadQueue.push(id); runUploadQueue(); };
  const byId = (rows, id) => rows.find(item => item.id === id);
  const sanitizeCandidate = candidate => {
    const { cvText, ...publicRecord } = candidate;
    return { ...publicRecord, hasCv: Boolean(cvText) };
  };
  const jobMatch = (db, jobId, candidateId) => db.recruitIqMatches.find(item => item.jobId === jobId && item.candidateId === candidateId);
  const dashboard = db => {
    const matches = db.recruitIqMatches;
    const candidates = db.recruitIqCandidates;
    const processing = db.recruitIqProcessingJobs;
    const activeJobs = db.recruitIqJobs.filter(job => job.status === 'Active');
    const statusCount = status => candidates.filter(candidate => candidate.status === status).length;
    const matchCategories = matches.reduce((out, match) => { out[match.category] = (out[match.category] || 0) + 1; return out; }, {});
    const byJob = db.recruitIqJobs.map(job => ({
      id: job.id, title: job.title,
      candidates: matches.filter(match => match.jobId === job.id).length,
      excellent: matches.filter(match => match.jobId === job.id && match.category === 'Excellent Match').length,
      shortlisted: matches.filter(match => match.jobId === job.id && ['Shortlisted', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'].includes(byId(candidates, match.candidateId)?.status)).length
    }));
    return {
      totalJobs: db.recruitIqJobs.length, activeJobs: activeJobs.length,
      totalCVs: processing.length, processedCVs: processing.filter(item => item.status === 'processed').length,
      failedProcessing: processing.filter(item => item.status === 'failed').length,
      excellentMatches: matches.filter(match => match.category === 'Excellent Match').length,
      goodMatches: matches.filter(match => match.category === 'Good Match').length,
      shortlisted: candidates.filter(candidate => SHORTLIST_STATUSES.includes(candidate.status)).length,
      interviewsScheduled: statusCount('Interview Scheduled'),
      selected: statusCount('Selected'),
      distribution: matchCategories, jobs: byJob,
      funnel: STATUSES.map(status => ({ status, count: statusCount(status) }))
    };
  };

  async function createAssessment(cvText, job, candidateName = '', options = {}) {
    const hash = crypto.createHash('sha256').update(cvText.trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex');
    const reqHash = hashRequirements(job.requirements, job.description);
    const evaluationKey = crypto.createHash('sha256').update(`${hash}::${reqHash}::recruitiq-gemini-3.8-v3`).digest('hex');
    const dbInitial = ctx.load();

    if (!options.force) {
      const existingCandidate = dbInitial.recruitIqCandidates.find(item => (item.cvHashes || []).includes(hash));
      if (existingCandidate) {
        const cachedMatch = jobMatch(dbInitial, job.id, existingCandidate.id);
        if (cachedMatch && cachedMatch.evaluationKey === evaluationKey) {
          return { candidate: sanitizeCandidate(existingCandidate), match: cachedMatch, cached: true };
        }
      }
    }

    const analysis = await ctx.analyze(ctx.aiContext, { cvText, jobDescription: job.description, requirements: job.requirements });
    const verified = verifyMatch(analysis, job.requirements, cvText, job.description);
    const p = verified.profile;
    if (candidateName && p.name === 'Not Mentioned') p.name = candidateName;
    const db = ctx.load();
    const email = p.email !== 'Not Mentioned' ? privateEmail(p.email) : '';
    const phone = p.phone !== 'Not Mentioned' ? normalizePhone(p.phone) : '';
    const linkedTalentCandidate = email ? db.candidates.find(item => String(item.email || '').trim().toLowerCase() === email) : null;
    let candidate = db.recruitIqCandidates.find(item => (email && item.email === email) || (phone && normalizePhone(item.phone) === phone) || (item.cvHashes || []).includes(hash));
    const timestamp = ctx.now();
    if (candidate) {
      candidate.cvHashes = [...new Set([...(candidate.cvHashes || []), hash])];
      if (!candidate.originalCvText) candidate.originalCvText = candidate.cvText || cvText;
      if (!candidate.originalProfile) candidate.originalProfile = candidate.profile || p;
      candidate.cvText = cvText;
      candidate.profile = { ...candidate.profile, ...p };
      if (p.name !== 'Not Mentioned') candidate.name = p.name;
      if (linkedTalentCandidate) candidate.talentCandidateId = linkedTalentCandidate.id;
      candidate.updatedAt = timestamp;
      candidate.history = [...(candidate.history || []), { type: 'CV updated', at: timestamp, jobId: job.id }].slice(-100);
    } else {
      candidate = {
        id: crypto.randomUUID(), createdAt: timestamp, updatedAt: timestamp, status: 'Hold',
        profile: p, originalProfile: p, name: p.name !== 'Not Mentioned' ? p.name : candidateName || 'Not Mentioned',
        talentCandidateId: linkedTalentCandidate?.id || '',
        email, phone, cvText, originalCvText: cvText, cvHashes: [hash], recruiter: '', comments: '', interviewNotes: '', rejectionReason: '', followUpDate: '', history: []
      };
      db.recruitIqCandidates.push(candidate);
    }
    let match = jobMatch(db, job.id, candidate.id);
    const matchData = {
      jobId: job.id, candidateId: candidate.id, evaluationKey, evaluatedAt: verified.matching.assessedAt,
      total: verified.matching.total,
      category: verified.matching.category, mandatoryMet: verified.matching.mandatoryMet,
      matchedSkills: verified.matching.matchedSkills, missingSkills: verified.matching.missingSkills,
      skillsAnalysis: verified.matching.skillsAnalysis,
      domainAnalysis: verified.matching.domainAnalysis,
      requirementBreakdown: verified.matching.requirementBreakdown,
      dimensions: verified.matching.dimensions, relevantExperience: verified.matching.relevantExperience,
      experienceGap: verified.matching.experienceGap, educationMatch: verified.matching.educationMatch,
      industryMatch: verified.matching.industryMatch,
      locationAvailabilityMatch: verified.matching.locationAvailabilityMatch,
      ctcMatch: verified.matching.ctcMatch,
      mandatoryRequirements: verified.matching.mandatoryRequirements,
      strengths: verified.matching.strengths, gaps: verified.matching.gaps, weaknesses: verified.matching.weaknesses,
      verifyInInterview: verified.matching.verifyInInterview,
      recommendations: verified.matching.recommendations, recommendation: verified.matching.recommendation,
      updatedAt: timestamp
    };
    if (match) Object.assign(match, matchData);
    else { match = { id: crypto.randomUUID(), createdAt: timestamp, ...matchData }; db.recruitIqMatches.push(match); }
    candidate.history = [...candidate.history, { type: `Matched to ${job.title}`, at: timestamp, jobId: job.id, matchId: match.id }].slice(-100);
    ctx.save(db);
    await ctx.flush();
    return { candidate: sanitizeCandidate(candidate), match, cached: false };
  }

  async function processUpload(processingId) {
    const db = ctx.load();
    const record = byId(db.recruitIqProcessingJobs, processingId);
    if (!record || record.status !== 'queued') return;
    record.status = 'processing';
    record.updatedAt = ctx.now();
    ctx.save(db);
    await ctx.flush();
    try {
      const current = ctx.load();
      const currentRecord = byId(current.recruitIqProcessingJobs, processingId);
      const job = currentRecord.jobId ? byId(current.recruitIqJobs, currentRecord.jobId) : null;
      if (currentRecord.jobId && (!job || job.status !== 'Active')) throw new Error('The selected job is no longer active.');
      const cvText = await extractFile({ name: currentRecord.fileName, data: currentRecord.fileData });
      currentRecord.fileData = '';
      if (cvText.trim().length < 80) throw new Error('Not enough readable CV text was extracted (at least 80 characters are required).');
      const hash = crypto.createHash('sha256').update(cvText.trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex');
      const candidateName = candidateNameFromFilename(currentRecord.fileName);
      let candidate = current.recruitIqCandidates.find(item => (item.cvHashes || []).includes(hash));
      if (!candidate) {
        const timestamp = ctx.now();
        candidate = {
          id: crypto.randomUUID(), createdAt: timestamp, updatedAt: timestamp, status: 'Hold',
          name: candidateName, profile: { name: candidateName, location: 'Not Mentioned', totalExperience: 'Not Mentioned', relevantExperience: 'Not Mentioned', skills: [], education: [] },
          email: '', phone: '', cvText, originalCvText: cvText, cvHashes: [hash], recruiter: '', comments: '', interviewNotes: '', rejectionReason: '', followUpDate: '',
          history: [{ type: 'CV uploaded', at: timestamp }]
        };
        current.recruitIqCandidates.push(candidate);
      } else {
        candidate.cvText = cvText;
        candidate.cvHashes = [...new Set([...(candidate.cvHashes || []), hash])];
        candidate.updatedAt = ctx.now();
        candidate.history = [...(candidate.history || []), { type: 'CV re-uploaded', at: candidate.updatedAt }].slice(-100);
      }
      currentRecord.status = 'processed';
      currentRecord.candidateId = candidate.id;
      currentRecord.matchId = '';
      currentRecord.updatedAt = ctx.now();
      currentRecord.error = '';
      ctx.save(current);
      await ctx.flush();
    } catch (error) {
      const latest = ctx.load(), latestRecord = byId(latest.recruitIqProcessingJobs, processingId);
      if (!latestRecord) throw error;
      latestRecord.status = 'failed';
      latestRecord.error = text(error.message, 500) || 'Processing failed.';
      latestRecord.updatedAt = ctx.now();
      ctx.save(latest);
      await ctx.flush();
      console.error(`RecruitIQ CV processing failed (${processingId}):`, error.message);
    }
  }

  const pendingUploads = ctx.load();
  let resumedUploads = false;
  for (const record of pendingUploads.recruitIqProcessingJobs) {
    if (record.status === 'processing') {
      record.status = 'queued';
      record.error = 'Processing resumed after a server restart.';
      record.updatedAt = ctx.now();
      resumedUploads = true;
    }
  }
  if (resumedUploads) ctx.save(pendingUploads);
  for (const record of pendingUploads.recruitIqProcessingJobs) {
    if (record.status === 'queued' && record.fileData) enqueueUpload(record.id);
  }

  app.get('/api/recruit-iq', (req, res) => {
    const view = String(req.query.view || 'all');
    const collections = view === 'dashboard'
      ? ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs']
      : view === 'jobs'
        ? ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches']
        : view === 'uploads'
          ? ['recruitIqJobs', 'recruitIqMatches', 'recruitIqProcessingJobs']
          : view === 'reports'
            ? ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches']
            : view === 'matches'
              ? ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs']
            : ['candidates', 'shortlisted'].includes(view)
              ? ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches']
            : ['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches', 'recruitIqProcessingJobs'];
    const db = ctx.load(collections);
    const jobs = () => db.recruitIqJobs.map(job => ({ ...job, candidates: db.recruitIqMatches.filter(match => match.jobId === job.id).length })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (view === 'dashboard') return res.json({ dashboard: dashboard(db) });
    if (view === 'jobs') return res.json({ jobs: jobs(), candidates: db.recruitIqCandidates.map(sanitizeCandidate), matches: db.recruitIqMatches.slice().sort((a, b) => b.total - a.total) });
    if (view === 'uploads') return res.json({ jobs: jobs(), processing: db.recruitIqProcessingJobs.map(({ fileData, ...record }) => record).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
    if (view === 'reports') return res.json({ jobs: jobs(), candidates: db.recruitIqCandidates.map(sanitizeCandidate) });
    if (['candidates', 'matches', 'shortlisted'].includes(view)) return res.json({
      jobs: jobs(), candidates: db.recruitIqCandidates.map(sanitizeCandidate),
      matches: db.recruitIqMatches.slice().sort((a, b) => b.total - a.total),
      ...(view === 'matches' ? { processing: db.recruitIqProcessingJobs.map(({ fileData, ...record }) => record).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) } : {})
    });
    res.json({
      dashboard: dashboard(db), jobs: jobs(), candidates: db.recruitIqCandidates.map(sanitizeCandidate),
      matches: db.recruitIqMatches.slice().sort((a, b) => b.total - a.total),
      processing: db.recruitIqProcessingJobs.map(({ fileData, ...record }) => record).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    });
  });

  app.get('/api/recruit-iq/ai-status', (req, res) => {
    const settings = ctx.load(['settings']).settings.ai || {};
    const requested = process.env.AI_PROVIDER || settings.provider || 'gemini';
    const provider = requested === 'groq' ? 'gemini' : (requested === 'gemini' || requested === 'openai-compatible' ? requested : 'gemini');
    const envKey = provider === 'gemini' ? (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) : process.env.AI_API_KEY;
    const configured = Boolean(envKey || settings.apiKey);
    res.json({ configured, provider, model: provider === 'gemini' ? 'gemini-3.8-flash' : (process.env.AI_MODEL || settings.model || '') });
  });
  app.get('/api/recruit-iq/jobs', (req, res) => {
    const db = ctx.load(['recruitIqJobs', 'recruitIqMatches']);
    res.json(db.recruitIqJobs.map(job => ({ ...job, candidates: db.recruitIqMatches.filter(match => match.jobId === job.id).length })));
  });
  app.post('/api/recruit-iq/jobs/extract', wrap(async (req, res) => {
    const description = text(req.body?.description, 100000);
    if (description.length < 50) return res.status(400).json({ error: 'Enter at least 50 characters of job description.' });
    const extracted = await ctx.extractJob(ctx.aiContext, description);
    res.json(extracted);
  }));
  app.post('/api/recruit-iq/jobs/read-document', wrap(async (req, res) => {
    let description;
    try { description = await extractFile({ name: req.body?.name, data: req.body?.data }); }
    catch (error) { error.status ||= 400; throw error; }
    if (description.trim().length < 50) return res.status(400).json({ error: 'At least 50 characters of readable job-description text are required.' });
    res.json({ description });
  }));
  app.post('/api/recruit-iq/jobs', wrap(async (req, res) => {
    const title = text(req.body?.title, 200);
    const description = text(req.body?.description, 100000);
    if (!title || description.length < 50) return res.status(400).json({ error: 'Job title and at least 50 characters of job description are required.' });
    let requirements;
    try { requirements = cleanRequirements(req.body?.requirements); }
    catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
    const timestamp = ctx.now();
    const job = await saveWithRetry(db => {
      const record = {
        id: crypto.randomUUID(), title, description, requirements,
        status: req.body?.status === 'Closed' ? 'Closed' : 'Active',
        createdAt: timestamp, updatedAt: timestamp
      };
      db.recruitIqJobs.push(record);
      return record;
    });
    res.json(job);
  }));
  app.put('/api/recruit-iq/jobs/:id', wrap(async (req, res) => {
    if (req.body?.status !== undefined && !['Active', 'Closed'].includes(req.body.status)) return res.status(400).json({ error: 'Job status must be Active or Closed.' });
    let requirements;
    if (req.body?.requirements !== undefined) {
      try { requirements = cleanRequirements(req.body.requirements); }
      catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
    }
    const job = await saveWithRetry(db => {
      const job = byId(db.recruitIqJobs, req.params.id);
      if (!job) return null;
      if (req.body?.title !== undefined) job.title = text(req.body.title, 200);
      if (req.body?.description !== undefined) job.description = text(req.body.description, 100000);
      if (!job.title || job.description.length < 50) {
        const error = new Error('Job title and at least 50 characters of job description are required.');
        error.status = 400;
        throw error;
      }
      if (requirements !== undefined) job.requirements = requirements;
      if (req.body?.status) job.status = req.body.status;
      job.updatedAt = ctx.now();
      return job;
    });
    if (!job) return res.status(404).json({ error: 'Job not found.' });
    res.json(job);
  }));
  app.post('/api/recruit-iq/jobs/bulk-delete', (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 1,000 job openings.' });
    const selected = new Set(ids), db = ctx.load(), before = db.recruitIqJobs.length;
    db.recruitIqJobs = db.recruitIqJobs.filter(job => !selected.has(job.id));
    const deleted = before - db.recruitIqJobs.length;
    if (deleted) ctx.save(db);
    res.json({ deleted });
  });
  app.post('/api/recruit-iq/jobs/:id/match/:candidateId', wrap(async (req, res) => {
    const db = ctx.load(), job = byId(db.recruitIqJobs, req.params.id), candidate = byId(db.recruitIqCandidates, req.params.candidateId);
    if (!job || !candidate) return res.status(404).json({ error: 'Job or candidate not found.' });
    if (req.body?.cvText && typeof req.body.cvText === 'string') {
      const cleanCv = req.body.cvText.slice(0, MAX_EXTRACTED_CHARS).trim();
      if (cleanCv) {
        candidate.cvText = cleanCv;
        const hash = crypto.createHash('sha256').update(cleanCv.replace(/\s+/g, ' ').toLowerCase()).digest('hex');
        candidate.cvHashes = [...new Set([...(candidate.cvHashes || []), hash])];
      }
    }
    if (!candidate.cvText) return res.status(400).json({ error: 'This candidate does not have CV text available to assess. Provide or paste their resume text to run AI matching.' });
    const result = await createAssessment(candidate.cvText, job, candidate.name, { force: Boolean(req.body?.force || req.body?.rerun) });
    res.json(result);
  }));
  app.post('/api/recruit-iq/matches/:id/rerun', wrap(async (req, res) => {
    const db = ctx.load(), match = byId(db.recruitIqMatches, req.params.id);
    if (!match) return res.status(404).json({ error: 'Match record not found.' });
    const job = byId(db.recruitIqJobs, match.jobId), candidate = byId(db.recruitIqCandidates, match.candidateId);
    if (!job || !candidate) return res.status(404).json({ error: 'Job or candidate not found.' });
    if (!candidate.cvText) return res.status(400).json({ error: 'Original CV text is unavailable for this candidate.' });
    const result = await createAssessment(candidate.cvText, job, candidate.name, { force: true });
    res.json(result);
  }));

  app.get('/api/recruit-iq/uploads', (req, res) => {
    const db = ctx.load(['recruitIqProcessingJobs']);
    res.json(db.recruitIqProcessingJobs.map(({ fileData, ...record }) => record).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  });
  app.post('/api/recruit-iq/uploads', (req, res) => {
    const files = req.body?.files, jobId = text(req.body?.jobId, 100);
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) return res.status(400).json({ error: `Upload between 1 and ${MAX_FILES} CV files at a time.` });
    const totalBytes = files.reduce((total, file) => total + (typeof file?.data === 'string' ? Buffer.byteLength(file.data, 'base64') : 0), 0);
    if (totalBytes > MAX_BATCH_BYTES) return res.status(413).json({ error: 'Keep each upload batch at or below 20 MB total. Split larger batches into smaller uploads.' });
    const db = ctx.load(), job = jobId ? byId(db.recruitIqJobs, jobId) : null;
    if (jobId && (!job || job.status !== 'Active')) return res.status(400).json({ error: 'Select an active job or leave the job field blank to save CVs for later matching.' });
    const created = [];
    for (const file of files) {
      const name = path.basename(text(file?.name, 240));
      const extension = path.extname(name).toLowerCase();
      const allowed = ['.pdf', '.doc', '.docx', '.txt', '.md', '.html'];
      const data = typeof file?.data === 'string' ? file.data : '';
      const size = Buffer.byteLength(data, 'base64');
      const invalid = !name || !allowed.includes(extension) || !validBase64(data) || size > MAX_FILE_BYTES;
      const record = {
        id: crypto.randomUUID(), jobId, fileName: name || 'unnamed file',
        fileData: invalid ? '' : data, fileHash: data ? crypto.createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex') : '',
        status: invalid ? 'failed' : 'queued', error: invalid ? 'Choose PDF, DOC, DOCX, TXT, MD or HTML files up to 10 MB.' : '',
        candidateId: '', matchId: '', createdAt: ctx.now(), updatedAt: ctx.now()
      };
      db.recruitIqProcessingJobs.push(record);
      created.push(record);
    }
    ctx.save(db);
    for (const item of created) if (item.status === 'queued') enqueueUpload(item.id);
    res.status(202).json(created.map(({ fileData, ...record }) => record));
  });
  app.post('/api/recruit-iq/uploads/:id/retry', (req, res) => {
    const db = ctx.load(), record = byId(db.recruitIqProcessingJobs, req.params.id);
    if (!record) return res.status(404).json({ error: 'Upload record not found.' });
    if (record.status !== 'failed') return res.status(409).json({ error: 'Only failed uploads can be retried.' });
    if (!record.fileData) return res.status(409).json({ error: 'The original file is not available. Upload the CV again.' });
    record.status = 'queued';
    record.error = '';
    record.updatedAt = ctx.now();
    ctx.save(db);
    enqueueUpload(record.id);
    const { fileData, ...safeRecord } = record;
    res.status(202).json(safeRecord);
  });

  app.post('/api/recruit-iq/candidates', (req, res) => {
    const name = text(req.body?.name, 200);
    if (!name) return res.status(400).json({ error: 'Candidate name is required.' });
    const email = privateEmail(req.body?.email), phone = normalizePhone(req.body?.phone);
    if (req.body?.email && !email) return res.status(400).json({ error: 'Candidate email is not valid.' });
    const db = ctx.load();
    const existing = db.recruitIqCandidates.find(item => (email && item.email === email) || (phone && normalizePhone(item.phone) === phone));
    if (existing) return res.status(409).json({ error: 'A candidate with this email or phone already exists.', candidate: sanitizeCandidate(existing) });
    const timestamp = ctx.now();
    const cvText = typeof req.body?.cvText === 'string' ? req.body.cvText.slice(0, MAX_EXTRACTED_CHARS).trim() : '';
    const hash = cvText ? crypto.createHash('sha256').update(cvText.trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex') : '';
    const candidate = {
      id: crypto.randomUUID(), createdAt: timestamp, updatedAt: timestamp, name, email, phone,
      talentCandidateId: email ? db.candidates.find(item => String(item.email || '').trim().toLowerCase() === email)?.id || '' : '',
      profile: { name, email: email || 'Not Mentioned', phone: phone || 'Not Mentioned' },
      status: 'Hold', recruiter: text(req.body?.recruiter, 200), comments: '', interviewNotes: '', rejectionReason: '', followUpDate: '',
      history: [{ type: 'Candidate added manually', at: timestamp }], cvText, cvHashes: hash ? [hash] : []
    };
    db.recruitIqCandidates.push(candidate);
    ctx.save(db);
    res.json(sanitizeCandidate(candidate));
  });
  app.put('/api/recruit-iq/candidates/:id', (req, res) => {
    const db = ctx.load(), candidate = byId(db.recruitIqCandidates, req.params.id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found.' });
    const b = req.body || {};
    if (b.status !== undefined && !STATUSES.includes(b.status)) return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}.` });
    if (b.cvText !== undefined && typeof b.cvText === 'string') {
      const cleanCv = b.cvText.slice(0, MAX_EXTRACTED_CHARS).trim();
      candidate.cvText = cleanCv;
      if (cleanCv) {
        const hash = crypto.createHash('sha256').update(cleanCv.replace(/\s+/g, ' ').toLowerCase()).digest('hex');
        candidate.cvHashes = [...new Set([...(candidate.cvHashes || []), hash])];
      }
    }
    for (const [field, max] of Object.entries({ recruiter: 200, comments: 5000, interviewNotes: 5000, rejectionReason: 2000, followUpDate: 10 })) {
      if (b[field] === undefined) continue;
      if (typeof b[field] !== 'string') return res.status(400).json({ error: `${field} must be text.` });
      candidate[field] = text(b[field], max);
    }
    if (candidate.followUpDate && (!/^\d{4}-\d{2}-\d{2}$/.test(candidate.followUpDate) || Number.isNaN(Date.parse(`${candidate.followUpDate}T00:00:00Z`)) || new Date(`${candidate.followUpDate}T00:00:00Z`).toISOString().slice(0, 10) !== candidate.followUpDate)) return res.status(400).json({ error: 'Follow-up date must be a valid YYYY-MM-DD date.' });
    const changes = [];
    if (b.status && candidate.status !== b.status) {
      candidate.status = b.status;
      changes.push(`Status changed to ${b.status}`);
    }
    for (const field of ['recruiter', 'comments', 'interviewNotes', 'rejectionReason', 'followUpDate']) {
      if (b[field] !== undefined) changes.push(`${field} updated`);
    }
    if (changes.length) candidate.history = [...(candidate.history || []), { type: changes.join('; '), at: ctx.now() }].slice(-100);
    candidate.updatedAt = ctx.now();
    ctx.save(db);
    res.json(sanitizeCandidate(candidate));
  });
  app.post('/api/recruit-iq/candidates/bulk-delete', (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 10,000 candidates.' });
    const selected = new Set(ids), db = ctx.load(), before = db.recruitIqCandidates.length;
    db.recruitIqCandidates = db.recruitIqCandidates.filter(candidate => !selected.has(candidate.id));
    const deleted = before - db.recruitIqCandidates.length;
    if (deleted) {
      db.recruitIqMatches = db.recruitIqMatches.filter(match => !selected.has(match.candidateId));
      db.recruitIqProcessingJobs = db.recruitIqProcessingJobs.filter(upload => !selected.has(upload.candidateId));
      ctx.save(db);
    }
    res.json({ deleted });
  });
  app.post('/api/recruit-iq/matches/bulk-delete', (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string')) return res.status(400).json({ error: 'Select between 1 and 10,000 match reports.' });
    const selected = new Set(ids), db = ctx.load(), before = db.recruitIqMatches.length;
    db.recruitIqMatches = db.recruitIqMatches.filter(match => !selected.has(match.id));
    const deleted = before - db.recruitIqMatches.length;
    if (deleted) {
      db.recruitIqProcessingJobs.forEach(upload => { if (selected.has(upload.matchId)) upload.matchId = ''; });
      ctx.save(db);
    }
    res.json({ deleted });
  });
  app.get('/api/recruit-iq/candidates/:id', (req, res) => {
    const db = ctx.load(['recruitIqCandidates', 'recruitIqMatches', 'recruitIqJobs']), candidate = byId(db.recruitIqCandidates, req.params.id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found.' });
    res.json({
      candidate: sanitizeCandidate(candidate),
      cvText: candidate.cvText || '',
      matches: db.recruitIqMatches.filter(match => match.candidateId === candidate.id).map(match => ({ ...match, jobTitle: byId(db.recruitIqJobs, match.jobId)?.title || 'Archived job' }))
    });
  });

  app.get('/api/recruit-iq/export.xlsx', (req, res) => {
    const db = ctx.load(['recruitIqJobs', 'recruitIqCandidates', 'recruitIqMatches']);
    const jobId = text(req.query.jobId, 100);
    const candidateId = text(req.query.candidateId, 100);
    const matches = db.recruitIqMatches.filter(match => (!jobId || match.jobId === jobId) && (!candidateId || match.candidateId === candidateId))
      .sort((a, b) => b.total - a.total)
      .map(match => {
        const candidate = byId(db.recruitIqCandidates, match.candidateId) || {};
        const job = byId(db.recruitIqJobs, match.jobId) || {};
        return {
          'Candidate': candidate.name || 'Not Mentioned', 'Email': candidate.email || 'Not Mentioned', 'Phone': candidate.phone || 'Not Mentioned',
          'Job': job.title || 'Archived job', 'Match %': match.total, 'Category': match.category, 'Mandatory requirements met': match.mandatoryMet ? 'Yes' : 'No',
          'Status': candidate.status || 'Hold', 'Skills matched': match.matchedSkills.join(', '), 'Skills missing': match.missingSkills.join(', '),
          'Experience': match.relevantExperience, 'Recommendation': match.recommendation
        };
      });
    const XLSX = require('xlsx');
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(matches), 'Screening report');
      const reportCandidateIds = new Set(db.recruitIqMatches.filter(match => (!jobId || match.jobId === jobId) && (!candidateId || match.candidateId === candidateId)).map(match => match.candidateId));
      const candidates = db.recruitIqCandidates.filter(candidate => (!jobId || reportCandidateIds.has(candidate.id)) && (!candidateId || candidate.id === candidateId)).map(candidate => ({
      Name: candidate.name, Email: candidate.email || 'Not Mentioned', Phone: candidate.phone || 'Not Mentioned',
      Location: candidate.profile?.location || 'Not Mentioned', Designation: candidate.profile?.designation || 'Not Mentioned',
      'Current company': candidate.profile?.currentCompany || 'Not Mentioned',
      Experience: candidate.profile?.totalExperience || 'Not Mentioned', Education: (candidate.profile?.education || []).join(', ') || 'Not Mentioned',
      Skills: (candidate.profile?.skills || []).join(', ') || 'Not Mentioned', Recruiter: candidate.recruiter || 'Not assigned',
      'Relevant experience': candidate.profile?.relevantExperience || 'Not Mentioned',
      Industries: (candidate.profile?.industries || []).join(', ') || 'Not Mentioned',
      Certifications: (candidate.profile?.certifications || []).join(', ') || 'Not Mentioned',
      Tools: (candidate.profile?.tools || []).join(', ') || 'Not Mentioned',
      'Notice period': candidate.profile?.noticePeriod || 'Not Mentioned',
      'Current CTC': candidate.profile?.currentCtc || 'Not Mentioned',
      'Expected CTC': candidate.profile?.expectedCtc || 'Not Mentioned',
      Status: candidate.status, Comments: candidate.comments || '', InterviewNotes: candidate.interviewNotes || '',
      RejectionReason: candidate.rejectionReason || '', FollowUp: candidate.followUpDate || ''
    }));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(candidates), 'Candidates');
    const shortlist = candidates.filter(candidate => ['Shortlisted', 'Interview Scheduled', 'Interviewed', 'Selected', 'Offered', 'Joined'].includes(candidate.Status));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(shortlist), 'Shortlisted');
    const evidence = db.recruitIqMatches.filter(match => (!jobId || match.jobId === jobId) && (!candidateId || match.candidateId === candidateId)).flatMap(match => {
      const candidate = byId(db.recruitIqCandidates, match.candidateId) || {};
      const job = byId(db.recruitIqJobs, match.jobId) || {};
      return [
        ...match.dimensions.map(item => ({ Candidate: candidate.name || 'Not Mentioned', Job: job.title || 'Archived job', Type: 'Score', Requirement: item.name, Result: `${item.score}% (${item.weight}%)`, Evidence: item.evidence })),
        ...match.mandatoryRequirements.map(item => ({ Candidate: candidate.name || 'Not Mentioned', Job: job.title || 'Archived job', Type: 'Mandatory requirement', Requirement: item.requirement, Result: item.met ? 'Met' : 'Missing', Evidence: item.evidence })),
        ...match.matchedSkills.map(skill => ({ Candidate: candidate.name || 'Not Mentioned', Job: job.title || 'Archived job', Type: 'Matched skill', Requirement: skill, Result: 'Matched', Evidence: '' })),
        ...match.missingSkills.map(skill => ({ Candidate: candidate.name || 'Not Mentioned', Job: job.title || 'Archived job', Type: 'Missing skill', Requirement: skill, Result: 'Missing', Evidence: '' }))
      ];
    });
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(evidence), 'Evidence');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="recruitiq-screening-report.xlsx"' });
    res.send(buffer);
  });
}
module.exports = { mount, cleanRequirements, verifyMatch, scoreCategory, extractFile, mergeEmploymentMonths, hashRequirements, STATUSES, DIMENSIONS, DEFAULT_WEIGHTS };
