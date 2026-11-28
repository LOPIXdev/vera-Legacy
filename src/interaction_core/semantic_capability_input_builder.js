'use strict';

const {
  INPUT_SCHEMA_VERSION
} = require('./semantic_capability_decision_schema');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 180);
}

function normalizeComparableText(value) {
  const text = normalizeText(value, 240);
  return text ? text.toLowerCase() : null;
}

function safeToken(value, fallback) {
  const text = normalizeText(value, 64);
  if (!text) return fallback || null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : (fallback || null);
}

function flagOrNull(value) {
  return value === true ? true : null;
}

function pickMessageSummary(content) {
  const src = isPlainObject(content) ? content : {};
  return normalizeText(
    src.transcript
      || src.rawText
      || src.mediaAnalysisSummary
      || null,
    180
  ) || 'no_message_summary';
}

function summarizeCandidates(semanticCandidates) {
  const src = isPlainObject(semanticCandidates) ? semanticCandidates : {};
  const out = {};
  for (const [key, value] of Object.entries(src)) {
    if (!isPlainObject(value)) continue;
    out[key] = {
      present: value.present === true,
      summary: normalizeText(value.summary, 96),
      type: safeToken(value.type, null),
      confidence: typeof value.confidence === 'number'
        ? Math.max(0, Math.min(1, value.confidence))
        : null,
      requiresConfirmation: typeof value.requiresConfirmation === 'boolean'
        ? value.requiresConfirmation
        : null
    };
  }
  return out;
}

function buildSafeEventContextSummary(context) {
  const src = isPlainObject(context) ? context : {};
  const activePending = isPlainObject(src.activePending) ? src.activePending : {};
  const activeQuestion = isPlainObject(src.activeQuestion) ? src.activeQuestion : {};
  const lifecycle = isPlainObject(src.lifecycle) ? src.lifecycle : {};
  return {
    hasActivePending: activePending.present === true,
    pendingType: safeToken(activePending.type, null),
    pendingStatus: safeToken(activePending.status, null),
    pendingSummary: normalizeText(activePending.summary, 96),
    hasActiveQuestion: activeQuestion.present === true,
    activeQuestionType: safeToken(activeQuestion.type, null),
    activeQuestionExpectedAnswerType: safeToken(activeQuestion.expectedAnswerType, null),
    activeQuestionSummary: normalizeText(activeQuestion.summary, 96),
    lifecycleFamily: safeToken(lifecycle.family, null),
    lifecycleState: safeToken(lifecycle.state, null),
    lifecycleSummary: normalizeText(lifecycle.summary, 96)
  };
}

function buildSafeContextSummary(context) {
  const src = isPlainObject(context) ? context : {};
  return {
    hasActivePending: flagOrNull(src.hasActivePending),
    pendingStatus: safeToken(src.pendingStatus, null),
    pendingType: safeToken(src.pendingType, null),
    awaitingConfirmation: flagOrNull(src.awaitingConfirmation),
    hasActiveQuestion: flagOrNull(src.hasActiveQuestion),
    activeQuestionType: safeToken(src.activeQuestionType, null),
    activeQuestionExpectedAnswerType: safeToken(src.activeQuestionExpectedAnswerType, null),
    activeLifecycleFamily: safeToken(src.activeLifecycleFamily, null),
    activeLifecycleState: safeToken(src.activeLifecycleState, null),
    lastAssistantTurnKind: safeToken(src.lastAssistantTurnKind, null),
    accessState: safeToken(src.accessState, null),
    safetyState: safeToken(src.safetyState, null)
  };
}

function inferModalityInterpretation(source) {
  const src = isPlainObject(source) ? source : {};
  if (src.modality === 'voice' || src.routeAsText === true) return 'voice_transcript_treated_as_text';
  if (src.modality === 'image') return 'image_analysis_semantic';
  if (src.modality === 'mixed') return 'mixed_input';
  if (src.modality === 'text') return 'text_native';
  return 'unclear';
}

function maybePruneDuplicateSummary(messageSummary, mediaAnalysisSummary) {
  const messageComparable = normalizeComparableText(messageSummary);
  const mediaComparable = normalizeComparableText(mediaAnalysisSummary);
  if (!mediaComparable) return null;
  return messageComparable && messageComparable === mediaComparable
    ? null
    : normalizeText(mediaAnalysisSummary, 140);
}

function buildActiveContextSummary(eventContextSummary, contextSummary) {
  const eventCtx = isPlainObject(eventContextSummary) ? eventContextSummary : {};
  const ctx = isPlainObject(contextSummary) ? contextSummary : {};
  const parts = [];

  if (eventCtx.hasActivePending) {
    parts.push(`pending:${eventCtx.pendingType || 'active'}`);
  }
  if (eventCtx.pendingSummary) {
    parts.push(`pending_summary:${eventCtx.pendingSummary}`);
  }
  if (eventCtx.hasActiveQuestion) {
    parts.push(`question:${eventCtx.activeQuestionType || 'active'}`);
  }
  if (eventCtx.activeQuestionExpectedAnswerType) {
    parts.push(`expected_answer:${eventCtx.activeQuestionExpectedAnswerType}`);
  }
  if (eventCtx.activeQuestionSummary) {
    parts.push(`question_summary:${eventCtx.activeQuestionSummary}`);
  }
  if (eventCtx.lifecycleFamily || eventCtx.lifecycleState) {
    parts.push(`lifecycle:${eventCtx.lifecycleFamily || 'unknown'}:${eventCtx.lifecycleState || 'unknown'}`);
  }
  if (eventCtx.lifecycleSummary) {
    parts.push(`lifecycle_summary:${eventCtx.lifecycleSummary}`);
  }
  if (ctx.lastAssistantTurnKind) {
    parts.push(`last_turn:${ctx.lastAssistantTurnKind}`);
  }

  return normalizeText(parts.join(' | '), 220);
}

function buildSemanticCapabilityInput(options) {
  const src = isPlainObject(options) ? options : {};
  const unifiedEvent = isPlainObject(src.unifiedEvent) ? src.unifiedEvent : {};
  const source = isPlainObject(unifiedEvent.source) ? unifiedEvent.source : {};
  const content = isPlainObject(unifiedEvent.content) ? unifiedEvent.content : {};
  const eventContext = isPlainObject(unifiedEvent.context) ? unifiedEvent.context : {};
  const gates = isPlainObject(unifiedEvent.gates) ? unifiedEvent.gates : {};
  const routing = isPlainObject(unifiedEvent.routing) ? unifiedEvent.routing : {};
  const contextSummary = buildSafeContextSummary(src.context);
  const eventContextSummary = buildSafeEventContextSummary(eventContext);
  const messageSummary = pickMessageSummary(content);
  const mediaAnalysisSummary = maybePruneDuplicateSummary(
    messageSummary,
    content.mediaAnalysisSummary
  );
  const activeContextSummary = buildActiveContextSummary(eventContextSummary, contextSummary);
  const transcriptContextRelevant = source.modality === 'voice' || source.routeAsText === true;
  const reportFrameRelevant = source.modality !== 'image';

  const llmInput = {
    schemaVersion: INPUT_SCHEMA_VERSION,
    modality: safeToken(source.modality, 'unknown'),
    modalityInterpretation: inferModalityInterpretation(source),
    routeAsText: source.routeAsText === true,
    originalMessageType: source.modality === 'voice'
      ? safeToken(source.originalMessageType, null)
      : null,
    effectiveSemanticMessageType: transcriptContextRelevant
      ? safeToken(source.effectiveSemanticMessageType, null)
      : null,
    messageSummary,
    transcriptAccepted: transcriptContextRelevant
      ? flagOrNull(content.transcriptAccepted)
      : null,
    transcriptConfidence: transcriptContextRelevant && typeof content.transcriptConfidence === 'number'
      ? Math.max(0, Math.min(1, content.transcriptConfidence))
      : null,
    mediaAnalysisSummary,
    mediaConfidence: typeof content.mediaConfidence === 'number'
      ? Math.max(0, Math.min(1, content.mediaConfidence))
      : null,
    reportFrame: reportFrameRelevant ? {
      needs: 'target_period_contract',
      period: 'historical_bound_current_explicit_missing_closed'
    } : null,
    semanticCandidates: summarizeCandidates(unifiedEvent.semanticCandidates),
    gates: {
      accessStatus: safeToken(gates.accessStatus, null),
      safetyStatus: safeToken(gates.safetyPrecheck && gates.safetyPrecheck.status, null),
      safetySeverity: safeToken(gates.safetyPrecheck && gates.safetyPrecheck.severity, null),
      writeEligibility: safeToken(gates.writeEligibility, null),
      confirmationRequired: flagOrNull(gates.confirmationRequired),
      deterministicAuthorityRequired: gates.deterministicAuthorityRequired === true
    },
    routing: {
      suggestedDelegateTarget: safeToken(routing.suggestedDelegateTarget, null),
      cortexEligible: flagOrNull(routing.cortexEligible)
    },
    context: contextSummary,
    activeContext: {
      hasActivePending: flagOrNull(eventContextSummary.hasActivePending),
      pendingType: eventContextSummary.pendingType,
      hasActiveQuestion: flagOrNull(eventContextSummary.hasActiveQuestion),
      activeQuestionType: eventContextSummary.activeQuestionType,
      activeQuestionExpectedAnswerType: eventContextSummary.activeQuestionExpectedAnswerType,
      lifecycleFamily: eventContextSummary.lifecycleFamily,
      lifecycleState: eventContextSummary.lifecycleState,
      summary: activeContextSummary
    }
  };

  return {
    schemaVersion: INPUT_SCHEMA_VERSION,
    safeContextSummary: contextSummary,
    safeEventContextSummary: eventContextSummary,
    safeActiveContextSummary: activeContextSummary,
    llmInput
  };
}

module.exports = {
  buildSafeContextSummary,
  buildSemanticCapabilityInput,
  inferModalityInterpretation
};
