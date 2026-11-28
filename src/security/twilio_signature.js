'use strict';

// VERA Step 4C: Twilio Signature Security Helper
// Implements Twilio's HMAC-SHA1 request validation algorithm.
// Never logs authToken. Default mode is 'disabled' for local dev.
// Production use requires VERA_TWILIO_SIGNATURE_MODE=required + HTTPS setup.

const crypto = require('crypto');

const VALID_MODES = ['disabled', 'optional', 'required'];

// Resolves the active security mode from options or env.
function getTwilioWebhookSecurityMode(options) {
  const opts = options || {};
  const mode = opts.signatureMode
    || process.env.VERA_TWILIO_SIGNATURE_MODE
    || 'disabled';
  return VALID_MODES.includes(mode) ? mode : 'disabled';
}

// Builds the Twilio signature base string.
// Algorithm: URL + sorted param key/value pairs concatenated (no separator between pairs).
// Assumption: keys sorted ascending, each pair is key+value with no delimiter.
function buildTwilioSignatureBaseString(url, params) {
  if (!url || typeof url !== 'string') {
    throw new Error('buildTwilioSignatureBaseString: url required');
  }
  const p = (params && typeof params === 'object') ? params : {};
  const sortedKeys = Object.keys(p).sort();
  let base = url;
  for (const key of sortedKeys) {
    base += key + (p[key] != null ? String(p[key]) : '');
  }
  return base;
}

// Computes Twilio HMAC-SHA1 signature. authToken is the HMAC key. Never logged.
function computeTwilioSignature(url, params, authToken) {
  if (!authToken || typeof authToken !== 'string') {
    throw new Error('computeTwilioSignature: authToken required (never log this value)');
  }
  const baseString = buildTwilioSignatureBaseString(url, params);
  return crypto.createHmac('sha1', authToken)
    .update(baseString, 'utf8')
    .digest('base64');
}

// Validates a Twilio webhook signature.
// Modes:
//   disabled  — always passes (bypass for local dev)
//   optional  — passes when signature missing; validates when present
//   required  — fails if signature or token missing, fails if mismatch
// authToken is never logged.
function validateTwilioSignature({ url, params, signature, authToken, mode }) {
  const secMode = VALID_MODES.includes(mode) ? mode : 'required';

  if (secMode === 'disabled') {
    return { ok: true, error: null, mode: 'disabled', skipped: true };
  }

  if (!authToken) {
    if (secMode === 'optional') {
      return { ok: true, error: null, mode: 'optional', skipped: true, warning: 'authToken_missing_optional' };
    }
    return { ok: false, error: 'authToken_missing', mode: secMode };
  }

  if (!signature) {
    if (secMode === 'optional') {
      return { ok: true, error: null, mode: 'optional', skipped: true, warning: 'signature_missing_optional' };
    }
    return { ok: false, error: 'signature_missing', mode: secMode };
  }

  if (!url) {
    return { ok: false, error: 'url_required', mode: secMode };
  }

  let computed;
  try {
    computed = computeTwilioSignature(url, params || {}, authToken);
  } catch (e) {
    return { ok: false, error: 'signature_compute_failed', mode: secMode };
  }

  // Timing-safe comparison to prevent timing attacks
  let match = false;
  try {
    const incomingBuf = Buffer.from(signature, 'base64');
    const computedBuf = Buffer.from(computed, 'base64');
    if (incomingBuf.length === computedBuf.length) {
      match = crypto.timingSafeEqual(incomingBuf, computedBuf);
    }
  } catch (_) {
    match = false;
  }

  if (!match) {
    return { ok: false, error: 'signature_mismatch', mode: secMode };
  }

  return { ok: true, error: null, mode: secMode };
}

module.exports = {
  getTwilioWebhookSecurityMode,
  buildTwilioSignatureBaseString,
  computeTwilioSignature,
  validateTwilioSignature,
  VALID_MODES
};
