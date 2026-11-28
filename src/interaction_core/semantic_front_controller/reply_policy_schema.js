'use strict';

const REPLY_POLICY_SCHEMA_VERSION = 's6.reply_policy.v1';

const ENUMS = Object.freeze({
  policy_status: Object.freeze([
    'valid',
    'invalid',
    'fallback_required'
  ]),
  tone_profile: Object.freeze([
    'brief_supportive_tr',
    'brief_boundary_tr',
    'brief_neutral_tr'
  ]),
  length_bucket: Object.freeze([
    'empty',
    'short',
    'medium',
    'long',
    'overlong'
  ]),
  language: Object.freeze([
    'tr',
    'non_tr',
    'unknown'
  ])
});

const DECISION_REF_KEYS = Object.freeze([
  'decision_type',
  'recommended_executor',
  'reply_policy',
  'safety_class'
]);

const ALLOWED_KEYS = new Set([
  'schema_version',
  'policy_status',
  'sendable',
  'safe_text',
  'fallback_text',
  'violations',
  'tone_profile',
  'length_bucket',
  'language',
  'safety_flags',
  'role_boundary_flags',
  'no_write_guarantee',
  'decision_ref_safe'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isSafeToken(value, maxLength) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= (maxLength || 80)
    && /^[a-z0-9_:-]+$/.test(value);
}

function isCompactString(value, maxLength) {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.length <= (maxLength || 220);
}

function createReplyPolicyResult(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    schema_version: REPLY_POLICY_SCHEMA_VERSION,
    policy_status: src.policy_status || 'invalid',
    sendable: src.sendable === true,
    safe_text: Object.prototype.hasOwnProperty.call(src, 'safe_text') ? src.safe_text : null,
    fallback_text: Object.prototype.hasOwnProperty.call(src, 'fallback_text') ? src.fallback_text : null,
    violations: Array.isArray(src.violations) ? src.violations.slice(0, 12) : [],
    tone_profile: src.tone_profile || 'brief_neutral_tr',
    length_bucket: src.length_bucket || 'empty',
    language: src.language || 'unknown',
    safety_flags: Array.isArray(src.safety_flags) ? src.safety_flags.slice(0, 12) : [],
    role_boundary_flags: Array.isArray(src.role_boundary_flags) ? src.role_boundary_flags.slice(0, 12) : [],
    no_write_guarantee: src.no_write_guarantee !== false,
    decision_ref_safe: isPlainObject(src.decision_ref_safe) ? Object.assign({}, src.decision_ref_safe) : {}
  };
}

function validateDecisionRefSafe(value) {
  const errors = [];
  if (!isPlainObject(value)) {
    return { ok: false, errors: ['decision_ref_safe must be an object'] };
  }

  const unknownKeys = Object.keys(value).filter(key => !DECISION_REF_KEYS.includes(key));
  if (unknownKeys.length > 0) {
    errors.push('decision_ref_safe contains unknown keys');
  }

  for (const key of DECISION_REF_KEYS) {
    if (value[key] !== null && !isSafeToken(value[key], 80)) {
      errors.push('decision_ref_safe.' + key + ' must be a safe token or null');
    }
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

function validateReplyPolicyResultShape(result) {
  const errors = [];
  if (!isPlainObject(result)) {
    return { ok: false, errors: ['reply policy result must be an object'] };
  }

  const unknownKeys = Object.keys(result).filter(key => !ALLOWED_KEYS.has(key));
  if (unknownKeys.length > 0) {
    errors.push('unknown keys: ' + unknownKeys.join(', '));
  }
  if (result.schema_version !== REPLY_POLICY_SCHEMA_VERSION) {
    errors.push('schema_version must equal ' + REPLY_POLICY_SCHEMA_VERSION);
  }
  if (!ENUMS.policy_status.includes(result.policy_status)) {
    errors.push('policy_status must be allowed');
  }
  if (typeof result.sendable !== 'boolean') {
    errors.push('sendable must be boolean');
  }
  if (!(result.safe_text === null || isCompactString(result.safe_text, 220))) {
    errors.push('safe_text must be null or a compact string');
  }
  if (!(result.fallback_text === null || isCompactString(result.fallback_text, 220))) {
    errors.push('fallback_text must be null or a compact string');
  }
  if (!Array.isArray(result.violations)
      || !result.violations.every(entry => isSafeToken(entry, 60))) {
    errors.push('violations must be safe tokens');
  }
  if (!ENUMS.tone_profile.includes(result.tone_profile)) {
    errors.push('tone_profile must be allowed');
  }
  if (!ENUMS.length_bucket.includes(result.length_bucket)) {
    errors.push('length_bucket must be allowed');
  }
  if (!ENUMS.language.includes(result.language)) {
    errors.push('language must be allowed');
  }
  if (!Array.isArray(result.safety_flags)
      || !result.safety_flags.every(entry => isSafeToken(entry, 60))) {
    errors.push('safety_flags must be safe tokens');
  }
  if (!Array.isArray(result.role_boundary_flags)
      || !result.role_boundary_flags.every(entry => isSafeToken(entry, 60))) {
    errors.push('role_boundary_flags must be safe tokens');
  }
  if (typeof result.no_write_guarantee !== 'boolean') {
    errors.push('no_write_guarantee must be boolean');
  }

  const decisionRefCheck = validateDecisionRefSafe(result.decision_ref_safe);
  if (!decisionRefCheck.ok) {
    errors.push.apply(errors, decisionRefCheck.errors);
  }

  if (result.policy_status === 'valid' && !(result.sendable === true && result.safe_text)) {
    errors.push('valid policy result must be sendable with safe_text');
  }
  if (result.policy_status === 'fallback_required' && !(result.sendable === true && result.safe_text && result.fallback_text)) {
    errors.push('fallback_required result must carry safe_text and fallback_text');
  }
  if (result.policy_status === 'invalid' && result.sendable !== false) {
    errors.push('invalid policy result must not be sendable');
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

module.exports = {
  ENUMS,
  REPLY_POLICY_SCHEMA_VERSION,
  createReplyPolicyResult,
  validateReplyPolicyResultShape
};
