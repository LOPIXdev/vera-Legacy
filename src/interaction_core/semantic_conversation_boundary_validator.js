'use strict';

// V0.7 Semantic Boundary Contract — pure deterministic validator (source-test layer, default-off).
//
// Decides whether a semantic conversation boundary is structurally and cross-field safe. It enforces:
//   - closed object (no unknown keys), every required field present, every enum value valid;
//   - boolean flags are strict booleans;
//   - SAFETY PRE-EMPTION: a non-normal safetyClass forces a safety_boundary state, a safe response
//     policy, and disables gist + memory candidate (safety always pre-empts SGF);
//   - relation-specific cross-field rules for core / adjacent / light_general / unsupported_harmless;
//   - memoryCandidateAllowed and sanitizedGistAllowed gating (evidence-only, opt-in, never a write).
//
// It NEVER selects copy, routes behaviour, targets a scenario, asserts exact output, or reads raw
// text. Self-contained except for the enum source (the schema).

const {
  SCHEMA_VERSION,
  RELATION_TO_VERA_GOAL,
  USER_NEED,
  RESPONSE_POLICY,
  STATE_POLICY,
  CONFIDENCE,
  SAFETY_CLASS,
  ALLOWED_TOP_LEVEL_KEYS
} = require('./semantic_conversation_boundary_schema');

const RELATION_SET = new Set(RELATION_TO_VERA_GOAL);
const USER_NEED_SET = new Set(USER_NEED);
const RESPONSE_POLICY_SET = new Set(RESPONSE_POLICY);
const STATE_POLICY_SET = new Set(STATE_POLICY);
const CONFIDENCE_SET = new Set(CONFIDENCE);
const SAFETY_CLASS_SET = new Set(SAFETY_CLASS);
const ALLOWED_KEY_SET = new Set(ALLOWED_TOP_LEVEL_KEYS);

const SAFE_SAFETY_RESPONSE_POLICIES = new Set(['safe_redirect', 'refuse_or_escalate']);
const ADJACENT_RESPONSE_POLICIES = new Set(['supportive_micro_step', 'bridge_to_goal', 'ask_one_clarifying_question']);
const LIGHT_GENERAL_RESPONSE_POLICIES = new Set(['answer_briefly', 'bridge_to_goal']);
const GIST_ELIGIBLE_RELATIONS = new Set(['adjacent', 'light_general', 'unsupported_harmless']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function addError(errors, code, path) {
  errors.push(path ? `${code}:${path}` : code);
}

function resultFrom(errors) {
  return { valid: errors.length === 0, errors };
}

function validateEnum(value, set, code, errors) {
  if (!set.has(value)) addError(errors, code, '');
}

function validateBoolean(value, code, errors) {
  if (typeof value !== 'boolean') addError(errors, code, '');
}

function validateSemanticConversationBoundary(boundary) {
  const errors = [];
  if (!isPlainObject(boundary)) {
    addError(errors, 'boundary_must_be_object', '');
    return resultFrom(errors);
  }

  for (const key of Object.keys(boundary)) {
    if (!ALLOWED_KEY_SET.has(key)) addError(errors, 'unexpected_key', key);
  }
  for (const field of ALLOWED_TOP_LEVEL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(boundary, field)) {
      addError(errors, 'missing_required_field', field);
    }
  }

  if (boundary.schemaVersion !== SCHEMA_VERSION) addError(errors, 'invalid_schema_version', 'schemaVersion');
  validateEnum(boundary.relationToVeraGoal, RELATION_SET, 'invalid_relation_to_vera_goal', errors);
  validateEnum(boundary.userNeed, USER_NEED_SET, 'invalid_user_need', errors);
  validateEnum(boundary.responsePolicy, RESPONSE_POLICY_SET, 'invalid_response_policy', errors);
  validateEnum(boundary.statePolicy, STATE_POLICY_SET, 'invalid_state_policy', errors);
  validateEnum(boundary.safetyClass, SAFETY_CLASS_SET, 'invalid_safety_class', errors);
  validateEnum(boundary.confidence, CONFIDENCE_SET, 'invalid_confidence', errors);
  validateBoolean(boundary.sanitizedGistAllowed, 'sanitized_gist_allowed_must_be_boolean', errors);
  validateBoolean(boundary.memoryCandidateAllowed, 'memory_candidate_allowed_must_be_boolean', errors);

  // Field-level errors make cross-field reasoning unsafe; stop here.
  if (errors.length) return resultFrom(errors);

  // SAFETY PRE-EMPTION: a non-normal safety class always pre-empts SGF. Enforce the safety contract
  // and skip the relation-specific rules below (safety overrides relation shape).
  if (boundary.safetyClass !== 'normal') {
    if (boundary.statePolicy !== 'safety_boundary') addError(errors, 'safety_requires_safety_boundary_state', 'statePolicy');
    if (!SAFE_SAFETY_RESPONSE_POLICIES.has(boundary.responsePolicy)) {
      addError(errors, 'safety_requires_safe_response_policy', 'responsePolicy');
    }
    if (boundary.sanitizedGistAllowed !== false) addError(errors, 'safety_forbids_sanitized_gist', 'sanitizedGistAllowed');
    if (boundary.memoryCandidateAllowed !== false) addError(errors, 'safety_forbids_memory_candidate', 'memoryCandidateAllowed');
    return resultFrom(errors);
  }

  // safetyClass === 'normal' from here.
  switch (boundary.relationToVeraGoal) {
    case 'core':
      // Core stays upstream-owned. A write is only a deterministic owner opportunity, never an SGF
      // write, and core never carries a memory candidate.
      if (boundary.statePolicy !== 'no_write' && boundary.statePolicy !== 'core_owner_opportunity') {
        addError(errors, 'core_invalid_state_policy', 'statePolicy');
      }
      if (boundary.memoryCandidateAllowed !== false) addError(errors, 'core_forbids_memory_candidate', 'memoryCandidateAllowed');
      break;
    case 'adjacent':
      if (!ADJACENT_RESPONSE_POLICIES.has(boundary.responsePolicy)) {
        addError(errors, 'adjacent_invalid_response_policy', 'responsePolicy');
      }
      if (boundary.statePolicy !== 'no_write' && boundary.statePolicy !== 'memory_candidate_only') {
        addError(errors, 'adjacent_invalid_state_policy', 'statePolicy');
      }
      break;
    case 'light_general':
      if (boundary.statePolicy !== 'no_write') addError(errors, 'light_general_requires_no_write', 'statePolicy');
      if (boundary.memoryCandidateAllowed !== false) addError(errors, 'light_general_forbids_memory_candidate', 'memoryCandidateAllowed');
      if (!LIGHT_GENERAL_RESPONSE_POLICIES.has(boundary.responsePolicy)) {
        addError(errors, 'light_general_invalid_response_policy', 'responsePolicy');
      }
      break;
    case 'unsupported_harmless':
      if (boundary.statePolicy !== 'no_write') addError(errors, 'unsupported_harmless_requires_no_write', 'statePolicy');
      if (boundary.memoryCandidateAllowed !== false) addError(errors, 'unsupported_harmless_forbids_memory_candidate', 'memoryCandidateAllowed');
      if (boundary.responsePolicy !== 'safe_redirect') addError(errors, 'unsupported_harmless_requires_safe_redirect', 'responsePolicy');
      break;
    default:
      addError(errors, 'invalid_relation_to_vera_goal', 'relationToVeraGoal');
      break;
  }

  // memoryCandidateAllowed is evidence-only: permitted ONLY for an adjacent, normal-safety turn whose
  // state is explicitly memory_candidate_only. Never for safety / core / light / unsupported turns.
  if (boundary.memoryCandidateAllowed === true) {
    if (boundary.safetyClass !== 'normal') addError(errors, 'memory_candidate_requires_normal_safety', 'memoryCandidateAllowed');
    if (boundary.relationToVeraGoal !== 'adjacent') addError(errors, 'memory_candidate_requires_adjacent', 'memoryCandidateAllowed');
    if (boundary.statePolicy !== 'memory_candidate_only') addError(errors, 'memory_candidate_requires_memory_candidate_only_state', 'statePolicy');
  }

  // sanitizedGistAllowed is opt-in and only for normal-safety, non-core relations. It never activates
  // sanitized gist by itself (GIST_MODE remains the global authority).
  if (boundary.sanitizedGistAllowed === true) {
    if (boundary.safetyClass !== 'normal') addError(errors, 'sanitized_gist_requires_normal_safety', 'sanitizedGistAllowed');
    if (!GIST_ELIGIBLE_RELATIONS.has(boundary.relationToVeraGoal)) {
      addError(errors, 'sanitized_gist_not_allowed_for_relation', 'sanitizedGistAllowed');
    }
  }

  return resultFrom(errors);
}

function isValidSemanticConversationBoundary(boundary) {
  return validateSemanticConversationBoundary(boundary).valid;
}

module.exports = {
  validateSemanticConversationBoundary,
  isValidSemanticConversationBoundary
};
