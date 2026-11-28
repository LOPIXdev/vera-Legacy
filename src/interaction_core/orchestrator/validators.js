'use strict';

const contracts = require('./contracts');

const FORBIDDEN_FIELD_NAMES = Object.freeze([
  'raw',
  'rawtext',
  'messagetext',
  'originaltext',
  'usertext',
  'prompt',
  'transcript',
  'rawtranscript',
  'rawvoicetranscript',
  'providername',
  'providerpayload',
  'payload',
  'phone',
  'phonenumber',
  'waid',
  'foodname',
  'foodnames',
  'mediabytes',
  'media',
  'secret',
  'token',
  'credential',
  'env',
  'environment',
  'auth',
  'users',
  'runtime',
  'pendingaction',
  'pendingobject',
  'sessionobject'
]);

const EXECUTOR_LIKE_FIELD_NAMES = Object.freeze([
  'executorname',
  'executenow',
  'executeplan',
  'applyplan',
  'performmutation',
  'commitwrite',
  'replytext',
  'outboundmessage',
  'outboundpayload',
  'onetimeexecutiontoken',
  'idempotencykey',
  'mutationintent',
  'requestedaction'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFieldName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isForbiddenOrchestratorField(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (FORBIDDEN_FIELD_NAMES.includes(normalized)) return true;
  if (normalized.startsWith('raw')) return true;
  if (normalized.endsWith('payload')) return true;
  if (normalized.includes('secret')) return true;
  if (normalized.includes('credential')) return true;
  return false;
}

function isExecutorLikeField(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (EXECUTOR_LIKE_FIELD_NAMES.includes(normalized)) return true;
  if (normalized.startsWith('execute')) return true;
  if (normalized.endsWith('executor')) return true;
  return false;
}

function normalizeToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return normalized || null;
}

function normalizeEnumToken(value, allowedTokens, fallbackToken) {
  const normalized = normalizeToken(value);
  if (!normalized) return fallbackToken;
  return allowedTokens.includes(normalized) ? normalized : fallbackToken;
}

function normalizeBoolean(value) {
  return value === true;
}

function normalizeCount(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) return Number.parseInt(value.trim(), 10);
  return 0;
}

function normalizeReason(value) {
  if (value == null) return null;
  return normalizeToken(value);
}

function normalizeRef(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ref = value.trim();
  return /^[a-z0-9][a-z0-9:_-]{2,127}$/i.test(ref) ? ref : null;
}

function normalizeSchemaVersion(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const version = value.trim();
  return /^[a-z0-9][a-z0-9._-]*\.v[0-9]+$/i.test(version) ? version : null;
}

function sanitizeTokenArray(value, maxItems) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeToken).filter(Boolean).slice(0, maxItems || 8);
}

function sanitizeRefArray(value, maxItems) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeRef).filter(Boolean).slice(0, maxItems || 8);
}

function rejectField(rejectedFields, warnings, path, reason) {
  const entry = `${reason}:${path}`;
  rejectedFields.push(entry);
  warnings.push(entry);
}

function scanFieldNames(value, rejectedFields, warnings, pathParts) {
  if (!isPlainObject(value) && !Array.isArray(value)) return;

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanFieldNames(value[index], rejectedFields, warnings, pathParts.concat(String(index)));
    }
    return;
  }

  for (const key of Object.keys(value)) {
    const path = pathParts.concat(key).join('.');
    if (isForbiddenOrchestratorField(key)) rejectField(rejectedFields, warnings, path, 'forbidden');
    if (isExecutorLikeField(key)) rejectField(rejectedFields, warnings, path, 'executor_like');
    scanFieldNames(value[key], rejectedFields, warnings, pathParts.concat(key));
  }
}

function sanitizeAllowedObject(input, spec, path, rejectedFields, warnings) {
  if (!isPlainObject(input)) return {};
  const out = {};
  for (const key of Object.keys(input)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isForbiddenOrchestratorField(key)) {
      rejectField(rejectedFields, warnings, childPath, 'forbidden');
      continue;
    }
    if (isExecutorLikeField(key)) {
      rejectField(rejectedFields, warnings, childPath, 'executor_like');
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      rejectField(rejectedFields, warnings, childPath, 'unknown');
      continue;
    }
    const sanitizedValue = spec[key](input[key], childPath, rejectedFields, warnings);
    if (sanitizedValue !== undefined) out[key] = sanitizedValue;
  }
  return out;
}

function sanitizeSafeInputSummary(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    textLength: item => normalizeCount(item),
    transcriptLength: item => normalizeCount(item),
    attachmentCount: item => normalizeCount(item),
    mediaPartCount: item => normalizeCount(item),
    tokenHints: item => sanitizeTokenArray(item, 8)
  }, path, rejectedFields, warnings);
}

function sanitizeSafeStateSummary(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    pendingRefCount: item => normalizeCount(item),
    questionRefCount: item => normalizeCount(item),
    openFlagCount: item => normalizeCount(item),
    stateTokenCount: item => normalizeCount(item),
    summaryTokens: item => sanitizeTokenArray(item, 8),
    statusTokens: item => sanitizeTokenArray(item, 8)
  }, path, rejectedFields, warnings);
}

function sanitizeEvidenceSummary(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    evidenceClass: item => normalizeToken(item),
    summaryTokens: item => sanitizeTokenArray(item, 8),
    refCount: item => normalizeCount(item),
    provenanceNote: item => normalizeToken(item)
  }, path, rejectedFields, warnings);
}

function sanitizeRequestedActionHint(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    hintCode: item => normalizeToken(item),
    source: item => normalizeToken(item),
    note: item => normalizeToken(item)
  }, path, rejectedFields, warnings);
}

function sanitizeSafeReplyDirective(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    replyClass: item => normalizeToken(item),
    directiveToken: item => normalizeToken(item),
    nonAuthoritativeHintPresent: item => normalizeBoolean(item),
    requiresHumanReview: item => normalizeBoolean(item)
  }, path, rejectedFields, warnings);
}

function sanitizeLegacyResultSummary(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    summaryTokens: item => sanitizeTokenArray(item, 8),
    statusToken: item => normalizeToken(item),
    refCount: item => normalizeCount(item),
    noteToken: item => normalizeToken(item)
  }, path, rejectedFields, warnings);
}

function sanitizePlanProvenanceSummary(value, path, rejectedFields, warnings) {
  return sanitizeAllowedObject(value, {
    summaryTokens: item => sanitizeTokenArray(item, 8),
    riskTokens: item => sanitizeTokenArray(item, 8),
    refCount: item => normalizeCount(item),
    note: item => normalizeToken(item)
  }, path, rejectedFields, warnings);
}

function sanitizeOrchestrationInput(input) {
  const rejectedFields = [];
  const warnings = [];

  if (!isPlainObject(input)) {
    return {
      sanitized: {},
      rejectedFields: ['invalid:input'],
      warnings: ['invalid:input']
    };
  }

  scanFieldNames(input, rejectedFields, warnings, ['input']);

  const sanitized = sanitizeAllowedObject(input, {
    inputEnvelope: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      schemaVersion: item => normalizeSchemaVersion(item),
      envelopeId: item => normalizeRef(item),
      inputRef: item => normalizeRef(item),
      sourceRef: item => normalizeRef(item),
      sourceSystem: item => normalizeToken(item),
      channel: item => normalizeToken(item),
      modality: item => normalizeToken(item),
      effectiveModality: item => normalizeToken(item),
      messageKind: item => normalizeToken(item),
      inputKind: item => normalizeToken(item),
      safeInputSummary: (item, childPath, rejected, warn) => sanitizeSafeInputSummary(item, childPath, rejected, warn),
      provenanceRefs: item => sanitizeRefArray(item, 8),
      diagnosticTraceRef: item => normalizeRef(item)
    }, path, rf, ws),
    stateSnapshot: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      schemaVersion: item => normalizeSchemaVersion(item),
      snapshotId: item => normalizeRef(item),
      sessionStatus: item => normalizeToken(item),
      activePending: item => normalizeBoolean(item),
      activeQuestion: item => normalizeBoolean(item),
      activePendingType: item => normalizeToken(item),
      activeQuestionType: item => normalizeToken(item),
      expectedAnswerType: item => normalizeToken(item),
      safeStateSummary: (item, childPath, rejected, warn) => sanitizeSafeStateSummary(item, childPath, rejected, warn),
      provenanceRefs: item => sanitizeRefArray(item, 8),
      diagnosticTraceRef: item => normalizeRef(item)
    }, path, rf, ws),
    cortexDecision: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      decisionSchemaVersion: item => normalizeSchemaVersion(item),
      decisionOwner: item => normalizeToken(item),
      decisionStatus: item => normalizeToken(item),
      semanticClass: item => normalizeToken(item),
      userActionType: item => normalizeToken(item),
      targetRelation: item => normalizeToken(item),
      riskClass: item => normalizeToken(item),
      writeIntent: item => normalizeToken(item),
      evidenceRefs: item => sanitizeRefArray(item, 8),
      evidenceSummary: (item, childPath, rejected, warn) => sanitizeEvidenceSummary(item, childPath, rejected, warn),
      requestedActionHint: (item, childPath, rejected, warn) => sanitizeRequestedActionHint(item, childPath, rejected, warn)
    }, path, rf, ws),
    tcorePlan: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      schemaVersion: item => normalizeSchemaVersion(item),
      operationStatus: item => normalizeToken(item),
      blockedReason: item => normalizeReason(item),
      holdReason: item => normalizeReason(item),
      safeReplyDirective: (item, childPath, rejected, warn) => sanitizeSafeReplyDirective(item, childPath, rejected, warn),
      provenanceSummary: (item, childPath, rejected, warn) => sanitizePlanProvenanceSummary(item, childPath, rejected, warn)
    }, path, rf, ws),
    legacyResultRef: item => normalizeRef(item),
    legacyResultSummary: (value, path, rf, ws) => sanitizeLegacyResultSummary(value, path, rf, ws),
    diagnosticRefs: item => sanitizeRefArray(item, 12)
  }, '', rejectedFields, warnings);

  return {
    sanitized,
    rejectedFields,
    warnings
  };
}

function validateOrchestrationInput(input) {
  const sanitized = sanitizeOrchestrationInput(input);
  const errors = [];
  const value = sanitized.sanitized;

  if (!isPlainObject(input)) {
    errors.push('input must be an object');
  }

  if (!isPlainObject(value.inputEnvelope)) {
    errors.push('inputEnvelope is required');
  } else {
    if (!value.inputEnvelope.schemaVersion) errors.push('inputEnvelope.schemaVersion is required');
    if (!value.inputEnvelope.envelopeId) errors.push('inputEnvelope.envelopeId is required');
  }

  if (!isPlainObject(value.stateSnapshot)) {
    errors.push('stateSnapshot is required');
  } else {
    if (!value.stateSnapshot.schemaVersion) errors.push('stateSnapshot.schemaVersion is required');
    if (!value.stateSnapshot.snapshotId) errors.push('stateSnapshot.snapshotId is required');
    if (!value.stateSnapshot.sessionStatus) errors.push('stateSnapshot.sessionStatus is required');
  }

  if (!isPlainObject(value.cortexDecision)) {
    errors.push('cortexDecision is required');
  } else {
    if (!value.cortexDecision.decisionSchemaVersion) errors.push('cortexDecision.decisionSchemaVersion is required');
    if (!value.cortexDecision.decisionStatus) errors.push('cortexDecision.decisionStatus is required');
    if (!value.cortexDecision.semanticClass) errors.push('cortexDecision.semanticClass is required');
    if (!value.cortexDecision.targetRelation) errors.push('cortexDecision.targetRelation is required');
    if (!value.cortexDecision.riskClass) errors.push('cortexDecision.riskClass is required');
  }

  if (!isPlainObject(value.tcorePlan)) {
    errors.push('tcorePlan is required');
  } else {
    if (!value.tcorePlan.schemaVersion) errors.push('tcorePlan.schemaVersion is required');
    if (!value.tcorePlan.operationStatus) errors.push('tcorePlan.operationStatus is required');
    if (!isPlainObject(value.tcorePlan.safeReplyDirective)) errors.push('tcorePlan.safeReplyDirective is required');
  }

  if (sanitized.rejectedFields.length > 0) {
    for (const rejectedField of sanitized.rejectedFields) {
      errors.push(`rejectedField:${rejectedField}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings: sanitized.warnings.slice(),
    sanitized: value,
    rejectedFields: sanitized.rejectedFields.slice(),
    schemaVersion: contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION
  };
}

function validateOrchestrationDecision(decision) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(decision)) {
    return {
      ok: false,
      errors: ['OrchestrationDecision must be an object'],
      warnings,
      sanitized: null,
      rejectedFields: [],
      schemaVersion: contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION
    };
  }

  scanFieldNames(decision, errors, warnings, ['decision']);

  const sanitized = sanitizeAllowedObject(decision, {
    schemaVersion: value => normalizeSchemaVersion(value),
    orchestrationDecisionId: value => normalizeRef(value),
    decisionStatus: value => normalizeEnumToken(value, contracts.DECISION_STATUS_TOKENS, null),
    orchestrationPath: value => normalizeEnumToken(value, contracts.ORCHESTRATION_PATH_TOKENS, null),
    handoffMode: value => normalizeEnumToken(value, contracts.HANDOFF_MODE_TOKENS, null),
    executorBoundary: value => normalizeEnumToken(value, contracts.EXECUTOR_BOUNDARY_TOKENS, null),
    safetyClass: value => normalizeEnumToken(value, contracts.SAFETY_CLASS_TOKENS, null),
    semanticDecisionRef: value => normalizeRef(value),
    stateSnapshotRef: value => normalizeRef(value),
    tcorePlanRef: value => normalizeRef(value),
    legacyResultRef: value => normalizeRef(value),
    safeReplyDirective: (value, path, rf, ws) => sanitizeSafeReplyDirective(value, path, rf, ws),
    blockedReason: value => normalizeReason(value),
    holdReason: value => normalizeReason(value),
    warnings: value => sanitizeTokenArray(value, 16),
    diagnosticSummary: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      summaryType: item => normalizeToken(item),
      inputStatus: item => normalizeToken(item),
      warningCount: item => normalizeCount(item),
      rejectedFieldCount: item => normalizeCount(item),
      diagnosticRefCount: item => normalizeCount(item),
      inputSchemaRefs: item => sanitizeTokenArray(item, 8)
    }, path, rf, ws),
    provenanceSummary: (value, path, rf, ws) => sanitizeAllowedObject(value, {
      semanticSource: item => normalizeToken(item),
      stateSnapshotStatus: item => normalizeToken(item),
      tcorePlanStatus: item => normalizeToken(item),
      usedLegacyReference: item => normalizeBoolean(item),
      diagnosticRefCount: item => normalizeCount(item),
      noteTokens: item => sanitizeTokenArray(item, 8)
    }, path, rf, ws)
  }, '', errors, warnings);

  if (sanitized.schemaVersion !== contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION}`);
  }
  if (!sanitized.orchestrationDecisionId) errors.push('orchestrationDecisionId is required');
  if (!sanitized.decisionStatus) errors.push('decisionStatus is required');
  if (!sanitized.orchestrationPath) errors.push('orchestrationPath is required');
  if (!sanitized.handoffMode) errors.push('handoffMode is required');
  if (!sanitized.executorBoundary) errors.push('executorBoundary is required');
  if (!sanitized.safetyClass) errors.push('safetyClass is required');
  if (!sanitized.semanticDecisionRef) errors.push('semanticDecisionRef is required');
  if (!sanitized.stateSnapshotRef) errors.push('stateSnapshotRef is required');
  if (!sanitized.tcorePlanRef) errors.push('tcorePlanRef is required');
  if (!isPlainObject(sanitized.safeReplyDirective)) errors.push('safeReplyDirective is required');
  if (!Array.isArray(sanitized.warnings)) errors.push('warnings must be an array');
  if (!isPlainObject(sanitized.diagnosticSummary)) errors.push('diagnosticSummary is required');
  if (!isPlainObject(sanitized.provenanceSummary)) errors.push('provenanceSummary is required');

  if (sanitized.decisionStatus === 'invalid_input') {
    if (sanitized.orchestrationPath !== 'blocked_fail_closed') {
      errors.push('invalid_input decisions must use blocked_fail_closed orchestrationPath');
    }
    if (sanitized.safetyClass !== 'fail_closed') {
      errors.push('invalid_input decisions must use fail_closed safetyClass');
    }
    if (sanitized.handoffMode !== 'none') {
      errors.push('invalid_input decisions must use handoffMode none');
    }
    if (!sanitized.blockedReason) {
      errors.push('invalid_input decisions require blockedReason');
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    sanitized,
    rejectedFields: [],
    schemaVersion: contracts.ORCHESTRATION_DECISION_SCHEMA_VERSION
  };
}

module.exports = {
  EXECUTOR_LIKE_FIELD_NAMES,
  FORBIDDEN_FIELD_NAMES,
  isExecutorLikeField,
  isForbiddenOrchestratorField,
  sanitizeOrchestrationInput,
  validateOrchestrationDecision,
  validateOrchestrationInput
};
