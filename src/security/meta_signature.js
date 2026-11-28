'use strict';

const crypto = require('crypto');

const VALID_MODES = ['disabled', 'optional', 'required'];

function getMetaWebhookSecurityMode(options) {
  const opts = options || {};
  const mode = opts.metaSignatureMode
    || process.env.VERA_META_SIGNATURE_MODE
    || 'disabled';
  return VALID_MODES.includes(mode) ? mode : 'disabled';
}

function normalizeRawBody(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  return Buffer.from(rawBody == null ? '' : String(rawBody), 'utf8');
}

function computeMetaSignature256(rawBody, appSecret) {
  if (!appSecret || typeof appSecret !== 'string') {
    throw new Error('computeMetaSignature256: appSecret required');
  }
  const digest = crypto.createHmac('sha256', appSecret)
    .update(normalizeRawBody(rawBody))
    .digest('hex');
  return `sha256=${digest}`;
}

function verifyMetaSignature256({ rawBody, signatureHeader, appSecret, mode }) {
  const securityMode = VALID_MODES.includes(mode) ? mode : 'required';

  if (securityMode === 'disabled') {
    return { ok: true, error: null, mode: 'disabled', skipped: true };
  }

  const hasHeader = !!(signatureHeader && String(signatureHeader).trim());
  const hasSecret = !!(appSecret && String(appSecret).trim());

  if (securityMode === 'optional' && !hasHeader && !hasSecret) {
    return { ok: true, error: null, mode: 'optional', skipped: true };
  }

  if (!hasHeader) {
    return securityMode === 'optional'
      ? { ok: true, error: null, mode: 'optional', skipped: true, warning: 'signature_missing_optional' }
      : { ok: false, error: 'signature_missing', mode: securityMode };
  }

  if (!hasSecret) {
    return securityMode === 'optional'
      ? { ok: true, error: null, mode: 'optional', skipped: true, warning: 'app_secret_missing_optional' }
      : { ok: false, error: 'app_secret_missing', mode: securityMode };
  }

  const trimmedHeader = String(signatureHeader).trim();
  if (!/^sha256=[a-f0-9]+$/i.test(trimmedHeader)) {
    return { ok: false, error: 'signature_invalid_format', mode: securityMode };
  }

  let computed;
  try {
    computed = computeMetaSignature256(rawBody, appSecret);
  } catch (_) {
    return { ok: false, error: 'signature_compute_failed', mode: securityMode };
  }

  const incoming = Buffer.from(trimmedHeader, 'utf8');
  const expected = Buffer.from(computed, 'utf8');
  const match = incoming.length === expected.length
    && crypto.timingSafeEqual(incoming, expected);

  if (!match) {
    return { ok: false, error: 'signature_mismatch', mode: securityMode };
  }

  return { ok: true, error: null, mode: securityMode };
}

module.exports = {
  VALID_MODES,
  getMetaWebhookSecurityMode,
  computeMetaSignature256,
  verifyMetaSignature256
};
