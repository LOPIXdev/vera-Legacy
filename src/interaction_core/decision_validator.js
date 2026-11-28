'use strict';

const {
  DECISION_SCHEMA_VERSION,
  ALLOWED_CONTEXT_RELATIONS,
  ALLOWED_EXECUTORS,
  ALLOWED_SAFETY_CLASSES,
  ALLOWED_UNCERTAINTY_LEVELS,
  ALLOWED_WRITE_INTENTS
} = require('./contracts/decision_schema');

const { sanitizeTraceValue } = require('./trace_builder');

const ALLOWED_CONTEXT_RELATION_SET = new Set(ALLOWED_CONTEXT_RELATIONS);
const ALLOWED_EXECUTOR_SET = new Set(ALLOWED_EXECUTORS);
const ALLOWED_SAFETY_CLASS_SET = new Set(ALLOWED_SAFETY_CLASSES);
const ALLOWED_UNCERTAINTY_LEVEL_SET = new Set(ALLOWED_UNCERTAINTY_LEVELS);
const ALLOWED_WRITE_INTENT_SET = new Set(ALLOWED_WRITE_INTENTS);
const FORBIDDEN_DECISION_KEYS = new Set(['writeAllowedByCore', 'writeNow', 'rawPayload', 'responseText']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function containsForbiddenKey(value) {
  if (Array.isArray(value)) {
    return value.some(containsForbiddenKey);
  }
  if (!isPlainObject(value)) return false;
  for (const [key, entryValue] of Object.entries(value)) {
    if (FORBIDDEN_DECISION_KEYS.has(key)) return true;
    if (containsForbiddenKey(entryValue)) return true;
  }
  return false;
}

function traceLooksUnsafe(trace) {
  const serialized = JSON.stringify(trace || {});
  return /https?:\/\//i.test(serialized)
    || /authorization/i.test(serialized)
    || /bearer\s+[a-z0-9._-]+/i.test(serialized)
    || /AIza[0-9A-Za-z_-]{20,}/.test(serialized)
    || /"providerUserId"\s*:/.test(serialized)
    || /"wa_id"\s*:/.test(serialized);
}

function validateInteractionDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }
  if (containsForbiddenKey(decision)) {
    errors.push('decision contains forbidden direct-write or raw-data keys');
  }
  if (decision.schemaVersion !== DECISION_SCHEMA_VERSION) {
    errors.push('schemaVersion must equal interaction_decision.v1');
  }
  if (typeof decision.decisionId !== 'string' || !decision.decisionId.trim()) {
    errors.push('decisionId is required');
  }
  if (!isPlainObject(decision.lifecycle)) {
    errors.push('lifecycle must be an object');
  } else {
    if (typeof decision.lifecycle.family !== 'string' || !decision.lifecycle.family.trim()) {
      errors.push('lifecycle.family is required');
    }
    if (typeof decision.lifecycle.state !== 'string' || !decision.lifecycle.state.trim()) {
      errors.push('lifecycle.state is required');
    }
  }
  if (typeof decision.intentFamily !== 'string' || !decision.intentFamily.trim()) {
    errors.push('intentFamily is required');
  }
  if (!ALLOWED_CONTEXT_RELATION_SET.has(decision.contextRelation)) {
    errors.push('contextRelation must be explicit and allowed');
  }
  if (typeof decision.confidence !== 'number' || decision.confidence < 0 || decision.confidence > 1) {
    errors.push('confidence must be between 0 and 1');
  }
  if (!isPlainObject(decision.uncertainty)) {
    errors.push('uncertainty must be an object');
  } else if (!ALLOWED_UNCERTAINTY_LEVEL_SET.has(decision.uncertainty.level)) {
    errors.push('uncertainty.level must be allowed');
  }
  if (!ALLOWED_EXECUTOR_SET.has(decision.expectedExecutor)) {
    errors.push('expectedExecutor must be allowed');
  }
  if (!ALLOWED_WRITE_INTENT_SET.has(decision.writeIntent)) {
    errors.push('writeIntent must be explicit and allowed');
  }
  if (!Array.isArray(decision.stateOps)) {
    errors.push('stateOps must be an array');
  }
  if (!Array.isArray(decision.pendingOps)) {
    errors.push('pendingOps must be an array');
  }
  if (typeof decision.requiresConfirmation !== 'boolean') {
    errors.push('requiresConfirmation must be boolean');
  }
  if (!isPlainObject(decision.responsePlan) || typeof decision.responsePlan.family !== 'string' || !decision.responsePlan.family.trim()) {
    errors.push('responsePlan.family must be explicit');
  }
  if (decision.memoryCandidate != null && !isPlainObject(decision.memoryCandidate)) {
    errors.push('memoryCandidate must be null or object');
  }
  if (!ALLOWED_SAFETY_CLASS_SET.has(decision.safetyClass)) {
    errors.push('safetyClass must be allowed');
  }
  if (!isPlainObject(decision.trace)) {
    errors.push('trace must be an object');
  } else {
    const safeTrace = sanitizeTraceValue(decision.trace, 'trace');
    if (traceLooksUnsafe(safeTrace)) {
      errors.push('trace must be safe summary only');
    }
  }
  if (!Array.isArray(decision.warnings)) {
    errors.push('warnings must be an array');
  }
  if (typeof decision.stopReason !== 'string' || !decision.stopReason.trim()) {
    errors.push('stopReason is required');
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  validateInteractionDecision
};
