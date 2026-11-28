'use strict';

const TRANSACTION_REQUEST_SCHEMA_VERSION = 'tcore.transaction_request.v1';
const EXECUTION_PLAN_SCHEMA_VERSION = 'tcore.execution_plan.v1';
const REQUESTED_ACTION_HINT_NOTE = 'requestedActionHint is non-authoritative evidence only';

const USER_ACTION_TYPES = Object.freeze([
  'new_log',
  'confirm',
  'cancel',
  'ask_report',
  'correct',
  'acknowledge',
  'unknown'
]);

const TARGET_RELATIONS = Object.freeze([
  'none',
  'active_pending',
  'active_lifecycle',
  'latest_canonical_meal',
  'explicit_target',
  'ambiguous'
]);

const RISK_CLASSES = Object.freeze([
  'no_write',
  'pending_only',
  'confirm_then_write',
  'destructive',
  'unclear'
]);

const MODALITY_TOKENS = Object.freeze([
  'text',
  'voice',
  'image',
  'system',
  'unknown'
]);

const EXECUTION_OPERATIONS = Object.freeze([
  'noop',
  'record_meal',
  'confirm_pending',
  'cancel_pending',
  'build_daily_report',
  'build_weekly_report',
  'delete_latest_meal',
  'update_profile'
]);

const EXECUTION_PLAN_STATUSES = Object.freeze([
  'noop',
  'blocked',
  'hold',
  'allowed'
]);

function clonePlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.assign({}, value);
}

function cloneArray(items) {
  return Array.isArray(items) ? items.map(item => clonePlainObject(item) || item) : [];
}

function createExecutionPlan(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    schemaVersion: EXECUTION_PLAN_SCHEMA_VERSION,
    operation: typeof src.operation === 'string' ? src.operation : 'noop',
    operationStatus: typeof src.operationStatus === 'string' ? src.operationStatus : 'noop',
    preconditions: cloneArray(src.preconditions),
    oneTimeExecutionToken: src.oneTimeExecutionToken == null ? null : String(src.oneTimeExecutionToken),
    idempotencyKey: src.idempotencyKey == null ? null : String(src.idempotencyKey),
    executorName: typeof src.executorName === 'string' && src.executorName.trim()
      ? src.executorName.trim()
      : 'tcore.transaction_manager.noop',
    safeReplyDirective: clonePlainObject(src.safeReplyDirective) || {
      replyClass: 'safe_noop',
      note: REQUESTED_ACTION_HINT_NOTE
    },
    blockedReason: src.blockedReason == null ? null : String(src.blockedReason),
    holdReason: src.holdReason == null ? null : String(src.holdReason),
    auditSummary: clonePlainObject(src.auditSummary),
    provenanceSummary: clonePlainObject(src.provenanceSummary)
  };
}

module.exports = {
  TRANSACTION_REQUEST_SCHEMA_VERSION,
  EXECUTION_PLAN_SCHEMA_VERSION,
  REQUESTED_ACTION_HINT_NOTE,
  USER_ACTION_TYPES,
  TARGET_RELATIONS,
  RISK_CLASSES,
  MODALITY_TOKENS,
  EXECUTION_OPERATIONS,
  EXECUTION_PLAN_STATUSES,
  createExecutionPlan
};
