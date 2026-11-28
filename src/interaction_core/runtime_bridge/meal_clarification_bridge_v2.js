'use strict';

const crypto = require('crypto');

const interactionCore = require('..');
const {
  createMealLifecycleDraft,
  planMealClarificationTransition,
  MEAL_CLARIFICATION_RESPONSE_FAMILIES
} = require('../lifecycle/meal_clarification_v2');
const { classifyQuantityPortion } = require('../normalizers/quantity_portion_normalizer');

const BRIDGE_MODES = Object.freeze({
  OFF: 'off',
  SHADOW: 'shadow',
  QUANTITY_TAKEOVER: 'quantity_takeover'
});

const ALLOWED_PENDING_TYPES = new Set([
  'meal_log_confirmation'
]);

const ALLOWED_INPUT_TYPES = new Set([
  'text',
  'voice'
]);

const ALLOWED_CHANNELS = new Set([
  'whatsapp',
  'sandbox',
  'internal',
  'test'
]);

const TAKEOVER_ALLOWED_RESPONSE_FAMILIES = new Set([
  MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CONFIRMATION,
  MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_PORTION_DETAIL,
  MEAL_CLARIFICATION_RESPONSE_FAMILIES.LOCAL_CANCEL,
  MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CORRECTION_DETAIL
]);

const TAKEOVER_SUPPORTED_QUANTITY_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity'
]);

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function normalizeTakeoverFollowupText(value) {
  const text = normalizeText(value);
  if (!text) return null;
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeIso(value, fallback) {
  const src = value || fallback || new Date().toISOString();
  const ts = new Date(src).getTime();
  if (!Number.isFinite(ts)) {
    return new Date().toISOString();
  }
  return new Date(ts).toISOString();
}

function isExpiredAt(value, nowIso) {
  if (!value) return false;
  const expiresAt = new Date(value).getTime();
  const now = new Date(nowIso).getTime();
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now)) return false;
  return expiresAt <= now;
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 8);
}

function maskRef(prefix, value) {
  const label = normalizeText(prefix) || 'ref';
  const source = normalizeText(value);
  if (!source) return null;
  return `${label}#${shortHash(source)}`;
}

function normalizeMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  if (mode === BRIDGE_MODES.SHADOW) return BRIDGE_MODES.SHADOW;
  if (mode === BRIDGE_MODES.QUANTITY_TAKEOVER) return BRIDGE_MODES.QUANTITY_TAKEOVER;
  return BRIDGE_MODES.OFF;
}

function getMealClarificationV2BridgeMode(options) {
  const opts = isPlainObject(options) ? options : {};
  return normalizeMode(
    opts.mode
    || opts.bridgeMode
    || opts.mealClarificationV2BridgeMode
    || process.env.VERA_MEAL_CLARIFICATION_V2_BRIDGE_MODE
  );
}

function getActiveQuestion(context) {
  if (!isPlainObject(context)) return null;
  if (isPlainObject(context.activeQuestion)) return context.activeQuestion;
  if (isPlainObject(context.sessionStateSummary) && isPlainObject(context.sessionStateSummary.activeQuestion)) {
    return context.sessionStateSummary.activeQuestion;
  }
  if (isPlainObject(context.activeSessionSummary) && isPlainObject(context.activeSessionSummary.activeQuestion)) {
    return context.activeSessionSummary.activeQuestion;
  }
  return null;
}

function getPending(context) {
  if (!isPlainObject(context)) return null;
  if (isPlainObject(context.pending)) return context.pending;
  if (isPlainObject(context.activePending)) return context.activePending;
  return null;
}

function getNowIso(context, options) {
  const opts = isPlainObject(options) ? options : {};
  return normalizeIso(
    opts.now
    || context && (context.now || context.tsIso)
    || new Date().toISOString()
  );
}

function getInputType(context) {
  const directType = normalizeText(context && context.inputType);
  if (directType === 'voice') return 'voice';
  if (directType === 'text') return 'text';
  if (directType === 'image') return 'image';

  const messageType = normalizeText(context && (context.originalMessageType || context.messageType));
  if (messageType === 'audio' || messageType === 'voice') return 'voice';
  if (messageType === 'image') return 'image';
  if (messageType === 'system') return 'system';
  return 'text';
}

function getNormalizedFollowupText(context, inputType) {
  const direct = normalizeText(context && context.normalizedText);
  if (direct) return direct;

  if (inputType === 'voice') {
    return normalizeText(
      context && (
        context.transcribedText
        || context.inputText
        || context.transcriptText
      )
    );
  }

  return normalizeText(
    context && (
      context.inputText
      || context.message
      || context.rawMessage
      || context.transcribedText
    )
  );
}

function resolveChannel(context, options) {
  const opts = isPlainObject(options) ? options : {};
  const direct = normalizeText(opts.channel || context && (context.channel || context.provider));
  if (ALLOWED_CHANNELS.has(direct)) return direct;
  if (direct === 'cli') return 'internal';
  if (direct === 'future_whatsapp') return 'whatsapp';
  return 'whatsapp';
}

function extractDraftCandidate(activeQuestion, pending) {
  if (isPlainObject(pending) && isPlainObject(pending.mealDraft)) {
    return { source: 'pending', draft: pending.mealDraft };
  }
  if (isPlainObject(activeQuestion) && isPlainObject(activeQuestion.mealDraft)) {
    return { source: 'active_question', draft: activeQuestion.mealDraft };
  }
  return { source: 'none', draft: null };
}

function hasQuantityQuestion(activeQuestion) {
  if (!isPlainObject(activeQuestion)) return false;
  return activeQuestion.type === 'meal_quantity_clarification'
    || activeQuestion.expectedAnswerType === 'quantity';
}

function getPendingType(pending) {
  return normalizeText(
    pending && (
      pending.type
      || pending.pendingType
    )
  );
}

function getPendingId(pending) {
  return normalizeText(
    pending && (
      pending.pendingId
      || pending.id
    )
  );
}

function getDraftRefFromDraft(draft) {
  if (!isPlainObject(draft)) return null;
  return normalizeText(
    draft.draftRef
    || draft.draftId
  );
}

function getLifecycleIdFromDraft(draft) {
  if (!isPlainObject(draft)) return null;
  return normalizeText(draft.lifecycleId);
}

function deriveQuestionState(activeQuestion) {
  const reason = normalizeText(activeQuestion && activeQuestion.reason);
  const step = normalizeText(activeQuestion && activeQuestion.mealDraft && activeQuestion.mealDraft.clarificationStep);
  if (reason === 'portion_detail_missing' || step === 'portion_detail') {
    return 'awaiting_portion_detail';
  }
  return 'awaiting_quantity';
}

function synthesizeLegacyRefs(activeQuestion, pending, draft) {
  const pendingId = getPendingId(pending);
  const questionId = normalizeText(activeQuestion && activeQuestion.id);
  const draftRef = getDraftRefFromDraft(draft);
  const lifecycleId = normalizeText(activeQuestion && activeQuestion.lifecycleId)
    || normalizeText(activeQuestion && activeQuestion.lifecycle && activeQuestion.lifecycle.lifecycleId)
    || normalizeText(pending && pending.lifecycleId)
    || normalizeText(pending && pending.activeLifecycle && pending.activeLifecycle.lifecycleId)
    || getLifecycleIdFromDraft(draft);
  const base = [
    questionId || '',
    pendingId || '',
    draftRef || ''
  ].join('|') || 'legacy_shadow';

  return {
    lifecycleId: lifecycleId || `meal_lifecycle_shadow_${shortHash(base)}`,
    draftRef: draftRef || `draft_shadow_${shortHash(base)}`,
    synthesizedLifecycleId: !lifecycleId,
    synthesizedDraftRef: !draftRef
  };
}

function detectStatePendingMismatch(activeQuestion, pending, refs) {
  if (!activeQuestion || !pending) return null;
  const questionPendingId = normalizeText(
    activeQuestion.correlation
    && activeQuestion.correlation.pendingId
  );
  const pendingId = getPendingId(pending);
  if (questionPendingId && pendingId && questionPendingId !== pendingId) {
    return 'question_pending_id_mismatch';
  }

  const questionDraftRef = normalizeText(
    activeQuestion.draftRef
    || activeQuestion.mealDraft && (activeQuestion.mealDraft.draftRef || activeQuestion.mealDraft.draftId)
  );
  const pendingDraftRef = normalizeText(
    pending.draftRef
    || pending.mealDraft && (pending.mealDraft.draftRef || pending.mealDraft.draftId)
  );
  if (questionDraftRef && pendingDraftRef && questionDraftRef !== pendingDraftRef) {
    return 'question_pending_draft_mismatch';
  }

  const pendingLifecycleId = normalizeText(
    pending.lifecycleId
    || pending.activeLifecycle && pending.activeLifecycle.lifecycleId
  );
  const questionLifecycleId = normalizeText(
    activeQuestion.lifecycleId
    || activeQuestion.lifecycle && activeQuestion.lifecycle.lifecycleId
  );
  if (questionLifecycleId && pendingLifecycleId && questionLifecycleId !== pendingLifecycleId) {
    return 'question_pending_lifecycle_mismatch';
  }

  if (!refs.lifecycleId || !refs.draftRef) {
    return 'missing_bridge_refs';
  }

  return null;
}

function buildBridgeWarnings(context) {
  const warnings = [];
  if (getInputType(context) === 'voice' && normalizeText(context && context.transcribedText || context && context.inputText)) {
    warnings.push('voice_transcript_shadow_only');
  }
  return warnings;
}

function canUseMealClarificationV2Bridge(context, options) {
  const mode = getMealClarificationV2BridgeMode(options);
  const activeQuestion = getActiveQuestion(context);
  const pending = getPending(context);
  const inputType = getInputType(context);
  const followupText = getNormalizedFollowupText(context, inputType);
  const draftCandidate = extractDraftCandidate(activeQuestion, pending);
  const nowIso = getNowIso(context, options);
  const warnings = buildBridgeWarnings(context);

  if (mode === BRIDGE_MODES.OFF) {
    return {
      eligible: false,
      reason: 'bridge_mode_off',
      mode,
      warnings
    };
  }

  if (!hasQuantityQuestion(activeQuestion)) {
    return {
      eligible: false,
      reason: 'no_active_quantity_context',
      mode,
      warnings
    };
  }

  if (!ALLOWED_INPUT_TYPES.has(inputType)) {
    return {
      eligible: false,
      reason: 'unsupported_input_type',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (!followupText) {
    return {
      eligible: false,
      reason: inputType === 'voice' ? 'missing_voice_transcript' : 'missing_followup_text',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (!draftCandidate.draft) {
    return {
      eligible: false,
      reason: 'missing_draft',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (isExpiredAt(activeQuestion && activeQuestion.expiresAt, nowIso)) {
    return {
      eligible: false,
      reason: 'active_question_expired',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (pending && isExpiredAt(pending.expiresAt, nowIso)) {
    return {
      eligible: false,
      reason: 'pending_expired',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (context && context.sessionStateSummary && context.sessionStateSummary.status === 'expired') {
    return {
      eligible: false,
      reason: 'session_state_expired',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  if (pending) {
    const pendingType = getPendingType(pending);
    if (!ALLOWED_PENDING_TYPES.has(pendingType)) {
      return {
        eligible: false,
        reason: 'pending_type_incompatible',
        mode,
        questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
        pendingRef: maskRef('pending', getPendingId(pending)),
        warnings
      };
    }
  }

  if (context && context.accessDeniedActive === true) {
    return {
      eligible: false,
      reason: 'access_denied_active',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  const accessStatus = normalizeText(
    context && context.accessSummary && context.accessSummary.status
  );
  if (accessStatus && accessStatus !== 'active') {
    return {
      eligible: false,
      reason: 'access_not_active',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  const safetyStatus = normalizeText(
    context && context.safetyPrecheck && context.safetyPrecheck.status
  );
  if ((safetyStatus && safetyStatus !== 'clear') || context && context.safetyBoundaryActive === true) {
    return {
      eligible: false,
      reason: 'safety_boundary_active',
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  const refs = synthesizeLegacyRefs(activeQuestion, pending, draftCandidate.draft);
  const mismatchReason = detectStatePendingMismatch(activeQuestion, pending, refs);
  if (mismatchReason) {
    return {
      eligible: false,
      reason: mismatchReason,
      mode,
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      warnings
    };
  }

  return {
    eligible: true,
    reason: 'eligible',
    mode,
    questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
    pendingRef: maskRef('pending', getPendingId(pending)),
    warnings
  };
}

function buildLegacyDraftSummary(activeQuestion, pending, nowIso) {
  const draftCandidate = extractDraftCandidate(activeQuestion, pending);
  const refs = synthesizeLegacyRefs(activeQuestion, pending, draftCandidate.draft);
  const sourceDraft = isPlainObject(draftCandidate.draft) ? cloneJson(draftCandidate.draft) : {};
  const firstItem = Array.isArray(sourceDraft.items) && sourceDraft.items[0]
    ? sourceDraft.items[0]
    : null;
  const mealName = normalizeText(
    sourceDraft.mealName
    || sourceDraft.displayName
    || sourceDraft.summary
    || sourceDraft.rawText
    || firstItem && firstItem.name
  ) || 'meal_draft';

  const quantity = firstItem && (firstItem.quantity != null || firstItem.unit || firstItem.amountText)
    ? {
      semanticClass: firstItem.unit && /gram/i.test(firstItem.unit) ? 'gram_quantity' : 'count_quantity',
      value: Number.isFinite(firstItem.quantity) ? firstItem.quantity : null,
      unit: normalizeText(firstItem.unit),
      displayText: normalizeText(firstItem.amountText)
    }
    : sourceDraft.quantity || null;

  const mappedDraft = createMealLifecycleDraft({
    draftRef: refs.draftRef,
    lifecycleId: refs.lifecycleId,
    mealName,
    displayName: mealName,
    items: Array.isArray(sourceDraft.items) ? sourceDraft.items.slice(0, 6) : [{ name: mealName }],
    quantity,
    portion: sourceDraft.portion || null,
    source: 'legacy_runtime_shadow_bridge',
    createdAt: normalizeText(sourceDraft.createdAt) || normalizeText(pending && pending.createdAt) || normalizeText(activeQuestion && activeQuestion.createdAt) || nowIso,
    updatedAt: normalizeText(sourceDraft.updatedAt) || nowIso,
    status: 'draft_open'
  });

  return {
    refs,
    draftSource: draftCandidate.source,
    draftSummary: mappedDraft
  };
}

function buildMealClarificationCoreInput(context, options) {
  const inputType = getInputType(context);
  const normalizedText = getNormalizedFollowupText(context, inputType);
  const activeQuestion = getActiveQuestion(context);
  const pending = getPending(context);
  const nowIso = getNowIso(context, options);
  const draftBundle = buildLegacyDraftSummary(activeQuestion, pending, nowIso);
  const currentState = deriveQuestionState(activeQuestion);
  const channel = resolveChannel(context, options);
  const warnings = buildBridgeWarnings(context);
  if (draftBundle.refs.synthesizedLifecycleId) warnings.push('synthetic_lifecycle_id');
  if (draftBundle.refs.synthesizedDraftRef) warnings.push('synthetic_draft_ref');

  const activeSessionSummary = {
    hasActiveQuestion: true,
    activeQuestion: {
      id: normalizeText(activeQuestion && activeQuestion.id) || `aq_shadow_${shortHash(draftBundle.refs.draftRef)}`,
      type: normalizeText(activeQuestion && activeQuestion.type) || 'meal_quantity_clarification',
      expectedAnswerType: 'quantity',
      reason: normalizeText(activeQuestion && activeQuestion.reason) || 'missing_quantity',
      questionText: normalizeText(activeQuestion && activeQuestion.questionText) || 'legacy shadow bridge question',
      expiresAt: null,
      state: 'open',
      lifecycleId: draftBundle.refs.lifecycleId,
      draftRef: draftBundle.refs.draftRef,
      mealDraft: cloneJson(draftBundle.draftSummary),
      lifecycle: {
        family: 'meal_clarification_v2',
        state: currentState,
        lifecycleId: draftBundle.refs.lifecycleId,
        draftRef: draftBundle.refs.draftRef
      }
    },
    activeLifecycle: {
      family: 'meal_clarification_v2',
      state: currentState,
      lifecycleId: draftBundle.refs.lifecycleId,
      draftRef: draftBundle.refs.draftRef
    }
  };

  const activePendingSummary = pending ? {
    hasActivePending: true,
    pendingCount: 1,
    pendingType: getPendingType(pending) || 'meal_log_confirmation',
    awaitingConfirmation: pending.status === 'awaiting_confirmation',
    expiresAt: null,
    lifecycleId: draftBundle.refs.lifecycleId,
    draftRef: draftBundle.refs.draftRef,
    transitionId: normalizeText(pending.transitionId || pending.lastTransitionId) || null,
    mealDraft: cloneJson(draftBundle.draftSummary),
    activeLifecycle: {
      family: 'meal_clarification_v2',
      state: currentState,
      lifecycleId: draftBundle.refs.lifecycleId,
      draftRef: draftBundle.refs.draftRef
    }
  } : {};

  const input = interactionCore.buildInteractionInput({
    userId: normalizeText(context && context.userId) || 'default',
    channel,
    inputType,
    normalizedText,
    rawTextAvailable: false,
    inboundRef: {
      source: normalizeText(context && context.source) || `future_${channel}`,
      channel,
      inputType,
      sourceMessageRef: maskRef('msg', context && (context.sourceMessageId || context.messageId)),
      mediaItemRef: maskRef('media', context && context.mediaItemId)
    },
    voiceSummary: inputType === 'voice' ? {
      hasTranscript: true,
      sourceMessageRef: maskRef('voice', context && (context.sourceMessageId || context.messageId)),
      transcriptionConfidence: context && typeof context.transcriptionConfidence === 'number'
        ? context.transcriptionConfidence
        : null
    } : {},
    mediaSummary: context && context.mediaItemId ? {
      hasMediaContext: true,
      mediaItemRef: maskRef('media', context.mediaItemId)
    } : {},
    accessSummary: {
      status: normalizeText(context && context.accessSummary && context.accessSummary.status) || 'active'
    },
    safetyPrecheck: {
      status: normalizeText(context && context.safetyPrecheck && context.safetyPrecheck.status) || 'clear',
      severity: normalizeText(context && context.safetyPrecheck && context.safetyPrecheck.severity) || 'low'
    },
    activeSessionSummary,
    activePendingSummary,
    recentContextSummary: {
      activeQuestion: {
        hasQuestion: true,
        questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
        expectedAnswerType: 'quantity'
      }
    },
    capabilities: {
      supportsShadowOnly: true,
      quantityTakeoverImplemented: false
    },
    now: nowIso,
    privacy: {
      rawTextStored: false,
      secretsRedacted: true,
      sandboxOnly: false
    }
  });

  return {
    input,
    mappingSummary: {
      channel,
      inputType,
      lifecycle: {
        family: 'meal_clarification_v2',
        state: currentState
      },
      questionRef: maskRef('aq', activeQuestion && activeQuestion.id),
      pendingRef: maskRef('pending', getPendingId(pending)),
      draftSource: draftBundle.draftSource,
      draftRef: maskRef('draft', draftBundle.refs.draftRef),
      lifecycleRef: maskRef('lifecycle', draftBundle.refs.lifecycleId),
      synthesizedLifecycleId: draftBundle.refs.synthesizedLifecycleId,
      synthesizedDraftRef: draftBundle.refs.synthesizedDraftRef,
      hasVoiceSummary: inputType === 'voice',
      hasPendingSummary: !!pending
    },
    warnings
  };
}

function buildDecisionSummary(decision) {
  const summary = interactionCore.summarizeInteractionDecision(decision);
  return {
    lifecycle: {
      family: summary.lifecycle && summary.lifecycle.family || null,
      state: summary.lifecycle && (summary.lifecycle.nextState || summary.lifecycle.state) || null
    },
    intentFamily: summary.intentFamily || null,
    contextRelation: summary.contextRelation || null,
    expectedExecutor: summary.expectedExecutor || null,
    responsePlan: {
      family: summary.responsePlanFamily || null
    },
    writeIntent: {
      kind: summary.writeIntent || null
    },
    stopReason: summary.stopReason || null
  };
}

function summarizeOp(op) {
  if (!isPlainObject(op)) return null;
  return {
    op: normalizeText(op.op),
    reason: normalizeText(op.reason) || null,
    family: normalizeText(op.family) || null,
    toState: normalizeText(op.toState) || null
  };
}

function applyMealClarificationDecisionPlan(decision, legacyContext, options) {
  const src = isPlainObject(decision) ? decision : {};
  const responseFamily = normalizeText(src.responsePlan && src.responsePlan.family);
  const wouldBypassLegacyReplay = src.intentFamily === 'meal_clarification'
    && !!responseFamily
    && responseFamily !== 'fallback'
    && responseFamily !== 'continue_lifecycle';

  return {
    applied: false,
    reason: 'shadow_only',
    wouldBypassLegacyReplay,
    plannedStateOpsSummary: Array.isArray(src.stateOps)
      ? src.stateOps.map(summarizeOp).filter(Boolean)
      : [],
    plannedPendingOpsSummary: Array.isArray(src.pendingOps)
      ? src.pendingOps.map(summarizeOp).filter(Boolean)
      : [],
    plannedResponseFamily: responseFamily || null
  };
}

function buildMealClarificationTransitionInput(mapped) {
  const input = mapped && mapped.input && isPlainObject(mapped.input) ? mapped.input : {};
  const activeSessionSummary = isPlainObject(input.activeSessionSummary) ? input.activeSessionSummary : {};
  const activePendingSummary = isPlainObject(input.activePendingSummary) ? input.activePendingSummary : {};
  const activeQuestion = isPlainObject(activeSessionSummary.activeQuestion)
    ? cloneJson(activeSessionSummary.activeQuestion)
    : null;
  const pendingSummary = activePendingSummary.hasActivePending === true
    ? cloneJson(activePendingSummary)
    : null;
  const draft = pendingSummary && isPlainObject(pendingSummary.mealDraft)
    ? cloneJson(pendingSummary.mealDraft)
    : activeQuestion && isPlainObject(activeQuestion.mealDraft)
      ? cloneJson(activeQuestion.mealDraft)
      : null;
  const currentState = normalizeText(
    activeSessionSummary.activeLifecycle && activeSessionSummary.activeLifecycle.state
    || activeQuestion && activeQuestion.lifecycle && activeQuestion.lifecycle.state
    || mapped && mapped.mappingSummary && mapped.mappingSummary.lifecycle && mapped.mappingSummary.lifecycle.state
  ) || 'awaiting_quantity';

  return {
    currentState,
    draft,
    activeQuestion,
    pendingSummary,
    event: {
      text: normalizeText(input.normalizedText) || '',
      normalizedText: normalizeText(input.normalizedText) || ''
    },
    now: normalizeText(input.now) || null
  };
}

function summarizeTransition(transition) {
  const src = isPlainObject(transition) ? transition : {};
  return {
    currentState: normalizeText(src.lifecycle && src.lifecycle.state) || null,
    nextState: normalizeText(src.lifecycle && src.lifecycle.nextState) || null,
    responseFamily: normalizeText(src.responsePlan && src.responsePlan.family) || null,
    stopReason: normalizeText(src.stopReason) || null,
    warnings: Array.isArray(src.warnings) ? src.warnings.slice(0, 8) : []
  };
}

function buildQuantityTakeoverApplyPlan(decision, mapped, context) {
  const decisionSummary = buildDecisionSummary(decision);
  const transitionInput = buildMealClarificationTransitionInput(mapped);
  const takeoverText = normalizeTakeoverFollowupText(
    transitionInput && transitionInput.event && transitionInput.event.text || ''
  );
  if (takeoverText) {
    transitionInput.event.text = takeoverText;
    transitionInput.event.normalizedText = takeoverText;
  }
  const quantityResult = classifyQuantityPortion(takeoverText || '');
  const semanticClass = normalizeText(quantityResult && quantityResult.semanticClass);

  if (decisionSummary.lifecycle.family !== 'meal_clarification_v2') {
    return {
      applied: false,
      reason: 'decision_lifecycle_mismatch',
      wouldBypassLegacyReplay: false,
      plannedResponseFamily: normalizeText(decisionSummary.responsePlan && decisionSummary.responsePlan.family) || null,
      plannedStateOpsSummary: [],
      plannedPendingOpsSummary: []
    };
  }

  if (decisionSummary.contextRelation !== 'reply_to_active_question') {
    return {
      applied: false,
      reason: 'decision_context_mismatch',
      wouldBypassLegacyReplay: false,
      plannedResponseFamily: normalizeText(decisionSummary.responsePlan && decisionSummary.responsePlan.family) || null,
      plannedStateOpsSummary: [],
      plannedPendingOpsSummary: []
    };
  }

  if (!transitionInput.draft) {
    return {
      applied: false,
      reason: 'missing_transition_context',
      wouldBypassLegacyReplay: false,
      plannedResponseFamily: normalizeText(decisionSummary.responsePlan && decisionSummary.responsePlan.family) || null,
      plannedStateOpsSummary: [],
      plannedPendingOpsSummary: []
    };
  }

  const transition = planMealClarificationTransition(transitionInput);
  const responseFamily = normalizeText(transition && transition.responsePlan && transition.responsePlan.family)
    || normalizeText(decisionSummary.responsePlan && decisionSummary.responsePlan.family);
  const basePlan = {
    plannedResponseFamily: responseFamily || null,
    plannedStateOpsSummary: Array.isArray(transition && transition.stateOps)
      ? transition.stateOps.map(summarizeOp).filter(Boolean)
      : [],
    plannedPendingOpsSummary: Array.isArray(transition && transition.pendingOps)
      ? transition.pendingOps.map(summarizeOp).filter(Boolean)
      : [],
    transitionSummary: summarizeTransition(transition),
    quantitySemanticClass: semanticClass || null,
    wouldBypassLegacyReplay: false
  };

  if (!TAKEOVER_ALLOWED_RESPONSE_FAMILIES.has(responseFamily)) {
    return Object.assign({}, basePlan, {
      applied: false,
      reason: 'unsupported_response_family'
    });
  }

  if (responseFamily === MEAL_CLARIFICATION_RESPONSE_FAMILIES.LOCAL_CANCEL) {
    return Object.assign({}, basePlan, {
      applied: semanticClass === 'cancel' && transition.stopReason === 'local_cancel',
      reason: semanticClass === 'cancel' && transition.stopReason === 'local_cancel'
        ? 'quantity_takeover_local_cancel_ready'
        : 'cancel_transition_mismatch',
      kind: semanticClass === 'cancel' ? 'local_cancel' : null,
      pendingId: getPendingId(getPending(context)),
      wouldBypassLegacyReplay: semanticClass === 'cancel' && transition.stopReason === 'local_cancel'
    });
  }

  if (responseFamily === MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CORRECTION_DETAIL) {
    return Object.assign({}, basePlan, {
      applied: false,
      reason: 'correction_followup_not_supported'
    });
  }

  if (responseFamily === MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_PORTION_DETAIL) {
    return Object.assign({}, basePlan, {
      applied: false,
      reason: 'portion_detail_followup_not_supported'
    });
  }

  if (responseFamily !== MEAL_CLARIFICATION_RESPONSE_FAMILIES.ASK_CONFIRMATION) {
    return Object.assign({}, basePlan, {
      applied: false,
      reason: 'takeover_response_family_not_supported'
    });
  }

  if (!semanticClass) {
    return Object.assign({}, basePlan, {
      applied: false,
      reason: 'quantity_class_missing'
    });
  }

  if (TAKEOVER_SUPPORTED_QUANTITY_CLASSES.has(semanticClass)) {
    const readyForConfirmation = transition.lifecycle && transition.lifecycle.nextState === 'awaiting_confirmation';
    const hasPending = !!getPending(context);
    return Object.assign({}, basePlan, {
      applied: readyForConfirmation,
      reason: readyForConfirmation
        ? 'quantity_takeover_confirmation_ready'
        : 'transition_not_write_ready',
      kind: readyForConfirmation
        ? (hasPending ? 'pending_confirmation_takeover' : 'active_question_pending_creation')
        : null,
      draft: readyForConfirmation && transition.draft ? cloneJson(transition.draft) : null,
      pendingId: getPendingId(getPending(context)),
      wouldBypassLegacyReplay: readyForConfirmation
    });
  }

  if (semanticClass === 'fraction_quantity') {
    const hasPending = !!getPending(context);
    const fractionReady = transition.lifecycle && transition.lifecycle.nextState === 'awaiting_confirmation'
      && transition.draft
      && Array.isArray(transition.draft.missingFields)
      && transition.draft.missingFields.length === 0;
    return Object.assign({}, basePlan, {
      applied: fractionReady,
      reason: fractionReady ? 'quantity_takeover_fraction_ready' : 'fraction_not_write_ready',
      kind: fractionReady
        ? (hasPending ? 'pending_confirmation_takeover' : 'active_question_pending_creation')
        : null,
      draft: fractionReady && transition.draft ? cloneJson(transition.draft) : null,
      pendingId: getPendingId(getPending(context)),
      wouldBypassLegacyReplay: fractionReady
    });
  }

  if (semanticClass === 'approximate_quantity') {
    const hasPending = !!getPending(context);
    const approximateReady = transition.lifecycle && transition.lifecycle.nextState === 'awaiting_confirmation'
      && Number(quantityResult && quantityResult.confidence || 0) >= 0.8;
    return Object.assign({}, basePlan, {
      applied: approximateReady,
      reason: approximateReady ? 'quantity_takeover_approximate_ready' : 'approximate_quantity_not_confident',
      kind: approximateReady
        ? (hasPending ? 'pending_confirmation_takeover' : 'active_question_pending_creation')
        : null,
      draft: approximateReady && transition.draft ? cloneJson(transition.draft) : null,
      pendingId: getPendingId(getPending(context)),
      wouldBypassLegacyReplay: approximateReady
    });
  }

  return Object.assign({}, basePlan, {
    applied: false,
    reason: 'quantity_class_not_supported'
  });
}

function runMealClarificationV2ShadowBridge(context, options) {
  const eligibility = canUseMealClarificationV2Bridge(context, options);
  const baseResult = {
    ran: false,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
    mode: eligibility.mode,
    warnings: Array.isArray(eligibility.warnings) ? eligibility.warnings.slice(0, 8) : []
  };

  if (!eligibility.eligible) {
    return baseResult;
  }

  try {
    const mapped = buildMealClarificationCoreInput(context, options);
    const decision = interactionCore.decideInteraction(mapped.input);
    const applyPlan = eligibility.mode === BRIDGE_MODES.QUANTITY_TAKEOVER
      ? buildQuantityTakeoverApplyPlan(decision, mapped, context, options)
      : applyMealClarificationDecisionPlan(decision, context, options);
    return {
      ran: true,
      eligible: true,
      reason: eligibility.mode === BRIDGE_MODES.QUANTITY_TAKEOVER
        ? (applyPlan.applied ? 'quantity_takeover_plan_ready' : applyPlan.reason || 'quantity_takeover_noop')
        : 'shadow_decision_ready',
      mode: eligibility.mode,
      decisionSummary: buildDecisionSummary(decision),
      mappingSummary: mapped.mappingSummary,
      applyPlan,
      warnings: mapped.warnings.slice(0, 8)
    };
  } catch (err) {
    return {
      ran: false,
      eligible: false,
      reason: 'shadow_bridge_error',
      mode: eligibility.mode,
      warnings: baseResult.warnings,
      error: err && err.name === 'TypeError'
        ? 'input_validation_error'
        : 'shadow_bridge_error'
    };
  }
}

function summarizeBridgeTrace(trace) {
  const src = isPlainObject(trace) ? trace : {};
  const mapping = isPlainObject(src.mappingSummary) ? src.mappingSummary : {};
  const decision = isPlainObject(src.decisionSummary) ? src.decisionSummary : {};
  const applyPlan = isPlainObject(src.applyPlan) ? src.applyPlan : {};
  return {
    mode: normalizeText(src.mode) || BRIDGE_MODES.OFF,
    eligible: src.eligible === true,
    reason: normalizeText(src.reason) || 'unknown',
    lifecycle: {
      family: normalizeText(mapping.lifecycle && mapping.lifecycle.family) || normalizeText(decision.lifecycle && decision.lifecycle.family) || null,
      state: normalizeText(mapping.lifecycle && mapping.lifecycle.state) || normalizeText(decision.lifecycle && decision.lifecycle.state) || null
    },
    contextRelation: normalizeText(decision.contextRelation) || null,
    expectedExecutor: normalizeText(decision.expectedExecutor) || null,
    responsePlan: {
      family: normalizeText(decision.responsePlan && decision.responsePlan.family) || null
    },
    writeIntent: {
      kind: normalizeText(decision.writeIntent && decision.writeIntent.kind) || null
    },
    wouldBypassLegacyReplay: applyPlan.wouldBypassLegacyReplay === true,
    warnings: Array.isArray(src.warnings) ? src.warnings.slice(0, 8) : [],
    questionRef: normalizeText(mapping.questionRef) || null,
    pendingRef: normalizeText(mapping.pendingRef) || null
  };
}

module.exports = {
  BRIDGE_MODES,
  getMealClarificationV2BridgeMode,
  canUseMealClarificationV2Bridge,
  buildMealClarificationCoreInput,
  runMealClarificationV2ShadowBridge,
  applyMealClarificationDecisionPlan,
  buildQuantityTakeoverApplyPlan,
  summarizeBridgeTrace
};
