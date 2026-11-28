'use strict';

const ORCHESTRATION_DECISION_SCHEMA_VERSION = 'orch.interaction_orchestration_decision.v1';

const DECISION_STATUS_TOKENS = Object.freeze([
  'ready_for_handoff',
  'hold',
  'blocked',
  'invalid_input'
]);

const ORCHESTRATION_PATH_TOKENS = Object.freeze([
  'structured_contract_handoff',
  'structured_contract_with_legacy_reference',
  'structured_hold_handoff',
  'structured_blocked_handoff',
  'blocked_fail_closed'
]);

const HANDOFF_MODE_TOKENS = Object.freeze([
  'none',
  'contract_only',
  'contract_with_legacy_reference'
]);

const EXECUTOR_BOUNDARY_TOKENS = Object.freeze([
  'non_executing_contract_only'
]);

const SAFETY_CLASS_TOKENS = Object.freeze([
  'no_execute',
  'hold_no_execute',
  'blocked_no_execute',
  'fail_closed'
]);

const ORCHESTRATION_DECISION_FIELDS = Object.freeze([
  'schemaVersion',
  'orchestrationDecisionId',
  'decisionStatus',
  'orchestrationPath',
  'handoffMode',
  'executorBoundary',
  'safetyClass',
  'semanticDecisionRef',
  'stateSnapshotRef',
  'tcorePlanRef',
  'legacyResultRef',
  'safeReplyDirective',
  'blockedReason',
  'holdReason',
  'warnings',
  'diagnosticSummary',
  'provenanceSummary'
]);

const SAFE_REPLY_DIRECTIVE_FIELDS = Object.freeze([
  'replyClass',
  'directiveToken',
  'nonAuthoritativeHintPresent',
  'requiresHumanReview'
]);

const DIAGNOSTIC_SUMMARY_FIELDS = Object.freeze([
  'summaryType',
  'inputStatus',
  'warningCount',
  'rejectedFieldCount',
  'diagnosticRefCount',
  'inputSchemaRefs'
]);

const PROVENANCE_SUMMARY_FIELDS = Object.freeze([
  'semanticSource',
  'stateSnapshotStatus',
  'tcorePlanStatus',
  'usedLegacyReference',
  'diagnosticRefCount',
  'noteTokens'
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
  DECISION_STATUS_TOKENS,
  DIAGNOSTIC_SUMMARY_FIELDS,
  EXECUTOR_BOUNDARY_TOKENS,
  HANDOFF_MODE_TOKENS,
  ORCHESTRATION_DECISION_FIELDS,
  ORCHESTRATION_DECISION_SCHEMA_VERSION,
  ORCHESTRATION_PATH_TOKENS,
  PROVENANCE_SUMMARY_FIELDS,
  SAFETY_CLASS_TOKENS,
  SAFE_REPLY_DIRECTIVE_FIELDS,
  VALIDATION_RESULT_FIELDS
};
