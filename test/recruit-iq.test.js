'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanRequirements, verifyMatch, scoreCategory, mergeEmploymentMonths, hashRequirements, DEFAULT_WEIGHTS, DIMENSIONS } = require('../lib/recruit-iq');

test('RecruitIQ accepts default weights and rejects a custom total other than 100', () => {
  const requirements = cleanRequirements({});
  assert.equal(Object.values(requirements.weights).reduce((a, b) => a + b, 0), 100);
  assert.throws(() => cleanRequirements({ weights: { ...DEFAULT_WEIGHTS, Skills: 29 } }), /add up to 100/);
});

test('RecruitIQ computes 7-dimension weighted score, mandatory vs preferred, and evidence verification', () => {
  const requirements = cleanRequirements({
    skills: ['Node.js', 'React'],
    mandatory: ['Security clearance'],
    industries: ['Banking']
  });

  const aiResult = {
    profile: {
      name: 'Asha Sharma',
      email: 'asha@example.com',
      phone: '+91 9876543210',
      totalExperience: '8 years',
      relevantExperience: '5 years in Banking',
      skills: ['Node.js', 'React', 'Invented skill'],
      industries: ['Banking'],
      employmentHistory: [
        { company: 'HDFC Bank', designation: 'Senior Developer', duration: '2019 - 2024 (5 years)', responsibilities: ['Built Node.js banking API'] }
      ]
    },
    matching: {
      dimensions: [
        { name: 'Skills', score: 100, evidence: '5 years of Node.js and React at HDFC Bank' },
        { name: 'Relevant domain experience', score: 90, evidence: '5 years banking domain experience' },
        { name: 'Job responsibilities', score: 80, evidence: 'Built banking APIs' },
        { name: 'Relevant experience duration', score: 100, evidence: '5 years out of 5 required' },
        { name: 'Education', score: 80, evidence: 'B.Tech CS' },
        { name: 'Location and availability', score: 100, evidence: 'Bangalore, 30 days notice' },
        { name: 'CTC compatibility', score: 100, evidence: 'Within budget' }
      ],
      skillsAnalysis: {
        mandatoryMatched: ['Node.js'],
        mandatoryMissing: [],
        preferredMatched: ['React'],
        practicalSkills: [
          { skill: 'Node.js', evidence: 'Built Node.js and React banking APIs', practicalExperience: true },
          { skill: 'React', evidence: 'Built Node.js and React banking APIs', practicalExperience: true }
        ],
        keywordOnlyMentions: ['Invented skill']
      },
      domainAnalysis: {
        candidatePreviousIndustries: ['Banking'],
        companyDomains: [{ company: 'HDFC Bank', domain: 'Banking', evidence: 'Senior Developer at HDFC Bank' }],
        relevantDomainExperience: '5 years',
        totalRelevantDomainExperience: '5 years',
        transferableExperience: 'None',
        missingDomainRequirements: []
      },
      requirementBreakdown: [
        { requirement: 'Node.js experience', cvEvidence: '5 years at HDFC Bank', matchLevel: 'Full Match', relevantYears: '5 years', missingInfo: 'None', reason: 'Proven practical experience' }
      ],
      matchedSkills: ['Node.js', 'React', 'Invented skill'],
      missingSkills: [],
      mandatoryRequirements: [{ requirement: 'Security clearance', met: true, evidence: 'Fabricated evidence not in CV' }]
    }
  };

  const cvText = 'Asha Sharma is a Senior Developer at HDFC Bank (2019-2024, 5 years). Built Node.js and React banking APIs. Email: asha@example.com Phone: 9876543210. Degree in B.Tech CS.';
  const jobDescription = 'Senior Backend Engineer for Banking project requiring Node.js, React, 5 years Banking experience, and Security clearance.';

  const verified = verifyMatch(aiResult, requirements, cvText, jobDescription);

  // Only dimensions with a source-verified CV excerpt receive points: skills, responsibilities, and education.
  assert.equal(verified.matching.total, 50);
  assert.equal(verified.matching.dimensions.find(item => item.name === 'CTC compatibility').score, 0);
  assert.equal(verified.matching.category, 'Weak Match');
  // Invented skill was not in CV text, so removed from matchedSkills
  assert.deepEqual(verified.matching.matchedSkills.sort(), ['Node.js', 'React'].sort());
  // Fabricated security clearance evidence was stripped because it is not in CV text
  assert.equal(verified.matching.mandatoryMet, false);
  assert.equal(verified.matching.mandatoryRequirements[0].met, false);
});

test('RecruitIQ does not retain an inflated skills score when matching skill evidence is absent', () => {
  const requirements = cleanRequirements({ skills: ['Node.js', 'React'] });
  const aiResult = {
    profile: { name: 'Asha Sharma' },
    matching: {
      dimensions: DIMENSIONS.map(name => ({ name, score: name === 'Skills' ? 100 : 0, evidence: name === 'Skills' ? 'Used Node.js and React in production projects' : '' })),
      skillsAnalysis: { practicalSkills: [], mandatorySkills: [], preferredSkills: [], keywordOnlySkills: [] },
      matchedSkills: ['Node.js', 'React'], missingSkills: [],
      requirementBreakdown: []
    }
  };
  const verified = verifyMatch(aiResult, requirements, 'Asha Sharma used Node.js and React in production projects.', 'Requires Node.js and React.');
  assert.equal(verified.matching.dimensions.find(item => item.name === 'Skills').score, 0);
  assert.deepEqual(verified.matching.matchedSkills, []);
  assert.deepEqual(verified.matching.missingSkills, ['Node.js', 'React']);
});

test('Overlapping employment periods are deduplicated correctly', () => {
  const history = [
    { duration: 'Jan 2020 - Dec 2021' }, // 24 months
    { duration: 'Jun 2021 - Jun 2022' }  // Overlaps by 7 months (Jun 2021-Dec 2021) -> total unique 30 months = 2.5 yrs
  ];
  const result = mergeEmploymentMonths(history);
  assert.equal(result.totalMonths, 30);
  assert.equal(result.years, 2.5);
  assert.ok(result.hadOverlaps);
});

test('CV-stated total experience is retained when the extracted work history is incomplete', () => {
  const aiResult = {
    profile: {
      name: 'Riya Verma',
      totalExperience: '7 years and 8 months',
      employmentHistory: [{ company: 'Northstar', designation: 'Sales Manager', duration: 'Jan 2024 - Dec 2024', responsibilities: [] }]
    },
    matching: {
      dimensions: DIMENSIONS.map(name => ({ name, score: 0, evidence: '' })),
      requirementBreakdown: []
    }
  };
  const cvText = 'Riya Verma has approximately 7 years and 8 months of sales experience. Northstar, Sales Manager, Jan 2024 - Dec 2024.';
  const verified = verifyMatch(aiResult, {}, cvText, '');

  assert.equal(verified.profile.totalExperience, '7 years and 8 months');
});

test('computed employment duration uses clear singular wording', () => {
  const aiResult = {
    profile: { employmentHistory: [{ company: 'Northstar', designation: 'Sales Manager', duration: 'Jan 2024 - Dec 2024', responsibilities: [] }] },
    matching: { dimensions: DIMENSIONS.map(name => ({ name, score: 0, evidence: '' })), requirementBreakdown: [] }
  };
  const verified = verifyMatch(aiResult, {}, 'Sales Manager at Northstar, Jan 2024 - Dec 2024.', '');

  assert.equal(verified.profile.totalExperience, '1 year');
});

test('Domain experience separation: candidate with higher total experience but lower domain experience is evaluated strictly', () => {
  const requirements = cleanRequirements({ industries: ['Healthcare'] });
  const aiResult = {
    profile: {
      totalExperience: '12 years',
      relevantExperience: '2 years Healthcare',
      industries: ['E-commerce', 'Retail', 'Healthcare']
    },
    matching: {
      dimensions: [
        { name: 'Skills', score: 70 },
        { name: 'Relevant domain experience', score: 40, evidence: 'Only 2 years out of 12 in Healthcare' },
        { name: 'Job responsibilities', score: 60 },
        { name: 'Relevant experience duration', score: 40 },
        { name: 'Education', score: 80 },
        { name: 'Location and availability', score: 90 },
        { name: 'CTC compatibility', score: 90 }
      ],
      domainAnalysis: {
        candidatePreviousIndustries: ['E-commerce', 'Retail', 'Healthcare'],
        totalRelevantDomainExperience: '2 years Healthcare (10 years E-commerce/Retail)',
        transferableExperience: 'E-commerce web backend skills transferrable',
        missingDomainRequirements: ['HIPAA compliance experience missing']
      }
    }
  };

  const cvText = 'Developer with 12 years total tech experience (10 years at RetailCo, 2 years at HealthApp).';
  const verified = verifyMatch(aiResult, requirements, cvText, 'Healthcare backend engineer');

  assert.equal(verified.matching.domainAnalysis.totalRelevantDomainExperience, 'UNKNOWN');
  // Total score should reflect low domain score (40 * 0.25)
  assert.ok(verified.matching.total < 65);
});

test('hashRequirements changes when job requirements or description change', () => {
  const h1 = hashRequirements({ skills: ['Java'] }, 'Job text 1');
  const h2 = hashRequirements({ skills: ['Java'] }, 'Job text 1');
  const h3 = hashRequirements({ skills: ['Python'] }, 'Job text 1');
  const h4 = hashRequirements({ skills: ['Java'] }, 'Job text 2');

  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.notEqual(h1, h4);
});
