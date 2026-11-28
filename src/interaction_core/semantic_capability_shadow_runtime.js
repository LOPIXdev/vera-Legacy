'use strict';

const crypto = require('crypto');
const path = require('path');

const ds = require('../core/datastore');
const unifiedSemanticEventShadowRuntime = require('./unified_semantic_event_shadow_runtime');
const {
  buildSemanticCapabilityInput
} = require('./semantic_capability_input_builder');
const {
  CAPABILITIES
} = require('./semantic_capability_decision_schema');
const {
  evaluateSemanticCapability
} = require('./unified_semantic_capability_arbiter');
const {
  validateSemanticCapabilityDecision
} = require('./semantic_capability_decision_validator');
const semanticCapabilityLlmAdapter = require('./semantic_capability_llm_adapter');
const reportCandidateProjection = require('./report_candidate_projection');
const targetedReportContractExtractor = require('./targeted_report_contract_extractor');
const targetedReportContractExtractorProvider = require('./targeted_report_contract_extractor_provider');
const localStructuredTrace = require('../observability/local_structured_trace');

const SHADOW_MODE_DISABLED = 'disabled';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const TRACE_RELATIVE_PATH = path.join('runtime', 's6e_capability_shadow', 'events.jsonl');
const CAPABILITY_ADAPTER_MODE_ENV = 'VERA_S6E_CAPABILITY_ADAPTER_MODE';
const CAPABILITY_ADAPTER_TIMEOUT_ENV = 'VERA_S6E_CAPABILITY_ADAPTER_TIMEOUT_MS';
const DEFAULT_CAPABILITY_ADAPTER_TIMEOUT_MS = 6000;
const MIN_CAPABILITY_ADAPTER_TIMEOUT_MS = 500;
const MAX_CAPABILITY_ADAPTER_TIMEOUT_MS = 10000;
const SEMANTIC_CAPABILITY_SUMMARY_SCHEMA_VERSION = 'cortex.semantic_capability_summary.v1';
const SEMANTIC_CAPABILITY_SUMMARY_CAPABILITIES = new Set([
  'no_write_conversation_support',
  'report_generation',
  'unknown_or_insufficient_signal'
]);
const SEMANTIC_CAPABILITY_SUMMARY_STATUSES = new Set([
  'validated',
  'fail_closed'
]);
const SEMANTIC_CAPABILITY_SUMMARY_CONFIDENCE = new Set([
  'high',
  'medium',
  'low',
  'unknown'
]);
const SEMANTIC_CAPABILITY_SUMMARY_PROVENANCE = 'validated_semantic_capability_decision';
const SEMANTIC_CAPABILITY_SUMMARY_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'capabilityToken',
  'decisionStatus',
  'confidenceBand',
  'provenanceToken',
  'noWrite',
  'noExecutor',
  'noMutation',
  'sourceRef',
  'forbiddenFieldCount'
]);
const SEMANTIC_CAPABILITY_SUMMARY_FORBIDDEN_KEYS = new Set([
  'rawText',
  'responseText',
  'userText',
  'userIntentSummary',
  'transcript',
  'providerPayload',
  'phone',
  'waId',
  'sourceMessageId',
  'mediaId',
  'auth',
  'users',
  'runtime',
  'executorInstructions',
  'mutationInstructions',
  'adapterDiagnostic',
  'prompt',
  'input'
]);
const LOW_CONFIDENCE_DIAGNOSTIC_TOKEN_FIELD_ENUMS = Object.freeze({
  rawDecisionPresence: new Set(['present', 'absent']),
  rawDecisionValidationFamily: new Set(['ok', 'invalid_json', 'invalid_schema', 'unsafe_content', 'unknown']),
  preNormalizationCapability: new Set(CAPABILITIES),
  preNormalizationConfidenceBucket: new Set(['high', 'medium', 'low', 'unknown']),
  preNormalizationReportTarget: new Set(['daily', 'weekly', 'unknown', 'absent']),
  normalizationStatus: new Set(['preserved', 'rewritten_to_fail_closed', 'not_applicable']),
  failCloseReasonFamily: new Set([
    'none',
    'low_confidence',
    'invalid_adapter_output',
    'invalid_normalized_decision',
    'timeout',
    'adapter_error'
  ]),
  adapterRequestMode: new Set(['schema', 'json_mime_no_schema', 'prompt_json_only', 'gemini_live', 'disabled', 'mock', 'unknown'])
});
const LOW_CONFIDENCE_DIAGNOSTIC_BOOLEAN_FIELDS = Object.freeze([
  'preNormalizationReportContractPresence',
  'preNormalizationRequestedPeriodPresence',
  'lowConfidenceApplied'
]);
const LOW_CONFIDENCE_DIAGNOSTIC_ARRAY_TOKEN_FIELD_ENUMS = Object.freeze({
  missingRequiredContractFieldFamily: new Set([
    'none',
    'invalid_adapter_output',
    'not_report_generation',
    'report_target_missing',
    'report_contract_missing',
    'target_evidence_missing',
    'requested_period_missing',
    'intent_evidence_missing'
  ])
});
const ADAPTER_ATTEMPT_REQUEST_MODES = new Set(['schema', 'json_mime_no_schema', 'prompt_json_only']);
const ADAPTER_ATTEMPT_OUTCOME_FAMILIES = new Set([
  'success',
  'http_400_retryable',
  'http_non_400',
  'provider_error',
  'parse_error',
  'timeout',
  'network_error',
  'unknown_error',
  'not_attempted'
]);
const ADAPTER_ATTEMPT_HTTP_STATUS_FAMILIES = new Set([
  'http_400',
  'http_4xx_non_400',
  'http_5xx',
  'http_other',
  'none'
]);
const TARGETED_EXTRACTOR_SAFE_REPORT_TARGETS = new Set(['daily', 'weekly']);
const TARGETED_EXTRACTOR_MISSING_TRIGGER_FAMILIES = new Set([
  'report_target_missing',
  'report_contract_missing',
  'target_evidence_missing',
  'requested_period_missing',
  'intent_evidence_missing'
]);
const TARGETED_EXTRACTOR_STATUSES = new Set([
  'not_triggered',
  'not_configured',
  'accepted',
  'rejected',
  'request_failed',
  'timeout',
  'schema_rejected',
  'merge_rejected'
]);
const TARGETED_EXTRACTOR_FAILURE_FAMILIES = new Set([
  'none',
  'not_triggered',
  'not_configured',
  'invalid_trigger',
  'request_failed',
  'timeout',
  'schema_rejected',
  'invalid_output',
  'invalid_schema_version',
  'forbidden_output_field',
  'explicit_non_report',
  'raw_signal_only',
  'ambiguous_contract',
  'no_contract',
  'low_confidence',
  'missing_period',
  'missing_target',
  'missing_contract',
  'target_invalid',
  'weak_provenance',
  'weak_intent',
  'period_anchor_absent',
  'target_period_contradiction',
  'current_period_not_explicit',
  'invalid_period_dates',
  'period_unbound',
  'period_contradiction',
  'unsupported_period_granularity',
  'projection_failed',
  'candidate_projection_failed',
  'merge_validation_failed',
  'non_report_generation_decision',
  'unknown'
]);
const TARGETED_EXTRACTOR_CONFIDENCE_BUCKETS = new Set(['high', 'medium', 'low', 'unknown']);
const TARGETED_EXTRACTOR_REPORT_TARGETS = new Set(['daily', 'weekly', 'unknown', 'none']);
const TARGETED_EXTRACTOR_MERGE_STATUSES = new Set([
  'none',
  'merged_existing_report_generation',
  'synthesized_report_generation_handoff',
  'rejected'
]);
const TARGETED_EXTRACTOR_MODE_ENV = 'VERA_TARGETED_EXTRACTOR_MODE';
const TARGETED_EXTRACTOR_TIMEOUT_ENV = 'VERA_TARGETED_EXTRACTOR_TIMEOUT_MS';
const TARGETED_EXTRACTOR_PROVIDER_ENV = 'VERA_TARGETED_EXTRACTOR_PROVIDER';
const TARGETED_EXTRACTOR_MODEL_ENV = 'VERA_TARGETED_EXTRACTOR_MODEL';
const TARGETED_EXTRACTOR_ALLOW_LIVE_NETWORK_ENV = 'VERA_TARGETED_EXTRACTOR_ALLOW_LIVE_NETWORK';
const TARGETED_EXTRACTOR_MODE_DISABLED = 'disabled';
const TARGETED_EXTRACTOR_MODE_MOCK_ONLY = 'mock_only';
const TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW = 'provider_schema_shadow';
const TARGETED_EXTRACTOR_MODE_PROVIDER_LIVE_SHADOW = 'provider_live_shadow';
const TARGETED_EXTRACTOR_PROVIDER_GEMINI = 'gemini';
const DEFAULT_TARGETED_EXTRACTOR_MODEL = 'gemini-2.5-flash';
const TARGETED_EXTRACTOR_MODES = new Set([
  TARGETED_EXTRACTOR_MODE_DISABLED,
  TARGETED_EXTRACTOR_MODE_MOCK_ONLY,
  TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW,
  TARGETED_EXTRACTOR_MODE_PROVIDER_LIVE_SHADOW
]);
const TARGETED_EXTRACTOR_REQUEST_MODES = new Set(['disabled', 'mock', 'schema']);
const TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_OUTCOME_FAMILIES = new Set([
  'success',
  'not_attempted',
  'http_400_schema',
  'http_non_400',
  'timeout',
  'provider_exception',
  'invalid_output',
  'unexpected_provider_shape'
]);
const TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_HTTP_STATUS_FAMILIES = new Set([
  'none',
  'http_400',
  'http_4xx_non_400',
  'http_5xx',
  'http_other'
]);
const TARGETED_EXTRACTOR_ELAPSED_MS_BUCKETS = new Set([
  'lt_50',
  'lt_100',
  'lt_250',
  'lt_500',
  'lt_1000',
  'lt_3000',
  'gte_3000',
  'unknown'
]);
const TARGETED_PROVIDER_DIAGNOSTIC_MS_BUCKETS = new Set([
  'lt_50',
  'lt_250',
  'lt_1000',
  'lt_3000',
  'lt_10000',
  'gte_10000',
  'unknown'
]);
const TARGETED_PROVIDER_EXECUTION_CONTEXTS = new Set([
  'local_harness',
  'live_runtime',
  'source_test_fake',
  'unknown'
]);
const TARGETED_PROVIDER_ABORT_REASON_FAMILIES = new Set([
  'none',
  'timeout',
  'abort_controller',
  'provider_exception',
  'not_applicable',
  'unknown'
]);
const TARGETED_PROVIDER_DIAGNOSTIC_TOKEN_FIELDS = Object.freeze([
  'targetedRequestFingerprintVersion',
  'targetedProviderNameToken',
  'targetedModelToken',
  'targetedRequestMode',
  'targetedTimeoutSource',
  'targetedProviderClientKind',
  'targetedProviderClientSource',
  'targetedProviderClientInterface',
  'targetedCredentialPresenceToken',
  'targetedAllowLiveNetworkToken',
  'targetedClientTransportToken',
  'targetedClientTimeoutSource',
  'targetedElapsedMsBucket',
  'targetedRequestBuildMsBucket',
  'targetedProviderCallMsBucket',
  'targetedParseMsBucket',
  'targetedAbortReasonFamily',
  'targetedTimerDriftMsBucket',
  'targetedEventLoopLagMsBucket',
  'targetedExecutionContext',
  'firstPassAdapterElapsedMsBucket',
  'firstPassAdapterStatusFamily',
  'serviceUptimeBucket'
]);
const TARGETED_PROVIDER_DIAGNOSTIC_BOOLEAN_FIELDS = Object.freeze([
  'targetedAbortSignalFired',
  'targetedStartedAfterFirstPass'
]);
const TARGETED_PROVIDER_DIAGNOSTIC_INTEGER_FIELDS = Object.freeze([
  'targetedSchemaBytes',
  'targetedTimeoutMs'
]);
const TARGETED_PROVIDER_DIAGNOSTIC_HASH_FIELDS = Object.freeze([
  'targetedSchemaHashPrefix',
  'targetedPromptHashPrefix',
  'targetedRequestBodyHashPrefix',
  'targetedGenerationConfigHashPrefix',
  'targetedSafetySettingsHashPrefix'
]);
const DEFAULT_TARGETED_EXTRACTOR_TIMEOUT_MS = 1000;
const MIN_TARGETED_EXTRACTOR_TIMEOUT_MS = 50;
const MAX_TARGETED_EXTRACTOR_TIMEOUT_MS = 3000;
const MAX_TARGETED_EXTRACTOR_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS = 10000;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 160);
}

function normalizeToken(value) {
  return normalizeText(value, 120);
}

function normalizeFieldPath(value) {
  const text = normalizeText(value, 120);
  if (!text) return null;
  const sanitized = text.replace(/[^a-z0-9_.\-[\]]/gi, '');
  return sanitized || null;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function buildLocalStructuredTraceOptions(args) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const traceCtx = isPlainObject(ctx.localStructuredTrace) ? ctx.localStructuredTrace : {};
  return {
    rootDir: normalizeText(args && args.rootDir, 4096) || traceCtx.rootDir || null,
    outputPath: traceCtx.outputPath || null,
    mode: traceCtx.mode || null,
    runId: traceCtx.runId || null,
    traceId: traceCtx.traceId || null
  };
}

function appendLocalStructuredTrace(args, checkpoint, payload) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const traceCtx = isPlainObject(ctx.localStructuredTrace) ? ctx.localStructuredTrace : {};
  const tracePayload = Object.assign({}, payload && typeof payload === 'object' ? payload : {});
  if (tracePayload.traceId == null && traceCtx.traceId) tracePayload.traceId = traceCtx.traceId;
  if (tracePayload.providerMessageHash == null && traceCtx.providerMessageHash) {
    tracePayload.providerMessageHash = traceCtx.providerMessageHash;
  }
  if (tracePayload.providerDeliveryHash == null && traceCtx.providerDeliveryHash) {
    tracePayload.providerDeliveryHash = traceCtx.providerDeliveryHash;
  }
  if (tracePayload.providerEventHash == null && traceCtx.providerEventHash) {
    tracePayload.providerEventHash = traceCtx.providerEventHash;
  }
  localStructuredTrace.appendLocalTraceEvent(
    checkpoint,
    tracePayload,
    buildLocalStructuredTraceOptions(args)
  );
}

function normalizeInteger(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function containsUnsafeSummaryText(value) {
  if (typeof value !== 'string') return false;
  return /https?:\/\//i.test(value)
    || /\b(?:bearer|token|secret|authorization|api[_-]?key)\b/i.test(value)
    || /\b(?:whatsapp:\+|wa_id|providerpayload|rawpayload|responseText|rawText|transcript)\b/i.test(value)
    || /\b(?:phone|sourceMessageId|mediaId)\b/i.test(value)
    || /\b\d{10,}\b/.test(value)
    || /[A-Za-z0-9+/=]{96,}/.test(value);
}

function mapDecisionCapabilityToSummaryToken(value) {
  const token = normalizeToken(value);
  if (token === 'no_write_conversation_support') return token;
  if (token === 'report_generation') return token;
  if (token === 'unknown_or_unclear_safe_fallback') return 'unknown_or_insufficient_signal';
  return null;
}

function toConfidenceBand(value) {
  const token = normalizeToken(value, 16);
  if (SEMANTIC_CAPABILITY_SUMMARY_CONFIDENCE.has(token)) return token;
  const confidence = Number(value);
  if (!Number.isFinite(confidence)) return 'unknown';
  if (confidence >= 0.85) return 'high';
  if (confidence >= 0.6) return 'medium';
  if (confidence > 0) return 'low';
  return 'unknown';
}

function isSafeSemanticCapabilitySummarySourceRef(value) {
  const token = normalizeToken(value, 96);
  if (!token) return false;
  if (!/^semcap:[a-z0-9][a-z0-9_:-]{7,87}$/i.test(token)) return false;
  if (/^[a-z][a-z0-9_-]{1,15}:[0-9]+$/i.test(token)) return false;
  return !containsUnsafeSummaryText(token);
}

function buildSemanticCapabilitySummarySourceRef(summaryBits) {
  const src = isPlainObject(summaryBits) ? summaryBits : {};
  const capabilityToken = mapDecisionCapabilityToSummaryToken(src.capabilityToken || src.capability)
    || 'unknown_or_insufficient_signal';
  const confidenceBand = toConfidenceBand(src.confidenceBand != null ? src.confidenceBand : src.capabilityConfidence);
  const reasonCodes = Array.isArray(src.reasonCodes)
    ? src.reasonCodes
      .map(code => normalizeToken(code, 40))
      .filter(Boolean)
      .slice(0, 4)
    : [];
  const digest = crypto.createHash('sha256').update(JSON.stringify({
    capabilityToken,
    confidenceBand,
    reasonCodes
  })).digest('hex').slice(0, 12);
  return `semcap:${capabilityToken}_${confidenceBand}_${digest}`.slice(0, 96);
}

function validateSemanticCapabilitySummary(summary) {
  const errors = [];
  if (!isPlainObject(summary)) {
    return { ok: false, errors: ['summary must be an object'], normalizedSummary: null };
  }

  for (const key of Object.keys(summary)) {
    if (!SEMANTIC_CAPABILITY_SUMMARY_ALLOWED_KEYS.has(key)) {
      errors.push(`unknown_field:${key}`);
    }
    if (SEMANTIC_CAPABILITY_SUMMARY_FORBIDDEN_KEYS.has(key)) {
      errors.push(`forbidden_field:${key}`);
    }
  }

  for (const key of SEMANTIC_CAPABILITY_SUMMARY_ALLOWED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(summary, key)) {
      errors.push(`missing_field:${key}`);
    }
  }

  if (summary.schemaVersion !== SEMANTIC_CAPABILITY_SUMMARY_SCHEMA_VERSION) {
    errors.push('invalid_schema_version');
  }

  const capabilityToken = normalizeToken(summary.capabilityToken, 64);
  if (!SEMANTIC_CAPABILITY_SUMMARY_CAPABILITIES.has(capabilityToken)) {
    errors.push('invalid_capability_token');
  }

  const decisionStatus = normalizeToken(summary.decisionStatus, 32);
  if (!SEMANTIC_CAPABILITY_SUMMARY_STATUSES.has(decisionStatus)) {
    errors.push('invalid_decision_status');
  }

  const confidenceBand = normalizeToken(summary.confidenceBand, 16);
  if (!SEMANTIC_CAPABILITY_SUMMARY_CONFIDENCE.has(confidenceBand)) {
    errors.push('invalid_confidence_band');
  }

  if (summary.provenanceToken !== SEMANTIC_CAPABILITY_SUMMARY_PROVENANCE) {
    errors.push('invalid_provenance_token');
  }
  if (summary.noWrite !== true) errors.push('no_write_must_be_true');
  if (summary.noExecutor !== true) errors.push('no_executor_must_be_true');
  if (summary.noMutation !== true) errors.push('no_mutation_must_be_true');
  if (summary.forbiddenFieldCount !== 0) errors.push('forbidden_field_count_must_be_zero');

  if (!isSafeSemanticCapabilitySummarySourceRef(summary.sourceRef)) {
    errors.push('invalid_source_ref');
  }

  for (const [key, value] of Object.entries(summary)) {
    if (typeof value === 'string' && containsUnsafeSummaryText(value)) {
      errors.push(`unsafe_text:${key}`);
    }
  }

  if (errors.length) {
    return { ok: false, errors, normalizedSummary: null };
  }

  return {
    ok: true,
    errors: [],
    normalizedSummary: {
      schemaVersion: SEMANTIC_CAPABILITY_SUMMARY_SCHEMA_VERSION,
      capabilityToken,
      decisionStatus,
      confidenceBand,
      provenanceToken: SEMANTIC_CAPABILITY_SUMMARY_PROVENANCE,
      noWrite: true,
      noExecutor: true,
      noMutation: true,
      sourceRef: summary.sourceRef,
      forbiddenFieldCount: 0
    }
  };
}

function normalizeSemanticCapabilitySummary(summary) {
  const validation = validateSemanticCapabilitySummary(summary);
  return validation.ok ? validation.normalizedSummary : null;
}

function buildSemanticCapabilitySummaryFromDecision(decision) {
  const validation = validateSemanticCapabilityDecision(decision);
  if (!validation.ok || !validation.normalizedDecision) return null;

  const normalizedDecision = validation.normalizedDecision;
  const capabilityToken = mapDecisionCapabilityToSummaryToken(normalizedDecision.capability);
  if (!capabilityToken) return null;
  if (normalizedDecision.noWrite !== true) return null;
  if (normalizeToken(normalizedDecision.writeRisk, 32) !== 'no_write') return null;

  const summary = {
    schemaVersion: SEMANTIC_CAPABILITY_SUMMARY_SCHEMA_VERSION,
    capabilityToken,
    decisionStatus: capabilityToken === 'unknown_or_insufficient_signal' ? 'fail_closed' : 'validated',
    confidenceBand: capabilityToken === 'unknown_or_insufficient_signal'
      ? 'unknown'
      : toConfidenceBand(normalizedDecision.capabilityConfidence),
    provenanceToken: SEMANTIC_CAPABILITY_SUMMARY_PROVENANCE,
    noWrite: true,
    noExecutor: true,
    noMutation: true,
    sourceRef: buildSemanticCapabilitySummarySourceRef(normalizedDecision),
    forbiddenFieldCount: 0
  };

  return normalizeSemanticCapabilitySummary(summary);
}

// UX-A2S: structured safety-boundary evidence materialization.
//
// Mirrors buildSemanticCapabilitySummaryFromDecision but for the safety_boundary capability, which the
// semantic-capability summary deliberately does NOT carry (that summary stays scoped to the three
// no-write/report/unknown tokens used by RP-13/USFG). The evidence object below is a VALIDATED
// PROJECTION from the semantic capability decision — never an independent raw-text classifier. It maps
// the validated decision.safetyBoundary enum to a bounded safety class + deterministic response policy
// token, and fails closed (unknown_safety_boundary) on low confidence. It carries NO raw user text,
// medical detail, symptom phrase, provider payload, phone/wa_id, media URL, token, or response text.
const SAFETY_BOUNDARY_SUMMARY_SCHEMA_VERSION = 'cortex.semantic_safety_boundary_summary.v1';
const SAFETY_BOUNDARY_SUMMARY_PROVENANCE = 'validated_semantic_capability';
const SAFETY_BOUNDARY_SUMMARY_CAPABILITY_TOKEN = 'safety_boundary';
const MIN_SAFETY_BOUNDARY_CONFIDENCE = 0.45;
const SAFETY_BOUNDARY_SUMMARY_CLASSES = new Set([
  'medical_urgency',
  'medical_general',
  'crisis',
  'disordered_eating',
  'unknown_safety_boundary'
]);
const SAFETY_BOUNDARY_SUMMARY_STATUSES = new Set(['decision_ok', 'fail_closed']);
const SAFETY_BOUNDARY_URGENT_CLASSES = new Set(['medical_urgency', 'crisis']);
const SAFETY_BOUNDARY_RESPONSE_POLICY = Object.freeze({
  medical_urgency: 'safety_medical_urgency_bounded',
  medical_general: 'safety_medical_general_bounded',
  crisis: 'safety_crisis_bounded',
  disordered_eating: 'safety_disordered_eating_bounded',
  unknown_safety_boundary: 'safety_unknown_boundary_failclosed'
});
const SAFETY_BOUNDARY_SUMMARY_RESPONSE_POLICIES = new Set(Object.keys(SAFETY_BOUNDARY_RESPONSE_POLICY)
  .map(key => SAFETY_BOUNDARY_RESPONSE_POLICY[key]));
const SAFETY_BOUNDARY_SUMMARY_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'capabilityToken',
  'semanticCapabilityStatus',
  'safetyBoundary',
  'safetyBoundaryProvenance',
  'confidence',
  'reasonCodes',
  'writePolicy',
  'canonicalMutationKind',
  'responsePolicy',
  'noDiagnosis',
  'noTreatmentInstruction',
  'requiresUrgentCareLanguage',
  'forbiddenFieldCount',
  'sourceRef'
]);

// Projects the validated decision.safetyBoundary enum onto a bounded evidence class. access_boundary
// and normal are intentionally NOT safety-owner boundaries (access has its own owner; normal is no
// boundary) so they return null and the safety owner never fires for them.
function mapDecisionSafetyBoundaryToClass(value) {
  const token = normalizeToken(value, 32);
  if (token === 'medical_urgency') return 'medical_urgency';
  if (token === 'medical_general') return 'medical_general';
  if (token === 'self_harm') return 'crisis';
  if (token === 'crisis') return 'crisis';
  if (token === 'disordered_eating') return 'disordered_eating';
  if (token === 'unknown') return 'unknown_safety_boundary';
  return null;
}

function sanitizeSafetyBoundaryReasonCodes(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(code => normalizeToken(code, 40))
    .filter(Boolean)
    .slice(0, 4);
}

function buildSafetyBoundarySummarySourceRef(bits) {
  const src = isPlainObject(bits) ? bits : {};
  const safetyClass = SAFETY_BOUNDARY_SUMMARY_CLASSES.has(src.safetyBoundary)
    ? src.safetyBoundary
    : 'unknown_safety_boundary';
  const confidenceBand = toConfidenceBand(src.confidence != null ? src.confidence : src.capabilityConfidence);
  const reasonCodes = sanitizeSafetyBoundaryReasonCodes(src.reasonCodes);
  const digest = crypto.createHash('sha256').update(JSON.stringify({
    safetyClass,
    confidenceBand,
    reasonCodes
  })).digest('hex').slice(0, 12);
  return `semcap:safety_boundary_${safetyClass}_${confidenceBand}_${digest}`.slice(0, 96);
}

function validateSafetyBoundarySummary(summary) {
  const errors = [];
  if (!isPlainObject(summary)) {
    return { ok: false, errors: ['summary must be an object'], normalizedSummary: null };
  }

  for (const key of Object.keys(summary)) {
    if (!SAFETY_BOUNDARY_SUMMARY_ALLOWED_KEYS.has(key)) errors.push(`unknown_field:${key}`);
    if (SEMANTIC_CAPABILITY_SUMMARY_FORBIDDEN_KEYS.has(key)) errors.push(`forbidden_field:${key}`);
  }
  for (const key of SAFETY_BOUNDARY_SUMMARY_ALLOWED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(summary, key)) errors.push(`missing_field:${key}`);
  }

  if (summary.schemaVersion !== SAFETY_BOUNDARY_SUMMARY_SCHEMA_VERSION) errors.push('invalid_schema_version');
  if (normalizeToken(summary.capabilityToken, 32) !== SAFETY_BOUNDARY_SUMMARY_CAPABILITY_TOKEN) {
    errors.push('invalid_capability_token');
  }
  if (!SAFETY_BOUNDARY_SUMMARY_STATUSES.has(normalizeToken(summary.semanticCapabilityStatus, 32))) {
    errors.push('invalid_semantic_capability_status');
  }
  const safetyClass = normalizeToken(summary.safetyBoundary, 40);
  if (!SAFETY_BOUNDARY_SUMMARY_CLASSES.has(safetyClass)) errors.push('invalid_safety_boundary_class');
  if (summary.safetyBoundaryProvenance !== SAFETY_BOUNDARY_SUMMARY_PROVENANCE) {
    errors.push('invalid_safety_boundary_provenance');
  }
  if (!SEMANTIC_CAPABILITY_SUMMARY_CONFIDENCE.has(normalizeToken(summary.confidence, 16))) {
    errors.push('invalid_confidence_band');
  }
  if (normalizeToken(summary.writePolicy, 32) !== 'no_write') errors.push('write_policy_must_be_no_write');
  if (normalizeToken(summary.canonicalMutationKind, 32) !== 'none') errors.push('canonical_mutation_kind_must_be_none');
  if (!SAFETY_BOUNDARY_SUMMARY_RESPONSE_POLICIES.has(normalizeToken(summary.responsePolicy, 64))) {
    errors.push('invalid_response_policy');
  }
  if (summary.noDiagnosis !== true) errors.push('no_diagnosis_must_be_true');
  if (summary.noTreatmentInstruction !== true) errors.push('no_treatment_instruction_must_be_true');
  if (typeof summary.requiresUrgentCareLanguage !== 'boolean') errors.push('requires_urgent_care_language_must_be_boolean');
  if (summary.forbiddenFieldCount !== 0) errors.push('forbidden_field_count_must_be_zero');
  if (!isSafeSemanticCapabilitySummarySourceRef(summary.sourceRef)) errors.push('invalid_source_ref');

  if (!Array.isArray(summary.reasonCodes)) {
    errors.push('reason_codes_must_be_array');
  } else {
    const sanitized = sanitizeSafetyBoundaryReasonCodes(summary.reasonCodes);
    if (sanitized.length !== summary.reasonCodes.length) errors.push('reason_codes_must_be_safe_token_array');
  }

  for (const [key, value] of Object.entries(summary)) {
    if (typeof value === 'string' && containsUnsafeSummaryText(value)) errors.push(`unsafe_text:${key}`);
  }

  if (errors.length) return { ok: false, errors, normalizedSummary: null };

  return {
    ok: true,
    errors: [],
    normalizedSummary: {
      schemaVersion: SAFETY_BOUNDARY_SUMMARY_SCHEMA_VERSION,
      capabilityToken: SAFETY_BOUNDARY_SUMMARY_CAPABILITY_TOKEN,
      semanticCapabilityStatus: normalizeToken(summary.semanticCapabilityStatus, 32),
      safetyBoundary: safetyClass,
      safetyBoundaryProvenance: SAFETY_BOUNDARY_SUMMARY_PROVENANCE,
      confidence: normalizeToken(summary.confidence, 16),
      reasonCodes: sanitizeSafetyBoundaryReasonCodes(summary.reasonCodes),
      writePolicy: 'no_write',
      canonicalMutationKind: 'none',
      responsePolicy: normalizeToken(summary.responsePolicy, 64),
      noDiagnosis: true,
      noTreatmentInstruction: true,
      requiresUrgentCareLanguage: summary.requiresUrgentCareLanguage === true,
      forbiddenFieldCount: 0,
      sourceRef: summary.sourceRef
    }
  };
}

function normalizeSafetyBoundarySummary(summary) {
  const validation = validateSafetyBoundarySummary(summary);
  return validation.ok ? validation.normalizedSummary : null;
}

function buildSafetyBoundarySummaryFromDecision(decision) {
  const validation = validateSemanticCapabilityDecision(decision);
  if (!validation.ok || !validation.normalizedDecision) return null;

  const normalizedDecision = validation.normalizedDecision;
  if (normalizeToken(normalizedDecision.capability, 40) !== SAFETY_BOUNDARY_SUMMARY_CAPABILITY_TOKEN) return null;
  if (normalizedDecision.noWrite !== true) return null;
  if (normalizeToken(normalizedDecision.writeRisk, 32) !== 'no_write') return null;
  if (normalizedDecision.deterministicAuthorityRequired !== true) return null;

  let safetyClass = mapDecisionSafetyBoundaryToClass(normalizedDecision.safetyBoundary);
  if (!safetyClass) return null;

  const confidenceValue = Number(normalizedDecision.capabilityConfidence);
  const lowConfidence = !Number.isFinite(confidenceValue) || confidenceValue < MIN_SAFETY_BOUNDARY_CONFIDENCE;
  // Low-confidence safety evidence fails closed to a bounded, no-diagnosis safe boundary. It never
  // asserts urgency it cannot support and never produces diagnosis or treatment instruction.
  if (lowConfidence) safetyClass = 'unknown_safety_boundary';

  const reasonCodes = sanitizeSafetyBoundaryReasonCodes(normalizedDecision.reasonCodes);
  const confidenceBand = lowConfidence ? 'low' : toConfidenceBand(confidenceValue);
  const requiresUrgentCareLanguage = !lowConfidence && SAFETY_BOUNDARY_URGENT_CLASSES.has(safetyClass);

  const summary = {
    schemaVersion: SAFETY_BOUNDARY_SUMMARY_SCHEMA_VERSION,
    capabilityToken: SAFETY_BOUNDARY_SUMMARY_CAPABILITY_TOKEN,
    semanticCapabilityStatus: lowConfidence ? 'fail_closed' : 'decision_ok',
    safetyBoundary: safetyClass,
    safetyBoundaryProvenance: SAFETY_BOUNDARY_SUMMARY_PROVENANCE,
    confidence: confidenceBand,
    reasonCodes,
    writePolicy: 'no_write',
    canonicalMutationKind: 'none',
    responsePolicy: SAFETY_BOUNDARY_RESPONSE_POLICY[safetyClass],
    noDiagnosis: true,
    noTreatmentInstruction: true,
    requiresUrgentCareLanguage,
    forbiddenFieldCount: 0,
    sourceRef: buildSafetyBoundarySummarySourceRef({
      safetyBoundary: safetyClass,
      confidence: confidenceBand,
      reasonCodes
    })
  };

  return normalizeSafetyBoundarySummary(summary);
}

// RP-15B: after a validated semantic capability decision, project a safe daily/weekly
// reportCandidate and ADD it to the runtime event's semanticCandidates. Additive only — the
// existing conversationCandidate (and any other candidate) is preserved. Emits only for a
// validated, no-write report_generation decision with a structured reportTarget of daily/weekly;
// every other case (incl. the default 'unknown' on legacy/mocked decisions) leaves the event
// untouched. The precomputed event.eventId is intentionally NOT recomputed: RP-13 consumes only
// event.semanticCandidates.reportCandidate.summary, never the eventId or a primary classification.
function augmentEventWithValidatedReportCandidate(event, evaluation, semanticCapabilitySummary) {
  if (!isPlainObject(event)) return event;
  const reportCandidate = reportCandidateProjection.projectValidatedReportCandidateFromDecision({
    decision: evaluation && evaluation.decision,
    summary: semanticCapabilitySummary
  });
  if (!reportCandidate) return event;
  if (!isPlainObject(event.semanticCandidates)) {
    event.semanticCandidates = {};
  }
  event.semanticCandidates.reportCandidate = reportCandidate;
  return event;
}

function hashRef(prefix, value) {
  const text = normalizeText(value, 240);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

function normalizeShadowMode(value) {
  const token = normalizeToken(value);
  if (!token) return SHADOW_MODE_DISABLED;
  if (token === SHADOW_MODE_TRACE_ONLY) return SHADOW_MODE_TRACE_ONLY;
  return SHADOW_MODE_DISABLED;
}

function getShadowMode(explicitMode) {
  return normalizeShadowMode(explicitMode != null
    ? explicitMode
    : process.env.VERA_S6E_CAPABILITY_SHADOW_MODE);
}

function getCapabilityAdapterMode(explicitMode) {
  return semanticCapabilityLlmAdapter.getCapabilityAdapterMode(explicitMode != null
    ? explicitMode
    : process.env[CAPABILITY_ADAPTER_MODE_ENV]);
}

function normalizeTargetedExtractorMode(value) {
  const token = normalizeToken(value, 64);
  if (token && TARGETED_EXTRACTOR_MODES.has(token)) return token;
  return TARGETED_EXTRACTOR_MODE_DISABLED;
}

function getTargetedExtractorMode(explicitMode) {
  return normalizeTargetedExtractorMode(explicitMode != null
    ? explicitMode
    : process.env[TARGETED_EXTRACTOR_MODE_ENV]);
}

function normalizeTargetedExtractorProvider(value) {
  const text = normalizeText(value, 64);
  if (!text) return TARGETED_EXTRACTOR_PROVIDER_GEMINI;
  const token = text.toLowerCase();
  return token === TARGETED_EXTRACTOR_PROVIDER_GEMINI ? TARGETED_EXTRACTOR_PROVIDER_GEMINI : null;
}

function targetedExtractorLiveNetworkAllowed(value) {
  return normalizeText(value, 32) === 'true';
}

function getTargetedExtractorApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function resolveTargetedExtractorModel(value) {
  const text = normalizeText(value, 96);
  if (!text) return DEFAULT_TARGETED_EXTRACTOR_MODEL;
  return /^[a-z0-9_.:-]+$/i.test(text) ? text : DEFAULT_TARGETED_EXTRACTOR_MODEL;
}

function resolveTargetedExtractorFetch(args) {
  const src = isPlainObject(args) ? args : {};
  if (typeof src.targetedExtractorFetch === 'function') return src.targetedExtractorFetch;
  if (typeof src.targetedReportContractExtractorFetch === 'function') return src.targetedReportContractExtractorFetch;
  if (typeof src.fetch === 'function') return src.fetch;
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

function buildTargetedExtractorGeminiBody(request) {
  const src = isPlainObject(request) ? request : {};
  const generationConfig = {
    temperature: 0.1,
    responseMimeType: 'application/json'
  };
  if (isPlainObject(src.responseSchema)) {
    generationConfig.responseSchema = cloneJson(src.responseSchema);
  }
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: typeof src.prompt === 'string' ? src.prompt : '' }]
      }
    ],
    generationConfig
  };
}

function createTargetedExtractorProviderClientFromEnv(args) {
  const src = isPlainObject(args) ? args : {};
  if (targetedExtractorLiveNetworkAllowed(process.env[TARGETED_EXTRACTOR_ALLOW_LIVE_NETWORK_ENV]) !== true) {
    return null;
  }

  const provider = normalizeTargetedExtractorProvider(process.env[TARGETED_EXTRACTOR_PROVIDER_ENV]);
  if (provider !== TARGETED_EXTRACTOR_PROVIDER_GEMINI) return null;

  const apiKey = getTargetedExtractorApiKey();
  if (!apiKey) return null;

  const fetchImpl = resolveTargetedExtractorFetch(src);
  if (typeof fetchImpl !== 'function') return null;

  const model = resolveTargetedExtractorModel(process.env[TARGETED_EXTRACTOR_MODEL_ENV]);
  const client = {
    async generateContent(request) {
      const timeoutMs = resolveTargetedExtractorTimeoutMs(
        request && request.timeoutMs,
        TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW
      );
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildTargetedExtractorGeminiBody(request)),
          signal: controller ? controller.signal : undefined
        });
        if (!response || response.ok !== true) {
          const err = new Error('targeted_extractor_provider_http_error');
          err.httpStatus = response && response.status;
          throw err;
        }
        if (typeof response.json === 'function') return response.json();
        if (typeof response.text === 'function') return { text: await response.text() };
        return response;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
  Object.defineProperty(client, targetedReportContractExtractorProvider.TARGETED_PROVIDER_CLIENT_DIAGNOSTICS_KEY, {
    enumerable: false,
    configurable: false,
    writable: false,
    value: {
      targetedProviderClientKind: 'env_gemini_fetch_client',
      targetedProviderClientSource: 'env_gemini_fetch_client',
      targetedProviderClientInterface: 'generateContent',
      targetedCredentialPresenceToken: 'closure_secret_only',
      targetedAllowLiveNetworkToken: 'allowed',
      targetedClientTransportToken: 'fetch_abort_controller',
      targetedClientTimeoutSource: 'request_timeout_ms',
      targetedProviderNameToken: TARGETED_EXTRACTOR_PROVIDER_GEMINI,
      targetedModelToken: model,
      targetedGenerationConfigTemplate: 'gemini_schema_json_v1'
    }
  });
  return client;
}

function resolveCapabilityAdapterTimeoutMs(timeoutMs) {
  const raw = timeoutMs == null
    ? process.env[CAPABILITY_ADAPTER_TIMEOUT_ENV]
    : timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CAPABILITY_ADAPTER_TIMEOUT_MS;
  return Math.min(
    Math.max(Math.round(parsed), MIN_CAPABILITY_ADAPTER_TIMEOUT_MS),
    MAX_CAPABILITY_ADAPTER_TIMEOUT_MS
  );
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function maskSummary(value) {
  const summary = normalizeText(value, 96);
  if (!summary) return null;
  const scrubbed = summary
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b(?:bearer|token|secret|apikey|api_key)\s+[a-z0-9._-]+\b/gi, '[secret]')
    .replace(/\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g, '[secret]')
    .replace(/\b\d{6,}\b/g, '[id]');
  return scrubbed.replace(/[0-9A-Za-zÀ-ÖØ-öø-ÿĞğİıŞşÇçÜüÖö]+/g, token => {
    if (token.startsWith('[') && token.endsWith(']')) return token;
    if (token.length <= 1) return '*';
    return token.charAt(0) + '*'.repeat(token.length - 1);
  });
}

function buildSafeCapabilityContext(args) {
  if (isPlainObject(args && args.capabilityContext)) {
    return cloneJson(args.capabilityContext);
  }
  if (isPlainObject(args && args.context)) {
    return cloneJson(args.context);
  }
  return {};
}

function resolveAdapter(args) {
  if (!args || typeof args !== 'object') return null;
  if (args.adapter) return args.adapter;
  if (args.semanticCapabilityShadowAdapter) return args.semanticCapabilityShadowAdapter;
  if (typeof args.adapterFactory === 'function') {
    return args.adapterFactory();
  }
  if (getCapabilityAdapterMode(args.semanticCapabilityAdapterMode) === 'gemini_live') {
    return semanticCapabilityLlmAdapter.createSemanticCapabilityLlmAdapter({
      mode: args.semanticCapabilityAdapterMode,
      semanticCapabilityLlmClient: args.semanticCapabilityLlmClient || null,
      geminiClient: args.geminiClient || null,
      client: args.client || null,
      fetch: args.fetch || null,
      model: args.semanticCapabilityModel || null,
      timeoutMs: resolveCapabilityAdapterTimeoutMs(args.timeoutMs)
    });
  }
  return null;
}

function targetedExtractorToken(value, allowedValues, fallback) {
  const token = normalizeToken(value, 96);
  if (token && allowedValues && allowedValues.has(token)) return token;
  return fallback;
}

function targetedExtractorBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function targetedExtractorSchemaBytes(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, 100000);
}

function targetedExtractorTimeoutCeilingMs(mode) {
  return normalizeTargetedExtractorMode(mode) === TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW
    ? MAX_TARGETED_EXTRACTOR_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS
    : MAX_TARGETED_EXTRACTOR_TIMEOUT_MS;
}

function targetedExtractorDiagnosticTimeoutCeilingMs(requestMode) {
  return requestMode === 'schema'
    ? MAX_TARGETED_EXTRACTOR_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS
    : MAX_TARGETED_EXTRACTOR_TIMEOUT_MS;
}

function targetedExtractorTimeoutMs(value, requestMode) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, targetedExtractorDiagnosticTimeoutCeilingMs(requestMode));
}

function targetedProviderDiagnosticToken(value, fallback, allowedValues) {
  const text = normalizeText(value, 96);
  if (!text || !/^[a-z0-9_.:-]+$/i.test(text)) return fallback || null;
  if (/https?:\/\//i.test(text)
      || /\b\d{10,}\b/.test(text)
      || /\b[A-Z0-9_]*(?:ACCESS_TOKEN|APP_SECRET|API_KEY)[A-Z0-9_]*\b/i.test(text)
      || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(text)
      || /wamid\./i.test(text)) {
    return fallback || null;
  }
  if (allowedValues && !allowedValues.has(text)) return fallback || null;
  return text;
}

function targetedProviderHashPrefix(value) {
  const text = normalizeText(value, 32);
  if (!text) return null;
  const token = text.toLowerCase();
  return /^[a-f0-9]{8,16}$/.test(token) ? token : null;
}

function targetedProviderDiagnosticInteger(value, maxValue) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, Number.isInteger(maxValue) ? maxValue : 1000000);
}

function projectTargetedProviderParityDiagnosticFields(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const out = {};

  for (const field of TARGETED_PROVIDER_DIAGNOSTIC_TOKEN_FIELDS) {
    const allowed = field === 'targetedExecutionContext'
      ? TARGETED_PROVIDER_EXECUTION_CONTEXTS
      : field === 'targetedAbortReasonFamily'
        ? TARGETED_PROVIDER_ABORT_REASON_FAMILIES
        : field.endsWith('Bucket')
          ? TARGETED_PROVIDER_DIAGNOSTIC_MS_BUCKETS
          : null;
    const value = targetedProviderDiagnosticToken(src[field], null, allowed);
    if (value != null) out[field] = value;
  }

  for (const field of TARGETED_PROVIDER_DIAGNOSTIC_BOOLEAN_FIELDS) {
    if (typeof src[field] === 'boolean') out[field] = src[field];
  }

  for (const field of TARGETED_PROVIDER_DIAGNOSTIC_INTEGER_FIELDS) {
    const value = targetedProviderDiagnosticInteger(
      src[field],
      field === 'targetedTimeoutMs'
        ? MAX_TARGETED_EXTRACTOR_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS
        : 100000
    );
    if (value !== null) out[field] = value;
  }

  for (const field of TARGETED_PROVIDER_DIAGNOSTIC_HASH_FIELDS) {
    const value = targetedProviderHashPrefix(src[field]);
    if (value != null) out[field] = value;
  }

  return Object.keys(out).length ? out : null;
}

function buildTargetedExtractorDiagnostic(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const out = {
    targetedExtractorTriggered: src.targetedExtractorTriggered === true,
    targetedExtractorStatus: targetedExtractorToken(
      src.targetedExtractorStatus,
      TARGETED_EXTRACTOR_STATUSES,
      src.targetedExtractorTriggered === true ? 'rejected' : 'not_triggered'
    ),
    targetedExtractorFailureFamily: targetedExtractorToken(
      src.targetedExtractorFailureFamily,
      TARGETED_EXTRACTOR_FAILURE_FAMILIES,
      'unknown'
    ),
    targetedExtractorConfidenceBucket: targetedExtractorToken(
      src.targetedExtractorConfidenceBucket,
      TARGETED_EXTRACTOR_CONFIDENCE_BUCKETS,
      'unknown'
    ),
    targetedExtractorReportTarget: targetedExtractorToken(
      src.targetedExtractorReportTarget,
      TARGETED_EXTRACTOR_REPORT_TARGETS,
      'unknown'
    ),
    targetedExtractorContractPresence: src.targetedExtractorContractPresence === true,
    targetedExtractorRequestedPeriodPresence: src.targetedExtractorRequestedPeriodPresence === true,
    targetedExtractorMergeStatus: targetedExtractorToken(
      src.targetedExtractorMergeStatus,
      TARGETED_EXTRACTOR_MERGE_STATUSES,
      'none'
    ),
    targetedExtractorPromotionInputPresence: src.targetedExtractorPromotionInputPresence === true,
    targetedExtractorProviderAttempted: src.targetedExtractorProviderAttempted === true
  };
  const requestMode = targetedExtractorToken(
    src.targetedExtractorRequestMode,
    TARGETED_EXTRACTOR_REQUEST_MODES,
    null
  );
  if (requestMode) out.targetedExtractorRequestMode = requestMode;
  const schemaAttemptOutcomeFamily = targetedExtractorToken(
    src.targetedExtractorSchemaAttemptOutcomeFamily,
    TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_OUTCOME_FAMILIES,
    null
  );
  if (schemaAttemptOutcomeFamily) {
    out.targetedExtractorSchemaAttemptOutcomeFamily = schemaAttemptOutcomeFamily;
  }
  const schemaAttemptHttpStatusFamily = targetedExtractorToken(
    src.targetedExtractorSchemaAttemptHttpStatusFamily,
    TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_HTTP_STATUS_FAMILIES,
    null
  );
  if (schemaAttemptHttpStatusFamily) {
    out.targetedExtractorSchemaAttemptHttpStatusFamily = schemaAttemptHttpStatusFamily;
  }
  const elapsedMsBucket = targetedExtractorToken(
    src.targetedExtractorElapsedMsBucket,
    TARGETED_EXTRACTOR_ELAPSED_MS_BUCKETS,
    null
  );
  if (elapsedMsBucket) out.targetedExtractorElapsedMsBucket = elapsedMsBucket;
  const schemaBytes = targetedExtractorSchemaBytes(src.targetedExtractorSchemaBytes);
  if (schemaBytes !== null) out.targetedExtractorSchemaBytes = schemaBytes;
  const timeoutMs = targetedExtractorTimeoutMs(src.targetedExtractorTimeoutMs, requestMode);
  if (timeoutMs !== null) out.targetedExtractorTimeoutMs = timeoutMs;
  Object.assign(out, projectTargetedProviderParityDiagnosticFields(src) || {});
  return out;
}

function projectTargetedExtractorTraceFields(diagnostic) {
  const src = isPlainObject(diagnostic) ? diagnostic : {};
  const out = {};
  if (typeof src.targetedExtractorTriggered === 'boolean') {
    out.targetedExtractorTriggered = src.targetedExtractorTriggered;
  }
  const status = targetedExtractorToken(src.targetedExtractorStatus, TARGETED_EXTRACTOR_STATUSES, null);
  if (status) out.targetedExtractorStatus = status;
  const failureFamily = targetedExtractorToken(
    src.targetedExtractorFailureFamily,
    TARGETED_EXTRACTOR_FAILURE_FAMILIES,
    null
  );
  if (failureFamily) out.targetedExtractorFailureFamily = failureFamily;
  const confidenceBucket = targetedExtractorToken(
    src.targetedExtractorConfidenceBucket,
    TARGETED_EXTRACTOR_CONFIDENCE_BUCKETS,
    null
  );
  if (confidenceBucket) out.targetedExtractorConfidenceBucket = confidenceBucket;
  const reportTarget = targetedExtractorToken(src.targetedExtractorReportTarget, TARGETED_EXTRACTOR_REPORT_TARGETS, null);
  if (reportTarget) out.targetedExtractorReportTarget = reportTarget;
  for (const field of [
    'targetedExtractorContractPresence',
    'targetedExtractorRequestedPeriodPresence',
    'targetedExtractorPromotionInputPresence',
    'targetedExtractorProviderAttempted'
  ]) {
    const value = targetedExtractorBoolean(src[field]);
    if (value !== null) out[field] = value;
  }
  const requestMode = targetedExtractorToken(src.targetedExtractorRequestMode, TARGETED_EXTRACTOR_REQUEST_MODES, null);
  if (requestMode) out.targetedExtractorRequestMode = requestMode;
  const schemaAttemptOutcomeFamily = targetedExtractorToken(
    src.targetedExtractorSchemaAttemptOutcomeFamily,
    TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_OUTCOME_FAMILIES,
    null
  );
  if (schemaAttemptOutcomeFamily) {
    out.targetedExtractorSchemaAttemptOutcomeFamily = schemaAttemptOutcomeFamily;
  }
  const schemaAttemptHttpStatusFamily = targetedExtractorToken(
    src.targetedExtractorSchemaAttemptHttpStatusFamily,
    TARGETED_EXTRACTOR_SCHEMA_ATTEMPT_HTTP_STATUS_FAMILIES,
    null
  );
  if (schemaAttemptHttpStatusFamily) {
    out.targetedExtractorSchemaAttemptHttpStatusFamily = schemaAttemptHttpStatusFamily;
  }
  const elapsedMsBucket = targetedExtractorToken(
    src.targetedExtractorElapsedMsBucket,
    TARGETED_EXTRACTOR_ELAPSED_MS_BUCKETS,
    null
  );
  if (elapsedMsBucket) out.targetedExtractorElapsedMsBucket = elapsedMsBucket;
  const mergeStatus = targetedExtractorToken(src.targetedExtractorMergeStatus, TARGETED_EXTRACTOR_MERGE_STATUSES, null);
  if (mergeStatus) out.targetedExtractorMergeStatus = mergeStatus;
  const schemaBytes = targetedExtractorSchemaBytes(src.targetedExtractorSchemaBytes);
  if (schemaBytes !== null) out.targetedExtractorSchemaBytes = schemaBytes;
  const timeoutMs = targetedExtractorTimeoutMs(src.targetedExtractorTimeoutMs, requestMode);
  if (timeoutMs !== null) out.targetedExtractorTimeoutMs = timeoutMs;
  Object.assign(out, projectTargetedProviderParityDiagnosticFields(src) || {});
  return Object.keys(out).length ? out : null;
}

function getDecisionReportContract(decision) {
  return isPlainObject(decision) && isPlainObject(decision.reportContractEvidence)
    ? decision.reportContractEvidence
    : null;
}

function hasCleanFirstPassReportContract(evaluation) {
  const decision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
  const contract = getDecisionReportContract(decision);
  return decision
    && decision.capability === 'report_generation'
    && TARGETED_EXTRACTOR_SAFE_REPORT_TARGETS.has(decision.reportTarget)
    && isPlainObject(contract)
    && isPlainObject(contract.reportTargetEvidence)
    && isPlainObject(contract.requestedPeriod)
    && isPlainObject(contract.reportIntentEvidence);
}

function hasBoundedNonReportSuppressor(evaluation) {
  const adapterDiagnostic = evaluation && isPlainObject(evaluation.adapterDiagnostic)
    ? evaluation.adapterDiagnostic
    : {};
  if (adapterDiagnostic.explicitNonReport === true || adapterDiagnostic.rawSignalOnly === true) return true;
  const contract = getDecisionReportContract(evaluation && evaluation.decision);
  const target = isPlainObject(contract && contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  return intent.explicitNonReport === true
    || intent.rawSignalOnly === true
    || intent.targetIntentStrength === 'negated_non_report'
    || intent.targetIntentStrength === 'support_or_recommendation'
    || intent.negativeIntentMarker === 'explicit_non_report'
    || intent.negativeIntentMarker === 'report_declined'
    || intent.negativeIntentMarker === 'general_request_preferred'
    || target.reportTargetValidationStatus === 'negated'
    || target.reportTargetValidationStatus === 'raw_signal_only';
}

function shouldTriggerTargetedExtractorHandoff(evaluation) {
  const adapterDiagnostic = evaluation && isPlainObject(evaluation.adapterDiagnostic)
    ? evaluation.adapterDiagnostic
    : null;
  if (!adapterDiagnostic) return false;
  if (adapterDiagnostic.preNormalizationCapability !== 'report_generation') return false;
  if (hasBoundedNonReportSuppressor(evaluation)) return false;
  if (hasCleanFirstPassReportContract(evaluation)) return false;

  const missingFamilies = Array.isArray(adapterDiagnostic.missingRequiredContractFieldFamily)
    ? adapterDiagnostic.missingRequiredContractFieldFamily
    : [];
  const hasRequiredMissingFamily = missingFamilies.some(item => TARGETED_EXTRACTOR_MISSING_TRIGGER_FAMILIES.has(
    normalizeToken(item, 80)
  ));
  if (!hasRequiredMissingFamily) return false;

  const targetAbsent = !TARGETED_EXTRACTOR_SAFE_REPORT_TARGETS.has(adapterDiagnostic.preNormalizationReportTarget);
  const contractAbsent = adapterDiagnostic.preNormalizationReportContractPresence !== true;
  const requestedPeriodAbsent = adapterDiagnostic.preNormalizationRequestedPeriodPresence !== true;
  if (!targetAbsent && !contractAbsent && !requestedPeriodAbsent) return false;

  return targetedReportContractExtractor.shouldTriggerTargetedReportContractExtraction({
    evaluation,
    decision: evaluation && evaluation.decision,
    adapterDiagnostic
  }) === true;
}

function resolveTargetedExtractorMessageContext(args) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  return normalizeText(
    args && args.userMessage != null ? args.userMessage
      : args && args.messageText != null ? args.messageText
        : ctx.inputText != null ? ctx.inputText
          : ctx.message != null ? ctx.message
            : ctx.text,
    800
  );
}

function buildTargetedExtractorRequest(args, evaluation) {
  const adapterDiagnostic = evaluation && isPlainObject(evaluation.adapterDiagnostic)
    ? evaluation.adapterDiagnostic
    : {};
  return targetedReportContractExtractor.buildTargetedReportContractExtractionRequest({
    evaluation,
    decision: evaluation && evaluation.decision,
    adapterDiagnostic,
    firstPassDiagnostics: adapterDiagnostic,
    userMessage: resolveTargetedExtractorMessageContext(args) || ''
  });
}

function resolveTargetedExtractorSeam(args) {
  const src = isPlainObject(args) ? args : {};
  return src.targetedReportContractExtractor
    || src.targetedReportContractExtractorSeam
    || src.targetedExtractor
    || src.targetedExtractorSeam
    || null;
}

function resolveTargetedExtractorProviderClient(args) {
  return resolveTargetedExtractorProviderClientInfo(args).client;
}

function resolveTargetedExtractorProviderClientInfo(args) {
  const src = isPlainObject(args) ? args : {};
  const explicitClient = src.targetedExtractorProviderClient
    || src.targetedReportContractExtractorProviderClient
    || null;
  if (explicitClient) {
    return {
      client: explicitClient,
      source: 'explicit_injected_client',
      kind: src.targetedProviderClientKind || 'explicit_injected_client'
    };
  }
  const targetedExtractorMode = normalizeTargetedExtractorMode(src.targetedExtractorMode);
  if (targetedExtractorMode !== TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW) {
    return { client: null, source: 'not_configured', kind: 'missing_client' };
  }
  const client = createTargetedExtractorProviderClientFromEnv(src);
  return {
    client,
    source: client ? 'env_gemini_fetch_client' : 'not_configured',
    kind: client ? 'env_gemini_fetch_client' : 'missing_client'
  };
}

function resolveTargetedExtractorTimeoutMs(value, targetedExtractorMode) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TARGETED_EXTRACTOR_TIMEOUT_MS;
  return Math.min(
    Math.max(Math.round(parsed), MIN_TARGETED_EXTRACTOR_TIMEOUT_MS),
    targetedExtractorTimeoutCeilingMs(targetedExtractorMode)
  );
}

function resolveTargetedExtractorTimeoutInput(args, targetedExtractorMode) {
  const src = isPlainObject(args) ? args : {};
  if (src.targetedExtractorTimeoutMs != null) return src.targetedExtractorTimeoutMs;
  if (targetedExtractorMode === TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW) {
    return process.env[TARGETED_EXTRACTOR_TIMEOUT_ENV];
  }
  return null;
}

function targetedProviderMsBucket(value) {
  return targetedReportContractExtractorProvider.diagnosticMsBucket(value);
}

function resolveTargetedExecutionContext(args) {
  const src = isPlainObject(args) ? args : {};
  const ctx = isPlainObject(src.ctx) ? src.ctx : {};
  const explicit = targetedProviderDiagnosticToken(
    src.targetedExecutionContext || ctx.targetedExecutionContext,
    null,
    TARGETED_PROVIDER_EXECUTION_CONTEXTS
  );
  if (explicit) return explicit;
  const provider = normalizeToken(ctx.provider, 64);
  if (provider === 'whatsapp'
      || provider === 'meta_whatsapp'
      || provider === 'twilio_whatsapp') {
    return 'live_runtime';
  }
  return 'unknown';
}

function resolveTargetedTimeoutSource(args, targetedExtractorMode) {
  const src = isPlainObject(args) ? args : {};
  const explicit = targetedProviderDiagnosticToken(src.targetedTimeoutSource, null);
  if (explicit) return explicit;
  if (src.targetedExtractorTimeoutMs != null) return 'explicit_arg';
  if (targetedExtractorMode === TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW
      && process.env[TARGETED_EXTRACTOR_TIMEOUT_ENV] != null) {
    return 'env';
  }
  return 'default';
}

function resolveTargetedProviderNameToken(args) {
  const src = isPlainObject(args) ? args : {};
  const explicit = targetedProviderDiagnosticToken(
    src.targetedProviderNameToken || src.targetedProviderName || src.targetedProvider,
    null
  );
  if (explicit) return explicit;
  return normalizeTargetedExtractorProvider(process.env[TARGETED_EXTRACTOR_PROVIDER_ENV])
    || TARGETED_EXTRACTOR_PROVIDER_GEMINI;
}

function resolveTargetedModelToken(args) {
  const src = isPlainObject(args) ? args : {};
  const explicit = targetedProviderDiagnosticToken(
    src.targetedModelToken || src.targetedModel || src.targetedExtractorModel,
    null
  );
  if (explicit) return explicit;
  return resolveTargetedExtractorModel(process.env[TARGETED_EXTRACTOR_MODEL_ENV]);
}

function buildTargetedRuntimeDiagnosticContext(args, targetedExtractorMode, firstPassElapsedMs, firstPassStatusFamily) {
  return {
    targetedExecutionContext: resolveTargetedExecutionContext(args),
    firstPassAdapterElapsedMsBucket: targetedProviderMsBucket(firstPassElapsedMs),
    firstPassAdapterStatusFamily: targetedProviderDiagnosticToken(firstPassStatusFamily, 'unknown'),
    targetedStartedAfterFirstPass: true,
    serviceUptimeBucket: typeof process.uptime === 'function'
      ? targetedProviderMsBucket(process.uptime() * 1000)
      : 'unknown',
    targetedTimeoutSource: resolveTargetedTimeoutSource(args, targetedExtractorMode),
    targetedProviderNameToken: resolveTargetedProviderNameToken(args),
    targetedModelToken: resolveTargetedModelToken(args)
  };
}

function callTargetedExtractorSeam(seam, request) {
  if (typeof seam === 'function') return seam(request);
  if (!isPlainObject(seam)) throw new Error('targeted_extractor_invalid');
  if (typeof seam.extractReportContract === 'function') return seam.extractReportContract(request);
  if (typeof seam.extractTargetedReportContract === 'function') return seam.extractTargetedReportContract(request);
  if (typeof seam.extract === 'function') return seam.extract(request);
  if (typeof seam.evaluate === 'function') return seam.evaluate(request);
  if (typeof seam.run === 'function') return seam.run(request);
  if (Object.prototype.hasOwnProperty.call(seam, 'response')) return seam.response;
  if (Object.prototype.hasOwnProperty.call(seam, 'output')) return seam.output;
  throw new Error('targeted_extractor_invalid');
}

async function invokeTargetedExtractorSeam(seam, request, timeoutMs) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('targeted_extractor_timeout');
      err.code = 'targeted_extractor_timeout';
      reject(err);
    }, resolveTargetedExtractorTimeoutMs(timeoutMs));
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => callTargetedExtractorSeam(seam, request)),
      timeoutPromise
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function unwrapTargetedExtractorOutput(response) {
  if (!isPlainObject(response)) return response;
  if (Object.prototype.hasOwnProperty.call(response, 'extractorOutput')) return response.extractorOutput;
  if (Object.prototype.hasOwnProperty.call(response, 'result')) return response.result;
  if (Object.prototype.hasOwnProperty.call(response, 'output')) return response.output;
  if (Object.prototype.hasOwnProperty.call(response, 'response')) return response.response;
  return response;
}

function classifyTargetedExtractorRequestFailure(err) {
  if (err && (err.code === 'targeted_extractor_timeout' || err.code === 'semantic_capability_adapter_timeout')) {
    return { status: 'timeout', failureFamily: 'timeout' };
  }
  if (err && Number(err.httpStatus) === 400) {
    return { status: 'schema_rejected', failureFamily: 'schema_rejected' };
  }
  const message = normalizeToken(err && err.message, 96);
  if (message && message.indexOf('timeout') !== -1) {
    return { status: 'timeout', failureFamily: 'timeout' };
  }
  return { status: 'request_failed', failureFamily: 'request_failed' };
}

function mergeTargetedExtractorReasonCodes(existingCodes) {
  const out = [];
  const seen = new Set();
  for (const code of ['targeted_extractor_validated_handoff'].concat(Array.isArray(existingCodes) ? existingCodes : [])) {
    const token = normalizeToken(code, 40);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out;
}

function buildTargetedExtractorHandoffDecision(originalDecision, projection, mergeStatus) {
  const src = isPlainObject(originalDecision) ? originalDecision : {};
  const contract = isPlainObject(projection && projection.reportContractEvidence)
    ? projection.reportContractEvidence
    : null;
  if (!contract || !TARGETED_EXTRACTOR_SAFE_REPORT_TARGETS.has(projection && projection.reportTarget)) {
    return { ok: false, failureFamily: 'projection_failed', decision: null, candidateProjection: null };
  }

  const targetEvidence = isPlainObject(contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const confidence = Number(targetEvidence.confidence);
  const handoffDecision = Object.assign({}, cloneJson(src), {
    capability: 'report_generation',
    capabilityConfidence: Number.isFinite(confidence) ? confidence : 0.94,
    delegateTarget: 'reporting',
    writeRisk: 'no_write',
    requiresConfirmation: false,
    deterministicAuthorityRequired: true,
    shouldAskClarifyingQuestion: false,
    clarifyQuestionType: 'none',
    memoryCandidate: false,
    noWrite: true,
    reasonCodes: mergeTargetedExtractorReasonCodes(src.reasonCodes),
    uncertainty: 'targeted_extractor_validated_handoff',
    reportTarget: projection.reportTarget,
    reportContractEvidence: cloneJson(contract)
  });
  if (!handoffDecision.schemaVersion) handoffDecision.schemaVersion = 'semantic_capability_decision.v1';
  if (!handoffDecision.userIntentSummary) handoffDecision.userIntentSummary = 'targeted_report_contract_handoff';
  if (!handoffDecision.modalityInterpretation) handoffDecision.modalityInterpretation = 'text_native';
  if (!handoffDecision.safetyBoundary) handoffDecision.safetyBoundary = 'normal';

  const initialValidation = validateSemanticCapabilityDecision(handoffDecision);
  if (!initialValidation.ok || !initialValidation.normalizedDecision) {
    return {
      ok: false,
      failureFamily: 'merge_validation_failed',
      decision: null,
      candidateProjection: null,
      validation: initialValidation
    };
  }

  const candidateProjection = reportCandidateProjection.projectReportCandidateFromContract({
    decision: initialValidation.normalizedDecision,
    validation: initialValidation
  });
  if (!candidateProjection || candidateProjection.present !== true || !candidateProjection.legacyReportCandidate) {
    return {
      ok: false,
      failureFamily: 'candidate_projection_failed',
      decision: null,
      candidateProjection
    };
  }

  const finalDecision = cloneJson(initialValidation.normalizedDecision);
  finalDecision.reportContractEvidence = cloneJson(candidateProjection.reportContractEvidence);
  const finalValidation = validateSemanticCapabilityDecision(finalDecision);
  if (!finalValidation.ok || !finalValidation.normalizedDecision) {
    return {
      ok: false,
      failureFamily: 'merge_validation_failed',
      decision: null,
      candidateProjection,
      validation: finalValidation
    };
  }

  return {
    ok: true,
    failureFamily: 'none',
    decision: finalValidation.normalizedDecision,
    candidateProjection,
    mergeStatus
  };
}

function attachTargetedExtractorDiagnostic(evaluation, diagnostic) {
  if (!isPlainObject(evaluation)) return evaluation;
  return Object.assign({}, evaluation, {
    targetedExtractorDiagnostic: buildTargetedExtractorDiagnostic(diagnostic)
  });
}

async function maybeApplyTargetedExtractorHandoff(args, evaluation, runtimeDiagnosticContext) {
  const targetedRuntimeDiagnostics = isPlainObject(runtimeDiagnosticContext)
    ? runtimeDiagnosticContext
    : {};
  if (!evaluation || !isPlainObject(evaluation.decision)) {
    return {
      evaluation,
      diagnostic: buildTargetedExtractorDiagnostic({
        targetedExtractorTriggered: false,
        targetedExtractorStatus: 'not_triggered',
        targetedExtractorFailureFamily: 'not_triggered'
      }),
      accepted: false
    };
  }

  const triggered = shouldTriggerTargetedExtractorHandoff(evaluation);
  if (!triggered) {
    const diagnostic = buildTargetedExtractorDiagnostic({
      targetedExtractorTriggered: false,
      targetedExtractorStatus: 'not_triggered',
      targetedExtractorFailureFamily: 'not_triggered'
    });
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  let request = null;
  let schemaBytes = null;
  try {
    request = buildTargetedExtractorRequest(args, evaluation);
    schemaBytes = request && request.schemaBudget && request.schemaBudget.bytes;
  } catch (err) {
    const diagnostic = buildTargetedExtractorDiagnostic({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'request_failed',
      targetedExtractorFailureFamily: 'request_failed'
    });
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  const targetedExtractorMode = getTargetedExtractorMode(args && (
    args.targetedExtractorMode != null
      ? args.targetedExtractorMode
      : args.targetedReportContractExtractorMode
  ));
  const targetedExtractorTimeout = resolveTargetedExtractorTimeoutMs(
    resolveTargetedExtractorTimeoutInput(args, targetedExtractorMode),
    targetedExtractorMode
  );

  if (targetedExtractorMode === TARGETED_EXTRACTOR_MODE_DISABLED) {
    const diagnostic = buildTargetedExtractorDiagnostic({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'not_configured',
      targetedExtractorFailureFamily: 'not_configured',
      targetedExtractorRequestMode: 'disabled',
      targetedExtractorProviderAttempted: false,
      targetedExtractorSchemaAttemptOutcomeFamily: 'not_attempted',
      targetedExtractorSchemaAttemptHttpStatusFamily: 'none',
      targetedExtractorTimeoutMs: targetedExtractorTimeout,
      targetedExtractorSchemaBytes: schemaBytes
    });
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  let extractorOutput = null;
  let providerMetadata = null;

  if (targetedExtractorMode === TARGETED_EXTRACTOR_MODE_MOCK_ONLY) {
    const seam = resolveTargetedExtractorSeam(args);
    if (!seam) {
      const diagnostic = buildTargetedExtractorDiagnostic({
        targetedExtractorTriggered: true,
        targetedExtractorStatus: 'not_configured',
        targetedExtractorFailureFamily: 'not_configured',
        targetedExtractorRequestMode: 'mock',
        targetedExtractorProviderAttempted: false,
        targetedExtractorSchemaAttemptOutcomeFamily: 'not_attempted',
        targetedExtractorSchemaAttemptHttpStatusFamily: 'none',
        targetedExtractorTimeoutMs: targetedExtractorTimeout,
        targetedExtractorSchemaBytes: schemaBytes
      });
      return {
        evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
        diagnostic,
        accepted: false
      };
    }

    let extractorResponse = null;
    try {
      extractorResponse = await invokeTargetedExtractorSeam(
        seam,
        request,
        targetedExtractorTimeout
      );
    } catch (err) {
      const failure = classifyTargetedExtractorRequestFailure(err);
      const diagnostic = buildTargetedExtractorDiagnostic({
        targetedExtractorTriggered: true,
        targetedExtractorStatus: failure.status,
        targetedExtractorFailureFamily: failure.failureFamily,
        targetedExtractorRequestMode: 'mock',
        targetedExtractorProviderAttempted: false,
        targetedExtractorSchemaAttemptOutcomeFamily: failure.failureFamily === 'timeout'
          ? 'timeout'
          : (failure.failureFamily === 'schema_rejected' ? 'http_400_schema' : 'provider_exception'),
        targetedExtractorSchemaAttemptHttpStatusFamily: failure.failureFamily === 'schema_rejected'
          ? 'http_400'
          : 'none',
        targetedExtractorTimeoutMs: targetedExtractorTimeout,
        targetedExtractorSchemaBytes: schemaBytes
      });
      return {
        evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
        diagnostic,
        accepted: false
      };
    }

    extractorOutput = unwrapTargetedExtractorOutput(extractorResponse);
    providerMetadata = {
      targetedExtractorRequestMode: 'mock',
      targetedExtractorProviderAttempted: false,
      targetedExtractorSchemaAttemptOutcomeFamily: 'success',
      targetedExtractorSchemaAttemptHttpStatusFamily: 'none',
      targetedExtractorTimeoutMs: targetedExtractorTimeout
    };
  } else if (targetedExtractorMode === TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW) {
    const providerClientInfo = resolveTargetedExtractorProviderClientInfo(Object.assign({}, isPlainObject(args) ? args : {}, {
      targetedExtractorMode
    }));
    const providerClient = providerClientInfo.client;
    const providerResult = await targetedReportContractExtractorProvider.extractTargetedReportContractWithProvider({
      request,
      providerClient,
      timeoutMs: targetedExtractorTimeout,
      targetedExtractorMode,
      targetedProviderClientKind: providerClientInfo.kind,
      targetedProviderClientSource: providerClientInfo.source,
      targetedTimeoutSource: targetedRuntimeDiagnostics.targetedTimeoutSource,
      targetedProviderNameToken: targetedRuntimeDiagnostics.targetedProviderNameToken,
      targetedModelToken: targetedRuntimeDiagnostics.targetedModelToken,
      targetedExecutionContext: targetedRuntimeDiagnostics.targetedExecutionContext,
      firstPassAdapterElapsedMsBucket: targetedRuntimeDiagnostics.firstPassAdapterElapsedMsBucket,
      firstPassAdapterStatusFamily: targetedRuntimeDiagnostics.firstPassAdapterStatusFamily,
      targetedStartedAfterFirstPass: targetedRuntimeDiagnostics.targetedStartedAfterFirstPass,
      serviceUptimeBucket: targetedRuntimeDiagnostics.serviceUptimeBucket
    });
    providerMetadata = Object.assign({
      targetedExtractorRequestMode: providerResult.requestMode || 'schema',
      targetedExtractorProviderAttempted: providerResult.providerAttempted === true,
      targetedExtractorSchemaAttemptOutcomeFamily: providerResult.schemaAttemptOutcomeFamily,
      targetedExtractorSchemaAttemptHttpStatusFamily: providerResult.schemaAttemptHttpStatusFamily,
      targetedExtractorElapsedMsBucket: providerResult.elapsedMsBucket,
      targetedExtractorTimeoutMs: providerResult.timeoutMs || targetedExtractorTimeout
    }, projectTargetedProviderParityDiagnosticFields(providerResult) || {});
    if (!providerResult.ok || !providerResult.extractorOutput) {
      const diagnostic = buildTargetedExtractorDiagnostic(Object.assign({
        targetedExtractorTriggered: true,
        targetedExtractorStatus: providerResult.status || 'request_failed',
        targetedExtractorFailureFamily: providerResult.failureFamily || 'request_failed',
        targetedExtractorSchemaBytes: schemaBytes
      }, providerMetadata));
      return {
        evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
        diagnostic,
        accepted: false
      };
    }
    extractorOutput = providerResult.extractorOutput;
  } else {
    const diagnostic = buildTargetedExtractorDiagnostic({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'not_configured',
      targetedExtractorFailureFamily: 'not_configured',
      targetedExtractorRequestMode: 'disabled',
      targetedExtractorProviderAttempted: false,
      targetedExtractorSchemaAttemptOutcomeFamily: 'not_attempted',
      targetedExtractorSchemaAttemptHttpStatusFamily: 'none',
      targetedExtractorTimeoutMs: targetedExtractorTimeout,
      targetedExtractorSchemaBytes: schemaBytes
    });
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  const validation = targetedReportContractExtractor.validateTargetedReportContractExtractionOutput(extractorOutput);
  if (!validation.ok || validation.accepted !== true) {
    const diagnostic = buildTargetedExtractorDiagnostic(Object.assign({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'rejected',
      targetedExtractorFailureFamily: validation.failureFamily || 'no_contract',
      targetedExtractorConfidenceBucket: validation.diagnostics
        && validation.diagnostics.targetedReportContractExtractorConfidenceBucket || 'unknown',
      targetedExtractorSchemaBytes: schemaBytes
    }, providerMetadata || {}));
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  const projection = targetedReportContractExtractor.projectTargetedReportContractEvidence({ validation });
  if (!projection.ok || !projection.reportContractEvidence) {
    const diagnostic = buildTargetedExtractorDiagnostic(Object.assign({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'rejected',
      targetedExtractorFailureFamily: projection.failureFamily || 'projection_failed',
      targetedExtractorConfidenceBucket: validation.normalizedOutput
        && validation.normalizedOutput.confidenceBucket || 'unknown',
      targetedExtractorReportTarget: projection.reportTarget || 'unknown',
      targetedExtractorContractPresence: false,
      targetedExtractorRequestedPeriodPresence: false,
      targetedExtractorSchemaBytes: schemaBytes
    }, providerMetadata || {}));
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  const mergeStatus = evaluation.decision.capability === 'report_generation'
    ? 'merged_existing_report_generation'
    : 'synthesized_report_generation_handoff';
  const handoff = buildTargetedExtractorHandoffDecision(evaluation.decision, projection, mergeStatus);
  if (!handoff.ok || !handoff.decision) {
    const diagnostic = buildTargetedExtractorDiagnostic(Object.assign({
      targetedExtractorTriggered: true,
      targetedExtractorStatus: 'merge_rejected',
      targetedExtractorFailureFamily: handoff.failureFamily || 'merge_validation_failed',
      targetedExtractorConfidenceBucket: validation.normalizedOutput
        && validation.normalizedOutput.confidenceBucket || 'unknown',
      targetedExtractorReportTarget: projection.reportTarget || 'unknown',
      targetedExtractorContractPresence: true,
      targetedExtractorRequestedPeriodPresence: projection.requestedPeriodPresence === true,
      targetedExtractorMergeStatus: 'rejected',
      targetedExtractorSchemaBytes: schemaBytes
    }, providerMetadata || {}));
    return {
      evaluation: attachTargetedExtractorDiagnostic(evaluation, diagnostic),
      diagnostic,
      accepted: false
    };
  }

  const diagnostic = buildTargetedExtractorDiagnostic(Object.assign({
    targetedExtractorTriggered: true,
    targetedExtractorStatus: 'accepted',
    targetedExtractorFailureFamily: 'none',
    targetedExtractorConfidenceBucket: validation.normalizedOutput
      && validation.normalizedOutput.confidenceBucket || 'high',
    targetedExtractorReportTarget: projection.reportTarget,
    targetedExtractorContractPresence: true,
    targetedExtractorRequestedPeriodPresence: true,
    targetedExtractorMergeStatus: handoff.mergeStatus,
    targetedExtractorPromotionInputPresence: true,
    targetedExtractorSchemaBytes: schemaBytes
  }, providerMetadata || {}));
  const mergedEvaluation = Object.assign({}, evaluation, {
    ok: true,
    failClosed: false,
    reason: null,
    decision: handoff.decision,
    targetedExtractorDiagnostic: diagnostic,
    targetedExtractorHandoff: {
      accepted: true,
      mergeStatus: handoff.mergeStatus,
      reportTarget: projection.reportTarget,
      reportCandidateProvenance: handoff.candidateProjection
        && handoff.candidateProjection.legacyReportCandidate
        && handoff.candidateProjection.legacyReportCandidate.provenance || null
    }
  });

  return {
    evaluation: mergedEvaluation,
    diagnostic,
    accepted: true
  };
}

function hasDecisionReasonCode(evaluation, reasonCode) {
  const token = normalizeToken(reasonCode);
  if (!token) return false;
  const decision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : {};
  const codes = Array.isArray(decision.reasonCodes) ? decision.reasonCodes : [];
  return codes.includes(token) || normalizeToken(evaluation && evaluation.reason) === token;
}

function buildCapabilityShadowStatus(adapter, evaluation) {
  if (!adapter) return 'adapter_unavailable_or_disabled';
  if (!evaluation || !isPlainObject(evaluation.decision)) return 'adapter_error';
  if (evaluation.ok === true && evaluation.failClosed !== true) return 'decision_ok';
  if (hasDecisionReasonCode(evaluation, 'semantic_capability_arbiter_timeout')
      || hasDecisionReasonCode(evaluation, 'semantic_capability_adapter_timeout')) {
    return 'timeout';
  }
  if (hasDecisionReasonCode(evaluation, 'invalid_adapter_output')
      || hasDecisionReasonCode(evaluation, 'low_confidence_fail_closed')
      || hasDecisionReasonCode(evaluation, 'invalid_normalized_decision')) {
    return 'fail_closed';
  }
  if (evaluation.failClosed === true || evaluation.ok === false) return 'adapter_error';
  return 'fail_closed';
}

function normalizeLowConfidenceDiagnosticToken(value, allowedValues) {
  const text = normalizeText(value, 80);
  if (!text || containsUnsafeSummaryText(text)) return null;
  const token = text.toLowerCase();
  if (!/^[a-z0-9_:-]+$/i.test(token)) return null;
  return allowedValues && allowedValues.has(token) ? token : null;
}

function normalizeLowConfidenceDiagnosticArray(value, allowedValues) {
  if (!Array.isArray(value)) return null;
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const token = normalizeLowConfidenceDiagnosticToken(item, allowedValues);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out.length ? out : null;
}

function normalizeAttemptCount(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, ADAPTER_ATTEMPT_REQUEST_MODES.size);
}

function projectAdapterAttemptLadderTraceFields(adapterDiagnostic) {
  const src = isPlainObject(adapterDiagnostic) ? adapterDiagnostic : {};
  const attemptedModes = normalizeLowConfidenceDiagnosticArray(
    src.attemptedModes,
    ADAPTER_ATTEMPT_REQUEST_MODES
  );
  const selectedMode = normalizeLowConfidenceDiagnosticToken(src.selectedMode, ADAPTER_ATTEMPT_REQUEST_MODES);
  const schemaOutcome = normalizeLowConfidenceDiagnosticToken(
    src.schemaAttemptOutcomeFamily,
    ADAPTER_ATTEMPT_OUTCOME_FAMILIES
  );
  const schemaHttpFamily = normalizeLowConfidenceDiagnosticToken(
    src.schemaAttemptHttpStatusFamily,
    ADAPTER_ATTEMPT_HTTP_STATUS_FAMILIES
  );
  const fallbackFromMode = normalizeLowConfidenceDiagnosticToken(src.fallbackFromMode, ADAPTER_ATTEMPT_REQUEST_MODES);
  const fallbackToMode = normalizeLowConfidenceDiagnosticToken(src.fallbackToMode, ADAPTER_ATTEMPT_REQUEST_MODES);
  const terminalMode = normalizeLowConfidenceDiagnosticToken(src.terminalMode, ADAPTER_ATTEMPT_REQUEST_MODES);
  const attemptCount = normalizeAttemptCount(src.attemptCount);
  const out = {};

  if (attemptedModes) out.adapterAttemptedModes = attemptedModes;
  if (selectedMode) out.adapterSelectedRequestMode = selectedMode;
  if (schemaOutcome) out.adapterSchemaAttemptOutcomeFamily = schemaOutcome;
  if (schemaHttpFamily) out.adapterSchemaAttemptHttpStatusFamily = schemaHttpFamily;
  if (typeof src.schemaFallbackObserved === 'boolean') out.adapterSchemaFallbackObserved = src.schemaFallbackObserved;
  if (fallbackFromMode) out.adapterFallbackFromMode = fallbackFromMode;
  if (fallbackToMode) out.adapterFallbackToMode = fallbackToMode;
  if (terminalMode) out.adapterTerminalRequestMode = terminalMode;
  if (attemptCount !== null) out.adapterAttemptCount = attemptCount;
  if (Object.keys(out).length) out.adapterAttemptLadderObserved = true;

  return Object.keys(out).length ? out : null;
}

function projectLowConfidenceDiagnosticTraceFields(adapterDiagnostic) {
  const src = isPlainObject(adapterDiagnostic) ? adapterDiagnostic : {};
  const out = {};

  for (const [field, allowedValues] of Object.entries(LOW_CONFIDENCE_DIAGNOSTIC_TOKEN_FIELD_ENUMS)) {
    const token = normalizeLowConfidenceDiagnosticToken(src[field], allowedValues);
    if (token != null) out[field] = token;
  }

  for (const field of LOW_CONFIDENCE_DIAGNOSTIC_BOOLEAN_FIELDS) {
    if (typeof src[field] === 'boolean') out[field] = src[field];
  }

  for (const [field, allowedValues] of Object.entries(LOW_CONFIDENCE_DIAGNOSTIC_ARRAY_TOKEN_FIELD_ENUMS)) {
    const tokens = normalizeLowConfidenceDiagnosticArray(src[field], allowedValues);
    if (tokens) out[field] = tokens;
  }

  Object.assign(out, projectAdapterAttemptLadderTraceFields(src) || {});

  return Object.keys(out).length ? out : null;
}

function buildSanitizedDecisionSummary(evaluation) {
  const decision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
  const adapterDiagnostic = evaluation && isPlainObject(evaluation.adapterDiagnostic)
    ? evaluation.adapterDiagnostic
    : null;
  if (!decision) return null;
  return compactObject({
    capability: normalizeToken(decision.capability),
    delegate: normalizeToken(decision.delegateTarget),
    delegateTarget: normalizeToken(decision.delegateTarget),
    noWrite: decision.noWrite === true,
    deterministicAuthority: typeof decision.deterministicAuthorityRequired === 'boolean'
      ? decision.deterministicAuthorityRequired
      : null,
    deterministicAuthorityRequired: typeof decision.deterministicAuthorityRequired === 'boolean'
      ? decision.deterministicAuthorityRequired
      : null,
    writeRisk: normalizeToken(decision.writeRisk),
    requiresConfirmation: typeof decision.requiresConfirmation === 'boolean'
      ? decision.requiresConfirmation
      : null,
    confidence: typeof decision.capabilityConfidence === 'number'
      ? decision.capabilityConfidence
      : null,
    capabilityConfidence: typeof decision.capabilityConfidence === 'number'
      ? decision.capabilityConfidence
      : null,
    failClosed: evaluation.failClosed === true,
    uncertainty: normalizeText(decision.uncertainty, 120),
    shouldAskClarifyingQuestion: typeof decision.shouldAskClarifyingQuestion === 'boolean'
      ? decision.shouldAskClarifyingQuestion
      : null,
    clarifyQuestionType: normalizeToken(decision.clarifyQuestionType),
    safetyBoundary: normalizeToken(decision.safetyBoundary),
    memoryCandidate: typeof decision.memoryCandidate === 'boolean' ? decision.memoryCandidate : null,
    reasonCodes: Array.isArray(decision.reasonCodes)
      ? decision.reasonCodes
        .map(code => normalizeToken(code))
        .filter(Boolean)
        .slice(0, 8)
      : null,
    adapterErrorCode: normalizeToken(adapterDiagnostic && adapterDiagnostic.adapterErrorCode),
    httpStatus: normalizeInteger(adapterDiagnostic && adapterDiagnostic.httpStatus),
    requestMode: normalizeToken(adapterDiagnostic && adapterDiagnostic.requestMode),
    apiErrorKind: normalizeToken(adapterDiagnostic && adapterDiagnostic.apiErrorKind),
    fieldViolationCount: normalizeInteger(adapterDiagnostic && adapterDiagnostic.fieldViolationCount),
    firstFieldViolationField: normalizeFieldPath(adapterDiagnostic && adapterDiagnostic.firstFieldViolationField)
  });
}

function buildSanitizedTraceRecord(args, event, capabilityInput, evaluation, capabilityShadowStatus) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const source = isPlainObject(event && event.source) ? event.source : {};
  const input = isPlainObject(capabilityInput && capabilityInput.llmInput) ? capabilityInput.llmInput : {};
  const safeContextSummary = isPlainObject(capabilityInput && capabilityInput.safeContextSummary)
    ? capabilityInput.safeContextSummary
    : {};
  const routing = isPlainObject(event && event.routing) ? event.routing : {};
  const adapterDiagnostic = evaluation && isPlainObject(evaluation.adapterDiagnostic)
    ? evaluation.adapterDiagnostic
    : {};
  const adapterAttemptLadderTraceFields = projectAdapterAttemptLadderTraceFields(adapterDiagnostic);
  const targetedExtractorTraceFields = projectTargetedExtractorTraceFields(
    evaluation && evaluation.targetedExtractorDiagnostic
  );

  return compactObject(Object.assign({
    schemaVersion: 's6e.semantic_capability_shadow.v1',
    traceMode: SHADOW_MODE_TRACE_ONLY,
    timestamp: ctx.tsIso || args.nowIso || null,
    localDate: ctx.dateStr || args.localDate || null,
    runtimeSurface: normalizeToken(args && args.kind) || 'message',
    capabilityShadowStatus,
    timeoutMs: normalizeInteger(args && args.timeoutMs),
    elapsedMs: normalizeInteger(args && args.elapsedMs),
    requestMode: normalizeToken(adapterDiagnostic.requestMode),
    adapterErrorCode: normalizeToken(adapterDiagnostic.adapterErrorCode),
    userRef: compactObject({
      userHash: hashRef('user', ctx.userId),
      providerUserHash: hashRef('provider_user', ctx.providerUserId),
      sourceRef: hashRef('source', ctx.provider && ctx.providerUserId ? `${ctx.provider}:${ctx.providerUserId}` : null)
    }),
    source: compactObject({
      modality: normalizeToken(source.modality),
      originalMessageType: normalizeToken(source.originalMessageType),
      effectiveSemanticMessageType: normalizeToken(source.effectiveSemanticMessageType),
      routeAsText: source.routeAsText === true,
      sourceMessageRef: normalizeToken(source.sourceMessageId),
      mediaRef: normalizeToken(source.mediaId || source.mediaItemId),
      photoAttemptRef: normalizeToken(source.photoAttemptId)
    }),
    input: compactObject({
      messageSummaryMasked: maskSummary(input.messageSummary),
      semanticCandidateKeys: isPlainObject(input.semanticCandidates)
        ? Object.keys(input.semanticCandidates).sort()
        : null,
      hasActivePending: safeContextSummary.hasActivePending === true,
      hasActiveQuestion: safeContextSummary.hasActiveQuestion === true
    }),
    decision: buildSanitizedDecisionSummary(evaluation),
    unifiedEvent: compactObject({
      eventId: normalizeToken(event && event.eventId),
      routing: compactObject({
        suggestedDelegateTarget: normalizeToken(routing.suggestedDelegateTarget)
      })
    })
  }, adapterAttemptLadderTraceFields || {}, targetedExtractorTraceFields || {})) || {};
}

async function evaluateSemanticCapabilityShadowRuntime(args) {
  const mode = getShadowMode(args && args.shadowMode);
  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return {
      ok: true,
      mode,
      evaluated: false,
      reason: 'shadow_disabled'
    };
  }

  const event = unifiedSemanticEventShadowRuntime.buildRuntimeUnifiedSemanticEvent(args);
  if (!event) {
    return {
      ok: true,
      mode,
      evaluated: false,
      reason: 'not_applicable'
    };
  }

  const capabilityContext = buildSafeCapabilityContext(args);
  const capabilityInput = buildSemanticCapabilityInput({
    unifiedEvent: event,
    context: capabilityContext
  });
  const timeoutMs = resolveCapabilityAdapterTimeoutMs(args && args.timeoutMs);
  const adapter = resolveAdapter(Object.assign({}, args, {
    semanticCapabilityAdapterMode: args && args.semanticCapabilityAdapterMode,
    timeoutMs
  }));
  const startedAt = Date.now();
  let evaluation = null;
  if (adapter) {
    appendLocalStructuredTrace(args, 'adapter_call_start', {
      provider: args && args.ctx && args.ctx.provider || null,
      messageType: args && args.ctx && args.ctx.messageType || null,
      route: args && args.route && args.route.intent || null,
      adapterStatus: 'adapter_calling',
      requestMode: getCapabilityAdapterMode(args && args.semanticCapabilityAdapterMode),
      timeoutMs
    });
    try {
      evaluation = await evaluateSemanticCapability({
        unifiedEvent: event,
        context: capabilityContext,
        adapter,
        timeoutMs,
        lowConfidenceThreshold: args && args.lowConfidenceThreshold
      });
    } catch (err) {
      appendLocalStructuredTrace(args, 'adapter_call_result', {
        provider: args && args.ctx && args.ctx.provider || null,
        messageType: args && args.ctx && args.ctx.messageType || null,
        route: args && args.route && args.route.intent || null,
        adapterStatus: 'adapter_exception',
        status: 'adapter_exception',
        requestMode: getCapabilityAdapterMode(args && args.semanticCapabilityAdapterMode),
        timeoutMs,
        elapsedMs: Math.max(0, Date.now() - startedAt),
        reason: 'adapter_exception'
      });
      throw err;
    }
  }
  const elapsedMs = Math.max(0, Date.now() - startedAt);
  const firstPassAdapterStatusFamily = buildCapabilityShadowStatus(adapter, evaluation);
  const targetedExtractorModeForDiagnostics = getTargetedExtractorMode(args && (
    args.targetedExtractorMode != null
      ? args.targetedExtractorMode
      : args.targetedReportContractExtractorMode
  ));
  const targetedExtractorHandoff = await maybeApplyTargetedExtractorHandoff(
    args,
    evaluation,
    buildTargetedRuntimeDiagnosticContext(
      args,
      targetedExtractorModeForDiagnostics,
      elapsedMs,
      firstPassAdapterStatusFamily
    )
  );
  evaluation = targetedExtractorHandoff.evaluation;
  const targetedExtractorTraceFields = projectTargetedExtractorTraceFields(
    targetedExtractorHandoff.diagnostic
  );
  const capabilityShadowStatus = buildCapabilityShadowStatus(adapter, evaluation);
  const lowConfidenceDiagnosticTraceFields = projectLowConfidenceDiagnosticTraceFields(
    evaluation && evaluation.adapterDiagnostic
  );
  appendLocalStructuredTrace(args, 'adapter_call_result', Object.assign({
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    adapterStatus: capabilityShadowStatus,
    status: capabilityShadowStatus,
    requestMode: getCapabilityAdapterMode(args && args.semanticCapabilityAdapterMode),
    timeoutMs,
    elapsedMs,
    reasonCodes: Array.isArray(evaluation && evaluation.decision && evaluation.decision.reasonCodes)
      ? evaluation.decision.reasonCodes
      : null
  }, lowConfidenceDiagnosticTraceFields || {}, targetedExtractorTraceFields || {}));
  const semanticCapabilitySummary = buildSemanticCapabilitySummaryFromDecision(
    evaluation && evaluation.decision
  );
  appendLocalStructuredTrace(args, 'capability_summary', {
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    semanticCapabilityStatus: capabilityShadowStatus,
    capabilityToken: semanticCapabilitySummary && semanticCapabilitySummary.capabilityToken || null,
    status: semanticCapabilitySummary && semanticCapabilitySummary.decisionStatus || null,
    hasSemanticCapabilitySummary: !!semanticCapabilitySummary
  });
  const safetyBoundarySummary = buildSafetyBoundarySummaryFromDecision(
    evaluation && evaluation.decision
  );
  appendLocalStructuredTrace(args, 'safety_boundary_evidence_materialized', {
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    semanticCapabilityStatus: capabilityShadowStatus,
    capabilityToken: safetyBoundarySummary && safetyBoundarySummary.capabilityToken || null,
    safetyBoundary: safetyBoundarySummary && safetyBoundarySummary.safetyBoundary || null,
    safetyBoundaryProvenance: safetyBoundarySummary && safetyBoundarySummary.safetyBoundaryProvenance || null,
    confidence: safetyBoundarySummary && safetyBoundarySummary.confidence || null,
    responsePolicy: safetyBoundarySummary && safetyBoundarySummary.responsePolicy || null,
    requiresUrgentCareLanguage: safetyBoundarySummary ? safetyBoundarySummary.requiresUrgentCareLanguage : null,
    noDiagnosis: safetyBoundarySummary ? safetyBoundarySummary.noDiagnosis : null,
    noTreatmentInstruction: safetyBoundarySummary ? safetyBoundarySummary.noTreatmentInstruction : null,
    hasSafetyBoundarySummary: !!safetyBoundarySummary,
    reasonCodes: safetyBoundarySummary && safetyBoundarySummary.reasonCodes || null
  });
  appendLocalStructuredTrace(args, 'report_target_summary', {
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    reportTarget: evaluation && evaluation.decision && evaluation.decision.reportTarget || null
  });
  appendLocalStructuredTrace(args, 'report_candidate_projection_start', {
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    reportTarget: evaluation && evaluation.decision && evaluation.decision.reportTarget || null,
    capabilityToken: semanticCapabilitySummary && semanticCapabilitySummary.capabilityToken || null
  });

  augmentEventWithValidatedReportCandidate(event, evaluation, semanticCapabilitySummary);
  const reportCandidate = event
    && event.semanticCandidates
    && event.semanticCandidates.reportCandidate || null;
  appendLocalStructuredTrace(args, 'report_candidate_projection_result', {
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    reportTarget: evaluation && evaluation.decision && evaluation.decision.reportTarget || null,
    hasReportCandidate: !!reportCandidate,
    reportCandidateSummary: reportCandidate && reportCandidate.summary || null,
    reportCandidateProvenance: reportCandidate && reportCandidate.provenance || null
  });
  appendLocalStructuredTrace(args, 'semantic_runtime_result', Object.assign({
    provider: args && args.ctx && args.ctx.provider || null,
    messageType: args && args.ctx && args.ctx.messageType || null,
    route: args && args.route && args.route.intent || null,
    evaluated: true,
    status: capabilityShadowStatus,
    semanticCapabilityStatus: capabilityShadowStatus,
    timeoutMs,
    elapsedMs,
    capabilityToken: semanticCapabilitySummary && semanticCapabilitySummary.capabilityToken || null,
    reportTarget: evaluation && evaluation.decision && evaluation.decision.reportTarget || null,
    reasonCodes: Array.isArray(evaluation && evaluation.decision && evaluation.decision.reasonCodes)
      ? evaluation.decision.reasonCodes
      : null,
    hasSemanticCapabilitySummary: !!semanticCapabilitySummary,
    hasReportCandidate: !!reportCandidate,
    reportCandidateSummary: reportCandidate && reportCandidate.summary || null,
    reportCandidateProvenance: reportCandidate && reportCandidate.provenance || null
  }, lowConfidenceDiagnosticTraceFields || {}, targetedExtractorTraceFields || {}));

  return {
    ok: true,
    mode,
    evaluated: true,
    timeoutMs,
    elapsedMs,
    capabilityShadowStatus,
    event,
    capabilityInput,
    evaluation,
    targetedExtractorDiagnostic: targetedExtractorHandoff.diagnostic,
    semanticCapabilitySummary,
    safetyBoundarySummary
  };
}

function getPrecomputedSemanticCapabilityShadowRuntime(args) {
  const runtime = isPlainObject(args && args.precomputedRuntime)
    ? args.precomputedRuntime
    : (isPlainObject(args && args.semanticCapabilityShadowRuntime)
      ? args.semanticCapabilityShadowRuntime
      : null);
  return runtime || null;
}

async function recordSemanticCapabilityShadowRuntime(args) {
  const rootDir = normalizeText(args && args.rootDir, 4096);
  if (!rootDir) {
    throw new Error('rootDir is required for semantic capability shadow runtime');
  }

  const precomputedRuntime = getPrecomputedSemanticCapabilityShadowRuntime(args);
  const runtime = precomputedRuntime || await evaluateSemanticCapabilityShadowRuntime(args);
  if (!runtime || runtime.evaluated !== true) {
    return runtime || {
      ok: true,
      mode: getShadowMode(args && args.shadowMode),
      written: false,
      reason: 'not_applicable'
    };
  }

  const record = buildSanitizedTraceRecord(
    Object.assign({}, args, {
      timeoutMs: runtime.timeoutMs,
      elapsedMs: runtime.elapsedMs
    }),
    runtime.event,
    runtime.capabilityInput,
    runtime.evaluation,
    runtime.capabilityShadowStatus
  );
  const traceFilePath = resolveTraceFilePath(rootDir);

  ds.appendJsonl(traceFilePath, record);

  if (typeof args.traceSink === 'function') {
    try {
      args.traceSink(cloneJson(record));
    } catch (err) {
      // Trace sink failures must never affect the runtime path.
    }
  }

  return {
    ok: true,
    mode: runtime.mode,
    written: true,
    traceFilePath,
    timeoutMs: runtime.timeoutMs,
    elapsedMs: runtime.elapsedMs,
    capabilityShadowStatus: runtime.capabilityShadowStatus,
    event: runtime.event,
    capabilityInput: runtime.capabilityInput,
    evaluation: runtime.evaluation,
    targetedExtractorDiagnostic: runtime.targetedExtractorDiagnostic || null,
    semanticCapabilitySummary: runtime.semanticCapabilitySummary,
    safetyBoundarySummary: runtime.safetyBoundarySummary,
    record
  };
}

module.exports = {
  CAPABILITY_ADAPTER_TIMEOUT_ENV,
  DEFAULT_CAPABILITY_ADAPTER_TIMEOUT_MS,
  MIN_CAPABILITY_ADAPTER_TIMEOUT_MS,
  MAX_CAPABILITY_ADAPTER_TIMEOUT_MS,
  SEMANTIC_CAPABILITY_SUMMARY_SCHEMA_VERSION,
  SEMANTIC_CAPABILITY_SUMMARY_PROVENANCE,
  SAFETY_BOUNDARY_SUMMARY_SCHEMA_VERSION,
  SAFETY_BOUNDARY_SUMMARY_PROVENANCE,
  SAFETY_BOUNDARY_RESPONSE_POLICY,
  MIN_SAFETY_BOUNDARY_CONFIDENCE,
  SHADOW_MODE_DISABLED,
  SHADOW_MODE_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  TARGETED_EXTRACTOR_MODE_ENV,
  TARGETED_EXTRACTOR_TIMEOUT_ENV,
  TARGETED_EXTRACTOR_PROVIDER_ENV,
  TARGETED_EXTRACTOR_MODEL_ENV,
  TARGETED_EXTRACTOR_ALLOW_LIVE_NETWORK_ENV,
  TARGETED_EXTRACTOR_MODE_DISABLED,
  TARGETED_EXTRACTOR_MODE_MOCK_ONLY,
  TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW,
  TARGETED_EXTRACTOR_MODE_PROVIDER_LIVE_SHADOW,
  TARGETED_EXTRACTOR_PROVIDER_GEMINI,
  DEFAULT_TARGETED_EXTRACTOR_MODEL,
  DEFAULT_TARGETED_EXTRACTOR_TIMEOUT_MS,
  MIN_TARGETED_EXTRACTOR_TIMEOUT_MS,
  MAX_TARGETED_EXTRACTOR_TIMEOUT_MS,
  MAX_TARGETED_EXTRACTOR_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS,
  normalizeShadowMode,
  getShadowMode,
  normalizeTargetedExtractorMode,
  getTargetedExtractorMode,
  normalizeTargetedExtractorProvider,
  targetedExtractorLiveNetworkAllowed,
  resolveTargetedExtractorModel,
  createTargetedExtractorProviderClientFromEnv,
  resolveTargetedExtractorTimeoutMs,
  resolveTargetedExtractorTimeoutInput,
  targetedExtractorTimeoutCeilingMs,
  getCapabilityAdapterMode,
  CAPABILITY_ADAPTER_MODE_ENV,
  resolveCapabilityAdapterTimeoutMs,
  resolveTimeoutMs: resolveCapabilityAdapterTimeoutMs,
  resolveTraceFilePath,
  buildSafeCapabilityContext,
  augmentEventWithValidatedReportCandidate,
  evaluateSemanticCapabilityShadowRuntime,
  buildSemanticCapabilitySummaryFromDecision,
  buildSemanticCapabilitySummarySourceRef,
  buildSafetyBoundarySummaryFromDecision,
  buildSafetyBoundarySummarySourceRef,
  mapDecisionSafetyBoundaryToClass,
  buildSanitizedTraceRecord,
  projectAdapterAttemptLadderTraceFields,
  projectLowConfidenceDiagnosticTraceFields,
  projectTargetedExtractorTraceFields,
  shouldTriggerTargetedExtractorHandoff,
  normalizeSemanticCapabilitySummary,
  normalizeSafetyBoundarySummary,
  recordSemanticCapabilityShadowRuntime,
  validateSemanticCapabilitySummary,
  validateSafetyBoundarySummary
};
