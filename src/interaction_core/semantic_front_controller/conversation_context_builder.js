'use strict';

const crypto = require('crypto');

const CONVERSATION_CONTEXT_SCHEMA_VERSION = 's6.conversation_context.v1';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

function safeToken(value, fallback) {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return fallback || null;
  return /^[a-z0-9_:-]+$/.test(normalized) ? normalized : (fallback || null);
}

function hashRef(prefix, value) {
  const normalized = normalizeText(value);
  const digest = crypto.createHash('sha256').update(normalized || prefix).digest('hex').slice(0, 12);
  return prefix + '_' + digest;
}

function resolveModality(value) {
  if (value === 'audio' || value === 'voice' || value === 'voice_transcript') return 'voice_transcript';
  if (value === 'image' || value === 'photo' || value === 'photo_interpretation' || value === 'image_mock') return 'photo_interpretation';
  if (value === 'text') return 'text';
  return 'unknown';
}

function normalizeTurnRole(value) {
  const role = safeToken(value, 'unknown');
  if (role === 'user' || role === 'assistant' || role === 'system') return role;
  return 'unknown';
}

function buildRecentConversation(options) {
  const src = Array.isArray(options) ? options : [];
  const turns = src.slice(-4).map((entry, index) => {
    const turn = isPlainObject(entry) ? entry : {};
    const role = normalizeTurnRole(turn.role);
    const text = normalizeText(turn.text);
    const ref = hashRef('s6ctx', [role, text || String(index)].join(':'));
    return {
      role,
      ref,
      text,
      text_length: text.length
    };
  });
  return {
    available: turns.length > 0,
    turns
  };
}

function buildPendingSummary(activePending) {
  const src = isPlainObject(activePending) ? activePending : {};
  const pendingType = safeToken(src.type, null);
  const pendingStatus = safeToken(src.status, null);
  return {
    has_active_pending: !!pendingType,
    pending_type: pendingType,
    pending_status: pendingStatus,
    awaiting_confirmation: pendingStatus === 'awaiting_confirmation',
    pending_ref: pendingType ? hashRef('s6cp', [pendingType, pendingStatus || 'unknown'].join(':')) : null
  };
}

function buildActiveQuestionSummary(stateSummary) {
  const question = isPlainObject(stateSummary && stateSummary.activeQuestion) ? stateSummary.activeQuestion : {};
  const type = safeToken(question.type, null);
  const expectedAnswerType = safeToken(question.expectedAnswerType, null);
  const questionText = normalizeText(question.questionText);
  return {
    has_active_question: !!type,
    question_family: type,
    expected_answer_type: expectedAnswerType,
    question_ref: type ? hashRef('s6cq', [type, expectedAnswerType || 'unknown'].join(':')) : null,
    question_text_for_llm: questionText || null
  };
}

function buildLastAssistantSummary(options, activeQuestionSummary) {
  const src = isPlainObject(options) ? options : {};
  const kind = safeToken(src.kind, activeQuestionSummary.has_active_question ? 'question' : null);
  const text = normalizeText(src.text || activeQuestionSummary.question_text_for_llm);
  return {
    available: !!(kind || text),
    kind: kind || 'question',
    summary_ref: hashRef('s6ca', [kind || 'assistant', text || 'none'].join(':')),
    assistant_text: text || null
  };
}

function buildConversationContext(options) {
  const src = isPlainObject(options) ? options : {};
  const runtimeState = isPlainObject(src.runtimeState) ? src.runtimeState : {};
  const stateSummary = isPlainObject(runtimeState.sessionStateSummary) ? runtimeState.sessionStateSummary : {};
  const currentMessageText = normalizeText(src.inputText || src.rawMessage);
  const recentConversation = buildRecentConversation(src.recentConversation);
  const activePending = buildPendingSummary(runtimeState.activePending);
  const activeQuestion = buildActiveQuestionSummary(stateSummary);
  const lastAssistantTurn = buildLastAssistantSummary(src.lastAssistantTurn, activeQuestion);
  const modality = resolveModality(src.originalMessageType || src.effectiveSemanticMessageType);
  const provider = safeToken(src.provider, 'unknown');
  const routeIntent = safeToken(src.route && src.route.intent, 'unknown');
  const legacyRouteOwner = safeToken(src.legacyRouteOwner, 'unknown');
  const adaptiveConversationMode = safeToken(src.adaptiveConversationMode, 'off');
  const packetSeed = [
    provider,
    routeIntent,
    src.userId || '',
    src.nowIso || currentMessageText || 'no_message'
  ].join(':');

  return {
    schema_version: CONVERSATION_CONTEXT_SCHEMA_VERSION,
    context_ref: hashRef('s6conv', packetSeed),
    llm_input: {
      current_message_text: currentMessageText,
      recent_context: recentConversation.turns.map(turn => ({
        role: turn.role,
        text: turn.text
      })),
      active_pending_summary: {
        has_active_pending: activePending.has_active_pending,
        pending_type: activePending.pending_type,
        awaiting_confirmation: activePending.awaiting_confirmation
      },
      active_question_summary: {
        has_active_question: activeQuestion.has_active_question,
        question_family: activeQuestion.question_family,
        expected_answer_type: activeQuestion.expected_answer_type
      },
      awaiting_confirmation_summary: {
        active: activePending.awaiting_confirmation
      },
      last_assistant_turn: {
        available: lastAssistantTurn.available,
        kind: lastAssistantTurn.kind,
        assistant_text: lastAssistantTurn.assistant_text
      },
      access_safety_summary: {
        access_state: safeToken(src.accessSummary && src.accessSummary.status, 'unknown'),
        safety_state: safeToken(src.safetySummary && src.safetySummary.status, 'unknown')
      },
      modality_summary: {
        modality,
        provider
      },
      legacy_route_summary: {
        route_intent: routeIntent,
        route_owner: legacyRouteOwner
      },
      runtime_gate_summary: {
        adaptive_conversation_mode: adaptiveConversationMode,
        candidate_gate_passed: src.candidateEligible === true
      },
      capabilities: {
        no_write_only: true,
        direct_send_allowed: false,
        reply_policy_stage_required: true,
        live_llm_allowed: false
      }
    },
    safe_summary: {
      current_message: {
        modality,
        provider,
        has_text: currentMessageText.length > 0,
        text_length: currentMessageText.length,
        text_ref: hashRef('s6cm', currentMessageText || packetSeed)
      },
      recent_conversation: {
        available: recentConversation.available,
        turn_count: recentConversation.turns.length,
        turn_refs: recentConversation.turns.map(turn => turn.ref)
      },
      active_pending: {
        has_active_pending: activePending.has_active_pending,
        pending_type: activePending.pending_type,
        awaiting_confirmation: activePending.awaiting_confirmation,
        pending_ref: activePending.pending_ref
      },
      active_question: {
        has_active_question: activeQuestion.has_active_question,
        question_family: activeQuestion.question_family,
        expected_answer_type: activeQuestion.expected_answer_type,
        question_ref: activeQuestion.question_ref
      },
      awaiting_confirmation: {
        active: activePending.awaiting_confirmation
      },
      last_assistant_turn: {
        available: lastAssistantTurn.available,
        kind: lastAssistantTurn.kind,
        summary_ref: lastAssistantTurn.summary_ref
      },
      access_safety: {
        access_state: safeToken(src.accessSummary && src.accessSummary.status, 'unknown'),
        safety_state: safeToken(src.safetySummary && src.safetySummary.status, 'unknown')
      },
      modality_summary: {
        modality,
        provider
      },
      legacy_route_summary: {
        route_intent: routeIntent,
        route_owner: legacyRouteOwner
      },
      runtime_gate_summary: {
        adaptive_conversation_mode: adaptiveConversationMode,
        candidate_gate_passed: src.candidateEligible === true
      },
      capabilities: {
        no_write_only: true,
        direct_send_allowed: false,
        reply_policy_stage_required: true,
        live_llm_allowed: false
      }
    }
  };
}

module.exports = {
  CONVERSATION_CONTEXT_SCHEMA_VERSION,
  buildConversationContext
};
