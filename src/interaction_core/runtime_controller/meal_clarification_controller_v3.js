'use strict';

const {
  classifyQuantityPortion,
  stripLeadingQuantityPhrase
} = require('../normalizers/quantity_portion_normalizer');

const CONTROLLER_NAME = 'meal_clarification_controller_v3';
const CONTROLLER_ENV_KEY = 'VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE';
const CONTROLLER_MODES = Object.freeze({
  OFF: 'off',
  TAKEOVER: 'takeover'
});
const EXPLICIT_QUANTITY_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity'
]);
const QUANTITY_LIKE_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity',
  'ambiguous_quantity'
]);
const MEAL_CLARIFICATION_QUESTION_TYPES = new Set([
  'meal_quantity_clarification',
  'meal_clarification'
]);
const FORBIDDEN_LEGACY_MEAL_CLARIFICATION_SNIPPETS = Object.freeze([
  'Bunu kaydedebilmem için porsiyonu',
  'porsiyonu biraz daha net',
  'Ne 2 tane',
  'Ne 2 adet',
  'Ne yemek istiyorsunuz?',
  'Neyden 2 tane'
]);
const MEAL_VERB_RE = /\b(yedim|yedin|yediniz|yiyoruz|yiyorum|yedik|yiyecegim|yiyeceğim|ictim|içtim|iciyorum|içiyorum)\b/gi;
const LEADING_CONTEXT_RE = /^(bug[uü]n|az once|az önce|sabah|ogle|öğle|aksam|akşam|ara ogun|ara öğün)\s+/i;
const LETTER_RE = /[A-Za-zÇĞİÖŞÜçğıöşü]/;

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function cleanupMealIdentityText(value) {
  const text = normalizeText(value);
  if (!text) return null;
  return normalizeText(stripLeadingQuantityPhrase(text) || text);
}

function normalizeMode(value) {
  const mode = normalizeText(value);
  if (!mode) return null;
  return mode === CONTROLLER_MODES.TAKEOVER ? CONTROLLER_MODES.TAKEOVER : null;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeNowMs(now) {
  const ts = new Date(now || Date.now()).getTime();
  return Number.isFinite(ts) ? ts : Date.now();
}

function isExpired(question, now) {
  if (!question || !question.expiresAt) return false;
  return normalizeNowMs(question.expiresAt) <= normalizeNowMs(now);
}

function getInputText(context) {
  return normalizeText(
    context && (
      context.inputText
      || context.transcribedText
      || context.text
    )
  ) || '';
}

function buildDisplayQuantity(value, unit, displayText) {
  const safeDisplayText = normalizeText(displayText);
  if (safeDisplayText) return safeDisplayText;
  const numericValue = value == null || value === '' ? NaN : Number(value);
  const safeUnit = normalizeText(unit);
  if (!Number.isFinite(numericValue) && !safeUnit) return null;
  if (!Number.isFinite(numericValue)) return safeUnit;
  if (!safeUnit) return String(numericValue);
  return `${numericValue} ${safeUnit}`;
}

function createQuantitySummary(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const rawValue = Object.prototype.hasOwnProperty.call(src, 'value') ? src.value : null;
  const value = rawValue == null || rawValue === '' ? NaN : Number(rawValue);
  const unit = normalizeText(src.unit);
  const displayText = buildDisplayQuantity(
    Number.isFinite(value) ? value : null,
    unit,
    src.displayText
  );
  return {
    hasQuantity: Number.isFinite(value) || !!displayText,
    semanticClass: normalizeText(src.semanticClass),
    value: Number.isFinite(value) ? value : null,
    unit,
    displayText,
    confidence: typeof src.confidence === 'number' ? src.confidence : null,
    requiresFollowup: src.requiresFollowup === true,
    followupReason: normalizeText(src.followupReason),
    approximate: src.approximate === true || normalizeText(src.semanticClass) === 'approximate_quantity',
    sourceField: normalizeText(src.sourceField)
  };
}

function createQuantitySummaryFromClassification(classification, sourceField) {
  const src = classification && typeof classification === 'object' ? classification : {};
  return createQuantitySummary({
    semanticClass: src.semanticClass,
    value: src.normalizedValue,
    unit: src.normalizedUnit,
    displayText: src.displayText,
    confidence: src.confidence,
    requiresFollowup: src.requiresFollowup,
    followupReason: src.followupReason,
    approximate: src.semanticClass === 'approximate_quantity',
    sourceField
  });
}

function summarizeQuantityText(value, sourceField) {
  const text = normalizeText(value);
  if (!text) return null;
  const classification = classifyQuantityPortion(text);
  const semanticClass = normalizeText(classification && classification.semanticClass);
  if (!QUANTITY_LIKE_CLASSES.has(semanticClass)) return null;
  return createQuantitySummaryFromClassification(classification, sourceField);
}

function getActiveQuestion(context) {
  const ctx = context && typeof context === 'object' ? context : {};
  if (ctx.activeQuestion && typeof ctx.activeQuestion === 'object') {
    return ctx.activeQuestion;
  }
  if (ctx.sessionStateSummary && ctx.sessionStateSummary.activeQuestion && typeof ctx.sessionStateSummary.activeQuestion === 'object') {
    return ctx.sessionStateSummary.activeQuestion;
  }
  return null;
}

function getMealDraftFromQuestion(question) {
  const src = question && typeof question === 'object' ? question : {};
  if (src.mealDraft && typeof src.mealDraft === 'object') return src.mealDraft;
  if (src.draft && typeof src.draft === 'object') return src.draft;
  return null;
}

function getPrimaryDraftItem(draft) {
  return Array.isArray(draft && draft.items) && draft.items[0] && typeof draft.items[0] === 'object'
    ? draft.items[0]
    : null;
}

function summarizeMealIdentityFromDraft(draft) {
  const safeDraft = draft && typeof draft === 'object' ? draft : {};
  const item = getPrimaryDraftItem(safeDraft) || {};
  const nestedCandidates = [
    ['mealName', safeDraft.mealName],
    ['displayName', safeDraft.displayName],
    ['name', safeDraft.name],
    ['item.name', item.name],
    ['item.displayName', item.displayName],
    ['item.label', item.label],
    ['semantic.mealName', safeDraft.semantic && safeDraft.semantic.mealName],
    ['semantic.displayName', safeDraft.semantic && safeDraft.semantic.displayName],
    ['raw.semantic.mealName', safeDraft.raw && safeDraft.raw.semantic && safeDraft.raw.semantic.mealName],
    ['raw.semantic.displayName', safeDraft.raw && safeDraft.raw.semantic && safeDraft.raw.semantic.displayName]
  ];

  for (const candidate of nestedCandidates) {
    const mealName = cleanupMealIdentityText(candidate[1]);
    if (!mealName) continue;
    const displayName = cleanupMealIdentityText(
      safeDraft.displayName
      || item.displayName
      || item.label
      || mealName
    ) || mealName;
    return {
      hasIdentity: true,
      mealName,
      displayName,
      sourceField: candidate[0]
    };
  }

  return {
    hasIdentity: false,
    mealName: null,
    displayName: null,
    sourceField: null
  };
}

function summarizeQuantityFromDraft(draft) {
  const safeDraft = draft && typeof draft === 'object' ? draft : {};
  const item = getPrimaryDraftItem(safeDraft) || {};
  const objectQuantity = safeDraft.quantity && typeof safeDraft.quantity === 'object'
    ? createQuantitySummary(Object.assign({}, safeDraft.quantity, { sourceField: 'quantity' }))
    : null;
  if (objectQuantity && objectQuantity.hasQuantity) return objectQuantity;

  const portionQuantity = safeDraft.portion && typeof safeDraft.portion === 'object'
    ? createQuantitySummary(Object.assign({}, safeDraft.portion, { sourceField: 'portion' }))
    : summarizeQuantityText(safeDraft.portion, 'portion');
  if (portionQuantity && portionQuantity.hasQuantity) return portionQuantity;

  const itemQuantity = createQuantitySummary({
    semanticClass: null,
    value: item.quantity != null ? item.quantity : item.amount,
    unit: item.unit,
    displayText: item.displayQuantity || item.amountText,
    sourceField: item.quantity != null ? 'items[0].quantity' : 'items[0].amount'
  });
  if (itemQuantity.hasQuantity) return itemQuantity;

  const itemAmountText = summarizeQuantityText(item.amountText || item.displayQuantity, 'items[0].amountText');
  if (itemAmountText && itemAmountText.hasQuantity) return itemAmountText;

  return {
    hasQuantity: false,
    semanticClass: null,
    value: null,
    unit: null,
    displayText: null,
    confidence: null,
    requiresFollowup: false,
    followupReason: null,
    approximate: false,
    sourceField: null
  };
}

function mergeMealIdentityIntoDraft(draft, mealIdentity) {
  const nextDraft = draft && typeof draft === 'object' ? cloneJson(draft) : {};
  const currentIdentity = summarizeMealIdentityFromDraft(nextDraft);
  const source = typeof mealIdentity === 'string'
    ? { mealName: mealIdentity, displayName: mealIdentity }
    : mealIdentity && typeof mealIdentity === 'object'
      ? mealIdentity
      : {};
  const mealName = cleanupMealIdentityText(
    source.mealName || source.displayName || source.name || currentIdentity.mealName
  );
  if (!mealName) return nextDraft;

  const displayName = cleanupMealIdentityText(
    source.displayName
    || source.label
    || currentIdentity.displayName
    || mealName
  ) || mealName;

  const nextItem = Object.assign({}, getPrimaryDraftItem(nextDraft) || {});
  nextItem.name = mealName;
  nextItem.displayName = displayName;
  nextItem.label = normalizeText(nextItem.label) || displayName;
  nextDraft.items = Array.isArray(nextDraft.items) && nextDraft.items.length
    ? nextDraft.items.slice()
    : [];
  if (nextDraft.items.length) nextDraft.items[0] = nextItem;
  else nextDraft.items.push(nextItem);

  nextDraft.mealName = mealName;
  nextDraft.displayName = displayName;
  if (!normalizeText(nextDraft.name)) nextDraft.name = mealName;
  if (!normalizeText(nextDraft.summary)) nextDraft.summary = displayName;
  return nextDraft;
}

function mergeQuantityIntoDraft(draft, quantitySummary) {
  const nextDraft = draft && typeof draft === 'object' ? cloneJson(draft) : {};
  const source = quantitySummary && typeof quantitySummary === 'object'
    ? quantitySummary
    : {};
  const normalizedQuantity = createQuantitySummary(source);
  if (!normalizedQuantity.hasQuantity) return nextDraft;

  const nextItem = Object.assign({}, getPrimaryDraftItem(nextDraft) || {});
  const displayText = buildDisplayQuantity(
    normalizedQuantity.value,
    normalizedQuantity.unit,
    normalizedQuantity.displayText
  );

  nextDraft.quantity = {
    semanticClass: normalizedQuantity.semanticClass,
    value: normalizedQuantity.value,
    unit: normalizedQuantity.unit,
    displayText,
    confidence: normalizedQuantity.confidence,
    requiresFollowup: normalizedQuantity.requiresFollowup,
    followupReason: normalizedQuantity.followupReason,
    approximate: normalizedQuantity.approximate
  };
  nextDraft.portion = displayText || nextDraft.portion || null;

  if (normalizedQuantity.value != null) nextItem.quantity = normalizedQuantity.value;
  if (normalizedQuantity.unit) nextItem.unit = normalizedQuantity.unit === 'gram' ? 'g' : normalizedQuantity.unit;
  if (displayText) {
    nextItem.amountText = displayText;
    nextItem.displayQuantity = displayText;
  }

  nextDraft.items = Array.isArray(nextDraft.items) && nextDraft.items.length
    ? nextDraft.items.slice()
    : [];
  if (nextDraft.items.length) nextDraft.items[0] = nextItem;
  else nextDraft.items.push(nextItem);
  return nextDraft;
}

function summarizeMealClarificationDraftState(draft) {
  let nextDraft = draft && typeof draft === 'object' ? cloneJson(draft) : {};
  const mealIdentity = summarizeMealIdentityFromDraft(nextDraft);
  if (mealIdentity.hasIdentity) {
    nextDraft = mergeMealIdentityIntoDraft(nextDraft, mealIdentity);
  }
  const quantity = summarizeQuantityFromDraft(nextDraft);
  if (quantity.hasQuantity) {
    nextDraft = mergeQuantityIntoDraft(nextDraft, quantity);
  }

  const finalizedIdentity = summarizeMealIdentityFromDraft(nextDraft);
  const finalizedQuantity = summarizeQuantityFromDraft(nextDraft);
  const missingFields = [];
  if (!finalizedIdentity.hasIdentity) missingFields.push('meal_identity');
  if (!finalizedQuantity.hasQuantity || finalizedQuantity.requiresFollowup) missingFields.push('quantity');

  nextDraft.missingFields = missingFields;
  nextDraft.clarificationStep = missingFields[0] || 'confirmation';
  if (finalizedIdentity.hasIdentity) {
    nextDraft.mealName = finalizedIdentity.mealName;
    nextDraft.displayName = finalizedIdentity.displayName;
  }

  return {
    draft: nextDraft,
    mealIdentity: finalizedIdentity,
    quantity: finalizedQuantity,
    missingFields,
    needsMealIdentity: missingFields.includes('meal_identity'),
    needsQuantity: missingFields.includes('quantity'),
    readyForConfirmation: missingFields.length === 0
  };
}

function extractMealIdentityFromText(value) {
  const rawText = normalizeText(value);
  if (!rawText) return null;

  const normalized = rawText
    .replace(LEADING_CONTEXT_RE, '')
    .replace(MEAL_VERB_RE, ' ')
    .replace(/[?.,!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const compact = normalizeText(normalized || rawText.replace(/[?.,!]+$/g, '').trim());
  const mealName = cleanupMealIdentityText(compact);
  if (!mealName || !LETTER_RE.test(mealName)) return null;
  return {
    mealName,
    displayName: mealName
  };
}

function summarizePending(context) {
  const activePending = context && context.activePending && typeof context.activePending === 'object'
    ? context.activePending
    : null;
  const activeQuestion = getActiveQuestion(context);
  const correlatedPendingId = normalizeText(
    activeQuestion
    && activeQuestion.correlation
    && activeQuestion.correlation.pendingId
  );
  if (!activePending) {
    return {
      hasCompatiblePending: false,
      correlatedPendingId,
      pendingId: null,
      pendingType: null
    };
  }

  return {
    hasCompatiblePending: activePending.type === 'meal_log_confirmation'
      && (!correlatedPendingId || correlatedPendingId === normalizeText(activePending.pendingId)),
    correlatedPendingId,
    pendingId: normalizeText(activePending.pendingId),
    pendingType: normalizeText(activePending.type)
  };
}

function getMealClarificationControllerV3Mode(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const explicitOptionMode = normalizeMode(
    opts.mealClarificationControllerV3Mode
    || opts.controllerV3Mode
  );
  if (explicitOptionMode) return explicitOptionMode;

  const scopedMode = normalizeMode(opts.mode);
  if (scopedMode) {
    const scope = normalizeText(opts.modeScope || opts.controller || opts.controllerName);
    if (scope === CONTROLLER_NAME) {
      return scopedMode;
    }
  }

  const envMode = normalizeMode(process.env[CONTROLLER_ENV_KEY]);
  if (envMode) return envMode;
  return CONTROLLER_MODES.OFF;
}

function hasActiveMealQuantityLifecycle(context) {
  const ctx = context && typeof context === 'object' ? context : {};
  const activeQuestion = getActiveQuestion(ctx);
  if (!activeQuestion) return false;
  if (isExpired(activeQuestion, ctx.now)) return false;

  const pendingSummary = summarizePending(ctx);
  if (pendingSummary.correlatedPendingId && !pendingSummary.hasCompatiblePending) return false;
  if (ctx.activePending && !pendingSummary.hasCompatiblePending) return false;

  const draft = getMealDraftFromQuestion(activeQuestion);
  if (!draft) return false;

  const type = normalizeText(activeQuestion.type);
  const expectedAnswerType = normalizeText(activeQuestion.expectedAnswerType);
  const hasCompatibleType = MEAL_CLARIFICATION_QUESTION_TYPES.has(type);
  const hasCompatibleExpectation = expectedAnswerType === 'quantity' || expectedAnswerType === 'meal_detail';
  if (!hasCompatibleType && !hasCompatibleExpectation) return false;

  if (ctx.inputType === 'image' || ctx.inputType === 'photo') return false;
  return true;
}

function canUseMealClarificationControllerV3(context, options) {
  const controllerMode = getMealClarificationControllerV3Mode(options);
  if (controllerMode !== CONTROLLER_MODES.TAKEOVER) return false;
  return hasActiveMealQuantityLifecycle(context);
}

function buildLifecycleDraft(activeQuestion, classification, inputText) {
  const question = activeQuestion && typeof activeQuestion === 'object' ? activeQuestion : {};
  const baseDraft = getMealDraftFromQuestion(question) || {};
  const baseDraftState = summarizeMealClarificationDraftState(baseDraft);
  let nextDraft = cloneJson(baseDraftState.draft);

  if (EXPLICIT_QUANTITY_CLASSES.has(normalizeText(classification && classification.semanticClass))) {
    nextDraft = mergeQuantityIntoDraft(
      nextDraft,
      createQuantitySummaryFromClassification(classification, 'input')
    );
  }

  const inputMealIdentity = extractMealIdentityFromText(inputText);
  if (inputMealIdentity && baseDraftState.needsMealIdentity) {
    nextDraft = mergeMealIdentityIntoDraft(nextDraft, inputMealIdentity);
  }

  const draftState = summarizeMealClarificationDraftState(nextDraft);
  const draftRef = normalizeText(
    baseDraft.draftRef
    || baseDraft.draftId
    || question.draftRef
  );
  const lifecycleId = normalizeText(
    baseDraft.lifecycleId
    || question.lifecycleId
    || question.lifecycle && question.lifecycle.lifecycleId
  );

  draftState.draft.draftRef = draftRef;
  draftState.draft.draftId = draftRef || draftState.draft.draftId || null;
  draftState.draft.lifecycleId = lifecycleId || draftState.draft.lifecycleId || null;
  return draftState;
}

function buildRepairContextQuantitySummary(repairContext) {
  const src = repairContext && typeof repairContext === 'object'
    ? repairContext.previousQuantity
    : null;
  if (!src || typeof src !== 'object') return null;
  const summary = createQuantitySummary(src);
  return summary.hasQuantity ? summary : null;
}

function buildAssumptionRepairQuantityDraftState(context, activeQuestion, classification) {
  const ctx = context && typeof context === 'object' ? context : {};
  const pendingDraft = ctx.activePending && ctx.activePending.mealDraft && typeof ctx.activePending.mealDraft === 'object'
    ? ctx.activePending.mealDraft
    : null;
  const repairContext = pendingDraft && pendingDraft.repairContext && typeof pendingDraft.repairContext === 'object'
    ? pendingDraft.repairContext
    : null;
  if (!repairContext || repairContext.allowBareNumericCount !== true) return null;
  if (normalizeText(classification && classification.semanticClass) !== 'ambiguous_quantity') return null;
  if (!Number.isFinite(Number(classification && classification.normalizedValue))) return null;

  const questionDraft = getMealDraftFromQuestion(activeQuestion) || {};
  const currentDraftState = summarizeMealClarificationDraftState(questionDraft);
  if (!currentDraftState.needsQuantity) return null;
  if (currentDraftState.quantity && currentDraftState.quantity.hasQuantity) return null;

  const previousQuantity = buildRepairContextQuantitySummary(repairContext);
  const normalizedValue = Number(classification.normalizedValue);
  const normalizedUnit = normalizeText(
    classification.normalizedUnit
    || previousQuantity && previousQuantity.unit
    || 'adet'
  ) || 'adet';
  const displayText = buildDisplayQuantity(
    normalizedValue,
    normalizedUnit,
    classification.normalizedUnit ? classification.displayText : `${normalizedValue} ${normalizedUnit}`
  );

  const nextDraft = mergeQuantityIntoDraft(questionDraft, {
    semanticClass: 'count_quantity',
    value: normalizedValue,
    unit: normalizedUnit,
    displayText,
    confidence: typeof classification.confidence === 'number' ? classification.confidence : 0.82,
    requiresFollowup: false,
    followupReason: null,
    approximate: false,
    sourceField: 'repair_context'
  });
  return summarizeMealClarificationDraftState(nextDraft);
}

function buildBoundedQuestionText(activeQuestion, draftState, semanticClass) {
  const question = activeQuestion && typeof activeQuestion === 'object' ? activeQuestion : {};
  const state = draftState && typeof draftState === 'object'
    ? draftState
    : summarizeMealClarificationDraftState(getMealDraftFromQuestion(question) || {});
  const mealName = normalizeText(
    state.mealIdentity && (state.mealIdentity.displayName || state.mealIdentity.mealName)
  );
  const quantityText = normalizeText(state.quantity && state.quantity.displayText);

  if (state.needsMealIdentity) {
    if (quantityText) {
      return `Hangi yemeği ${quantityText} olarak kaydedeyim?`;
    }
    return 'Hangi yemeği kaydetmek istiyorsunuz?';
  }

  if (semanticClass === 'ambiguous_quantity') {
    return mealName
      ? `${mealName} için miktarı ve birimi birlikte yazar mısınız? Örnek: "2 adet", "1 kase" veya "120 gram".`
      : 'Miktarı ve birimi birlikte yazar mısınız? Örnek: "2 adet", "1 kase" veya "120 gram".';
  }
  if (semanticClass === 'confirm') {
    return mealName
      ? `${mealName} için önce miktarı netleştirelim. Örnek: "2 adet", "1 kase" veya "120 gram".`
      : 'Önce miktarı netleştirelim. Örnek: "2 adet", "1 kase" veya "120 gram".';
  }
  if (semanticClass === 'correction') {
    return 'Düzeltmeyi öğün adı ve miktarla birlikte tek mesajda yazar mısınız? Örnek: "2 adet tavuk dürüm değil 1 adet et dürüm".';
  }
  if (mealName) {
    return `${mealName} için miktarı yazar mısınız? Örnek: "2 adet", "1 kase" veya "120 gram".`;
  }
  return normalizeText(question.questionText)
    || 'Öğün adını ve miktarı birlikte yazar mısınız? Örnek: "2 adet dürüm" veya "1 kase çorba".';
}

function createBaseResult(context, options) {
  return {
    controllerMode: getMealClarificationControllerV3Mode(options),
    activeLifecycle: hasActiveMealQuantityLifecycle(context),
    handled: false,
    semanticClass: null,
    outcome: 'skipped',
    blockedLegacyLoop: false,
    warnings: []
  };
}

function handleMealClarificationControllerV3(context, options) {
  const result = createBaseResult(context, options);
  if (result.controllerMode !== CONTROLLER_MODES.TAKEOVER) {
    return result;
  }
  if (!result.activeLifecycle) {
    result.warnings.push('inactive_or_ineligible_lifecycle');
    return result;
  }

  const ctx = context && typeof context === 'object' ? context : {};
  const activeQuestion = getActiveQuestion(ctx);
  const classification = classifyQuantityPortion(getInputText(ctx));
  const semanticClass = normalizeText(classification && classification.semanticClass) || 'non_answer';
  const pendingSummary = summarizePending(ctx);
  const currentDraftState = summarizeMealClarificationDraftState(getMealDraftFromQuestion(activeQuestion) || {});

  result.semanticClass = semanticClass;
  result.blockedLegacyLoop = true;
  result.classification = cloneJson(classification);

  // A zero portion can otherwise inherit the seed draft's positive calorie estimate.
  if (EXPLICIT_QUANTITY_CLASSES.has(semanticClass)
      && Number.isFinite(classification.normalizedValue)
      && classification.normalizedValue <= 0) {
    result.handled = true;
    result.outcome = 'bounded_followup';
    result.applyPlan = {
      kind: 'bounded_followup',
      questionText: buildBoundedQuestionText(activeQuestion, currentDraftState, 'ambiguous_quantity')
    };
    return result;
  }

  const repairedAssumptionDraftState = buildAssumptionRepairQuantityDraftState(ctx, activeQuestion, classification);
  const mergedDraftState = repairedAssumptionDraftState || buildLifecycleDraft(activeQuestion, classification, getInputText(ctx));
  const inputMealIdentity = extractMealIdentityFromText(getInputText(ctx));
  const expectedAnswerType = normalizeText(activeQuestion && activeQuestion.expectedAnswerType);

  if (repairedAssumptionDraftState) {
    result.handled = true;
    result.applyPlan = {
      kind: 'merge_slots',
      draft: repairedAssumptionDraftState.draft,
      pendingId: pendingSummary.pendingId,
      questionText: buildBoundedQuestionText(activeQuestion, repairedAssumptionDraftState, 'count_quantity')
    };
    return result;
  }

  if (EXPLICIT_QUANTITY_CLASSES.has(semanticClass)) {
    result.handled = true;
    result.applyPlan = {
      kind: 'merge_slots',
      draft: mergedDraftState.draft,
      pendingId: pendingSummary.pendingId,
      questionText: buildBoundedQuestionText(activeQuestion, mergedDraftState, semanticClass)
    };
    return result;
  }

  if (inputMealIdentity && (currentDraftState.needsMealIdentity || expectedAnswerType === 'meal_detail')) {
    result.handled = true;
    result.applyPlan = {
      kind: 'merge_slots',
      draft: mergedDraftState.draft,
      pendingId: pendingSummary.pendingId,
      questionText: buildBoundedQuestionText(activeQuestion, mergedDraftState, semanticClass)
    };
    return result;
  }

  if (semanticClass === 'ambiguous_quantity') {
    result.handled = true;
    result.outcome = 'bounded_followup';
    result.applyPlan = {
      kind: 'bounded_followup',
      questionText: buildBoundedQuestionText(activeQuestion, mergedDraftState, semanticClass)
    };
    return result;
  }

  if (semanticClass === 'cancel') {
    result.handled = true;
    result.outcome = 'local_cancel';
    result.applyPlan = {
      kind: 'local_cancel',
      pendingId: pendingSummary.pendingId
    };
    return result;
  }

  if (semanticClass === 'confirm') {
    // The question draft may show a seed quantity while the pending estimate still needs clarification.
    const explicitlyUnready = ctx.activePending?.raw?.semantic?.writeReady === false;
    if (pendingSummary.hasCompatiblePending && currentDraftState.readyForConfirmation && !explicitlyUnready) {
      result.handled = true;
      result.outcome = 'confirm_forwarded';
      result.applyPlan = {
        kind: 'confirm_pending',
        pendingId: pendingSummary.pendingId
      };
      return result;
    }
    result.forceBoundedFallback = true;
    result.fallbackQuestionText = buildBoundedQuestionText(activeQuestion, currentDraftState, semanticClass);
    result.warnings.push('confirm_without_compatible_pending');
    return result;
  }

  if (semanticClass === 'correction') {
    result.handled = true;
    result.outcome = 'bounded_followup';
    result.applyPlan = {
      kind: 'bounded_followup',
      questionText: buildBoundedQuestionText(activeQuestion, currentDraftState, semanticClass)
    };
    return result;
  }

  result.fallbackQuestionText = buildBoundedQuestionText(activeQuestion, currentDraftState, semanticClass);
  return result;
}

module.exports = {
  CONTROLLER_ENV_KEY,
  CONTROLLER_MODES,
  FORBIDDEN_LEGACY_MEAL_CLARIFICATION_SNIPPETS,
  getMealClarificationControllerV3Mode,
  hasActiveMealQuantityLifecycle,
  canUseMealClarificationControllerV3,
  summarizeMealIdentityFromDraft,
  summarizeQuantityFromDraft,
  mergeMealIdentityIntoDraft,
  mergeQuantityIntoDraft,
  summarizeMealClarificationDraftState,
  handleMealClarificationControllerV3
};
