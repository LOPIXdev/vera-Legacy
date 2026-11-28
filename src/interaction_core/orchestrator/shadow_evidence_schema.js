'use strict';

const ORCH_SHADOW_EVIDENCE_SCHEMA_VERSION = 'shadow.orch1d.evidence.v1';
const ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA_VERSION = 'shadow.orch2.enriched.v1';
const SHADOW_EVIDENCE_VALIDATION_SCHEMA_VERSION = 'orch.shadow_evidence.validation.v1';
const MAX_TOKEN_LENGTH = 64;
const MAX_TOKEN_ARRAY_LENGTH = 8;

const SUPPORTED_SCHEMA_VERSIONS = Object.freeze([
  ORCH_SHADOW_EVIDENCE_SCHEMA_VERSION,
  ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA_VERSION
]);

const SHADOW_MODE_TOKENS = Object.freeze([
  'trace_only'
]);

const DECISION_STATUS_TOKENS = Object.freeze([
  'hold',
  'blocked',
  'ready_for_handoff',
  'invalid_input',
  'shadow_failure'
]);

const ORCHESTRATION_PATH_TOKENS = Object.freeze([
  'structured_contract_handoff',
  'structured_contract_with_legacy_reference',
  'structured_hold_handoff',
  'structured_blocked_handoff',
  'blocked_fail_closed',
  'shadow_failure'
]);

const HANDOFF_MODE_TOKENS = Object.freeze([
  'none',
  'contract_only',
  'contract_with_legacy_reference'
]);

const EXECUTOR_BOUNDARY_TOKENS = Object.freeze([
  'non_executing_contract_only'
]);

const SAFETY_CLASS_TOKENS = Object.freeze([
  'no_execute',
  'hold_no_execute',
  'blocked_no_execute',
  'fail_closed',
  'shadow_failure'
]);

const COMPARISON_STATUS_TOKENS = Object.freeze([
  'legacy_authoritative_shadow_only'
]);

const EVIDENCE_STATUS_TOKENS = Object.freeze([
  'recorded',
  'shadow_failure'
]);

const PATH_FAMILY_LABEL_TOKENS = Object.freeze([
  'no_write_support_boundary',
  'report_boundary',
  'meal_lifecycle_boundary',
  'clarification_lifecycle_boundary',
  'confirm_cancel_boundary',
  'photo_voice_media_boundary',
  'unknown_or_insufficient_signal'
]);

const MISMATCH_CLASS_TOKENS = Object.freeze([
  'aligned',
  'legacy_handled_orch_hold',
  'legacy_fallback_orch_structured',
  'legacy_report_missed',
  'legacy_support_missed',
  'lifecycle_state_mismatch',
  'safety_boundary_mismatch',
  'insufficient_structured_signal',
  'comparison_not_available'
]);

const COVERAGE_STATUS_TOKENS = Object.freeze([
  'full',
  'partial',
  'missing',
  'not_applicable',
  'unsafe'
]);

const TAKEOVER_SUITABILITY_TOKENS = Object.freeze([
  'not_takeover_ready',
  'real_coverage_pending',
  'review_only',
  'unsafe'
]);

const SHADOW_EVIDENCE_REQUIRED_FIELDS = Object.freeze([
  'schemaVersion',
  'shadowMode',
  'decisionStatus',
  'orchestrationPath',
  'handoffMode',
  'executorBoundary',
  'safetyClass',
  'comparisonStatus',
  'legacyWins',
  'evidenceStatus'
]);

const ENRICHED_REQUIRED_FIELDS = Object.freeze([
  'correlationRef',
  'eventRef',
  'traceWindowRef',
  'safetySummary',
  'evidenceQualitySummary'
]);

const SHADOW_EVIDENCE_OPTIONAL_FIELDS = Object.freeze([
  'errorStatus',
  'correlationRef',
  'eventRef',
  'traceWindowRef',
  'semanticDecisionRef',
  'stateSnapshotRef',
  'tcorePlanRef',
  'legacyResultRef',
  'pathFamilyLabel',
  'legacyResultSummary',
  'orchestrationDecisionSummary',
  'comparisonSummary',
  'mismatchClass',
  'replayMapping',
  'safetySummary',
  'evidenceQualitySummary'
]);

const LEGACY_RESULT_SUMMARY_FIELDS = Object.freeze([
  'statusToken',
  'outputClassToken',
  'capabilityFamilyToken',
  'noteToken',
  'refCount'
]);

const ORCHESTRATION_DECISION_SUMMARY_FIELDS = Object.freeze([
  'decisionToken',
  'pathToken',
  'candidateCapabilityToken',
  'semanticDecisionRef',
  'stateSnapshotRef'
]);

const COMPARISON_SUMMARY_FIELDS = Object.freeze([
  'outcomeToken',
  'mismatchClassToken',
  'alignmentToken',
  'noteTokens'
]);

const REPLAY_MAPPING_FIELDS = Object.freeze([
  'fixtureRef',
  'stateFixtureRef',
  'semanticFixtureRef',
  'legacyFixtureRef'
]);

const SAFETY_SUMMARY_FIELDS = Object.freeze([
  'legacyAuthoritative',
  'nonExecuting',
  'containsRawText',
  'containsPrivateIds',
  'forbiddenFieldCount'
]);

const EVIDENCE_QUALITY_SUMMARY_FIELDS = Object.freeze([
  'correlationCoverage',
  'stateCoverage',
  'comparisonCoverage',
  'replayCoverage',
  'takeoverSuitability'
]);

const FORBIDDEN_FIELD_NAMES = Object.freeze([
  'raw',
  'rawtext',
  'messagetext',
  'originaltext',
  'usertext',
  'text',
  'transcript',
  'rawtranscript',
  'phone',
  'phonenumber',
  'waid',
  'provideruserid',
  'sourcemessageid',
  'mediaid',
  'providerpayload',
  'payload',
  'token',
  'bearer',
  'secret',
  'env',
  'auth',
  'users',
  'runtime',
  'pending',
  'pendingaction',
  'pendingactions',
  'session',
  'sessionstate',
  'stack',
  'stacktrace',
  'errormessage',
  'errordetail',
  'exception'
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

function normalizeToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalized || normalized.length > MAX_TOKEN_LENGTH) return null;
  return normalized;
}

function normalizeEnumToken(value, allowedTokens) {
  const normalized = normalizeToken(value);
  if (!normalized) return null;
  return allowedTokens.includes(normalized) ? normalized : null;
}

function normalizeBoolean(value) {
  return value === true || value === false ? value : null;
}

function normalizeCount(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

function normalizeRef(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ref = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9:_-]{2,127}$/.test(ref) ? ref : null;
}

function isForbiddenShadowEvidenceField(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (FORBIDDEN_FIELD_NAMES.includes(normalized)) return true;
  if (normalized.startsWith('raw')) return true;
  if (normalized.endsWith('payload')) return true;
  if (normalized.includes('transcript')) return true;
  if (normalized.includes('phone')) return true;
  if (normalized.includes('waid')) return true;
  if (normalized === 'accesstoken') return true;
  if (normalized === 'authtoken') return true;
  if (normalized === 'bearertoken') return true;
  if (normalized === 'apitoken') return true;
  if (normalized === 'webhooksecret') return true;
  if (normalized.includes('stack')) return true;
  if (normalized.includes('pending')) return true;
  if (normalized.includes('session')) return true;
  if (normalized.includes('runtime')) return true;
  return false;
}

function rejectField(rejectedFields, warnings, path, reason) {
  const entry = `${reason}:${path}`;
  rejectedFields.push(entry);
  warnings.push(entry);
}

function pushError(errors, code) {
  if (!errors.includes(code)) errors.push(code);
}

function scanForbiddenFieldNames(value, rejectedFields, warnings, pathParts) {
  if (!isPlainObject(value) && !Array.isArray(value)) return;

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanForbiddenFieldNames(value[index], rejectedFields, warnings, pathParts.concat(String(index)));
    }
    return;
  }

  for (const key of Object.keys(value)) {
    const childPath = pathParts.concat(key).join('.');
    if (isForbiddenShadowEvidenceField(key)) {
      rejectField(rejectedFields, warnings, childPath, 'forbidden');
    }
    scanForbiddenFieldNames(value[key], rejectedFields, warnings, pathParts.concat(key));
  }
}

function sanitizeAllowedObject(input, spec, path, rejectedFields, warnings, errors) {
  if (!isPlainObject(input)) {
    pushError(errors, `invalid_object:${path || 'root'}`);
    return {};
  }

  const out = {};
  for (const key of Object.keys(input)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isForbiddenShadowEvidenceField(key)) {
      rejectField(rejectedFields, warnings, childPath, 'forbidden');
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      rejectField(rejectedFields, warnings, childPath, 'unknown');
      continue;
    }
    const sanitizedValue = spec[key](input[key], childPath, rejectedFields, warnings, errors);
    if (sanitizedValue !== undefined) out[key] = sanitizedValue;
  }
  return out;
}

function requireEnum(value, allowedTokens, fieldName, errors) {
  const token = normalizeEnumToken(value, allowedTokens);
  if (!token) {
    pushError(errors, `invalid_token:${fieldName}`);
    return undefined;
  }
  return token;
}

function requireSupportedSchemaVersion(value, errors) {
  if (typeof value !== 'string' || !SUPPORTED_SCHEMA_VERSIONS.includes(value)) {
    pushError(errors, 'invalid_schema_version');
    return undefined;
  }
  return value;
}

function requireBoolean(value, fieldName, errors) {
  const normalized = normalizeBoolean(value);
  if (normalized === null) {
    pushError(errors, `invalid_boolean:${fieldName}`);
    return undefined;
  }
  return normalized;
}

function optionalToken(value, fieldName, errors) {
  if (value == null) return undefined;
  const token = normalizeToken(value);
  if (!token) {
    pushError(errors, `invalid_token:${fieldName}`);
    return undefined;
  }
  return token;
}

function optionalEnum(value, allowedTokens, fieldName, errors) {
  if (value == null) return undefined;
  return requireEnum(value, allowedTokens, fieldName, errors);
}

function optionalRef(value, fieldName, errors) {
  if (value == null) return undefined;
  const ref = normalizeRef(value);
  if (!ref) {
    pushError(errors, `invalid_ref:${fieldName}`);
    return undefined;
  }
  return ref;
}

function sanitizeTokenArray(value, fieldName, errors) {
  if (!Array.isArray(value)) {
    pushError(errors, `invalid_array:${fieldName}`);
    return [];
  }
  if (value.length > MAX_TOKEN_ARRAY_LENGTH) {
    pushError(errors, `invalid_array_size:${fieldName}`);
  }
  const out = [];
  for (const item of value.slice(0, MAX_TOKEN_ARRAY_LENGTH)) {
    const token = normalizeToken(item);
    if (!token) {
      pushError(errors, `invalid_token:${fieldName}`);
      continue;
    }
    out.push(token);
  }
  return Array.from(new Set(out));
}

function assertRequiredKeys(summary, requiredKeys, path, errors) {
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(summary, key)) {
      pushError(errors, `missing_required:${path}.${key}`);
    }
  }
}

function sanitizeLegacyResultSummary(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    statusToken: item => optionalToken(item, `${path}.statusToken`, errors),
    outputClassToken: item => optionalToken(item, `${path}.outputClassToken`, errors),
    capabilityFamilyToken: item => optionalToken(item, `${path}.capabilityFamilyToken`, errors),
    noteToken: item => optionalToken(item, `${path}.noteToken`, errors),
    refCount: item => {
      const normalized = normalizeCount(item);
      if (normalized === null) {
        pushError(errors, `invalid_count:${path}.refCount`);
        return undefined;
      }
      return normalized;
    }
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, [
    'statusToken',
    'outputClassToken',
    'capabilityFamilyToken',
    'refCount'
  ], path, errors);

  return summary;
}

function sanitizeOrchestrationDecisionSummary(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    decisionToken: item => optionalToken(item, `${path}.decisionToken`, errors),
    pathToken: item => optionalToken(item, `${path}.pathToken`, errors),
    candidateCapabilityToken: item => optionalToken(item, `${path}.candidateCapabilityToken`, errors),
    semanticDecisionRef: item => optionalRef(item, `${path}.semanticDecisionRef`, errors),
    stateSnapshotRef: item => optionalRef(item, `${path}.stateSnapshotRef`, errors)
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, [
    'decisionToken',
    'pathToken',
    'candidateCapabilityToken'
  ], path, errors);

  return summary;
}

function sanitizeComparisonSummary(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    outcomeToken: item => optionalToken(item, `${path}.outcomeToken`, errors),
    mismatchClassToken: item => optionalEnum(item, MISMATCH_CLASS_TOKENS, `${path}.mismatchClassToken`, errors),
    alignmentToken: item => optionalToken(item, `${path}.alignmentToken`, errors),
    noteTokens: item => sanitizeTokenArray(item, `${path}.noteTokens`, errors)
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, [
    'outcomeToken',
    'mismatchClassToken',
    'alignmentToken'
  ], path, errors);

  return summary;
}

function sanitizeReplayMapping(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    fixtureRef: item => optionalRef(item, `${path}.fixtureRef`, errors),
    stateFixtureRef: item => optionalRef(item, `${path}.stateFixtureRef`, errors),
    semanticFixtureRef: item => optionalRef(item, `${path}.semanticFixtureRef`, errors),
    legacyFixtureRef: item => optionalRef(item, `${path}.legacyFixtureRef`, errors)
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, ['fixtureRef'], path, errors);
  return summary;
}

function sanitizeSafetySummary(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    legacyAuthoritative: item => requireBoolean(item, `${path}.legacyAuthoritative`, errors),
    nonExecuting: item => requireBoolean(item, `${path}.nonExecuting`, errors),
    containsRawText: item => requireBoolean(item, `${path}.containsRawText`, errors),
    containsPrivateIds: item => requireBoolean(item, `${path}.containsPrivateIds`, errors),
    forbiddenFieldCount: item => {
      const normalized = normalizeCount(item);
      if (normalized === null) {
        pushError(errors, `invalid_count:${path}.forbiddenFieldCount`);
        return undefined;
      }
      return normalized;
    }
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, SAFETY_SUMMARY_FIELDS, path, errors);
  return summary;
}

function sanitizeEvidenceQualitySummary(value, path, rejectedFields, warnings, errors) {
  if (value == null) return undefined;
  const summary = sanitizeAllowedObject(value, {
    correlationCoverage: item => optionalEnum(item, COVERAGE_STATUS_TOKENS, `${path}.correlationCoverage`, errors),
    stateCoverage: item => optionalEnum(item, COVERAGE_STATUS_TOKENS, `${path}.stateCoverage`, errors),
    comparisonCoverage: item => optionalEnum(item, COVERAGE_STATUS_TOKENS, `${path}.comparisonCoverage`, errors),
    replayCoverage: item => optionalEnum(item, COVERAGE_STATUS_TOKENS, `${path}.replayCoverage`, errors),
    takeoverSuitability: item => optionalEnum(item, TAKEOVER_SUITABILITY_TOKENS, `${path}.takeoverSuitability`, errors)
  }, path, rejectedFields, warnings, errors);

  if (Object.keys(summary).length === 0) {
    pushError(errors, `invalid_object:${path}`);
    return undefined;
  }

  assertRequiredKeys(summary, EVIDENCE_QUALITY_SUMMARY_FIELDS, path, errors);
  return summary;
}

function validateShadowEvidenceRow(input) {
  const errors = [];
  const warnings = [];
  const rejectedFields = [];

  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: ['invalid_row:not_plain_object'],
      warnings: [],
      rejectedFields: [],
      sanitized: null,
      schemaVersion: SHADOW_EVIDENCE_VALIDATION_SCHEMA_VERSION
    };
  }

  scanForbiddenFieldNames(input, rejectedFields, warnings, ['row']);

  const sanitized = sanitizeAllowedObject(input, {
    schemaVersion: item => requireSupportedSchemaVersion(item, errors),
    shadowMode: item => requireEnum(item, SHADOW_MODE_TOKENS, 'shadowMode', errors),
    decisionStatus: item => requireEnum(item, DECISION_STATUS_TOKENS, 'decisionStatus', errors),
    orchestrationPath: item => requireEnum(item, ORCHESTRATION_PATH_TOKENS, 'orchestrationPath', errors),
    handoffMode: item => requireEnum(item, HANDOFF_MODE_TOKENS, 'handoffMode', errors),
    executorBoundary: item => requireEnum(item, EXECUTOR_BOUNDARY_TOKENS, 'executorBoundary', errors),
    safetyClass: item => requireEnum(item, SAFETY_CLASS_TOKENS, 'safetyClass', errors),
    comparisonStatus: item => requireEnum(item, COMPARISON_STATUS_TOKENS, 'comparisonStatus', errors),
    legacyWins: item => requireBoolean(item, 'legacyWins', errors),
    evidenceStatus: item => requireEnum(item, EVIDENCE_STATUS_TOKENS, 'evidenceStatus', errors),
    errorStatus: item => optionalToken(item, 'errorStatus', errors),
    correlationRef: item => optionalRef(item, 'correlationRef', errors),
    eventRef: item => optionalRef(item, 'eventRef', errors),
    traceWindowRef: item => optionalRef(item, 'traceWindowRef', errors),
    semanticDecisionRef: item => optionalRef(item, 'semanticDecisionRef', errors),
    stateSnapshotRef: item => optionalRef(item, 'stateSnapshotRef', errors),
    tcorePlanRef: item => optionalRef(item, 'tcorePlanRef', errors),
    legacyResultRef: item => optionalRef(item, 'legacyResultRef', errors),
    pathFamilyLabel: item => optionalEnum(item, PATH_FAMILY_LABEL_TOKENS, 'pathFamilyLabel', errors),
    legacyResultSummary: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeLegacyResultSummary(item, path, localRejected, localWarnings, localErrors),
    orchestrationDecisionSummary: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeOrchestrationDecisionSummary(item, path, localRejected, localWarnings, localErrors),
    comparisonSummary: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeComparisonSummary(item, path, localRejected, localWarnings, localErrors),
    mismatchClass: item => optionalEnum(item, MISMATCH_CLASS_TOKENS, 'mismatchClass', errors),
    replayMapping: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeReplayMapping(item, path, localRejected, localWarnings, localErrors),
    safetySummary: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeSafetySummary(item, path, localRejected, localWarnings, localErrors),
    evidenceQualitySummary: (item, path, localRejected, localWarnings, localErrors) =>
      sanitizeEvidenceQualitySummary(item, path, localRejected, localWarnings, localErrors)
  }, 'row', rejectedFields, warnings, errors);

  for (const fieldName of SHADOW_EVIDENCE_REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(sanitized, fieldName)) {
      pushError(errors, `missing_required:${fieldName}`);
    }
  }

  if (sanitized.schemaVersion === ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA_VERSION) {
    for (const fieldName of ENRICHED_REQUIRED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(sanitized, fieldName)) {
        pushError(errors, `missing_required:${fieldName}`);
      }
    }
  }

  if (sanitized.comparisonSummary) {
    if (!sanitized.pathFamilyLabel) pushError(errors, 'missing_required:pathFamilyLabel');
    if (!sanitized.mismatchClass) pushError(errors, 'missing_required:mismatchClass');
    if (sanitized.mismatchClass && sanitized.comparisonSummary.mismatchClassToken !== sanitized.mismatchClass) {
      pushError(errors, 'mismatch_class_conflict');
    }
  }

  if (rejectedFields.length > 0) {
    pushError(errors, 'rejected_fields_present');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rejectedFields,
    sanitized: errors.length === 0 ? sanitized : null,
    schemaVersion: SHADOW_EVIDENCE_VALIDATION_SCHEMA_VERSION
  };
}

module.exports = {
  COMPARISON_STATUS_TOKENS,
  COMPARISON_SUMMARY_FIELDS,
  COVERAGE_STATUS_TOKENS,
  DECISION_STATUS_TOKENS,
  ENRICHED_REQUIRED_FIELDS,
  EVIDENCE_QUALITY_SUMMARY_FIELDS,
  EVIDENCE_STATUS_TOKENS,
  EXECUTOR_BOUNDARY_TOKENS,
  FORBIDDEN_FIELD_NAMES,
  HANDOFF_MODE_TOKENS,
  LEGACY_RESULT_SUMMARY_FIELDS,
  MISMATCH_CLASS_TOKENS,
  ORCHESTRATION_DECISION_SUMMARY_FIELDS,
  ORCHESTRATION_PATH_TOKENS,
  ORCH_SHADOW_ENRICHED_EVIDENCE_SCHEMA_VERSION,
  ORCH_SHADOW_EVIDENCE_SCHEMA_VERSION,
  PATH_FAMILY_LABEL_TOKENS,
  REPLAY_MAPPING_FIELDS,
  SAFETY_CLASS_TOKENS,
  SAFETY_SUMMARY_FIELDS,
  SHADOW_EVIDENCE_OPTIONAL_FIELDS,
  SHADOW_EVIDENCE_REQUIRED_FIELDS,
  SHADOW_EVIDENCE_VALIDATION_SCHEMA_VERSION,
  SHADOW_MODE_TOKENS,
  SUPPORTED_SCHEMA_VERSIONS,
  TAKEOVER_SUITABILITY_TOKENS,
  isForbiddenShadowEvidenceField,
  validateShadowEvidenceRow
};
