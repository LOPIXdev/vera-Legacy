'use strict';

const responses = require('../../core/response_builder');
const { buildContextPacket } = require('./context_packet_builder');
const {
  evaluateConversationDecisionEngine,
  evaluateConversationDecisionEngineAsync
} = require('./conversation_decision_engine');
const { createDecision } = require('./decision_schema');
const { validateDecision } = require('./decision_validator');
const { buildScorecard } = require('./scorecard');
const { buildSafeDiagnostics } = require('./safe_diagnostics');

const FRONT_CONTROLLER_SCHEMA_VERSION = 's6.front_controller.shadow.v1';
const ADAPTIVE_CONVERSATION_SCHEMA_VERSION = 's6.adaptive_conversation_runtime_gate.v1';
const MODE_OFF = 'off';
const MODE_SHADOW = 'shadow';
const MODE_NO_WRITE_TAKEOVER = 'no_write_takeover';
const TAKEOVER_REASON = 's6_no_write_social_repair_takeover';
const ADAPTIVE_CONVERSATION_RESPONSE_SOURCE = 's6_adaptive_conversation';
const PLANNED_RUNTIME_MODES = Object.freeze([
  'no_write_takeover',
  'pending_arbitration',
  'meal_takeover'
]);
const ADAPTIVE_CONVERSATION_ROUTE_OWNER_CONVERSATION = 'no_write_conversation_candidate';
const ADAPTIVE_CONVERSATION_ROUTE_OWNER_BOUNDARY = 'bounded_safety_handoff_candidate';
const ADAPTIVE_CONVERSATION_ROUTE_OWNER_PROTECTED = 'protected_legacy_owner';
const ADAPTIVE_CONVERSATION_ALLOWED_SAFETY_STATES = new Set([
  'clear',
  'normal',
  'bounded_handoff'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeIntent(intent) {
  return typeof intent === 'string' && intent.trim() ? intent.trim().toLowerCase() : 'unknown';
}

function resolveFrontControllerMode(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = src.frontControllerMode || process.env.S6_FRONT_CONTROLLER_MODE || MODE_OFF;
  if (requested === MODE_SHADOW) return MODE_SHADOW;
  if (requested === MODE_NO_WRITE_TAKEOVER) return MODE_NO_WRITE_TAKEOVER;
  return MODE_OFF;
}

function resolveAllowNoWriteTakeover(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = Object.prototype.hasOwnProperty.call(src, 'allowNoWriteTakeover')
    && src.allowNoWriteTakeover !== undefined
    ? src.allowNoWriteTakeover
    : process.env.S6_ALLOW_NO_WRITE_TAKEOVER;
  return requested === true || requested === 'true';
}

function resolveAdaptiveConversationMode(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = src.adaptiveConversationMode
    || process.env.S6_ADAPTIVE_CONVERSATION_MODE
    || MODE_OFF;
  if (requested === MODE_SHADOW) return MODE_SHADOW;
  if (requested === MODE_NO_WRITE_TAKEOVER) return MODE_NO_WRITE_TAKEOVER;
  return MODE_OFF;
}

function hasInvalidAdaptiveConversationModeValue(options) {
  const src = isPlainObject(options) ? options : {};
  const raw = src.adaptiveConversationMode || process.env.S6_ADAPTIVE_CONVERSATION_MODE || '';
  return !!raw && raw !== MODE_OFF && raw !== MODE_SHADOW && raw !== MODE_NO_WRITE_TAKEOVER;
}

function resolveAllowAdaptiveConversationTakeover(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = Object.prototype.hasOwnProperty.call(src, 'allowAdaptiveConversationTakeover')
    && src.allowAdaptiveConversationTakeover !== undefined
    ? src.allowAdaptiveConversationTakeover
    : process.env.S6_ALLOW_ADAPTIVE_CONVERSATION_TAKEOVER;
  return requested === true || requested === 'true';
}

function resolveAllowAdaptiveConversationReplyOwnership(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = Object.prototype.hasOwnProperty.call(src, 'allowAdaptiveConversationReplyOwnership')
    && src.allowAdaptiveConversationReplyOwnership !== undefined
    ? src.allowAdaptiveConversationReplyOwnership
    : process.env.S6_ALLOW_ADAPTIVE_CONVERSATION_REPLY_OWNERSHIP;
  return requested === true || requested === 'true';
}

function isNoWriteSocialRepairDecisionInScope(route, decision) {
  const routeIntent = safeIntent(route && route.intent);
  if (routeIntent !== 'conversation_social_repair') return false;
  return !!(decision
    && decision.intent_family === 'conversation'
    && decision.user_action === 'none'
    && decision.write_policy === 'no_write'
    && decision.recommended_executor === 'bounded_reply');
}

function buildNoWriteTakeoverState(mode, options, contextPacket, decision, validation) {
  const allowNoWriteTakeover = resolveAllowNoWriteTakeover(options);
  const activePending = !!(contextPacket
    && contextPacket.active_pending
    && contextPacket.active_pending.has_active_pending);
  const awaitingConfirmation = !!(contextPacket
    && contextPacket.awaiting_confirmation
    && contextPacket.awaiting_confirmation.active);
  const activeQuestion = !!(contextPacket
    && contextPacket.active_question
    && contextPacket.active_question.has_active_question);
  const routeInScope = isNoWriteSocialRepairDecisionInScope(options && options.route, decision);
  const validationOk = !!(validation && validation.ok === true);
  const targetRelation = decision && decision.target_relation;
  const allowedTargetRelation = targetRelation === 'none';
  const boundedNoWriteExecutor = !!(decision
    && decision.write_policy === 'no_write'
    && decision.recommended_executor === 'bounded_reply');
  const safetyNormal = !!(decision && decision.safety_class === 'normal');

  const state = {
    active: mode === MODE_NO_WRITE_TAKEOVER,
    allow_flag: allowNoWriteTakeover,
    scope: routeInScope ? 'no_active_social_repair' : 'out_of_scope',
    eligible: false,
    blocked_reason: null,
    applied: false,
    outcome: null,
    no_state_mutation: true,
    reply_source: 'deterministic_response_builder',
    apply_plan: null
  };

  if (mode !== MODE_NO_WRITE_TAKEOVER) {
    state.blocked_reason = 'mode_not_no_write_takeover';
    return state;
  }
  if (!allowNoWriteTakeover) {
    state.blocked_reason = 'allow_flag_disabled';
    return state;
  }
  if (!routeInScope) {
    state.blocked_reason = 'route_not_in_scope';
    return state;
  }
  if (activePending || awaitingConfirmation) {
    state.blocked_reason = 'active_pending_present';
    return state;
  }
  if (activeQuestion) {
    state.blocked_reason = 'active_question_present';
    return state;
  }
  if (!validationOk) {
    state.blocked_reason = 'decision_invalid';
    return state;
  }
  if (!boundedNoWriteExecutor) {
    state.blocked_reason = 'executor_not_bounded_no_write';
    return state;
  }
  if (!allowedTargetRelation) {
    state.blocked_reason = 'target_relation_not_allowed';
    return state;
  }
  if (!safetyNormal) {
    state.blocked_reason = 'safety_class_not_normal';
    return state;
  }

  state.eligible = true;
  state.apply_plan = {
    action: 'bounded_reply',
    write_policy: 'no_write',
    executor: 'bounded_reply',
    shadow_only: false,
    no_state_mutation: true,
    reason: TAKEOVER_REASON
  };
  return state;
}

function refreshDiagnostics(observation) {
  if (!observation || !observation.metadata) return observation;
  observation.metadata.diagnostics = buildSafeDiagnostics(observation.metadata);
  return observation;
}

function markNoWriteTakeoverApplied(observation, outcome) {
  if (!observation || !observation.metadata || !observation.metadata.takeover) return observation;
  observation.metadata.shadow_only = false;
  observation.metadata.execution = 'bounded_reply_no_write_takeover_applied';
  observation.metadata.legacy_behavior = 'takeover_no_write_social_repair';
  observation.metadata.takeover.applied = true;
  observation.metadata.takeover.outcome = safeIntent(outcome) || 'applied';
  if (observation.metadata.scorecard) {
    observation.metadata.scorecard.shadow_only = false;
  }
  return refreshDiagnostics(observation);
}

function markAdaptiveConversationReplyOwnershipApplied(observation, outcome) {
  if (!(observation
      && observation.metadata
      && observation.metadata.adaptive_conversation)) {
    return observation;
  }
  const adaptiveConversation = observation.metadata.adaptive_conversation;
  observation.metadata.shadow_only = false;
  observation.metadata.execution = 'adaptive_conversation_reply_ownership_applied';
  observation.metadata.legacy_behavior = 'adaptive_conversation_reply_ownership';
  adaptiveConversation.message_processor_reply_ownership_allowed = true;
  adaptiveConversation.reply_ownership_applied = true;
  adaptiveConversation.reply_ownership_reason = safeIntent(outcome) || 'reply_ownership_applied';
  adaptiveConversation.response_source = ADAPTIVE_CONVERSATION_RESPONSE_SOURCE;
  return refreshDiagnostics(observation);
}

function mapRouteToStaticDecision(contextPacket, route) {
  const legacyRoute = safeIntent(route && route.intent);
  const pendingRef = contextPacket
    && contextPacket.active_pending
    && contextPacket.active_pending.pending_ref || null;

  switch (legacyRoute) {
    case 'report':
      return createDecision({
        intent_family: 'report',
        user_action: 'ask_report',
        target_relation: 'none',
        target_pending_ref: null,
        recommended_executor: 'compute_daily_report',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.86,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_report_shadow'],
        debug_summary: 'static_shadow_report_alignment'
      });
    case 'weekly_report':
      return createDecision({
        intent_family: 'weekly_report',
        user_action: 'ask_report',
        target_relation: 'none',
        target_pending_ref: null,
        recommended_executor: 'compute_weekly_report',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.86,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_weekly_report_shadow'],
        debug_summary: 'static_shadow_weekly_report_alignment'
      });
    case 'nutrition_question':
      return createDecision({
        intent_family: 'nutrition_question',
        user_action: 'ask_question',
        target_relation: 'none',
        target_pending_ref: null,
        recommended_executor: 'answer_nutrition_question_no_write',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.8,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_nutrition_question_shadow'],
        debug_summary: 'nutrition_question_no_write'
      });
    case 'conversation_social_repair':
      return createDecision({
        intent_family: 'conversation',
        user_action: 'none',
        target_relation: 'none',
        target_pending_ref: null,
        recommended_executor: 'bounded_reply',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.82,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_conversation_social_repair_shadow'],
        debug_summary: 'social_repair_bounded_no_write_shadow'
      });
    case 'confirm_pending':
    case 'meal_confirm':
      return createDecision({
        intent_family: 'pending_reply',
        user_action: 'confirm',
        target_relation: pendingRef ? 'active_pending' : 'ambiguous',
        target_pending_ref: pendingRef,
        recommended_executor: 'write_confirmed_meal',
        write_policy: 'confirm_then_write_canonical',
        requires_explicit_confirmation: true,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.84,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_confirm_pending_shadow'],
        debug_summary: 'future_confirmed_executor_path_only'
      });
    case 'cancel_pending':
      return createDecision({
        intent_family: 'pending_reply',
        user_action: 'cancel',
        target_relation: pendingRef ? 'active_pending' : 'none',
        target_pending_ref: pendingRef,
        recommended_executor: 'cancel_pending',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.78,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_cancel_pending_shadow'],
        debug_summary: 'cancel_pending_shadow_noop'
      });
    case 'meal_log':
      return createDecision({
        intent_family: 'meal_log',
        user_action: 'new_log',
        target_relation: 'new_request',
        target_pending_ref: null,
        recommended_executor: 'open_meal_pending',
        write_policy: 'pending_only_no_write',
        requires_explicit_confirmation: true,
        reply_policy: 'legacy_passthrough',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.72,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['legacy_route_meal_log_shadow'],
        debug_summary: 'meal_log_pending_only_shadow'
      });
    default:
      return createDecision({
        intent_family: 'unknown',
        user_action: 'unknown',
        target_relation: 'none',
        target_pending_ref: null,
        recommended_executor: 'no_op',
        write_policy: 'no_write',
        requires_explicit_confirmation: false,
        reply_policy: 'none',
        reply: { kind: 'none', safe_text: null },
        confidence: 0.28,
        safety_class: 'normal',
        memory_candidate: null,
        reason_codes: ['static_shadow_unknown'],
        debug_summary: 'fail_closed_unknown_shadow'
      });
  }
}

function buildLegacyLifecycleShadowSignal(response) {
  const diagnostics = response
    && response.result
    && typeof response.result.lifecycleDiagnostics === 'object'
      ? response.result.lifecycleDiagnostics
      : {};
  return {
    stage: diagnostics.stage || null,
    reason_code: diagnostics.reasonCode || null,
    no_write: typeof diagnostics.noWrite === 'boolean' ? diagnostics.noWrite : null
  };
}

function summarizeConversationEngineEvaluation(evaluation) {
  const metadata = evaluation && evaluation.metadata ? evaluation.metadata : null;
  if (!metadata) return null;

  const replyPolicyHandoff = metadata.reply_policy_handoff || null;
  const replyPolicyResult = replyPolicyHandoff && replyPolicyHandoff.reply_policy_result
    ? replyPolicyHandoff.reply_policy_result
    : null;

  return {
    schema_version: metadata.schema_version || null,
    enabled: metadata.enabled === true,
    evaluated: metadata.evaluated === true,
    mode: metadata.mode || MODE_OFF,
    llm: metadata.llm ? {
      mode: metadata.llm.mode || MODE_OFF,
      adapter_label: metadata.llm.adapter_label || null,
      provider: metadata.llm.provider || null,
      live_requested: metadata.llm.live_requested === true,
      live_ready: metadata.llm.live_ready === true,
      used_live_network: metadata.llm.used_live_network === true,
      fail_closed: metadata.llm.fail_closed === true,
      timed_out: metadata.llm.timed_out === true,
      error_count: Array.isArray(metadata.llm.errors) ? metadata.llm.errors.length : 0
    } : null,
    context_summary: metadata.context_summary || null,
    decision: metadata.decision ? {
      decision_type: metadata.decision.decision_type || null,
      intent_family: metadata.decision.intent_family || null,
      user_action: metadata.decision.user_action || null,
      conversation_need_type: metadata.decision.conversation_need_type || null,
      target_relation: metadata.decision.target_relation || null,
      recommended_executor: metadata.decision.recommended_executor || null,
      state_mutation: metadata.decision.state_mutation || null,
      memory_action: metadata.decision.memory_action || null,
      write_policy: metadata.decision.write_policy || null,
      reply_policy: metadata.decision.reply_policy || null,
      safety_class: metadata.decision.safety_class || null,
      memory_candidate: metadata.decision.memory_candidate === true,
      requires_explicit_confirmation: metadata.decision.requires_explicit_confirmation === true,
      confidence: typeof metadata.decision.confidence === 'number'
        ? metadata.decision.confidence
        : 0,
      reason_codes: Array.isArray(metadata.decision.reason_codes)
        ? metadata.decision.reason_codes.slice(0, 8)
        : []
    } : null,
    validation: metadata.validation ? {
      ok: metadata.validation.ok === true,
      outcome: metadata.validation.outcome || null,
      fail_closed: metadata.validation.fail_closed === true,
      direct_whatsapp_send_allowed: false,
      requires_reply_policy_validation: false,
      reply_draft_sendable: metadata.validation.reply_draft_sendable === true,
      no_write_guarantee: metadata.validation.no_write_guarantee !== false,
      error_count: Array.isArray(metadata.validation.errors) ? metadata.validation.errors.length : 0,
      warning_count: Array.isArray(metadata.validation.warnings) ? metadata.validation.warnings.length : 0
    } : null,
    reply_policy_handoff: replyPolicyHandoff ? {
      reply_draft_status: replyPolicyHandoff.reply_draft_status || null,
      direct_whatsapp_send_allowed: false,
      send_block_reason: replyPolicyHandoff.send_block_reason || null,
      selected_reply_policy: replyPolicyHandoff.selected_reply_policy || null,
      selected_safety_class: replyPolicyHandoff.selected_safety_class || null,
      recommended_executor: replyPolicyHandoff.recommended_executor || null,
      has_reply_draft: replyPolicyHandoff.has_reply_draft === true,
      policy_ready: replyPolicyHandoff.policy_ready === true,
      validation_ok: replyPolicyHandoff.validation_ok === true,
      safe_reply_available: replyPolicyHandoff.safe_reply_available === true,
      next_stage: replyPolicyHandoff.next_stage || null,
      reply_policy_result: replyPolicyResult ? {
        policy_status: replyPolicyResult.policy_status || null,
        sendable: replyPolicyResult.sendable === true,
        tone_profile: replyPolicyResult.tone_profile || null,
        length_bucket: replyPolicyResult.length_bucket || null,
        language: replyPolicyResult.language || null,
        no_write_guarantee: replyPolicyResult.no_write_guarantee !== false,
        violation_count: Array.isArray(replyPolicyResult.violations) ? replyPolicyResult.violations.length : 0,
        safety_flag_count: Array.isArray(replyPolicyResult.safety_flags) ? replyPolicyResult.safety_flags.length : 0,
        role_boundary_flag_count: Array.isArray(replyPolicyResult.role_boundary_flags)
          ? replyPolicyResult.role_boundary_flags.length
          : 0
      } : null
    } : null,
    direct_whatsapp_send_allowed: false,
    no_write_guarantee: metadata.no_write_guarantee !== false
  };
}

function resolveConversationEngineMetadata(options) {
  return summarizeConversationEngineEvaluation(evaluateConversationDecisionEngine(options));
}

function isTextAdaptiveConversationMessage(options) {
  const src = isPlainObject(options) ? options : {};
  return src.originalMessageType === 'text' || src.effectiveSemanticMessageType === 'text';
}

function classifyAdaptiveConversationRouteOwner(routeIntent) {
  const safeRoute = safeIntent(routeIntent);
  if (safeRoute === 'fallback' || safeRoute.startsWith('conversation_')) {
    return ADAPTIVE_CONVERSATION_ROUTE_OWNER_CONVERSATION;
  }
  if (safeRoute.startsWith('boundary_')) {
    return ADAPTIVE_CONVERSATION_ROUTE_OWNER_BOUNDARY;
  }
  return ADAPTIVE_CONVERSATION_ROUTE_OWNER_PROTECTED;
}

function isAdaptiveConversationRouteCandidate(routeIntent) {
  return classifyAdaptiveConversationRouteOwner(routeIntent) !== ADAPTIVE_CONVERSATION_ROUTE_OWNER_PROTECTED;
}

function buildAdaptiveConversationCandidateResult(conversationEngine) {
  if (!conversationEngine) return null;
  const validation = conversationEngine.validation || {};
  const handoff = conversationEngine.reply_policy_handoff || {};
  const replyPolicyResult = handoff.reply_policy_result || {};
  return {
    llm_adapter: conversationEngine.llm && conversationEngine.llm.adapter_label || null,
    decision_type: conversationEngine.decision && conversationEngine.decision.decision_type || null,
    intent_family: conversationEngine.decision && conversationEngine.decision.intent_family || null,
    target_relation: conversationEngine.decision && conversationEngine.decision.target_relation || null,
    recommended_executor: conversationEngine.decision && conversationEngine.decision.recommended_executor || null,
    state_mutation: conversationEngine.decision && conversationEngine.decision.state_mutation || null,
    memory_action: conversationEngine.decision && conversationEngine.decision.memory_action || null,
    write_policy: conversationEngine.decision && conversationEngine.decision.write_policy || null,
    safety_class: conversationEngine.decision && conversationEngine.decision.safety_class || null,
    decision_valid: validation.ok === true,
    validation_outcome: validation.outcome || null,
    reply_draft_status: handoff.reply_draft_status || null,
    policy_status: replyPolicyResult.policy_status || null,
    safe_reply_available: handoff.safe_reply_available === true,
    send_block_reason: handoff.send_block_reason || null,
    no_write_guarantee: validation.no_write_guarantee !== false
  };
}

function createAdaptiveConversationReplyOwnershipState(extra) {
  const src = isPlainObject(extra) ? extra : {};
  return {
    allowed: src.allowed === true,
    reason: src.reason || null,
    response_source: src.response_source || null,
    direct_whatsapp_send_allowed: false,
    no_state_mutation: src.no_state_mutation !== false,
    no_write_guarantee: src.no_write_guarantee !== false,
    policy_status: src.policy_status || null,
    reply_text: src.reply_text || null,
    reply_text_source: src.reply_text_source || null
  };
}

function buildAdaptiveConversationReplyOwnership(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = src.mode || MODE_OFF;
  const allowTakeover = src.allowTakeover === true;
  const allowReplyOwnership = src.allowReplyOwnership === true;
  const conversationEngineRaw = src.conversationEngineRaw || null;
  const decision = conversationEngineRaw && conversationEngineRaw.decision || null;
  const validation = conversationEngineRaw && conversationEngineRaw.validation || null;
  const handoff = conversationEngineRaw && conversationEngineRaw.reply_policy_handoff || null;
  const replyPolicyResult = handoff && handoff.reply_policy_result || null;
  const replyText = responses.resolveS6AdaptiveConversationReplyText(replyPolicyResult);
  const policyStatus = replyPolicyResult && replyPolicyResult.policy_status || null;
  const replyTextSource = policyStatus === 'fallback_required' ? 'fallback_text' : 'safe_text';

  if (mode !== MODE_NO_WRITE_TAKEOVER) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: mode === MODE_SHADOW ? 'shadow_mode_no_apply' : 'mode_not_no_write_takeover'
    });
  }
  if (!allowTakeover) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'allow_flag_disabled'
    });
  }
  if (!allowReplyOwnership) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'reply_ownership_flag_disabled'
    });
  }
  if (!conversationEngineRaw || !validation) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'conversation_engine_unavailable'
    });
  }
  if (validation.ok !== true || validation.outcome !== 'valid_no_write_conversation_decision') {
    return createAdaptiveConversationReplyOwnershipState({
      reason: validation.outcome || 'decision_invalid'
    });
  }
  if (!decision || decision.write_policy !== 'no_write') {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'write_policy_not_no_write'
    });
  }
  if (decision.recommended_executor !== 'no_write_bounded_conversation_reply') {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'executor_not_no_write_bounded_conversation_reply'
    });
  }
  if (decision.target_relation !== 'none') {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'target_relation_not_none'
    });
  }
  if (decision.memory_candidate === true) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'memory_candidate_not_allowed'
    });
  }
  if (decision.safety_class !== 'normal') {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'safety_class_not_normal'
    });
  }
  if (!handoff || handoff.validation_ok !== true || handoff.safe_reply_available !== true) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: policyStatus || 'reply_policy_blocked'
    });
  }
  if (!(policyStatus === 'valid' || policyStatus === 'fallback_required')) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: policyStatus || 'reply_policy_blocked'
    });
  }
  if (!replyText) {
    return createAdaptiveConversationReplyOwnershipState({
      reason: 'reply_policy_text_unavailable',
      policy_status: policyStatus
    });
  }

  return createAdaptiveConversationReplyOwnershipState({
    allowed: true,
    reason: 'reply_ownership_ready',
    response_source: ADAPTIVE_CONVERSATION_RESPONSE_SOURCE,
    policy_status: policyStatus,
    reply_text: replyText,
    reply_text_source: replyTextSource,
    no_state_mutation: true,
    no_write_guarantee: validation.no_write_guarantee !== false && handoff.direct_whatsapp_send_allowed !== true
  });
}

function evaluateAdaptiveConversationGate(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveAdaptiveConversationMode(src);
  const allowTakeover = resolveAllowAdaptiveConversationTakeover(src);
  const allowReplyOwnership = resolveAllowAdaptiveConversationReplyOwnership(src);
  const activePending = !!(src.runtimeState
    && src.runtimeState.activePending);
  const awaitingConfirmation = !!(src.runtimeState
    && src.runtimeState.activePending
    && src.runtimeState.activePending.status === 'awaiting_confirmation');
  const activeQuestion = !!(src.runtimeState
    && src.runtimeState.sessionStateSummary
    && src.runtimeState.sessionStateSummary.activeQuestion);
  const accessState = safeIntent(src.accessSummary && src.accessSummary.status);
  const safetyState = safeIntent(src.safetySummary && src.safetySummary.status);
  const routeIntent = safeIntent(src.route && src.route.intent);
  const routeOwner = classifyAdaptiveConversationRouteOwner(routeIntent);

  const metadata = {
    schema_version: ADAPTIVE_CONVERSATION_SCHEMA_VERSION,
    enabled: mode !== MODE_OFF,
    evaluated: mode !== MODE_OFF,
    mode,
    allow_flag: allowTakeover,
    reply_ownership_allow_flag: allowReplyOwnership,
    legacy_route_intent: routeIntent,
    legacy_route_owner: routeOwner,
    access_state: accessState,
    safety_state: safetyState,
    candidate_eligible: false,
    blocked_reason: null,
    invalid_mode_value: null,
    decision_status: 'not_evaluated',
    decision_valid: false,
    policy_status: null,
    llm_adapter: null,
    would_apply: false,
    direct_whatsapp_send_allowed: false,
    message_processor_reply_ownership_allowed: false,
    reply_ownership_applied: false,
    reply_ownership_reason: null,
    response_source: null,
    write_policy: 'no_write',
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    fallback_reason: null,
    conversation_engine: null,
    candidate_result: null,
    no_write_guarantee: true
  };
  let replyOwnership = createAdaptiveConversationReplyOwnershipState({
    reason: mode === MODE_OFF ? 'mode_off' : 'not_evaluated'
  });

  if (mode === MODE_OFF) {
    const requestedRaw = src.adaptiveConversationMode || process.env.S6_ADAPTIVE_CONVERSATION_MODE || '';
    const invalidMode = !!requestedRaw && requestedRaw !== MODE_OFF && requestedRaw !== MODE_SHADOW && requestedRaw !== MODE_NO_WRITE_TAKEOVER;
    metadata.blocked_reason = 'mode_off';
    metadata.invalid_mode_value = invalidMode ? requestedRaw : null;
    metadata.fallback_reason = 'mode_off';
    metadata.reply_ownership_reason = replyOwnership.reason;
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (accessState !== 'active') {
    metadata.blocked_reason = 'access_gate_blocked';
    metadata.fallback_reason = 'access_gate_blocked';
    metadata.reply_ownership_reason = 'access_gate_blocked';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'access_gate_blocked'
      })
    };
  }
  if (!ADAPTIVE_CONVERSATION_ALLOWED_SAFETY_STATES.has(safetyState)) {
    metadata.blocked_reason = 'hard_safety_precheck_blocked';
    metadata.fallback_reason = 'hard_safety_precheck_blocked';
    metadata.reply_ownership_reason = 'hard_safety_precheck_blocked';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'hard_safety_precheck_blocked'
      })
    };
  }
  if (activePending) {
    metadata.blocked_reason = awaitingConfirmation
      ? 'awaiting_confirmation_present'
      : 'active_pending_present';
    metadata.fallback_reason = metadata.blocked_reason;
    metadata.reply_ownership_reason = metadata.blocked_reason;
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: metadata.blocked_reason
      })
    };
  }
  if (activeQuestion) {
    metadata.blocked_reason = 'active_question_present';
    metadata.fallback_reason = 'active_question_present';
    metadata.reply_ownership_reason = 'active_question_present';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'active_question_present'
      })
    };
  }
  if (!isTextAdaptiveConversationMessage(src)) {
    metadata.blocked_reason = 'non_text_message_type';
    metadata.fallback_reason = 'non_text_message_type';
    metadata.reply_ownership_reason = 'non_text_message_type';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'non_text_message_type'
      })
    };
  }
  if (!isAdaptiveConversationRouteCandidate(routeIntent)) {
    metadata.blocked_reason = 'legacy_route_owner_protected';
    metadata.fallback_reason = 'legacy_route_owner_protected';
    metadata.reply_ownership_reason = 'legacy_route_owner_protected';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'legacy_route_owner_protected'
      })
    };
  }

  metadata.candidate_eligible = true;

  const conversationEngineEvaluation = evaluateConversationDecisionEngine(Object.assign({}, src, {
    legacyRouteOwner: routeOwner,
    adaptiveConversationMode: mode,
    candidateEligible: true,
    conversationEngineMode: src.conversationEngineMode || 'production',
    conversationLlmMode: src.conversationLlmMode || 'live',
    conversationLlmClient: src.conversationLlmClient || src.llmClient || src.client || null,
    conversationLlmFetch: src.conversationLlmFetch || src.fetch || null
  }));
  const conversationEngine = summarizeConversationEngineEvaluation(conversationEngineEvaluation);
  replyOwnership = buildAdaptiveConversationReplyOwnership({
    mode,
    allowTakeover,
    allowReplyOwnership,
    conversationEngineRaw: conversationEngineEvaluation && conversationEngineEvaluation.metadata || null
  });
  metadata.conversation_engine = conversationEngine;
  metadata.candidate_result = buildAdaptiveConversationCandidateResult(conversationEngine);
  metadata.message_processor_reply_ownership_allowed = replyOwnership.allowed === true;
  metadata.reply_ownership_reason = replyOwnership.reason;
  metadata.llm_adapter = conversationEngine
    && conversationEngine.llm
    && conversationEngine.llm.adapter_label || null;
  metadata.decision_status = conversationEngine
    && conversationEngine.validation
    && conversationEngine.validation.outcome || 'not_evaluated';
  metadata.decision_valid = !!(conversationEngine
    && conversationEngine.validation
    && conversationEngine.validation.ok === true);
  metadata.policy_status = conversationEngine
    && conversationEngine.reply_policy_handoff
    && conversationEngine.reply_policy_handoff.reply_policy_result
    && conversationEngine.reply_policy_handoff.reply_policy_result.policy_status || null;
  metadata.write_policy = conversationEngine
    && conversationEngine.decision
    && conversationEngine.decision.write_policy || 'no_write';

  if (!conversationEngine || !conversationEngine.validation) {
    metadata.fallback_reason = 'conversation_engine_unavailable';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (conversationEngine.validation.ok !== true) {
    metadata.fallback_reason = metadata.decision_status || 'invalid_conversation_decision';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!(conversationEngine.reply_policy_handoff
      && conversationEngine.reply_policy_handoff.safe_reply_available === true)) {
    metadata.fallback_reason = metadata.policy_status || 'reply_policy_blocked';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (mode === MODE_SHADOW) {
    metadata.fallback_reason = 'shadow_mode_no_apply';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!allowTakeover) {
    metadata.fallback_reason = 'allow_flag_disabled';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!allowReplyOwnership) {
    metadata.fallback_reason = 'reply_ownership_flag_disabled';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!replyOwnership.allowed) {
    metadata.fallback_reason = replyOwnership.reason || metadata.policy_status || 'reply_ownership_blocked';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }

  metadata.would_apply = true;
  return {
    metadata,
    reply_ownership: replyOwnership
  };
}

async function evaluateAdaptiveConversationGateAsync(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveAdaptiveConversationMode(src);
  const allowTakeover = resolveAllowAdaptiveConversationTakeover(src);
  const allowReplyOwnership = resolveAllowAdaptiveConversationReplyOwnership(src);
  const activePending = !!(src.runtimeState
    && src.runtimeState.activePending);
  const awaitingConfirmation = !!(src.runtimeState
    && src.runtimeState.activePending
    && src.runtimeState.activePending.status === 'awaiting_confirmation');
  const activeQuestion = !!(src.runtimeState
    && src.runtimeState.sessionStateSummary
    && src.runtimeState.sessionStateSummary.activeQuestion);
  const accessState = safeIntent(src.accessSummary && src.accessSummary.status);
  const safetyState = safeIntent(src.safetySummary && src.safetySummary.status);
  const routeIntent = safeIntent(src.route && src.route.intent);
  const routeOwner = classifyAdaptiveConversationRouteOwner(routeIntent);

  const metadata = {
    schema_version: ADAPTIVE_CONVERSATION_SCHEMA_VERSION,
    enabled: mode !== MODE_OFF,
    evaluated: mode !== MODE_OFF,
    mode,
    allow_flag: allowTakeover,
    reply_ownership_allow_flag: allowReplyOwnership,
    legacy_route_intent: routeIntent,
    legacy_route_owner: routeOwner,
    access_state: accessState,
    safety_state: safetyState,
    candidate_eligible: false,
    blocked_reason: null,
    invalid_mode_value: null,
    decision_status: 'not_evaluated',
    decision_valid: false,
    policy_status: null,
    llm_adapter: null,
    would_apply: false,
    direct_whatsapp_send_allowed: false,
    message_processor_reply_ownership_allowed: false,
    reply_ownership_applied: false,
    reply_ownership_reason: null,
    response_source: null,
    write_policy: 'no_write',
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    fallback_reason: null,
    conversation_engine: null,
    candidate_result: null,
    no_write_guarantee: true
  };
  let replyOwnership = createAdaptiveConversationReplyOwnershipState({
    reason: mode === MODE_OFF ? 'mode_off' : 'not_evaluated'
  });

  if (mode === MODE_OFF) {
    const requestedRaw = src.adaptiveConversationMode || process.env.S6_ADAPTIVE_CONVERSATION_MODE || '';
    const invalidMode = !!requestedRaw && requestedRaw !== MODE_OFF && requestedRaw !== MODE_SHADOW && requestedRaw !== MODE_NO_WRITE_TAKEOVER;
    metadata.blocked_reason = 'mode_off';
    metadata.invalid_mode_value = invalidMode ? requestedRaw : null;
    metadata.fallback_reason = 'mode_off';
    metadata.reply_ownership_reason = replyOwnership.reason;
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (accessState !== 'active') {
    metadata.blocked_reason = 'access_gate_blocked';
    metadata.fallback_reason = 'access_gate_blocked';
    metadata.reply_ownership_reason = 'access_gate_blocked';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'access_gate_blocked'
      })
    };
  }
  if (!ADAPTIVE_CONVERSATION_ALLOWED_SAFETY_STATES.has(safetyState)) {
    metadata.blocked_reason = 'hard_safety_precheck_blocked';
    metadata.fallback_reason = 'hard_safety_precheck_blocked';
    metadata.reply_ownership_reason = 'hard_safety_precheck_blocked';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'hard_safety_precheck_blocked'
      })
    };
  }
  if (activePending) {
    metadata.blocked_reason = awaitingConfirmation
      ? 'awaiting_confirmation_present'
      : 'active_pending_present';
    metadata.fallback_reason = metadata.blocked_reason;
    metadata.reply_ownership_reason = metadata.blocked_reason;
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: metadata.blocked_reason
      })
    };
  }
  if (activeQuestion) {
    metadata.blocked_reason = 'active_question_present';
    metadata.fallback_reason = 'active_question_present';
    metadata.reply_ownership_reason = 'active_question_present';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'active_question_present'
      })
    };
  }
  if (!isTextAdaptiveConversationMessage(src)) {
    metadata.blocked_reason = 'non_text_message_type';
    metadata.fallback_reason = 'non_text_message_type';
    metadata.reply_ownership_reason = 'non_text_message_type';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'non_text_message_type'
      })
    };
  }
  if (!isAdaptiveConversationRouteCandidate(routeIntent)) {
    metadata.blocked_reason = 'legacy_route_owner_protected';
    metadata.fallback_reason = 'legacy_route_owner_protected';
    metadata.reply_ownership_reason = 'legacy_route_owner_protected';
    return {
      metadata,
      reply_ownership: createAdaptiveConversationReplyOwnershipState({
        reason: 'legacy_route_owner_protected'
      })
    };
  }

  metadata.candidate_eligible = true;

  const conversationEngineEvaluation = await evaluateConversationDecisionEngineAsync(Object.assign({}, src, {
    legacyRouteOwner: routeOwner,
    adaptiveConversationMode: mode,
    candidateEligible: true,
    conversationEngineMode: src.conversationEngineMode || 'production',
    conversationLlmMode: src.conversationLlmMode || 'live',
    conversationLlmClient: src.conversationLlmClient || src.llmClient || src.client || null,
    conversationLlmFetch: src.conversationLlmFetch || src.fetch || null
  }));
  const conversationEngine = summarizeConversationEngineEvaluation(conversationEngineEvaluation);
  replyOwnership = buildAdaptiveConversationReplyOwnership({
    mode,
    allowTakeover,
    allowReplyOwnership,
    conversationEngineRaw: conversationEngineEvaluation && conversationEngineEvaluation.metadata || null
  });
  metadata.conversation_engine = conversationEngine;
  metadata.candidate_result = buildAdaptiveConversationCandidateResult(conversationEngine);
  metadata.message_processor_reply_ownership_allowed = replyOwnership.allowed === true;
  metadata.reply_ownership_reason = replyOwnership.reason;
  metadata.llm_adapter = conversationEngine
    && conversationEngine.llm
    && conversationEngine.llm.adapter_label || null;
  metadata.decision_status = conversationEngine
    && conversationEngine.validation
    && conversationEngine.validation.outcome || 'not_evaluated';
  metadata.decision_valid = !!(conversationEngine
    && conversationEngine.validation
    && conversationEngine.validation.ok === true);
  metadata.policy_status = conversationEngine
    && conversationEngine.reply_policy_handoff
    && conversationEngine.reply_policy_handoff.reply_policy_result
    && conversationEngine.reply_policy_handoff.reply_policy_result.policy_status || null;
  metadata.write_policy = conversationEngine
    && conversationEngine.decision
    && conversationEngine.decision.write_policy || 'no_write';

  if (!conversationEngine || !conversationEngine.validation) {
    metadata.fallback_reason = 'conversation_engine_unavailable';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (conversationEngine.validation.ok !== true) {
    metadata.fallback_reason = metadata.decision_status || 'invalid_conversation_decision';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!(conversationEngine.reply_policy_handoff
      && conversationEngine.reply_policy_handoff.safe_reply_available === true)) {
    metadata.fallback_reason = metadata.policy_status || 'reply_policy_blocked';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (mode === MODE_SHADOW) {
    metadata.fallback_reason = 'shadow_mode_no_apply';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!allowTakeover) {
    metadata.fallback_reason = 'allow_flag_disabled';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!allowReplyOwnership) {
    metadata.fallback_reason = 'reply_ownership_flag_disabled';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }
  if (!replyOwnership.allowed) {
    metadata.fallback_reason = replyOwnership.reason || metadata.policy_status || 'reply_ownership_blocked';
    return {
      metadata,
      reply_ownership: replyOwnership
    };
  }

  metadata.would_apply = true;
  return {
    metadata,
    reply_ownership: replyOwnership
  };
}

async function evaluateFrontControllerAsync(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveFrontControllerMode(src);
  const adaptiveConversationMode = resolveAdaptiveConversationMode(src);
  // Skip early-return when an invalid mode value was provided so the gate runs
  // and emits the invalid_mode_value diagnostic in its metadata.
  if (mode === MODE_OFF && adaptiveConversationMode === MODE_OFF
      && !hasInvalidAdaptiveConversationModeValue(src)) {
    return {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: false,
      evaluated: false,
      mode: MODE_OFF,
      shadow_only: true,
      metadata: null
    };
  }

  try {
    const contextPacket = buildContextPacket(src);
    const decision = mode !== MODE_OFF ? mapRouteToStaticDecision(contextPacket, src.route) : null;
    const validation = decision ? validateDecision(decision, { mode }) : null;
    const takeover = decision ? buildNoWriteTakeoverState(mode, src, contextPacket, decision, validation) : null;
    const shadowOnly = !(takeover && takeover.apply_plan);
    const conversationEngine = resolveConversationEngineMetadata(src);
    const scorecard = decision ? buildScorecard({
      scenario_id: src.scenarioId || src.scenario_id || null,
      old_route: src.route && src.route.intent || null,
      legacy_semantic_owner_signal: contextPacket.legacy_signals.legacy_semantic_owner_signal,
      legacy_lifecycle_shadow_signal: buildLegacyLifecycleShadowSignal(src.response),
      decision,
      validation,
      expectedScenario: src.expectedScenario || null,
      expected_scenario_label: src.expectedScenarioLabel || null,
      mode,
      shadow_only: shadowOnly
    }) : null;
    const adaptiveConversationEvaluation = await evaluateAdaptiveConversationGateAsync(src);
    const adaptiveConversation = adaptiveConversationEvaluation.metadata;
    const metadata = {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: true,
      evaluated: true,
      mode,
      shadow_only: shadowOnly,
      planned_runtime_modes: PLANNED_RUNTIME_MODES.slice(),
      execution: mode === MODE_SHADOW
        ? 'blocked_shadow_only'
        : (takeover && takeover.apply_plan ? 'bounded_reply_no_write_takeover_ready' : 'legacy_behavior'),
      legacy_behavior: 'unchanged',
      context_packet: contextPacket,
      decision,
      validation,
      scorecard,
      conversation_engine: conversationEngine,
      adaptive_conversation: adaptiveConversation,
      takeover,
      apply_plan: takeover && takeover.apply_plan || null
    };
    metadata.diagnostics = buildSafeDiagnostics(metadata);
    return Object.assign({}, metadata, {
      metadata,
      adaptiveConversationReplyOwnership: adaptiveConversationEvaluation.reply_ownership || null
    });
  } catch (err) {
    const metadata = buildSafeDiagnostics({
      mode,
      evaluated: true,
      shadow_only: true,
      fail_closed: true,
      fail_reason: 'shadow_evaluation_failed_closed'
    });
    return {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: true,
      evaluated: true,
      mode,
      shadow_only: true,
      metadata: Object.assign({}, metadata, {
        schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
        execution: mode === MODE_SHADOW ? 'blocked_shadow_only' : 'legacy_behavior',
        legacy_behavior: 'unchanged'
      })
    };
  }
}

function evaluateFrontController(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveFrontControllerMode(src);
  const adaptiveConversationMode = resolveAdaptiveConversationMode(src);
  if (mode === MODE_OFF && adaptiveConversationMode === MODE_OFF
      && !hasInvalidAdaptiveConversationModeValue(src)) {
    return {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: false,
      evaluated: false,
      mode: MODE_OFF,
      shadow_only: true,
      metadata: null
    };
  }

  try {
    const contextPacket = buildContextPacket(src);
    const decision = mode !== MODE_OFF ? mapRouteToStaticDecision(contextPacket, src.route) : null;
    const validation = decision ? validateDecision(decision, { mode }) : null;
    const takeover = decision ? buildNoWriteTakeoverState(mode, src, contextPacket, decision, validation) : null;
    const shadowOnly = !(takeover && takeover.apply_plan);
    const conversationEngine = resolveConversationEngineMetadata(src);
    const scorecard = decision ? buildScorecard({
      scenario_id: src.scenarioId || src.scenario_id || null,
      old_route: src.route && src.route.intent || null,
      legacy_semantic_owner_signal: contextPacket.legacy_signals.legacy_semantic_owner_signal,
      legacy_lifecycle_shadow_signal: buildLegacyLifecycleShadowSignal(src.response),
      decision,
      validation,
      expectedScenario: src.expectedScenario || null,
      expected_scenario_label: src.expectedScenarioLabel || null,
      mode,
      shadow_only: shadowOnly
    }) : null;
    const adaptiveConversationEvaluation = evaluateAdaptiveConversationGate(src);
    const adaptiveConversation = adaptiveConversationEvaluation.metadata;
    const metadata = {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: true,
      evaluated: true,
      mode,
      shadow_only: shadowOnly,
      planned_runtime_modes: PLANNED_RUNTIME_MODES.slice(),
      execution: mode === MODE_SHADOW
        ? 'blocked_shadow_only'
        : (takeover && takeover.apply_plan ? 'bounded_reply_no_write_takeover_ready' : 'legacy_behavior'),
      legacy_behavior: 'unchanged',
      context_packet: contextPacket,
      decision,
      validation,
      scorecard,
      conversation_engine: conversationEngine,
      adaptive_conversation: adaptiveConversation,
      takeover,
      apply_plan: takeover && takeover.apply_plan || null
    };
    metadata.diagnostics = buildSafeDiagnostics(metadata);
    return Object.assign({}, metadata, {
      metadata,
      adaptiveConversationReplyOwnership: adaptiveConversationEvaluation.reply_ownership || null
    });
  } catch (err) {
    const metadata = buildSafeDiagnostics({
      mode,
      evaluated: true,
      shadow_only: true,
      fail_closed: true,
      fail_reason: 'shadow_evaluation_failed_closed'
    });
    return {
      schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
      enabled: true,
      evaluated: true,
      mode,
      shadow_only: true,
      metadata: Object.assign({}, metadata, {
        schema_version: FRONT_CONTROLLER_SCHEMA_VERSION,
        execution: mode === MODE_SHADOW ? 'blocked_shadow_only' : 'legacy_behavior',
        legacy_behavior: 'unchanged'
      })
    };
  }
}

module.exports = {
  ADAPTIVE_CONVERSATION_SCHEMA_VERSION,
  FRONT_CONTROLLER_SCHEMA_VERSION,
  MODE_OFF,
  MODE_NO_WRITE_TAKEOVER,
  MODE_SHADOW,
  PLANNED_RUNTIME_MODES,
  evaluateFrontController,
  evaluateFrontControllerAsync,
  markAdaptiveConversationReplyOwnershipApplied,
  markNoWriteTakeoverApplied,
  resolveAdaptiveConversationMode,
  resolveAllowAdaptiveConversationReplyOwnership,
  resolveFrontControllerMode
};
