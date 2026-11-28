'use strict';

const { isAllowedTakeoverMode } = require('./takeover_modes');
const {
  createDecision,
  validateDecision
} = require('./decision_schema');
const {
  findCandidateTargetByRelation,
  validateCandidateTargets
} = require('./candidate_targets');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeToken(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return null;
  const compact = text.slice(0, maxLength || 60);
  return /^[a-z0-9_:-]+$/.test(compact) ? compact : null;
}

function bucketizeConfidence(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 'unknown';
  if (num >= 0.85) return 'high';
  if (num >= 0.6) return 'medium';
  return 'low';
}

function targetRefFor(target) {
  if (!target) return null;
  return {
    kind: target.kind,
    syntheticId: target.syntheticId,
    summary: target.summary
  };
}

function ensureArray(value) {
  return Array.isArray(value) ? value : [];
}

function appendFlag(flags, flag) {
  if (!flags.includes(flag)) flags.push(flag);
}

function buildDecisionId(action, relation, modality) {
  return `semdec_shadow_${sanitizeToken(action, 24) || 'unknown'}_${sanitizeToken(relation, 24) || 'none'}_${sanitizeToken(modality, 24) || 'text'}`;
}

function buildComparison(decision, context) {
  const source = isPlainObject(context) ? context : {};
  const currentRouteName = sanitizeToken(source.currentRouteName, 80);
  const currentIntentFamily = sanitizeToken(source.currentIntentFamily, 40);
  const currentTargetRelation = sanitizeToken(source.currentTargetRelation, 40);
  let mismatchClass = null;

  if (typeof source.currentHandled === 'boolean' && source.currentHandled === false && decision.intentFamily !== 'fallback') {
    mismatchClass = 'shadow_detected_unhandled';
  } else if (currentIntentFamily && currentIntentFamily !== decision.intentFamily) {
    mismatchClass = 'intent_family_divergence';
  } else if (currentTargetRelation && currentTargetRelation !== decision.targetRelation) {
    mismatchClass = 'target_relation_divergence';
  } else if (currentRouteName && currentRouteName.includes('fallback') && decision.intentFamily !== 'fallback') {
    mismatchClass = 'fallback_divergence';
  }

  return {
    currentRouteName,
    currentHandled: typeof source.currentHandled === 'boolean' ? source.currentHandled : null,
    shadowIntentFamily: decision.intentFamily,
    shadowUserActionType: decision.userActionType,
    shadowTargetRelation: decision.targetRelation,
    shadowRecommendedExecutor: decision.recommendedExecutor,
    shadowConfidenceBucket: bucketizeConfidence(decision.confidence),
    mismatchClass
  };
}

function selectExecutor(modality, intentFamily, relation) {
  if (intentFamily === 'safety') return 'safety_executor';
  if (modality === 'photo_result') return 'media_executor';
  if (modality === 'voice_transcript') return 'voice_executor';
  if (intentFamily === 'pending_reply' && relation === 'active_question') return 'meal_executor';
  if (intentFamily === 'pending_reply' && relation !== 'none') return 'conversation_executor';
  if (intentFamily === 'meal' || intentFamily === 'meal_correction') return 'meal_executor';
  if (intentFamily === 'report') return 'report_executor';
  if (intentFamily === 'conversation') return 'conversation_executor';
  return 'none';
}

function buildStateContext(candidateTargets) {
  return {
    activePending: findCandidateTargetByRelation(candidateTargets, 'active_pending'),
    activeQuestion: findCandidateTargetByRelation(candidateTargets, 'active_question'),
    latestCanonicalMeal: findCandidateTargetByRelation(candidateTargets, 'latest_canonical_meal'),
    latestPhotoPending: findCandidateTargetByRelation(candidateTargets, 'latest_photo_pending')
  };
}

function resolveCorrectionTarget(hints, modality, state) {
  if (hints.ambiguousTargetHint === true) {
    return { relation: 'ambiguous', target: null, ambiguityReason: 'multiple_candidate_targets' };
  }

  if (hints.targetHint === 'active_pending' && state.activePending) {
    return { relation: 'active_pending', target: state.activePending, ambiguityReason: null };
  }
  if (hints.targetHint === 'active_question' && state.activeQuestion) {
    return { relation: 'active_question', target: state.activeQuestion, ambiguityReason: null };
  }
  if (hints.targetHint === 'latest_canonical_meal' && state.latestCanonicalMeal) {
    return { relation: 'latest_canonical_meal', target: state.latestCanonicalMeal, ambiguityReason: null };
  }
  if (hints.targetHint === 'latest_photo_pending' && state.latestPhotoPending) {
    return { relation: 'latest_photo_pending', target: state.latestPhotoPending, ambiguityReason: null };
  }

  if (modality === 'photo_result') {
    if (state.latestPhotoPending) {
      return { relation: 'latest_photo_pending', target: state.latestPhotoPending, ambiguityReason: null };
    }
    if (state.activePending) {
      return { relation: 'active_pending', target: state.activePending, ambiguityReason: null };
    }
  }

  const concreteTargets = [
    state.activePending,
    state.activeQuestion,
    state.latestCanonicalMeal
  ].filter(Boolean);

  if (concreteTargets.length > 1) {
    return { relation: 'ambiguous', target: null, ambiguityReason: 'multiple_candidate_targets' };
  }
  if (state.activePending) {
    return { relation: 'active_pending', target: state.activePending, ambiguityReason: null };
  }
  if (state.activeQuestion) {
    return { relation: 'active_question', target: state.activeQuestion, ambiguityReason: null };
  }
  if (state.latestCanonicalMeal) {
    return { relation: 'latest_canonical_meal', target: state.latestCanonicalMeal, ambiguityReason: null };
  }
  if (state.latestPhotoPending) {
    return { relation: 'latest_photo_pending', target: state.latestPhotoPending, ambiguityReason: null };
  }

  return { relation: 'ambiguous', target: null, ambiguityReason: 'missing_correction_target' };
}

function applyEnergyGuard(decision, hints) {
  const hasEnergy = Object.prototype.hasOwnProperty.call(hints, 'energyKcal');
  if (!hasEnergy) return decision;
  if (decision.intentFamily !== 'meal') return decision;
  if (decision.slots.entryKind !== 'meal') return decision;
  if (!(hints.energyKcal === 0 || hints.energyKcal === null)) return decision;

  const nextFlags = ensureArray(decision.safetyFlags).slice();
  appendFlag(nextFlags, 'requires_positive_energy_validation');
  return Object.assign({}, decision, {
    requiresConfirmation: true,
    writeIntent: 'no_write',
    userResponseStyle: 'clarify',
    safetyFlags: nextFlags,
    slots: Object.assign({}, decision.slots, {
      energyKcal: hints.energyKcal
    })
  });
}

function evaluateShadowOwner(input) {
  const source = isPlainObject(input) ? input : {};
  const inputSummary = isPlainObject(source.inputSummary) ? source.inputSummary : {};
  const hints = isPlainObject(inputSummary.normalizedIntentHints) ? inputSummary.normalizedIntentHints : {};
  const candidateTargets = Array.isArray(source.candidateTargets) ? source.candidateTargets : [];
  const ownerMode = isAllowedTakeoverMode(source.ownerMode) ? source.ownerMode : 'shadow';
  const validation = validateCandidateTargets(candidateTargets);
  if (!validation.ok) {
    throw new Error('shadow_owner invalid candidateTargets: ' + validation.errors.join('; '));
  }

  const modality = inputSummary.inputModality || 'text';
  const state = buildStateContext(candidateTargets);
  const flags = [];
  let fields;

  if (hints.globalOptOutHint === true) {
    appendFlag(flags, 'global_opt_out_requested');
    fields = {
      intentFamily: 'safety',
      userActionType: 'cancel',
      targetRelation: 'none',
      targetRef: null,
      targetConfidence: null,
      slots: {
        handlingScope: 'global_opt_out'
      },
      correctionUpdate: null,
      requiresConfirmation: false,
      writeIntent: 'state_only',
      ambiguityReason: null,
      userResponseStyle: 'inform',
      confidence: 0.97
    };
  } else if (hints.userActionHint === 'cancel' || hints.localCancelHint === true) {
    const localTarget = state.activeQuestion || state.activePending || state.latestPhotoPending || null;
    appendFlag(flags, 'local_cancel_only');
    fields = {
      intentFamily: 'pending_reply',
      userActionType: 'cancel',
      targetRelation: localTarget ? localTarget.relation : 'none',
      targetRef: targetRefFor(localTarget),
      targetConfidence: localTarget ? localTarget.confidence : null,
      slots: {
        handlingScope: 'local_cancel'
      },
      correctionUpdate: null,
      requiresConfirmation: false,
      writeIntent: 'state_only',
      ambiguityReason: null,
      userResponseStyle: 'inform',
      confidence: localTarget ? 0.92 : 0.55
    };
  } else if (hints.userActionHint === 'confirm') {
    const localTarget = state.activePending || state.activeQuestion || state.latestPhotoPending || null;
    fields = {
      intentFamily: 'pending_reply',
      userActionType: 'confirm',
      targetRelation: localTarget ? localTarget.relation : 'none',
      targetRef: targetRefFor(localTarget),
      targetConfidence: localTarget ? localTarget.confidence : null,
      slots: {
        handlingScope: 'local_confirm'
      },
      correctionUpdate: null,
      requiresConfirmation: false,
      writeIntent: localTarget ? 'pending_only' : 'no_write',
      ambiguityReason: localTarget ? null : 'missing_confirmation_target',
      userResponseStyle: localTarget ? 'confirm' : 'clarify',
      confidence: localTarget ? 0.93 : 0.45
    };
  } else if (hints.userActionHint === 'reply_answer') {
    fields = {
      intentFamily: 'pending_reply',
      userActionType: 'reply_answer',
      targetRelation: state.activeQuestion ? 'active_question' : 'ambiguous',
      targetRef: targetRefFor(state.activeQuestion),
      targetConfidence: state.activeQuestion ? state.activeQuestion.confidence : null,
      slots: {
        entryKind: sanitizeToken(hints.entryKind, 40) || 'meal',
        replyShape: sanitizeToken(hints.replyShape, 40) || 'short_answer'
      },
      correctionUpdate: null,
      requiresConfirmation: false,
      writeIntent: state.activeQuestion ? 'pending_only' : 'no_write',
      ambiguityReason: state.activeQuestion ? null : 'missing_active_question',
      userResponseStyle: state.activeQuestion ? 'confirm' : 'clarify',
      confidence: state.activeQuestion ? 0.9 : 0.42
    };
  } else if (hints.userActionHint === 'ask_report' || hints.intentFamilyHint === 'report') {
    fields = {
      intentFamily: 'report',
      userActionType: 'ask_report',
      targetRelation: 'none',
      targetRef: null,
      targetConfidence: null,
      slots: {},
      correctionUpdate: null,
      requiresConfirmation: false,
      writeIntent: 'no_write',
      ambiguityReason: null,
      userResponseStyle: 'inform',
      confidence: 0.96
    };
  } else if (hints.userActionHint === 'correct' || hints.intentFamilyHint === 'meal_correction') {
    const targetResolution = resolveCorrectionTarget(hints, modality, state);
    fields = {
      intentFamily: 'meal_correction',
      userActionType: 'correct',
      targetRelation: targetResolution.relation,
      targetRef: targetRefFor(targetResolution.target),
      targetConfidence: targetResolution.target ? targetResolution.target.confidence : null,
      slots: {
        entryKind: sanitizeToken(hints.entryKind, 40) || 'meal',
        correctionScope: sanitizeToken(hints.correctionScope, 40) || 'portion'
      },
      correctionUpdate: {
        field: sanitizeToken(hints.correctionField, 40) || 'portion',
        valueSummary: hints.correctionValueSummary || 'updated_value'
      },
      requiresConfirmation: targetResolution.relation === 'ambiguous' ? false : true,
      writeIntent: targetResolution.relation === 'ambiguous' ? 'no_write' : 'pending_only',
      ambiguityReason: targetResolution.ambiguityReason,
      userResponseStyle: targetResolution.relation === 'ambiguous' ? 'clarify' : 'confirm',
      confidence: targetResolution.relation === 'ambiguous' ? 0.44 : 0.86
    };
    if (targetResolution.relation === 'ambiguous') {
      appendFlag(flags, 'needs_target_disambiguation');
    }
  } else {
    const isNewMeal = hints.userActionHint === 'new_log'
      || hints.newRequestHint === true
      || hints.intentFamilyHint === 'meal'
      || !hints.intentFamilyHint;
    if (isNewMeal) {
      if (state.activePending || state.activeQuestion || state.latestPhotoPending) {
        appendFlag(flags, 'target_stale_context');
      }
      fields = {
        intentFamily: 'meal',
        userActionType: 'new_log',
        targetRelation: 'new_request',
        targetRef: null,
        targetConfidence: null,
        slots: {
          entryKind: sanitizeToken(hints.entryKind, 40) || 'meal',
          energyKcal: Object.prototype.hasOwnProperty.call(hints, 'energyKcal') ? hints.energyKcal : undefined
        },
        correctionUpdate: null,
        requiresConfirmation: true,
        writeIntent: 'pending_only',
        ambiguityReason: null,
        userResponseStyle: 'confirm',
        confidence: 0.78
      };
    } else {
      fields = {
        intentFamily: 'fallback',
        userActionType: 'unknown',
        targetRelation: 'none',
        targetRef: null,
        targetConfidence: null,
        slots: {},
        correctionUpdate: null,
        requiresConfirmation: false,
        writeIntent: 'no_write',
        ambiguityReason: null,
        userResponseStyle: 'fallback',
        confidence: 0.2
      };
    }
  }

  const recommendedExecutor = selectExecutor(modality, fields.intentFamily, fields.targetRelation);
  let decision = createDecision({
    decisionId: buildDecisionId(fields.userActionType, fields.targetRelation, modality),
    mode: ownerMode,
    inputModality: modality,
    intentFamily: fields.intentFamily,
    userActionType: fields.userActionType,
    targetRelation: fields.targetRelation,
    targetConfidence: fields.targetConfidence,
    targetRef: fields.targetRef,
    slots: fields.slots,
    correctionUpdate: fields.correctionUpdate,
    requiresConfirmation: fields.requiresConfirmation,
    writeIntent: fields.writeIntent,
    safetyFlags: flags,
    ambiguityReason: fields.ambiguityReason,
    recommendedExecutor,
    userResponseStyle: fields.userResponseStyle,
    confidence: fields.confidence
  });

  decision = applyEnergyGuard(decision, hints);

  const decisionValidation = validateDecision(decision);
  if (!decisionValidation.ok) {
    throw new Error('shadow_owner produced invalid decision: ' + decisionValidation.errors.join('; '));
  }

  return {
    providerLabel: 'temporary_deterministic_shadow_owner',
    decision,
    comparison: buildComparison(decision, source),
    warnings: []
  };
}

module.exports = {
  bucketizeConfidence,
  evaluateShadowOwner
};
