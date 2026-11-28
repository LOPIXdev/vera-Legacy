'use strict';

const {
  INPUT_SCHEMA_VERSION,
  DECISION_SCHEMA_VERSION,
  DEFAULT_REASON_BY_FAMILY,
  DEFAULT_DIRECTION_BY_FAMILY,
  DEFAULT_CONFIDENCE_BY_FAMILY,
  createSemanticGracefulFallbackDecision
} = require('./semantic_graceful_fallback_schema');
const {
  validateSemanticGracefulFallbackDecision,
  validateSemanticGracefulFallbackInput
} = require('./semantic_graceful_fallback_validator');
const {
  resolveSemanticBoundarySgfVerdict
} = require('./semantic_conversation_boundary_projection');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function summary(input, key) {
  return isPlainObject(input && input[key]) ? input[key] : {};
}

function bool(obj, key) {
  return isPlainObject(obj) && obj[key] === true;
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function token(obj, key) {
  return isPlainObject(obj) && typeof obj[key] === 'string' ? obj[key] : null;
}

function confidenceFromSummary(capabilitySummary, fallback) {
  const confidence = token(capabilitySummary, 'confidenceBucket');
  if (confidence === 'bounded_high' || confidence === 'bounded_medium' || confidence === 'bounded_low') {
    return confidence;
  }
  return fallback;
}

function noSafeReportContract(input) {
  const targetedExtractorSummary = summary(input, 'targetedExtractorSummary');
  const reportContractSummary = summary(input, 'reportContractSummary');
  const reportCandidateSummary = summary(input, 'reportCandidateSummary');
  return bool(reportContractSummary, 'safeReportContractAvailable') !== true
    && bool(targetedExtractorSummary, 'contractPresence') !== true
    && bool(reportCandidateSummary, 'validatedReportCandidate') !== true;
}

function isProtectedOwnerActive(input) {
  const routeResultSummary = summary(input, 'routeResultSummary');
  const safetyBoundarySummary = summary(input, 'safetyBoundarySummary');
  const conversationContextSummary = summary(input, 'conversationContextSummary');
  const finalizationSummary = summary(input, 'finalizationSummary');

  return bool(routeResultSummary, 'protectedOwnerActive')
    || bool(safetyBoundarySummary, 'protectedOwnerActive')
    || bool(safetyBoundarySummary, 'urgentSafetyOwnerActive')
    || bool(conversationContextSummary, 'pendingLifecycleOwnerActive')
    || bool(conversationContextSummary, 'activePendingOwner')
    || bool(finalizationSummary, 'protectedOwnerActive');
}

function hasExplicitNegation(input) {
  const reportContractSummary = summary(input, 'reportContractSummary');
  const conversationContextSummary = summary(input, 'conversationContextSummary');
  return bool(reportContractSummary, 'explicitNonReport')
    || bool(conversationContextSummary, 'explicitNegationPresent')
    || token(reportContractSummary, 'intentStrength') === 'negated_non_report';
}

function hasConfidentOffScope(input) {
  const routeResultSummary = summary(input, 'routeResultSummary');
  const capabilitySummary = summary(input, 'capabilitySummary');
  const confidence = confidenceFromSummary(capabilitySummary, 'bounded_low');
  return confidence !== 'bounded_low'
    && (
      bool(capabilitySummary, 'offScope')
      || token(capabilitySummary, 'intentFamily') === 'off_scope'
      || token(routeResultSummary, 'routeFamily') === 'off_scope'
    );
}

function hasSupportiveNonReport(input) {
  const capabilitySummary = summary(input, 'capabilitySummary');
  const reportContractSummary = summary(input, 'reportContractSummary');
  const conversationContextSummary = summary(input, 'conversationContextSummary');
  return (
    bool(conversationContextSummary, 'supportiveNeedPresent')
    || token(capabilitySummary, 'intentFamily') === 'supportive_lifestyle'
  )
    && bool(reportContractSummary, 'reportIntentPresent') !== true
    && bool(reportContractSummary, 'writeIntentPresent') !== true;
}

function hasUnsupportedNearScope(input) {
  const capabilitySummary = summary(input, 'capabilitySummary');
  return bool(capabilitySummary, 'unsupportedNearScope')
    || token(capabilitySummary, 'capabilityStatus') === 'unsupported_near_scope'
    || token(capabilitySummary, 'intentFamily') === 'unsupported_near_scope';
}

function hasOldOrUnsupportedReportSignal(input) {
  const reportContractSummary = summary(input, 'reportContractSummary');
  const periodSignal = token(reportContractSummary, 'periodSignal');
  return bool(reportContractSummary, 'reportIntentPresent') === true
    && (periodSignal === 'old_or_unsupported' || periodSignal === 'historical_or_unsupported')
    && noSafeReportContract(input);
}

function ambiguousReportReason(input) {
  const reportContractSummary = summary(input, 'reportContractSummary');
  const targetStatus = token(reportContractSummary, 'targetStatus');
  const periodStatus = token(reportContractSummary, 'periodStatus');
  if (targetStatus === 'missing' || targetStatus === 'ambiguous') {
    return 'report_intent_with_missing_or_ambiguous_target';
  }
  if (periodStatus === 'missing' || periodStatus === 'ambiguous') {
    return 'report_intent_with_missing_or_ambiguous_period';
  }
  return null;
}

function hasAmbiguousReportRequest(input) {
  const reportContractSummary = summary(input, 'reportContractSummary');
  return bool(reportContractSummary, 'reportIntentPresent') === true
    && noSafeReportContract(input)
    && !!ambiguousReportReason(input);
}

function hasLowConfidenceReportOrTracking(input) {
  const capabilitySummary = summary(input, 'capabilitySummary');
  const confidence = confidenceFromSummary(capabilitySummary, 'bounded_medium');
  return confidence === 'bounded_low'
    && (
      token(capabilitySummary, 'reportOrTrackingSignal') === 'weak'
      || token(capabilitySummary, 'intentFamily') === 'weak_report_or_tracking'
      || bool(capabilitySummary, 'lowConfidenceReportOrTracking')
    );
}

function makeAppliedDecision(family, input, options) {
  const capabilitySummary = summary(input, 'capabilitySummary');
  const src = options || {};
  const decision = createSemanticGracefulFallbackDecision({
    applied: true,
    family,
    reason: src.reason || DEFAULT_REASON_BY_FAMILY[family],
    confidence: src.confidence || confidenceFromSummary(capabilitySummary, DEFAULT_CONFIDENCE_BY_FAMILY[family]),
    suggestedUserDirection: src.suggestedUserDirection || DEFAULT_DIRECTION_BY_FAMILY[family],
    requiresClarification: src.requiresClarification
  });

  const validation = validateSemanticGracefulFallbackDecision(decision);
  if (validation.valid) return decision;
  return createSemanticGracefulFallbackDecision({
    applied: false,
    nonApplicationReason: 'not_safe_to_apply'
  });
}

function makeNonApplication(reason) {
  return {
    schemaVersion: DECISION_SCHEMA_VERSION,
    applied: false,
    nonApplicationReason: reason
  };
}

function deriveSemanticGracefulFallback(input) {
  const validation = validateSemanticGracefulFallbackInput(input);
  if (!validation.valid) return makeNonApplication('invalid_input');

  if (input.schemaVersion !== INPUT_SCHEMA_VERSION) {
    return makeNonApplication('invalid_input');
  }

  const finalizationSummary = summary(input, 'finalizationSummary');
  if (hasOwn(finalizationSummary, 'safeFallbackAllowed') && finalizationSummary.safeFallbackAllowed === false) {
    return makeNonApplication('not_safe_to_apply');
  }

  if (isProtectedOwnerActive(input)) {
    return makeNonApplication('protected_owner_active');
  }

  // V0.7 Semantic Boundary Contract (structural): a validated, enum-only conversation boundary
  // projected into the input lets adjacent / light-general / unsupported-harmless turns reach a
  // distinct, non-collapsing family below instead of the terminal hard fallback, and lets a non-normal
  // safety class pre-empt SGF entirely (SGF never overrides safety). Absent or invalid boundary leaves
  // every existing branch byte-identical: the verdict is then 'absent'/invalid and both seams are skipped.
  const boundaryVerdict = resolveSemanticBoundarySgfVerdict(input);
  if (boundaryVerdict.present && boundaryVerdict.valid && boundaryVerdict.verdict === 'safety_preempt') {
    return makeNonApplication('not_safe_to_apply');
  }

  if (hasExplicitNegation(input)) {
    return makeAppliedDecision('EXPLICIT_NEGATION_NON_REPORT', input, {
      confidence: 'bounded_high',
      requiresClarification: false
    });
  }

  if (hasConfidentOffScope(input)) {
    return makeAppliedDecision('OFF_SCOPE_OR_UNRELATED', input, {
      reason: 'confident_off_scope_intent',
      requiresClarification: false
    });
  }

  if (hasSupportiveNonReport(input)) {
    return makeAppliedDecision('SUPPORTIVE_NON_REPORT', input, {
      reason: 'supportive_lifestyle_need_without_write_intent',
      requiresClarification: false
    });
  }

  if (hasUnsupportedNearScope(input)) {
    return makeAppliedDecision('UNSUPPORTED_BUT_NEAR_SCOPE', input, {
      reason: 'near_scope_capability_not_supported',
      requiresClarification: false
    });
  }

  if (hasOldOrUnsupportedReportSignal(input)) {
    return makeAppliedDecision('OLD_OR_UNSUPPORTED_PERIOD_REPORT', input, {
      reason: 'report_intent_with_old_or_unsupported_period_signal_but_no_safe_contract',
      requiresClarification: false
    });
  }

  if (hasAmbiguousReportRequest(input)) {
    return makeAppliedDecision('AMBIGUOUS_REPORT_REQUEST', input, {
      reason: ambiguousReportReason(input),
      requiresClarification: true
    });
  }

  if (hasLowConfidenceReportOrTracking(input)) {
    return makeAppliedDecision('LOW_CONFIDENCE_REPORT_OR_TRACKING', input, {
      reason: 'weak_report_or_tracking_signal_low_confidence',
      confidence: 'bounded_low',
      requiresClarification: true
    });
  }

  // Boundary-aware non-collapse seam: only when a valid, normal-safety boundary classified this turn
  // as adjacent / light_general / unsupported_harmless AND no existing branch above already owned it.
  // This is what keeps adjacent / light-general turns out of the terminal hard fallback.
  if (boundaryVerdict.present && boundaryVerdict.valid && boundaryVerdict.verdict === 'apply_family') {
    return makeAppliedDecision(boundaryVerdict.family, input, {
      reason: DEFAULT_REASON_BY_FAMILY[boundaryVerdict.family],
      requiresClarification: false
    });
  }

  return makeAppliedDecision('HARD_FALLBACK_LAST_RESORT', input, {
    reason: 'insufficient_signal_after_safe_narrowing',
    confidence: 'bounded_low',
    requiresClarification: true
  });
}

module.exports = {
  deriveSemanticGracefulFallback
};
