'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeDatabaseViews } = require('../lib/database-merge');

test('RecruitIQ jobs and candidates come from the Talent database in the merged view', () => {
  const crmData = {
    clients: [{ id: 'crm-client' }],
    recruitIqJobs: [],
    recruitIqCandidates: [],
    settings: { source: 'crm' },
    __versions: new Map([['settings/main', 2], ['clients/crm-client', 1]])
  };
  const talentData = {
    clients: [],
    recruitIqJobs: [{ id: 'talent-job' }],
    recruitIqCandidates: [{ id: 'talent-candidate' }],
    settings: { source: 'talent' },
    __versions: new Map([['settings/main', 9], ['recruitIqJobs/talent-job', 1]])
  };

  const merged = mergeDatabaseViews(crmData, talentData, new Set(['recruitIqJobs', 'recruitIqCandidates']));
  assert.deepEqual(merged.clients, [{ id: 'crm-client' }]);
  assert.deepEqual(merged.recruitIqJobs, [{ id: 'talent-job' }]);
  assert.deepEqual(merged.recruitIqCandidates, [{ id: 'talent-candidate' }]);
  assert.equal(merged.settings.source, 'crm');
  assert.equal(merged.__versions.get('settings/main'), 2);
});
