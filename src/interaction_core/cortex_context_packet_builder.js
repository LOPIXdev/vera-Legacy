'use strict';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeStr(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function sanitizePreview(value, maxLength) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 120;
  return text.length > limit ? text.slice(0, limit) : text;
}

function resolveActiveLifecycle(pending, activeQuestion) {
  const pendingType = safeStr(pending && (pending.type || pending.pendingType));
  const pendingStatus = safeStr(pending && pending.status);
  const questionType = safeStr(activeQuestion && activeQuestion.type);
  const expectedAnswerType = safeStr(activeQuestion && activeQuestion.expectedAnswerType);

  if (questionType === 'meal_quantity_clarification' || expectedAnswerType === 'quantity') {
    return {
      family: 'meal_clarification',
      state: 'awaiting_quantity'
    };
  }
  if (questionType) {
    return {
      family: 'active_question',
      state: questionType
    };
  }
  if (pendingType === 'meal_log_confirmation') {
    return {
      family: 'meal_confirmation',
      state: pendingStatus || 'pending_open'
    };
  }
  if (pendingType) {
    return {
      family: 'pending_action',
      state: pendingStatus || 'pending_open'
    };
  }
  return {
    family: null,
    state: null
  };
}

function buildCortexContextPacket(input) {
  const src = isPlainObject(input) ? input : {};
  const routeState = isPlainObject(src.routeResolutionState) ? src.routeResolutionState : {};
  const pending = isPlainObject(src.activePending)
    ? src.activePending
    : (isPlainObject(routeState.activePending) ? routeState.activePending : null);
  const sessionSummary = isPlainObject(src.sessionStateSummary)
    ? src.sessionStateSummary
    : (isPlainObject(routeState.sessionStateSummary) ? routeState.sessionStateSummary : {});
  const activeQuestion = isPlainObject(src.activeQuestion)
    ? src.activeQuestion
    : (isPlainObject(sessionSummary.activeQuestion) ? sessionSummary.activeQuestion : null);
  const recentQuestionSummary = isPlainObject(src.recentAssistantQuestionSummary)
    ? src.recentAssistantQuestionSummary
    : (isPlainObject(routeState.recentAssistantQuestionSummary) ? routeState.recentAssistantQuestionSummary : null);
  const lastAssistantAct = isPlainObject(sessionSummary.lastAssistantAct) ? sessionSummary.lastAssistantAct : null;
  const lifecycle = resolveActiveLifecycle(pending, activeQuestion);
  const pendingStatus = safeStr(pending && pending.status) || null;
  const pendingType = safeStr(pending && (pending.type || pending.pendingType)) || null;
  const activeQuestionType = safeStr(activeQuestion && activeQuestion.type)
    || safeStr(recentQuestionSummary && recentQuestionSummary.questionFamily)
    || null;
  const activeQuestionExpectedAnswerType = safeStr(activeQuestion && activeQuestion.expectedAnswerType)
    || safeStr(recentQuestionSummary && recentQuestionSummary.expectedAnswerType)
    || null;
  const lastAssistantQuestionSummary = sanitizePreview(
    activeQuestion && activeQuestion.questionText
      || recentQuestionSummary && recentQuestionSummary.questionText,
    120
  );
  const lastAssistantTurnKind = safeStr(lastAssistantAct && (lastAssistantAct.type || lastAssistantAct.messageFamily)) || null;
  const currentMessageModality = safeStr(
    src.currentMessageModality
      || src.messageType
      || routeState.messageType
      || routeState.inputType
  ) || null;
  const safetyState = safeStr(
    src.safetyState
      || routeState.safetyState
      || routeState.safetyPrecheck && routeState.safetyPrecheck.status
  ) || null;
  const accessState = safeStr(
    src.accessState
      || routeState.accessState
      || routeState.accessSummary && routeState.accessSummary.status
  ) || null;

  return {
    hasActivePending: !!pending,
    pendingStatus,
    pendingType,
    awaitingConfirmation: pendingStatus === 'awaiting_confirmation',
    hasActiveQuestion: !!activeQuestion,
    activeQuestionType,
    activeQuestionExpectedAnswerType,
    activeLifecycleFamily: lifecycle.family,
    activeLifecycleState: lifecycle.state,
    lastAssistantQuestionSummary,
    lastAssistantTurnKind,
    currentMessageModality,
    safetyState,
    accessState
  };
}

module.exports = {
  buildCortexContextPacket,
  resolveActiveLifecycle
};
