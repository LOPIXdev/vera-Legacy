'use strict';

const crypto = require('crypto');

const contracts = require('./contracts');
const validators = require('./validators');

function stableSortObject(value) {
  if (Array.isArray(value)) return value.map(stableSortObject);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = stableSortObject(value[key]);
  return out;
}

function hashRef(prefix, value) {
  if (typeof value === 'string' && /^[a-z0-9][a-z0-9:_-]{2,127}$/i.test(value)) return value;
  const serialized = typeof value === 'string' ? value : JSON.stringify(stableSortObject(value));
  return `${prefix}_${crypto.createHash('sha256').update(String(serialized)).digest('hex').slice(0, 16)}`;
}

function createFallbackSafeReplyDirective() {
  return {
    replyClass: 'blocked_invalid_input',
    directiveToken: 'fail_closed',
    nonAuthoritativeHintPresent: false,
    requiresHumanReview: false
  };
}

function createDecisionId(parts) {
  return hashRef('orch', parts);
}

function summarizeProvenance(normalizedInput, tcoreStatus) {
  return {
    semanticSource: normalizedInput.cortexDecision.decisionOwner || 'unknown',
    stateSnapshotStatus: normalizedInput.stateSnapshot.sessionStatus || 'unknown',
    tcorePlanStatus: tcoreStatus,
    usedLegacyReference: Boolean(normalizedInput.legacyResultRef),
    diagnosticRefCount: normalizedInput.diagnosticRefs.length,
    noteTokens: [
      'structured_inputs_only',
      'non_executing_contract',
      normalizedInput.legacyResultRef ? 'legacy_reference_present' : 'legacy_reference_absent'
    ]
  };
}

function summarizeDiagnostics(normalizedInput, validation, inputStatus) {
  return {
    summaryType: 'orchestration_decision',
    inputStatus,
    warningCount: validation.warnings.length,
    rejectedFieldCount: validation.rejectedFields.length,
    diagnosticRefCount: normalizedInput.diagnosticRefs.length,
    inputSchemaRefs: [
      normalizedInput.inputEnvelope.schemaVersion,
      normalizedInput.stateSnapshot.schemaVersion,
      normalizedInput.cortexDecision.decisionSchemaVersion,
      normalizedInput.tcorePlan.schemaVersion
    ].filter(Boolean)
  };
}

function buildFailClosedDecision(validation) {
  const normalizedInput = validation.sanitized || {};
  const inputEnvelope = normalizedInput.inputEnvelope || {};
  const stateSnapshot = normalizedInput.stateSnapshot || {};
  const cortexDecision = normalizedInput.cortexDecision || {};
  const tcorePlan = normalizedInput.tcorePlan || {};
  const diagnosticRefs = Array.isArray(normalizedInput.diagnosticRefs) ? normalizedInput.diagnosticRefs : [];

  const decision = {
    schemaVersion: contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION,
    orchestrationDecisionId: createDecisionId({
      decisionStatus: 'invalid_input',
      inputEnvelopeRef: inputEnvelope.envelopeId || null,
      stateSnapshotRef: stateSnapshot.snapshotId || null,
      semanticDecisionRef: hashRef('sem', cortexDecision),
      tcorePlanRef: hashRef('tplan', tcorePlan)
    }),
    decisionStatus: 'invalid_input',
    orchestrationPath: 'blocked_fail_closed',
    handoffMode: 'none',
    executorBoundary: 'non_executing_contract_only',
    safetyClass: 'fail_closed',
    semanticDecisionRef: hashRef('sem', cortexDecision),
    stateSnapshotRef: hashRef('snap', stateSnapshot),
    tcorePlanRef: hashRef('tplan', tcorePlan),
    legacyResultRef: normalizedInput.legacyResultRef || null,
    safeReplyDirective: createFallbackSafeReplyDirective(),
    blockedReason: 'invalid_input',
    holdReason: null,
    warnings: validation.warnings
      .concat(validation.errors.map(error => `error_${String(error).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`))
      .slice(0, 16),
    diagnosticSummary: {
      summaryType: 'orchestration_decision',
      inputStatus: 'invalid_input_fail_closed',
      warningCount: validation.warnings.length,
      rejectedFieldCount: validation.rejectedFields.length,
      diagnosticRefCount: diagnosticRefs.length,
      inputSchemaRefs: [
        inputEnvelope.schemaVersion,
        stateSnapshot.schemaVersion,
        cortexDecision.decisionSchemaVersion,
        tcorePlan.schemaVersion
      ].filter(Boolean)
    },
    provenanceSummary: {
      semanticSource: cortexDecision.decisionOwner || 'unknown',
      stateSnapshotStatus: stateSnapshot.sessionStatus || 'unknown',
      tcorePlanStatus: tcorePlan.operationStatus || 'unknown',
      usedLegacyReference: Boolean(normalizedInput.legacyResultRef),
      diagnosticRefCount: diagnosticRefs.length,
      noteTokens: ['fail_closed', 'structured_inputs_only', 'non_executing_contract']
    }
  };

  return decision;
}

function deriveDecisionShape(normalizedInput, validation) {
  const tcoreStatus = normalizedInput.tcorePlan.operationStatus;

  let decisionStatus = 'ready_for_handoff';
  let orchestrationPath = normalizedInput.legacyResultRef
    ? 'structured_contract_with_legacy_reference'
    : 'structured_contract_handoff';
  let handoffMode = normalizedInput.legacyResultRef
    ? 'contract_with_legacy_reference'
    : 'contract_only';
  let safetyClass = 'no_execute';
  let blockedReason = null;
  let holdReason = null;

  if (tcoreStatus === 'blocked') {
    decisionStatus = 'blocked';
    orchestrationPath = 'structured_blocked_handoff';
    handoffMode = 'contract_only';
    safetyClass = 'blocked_no_execute';
    blockedReason = normalizedInput.tcorePlan.blockedReason || 'blocked_by_tcore_plan';
  } else if (tcoreStatus === 'hold') {
    decisionStatus = 'hold';
    orchestrationPath = 'structured_hold_handoff';
    handoffMode = 'contract_only';
    safetyClass = 'hold_no_execute';
    holdReason = normalizedInput.tcorePlan.holdReason || 'hold_requested_by_tcore_plan';
  }

  const decision = {
    schemaVersion: contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION,
    orchestrationDecisionId: createDecisionId({
      decisionStatus,
      orchestrationPath,
      handoffMode,
      inputEnvelopeRef: normalizedInput.inputEnvelope.envelopeId,
      stateSnapshotRef: normalizedInput.stateSnapshot.snapshotId,
      semanticDecisionRef: hashRef('sem', normalizedInput.cortexDecision),
      tcorePlanRef: hashRef('tplan', normalizedInput.tcorePlan),
      legacyResultRef: normalizedInput.legacyResultRef
    }),
    decisionStatus,
    orchestrationPath,
    handoffMode,
    executorBoundary: 'non_executing_contract_only',
    safetyClass,
    semanticDecisionRef: hashRef('sem', normalizedInput.cortexDecision),
    stateSnapshotRef: normalizedInput.stateSnapshot.snapshotId,
    tcorePlanRef: hashRef('tplan', normalizedInput.tcorePlan),
    legacyResultRef: normalizedInput.legacyResultRef || null,
    safeReplyDirective: Object.assign(createFallbackSafeReplyDirective(), normalizedInput.tcorePlan.safeReplyDirective),
    blockedReason,
    holdReason,
    warnings: validation.warnings.slice(0, 16).map(item => String(item).toLowerCase().replace(/[^a-z0-9]+/g, '_')),
    diagnosticSummary: summarizeDiagnostics(normalizedInput, validation, 'normalized'),
    provenanceSummary: summarizeProvenance(normalizedInput, tcoreStatus || 'unknown')
  };

  return decision;
}

function validateOrchestrationDecision(decision) {
  return validators.validateOrchestrationDecision(decision);
}

function decideOrchestration(input) {
  const inputValidation = validators.validateOrchestrationInput(input);
  if (!inputValidation.ok) {
    const failClosedDecision = buildFailClosedDecision(inputValidation);
    const failClosedValidation = validateOrchestrationDecision(failClosedDecision);
    if (!failClosedValidation.ok) {
      throw new Error(`Invalid fail-closed OrchestrationDecision: ${failClosedValidation.errors.join('; ')}`);
    }
    return failClosedDecision;
  }

  const decision = deriveDecisionShape(inputValidation.sanitized, inputValidation);
  const decisionValidation = validateOrchestrationDecision(decision);
  if (!decisionValidation.ok) {
    throw new Error(`Invalid OrchestrationDecision: ${decisionValidation.errors.join('; ')}`);
  }
  return decision;
}

module.exports = {
  decideOrchestration,
  validateOrchestrationDecision
};
