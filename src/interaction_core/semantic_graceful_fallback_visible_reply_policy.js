'use strict';

const {
  DECISION_SCHEMA_VERSION
} = require('./semantic_graceful_fallback_schema');
const {
  validateSemanticGracefulFallbackDecision
} = require('./semantic_graceful_fallback_validator');
const {
  VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
  VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION,
  APPLIED_VISIBLE_REPLY_FAMILIES,
  NOOP_VISIBLE_REPLY_FAMILIES,
  VISIBLE_USER_DIRECTIONS,
  VISIBLE_REASONS_BY_FAMILY,
  DEFAULT_USER_DIRECTION_BY_VISIBLE_FAMILY,
  ASK_USER_DIRECTION_PREFIX,
  USER_DIRECTIONS_REQUIRING_CLARIFICATION,
  MANDATORY_PROHIBITED_CLAIMS,
  REQUIRED_SAFETY_FLAGS
} = require('./semantic_graceful_fallback_visible_reply_policy_schema');
const {
  validateVisibleReplyPolicy
} = require('./semantic_graceful_fallback_visible_reply_policy_validator');

const APPLIED_FAMILY_SET = new Set(APPLIED_VISIBLE_REPLY_FAMILIES);
const NOOP_FAMILY_SET = new Set(NOOP_VISIBLE_REPLY_FAMILIES);
const DIRECTION_SET = new Set(VISIBLE_USER_DIRECTIONS);
const CLARIFICATION_DIRECTION_SET = new Set(USER_DIRECTIONS_REQUIRING_CLARIFICATION);

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function validationErrorStrings(validation) {
  if (!validation || !Array.isArray(validation.errors)) return ['source_decision_validation_failed'];
  return validation.errors.map(error => {
    if (typeof error === 'string') return error;
    if (error && typeof error.code === 'string') {
      return error.path ? `${error.code}:${error.path}` : error.code;
    }
    return String(error);
  });
}

function failClosed(errors) {
  return {
    applied: false,
    policy: null,
    errors: Array.isArray(errors) && errors.length ? errors.slice() : ['visible_reply_policy_failed_closed']
  };
}

function okResult(policy) {
  return {
    applied: policy.applied === true,
    policy,
    errors: []
  };
}

function deriveDefaultUserDirectionForFamily(family) {
  return DEFAULT_USER_DIRECTION_BY_VISIBLE_FAMILY[family] || null;
}

function deriveProhibitedClaimsForFamily(family) {
  if (!APPLIED_FAMILY_SET.has(family) && !NOOP_FAMILY_SET.has(family)) return [];
  return MANDATORY_PROHIBITED_CLAIMS.slice();
}

function deriveCopyGenerationPolicyForFamily(family) {
  if (!APPLIED_FAMILY_SET.has(family)) return null;
  return 'POLICY_SLOTS_ONLY_NO_RESPONSE_PACK';
}

function maxSentencesFromDecision(decision) {
  const maxSentences = decision
    && decision.replyPolicyHints
    && Number.isInteger(decision.replyPolicyHints.maxSentences)
    ? decision.replyPolicyHints.maxSentences
    : 2;
  if (maxSentences < 1) return 1;
  if (maxSentences > 2) return 2;
  return maxSentences;
}

function userDirectionRequiresClarification(direction) {
  return DIRECTION_SET.has(direction)
    && (CLARIFICATION_DIRECTION_SET.has(direction)
      || direction.startsWith(ASK_USER_DIRECTION_PREFIX));
}

function buildTrace(family) {
  return {
    schemaVersion: VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION,
    sourceDecisionValidated: true,
    boundedSummaryOnly: true,
    rawPayloadIncluded: false,
    visibleTextIncluded: false,
    familyCollapseNote: family === 'HARD_FALLBACK_LAST_RESORT'
      ? 'SOURCE_FAMILY_HARD_FALLBACK_LAST_RESORT'
      : 'NONE',
    runtimeSeamScope: 'SOURCE_TEST_CONTRACT_ONLY',
    visibleBehaviorClaimed: false
  };
}

function validatePolicyOrFail(policy) {
  const validation = validateVisibleReplyPolicy(policy);
  if (validation.valid) return okResult(policy);
  return failClosed(validation.errors);
}

function projectVisibleReplyPolicyFromSgfDecision(decision) {
  try {
    const sourceValidation = validateSemanticGracefulFallbackDecision(decision);
    if (!sourceValidation.valid) return failClosed(validationErrorStrings(sourceValidation));
    if (!decision || decision.applied !== true) return failClosed(['source_decision_not_applied']);
    if (!APPLIED_FAMILY_SET.has(decision.family)) return failClosed(['source_decision_family_not_visible_applied']);

    const family = decision.family;
    const allowedReasons = VISIBLE_REASONS_BY_FAMILY[family] || [];
    const reason = allowedReasons.includes(decision.reason) ? decision.reason : allowedReasons[0];
    const direction = deriveDefaultUserDirectionForFamily(family);
    if (!reason || !direction || direction === 'NO_VISIBLE_DIRECTION') {
      return failClosed(['visible_reply_policy_projection_missing_family_slot']);
    }

    const policy = Object.assign({
      schemaVersion: VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
      applied: true,
      family,
      reason,
      sourceDecisionSchemaVersion: decision.schemaVersion || DECISION_SCHEMA_VERSION,
      sourceDecisionFamily: family,
      tone: 'warm_bounded',
      maxSentences: maxSentencesFromDecision(decision),
      allowedUserDirections: [direction],
      prohibitedClaims: deriveProhibitedClaimsForFamily(family),
      requiresClarification: userDirectionRequiresClarification(direction),
      protectedOwnerNoop: false,
      urgentSafetyNoop: false,
      locale: 'tr',
      copyGenerationPolicy: deriveCopyGenerationPolicyForFamily(family),
      visibleTextSource: 'POLICY_ONLY_NO_TEXT',
      trace: buildTrace(family)
    }, REQUIRED_SAFETY_FLAGS);

    return validatePolicyOrFail(policy);
  } catch (err) {
    return failClosed(['visible_reply_policy_projection_error']);
  }
}

function buildNoopPolicy(family) {
  const reason = family === 'PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF'
    ? 'protected_owner_active_no_visible_sgf'
    : 'urgent_safety_owner_no_visible_sgf';
  const policy = Object.assign({
    schemaVersion: VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
    applied: false,
    family,
    reason,
    sourceDecisionSchemaVersion: DECISION_SCHEMA_VERSION,
    sourceDecisionFamily: null,
    tone: 'warm_bounded',
    maxSentences: 0,
    allowedUserDirections: ['NO_VISIBLE_DIRECTION'],
    prohibitedClaims: deriveProhibitedClaimsForFamily(family),
    requiresClarification: false,
    protectedOwnerNoop: family === 'PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF',
    urgentSafetyNoop: family === 'URGENT_SAFETY_OWNER_NO_VISIBLE_SGF',
    locale: 'tr',
    copyGenerationPolicy: 'NO_VISIBLE_TEXT',
    visibleTextSource: 'NO_VISIBLE_TEXT',
    trace: buildTrace(family)
  }, REQUIRED_SAFETY_FLAGS);
  return policy;
}

function projectNoopVisibleReplyPolicy(family) {
  try {
    if (!NOOP_FAMILY_SET.has(family)) return failClosed(['unknown_noop_visible_reply_family']);
    return validatePolicyOrFail(buildNoopPolicy(family));
  } catch (err) {
    return failClosed(['visible_reply_noop_policy_projection_error']);
  }
}

function projectProtectedOwnerNoopVisibleReplyPolicy() {
  return projectNoopVisibleReplyPolicy('PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF');
}

function projectUrgentSafetyNoopVisibleReplyPolicy() {
  return projectNoopVisibleReplyPolicy('URGENT_SAFETY_OWNER_NO_VISIBLE_SGF');
}

module.exports = {
  projectVisibleReplyPolicyFromSgfDecision,
  projectProtectedOwnerNoopVisibleReplyPolicy,
  projectUrgentSafetyNoopVisibleReplyPolicy,
  deriveDefaultUserDirectionForFamily,
  deriveProhibitedClaimsForFamily,
  deriveCopyGenerationPolicyForFamily,
  cloneJson
};
