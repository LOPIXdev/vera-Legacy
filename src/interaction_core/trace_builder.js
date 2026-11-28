'use strict';

const crypto = require('crypto');

const SECRET_KEYS = new Set([
  'accessToken',
  'appSecret',
  'authorization',
  'base64',
  'body',
  'cookies',
  'headers',
  'inviteCode',
  'key',
  'mediaUrl',
  'raw',
  'rawBody',
  'rawPayload',
  'responseText',
  'secret',
  'token',
  'url',
  'wa_id'
]);

const TEXT_REDACT_KEYS = new Set([
  'message',
  'normalizedText',
  'questionText',
  'rawText',
  'sourceText',
  'text'
]);

function buildTraceId(prefix) {
  const label = typeof prefix === 'string' && prefix.trim() ? prefix.trim() : 'ic';
  return `${label}_${crypto.randomBytes(6).toString('hex')}`;
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 8);
}

function foldKey(key) {
  return String(key == null ? '' : key);
}

function looksLikeUrl(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function looksLikeBearer(value) {
  return /bearer\s+[a-z0-9._-]+/i.test(String(value || ''));
}

function looksLikeGoogleKey(value) {
  return /AIza[0-9A-Za-z_-]{20,}/.test(String(value || ''));
}

function looksLikeInviteCode(value) {
  return /^VERA-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(String(value || ''));
}

function looksLikePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10;
}

function maskPhone(value) {
  const src = String(value || '');
  const digits = src.replace(/\D/g, '');
  if (digits.length < 10) return src;
  const start = digits.slice(0, 2);
  const end = digits.slice(-2);
  return `${start}******${end} [${shortHash(digits)}]`;
}

function redactString(value, keyHint) {
  const src = String(value == null ? '' : value);
  const key = foldKey(keyHint);
  if (!src) return src;
  if (SECRET_KEYS.has(key)) return `[redacted:${key}]`;
  if (TEXT_REDACT_KEYS.has(key)) return `[redacted:text:${src.length}:${shortHash(src)}]`;
  if (looksLikeInviteCode(src)) return '[redacted:invite_code]';
  if (looksLikeBearer(src)) return '[redacted:authorization]';
  if (looksLikeGoogleKey(src)) return '[redacted:key]';
  if (looksLikeUrl(src)) return '[redacted:url]';
  if (looksLikePhone(src)) return maskPhone(src);
  return src;
}

function sanitizeTraceValue(value, keyHint) {
  if (value == null) return value;
  if (typeof value === 'string') return redactString(value, keyHint);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeTraceValue(item, keyHint));
  }
  if (typeof value !== 'object') return String(value);

  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (entryValue === undefined) continue;
    if (SECRET_KEYS.has(key)) {
      out[key] = `[redacted:${key}]`;
      continue;
    }
    out[key] = sanitizeTraceValue(entryValue, key);
  }
  return out;
}

function buildSafeTrace(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return sanitizeTraceValue({
    traceId: typeof src.traceId === 'string' && src.traceId.trim() ? src.traceId.trim() : buildTraceId('trace'),
    origin: typeof src.origin === 'string' && src.origin.trim() ? src.origin.trim() : 'interaction_core',
    stage: typeof src.stage === 'string' && src.stage.trim() ? src.stage.trim() : 'sandbox_only',
    inputRef: src.inputRef || null,
    safety: src.safety || null,
    lifecycle: src.lifecycle || null,
    pending: src.pending || null,
    notes: Array.isArray(src.notes) ? src.notes.slice(0, 12) : []
  });
}

function summarizeTrace(trace) {
  const safe = sanitizeTraceValue(trace, 'trace');
  return {
    traceId: safe && safe.traceId || null,
    origin: safe && safe.origin || null,
    stage: safe && safe.stage || null,
    lifecycle: safe && safe.lifecycle || null,
    noteCount: Array.isArray(safe && safe.notes) ? safe.notes.length : 0,
    redacted: true
  };
}

module.exports = {
  SECRET_KEYS,
  buildTraceId,
  sanitizeTraceValue,
  buildSafeTrace,
  summarizeTrace
};
