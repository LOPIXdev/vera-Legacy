'use strict';

const ds = require('../core/datastore');
const daily = require('../core/daily');
const time = require('../core/time_utils');

function sleepFilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'sleep.json');
}

function load(rootDir, userId) {
  const r = ds.readJsonSafe(sleepFilePath(rootDir, userId), { openSleepSession: null, entries: [] });
  if (!r.ok) throw new Error(r.error);
  if (!r.data.entries) r.data.entries = [];
  if (!('openSleepSession' in r.data)) r.data.openSleepSession = null;
  return r.data;
}

function save(rootDir, userId, data) {
  ds.writeJsonAtomic(sleepFilePath(rootDir, userId), data);
}

function startSleep(rootDir, userId, opts) {
  const o = opts || {};
  const ts = o.timestamp || time.nowIso();
  const data = load(rootDir, userId);
  if (data.openSleepSession) {
    return { ok: false, reason: 'already_open', openSleepSession: data.openSleepSession };
  }
  data.openSleepSession = { sleepStartAt: ts };
  save(rootDir, userId, data);
  return { ok: true, sleepStartAt: ts };
}

function endSleep(rootDir, userId, opts) {
  const o = opts || {};
  const endTs = o.timestamp || time.nowIso();
  const data = load(rootDir, userId);
  if (!data.openSleepSession) {
    return { ok: false, reason: 'no_open_session' };
  }
  const startTs = data.openSleepSession.sleepStartAt;
  const durationMinutes = time.durationMinutes(startTs, endTs);
  if (durationMinutes == null) {
    return { ok: false, reason: 'invalid_timestamps' };
  }
  const wakeDate = time.localDateString(new Date(endTs));
  const entry = {
    sleepStartAt: startTs,
    sleepEndAt: endTs,
    durationMinutes,
    date: wakeDate,
    note: null
  };
  data.entries.push(entry);
  data.openSleepSession = null;
  save(rootDir, userId, data);

  const d = daily.load(rootDir, userId, wakeDate, o.targetCaloriesKcal);
  d.sleep.sleepStartAt = startTs;
  d.sleep.sleepEndAt = endTs;
  d.sleep.durationMinutes = durationMinutes;
  daily.recomputeTotals(d, o.thresholds);
  daily.save(rootDir, userId, wakeDate, d);
  return { ok: true, entry };
}

module.exports = { sleepFilePath, load, save, startSleep, endSleep };
