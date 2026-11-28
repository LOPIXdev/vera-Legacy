'use strict';

const asyncHooks = require('async_hooks');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 'vera.local_structured_trace.v1';
const TRACE_MODE_OFF = 'off';
const TRACE_MODE_TRACE_ONLY = 'trace_only';
const DEFAULT_TRACE_RELATIVE_PATH = path.join('runtime', 'local_structured_trace', 'events.jsonl');
const RECOMMENDED_MAX_EVENT_BYTES = 4096;
const HARD_MAX_EVENT_BYTES = 6144;

const ALLOWED_CHECKPOINTS = new Set([
  'webhook_received',
  'outbound_send_attempt',
  'outbound_send_result',
  'processMessageAsync_enter',
  'gate_snapshot',
  'effective_route_resolved',
  'semantic_runtime_start',
  'semantic_runtime_skipped_reason',
  'semantic_runtime_result',
  'rp13_delegation_start',
  'rp13_delegation_result',
  'usfg_start',
  'usfg_input_summary',
  'usfg_policy_selected',
  'usfg_result',
  'usfg_no_apply_reason',
  'deterministic_report_renderer_result',
  'final_response_selected',
  'canonical_mutation_check',
  'adapter_call_start',
  'adapter_call_result',
  'capability_summary',
  'report_target_summary',
  'report_candidate_projection_start',
  'report_candidate_projection_result',
  'safety_boundary_evidence_materialized',
  'safety_boundary_owner_check',
  'safety_boundary_owner_selected',
  'safety_boundary_owner_blocked',
  'usfg_safety_policy_selected',
  'safety_boundary_final_response_selected'
]);

const TOKEN_FIELDS = new Set([
  'provider',
  'route',
  'routeSource',
  'messageType',
  'inboundMessageType',
  'localStructuredTraceMode',
  'reportPromotionMode',
  'shadowMode',
  'capabilityAdapterMode',
  'responseOwner',
  'effectiveRoute',
  'finalRoute',
  'intent',
  'capabilityToken',
  'reportTarget',
  'reportTargetProvenance',
  'reportCandidateSummary',
  'reportCandidateProvenance',
  'reportQualityFinalizationPeriodEvidenceVersion',
  'reportQualityFinalizationNoDataPeriodKind',
  'reportQualityFinalizationNoDataTarget',
  'reportQualityFinalizationNoDataPeriodStart',
  'reportQualityFinalizationNoDataPeriodEnd',
  'reportQualityFinalizationNoDataSource',
  'reportQualityFinalizationNoDataReason',
  'reportQualityFinalizationRp13Decision',
  'reportQualityFinalizationRequestedPeriodKind',
  'reportQualityFinalizationPeriodBindingStatus',
  'reportQualityFinalizationNoDataSafetyReason',
  'reason',
  'failureReason',
  'status',
  'mode',
  'outboundMode',
  'outboundProvider',
  'writePolicy',
  'canonicalMutationKind',
  'semanticCapabilityStatus',
  'adapterStatus',
  'requestMode',
  'deterministicBoundary',
  'responseSource',
  'duplicateHint',
  'retryHint',
  'semanticFinalizationMode',
  'policy',
  'policyReason',
  'policyFinalRoute',
  'noApplyReason',
  'currentOwner',
  'currentRoute',
  'safetyBoundary',
  'safetyBoundaryProvenance',
  'responsePolicy',
  'confidence',
  'blockedReason',
  'rawDecisionPresence',
  'rawDecisionValidationFamily',
  'preNormalizationCapability',
  'preNormalizationConfidenceBucket',
  'preNormalizationReportTarget',
  'normalizationStatus',
  'failCloseReasonFamily',
  'adapterRequestMode',
  'adapterSelectedRequestMode',
  'adapterSchemaAttemptOutcomeFamily',
  'adapterSchemaAttemptHttpStatusFamily',
  'adapterFallbackFromMode',
  'adapterFallbackToMode',
  'adapterTerminalRequestMode',
  'targetedExtractorStatus',
  'targetedExtractorFailureFamily',
  'targetedExtractorConfidenceBucket',
  'targetedExtractorReportTarget',
  'targetedExtractorMergeStatus',
  'targetedExtractorRequestMode',
  'targetedExtractorSchemaAttemptOutcomeFamily',
  'targetedExtractorSchemaAttemptHttpStatusFamily',
  'targetedExtractorElapsedMsBucket',
  'targetedRequestFingerprintVersion',
  'targetedProviderNameToken',
  'targetedModelToken',
  'targetedRequestMode',
  'targetedTimeoutSource',
  'targetedProviderClientKind',
  'targetedProviderClientSource',
  'targetedProviderClientInterface',
  'targetedCredentialPresenceToken',
  'targetedAllowLiveNetworkToken',
  'targetedClientTransportToken',
  'targetedClientTimeoutSource',
  'targetedElapsedMsBucket',
  'targetedRequestBuildMsBucket',
  'targetedProviderCallMsBucket',
  'targetedParseMsBucket',
  'targetedAbortReasonFamily',
  'targetedTimerDriftMsBucket',
  'targetedEventLoopLagMsBucket',
  'targetedExecutionContext',
  'firstPassAdapterElapsedMsBucket',
  'firstPassAdapterStatusFamily',
  'serviceUptimeBucket'
]);

const BOOLEAN_FIELDS = new Set([
  'ok',
  'evaluated',
  'localOnly',
  'promoteNow',
  'eligible',
  'wouldPromote',
  'dataPresent',
  'metadataCoherent',
  'behaviorVisible',
  'userVisibleReplyChanged',
  'responseOwnershipChanged',
  'applied',
  'wouldApply',
  'activePending',
  'activeQuestion',
  'hasSemanticCapabilitySummary',
  'hasReportCandidate',
  'hasSafetyBoundarySummary',
  'requiresUrgentCareLanguage',
  'noDiagnosis',
  'noTreatmentInstruction',
  'pendingPreserved',
  'activeQuestionPreserved',
  'capabilityApiKeyPresent',
  'preNormalizationReportContractPresence',
  'preNormalizationRequestedPeriodPresence',
  'lowConfidenceApplied',
  'adapterAttemptLadderObserved',
  'adapterSchemaFallbackObserved',
  'targetedExtractorTriggered',
  'targetedExtractorContractPresence',
  'targetedExtractorRequestedPeriodPresence',
  'targetedExtractorPromotionInputPresence',
  'targetedExtractorProviderAttempted',
  'targetedAbortSignalFired',
  'targetedStartedAfterFirstPass',
  'reportQualityFinalizationObserved',
  'reportQualityFinalizationCurrentDayFramingAllowed',
  'reportQualityFinalizationIsCurrentPeriodExplicit',
  'reportQualityFinalizationNoDataPeriodSupported',
  'truncated'
]);

const INTEGER_FIELDS = new Set([
  'textLength',
  'responseTextLength',
  'outboundTextLength',
  'timeoutMs',
  'elapsedMs',
  'statusCode',
  'duplicateCount',
  'adapterAttemptCount',
  'targetedExtractorSchemaBytes',
  'targetedExtractorTimeoutMs',
  'targetedSchemaBytes',
  'targetedTimeoutMs'
]);

const ARRAY_TOKEN_FIELDS = new Set([
  'reasonCodes',
  'failureReasons',
  'missingRequiredContractFieldFamily',
  'adapterAttemptedModes'
]);

const HASH_OUTPUT_FIELDS = new Set([
  'providerMessageHash',
  'providerDeliveryHash',
  'providerEventHash',
  'textHash10',
  'responseTextHash10',
  'outboundTextHash10',
  'outboundPayloadHash10'
]);

const HASH_PREFIX_FIELDS = new Set([
  'targetedSchemaHashPrefix',
  'targetedPromptHashPrefix',
  'targetedRequestBodyHashPrefix',
  'targetedGenerationConfigHashPrefix',
  'targetedSafetySettingsHashPrefix'
]);

const SAFE_DIAGNOSTIC_TOKENS = new Set([
  'closure_secret_only'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
}

function normalizeTraceMode(value) {
  const token = normalizeToken(value, 32);
  if (token === TRACE_MODE_TRACE_ONLY) return TRACE_MODE_TRACE_ONLY;
  return TRACE_MODE_OFF;
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 80).toLowerCase();
  if (!/^[a-z0-9_.:-]+$/i.test(bounded)) return null;
  if (SAFE_DIAGNOSTIC_TOKENS.has(bounded)) return bounded;
  if (isSuspiciousValue(bounded)) return null;
  return bounded;
}

function normalizeLabel(value, maxLength) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 96);
  if (isSuspiciousValue(bounded)) return null;
  return bounded;
}

function normalizeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeInteger(value, maxValue) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.max(0, Math.round(parsed));
  const ceiling = Number.isFinite(maxValue) ? maxValue : 1000000000;
  return Math.min(rounded, ceiling);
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

function firstPresent() {
  for (const value of arguments) {
    if (value !== null && value !== undefined && value !== '') return value;
  }
  return null;
}

function safeStableSerialize(value, depth) {
  const maxDepth = depth == null ? 4 : depth;
  if (maxDepth <= 0) {
    if (Array.isArray(value)) return '[array]';
    if (isPlainObject(value)) return '[object]';
    return normalizeText(value) || '';
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => safeStableSerialize(item, maxDepth - 1)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${key}:${safeStableSerialize(value[key], maxDepth - 1)}`).join(',')}}`;
  }
  return normalizeText(value) || '';
}

function hashHex(value, size) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex').slice(0, size || 20);
}

function hashRef(prefix, value, size) {
  const text = normalizeText(value);
  if (!text) return null;
  return `${prefix}_${hashHex(text, size || 10)}`;
}

function hashPayload(value, size) {
  if (value == null) return null;
  if (typeof value === 'string') return hashHex(value, size || 10);
  return hashHex(safeStableSerialize(value, 4), size || 10);
}

function isSuspiciousValue(value) {
  if (value == null) return false;
  const text = String(value);
  return /\b\d{10,}\b/.test(text)
    || /\b(?:wa_id|whatsapp:\+|authorization|bearer|token|secret|api[_-]?key|access[_-]?token|app[_-]?secret)\b/i.test(text)
    || /\b(?:META_ACCESS_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|META_APP_SECRET)\b/i.test(text)
    || /wamid\./i.test(text)
    || /[A-Za-z0-9+/=]{96,}/.test(text);
}

function normalizeHashField(value, prefix) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, 80).toLowerCase();
  if (!/^[a-z0-9_:-]+$/.test(bounded)) return null;
  if (prefix && !bounded.startsWith(prefix)) return null;
  return bounded;
}

function normalizeHashPrefixField(value) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, 32).toLowerCase();
  return /^[a-f0-9]{8,16}$/.test(bounded) ? bounded : null;
}

function normalizeReasonArray(value) {
  if (!Array.isArray(value)) return null;
  const out = value
    .map(item => normalizeToken(item, 64))
    .filter(Boolean)
    .slice(0, 8);
  return out.length ? out : null;
}

function resolveMode(options) {
  const opts = isPlainObject(options) ? options : {};
  if (opts.mode != null) return normalizeTraceMode(opts.mode);
  if (opts.traceMode != null) return normalizeTraceMode(opts.traceMode);
  return normalizeTraceMode(process.env.VERA_LOCAL_STRUCTURED_TRACE_MODE);
}

function resolveRunId(options) {
  const opts = isPlainObject(options) ? options : {};
  return normalizeLabel(
    opts.runId != null
      ? opts.runId
      : opts.traceRunId != null
        ? opts.traceRunId
        : process.env.VERA_LOCAL_STRUCTURED_TRACE_RUN_ID,
    80
  );
}

function resolveOutputPath(options) {
  const opts = isPlainObject(options) ? options : {};
  if (opts.outputPath) return path.resolve(String(opts.outputPath));
  const rootDir = opts.rootDir ? path.resolve(String(opts.rootDir)) : process.cwd();
  return path.join(rootDir, DEFAULT_TRACE_RELATIVE_PATH);
}

function isLocalStructuredTraceEnabled(options) {
  return resolveMode(options) === TRACE_MODE_TRACE_ONLY;
}

function buildLocalTraceId(parts) {
  const seed = safeStableSerialize(parts, 6);
  if (!seed) return null;
  return `lst_${hashHex(seed, 20)}`;
}

function deriveTextHash10(payload) {
  if (normalizeHashField(payload.textHash10, null)) {
    return normalizeHashField(payload.textHash10, null);
  }
  const text = firstPresent(payload.text, payload.rawText, payload.message);
  return typeof text === 'string' && text
    ? hashHex(text, 10)
    : null;
}

function deriveResponseTextHash10(payload) {
  if (normalizeHashField(payload.responseTextHash10, null)) {
    return normalizeHashField(payload.responseTextHash10, null);
  }
  const rawHash = normalizeText(payload.responseTextSha256);
  if (rawHash && /^[a-f0-9]{20,}$/i.test(rawHash)) return rawHash.slice(0, 10).toLowerCase();
  const text = firstPresent(payload.responseText, payload.responseBody);
  return typeof text === 'string' && text
    ? hashHex(text, 10)
    : null;
}

function deriveOutboundTextHash10(payload) {
  if (normalizeHashField(payload.outboundTextHash10, null)) {
    return normalizeHashField(payload.outboundTextHash10, null);
  }
  const text = firstPresent(payload.outboundText, payload.outboundBody);
  return typeof text === 'string' && text
    ? hashHex(text, 10)
    : null;
}

function deriveOutboundPayloadHash10(payload) {
  if (normalizeHashField(payload.outboundPayloadHash10, null)) {
    return normalizeHashField(payload.outboundPayloadHash10, null);
  }
  const rawHash = normalizeText(payload.outboundPayloadSha256);
  if (rawHash && /^[a-f0-9]{20,}$/i.test(rawHash)) return rawHash.slice(0, 10).toLowerCase();
  if (payload.outboundPayload == null) return null;
  return hashPayload(payload.outboundPayload, 10);
}

function deriveProviderMessageHash(payload) {
  const existing = normalizeHashField(payload.providerMessageHash, null);
  if (existing) return existing;
  const raw = firstPresent(payload.providerMessageId, payload.sourceMessageId, payload.messageId);
  return raw ? hashRef('msg', raw, 10) : null;
}

function deriveProviderDeliveryHash(payload) {
  const existing = normalizeHashField(payload.providerDeliveryHash, null);
  if (existing) return existing;
  if (normalizeHashField(payload.providerDeliveryKeyHash, null)) {
    return normalizeHashField(payload.providerDeliveryKeyHash, null);
  }
  const raw = firstPresent(payload.providerDeliveryId, payload.deliveryId);
  return raw ? hashRef('delivery', raw, 10) : null;
}

function deriveProviderEventHash(payload) {
  const existing = normalizeHashField(payload.providerEventHash, null);
  if (existing) return existing;
  const rawId = firstPresent(payload.providerEventId, payload.eventId);
  if (rawId) return hashRef('event', rawId, 10);
  if (payload.providerEventPayload != null) return `event_${hashPayload(payload.providerEventPayload, 10)}`;
  return null;
}

function buildEventCore(checkpoint, payload) {
  const src = isPlainObject(payload) ? payload : {};
  const createdAtUtc = normalizeText(src.createdAtUtc) || new Date().toISOString();
  const runId = normalizeLabel(src.runId, 80);
  const traceId = normalizeHashField(src.traceId, 'lst_')
    || buildLocalTraceId({
      provider: src.provider,
      route: src.route,
      messageType: src.messageType || src.inboundMessageType,
      providerUserId: src.providerUserId,
      providerMessageId: src.providerMessageId || src.messageId || src.sourceMessageId,
      providerDeliveryId: src.providerDeliveryId || src.providerDeliveryKeyHash,
      providerEventId: src.providerEventId || src.eventId,
      text: firstPresent(src.text, src.rawText, src.message),
      textHash10: src.textHash10
    });
  const event = {
    schemaVersion: SCHEMA_VERSION,
    createdAtUtc,
    checkpoint
  };

  if (runId) event.runId = runId;
  if (traceId) event.traceId = traceId;
  return event;
}

function sanitizeLocalTraceEvent(checkpoint, payload) {
  const checkpointToken = normalizeToken(checkpoint, 64);
  if (!checkpointToken || !ALLOWED_CHECKPOINTS.has(checkpointToken)) return null;

  const src = isPlainObject(payload) ? payload : {};
  const event = buildEventCore(checkpointToken, src);
  const executionAsyncId = typeof asyncHooks.executionAsyncId === 'function'
    ? asyncHooks.executionAsyncId()
    : null;
  const triggerAsyncId = typeof asyncHooks.triggerAsyncId === 'function'
    ? asyncHooks.triggerAsyncId()
    : null;

  if (Number.isInteger(executionAsyncId) && executionAsyncId >= 0) event.asyncExecutionId = executionAsyncId;
  if (Number.isInteger(triggerAsyncId) && triggerAsyncId >= 0) event.asyncTriggerId = triggerAsyncId;

  for (const field of TOKEN_FIELDS) {
    const value = normalizeToken(src[field], 80);
    if (value != null) event[field] = value;
  }
  for (const field of BOOLEAN_FIELDS) {
    const value = normalizeBoolean(src[field]);
    if (value != null) event[field] = value;
  }
  for (const field of INTEGER_FIELDS) {
    const value = normalizeInteger(src[field], field.endsWith('Length') ? 1000000 : 600000);
    if (value != null) event[field] = value;
  }
  for (const field of ARRAY_TOKEN_FIELDS) {
    const value = normalizeReasonArray(src[field]);
    if (value) event[field] = value;
  }

  const providerMessageHash = deriveProviderMessageHash(src);
  if (providerMessageHash) event.providerMessageHash = providerMessageHash;

  const providerDeliveryHash = deriveProviderDeliveryHash(src);
  if (providerDeliveryHash) event.providerDeliveryHash = providerDeliveryHash;

  const providerEventHash = deriveProviderEventHash(src);
  if (providerEventHash) event.providerEventHash = providerEventHash;

  const textHash10 = deriveTextHash10(src);
  if (textHash10) event.textHash10 = textHash10;
  if (event.textLength == null) {
    const rawText = firstPresent(src.text, src.rawText, src.message);
    if (typeof rawText === 'string') event.textLength = normalizeInteger(rawText.length, 1000000);
  }

  const responseTextHash10 = deriveResponseTextHash10(src);
  if (responseTextHash10) event.responseTextHash10 = responseTextHash10;
  if (event.responseTextLength == null) {
    const rawText = firstPresent(src.responseText, src.responseBody);
    if (typeof rawText === 'string') {
      event.responseTextLength = normalizeInteger(rawText.length, 1000000);
    } else if (src.responseTextCharCount != null) {
      event.responseTextLength = normalizeInteger(src.responseTextCharCount, 1000000);
    }
  }

  const outboundTextHash10 = deriveOutboundTextHash10(src);
  if (outboundTextHash10) event.outboundTextHash10 = outboundTextHash10;
  if (event.outboundTextLength == null) {
    const outboundText = firstPresent(src.outboundText, src.outboundBody);
    if (typeof outboundText === 'string') {
      event.outboundTextLength = normalizeInteger(outboundText.length, 1000000);
    }
  }

  const outboundPayloadHash10 = deriveOutboundPayloadHash10(src);
  if (outboundPayloadHash10) event.outboundPayloadHash10 = outboundPayloadHash10;

  for (const field of HASH_PREFIX_FIELDS) {
    const value = normalizeHashPrefixField(src[field]);
    if (value) event[field] = value;
  }

  const serialized = JSON.stringify(event);
  const serializedBytes = Buffer.byteLength(serialized, 'utf8');
  if (serializedBytes <= RECOMMENDED_MAX_EVENT_BYTES) return event;

  const compacted = compactObject({
    schemaVersion: SCHEMA_VERSION,
    createdAtUtc: event.createdAtUtc,
    checkpoint: event.checkpoint,
    runId: event.runId,
    traceId: event.traceId,
    asyncExecutionId: event.asyncExecutionId,
    asyncTriggerId: event.asyncTriggerId,
    provider: event.provider,
    route: event.route,
    messageType: event.messageType || event.inboundMessageType,
    providerMessageHash: event.providerMessageHash,
    providerDeliveryHash: event.providerDeliveryHash,
    providerEventHash: event.providerEventHash,
    textHash10: event.textHash10,
    textLength: event.textLength,
    responseTextHash10: event.responseTextHash10,
    responseTextLength: event.responseTextLength,
    outboundTextHash10: event.outboundTextHash10,
    outboundTextLength: event.outboundTextLength,
    outboundPayloadHash10: event.outboundPayloadHash10,
    truncated: true
  });
  const compactedSerialized = JSON.stringify(compacted);
  if (Buffer.byteLength(compactedSerialized, 'utf8') <= HARD_MAX_EVENT_BYTES) {
    return compacted;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    createdAtUtc: event.createdAtUtc,
    checkpoint: event.checkpoint,
    traceId: event.traceId || null,
    truncated: true
  };
}

function appendLocalTraceEvent(checkpoint, payload, options) {
  try {
    const opts = isPlainObject(options) ? options : {};
    if (!isLocalStructuredTraceEnabled(opts)) {
      return { ok: true, written: false, mode: resolveMode(opts) };
    }
    const mergedPayload = Object.assign({}, isPlainObject(payload) ? payload : {}, {
      runId: firstPresent(
        payload && payload.runId,
        opts.runId,
        opts.traceRunId,
        resolveRunId(opts)
      )
    });
    const event = sanitizeLocalTraceEvent(checkpoint, mergedPayload);
    if (!event) return { ok: true, written: false, mode: TRACE_MODE_TRACE_ONLY, reason: 'checkpoint_not_allowed' };
    const outputPath = resolveOutputPath(opts);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.appendFileSync(outputPath, JSON.stringify(event) + '\n', 'utf8');
    return { ok: true, written: true, mode: TRACE_MODE_TRACE_ONLY, outputPath };
  } catch (_err) {
    return { ok: false, written: false, mode: resolveMode(options) };
  }
}

function makeLocalTraceContext(input) {
  const src = isPlainObject(input) ? input : {};
  const payload = {
    traceId: src.traceId,
    runId: src.runId,
    provider: src.provider,
    route: src.route,
    messageType: src.messageType,
    inboundMessageType: src.inboundMessageType,
    providerUserId: src.providerUserId,
    providerMessageId: src.providerMessageId || src.messageId || src.sourceMessageId,
    providerDeliveryId: src.providerDeliveryId,
    providerDeliveryKeyHash: src.providerDeliveryKeyHash,
    providerEventId: src.providerEventId || src.eventId,
    providerEventPayload: src.providerEventPayload,
    text: src.text,
    rawText: src.rawText,
    message: src.message
  };
  const sanitized = sanitizeLocalTraceEvent('webhook_received', payload) || {};
  return compactObject({
    rootDir: src.rootDir ? path.resolve(String(src.rootDir)) : undefined,
    outputPath: src.outputPath ? path.resolve(String(src.outputPath)) : undefined,
    mode: resolveMode(src),
    runId: resolveRunId(src),
    traceId: sanitized.traceId || buildLocalTraceId(payload),
    provider: normalizeToken(src.provider, 32),
    route: normalizeToken(src.route, 48),
    messageType: normalizeToken(src.messageType || src.inboundMessageType, 32),
    providerMessageHash: sanitized.providerMessageHash || null,
    providerDeliveryHash: sanitized.providerDeliveryHash || null,
    providerEventHash: sanitized.providerEventHash || null,
    textHash10: sanitized.textHash10 || null,
    textLength: sanitized.textLength || null
  });
}

module.exports = {
  SCHEMA_VERSION,
  TRACE_MODE_OFF,
  TRACE_MODE_TRACE_ONLY,
  DEFAULT_TRACE_RELATIVE_PATH,
  ALLOWED_CHECKPOINTS,
  isLocalStructuredTraceEnabled,
  buildLocalTraceId,
  sanitizeLocalTraceEvent,
  appendLocalTraceEvent,
  makeLocalTraceContext
};
