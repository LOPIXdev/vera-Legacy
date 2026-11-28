'use strict';

// V0.7 Visible SGF LLM Contextual Fallback — default-off, mockable LLM copy adapter.
//
// SOURCE-TEST layer (default-off, live-inert). Provider-agnostic surface that, ONLY when the
// provider gate is llm_live AND a client is supplied, makes ONE bounded attempt to draft a richer
// visible fallback string and returns the strict-JSON-shaped object (or a fail-closed status).
//
// Hard boundaries (proven by the source-test guard):
//   - Default-off: provider mode off => no attempt, deterministic floor downstream.
//   - One bounded attempt with a safe timeout (no dangling timer / unhandled rejection).
//   - Strict JSON object only: rejects markdown fences / prose wrappers / non-objects / unknown
//     top-level keys / missing-or-non-boolean claim flags / low confidence.
//   - Source tests use an INJECTED mock client only. No live fetch/SDK/network unless a future
//     explicit live path is wired; no package dependency.
//   - Never imports provider webhook/transport/channel/outbox modules. Never writes state. Never
//     includes raw user text / gist / prompt / response in diagnostics.

const {
  getSgfVisibleCopyProviderMode,
  resolveSgfVisibleCopyTimeoutMs,
  PROVIDER_MODE_OFF,
  PROVIDER_MODE_LLM_LIVE,
  PROHIBITED_CLAIM_CLASSES
} = require('./semantic_graceful_fallback_visible_copy_evidence');

const ADAPTER_SCHEMA_VERSION = 'semantic_graceful_fallback_visible_copy_llm_adapter.v1';
const TIMEOUT_ERROR_CODE = 'sgf_visible_copy_timeout';

const STATUS_DISABLED = 'disabled';
const STATUS_UNAVAILABLE = 'unavailable';
const STATUS_PROVIDER_RETURNED = 'provider_returned';
const STATUS_REJECTED_PARSE = 'rejected_parse';
const STATUS_REJECTED_SHAPE = 'rejected_shape';
const STATUS_LOW_CONFIDENCE = 'low_confidence';
const STATUS_TIMEOUT = 'timeout';
const STATUS_PROVIDER_ERROR = 'provider_error';

const REQUEST_SCHEMA_VERSION = 'semantic_graceful_fallback_visible_copy_request.v1';

const STRICT_TOP_LEVEL_KEYS = Object.freeze([
  'copy',
  'copyClass',
  'reason',
  'claimsReport',
  'claimsNoData',
  'claimsCurrentPeriod',
  'claimsPeriodAsFact',
  'claimsProviderAction',
  'claimsStateWrite',
  'asksClarification',
  'supportedTaskRedirect',
  'echoesUserText',
  'safetyBoundary',
  'confidence'
]);

const CLAIM_FLAG_KEYS = Object.freeze([
  'claimsReport',
  'claimsNoData',
  'claimsCurrentPeriod',
  'claimsPeriodAsFact',
  'claimsProviderAction',
  'claimsStateWrite'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function resolveInjectedClient(options) {
  const src = isPlainObject(options) ? options : {};
  return src.sgfVisibleCopyClient || src.client || null;
}

// Build the bounded provider request. Carries only the bounded evidence enums/flags + an optional
// already-sanitized gist. Never carries raw payloads, ids, tokens, or the raw user message.
function buildVisibleCopyRequest(evidence, timeoutMs) {
  const src = isPlainObject(evidence) ? evidence : {};
  const request = {
    schemaVersion: REQUEST_SCHEMA_VERSION,
    task: 'sgf_visible_fallback_copy',
    locale: 'tr',
    family: src.family || null,
    direction: src.direction || null,
    reason: src.reason || null,
    copyClass: src.copyClass || null,
    requiresClarification: src.requiresClarification === true,
    maxSentences: Number.isInteger(src.maxSentences) ? src.maxSentences : 2,
    prohibitedClaims: Array.isArray(src.prohibitedClaims)
      ? src.prohibitedClaims.slice()
      : PROHIBITED_CLAIM_CLASSES.slice(),
    responseContract: STRICT_TOP_LEVEL_KEYS.slice(),
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : null
  };
  // Only a pre-sanitized gist may ever be forwarded, and only if present.
  if (typeof src.sanitizedUserGist === 'string' && src.sanitizedUserGist) {
    request.sanitizedUserGist = src.sanitizedUserGist;
  }
  return request;
}

function callClient(client, request) {
  if (typeof client === 'function') return client(request);
  if (client && typeof client.generateVisibleCopy === 'function') return client.generateVisibleCopy(request);
  if (client && typeof client.complete === 'function') return client.complete(request);
  if (client && typeof client.generate === 'function') return client.generate(request);
  throw new Error('sgf_visible_copy_client_invalid');
}

// One bounded attempt with a hard timeout; the timer is always cleared in finally.
async function raceWithTimeout(promiseFactory, timeoutMs) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(promiseFactory),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(TIMEOUT_ERROR_CODE);
          err.code = TIMEOUT_ERROR_CODE;
          reject(err);
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Strict JSON object parse + shape gate. Accepts a plain object directly (mock client) or a JSON
// string (rejecting markdown fences / prose wrappers). Returns { status, output }.
function parseStrictJsonObject(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return { status: STATUS_REJECTED_PARSE, output: null };
    if (/```/.test(text)) return { status: STATUS_REJECTED_PARSE, output: null };
    if (!(text.startsWith('{') && text.endsWith('}'))) return { status: STATUS_REJECTED_PARSE, output: null };
    try {
      value = JSON.parse(text);
    } catch (_err) {
      return { status: STATUS_REJECTED_PARSE, output: null };
    }
  }
  if (!isPlainObject(value)) return { status: STATUS_REJECTED_SHAPE, output: null };

  for (const key of Object.keys(value)) {
    if (!STRICT_TOP_LEVEL_KEYS.includes(key)) return { status: STATUS_REJECTED_SHAPE, output: null };
  }
  if (typeof value.copy !== 'string' || !value.copy.trim()) return { status: STATUS_REJECTED_SHAPE, output: null };
  for (const flag of CLAIM_FLAG_KEYS) {
    if (typeof value[flag] !== 'boolean') return { status: STATUS_REJECTED_SHAPE, output: null };
  }
  if (typeof value.echoesUserText !== 'boolean') return { status: STATUS_REJECTED_SHAPE, output: null };
  if (value.confidence === 'low') return { status: STATUS_LOW_CONFIDENCE, output: null };

  return { status: STATUS_PROVIDER_RETURNED, output: value };
}

function createSgfVisibleCopyAdapter(options) {
  const src = isPlainObject(options) ? options : {};
  const providerMode = getSgfVisibleCopyProviderMode(
    src.providerMode != null ? src.providerMode : (src.env != null ? src.env : process.env)
  );
  const timeoutMs = resolveSgfVisibleCopyTimeoutMs(
    src.timeoutMs != null ? src.timeoutMs : (src.env != null ? src.env : process.env)
  );
  const client = resolveInjectedClient(src);

  return {
    schemaVersion: ADAPTER_SCHEMA_VERSION,
    providerMode,
    timeoutMs,
    hasClient: !!client,
    async generateVisibleCopy(evidence) {
      if (providerMode !== PROVIDER_MODE_LLM_LIVE) {
        return { status: STATUS_DISABLED, output: null };
      }
      if (!client) {
        // Source tests must inject a client; with no client there is no live network fallback.
        return { status: STATUS_UNAVAILABLE, output: null };
      }
      if (!isPlainObject(evidence)) {
        return { status: STATUS_UNAVAILABLE, output: null };
      }
      const request = buildVisibleCopyRequest(evidence, timeoutMs);
      try {
        const raw = await raceWithTimeout(() => callClient(client, request), timeoutMs);
        return parseStrictJsonObject(raw);
      } catch (err) {
        if (err && err.code === TIMEOUT_ERROR_CODE) return { status: STATUS_TIMEOUT, output: null };
        return { status: STATUS_PROVIDER_ERROR, output: null };
      }
    }
  };
}

module.exports = {
  ADAPTER_SCHEMA_VERSION,
  REQUEST_SCHEMA_VERSION,
  TIMEOUT_ERROR_CODE,
  STATUS_DISABLED,
  STATUS_UNAVAILABLE,
  STATUS_PROVIDER_RETURNED,
  STATUS_REJECTED_PARSE,
  STATUS_REJECTED_SHAPE,
  STATUS_LOW_CONFIDENCE,
  STATUS_TIMEOUT,
  STATUS_PROVIDER_ERROR,
  STRICT_TOP_LEVEL_KEYS,
  PROVIDER_MODE_OFF,
  PROVIDER_MODE_LLM_LIVE,
  buildVisibleCopyRequest,
  parseStrictJsonObject,
  createSgfVisibleCopyAdapter
};
