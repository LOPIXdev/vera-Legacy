'use strict';

const MODE_ENV = 'VERA_SEMANTIC_FINALIZATION_MODE';
const MODE_OFF = 'off';
const MODE_TRACE_ONLY = 'trace_only';
const MODE_PROTOTYPE_TAKEOVER = 'prototype_takeover';
const RESPONSE_OWNER = 'semantic_finalization_gate';
// V0.7 Level 3a: the new SGF visible-finalization gate uses the same three-token vocabulary
// (off|trace_only|prototype_takeover). USFG never reads this env directly; the normalized value
// rides on the bounded candidate as `candidate.mode`, and the SGF branch enforces the dual gate
// against USFG's own mode (visible takeover requires BOTH gates in prototype_takeover).
const SGF_VISIBLE_FINALIZATION_MODE_ENV = 'VERA_SGF_VISIBLE_FINALIZATION_MODE';
const SGF_VISIBLE_FALLBACK_POLICY = 'sgf_visible_fallback';
const SAFETY_BOUNDARY_VALIDATED_PROVENANCE = 'validated_semantic_capability';

const DAILY_NO_DATA_RESPONSE = 'Bugün için henüz yeterli kayıt bulamadım. Yemek, adım, kilo veya uyku bilgisi girersen kısa günlük özet çıkarabilirim.';
const REPORT_TARGET_CLARIFICATION_RESPONSE = 'Günlük mü haftalık mı rapor istersin?';
const FAIL_CLOSED_CLARIFICATION_RESPONSE = 'Bunu net anlayamadım. İstersen yemek, rapor, kilo ya da destek gibi ne yapmak istediğini kısa bir cümleyle yaz.';

const REPORT_QUALITY_FAIL_CLOSED_EVIDENCE_VERSION = 'vera.report_quality_fail_closed_evidence.v1';

const REPORT_NO_DATA_REASONS = new Set([
  'empty_day',
  'days_with_any_data_zero',
  'daily_data_completeness_missing',
  'weekly_days_with_any_data_missing'
]);

const REPORT_TARGET_UNSAFE_REASONS = new Set([
  'missing_or_unsafe_report_target_provenance',
  'unsafe_report_target_provenance',
  'unknown_report_target'
]);

const REPORT_QUALITY_CLARIFICATION_RP13_DECISIONS = new Set([
  'fail_closed_ambiguous_target',
  'fail_closed_unsupported_target'
]);

const REPORT_QUALITY_TARGET_FAILURE_STATUSES = new Set([
  'missing',
  'ambiguous',
  'unsupported',
  'unsafe',
  'insufficient',
  'route_only'
]);

const FAIL_CLOSED_STATUSES = new Set([
  'fail_closed',
  'low_confidence',
  'low_confidence_fail_closed',
  'unclear_input',
  'unknown_or_insufficient_signal',
  'unknown_or_unclear_safe_fallback',
  'adapter_error',
  'timeout'
]);

const PROTECTED_OWNERS = new Set([
  'access',
  'access_gate',
  'auth',
  'identity',
  'identity_linking',
  'safety',
  'safety_boundary',
  'safety_boundary_owner',
  'meal_lifecycle',
  'meal_clarification',
  'meal_pending_confirmation',
  'profile_semantic',
  'profile_write',
  'media',
  'photo',
  'voice_transcription_retry'
]);

const REPORT_FINALIZATION_DATA_STATUSES = new Set([
  'available',
  'none',
  'insufficient',
  'outside_requested_period',
  'unsupported_target',
  'renderer_unavailable',
  'no_valid_report',
  'not_applicable'
]);

const REPORT_FINALIZATION_NO_DATA_STATUSES = new Set([
  'none',
  'insufficient'
]);

const REPORT_FINALIZATION_NO_DATA_REASONS = new Set([
  'no_data',
  'data_missing'
]);

const REPORT_FINALIZATION_NON_REPORT_REASONS = new Set([
  'explicit_non_report',
  'non_report_suppressed'
]);

const REPORT_FINALIZATION_NON_REPORT_MARKERS = new Set([
  'explicit_non_report',
  'report_declined',
  'general_request_preferred'
]);

const REPORT_FINALIZATION_TARGET_AMBIGUITY_STATUSES = new Set([
  'missing',
  'ambiguous',
  'insufficient'
]);

const REPORT_FINALIZATION_TARGET_UNSAFE_STATUSES = new Set([
  'unsupported',
  'unsafe'
]);

const REPORT_FINALIZATION_BOUND_PERIOD_KINDS = new Set([
  'specific_day',
  'specific_week',
  'date_range'
]);

const REPORT_FINALIZATION_CURRENT_PERIOD_KINDS = new Set([
  'current_day',
  'current_week'
]);

const REPORT_FINALIZATION_REPORT_TARGET_KINDS = new Set([
  'daily',
  'weekly'
]);

const REPORT_FINALIZATION_SAFE_PROVENANCES = new Set([
  'coherent_semantic_request'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeToken(value) {
  const text = normalizeText(value);
  return text ? text.toLowerCase().slice(0, 96) : null;
}

function normalizeMode(value) {
  const token = normalizeToken(value);
  if (token === MODE_TRACE_ONLY) return MODE_TRACE_ONLY;
  if (token === MODE_PROTOTYPE_TAKEOVER) return MODE_PROTOTYPE_TAKEOVER;
  return MODE_OFF;
}

function getUniversalSemanticFinalizationMode(envOrValue) {
  if (isPlainObject(envOrValue)) return normalizeMode(envOrValue[MODE_ENV]);
  return normalizeMode(envOrValue);
}

function resolveMode(input) {
  const source = isPlainObject(input) ? input : {};
  if (source.mode != null) return normalizeMode(source.mode);
  if (isPlainObject(source.env)) return getUniversalSemanticFinalizationMode(source.env);
  return getUniversalSemanticFinalizationMode(process.env);
}

function getResultObject(response) {
  return response && isPlainObject(response.result) ? response.result : {};
}

function getRouteIntent(route) {
  return normalizeToken(route && route.intent);
}

function getCurrentRoute(input) {
  const source = isPlainObject(input) ? input : {};
  return normalizeToken(source.currentRoute)
    || getRouteIntent(source.effectiveRoute)
    || getRouteIntent(source.candidateResponse && source.candidateResponse.route)
    || normalizeToken(source.candidateResponse && source.candidateResponse.intent)
    || null;
}

function getCurrentOwner(input) {
  const source = isPlainObject(input) ? input : {};
  const candidate = isPlainObject(source.candidateResponse) ? source.candidateResponse : {};
  const result = getResultObject(candidate);
  return normalizeToken(source.currentOwner)
    || normalizeToken(source.currentResponseSource)
    || normalizeToken(result.responseSource)
    || normalizeToken(result.handled)
    || normalizeToken(candidate.intent)
    || null;
}

function getCandidateResponseText(input) {
  const source = isPlainObject(input) ? input : {};
  const candidate = isPlainObject(source.candidateResponse) ? source.candidateResponse : {};
  return normalizeText(candidate.responseText);
}

function getSemanticRuntime(input) {
  const source = isPlainObject(input) ? input : {};
  return isPlainObject(source.semanticRuntime) ? source.semanticRuntime : null;
}

function getSemanticCapabilitySummary(input) {
  const source = isPlainObject(input) ? input : {};
  if (isPlainObject(source.semanticCapabilitySummary)) return source.semanticCapabilitySummary;
  const runtime = getSemanticRuntime(source);
  return runtime && isPlainObject(runtime.semanticCapabilitySummary)
    ? runtime.semanticCapabilitySummary
    : null;
}

function getSemanticDecision(input) {
  const runtime = getSemanticRuntime(input);
  const evaluation = runtime && isPlainObject(runtime.evaluation) ? runtime.evaluation : null;
  return evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
}

// UX-A2S: read the validated structured safety-boundary evidence object, either supplied directly or
// carried on the precomputed semantic runtime. USFG never derives safety from raw text or route labels.
function getSafetyBoundarySummary(input) {
  const source = isPlainObject(input) ? input : {};
  if (isPlainObject(source.safetyBoundarySummary)) return source.safetyBoundarySummary;
  const runtime = getSemanticRuntime(source);
  return runtime && isPlainObject(runtime.safetyBoundarySummary) ? runtime.safetyBoundarySummary : null;
}

function hasValidatedSafetyBoundaryEvidence(input) {
  const summary = getSafetyBoundarySummary(input);
  if (!summary) return false;
  return normalizeToken(summary.capabilityToken) === 'safety_boundary'
    && normalizeToken(summary.safetyBoundaryProvenance) === SAFETY_BOUNDARY_VALIDATED_PROVENANCE
    && normalizeToken(summary.writePolicy) === 'no_write';
}

function getReportCandidate(input) {
  const source = isPlainObject(input) ? input : {};
  if (isPlainObject(source.reportCandidate)) return source.reportCandidate;
  const runtime = getSemanticRuntime(source);
  const event = runtime && isPlainObject(runtime.event) ? runtime.event : null;
  const candidates = event && isPlainObject(event.semanticCandidates) ? event.semanticCandidates : null;
  return candidates && isPlainObject(candidates.reportCandidate) ? candidates.reportCandidate : null;
}

function normalizeReportTarget(value) {
  const token = normalizeToken(value);
  if (token === 'daily') return 'daily';
  if (token === 'weekly') return 'weekly';
  if (token === 'unknown') return 'unknown';
  return null;
}

function resolveReportTarget(input) {
  const source = isPlainObject(input) ? input : {};
  const explicitTarget = normalizeReportTarget(source.reportTarget);
  if (explicitTarget) return explicitTarget;
  const rp13Target = normalizeReportTarget(source.reportPromotionResult && source.reportPromotionResult.reportTarget);
  if (rp13Target) return rp13Target;
  const reportCandidate = getReportCandidate(source);
  const summary = normalizeToken(reportCandidate && reportCandidate.summary);
  if (summary === 'report') return 'daily';
  if (summary === 'weekly_report') return 'weekly';
  const decisionTarget = normalizeReportTarget(getSemanticDecision(source) && getSemanticDecision(source).reportTarget);
  if (decisionTarget) return decisionTarget;
  return 'unknown';
}

function getCapabilityToken(input) {
  const summary = getSemanticCapabilitySummary(input);
  return normalizeToken(summary && summary.capabilityToken)
    || normalizeToken(input && input.reportPromotionResult && input.reportPromotionResult.capability)
    || null;
}

function getConfidence(input) {
  const summary = getSemanticCapabilitySummary(input);
  const confidence = normalizeToken(summary && summary.confidenceBand);
  if (confidence === 'high' || confidence === 'medium' || confidence === 'low') return confidence;
  return 'unknown';
}

function getSemanticStatus(input) {
  const runtime = getSemanticRuntime(input);
  const summary = getSemanticCapabilitySummary(input);
  return normalizeToken(runtime && runtime.capabilityShadowStatus)
    || normalizeToken(summary && summary.decisionStatus)
    || null;
}

function getReasonTokens(input) {
  const decision = getSemanticDecision(input);
  const codes = Array.isArray(decision && decision.reasonCodes) ? decision.reasonCodes : [];
  return codes.map(normalizeToken).filter(Boolean).slice(0, 12);
}

function getReportPromotionResult(input) {
  const source = isPlainObject(input) ? input : {};
  return isPlainObject(source.reportPromotionResult) ? source.reportPromotionResult : null;
}

function getReportQualityFailClosedEvidence(input) {
  const source = isPlainObject(input) ? input : {};
  return isPlainObject(source.reportQualityFailClosedEvidence)
    ? source.reportQualityFailClosedEvidence
    : null;
}

function getReportPromotionReason(input) {
  const result = getReportPromotionResult(input);
  return normalizeToken(result && result.reason);
}

function getReportPromotionFailureReasons(input) {
  const result = getReportPromotionResult(input);
  if (!result || !Array.isArray(result.failureReasons)) return [];
  return result.failureReasons.map(normalizeToken).filter(Boolean).slice(0, 12);
}

function hasRp13Reason(input, reasonSet) {
  const reason = getReportPromotionReason(input);
  if (reason && reasonSet.has(reason)) return true;
  return getReportPromotionFailureReasons(input).some(item => reasonSet.has(item));
}

function getReportCandidateProvenance(input) {
  const reportCandidate = getReportCandidate(input);
  return normalizeToken(reportCandidate && reportCandidate.provenance)
    || normalizeToken(input && input.reportPromotionResult && input.reportPromotionResult.reportTargetProvenance)
    || null;
}

function hasValidatedReportCandidate(input) {
  const reportCandidate = getReportCandidate(input);
  return !!(
    reportCandidate
    && getReportCandidateProvenance(input) === 'validated_semantic_projection'
  );
}

function hasActivePending(input) {
  const source = isPlainObject(input) ? input : {};
  const pending = isPlainObject(source.pendingState) ? source.pendingState : {};
  const state = isPlainObject(source.state) ? source.state : {};
  return pending.active === true
    || pending.hasPending === true
    || pending.hasPendingMealConfirmation === true
    || !!pending.activePending
    || state.hasPending === true
    || state.hasPendingMealConfirmation === true
    || !!state.activePending;
}

function hasActiveQuestion(input) {
  const source = isPlainObject(input) ? input : {};
  const activeQuestion = isPlainObject(source.activeQuestionState) ? source.activeQuestionState : {};
  const state = isPlainObject(source.state) ? source.state : {};
  const sessionSummary = isPlainObject(state.sessionStateSummary) ? state.sessionStateSummary : {};
  return activeQuestion.active === true
    || !!activeQuestion.activeQuestion
    || !!sessionSummary.activeQuestion;
}

function isProtectedOwner(input) {
  const owner = getCurrentOwner(input);
  const route = getCurrentRoute(input);
  return (owner && PROTECTED_OWNERS.has(owner)) || (route && PROTECTED_OWNERS.has(route));
}

function isProtectedMutationKind(input) {
  const source = isPlainObject(input) ? input : {};
  const kind = normalizeToken(source.canonicalMutationKind);
  if (!kind || kind === 'none') return false;
  return kind === 'write' || kind === 'delete' || kind === 'pending';
}

function hasWriteBoundary(input) {
  const source = isPlainObject(input) ? input : {};
  const candidate = isPlainObject(source.candidateResponse) ? source.candidateResponse : {};
  const result = getResultObject(candidate);
  const writePolicy = normalizeToken(source.writePolicy)
    || normalizeToken(result.writePolicy)
    || normalizeToken(result.write_policy);
  return source.canonicalMutationKind === 'write'
    || result.canonicalWriteAllowed === true
    || result.canonical_write === true
    || result.pending_mutation === true
    || result.pendingCreated === true
    || result.pendingConfirmed === true
    || result.pendingCancelled === true
    || (writePolicy && writePolicy !== 'no_write');
}

function isProtectedByPrecedence(input) {
  return hasActivePending(input)
    || hasActiveQuestion(input)
    || isProtectedOwner(input)
    || isProtectedMutationKind(input)
    || hasWriteBoundary(input);
}

function isReportGeneration(input) {
  return getCapabilityToken(input) === 'report_generation';
}

function isSafeReportQualityFailClosedEvidence(input) {
  const evidence = getReportQualityFailClosedEvidence(input);
  if (!evidence) return false;
  if (evidence.schemaVersion !== REPORT_QUALITY_FAIL_CLOSED_EVIDENCE_VERSION) return false;
  if (evidence.reportIntentEvidence !== 'structured_report_generation') return false;
  if (evidence.reportOutputProduced !== false) return false;
  if (evidence.fabricatedReport !== false) return false;
  if (evidence.routeOnlyMetadataAsSemanticTruth !== false) return false;
  if (evidence.responseTextIncluded !== false) return false;
  if (evidence.rawUserTextIncluded !== false) return false;
  if (evidence[['provider', 'PayloadIncluded'].join('')] !== false) return false;
  if (evidence.canonicalMutationKind !== 'none') return false;
  if (evidence.pendingMutationKind !== 'none') return false;
  if (evidence.pendingStatePreserved !== true) return false;
  return true;
}

function hasReportQualityNoDataEvidence(input) {
  if (!isReportGeneration(input)) return false;
  if (!isSafeReportQualityFailClosedEvidence(input)) return false;
  const evidence = getReportQualityFailClosedEvidence(input);
  return evidence.responseClass === 'RQ-A-02'
    && evidence.rp13Decision === 'fail_closed_no_data'
    && evidence.noDataReason
    && evidence.noDataReason !== 'not_applicable';
}

function hasReportQualityTargetClarificationEvidence(input) {
  if (!isReportGeneration(input)) return false;
  if (!isSafeReportQualityFailClosedEvidence(input)) return false;
  const evidence = getReportQualityFailClosedEvidence(input);
  return evidence.responseClass === 'RQ-A-03'
    && REPORT_QUALITY_CLARIFICATION_RP13_DECISIONS.has(evidence.rp13Decision)
    && REPORT_QUALITY_TARGET_FAILURE_STATUSES.has(evidence.targetEvidenceStatus)
    && evidence.clarificationReason
    && evidence.clarificationReason !== 'not_applicable';
}

function isFailClosed(input) {
  const capability = getCapabilityToken(input);
  const status = getSemanticStatus(input);
  if (capability === 'unknown_or_insufficient_signal') return true;
  if (status && FAIL_CLOSED_STATUSES.has(status)) return true;
  return getReasonTokens(input).some(reason => FAIL_CLOSED_STATUSES.has(reason));
}

function isSafeNoWriteCandidate(input) {
  const source = isPlainObject(input) ? input : {};
  const candidate = isPlainObject(source.candidateResponse) ? source.candidateResponse : {};
  const result = getResultObject(candidate);
  const text = getCandidateResponseText(source);
  if (!text || text.length > 1200) return false;
  if (result.canonicalWriteAllowed === true) return false;
  if (result.canonical_write === true) return false;
  if (result.pending_mutation === true) return false;
  if (result.pendingCreated === true || result.pendingConfirmed === true || result.pendingCancelled === true) return false;
  const writePolicy = normalizeToken(source.writePolicy)
    || normalizeToken(result.writePolicy)
    || normalizeToken(result.write_policy);
  if (writePolicy && writePolicy !== 'no_write') return false;
  return true;
}

function isSupportCandidate(input) {
  const capability = getCapabilityToken(input);
  const owner = getCurrentOwner(input);
  const route = getCurrentRoute(input);
  if (capability) return capability === 'no_write_conversation_support';
  return owner === 'cortex_top_level_no_write'
    || owner === 'conversational_no_write'
    || owner === 's6_adaptive_conversation'
    || route === 'cortex_top_level_no_write'
    || route === 'conversational_no_write';
}

function isRecommendationCandidate(input) {
  const route = getCurrentRoute(input);
  const owner = getCurrentOwner(input);
  return route === 'recommendation' || owner === 'recommendation';
}

function buildProvenance(input) {
  const safetySummary = getSafetyBoundarySummary(input);
  return {
    semanticCapability: getCapabilityToken(input),
    reportTarget: resolveReportTarget(input),
    reportCandidateProvenance: getReportCandidateProvenance(input),
    rp13Reason: getReportPromotionReason(input),
    safetyBoundary: safetySummary ? normalizeToken(safetySummary.safetyBoundary) : null
  };
}

function buildNoApply(reason, input, extra) {
  const src = isPlainObject(extra) ? extra : {};
  return Object.assign({
    applied: false,
    responseOwner: null,
    finalRoute: null,
    responseSource: null,
    responseText: null,
    writePolicy: null,
    deterministicBoundary: 'none',
    reason,
    provenance: buildProvenance(input),
    confidence: getConfidence(input),
    noApplyReason: reason,
    result: null
  }, src);
}

function buildPolicy(policy, responseText, reason, input, extra) {
  const src = isPlainObject(extra) ? extra : {};
  return {
    policy,
    responseText,
    reason,
    finalRoute: src.finalRoute || policy,
    confidence: src.confidence || getConfidence(input),
    provenance: buildProvenance(input),
    reportQualityFailClosedEvidence: isPlainObject(src.reportQualityFailClosedEvidence)
      ? src.reportQualityFailClosedEvidence
      : null,
    reportQualityFinalization: isPlainObject(src.reportQualityFinalization)
      ? src.reportQualityFinalization
      : null
  };
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeIsoDate(value) {
  const text = normalizeText(value);
  if (!text || text.length !== 10) return null;
  if (text.charAt(4) !== '-' || text.charAt(7) !== '-') return null;
  for (let index = 0; index < text.length; index += 1) {
    if (index === 4 || index === 7) continue;
    const code = text.charCodeAt(index);
    if (code < 48 || code > 57) return null;
  }
  return text;
}

function getReportContractEvidenceFromSemanticRuntime(input) {
  const decision = getSemanticDecision(input);
  return isPlainObject(decision && decision.reportContractEvidence)
    ? decision.reportContractEvidence
    : null;
}

function getReportTargetFromContract(contract) {
  const target = isPlainObject(contract && contract.reportTargetEvidence)
    ? normalizeReportTarget(contract.reportTargetEvidence.targetKind)
    : null;
  if (target) return target;
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence)
    ? normalizeReportTarget(contract.reportCandidateEvidence.targetKind)
    : null;
  if (candidate) return candidate;
  return null;
}

function baseNoDataPeriodFinalization(source) {
  const src = isPlainObject(source) ? source : {};
  return {
    periodEvidenceVersion: 'vera.report_quality_no_data_period.v1',
    noDataPeriodKind: 'unsupported',
    noDataTarget: normalizeReportTarget(src.target) || 'unknown',
    noDataPeriodStart: normalizeIsoDate(src.startDate),
    noDataPeriodEnd: normalizeIsoDate(src.endDate),
    noDataSource: normalizeToken(src.source) || 'unknown',
    noDataReason: normalizeToken(src.noDataReason) || 'unknown',
    rp13Decision: normalizeToken(src.rp13Decision) || 'unknown',
    currentDayFramingAllowed: false,
    requestedPeriodKind: normalizeToken(src.requestedPeriodKind) || 'unknown',
    periodBindingStatus: normalizeToken(src.periodBindingStatus) || 'unknown',
    isCurrentPeriodExplicit: src.isCurrentPeriodExplicit === true,
    noDataPeriodSupported: false,
    noDataSafetyReason: normalizeToken(src.noDataSafetyReason) || 'unsupported_period'
  };
}

function buildSupportedNoDataPeriodFinalization(source, noDataPeriodKind, currentDayFramingAllowed) {
  return Object.assign(baseNoDataPeriodFinalization(source), {
    noDataPeriodKind,
    currentDayFramingAllowed: currentDayFramingAllowed === true,
    noDataPeriodSupported: true,
    noDataSafetyReason: 'none'
  });
}

function normalizeNoDataPeriodFinalization(source) {
  const src = isPlainObject(source) ? source : {};
  const target = normalizeReportTarget(src.target);
  const requestedPeriodKind = normalizeToken(src.requestedPeriodKind);
  const periodBindingStatus = normalizeToken(src.periodBindingStatus);
  const startDate = normalizeIsoDate(src.startDate);
  const endDate = normalizeIsoDate(src.endDate);
  const currentExplicit = src.isCurrentPeriodExplicit === true;
  const baseSource = Object.assign({}, src, {
    target,
    requestedPeriodKind,
    periodBindingStatus,
    startDate,
    endDate
  });

  if (target !== 'daily' && target !== 'weekly') {
    return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
      noDataSafetyReason: 'unsupported_target'
    }));
  }

  if (REPORT_FINALIZATION_BOUND_PERIOD_KINDS.has(requestedPeriodKind)) {
    if (periodBindingStatus !== 'bound' || currentExplicit === true) {
      return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
        noDataSafetyReason: 'unsafe_bounded_period_status'
      }));
    }
    if (!startDate || !endDate) {
      return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
        noDataSafetyReason: 'missing_bounded_period_dates'
      }));
    }
    if (requestedPeriodKind === 'specific_day' && target !== 'daily') {
      return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
        noDataSafetyReason: 'target_period_mismatch'
      }));
    }
    if (requestedPeriodKind === 'specific_week' && target !== 'weekly') {
      return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
        noDataSafetyReason: 'target_period_mismatch'
      }));
    }
    return buildSupportedNoDataPeriodFinalization(
      baseSource,
      'historical_bounded',
      false
    );
  }

  if (requestedPeriodKind === 'current_day') {
    if (target === 'daily'
        && periodBindingStatus === 'current_explicit'
        && currentExplicit === true) {
      return buildSupportedNoDataPeriodFinalization(
        baseSource,
        'current_explicit',
        true
      );
    }
    return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
      noDataSafetyReason: 'current_day_not_explicit'
    }));
  }

  return baseNoDataPeriodFinalization(Object.assign({}, baseSource, {
    noDataSafetyReason: 'unsupported_period_kind'
  }));
}

function resolveNoDataPeriodFromTraceSummary(reportQualityEvidence) {
  const summary = isPlainObject(reportQualityEvidence && reportQualityEvidence.traceReportContractSummary)
    ? reportQualityEvidence.traceReportContractSummary
    : null;
  if (!summary) return null;
  return normalizeNoDataPeriodFinalization({
    source: 'report_quality_contract_summary',
    target: reportQualityEvidence.targetKind,
    requestedPeriodKind: summary.requestedPeriodKind,
    periodBindingStatus: summary.periodBindingStatus,
    isCurrentPeriodExplicit: summary.isCurrentPeriodExplicit === true,
    startDate: summary.requestedPeriodStart,
    endDate: summary.requestedPeriodEnd,
    noDataReason: reportQualityEvidence.noDataReason,
    rp13Decision: reportQualityEvidence.rp13Decision
  });
}

function resolveNoDataPeriodFromContract(contract, reportQualityEvidence) {
  if (!isPlainObject(contract)) return null;
  const period = isPlainObject(contract.requestedPeriod) ? contract.requestedPeriod : {};
  return normalizeNoDataPeriodFinalization({
    source: 'semantic_runtime_contract',
    target: getReportTargetFromContract(contract) || (reportQualityEvidence && reportQualityEvidence.targetKind),
    requestedPeriodKind: period.kind,
    periodBindingStatus: period.periodBindingStatus,
    isCurrentPeriodExplicit: period.isCurrentPeriodExplicit === true,
    startDate: period.startDate,
    endDate: period.endDate,
    noDataReason: reportQualityEvidence && reportQualityEvidence.noDataReason,
    rp13Decision: reportQualityEvidence && reportQualityEvidence.rp13Decision
  });
}

function resolveLegacyDailyNoDataFinalization(reportQualityEvidence) {
  if (!isPlainObject(reportQualityEvidence)) return null;
  if (normalizeReportTarget(reportQualityEvidence.targetKind) !== 'daily') return null;
  if (reportQualityEvidence.contractPresent === true) return null;
  if (reportQualityEvidence.helperChainActivated === true) return null;
  const noDataReason = normalizeToken(reportQualityEvidence.noDataReason);
  const dataAvailabilityStatus = normalizeToken(reportQualityEvidence.dataAvailabilityStatus);
  const legacyDailyDataStatus = REPORT_FINALIZATION_DATA_STATUSES.has(dataAvailabilityStatus)
    && dataAvailabilityStatus !== 'available'
    && dataAvailabilityStatus !== 'not_applicable';
  if (!REPORT_NO_DATA_REASONS.has(noDataReason)
      && noDataReason !== 'none'
      && !REPORT_FINALIZATION_NO_DATA_STATUSES.has(dataAvailabilityStatus)
      && legacyDailyDataStatus !== true) {
    return null;
  }
  return buildSupportedNoDataPeriodFinalization({
    source: 'finalization_safety',
    target: 'daily',
    requestedPeriodKind: 'current_day',
    periodBindingStatus: 'current_explicit',
    isCurrentPeriodExplicit: true,
    startDate: null,
    endDate: null,
    noDataReason,
    rp13Decision: reportQualityEvidence.rp13Decision
  }, 'current_explicit', true);
}

function resolveLegacyOutsidePeriodFinalization(reportQualityEvidence) {
  if (!isPlainObject(reportQualityEvidence)) return null;
  if (reportQualityEvidence.contractPresent === true) return null;
  if (reportQualityEvidence.helperChainActivated === true) return null;
  const target = normalizeReportTarget(reportQualityEvidence.targetKind);
  if (target !== 'daily' && target !== 'weekly') return null;
  const noDataReason = normalizeToken(reportQualityEvidence.noDataReason);
  const dataAvailabilityStatus = normalizeToken(reportQualityEvidence.dataAvailabilityStatus);
  if (noDataReason !== 'outside_requested_period'
      && dataAvailabilityStatus !== 'outside_requested_period') {
    return null;
  }
  return Object.assign(baseNoDataPeriodFinalization({
    source: 'finalization_safety',
    target,
    requestedPeriodKind: 'period_unavailable',
    periodBindingStatus: 'unavailable',
    isCurrentPeriodExplicit: false,
    startDate: null,
    endDate: null,
    noDataReason,
    rp13Decision: reportQualityEvidence.rp13Decision
  }), {
    noDataPeriodKind: 'period_unavailable',
    noDataPeriodSupported: true,
    noDataSafetyReason: 'none'
  });
}

function resolveLegacyWeeklyNoDataFinalization(reportQualityEvidence) {
  if (!isPlainObject(reportQualityEvidence)) return null;
  if (reportQualityEvidence.contractPresent === true) return null;
  if (reportQualityEvidence.helperChainActivated === true) return null;
  if (normalizeReportTarget(reportQualityEvidence.targetKind) !== 'weekly') return null;
  const noDataReason = normalizeToken(reportQualityEvidence.noDataReason);
  const dataAvailabilityStatus = normalizeToken(reportQualityEvidence.dataAvailabilityStatus);
  const legacyWeeklyDataStatus = REPORT_FINALIZATION_NO_DATA_STATUSES.has(dataAvailabilityStatus)
    || dataAvailabilityStatus === 'outside_requested_period';
  if (!REPORT_NO_DATA_REASONS.has(noDataReason)
      && noDataReason !== 'none'
      && legacyWeeklyDataStatus !== true) {
    return null;
  }
  return Object.assign(baseNoDataPeriodFinalization({
    source: 'finalization_safety',
    target: 'weekly',
    requestedPeriodKind: 'period_unavailable',
    periodBindingStatus: 'unavailable',
    isCurrentPeriodExplicit: false,
    startDate: null,
    endDate: null,
    noDataReason,
    rp13Decision: reportQualityEvidence.rp13Decision
  }), {
    noDataPeriodKind: 'period_unavailable',
    noDataPeriodSupported: true,
    noDataSafetyReason: 'none'
  });
}

function resolveLegacyUnsupportedTargetFinalization(reportQualityEvidence) {
  if (!isPlainObject(reportQualityEvidence)) return null;
  if (reportQualityEvidence.contractPresent === true) return null;
  if (reportQualityEvidence.helperChainActivated === true) return null;
  const targetKind = normalizeToken(reportQualityEvidence.targetKind);
  if (targetKind && targetKind !== 'unknown') return null;
  if (normalizeToken(reportQualityEvidence.targetEvidenceStatus) !== 'unsupported') return null;
  const noDataReason = normalizeToken(reportQualityEvidence.noDataReason);
  const dataAvailabilityStatus = normalizeToken(reportQualityEvidence.dataAvailabilityStatus);
  if (noDataReason !== 'unsupported_target'
      && dataAvailabilityStatus !== 'unsupported_target') {
    return null;
  }
  return Object.assign(baseNoDataPeriodFinalization({
    source: 'finalization_safety',
    target: 'unknown',
    requestedPeriodKind: 'target_unavailable',
    periodBindingStatus: 'unavailable',
    isCurrentPeriodExplicit: false,
    startDate: null,
    endDate: null,
    noDataReason,
    rp13Decision: reportQualityEvidence.rp13Decision
  }), {
    noDataPeriodKind: 'target_unavailable',
    noDataPeriodSupported: true,
    noDataSafetyReason: 'none'
  });
}

function resolveReportNoDataPeriodFinalization(input, reportQualityEvidence) {
  const fromSummary = resolveNoDataPeriodFromTraceSummary(reportQualityEvidence);
  if (fromSummary && fromSummary.noDataPeriodSupported === true) return fromSummary;

  const fromSemanticContract = resolveNoDataPeriodFromContract(
    getReportContractEvidenceFromSemanticRuntime(input),
    reportQualityEvidence
  );
  if (fromSemanticContract) return fromSemanticContract;
  if (fromSummary) return fromSummary;

  const legacyDaily = resolveLegacyDailyNoDataFinalization(reportQualityEvidence);
  if (legacyDaily) return legacyDaily;

  const legacyWeeklyNoData = resolveLegacyWeeklyNoDataFinalization(reportQualityEvidence);
  if (legacyWeeklyNoData) return legacyWeeklyNoData;

  const legacyOutsidePeriod = resolveLegacyOutsidePeriodFinalization(reportQualityEvidence);
  if (legacyOutsidePeriod) return legacyOutsidePeriod;

  const legacyUnsupportedTarget = resolveLegacyUnsupportedTargetFinalization(reportQualityEvidence);
  if (legacyUnsupportedTarget) return legacyUnsupportedTarget;

  return baseNoDataPeriodFinalization({
    source: 'finalization_safety',
    target: reportQualityEvidence && reportQualityEvidence.targetKind,
    noDataReason: reportQualityEvidence && reportQualityEvidence.noDataReason,
    rp13Decision: reportQualityEvidence && reportQualityEvidence.rp13Decision,
    noDataSafetyReason: 'missing_structured_period'
  });
}

function buildHistoricalNoDataResponse(reportQualityFinalization) {
  const finalization = isPlainObject(reportQualityFinalization) ? reportQualityFinalization : {};
  const startDate = finalization.noDataPeriodStart;
  const endDate = finalization.noDataPeriodEnd;
  const periodLabel = startDate && endDate && startDate === endDate
    ? startDate
    : `${startDate} - ${endDate}`;
  const targetLabel = finalization.noDataTarget === 'weekly' ? 'haftalık' : 'günlük';
  return `${periodLabel} dönemi için yeterli ${targetLabel} kayıt bulamadım. Bu dönemle ilgili yemek, adım, kilo veya uyku bilgisi girersen raporu netleştirebilirim.`;
}

function buildGenericReportNoDataResponse(reportQualityFinalization) {
  const finalization = isPlainObject(reportQualityFinalization) ? reportQualityFinalization : {};
  if (finalization.noDataTarget !== 'daily' && finalization.noDataTarget !== 'weekly') {
    return 'Bu rapor için yeterli kayıt bulamadım. Yemek, adım, kilo veya uyku bilgisi girersen raporu netleştirebilirim.';
  }
  const targetLabel = finalization.noDataTarget === 'weekly' ? 'haftalık' : 'günlük';
  return `Bu rapor dönemi için yeterli ${targetLabel} kayıt bulamadım. Yemek, adım, kilo veya uyku bilgisi girersen raporu netleştirebilirim.`;
}

function buildReportQualityNoDataPolicy(input, reportQualityEvidence) {
  const reportQualityFinalization = resolveReportNoDataPeriodFinalization(input, reportQualityEvidence);
  if (reportQualityFinalization.noDataPeriodSupported === true
      && reportQualityFinalization.currentDayFramingAllowed === true) {
    return buildPolicy(
      'report_no_data',
      DAILY_NO_DATA_RESPONSE,
      reportQualityEvidence.noDataReason,
      input,
      {
        finalRoute: 'report_no_data',
        confidence: 'high',
        reportQualityFailClosedEvidence: reportQualityEvidence,
        reportQualityFinalization
      }
    );
  }
  if (reportQualityFinalization.noDataPeriodSupported === true
      && reportQualityFinalization.noDataPeriodKind === 'historical_bounded') {
    return buildPolicy(
      'report_no_data',
      buildHistoricalNoDataResponse(reportQualityFinalization),
      reportQualityEvidence.noDataReason,
      input,
      {
        finalRoute: 'report_no_data',
        confidence: 'high',
        reportQualityFailClosedEvidence: reportQualityEvidence,
        reportQualityFinalization
      }
    );
  }
  if (reportQualityFinalization.noDataPeriodSupported === true
      && reportQualityFinalization.noDataPeriodKind === 'period_unavailable') {
    return buildPolicy(
      'report_no_data',
      buildGenericReportNoDataResponse(reportQualityFinalization),
      reportQualityEvidence.noDataReason,
      input,
      {
        finalRoute: 'report_no_data',
        confidence: 'high',
        reportQualityFailClosedEvidence: reportQualityEvidence,
        reportQualityFinalization
      }
    );
  }
  if (reportQualityFinalization.noDataPeriodSupported === true
      && reportQualityFinalization.noDataPeriodKind === 'target_unavailable') {
    return buildPolicy(
      'report_no_data',
      buildGenericReportNoDataResponse(reportQualityFinalization),
      reportQualityEvidence.noDataReason,
      input,
      {
        finalRoute: 'report_no_data',
        confidence: 'high',
        reportQualityFailClosedEvidence: reportQualityEvidence,
        reportQualityFinalization
      }
    );
  }
  return buildPolicy(
    'report_no_data_period_clarification',
    FAIL_CLOSED_CLARIFICATION_RESPONSE,
    reportQualityFinalization.noDataSafetyReason || 'unsupported_period',
    input,
    {
      finalRoute: 'semantic_clarification',
      confidence: 'high',
      reportQualityFailClosedEvidence: reportQualityEvidence,
      reportQualityFinalization
    }
  );
}

function resolveReportFinalizationContractInput(input) {
  const source = isPlainObject(input) ? input : {};
  const decision = isPlainObject(source.decision) ? source.decision : null;
  if (isPlainObject(source.reportContractEvidence)) return source.reportContractEvidence;
  if (decision && isPlainObject(decision.reportContractEvidence)) return decision.reportContractEvidence;
  if (isPlainObject(source.reportTargetEvidence)
      || isPlainObject(source.requestedPeriod)
      || isPlainObject(source.reportIntentEvidence)
      || isPlainObject(source.reportCandidateEvidence)
      || isPlainObject(source.rp13PromotionEligibility)
      || isPlainObject(source.rendererPeriodSource)) {
    return source;
  }
  return null;
}

function boundedDataAvailabilityStatus(input, rp13) {
  const source = isPlainObject(input) ? input : {};
  const direct = normalizeToken(source.dataAvailabilityStatus);
  if (direct && REPORT_FINALIZATION_DATA_STATUSES.has(direct)) return direct;
  const fromRp13 = normalizeToken(rp13 && rp13.dataAvailabilityStatus);
  if (fromRp13 && REPORT_FINALIZATION_DATA_STATUSES.has(fromRp13)) return fromRp13;
  return 'not_applicable';
}

function finalizationSafety(overrides) {
  return Object.assign({
    status: 'unsafe',
    allowedFinalizationClass: 'none',
    reason: 'invalid',
    noDataAllowed: false,
    clarificationAllowed: false,
    nonReportSuppressed: false,
    usfgMayApply: false,
    usfgMustNotApplyReason: 'invalid'
  }, overrides || {});
}

function reportFinalizationResult(contract, reportFinalizationSafety) {
  const reportContractEvidence = isPlainObject(contract) ? cloneJson(contract) : {};
  reportContractEvidence.reportFinalizationSafety = Object.assign({}, reportFinalizationSafety);
  return {
    ok: true,
    status: reportFinalizationSafety.status,
    allowedFinalizationClass: reportFinalizationSafety.allowedFinalizationClass,
    reason: reportFinalizationSafety.reason,
    noDataAllowed: reportFinalizationSafety.noDataAllowed,
    clarificationAllowed: reportFinalizationSafety.clarificationAllowed,
    nonReportSuppressed: reportFinalizationSafety.nonReportSuppressed,
    usfgMayApply: reportFinalizationSafety.usfgMayApply,
    usfgMustNotApplyReason: reportFinalizationSafety.usfgMustNotApplyReason,
    reportFinalizationSafety,
    reportContractEvidence
  };
}

function collectFinalizationBlockers(rp13) {
  if (!isPlainObject(rp13) || !Array.isArray(rp13.promotionBlockers)) return [];
  return rp13.promotionBlockers.map(normalizeToken).filter(Boolean).slice(0, 8);
}

function hasFinalizationBlocker(rp13, values) {
  const blockers = collectFinalizationBlockers(rp13);
  return blockers.some(blocker => values.has(blocker));
}

function hasFinalizationNonReportEvidence(contract) {
  const target = isPlainObject(contract && contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence) ? contract.reportCandidateEvidence : {};
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility) ? contract.rp13PromotionEligibility : {};
  const marker = normalizeToken(intent.negativeIntentMarker);
  const intentStrength = normalizeToken(intent.targetIntentStrength);
  const targetStatus = normalizeToken(target.reportTargetValidationStatus);
  const candidateStatus = normalizeToken(candidate.candidateValidationStatus);
  const candidateReason = normalizeToken(candidate.suppressionReason);
  const rp13Reason = normalizeToken(rp13.reason);

  return intent.explicitNonReport === true
    || rp13.explicitNonReport === true
    || intentStrength === 'negated_non_report'
    || intentStrength === 'support_or_recommendation'
    || targetStatus === 'negated'
    || candidateStatus === 'negated'
    || REPORT_FINALIZATION_NON_REPORT_MARKERS.has(marker)
    || REPORT_FINALIZATION_NON_REPORT_REASONS.has(candidateReason)
    || REPORT_FINALIZATION_NON_REPORT_REASONS.has(rp13Reason)
    || hasFinalizationBlocker(rp13, REPORT_FINALIZATION_NON_REPORT_REASONS);
}

function finalizationNonReportReason(contract) {
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility) ? contract.rp13PromotionEligibility : {};
  const marker = normalizeToken(intent.negativeIntentMarker);
  const reason = normalizeToken(rp13.reason);
  if (marker === 'explicit_non_report' || marker === 'report_declined') return 'explicit_non_report';
  if (reason === 'explicit_non_report') return 'explicit_non_report';
  return 'non_report_suppressed';
}

function hasFinalizationRawSignalEvidence(contract) {
  const target = isPlainObject(contract && contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence) ? contract.reportCandidateEvidence : {};
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility) ? contract.rp13PromotionEligibility : {};
  return intent.rawSignalOnly === true
    || rp13.rawSignalOnly === true
    || normalizeToken(intent.targetIntentStrength) === 'weak_raw_signal'
    || normalizeToken(target.reportTargetValidationStatus) === 'raw_signal_only'
    || normalizeToken(target.reportCandidateProvenanceTier) === 'raw_signal'
    || normalizeToken(candidate.candidateValidationStatus) === 'raw_signal_only'
    || normalizeToken(candidate.provenanceTier) === 'raw_signal'
    || normalizeToken(rp13.reason) === 'raw_signal_only'
    || hasFinalizationBlocker(rp13, new Set(['raw_signal_only']));
}

function targetClarificationReason(target) {
  const status = normalizeToken(target && target.reportTargetValidationStatus);
  const targetKind = normalizeToken(target && target.targetKind);
  if (status === 'ambiguous') return 'ambiguous_target';
  if (status === 'unsupported') return 'unsupported_target';
  if (status === 'unsafe') return 'unsafe_target';
  if (targetKind !== 'daily' && targetKind !== 'weekly') return 'missing_target';
  return 'missing_target';
}

function periodClarificationReason(period) {
  if (!isPlainObject(period)) return 'missing_period';
  const status = normalizeToken(period.periodBindingStatus);
  if (status === 'ambiguous') return 'period_ambiguous';
  if (status === 'invalid' || status === 'unsafe') return 'period_invalid';
  if (period.periodAnchorAbsent === true) return 'missing_period';
  if (status === 'absent') return 'missing_period';
  if ((period.kind === 'current_day' || period.kind === 'current_week')
      && period.isCurrentPeriodExplicit !== true) {
    return 'current_period_not_explicit';
  }
  return 'missing_period';
}

function reportIntentExists(intent) {
  if (!isPlainObject(intent)) return false;
  const strength = normalizeToken(intent.targetIntentStrength);
  return strength === 'strong_coherent_report_intent'
    || strength === 'ambiguous_mixed_signal'
    || intent.reportLikeTokenSignalPresent === true;
}

function isTargetValidated(target) {
  return isPlainObject(target)
    && REPORT_FINALIZATION_REPORT_TARGET_KINDS.has(normalizeToken(target.targetKind))
    && normalizeToken(target.reportTargetValidationStatus) === 'validated'
    && REPORT_FINALIZATION_SAFE_PROVENANCES.has(normalizeToken(target.reportCandidateProvenanceTier));
}

function isIntentStrong(intent) {
  return isPlainObject(intent)
    && normalizeToken(intent.targetIntentStrength) === 'strong_coherent_report_intent'
    && intent.rawSignalOnly !== true
    && intent.explicitNonReport !== true
    && normalizeToken(intent.negativeIntentMarker) === 'none'
    && normalizeToken(intent.coherenceStatus) === 'coherent';
}

function isCandidateValid(candidate, target, period) {
  if (!isPlainObject(candidate)) return false;
  return candidate.candidateKind === 'validated'
    && candidate.candidateSuppressed !== true
    && candidate.candidateValidationStatus === 'valid'
    && candidate.targetValidationStatus === 'validated'
    && REPORT_FINALIZATION_REPORT_TARGET_KINDS.has(normalizeToken(candidate.targetKind))
    && normalizeToken(candidate.targetKind) === normalizeToken(target && target.targetKind)
    && normalizeToken(candidate.intentStrength) === 'strong_coherent_report_intent'
    && normalizeToken(candidate.requestedPeriodStatus) === normalizeToken(period && period.periodBindingStatus);
}

function isRequestedPeriodSafe(period) {
  if (!isPlainObject(period)) return false;
  const kind = normalizeToken(period.kind);
  const status = normalizeToken(period.periodBindingStatus);
  if (period.periodAnchorAbsent === true) return false;
  if (REPORT_FINALIZATION_BOUND_PERIOD_KINDS.has(kind)) {
    return status === 'bound'
      && period.isCurrentPeriodExplicit !== true
      && typeof period.startDate === 'string'
      && typeof period.endDate === 'string';
  }
  if (REPORT_FINALIZATION_CURRENT_PERIOD_KINDS.has(kind)) {
    return status === 'current_explicit'
      && period.isCurrentPeriodExplicit === true;
  }
  return false;
}

function isRendererPeriodSourceSafe(renderer, period) {
  if (!isPlainObject(renderer) || !isPlainObject(period)) return false;
  if (renderer.safetyStatus !== 'safe') return false;
  if (REPORT_FINALIZATION_BOUND_PERIOD_KINDS.has(period.kind)) {
    return renderer.provenance === 'derived_from_requested_period'
      && renderer.derivedFromRequestedPeriod === true
      && renderer.currentPeriodExplicit === false
      && renderer.kind === period.kind
      && renderer.startDate === period.startDate
      && renderer.endDate === period.endDate;
  }
  if (REPORT_FINALIZATION_CURRENT_PERIOD_KINDS.has(period.kind)) {
    return renderer.provenance === 'explicit_current'
      && renderer.currentPeriodExplicit === true
      && renderer.derivedFromRequestedPeriod === false
      && renderer.kind === period.kind;
  }
  return false;
}

function rendererBlockReason(renderer) {
  if (!isPlainObject(renderer) || renderer.safetyStatus === 'missing') return 'renderer_period_missing';
  return 'renderer_period_unsafe';
}

function rp13BlockedOnlyByNoData(rp13) {
  if (!isPlainObject(rp13)) return false;
  if (rp13.eligible === true) return false;
  const reason = normalizeToken(rp13.reason);
  const blockers = collectFinalizationBlockers(rp13);
  if (reason && reason !== 'none' && !REPORT_FINALIZATION_NO_DATA_REASONS.has(reason)) return false;
  if (!blockers.length) return REPORT_FINALIZATION_NO_DATA_REASONS.has(reason);
  return blockers.every(blocker => REPORT_FINALIZATION_NO_DATA_REASONS.has(blocker));
}

function deriveReportFinalizationSafetyFromContract(input) {
  const contract = resolveReportFinalizationContractInput(input);
  if (!isPlainObject(contract)) {
    return reportFinalizationResult(null, finalizationSafety({
      status: 'unsafe',
      allowedFinalizationClass: 'none',
      reason: 'invalid',
      usfgMayApply: false,
      usfgMustNotApplyReason: 'invalid'
    }));
  }

  const target = isPlainObject(contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const period = isPlainObject(contract.requestedPeriod) ? contract.requestedPeriod : null;
  const intent = isPlainObject(contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  const candidate = isPlainObject(contract.reportCandidateEvidence) ? contract.reportCandidateEvidence : {};
  const rp13 = isPlainObject(contract.rp13PromotionEligibility) ? contract.rp13PromotionEligibility : {};
  const renderer = isPlainObject(contract.rendererPeriodSource) ? contract.rendererPeriodSource : {};
  const dataAvailabilityStatus = boundedDataAvailabilityStatus(input, rp13);

  if (hasFinalizationNonReportEvidence(contract)) {
    const reason = finalizationNonReportReason(contract);
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'non_report_suppressed',
      allowedFinalizationClass: 'none',
      reason,
      noDataAllowed: false,
      clarificationAllowed: false,
      nonReportSuppressed: true,
      usfgMayApply: false,
      usfgMustNotApplyReason: reason
    }));
  }

  if (hasFinalizationRawSignalEvidence(contract)) {
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'unsafe',
      allowedFinalizationClass: 'none',
      reason: 'raw_signal_only',
      noDataAllowed: false,
      clarificationAllowed: false,
      nonReportSuppressed: false,
      usfgMayApply: false,
      usfgMustNotApplyReason: 'raw_signal_only'
    }));
  }

  const targetStatus = normalizeToken(target.reportTargetValidationStatus);
  const periodStatus = normalizeToken(period && period.periodBindingStatus);
  if (reportIntentExists(intent)
      && (REPORT_FINALIZATION_TARGET_AMBIGUITY_STATUSES.has(targetStatus)
        || REPORT_FINALIZATION_TARGET_UNSAFE_STATUSES.has(targetStatus)
        || !REPORT_FINALIZATION_REPORT_TARGET_KINDS.has(normalizeToken(target.targetKind)))) {
    const reason = targetClarificationReason(target);
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'may_finalize',
      allowedFinalizationClass: 'report_target_clarification',
      reason,
      noDataAllowed: false,
      clarificationAllowed: true,
      nonReportSuppressed: false,
      usfgMayApply: true,
      usfgMustNotApplyReason: 'none'
    }));
  }

  if (reportIntentExists(intent)
      && (!period || period.periodAnchorAbsent === true
        || periodStatus === 'absent'
        || periodStatus === 'ambiguous'
        || periodStatus === 'invalid'
        || periodStatus === 'unsafe'
        || ((period.kind === 'current_day' || period.kind === 'current_week')
          && period.isCurrentPeriodExplicit !== true))) {
    const reason = periodClarificationReason(period);
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'may_finalize',
      allowedFinalizationClass: 'report_target_clarification',
      reason,
      noDataAllowed: false,
      clarificationAllowed: true,
      nonReportSuppressed: false,
      usfgMayApply: true,
      usfgMustNotApplyReason: 'none'
    }));
  }

  if (!isTargetValidated(target)
      || !isIntentStrong(intent)
      || !isRequestedPeriodSafe(period)
      || !isCandidateValid(candidate, target, period)) {
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'unsafe',
      allowedFinalizationClass: 'none',
      reason: 'invalid',
      noDataAllowed: false,
      clarificationAllowed: false,
      nonReportSuppressed: false,
      usfgMayApply: false,
      usfgMustNotApplyReason: 'invalid'
    }));
  }

  if (!isRendererPeriodSourceSafe(renderer, period)) {
    const reason = rendererBlockReason(renderer);
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'unsafe',
      allowedFinalizationClass: 'none',
      reason,
      noDataAllowed: false,
      clarificationAllowed: false,
      nonReportSuppressed: false,
      usfgMayApply: false,
      usfgMustNotApplyReason: reason
    }));
  }

  if (rp13.eligible === true && dataAvailabilityStatus === 'available') {
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'defer',
      allowedFinalizationClass: 'none',
      reason: 'eligible',
      noDataAllowed: false,
      clarificationAllowed: false,
      nonReportSuppressed: false,
      usfgMayApply: false,
      usfgMustNotApplyReason: 'eligible'
    }));
  }

  if (REPORT_FINALIZATION_NO_DATA_STATUSES.has(dataAvailabilityStatus)
      && rp13BlockedOnlyByNoData(rp13)) {
    return reportFinalizationResult(contract, finalizationSafety({
      status: 'may_finalize',
      allowedFinalizationClass: 'report_no_data',
      reason: 'no_data',
      noDataAllowed: true,
      clarificationAllowed: false,
      nonReportSuppressed: false,
      usfgMayApply: true,
      usfgMustNotApplyReason: 'none'
    }));
  }

  return reportFinalizationResult(contract, finalizationSafety({
    status: 'defer',
    allowedFinalizationClass: 'none',
    reason: 'usfg_blocked',
    noDataAllowed: false,
    clarificationAllowed: false,
    nonReportSuppressed: false,
    usfgMayApply: false,
    usfgMustNotApplyReason: 'usfg_blocked'
  }));
}

// V0.7 Level 3a: gate normalization for the SGF visible-finalization gate. Same three-token
// vocabulary as USFG's own mode. Pure string normalization — no env read, no regex, no list scan.
function normalizeSgfVisibleFinalizationMode(value) {
  return normalizeMode(value);
}

function getSgfVisibleFinalizationCandidate(input) {
  const source = isPlainObject(input) ? input : {};
  return isPlainObject(source.sgfVisibleFinalizationCandidate) ? source.sgfVisibleFinalizationCandidate : null;
}

// Defense-in-depth re-validation of the bounded candidate the finalization-side adapter produced.
// USFG never trusts the candidate without re-asserting every no-write / no-bypass safety flag and a
// bounded visible text + a non-NOOP visible direction.
function isSafeSgfVisibleFinalizationCandidate(candidate) {
  if (!isPlainObject(candidate)) return false;
  if (candidate.eligible !== true || candidate.valid !== true) return false;
  if (candidate.writePolicy !== 'no_write') return false;
  if (candidate.reportPolicy !== 'no_report') return false;
  if (candidate.pendingPolicy !== 'no_pending_mutation') return false;
  if (candidate.currentDefaultAllowed !== false) return false;
  if (candidate.routePromotionAllowed !== false) return false;
  if (candidate.rendererBypassAllowed !== false) return false;
  if (candidate.rp13BypassAllowed !== false) return false;
  if (candidate.usfgBypassAllowed !== false) return false;
  if (candidate.noStateMutation !== true) return false;
  const text = normalizeText(candidate.visibleText);
  if (!text || text.length > 1200) return false;
  const direction = normalizeToken(candidate.direction);
  if (!direction || direction === 'no_visible_direction') return false;
  return true;
}

// Strictly LAST-priority SGF branch helper. Returns:
//   - a buildPolicy decision (visible takeover candidate) ONLY when the SGF gate is
//     prototype_takeover (USFG still gates the actual apply via its own mode);
//   - a buildNoApply would-apply decision when the SGF gate is trace_only (never a visible apply);
//   - null otherwise (no candidate / not safe / gate off), preserving byte-identical behavior.
function selectSgfVisibleFallbackPolicy(input) {
  const candidate = getSgfVisibleFinalizationCandidate(input);
  if (!candidate) return null;
  if (!isSafeSgfVisibleFinalizationCandidate(candidate)) return null;
  const sgfMode = normalizeSgfVisibleFinalizationMode(candidate.mode);
  if (sgfMode === MODE_PROTOTYPE_TAKEOVER) {
    return buildPolicy(
      SGF_VISIBLE_FALLBACK_POLICY,
      candidate.visibleText,
      normalizeToken(candidate.reason) || SGF_VISIBLE_FALLBACK_POLICY,
      input,
      { finalRoute: SGF_VISIBLE_FALLBACK_POLICY }
    );
  }
  if (sgfMode === MODE_TRACE_ONLY) {
    return buildNoApply('sgf_visible_fallback_trace_only', input, {
      wouldApply: true,
      policy: SGF_VISIBLE_FALLBACK_POLICY,
      policyReason: normalizeToken(candidate.reason) || SGF_VISIBLE_FALLBACK_POLICY,
      policyFinalRoute: SGF_VISIBLE_FALLBACK_POLICY,
      sgfVisibleFinalizationFamily: normalizeToken(candidate.family),
      sgfVisibleFinalizationDirection: normalizeToken(candidate.direction)
    });
  }
  return null;
}

function selectPolicy(input) {
  // UX-A2S: when validated structured safety-boundary evidence is present, USFG defers to the
  // deterministic safety-boundary owner (which runs earlier in the message processor) and never
  // fabricates a safety response from raw text or route metadata. Deferring here also prevents USFG
  // from mis-applying a report / support / fail-closed policy over a safety-boundary message.
  if (hasValidatedSafetyBoundaryEvidence(input)) {
    return buildNoApply('safety_boundary_owner_precedence', input);
  }

  const rp13 = getReportPromotionResult(input);
  if (rp13 && rp13.promoteNow === true) {
    return buildNoApply('rp13_promoted_preserve', input);
  }

  const reportQualityEvidence = getReportQualityFailClosedEvidence(input);
  if (hasReportQualityNoDataEvidence(input)) {
    return buildReportQualityNoDataPolicy(input, reportQualityEvidence);
  }

  if (hasReportQualityTargetClarificationEvidence(input)) {
    return buildPolicy(
      'report_target_clarification',
      REPORT_TARGET_CLARIFICATION_RESPONSE,
      reportQualityEvidence.clarificationReason,
      input,
      {
        finalRoute: 'report_target_clarification',
        confidence: 'high',
        reportQualityFailClosedEvidence: reportQualityEvidence
      }
    );
  }

  const reportTarget = resolveReportTarget(input);
  if (isReportGeneration(input)
      && reportTarget === 'daily'
      && hasValidatedReportCandidate(input)
      && hasRp13Reason(input, REPORT_NO_DATA_REASONS)) {
    return buildPolicy(
      'report_no_data',
      DAILY_NO_DATA_RESPONSE,
      getReportPromotionReason(input) || 'empty_day',
      input,
      { finalRoute: 'report_no_data', confidence: 'high' }
    );
  }

  if (isReportGeneration(input)
      && reportTarget === 'unknown'
      && !hasValidatedReportCandidate(input)
      && hasRp13Reason(input, REPORT_TARGET_UNSAFE_REASONS)) {
    return buildPolicy(
      'report_target_clarification',
      REPORT_TARGET_CLARIFICATION_RESPONSE,
      getReportPromotionReason(input) || 'missing_or_unsafe_report_target_provenance',
      input,
      { finalRoute: 'report_target_clarification', confidence: 'high' }
    );
  }

  if (isRecommendationCandidate(input) && isSafeNoWriteCandidate(input)) {
    return buildPolicy(
      'preserve_no_write_recommendation',
      getCandidateResponseText(input),
      'preserve_no_write_recommendation',
      input,
      { finalRoute: getCurrentRoute(input) || 'recommendation' }
    );
  }

  if (isSupportCandidate(input) && isSafeNoWriteCandidate(input)) {
    return buildPolicy(
      'preserve_no_write_support',
      getCandidateResponseText(input),
      'preserve_no_write_support',
      input,
      { finalRoute: getCurrentRoute(input) || 'support_no_write' }
    );
  }

  if (isFailClosed(input)) {
    return buildPolicy(
      'fail_closed_clarification',
      FAIL_CLOSED_CLARIFICATION_RESPONSE,
      'fail_closed_or_low_confidence',
      input,
      { finalRoute: 'semantic_clarification' }
    );
  }

  // V0.7 Level 3a: strictly LAST-priority SGF visible-fallback branch. Reached only after every
  // higher-priority policy above (safety, RP-13, all report no-data/target/clarification,
  // recommendation, support, fail-closed) declined. It can never preempt them.
  const sgfVisibleFallbackPolicy = selectSgfVisibleFallbackPolicy(input);
  if (sgfVisibleFallbackPolicy) return sgfVisibleFallbackPolicy;

  return null;
}

function buildAppliedOutput(policyDecision, input) {
  const reportQualityEvidence = isPlainObject(policyDecision.reportQualityFailClosedEvidence)
    ? policyDecision.reportQualityFailClosedEvidence
    : null;
  const policyReportQualityFinalization = isPlainObject(policyDecision.reportQualityFinalization)
    ? cloneJson(policyDecision.reportQualityFinalization)
    : null;
  const reportQualityFinalization = reportQualityEvidence
    ? Object.assign({
      schemaVersion: 'vera.report_quality_finalization.v1',
      responseClass: reportQualityEvidence.responseClass,
      rp13Decision: reportQualityEvidence.rp13Decision,
      targetEvidenceStatus: reportQualityEvidence.targetEvidenceStatus,
      dataAvailabilityStatus: reportQualityEvidence.dataAvailabilityStatus,
      noDataReason: reportQualityEvidence.noDataReason,
      clarificationReason: reportQualityEvidence.clarificationReason,
      deterministicReportRendererStatus: reportQualityEvidence.deterministicReportRendererStatus,
      finalOwner: RESPONSE_OWNER,
      finalRoute: policyDecision.finalRoute,
      usfgRole: 'finalization_only',
      canonicalMutationKind: 'none',
      pendingMutationKind: 'none',
      pendingStatePreserved: reportQualityEvidence.pendingStatePreserved === true,
      reportOutputProduced: false,
      fabricatedReport: false,
      routeOnlyMetadataAsSemanticTruth: false
    }, policyReportQualityFinalization || {})
    : null;
  return {
    applied: true,
    responseOwner: RESPONSE_OWNER,
    finalRoute: policyDecision.finalRoute,
    responseSource: RESPONSE_OWNER,
    responseText: policyDecision.responseText,
    writePolicy: 'no_write',
    deterministicBoundary: 'none',
    reason: policyDecision.reason,
    policy: policyDecision.policy,
    provenance: policyDecision.provenance,
    confidence: policyDecision.confidence,
    result: {
      handled: 'semantic_finalization_no_write',
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      noPendingResolution: true,
      noStateMutation: true,
      responseSource: RESPONSE_OWNER,
      writePolicy: 'no_write',
      semanticFinalizationPolicy: policyDecision.policy,
      semanticFinalizationReason: policyDecision.reason,
      reportQualityFailClosedEvidence: reportQualityEvidence,
      reportQualityFinalization,
      canonical_write: false,
      pending_mutation: false,
      memory_mutation: false,
      report_mutation: false
    }
  };
}

function maybeApplyUniversalSemanticFinalization(input) {
  const source = isPlainObject(input) ? input : {};
  const mode = resolveMode(source);
  if (mode === MODE_OFF) return buildNoApply('mode_off', source);
  if (isProtectedByPrecedence(source)) return buildNoApply('protected_owner_precedence', source);

  const policyDecision = selectPolicy(source);
  if (!policyDecision) return buildNoApply('insufficient_structured_evidence', source);
  if (policyDecision.applied === false) return policyDecision;

  if (mode === MODE_TRACE_ONLY) {
    return buildNoApply('trace_only', source, {
      wouldApply: true,
      policy: policyDecision.policy,
      policyReason: policyDecision.reason,
      policyFinalRoute: policyDecision.finalRoute
    });
  }

  return buildAppliedOutput(policyDecision, source);
}

module.exports = {
  MODE_ENV,
  MODE_OFF,
  MODE_TRACE_ONLY,
  MODE_PROTOTYPE_TAKEOVER,
  RESPONSE_OWNER,
  SGF_VISIBLE_FINALIZATION_MODE_ENV,
  SGF_VISIBLE_FALLBACK_POLICY,
  DAILY_NO_DATA_RESPONSE,
  REPORT_TARGET_CLARIFICATION_RESPONSE,
  FAIL_CLOSED_CLARIFICATION_RESPONSE,
  deriveReportFinalizationSafetyFromContract,
  getUniversalSemanticFinalizationMode,
  normalizeSgfVisibleFinalizationMode,
  maybeApplyUniversalSemanticFinalization
};
