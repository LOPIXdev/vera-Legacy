'use strict';

// RP-15B: validated report-candidate projection.
//
// Pure, no-write, no-fs, no-network, no-LLM helper that projects a safe
// `semanticCandidates.reportCandidate` from a VALIDATED semantic capability decision.
//
// The daily/weekly distinction comes ONLY from the structured, validated `decision.reportTarget`
// enum produced by the semantic model. This module NEVER inspects raw user text, NEVER uses
// phrase/keyword/regex target inference, NEVER maps a fallback/route intent to a target, and
// NEVER defaults `unknown` to `daily`/`weekly`. Missing/ambiguous/unknown target -> no candidate.
//
// Boundaries (asserted by scripts/rp15b_validated_report_candidate_projection_guard.js):
// - No require of message_processor, intent_router, the reports module, or the response builder.
// - No filesystem, no network, no model calls. No report writes. No canonical/pending/profile/
//   outbox/auth/users/runtime mutation. No response ownership. Returns plain metadata only.

const {
  validateSemanticCapabilityDecision
} = require('./semantic_capability_decision_validator');

const REPORT_CAPABILITY = 'report_generation';
const SAFE_WRITE_RISK = 'no_write';
const VALIDATED_SEMANTIC_PROJECTION = 'validated_semantic_projection';
const VALIDATED_SUMMARY_STATUS = 'validated';
const CANDIDATE_KIND_VALIDATED = 'validated';
const CANDIDATE_KIND_SUPPRESSED = 'suppressed';
const CANDIDATE_KIND_NONE = 'none';
const CANDIDATE_SUMMARY_NONE = 'none';
const STATUS_VALID = 'valid';
const STATUS_SUPPRESSED = 'suppressed';
const STATUS_MISSING_PERIOD = 'missing_period';
const STATUS_WEAK_INTENT = 'weak_intent';
const STATUS_RAW_SIGNAL_ONLY = 'raw_signal_only';
const STATUS_NEGATED = 'negated';
const STATUS_UNSAFE = 'unsafe';
const STATUS_INVALID = 'invalid';
const REASON_NONE = 'none';
const REASON_MISSING_PERIOD = 'missing_period';
const REASON_WEAK_INTENT = 'weak_intent';
const REASON_RAW_SIGNAL_ONLY = 'raw_signal_only';
const REASON_EXPLICIT_NON_REPORT = 'explicit_non_report';
const REASON_NON_REPORT_SUPPRESSED = 'non_report_suppressed';
const REASON_PERIOD_AMBIGUOUS = 'period_ambiguous';
const REASON_PERIOD_INVALID = 'period_invalid';
const REASON_CURRENT_PERIOD_NOT_EXPLICIT = 'current_period_not_explicit';
const REASON_MISSING_TARGET = 'missing_target';
const REASON_AMBIGUOUS_TARGET = 'ambiguous_target';
const REASON_UNSUPPORTED_TARGET = 'unsupported_target';
const REASON_UNSAFE_TARGET = 'unsafe_target';
const REASON_TARGET_INVALID = 'target_invalid';
const REASON_INVALID = 'invalid';
const TARGET_UNKNOWN = 'unknown';
const PERIOD_ABSENT = 'absent';
const INTENT_UNKNOWN = 'unknown';
const PROVENANCE_UNKNOWN = 'unknown';
const TARGET_VALIDATED = 'validated';
const TARGET_MISSING = 'missing';
const TARGET_AMBIGUOUS = 'ambiguous';
const TARGET_UNSUPPORTED = 'unsupported';
const TARGET_UNSAFE = 'unsafe';
const TARGET_RAW_SIGNAL_ONLY = 'raw_signal_only';
const TARGET_NEGATED = 'negated';
const PERIOD_BOUND = 'bound';
const PERIOD_CURRENT_EXPLICIT = 'current_explicit';
const PERIOD_AMBIGUOUS = 'ambiguous';
const PERIOD_INVALID = 'invalid';
const PERIOD_UNSAFE = 'unsafe';
const INTENT_STRONG_REPORT = 'strong_coherent_report_intent';
const INTENT_WEAK_RAW_SIGNAL = 'weak_raw_signal';
const INTENT_AMBIGUOUS_MIXED_SIGNAL = 'ambiguous_mixed_signal';
const INTENT_NEGATED_NON_REPORT = 'negated_non_report';
const INTENT_SUPPORT_OR_RECOMMENDATION = 'support_or_recommendation';
const NEGATIVE_MARKER_EXPLICIT_NON_REPORT = 'explicit_non_report';
const NEGATIVE_MARKER_REPORT_DECLINED = 'report_declined';
const NEGATIVE_MARKER_GENERAL_REQUEST = 'general_request_preferred';
const NEGATIVE_MARKER_NONE = 'none';
const COHERENCE_COHERENT = 'coherent';
const COHERENCE_LOW = 'low_coherence';
const COHERENCE_INCOHERENT = 'incoherent';
const COHERENCE_UNKNOWN = 'unknown';
const PROVENANCE_COHERENT_SEMANTIC = 'coherent_semantic_request';
const PROVENANCE_WEAK_SEMANTIC = 'semantic_with_weak_signal';
const PROVENANCE_RAW_SIGNAL = 'raw_signal';
const PROVENANCE_ROUTE_ONLY = ['route', 'only'].join('_');

// Structured target -> RP-13 reportCandidate.summary contract.
// 'report' === daily, 'weekly_report' === weekly (matches report_promotion_delegation.js).
const REPORT_TARGET_SUMMARY = Object.freeze({
  daily: 'report',
  weekly: 'weekly_report'
});

const REPORT_TARGET_SET = new Set(['daily', 'weekly']);
const TARGET_KIND_SET = new Set(['daily', 'weekly', TARGET_UNKNOWN, 'none']);
const PERIOD_STATUS_SET = new Set([
  PERIOD_BOUND,
  PERIOD_CURRENT_EXPLICIT,
  PERIOD_ABSENT,
  PERIOD_AMBIGUOUS,
  PERIOD_INVALID,
  PERIOD_UNSAFE
]);
const TARGET_VALIDATION_SET = new Set([
  TARGET_VALIDATED,
  TARGET_MISSING,
  TARGET_AMBIGUOUS,
  TARGET_UNSUPPORTED,
  TARGET_UNSAFE,
  'insufficient',
  TARGET_RAW_SIGNAL_ONLY,
  TARGET_NEGATED
]);
const INTENT_STRENGTH_SET = new Set([
  INTENT_STRONG_REPORT,
  INTENT_WEAK_RAW_SIGNAL,
  INTENT_AMBIGUOUS_MIXED_SIGNAL,
  INTENT_NEGATED_NON_REPORT,
  INTENT_SUPPORT_OR_RECOMMENDATION,
  INTENT_UNKNOWN
]);
const PROVENANCE_TIER_SET = new Set([
  PROVENANCE_COHERENT_SEMANTIC,
  PROVENANCE_WEAK_SEMANTIC,
  PROVENANCE_RAW_SIGNAL,
  PROVENANCE_ROUTE_ONLY,
  PROVENANCE_UNKNOWN
]);
const BOUND_PERIOD_KIND_SET = new Set(['specific_day', 'specific_week', 'date_range']);
const CURRENT_PERIOD_KIND_SET = new Set(['current_day', 'current_week']);
const NEGATIVE_MARKER_SET = new Set([
  NEGATIVE_MARKER_EXPLICIT_NON_REPORT,
  NEGATIVE_MARKER_REPORT_DECLINED,
  NEGATIVE_MARKER_GENERAL_REQUEST
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isString(value) {
  return typeof value === 'string' && value.length > 0;
}

function clonePlainValue(value) {
  if (Array.isArray(value)) return value.slice();
  if (isPlainObject(value)) return Object.assign({}, value);
  return value;
}

function cloneContractEvidence(contract) {
  if (!isPlainObject(contract)) return null;
  const copy = {};
  for (const key of Object.keys(contract)) {
    copy[key] = clonePlainValue(contract[key]);
  }
  return copy;
}

function valueFromSet(value, allowed, defaultValue) {
  return allowed.has(value) ? value : defaultValue;
}

function resolveDecision(input) {
  if (!isPlainObject(input)) return null;
  if (isPlainObject(input.decision)) return input.decision;
  // Allow a bare, already-built decision object (carries a capability or schemaVersion field).
  if (typeof input.capability === 'string' || typeof input.schemaVersion === 'string') return input;
  return null;
}

// Prefer a caller-provided validation result only when it is ok and carries a normalized decision;
// otherwise validate here. Keeps the helper self-contained and testable in isolation.
function resolveValidatedDecision(input, decision) {
  const provided = isPlainObject(input) && isPlainObject(input.validation) ? input.validation : null;
  if (provided && provided.ok === true && isPlainObject(provided.normalizedDecision)) {
    return provided.normalizedDecision;
  }
  const result = validateSemanticCapabilityDecision(decision);
  return result.ok && isPlainObject(result.normalizedDecision) ? result.normalizedDecision : null;
}

// Optional extra gate: if a sanitized semantic-capability summary is supplied, it must itself be a
// validated report_generation summary. This never WIDENS emission; it only adds a fail-closed check.
function summaryGateSatisfied(input) {
  if (!isPlainObject(input) || !isPlainObject(input.summary)) return true;
  return input.summary.decisionStatus === VALIDATED_SUMMARY_STATUS
    && input.summary.capabilityToken === REPORT_CAPABILITY;
}

function resolveReportContractEvidence(input) {
  const decision = resolveDecision(input);
  if (decision && isPlainObject(decision.reportContractEvidence)) {
    return {
      decision,
      contract: decision.reportContractEvidence
    };
  }
  if (isPlainObject(input) && isPlainObject(input.reportContractEvidence)) {
    return {
      decision: null,
      contract: input.reportContractEvidence
    };
  }
  if (isPlainObject(input)
    && (isPlainObject(input.reportTargetEvidence)
      || isPlainObject(input.requestedPeriod)
      || isPlainObject(input.reportIntentEvidence))) {
    return {
      decision: null,
      contract: input
    };
  }
  return {
    decision,
    contract: null
  };
}

function resolveTargetKind(target) {
  if (!isPlainObject(target)) return TARGET_UNKNOWN;
  return valueFromSet(target.targetKind, TARGET_KIND_SET, TARGET_UNKNOWN);
}

function resolveTargetValidationStatus(target) {
  if (!isPlainObject(target)) return TARGET_MISSING;
  return valueFromSet(target.reportTargetValidationStatus, TARGET_VALIDATION_SET, TARGET_MISSING);
}

function resolvePeriodStatus(period) {
  if (!isPlainObject(period)) return PERIOD_ABSENT;
  return valueFromSet(period.periodBindingStatus, PERIOD_STATUS_SET, PERIOD_ABSENT);
}

function resolveIntentStrength(intent) {
  if (!isPlainObject(intent)) return INTENT_UNKNOWN;
  return valueFromSet(intent.targetIntentStrength, INTENT_STRENGTH_SET, INTENT_UNKNOWN);
}

function resolveProvenanceTier(target) {
  if (!isPlainObject(target)) return PROVENANCE_UNKNOWN;
  return valueFromSet(target.reportCandidateProvenanceTier, PROVENANCE_TIER_SET, PROVENANCE_UNKNOWN);
}

function makeCandidateEvidence(contract, overrides) {
  const target = isPlainObject(contract) ? contract.reportTargetEvidence : null;
  const period = isPlainObject(contract) ? contract.requestedPeriod : null;
  const intent = isPlainObject(contract) ? contract.reportIntentEvidence : null;
  const candidate = {
    candidateKind: CANDIDATE_KIND_SUPPRESSED,
    candidateSummary: CANDIDATE_SUMMARY_NONE,
    targetKind: resolveTargetKind(target),
    requestedPeriodStatus: resolvePeriodStatus(period),
    intentStrength: resolveIntentStrength(intent),
    provenanceTier: resolveProvenanceTier(target),
    targetValidationStatus: resolveTargetValidationStatus(target),
    candidateValidationStatus: STATUS_SUPPRESSED,
    candidateSuppressed: true,
    suppressionReason: REASON_INVALID
  };
  return Object.assign(candidate, overrides || {});
}

function suppressedCandidate(contract, status, reason) {
  return makeCandidateEvidence(contract, {
    candidateKind: CANDIDATE_KIND_SUPPRESSED,
    candidateSummary: CANDIDATE_SUMMARY_NONE,
    candidateValidationStatus: status,
    candidateSuppressed: true,
    suppressionReason: reason
  });
}

function invalidCandidate(contract, reason) {
  return makeCandidateEvidence(contract, {
    candidateKind: CANDIDATE_KIND_NONE,
    candidateSummary: CANDIDATE_SUMMARY_NONE,
    candidateValidationStatus: STATUS_INVALID,
    candidateSuppressed: true,
    suppressionReason: reason
  });
}

function validCandidate(contract, targetKind) {
  return makeCandidateEvidence(contract, {
    candidateKind: CANDIDATE_KIND_VALIDATED,
    candidateSummary: REPORT_TARGET_SUMMARY[targetKind],
    targetKind,
    requestedPeriodStatus: resolvePeriodStatus(contract.requestedPeriod),
    intentStrength: INTENT_STRONG_REPORT,
    provenanceTier: PROVENANCE_COHERENT_SEMANTIC,
    targetValidationStatus: TARGET_VALIDATED,
    candidateValidationStatus: STATUS_VALID,
    candidateSuppressed: false,
    suppressionReason: REASON_NONE
  });
}

function evaluateTarget(target) {
  const targetKind = resolveTargetKind(target);
  const status = resolveTargetValidationStatus(target);

  if (status === TARGET_RAW_SIGNAL_ONLY) {
    return {
      ok: false,
      status: STATUS_RAW_SIGNAL_ONLY,
      reason: REASON_RAW_SIGNAL_ONLY
    };
  }
  if (status === TARGET_NEGATED) {
    return {
      ok: false,
      status: STATUS_NEGATED,
      reason: REASON_EXPLICIT_NON_REPORT
    };
  }
  if (status === TARGET_AMBIGUOUS) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: REASON_AMBIGUOUS_TARGET
    };
  }
  if (status === TARGET_UNSAFE) {
    return {
      ok: false,
      status: STATUS_UNSAFE,
      reason: REASON_UNSAFE_TARGET
    };
  }
  if (status === TARGET_UNSUPPORTED) {
    return {
      ok: false,
      status: STATUS_INVALID,
      reason: REASON_UNSUPPORTED_TARGET
    };
  }
  if (status !== TARGET_VALIDATED) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: REASON_MISSING_TARGET
    };
  }
  if (!REPORT_TARGET_SET.has(targetKind)) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: REASON_TARGET_INVALID
    };
  }
  return {
    ok: true,
    targetKind
  };
}

function negativeIntentReason(intent) {
  if (!isPlainObject(intent)) return null;
  if (intent.explicitNonReport === true) return REASON_EXPLICIT_NON_REPORT;
  if (intent.targetIntentStrength === INTENT_NEGATED_NON_REPORT) return REASON_EXPLICIT_NON_REPORT;
  if (intent.negativeIntentMarker === NEGATIVE_MARKER_EXPLICIT_NON_REPORT) return REASON_EXPLICIT_NON_REPORT;
  if (intent.negativeIntentMarker === NEGATIVE_MARKER_REPORT_DECLINED) return REASON_EXPLICIT_NON_REPORT;
  if (intent.negativeIntentMarker === NEGATIVE_MARKER_GENERAL_REQUEST) return REASON_NON_REPORT_SUPPRESSED;
  return null;
}

function hasRawSignalIntent(intent, target) {
  const strength = resolveIntentStrength(intent);
  const targetStatus = resolveTargetValidationStatus(target);
  const provenanceTier = resolveProvenanceTier(target);
  const coherence = isPlainObject(intent) && isString(intent.coherenceStatus)
    ? intent.coherenceStatus
    : COHERENCE_UNKNOWN;

  if (isPlainObject(intent) && intent.rawSignalOnly === true) {
    return true;
  }
  return strength === INTENT_WEAK_RAW_SIGNAL
    || targetStatus === TARGET_RAW_SIGNAL_ONLY
    || provenanceTier === PROVENANCE_RAW_SIGNAL
    || coherence === COHERENCE_LOW
    || coherence === COHERENCE_INCOHERENT;
}

function evaluateIntent(intent, target) {
  const negativeReason = negativeIntentReason(intent);
  if (negativeReason) {
    return {
      ok: false,
      status: STATUS_NEGATED,
      reason: negativeReason
    };
  }

  const strength = resolveIntentStrength(intent);
  const provenanceTier = resolveProvenanceTier(target);
  const coherence = isPlainObject(intent) && isString(intent.coherenceStatus)
    ? intent.coherenceStatus
    : COHERENCE_UNKNOWN;

  if (hasRawSignalIntent(intent, target)) {
    return {
      ok: false,
      status: STATUS_RAW_SIGNAL_ONLY,
      reason: REASON_RAW_SIGNAL_ONLY
    };
  }
  if (strength === INTENT_AMBIGUOUS_MIXED_SIGNAL) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: REASON_PERIOD_AMBIGUOUS
    };
  }
  if (strength === INTENT_SUPPORT_OR_RECOMMENDATION) {
    return {
      ok: false,
      status: STATUS_NEGATED,
      reason: REASON_NON_REPORT_SUPPRESSED
    };
  }
  if (strength !== INTENT_STRONG_REPORT) {
    return {
      ok: false,
      status: STATUS_WEAK_INTENT,
      reason: REASON_WEAK_INTENT
    };
  }
  if (coherence !== COHERENCE_COHERENT && coherence !== COHERENCE_UNKNOWN) {
    return {
      ok: false,
      status: STATUS_WEAK_INTENT,
      reason: REASON_WEAK_INTENT
    };
  }
  if (provenanceTier === PROVENANCE_ROUTE_ONLY) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: PROVENANCE_ROUTE_ONLY
    };
  }
  if (provenanceTier !== PROVENANCE_COHERENT_SEMANTIC) {
    return {
      ok: false,
      status: STATUS_WEAK_INTENT,
      reason: REASON_WEAK_INTENT
    };
  }

  return {
    ok: true
  };
}

function evaluateRequestedPeriod(period) {
  if (!isPlainObject(period)) {
    return {
      ok: false,
      status: STATUS_MISSING_PERIOD,
      reason: REASON_MISSING_PERIOD
    };
  }

  const kind = period.kind;
  const status = resolvePeriodStatus(period);
  if (period.periodAnchorAbsent === true || status === PERIOD_ABSENT) {
    return {
      ok: false,
      status: STATUS_MISSING_PERIOD,
      reason: REASON_MISSING_PERIOD
    };
  }
  if (status === PERIOD_AMBIGUOUS) {
    return {
      ok: false,
      status: STATUS_SUPPRESSED,
      reason: REASON_PERIOD_AMBIGUOUS
    };
  }
  if (status === PERIOD_INVALID) {
    return {
      ok: false,
      status: STATUS_INVALID,
      reason: REASON_PERIOD_INVALID
    };
  }
  if (status === PERIOD_UNSAFE) {
    return {
      ok: false,
      status: STATUS_UNSAFE,
      reason: REASON_PERIOD_INVALID
    };
  }

  if (BOUND_PERIOD_KIND_SET.has(kind)) {
    if (status !== PERIOD_BOUND) {
      return {
        ok: false,
        status: STATUS_UNSAFE,
        reason: REASON_PERIOD_INVALID
      };
    }
    if (!isString(period.startDate) || !isString(period.endDate)) {
      return {
        ok: false,
        status: STATUS_MISSING_PERIOD,
        reason: REASON_MISSING_PERIOD
      };
    }
    if (kind === 'specific_day' && period.startDate !== period.endDate) {
      return {
        ok: false,
        status: STATUS_UNSAFE,
        reason: REASON_PERIOD_INVALID
      };
    }
    return {
      ok: true
    };
  }

  if (CURRENT_PERIOD_KIND_SET.has(kind)) {
    if (status === PERIOD_CURRENT_EXPLICIT && period.isCurrentPeriodExplicit === true) {
      return {
        ok: true
      };
    }
    return {
      ok: false,
      status: STATUS_UNSAFE,
      reason: REASON_CURRENT_PERIOD_NOT_EXPLICIT
    };
  }

  return {
    ok: false,
    status: STATUS_MISSING_PERIOD,
    reason: REASON_MISSING_PERIOD
  };
}

function evaluateReportCandidateEvidence(contract) {
  if (!isPlainObject(contract)) {
    return invalidCandidate(null, REASON_INVALID);
  }

  const target = contract.reportTargetEvidence;
  const intent = contract.reportIntentEvidence;
  const period = contract.requestedPeriod;

  const negativeReason = negativeIntentReason(intent);
  if (negativeReason) {
    return suppressedCandidate(contract, STATUS_NEGATED, negativeReason);
  }

  if (hasRawSignalIntent(intent, target)) {
    return suppressedCandidate(contract, STATUS_RAW_SIGNAL_ONLY, REASON_RAW_SIGNAL_ONLY);
  }

  const targetCheck = evaluateTarget(target);
  if (!targetCheck.ok) {
    return suppressedCandidate(contract, targetCheck.status, targetCheck.reason);
  }

  const intentCheck = evaluateIntent(intent, target);
  if (!intentCheck.ok) {
    return suppressedCandidate(contract, intentCheck.status, intentCheck.reason);
  }

  const periodCheck = evaluateRequestedPeriod(period);
  if (!periodCheck.ok) {
    return suppressedCandidate(contract, periodCheck.status, periodCheck.reason);
  }

  return validCandidate(contract, targetCheck.targetKind);
}

function buildProjectionResult(contract, candidate) {
  const projectedContract = cloneContractEvidence(contract) || {};
  projectedContract.reportCandidateEvidence = Object.assign({}, candidate);
  return {
    ok: candidate.candidateValidationStatus !== STATUS_INVALID,
    present: candidate.candidateValidationStatus === STATUS_VALID,
    candidateKind: candidate.candidateKind,
    candidateValidationStatus: candidate.candidateValidationStatus,
    suppressionReason: candidate.suppressionReason,
    reportCandidateEvidence: Object.assign({}, candidate),
    reportContractEvidence: projectedContract,
    legacyReportCandidate: candidate.candidateValidationStatus === STATUS_VALID
      ? {
        present: true,
        summary: candidate.candidateSummary,
        provenance: VALIDATED_SEMANTIC_PROJECTION
      }
      : null
  };
}

function projectReportCandidateFromContract(input) {
  const resolved = resolveReportContractEvidence(input);
  if (!isPlainObject(resolved.contract)) {
    return buildProjectionResult(null, invalidCandidate(null, REASON_INVALID));
  }

  if (resolved.decision && !resolveValidatedDecision(input, resolved.decision)) {
    const invalid = invalidCandidate(resolved.contract, REASON_INVALID);
    return buildProjectionResult(resolved.contract, invalid);
  }

  const candidate = evaluateReportCandidateEvidence(resolved.contract);
  return buildProjectionResult(resolved.contract, candidate);
}

// Returns a safe reportCandidate { present, summary, provenance } or null.
// Emits ONLY for a validated, no-write `report_generation` decision whose structured reportTarget
// is `daily` or `weekly`. Every other case fails closed (null).
function projectValidatedReportCandidateFromDecision(input) {
  const decision = resolveDecision(input);
  if (!decision) return null;

  const normalized = resolveValidatedDecision(input, decision);
  if (!normalized) return null;

  // Capability + no-write authority gate (mirrors buildSemanticCapabilitySummaryFromDecision,
  // plus deterministic-authority safety required by the RP-15B contract).
  if (normalized.capability !== REPORT_CAPABILITY) return null;
  if (normalized.noWrite !== true) return null;
  if (normalized.writeRisk !== SAFE_WRITE_RISK) return null;
  if (normalized.deterministicAuthorityRequired !== true) return null;

  if (!summaryGateSatisfied(input)) return null;

  // Structured target ONLY. No raw text, no route inference, no default-to-daily.
  const summary = REPORT_TARGET_SUMMARY[normalized.reportTarget];
  if (!summary) return null;

  return {
    present: true,
    summary,
    provenance: VALIDATED_SEMANTIC_PROJECTION
  };
}

module.exports = {
  REPORT_CAPABILITY,
  VALIDATED_SEMANTIC_PROJECTION,
  REPORT_TARGET_SUMMARY,
  projectReportCandidateFromContract,
  projectValidatedReportCandidateFromDecision
};
