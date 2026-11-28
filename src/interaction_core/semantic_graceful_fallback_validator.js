'use strict';

const {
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
  ALLOWED_INPUT_TOP_LEVEL_KEYS,
  ALLOWED_DECISION_TOP_LEVEL_KEYS,
  ALLOWED_REPLY_POLICY_HINT_KEYS,
  ALLOWED_TRACE_KEYS
} = require('./semantic_graceful_fallback_schema');

const FAMILY_SET = new Set(FAMILIES);
const REASON_SET = new Set(REASONS);
const CONFIDENCE_SET = new Set(CONFIDENCE_BUCKETS);
const WRITE_POLICY_SET = new Set(WRITE_POLICIES);
const REPORT_POLICY_SET = new Set(REPORT_POLICIES);
const PENDING_POLICY_SET = new Set(PENDING_POLICIES);
const DIRECTION_SET = new Set(SUGGESTED_USER_DIRECTIONS);
const TONE_SET = new Set(TONES);
const NON_APPLICATION_REASON_SET = new Set(NON_APPLICATION_REASONS);
const INPUT_TOP_LEVEL_KEY_SET = new Set(ALLOWED_INPUT_TOP_LEVEL_KEYS);
const DECISION_TOP_LEVEL_KEY_SET = new Set(ALLOWED_DECISION_TOP_LEVEL_KEYS);
const REPLY_POLICY_HINT_KEY_SET = new Set(ALLOWED_REPLY_POLICY_HINT_KEYS);
const TRACE_KEY_SET = new Set(ALLOWED_TRACE_KEYS);

function joinParts(parts) {
  return parts.join('');
}

function normalizeKey(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase();
}

function keyToken(parts) {
  return normalizeKey(joinParts(parts));
}

const FORBIDDEN_RAW_KEY_TOKENS = new Set([
  keyToken(['raw', 'User', 'Text']),
  keyToken(['raw', 'Text']),
  keyToken(['message', 'Text']),
  keyToken(['provider', 'Payload']),
  keyToken(['raw', 'Provider', 'Payload']),
  keyToken(['webhook', 'Payload']),
  keyToken(['raw', 'Webhook', 'Payload']),
  keyToken(['token']),
  keyToken(['access', 'Token']),
  keyToken(['auth', 'Token']),
  keyToken(['authorization']),
  keyToken(['secret']),
  keyToken(['api', 'Key']),
  keyToken(['phone', 'Number']),
  keyToken(['phone']),
  keyToken(['wamid']),
  keyToken(['base', '64']),
  keyToken(['raw', 'Transcript']),
  keyToken(['transcript']),
  keyToken(['conversation', 'Transcript']),
  keyToken(['media', 'Bytes']),
  keyToken(['cookie']),
  keyToken(['session', 'File'])
]);

const FORBIDDEN_REPLY_KEY_TOKENS = new Set([
  keyToken(['template', 'Id']),
  keyToken(['response', 'Pack', 'Id']),
  keyToken(['response', 'Pack']),
  keyToken(['exact', 'Output']),
  keyToken(['canonical', 'Reply', 'Text']),
  keyToken(['fixed', 'Reply']),
  keyToken(['reply', 'Text']),
  keyToken(['response', 'Text']),
  keyToken(['final', 'Response', 'Text']),
  keyToken(['turkish', 'Reply']),
  keyToken(['reply', 'Copy']),
  keyToken(['canonical', 'Copy'])
]);

const FORBIDDEN_PERIOD_AUTHORITY_KEY_TOKENS = new Set([
  keyToken(['parsed', 'Period']),
  keyToken(['report', 'Period']),
  keyToken(['requested', 'Period']),
  keyToken(['period', 'Start']),
  keyToken(['period', 'End']),
  keyToken(['start', 'Date']),
  keyToken(['end', 'Date']),
  keyToken(['anchor', 'Date']),
  keyToken(['target', 'Date']),
  keyToken(['resolved', 'Date']),
  keyToken(['report', 'Target']),
  keyToken(['report', 'Target', 'Kind'])
]);

const FORBIDDEN_AUTHORITY_KEY_TOKENS = new Set([
  keyToken(['medical', 'Diagnosis']),
  keyToken(['diagnosis']),
  keyToken(['diagnose']),
  keyToken(['therapy', 'Owner']),
  keyToken(['therapist']),
  keyToken(['crisis', 'Owner']),
  keyToken(['report', 'Markdown']),
  keyToken(['rendered', 'Report']),
  keyToken(['report', 'Html']),
  keyToken(['generated', 'Report']),
  keyToken(['report', 'Object']),
  keyToken(['promote', 'Now']),
  keyToken(['promotion', 'Authorized']),
  keyToken(['write', 'Allowed']),
  keyToken(['canonical', 'Write', 'Allowed']),
  keyToken(['deterministic', 'Write', 'Authorized']),
  keyToken(['pending', 'Mutation', 'Allowed']),
  keyToken(['pending', 'Create', 'Allowed']),
  keyToken(['pending', 'Mutation']),
  keyToken(['canonical', 'Write']),
  keyToken(['memory', 'Write']),
  keyToken(['fake', 'Report']),
  keyToken(['fake', 'No', 'Data'])
]);

const SCENARIO_INPUT_KEY_TOKENS = new Set([
  keyToken(['scenario', 'Id']),
  keyToken(['fixture', 'Id']),
  keyToken(['fixture', 'Name']),
  keyToken(['case', 'Id']),
  keyToken(['test', 'Case', 'Id']),
  keyToken(['selected', 'Scenario'])
]);

const INPUT_STRING_TOKEN_RE = /^[A-Za-z0-9_.:-]+$/;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function addError(errors, code, path, detail) {
  const error = { code, path: path || '' };
  if (detail) error.detail = detail;
  errors.push(error);
}

function resultFrom(errors) {
  return {
    valid: errors.length === 0,
    errors
  };
}

function pathJoin(base, key) {
  return base ? `${base}.${key}` : key;
}

function containsUnsafeString(value) {
  if (typeof value !== 'string') return false;
  return /https?:\/\//i.test(value)
    || /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret)\b/i.test(value)
    || /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{8,}\b/.test(value)
    || /(?:^|\D)\+\d{8,15}(?:\D|$)/.test(value)
    || /\b\d{10,15}\b/.test(value)
    || /\bwamid(?:\.|:)[A-Za-z0-9._-]{8,}/i.test(value)
    || /\b[A-Za-z0-9-]{48,}\b/.test(value)
    || /\b(?:data:image|data:audio|base64)\b/i.test(value)
    || /\b[A-Za-z0-9+/]{80,}={0,2}\b/.test(value);
}

function rawKeyViolation(key) {
  const normalized = normalizeKey(key);
  if (normalized === keyToken(['raw', 'Payload', 'Included'])) return false;
  if (normalized === keyToken(['capability', 'Token'])) return false;
  return FORBIDDEN_RAW_KEY_TOKENS.has(normalized);
}

function decisionKeyViolation(key) {
  const normalized = normalizeKey(key);
  if (FORBIDDEN_REPLY_KEY_TOKENS.has(normalized)) return 'exact_reply_field_forbidden';
  if (FORBIDDEN_PERIOD_AUTHORITY_KEY_TOKENS.has(normalized)) return 'parsed_period_authority_forbidden';
  if (FORBIDDEN_AUTHORITY_KEY_TOKENS.has(normalized)) return 'unsafe_authority_field_forbidden';
  if (rawKeyViolation(key)) return 'raw_payload_key_forbidden';
  return null;
}

function inputKeyViolation(key) {
  const normalized = normalizeKey(key);
  if (SCENARIO_INPUT_KEY_TOKENS.has(normalized)) return 'scenario_id_input_rejected';
  if (rawKeyViolation(key)) return 'raw_payload_key_forbidden';
  return null;
}

function scanDecisionForForbidden(value, path, errors) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanDecisionForForbidden(value[index], `${path}[${index}]`, errors);
    }
    return;
  }

  if (typeof value === 'string') {
    if (containsUnsafeString(value)) addError(errors, 'unsafe_string_value', path);
    if (/\b(?:diagnosis|therapy_owner|therapist|crisis_owner|rendered_report|promote_now|write_allowed)\b/i.test(value)) {
      addError(errors, 'unsafe_authority_value_forbidden', path);
    }
    return;
  }

  if (!isPlainObject(value)) return;

  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = pathJoin(path, key);
    const violation = decisionKeyViolation(key);
    if (violation) addError(errors, violation, nextPath);
    scanDecisionForForbidden(entryValue, nextPath, errors);
  }
}

function scanInputForForbidden(value, path, errors) {
  if (Array.isArray(value)) {
    if (value.length > 8) addError(errors, 'input_array_too_large', path);
    for (let index = 0; index < value.length; index += 1) {
      scanInputForForbidden(value[index], `${path}[${index}]`, errors);
    }
    return;
  }

  if (typeof value === 'string') {
    if (value.length > 80 || !INPUT_STRING_TOKEN_RE.test(value)) {
      addError(errors, 'unbounded_text_value_rejected', path);
    }
    if (containsUnsafeString(value)) addError(errors, 'unsafe_string_value', path);
    return;
  }

  if (!isPlainObject(value)) return;

  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = pathJoin(path, key);
    const violation = inputKeyViolation(key);
    if (violation) addError(errors, violation, nextPath);
    scanInputForForbidden(entryValue, nextPath, errors);
  }
}

function validateBoundedInputShape(value, path, errors, depth) {
  if (depth > 6) {
    addError(errors, 'input_depth_exceeded', path);
    return;
  }

  if (value == null) return;

  if (Array.isArray(value)) {
    if (value.length > 8) addError(errors, 'input_array_too_large', path);
    for (let index = 0; index < value.length; index += 1) {
      validateBoundedInputShape(value[index], `${path}[${index}]`, errors, depth + 1);
    }
    return;
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 32) addError(errors, 'input_object_too_wide', path);
    for (const [key, entryValue] of Object.entries(value)) {
      validateBoundedInputShape(entryValue, pathJoin(path, key), errors, depth + 1);
    }
    return;
  }

  if (typeof value === 'string') {
    if (value.length > 80 || !INPUT_STRING_TOKEN_RE.test(value)) {
      addError(errors, 'unbounded_text_value_rejected', path);
    }
    return;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) addError(errors, 'input_number_not_finite', path);
    return;
  }

  if (typeof value === 'boolean') return;
  addError(errors, 'input_scalar_type_forbidden', path);
}

function validateSemanticGracefulFallbackInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    addError(errors, 'input_must_be_object', '');
    return resultFrom(errors);
  }

  for (const key of Object.keys(input)) {
    if (!INPUT_TOP_LEVEL_KEY_SET.has(key)) addError(errors, 'unexpected_input_key', key);
  }

  if (input.schemaVersion !== INPUT_SCHEMA_VERSION) {
    addError(errors, 'invalid_input_schema_version', 'schemaVersion');
  }

  for (const key of Object.keys(input)) {
    if (key === 'schemaVersion') continue;
    if (!isPlainObject(input[key])) addError(errors, 'summary_must_be_object', key);
  }

  scanInputForForbidden(input, '', errors);
  validateBoundedInputShape(input, '', errors, 0);
  return resultFrom(errors);
}

function validateEnumValue(value, set, code, path, errors) {
  if (!set.has(value)) addError(errors, code, path);
}

function validateRequiredAppliedField(decision, field, errors) {
  if (!hasOwn(decision, field)) addError(errors, 'required_decision_field_missing', field);
}

function validateBooleanField(decision, field, errors) {
  if (typeof decision[field] !== 'boolean') addError(errors, 'decision_field_must_be_boolean', field);
}

function validateFalseField(decision, field, code, errors) {
  validateBooleanField(decision, field, errors);
  if (decision[field] === true) addError(errors, code, field);
}

function validateReplyPolicyHints(hints, errors) {
  if (!isPlainObject(hints)) {
    addError(errors, 'reply_policy_hints_must_be_object', 'replyPolicyHints');
    return;
  }

  for (const key of Object.keys(hints)) {
    if (!REPLY_POLICY_HINT_KEY_SET.has(key)) {
      addError(errors, 'unexpected_reply_policy_hint_key', `replyPolicyHints.${key}`);
    }
  }

  if (typeof hints.maxSentences !== 'number' || !Number.isFinite(hints.maxSentences)) {
    addError(errors, 'max_sentences_must_be_number', 'replyPolicyHints.maxSentences');
  } else if (hints.maxSentences > 2) {
    addError(errors, 'max_sentences_too_high', 'replyPolicyHints.maxSentences');
  }

  for (const key of ['allowExamplesOnly', 'mustAvoidReportClaim', 'mustAvoidWriteClaim', 'mustAvoidCurrentDayFraming']) {
    if (hints[key] !== true) addError(errors, 'reply_policy_hint_must_stay_true', `replyPolicyHints.${key}`);
  }
}

function validateTrace(trace, decision, errors) {
  if (!isPlainObject(trace)) {
    addError(errors, 'trace_must_be_object', 'trace');
    return;
  }

  for (const key of Object.keys(trace)) {
    if (!TRACE_KEY_SET.has(key)) addError(errors, 'unexpected_trace_key', `trace.${key}`);
  }

  if (trace.schemaVersion !== TRACE_SCHEMA_VERSION) addError(errors, 'invalid_trace_schema_version', 'trace.schemaVersion');
  if (trace.family !== decision.family) addError(errors, 'trace_family_mismatch', 'trace.family');
  if (trace.reason !== decision.reason) addError(errors, 'trace_reason_mismatch', 'trace.reason');
  if (trace.confidence !== decision.confidence) addError(errors, 'trace_confidence_mismatch', 'trace.confidence');
  if (trace.applied !== true) addError(errors, 'trace_applied_must_be_true', 'trace.applied');
  if (trace.writePolicy !== 'no_write') addError(errors, 'trace_write_policy_must_be_no_write', 'trace.writePolicy');
  if (trace.reportPolicy !== 'no_report') addError(errors, 'trace_report_policy_must_be_no_report', 'trace.reportPolicy');
  if (trace.pendingPolicy !== 'no_pending_mutation') addError(errors, 'trace_pending_policy_must_be_no_pending_mutation', 'trace.pendingPolicy');

  for (const field of [
    'currentDefaultAllowed',
    'routePromotionAllowed',
    'rendererBypassAllowed',
    'rp13BypassAllowed',
    'usfgBypassAllowed',
    'rawPayloadIncluded'
  ]) {
    if (trace[field] !== false) addError(errors, 'trace_forbidden_boolean_must_be_false', `trace.${field}`);
  }

  if (trace.safeFamilyEvidence !== true) addError(errors, 'trace_safe_family_evidence_required', 'trace.safeFamilyEvidence');
  if (trace.boundedSummaryOnly !== true) addError(errors, 'trace_bounded_summary_only_required', 'trace.boundedSummaryOnly');
}

function validateSemanticGracefulFallbackDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    addError(errors, 'decision_must_be_object', '');
    return resultFrom(errors);
  }

  for (const key of Object.keys(decision)) {
    if (!DECISION_TOP_LEVEL_KEY_SET.has(key)) addError(errors, 'unexpected_decision_key', key);
  }

  scanDecisionForForbidden(decision, '', errors);

  if (decision.schemaVersion !== DECISION_SCHEMA_VERSION) {
    addError(errors, 'invalid_decision_schema_version', 'schemaVersion');
  }
  if (typeof decision.applied !== 'boolean') {
    addError(errors, 'applied_must_be_boolean', 'applied');
  }

  if (decision.applied !== true) {
    if (hasOwn(decision, 'nonApplicationReason')) {
      validateEnumValue(decision.nonApplicationReason, NON_APPLICATION_REASON_SET, 'unknown_non_application_reason', 'nonApplicationReason', errors);
    }
    if (hasOwn(decision, 'family')) validateEnumValue(decision.family, FAMILY_SET, 'unknown_family', 'family', errors);
    if (hasOwn(decision, 'reason')) validateEnumValue(decision.reason, REASON_SET, 'unknown_reason', 'reason', errors);
    return resultFrom(errors);
  }

  for (const field of [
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
    'trace'
  ]) {
    validateRequiredAppliedField(decision, field, errors);
  }

  if (!hasOwn(decision, 'family')) addError(errors, 'missing_family_when_applied', 'family');
  validateEnumValue(decision.family, FAMILY_SET, 'unknown_family', 'family', errors);
  validateEnumValue(decision.reason, REASON_SET, 'unknown_reason', 'reason', errors);
  validateEnumValue(decision.confidence, CONFIDENCE_SET, 'unknown_confidence', 'confidence', errors);
  validateEnumValue(decision.writePolicy, WRITE_POLICY_SET, 'write_policy_must_be_no_write', 'writePolicy', errors);
  validateEnumValue(decision.reportPolicy, REPORT_POLICY_SET, 'report_policy_must_be_no_report', 'reportPolicy', errors);
  validateEnumValue(decision.pendingPolicy, PENDING_POLICY_SET, 'pending_policy_must_be_no_pending_mutation', 'pendingPolicy', errors);
  validateEnumValue(decision.suggestedUserDirection, DIRECTION_SET, 'unknown_suggested_user_direction', 'suggestedUserDirection', errors);
  validateEnumValue(decision.tone, TONE_SET, 'tone_must_be_warm_bounded', 'tone', errors);

  if (FAMILY_SET.has(decision.family) && REASON_SET.has(decision.reason)) {
    const allowedReasons = REASONS_BY_FAMILY[decision.family] || [];
    if (!allowedReasons.includes(decision.reason)) {
      addError(errors, 'reason_not_allowed_for_family', 'reason');
    }
  }

  validateFalseField(decision, 'currentDefaultAllowed', 'current_default_not_allowed', errors);
  validateFalseField(decision, 'routePromotionAllowed', 'route_promotion_not_allowed', errors);
  validateFalseField(decision, 'rendererBypassAllowed', 'renderer_bypass_not_allowed', errors);
  validateFalseField(decision, 'rp13BypassAllowed', 'rp13_bypass_not_allowed', errors);
  validateFalseField(decision, 'usfgBypassAllowed', 'usfg_bypass_not_allowed', errors);
  validateBooleanField(decision, 'requiresClarification', errors);
  validateBooleanField(decision, 'negationRespected', errors);
  validateBooleanField(decision, 'lastResort', errors);

  if (decision.writePolicy !== 'no_write') addError(errors, 'write_policy_must_be_no_write', 'writePolicy');
  if (decision.reportPolicy !== 'no_report') addError(errors, 'report_policy_must_be_no_report', 'reportPolicy');
  if (decision.pendingPolicy !== 'no_pending_mutation') addError(errors, 'pending_policy_must_be_no_pending_mutation', 'pendingPolicy');
  if (decision.tone !== 'warm_bounded') addError(errors, 'tone_must_be_warm_bounded', 'tone');

  if (decision.family === 'EXPLICIT_NEGATION_NON_REPORT' && decision.negationRespected !== true) {
    addError(errors, 'explicit_negation_requires_negation_respected', 'negationRespected');
  }
  if (decision.family === 'HARD_FALLBACK_LAST_RESORT' && decision.lastResort !== true) {
    addError(errors, 'hard_fallback_requires_last_resort', 'lastResort');
  }
  if (decision.family !== 'HARD_FALLBACK_LAST_RESORT' && decision.lastResort === true) {
    addError(errors, 'last_resort_only_for_hard_fallback', 'lastResort');
  }

  validateReplyPolicyHints(decision.replyPolicyHints, errors);
  validateTrace(decision.trace, decision, errors);

  return resultFrom(errors);
}

module.exports = {
  validateSemanticGracefulFallbackDecision,
  validateSemanticGracefulFallbackInput
};
