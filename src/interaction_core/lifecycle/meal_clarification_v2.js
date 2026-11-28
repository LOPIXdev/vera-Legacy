'use strict';

const { classifyQuantityPortion } = require('../normalizers/quantity_portion_normalizer');

const LIFECYCLE_FAMILY = 'meal_clarification_v2';

const MEAL_CLARIFICATION_STATES = Object.freeze({
  IDLE: 'idle',
  MEAL_DRAFT_CREATED: 'meal_draft_created',
  AWAITING_QUANTITY: 'awaiting_quantity',
  AWAITING_PORTION_DETAIL: 'awaiting_portion_detail',
  AWAITING_CONFIRMATION: 'awaiting_confirmation',
  CONFIRMED_WRITE_PENDING: 'confirmed_write_pending',
  WRITTEN: 'written',
  LOCALLY_CANCELLED: 'locally_cancelled',
  CORRECTION_REQUESTED: 'correction_requested',
  EXPIRED: 'expired',
  FAILED_SAFE: 'failed_safe'
});

const MEAL_CLARIFICATION_EVENTS = Object.freeze({
  DRAFT_CREATED: 'draft_created',
  QUANTITY_ANSWER: 'quantity_answer',
  CANCEL: 'cancel',
  CORRECTION: 'correction',
  CONFIRM: 'confirm',
  EXPIRE: 'expire',
  NON_ANSWER: 'non_answer'
});

const MEAL_CLARIFICATION_RESPONSE_FAMILIES = Object.freeze({
  ASK_QUANTITY: 'ask_quantity',
  ASK_PORTION_DETAIL: 'ask_portion_detail',
  ASK_CONFIRMATION: 'ask_confirmation',
  LOCAL_CANCEL: 'local_cancel',
  ASK_CORRECTION_DETAIL: 'ask_correction_detail',
  CORRECTION_ACK: 'correction_ack',
  IDEMPOTENT_ACK: 'idempotent_ack',
  ALREADY_CONFIRMED: 'already_confirmed',
  EXPIRED_CLARIFICATION: 'expired_clarification',
  SAFE_RECLARIFY: 'safe_reclarify',
  FAILED_SAFE: 'failed_safe',
  CLARIFY_QUANTITY: 'clarify_quantity'
});

const TERMINAL_STATES = new Set([
  MEAL_CLARIFICATION_STATES.WRITTEN,
  MEAL_CLARIFICATION_STATES.LOCALLY_CANCELLED,
  MEAL_CLARIFICATION_STATES.EXPIRED,
  MEAL_CLARIFICATION_STATES.FAILED_SAFE
]);

const STATE_SET = new Set(Object.values(MEAL_CLARIFICATION_STATES));
const ANSWERABLE_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity',
  'ambiguous_quantity'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function toArray(value) {
  return Array.isArray(value) ? cloneJson(value) : [];
}

function normalizeText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function ensureState(state) {
  return STATE_SET.has(state) ? state : MEAL_CLARIFICATION_STATES.IDLE;
}

function isTerminalState(state) {
  return TERMINAL_STATES.has(state);
}

function questionDescriptor(fields) {
  const src = isPlainObject(fields) ? fields : {};
  return {
    lifecycleId: normalizeText(src.lifecycleId) || 'meal_lifecycle_sandbox',
    draftRef: normalizeText(src.draftRef) || 'draft_sandbox',
    type: 'meal_quantity_clarification',
    expectedAnswerType: 'quantity',
    reason: normalizeText(src.reason) || 'missing_quantity',
    family: normalizeText(src.family) || MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_QUANTITY,
    questionId: normalizeText(src.questionId) || `question_${normalizeText(src.draftRef) || 'draft_sandbox'}`,
    expiresAt: normalizeText(src.expiresAt) || null
  };
}

function summarizeDraftForQuestion(draft) {
  const safeDraft = createMealLifecycleDraft(draft || {});
  return {
    draftRef: safeDraft.draftRef,
    lifecycleId: safeDraft.lifecycleId,
    mealName: safeDraft.mealName,
    displayName: safeDraft.displayName,
    missingFields: safeDraft.missingFields.slice(),
    quantity: cloneJson(safeDraft.quantity),
    portion: cloneJson(safeDraft.portion)
  };
}

function lifecycleEnvelope(currentState, nextState) {
  return {
    family: LIFECYCLE_FAMILY,
    state: ensureState(currentState),
    active: !isTerminalState(nextState),
    nextState,
    source: 'meal_clarification_v2_sandbox'
  };
}

function buildResponsePlan(family, facts, uncertainty) {
  return {
    family,
    tone: 'neutral',
    facts: Array.isArray(facts) ? facts.slice(0, 8) : [],
    uncertainty: uncertainty || { level: 'medium', reasons: ['sandbox_transition'] },
    safetyClass: 'normal'
  };
}

function normalizeQuantityShape(quantity) {
  if (!isPlainObject(quantity)) return null;
  return {
    semanticClass: normalizeText(quantity.semanticClass),
    value: Number.isFinite(quantity.value) ? quantity.value : Number.isFinite(quantity.normalizedValue) ? quantity.normalizedValue : null,
    unit: normalizeText(quantity.unit) || normalizeText(quantity.normalizedUnit),
    displayText: normalizeText(quantity.displayText),
    confidence: typeof quantity.confidence === 'number' ? quantity.confidence : null,
    requiresFollowup: quantity.requiresFollowup === true,
    followupReason: normalizeText(quantity.followupReason),
    approximate: quantity.approximate === true || quantity.semanticClass === 'approximate_quantity'
  };
}

function normalizePortionShape(portion) {
  if (!isPlainObject(portion)) return null;
  return {
    value: Number.isFinite(portion.value) ? portion.value : Number.isFinite(portion.normalizedValue) ? portion.normalizedValue : null,
    unit: normalizeText(portion.unit) || normalizeText(portion.normalizedUnit),
    displayText: normalizeText(portion.displayText)
  };
}

function detectMissingMealFields(draft) {
  const safeDraft = isPlainObject(draft) ? draft : {};
  const quantity = normalizeQuantityShape(safeDraft.quantity);
  const portion = normalizePortionShape(safeDraft.portion);
  const missing = [];

  if (!quantity && !portion) {
    missing.push('quantity');
    return missing;
  }

  if (quantity && quantity.requiresFollowup) {
    if (quantity.followupReason === 'portion_detail_missing' || quantity.semanticClass === 'ambiguous_quantity') {
      missing.push('portion_detail');
    } else {
      missing.push('quantity');
    }
    return missing;
  }

  if (portion && !portion.unit) {
    missing.push('portion_detail');
    return missing;
  }

  return missing;
}

function createMealLifecycleDraft(input) {
  const src = isPlainObject(input) ? cloneJson(input) : {};
  const quantity = normalizeQuantityShape(src.quantity);
  const portion = normalizePortionShape(src.portion);
  const createdAt = normalizeText(src.createdAt) || normalizeText(src.now) || '1970-01-01T00:00:00Z';
  const updatedAt = normalizeText(src.updatedAt) || createdAt;
  const items = Array.isArray(src.items)
    ? src.items.map(item => (isPlainObject(item) ? cloneJson(item) : { name: normalizeText(item) || 'item' }))
    : [];
  const draft = {
    draftRef: normalizeText(src.draftRef) || normalizeText(src.draftId) || 'draft_sandbox',
    lifecycleId: normalizeText(src.lifecycleId) || 'meal_lifecycle_sandbox',
    mealName: normalizeText(src.mealName) || normalizeText(src.name) || null,
    displayName: normalizeText(src.displayName) || normalizeText(src.mealName) || normalizeText(src.name) || null,
    items,
    quantity,
    portion,
    estimatedCaloriesRange: isPlainObject(src.estimatedCaloriesRange) ? cloneJson(src.estimatedCaloriesRange) : null,
    missingFields: [],
    source: normalizeText(src.source) || 'sandbox',
    createdAt,
    updatedAt,
    status: normalizeText(src.status) || 'draft_open'
  };
  draft.missingFields = detectMissingMealFields(draft);
  return draft;
}

function applyQuantityAnswerToDraft(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const draft = createMealLifecycleDraft(src.draft || {});
  const quantityResult = isPlainObject(src.quantityResult) ? cloneJson(src.quantityResult) : {};
  const nextDraft = createMealLifecycleDraft(draft);

  nextDraft.quantity = {
    semanticClass: normalizeText(quantityResult.semanticClass),
    value: Number.isFinite(quantityResult.normalizedValue) ? quantityResult.normalizedValue : null,
    unit: normalizeText(quantityResult.normalizedUnit),
    displayText: normalizeText(quantityResult.displayText),
    confidence: typeof quantityResult.confidence === 'number' ? quantityResult.confidence : null,
    requiresFollowup: quantityResult.requiresFollowup === true,
    followupReason: normalizeText(quantityResult.followupReason),
    approximate: quantityResult.semanticClass === 'approximate_quantity'
  };

  if (quantityResult.normalizedUnit && /^(porsiyon|kase|tabak|dilim|bardak)$/i.test(quantityResult.normalizedUnit)) {
    nextDraft.portion = {
      value: Number.isFinite(quantityResult.normalizedValue) ? quantityResult.normalizedValue : null,
      unit: quantityResult.normalizedUnit,
      displayText: normalizeText(quantityResult.displayText)
    };
  } else if (quantityResult.semanticClass === 'fraction_quantity' && quantityResult.normalizedUnit) {
    nextDraft.portion = {
      value: Number.isFinite(quantityResult.normalizedValue) ? quantityResult.normalizedValue : null,
      unit: quantityResult.normalizedUnit,
      displayText: normalizeText(quantityResult.displayText)
    };
  } else if (quantityResult.semanticClass === 'gram_quantity' || quantityResult.semanticClass === 'count_quantity') {
    nextDraft.portion = nextDraft.portion || null;
  }

  nextDraft.updatedAt = normalizeText(quantityResult.observedAt) || nextDraft.updatedAt;
  nextDraft.missingFields = detectMissingMealFields(nextDraft);
  return nextDraft;
}

function isDraftWriteReady(draft) {
  const safeDraft = createMealLifecycleDraft(draft || {});
  return safeDraft.missingFields.length === 0;
}

function openQuantityQuestionPlan(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const draft = createMealLifecycleDraft(src.draft || {});
  const question = questionDescriptor({
    lifecycleId: src.lifecycleId || draft.lifecycleId,
    draftRef: src.draftRef || draft.draftRef,
    reason: 'missing_quantity',
    family: MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_QUANTITY
  });
  return {
    lifecycle: lifecycleEnvelope(
      ensureState(src.currentState || MEAL_CLARIFICATION_STATES.MEAL_DRAFT_CREATED),
      MEAL_CLARIFICATION_STATES.AWAITING_QUANTITY
    ),
    draft,
    activeQuestion: Object.assign({}, question, {
      draftSummary: summarizeDraftForQuestion(draft)
    }),
    stateOps: [{
      op: 'open_active_question',
      lifecycleId: question.lifecycleId,
      draftRef: question.draftRef,
      expectedAnswerType: 'quantity',
      questionType: question.type,
      reason: question.reason
    }],
    pendingOps: [],
    responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_QUANTITY, [
      draft.displayName || draft.mealName || 'meal_draft',
      'missing_quantity'
    ]),
    writeIntent: 'none_until_confirmation',
    expectedExecutor: 'none',
    requiresConfirmation: false,
    warnings: [],
    loopPrevention: false,
    stopReason: 'open_quantity_question'
  };
}

function buildPortionDetailQuestionPlan(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const draft = createMealLifecycleDraft(src.draft || {});
  const previousQuestion = isPlainObject(src.previousQuestion) ? cloneJson(src.previousQuestion) : null;
  const question = questionDescriptor({
    lifecycleId: src.lifecycleId || draft.lifecycleId,
    draftRef: src.draftRef || draft.draftRef,
    reason: 'portion_detail_missing',
    family: MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_PORTION_DETAIL
  });
  const nextQuestion = Object.assign({}, question, {
    draftSummary: summarizeDraftForQuestion(draft)
  });
  const loopPrevention = detectRepeatedClarificationLoop({
    previousQuestion,
    nextQuestion,
    draft
  });
  return {
    lifecycle: lifecycleEnvelope(src.currentState || MEAL_CLARIFICATION_STATES.AWAITING_QUANTITY, MEAL_CLARIFICATION_STATES.AWAITING_PORTION_DETAIL),
    draft,
    activeQuestion: nextQuestion,
    stateOps: [{
      op: 'open_active_question',
      lifecycleId: question.lifecycleId,
      draftRef: question.draftRef,
      expectedAnswerType: 'quantity',
      questionType: question.type,
      reason: loopPrevention ? 'portion_detail_missing_loop_guard' : question.reason
    }],
    pendingOps: [],
    responsePlan: buildResponsePlan(
      loopPrevention
        ? MEAL_CLARIFICATION_RESPONSE_FAMILIES.CLARIFY_QUANTITY
        : MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_PORTION_DETAIL,
      [draft.displayName || draft.mealName || 'meal_draft', 'portion_detail_missing']
    ),
    writeIntent: 'none_until_confirmation',
    expectedExecutor: 'none',
    requiresConfirmation: false,
    warnings: loopPrevention ? ['clarification_loop_guard'] : [],
    loopPrevention,
    stopReason: loopPrevention ? 'loop_guard_portion_detail' : 'ask_portion_detail'
  };
}

function buildPendingConfirmationPlan(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const draft = createMealLifecycleDraft(src.draft || {});
  return {
    lifecycle: lifecycleEnvelope(
      ensureState(src.currentState || MEAL_CLARIFICATION_STATES.AWAITING_QUANTITY),
      MEAL_CLARIFICATION_STATES.AWAITING_CONFIRMATION
    ),
    draft,
    activeQuestion: null,
    stateOps: [{
      op: 'close_active_question',
      lifecycleId: normalizeText(src.lifecycleId) || draft.lifecycleId,
      draftRef: normalizeText(src.draftRef) || draft.draftRef,
      reason: 'draft_write_ready'
    }],
    pendingOps: [{
      op: 'create_or_update_pending_confirmation',
      lifecycleId: normalizeText(src.lifecycleId) || draft.lifecycleId,
      draftRef: normalizeText(src.draftRef) || draft.draftRef,
      draftSummary: summarizeDraftForQuestion(draft),
      pendingStatus: 'awaiting_confirmation',
      createdAt: normalizeText(src.now) || draft.updatedAt
    }],
    responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CONFIRMATION, [
      draft.displayName || draft.mealName || 'meal_draft',
      'ready_for_confirmation'
    ], {
      level: 'low',
      reasons: ['draft_write_ready']
    }),
    writeIntent: 'none_until_confirmation',
    expectedExecutor: 'meal_executor',
    requiresConfirmation: true,
    warnings: [],
    loopPrevention: false,
    stopReason: 'awaiting_confirmation'
  };
}

function detectRepeatedClarificationLoop(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const previousQuestion = isPlainObject(src.previousQuestion) ? src.previousQuestion : {};
  const nextQuestion = isPlainObject(src.nextQuestion) ? src.nextQuestion : {};
  const draft = createMealLifecycleDraft(src.draft || {});

  return Boolean(
    previousQuestion.expectedAnswerType
    && previousQuestion.expectedAnswerType === nextQuestion.expectedAnswerType
    && normalizeText(previousQuestion.reason)
    && normalizeText(previousQuestion.reason) === normalizeText(nextQuestion.reason)
    && normalizeText(previousQuestion.draftRef || previousQuestion.draftSummary && previousQuestion.draftSummary.draftRef) === draft.draftRef
    && normalizeText(nextQuestion.draftRef || nextQuestion.draftSummary && nextQuestion.draftSummary.draftRef) === draft.draftRef
  );
}

function summarizeMealLifecycleState(state) {
  const src = isPlainObject(state) ? state : {};
  const draft = src.draft ? createMealLifecycleDraft(src.draft) : null;
  return {
    lifecycleId: normalizeText(src.lifecycleId) || draft && draft.lifecycleId || null,
    draftRef: normalizeText(src.draftRef) || draft && draft.draftRef || null,
    currentState: ensureState(src.currentState || src.state),
    nextState: src.lifecycle && src.lifecycle.nextState || normalizeText(src.nextState) || null,
    missingFields: draft ? draft.missingFields.slice() : [],
    writeReady: draft ? isDraftWriteReady(draft) : false,
    hasQuantity: !!(draft && draft.quantity),
    hasPortion: !!(draft && draft.portion)
  };
}

function createFailSafeMealDecision(reason, details) {
  const src = isPlainObject(details) ? details : {};
  const currentState = ensureState(src.currentState || MEAL_CLARIFICATION_STATES.IDLE);
  const lifecycleId = normalizeText(src.lifecycleId) || normalizeText(src.draft && src.draft.lifecycleId) || 'meal_lifecycle_sandbox';
  const draftRef = normalizeText(src.draftRef) || normalizeText(src.draft && src.draft.draftRef) || 'draft_sandbox';
  return {
    lifecycle: lifecycleEnvelope(currentState, MEAL_CLARIFICATION_STATES.FAILED_SAFE),
    draft: src.draft ? createMealLifecycleDraft(src.draft) : null,
    activeQuestion: null,
    stateOps: [{
      op: 'close_active_question',
      lifecycleId,
      draftRef,
      reason: reason || 'failed_safe'
    }, {
      op: 'clear_active_lifecycle',
      lifecycleId,
      family: LIFECYCLE_FAMILY,
      reason: reason || 'failed_safe'
    }],
    pendingOps: [{
      op: 'cancel_pending_confirmation',
      lifecycleId,
      draftRef,
      reason: reason || 'failed_safe'
    }],
    responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.FAILED_SAFE, [
      reason || 'failed_safe'
    ], {
      level: 'high',
      reasons: [reason || 'failed_safe']
    }),
    writeIntent: 'no_write',
    expectedExecutor: 'none',
    requiresConfirmation: false,
    warnings: Array.isArray(src.warnings) ? src.warnings.slice(0, 8) : [reason || 'failed_safe'],
    loopPrevention: false,
    stopReason: reason || 'failed_safe'
  };
}

function normalizeEvent(event) {
  const src = isPlainObject(event) ? cloneJson(event) : {};
  if (normalizeText(src.semanticClass)) {
    return Object.assign({
      eventType: normalizeText(src.eventType) || MEAL_CLARIFICATION_EVENTS.QUANTITY_ANSWER,
      confidence: typeof src.confidence === 'number' ? src.confidence : 0.8,
      normalizedText: normalizeText(src.normalizedText) || normalizeText(src.text) || null
    }, src);
  }

  const text = normalizeText(src.text) || normalizeText(src.answerText) || '';
  const classified = classifyQuantityPortion(text);
  let eventType = MEAL_CLARIFICATION_EVENTS.NON_ANSWER;
  if (classified.semanticClass === 'cancel') eventType = MEAL_CLARIFICATION_EVENTS.CANCEL;
  else if (classified.semanticClass === 'correction') eventType = MEAL_CLARIFICATION_EVENTS.CORRECTION;
  else if (classified.semanticClass === 'confirm') eventType = MEAL_CLARIFICATION_EVENTS.CONFIRM;
  else if (ANSWERABLE_CLASSES.has(classified.semanticClass)) eventType = MEAL_CLARIFICATION_EVENTS.QUANTITY_ANSWER;
  return Object.assign({
    eventType,
    transitionId: normalizeText(src.transitionId) || null,
    normalizedText: classified.normalizedText || null
  }, classified);
}

function isExpiredFromContext(state, activeQuestion, pendingSummary, now) {
  if (state === MEAL_CLARIFICATION_STATES.EXPIRED) return true;
  const safeNow = normalizeText(now);
  const expiresAt = normalizeText(activeQuestion && activeQuestion.expiresAt)
    || normalizeText(pendingSummary && pendingSummary.expiresAt);
  if (!safeNow || !expiresAt) return false;
  return safeNow >= expiresAt;
}

function duplicateConfirmTransition(event, pendingSummary) {
  const transitionId = normalizeText(event && event.transitionId);
  const previousTransitionId = normalizeText(pendingSummary && (pendingSummary.transitionId || pendingSummary.lastTransitionId));
  if (!transitionId || !previousTransitionId) return false;
  return transitionId === previousTransitionId;
}

function validateLifecycleBindings(currentState, draft, activeQuestion, pendingSummary) {
  const identifiers = [
    normalizeText(draft && draft.lifecycleId),
    normalizeText(activeQuestion && activeQuestion.lifecycleId),
    normalizeText(pendingSummary && pendingSummary.lifecycleId)
  ].filter(Boolean);
  const uniqueLifecycleIds = new Set(identifiers);
  if (uniqueLifecycleIds.size > 1) {
    return createFailSafeMealDecision('lifecycle_id_mismatch', {
      currentState,
      draft,
      warnings: ['lifecycle_id_mismatch']
    });
  }

  const draftRefs = [
    normalizeText(draft && draft.draftRef),
    normalizeText(activeQuestion && activeQuestion.draftRef),
    normalizeText(pendingSummary && pendingSummary.draftRef)
  ].filter(Boolean);
  const uniqueDraftRefs = new Set(draftRefs);
  if (uniqueDraftRefs.size > 1) {
    return createFailSafeMealDecision('draft_ref_mismatch', {
      currentState,
      draft,
      warnings: ['draft_ref_mismatch']
    });
  }

  if (!draft && currentState !== MEAL_CLARIFICATION_STATES.IDLE) {
    return createFailSafeMealDecision('missing_draft_context', {
      currentState,
      warnings: ['missing_draft_context']
    });
  }

  return null;
}

function planMealClarificationTransition(fields) {
  const src = isPlainObject(fields) ? cloneJson(fields) : {};
  const currentState = ensureState(src.currentState);
  const draft = src.draft ? createMealLifecycleDraft(src.draft) : null;
  const activeQuestion = isPlainObject(src.activeQuestion) ? cloneJson(src.activeQuestion) : null;
  const pendingSummary = isPlainObject(src.pendingSummary) ? cloneJson(src.pendingSummary) : null;
  const event = normalizeEvent(src.event);
  const failSafe = validateLifecycleBindings(currentState, draft, activeQuestion, pendingSummary);

  if (failSafe) return failSafe;

  if (isExpiredFromContext(currentState, activeQuestion, pendingSummary, src.now)) {
    return {
      lifecycle: lifecycleEnvelope(currentState, MEAL_CLARIFICATION_STATES.EXPIRED),
      draft,
      activeQuestion: null,
      stateOps: [{
        op: 'close_active_question',
        lifecycleId: draft && draft.lifecycleId || pendingSummary && pendingSummary.lifecycleId || 'meal_lifecycle_sandbox',
        draftRef: draft && draft.draftRef || pendingSummary && pendingSummary.draftRef || 'draft_sandbox',
        reason: 'expired_clarification'
      }],
      pendingOps: [{
        op: 'cancel_pending_confirmation',
        lifecycleId: draft && draft.lifecycleId || pendingSummary && pendingSummary.lifecycleId || 'meal_lifecycle_sandbox',
        draftRef: draft && draft.draftRef || pendingSummary && pendingSummary.draftRef || 'draft_sandbox',
        reason: 'expired_clarification'
      }],
      responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.EXPIRED_CLARIFICATION, [
        'expired_clarification'
      ], {
        level: 'medium',
        reasons: ['expired_clarification']
      }),
      writeIntent: 'no_write',
      expectedExecutor: 'none',
      requiresConfirmation: false,
      warnings: ['expired_clarification'],
      loopPrevention: false,
      stopReason: 'expired_clarification'
    };
  }

  if (event.semanticClass === 'cancel') {
    return {
      lifecycle: lifecycleEnvelope(currentState, MEAL_CLARIFICATION_STATES.LOCALLY_CANCELLED),
      draft,
      activeQuestion: null,
      stateOps: [{
        op: 'close_active_question',
        lifecycleId: draft && draft.lifecycleId || 'meal_lifecycle_sandbox',
        draftRef: draft && draft.draftRef || 'draft_sandbox',
        reason: 'local_cancel'
      }],
      pendingOps: [{
        op: 'cancel_pending_confirmation',
        lifecycleId: draft && draft.lifecycleId || 'meal_lifecycle_sandbox',
        draftRef: draft && draft.draftRef || 'draft_sandbox',
        reason: 'local_cancel'
      }],
      responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.LOCAL_CANCEL, [
        'local_cancel'
      ], {
        level: 'low',
        reasons: ['local_cancel']
      }),
      writeIntent: 'no_write',
      expectedExecutor: 'none',
      requiresConfirmation: false,
      warnings: [],
      loopPrevention: false,
      stopReason: 'local_cancel'
    };
  }

  if (event.semanticClass === 'correction') {
    return {
      lifecycle: lifecycleEnvelope(currentState, MEAL_CLARIFICATION_STATES.CORRECTION_REQUESTED),
      draft,
      activeQuestion: Object.assign({}, questionDescriptor({
        lifecycleId: draft && draft.lifecycleId,
        draftRef: draft && draft.draftRef,
        reason: 'correction_requested',
        family: MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CORRECTION_DETAIL
      }), {
        draftSummary: draft ? summarizeDraftForQuestion(draft) : null
      }),
      stateOps: [{
        op: 'open_active_question',
        lifecycleId: draft && draft.lifecycleId || 'meal_lifecycle_sandbox',
        draftRef: draft && draft.draftRef || 'draft_sandbox',
        expectedAnswerType: 'quantity',
        questionType: 'meal_quantity_clarification',
        reason: 'correction_requested'
      }],
      pendingOps: [],
      responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CORRECTION_DETAIL, [
        'correction_requested'
      ]),
      writeIntent: 'no_write',
      expectedExecutor: 'none',
      requiresConfirmation: false,
      warnings: [],
      loopPrevention: false,
      stopReason: 'correction_requested'
    };
  }

  if (event.semanticClass === 'confirm') {
    if (currentState === MEAL_CLARIFICATION_STATES.CONFIRMED_WRITE_PENDING
        || currentState === MEAL_CLARIFICATION_STATES.WRITTEN
        || duplicateConfirmTransition(event, pendingSummary)) {
      return {
        lifecycle: lifecycleEnvelope(currentState, currentState === MEAL_CLARIFICATION_STATES.WRITTEN
          ? MEAL_CLARIFICATION_STATES.WRITTEN
          : MEAL_CLARIFICATION_STATES.CONFIRMED_WRITE_PENDING),
        draft,
        activeQuestion: null,
        stateOps: [],
        pendingOps: [{
          op: 'idempotency_guard_noop',
          lifecycleId: draft && draft.lifecycleId || pendingSummary && pendingSummary.lifecycleId || 'meal_lifecycle_sandbox',
          draftRef: draft && draft.draftRef || pendingSummary && pendingSummary.draftRef || 'draft_sandbox',
          reason: 'duplicate_transition'
        }],
        responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.IDEMPOTENT_ACK, [
          'already_confirmed'
        ]),
        writeIntent: 'no_write',
        expectedExecutor: 'none',
        requiresConfirmation: false,
        warnings: ['duplicate_transition', 'idempotency_guard'],
        loopPrevention: false,
        stopReason: 'duplicate_confirm'
      };
    }

    if (currentState !== MEAL_CLARIFICATION_STATES.AWAITING_CONFIRMATION || !draft || !isDraftWriteReady(draft)) {
      return createFailSafeMealDecision('confirm_without_write_ready_draft', {
        currentState,
        draft,
        warnings: ['confirm_without_write_ready_draft']
      });
    }

    return {
      lifecycle: lifecycleEnvelope(currentState, MEAL_CLARIFICATION_STATES.CONFIRMED_WRITE_PENDING),
      draft,
      activeQuestion: null,
      stateOps: [{
        op: 'close_active_question',
        lifecycleId: draft.lifecycleId,
        draftRef: draft.draftRef,
        reason: 'confirmed_write_pending'
      }],
      pendingOps: [{
        op: 'mark_pending_confirmation_confirmed',
        lifecycleId: draft.lifecycleId,
        draftRef: draft.draftRef,
        transitionId: event.transitionId || null,
        reason: 'confirmed_write_pending'
      }],
      responsePlan: buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CONFIRMATION, [
        'confirmed_write_pending'
      ], {
        level: 'low',
        reasons: ['confirmed_write_pending']
      }),
      writeIntent: 'write_after_confirmation',
      expectedExecutor: 'meal_executor',
      requiresConfirmation: false,
      warnings: [],
      loopPrevention: false,
      stopReason: 'confirmed_write_pending'
    };
  }

  if (!draft && currentState === MEAL_CLARIFICATION_STATES.IDLE) {
    return createFailSafeMealDecision('missing_draft_context', {
      currentState,
      warnings: ['missing_draft_context']
    });
  }

  if (currentState === MEAL_CLARIFICATION_STATES.IDLE
      || currentState === MEAL_CLARIFICATION_STATES.MEAL_DRAFT_CREATED) {
    if (!draft) {
      return createFailSafeMealDecision('missing_draft_context', {
        currentState,
        warnings: ['missing_draft_context']
      });
    }
    if (isDraftWriteReady(draft)) {
      return buildPendingConfirmationPlan({
        lifecycleId: draft.lifecycleId,
        draftRef: draft.draftRef,
        draft,
        now: src.now,
        currentState
      });
    }
    if (draft.missingFields.includes('portion_detail')) {
      return buildPortionDetailQuestionPlan({
        lifecycleId: draft.lifecycleId,
        draftRef: draft.draftRef,
        draft,
        now: src.now,
        currentState,
        previousQuestion: activeQuestion
      });
    }
    return openQuantityQuestionPlan({
      lifecycleId: draft.lifecycleId,
      draftRef: draft.draftRef,
      draft,
      now: src.now,
      currentState
    });
  }

  if ((currentState === MEAL_CLARIFICATION_STATES.AWAITING_QUANTITY
      || currentState === MEAL_CLARIFICATION_STATES.AWAITING_PORTION_DETAIL)
      && ANSWERABLE_CLASSES.has(event.semanticClass)) {
    const updatedDraft = applyQuantityAnswerToDraft({
      draft,
      quantityResult: Object.assign({}, event, {
        observedAt: normalizeText(src.now) || draft.updatedAt
      })
    });
    if (isDraftWriteReady(updatedDraft)) {
      return buildPendingConfirmationPlan({
        lifecycleId: updatedDraft.lifecycleId,
        draftRef: updatedDraft.draftRef,
        draft: updatedDraft,
        now: src.now,
        currentState
      });
    }
    if (updatedDraft.missingFields.includes('portion_detail')) {
      return buildPortionDetailQuestionPlan({
        lifecycleId: updatedDraft.lifecycleId,
        draftRef: updatedDraft.draftRef,
        draft: updatedDraft,
        now: src.now,
        currentState,
        previousQuestion: activeQuestion
      });
    }
    const reopen = openQuantityQuestionPlan({
      lifecycleId: updatedDraft.lifecycleId,
      draftRef: updatedDraft.draftRef,
      draft: updatedDraft,
      now: src.now,
      currentState
    });
    const repeated = detectRepeatedClarificationLoop({
      previousQuestion: activeQuestion,
      nextQuestion: reopen.activeQuestion,
      draft: updatedDraft
    });
    return Object.assign({}, reopen, {
      draft: updatedDraft,
      responsePlan: repeated
        ? buildResponsePlan(MEAL_CLARIFICATION_RESPONSE_FAMILIES.CLARIFY_QUANTITY, [
          updatedDraft.displayName || updatedDraft.mealName || 'meal_draft',
          'clarify_quantity'
        ])
        : reopen.responsePlan,
      warnings: repeated ? ['clarification_loop_guard'] : reopen.warnings,
      loopPrevention: repeated,
      stopReason: repeated ? 'clarify_quantity_loop_guard' : reopen.stopReason
    });
  }

  if (currentState === MEAL_CLARIFICATION_STATES.AWAITING_CONFIRMATION && ANSWERABLE_CLASSES.has(event.semanticClass)) {
    const updatedDraft = applyQuantityAnswerToDraft({
      draft,
      quantityResult: Object.assign({}, event, {
        observedAt: normalizeText(src.now) || draft.updatedAt
      })
    });
    return buildPendingConfirmationPlan({
      lifecycleId: updatedDraft.lifecycleId,
      draftRef: updatedDraft.draftRef,
      draft: updatedDraft,
      now: src.now,
      currentState
    });
  }

  return {
    lifecycle: lifecycleEnvelope(currentState, currentState),
    draft,
    activeQuestion: activeQuestion ? cloneJson(activeQuestion) : null,
    stateOps: [],
    pendingOps: [],
    responsePlan: buildResponsePlan(
      currentState === MEAL_CLARIFICATION_STATES.AWAITING_PORTION_DETAIL
        ? MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_PORTION_DETAIL
        : MEAL_CLARIFICATION_RESPONSE_FAMILIES.CLARIFY_QUANTITY,
      ['no_transition_applied']
    ),
    writeIntent: 'no_write',
    expectedExecutor: 'none',
    requiresConfirmation: currentState === MEAL_CLARIFICATION_STATES.AWAITING_CONFIRMATION,
    warnings: ['no_transition_applied'],
    loopPrevention: false,
    stopReason: 'no_transition_applied'
  };
}

function isValidMealClarificationState(state) {
  return STATE_SET.has(state);
}

module.exports = {
  LIFECYCLE_FAMILY,
  MEAL_CLARIFICATION_STATES,
  MEAL_CLARIFICATION_EVENTS,
  MEAL_CLARIFICATION_RESPONSE_FAMILIES,
  isValidMealClarificationState,
  createMealLifecycleDraft,
  detectMissingMealFields,
  openQuantityQuestionPlan,
  applyQuantityAnswerToDraft,
  isDraftWriteReady,
  buildPendingConfirmationPlan,
  planMealClarificationTransition,
  summarizeMealLifecycleState,
  detectRepeatedClarificationLoop,
  createFailSafeMealDecision
};
