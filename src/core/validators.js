'use strict';

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function isUserId(v) {
  return typeof v === 'string' && /^[a-z0-9_-]{1,40}$/i.test(v);
}

function isProvider(v) {
  return ['whatsapp', 'telegram', 'web', 'cli'].includes(String(v || ''));
}

function clampWeightKg(n) {
  if (!isFiniteNumber(n)) return null;
  if (n < 20 || n > 400) return null;
  return Math.round(n * 10) / 10;
}

function clampSteps(n) {
  if (!isFiniteNumber(n)) return null;
  if (n < 0 || n > 100000) return null;
  return Math.round(n);
}

function clampMinutes(n) {
  if (!isFiniteNumber(n)) return null;
  if (n < 0 || n > 24 * 60) return null;
  return Math.round(n);
}

module.exports = {
  isFiniteNumber,
  isNonEmptyString,
  isUserId,
  isProvider,
  clampWeightKg,
  clampSteps,
  clampMinutes
};
