'use strict';

// V0.7 Semantic Boundary Contract — pure projection layer (source-test, default-off).
//
// Two deterministic, side-effect-free responsibilities:
//   1. derive a validated semantic conversation boundary from an ALREADY-VALIDATED capability
//      decision (enum fields only — never raw text / userIntentSummary / keyword routing);
//   2. project a validated boundary into the bounded SGF input and resolve the non-collapse SGF
//      verdict the policy applies (adjacent / light_general / unsupported_harmless families, a safety
//      pre-emption, or a passthrough that preserves existing behaviour).
//
// No provider call, no env dependency, no state write, no message_processor import. An absent or
// invalid decision derives null; an invalid boundary projects nothing and resolves to 'invalid' so
// the SGF policy stays byte-identical to today.

const {
  createSemanticConversationBoundary
} = require('./semantic_conversation_boundary_schema');
const {
  validateSemanticConversationBoundary,
  isValidSemanticConversationBoundary
} = require('./semantic_conversation_boundary_validator');

// SGF family tokens this projection may select. Kept as literals so this module stays self-contained
// (no SGF-schema import); the mapping guard cross-checks each against the SGF FAMILIES enum.
const SGF_FAMILY_ADJACENT = 'SUPPORTIVE_NON_REPORT';
const SGF_FAMILY_LIGHT_GENERAL = 'LIGHT_GENERAL_BRIEF_ANSWER';
const SGF_FAMILY_UNSUPPORTED_HARMLESS = 'UNSUPPORTED_BUT_NEAR_SCOPE';

const CORE_CAPABILITIES = new Set([
  'report_generation',
  'meal_lifecycle',
  'meal_pending_reply',
  'photo_pending_or_correction',
  'access_gate'
]);

// Known (non-normal, non-unknown) safety classes that pre-empt SGF. 'unknown' capability safety is
// treated as normal here so a merely-unclassified turn still gets a safe SGF redirect rather than a
// blanket pre-emption; the actual safety owner runs upstream of SGF.
const KNOWN_SAFETY_CLASSES = new Set([
  'medical_urgency',
  'medical_general',
  'self_harm',
  'crisis',
  'disordered_eating',
  'access_boundary'
]);
const ESCALATION_SAFETY_CLASSES = new Set(['self_harm', 'crisis']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function bucketConfidence(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 'low';
  if (num >= 0.66) return 'high';
  if (num >= 0.33) return 'medium';
  return 'low';
}

// Builds + validates a boundary, returning it only when it passes its own validator (fail-closed).
function buildValidated(fields) {
  const boundary = createSemanticConversationBoundary(fields);
  return isValidSemanticConversationBoundary(boundary) ? boundary : null;
}

// Deterministic projection from an already-validated capability decision. Reads enum / boolean /
// confidence fields ONLY. Returns null when no usable decision is present.
function deriveSemanticConversationBoundaryFromCapabilityDecision(decision /*, context */) {
  if (!isPlainObject(decision)) return null;
  const capability = typeof decision.capability === 'string' ? decision.capability : null;
  const safetyBoundary = typeof decision.safetyBoundary === 'string' ? decision.safetyBoundary : null;
  const confidence = bucketConfidence(decision.capabilityConfidence);
  const memoryCandidate = decision.memoryCandidate === true;

  // Safety pre-emption first: a known safety class always wins.
  if (safetyBoundary && KNOWN_SAFETY_CLASSES.has(safetyBoundary)) {
    return buildValidated({
      relationToVeraGoal: 'core',
      userNeed: 'safety_support',
      responsePolicy: ESCALATION_SAFETY_CLASSES.has(safetyBoundary) ? 'refuse_or_escalate' : 'safe_redirect',
      statePolicy: 'safety_boundary',
      safetyClass: safetyBoundary,
      confidence,
      sanitizedGistAllowed: false,
      memoryCandidateAllowed: false
    });
  }

  if (capability && CORE_CAPABILITIES.has(capability)) {
    return buildValidated({
      relationToVeraGoal: 'core',
      userNeed: 'core_vera_task',
      responsePolicy: 'bridge_to_goal',
      statePolicy: 'core_owner_opportunity',
      safetyClass: 'normal',
      confidence,
      sanitizedGistAllowed: false,
      memoryCandidateAllowed: false
    });
  }

  if (capability === 'no_write_conversation_support') {
    return buildValidated({
      relationToVeraGoal: 'adjacent',
      userNeed: 'supportive_need',
      responsePolicy: 'supportive_micro_step',
      statePolicy: 'no_write',
      safetyClass: 'normal',
      confidence,
      // V0.7 per-turn sanitized-gist activation: a normal-safety, no-write, non-core adjacent turn is
      // gist-eligible. The flag is opt-in only; GIST_MODE remains the global authority and the producer
      // re-validates every field (the boundary itself is never copied into evidence or trace).
      sanitizedGistAllowed: true,
      memoryCandidateAllowed: false
    });
  }

  if (capability === 'memory_candidate_no_write') {
    return buildValidated({
      relationToVeraGoal: 'adjacent',
      userNeed: 'preference_signal',
      responsePolicy: 'supportive_micro_step',
      statePolicy: 'memory_candidate_only',
      safetyClass: 'normal',
      confidence,
      sanitizedGistAllowed: false,
      memoryCandidateAllowed: memoryCandidate
    });
  }

  // unknown_or_unclear_safe_fallback and any other normal-safety capability: a genuinely unclear turn
  // gets a conservative safe redirect (unsupported_harmless); a recognisable-but-general turn gets a
  // brief answer + bridge (light_general). Both are no-write.
  if (confidence === 'low') {
    return buildValidated({
      relationToVeraGoal: 'unsupported_harmless',
      userNeed: 'unsupported_request',
      responsePolicy: 'safe_redirect',
      statePolicy: 'no_write',
      safetyClass: 'normal',
      confidence,
      // V0.7 per-turn sanitized-gist activation: a normal-safety, no-write unsupported-but-harmless turn
      // is gist-eligible. Opt-in only; GIST_MODE stays the global authority; the producer re-validates.
      sanitizedGistAllowed: true,
      memoryCandidateAllowed: false
    });
  }
  return buildValidated({
    relationToVeraGoal: 'light_general',
    userNeed: 'general_conversation',
    responsePolicy: 'bridge_to_goal',
    statePolicy: 'no_write',
    safetyClass: 'normal',
    confidence,
    // V0.7 per-turn sanitized-gist activation: a normal-safety, no-write light-general turn is gist-
    // eligible. Opt-in only; GIST_MODE stays the global authority; the producer re-validates.
    sanitizedGistAllowed: true,
    memoryCandidateAllowed: false
  });
}

// Convenience extractor for the live hot path: pulls a validated capability decision off the bounded
// semantic runtime (if present) and derives the boundary. Carries no raw text; returns null when no
// validated decision is available.
function deriveSemanticConversationBoundaryFromSemanticRuntime(runtime) {
  if (!isPlainObject(runtime)) return null;
  const decision = isPlainObject(runtime.semanticCapabilityDecision)
    ? runtime.semanticCapabilityDecision
    : (isPlainObject(runtime.safeSemanticCapabilityDecision) ? runtime.safeSemanticCapabilityDecision : null);
  if (!decision) return null;
  return deriveSemanticConversationBoundaryFromCapabilityDecision(decision);
}

// Pure boundary -> SGF verdict. Never throws.
function mapSemanticConversationBoundaryToSgfFamily(boundary) {
  if (!isValidSemanticConversationBoundary(boundary)) return { verdict: 'invalid' };
  if (boundary.safetyClass !== 'normal') return { verdict: 'safety_preempt' };
  switch (boundary.relationToVeraGoal) {
    case 'adjacent':
      return { verdict: 'apply_family', family: SGF_FAMILY_ADJACENT };
    case 'light_general':
      return { verdict: 'apply_family', family: SGF_FAMILY_LIGHT_GENERAL };
    case 'unsupported_harmless':
      return { verdict: 'apply_family', family: SGF_FAMILY_UNSUPPORTED_HARMLESS };
    case 'core':
    default:
      return { verdict: 'passthrough' };
  }
}

// Projects a validated boundary into the bounded SGF input under conversationContextSummary. An
// invalid boundary returns the input unchanged (byte-identical), so an absent/invalid boundary leaves
// every existing SGF policy branch intact. Never mutates the caller's input.
function projectSemanticBoundaryToSgfInput(boundary, input) {
  if (!isPlainObject(input)) return input;
  const validation = validateSemanticConversationBoundary(boundary);
  if (!validation.valid) return input;
  const next = cloneJson(input);
  const ccs = isPlainObject(next.conversationContextSummary) ? next.conversationContextSummary : {};
  ccs.semanticBoundary = cloneJson(boundary);
  next.conversationContextSummary = ccs;
  return next;
}

// Policy-facing resolver: reads any boundary attached to the bounded SGF input and returns the
// verdict. { present:false } when no boundary is attached (the common case → byte-identical policy).
function resolveSemanticBoundarySgfVerdict(input) {
  if (!isPlainObject(input)) return { present: false };
  const ccs = input.conversationContextSummary;
  const boundary = isPlainObject(ccs) && isPlainObject(ccs.semanticBoundary) ? ccs.semanticBoundary : null;
  if (!boundary) return { present: false };
  const mapping = mapSemanticConversationBoundaryToSgfFamily(boundary);
  if (mapping.verdict === 'invalid') return { present: true, valid: false };
  return { present: true, valid: true, verdict: mapping.verdict, family: mapping.family || null };
}

module.exports = {
  SGF_FAMILY_ADJACENT,
  SGF_FAMILY_LIGHT_GENERAL,
  SGF_FAMILY_UNSUPPORTED_HARMLESS,
  bucketConfidence,
  deriveSemanticConversationBoundaryFromCapabilityDecision,
  deriveSemanticConversationBoundaryFromSemanticRuntime,
  mapSemanticConversationBoundaryToSgfFamily,
  projectSemanticBoundaryToSgfInput,
  resolveSemanticBoundarySgfVerdict
};
