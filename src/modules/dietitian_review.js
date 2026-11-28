'use strict';

const path = require('path');
const fs = require('fs');
const ds = require('../core/datastore');
const reports = require('./reports');
const safety = require('./safety');
const time = require('../core/time_utils');

function buildReview(rootDir, userId, refDateStr) {
  const weekly = reports.buildWeeklyReport(rootDir, userId, refDateStr);

  const dir = path.join(rootDir, 'users', userId, 'data', 'daily');
  const dates = time.lastNDates(7, refDateStr);
  const history = [];
  const uncertainMeals = [];
  for (const dStr of dates) {
    const fp = path.join(dir, `${dStr}.json`);
    if (!fs.existsSync(fp)) continue;
    const r = ds.readJsonSafe(fp, null);
    if (r.ok && r.data) {
      history.push(r.data);
      for (const m of r.data.meals || []) {
        if (m.uncertain) {
          uncertainMeals.push({ date: r.data.date, mealType: m.mealType, rawText: m.rawText });
        }
      }
    }
  }

  const rules = safety.loadRules(rootDir);
  const humanReviewSuggested = safety.shouldSuggestHumanReview(history, rules);

  const safetyFlags = [];
  let lowDays = 0, cheatStreak = 0, maxCheat = 0, fastDrop = false;
  let firstW = null, lastW = null;
  for (const h of history) {
    if (h.flags && h.flags.lowCalorieRisk) lowDays++;
    if (h.flags && h.flags.cheatDetected) { cheatStreak++; maxCheat = Math.max(maxCheat, cheatStreak); } else cheatStreak = 0;
    if (h.weightKg != null) {
      if (firstW == null) firstW = h.weightKg;
      lastW = h.weightKg;
    }
  }
  if (firstW != null && lastW != null && (firstW - lastW) >= (rules.humanReviewSuggestionTriggers && rules.humanReviewSuggestionTriggers.rapidWeightLossKgPerWeek || 1.2)) {
    fastDrop = true;
    safetyFlags.push('Weight loss pace appears rapid; review with user.');
  }
  if (lowDays >= 3) safetyFlags.push('3+ days flagged as low-calorie-risk.');
  if (maxCheat >= 4) safetyFlags.push('4+ consecutive cheat-flagged days.');

  return {
    date: refDateStr || time.localDateString(),
    weekly,
    uncertainMeals,
    safetyFlags,
    humanReviewSuggested
  };
}

function reviewMarkdown(review) {
  const lines = [];
  lines.push(`# VERA Dietitian Review Draft - ${review.date}`);
  lines.push('');
  lines.push('## User Trend');
  lines.push(`- Days with data this week: ${review.weekly.daysWithData}/7`);
  lines.push(`- Avg calories: ${Math.round(review.weekly.avgCalories || 0)} kcal/day`);
  lines.push(`- Avg steps: ${Math.round(review.weekly.avgSteps || 0)}`);
  lines.push(`- Avg sleep: ${(review.weekly.avgSleepHours || 0).toFixed(1)} h`);
  lines.push(`- Weight change: ${review.weekly.weightChangeKg != null ? review.weekly.weightChangeKg.toFixed(1) + ' kg' : '-'}`);
  lines.push('');
  lines.push('## Signals To Review');
  lines.push(`- Cheat-flagged days: ${review.weekly.cheatDays}`);
  lines.push(`- Low-calorie days: ${review.weekly.lowCalorieDays}`);
  lines.push('');
  lines.push('## Uncertain Estimates');
  if (!review.uncertainMeals.length) {
    lines.push('- (none)');
  } else {
    for (const u of review.uncertainMeals) {
      lines.push(`- ${u.date} ${u.mealType || ''}: "${u.rawText || ''}"`);
    }
  }
  lines.push('');
  lines.push('## Safety / Risk Flags');
  if (!review.safetyFlags.length) {
    lines.push('- (none)');
  } else {
    for (const f of review.safetyFlags) lines.push(`- ${f}`);
  }
  lines.push('');
  lines.push('## Notes');
  lines.push(`- Human review suggested: ${review.humanReviewSuggested ? 'yes' : 'no'}`);
  lines.push('- This draft is local only. It is not sent anywhere.');
  lines.push('');
  return lines.join('\n');
}

function writeReviewMarkdown(rootDir, userId, review, md) {
  const dir = path.join(rootDir, 'users', userId, 'reports', 'dietitian');
  ds.ensureDir(dir);
  const fp = path.join(dir, `${review.date}.md`);
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, md, 'utf8');
  fs.renameSync(tmp, fp);
  return fp;
}

module.exports = { buildReview, reviewMarkdown, writeReviewMarkdown };
