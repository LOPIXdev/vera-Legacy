'use strict';

const crypto = require('crypto');

const contracts = require('./contracts');

const FORBIDDEN_FIELD_NAMES = new Set([
  'rawtext',
  'messagetext',
  'originaltext',
  'usertext',
  'prompt',
  'transcript',
  'providerpayload',
  'mediabytes',
  'phonenumber',
  'waid',
  'rawmealtext',
  'rawvoicetranscript',
  'requestedaction',
  'accesstoken',
  'metaaccesstoken',
  'geminiapikey',
  'apikey',
  'authtoken',
  'bearer',
  'secret',
  'credential'
]);

const SAFE_REF_PREFIX_BY_FIELD = Object.freeze({
  envelopeId: 'env',
  inputRef: 'inputref',
  sourceRef: 'sourceref',
  diagnosticTraceRef: 'trace',
  provenanceRefs: 'prov',
  evidenceRefs: 'evidence'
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

function isForbiddenEnvelopeField(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (FORBIDDEN_FIELD_NAMES.has(normalized)) return true;
  if (normalized.includes('secret')) return true;
  if (normalized.includes('credential')) return true;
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
  if (typeof value === 'string' && value.trim() && /^[0-9]+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return 0;
}

function normalizeBoolean(value) {
  return value === true;
}

function normalizeConfidence(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function stableSortObject(value) {
  if (Array.isArray(value)) return value.map(stableSortObject);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = stableSortObject(value[key]);
  }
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
  if (typeof value !== 'string' || !value.trim()) return null;
  return hashRef(prefix, value.trim());
}

function sanitizeRefArray(values, prefix) {
  if (!Array.isArray(values)) return [];
  return values
    .map(item => sanitizeStringRef(item, prefix))
    .filter(Boolean);
}

function rejectField(rejectedFields, warnings, path, reason) {
  const entry = `${reason}:${path}`;
  rejectedFields.push(entry);
  warnings.push(entry);
}

function sanitizeAllowedObject(input, spec, path, rejectedFields, warnings) {
  if (!isPlainObject(input)) return {};
  const out = {};
  for (const key of Object.keys(input)) {
    const childPath = `${path}.${key}`;
    if (isForbiddenEnvelopeField(key)) {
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

function passthroughTokenArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeLooseToken).filter(Boolean);
}

function sanitizeSafeInputSummary(value, path, rejectedFields, warnings) {
  if (!isPlainObject(value)) return {};
  return sanitizeAllowedObject(value, {
    textLength: item => normalizeCount(item),
    transcriptLength: item => normalizeCount(item),
    attachmentCount: item => normalizeCount(item),
    mediaPartCount: item => normalizeCount(item),
    tokenHints: item => passthroughTokenArray(item)
  }, path, rejectedFields, warnings);
}

function sanitizeRedactionPolicy(value, path, rejectedFields, warnings) {
  if (!isPlainObject(value)) return {};
  return sanitizeAllowedObject(value, {
    mode: item => normalizeToken(item, [contracts.DEFAULT_REDACTION_MODE], contracts.DEFAULT_REDACTION_MODE),
    droppedFieldCount: item => normalizeCount(item),
    reasonCodes: item => passthroughTokenArray(item)
  }, path, rejectedFields, warnings);
}

function sanitizeEvidenceSummary(value, path, rejectedFields, warnings) {
  if (!isPlainObject(value)) return {};
  return sanitizeAllowedObject(value, {
    evidenceClass: item => normalizeLooseToken(item),
    summaryTokens: item => passthroughTokenArray(item),
    refCount: item => normalizeCount(item),
    provenanceNote: item => normalizeLooseToken(item)
  }, path, rejectedFields, warnings);
}

function sanitizeRequestedActionHint(value, path, rejectedFields, warnings) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const hintCode = normalizeLooseToken(value);
    return hintCode ? {
      hintCode,
      source: null,
      authority: 'non_authoritative',
      note: contracts.REQUESTED_ACTION_HINT_NOTE
    } : null;
  }
  if (!isPlainObject(value)) {
    rejectField(rejectedFields, warnings, path, 'invalid');
    return null;
  }
  const sanitized = sanitizeAllowedObject(value, {
    hintCode: item => normalizeLooseToken(item),
    source: item => normalizeLooseToken(item),
    authority: () => 'non_authoritative',
    note: () => contracts.REQUESTED_ACTION_HINT_NOTE
  }, path, rejectedFields, warnings);
  return {
    hintCode: sanitized.hintCode || null,
    source: sanitized.source || null,
    authority: 'non_authoritative',
    note: contracts.REQUESTED_ACTION_HINT_NOTE
  };
}

function sanitizeEnvelopeFields(input) {
  const rejectedFields = [];
  const warnings = [];

  if (!isPlainObject(input)) {
    return {
      sanitized: {},
      rejectedFields: ['invalid:$root'],
      warnings: ['invalid:$root']
    };
  }

  const sanitized = {};
  const allowedRootFields = new Set(
    contracts.INPUT_ENVELOPE_FIELDS.concat(contracts.SEMANTIC_DECISION_FIELDS)
  );

  for (const key of Object.keys(input)) {
    if (isForbiddenEnvelopeField(key)) {
      rejectField(rejectedFields, warnings, key, 'forbidden');
      continue;
    }
    if (!allowedRootFields.has(key)) {
      rejectField(rejectedFields, warnings, key, 'unknown');
      continue;
    }

    switch (key) {
      case 'schemaVersion':
      case 'decisionSchemaVersion':
      case 'createdAt':
        sanitized[key] = typeof input[key] === 'string' && input[key].trim() ? input[key].trim() : null;
        break;
      case 'envelopeId':
      case 'inputRef':
      case 'sourceRef':
      case 'diagnosticTraceRef':
        sanitized[key] = sanitizeStringRef(input[key], SAFE_REF_PREFIX_BY_FIELD[key]);
        break;
      case 'sourceSystem':
      case 'channel':
      case 'modality':
      case 'effectiveModality':
      case 'messageKind':
      case 'inputKind':
      case 'mediaKind':
      case 'decisionOwner':
      case 'decisionStatus':
      case 'semanticClass':
      case 'userActionType':
      case 'targetRelation':
      case 'riskClass':
      case 'writeIntent':
      case 'ambiguityReason':
        sanitized[key] = normalizeLooseToken(input[key]);
        break;
      case 'textLength':
      case 'transcriptLength':
      case 'targetConfidence':
        sanitized[key] = key === 'targetConfidence'
          ? normalizeConfidence(input[key])
          : normalizeCount(input[key]);
        break;
      case 'hasTranscript':
      case 'hasMedia':
      case 'destructiveIntent':
      case 'reportIntent':
      case 'supportIntent':
      case 'clarificationIntent':
        sanitized[key] = normalizeBoolean(input[key]);
        break;
      case 'safeInputSummary':
        sanitized[key] = sanitizeSafeInputSummary(input[key], key, rejectedFields, warnings);
        break;
      case 'redactionPolicy':
        sanitized[key] = sanitizeRedactionPolicy(input[key], key, rejectedFields, warnings);
        break;
      case 'provenanceRefs':
      case 'evidenceRefs':
        sanitized[key] = sanitizeRefArray(input[key], SAFE_REF_PREFIX_BY_FIELD[key]);
        break;
      case 'evidenceSummary':
        sanitized[key] = sanitizeEvidenceSummary(input[key], key, rejectedFields, warnings);
        break;
      case 'requestedActionHint':
        sanitized[key] = sanitizeRequestedActionHint(input[key], key, rejectedFields, warnings);
        break;
      default:
        rejectField(rejectedFields, warnings, key, 'unknown');
        break;
    }
  }

  return {
    sanitized,
    rejectedFields,
    warnings
  };
}

function validateSafeRef(value, prefix, fieldName, errors) {
  if (value == null) return;
  const pattern = new RegExp(`^${prefix}_[a-f0-9]{16}$`);
  if (typeof value !== 'string' || !pattern.test(value)) {
    errors.push(`${fieldName} must be a safe ref`);
  }
}

function validateSafeRefArray(values, prefix, fieldName, errors) {
  if (!Array.isArray(values)) {
    errors.push(`${fieldName} must be an array`);
    return;
  }
  for (const item of values) {
    validateSafeRef(item, prefix, fieldName, errors);
  }
}

function validateToken(value, allowedTokens, fieldName, errors) {
  if (typeof value !== 'string' || !allowedTokens.includes(value)) {
    errors.push(`${fieldName} must be one of: ${allowedTokens.join(', ')}`);
  }
}

function validateCount(value, fieldName, errors) {
  if (!Number.isInteger(value) || value < 0) {
    errors.push(`${fieldName} must be a non-negative integer`);
  }
}

function validateBoolean(value, fieldName, errors) {
  if (typeof value !== 'boolean') {
    errors.push(`${fieldName} must be a boolean`);
  }
}

function validateRequestedActionHint(value, errors) {
  if (value == null) return;
  if (!isPlainObject(value)) {
    errors.push('requestedActionHint must be an object when provided');
    return;
  }
  if (value.hintCode != null && typeof value.hintCode !== 'string') {
    errors.push('requestedActionHint.hintCode must be a token string when provided');
  }
  if (value.authority !== 'non_authoritative') {
    errors.push('requestedActionHint.authority must remain non_authoritative');
  }
  if (value.note !== contracts.REQUESTED_ACTION_HINT_NOTE) {
    errors.push('requestedActionHint.note must document non-authoritative behavior');
  }
}

function buildInputEnvelopeValidation(envelope, rejectedFields, warnings) {
  const errors = [];
  validateToken(envelope.sourceSystem, contracts.SOURCE_SYSTEM_TOKENS, 'sourceSystem', errors);
  validateToken(envelope.channel, contracts.CHANNEL_TOKENS, 'channel', errors);
  validateToken(envelope.modality, contracts.MODALITY_TOKENS, 'modality', errors);
  validateToken(envelope.effectiveModality, contracts.MODALITY_TOKENS, 'effectiveModality', errors);
  validateToken(envelope.messageKind, contracts.MESSAGE_KIND_TOKENS, 'messageKind', errors);
  validateToken(envelope.inputKind, contracts.INPUT_KIND_TOKENS, 'inputKind', errors);
  validateToken(envelope.mediaKind, contracts.MEDIA_KIND_TOKENS, 'mediaKind', errors);
  validateSafeRef(envelope.envelopeId, 'env', 'envelopeId', errors);
  validateSafeRef(envelope.inputRef, 'inputref', 'inputRef', errors);
  validateSafeRef(envelope.sourceRef, 'sourceref', 'sourceRef', errors);
  validateSafeRef(envelope.diagnosticTraceRef, 'trace', 'diagnosticTraceRef', errors);
  validateSafeRefArray(envelope.provenanceRefs, 'prov', 'provenanceRefs', errors);
  validateCount(envelope.textLength, 'textLength', errors);
  validateCount(envelope.transcriptLength, 'transcriptLength', errors);
  validateBoolean(envelope.hasTranscript, 'hasTranscript', errors);
  validateBoolean(envelope.hasMedia, 'hasMedia', errors);
  if (!isPlainObject(envelope.safeInputSummary)) {
    errors.push('safeInputSummary must be an object');
  } else {
    validateCount(envelope.safeInputSummary.textLength, 'safeInputSummary.textLength', errors);
    validateCount(envelope.safeInputSummary.transcriptLength, 'safeInputSummary.transcriptLength', errors);
    validateCount(envelope.safeInputSummary.attachmentCount, 'safeInputSummary.attachmentCount', errors);
    validateCount(envelope.safeInputSummary.mediaPartCount, 'safeInputSummary.mediaPartCount', errors);
    if (!Array.isArray(envelope.safeInputSummary.tokenHints)) {
      errors.push('safeInputSummary.tokenHints must be an array');
    }
  }
  if (!isPlainObject(envelope.redactionPolicy)) {
    errors.push('redactionPolicy must be an object');
  } else {
    validateToken(
      envelope.redactionPolicy.mode,
      [contracts.DEFAULT_REDACTION_MODE],
      'redactionPolicy.mode',
      errors
    );
    validateCount(envelope.redactionPolicy.droppedFieldCount, 'redactionPolicy.droppedFieldCount', errors);
    if (!Array.isArray(envelope.redactionPolicy.reasonCodes)) {
      errors.push('redactionPolicy.reasonCodes must be an array');
    }
  }
  if (envelope.schemaVersion !== contracts.INPUT_ENVELOPE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${contracts.INPUT_ENVELOPE_SCHEMA_VERSION}`);
  }
  if (rejectedFields.length > 0) {
    errors.push(...rejectedFields.map(item => `rejectedField:${item}`));
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rejectedFields,
    schemaVersion: contracts.INPUT_ENVELOPE_SCHEMA_VERSION
  };
}

function buildDecisionEnvelopeValidation(envelope, rejectedFields, warnings) {
  const errors = [];
  validateToken(envelope.decisionOwner, contracts.DECISION_OWNER_TOKENS, 'decisionOwner', errors);
  validateToken(envelope.decisionStatus, contracts.DECISION_STATUS_TOKENS, 'decisionStatus', errors);
  validateToken(envelope.semanticClass, contracts.SEMANTIC_CLASS_TOKENS, 'semanticClass', errors);
  validateToken(envelope.userActionType, contracts.USER_ACTION_TYPE_TOKENS, 'userActionType', errors);
  validateToken(envelope.targetRelation, contracts.TARGET_RELATION_TOKENS, 'targetRelation', errors);
  validateToken(envelope.riskClass, contracts.RISK_CLASS_TOKENS, 'riskClass', errors);
  validateToken(envelope.writeIntent, contracts.WRITE_INTENT_TOKENS, 'writeIntent', errors);
  if (envelope.targetConfidence != null && (typeof envelope.targetConfidence !== 'number' || envelope.targetConfidence < 0 || envelope.targetConfidence > 1)) {
    errors.push('targetConfidence must be between 0 and 1 when provided');
  }
  validateBoolean(envelope.destructiveIntent, 'destructiveIntent', errors);
  validateBoolean(envelope.reportIntent, 'reportIntent', errors);
  validateBoolean(envelope.supportIntent, 'supportIntent', errors);
  validateBoolean(envelope.clarificationIntent, 'clarificationIntent', errors);
  validateSafeRefArray(envelope.evidenceRefs, 'evidence', 'evidenceRefs', errors);
  if (!isPlainObject(envelope.evidenceSummary)) {
    errors.push('evidenceSummary must be an object');
  } else {
    validateCount(envelope.evidenceSummary.refCount, 'evidenceSummary.refCount', errors);
    if (!Array.isArray(envelope.evidenceSummary.summaryTokens)) {
      errors.push('evidenceSummary.summaryTokens must be an array');
    }
  }
  validateRequestedActionHint(envelope.requestedActionHint, errors);
  if (envelope.decisionSchemaVersion !== contracts.SEMANTIC_DECISION_SCHEMA_VERSION) {
    errors.push(`decisionSchemaVersion must be ${contracts.SEMANTIC_DECISION_SCHEMA_VERSION}`);
  }
  if (rejectedFields.length > 0) {
    errors.push(...rejectedFields.map(item => `rejectedField:${item}`));
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rejectedFields,
    schemaVersion: contracts.SEMANTIC_DECISION_SCHEMA_VERSION
  };
}

module.exports = {
  FORBIDDEN_FIELD_NAMES,
  SAFE_REF_PREFIX_BY_FIELD,
  buildDecisionEnvelopeValidation,
  buildInputEnvelopeValidation,
  hashRef,
  isForbiddenEnvelopeField,
  isPlainObject,
  normalizeBoolean,
  normalizeConfidence,
  normalizeCount,
  normalizeLooseToken,
  normalizeToken,
  sanitizeEnvelopeFields,
  sanitizeStringRef,
  stableSortObject,
  validateRequestedActionHint
};
