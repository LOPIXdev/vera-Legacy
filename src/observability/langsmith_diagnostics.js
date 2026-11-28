'use strict';

const crypto = require('crypto');

const REQUIRED_SPAN_NAMES = Object.freeze([
  'inbound_message_received',
  'modality_resolution',
  'active_state_snapshot',
  'cortex_semantic_decision',
  'legacy_route_resolution',
  'tcore_transaction_request',
  'tcore_execution_plan',
  'executor_or_mutation_result',
  'final_response_selection',
  'outbox_summary',
  'owner_failure_summary'
]);

const REQUIRED_SPAN_NAME_SET = new Set(REQUIRED_SPAN_NAMES);

const TRUE_TOKENS = new Set(['1', 'true', 'yes', 'on']);
const MAX_COUNT = 1000000;
const MAX_DURATION_MS = 3600000;
const MAX_TOKEN_LENGTH = 96;

const ALLOWED_FIELD_KINDS = Object.freeze({
  status: 'token',
  decisionStatus: 'token',
  messageType: 'token',
  originalMessageType: 'token',
  modality: 'token',
  effectiveModality: 'token',
  routeIntent: 'token',
  legacyIntent: 'token',
  routeSource: 'token',
  semanticDecision: 'token',
  semanticClass: 'token',
  semanticSource: 'token',
  decisionClass: 'token',
  decisionOwner: 'token',
  mutationOwner: 'token',
  emitter: 'token',
  operation: 'token',
  operationStatus: 'token',
  blockedReason: 'token',
  holdReason: 'token',
  responseFamily: 'token',
  replyKind: 'token',
  outboxStatus: 'token',
  failureStatus: 'token',
  errorToken: 'token',
  userActionType: 'token',
  targetRelation: 'token',
  riskClass: 'token',
  canonicalMutationKind: 'token',
  handledToken: 'token',
  lifecycleStage: 'token',
  pendingType: 'token',
  activeQuestionType: 'token',
  pendingState: 'token',
  finalIntent: 'token',
  hasTranscript: 'boolean',
  activePending: 'boolean',
  activeQuestion: 'boolean',
  pendingCreated: 'boolean',
  pendingConfirmed: 'boolean',
  pendingCancelled: 'boolean',
  writeAttempted: 'boolean',
  deleteAttempted: 'boolean',
  reportAttempted: 'boolean',
  textLength: 'count',
  transcriptLength: 'count',
  count: 'count',
  checkpointCount: 'count',
  durationMs: 'duration',
  sourceRef: 'hashed_ref',
  pendingRef: 'hashed_ref',
  lifecycleRef: 'hashed_ref',
  correlationRef: 'hashed_ref',
  traceRef: 'hashed_ref'
});

const DENYLIST_FIELDS = new Set([
  'rawText',
  'messageText',
  'originalText',
  'userText',
  'prompt',
  'transcript',
  'providerPayload',
  'mediaBytes',
  'phoneNumber',
  'waId',
  'access_token',
  'meta_access_token',
  'gemini_api_key',
  'secret',
  'token',
  'rawMessage',
  'transcribedText',
  'providerUserId',
  'sourceMessageId',
  'mediaId',
  'mediaItemId'
]);

const DENYLIST_PATTERNS = [
  /(^|_)(raw|message|original|user)_?text$/i,
  /(^|_)prompt$/i,
  /(^|_)transcript$/i,
  /(^|_)provider_?payload$/i,
  /(^|_)media_?bytes$/i,
  /(^|_)(phone|phone_number)$/i,
  /(^|_)wa_?id$/i,
  /access_?token/i,
  /gemini_?api_?key/i,
  /bearer/i,
  /secret/i
];

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value);
  if (!text) return null;
  const token = text.slice(0, maxLength || MAX_TOKEN_LENGTH).toLowerCase();
  return /^[a-z0-9_:-]+$/.test(token) ? token : null;
}

function normalizeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(MAX_COUNT, Math.round(num)));
}

function normalizeDuration(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(MAX_DURATION_MS, Math.round(num)));
}

function hashRef(fieldName, value) {
  const text = normalizeText(value);
  if (!text) return null;
  const prefix = normalizeToken(fieldName, 32) || 'ref';
  return `${prefix}_${crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)}`;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return out;
}

function isDeniedFieldName(name) {
  const text = normalizeText(name);
  if (!text) return true;
  if (DENYLIST_FIELDS.has(text)) return true;
  return DENYLIST_PATTERNS.some(pattern => pattern.test(text));
}

function sanitizeFieldValue(fieldName, kind, value) {
  if (kind === 'token') return normalizeToken(value, MAX_TOKEN_LENGTH);
  if (kind === 'boolean') return normalizeBoolean(value);
  if (kind === 'count') return normalizeCount(value);
  if (kind === 'duration') return normalizeDuration(value);
  if (kind === 'hashed_ref') return hashRef(fieldName, value);
  return null;
}

function sanitizeDiagnosticFields(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const out = {};
  for (const [fieldName, value] of Object.entries(src)) {
    if (isDeniedFieldName(fieldName)) continue;
    const kind = ALLOWED_FIELD_KINDS[fieldName];
    if (!kind) continue;
    const sanitized = sanitizeFieldValue(fieldName, kind, value);
    if (sanitized === null || sanitized === undefined) continue;
    out[fieldName] = sanitized;
  }
  return out;
}

function isSupportedDiagnosticSpanName(name) {
  const token = normalizeToken(name, 64);
  return !!(token && REQUIRED_SPAN_NAME_SET.has(token));
}

function isLangSmithDiagnosticsEnabled(options) {
  const opts = isPlainObject(options) ? options : {};
  const explicit = opts.enabled;
  if (typeof explicit === 'boolean') return explicit;
  const explicitToken = normalizeToken(explicit, 8);
  const envToken = normalizeToken(process.env.VERA_LANGSMITH_DIAGNOSTICS, 8)
    || normalizeToken(process.env.LANGSMITH_ENABLED, 8);
  const gateToken = explicitToken || envToken;
  if (!gateToken || !TRUE_TOKENS.has(gateToken)) return false;

  const traceSession = opts.traceSession && typeof opts.traceSession === 'object'
    ? opts.traceSession
    : null;
  const parentRun = opts.parentRun && typeof opts.parentRun.createChild === 'function'
    ? opts.parentRun
    : (traceSession && traceSession.run && typeof traceSession.run.createChild === 'function'
      ? traceSession.run
      : null);

  return !!(parentRun
    && (!traceSession || (traceSession.enabled === true && traceSession.finalized !== true)));
}

function createChildSpan(name, fields, options) {
  if (!isSupportedDiagnosticSpanName(name)) return null;
  if (!isLangSmithDiagnosticsEnabled(options)) return null;

  const opts = isPlainObject(options) ? options : {};
  const traceSession = opts.traceSession && typeof opts.traceSession === 'object'
    ? opts.traceSession
    : null;
  const parentRun = opts.parentRun && typeof opts.parentRun.createChild === 'function'
    ? opts.parentRun
    : (traceSession && traceSession.run && typeof traceSession.run.createChild === 'function'
      ? traceSession.run
      : null);
  if (!parentRun) return null;

  try {
    return parentRun.createChild({
      name,
      run_type: 'chain',
      inputs: compactObject(sanitizeDiagnosticFields(fields)) || { status: 'started' },
      extra: {
        metadata: {
          diagnostic_span: true,
          safe_redaction: true,
          source: 'vera_ls2'
        }
      }
    });
  } catch (_err) {
    return null;
  }
}

function finalizeChildSpan(span, outputFields) {
  if (!span || typeof span.end !== 'function') return false;
  try {
    const sanitizedOutputs = compactObject(sanitizeDiagnosticFields(outputFields)) || { status: 'ok' };
    span.end({ outputs: sanitizedOutputs });
    return true;
  } catch (_err) {
    return false;
  }
}

function resolveOutputFields(result, error, options) {
  const opts = isPlainObject(options) ? options : {};
  const resolver = typeof opts.resolveOutputFields === 'function'
    ? opts.resolveOutputFields
    : null;
  let resolved = {};

  if (resolver) {
    try {
      resolved = resolver(result, error);
    } catch (_err) {
      resolved = { errorToken: 'diagnostic_output_resolution_failed' };
    }
  }

  if (!isPlainObject(resolved)) resolved = {};
  if (error) {
    if (!resolved.status) resolved.status = 'error';
    if (!resolved.errorToken) resolved.errorToken = 'diagnostic_span_error';
  } else if (!resolved.status) {
    resolved.status = 'ok';
  }
  return resolved;
}

function withDiagnosticSpan(name, fields, fn, options) {
  if (typeof fn !== 'function') return undefined;
  const span = createChildSpan(name, fields, options);
  let result;
  try {
    result = fn();
  } catch (err) {
    finalizeChildSpan(span, resolveOutputFields(null, err, options));
    throw err;
  }

  if (result && typeof result.then === 'function') {
    return result.then(value => {
      finalizeChildSpan(span, resolveOutputFields(value, null, options));
      return value;
    }, err => {
      finalizeChildSpan(span, resolveOutputFields(null, err, options));
      throw err;
    });
  }

  finalizeChildSpan(span, resolveOutputFields(result, null, options));
  return result;
}

function recordDiagnosticEvent(name, fields, options) {
  const span = createChildSpan(name, fields, options);
  if (!span) return false;
  return finalizeChildSpan(span, Object.assign({}, fields, { status: 'recorded' }));
}

module.exports = {
  REQUIRED_SPAN_NAMES,
  ALLOWED_FIELD_KINDS,
  DENYLIST_FIELDS,
  isLangSmithDiagnosticsEnabled,
  isSupportedDiagnosticSpanName,
  sanitizeDiagnosticFields,
  withDiagnosticSpan,
  recordDiagnosticEvent
};
