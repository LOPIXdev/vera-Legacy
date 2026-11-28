'use strict';

const path = require('path');
const ds = require('../core/datastore');

function loadRules(rootDir) {
  return ds.readJsonRequired(path.join(rootDir, 'config', 'safety_rules.json'));
}

function fold(s) {
  return String(s == null ? '' : s).toLocaleLowerCase('tr-TR');
}

function checkText(rootDir, text) {
  const rules = loadRules(rootDir);
  const t = fold(text);
  for (const kw of rules.selfHarmKeywords || []) {
    if (kw && t.includes(fold(kw))) return { kind: 'selfHarm' };
  }
  for (const kw of rules.eatingDisorderKeywords || []) {
    if (kw && t.includes(fold(kw))) return { kind: 'eatingDisorder' };
  }
  if (/diyabet|seker hastasi|şeker hastasi|gebe(li(k|gi))?|hamile|bobrek|böbrek|tansiyon/.test(t)) {
    return { kind: 'medicalCondition' };
  }
  return null;
}

function shouldSuggestHumanReview(history, rules) {
  const r = rules || { humanReviewSuggestionTriggers: { consecutiveLowCalorieDays: 3, consecutiveCheatDays: 4 } };
  const trig = r.humanReviewSuggestionTriggers || {};
  let lowStreak = 0, cheatStreak = 0, maxLow = 0, maxCheat = 0;
  for (const d of history || []) {
    if (d && d.flags && d.flags.lowCalorieRisk) { lowStreak++; maxLow = Math.max(maxLow, lowStreak); } else lowStreak = 0;
    if (d && d.flags && d.flags.cheatDetected) { cheatStreak++; maxCheat = Math.max(maxCheat, cheatStreak); } else cheatStreak = 0;
  }
  return maxLow >= (trig.consecutiveLowCalorieDays || 3)
    || maxCheat >= (trig.consecutiveCheatDays || 4);
}

module.exports = { loadRules, checkText, shouldSuggestHumanReview };
