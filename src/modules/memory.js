'use strict';

const path = require('path');
const fs = require('fs');
const ds = require('../core/datastore');
const time = require('../core/time_utils');

function memoryPath(rootDir, userId) {
  return path.join(rootDir, 'users', userId, 'MEMORY.md');
}

function loadRecentDailyDates(rootDir, userId, n) {
  const dir = path.join(rootDir, 'users', userId, 'data', 'daily');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir)
    .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  return files.slice(-n);
}

function summarize(rootDir, userId) {
  const profilePath = path.join(rootDir, 'users', userId, 'profile.json');
  const goalsPath = path.join(rootDir, 'users', userId, 'goals.json');
  const prefsPath = path.join(rootDir, 'users', userId, 'preferences.json');
  const profile = ds.readJsonSafe(profilePath, {}).data || {};
  const goals = ds.readJsonSafe(goalsPath, {}).data || {};
  const prefs = ds.readJsonSafe(prefsPath, {}).data || {};

  const recent = loadRecentDailyDates(rootDir, userId, 7);
  const dir = path.join(rootDir, 'users', userId, 'data', 'daily');
  const summaries = [];
  for (const f of recent) {
    const r = ds.readJsonSafe(path.join(dir, f), null);
    if (r.ok && r.data) summaries.push(r.data);
  }

  let totalKcal = 0, totalSteps = 0, totalSleepMin = 0, weightSeen = null, days = 0;
  let cheatDays = 0, lowDays = 0;
  for (const d of summaries) {
    days++;
    totalKcal += (d.totals && d.totals.caloriesInKcal) || 0;
    totalSteps += (d.totals && d.totals.steps) || 0;
    totalSleepMin += (d.totals && d.totals.sleepMinutes) || 0;
    if (d.weightKg != null) weightSeen = d.weightKg;
    if (d.flags && d.flags.cheatDetected) cheatDays++;
    if (d.flags && d.flags.lowCalorieRisk) lowDays++;
  }
  const avgK = days ? Math.round(totalKcal / days) : 0;
  const avgS = days ? Math.round(totalSteps / days) : 0;
  const avgSleepH = days ? Math.round((totalSleepMin / days) / 6) / 10 : 0;

  const lines = [];
  lines.push(`# VERA Memory - ${userId}`);
  lines.push('');
  lines.push(`_Last updated: ${time.nowIso()}_`);
  lines.push('');
  lines.push('## Goals');
  lines.push(`- Goal type: ${goals.goalType || '-'}`);
  lines.push(`- Target calories: ${goals.targetCaloriesKcal || '-'} kcal`);
  lines.push(`- Protein target: ${goals.proteinTargetG || '-'} g`);
  lines.push(`- Step target: ${goals.stepTarget || '-'}`);
  lines.push(`- Sleep target: ${goals.sleepTargetHours || '-'} h`);
  lines.push(`- Current weight: ${goals.currentWeightKg || (weightSeen != null ? weightSeen : '-')} kg`);
  lines.push('');
  lines.push('## Recent Habits (last ' + days + ' day(s))');
  lines.push(`- Avg calories: ${avgK} kcal/day`);
  lines.push(`- Avg steps: ${avgS}`);
  lines.push(`- Avg sleep: ${avgSleepH} h`);
  lines.push(`- Cheat-flagged days: ${cheatDays}`);
  lines.push(`- Low-calorie-risk days: ${lowDays}`);
  lines.push('');
  lines.push('## Preferences');
  lines.push(`- Tone: ${prefs.tone || 'neutral'}`);
  lines.push(`- Disliked foods: ${(prefs.dislikedFoods || []).join(', ') || '(none recorded)'}`);
  lines.push(`- Allergies/restrictions: ${(prefs.allergiesOrRestrictions || []).join(', ') || '(none recorded)'}`);
  lines.push(`- Opt-out: ${prefs.optOut ? 'yes' : 'no'}`);
  lines.push(`- Quiet mode: ${prefs.quietMode ? 'yes' : 'no'}`);
  lines.push('');
  lines.push('## Warnings / Uncertainties');
  if (cheatDays >= 3) lines.push('- Multiple cheat-flagged days in last week.');
  if (lowDays >= 3) lines.push('- Multiple low-calorie-risk days in last week.');
  if (!days) lines.push('- No daily history yet.');
  if (cheatDays < 3 && lowDays < 3 && days) lines.push('- No major risk pattern detected in last week.');
  lines.push('');
  lines.push('## Last Update');
  lines.push(`- ${time.nowIso()}`);
  lines.push('');
  return lines.join('\n');
}

const MAX_MEMORY_BYTES = 16 * 1024;

function update(rootDir, userId) {
  const md = summarize(rootDir, userId);
  const trimmed = md.length > MAX_MEMORY_BYTES ? md.slice(0, MAX_MEMORY_BYTES) : md;
  const fp = memoryPath(rootDir, userId);
  ds.ensureDir(path.dirname(fp));
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, trimmed, 'utf8');
  fs.renameSync(tmp, fp);
  return fp;
}

module.exports = { memoryPath, summarize, update };
