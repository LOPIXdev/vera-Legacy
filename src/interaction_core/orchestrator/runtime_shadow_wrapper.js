'use strict';

// ORCH-1C/2G: Default-off, fail-open runtime shadow wrapper.
// SHADOW/TRACE-ONLY/NON-AUTHORITATIVE — legacy response always wins.
// No execution, no writes, no T-Core, no auth/user/runtime mutation.
// Activated only by explicit VERA_ORCH_SHADOW_MODE=trace_only.

const crypto = require('crypto');
const { decideOrchestration } = require('./interaction_orchestrator');
const shadowPathClassifier = require('./shadow_path_classifier');
const shadowEvidenceSchema = require('./shadow_evidence_schema');
const {
  attachCapabilityProjectionSinkToWrapperContext,
  validateCapabilityProjectionSummary
} = require('./capability_projection_summary');
const {
  buildSupportReportEvidenceTokenSummary
} = require('./support_report_signal_adapter');

const SHADOW_MODE_ENV = 'VERA_ORCH_SHADOW_MODE';
const TRACE_ONLY_TOKEN = 'trace_only';
const ORCH_SHADOW_EVIDENCE_MARKER = 'ORCH_SHADOW_EVIDENCE';
const ORCH_SHADOW_LEGACY_EVIDENCE_SCHEMA = shadowEvidenceSchema.ORCH_SHADOW_EVIDENCE_SCHEMA_VERSION;
const ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA = shadowEvidenceSchema.ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA_VERSION;
const ORCH_SHADOW_EVIDENCE_SCHEMA = ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA;

const ORCH1C_INPUT_ENVELOPE_SCHEMA = 'shadow.orch1c.input_envelope.v1';
const ORCH1C_STATE_SNAPSHOT_SCHEMA = 'shadow.orch1c.state_snapshot.v1';
const ORCH1C_CORTEX_DECISION_SCHEMA = 'shadow.orch1c.cortex_decision.v1';
const ORCH1C_TCORE_PLAN_SCHEMA = 'shadow.orch1c.tcore_plan.v1';

const MAX_EVIDENCE = 32;
const _shadowEvidence = [];
const EXPLICIT_SUPPORT_REPORT_TOKENS = new Set([
  'support_boundary',
  'support_safe_reply',
  'no_write_support_boundary',
  'report',
  'weekly_report',
  'report_boundary'
]);

function safeToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || null;
}

function firstExplicitSupportReportToken(values) {
  for (const value of values) {
    const token = safeToken(value);
    if (token && EXPLICIT_SUPPORT_REPORT_TOKENS.has(token)) return token;
  }
  return null;
}

function safeRef(prefix, data) {
  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  return `${prefix}_${crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 16)}`;
}

function safeEvidenceRef(prefix, label, data) {
  const safeLabel = safeToken(label) || 'placeholder';
  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  const hash = crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 16);
  return `${prefix}:${safeLabel}_${hash}`;
}

function placeholderEvidenceRef(prefix, label) {
  return `${prefix}:${safeToken(label) || 'placeholder_unavailable'}`;
}

function buildSanitizedInputSummary(msgOpts) {
  const opts = (msgOpts && typeof msgOpts === 'object') ? msgOpts : {};
  const messageType = safeToken(opts.messageType) || 'unknown';
  const provider = safeToken(opts.provider) || 'unknown';
  const source = safeToken(opts.source) || 'unknown';
  const modality = messageType === 'audio' ? 'voice' : messageType === 'text' ? 'text' : 'other';
  return {
    messageType,
    provider,
    source,
    modality,
    textLength: typeof opts.message === 'string' ? opts.message.length : 0,
    transcriptLength: typeof opts.transcribedText === 'string' ? opts.transcribedText.length : 0
  };
}

function buildSanitizedLegacyResultSummary(legacyResult) {
  if (!legacyResult || typeof legacyResult !== 'object') {
    return { summaryTokens: ['absent'], statusToken: 'absent', refCount: 0, noteToken: 'shadow_legacy_absent' };
  }
  const summaryTokens = [];
  if (legacyResult.ok === true) summaryTokens.push('ok');
  else if (legacyResult.ok === false) summaryTokens.push('not_ok');
  const intentToken = safeToken(legacyResult.intent);
  if (intentToken) summaryTokens.push(intentToken);
  return {
    summaryTokens: summaryTokens.slice(0, 8),
    statusToken: legacyResult.ok === true ? 'ok' : legacyResult.ok === false ? 'fail' : 'unknown',
    refCount: 1,
    noteToken: 'shadow_legacy_reference'
  };
}

function buildEnrichedLegacyResultSummary(legacyResult) {
  if (!legacyResult || typeof legacyResult !== 'object') {
    return {
      statusToken: 'legacy_absent',
      outputClassToken: 'legacy_result_unavailable',
      capabilityFamilyToken: 'legacy_surface_only',
      noteToken: 'legacy_reference_unavailable',
      refCount: 0
    };
  }

  const explicitOutputClassToken = firstExplicitSupportReportToken([
    legacyResult.outputClassToken
  ]);
  const explicitCapabilityFamilyToken = firstExplicitSupportReportToken([
    legacyResult.capabilityFamilyToken
  ]);
  const intentToken = safeToken(legacyResult.intent);
  let statusToken = 'legacy_unknown';
  if (legacyResult.ok === true) statusToken = 'legacy_ok';
  else if (legacyResult.ok === false) statusToken = 'legacy_not_ok';
  return {
    statusToken,
    outputClassToken: explicitOutputClassToken || intentToken || 'legacy_result_reference',
    capabilityFamilyToken: explicitCapabilityFamilyToken || 'legacy_surface_only',
    noteToken: 'legacy_reference_available',
    refCount: 1
  };
}

function buildShadowOrchInput(inputSummary, legacyResultSummary, legacyResultRef) {
  const envelopeId = safeRef('env', inputSummary);
  const snapshotId = safeRef('snap', { source: inputSummary.source, messageType: inputSummary.messageType });
  return {
    inputEnvelope: {
      schemaVersion: ORCH1C_INPUT_ENVELOPE_SCHEMA,
      envelopeId,
      sourceSystem: 'shadow_wrapper',
      channel: safeToken(inputSummary.provider) || 'shadow',
      modality: safeToken(inputSummary.modality) || 'shadow',
      messageKind: safeToken(inputSummary.messageType) || 'shadow',
      safeInputSummary: {
        textLength: inputSummary.textLength || 0,
        transcriptLength: inputSummary.transcriptLength || 0,
        tokenHints: []
      }
    },
    stateSnapshot: {
      schemaVersion: ORCH1C_STATE_SNAPSHOT_SCHEMA,
      snapshotId,
      sessionStatus: 'shadow_placeholder'
    },
    cortexDecision: {
      decisionSchemaVersion: ORCH1C_CORTEX_DECISION_SCHEMA,
      decisionOwner: 'shadow_wrapper',
      decisionStatus: 'shadow_placeholder',
      semanticClass: 'shadow_class',
      targetRelation: 'shadow_placeholder',
      riskClass: 'shadow_placeholder'
    },
    tcorePlan: {
      schemaVersion: ORCH1C_TCORE_PLAN_SCHEMA,
      operationStatus: 'hold',
      holdReason: 'shadow_trace_only',
      safeReplyDirective: {
        replyClass: 'shadow_non_authoritative',
        directiveToken: 'legacy_wins',
        nonAuthoritativeHintPresent: true,
        requiresHumanReview: false
      }
    },
    legacyResultRef,
    legacyResultSummary,
    diagnosticRefs: []
  };
}

function pushEvidence(entry) {
  if (_shadowEvidence.length >= MAX_EVIDENCE) _shadowEvidence.shift();
  _shadowEvidence.push(entry);
}

function logShadowEvidence(summary) {
  if (!summary || typeof summary !== 'object') return;
  console.log(ORCH_SHADOW_EVIDENCE_MARKER, JSON.stringify(summary));
}

function buildEvidenceRefs(inputSummary, legacyResultSummary, orchDecision) {
  const correlationSeed = {
    provider: inputSummary.provider,
    source: inputSummary.source,
    messageType: inputSummary.messageType,
    modality: inputSummary.modality,
    decisionStatus: orchDecision.decisionStatus,
    orchestrationPath: orchDecision.orchestrationPath,
    legacyStatus: legacyResultSummary.statusToken
  };
  const correlationRef = safeEvidenceRef('corr', 'shadow_wrapper', correlationSeed);
  return {
    correlationRef,
    eventRef: safeEvidenceRef('evt', 'shadow_wrapper_call', {
      correlationRef,
      decisionStatus: orchDecision.decisionStatus,
      handoffMode: orchDecision.handoffMode,
      safetyClass: orchDecision.safetyClass
    }),
    traceWindowRef: placeholderEvidenceRef('trace', 'single_call_window_placeholder')
  };
}

function buildPlaceholderDecisionRefs() {
  return {
    semanticDecisionRef: placeholderEvidenceRef('sem', 'shadow_wrapper_placeholder'),
    stateSnapshotRef: placeholderEvidenceRef('state', 'shadow_wrapper_placeholder'),
    tcorePlanRef: placeholderEvidenceRef('tplan', 'trace_only_placeholder')
  };
}

function buildStructuredClassifierResult(decision, inputSummary, legacyResultSummary, capabilityProjectionSummary) {
  const structuredSources = [];

  if (capabilityProjectionSummary && typeof capabilityProjectionSummary === 'object') {
    structuredSources.push({
      sourceType: 'capability_projection_summary',
      capabilityProjectionSummary
    });
  }

  structuredSources.push(
    {
      sourceType: 'validated_capability_projection',
      capabilityProjection: decision && decision.validatedCapabilityProjection
    },
    {
      sourceType: 'validated_semantic_capability_decision',
      capabilityDecision: decision && decision.validatedSemanticCapabilityDecision
    },
    {
      sourceType: 'cortex_capability_projection',
      capabilityProjection: decision && decision.cortexCapabilityProjection
    },
    {
      sourceType: 'structured_orch_decision',
      candidateCapabilityToken: decision && decision.candidateCapabilityToken,
      orchestrationDecisionSummary: decision && decision.orchestrationDecisionSummary,
      safeReplyDirective: decision && decision.safeReplyDirective
    }
  );

  const supportReportSummary = buildSupportReportEvidenceTokenSummary({
    sources: structuredSources
  });
  const decisionSummary = {
    decisionToken: safeToken(decision.decisionStatus) || 'unknown',
    pathToken: safeToken(decision.orchestrationPath) || 'unknown',
    candidateCapabilityToken: supportReportSummary.candidateCapabilityToken || 'unknown'
  };

  const classified = shadowPathClassifier.classifyStructuredShadowEvidence({
    legacyResultSummary,
    orchestrationDecisionSummary: decisionSummary,
    safetySummary: buildSafetySummary(),
    decisionStatus: safeToken(decision.decisionStatus) || 'unknown',
    orchestrationPath: safeToken(decision.orchestrationPath) || 'unknown',
    handoffMode: safeToken(decision.handoffMode) || 'unknown',
    executorBoundary: safeToken(decision.executorBoundary) || 'unknown',
    safetyClass: safeToken(decision.safetyClass) || 'unknown',
    messageType: inputSummary && inputSummary.messageType,
    modality: inputSummary && inputSummary.modality
  });

  return {
    decisionSummary,
    classified
  };
}

function buildReplayMapping(correlationRef, pathFamilyLabel) {
  return {
    fixtureRef: placeholderEvidenceRef('fixture', 'shadow_wrapper_runtime_capture'),
    stateFixtureRef: placeholderEvidenceRef('statefix', `${pathFamilyLabel}_placeholder`),
    semanticFixtureRef: placeholderEvidenceRef('semfix', `${pathFamilyLabel}_placeholder`),
    legacyFixtureRef: safeEvidenceRef('legacyfix', 'legacy_result_reference', correlationRef)
  };
}

function buildSafetySummary() {
  return {
    legacyAuthoritative: true,
    nonExecuting: true,
    containsRawText: false,
    containsPrivateIds: false,
    forbiddenFieldCount: 0
  };
}

function buildEvidenceQualitySummary() {
  return {
    correlationCoverage: 'full',
    stateCoverage: 'partial',
    comparisonCoverage: 'partial',
    replayCoverage: 'partial',
    takeoverSuitability: 'not_takeover_ready'
  };
}

function buildEnrichedShadowEvidenceSummary(
  orchDecision,
  inputSummary,
  legacyResultSummary,
  legacyResultRef,
  capabilityProjectionSummary
) {
  const decision = (orchDecision && typeof orchDecision === 'object') ? orchDecision : {};
  const classifierResult = buildStructuredClassifierResult(
    decision,
    inputSummary,
    legacyResultSummary,
    capabilityProjectionSummary
  );
  const pathFamilyLabel = classifierResult.classified.pathFamilyLabel || 'unknown_or_insufficient_signal';
  const mismatchClass = classifierResult.classified.mismatchClass || 'comparison_not_available';
  const refs = buildEvidenceRefs(inputSummary, legacyResultSummary, decision);
  const placeholderRefs = buildPlaceholderDecisionRefs();
  return {
    schemaVersion: ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA,
    shadowMode: TRACE_ONLY_TOKEN,
    decisionStatus: safeToken(decision.decisionStatus) || 'unknown',
    orchestrationPath: safeToken(decision.orchestrationPath) || 'unknown',
    handoffMode: safeToken(decision.handoffMode) || 'unknown',
    executorBoundary: safeToken(decision.executorBoundary) || 'unknown',
    safetyClass: safeToken(decision.safetyClass) || 'unknown',
    comparisonStatus: 'legacy_authoritative_shadow_only',
    legacyWins: true,
    evidenceStatus: 'recorded',
    correlationRef: refs.correlationRef,
    eventRef: refs.eventRef,
    traceWindowRef: refs.traceWindowRef,
    semanticDecisionRef: placeholderRefs.semanticDecisionRef,
    stateSnapshotRef: placeholderRefs.stateSnapshotRef,
    tcorePlanRef: placeholderRefs.tcorePlanRef,
    legacyResultRef: legacyResultRef || undefined,
    pathFamilyLabel,
    legacyResultSummary,
    orchestrationDecisionSummary: {
      decisionToken: classifierResult.decisionSummary.decisionToken,
      pathToken: classifierResult.decisionSummary.pathToken,
      candidateCapabilityToken: classifierResult.decisionSummary.candidateCapabilityToken,
      semanticDecisionRef: placeholderRefs.semanticDecisionRef,
      stateSnapshotRef: placeholderRefs.stateSnapshotRef
    },
    comparisonSummary: classifierResult.classified.comparisonSummary,
    mismatchClass,
    replayMapping: buildReplayMapping(refs.correlationRef, pathFamilyLabel),
    safetySummary: buildSafetySummary(),
    evidenceQualitySummary: buildEvidenceQualitySummary()
  };
}

function buildLegacyShadowFailureSummary(err) {
  const errorStatus = safeToken(err && err.code)
    || safeToken(err && err.name)
    || 'shadow_error';
  return {
    schemaVersion: ORCH_SHADOW_LEGACY_EVIDENCE_SCHEMA,
    shadowMode: TRACE_ONLY_TOKEN,
    decisionStatus: 'shadow_failure',
    orchestrationPath: 'shadow_failure',
    handoffMode: 'none',
    executorBoundary: 'non_executing_contract_only',
    safetyClass: 'shadow_failure',
    comparisonStatus: 'legacy_authoritative_shadow_only',
    legacyWins: true,
    evidenceStatus: 'shadow_failure',
    errorStatus
  };
}

function buildEnrichedShadowFailureSummary(
  err,
  inputSummary,
  legacyResultSummary,
  legacyResultRef,
  capabilityProjectionSummary
) {
  const errorStatus = safeToken(err && err.code)
    || safeToken(err && err.name)
    || 'shadow_error';
  const fallbackInputSummary = inputSummary || {
    provider: 'unknown',
    source: 'unknown',
    messageType: 'unknown',
    modality: 'unknown'
  };
  const fallbackLegacySummary = legacyResultSummary || buildEnrichedLegacyResultSummary(null);
  const classifierResult = buildStructuredClassifierResult({
    decisionStatus: 'shadow_failure',
    orchestrationPath: 'shadow_failure',
    handoffMode: 'none',
    executorBoundary: 'non_executing_contract_only',
    safetyClass: 'shadow_failure'
  }, fallbackInputSummary, fallbackLegacySummary, capabilityProjectionSummary);
  const pathFamilyLabel = classifierResult.classified.pathFamilyLabel || 'unknown_or_insufficient_signal';
  const mismatchClass = classifierResult.classified.mismatchClass || 'comparison_not_available';
  const refs = buildEvidenceRefs(fallbackInputSummary, fallbackLegacySummary, {
    decisionStatus: 'shadow_failure',
    orchestrationPath: 'shadow_failure',
    handoffMode: 'none',
    safetyClass: 'shadow_failure'
  });
  const placeholderRefs = buildPlaceholderDecisionRefs();
  return {
    schemaVersion: ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA,
    shadowMode: TRACE_ONLY_TOKEN,
    decisionStatus: 'shadow_failure',
    orchestrationPath: 'shadow_failure',
    handoffMode: 'none',
    executorBoundary: 'non_executing_contract_only',
    safetyClass: 'shadow_failure',
    comparisonStatus: 'legacy_authoritative_shadow_only',
    legacyWins: true,
    evidenceStatus: 'shadow_failure',
    errorStatus,
    correlationRef: refs.correlationRef,
    eventRef: refs.eventRef,
    traceWindowRef: refs.traceWindowRef,
    semanticDecisionRef: placeholderRefs.semanticDecisionRef,
    stateSnapshotRef: placeholderRefs.stateSnapshotRef,
    tcorePlanRef: placeholderRefs.tcorePlanRef,
    legacyResultRef: legacyResultRef || undefined,
    pathFamilyLabel,
    legacyResultSummary: fallbackLegacySummary,
    orchestrationDecisionSummary: {
      decisionToken: 'shadow_failure',
      pathToken: 'shadow_failure',
      candidateCapabilityToken: classifierResult.decisionSummary.candidateCapabilityToken,
      semanticDecisionRef: placeholderRefs.semanticDecisionRef,
      stateSnapshotRef: placeholderRefs.stateSnapshotRef
    },
    comparisonSummary: classifierResult.classified.comparisonSummary,
    mismatchClass,
    replayMapping: buildReplayMapping(refs.correlationRef, pathFamilyLabel),
    safetySummary: buildSafetySummary(),
    evidenceQualitySummary: buildEvidenceQualitySummary()
  };
}

function recordShadowEvidence(
  orchDecision,
  inputSummary,
  legacyResultSummary,
  legacyResultRef,
  capabilityProjectionSummary
) {
  const evidenceSummary = buildEnrichedShadowEvidenceSummary(
    orchDecision,
    inputSummary,
    legacyResultSummary,
    legacyResultRef,
    capabilityProjectionSummary
  );

  pushEvidence({
    evidenceClass: 'orch2g_enriched_shadow_trace',
    schemaVersion: evidenceSummary.schemaVersion,
    decisionStatus: evidenceSummary.decisionStatus,
    orchestrationPath: evidenceSummary.orchestrationPath,
    safetyClass: evidenceSummary.safetyClass,
    legacyStatus: legacyResultSummary.statusToken,
    inputModality: inputSummary.modality,
    inputMessageType: inputSummary.messageType,
    pathFamilyLabel: evidenceSummary.pathFamilyLabel,
    mismatchClass: evidenceSummary.mismatchClass,
    shadowMode: TRACE_ONLY_TOKEN
  });

  logShadowEvidence(evidenceSummary);
}

function recordShadowFailure(
  err,
  inputSummary,
  legacyResultSummary,
  legacyResultRef,
  capabilityProjectionSummary
) {
  const raw = err && err.message ? String(err.message).slice(0, 64) : 'unknown';
  const safeMsg = raw.replace(/[^a-z0-9_.:]/gi, '_');
  pushEvidence({
    evidenceClass: 'orch2g_enriched_shadow_failure',
    schemaVersion: ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA,
    failureSafeLabel: safeMsg,
    errorStatus: safeToken(err && err.name) || safeToken(err && err.code) || 'shadow_error',
    shadowMode: TRACE_ONLY_TOKEN
  });

  try {
    logShadowEvidence(buildEnrichedShadowFailureSummary(
      err,
      inputSummary,
      legacyResultSummary,
      legacyResultRef,
      capabilityProjectionSummary
    ));
  } catch (_) {
    logShadowEvidence(buildLegacyShadowFailureSummary(err));
  }
}

function getShadowEvidenceSnapshot() {
  return _shadowEvidence.slice();
}

function createCapabilityProjectionSummaryCapture() {
  let capturedSummary = null;

  return {
    sink(summary) {
      if (capturedSummary) return;
      const validation = validateCapabilityProjectionSummary(summary);
      if (!validation.ok) return;
      capturedSummary = validation.sanitized;
    },
    getSummary() {
      return capturedSummary;
    }
  };
}

// createRuntimeShadowWrapper — wraps legacyProcessorFn with a default-off ORCH shadow.
// options._orchDecideImpl: injectable for testing only; omit in production.
function createRuntimeShadowWrapper(legacyProcessorFn, options) {
  if (typeof legacyProcessorFn !== 'function') {
    throw new Error('createRuntimeShadowWrapper: legacyProcessorFn must be a function');
  }
  const opts = options || {};
  const orchDecideImpl = typeof opts._orchDecideImpl === 'function'
    ? opts._orchDecideImpl
    : decideOrchestration;

  return async function orchRuntimeShadowWrapped(msgOpts) {
    let inputSummary;
    try {
      inputSummary = buildSanitizedInputSummary(msgOpts);
    } catch (_) {
      inputSummary = {
        messageType: 'unknown',
        provider: 'unknown',
        source: 'unknown',
        modality: 'unknown',
        textLength: 0,
        transcriptLength: 0
      };
    }

    const shadowMode = process.env[SHADOW_MODE_ENV] || 'off';
    const capture = shadowMode === TRACE_ONLY_TOKEN
      ? createCapabilityProjectionSummaryCapture()
      : null;
    const legacyMsgOpts = capture
      ? attachCapabilityProjectionSinkToWrapperContext(msgOpts, capture.sink)
      : msgOpts;
    const legacyResult = await legacyProcessorFn(legacyMsgOpts);
    if (shadowMode !== TRACE_ONLY_TOKEN) {
      return legacyResult;
    }

    const capabilityProjectionSummary = capture ? capture.getSummary() : null;
    const legacyResultSummary = buildSanitizedLegacyResultSummary(legacyResult);
    const legacyEvidenceSummary = buildEnrichedLegacyResultSummary(legacyResult);
    const legacyResultRef = legacyEvidenceSummary.refCount > 0
      ? safeEvidenceRef('legacy', 'result_reference', legacyEvidenceSummary)
      : null;

    try {
      const orchInput = buildShadowOrchInput(inputSummary, legacyResultSummary, legacyResultRef);
      const orchDecision = orchDecideImpl(orchInput);
      recordShadowEvidence(
        orchDecision,
        inputSummary,
        legacyEvidenceSummary,
        legacyResultRef,
        capabilityProjectionSummary
      );
    } catch (shadowErr) {
      recordShadowFailure(
        shadowErr,
        inputSummary,
        legacyEvidenceSummary,
        legacyResultRef,
        capabilityProjectionSummary
      );
    }

    return legacyResult;
  };
}

module.exports = {
  createRuntimeShadowWrapper,
  getShadowEvidenceSnapshot,
  ORCH_SHADOW_EVIDENCE_MARKER,
  ORCH_SHADOW_EVIDENCE_SCHEMA,
  ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA,
  ORCH_SHADOW_LEGACY_EVIDENCE_SCHEMA,
  SHADOW_MODE_ENV,
  TRACE_ONLY_TOKEN
};
