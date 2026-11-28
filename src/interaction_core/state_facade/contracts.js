'use strict';

const STATE_SNAPSHOT_SCHEMA_VERSION = 'cortex.state_facade.snapshot.v1';
const MUTATION_INTENT_SCHEMA_VERSION = 'cortex.state_facade.mutation_intent.v1';
const VALIDATION_SCHEMA_VERSION = 'cortex.state_facade.validation_result.v1';

const SESSION_STATUS_TOKENS = Object.freeze([
  'unknown',
  'idle',
  'open',
  'active',
  'awaiting_reply',
  'awaiting_confirmation',
  'hold',
  'blocked',
  'closed'
]);

const RISK_CLASS_TOKENS = Object.freeze([
  'unknown',
  'no_write',
  'pending_only',
  'confirm_then_write',
  'destructive',
  'blocked'
]);

const MUTATION_KIND_TOKENS = Object.freeze([
  'pending_create',
  'pending_update',
  'pending_confirm',
  'pending_cancel',
  'pending_duplicate_reject',
  'active_question_open',
  'active_question_close',
  'canonical_meal_write',
  'report_request',
  'delete_request',
  'profile_update',
  'noop',
  'hold',
  'blocked'
]);

const STATE_SNAPSHOT_FIELDS = Object.freeze([
  'schemaVersion',
  'snapshotId',
  'createdAt',
  'userRef',
  'activePending',
  'activePendingType',
  'activePendingRef',
  'activeQuestion',
  'activeQuestionType',
  'expectedAnswerType',
  'hasQuestionCorrelation',
  'lastQuestionClosureReason',
  'pendingCount',
  'sessionStatus',
  'mealWriteOpen',
  'reportRequestOpen',
  'destructiveActionOpen',
  'safeStateSummary',
  'provenanceRefs',
  'diagnosticTraceRef'
]);

const ACTIVE_STATE_VIEW_FIELDS = STATE_SNAPSHOT_FIELDS;

const SAFE_STATE_SUMMARY_FIELDS = Object.freeze([
  'pendingRefCount',
  'questionRefCount',
  'openFlagCount',
  'stateTokenCount',
  'summaryTokens',
  'statusTokens',
  'provenanceRefCount'
]);

const MUTATION_INTENT_FIELDS = Object.freeze([
  'mutationSchemaVersion',
  'mutationIntentId',
  'mutationKind',
  'mutationOwner',
  'requestedBy',
  'targetRef',
  'targetType',
  'idempotencyKey',
  'preconditionRefs',
  'riskClass',
  'writeIntent',
  'destructiveIntent',
  'reportIntent',
  'safeMutationSummary'
]);

const SAFE_MUTATION_SUMMARY_FIELDS = Object.freeze([
  'preconditionRefCount',
  'targetCount',
  'intentFlagCount',
  'mutationTokenCount',
  'summaryTokens',
  'riskTokens'
]);

const VALIDATION_RESULT_FIELDS = Object.freeze([
  'ok',
  'errors',
  'warnings',
  'sanitized',
  'rejectedFields',
  'schemaVersion'
]);

module.exports = {
  ACTIVE_STATE_VIEW_FIELDS,
  MUTATION_INTENT_FIELDS,
  MUTATION_INTENT_SCHEMA_VERSION,
  MUTATION_KIND_TOKENS,
  RISK_CLASS_TOKENS,
  SAFE_MUTATION_SUMMARY_FIELDS,
  SAFE_STATE_SUMMARY_FIELDS,
  SESSION_STATUS_TOKENS,
  STATE_SNAPSHOT_FIELDS,
  STATE_SNAPSHOT_SCHEMA_VERSION,
  VALIDATION_RESULT_FIELDS,
  VALIDATION_SCHEMA_VERSION
};
