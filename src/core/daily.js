'use strict';

// Daily file helper. Reads/writes users/<id>/data/daily/YYYY-MM-DD.json.
// Daily files are denormalized summaries; canonical data lives in
// data/weight.json, data/activity.json, data/sleep.json, and the
// data/events/YYYY-MM-DD.jsonl event log.

const ds = require('./datastore');
const time = require('./time_utils');

function dailyFilePath(rootDir, userId, dateStr) {
  return ds.userPath(rootDir, userId, 'data', 'daily', `${dateStr}.json`);
}

function blankDaily(dateStr, targetCaloriesKcal) {
  return {
    date: dateStr,
    status: 'open',
    totals: {
      caloriesInKcal: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      activityCaloriesKcal: 0,
      netCaloriesKcal: 0,
      steps: 0,
      walkingMinutes: 0,
      sleepMinutes: 0
    },
    targetCaloriesKcal: targetCaloriesKcal || null,
    meals: [],
    weightKg: null,
    activity: { steps: 0, walkingMinutes: 0, estimatedCaloriesKcal: 0 },
    sleep: { sleepStartAt: null, sleepEndAt: null, durationMinutes: null },
    flags: {
      cheatDetected: false,
      needsRecoveryPlan: false,
      lowCalorieRisk: false,
      highDeficitRisk: false,
      incompleteDay: false,
      humanReviewSuggested: false
    },
    createdAt: time.nowIso(),
    updatedAt: time.nowIso(),
    closedAt: null
  };
}

function load(rootDir, userId, dateStr, targetCaloriesKcal) {
  const fp = dailyFilePath(rootDir, userId, dateStr);
  const r = ds.readJsonSafe(fp, blankDaily(dateStr, targetCaloriesKcal));
  if (!r.ok) {
    throw new Error(`Daily file unreadable for ${userId}/${dateStr}: ${r.error}`);
  }
  if (r.source === 'default' || r.source === 'empty') {
    return blankDaily(dateStr, targetCaloriesKcal);
  }
  return r.data;
}

function save(rootDir, userId, dateStr, data) {
  data.updatedAt = time.nowIso();
  ds.writeJsonAtomic(dailyFilePath(rootDir, userId, dateStr), data);
}

function recomputeTotals(daily, defaults) {
  const t = daily.totals;
  let kcal = 0, p = 0, c = 0, f = 0;
  for (const meal of daily.meals || []) {
    if (meal && meal.deletedAt) continue;
    kcal += meal.totalKcal || 0;
    p += meal.totalProteinG || 0;
    c += meal.totalCarbsG || 0;
    f += meal.totalFatG || 0;
  }
  t.caloriesInKcal = Math.round(kcal);
  t.proteinG = Math.round(p);
  t.carbsG = Math.round(c);
  t.fatG = Math.round(f);
  t.steps = daily.activity.steps || 0;
  t.walkingMinutes = daily.activity.walkingMinutes || 0;
  t.activityCaloriesKcal = Math.round(daily.activity.estimatedCaloriesKcal || 0);
  t.sleepMinutes = daily.sleep.durationMinutes || 0;
  t.netCaloriesKcal = t.caloriesInKcal - t.activityCaloriesKcal;

  const target = daily.targetCaloriesKcal || (defaults && defaults.targetCaloriesKcal) || 0;
  const cheatThreshold = (defaults && defaults.cheatOverTargetKcal) || 400;
  const lowKcal = (defaults && defaults.lowCalorieRiskKcal) || 1100;
  const highDeficit = (defaults && defaults.highDeficitRiskKcal) || 700;
  const mealCount = (daily.meals || []).filter(meal => !(meal && meal.deletedAt)).length;
  const hasWeight = daily.weightKg != null;
  const hasActivity = !!(daily.activity && (daily.activity.steps || daily.activity.walkingMinutes));
  const hasSleep = !!(daily.sleep && daily.sleep.durationMinutes);
  const hasAnySignal = hasWeight || hasActivity || hasSleep || mealCount > 0;
  const sparseMeals = mealCount < 2;
  const farBelowTarget = target > 0 && t.caloriesInKcal > 0 && t.caloriesInKcal <= Math.round(target * 0.6);
  const partialLogging = sparseMeals && farBelowTarget;
  const noMealsButOtherSignals = mealCount === 0 && (hasWeight || hasActivity || hasSleep);
  const emptyDay = !hasAnySignal;

  daily.flags.incompleteDay = emptyDay || noMealsButOtherSignals || partialLogging;

  daily.flags.cheatDetected = target > 0 && (t.caloriesInKcal - target) >= cheatThreshold;
  daily.flags.needsRecoveryPlan = daily.flags.cheatDetected;
  daily.flags.lowCalorieRisk = !daily.flags.incompleteDay
    && t.caloriesInKcal > 0
    && t.caloriesInKcal < lowKcal;
  daily.flags.highDeficitRisk = !daily.flags.incompleteDay
    && target > 0
    && (target - t.netCaloriesKcal) >= highDeficit;
  return daily;
}

module.exports = { dailyFilePath, blankDaily, load, save, recomputeTotals };
