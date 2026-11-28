'use strict';

const fs = require('fs');
const path = require('path');

const sessionState = require('../../core/session_state');
const candidateTargets = require('./candidate_targets');

const MAX_TEXT_LENGTH = 160;
const SECRET_PATTERNS = [
  /https?:\/\/\S+/gi,
  /\b(?:bearer|token|secret|apikey|api_key)\s+[a-z0-9._-]+\b/gi,
  /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g,
  /\bVERA-[A-Z0-9]{3,}(?:-[A-Z0-9]{2,})+\b/gi,
  /\+?\d(?:[\d\s().-]{8,}\d)/g,
  /\b[A-Za-z0-9._-]{28,}\b/g,
  /\b\d{10,}\b/g
];

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function sanitizeToken(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return null;
  const compact = text.slice(0, maxLength || 60);
  return /^[a-z0-9_:-]+$/.test(compact) ? compact : null;
}

function sanitizeText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  const redacted = SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[redacted]'), collapsed);
  return redacted.slice(0, maxLength || MAX_TEXT_LENGTH);
}

function sanitizeStringList(value, maxItems) {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => sanitizeToken(item, 40) || sanitizeText(item, 40))
    .filter(Boolean)
    .slice(0, maxItems || 8);
}

function sanitizeInputModality(value) {
  if (value === 'voice_transcript' || value === 'photo_result') return value;
  return 'text';
}

function sanitizeEnergyValue(value) {
  if (value === null) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function loadJsonFileSafe(filePath, fallback, warnings, label) {
  try {
    if (!fs.existsSync(filePath)) return cloneJson(fallback);
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      warnings.push(`${label}_empty`);
      return cloneJson(fallback);
    }
    return JSON.parse(raw);
  } catch (err) {
    warnings.push(`${label}_read_failed:${err.message}`);
    return cloneJson(fallback);
  }
}

function listDailyFiles(rootDir, userId) {
  const dailyDir = path.join(rootDir, 'users', userId, 'data', 'daily');
  try {
    if (!fs.existsSync(dailyDir)) return [];
    return fs.readdirSync(dailyDir)
      .filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort()
      .reverse()
      .map(name => path.join(dailyDir, name));
  } catch (_) {
    return [];
  }
}

function compareMealMoments(left, right) {
  const leftTs = new Date(left.timestamp || left.dateStr + 'T00:00:00.000Z').getTime();
  const rightTs = new Date(right.timestamp || right.dateStr + 'T00:00:00.000Z').getTime();
  return leftTs - rightTs;
}

function findLatestCanonicalMeal(rootDir, userId, warnings) {
  const files = listDailyFiles(rootDir, userId);
  let latest = null;
  for (const filePath of files) {
    const day = loadJsonFileSafe(filePath, { meals: [] }, warnings, 'daily_json');
    const dateStr = path.basename(filePath, '.json');
    const meals = Array.isArray(day.meals) ? day.meals : [];
    for (const meal of meals) {
      if (!isPlainObject(meal) || meal.deletedAt) continue;
      const candidate = {
        dateStr,
        timestamp: meal.timestamp || null,
        summary: sanitizeText(meal.summary || meal.rawText, 120),
        mealType: sanitizeToken(meal.mealType, 40),
        totalKcal: Number.isFinite(Number(meal.totalKcal)) ? Number(meal.totalKcal) : null
      };
      if (!candidate.summary) continue;
      if (!latest || compareMealMoments(candidate, latest) > 0) {
        latest = candidate;
      }
    }
  }
  if (!latest) return null;
  return {
    hasLatestCanonicalMeal: true,
    mealType: latest.mealType,
    summary: latest.summary,
    totalKcal: latest.totalKcal,
    dateRef: latest.dateStr,
    syntheticRef: 'latest_canonical_meal'
  };
}

function isActivePendingRecord(record, nowIso) {
  if (!isPlainObject(record)) return false;
  if (record.status !== 'awaiting_confirmation') return false;
  if (!record.expiresAt) return true;
  const nowMs = new Date(nowIso || Date.now()).getTime();
  const expiresAtMs = new Date(record.expiresAt).getTime();
  return !Number.isFinite(expiresAtMs) || expiresAtMs > nowMs;
}

function loadPendingRecords(rootDir, userId, nowIso, warnings) {
  const filePath = path.join(rootDir, 'users', userId, 'data', 'pending_actions.json');
  const data = loadJsonFileSafe(filePath, { pending: [] }, warnings, 'pending_actions');
  const pending = Array.isArray(data.pending) ? data.pending : [];
  return pending.filter(item => isActivePendingRecord(item, nowIso));
}

function buildActivePendingSummary(rootDir, userId, nowIso, warnings) {
  const pending = loadPendingRecords(rootDir, userId, nowIso, warnings);
  const latest = pending[pending.length - 1] || null;
  if (!latest) {
    return {
      hasActivePending: false,
      pendingType: null,
      awaitingConfirmation: false,
      count: 0,
      summary: null,
      syntheticRef: null
    };
  }
  const pendingType = sanitizeToken(latest.type, 60);
  return {
    hasActivePending: true,
    pendingType,
    awaitingConfirmation: true,
    count: pending.length,
    summary: sanitizeText(latest.type === 'photo_meal_estimate'
      ? 'active photo meal confirmation'
      : 'active local pending confirmation', 120),
    syntheticRef: 'active_pending'
  };
}

function buildLatestPhotoPendingSummary(rootDir, userId, nowIso, warnings) {
  const pending = loadPendingRecords(rootDir, userId, nowIso, warnings)
    .filter(item => item.type === 'photo_meal_estimate');
  const latest = pending[pending.length - 1] || null;
  if (!latest) {
    return {
      hasLatestPhotoPending: false,
      pendingType: null,
      summary: null,
      photoType: null,
      syntheticRef: null
    };
  }
  const estimate = isPlainObject(latest.estimate) ? latest.estimate : {};
  return {
    hasLatestPhotoPending: true,
    pendingType: 'photo_meal_estimate',
    summary: sanitizeText(estimate.mealName || 'photo meal estimate awaiting confirmation', 120),
    photoType: sanitizeToken(estimate.photoType, 40),
    syntheticRef: 'latest_photo_pending'
  };
}

function buildActiveQuestionSummary(rootDir, userId, nowIso, warnings) {
  try {
    const summary = sessionState.summarizeSessionState(rootDir, userId, nowIso);
    const question = summary && summary.activeQuestion;
    if (!question) {
      return {
        hasActiveQuestion: false,
        questionType: null,
        expectedAnswerType: null,
        questionSummary: null,
        syntheticRef: null
      };
    }
    return {
      hasActiveQuestion: true,
      questionType: sanitizeToken(question.type, 60),
      expectedAnswerType: sanitizeToken(question.expectedAnswerType, 40),
      questionSummary: sanitizeText(question.questionText, 120),
      syntheticRef: 'active_question'
    };
  } catch (err) {
    warnings.push(`session_state_read_failed:${err.message}`);
    return {
      hasActiveQuestion: false,
      questionType: null,
      expectedAnswerType: null,
      questionSummary: null,
      syntheticRef: null
    };
  }
}

function sanitizeIntentHints(value) {
  const source = isPlainObject(value) ? value : {};
  const output = {};

  if (source.intentFamilyHint != null) output.intentFamilyHint = sanitizeToken(source.intentFamilyHint, 40);
  if (source.userActionHint != null) output.userActionHint = sanitizeToken(source.userActionHint, 40);
  if (source.targetHint != null) output.targetHint = sanitizeToken(source.targetHint, 40);
  if (source.replyShape != null) output.replyShape = sanitizeToken(source.replyShape, 40);
  if (source.entryKind != null) output.entryKind = sanitizeToken(source.entryKind, 40);
  if (source.correctionScope != null) output.correctionScope = sanitizeToken(source.correctionScope, 40);
  if (source.correctionField != null) output.correctionField = sanitizeToken(source.correctionField, 40);
  if (source.correctionValueSummary != null) {
    output.correctionValueSummary = sanitizeText(source.correctionValueSummary, 80);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'energyKcal')) {
    output.energyKcal = sanitizeEnergyValue(source.energyKcal);
  }
  if (source.globalOptOutHint === true) output.globalOptOutHint = true;
  if (source.localCancelHint === true) output.localCancelHint = true;
  if (source.ambiguousTargetHint === true) output.ambiguousTargetHint = true;
  if (source.newRequestHint === true) output.newRequestHint = true;
  if (source.requiresConfirmationHint === true) output.requiresConfirmationHint = true;
  output.semanticTags = sanitizeStringList(source.semanticTags, 8);

  return output;
}

function buildStateSummary(rootDir, userId, nowIso, warnings) {
  return {
    activePendingSummary: buildActivePendingSummary(rootDir, userId, nowIso, warnings),
    activeQuestionSummary: buildActiveQuestionSummary(rootDir, userId, nowIso, warnings),
    latestCanonicalMealSummary: findLatestCanonicalMeal(rootDir, userId, warnings) || {
      hasLatestCanonicalMeal: false,
      mealType: null,
      summary: null,
      totalKcal: null,
      dateRef: null,
      syntheticRef: null
    },
    latestPhotoPendingSummary: buildLatestPhotoPendingSummary(rootDir, userId, nowIso, warnings)
  };
}

function sanitizeInputSummary(options) {
  const source = isPlainObject(options) ? options : {};
  return {
    inputModality: sanitizeInputModality(source.inputModality),
    textSummary: sanitizeText(source.textSummary || source.messageText, 120),
    normalizedIntentHints: sanitizeIntentHints(source.normalizedIntentHints)
  };
}

function buildSafeShadowSummary(options) {
  const source = isPlainObject(options) ? options : {};
  const warnings = [];
  const nowIso = sanitizeText(source.nowIso, 40) || new Date().toISOString();
  const inputSummary = sanitizeInputSummary(source.inputSummary || source);
  const stateSummary = source.stateSummary
    ? cloneJson(source.stateSummary)
    : buildStateSummary(source.rootDir, source.userId, nowIso, warnings);

  const normalizedStateSummary = {
    activePendingSummary: Object.assign({
      hasActivePending: false,
      pendingType: null,
      awaitingConfirmation: false,
      count: 0,
      summary: null,
      syntheticRef: null
    }, cloneJson(stateSummary.activePendingSummary || {})),
    activeQuestionSummary: Object.assign({
      hasActiveQuestion: false,
      questionType: null,
      expectedAnswerType: null,
      questionSummary: null,
      syntheticRef: null
    }, cloneJson(stateSummary.activeQuestionSummary || {})),
    latestCanonicalMealSummary: Object.assign({
      hasLatestCanonicalMeal: false,
      mealType: null,
      summary: null,
      totalKcal: null,
      dateRef: null,
      syntheticRef: null
    }, cloneJson(stateSummary.latestCanonicalMealSummary || {})),
    latestPhotoPendingSummary: Object.assign({
      hasLatestPhotoPending: false,
      pendingType: null,
      summary: null,
      photoType: null,
      syntheticRef: null
    }, cloneJson(stateSummary.latestPhotoPendingSummary || {}))
  };

  const derivedCandidateTargets = source.candidateTargets
    ? cloneJson(source.candidateTargets)
    : candidateTargets.buildCandidateTargetsFromSummary(normalizedStateSummary);

  return {
    providerLabel: 'temporary_safe_shadow_summary_builder',
    inputSummary,
    stateSummary: normalizedStateSummary,
    candidateTargets: derivedCandidateTargets,
    warnings
  };
}

module.exports = {
  buildSafeShadowSummary
};
