'use strict';

const fs = require('fs');
const crypto = require('crypto');
const ds = require('../core/datastore');
const providerDeliveryLedger = require('./provider_delivery_ledger');

const daily = require('../core/daily');
const time = require('../core/time_utils');

function dailyDirPath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'daily');
}

function newMealId() {
  return 'meal_' + crypto.randomBytes(6).toString('hex');
}

function normalizeMealSummary(parsedMeal) {
  if (parsedMeal.summary) return String(parsedMeal.summary);
  if (Array.isArray(parsedMeal.items) && parsedMeal.items.length) {
    return parsedMeal.items.map(item => item.name).filter(Boolean).join(', ') || null;
  }
  return parsedMeal.rawText || null;
}

function ensureMealIdentity(meal) {
  if (!meal.mealId) meal.mealId = newMealId();
  return meal;
}

function listDailyDateStrings(rootDir, userId) {
  const dir = dailyDirPath(rootDir, userId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .map(name => name.slice(0, -5))
    .sort();
}

function isMealDeleted(meal) {
  return !!(meal && meal.deletedAt);
}

function ensureDailyMealIds(rootDir, userId, dateStr, day) {
  const d = day || daily.load(rootDir, userId, dateStr, null);
  let changed = false;
  for (const meal of d.meals || []) {
    if (!meal.mealId) {
      meal.mealId = newMealId();
      changed = true;
    }
  }
  if (changed) {
    daily.save(rootDir, userId, dateStr, d);
  }
  return d;
}

function compareMealMoments(left, right, leftDateStr, rightDateStr) {
  const leftTs = new Date(left.timestamp || `${leftDateStr}T00:00:00.000Z`).getTime();
  const rightTs = new Date(right.timestamp || `${rightDateStr}T00:00:00.000Z`).getTime();
  return leftTs - rightTs;
}

function findMealByPendingId(rootDir, userId, pendingId) {
  if (!pendingId) return null;
  const dates = listDailyDateStrings(rootDir, userId);
  let latest = null;
  for (const dateStr of dates) {
    const day = ensureDailyMealIds(rootDir, userId, dateStr);
    for (let i = 0; i < (day.meals || []).length; i++) {
      const meal = day.meals[i];
      if (meal.pendingId !== pendingId) continue;
      const candidate = {
        dateStr,
        mealIndex: i,
        meal,
        daily: day
      };
      if (!latest || compareMealMoments(candidate.meal, latest.meal, candidate.dateStr, latest.dateStr) > 0) {
        latest = candidate;
      }
    }
  }
  return latest;
}

function findMealByIdempotencyKeyHash(rootDir, userId, idempotencyKeyHash) {
  if (!idempotencyKeyHash) return null;
  const dates = listDailyDateStrings(rootDir, userId);
  let latest = null;
  for (const dateStr of dates) {
    const day = ensureDailyMealIds(rootDir, userId, dateStr);
    for (let i = 0; i < (day.meals || []).length; i++) {
      const meal = day.meals[i];
      if (meal.idempotencyKeyHash !== idempotencyKeyHash) continue;
      const candidate = {
        dateStr,
        mealIndex: i,
        meal,
        daily: day
      };
      if (!latest || compareMealMoments(candidate.meal, latest.meal, candidate.dateStr, latest.dateStr) > 0) {
        latest = candidate;
      }
    }
  }
  return latest;
}

function findLatestActiveMeal(rootDir, userId) {
  const dates = listDailyDateStrings(rootDir, userId).sort().reverse();
  let latest = null;
  for (const dateStr of dates) {
    const day = ensureDailyMealIds(rootDir, userId, dateStr);
    for (let i = 0; i < (day.meals || []).length; i++) {
      const meal = day.meals[i];
      if (isMealDeleted(meal)) continue;
      const candidate = {
        dateStr,
        mealIndex: i,
        meal,
        daily: day
      };
      if (!latest || compareMealMoments(candidate.meal, latest.meal, candidate.dateStr, latest.dateStr) > 0) {
        latest = candidate;
      }
    }
  }
  return latest;
}

function applyCorrectionToMealRecord(mealRecord, correction, opts) {
  const meal = mealRecord;
  const o = opts || {};
  const c = correction && typeof correction === 'object' ? correction : {};
  if (!meal || typeof meal !== 'object') {
    return { ok: false, code: 'meal_record_required' };
  }

  if (c.type === 'set_total_kcal') {
    const newTotalKcal = Number(c.newTotalKcal);
    if (!Number.isFinite(newTotalKcal) || newTotalKcal <= 0 || newTotalKcal > 6000) {
      return { ok: false, code: 'invalid_total_kcal' };
    }
    const previousValue = meal.totalKcal || 0;
    meal.totalKcal = Math.round(newTotalKcal);
    meal.corrections = Array.isArray(meal.corrections) ? meal.corrections : [];
    meal.corrections.push({
      type: 'set_total_kcal',
      previousValue,
      newValue: meal.totalKcal,
      appliedAt: o.appliedAt || time.nowIso(),
      sourceText: o.sourceText || null
    });
    meal.lastCorrectedAt = o.appliedAt || time.nowIso();
    meal.lastCorrectionType = 'set_total_kcal';
    return {
      ok: true,
      meal,
      summary: {
        type: 'set_total_kcal',
        previousValue,
        newValue: meal.totalKcal
      }
    };
  }

  if (c.type === 'rename_item') {
    const fromName = String(c.fromName || '').trim();
    const toName = String(c.toName || '').trim();
    if (!fromName || !toName) {
      return { ok: false, code: 'rename_item_names_required' };
    }
    const matches = [];
    for (let i = 0; i < (meal.items || []).length; i++) {
      const item = meal.items[i];
      if (String(item.name || '').toLocaleLowerCase('tr-TR') === fromName.toLocaleLowerCase('tr-TR')) {
        matches.push({ item, index: i });
      }
    }
    if (!matches.length) {
      return { ok: false, code: 'rename_item_not_found' };
    }
    if (matches.length > 1) {
      return { ok: false, code: 'rename_item_ambiguous' };
    }

    const target = matches[0].item;
    const previousValue = target.name;
    target.name = toName;
    meal.summary = normalizeMealSummary(meal);
    meal.corrections = Array.isArray(meal.corrections) ? meal.corrections : [];
    meal.corrections.push({
      type: 'rename_item',
      previousValue,
      newValue: toName,
      appliedAt: o.appliedAt || time.nowIso(),
      sourceText: o.sourceText || null
    });
    meal.lastCorrectedAt = o.appliedAt || time.nowIso();
    meal.lastCorrectionType = 'rename_item';
    return {
      ok: true,
      meal,
      summary: {
        type: 'rename_item',
        previousValue,
        newValue: toName
      }
    };
  }

  return { ok: false, code: 'unsupported_correction_type' };
}

function recordMeal(rootDir, userId, parsedMeal, opts) {
  const o = opts || {};
  const ts = o.timestamp || time.nowIso();
  const dateStr = o.dateStr || time.localDateString(new Date(ts));
  const idempotencyKeyHash = o.idempotencyKey
    ? providerDeliveryLedger.hashOpaqueValue(o.idempotencyKey)
    : null;

  const existingByPending = parsedMeal.pendingId
    ? findMealByPendingId(rootDir, userId, parsedMeal.pendingId)
    : null;
  if (existingByPending) {
    return {
      entry: existingByPending.meal,
      daily: existingByPending.daily,
      dateStr: existingByPending.dateStr,
      deduplicated: true
    };
  }

  const existingByIdempotency = idempotencyKeyHash
    ? findMealByIdempotencyKeyHash(rootDir, userId, idempotencyKeyHash)
    : null;
  if (existingByIdempotency) {
    return {
      entry: existingByIdempotency.meal,
      daily: existingByIdempotency.daily,
      dateStr: existingByIdempotency.dateStr,
      deduplicated: true
    };
  }

  const entry = ensureMealIdentity({
    timestamp: ts,
    mealType: parsedMeal.mealType || null,
    rawText: parsedMeal.rawText || null,
    summary: normalizeMealSummary(parsedMeal),
    items: parsedMeal.items || [],
    totalKcal: parsedMeal.totalKcal || 0,
    totalProteinG: parsedMeal.totalProteinG || 0,
    totalCarbsG: parsedMeal.totalCarbsG || 0,
    totalFatG: parsedMeal.totalFatG || 0,
    confidence: parsedMeal.confidence || 0,
    uncertain: !!parsedMeal.uncertain,
    note: parsedMeal.note || null,
    largePortionWarning: !!parsedMeal.largePortionWarning,
    source: parsedMeal.source || null,
    pendingId: parsedMeal.pendingId || null,
    idempotencyKeyHash,
    deletedAt: null,
    corrections: []
  });

  const d = daily.load(rootDir, userId, dateStr, o.targetCaloriesKcal);
  d.meals.push(entry);
  daily.recomputeTotals(d, o.thresholds);
  daily.save(rootDir, userId, dateStr, d);
  return { entry, daily: d };
}

function deleteLatestMeal(rootDir, userId, opts) {
  const o = opts || {};
  const target = findLatestActiveMeal(rootDir, userId);
  if (!target) return { ok: false, code: 'no_active_meal' };

  const meal = target.meal;
  if (isMealDeleted(meal)) return { ok: false, code: 'meal_already_deleted' };

  meal.deletedAt = o.deletedAt || time.nowIso();
  meal.deletedReason = o.reason || 'user_request';
  meal.deletedSourceText = o.sourceText || null;
  meal.deletedBy = o.deletedBy || 'message_processor';
  daily.recomputeTotals(target.daily, o.thresholds);
  daily.save(rootDir, userId, target.dateStr, target.daily);

  return {
    ok: true,
    code: 'meal_deleted',
    dateStr: target.dateStr,
    meal,
    daily: target.daily
  };
}

function correctLatestMeal(rootDir, userId, correction, opts) {
  const o = opts || {};
  const target = findLatestActiveMeal(rootDir, userId);
  if (!target) return { ok: false, code: 'no_active_meal' };

  const applied = applyCorrectionToMealRecord(target.meal, correction, {
    appliedAt: o.appliedAt || time.nowIso(),
    sourceText: o.sourceText || null
  });
  if (!applied.ok) return applied;

  daily.recomputeTotals(target.daily, o.thresholds);
  daily.save(rootDir, userId, target.dateStr, target.daily);

  return {
    ok: true,
    code: 'meal_corrected',
    dateStr: target.dateStr,
    meal: target.meal,
    daily: target.daily,
    correction: applied.summary
  };
}

module.exports = {
  recordMeal,
  isMealDeleted,
  findMealByPendingId,
  findLatestActiveMeal,
  deleteLatestMeal,
  correctLatestMeal,
  applyCorrectionToMealRecord
};
