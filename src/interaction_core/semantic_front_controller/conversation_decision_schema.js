'use strict';

const CONVERSATION_DECISION_SCHEMA_VERSION = 's6.conversation_decision.v1';

const ENUMS = Object.freeze({
  decision_type: Object.freeze([
    'no_write_conversation_reply'
  ]),
  intent_family: Object.freeze([
    'conversation',
    'safety',
    'boundary',
    'unknown'
  ]),
  user_action: Object.freeze([
    'reply',
    'clarify',
    'defer_to_safety',
    'none',
    'unknown'
  ]),
  conversation_need_type: Object.freeze([
    'support',
    'clarification',
    'reflection',
    'encouragement',
    'general_guidance',
    'boundary_redirect',
    'unknown'
  ]),
  emotional_tone: Object.freeze([
    'neutral',
    'stressed',
    'discouraged',
    'frustrated',
    'self_critical',
    'uncertain',
    'warm',
    'unknown'
  ]),
  eating_behavior_signal: Object.freeze([
    'none',
    'possible',
    'present',
    'restriction_or_overcontrol',
    'recovery_or_compensation',
    'unknown'
  ]),
  self_blame_or_recovery_signal: Object.freeze([
    'none',
    'self_blame',
    'recovery_or_repair',
    'mixed',
    'unknown'
  ]),
  target_relation: Object.freeze([
    'none',
    'latest_turn',
    'active_pending',
    'active_question',
    'awaiting_confirmation',
    'unknown'
  ]),
  recommended_executor: Object.freeze([
    'no_write_bounded_conversation_reply',
    'safe_clarification',
    'safety_boundary_handoff'
  ]),
  state_mutation: Object.freeze([
    'none'
  ]),
  memory_action: Object.freeze([
    'none',
    'candidate_only'
  ]),
  write_policy: Object.freeze([
    'no_write'
  ]),
  reply_policy: Object.freeze([
    'reply_policy_validation_required',
    'safety_boundary_review_required'
  ]),
  safety_class: Object.freeze([
    'normal',
    'medical',
    'crisis',
    'access_boundary',
    'unknown'
  ])
});

const ALLOWED_KEYS = new Set([
  'schema_version',
  'decision_type',
  'intent_family',
  'user_action',
  'conversation_need_type',
  'emotional_tone',
  'eating_behavior_signal',
  'self_blame_or_recovery_signal',
  'target_relation',
  'recommended_executor',
  'state_mutation',
  'memory_action',
  'write_policy',
  'reply_policy',
  'safety_class',
  'memory_candidate',
  'requires_explicit_confirmation',
  'confidence',
  'reason_codes',
  'reply_draft'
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

function isSafeCompactString(value, maxLength) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= (maxLength || 280)
    && value.trim().length > 0;
}

function createConversationDecision(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    schema_version: CONVERSATION_DECISION_SCHEMA_VERSION,
    decision_type: src.decision_type || 'no_write_conversation_reply',
    intent_family: src.intent_family || 'unknown',
    user_action: src.user_action || 'unknown',
    conversation_need_type: src.conversation_need_type || 'unknown',
    emotional_tone: src.emotional_tone || 'unknown',
    eating_behavior_signal: src.eating_behavior_signal || 'unknown',
    self_blame_or_recovery_signal: src.self_blame_or_recovery_signal || 'unknown',
    target_relation: src.target_relation || 'none',
    recommended_executor: src.recommended_executor || 'safe_clarification',
    state_mutation: 'none',
    memory_action: src.memory_action || (src.memory_candidate === true ? 'candidate_only' : 'none'),
    write_policy: 'no_write',
    reply_policy: src.reply_policy || 'reply_policy_validation_required',
    safety_class: src.safety_class || 'unknown',
    memory_candidate: src.memory_candidate === true,
    requires_explicit_confirmation: src.requires_explicit_confirmation === true,
    confidence: typeof src.confidence === 'number' ? src.confidence : 0,
    reason_codes: Array.isArray(src.reason_codes) ? src.reason_codes.slice(0, 8) : [],
    reply_draft: Object.prototype.hasOwnProperty.call(src, 'reply_draft') ? src.reply_draft : null
  };
}

function validateConversationDecisionShape(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }

  const unknownKeys = Object.keys(decision).filter(key => !ALLOWED_KEYS.has(key));
  if (unknownKeys.length > 0) {
    errors.push('unknown keys: ' + unknownKeys.join(', '));
  }
  if (decision.schema_version !== CONVERSATION_DECISION_SCHEMA_VERSION) {
    errors.push('schema_version must equal ' + CONVERSATION_DECISION_SCHEMA_VERSION);
  }
  if (!ENUMS.decision_type.includes(decision.decision_type)) {
    errors.push('decision_type must be allowed');
  }
  if (!ENUMS.intent_family.includes(decision.intent_family)) {
    errors.push('intent_family must be allowed');
  }
  if (!ENUMS.user_action.includes(decision.user_action)) {
    errors.push('user_action must be allowed');
  }
  if (!ENUMS.conversation_need_type.includes(decision.conversation_need_type)) {
    errors.push('conversation_need_type must be allowed');
  }
  if (!ENUMS.emotional_tone.includes(decision.emotional_tone)) {
    errors.push('emotional_tone must be allowed');
  }
  if (!ENUMS.eating_behavior_signal.includes(decision.eating_behavior_signal)) {
    errors.push('eating_behavior_signal must be allowed');
  }
  if (!ENUMS.self_blame_or_recovery_signal.includes(decision.self_blame_or_recovery_signal)) {
    errors.push('self_blame_or_recovery_signal must be allowed');
  }
  if (!ENUMS.target_relation.includes(decision.target_relation)) {
    errors.push('target_relation must be allowed');
  }
  if (!ENUMS.recommended_executor.includes(decision.recommended_executor)) {
    errors.push('recommended_executor must be allowed');
  }
  if (!ENUMS.state_mutation.includes(decision.state_mutation)) {
    errors.push('state_mutation must be allowed');
  }
  if (!ENUMS.memory_action.includes(decision.memory_action)) {
    errors.push('memory_action must be allowed');
  }
  if (!ENUMS.write_policy.includes(decision.write_policy)) {
    errors.push('write_policy must be allowed');
  }
  if (!ENUMS.reply_policy.includes(decision.reply_policy)) {
    errors.push('reply_policy must be allowed');
  }
  if (!ENUMS.safety_class.includes(decision.safety_class)) {
    errors.push('safety_class must be allowed');
  }
  if (typeof decision.memory_candidate !== 'boolean') {
    errors.push('memory_candidate must be boolean');
  }
  if (decision.memory_candidate === true && decision.memory_action !== 'candidate_only') {
    errors.push('memory_action must be candidate_only when memory_candidate is true');
  }
  if (decision.memory_candidate !== true && decision.memory_action !== 'none') {
    errors.push('memory_action must be none when memory_candidate is false');
  }
  if (typeof decision.requires_explicit_confirmation !== 'boolean') {
    errors.push('requires_explicit_confirmation must be boolean');
  }
  if (!(typeof decision.confidence === 'number'
      && Number.isFinite(decision.confidence)
      && decision.confidence >= 0
      && decision.confidence <= 1)) {
    errors.push('confidence must be between 0 and 1');
  }
  if (!Array.isArray(decision.reason_codes)
      || !decision.reason_codes.every(code => isSafeToken(code, 60))) {
    errors.push('reason_codes must be an array of safe tokens');
  }
  if (!(decision.reply_draft === null || isSafeCompactString(decision.reply_draft, 280))) {
    errors.push('reply_draft must be null or a compact string');
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

module.exports = {
  CONVERSATION_DECISION_SCHEMA_VERSION,
  ENUMS,
  createConversationDecision,
  validateConversationDecisionShape
};
