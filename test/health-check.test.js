'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const data = require('../public/health-check-data');

test('HR Health Check has the complete required questionnaire and scoring', () => {
  assert.equal(data.companyFields.length, 8);
  assert.deepEqual(data.ratingOptions.map(option => `${option.value} = ${option.label}`), [
    '1 = Strongly Disagree', '2 = Disagree', '3 = Neutral / Partially in Place', '4 = Agree', '5 = Strongly Agree'
  ]);
  assert.deepEqual(data.sections.map(([, questions]) => questions.length), [10, 5, 8, 6, 8, 6, 8, 5, 6, 8]);
  assert.equal(data.sections.reduce((sum, [, questions]) => sum + questions.length, 0), 70);
  assert.deepEqual(data.sectionMaxScores, [50, 25, 40, 30, 40, 30, 40, 25, 30, 40]);
  assert.equal(data.sectionMaxScores.reduce((sum, score) => sum + score, 0), 350);
  assert.equal(data.businessImpactQuestions.length, 7);
  assert.deepEqual(data.businessImpactOptions, ['Yes', 'No', 'Not Sure']);
  assert.equal(data.consultantFields.length, 10);
  assert.deepEqual(data.maturityLevels.map(({ min, max, title }) => [min, max, title]), [
    [300, 350, 'Strategic HR Leader'], [250, 299, 'Strong Foundation'],
    [180, 249, 'Developing HR Function'], [0, 179, 'Immediate Attention Recommended']
  ]);
});

test('the public page uses shared questions and renders complete assessment results', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/health-check.html'), 'utf8');
  assert.match(html, /health-check-data\.js/);
  assert.match(html, /class="question-row"/);
  assert.match(html, /data-section/);
  assert.match(html, /ratingOptions/);
  assert.match(html, /Business Impact Assessment/);
  assert.match(html, /id="emailNotice"/);
  assert.match(html, /Report email sent to contact@righthead\.in/);
  assert.match(html, /record\.emailStatus==='failed'/);
  assert.match(html, /id="analysisStatus"/);
  assert.match(html, /id="maturityDonut"/);
  assert.match(html, /id="impactChart"/);
  assert.match(html, /id="impactLegend"/);
  assert.match(html, /r\.sections\?\.find/);
  assert.match(html, /AI-generated findings &amp; recommended solutions/);
  assert.match(html, /actionPlan/);
  assert.match(html, /consultantPanel/);
});
