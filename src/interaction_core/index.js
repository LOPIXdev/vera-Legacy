'use strict';

const crypto = require('crypto');

const { buildInteractionInput, validateInteractionInput } = require('./input_builder');
const { loadInteractionContext } = require('./context_loader');
const {
  buildStateOpsForLifecycle,
  buildFailSafeCleanupPlan,
  extractMealLifecycleContext
} = require('./state_facade');
const { buildResponsePlan } = require('./response_plan');
const { validateInteractionDecision } = require('./decision_validator');
const { buildSafeTrace, summarizeTrace } = require('./trace_builder');
const { selectExecutor } = require('./executor_router');
const { DECISION_SCHEMA_VERSION, createLifecycle } = require('./contracts/decision_schema');
const semanticCapabilityDecisionSchema = require('./semantic_capability_decision_schema');
const semanticCapabilityDecisionValidator = require('./semantic_capability_decision_validator');
const semanticCapabilityInputBuilder = require('./semantic_capability_input_builder');
const semanticCapabilityLlmAdapter = require('./semantic_capability_llm_adapter');
const unifiedSemanticCapabilityArbiter = require('./unified_semantic_capability_arbiter');
const semanticCapabilityShadowRuntime = require('./semantic_capability_shadow_runtime');
const {
  LIFECYCLE_FAMILY: MEAL_CLARIFICATION_FAMILY,
  MEAL_CLARIFICATION_STATES,
  planMealClarificationTransition
} = require('./lifecycle/meal_clarification_v2');

function buildDecisionId(traceId) {
  const base = typeof traceId === 'string' && traceId.trim() ? traceId.trim() : 'decision';
  const suffix = crypto.randomBytes(5).toString('hex');
  return `${base}_${suffix}`;
}

function createFallbackDecision(stopReason, extra) {
  const src = extra && typeof extra === 'object' ? extra : {};
  const lifecycle = createLifecycle(src.lifecycle);
  const decision = {
    schemaVersion: DECISION_SCHEMA_VERSION,
    decisionId: buildDecisionId(src.traceId),
    lifecycle,
    intentFamily: typeof src.intentFamily === 'string' && src.intentFamily.trim() ? src.intentFamily.trim() : 'fallback',
    contextRelation: typeof src.contextRelation === 'string' && src.contextRelation.trim() ? src.contextRelation.trim() : 'no_context',
    confidence: typeof src.confidence === 'number' ? src.confidence : 0.2,
    uncertainty: {
      level: src.uncertainty && src.uncertainty.level || 'high',
      reasons: Array.isArray(src.uncertainty && src.uncertainty.reasons)
        ? src.uncertainty.reasons.slice(0, 6)
        : [stopReason || 'fallback']
    },
    expectedExecutor: 'none',
    stateOps: Array.isArray(src.stateOps) ? src.stateOps.slice() : [],
    pendingOps: Array.isArray(src.pendingOps) ? src.pendingOps.slice() : [],
    writeIntent: typeof src.writeIntent === 'string' ? src.writeIntent : 'no_write',
    requiresConfirmation: src.requiresConfirmation === true,
    responsePlan: buildResponsePlan({
      family: src.responsePlanFamily || 'fallback',
      tone: src.tone || 'neutral',
      facts: src.facts || [],
      uncertainty: src.uncertainty || { level: 'high', reasons: [stopReason || 'fallback'] },
      safetyClass: src.safetyClass || 'normal'
    }),
    memoryCandidate: src.memoryCandidate || null,
    safetyClass: src.safetyClass || 'normal',
    trace: buildSafeTrace({
      traceId: src.traceId,
      origin: 'interaction_core.index',
      stage: 'fallback',
      inputRef: src.inputRef || null,
      safety: src.safety || null,
      lifecycle,
      pending: src.pending || null,
      notes: [stopReason || 'fallback']
    }),
    warnings: Array.isArray(src.warnings) ? src.warnings.slice(0, 8) : [],
    stopReason: stopReason || 'fallback'
  };
  decision.expectedExecutor = selectExecutor(decision);
  const validation = validateInteractionDecision(decision);
  if (!validation.ok) {
    throw new TypeError(validation.errors.join('; '));
  }
  return decision;
}

function mapPlannerWriteIntent(writeIntent) {
  switch (writeIntent) {
    case 'state_only':
      return 'state_only';
    case 'pending_only':
      return 'pending_only';
    case 'write_after_confirmation':
      return 'deferred_write_candidate';
    default:
      return 'no_write';
  }
}

function decideInteraction(input) {
  const inputValidation = validateInteractionInput(input);
  if (!inputValidation.ok) {
    throw new TypeError(inputValidation.errors.join('; '));
  }

  const context = loadInteractionContext(input);
  const activeLifecycle = context.stateSummary.activeLifecycle;
  const safetyStatus = input.safetyPrecheck && input.safetyPrecheck.status || 'clear';

  if (context.failSafe) {
    const cleanupPlan = buildFailSafeCleanupPlan(context.stateSummary);
    const lifecycle = activeLifecycle
      ? createLifecycle({
        family: activeLifecycle.family,
        state: activeLifecycle.state,
        active: false,
        source: activeLifecycle.source,
        nextState: 'failed_safe'
      })
      : createLifecycle({
        family: 'none',
        state: 'idle',
        active: false,
        source: 'state_facade'
      });

    return createFallbackDecision('state_mismatch_fail_safe', {
      traceId: input.traceId,
      lifecycle,
      contextRelation: 'state_mismatch_fail_safe',
      safetyClass: 'elevated',
      stateOps: cleanupPlan.stateOps.length
        ? cleanupPlan.stateOps
        : buildStateOpsForLifecycle({ lifecycle, stopReason: 'state_mismatch_fail_safe' }),
      pendingOps: cleanupPlan.pendingOps,
      facts: context.mismatch.reasons,
      warnings: context.mismatch.reasons,
      inputRef: input.inboundRef,
      safety: input.safetyPrecheck,
      pending: input.activePendingSummary
    });
  }

  if (safetyStatus !== 'clear') {
    const lifecycle = activeLifecycle
      ? createLifecycle({
        family: activeLifecycle.family,
        state: activeLifecycle.state,
        active: true,
        source: activeLifecycle.source
      })
      : createLifecycle({
        family: 'none',
        state: 'idle',
        active: false,
        source: 'safety_precheck'
      });
    const decision = createFallbackDecision('safety_boundary_passthrough', {
      traceId: input.traceId,
      lifecycle,
      intentFamily: 'safety_boundary',
      contextRelation: 'blocked_by_safety',
      confidence: 0.9,
      uncertainty: { level: 'low', reasons: ['safety_precheck_passthrough'] },
      responsePlanFamily: 'safety',
      safetyClass: input.safetyPrecheck.severity === 'high' ? 'medical_urgency' : 'elevated',
      facts: [safetyStatus],
      inputRef: input.inboundRef,
      safety: input.safetyPrecheck,
      pending: input.activePendingSummary
    });
    return decision;
  }

  const mealLifecycleContext = extractMealLifecycleContext({
    stateSummary: context.stateSummary
  });
  if (mealLifecycleContext && mealLifecycleContext.lifecycleFamily === MEAL_CLARIFICATION_FAMILY) {
    const transition = planMealClarificationTransition({
      currentState: mealLifecycleContext.currentState,
      draft: mealLifecycleContext.draft,
      event: {
        text: input.normalizedText,
        normalizedText: input.normalizedText
      },
      activeQuestion: mealLifecycleContext.activeQuestion,
      pendingSummary: mealLifecycleContext.pendingSummary,
      now: input.now
    });

    const lifecycle = createLifecycle({
      family: transition.lifecycle && transition.lifecycle.family || MEAL_CLARIFICATION_FAMILY,
      state: transition.lifecycle && transition.lifecycle.state || mealLifecycleContext.currentState || MEAL_CLARIFICATION_STATES.IDLE,
      active: transition.lifecycle && transition.lifecycle.active === true,
      source: transition.lifecycle && transition.lifecycle.source || 'meal_clarification_v2_sandbox',
      nextState: transition.lifecycle && transition.lifecycle.nextState || null
    });

    const responsePlan = buildResponsePlan(transition.responsePlan || {
      family: 'failed_safe',
      tone: 'neutral',
      facts: ['missing_transition_response_plan'],
      uncertainty: { level: 'high', reasons: ['missing_transition_response_plan'] },
      safetyClass: 'normal'
    });

    const decision = {
      schemaVersion: DECISION_SCHEMA_VERSION,
      decisionId: buildDecisionId(input.traceId),
      lifecycle,
      intentFamily: 'meal_clarification',
      contextRelation: mealLifecycleContext.contextRelationHint || 'active_lifecycle_resume',
      confidence: typeof transition.confidence === 'number'
        ? transition.confidence
        : input.normalizedText
          ? 0.88
          : 0.7,
      uncertainty: transition.responsePlan && transition.responsePlan.uncertainty
        || { level: 'medium', reasons: ['meal_clarification_v2_sandbox'] },
      expectedExecutor: transition.expectedExecutor || 'none',
      stateOps: Array.isArray(transition.stateOps) ? transition.stateOps.slice() : [],
      pendingOps: Array.isArray(transition.pendingOps) ? transition.pendingOps.slice() : [],
      writeIntent: mapPlannerWriteIntent(transition.writeIntent),
      requiresConfirmation: transition.requiresConfirmation === true,
      responsePlan,
      memoryCandidate: null,
      safetyClass: responsePlan.safetyClass || 'normal',
      trace: buildSafeTrace({
        traceId: input.traceId,
        origin: 'interaction_core.index',
        stage: 'meal_clarification_v2_sandbox',
        inputRef: input.inboundRef,
        safety: input.safetyPrecheck,
        lifecycle,
        pending: input.activePendingSummary,
        notes: [
          'sandbox_only',
          'no_runtime_write',
          transition.stopReason || 'meal_clarification_v2_sandbox'
        ]
      }),
      warnings: Array.isArray(transition.warnings) ? transition.warnings.slice(0, 8) : [],
      stopReason: transition.stopReason || 'meal_clarification_v2_sandbox'
    };
    decision.expectedExecutor = selectExecutor(decision);
    const validation = validateInteractionDecision(decision);
    if (!validation.ok) {
      throw new TypeError(validation.errors.join('; '));
    }
    return decision;
  }

  if (activeLifecycle) {
    const lifecycle = createLifecycle({
      family: activeLifecycle.family,
      state: activeLifecycle.state,
      active: true,
      source: activeLifecycle.source
    });
    const contextRelation = input.activeSessionSummary && input.activeSessionSummary.hasActiveQuestion === true
      ? 'reply_to_active_question'
      : 'active_lifecycle_resume';
    const decision = {
      schemaVersion: DECISION_SCHEMA_VERSION,
      decisionId: buildDecisionId(input.traceId),
      lifecycle,
      intentFamily: activeLifecycle.family === 'meal_clarification_v2'
        ? 'meal_clarification'
        : activeLifecycle.family === 'conversation_support'
          ? 'conversation_support'
          : 'lifecycle_resume',
      contextRelation,
      confidence: 0.78,
      uncertainty: {
        level: 'medium',
        reasons: ['explicit_active_lifecycle_summary']
      },
      expectedExecutor: 'none',
      stateOps: buildStateOpsForLifecycle({ lifecycle, stopReason: 'active_lifecycle_passthrough' }),
      pendingOps: [],
      writeIntent: 'no_write',
      requiresConfirmation: input.activePendingSummary && input.activePendingSummary.awaitingConfirmation === true,
      responsePlan: buildResponsePlan({
        family: 'continue_lifecycle',
        tone: 'neutral',
        facts: [
          activeLifecycle.family,
          activeLifecycle.state
        ],
        uncertainty: {
          level: 'medium',
          reasons: ['sandbox_only_contract']
        },
        safetyClass: 'normal'
      }),
      memoryCandidate: null,
      safetyClass: 'normal',
      trace: buildSafeTrace({
        traceId: input.traceId,
        origin: 'interaction_core.index',
        stage: 'active_lifecycle_passthrough',
        inputRef: input.inboundRef,
        safety: input.safetyPrecheck,
        lifecycle,
        pending: input.activePendingSummary,
        notes: ['sandbox_only', 'no_runtime_write']
      }),
      warnings: ['sandbox_only', 'no_runtime_write'],
      stopReason: 'active_lifecycle_passthrough'
    };
    decision.expectedExecutor = selectExecutor(decision);
    const validation = validateInteractionDecision(decision);
    if (!validation.ok) {
      throw new TypeError(validation.errors.join('; '));
    }
    return decision;
  }

  return createFallbackDecision('no_active_lifecycle_fallback', {
    traceId: input.traceId,
    lifecycle: {
      family: 'none',
      state: 'idle',
      active: false,
      source: 'default_fallback'
    },
    contextRelation: 'new_request',
    confidence: 0.25,
    uncertainty: { level: 'high', reasons: ['no_active_lifecycle_summary'] },
    responsePlanFamily: 'fallback',
    facts: ['sandbox_only', 'no_write'],
    inputRef: input.inboundRef,
    safety: input.safetyPrecheck,
    pending: input.activePendingSummary
  });
}

function summarizeInteractionDecision(decision) {
  return {
    schemaVersion: decision.schemaVersion,
    decisionId: decision.decisionId,
    lifecycle: decision.lifecycle,
    intentFamily: decision.intentFamily,
    contextRelation: decision.contextRelation,
    expectedExecutor: decision.expectedExecutor,
    writeIntent: decision.writeIntent,
    responsePlanFamily: decision.responsePlan && decision.responsePlan.family || null,
    safetyClass: decision.safetyClass,
    stopReason: decision.stopReason,
    trace: summarizeTrace(decision.trace)
  };
}

module.exports = {
  ...semanticCapabilityDecisionSchema,
  ...semanticCapabilityDecisionValidator,
  ...semanticCapabilityInputBuilder,
  ...semanticCapabilityLlmAdapter,
  ...unifiedSemanticCapabilityArbiter,
  ...semanticCapabilityShadowRuntime,
  buildInteractionInput,
  validateInteractionInput,
  decideInteraction,
  validateInteractionDecision,
  summarizeInteractionDecision,
  createFallbackDecision
};
