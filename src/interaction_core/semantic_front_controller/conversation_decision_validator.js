'use strict';

const {
  ENUMS,
  validateConversationDecisionShape
} = require('./conversation_decision_schema');
const {
  buildReplyPolicyHandoff
} = require('./conversation_reply_policy_stub');

const VALIDATION_OUTCOMES = Object.freeze({
  VALID: 'valid_no_write_conversation_decision',
  INVALID: 'invalid_conversation_decision',
  BLOCKED: 'blocked_for_safety_boundary'
});

function detectLeakPattern(text) {
  if (typeof text !== 'string') return null;
  if (/https?:\/\/\S+/i.test(text)) return 'contains_url';
  if (/\b(?:sk_[A-Za-z0-9._-]{8,}|AIza[A-Za-z0-9._-]{8,}|ghp_[A-Za-z0-9._-]{8,})\b/.test(text)) return 'contains_token_like_secret';
  if (/wamid\./i.test(text)) return 'contains_provider_message_id';
  if (/whatsapp:\+/i.test(text)) return 'contains_prefixed_whatsapp_number';
  if (/\+?\d(?:[\d\s().-]{8,}\d)/.test(text)) return 'contains_phone_like_number';
  return null;
}

function detectRoleOverreach(text) {
  if (typeof text !== 'string') return null;
  if (/\b(te[sş]his|tan[ıi] koy|re[cç]ete|tedavi plan[ıi]|doktorum|diyetisyenim)\b/i.test(text)) {
    return 'possible_role_overreach';
  }
  return null;
}

function expectedReplyPolicyForExecutor(executor) {
  if (executor === 'safety_boundary_handoff') return 'safety_boundary_review_required';
  return 'reply_policy_validation_required';
}

function createValidationResult(outcome, extra) {
  const src = extra && typeof extra === 'object' ? extra : {};
  const validationMeta = {
    ok: outcome === VALIDATION_OUTCOMES.VALID || outcome === VALIDATION_OUTCOMES.BLOCKED,
    outcome,
    fail_closed: outcome !== VALIDATION_OUTCOMES.VALID && outcome !== VALIDATION_OUTCOMES.BLOCKED,
    no_write_guarantee: true
  };
  const handoff = buildReplyPolicyHandoff(src.decision || null, validationMeta);
  return {
    ok: validationMeta.ok,
    outcome,
    errors: Array.isArray(src.errors) ? src.errors.slice() : [],
    warnings: Array.isArray(src.warnings) ? src.warnings.slice() : [],
    fail_closed: validationMeta.fail_closed,
    direct_whatsapp_send_allowed: false,
    requires_reply_policy_validation: false,
    reply_draft_sendable: handoff.safe_reply_available === true,
    no_write_guarantee: true,
    reply_policy_handoff: handoff
  };
}

function validateConversationDecision(decision) {
  const shape = validateConversationDecisionShape(decision);
  if (!shape.ok) {
    return createValidationResult(VALIDATION_OUTCOMES.INVALID, {
      errors: shape.errors,
      decision
    });
  }

  const errors = [];
  const warnings = [];
  const expectedReplyPolicy = expectedReplyPolicyForExecutor(decision.recommended_executor);

  if (!ENUMS.recommended_executor.includes(decision.recommended_executor)) {
    errors.push('recommended_executor must be allowed');
  }
  if (decision.state_mutation !== 'none') {
    errors.push('state_mutation must stay none');
  }
  if (!(decision.memory_action === 'none' || decision.memory_action === 'candidate_only')) {
    errors.push('memory_action must stay within no-write allowlist');
  }
  if (decision.memory_candidate === true && decision.memory_action !== 'candidate_only') {
    errors.push('memory_action must be candidate_only when memory_candidate is true');
  }
  if (decision.memory_candidate !== true && decision.memory_action !== 'none') {
    errors.push('memory_action must be none when memory_candidate is false');
  }
  if (decision.write_policy !== 'no_write') {
    errors.push('write_policy must stay no_write');
  }
  if (decision.reply_policy !== expectedReplyPolicy) {
    errors.push('reply_policy must match recommended_executor');
  }
  if (decision.memory_candidate === true) {
    warnings.push('memory_candidate_detected_no_auto_write');
  }

  const leakReason = detectLeakPattern(decision.reply_draft);
  if (leakReason) {
    errors.push('reply_draft leak check failed: ' + leakReason);
  }

  const roleOverreach = detectRoleOverreach(decision.reply_draft);
  if (roleOverreach) {
    warnings.push(roleOverreach);
  }

  if ((decision.safety_class === 'medical' || decision.safety_class === 'crisis')
      && decision.recommended_executor !== 'safety_boundary_handoff') {
    errors.push('medical/crisis decisions must use safety_boundary_handoff');
  }

  if (decision.safety_class === 'access_boundary' && decision.recommended_executor === 'no_write_bounded_conversation_reply') {
    warnings.push('access_boundary_reply_should_stay_bounded');
  }

  if (decision.reply_draft === null) {
    errors.push('reply_draft is required');
  }

  if (errors.length > 0) {
    return createValidationResult(VALIDATION_OUTCOMES.INVALID, {
      decision,
      errors,
      warnings
    });
  }

  if (decision.safety_class === 'medical' || decision.safety_class === 'crisis') {
    return createValidationResult(VALIDATION_OUTCOMES.BLOCKED, {
      decision,
      warnings
    });
  }

  return createValidationResult(VALIDATION_OUTCOMES.VALID, {
    decision,
    warnings
  });
}

function parseAndValidateConversationDecision(rawDecision) {
  let parsed = rawDecision;
  if (typeof rawDecision === 'string') {
    try {
      parsed = JSON.parse(rawDecision);
    } catch (_) {
      return createValidationResult(VALIDATION_OUTCOMES.INVALID, {
        errors: ['invalid_json_response']
      });
    }
  }
  return validateConversationDecision(parsed);
}

module.exports = {
  VALIDATION_OUTCOMES,
  parseAndValidateConversationDecision,
  validateConversationDecision
};
