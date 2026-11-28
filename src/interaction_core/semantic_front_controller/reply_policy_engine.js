'use strict';

const {
  createReplyPolicyResult,
  validateReplyPolicyResultShape
} = require('./reply_policy_schema');
const { buildReplyPolicyFallback } = require('./reply_policy_fallbacks');
const { inspectReplyPolicy } = require('./reply_policy_validator');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeToken(value) {
  return typeof value === 'string' && /^[a-z0-9_:-]+$/.test(value) ? value : null;
}

function buildDecisionRefSafe(decision) {
  const src = isPlainObject(decision) ? decision : {};
  return {
    decision_type: safeToken(src.decision_type),
    recommended_executor: safeToken(src.recommended_executor),
    reply_policy: safeToken(src.reply_policy),
    safety_class: safeToken(src.safety_class)
  };
}

function buildFailClosedResult(decision, inspection, fallbackText) {
  return createReplyPolicyResult({
    policy_status: 'invalid',
    sendable: false,
    safe_text: null,
    fallback_text: fallbackText || null,
    violations: inspection.violations,
    tone_profile: inspection.tone_profile || 'brief_neutral_tr',
    length_bucket: inspection.length_bucket || 'empty',
    language: inspection.language || 'unknown',
    safety_flags: inspection.safety_flags,
    role_boundary_flags: inspection.role_boundary_flags,
    no_write_guarantee: true,
    decision_ref_safe: buildDecisionRefSafe(decision)
  });
}

function evaluateReplyPolicy(options) {
  const src = isPlainObject(options) ? options : {};
  const decision = isPlainObject(src.decision) ? src.decision : {};
  const inspection = inspectReplyPolicy({
    decision,
    validation: src.validation
  });

  let result;
  if (inspection.hard_blocked) {
    const fallback = buildReplyPolicyFallback(inspection);
    result = buildFailClosedResult(decision, inspection, fallback.fallback_text);
  } else if (inspection.requires_fallback) {
    const fallback = buildReplyPolicyFallback(inspection);
    result = createReplyPolicyResult({
      policy_status: 'fallback_required',
      sendable: true,
      safe_text: fallback.fallback_text,
      fallback_text: fallback.fallback_text,
      violations: inspection.violations,
      tone_profile: fallback.tone_profile,
      length_bucket: inspection.length_bucket,
      language: inspection.language,
      safety_flags: inspection.safety_flags,
      role_boundary_flags: inspection.role_boundary_flags,
      no_write_guarantee: true,
      decision_ref_safe: buildDecisionRefSafe(decision)
    });
  } else {
    result = createReplyPolicyResult({
      policy_status: 'valid',
      sendable: true,
      safe_text: inspection.normalized_reply,
      fallback_text: null,
      violations: [],
      tone_profile: inspection.tone_profile,
      length_bucket: inspection.length_bucket,
      language: inspection.language,
      safety_flags: inspection.safety_flags,
      role_boundary_flags: inspection.role_boundary_flags,
      no_write_guarantee: true,
      decision_ref_safe: buildDecisionRefSafe(decision)
    });
  }

  const shape = validateReplyPolicyResultShape(result);
  if (shape.ok) return result;

  return buildFailClosedResult(decision, {
    violations: ['reply_policy_shape_invalid'],
    tone_profile: 'brief_neutral_tr',
    length_bucket: 'empty',
    language: 'unknown',
    safety_flags: [],
    role_boundary_flags: []
  });
}

module.exports = {
  evaluateReplyPolicy
};
