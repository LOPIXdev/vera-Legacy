'use strict';

// Deprecated compatibility boundary for legacy runtime user-understanding hardcode.
// Do not expand these patterns with new food words, phrases, or sentence fixes.
// Remove or migrate them only after central semantic owner takeover is proven stable.

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

const LEGACY_MEAL_CONTEXT_SIGNAL_RE = /(y(edim|iyorum|dim)|i[çc](tim|iyorum)|kahvalt|ogle|öğle|aksam|akşam|sabah|az önce|az once|bug[uü]n)/;
const LEGACY_MEAL_SEMANTIC_FALLBACK_CONTEXT_SIGNAL_RE = /(y(edim|iyorum|dim)|i[çc](tim|iyorum)|kahvalt|sabah|ogle|öğle|aksam|akşam|ara ogun|ara öğün|az önce|az once|bug[uü]n)/;
const LEGACY_SEMANTIC_INTAKE_MEAL_KEYWORD_RE = /(yumurta|ekmek|peynir|tavuk|pilav|salata|corba|çorba|yogurt|yoğurt|muz|elma|mandalina|kahve|çay|cay|omelet|ceviz)/;
const LEGACY_MEAL_SEMANTIC_FALLBACK_KEYWORD_RE = /(yumurta|ekmek|tavuk|pilav|yo[gğ]urt|ceviz|kahve|hamburger|salata|corba|çorba|muz|elma|mandalina)/;

function hasLegacyMealContextSignal(text) {
  return LEGACY_MEAL_CONTEXT_SIGNAL_RE.test(fold(text));
}

function hasLegacyMealSemanticFallbackContextSignal(text) {
  return LEGACY_MEAL_SEMANTIC_FALLBACK_CONTEXT_SIGNAL_RE.test(fold(text));
}

function hasLegacySemanticIntakeMealKeywordSignal(text) {
  return LEGACY_SEMANTIC_INTAKE_MEAL_KEYWORD_RE.test(fold(text));
}

function hasLegacyMealSemanticFallbackKeywordSignal(text) {
  return LEGACY_MEAL_SEMANTIC_FALLBACK_KEYWORD_RE.test(fold(text));
}

function hasLegacySemanticIntakeMealSignal(text) {
  return hasLegacyMealContextSignal(text) && hasLegacySemanticIntakeMealKeywordSignal(text);
}

module.exports = {
  LEGACY_MEAL_CONTEXT_SIGNAL_RE,
  LEGACY_MEAL_SEMANTIC_FALLBACK_CONTEXT_SIGNAL_RE,
  LEGACY_SEMANTIC_INTAKE_MEAL_KEYWORD_RE,
  LEGACY_MEAL_SEMANTIC_FALLBACK_KEYWORD_RE,
  hasLegacyMealContextSignal,
  hasLegacyMealSemanticFallbackContextSignal,
  hasLegacySemanticIntakeMealKeywordSignal,
  hasLegacyMealSemanticFallbackKeywordSignal,
  hasLegacySemanticIntakeMealSignal
};
