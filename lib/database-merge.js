'use strict';

function mergeDatabaseViews(crmData, talentData, talentCollections) {
  const merged = { ...talentData, ...crmData };
  for (const collection of talentCollections) merged[collection] = talentData[collection] || [];
  Object.defineProperty(merged, '__versions', {
    value: new Map([...(talentData.__versions || []), ...(crmData.__versions || [])])
  });
  return merged;
}

function splitDatabaseViews(db, talentCollections) {
  const crmData = { ...db }, talentData = { ...db };
  for (const name of Object.keys(db)) {
    if (!Array.isArray(db[name])) continue;
    if (talentCollections.has(name)) crmData[name] = [];
    else talentData[name] = [];
  }
  crmData.__versions = new Map([...db.__versions].filter(([key]) => !talentCollections.has(key.split('/')[0])));
  talentData.__versions = new Map([...db.__versions].filter(([key]) => talentCollections.has(key.split('/')[0])));
  return { crmData, talentData };
}

module.exports = { mergeDatabaseViews, splitDatabaseViews };
