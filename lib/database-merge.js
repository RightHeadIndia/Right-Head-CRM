'use strict';

function mergeDatabaseViews(crmData, talentData, talentCollections) {
  const merged = { ...talentData, ...crmData };
  for (const collection of talentCollections) merged[collection] = talentData[collection] || [];
  Object.defineProperty(merged, '__versions', {
    value: new Map([...(talentData.__versions || []), ...(crmData.__versions || [])])
  });
  return merged;
}

module.exports = { mergeDatabaseViews };
