'use strict';

const ds = require('../core/datastore');
const time = require('../core/time_utils');

function onboardingPath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'onboarding.json');
}

function defaultOnboarding() {
  return {
    status: 'not_started',
    requiredFields: [
      'displayName',
      'ageOrBirthYear',
      'sex',
      'heightCm',
      'currentWeightKg',
      'targetWeightKg',
      'goalType',
      'approximateActivityLevel',
      'averageSleepHours',
      'medicalOrSpecialConditionNote',
      'dislikedFoods',
      'reminderPreference',
      'preferredTone'
    ],
    completedFields: [],
    missingFields: [
      'displayName',
      'ageOrBirthYear',
      'sex',
      'heightCm',
      'currentWeightKg',
      'targetWeightKg',
      'goalType',
      'approximateActivityLevel',
      'averageSleepHours',
      'medicalOrSpecialConditionNote',
      'dislikedFoods',
      'reminderPreference',
      'preferredTone'
    ],
    lastPromptedAt: null,
    notes: ''
  };
}

function load(rootDir, userId) {
  const r = ds.readJsonSafe(onboardingPath(rootDir, userId), defaultOnboarding());
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function save(rootDir, userId, data) {
  ds.writeJsonAtomic(onboardingPath(rootDir, userId), data);
}

function markPrompted(rootDir, userId) {
  const data = load(rootDir, userId);
  data.lastPromptedAt = time.nowIso();
  save(rootDir, userId, data);
  return data;
}

module.exports = { onboardingPath, defaultOnboarding, load, save, markPrompted };
