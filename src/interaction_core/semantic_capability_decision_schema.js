'use strict';

const SCHEMA_VERSION = 'semantic_capability_decision.v1';
const INPUT_SCHEMA_VERSION = 'semantic_capability_input.v1';

const CAPABILITIES = Object.freeze([
  'no_write_conversation_support',
  'meal_lifecycle',
  'meal_pending_reply',
  'report_generation',
  'photo_pending_or_correction',
  'safety_boundary',
  'access_gate',
  'memory_candidate_no_write',
  'unknown_or_unclear_safe_fallback'
]);

const DELEGATE_TARGETS = Object.freeze([
  'conversation_support',
  'meal_lifecycle',
  'pending_action_executor',
  'reporting',
  'photo_pending',
  'safety',
  'access',
  'memory_review',
  'legacy_context_preserve',
  'unknown'
]);

const WRITE_RISKS = Object.freeze([
  'no_write',
  'pending_only',
  'confirm_then_deterministic_write',
  'deterministic_write_candidate',
  'unclear'
]);

const MODALITY_INTERPRETATIONS = Object.freeze([
  'text_native',
  'voice_transcript_treated_as_text',
  'image_analysis_semantic',
  'mixed_input',
  'unclear'
]);

const CLARIFY_QUESTION_TYPES = Object.freeze([
  'none',
  'quantity',
  'meal_identity',
  'report_scope',
  'correction_target',
  'transcript_unclear',
  'generic_safe_clarify'
]);

// UX-A2S: bounded safety-boundary enum. medical_general / crisis / disordered_eating were added as
// constrained semantic values so deterministic code can read back a validated class instead of
// inferring urgency or eating-disorder context from raw text, phrases, keywords, or regex. The
// enum is only widened (every prior value stays valid); these are not free-form medical categories.
const SAFETY_BOUNDARIES = Object.freeze([
  'normal',
  'medical_urgency',
  'medical_general',
  'self_harm',
  'crisis',
  'disordered_eating',
  'access_boundary',
  'unknown'
]);

// RP-15B: structured daily/weekly report target. Modeled as a constrained semantic enum so
// deterministic code can read back a validated token instead of inferring target from raw text,
// phrases, keywords, regex, or fallback route metadata. 'unknown' is the safe default.
const REPORT_TARGETS = Object.freeze([
  'daily',
  'weekly',
  'unknown'
]);

const REPORT_CONTRACT_OBJECT_KEYS = Object.freeze([
  'reportTargetEvidence',
  'requestedPeriod',
  'reportIntentEvidence',
  'reportCandidateEvidence',
  'rp13PromotionEligibility',
  'rendererPeriodSource',
  'reportFinalizationSafety',
  'traceReportContractSummary'
]);

const REPORT_CONTRACT_TARGET_KINDS = Object.freeze([
  'daily',
  'weekly',
  'unknown',
  'none'
]);

const REPORT_CONTRACT_PERIOD_KINDS = Object.freeze([
  'current_day',
  'current_week',
  'specific_day',
  'specific_week',
  'date_range',
  'unknown',
  'none'
]);

const REPORT_CONTRACT_TARGET_VALIDATION_STATUSES = Object.freeze([
  'validated',
  'missing',
  'ambiguous',
  'unsupported',
  'unsafe',
  'insufficient',
  'raw_signal_only',
  'negated'
]);

const REPORT_CONTRACT_PROVENANCE_TIERS = Object.freeze([
  'coherent_semantic_request',
  'semantic_with_weak_signal',
  'raw_signal',
  'route_only',
  'unknown'
]);

const REPORT_CONTRACT_PERIOD_BINDING_STATUSES = Object.freeze([
  'bound',
  'current_explicit',
  'absent',
  'ambiguous',
  'invalid',
  'unsafe'
]);

const REPORT_CONTRACT_PERIOD_PROVENANCES = Object.freeze([
  'semantic_bound',
  'semantic_explicit_current',
  'deterministic_validated',
  'unknown'
]);

const REPORT_CONTRACT_INTENT_STRENGTHS = Object.freeze([
  'strong_coherent_report_intent',
  'weak_raw_signal',
  'ambiguous_mixed_signal',
  'negated_non_report',
  'support_or_recommendation',
  'unknown'
]);

const REPORT_CONTRACT_NEGATIVE_INTENT_MARKERS = Object.freeze([
  'explicit_non_report',
  'report_declined',
  'general_request_preferred',
  'none'
]);

const REPORT_CONTRACT_COHERENCE_STATUSES = Object.freeze([
  'coherent',
  'low_coherence',
  'incoherent',
  'unknown'
]);

const REPORT_CONTRACT_SEMANTIC_WARNINGS = Object.freeze([
  'raw_token_soup',
  'mixed_signal',
  'low_confidence_period',
  'negation_present',
  'route_only_signal'
]);

const REPORT_CONTRACT_CANDIDATE_KINDS = Object.freeze([
  'validated',
  'suppressed',
  'none'
]);

const REPORT_CONTRACT_CANDIDATE_SUMMARIES = Object.freeze([
  'report',
  'weekly_report',
  'none'
]);

const REPORT_CONTRACT_CANDIDATE_VALIDATION_STATUSES = Object.freeze([
  'valid',
  'suppressed',
  'missing_period',
  'weak_intent',
  'raw_signal_only',
  'negated',
  'unsafe',
  'invalid'
]);

const REPORT_CONTRACT_DATA_AVAILABILITY_STATUSES = Object.freeze([
  'available',
  'none',
  'insufficient',
  'outside_requested_period',
  'unsupported_target',
  'renderer_unavailable',
  'no_valid_report',
  'not_applicable'
]);

const REPORT_CONTRACT_RENDERER_SOURCE_STATUSES = Object.freeze([
  'safe',
  'missing',
  'unsafe'
]);

const REPORT_CONTRACT_RENDERER_PROVENANCES = Object.freeze([
  'derived_from_requested_period',
  'explicit_current',
  'none'
]);

const REPORT_CONTRACT_FINALIZATION_STATUSES = Object.freeze([
  'may_finalize',
  'defer',
  'non_report_suppressed',
  'unsafe'
]);

const REPORT_CONTRACT_FINALIZATION_CLASSES = Object.freeze([
  'report_no_data',
  'report_target_clarification',
  'non_report_clarification',
  'none'
]);

const REPORT_CONTRACT_REASON_CODES = Object.freeze([
  'none',
  'eligible',
  'target_invalid',
  'period_unbound',
  'intent_weak',
  'raw_signal_only',
  'explicit_non_report',
  'route_only',
  'renderer_period_unsafe',
  'renderer_period_missing',
  'renderer_period_contradiction',
  'no_data',
  'unsafe',
  'missing_period',
  'weak_intent',
  'negated',
  'invalid',
  'missing_target',
  'ambiguous_target',
  'unsupported_target',
  'unsafe_target',
  'period_anchor_absent',
  'current_period_not_explicit',
  'period_invalid',
  'period_absent',
  'period_ambiguous',
  'data_missing',
  'non_report_suppressed',
  'usfg_blocked',
  'not_applicable'
]);

const REPORT_CONTRACT_FINAL_OWNERS = Object.freeze([
  'report_promotion_delegation',
  'semantic_finalization_gate',
  'deterministic_report_authority_fail_closed',
  'deterministic_report_authority_not_applicable',
  'cortex_top_level_no_write',
  'fallback',
  'none',
  'unknown'
]);

const REPORT_CONTRACT_FINAL_ROUTES = Object.freeze([
  'report',
  'weekly_report',
  'report_no_data',
  'report_target_clarification',
  'non_report_clarification',
  'cortex_top_level_no_write',
  'fallback',
  'no_report',
  'none',
  'unknown'
]);

const REPORT_CONTRACT_MUTATION_KINDS = Object.freeze([
  'none',
  'report',
  'meal',
  'weight',
  'activity',
  'sleep',
  'profile',
  'pending',
  'auth',
  'media',
  'unknown'
]);

const REPORT_CONTRACT_ENUMS = Object.freeze({
  objectKey: REPORT_CONTRACT_OBJECT_KEYS.slice(),
  targetKind: REPORT_CONTRACT_TARGET_KINDS.slice(),
  periodKind: REPORT_CONTRACT_PERIOD_KINDS.slice(),
  reportTargetValidationStatus: REPORT_CONTRACT_TARGET_VALIDATION_STATUSES.slice(),
  reportCandidateProvenanceTier: REPORT_CONTRACT_PROVENANCE_TIERS.slice(),
  periodBindingStatus: REPORT_CONTRACT_PERIOD_BINDING_STATUSES.slice(),
  periodProvenance: REPORT_CONTRACT_PERIOD_PROVENANCES.slice(),
  targetIntentStrength: REPORT_CONTRACT_INTENT_STRENGTHS.slice(),
  negativeIntentMarker: REPORT_CONTRACT_NEGATIVE_INTENT_MARKERS.slice(),
  coherenceStatus: REPORT_CONTRACT_COHERENCE_STATUSES.slice(),
  semanticProjectionWarning: REPORT_CONTRACT_SEMANTIC_WARNINGS.slice(),
  candidateKind: REPORT_CONTRACT_CANDIDATE_KINDS.slice(),
  candidateSummary: REPORT_CONTRACT_CANDIDATE_SUMMARIES.slice(),
  candidateValidationStatus: REPORT_CONTRACT_CANDIDATE_VALIDATION_STATUSES.slice(),
  dataAvailabilityStatus: REPORT_CONTRACT_DATA_AVAILABILITY_STATUSES.slice(),
  rendererPeriodSourceStatus: REPORT_CONTRACT_RENDERER_SOURCE_STATUSES.slice(),
  rendererPeriodSourceProvenance: REPORT_CONTRACT_RENDERER_PROVENANCES.slice(),
  reportFinalizationSafetyStatus: REPORT_CONTRACT_FINALIZATION_STATUSES.slice(),
  allowedFinalizationClass: REPORT_CONTRACT_FINALIZATION_CLASSES.slice(),
  reasonCode: REPORT_CONTRACT_REASON_CODES.slice(),
  finalOwner: REPORT_CONTRACT_FINAL_OWNERS.slice(),
  finalRoute: REPORT_CONTRACT_FINAL_ROUTES.slice(),
  mutationKind: REPORT_CONTRACT_MUTATION_KINDS.slice()
});

const REQUIRED_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'capability',
  'capabilityConfidence',
  'userIntentSummary',
  'modalityInterpretation',
  'delegateTarget',
  'writeRisk',
  'requiresConfirmation',
  'deterministicAuthorityRequired',
  'shouldAskClarifyingQuestion',
  'clarifyQuestionType',
  'safetyBoundary',
  'memoryCandidate',
  'noWrite',
  'reasonCodes',
  'uncertainty'
]);

// reportTarget is ALLOWED but NOT REQUIRED: existing hand-built decision fixtures (e.g. the
// cortex capability projection guard) validate raw 16-key decisions directly and must keep passing.
// The factory always populates it ('unknown' default), so runtime decisions always carry it.
// reportContractEvidence is also allowed but not required. The factory preserves it only when
// supplied; it never synthesizes current-period or report-contract evidence for legacy decisions.
const ALLOWED_TOP_LEVEL_KEYS = Object.freeze(REQUIRED_TOP_LEVEL_KEYS.concat([
  'reportTarget',
  'reportContractEvidence'
]));

const FORBIDDEN_OUTPUT_KEYS = Object.freeze([
  'responseText',
  'rawPayload',
  'providerUserId',
  'wa_id',
  'pendingOps',
  'stateOps',
  'writeNow',
  'writeAllowed',
  'reportBody',
  'accessGrantMutation',
  'mediaManifestMutation'
]);

const ENUMS = Object.freeze({
  capability: CAPABILITIES.slice(),
  delegateTarget: DELEGATE_TARGETS.slice(),
  writeRisk: WRITE_RISKS.slice(),
  modalityInterpretation: MODALITY_INTERPRETATIONS.slice(),
  clarifyQuestionType: CLARIFY_QUESTION_TYPES.slice(),
  safetyBoundary: SAFETY_BOUNDARIES.slice(),
  reportTarget: REPORT_TARGETS.slice(),
  reportContractEvidence: REPORT_CONTRACT_ENUMS
});

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 180);
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 48);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  return fallback === true;
}

function normalizeConfidence(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function normalizeEnum(value, allowed, fallback) {
  const token = normalizeToken(value, 64);
  return token && allowed.includes(token) ? token : fallback;
}

function normalizeReasonCodes(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const token = normalizeToken(item, 40);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function createSemanticCapabilityDecision(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  const decision = {
    schemaVersion: SCHEMA_VERSION,
    capability: normalizeEnum(src.capability, CAPABILITIES, 'unknown_or_unclear_safe_fallback'),
    capabilityConfidence: normalizeConfidence(src.capabilityConfidence, 0.12),
    userIntentSummary: normalizeText(src.userIntentSummary, 180) || 'safe_fallback',
    modalityInterpretation: normalizeEnum(src.modalityInterpretation, MODALITY_INTERPRETATIONS, 'unclear'),
    delegateTarget: normalizeEnum(src.delegateTarget, DELEGATE_TARGETS, 'unknown'),
    writeRisk: normalizeEnum(src.writeRisk, WRITE_RISKS, 'unclear'),
    requiresConfirmation: normalizeBoolean(src.requiresConfirmation, false),
    deterministicAuthorityRequired: normalizeBoolean(src.deterministicAuthorityRequired, true),
    shouldAskClarifyingQuestion: normalizeBoolean(src.shouldAskClarifyingQuestion, false),
    clarifyQuestionType: normalizeEnum(src.clarifyQuestionType, CLARIFY_QUESTION_TYPES, 'none'),
    safetyBoundary: normalizeEnum(src.safetyBoundary, SAFETY_BOUNDARIES, 'unknown'),
    memoryCandidate: normalizeBoolean(src.memoryCandidate, false),
    noWrite: normalizeBoolean(src.noWrite, true),
    reasonCodes: normalizeReasonCodes(src.reasonCodes),
    uncertainty: normalizeText(src.uncertainty, 180) || 'safe_fallback',
    reportTarget: normalizeEnum(src.reportTarget, REPORT_TARGETS, 'unknown')
  };
  if (Object.prototype.hasOwnProperty.call(src, 'reportContractEvidence')) {
    decision.reportContractEvidence = cloneJson(src.reportContractEvidence);
  }
  return decision;
}

function enumSchema(values) {
  return { type: 'string', enum: values.slice() };
}

function confidenceSchema() {
  return { type: 'number', minimum: 0, maximum: 1 };
}

function booleanSchema() {
  return { type: 'boolean' };
}

function nullableIsoDateSchema() {
  return {
    type: 'string',
    nullable: true,
    pattern: '^\\d{4}-\\d{2}-\\d{2}$'
  };
}

function enumArraySchema(values) {
  return {
    type: 'array',
    maxItems: 8,
    items: enumSchema(values)
  };
}

function closedObjectSchema(properties) {
  return {
    type: 'object',
    additionalProperties: false,
    properties
  };
}

function buildReportContractEvidenceJsonSchema() {
  const reason = enumSchema(REPORT_CONTRACT_REASON_CODES);
  const blockers = enumArraySchema(REPORT_CONTRACT_REASON_CODES);
  const periodKind = enumSchema(REPORT_CONTRACT_PERIOD_KINDS);
  const periodBindingStatus = enumSchema(REPORT_CONTRACT_PERIOD_BINDING_STATUSES);
  const targetIntentStrength = enumSchema(REPORT_CONTRACT_INTENT_STRENGTHS);
  const negativeIntentMarker = enumSchema(REPORT_CONTRACT_NEGATIVE_INTENT_MARKERS);
  const targetValidationStatus = enumSchema(REPORT_CONTRACT_TARGET_VALIDATION_STATUSES);
  const provenanceTier = enumSchema(REPORT_CONTRACT_PROVENANCE_TIERS);
  const rendererStatus = enumSchema(REPORT_CONTRACT_RENDERER_SOURCE_STATUSES);

  return closedObjectSchema({
    reportTargetEvidence: closedObjectSchema({
      targetKind: enumSchema(REPORT_CONTRACT_TARGET_KINDS),
      reportTargetValidationStatus: targetValidationStatus,
      reportCandidateProvenanceTier: provenanceTier,
      confidence: confidenceSchema(),
      unsafeReason: reason
    }),
    requestedPeriod: closedObjectSchema({
      kind: periodKind,
      startDate: nullableIsoDateSchema(),
      endDate: nullableIsoDateSchema(),
      anchorDate: nullableIsoDateSchema(),
      calendarSystem: enumSchema(['gregorian']),
      timezone: enumSchema(['Europe/Istanbul']),
      isCurrentPeriodExplicit: booleanSchema(),
      periodAnchorAbsent: booleanSchema(),
      periodBindingStatus,
      provenance: enumSchema(REPORT_CONTRACT_PERIOD_PROVENANCES),
      confidence: confidenceSchema(),
      unsafeReason: reason
    }),
    reportIntentEvidence: closedObjectSchema({
      targetIntentStrength,
      rawSignalOnly: booleanSchema(),
      reportLikeTokenSignalPresent: booleanSchema(),
      explicitNonReport: booleanSchema(),
      negativeIntentMarker,
      coherenceStatus: enumSchema(REPORT_CONTRACT_COHERENCE_STATUSES),
      semanticProjectionConfidence: confidenceSchema(),
      semanticProjectionWarnings: enumArraySchema(REPORT_CONTRACT_SEMANTIC_WARNINGS)
    }),
    reportCandidateEvidence: closedObjectSchema({
      candidateKind: enumSchema(REPORT_CONTRACT_CANDIDATE_KINDS),
      candidateSummary: enumSchema(REPORT_CONTRACT_CANDIDATE_SUMMARIES),
      targetKind: enumSchema(REPORT_CONTRACT_TARGET_KINDS),
      requestedPeriodStatus: periodBindingStatus,
      intentStrength: targetIntentStrength,
      provenanceTier,
      targetValidationStatus,
      candidateValidationStatus: enumSchema(REPORT_CONTRACT_CANDIDATE_VALIDATION_STATUSES),
      candidateSuppressed: booleanSchema(),
      suppressionReason: reason
    }),
    rp13PromotionEligibility: closedObjectSchema({
      eligible: booleanSchema(),
      reason: reason,
      targetValidationStatus,
      periodBindingStatus,
      intentStrength: targetIntentStrength,
      rawSignalOnly: booleanSchema(),
      explicitNonReport: booleanSchema(),
      dataAvailabilityStatus: enumSchema(REPORT_CONTRACT_DATA_AVAILABILITY_STATUSES),
      rendererPeriodSourceStatus: rendererStatus,
      promotionBlockers: blockers
    }),
    rendererPeriodSource: closedObjectSchema({
      kind: periodKind,
      startDate: nullableIsoDateSchema(),
      endDate: nullableIsoDateSchema(),
      provenance: enumSchema(REPORT_CONTRACT_RENDERER_PROVENANCES),
      safetyStatus: rendererStatus,
      currentPeriodExplicit: booleanSchema(),
      derivedFromRequestedPeriod: booleanSchema()
    }),
    reportFinalizationSafety: closedObjectSchema({
      status: enumSchema(REPORT_CONTRACT_FINALIZATION_STATUSES),
      allowedFinalizationClass: enumSchema(REPORT_CONTRACT_FINALIZATION_CLASSES),
      reason: reason,
      noDataAllowed: booleanSchema(),
      clarificationAllowed: booleanSchema(),
      nonReportSuppressed: booleanSchema(),
      usfgMayApply: booleanSchema(),
      usfgMustNotApplyReason: reason
    }),
    traceReportContractSummary: closedObjectSchema({
      requestedPeriodKind: periodKind,
      requestedPeriodStart: nullableIsoDateSchema(),
      requestedPeriodEnd: nullableIsoDateSchema(),
      periodBindingStatus,
      isCurrentPeriodExplicit: booleanSchema(),
      targetIntentStrength,
      rawSignalOnly: booleanSchema(),
      explicitNonReport: booleanSchema(),
      negativeIntentMarker,
      reportTargetValidationStatus: targetValidationStatus,
      reportCandidateProvenanceTier: provenanceTier,
      rp13Eligible: booleanSchema(),
      promotionBlockers: blockers,
      rendererPeriodSourceKind: periodKind,
      rendererPeriodSourceStatus: rendererStatus,
      reportFinalizationSafetyStatus: enumSchema(REPORT_CONTRACT_FINALIZATION_STATUSES),
      finalOwner: enumSchema(REPORT_CONTRACT_FINAL_OWNERS),
      finalRoute: enumSchema(REPORT_CONTRACT_FINAL_ROUTES),
      canonicalMutationKind: enumSchema(REPORT_CONTRACT_MUTATION_KINDS),
      pendingMutationKind: enumSchema(REPORT_CONTRACT_MUTATION_KINDS),
      reportOutputProduced: booleanSchema(),
      fabricatedReport: booleanSchema()
    })
  });
}

function buildSemanticCapabilityDecisionJsonSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: REQUIRED_TOP_LEVEL_KEYS.slice(),
    properties: {
      schemaVersion: { type: 'string', enum: [SCHEMA_VERSION] },
      capability: { type: 'string', enum: CAPABILITIES.slice() },
      capabilityConfidence: { type: 'number', minimum: 0, maximum: 1 },
      userIntentSummary: { type: 'string', maxLength: 180 },
      modalityInterpretation: { type: 'string', enum: MODALITY_INTERPRETATIONS.slice() },
      delegateTarget: { type: 'string', enum: DELEGATE_TARGETS.slice() },
      writeRisk: { type: 'string', enum: WRITE_RISKS.slice() },
      requiresConfirmation: { type: 'boolean' },
      deterministicAuthorityRequired: { type: 'boolean' },
      shouldAskClarifyingQuestion: { type: 'boolean' },
      clarifyQuestionType: { type: 'string', enum: CLARIFY_QUESTION_TYPES.slice() },
      safetyBoundary: { type: 'string', enum: SAFETY_BOUNDARIES.slice() },
      memoryCandidate: { type: 'boolean' },
      noWrite: { type: 'boolean' },
      reasonCodes: {
        type: 'array',
        maxItems: 8,
        items: {
          type: 'string',
          maxLength: 40
        }
      },
      uncertainty: { type: 'string', maxLength: 180 },
      reportTarget: { type: 'string', enum: REPORT_TARGETS.slice() },
      reportContractEvidence: buildReportContractEvidenceJsonSchema()
    }
  };
}

module.exports = {
  SCHEMA_VERSION,
  INPUT_SCHEMA_VERSION,
  CAPABILITIES,
  DELEGATE_TARGETS,
  WRITE_RISKS,
  MODALITY_INTERPRETATIONS,
  CLARIFY_QUESTION_TYPES,
  SAFETY_BOUNDARIES,
  REPORT_TARGETS,
  REPORT_CONTRACT_OBJECT_KEYS,
  REPORT_CONTRACT_ENUMS,
  REQUIRED_TOP_LEVEL_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  FORBIDDEN_OUTPUT_KEYS,
  ENUMS,
  createSemanticCapabilityDecision,
  buildSemanticCapabilityDecisionJsonSchema
};
