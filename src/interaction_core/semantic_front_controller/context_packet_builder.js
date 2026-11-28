'use strict';

const crypto = require('crypto');

const CONTEXT_PACKET_SCHEMA_VERSION = 's6.context_packet.v1';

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

function buildQuestionSummary(question) {
  const src = isPlainObject(question) ? question : {};
  const questionType = safeToken(src.type, null);
  const expectedAnswerType = safeToken(src.expectedAnswerType, null);
  const refSeed = [questionType || 'question', expectedAnswerType || 'unknown'].join(':');
  return {
    has_question: !!questionType,
    question_family: questionType,
    expected_answer_type: expectedAnswerType,
    question_ref: questionType ? hashRef('s6q', refSeed) : null,
    summary_tag: questionType
      ? [questionType, expectedAnswerType || 'unknown'].join(':')
      : null
  };
}

function buildPendingSummary(activePending) {
  const src = isPlainObject(activePending) ? activePending : {};
  const pendingType = safeToken(src.type, null);
  const pendingStatus = safeToken(src.status, null);
  const refSeed = [pendingType || 'pending', pendingStatus || 'unknown'].join(':');
  return {
    has_active_pending: !!pendingType,
    pending_type: pendingType,
    pending_status: pendingStatus,
    awaiting_confirmation: pendingStatus === 'awaiting_confirmation',
    pending_count: pendingType ? 1 : 0,
    pending_ref: pendingType ? hashRef('s6p', refSeed) : null,
    summary_tag: pendingType
      ? [pendingType, pendingStatus || 'unknown'].join(':')
      : null
  };
}

function buildConversationWindow(stateSummary) {
  const summary = isPlainObject(stateSummary) ? stateSummary : {};
  return {
    available: false,
    source: 's6b_placeholder',
    previous_route: safeToken(summary.previousRoute, null),
    turn_count: null
  };
}

function buildLegacySemanticOwnerSignal(observation) {
  const metadata = observation && isPlainObject(observation.metadata) ? observation.metadata : {};
  const decision = isPlainObject(metadata.decision) ? metadata.decision : {};
  if (!Object.keys(metadata).length) {
    return {
      available: false,
      mode: null,
      intent_family: null,
      user_action: null,
      validator_outcome: null
    };
  }
  return {
    available: true,
    mode: safeToken(metadata.mode, null),
    intent_family: safeToken(decision.intentFamily, null),
    user_action: safeToken(decision.userActionType, null),
    validator_outcome: safeToken(metadata.contract && metadata.contract.ok === true ? 'valid' : 'not_validated', null)
  };
}

function buildContextPacket(options) {
  const src = isPlainObject(options) ? options : {};
  const state = isPlainObject(src.runtimeState) ? src.runtimeState : {};
  const stateSummary = isPlainObject(state.sessionStateSummary) ? state.sessionStateSummary : {};
  const activeQuestion = isPlainObject(stateSummary.activeQuestion) ? stateSummary.activeQuestion : null;
  const activePending = isPlainObject(state.activePending) ? state.activePending : null;
  const messageText = normalizeText(src.inputText || src.rawMessage);
  const modality = resolveModality(src.originalMessageType || src.effectiveSemanticMessageType);
  const provider = safeToken(src.provider, 'unknown');
  const routeIntent = safeToken(src.route && src.route.intent, 'unknown');

  return {
    schema_version: CONTEXT_PACKET_SCHEMA_VERSION,
    packet_ref: hashRef('s6pkt', [
      provider,
      routeIntent,
      src.nowIso || '',
      src.userId || ''
    ].join(':')),
    current_message: {
      modality,
      provider,
      source: safeToken(src.source, 'unknown'),
      has_text: messageText.length > 0,
      text_length: messageText.length,
      text_ref: hashRef('s6txt', messageText || [provider, routeIntent].join(':')),
      source_message_ref: src.sourceMessageId ? hashRef('s6msg', src.sourceMessageId) : null,
      media_ref: src.mediaId ? hashRef('s6med', src.mediaId) : (src.mediaItemId ? hashRef('s6med', src.mediaItemId) : null)
    },
    conversation_window: buildConversationWindow(stateSummary),
    last_assistant_question: buildQuestionSummary(activeQuestion),
    active_pending: buildPendingSummary(activePending),
    active_question: {
      awaiting_reply: !!activeQuestion,
      has_active_question: !!activeQuestion,
      question_family: activeQuestion ? safeToken(activeQuestion.type, null) : null,
      expected_answer_type: activeQuestion ? safeToken(activeQuestion.expectedAnswerType, null) : null,
      question_ref: activeQuestion
        ? hashRef('s6aq', [activeQuestion.type || 'question', activeQuestion.expectedAnswerType || 'unknown'].join(':'))
        : null,
      summary_tag: activeQuestion
        ? [safeToken(activeQuestion.type, 'question'), safeToken(activeQuestion.expectedAnswerType, 'unknown')].join(':')
        : null
    },
    awaiting_confirmation: {
      active: !!(activePending && activePending.status === 'awaiting_confirmation'),
      target_ref: activePending ? hashRef('s6await', activePending.type || 'pending') : null
    },
    access_safety: {
      access_state: safeToken(src.accessSummary && src.accessSummary.status, 'unknown'),
      safety_state: safeToken(src.safetySummary && src.safetySummary.status, 'unknown'),
      restrictions: []
    },
    legacy_signals: {
      legacy_route: routeIntent,
      legacy_semantic_owner_signal: buildLegacySemanticOwnerSignal(src.legacySemanticOwnerObservation)
    },
    capabilities: {
      supports_shadow_mode: true,
      supports_future_takeover_modes: ['no_write_takeover', 'pending_arbitration', 'meal_takeover'],
      allows_runtime_execution: false,
      allows_live_llm_call: false,
      allows_direct_write: false
    }
  };
}

module.exports = {
  CONTEXT_PACKET_SCHEMA_VERSION,
  buildContextPacket,
  resolveModality
};
