'use strict';

const INPUT_ENVELOPE_SCHEMA_VERSION = 'cortex.semantic_input_envelope.v1';
const SEMANTIC_DECISION_SCHEMA_VERSION = 'cortex.semantic_decision_envelope.v1';
const REQUESTED_ACTION_HINT_NOTE = 'requestedActionHint is non-authoritative evidence only';
const DEFAULT_REDACTION_MODE = 'strict_redaction';

const SOURCE_SYSTEM_TOKENS = Object.freeze([
  'unknown',
  'cortex',
  'semantic_front',
  'webhook',
  'whatsapp',
  'voice_pipeline',
  'image_pipeline',
  'manual',
  'test_harness'
]);

const CHANNEL_TOKENS = Object.freeze([
  'unknown',
  'internal',
  'test',
  'cli',
  'local_webhook',
  'whatsapp'
]);

const MODALITY_TOKENS = Object.freeze([
  'unknown',
  'text',
  'voice',
  'image',
  'system',
  'mixed'
]);

const MESSAGE_KIND_TOKENS = Object.freeze([
  'unknown',
  'user_message',
  'provider_event',
  'system_event',
  'diagnostic'
]);

const INPUT_KIND_TOKENS = Object.freeze([
  'unknown',
  'message',
  'transcript_stub',
  'media_stub',
  'provider_stub',
  'diagnostic'
]);

const MEDIA_KIND_TOKENS = Object.freeze([
  'none',
  'unknown',
  'image',
  'audio',
  'video',
  'document',
  'mixed'
]);

const DECISION_OWNER_TOKENS = Object.freeze([
  'unknown',
  'placeholder',
  'cortex',
  'semantic_front'
]);

const DECISION_STATUS_TOKENS = Object.freeze([
  'placeholder',
  'pending_semantic_fill',
  'candidate',
  'ambiguous',
  'needs_clarification',
  'unsupported'
]);

const SEMANTIC_CLASS_TOKENS = Object.freeze([
  'unknown',
  'intake',
  'confirmation',
  'correction',
  'report',
  'support',
  'clarification'
]);

const USER_ACTION_TYPE_TOKENS = Object.freeze([
  'unknown',
  'new_log',
  'confirm',
  'cancel',
  'ask_report',
  'correct',
  'acknowledge',
  'support'
]);

const TARGET_RELATION_TOKENS = Object.freeze([
  'unknown',
  'none',
  'active_pending',
  'active_lifecycle',
  'latest_canonical_record',
  'explicit_target',
  'ambiguous'
]);

const RISK_CLASS_TOKENS = Object.freeze([
  'unclear',
  'no_write',
  'pending_only',
  'confirm_then_write',
  'destructive'
]);

const WRITE_INTENT_TOKENS = Object.freeze([
  'unknown',
  'no_write',
  'pending_only',
  'write_candidate',
  'deferred_write_candidate',
  'destructive_candidate'
]);

const INPUT_ENVELOPE_FIELDS = Object.freeze([
  'schemaVersion',
  'envelopeId',
  'createdAt',
  'sourceSystem',
  'channel',
  'modality',
  'effectiveModality',
  'messageKind',
  'inputKind',
  'inputRef',
  'sourceRef',
  'textLength',
  'transcriptLength',
  'hasTranscript',
  'hasMedia',
  'mediaKind',
  'safeInputSummary',
  'redactionPolicy',
  'provenanceRefs',
  'diagnosticTraceRef'
]);

const SAFE_INPUT_SUMMARY_FIELDS = Object.freeze([
  'textLength',
  'transcriptLength',
  'attachmentCount',
  'mediaPartCount',
  'tokenHints'
]);

const REDACTION_POLICY_FIELDS = Object.freeze([
  'mode',
  'droppedFieldCount',
  'reasonCodes'
]);

const SEMANTIC_DECISION_FIELDS = Object.freeze([
  'decisionSchemaVersion',
  'decisionOwner',
  'decisionStatus',
  'semanticClass',
  'userActionType',
  'targetRelation',
  'targetConfidence',
  'ambiguityReason',
  'riskClass',
  'writeIntent',
  'destructiveIntent',
  'reportIntent',
  'supportIntent',
  'clarificationIntent',
  'evidenceRefs',
  'evidenceSummary',
  'requestedActionHint'
]);

const EVIDENCE_SUMMARY_FIELDS = Object.freeze([
  'evidenceClass',
  'summaryTokens',
  'refCount',
  'provenanceNote'
]);

const REQUESTED_ACTION_HINT_FIELDS = Object.freeze([
  'hintCode',
  'source',
  'authority',
  'note'
]);

module.exports = {
  CHANNEL_TOKENS,
  DECISION_OWNER_TOKENS,
  DECISION_STATUS_TOKENS,
  DEFAULT_REDACTION_MODE,
  EVIDENCE_SUMMARY_FIELDS,
  INPUT_ENVELOPE_FIELDS,
  INPUT_ENVELOPE_SCHEMA_VERSION,
  INPUT_KIND_TOKENS,
  MEDIA_KIND_TOKENS,
  MESSAGE_KIND_TOKENS,
  MODALITY_TOKENS,
  REDACTION_POLICY_FIELDS,
  REQUESTED_ACTION_HINT_FIELDS,
  REQUESTED_ACTION_HINT_NOTE,
  RISK_CLASS_TOKENS,
  SAFE_INPUT_SUMMARY_FIELDS,
  SEMANTIC_CLASS_TOKENS,
  SEMANTIC_DECISION_FIELDS,
  SEMANTIC_DECISION_SCHEMA_VERSION,
  SOURCE_SYSTEM_TOKENS,
  TARGET_RELATION_TOKENS,
  USER_ACTION_TYPE_TOKENS,
  WRITE_INTENT_TOKENS
};
