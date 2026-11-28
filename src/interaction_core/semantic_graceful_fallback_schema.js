'use strict';

const INPUT_SCHEMA_VERSION = 'semantic_graceful_fallback_input.v1';
const DECISION_SCHEMA_VERSION = 'semantic_graceful_fallback_decision.v1';
const TRACE_SCHEMA_VERSION = 'semantic_graceful_fallback_trace.v1';

const FAMILIES = Object.freeze([
  'OLD_OR_UNSUPPORTED_PERIOD_REPORT',
  'AMBIGUOUS_REPORT_REQUEST',
  'LOW_CONFIDENCE_REPORT_OR_TRACKING',
  'OFF_SCOPE_OR_UNRELATED',
  'SUPPORTIVE_NON_REPORT',
  'EXPLICIT_NEGATION_NON_REPORT',
  'UNSUPPORTED_BUT_NEAR_SCOPE',
  // V0.7 Semantic Boundary Contract: a distinct, non-collapsing family for light / general harmless
  // turns so they no longer fall through to the terminal HARD_FALLBACK_LAST_RESORT.
  'LIGHT_GENERAL_BRIEF_ANSWER',
  'HARD_FALLBACK_LAST_RESORT'
]);

const REASONS = Object.freeze([
  'report_intent_with_old_or_unsupported_period_signal_but_no_safe_contract',
  'report_intent_with_missing_or_ambiguous_period',
  'report_intent_with_missing_or_ambiguous_target',
  'weak_report_or_tracking_signal_low_confidence',
  'confident_off_scope_intent',
  'supportive_lifestyle_need_without_write_intent',
  'explicit_report_negation_respected',
  'near_scope_capability_not_supported',
  'light_general_brief_answer_within_safe_scope',
  'insufficient_signal_after_safe_narrowing'
]);

const CONFIDENCE_BUCKETS = Object.freeze([
  'bounded_high',
  'bounded_medium',
  'bounded_low'
]);

const WRITE_POLICIES = Object.freeze(['no_write']);
const REPORT_POLICIES = Object.freeze(['no_report']);
const PENDING_POLICIES = Object.freeze(['no_pending_mutation']);
const TONES = Object.freeze(['warm_bounded']);

const SUGGESTED_USER_DIRECTIONS = Object.freeze([
  'ask_supported_or_nearer_period',
  'ask_report_scope',
  'invite_clearer_tracking_or_report_request',
  'redirect_off_scope_briefly',
  'offer_supportive_next_step',
  'respect_negation_and_stay_conversational',
  'acknowledge_near_scope_limit',
  'answer_briefly_and_bridge',
  'generic_safe_narrowing'
]);

const NON_APPLICATION_REASONS = Object.freeze([
  'protected_owner_active',
  'invalid_input',
  'not_safe_to_apply'
]);

function freezeReasonMap(map) {
  for (const key of Object.keys(map)) {
    Object.freeze(map[key]);
  }
  return Object.freeze(map);
}

const REASONS_BY_FAMILY = freezeReasonMap({
  OLD_OR_UNSUPPORTED_PERIOD_REPORT: [
    'report_intent_with_old_or_unsupported_period_signal_but_no_safe_contract'
  ],
  AMBIGUOUS_REPORT_REQUEST: [
    'report_intent_with_missing_or_ambiguous_period',
    'report_intent_with_missing_or_ambiguous_target'
  ],
  LOW_CONFIDENCE_REPORT_OR_TRACKING: [
    'weak_report_or_tracking_signal_low_confidence'
  ],
  OFF_SCOPE_OR_UNRELATED: [
    'confident_off_scope_intent'
  ],
  SUPPORTIVE_NON_REPORT: [
    'supportive_lifestyle_need_without_write_intent'
  ],
  EXPLICIT_NEGATION_NON_REPORT: [
    'explicit_report_negation_respected'
  ],
  UNSUPPORTED_BUT_NEAR_SCOPE: [
    'near_scope_capability_not_supported'
  ],
  LIGHT_GENERAL_BRIEF_ANSWER: [
    'light_general_brief_answer_within_safe_scope'
  ],
  HARD_FALLBACK_LAST_RESORT: [
    'insufficient_signal_after_safe_narrowing'
  ]
});

const DEFAULT_REASON_BY_FAMILY = Object.freeze(Object.keys(REASONS_BY_FAMILY).reduce((acc, family) => {
  acc[family] = REASONS_BY_FAMILY[family][0];
  return acc;
}, {}));

const DEFAULT_DIRECTION_BY_FAMILY = Object.freeze({
  OLD_OR_UNSUPPORTED_PERIOD_REPORT: 'ask_supported_or_nearer_period',
  AMBIGUOUS_REPORT_REQUEST: 'ask_report_scope',
  LOW_CONFIDENCE_REPORT_OR_TRACKING: 'invite_clearer_tracking_or_report_request',
  OFF_SCOPE_OR_UNRELATED: 'redirect_off_scope_briefly',
  SUPPORTIVE_NON_REPORT: 'offer_supportive_next_step',
  EXPLICIT_NEGATION_NON_REPORT: 'respect_negation_and_stay_conversational',
  UNSUPPORTED_BUT_NEAR_SCOPE: 'acknowledge_near_scope_limit',
  LIGHT_GENERAL_BRIEF_ANSWER: 'answer_briefly_and_bridge',
  HARD_FALLBACK_LAST_RESORT: 'generic_safe_narrowing'
});

const DEFAULT_CONFIDENCE_BY_FAMILY = Object.freeze({
  OLD_OR_UNSUPPORTED_PERIOD_REPORT: 'bounded_medium',
  AMBIGUOUS_REPORT_REQUEST: 'bounded_medium',
  LOW_CONFIDENCE_REPORT_OR_TRACKING: 'bounded_low',
  OFF_SCOPE_OR_UNRELATED: 'bounded_high',
  SUPPORTIVE_NON_REPORT: 'bounded_medium',
  EXPLICIT_NEGATION_NON_REPORT: 'bounded_high',
  UNSUPPORTED_BUT_NEAR_SCOPE: 'bounded_medium',
  LIGHT_GENERAL_BRIEF_ANSWER: 'bounded_medium',
  HARD_FALLBACK_LAST_RESORT: 'bounded_low'
});

const ALLOWED_INPUT_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'routeResultSummary',
  'capabilitySummary',
  'targetedExtractorSummary',
  'reportContractSummary',
  'reportCandidateSummary',
  'usfgSummary',
  'finalizationSummary',
  'safetyBoundarySummary',
  'conversationContextSummary'
]);

const ALLOWED_DECISION_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'applied',
  'family',
  'reason',
  'confidence',
  'writePolicy',
  'reportPolicy',
  'pendingPolicy',
  'currentDefaultAllowed',
  'routePromotionAllowed',
  'rendererBypassAllowed',
  'rp13BypassAllowed',
  'usfgBypassAllowed',
  'suggestedUserDirection',
  'tone',
  'requiresClarification',
  'negationRespected',
  'lastResort',
  'replyPolicyHints',
  'trace',
  'nonApplicationReason'
]);

const ALLOWED_REPLY_POLICY_HINT_KEYS = Object.freeze([
  'maxSentences',
  'allowExamplesOnly',
  'mustAvoidReportClaim',
  'mustAvoidWriteClaim',
  'mustAvoidCurrentDayFraming'
]);

const ALLOWED_TRACE_KEYS = Object.freeze([
  'schemaVersion',
  'family',
  'reason',
  'confidence',
  'applied',
  'requiresClarification',
  'negationRespected',
  'lastResort',
  'writePolicy',
  'reportPolicy',
  'pendingPolicy',
  'currentDefaultAllowed',
  'routePromotionAllowed',
  'rendererBypassAllowed',
  'rp13BypassAllowed',
  'usfgBypassAllowed',
  'suggestedUserDirection',
  'safeFamilyEvidence',
  'rawPayloadIncluded',
  'boundedSummaryOnly'
]);

const DEFAULT_REPLY_POLICY_HINTS = Object.freeze({
  maxSentences: 2,
  allowExamplesOnly: true,
  mustAvoidReportClaim: true,
  mustAvoidWriteClaim: true,
  mustAvoidCurrentDayFraming: true
});

const ENUMS = Object.freeze({
  FAMILIES,
  REASONS,
  CONFIDENCE_BUCKETS,
  WRITE_POLICIES,
  REPORT_POLICIES,
  PENDING_POLICIES,
  SUGGESTED_USER_DIRECTIONS,
  TONES,
  NON_APPLICATION_REASONS
});

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function createSemanticGracefulFallbackDecision(overrides) {
  const src = overrides || {};
  const applied = src.applied === true;
  if (!applied) {
    const nonApplicationReason = NON_APPLICATION_REASONS.includes(src.nonApplicationReason)
      ? src.nonApplicationReason
      : 'not_safe_to_apply';
    return {
      schemaVersion: DECISION_SCHEMA_VERSION,
      applied: false,
      nonApplicationReason
    };
  }

  const family = FAMILIES.includes(src.family) ? src.family : 'HARD_FALLBACK_LAST_RESORT';
  const allowedReasons = REASONS_BY_FAMILY[family] || [];
  const reason = allowedReasons.includes(src.reason) ? src.reason : DEFAULT_REASON_BY_FAMILY[family];
  const confidence = CONFIDENCE_BUCKETS.includes(src.confidence)
    ? src.confidence
    : DEFAULT_CONFIDENCE_BY_FAMILY[family];
  const suggestedUserDirection = SUGGESTED_USER_DIRECTIONS.includes(src.suggestedUserDirection)
    ? src.suggestedUserDirection
    : DEFAULT_DIRECTION_BY_FAMILY[family];
  const negationRespected = family === 'EXPLICIT_NEGATION_NON_REPORT';
  const lastResort = family === 'HARD_FALLBACK_LAST_RESORT';
  const requiresClarification = src.requiresClarification === true
    || family === 'AMBIGUOUS_REPORT_REQUEST'
    || family === 'LOW_CONFIDENCE_REPORT_OR_TRACKING';

  const decision = {
    schemaVersion: DECISION_SCHEMA_VERSION,
    applied: true,
    family,
    reason,
    confidence,
    writePolicy: 'no_write',
    reportPolicy: 'no_report',
    pendingPolicy: 'no_pending_mutation',
    currentDefaultAllowed: false,
    routePromotionAllowed: false,
    rendererBypassAllowed: false,
    rp13BypassAllowed: false,
    usfgBypassAllowed: false,
    suggestedUserDirection,
    tone: 'warm_bounded',
    requiresClarification,
    negationRespected,
    lastResort,
    replyPolicyHints: cloneJson(DEFAULT_REPLY_POLICY_HINTS)
  };

  decision.trace = {
    schemaVersion: TRACE_SCHEMA_VERSION,
    family,
    reason,
    confidence,
    applied: true,
    requiresClarification,
    negationRespected,
    lastResort,
    writePolicy: decision.writePolicy,
    reportPolicy: decision.reportPolicy,
    pendingPolicy: decision.pendingPolicy,
    currentDefaultAllowed: false,
    routePromotionAllowed: false,
    rendererBypassAllowed: false,
    rp13BypassAllowed: false,
    usfgBypassAllowed: false,
    suggestedUserDirection,
    safeFamilyEvidence: true,
    rawPayloadIncluded: false,
    boundedSummaryOnly: true
  };

  return decision;
}

module.exports = {
  INPUT_SCHEMA_VERSION,
  DECISION_SCHEMA_VERSION,
  TRACE_SCHEMA_VERSION,
  FAMILIES,
  REASONS,
  CONFIDENCE_BUCKETS,
  WRITE_POLICIES,
  REPORT_POLICIES,
  PENDING_POLICIES,
  SUGGESTED_USER_DIRECTIONS,
  TONES,
  NON_APPLICATION_REASONS,
  REASONS_BY_FAMILY,
  DEFAULT_REASON_BY_FAMILY,
  DEFAULT_DIRECTION_BY_FAMILY,
  DEFAULT_CONFIDENCE_BY_FAMILY,
  ALLOWED_INPUT_TOP_LEVEL_KEYS,
  ALLOWED_DECISION_TOP_LEVEL_KEYS,
  ALLOWED_REPLY_POLICY_HINT_KEYS,
  ALLOWED_TRACE_KEYS,
  DEFAULT_REPLY_POLICY_HINTS,
  ENUMS,
  createSemanticGracefulFallbackDecision
};
