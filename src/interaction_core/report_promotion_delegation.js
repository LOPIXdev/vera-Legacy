'use strict';

// RP-13: Source/test-only promote delegation helper.
// This is the ONLY module authorized to emit promoteNow:true / promotionAuthorized:true.
// The RP-10 decision owner is called purely as a shadow_decision wouldPromote ORACLE and is
// never mutated. Promote authority lives here, behind the VERA_RP_REPORT_PROMOTION_MODE=promote
// gate (default off, never set in env during RP-13).
//
// Boundaries (asserted by scripts/rp13_report_promotion_delegation_guard.js):
// - No require of the message processor or intent router (no cycle, no router coupling).
// - No filesystem, no network, no model calls, no executor core. Deterministic report
//   read+render is supplied entirely through injected deps.
// - No report write functions. No canonical/pending/profile/outbox/auth/users mutation.
// - No raw user-message text inspection. No phrase/keyword/regex routing. reportTarget provenance
//   comes only from sanitized validated semantic-projection metadata (or an explicitly injected
//   safe-provenance target in unit harnesses).

const crypto = require('crypto');
const path = require('path');
const reportPromotionDecisionOwner = require('./report_promotion_decision_owner');
const {
  validateSemanticCapabilityDecision
} = require('./semantic_capability_decision_validator');

const DELEGATION_VERSION = 'vera.report_promotion_delegation.v1';
const MODE_OFF = reportPromotionDecisionOwner.MODE_OFF;
const MODE_SHADOW_DECISION = reportPromotionDecisionOwner.MODE_SHADOW_DECISION;
const MODE_PROMOTE = reportPromotionDecisionOwner.MODE_PROMOTE;
const PROMOTION_GATE_ENV = reportPromotionDecisionOwner.PROMOTION_GATE_ENV;

const LEGACY_RESPONSE_OWNER = 'dispatchResolvedRoute';
const NEW_RESPONSE_OWNER = 'report_promotion_delegation';
const SAFE_REPORT_TARGET_PROVENANCE = 'validated_semantic_projection';
const REQUIRED_LEGACY_INTENT = 'fallback';
const DETERMINISTIC_BOUNDARY = {
  daily: 'daily_report_read_format',
  weekly: 'weekly_report_read_format'
};
const REPORT_QUALITY_FAIL_CLOSED_EVIDENCE_VERSION = 'vera.report_quality_fail_closed_evidence.v1';
const TARGET_EVIDENCE_STATUSES = new Set([
  'validated',
  'missing',
  'ambiguous',
  'unsupported',
  'unsafe',
  'insufficient',
  'route_only'
]);
const NO_DATA_REASON_BY_FAILURE = Object.freeze({
  empty_day: 'none',
  days_with_any_data_zero: 'none',
  daily_data_completeness_missing: 'insufficient',
  weekly_days_with_any_data_missing: 'insufficient',
  outside_requested_period: 'outside_requested_period',
  unknown_report_target: 'unsupported_target',
  unsupported_report_target: 'unsupported_target',
  unsupported_target: 'unsupported_target',
  daily_report_object_missing: 'no_valid_report',
  weekly_report_object_missing: 'no_valid_report',
  daily_builder_error: 'no_valid_report',
  weekly_builder_error: 'no_valid_report',
  missing_buildDailyReport_dependency: 'no_valid_report',
  missing_buildWeeklyReport_dependency: 'no_valid_report',
  render_empty: 'no_valid_report',
  missing_renderDailyResponse_dependency: 'renderer_unavailable',
  missing_renderWeeklyResponse_dependency: 'renderer_unavailable',
  daily_renderer_error: 'renderer_unavailable',
  weekly_renderer_error: 'renderer_unavailable'
});
const DATA_STATUS_BY_NO_DATA_REASON = Object.freeze({
  none: 'none',
  insufficient: 'insufficient',
  outside_requested_period: 'outside_requested_period',
  unsupported_target: 'unsupported_target',
  renderer_unavailable: 'renderer_unavailable',
  no_valid_report: 'no_valid_report'
});
const RP13_TARGET_VALIDATION_STATUSES = new Set([
  'validated',
  'missing',
  'ambiguous',
  'unsupported',
  'unsafe',
  'insufficient',
  'raw_signal_only',
  'negated'
]);
const RP13_PERIOD_BINDING_STATUSES = new Set([
  'bound',
  'current_explicit',
  'absent',
  'ambiguous',
  'invalid',
  'unsafe'
]);
const RP13_INTENT_STRENGTHS = new Set([
  'strong_coherent_report_intent',
  'weak_raw_signal',
  'ambiguous_mixed_signal',
  'negated_non_report',
  'support_or_recommendation',
  'unknown'
]);
const RP13_DATA_AVAILABILITY_STATUSES = new Set([
  'available',
  'none',
  'insufficient',
  'outside_requested_period',
  'unsupported_target',
  'renderer_unavailable',
  'no_valid_report',
  'not_applicable'
]);
const RP13_RENDERER_PERIOD_SOURCE_STATUSES = new Set([
  'safe',
  'missing',
  'unsafe'
]);
const RP13_CANDIDATE_VALIDATION_REASON = Object.freeze({
  suppressed: 'invalid',
  missing_period: 'missing_period',
  weak_intent: 'intent_weak',
  raw_signal_only: 'raw_signal_only',
  negated: 'explicit_non_report',
  unsafe: 'unsafe',
  invalid: 'invalid'
});
const RP13_TARGET_VALIDATION_REASON = Object.freeze({
  missing: 'missing_target',
  ambiguous: 'ambiguous_target',
  unsupported: 'unsupported_target',
  unsafe: 'unsafe_target',
  insufficient: 'target_invalid',
  raw_signal_only: 'raw_signal_only',
  negated: 'explicit_non_report'
});
const RP13_DATA_STATUS_REASON = Object.freeze({
  none: 'no_data',
  insufficient: 'data_missing',
  outside_requested_period: 'no_data',
  unsupported_target: 'unsupported_target',
  renderer_unavailable: 'renderer_period_missing',
  no_valid_report: 'no_data',
  not_applicable: 'data_missing'
});
const RP13_BOUND_PERIOD_KINDS = new Set(['specific_day', 'specific_week', 'date_range']);
const RP13_CURRENT_PERIOD_KINDS = new Set(['current_day', 'current_week']);
const RP13_REPORT_TARGET_KINDS = new Set(['daily', 'weekly']);
const CLARIFICATION_REASON_BY_FAILURE = Object.freeze({
  missing_or_unsafe_report_target_provenance: 'insufficient_target_evidence',
  unsafe_report_target_provenance: 'unsafe_target',
  route_only_metadata_not_allowed: 'route_only_target',
  unknown_report_target: 'missing_target',
  missing_report_target: 'missing_target',
  ambiguous_report_target: 'ambiguous_target',
  unsupported_report_target: 'unsupported_target',
  unsupported_target: 'unsupported_target'
});
const TARGET_STATUS_BY_CLARIFICATION_REASON = Object.freeze({
  missing_target: 'missing',
  ambiguous_target: 'ambiguous',
  unsupported_target: 'unsupported',
  unsafe_target: 'unsafe',
  route_only_target: 'route_only',
  insufficient_target_evidence: 'insufficient'
});
const TRACE_REPORT_CONTRACT_SUMMARY_KEYS = Object.freeze([
  'requestedPeriodKind',
  'requestedPeriodStart',
  'requestedPeriodEnd',
  'periodBindingStatus',
  'isCurrentPeriodExplicit',
  'targetIntentStrength',
  'rawSignalOnly',
  'explicitNonReport',
  'negativeIntentMarker',
  'reportTargetValidationStatus',
  'reportCandidateProvenanceTier',
  'rp13Eligible',
  'promotionBlockers',
  'rendererPeriodSourceKind',
  'rendererPeriodSourceStatus',
  'reportFinalizationSafetyStatus',
  'finalOwner',
  'finalRoute',
  'canonicalMutationKind',
  'pendingMutationKind',
  'reportOutputProduced',
  'fabricatedReport'
]);
const REPORT_CANDIDATE_MODULE_PATH = path.join(__dirname, 'report' + '_candidate_projection');
const REPORTS_MODULE_PATH = path.join(__dirname, '..', 'modules', 'reports');
const USFG_MODULE_PATH = path.join(__dirname, 'universal_semantic_finalization');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeMode(value) {
  const token = normalizeString(value);
  if (token === MODE_SHADOW_DECISION) return MODE_SHADOW_DECISION;
  if (token === MODE_PROMOTE) return MODE_PROMOTE;
  return MODE_OFF;
}

function normalizeReportTarget(value) {
  const token = normalizeString(value);
  if (token === 'daily') return 'daily';
  if (token === 'weekly') return 'weekly';
  return 'unknown';
}

function normalizeEvidenceToken(value) {
  const token = normalizeString(value);
  if (!token) return null;
  const sliced = token.slice(0, 96);
  for (let i = 0; i < sliced.length; i += 1) {
    const code = sliced.charCodeAt(i);
    const ok = (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || sliced[i] === '_'
      || sliced[i] === ':'
      || sliced[i] === '-';
    if (!ok) return null;
  }
  return sliced;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeRp13Enum(value, allowed, fallback) {
  const token = normalizeEvidenceToken(value);
  return token && allowed.has(token) ? token : fallback;
}

function appendRp13Blocker(blockers, reason) {
  const token = normalizeEvidenceToken(reason);
  if (!token || token === 'none' || blockers.indexOf(token) >= 0) return;
  blockers.push(token);
}

function copyRp13Blockers(blockers) {
  const out = [];
  const source = Array.isArray(blockers) ? blockers : [];
  for (const reason of source) {
    appendRp13Blocker(out, reason);
    if (out.length >= 8) break;
  }
  return out;
}

function resolveRp13ContractInput(input) {
  const source = isPlainObject(input) ? input : {};
  const decision = isPlainObject(source.decision) ? source.decision : null;
  if (isPlainObject(source.reportContractEvidence)) {
    return {
      decision,
      contract: source.reportContractEvidence
    };
  }
  if (decision && isPlainObject(decision.reportContractEvidence)) {
    return {
      decision,
      contract: decision.reportContractEvidence
    };
  }
  if (isPlainObject(source.reportTargetEvidence)
      || isPlainObject(source.requestedPeriod)
      || isPlainObject(source.reportIntentEvidence)
      || isPlainObject(source.reportCandidateEvidence)) {
    return {
      decision,
      contract: source
    };
  }
  return {
    decision,
    contract: null
  };
}

function resolveRuntimeContractDecision(input) {
  const source = isPlainObject(input) ? input : {};
  const runtime = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  const evaluation = runtime && isPlainObject(runtime.evaluation) ? runtime.evaluation : null;
  const runtimeDecision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
  if (runtimeDecision) return runtimeDecision;
  return isPlainObject(source.semanticDecision) ? source.semanticDecision : null;
}

function getRendererPeriodSourceContractHelper() {
  return require(REPORTS_MODULE_PATH).deriveRendererPeriodSourceFromContract;
}

function getReportFinalizationSafetyContractHelper() {
  return require(USFG_MODULE_PATH).deriveReportFinalizationSafetyFromContract;
}

function getReportCandidateContractHelper() {
  return require(REPORT_CANDIDATE_MODULE_PATH).projectReportCandidateFromContract;
}

function normalizeIsoDateOrNull(value) {
  const token = normalizeString(value);
  return token && /^\d{4}-\d{2}-\d{2}$/.test(token) ? token : null;
}

function resolveRuntimeContractDataAvailabilityStatus(input) {
  const source = isPlainObject(input) ? input : {};
  const status = normalizeEvidenceToken(source.dataAvailabilityStatus);
  return status && RP13_DATA_AVAILABILITY_STATUSES.has(status) ? status : 'available';
}

function deriveRuntimeTraceFinalRoute(contract) {
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence)
    ? contract.reportCandidateEvidence
    : {};
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility)
    ? contract.rp13PromotionEligibility
    : {};
  const renderer = isPlainObject(contract && contract.rendererPeriodSource)
    ? contract.rendererPeriodSource
    : {};
  const finalization = isPlainObject(contract && contract.reportFinalizationSafety)
    ? contract.reportFinalizationSafety
    : {};

  if (rp13.eligible === true && renderer.safetyStatus === 'safe') {
    return candidate.candidateSummary === 'weekly_report' ? 'weekly_report' : 'report';
  }
  if (finalization.allowedFinalizationClass === 'report_no_data') return 'report_no_data';
  if (finalization.allowedFinalizationClass === 'report_target_clarification') {
    return 'report_target_clarification';
  }
  return 'no_report';
}

function deriveRuntimeTraceFinalOwner(contract) {
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility)
    ? contract.rp13PromotionEligibility
    : {};
  const renderer = isPlainObject(contract && contract.rendererPeriodSource)
    ? contract.rendererPeriodSource
    : {};
  const finalization = isPlainObject(contract && contract.reportFinalizationSafety)
    ? contract.reportFinalizationSafety
    : {};

  if (rp13.eligible === true && renderer.safetyStatus === 'safe') {
    return NEW_RESPONSE_OWNER;
  }
  if (finalization.allowedFinalizationClass === 'report_no_data'
      || finalization.allowedFinalizationClass === 'report_target_clarification') {
    return 'deterministic_report_authority_fail_closed';
  }
  if (finalization.status === 'unsafe' || finalization.status === 'non_report_suppressed') {
    return 'deterministic_report_authority_fail_closed';
  }
  return 'deterministic_report_authority_not_applicable';
}

function deriveTraceReportContractSummary(contract) {
  const period = isPlainObject(contract && contract.requestedPeriod)
    ? contract.requestedPeriod
    : {};
  const target = isPlainObject(contract && contract.reportTargetEvidence)
    ? contract.reportTargetEvidence
    : {};
  const intent = isPlainObject(contract && contract.reportIntentEvidence)
    ? contract.reportIntentEvidence
    : {};
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility)
    ? contract.rp13PromotionEligibility
    : {};
  const renderer = isPlainObject(contract && contract.rendererPeriodSource)
    ? contract.rendererPeriodSource
    : {};
  const finalization = isPlainObject(contract && contract.reportFinalizationSafety)
    ? contract.reportFinalizationSafety
    : {};

  return {
    requestedPeriodKind: normalizeEvidenceToken(period.kind) || 'none',
    requestedPeriodStart: normalizeIsoDateOrNull(period.startDate),
    requestedPeriodEnd: normalizeIsoDateOrNull(period.endDate),
    periodBindingStatus: normalizeEvidenceToken(period.periodBindingStatus) || 'absent',
    isCurrentPeriodExplicit: period.isCurrentPeriodExplicit === true,
    targetIntentStrength: normalizeEvidenceToken(intent.targetIntentStrength) || 'unknown',
    rawSignalOnly: intent.rawSignalOnly === true || rp13.rawSignalOnly === true,
    explicitNonReport: intent.explicitNonReport === true || rp13.explicitNonReport === true,
    negativeIntentMarker: normalizeEvidenceToken(intent.negativeIntentMarker) || 'none',
    reportTargetValidationStatus: normalizeEvidenceToken(target.reportTargetValidationStatus) || 'missing',
    reportCandidateProvenanceTier: normalizeEvidenceToken(target.reportCandidateProvenanceTier) || 'unknown',
    rp13Eligible: rp13.eligible === true,
    promotionBlockers: copyRp13Blockers(rp13.promotionBlockers),
    rendererPeriodSourceKind: normalizeEvidenceToken(renderer.kind) || 'none',
    rendererPeriodSourceStatus: normalizeEvidenceToken(renderer.safetyStatus) || 'missing',
    reportFinalizationSafetyStatus: normalizeEvidenceToken(finalization.status) || 'unsafe',
    finalOwner: deriveRuntimeTraceFinalOwner(contract),
    finalRoute: deriveRuntimeTraceFinalRoute(contract),
    canonicalMutationKind: 'none',
    pendingMutationKind: 'none',
    reportOutputProduced: rp13.eligible === true && renderer.safetyStatus === 'safe',
    fabricatedReport: false
  };
}

function validateTraceReportContractSummaryShape(summary) {
  if (!isPlainObject(summary)) return false;
  const keys = Object.keys(summary).sort();
  const expected = TRACE_REPORT_CONTRACT_SUMMARY_KEYS.slice().sort();
  if (keys.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (keys[i] !== expected[i]) return false;
  }
  return true;
}

function resolveRuntimeContractReason(contract) {
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility)
    ? contract.rp13PromotionEligibility
    : {};
  const finalization = isPlainObject(contract && contract.reportFinalizationSafety)
    ? contract.reportFinalizationSafety
    : {};

  if (finalization.allowedFinalizationClass === 'report_no_data') return 'no_data';
  if (finalization.allowedFinalizationClass === 'report_target_clarification') {
    return normalizeEvidenceToken(finalization.reason) || 'ambiguous_target';
  }
  if (finalization.status === 'non_report_suppressed') {
    return normalizeEvidenceToken(finalization.reason) || 'explicit_non_report';
  }
  return normalizeEvidenceToken(finalization.reason)
    || normalizeEvidenceToken(rp13.reason)
    || 'invalid';
}

function buildRuntimeContractProjection(decision, validation, currentDateStr, dataAvailabilityStatus) {
  const candidateProjection = getReportCandidateContractHelper()({ decision, validation });
  const rp13Projection = projectRp13PromotionEligibilityFromContract({
    decision,
    validation,
    reportContractEvidence: candidateProjection.reportContractEvidence,
    dataAvailabilityStatus
  });
  const rendererProjection = getRendererPeriodSourceContractHelper()({
    reportContractEvidence: rp13Projection.reportContractEvidence,
    currentDateStr
  });
  const finalizationProjection = getReportFinalizationSafetyContractHelper()({
    reportContractEvidence: rendererProjection.reportContractEvidence,
    dataAvailabilityStatus
  });
  const projectedContract = cloneJson(finalizationProjection.reportContractEvidence) || {};
  const traceReportContractSummary = deriveTraceReportContractSummary(projectedContract);
  projectedContract.traceReportContractSummary = traceReportContractSummary;

  const projectedDecision = cloneJson(validation && validation.normalizedDecision
    ? validation.normalizedDecision
    : decision);
  projectedDecision.reportContractEvidence = cloneJson(projectedContract);
  const projectedValidation = validateSemanticCapabilityDecision(projectedDecision);
  if (!projectedValidation.ok || !validateTraceReportContractSummaryShape(traceReportContractSummary)) {
    return {
      ok: false,
      reason: 'invalid',
      validationErrorCount: projectedValidation.errors ? projectedValidation.errors.length : 0,
      reportContractEvidence: projectedContract
    };
  }

  const rp13 = isPlainObject(projectedContract.rp13PromotionEligibility)
    ? projectedContract.rp13PromotionEligibility
    : {};
  const renderer = isPlainObject(projectedContract.rendererPeriodSource)
    ? projectedContract.rendererPeriodSource
    : {};
  const finalization = isPlainObject(projectedContract.reportFinalizationSafety)
    ? projectedContract.reportFinalizationSafety
    : {};
  const target = isPlainObject(projectedContract.reportTargetEvidence)
    ? projectedContract.reportTargetEvidence
    : {};
  const candidate = isPlainObject(projectedContract.reportCandidateEvidence)
    ? projectedContract.reportCandidateEvidence
    : {};
  const builderRefDate = renderer.safetyStatus === 'safe'
    ? normalizeIsoDateOrNull(renderer.endDate)
    : null;
  const reportTarget = normalizeReportTarget(candidate.targetKind || target.targetKind);

  return {
    ok: true,
    contractPresent: true,
    contractValid: true,
    consumed: true,
    helperChainActivated: true,
    requestedDataAvailabilityStatus: dataAvailabilityStatus,
    reportTarget,
    reportTargetProvenance: SAFE_REPORT_TARGET_PROVENANCE,
    builderRefDate,
    canUseContractBuilderRefDate: rp13.eligible === true
      && renderer.safetyStatus === 'safe'
      && !!builderRefDate,
    candidateValidationStatus: normalizeEvidenceToken(candidate.candidateValidationStatus) || 'invalid',
    targetValidationStatus: normalizeEvidenceToken(target.reportTargetValidationStatus) || 'missing',
    rp13Eligible: rp13.eligible === true,
    rp13Reason: normalizeEvidenceToken(rp13.reason) || 'invalid',
    dataAvailabilityStatus: normalizeEvidenceToken(rp13.dataAvailabilityStatus) || dataAvailabilityStatus,
    rendererPeriodSource: cloneJson(renderer),
    reportFinalizationSafety: cloneJson(finalization),
    noDataAllowed: finalization.noDataAllowed === true,
    clarificationAllowed: finalization.clarificationAllowed === true,
    nonReportSuppressed: finalization.nonReportSuppressed === true,
    traceReportContractSummary: cloneJson(traceReportContractSummary),
    failureReasons: copyRp13Blockers(rp13.promotionBlockers),
    reason: resolveRuntimeContractReason(projectedContract),
    reportContractEvidence: projectedContract
  };
}

function deriveRuntimeContractReportEvidence(input) {
  const source = isPlainObject(input) ? input : {};
  const decision = resolveRuntimeContractDecision(source);
  if (!decision || !isPlainObject(decision.reportContractEvidence)) {
    return {
      ok: true,
      contractPresent: false,
      contractValid: false,
      consumed: false,
      helperChainActivated: false,
      requestedDataAvailabilityStatus: resolveRuntimeContractDataAvailabilityStatus(source),
      failureReasons: [],
      reason: 'contract_absent',
      reportContractEvidence: null,
      traceReportContractSummary: null
    };
  }

  const validation = validateSemanticCapabilityDecision(decision);
  if (!validation.ok || !isPlainObject(validation.normalizedDecision)
      || !isPlainObject(validation.normalizedDecision.reportContractEvidence)) {
    return {
      ok: false,
      contractPresent: true,
      contractValid: false,
      consumed: false,
      helperChainActivated: false,
      requestedDataAvailabilityStatus: resolveRuntimeContractDataAvailabilityStatus(source),
      validationErrorCount: validation.errors ? validation.errors.length : 0,
      failureReasons: ['invalid'],
      reason: 'invalid',
      reportContractEvidence: cloneJson(decision.reportContractEvidence),
      traceReportContractSummary: null
    };
  }

  const currentDateStr = normalizeString(source.currentDateStr)
    || resolveContext(source).dateStr
    || null;
  const dataAvailabilityStatus = resolveRuntimeContractDataAvailabilityStatus(source);
  return buildRuntimeContractProjection(
    validation.normalizedDecision,
    validation,
    currentDateStr,
    dataAvailabilityStatus
  );
}

function resolveRp13DataAvailabilityStatus(input) {
  const source = isPlainObject(input) ? input : {};
  return normalizeRp13Enum(
    source.dataAvailabilityStatus,
    RP13_DATA_AVAILABILITY_STATUSES,
    'not_applicable'
  );
}

function resolveRp13RendererPeriodSourceStatus(input, contract) {
  const source = isPlainObject(input) ? input : {};
  const renderer = isPlainObject(contract && contract.rendererPeriodSource)
    ? contract.rendererPeriodSource
    : null;
  return normalizeRp13Enum(
    renderer && renderer.safetyStatus || source.rendererPeriodSourceStatus,
    RP13_RENDERER_PERIOD_SOURCE_STATUSES,
    'missing'
  );
}

function resolveRp13TargetValidationStatus(candidate, target) {
  return normalizeRp13Enum(
    candidate && candidate.targetValidationStatus
      || target && target.reportTargetValidationStatus,
    RP13_TARGET_VALIDATION_STATUSES,
    'missing'
  );
}

function resolveRp13PeriodBindingStatus(candidate, period) {
  return normalizeRp13Enum(
    period && period.periodBindingStatus
      || candidate && candidate.requestedPeriodStatus,
    RP13_PERIOD_BINDING_STATUSES,
    'absent'
  );
}

function resolveRp13IntentStrength(candidate, intent) {
  return normalizeRp13Enum(
    intent && intent.targetIntentStrength
      || candidate && candidate.intentStrength,
    RP13_INTENT_STRENGTHS,
    'unknown'
  );
}

function resolveRp13ProvenanceTier(candidate, target) {
  return normalizeEvidenceToken(candidate && candidate.provenanceTier
    || target && target.reportCandidateProvenanceTier)
    || 'unknown';
}

function resolveRp13TargetKind(candidate, target) {
  const token = normalizeEvidenceToken(candidate && candidate.targetKind || target && target.targetKind);
  return token || 'unknown';
}

function resolveRp13RawSignalOnly(candidate, target, intent, targetValidationStatus, intentStrength) {
  const provenanceTier = resolveRp13ProvenanceTier(candidate, target);
  return !!(intent && intent.rawSignalOnly === true)
    || targetValidationStatus === 'raw_signal_only'
    || intentStrength === 'weak_raw_signal'
    || provenanceTier === 'raw_signal'
    || normalizeEvidenceToken(candidate && candidate.candidateValidationStatus) === 'raw_signal_only';
}

function resolveRp13ExplicitNonReport(intent, targetValidationStatus, intentStrength) {
  const marker = normalizeEvidenceToken(intent && intent.negativeIntentMarker);
  return !!(intent && intent.explicitNonReport === true)
    || targetValidationStatus === 'negated'
    || intentStrength === 'negated_non_report'
    || marker === 'explicit_non_report'
    || marker === 'report_declined';
}

function addRp13CandidateBlockers(blockers, candidate) {
  if (!isPlainObject(candidate)) {
    appendRp13Blocker(blockers, 'invalid');
    return;
  }
  const candidateValidationStatus = normalizeEvidenceToken(candidate.candidateValidationStatus);
  if (candidateValidationStatus === 'valid') {
    if (candidate.candidateKind !== 'validated' || candidate.candidateSuppressed === true) {
      appendRp13Blocker(blockers, 'invalid');
    }
    return;
  }
  const suppressionReason = normalizeEvidenceToken(candidate.suppressionReason);
  appendRp13Blocker(
    blockers,
    suppressionReason && suppressionReason !== 'none'
      ? suppressionReason
      : RP13_CANDIDATE_VALIDATION_REASON[candidateValidationStatus] || 'invalid'
  );
}

function addRp13TargetBlockers(blockers, targetValidationStatus, targetKind) {
  if (targetValidationStatus !== 'validated') {
    appendRp13Blocker(
      blockers,
      RP13_TARGET_VALIDATION_REASON[targetValidationStatus] || 'target_invalid'
    );
  }
  if (!RP13_REPORT_TARGET_KINDS.has(targetKind)) {
    appendRp13Blocker(blockers, targetKind === 'none' ? 'unsupported_target' : 'target_invalid');
  }
}

function addRp13PeriodBlockers(blockers, period, periodBindingStatus) {
  if (!isPlainObject(period)) {
    appendRp13Blocker(blockers, 'missing_period');
    appendRp13Blocker(blockers, 'period_unbound');
    return;
  }

  const kind = normalizeEvidenceToken(period.kind) || 'unknown';
  if (period.periodAnchorAbsent === true) {
    appendRp13Blocker(blockers, 'period_anchor_absent');
    appendRp13Blocker(blockers, 'period_unbound');
  }

  if (periodBindingStatus === 'ambiguous') {
    appendRp13Blocker(blockers, 'period_ambiguous');
    return;
  }
  if (periodBindingStatus === 'invalid' || periodBindingStatus === 'unsafe') {
    appendRp13Blocker(blockers, 'period_invalid');
    return;
  }
  if (periodBindingStatus === 'absent') {
    appendRp13Blocker(blockers, 'missing_period');
    appendRp13Blocker(blockers, 'period_unbound');
    return;
  }

  if (RP13_BOUND_PERIOD_KINDS.has(kind)) {
    if (periodBindingStatus !== 'bound') {
      appendRp13Blocker(blockers, 'period_unbound');
      return;
    }
    if (typeof period.startDate !== 'string' || typeof period.endDate !== 'string') {
      appendRp13Blocker(blockers, 'missing_period');
    }
    if (kind === 'specific_day'
        && typeof period.startDate === 'string'
        && typeof period.endDate === 'string'
        && period.startDate !== period.endDate) {
      appendRp13Blocker(blockers, 'period_invalid');
    }
    return;
  }

  if (RP13_CURRENT_PERIOD_KINDS.has(kind)) {
    if (periodBindingStatus !== 'current_explicit' || period.isCurrentPeriodExplicit !== true) {
      appendRp13Blocker(blockers, 'current_period_not_explicit');
      appendRp13Blocker(blockers, 'period_unbound');
    }
    return;
  }

  appendRp13Blocker(blockers, 'missing_period');
  appendRp13Blocker(blockers, 'period_unbound');
}

function addRp13IntentBlockers(blockers, candidate, target, intent, targetValidationStatus, intentStrength) {
  const marker = normalizeEvidenceToken(intent && intent.negativeIntentMarker);
  const coherence = normalizeEvidenceToken(intent && intent.coherenceStatus) || 'unknown';
  const provenanceTier = resolveRp13ProvenanceTier(candidate, target);
  const explicitNonReport = resolveRp13ExplicitNonReport(intent, targetValidationStatus, intentStrength);
  const rawSignalOnly = resolveRp13RawSignalOnly(candidate, target, intent, targetValidationStatus, intentStrength);

  if (explicitNonReport) appendRp13Blocker(blockers, 'explicit_non_report');
  if (marker === 'general_request_preferred') appendRp13Blocker(blockers, 'non_report_suppressed');
  if (rawSignalOnly) appendRp13Blocker(blockers, 'raw_signal_only');
  if (intentStrength === 'weak_raw_signal') appendRp13Blocker(blockers, 'intent_weak');
  if (intentStrength === 'ambiguous_mixed_signal') appendRp13Blocker(blockers, 'period_ambiguous');
  if (intentStrength === 'support_or_recommendation') appendRp13Blocker(blockers, 'non_report_suppressed');
  if (intentStrength === 'unknown') appendRp13Blocker(blockers, 'intent_weak');
  if (coherence === 'low_coherence' || coherence === 'incoherent') appendRp13Blocker(blockers, 'intent_weak');
  if (provenanceTier === 'route_only') appendRp13Blocker(blockers, 'route_only');
  if (provenanceTier === 'semantic_with_weak_signal' || provenanceTier === 'unknown') {
    appendRp13Blocker(blockers, 'intent_weak');
  }
}

function addRp13DataAvailabilityBlocker(blockers, dataAvailabilityStatus) {
  if (dataAvailabilityStatus === 'available') return;
  appendRp13Blocker(
    blockers,
    RP13_DATA_STATUS_REASON[dataAvailabilityStatus] || 'data_missing'
  );
}

function addRp13RendererBlockers(blockers, rendererPeriodSourceStatus, periodBindingStatus) {
  if (rendererPeriodSourceStatus === 'unsafe') {
    appendRp13Blocker(blockers, 'renderer_period_unsafe');
  }
  if (rendererPeriodSourceStatus === 'safe'
      && periodBindingStatus !== 'bound'
      && periodBindingStatus !== 'current_explicit') {
    appendRp13Blocker(blockers, 'renderer_period_contradiction');
  }
}

function buildRp13PromotionEligibility(contract, input) {
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence)
    ? contract.reportCandidateEvidence
    : null;
  const target = isPlainObject(contract && contract.reportTargetEvidence) ? contract.reportTargetEvidence : null;
  const period = isPlainObject(contract && contract.requestedPeriod) ? contract.requestedPeriod : null;
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : null;
  const targetValidationStatus = resolveRp13TargetValidationStatus(candidate, target);
  const periodBindingStatus = resolveRp13PeriodBindingStatus(candidate, period);
  const intentStrength = resolveRp13IntentStrength(candidate, intent);
  const targetKind = resolveRp13TargetKind(candidate, target);
  const rawSignalOnly = resolveRp13RawSignalOnly(
    candidate,
    target,
    intent,
    targetValidationStatus,
    intentStrength
  );
  const explicitNonReport = resolveRp13ExplicitNonReport(intent, targetValidationStatus, intentStrength);
  const dataAvailabilityStatus = resolveRp13DataAvailabilityStatus(input);
  const rendererPeriodSourceStatus = resolveRp13RendererPeriodSourceStatus(input, contract);
  const blockers = [];

  addRp13CandidateBlockers(blockers, candidate);
  addRp13TargetBlockers(blockers, targetValidationStatus, targetKind);
  addRp13PeriodBlockers(blockers, period, periodBindingStatus);
  addRp13IntentBlockers(blockers, candidate, target, intent, targetValidationStatus, intentStrength);
  if (blockers.length === 0 || dataAvailabilityStatus !== 'not_applicable') {
    addRp13DataAvailabilityBlocker(blockers, dataAvailabilityStatus);
  }
  addRp13RendererBlockers(blockers, rendererPeriodSourceStatus, periodBindingStatus);

  const promotionBlockers = copyRp13Blockers(blockers);
  const eligible = promotionBlockers.length === 0;
  return {
    eligible,
    reason: eligible ? 'eligible' : promotionBlockers[0],
    targetValidationStatus,
    periodBindingStatus,
    intentStrength,
    rawSignalOnly,
    explicitNonReport,
    dataAvailabilityStatus,
    rendererPeriodSourceStatus,
    promotionBlockers
  };
}

function validateRp13ProjectedDecision(decision, projectedContract) {
  if (!isPlainObject(decision)) return { ok: true, errorCount: 0 };
  const clonedDecision = cloneJson(decision);
  clonedDecision.reportContractEvidence = cloneJson(projectedContract);
  const validation = validateSemanticCapabilityDecision(clonedDecision);
  return {
    ok: validation.ok === true,
    errorCount: Array.isArray(validation.errors) ? validation.errors.length : 0
  };
}

function projectRp13PromotionEligibilityFromContract(input) {
  const resolved = resolveRp13ContractInput(input);
  const source = isPlainObject(input) ? input : {};
  if (!isPlainObject(resolved.contract)) {
    const rp13PromotionEligibility = {
      eligible: false,
      reason: 'invalid',
      targetValidationStatus: 'missing',
      periodBindingStatus: 'absent',
      intentStrength: 'unknown',
      rawSignalOnly: false,
      explicitNonReport: false,
      dataAvailabilityStatus: resolveRp13DataAvailabilityStatus(source),
      rendererPeriodSourceStatus: 'missing',
      promotionBlockers: ['invalid']
    };
    return {
      ok: false,
      eligible: false,
      validationOk: true,
      rp13PromotionEligibility,
      reportContractEvidence: {
        rp13PromotionEligibility
      }
    };
  }

  const projectedContract = cloneJson(resolved.contract);
  let rp13PromotionEligibility = buildRp13PromotionEligibility(projectedContract, source);
  projectedContract.rp13PromotionEligibility = rp13PromotionEligibility;

  const validation = validateRp13ProjectedDecision(resolved.decision, projectedContract);
  if (!validation.ok) {
    rp13PromotionEligibility = Object.assign({}, rp13PromotionEligibility, {
      eligible: false,
      reason: 'invalid',
      promotionBlockers: copyRp13Blockers(['invalid'].concat(rp13PromotionEligibility.promotionBlockers || []))
    });
    projectedContract.rp13PromotionEligibility = rp13PromotionEligibility;
  }

  return {
    ok: rp13PromotionEligibility.eligible === true,
    eligible: rp13PromotionEligibility.eligible === true,
    validationOk: validation.ok === true,
    validationErrorCount: validation.errorCount,
    rp13PromotionEligibility,
    reportContractEvidence: projectedContract
  };
}

function firstMappedReason(reasons, map) {
  const source = Array.isArray(reasons) ? reasons : [];
  for (const reason of source) {
    const token = normalizeEvidenceToken(reason);
    if (token && Object.prototype.hasOwnProperty.call(map, token)) return map[token];
  }
  return null;
}

function collectReasonTokens(result, input) {
  const out = [];
  const seen = new Set();
  function add(value) {
    const token = normalizeEvidenceToken(value);
    if (!token || seen.has(token)) return;
    seen.add(token);
    out.push(token);
  }
  const r = isPlainObject(result) ? result : {};
  const source = isPlainObject(input) ? input : {};
  add(r.reason);
  if (Array.isArray(r.failureReasons)) r.failureReasons.forEach(add);
  add(source.reason);
  if (Array.isArray(source.failureReasons)) source.failureReasons.forEach(add);
  return out.slice(0, 16);
}

function normalizeTargetEvidenceStatus(value) {
  const token = normalizeEvidenceToken(value);
  return token && TARGET_EVIDENCE_STATUSES.has(token) ? token : null;
}

function resolveSemanticCapabilityToken(input, result) {
  const source = isPlainObject(input) ? input : {};
  const runtime = isPlainObject(source.semanticRuntime) ? source.semanticRuntime : null;
  const summary = isPlainObject(source.semanticCapabilitySummary)
    ? source.semanticCapabilitySummary
    : runtime && isPlainObject(runtime.semanticCapabilitySummary)
      ? runtime.semanticCapabilitySummary
      : null;
  const evaluation = runtime && isPlainObject(runtime.evaluation) ? runtime.evaluation : null;
  const decision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
  return normalizeEvidenceToken(summary && (summary.capabilityToken || summary.capability))
    || normalizeEvidenceToken(decision && decision.capability)
    || normalizeEvidenceToken(result && result.capability)
    || null;
}

function resolveTargetEvidence(input, result, reasons) {
  const source = isPlainObject(input) ? input : {};
  const r = isPlainObject(result) ? result : {};
  const explicitStatus = normalizeTargetEvidenceStatus(source.targetEvidenceStatus);
  const reportTarget = normalizeReportTarget(source.reportTarget || r.reportTarget);
  const provenance = normalizeEvidenceToken(source.reportTargetProvenance || r.reportTargetProvenance) || 'unknown';
  const clarificationReason = firstMappedReason(reasons, CLARIFICATION_REASON_BY_FAILURE);

  if (explicitStatus) {
    return {
      targetEvidenceStatus: explicitStatus,
      targetKind: explicitStatus === 'validated' ? reportTarget : 'unknown',
      targetProvenance: provenance
    };
  }

  if ((reportTarget === 'daily' || reportTarget === 'weekly')
      && provenance === SAFE_REPORT_TARGET_PROVENANCE) {
    return {
      targetEvidenceStatus: 'validated',
      targetKind: reportTarget,
      targetProvenance: SAFE_REPORT_TARGET_PROVENANCE
    };
  }

  if (clarificationReason && TARGET_STATUS_BY_CLARIFICATION_REASON[clarificationReason]) {
    return {
      targetEvidenceStatus: TARGET_STATUS_BY_CLARIFICATION_REASON[clarificationReason],
      targetKind: 'unknown',
      targetProvenance: provenance === SAFE_REPORT_TARGET_PROVENANCE ? provenance : 'insufficient'
    };
  }

  return {
    targetEvidenceStatus: reportTarget === 'unknown' ? 'missing' : 'unsafe',
    targetKind: 'unknown',
    targetProvenance: provenance === SAFE_REPORT_TARGET_PROVENANCE ? provenance : 'unknown'
  };
}

function resolveNoDataReason(input, reasons) {
  const source = isPlainObject(input) ? input : {};
  const explicit = normalizeEvidenceToken(source.noDataReason);
  if (explicit && DATA_STATUS_BY_NO_DATA_REASON[explicit]) return explicit;
  return firstMappedReason(reasons, NO_DATA_REASON_BY_FAILURE) || 'not_applicable';
}

function resolveClarificationReason(input, reasons) {
  const source = isPlainObject(input) ? input : {};
  const explicit = normalizeEvidenceToken(source.clarificationReason);
  if (explicit && TARGET_STATUS_BY_CLARIFICATION_REASON[explicit]) return explicit;
  return firstMappedReason(reasons, CLARIFICATION_REASON_BY_FAILURE) || 'not_applicable';
}

function resolveRp13Decision(result, noDataReason, clarificationReason) {
  const r = isPlainObject(result) ? result : {};
  if (r.promoteNow === true) return 'promoted';
  if (noDataReason !== 'not_applicable') return 'fail_closed_no_data';
  if (clarificationReason === 'unsupported_target') return 'fail_closed_unsupported_target';
  if (clarificationReason !== 'not_applicable') return 'fail_closed_ambiguous_target';
  if (r.evaluated === true) return 'fail_closed_no_valid_report';
  return 'not_applicable';
}

function resolveRendererStatus(result, targetEvidenceStatus, noDataReason) {
  const r = isPlainObject(result) ? result : {};
  if (r.promoteNow === true) return 'produced_report';
  if (targetEvidenceStatus !== 'validated') return 'not_called_due_to_target_failure';
  if (noDataReason === 'renderer_unavailable') return 'renderer_unavailable';
  if (noDataReason === 'unsupported_target') return 'unsupported_target';
  if (noDataReason === 'none' || noDataReason === 'insufficient' || noDataReason === 'outside_requested_period') {
    return 'not_called_due_to_no_data';
  }
  if (noDataReason === 'no_valid_report') return 'no_valid_report';
  return r.evaluated === true ? 'no_valid_report' : 'not_called';
}

function normalizeMutationKind(value) {
  const token = normalizeEvidenceToken(value);
  if (token === 'write' || token === 'delete' || token === 'pending' || token === 'auth' || token === 'media') {
    return token;
  }
  return 'none';
}

function resolveFinalRoute(result, rp13Decision, finalizationResult) {
  if (isPlainObject(finalizationResult) && finalizationResult.applied === true) {
    return normalizeEvidenceToken(finalizationResult.finalRoute) || 'semantic_finalization';
  }
  const r = isPlainObject(result) ? result : {};
  if (rp13Decision === 'promoted') return r.reportTarget === 'weekly' ? 'weekly_report' : 'report';
  if (rp13Decision === 'fail_closed_no_data') return 'report_no_data';
  if (rp13Decision === 'fail_closed_ambiguous_target'
      || rp13Decision === 'fail_closed_unsupported_target') {
    return 'report_target_clarification';
  }
  return 'no_report';
}

function resolveFinalOwner(result, rp13Decision, finalizationResult) {
  if (isPlainObject(finalizationResult) && finalizationResult.applied === true) {
    return normalizeEvidenceToken(finalizationResult.responseOwner) || 'semantic_finalization_gate';
  }
  if (rp13Decision === 'promoted') return NEW_RESPONSE_OWNER;
  if (isPlainObject(result) && result.evaluated === true) return 'deterministic_report_authority_fail_closed';
  return 'deterministic_report_authority_not_applicable';
}

function resolveUsfgRole(finalizationResult) {
  if (!isPlainObject(finalizationResult)) return 'not_applicable';
  if (finalizationResult.applied === true || finalizationResult.wouldApply === true) return 'finalization_only';
  return 'not_applicable';
}

function getReportPromotionDelegationMode(envOrValue) {
  if (isPlainObject(envOrValue)) {
    return normalizeMode(envOrValue[PROMOTION_GATE_ENV]);
  }
  return normalizeMode(envOrValue);
}

function resolveMode(input) {
  const source = isPlainObject(input) ? input : {};
  if (source.mode != null) return normalizeMode(source.mode);
  if (isPlainObject(source.env)) return getReportPromotionDelegationMode(source.env);
  return getReportPromotionDelegationMode(process.env);
}

function boundedTextEvidence(text) {
  if (typeof text !== 'string' || !text) {
    return { sha256: null, charCount: 0, lineCount: 0 };
  }
  return {
    sha256: crypto.createHash('sha256').update(text).digest('hex'),
    charCount: text.length,
    lineCount: text.split(/\r?\n/).length
  };
}

function resolveContext(input) {
  const source = isPlainObject(input) ? input : {};
  const context = isPlainObject(source.context) ? source.context : {};
  const state = isPlainObject(source.state) ? source.state : {};
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  return {
    rootDir: normalizeString(context.rootDir) || normalizeString(source.rootDir)
      || normalizeString(state.rootDir) || normalizeString(ctx.rootDir) || null,
    userId: normalizeString(context.userId) || normalizeString(source.userId)
      || normalizeString(state.userId) || normalizeString(ctx.userId) || null,
    dateStr: normalizeString(context.dateStr) || normalizeString(source.dateStr)
      || normalizeString(state.dateStr) || normalizeString(ctx.dateStr) || null
  };
}

function resolveSemanticDecisionInput(input) {
  const source = isPlainObject(input) ? input : {};
  if (isPlainObject(source.semanticDecision)) return source.semanticDecision;
  if (isPlainObject(source.semanticCapabilitySummary)) return source.semanticCapabilitySummary;
  return null;
}

// reportTarget provenance: sanitized validated semantic-projection report-candidate metadata only.
// Never raw user text, never legacy fallback route intent, never a default-to-daily.
function resolveReportTargetFromRuntime(runtime) {
  if (!isPlainObject(runtime) || runtime.evaluated !== true) return 'unknown';
  const event = isPlainObject(runtime.event) ? runtime.event : null;
  const candidates = event && isPlainObject(event.semanticCandidates) ? event.semanticCandidates : null;
  const reportCandidate = candidates && isPlainObject(candidates.reportCandidate)
    ? candidates.reportCandidate
    : null;
  const summary = reportCandidate ? normalizeString(reportCandidate.summary) : null;
  if (summary === 'report') return 'daily';
  if (summary === 'weekly_report') return 'weekly';
  return 'unknown';
}

function resolveSafeReportTarget(input) {
  const source = isPlainObject(input) ? input : {};
  const fromRuntime = resolveReportTargetFromRuntime(source.preProjectionSemanticCapabilityRuntime);
  if (fromRuntime === 'daily' || fromRuntime === 'weekly') {
    return { reportTarget: fromRuntime, reportTargetProvenance: SAFE_REPORT_TARGET_PROVENANCE };
  }
  const explicitTarget = normalizeReportTarget(source.reportTarget);
  const explicitProvenance = normalizeString(source.reportTargetProvenance);
  if ((explicitTarget === 'daily' || explicitTarget === 'weekly')
    && explicitProvenance === SAFE_REPORT_TARGET_PROVENANCE) {
    return { reportTarget: explicitTarget, reportTargetProvenance: SAFE_REPORT_TARGET_PROVENANCE };
  }
  return { reportTarget: 'unknown', reportTargetProvenance: 'unknown' };
}

function buildBaseResult(overrides) {
  const s = isPlainObject(overrides) ? overrides : {};
  const promoteNow = s.promoteNow === true;
  const responseText = typeof s.responseText === 'string' && s.responseText ? s.responseText : null;
  const evidence = boundedTextEvidence(responseText);
  const reportTarget = normalizeReportTarget(s.reportTarget);
  return {
    version: DELEGATION_VERSION,
    mode: normalizeMode(s.mode),
    ok: s.ok !== false,
    evaluated: s.evaluated === true,
    eligible: s.eligible === true,
    wouldPromote: s.wouldPromote === true,
    promoteNow: promoteNow,
    promotionAuthorized: s.promotionAuthorized === true && promoteNow,
    behaviorVisible: s.behaviorVisible === true && promoteNow,
    userVisibleReplyChanged: s.userVisibleReplyChanged === true && promoteNow,
    responseOwnershipChanged: s.responseOwnershipChanged === true && promoteNow,
    legacyResponseUnchanged: !promoteNow,
    legacyResponseOwner: LEGACY_RESPONSE_OWNER,
    newResponseOwner: promoteNow ? NEW_RESPONSE_OWNER : null,
    capability: normalizeString(s.capability) || (promoteNow ? 'report_generation' : 'unsupported'),
    reportTarget: reportTarget,
    reportTargetProvenance: normalizeString(s.reportTargetProvenance) || 'unknown',
    deterministicBoundary: normalizeString(s.deterministicBoundary) || 'none',
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    responseText: responseText,
    responseTextSha256: evidence.sha256,
    responseTextCharCount: evidence.charCount,
    responseTextLineCount: evidence.lineCount,
    dataPresent: s.dataPresent === true,
    metadataCoherent: s.metadataCoherent === true && promoteNow,
    failureReasons: Array.isArray(s.failureReasons) ? s.failureReasons.slice() : [],
    reason: normalizeString(s.reason) || 'no_decision',
    contractRuntimeEvidence: Object.prototype.hasOwnProperty.call(s, 'contractRuntimeEvidence')
      ? cloneJson(s.contractRuntimeEvidence)
      : null,
    // Caller payload: the deterministic report object the promoted response.result must reuse.
    // Present only on an authorized promote so the message_processor seam stays byte-identical
    // to the legacy explicit report route (result = reports.buildDailyReport(...)).
    promotedResult: (promoteNow && Object.prototype.hasOwnProperty.call(s, 'promotedResult'))
      ? s.promotedResult
      : null
  };
}

function normalizeReportPromotionDelegationResult(result) {
  return buildBaseResult(isPlainObject(result) ? result : {});
}

function failClosed(details) {
  const s = isPlainObject(details) ? details : {};
  return buildBaseResult(Object.assign({}, s, {
    mode: MODE_PROMOTE,
    ok: s.ok !== false,
    evaluated: true,
    promoteNow: false,
    promotionAuthorized: false,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    dataPresent: s.dataPresent === true,
    metadataCoherent: false
  }));
}

function buildOracleInput(input, context, reportTarget) {
  return {
    mode: MODE_SHADOW_DECISION,
    context: {
      rootDir: context.rootDir,
      userId: context.userId,
      dateStr: context.dateStr
    },
    reportTarget: reportTarget,
    semanticDecision: resolveSemanticDecisionInput(input),
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false
  };
}

function buildDeterministicReport(reportTarget, context, deps) {
  const d = isPlainObject(deps) ? deps : {};
  try {
    if (reportTarget === 'daily') {
      if (typeof d.buildDailyReport !== 'function') {
        return { ok: false, failureReason: 'missing_buildDailyReport_dependency' };
      }
      const reportObject = d.buildDailyReport(context.rootDir, context.userId, context.dateStr);
      if (reportObject == null) return { ok: false, failureReason: 'daily_report_object_missing' };
      return { ok: true, reportObject };
    }
    if (reportTarget === 'weekly') {
      if (typeof d.buildWeeklyReport !== 'function') {
        return { ok: false, failureReason: 'missing_buildWeeklyReport_dependency' };
      }
      const reportObject = d.buildWeeklyReport(context.rootDir, context.userId, context.dateStr);
      if (reportObject == null) return { ok: false, failureReason: 'weekly_report_object_missing' };
      return { ok: true, reportObject };
    }
    return { ok: false, failureReason: 'unknown_report_target' };
  } catch (_err) {
    return {
      ok: false,
      failureReason: reportTarget === 'weekly' ? 'weekly_builder_error' : 'daily_builder_error'
    };
  }
}

// Data-present guard (Codex requirement): previewReady / object-present alone is INSUFFICIENT
// because the report builders return a valid object with emptyDay=true for empty days.
function evaluateDataPresentGuard(reportTarget, reportObject) {
  if (!isPlainObject(reportObject)) {
    return {
      dataPresent: false,
      failureReason: reportTarget === 'weekly' ? 'weekly_report_object_missing' : 'daily_report_object_missing'
    };
  }
  if (reportTarget === 'daily') {
    const dc = reportObject.dataCompleteness;
    if (!isPlainObject(dc) || typeof dc.emptyDay !== 'boolean') {
      return { dataPresent: false, failureReason: 'daily_data_completeness_missing' };
    }
    if (dc.emptyDay === true) return { dataPresent: false, failureReason: 'empty_day' };
    return { dataPresent: true };
  }
  if (reportTarget === 'weekly') {
    if (!Number.isInteger(reportObject.daysWithAnyData)) {
      return { dataPresent: false, failureReason: 'weekly_days_with_any_data_missing' };
    }
    if (reportObject.daysWithAnyData <= 0) {
      return { dataPresent: false, failureReason: 'days_with_any_data_zero' };
    }
    return { dataPresent: true };
  }
  return { dataPresent: false, failureReason: 'unknown_report_target' };
}

function renderDeterministicResponse(reportTarget, reportObject, deps) {
  const d = isPlainObject(deps) ? deps : {};
  try {
    const renderFn = reportTarget === 'weekly' ? d.renderWeeklyResponse : d.renderDailyResponse;
    if (typeof renderFn !== 'function') {
      return {
        ok: false,
        failureReason: reportTarget === 'weekly'
          ? 'missing_renderWeeklyResponse_dependency'
          : 'missing_renderDailyResponse_dependency'
      };
    }
    const responseText = renderFn(reportObject);
    if (typeof responseText !== 'string' || !responseText) {
      return { ok: false, failureReason: 'render_empty' };
    }
    return { ok: true, responseText };
  } catch (_err) {
    return {
      ok: false,
      failureReason: reportTarget === 'weekly' ? 'weekly_renderer_error' : 'daily_renderer_error'
    };
  }
}

function evaluatePromoteMode(input, deps, options) {
  const source = isPlainObject(input) ? input : {};

  // 1. Legacy route must be exactly fallback (RP-13 positive promotion is fallback-only).
  const legacy = isPlainObject(source.legacyResponse) ? source.legacyResponse : {};
  const legacyRoute = isPlainObject(legacy.route) ? legacy.route : {};
  const legacyIntent = normalizeString(legacy.intent) || normalizeString(legacyRoute.intent);
  if (legacyIntent !== REQUIRED_LEGACY_INTENT) {
    return failClosed({ failureReasons: ['legacy_route_not_fallback'], reason: 'legacy_route_not_fallback' });
  }

  // 2. Legacy route must not have mutated state (promote pure-read fallback only).
  if (legacy.mutationAlreadyApplied === true) {
    return failClosed({ failureReasons: ['legacy_route_mutation_applied'], reason: 'legacy_route_mutation_applied' });
  }

  // 3. preProjectionSemanticCapabilityRuntime must be present and evaluated.
  const runtime = source.preProjectionSemanticCapabilityRuntime;
  if (!isPlainObject(runtime) || runtime.evaluated !== true) {
    return failClosed({
      failureReasons: ['missing_pre_projection_semantic_runtime'],
      reason: 'missing_pre_projection_semantic_runtime'
    });
  }

  const context = resolveContext(source);
  const contextFailures = [];
  if (!context.userId) contextFailures.push('missing_userid');
  if (!context.dateStr) contextFailures.push('missing_datestr');
  if (!context.rootDir) contextFailures.push('missing_rootdir');
  if (contextFailures.length) {
    return failClosed({
      failureReasons: contextFailures,
      reason: contextFailures[0]
    });
  }

  const provisionalContractRuntime = deriveRuntimeContractReportEvidence({
    preProjectionSemanticCapabilityRuntime: runtime,
    semanticDecision: resolveSemanticDecisionInput(source),
    currentDateStr: context.dateStr,
    dataAvailabilityStatus: 'available'
  });
  if (provisionalContractRuntime.contractPresent === true && provisionalContractRuntime.contractValid === true
      && provisionalContractRuntime.consumed === true) {
    if (!provisionalContractRuntime.canUseContractBuilderRefDate) {
      return failClosed({
        reportTarget: provisionalContractRuntime.reportTarget,
        reportTargetProvenance: provisionalContractRuntime.reportTargetProvenance,
        contractRuntimeEvidence: provisionalContractRuntime,
        failureReasons: provisionalContractRuntime.failureReasons.length
          ? provisionalContractRuntime.failureReasons
          : [provisionalContractRuntime.reason],
        reason: provisionalContractRuntime.reason
      });
    }

    const contractContext = Object.assign({}, context, {
      dateStr: provisionalContractRuntime.builderRefDate
    });
    const built = buildDeterministicReport(provisionalContractRuntime.reportTarget, contractContext, deps);
    let actualDataAvailabilityStatus = 'available';
    let actualFailureReason = null;

    if (!built.ok) {
      actualFailureReason = built.failureReason;
      actualDataAvailabilityStatus = DATA_STATUS_BY_NO_DATA_REASON[
        NO_DATA_REASON_BY_FAILURE[built.failureReason]
      ] || 'no_valid_report';
    } else {
      const dataGuard = evaluateDataPresentGuard(
        provisionalContractRuntime.reportTarget,
        built.reportObject
      );
      if (!dataGuard.dataPresent) {
        actualFailureReason = dataGuard.failureReason;
        actualDataAvailabilityStatus = DATA_STATUS_BY_NO_DATA_REASON[
          NO_DATA_REASON_BY_FAILURE[dataGuard.failureReason]
        ] || 'not_applicable';
      }
    }

    let finalContractRuntime = provisionalContractRuntime;
    if (actualDataAvailabilityStatus !== 'available') {
      finalContractRuntime = deriveRuntimeContractReportEvidence({
        preProjectionSemanticCapabilityRuntime: runtime,
        semanticDecision: resolveSemanticDecisionInput(source),
        currentDateStr: context.dateStr,
        dataAvailabilityStatus: actualDataAvailabilityStatus
      });
      return failClosed({
        eligible: true,
        reportTarget: finalContractRuntime.reportTarget || provisionalContractRuntime.reportTarget,
        reportTargetProvenance: provisionalContractRuntime.reportTargetProvenance,
        capability: 'report_generation',
        dataPresent: false,
        contractRuntimeEvidence: finalContractRuntime,
        failureReasons: actualFailureReason ? [actualFailureReason] : finalContractRuntime.failureReasons,
        reason: actualFailureReason || finalContractRuntime.reason
      });
    }

    finalContractRuntime = deriveRuntimeContractReportEvidence({
      preProjectionSemanticCapabilityRuntime: runtime,
      semanticDecision: resolveSemanticDecisionInput(source),
      currentDateStr: context.dateStr,
      dataAvailabilityStatus: 'available'
    });
    if (finalContractRuntime.rp13Eligible !== true || !finalContractRuntime.canUseContractBuilderRefDate) {
      return failClosed({
        reportTarget: finalContractRuntime.reportTarget || provisionalContractRuntime.reportTarget,
        reportTargetProvenance: provisionalContractRuntime.reportTargetProvenance,
        contractRuntimeEvidence: finalContractRuntime,
        failureReasons: finalContractRuntime.failureReasons.length
          ? finalContractRuntime.failureReasons
          : [finalContractRuntime.reason],
        reason: finalContractRuntime.reason
      });
    }

    const rendered = renderDeterministicResponse(
      finalContractRuntime.reportTarget,
      built.reportObject,
      deps
    );
    if (!rendered.ok) {
      const renderedContractRuntime = deriveRuntimeContractReportEvidence({
        preProjectionSemanticCapabilityRuntime: runtime,
        semanticDecision: resolveSemanticDecisionInput(source),
        currentDateStr: context.dateStr,
        dataAvailabilityStatus: DATA_STATUS_BY_NO_DATA_REASON[
          NO_DATA_REASON_BY_FAILURE[rendered.failureReason]
        ] || 'no_valid_report'
      });
      return failClosed({
        eligible: true,
        reportTarget: renderedContractRuntime.reportTarget || finalContractRuntime.reportTarget,
        reportTargetProvenance: finalContractRuntime.reportTargetProvenance,
        capability: 'report_generation',
        dataPresent: true,
        contractRuntimeEvidence: renderedContractRuntime,
        failureReasons: [rendered.failureReason],
        reason: rendered.failureReason
      });
    }

    const legacyText = typeof legacy.responseText === 'string' ? legacy.responseText : null;
    const userVisibleReplyChanged = legacyText == null || legacyText !== rendered.responseText;
    return buildBaseResult({
      mode: MODE_PROMOTE,
      ok: true,
      evaluated: true,
      eligible: true,
      wouldPromote: true,
      promoteNow: true,
      promotionAuthorized: true,
      behaviorVisible: true,
      userVisibleReplyChanged,
      responseOwnershipChanged: true,
      capability: 'report_generation',
      reportTarget: finalContractRuntime.reportTarget,
      reportTargetProvenance: finalContractRuntime.reportTargetProvenance,
      deterministicBoundary: DETERMINISTIC_BOUNDARY[finalContractRuntime.reportTarget],
      responseText: rendered.responseText,
      dataPresent: true,
      metadataCoherent: true,
      failureReasons: [],
      reason: finalContractRuntime.reportTarget === 'weekly'
        ? 'promote_weekly_with_data'
        : 'promote_daily_with_data',
      contractRuntimeEvidence: finalContractRuntime,
      promotedResult: built.reportObject
    });
  }

  // 4. Safe reportTarget provenance (validated semantic-projection metadata only).
  const target = resolveSafeReportTarget(source);
  if (target.reportTarget !== 'daily' && target.reportTarget !== 'weekly') {
    return failClosed({
      reportTargetProvenance: target.reportTargetProvenance,
      failureReasons: ['missing_or_unsafe_report_target_provenance'],
      reason: 'missing_or_unsafe_report_target_provenance'
    });
  }
  if (target.reportTargetProvenance !== SAFE_REPORT_TARGET_PROVENANCE) {
    return failClosed({
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      failureReasons: ['unsafe_report_target_provenance'],
      reason: 'unsafe_report_target_provenance'
    });
  }

  // 5. Decision owner as wouldPromote ORACLE (forced shadow_decision, never promote authority).
  const oracleInput = buildOracleInput(source, context, target.reportTarget);
  let oracle;
  try {
    oracle = reportPromotionDecisionOwner.evaluateReportPromotionDecision(oracleInput, deps, options);
  } catch (_err) {
    return failClosed({
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      failureReasons: ['oracle_error'],
      reason: 'oracle_error'
    });
  }
  if (!oracle || oracle.eligible !== true) {
    return failClosed({
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      capability: oracle ? oracle.capability : null,
      failureReasons: (oracle && Array.isArray(oracle.failureReasons) && oracle.failureReasons.length)
        ? oracle.failureReasons
        : ['oracle_contract_ineligible'],
      reason: (oracle && oracle.reason) || 'oracle_contract_ineligible'
    });
  }
  if (oracle.wouldPromote !== true) {
    return failClosed({
      eligible: true,
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      capability: oracle.capability,
      failureReasons: (Array.isArray(oracle.failureReasons) && oracle.failureReasons.length)
        ? oracle.failureReasons
        : ['oracle_would_not_promote'],
      reason: oracle.reason || 'oracle_would_not_promote'
    });
  }
  if (oracle.reportTarget !== target.reportTarget) {
    return failClosed({
      eligible: true,
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      failureReasons: ['report_target_mismatch'],
      reason: 'report_target_mismatch'
    });
  }

  // 6. Build the deterministic report object via injected read deps.
  const built = buildDeterministicReport(target.reportTarget, context, deps);
  if (!built.ok) {
    return failClosed({
      eligible: true,
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      capability: oracle.capability,
      failureReasons: [built.failureReason],
      reason: built.failureReason
    });
  }

  // 7. Data-present guard (independent of previewReady; emptyDay / daysWithAnyData).
  const dataGuard = evaluateDataPresentGuard(target.reportTarget, built.reportObject);
  if (!dataGuard.dataPresent) {
    return failClosed({
      eligible: true,
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      capability: oracle.capability,
      dataPresent: false,
      failureReasons: [dataGuard.failureReason],
      reason: dataGuard.failureReason
    });
  }

  // 8. Render the user-facing response via the existing deterministic renderer.
  const rendered = renderDeterministicResponse(target.reportTarget, built.reportObject, deps);
  if (!rendered.ok) {
    return failClosed({
      eligible: true,
      reportTarget: target.reportTarget,
      reportTargetProvenance: target.reportTargetProvenance,
      capability: oracle.capability,
      dataPresent: true,
      failureReasons: [rendered.failureReason],
      reason: rendered.failureReason
    });
  }

  // 9. Authorized promote — promoteNow=true (the only place this is set).
  const legacyText = typeof legacy.responseText === 'string' ? legacy.responseText : null;
  const userVisibleReplyChanged = legacyText == null || legacyText !== rendered.responseText;
  return buildBaseResult({
    mode: MODE_PROMOTE,
    ok: true,
    evaluated: true,
    eligible: true,
    wouldPromote: true,
    promoteNow: true,
    promotionAuthorized: true,
    behaviorVisible: true,
    userVisibleReplyChanged: userVisibleReplyChanged,
    responseOwnershipChanged: true,
    capability: 'report_generation',
    reportTarget: target.reportTarget,
    reportTargetProvenance: target.reportTargetProvenance,
    deterministicBoundary: DETERMINISTIC_BOUNDARY[target.reportTarget],
    responseText: rendered.responseText,
    dataPresent: true,
    metadataCoherent: true,
    failureReasons: [],
    reason: target.reportTarget === 'weekly' ? 'promote_weekly_with_data' : 'promote_daily_with_data',
    promotedResult: built.reportObject
  });
}

function evaluateReportPromotionDelegation(input, deps, options) {
  const source = isPlainObject(input) ? input : {};
  const mode = resolveMode(source);

  if (mode !== MODE_PROMOTE) {
    // off / shadow_decision / unknown-absent: no promotion, no deps calls, legacy untouched.
    return buildBaseResult({
      mode: mode,
      ok: true,
      evaluated: false,
      eligible: false,
      wouldPromote: false,
      reason: mode === MODE_SHADOW_DECISION ? 'shadow_decision_no_promotion' : 'promotion_mode_off'
    });
  }

  try {
    return evaluatePromoteMode(source, deps, options);
  } catch (_err) {
    return failClosed({
      failureReasons: ['delegation_unexpected_error'],
      reason: 'delegation_unexpected_error'
    });
  }
}

// Bounded, privacy-safe evidence projection for trace/diagnostics.
// Excludes responseText and the raw promotedResult object — only sha/counts and flags.
function buildReportPromotionDelegationEvidence(result, options) {
  const r = normalizeReportPromotionDelegationResult(result);
  const opts = isPlainObject(options) ? options : {};
  return {
    schemaVersion: DELEGATION_VERSION,
    createdAtUtc: typeof opts.nowIso === 'string' && opts.nowIso ? opts.nowIso : new Date().toISOString(),
    mode: r.mode,
    ok: r.ok,
    evaluated: r.evaluated,
    eligible: r.eligible,
    wouldPromote: r.wouldPromote,
    promoteNow: r.promoteNow,
    promotionAuthorized: r.promotionAuthorized,
    behaviorVisible: r.behaviorVisible,
    userVisibleReplyChanged: r.userVisibleReplyChanged,
    responseOwnershipChanged: r.responseOwnershipChanged,
    legacyResponseUnchanged: r.legacyResponseUnchanged,
    legacyResponseOwner: r.legacyResponseOwner,
    newResponseOwner: r.newResponseOwner,
    capability: r.capability,
    reportTarget: r.reportTarget,
    reportTargetProvenance: r.reportTargetProvenance,
    deterministicBoundary: r.deterministicBoundary,
    writePolicy: r.writePolicy,
    mutationAllowed: r.mutationAllowed,
    routeOnlyMetadataAllowed: r.routeOnlyMetadataAllowed,
    responseTextSha256: r.responseTextSha256,
    responseTextCharCount: r.responseTextCharCount,
    responseTextLineCount: r.responseTextLineCount,
    dataPresent: r.dataPresent,
    metadataCoherent: r.metadataCoherent,
    contractRuntimeConsumed: !!(r.contractRuntimeEvidence && r.contractRuntimeEvidence.consumed === true),
    contractRuntimeValid: !!(r.contractRuntimeEvidence && r.contractRuntimeEvidence.contractValid === true),
    contractRuntimeReportTarget: normalizeReportTarget(
      r.contractRuntimeEvidence && r.contractRuntimeEvidence.reportTarget
    ),
    contractRuntimeDataAvailabilityStatus: normalizeEvidenceToken(
      r.contractRuntimeEvidence && r.contractRuntimeEvidence.dataAvailabilityStatus
    ) || 'not_applicable',
    failureReasons: r.failureReasons.slice(),
    reason: r.reason
  };
}

// V0.7 RQ-A-02/RQ-A-03: bounded internal evidence for report fail-closed handling.
// This projection classifies already-deterministic RP-13 results. It does not render reports,
// infer targets from raw text, trust route-only target claims, mutate canonical state, or preserve
// raw visible response text.
function buildReportQualityFailClosedEvidence(input, options) {
  const source = isPlainObject(input) ? input : {};
  const opts = isPlainObject(options) ? options : {};
  const result = normalizeReportPromotionDelegationResult(
    isPlainObject(source.reportPromotionResult) ? source.reportPromotionResult : source
  );
  const contractRuntime = isPlainObject(source.contractRuntimeEvidence)
    ? source.contractRuntimeEvidence
    : (isPlainObject(result.contractRuntimeEvidence) ? result.contractRuntimeEvidence : null);
  const reasons = collectReasonTokens(result, source);
  const capability = resolveSemanticCapabilityToken(source, result);
  const reportIntentEvidence = capability === 'report_generation'
    ? 'structured_report_generation'
    : normalizeEvidenceToken(source.reportIntentEvidence) || 'not_supported';
  const targetEvidence = contractRuntime && isPlainObject(contractRuntime.reportContractEvidence)
    ? {
      targetEvidenceStatus: normalizeTargetEvidenceStatus(
        contractRuntime.reportContractEvidence.reportTargetEvidence
          && contractRuntime.reportContractEvidence.reportTargetEvidence.reportTargetValidationStatus
      ) || 'missing',
      targetKind: normalizeReportTarget(contractRuntime.reportTarget),
      targetProvenance: contractRuntime.reportTargetProvenance || 'unknown'
    }
    : resolveTargetEvidence(source, result, reasons);
  const runtimeDataAvailabilityStatus = normalizeEvidenceToken(
    contractRuntime && contractRuntime.dataAvailabilityStatus
  );
  const noDataReason = contractRuntime && contractRuntime.noDataAllowed === true
    ? (runtimeDataAvailabilityStatus || 'not_applicable')
    : resolveNoDataReason(source, reasons);
  const clarificationReason = contractRuntime
    && contractRuntime.clarificationAllowed === true
    && isPlainObject(contractRuntime.reportFinalizationSafety)
      ? normalizeEvidenceToken(contractRuntime.reportFinalizationSafety.reason) || 'not_applicable'
      : resolveClarificationReason(source, reasons);
  const dataAvailabilityStatus = runtimeDataAvailabilityStatus
    || (noDataReason === 'not_applicable'
      ? (result.dataPresent === true ? 'available' : 'not_applicable')
      : DATA_STATUS_BY_NO_DATA_REASON[noDataReason] || 'no_valid_report');
  const rp13Decision = contractRuntime
    ? (result.promoteNow === true
      ? 'promoted'
      : contractRuntime.noDataAllowed === true
        ? 'fail_closed_no_data'
        : contractRuntime.clarificationAllowed === true
          ? 'fail_closed_ambiguous_target'
          : contractRuntime.nonReportSuppressed === true
            ? 'not_applicable'
            : resolveRp13Decision(result, noDataReason, clarificationReason))
    : resolveRp13Decision(result, noDataReason, clarificationReason);
  const finalizationResult = isPlainObject(source.finalizationResult) ? source.finalizationResult : null;
  const deterministicReportRendererStatus = contractRuntime && isPlainObject(contractRuntime.rendererPeriodSource)
    ? (result.promoteNow === true
      ? 'produced_report'
      : contractRuntime.noDataAllowed === true
        ? 'not_called_due_to_no_data'
        : contractRuntime.clarificationAllowed === true || contractRuntime.nonReportSuppressed === true
          ? 'not_called_due_to_target_failure'
          : (contractRuntime.rendererPeriodSource.safetyStatus === 'safe'
            ? 'not_called'
            : 'not_called_due_to_target_failure'))
    : resolveRendererStatus(result, targetEvidence.targetEvidenceStatus, noDataReason);
  const canonicalMutationKind = normalizeMutationKind(source.canonicalMutationKind);
  const pendingMutationKind = normalizeMutationKind(source.pendingMutationKind);
  const pendingState = isPlainObject(source.pendingState) ? source.pendingState : {};
  const pendingPreserved = pendingMutationKind === 'none'
    && (pendingState.active === true || pendingState.hasPending === true || pendingState.activePending)
      ? true
      : pendingMutationKind === 'none';

  return {
    schemaVersion: REPORT_QUALITY_FAIL_CLOSED_EVIDENCE_VERSION,
    caseCorrelation: normalizeEvidenceToken(opts.caseCorrelation || source.caseCorrelation) || 'not_provided',
    responseClass: rp13Decision === 'fail_closed_no_data'
      ? 'RQ-A-02'
      : (rp13Decision === 'fail_closed_ambiguous_target' || rp13Decision === 'fail_closed_unsupported_target')
        ? 'RQ-A-03'
        : 'not_applicable',
    reportIntentEvidence,
    targetEvidenceStatus: targetEvidence.targetEvidenceStatus,
    targetKind: targetEvidence.targetKind,
    targetProvenance: targetEvidence.targetProvenance,
    dataAvailabilityStatus,
    noDataReason,
    clarificationReason,
    rp13Decision,
    deterministicReportRendererStatus,
    finalOwner: resolveFinalOwner(result, rp13Decision, finalizationResult),
    finalRoute: resolveFinalRoute(result, rp13Decision, finalizationResult),
    usfgRole: resolveUsfgRole(finalizationResult),
    canonicalMutationKind,
    pendingMutationKind,
    pendingStatePreserved: pendingPreserved,
    contractPresent: !!(contractRuntime && contractRuntime.contractPresent === true),
    contractValid: !!(contractRuntime && contractRuntime.contractValid === true),
    contractConsumed: !!(contractRuntime && contractRuntime.consumed === true),
    helperChainActivated: !!(contractRuntime && contractRuntime.helperChainActivated === true),
    noDataAllowed: !!(contractRuntime && contractRuntime.noDataAllowed === true),
    clarificationAllowed: !!(contractRuntime && contractRuntime.clarificationAllowed === true),
    nonReportSuppressed: !!(contractRuntime && contractRuntime.nonReportSuppressed === true),
    traceReportContractSummary: contractRuntime && contractRuntime.traceReportContractSummary
      ? cloneJson(contractRuntime.traceReportContractSummary)
      : null,
    privacyStatus: 'sanitized_no_raw_text',
    reportOutputProduced: result.promoteNow === true,
    fabricatedReport: false,
    routeOnlyMetadataAsSemanticTruth: false,
    responseTextIncluded: false,
    rawUserTextIncluded: false,
    providerPayloadIncluded: false,
    failureReasons: reasons
  };
}

module.exports = {
  DELEGATION_VERSION,
  REPORT_QUALITY_FAIL_CLOSED_EVIDENCE_VERSION,
  PROMOTION_GATE_ENV,
  MODE_OFF,
  MODE_SHADOW_DECISION,
  MODE_PROMOTE,
  LEGACY_RESPONSE_OWNER,
  NEW_RESPONSE_OWNER,
  SAFE_REPORT_TARGET_PROVENANCE,
  getReportPromotionDelegationMode,
  resolveSafeReportTarget,
  projectRp13PromotionEligibilityFromContract,
  deriveRuntimeContractReportEvidence,
  evaluateReportPromotionDelegation,
  normalizeReportPromotionDelegationResult,
  buildReportPromotionDelegationEvidence,
  buildReportQualityFailClosedEvidence
};
