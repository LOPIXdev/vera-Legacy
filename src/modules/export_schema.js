'use strict';

// Export schema for future Google Sheets / Looker Studio integration.
// In V0.1 this only flattens local JSON into Sheets-friendly row arrays
// so scripts/export_preview.js can write CSV files under
// users/<id>/exports/sheets_preview/. No external API calls.

const path = require('path');
const fs = require('fs');
const ds = require('../core/datastore');

function flattenDailyForSheets(rootDir, userId) {
  const dir = path.join(rootDir, 'users', userId, 'data', 'daily');
  const rows = [];
  if (!fs.existsSync(dir)) return rows;
  const files = fs.readdirSync(dir).filter(f => /\.json$/.test(f)).sort();
  for (const f of files) {
    const r = ds.readJsonSafe(path.join(dir, f), null);
    if (!r.ok || !r.data) continue;
    const d = r.data;
    rows.push({
      userId,
      date: d.date,
      status: d.status,
      caloriesInKcal: d.totals.caloriesInKcal || 0,
      proteinG: d.totals.proteinG || 0,
      carbsG: d.totals.carbsG || 0,
      fatG: d.totals.fatG || 0,
      steps: d.totals.steps || 0,
      walkingMinutes: d.totals.walkingMinutes || 0,
      activityCaloriesKcal: d.totals.activityCaloriesKcal || 0,
      sleepMinutes: d.totals.sleepMinutes || 0,
      netCaloriesKcal: d.totals.netCaloriesKcal || 0,
      weightKg: d.weightKg,
      cheatDetected: !!(d.flags && d.flags.cheatDetected),
      lowCalorieRisk: !!(d.flags && d.flags.lowCalorieRisk),
      highDeficitRisk: !!(d.flags && d.flags.highDeficitRisk),
      humanReviewSuggested: !!(d.flags && d.flags.humanReviewSuggested)
    });
  }
  return rows;
}

function flattenMealsForSheets(rootDir, userId) {
  const dir = path.join(rootDir, 'users', userId, 'data', 'daily');
  const rows = [];
  if (!fs.existsSync(dir)) return rows;
  const files = fs.readdirSync(dir).filter(f => /\.json$/.test(f)).sort();
  for (const f of files) {
    const r = ds.readJsonSafe(path.join(dir, f), null);
    if (!r.ok || !r.data) continue;
    for (const m of r.data.meals || []) {
      rows.push({
        userId,
        date: r.data.date,
        timestamp: m.timestamp,
        mealType: m.mealType,
        rawText: m.rawText,
        totalKcal: m.totalKcal,
        totalProteinG: m.totalProteinG,
        totalCarbsG: m.totalCarbsG,
        totalFatG: m.totalFatG,
        confidence: m.confidence,
        uncertain: !!m.uncertain
      });
    }
  }
  return rows;
}

function flattenWeightForSheets(rootDir, userId) {
  const fp = path.join(rootDir, 'users', userId, 'data', 'weight.json');
  const r = ds.readJsonSafe(fp, { entries: [] });
  if (!r.ok) return [];
  return (r.data.entries || []).map(e => ({
    userId,
    date: e.date,
    timestamp: e.timestamp,
    weightKg: e.weightKg,
    note: e.note
  }));
}

function flattenActivityForSheets(rootDir, userId) {
  const fp = path.join(rootDir, 'users', userId, 'data', 'activity.json');
  const r = ds.readJsonSafe(fp, { entries: [] });
  if (!r.ok) return [];
  return (r.data.entries || []).map(e => ({
    userId,
    date: e.date,
    timestamp: e.timestamp,
    steps: e.steps || 0,
    walkingMinutes: e.walkingMinutes || 0,
    estimatedCaloriesKcal: e.estimatedCaloriesKcal || 0,
    note: e.note
  }));
}

function flattenSleepForSheets(rootDir, userId) {
  const fp = path.join(rootDir, 'users', userId, 'data', 'sleep.json');
  const r = ds.readJsonSafe(fp, { entries: [] });
  if (!r.ok) return [];
  return (r.data.entries || []).map(e => ({
    userId,
    date: e.date,
    sleepStartAt: e.sleepStartAt,
    sleepEndAt: e.sleepEndAt,
    durationMinutes: e.durationMinutes || 0
  }));
}

function flattenWeeklyForSheets(rootDir, userId) {
  const dir = path.join(rootDir, 'users', userId, 'reports', 'weekly');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => /\.md$/.test(f))
    .map(f => ({ userId, file: f, weekEndDate: f.replace(/\.md$/, '') }));
}

function flattenRiskFlagsForSheets(rootDir, userId) {
  return flattenDailyForSheets(rootDir, userId)
    .filter(r => r.cheatDetected || r.lowCalorieRisk || r.highDeficitRisk || r.humanReviewSuggested)
    .map(r => ({
      userId: r.userId,
      date: r.date,
      cheatDetected: r.cheatDetected,
      lowCalorieRisk: r.lowCalorieRisk,
      highDeficitRisk: r.highDeficitRisk,
      humanReviewSuggested: r.humanReviewSuggested
    }));
}

function flattenDietitianReviewForSheets(rootDir, userId) {
  const dir = path.join(rootDir, 'users', userId, 'reports', 'dietitian');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => /\.md$/.test(f))
    .map(f => ({ userId, file: f, reviewDate: f.replace(/\.md$/, '') }));
}

module.exports = {
  flattenDailyForSheets,
  flattenMealsForSheets,
  flattenWeightForSheets,
  flattenActivityForSheets,
  flattenSleepForSheets,
  flattenWeeklyForSheets,
  flattenRiskFlagsForSheets,
  flattenDietitianReviewForSheets
};
