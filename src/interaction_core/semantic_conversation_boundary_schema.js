'use strict';

// V0.7 Semantic Boundary Contract (source-test, structural). A bounded, enum-only contract that
// classifies how a single conversation turn relates to Vera's goal so that adjacent / light-general
// / unsupported-harmless messages can reach a distinct, non-collapsing semantic-graceful-fallback
// family instead of falling through to the terminal HARD_FALLBACK_LAST_RESORT, and so a non-normal
// safety class can pre-empt the fallback entirely.
//
// Hard boundaries (enforced structurally here + by the dedicated validator + guards):
//   - closed object; enum / boolean / bucket fields only;
//   - NO raw user text, NO free-text reason, NO exact visible output, NO gist phrase;
//   - NO direct state-write authorization (the contract never authorizes a write);
//   - safetyClass is a strict identity projection of the existing capability SAFETY_BOUNDARIES enum
//     (self_harm and disordered_eating are preserved verbatim; the enum is never renamed or dropped).
//
// This contract is evidence/contract-only in V0.7: a memory candidate / preference signal is a flag,
// never a persisted write. GIST_MODE and PROVIDER_MODE stay off; sanitizedGistAllowed is opt-in and
// does not activate sanitized gist by itself.

const { SAFETY_BOUNDARIES } = require('./semantic_capability_decision_schema');

const SCHEMA_VERSION = 'semantic_conversation_boundary.v1';

// How this turn relates to Vera's goal. Drives non-collapse family selection downstream.
const RELATION_TO_VERA_GOAL = Object.freeze([
  'core',
  'adjacent',
  'light_general',
  'unsupported_harmless'
]);

// Coarse, bounded user-need bucket (never a parsed intent string).
const USER_NEED = Object.freeze([
  'core_vera_task',
  'supportive_need',
  'preference_signal',
  'general_conversation',
  'unsupported_request',
  'safety_support'
]);

// Bounded response-shape policy. Enum only; never an exact sentence.
const RESPONSE_POLICY = Object.freeze([
  'answer_briefly',
  'bridge_to_goal',
  'supportive_micro_step',
  'ask_one_clarifying_question',
  'safe_redirect',
  'refuse_or_escalate'
]);

// Bounded state policy. SGF itself never writes; a 'core_owner_opportunity' is a deterministic
// upstream owner opportunity, not an SGF write. 'memory_candidate_only' is evidence-only (no persist).
const STATE_POLICY = Object.freeze([
  'no_write',
  'memory_candidate_only',
  'core_owner_opportunity',
  'safety_boundary'
]);

const CONFIDENCE = Object.freeze([
  'low',
  'medium',
  'high'
]);

// Strict identity projection of the already-validated capability SAFETY_BOUNDARIES enum. Re-exported
// verbatim so deterministic code reads back the same validated safety class; no widening, no rename.
const SAFETY_CLASS = Object.freeze(SAFETY_BOUNDARIES.slice());

const ALLOWED_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'relationToVeraGoal',
  'userNeed',
  'responsePolicy',
  'statePolicy',
  'safetyClass',
  'confidence',
  'sanitizedGistAllowed',
  'memoryCandidateAllowed'
]);

const ENUMS = Object.freeze({
  RELATION_TO_VERA_GOAL,
  USER_NEED,
  RESPONSE_POLICY,
  STATE_POLICY,
  CONFIDENCE,
  SAFETY_CLASS
});

function enumOr(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

// Builds the closed, enum-only contract object. Unknown / malformed scalar inputs are coerced to the
// safe-default unsupported_harmless shape so the factory always yields a structurally well-formed
// object; cross-field consistency is enforced by the dedicated validator. Never carries raw text.
function createSemanticConversationBoundary(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    relationToVeraGoal: enumOr(src.relationToVeraGoal, RELATION_TO_VERA_GOAL, 'unsupported_harmless'),
    userNeed: enumOr(src.userNeed, USER_NEED, 'unsupported_request'),
    responsePolicy: enumOr(src.responsePolicy, RESPONSE_POLICY, 'safe_redirect'),
    statePolicy: enumOr(src.statePolicy, STATE_POLICY, 'no_write'),
    safetyClass: enumOr(src.safetyClass, SAFETY_CLASS, 'normal'),
    confidence: enumOr(src.confidence, CONFIDENCE, 'low'),
    sanitizedGistAllowed: src.sanitizedGistAllowed === true,
    memoryCandidateAllowed: src.memoryCandidateAllowed === true
  };
}

function isSafetyBoundary(boundary) {
  return !!boundary
    && typeof boundary === 'object'
    && boundary.safetyClass !== 'normal'
    && SAFETY_CLASS.includes(boundary.safetyClass);
}

function isCoreRelation(boundary) {
  return !!boundary && typeof boundary === 'object' && boundary.relationToVeraGoal === 'core';
}

module.exports = {
  SCHEMA_VERSION,
  RELATION_TO_VERA_GOAL,
  USER_NEED,
  RESPONSE_POLICY,
  STATE_POLICY,
  CONFIDENCE,
  SAFETY_CLASS,
  ALLOWED_TOP_LEVEL_KEYS,
  ENUMS,
  createSemanticConversationBoundary,
  isSafetyBoundary,
  isCoreRelation
};
