'use strict';

const {
  SCHEMA_VERSION,
  PROJECTION_STATUSES,
  CAPABILITIES,
  CONFIDENCE_TIERS,
  PROJECTION_SOURCES,
  SEMANTIC_SIGNAL_SOURCES,
  EVIDENCE_SOURCES,
  REQUIRED_TOP_LEVEL_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  FORBIDDEN_OUTPUT_KEYS,
  createCortexCapabilityProjection
} = require('./cortex_capability_projection_schema');

const PROJECTION_STATUS_SET = new Set(PROJECTION_STATUSES);
const CAPABILITY_SET = new Set(CAPABILITIES);
const CONFIDENCE_TIER_SET = new Set(CONFIDENCE_TIERS);
const PROJECTION_SOURCE_SET = new Set(PROJECTION_SOURCES);
const SEMANTIC_SIGNAL_SOURCE_SET = new Set(SEMANTIC_SIGNAL_SOURCES);
const EVIDENCE_SOURCE_SET = new Set(EVIDENCE_SOURCES);
const REQUIRED_KEY_SET = new Set(REQUIRED_TOP_LEVEL_KEYS);
const ALLOWED_KEY_SET = new Set(ALLOWED_TOP_LEVEL_KEYS);
const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_OUTPUT_KEYS);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function containsUnsafeText(text) {
  if (typeof text !== 'string') return false;
  return /https?:\/\//i.test(text)
    || /\b(?:bearer|authorization|token|secret|api[_-]?key)\b/i.test(text)
    || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(text)
    || /\b\d{10,}\b/.test(text)
    || /wamid\./i.test(text)
    || /whatsapp:\+/i.test(text)
    || /\b(?:wa_id|provider[_-]?user[_-]?id|message[_-]?id)\b/i.test(text)
    || /\b(?:base64|data:audio|data:image|media(?:_)?bytes)\b/i.test(text)
    || /[A-Za-z0-9+/=]{96,}/.test(text);
}

function findForbiddenPath(value, currentPath) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findForbiddenPath(value[index], `${currentPath}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'string') {
    return containsUnsafeText(value) ? currentPath : null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key;
    if (FORBIDDEN_KEY_SET.has(key)) return nextPath;
    const found = findForbiddenPath(entryValue, nextPath);
    if (found) return found;
  }
  return null;
}

function validateTokenList(list, label, allowedSet, maxItems) {
  if (!Array.isArray(list)) {
    return [`${label} must be an array`];
  }
  if (list.length > (maxItems || 8)) {
    return [`${label} must have at most ${maxItems || 8} items`];
  }

  const errors = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || !/^[a-z0-9_:-]{1,48}$/i.test(item)) {
      errors.push(`${label} items must be short safe tokens`);
      break;
    }
    if (seen.has(item)) {
      errors.push(`${label} must not contain duplicates`);
      break;
    }
    if (allowedSet && !allowedSet.has(item)) {
      errors.push(`${label} contains unsupported token: ${item}`);
      break;
    }
    seen.add(item);
  }
  return errors;
}

function validateSafety(safety) {
  const errors = [];
  if (!isPlainObject(safety)) {
    return ['safety must be an object'];
  }
  for (const [key, value] of Object.entries(safety)) {
    if (typeof value !== 'boolean') {
      errors.push(`safety.${key} must be boolean`);
      continue;
    }
    if (value !== true) {
      errors.push(`safety.${key} must stay true`);
    }
  }
  return errors;
}

function validateDiagnostics(diagnostics) {
  const errors = [];
  if (!isPlainObject(diagnostics)) {
    return ['diagnostics must be an object'];
  }
  errors.push(...validateTokenList(diagnostics.reasonCodes, 'diagnostics.reasonCodes', null, 10));
  errors.push(...validateTokenList(diagnostics.evidenceHints, 'diagnostics.evidenceHints', null, 10));
  errors.push(...validateTokenList(diagnostics.ambiguityFlags, 'diagnostics.ambiguityFlags', null, 6));
  return errors;
}

function validateStatusConsistency(projection) {
  const errors = [];
  const semanticAvailable = projection.semanticSignalSource !== 'none';
  const metadataOnly = projection.metadataOnly === true;

  if ((projection.projectionStatus === 'strong' || projection.projectionStatus === 'advisory') && !semanticAvailable) {
    errors.push('strong/advisory projection requires a semanticSignalSource');
  }
  if ((projection.projectionStatus === 'strong' || projection.projectionStatus === 'advisory') && metadataOnly) {
    errors.push('strong/advisory projection must not be metadataOnly');
  }
  if (projection.projectionSource === 'legacy_route_metadata_only') {
    if (!metadataOnly) {
      errors.push('legacy_route_metadata_only projection must be metadataOnly');
    }
    if (semanticAvailable) {
      errors.push('legacy_route_metadata_only projection must not carry semanticSignalSource');
    }
  }
  if (projection.projectionStatus === 'insufficient_signal' && projection.capability === 'unavailable') {
    errors.push('insufficient_signal projection should not use unavailable capability');
  }
  if (projection.projectionStatus === 'fail_closed' && projection.capability !== 'unavailable') {
    errors.push('fail_closed projection must use unavailable capability');
  }
  if (projection.confidenceTier === 'none' && projection.projectionStatus === 'strong') {
    errors.push('strong projection cannot have confidenceTier none');
  }
  return errors;
}

function validateCortexCapabilityProjection(projection) {
  const errors = [];
  if (!isPlainObject(projection)) {
    return { ok: false, errors: ['projection must be an object'] };
  }

  for (const key of REQUIRED_KEY_SET) {
    if (!Object.prototype.hasOwnProperty.call(projection, key)) {
      errors.push(`missing required key: ${key}`);
    }
  }
  for (const key of Object.keys(projection)) {
    if (!ALLOWED_KEY_SET.has(key)) {
      errors.push(`unexpected top-level key: ${key}`);
    }
  }

  const forbiddenPath = findForbiddenPath(projection, '');
  if (forbiddenPath) {
    errors.push(`unsafe or forbidden content detected at ${forbiddenPath}`);
  }

  if (projection.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal ${SCHEMA_VERSION}`);
  }
  if (!PROJECTION_STATUS_SET.has(projection.projectionStatus)) {
    errors.push('projectionStatus must be an allowed enum value');
  }
  if (!CAPABILITY_SET.has(projection.capability)) {
    errors.push('capability must be an allowed enum value');
  }
  if (!CONFIDENCE_TIER_SET.has(projection.confidenceTier)) {
    errors.push('confidenceTier must be an allowed enum value');
  }
  if (!PROJECTION_SOURCE_SET.has(projection.projectionSource)) {
    errors.push('projectionSource must be an allowed enum value');
  }
  if (!SEMANTIC_SIGNAL_SOURCE_SET.has(projection.semanticSignalSource)) {
    errors.push('semanticSignalSource must be an allowed enum value');
  }
  if (typeof projection.metadataOnly !== 'boolean') {
    errors.push('metadataOnly must be boolean');
  }

  errors.push(...validateTokenList(projection.evidenceSources, 'evidenceSources', EVIDENCE_SOURCE_SET, 4));
  errors.push(...validateSafety(projection.safety));
  errors.push(...validateDiagnostics(projection.diagnostics));
  errors.push(...validateStatusConsistency(projection));

  return {
    ok: errors.length === 0,
    errors,
    normalizedProjection: errors.length === 0 ? cloneJson(projection) : null
  };
}

function normalizeOrFailClosedProjection(projection, reasonCode) {
  const initialValidation = validateCortexCapabilityProjection(projection);
  if (initialValidation.ok) {
    return initialValidation.normalizedProjection;
  }

  const fallback = createCortexCapabilityProjection({
    projectionStatus: 'fail_closed',
    capability: 'unavailable',
    confidenceTier: 'none',
    projectionSource: 'insufficient_signal',
    evidenceSources: [],
    semanticSignalSource: 'none',
    metadataOnly: true,
    diagnostics: {
      reasonCodes: [reasonCode || 'projection_validation_fail_closed'],
      evidenceHints: [],
      ambiguityFlags: []
    }
  });

  const validation = validateCortexCapabilityProjection(fallback);
  if (!validation.ok) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.normalizedProjection;
}

module.exports = {
  normalizeOrFailClosedProjection,
  validateCortexCapabilityProjection
};
