'use strict';

const { buildTraceId, sanitizeTraceValue } = require('./trace_builder');

const INPUT_SCHEMA_VERSION = 'interaction_input.v1';
const ALLOWED_CHANNELS = new Set(['whatsapp', 'sandbox', 'internal', 'test']);
const ALLOWED_INPUT_TYPES = new Set(['text', 'voice', 'image', 'system']);
const SUMMARY_KEYS = [
  'inboundRef',
  'voiceSummary',
  'mediaSummary',
  'accessSummary',
  'safetyPrecheck',
  'activeSessionSummary',
  'activePendingSummary',
  'recentContextSummary',
  'capabilities',
  'privacy'
];
const FORBIDDEN_KEYS = new Set([
  'authorization',
  'headers',
  'inviteCode',
  'mediaUrl',
  'providerUserId',
  'rawPayload',
  'rawText',
  'responseText',
  'token',
  'url',
  'wa_id'
]);

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function looksLikeUnsafeUserId(value) {
  if (typeof value !== 'string') return true;
  const src = value.trim();
  if (!src) return true;
  const digits = src.replace(/\D/g, '');
  return digits.length >= 10;
}

function looksLikeForbiddenString(value) {
  const src = String(value || '');
  return /^https?:\/\//i.test(src)
    || /bearer\s+[a-z0-9._-]+/i.test(src)
    || /AIza[0-9A-Za-z_-]{20,}/.test(src)
    || /^VERA-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(src);
}

function findUnsafePath(value, currentPath) {
  if (value == null) return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findUnsafePath(value[index], `${currentPath}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'string') {
    if (looksLikeForbiddenString(value)) return currentPath;
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key;
    if (FORBIDDEN_KEYS.has(key)) return nextPath;
    const found = findUnsafePath(entryValue, nextPath);
    if (found) return found;
  }
  return null;
}

function ensureSummaryObject(source, key) {
  const value = source[key];
  if (value == null) return {};
  if (!isPlainObject(value)) {
    throw new TypeError(`${key} must be an object`);
  }
  const unsafePath = findUnsafePath(value, key);
  if (unsafePath) {
    throw new TypeError(`unsafe field detected at ${unsafePath}`);
  }
  return sanitizeTraceValue(cloneJson(value), key);
}

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return '';
  return text.slice(0, 500);
}

function buildInteractionInput(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const userId = typeof src.userId === 'string' ? src.userId.trim() : '';
  const traceId = typeof src.traceId === 'string' && src.traceId.trim() ? src.traceId.trim() : buildTraceId('iin');
  const input = {
    schemaVersion: INPUT_SCHEMA_VERSION,
    traceId,
    inboundRef: ensureSummaryObject(src, 'inboundRef'),
    userId,
    channel: typeof src.channel === 'string' ? src.channel.trim() : '',
    inputType: typeof src.inputType === 'string' ? src.inputType.trim() : '',
    normalizedText: normalizeText(src.normalizedText),
    rawTextAvailable: src.rawTextAvailable === true,
    voiceSummary: ensureSummaryObject(src, 'voiceSummary'),
    mediaSummary: ensureSummaryObject(src, 'mediaSummary'),
    accessSummary: ensureSummaryObject(src, 'accessSummary'),
    safetyPrecheck: ensureSummaryObject(src, 'safetyPrecheck'),
    activeSessionSummary: ensureSummaryObject(src, 'activeSessionSummary'),
    activePendingSummary: ensureSummaryObject(src, 'activePendingSummary'),
    recentContextSummary: ensureSummaryObject(src, 'recentContextSummary'),
    capabilities: ensureSummaryObject(src, 'capabilities'),
    now: typeof src.now === 'string' && src.now.trim() ? src.now.trim() : new Date().toISOString(),
    privacy: Object.assign({
      rawTextStored: false,
      secretsRedacted: true,
      sandboxOnly: true
    }, ensureSummaryObject(src, 'privacy'))
  };

  const validation = validateInteractionInput(input);
  if (!validation.ok) {
    throw new TypeError(validation.errors.join('; '));
  }
  return input;
}

function validateInteractionInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['input must be an object'] };
  }
  if (input.schemaVersion !== INPUT_SCHEMA_VERSION) {
    errors.push('schemaVersion must equal interaction_input.v1');
  }
  if (typeof input.traceId !== 'string' || !input.traceId.trim()) {
    errors.push('traceId is required');
  }
  if (looksLikeUnsafeUserId(input.userId)) {
    errors.push('userId is required and must not look like a provider id');
  }
  if (!ALLOWED_CHANNELS.has(input.channel)) {
    errors.push('unsupported channel');
  }
  if (!ALLOWED_INPUT_TYPES.has(input.inputType)) {
    errors.push('unsupported inputType');
  }
  if (input.inputType === 'text' && typeof input.normalizedText !== 'string') {
    errors.push('normalizedText must be a string for text input');
  }
  if (typeof input.rawTextAvailable !== 'boolean') {
    errors.push('rawTextAvailable must be boolean');
  }
  for (const key of SUMMARY_KEYS) {
    if (!isPlainObject(input[key])) {
      errors.push(`${key} must be an object`);
      continue;
    }
    const unsafePath = findUnsafePath(input[key], key);
    if (unsafePath) {
      errors.push(`unsafe field detected at ${unsafePath}`);
    }
  }
  if (typeof input.now !== 'string' || !input.now.trim()) {
    errors.push('now is required');
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  INPUT_SCHEMA_VERSION,
  ALLOWED_CHANNELS,
  ALLOWED_INPUT_TYPES,
  buildInteractionInput,
  validateInteractionInput
};
