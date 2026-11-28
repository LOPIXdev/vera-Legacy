'use strict';

const EXECUTOR_ALLOWLIST = Object.freeze([
  'bounded_reply',
  'ask_clarification',
  'ask_meal_quantity',
  'ask_meal_correction',
  'ask_correction_for_pending_meal',
  'safety_response',
  'access_response',
  'no_op',
  'open_meal_pending',
  'update_meal_draft_pending',
  'ask_meal_confirmation',
  'cancel_pending',
  'retry_pending_interpretation',
  'confirm_pending',
  'reject_pending_confirmation',
  'duplicate_confirm_noop',
  'write_confirmed_meal',
  'compute_daily_report',
  'compute_weekly_report',
  'answer_nutrition_question_no_write',
  'mark_memory_candidate_only'
]);

const CANONICAL_WRITE_EXECUTORS = new Set([
  'write_confirmed_meal'
]);

const MUTATING_EXECUTORS = new Set([
  'open_meal_pending',
  'update_meal_draft_pending',
  'cancel_pending',
  'retry_pending_interpretation',
  'confirm_pending',
  'write_confirmed_meal'
]);

function isAllowedExecutor(value) {
  return typeof value === 'string' && EXECUTOR_ALLOWLIST.includes(value);
}

function isCanonicalWriteExecutor(value) {
  return typeof value === 'string' && CANONICAL_WRITE_EXECUTORS.has(value);
}

function isMutatingExecutor(value) {
  return typeof value === 'string' && MUTATING_EXECUTORS.has(value);
}

module.exports = {
  EXECUTOR_ALLOWLIST,
  CANONICAL_WRITE_EXECUTORS,
  MUTATING_EXECUTORS,
  isAllowedExecutor,
  isCanonicalWriteExecutor,
  isMutatingExecutor
};
