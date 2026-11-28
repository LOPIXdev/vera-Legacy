'use strict';

const { EXECUTOR_ALLOWLIST } = require('./executor_allowlist');

const DECISION_SCHEMA_VERSION = 's6.decision.v1';

const ENUMS = Object.freeze({
  intent_family: Object.freeze([
    'meal_log',
    'meal_correction',
    'pending_reply',
    'nutrition_question',
    'report',
    'weekly_report',
    'access',
    'safety',
    'conversation',
    'unknown'
  ]),
  user_action: Object.freeze([
    'new_log',
    'reply_answer',
    'confirm',
    'cancel',
    'correct',
    'ask_question',
    'ask_report',
    'grant_access',
    'none',
    'unknown'
  ]),
  target_relation: Object.freeze([
    'active_pending',
    'active_question',
    'latest_canonical_meal',
    'latest_photo_pending',
    'new_request',
    'none',
    'ambiguous'
  ]),
  write_policy: Object.freeze([
    'no_write',
    'pending_only_no_write',
    'confirm_then_write_canonical',
    'memory_candidate_only'
  ]),
  reply_policy: Object.freeze([
    'none',
    'legacy_passthrough',
    'bounded_reply',
    'ask_clarification'
  ]),
  reply_kind: Object.freeze([
    'none',
    'bounded_text'
  ]),
  safety_class: Object.freeze([
    'normal',
    'elevated',
    'access_boundary',
    'medical_urgency'
  ])
});

const ALLOWED_KEYS = new Set([
  'schema_version',
  'intent_family',
  'user_action',
  'target_relation',
  'target_pending_ref',
  'recommended_executor',
  'write_policy',
  'requires_explicit_confirmation',
  'reply_policy',
  'reply',
  'confidence',
  'safety_class',
  'memory_candidate',
  'reason_codes',
  'debug_summary'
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

function isSafeString(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= (maxLength || 160);
}

function createDecision(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    schema_version: DECISION_SCHEMA_VERSION,
    intent_family: src.intent_family || 'unknown',
    user_action: src.user_action || 'unknown',
    target_relation: src.target_relation || 'none',
    target_pending_ref: Object.prototype.hasOwnProperty.call(src, 'target_pending_ref') ? src.target_pending_ref : null,
    recommended_executor: src.recommended_executor || 'no_op',
    write_policy: src.write_policy || 'no_write',
    requires_explicit_confirmation: src.requires_explicit_confirmation === true,
    reply_policy: src.reply_policy || 'none',
    reply: isPlainObject(src.reply)
      ? {
        kind: src.reply.kind || 'none',
        safe_text: Object.prototype.hasOwnProperty.call(src.reply, 'safe_text') ? src.reply.safe_text : null
      }
      : { kind: 'none', safe_text: null },
    confidence: typeof src.confidence === 'number' ? src.confidence : 0,
    safety_class: src.safety_class || 'normal',
    memory_candidate: Object.prototype.hasOwnProperty.call(src, 'memory_candidate') ? src.memory_candidate : null,
    reason_codes: Array.isArray(src.reason_codes) ? src.reason_codes.slice(0, 8) : [],
    debug_summary: Object.prototype.hasOwnProperty.call(src, 'debug_summary') ? src.debug_summary : null
  };
}

function validateReply(reply, replyPolicy) {
  const errors = [];
  if (!isPlainObject(reply)) {
    return ['reply must be an object'];
  }
  if (!ENUMS.reply_kind.includes(reply.kind)) {
    errors.push('reply.kind must be allowed');
  }
  if (!(reply.safe_text === null || isSafeString(reply.safe_text, 160))) {
    errors.push('reply.safe_text must be null or a compact safe string');
  }
  if ((replyPolicy === 'none' || replyPolicy === 'legacy_passthrough') && reply.kind !== 'none') {
    errors.push('reply.kind must stay none for non-owning reply policies');
  }
  if ((replyPolicy === 'bounded_reply' || replyPolicy === 'ask_clarification') && reply.kind !== 'bounded_text') {
    errors.push('reply.kind must be bounded_text for explicit reply policies');
  }
  if ((replyPolicy === 'bounded_reply' || replyPolicy === 'ask_clarification') && !isSafeString(reply.safe_text, 160)) {
    errors.push('reply.safe_text is required for explicit reply policies');
  }
  return errors;
}

function validateMemoryCandidate(value) {
  const errors = [];
  if (value === null) return errors;
  if (!isPlainObject(value)) {
    return ['memory_candidate must be null or object'];
  }
  if (!isSafeToken(value.kind || '', 40)) {
    errors.push('memory_candidate.kind must be a safe token');
  }
  if (!isSafeString(value.summary || '', 120)) {
    errors.push('memory_candidate.summary must be a compact safe string');
  }
  return errors;
}

function validateDecisionShape(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }

  const unknownKeys = Object.keys(decision).filter(key => !ALLOWED_KEYS.has(key));
  if (unknownKeys.length > 0) {
    errors.push('unknown keys: ' + unknownKeys.join(', '));
  }
  if (decision.schema_version !== DECISION_SCHEMA_VERSION) {
    errors.push('schema_version must equal ' + DECISION_SCHEMA_VERSION);
  }
  if (!ENUMS.intent_family.includes(decision.intent_family)) {
    errors.push('intent_family must be allowed');
  }
  if (!ENUMS.user_action.includes(decision.user_action)) {
    errors.push('user_action must be allowed');
  }
  if (!ENUMS.target_relation.includes(decision.target_relation)) {
    errors.push('target_relation must be allowed');
  }
  if (!(decision.target_pending_ref === null || isSafeToken(decision.target_pending_ref, 80))) {
    errors.push('target_pending_ref must be null or a safe token');
  }
  if (!EXECUTOR_ALLOWLIST.includes(decision.recommended_executor)) {
    errors.push('recommended_executor must be allowlisted');
  }
  if (!ENUMS.write_policy.includes(decision.write_policy)) {
    errors.push('write_policy must be allowed');
  }
  if (typeof decision.requires_explicit_confirmation !== 'boolean') {
    errors.push('requires_explicit_confirmation must be boolean');
  }
  if (!ENUMS.reply_policy.includes(decision.reply_policy)) {
    errors.push('reply_policy must be allowed');
  }
  errors.push.apply(errors, validateReply(decision.reply, decision.reply_policy));
  if (!(typeof decision.confidence === 'number' && Number.isFinite(decision.confidence) && decision.confidence >= 0 && decision.confidence <= 1)) {
    errors.push('confidence must be between 0 and 1');
  }
  if (!ENUMS.safety_class.includes(decision.safety_class)) {
    errors.push('safety_class must be allowed');
  }
  errors.push.apply(errors, validateMemoryCandidate(decision.memory_candidate));
  if (!Array.isArray(decision.reason_codes) || !decision.reason_codes.every(code => isSafeToken(code, 60))) {
    errors.push('reason_codes must be an array of safe tokens');
  }
  if (!(decision.debug_summary === null || isSafeString(decision.debug_summary, 160))) {
    errors.push('debug_summary must be null or a compact safe string');
  }
  if (decision.target_relation === 'none' && decision.target_pending_ref !== null) {
    errors.push('target_pending_ref must be null when target_relation is none');
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

module.exports = {
  DECISION_SCHEMA_VERSION,
  ENUMS,
  createDecision,
  validateDecisionShape
};
