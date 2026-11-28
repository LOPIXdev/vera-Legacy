'use strict';

const path = require('path');

const ds = require('../core/datastore');
const {
  buildCortexCapabilityProjection
} = require('./cortex_capability_projection');
const {
  normalizeOrFailClosedProjection
} = require('./cortex_capability_projection_validator');
const {
  buildSafeContextSummary
} = require('./semantic_capability_input_builder');
const {
  normalizeSemanticCapabilitySummary
} = require('./semantic_capability_shadow_runtime');
const unifiedSemanticEventShadowRuntime = require('./unified_semantic_event_shadow_runtime');

const SHADOW_MODE_DISABLED = 'disabled';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const TRACE_RELATIVE_PATH = path.join('runtime', 'cortex_capability_projection_shadow', 'events.jsonl');
const TRACE_SCHEMA_VERSION = 'cortex.capability_projection_shadow_runtime.v1';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 96);
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 64);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function normalizeBoolean(value) {
  return value === true ? true : (value === false ? false : null);
}

function normalizeNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : null;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeShadowMode(value) {
  const token = normalizeToken(value, 24);
  if (!token) return SHADOW_MODE_DISABLED;
  if (token === SHADOW_MODE_TRACE_ONLY) return SHADOW_MODE_TRACE_ONLY;
  return SHADOW_MODE_DISABLED;
}

function getShadowMode(explicitMode) {
  return normalizeShadowMode(explicitMode != null
    ? explicitMode
    : process.env.VERA_CORTEX_CAPABILITY_PROJECTION_SHADOW_MODE);
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function buildSafeRouteMetadata(route) {
  const src = isPlainObject(route) ? route : {};
  const routeIntent = normalizeToken(src.intent, 64);
  return compactObject({
    routeIntent,
    routeOwner: normalizeToken(src.routeOwner || src.backend || (routeIntent ? 'legacy_router' : null), 64),
    delegateTarget: normalizeToken(src.delegateTarget, 64),
    routeFamily: normalizeToken(src.routeFamily, 64)
  });
}

function sanitizeCandidate(value) {
  if (value == null || value === false) return null;
  if (value === true) return { present: true };
  const src = isPlainObject(value) ? value : {};
  if (src.present === false) {
    return { present: false };
  }
  return compactObject({
    present: true,
    type: normalizeToken(src.type || src.kind, 40),
    confidence: normalizeNumber(src.confidence),
    requiresConfirmation: normalizeBoolean(src.requiresConfirmation)
  }) || { present: true };
}

function buildSafeUnifiedSemanticEvent(args) {
  const src = unifiedSemanticEventShadowRuntime.buildSafeUnifiedSemanticEventSummary(args);
  if (!src) return null;
  const semanticCandidates = isPlainObject(src.semanticCandidates) ? src.semanticCandidates : {};
  const candidateProvenance = isPlainObject(src.candidateProvenance) ? src.candidateProvenance : {};

  const out = compactObject({
    mealCandidate: sanitizeCandidate(semanticCandidates.mealCandidate),
    reportCandidate: sanitizeCandidate(semanticCandidates.reportCandidate),
    correctionCandidate: sanitizeCandidate(semanticCandidates.correctionCandidate),
    safetyCandidate: sanitizeCandidate(semanticCandidates.safetyCandidate),
    accessCandidate: sanitizeCandidate(semanticCandidates.accessCandidate),
    conversationCandidate: sanitizeCandidate(semanticCandidates.conversationCandidate),
    memoryCandidate: sanitizeCandidate(semanticCandidates.memoryCandidate)
  });
  if (!out) return null;

  const safeCandidateProvenance = compactObject({
    mealCandidate: normalizeToken(candidateProvenance.mealCandidate, 48),
    reportCandidate: normalizeToken(candidateProvenance.reportCandidate, 48),
    correctionCandidate: normalizeToken(candidateProvenance.correctionCandidate, 48),
    safetyCandidate: normalizeToken(candidateProvenance.safetyCandidate, 48),
    accessCandidate: normalizeToken(candidateProvenance.accessCandidate, 48),
    conversationCandidate: normalizeToken(candidateProvenance.conversationCandidate, 48),
    memoryCandidate: normalizeToken(candidateProvenance.memoryCandidate, 48)
  });

  return compactObject({
    semanticCandidates: out,
    candidateProvenance: safeCandidateProvenance
  });
}

function buildSafeCortexDecision(args) {
  const src = isPlainObject(args && args.safeCortexDecision)
    ? args.safeCortexDecision
    : (isPlainObject(args && args.cortexDecision) ? args.cortexDecision : null);
  if (!src) return null;
  return compactObject({
    cortex_decision: normalizeToken(src.cortex_decision || src.decision, 48),
    cortex_reason: normalizeToken(src.cortex_reason || src.reason, 48),
    decision_valid: normalizeBoolean(src.decision_valid),
    policy_status: normalizeToken(src.policy_status || src.policyStatus, 32),
    write_policy: normalizeToken(src.write_policy || src.writePolicy, 32),
    reply_ownership_applied: normalizeBoolean(
      Object.prototype.hasOwnProperty.call(src, 'reply_ownership_applied')
        ? src.reply_ownership_applied
        : src.replyOwnershipApplied
    ),
    confidence: normalizeToken(src.confidence || src.confidenceTier, 16),
    noWrite: normalizeBoolean(src.noWrite),
    noExecutorCall: normalizeBoolean(src.noExecutorCall),
    noCanonicalMutation: normalizeBoolean(src.noCanonicalMutation),
    noPendingMutation: normalizeBoolean(src.noPendingMutation),
    noReportMutation: normalizeBoolean(src.noReportMutation),
    noMemoryMutation: normalizeBoolean(src.noMemoryMutation)
  });
}

function buildSafeCortexPolicyValidation(args) {
  const src = isPlainObject(args && args.safeCortexPolicyValidation)
    ? args.safeCortexPolicyValidation
    : (isPlainObject(args && args.cortexPolicyValidation) ? args.cortexPolicyValidation : null);
  if (!src) return null;
  return compactObject({
    projectionCapability: normalizeToken(
      src.projectionCapability || src.validatedCapability || src.capability,
      64
    ),
    policyStatus: normalizeToken(
      src.policyStatus || src.policy_status || src.validationStatus || src.outcome,
      32
    ),
    semanticSupport: normalizeBoolean(src.semanticSupport),
    confidenceTier: normalizeToken(src.confidenceTier || src.confidence, 16)
  });
}

function buildSafeProjectionContext(args) {
  if (isPlainObject(args && args.safeContextSummary)) {
    return cloneJson(args.safeContextSummary);
  }
  if (isPlainObject(args && args.capabilityContext)) {
    return buildSafeContextSummary(args.capabilityContext);
  }

  const state = isPlainObject(args && args.state) ? args.state : {};
  const activePending = isPlainObject(state.activePending) ? state.activePending : null;
  const sessionSummary = isPlainObject(state.sessionStateSummary) ? state.sessionStateSummary : {};
  const activeQuestion = isPlainObject(sessionSummary.activeQuestion) ? sessionSummary.activeQuestion : null;
  return buildSafeContextSummary({
    hasActivePending: !!activePending,
    pendingStatus: activePending && activePending.status || null,
    pendingType: activePending && (activePending.type || activePending.pendingType) || null,
    awaitingConfirmation: !!(activePending && activePending.status === 'awaiting_confirmation'),
    hasActiveQuestion: !!activeQuestion,
    activeQuestionType: activeQuestion && activeQuestion.type || null,
    activeQuestionExpectedAnswerType: activeQuestion && activeQuestion.expectedAnswerType || null,
    lastAssistantTurnKind: sessionSummary.lastAssistantAct
      && (sessionSummary.lastAssistantAct.type || sessionSummary.lastAssistantAct.messageFamily) || null
  });
}

function buildSafeSemanticCapabilitySummary(args) {
  const summary = isPlainObject(args && args.safeSemanticCapabilitySummary)
    ? args.safeSemanticCapabilitySummary
    : (isPlainObject(args && args.semanticCapabilitySummary)
      ? args.semanticCapabilitySummary
      : null);
  return summary ? normalizeSemanticCapabilitySummary(summary) : null;
}

function buildProjectionRuntimeInput(args) {
  return compactObject({
    safeContextSummary: buildSafeProjectionContext(args),
    routeMetadata: buildSafeRouteMetadata(args && args.route),
    cortexDecision: buildSafeCortexDecision(args),
    cortexPolicyValidation: buildSafeCortexPolicyValidation(args),
    semanticCapabilitySummary: buildSafeSemanticCapabilitySummary(args),
    unifiedSemanticEvent: buildSafeUnifiedSemanticEvent(args)
  }) || {};
}

function buildFailClosedProjection(errorToken) {
  return normalizeOrFailClosedProjection({
    schemaVersion: 'cortex_capability_projection.v1',
    projectionStatus: 'fail_closed',
    capability: 'unavailable',
    confidenceTier: 'none',
    projectionSource: 'insufficient_signal',
    evidenceSources: [],
    semanticSignalSource: 'none',
    metadataOnly: true,
    safety: {
      noWrite: true,
      noExecutorCall: true,
      noCanonicalMutation: true,
      noPendingMutation: true,
      noReportMutation: true,
      noMemoryMutation: true
    },
    diagnostics: {
      reasonCodes: [errorToken || 'projection_runtime_exception'],
      evidenceHints: [],
      ambiguityFlags: []
    }
  }, errorToken || 'projection_runtime_exception');
}

function buildSanitizedTraceRecord(args, projection, projectionInput, errorToken) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const diagnostics = isPlainObject(projection && projection.diagnostics) ? projection.diagnostics : {};
  const safety = isPlainObject(projection && projection.safety) ? projection.safety : {};
  const routeMetadata = isPlainObject(projectionInput && projectionInput.routeMetadata)
    ? projectionInput.routeMetadata
    : null;
  const safeContextSummary = isPlainObject(projectionInput && projectionInput.safeContextSummary)
    ? projectionInput.safeContextSummary
    : null;

  return compactObject({
    traceSchemaVersion: TRACE_SCHEMA_VERSION,
    ts: normalizeText(ctx.tsIso || args && args.nowIso, 48),
    schemaVersion: normalizeText(projection && projection.schemaVersion, 48),
    mode: SHADOW_MODE_TRACE_ONLY,
    projectionStatus: normalizeToken(projection && projection.projectionStatus, 40),
    capability: normalizeToken(projection && projection.capability, 64),
    confidenceTier: normalizeToken(projection && projection.confidenceTier, 16),
    projectionSource: normalizeToken(projection && projection.projectionSource, 48),
    evidenceSources: Array.isArray(projection && projection.evidenceSources)
      ? projection.evidenceSources
      : [],
    semanticSignalSource: normalizeToken(projection && projection.semanticSignalSource, 48),
    metadataOnly: projection && projection.metadataOnly === true,
    modality: normalizeToken(
      ctx.effectiveSemanticMessageType
        || ctx.messageType
        || safeContextSummary && safeContextSummary.currentMessageModality
        || args && args.modality,
      32
    ),
    routeMetadata,
    safety: compactObject({
      noWrite: safety.noWrite === true,
      noExecutorCall: safety.noExecutorCall === true,
      noCanonicalMutation: safety.noCanonicalMutation === true,
      noPendingMutation: safety.noPendingMutation === true,
      noReportMutation: safety.noReportMutation === true,
      noMemoryMutation: safety.noMemoryMutation === true
    }),
    diagnostics: compactObject({
      reasonCodes: Array.isArray(diagnostics.reasonCodes) ? diagnostics.reasonCodes : [],
      evidenceHints: Array.isArray(diagnostics.evidenceHints) ? diagnostics.evidenceHints : [],
      ambiguityFlags: Array.isArray(diagnostics.ambiguityFlags) ? diagnostics.ambiguityFlags : [],
      errorToken: normalizeToken(errorToken, 48)
    })
  }) || {};
}

function recordCortexCapabilityProjectionShadowRuntime(args) {
  const mode = getShadowMode(args && args.shadowMode);
  const rootDir = normalizeText(args && args.rootDir, 4096);
  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return {
      ok: true,
      mode,
      written: false,
      reason: 'shadow_disabled'
    };
  }
  if (!rootDir) {
    return {
      ok: false,
      mode,
      written: false,
      errorToken: 'missing_root_dir'
    };
  }

  const projectionInput = buildProjectionRuntimeInput(args);
  const projectFn = typeof args.projectionBuilder === 'function'
    ? args.projectionBuilder
    : buildCortexCapabilityProjection;

  let projection;
  let errorToken = null;
  try {
    projection = projectFn(projectionInput);
    if (!isPlainObject(projection)) {
      throw new Error('invalid_projection_output');
    }
  } catch (_err) {
    errorToken = 'projection_runtime_exception';
    projection = buildFailClosedProjection(errorToken);
  }

  const record = buildSanitizedTraceRecord(args, projection, projectionInput, errorToken);
  const traceFilePath = resolveTraceFilePath(rootDir);
  try {
    ds.appendJsonl(traceFilePath, record);
  } catch (_err) {
    return {
      ok: false,
      mode,
      written: false,
      errorToken: 'trace_write_failed'
    };
  }

  if (typeof args.traceSink === 'function') {
    try {
      args.traceSink(cloneJson(record));
    } catch (_err) {
      // Sink failures must never affect the runtime path.
    }
  }

  return {
    ok: errorToken == null,
    mode,
    written: true,
    traceFilePath,
    projection,
    projectionInput,
    record,
    errorToken
  };
}

module.exports = {
  SHADOW_MODE_DISABLED,
  SHADOW_MODE_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  TRACE_SCHEMA_VERSION,
  normalizeShadowMode,
  getShadowMode,
  resolveTraceFilePath,
  buildSafeRouteMetadata,
  buildSafeProjectionContext,
  buildProjectionRuntimeInput,
  buildSanitizedTraceRecord,
  recordCortexCapabilityProjectionShadowRuntime
};
