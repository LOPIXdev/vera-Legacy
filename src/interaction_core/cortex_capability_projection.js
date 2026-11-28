'use strict';

const {
  CAPABILITIES,
  createCortexCapabilityProjection
} = require('./cortex_capability_projection_schema');
const {
  normalizeOrFailClosedProjection,
  validateCortexCapabilityProjection
} = require('./cortex_capability_projection_validator');
const {
  validateSemanticCapabilityDecision
} = require('./semantic_capability_decision_validator');
const {
  validateSemanticCapabilitySummary
} = require('./semantic_capability_shadow_runtime');
const {
  buildSafeContextSummary
} = require('./semantic_capability_input_builder');

const SEMANTIC_CAPABILITY_TO_PROJECTION = Object.freeze({
  report_generation: 'report_generation',
  meal_lifecycle: 'meal_lifecycle',
  meal_pending_reply: 'meal_pending_reply',
  photo_pending_or_correction: 'photo_pending_or_correction',
  no_write_conversation_support: 'no_write_conversation_support',
  safety_boundary: 'safety_boundary',
  memory_candidate_no_write: 'memory_candidate',
  access_gate: 'access_boundary',
  unknown_or_unclear_safe_fallback: 'unknown_or_unclear_safe_fallback'
});

const UNIFIED_EVENT_CANDIDATE_TO_PROJECTION = Object.freeze({
  reportCandidate: 'report_generation',
  mealCandidate: 'meal_lifecycle',
  correctionCandidate: 'photo_pending_or_correction',
  safetyCandidate: 'safety_boundary',
  accessCandidate: 'access_boundary',
  conversationCandidate: 'no_write_conversation_support',
  memoryCandidate: 'memory_candidate'
});

const PROJECTION_CAPABILITY_SET = new Set(CAPABILITIES);
const UNIFIED_EVENT_ROUTE_ONLY_PROVENANCE = new Set([
  'route_intent_only',
  'legacy_route_metadata_only',
  'route_metadata_only',
  'route_semantic_only'
]);
const UNIFIED_EVENT_SAFE_PROVENANCE = new Set([
  'non_route_semantic',
  'explicit_semantic_candidate',
  'photo_analysis',
  'trusted_safe_summary'
]);
const UNIFIED_EVENT_AMBIGUOUS_PROVENANCE = new Set([
  'ambiguous',
  'unknown',
  'mixed_safe_sources',
  'mixed_route_and_semantic'
]);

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
  return text.slice(0, maxLength || 48);
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 48);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function pushUnique(list, value) {
  if (!value || list.includes(value)) return;
  list.push(value);
}

function toConfidenceTier(value, fallback) {
  const token = normalizeToken(value, 16);
  if (token === 'high' || token === 'medium' || token === 'low' || token === 'none') {
    return token;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback || 'none';
  if (num >= 0.85) return 'high';
  if (num >= 0.6) return 'medium';
  if (num > 0) return 'low';
  return 'none';
}

function normalizeProjectionCapability(value) {
  const token = normalizeToken(value, 64);
  if (!token) return null;
  if (Object.prototype.hasOwnProperty.call(SEMANTIC_CAPABILITY_TO_PROJECTION, token)) {
    return SEMANTIC_CAPABILITY_TO_PROJECTION[token];
  }
  if (PROJECTION_CAPABILITY_SET.has(token)) return token;
  return null;
}

function buildEvidenceSources(input) {
  const evidenceSources = [];
  if (isPlainObject(input.cortexDecision)) {
    pushUnique(evidenceSources, 'cortex_semantic_signal');
  }
  if (isPlainObject(input.cortexPolicyValidation)) {
    pushUnique(evidenceSources, 'cortex_policy_validation');
  }
  if (isPlainObject(input.semanticCapabilitySummary)) {
    pushUnique(evidenceSources, 'validated_semantic_capability_decision');
  }
  if (isPlainObject(input.unifiedSemanticEvent)) {
    pushUnique(evidenceSources, 'unified_semantic_event');
  }
  if (hasLegacyRouteMetadata(input)) {
    pushUnique(evidenceSources, 'legacy_route_metadata');
  }
  return evidenceSources;
}

function hasLegacyRouteMetadata(input) {
  const routeMetadata = isPlainObject(input.routeMetadata)
    ? input.routeMetadata
    : (isPlainObject(input.legacyRouteMetadata) ? input.legacyRouteMetadata : {});
  return !!(
    normalizeToken(routeMetadata.intent)
    || normalizeToken(routeMetadata.routeIntent)
    || normalizeToken(routeMetadata.routeOwner)
    || normalizeToken(routeMetadata.owner)
    || normalizeToken(routeMetadata.delegateTarget)
    || normalizeToken(routeMetadata.routeFamily)
  );
}

function buildRouteEvidenceHints(input) {
  const routeMetadata = isPlainObject(input.routeMetadata)
    ? input.routeMetadata
    : (isPlainObject(input.legacyRouteMetadata) ? input.legacyRouteMetadata : {});
  const hints = [];
  if (normalizeToken(routeMetadata.intent) || normalizeToken(routeMetadata.routeIntent)) {
    pushUnique(hints, 'legacy_route_intent_present');
  }
  if (normalizeToken(routeMetadata.routeOwner) || normalizeToken(routeMetadata.owner)) {
    pushUnique(hints, 'legacy_route_owner_present');
  }
  if (normalizeToken(routeMetadata.delegateTarget)) {
    pushUnique(hints, 'legacy_delegate_target_present');
  }
  if (normalizeToken(routeMetadata.routeFamily)) {
    pushUnique(hints, 'legacy_route_family_present');
  }
  return hints;
}

function buildBaseProjection(overrides) {
  return createCortexCapabilityProjection(Object.assign({
    safety: {
      noWrite: true,
      noExecutorCall: true,
      noCanonicalMutation: true,
      noPendingMutation: true,
      noReportMutation: true,
      noMemoryMutation: true
    },
    diagnostics: {
      reasonCodes: [],
      evidenceHints: [],
      ambiguityFlags: []
    }
  }, overrides || {}));
}

function buildFailClosedProjection(input, reasonCode, extraDiagnostics) {
  const projection = buildBaseProjection({
    projectionStatus: 'fail_closed',
    capability: 'unavailable',
    confidenceTier: 'none',
    projectionSource: 'insufficient_signal',
    evidenceSources: buildEvidenceSources(input),
    semanticSignalSource: 'none',
    metadataOnly: true,
    diagnostics: {
      reasonCodes: [reasonCode || 'projection_fail_closed'],
      evidenceHints: buildRouteEvidenceHints(input)
        .concat(buildContextEvidenceHints(input))
        .concat(Array.isArray(extraDiagnostics && extraDiagnostics.evidenceHints)
          ? extraDiagnostics.evidenceHints
          : []),
      ambiguityFlags: Array.isArray(extraDiagnostics && extraDiagnostics.ambiguityFlags)
        ? extraDiagnostics.ambiguityFlags
        : []
    }
  });
  return normalizeOrFailClosedProjection(projection, reasonCode || 'projection_fail_closed');
}

function buildInsufficientSignalProjection(input, reasonCode) {
  const evidenceHints = buildRouteEvidenceHints(input).concat(buildContextEvidenceHints(input));
  const projectionSource = hasLegacyRouteMetadata(input)
    ? 'legacy_route_metadata_only'
    : 'insufficient_signal';
  const projection = buildBaseProjection({
    projectionStatus: 'insufficient_signal',
    capability: 'unknown_or_unclear_safe_fallback',
    confidenceTier: 'none',
    projectionSource,
    evidenceSources: buildEvidenceSources(input),
    semanticSignalSource: 'none',
    metadataOnly: true,
    diagnostics: {
      reasonCodes: [reasonCode || 'insufficient_signal'],
      evidenceHints,
      ambiguityFlags: []
    }
  });

  const validation = validateCortexCapabilityProjection(projection);
  if (!validation.ok) {
    return buildFailClosedProjection(input, 'projection_validation_fail_closed');
  }
  return validation.normalizedProjection;
}

function summarizeSafeContextSummary(input) {
  const explicit = isPlainObject(input.safeContextSummary) ? input.safeContextSummary : null;
  return explicit ? cloneJson(explicit) : buildSafeContextSummary(input.context || {});
}

function buildContextEvidenceHints(input) {
  const summary = summarizeSafeContextSummary(input);
  const hints = [];
  if (summary.hasActivePending === true) pushUnique(hints, 'safe_context_active_pending');
  if (summary.awaitingConfirmation === true) pushUnique(hints, 'safe_context_awaiting_confirmation');
  if (summary.hasActiveQuestion === true) pushUnique(hints, 'safe_context_active_question');
  if (normalizeToken(summary.activeLifecycleFamily)) pushUnique(hints, 'safe_context_lifecycle_present');
  if (normalizeToken(summary.accessState)) pushUnique(hints, 'safe_context_access_state_present');
  if (normalizeToken(summary.safetyState)) pushUnique(hints, 'safe_context_safety_state_present');
  return hints;
}

function resolveCortexDecisionSignal(cortexDecision) {
  if (!isPlainObject(cortexDecision)) return null;

  const topLevelDecision = normalizeToken(cortexDecision.cortex_decision || cortexDecision.decision, 48);
  if (topLevelDecision) {
    const decisionValid = cortexDecision.decision_valid === true;
    const policyStatus = normalizeToken(cortexDecision.policy_status || cortexDecision.policyStatus, 32);
    const writePolicy = normalizeToken(cortexDecision.write_policy || cortexDecision.writePolicy, 32);
    const replyOwnershipApplied = cortexDecision.reply_ownership_applied === true
      || cortexDecision.replyOwnershipApplied === true;
    const noWrite = cortexDecision.noWrite === true;
    const noExecutorCall = cortexDecision.noExecutorCall === true;
    const noCanonicalMutation = cortexDecision.noCanonicalMutation === true;
    const noPendingMutation = cortexDecision.noPendingMutation === true;
    const noReportMutation = cortexDecision.noReportMutation === true;
    const noMemoryMutation = cortexDecision.noMemoryMutation === true;

    if (topLevelDecision === 'handle_by_cortex') {
      const policySafe = policyStatus === 'valid'
        || policyStatus === 'validated'
        || policyStatus === 'fallback_required';
      if (!(decisionValid
          && replyOwnershipApplied
          && writePolicy === 'no_write'
          && noWrite
          && noExecutorCall
          && noCanonicalMutation
          && noPendingMutation
          && noReportMutation
          && noMemoryMutation
          && policySafe)) {
        return {
          invalid: true,
          reasonCode: 'invalid_cortex_semantic_signal'
        };
      }

      return {
        source: 'cortex_semantic_signal',
        capability: 'no_write_conversation_support',
        confidenceTier: toConfidenceTier(
          cortexDecision.confidenceTier != null
            ? cortexDecision.confidenceTier
            : cortexDecision.confidence,
          'medium'
        ),
        evidenceHints: ['cortex_top_level_no_write_safe'],
        reasonCodes: [
          normalizeToken(cortexDecision.cortex_reason || cortexDecision.reason, 48)
            || 'cortex_top_level_no_write'
        ]
      };
    }

    if (topLevelDecision === 'delegate_to_legacy' || topLevelDecision === 'fail_closed_to_legacy') {
      return null;
    }

    return {
      invalid: true,
      reasonCode: 'invalid_cortex_semantic_signal'
    };
  }

  const validation = validateSemanticCapabilityDecision(cortexDecision);
  if (!validation.ok || !validation.normalizedDecision) {
    return {
      invalid: true,
      reasonCode: 'invalid_cortex_semantic_signal'
    };
  }

  const capability = normalizeProjectionCapability(validation.normalizedDecision.capability);
  if (!capability || capability === 'unknown_or_unclear_safe_fallback') {
    return null;
  }

  return {
    source: 'cortex_semantic_signal',
    capability,
    confidenceTier: toConfidenceTier(validation.normalizedDecision.capabilityConfidence, 'low'),
    evidenceHints: ['cortex_decision_validated'],
    reasonCodes: Array.isArray(validation.normalizedDecision.reasonCodes)
      ? validation.normalizedDecision.reasonCodes.slice(0, 4)
      : []
  };
}

function resolveCortexPolicyValidationSignal(policyValidation) {
  if (!isPlainObject(policyValidation)) return null;

  const capability = normalizeProjectionCapability(
    policyValidation.projectionCapability
      || policyValidation.validatedCapability
      || policyValidation.capability
  );
  if (!capability || capability === 'unknown_or_unclear_safe_fallback') {
    return null;
  }

  const policyStatus = normalizeToken(
    policyValidation.policyStatus
      || policyValidation.validationStatus
      || policyValidation.outcome,
    32
  );
  if (policyStatus === 'invalid' || policyStatus === 'blocked') {
    return {
      invalid: true,
      reasonCode: 'invalid_cortex_policy_validation'
    };
  }

  const semanticSupport = policyValidation.semanticSupport;
  if (semanticSupport === false) return null;

  return {
    source: 'cortex_policy_validation',
    capability,
    confidenceTier: toConfidenceTier(
      policyValidation.confidenceTier != null
        ? policyValidation.confidenceTier
        : policyValidation.confidence,
      policyStatus === 'validated' ? 'medium' : 'low'
    ),
    evidenceHints: ['cortex_policy_validation_safe'],
    reasonCodes: [
      policyStatus === 'validated' ? 'policy_validated' : 'policy_advisory'
    ]
  };
}

function resolveUnifiedSemanticEventSignal(unifiedSemanticEvent) {
  if (!isPlainObject(unifiedSemanticEvent)) return null;

  const semanticCandidates = isPlainObject(unifiedSemanticEvent.semanticCandidates)
    ? unifiedSemanticEvent.semanticCandidates
    : {};
  const candidateProvenance = isPlainObject(unifiedSemanticEvent.candidateProvenance)
    ? unifiedSemanticEvent.candidateProvenance
    : (isPlainObject(unifiedSemanticEvent.semanticCandidateProvenance)
      ? unifiedSemanticEvent.semanticCandidateProvenance
      : {});
  const hasCandidateProvenance = Object.keys(candidateProvenance).length > 0;
  const candidateSignals = [];

  for (const [candidateKey, candidateValue] of Object.entries(semanticCandidates)) {
    if (!isPlainObject(candidateValue)) continue;
    if (candidateValue.present === false) continue;

    const capability = UNIFIED_EVENT_CANDIDATE_TO_PROJECTION[candidateKey];
    if (!capability) continue;
    if (hasCandidateProvenance) {
      const provenance = normalizeToken(candidateProvenance[candidateKey], 48);
      if (!provenance || UNIFIED_EVENT_AMBIGUOUS_PROVENANCE.has(provenance)) {
        return {
          invalid: true,
          reasonCode: 'ambiguous_unified_semantic_signal_provenance',
          ambiguityFlags: [candidateKey]
        };
      }
      if (UNIFIED_EVENT_ROUTE_ONLY_PROVENANCE.has(provenance)) continue;
      if (!UNIFIED_EVENT_SAFE_PROVENANCE.has(provenance)) {
        return {
          invalid: true,
          reasonCode: 'ambiguous_unified_semantic_signal_provenance',
          ambiguityFlags: [candidateKey]
        };
      }
    }

    candidateSignals.push({
      capability,
      candidateKey,
      confidenceTier: toConfidenceTier(candidateValue.confidence, 'low')
    });
  }

  if (candidateSignals.length === 0) return null;

  const distinctCapabilities = Array.from(new Set(candidateSignals.map(signal => signal.capability)));
  if (distinctCapabilities.length !== 1) {
    return {
      invalid: true,
      reasonCode: 'ambiguous_unified_semantic_signal',
      ambiguityFlags: candidateSignals.map(signal => signal.capability)
    };
  }

  const bestSignal = candidateSignals.sort((left, right) => {
    const weight = { high: 3, medium: 2, low: 1, none: 0 };
    return (weight[right.confidenceTier] || 0) - (weight[left.confidenceTier] || 0);
  })[0];

  return {
    source: 'unified_semantic_event',
    capability: distinctCapabilities[0],
    confidenceTier: bestSignal.confidenceTier,
    evidenceHints: candidateSignals.map(signal => `candidate_${signal.candidateKey}`),
    reasonCodes: ['unified_event_semantic_candidate']
  };
}

function resolveSemanticCapabilitySummarySignal(semanticCapabilitySummary) {
  if (!isPlainObject(semanticCapabilitySummary)) return null;

  const validation = validateSemanticCapabilitySummary(semanticCapabilitySummary);
  if (!validation.ok || !validation.normalizedSummary) {
    return {
      invalid: true,
      reasonCode: 'invalid_semantic_capability_summary'
    };
  }

  const summary = validation.normalizedSummary;
  if (summary.decisionStatus !== 'validated') return null;
  if (summary.noWrite !== true || summary.noExecutor !== true || summary.noMutation !== true) {
    return {
      invalid: true,
      reasonCode: 'invalid_semantic_capability_summary'
    };
  }
  if (summary.capabilityToken === 'unknown_or_insufficient_signal') return null;

  const capability = normalizeProjectionCapability(summary.capabilityToken);
  if (!capability) {
    return {
      invalid: true,
      reasonCode: 'invalid_semantic_capability_summary'
    };
  }

  return {
    source: 'validated_semantic_capability_decision',
    capability,
    confidenceTier: toConfidenceTier(summary.confidenceBand, 'low'),
    evidenceHints: ['semantic_capability_summary_validated'],
    reasonCodes: ['semantic_capability_summary_validated']
  };
}

function collectSafeSignals(input) {
  const signals = [];
  const diagnostics = {
    invalidReasonCode: null,
    ambiguityFlags: []
  };

  const cortexDecisionSignal = resolveCortexDecisionSignal(input.cortexDecision);
  if (cortexDecisionSignal && cortexDecisionSignal.invalid) {
    diagnostics.invalidReasonCode = cortexDecisionSignal.reasonCode;
    return { signals, diagnostics };
  }
  if (cortexDecisionSignal) signals.push(cortexDecisionSignal);

  const cortexPolicySignal = resolveCortexPolicyValidationSignal(input.cortexPolicyValidation);
  if (cortexPolicySignal && cortexPolicySignal.invalid) {
    diagnostics.invalidReasonCode = cortexPolicySignal.reasonCode;
    return { signals, diagnostics };
  }
  if (cortexPolicySignal) signals.push(cortexPolicySignal);

  const semanticCapabilitySummarySignal = resolveSemanticCapabilitySummarySignal(
    input.semanticCapabilitySummary
  );
  if (semanticCapabilitySummarySignal && semanticCapabilitySummarySignal.invalid) {
    diagnostics.invalidReasonCode = semanticCapabilitySummarySignal.reasonCode;
    return { signals, diagnostics };
  }
  if (semanticCapabilitySummarySignal) signals.push(semanticCapabilitySummarySignal);

  const unifiedEventSignal = resolveUnifiedSemanticEventSignal(input.unifiedSemanticEvent);
  if (unifiedEventSignal && unifiedEventSignal.invalid) {
    diagnostics.invalidReasonCode = unifiedEventSignal.reasonCode;
    diagnostics.ambiguityFlags = unifiedEventSignal.ambiguityFlags || [];
    return { signals, diagnostics };
  }
  if (unifiedEventSignal) signals.push(unifiedEventSignal);

  return { signals, diagnostics };
}

function resolveProjectionSource(signals, routeMetadataPresent) {
  if (!signals.length) {
    return routeMetadataPresent ? 'legacy_route_metadata_only' : 'insufficient_signal';
  }
  if (signals.length > 1 || routeMetadataPresent) {
    return 'mixed_safe_sources';
  }
  return signals[0].source;
}

function resolveSemanticSignalSource(signals) {
  if (!signals.length) return 'none';
  if (signals.length > 1) return 'mixed_safe_sources';
  return signals[0].source;
}

function resolveProjectionStatus(signals) {
  if (!signals.length) return 'insufficient_signal';
  const agreeingSignals = signals.length > 1;
  const highConfidence = signals.some(signal => signal.confidenceTier === 'high');
  if (agreeingSignals || highConfidence) return 'strong';
  return 'advisory';
}

function resolveAgreedCapability(signals) {
  const distinctCapabilities = Array.from(new Set(signals.map(signal => signal.capability)));
  if (distinctCapabilities.length !== 1) {
    return null;
  }
  return distinctCapabilities[0];
}

function resolveConfidenceTier(signals) {
  const weight = { high: 3, medium: 2, low: 1, none: 0 };
  return signals.reduce((best, signal) => {
    return (weight[signal.confidenceTier] || 0) > (weight[best] || 0)
      ? signal.confidenceTier
      : best;
  }, 'none');
}

function buildProjectionFromSignals(input, signals) {
  const routeMetadataPresent = hasLegacyRouteMetadata(input);
  const capability = resolveAgreedCapability(signals);
  if (!capability) {
    return buildFailClosedProjection(input, 'ambiguous_safe_semantic_signal', {
      ambiguityFlags: signals.map(signal => signal.capability)
    });
  }

  const evidenceHints = buildRouteEvidenceHints(input).concat(buildContextEvidenceHints(input));
  const reasonCodes = [];
  for (const signal of signals) {
    for (const code of signal.reasonCodes || []) {
      pushUnique(reasonCodes, normalizeToken(code, 48));
    }
    for (const hint of signal.evidenceHints || []) {
      pushUnique(evidenceHints, normalizeToken(hint, 48));
    }
  }
  if (routeMetadataPresent) {
    pushUnique(reasonCodes, 'route_metadata_provenance_only');
  }
  if (signals.length > 1) {
    pushUnique(reasonCodes, 'agreeing_safe_sources');
  }

  const projection = buildBaseProjection({
    projectionStatus: resolveProjectionStatus(signals),
    capability,
    confidenceTier: resolveConfidenceTier(signals),
    projectionSource: resolveProjectionSource(signals, routeMetadataPresent),
    evidenceSources: buildEvidenceSources(input),
    semanticSignalSource: resolveSemanticSignalSource(signals),
    metadataOnly: false,
    diagnostics: {
      reasonCodes,
      evidenceHints,
      ambiguityFlags: []
    }
  });

  const validation = validateCortexCapabilityProjection(projection);
  if (!validation.ok) {
    return buildFailClosedProjection(input, 'projection_validation_fail_closed');
  }
  return validation.normalizedProjection;
}

function buildCortexCapabilityProjection(input, options) {
  const src = isPlainObject(input) ? input : {};
  const opts = isPlainObject(options) ? options : {};
  const strict = opts.strict === true || src.strict === true;

  try {
    if (strict && !isPlainObject(input)) {
      throw new TypeError('projection input must be an object in strict mode');
    }
    const signalResult = collectSafeSignals(src);
    if (signalResult.diagnostics.invalidReasonCode) {
      if (strict) {
        throw new Error(signalResult.diagnostics.invalidReasonCode);
      }
      return buildFailClosedProjection(src, signalResult.diagnostics.invalidReasonCode, {
        ambiguityFlags: signalResult.diagnostics.ambiguityFlags
      });
    }
    if (!signalResult.signals.length) {
      return buildInsufficientSignalProjection(src, hasLegacyRouteMetadata(src)
        ? 'legacy_route_metadata_only'
        : 'insufficient_signal');
    }
    return buildProjectionFromSignals(src, signalResult.signals);
  } catch (err) {
    if (strict) throw err;
    return buildFailClosedProjection(src, 'projection_builder_exception');
  }
}

module.exports = {
  createCortexCapabilityProjection,
  validateCortexCapabilityProjection,
  buildCortexCapabilityProjection
};
