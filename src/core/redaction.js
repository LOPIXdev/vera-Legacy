'use strict';

const crypto = require('crypto');

const INVITE_CODE_RE = /^VERA-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;
const OMIT_KEYS = new Set([
  'accessToken',
  'appSecret',
  'authorization',
  'base64',
  'binary',
  'body',
  'bytes',
  'contacts',
  'headers',
  'messages',
  'mediaBytes',
  'mediaLocalPath',
  'raw',
  'rawBody',
  'rawPayload',
  'recipient_id',
  'signedUrl',
  'url',
  'wa_id',
  'verifyToken'
]);
const REDACT_TEXT_KEYS = new Set([
  'caption',
  'message',
  'messageBody',
  'rawMessage',
  'rawText',
  'responseText',
  'sourceText',
  'text',
  'transcribedText'
]);
const MASK_IDENTITY_KEYS = new Set([
  'from',
  'phone',
  'providerUserId',
  'recipientId',
  'to',
  'usedByIdentity'
]);
const MASK_INVITE_KEYS = new Set([
  'code',
  'createdByCode',
  'inviteCode',
  'usedInviteCode'
]);

function shortFingerprint(value) {
  if (value == null) return null;
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 8);
}

function maskMiddle(value, keepStart, keepEnd) {
  const src = String(value || '');
  if (!src) return '';
  const total = src.length;
  const start = Math.max(0, Math.min(keepStart, total));
  const end = Math.max(0, Math.min(keepEnd, total - start));
  const hidden = total - start - end;
  if (hidden <= 0) return src;
  return `${src.slice(0, start)}${'•'.repeat(hidden)}${src.slice(total - end)}`;
}

function maskInviteCode(code) {
  if (code == null) return null;
  const src = String(code).trim().toUpperCase();
  if (!src) return '';
  const match = src.match(/^([A-Z]+)-([A-Z0-9]+)-([A-Z0-9]+)$/);
  if (!match) return maskMiddle(src, 2, 2);
  return `${match[1]}-${maskMiddle(match[2], 2, 0)}-${maskMiddle(match[3], 0, 2)}`;
}

function maskProviderUserId(value) {
  if (value == null) return null;
  const src = String(value).trim();
  if (!src) return '';
  if (src.includes(':')) {
    const idx = src.indexOf(':');
    return `${src.slice(0, idx)}:${maskProviderUserId(src.slice(idx + 1))}`;
  }
  if (src.length <= 4) return maskMiddle(src, 1, 1);
  return `${maskMiddle(src, 2, 2)} [${shortFingerprint(src)}]`;
}

function redactTextForAudit(text) {
  if (text == null) return null;
  const src = String(text);
  if (!src.trim()) return null;
  return `[redacted:${src.length} chars fp:${shortFingerprint(src)}]`;
}

function looksSensitiveUrl(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function looksIdentityReference(value) {
  return /^[a-z0-9_+-]+:.+$/i.test(String(value || ''));
}

function sanitizePrimitiveString(value, keyHint) {
  if (REDACT_TEXT_KEYS.has(keyHint)) return redactTextForAudit(value);
  if (MASK_IDENTITY_KEYS.has(keyHint)) return maskProviderUserId(value);
  if (MASK_INVITE_KEYS.has(keyHint) && INVITE_CODE_RE.test(String(value || ''))) {
    return maskInviteCode(value);
  }
  if (INVITE_CODE_RE.test(String(value || ''))) return maskInviteCode(value);
  if (looksSensitiveUrl(value)) return '[redacted:url]';
  if (keyHint === 'messagePreviewRedacted') return redactTextForAudit(value);
  if (looksIdentityReference(value) && keyHint !== 'type' && keyHint !== 'source') {
    return maskProviderUserId(value);
  }
  return value;
}

function safeJsonForAudit(value, keyHint) {
  if (value == null) return value;
  if (typeof value === 'string') return sanitizePrimitiveString(value, keyHint || '');
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(item => safeJsonForAudit(item, keyHint));
  }

  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (entryValue === undefined) continue;
    if (OMIT_KEYS.has(key)) continue;
    const sanitized = safeJsonForAudit(entryValue, key);
    if (sanitized !== undefined) out[key] = sanitized;
  }
  return out;
}

function buildSafeAuditEvent(event) {
  const evt = event && typeof event === 'object' ? event : {};
  const previewSource = evt.rawMessage || evt.transcribedText || null;
  const out = {
    eventId: evt.eventId || null,
    timestamp: evt.timestamp || null,
    type: evt.type || null,
    source: evt.source || null,
    userId: evt.userId || null,
    provider: evt.provider || null,
    providerUserIdMasked: evt.providerUserId ? maskProviderUserId(evt.providerUserId) : null,
    messageType: evt.messageType || null
  };

  const preview = redactTextForAudit(previewSource);
  if (preview) out.messagePreviewRedacted = preview;

  const parsed = safeJsonForAudit(evt.parsed, 'parsed');
  const semantic = safeJsonForAudit(evt.semantic, 'semantic');
  const result = safeJsonForAudit(evt.result, 'result');
  if (parsed != null) out.parsed = parsed;
  if (semantic != null) out.semantic = semantic;
  if (result != null) out.result = result;

  const possibleCode = (evt.parsed && evt.parsed.code)
    || (evt.result && evt.result.createdByCode)
    || null;
  if (possibleCode && INVITE_CODE_RE.test(String(possibleCode))) {
    out.inviteCodeMasked = maskInviteCode(possibleCode);
  }

  return out;
}

module.exports = {
  INVITE_CODE_RE,
  shortFingerprint,
  maskInviteCode,
  maskProviderUserId,
  redactTextForAudit,
  safeJsonForAudit,
  buildSafeAuditEvent
};
