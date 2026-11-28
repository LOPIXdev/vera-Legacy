'use strict';

const DECISION_SCHEMA_VERSION = 'interaction_decision.v1';

const ALLOWED_EXECUTORS = Object.freeze([
  'meal_executor',
  'report_executor',
  'conversation_executor',
  'safety_executor',
  'media_executor',
  'voice_executor',
  'memory_executor',
  'reminder_executor',
  'none'
]);

const ALLOWED_CONTEXT_RELATIONS = Object.freeze([
  'no_context',
  'new_request',
  'reply_to_active_question',
  'follow_up_to_pending',
  'active_lifecycle_resume',
  'blocked_by_safety',
  'state_mismatch_fail_safe'
]);

const ALLOWED_WRITE_INTENTS = Object.freeze([
  'no_write',
  'state_only',
  'pending_only',
  'deferred_write_candidate'
]);

const ALLOWED_SAFETY_CLASSES = Object.freeze([
  'normal',
  'elevated',
  'restricted',
  'medical_urgency'
]);

const ALLOWED_UNCERTAINTY_LEVELS = Object.freeze([
  'low',
  'medium',
  'high'
]);

const TERMINAL_LIFECYCLE_STATES = Object.freeze([
  'written',
  'confirmed',
  'expired',
  'failed_safe',
  'locally_cancelled',
  'closed'
]);

function createLifecycle(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const family = typeof src.family === 'string' && src.family.trim() ? src.family.trim() : 'none';
  const state = typeof src.state === 'string' && src.state.trim() ? src.state.trim() : 'idle';
  return {
    family,
    state,
    active: src.active === true,
    source: typeof src.source === 'string' && src.source.trim() ? src.source.trim() : 'none',
    nextState: typeof src.nextState === 'string' && src.nextState.trim() ? src.nextState.trim() : null
  };
}

module.exports = {
  DECISION_SCHEMA_VERSION,
  ALLOWED_EXECUTORS,
  ALLOWED_CONTEXT_RELATIONS,
  ALLOWED_WRITE_INTENTS,
  ALLOWED_SAFETY_CLASSES,
  ALLOWED_UNCERTAINTY_LEVELS,
  TERMINAL_LIFECYCLE_STATES,
  createLifecycle
};
