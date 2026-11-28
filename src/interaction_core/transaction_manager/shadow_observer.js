'use strict';

const crypto = require('crypto');

const contracts = require('./contracts');
const transactionManager = require('./transaction_manager');
const shadowTrace = require('./shadow_trace');

const APPROVAL_INTENTS = new Set([
  'confirm_pending',
  'meal_confirm'
]);

const ABORT_INTENTS = new Set([
  'cancel_pending',
  'meal_cancel'
]);

const REPORT_INTENTS = new Set([
  'report',
  'weekly_report'
]);

const CORRECT_INTENTS = new Set([
  'meal_correction',
  'meal_delete',
  'profile_update'
]);

const NEW_LOG_INTENTS = new Set([
  'meal_log',
  'weight_log',
  'activity_log',
  'sleep_start',
  'sleep_end'
]);

const DESTRUCTIVE_HINT_CODES = new Set([
  'delete_latest_meal'
]);

const PENDING_HINT_CODES = new Set([
  'cancel_pending',
  'confirm_pending'
]);

const WRITE_HINT_CODES = new Set([
  'record_meal',
  'update_profile'
]);

function normalizeText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 64).toLowerCase();
  return /^[a-z0-9_:-]+$/.test(bounded) ? bounded : null;
}

function hashRef(prefix, value) {
  const text = normalizeText(value);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
}

function bool(value) {
  return value === true;
}

function resolveModalityToken(value) {
  const rawToken = normalizeToken(value, 16);
  const token = rawToken === 'audio' ? 'voice' : rawToken;
  return contracts.MODALITY_TOKENS.includes(token) ? token : 'unknown';
}

function resolveRouteIntent(route, response) {
  const routeIntent = normalizeToken(route && route.intent, 48);
  if (routeIntent) return routeIntent;
  return normalizeToken(response && response.intent, 48);
}

function resolveHandledToken(response) {
  return normalizeToken(response && response.result && response.result.handled, 64);
}

function resolveSemanticClass(semantic, route, response) {
  const semanticIntent = normalizeToken(semantic && semantic.intent, 48);
  if (semanticIntent) return semanticIntent;
  const routeSemanticIntent = normalizeToken(route && route.semanticResult && route.semanticResult.intent, 48);
  if (routeSemanticIntent) return routeSemanticIntent;
  return normalizeToken(response && response.intent, 48);
}

function resolveRequestedActionHintCode(routeIntent) {
  if (!routeIntent) return null;
  switch (routeIntent) {
    case 'meal_log':
      return 'record_meal';
    case 'confirm_pending':
    case 'meal_confirm':
      return 'confirm_pending';
    case 'cancel_pending':
    case 'meal_cancel':
      return 'cancel_pending';
    case 'report':
      return 'build_daily_report';
    case 'weekly_report':
      return 'build_weekly_report';
    case 'meal_delete':
      return 'delete_latest_meal';
    case 'profile_update':
      return 'update_profile';
    default:
      return routeIntent;
  }
}

function resolveUserActionType(routeIntent) {
  if (APPROVAL_INTENTS.has(routeIntent)) return 'confirm';
  if (ABORT_INTENTS.has(routeIntent)) return 'cancel';
  if (REPORT_INTENTS.has(routeIntent)) return 'ask_report';
  if (CORRECT_INTENTS.has(routeIntent)) return 'correct';
  if (NEW_LOG_INTENTS.has(routeIntent)) return 'new_log';
  return 'unknown';
}

function resolveTargetRelation(state, requestedActionHintCode) {
  const activePending = state && state.activePending && typeof state.activePending === 'object'
    ? state.activePending
    : null;
  const activeQuestion = state
    && state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion
    && typeof state.sessionStateSummary.activeQuestion === 'object'
      ? state.sessionStateSummary.activeQuestion
      : null;

  if (activePending) return 'active_pending';
  if (activeQuestion) return 'active_lifecycle';
  if (requestedActionHintCode === 'delete_latest_meal') return 'latest_canonical_meal';
  return 'none';
}

function resolveRiskClass(response, requestedActionHintCode, routeIntent) {
  const result = response && response.result && typeof response.result === 'object'
    ? response.result
    : {};

  if (DESTRUCTIVE_HINT_CODES.has(requestedActionHintCode)) return 'destructive';
  if (PENDING_HINT_CODES.has(requestedActionHintCode)) return 'pending_only';
  if (WRITE_HINT_CODES.has(requestedActionHintCode)) return 'confirm_then_write';
  if (bool(result.canonical_write) || routeIntent === 'profile_update') return 'confirm_then_write';
  if (bool(result.pending_mutation)) return 'pending_only';
  return 'no_write';
}

function resolveAmbiguityReason(routeIntent, handledToken) {
  if (routeIntent === 'fallback') return 'legacy_route_fallback';
  if (handledToken === 'fallback') return 'legacy_result_fallback';
  return null;
}

function buildActiveStateView(state) {
  const activePending = state && state.activePending && typeof state.activePending === 'object'
    ? state.activePending
    : null;
  const activeQuestion = state
    && state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion
    && typeof state.sessionStateSummary.activeQuestion === 'object'
      ? state.sessionStateSummary.activeQuestion
      : null;

  return {
    stateVersion: 'legacy_runtime_observation_v1',
    lifecyclePhase: normalizeToken(
      activeQuestion && activeQuestion.type
        || activePending && activePending.status
        || 'idle',
      48
    ) || 'idle',
    hasActivePending: !!activePending,
    hasActiveQuestion: !!activeQuestion,
    pendingState: normalizeToken(activePending && activePending.status, 48),
    lifecycleRef: hashRef(
      'lifecycle',
      activeQuestion && (activeQuestion.lifecycleId || activeQuestion.id)
        || activePending && activePending.pendingId
    )
  };
}

function buildEvidenceRefs(ctx, routeIntent, handledToken) {
  const refs = [];
  const deliveryHash = normalizeToken(ctx && ctx.providerDeliveryKeyHash, 96);
  const sourceRef = hashRef('source', ctx && ctx.sourceMessageId);
  const routeRef = routeIntent ? `route:${routeIntent}` : null;
  const handledRef = handledToken ? `handled:${handledToken}` : null;
  if (deliveryHash) refs.push(`delivery:${deliveryHash}`);
  if (sourceRef) refs.push(sourceRef);
  if (routeRef) refs.push(routeRef);
  if (handledRef) refs.push(handledRef);
  return refs;
}

function buildEvidenceSummary(routeIntent, handledToken, semanticClass) {
  const summaryTokens = [
    routeIntent,
    handledToken,
    semanticClass,
    'legacy_runtime_provenance'
  ].filter(Boolean);

  return {
    evidenceClass: 'legacy_runtime_provenance',
    summaryTokens,
    provenanceNote: 'legacy_route_metadata_is_evidence_only'
  };
}

function buildPreconditionInputs(state) {
  const activePending = state && state.activePending && typeof state.activePending === 'object'
    ? state.activePending
    : null;
  const activeQuestion = state
    && state.sessionStateSummary
    && state.sessionStateSummary.activeQuestion
    && typeof state.sessionStateSummary.activeQuestion === 'object'
      ? state.sessionStateSummary.activeQuestion
      : null;

  return {
    pendingRef: hashRef('pending', activePending && activePending.pendingId),
    targetRef: null,
    lifecycleRef: hashRef(
      'lifecycle',
      activeQuestion && (activeQuestion.lifecycleId || activeQuestion.id)
        || activePending && activePending.pendingId
    ),
    confirmationState: activePending
      ? normalizeToken(activePending && activePending.status, 48) || 'pending'
      : 'not_required',
    stateSnapshotRef: hashRef('state', JSON.stringify({
      pending: !!activePending,
      question: !!activeQuestion,
      pendingStatus: normalizeToken(activePending && activePending.status, 48),
      questionType: normalizeToken(activeQuestion && activeQuestion.type, 48)
    }))
  };
}

function buildIdempotencyContext(ctx, state, routeIntent, traceId) {
  const activePending = state && state.activePending && typeof state.activePending === 'object'
    ? state.activePending
    : null;
  const deliveryHash = normalizeToken(ctx && ctx.providerDeliveryKeyHash, 96);
  return {
    scope: 'shadow_observation',
    sourceRef: hashRef('source', ctx && ctx.sourceMessageId),
    deliveryRef: deliveryHash ? `delivery:${deliveryHash}` : null,
    pendingRef: hashRef('pending', activePending && activePending.pendingId),
    correlationRef: hashRef('corr', [traceId, routeIntent].filter(Boolean).join(':'))
  };
}

function buildTransactionObservation(args) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const ctx = safeArgs.ctx && typeof safeArgs.ctx === 'object' ? safeArgs.ctx : {};
  const state = safeArgs.state && typeof safeArgs.state === 'object' ? safeArgs.state : {};
  const response = safeArgs.response && typeof safeArgs.response === 'object' ? safeArgs.response : {};
  const route = safeArgs.route && typeof safeArgs.route === 'object' ? safeArgs.route : null;
  const semantic = safeArgs.semantic && typeof safeArgs.semantic === 'object' ? safeArgs.semantic : null;

  const routeIntent = resolveRouteIntent(route, response);
  const handledToken = resolveHandledToken(response);
  const semanticClass = resolveSemanticClass(semantic, route, response);
  const requestedActionHintCode = resolveRequestedActionHintCode(routeIntent);
  const traceId = shadowTrace.buildTraceId({
    timestamp: ctx.tsIso,
    modality: ctx.messageType,
    effectiveModality: ctx.effectiveSemanticMessageType || ctx.messageType,
    semanticClass,
    routeToken: routeIntent || handledToken,
    operationStatus: 'noop',
    blockedReason: null,
    holdReason: resolveAmbiguityReason(routeIntent, handledToken)
  });

  return {
    traceId,
    routeToken: routeIntent || handledToken,
    request: {
      schemaVersion: contracts.TRANSACTION_REQUEST_SCHEMA_VERSION,
      semanticDecisionEnvelopeRef: null,
      semanticDecisionSummary: {
        decisionClass: semanticClass || 'legacy_runtime_observation',
        decisionSummary: 'structured_runtime_provenance_only',
        decisionConfidence: 0,
        semanticSource: 'legacy_runtime_provenance',
        riskNote: 'requestedactionhint_non_authoritative'
      },
      userActionType: resolveUserActionType(routeIntent),
      targetRelation: resolveTargetRelation(state, requestedActionHintCode),
      targetConfidence: null,
      ambiguityReason: resolveAmbiguityReason(routeIntent, handledToken),
      riskClass: resolveRiskClass(response, requestedActionHintCode, routeIntent),
      activeStateView: buildActiveStateView(state),
      evidenceRefs: buildEvidenceRefs(ctx, routeIntent, handledToken),
      evidenceSummary: buildEvidenceSummary(routeIntent, handledToken, semanticClass),
      requestedActionHint: requestedActionHintCode
        ? {
          hintCode: requestedActionHintCode,
          source: 'legacy_runtime_provenance'
        }
        : null,
      preconditionInputs: buildPreconditionInputs(state),
      modality: resolveModalityToken(ctx.messageType),
      effectiveModality: resolveModalityToken(ctx.effectiveSemanticMessageType || ctx.messageType),
      idempotencyContext: buildIdempotencyContext(ctx, state, routeIntent, traceId)
    }
  };
}

function buildDiagnosticRequestSummary(request) {
  const safeRequest = request && typeof request === 'object' ? request : {};
  const activeStateView = safeRequest.activeStateView && typeof safeRequest.activeStateView === 'object'
    ? safeRequest.activeStateView
    : {};
  return {
    status: 'available',
    decisionOwner: 'tcore_shadow',
    decisionClass: normalizeToken(
      safeRequest.semanticDecisionSummary && safeRequest.semanticDecisionSummary.decisionClass,
      64
    ) || 'legacy_runtime_observation',
    userActionType: normalizeToken(safeRequest.userActionType, 32),
    targetRelation: normalizeToken(safeRequest.targetRelation, 32),
    riskClass: normalizeToken(safeRequest.riskClass, 32),
    modality: normalizeToken(safeRequest.modality, 16),
    effectiveModality: normalizeToken(safeRequest.effectiveModality, 16),
    activePending: !!activeStateView.hasActivePending,
    activeQuestion: !!activeStateView.hasActiveQuestion,
    pendingState: normalizeToken(activeStateView.pendingState, 48),
    lifecycleStage: normalizeToken(activeStateView.lifecyclePhase, 48),
    pendingRef: normalizeToken(safeRequest.preconditionInputs && safeRequest.preconditionInputs.pendingRef, 96),
    lifecycleRef: normalizeToken(activeStateView.lifecycleRef, 96),
    sourceRef: normalizeToken(safeRequest.idempotencyContext && safeRequest.idempotencyContext.sourceRef, 96),
    correlationRef: normalizeToken(safeRequest.idempotencyContext && safeRequest.idempotencyContext.correlationRef, 96)
  };
}

function buildDiagnosticPlanSummary(plan) {
  const safePlan = plan && typeof plan === 'object' ? plan : {};
  return {
    status: 'available',
    decisionOwner: 'tcore_shadow',
    emitter: 'tcore_shadow',
    operation: normalizeToken(safePlan.operation, 32) || 'noop',
    operationStatus: normalizeToken(safePlan.operationStatus, 32) || 'not_available',
    blockedReason: normalizeToken(safePlan.blockedReason, 64),
    holdReason: normalizeToken(safePlan.holdReason, 64),
    responseFamily: normalizeToken(
      safePlan.safeReplyDirective && safePlan.safeReplyDirective.replyClass,
      64
    )
  };
}

function observeMessageTransaction(args) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const mode = shadowTrace.getShadowMode(safeArgs.shadowMode);
  if (mode !== shadowTrace.SHADOW_MODE_TRACE_ONLY) {
    return {
      ok: true,
      mode,
      observed: false,
      traced: false
    };
  }

  try {
    const observation = buildTransactionObservation(safeArgs);
    const planned = transactionManager.planTransaction(observation.request);
    const traceResult = shadowTrace.recordShadowTrace({
      rootDir: safeArgs.rootDir,
      shadowMode: mode,
      timestamp: safeArgs.ctx && safeArgs.ctx.tsIso,
      traceId: observation.traceId,
      modality: observation.request.modality,
      effectiveModality: observation.request.effectiveModality,
      semanticClass: observation.request.semanticDecisionSummary
        && observation.request.semanticDecisionSummary.decisionClass,
      routeToken: observation.routeToken,
      operationStatus: planned.plan.operationStatus,
      blockedReason: planned.plan.blockedReason,
      holdReason: planned.plan.holdReason
    });
    return {
      ok: true,
      mode,
      observed: true,
      traced: traceResult && traceResult.written === true,
      request: planned.request,
      plan: planned.plan,
      diagnosticRequestSummary: buildDiagnosticRequestSummary(planned.request),
      diagnosticPlanSummary: buildDiagnosticPlanSummary(planned.plan),
      trace: traceResult
    };
  } catch (_err) {
    return {
      ok: false,
      mode,
      observed: false,
      traced: false,
      errorToken: 'shadow_observation_failed'
    };
  }
}

module.exports = {
  buildDiagnosticPlanSummary,
  buildDiagnosticRequestSummary,
  buildTransactionObservation,
  observeMessageTransaction
};
