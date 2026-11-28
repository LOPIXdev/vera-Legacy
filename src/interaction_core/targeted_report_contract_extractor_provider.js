'use strict';

// Narrow schema-only transport helper for the targeted report-contract extractor.
//
// This module never owns report merge policy, promotion, rendering, finalization, canonical writes,
// pending/outbox writes, or trace emission. It performs at most one injected-client schema request
// and returns only bounded metadata plus a parsed targeted extractor object on parse/shape success.

const crypto = require('crypto');

const targetedReportContractExtractor = require('./targeted_report_contract_extractor');

const REQUEST_MODE_SCHEMA = 'schema';
const DEFAULT_TIMEOUT_MS = 1000;
const MIN_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 3000;
const MAX_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS = 10000;
const TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW = 'provider_schema_shadow';

const STATUS_FAMILIES = Object.freeze({
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  REQUEST_FAILED: 'request_failed',
  TIMEOUT: 'timeout',
  SCHEMA_REJECTED: 'schema_rejected',
  NOT_CONFIGURED: 'not_configured'
});

const FAILURE_FAMILIES = Object.freeze({
  NONE: 'none',
  NOT_CONFIGURED: 'not_configured',
  REQUEST_FAILED: 'request_failed',
  TIMEOUT: 'timeout',
  SCHEMA_REJECTED: 'schema_rejected',
  INVALID_OUTPUT: 'invalid_output',
  UNKNOWN: 'unknown'
});

const SCHEMA_ATTEMPT_OUTCOME_FAMILIES = new Set([
  'success',
  'not_attempted',
  'http_400_schema',
  'http_non_400',
  'timeout',
  'provider_exception',
  'invalid_output',
  'unexpected_provider_shape'
]);

const HTTP_STATUS_FAMILIES = new Set([
  'none',
  'http_400',
  'http_4xx_non_400',
  'http_5xx',
  'http_other'
]);

const ELAPSED_MS_BUCKETS = new Set([
  'lt_50',
  'lt_100',
  'lt_250',
  'lt_500',
  'lt_1000',
  'lt_3000',
  'gte_3000',
  'unknown'
]);

const TARGETED_OUTPUT_KEYS = new Set([
  'schemaVersion',
  'extractionStatus',
  'confidenceBucket',
  'reportTarget',
  'targetValidationStatus',
  'reportCandidateProvenanceTier',
  'requestedPeriodStatus',
  'periodBindingStatus',
  'periodGranularity',
  'periodStartDate',
  'periodEndDate',
  'periodAnchorDate',
  'periodLabel',
  'isCurrentPeriodExplicit',
  'periodAnchorAbsent',
  'intentEvidenceFamily',
  'explicitNonReport',
  'rawSignalOnly',
  'ambiguityFamily',
  'missingReasonFamily'
]);

const REQUEST_FINGERPRINT_VERSION = 'rqa02_rqa03_targeted_request_v1';
const HASH_PREFIX_LENGTH = 12;
const TARGETED_PROVIDER_CLIENT_DIAGNOSTICS_KEY = '__veraTargetedProviderClientDiagnostics';

const DIAGNOSTIC_MS_BUCKETS = new Set([
  'lt_50',
  'lt_250',
  'lt_1000',
  'lt_3000',
  'lt_10000',
  'gte_10000',
  'unknown'
]);

const EXECUTION_CONTEXTS = new Set([
  'local_harness',
  'live_runtime',
  'source_test_fake',
  'unknown'
]);

const ABORT_REASON_FAMILIES = new Set([
  'none',
  'timeout',
  'abort_controller',
  'provider_exception',
  'not_applicable',
  'unknown'
]);

const PROVIDER_DIAGNOSTIC_TOKEN_FIELDS = Object.freeze([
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

const PROVIDER_DIAGNOSTIC_BOOLEAN_FIELDS = Object.freeze([
  'targetedAbortSignalFired',
  'targetedStartedAfterFirstPass'
]);

const PROVIDER_DIAGNOSTIC_INTEGER_FIELDS = Object.freeze([
  'targetedSchemaBytes',
  'targetedTimeoutMs'
]);

const PROVIDER_DIAGNOSTIC_HASH_FIELDS = Object.freeze([
  'targetedSchemaHashPrefix',
  'targetedPromptHashPrefix',
  'targetedRequestBodyHashPrefix',
  'targetedGenerationConfigHashPrefix',
  'targetedSafetySettingsHashPrefix'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeDiagnosticToken(value, fallback, allowedValues) {
  if (value == null) return fallback || null;
  const text = String(value).replace(/\s+/g, ' ').trim().slice(0, 96);
  if (!text || !/^[a-z0-9_.:-]+$/i.test(text)) return fallback || null;
  if (/https?:\/\//i.test(text)
      || /\b\d{10,}\b/.test(text)
      || /\b(?:META_ACCESS_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|META_APP_SECRET)\b/i.test(text)
      || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(text)
      || /wamid\./i.test(text)) {
    return fallback || null;
  }
  if (allowedValues && !allowedValues.has(text)) return fallback || null;
  return text;
}

function normalizeDiagnosticInteger(value, maxValue) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  const ceiling = Number.isInteger(maxValue) ? maxValue : 1000000;
  return Math.min(parsed, ceiling);
}

function normalizeHashPrefix(value) {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  return /^[a-f0-9]{8,16}$/.test(text) ? text : null;
}

function canonicalJsonSerialize(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJsonSerialize(item)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJsonSerialize(value[key])}`).join(',')}}`;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  return JSON.stringify(String(value));
}

function hashPrefixForValue(value) {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonSerialize(value), 'utf8')
    .digest('hex')
    .slice(0, HASH_PREFIX_LENGTH);
}

function schemaBytesForRequest(request, clientRequest) {
  const budgetBytes = request
    && request.schemaBudget
    && normalizeDiagnosticInteger(request.schemaBudget.bytes, 100000);
  if (budgetBytes !== null) return budgetBytes;
  const schema = clientRequest && Object.prototype.hasOwnProperty.call(clientRequest, 'responseSchema')
    ? clientRequest.responseSchema
    : null;
  return Buffer.byteLength(canonicalJsonSerialize(schema), 'utf8');
}

function diagnosticMsBucket(value) {
  if (value === null || value === undefined || value === '') return 'unknown';
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 'unknown';
  if (parsed < 50) return 'lt_50';
  if (parsed < 250) return 'lt_250';
  if (parsed < 1000) return 'lt_1000';
  if (parsed < 3000) return 'lt_3000';
  if (parsed < 10000) return 'lt_10000';
  return 'gte_10000';
}

function resolveTimeoutCeilingMs(options) {
  const token = isPlainObject(options)
    ? options.targetedExtractorMode || options.timeoutMode || options.mode
    : options;
  return token === TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW
    ? MAX_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS
    : MAX_TIMEOUT_MS;
}

function normalizeTimeoutMs(value, options) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), MIN_TIMEOUT_MS), resolveTimeoutCeilingMs(options));
}

function normalizeHttpStatus(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function httpStatusFamily(value) {
  const status = normalizeHttpStatus(value);
  if (!status) return 'none';
  if (status === 400) return 'http_400';
  if (status >= 400 && status < 500) return 'http_4xx_non_400';
  if (status >= 500 && status < 600) return 'http_5xx';
  return 'http_other';
}

function elapsedMsBucket(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 'unknown';
  if (parsed < 50) return 'lt_50';
  if (parsed < 100) return 'lt_100';
  if (parsed < 250) return 'lt_250';
  if (parsed < 500) return 'lt_500';
  if (parsed < 1000) return 'lt_1000';
  if (parsed < 3000) return 'lt_3000';
  return 'gte_3000';
}

function containsUnsafeProviderText(value) {
  if (typeof value !== 'string') return false;
  return /https?:\/\//i.test(value)
    || /\b(?:bearer|token|secret|authorization|api[_-]?key|access[_-]?token|app[_-]?secret)\b/i.test(value)
    || /\b(?:META_ACCESS_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|META_APP_SECRET)\b/i.test(value)
    || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(value)
    || /\b(?:wa_id|whatsapp:\+|providerpayload|rawpayload|responsetext|rawtext|transcript)\b/i.test(value)
    || /\b\d{10,}\b/.test(value)
    || /wamid\./i.test(value)
    || /\b(?:base64|data:audio|data:image)\b/i.test(value)
    || /[A-Za-z0-9+/=]{96,}/.test(value);
}

function findUnsafeProviderOutputPath(value, currentPath) {
  if (Array.isArray(value)) return currentPath || 'array';
  if (typeof value === 'string') return containsUnsafeProviderText(value) ? currentPath : null;
  if (!isPlainObject(value)) return null;

  for (const [key, entryValue] of Object.entries(value)) {
    if (!TARGETED_OUTPUT_KEYS.has(key)) return currentPath ? `${currentPath}.${key}` : key;
    const unsafePath = findUnsafeProviderOutputPath(entryValue, currentPath ? `${currentPath}.${key}` : key);
    if (unsafePath) return unsafePath;
  }
  return null;
}

function sanitizeOutcomeFamily(value) {
  return SCHEMA_ATTEMPT_OUTCOME_FAMILIES.has(value) ? value : 'unexpected_provider_shape';
}

function sanitizeHttpFamily(value) {
  return HTTP_STATUS_FAMILIES.has(value) ? value : 'none';
}

function sanitizeElapsedBucket(value) {
  return ELAPSED_MS_BUCKETS.has(value) ? value : 'unknown';
}

function sanitizeProviderDiagnosticFragment(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const out = {};

  for (const field of PROVIDER_DIAGNOSTIC_TOKEN_FIELDS) {
    const allowed = field === 'targetedExecutionContext'
      ? EXECUTION_CONTEXTS
      : field === 'targetedAbortReasonFamily'
        ? ABORT_REASON_FAMILIES
        : field.endsWith('Bucket')
          ? DIAGNOSTIC_MS_BUCKETS
          : null;
    const value = normalizeDiagnosticToken(src[field], null, allowed);
    if (value != null) out[field] = value;
  }

  for (const field of PROVIDER_DIAGNOSTIC_BOOLEAN_FIELDS) {
    if (typeof src[field] === 'boolean') out[field] = src[field];
  }

  for (const field of PROVIDER_DIAGNOSTIC_INTEGER_FIELDS) {
    const value = normalizeDiagnosticInteger(
      src[field],
      field === 'targetedTimeoutMs' ? MAX_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS : 100000
    );
    if (value !== null) out[field] = value;
  }

  for (const field of PROVIDER_DIAGNOSTIC_HASH_FIELDS) {
    const value = normalizeHashPrefix(src[field]);
    if (value != null) out[field] = value;
  }

  return out;
}

function buildResult(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const elapsedBucket = sanitizeElapsedBucket(src.elapsedMsBucket || elapsedMsBucket(src.elapsedMs));
  const timeoutOptions = { targetedExtractorMode: src.targetedExtractorMode };
  return Object.assign({
    ok: src.ok === true,
    status: src.status || STATUS_FAMILIES.REQUEST_FAILED,
    failureFamily: src.failureFamily || FAILURE_FAMILIES.UNKNOWN,
    terminalStatusFamily: src.terminalStatusFamily || src.status || STATUS_FAMILIES.REQUEST_FAILED,
    requestMode: REQUEST_MODE_SCHEMA,
    providerAttempted: src.providerAttempted === true,
    schemaAttemptOutcomeFamily: sanitizeOutcomeFamily(src.schemaAttemptOutcomeFamily),
    schemaAttemptHttpStatusFamily: sanitizeHttpFamily(src.schemaAttemptHttpStatusFamily),
    elapsedMsBucket: elapsedBucket,
    timeoutMs: normalizeTimeoutMs(src.timeoutMs, timeoutOptions),
    extractorOutput: isPlainObject(src.extractorOutput) ? cloneJson(src.extractorOutput) : null
  }, sanitizeProviderDiagnosticFragment(Object.assign({}, src.diagnostics || {}, src)));
}

function buildFailure(fields) {
  return buildResult(Object.assign({
    ok: false,
    extractorOutput: null
  }, fields || {}));
}

function buildProviderClientRequest(request, timeoutMs, options) {
  const src = isPlainObject(request) ? request : {};
  return {
    schemaVersion: src.schemaVersion,
    requestKind: 'targeted_report_contract_extraction',
    provider: 'targeted_report_contract_extractor',
    prompt: typeof src.prompt === 'string' ? src.prompt : '',
    responseMimeType: 'application/json',
    responseSchema: cloneJson(src.responseSchema || null),
    input: cloneJson(src.input || {}),
    timeoutMs: normalizeTimeoutMs(timeoutMs, options),
    requestMode: REQUEST_MODE_SCHEMA
  };
}

function readProviderClientDiagnostics(client) {
  const metadata = client && client[TARGETED_PROVIDER_CLIENT_DIAGNOSTICS_KEY];
  return isPlainObject(metadata) ? metadata : {};
}

function providerClientInterfaceToken(client) {
  if (typeof client === 'function') return 'function';
  if (!isPlainObject(client)) return 'missing_client';
  if (typeof client.extractTargetedReportContract === 'function') return 'extractTargetedReportContract';
  if (typeof client.extractReportContract === 'function') return 'extractReportContract';
  if (typeof client.generateContent === 'function') return 'generateContent';
  if (typeof client.complete === 'function') return 'complete';
  if (typeof client.run === 'function') return 'run';
  return 'missing_client';
}

function resolveProviderToken(src, clientDiagnostics, fieldName, aliases, fallback) {
  const candidates = [];
  for (const alias of aliases) candidates.push(src[alias]);
  candidates.push(clientDiagnostics[fieldName]);
  return normalizeDiagnosticToken(candidates.find(value => value != null), fallback || 'unknown');
}

function geminiGenerationConfigForFingerprint(clientRequest) {
  return {
    temperature: 0.1,
    responseMimeType: 'application/json',
    responseSchema: cloneJson(clientRequest && clientRequest.responseSchema || null)
  };
}

function generationConfigForFingerprint(clientRequest, clientDiagnostics) {
  if (clientDiagnostics.targetedGenerationConfigTemplate === 'gemini_schema_json_v1') {
    return geminiGenerationConfigForFingerprint(clientRequest);
  }
  if (Object.prototype.hasOwnProperty.call(clientRequest || {}, 'generationConfig')) {
    return clientRequest.generationConfig;
  }
  return null;
}

function safetySettingsForFingerprint(clientRequest) {
  if (Object.prototype.hasOwnProperty.call(clientRequest || {}, 'safetySettings')) {
    return clientRequest.safetySettings;
  }
  return null;
}

function buildProviderClientConstructionDiagnostics(src, providerClient, clientDiagnostics) {
  const metadata = isPlainObject(clientDiagnostics) ? clientDiagnostics : {};
  const interfaceToken = providerClientInterfaceToken(providerClient);
  if (!providerClient) {
    return {
      targetedProviderClientKind: 'missing_client',
      targetedProviderClientSource: 'not_configured',
      targetedProviderClientInterface: 'missing_client',
      targetedCredentialPresenceToken: 'not_configured',
      targetedAllowLiveNetworkToken: 'not_configured',
      targetedClientTransportToken: 'not_configured',
      targetedClientTimeoutSource: 'not_configured'
    };
  }

  const explicitKind = src.targetedProviderClientKind || src.targetedProviderClientKindToken;
  const explicitSource = src.targetedProviderClientSource || src.targetedProviderClientSourceToken;
  return {
    targetedProviderClientKind: normalizeDiagnosticToken(
      explicitKind || metadata.targetedProviderClientKind,
      metadata.targetedProviderClientKind ? null : 'explicit_injected_client'
    ),
    targetedProviderClientSource: normalizeDiagnosticToken(
      explicitSource || metadata.targetedProviderClientSource,
      metadata.targetedProviderClientSource ? null : 'explicit_injected_client'
    ),
    targetedProviderClientInterface: normalizeDiagnosticToken(
      src.targetedProviderClientInterface || metadata.targetedProviderClientInterface || interfaceToken,
      interfaceToken
    ),
    targetedCredentialPresenceToken: normalizeDiagnosticToken(
      src.targetedCredentialPresenceToken || metadata.targetedCredentialPresenceToken,
      metadata.targetedCredentialPresenceToken ? null : 'not_configured'
    ),
    targetedAllowLiveNetworkToken: normalizeDiagnosticToken(
      src.targetedAllowLiveNetworkToken || metadata.targetedAllowLiveNetworkToken,
      metadata.targetedAllowLiveNetworkToken ? null : 'not_applicable'
    ),
    targetedClientTransportToken: normalizeDiagnosticToken(
      src.targetedClientTransportToken || metadata.targetedClientTransportToken,
      metadata.targetedClientTransportToken ? null : 'injected_fake_client'
    ),
    targetedClientTimeoutSource: normalizeDiagnosticToken(
      src.targetedClientTimeoutSource || metadata.targetedClientTimeoutSource,
      metadata.targetedClientTimeoutSource ? null : 'request_timeout_ms'
    )
  };
}

function buildRequestParityDiagnostics(src, request, clientRequest, providerClient, timeoutMs) {
  const clientDiagnostics = readProviderClientDiagnostics(providerClient);
  const generationConfig = generationConfigForFingerprint(clientRequest, clientDiagnostics);
  const safetySettings = safetySettingsForFingerprint(clientRequest);
  const providerNameToken = resolveProviderToken(
    src,
    clientDiagnostics,
    'targetedProviderNameToken',
    ['targetedProviderNameToken', 'targetedProviderName', 'targetedProvider', 'providerName'],
    'unknown'
  );
  const modelToken = resolveProviderToken(
    src,
    clientDiagnostics,
    'targetedModelToken',
    ['targetedModelToken', 'targetedModel', 'modelName', 'model'],
    'unknown'
  );

  return Object.assign({
    targetedRequestFingerprintVersion: REQUEST_FINGERPRINT_VERSION,
    targetedProviderNameToken: providerNameToken,
    targetedModelToken: modelToken,
    targetedRequestMode: REQUEST_MODE_SCHEMA,
    targetedSchemaBytes: schemaBytesForRequest(request, clientRequest),
    targetedSchemaHashPrefix: hashPrefixForValue(clientRequest && clientRequest.responseSchema || null),
    targetedPromptHashPrefix: hashPrefixForValue(clientRequest && clientRequest.prompt || ''),
    targetedRequestBodyHashPrefix: hashPrefixForValue(clientRequest || null),
    targetedGenerationConfigHashPrefix: hashPrefixForValue(generationConfig),
    targetedSafetySettingsHashPrefix: hashPrefixForValue(safetySettings),
    targetedTimeoutMs: normalizeTimeoutMs(timeoutMs, { targetedExtractorMode: src.targetedExtractorMode }),
    targetedTimeoutSource: normalizeDiagnosticToken(src.targetedTimeoutSource, 'explicit_input'),
    targetedExecutionContext: normalizeDiagnosticToken(
      src.targetedExecutionContext,
      'unknown',
      EXECUTION_CONTEXTS
    ),
    firstPassAdapterElapsedMsBucket: normalizeDiagnosticToken(
      src.firstPassAdapterElapsedMsBucket,
      null,
      DIAGNOSTIC_MS_BUCKETS
    ),
    firstPassAdapterStatusFamily: normalizeDiagnosticToken(src.firstPassAdapterStatusFamily, null),
    targetedStartedAfterFirstPass: typeof src.targetedStartedAfterFirstPass === 'boolean'
      ? src.targetedStartedAfterFirstPass
      : null,
    serviceUptimeBucket: normalizeDiagnosticToken(src.serviceUptimeBucket, null, DIAGNOSTIC_MS_BUCKETS)
  }, buildProviderClientConstructionDiagnostics(src, providerClient, clientDiagnostics));
}

function buildStageDiagnostics(baseDiagnostics, timings) {
  const src = isPlainObject(timings) ? timings : {};
  const elapsedMs = normalizeDiagnosticInteger(src.elapsedMs, 600000);
  const timeoutDetails = isPlainObject(src.timeoutDetails) ? src.timeoutDetails : {};
  const abortReasonFamily = normalizeDiagnosticToken(
    src.abortReasonFamily || timeoutDetails.abortReasonFamily,
    src.abortSignalFired === true || timeoutDetails.abortSignalFired === true ? 'timeout' : 'none',
    ABORT_REASON_FAMILIES
  );
  return Object.assign({}, baseDiagnostics || {}, {
    targetedElapsedMsBucket: diagnosticMsBucket(elapsedMs),
    targetedRequestBuildMsBucket: diagnosticMsBucket(src.requestBuildMs),
    targetedProviderCallMsBucket: diagnosticMsBucket(src.providerCallMs),
    targetedParseMsBucket: diagnosticMsBucket(src.parseMs),
    targetedAbortSignalFired: src.abortSignalFired === true || timeoutDetails.abortSignalFired === true,
    targetedAbortReasonFamily: abortReasonFamily,
    targetedTimerDriftMsBucket: diagnosticMsBucket(timeoutDetails.timerDriftMs),
    targetedEventLoopLagMsBucket: diagnosticMsBucket(timeoutDetails.eventLoopLagMs)
  });
}

function resolveRequest(input) {
  const src = isPlainObject(input) ? input : {};
  if (isPlainObject(src.request)) return src.request;
  if (src.requestKind === 'targeted_report_contract_extraction' && isPlainObject(src.responseSchema)) return src;
  return targetedReportContractExtractor.buildTargetedReportContractExtractionRequest(src);
}

function resolveInjectedProviderClient(input) {
  const src = isPlainObject(input) ? input : {};
  return src.providerClient
    || src.targetedExtractorProviderClient
    || src.targetedReportContractExtractorProviderClient
    || null;
}

function callProviderClient(client, request) {
  if (typeof client === 'function') return client(request);
  if (!isPlainObject(client)) throw new Error('targeted_extractor_provider_client_invalid');
  if (typeof client.extractTargetedReportContract === 'function') return client.extractTargetedReportContract(request);
  if (typeof client.extractReportContract === 'function') return client.extractReportContract(request);
  if (typeof client.generateContent === 'function') return client.generateContent(request);
  if (typeof client.complete === 'function') return client.complete(request);
  if (typeof client.run === 'function') return client.run(request);
  throw new Error('targeted_extractor_provider_client_invalid');
}

function timeoutError() {
  const err = new Error('targeted_extractor_provider_timeout');
  err.code = 'targeted_extractor_provider_timeout';
  return err;
}

async function raceWithTimeout(fn, timeoutMs, options) {
  let timer = null;
  const timeout = normalizeTimeoutMs(timeoutMs, options);
  const scheduledAt = Date.now();
  const expectedAt = scheduledAt + timeout;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = timeoutError();
      const driftMs = Math.max(0, Date.now() - expectedAt);
      err.targetedTimeoutDiagnostics = {
        abortSignalFired: true,
        abortReasonFamily: 'timeout',
        timerDriftMs: driftMs,
        eventLoopLagMs: driftMs
      };
      reject(err);
    }, timeout);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      timeoutPromise
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function timeoutDiagnosticsFromError(err) {
  if (err && isPlainObject(err.targetedTimeoutDiagnostics)) {
    return err.targetedTimeoutDiagnostics;
  }
  if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
    return {
      abortSignalFired: true,
      abortReasonFamily: 'abort_controller'
    };
  }
  return null;
}

function readStatusFromError(err) {
  return normalizeHttpStatus(err && (err.httpStatus || err.status || err.statusCode));
}

function classifyProviderError(err, elapsedMs, timeoutMs, options) {
  const targetedExtractorMode = isPlainObject(options) ? options.targetedExtractorMode : null;
  const diagnostics = isPlainObject(options && options.diagnostics) ? options.diagnostics : {};
  if (err && (err.code === 'targeted_extractor_provider_timeout'
      || err.code === 'targeted_extractor_timeout'
      || err.code === 'semantic_capability_adapter_timeout')) {
    return buildFailure({
      status: STATUS_FAMILIES.TIMEOUT,
      failureFamily: FAILURE_FAMILIES.TIMEOUT,
      terminalStatusFamily: STATUS_FAMILIES.TIMEOUT,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'timeout',
      schemaAttemptHttpStatusFamily: 'none',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode,
      diagnostics
    });
  }

  const status = readStatusFromError(err);
  if (status === 400) {
    return buildFailure({
      status: STATUS_FAMILIES.SCHEMA_REJECTED,
      failureFamily: FAILURE_FAMILIES.SCHEMA_REJECTED,
      terminalStatusFamily: STATUS_FAMILIES.SCHEMA_REJECTED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'http_400_schema',
      schemaAttemptHttpStatusFamily: 'http_400',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode,
      diagnostics
    });
  }
  if (status && status >= 400) {
    return buildFailure({
      status: STATUS_FAMILIES.REQUEST_FAILED,
      failureFamily: FAILURE_FAMILIES.REQUEST_FAILED,
      terminalStatusFamily: STATUS_FAMILIES.REQUEST_FAILED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'http_non_400',
      schemaAttemptHttpStatusFamily: httpStatusFamily(status),
      elapsedMs,
      timeoutMs,
      targetedExtractorMode,
      diagnostics
    });
  }

  return buildFailure({
    status: STATUS_FAMILIES.REQUEST_FAILED,
    failureFamily: FAILURE_FAMILIES.REQUEST_FAILED,
    terminalStatusFamily: STATUS_FAMILIES.REQUEST_FAILED,
    providerAttempted: true,
    schemaAttemptOutcomeFamily: 'provider_exception',
    schemaAttemptHttpStatusFamily: 'none',
    elapsedMs,
    timeoutMs,
    targetedExtractorMode,
    diagnostics
  });
}

async function readTextFunction(fn) {
  const raw = await fn();
  return typeof raw === 'string' ? raw : null;
}

function textFromGeminiPayload(payload) {
  const candidates = isPlainObject(payload) && Array.isArray(payload.candidates) ? payload.candidates : [];
  const first = candidates.length && isPlainObject(candidates[0]) ? candidates[0] : null;
  const content = first && isPlainObject(first.content) ? first.content : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  for (const part of parts) {
    if (isPlainObject(part) && typeof part.text === 'string') return part.text;
  }
  return null;
}

async function normalizeProviderResponsePayload(response) {
  if (response && typeof response.text === 'function') {
    return readTextFunction(() => response.text());
  }
  if (response && typeof response.json === 'function') {
    return response.json();
  }
  return response;
}

function parseJsonObject(text) {
  if (typeof text !== 'string') return null;
  if (text.length > 12000) return null;
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function extractOutputCandidate(payload) {
  if (typeof payload === 'string') return parseJsonObject(payload);
  if (!isPlainObject(payload)) return null;
  if (Object.prototype.hasOwnProperty.call(payload, 'extractorOutput')) {
    return extractOutputCandidate(payload.extractorOutput);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'output')) {
    return extractOutputCandidate(payload.output);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'result')) {
    return extractOutputCandidate(payload.result);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'response')) {
    return extractOutputCandidate(payload.response);
  }
  if (typeof payload.text === 'string') return parseJsonObject(payload.text);

  const geminiText = textFromGeminiPayload(payload);
  if (geminiText) return parseJsonObject(geminiText);

  if (Object.prototype.hasOwnProperty.call(payload, 'schemaVersion')
      || Object.prototype.hasOwnProperty.call(payload, 'extractionStatus')) {
    return payload;
  }
  return null;
}

function responseIndicatesHttpFailure(response) {
  if (!isPlainObject(response)) return null;
  const status = normalizeHttpStatus(response.httpStatus || response.status || response.statusCode);
  if (response.ok === false || (status && status >= 400)) return status || 500;
  return null;
}

function validateProviderOutputShape(output) {
  if (!isPlainObject(output)) return false;
  const unsafePath = findUnsafeProviderOutputPath(output, '');
  return !unsafePath;
}

async function extractTargetedReportContractWithProvider(input) {
  const startedAt = Date.now();
  const src = isPlainObject(input) ? input : {};
  const timeoutOptions = { targetedExtractorMode: src.targetedExtractorMode };
  const timeoutMs = normalizeTimeoutMs(src.timeoutMs, timeoutOptions);
  let request = null;
  let clientRequest = null;
  let providerClient = null;
  let requestBuildMs = null;
  let baseDiagnostics = null;

  const requestBuildStartedAt = Date.now();
  try {
    request = resolveRequest(src);
    providerClient = resolveInjectedProviderClient(src);
    clientRequest = buildProviderClientRequest(request, timeoutMs, timeoutOptions);
    requestBuildMs = Math.max(0, Date.now() - requestBuildStartedAt);
    baseDiagnostics = buildRequestParityDiagnostics(src, request, clientRequest, providerClient, timeoutMs);
  } catch (_) {
    requestBuildMs = Math.max(0, Date.now() - requestBuildStartedAt);
    return buildFailure({
      status: STATUS_FAMILIES.REQUEST_FAILED,
      failureFamily: FAILURE_FAMILIES.REQUEST_FAILED,
      terminalStatusFamily: STATUS_FAMILIES.REQUEST_FAILED,
      providerAttempted: false,
      schemaAttemptOutcomeFamily: 'not_attempted',
      schemaAttemptHttpStatusFamily: 'none',
      elapsedMs: Math.max(0, Date.now() - startedAt),
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs: Math.max(0, Date.now() - startedAt),
        requestBuildMs,
        abortReasonFamily: 'not_applicable'
      })
    });
  }

  if (!providerClient) {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return buildFailure({
      status: STATUS_FAMILIES.NOT_CONFIGURED,
      failureFamily: FAILURE_FAMILIES.NOT_CONFIGURED,
      terminalStatusFamily: STATUS_FAMILIES.NOT_CONFIGURED,
      providerAttempted: false,
      schemaAttemptOutcomeFamily: 'not_attempted',
      schemaAttemptHttpStatusFamily: 'none',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs,
        requestBuildMs,
        abortReasonFamily: 'not_applicable'
      })
    });
  }

  let response = null;
  let providerCallMs = null;
  const providerCallStartedAt = Date.now();
  try {
    response = await raceWithTimeout(() => callProviderClient(providerClient, clientRequest), timeoutMs, timeoutOptions);
  } catch (err) {
    providerCallMs = Math.max(0, Date.now() - providerCallStartedAt);
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return classifyProviderError(
      err,
      elapsedMs,
      timeoutMs,
      Object.assign({}, timeoutOptions, {
        diagnostics: buildStageDiagnostics(baseDiagnostics, {
          elapsedMs,
          requestBuildMs,
          providerCallMs,
          abortSignalFired: !!timeoutDiagnosticsFromError(err),
          abortReasonFamily: timeoutDiagnosticsFromError(err)
            && timeoutDiagnosticsFromError(err).abortReasonFamily || 'provider_exception',
          timeoutDetails: timeoutDiagnosticsFromError(err)
        })
      })
    );
  }
  providerCallMs = Math.max(0, Date.now() - providerCallStartedAt);

  const failureStatus = responseIndicatesHttpFailure(response);
  if (failureStatus === 400) {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return buildFailure({
      status: STATUS_FAMILIES.SCHEMA_REJECTED,
      failureFamily: FAILURE_FAMILIES.SCHEMA_REJECTED,
      terminalStatusFamily: STATUS_FAMILIES.SCHEMA_REJECTED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'http_400_schema',
      schemaAttemptHttpStatusFamily: 'http_400',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs,
        requestBuildMs,
        providerCallMs
      })
    });
  }
  if (failureStatus && failureStatus >= 400) {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return buildFailure({
      status: STATUS_FAMILIES.REQUEST_FAILED,
      failureFamily: FAILURE_FAMILIES.REQUEST_FAILED,
      terminalStatusFamily: STATUS_FAMILIES.REQUEST_FAILED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'http_non_400',
      schemaAttemptHttpStatusFamily: httpStatusFamily(failureStatus),
      elapsedMs,
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs,
        requestBuildMs,
        providerCallMs
      })
    });
  }

  let payload = null;
  let parseMs = null;
  const parseStartedAt = Date.now();
  try {
    payload = await normalizeProviderResponsePayload(response);
  } catch (_) {
    parseMs = Math.max(0, Date.now() - parseStartedAt);
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return buildFailure({
      status: STATUS_FAMILIES.REJECTED,
      failureFamily: FAILURE_FAMILIES.INVALID_OUTPUT,
      terminalStatusFamily: STATUS_FAMILIES.REJECTED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'unexpected_provider_shape',
      schemaAttemptHttpStatusFamily: 'none',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs,
        requestBuildMs,
        providerCallMs,
        parseMs
      })
    });
  }

  const output = extractOutputCandidate(payload);
  parseMs = Math.max(0, Date.now() - parseStartedAt);
  if (!validateProviderOutputShape(output)) {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return buildFailure({
      status: STATUS_FAMILIES.REJECTED,
      failureFamily: FAILURE_FAMILIES.INVALID_OUTPUT,
      terminalStatusFamily: STATUS_FAMILIES.REJECTED,
      providerAttempted: true,
      schemaAttemptOutcomeFamily: 'invalid_output',
      schemaAttemptHttpStatusFamily: 'none',
      elapsedMs,
      timeoutMs,
      targetedExtractorMode: timeoutOptions.targetedExtractorMode,
      diagnostics: buildStageDiagnostics(baseDiagnostics, {
        elapsedMs,
        requestBuildMs,
        providerCallMs,
        parseMs
      })
    });
  }

  const elapsedMs = Math.max(0, Date.now() - startedAt);
  return buildResult({
    ok: true,
    status: STATUS_FAMILIES.ACCEPTED,
    failureFamily: FAILURE_FAMILIES.NONE,
    terminalStatusFamily: STATUS_FAMILIES.ACCEPTED,
    providerAttempted: true,
    schemaAttemptOutcomeFamily: 'success',
    schemaAttemptHttpStatusFamily: 'none',
    elapsedMs,
    timeoutMs,
    targetedExtractorMode: timeoutOptions.targetedExtractorMode,
    extractorOutput: output,
    diagnostics: buildStageDiagnostics(baseDiagnostics, {
      elapsedMs,
      requestBuildMs,
      providerCallMs,
      parseMs
    })
  });
}

module.exports = {
  REQUEST_MODE_SCHEMA,
  DEFAULT_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_PROVIDER_SCHEMA_SHADOW_TIMEOUT_MS,
  TARGETED_EXTRACTOR_MODE_PROVIDER_SCHEMA_SHADOW,
  STATUS_FAMILIES,
  FAILURE_FAMILIES,
  SCHEMA_ATTEMPT_OUTCOME_FAMILIES,
  HTTP_STATUS_FAMILIES,
  ELAPSED_MS_BUCKETS,
  REQUEST_FINGERPRINT_VERSION,
  TARGETED_PROVIDER_CLIENT_DIAGNOSTICS_KEY,
  buildProviderClientRequest,
  canonicalJsonSerialize,
  diagnosticMsBucket,
  elapsedMsBucket,
  extractTargetedReportContractWithProvider,
  hashPrefixForValue,
  normalizeTimeoutMs,
  resolveTimeoutCeilingMs
};
