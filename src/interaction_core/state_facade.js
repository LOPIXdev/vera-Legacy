'use strict';

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pickLifecycle(source, fallbackSource) {
  if (!isPlainObject(source)) return null;
  const family = typeof source.family === 'string' && source.family.trim() ? source.family.trim() : null;
  const state = typeof source.state === 'string' && source.state.trim() ? source.state.trim() : null;
  if (!family || !state) return null;
  return {
    family,
    state,
    lifecycleId: typeof source.lifecycleId === 'string' && source.lifecycleId.trim() ? source.lifecycleId.trim() : null,
    draftRef: typeof source.draftRef === 'string' && source.draftRef.trim() ? source.draftRef.trim() : null,
    source: fallbackSource || 'summary'
  };
}

function pickDraft(source) {
  if (!isPlainObject(source)) return null;
  const draft = source.draftSummary || source.draft || source.mealDraft || source.summaryDraft;
  return isPlainObject(draft) ? cloneJson(draft) : null;
}

function pickQuestion(session) {
  if (!isPlainObject(session) || !isPlainObject(session.activeQuestion)) return null;
  const activeQuestion = cloneJson(session.activeQuestion);
  return {
    type: activeQuestion.type || null,
    expectedAnswerType: activeQuestion.expectedAnswerType || null,
    reason: activeQuestion.reason || null,
    questionText: activeQuestion.questionText || null,
    expiresAt: activeQuestion.expiresAt || null,
    lifecycleId: activeQuestion.lifecycle && activeQuestion.lifecycle.lifecycleId || activeQuestion.lifecycleId || null,
    draftRef: activeQuestion.draftRef || activeQuestion.mealDraft && activeQuestion.mealDraft.draftRef || null,
    draftSummary: pickDraft(activeQuestion)
  };
}

function pickPendingSummary(pending) {
  if (!isPlainObject(pending)) return null;
  return {
    hasActivePending: pending.hasActivePending === true,
    pendingCount: Number.isFinite(pending.pendingCount) ? pending.pendingCount : 0,
    awaitingConfirmation: pending.awaitingConfirmation === true,
    pendingType: pending.pendingType || null,
    lifecycleId: pending.lifecycleId || pending.activeLifecycle && pending.activeLifecycle.lifecycleId || pending.lifecycle && pending.lifecycle.lifecycleId || null,
    draftRef: pending.draftRef || pending.activeLifecycle && pending.activeLifecycle.draftRef || pending.lifecycle && pending.lifecycle.draftRef || null,
    expiresAt: pending.expiresAt || null,
    transitionId: pending.transitionId || pending.lastTransitionId || null,
    draftSummary: pickDraft(pending)
  };
}

function mergeLifecycle(sessionLifecycle, pendingLifecycle, question, pendingSummary) {
  const base = sessionLifecycle || pendingLifecycle || null;
  if (base) {
    return Object.assign({}, base, {
      lifecycleId: base.lifecycleId || question && question.lifecycleId || pendingSummary && pendingSummary.lifecycleId || null,
      draftRef: base.draftRef || question && question.draftRef || pendingSummary && pendingSummary.draftRef || null
    });
  }

  if (question && (question.type === 'meal_quantity_clarification'
      || (question.expectedAnswerType === 'quantity' && question.draftSummary))) {
    return {
      family: 'meal_clarification_v2',
      state: pendingSummary && pendingSummary.awaitingConfirmation ? 'awaiting_confirmation' : 'awaiting_quantity',
      lifecycleId: question.lifecycleId || question.draftSummary && question.draftSummary.lifecycleId || null,
      draftRef: question.draftRef || question.draftSummary && question.draftSummary.draftRef || null,
      source: 'session.activeQuestion.synthetic'
    };
  }

  return null;
}

function summarizeStateAndPending(input) {
  const src = isPlainObject(input) ? input : {};
  const session = isPlainObject(src.activeSessionSummary) ? cloneJson(src.activeSessionSummary) : {};
  const pending = isPlainObject(src.activePendingSummary) ? cloneJson(src.activePendingSummary) : {};
  const activeQuestion = pickQuestion(session);
  const pendingSummary = pickPendingSummary(pending);
  const sessionLifecycle = pickLifecycle(session.activeLifecycle, 'session.activeLifecycle')
    || pickLifecycle(session.lifecycle, 'session.lifecycle')
    || pickLifecycle(session.activeQuestion && session.activeQuestion.lifecycle, 'session.activeQuestion.lifecycle');
  const pendingLifecycle = pickLifecycle(pending.activeLifecycle, 'pending.activeLifecycle')
    || pickLifecycle(pending.lifecycle, 'pending.lifecycle');
  const activeLifecycle = mergeLifecycle(sessionLifecycle, pendingLifecycle, activeQuestion, pendingSummary);
  const draftSummary = pickDraft(session) || activeQuestion && activeQuestion.draftSummary || pendingSummary && pendingSummary.draftSummary || null;

  return {
    hasActiveQuestion: session.hasActiveQuestion === true || !!activeQuestion,
    activeQuestionType: activeQuestion && activeQuestion.type || null,
    expectedAnswerType: activeQuestion && activeQuestion.expectedAnswerType || null,
    activeQuestion,
    hasActivePending: pendingSummary && pendingSummary.hasActivePending === true,
    pendingCount: pendingSummary ? pendingSummary.pendingCount : 0,
    awaitingConfirmation: pendingSummary && pendingSummary.awaitingConfirmation === true,
    pendingType: pendingSummary && pendingSummary.pendingType || null,
    sessionLifecycle,
    pendingLifecycle,
    activeLifecycle,
    lifecycleId: activeLifecycle && activeLifecycle.lifecycleId || null,
    draftRef: activeLifecycle && activeLifecycle.draftRef || activeQuestion && activeQuestion.draftRef || pendingSummary && pendingSummary.draftRef || null,
    draftSummary,
    pendingSummary
  };
}

function detectStatePendingMismatch(summary) {
  const src = isPlainObject(summary) ? summary : {};
  const reasons = [];
  let blocking = false;

  if (src.hasActiveQuestion && !src.activeQuestionType) {
    reasons.push('active_question_missing_type');
    blocking = true;
  }
  if (src.hasActivePending && src.pendingCount < 1) {
    reasons.push('pending_count_inconsistent');
    blocking = true;
  }
  if (src.sessionLifecycle && src.pendingLifecycle
      && (src.sessionLifecycle.family !== src.pendingLifecycle.family
      || src.sessionLifecycle.state !== src.pendingLifecycle.state)) {
    reasons.push('session_pending_lifecycle_mismatch');
    blocking = true;
  }
  if (src.sessionLifecycle && src.pendingLifecycle
      && src.sessionLifecycle.lifecycleId && src.pendingLifecycle.lifecycleId
      && src.sessionLifecycle.lifecycleId !== src.pendingLifecycle.lifecycleId) {
    reasons.push('session_pending_lifecycle_id_mismatch');
    blocking = true;
  }
  if (src.draftSummary && src.activeQuestion && src.activeQuestion.draftSummary
      && src.draftSummary.draftRef && src.activeQuestion.draftSummary.draftRef
      && src.draftSummary.draftRef !== src.activeQuestion.draftSummary.draftRef) {
    reasons.push('active_question_draft_mismatch');
    blocking = true;
  }
  if (src.sessionLifecycle && !src.pendingLifecycle && src.hasActivePending) {
    reasons.push('pending_lifecycle_missing');
    blocking = true;
  }
  if (!src.sessionLifecycle && src.pendingLifecycle && src.hasActiveQuestion) {
    reasons.push('session_lifecycle_missing');
    blocking = true;
  }

  return {
    mismatch: reasons.length > 0,
    blocking,
    reasons
  };
}

function buildStateOpsForLifecycle(decisionLike) {
  const src = isPlainObject(decisionLike) ? decisionLike : {};
  const lifecycle = isPlainObject(src.lifecycle) ? src.lifecycle : null;
  if (!lifecycle || lifecycle.family === 'none') return [];
  if (lifecycle.nextState && lifecycle.nextState !== lifecycle.state) {
    return [{
      op: 'set_active_lifecycle',
      family: lifecycle.family,
      fromState: lifecycle.state,
      toState: lifecycle.nextState,
      reason: src.stopReason || 'decision_transition'
    }];
  }
  if (lifecycle.active === false) {
    return [{
      op: 'clear_active_lifecycle',
      family: lifecycle.family,
      fromState: lifecycle.state,
      reason: src.stopReason || 'decision_terminal'
    }];
  }
  return [];
}

function shouldFailSafeForStateMismatch(summary) {
  const mismatch = detectStatePendingMismatch(summary);
  return mismatch.mismatch && mismatch.blocking;
}

function buildFailSafeCleanupPlan(summary) {
  const src = isPlainObject(summary) ? summary : {};
  const lifecycleId = src.lifecycleId || src.activeLifecycle && src.activeLifecycle.lifecycleId || 'meal_lifecycle_sandbox';
  const draftRef = src.draftRef || src.draftSummary && src.draftSummary.draftRef || 'draft_sandbox';
  const stateOps = [];
  const pendingOps = [];

  if (src.hasActiveQuestion) {
    stateOps.push({
      op: 'close_active_question',
      lifecycleId,
      draftRef,
      reason: 'state_mismatch_fail_safe'
    });
  }

  if (src.activeLifecycle) {
    stateOps.push({
      op: 'clear_active_lifecycle',
      family: src.activeLifecycle.family,
      lifecycleId,
      draftRef,
      reason: 'state_mismatch_fail_safe'
    });
  }

  if (src.hasActivePending) {
    pendingOps.push({
      op: 'cancel_pending_confirmation',
      lifecycleId,
      draftRef,
      reason: 'state_mismatch_fail_safe'
    });
  }

  return { stateOps, pendingOps };
}

function extractMealLifecycleContext(input) {
  const summary = input && isPlainObject(input.stateSummary)
    ? input.stateSummary
    : summarizeStateAndPending(input);
  const activeLifecycle = summary.activeLifecycle;
  const explicitMealLifecycle = activeLifecycle && activeLifecycle.family === 'meal_clarification_v2';
  const explicitQuestionType = summary.activeQuestionType === 'meal_quantity_clarification';
  const explicitQuantityQuestion = summary.expectedAnswerType === 'quantity' && !!summary.draftSummary;

  if (!explicitMealLifecycle && !explicitQuestionType && !explicitQuantityQuestion) {
    return null;
  }

  return {
    lifecycleFamily: 'meal_clarification_v2',
    lifecycleId: summary.lifecycleId || summary.draftSummary && summary.draftSummary.lifecycleId || null,
    draftRef: summary.draftRef || summary.draftSummary && summary.draftSummary.draftRef || null,
    currentState: activeLifecycle && activeLifecycle.state
      ? activeLifecycle.state
      : summary.awaitingConfirmation
        ? 'awaiting_confirmation'
        : 'awaiting_quantity',
    draft: summary.draftSummary ? cloneJson(summary.draftSummary) : null,
    activeQuestion: summary.activeQuestion ? cloneJson(summary.activeQuestion) : null,
    pendingSummary: summary.pendingSummary ? cloneJson(summary.pendingSummary) : null,
    contextRelationHint: summary.hasActiveQuestion ? 'reply_to_active_question' : summary.hasActivePending ? 'follow_up_to_pending' : 'active_lifecycle_resume'
  };
}

module.exports = {
  summarizeStateAndPending,
  detectStatePendingMismatch,
  buildStateOpsForLifecycle,
  shouldFailSafeForStateMismatch,
  buildFailSafeCleanupPlan,
  extractMealLifecycleContext
};
