'use strict';

const ds = require('../core/datastore');
const daily = require('../core/daily');
const time = require('../core/time_utils');
const validators = require('../core/validators');

function weightFilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'weight.json');
}

function loadWeights(rootDir, userId) {
  const r = ds.readJsonSafe(weightFilePath(rootDir, userId), { entries: [] });
  if (!r.ok) throw new Error(r.error);
  if (!r.data.entries) r.data.entries = [];
  return r.data;
}

function saveWeights(rootDir, userId, data) {
  ds.writeJsonAtomic(weightFilePath(rootDir, userId), data);
}

function recordWeight(rootDir, userId, weightKgRaw, opts) {
  const o = opts || {};
  const weightKg = validators.clampWeightKg(weightKgRaw);
  if (weightKg == null) {
    throw new Error(`Invalid weight value: ${weightKgRaw}`);
  }
  const ts = o.timestamp || time.nowIso();
  const dateStr = o.dateStr || time.localDateString(new Date(ts));
  const entry = {
    timestamp: ts,
    date: dateStr,
    weightKg,
    note: o.note || null
  };

  const data = loadWeights(rootDir, userId);
  data.entries.push(entry);
  saveWeights(rootDir, userId, data);

  const d = daily.load(rootDir, userId, dateStr, o.targetCaloriesKcal);
  d.weightKg = weightKg;
  daily.recomputeTotals(d, o.thresholds);
  daily.save(rootDir, userId, dateStr, d);

  return entry;
}

module.exports = { weightFilePath, loadWeights, saveWeights, recordWeight };
