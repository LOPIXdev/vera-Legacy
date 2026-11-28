'use strict';

const path = require('path');
const ds = require('../core/datastore');
const daily = require('../core/daily');
const time = require('../core/time_utils');
const validators = require('../core/validators');
const nutrition = require('./nutrition');

function activityFilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'activity.json');
}

function loadActivity(rootDir, userId) {
  const r = ds.readJsonSafe(activityFilePath(rootDir, userId), { entries: [] });
  if (!r.ok) throw new Error(r.error);
  if (!r.data.entries) r.data.entries = [];
  return r.data;
}

function saveActivity(rootDir, userId, data) {
  ds.writeJsonAtomic(activityFilePath(rootDir, userId), data);
}

function recordActivity(rootDir, userId, parts, opts) {
  const o = opts || {};
  const ts = o.timestamp || time.nowIso();
  const dateStr = o.dateStr || time.localDateString(new Date(ts));
  const steps = parts.steps == null ? null : validators.clampSteps(parts.steps);
  const walkingMinutes = parts.walkingMinutes == null ? null : validators.clampMinutes(parts.walkingMinutes);
  if (steps == null && walkingMinutes == null) {
    throw new Error('Activity entry must include steps or walkingMinutes');
  }

  const cfg = o.cfg || nutrition.loadDefaults(o.rootDirForCfg || pathRootGuess(rootDir));
  const kcal = nutrition.estimateActivityKcal(steps || 0, walkingMinutes || 0, cfg);

  const entry = {
    timestamp: ts,
    date: dateStr,
    steps: steps || 0,
    walkingMinutes: walkingMinutes || 0,
    estimatedCaloriesKcal: kcal,
    note: parts.note || null
  };

  const data = loadActivity(rootDir, userId);
  data.entries.push(entry);
  saveActivity(rootDir, userId, data);

  const d = daily.load(rootDir, userId, dateStr, o.targetCaloriesKcal);
  d.activity.steps = (d.activity.steps || 0) + entry.steps;
  d.activity.walkingMinutes = (d.activity.walkingMinutes || 0) + entry.walkingMinutes;
  d.activity.estimatedCaloriesKcal = (d.activity.estimatedCaloriesKcal || 0) + entry.estimatedCaloriesKcal;
  daily.recomputeTotals(d, o.thresholds);
  daily.save(rootDir, userId, dateStr, d);
  return entry;
}

function pathRootGuess(rootDir) {
  return rootDir;
}

module.exports = { activityFilePath, loadActivity, saveActivity, recordActivity };
