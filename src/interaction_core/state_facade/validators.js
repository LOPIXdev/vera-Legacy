'use strict';

const crypto = require('crypto');

const contracts = require('./contracts');

const FORBIDDEN_FIELD_NAMES = new Set([
  'raw',
  'rawtext',
  'messagetext',
  'originaltext',
  'usertext',
  'prompt',
  'transcript',
  'rawtranscript',
  'rawvoicetranscript',
  'rawmealtext',
  'providerpayload',
  'payload',
  'pendingpayload',
  'sessionpayload',
  'canonicalmeal',
  'canonicalrecord',
  'mealobject',
  'session',
  'sessionobject',
  'pending',
  'pendingaction',
  'pendingstate',
  'userid',
  'provideruserid',
  'waid',
  'phone',
  'phonenumber',
  'auth',
  'authdata',
  'accessgrant',
  'accessgrants',
  'media',
  'mediafile',
  'mediabytes',
  'token',
  'accesstoken',
  'authtoken',
  'secret',
  'credential'
]);

const SAFE_REF_PREFIX_BY_FIELD = Object.freeze({
  activePendingRef: 'pref',
  diagnosticTraceRef: 'trace',
  idempotencyKey: 'idem',
  mutationIntentId: 'mut',
  preconditionRefs: 'pre',
  provenanceRefs: 'prov',
  snapshotId: 'snap',
  targetRef: 'tref',
  userRef: 'uref'
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFieldName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isForbiddenStateFacadeField(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (FORBIDDEN_FIELD_NAMES.has(normalized)) return true;
  if (normalized.startsWith('raw')) return true;
  if (normalized.endsWith('payload')) return true;
  if (normalized.includes('secret')) return true;
  if (normalized.includes('credential')) return true;
  if (normalized.includes('providerpayload')) return true;
  if (normalized.includes('mediabytes')) return true;
  return false;
}

function normalizeToken(value, allowedTokens, fallbackToken) {
  const fallback = typeof fallbackToken === 'string' ? fallbackToken : 'unknown';
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return allowedTokens.includes(normalized) ? normalized : fallback;
}

function normalizeLooseToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return normalized || null;
}

function normalizeCount(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return 0;
}

function normalizeBoolean(value) {
  return value === true;
}

function stableSortObject(value) {
  if (Array.isArray(value)) return value.map(stableSortObject);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = stableSortObject(value[key]);
  return out;
}

function hashRef(prefix, value) {
  if (typeof value === 'string' && new RegExp(`^${prefix}_[a-f0-9]{16}$`).test(value)) {
    return value;
  }
  const serialized = typeof value === 'string'
    ? value
    : JSON.stringify(stableSortObject(value == null ? null : value));
  return `${prefix}_${crypto.createHash('sha256').update(String(serialized)).digest('hex').slice(0, 16)}`;
}

function sanitizeStringRef(value, prefix) {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim()) return hashRef(prefix, value.trim());
  if (typeof value === 'number' || typeof value === 'boolean' || isPlainObject(value) || Array.isArray(value)) {
    return hashRef(prefix, value);
  }
  return null;
}

function sanitizeRefArray(values, prefix) {
  if (!Array.isArray(values)) return [];
  return values.map(item => sanitizeStringRef(item, prefix)).filter(Boolean);
}

function rejectField(rejectedFields, warnings, path, reason) {
  const entry = `${reason}:${path}`;
  rejectedFields.push(entry);
  warnings.push(entry);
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
    if (isForbiddenStateFacadeField(key)) {
      rejectField(rejectedFields, warnings, pathParts.concat(key).join('.'), 'forbidden');
    }
    scanForbiddenFieldNames(value[key], rejectedFields, warnings, pathParts.concat(key));
  }
}

function sanitizeAllowedObject(input, spec, path, rejectedFields, warnings) {
  if (!isPlainObject(input)) return {};
  const out = {};
  for (const key of Object.keys(input)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isForbiddenStateFacadeField(key)) {
      rejectField(rejectedFields, warnings, childPath, 'forbidden');
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      rejectField(rejectedFields, warnings, childPath, 'unknown');
      continue;
    }
    const value = spec[key](input[key], childPath, rejectedFields, warnings);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function sanitizeTokenArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeLooseToken).filter(Boolean);
}

function normalizeEnumToken(value, allowedTokens, fallbackToken, path, rejectedFields, warnings) {
  if (value == null || value === '') return fallbackToken;
  const normalized = normalizeToken(value, allowedTokens, fallbackToken);
  if (typeof value === 'string' && value.trim() && normalized !== value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')) {
    rejectField(rejectedFields, warnings, path, 'invalid_token');
  }
  return normalized;
}

function sanitizeSafeStateSummary(value, path, rejectedFields, warnings) {
  if (!isPlainObject(value)) return {};
  return sanitizeAllowedObject(value, {
    pendingRefCount: item => normalizeCount(item),
    questionRefCount: item => normalizeCount(item),
    openFlagCount: item => normalizeCount(item),
    stateTokenCount: item => normalizeCount(item),
    summaryTokens: item => sanitizeTokenArray(item),
    statusTokens: item => sanitizeTokenArray(item),
    provenanceRefCount: item => normalizeCount(item)
  }, path, rejectedFields, warnings);
}

function sanitizeSafeMutationSummary(value, path, rejectedFields, warnings) {
  if (!isPlainObject(value)) return {};
  return sanitizeAllowedObject(value, {
    preconditionRefCount: item => normalizeCount(item),
    targetCount: item => normalizeCount(item),
    intentFlagCount: item => normalizeCount(item),
    mutationTokenCount: item => normalizeCount(item),
    summaryTokens: item => sanitizeTokenArray(item),
    riskTokens: item => sanitizeTokenArray(item)
  }, path, rejectedFields, warnings);
}

function buildRootSpec(mode) {
  const snapshotSpec = {
    schemaVersion: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    snapshotId: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.snapshotId),
    createdAt: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    userRef: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.userRef),
    activePending: value => normalizeBoolean(value),
    activePendingType: value => normalizeLooseToken(value),
    activePendingRef: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.activePendingRef),
    activeQuestion: value => normalizeBoolean(value),
    activeQuestionType: value => normalizeLooseToken(value),
    expectedAnswerType: value => normalizeLooseToken(value),
    hasQuestionCorrelation: value => normalizeBoolean(value),
    lastQuestionClosureReason: value => normalizeLooseToken(value),
    pendingCount: value => normalizeCount(value),
    sessionStatus: (value, path, rejectedFields, warnings) => normalizeEnumToken(
      value,
      contracts.SESSION_STATUS_TOKENS,
      'unknown',
      path,
      rejectedFields,
      warnings
    ),
    mealWriteOpen: value => normalizeBoolean(value),
    reportRequestOpen: value => normalizeBoolean(value),
    destructiveActionOpen: value => normalizeBoolean(value),
    safeStateSummary: (value, path, rejectedFields, warnings) => sanitizeSafeStateSummary(
      value,
      path,
      rejectedFields,
      warnings
    ),
    provenanceRefs: value => sanitizeRefArray(value, SAFE_REF_PREFIX_BY_FIELD.provenanceRefs),
    diagnosticTraceRef: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.diagnosticTraceRef)
  };

  const mutationSpec = {
    mutationSchemaVersion: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    mutationIntentId: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.mutationIntentId),
    mutationKind: (value, path, rejectedFields, warnings) => normalizeEnumToken(
      value,
      contracts.MUTATION_KIND_TOKENS,
      'blocked',
      path,
      rejectedFields,
      warnings
    ),
    mutationOwner: value => normalizeLooseToken(value),
    requestedBy: value => normalizeLooseToken(value),
    targetRef: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.targetRef),
    targetType: value => normalizeLooseToken(value),
    idempotencyKey: value => sanitizeStringRef(value, SAFE_REF_PREFIX_BY_FIELD.idempotencyKey),
    preconditionRefs: value => sanitizeRefArray(value, SAFE_REF_PREFIX_BY_FIELD.preconditionRefs),
    riskClass: (value, path, rejectedFields, warnings) => normalizeEnumToken(
      value,
      contracts.RISK_CLASS_TOKENS,
      'unknown',
      path,
      rejectedFields,
      warnings
    ),
    writeIntent: value => normalizeBoolean(value),
    destructiveIntent: value => normalizeBoolean(value),
    reportIntent: value => normalizeBoolean(value),
    safeMutationSummary: (value, path, rejectedFields, warnings) => sanitizeSafeMutationSummary(
      value,
      path,
      rejectedFields,
      warnings
    )
  };

  if (mode === 'snapshot') return snapshotSpec;
  if (mode === 'mutation') return mutationSpec;
  return Object.assign({}, snapshotSpec, mutationSpec);
}

function sanitizeFieldsForMode(input, mode) {
  const rejectedFields = [];
  const warnings = [];

  if (!isPlainObject(input)) {
    return {
      sanitized: {},
      rejectedFields: ['invalid:$root'],
      warnings: ['invalid:$root']
    };
  }

  scanForbiddenFieldNames(input, rejectedFields, warnings, []);
  const sanitized = sanitizeAllowedObject(input, buildRootSpec(mode), '', rejectedFields, warnings);

  return {
    sanitized,
    rejectedFields: Array.from(new Set(rejectedFields)),
    warnings: Array.from(new Set(warnings))
  };
}

function sanitizeStateFacadeFields(input) {
  return sanitizeFieldsForMode(input, 'union');
}

function buildValidationResult(sanitized, rejectedFields, warnings, extraErrors) {
  const errors = Array.isArray(extraErrors) ? extraErrors.slice() : [];
  for (const item of rejectedFields) errors.push(`rejectedField:${item}`);
  return {
    ok: errors.length === 0,
    errors,
    warnings: Array.isArray(warnings) ? warnings.slice() : [],
    sanitized,
    rejectedFields: Array.isArray(rejectedFields) ? rejectedFields.slice() : [],
    schemaVersion: contracts.VALIDATION_SCHEMA_VERSION
  };
}

module.exports = {
  FORBIDDEN_FIELD_NAMES,
  buildValidationResult,
  hashRef,
  isForbiddenStateFacadeField,
  isPlainObject,
  normalizeBoolean,
  normalizeCount,
  normalizeLooseToken,
  normalizeToken,
  sanitizeFieldsForMode,
  sanitizeRefArray,
  sanitizeStateFacadeFields,
  sanitizeStringRef,
  stableSortObject
};
