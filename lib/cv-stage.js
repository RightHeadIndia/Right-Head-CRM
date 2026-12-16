'use strict';

const CV_STAGES = ['Shared with client', 'Awaiting feedback', 'Shortlisted', 'Not shortlisted', 'On hold', 'Withdrawn', 'Dropped', 'Blacklisted'];
const STAGE_LINE = /^\s*(?:cv\s+(?:stage|status)|application\s+(?:stage|status)|candidate\s+(?:stage|status)|current\s+(?:stage|status)|stage|status)\s*[:=-]\s*(.*?)\s*$/gim;

function inferExplicitCvStage(cvText) {
  const found = new Set();
  let hasUnrecognizedStatus = false;
  for (const match of String(cvText || '').matchAll(STAGE_LINE)) {
    const value = match[1].replace(/[.,;]+$/, '').trim().replace(/\s+/g, ' ').toLowerCase();
    const stage = CV_STAGES.find(candidate => candidate.toLowerCase() === value);
    if (stage) found.add(stage);
    else hasUnrecognizedStatus = true;
  }
  return !hasUnrecognizedStatus && found.size === 1 ? [...found][0] : null;
}

module.exports = { inferExplicitCvStage };
