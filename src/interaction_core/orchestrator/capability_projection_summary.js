'use strict';

const SCHEMA_VERSION = 'orch.capability_projection_summary.v1';

const PROJECTION_STATUS_TOKENS = Object.freeze([
  'strong',
  'advisory',
  'unknown'
]);

const CAPABILITY_TOKENS = Object.freeze([
  'no_write_conversation_support',
  'report_generation',
  'unknown_or_insufficient_signal'
]);

const PROVENANCE_TOKENS = Object.freeze([
  'validated_capability_projection',
  'validated_semantic_capability_decision',
  'cortex_capability_projection'
]);

const CONFIDENCE_BAND_TOKENS = Object.freeze([
  'high',
  'medium',
  'low',
  'unknown'
]);

const REQUIRED_FIELDS = Object.freeze([
  'schemaVersion',
  'projectionStatus',
  'capabilityToken',
  'provenanceToken',
  'confidenceBand',
  'sourceRef',
  'forbiddenFieldCount'
]);

const ALLOWED_FIELDS = Object.freeze(REQUIRED_FIELDS.slice());

const FORBIDDEN_FIELD_HINTS = Object.freeze([
  'raw',
  'text',
  'transcript',
  'payload',
  'provider',
  'phone',
  'waid',
  'sourcemessageid',
  'mediaid',
  'auth',
  'users',
  'runtime',
  'secret',
  'instruction',
  'executor'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFieldName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeToken(value, maxLength) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const token = value.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength || 64);
  return token || null;
}

function normalizeEnum(value, allowed) {
  const token = normalizeToken(value, 64);
  return token && allowed.includes(token) ? token : null;
}

function normalizeForbiddenFieldCount(value) {
  if (value === 0) return 0;
  if (typeof value === 'string' && value.trim() === '0') return 0;
  return null;
}

function normalizeSourceRef(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ref = value.trim().toLowerCase();
  if (ref.length < 8 || ref.length > 96) return null;
  if (!/^[a-z][a-z0-9_-]{1,15}:[a-z0-9][a-z0-9:_-]{5,79}$/.test(ref)) return null;
  if (/^[a-z][a-z0-9_-]{1,15}:[0-9]+$/.test(ref)) return null;
  return ref;
}

function collectUnknownFields(value) {
  if (!isPlainObject(value)) return [];
  return Object.keys(value).filter(key => !ALLOWED_FIELDS.includes(key));
}

function collectForbiddenFields(value) {
  if (!isPlainObject(value)) return [];
  return Object.keys(value).filter(key => {
    if (ALLOWED_FIELDS.includes(key)) return false;
    const normalized = normalizeFieldName(key);
    return normalized && FORBIDDEN_FIELD_HINTS.some(hint => normalized.includes(hint));
  });
}

function normalizeCapabilityProjectionSummary(input) {
  if (!isPlainObject(input)) return null;
  if (collectUnknownFields(input).length > 0) return null;

  const normalized = {
    schemaVersion: input.schemaVersion === SCHEMA_VERSION ? SCHEMA_VERSION : null,
    projectionStatus: normalizeEnum(input.projectionStatus, PROJECTION_STATUS_TOKENS),
    capabilityToken: normalizeEnum(input.capabilityToken, CAPABILITY_TOKENS),
    provenanceToken: normalizeEnum(input.provenanceToken, PROVENANCE_TOKENS),
    confidenceBand: normalizeEnum(input.confidenceBand, CONFIDENCE_BAND_TOKENS),
    sourceRef: normalizeSourceRef(input.sourceRef),
    forbiddenFieldCount: normalizeForbiddenFieldCount(input.forbiddenFieldCount)
  };

  return Object.values(normalized).every(value => value !== null) ? normalized : null;
}

function validateCapabilityProjectionSummary(input) {
  const errors = [];
  const rejectedFields = [];

  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: ['invalid_summary:not_plain_object'],
      rejectedFields: ['invalid_summary:not_plain_object'],
      sanitized: null
    };
  }

  const unknownFields = collectUnknownFields(input);
  for (const field of unknownFields) {
    rejectedFields.push(`unknown:${field}`);
    errors.push(`unknown_field:${field}`);
  }

  const forbiddenFields = collectForbiddenFields(input);
  for (const field of forbiddenFields) {
    if (!rejectedFields.includes(`forbidden:${field}`)) {
      rejectedFields.push(`forbidden:${field}`);
      errors.push(`forbidden_field:${field}`);
    }
  }

  const sanitized = normalizeCapabilityProjectionSummary(input);
  if (!sanitized) {
    if (input.schemaVersion !== SCHEMA_VERSION) errors.push('invalid_schema_version');
    if (!normalizeEnum(input.projectionStatus, PROJECTION_STATUS_TOKENS)) errors.push('invalid_projection_status');
    if (!normalizeEnum(input.capabilityToken, CAPABILITY_TOKENS)) errors.push('invalid_capability_token');
    if (!normalizeEnum(input.provenanceToken, PROVENANCE_TOKENS)) errors.push('invalid_provenance_token');
    if (!normalizeEnum(input.confidenceBand, CONFIDENCE_BAND_TOKENS)) errors.push('invalid_confidence_band');
    if (!normalizeSourceRef(input.sourceRef)) errors.push('invalid_source_ref');
    if (normalizeForbiddenFieldCount(input.forbiddenFieldCount) !== 0) errors.push('forbidden_field_count_must_be_zero');
    return {
      ok: false,
      errors: Array.from(new Set(errors)),
      rejectedFields: rejectedFields.slice(),
      sanitized: null
    };
  }

  return {
    ok: true,
    errors: [],
    rejectedFields: rejectedFields.slice(),
    sanitized
  };
}

function createCapabilityProjectionSummary(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    projectionStatus: normalizeEnum(src.projectionStatus, PROJECTION_STATUS_TOKENS) || 'unknown',
    capabilityToken: normalizeEnum(src.capabilityToken, CAPABILITY_TOKENS) || 'unknown_or_insufficient_signal',
    provenanceToken: normalizeEnum(src.provenanceToken, PROVENANCE_TOKENS) || 'validated_capability_projection',
    confidenceBand: normalizeEnum(src.confidenceBand, CONFIDENCE_BAND_TOKENS) || 'unknown',
    sourceRef: normalizeSourceRef(src.sourceRef) || 'capproj:synthetic_safe_ref',
    forbiddenFieldCount: 0
  };
}

function extractCapabilityProjectionSummaryFromWrapperContext(wrapperContext) {
  if (!isPlainObject(wrapperContext)) return null;

  const candidates = [
    wrapperContext.capabilityProjectionSummary,
    isPlainObject(wrapperContext.context) ? wrapperContext.context.capabilityProjectionSummary : null
  ];

  for (const candidate of candidates) {
    const validation = validateCapabilityProjectionSummary(candidate);
    if (validation.ok) return validation.sanitized;
  }

  return null;
}

function attachCapabilityProjectionSinkToWrapperContext(msgOpts, sink) {
  const opts = isPlainObject(msgOpts) ? msgOpts : {};
  const cloned = Object.assign({}, opts);
  const context = isPlainObject(opts.context) ? Object.assign({}, opts.context) : {};
  if (typeof sink === 'function') {
    context.orchShadowCapabilityProjectionSink = sink;
  } else {
    delete context.orchShadowCapabilityProjectionSink;
  }
  cloned.context = context;
  return cloned;
}

module.exports = {
  SCHEMA_VERSION,
  PROJECTION_STATUS_TOKENS,
  CAPABILITY_TOKENS,
  PROVENANCE_TOKENS,
  CONFIDENCE_BAND_TOKENS,
  REQUIRED_FIELDS,
  ALLOWED_FIELDS,
  createCapabilityProjectionSummary,
  validateCapabilityProjectionSummary,
  normalizeCapabilityProjectionSummary,
  extractCapabilityProjectionSummaryFromWrapperContext,
  attachCapabilityProjectionSinkToWrapperContext
};
