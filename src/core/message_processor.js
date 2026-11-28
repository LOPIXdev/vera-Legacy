'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ds = require('./datastore');
const redaction = require('./redaction');
const time = require('./time_utils');
const router = require('./intent_router');
const semantic = require('./semantic_parser.stub');
const mealSemantic = require('./meal_semantic_intake');
const profileSemantic = require('./profile_semantic_intake');
const pendingReplyUnderstanding = require('./pending_reply_understanding');
const conversational = require('./conversational_intake');
const responses = require('./response_builder');
const dailyMod = require('./daily');
const sessionState = require('./session_state');
const interactionOrchestrator = require('./interaction_orchestrator');
const mealClarificationBridge = require('./meal_clarification_bridge');
const mealClarificationBridgeV2 = require('../interaction_core/runtime_bridge/meal_clarification_bridge_v2');
const mealClarificationControllerV3 = require('../interaction_core/runtime_controller/meal_clarification_controller_v3');
const { classifyQuantityPortion } = require('../interaction_core/normalizers/quantity_portion_normalizer');
const { buildCortexContextPacket } = require('../interaction_core/cortex_context_packet_builder');
const semanticOwnerShadowRuntime = require('../interaction_core/semantic_owner/shadow_runtime');
const unifiedSemanticEventShadowRuntime = require('../interaction_core/unified_semantic_event_shadow_runtime');
const semanticCapabilityShadowRuntime = require('../interaction_core/semantic_capability_shadow_runtime');
const cortexCapabilityProjectionShadowRuntime = require('../interaction_core/cortex_capability_projection_shadow_runtime');
const supportReportCandidateShadowRuntime = require('../interaction_core/support_report_candidate_shadow_runtime');
const semanticGracefulFallbackShadowRuntime = require('../interaction_core/semantic_graceful_fallback_shadow_runtime');
const asyncCandidateWorker = require('../interaction_core/async_candidate_worker');
const transactionManagerShadowObserver = require('../interaction_core/transaction_manager/shadow_observer');
const semanticFrontController = require('../interaction_core/semantic_front_controller');
const cortexTopLevelTextArbiter = require('../interaction_core/cortex_top_level_text_arbiter');
const reportPromotionDelegation = require('../interaction_core/report_promotion_delegation');
const universalSemanticFinalization = require('../interaction_core/universal_semantic_finalization');
const sgfVisibleFinalization = require('../interaction_core/semantic_graceful_fallback_visible_finalization_candidate');
const sgfVisibleCopyEvidence = require('../interaction_core/semantic_graceful_fallback_visible_copy_evidence');
const sgfVisibleCopyLlmAdapter = require('../interaction_core/semantic_graceful_fallback_visible_copy_llm_adapter');
const sgfVisibleCopyValidator = require('../interaction_core/semantic_graceful_fallback_visible_copy_validator');
const sgfVisibleCopyLiveClient = require('../interaction_core/semantic_graceful_fallback_visible_copy_live_client');
const semanticConversationBoundaryProjection = require('../interaction_core/semantic_conversation_boundary_projection');
const cortexRuntimeProbe = require('../diagnostics/cortex_runtime_probe');
const localStructuredTrace = require('../observability/local_structured_trace');
const langsmithDiagnostics = require('../observability/langsmith_diagnostics');
const langsmithTrace = require('../observability/langsmith_trace');

const auth = require('../modules/auth');
const access = require('../modules/access');
const profile = require('../modules/profile');
const onboarding = require('../modules/onboarding');
const weight = require('../modules/weight');
const activity = require('../modules/activity');
const sleep = require('../modules/sleep');
const meals = require('../modules/meals');
const reports = require('../modules/reports');
const recovery = require('../modules/recovery');
const recommendations = require('../modules/recommendations');
const safety = require('../modules/safety');
const nutrition = require('../modules/nutrition');
const mediaIntake = require('../modules/media_intake');
const pendingActions = require('../modules/pending_actions');
const voice = require('../modules/voice');
const providerDeliveryLedger = require('../modules/provider_delivery_ledger');
const PROFILE_WRITE_CONFIDENCE_THRESHOLD = profileSemantic.PROFILE_WRITE_CONFIDENCE_THRESHOLD || 0.70;
const MEAL_DOMAIN_INTENTS = new Set([
  'meal_log',
  'nutrition_question',
  'no_food',
  'confirm_pending',
  'cancel_pending',
  'pending_correction_rejected',
  'pending_retry_request',
  'pending_clarify',
  'meal_confirm',
  'meal_cancel',
  'meal_delete',
  'meal_correction',
  'meal_correction_clarification_cancel'
]);
const PROFILE_SEMANTIC_BLOCKED_INTENTS = new Set(['report', 'weekly_report']);
const EXPLICIT_MEAL_QUANTITY_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity'
]);
const MEAL_QUANTITY_CLARIFICATION_SIGNAL_RE = /\b(porsiyon|miktar|gram|adet|tane|kase|tabak|yarım|yarim)\b/i;
const QUANTITY_COMPLETION_MEAL_ACTION_RE = /\b(yedim|yedin|yediniz|yiyoruz|yiyorum|yedik|yiyecegim|yiyeceğim|ictim|içtim|iciyorum|içiyorum)\b/i;
const QUANTITY_COMPLETION_LEADING_CONTEXT_RE = /^(bug[uü]n|az once|az önce|sabah|ogle|öğle|aksam|akşam|ara ogun|ara öğün)\b/i;
const STRUCTURAL_MEAL_CLARIFICATION_BLOCKED_INTENTS = new Set([
  'nutrition_question',
  'no_food',
  'report',
  'weight_log',
  'activity_log',
  'sleep_log',
  'cancel_pending'
]);
const LOCAL_MEAL_CORRECTION_CLARIFICATION_TYPE = 'meal_correction_clarification';
const LOCAL_MEAL_CORRECTION_TAKEOVER_CLARIFICATION_TYPE = 'meal_correction_takeover_clarification';
const LOCAL_MEAL_CORRECTION_EXPECTED_ANSWER_TYPE = 'meal_correction_detail';
const LOCAL_MEAL_CORRECTION_CANCELLED_RESPONSE = 'Tamam, bu düzeltme isteğini kapattım. Kayıt değiştirmedim.';
const ORCH_CAPABILITY_PROJECTION_SUMMARY_SCHEMA_VERSION = 'orch.capability_projection_summary.v1';
const ORCH_CAPABILITY_PROJECTION_SUMMARY_CAPABILITIES = new Set([
  'no_write_conversation_support',
  'report_generation',
  'unknown_or_insufficient_signal'
]);
const ORCH_CAPABILITY_PROJECTION_SUMMARY_PROVENANCE = new Set([
  'cortex_capability_projection',
  'validated_capability_projection'
]);
const ORCH_CAPABILITY_PROJECTION_SUMMARY_CONFIDENCE = new Set([
  'high',
  'medium',
  'low',
  'unknown'
]);

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeTextValue(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function tokenHas(value, fragment) {
  const text = normalizeTextValue(value);
  const needle = normalizeTextValue(fragment);
  return !!(text && needle && text.indexOf(needle) !== -1);
}

const OWNER_ORDERING_TRACE_CHECKPOINTS = new Set([
  'route_resolved',
  'effective_route_candidate',
  'adaptive_conversation_start',
  'adaptive_conversation_result',
  'semantic_runtime_start',
  'semantic_runtime_result',
  'rp13_opportunity_check',
  'rp13_opportunity_blocked_non_fallback',
  'rp13_delegation_start',
  'rp13_delegation_result',
  'rp13_structured_candidate_opportunity_check',
  'rp13_structured_candidate_opportunity_blocked',
  'rp13_structured_candidate_delegation_start',
  'rp13_structured_candidate_delegation_result',
  'rp13_structured_candidate_promoted',
  'rp13_structured_candidate_noop',
  'safety_boundary_owner_check',
  'safety_boundary_owner_selected',
  'safety_boundary_owner_blocked',
  'safety_boundary_final_response_selected',
  'usfg_opportunity_check',
  'usfg_safety_policy_selected',
  'usfg_result',
  'dispatch_switch_selected',
  'final_response_selected'
]);

const OWNER_ORDERING_TRACE_STRING_FIELDS = new Set([
  'checkpoint',
  'currentRoute',
  'effectiveRoute',
  'route',
  'owner',
  'currentOwner',
  'responseOwner',
  'finalOwner',
  'capabilityToken',
  'semanticCapabilityStatus',
  'status',
  'reportTarget',
  'reportCandidateSummary',
  'reportCandidateProvenance',
  'promotionMode',
  'rp13Reason',
  'rp13NoopReason',
  'reason',
  'noOpReason',
  'usfgPolicyReason',
  'usfgNoApplyReason',
  'policyReason',
  'writePolicy',
  'canonicalMutationKind',
  'finalRoute',
  'safetyBoundary',
  'safetyBoundaryProvenance',
  'responsePolicy',
  'confidence',
  'blockedReason',
  'responseSource'
]);

const OWNER_ORDERING_TRACE_BOOLEAN_FIELDS = new Set([
  'activePending',
  'activeQuestion',
  'protectedOwner',
  'hasReportCandidate',
  'promoteNow',
  'applied',
  'wouldApply',
  'evaluated',
  'delegationEvaluated',
  'dataPresent',
  'metadataCoherent',
  'hasSafetyBoundarySummary',
  'requiresUrgentCareLanguage',
  'pendingPreserved',
  'activeQuestionPreserved',
  'noDiagnosis',
  'noTreatmentInstruction'
]);

function normalizeOwnerOrderingTraceToken(value, maxLength) {
  const text = normalizeTextValue(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 96);
  return /^[a-z0-9_:-]+$/i.test(bounded) ? bounded : null;
}

function buildOwnerOrderingStateFlags(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  return {
    activePending: safeState.hasPending === true || !!safeState.activePending,
    activeQuestion: !!(safeState.sessionStateSummary && safeState.sessionStateSummary.activeQuestion)
  };
}

function buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime) {
  const runtime = preProjectionSemanticCapabilityRuntime && typeof preProjectionSemanticCapabilityRuntime === 'object'
    ? preProjectionSemanticCapabilityRuntime
    : {};
  const summary = runtime.semanticCapabilitySummary && typeof runtime.semanticCapabilitySummary === 'object'
    ? runtime.semanticCapabilitySummary
    : {};
  const evaluationDecision = runtime.evaluation
    && runtime.evaluation['decision']
    && typeof runtime.evaluation['decision'] === 'object'
      ? runtime.evaluation['decision']
      : {};
  const reportCandidate = getReportCandidateFromRuntime(runtime);
  let safeReportTarget = null;
  try {
    safeReportTarget = reportPromotionDelegation.resolveSafeReportTarget({
      preProjectionSemanticCapabilityRuntime: runtime
    }).reportTarget;
  } catch (_err) {
    safeReportTarget = null;
  }
  return {
    evaluated: runtime.evaluated === true,
    status: runtime.capabilityShadowStatus || null,
    semanticCapabilityStatus: runtime.capabilityShadowStatus || null,
    capabilityToken: summary.capabilityToken || null,
    reportTarget: safeReportTarget || evaluationDecision.reportTarget || null,
    hasReportCandidate: !!reportCandidate,
    reportCandidateSummary: reportCandidate && reportCandidate.summary || null,
    reportCandidateProvenance: reportCandidate && reportCandidate.provenance || null
  };
}

function emitOwnerOrderingTrace(ctx, event) {
  const trace = ctx && ctx.ownerOrderingTrace && typeof ctx.ownerOrderingTrace === 'object'
    ? ctx.ownerOrderingTrace
    : null;
  if (!(trace && trace.enabled === true && typeof trace.sink === 'function')) return;

  const src = event && typeof event === 'object' ? event : {};
  const checkpoint = normalizeOwnerOrderingTraceToken(src.checkpoint, 80);
  if (!checkpoint || !OWNER_ORDERING_TRACE_CHECKPOINTS.has(checkpoint)) return;

  const out = { checkpoint };
  for (const key of OWNER_ORDERING_TRACE_STRING_FIELDS) {
    if (key === 'checkpoint') continue;
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const token = normalizeOwnerOrderingTraceToken(src[key], 120);
    if (token != null) out[key] = token;
  }
  for (const key of OWNER_ORDERING_TRACE_BOOLEAN_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    if (typeof src[key] === 'boolean') out[key] = src[key];
  }

  try {
    trace.sink(cloneJson(out));
  } catch (_err) {
    // Test-only observability must never affect message processing.
  }
}

function buildLocalStructuredTraceOptions(ctx, overrides) {
  const traceCtx = ctx && ctx.localStructuredTrace && typeof ctx.localStructuredTrace === 'object'
    ? ctx.localStructuredTrace
    : {};
  const extra = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    rootDir: extra.rootDir || traceCtx.rootDir || (ctx && ctx.rootDir) || null,
    outputPath: extra.outputPath || traceCtx.outputPath || null,
    mode: extra.mode || traceCtx.mode || null,
    runId: extra.runId || traceCtx.runId || null,
    traceId: extra.traceId || traceCtx.traceId || null
  };
}

function appendLocalStructuredTrace(ctx, checkpoint, payload, options) {
  const traceCtx = ctx && ctx.localStructuredTrace && typeof ctx.localStructuredTrace === 'object'
    ? ctx.localStructuredTrace
    : {};
  const tracePayload = Object.assign({}, payload && typeof payload === 'object' ? payload : {});
  if (tracePayload.traceId == null && traceCtx.traceId) tracePayload.traceId = traceCtx.traceId;
  if (tracePayload.providerMessageHash == null && traceCtx.providerMessageHash) {
    tracePayload.providerMessageHash = traceCtx.providerMessageHash;
  }
  if (tracePayload.providerDeliveryHash == null && traceCtx.providerDeliveryHash) {
    tracePayload.providerDeliveryHash = traceCtx.providerDeliveryHash;
  }
  if (tracePayload.providerEventHash == null && traceCtx.providerEventHash) {
    tracePayload.providerEventHash = traceCtx.providerEventHash;
  }
  localStructuredTrace.appendLocalTraceEvent(
    checkpoint,
    tracePayload,
    buildLocalStructuredTraceOptions(ctx, options)
  );
}

function toFiniteNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

function eventLogPath(rootDir, userId, dateStr) {
  return ds.userPath(rootDir, userId, 'data', 'events', `${dateStr}.jsonl`);
}

function newEventId() {
  return 'ev_' + crypto.randomBytes(6).toString('hex');
}

function newPhotoAttemptId() {
  return 'photo_attempt_' + crypto.randomBytes(6).toString('hex');
}

function normalizeProjectionToken(value, maxLength) {
  const text = normalizeTextValue(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 64);
  return /^[a-z0-9_:-]+$/i.test(bounded) ? bounded : null;
}

function compactProjectionObject(value) {
  const src = value && typeof value === 'object' ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function isSafeCortexProjectionSummary(result) {
  const safeResult = result && typeof result === 'object' ? result : {};
  const policyStatus = normalizeProjectionToken(safeResult.policy_status || safeResult.policyStatus, 32);
  const safePolicyStatus = policyStatus === 'valid'
    || policyStatus === 'validated'
    || policyStatus === 'fallback_required';
  return normalizeProjectionToken(safeResult.cortex_decision, 48) === 'handle_by_cortex'
    && safeResult.decision_valid === true
    && safeResult.reply_ownership_applied === true
    && normalizeProjectionToken(safeResult.write_policy || safeResult.writePolicy, 32) === 'no_write'
    && safeResult.canonical_write !== true
    && safeResult.pending_mutation !== true
    && safeResult.memory_mutation !== true
    && safeResult.report_mutation !== true
    && safePolicyStatus;
}

function buildSafeCortexDecisionProjectionSummary(result) {
  const safeResult = result && typeof result === 'object' ? result : {};
  const decision = normalizeProjectionToken(safeResult.cortex_decision, 48);
  if (!decision) return null;
  return compactProjectionObject({
    cortex_decision: decision,
    cortex_reason: normalizeProjectionToken(safeResult.cortex_reason, 48),
    decision_valid: safeResult.decision_valid === true,
    policy_status: normalizeProjectionToken(safeResult.policy_status || safeResult.policyStatus, 32),
    write_policy: normalizeProjectionToken(safeResult.write_policy || safeResult.writePolicy, 32),
    reply_ownership_applied: safeResult.reply_ownership_applied === true,
    confidence: normalizeProjectionToken(safeResult.confidence || safeResult.confidenceTier, 16),
    noWrite: normalizeProjectionToken(safeResult.write_policy || safeResult.writePolicy, 32) === 'no_write',
    noExecutorCall: isSafeCortexProjectionSummary(safeResult),
    noCanonicalMutation: safeResult.canonical_write !== true,
    noPendingMutation: safeResult.pending_mutation !== true,
    noReportMutation: safeResult.report_mutation !== true,
    noMemoryMutation: safeResult.memory_mutation !== true
  });
}

function buildSafeCortexPolicyValidationProjectionSummary(result) {
  if (!isSafeCortexProjectionSummary(result)) return null;
  return {
    projectionCapability: 'no_write_conversation_support',
    policyStatus: 'validated',
    semanticSupport: true,
    confidenceTier: normalizeProjectionToken(result && (result.confidence || result.confidenceTier), 16) || 'medium'
  };
}

function buildSafeSemanticCapabilityProjectionSummary(extras) {
  const safeExtras = extras && typeof extras === 'object' ? extras : {};
  const explicitSummary = safeExtras.safeSemanticCapabilitySummary
    && typeof safeExtras.safeSemanticCapabilitySummary === 'object'
    ? safeExtras.safeSemanticCapabilitySummary
    : (safeExtras.semanticCapabilitySummary
      && typeof safeExtras.semanticCapabilitySummary === 'object'
      ? safeExtras.semanticCapabilitySummary
      : null);
  if (explicitSummary) {
    return semanticCapabilityShadowRuntime.normalizeSemanticCapabilitySummary(explicitSummary);
  }

  const explicitDecision = safeExtras.safeSemanticCapabilityDecision
    && typeof safeExtras.safeSemanticCapabilityDecision === 'object'
    ? safeExtras.safeSemanticCapabilityDecision
    : (safeExtras.semanticCapabilityDecision
      && typeof safeExtras.semanticCapabilityDecision === 'object'
      ? safeExtras.semanticCapabilityDecision
      : null);
  if (!explicitDecision) return null;
  return semanticCapabilityShadowRuntime.buildSemanticCapabilitySummaryFromDecision(explicitDecision);
}

function isSafeProjectionSummarySourceRef(value) {
  const text = normalizeTextValue(value);
  if (!text) return false;
  const ref = text.toLowerCase();
  if (ref.length < 8 || ref.length > 96) return false;
  if (!/^[a-z][a-z0-9_-]{1,15}:[a-z0-9][a-z0-9:_-]{5,79}$/.test(ref)) return false;
  if (/^[a-z][a-z0-9_-]{1,15}:[0-9]+$/.test(ref)) return false;
  return true;
}

function normalizeProjectionSummaryConfidenceBand(value) {
  const confidence = normalizeProjectionToken(value, 16);
  if (confidence === 'high' || confidence === 'medium' || confidence === 'low') return confidence;
  return 'unknown';
}

function mapProjectionSummaryCapability(value) {
  const capability = normalizeProjectionToken(value, 64);
  if (capability === 'no_write_conversation_support') return capability;
  if (capability === 'report_generation') return capability;
  return 'unknown_or_insufficient_signal';
}

function buildProjectionSummarySourceRef(projectionStatus, capabilityToken, projectionSource) {
  const safeStatus = normalizeProjectionToken(projectionStatus, 16) || 'strong';
  const safeCapability = normalizeProjectionToken(capabilityToken, 48) || 'unknown_or_insufficient_signal';
  const safeSource = normalizeProjectionToken(projectionSource, 32) || 'validated_projection';
  return `capproj:${safeStatus}_${safeCapability}_${safeSource}`.slice(0, 96);
}

function validateSafeCapabilityProjectionSummary(summary) {
  const safeSummary = summary && typeof summary === 'object' ? summary : null;
  if (!safeSummary) return null;
  if (Object.keys(safeSummary).length !== 7) return null;
  if (safeSummary.schemaVersion !== ORCH_CAPABILITY_PROJECTION_SUMMARY_SCHEMA_VERSION) return null;
  if (safeSummary.projectionStatus !== 'strong' && safeSummary.projectionStatus !== 'advisory') return null;
  if (!ORCH_CAPABILITY_PROJECTION_SUMMARY_CAPABILITIES.has(safeSummary.capabilityToken)) return null;
  if (!ORCH_CAPABILITY_PROJECTION_SUMMARY_PROVENANCE.has(safeSummary.provenanceToken)) return null;
  if (!ORCH_CAPABILITY_PROJECTION_SUMMARY_CONFIDENCE.has(safeSummary.confidenceBand)) return null;
  if (!isSafeProjectionSummarySourceRef(safeSummary.sourceRef)) return null;
  if (safeSummary.forbiddenFieldCount !== 0) return null;
  return safeSummary;
}

function buildCapabilityProjectionSummaryFromValidatedProjection(projection) {
  const safeProjection = projection && typeof projection === 'object' ? projection : null;
  if (!safeProjection) return null;
  if (normalizeTextValue(safeProjection.schemaVersion) !== 'cortex_capability_projection.v1') {
    return null;
  }

  const projectionStatus = normalizeProjectionToken(safeProjection.projectionStatus, 16);
  const projectionSource = normalizeProjectionToken(safeProjection.projectionSource, 48);
  const semanticSignalSource = normalizeProjectionToken(safeProjection.semanticSignalSource, 48);
  if (projectionStatus !== 'strong' && projectionStatus !== 'advisory') return null;
  if (!projectionSource || projectionSource === 'legacy_route_metadata_only' || projectionSource === 'insufficient_signal') {
    return null;
  }
  if (!semanticSignalSource || semanticSignalSource === 'none') return null;
  if (safeProjection.metadataOnly === true) return null;

  const safety = safeProjection.safety && typeof safeProjection.safety === 'object'
    ? safeProjection.safety
    : {};
  if (safety.noWrite !== true
      || safety.noExecutorCall !== true
      || safety.noCanonicalMutation !== true
      || safety.noPendingMutation !== true
      || safety.noReportMutation !== true
      || safety.noMemoryMutation !== true) {
    return null;
  }

  const capabilityToken = mapProjectionSummaryCapability(safeProjection.capability);
  const summary = {
    schemaVersion: ORCH_CAPABILITY_PROJECTION_SUMMARY_SCHEMA_VERSION,
    projectionStatus,
    capabilityToken,
    provenanceToken: 'cortex_capability_projection',
    confidenceBand: normalizeProjectionSummaryConfidenceBand(safeProjection.confidenceTier),
    sourceRef: buildProjectionSummarySourceRef(projectionStatus, capabilityToken, projectionSource),
    forbiddenFieldCount: 0
  };
  return validateSafeCapabilityProjectionSummary(summary);
}

function resolveOrchShadowCapabilityProjectionSinkFromContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  return typeof ctx.orchShadowCapabilityProjectionSink === 'function'
    ? ctx.orchShadowCapabilityProjectionSink
    : null;
}

function emitOrchShadowCapabilityProjectionSummary(ctx, projectionTraceResult) {
  const sink = resolveOrchShadowCapabilityProjectionSinkFromContext(ctx);
  if (typeof sink !== 'function') return;
  const summary = buildCapabilityProjectionSummaryFromValidatedProjection(
    projectionTraceResult && projectionTraceResult.projection
  );
  if (!summary) return;
  try {
    sink(summary);
  } catch (_err) {
    // Shadow side-channel failures must never affect the legacy runtime path.
  }
}

function buildPrecomputedSemanticCapabilityFinalizeExtras(precomputedRuntime) {
  const runtime = precomputedRuntime && typeof precomputedRuntime === 'object'
    ? precomputedRuntime
    : null;
  if (!runtime || runtime.evaluated !== true) return null;
  return compactProjectionObject({
    precomputedSemanticCapabilityRuntime: runtime,
    semanticCapabilitySummary: runtime.semanticCapabilitySummary
  });
}

function buildSafeProjectionTraceInputs(ctx, state, response, extras) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const safeExtras = extras && typeof extras === 'object' ? extras : {};
  const route = safeExtras.route || safeResponse.route || null;
  const explicitCortexDecision = safeExtras.cortexDecision && typeof safeExtras.cortexDecision === 'object'
    ? safeExtras.cortexDecision
    : null;
  const explicitCortexPolicyValidation = safeExtras.cortexPolicyValidation && typeof safeExtras.cortexPolicyValidation === 'object'
    ? safeExtras.cortexPolicyValidation
    : null;
  const cortexResult = safeExtras.cortexArbiterResult && typeof safeExtras.cortexArbiterResult === 'object'
    ? safeExtras.cortexArbiterResult
    : (safeExtras.cortexDecisionSource && typeof safeExtras.cortexDecisionSource === 'object'
      ? safeExtras.cortexDecisionSource
      : null);

  let safeUnifiedSemanticEvent = null;
  try {
    safeUnifiedSemanticEvent = unifiedSemanticEventShadowRuntime.buildSafeUnifiedSemanticEventSummary({
      kind: 'message',
      ctx,
      state,
      route,
      response: safeResponse,
      safeUnifiedSemanticEvent: safeExtras.safeUnifiedSemanticEvent || null,
      unifiedSemanticEvent: safeExtras.unifiedSemanticEvent || null
    });
  } catch (_err) {
    safeUnifiedSemanticEvent = null;
  }

  return {
    cortexDecision: explicitCortexDecision || buildSafeCortexDecisionProjectionSummary(cortexResult),
    cortexPolicyValidation: explicitCortexPolicyValidation || buildSafeCortexPolicyValidationProjectionSummary(cortexResult),
    semanticCapabilitySummary: buildSafeSemanticCapabilityProjectionSummary(safeExtras),
    safeUnifiedSemanticEvent
  };
}

function summarizeResult(r) {
  if (r == null) return null;
  if (typeof r !== 'object') return { value: r };
  const out = {};
  for (const k of Object.keys(r)) {
    const v = r[k];
    if (k === 'meals' || k === 'entries' || k === 'items') {
      out[k + 'Count'] = Array.isArray(v) ? v.length : null;
      continue;
    }
    if (k === 'lifecycleDiagnostics') {
      out[k] = cloneJson(v);
      continue;
    }
    if (k === 'daily') { out.daily = '[daily]'; continue; }
    if (typeof v === 'object' && v !== null) out[k] = '[object]';
    else out[k] = v;
  }
  return out;
}

function compactSafeObject(value) {
  const src = value && typeof value === 'object' ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function hasTraceableTranscript(ctx) {
  return !!(ctx
    && ctx.originalMessageType === 'audio'
    && typeof ctx.inputText === 'string'
    && ctx.inputText.trim().length > 0);
}

function buildLangsmithInputSummary(ctx) {
  return compactSafeObject({
    messageType: normalizeTextValue(ctx && ctx.messageType),
    originalMessageType: normalizeTextValue(ctx && ctx.originalMessageType),
    effectiveSemanticMessageType: normalizeTextValue(ctx && ctx.effectiveSemanticMessageType),
    hasTranscript: hasTraceableTranscript(ctx),
    transcriptLength: hasTraceableTranscript(ctx) ? String(ctx.inputText).length : null,
    textLength: typeof (ctx && ctx.inputText) === 'string' ? String(ctx.inputText).length : null
  });
}

function buildLangsmithPendingSummary(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  const activePending = safeState.activePending && typeof safeState.activePending === 'object'
    ? safeState.activePending
    : null;
  const activeQuestion = safeState.sessionStateSummary
    && safeState.sessionStateSummary.activeQuestion
    && typeof safeState.sessionStateSummary.activeQuestion === 'object'
      ? safeState.sessionStateSummary.activeQuestion
      : null;
  return compactSafeObject({
    hasActivePending: !!activePending,
    activePendingType: normalizeTextValue(activePending && activePending.type),
    activeQuestionType: normalizeTextValue(activeQuestion && activeQuestion.type)
  });
}

function buildLangsmithProfileSummary(profileSemanticResult) {
  const safeResult = profileSemanticResult && typeof profileSemanticResult === 'object'
    ? profileSemanticResult
    : null;
  if (!safeResult) return null;
  return compactSafeObject({
    profileIntent: normalizeTextValue(safeResult.intent),
    profileApplied: safeResult.intent === 'profile_update'
  });
}

function buildLangsmithRouteSummary(route, routeSource) {
  const safeRoute = route && typeof route === 'object' ? route : null;
  const mealSemanticResult = safeRoute
    && ((safeRoute.entities && safeRoute.entities.mealSemantic) || safeRoute.semanticResult)
    && typeof (((safeRoute.entities && safeRoute.entities.mealSemantic) || safeRoute.semanticResult)) === 'object'
      ? ((safeRoute.entities && safeRoute.entities.mealSemantic) || safeRoute.semanticResult)
      : null;
  return compactSafeObject({
    routeIntent: normalizeTextValue(safeRoute && safeRoute.intent),
    legacyIntent: normalizeTextValue(safeRoute && safeRoute.intent),
    mealEvidenceIntent: normalizeTextValue(mealSemanticResult && mealSemanticResult.intent),
    fallbackReason: normalizeTextValue(safeRoute && safeRoute.fallbackReason),
    routeSource: normalizeTextValue(routeSource)
  });
}

function buildLangsmithCortexSummary(cortexResult, handledByCortex, beforeReason) {
  const safeResult = cortexResult && typeof cortexResult === 'object' ? cortexResult : null;
  return compactSafeObject({
    cortexDecision: normalizeTextValue(safeResult && safeResult.cortex_decision),
    cortexReason: normalizeTextValue(
      safeResult && (safeResult.cortex_reason || safeResult.validation_reason || safeResult.blocked_reason || safeResult.api_error)
    ) || normalizeTextValue(beforeReason),
    semanticFrontDecision: normalizeTextValue(safeResult && safeResult.cortex_decision),
    semanticFrontReason: normalizeTextValue(
      safeResult && (safeResult.cortex_reason || safeResult.validation_reason || safeResult.blocked_reason || safeResult.api_error)
    ),
    semanticFrontApplied: handledByCortex === true
  });
}

function responseHandledToken(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  return normalizeTextValue(result.handled)
    || normalizeTextValue(safeResponse.intent)
    || null;
}

function inferTracePendingCreated(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  if (typeof result.pendingCreated === 'boolean') return result.pendingCreated;
  const handled = responseHandledToken(safeResponse);
  return !!(handled && /(pending_created|pending_confirmation_created|clarification_open|followup_open)/.test(handled));
}

function inferTracePendingConfirmed(response) {
  const handled = responseHandledToken(response);
  return !!(handled && /(pending_confirmed|meal_logged_from_pending|photo_pending_confirmed)/.test(handled));
}

function inferTracePendingCancelled(response) {
  const handled = responseHandledToken(response);
  return !!(handled && /(cancel_pending|pending_cancelled|clarification_cancelled)/.test(handled));
}

function inferTraceWriteAttempted(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  if (result.canonical_write === true) return true;
  if (inferTracePendingCreated(safeResponse) || inferTracePendingConfirmed(safeResponse) || inferTracePendingCancelled(safeResponse)) {
    return false;
  }
  const handled = responseHandledToken(safeResponse);
  return !!(handled && /(logged|recorded|corrected|deleted)/.test(handled) && !/no_write/.test(handled));
}

function inferTraceDeleteAttempted(response) {
  const handled = responseHandledToken(response);
  return !!(handled && /(delete|deleted)/.test(handled));
}

function inferTraceReportAttempted(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const handled = responseHandledToken(safeResponse);
  return !!(
    normalizeTextValue(safeResponse.intent) === 'report'
    || normalizeTextValue(safeResponse.intent) === 'weekly_report'
    || (handled && /report/.test(handled))
  );
}

function inferTraceCanonicalMutationKind(response) {
  if (inferTraceDeleteAttempted(response)) return 'delete';
  if (inferTraceWriteAttempted(response)) return 'write';
  if (inferTraceReportAttempted(response)) return 'report';
  if (inferTracePendingCreated(response) || inferTracePendingConfirmed(response) || inferTracePendingCancelled(response)) {
    return 'pending';
  }
  return 'none';
}

function buildLangsmithFinalSummary(ctx, response, extras) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const safeExtras = extras && typeof extras === 'object' ? extras : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  const shadowRuntime = safeResponse.shadowRuntime && typeof safeResponse.shadowRuntime === 'object'
    ? safeResponse.shadowRuntime
    : null;
  const route = safeExtras.route && typeof safeExtras.route === 'object'
    ? safeExtras.route
    : (safeResponse.route && typeof safeResponse.route === 'object' ? safeResponse.route : null);
  const traceMutationKind = inferTraceCanonicalMutationKind(safeResponse);
  return compactSafeObject(Object.assign(
    {},
    buildLangsmithInputSummary(ctx),
    buildLangsmithRouteSummary(route, safeExtras.routeSource || 'resolved_dispatch'),
    {
      replyKind: resolveFinalResponseSourceValue(safeResponse),
      pendingCreated: inferTracePendingCreated(safeResponse),
      pendingConfirmed: inferTracePendingConfirmed(safeResponse),
      pendingCancelled: inferTracePendingCancelled(safeResponse),
      writeAttempted: inferTraceWriteAttempted(safeResponse),
      deleteAttempted: inferTraceDeleteAttempted(safeResponse),
      reportAttempted: inferTraceReportAttempted(safeResponse),
      canonicalMutationKind: traceMutationKind,
      outboxAttempted: !!(result.outboxId || result.outboxAttempted),
      semanticFrontDecision: normalizeTextValue(
        result.s6Takeover
        || result.s6AdaptiveConversation
        || (safeResponse.semanticFrontController && safeResponse.semanticFrontController.mode)
      ),
      semanticFrontApplied: !!(result.s6Takeover || result.s6AdaptiveConversation),
      tcoreDecision: normalizeTextValue(
        shadowRuntime && shadowRuntime.takeover && shadowRuntime.takeover.outcome
      ),
      tcorePhase: normalizeTextValue(
        shadowRuntime && shadowRuntime.takeover && shadowRuntime.takeover.mode
      )
    }
  ));
}

function maybeRecordLangsmithCheckpoint(ctx, stage, fields) {
  if (!ctx || !ctx.langsmithTrace) return false;
  return langsmithTrace.recordCheckpoint(
    ctx.langsmithTrace,
    stage,
    compactSafeObject(Object.assign({
      traceId: ctx.langsmithTrace.traceId || null
    }, fields)),
    { timestamp: ctx.tsIso }
  );
}

function maybeFinalizeLangsmithTrace(ctx, summary) {
  if (!ctx || !ctx.langsmithTrace) return;
  langsmithTrace.finalizeTrace(ctx.langsmithTrace, compactSafeObject(Object.assign({
    traceId: ctx.langsmithTrace.traceId || null
  }, summary)));
}

function maybeRecordLangsmithDiagnosticEvent(ctx, name, fields) {
  if (!ctx || !ctx.langsmithTrace) return false;
  return langsmithDiagnostics.recordDiagnosticEvent(name, fields, {
    traceSession: ctx.langsmithTrace
  });
}

function withLangsmithDiagnosticSpan(ctx, name, fields, fn, options) {
  if (!ctx || !ctx.langsmithTrace) return fn();
  const opts = options && typeof options === 'object' ? options : {};
  return langsmithDiagnostics.withDiagnosticSpan(name, fields, fn, Object.assign({}, opts, {
    traceSession: ctx.langsmithTrace
  }));
}

function buildDiagnosticInboundSummary(ctx) {
  return {
    status: 'received',
    messageType: normalizeTextValue(ctx && ctx.messageType),
    originalMessageType: normalizeTextValue(ctx && ctx.originalMessageType),
    modality: normalizeTextValue(ctx && ctx.messageType),
    effectiveModality: normalizeTextValue(ctx && ctx.effectiveSemanticMessageType || ctx && ctx.messageType),
    hasTranscript: hasTraceableTranscript(ctx),
    textLength: typeof (ctx && ctx.inputText) === 'string' ? String(ctx.inputText).length : null,
    transcriptLength: hasTraceableTranscript(ctx) ? String(ctx.inputText).length : null,
    sourceRef: ctx && ctx.sourceMessageId || null
  };
}

function buildDiagnosticModalitySummary(ctx) {
  return {
    status: 'resolved',
    messageType: normalizeTextValue(ctx && ctx.messageType),
    originalMessageType: normalizeTextValue(ctx && ctx.originalMessageType),
    modality: normalizeTextValue(ctx && ctx.messageType),
    effectiveModality: normalizeTextValue(ctx && ctx.effectiveSemanticMessageType || ctx && ctx.messageType),
    hasTranscript: hasTraceableTranscript(ctx),
    transcriptLength: hasTraceableTranscript(ctx) ? String(ctx.inputText).length : null
  };
}

function buildDiagnosticActiveStateSummary(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  const activePending = safeState.activePending && typeof safeState.activePending === 'object'
    ? safeState.activePending
    : null;
  const activeQuestion = safeState.sessionStateSummary
    && safeState.sessionStateSummary.activeQuestion
    && typeof safeState.sessionStateSummary.activeQuestion === 'object'
      ? safeState.sessionStateSummary.activeQuestion
      : null;
  return {
    status: 'snapshot',
    activePending: !!activePending,
    activeQuestion: !!activeQuestion,
    pendingType: normalizeTextValue(activePending && activePending.type),
    activeQuestionType: normalizeTextValue(activeQuestion && activeQuestion.type),
    pendingState: normalizeTextValue(activePending && activePending.status),
    lifecycleStage: inferLifecycleStage(state, null),
    pendingRef: activePending && activePending.pendingId || null,
    lifecycleRef: activeQuestion && (activeQuestion.lifecycleId || activeQuestion.id)
      || activePending && activePending.pendingId
      || null
  };
}

function buildDiagnosticLegacyRouteSummary(route, routeSource) {
  const safeRoute = route && typeof route === 'object' ? route : null;
  const mealSemanticResult = safeRoute
    && safeRoute.semanticResult
    && typeof safeRoute.semanticResult === 'object'
      ? safeRoute.semanticResult
      : null;
  return {
    status: safeRoute ? 'resolved' : 'not_available',
    decisionOwner: safeRoute ? 'legacy_router' : 'not_available',
    routeIntent: normalizeTextValue(safeRoute && safeRoute.intent),
    legacyIntent: normalizeTextValue(safeRoute && safeRoute.intent),
    semanticClass: normalizeTextValue(mealSemanticResult && mealSemanticResult.intent),
    routeSource: normalizeTextValue(routeSource) || (safeRoute ? 'legacy_router' : 'not_available'),
    blockedReason: safeRoute ? null : 'not_available'
  };
}

function buildDiagnosticCortexDecisionSummary(cortexResult, handledByCortex, beforeReason) {
  const safeResult = cortexResult && typeof cortexResult === 'object' ? cortexResult : null;
  return {
    status: safeResult ? 'available' : 'not_available',
    decisionOwner: safeResult ? 'cortex_top_level' : 'not_available',
    decisionStatus: handledByCortex ? 'handled' : (safeResult ? 'delegated' : 'not_available'),
    semanticDecision: normalizeTextValue(safeResult && safeResult.cortex_decision),
    semanticClass: normalizeTextValue(safeResult && safeResult.cortex_decision),
    blockedReason: normalizeTextValue(
      safeResult && (safeResult.blocked_reason || safeResult.validation_reason || safeResult.api_error)
    ) || normalizeTextValue(beforeReason) || (safeResult ? null : 'not_available'),
    responseFamily: handledByCortex ? 'cortex_reply' : null
  };
}

function buildUnavailableCortexDecisionSummary(reason) {
  return {
    status: 'not_available',
    decisionOwner: 'not_available',
    decisionStatus: 'not_available',
    blockedReason: normalizeTextValue(reason) || 'not_available'
  };
}

function buildDiagnosticExecutorSummary(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const handled = responseHandledToken(safeResponse);
  return {
    status: 'summarized',
    mutationOwner: inferTraceCanonicalMutationKind(safeResponse) === 'none' ? 'legacy_noop' : 'legacy_runtime',
    operation: inferTraceCanonicalMutationKind(safeResponse),
    operationStatus: inferTraceWriteAttempted(safeResponse)
      ? 'write'
      : inferTraceDeleteAttempted(safeResponse)
        ? 'delete'
        : inferTraceReportAttempted(safeResponse)
          ? 'report'
          : inferTracePendingCreated(safeResponse) || inferTracePendingConfirmed(safeResponse) || inferTracePendingCancelled(safeResponse)
            ? 'pending'
            : 'noop',
    canonicalMutationKind: inferTraceCanonicalMutationKind(safeResponse),
    pendingCreated: inferTracePendingCreated(safeResponse),
    pendingConfirmed: inferTracePendingConfirmed(safeResponse),
    pendingCancelled: inferTracePendingCancelled(safeResponse),
    writeAttempted: inferTraceWriteAttempted(safeResponse),
    deleteAttempted: inferTraceDeleteAttempted(safeResponse),
    reportAttempted: inferTraceReportAttempted(safeResponse),
    handledToken: handled
  };
}

function buildDiagnosticFinalResponseSummary(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  return {
    status: 'selected',
    decisionOwner: resolveFinalResponseSourceClass(safeResponse),
    responseFamily: resolveFinalResponseSourceValue(safeResponse),
    replyKind: resolveFinalResponseSourceValue(safeResponse),
    finalIntent: normalizeTextValue(safeResponse.intent),
    handledToken: responseHandledToken(safeResponse)
  };
}

function buildDiagnosticOutboxSummary(response) {
  const result = response && response.result && typeof response.result === 'object'
    ? response.result
    : {};
  return {
    status: 'summarized',
    outboxStatus: result.outboxId
      ? 'queued'
      : result.outboxAttempted
        ? 'attempted'
        : 'not_available',
    operationStatus: result.outboxId || result.outboxAttempted ? 'available' : 'not_available'
  };
}

function buildUnavailableTcoreRequestSummary() {
  return {
    status: 'not_available',
    decisionOwner: 'not_available',
    decisionStatus: 'not_available',
    blockedReason: 'not_available'
  };
}

function buildUnavailableTcorePlanSummary() {
  return {
    status: 'not_available',
    decisionOwner: 'not_available',
    emitter: 'not_available',
    operation: 'not_available',
    operationStatus: 'not_available',
    blockedReason: 'not_available'
  };
}

function buildDiagnosticOwnerFailureSummary(response, planSummary, extras) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const safeExtras = extras && typeof extras === 'object' ? extras : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  const handled = responseHandledToken(safeResponse);
  const plan = planSummary && typeof planSummary === 'object' ? planSummary : null;

  if (plan && (plan.operationStatus === 'blocked' || plan.operationStatus === 'hold')) {
    return {
      status: 'present',
      decisionOwner: plan.decisionOwner || 'tcore_shadow',
      failureStatus: plan.operationStatus,
      operationStatus: plan.operationStatus,
      blockedReason: plan.blockedReason || null,
      holdReason: plan.holdReason || null
    };
  }

  if (result.invalidEstimateGuard === true) {
    return {
      status: 'present',
      decisionOwner: 'legacy_router',
      failureStatus: 'hold',
      operationStatus: 'hold',
      holdReason: 'invalid_estimate_guard'
    };
  }

  if (handled === 'fallback' || normalizeTextValue(safeResponse.intent) === 'fallback') {
    return {
      status: 'present',
      decisionOwner: 'legacy_router',
      failureStatus: 'fallback',
      operationStatus: 'fallback',
      blockedReason: normalizeTextValue(safeExtras.route && safeExtras.route.fallbackReason) || 'legacy_route_fallback'
    };
  }

  return null;
}

function isLifecycleHandledValue(handled) {
  const normalizedHandled = normalizeTextValue(handled);
  if (!normalizedHandled) return false;
  return tokenHas(normalizedHandled, 'clarification')
    || tokenHas(normalizedHandled, 'pending')
    || tokenHas(normalizedHandled, 'invalid_estimate')
    || tokenHas(normalizedHandled, 'confirm_forwarded')
    || tokenHas(normalizedHandled, 'followup_open');
}

function inferLifecycleStage(state, handled) {
  const normalizedHandled = normalizeTextValue(handled);
  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  const activePending = state && state.activePending || null;
  if (activeQuestion && activePending) return 'active_clarification_with_pending';
  if (activeQuestion) return 'active_clarification';
  if (activePending) {
    return normalizeTextValue(activePending.status) === 'awaiting_confirmation'
      ? 'awaiting_confirmation'
      : 'pending_reply';
  }
  if (normalizedHandled && normalizedHandled.startsWith('meal_clarification_controller_v3')) {
    return 'meal_clarification_controller_v3';
  }
  if (normalizedHandled && normalizedHandled.startsWith('meal_clarification_v2')) {
    return 'meal_clarification_v2';
  }
  if (normalizedHandled && tokenHas(normalizedHandled, 'invalid_estimate')) {
    return 'invalid_estimate_guard';
  }
  if (normalizedHandled && tokenHas(normalizedHandled, 'pending')) {
    return 'pending_reply';
  }
  return null;
}

function inferLifecycleHasReliableEstimate(result, extras) {
  const res = result && typeof result === 'object' ? result : {};
  if (typeof extras === 'object' && extras && typeof extras.hasReliableEstimate === 'boolean') {
    return extras.hasReliableEstimate;
  }
  if (res.invalidEstimateGuard === true) return false;
  const handled = normalizeTextValue(res.handled);
  if (!handled) return null;
  if (tokenHas(handled, 'pending_confirmation') || handled === 'meal_pending_confirmed') return true;
  return null;
}

function inferLifecycleReasonCode(state, result, pendingReply) {
  const res = result && typeof result === 'object' ? result : {};
  const handled = normalizeTextValue(res.handled);
  const pendingReplyClass = normalizeTextValue(pendingReply && pendingReply.responseClass);
  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  const activePending = state && state.activePending || null;
  if (res.invalidEstimateGuard === true) return 'invalid_estimate_guard';
  if (handled === 'meal_lifecycle_unrelated_deferral') {
    if (activeQuestion) return 'active_clarification_unrelated_deferral';
    if (activePending) return 'awaiting_confirmation_unrelated_deferral';
  }
  if (pendingReplyClass === pendingReplyUnderstanding.RESPONSE_CLASSES.UNRELATED) {
    if (activeQuestion) return 'active_clarification_unrelated_passthrough';
    if (activePending) return 'awaiting_confirmation_unrelated_passthrough';
  }
  if (normalizeTextValue(res.outcome)) return normalizeTextValue(res.outcome);
  return handled || null;
}

function inferLifecycleNoWrite(response) {
  const handled = normalizeTextValue(response && response.result && response.result.handled);
  if (handled === 'conversational_no_write'
      || handled === 'meal_lifecycle_unrelated_deferral'
      || handled === 'fallback'
      || handled === 'cortex_top_level_no_write') return true;
  if (handled && (
    tokenHas(handled, 'invalid_estimate')
    || tokenHas(handled, 'clarification')
    || tokenHas(handled, 'pending_confirmation')
    || tokenHas(handled, 'pending_open')
    || tokenHas(handled, 'followup_open')
  )) {
    return true;
  }
  const outcome = providerDeliveryOutcomeFromResult(response);
  if (!outcome || !outcome.canonicalEffect) return null;
  return outcome.canonicalEffect === 'none'
    || outcome.canonicalEffect === 'pending_write'
    || outcome.canonicalEffect === 'report_no_write'
    || outcome.canonicalEffect === 'duplicate_noop';
}

function buildLifecycleDiagnostics(ctx, state, response, extras) {
  const res = response && response.result && typeof response.result === 'object' ? response.result : null;
  const handled = normalizeTextValue(res && res.handled);
  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  const activePending = state && state.activePending || null;
  const shouldObserve = !!(
    activeQuestion
    || activePending
    || isLifecycleHandledValue(handled)
    || extras && extras.controllerResult
  );
  if (!shouldObserve) return null;

  const pendingReply = extras && extras.pendingReply
    ? extras.pendingReply
    : (canUseTextSemanticRouting(ctx) && (activeQuestion || activePending)
      ? pendingReplyUnderstanding.classifyPendingReply(ctx.inputText)
      : null);

  return compactSafeObject({
    handled,
    outcome: normalizeTextValue(res && res.outcome),
    lifecycleStage: inferLifecycleStage(state, handled),
    pendingReplyClass: normalizeTextValue(pendingReply && pendingReply.responseClass),
    activeQuestionType: normalizeTextValue(activeQuestion && activeQuestion.type),
    activeQuestionExpectedAnswerType: normalizeTextValue(activeQuestion && activeQuestion.expectedAnswerType),
    pendingStatus: normalizeTextValue(activePending && activePending.status),
    pendingType: normalizeTextValue(res && res.type || activePending && activePending.type),
    controllerMode: normalizeTextValue(res && res.controllerMode),
    controllerOutcome: normalizeTextValue(res && res.outcome || extras && extras.controllerResult && extras.controllerResult.outcome),
    invalidEstimateGuard: res && res.invalidEstimateGuard === true ? true : null,
    repairAttempted: typeof (res && res.repairAttempted) === 'boolean'
      ? res.repairAttempted
      : (typeof (extras && extras.repairAttempted) === 'boolean' ? extras.repairAttempted : null),
    repairRouteIntent: normalizeTextValue(res && res.repairRouteIntent || extras && extras.repairRouteIntent),
    hasReliableEstimate: inferLifecycleHasReliableEstimate(res, extras),
    noWrite: inferLifecycleNoWrite(response),
    reasonCode: inferLifecycleReasonCode(state, res, pendingReply)
  });
}

function buildObservedParsedSummary(route, response, diagnostics) {
  const safeRoute = route && typeof route === 'object' ? route : null;
  const safeResponse = response && typeof response === 'object' ? response : {};
  if (safeRoute) {
    return compactSafeObject({
      intent: normalizeTextValue(safeRoute.intent),
      confidence: typeof safeRoute.confidence === 'number' ? safeRoute.confidence : null,
      entities: safeRoute.entities,
      pendingReplyClass: diagnostics && diagnostics.pendingReplyClass || null
    });
  }
  return compactSafeObject({
    intent: normalizeTextValue(safeResponse.intent),
    pendingReplyClass: diagnostics && diagnostics.pendingReplyClass || null,
    controllerMode: diagnostics && diagnostics.controllerMode || null,
    controllerOutcome: diagnostics && diagnostics.controllerOutcome || null
  });
}

function ensureCortexProbeTrace(ctx) {
  if (!ctx || typeof ctx !== 'object') return {};
  if (!ctx._cortexProbe || typeof ctx._cortexProbe !== 'object') {
    ctx._cortexProbe = {
      cortexAttempted: false,
      cortexHandled: false,
      legacyRan: false
    };
  }
  return ctx._cortexProbe;
}

function buildCortexProbeStateSnapshot(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  const activePending = safeState.activePending && typeof safeState.activePending === 'object'
    ? safeState.activePending
    : null;
  const activeQuestion = safeState.sessionStateSummary
    && safeState.sessionStateSummary.activeQuestion
    && typeof safeState.sessionStateSummary.activeQuestion === 'object'
      ? safeState.sessionStateSummary.activeQuestion
      : null;

  return {
    activePending: !!activePending,
    awaitingConfirmation: !!(activePending && activePending.status === 'awaiting_confirmation'),
    activeQuestion: !!activeQuestion,
    activeQuestionType: normalizeTextValue(activeQuestion && activeQuestion.type),
    pendingType: normalizeTextValue(activePending && (activePending.type || activePending.pendingType))
  };
}

function buildCortexProbeEnvSnapshot() {
  return {
    cortexTopLevelArbiterMode: normalizeTextValue(process.env.CORTEX_TOP_LEVEL_ARBITER_MODE),
    veraCortex1aTimeoutMs: normalizeTextValue(process.env.VERA_CORTEX_1A_TIMEOUT_MS),
    s6FrontControllerMode: normalizeTextValue(process.env.S6_FRONT_CONTROLLER_MODE),
    s6AdaptiveConversationMode: normalizeTextValue(process.env.S6_ADAPTIVE_CONVERSATION_MODE),
    s6AllowNoWriteTakeover: normalizeTextValue(process.env.S6_ALLOW_NO_WRITE_TAKEOVER),
    s6AllowAdaptiveConversationTakeover: normalizeTextValue(process.env.S6_ALLOW_ADAPTIVE_CONVERSATION_TAKEOVER),
    s6AllowAdaptiveConversationReplyOwnership: normalizeTextValue(process.env.S6_ALLOW_ADAPTIVE_CONVERSATION_REPLY_OWNERSHIP),
    geminiApiKeyState: cortexRuntimeProbe.envSetState(
      process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''
    )
  };
}

function emitMessageProcessingEnteredProbe(ctx, state) {
  if (!ctx || !ctx.rootDir) return;
  const trace = ensureCortexProbeTrace(ctx);
  cortexRuntimeProbe.logEvent(ctx.rootDir, Object.assign({
    timestamp: ctx.tsIso,
    eventKind: 'message_processing_entered',
    userId: ctx.userId,
    messageType: ctx.messageType,
    debugProbeEnabled: cortexRuntimeProbe.isEnabled()
  }, buildCortexProbeEnvSnapshot(), buildCortexProbeStateSnapshot(state), cortexRuntimeProbe.buildTextSummary(
    ctx.messageType === 'audio' ? ctx.inputText : ctx.rawMessage,
    'message'
  )));
  trace.entered = true;
}

function determineCortexBeforeCall(reason, ctx, mode) {
  if (mode !== cortexTopLevelTextArbiter.MODE_NO_WRITE_TAKEOVER) return reason || 'mode_off';
  if (!cortexTopLevelTextArbiter.isEffectiveTextEligible(ctx)) return reason || 'non_text_message_type';
  if (ctx.identityWasMissing) return reason || 'access_gate_blocked';
  return null;
}

function resolveFinalResponseSourceClass(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  const responseSource = normalizeTextValue(result.responseSource);
  const intent = normalizeTextValue(safeResponse.intent);
  const handled = normalizeTextValue(result.handled);

  if (responseSource === cortexTopLevelTextArbiter.CORTEX_RESPONSE_SOURCE
      || intent === 'cortex_top_level_no_write'
      || handled === 'cortex_top_level_no_write') {
    return 'cortex_top_level';
  }
  if (responseSource === 's6_adaptive_conversation') return 's6_adaptive';
  if (handled === 'fallback' || intent === 'fallback') return 'fallback';
  if (handled === 'no_food_no_write' || intent === 'no_food') return 'no_food';
  if ((handled && tokenHas(handled, 'meal_correction')) || intent === 'meal_correction') {
    return 'meal_correction';
  }
  if (safeResponse.responseText != null) return 'legacy_response_builder';
  return 'unknown';
}

function resolveFinalResponseSourceValue(response) {
  const safeResponse = response && typeof response === 'object' ? response : {};
  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  return normalizeTextValue(result.responseSource)
    || normalizeTextValue(safeResponse.intent)
    || normalizeTextValue(result.handled)
    || 'unknown';
}

function finalizeObservedProcessResponse(ctx, state, response, extras) {
  const safeResponse = response && typeof response === 'object' ? response : null;
  if (!safeResponse) return response;
  const safeExtras = Object.assign(
    {},
    buildPrecomputedSemanticCapabilityFinalizeExtras(
      extras && typeof extras === 'object'
        ? extras.precomputedSemanticCapabilityRuntime
        : null
    ) || {},
    extras && typeof extras === 'object' ? extras : {},
  );
  let shadowObservation = null;
  maybeRecordLangsmithCheckpoint(ctx, 'pending_snapshot', buildLangsmithPendingSummary(state));
  maybeRecordLangsmithCheckpoint(
    ctx,
    'dispatch_summary',
    buildLangsmithRouteSummary(
      safeExtras.route || safeResponse.route || null,
      safeExtras.routeSource || 'resolved_dispatch'
    )
  );
  maybeRecordLangsmithCheckpoint(ctx, 'mutation_summary', buildLangsmithFinalSummary(ctx, safeResponse, safeExtras));
  const safeProjectionTraceInputs = buildSafeProjectionTraceInputs(ctx, state, safeResponse, safeExtras);
  const diagnostics = buildLifecycleDiagnostics(ctx, state, safeResponse, safeExtras);
  if (diagnostics && safeResponse.result && typeof safeResponse.result === 'object') {
    safeResponse.result.lifecycleDiagnostics = diagnostics;
  }

  try {
    shadowObservation = transactionManagerShadowObserver.observeMessageTransaction({
      rootDir: ctx.rootDir,
      ctx,
      state,
      response: safeResponse,
      route: safeExtras.route || safeResponse.route || null,
      semantic: Object.prototype.hasOwnProperty.call(safeExtras, 'semantic')
        ? safeExtras.semantic
        : (safeExtras.route && safeExtras.route.semanticResult || null)
    });
  } catch (_err) {
    // Shadow observation must never affect the legacy runtime path.
  }

  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'tcore_transaction_request',
    shadowObservation && shadowObservation.diagnosticRequestSummary
      ? shadowObservation.diagnosticRequestSummary
      : buildUnavailableTcoreRequestSummary()
  );
  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'tcore_execution_plan',
    shadowObservation && shadowObservation.diagnosticPlanSummary
      ? shadowObservation.diagnosticPlanSummary
      : buildUnavailableTcorePlanSummary()
  );
  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'executor_or_mutation_result',
    buildDiagnosticExecutorSummary(safeResponse)
  );
  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'final_response_selection',
    buildDiagnosticFinalResponseSummary(safeResponse)
  );
  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'outbox_summary',
    buildDiagnosticOutboxSummary(safeResponse)
  );
  const finalRoute = safeExtras.route && safeExtras.route.intent
    ? safeExtras.route.intent
    : safeResponse.route && safeResponse.route.intent
      ? safeResponse.route.intent
      : safeResponse.intent || null;
  const responseOwner = safeResponse.route
    && safeResponse.route.reportPromotion
    && safeResponse.route.reportPromotion.owner
    ? safeResponse.route.reportPromotion.owner
    : resolveFinalResponseSourceValue(safeResponse);
  const canonicalMutationKind = inferTraceCanonicalMutationKind(safeResponse);
  emitOwnerOrderingTrace(ctx, {
    checkpoint: 'final_response_selected',
    currentRoute: safeExtras.route && safeExtras.route.intent || safeResponse.intent || null,
    effectiveRoute: finalRoute,
    owner: responseOwner,
    finalOwner: responseOwner,
    responseOwner,
    finalRoute,
    writePolicy: safeResponse.result && safeResponse.result.writePolicy || null,
    canonicalMutationKind
  });
  appendLocalStructuredTrace(ctx, 'final_response_selected', Object.assign({
    provider: ctx.provider,
    messageType: ctx.messageType,
    responseOwner,
    finalRoute,
    intent: safeResponse.intent || null,
    responseSource: resolveFinalResponseSourceValue(safeResponse),
    responseText: typeof safeResponse.responseText === 'string' ? safeResponse.responseText : null,
    writePolicy: safeResponse.result && safeResponse.result.writePolicy || null,
    canonicalMutationKind
  }, buildReportQualityFinalizationTraceProjection(safeResponse)));
  appendLocalStructuredTrace(ctx, 'canonical_mutation_check', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    finalRoute,
    canonicalMutationKind,
    writePolicy: safeResponse.result && safeResponse.result.writePolicy || null
  });
  const ownerFailureSummary = buildDiagnosticOwnerFailureSummary(
    safeResponse,
    shadowObservation && shadowObservation.diagnosticPlanSummary
      ? shadowObservation.diagnosticPlanSummary
      : null,
    safeExtras
  );
  if (ownerFailureSummary) {
    maybeRecordLangsmithDiagnosticEvent(ctx, 'owner_failure_summary', ownerFailureSummary);
  }

  appendEvent(ctx.rootDir, ctx.userId, ctx.dateStr, {
    eventId: newEventId(),
    timestamp: ctx.tsIso,
    type: normalizeTextValue(safeExtras.eventType || safeResponse.intent) || 'unknown',
    source: ctx.source,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    messageType: ctx.messageType,
    rawMessage: ctx.rawMessage,
    transcribedText: ctx.messageType === 'audio' ? ctx.inputText : null,
    transcriptionConfidence: ctx.transcriptionConfidence || null,
    parsed: buildObservedParsedSummary(safeExtras.route || null, safeResponse, diagnostics),
    semantic: Object.prototype.hasOwnProperty.call(safeExtras, 'semantic')
      ? safeExtras.semantic
      : (safeExtras.route && safeExtras.route.semanticResult || null),
    result: summarizeResult(safeResponse.result)
  });

  const result = safeResponse.result && typeof safeResponse.result === 'object' ? safeResponse.result : {};
  const trace = ensureCortexProbeTrace(ctx);
  cortexRuntimeProbe.logEvent(ctx.rootDir, Object.assign({
    timestamp: ctx.tsIso,
    eventKind: 'final_response_selected',
    userId: ctx.userId,
    messageType: ctx.messageType,
    finalResponseSource: resolveFinalResponseSourceValue(safeResponse),
    responseTextSourceClass: resolveFinalResponseSourceClass(safeResponse),
    finalIntent: normalizeTextValue(safeResponse.intent),
    finalHandled: normalizeTextValue(result.handled),
    cortexAttempted: trace.cortexAttempted === true,
    cortexHandled: trace.cortexHandled === true,
    legacyRan: trace.legacyRan === true,
    handledByCortex: trace.cortexHandled === true,
    noWrite: inferLifecycleNoWrite(safeResponse),
    canonical_write: typeof result.canonical_write === 'boolean' ? result.canonical_write : null,
    pending_mutation: typeof result.pending_mutation === 'boolean' ? result.pending_mutation : null,
    memory_mutation: typeof result.memory_mutation === 'boolean' ? result.memory_mutation : null,
    report_mutation: typeof result.report_mutation === 'boolean' ? result.report_mutation : null
  }, cortexRuntimeProbe.buildTextSummary(safeResponse.responseText || '', 'response')));

  emitUnifiedSemanticEventShadowTrace({
    kind: 'message',
    rootDir: ctx.rootDir,
    ctx,
    state,
    route: safeExtras.route || safeResponse.route || null,
    response: safeResponse
  });
  emitSemanticCapabilityShadowTrace({
    kind: 'message',
    rootDir: ctx.rootDir,
    ctx,
    state,
    route: safeExtras.route || safeResponse.route || null,
    response: safeResponse,
    capabilityContext: state && state.cortexContextPacket || null,
    shadowMode: ctx.semanticCapabilityShadowMode,
    semanticCapabilityAdapterMode: ctx.semanticCapabilityAdapterMode,
    adapter: ctx.semanticCapabilityShadowAdapter,
    semanticCapabilityLlmClient: ctx.semanticCapabilityLlmClient || null,
    fetch: ctx.semanticCapabilityFetch || null,
    semanticCapabilityModel: ctx.semanticCapabilityModel || null,
    timeoutMs: ctx.semanticCapabilityShadowTimeoutMs,
    traceSink: ctx.semanticCapabilityShadowTraceSink,
    precomputedRuntime: safeExtras.precomputedSemanticCapabilityRuntime || null
  });
  const projectionTraceResult = emitCortexCapabilityProjectionShadowTrace({
    kind: 'message',
    rootDir: ctx.rootDir,
    ctx,
    state,
    route: safeExtras.route || safeResponse.route || null,
    response: safeResponse,
    capabilityContext: state && state.cortexContextPacket || null,
    cortexDecision: safeProjectionTraceInputs.cortexDecision || null,
    cortexPolicyValidation: safeProjectionTraceInputs.cortexPolicyValidation || null,
    semanticCapabilitySummary: safeProjectionTraceInputs.semanticCapabilitySummary || null,
    safeUnifiedSemanticEvent: safeProjectionTraceInputs.safeUnifiedSemanticEvent || null
  });
  emitOrchShadowCapabilityProjectionSummary(ctx, projectionTraceResult);

  maybeFinalizeLangsmithTrace(ctx, buildLangsmithFinalSummary(ctx, safeResponse, safeExtras));

  return safeResponse;
}

function buildTakeoverDisplayQuantity(quantity) {
  const src = quantity && typeof quantity === 'object' ? quantity : {};
  const displayText = normalizeTextValue(src.displayText);
  if (displayText) return displayText;
  const numericValue = toFiniteNumber(src.value);
  const normalizedUnit = normalizeTextValue(src.unit) === 'gram' ? 'g' : normalizeTextValue(src.unit);
  if (!Number.isFinite(numericValue) || !normalizedUnit) return null;
  return nutrition.createDisplayQuantity(numericValue, normalizedUnit);
}

function buildTakeoverMealSummary(itemName, displayQuantity) {
  const safeName = normalizeTextValue(itemName);
  if (!safeName) return null;
  const safeDisplayQuantity = normalizeTextValue(displayQuantity);
  return safeDisplayQuantity ? `${safeDisplayQuantity} ${safeName}` : safeName;
}

function deriveTakeoverScaleFactor(baseItem, lifecycleDraft) {
  const safeBaseItem = baseItem && typeof baseItem === 'object' ? baseItem : {};
  const quantity = lifecycleDraft && lifecycleDraft.quantity && typeof lifecycleDraft.quantity === 'object'
    ? lifecycleDraft.quantity
    : {};
  const nextValue = toFiniteNumber(quantity.value);
  const semanticClass = normalizeTextValue(quantity.semanticClass);
  if (!Number.isFinite(nextValue) || nextValue <= 0) return null;

  if (semanticClass === 'gram_quantity' || normalizeTextValue(quantity.unit) === 'gram') {
    const baseGrams = toFiniteNumber(safeBaseItem.gramsEstimate);
    return Number.isFinite(baseGrams) && baseGrams > 0 ? nextValue / baseGrams : null;
  }

  const baseQuantity = toFiniteNumber(safeBaseItem.quantity);
  if (Number.isFinite(baseQuantity) && baseQuantity > 0) {
    return nextValue / baseQuantity;
  }

  return null;
}

function aggregatePendingMealDraftItems(items) {
  let hasAnyMacro = false;
  let totalKcal = 0;
  let totalProteinG = 0;
  let totalCarbsG = 0;
  let totalFatG = 0;

  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    if (item.estimatedCaloriesKcal != null) {
      totalKcal += Number(item.estimatedCaloriesKcal) || 0;
      hasAnyMacro = true;
    }
    if (item.estimatedProteinG != null) totalProteinG += Number(item.estimatedProteinG) || 0;
    if (item.estimatedCarbsG != null) totalCarbsG += Number(item.estimatedCarbsG) || 0;
    if (item.estimatedFatG != null) totalFatG += Number(item.estimatedFatG) || 0;
  }

  return {
    hasAnyMacro,
    totalKcal: hasAnyMacro ? Math.round(totalKcal) : null,
    totalProteinG: hasAnyMacro ? round1(totalProteinG) : null,
    totalCarbsG: hasAnyMacro ? round1(totalCarbsG) : null,
    totalFatG: hasAnyMacro ? round1(totalFatG) : null
  };
}

function applyScaledItemMacros(item, factor) {
  const scaled = Object.assign({}, item);
  if (!Number.isFinite(factor) || factor <= 0) return scaled;
  if (scaled.estimatedCaloriesKcal != null) scaled.estimatedCaloriesKcal = Math.round((Number(scaled.estimatedCaloriesKcal) || 0) * factor);
  if (scaled.estimatedProteinG != null) scaled.estimatedProteinG = round1((Number(scaled.estimatedProteinG) || 0) * factor);
  if (scaled.estimatedCarbsG != null) scaled.estimatedCarbsG = round1((Number(scaled.estimatedCarbsG) || 0) * factor);
  if (scaled.estimatedFatG != null) scaled.estimatedFatG = round1((Number(scaled.estimatedFatG) || 0) * factor);
  if (scaled.gramsEstimate != null) scaled.gramsEstimate = Math.round((Number(scaled.gramsEstimate) || 0) * factor);
  return scaled;
}

function buildPendingMealDraftFromTakeover(rootDir, pendingMealDraft, lifecycleDraft) {
  const baseDraft = pendingMealDraft && typeof pendingMealDraft === 'object' ? cloneJson(pendingMealDraft) : null;
  const safeLifecycleDraft = lifecycleDraft && typeof lifecycleDraft === 'object' ? cloneJson(lifecycleDraft) : null;
  if (!baseDraft || !safeLifecycleDraft) return null;
  if (Array.isArray(baseDraft.items) && baseDraft.items.length > 1) return null;
  const mergedDraftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(safeLifecycleDraft);
  const originalItem = Array.isArray(baseDraft.items) && baseDraft.items[0] && typeof baseDraft.items[0] === 'object'
    ? baseDraft.items[0]
    : null;
  const scaleReferenceItem = cloneJson(originalItem || {});
  const repairReferenceQuantity = baseDraft.repairContext
    && baseDraft.repairContext.previousQuantity
    && typeof baseDraft.repairContext.previousQuantity === 'object'
      ? baseDraft.repairContext.previousQuantity
      : null;
  if (!Number.isFinite(Number(scaleReferenceItem.quantity))
      && repairReferenceQuantity
      && Number.isFinite(Number(repairReferenceQuantity.value))) {
    scaleReferenceItem.quantity = Number(repairReferenceQuantity.value);
    if (normalizeTextValue(repairReferenceQuantity.unit) === 'gram') {
      scaleReferenceItem.gramsEstimate = Number(repairReferenceQuantity.value);
    }
  }
  const nextItem = Object.assign({}, cloneJson(originalItem || {}));
  const quantity = mergedDraftState.quantity && mergedDraftState.quantity.hasQuantity
    ? mergedDraftState.quantity
    : null;
  const identity = mergedDraftState.mealIdentity && mergedDraftState.mealIdentity.hasIdentity
    ? mergedDraftState.mealIdentity
    : null;
  const numericValue = toFiniteNumber(quantity && quantity.value);
  const normalizedUnit = normalizeTextValue(quantity && quantity.unit);
  const displayQuantity = buildTakeoverDisplayQuantity(quantity);

  if (identity && identity.mealName) {
    nextItem.name = identity.mealName;
    nextItem.displayName = identity.displayName || identity.mealName;
  }
  if (Number.isFinite(numericValue)) nextItem.quantity = numericValue;
  if (normalizedUnit) nextItem.unit = normalizedUnit === 'gram' ? 'g' : normalizedUnit;
  if (displayQuantity) {
    nextItem.displayQuantity = displayQuantity;
    nextItem.amountText = displayQuantity;
  }
  if (quantity) {
    nextItem.quantitySource = 'meal_clarification_v3_takeover';
    nextItem.quantityConfidence = quantity.requiresFollowup ? 'medium' : 'high';
  }
  if (normalizedUnit === 'gram' && Number.isFinite(numericValue)) {
    nextItem.gramsEstimate = Math.round(numericValue);
  }

  let updatedItem = cloneJson(nextItem);
  const syntheticRawText = buildTakeoverMealSummary(nextItem.name, nextItem.displayQuantity) || nextItem.name;
  const scaleFactor = quantity ? deriveTakeoverScaleFactor(scaleReferenceItem, mergedDraftState.draft) : null;
  if (normalizeTextValue(nextItem.name)) {
    const reconciled = nutrition.reconcileMealItemEstimate(rootDir, syntheticRawText, nextItem);
    updatedItem = reconciled && reconciled.item
      ? cloneJson(reconciled.item)
      : applyScaledItemMacros(nextItem, scaleFactor);
    if ((!reconciled || !reconciled.corrected) && Number.isFinite(scaleFactor) && scaleFactor > 0) {
      updatedItem = applyScaledItemMacros(updatedItem, scaleFactor);
    }
  } else if (Number.isFinite(scaleFactor) && scaleFactor > 0) {
    updatedItem = applyScaledItemMacros(updatedItem, scaleFactor);
  }
  if (identity && identity.mealName) {
    updatedItem.name = identity.mealName;
    updatedItem.displayName = identity.displayName || identity.mealName;
    updatedItem.label = normalizeTextValue(updatedItem.label) || updatedItem.displayName;
  }

  baseDraft.items = Array.isArray(baseDraft.items) ? cloneJson(baseDraft.items) : [];
  if (baseDraft.items.length) baseDraft.items[0] = updatedItem;
  else baseDraft.items.push(updatedItem);

  const aggregated = aggregatePendingMealDraftItems(baseDraft.items);
  const fallbackFactor = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : null;

  baseDraft.totalKcal = aggregated.totalKcal != null
    ? aggregated.totalKcal
    : fallbackFactor != null && baseDraft.totalKcal != null
      ? Math.round((Number(baseDraft.totalKcal) || 0) * fallbackFactor)
      : baseDraft.totalKcal;
  baseDraft.totalProteinG = aggregated.totalProteinG != null
    ? aggregated.totalProteinG
    : fallbackFactor != null && baseDraft.totalProteinG != null
      ? round1((Number(baseDraft.totalProteinG) || 0) * fallbackFactor)
      : baseDraft.totalProteinG;
  baseDraft.totalCarbsG = aggregated.totalCarbsG != null
    ? aggregated.totalCarbsG
    : fallbackFactor != null && baseDraft.totalCarbsG != null
      ? round1((Number(baseDraft.totalCarbsG) || 0) * fallbackFactor)
      : baseDraft.totalCarbsG;
  baseDraft.totalFatG = aggregated.totalFatG != null
    ? aggregated.totalFatG
    : fallbackFactor != null && baseDraft.totalFatG != null
      ? round1((Number(baseDraft.totalFatG) || 0) * fallbackFactor)
      : baseDraft.totalFatG;

  if (identity && identity.mealName) {
    baseDraft.mealName = identity.mealName;
    baseDraft.displayName = identity.displayName || identity.mealName;
  }
  if (quantity && quantity.hasQuantity) {
    baseDraft.quantity = cloneJson(mergedDraftState.draft.quantity || quantity);
    baseDraft.portion = mergedDraftState.draft.portion || displayQuantity || baseDraft.portion || null;
  }
  baseDraft.missingFields = cloneJson(mergedDraftState.missingFields);
  baseDraft.clarificationStep = mergedDraftState.draft.clarificationStep || baseDraft.clarificationStep || null;
  baseDraft.summary = buildTakeoverMealSummary(
    baseDraft.displayName || baseDraft.mealName || baseDraft.items[0] && baseDraft.items[0].name || baseDraft.summary,
    baseDraft.items[0] && baseDraft.items[0].displayQuantity
  ) || baseDraft.summary;
  baseDraft.note = mergedDraftState.readyForConfirmation
    ? 'Öğün netleştirildi; kayıt için onay bekleniyor.'
    : mergedDraftState.needsMealIdentity
      ? 'Miktar alındı; kaydetmeden önce öğün adını netleştiriyorum.'
      : 'Öğün adı alındı; kaydetmeden önce miktarı netleştiriyorum.';
  baseDraft.uncertain = true;
  if (mergedDraftState.readyForConfirmation) {
    delete baseDraft.repairContext;
  }
  baseDraft.largePortionWarning = !!(
    (baseDraft.totalKcal != null && baseDraft.totalKcal >= 900)
    || (baseDraft.items[0].gramsEstimate != null && baseDraft.items[0].gramsEstimate >= 500)
    || (baseDraft.items[0].quantity != null
      && baseDraft.items[0].unit
      && baseDraft.items[0].unit !== 'g'
      && Number(baseDraft.items[0].quantity) >= 4)
  );
  return baseDraft;
}

function buildTakeoverPendingSemantic(existingSemantic, mealDraft) {
  const draftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(mealDraft || {});
  const nextSemantic = existingSemantic && typeof existingSemantic === 'object'
    ? cloneJson(existingSemantic)
    : {};
  nextSemantic.intent = 'meal_log';
  nextSemantic.summary = mealDraft.summary || mealDraft.rawText || null;
  nextSemantic.items = cloneJson(mealDraft.items || []);
  nextSemantic.totalKcal = mealDraft.totalKcal != null ? mealDraft.totalKcal : null;
  nextSemantic.totalProteinG = mealDraft.totalProteinG != null ? mealDraft.totalProteinG : null;
  nextSemantic.totalCarbsG = mealDraft.totalCarbsG != null ? mealDraft.totalCarbsG : null;
  nextSemantic.totalFatG = mealDraft.totalFatG != null ? mealDraft.totalFatG : null;
  nextSemantic.needsClarification = !draftState.readyForConfirmation;
  nextSemantic.clarificationQuestion = draftState.readyForConfirmation ? null : mealDraft.note || null;
  nextSemantic.writeReady = draftState.readyForConfirmation;
  nextSemantic.requiresConfirmation = true;
  return nextSemantic;
}

function summarizeMealIdentityForQuantityCompletionRepair(mealDraft) {
  const safeDraft = mealDraft && typeof mealDraft === 'object' ? mealDraft : {};
  const draftIdentity = typeof mealClarificationControllerV3.summarizeMealIdentityFromDraft === 'function'
    ? mealClarificationControllerV3.summarizeMealIdentityFromDraft(safeDraft)
    : null;
  if (draftIdentity && draftIdentity.hasIdentity && draftIdentity.mealName) {
    return draftIdentity;
  }

  const item = Array.isArray(safeDraft.items) && safeDraft.items[0] && typeof safeDraft.items[0] === 'object'
    ? safeDraft.items[0]
    : {};
  const candidates = [
    ['item.name', item.name],
    ['item.displayName', item.displayName],
    ['mealName', safeDraft.mealName],
    ['displayName', safeDraft.displayName],
    ['summary', safeDraft.summary],
    ['subject', safeDraft.subject],
    ['raw.semantic.mealName', safeDraft.raw && safeDraft.raw.semantic && safeDraft.raw.semantic.mealName],
    ['raw.semantic.displayName', safeDraft.raw && safeDraft.raw.semantic && safeDraft.raw.semantic.displayName],
    ['semantic.mealName', safeDraft.semantic && safeDraft.semantic.mealName],
    ['semantic.displayName', safeDraft.semantic && safeDraft.semantic.displayName],
    ['rawText', safeDraft.rawText]
  ];

  for (const candidate of candidates) {
    const mealName = normalizeTextValue(candidate[1]);
    if (!mealName) continue;
    return {
      hasIdentity: true,
      mealName,
      displayName: normalizeTextValue(item.displayName || safeDraft.displayName || mealName) || mealName,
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

function summarizeMealLogContextForQuantityCompletionRepair(mealDraft, state) {
  const safeDraft = mealDraft && typeof mealDraft === 'object' ? mealDraft : {};
  const safeState = state && typeof state === 'object' ? state : {};
  const activePending = safeState.activePending && typeof safeState.activePending === 'object'
    ? safeState.activePending
    : {};
  const activeQuestion = safeState.sessionStateSummary
    && safeState.sessionStateSummary.activeQuestion
    && typeof safeState.sessionStateSummary.activeQuestion === 'object'
      ? safeState.sessionStateSummary.activeQuestion
      : {};
  const questionDraft = activeQuestion.mealDraft && typeof activeQuestion.mealDraft === 'object'
    ? activeQuestion.mealDraft
    : {};
  const candidateSources = [
    ['mealDraft.rawText', safeDraft.rawText],
    ['activePending.mealDraft.rawText', activePending.mealDraft && activePending.mealDraft.rawText],
    ['activePending.raw.text', activePending.raw && activePending.raw.text],
    ['activePending.raw.semantic.rawText', activePending.raw && activePending.raw.semantic && activePending.raw.semantic.rawText],
    ['questionDraft.rawText', questionDraft.rawText],
    ['mealDraft.summary', safeDraft.summary],
    ['activePending.mealDraft.summary', activePending.mealDraft && activePending.mealDraft.summary],
    ['activePending.raw.semantic.summary', activePending.raw && activePending.raw.semantic && activePending.raw.semantic.summary],
    ['questionDraft.summary', questionDraft.summary]
  ];

  for (const candidate of candidateSources) {
    const sourceText = normalizeTextValue(candidate[1]);
    if (!sourceText) continue;
    const actionVerbMatch = QUANTITY_COMPLETION_MEAL_ACTION_RE.exec(sourceText);
    if (!actionVerbMatch) continue;
    const leadingContextMatch = QUANTITY_COMPLETION_LEADING_CONTEXT_RE.exec(sourceText);
    return {
      sourceField: candidate[0],
      sourceText,
      actionVerb: normalizeTextValue(actionVerbMatch[0]),
      leadingContext: normalizeTextValue(leadingContextMatch && leadingContextMatch[0])
    };
  }

  return null;
}

function buildContextPreservedQuantityCompletionRepairText(quantityText, mealIdentity, mealLogContext) {
  const safeQuantityText = normalizeTextValue(quantityText);
  const mealName = normalizeTextValue(mealIdentity && mealIdentity.mealName);
  if (!safeQuantityText || !mealName) return null;

  const actionVerb = normalizeTextValue(mealLogContext && mealLogContext.actionVerb) || 'yedim';
  const leadingContext = normalizeTextValue(mealLogContext && mealLogContext.leadingContext);
  return [leadingContext, safeQuantityText, mealName, actionVerb]
    .filter(Boolean)
    .join(' ');
}

function buildQuantityCompletionRepairComposition(quantityText, mealDraft, state) {
  const safeQuantityText = normalizeTextValue(quantityText);
  if (!safeQuantityText) return null;
  const mealIdentity = summarizeMealIdentityForQuantityCompletionRepair(mealDraft);
  if (!mealIdentity || !mealIdentity.hasIdentity || !mealIdentity.mealName) return null;
  const mealLogContext = summarizeMealLogContextForQuantityCompletionRepair(mealDraft, state);
  const composedText = buildContextPreservedQuantityCompletionRepairText(
    safeQuantityText,
    mealIdentity,
    mealLogContext
  );
  if (!composedText) return null;
  return {
    composedText,
    mealIdentity,
    mealLogContext
  };
}

function mergeQuantityCompletionRepairDraft(baseDraft, repairedDraft, mealIdentity) {
  const safeBaseDraft = baseDraft && typeof baseDraft === 'object' ? cloneJson(baseDraft) : {};
  const safeRepairedDraft = repairedDraft && typeof repairedDraft === 'object' ? cloneJson(repairedDraft) : {};
  const nextDraft = Object.assign({}, safeBaseDraft, safeRepairedDraft);
  nextDraft.items = Array.isArray(safeRepairedDraft.items) && safeRepairedDraft.items.length
    ? cloneJson(safeRepairedDraft.items)
    : (Array.isArray(safeBaseDraft.items) ? cloneJson(safeBaseDraft.items) : []);

  const repairedIdentity = mealIdentity && mealIdentity.mealName
    ? mealIdentity
    : summarizeMealIdentityForQuantityCompletionRepair(nextDraft);
  if (repairedIdentity && repairedIdentity.mealName) {
    nextDraft.mealName = repairedIdentity.mealName;
    nextDraft.displayName = repairedIdentity.displayName || repairedIdentity.mealName;
  }

  const primaryItem = Array.isArray(nextDraft.items) && nextDraft.items[0] && typeof nextDraft.items[0] === 'object'
    ? nextDraft.items[0]
    : null;
  if (primaryItem && repairedIdentity && repairedIdentity.mealName) {
    primaryItem.name = normalizeTextValue(primaryItem.name) || repairedIdentity.mealName;
    primaryItem.displayName = normalizeTextValue(primaryItem.displayName) || repairedIdentity.displayName || repairedIdentity.mealName;
  }

  nextDraft.summary = normalizeTextValue(safeRepairedDraft.summary)
    || buildTakeoverMealSummary(
      nextDraft.displayName || nextDraft.mealName || primaryItem && primaryItem.name || null,
      primaryItem && primaryItem.displayQuantity || null
    )
    || normalizeTextValue(safeBaseDraft.summary)
    || normalizeTextValue(safeRepairedDraft.rawText)
    || normalizeTextValue(safeBaseDraft.rawText);
  nextDraft.rawText = normalizeTextValue(safeRepairedDraft.rawText)
    || nextDraft.summary
    || normalizeTextValue(safeBaseDraft.rawText);
  nextDraft.note = 'Öğün netleştirildi; kayıt için onay bekleniyor.';
  nextDraft.uncertain = true;
  nextDraft.missingFields = [];
  nextDraft.clarificationStep = null;
  delete nextDraft.repairContext;
  return nextDraft;
}

function buildQuantityCompletionRepairSemanticInput(ctx, state, composedText) {
  return Object.assign({}, state && state.semanticInput || {}, {
    rawText: ctx.originalMessageType === 'audio' ? null : composedText,
    transcribedText: ctx.originalMessageType === 'audio' ? composedText : null
  });
}

function buildQuantityCompletionRepairedEstimateResult(state, mealDraft, repairComposition, repairRoute) {
  if (!repairRoute || repairRoute.intent !== 'meal_log') return null;
  const repairMealSemanticResult = repairRoute.entities && repairRoute.entities.mealSemantic
    ? repairRoute.entities.mealSemantic
    : repairRoute.semanticResult || null;
  const repairParsed = buildMealClarificationParsedCandidate(
    repairRoute,
    repairRoute.entities && repairRoute.entities.parsed || null,
    repairMealSemanticResult,
    state.resolvedMealSemanticMode
  );
  if (!repairMealSemanticResult || !repairParsed) return null;

  const repairedDraft = mergeQuantityCompletionRepairDraft(
    mealDraft,
    buildPendingMealDraft(repairParsed, repairMealSemanticResult, state.resolvedMealSemanticMode),
    repairComposition.mealIdentity
  );
  if (!isTakeoverDraftReadyForConfirmation(repairedDraft)) return null;
  if (!hasReliablePositiveMealEstimate(repairedDraft, repairParsed, repairMealSemanticResult)) return null;

  return {
    composedText: repairComposition.composedText,
    mealDraft: repairedDraft,
    mealSemanticResult: repairMealSemanticResult,
    parsed: repairParsed
  };
}

function tryRepairQuantityCompletionMealEstimate(ctx, state, opts, mealDraft, quantityText) {
  const repairComposition = buildQuantityCompletionRepairComposition(quantityText, mealDraft, state);
  if (!repairComposition) return null;

  const repairRoute = parseMealFallbackRoute(
    ctx,
    opts,
    buildQuantityCompletionRepairSemanticInput(ctx, state, repairComposition.composedText),
    state.resolvedMealSemanticMode,
    true
  );
  return buildQuantityCompletionRepairedEstimateResult(
    state,
    mealDraft,
    repairComposition,
    repairRoute
  );
}

async function tryRepairQuantityCompletionMealEstimateAsync(ctx, state, opts, mealDraft, quantityText) {
  const repairComposition = buildQuantityCompletionRepairComposition(quantityText, mealDraft, state);
  if (!repairComposition) return null;

  const repairRoute = await parseMealFallbackRouteAsync(
    ctx,
    opts,
    buildQuantityCompletionRepairSemanticInput(ctx, state, repairComposition.composedText),
    state.resolvedMealSemanticMode,
    true
  );
  return buildQuantityCompletionRepairedEstimateResult(
    state,
    mealDraft,
    repairComposition,
    repairRoute
  );
}

function isExplicitMealQuantityClassification(classification) {
  return !!(
    classification
    && EXPLICIT_MEAL_QUANTITY_CLASSES.has(normalizeTextValue(classification.semanticClass))
  );
}

function buildTakeoverQuantitySummaryFromClassification(classification) {
  const src = classification && typeof classification === 'object' ? classification : {};
  return {
    semanticClass: normalizeTextValue(src.semanticClass),
    value: toFiniteNumber(src.normalizedValue),
    unit: normalizeTextValue(src.normalizedUnit),
    displayText: normalizeTextValue(src.displayText),
    confidence: typeof src.confidence === 'number' ? src.confidence : null,
    requiresFollowup: src.requiresFollowup === true,
    followupReason: normalizeTextValue(src.followupReason),
    approximate: normalizeTextValue(src.semanticClass) === 'approximate_quantity'
  };
}

function buildPendingMealRepairQuestionText(mealDraft) {
  const draftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(mealDraft || {});
  const mealName = normalizeTextValue(
    draftState.mealIdentity
    && (draftState.mealIdentity.displayName || draftState.mealIdentity.mealName)
  );
  if (draftState.needsMealIdentity) {
    return 'Bu öğünün adını ve miktarını birlikte yazar mısınız? Örnek: "2 adet dürüm" veya "1 kase çorba".';
  }
  if (mealName) {
    return `${mealName} için miktarı yazar mısınız? Örnek: "2 adet", "1 kase" veya "120 gram".`;
  }
  return 'Miktarı yazar mısınız? Örnek: "2 adet", "1 kase" veya "120 gram".';
}

function buildPendingMealQuantityRepairDraft(mealDraft) {
  const originalDraftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(mealDraft || {});
  const originalDraft = originalDraftState && originalDraftState.draft && typeof originalDraftState.draft === 'object'
    ? cloneJson(originalDraftState.draft)
    : {};
  const previousQuantity = mealClarificationControllerV3.summarizeQuantityFromDraft(originalDraft || {});
  const normalizedPreviousUnit = normalizeTextValue(previousQuantity && previousQuantity.unit);
  const nextDraft = cloneJson(originalDraft);
  if (Array.isArray(nextDraft.items) && nextDraft.items[0] && typeof nextDraft.items[0] === 'object') {
    const item = Object.assign({}, nextDraft.items[0]);
    delete item.quantity;
    delete item.unit;
    delete item.amountText;
    delete item.displayQuantity;
    nextDraft.items = nextDraft.items.slice();
    nextDraft.items[0] = item;
  }
  delete nextDraft.quantity;
  nextDraft.portion = null;
  nextDraft.missingFields = ['quantity'];
  nextDraft.clarificationStep = 'quantity';
  nextDraft.note = 'Öğün adı alındı; kaydetmeden önce miktarı netleştiriyorum.';
  nextDraft.uncertain = true;
  nextDraft.repairContext = {
    allowBareNumericCount: normalizedPreviousUnit !== 'gram',
    previousQuantity: previousQuantity && previousQuantity.hasQuantity
      ? {
        semanticClass: previousQuantity.semanticClass || 'count_quantity',
        value: toFiniteNumber(previousQuantity.value),
        unit: normalizeTextValue(previousQuantity.unit) || 'adet',
        displayText: normalizeTextValue(previousQuantity.displayText)
          || (toFiniteNumber(previousQuantity.value) != null ? `${Number(previousQuantity.value)} adet` : null)
      }
      : {
        semanticClass: 'count_quantity',
        value: 1,
        unit: 'adet',
        displayText: '1 adet'
      }
  };
  return nextDraft;
}

function buildPendingMealRepairQuestionFromDraft(ctx, pendingAction, mealDraft, activeQuestion) {
  const draftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(mealDraft || {});
  const normalizedDraft = cloneJson(draftState.draft || {});
  const questionText = buildPendingMealRepairQuestionText(mealDraft);
  const baseQuestion = activeQuestion && typeof activeQuestion === 'object'
    ? Object.assign({}, cloneJson(activeQuestion), {
      type: draftState.needsMealIdentity ? 'meal_clarification' : 'meal_quantity_clarification',
      expectedAnswerType: draftState.needsMealIdentity ? 'meal_detail' : 'quantity',
      questionText,
      mealDraft: normalizedDraft,
      correlation: Object.assign({}, cloneJson(activeQuestion.correlation || {}), {
        pendingId: pendingAction && pendingAction.pendingId || null
      })
    })
    : {
      type: draftState.needsMealIdentity ? 'meal_clarification' : 'meal_quantity_clarification',
      expectedAnswerType: draftState.needsMealIdentity ? 'meal_detail' : 'quantity',
      questionText,
      mealDraft: normalizedDraft,
      correlation: {
        pendingId: pendingAction && pendingAction.pendingId || null,
        sourceMessageId: null,
        photoAttemptId: null,
        mediaItemId: null
      }
    };
  return buildV2CompatibleMealClarificationQuestion(baseQuestion, normalizedDraft, {
    pendingId: pendingAction && pendingAction.pendingId || null,
    draftRef: pendingAction && pendingAction.pendingId || null,
    lifecycleId: pendingAction && pendingAction.pendingId
      ? `meal_lifecycle_${pendingAction.pendingId}`
      : null
  });
}

function openPendingMealRepairQuestion(ctx, pendingAction, mealDraft, activeQuestion, resultFields) {
  const fields = resultFields && typeof resultFields === 'object' ? resultFields : {};
  const followupQuestion = buildPendingMealRepairQuestionFromDraft(ctx, pendingAction, mealDraft, activeQuestion);
  if (!followupQuestion) return null;
  clearActiveQuestionIfPresent(ctx, 'superseded');
  setMealClarificationQuestion(ctx, followupQuestion);
  return {
    ok: true,
    userId: ctx.userId,
    intent: 'meal_log',
    responseText: responses.mealClarification(followupQuestion.questionText),
    result: {
      handled: fields.handled || 'meal_pending_quantity_repair_open',
      pendingId: pendingAction && pendingAction.pendingId || null,
      correctionKind: fields.correctionKind || null
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

function tryRepairPendingMealQuantityCorrection(ctx, state, route, opts) {
  const activePendingMeal = state && state.activePending && state.activePending.type === 'meal_log_confirmation'
    ? state.activePending
    : null;
  if (!activePendingMeal || !activePendingMeal.mealDraft) return null;

  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  const hasQuantityQuestion = !!(
    activeQuestion
    && (activeQuestion.expectedAnswerType === 'quantity'
      || activeQuestion.type === 'meal_quantity_clarification')
  );
  const pendingReply = route && route.pendingReply && typeof route.pendingReply === 'object'
    ? route.pendingReply
    : {};
  const quantityClassification = classifyQuantityPortion(ctx.inputText || '');
  const explicitQuantity = isExplicitMealQuantityClassification(quantityClassification);

  if (!explicitQuantity
      && pendingReply.correctionKind !== 'quantity_assumption'
      && !hasQuantityQuestion) {
    return null;
  }

  if (explicitQuantity) {
    const quantitySummary = buildTakeoverQuantitySummaryFromClassification(quantityClassification);
    const lifecycleBaseDraft = hasQuantityQuestion
      ? cloneJson(activeQuestion.mealDraft || {})
      : buildPendingMealQuantityRepairDraft(activePendingMeal.mealDraft);
    const mergedLifecycleDraft = mealClarificationControllerV3.mergeQuantityIntoDraft(
      lifecycleBaseDraft,
      quantitySummary
    );
    const nextMealDraft = buildPendingMealDraftFromTakeover(
      ctx.rootDir,
      activePendingMeal.mealDraft,
      mergedLifecycleDraft
    );
    if (!nextMealDraft) return null;
    const nextDraftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(nextMealDraft);
    const repairQuantityText = buildTakeoverDisplayQuantity(quantitySummary)
      || normalizeTextValue(ctx.inputText || ctx.rawMessage);
    const repairedEstimate = nextDraftState.readyForConfirmation && !hasReliablePositiveMealEstimate(nextMealDraft)
      ? tryRepairQuantityCompletionMealEstimate(ctx, state, opts, nextMealDraft, repairQuantityText)
      : null;
    const finalMealDraft = repairedEstimate && repairedEstimate.mealDraft
      ? repairedEstimate.mealDraft
      : nextMealDraft;
    const updatedPending = pendingActions.updatePendingAction(
      ctx.rootDir,
      ctx.userId,
      activePendingMeal.pendingId,
      currentPending => {
        const nextRaw = currentPending && currentPending.raw && typeof currentPending.raw === 'object'
          ? cloneJson(currentPending.raw)
          : {};
        nextRaw.text = ctx.inputText || ctx.rawMessage || '';
        nextRaw.sourceMetadata = buildMessageSourceMetadata(ctx);
        nextRaw.semantic = buildTakeoverPendingSemantic(
          repairedEstimate && repairedEstimate.mealSemanticResult || nextRaw.semantic,
          finalMealDraft
        );
        return {
          mealDraft: finalMealDraft,
          raw: nextRaw
        };
      }
    );
    if (!updatedPending) return null;
    if (!nextDraftState.readyForConfirmation) {
      return openPendingMealRepairQuestion(
        ctx,
        updatedPending,
        finalMealDraft,
        activeQuestion,
        {
          handled: 'meal_pending_quantity_repair_followup_open',
          correctionKind: pendingReply.correctionKind || null
        }
      );
    }
    if (!hasReliablePositiveMealEstimate(finalMealDraft)) {
      clearActiveQuestionIfPresent(ctx, 'resolved');
      return {
        ok: true,
        userId: ctx.userId,
        intent: 'meal_log',
        responseText: responses.mealEstimateClarification(),
        result: {
          handled: 'meal_pending_quantity_repair_invalid_estimate_blocked',
          pendingId: updatedPending.pendingId,
          correctionKind: pendingReply.correctionKind || null,
          invalidEstimateGuard: true
        },
        sourceMetadata: buildMessageSourceMetadata(ctx)
      };
    }
    clearActiveQuestionIfPresent(ctx, 'resolved');
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealPendingConfirmation(finalMealDraft),
      result: {
        handled: 'meal_pending_quantity_repair_confirmation',
        pendingId: updatedPending.pendingId,
        correctionKind: pendingReply.correctionKind || null
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  const repairedDraft = hasQuantityQuestion
    ? Object.assign({}, cloneJson(activeQuestion.mealDraft || {}), {
      repairContext: buildPendingMealQuantityRepairDraft(activePendingMeal.mealDraft).repairContext
    })
    : buildPendingMealQuantityRepairDraft(activePendingMeal.mealDraft);
  const updatedPending = pendingActions.updatePendingAction(
    ctx.rootDir,
    ctx.userId,
    activePendingMeal.pendingId,
    currentPending => {
      const nextRaw = currentPending && currentPending.raw && typeof currentPending.raw === 'object'
        ? cloneJson(currentPending.raw)
        : {};
      nextRaw.text = ctx.inputText || ctx.rawMessage || '';
      nextRaw.sourceMetadata = buildMessageSourceMetadata(ctx);
      nextRaw.semantic = buildTakeoverPendingSemantic(nextRaw.semantic, repairedDraft);
      return {
        mealDraft: repairedDraft,
        raw: nextRaw
      };
    }
  );
  if (!updatedPending) return null;
  return openPendingMealRepairQuestion(
    ctx,
    updatedPending,
    repairedDraft,
    activeQuestion,
    {
      handled: 'meal_pending_quantity_repair_open',
      correctionKind: pendingReply.correctionKind || null
    }
  );
}

function buildPhotoCorrelation(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    sourceMessageId: src.sourceMessageId || null,
    mediaId: src.mediaId || null,
    mediaItemId: src.mediaItemId || null,
    photoAttemptId: src.photoAttemptId || null,
    pendingId: src.pendingId || null
  };
}

function resolveSemanticRoutingMode(messageType, inputText) {
  const normalizedType = String(messageType || 'text');
  const hasTranscriptText = normalizedType === 'audio' && typeof inputText === 'string' && inputText.trim().length > 0;
  return {
    originalMessageType: normalizedType,
    effectiveSemanticMessageType: hasTranscriptText ? 'text' : normalizedType,
    routeAsText: hasTranscriptText
  };
}

function canUseTextSemanticRouting(ctx) {
  return !!(ctx && ctx.effectiveSemanticMessageType === 'text');
}

function buildMessageSourceMetadata(ctx) {
  return {
    sourceMessageId: ctx && ctx.sourceMessageId || null,
    providerDeliveryKeyHash: ctx && ctx.providerDeliveryKeyHash || null,
    mediaId: ctx && ctx.mediaId || null,
    mediaItemId: ctx && ctx.mediaItemId || null,
    originalMessageType: ctx && ctx.originalMessageType || null,
    effectiveSemanticMessageType: ctx && ctx.effectiveSemanticMessageType || null,
    routeAsText: !!(ctx && ctx.routeAsText),
    transcriptionConfidence: ctx && ctx.transcriptionConfidence != null
      ? ctx.transcriptionConfidence
      : null
  };
}

function claimProviderDelivery(rootDir, opts, fields) {
  const o = opts && typeof opts === 'object' ? opts : {};
  if (o.providerDeliveryClaim && typeof o.providerDeliveryClaim === 'object') {
    return o.providerDeliveryClaim;
  }
  return providerDeliveryLedger.claimDelivery(rootDir, {
    provider: fields.provider,
    providerUserId: fields.providerUserId,
    channelIdentity: fields.providerUserId,
    messageId: fields.messageId,
    sourceMessageId: fields.sourceMessageId,
    route: fields.route,
    messageType: fields.messageType
  }, {
    now: fields.now
  });
}

function buildDuplicateProviderDeliveryResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    ok: true,
    userId: src.userId || null,
    intent: 'duplicate_provider_delivery',
    responseText: null,
    reason: 'duplicate_provider_delivery',
    result: {
      handled: 'duplicate_provider_delivery',
      canonicalEffect: 'duplicate_noop'
    },
    sourceMetadata: {
      sourceMessageId: src.sourceMessageId || null,
      providerDeliveryKeyHash: src.providerDeliveryKeyHash || null,
      mediaId: src.mediaId || null,
      mediaItemId: src.mediaItemId || null,
      originalMessageType: src.messageType || null,
      effectiveSemanticMessageType: src.messageType || null,
      routeAsText: src.messageType === 'audio',
      transcriptionConfidence: null
    }
  };
}

function providerDeliveryOutcomeFromResult(result) {
  const res = result && typeof result === 'object' ? result : {};
  const detail = res.result && typeof res.result === 'object' ? res.result : {};
  const entry = detail.entry && typeof detail.entry === 'object' ? detail.entry : null;
  const handled = detail.handled || null;

  let canonicalEffect = 'unknown';
  if (res.intent === 'report' || res.intent === 'weekly_report') {
    canonicalEffect = 'report_no_write';
  } else if (res.intent === 'duplicate_provider_delivery') {
    canonicalEffect = 'duplicate_noop';
  } else if (res.intent === 'meal_correction' && res.ok) {
    canonicalEffect = 'correction_write';
  } else if (entry && entry.mealId) {
    canonicalEffect = 'meal_write';
  } else if (handled && (
    tokenHas(handled, 'pending_confirmation_created')
    || tokenHas(handled, 'pending_open')
    || tokenHas(handled, 'photo_meal_estimate_pending')
  )) {
    canonicalEffect = 'pending_write';
  } else if (res.ok && res.intent && (
    res.intent === 'weight_log'
    || res.intent === 'activity_log'
    || res.intent === 'sleep_start'
    || res.intent === 'sleep_end'
    || res.intent === 'optout'
    || res.intent === 'invite_code_linked'
    || res.intent === 'access_renewed'
    || res.intent === 'profile_update'
  )) {
    canonicalEffect = 'state_only';
  } else if (res.ok && !res.responseText) {
    canonicalEffect = 'none';
  }

  return {
    ok: !!res.ok,
    status: res.ok === false ? 'failed' : 'processed',
    canonicalEffect,
    pendingId: detail.pendingId || detail.pendingAction && detail.pendingAction.pendingId || null,
    mealId: entry && entry.mealId || null,
    outboxId: detail.outboxId || null
  };
}

function finalizeClaimWithResult(rootDir, claim, result, now) {
  return providerDeliveryLedger.finalizeDelivery(
    rootDir,
    claim,
    providerDeliveryOutcomeFromResult(result),
    { now }
  );
}

function isCurrentPhotoAttemptOwner(opts, provider, providerUserId, photoAttemptId) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const registry = o.photoAttemptRegistry;
  if (!registry || typeof registry.isCurrentToken !== 'function' || !photoAttemptId) return true;
  const key = o.photoBusyKey || (
    provider && providerUserId
      ? `${provider}:${providerUserId}`
      : null
  );
  if (!key) return true;
  return registry.isCurrentToken(key, photoAttemptId);
}

function appendEvent(rootDir, userId, dateStr, evt) {
  const safeEvent = redaction.buildSafeAuditEvent(Object.assign({}, evt, { userId }));
  ds.appendJsonl(eventLogPath(rootDir, userId, dateStr), safeEvent);
}

function emitUnifiedSemanticEventShadowTrace(args) {
  try {
    return unifiedSemanticEventShadowRuntime.recordUnifiedSemanticEventShadowRuntime(args);
  } catch (err) {
    console.error(`[message_processor] unified semantic event shadow runtime error: ${err.message}`);
    return {
      ok: false,
      mode: unifiedSemanticEventShadowRuntime.getShadowMode(args && args.shadowMode),
      written: false,
      error: err.message
    };
  }
}

function emitSemanticCapabilityShadowTrace(args) {
  const mode = semanticCapabilityShadowRuntime.getShadowMode(args && args.shadowMode);
  try {
    const maybePromise = semanticCapabilityShadowRuntime.recordSemanticCapabilityShadowRuntime(args);
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.catch(err => {
        console.error(`[message_processor] semantic capability shadow runtime error: ${err.message}`);
      });
      return {
        ok: true,
        mode,
        pending: true
      };
    }
    return maybePromise;
  } catch (err) {
    console.error(`[message_processor] semantic capability shadow runtime error: ${err.message}`);
    return {
      ok: false,
      mode,
      written: false,
      error: err.message
    };
  }
}

function emitCortexCapabilityProjectionShadowTrace(args) {
  try {
    return cortexCapabilityProjectionShadowRuntime.recordCortexCapabilityProjectionShadowRuntime(args);
  } catch (_err) {
    return {
      ok: false,
      mode: cortexCapabilityProjectionShadowRuntime.getShadowMode(args && args.shadowMode),
      written: false,
      errorToken: 'projection_shadow_runtime_error'
    };
  }
}

function readEventLinesSafe(rootDir, userId, dateStr) {
  try {
    const fp = eventLogPath(rootDir, userId, dateStr);
    if (!fs.existsSync(fp)) return [];
    const raw = fs.readFileSync(fp, 'utf8').trim();
    return raw ? raw.split('\n').map(line => JSON.parse(line)) : [];
  } catch (err) {
    console.error(`[message_processor] failed to read event log for draft recovery: ${err.message}`);
    return [];
  }
}

function humanPrimaryGoal(value) {
  const map = {
    lose_weight: 'kilo vermek',
    maintain_weight: 'kiloyu korumak',
    gain_weight: 'kilo almak',
    improve_habits: 'alışkanlıkları iyileştirmek',
    unknown: 'belirsiz'
  };
  return map[value] || 'belirsiz';
}

function humanActivityLevel(value) {
  const map = {
    low: 'düşük',
    medium: 'orta',
    high: 'yüksek',
    unknown: 'belirsiz'
  };
  return map[value] || 'belirsiz';
}

function humanSex(value) {
  const map = {
    female: 'kadın',
    male: 'erkek',
    other: 'diğer',
    unknown: 'belirsiz'
  };
  return map[value] || 'belirsiz';
}

function formatProfileSavedLines(updateResult) {
  const lines = [];
  const seen = new Set();
  const canonical = updateResult && updateResult.state && updateResult.state.canonical
    ? updateResult.state.canonical
    : {};
  const weightEntry = updateResult && updateResult.weightEntry;

  for (const field of updateResult && Array.isArray(updateResult.savedFields) ? updateResult.savedFields : []) {
    if (seen.has(field)) continue;
    seen.add(field);
    switch (field) {
      case 'heightCm':
        lines.push(`Boyun kaydedildi: ${canonical.heightCm} cm`);
        break;
      case 'age':
        lines.push(`Yaşın kaydedildi: ${canonical.age}`);
        break;
      case 'birthYear':
        lines.push(`Doğum yılın kaydedildi: ${canonical.birthYear}`);
        break;
      case 'sex':
        lines.push(`Cinsiyet bilgin kaydedildi: ${humanSex(canonical.sex)}`);
        break;
      case 'goalWeightKg':
        lines.push(`Hedef kilon kaydedildi: ${canonical.goalWeightKg.toFixed(1)} kg`);
        break;
      case 'primaryGoal':
        lines.push(`Ana hedefin kaydedildi: ${humanPrimaryGoal(canonical.primaryGoal)}`);
        break;
      case 'activityLevel':
        lines.push(`Aktivite seviyen kaydedildi: ${humanActivityLevel(canonical.activityLevel)}`);
        break;
      case 'targetCaloriesKcal':
        lines.push(`Kalori hedefin kaydedildi: ${canonical.targetCaloriesKcal} kcal`);
        break;
      case 'proteinTargetG':
        lines.push(`Protein hedefin kaydedildi: ${canonical.proteinTargetG} g`);
        break;
      case 'sleepGoalHours':
        lines.push(`Uyku hedefin kaydedildi: ${canonical.sleepGoalHours} saat`);
        break;
      case 'dislikedFoods':
        lines.push(`Sevmediğin yiyecekler kaydedildi: ${(canonical.dislikedFoods || []).join(', ') || '-'}`);
        break;
      case 'allergies':
        lines.push(`Alerjilerin kaydedildi: ${(canonical.allergies || []).join(', ') || '-'}`);
        break;
      case 'dietaryPreferences':
        lines.push(`Beslenme tercihlerin kaydedildi: ${(canonical.dietaryPreferences || []).join(', ') || '-'}`);
        break;
      case 'reminderPreferences':
        lines.push('Hatırlatma tercihlerin kaydedildi');
        break;
      case 'currentWeightKg':
        if (weightEntry) lines.push(`Kilon kaydedildi: ${weightEntry.weightKg.toFixed(1)} kg`);
        break;
      default:
        break;
    }
  }

  return lines;
}

function profileRejectedHint(rejectedFields) {
  const first = rejectedFields && rejectedFields[0];
  if (!first) return null;
  const map = {
    heightCm: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "boyum 178 cm".',
    age: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "32 yaşındayım".',
    birthYear: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "1994 doğumluyum".',
    goalWeightKg: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "hedefim 80 kilo".',
    currentWeightKg: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "şu an 92 kiloyum".',
    targetCaloriesKcal: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "günlük 1900 kalori hedefliyorum".',
    proteinTargetG: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "protein hedefim 120 gram".',
    sleepGoalHours: 'Bu değeri güvenli şekilde anlayamadım. Örnek: "uyku hedefim 8 saat".'
  };
  return map[first.field] || 'Bu bilgiyi güvenli şekilde anlayamadım. Biraz daha net yazar mısın?';
}

function isPromiseLike(value) {
  return !!value && typeof value.then === 'function';
}

function buildProfileBlockedResponseText(resolvedProfileSemanticMode, profileSemanticResult) {
  if (resolvedProfileSemanticMode === 'disabled') {
    return responses.profileSemanticModeRequired(profileSemanticResult.clarifyingQuestion);
  }
  return responses.profileUpdateSaved({
    clarifyingQuestion: profileSemanticResult.clarifyingQuestion
  });
}

function handleProfileSemanticResult(ctx, profileSemanticResult, resolvedProfileSemanticMode) {
  const profileSemanticValidation = profileSemantic.validateProfileSemanticResult(profileSemanticResult);
  if (!profileSemanticValidation.ok || profileSemanticResult.intent === 'unknown') {
    return null;
  }

  let profileResponseText = '';
  let profileResult = { handled: profileSemanticResult.intent };
  let profileIntent = profileSemanticResult.intent;
  try {
    if (profileSemanticResult.intent === 'profile_setup') {
      onboarding.markPrompted(ctx.rootDir, ctx.userId);
      profileResponseText = responses.profileSetupGuidance();
    } else if (profileSemanticResult.intent === 'profile_summary') {
      const summary = profile.summarize(ctx.rootDir, ctx.userId);
      profileResponseText = responses.profileSummary(summary);
      profileResult = summary;
    } else if (profileSemanticResult.intent === 'profile_update') {
      const allowProfileWrite =
        profileSemanticResult.confidence >= PROFILE_WRITE_CONFIDENCE_THRESHOLD
        && profileSemantic.isTrustedProfileWriteMode(resolvedProfileSemanticMode)
        && Object.keys(profileSemanticResult.fields || {}).length > 0;

      if (!allowProfileWrite) {
        profileIntent = 'profile_update_blocked';
        profileResponseText = buildProfileBlockedResponseText(
          resolvedProfileSemanticMode,
          profileSemanticResult
        );
        profileResult = {
          handled: 'profile_update_blocked',
          mode: resolvedProfileSemanticMode,
          confidence: profileSemanticResult.confidence,
          warnings: Array.isArray(profileSemanticResult.warnings)
            ? profileSemanticResult.warnings.slice()
            : []
        };
      } else {
        const updateResult = profile.applyProfileUpdate(ctx.rootDir, ctx.userId, profileSemanticResult.fields, {
          now: ctx.tsIso,
          dateStr: ctx.dateStr,
          thresholds: ctx.defaults.thresholds
        });
        const summary = updateResult.state
          ? { canonical: updateResult.state.canonical, missingFields: profile.summarize(ctx.rootDir, ctx.userId).missingFields }
          : profile.summarize(ctx.rootDir, ctx.userId);
        const savedLines = formatProfileSavedLines(updateResult);
        const rejectedHint = profileRejectedHint(updateResult.rejectedFields);
        const clarifyingQuestion = !savedLines.length && profileSemanticResult.clarifyingQuestion
          ? profileSemanticResult.clarifyingQuestion
          : null;
        profileResponseText = responses.profileUpdateSaved({
          savedLines,
          rejectedHint,
          clarifyingQuestion,
          missingFields: summary.missingFields
        });
        profileResult = Object.assign({ summary }, updateResult);
      }
    }
  } catch (err) {
    console.error(`[message_processor] profile dispatch error: ${err.message}`);
    return {
      ok: false,
      userId: ctx.userId,
      intent: profileSemanticResult.intent,
      responseText: responses.devError('profile dispatch error'),
      error: err.message
    };
  }

  appendEvent(ctx.rootDir, ctx.userId, ctx.dateStr, {
    eventId: newEventId(),
    timestamp: ctx.tsIso,
    type: profileIntent,
    source: ctx.source,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    messageType: ctx.messageType,
    rawMessage: ctx.rawMessage,
    transcribedText: ctx.messageType === 'audio' ? ctx.inputText : null,
    transcriptionConfidence: ctx.transcriptionConfidence || null,
    parsed: { intent: profileSemanticResult.intent, confidence: profileSemanticResult.confidence, fields: profileSemanticResult.fields },
    semantic: profileSemanticResult,
    result: summarizeResult(profileResult)
  });

  return {
    ok: true,
    userId: ctx.userId,
    intent: profileIntent,
    responseText: profileResponseText,
    profileSemantic: profileSemanticResult,
    result: profileResult,
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

function canCreatePendingMealConfirmation(mealSemanticResult) {
  if (!mealSemanticResult || mealSemanticResult.intent !== 'meal_log') return false;
  if (mealSemanticResult.writeReady) return false;
  if (!Array.isArray(mealSemanticResult.items) || !mealSemanticResult.items.length) return false;
  if (mealSemanticResult.totalKcal == null || mealSemanticResult.totalKcal <= 0) return false;
  if (!hasReliablePositiveMealEstimate(mealSemanticResult)) return false;
  return Number(mealSemanticResult.confidence || 0) >= 0.5;
}

function hasReliablePositiveMealEstimate() {
  for (const candidate of arguments) {
    if (nutrition.hasReliablePositiveCalorieEstimate(candidate)) return true;
  }
  return false;
}

function mealEstimateBlockedResponse(resultFields) {
  return {
    responseText: responses.mealEstimateClarification(),
    result: Object.assign({
      handled: 'meal_invalid_estimate_blocked',
      invalidEstimateGuard: true
    }, resultFields || {})
  };
}

function hasStructuredMealClarificationItems(items) {
  return Array.isArray(items) && items.some(item =>
    item
    && typeof item === 'object'
    && normalizeTextValue(item.name || item.displayName || item.label)
  );
}

function isBlockedStructuralMealClarificationIntent(intent) {
  const normalizedIntent = normalizeTextValue(intent);
  if (!normalizedIntent) return false;
  if (STRUCTURAL_MEAL_CLARIFICATION_BLOCKED_INTENTS.has(normalizedIntent)) return true;
  return normalizedIntent.startsWith('profile_')
    || normalizedIntent.startsWith('memory_')
    || normalizedIntent.startsWith('conversation_')
    || normalizedIntent.startsWith('safety_');
}

function allowsStructuralMealClarificationOwnership(route, mealSemanticResult) {
  return !isBlockedStructuralMealClarificationIntent(route && route.intent)
    && !isBlockedStructuralMealClarificationIntent(mealSemanticResult && mealSemanticResult.intent);
}

function hasStructuredMealClarificationCandidate(parsed, mealSemanticResult) {
  if (hasStructuredMealClarificationItems(parsed && parsed.items)) return true;
  if (normalizeTextValue(parsed && (parsed.mealName || parsed.summary))) return true;
  if (hasStructuredMealClarificationItems(mealSemanticResult && mealSemanticResult.items)) return true;
  return !!normalizeTextValue(
    mealSemanticResult && (mealSemanticResult.mealName || mealSemanticResult.summary)
  );
}

function buildMealClarificationParsedCandidate(route, parsed, mealSemanticResult, resolvedMealSemanticMode) {
  if (hasStructuredMealClarificationItems(parsed && parsed.items)) {
    return parsed;
  }
  if (!allowsStructuralMealClarificationOwnership(route, mealSemanticResult)) {
    return parsed || null;
  }
  if (!hasStructuredMealClarificationCandidate(parsed, mealSemanticResult)) {
    return parsed || null;
  }
  const semanticRecord = mealSemantic.mealResultToRecord(mealSemanticResult, resolvedMealSemanticMode);
  return hasStructuredMealClarificationItems(semanticRecord && semanticRecord.items)
    ? semanticRecord
    : (parsed || null);
}

function hasMealQuantityClarificationSignal(route, rawText, parsedCandidate, mealSemanticResult) {
  const routeQuestion = normalizeTextValue(route && route.clarificationQuestion);
  const semanticQuestion = normalizeTextValue(mealSemanticResult && mealSemanticResult.clarificationQuestion);
  if (mealClarificationBridge.isQuantityClarificationCandidate(rawText, parsedCandidate, mealSemanticResult)) {
    return true;
  }
  return !!(
    hasStructuredMealClarificationCandidate(parsedCandidate, mealSemanticResult)
    && (
      (route && route.needsClarification)
      || (mealSemanticResult && mealSemanticResult.needsClarification)
      || (routeQuestion && MEAL_QUANTITY_CLARIFICATION_SIGNAL_RE.test(routeQuestion))
      || (semanticQuestion && MEAL_QUANTITY_CLARIFICATION_SIGNAL_RE.test(semanticQuestion))
    )
  );
}

function shouldV3OwnFirstTurnMealClarification(route, mealSemanticResult, controllerV3Mode, rawText, parsedCandidate) {
  if (controllerV3Mode !== mealClarificationControllerV3.CONTROLLER_MODES.TAKEOVER) {
    return false;
  }
  if (!allowsStructuralMealClarificationOwnership(route, mealSemanticResult)) {
    return false;
  }
  if (!hasStructuredMealClarificationCandidate(parsedCandidate, mealSemanticResult)) {
    return false;
  }
  return hasMealQuantityClarificationSignal(route, rawText, parsedCandidate, mealSemanticResult);
}

function buildPendingMealDraft(parsed, mealSemanticResult, resolvedMealSemanticMode) {
  const draft = Object.assign({}, parsed || {});
  draft.summary = mealSemanticResult && mealSemanticResult.summary
    ? mealSemanticResult.summary
    : parsed && parsed.summary
      ? parsed.summary
      : null;
  draft.rawText = mealSemanticResult && mealSemanticResult.rawText
    ? mealSemanticResult.rawText
    : parsed && parsed.rawText
      ? parsed.rawText
      : null;
  draft.items = Array.isArray(parsed && parsed.items)
    ? JSON.parse(JSON.stringify(parsed.items))
    : [];
  draft.source = resolvedMealSemanticMode === 'gemini'
    ? 'meal_semantic_gemini_pending'
    : 'meal_semantic_mock_pending';
  draft.note = mealSemanticResult && mealSemanticResult.clarificationQuestion
    ? mealSemanticResult.clarificationQuestion
    : draft.note || 'Belirsiz öğün, kullanıcı onayı bekliyor.';
  draft.uncertain = true;
  return draft;
}

function isTakeoverDraftReadyForConfirmation(draft) {
  const draftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(draft || {});
  return draftState.readyForConfirmation === true;
}

function deriveMealClarificationLifecycleState(question) {
  const reason = normalizeTextValue(question && question.reason);
  return reason === 'portion_detail_missing' ? 'awaiting_portion_detail' : 'awaiting_quantity';
}

function buildSyntheticMealDraftRef() {
  return `draft_${newEventId().slice(3)}`;
}

function buildSyntheticMealLifecycleId() {
  return `meal_lifecycle_${newEventId().slice(3)}`;
}

function buildV2CompatibleMealClarificationQuestion(activeQuestion, mealDraft, options) {
  if (!activeQuestion || typeof activeQuestion !== 'object') return null;
  const draft = mealDraft && typeof mealDraft === 'object' ? cloneJson(mealDraft) : {};
  const questionDraft = activeQuestion.mealDraft && typeof activeQuestion.mealDraft === 'object'
    ? cloneJson(activeQuestion.mealDraft)
    : {};
  const opts = options && typeof options === 'object' ? options : {};
  const draftRef = normalizeTextValue(
    opts.draftRef
    || questionDraft.draftRef
    || questionDraft.draftId
    || draft.draftRef
    || draft.draftId
  ) || buildSyntheticMealDraftRef();
  const lifecycleId = normalizeTextValue(
    opts.lifecycleId
    || activeQuestion.lifecycleId
    || activeQuestion.lifecycle && activeQuestion.lifecycle.lifecycleId
    || questionDraft.lifecycleId
    || draft.lifecycleId
  ) || buildSyntheticMealLifecycleId();
  const questionItem = Array.isArray(questionDraft.items) && questionDraft.items[0] && typeof questionDraft.items[0] === 'object'
    ? cloneJson(questionDraft.items[0])
    : null;
  const mergedItems = Array.isArray(draft.items) ? cloneJson(draft.items) : [];
  if (questionItem) {
    if (!mergedItems.length) {
      mergedItems.push(questionItem);
    } else {
      mergedItems[0] = Object.assign({}, mergedItems[0], {
        name: questionItem.name || mergedItems[0].name,
        quantity: questionItem.quantity != null ? questionItem.quantity : mergedItems[0].quantity,
        unit: questionItem.unit || mergedItems[0].unit,
        amountText: questionItem.amountText || mergedItems[0].amountText
      });
    }
  }

  const nextQuestion = cloneJson(activeQuestion);
  nextQuestion.draftRef = draftRef;
  nextQuestion.lifecycleId = lifecycleId;
  nextQuestion.lifecycle = {
    family: 'meal_clarification_v2',
    state: deriveMealClarificationLifecycleState(nextQuestion),
    lifecycleId,
    draftRef
  };
  nextQuestion.mealDraft = Object.assign({}, draft, questionDraft, {
    draftId: draftRef,
    draftRef,
    lifecycleId,
    items: mergedItems.length ? mergedItems : (Array.isArray(questionDraft.items) ? cloneJson(questionDraft.items) : []),
    missingFields: Array.isArray(draft.missingFields) && draft.missingFields.length
      ? cloneJson(draft.missingFields)
      : (Array.isArray(questionDraft.missingFields) ? cloneJson(questionDraft.missingFields) : ['quantity']),
    clarificationStep: normalizeTextValue(draft.clarificationStep)
      || normalizeTextValue(questionDraft.clarificationStep)
      || 'quantity'
  });
  nextQuestion.correlation = Object.assign({}, nextQuestion.correlation || {}, {
    pendingId: Object.prototype.hasOwnProperty.call(opts, 'pendingId')
      ? opts.pendingId || null
      : (nextQuestion.correlation && nextQuestion.correlation.pendingId) || null,
    sourceMessageId: nextQuestion.correlation && nextQuestion.correlation.sourceMessageId || null,
    photoAttemptId: nextQuestion.correlation && nextQuestion.correlation.photoAttemptId || null,
    mediaItemId: nextQuestion.correlation && nextQuestion.correlation.mediaItemId || null
  });
  return nextQuestion;
}

function openMealQuantityClarificationQuestion(ctx, parsed, mealSemanticResult, resolvedMealSemanticMode, options) {
  const mealDraft = buildPendingMealDraft(parsed, mealSemanticResult, resolvedMealSemanticMode);
  const opts = options && typeof options === 'object' ? options : {};
  const activeQuestion = mealClarificationBridge.buildQuantityActiveQuestion({
    rawText: ctx.inputText || ctx.rawMessage,
    parsed,
    mealSemanticResult,
    sourceMessageId: ctx.sourceMessageId || null,
    mediaItemId: ctx.mediaItemId || null,
    pendingId: Object.prototype.hasOwnProperty.call(opts, 'pendingId') ? opts.pendingId || null : null,
    draftId: opts.draftRef || null,
    now: ctx.tsIso,
    ttlMs: sessionState.DEFAULT_ACTIVE_QUESTION_TTL_MS
  });
  if (!activeQuestion) return null;
  const v2Question = buildV2CompatibleMealClarificationQuestion(activeQuestion, mealDraft, {
    pendingId: Object.prototype.hasOwnProperty.call(opts, 'pendingId') ? opts.pendingId || null : null,
    draftRef: opts.draftRef || null,
    lifecycleId: opts.lifecycleId || null
  });
  if (!v2Question) return null;
  clearActiveQuestionIfPresent(ctx, 'superseded');
  setMealClarificationQuestion(ctx, v2Question);
  return v2Question;
}

function canCreatePendingMealDraftFromLifecycle(draft) {
  if (!isTakeoverDraftReadyForConfirmation(draft)) return false;
  return !!(
    draft
    && Array.isArray(draft.items)
    && draft.items.length
    && hasReliablePositiveMealEstimate(draft)
  );
}

function buildMealClarificationRecoveryQuestionText(activeQuestion, nextMealDraft) {
  const draft = nextMealDraft && typeof nextMealDraft === 'object' ? nextMealDraft : {};
  const mealName = normalizeTextValue(
    activeQuestion && activeQuestion.mealDraft
      && Array.isArray(activeQuestion.mealDraft.items)
      && activeQuestion.mealDraft.items[0]
      && activeQuestion.mealDraft.items[0].name
    || draft.displayName
    || draft.mealName
    || Array.isArray(draft.items) && draft.items[0] && draft.items[0].name
    || draft.rawText
  ) || 'bu öğün';
  return `Miktarı aldım. Güvenli kaydedebilmem için ${mealName} öğününü tam adıyla yeniden yazar mısın? Örnek: "iki ${mealName}".`;
}

function recoverMealClarificationDraftFromEvents(ctx, activeQuestion, resolvedMealSemanticMode) {
  if (!ctx || !activeQuestion) return null;
  const eventDateStr = normalizeTextValue(activeQuestion.createdAt || ctx.tsIso || ctx.dateStr)
    ? String(activeQuestion.createdAt || ctx.tsIso || ctx.dateStr).slice(0, 10)
    : ctx.dateStr;
  const events = readEventLinesSafe(ctx.rootDir, ctx.userId, eventDateStr);
  for (let idx = events.length - 1; idx >= 0; idx -= 1) {
    const event = events[idx];
    if (!event || event.type !== 'meal_log') continue;
    const handled = normalizeTextValue(event.result && event.result.handled);
    if (handled !== 'meal_quantity_clarification_active_question_open'
        && handled !== 'meal_quantity_clarification_pending_open') {
      continue;
    }
    if (event.timestamp && ctx.tsIso && new Date(event.timestamp).getTime() > new Date(ctx.tsIso).getTime()) {
      continue;
    }
    const parsed = event.parsed && event.parsed.entities && event.parsed.entities.parsed;
    const semanticResult = event.semantic && event.semantic.intent === 'meal_log' ? event.semantic : null;
    if (!parsed || !semanticResult) continue;
    const recoveredDraft = buildPendingMealDraft(parsed, semanticResult, resolvedMealSemanticMode);
    if (recoveredDraft && Array.isArray(recoveredDraft.items) && recoveredDraft.items.length) {
      return recoveredDraft;
    }
  }
  return null;
}

function buildPendingSummary(activePending) {
  return {
    hasActivePending: !!activePending,
    pendingType: activePending && activePending.type || null,
    pendingCount: activePending ? 1 : 0,
    awaitingConfirmation: !!activePending,
    summaryTag: activePending && activePending.type || null
  };
}

function buildRecentAssistantQuestionSummary(sessionStateSummary) {
  const activeQuestion = sessionStateSummary && sessionStateSummary.activeQuestion;
  if (!activeQuestion) {
    return {
      hasQuestion: false,
      questionFamily: null,
      expectedAnswerType: null,
      questionText: null
    };
  }
  return {
    hasQuestion: true,
    questionFamily: activeQuestion.type || null,
    expectedAnswerType: activeQuestion.expectedAnswerType || null,
    questionText: activeQuestion.questionText || null
  };
}

function buildCortexContextPacketInput(ctx, state) {
  return {
    routeResolutionState: state,
    activePending: state && state.activePending || null,
    sessionStateSummary: state && state.sessionStateSummary || null,
    recentAssistantQuestionSummary: state && state.recentAssistantQuestionSummary || null,
    currentMessageModality: ctx && ctx.messageType || null,
    accessState: ctx && ctx.identityWasMissing ? 'identity_missing' : 'active'
  };
}

function buildShadowTimestampContext(tsIso, dateStr) {
  const hour = new Date(tsIso).getUTCHours();
  let timeOfDay = 'afternoon';
  if (Number.isFinite(hour)) {
    if (hour < 12) timeOfDay = 'morning';
    else if (hour >= 18) timeOfDay = 'evening';
  }
  return {
    nowIso: tsIso,
    localDate: dateStr,
    timeOfDay
  };
}

function buildActiveQuestionShadowDecisionInput(ctx, state) {
  return {
    normalizedText: ctx.inputText,
    originalMessageType: ctx.originalMessageType,
    effectiveSemanticMessageType: ctx.effectiveSemanticMessageType,
    userRef: {
      userId: ctx.userId,
      channel: ctx.provider,
      providerUserId: ctx.providerUserId
    },
    accessStatus: 'active',
    safetyPrecheck: {
      status: 'clear',
      severity: 'low',
      flags: []
    },
    activePendingSummary: buildPendingSummary(state.activePending),
    sessionStateSummary: state.sessionStateSummary,
    recentAssistantQuestionSummary: state.recentAssistantQuestionSummary,
    mediaCorrelation: {
      hasContext: !!(ctx.sourceMessageId || ctx.mediaId || ctx.mediaItemId),
      sourceMessageId: ctx.sourceMessageId || null,
      correlationType: ctx.mediaItemId ? 'media_item' : (ctx.sourceMessageId ? 'source_message' : null)
    },
    voiceCorrelation: {
      hasTranscript: ctx.originalMessageType === 'audio' && typeof ctx.inputText === 'string' && ctx.inputText.trim().length > 0,
      sourceMessageId: ctx.sourceMessageId || null,
      transcriptionConfidence: ctx.transcriptionConfidence || null,
      asrUncertain: false
    },
    availableCapabilities: {
      canWriteMeals: true,
      canRunReports: true,
      supportsConversation: true,
      supportsShadowOnly: true
    },
    timestampContext: buildShadowTimestampContext(ctx.tsIso, ctx.dateStr)
  };
}

function decideSemanticOwnerShadowInteraction(ctx, state) {
  return interactionOrchestrator.decideInteraction(
    buildActiveQuestionShadowDecisionInput(ctx, state)
  );
}

function resolveSemanticOwnerSocialRepairRoute(ctx, state, route) {
  if (!canUseTextSemanticRouting(ctx)) return null;
  if (!route || route.intent !== 'fallback') return null;
  if (state.hasPending) return null;
  if (state.sessionStateSummary && state.sessionStateSummary.activeQuestion) return null;

  const decision = decideSemanticOwnerShadowInteraction(ctx, state);
  if (!decision
      || decision.intentFamily !== interactionOrchestrator.INTENT_FAMILIES.CONVERSATION
      || decision.contextRelation !== interactionOrchestrator.CONTEXT_RELATIONS.NEW_REQUEST
      || decision.responseGoal !== 'social_repair') {
    return null;
  }

  return {
    intent: 'conversation_social_repair',
    confidence: typeof decision.confidence === 'number' ? decision.confidence : 0.82,
    entities: {
      conversational: {
        tags: ['semantic_owner_shadow', 'social_repair']
      }
    }
  };
}

function evaluateCentralSemanticOwnerRuntime(ctx, state, route) {
  return semanticOwnerShadowRuntime.evaluateRuntimeShadow({
    rootDir: ctx.rootDir,
    userId: ctx.userId,
    nowIso: ctx.tsIso,
    originalMessageType: ctx.originalMessageType,
    effectiveSemanticMessageType: ctx.effectiveSemanticMessageType,
    textSummary: ctx.inputText || ctx.rawMessage || '',
    intent: route && route.intent || null,
    route,
    runtimeState: state,
    currentHandled: true
  });
}

function maybeAttachRuntimeShadowMetadata(opts, response, observation) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const baseResponse = response && typeof response === 'object' ? response : {};

  if (typeof o.shadowRuntimeTraceSink === 'function' && observation && observation.metadata) {
    try {
      o.shadowRuntimeTraceSink(JSON.parse(JSON.stringify(observation.metadata)));
    } catch (_) {
      // Shadow traces are test/local only and must never affect runtime behavior.
    }
  }

  if (o.includeShadowRuntimeMeta !== true || !observation || !observation.metadata) {
    return baseResponse;
  }

  return Object.assign({}, baseResponse, {
    shadowRuntime: observation.metadata
  });
}

function resolveS6FrontControllerSafetyStatus(route) {
  const routeIntent = normalizeTextValue(route && route.intent);
  return routeIntent && routeIntent.startsWith('boundary_')
    ? 'bounded_handoff'
    : 'clear';
}

function evaluateS6FrontControllerRuntime(ctx, state, route, legacySemanticOwnerObservation, response, options) {
  const o = options && typeof options === 'object' ? options : {};
  return semanticFrontController.evaluateFrontController({
    rootDir: ctx.rootDir,
    userId: ctx.userId,
    provider: ctx.provider,
    source: ctx.source,
    nowIso: ctx.tsIso,
    originalMessageType: ctx.originalMessageType,
    effectiveSemanticMessageType: ctx.effectiveSemanticMessageType,
    inputText: ctx.inputText,
    rawMessage: ctx.rawMessage,
    sourceMessageId: ctx.sourceMessageId || null,
    mediaId: ctx.mediaId || null,
    mediaItemId: ctx.mediaItemId || null,
    frontControllerMode: o.frontControllerMode,
    allowNoWriteTakeover: o.allowNoWriteTakeover,
    adaptiveConversationMode: o.adaptiveConversationMode,
    allowAdaptiveConversationTakeover: o.allowAdaptiveConversationTakeover,
    allowAdaptiveConversationReplyOwnership: o.allowAdaptiveConversationReplyOwnership,
    conversationEngineMode: o.conversationEngineMode,
    conversationLlmMode: o.conversationLlmMode,
    conversationLlmClient: o.conversationLlmClient || o.llmClient || o.client,
    conversationLlmFetch: o.conversationLlmFetch || o.fetch,
    mockConversationDecision: o.mockConversationDecision,
    mockConversationRawResponse: o.mockConversationRawResponse,
    forceConversationLlmTimeout: o.forceConversationLlmTimeout === true,
    route,
    runtimeState: state,
    response,
    accessSummary: {
      status: ctx.identityWasMissing ? 'missing_identity' : 'active'
    },
    safetySummary: {
      status: resolveS6FrontControllerSafetyStatus(route)
    },
    legacySemanticOwnerObservation
  });
}

function isS6NoWriteTakeoverPlanActive(observation) {
  const applyPlan = observation
    && observation.metadata
    && observation.metadata.apply_plan;
  return !!(applyPlan
    && applyPlan.action === 'bounded_reply'
    && applyPlan.executor === 'bounded_reply'
    && applyPlan.write_policy === 'no_write'
    && applyPlan.no_state_mutation === true);
}

function resolveAdaptiveConversationReplyOwnership(observation) {
  const ownership = observation && observation.adaptiveConversationReplyOwnership;
  if (!(ownership
      && ownership.allowed === true
      && ownership.response_source === 's6_adaptive_conversation'
      && ownership.direct_whatsapp_send_allowed !== true
      && ownership.no_state_mutation === true
      && ownership.no_write_guarantee !== false
      && responses.validateS6AdaptiveConversationReplyText(ownership.reply_text))) {
    return null;
  }
  return ownership;
}

function maybeAttachS6FrontControllerMetadata(opts, response, observation) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const baseResponse = response && typeof response === 'object' ? response : {};

  if (typeof o.s6FrontControllerTraceSink === 'function' && observation && observation.metadata) {
    try {
      o.s6FrontControllerTraceSink(JSON.parse(JSON.stringify(observation.metadata)));
    } catch (_) {
      // S6 shadow traces are test/local only and must never affect runtime behavior.
    }
  }

  if (o.includeS6FrontControllerMeta !== true || !observation || !observation.metadata) {
    return baseResponse;
  }

  return Object.assign({}, baseResponse, {
    semanticFrontController: observation.metadata
  });
}

async function evaluateS6FrontControllerRuntimeAsync(ctx, state, route, legacySemanticOwnerObservation, response, options) {
  const o = options && typeof options === 'object' ? options : {};
  return semanticFrontController.evaluateFrontControllerAsync({
    rootDir: ctx.rootDir,
    userId: ctx.userId,
    provider: ctx.provider,
    source: ctx.source,
    nowIso: ctx.tsIso,
    originalMessageType: ctx.originalMessageType,
    effectiveSemanticMessageType: ctx.effectiveSemanticMessageType,
    inputText: ctx.inputText,
    rawMessage: ctx.rawMessage,
    sourceMessageId: ctx.sourceMessageId || null,
    mediaId: ctx.mediaId || null,
    mediaItemId: ctx.mediaItemId || null,
    frontControllerMode: o.frontControllerMode,
    allowNoWriteTakeover: o.allowNoWriteTakeover,
    adaptiveConversationMode: o.adaptiveConversationMode,
    allowAdaptiveConversationTakeover: o.allowAdaptiveConversationTakeover,
    allowAdaptiveConversationReplyOwnership: o.allowAdaptiveConversationReplyOwnership,
    conversationEngineMode: o.conversationEngineMode,
    conversationLlmMode: o.conversationLlmMode,
    conversationLlmClient: o.conversationLlmClient || o.llmClient || o.client,
    conversationLlmFetch: o.conversationLlmFetch || o.fetch,
    mockConversationDecision: o.mockConversationDecision,
    mockConversationRawResponse: o.mockConversationRawResponse,
    forceConversationLlmTimeout: o.forceConversationLlmTimeout === true,
    route,
    runtimeState: state,
    response,
    accessSummary: {
      status: ctx.identityWasMissing ? 'missing_identity' : 'active'
    },
    safetySummary: {
      status: resolveS6FrontControllerSafetyStatus(route)
    },
    legacySemanticOwnerObservation
  });
}

async function maybeDelegateToCortexTopLevelArbiterAsync(ctx, o, state) {
  const trace = ensureCortexProbeTrace(ctx);
  const mode = cortexTopLevelTextArbiter.resolveCortexMode(o);
  const stateSnapshot = buildCortexProbeStateSnapshot(state);
  const beforeReason = determineCortexBeforeCall(null, ctx, mode);
  const willAttempt = !beforeReason;
  const startedAt = Date.now();

  trace.cortexAttempted = true;
  maybeRecordLangsmithCheckpoint(ctx, 'cortex_summary', compactSafeObject(Object.assign(
    {
      semanticFrontDecision: willAttempt ? 'attempt' : 'skip',
      semanticFrontReason: beforeReason || 'eligible',
      semanticFrontApplied: false
    },
    buildLangsmithPendingSummary(state)
  )));
  cortexRuntimeProbe.logEvent(ctx.rootDir, Object.assign({
    timestamp: ctx.tsIso,
    eventKind: 'cortex_top_level_before_call',
    userId: ctx.userId,
    messageType: ctx.messageType,
    cortexMode: mode,
    willAttempt,
    reason: beforeReason
  }, stateSnapshot));

  let cortexResult;
  try {
    cortexResult = await withLangsmithDiagnosticSpan(
      ctx,
      'cortex_semantic_decision',
      Object.assign(
        {
          status: willAttempt ? 'attempt' : 'skip',
          decisionOwner: 'cortex_top_level',
          decisionStatus: willAttempt ? 'attempt' : 'skip',
          blockedReason: beforeReason || null
        },
        buildDiagnosticActiveStateSummary(state)
      ),
      () => cortexTopLevelTextArbiter.evaluateCortexTopLevelArbiterAsync(
        ctx,
        state,
        o
      ),
      {
        resolveOutputFields: result => Object.assign(
          buildDiagnosticCortexDecisionSummary(
            result,
            !!(result && result.delegate_to_legacy === false && result.reply_draft),
            beforeReason
          ),
          { durationMs: Date.now() - startedAt }
        )
      }
    );
  } catch (err) {
    const safeError = cortexRuntimeProbe.sanitizeError(err);
    maybeRecordLangsmithCheckpoint(ctx, 'error_summary', {
      errorToken: 'cortex_top_level_exception',
      semanticFrontDecision: 'exception',
      semanticFrontReason: 'fail_closed_to_legacy'
    });
    cortexRuntimeProbe.logEvent(ctx.rootDir, {
      timestamp: ctx.tsIso,
      eventKind: 'cortex_top_level_exception',
      userId: ctx.userId,
      messageType: ctx.messageType,
      cortexMode: mode,
      elapsedMs: Date.now() - startedAt,
      errorType: safeError.errorType,
      stackFirstLine: safeError.stackFirstLine,
      failClosedToLegacy: true
    });
    throw err;
  }

  const elapsedMs = Date.now() - startedAt;
  const handledByCortex = !!(cortexResult && cortexResult.delegate_to_legacy === false && cortexResult.reply_draft);
  trace.cortexHandled = handledByCortex;
  maybeRecordLangsmithCheckpoint(
    ctx,
    'cortex_summary',
    buildLangsmithCortexSummary(cortexResult, handledByCortex, beforeReason)
  );

  cortexRuntimeProbe.logEvent(ctx.rootDir, {
    timestamp: ctx.tsIso,
    eventKind: 'cortex_top_level_after_call',
    userId: ctx.userId,
    messageType: ctx.messageType,
    cortexMode: mode,
    elapsedMs,
    decision: cortexResult && cortexResult.cortex_decision || null,
    reason: cortexResult && cortexResult.cortex_reason || null,
    delegate_to_legacy: cortexResult && cortexResult.delegate_to_legacy === true,
    handledByCortex,
    llm_adapter: cortexResult && cortexResult.llm_adapter || null,
    decision_valid: cortexResult && cortexResult.decision_valid,
    policy_status: cortexResult && cortexResult.policy_status || null,
    reply_ownership_applied: cortexResult && cortexResult.reply_ownership_applied === true,
    blocked_reason: cortexResult && cortexResult.blocked_reason || null,
    fallback_reason: cortexResult && (cortexResult.validation_reason || cortexResult.api_error || cortexResult.blocked_reason || cortexResult.cortex_reason) || null,
    errorType: cortexResult && (cortexResult.api_error || cortexResult.validation_reason) || null,
    httpStatus: cortexResult && Number.isFinite(Number(cortexResult.httpStatus)) ? Number(cortexResult.httpStatus) : null,
    apiErrorStatus: cortexResult && cortexResult.apiErrorStatus || null,
    apiErrorCode: cortexResult && Number.isFinite(Number(cortexResult.apiErrorCode))
      ? Number(cortexResult.apiErrorCode)
      : null,
    apiErrorMessagePreview: cortexResult && cortexResult.apiErrorMessagePreview || null,
    apiErrorReasons: cortexResult && Array.isArray(cortexResult.apiErrorReasons)
      ? cortexResult.apiErrorReasons
      : null,
    apiErrorFieldViolations: cortexResult && Array.isArray(cortexResult.apiErrorFieldViolations)
      ? cortexResult.apiErrorFieldViolations
      : null,
    canonical_write: cortexResult && cortexResult.canonical_write === true,
    pending_mutation: cortexResult && cortexResult.pending_mutation === true,
    memory_mutation: cortexResult && cortexResult.memory_mutation === true,
    report_mutation: cortexResult && cortexResult.report_mutation === true
  });

  if (!cortexResult || cortexResult.delegate_to_legacy !== false) return null;
  if (!cortexResult.reply_draft) return null;

  const response = {
    ok: true,
    userId: ctx.userId,
    intent: 'cortex_top_level_no_write',
    responseText: cortexResult.reply_draft,
    result: {
      handled: 'cortex_top_level_no_write',
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      noPendingResolution: true,
      noStateMutation: true,
      responseSource: cortexTopLevelTextArbiter.CORTEX_RESPONSE_SOURCE,
      cortexTopLevel: 'reply_ownership_applied',
      cortex_top_level_attempted: true,
      cortex_decision: cortexResult.cortex_decision,
      cortex_reason: cortexResult.cortex_reason,
      llm_adapter: cortexResult.llm_adapter,
      decision_valid: cortexResult.decision_valid,
      policy_status: cortexResult.policy_status,
      write_policy: cortexResult.write_policy,
      reply_ownership_applied: true,
      delegate_to_legacy: false,
      canonical_write: false,
      pending_mutation: false,
      memory_mutation: false,
      report_mutation: false
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };

  return { handled: true, response, cortexResult };
}

async function maybeApplyAdaptiveConversationReplyOwnershipAsync(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation
) {
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'adaptive_conversation_start',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: 's6_adaptive_conversation'
  }, buildOwnerOrderingStateFlags(state)));
  const candidateObservation = await evaluateS6FrontControllerRuntimeAsync(
    ctx,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    null,
    o
  );
  const ownership = resolveAdaptiveConversationReplyOwnership(candidateObservation);
  emitOwnerOrderingTrace(ctx, {
    checkpoint: 'adaptive_conversation_result',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: ownership ? 's6_adaptive_conversation' : null,
    applied: !!ownership,
    reason: ownership
      ? 'reply_ownership_applied'
      : candidateObservation
        && candidateObservation.adaptiveConversationReplyOwnership
        && candidateObservation.adaptiveConversationReplyOwnership.reason || null,
    writePolicy: ownership ? 'no_write' : null
  });
  if (!ownership) return { response: null, observation: candidateObservation };

  const response = maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: effectiveRoute.intent,
    responseText: ownership.reply_text,
    route: effectiveRoute,
    result: {
      handled: 'conversational_no_write',
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      noPendingResolution: true,
      noStateMutation: true,
      responseSource: ownership.response_source,
      s6AdaptiveConversation: 'reply_ownership',
      classification: effectiveRoute.entities && effectiveRoute.entities.conversational
        ? effectiveRoute.entities.conversational.tags
        : []
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);

  return { response, observation: candidateObservation };
}

function maybeApplyS6NoWriteTakeover(ctx, o, state, effectiveRoute, semanticOwnerRuntimeObservation) {
  const candidateObservation = evaluateS6FrontControllerRuntime(
    ctx,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    null,
    o
  );
  if (!isS6NoWriteTakeoverPlanActive(candidateObservation)) {
    return null;
  }

  const responseText = responses.resolveS6BoundedReply(effectiveRoute.intent, {
    overrideText: o && o.s6BoundedReplyOverride
  });
  if (!responses.validateS6BoundedReplyText(responseText)) {
    return null;
  }

  return maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: effectiveRoute.intent,
    responseText,
    route: effectiveRoute,
    result: {
      handled: 'conversational_no_write',
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      noPendingResolution: true,
      noStateMutation: true,
      s6Takeover: 'no_write_social_repair',
      classification: effectiveRoute.entities && effectiveRoute.entities.conversational
        ? effectiveRoute.entities.conversational.tags
        : []
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);
}

function maybeApplyAdaptiveConversationReplyOwnership(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation
) {
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'adaptive_conversation_start',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: 's6_adaptive_conversation'
  }, buildOwnerOrderingStateFlags(state)));
  const candidateObservation = evaluateS6FrontControllerRuntime(
    ctx,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    null,
    o
  );
  const ownership = resolveAdaptiveConversationReplyOwnership(candidateObservation);
  emitOwnerOrderingTrace(ctx, {
    checkpoint: 'adaptive_conversation_result',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: ownership ? 's6_adaptive_conversation' : null,
    applied: !!ownership,
    reason: ownership
      ? 'reply_ownership_applied'
      : candidateObservation
        && candidateObservation.adaptiveConversationReplyOwnership
        && candidateObservation.adaptiveConversationReplyOwnership.reason || null,
    writePolicy: ownership ? 'no_write' : null
  });
  if (!ownership) return null;

  return maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: effectiveRoute.intent,
    responseText: ownership.reply_text,
    route: effectiveRoute,
    result: {
      handled: 'conversational_no_write',
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      noPendingResolution: true,
      noStateMutation: true,
      responseSource: ownership.response_source,
      s6AdaptiveConversation: 'reply_ownership',
      classification: effectiveRoute.entities && effectiveRoute.entities.conversational
        ? effectiveRoute.entities.conversational.tags
        : []
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);
}

function isTakeoverCorrectionClarificationActiveQuestion(activeQuestion) {
  if (!activeQuestion || typeof activeQuestion !== 'object') return false;
  return normalizeTextValue(activeQuestion.type) === LOCAL_MEAL_CORRECTION_TAKEOVER_CLARIFICATION_TYPE
    && normalizeTextValue(activeQuestion.expectedAnswerType) === LOCAL_MEAL_CORRECTION_EXPECTED_ANSWER_TYPE;
}

function markSemanticOwnerTakeoverApplied(observation, outcome) {
  if (!observation || !observation.metadata || !observation.metadata.takeover) return;
  observation.metadata.takeover.applied = true;
  observation.metadata.takeover.outcome = normalizeTextValue(outcome) || 'applied';
  if (observation.takeover && typeof observation.takeover === 'object') {
    observation.takeover.applied = true;
    observation.takeover.outcome = observation.metadata.takeover.outcome;
  }
}

function semanticOwnerCorrectionClarificationQuestion(kind, route) {
  const routeQuestion = normalizeTextValue(route && route.clarificationQuestion);
  if (routeQuestion) return routeQuestion;
  if (kind === 'latest_canonical_meal') {
    return 'Son kaydı doğrudan değiştirmiyorum. Hangi öğünü ve yeni miktarı tek mesajda yazar mısın?';
  }
  return 'Hangi öğünü düzeltmek istediğini ve yeni miktarı tek mesajda yazar mısın?';
}

function isSemanticOwnerReportTakeoverEligible(observation) {
  return !!(observation
    && observation.takeover
    && observation.takeover.active
    && observation.contract
    && observation.contract.ok === true
    && observation.contract.contractType === 'report');
}

function semanticOwnerCorrectionTakeoverType(observation) {
  if (!(observation
      && observation.takeover
      && observation.takeover.active
      && observation.contract
      && observation.contract.ok === true)) {
    return null;
  }
  if (observation.contract.contractType === 'correction_active_pending') return 'active_pending';
  if (observation.contract.contractType === 'correction_latest_canonical') return 'latest_canonical_meal';
  if (observation.contract.contractType === 'correction_ambiguous') return 'ambiguous';
  return null;
}

function buildMealClarificationV2ShadowContext(ctx, state) {
  return {
    userId: ctx.userId,
    provider: ctx.provider,
    channel: ctx.provider === 'cli' ? 'internal' : ctx.provider,
    source: ctx.source,
    inputType: ctx.originalMessageType === 'audio' ? 'voice' : 'text',
    messageType: ctx.messageType,
    originalMessageType: ctx.originalMessageType,
    inputText: ctx.inputText,
    transcribedText: ctx.originalMessageType === 'audio' ? ctx.inputText : null,
    transcriptionConfidence: ctx.transcriptionConfidence || null,
    sourceMessageId: ctx.sourceMessageId || null,
    mediaItemId: ctx.mediaItemId || null,
    tsIso: ctx.tsIso,
    sessionStateSummary: state.sessionStateSummary,
    activePending: state.activePending,
    accessSummary: {
      status: 'active'
    },
    safetyPrecheck: {
      status: 'clear',
      severity: 'low'
    }
  };
}

function resolveMealClarificationV2BridgeMode(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  return mealClarificationBridgeV2.getMealClarificationV2BridgeMode({
    mealClarificationV2BridgeMode: o.mealClarificationV2BridgeMode
  });
}

function resolveMealClarificationControllerV3Mode(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  return mealClarificationControllerV3.getMealClarificationControllerV3Mode({
    mealClarificationControllerV3Mode: o.mealClarificationControllerV3Mode,
    controllerV3Mode: o.controllerV3Mode
  });
}

function buildMealClarificationControllerV3Context(ctx, state) {
  return {
    userId: ctx.userId,
    projectRoot: ctx.rootDir,
    inputText: ctx.inputText,
    transcribedText: ctx.originalMessageType === 'audio' ? ctx.inputText : null,
    channel: ctx.provider === 'cli' ? 'internal' : ctx.provider,
    inputType: ctx.originalMessageType === 'audio' ? 'audio_transcript' : 'text',
    activeQuestion: state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null,
    activePending: state && state.activePending || null,
    activePendingSummary: buildPendingSummary(state && state.activePending || null),
    now: ctx.tsIso,
    options: {
      mealSemanticMode: state && state.resolvedMealSemanticMode || null
    }
  };
}

function getCompatibleMealClarificationControllerV3Pending(activeQuestion, activePending) {
  const activePendingMeal = activePending && activePending.type === 'meal_log_confirmation'
    ? activePending
    : null;
  if (!activePendingMeal) return null;
  const correlatedPendingId = normalizeTextValue(
    activeQuestion && activeQuestion.correlation && activeQuestion.correlation.pendingId
  );
  if (correlatedPendingId && activePendingMeal.pendingId !== correlatedPendingId) {
    return null;
  }
  return activePendingMeal;
}

function buildMealClarificationControllerV3FollowupQuestion(activeQuestion, nextMealDraft, questionText) {
  if (!activeQuestion || !questionText) return null;
  const draftSource = nextMealDraft && typeof nextMealDraft === 'object'
    ? cloneJson(nextMealDraft)
    : cloneJson(activeQuestion.mealDraft || {});
  const draftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(draftSource);
  const draft = cloneJson(draftState.draft);
  const expectsMealDetail = draftState.needsMealIdentity && !draftState.needsQuantity;
  return Object.assign({}, activeQuestion, {
    type: expectsMealDetail ? 'meal_clarification' : 'meal_quantity_clarification',
    expectedAnswerType: expectsMealDetail ? 'meal_detail' : 'quantity',
    questionText,
    mealDraft: draft
  });
}

function openMealClarificationControllerV3BoundedFollowup(ctx, activeQuestion, nextMealDraft, controllerResult, resultFields) {
  const fields = resultFields && typeof resultFields === 'object' ? resultFields : {};
  const questionText = fields.questionText
    || controllerResult && controllerResult.fallbackQuestionText
    || controllerResult && controllerResult.applyPlan && controllerResult.applyPlan.questionText
    || normalizeTextValue(activeQuestion && activeQuestion.questionText)
    || 'Şu an sadece bu öğünün miktarını netleştirelim. Örnek: "2 adet", "1 kase" veya "120 gram".';
  const followupQuestion = buildMealClarificationControllerV3FollowupQuestion(
    activeQuestion,
    nextMealDraft,
    questionText
  );
  if (!followupQuestion) return null;
  setMealClarificationQuestion(ctx, followupQuestion);
  if (controllerResult && typeof controllerResult === 'object') {
    controllerResult.outcome = fields.outcome || 'bounded_followup';
  }
  return {
    ok: true,
    userId: ctx.userId,
    intent: 'meal_log',
    responseText: responses.mealClarification(followupQuestion.questionText),
    result: {
      handled: fields.handled || 'meal_clarification_controller_v3_followup_open',
      pendingId: fields.pendingId === undefined ? null : fields.pendingId,
      controllerMode: resolveMealClarificationControllerV3Mode(fields.options),
      blockedLegacyLoop: true,
      outcome: fields.outcome || 'bounded_followup'
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

function applyMealClarificationControllerV3Result(ctx, state, controllerResult, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  if (!activeQuestion) return null;

  const applyPlan = controllerResult && controllerResult.applyPlan && typeof controllerResult.applyPlan === 'object'
    ? controllerResult.applyPlan
    : null;
  if (!applyPlan) return null;

  const activePendingMeal = getCompatibleMealClarificationControllerV3Pending(activeQuestion, state && state.activePending || null);
  if (applyPlan.kind === 'local_cancel') {
    let cancelledPending = null;
    if (activePendingMeal) {
      cancelledPending = pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
        pendingId: activePendingMeal.pendingId,
        cancelledAt: ctx.tsIso
      });
    }
    clearActiveQuestionIfPresent(ctx, 'cancelled');
    controllerResult.outcome = 'local_cancel';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'cancel_pending',
      responseText: responses.mealPendingCancelled(),
      result: {
        handled: 'meal_clarification_controller_v3_local_cancel',
        pendingId: cancelledPending && cancelledPending.pendingId || null,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'local_cancel'
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (applyPlan.kind === 'confirm_pending') {
    const pendingResponse = confirmLatestPendingActionForMeal(ctx);
    if (!pendingResponse || !pendingResponse.result || pendingResponse.result.handled === 'no_pending') {
      controllerResult.outcome = 'bounded_followup';
      return openMealClarificationControllerV3BoundedFollowup(
        ctx,
        activeQuestion,
        activeQuestion.mealDraft,
        controllerResult,
        {
          handled: 'meal_clarification_controller_v3_followup_open',
          pendingId: null,
          outcome: 'bounded_followup',
          options: o
        }
      );
    }
    clearActiveQuestionIfPresent(ctx, 'resolved');
    controllerResult.outcome = 'confirm_forwarded';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'confirm_pending',
      responseText: pendingResponse.responseText,
      result: Object.assign({}, pendingResponse.result, {
        handled: 'meal_clarification_controller_v3_confirm_forwarded',
        forwardedHandled: pendingResponse.result.handled,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'confirm_forwarded'
      }),
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (applyPlan.kind === 'bounded_followup') {
    controllerResult.outcome = 'bounded_followup';
    return openMealClarificationControllerV3BoundedFollowup(
      ctx,
      activeQuestion,
      activeQuestion.mealDraft,
      controllerResult,
      {
        handled: 'meal_clarification_controller_v3_followup_open',
        pendingId: activePendingMeal && activePendingMeal.pendingId || null,
        outcome: 'bounded_followup',
        options: o
      }
    );
  }

  if (applyPlan.kind !== 'merge_slots') {
    return null;
  }

  const recoveredQuestionDraft = !activePendingMeal
    ? recoverMealClarificationDraftFromEvents(ctx, activeQuestion, state.resolvedMealSemanticMode)
    : null;
  const nextMealDraft = buildPendingMealDraftFromTakeover(
    ctx.rootDir,
    activePendingMeal && activePendingMeal.mealDraft
      ? activePendingMeal.mealDraft
      : recoveredQuestionDraft || activeQuestion.mealDraft,
    applyPlan.draft
  );
  const nextDraftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(
    nextMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft || {}
  );

  if (activePendingMeal && nextMealDraft) {
    const repairQuantityText = buildTakeoverDisplayQuantity(
      mealClarificationControllerV3.summarizeQuantityFromDraft(nextMealDraft || {})
    ) || normalizeTextValue(ctx.inputText || ctx.rawMessage);
    const repairAttempted = nextDraftState.readyForConfirmation && !hasReliablePositiveMealEstimate(nextMealDraft);
    const repairedEstimate = repairAttempted
      ? tryRepairQuantityCompletionMealEstimate(ctx, state, o, nextMealDraft, repairQuantityText)
      : null;
    return finalizeMealClarificationControllerV3MergeSlotsResult(
      ctx,
      state,
      controllerResult,
      o,
      activeQuestion,
      activePendingMeal,
      recoveredQuestionDraft,
      nextMealDraft,
      nextDraftState,
      repairedEstimate,
      repairAttempted
    );
  }

  if (!activePendingMeal && nextMealDraft && nextDraftState.readyForConfirmation && !hasReliablePositiveMealEstimate(nextMealDraft)) {
    clearActiveQuestionIfPresent(ctx, 'resolved');
    controllerResult.outcome = 'invalid_estimate_blocked';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealEstimateClarification(),
      result: {
        handled: 'meal_clarification_controller_v3_invalid_estimate_blocked',
        pendingId: null,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'invalid_estimate_blocked',
        invalidEstimateGuard: true
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (!activePendingMeal && nextMealDraft && canCreatePendingMealDraftFromLifecycle(nextMealDraft)) {
    const createdPending = pendingActions.createPendingAction(ctx.rootDir, ctx.userId, {
      type: 'meal_log_confirmation',
      provider: ctx.provider,
      providerUserId: ctx.providerUserId,
      idempotencyKey: ctx.providerDeliveryKeyHash || null,
      source: ctx.source,
      sourceMessageId: ctx.sourceMessageId || null,
      mediaId: ctx.mediaId || null,
      mediaItemId: ctx.mediaItemId || null,
      mealDraft: nextMealDraft,
      raw: {
        text: ctx.inputText || ctx.rawMessage || '',
        sourceMetadata: buildMessageSourceMetadata(ctx),
        semantic: buildTakeoverPendingSemantic(null, nextMealDraft),
        controller: {
          name: 'meal_clarification_controller_v3',
          mode: resolveMealClarificationControllerV3Mode(o),
          updatedAt: ctx.tsIso
        }
      }
    });
    clearActiveQuestionIfPresent(ctx, 'resolved');
    controllerResult.outcome = 'confirmation_created';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealPendingConfirmation(nextMealDraft),
      result: {
        handled: 'meal_clarification_controller_v3_pending_confirmation_created',
        pendingId: createdPending.pendingId,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'confirmation_created'
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  controllerResult.outcome = 'bounded_followup';
  return openMealClarificationControllerV3BoundedFollowup(
    ctx,
    activeQuestion,
    nextMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft,
    controllerResult,
    {
      handled: 'meal_clarification_controller_v3_followup_open',
      pendingId: activePendingMeal && activePendingMeal.pendingId || null,
      outcome: 'bounded_followup',
      questionText: applyPlan.questionText
        || controllerResult.fallbackQuestionText
        || buildMealClarificationRecoveryQuestionText(
          activeQuestion,
          nextMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft
        ),
      options: o
    }
  );
}

function finalizeMealClarificationControllerV3MergeSlotsResult(
  ctx,
  state,
  controllerResult,
  opts,
  activeQuestion,
  activePendingMeal,
  recoveredQuestionDraft,
  nextMealDraft,
  nextDraftState,
  repairedEstimate,
  repairAttempted
) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const finalMealDraft = repairedEstimate && repairedEstimate.mealDraft
    ? repairedEstimate.mealDraft
    : nextMealDraft;
  const repairRouteIntent = repairedEstimate ? 'meal_log' : null;

  if (activePendingMeal && nextMealDraft) {
    const updatedPending = pendingActions.updatePendingAction(
      ctx.rootDir,
      ctx.userId,
      activePendingMeal.pendingId,
      currentPending => {
        const nextRaw = currentPending && currentPending.raw && typeof currentPending.raw === 'object'
          ? cloneJson(currentPending.raw)
          : {};
        nextRaw.text = ctx.inputText || ctx.rawMessage || '';
        nextRaw.sourceMetadata = buildMessageSourceMetadata(ctx);
        nextRaw.semantic = buildTakeoverPendingSemantic(
          repairedEstimate && repairedEstimate.mealSemanticResult || nextRaw.semantic,
          finalMealDraft
        );
        nextRaw.controller = {
          name: 'meal_clarification_controller_v3',
          mode: resolveMealClarificationControllerV3Mode(o),
          updatedAt: ctx.tsIso
        };
        return {
          mealDraft: finalMealDraft,
          raw: nextRaw
        };
      }
    );
    if (updatedPending && nextDraftState.readyForConfirmation) {
      if (!hasReliablePositiveMealEstimate(finalMealDraft)) {
        clearActiveQuestionIfPresent(ctx, 'resolved');
        controllerResult.outcome = 'invalid_estimate_blocked';
        return {
          ok: true,
          userId: ctx.userId,
          intent: 'meal_log',
          responseText: responses.mealEstimateClarification(),
          result: {
            handled: 'meal_clarification_controller_v3_invalid_estimate_blocked',
            pendingId: updatedPending.pendingId,
            controllerMode: resolveMealClarificationControllerV3Mode(o),
            blockedLegacyLoop: true,
            outcome: 'invalid_estimate_blocked',
            invalidEstimateGuard: true,
            repairAttempted: repairAttempted === true,
            repairRouteIntent
          },
          sourceMetadata: buildMessageSourceMetadata(ctx)
        };
      }
      clearActiveQuestionIfPresent(ctx, 'resolved');
      controllerResult.outcome = 'confirmation_created';
      return {
        ok: true,
        userId: ctx.userId,
        intent: 'meal_log',
        responseText: responses.mealPendingConfirmation(finalMealDraft),
        result: {
          handled: 'meal_clarification_controller_v3_pending_confirmation',
          pendingId: updatedPending.pendingId,
          controllerMode: resolveMealClarificationControllerV3Mode(o),
          blockedLegacyLoop: true,
          outcome: 'confirmation_created',
          repairAttempted: repairAttempted === true,
          repairRouteIntent
        },
        sourceMetadata: buildMessageSourceMetadata(ctx)
      };
    }
  }

  if (!activePendingMeal && nextMealDraft && nextDraftState.readyForConfirmation && !hasReliablePositiveMealEstimate(nextMealDraft)) {
    clearActiveQuestionIfPresent(ctx, 'resolved');
    controllerResult.outcome = 'invalid_estimate_blocked';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealEstimateClarification(),
      result: {
        handled: 'meal_clarification_controller_v3_invalid_estimate_blocked',
        pendingId: null,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'invalid_estimate_blocked',
        invalidEstimateGuard: true
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (!activePendingMeal && nextMealDraft && canCreatePendingMealDraftFromLifecycle(nextMealDraft)) {
    const createdPending = pendingActions.createPendingAction(ctx.rootDir, ctx.userId, {
      type: 'meal_log_confirmation',
      provider: ctx.provider,
      providerUserId: ctx.providerUserId,
      idempotencyKey: ctx.providerDeliveryKeyHash || null,
      source: ctx.source,
      sourceMessageId: ctx.sourceMessageId || null,
      mediaId: ctx.mediaId || null,
      mediaItemId: ctx.mediaItemId || null,
      mealDraft: nextMealDraft,
      raw: {
        text: ctx.inputText || ctx.rawMessage || '',
        sourceMetadata: buildMessageSourceMetadata(ctx),
        semantic: buildTakeoverPendingSemantic(null, nextMealDraft),
        controller: {
          name: 'meal_clarification_controller_v3',
          mode: resolveMealClarificationControllerV3Mode(o),
          updatedAt: ctx.tsIso
        }
      }
    });
    clearActiveQuestionIfPresent(ctx, 'resolved');
    controllerResult.outcome = 'confirmation_created';
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealPendingConfirmation(nextMealDraft),
      result: {
        handled: 'meal_clarification_controller_v3_pending_confirmation_created',
        pendingId: createdPending.pendingId,
        controllerMode: resolveMealClarificationControllerV3Mode(o),
        blockedLegacyLoop: true,
        outcome: 'confirmation_created'
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  controllerResult.outcome = 'bounded_followup';
  return openMealClarificationControllerV3BoundedFollowup(
    ctx,
    activeQuestion,
    finalMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft,
    controllerResult,
    {
      handled: 'meal_clarification_controller_v3_followup_open',
      pendingId: activePendingMeal && activePendingMeal.pendingId || null,
      outcome: 'bounded_followup',
      repairAttempted: repairAttempted === true,
      repairRouteIntent,
      questionText: controllerResult.applyPlan && controllerResult.applyPlan.questionText
        || controllerResult.fallbackQuestionText
        || buildMealClarificationRecoveryQuestionText(
          activeQuestion,
          finalMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft
        ),
      options: o
    }
  );
}

async function applyMealClarificationControllerV3ResultAsync(ctx, state, controllerResult, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  if (!activeQuestion) return null;

  const applyPlan = controllerResult && controllerResult.applyPlan && typeof controllerResult.applyPlan === 'object'
    ? controllerResult.applyPlan
    : null;
  if (!applyPlan || applyPlan.kind === 'local_cancel' || applyPlan.kind === 'confirm_pending' || applyPlan.kind === 'bounded_followup') {
    return applyMealClarificationControllerV3Result(ctx, state, controllerResult, o);
  }
  if (applyPlan.kind !== 'merge_slots') {
    return null;
  }

  const activePendingMeal = getCompatibleMealClarificationControllerV3Pending(activeQuestion, state && state.activePending || null);
  const recoveredQuestionDraft = !activePendingMeal
    ? recoverMealClarificationDraftFromEvents(ctx, activeQuestion, state.resolvedMealSemanticMode)
    : null;
  const nextMealDraft = buildPendingMealDraftFromTakeover(
    ctx.rootDir,
    activePendingMeal && activePendingMeal.mealDraft
      ? activePendingMeal.mealDraft
      : recoveredQuestionDraft || activeQuestion.mealDraft,
    applyPlan.draft
  );
  const nextDraftState = mealClarificationControllerV3.summarizeMealClarificationDraftState(
    nextMealDraft || recoveredQuestionDraft || activeQuestion.mealDraft || {}
  );

  const repairQuantityText = activePendingMeal && nextMealDraft
    ? buildTakeoverDisplayQuantity(
      mealClarificationControllerV3.summarizeQuantityFromDraft(nextMealDraft || {})
    ) || normalizeTextValue(ctx.inputText || ctx.rawMessage)
    : null;
  const repairAttempted = !!(activePendingMeal
      && nextMealDraft
      && nextDraftState.readyForConfirmation
      && !hasReliablePositiveMealEstimate(nextMealDraft));
  const repairedEstimate = repairAttempted
    ? await tryRepairQuantityCompletionMealEstimateAsync(ctx, state, o, nextMealDraft, repairQuantityText)
    : null;

  return finalizeMealClarificationControllerV3MergeSlotsResult(
    ctx,
    state,
    controllerResult,
    o,
    activeQuestion,
    activePendingMeal,
    recoveredQuestionDraft,
    nextMealDraft,
    nextDraftState,
    repairedEstimate,
    repairAttempted
  );
}

function shouldBlockMealClarificationControllerV3LegacyMealRoute(route) {
  return !!(route && route.intent === 'meal_log');
}

function maybeApplyMealClarificationControllerV3(ctx, state, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const controllerMode = resolveMealClarificationControllerV3Mode(o);
  if (controllerMode !== mealClarificationControllerV3.CONTROLLER_MODES.TAKEOVER) {
    return null;
  }

  const controllerContext = buildMealClarificationControllerV3Context(ctx, state);
  if (!mealClarificationControllerV3.hasActiveMealQuantityLifecycle(controllerContext)) {
    return null;
  }

  try {
    const controllerResult = mealClarificationControllerV3.handleMealClarificationControllerV3(
      controllerContext,
      { mealClarificationControllerV3Mode: controllerMode }
    );
    if (controllerResult && controllerResult.handled) {
      const response = applyMealClarificationControllerV3Result(ctx, state, controllerResult, o);
      if (response) {
        return {
          response,
          skipLegacyReplay: true,
          controllerResult
        };
      }
    }
    if (controllerResult && controllerResult.forceBoundedFallback) {
      const response = openMealClarificationControllerV3BoundedFollowup(
        ctx,
        controllerContext.activeQuestion,
        controllerContext.activeQuestion && controllerContext.activeQuestion.mealDraft,
        controllerResult,
        {
          handled: 'meal_clarification_controller_v3_followup_open',
          pendingId: null,
          outcome: 'bounded_followup',
          options: o
        }
      );
      return {
        response,
        skipLegacyReplay: true,
        controllerResult
      };
    }
    return {
      response: null,
      skipLegacyReplay: controllerResult && controllerResult.blockedLegacyLoop === true,
      controllerResult
    };
  } catch (_err) {
    const failSafeResult = {
      controllerMode,
      activeLifecycle: true,
      semanticClass: null,
      handled: true,
      outcome: 'fail_safe',
      blockedLegacyLoop: true,
      warnings: ['controller_error']
    };
    const response = openMealClarificationControllerV3BoundedFollowup(
      ctx,
      controllerContext.activeQuestion,
      controllerContext.activeQuestion && controllerContext.activeQuestion.mealDraft,
      failSafeResult,
      {
        handled: 'meal_clarification_controller_v3_fail_safe',
        pendingId: null,
        outcome: 'fail_safe',
        questionText: 'Miktarı burada güvenli şekilde netleştiremedim. Lütfen sadece miktarı kısa yaz: "2 adet", "1 kase" veya "120 gram".',
        options: o
      }
    );
    return {
      response,
      skipLegacyReplay: true,
      controllerResult: failSafeResult
    };
  }
}

async function maybeApplyMealClarificationControllerV3Async(ctx, state, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const controllerMode = resolveMealClarificationControllerV3Mode(o);
  if (controllerMode !== mealClarificationControllerV3.CONTROLLER_MODES.TAKEOVER) {
    return null;
  }

  const controllerContext = buildMealClarificationControllerV3Context(ctx, state);
  if (!mealClarificationControllerV3.hasActiveMealQuantityLifecycle(controllerContext)) {
    return null;
  }

  try {
    const controllerResult = mealClarificationControllerV3.handleMealClarificationControllerV3(
      controllerContext,
      { mealClarificationControllerV3Mode: controllerMode }
    );
    if (controllerResult && controllerResult.handled) {
      const response = await applyMealClarificationControllerV3ResultAsync(ctx, state, controllerResult, o);
      if (response) {
        return {
          response,
          skipLegacyReplay: true,
          controllerResult
        };
      }
    }
    if (controllerResult && controllerResult.forceBoundedFallback) {
      const response = openMealClarificationControllerV3BoundedFollowup(
        ctx,
        controllerContext.activeQuestion,
        controllerContext.activeQuestion && controllerContext.activeQuestion.mealDraft,
        controllerResult,
        {
          handled: 'meal_clarification_controller_v3_followup_open',
          pendingId: null,
          outcome: 'bounded_followup',
          options: o
        }
      );
      return {
        response,
        skipLegacyReplay: true,
        controllerResult
      };
    }
    return {
      response: null,
      skipLegacyReplay: controllerResult && controllerResult.blockedLegacyLoop === true,
      controllerResult
    };
  } catch (_err) {
    const failSafeResult = {
      controllerMode,
      activeLifecycle: true,
      semanticClass: null,
      handled: true,
      outcome: 'fail_safe',
      blockedLegacyLoop: true,
      warnings: ['controller_error']
    };
    const response = openMealClarificationControllerV3BoundedFollowup(
      ctx,
      controllerContext.activeQuestion,
      controllerContext.activeQuestion && controllerContext.activeQuestion.mealDraft,
      failSafeResult,
      {
        handled: 'meal_clarification_controller_v3_fail_safe',
        pendingId: null,
        outcome: 'fail_safe',
        questionText: 'Miktarı burada güvenli şekilde netleştiremedim. Lütfen sadece miktarı kısa yaz: "2 adet", "1 kase" veya "120 gram".',
        options: o
      }
    );
    return {
      response,
      skipLegacyReplay: true,
      controllerResult: failSafeResult
    };
  }
}

function maybeRunMealClarificationV2ShadowBridge(ctx, state, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const bridgeMode = resolveMealClarificationV2BridgeMode(o);
  if (bridgeMode !== mealClarificationBridgeV2.BRIDGE_MODES.SHADOW) {
    return null;
  }

  try {
    const bridgeResult = mealClarificationBridgeV2.runMealClarificationV2ShadowBridge(
      buildMealClarificationV2ShadowContext(ctx, state),
      {
        mealClarificationV2BridgeMode: bridgeMode,
        now: ctx.tsIso
      }
    );
    const summary = mealClarificationBridgeV2.summarizeBridgeTrace(bridgeResult);
    if (typeof o.shadowBridgeTraceSink === 'function') {
      o.shadowBridgeTraceSink(summary);
    }
    return summary;
  } catch (err) {
    if (typeof o.shadowBridgeTraceSink === 'function') {
      o.shadowBridgeTraceSink({
        mode: bridgeMode,
        eligible: false,
        reason: 'shadow_bridge_callsite_error',
        lifecycle: {
          family: null,
          state: null
        },
        contextRelation: null,
        expectedExecutor: null,
        responsePlan: {
          family: null
        },
        writeIntent: {
          kind: null
        },
        wouldBypassLegacyReplay: false,
        warnings: [],
        questionRef: null,
        pendingRef: null
      });
    }
    return null;
  }
}

function getMealClarificationV2TakeoverActiveQuestion(state) {
  return state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion
    ? state.sessionStateSummary.activeQuestion
    : null;
}

function hasMealClarificationV2TakeoverContext(state) {
  const activeQuestion = getMealClarificationV2TakeoverActiveQuestion(state);
  if (activeQuestion
      && (activeQuestion.type === 'meal_quantity_clarification'
        || activeQuestion.expectedAnswerType === 'quantity')) {
    return true;
  }

  const activeLifecycle = state && state.sessionStateSummary && state.sessionStateSummary.activeLifecycle;
  return !!(
    activeQuestion
    && activeLifecycle
    && activeLifecycle.family === 'meal_clarification_v2'
    && (activeLifecycle.state === 'awaiting_quantity'
      || activeLifecycle.state === 'awaiting_portion_detail')
  );
}

function classifyMealClarificationV2TakeoverFollowup(ctx) {
  if (!canUseTextSemanticRouting(ctx)) return null;
  return classifyQuantityPortion(ctx && ctx.inputText || '');
}

function isExplicitMealClarificationV2TakeoverFollowup(classification) {
  return !!(
    classification
    && classification.semanticClass
    && classification.semanticClass !== 'non_answer'
  );
}

function buildMealClarificationV2BoundedQuestionText(activeQuestion, followupClassification, nextMealDraft) {
  const semanticClass = normalizeTextValue(followupClassification && followupClassification.semanticClass);
  if (semanticClass === 'ambiguous_quantity') {
    return 'Miktarı aldım. Birimi de yazar mısın? Örnek: "2 adet", "2 kase" veya "120 gram".';
  }
  if (semanticClass === 'confirm') {
    return normalizeTextValue(activeQuestion && activeQuestion.questionText)
      || 'Önce miktarı netleştirelim. Örnek: "2 adet", "120 gram" veya "1 kase".';
  }
  if (semanticClass === 'correction') {
    return 'Düzeltmeyi miktarla birlikte net yazar mısın? Örnek: "2 adet değil 1 adet".';
  }
  return buildMealClarificationRecoveryQuestionText(activeQuestion, nextMealDraft);
}

function buildMealClarificationV2BoundedRecoveryReason(followupClassification) {
  const semanticClass = normalizeTextValue(followupClassification && followupClassification.semanticClass);
  if (semanticClass === 'ambiguous_quantity') return 'quantity_unit_required';
  if (semanticClass === 'confirm') return 'quantity_answer_required_before_confirm';
  if (semanticClass === 'correction') return 'quantity_correction_detail_required';
  return 'meal_detail_restatement_required';
}

function buildMealClarificationV2BoundedFollowupQuestion(activeQuestion, nextMealDraft, questionText) {
  if (!questionText) return null;
  const base = activeQuestion && typeof activeQuestion === 'object' ? activeQuestion : {};
  return buildV2CompatibleMealClarificationQuestion(
    mealClarificationBridge.buildFollowupActiveQuestion(activeQuestion, questionText)
      || Object.assign({}, activeQuestion, {
        type: 'meal_clarification',
        expectedAnswerType: 'meal_detail',
        questionText
      }),
    nextMealDraft || activeQuestion.mealDraft,
    {
      pendingId: normalizeTextValue(activeQuestion && activeQuestion.correlation && activeQuestion.correlation.pendingId),
      draftRef: normalizeTextValue(activeQuestion && activeQuestion.draftRef)
        || normalizeTextValue(activeQuestion && activeQuestion.mealDraft && activeQuestion.mealDraft.draftRef)
        || normalizeTextValue(activeQuestion && activeQuestion.mealDraft && activeQuestion.mealDraft.draftId)
        || null,
      lifecycleId: normalizeTextValue(activeQuestion && activeQuestion.lifecycleId)
        || normalizeTextValue(activeQuestion && activeQuestion.mealDraft && activeQuestion.mealDraft.lifecycleId)
        || null
    }
  );
}

function openMealClarificationV2BoundedFollowup(ctx, activeQuestion, nextMealDraft, followupClassification, resultFields) {
  const fields = resultFields && typeof resultFields === 'object' ? resultFields : {};
  const questionText = fields.questionText || buildMealClarificationV2BoundedQuestionText(
    activeQuestion,
    followupClassification,
    nextMealDraft
  );
  const followupQuestion = buildMealClarificationV2BoundedFollowupQuestion(
    activeQuestion,
    nextMealDraft,
    questionText
  );
  if (!followupQuestion) return null;
  setMealClarificationQuestion(ctx, followupQuestion);
  return {
    ok: true,
    userId: ctx.userId,
    intent: 'meal_log',
    responseText: responses.mealClarification(followupQuestion.questionText),
    result: {
      handled: fields.handled || 'meal_clarification_v2_quantity_takeover_followup_open',
      pendingId: fields.pendingId === undefined ? null : fields.pendingId,
      bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER,
      recoveryNeeded: fields.recoveryNeeded || buildMealClarificationV2BoundedRecoveryReason(followupClassification)
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

function applyMealClarificationV2BoundedLocalCancel(ctx, state) {
  const activeQuestion = getMealClarificationV2TakeoverActiveQuestion(state);
  if (!activeQuestion) return null;

  const activePendingMeal = state && state.activePending && state.activePending.type === 'meal_log_confirmation'
    ? state.activePending
    : null;
  const correlatedPendingId = normalizeTextValue(
    activeQuestion.correlation && activeQuestion.correlation.pendingId
  );
  let cancelledPending = null;

  if (activePendingMeal && (!correlatedPendingId || correlatedPendingId === activePendingMeal.pendingId)) {
    cancelledPending = pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
      pendingId: activePendingMeal.pendingId,
      cancelledAt: ctx.tsIso
    });
  }

  clearActiveQuestionIfPresent(ctx, 'cancelled');
  return {
    ok: true,
    userId: ctx.userId,
    intent: 'cancel_pending',
    responseText: responses.mealPendingCancelled(),
    result: {
      handled: 'meal_clarification_v2_local_cancel',
      pendingId: cancelledPending && cancelledPending.pendingId || null,
      bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER
    },
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

function applyMealClarificationV2TakeoverPlan(ctx, state, bridgeResult) {
  const applyPlan = bridgeResult && bridgeResult.applyPlan && typeof bridgeResult.applyPlan === 'object'
    ? bridgeResult.applyPlan
    : null;
  if (!applyPlan || applyPlan.applied !== true) return null;
  const activeQuestion = state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  const activePendingMeal = state.activePending && state.activePending.type === 'meal_log_confirmation'
    ? state.activePending
    : null;

  if (applyPlan.kind === 'local_cancel') {
    let cancelled = null;
    if (activePendingMeal) {
      if (applyPlan.pendingId && activePendingMeal.pendingId !== applyPlan.pendingId) return null;
      cancelled = pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
        pendingId: activePendingMeal.pendingId,
        cancelledAt: ctx.tsIso
      });
      if (!cancelled) return null;
    } else if (!activeQuestion) {
      return null;
    }
    clearActiveQuestionIfPresent(ctx, 'cancelled');
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'cancel_pending',
      responseText: responses.mealPendingCancelled(),
      result: {
        handled: 'meal_clarification_v2_local_cancel',
        pendingId: cancelled && cancelled.pendingId || null,
        bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (applyPlan.kind !== 'pending_confirmation_takeover'
      && applyPlan.kind !== 'active_question_pending_creation') {
    return null;
  }
  if (applyPlan.kind === 'pending_confirmation_takeover'
      && (!activePendingMeal || activePendingMeal.pendingId !== applyPlan.pendingId)) {
    return null;
  }
  if (applyPlan.kind === 'active_question_pending_creation' && !activeQuestion) {
    return null;
  }
  const recoveredQuestionDraft = !activePendingMeal && activeQuestion
    ? recoverMealClarificationDraftFromEvents(ctx, activeQuestion, state.resolvedMealSemanticMode)
    : null;

  const nextMealDraft = buildPendingMealDraftFromTakeover(
    ctx.rootDir,
    activePendingMeal && activePendingMeal.mealDraft
      ? activePendingMeal.mealDraft
      : recoveredQuestionDraft || activeQuestion && activeQuestion.mealDraft,
    applyPlan.draft
  );
  if (activePendingMeal) {
    if (!nextMealDraft) {
      return openMealClarificationV2BoundedFollowup(
        ctx,
        activeQuestion,
        recoveredQuestionDraft || activePendingMeal.mealDraft || activeQuestion && activeQuestion.mealDraft,
        applyPlan,
        {
          handled: 'meal_clarification_v2_quantity_takeover_followup_open',
          pendingId: activePendingMeal.pendingId,
          recoveryNeeded: 'meal_detail_restatement_required'
        }
      );
    }

    const updatedPending = pendingActions.updatePendingAction(
      ctx.rootDir,
      ctx.userId,
      activePendingMeal.pendingId,
      currentPending => {
        const nextRaw = currentPending && currentPending.raw && typeof currentPending.raw === 'object'
          ? cloneJson(currentPending.raw)
          : {};
        nextRaw.semantic = buildTakeoverPendingSemantic(nextRaw.semantic, nextMealDraft);
        nextRaw.sourceMetadata = buildMessageSourceMetadata(ctx);
        nextRaw.bridge = {
          mode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER,
          lifecycle: 'meal_clarification_v2',
          responseFamily: applyPlan.plannedResponseFamily || null,
          updatedAt: ctx.tsIso
        };
        return {
          mealDraft: nextMealDraft,
          raw: nextRaw
        };
      }
    );
    if (!updatedPending) return null;

    if (!hasReliablePositiveMealEstimate(nextMealDraft)) {
      clearActiveQuestionIfPresent(ctx, 'resolved');
      return {
        ok: true,
        userId: ctx.userId,
        intent: 'meal_log',
        responseText: responses.mealEstimateClarification(),
        result: {
          handled: 'meal_clarification_v2_quantity_takeover_invalid_estimate_blocked',
          pendingId: updatedPending.pendingId,
          bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER,
          invalidEstimateGuard: true
        },
        sourceMetadata: buildMessageSourceMetadata(ctx)
      };
    }

    clearActiveQuestionIfPresent(ctx, 'resolved');
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealPendingConfirmation(nextMealDraft),
      result: {
        handled: 'meal_clarification_v2_quantity_takeover_pending_confirmation',
        pendingId: updatedPending.pendingId,
        bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (nextMealDraft
      && isTakeoverDraftReadyForConfirmation(nextMealDraft)
      && !hasReliablePositiveMealEstimate(nextMealDraft)) {
    clearActiveQuestionIfPresent(ctx, 'resolved');
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealEstimateClarification(),
      result: {
        handled: 'meal_clarification_v2_quantity_takeover_invalid_estimate_blocked',
        pendingId: null,
        bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER,
        invalidEstimateGuard: true
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  if (nextMealDraft && canCreatePendingMealDraftFromLifecycle(nextMealDraft)) {
    const createdPending = pendingActions.createPendingAction(
      ctx.rootDir,
      ctx.userId,
      {
        type: 'meal_log_confirmation',
        provider: ctx.provider,
        providerUserId: ctx.providerUserId,
        idempotencyKey: ctx.providerDeliveryKeyHash || null,
        source: ctx.source,
        sourceMessageId: ctx.sourceMessageId || null,
        mediaId: ctx.mediaId || null,
        mediaItemId: ctx.mediaItemId || null,
        mealDraft: nextMealDraft,
        raw: {
          text: ctx.inputText || ctx.rawMessage,
          sourceMetadata: buildMessageSourceMetadata(ctx),
          semantic: buildTakeoverPendingSemantic(null, nextMealDraft),
          bridge: {
            mode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER,
            lifecycle: 'meal_clarification_v2',
            responseFamily: applyPlan.plannedResponseFamily || null,
            updatedAt: ctx.tsIso
          }
        }
      }
    );
    clearActiveQuestionIfPresent(ctx, 'resolved');
    return {
      ok: true,
      userId: ctx.userId,
      intent: 'meal_log',
      responseText: responses.mealPendingConfirmation(nextMealDraft),
      result: {
        handled: 'meal_clarification_v2_quantity_takeover_pending_confirmation_created',
        pendingId: createdPending.pendingId,
        bridgeMode: mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    };
  }

  return openMealClarificationV2BoundedFollowup(
    ctx,
    activeQuestion,
    nextMealDraft,
    applyPlan,
    {
      handled: 'meal_clarification_v2_quantity_takeover_followup_open',
      pendingId: null,
      recoveryNeeded: 'meal_detail_restatement_required'
    }
  );
}

function maybeApplyMealClarificationV2QuantityTakeover(ctx, state, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const bridgeMode = resolveMealClarificationV2BridgeMode(o);
  if (bridgeMode !== mealClarificationBridgeV2.BRIDGE_MODES.QUANTITY_TAKEOVER) {
    return null;
  }

  let bridgeResult = null;
  try {
    bridgeResult = mealClarificationBridgeV2.runMealClarificationV2ShadowBridge(
      buildMealClarificationV2ShadowContext(ctx, state),
      {
        mealClarificationV2BridgeMode: bridgeMode,
        now: ctx.tsIso
      }
    );
    const appliedResult = applyMealClarificationV2TakeoverPlan(ctx, state, bridgeResult);
    if (appliedResult) return appliedResult;
  } catch (_err) {
    bridgeResult = null;
  }

  const followupClassification = classifyMealClarificationV2TakeoverFollowup(ctx);
  if (!hasMealClarificationV2TakeoverContext(state)
      || !isExplicitMealClarificationV2TakeoverFollowup(followupClassification)) {
    return null;
  }

  if (normalizeTextValue(followupClassification && followupClassification.semanticClass) === 'cancel') {
    return applyMealClarificationV2BoundedLocalCancel(ctx, state);
  }

  const activeQuestion = getMealClarificationV2TakeoverActiveQuestion(state);
  if (!activeQuestion) return null;
  const activePendingMeal = state.activePending && state.activePending.type === 'meal_log_confirmation'
    ? state.activePending
    : null;
  return openMealClarificationV2BoundedFollowup(
    ctx,
    activeQuestion,
    activePendingMeal && activePendingMeal.mealDraft || activeQuestion.mealDraft,
    followupClassification,
    {
      handled: 'meal_clarification_v2_quantity_takeover_followup_open',
      pendingId: activePendingMeal && activePendingMeal.pendingId || null,
      recoveryNeeded: buildMealClarificationV2BoundedRecoveryReason(followupClassification),
      bridgeReason: bridgeResult && bridgeResult.reason || null
    }
  );
}

function clearActiveQuestionIfPresent(ctx, reason) {
  const activeQuestion = sessionState.getActiveQuestion(ctx.rootDir, ctx.userId, ctx.tsIso);
  if (!activeQuestion) return false;
  sessionState.clearActiveQuestion(ctx.rootDir, ctx.userId, reason, { now: ctx.tsIso });
  return true;
}

function isLocalMealCorrectionClarificationActiveQuestion(activeQuestion) {
  if (!activeQuestion || typeof activeQuestion !== 'object') return false;
  const normalizedType = normalizeTextValue(activeQuestion.type);
  return (normalizedType === LOCAL_MEAL_CORRECTION_CLARIFICATION_TYPE
      || normalizedType === LOCAL_MEAL_CORRECTION_TAKEOVER_CLARIFICATION_TYPE)
    && normalizeTextValue(activeQuestion.expectedAnswerType) === LOCAL_MEAL_CORRECTION_EXPECTED_ANSWER_TYPE;
}

function clearLocalMealCorrectionClarificationIfPresent(ctx, reason) {
  const activeQuestion = sessionState.getActiveQuestion(ctx.rootDir, ctx.userId, ctx.tsIso);
  if (!isLocalMealCorrectionClarificationActiveQuestion(activeQuestion)) return false;
  sessionState.clearActiveQuestion(ctx.rootDir, ctx.userId, reason || 'resolved', { now: ctx.tsIso });
  return true;
}

function setMealClarificationQuestion(ctx, question) {
  if (!question) return null;
  return sessionState.setActiveQuestion(ctx.rootDir, ctx.userId, Object.assign({}, question, {
    now: ctx.tsIso,
    createdAt: question.createdAt || ctx.tsIso
  }));
}

function buildBoundMealClarificationRoute(route, resolvedMealSemanticMode, bindingContext) {
  if (route && route.intent !== 'fallback') {
    return Object.assign({}, route, { bindingContext });
  }
  const mealSemanticResult = route && route.semanticResult;
  if (!mealSemanticResult || mealSemanticResult.intent !== 'meal_log') {
    return route;
  }
  return {
    intent: 'meal_log',
    confidence: route.confidence,
    entities: {
      parsed: mealSemantic.mealResultToRecord(mealSemanticResult, resolvedMealSemanticMode),
      mealSemantic: mealSemanticResult
    },
    needsClarification: !!route.needsClarification,
    clarificationQuestion: route.clarificationQuestion || null,
    backend: route.backend,
    semanticResult: mealSemanticResult,
    bindingContext
  };
}

function correctionClarificationForCode(code) {
  const map = {
    rename_item_not_found: 'Son öğünde bu isimde bir öğe bulamadım. Örnek: "tavuk değil hindi yaz".',
    rename_item_ambiguous: 'Son öğünde birden fazla eşleşme gördüm. Hangi öğeyi değiştirmemi istediğini daha net yazar mısın?',
    invalid_total_kcal: 'Kalori düzeltmesini güvenli şekilde uygulayamadım. Örnek: "300 değil 450 kalori olsun".'
  };
  return map[code] || 'Hangi öğünü nasıl düzeltmemi istediğini biraz daha net yazar mısın?';
}

function openLocalMealCorrectionClarification(ctx, questionText, options) {
  const o = options && typeof options === 'object' ? options : {};
  const normalizedQuestionText = normalizeTextValue(questionText)
    || 'Hangi öğünü nasıl düzeltmemi istediğini biraz daha net yazar mısın?';
  setMealClarificationQuestion(ctx, {
    type: o.takeover === true
      ? LOCAL_MEAL_CORRECTION_TAKEOVER_CLARIFICATION_TYPE
      : LOCAL_MEAL_CORRECTION_CLARIFICATION_TYPE,
    expectedAnswerType: LOCAL_MEAL_CORRECTION_EXPECTED_ANSWER_TYPE,
    questionText: normalizedQuestionText,
    correlation: {
      sourceMessageId: ctx.sourceMessageId || null,
      pendingId: null,
      photoAttemptId: null,
      mediaItemId: null
    }
  });
  return responses.mealCorrectionNeedsClarification(normalizedQuestionText);
}

function appendMealLifecycleAudit(ctx, type, details) {
  appendEvent(ctx.rootDir, ctx.userId, ctx.dateStr, {
    eventId: newEventId(),
    timestamp: ctx.tsIso,
    type,
    source: ctx.source,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    messageType: ctx.messageType,
    rawMessage: ctx.rawMessage,
    transcribedText: ctx.messageType === 'audio' ? ctx.inputText : null,
    transcriptionConfidence: ctx.transcriptionConfidence || null,
    parsed: details && details.parsed ? details.parsed : null,
    semantic: details && details.semantic ? details.semantic : null,
    result: details && details.result ? details.result : null
  });
}

function confirmLatestPendingActionForMeal(ctx) {
  const pending = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId);
  if (!pending) {
    return {
      responseText: responses.noActivePendingAction(),
      result: { handled: 'no_pending' }
    };
  }

  if (pending.type === 'meal_log_confirmation' && pending.mealDraft) {
    if (!isTakeoverDraftReadyForConfirmation(pending.mealDraft)) {
      const repairQuestion = openPendingMealRepairQuestion(
        ctx,
        pending,
        pending.mealDraft,
        sessionState.getActiveQuestion(ctx.rootDir, ctx.userId, ctx.tsIso),
        {
          handled: 'meal_pending_confirmation_requires_clarification'
        }
      );
      if (repairQuestion) {
        return {
          responseText: repairQuestion.responseText,
          result: repairQuestion.result
        };
      }
      return {
        responseText: responses.mealClarification(buildPendingMealRepairQuestionText(pending.mealDraft)),
        result: {
          handled: 'meal_pending_confirmation_requires_clarification',
          pendingId: pending.pendingId
        }
      };
    }
    if (!hasReliablePositiveMealEstimate(pending.mealDraft)) {
      return mealEstimateBlockedResponse({
        handled: 'meal_pending_invalid_estimate_blocked',
        pendingId: pending.pendingId
      });
    }
    const mealEntry = Object.assign({}, pending.mealDraft, {
      pendingId: pending.pendingId,
      source: pending.mealDraft.source || 'meal_semantic_pending_confirmation'
    });
    const r = meals.recordMeal(ctx.rootDir, ctx.userId, mealEntry, {
      idempotencyKey: ctx.providerDeliveryKeyHash || null,
      timestamp: ctx.tsIso,
      dateStr: ctx.dateStr,
      targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
      thresholds: ctx.defaults.thresholds
    });
    pendingActions.confirmPendingAction(ctx.rootDir, ctx.userId, {
      pendingId: pending.pendingId,
      confirmedAt: ctx.tsIso
    });
    return {
      responseText: responses.mealPendingConfirmed(r.entry, r.daily, ctx.goals.targetCaloriesKcal),
      result: Object.assign({ handled: 'meal_pending_confirmed', pendingId: pending.pendingId }, r)
    };
  }

  if (pending.type === 'photo_meal_estimate' && pending.estimate) {
    const est = pending.estimate;
    if (!hasReliablePositiveMealEstimate(est)) {
      return mealEstimateBlockedResponse({
        handled: 'photo_meal_pending_invalid_estimate_blocked',
        pendingId: pending.pendingId
      });
    }
    const approxKcal = Math.round((est.caloriesMin + est.caloriesMax) / 2);
    const mealEntry = {
      rawText: est.mealName,
      mealType: null,
      items: [],
      totalKcal: approxKcal,
      totalProteinG: est.proteinEstimateG != null ? est.proteinEstimateG : (est.proteinG || 0),
      totalCarbsG: est.carbsEstimateG != null ? est.carbsEstimateG : (est.carbsG || 0),
      totalFatG: est.fatEstimateG != null ? est.fatEstimateG : (est.fatG || 0),
      confidence: est.confidence || 0.65,
      uncertain: true,
      note: est.caloriesMin != null && est.caloriesMax != null
        ? `Fotoğraf tahmini (${est.caloriesMin}-${est.caloriesMax} kcal), kullanıcı onayıyla kaydedildi.`
        : 'Fotoğraf tahmini, kullanıcı onayıyla kaydedildi.',
      source: 'photo_meal_estimate',
      pendingId: pending.pendingId
    };
    const r = meals.recordMeal(ctx.rootDir, ctx.userId, mealEntry, {
      idempotencyKey: ctx.providerDeliveryKeyHash || null,
      timestamp: ctx.tsIso,
      dateStr: ctx.dateStr,
      targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
      thresholds: ctx.defaults.thresholds
    });
    pendingActions.confirmPendingAction(ctx.rootDir, ctx.userId, {
      pendingId: pending.pendingId,
      confirmedAt: ctx.tsIso
    });
    return {
      responseText: responses.photoMealConfirmed(r.entry),
      result: r
    };
  }

  return {
    responseText: responses.noActivePendingAction(),
    result: { handled: 'no_pending' }
  };
}

function cancelLatestPendingAction(ctx, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const pending = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId);
  if (!pending) {
    return {
      responseText: responses.noActivePendingAction(),
      result: { handled: 'no_pending' }
    };
  }

  const cancelled = pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
    pendingId: pending.pendingId,
    cancelledAt: ctx.tsIso
  });
  if (!cancelled) {
    return {
      responseText: responses.noActivePendingAction(),
      result: { handled: 'no_pending' }
    };
  }

  return {
    responseText: o.responseText || (cancelled.type === 'meal_log_confirmation'
      ? responses.mealPendingCancelled()
      : responses.photoMealCancelled()),
    result: Object.assign(
      { handled: o.handled || 'cancelled', pendingId: cancelled.pendingId, type: cancelled.type },
      o.result || {}
    )
  };
}

function cancelLatestPendingActionForMeal(ctx) {
  return cancelLatestPendingAction(ctx);
}

function isMealClarificationActiveQuestion(activeQuestion) {
  if (!activeQuestion || typeof activeQuestion !== 'object') return false;
  const type = normalizeTextValue(activeQuestion.type);
  const expectedAnswerType = normalizeTextValue(activeQuestion.expectedAnswerType);
  return type === 'meal_quantity_clarification'
    || type === 'meal_clarification'
    || expectedAnswerType === 'quantity'
    || expectedAnswerType === 'meal_detail';
}

function reconcileStaleMealQuestionOwnership(ctx, sessionStateSummary) {
  const activeQuestion = sessionStateSummary && sessionStateSummary.activeQuestion || null;
  if (!isMealClarificationActiveQuestion(activeQuestion)) {
    return {
      sessionStateSummary,
      staleMealQuestionCleared: false
    };
  }

  const correlatedPendingId = normalizeTextValue(
    activeQuestion && activeQuestion.correlation && activeQuestion.correlation.pendingId
  );
  if (!correlatedPendingId) {
    return {
      sessionStateSummary,
      staleMealQuestionCleared: false
    };
  }

  const correlatedPending = pendingActions.getActivePendingActionById(
    ctx.rootDir,
    ctx.userId,
    correlatedPendingId
  );
  if (correlatedPending && correlatedPending.type === 'meal_log_confirmation') {
    return {
      sessionStateSummary,
      staleMealQuestionCleared: false
    };
  }

  sessionState.clearActiveQuestion(ctx.rootDir, ctx.userId, 'stale_pending_context', {
    now: ctx.tsIso
  });
  return {
    sessionStateSummary: sessionState.summarizeSessionState(ctx.rootDir, ctx.userId, ctx.tsIso),
    staleMealQuestionCleared: true
  };
}

function buildRouteResolutionState(ctx, o) {
  const resolvedProfileSemanticMode = profileSemantic.resolveProfileSemanticMode({
    profileSemanticMode: ctx.profileSemanticMode
  });
  const resolvedMealSemanticMode = mealSemantic.resolveMealSemanticMode({
    mealSemanticMode: ctx.mealSemanticMode
  });
  const activePending = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId);
  const hasPending = !!activePending;
  const hasPendingMealConfirmation = pendingActions.hasActivePendingAction(
    ctx.rootDir,
    ctx.userId,
    { type: 'meal_log_confirmation' }
  );
  const sessionStateSummary = sessionState.summarizeSessionState(ctx.rootDir, ctx.userId, ctx.tsIso);
  const reconciledOwnership = reconcileStaleMealQuestionOwnership(ctx, sessionStateSummary);
  const semanticInput = buildRouterSemanticInput(ctx, o);
  return {
    resolvedProfileSemanticMode,
    resolvedMealSemanticMode,
    activePending,
    hasPending,
    hasPendingMealConfirmation,
    sessionStateSummary: reconciledOwnership.sessionStateSummary,
    recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(reconciledOwnership.sessionStateSummary),
    semanticInput,
    staleMealQuestionCleared: reconciledOwnership.staleMealQuestionCleared
  };
}

function maybeBuildUnboundMealQuantityCorrectionRoute(ctx, state, route) {
  if (!canUseTextSemanticRouting(ctx)) return route;
  if (!route || route.intent !== 'fallback') return route;
  if (state.hasPendingMealConfirmation) return route;
  if (isMealClarificationActiveQuestion(state.sessionStateSummary && state.sessionStateSummary.activeQuestion)) {
    return route;
  }

  const pendingReply = pendingReplyUnderstanding.classifyPendingReply(ctx.inputText);
  if (!pendingReply
      || pendingReply.responseClass !== pendingReplyUnderstanding.RESPONSE_CLASSES.CORRECTION_OR_DISAGREEMENT) {
    return route;
  }

  const quantityClassification = classifyQuantityPortion(ctx.inputText || '');
  if (!isExplicitMealQuantityClassification(quantityClassification)) return route;

  return {
    intent: 'meal_correction',
    confidence: 0.88,
    entities: {},
    needsClarification: true,
    clarificationQuestion: 'Hangi öğünü düzeltmek istediğini öğün adı ve yeni miktarla birlikte tek mesajda yazar mısın? Örnek: "sandviçi 2 adet olarak düzelt".',
    pendingReply,
    quantityClassification
  };
}

function resolveMealClarificationBindingRouteSync(ctx, o, state) {
  if (!canUseTextSemanticRouting(ctx)) return null;
  if (o && o.skipMealClarificationLegacyReplay) return null;
  const activeQuestion = state.sessionStateSummary && state.sessionStateSummary.activeQuestion;
  if (!activeQuestion || activeQuestion.expectedAnswerType !== 'quantity') return null;
  maybeRunMealClarificationV2ShadowBridge(ctx, state, o);

  const decision = interactionOrchestrator.decideInteraction(
    buildActiveQuestionShadowDecisionInput(ctx, state)
  );
  if (decision.intentFamily !== interactionOrchestrator.INTENT_FAMILIES.MEAL_CLARIFICATION
      || decision.contextRelation !== interactionOrchestrator.CONTEXT_RELATIONS.REPLY_TO_ACTIVE_QUESTION) {
    return null;
  }

  const replayText = mealClarificationBridge.buildReplayText(ctx.inputText, activeQuestion);
  if (!replayText) return null;

  const semanticInput = Object.assign({}, state.semanticInput, {
    rawText: ctx.originalMessageType === 'audio' ? null : replayText,
    transcribedText: ctx.originalMessageType === 'audio' ? replayText : null
  });
  const route = parseMealFallbackRoute(
    ctx,
    o,
    semanticInput,
    state.resolvedMealSemanticMode,
    state.hasPendingMealConfirmation
  );
  return buildBoundMealClarificationRoute(route, state.resolvedMealSemanticMode, {
    activeQuestion,
    decision,
    replayText
  });
}

async function resolveMealClarificationBindingRouteAsync(ctx, o, state) {
  if (!canUseTextSemanticRouting(ctx)) return null;
  if (o && o.skipMealClarificationLegacyReplay) return null;
  const activeQuestion = state.sessionStateSummary && state.sessionStateSummary.activeQuestion;
  if (!activeQuestion || activeQuestion.expectedAnswerType !== 'quantity') return null;
  maybeRunMealClarificationV2ShadowBridge(ctx, state, o);

  const decision = interactionOrchestrator.decideInteraction(
    buildActiveQuestionShadowDecisionInput(ctx, state)
  );
  if (decision.intentFamily !== interactionOrchestrator.INTENT_FAMILIES.MEAL_CLARIFICATION
      || decision.contextRelation !== interactionOrchestrator.CONTEXT_RELATIONS.REPLY_TO_ACTIVE_QUESTION) {
    return null;
  }

  const replayText = mealClarificationBridge.buildReplayText(ctx.inputText, activeQuestion);
  if (!replayText) return null;

  const semanticInput = Object.assign({}, state.semanticInput, {
    rawText: ctx.originalMessageType === 'audio' ? null : replayText,
    transcribedText: ctx.originalMessageType === 'audio' ? replayText : null
  });
  const route = await parseMealFallbackRouteAsync(
    ctx,
    o,
    semanticInput,
    state.resolvedMealSemanticMode,
    state.hasPendingMealConfirmation
  );
  return buildBoundMealClarificationRoute(route, state.resolvedMealSemanticMode, {
    activeQuestion,
    decision,
    replayText
  });
}

const PENDING_REPLY_CONTEXT_ROUTE_SPECS = Object.freeze({
  [pendingReplyUnderstanding.RESPONSE_CLASSES.STRONG_GLOBAL_OPTOUT]: Object.freeze({
    intent: 'optout',
    confidence: 1.0
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.CONFIRM]: Object.freeze({
    intent: 'confirm_pending',
    confidence: 0.95
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.DECLINE_CANCEL]: Object.freeze({
    intent: 'cancel_pending',
    confidence: 0.95
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.CORRECTION_OR_DISAGREEMENT]: Object.freeze({
    intent: 'pending_correction_rejected',
    confidence: 0.9
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.RETRY_REQUEST]: Object.freeze({
    intent: 'pending_retry_request',
    confidence: 0.9
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.UNCLEAR]: Object.freeze({
    intent: 'pending_clarify',
    confidence: 0.75
  })
});

const LOCAL_MEAL_CORRECTION_CLARIFICATION_ROUTE_SPECS = Object.freeze({
  [pendingReplyUnderstanding.RESPONSE_CLASSES.STRONG_GLOBAL_OPTOUT]: Object.freeze({
    intent: 'optout',
    confidence: 1.0
  }),
  [pendingReplyUnderstanding.RESPONSE_CLASSES.DECLINE_CANCEL]: Object.freeze({
    intent: 'meal_correction_clarification_cancel',
    confidence: 0.95
  })
});

function mapPendingReplyClassToContextRoute(pendingReply, options) {
  if (!pendingReply || typeof pendingReply !== 'object') return null;
  const routeSpecs = options && options.routeSpecs && typeof options.routeSpecs === 'object'
    ? options.routeSpecs
    : null;
  if (!routeSpecs) return null;

  const responseClass = normalizeTextValue(pendingReply.responseClass);
  if (!responseClass) return null;

  const routeSpec = routeSpecs[responseClass];
  if (!routeSpec) return null;

  const entities = options && options.entities && typeof options.entities === 'object'
    ? options.entities
    : {};

  return {
    intent: routeSpec.intent,
    confidence: routeSpec.confidence,
    entities,
    pendingReply
  };
}

function resolvePendingContextRoute(ctx, state) {
  const activeQuestion = state
    && state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion;
  if (isTakeoverCorrectionClarificationActiveQuestion(activeQuestion)) {
    return null;
  }
  if (!canUseTextSemanticRouting(ctx) || !state.activePending) return null;

  const understood = pendingReplyUnderstanding.classifyPendingReply(ctx.inputText);
  const entities = {
    pendingId: state.activePending.pendingId,
    pendingType: state.activePending.type,
    pendingResponseClass: understood.responseClass
  };

  return mapPendingReplyClassToContextRoute(understood, {
    routeSpecs: PENDING_REPLY_CONTEXT_ROUTE_SPECS,
    entities
  });
}

function resolveLocalMealCorrectionClarificationRoute(ctx, state) {
  if (!canUseTextSemanticRouting(ctx)) return null;
  const activeQuestion = state
    && state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion;
  if (state.activePending && !isTakeoverCorrectionClarificationActiveQuestion(activeQuestion)) return null;
  if (!isLocalMealCorrectionClarificationActiveQuestion(activeQuestion)) return null;

  const understood = pendingReplyUnderstanding.classifyPendingReply(ctx.inputText);
  if (!understood) return null;

  return mapPendingReplyClassToContextRoute(understood, {
    routeSpecs: LOCAL_MEAL_CORRECTION_CLARIFICATION_ROUTE_SPECS,
    entities: {}
  });
}

function resolveMealLifecycleConversationDeferral(state, effectiveRoute, pendingReply) {
  if (!effectiveRoute || effectiveRoute.intent !== 'conversation_general_chat') return null;
  if (!pendingReply || pendingReply.responseClass !== pendingReplyUnderstanding.RESPONSE_CLASSES.UNRELATED) {
    return null;
  }

  const activeQuestion = state && state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null;
  if (isMealClarificationActiveQuestion(activeQuestion)) {
    return {
      stage: 'active_clarification',
      expectedAnswerType: normalizeTextValue(activeQuestion.expectedAnswerType)
    };
  }

  const activePending = state && state.activePending || null;
  if (activePending
      && normalizeTextValue(activePending.type) === 'meal_log_confirmation'
      && normalizeTextValue(activePending.status) === 'awaiting_confirmation') {
    return {
      stage: 'awaiting_confirmation',
      expectedAnswerType: null
    };
  }

  return null;
}

function resolveProcessRouteSync(ctx, o, state) {
  const boundMealClarificationRoute = resolveMealClarificationBindingRouteSync(ctx, o, state);
  if (boundMealClarificationRoute) return boundMealClarificationRoute;
  const pendingContextRoute = resolvePendingContextRoute(ctx, state);
  if (pendingContextRoute) return pendingContextRoute;
  const localCorrectionClarificationRoute = resolveLocalMealCorrectionClarificationRoute(ctx, state);
  if (localCorrectionClarificationRoute) return localCorrectionClarificationRoute;

  let route = router.route(ctx.inputText, {
    rootDir: ctx.rootDir,
    semanticParser: semantic,
    semanticMode: ctx.semanticMode,
    geminiClient: o.geminiClient || null,
    mealSemanticMode: state.resolvedMealSemanticMode,
    mealGeminiClient: o.mealGeminiClient || o.geminiClient || null,
    hasActivePendingAction: state.hasPending,
    hasActivePendingMealAction: state.hasPendingMealConfirmation,
    semanticInput: state.semanticInput,
    providerLinked: !ctx.identityWasMissing
  });
  route = maybePromoteFallbackMealRoute(
    route,
    ctx,
    o,
    state.semanticInput,
    state.resolvedMealSemanticMode,
    state.hasPendingMealConfirmation
  );
  return maybeBuildUnboundMealQuantityCorrectionRoute(ctx, state, route);
}

async function resolveProcessRouteAsync(ctx, o, state) {
  if (!canUseTextSemanticRouting(ctx)) {
    return resolveProcessRouteSync(ctx, o, state);
  }
  const boundMealClarificationRoute = await resolveMealClarificationBindingRouteAsync(ctx, o, state);
  if (boundMealClarificationRoute) return boundMealClarificationRoute;
  const pendingContextRoute = resolvePendingContextRoute(ctx, state);
  if (pendingContextRoute) return pendingContextRoute;
  const localCorrectionClarificationRoute = resolveLocalMealCorrectionClarificationRoute(ctx, state);
  if (localCorrectionClarificationRoute) return localCorrectionClarificationRoute;

  let route = router.route(ctx.inputText, {
    rootDir: ctx.rootDir,
    hasActivePendingAction: state.hasPending,
    semanticInput: state.semanticInput,
    providerLinked: !ctx.identityWasMissing
  });
  route = await maybePromoteFallbackMealRouteAsync(
    route,
    ctx,
    o,
    state.semanticInput,
    state.resolvedMealSemanticMode,
    state.hasPendingMealConfirmation
  );
  return maybeBuildUnboundMealQuantityCorrectionRoute(ctx, state, route);
}

function resolveEffectiveRouteForDispatch(ctx, state, route) {
  let effectiveRoute = route;
  if (route.intent === 'fallback' && canUseTextSemanticRouting(ctx)) {
    const semanticOwnerSocialRepairRoute = resolveSemanticOwnerSocialRepairRoute(ctx, state, route);
    if (semanticOwnerSocialRepairRoute) {
      effectiveRoute = semanticOwnerSocialRepairRoute;
    }
  }
  if (effectiveRoute.intent === 'fallback' && canUseTextSemanticRouting(ctx)) {
    const conversationalRoute = conversational.toRoute(
      conversational.classifyConversationalFallback(ctx.inputText)
    );
    if (conversationalRoute) {
      effectiveRoute = conversationalRoute;
    }
  }
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'effective_route_candidate',
    currentRoute: route && route.intent || null,
    route: route && route.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: effectiveRoute === route ? 'legacy_route' : 'effective_route_candidate'
  }, buildOwnerOrderingStateFlags(state)));
  return effectiveRoute;
}

function resolveUniversalSemanticFinalizationMode(ctx) {
  return universalSemanticFinalization.getUniversalSemanticFinalizationMode(
    ctx && ctx.semanticFinalizationMode != null
      ? ctx.semanticFinalizationMode
      : process.env
  );
}

function getReportCandidateFromRuntime(preProjectionSemanticCapabilityRuntime) {
  return preProjectionSemanticCapabilityRuntime
    && preProjectionSemanticCapabilityRuntime.event
    && preProjectionSemanticCapabilityRuntime.event.semanticCandidates
    && preProjectionSemanticCapabilityRuntime.event.semanticCandidates.reportCandidate
    || null;
}

function buildReportPromotionResultForUniversalSemanticFinalization(delegation, preProjectionSemanticCapabilityRuntime) {
  const normalized = reportPromotionDelegation.normalizeReportPromotionDelegationResult(delegation);
  const reportCandidate = getReportCandidateFromRuntime(preProjectionSemanticCapabilityRuntime);
  return {
    attempted: true,
    evaluated: normalized.evaluated === true,
    promoteNow: normalized.promoteNow === true,
    reason: normalized.reason || null,
    failureReasons: Array.isArray(normalized.failureReasons) ? normalized.failureReasons.slice() : [],
    reportTarget: normalized.reportTarget || 'unknown',
    reportTargetProvenance: normalized.reportTargetProvenance || 'unknown',
    hasReportCandidate: !!reportCandidate,
    responseText: normalized.responseText || '',
    deterministicBoundary: normalized.deterministicBoundary || 'none',
    writePolicy: normalized.writePolicy || 'no_write',
    dataPresent: normalized.dataPresent === true,
    metadataCoherent: normalized.metadataCoherent === true,
    capability: normalized.capability || null,
    owner: normalized.promoteNow === true ? reportPromotionDelegation.NEW_RESPONSE_OWNER : null
  };
}

function buildReportPromotionNotEvaluatedForUniversalSemanticFinalization(reason, preProjectionSemanticCapabilityRuntime) {
  const reportCandidate = getReportCandidateFromRuntime(preProjectionSemanticCapabilityRuntime);
  return {
    attempted: true,
    evaluated: false,
    promoteNow: false,
    reason: normalizeTextValue(reason) || 'not_evaluated',
    failureReasons: [normalizeTextValue(reason) || 'not_evaluated'],
    reportTarget: reportPromotionDelegation.resolveSafeReportTarget({
      preProjectionSemanticCapabilityRuntime
    }).reportTarget,
    hasReportCandidate: !!reportCandidate,
    responseText: '',
    deterministicBoundary: 'none',
    writePolicy: 'no_write',
    dataPresent: false,
    metadataCoherent: false
  };
}

function setReportPromotionCapture(capture, result) {
  if (capture && typeof capture === 'object') {
    capture.reportPromotionResult = result || null;
  }
}

function buildPendingStateForUniversalSemanticFinalization(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  return {
    active: safeState.hasPending === true || !!safeState.activePending,
    hasPending: safeState.hasPending === true,
    hasPendingMealConfirmation: safeState.hasPendingMealConfirmation === true,
    activePending: safeState.activePending || null
  };
}

function buildActiveQuestionStateForUniversalSemanticFinalization(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  const sessionSummary = safeState.sessionStateSummary && typeof safeState.sessionStateSummary === 'object'
    ? safeState.sessionStateSummary
    : {};
  return {
    active: !!sessionSummary.activeQuestion,
    activeQuestion: sessionSummary.activeQuestion || null
  };
}

function isRelevantReportQualityFailClosedEvidence(evidence) {
  return !!(
    evidence
    && typeof evidence === 'object'
    && (evidence.responseClass === 'RQ-A-02' || evidence.responseClass === 'RQ-A-03')
    && evidence.reportOutputProduced === false
    && evidence.fabricatedReport === false
    && evidence.routeOnlyMetadataAsSemanticTruth === false
    && evidence.responseTextIncluded === false
    && evidence.rawUserTextIncluded === false
    && evidence.providerPayloadIncluded === false
  );
}

function buildReportQualityFailClosedEvidenceForUniversalSemanticFinalization(input) {
  const source = input && typeof input === 'object' ? input : {};
  const reportPromotionResult = source.reportPromotionResult && typeof source.reportPromotionResult === 'object'
    ? source.reportPromotionResult
    : null;
  if (!reportPromotionResult) return null;

  const evidence = reportPromotionDelegation.buildReportQualityFailClosedEvidence({
    reportPromotionResult,
    semanticRuntime: source.semanticRuntime || null,
    semanticCapabilitySummary: source.semanticCapabilitySummary || null,
    reportIntentEvidence: source.reportIntentEvidence || null,
    canonicalMutationKind: source.canonicalMutationKind || 'none',
    pendingMutationKind: source.pendingMutationKind || 'none',
    pendingState: source.pendingState || { active: false },
    finalizationResult: source.finalizationResult || null
  }, {
    caseCorrelation: source.caseCorrelation || 'runtime_usfg_opportunity'
  });

  return isRelevantReportQualityFailClosedEvidence(evidence) ? evidence : null;
}

function buildUniversalSemanticFinalizationRoute(decision) {
  const safeDecision = decision && typeof decision === 'object' ? decision : {};
  return {
    intent: safeDecision.finalRoute || 'semantic_clarification',
    entities: {},
    confidence: safeDecision.confidence === 'high' ? 1 : 0.8,
    source: universalSemanticFinalization.RESPONSE_OWNER,
    semanticFinalization: {
      applied: true,
      reason: safeDecision.reason || null,
      policy: safeDecision.policy || null,
      provenance: safeDecision.provenance || null
    }
  };
}

function buildUniversalSemanticFinalizationResponse(ctx, decision) {
  const route = buildUniversalSemanticFinalizationRoute(decision);
  return {
    ok: true,
    userId: ctx.userId,
    intent: route.intent,
    responseText: decision.responseText,
    route,
    result: Object.assign({}, decision.result || {}, {
      responseSource: universalSemanticFinalization.RESPONSE_OWNER,
      writePolicy: 'no_write'
    }),
    sourceMetadata: buildMessageSourceMetadata(ctx)
  };
}

const REPORT_QUALITY_FINALIZATION_RESULT_KEY = 'result';
const REPORT_QUALITY_FINALIZATION_METADATA_KEY = ['report', 'Quality', 'Finalization'].join('');
const REPORT_QUALITY_FINALIZATION_TOKEN_PROJECTION_FIELDS = Object.freeze([
  ['reportQualityFinalizationPeriodEvidenceVersion', ['period', 'Evidence', 'Version'].join('')],
  ['reportQualityFinalizationNoDataPeriodKind', ['no', 'Data', 'Period', 'Kind'].join('')],
  ['reportQualityFinalizationNoDataTarget', ['no', 'Data', 'Target'].join('')],
  ['reportQualityFinalizationNoDataPeriodStart', ['no', 'Data', 'Period', 'Start'].join('')],
  ['reportQualityFinalizationNoDataPeriodEnd', ['no', 'Data', 'Period', 'End'].join('')],
  ['reportQualityFinalizationNoDataSource', ['no', 'Data', 'Source'].join('')],
  ['reportQualityFinalizationNoDataReason', ['no', 'Data', 'Reason'].join('')],
  ['reportQualityFinalizationRp13Decision', ['rp13', 'Decision'].join('')],
  ['reportQualityFinalizationRequestedPeriodKind', ['requested', 'Period', 'Kind'].join('')],
  ['reportQualityFinalizationPeriodBindingStatus', ['period', 'Binding', 'Status'].join('')],
  ['reportQualityFinalizationNoDataSafetyReason', ['no', 'Data', 'Safety', 'Reason'].join('')]
]);
const REPORT_QUALITY_FINALIZATION_BOOLEAN_PROJECTION_FIELDS = Object.freeze([
  ['reportQualityFinalizationCurrentDayFramingAllowed', ['current', 'Day', 'Framing', 'Allowed'].join('')],
  ['reportQualityFinalizationIsCurrentPeriodExplicit', ['is', 'Current', 'Period', 'Explicit'].join('')],
  ['reportQualityFinalizationNoDataPeriodSupported', ['no', 'Data', 'Period', 'Supported'].join('')]
]);

function isSafeReportQualityFinalizationSource(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isSuspiciousTraceProjectionValue(value) {
  if (value == null) return false;
  const text = String(value);
  const lower = text.toLowerCase();
  if (hasLongDigitSequence(text, 10)) return true;
  const suspiciousFragments = [
    'wa_id',
    'whatsapp:+',
    'authorization',
    'bearer',
    'token',
    'secret',
    'api_key',
    'api-key',
    'access_token',
    'access-token',
    'app_secret',
    'app-secret',
    'wamid.'
  ];
  if (suspiciousFragments.some(fragment => lower.indexOf(fragment) !== -1)) return true;
  return hasLongCompactCredentialShape(text, 96);
}

function hasLongDigitSequence(text, threshold) {
  let run = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 48 && code <= 57) {
      run += 1;
      if (run >= threshold) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function hasLongCompactCredentialShape(text, threshold) {
  let run = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const alphaNum = (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122);
    const base64Like = alphaNum || text[index] === '+' || text[index] === '/' || text[index] === '=';
    if (base64Like) {
      run += 1;
      if (run >= threshold) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function isReportQualityFinalizationTraceTokenChar(char) {
  const code = char.charCodeAt(0);
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || char === '_'
    || char === '.'
    || char === ':'
    || char === '-';
}

function normalizeReportQualityFinalizationTraceToken(value) {
  if (value == null || typeof value === 'object') return null;
  const text = normalizeTextValue(value);
  if (!text) return null;
  const bounded = text.slice(0, 80);
  for (let index = 0; index < bounded.length; index += 1) {
    if (!isReportQualityFinalizationTraceTokenChar(bounded[index])) return null;
  }
  if (isSuspiciousTraceProjectionValue(bounded)) return null;
  return bounded;
}

function buildReportQualityFinalizationTraceProjection(source) {
  const carrier = isSafeReportQualityFinalizationSource(source) ? source : {};
  const result = isSafeReportQualityFinalizationSource(carrier[REPORT_QUALITY_FINALIZATION_RESULT_KEY])
    ? carrier[REPORT_QUALITY_FINALIZATION_RESULT_KEY]
    : {};
  const finalization = isSafeReportQualityFinalizationSource(
    result[REPORT_QUALITY_FINALIZATION_METADATA_KEY]
  )
    ? result[REPORT_QUALITY_FINALIZATION_METADATA_KEY]
    : null;
  if (!finalization) return {};

  const out = { reportQualityFinalizationObserved: true };
  for (const [traceField, sourceField] of REPORT_QUALITY_FINALIZATION_TOKEN_PROJECTION_FIELDS) {
    const value = normalizeReportQualityFinalizationTraceToken(finalization[sourceField]);
    if (value != null) out[traceField] = value;
  }
  for (const [traceField, sourceField] of REPORT_QUALITY_FINALIZATION_BOOLEAN_PROJECTION_FIELDS) {
    if (typeof finalization[sourceField] === 'boolean') {
      out[traceField] = finalization[sourceField];
    }
  }
  return out;
}

function buildUniversalSemanticFinalizationTraceSummary(ctx, input, decision) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const runtime = safeInput.semanticRuntime && typeof safeInput.semanticRuntime === 'object'
    ? safeInput.semanticRuntime
    : {};
  const summary = safeInput.semanticCapabilitySummary && typeof safeInput.semanticCapabilitySummary === 'object'
    ? safeInput.semanticCapabilitySummary
    : (runtime.semanticCapabilitySummary && typeof runtime.semanticCapabilitySummary === 'object'
      ? runtime.semanticCapabilitySummary
      : {});
  const reportCandidate = safeInput.reportCandidate || getReportCandidateFromRuntime(runtime);
  const rp13 = safeInput.reportPromotionResult && typeof safeInput.reportPromotionResult === 'object'
    ? safeInput.reportPromotionResult
    : {};
  const pendingState = safeInput.pendingState && typeof safeInput.pendingState === 'object'
    ? safeInput.pendingState
    : {};
  const activeQuestionState = safeInput.activeQuestionState && typeof safeInput.activeQuestionState === 'object'
    ? safeInput.activeQuestionState
    : {};
  const reportQualityEvidence = safeInput.reportQualityFailClosedEvidence
    && typeof safeInput.reportQualityFailClosedEvidence === 'object'
    ? safeInput.reportQualityFailClosedEvidence
    : null;
  return {
    provider: ctx.provider,
    messageType: ctx.messageType,
    semanticFinalizationMode: safeInput.mode,
    mode: safeInput.mode,
    currentOwner: safeInput.currentOwner || null,
    currentRoute: safeInput.currentRoute || null,
    route: safeInput.effectiveRoute && safeInput.effectiveRoute.intent || null,
    effectiveRoute: safeInput.effectiveRoute && safeInput.effectiveRoute.intent || null,
    canonicalMutationKind: safeInput.canonicalMutationKind || null,
    writePolicy: safeInput.writePolicy || null,
    activePending: pendingState.active === true || pendingState.hasPending === true,
    activeQuestion: activeQuestionState.active === true,
    status: runtime.capabilityShadowStatus || null,
    semanticCapabilityStatus: runtime.capabilityShadowStatus || (summary.decisionStatus || null),
    capabilityToken: summary.capabilityToken || null,
    reportTarget: safeInput.reportTarget || rp13.reportTarget || null,
    hasReportCandidate: !!reportCandidate,
    reportCandidateSummary: reportCandidate && reportCandidate.summary || null,
    reportCandidateProvenance: reportCandidate && reportCandidate.provenance || null,
    reportQualityResponseClass: reportQualityEvidence && reportQualityEvidence.responseClass || null,
    reportQualityRp13Decision: reportQualityEvidence && reportQualityEvidence.rp13Decision || null,
    reportQualityTargetEvidenceStatus: reportQualityEvidence && reportQualityEvidence.targetEvidenceStatus || null,
    reportQualityDataAvailabilityStatus: reportQualityEvidence && reportQualityEvidence.dataAvailabilityStatus || null,
    reportQualityNoDataReason: reportQualityEvidence && reportQualityEvidence.noDataReason || null,
    reportQualityClarificationReason: reportQualityEvidence && reportQualityEvidence.clarificationReason || null,
    reportQualityReportOutputProduced: reportQualityEvidence
      && typeof reportQualityEvidence.reportOutputProduced === 'boolean'
      ? reportQualityEvidence.reportOutputProduced
      : null,
    promoteNow: typeof rp13.promoteNow === 'boolean' ? rp13.promoteNow : null,
    reason: decision && decision.reason || rp13.reason || null,
    failureReasons: Array.isArray(rp13.failureReasons) ? rp13.failureReasons : null,
    applied: decision && decision.applied === true,
    wouldApply: decision && decision.wouldApply === true,
    noApplyReason: decision && decision.noApplyReason || null,
    policy: decision && decision.policy || null,
    policyReason: decision && (decision.policyReason || decision.reason) || null,
    policyFinalRoute: decision && (decision.policyFinalRoute || decision.finalRoute) || null,
    finalRoute: decision && decision.finalRoute || null,
    responseOwner: decision && decision.responseOwner || null,
    responseSource: decision && decision.responseSource || null,
    responseText: decision && decision.applied === true ? decision.responseText : null
  };
}

function appendUniversalSemanticFinalizationTrace(ctx, input, decision) {
  const summary = buildUniversalSemanticFinalizationTraceSummary(ctx, input, decision);
  const finalizationProjection = buildReportQualityFinalizationTraceProjection(decision);
  appendLocalStructuredTrace(ctx, 'usfg_start', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    semanticFinalizationMode: summary.semanticFinalizationMode,
    mode: summary.mode
  });
  appendLocalStructuredTrace(ctx, 'usfg_input_summary', summary);
  if (decision && (decision.applied === true || decision.wouldApply === true)) {
    appendLocalStructuredTrace(ctx, 'usfg_policy_selected', summary);
  }
  appendLocalStructuredTrace(
    ctx,
    decision && decision.applied === true ? 'usfg_result' : 'usfg_no_apply_reason',
    decision && decision.applied === true
      ? Object.assign({}, summary, finalizationProjection)
      : summary
  );
}

// V0.7 Level 3a: fallback-only eligibility for the SGF visible-finalization candidate. The
// candidate may be derived ONLY for the legacy cold-fallback opportunity (currentOwner/source =
// 'fallback', text message, no canonical/pending mutation, no pending/question/protected/safety
// owner). The cortex no-write pre-finalization caller (currentOwner = 'cortex_top_level_no_write')
// and the voice/audio fallback path are excluded by these checks, so no SGF candidate is ever
// injected there.
function isSgfVisibleFinalizationEligibleHost(input) {
  if (!input || typeof input !== 'object') return false;
  if (input.currentOwner !== 'fallback' || input.currentResponseSource !== 'fallback') return false;
  if (input.messageType !== 'text') return false;
  if (input.canonicalMutationKind && input.canonicalMutationKind !== 'none') return false;
  if (input.pendingMutationKind && input.pendingMutationKind !== 'none') return false;
  if (input.writePolicy && input.writePolicy !== 'no_write') return false;
  const pending = input.pendingState && typeof input.pendingState === 'object' ? input.pendingState : {};
  if (pending.active === true
    || pending.hasPending === true
    || pending.hasPendingMealConfirmation === true
    || pending.activePending) {
    return false;
  }
  const question = input.activeQuestionState && typeof input.activeQuestionState === 'object'
    ? input.activeQuestionState
    : {};
  if (question.active === true || question.activeQuestion) return false;
  const safety = input.safetyBoundarySummary && typeof input.safetyBoundarySummary === 'object'
    ? input.safetyBoundarySummary
    : {};
  if (safety.protectedOwnerActive === true || safety.urgentSafetyOwnerActive === true) return false;
  if (safety.capabilityToken === 'safety_boundary') return false;
  return true;
}

// Builds the bounded SGF evidence bundle from already-projected runtime summaries by reusing the
// shadow runtime's proven bundle builder. Raw ctx/state/route are handed only to that bounded
// builder, never to the finalization adapter, which receives the resulting sanitized bundle alone.
function buildSgfVisibleFinalizationEvidenceBundle(source) {
  const src = source && typeof source === 'object' ? source : {};
  const bundle = semanticGracefulFallbackShadowRuntime.buildShadowEvidenceBundle({
    ctx: src.ctx || null,
    state: src.state || null,
    route: src.effectiveRoute || null,
    preProjectionSemanticCapabilityRuntime: src.semanticRuntime || null
  });
  if (!bundle || typeof bundle !== 'object' || bundle.sgfShadowRejectedInvalidBundle === true) return null;
  return bundle;
}

// Default-off, fallback-only derivation of the SGF visible-finalization candidate. Returns null
// (so the USFG input stays byte-identical to today) whenever the gate is off, the host is not the
// legacy cold-fallback opportunity, the bounded bundle is rejected, or the adapter fails closed.
function maybeBuildSgfVisibleFinalizationCandidate(input, source) {
  const src = source && typeof source === 'object' ? source : {};
  const mode = sgfVisibleFinalization.getSgfVisibleFinalizationMode(
    src.ctx && src.ctx.sgfVisibleFinalizationMode != null ? src.ctx.sgfVisibleFinalizationMode : process.env
  );
  if (mode === sgfVisibleFinalization.MODE_OFF) return null;
  if (!isSgfVisibleFinalizationEligibleHost(input)) return null;
  const bundle = buildSgfVisibleFinalizationEvidenceBundle(src);
  if (!bundle) return null;
  // V0.7 Visible SGF LLM Contextual Fallback: pass the optional, already-validated richer copy that
  // the async path prepared on ctx (default-off => absent => deterministic micro-generator floor).
  const preparedCopy = src.ctx && typeof src.ctx === 'object' && src.ctx.sgfVisibleCopyPrepared
    && typeof src.ctx.sgfVisibleCopyPrepared === 'object'
    ? src.ctx.sgfVisibleCopyPrepared
    : null;
  const candidate = sgfVisibleFinalization.buildSgfVisibleFinalizationCandidate(
    bundle,
    mode,
    preparedCopy ? { preparedCopy } : null
  );
  return candidate && candidate.eligible === true ? candidate : null;
}

// V0.7 Visible SGF LLM Contextual Fallback (source-test layer): default-off, provider-off-inert.
// Runs in the async message path and, ONLY when both the copy gate and the provider gate are on,
// prepares an optional, class-validated richer visible copy and stashes it on
// ctx.sgfVisibleCopyPrepared for the sync USFG candidate construction point to consume. When either
// gate is off (default) it awaits nothing, makes no provider attempt, stashes nothing, and the
// visible output stays byte-identical to the deterministic micro-generator floor. Never throws into
// the caller (the caller also wraps it in try/catch) and never mutates routing/ownership/lifecycle.
async function maybePrepareSgfVisibleCopyCandidate(args) {
  const src = args && typeof args === 'object' ? args : {};
  const ctx = src.ctx && typeof src.ctx === 'object' ? src.ctx : null;
  if (!ctx) return;

  const copyMode = sgfVisibleCopyEvidence.getSgfVisibleCopyMode(
    ctx.sgfVisibleCopyMode != null ? ctx.sgfVisibleCopyMode : process.env
  );
  if (copyMode === sgfVisibleCopyEvidence.COPY_MODE_OFF) return;

  const providerMode = sgfVisibleCopyEvidence.getSgfVisibleCopyProviderMode(
    ctx.sgfVisibleCopyProviderMode != null ? ctx.sgfVisibleCopyProviderMode : process.env
  );
  if (providerMode === sgfVisibleCopyEvidence.PROVIDER_MODE_OFF) return;

  const bundle = buildSgfVisibleFinalizationEvidenceBundle(src);
  if (!bundle) return;
  const derived = sgfVisibleFinalization.deriveValidatedVisiblePolicy(bundle);
  if (!derived || derived.ok !== true) return;

  const gistMode = sgfVisibleCopyEvidence.getSgfVisibleCopyGistMode(
    ctx.sgfVisibleCopyGistMode != null ? ctx.sgfVisibleCopyGistMode : process.env
  );
  // V0.7 per-turn sanitized-gist activation (Option A): reuse the validated, enum-only conversation
  // boundary the shadow-runtime bundle already carries (present only when the boundary-activation gate
  // is trace_only). The producer's dual gate re-validates every field and fails closed, so an absent or
  // invalid boundary => sanitizedGistAllowed:false => no gist. The boundary object is consumed only by
  // the producer here; it is NEVER added to the prepare-trace record (see appender allowlist below).
  const semanticBoundary = bundle && typeof bundle.conversationBoundarySummary === 'object'
    && bundle.conversationBoundarySummary
    ? bundle.conversationBoundarySummary
    : null;
  const evidence = sgfVisibleCopyEvidence.buildVisibleCopyEvidence({
    family: derived.family,
    direction: derived.direction,
    reason: derived.reason,
    copyClass: derived.copyClass,
    requiresClarification: derived.requiresClarification,
    gistMode,
    rawCurrentMessage: gistMode === sgfVisibleCopyEvidence.GIST_MODE_SANITIZED ? ctx.inputText : null,
    sanitizedGistAllowed: semanticBoundary ? semanticBoundary.sanitizedGistAllowed === true : false,
    semanticBoundary
  });
  if (!evidence) return;
  const sanitizedGist = typeof evidence.sanitizedUserGist === 'string' ? evidence.sanitizedUserGist : null;

  // V0.7 observability wiring (default-off, leak-safe): capture ONLY the bounded transport outcome
  // enum from the live client via its existing optional logger. The closure receives nothing but a
  // static event label and a bounded outcome token — never the key, URL, prompt, raw response, or
  // drafted copy. It stays null unless a live client actually runs (provider off / no client => null).
  let liveClientOutcome = null;
  const adapter = sgfVisibleCopyLlmAdapter.createSgfVisibleCopyAdapter({
    providerMode,
    timeoutMs: ctx.sgfVisibleCopyTimeoutMs != null ? ctx.sgfVisibleCopyTimeoutMs : process.env,
    sgfVisibleCopyClient: ctx.sgfVisibleCopyClient
      || sgfVisibleCopyLiveClient.maybeCreateLiveSgfVisibleCopyClient({
        providerMode,
        timeoutMs: ctx.sgfVisibleCopyTimeoutMs != null ? ctx.sgfVisibleCopyTimeoutMs : process.env,
        env: process.env,
        logger: function captureSgfVisibleCopyLiveOutcome(entry) {
          if (entry && typeof entry === 'object' && typeof entry.outcome === 'string') {
            liveClientOutcome = entry.outcome;
          }
        }
      })
  });
  const attempt = await adapter.generateVisibleCopy(evidence);

  const prepared = {
    copyMode,
    providerMode,
    gistMode,
    llmStatus: attempt && attempt.status ? attempt.status : 'unavailable',
    validatorResult: 'not_run'
  };
  if (attempt && attempt.status === sgfVisibleCopyLlmAdapter.STATUS_PROVIDER_RETURNED && attempt.output) {
    const validation = sgfVisibleCopyValidator.validateVisibleCopyCandidate(attempt.output, {
      direction: derived.direction,
      copyClass: derived.copyClass,
      reason: derived.reason,
      sanitizedGist
    });
    if (validation.ok && typeof validation.copy === 'string') {
      prepared.copy = validation.copy;
      prepared.validatorResult = 'accepted';
      prepared.llmStatus = 'accepted';
    } else {
      prepared.validatorResult = 'rejected';
    }
  }
  ctx.sgfVisibleCopyPrepared = prepared;

  // V0.7 Visible SGF LLM Contextual Fallback observability wiring (default-off, leak-safe). Under the
  // existing local structured trace gate ONLY, append exactly one bounded prepare-point row to a
  // dedicated sink so a later operator-approved controlled trace can prove the real provider attempt,
  // the adapter/validator outcome, and the deterministic-floor fail-closed WITHOUT exposing any raw
  // copy, gist, prompt, response, key, url-with-key, or provider payload. The hash/length come from the
  // already-guarded leak-safe projector; the copy text itself is never written. Writes nothing when the
  // trace gate is off; the appender swallows its own errors and never affects message processing.
  appendSgfVisibleCopyPrepareTrace({
    copyMode: prepared.copyMode,
    providerMode: prepared.providerMode,
    gistMode: prepared.gistMode,
    family: derived.family,
    direction: derived.direction,
    reason: derived.reason,
    copyClass: derived.copyClass,
    requiresClarification: derived.requiresClarification === true,
    liveClientOutcome,
    llmStatus: prepared.llmStatus,
    validatorResult: prepared.validatorResult,
    preparedCopy: typeof prepared.copy === 'string' ? prepared.copy : null
  }, { ctx });
}

// === BEGIN V0.7 sgf-visible-copy prepare-point observability appender ===
// Default-off, leak-safe observability for the SGF visible-copy prepare seam. These helpers are
// intentionally NOT exported (message_processor's narrow export surface is pinned by sibling guards);
// the source-test guard extracts and evaluates this delimited block in isolation with injected deps.
//
// buildSgfVisibleCopyPrepareTraceRecord(input): PURE. Builds a bounded, hard-allowlisted row from
// already-derived enums/status plus a leak-safe hash/length. It can NEVER carry raw copy, gist, prompt,
// response, key, url-with-key, ids, or any provider payload: the record is constructed key by key from
// a fixed allowlist, each value normalized to a bounded token / 10-hex hash / integer / boolean.
//
// appendSgfVisibleCopyPrepareTrace(input, options): gated writer. Writes exactly one JSONL row to the
// dedicated sink runtime/sgf_visible_copy_trace/events.jsonl, but ONLY when the existing local
// structured trace gate is enabled. It derives the leak-safe copy hash/length via the already-guarded
// projectSgfVisibleFinalizationTrace projector (never writing the copy itself), resolves a bounded run
// id, and appends via the in-repo JSONL helper. Dependencies are injectable via options for the guard;
// production passes only { ctx }. Never throws into the caller.
const SGF_VISIBLE_COPY_PREPARE_TRACE_SCHEMA_VERSION = 'vera.sgf_visible_copy_prepare_trace.v1';
const SGF_VISIBLE_COPY_PREPARE_TRACE_CHECKPOINT = 'sgf_visible_copy_prepare_trace';
const SGF_VISIBLE_COPY_PREPARE_TRACE_RELATIVE_PATH = ['runtime', 'sgf_visible_copy_trace', 'events.jsonl'];
const SGF_VISIBLE_COPY_LIVE_OUTCOME_TOKENS = [
  'http_ok', 'http_error', 'timeout', 'aborted', 'provider_error', 'key_missing', 'fetch_unavailable',
  // Non-terminal provider-attempt marker (Family-1 observability repair): proves a real provider attempt
  // began even when a terminal transport outcome was not recorded before this row was appended.
  'attempt_started'
];

function normSgfTraceToken(value) {
  if (typeof value !== 'string') return null;
  const bounded = value.trim().toLowerCase().slice(0, 64);
  return /^[a-z][a-z0-9_:-]{0,63}$/.test(bounded) ? bounded : null;
}

function normSgfTraceHash10(value) {
  if (typeof value !== 'string') return null;
  const bounded = value.trim().toLowerCase();
  if (!/^[0-9a-f]{10}$/.test(bounded)) return null;
  if (/^[0-9]{10,15}$/.test(bounded)) return null; // never an id/phone-shaped pure-digit window
  return bounded;
}

function normSgfTraceInt(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(Math.max(0, Math.round(parsed)), 100000);
}

function normSgfTraceRunId(value) {
  if (typeof value !== 'string') return null;
  const bounded = value.trim().slice(0, 80);
  if (!bounded) return null;
  if (/\d{10,}/.test(bounded)) return null;
  if (/(?:authorization|bearer|token|secret|api[_-]?key|access[_-]?token|app[_-]?secret)/i.test(bounded)) return null;
  return /^[A-Za-z0-9_.:-]+$/.test(bounded) ? bounded : null;
}

function normSgfTraceTimestamp(value) {
  if (typeof value !== 'string') return null;
  const bounded = value.trim().slice(0, 32);
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.Z+-]{1,24}$/.test(bounded) ? bounded : null;
}

function normSgfTraceLiveOutcome(value) {
  const token = normSgfTraceToken(value);
  return token && SGF_VISIBLE_COPY_LIVE_OUTCOME_TOKENS.indexOf(token) !== -1 ? token : null;
}

function buildSgfVisibleCopyPrepareTraceRecord(input) {
  const src = input && typeof input === 'object' ? input : {};
  const copyTextHash10 = normSgfTraceHash10(src.copyTextHash10);
  const record = {
    schemaVersion: SGF_VISIBLE_COPY_PREPARE_TRACE_SCHEMA_VERSION,
    createdAtUtc: normSgfTraceTimestamp(src.createdAtUtc),
    checkpoint: SGF_VISIBLE_COPY_PREPARE_TRACE_CHECKPOINT,
    copyMode: normSgfTraceToken(src.copyMode),
    providerMode: normSgfTraceToken(src.providerMode),
    gistMode: normSgfTraceToken(src.gistMode),
    family: normSgfTraceToken(src.family),
    direction: normSgfTraceToken(src.direction),
    reason: normSgfTraceToken(src.reason),
    copyClass: normSgfTraceToken(src.copyClass),
    requiresClarification: src.requiresClarification === true,
    liveClientOutcome: normSgfTraceLiveOutcome(src.liveClientOutcome),
    llmStatus: normSgfTraceToken(src.llmStatus),
    validatorResult: normSgfTraceToken(src.validatorResult),
    copyProvider: copyTextHash10 ? 'llm' : 'deterministic_micro_generator',
    copyTextHash10,
    copyTextLength: copyTextHash10 ? normSgfTraceInt(src.copyTextLength) : 0,
    copyTextIncluded: false,
    inputGistIncluded: false,
    rawPayloadIncluded: false,
    visibleTextIncluded: false,
    promptIncluded: false,
    rawResponseIncluded: false,
    apiKeyIncluded: false,
    urlWithKeyIncluded: false
  };
  const runId = normSgfTraceRunId(src.runId);
  if (runId) record.runId = runId;
  return record;
}

function appendSgfVisibleCopyPrepareTrace(input, options) {
  try {
    const src = input && typeof input === 'object' ? input : {};
    const opts = options && typeof options === 'object' ? options : {};
    const ctx = opts.ctx && typeof opts.ctx === 'object'
      ? opts.ctx
      : (src.ctx && typeof src.ctx === 'object' ? src.ctx : null);
    const traceCtx = ctx && ctx.localStructuredTrace && typeof ctx.localStructuredTrace === 'object'
      ? ctx.localStructuredTrace
      : {};

    const isTraceEnabled = typeof opts.isTraceEnabled === 'function'
      ? opts.isTraceEnabled
      : localStructuredTrace.isLocalStructuredTraceEnabled;
    const mode = opts.mode != null ? opts.mode : (traceCtx.mode != null ? traceCtx.mode : null);
    if (!isTraceEnabled({ mode })) {
      return { ok: true, written: false, reason: 'trace_disabled' };
    }

    const projectHash = typeof opts.projectHash === 'function'
      ? opts.projectHash
      : sgfVisibleFinalization.projectSgfVisibleFinalizationTrace;
    const appendJsonl = typeof opts.appendJsonl === 'function'
      ? opts.appendJsonl
      : ds.appendJsonl;

    // The drafted copy (if any) is hashed here and immediately discarded; only its hash/length reach
    // the record. The copy text itself is never placed into any allowlisted field.
    const preparedCopy = typeof src.preparedCopy === 'string' && src.preparedCopy.trim()
      ? src.preparedCopy
      : null;
    let projection = null;
    try {
      projection = projectHash({ visibleText: preparedCopy });
    } catch (_projErr) {
      projection = null;
    }

    const record = buildSgfVisibleCopyPrepareTraceRecord({
      createdAtUtc: opts.createdAtUtc || new Date().toISOString(),
      runId: opts.runId != null
        ? opts.runId
        : (traceCtx.runId != null ? traceCtx.runId : (process.env.VERA_LOCAL_STRUCTURED_TRACE_RUN_ID || null)),
      copyMode: src.copyMode,
      providerMode: src.providerMode,
      gistMode: src.gistMode,
      family: src.family,
      direction: src.direction,
      reason: src.reason,
      copyClass: src.copyClass,
      requiresClarification: src.requiresClarification === true,
      liveClientOutcome: src.liveClientOutcome,
      llmStatus: src.llmStatus,
      validatorResult: src.validatorResult,
      copyTextHash10: projection ? projection.copyTextHash10 : null,
      copyTextLength: projection ? projection.copyTextLength : 0
    });

    const outputPath = opts.outputPath
      || path.join(
        opts.rootDir || traceCtx.rootDir || (ctx && ctx.rootDir) || process.cwd(),
        SGF_VISIBLE_COPY_PREPARE_TRACE_RELATIVE_PATH[0],
        SGF_VISIBLE_COPY_PREPARE_TRACE_RELATIVE_PATH[1],
        SGF_VISIBLE_COPY_PREPARE_TRACE_RELATIVE_PATH[2]
      );
    appendJsonl(outputPath, record);
    return { ok: true, written: true, outputPath };
  } catch (_err) {
    return { ok: false, written: false, reason: 'observability_error' };
  }
}
// === END V0.7 sgf-visible-copy prepare-point observability appender ===

function buildUniversalSemanticFinalizationInput(args) {
  const source = args && typeof args === 'object' ? args : {};
  const candidateResponse = source.candidateResponse && typeof source.candidateResponse === 'object'
    ? source.candidateResponse
    : null;
  const currentRoute = normalizeTextValue(source.currentRoute)
    || (source.effectiveRoute && source.effectiveRoute.intent)
    || (candidateResponse && candidateResponse.route && candidateResponse.route.intent)
    || (candidateResponse && candidateResponse.intent)
    || null;
  const canonicalMutationKind = source.canonicalMutationKind || (
    candidateResponse ? inferTraceCanonicalMutationKind(candidateResponse) : 'none'
  );
  const pendingMutationKind = source.pendingMutationKind || 'none';
  const pendingState = buildPendingStateForUniversalSemanticFinalization(source.state);
  const input = {
    mode: resolveUniversalSemanticFinalizationMode(source.ctx),
    ctx: source.ctx || null,
    state: source.state || null,
    provider: source.ctx && source.ctx.provider || null,
    messageType: source.ctx && source.ctx.messageType || null,
    effectiveRoute: source.effectiveRoute || null,
    cortexArbiterResult: source.cortexArbiterResult || null,
    candidateResponse,
    semanticRuntime: source.semanticRuntime || null,
    semanticCapabilitySummary: source.semanticRuntime && source.semanticRuntime.semanticCapabilitySummary || null,
    safetyBoundarySummary: source.safetyBoundarySummary
      || (source.semanticRuntime && source.semanticRuntime.safetyBoundarySummary) || null,
    reportTarget: source.reportTarget || (
      source.reportPromotionResult && source.reportPromotionResult.reportTarget || null
    ),
    reportCandidate: source.reportCandidate || getReportCandidateFromRuntime(source.semanticRuntime || null),
    reportPromotionResult: source.reportPromotionResult || null,
    canonicalMutationKind,
    pendingMutationKind,
    writePolicy: source.writePolicy || (
      candidateResponse && candidateResponse.result && (
        candidateResponse.result.writePolicy || candidateResponse.result.write_policy
      ) || null
    ),
    pendingState,
    activeQuestionState: buildActiveQuestionStateForUniversalSemanticFinalization(source.state),
    currentOwner: source.currentOwner || (
      candidateResponse ? resolveFinalResponseSourceValue(candidateResponse) : null
    ),
    currentRoute,
    currentResponseSource: source.currentResponseSource || (
      candidateResponse ? resolveFinalResponseSourceValue(candidateResponse) : null
    )
  };
  input.reportQualityFailClosedEvidence = source.reportQualityFailClosedEvidence
    || buildReportQualityFailClosedEvidenceForUniversalSemanticFinalization(input);
  const sgfVisibleFinalizationCandidate = maybeBuildSgfVisibleFinalizationCandidate(input, source);
  if (sgfVisibleFinalizationCandidate) input.sgfVisibleFinalizationCandidate = sgfVisibleFinalizationCandidate;
  const semanticConversationBoundary = maybeBuildSemanticConversationBoundary(source);
  if (semanticConversationBoundary) input.semanticConversationBoundary = semanticConversationBoundary;
  return input;
}

// V0.7 Semantic Boundary Contract (source-test, structural): build a bounded, enum-only conversation
// boundary from the ALREADY-VALIDATED capability runtime and attach it to the USFG input as an inert
// pass-through. It carries NO raw text / gist; nothing in the current hot path reads it, so USFG
// output stays byte-identical. Returns null (no attach) whenever no validated capability decision is
// present or the derived boundary fails its own validator. Never throws into the caller.
function maybeBuildSemanticConversationBoundary(source) {
  try {
    const src = source && typeof source === 'object' ? source : {};
    return semanticConversationBoundaryProjection.deriveSemanticConversationBoundaryFromSemanticRuntime(
      src.semanticRuntime || null
    );
  } catch (_err) {
    return null;
  }
}

function maybeApplyUniversalSemanticFinalizationToCandidate(ctx, state, args) {
  const input = buildUniversalSemanticFinalizationInput(Object.assign({}, args || {}, {
    ctx,
    state
  }));
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'usfg_opportunity_check',
    currentRoute: input.currentRoute || null,
    effectiveRoute: input.effectiveRoute && input.effectiveRoute.intent || null,
    currentOwner: input.currentOwner || null,
    owner: 'semantic_finalization_gate',
    reportTarget: input.reportTarget || null,
    writePolicy: input.writePolicy || null,
    canonicalMutationKind: input.canonicalMutationKind || null
  }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(input.semanticRuntime)));
  const decision = universalSemanticFinalization.maybeApplyUniversalSemanticFinalization(input);
  if (decision && decision.noApplyReason === 'safety_boundary_owner_precedence') {
    const safetySummary = input.safetyBoundarySummary && typeof input.safetyBoundarySummary === 'object'
      ? input.safetyBoundarySummary
      : {};
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'usfg_safety_policy_selected',
      currentRoute: input.currentRoute || null,
      effectiveRoute: input.effectiveRoute && input.effectiveRoute.intent || null,
      currentOwner: input.currentOwner || null,
      owner: 'semantic_finalization_gate',
      reason: 'safety_boundary_owner_precedence',
      safetyBoundary: safetySummary.safetyBoundary || null,
      safetyBoundaryProvenance: safetySummary.safetyBoundaryProvenance || null,
      responsePolicy: safetySummary.responsePolicy || null,
      applied: false
    }, buildOwnerOrderingStateFlags(state)));
    appendLocalStructuredTrace(ctx, 'usfg_safety_policy_selected', {
      provider: ctx.provider,
      messageType: ctx.messageType,
      route: input.currentRoute || null,
      reason: 'safety_boundary_owner_precedence',
      safetyBoundary: safetySummary.safetyBoundary || null,
      safetyBoundaryProvenance: safetySummary.safetyBoundaryProvenance || null,
      responsePolicy: safetySummary.responsePolicy || null,
      applied: false
    });
  }
  emitOwnerOrderingTrace(ctx, {
    checkpoint: 'usfg_result',
    currentRoute: input.currentRoute || null,
    effectiveRoute: input.effectiveRoute && input.effectiveRoute.intent || null,
    currentOwner: input.currentOwner || null,
    owner: 'semantic_finalization_gate',
    applied: decision && decision.applied === true,
    wouldApply: decision && decision.wouldApply === true,
    usfgPolicyReason: decision && (decision.policyReason || decision.reason) || null,
    usfgNoApplyReason: decision && decision.noApplyReason || null,
    finalRoute: decision && decision.finalRoute || null,
    writePolicy: input.writePolicy || null,
    canonicalMutationKind: input.canonicalMutationKind || null
  });
  if (input.mode !== universalSemanticFinalization.MODE_OFF) {
    appendUniversalSemanticFinalizationTrace(ctx, input, decision);
  }
  return decision;
}

// RP-13: Source/test-only gated promote delegation. Default-off (VERA_RP_REPORT_PROMOTION_MODE).
// Returns a finalized, report-coherent response ONLY when the gate is `promote` AND the new
// report_promotion_delegation module authorizes promotion for a fallback-routed, semantically
// validated report_generation message that has data. Returns null in every other case (gate
// off / shadow_decision / unknown, non-fallback route, missing runtime, no-data, etc.) so the
// legacy dispatch path stays byte-identical. Promote authority lives ONLY in the delegation
// module — this seam never sets promoteNow itself, and never finalizes with fallback metadata.
function maybeApplyReportPromotionDelegation(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation,
  preProjectionSemanticCapabilityRuntime,
  pendingReply,
  reportPromotionCapture
) {
  // Cheapest short-circuit first: when the gate is not `promote`, touch nothing.
  const promotionMode = reportPromotionDelegation.getReportPromotionDelegationMode(
    ctx && ctx.reportPromotionMode != null ? ctx.reportPromotionMode : process.env
  );
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_opportunity_check',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode
  }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
  if (promotionMode !== reportPromotionDelegation.MODE_PROMOTE) {
    emitOwnerOrderingTrace(ctx, {
      checkpoint: 'rp13_delegation_result',
      currentRoute: effectiveRoute && effectiveRoute.intent || null,
      effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'promotion_mode_not_promote'
    });
    return null;
  }

  // RP-13 positive promotion is fallback-only. This guard is NOT relaxed by LT-3C.0: the CORTEX
  // arbiter pre-finalization sibling reaches the shared core below through its own gate-scoped
  // entry with a synthetic fallback route, never by loosening this fallback-only check.
  if (!effectiveRoute) {
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_opportunity_blocked_non_fallback',
      currentRoute: null,
      effectiveRoute: null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'legacy_route_not_fallback'
    }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
    return null;
  }
  if (effectiveRoute.intent !== 'fallback') {
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_opportunity_blocked_non_fallback',
      currentRoute: effectiveRoute && effectiveRoute.intent || null,
      effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'legacy_route_not_fallback'
    }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
    if (effectiveRoute.intent !== 'fallback') return null;
  }

  return applyValidatedReportPromotionFromRuntime(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    preProjectionSemanticCapabilityRuntime,
    pendingReply,
    reportPromotionCapture
  );
}

// LT-3C.0: shared strict promotion core. Reached only after the caller has enforced gate=promote AND
// supplied a fallback-intent delegation route — the fallback dispatch path passes the real fallback
// route; the CORTEX arbiter pre-finalization sibling passes a synthetic fallback route for the
// no-write takeover it already owns. Promote authority stays solely in report_promotion_delegation:
// this core never sets promoteNow itself, runs the delegation module's full validated-evidence +
// data-present guard chain, and finalizes report metadata (never fallback metadata).
function applyValidatedReportPromotionFromRuntime(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation,
  preProjectionSemanticCapabilityRuntime,
  pendingReply,
  reportPromotionCapture
) {
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_delegation_start',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode: reportPromotionDelegation.MODE_PROMOTE
  }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));

  // Fail closed when the validated semantic capability runtime is absent (sync processMessage path).
  if (!preProjectionSemanticCapabilityRuntime
    || typeof preProjectionSemanticCapabilityRuntime !== 'object'
    || preProjectionSemanticCapabilityRuntime.evaluated !== true) {
    setReportPromotionCapture(
      reportPromotionCapture,
      buildReportPromotionNotEvaluatedForUniversalSemanticFinalization(
        'missing_pre_projection_semantic_runtime',
        preProjectionSemanticCapabilityRuntime
      )
    );
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_delegation_result',
      currentRoute: effectiveRoute && effectiveRoute.intent || null,
      effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode: reportPromotionDelegation.MODE_PROMOTE,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'missing_pre_projection_semantic_runtime'
    }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
    return null;
  }

  const semanticCapabilitySummary = preProjectionSemanticCapabilityRuntime.semanticCapabilitySummary;
  if (!semanticCapabilitySummary || typeof semanticCapabilitySummary !== 'object') {
    setReportPromotionCapture(
      reportPromotionCapture,
      buildReportPromotionNotEvaluatedForUniversalSemanticFinalization(
        'missing_semantic_capability_summary',
        preProjectionSemanticCapabilityRuntime
      )
    );
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_delegation_result',
      currentRoute: effectiveRoute && effectiveRoute.intent || null,
      effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode: reportPromotionDelegation.MODE_PROMOTE,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'missing_semantic_capability_summary'
    }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
    return null;
  }

  const delegationInput = {
    mode: reportPromotionDelegation.MODE_PROMOTE,
    semanticDecision: semanticCapabilitySummary,
    semanticCapabilitySummary: semanticCapabilitySummary,
    context: { rootDir: ctx.rootDir, userId: ctx.userId, dateStr: ctx.dateStr },
    legacyResponse: { intent: 'fallback', route: effectiveRoute, mutationAlreadyApplied: false },
    preProjectionSemanticCapabilityRuntime: preProjectionSemanticCapabilityRuntime
  };
  const delegationDeps = {
    buildDailyReport: reports.buildDailyReport,
    dailyReportMarkdown: reports.dailyReportMarkdown,
    buildWeeklyReport: reports.buildWeeklyReport,
    weeklyReportMarkdown: reports.weeklyReportMarkdown,
    renderDailyResponse: responses.reportDaily,
    renderWeeklyResponse: responses.reportWeekly
  };

  appendLocalStructuredTrace(ctx, 'rp13_delegation_start', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: effectiveRoute && effectiveRoute.intent || null,
    reportPromotionMode: reportPromotionDelegation.MODE_PROMOTE,
    reportTarget: reportPromotionDelegation.resolveSafeReportTarget({
      preProjectionSemanticCapabilityRuntime
    }).reportTarget,
    capabilityToken: semanticCapabilitySummary.capabilityToken || null,
    hasSemanticCapabilitySummary: true,
    hasReportCandidate: !!(
      preProjectionSemanticCapabilityRuntime.event
      && preProjectionSemanticCapabilityRuntime.event.semanticCandidates
      && preProjectionSemanticCapabilityRuntime.event.semanticCandidates.reportCandidate
    )
  });

  let delegation;
  try {
    delegation = reportPromotionDelegation.evaluateReportPromotionDelegation(
      delegationInput,
      delegationDeps,
      {}
    );
  } catch (_err) {
    setReportPromotionCapture(
      reportPromotionCapture,
      buildReportPromotionNotEvaluatedForUniversalSemanticFinalization(
        'delegation_unexpected_error',
        preProjectionSemanticCapabilityRuntime
      )
    );
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_delegation_result',
      currentRoute: effectiveRoute && effectiveRoute.intent || null,
      effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode: reportPromotionDelegation.MODE_PROMOTE,
      evaluated: false,
      promoteNow: false,
      rp13NoopReason: 'delegation_unexpected_error'
    }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
    return null;
  }
  setReportPromotionCapture(
    reportPromotionCapture,
    buildReportPromotionResultForUniversalSemanticFinalization(
      delegation,
      preProjectionSemanticCapabilityRuntime
    )
  );
  const delegationEvidence = reportPromotionDelegation.buildReportPromotionDelegationEvidence(
    delegation,
    { nowIso: ctx.tsIso }
  );
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_delegation_result',
    currentRoute: effectiveRoute && effectiveRoute.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode: reportPromotionDelegation.MODE_PROMOTE,
    evaluated: delegation && delegation.evaluated === true,
    delegationEvaluated: delegation && delegation.evaluated === true,
    promoteNow: delegation && delegation.promoteNow === true,
    rp13Reason: delegation && delegation.reason || null,
    reportTarget: delegation && delegation.reportTarget || null,
    writePolicy: delegation && delegation.writePolicy || null,
    dataPresent: delegation && delegation.dataPresent === true,
    metadataCoherent: delegation && delegation.metadataCoherent === true
  }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
  appendLocalStructuredTrace(ctx, 'rp13_delegation_result', Object.assign({
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: effectiveRoute && effectiveRoute.intent || null
  }, delegationEvidence));
  if (!delegation || delegation.promoteNow !== true || typeof delegation.responseText !== 'string') {
    return null;
  }

  appendLocalStructuredTrace(ctx, 'deterministic_report_renderer_result', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    responseOwner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    reportTarget: delegation.reportTarget,
    finalRoute: delegation.reportTarget === 'weekly' ? 'weekly_report' : 'report',
    responseText: delegation.responseText
  });

  // Build a report-coherent response object: reuse the deterministic report object and renderer
  // output, and carry report/weekly_report route metadata so the promoted response is finalized
  // exactly like an explicit report route — never with fallback metadata.
  const promotedIntent = delegation.reportTarget === 'weekly' ? 'weekly_report' : 'report';
  const promotedRoute = {
    intent: promotedIntent,
    entities: {},
    confidence: 1,
    source: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    reportPromotion: {
      applied: true,
      reportTarget: delegation.reportTarget,
      reportTargetProvenance: delegation.reportTargetProvenance,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER
    }
  };

  const response = maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: promotedIntent,
    responseText: delegation.responseText,
    route: promotedRoute,
    result: delegation.promotedResult,
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);
  const finalizedResponse = finalizeObservedProcessResponse(ctx, state, response, {
    route: promotedRoute,
    semantic: null,
    pendingReply: pendingReply || null,
    precomputedSemanticCapabilityRuntime: preProjectionSemanticCapabilityRuntime
  });
  return maybeAttachS6FrontControllerMetadata(
    o,
    finalizedResponse,
    evaluateS6FrontControllerRuntime(
      ctx,
      state,
      promotedRoute,
      semanticOwnerRuntimeObservation,
      finalizedResponse,
      o
    )
  );
}

// UX-A2: route set for the pre-conversation structured-candidate RP-13 opportunity sibling. These are
// the no-write conversation/lifestyle effective routes that would otherwise finalize conversationally.
// Safety-boundary routes (boundary_*), photo/media context routes, and write routes are deliberately
// EXCLUDED so the sibling never preempts a protected owner; fallback stays owned by the dispatch seam.
const RP13_STRUCTURED_CANDIDATE_CONVERSATION_LIFESTYLE_ROUTES = new Set([
  'conversation_hunger',
  'conversation_craving',
  'conversation_meal_indecision',
  'conversation_diet_guilt_or_recovery',
  'conversation_low_energy',
  'conversation_morale_light',
  'conversation_general_chat',
  'conversation_lifestyle_general'
]);

// UX-A2: only this validated provenance token may seed a structured report-candidate promotion. Raw
// text / phrase / route-only inference is never accepted as report-target truth.
const STRUCTURED_REPORT_CANDIDATE_SAFE_PROVENANCE = 'validated_semantic_projection';

// UX-A2: deterministic strict gate. Returns a traceable block reason string when the validated
// structured report candidate must NOT be offered to RP-13 from a conversation/lifestyle route, or null
// when every structured gate passes. Protected owner precedence (active pending / active question) is
// checked first; then validated semantic evidence (runtime evaluated, report_generation capability,
// present validated-projection candidate, explicit daily/weekly safe target). No raw text is read here.
function resolveStructuredReportCandidateOpportunityBlockReason(runtimeSummary, stateFlags) {
  const flags = stateFlags && typeof stateFlags === 'object' ? stateFlags : {};
  const summary = runtimeSummary && typeof runtimeSummary === 'object' ? runtimeSummary : {};
  if (flags.activePending === true) return 'active_pending';
  if (flags.activeQuestion === true) return 'active_question';
  if (summary.evaluated !== true) return 'missing_pre_projection_semantic_runtime';
  if (summary.capabilityToken !== 'report_generation') return 'capability_not_report_generation';
  if (summary.hasReportCandidate !== true) return 'missing_report_candidate';
  if (summary.reportCandidateProvenance !== STRUCTURED_REPORT_CANDIDATE_SAFE_PROVENANCE) {
    return 'unsafe_report_candidate_provenance';
  }
  if (summary.reportTarget !== 'daily' && summary.reportTarget !== 'weekly') {
    return 'unsafe_or_unknown_report_target';
  }
  return null;
}

// UX-A2 (Design A): pre-conversation RP-13 structured-candidate opportunity sibling. Default-inert
// unless the existing RP-13 promotion gate (VERA_RP_REPORT_PROMOTION_MODE=promote) is enabled.
//
// Diagnosed gap: a validated daily/weekly report candidate can land on a no-write conversation/lifestyle
// effective route. The fallback-only dispatch seam above correctly blocks that non-fallback route with
// legacy_route_not_fallback, so without this sibling the validated candidate is never offered to RP-13
// and the message finalizes conversationally (canonical mutation none).
//
// This sibling does NOT weaken the fallback-only dispatch guard. Exactly like the CORTEX arbiter
// pre-finalization sibling, it constructs a SYNTHETIC fallback opportunity context ONLY after strict
// structured gates pass, then routes it through the shared strict promotion core
// (applyValidatedReportPromotionFromRuntime). report_promotion_delegation remains the SOLE promote
// authority: this seam never sets promoteNow itself, never infers the report target from raw text, and
// never fabricates a report (no-data / non-report / unknown-target still fail closed inside the core).
function maybeApplyStructuredReportCandidatePromotionBeforeConversationFinalization(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation,
  preProjectionSemanticCapabilityRuntime,
  pendingReply,
  reportPromotionCapture
) {
  // Cheapest short-circuit first: when the gate is not `promote`, this sibling is fully inert and the
  // conversation/lifestyle route finalizes byte-identically to legacy behavior (no trace, no work).
  const promotionMode = reportPromotionDelegation.getReportPromotionDelegationMode(
    ctx && ctx.reportPromotionMode != null ? ctx.reportPromotionMode : process.env
  );
  if (promotionMode !== reportPromotionDelegation.MODE_PROMOTE) return null;

  // Scope guard: only no-write conversation/lifestyle routes are eligible. Write routes, safety-boundary
  // routes, photo/media routes, and fallback (owned by the dispatch seam) are out of scope and silent.
  if (!effectiveRoute
    || typeof effectiveRoute.intent !== 'string'
    || !RP13_STRUCTURED_CANDIDATE_CONVERSATION_LIFESTYLE_ROUTES.has(effectiveRoute.intent)) {
    return null;
  }

  const routeIntent = effectiveRoute.intent;
  const runtimeSummary = buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime);
  const stateFlags = buildOwnerOrderingStateFlags(state);
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_structured_candidate_opportunity_check',
    currentRoute: routeIntent,
    effectiveRoute: routeIntent,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode
  }, stateFlags, runtimeSummary));

  const blockReason = resolveStructuredReportCandidateOpportunityBlockReason(runtimeSummary, stateFlags);
  if (blockReason) {
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_structured_candidate_opportunity_blocked',
      currentRoute: routeIntent,
      effectiveRoute: routeIntent,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode,
      reason: blockReason
    }, stateFlags, runtimeSummary));
    return null;
  }

  // All structured gates passed. Offer the validated candidate to RP-13 through a synthetic fallback
  // opportunity context; the shared core runs the delegation module's full validated-evidence +
  // data-present guard chain and emits its own rp13_delegation_start / rp13_delegation_result trace.
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_structured_candidate_delegation_start',
    currentRoute: routeIntent,
    effectiveRoute: routeIntent,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode
  }, stateFlags, runtimeSummary));

  const syntheticFallbackOpportunityRoute = {
    intent: 'fallback',
    entities: {},
    confidence: 0.1,
    source: 'uxa2_structured_candidate_pre_conversation'
  };
  const promotedResponse = applyValidatedReportPromotionFromRuntime(
    ctx,
    o,
    state,
    syntheticFallbackOpportunityRoute,
    semanticOwnerRuntimeObservation,
    preProjectionSemanticCapabilityRuntime,
    pendingReply,
    reportPromotionCapture
  );

  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_structured_candidate_delegation_result',
    currentRoute: routeIntent,
    effectiveRoute: routeIntent,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode,
    promoteNow: !!promotedResponse
  }, stateFlags, runtimeSummary));

  if (promotedResponse) {
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'rp13_structured_candidate_promoted',
      currentRoute: routeIntent,
      effectiveRoute: routeIntent,
      owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
      promotionMode,
      promoteNow: !!promotedResponse,
      finalRoute: promotedResponse.intent || null
    }, stateFlags, runtimeSummary));
    return promotedResponse;
  }

  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'rp13_structured_candidate_noop',
    currentRoute: routeIntent,
    effectiveRoute: routeIntent,
    owner: reportPromotionDelegation.NEW_RESPONSE_OWNER,
    promotionMode,
    promoteNow: false,
    reason: 'delegation_did_not_promote'
  }, stateFlags, runtimeSummary));
  return null;
}

function dispatchResolvedRoute(ctx, o, profileSemanticResult, state, route, preProjectionSemanticCapabilityRuntime) {
  if (!MEAL_DOMAIN_INTENTS.has(route.intent) && !PROFILE_SEMANTIC_BLOCKED_INTENTS.has(route.intent)) {
    const handledProfileMessage = handleProfileSemanticResult(
      ctx,
      profileSemanticResult,
      state.resolvedProfileSemanticMode
    );
    if (handledProfileMessage) {
      maybeRecordLangsmithCheckpoint(ctx, 'dispatch_summary', buildLangsmithRouteSummary(route, 'profile_semantic_short_circuit'));
      const runtimeShadowResponse = maybeAttachRuntimeShadowMetadata(
        o,
        handledProfileMessage,
        evaluateCentralSemanticOwnerRuntime(ctx, state, route)
      );
      const finalProfileResponse = maybeAttachS6FrontControllerMetadata(
        o,
        runtimeShadowResponse,
        evaluateS6FrontControllerRuntime(ctx, state, route, null, runtimeShadowResponse, o)
      );
      maybeRecordLangsmithCheckpoint(ctx, 'mutation_summary', buildLangsmithFinalSummary(ctx, finalProfileResponse, {
        route,
        routeSource: 'profile_semantic_short_circuit'
      }));
      maybeFinalizeLangsmithTrace(ctx, buildLangsmithFinalSummary(ctx, finalProfileResponse, {
        route,
        routeSource: 'profile_semantic_short_circuit'
      }));
      return finalProfileResponse;
    }
  }

  let effectiveRoute = route;
  if (route.intent === 'fallback' && canUseTextSemanticRouting(ctx)) {
    const semanticOwnerSocialRepairRoute = resolveSemanticOwnerSocialRepairRoute(ctx, state, route);
    if (semanticOwnerSocialRepairRoute) {
      effectiveRoute = semanticOwnerSocialRepairRoute;
    }
  }
  if (effectiveRoute.intent === 'fallback' && canUseTextSemanticRouting(ctx)) {
    const conversationalRoute = conversational.toRoute(
      conversational.classifyConversationalFallback(ctx.inputText)
    );
    if (conversationalRoute) {
      effectiveRoute = conversationalRoute;
    }
  }
  const semanticOwnerRuntimeObservation = evaluateCentralSemanticOwnerRuntime(ctx, state, effectiveRoute);
  maybeRecordLangsmithCheckpoint(ctx, 'effective_route_summary', buildLangsmithRouteSummary(
    effectiveRoute,
    effectiveRoute === route ? 'legacy_dispatch' : 'route_promotion'
  ));
  appendLocalStructuredTrace(ctx, 'effective_route_resolved', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: route && route.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    intent: effectiveRoute && effectiveRoute.intent || null
  });
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'effective_route_candidate',
    currentRoute: route && route.intent || null,
    route: route && route.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: effectiveRoute === route ? 'legacy_dispatch' : 'route_promotion'
  }, buildOwnerOrderingStateFlags(state)));
  const unrelatedPendingReply = canUseTextSemanticRouting(ctx)
    ? pendingReplyUnderstanding.classifyPendingReply(ctx.inputText)
    : null;
  const lifecycleConversationDeferral = resolveMealLifecycleConversationDeferral(
    state,
    effectiveRoute,
    unrelatedPendingReply
  );

  if (lifecycleConversationDeferral) {
    const response = maybeAttachRuntimeShadowMetadata(o, {
      ok: true,
      userId: ctx.userId,
      intent: effectiveRoute.intent,
      responseText: responses.mealLifecycleUnrelatedReminder(lifecycleConversationDeferral),
      route: effectiveRoute,
      result: {
        handled: 'meal_lifecycle_unrelated_deferral',
        canonicalWriteAllowed: false,
        noPendingCreation: true,
        noPendingResolution: true,
        classification: effectiveRoute.entities && effectiveRoute.entities.conversational
          ? effectiveRoute.entities.conversational.tags
          : []
      },
      sourceMetadata: buildMessageSourceMetadata(ctx)
    }, semanticOwnerRuntimeObservation);
    const finalizedResponse = finalizeObservedProcessResponse(ctx, state, response, {
      route: effectiveRoute,
      semantic: effectiveRoute.semanticResult || null,
      pendingReply: unrelatedPendingReply
    });
    return maybeAttachS6FrontControllerMetadata(
      o,
      finalizedResponse,
      evaluateS6FrontControllerRuntime(
        ctx,
        state,
        effectiveRoute,
        semanticOwnerRuntimeObservation,
        finalizedResponse,
        o
      )
    );
  }

  const s6NoWriteTakeoverResponse = maybeApplyS6NoWriteTakeover(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation
  );
  if (s6NoWriteTakeoverResponse) {
    const finalizedResponse = finalizeObservedProcessResponse(ctx, state, s6NoWriteTakeoverResponse, {
      route: effectiveRoute,
      semantic: effectiveRoute.semanticResult || null,
      pendingReply: unrelatedPendingReply
    });
    const s6TakeoverObservation = evaluateS6FrontControllerRuntime(
      ctx,
      state,
      effectiveRoute,
      semanticOwnerRuntimeObservation,
      finalizedResponse,
      o
    );
    semanticFrontController.markNoWriteTakeoverApplied(s6TakeoverObservation, 'bounded_reply');
    return maybeAttachS6FrontControllerMetadata(
      o,
      finalizedResponse,
      s6TakeoverObservation
    );
  }

  const adaptiveConversationReplyOwnershipResponse = maybeApplyAdaptiveConversationReplyOwnership(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation
  );
  if (adaptiveConversationReplyOwnershipResponse) {
    const finalizedResponse = finalizeObservedProcessResponse(ctx, state, adaptiveConversationReplyOwnershipResponse, {
      route: effectiveRoute,
      semantic: effectiveRoute.semanticResult || null,
      pendingReply: unrelatedPendingReply
    });
    const adaptiveConversationObservation = evaluateS6FrontControllerRuntime(
      ctx,
      state,
      effectiveRoute,
      semanticOwnerRuntimeObservation,
      finalizedResponse,
      o
    );
    semanticFrontController.markAdaptiveConversationReplyOwnershipApplied(
      adaptiveConversationObservation,
      'reply_ownership_applied'
    );
    return maybeAttachS6FrontControllerMetadata(
      o,
      finalizedResponse,
      adaptiveConversationObservation
    );
  }

  // UX-A2S: deterministic no-write safety-boundary owner. Runs AFTER the protected lifecycle / S6 /
  // adaptive owners have declined and BEFORE report-promotion delegation and the generic fallback can
  // finalize, so validated structured safety evidence takes a bounded no-write safety response instead
  // of the legacy generic fallback. Default-inert unless the V0.6 finalization gate is prototype_takeover.
  // It never promotes reports, never writes canonical/pending/profile/auth/memory state, and preserves
  // active pending / active question (interrupt visible response only).
  const safetyBoundaryOwnerResponse = maybeApplySafetyBoundaryOwnerBeforeFallbackFinalization(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    preProjectionSemanticCapabilityRuntime,
    unrelatedPendingReply
  );
  if (safetyBoundaryOwnerResponse) {
    return safetyBoundaryOwnerResponse;
  }

  const reportPromotionCapture = {};
  const reportPromotionDelegatedResponse = maybeApplyReportPromotionDelegation(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    preProjectionSemanticCapabilityRuntime,
    unrelatedPendingReply,
    reportPromotionCapture
  );
  if (reportPromotionDelegatedResponse) {
    return reportPromotionDelegatedResponse;
  }

  // UX-A2 (Design A): pre-conversation RP-13 structured-candidate opportunity sibling. Runs AFTER the
  // fallback-only dispatch seam above (whose legacy_route_not_fallback guard stays intact) and BEFORE
  // the conversation/lifestyle switch finalizes. Default-inert unless the RP-13 promotion gate is on.
  const structuredReportCandidatePromotion = maybeApplyStructuredReportCandidatePromotionBeforeConversationFinalization(
    ctx,
    o,
    state,
    effectiveRoute,
    semanticOwnerRuntimeObservation,
    preProjectionSemanticCapabilityRuntime,
    unrelatedPendingReply,
    reportPromotionCapture
  );
  if (structuredReportCandidatePromotion) {
    return structuredReportCandidatePromotion;
  }

  let responseText = '';
  let result = { ok: true };
  let finalResponseRoute = effectiveRoute;
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'dispatch_switch_selected',
    currentRoute: route && route.intent || null,
    route: route && route.intent || null,
    effectiveRoute: effectiveRoute && effectiveRoute.intent || null,
    owner: 'legacy_dispatch_switch'
  }, buildOwnerOrderingStateFlags(state), buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
  try {
    switch (effectiveRoute.intent) {
      case 'optout': {
        ctx.prefs.optOut = true;
        profile.savePreferences(ctx.rootDir, ctx.userId, ctx.prefs);
        responseText = responses.optoutConfirmed();
        break;
      }
      case 'invite_code': {
        responseText = `VERA: davet kodu alindi (${route.entities.code}). Profilin zaten bagli.`;
        break;
      }
      case 'sleep_start': {
        const r = sleep.startSleep(ctx.rootDir, ctx.userId, { timestamp: ctx.tsIso });
        responseText = r.ok ? responses.sleepStartOk() : responses.sleepStartAlreadyOpen();
        result = r;
        break;
      }
      case 'sleep_end': {
        const r = sleep.endSleep(ctx.rootDir, ctx.userId, {
          timestamp: ctx.tsIso,
          targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
          thresholds: ctx.defaults.thresholds
        });
        responseText = r.ok ? responses.sleepEndOk(r.entry.durationMinutes) : responses.sleepEndNoOpen();
        result = r;
        break;
      }
      case 'weight_log': {
        const e = weight.recordWeight(ctx.rootDir, ctx.userId, route.entities.weightKg, {
          timestamp: ctx.tsIso,
          dateStr: ctx.dateStr,
          targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
          thresholds: ctx.defaults.thresholds
        });
        const goalsObj = ctx.goals;
        goalsObj.currentWeightKg = e.weightKg;
        if (goalsObj.startWeightKg == null) goalsObj.startWeightKg = e.weightKg;
        profile.saveGoals(ctx.rootDir, ctx.userId, goalsObj);
        responseText = responses.weightOk(e.weightKg);
        result = e;
        break;
      }
      case 'activity_log': {
        const e = activity.recordActivity(ctx.rootDir, ctx.userId, route.entities, {
          timestamp: ctx.tsIso,
          dateStr: ctx.dateStr,
          targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
          thresholds: ctx.defaults.thresholds,
          cfg: ctx.defaults
        });
        responseText = responses.activityOk(e);
        result = e;
        break;
      }
      case 'meal_log': {
        const parsed = route.entities.parsed;
        const mealSemanticResult = route.entities.mealSemantic || route.semanticResult || null;
        const mealClarificationParsed = buildMealClarificationParsedCandidate(
          route,
          parsed,
          mealSemanticResult,
          state.resolvedMealSemanticMode
        );
        const bindingContext = route.bindingContext || null;
        if (!mealSemantic.isTrustedMealWriteMode(state.resolvedMealSemanticMode)) {
          responseText = responses.mealSemanticModeRequired(
            (mealSemanticResult && mealSemanticResult.clarificationQuestion) || null
          );
          result = { handled: 'meal_semantic_mode_required', mode: state.resolvedMealSemanticMode };
          break;
        }
        if (bindingContext) {
          const activePendingMeal = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation'
          });
          if (activePendingMeal && parsed && mealSemanticResult) {
            pendingActions.updatePendingAction(ctx.rootDir, ctx.userId, activePendingMeal.pendingId, {
              mealDraft: buildPendingMealDraft(parsed, mealSemanticResult, state.resolvedMealSemanticMode),
              raw: {
                text: bindingContext.replayText,
                sourceMetadata: buildMessageSourceMetadata(ctx),
                semantic: mealSemanticResult
              }
            });
          }
          if (route.needsClarification || !parsed || !(mealSemanticResult && mealSemanticResult.writeReady)) {
            const followupQuestion = route.clarificationQuestion
              || (mealSemanticResult && mealSemanticResult.clarificationQuestion)
              || bindingContext.activeQuestion.questionText
              || null;
            const followupActiveQuestion = mealClarificationBridge.buildFollowupActiveQuestion(
              bindingContext.activeQuestion,
              followupQuestion
            );
            if (followupActiveQuestion) {
              setMealClarificationQuestion(ctx, followupActiveQuestion);
            }
            responseText = responses.mealClarification(followupQuestion);
            result = {
              handled: 'meal_clarification_bound',
              mode: state.resolvedMealSemanticMode,
              mealSemantic: mealSemanticResult
            };
            break;
          }
          if (activePendingMeal) {
            clearActiveQuestionIfPresent(ctx, 'resolved');
            if (!hasReliablePositiveMealEstimate(parsed, mealSemanticResult)) {
              responseText = responses.mealEstimateClarification();
              result = {
                handled: 'meal_clarification_bound_invalid_estimate_blocked',
                pendingId: activePendingMeal.pendingId,
                mealSemantic: mealSemanticResult,
                invalidEstimateGuard: true
              };
            } else {
              responseText = responses.mealPendingConfirmation(mealSemanticResult);
              result = {
                handled: 'meal_clarification_bound_pending_confirmation',
                pendingId: activePendingMeal.pendingId,
                mealSemantic: mealSemanticResult
              };
            }
            break;
          }
          clearActiveQuestionIfPresent(ctx, 'resolved');
        }
        const quantityClarificationCandidate = !!(mealClarificationParsed
          && mealSemanticResult
          && hasMealQuantityClarificationSignal(
            route,
            ctx.inputText || ctx.rawMessage,
            mealClarificationParsed,
            mealSemanticResult
          ));
        const controllerV3Mode = resolveMealClarificationControllerV3Mode(o);
        const controllerV3OwnsFirstTurnMealClarification = shouldV3OwnFirstTurnMealClarification(
          route,
          mealSemanticResult,
          controllerV3Mode,
          ctx.inputText || ctx.rawMessage,
          mealClarificationParsed
        );

        if (mealClarificationParsed && mealSemanticResult && canCreatePendingMealConfirmation(mealSemanticResult)) {
          const existingPendingMeal = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation'
          });
          if (existingPendingMeal) {
            pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
              pendingId: existingPendingMeal.pendingId,
              cancelledAt: ctx.tsIso
            });
          }
          const pendingAction = pendingActions.createPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation',
            provider: ctx.provider,
            providerUserId: ctx.providerUserId,
            idempotencyKey: ctx.providerDeliveryKeyHash || null,
            source: ctx.source,
            sourceMessageId: ctx.sourceMessageId || null,
            mediaId: ctx.mediaId || null,
            mediaItemId: ctx.mediaItemId || null,
            mealDraft: buildPendingMealDraft(mealClarificationParsed, mealSemanticResult, state.resolvedMealSemanticMode),
            raw: {
              text: ctx.inputText || ctx.rawMessage,
              sourceMetadata: buildMessageSourceMetadata(ctx),
              semantic: mealSemanticResult
            }
          });
          if (quantityClarificationCandidate) {
            const activeQuestion = openMealQuantityClarificationQuestion(
              ctx,
              mealClarificationParsed,
              mealSemanticResult,
              state.resolvedMealSemanticMode,
              {
                pendingId: pendingAction.pendingId,
                draftRef: pendingAction.pendingId,
                lifecycleId: `meal_lifecycle_${pendingAction.pendingId}`
              }
            );
            if (activeQuestion) {
              responseText = responses.mealClarification(activeQuestion.questionText);
              result = {
                handled: 'meal_quantity_clarification_pending_open',
                pendingId: pendingAction.pendingId,
                mealSemantic: mealSemanticResult
              };
              break;
            }
          }
          responseText = responses.mealPendingConfirmation(mealSemanticResult);
          result = {
            handled: 'meal_pending_confirmation_created',
            pendingId: pendingAction.pendingId,
            mealSemantic: mealSemanticResult
          };
          break;
        }
        if (controllerV3OwnsFirstTurnMealClarification) {
          const v3PendingAction = pendingActions.createPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation',
            provider: ctx.provider,
            providerUserId: ctx.providerUserId,
            idempotencyKey: ctx.providerDeliveryKeyHash || null,
            source: ctx.source,
            sourceMessageId: ctx.sourceMessageId || null,
            mediaId: ctx.mediaId || null,
            mediaItemId: ctx.mediaItemId || null,
            mealDraft: buildPendingMealDraft(mealClarificationParsed, mealSemanticResult, state.resolvedMealSemanticMode),
            raw: {
              text: ctx.inputText || ctx.rawMessage,
              sourceMetadata: buildMessageSourceMetadata(ctx),
              semantic: mealSemanticResult
            }
          });
          const activeQuestion = openMealQuantityClarificationQuestion(
            ctx,
            mealClarificationParsed,
            mealSemanticResult,
            state.resolvedMealSemanticMode,
            {
              pendingId: v3PendingAction.pendingId,
              draftRef: v3PendingAction.pendingId,
              lifecycleId: `meal_lifecycle_${v3PendingAction.pendingId}`
            }
          );
          if (activeQuestion) {
            responseText = responses.mealClarification(activeQuestion.questionText);
            result = {
              handled: 'meal_quantity_clarification_active_question_open',
              pendingId: v3PendingAction.pendingId,
              mealSemantic: mealSemanticResult
            };
            break;
          }
        }
        if (quantityClarificationCandidate && !controllerV3OwnsFirstTurnMealClarification) {
          const activeQuestion = openMealQuantityClarificationQuestion(
            ctx,
            mealClarificationParsed,
            mealSemanticResult,
            state.resolvedMealSemanticMode,
            {
              pendingId: null
            }
          );
          if (activeQuestion) {
            responseText = responses.mealClarification(activeQuestion.questionText);
            result = {
              handled: 'meal_quantity_clarification_active_question_open',
              pendingId: null,
              mealSemantic: mealSemanticResult
            };
            break;
          }
        }
        if (parsed
            && mealSemanticResult
            && !route.needsClarification
            && !mealSemanticResult.writeReady
            && !hasReliablePositiveMealEstimate(parsed, mealSemanticResult)) {
          responseText = responses.mealEstimateClarification();
          result = {
            handled: 'meal_pending_invalid_estimate_blocked',
            mode: state.resolvedMealSemanticMode,
            mealSemantic: mealSemanticResult,
            invalidEstimateGuard: true
          };
          break;
        }
        if (route.needsClarification || !parsed || !(mealSemanticResult && mealSemanticResult.writeReady)) {
          responseText = responses.mealClarification(
            route.clarificationQuestion
            || (mealSemanticResult && mealSemanticResult.clarificationQuestion)
            || null
          );
          result = {
            handled: 'meal_clarification',
            mode: state.resolvedMealSemanticMode,
            mealSemantic: mealSemanticResult
          };
          break;
        }
        if (!hasReliablePositiveMealEstimate(parsed, mealSemanticResult)) {
          responseText = responses.mealEstimateClarification();
          result = {
            handled: 'meal_direct_write_invalid_estimate_blocked',
            mode: state.resolvedMealSemanticMode,
            mealSemantic: mealSemanticResult,
            invalidEstimateGuard: true
          };
          break;
        }
        if (ctx.originalMessageType === 'audio') {
          const existingVoicePending = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation'
          });
          if (existingVoicePending) {
            pendingActions.cancelPendingAction(ctx.rootDir, ctx.userId, {
              pendingId: existingVoicePending.pendingId,
              cancelledAt: ctx.tsIso
            });
          }
          const voicePendingAction = pendingActions.createPendingAction(ctx.rootDir, ctx.userId, {
            type: 'meal_log_confirmation',
            provider: ctx.provider,
            providerUserId: ctx.providerUserId,
            idempotencyKey: ctx.providerDeliveryKeyHash || null,
            source: ctx.source,
            sourceMessageId: ctx.sourceMessageId || null,
            mediaId: ctx.mediaId || null,
            mediaItemId: ctx.mediaItemId || null,
            mealDraft: buildPendingMealDraft(parsed, mealSemanticResult, state.resolvedMealSemanticMode),
            raw: {
              text: ctx.inputText,
              sourceMetadata: buildMessageSourceMetadata(ctx),
              semantic: mealSemanticResult
            }
          });
          responseText = responses.mealPendingConfirmation(mealSemanticResult);
          result = {
            handled: 'voice_meal_pending_confirmation_created',
            pendingId: voicePendingAction.pendingId,
            mealSemantic: mealSemanticResult,
            originalMessageType: ctx.originalMessageType
          };
          break;
        }
        const r = meals.recordMeal(ctx.rootDir, ctx.userId, parsed, {
          idempotencyKey: ctx.providerDeliveryKeyHash || null,
          timestamp: ctx.tsIso,
          dateStr: ctx.dateStr,
          targetCaloriesKcal: ctx.goals.targetCaloriesKcal,
          thresholds: ctx.defaults.thresholds
        });
        responseText = responses.mealOk({
          summary: r.entry.summary || r.entry.rawText || null,
          totalKcal: r.entry.totalKcal,
          totalProteinG: r.entry.totalProteinG,
          dayTotalKcal: r.daily.totals.caloriesInKcal,
          dayTargetKcal: ctx.goals.targetCaloriesKcal,
          uncertain: r.entry.uncertain,
          largePortionWarning: !!r.entry.largePortionWarning
        });
        clearActiveQuestionIfPresent(ctx, 'resolved');
        result = r;
        break;
      }
      case 'nutrition_question': {
        const mealSemanticResult = route.semanticResult || route.entities.mealSemantic || {};
        const item = Array.isArray(mealSemanticResult.items) ? mealSemanticResult.items[0] : null;
        if (!item) {
          responseText = route.clarificationQuestion || responses.fallback();
          result = { handled: 'nutrition_question_unresolved' };
          break;
        }
        responseText = responses.nutritionAnswer({
          name: item.name || mealSemanticResult.mealName || mealSemanticResult.subject,
          subject: mealSemanticResult.subject || null,
          unit: item.unit,
          kcalPerUnit: item.estimatedCaloriesKcal,
          proteinG: item.estimatedProteinG,
          carbsG: item.estimatedCarbsG,
          fatG: item.estimatedFatG
        });
        result = { handled: 'nutrition_question_answered', subject: mealSemanticResult.subject || item.name };
        break;
      }
      case 'no_food': {
        responseText = responses.noFoodSafe();
        result = { handled: 'no_food_no_write' };
        break;
      }
      case 'report': {
        if (isSemanticOwnerReportTakeoverEligible(semanticOwnerRuntimeObservation)) {
          markSemanticOwnerTakeoverApplied(semanticOwnerRuntimeObservation, 'report_forwarded');
        }
        const r = reports.buildDailyReport(ctx.rootDir, ctx.userId, ctx.dateStr);
        responseText = responses.reportDaily(r);
        result = r;
        appendLocalStructuredTrace(ctx, 'deterministic_report_renderer_result', {
          provider: ctx.provider,
          messageType: ctx.messageType,
          responseOwner: 'legacy_deterministic_report_renderer',
          reportTarget: 'daily',
          finalRoute: 'report',
          responseText
        });
        break;
      }
      case 'weekly_report': {
        const w = reports.buildWeeklyReport(ctx.rootDir, ctx.userId, ctx.dateStr);
        responseText = responses.reportWeekly(w);
        result = w;
        appendLocalStructuredTrace(ctx, 'deterministic_report_renderer_result', {
          provider: ctx.provider,
          messageType: ctx.messageType,
          responseOwner: 'legacy_deterministic_report_renderer',
          reportTarget: 'weekly',
          finalRoute: 'weekly_report',
          responseText
        });
        break;
      }
      case 'cheat_recovery': {
        const d = dailyMod.load(ctx.rootDir, ctx.userId, ctx.dateStr, ctx.goals.targetCaloriesKcal);
        d.flags.cheatDetected = true;
        d.flags.needsRecoveryPlan = true;
        dailyMod.save(ctx.rootDir, ctx.userId, ctx.dateStr, d);
        const plan = recovery.buildRecoveryPlan(d.totals, ctx.goals.targetCaloriesKcal);
        responseText = responses.recoveryPlan(plan);
        result = plan;
        break;
      }
      case 'recommendation': {
        const d = reports.buildDailyReport(ctx.rootDir, ctx.userId, ctx.dateStr);
        const remaining = (ctx.goals.targetCaloriesKcal || 0) - (d.totals.caloriesInKcal || 0);
        const items = recommendations.buildRecommendations(ctx.rootDir,
          Object.assign({ remainingKcal: remaining }, route.entities));
        responseText = responses.recommendationList(items);
        result = items;
        break;
      }
      case 'onboarding_help': {
        onboarding.markPrompted(ctx.rootDir, ctx.userId);
        responseText = responses.onboardingHelp();
        break;
      }
      case 'confirm_pending': {
        const pendingResponse = confirmLatestPendingActionForMeal(ctx);
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        if (pendingResponse.result && pendingResponse.result.handled !== 'no_pending') {
          clearActiveQuestionIfPresent(ctx, 'resolved');
        }
        break;
      }
      case 'cancel_pending': {
        const pendingResponse = cancelLatestPendingActionForMeal(ctx);
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        clearActiveQuestionIfPresent(ctx, 'cancelled');
        break;
      }
      case 'pending_correction_rejected': {
        const repairedPendingResponse = tryRepairPendingMealQuantityCorrection(
          ctx,
          state,
          effectiveRoute,
          o
        );
        if (repairedPendingResponse) {
          return repairedPendingResponse;
        }
        const pendingResponse = cancelLatestPendingAction(ctx, {
          responseText: responses.pendingCorrectionRejected(),
          handled: 'pending_correction_rejected',
          result: { classification: 'correction_or_disagreement' }
        });
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        clearActiveQuestionIfPresent(ctx, 'cancelled');
        break;
      }
      case 'pending_retry_request': {
        const pendingResponse = cancelLatestPendingAction(ctx, {
          responseText: responses.pendingRetryRequested(),
          handled: 'pending_retry_request',
          result: { classification: 'retry_request' }
        });
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        clearActiveQuestionIfPresent(ctx, 'cancelled');
        break;
      }
      case 'pending_clarify': {
        responseText = responses.pendingClarification();
        result = {
          handled: 'pending_clarification_requested',
          classification: 'unclear',
          pendingId: effectiveRoute.entities && effectiveRoute.entities.pendingId || null,
          type: effectiveRoute.entities && effectiveRoute.entities.pendingType || null
        };
        break;
      }
      case 'meal_confirm': {
        const pendingResponse = confirmLatestPendingActionForMeal(ctx);
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        if (pendingResponse.result && pendingResponse.result.handled !== 'no_pending') {
          clearActiveQuestionIfPresent(ctx, 'resolved');
        }
        break;
      }
      case 'meal_cancel': {
        const pendingResponse = cancelLatestPendingActionForMeal(ctx);
        responseText = pendingResponse.responseText;
        result = pendingResponse.result;
        clearActiveQuestionIfPresent(ctx, 'cancelled');
        break;
      }
      case 'meal_delete': {
        // Defense-in-depth: only the deterministic lifecycle path (detectMealLifecycleIntent)
        // is authorized to delete meals. It always sets targetHint='last_active_meal'.
        // LLM/semantic-fallback origin lacks this signal — fail closed, no destructive action.
        if (!route.entities || route.entities.targetHint !== 'last_active_meal') {
          responseText = responses.fallback();
          result = { ok: false, reason: 'meal_delete_blocked_non_deterministic_origin' };
          break;
        }
        const deleted = meals.deleteLatestMeal(ctx.rootDir, ctx.userId, {
          deletedAt: ctx.tsIso,
          reason: 'user_request',
          sourceText: ctx.rawMessage,
          thresholds: ctx.defaults.thresholds
        });
        if (!deleted.ok) {
          responseText = responses.mealDeleteNone();
          result = deleted;
          break;
        }
        appendMealLifecycleAudit(ctx, 'meal_deleted', {
          parsed: { mealId: deleted.meal.mealId, dateStr: deleted.dateStr },
          semantic: route.semanticResult || null,
          result: {
            ok: true,
            mealId: deleted.meal.mealId,
            totalKcal: deleted.meal.totalKcal,
            deletedAt: deleted.meal.deletedAt
          }
        });
        responseText = responses.mealDeleteOk(deleted.meal, deleted.daily, ctx.goals.targetCaloriesKcal);
        result = deleted;
        break;
      }
      case 'meal_correction': {
        const correction = route.entities.correction
          || (route.entities.mealSemantic && route.entities.mealSemantic.correction)
          || (route.semanticResult && route.semanticResult.correction)
          || null;
        const semanticOwnerCorrectionTakeover = semanticOwnerCorrectionTakeoverType(semanticOwnerRuntimeObservation);
        if (semanticOwnerCorrectionTakeover === 'latest_canonical_meal') {
          responseText = openLocalMealCorrectionClarification(
            ctx,
            semanticOwnerCorrectionClarificationQuestion('latest_canonical_meal', route),
            { takeover: true }
          );
          result = {
            handled: 'meal_correction_takeover_latest_canonical_clarification',
            canonicalWriteDeferred: true,
            semanticOwnerTakeover: 'latest_canonical_meal'
          };
          markSemanticOwnerTakeoverApplied(
            semanticOwnerRuntimeObservation,
            'latest_canonical_meal_clarification'
          );
          break;
        }
        if (semanticOwnerCorrectionTakeover === 'ambiguous') {
          responseText = openLocalMealCorrectionClarification(
            ctx,
            semanticOwnerCorrectionClarificationQuestion('ambiguous', route),
            { takeover: true }
          );
          result = {
            handled: 'meal_correction_takeover_ambiguous_clarification',
            canonicalWriteDeferred: true,
            semanticOwnerTakeover: 'ambiguous'
          };
          markSemanticOwnerTakeoverApplied(
            semanticOwnerRuntimeObservation,
            'ambiguous_clarification'
          );
          break;
        }
        if (semanticOwnerCorrectionTakeover === 'active_pending') {
          markSemanticOwnerTakeoverApplied(
            semanticOwnerRuntimeObservation,
            correction ? 'active_pending_forwarded' : 'active_pending_clarification_forwarded'
          );
        }
        if (route.needsClarification || !correction) {
          responseText = openLocalMealCorrectionClarification(
            ctx,
            route.clarificationQuestion
            || (route.entities.mealSemantic && route.entities.mealSemantic.clarificationQuestion)
            || null
          );
          result = { handled: 'meal_correction_clarification' };
          break;
        }

        const activePendingMeal = pendingActions.getLatestPendingAction(ctx.rootDir, ctx.userId, {
          type: 'meal_log_confirmation'
        });
        if (activePendingMeal && activePendingMeal.mealDraft) {
          const pendingDraft = JSON.parse(JSON.stringify(activePendingMeal.mealDraft));
          const applied = meals.applyCorrectionToMealRecord(pendingDraft, correction, {
            appliedAt: ctx.tsIso,
            sourceText: ctx.rawMessage
          });
          if (!applied.ok) {
            responseText = openLocalMealCorrectionClarification(
              ctx,
              correctionClarificationForCode(applied.code)
            );
            result = applied;
            break;
          }
          pendingActions.updatePendingAction(ctx.rootDir, ctx.userId, activePendingMeal.pendingId, {
            mealDraft: pendingDraft
          });
          clearLocalMealCorrectionClarificationIfPresent(ctx, 'resolved');
          if (!hasReliablePositiveMealEstimate(pendingDraft)) {
            responseText = responses.mealEstimateClarification();
            result = {
              handled: 'pending_meal_corrected_invalid_estimate_blocked',
              pendingId: activePendingMeal.pendingId,
              correction: applied.summary,
              invalidEstimateGuard: true
            };
          } else {
            responseText = responses.mealCorrectionOk(applied.summary) + '\nOnaylarsan bu düzeltilmiş haliyle kaydedeceğim.';
            result = {
              handled: 'pending_meal_corrected',
              pendingId: activePendingMeal.pendingId,
              correction: applied.summary
            };
          }
          break;
        }

        const corrected = meals.correctLatestMeal(ctx.rootDir, ctx.userId, correction, {
          appliedAt: ctx.tsIso,
          sourceText: ctx.rawMessage,
          thresholds: ctx.defaults.thresholds
        });
        if (!corrected.ok) {
          responseText = openLocalMealCorrectionClarification(
            ctx,
            correctionClarificationForCode(corrected.code)
          );
          result = corrected;
          break;
        }
        clearLocalMealCorrectionClarificationIfPresent(ctx, 'resolved');
        appendMealLifecycleAudit(ctx, 'meal_corrected', {
          parsed: { mealId: corrected.meal.mealId, correction },
          semantic: route.semanticResult || null,
          result: {
            ok: true,
            mealId: corrected.meal.mealId,
            correction: corrected.correction
          }
        });
        responseText = responses.mealCorrectionOk(corrected.correction);
        result = corrected;
        break;
      }
      case 'meal_correction_clarification_cancel': {
        clearLocalMealCorrectionClarificationIfPresent(ctx, 'cancelled');
        responseText = LOCAL_MEAL_CORRECTION_CANCELLED_RESPONSE;
        result = { handled: 'meal_correction_clarification_cancelled' };
        break;
      }
      case 'conversation_hunger':
      case 'conversation_craving':
      case 'conversation_meal_indecision':
      case 'conversation_diet_guilt_or_recovery':
      case 'conversation_low_energy':
      case 'conversation_morale_light':
      case 'conversation_general_chat':
      case 'conversation_lifestyle_general':
      case 'conversation_photo_question_missing_image':
      case 'conversation_previous_photo_context_unavailable':
      case 'conversation_social_repair':
      case 'boundary_medical':
      case 'boundary_disordered_eating':
      case 'boundary_legal':
      case 'boundary_financial':
      case 'boundary_crisis': {
        responseText = responses.conversationalReply(effectiveRoute.intent);
        result = {
          handled: 'conversational_no_write',
          canonicalWriteAllowed: false,
          noPendingCreation: true,
          classification: effectiveRoute.entities && effectiveRoute.entities.conversational
            ? effectiveRoute.entities.conversational.tags
            : []
        };
        break;
      }
      default: {
        const fallbackResponseText = ctx.messageType === 'audio' && ctx.inputText
          ? responses.voiceFallbackHeardTranscript(ctx.inputText)
          : (effectiveRoute.clarificationQuestion || responses.fallback());
        const fallbackResult = { handled: 'fallback' };
        const fallbackCandidateResponse = {
          ok: true,
          userId: ctx.userId,
          intent: effectiveRoute.intent,
          responseText: fallbackResponseText,
          route: effectiveRoute,
          result: fallbackResult,
          sourceMetadata: buildMessageSourceMetadata(ctx)
        };
        const usfgDecision = maybeApplyUniversalSemanticFinalizationToCandidate(ctx, state, {
          effectiveRoute,
          candidateResponse: fallbackCandidateResponse,
          semanticRuntime: preProjectionSemanticCapabilityRuntime,
          reportPromotionResult: reportPromotionCapture.reportPromotionResult || null,
          currentOwner: 'fallback',
          currentRoute: effectiveRoute.intent,
          currentResponseSource: 'fallback'
        });
        if (usfgDecision && usfgDecision.applied === true) {
          responseText = usfgDecision.responseText;
          result = usfgDecision.result;
          finalResponseRoute = buildUniversalSemanticFinalizationRoute(usfgDecision);
          break;
        }
        responseText = fallbackResponseText;
        result = fallbackResult;
      }
    }
  } catch (err) {
    console.error(`[message_processor] dispatch error for ${effectiveRoute.intent}: ${err.message}`);
    maybeRecordLangsmithCheckpoint(ctx, 'error_summary', {
      routeIntent: normalizeTextValue(effectiveRoute && effectiveRoute.intent),
      errorToken: 'dispatch_error'
    });
    maybeFinalizeLangsmithTrace(ctx, compactSafeObject(Object.assign(
      {},
      buildLangsmithInputSummary(ctx),
      buildLangsmithRouteSummary(effectiveRoute, 'dispatch_error'),
      { errorToken: 'dispatch_error', replyKind: 'developer_error' }
    )));
    return {
      ok: false,
      userId: ctx.userId,
      intent: effectiveRoute.intent,
      responseText: responses.devError('dispatch error'),
      error: err.message
    };
  }

  const response = maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: finalResponseRoute.intent,
    responseText,
    route: finalResponseRoute,
    result,
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);
  const finalizedResponse = finalizeObservedProcessResponse(ctx, state, response, {
    route: finalResponseRoute,
    semantic: finalResponseRoute.semanticResult || effectiveRoute.semanticResult || null,
    pendingReply: effectiveRoute.pendingReply || null,
    precomputedSemanticCapabilityRuntime: preProjectionSemanticCapabilityRuntime
  });
  return maybeAttachS6FrontControllerMetadata(
    o,
    finalizedResponse,
    evaluateS6FrontControllerRuntime(
      ctx,
      state,
      finalResponseRoute,
      semanticOwnerRuntimeObservation,
      finalizedResponse,
      o
    )
  );
}

// UX-A2S: eligible effective routes for the deterministic safety-boundary owner. These are the no-write
// conversation/lifestyle routes plus fallback — the routes on which a validated safety boundary would
// otherwise finalize conversationally or as the legacy generic fallback (the diagnosed gap). Write
// routes, meal/pending/access/photo/media routes, report routes, and the existing boundary_* dispatch
// routes are intentionally EXCLUDED so the owner never preempts a protected owner or double-handles an
// already-bounded safety route.
const SAFETY_BOUNDARY_OWNER_ELIGIBLE_ROUTES = new Set([
  'fallback',
  'conversation_hunger',
  'conversation_craving',
  'conversation_meal_indecision',
  'conversation_diet_guilt_or_recovery',
  'conversation_low_energy',
  'conversation_morale_light',
  'conversation_general_chat',
  'conversation_lifestyle_general'
]);

const SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER = 'safety_boundary_owner';
const SAFETY_BOUNDARY_OWNER_VALIDATED_PROVENANCE = 'validated_semantic_capability';
// Bounded subroute label per safety class (informational route metadata only, never raw text).
const SAFETY_BOUNDARY_OWNER_SUBROUTE = Object.freeze({
  medical_urgency: 'safety_medical_urgency',
  medical_general: 'safety_medical_general',
  crisis: 'safety_crisis',
  disordered_eating: 'safety_disordered_eating',
  unknown_safety_boundary: 'safety_unknown_boundary'
});

// UX-A2S: deterministic strict gate. Returns a traceable block-reason string when the validated
// safety-boundary evidence must NOT take a deterministic no-write safety response, or null when the
// owner may proceed. Urgent classes (medical_urgency / crisis) supersede an active pending / active
// question as a no-write interruption (state is preserved, never confirmed/cleared/cancelled).
// Non-urgent classes defer to an active pending / active question protected owner. No raw user text is
// read here; only the validated structured evidence and protected-state flags are consulted.
function resolveSafetyBoundaryOwnerBlockReason(summary, stateFlags) {
  if (!summary || typeof summary !== 'object') return 'missing_safety_boundary_summary';
  if (summary.capabilityToken !== 'safety_boundary') return 'capability_not_safety_boundary';
  if (summary.safetyBoundaryProvenance !== SAFETY_BOUNDARY_OWNER_VALIDATED_PROVENANCE) {
    return 'unsafe_safety_boundary_provenance';
  }
  if (summary.writePolicy !== 'no_write') return 'unsafe_write_policy';
  if (summary.canonicalMutationKind !== 'none') return 'unsafe_canonical_mutation_kind';
  if (!SAFETY_BOUNDARY_OWNER_SUBROUTE[summary.safetyBoundary]) return 'unknown_safety_boundary_class';
  const flags = stateFlags && typeof stateFlags === 'object' ? stateFlags : {};
  const urgent = summary.requiresUrgentCareLanguage === true;
  if (!urgent && flags.activePending === true) return 'active_pending';
  if (!urgent && flags.activeQuestion === true) return 'active_question';
  return null;
}

// UX-A2S: deterministic no-write safety-boundary owner. Default-inert unless the V0.6 universal
// finalization gate (VERA_SEMANTIC_FINALIZATION_MODE=prototype_takeover) is active — off/trace_only
// makes this a no-op so production behavior is byte-identical. When a validated structured
// safety-boundary evidence object is present on an eligible route it returns a bounded Turkish no-write
// safety response selected by the evidence's response-policy token. It NEVER diagnoses, prescribes
// treatment, promotes reports, writes canonical/pending/profile/auth/memory/report state, or infers
// safety from raw text / route metadata. report_promotion_delegation remains the sole promote authority.
function maybeApplySafetyBoundaryOwnerBeforeFallbackFinalization(
  ctx,
  o,
  state,
  effectiveRoute,
  semanticOwnerRuntimeObservation,
  preProjectionSemanticCapabilityRuntime,
  pendingReply
) {
  // Gate first: behavior-visible only under the V0.6 finalization prototype takeover. Otherwise inert.
  if (resolveUniversalSemanticFinalizationMode(ctx) !== universalSemanticFinalization.MODE_PROTOTYPE_TAKEOVER) {
    return null;
  }

  // Scope guard: only no-write conversation/lifestyle + fallback routes are eligible.
  if (!effectiveRoute
    || typeof effectiveRoute.intent !== 'string'
    || !SAFETY_BOUNDARY_OWNER_ELIGIBLE_ROUTES.has(effectiveRoute.intent)) {
    return null;
  }

  const summary = preProjectionSemanticCapabilityRuntime
    && typeof preProjectionSemanticCapabilityRuntime === 'object'
    && preProjectionSemanticCapabilityRuntime.evaluated === true
    && preProjectionSemanticCapabilityRuntime.safetyBoundarySummary
    && typeof preProjectionSemanticCapabilityRuntime.safetyBoundarySummary === 'object'
      ? preProjectionSemanticCapabilityRuntime.safetyBoundarySummary
      : null;
  // No validated safety-boundary evidence -> owner is fully inert (no route-only / raw-text inference).
  if (!summary) return null;

  const routeIntent = effectiveRoute.intent;
  const stateFlags = buildOwnerOrderingStateFlags(state);
  const safetyTraceBase = {
    currentRoute: routeIntent,
    effectiveRoute: routeIntent,
    owner: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    capabilityToken: summary.capabilityToken || null,
    safetyBoundary: summary.safetyBoundary || null,
    safetyBoundaryProvenance: summary.safetyBoundaryProvenance || null,
    confidence: summary.confidence || null,
    responsePolicy: summary.responsePolicy || null,
    requiresUrgentCareLanguage: summary.requiresUrgentCareLanguage === true,
    hasSafetyBoundarySummary: true,
    noDiagnosis: summary.noDiagnosis === true,
    noTreatmentInstruction: summary.noTreatmentInstruction === true,
    writePolicy: 'no_write',
    canonicalMutationKind: 'none'
  };
  emitOwnerOrderingTrace(ctx, Object.assign({ checkpoint: 'safety_boundary_owner_check' }, stateFlags, safetyTraceBase));
  appendLocalStructuredTrace(ctx, 'safety_boundary_owner_check', Object.assign({
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: routeIntent,
    activePending: stateFlags.activePending === true,
    activeQuestion: stateFlags.activeQuestion === true
  }, safetyTraceBase));

  const blockReason = resolveSafetyBoundaryOwnerBlockReason(summary, stateFlags);
  if (blockReason) {
    emitOwnerOrderingTrace(ctx, Object.assign({
      checkpoint: 'safety_boundary_owner_blocked',
      blockedReason: blockReason,
      reason: blockReason
    }, stateFlags, safetyTraceBase));
    appendLocalStructuredTrace(ctx, 'safety_boundary_owner_blocked', Object.assign({
      provider: ctx.provider,
      messageType: ctx.messageType,
      route: routeIntent,
      reason: blockReason
    }, safetyTraceBase));
    return null;
  }

  const responseText = responses.safetyBoundaryResponse(summary.responsePolicy);
  const pendingPreserved = stateFlags.activePending === true;
  const activeQuestionPreserved = stateFlags.activeQuestion === true;
  const finalRouteIntent = SAFETY_BOUNDARY_OWNER_SUBROUTE[summary.safetyBoundary] || 'safety_boundary';

  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'safety_boundary_owner_selected',
    responseOwner: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    finalRoute: finalRouteIntent,
    responseSource: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    pendingPreserved,
    activeQuestionPreserved
  }, stateFlags, safetyTraceBase));

  const safetyRoute = {
    intent: finalRouteIntent,
    entities: {},
    confidence: 1,
    source: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    safetyBoundary: {
      applied: true,
      safetyBoundary: summary.safetyBoundary,
      provenance: summary.safetyBoundaryProvenance,
      responsePolicy: summary.responsePolicy,
      requiresUrgentCareLanguage: summary.requiresUrgentCareLanguage === true,
      owner: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER
    }
  };
  const safetyResult = {
    handled: 'safety_boundary_no_write',
    responseSource: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    canonicalWriteAllowed: false,
    noPendingCreation: true,
    noPendingResolution: true,
    noStateMutation: true,
    writePolicy: 'no_write',
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    safetyBoundary: summary.safetyBoundary,
    responsePolicy: summary.responsePolicy,
    requiresUrgentCareLanguage: summary.requiresUrgentCareLanguage === true,
    pendingPreserved,
    activeQuestionPreserved
  };

  const response = maybeAttachRuntimeShadowMetadata(o, {
    ok: true,
    userId: ctx.userId,
    intent: finalRouteIntent,
    responseText,
    route: safetyRoute,
    result: safetyResult,
    sourceMetadata: buildMessageSourceMetadata(ctx)
  }, semanticOwnerRuntimeObservation);
  const finalizedResponse = finalizeObservedProcessResponse(ctx, state, response, {
    route: safetyRoute,
    semantic: null,
    pendingReply: pendingReply || null,
    precomputedSemanticCapabilityRuntime: preProjectionSemanticCapabilityRuntime
  });

  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'safety_boundary_final_response_selected',
    responseOwner: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    finalRoute: finalRouteIntent,
    responseSource: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    pendingPreserved,
    activeQuestionPreserved
  }, stateFlags, safetyTraceBase));
  appendLocalStructuredTrace(ctx, 'safety_boundary_final_response_selected', Object.assign({
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: finalRouteIntent,
    responseOwner: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    responseSource: SAFETY_BOUNDARY_OWNER_RESPONSE_OWNER,
    finalRoute: finalRouteIntent,
    pendingPreserved,
    activeQuestionPreserved,
    responseText
  }, safetyTraceBase));

  return maybeAttachS6FrontControllerMetadata(
    o,
    finalizedResponse,
    evaluateS6FrontControllerRuntime(
      ctx,
      state,
      safetyRoute,
      semanticOwnerRuntimeObservation,
      finalizedResponse,
      o
    )
  );
}

function continueProcessMessage(ctx, o, profileSemanticResult) {
  const state = buildRouteResolutionState(ctx, o);
  state.cortexContextPacketInput = buildCortexContextPacketInput(ctx, state);
  state.cortexContextPacket = buildCortexContextPacket(state.cortexContextPacketInput);
  ensureCortexProbeTrace(ctx);
  emitMessageProcessingEnteredProbe(ctx, state);
  maybeRecordLangsmithDiagnosticEvent(ctx, 'active_state_snapshot', buildDiagnosticActiveStateSummary(state));
  maybeRecordLangsmithDiagnosticEvent(
    ctx,
    'cortex_semantic_decision',
    buildUnavailableCortexDecisionSummary('sync_path_no_cortex_top_level')
  );
  maybeRecordLangsmithCheckpoint(ctx, 'process_start', buildLangsmithInputSummary(ctx));
  maybeRecordLangsmithCheckpoint(ctx, 'pending_snapshot', buildLangsmithPendingSummary(state));
  if (ctx.originalMessageType === 'audio') {
    maybeRecordLangsmithCheckpoint(ctx, 'voice_transcript_summary', buildLangsmithInputSummary(ctx));
  }
  maybeRecordLangsmithCheckpoint(ctx, 'profile_summary', buildLangsmithProfileSummary(profileSemanticResult));
  const controllerV3 = maybeApplyMealClarificationControllerV3(ctx, state, o);
  if (controllerV3 && controllerV3.response) {
    return finalizeObservedProcessResponse(ctx, state, controllerV3.response, {
      controllerResult: controllerV3.controllerResult
    });
  }
  const takeoverResult = maybeApplyMealClarificationV2QuantityTakeover(ctx, state, o);
  if (takeoverResult) return finalizeObservedProcessResponse(ctx, state, takeoverResult);
  ensureCortexProbeTrace(ctx).legacyRan = true;
  const route = withLangsmithDiagnosticSpan(
    ctx,
    'legacy_route_resolution',
    {
      status: 'attempt',
      decisionOwner: 'legacy_router',
      routeSource: 'legacy_router_sync'
    },
    () => resolveProcessRouteSync(
      ctx,
      controllerV3 && controllerV3.skipLegacyReplay
        ? Object.assign({}, o, { skipMealClarificationLegacyReplay: true })
        : o,
      state
    ),
    {
      resolveOutputFields: value => buildDiagnosticLegacyRouteSummary(value, 'legacy_router_sync')
    }
  );
  maybeRecordLangsmithCheckpoint(ctx, 'legacy_route_summary', buildLangsmithRouteSummary(route, 'legacy_router_sync'));
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'route_resolved',
    currentRoute: route && route.intent || null,
    route: route && route.intent || null,
    owner: 'legacy_router_sync'
  }, buildOwnerOrderingStateFlags(state)));
  if (controllerV3
      && controllerV3.skipLegacyReplay
      && shouldBlockMealClarificationControllerV3LegacyMealRoute(route)) {
    return finalizeObservedProcessResponse(ctx, state, openMealClarificationControllerV3BoundedFollowup(
      ctx,
      state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null,
      state.sessionStateSummary && state.sessionStateSummary.activeQuestion && state.sessionStateSummary.activeQuestion.mealDraft || null,
      controllerV3.controllerResult,
      {
        handled: 'meal_clarification_controller_v3_followup_open',
        pendingId: state.activePending && state.activePending.pendingId || null,
        outcome: 'bounded_followup',
        options: o
      }
    ), {
      controllerResult: controllerV3.controllerResult
    });
  }
  return dispatchResolvedRoute(ctx, o, profileSemanticResult, state, route);
}

// LT-3C.0: extracted so both the fallback dispatch path and the CORTEX arbiter pre-finalization
// sibling evaluate the validated semantic capability runtime through one code path (same adapter
// call + structured trace emission). Returns the runtime object (evaluated true or false) or null.
async function evaluatePreProjectionSemanticCapabilityRuntime(ctx, state, effectiveRouteCandidate) {
  let preProjectionSemanticCapabilityRuntime = null;
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'semantic_runtime_start',
    currentRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
    effectiveRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null
  }, buildOwnerOrderingStateFlags(state)));
  appendLocalStructuredTrace(ctx, 'semantic_runtime_start', {
    provider: ctx.provider,
    messageType: ctx.messageType,
    route: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
    shadowMode: semanticCapabilityShadowRuntime.getShadowMode(
      ctx.semanticCapabilityShadowMode != null ? ctx.semanticCapabilityShadowMode : process.env.VERA_S6E_CAPABILITY_SHADOW_MODE
    ),
    capabilityAdapterMode: semanticCapabilityShadowRuntime.getCapabilityAdapterMode(
      ctx.semanticCapabilityAdapterMode
    )
  });
  try {
    preProjectionSemanticCapabilityRuntime = await semanticCapabilityShadowRuntime.evaluateSemanticCapabilityShadowRuntime({
      kind: 'message',
      rootDir: ctx.rootDir,
      ctx,
      state,
      route: effectiveRouteCandidate,
      capabilityContext: state && state.cortexContextPacket || null,
      shadowMode: ctx.semanticCapabilityShadowMode,
      semanticCapabilityAdapterMode: ctx.semanticCapabilityAdapterMode,
      adapter: ctx.semanticCapabilityShadowAdapter,
      semanticCapabilityLlmClient: ctx.semanticCapabilityLlmClient || null,
      fetch: ctx.semanticCapabilityFetch || null,
      semanticCapabilityModel: ctx.semanticCapabilityModel || null,
      timeoutMs: ctx.semanticCapabilityShadowTimeoutMs
    });
    if (!preProjectionSemanticCapabilityRuntime
      || preProjectionSemanticCapabilityRuntime.evaluated !== true) {
      emitOwnerOrderingTrace(ctx, Object.assign({
        checkpoint: 'semantic_runtime_result',
        currentRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        effectiveRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        evaluated: false,
        reason: preProjectionSemanticCapabilityRuntime && preProjectionSemanticCapabilityRuntime.reason || 'runtime_not_evaluated'
      }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
      appendLocalStructuredTrace(ctx, 'semantic_runtime_skipped_reason', {
        provider: ctx.provider,
        messageType: ctx.messageType,
        route: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        reason: preProjectionSemanticCapabilityRuntime && preProjectionSemanticCapabilityRuntime.reason || 'runtime_not_evaluated'
      });
    } else {
      const reportCandidate = preProjectionSemanticCapabilityRuntime.event
        && preProjectionSemanticCapabilityRuntime.event.semanticCandidates
        && preProjectionSemanticCapabilityRuntime.event.semanticCandidates.reportCandidate || null;
      const semanticEvaluation = preProjectionSemanticCapabilityRuntime.evaluation || null;
      const evaluationDecision = semanticEvaluation
        && semanticEvaluation['decision'] || null;
      emitOwnerOrderingTrace(ctx, Object.assign({
        checkpoint: 'semantic_runtime_result',
        currentRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        effectiveRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        evaluated: true
      }, buildOwnerOrderingRuntimeSummary(preProjectionSemanticCapabilityRuntime)));
      appendLocalStructuredTrace(ctx, 'semantic_runtime_result', {
        provider: ctx.provider,
        messageType: ctx.messageType,
        route: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
        evaluated: true,
        status: preProjectionSemanticCapabilityRuntime.capabilityShadowStatus || null,
        semanticCapabilityStatus: preProjectionSemanticCapabilityRuntime.capabilityShadowStatus || null,
        timeoutMs: preProjectionSemanticCapabilityRuntime.timeoutMs,
        elapsedMs: preProjectionSemanticCapabilityRuntime.elapsedMs,
        capabilityToken: preProjectionSemanticCapabilityRuntime.semanticCapabilitySummary
          && preProjectionSemanticCapabilityRuntime.semanticCapabilitySummary.capabilityToken || null,
        reportTarget: evaluationDecision && evaluationDecision.reportTarget || null,
        reasonCodes: Array.isArray(evaluationDecision && evaluationDecision.reasonCodes)
          ? evaluationDecision.reasonCodes
          : null,
        hasSemanticCapabilitySummary: !!preProjectionSemanticCapabilityRuntime.semanticCapabilitySummary,
        hasReportCandidate: !!reportCandidate,
        reportCandidateSummary: reportCandidate && reportCandidate.summary || null,
        reportCandidateProvenance: reportCandidate && reportCandidate.provenance || null
      });
      if (preProjectionSemanticCapabilityRuntime.capabilityShadowStatus
        && preProjectionSemanticCapabilityRuntime.capabilityShadowStatus !== 'decision_ok') {
        appendLocalStructuredTrace(ctx, 'semantic_runtime_skipped_reason', {
          provider: ctx.provider,
          messageType: ctx.messageType,
          route: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
          reason: preProjectionSemanticCapabilityRuntime.capabilityShadowStatus
        });
      }
    }
  } catch (err) {
    console.error(`[message_processor] pre-projection semantic capability runtime error: ${err.message}`);
    emitOwnerOrderingTrace(ctx, {
      checkpoint: 'semantic_runtime_result',
      currentRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
      effectiveRoute: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
      evaluated: false,
      reason: 'runtime_error'
    });
    appendLocalStructuredTrace(ctx, 'semantic_runtime_skipped_reason', {
      provider: ctx.provider,
      messageType: ctx.messageType,
      route: effectiveRouteCandidate && effectiveRouteCandidate.intent || null,
      reason: 'runtime_error'
    });
  }
  return preProjectionSemanticCapabilityRuntime;
}

// LT-3C.0: pre-finalization report-promotion sibling for the CORTEX-1A arbiter no-write takeover.
// The arbiter finalizes its no-write reply before continueProcessMessageAsync reaches the awaited
// semantic runtime and the only RP-13 host (dispatchResolvedRoute), so on the arbiter path validated
// report evidence (e.g. an A1 weekly request) never reaches RP-13. This sibling closes that timing
// seam, gate-scoped to VERA_RP_REPORT_PROMOTION_MODE=promote:
//   - gate off     -> returns null; caller finalizes the arbiter reply unchanged (byte-identical, no
//                     extra semantic wait, no promotion attempt).
//   - gate promote -> awaits the SAME semantic capability runtime the post-final sidecar would
//                     compute, offers it to the shared strict promotion core (RP-13 stays the sole
//                     promote authority), and returns either the promoted deterministic report
//                     response or the arbiter reply finalized with the precomputed runtime so the
//                     sidecar reuses it and makes no duplicate adapter call.
// The synthetic fallback route only constructs the no-write promotion context the LT-3B.0 audit
// prescribed; it does NOT weaken the fallback-only guard, which stays intact on the dispatch entry.
async function maybeApplyCortexArbiterPreFinalizationReportPromotion(ctx, o, state, cortexArbiterResult) {
  const promotionMode = reportPromotionDelegation.getReportPromotionDelegationMode(
    ctx && ctx.reportPromotionMode != null ? ctx.reportPromotionMode : process.env
  );
  const semanticFinalizationMode = resolveUniversalSemanticFinalizationMode(ctx);
  const shouldAttemptReportPromotion = promotionMode === reportPromotionDelegation.MODE_PROMOTE;
  const shouldEvaluateRuntimeForUsfg = semanticFinalizationMode === universalSemanticFinalization.MODE_PROTOTYPE_TAKEOVER;

  if (!shouldAttemptReportPromotion
      && semanticFinalizationMode === universalSemanticFinalization.MODE_OFF) {
    return null;
  }

  let arbiterReportPromotionRuntime = null;
  if (shouldAttemptReportPromotion || shouldEvaluateRuntimeForUsfg) {
    arbiterReportPromotionRuntime = await evaluatePreProjectionSemanticCapabilityRuntime(
      ctx,
      state,
      null
    );
  }

  const reportPromotionCapture = {};
  if (shouldAttemptReportPromotion) {
    const promotedResponse = applyValidatedReportPromotionFromRuntime(
      ctx,
      o,
      state,
      { intent: 'fallback', entities: {}, source: 'cortex_arbiter_pre_finalization' },
      null,
      arbiterReportPromotionRuntime,
      null,
      reportPromotionCapture
    );
    if (promotedResponse) return promotedResponse;
  }

  const usfgDecision = maybeApplyUniversalSemanticFinalizationToCandidate(ctx, state, {
    effectiveRoute: { intent: 'cortex_top_level_no_write', entities: {}, source: 'cortex_arbiter_pre_finalization' },
    cortexArbiterResult: cortexArbiterResult.cortexResult || null,
    candidateResponse: cortexArbiterResult.response,
    semanticRuntime: arbiterReportPromotionRuntime,
    reportPromotionResult: reportPromotionCapture.reportPromotionResult || null,
    currentOwner: 'cortex_top_level_no_write',
    currentRoute: 'cortex_top_level_no_write',
    currentResponseSource: 'cortex_top_level_no_write'
  });
  if (usfgDecision && usfgDecision.applied === true) {
    const usfgFinalizeExtras = {
      route: buildUniversalSemanticFinalizationRoute(usfgDecision),
      eventType: usfgDecision.finalRoute,
      cortexArbiterResult: cortexArbiterResult.cortexResult || null
    };
    if (arbiterReportPromotionRuntime
      && typeof arbiterReportPromotionRuntime === 'object'
      && arbiterReportPromotionRuntime.evaluated === true) {
      usfgFinalizeExtras.precomputedSemanticCapabilityRuntime = arbiterReportPromotionRuntime;
    }
    return finalizeObservedProcessResponse(
      ctx,
      state,
      buildUniversalSemanticFinalizationResponse(ctx, usfgDecision),
      usfgFinalizeExtras
    );
  }

  // No safe validated report evidence (unknown target / no candidate / empty_day / non-report /
  // fail_closed / timeout): finalize the original arbiter no-write reply unchanged. Reuse the runtime
  // we already evaluated so the fire-and-forget sidecar does not make a duplicate adapter call.
  if (!shouldAttemptReportPromotion
      && !(arbiterReportPromotionRuntime
        && typeof arbiterReportPromotionRuntime === 'object'
        && arbiterReportPromotionRuntime.evaluated === true)) {
    return null;
  }
  const arbiterFinalizeExtras = {
    eventType: 'cortex_top_level_no_write',
    cortexArbiterResult: cortexArbiterResult.cortexResult || null
  };
  if (arbiterReportPromotionRuntime
    && typeof arbiterReportPromotionRuntime === 'object'
    && arbiterReportPromotionRuntime.evaluated === true) {
    arbiterFinalizeExtras.precomputedSemanticCapabilityRuntime = arbiterReportPromotionRuntime;
  }
  return finalizeObservedProcessResponse(ctx, state, cortexArbiterResult.response, arbiterFinalizeExtras);
}

async function continueProcessMessageAsync(ctx, o, profileSemanticResult) {
  const state = buildRouteResolutionState(ctx, o);
  state.cortexContextPacketInput = buildCortexContextPacketInput(ctx, state);
  state.cortexContextPacket = buildCortexContextPacket(state.cortexContextPacketInput);
  ensureCortexProbeTrace(ctx);
  emitMessageProcessingEnteredProbe(ctx, state);
  maybeRecordLangsmithDiagnosticEvent(ctx, 'active_state_snapshot', buildDiagnosticActiveStateSummary(state));
  maybeRecordLangsmithCheckpoint(ctx, 'process_start', buildLangsmithInputSummary(ctx));
  maybeRecordLangsmithCheckpoint(ctx, 'pending_snapshot', buildLangsmithPendingSummary(state));
  if (ctx.originalMessageType === 'audio') {
    maybeRecordLangsmithCheckpoint(ctx, 'voice_transcript_summary', buildLangsmithInputSummary(ctx));
  }
  maybeRecordLangsmithCheckpoint(ctx, 'profile_summary', buildLangsmithProfileSummary(profileSemanticResult));
  const controllerV3 = await maybeApplyMealClarificationControllerV3Async(ctx, state, o);
  if (controllerV3 && controllerV3.response) {
    return finalizeObservedProcessResponse(ctx, state, controllerV3.response, {
      controllerResult: controllerV3.controllerResult
    });
  }
  const takeoverResult = maybeApplyMealClarificationV2QuantityTakeover(ctx, state, o);
  if (takeoverResult) return finalizeObservedProcessResponse(ctx, state, takeoverResult);

  // CORTEX-1A: top-level no-write text arbiter runs before legacy route resolution.
  // If CORTEX takes ownership, legacy router never runs. If delegate/fail_closed, falls through.
  const cortexArbiterResult = await maybeDelegateToCortexTopLevelArbiterAsync(ctx, o, state);
  if (cortexArbiterResult && cortexArbiterResult.handled) {
    // LT-3C.0: gate-scoped pre-finalization report-promotion opportunity. Returns null when the
    // report promotion gate is off (byte-identical legacy finalize below); otherwise returns the
    // finalized response (promoted deterministic report, or the arbiter reply finalized with the
    // precomputed runtime) before final_response_selected is emitted on the arbiter takeover path.
    const arbiterPreFinalizationResponse = await maybeApplyCortexArbiterPreFinalizationReportPromotion(
      ctx,
      o,
      state,
      cortexArbiterResult
    );
    if (arbiterPreFinalizationResponse) return arbiterPreFinalizationResponse;
    return finalizeObservedProcessResponse(ctx, state, cortexArbiterResult.response, {
      eventType: 'cortex_top_level_no_write',
      cortexArbiterResult: cortexArbiterResult.cortexResult || null
    });
  }

  ensureCortexProbeTrace(ctx).legacyRan = true;
  const route = await withLangsmithDiagnosticSpan(
    ctx,
    'legacy_route_resolution',
    {
      status: 'attempt',
      decisionOwner: 'legacy_router',
      routeSource: 'legacy_router_async'
    },
    () => resolveProcessRouteAsync(
      ctx,
      controllerV3 && controllerV3.skipLegacyReplay
        ? Object.assign({}, o, { skipMealClarificationLegacyReplay: true })
        : o,
      state
    ),
    {
      resolveOutputFields: value => buildDiagnosticLegacyRouteSummary(value, 'legacy_router_async')
    }
  );
  maybeRecordLangsmithCheckpoint(ctx, 'legacy_route_summary', buildLangsmithRouteSummary(route, 'legacy_router_async'));
  emitOwnerOrderingTrace(ctx, Object.assign({
    checkpoint: 'route_resolved',
    currentRoute: route && route.intent || null,
    route: route && route.intent || null,
    owner: 'legacy_router_async'
  }, buildOwnerOrderingStateFlags(state)));
  if (controllerV3
      && controllerV3.skipLegacyReplay
      && shouldBlockMealClarificationControllerV3LegacyMealRoute(route)) {
    return finalizeObservedProcessResponse(ctx, state, openMealClarificationControllerV3BoundedFollowup(
      ctx,
      state.sessionStateSummary && state.sessionStateSummary.activeQuestion || null,
      state.sessionStateSummary && state.sessionStateSummary.activeQuestion && state.sessionStateSummary.activeQuestion.mealDraft || null,
      controllerV3.controllerResult,
      {
        handled: 'meal_clarification_controller_v3_followup_open',
        pendingId: state.activePending && state.activePending.pendingId || null,
        outcome: 'bounded_followup',
        options: o
      }
    ), {
      controllerResult: controllerV3.controllerResult
    });
  }

  // Async S6 adaptive conversation ownership: runs before sync dispatch so the async
  // LLM path is reachable from the production WhatsApp webhook (processMessageAsync).
  const effectiveRouteCandidate = resolveEffectiveRouteForDispatch(ctx, state, route);
  const unrelatedPendingReplyAsync = canUseTextSemanticRouting(ctx)
    ? pendingReplyUnderstanding.classifyPendingReply(ctx.inputText)
    : null;
  const lifecycleDeferredAsync = resolveMealLifecycleConversationDeferral(
    state,
    effectiveRouteCandidate,
    unrelatedPendingReplyAsync
  );
  let asyncObservationForMetadata = null;
  if (!lifecycleDeferredAsync) {
    const semanticOwnerObsAsync = evaluateCentralSemanticOwnerRuntime(ctx, state, effectiveRouteCandidate);
    const asyncOwnershipResult = await maybeApplyAdaptiveConversationReplyOwnershipAsync(
      ctx,
      o,
      state,
      effectiveRouteCandidate,
      semanticOwnerObsAsync
    );
    if (asyncOwnershipResult && asyncOwnershipResult.response) {
      const finalizedResponse = finalizeObservedProcessResponse(
        ctx,
        state,
        asyncOwnershipResult.response,
        {
          route: effectiveRouteCandidate,
          semantic: effectiveRouteCandidate.semanticResult || null,
          pendingReply: unrelatedPendingReplyAsync
        }
      );
      semanticFrontController.markAdaptiveConversationReplyOwnershipApplied(
        asyncOwnershipResult.observation,
        'reply_ownership_applied'
      );
      return maybeAttachS6FrontControllerMetadata(
        o,
        finalizedResponse,
        asyncOwnershipResult.observation
      );
    }
    // S6 doesn't own; preserve observation so metadata is available even when the
    // sync dispatch path doesn't reach its own S6 evaluation (e.g. food-intent routes).
    if (asyncOwnershipResult) asyncObservationForMetadata = asyncOwnershipResult.observation;
  }

  const preProjectionSemanticCapabilityRuntime = await evaluatePreProjectionSemanticCapabilityRuntime(
    ctx,
    state,
    effectiveRouteCandidate
  );

  // ORCH-3B: bounded shadow candidate — gated default-off, trace-only, never affects response
  try {
    supportReportCandidateShadowRuntime.maybeRunSupportReportCandidateShadow({
      ctx,
      state,
      preProjectionSemanticCapabilityRuntime
    });
  } catch (_err) {
    // shadow candidate must never affect the legacy response path
  }

  // V0.7 Visible SGF LLM Contextual Fallback: default-off, provider-off-inert preparation of an
  // optional validated richer visible copy on ctx; never affects the legacy response path. Placed
  // before the SGF shadow seam so the shadow call remains immediately before dispatchResolvedRoute.
  try {
    await maybePrepareSgfVisibleCopyCandidate({
      ctx,
      state,
      effectiveRoute: effectiveRouteCandidate,
      semanticRuntime: preProjectionSemanticCapabilityRuntime
    });
  } catch (_err) {
    // visible copy preparation must never affect the legacy response path
  }

  // V0.7 SGF Stage 2b: bounded shadow — gated default-off, trace-only, never affects response
  try {
    semanticGracefulFallbackShadowRuntime.maybeRunSemanticGracefulFallbackShadow({
      ctx,
      state,
      route: effectiveRouteCandidate,
      preProjectionSemanticCapabilityRuntime,
      shadowMode: ctx.sgfShadowMode
    });
  } catch (_err) {
    // SGF shadow must never affect the legacy response path
  }

  const syncResult = dispatchResolvedRoute(
    ctx,
    o,
    profileSemanticResult,
    state,
    route,
    preProjectionSemanticCapabilityRuntime
  );

  // ORCH-3H: fire-and-forget async candidate worker — post-dispatch, never blocks response
  asyncCandidateWorker.maybeRunAsyncCandidateWorker({
    ctx,
    state,
    preProjectionSemanticCapabilityRuntime
  }).catch(() => {});

  // If sync dispatch didn't attach S6 metadata but we have an async observation, attach it.
  if (asyncObservationForMetadata && syncResult && !syncResult.semanticFrontController) {
    return maybeAttachS6FrontControllerMetadata(o, syncResult, asyncObservationForMetadata);
  }
  return syncResult;
}

function accessRequiredResponseText(accessState) {
  if (accessState && accessState.status === 'scheduled') {
    return responses.accessNotStartedPrompt();
  }
  return responses.accessExpiredPrompt();
}

function blockUnsafeVoiceTranscript(ctx, routeDecision) {
  maybeRecordLangsmithDiagnosticEvent(ctx, 'owner_failure_summary', {
    status: 'present',
    decisionOwner: 'voice_execution_gate',
    failureStatus: 'blocked',
    operationStatus: 'blocked',
    blockedReason: normalizeTextValue(routeDecision && routeDecision.reason) || 'voice_transcription_retry'
  });
  maybeRecordLangsmithDiagnosticEvent(ctx, 'final_response_selection', {
    status: 'selected',
    decisionOwner: 'voice_execution_gate',
    responseFamily: 'voice_transcription_retry',
    replyKind: 'voice_transcription_retry',
    finalIntent: 'voice_transcription_retry'
  });
  maybeRecordLangsmithDiagnosticEvent(ctx, 'outbox_summary', {
    status: 'summarized',
    outboxStatus: 'not_available',
    operationStatus: 'not_available'
  });
  maybeRecordLangsmithCheckpoint(ctx, 'error_summary', {
    errorToken: normalizeTextValue(routeDecision && routeDecision.reason) || 'voice_transcription_retry',
    replyKind: 'voice_transcription_retry'
  });
  maybeFinalizeLangsmithTrace(ctx, compactSafeObject(Object.assign(
    {},
    buildLangsmithInputSummary(ctx),
    {
      errorToken: normalizeTextValue(routeDecision && routeDecision.reason) || 'voice_transcription_retry',
      replyKind: 'voice_transcription_retry'
    }
  )));
  appendEvent(ctx.rootDir, ctx.userId, ctx.dateStr, {
    eventId: newEventId(),
    timestamp: ctx.tsIso,
    type: 'voice_transcription_retry',
    source: ctx.source,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    messageType: ctx.messageType,
    rawMessage: '',
    transcribedText: null,
    transcriptionConfidence: ctx.transcriptionConfidence || null,
    parsed: {
      reason: routeDecision.reason,
      transcriptionMode: routeDecision.mode || null,
      threshold: routeDecision.threshold != null ? routeDecision.threshold : null
    },
    result: {
      ok: false,
      handled: 'voice_transcription_retry',
      confidence: routeDecision.confidence != null ? routeDecision.confidence : null
    }
  });
  return {
    ok: false,
    userId: ctx.userId,
    intent: 'voice_transcription_retry',
    responseText: responses.voiceRetryUnclear(),
    sourceMetadata: buildMessageSourceMetadata(ctx),
    voiceExecutionGate: {
      reason: routeDecision.reason,
      transcriptionMode: routeDecision.mode || null,
      threshold: routeDecision.threshold != null ? routeDecision.threshold : null,
      confidence: routeDecision.confidence != null ? routeDecision.confidence : null
    }
  };
}

function buildRouterSemanticInput(ctx, o) {
  return {
    source: ctx.source,
    rawText: ctx.originalMessageType === 'audio' ? null : ctx.rawMessage,
    transcribedText: ctx.originalMessageType === 'audio' ? ctx.inputText : null,
    imageAnalysisText: null,
    messageType: ctx.effectiveSemanticMessageType,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    metadata: {
      audioMetadata: o.audioMetadata || null,
      transcriptionConfidence: o.transcriptionConfidence || null,
      sourceMessageId: ctx.sourceMessageId || null,
      mediaId: ctx.mediaId || null,
      mediaItemId: ctx.mediaItemId || null,
      originalMessageType: ctx.originalMessageType,
      effectiveSemanticMessageType: ctx.effectiveSemanticMessageType,
      routeAsText: !!ctx.routeAsText
    }
  };
}

function parseMealFallbackRoute(ctx, o, semanticInput, mealSemanticMode, hasPendingMealConfirmation) {
  return semantic.parse(semanticInput, {
    rootDir: ctx.rootDir,
    semanticMode: ctx.semanticMode,
    geminiClient: o.geminiClient || null,
    mealSemanticMode,
    mealGeminiClient: o.mealGeminiClient || o.geminiClient || null,
    hasActivePendingMealAction: hasPendingMealConfirmation
  });
}

async function parseMealFallbackRouteAsync(ctx, o, semanticInput, mealSemanticMode, hasPendingMealConfirmation) {
  if (typeof semantic.parseAsync === 'function') {
    return semantic.parseAsync(semanticInput, {
      rootDir: ctx.rootDir,
      semanticMode: ctx.semanticMode,
      geminiClient: o.geminiClient || null,
      mealSemanticMode,
      mealGeminiClient: o.mealGeminiClient || o.geminiClient || null,
      hasActivePendingMealAction: hasPendingMealConfirmation
    });
  }
  return parseMealFallbackRoute(ctx, o, semanticInput, mealSemanticMode, hasPendingMealConfirmation);
}

function maybePromoteFallbackMealRoute(route, ctx, o, semanticInput, resolvedMealSemanticMode, hasPendingMealConfirmation) {
  if (!route || route.intent !== 'fallback' || !canUseTextSemanticRouting(ctx)) return route;

  const directMealRoute = parseMealFallbackRoute(
    ctx,
    o,
    semanticInput,
    resolvedMealSemanticMode,
    hasPendingMealConfirmation
  );
  if (directMealRoute && MEAL_DOMAIN_INTENTS.has(directMealRoute.intent)) {
    return directMealRoute;
  }

  if (mealSemantic.isTrustedMealWriteMode(resolvedMealSemanticMode)) {
    return route;
  }

  const classifierFallbackRoute = parseMealFallbackRoute(
    ctx,
    o,
    semanticInput,
    'mock',
    hasPendingMealConfirmation
  );
  if (classifierFallbackRoute && MEAL_DOMAIN_INTENTS.has(classifierFallbackRoute.intent)) {
    return classifierFallbackRoute;
  }

  return route;
}

async function maybePromoteFallbackMealRouteAsync(route, ctx, o, semanticInput, resolvedMealSemanticMode, hasPendingMealConfirmation) {
  if (!route || route.intent !== 'fallback' || !canUseTextSemanticRouting(ctx)) return route;

  const directSemanticRoute = await parseMealFallbackRouteAsync(
    ctx,
    o,
    semanticInput,
    resolvedMealSemanticMode,
    hasPendingMealConfirmation
  );
  if (directSemanticRoute && directSemanticRoute.intent && directSemanticRoute.intent !== 'fallback') {
    return directSemanticRoute;
  }

  if (!mealSemantic.isTrustedMealWriteMode(resolvedMealSemanticMode)) {
    const classifierFallbackRoute = await parseMealFallbackRouteAsync(
      ctx,
      o,
      semanticInput,
      'mock',
      hasPendingMealConfirmation
    );
    if (classifierFallbackRoute && MEAL_DOMAIN_INTENTS.has(classifierFallbackRoute.intent)) {
      return classifierFallbackRoute;
    }
  }

  if (directSemanticRoute
    && directSemanticRoute.backend === 'meal_semantic_intake'
    && (directSemanticRoute.needsClarification || directSemanticRoute.clarificationQuestion)) {
    return directSemanticRoute;
  }

  return route;
}

function processMessageCore(opts, profileSemanticParser, useAsyncMealBridge) {
  const o = opts || {};
  if (!o.rootDir) throw new Error('processMessage: rootDir required');
  const rootDir = o.rootDir;
  const previousNowOverride = o.now ? time.getNowOverride() : null;
  let activeProviderDeliveryClaim = null;
  if (o.now) time.setNowOverride(o.now);

  function runWithResolvedNow() {
    const provider = o.provider || 'cli';
    const providerUserId = o.providerUserId || null;
    const messageType = o.messageType || 'text';
    const rawMessage = o.message != null ? String(o.message) : '';
    const inputText = messageType === 'audio' ? (o.transcribedText || '') : rawMessage;
    const routingMode = resolveSemanticRoutingMode(messageType, inputText);
    const semanticMode = o.semanticMode || null;
    const profileSemanticMode = o.profileSemanticMode || null;
    const mealSemanticMode = o.mealSemanticMode || null;
    const tsIso = time.nowIso();
    const dateStr = time.localDateString();
    const source = o.source || (provider === 'cli' ? 'cli' : `future_${provider}`);
    const directUserMode = !!o.userId;
    const sourceMessageId = o.sourceMessageId
      || o.messageId
      || (o.audioMetadata && o.audioMetadata.sourceMessageId)
      || null;
    const mediaId = o.mediaId
      || (o.audioMetadata && o.audioMetadata.mediaId)
      || null;
    const mediaItemId = o.mediaItemId
      || (o.audioMetadata && o.audioMetadata.mediaItemId)
      || null;
    const providerDeliveryClaim = claimProviderDelivery(rootDir, o, {
      provider,
      providerUserId,
      messageId: o.messageId || null,
      sourceMessageId,
      route: o.providerDeliveryRoute || source,
      messageType,
      now: tsIso
    });
    activeProviderDeliveryClaim = providerDeliveryClaim;

    if (providerDeliveryClaim && providerDeliveryClaim.duplicate) {
      return buildDuplicateProviderDeliveryResult({
        sourceMessageId,
        providerDeliveryKeyHash: providerDeliveryClaim.deliveryContext
          && providerDeliveryClaim.deliveryContext.deliveryKeyHash || null,
        mediaId,
        mediaItemId,
        messageType
      });
    }

    let userId = o.userId ? auth.assertKnownUser(rootDir, o.userId, { label: 'processMessage userId' }) : null;
    let identityWasMissing = false;
    if (!userId && provider !== 'cli' && providerUserId) {
      userId = auth.resolveUserByIdentity(rootDir, provider, providerUserId);
      if (!userId) identityWasMissing = true;
    }

    if (!userId) {
      if (identityWasMissing) {
        const code = router.detectInviteCode(inputText);
        if (code) {
          const r = auth.linkIdentityToUser(rootDir, provider, providerUserId, code, { now: tsIso });
          if (r.ok) {
            userId = r.identity.userId;
            const grant = r.grant || access.createAccessGrant(rootDir, {
              userId,
              provider,
              providerUserId,
              code: r.invite && r.invite.code,
              grantDays: r.invite && r.invite.grantDays || 30,
              now: tsIso
            });
            const u = auth.getUser(rootDir, userId) || { displayName: userId };
            appendEvent(rootDir, userId, dateStr, {
              eventId: newEventId(),
              timestamp: tsIso,
              type: 'invite_code_linked',
              source,
              provider,
              providerUserId,
              messageType,
              rawMessage,
              transcribedText: messageType === 'audio' ? inputText : null,
              transcriptionConfidence: o.transcriptionConfidence || null,
              parsed: { code },
              result: { ok: true, userId, grantId: grant.grantId, expiresAt: grant.expiresAt }
            });
            return {
              ok: true,
              userId,
              intent: 'invite_code_linked',
              responseText: responses.trialAccessActivated(u.displayName, r.invite && r.invite.grantDays || 30)
            };
          }
          return {
            ok: false,
            userId: null,
            intent: 'invite_code_failed',
            responseText: responses.inviteCodeBad()
          };
        }
        return {
          ok: true,
          userId: null,
          intent: 'await_invite_code',
          responseText: responses.inviteCodePrompt()
        };
      }
      return {
        ok: false,
        userId: null,
        intent: 'no_user',
        responseText: responses.devError('no userId resolved')
      };
    }

    if (!directUserMode && provider !== 'cli' && providerUserId) {
      const currentCode = router.detectInviteCode(inputText);
      const accessState = access.requireAccessOrInviteCode(rootDir, {
        provider,
        providerUserId,
        message: inputText,
        now: tsIso
      });
      if (!accessState.ok) {
        if (currentCode) {
          const renewed = access.renewAccessWithCode(rootDir, {
            provider,
            providerUserId,
            code: currentCode,
            now: tsIso
          });
          if (renewed.ok) {
            appendEvent(rootDir, renewed.userId, dateStr, {
              eventId: newEventId(),
              timestamp: tsIso,
              type: 'access_renewed',
              source,
              provider,
              providerUserId,
              messageType,
              rawMessage,
              transcribedText: messageType === 'audio' ? inputText : null,
              transcriptionConfidence: o.transcriptionConfidence || null,
              parsed: { code: currentCode },
              result: { ok: true, userId: renewed.userId, grantId: renewed.grant.grantId, expiresAt: renewed.grant.expiresAt }
            });
            return {
              ok: true,
              userId: renewed.userId,
              intent: 'access_renewed',
              responseText: responses.accessRenewed(renewed.grant.grantDays || 30)
            };
          }
          return {
            ok: false,
            userId,
            intent: 'invite_code_failed',
            responseText: responses.inviteCodeBad()
          };
        }
        const allowWithoutAccess =
          router.isOptOut(inputText)
          || !!router.detectOnboardingHelp(inputText)
          || !!safety.checkText(rootDir, inputText);
        if (!allowWithoutAccess) {
          appendEvent(rootDir, userId, dateStr, {
            eventId: newEventId(),
            timestamp: tsIso,
            type: 'access_denied',
            source,
            provider,
            providerUserId,
            messageType,
            rawMessage,
            transcribedText: messageType === 'audio' ? inputText : null,
            transcriptionConfidence: o.transcriptionConfidence || null,
            parsed: { message: inputText },
            result: { ok: false, reason: accessState.reason || accessState.status || 'access_required' }
          });
          return {
            ok: false,
            userId,
            intent: 'access_required',
            responseText: accessRequiredResponseText(accessState)
          };
        }
      }
    }

    let ctxData;
    try {
      ctxData = profile.load(rootDir, userId);
    } catch (err) {
      console.error(`[message_processor] cannot load user ${userId}: ${err.message}`);
      return { ok: false, userId, intent: 'load_failed', responseText: responses.devError('profile load failed') };
    }
    const goals = ctxData.effectiveGoals || ctxData.goals;
    const prefs = ctxData.preferences;
    const defaults = nutrition.loadDefaults(rootDir);

    const safetyHit = safety.checkText(rootDir, inputText);
    if (safetyHit) {
      appendEvent(rootDir, userId, dateStr, {
        eventId: newEventId(),
        timestamp: tsIso,
        type: `safety_${safetyHit.kind}`,
        source,
        provider,
        providerUserId,
        messageType,
        rawMessage,
        transcribedText: messageType === 'audio' ? inputText : null,
        transcriptionConfidence: o.transcriptionConfidence || null,
        parsed: safetyHit,
        result: { handled: 'safety' }
      });
      return {
        ok: true,
        userId,
        intent: `safety_${safetyHit.kind}`,
        responseText: responses.safetyMessage(safetyHit.kind)
      };
    }

  // For image messages: create pending meal estimate without routing through text router.
  if (messageType === 'image') {
    const imgNormalized = o._imageNormalized || null;
    const caption = o.imageCaption || (imgNormalized && imgNormalized.caption) || null;
    const mediaRef = o.imageMetadata || (imgNormalized && imgNormalized.mediaRef) || null;
    const sourceMessageId = o.sourceMessageId || o.messageId || (mediaRef && mediaRef.sourceMessageId) || null;
    const mediaId = (mediaRef && mediaRef.mediaId) || null;
    const photoAttemptId = o.photoAttemptId || newPhotoAttemptId();
    const requestedMediaDownloadMode = o.mediaDownloadMode || process.env.VERA_MEDIA_DOWNLOAD_MODE || null;
    const requestedFoodPhotoMode = o.foodPhotoAnalysisMode
      || o.imageAnalysisMode
      || process.env.VERA_FOOD_PHOTO_ANALYSIS_MODE
      || process.env.VERA_IMAGE_ANALYSIS_MODE
      || null;
    const useAsyncImagePipeline = mediaIntake.requestedLiveMediaMode({
      mediaDownloadMode: requestedMediaDownloadMode
    }) || mediaIntake.requestedLivePhotoAnalysisMode({
      foodPhotoAnalysisMode: requestedFoodPhotoMode,
      imageAnalysisMode: requestedFoodPhotoMode
    });

    pendingActions.ensurePendingActionsFile(rootDir, userId);

    const mediaIntakeOpts = {
      mediaDownloadMode: o.mediaDownloadMode || null,
      rootDir,
      userId,
      providerUserId,
      sourceMessageId,
      photoAttemptId,
      imageAnalysisMode: o.imageAnalysisMode || null,
      foodPhotoAnalysisMode: o.foodPhotoAnalysisMode || null,
      foodPhotoQualityMode: o.foodPhotoQualityMode || process.env.VERA_FOOD_PHOTO_QUALITY_MODE || null,
      foodPhotoModel: o.foodPhotoModel || process.env.VERA_FOOD_PHOTO_MODEL || null,
      foodPhotoFastModel: o.foodPhotoFastModel || process.env.VERA_FOOD_PHOTO_FAST_MODEL || null,
      foodPhotoProModel: o.foodPhotoProModel || process.env.VERA_FOOD_PHOTO_PRO_MODEL || null,
      foodPhotoTimeoutMs: o.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      timeoutMs: o.timeoutMs || o.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      allowLiveNetwork: o.allowLiveNetwork != null ? o.allowLiveNetwork : o.metaAllowLiveNetwork,
      metaAllowLiveNetwork: o.metaAllowLiveNetwork,
      metaAccessToken: o.metaAccessToken,
      mediaFetchImpl: o.mediaFetchImpl || null,
      visionFetchImpl: o.visionFetchImpl || null,
      visionClient: o.visionClient || null
    };

    const estimateInput = {
      messageType: 'image',
      provider,
      providerUserId,
      mediaRef,
      caption,
      source,
      sourceMessageId,
      mediaId,
      photoAttemptId
    };

    function finalizePhotoAnalysis(estimate) {
      if (!isCurrentPhotoAttemptOwner(o, provider, providerUserId, photoAttemptId)) {
        const supersededEstimate = Object.assign({}, estimate, {
          sourceMessageId,
          mediaId: mediaId || estimate.mediaId || null,
          mediaItemId: estimate.mediaItemId || null,
          photoAttemptId,
          correlation: buildPhotoCorrelation({
            sourceMessageId,
            mediaId: mediaId || estimate.mediaId || null,
            mediaItemId: estimate.mediaItemId || null,
            photoAttemptId
          })
        });
        appendEvent(rootDir, userId, dateStr, {
          eventId: newEventId(),
          timestamp: tsIso,
          type: 'photo_analysis_superseded',
          source,
          provider,
          providerUserId,
          messageType,
          rawMessage,
          parsed: { estimate: supersededEstimate },
          result: { ok: true, pendingCreated: false, superseded: true }
        });
        return {
          ok: true,
          userId,
          intent: 'photo_analysis_superseded',
          responseText: '',
          photoAnalysis: supersededEstimate
        };
      }

      const estimateCorrelation = buildPhotoCorrelation({
        sourceMessageId,
        mediaId: mediaId || estimate.mediaId || null,
        mediaItemId: estimate.mediaItemId || null,
        photoAttemptId
      });
      const correlatedEstimate = Object.assign({}, estimate, estimateCorrelation, {
        correlation: estimateCorrelation
      });
      const decision = mediaIntake.buildPhotoAnalysisDecision(correlatedEstimate);
      if (!decision.createPending) {
        const supersededPending = pendingActions.supersedePendingActions(rootDir, userId, {
          type: 'photo_meal_estimate',
          now: tsIso,
          reason: 'newer_photo_attempt_closed_pending',
          supersededByPhotoAttemptId: photoAttemptId,
          supersededBySourceMessageId: sourceMessageId,
          supersededByMediaId: estimateCorrelation.mediaId
        });
        appendEvent(rootDir, userId, dateStr, {
          eventId: newEventId(),
          timestamp: tsIso,
          type: decision.intent,
          source,
          provider,
          providerUserId,
          messageType,
          rawMessage,
          parsed: {
            estimate: correlatedEstimate,
            supersededPendingIds: supersededPending.map(item => item.pendingId)
          },
          result: {
            ok: true,
            pendingCreated: false,
            supersededPendingCount: supersededPending.length
          }
        });
        emitUnifiedSemanticEventShadowTrace({
          kind: 'photo',
          rootDir,
          ctx: {
            rootDir,
            userId,
            provider,
            providerUserId,
            tsIso,
            dateStr,
            semanticCapabilityShadowMode: o.semanticCapabilityShadowMode || null,
            semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
            semanticCapabilityShadowAdapter: o.semanticCapabilityShadowAdapter || null,
            semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
            semanticCapabilityFetch: o.semanticCapabilityFetch || null,
            semanticCapabilityModel: o.semanticCapabilityModel || null,
            semanticCapabilityShadowTimeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
            semanticCapabilityShadowTraceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
              ? o.semanticCapabilityShadowTraceSink
              : null
          },
          photoAnalysis: correlatedEstimate,
          photoDecision: decision,
          pendingAction: null
        });
        emitSemanticCapabilityShadowTrace({
          kind: 'photo',
          rootDir,
          ctx: {
            rootDir,
            userId,
            provider,
            providerUserId,
            tsIso,
            dateStr,
            semanticCapabilityShadowMode: o.semanticCapabilityShadowMode || null,
            semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
            semanticCapabilityShadowAdapter: o.semanticCapabilityShadowAdapter || null,
            semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
            semanticCapabilityFetch: o.semanticCapabilityFetch || null,
            semanticCapabilityModel: o.semanticCapabilityModel || null,
            semanticCapabilityShadowTimeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
            semanticCapabilityShadowTraceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
              ? o.semanticCapabilityShadowTraceSink
              : null
          },
          photoAnalysis: correlatedEstimate,
          photoDecision: decision,
          pendingAction: null,
          capabilityContext: {
            currentMessageModality: 'image',
            accessState: 'active',
            safetyState: 'clear'
          },
          shadowMode: o.semanticCapabilityShadowMode || null,
          semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
          adapter: o.semanticCapabilityShadowAdapter || null,
          semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
          fetch: o.semanticCapabilityFetch || null,
          semanticCapabilityModel: o.semanticCapabilityModel || null,
          timeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
          traceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
            ? o.semanticCapabilityShadowTraceSink
            : null
        });
        return {
          ok: true,
          userId,
          intent: decision.intent,
          responseText: decision.responseText,
          photoAnalysis: correlatedEstimate
        };
      }

      const pendingAction = pendingActions.createPendingAction(rootDir, userId, {
        type: 'photo_meal_estimate',
        source,
        provider,
        providerUserId,
        idempotencyKey: providerDeliveryClaim
          && providerDeliveryClaim.deliveryContext
          && providerDeliveryClaim.deliveryContext.deliveryKeyHash || null,
        sourceMessageId,
        mediaId: estimateCorrelation.mediaId,
        photoAttemptId,
        estimate: {
          ok: correlatedEstimate.ok,
          photoType: correlatedEstimate.photoType,
          isFoodLikely: correlatedEstimate.isFoodLikely,
          foodDetected: correlatedEstimate.foodDetected,
          mealName: correlatedEstimate.mealName,
          visibleItems: Array.isArray(correlatedEstimate.visibleItems)
            ? JSON.parse(JSON.stringify(correlatedEstimate.visibleItems))
            : [],
          caloriesMin: correlatedEstimate.caloriesMin,
          caloriesMax: correlatedEstimate.caloriesMax,
          proteinEstimateG: correlatedEstimate.proteinEstimateG != null ? correlatedEstimate.proteinEstimateG : null,
          fatEstimateG: correlatedEstimate.fatEstimateG != null ? correlatedEstimate.fatEstimateG : null,
          carbsEstimateG: correlatedEstimate.carbsEstimateG != null ? correlatedEstimate.carbsEstimateG : null,
          portionAssessment: correlatedEstimate.portionAssessment || null,
          portionConfidence: correlatedEstimate.portionConfidence != null ? correlatedEstimate.portionConfidence : null,
          calorieReasoningShort: correlatedEstimate.calorieReasoningShort || null,
          itemCalorieBreakdown: Array.isArray(correlatedEstimate.itemCalorieBreakdown)
            ? JSON.parse(JSON.stringify(correlatedEstimate.itemCalorieBreakdown))
            : [],
          confidence: correlatedEstimate.confidence,
          uncertaintyLevel: correlatedEstimate.uncertaintyLevel || 'medium',
          uncertainties: correlatedEstimate.uncertainties || [],
          totalAnalysisDurationMs: Number.isFinite(correlatedEstimate.totalAnalysisDurationMs) ? correlatedEstimate.totalAnalysisDurationMs : null,
          mediaDownloadDurationMs: Number.isFinite(correlatedEstimate.mediaDownloadDurationMs) ? correlatedEstimate.mediaDownloadDurationMs : null,
          analyzerDurationMs: Number.isFinite(correlatedEstimate.analyzerDurationMs) ? correlatedEstimate.analyzerDurationMs : null,
          requestAttempts: Array.isArray(correlatedEstimate.requestAttempts)
            ? JSON.parse(JSON.stringify(correlatedEstimate.requestAttempts))
            : [],
          sourceMessageId,
          mediaId: estimateCorrelation.mediaId,
          mediaItemId: estimateCorrelation.mediaItemId,
          photoAttemptId
        },
        raw: {
          messageType: 'image',
          caption,
          mediaRef: mediaRef ? {
            mediaId: mediaRef.mediaId || null,
            mimeType: mediaRef.mimeType || null,
            sha256: mediaRef.sha256 || null,
            sourceMessageId,
            providerHints: mediaRef.providerHints || null
          } : null
        },
        mediaItemId: correlatedEstimate.mediaItemId || null,
        mediaLocalPath: correlatedEstimate.mediaLocalPath || null,
        mediaExpiresAt: correlatedEstimate.mediaExpiresAt || null,
        analysisMode: correlatedEstimate.analysisMode || null,
        estimateSource: correlatedEstimate.estimateSource || null,
        supersedeExisting: {
          type: 'photo_meal_estimate',
          reason: 'newer_photo_pending_created'
        }
      });
      const pendingCorrelation = buildPhotoCorrelation({
        sourceMessageId,
        mediaId: estimateCorrelation.mediaId,
        mediaItemId: correlatedEstimate.mediaItemId || null,
        photoAttemptId,
        pendingId: pendingAction.pendingId
      });
      if (pendingAction.estimate && typeof pendingAction.estimate === 'object') {
        pendingAction.estimate.pendingId = pendingAction.pendingId;
        pendingAction.estimate.correlation = pendingCorrelation;
      }
      pendingAction.correlation = pendingCorrelation;

      appendEvent(rootDir, userId, dateStr, {
        eventId: newEventId(),
        timestamp: tsIso,
        type: 'photo_meal_estimate_pending',
        source,
        provider,
        providerUserId,
        messageType,
        rawMessage,
        parsed: {
          pendingId: pendingAction.pendingId,
          estimate: pendingAction.estimate,
          supersedesPendingIds: pendingAction.supersedesPendingIds || []
        },
        result: {
          ok: true,
          pendingId: pendingAction.pendingId,
          supersededPendingCount: Array.isArray(pendingAction.supersedesPendingIds)
            ? pendingAction.supersedesPendingIds.length
            : 0
        }
      });
      emitUnifiedSemanticEventShadowTrace({
        kind: 'photo',
        rootDir,
        ctx: {
          rootDir,
          userId,
          provider,
          providerUserId,
          tsIso,
          dateStr,
          semanticCapabilityShadowMode: o.semanticCapabilityShadowMode || null,
          semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
          semanticCapabilityShadowAdapter: o.semanticCapabilityShadowAdapter || null,
          semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
          semanticCapabilityFetch: o.semanticCapabilityFetch || null,
          semanticCapabilityModel: o.semanticCapabilityModel || null,
          semanticCapabilityShadowTimeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
          semanticCapabilityShadowTraceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
            ? o.semanticCapabilityShadowTraceSink
            : null
        },
        photoAnalysis: Object.assign({}, correlatedEstimate, {
          pendingId: pendingAction.pendingId,
          correlation: pendingCorrelation
        }),
        photoDecision: decision,
        pendingAction
      });
      emitSemanticCapabilityShadowTrace({
        kind: 'photo',
        rootDir,
        ctx: {
          rootDir,
          userId,
          provider,
          providerUserId,
          tsIso,
          dateStr,
          semanticCapabilityShadowMode: o.semanticCapabilityShadowMode || null,
          semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
          semanticCapabilityShadowAdapter: o.semanticCapabilityShadowAdapter || null,
          semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
          semanticCapabilityFetch: o.semanticCapabilityFetch || null,
          semanticCapabilityModel: o.semanticCapabilityModel || null,
          semanticCapabilityShadowTimeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
          semanticCapabilityShadowTraceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
            ? o.semanticCapabilityShadowTraceSink
            : null
        },
        photoAnalysis: Object.assign({}, correlatedEstimate, {
          pendingId: pendingAction.pendingId,
          correlation: pendingCorrelation
        }),
        photoDecision: decision,
        pendingAction,
        capabilityContext: {
          currentMessageModality: 'image',
          hasActivePending: true,
          pendingStatus: pendingAction.status || 'awaiting_confirmation',
          pendingType: pendingAction.type || 'photo_meal_estimate',
          awaitingConfirmation: true,
          accessState: 'active',
          safetyState: 'clear'
        },
        shadowMode: o.semanticCapabilityShadowMode || null,
        semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
        adapter: o.semanticCapabilityShadowAdapter || null,
        semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
        fetch: o.semanticCapabilityFetch || null,
        semanticCapabilityModel: o.semanticCapabilityModel || null,
        timeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
        traceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
          ? o.semanticCapabilityShadowTraceSink
          : null
      });

      return {
        ok: true,
        userId,
        intent: 'photo_meal_estimate_pending',
        responseText: decision.responseText,
        pendingAction,
        photoAnalysis: Object.assign({}, correlatedEstimate, {
          pendingId: pendingAction.pendingId,
          correlation: pendingCorrelation
        })
      };
    }

    if (useAsyncImagePipeline) {
      return mediaIntake.createImageMealEstimateAsync(estimateInput, mediaIntakeOpts)
        .then(finalizePhotoAnalysis);
    }

    return finalizePhotoAnalysis(
      mediaIntake.createImageMealEstimateStub(estimateInput, mediaIntakeOpts)
    );
  }

  const profileSemanticInput = {
    source,
    rawText: routingMode.routeAsText ? null : rawMessage,
    transcribedText: routingMode.routeAsText ? inputText : null,
    messageType: routingMode.effectiveSemanticMessageType,
    provider,
    providerUserId,
    metadata: {
      audioMetadata: o.audioMetadata || null,
      transcriptionConfidence: o.transcriptionConfidence || null,
      sourceMessageId,
      mediaId,
      mediaItemId,
      originalMessageType: routingMode.originalMessageType,
      effectiveSemanticMessageType: routingMode.effectiveSemanticMessageType,
      routeAsText: routingMode.routeAsText
    }
  };
    const profileSemanticOptions = {
      profileSemanticMode,
      geminiClient: o.profileGeminiClient || o.geminiClient || null
    };
    const traceSession = langsmithTrace.createMessageTraceSession({
      traceMode: o.langsmithTraceMode || null,
      langsmithClient: o.langsmithTraceClient || o.langsmithClient || null,
      provider,
      providerUserId,
      userId,
      messageType,
      originalMessageType: routingMode.originalMessageType,
      effectiveSemanticMessageType: routingMode.effectiveSemanticMessageType,
      nowIso: tsIso,
      sourceMessageId,
      textLength: inputText.length,
      transcriptLength: messageType === 'audio' ? inputText.length : null,
      hasTranscript: messageType === 'audio' && !!inputText.trim()
    });
    const localTraceContext = localStructuredTrace.makeLocalTraceContext({
      rootDir,
      provider,
      providerUserId,
      messageType,
      providerMessageId: sourceMessageId,
      providerDeliveryKeyHash: providerDeliveryClaim
        && providerDeliveryClaim.deliveryContext
        && providerDeliveryClaim.deliveryContext.deliveryKeyHash || null,
      text: inputText
    });
    const optionContext = o.context && typeof o.context === 'object' ? o.context : {};
    const ownerOrderingTraceSink = typeof o.ownerOrderingTraceSink === 'function'
      ? o.ownerOrderingTraceSink
      : (typeof optionContext.ownerOrderingTraceSink === 'function'
        ? optionContext.ownerOrderingTraceSink
        : null);
    const ownerOrderingTrace = (o.ownerOrderingTraceTestOnly === true
      || optionContext.ownerOrderingTraceTestOnly === true)
      && ownerOrderingTraceSink
        ? { enabled: true, sink: ownerOrderingTraceSink }
        : null;
    const ctx = {
      rootDir,
      userId,
      provider,
      providerUserId,
      messageType,
      originalMessageType: routingMode.originalMessageType,
      effectiveSemanticMessageType: routingMode.effectiveSemanticMessageType,
      routeAsText: routingMode.routeAsText,
      rawMessage,
      inputText,
      semanticMode,
    profileSemanticMode,
    mealSemanticMode,
    tsIso,
    dateStr,
      source,
      identityWasMissing,
      goals,
      prefs,
      defaults,
      transcriptionConfidence: o.transcriptionConfidence || null,
      audioMetadata: o.audioMetadata || null,
      sourceMessageId,
      providerDeliveryKeyHash: providerDeliveryClaim
        && providerDeliveryClaim.deliveryContext
        && providerDeliveryClaim.deliveryContext.deliveryKeyHash || null,
      mediaId,
      mediaItemId,
      semanticFinalizationMode: o.semanticFinalizationMode != null ? o.semanticFinalizationMode : null,
      semanticCapabilityShadowMode: o.semanticCapabilityShadowMode || null,
      semanticCapabilityAdapterMode: o.semanticCapabilityAdapterMode || null,
      reportPromotionMode: o.reportPromotionMode != null ? o.reportPromotionMode : null,
      semanticCapabilityShadowAdapter: o.semanticCapabilityShadowAdapter || null,
      semanticCapabilityLlmClient: o.semanticCapabilityLlmClient || null,
      semanticCapabilityFetch: o.semanticCapabilityFetch || null,
      semanticCapabilityModel: o.semanticCapabilityModel || null,
      semanticCapabilityShadowTimeoutMs: o.semanticCapabilityShadowTimeoutMs || null,
      semanticCapabilityShadowTraceSink: typeof o.semanticCapabilityShadowTraceSink === 'function'
        ? o.semanticCapabilityShadowTraceSink
        : null,
      orchShadowCapabilityProjectionSink: typeof (o.context && o.context.orchShadowCapabilityProjectionSink) === 'function'
        ? o.context.orchShadowCapabilityProjectionSink
        : (typeof o.orchShadowCapabilityProjectionSink === 'function'
          ? o.orchShadowCapabilityProjectionSink
          : null),
      langsmithTrace: traceSession,
      localStructuredTrace: localTraceContext,
      ownerOrderingTrace
    };
    maybeRecordLangsmithDiagnosticEvent(ctx, 'inbound_message_received', buildDiagnosticInboundSummary(ctx));
    maybeRecordLangsmithDiagnosticEvent(ctx, 'modality_resolution', buildDiagnosticModalitySummary(ctx));
    if (useAsyncMealBridge === true) {
      appendLocalStructuredTrace(ctx, 'processMessageAsync_enter', {
        provider,
        messageType,
        inboundMessageType: routingMode.originalMessageType,
        routeSource: source,
        text: inputText
      });
      appendLocalStructuredTrace(ctx, 'gate_snapshot', {
        provider,
        messageType,
        localStructuredTraceMode: localTraceContext.mode || localStructuredTrace.TRACE_MODE_OFF,
        reportPromotionMode: reportPromotionDelegation.getReportPromotionDelegationMode(
          o.reportPromotionMode != null ? o.reportPromotionMode : process.env
        ),
        semanticFinalizationMode: universalSemanticFinalization.getUniversalSemanticFinalizationMode(
          o.semanticFinalizationMode != null ? o.semanticFinalizationMode : process.env
        ),
        shadowMode: semanticCapabilityShadowRuntime.getShadowMode(
          o.semanticCapabilityShadowMode != null ? o.semanticCapabilityShadowMode : process.env.VERA_S6E_CAPABILITY_SHADOW_MODE
        ),
        capabilityAdapterMode: semanticCapabilityShadowRuntime.getCapabilityAdapterMode(
          o.semanticCapabilityAdapterMode
        ),
        timeoutMs: semanticCapabilityShadowRuntime.resolveCapabilityAdapterTimeoutMs(
          o.semanticCapabilityShadowTimeoutMs != null
            ? o.semanticCapabilityShadowTimeoutMs
            : process.env.VERA_S6E_CAPABILITY_ADAPTER_TIMEOUT_MS
        ),
        capabilityApiKeyPresent: !!String(
          process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''
        ).trim()
      });
    }
    if (messageType === 'audio') {
      const voiceExecutionDecision = voice.shouldExecuteVoiceTranscript({
        messageType,
        transcriptionOk: o.transcriptionOk,
        transcriptionMode: o.transcriptionMode || o.voiceTranscriptionMode || null,
        transcribedText: inputText,
        transcriptionConfidence: o.transcriptionConfidence || null,
        transcriptionWarnings: o.transcriptionWarnings || null,
        transcriptionRefusalReason: o.transcriptionRefusalReason || null,
        transcriptionDiagnostic: o.transcriptionDiagnostic || null
      });
      if (!voiceExecutionDecision.ok) {
        return blockUnsafeVoiceTranscript(ctx, voiceExecutionDecision);
      }
    }
    const maybeProfileSemanticResult = profileSemanticParser(profileSemanticInput, profileSemanticOptions);
    if (isPromiseLike(maybeProfileSemanticResult)) {
      return maybeProfileSemanticResult.then(profileSemanticResult =>
        useAsyncMealBridge
          ? continueProcessMessageAsync(ctx, o, profileSemanticResult)
          : continueProcessMessage(ctx, o, profileSemanticResult)
      );
    }
    if (useAsyncMealBridge) {
      return continueProcessMessageAsync(ctx, o, maybeProfileSemanticResult);
    }
    return continueProcessMessage(ctx, o, maybeProfileSemanticResult);
  }

  let result;
  try {
    result = runWithResolvedNow();
  } catch (err) {
    if (activeProviderDeliveryClaim) {
      providerDeliveryLedger.finalizeDelivery(rootDir, activeProviderDeliveryClaim, {
        ok: false,
        status: 'failed',
        canonicalEffect: 'none'
      }, { now: o.now });
    }
    if (o.now) time.setNowOverride(previousNowOverride);
    throw err;
  }
  if (isPromiseLike(result)) {
    return result
      .then(value => {
        if (activeProviderDeliveryClaim) {
          finalizeClaimWithResult(rootDir, activeProviderDeliveryClaim, value, o.now);
        }
        return value;
      }, err => {
        if (activeProviderDeliveryClaim) {
          providerDeliveryLedger.finalizeDelivery(rootDir, activeProviderDeliveryClaim, {
            ok: false,
            status: 'failed',
            canonicalEffect: 'none'
          }, { now: o.now });
        }
        throw err;
      })
      .finally(() => {
        if (o.now) time.setNowOverride(previousNowOverride);
      });
  }
  if (activeProviderDeliveryClaim) {
    finalizeClaimWithResult(rootDir, activeProviderDeliveryClaim, result, o.now);
  }
  if (o.now) time.setNowOverride(previousNowOverride);
  return result;
}

function processMessage(opts) {
  return processMessageCore(opts, profileSemantic.parseProfileSemanticInput, false);
}

async function processMessageAsync(opts) {
  return processMessageCore(opts, profileSemantic.parseProfileSemanticInputAsync, true);
}

module.exports = { processMessage, processMessageAsync, eventLogPath };
