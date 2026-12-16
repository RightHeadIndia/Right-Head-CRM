'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inferExplicitCvStage } = require('../lib/cv-stage');

test('detects an explicitly labeled CV stage', () => {
  assert.equal(inferExplicitCvStage('Candidate: Jordan Lee\nCurrent Status: Awaiting feedback.'), 'Awaiting feedback');
  assert.equal(inferExplicitCvStage('Stage: Shortlisted.'), 'Shortlisted');
});

test('does not infer a stage from ordinary CV content or conflicting status labels', () => {
  assert.equal(inferExplicitCvStage('Shortlisted for a scholarship; joined a new company.'), null);
  assert.equal(inferExplicitCvStage('CV Stage: Shortlisted\nApplication Status: On hold'), null);
  assert.equal(inferExplicitCvStage('Status: Selected\nCV Stage: Shortlisted'), null);
});
