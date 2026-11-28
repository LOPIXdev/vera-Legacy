'use strict';

const { evaluateReplyPolicy } = require('./reply_policy_engine');

const REPLY_DRAFT_STATUS = Object.freeze({
  SENDABLE_AFTER_POLICY_VALIDATION: 'sendable_after_policy_validation',
  BLOCKED_BY_REPLY_POLICY: 'blocked_by_reply_policy',
  FALLBACK_REQUIRED: 'fallback_required'
});

function resolveReplyDraftStatus(replyPolicyResult) {
  if (!replyPolicyResult || replyPolicyResult.sendable !== true) {
    return REPLY_DRAFT_STATUS.BLOCKED_BY_REPLY_POLICY;
  }
  if (replyPolicyResult.policy_status === 'fallback_required') {
    return REPLY_DRAFT_STATUS.FALLBACK_REQUIRED;
  }
  return REPLY_DRAFT_STATUS.SENDABLE_AFTER_POLICY_VALIDATION;
}

function resolveSendBlockReason(replyPolicyResult) {
  if (!replyPolicyResult) return 'reply_policy_unavailable';
  if (replyPolicyResult.policy_status === 'invalid') return 'reply_policy_invalid';
  if (replyPolicyResult.policy_status === 'fallback_required') return 'controlled_activation_required_fallback';
  return 'controlled_activation_required';
}

function buildReplyPolicyHandoff(decision, validation) {
  const safeDecision = decision && typeof decision === 'object' ? decision : {};
  const safeValidation = validation && typeof validation === 'object' ? validation : {};
  const replyPolicyResult = evaluateReplyPolicy({
    decision: safeDecision,
    validation: safeValidation
  });

  return {
    reply_draft_status: resolveReplyDraftStatus(replyPolicyResult),
    requires_reply_policy_validation: false,
    direct_whatsapp_send_allowed: false,
    send_block_reason: resolveSendBlockReason(replyPolicyResult),
    selected_reply_policy: safeDecision.reply_policy || null,
    selected_safety_class: safeDecision.safety_class || null,
    recommended_executor: safeDecision.recommended_executor || null,
    has_reply_draft: typeof safeDecision.reply_draft === 'string' && safeDecision.reply_draft.length > 0,
    policy_ready: true,
    validation_ok: safeValidation.ok === true,
    reply_policy_result: replyPolicyResult,
    safe_reply_available: replyPolicyResult.sendable === true,
    next_stage: 'controlled_activation_required'
  };
}

module.exports = {
  REPLY_DRAFT_STATUS,
  buildReplyPolicyHandoff
};
