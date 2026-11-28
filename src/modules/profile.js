'use strict';

const path = require('path');

const ds = require('../core/datastore');
const time = require('../core/time_utils');
const weight = require('./weight');

const ALLOWED_PRIMARY_GOALS = ['lose_weight', 'maintain_weight', 'gain_weight', 'improve_habits', 'unknown'];
const ALLOWED_ACTIVITY_LEVELS = ['low', 'medium', 'high', 'unknown'];
const ALLOWED_SEX_VALUES = ['female', 'male', 'other', 'unknown'];
const GOAL_RUNTIME_DEFAULTS = Object.freeze({
  goalType: 'weight_loss',
  targetCaloriesKcal: 1900,
  proteinTargetG: 110,
  stepTarget: 8000,
  sleepTargetHours: 7.5,
  preferredPace: 'normal'
});
const EXPLICIT_PROFILE_GOAL_FIELDS = Object.freeze([
  'targetCaloriesKcal',
  'proteinTargetG',
  'sleepTargetHours'
]);
const PROFILE_LIST_MAX_CHARS = 32;
const PROFILE_LIST_MAX_WORDS = 4;
const PROFILE_LIST_UNSAFE_PATTERNS = [
  /boyundayım|boyundayim/,
  /kiloyum/,
  /düşmek istiyorum|dusmek istiyorum/,
  /şu an|su an/,
  /hedef/,
  /sevmem/,
  /alerjim var/,
  /profil/,
  /kurulum/
];
const PROFILE_LIST_CONCEPT_PATTERNS = [
  /boy|cm|santim|santimetre/,
  /kilo|kg/,
  /hedef|düşmek|dusmek|goal/,
  /alerji/,
  /profil|kurulum/
];

function profilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'profile.json');
}

function goalsPath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'goals.json');
}

function preferencesPath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'preferences.json');
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function roundOne(value) {
  return Math.round(value * 10) / 10;
}

function currentYear(nowIso) {
  const d = nowIso ? new Date(nowIso) : time.now();
  return d.getUTCFullYear();
}

function defaultProfile(userId, displayName, nowIso) {
  const ts = nowIso || time.nowIso();
  return {
    userId: userId || null,
    displayName: displayName || 'User',
    language: 'tr',
    heightCm: null,
    birthYear: null,
    age: null,
    sex: 'unknown',
    goalWeightKg: null,
    primaryGoal: 'unknown',
    activityLevel: 'unknown',
    targetCaloriesKcal: null,
    proteinTargetG: null,
    sleepGoalHours: null,
    dislikedFoods: [],
    allergies: [],
    dietaryPreferences: [],
    reminderPreferences: {
      morning: false,
      evening: false
    },
    updatedAt: ts,
    createdAt: ts
  };
}

function defaultGoals(nowIso) {
  const ts = nowIso || time.nowIso();
  return {
    goalType: GOAL_RUNTIME_DEFAULTS.goalType,
    startWeightKg: null,
    currentWeightKg: null,
    targetWeightKg: null,
    targetCaloriesKcal: null,
    proteinTargetG: null,
    stepTarget: GOAL_RUNTIME_DEFAULTS.stepTarget,
    sleepTargetHours: null,
    preferredPace: GOAL_RUNTIME_DEFAULTS.preferredPace,
    explicitProfileTargets: [],
    updatedAt: ts
  };
}

function defaultPreferences() {
  return {
    tone: 'neutral',
    dislikedFoods: [],
    allergiesOrRestrictions: [],
    dietStyle: null,
    mealPattern: null,
    reminderPreferences: {
      morning: false,
      evening: false
    },
    quietMode: false,
    optOut: false,
    dashboardConsent: false,
    whatsappReminderConsent: false,
    dietitianReviewConsent: false,
    notes: ''
  };
}

function loadJsonOrDefault(filePath, defaultValue, label) {
  const r = ds.readJsonSafe(filePath, cloneJson(defaultValue));
  if (!r.ok) {
    throw new Error(`Corrupt ${label} JSON: ${r.error}`);
  }
  return r.data;
}

function normalizeNullableString(value) {
  const text = normalizeText(value);
  return text ? text : null;
}

function normalizeList(value) {
  const raw = Array.isArray(value)
    ? value
    : normalizeText(value)
      ? String(value).split(/[;,]/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const cleaned = fold(item)
      .replace(/\s+/g, ' ')
      .replace(/^[,.\-:;]+|[,.\-:;]+$/g, '')
      .trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function countWords(text) {
  return normalizeText(text).split(/\s+/).filter(Boolean).length;
}

function classifyUnsafeProfileListItem(item) {
  const raw = normalizeText(item);
  const normalized = fold(raw)
    .replace(/\s+/g, ' ')
    .replace(/^[,.\-:;]+|[,.\-:;]+$/g, '')
    .trim();

  if (!normalized) return { accepted: false, reason: 'empty_item', normalized: '' };
  if (normalized.length > PROFILE_LIST_MAX_CHARS) {
    return { accepted: false, reason: 'item_too_long', normalized };
  }
  if (countWords(normalized) > PROFILE_LIST_MAX_WORDS) {
    return { accepted: false, reason: 'item_too_many_words', normalized };
  }
  if (/\d/.test(normalized)) {
    return { accepted: false, reason: 'item_contains_number', normalized };
  }
  if (/[.!?;,]/.test(normalized)) {
    return { accepted: false, reason: 'item_sentence_like', normalized };
  }
  if (PROFILE_LIST_UNSAFE_PATTERNS.some(pattern => pattern.test(normalized))) {
    return { accepted: false, reason: 'item_contains_context_phrase', normalized };
  }

  let conceptHits = 0;
  for (const pattern of PROFILE_LIST_CONCEPT_PATTERNS) {
    if (pattern.test(normalized)) conceptHits += 1;
  }
  if (conceptHits >= 2) {
    return { accepted: false, reason: 'item_multiple_profile_concepts', normalized };
  }
  if (/(istiyorum|olmalı|olmali|yapayım|yapalim|var|yok)\b/.test(normalized)) {
    return { accepted: false, reason: 'item_sentence_like', normalized };
  }

  return { accepted: true, normalized };
}

function sanitizeProfileListField(field, value) {
  const rawList = Array.isArray(value)
    ? value
    : normalizeText(value)
      ? String(value).split(/[;,]/)
      : [];
  const accepted = [];
  const rejected = [];
  const seen = new Set();

  for (const item of rawList) {
    const verdict = classifyUnsafeProfileListItem(item);
    if (!verdict.accepted) {
      rejected.push({ field, reason: verdict.reason, item: normalizeText(item) });
      continue;
    }
    if (seen.has(verdict.normalized)) continue;
    seen.add(verdict.normalized);
    accepted.push(verdict.normalized);
  }

  return {
    accepted,
    rejected
  };
}

function normalizeReminderPreferences(value) {
  const src = value && typeof value === 'object' ? value : {};
  return {
    morning: src.morning === true,
    evening: src.evening === true
  };
}

function normalizeExplicitProfileTargets(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const field = normalizeText(item);
    if (!EXPLICIT_PROFILE_GOAL_FIELDS.includes(field) || seen.has(field)) continue;
    seen.add(field);
    out.push(field);
  }
  return out;
}

function primaryGoalFromGoalType(goalType) {
  const goal = normalizeText(goalType);
  if (goal === 'weight_loss') return 'lose_weight';
  if (goal === 'maintain') return 'maintain_weight';
  if (goal === 'weight_gain') return 'gain_weight';
  if (goal === 'habits') return 'improve_habits';
  return 'unknown';
}

function goalTypeFromPrimaryGoal(primaryGoal) {
  const goal = normalizeText(primaryGoal);
  if (goal === 'lose_weight') return 'weight_loss';
  if (goal === 'maintain_weight') return 'maintain';
  if (goal === 'gain_weight') return 'weight_gain';
  if (goal === 'improve_habits') return 'habits';
  return 'weight_loss';
}

function normalizeProfileLayer(raw, userId) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = defaultProfile(userId, src.displayName || userId || 'User', src.createdAt || time.nowIso());
  const sex = normalizeSex(src.sex);
  const primaryGoal = normalizePrimaryGoal(src.primaryGoal);
  const activityLevel = normalizeActivityLevel(src.activityLevel);
  return Object.assign(base, src, {
    userId: normalizeNullableString(src.userId) || userId || null,
    displayName: normalizeNullableString(src.displayName) || base.displayName,
    language: normalizeNullableString(src.language) || 'tr',
    heightCm: normalizePersistedNumber(src.heightCm),
    birthYear: normalizePersistedInteger(src.birthYear),
    age: normalizePersistedInteger(src.age),
    sex,
    goalWeightKg: normalizePersistedNumber(src.goalWeightKg),
    primaryGoal,
    activityLevel,
    targetCaloriesKcal: normalizePersistedInteger(src.targetCaloriesKcal),
    proteinTargetG: normalizePersistedInteger(src.proteinTargetG),
    sleepGoalHours: normalizePersistedNumber(src.sleepGoalHours),
    dislikedFoods: normalizeList(src.dislikedFoods),
    allergies: normalizeList(src.allergies),
    dietaryPreferences: normalizeList(src.dietaryPreferences),
    reminderPreferences: normalizeReminderPreferences(src.reminderPreferences),
    updatedAt: normalizeNullableString(src.updatedAt) || base.updatedAt,
    createdAt: normalizeNullableString(src.createdAt) || base.createdAt
  });
}

function normalizeGoalsLayer(raw, options) {
  const opts = options || {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = defaultGoals(src.updatedAt || time.nowIso());
  const normalized = Object.assign(base, src, {
    goalType: normalizeNullableString(src.goalType) || base.goalType,
    startWeightKg: normalizePersistedNumber(src.startWeightKg),
    currentWeightKg: normalizePersistedNumber(src.currentWeightKg),
    targetWeightKg: normalizePersistedNumber(src.targetWeightKg),
    targetCaloriesKcal: normalizePersistedInteger(src.targetCaloriesKcal),
    proteinTargetG: normalizePersistedInteger(src.proteinTargetG),
    stepTarget: normalizePersistedInteger(src.stepTarget) || base.stepTarget,
    sleepTargetHours: normalizePersistedNumber(src.sleepTargetHours),
    preferredPace: normalizeNullableString(src.preferredPace) || base.preferredPace,
    explicitProfileTargets: normalizeExplicitProfileTargets(src.explicitProfileTargets),
    updatedAt: normalizeNullableString(src.updatedAt) || base.updatedAt
  });
  return opts.applyRuntimeDefaults ? applyGoalRuntimeDefaults(normalized) : normalized;
}

function applyGoalRuntimeDefaults(goals) {
  const src = goals && typeof goals === 'object' ? goals : {};
  return Object.assign({}, src, {
    goalType: normalizeNullableString(src.goalType) || GOAL_RUNTIME_DEFAULTS.goalType,
    targetCaloriesKcal: src.targetCaloriesKcal != null ? src.targetCaloriesKcal : GOAL_RUNTIME_DEFAULTS.targetCaloriesKcal,
    proteinTargetG: src.proteinTargetG != null ? src.proteinTargetG : GOAL_RUNTIME_DEFAULTS.proteinTargetG,
    stepTarget: src.stepTarget != null ? src.stepTarget : GOAL_RUNTIME_DEFAULTS.stepTarget,
    sleepTargetHours: src.sleepTargetHours != null ? src.sleepTargetHours : GOAL_RUNTIME_DEFAULTS.sleepTargetHours,
    preferredPace: normalizeNullableString(src.preferredPace) || GOAL_RUNTIME_DEFAULTS.preferredPace,
    explicitProfileTargets: normalizeExplicitProfileTargets(src.explicitProfileTargets)
  });
}

function hasExplicitProfileTarget(goals, fieldName) {
  const src = goals && typeof goals === 'object' ? goals : {};
  const explicit = normalizeExplicitProfileTargets(src.explicitProfileTargets);
  if (explicit.includes(fieldName)) return true;
  const value = src[fieldName];
  if (value == null) return false;
  return value !== GOAL_RUNTIME_DEFAULTS[fieldName];
}

function setExplicitProfileTarget(goals, fieldName, enabled) {
  const current = normalizeExplicitProfileTargets(goals.explicitProfileTargets);
  const next = enabled
    ? current.concat(fieldName)
    : current.filter(item => item !== fieldName);
  goals.explicitProfileTargets = normalizeExplicitProfileTargets(next);
}

function stripImplicitProfileTargets(profileData, goalsData) {
  if (profileData.targetCaloriesKcal == null && !hasExplicitProfileTarget(goalsData, 'targetCaloriesKcal')) {
    goalsData.targetCaloriesKcal = null;
    setExplicitProfileTarget(goalsData, 'targetCaloriesKcal', false);
  }
  if (profileData.proteinTargetG == null && !hasExplicitProfileTarget(goalsData, 'proteinTargetG')) {
    goalsData.proteinTargetG = null;
    setExplicitProfileTarget(goalsData, 'proteinTargetG', false);
  }
  if (profileData.sleepGoalHours == null && !hasExplicitProfileTarget(goalsData, 'sleepTargetHours')) {
    goalsData.sleepTargetHours = null;
    setExplicitProfileTarget(goalsData, 'sleepTargetHours', false);
  }
}

function resolveCanonicalTargetValue(profileValue, goals, goalFieldName) {
  if (profileValue != null) return profileValue;
  return hasExplicitProfileTarget(goals, goalFieldName) ? goals[goalFieldName] : null;
}

function normalizePreferencesLayer(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = defaultPreferences();
  return Object.assign(base, src, {
    tone: normalizeNullableString(src.tone) || base.tone,
    dislikedFoods: normalizeList(src.dislikedFoods),
    allergiesOrRestrictions: normalizeList(src.allergiesOrRestrictions),
    dietStyle: normalizeNullableString(src.dietStyle),
    mealPattern: normalizeNullableString(src.mealPattern),
    reminderPreferences: normalizeReminderPreferences(src.reminderPreferences),
    quietMode: src.quietMode === true,
    optOut: src.optOut === true,
    dashboardConsent: src.dashboardConsent === true,
    whatsappReminderConsent: src.whatsappReminderConsent === true,
    dietitianReviewConsent: src.dietitianReviewConsent === true,
    notes: normalizeNullableString(src.notes) || ''
  });
}

function normalizePersistedInteger(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.round(num);
}

function normalizePersistedNumber(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return roundOne(num);
}

function normalizeSex(value) {
  const v = fold(value);
  if (!v) return 'unknown';
  if (['female', 'kadin', 'kadın', 'woman'].includes(v)) return 'female';
  if (['male', 'erkek', 'man'].includes(v)) return 'male';
  if (['other', 'diger', 'diğer', 'nonbinary', 'non-binary'].includes(v)) return 'other';
  if (ALLOWED_SEX_VALUES.includes(v)) return v;
  return 'unknown';
}

function normalizePrimaryGoal(value) {
  const v = fold(value);
  if (!v) return 'unknown';
  if (['lose_weight', 'kilo_vermek', 'zayiflamak', 'zayıflamak'].includes(v)) return 'lose_weight';
  if (['maintain_weight', 'kiloyu_korumak', 'korumak'].includes(v)) return 'maintain_weight';
  if (['gain_weight', 'kilo_almak'].includes(v)) return 'gain_weight';
  if (['improve_habits', 'duzenli_yasam', 'düzenli_yaşam', 'habit'].includes(v)) return 'improve_habits';
  if (ALLOWED_PRIMARY_GOALS.includes(v)) return v;
  return 'unknown';
}

function normalizeActivityLevel(value) {
  const v = fold(value);
  if (!v) return 'unknown';
  if (['low', 'dusuk', 'düşük', 'az'].includes(v)) return 'low';
  if (['medium', 'orta', 'normal'].includes(v)) return 'medium';
  if (['high', 'yuksek', 'yüksek', 'cok', 'çok'].includes(v)) return 'high';
  if (ALLOWED_ACTIVITY_LEVELS.includes(v)) return v;
  return 'unknown';
}

function buildCanonicalProfile(state) {
  const s = state || {};
  const baseProfile = normalizeProfileLayer(s.profile, s.profile && s.profile.userId);
  const goals = normalizeGoalsLayer(s.goals);
  const preferences = normalizePreferencesLayer(s.preferences);
  const dietaryPreferences = normalizeList(baseProfile.dietaryPreferences.length
    ? baseProfile.dietaryPreferences
    : preferences.dietStyle
      ? [preferences.dietStyle]
      : []);

  return {
    userId: baseProfile.userId,
    displayName: baseProfile.displayName,
    language: baseProfile.language,
    heightCm: baseProfile.heightCm,
    birthYear: baseProfile.birthYear,
    age: baseProfile.age,
    sex: baseProfile.sex,
    goalWeightKg: baseProfile.goalWeightKg != null ? baseProfile.goalWeightKg : goals.targetWeightKg,
    primaryGoal: baseProfile.primaryGoal !== 'unknown' ? baseProfile.primaryGoal : primaryGoalFromGoalType(goals.goalType),
    activityLevel: baseProfile.activityLevel,
    targetCaloriesKcal: resolveCanonicalTargetValue(baseProfile.targetCaloriesKcal, goals, 'targetCaloriesKcal'),
    proteinTargetG: resolveCanonicalTargetValue(baseProfile.proteinTargetG, goals, 'proteinTargetG'),
    sleepGoalHours: resolveCanonicalTargetValue(baseProfile.sleepGoalHours, goals, 'sleepTargetHours'),
    dislikedFoods: baseProfile.dislikedFoods.length ? baseProfile.dislikedFoods : preferences.dislikedFoods,
    allergies: baseProfile.allergies.length ? baseProfile.allergies : preferences.allergiesOrRestrictions,
    dietaryPreferences,
    reminderPreferences: baseProfile.reminderPreferences || preferences.reminderPreferences,
    updatedAt: baseProfile.updatedAt || goals.updatedAt || null,
    currentWeightKg: goals.currentWeightKg
  };
}

function load(rootDir, userId) {
  const profile = normalizeProfileLayer(
    loadJsonOrDefault(profilePath(rootDir, userId), defaultProfile(userId, userId, time.nowIso()), 'profile'),
    userId
  );
  const goals = normalizeGoalsLayer(
    loadJsonOrDefault(goalsPath(rootDir, userId), defaultGoals(time.nowIso()), 'goals'),
    { applyRuntimeDefaults: false }
  );
  const effectiveGoals = applyGoalRuntimeDefaults(goals);
  const preferences = normalizePreferencesLayer(
    loadJsonOrDefault(preferencesPath(rootDir, userId), defaultPreferences(), 'preferences')
  );

  return {
    profile,
    goals,
    effectiveGoals,
    preferences,
    canonical: buildCanonicalProfile({ profile, goals, preferences })
  };
}

function saveProfile(rootDir, userId, profile) {
  const normalized = normalizeProfileLayer(profile, userId);
  normalized.updatedAt = time.nowIso();
  ds.writeJsonAtomic(profilePath(rootDir, userId), normalized);
}

function saveGoals(rootDir, userId, goals) {
  const normalized = normalizeGoalsLayer(goals, { applyRuntimeDefaults: false });
  normalized.updatedAt = time.nowIso();
  ds.writeJsonAtomic(goalsPath(rootDir, userId), normalized);
}

function savePreferences(rootDir, userId, preferences) {
  const normalized = normalizePreferencesLayer(preferences);
  ds.writeJsonAtomic(preferencesPath(rootDir, userId), normalized);
}

function parseNumericInput(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value;
  const normalized = String(value).replace(',', '.').trim();
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function clampHeightCm(value) {
  let num = parseNumericInput(value);
  if (!Number.isFinite(num)) return null;
  if (num > 1 && num < 3.5) num = num * 100;
  num = Math.round(num);
  if (num < 100 || num > 230) return null;
  return num;
}

function clampAge(value) {
  const num = Math.round(parseNumericInput(value));
  if (!Number.isFinite(num) || num < 10 || num > 100) return null;
  return num;
}

function clampBirthYear(value, nowIso) {
  const year = Math.round(parseNumericInput(value));
  const maxYear = currentYear(nowIso) - 10;
  if (!Number.isFinite(year) || year < 1920 || year > maxYear) return null;
  return year;
}

function clampWeightRange(value) {
  const num = roundOne(parseNumericInput(value));
  if (!Number.isFinite(num) || num < 30 || num > 250) return null;
  return num;
}

function clampCalories(value) {
  const num = Math.round(parseNumericInput(value));
  if (!Number.isFinite(num) || num < 800 || num > 6000) return null;
  return num;
}

function clampProtein(value) {
  const num = Math.round(parseNumericInput(value));
  if (!Number.isFinite(num) || num < 20 || num > 300) return null;
  return num;
}

function clampSleepHours(value) {
  const num = roundOne(parseNumericInput(value));
  if (!Number.isFinite(num) || num < 3 || num > 14) return null;
  return num;
}

function validateProfileFields(fields, options) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const nowIso = options && options.now ? options.now : time.nowIso();
  const normalizedFields = {};
  const rejectedFields = [];

  function reject(field, reason) {
    rejectedFields.push({ field, reason });
  }

  if (Object.prototype.hasOwnProperty.call(src, 'heightCm')) {
    const heightCm = clampHeightCm(src.heightCm);
    if (heightCm == null) reject('heightCm', 'invalid_height');
    else normalizedFields.heightCm = heightCm;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'age')) {
    const age = clampAge(src.age);
    if (age == null) reject('age', 'invalid_age');
    else normalizedFields.age = age;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'birthYear')) {
    const birthYear = clampBirthYear(src.birthYear, nowIso);
    if (birthYear == null) reject('birthYear', 'invalid_birth_year');
    else normalizedFields.birthYear = birthYear;
  }

  if (normalizedFields.age != null && normalizedFields.birthYear != null) {
    const derivedAge = currentYear(nowIso) - normalizedFields.birthYear;
    if (Math.abs(derivedAge - normalizedFields.age) > 2) {
      reject('age', 'age_birth_year_conflict');
      delete normalizedFields.age;
    }
  } else if (normalizedFields.birthYear != null && normalizedFields.age == null) {
    normalizedFields.age = currentYear(nowIso) - normalizedFields.birthYear;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'sex')) {
    const sex = normalizeSex(src.sex);
    if (sex === 'unknown' && normalizeText(src.sex)) reject('sex', 'invalid_sex');
    else normalizedFields.sex = sex;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'goalWeightKg')) {
    const goalWeightKg = clampWeightRange(src.goalWeightKg);
    if (goalWeightKg == null) reject('goalWeightKg', 'invalid_goal_weight');
    else normalizedFields.goalWeightKg = goalWeightKg;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'currentWeightKg')) {
    const currentWeightKg = clampWeightRange(src.currentWeightKg);
    if (currentWeightKg == null) reject('currentWeightKg', 'invalid_current_weight');
    else normalizedFields.currentWeightKg = currentWeightKg;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'primaryGoal')) {
    const primaryGoal = normalizePrimaryGoal(src.primaryGoal);
    if (primaryGoal === 'unknown' && normalizeText(src.primaryGoal)) reject('primaryGoal', 'invalid_primary_goal');
    else normalizedFields.primaryGoal = primaryGoal;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'activityLevel')) {
    const activityLevel = normalizeActivityLevel(src.activityLevel);
    if (activityLevel === 'unknown' && normalizeText(src.activityLevel)) reject('activityLevel', 'invalid_activity_level');
    else normalizedFields.activityLevel = activityLevel;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'targetCaloriesKcal')) {
    const targetCaloriesKcal = clampCalories(src.targetCaloriesKcal);
    if (targetCaloriesKcal == null) reject('targetCaloriesKcal', 'invalid_target_calories');
    else normalizedFields.targetCaloriesKcal = targetCaloriesKcal;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'proteinTargetG')) {
    const proteinTargetG = clampProtein(src.proteinTargetG);
    if (proteinTargetG == null) reject('proteinTargetG', 'invalid_protein_target');
    else normalizedFields.proteinTargetG = proteinTargetG;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'sleepGoalHours')) {
    const sleepGoalHours = clampSleepHours(src.sleepGoalHours);
    if (sleepGoalHours == null) reject('sleepGoalHours', 'invalid_sleep_goal');
    else normalizedFields.sleepGoalHours = sleepGoalHours;
  }

  if (Object.prototype.hasOwnProperty.call(src, 'dislikedFoods')) {
    const dislikedFoods = sanitizeProfileListField('dislikedFoods', src.dislikedFoods);
    if (dislikedFoods.accepted.length) normalizedFields.dislikedFoods = dislikedFoods.accepted;
    rejectedFields.push(...dislikedFoods.rejected);
  }

  if (Object.prototype.hasOwnProperty.call(src, 'allergies')) {
    const allergies = sanitizeProfileListField('allergies', src.allergies);
    if (allergies.accepted.length) normalizedFields.allergies = allergies.accepted;
    rejectedFields.push(...allergies.rejected);
  }

  if (Object.prototype.hasOwnProperty.call(src, 'dietaryPreferences')) {
    const dietaryPreferences = sanitizeProfileListField('dietaryPreferences', src.dietaryPreferences);
    if (dietaryPreferences.accepted.length) normalizedFields.dietaryPreferences = dietaryPreferences.accepted;
    rejectedFields.push(...dietaryPreferences.rejected);
  }

  if (Object.prototype.hasOwnProperty.call(src, 'reminderPreferences')) {
    normalizedFields.reminderPreferences = normalizeReminderPreferences(src.reminderPreferences);
  }

  if (Object.prototype.hasOwnProperty.call(src, 'language')) {
    normalizedFields.language = normalizeNullableString(src.language) || 'tr';
  }

  return {
    ok: rejectedFields.length === 0,
    normalizedFields,
    rejectedFields
  };
}

function fieldChanged(nextValue, currentValue) {
  return JSON.stringify(nextValue) !== JSON.stringify(currentValue);
}

function applyProfileUpdate(rootDir, userId, fields, options) {
  const state = load(rootDir, userId);
  const validation = validateProfileFields(fields, options);
  const profileData = cloneJson(state.profile);
  const goalsData = cloneJson(state.goals);
  const preferencesData = cloneJson(state.preferences);
  const savedFields = [];

  function saveField(key, target, fieldName, value) {
    if (fieldChanged(value, target[fieldName])) {
      target[fieldName] = value;
      savedFields.push(key);
    }
  }

  const data = validation.normalizedFields;
  if (Object.prototype.hasOwnProperty.call(data, 'language')) saveField('language', profileData, 'language', data.language);
  if (Object.prototype.hasOwnProperty.call(data, 'heightCm')) saveField('heightCm', profileData, 'heightCm', data.heightCm);
  if (Object.prototype.hasOwnProperty.call(data, 'age')) saveField('age', profileData, 'age', data.age);
  if (Object.prototype.hasOwnProperty.call(data, 'birthYear')) saveField('birthYear', profileData, 'birthYear', data.birthYear);
  if (Object.prototype.hasOwnProperty.call(data, 'sex')) saveField('sex', profileData, 'sex', data.sex);

  if (Object.prototype.hasOwnProperty.call(data, 'goalWeightKg')) {
    saveField('goalWeightKg', profileData, 'goalWeightKg', data.goalWeightKg);
    saveField('goalWeightKg', goalsData, 'targetWeightKg', data.goalWeightKg);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'primaryGoal')) {
    saveField('primaryGoal', profileData, 'primaryGoal', data.primaryGoal);
    saveField('primaryGoal', goalsData, 'goalType', goalTypeFromPrimaryGoal(data.primaryGoal));
  }

  if (Object.prototype.hasOwnProperty.call(data, 'activityLevel')) {
    saveField('activityLevel', profileData, 'activityLevel', data.activityLevel);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'targetCaloriesKcal')) {
    saveField('targetCaloriesKcal', profileData, 'targetCaloriesKcal', data.targetCaloriesKcal);
    saveField('targetCaloriesKcal', goalsData, 'targetCaloriesKcal', data.targetCaloriesKcal);
    setExplicitProfileTarget(goalsData, 'targetCaloriesKcal', true);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'proteinTargetG')) {
    saveField('proteinTargetG', profileData, 'proteinTargetG', data.proteinTargetG);
    saveField('proteinTargetG', goalsData, 'proteinTargetG', data.proteinTargetG);
    setExplicitProfileTarget(goalsData, 'proteinTargetG', true);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'sleepGoalHours')) {
    saveField('sleepGoalHours', profileData, 'sleepGoalHours', data.sleepGoalHours);
    saveField('sleepGoalHours', goalsData, 'sleepTargetHours', data.sleepGoalHours);
    setExplicitProfileTarget(goalsData, 'sleepTargetHours', true);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'dislikedFoods')) {
    saveField('dislikedFoods', profileData, 'dislikedFoods', data.dislikedFoods);
    saveField('dislikedFoods', preferencesData, 'dislikedFoods', data.dislikedFoods);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'allergies')) {
    saveField('allergies', profileData, 'allergies', data.allergies);
    saveField('allergies', preferencesData, 'allergiesOrRestrictions', data.allergies);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'dietaryPreferences')) {
    saveField('dietaryPreferences', profileData, 'dietaryPreferences', data.dietaryPreferences);
    saveField('dietaryPreferences', preferencesData, 'dietStyle', data.dietaryPreferences[0] || null);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'reminderPreferences')) {
    saveField('reminderPreferences', profileData, 'reminderPreferences', data.reminderPreferences);
    saveField('reminderPreferences', preferencesData, 'reminderPreferences', data.reminderPreferences);
  }

  let weightEntry = null;
  if (Object.prototype.hasOwnProperty.call(data, 'currentWeightKg')) {
    const ts = options && options.now ? options.now : time.nowIso();
    const dateStr = options && options.dateStr ? options.dateStr : time.localDateString(new Date(ts));
    const runtimeGoalsData = applyGoalRuntimeDefaults(goalsData);
    weightEntry = weight.recordWeight(rootDir, userId, data.currentWeightKg, {
      timestamp: ts,
      dateStr,
      targetCaloriesKcal: runtimeGoalsData.targetCaloriesKcal,
      thresholds: options && options.thresholds
    });
    saveField('currentWeightKg', goalsData, 'currentWeightKg', weightEntry.weightKg);
    if (goalsData.startWeightKg == null) saveField('startWeightKg', goalsData, 'startWeightKg', weightEntry.weightKg);
    savedFields.push('currentWeightKg');
  }

  stripImplicitProfileTargets(profileData, goalsData);

  if (savedFields.some(field => field !== 'currentWeightKg')) {
    saveProfile(rootDir, userId, profileData);
    saveGoals(rootDir, userId, goalsData);
    savePreferences(rootDir, userId, preferencesData);
  } else if (savedFields.includes('currentWeightKg')) {
    saveGoals(rootDir, userId, goalsData);
  }

  return {
    ok: savedFields.length > 0,
    savedFields,
    rejectedFields: validation.rejectedFields,
    weightEntry,
    state: {
      profile: profileData,
      goals: goalsData,
      preferences: preferencesData,
      canonical: buildCanonicalProfile({ profile: profileData, goals: goalsData, preferences: preferencesData })
    }
  };
}

function missingFieldLabels(canonical) {
  const missing = [];
  if (canonical.heightCm == null) missing.push('boy');
  if (canonical.birthYear == null && canonical.age == null) missing.push('yaş veya doğum yılı');
  if (!canonical.sex || canonical.sex === 'unknown') missing.push('cinsiyet');
  if (canonical.goalWeightKg == null) missing.push('hedef kilo');
  if (!canonical.primaryGoal || canonical.primaryGoal === 'unknown') missing.push('ana hedef');
  if (!canonical.activityLevel || canonical.activityLevel === 'unknown') missing.push('aktivite seviyesi');
  if (canonical.targetCaloriesKcal == null) missing.push('kalori hedefi');
  if (canonical.proteinTargetG == null) missing.push('protein hedefi');
  if (canonical.sleepGoalHours == null) missing.push('uyku hedefi');
  return missing;
}

function summarize(rootDir, userId) {
  const state = load(rootDir, userId);
  const canonical = buildCanonicalProfile(state);
  return {
    canonical,
    missingFields: missingFieldLabels(canonical)
  };
}

module.exports = {
  ALLOWED_PRIMARY_GOALS,
  ALLOWED_ACTIVITY_LEVELS,
  ALLOWED_SEX_VALUES,
  profilePath,
  goalsPath,
  preferencesPath,
  defaultProfile,
  defaultGoals,
  defaultPreferences,
  applyGoalRuntimeDefaults,
  load,
  saveProfile,
  saveGoals,
  savePreferences,
  buildCanonicalProfile,
  validateProfileFields,
  applyProfileUpdate,
  summarize,
  normalizePrimaryGoal,
  normalizeActivityLevel,
  normalizeSex,
  sanitizeProfileListField,
  classifyUnsafeProfileListItem
};
