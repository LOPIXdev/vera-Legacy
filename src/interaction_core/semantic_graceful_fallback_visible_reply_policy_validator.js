'use strict';

const {
  VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
  VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION,
  VISIBLE_REPLY_FAMILIES,
  APPLIED_VISIBLE_REPLY_FAMILIES,
  NOOP_VISIBLE_REPLY_FAMILIES,
  VISIBLE_USER_DIRECTIONS,
  ASK_USER_DIRECTION_PREFIX,
  USER_DIRECTIONS_REQUIRING_CLARIFICATION,
  PROHIBITED_CLAIMS,
  COPY_GENERATION_POLICIES,
  VISIBLE_TEXT_SOURCES,
  VISIBLE_REPLY_REASONS,
  VISIBLE_REASONS_BY_FAMILY,
  MANDATORY_PROHIBITED_CLAIMS,
  REQUIRED_SAFETY_FLAGS,
  ALLOWED_VISIBLE_POLICY_TOP_LEVEL_KEYS,
  ALLOWED_VISIBLE_POLICY_TRACE_KEYS,
  FORBIDDEN_VISIBLE_POLICY_KEY_TOKENS,
  DECISION_SCHEMA_VERSION
} = require('./semantic_graceful_fallback_visible_reply_policy_schema');

const POLICY_KEY_SET = new Set(ALLOWED_VISIBLE_POLICY_TOP_LEVEL_KEYS);
const TRACE_KEY_SET = new Set(ALLOWED_VISIBLE_POLICY_TRACE_KEYS);
const FAMILY_SET = new Set(VISIBLE_REPLY_FAMILIES);
const APPLIED_FAMILY_SET = new Set(APPLIED_VISIBLE_REPLY_FAMILIES);
const NOOP_FAMILY_SET = new Set(NOOP_VISIBLE_REPLY_FAMILIES);
const DIRECTION_SET = new Set(VISIBLE_USER_DIRECTIONS);
const CLAIM_SET = new Set(PROHIBITED_CLAIMS);
const COPY_POLICY_SET = new Set(COPY_GENERATION_POLICIES);
const TEXT_SOURCE_SET = new Set(VISIBLE_TEXT_SOURCES);
const REASON_SET = new Set(VISIBLE_REPLY_REASONS);
const MANDATORY_CLAIM_SET = new Set(MANDATORY_PROHIBITED_CLAIMS);
const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_VISIBLE_POLICY_KEY_TOKENS);
const CLARIFICATION_DIRECTION_SET = new Set(USER_DIRECTIONS_REQUIRING_CLARIFICATION);

const ALLOWED_STRING_VALUES = new Set([
  VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
  VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION,
  DECISION_SCHEMA_VERSION,
  'warm_bounded',
  'tr',
  'no_write',
  'no_report',
  'no_pending_mutation',
  'NONE',
  'SOURCE_FAMILY_HARD_FALLBACK_LAST_RESORT',
  'SOURCE_TEST_CONTRACT_ONLY'
].concat(
  VISIBLE_REPLY_FAMILIES,
  VISIBLE_USER_DIRECTIONS,
  PROHIBITED_CLAIMS,
  COPY_GENERATION_POLICIES,
  VISIBLE_TEXT_SOURCES,
  VISIBLE_REPLY_REASONS
));

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeKey(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase();
}

function pathJoin(base, key) {
  return base ? `${base}.${key}` : key;
}

function addError(errors, code, path) {
  errors.push(path ? `${code}:${path}` : code);
}

function resultFrom(errors) {
  return {
    valid: errors.length === 0,
    errors
  };
}

function containsUnsafeString(value) {
  if (typeof value !== 'string') return false;
  if (ALLOWED_STRING_VALUES.has(value)) return false;
  return value.length > 120
    || /https?:\/\//i.test(value)
    || /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret)\b/i.test(value)
    || /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{8,}\b/.test(value)
    || /(?:^|\D)\+\d{8,15}(?:\D|$)/.test(value)
    || /\b\d{10,15}\b/.test(value)
    || /\b[A-Za-z0-9-]{48,}\b/.test(value)
    || /\b(?:data:image|data:audio|base64)\b/i.test(value)
    || /\b[A-Za-z0-9+/]{80,}={0,2}\b/.test(value)
    || /\b(?:selected[_-]?live|diagnosis|therapy|crisis|rendered[_-]?report|write[_-]?allowed)\b/i.test(value)
    || /\b(?:fixed[_-]?reply|canonical[_-]?reply|exact[_-]?output)\b/i.test(value);
}

function scanForForbidden(value, path, errors, seen) {
  if (value == null) return;
  if (typeof value === 'string') {
    if (containsUnsafeString(value)) addError(errors, 'unsafe_string_value', path);
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) {
    addError(errors, 'cyclic_object_forbidden', path);
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanForForbidden(value[index], `${path}[${index}]`, errors, seen);
    }
    return;
  }

  if (!isPlainObject(value)) {
    addError(errors, 'non_plain_object_forbidden', path);
    return;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = pathJoin(path, key);
    if (FORBIDDEN_KEY_SET.has(normalizeKey(key))) addError(errors, 'forbidden_key', nextPath);
    scanForForbidden(entryValue, nextPath, errors, seen);
  }
}

function validateUniqueStringArray(value, set, code, path, errors) {
  if (!Array.isArray(value)) {
    addError(errors, `${code}_must_be_array`, path);
    return [];
  }
  const seen = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== 'string' || !set.has(entry)) {
      addError(errors, code, `${path}[${index}]`);
      continue;
    }
    if (seen.has(entry)) addError(errors, `${code}_duplicate`, `${path}[${index}]`);
    seen.add(entry);
  }
  return Array.from(seen);
}

function userDirectionRequiresClarification(direction) {
  return DIRECTION_SET.has(direction)
    && (CLARIFICATION_DIRECTION_SET.has(direction)
      || direction.startsWith(ASK_USER_DIRECTION_PREFIX));
}

function validateCommonPolicy(policy, errors) {
  if (!isPlainObject(policy)) {
    addError(errors, 'policy_must_be_object', '');
    return false;
  }

  for (const key of Object.keys(policy)) {
    if (!POLICY_KEY_SET.has(key)) addError(errors, 'unexpected_top_level_key', key);
  }

  scanForForbidden(policy, '', errors, new Set());

  for (const field of ALLOWED_VISIBLE_POLICY_TOP_LEVEL_KEYS) {
    if (!hasOwn(policy, field)) addError(errors, 'required_field_missing', field);
  }

  if (policy.schemaVersion !== VISIBLE_REPLY_POLICY_SCHEMA_VERSION) {
    addError(errors, 'invalid_schema_version', 'schemaVersion');
  }
  if (typeof policy.applied !== 'boolean') addError(errors, 'applied_must_be_boolean', 'applied');
  if (!FAMILY_SET.has(policy.family)) addError(errors, 'unknown_family', 'family');
  if (!REASON_SET.has(policy.reason)) addError(errors, 'unknown_reason', 'reason');
  if (policy.sourceDecisionSchemaVersion !== DECISION_SCHEMA_VERSION) {
    addError(errors, 'invalid_source_decision_schema_version', 'sourceDecisionSchemaVersion');
  }
  if (policy.tone !== 'warm_bounded') addError(errors, 'tone_must_be_warm_bounded', 'tone');
  if (policy.locale !== 'tr') addError(errors, 'locale_must_be_tr', 'locale');
  if (!Number.isInteger(policy.maxSentences) || policy.maxSentences < 0 || policy.maxSentences > 2) {
    addError(errors, 'max_sentences_must_be_integer_0_to_2', 'maxSentences');
  }
  if (!COPY_POLICY_SET.has(policy.copyGenerationPolicy)) {
    addError(errors, 'unknown_copy_generation_policy', 'copyGenerationPolicy');
  }
  if (!TEXT_SOURCE_SET.has(policy.visibleTextSource)) {
    addError(errors, 'unknown_visible_text_source', 'visibleTextSource');
  }

  const directions = validateUniqueStringArray(
    policy.allowedUserDirections,
    DIRECTION_SET,
    'unknown_user_direction',
    'allowedUserDirections',
    errors
  );
  const claims = validateUniqueStringArray(policy.prohibitedClaims, CLAIM_SET, 'unknown_prohibited_claim', 'prohibitedClaims', errors);
  for (const claim of MANDATORY_CLAIM_SET) {
    if (!claims.includes(claim)) addError(errors, 'mandatory_prohibited_claim_missing', `prohibitedClaims.${claim}`);
  }

  for (const [field, expected] of Object.entries(REQUIRED_SAFETY_FLAGS)) {
    if (policy[field] !== expected) addError(errors, 'required_safety_flag_mismatch', field);
  }

  if (typeof policy.requiresClarification !== 'boolean') {
    addError(errors, 'requires_clarification_must_be_boolean', 'requiresClarification');
  }
  if (directions.some(userDirectionRequiresClarification) && policy.requiresClarification !== true) {
    addError(errors, 'ask_direction_requires_clarification', 'requiresClarification');
  }
  if (typeof policy.protectedOwnerNoop !== 'boolean') {
    addError(errors, 'protected_owner_noop_must_be_boolean', 'protectedOwnerNoop');
  }
  if (typeof policy.urgentSafetyNoop !== 'boolean') {
    addError(errors, 'urgent_safety_noop_must_be_boolean', 'urgentSafetyNoop');
  }

  if (FAMILY_SET.has(policy.family) && REASON_SET.has(policy.reason)) {
    const allowedReasons = VISIBLE_REASONS_BY_FAMILY[policy.family] || [];
    if (!allowedReasons.includes(policy.reason)) addError(errors, 'reason_not_allowed_for_family', 'reason');
  }

  validateVisibleReplyPolicyTrace(policy.trace, policy, errors);
  return true;
}

function validateAppliedVisibleReplyPolicy(policy) {
  const errors = [];
  validateCommonPolicy(policy, errors);

  if (policy.applied !== true) addError(errors, 'applied_policy_must_apply', 'applied');
  if (!APPLIED_FAMILY_SET.has(policy.family)) addError(errors, 'applied_family_required', 'family');
  if (policy.sourceDecisionFamily !== policy.family) {
    addError(errors, 'source_decision_family_must_match_family', 'sourceDecisionFamily');
  }
  if (!Number.isInteger(policy.maxSentences) || policy.maxSentences < 1 || policy.maxSentences > 2) {
    addError(errors, 'applied_max_sentences_must_be_1_to_2', 'maxSentences');
  }

  const directions = Array.isArray(policy.allowedUserDirections) ? policy.allowedUserDirections : [];
  if (directions.length !== 1 || directions[0] === 'NO_VISIBLE_DIRECTION') {
    addError(errors, 'applied_requires_one_visible_direction', 'allowedUserDirections');
  }

  if (policy.protectedOwnerNoop !== false) addError(errors, 'applied_protected_noop_must_be_false', 'protectedOwnerNoop');
  if (policy.urgentSafetyNoop !== false) addError(errors, 'applied_urgent_noop_must_be_false', 'urgentSafetyNoop');
  if (policy.copyGenerationPolicy === 'NO_VISIBLE_TEXT') {
    addError(errors, 'applied_copy_policy_cannot_be_no_visible_text', 'copyGenerationPolicy');
  }
  if (policy.visibleTextSource === 'NO_VISIBLE_TEXT') {
    addError(errors, 'applied_text_source_cannot_be_no_visible_text', 'visibleTextSource');
  }

  return resultFrom(errors);
}

function validateNoopVisibleReplyPolicy(policy) {
  const errors = [];
  validateCommonPolicy(policy, errors);

  if (policy.applied !== false) addError(errors, 'noop_policy_must_not_apply', 'applied');
  if (!NOOP_FAMILY_SET.has(policy.family)) addError(errors, 'noop_family_required', 'family');
  if (policy.sourceDecisionFamily !== null) {
    addError(errors, 'noop_source_decision_family_must_be_null', 'sourceDecisionFamily');
  }
  if (policy.maxSentences !== 0) addError(errors, 'noop_max_sentences_must_be_zero', 'maxSentences');
  if (!Array.isArray(policy.allowedUserDirections)
    || policy.allowedUserDirections.length !== 1
    || policy.allowedUserDirections[0] !== 'NO_VISIBLE_DIRECTION') {
    addError(errors, 'noop_requires_no_visible_direction', 'allowedUserDirections');
  }
  if (policy.requiresClarification !== false) {
    addError(errors, 'noop_requires_clarification_must_be_false', 'requiresClarification');
  }
  if (policy.copyGenerationPolicy !== 'NO_VISIBLE_TEXT') {
    addError(errors, 'noop_copy_policy_must_be_no_visible_text', 'copyGenerationPolicy');
  }
  if (policy.visibleTextSource !== 'NO_VISIBLE_TEXT') {
    addError(errors, 'noop_text_source_must_be_no_visible_text', 'visibleTextSource');
  }

  if (policy.family === 'PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF') {
    if (policy.protectedOwnerNoop !== true) addError(errors, 'protected_noop_flag_required', 'protectedOwnerNoop');
    if (policy.urgentSafetyNoop !== false) addError(errors, 'protected_noop_urgent_flag_must_be_false', 'urgentSafetyNoop');
  }
  if (policy.family === 'URGENT_SAFETY_OWNER_NO_VISIBLE_SGF') {
    if (policy.urgentSafetyNoop !== true) addError(errors, 'urgent_noop_flag_required', 'urgentSafetyNoop');
    if (policy.protectedOwnerNoop !== false) addError(errors, 'urgent_noop_protected_flag_must_be_false', 'protectedOwnerNoop');
  }

  return resultFrom(errors);
}

function validateVisibleReplyPolicy(policy) {
  if (!isPlainObject(policy)) return resultFrom(['policy_must_be_object']);
  if (policy.applied === true) return validateAppliedVisibleReplyPolicy(policy);
  if (policy.applied === false) return validateNoopVisibleReplyPolicy(policy);
  const errors = [];
  validateCommonPolicy(policy, errors);
  addError(errors, 'applied_must_be_boolean', 'applied');
  return resultFrom(errors);
}

function validateVisibleReplyPolicyTrace(trace, policy) {
  const errors = Array.isArray(arguments[2]) ? arguments[2] : [];
  if (!isPlainObject(trace)) {
    addError(errors, 'trace_must_be_object', 'trace');
    return resultFrom(errors);
  }

  for (const key of Object.keys(trace)) {
    if (!TRACE_KEY_SET.has(key)) addError(errors, 'unexpected_trace_key', `trace.${key}`);
  }
  for (const field of ALLOWED_VISIBLE_POLICY_TRACE_KEYS) {
    if (!hasOwn(trace, field)) addError(errors, 'required_trace_field_missing', `trace.${field}`);
  }

  if (trace.schemaVersion !== VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION) {
    addError(errors, 'invalid_trace_schema_version', 'trace.schemaVersion');
  }
  if (trace.sourceDecisionValidated !== true) {
    addError(errors, 'trace_source_decision_validated_required', 'trace.sourceDecisionValidated');
  }
  if (trace.boundedSummaryOnly !== true) {
    addError(errors, 'trace_bounded_summary_only_required', 'trace.boundedSummaryOnly');
  }
  if (trace.rawPayloadIncluded !== false) {
    addError(errors, 'trace_raw_payload_included_must_be_false', 'trace.rawPayloadIncluded');
  }
  if (trace.visibleTextIncluded !== false) {
    addError(errors, 'trace_visible_text_included_must_be_false', 'trace.visibleTextIncluded');
  }
  if (trace.visibleBehaviorClaimed !== false) {
    addError(errors, 'trace_visible_behavior_claimed_must_be_false', 'trace.visibleBehaviorClaimed');
  }
  if (trace.runtimeSeamScope !== 'SOURCE_TEST_CONTRACT_ONLY') {
    addError(errors, 'trace_runtime_scope_must_be_source_test_only', 'trace.runtimeSeamScope');
  }
  if (trace.familyCollapseNote !== 'NONE'
    && trace.familyCollapseNote !== 'SOURCE_FAMILY_HARD_FALLBACK_LAST_RESORT') {
    addError(errors, 'unknown_family_collapse_note', 'trace.familyCollapseNote');
  }
  if (policy && policy.family === 'HARD_FALLBACK_LAST_RESORT'
    && trace.familyCollapseNote !== 'SOURCE_FAMILY_HARD_FALLBACK_LAST_RESORT') {
    addError(errors, 'hard_fallback_trace_note_required', 'trace.familyCollapseNote');
  }
  if (policy && policy.family !== 'HARD_FALLBACK_LAST_RESORT'
    && trace.familyCollapseNote !== 'NONE') {
    addError(errors, 'family_collapse_note_only_for_hard_fallback', 'trace.familyCollapseNote');
  }

  if (arguments.length < 3) return resultFrom(errors);
  return resultFrom([]);
}

function isValidVisibleReplyPolicy(policy) {
  return validateVisibleReplyPolicy(policy).valid;
}

module.exports = {
  validateVisibleReplyPolicy,
  validateAppliedVisibleReplyPolicy,
  validateNoopVisibleReplyPolicy,
  validateVisibleReplyPolicyTrace,
  isValidVisibleReplyPolicy
};
