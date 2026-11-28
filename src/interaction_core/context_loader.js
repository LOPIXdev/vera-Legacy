'use strict';

const { summarizeStateAndPending, detectStatePendingMismatch, shouldFailSafeForStateMismatch } = require('./state_facade');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function loadInteractionContext(input) {
  const stateSummary = summarizeStateAndPending(input);
  const mismatch = detectStatePendingMismatch(stateSummary);
  return {
    input,
    stateSummary,
    mismatch,
    failSafe: shouldFailSafeForStateMismatch(stateSummary)
  };
}

function validateLoadedContext(context) {
  const errors = [];
  if (!isPlainObject(context)) errors.push('context must be an object');
  if (!isPlainObject(context && context.stateSummary)) errors.push('stateSummary must be an object');
  if (!isPlainObject(context && context.mismatch)) errors.push('mismatch must be an object');
  if (typeof (context && context.failSafe) !== 'boolean') errors.push('failSafe must be boolean');
  return { ok: errors.length === 0, errors };
}

module.exports = {
  loadInteractionContext,
  validateLoadedContext
};
