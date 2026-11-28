'use strict';

const { validateDecision } = require('./decision_schema');
const { validateS4D1ExecutorContract } = require('./executor_contract');
const { isAllowedTakeoverMode } = require('./takeover_modes');
const { buildCandidateTargetsFromSummary } = require('./candidate_targets');
const { buildSafeShadowSummary } = require('./shadow_summary');
const { evaluateShadowOwner } = require('./shadow_owner');

const RUNTIME_SCHEMA_VERSION = 'semantic_owner.shadow_runtime.v2';
const MODE_OFF = 'off';
const MODE_SHADOW = 'shadow';
const MODE_TAKEOVER_REPORT = 'takeover_report';
const MODE_TAKEOVER_CORRECTION = 'takeover_correction';
const MODE_TAKEOVER_REPORT_CORRECTION = 'takeover_report_correction';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeToken(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return null;
  const compact = text.slice(0, maxLength || 60);
  return /^[a-z0-9_:-]+$/.test(compact) ? compact : null;
}

function redactText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  return collapsed
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\b(?:bearer|token|secret|apikey|api_key)\s+[a-z0-9._-]+\b/gi, '[redacted-secret]')
    .replace(/\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g, '[redacted-secret]')
    .replace(/\bVERA-[A-Z0-9]{3,}(?:-[A-Z0-9]{2,})+\b/gi, '[redacted-invite-code]')
    .replace(/\+?\d(?:[\d\s().-]{8,}\d)/g, '[redacted-number]')
    .replace(/\b[A-Za-z0-9._-]{28,}\b/g, '[redacted-secret]')
    .slice(0, maxLength || 160);
}

function normalizeInputModality(value) {
  if (value === 'audio' || value === 'voice_transcript') return 'voice_transcript';
  if (value === 'image' || value === 'image_mock' || value === 'photo_result') return 'photo_result';
  return 'text';
}

function resolveRuntimeMode(options) {
  const source = isPlainObject(options) ? options : {};
  const requested = source.centralSemanticOwnerMode
    || source.shadowRuntimeMode
    || process.env.VERA_CENTRAL_SEMANTIC_OWNER_MODE
    || MODE_OFF;
  return isAllowedTakeoverMode(requested) ? requested : MODE_OFF;
}

function extractPreRouteStateSummary(runtimeState) {
  const state = isPlainObject(runtimeState) ? runtimeState : {};
  const activePending = state.activePending && typeof state.activePending === 'object' ? state.activePending : null;
  const activeQuestion = state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion
    && typeof state.sessionStateSummary.activeQuestion === 'object'
      ? state.sessionStateSummary.activeQuestion
      : null;

  return {
    activePendingSummary: {
      hasActivePending: !!activePending,
      pendingType: normalizeToken(activePending && activePending.type, 60),
      awaitingConfirmation: !!activePending,
      count: activePending ? 1 : 0,
      state: normalizeToken(activePending && activePending.status, 40) || (activePending ? 'awaiting_confirmation' : null),
      summary: activePending
        ? activePending.type === 'photo_meal_estimate'
          ? 'active photo pending confirmation'
          : 'active local pending confirmation'
        : null,
      syntheticRef: activePending ? 'pre_route_active_pending' : null
    },
    activeQuestionSummary: {
      hasActiveQuestion: !!activeQuestion,
      questionType: normalizeToken(activeQuestion && activeQuestion.type, 60),
      expectedAnswerType: normalizeToken(activeQuestion && activeQuestion.expectedAnswerType, 40),
      state: normalizeToken(activeQuestion && activeQuestion.state, 20) || (activeQuestion ? 'awaiting_reply' : null),
      questionSummary: redactText(activeQuestion && activeQuestion.questionText, 120),
      syntheticRef: activeQuestion ? 'pre_route_active_question' : null
    },
    latestPhotoPendingSummary: activePending && activePending.type === 'photo_meal_estimate'
      ? {
        hasLatestPhotoPending: true,
        pendingType: 'photo_meal_estimate',
        state: normalizeToken(activePending.status, 40) || 'awaiting_confirmation',
        summary: 'photo meal estimate awaiting confirmation',
        photoType: null,
        syntheticRef: 'pre_route_latest_photo_pending'
      }
      : null
  };
}

function extractEnergyKcal(route) {
  const source = isPlainObject(route) ? route : {};
  const entities = isPlainObject(source.entities) ? source.entities : {};
  const parsed = isPlainObject(entities.parsed) ? entities.parsed : {};
  const mealSemantic = isPlainObject(entities.mealSemantic)
    ? entities.mealSemantic
    : isPlainObject(source.semanticResult)
      ? source.semanticResult
      : {};
  const candidates = [parsed.totalKcal, mealSemantic.totalKcal];
  for (const candidate of candidates) {
    if (candidate === null) return null;
    const num = Number(candidate);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

function deriveLocalTargetHint(preRouteState) {
  const state = isPlainObject(preRouteState) ? preRouteState : {};
  const activePending = state.activePendingSummary && state.activePendingSummary.hasActivePending === true;
  const activeQuestion = state.activeQuestionSummary && state.activeQuestionSummary.hasActiveQuestion === true;
  const latestPhotoPending = state.latestPhotoPendingSummary && state.latestPhotoPendingSummary.hasLatestPhotoPending === true;

  if (activePending) return 'active_pending';
  if (activeQuestion) return 'active_question';
  if (latestPhotoPending) return 'latest_photo_pending';
  return null;
}

function buildNormalizedIntentHints(options) {
  const source = isPlainObject(options) ? options : {};
  const route = isPlainObject(source.route) ? source.route : {};
  const stateSummary = isPlainObject(source.preRouteStateSummary) ? source.preRouteStateSummary : {};
  const intent = normalizeToken(source.intent || route.intent, 80);
  const hints = {};
  const localTargetHint = deriveLocalTargetHint(stateSummary);
  const energyKcal = extractEnergyKcal(route);

  switch (intent) {
    case 'meal_log':
      hints.intentFamilyHint = 'meal';
      hints.userActionHint = 'new_log';
      hints.entryKind = 'meal';
      hints.newRequestHint = true;
      if (energyKcal === null || Number.isFinite(energyKcal)) hints.energyKcal = energyKcal;
      break;
    case 'meal_correction':
      hints.intentFamilyHint = 'meal_correction';
      hints.userActionHint = 'correct';
      hints.targetHint = localTargetHint || 'latest_canonical_meal';
      hints.entryKind = 'meal';
      break;
    case 'report':
    case 'weekly_report':
      hints.intentFamilyHint = 'report';
      hints.userActionHint = 'ask_report';
      break;
    case 'confirm_pending':
    case 'meal_confirm':
      hints.intentFamilyHint = 'pending_reply';
      hints.userActionHint = 'confirm';
      hints.targetHint = localTargetHint || 'active_pending';
      break;
    case 'cancel_pending':
    case 'meal_cancel':
    case 'pending_retry_request':
    case 'pending_correction_rejected':
    case 'meal_correction_clarification_cancel':
      hints.intentFamilyHint = 'pending_reply';
      hints.userActionHint = 'cancel';
      hints.localCancelHint = true;
      if (localTargetHint) hints.targetHint = localTargetHint;
      break;
    case 'optout':
      hints.userActionHint = 'cancel';
      hints.globalOptOutHint = true;
      break;
    default:
      break;
  }

  return hints;
}

function refineCorrectionHintsForRuntime(inputSummary, stateSummary) {
  const summary = isPlainObject(inputSummary) ? inputSummary : {};
  const state = isPlainObject(stateSummary) ? stateSummary : {};
  const normalizedIntentHints = isPlainObject(summary.normalizedIntentHints)
    ? Object.assign({}, summary.normalizedIntentHints)
    : {};

  if (normalizedIntentHints.intentFamilyHint !== 'meal_correction'
      && normalizedIntentHints.userActionHint !== 'correct') {
    return summary;
  }

  const hasActivePending = !!(state.activePendingSummary && state.activePendingSummary.hasActivePending === true);
  const hasLatestCanonicalMeal = !!(state.latestCanonicalMealSummary && state.latestCanonicalMealSummary.hasLatestCanonicalMeal === true);
  if (hasActivePending && hasLatestCanonicalMeal) {
    delete normalizedIntentHints.targetHint;
    normalizedIntentHints.ambiguousTargetHint = true;
  }

  return Object.assign({}, summary, {
    normalizedIntentHints
  });
}

function deriveCurrentIntentFamily(intent) {
  const normalizedIntent = normalizeToken(intent, 80);
  switch (normalizedIntent) {
    case 'meal_log':
    case 'nutrition_question':
    case 'no_food':
      return 'meal';
    case 'meal_correction':
    case 'meal_correction_clarification_cancel':
      return 'meal_correction';
    case 'confirm_pending':
    case 'cancel_pending':
    case 'pending_clarify':
    case 'pending_retry_request':
    case 'pending_correction_rejected':
    case 'meal_confirm':
    case 'meal_cancel':
      return 'pending_reply';
    case 'report':
    case 'weekly_report':
      return 'report';
    case 'optout':
      return 'safety';
    default:
      return 'fallback';
  }
}

function modeAllowsReportTakeover(mode) {
  return mode === MODE_TAKEOVER_REPORT || mode === MODE_TAKEOVER_REPORT_CORRECTION;
}

function modeAllowsCorrectionTakeover(mode) {
  return mode === MODE_TAKEOVER_CORRECTION || mode === MODE_TAKEOVER_REPORT_CORRECTION;
}

function buildRuntimeContractSummary(mode, contract) {
  const src = isPlainObject(contract) ? contract : {};
  const contractType = src.contractType || null;
  const reportEligible = contractType === 'report' && src.ok === true && modeAllowsReportTakeover(mode);
  const correctionEligible = /^correction_/.test(contractType || '') && src.ok === true && modeAllowsCorrectionTakeover(mode);
  return {
    ok: src.ok === true,
    contractType,
    errors: Array.isArray(src.errors) ? src.errors.slice(0, 8) : [],
    reportEligible,
    correctionEligible,
    eligibleForTakeover: reportEligible || correctionEligible
  };
}

function buildRuntimeShadowMetadata(fields) {
  const source = isPlainObject(fields) ? fields : {};
  return {
    schemaVersion: RUNTIME_SCHEMA_VERSION,
    mode: source.mode || MODE_SHADOW,
    evaluated: source.evaluated === true,
    failedClosed: source.failedClosed === true,
    providerLabel: source.providerLabel || null,
    decision: source.decision || null,
    comparison: source.comparison || null,
    inputSummary: source.inputSummary || null,
    stateSummary: source.stateSummary || null,
    candidateTargets: source.candidateTargets || [],
    contract: source.contract || null,
    takeover: source.takeover || null,
    warnings: Array.isArray(source.warnings) ? source.warnings.slice(0, 12) : [],
    reason: source.reason || null
  };
}

function evaluateRuntimeShadow(options) {
  const source = isPlainObject(options) ? options : {};
  const mode = resolveRuntimeMode(source);
  if (mode === MODE_OFF) {
    return {
      enabled: false,
      mode: MODE_OFF,
      metadata: null
    };
  }

  try {
    const preRouteStateSummary = extractPreRouteStateSummary(source.runtimeState);
    const baseSummary = buildSafeShadowSummary({
      rootDir: source.rootDir,
      userId: source.userId,
      nowIso: source.nowIso,
      inputSummary: {
        inputModality: normalizeInputModality(source.originalMessageType || source.effectiveSemanticMessageType),
        textSummary: source.textSummary,
        normalizedIntentHints: buildNormalizedIntentHints({
          intent: source.intent,
          route: source.route,
          preRouteStateSummary
        })
      }
    });

    const mergedStateSummary = Object.assign({}, baseSummary.stateSummary, {
      activePendingSummary: preRouteStateSummary.activePendingSummary,
      activeQuestionSummary: preRouteStateSummary.activeQuestionSummary,
      latestPhotoPendingSummary: preRouteStateSummary.latestPhotoPendingSummary
        || baseSummary.stateSummary.latestPhotoPendingSummary
    });
    const refinedInputSummary = refineCorrectionHintsForRuntime(
      baseSummary.inputSummary,
      mergedStateSummary
    );
    const candidateTargets = buildCandidateTargetsFromSummary(mergedStateSummary);
    const evaluation = evaluateShadowOwner({
      ownerMode: mode,
      inputSummary: refinedInputSummary,
      stateSummary: mergedStateSummary,
      candidateTargets,
      currentRouteName: normalizeToken(source.intent || source.route && source.route.intent, 80),
      currentHandled: source.currentHandled !== false,
      currentIntentFamily: deriveCurrentIntentFamily(source.intent || source.route && source.route.intent),
      currentTargetRelation: deriveLocalTargetHint(preRouteStateSummary)
    });
    const validation = validateDecision(evaluation.decision);
    if (!validation.ok) {
      throw new Error('runtime_shadow_invalid_decision');
    }
    const contract = validateS4D1ExecutorContract(evaluation.decision, {
      candidateTargets
    });
    const contractSummary = buildRuntimeContractSummary(mode, contract);
    const takeover = {
      requestedMode: mode,
      active: contractSummary.eligibleForTakeover,
      applied: false,
      outcome: null,
      reportAllowed: modeAllowsReportTakeover(mode),
      correctionAllowed: modeAllowsCorrectionTakeover(mode),
      contractType: contractSummary.contractType
    };

    return {
      enabled: true,
      mode,
      decision: evaluation.decision,
      candidateTargets,
      contract,
      takeover,
      metadata: buildRuntimeShadowMetadata({
        mode,
        evaluated: true,
        failedClosed: false,
        providerLabel: evaluation.providerLabel,
        decision: evaluation.decision,
        comparison: evaluation.comparison,
        inputSummary: refinedInputSummary,
        stateSummary: mergedStateSummary,
        candidateTargets,
        contract: contractSummary,
        takeover,
        warnings: [].concat(baseSummary.warnings || [], evaluation.warnings || [])
      })
    };
  } catch (_) {
    return {
      enabled: true,
      mode,
      metadata: buildRuntimeShadowMetadata({
        mode,
        evaluated: false,
        failedClosed: true,
        contract: null,
        takeover: {
          requestedMode: mode,
          active: false,
          applied: false,
          outcome: null,
          reportAllowed: modeAllowsReportTakeover(mode),
          correctionAllowed: modeAllowsCorrectionTakeover(mode),
          contractType: null
        },
        warnings: ['shadow_runtime_failed_closed'],
        reason: 'shadow_runtime_failed_closed'
      })
    };
  }
}

module.exports = {
  MODE_OFF,
  MODE_SHADOW,
  MODE_TAKEOVER_REPORT,
  MODE_TAKEOVER_CORRECTION,
  MODE_TAKEOVER_REPORT_CORRECTION,
  RUNTIME_SCHEMA_VERSION,
  resolveRuntimeMode,
  modeAllowsReportTakeover,
  modeAllowsCorrectionTakeover,
  evaluateRuntimeShadow
};
