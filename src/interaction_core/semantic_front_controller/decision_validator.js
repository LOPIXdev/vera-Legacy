'use strict';

const {
  validateDecisionShape
} = require('./decision_schema');
const {
  isAllowedExecutor,
  isCanonicalWriteExecutor
} = require('./executor_allowlist');

const OUTCOME_VALID = 'valid_shadow_noop';
const OUTCOME_VALID_TAKEOVER = 'valid_no_write_takeover';
const OUTCOME_INVALID = 'invalid';
const OUTCOME_BLOCKED = 'blocked_shadow_write';
const LOW_CONFIDENCE_THRESHOLD = 0.6;

function createValidationResult(outcome, extra) {
  const src = extra && typeof extra === 'object' ? extra : {};
  return {
    ok: outcome === OUTCOME_VALID || outcome === OUTCOME_VALID_TAKEOVER,
    outcome,
    errors: Array.isArray(src.errors) ? src.errors.slice() : [],
    warnings: Array.isArray(src.warnings) ? src.warnings.slice() : [],
    fallback_reason: src.fallback_reason || null,
    action_blocked: src.action_blocked === true,
    shadow_only: src.shadow_only !== false
  };
}

function validateReplyPolicyPlaceholder(decision, warnings) {
  if (decision.reply_policy === 'legacy_passthrough') {
    warnings.push('reply_policy_legacy_passthrough_placeholder');
  }
}

function validateDecision(decision, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const mode = opts.mode === 'shadow'
    ? 'shadow'
    : (opts.mode === 'no_write_takeover' ? 'no_write_takeover' : 'off');
  const shape = validateDecisionShape(decision);
  if (!shape.ok) {
    return createValidationResult(OUTCOME_INVALID, {
      errors: shape.errors
    });
  }

  const errors = [];
  const warnings = [];
  if (!isAllowedExecutor(decision.recommended_executor)) {
    errors.push('unknown executor');
  }

  if (decision.safety_class === 'medical_urgency'
      && decision.recommended_executor !== 'safety_response') {
    errors.push('medical_urgency decisions must use safety_response');
  }
  if (decision.safety_class === 'access_boundary'
      && !['access_response', 'no_op'].includes(decision.recommended_executor)) {
    errors.push('access_boundary decisions must use access_response or no_op');
  }
  if (decision.memory_candidate !== null
      && decision.recommended_executor !== 'mark_memory_candidate_only'
      && decision.write_policy !== 'memory_candidate_only') {
    errors.push('memory_candidate cannot imply auto-write');
  }

  validateReplyPolicyPlaceholder(decision, warnings);

  if (decision.confidence < LOW_CONFIDENCE_THRESHOLD) {
    warnings.push('low_confidence_no_write_fallback');
    if (decision.write_policy !== 'no_write' && decision.write_policy !== 'memory_candidate_only') {
      errors.push('low confidence decisions must fall back to no_write');
    }
  }

  if (mode === 'shadow') {
    if (decision.write_policy === 'confirm_then_write_canonical' || isCanonicalWriteExecutor(decision.recommended_executor)) {
      return createValidationResult(OUTCOME_BLOCKED, {
        errors: errors.concat('shadow mode blocks canonical write decisions'),
        warnings,
        fallback_reason: decision.confidence < LOW_CONFIDENCE_THRESHOLD
          ? 'low_confidence_no_write_fallback'
          : 'shadow_blocks_canonical_write',
        action_blocked: true
      });
    }
  }

  if (errors.length > 0) {
    return createValidationResult(OUTCOME_INVALID, {
      errors,
      warnings,
      fallback_reason: decision.confidence < LOW_CONFIDENCE_THRESHOLD
        ? 'low_confidence_no_write_fallback'
        : null
    });
  }

  return createValidationResult(mode === 'no_write_takeover' ? OUTCOME_VALID_TAKEOVER : OUTCOME_VALID, {
    warnings,
    shadow_only: mode !== 'no_write_takeover',
    fallback_reason: decision.confidence < LOW_CONFIDENCE_THRESHOLD
      ? 'low_confidence_no_write_fallback'
      : null
  });
}

module.exports = {
  LOW_CONFIDENCE_THRESHOLD,
  OUTCOME_BLOCKED,
  OUTCOME_INVALID,
  OUTCOME_VALID,
  OUTCOME_VALID_TAKEOVER,
  validateDecision
};
