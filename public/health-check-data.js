'use strict';
const HEALTH_CHECK_DATA = {
  ratingOptions: [
    { value: 1, label: 'Strongly Disagree' }, { value: 2, label: 'Disagree' },
    { value: 3, label: 'Neutral / Partially in Place' }, { value: 4, label: 'Agree' },
    { value: 5, label: 'Strongly Agree' }
  ],
  companyFields: [
    ['company', 'Company Name'], ['industry', 'Industry'], ['employees', 'Number of Employees'],
    ['locations', 'Number of Locations'], ['yearsInBusiness', 'Years in Business'],
    ['hrTeamSize', 'Current HR Team Size'], ['annualStaffTurnover', 'Annual Staff Turnover %'],
    ['averageHiresPerYear', 'Average Number of Hires Per Year']
  ],
  sections: [
    ['Recruitment & Talent Acquisition', [
      'We have a documented recruitment process that is consistently followed.',
      'Job descriptions are current and accurately reflect each role.',
      'We consistently attract high-quality candidates.',
      'Time-to-hire meets business expectations.',
      'Hiring managers actively participate in recruitment decisions.',
      'Candidates have a positive recruitment experience.',
      'Recruitment costs are monitored and reviewed.',
      'New employees successfully complete probation.',
      'Recruitment decisions are based on competencies rather than urgency.',
      'We regularly measure recruitment effectiveness.'
    ]],
    ['Onboarding', [
      'Every new employee follows a structured onboarding process.',
      'New employees understand company values and expectations.',
      'Managers actively support new starters.',
      'New employees become productive quickly.',
      'We collect onboarding feedback.'
    ]],
    ['Performance Management', [
      'Every employee has clear KPIs.', 'Performance reviews happen consistently.',
      'Managers provide regular feedback.', 'Poor performance is addressed promptly.',
      'High performers are recognised.', 'Individual goals align with business objectives.',
      'Employees understand what success looks like.', 'Career discussions occur regularly.'
    ]],
    ['Learning & Development', [
      'Employees have development plans.', 'Managers receive leadership training.',
      'Technical skills are regularly developed.', 'Internal promotions are encouraged.',
      'Training effectiveness is measured.', 'Learning budgets are allocated.'
    ]],
    ['Employee Engagement & Culture', [
      'Employees understand the company vision.', 'Employee morale is positive.',
      'Communication is open and transparent.', 'Managers demonstrate company values.',
      'Employees feel recognised.', 'Teams collaborate effectively.',
      'Employee feedback is acted upon.', 'We regularly measure engagement.'
    ]],
    ['Leadership Capability', [
      'Managers confidently lead their teams.', 'Difficult conversations are handled well.',
      'Managers coach employees regularly.', 'Leaders are accountable.',
      'Leadership expectations are clearly defined.', 'Succession planning exists for key roles.'
    ]],
    ['HR Policies & Compliance', [
      'HR policies are current.', 'Employment contracts are compliant.',
      'Employee files are complete.', 'Statutory compliance is consistently maintained.',
      'Disciplinary processes are documented.', 'Workplace investigations follow best practice.',
      'Managers understand employment obligations.', 'HR records are securely maintained.'
    ]],
    ['Compensation & Benefits', [
      'Salaries are competitive.', 'Pay decisions are consistent.',
      'Incentive programs support business goals.', 'Employees understand their benefits.',
      'Compensation is regularly benchmarked.'
    ]],
    ['HR Systems & Processes', [
      'HR processes are documented.', 'HR technology supports the business.',
      'Employee data is accurate.', 'Reporting is readily available.',
      'Manual administration is minimised.', 'HR metrics are reviewed regularly.'
    ]],
    ['Strategic HR', [
      'HR supports business strategy.', 'Workforce planning is proactive.',
      'HR is involved in leadership decisions.', 'Talent risks are identified early.',
      'Succession planning exists.', 'HR initiatives are measured.',
      'HR contributes to organisational growth.', 'Leadership sees HR as a strategic partner.'
    ]]
  ],
  businessImpactTitle: 'Business Impact Assessment',
  businessImpactSubtitle: 'How are your people practices affecting your business?',
  businessImpactQuestions: [
    'Are people issues preventing business growth?',
    'Have critical roles remained vacant for more than 60 days?',
    'Has employee turnover increased in the past 12 months?',
    'Are managers spending excessive time handling people issues?',
    'Is poor performance affecting customer service or productivity?',
    'Are leadership capability gaps slowing decision-making?',
    'Is the business prepared for growth over the next 12–24 months?'
  ],
  businessImpactOptions: ['Yes', 'No', 'Not Sure'],
  maturityLevels: [
    { min: 300, max: 350, title: 'Strategic HR Leader', description: 'Your HR function is mature, proactive and aligned with business growth. The focus should now be on optimisation, innovation and future workforce planning.' },
    { min: 250, max: 299, title: 'Strong Foundation', description: 'Your HR practices are well established, but there are opportunities to improve consistency, leadership capability and strategic impact.' },
    { min: 180, max: 249, title: 'Developing HR Function', description: 'Several core HR processes are in place, however there are gaps that may affect employee experience, productivity and future growth.' },
    { min: 0, max: 179, title: 'Immediate Attention Recommended', description: 'Your HR function is likely operating reactively. Addressing key people, compliance and leadership risks should be a priority to support sustainable business performance.' }
  ],
  consultantFields: [
    'Biggest Business Risk', 'Biggest People Risk', 'Recruitment Risk', 'Compliance Risk',
    'Leadership Capability', 'Culture Assessment', 'Employee Retention Risk', 'HR Maturity Level',
    'Top 5 Priority Recommendations', 'Suggested 90-Day Action Plan'
  ],
  sectionMaxScores: [50, 25, 40, 30, 40, 30, 40, 25, 30, 40]
};
if (typeof module !== 'undefined' && module.exports) module.exports = HEALTH_CHECK_DATA;
if (typeof window !== 'undefined') window.HEALTH_CHECK_DATA = HEALTH_CHECK_DATA;
