'use strict';

const { TAKEOVER_MODES } = require('./takeover_modes');

const DECISION_SCHEMA_VERSION = 'semantic_owner.decision.v1';

const ENUMS = Object.freeze({
  mode: TAKEOVER_MODES,
  inputModality: Object.freeze(['text', 'voice_transcript', 'photo_result']),
  intentFamily: Object.freeze([
    'meal',
    'meal_correction',
    'pending_reply',
    'report',
    'advisory',
    'conversation',
    'safety',
    'photo',
    'voice',
    'fallback'
  ]),
  userActionType: Object.freeze([
    'new_log',
    'reply_answer',
    'confirm',
    'cancel',
    'correct',
    'ask_report',
    'ask_advice',
    'general_chat',
    'unknown'
  ]),
  targetRelation: Object.freeze([
    'active_pending',
    'active_question',
    'latest_canonical_meal',
    'latest_photo_pending',
    'new_request',
    'none',
    'ambiguous'
  ]),
  writeIntent: Object.freeze([
    'no_write',
    'state_only',
    'pending_only',
    'deferred_write_candidate'
  ]),
  recommendedExecutor: Object.freeze([
    'meal_executor',
    'report_executor',
    'conversation_executor',
    'media_executor',
    'voice_executor',
    'safety_executor',
    'none'
  ]),
  userResponseStyle: Object.freeze(['clarify', 'confirm', 'inform', 'fallback', 'supportive'])
});

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'decisionId',
  'mode',
  'inputModality',
  'intentFamily',
  'userActionType',
  'targetRelation',
  'targetConfidence',
  'targetRef',
  'slots',
  'correctionUpdate',
  'requiresConfirmation',
  'writeIntent',
  'safetyFlags',
  'ambiguityReason',
  'recommendedExecutor',
  'userResponseStyle',
  'confidence'
]);

const FORBIDDEN_KEY_NAMES = new Set([
  'rawPayload',
  'providerUserId',
  'wa_id',
  'responseText',
  'accessToken',
  'authToken',
  'phoneNumber',
  'inviteCode'
]);

const CORRECTION_RELATIONS = new Set([
  'active_pending',
  'active_question',
  'latest_canonical_meal',
  'latest_photo_pending',
  'new_request',
  'ambiguous'
]);

const LOCAL_RELATIONS = new Set(['active_pending', 'active_question', 'latest_photo_pending']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteConfidence(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isSafeSnakeArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && /^[a-z0-9_]+$/.test(item));
}

function isSafeSyntheticId(value, prefix) {
  if (typeof value !== 'string') return false;
  const pattern = new RegExp('^' + prefix + '_[a-z0-9_]{3,80}$');
  return pattern.test(value);
}

function hasForbiddenKeysDeep(value) {
  if (Array.isArray(value)) return value.some(hasForbiddenKeysDeep);
  if (!isPlainObject(value)) return false;
  for (const [key, innerValue] of Object.entries(value)) {
    if (FORBIDDEN_KEY_NAMES.has(key)) return true;
    if (hasForbiddenKeysDeep(innerValue)) return true;
  }
  return false;
}

function hasUnknownTopLevelKeys(decision) {
  return Object.keys(decision).filter(key => !ALLOWED_TOP_LEVEL_KEYS.has(key));
}

function validateTargetRef(targetRef) {
  const errors = [];
  if (!isPlainObject(targetRef)) {
    return ['targetRef must be an object when present'];
  }
  if (typeof targetRef.kind !== 'string' || !targetRef.kind.trim()) {
    errors.push('targetRef.kind is required');
  }
  if (!isSafeSyntheticId(targetRef.syntheticId, 'ct')) {
    errors.push('targetRef.syntheticId must be a safe synthetic id');
  }
  if (typeof targetRef.summary !== 'string' || !targetRef.summary.trim()) {
    errors.push('targetRef.summary is required');
  }
  if (typeof targetRef.summary === 'string' && targetRef.summary.length > 160) {
    errors.push('targetRef.summary must stay compact');
  }
  return errors;
}

function createDecision(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    schemaVersion: DECISION_SCHEMA_VERSION,
    decisionId: src.decisionId || 'semdec_default_case',
    mode: src.mode || 'shadow',
    inputModality: src.inputModality || 'text',
    intentFamily: src.intentFamily || 'fallback',
    userActionType: src.userActionType || 'unknown',
    targetRelation: src.targetRelation || 'none',
    targetConfidence: Object.prototype.hasOwnProperty.call(src, 'targetConfidence') ? src.targetConfidence : null,
    targetRef: Object.prototype.hasOwnProperty.call(src, 'targetRef') ? src.targetRef : null,
    slots: isPlainObject(src.slots) ? src.slots : {},
    correctionUpdate: Object.prototype.hasOwnProperty.call(src, 'correctionUpdate') ? src.correctionUpdate : null,
    requiresConfirmation: src.requiresConfirmation === true,
    writeIntent: src.writeIntent || 'no_write',
    safetyFlags: Array.isArray(src.safetyFlags) ? src.safetyFlags.slice() : [],
    ambiguityReason: Object.prototype.hasOwnProperty.call(src, 'ambiguityReason') ? src.ambiguityReason : null,
    recommendedExecutor: src.recommendedExecutor || 'none',
    userResponseStyle: src.userResponseStyle || 'fallback',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : 0
  };
}

function validateDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }
  const unknownKeys = hasUnknownTopLevelKeys(decision);
  if (unknownKeys.length > 0) {
    errors.push('unknown top-level keys: ' + unknownKeys.join(', '));
  }
  if (hasForbiddenKeysDeep(decision)) {
    errors.push('decision contains forbidden secret/runtime keys');
  }
  if (decision.schemaVersion !== DECISION_SCHEMA_VERSION) {
    errors.push('schemaVersion must equal ' + DECISION_SCHEMA_VERSION);
  }
  if (!isSafeSyntheticId(decision.decisionId, 'semdec')) {
    errors.push('decisionId must be a safe synthetic id');
  }
  if (!ENUMS.mode.includes(decision.mode)) {
    errors.push('mode must be allowed');
  }
  if (!ENUMS.inputModality.includes(decision.inputModality)) {
    errors.push('inputModality must be allowed');
  }
  if (!ENUMS.intentFamily.includes(decision.intentFamily)) {
    errors.push('intentFamily must be allowed');
  }
  if (!ENUMS.userActionType.includes(decision.userActionType)) {
    errors.push('userActionType must be allowed');
  }
  if (!ENUMS.targetRelation.includes(decision.targetRelation)) {
    errors.push('targetRelation must be allowed');
  }
  if (!(decision.targetConfidence === null || isFiniteConfidence(decision.targetConfidence))) {
    errors.push('targetConfidence must be null or between 0 and 1');
  }
  if (!isPlainObject(decision.slots)) {
    errors.push('slots must be an object');
  }
  if (!(decision.correctionUpdate === null || isPlainObject(decision.correctionUpdate))) {
    errors.push('correctionUpdate must be null or object');
  }
  if (typeof decision.requiresConfirmation !== 'boolean') {
    errors.push('requiresConfirmation must be boolean');
  }
  if (!ENUMS.writeIntent.includes(decision.writeIntent)) {
    errors.push('writeIntent must be allowed');
  }
  if (!isSafeSnakeArray(decision.safetyFlags)) {
    errors.push('safetyFlags must be an array of snake_case strings');
  }
  if (!(decision.ambiguityReason === null || (typeof decision.ambiguityReason === 'string' && decision.ambiguityReason.trim()))) {
    errors.push('ambiguityReason must be null or non-empty string');
  }
  if (!ENUMS.recommendedExecutor.includes(decision.recommendedExecutor)) {
    errors.push('recommendedExecutor must be allowed');
  }
  if (!ENUMS.userResponseStyle.includes(decision.userResponseStyle)) {
    errors.push('userResponseStyle must be allowed');
  }
  if (!isFiniteConfidence(decision.confidence)) {
    errors.push('confidence must be between 0 and 1');
  }

  const relationNeedsTarget = LOCAL_RELATIONS.has(decision.targetRelation) || decision.targetRelation === 'latest_canonical_meal';
  if (relationNeedsTarget) {
    errors.push.apply(errors, validateTargetRef(decision.targetRef));
    if (decision.targetConfidence === null) {
      errors.push('targetConfidence is required when targetRelation points to a concrete target');
    }
  } else {
    if (decision.targetRef !== null) {
      errors.push('targetRef must be null when targetRelation is ' + decision.targetRelation);
    }
  }

  const isCorrectionDecision = decision.intentFamily === 'meal_correction' || decision.userActionType === 'correct';
  if (isCorrectionDecision && !CORRECTION_RELATIONS.has(decision.targetRelation)) {
    errors.push('correction decisions must choose a correction-capable targetRelation');
  }
  if (isCorrectionDecision && decision.targetRelation === 'none') {
    errors.push('correction decisions cannot use targetRelation none');
  }
  if (decision.targetRelation === 'ambiguous') {
    if (!decision.ambiguityReason) {
      errors.push('ambiguous targetRelation requires ambiguityReason');
    }
    if (decision.writeIntent === 'deferred_write_candidate') {
      errors.push('ambiguous targetRelation cannot be write-ready');
    }
  }
  if (decision.targetRelation === 'new_request' && decision.targetRef !== null) {
    errors.push('new_request cannot point to a stale targetRef');
  }

  return { ok: errors.length === 0, errors };
}

module.exports = {
  DECISION_SCHEMA_VERSION,
  ENUMS,
  CORRECTION_RELATIONS,
  LOCAL_RELATIONS,
  createDecision,
  isSafeSyntheticId,
  validateDecision
};
