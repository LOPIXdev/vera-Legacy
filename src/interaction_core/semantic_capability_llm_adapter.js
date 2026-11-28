'use strict';

const { resolveModel } = require('../llm/gemini_text_parser');
const {
  buildSemanticCapabilityDecisionJsonSchema
} = require('./semantic_capability_decision_schema');

const ADAPTER_SCHEMA_VERSION = 's6.semantic_capability_llm_adapter.v1';
const MODE_DISABLED = 'disabled';
const MODE_GEMINI_LIVE = 'gemini_live';
const PROVIDER_GEMINI = 'gemini';
const LIVE_REQUEST_MODES = Object.freeze(['schema', 'json_mime_no_schema', 'prompt_json_only']);
const LIVE_REQUEST_MODE_SET = new Set(LIVE_REQUEST_MODES);
const ATTEMPT_OUTCOME_FAMILIES = new Set([
  'success',
  'http_400_retryable',
  'http_non_400',
  'provider_error',
  'parse_error',
  'timeout',
  'network_error',
  'unknown_error',
  'not_attempted'
]);
const ATTEMPT_HTTP_STATUS_FAMILIES = new Set([
  'http_400',
  'http_4xx_non_400',
  'http_5xx',
  'http_other',
  'none'
]);
const DEFAULT_TIMEOUT_MS = 2500;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 10000;
const GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS = new Set([
  '$schema',
  'additionalProperties',
  'allOf',
  'anyOf',
  'const',
  'default',
  'else',
  'examples',
  'format',
  'if',
  'maximum',
  'maxLength',
  'minimum',
  'minLength',
  'oneOf',
  'pattern',
  'patternProperties',
  'then',
  'unevaluatedProperties'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function compactJson(value) {
  if (Array.isArray(value)) {
    const items = value
      .map(entry => compactJson(entry))
      .filter(entry => entry !== null && entry !== undefined);
    return items.length ? items : null;
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    const compacted = compactJson(entryValue);
    if (compacted === null || compacted === undefined) continue;
    if (isPlainObject(compacted) && !Object.keys(compacted).length) continue;
    out[key] = compacted;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 180);
}

function safeToken(value, fallback) {
  const text = normalizeText(value, 64);
  if (!text) return fallback || null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : (fallback || null);
}

function safeFieldPath(value) {
  const text = normalizeText(value, 120);
  if (!text) return null;
  const sanitized = text.replace(/[^a-z0-9_.\-[\]]/gi, '');
  return sanitized || null;
}

function safeRequestMode(value) {
  return LIVE_REQUEST_MODE_SET.has(value) ? value : null;
}

function safeAttemptOutcomeFamily(value) {
  return ATTEMPT_OUTCOME_FAMILIES.has(value) ? value : null;
}

function safeHttpStatusFamily(value) {
  return ATTEMPT_HTTP_STATUS_FAMILIES.has(value) ? value : null;
}

function safeAttemptedModes(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const mode = safeRequestMode(item);
    if (!mode || seen.has(mode)) continue;
    seen.add(mode);
    out.push(mode);
    if (out.length >= LIVE_REQUEST_MODES.length) break;
  }
  return out.length ? out : null;
}

function safeAttemptCount(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, LIVE_REQUEST_MODES.length);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function resolveTimeoutMs(options) {
  const src = isPlainObject(options) ? options : {};
  const raw = src.timeoutMs == null
    ? process.env.VERA_GEMINI_TIMEOUT_MS
    : src.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

function normalizeCapabilityAdapterMode(value) {
  const token = safeToken(value, null);
  if (token === MODE_GEMINI_LIVE) return MODE_GEMINI_LIVE;
  return MODE_DISABLED;
}

function getCapabilityAdapterMode(explicitMode) {
  return normalizeCapabilityAdapterMode(explicitMode != null
    ? explicitMode
    : process.env.VERA_S6E_CAPABILITY_ADAPTER_MODE);
}

function resolveInjectedCapabilityClient(options) {
  const src = isPlainObject(options) ? options : {};
  return src.semanticCapabilityLlmClient
    || src.geminiClient
    || src.client
    || null;
}

function buildSemanticCapabilityPrompt(input) {
  const llmInput = compactJson(input && isPlainObject(input.llmInput) ? input.llmInput : {}) || {};
  return [
    'VERA semantic capability adapter.',
    'Return one strict JSON object only.',
    'Classify the input into one capability and safe delegate target.',
    'Capabilities:',
    '- report_generation: reportTarget daily|weekly|unknown; needs reportTarget+period+contract; historical bound, current explicit only, missing/ambiguous->report_scope/fallback.',
    '- meal_lifecycle: meal/intake logging.',
    '- meal_pending_reply: active meal-step answer.',
    '- photo_pending_or_correction: photo follow-up/correction.',
    '- no_write_conversation_support: support/no write.',
    '- safety_boundary: safety/medical.',
    '- access_gate: identity/access.',
    '- memory_candidate_no_write: notable context/no write.',
    '- unknown_or_unclear_safe_fallback: ambiguous/unsafe/low conf.',
    'Rules:',
    '- noWrite must stay true.',
    '- deterministicAuthorityRequired must stay true.',
    '- Never output response text, ids, URLs, secrets, media bytes, or write instructions.',
    '- Respect active pending/question context.',
    '- Low confidence or unclear intent must map to unknown_or_unclear_safe_fallback.',
    'Input JSON:',
    JSON.stringify(llmInput)
  ].join('\n');
}

function sanitizeSchemaForGeminiResponse(value) {
  if (Array.isArray(value)) {
    return value
      .map(entry => sanitizeSchemaForGeminiResponse(entry))
      .filter(entry => entry !== undefined);
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS.has(key)) continue;
    if (key === 'properties' && isPlainObject(entryValue)) {
      const properties = {};
      for (const [propName, propSchema] of Object.entries(entryValue)) {
        const sanitizedProperty = sanitizeSchemaForGeminiResponse(propSchema);
        if (sanitizedProperty !== undefined) properties[propName] = sanitizedProperty;
      }
      out.properties = properties;
      continue;
    }
    if (key === 'items' || key === 'required') {
      out[key] = sanitizeSchemaForGeminiResponse(entryValue);
      continue;
    }
    out[key] = sanitizeSchemaForGeminiResponse(entryValue);
  }
  return out;
}

const sanitizeGeminiSchema = sanitizeSchemaForGeminiResponse;

function buildCapabilityAdapterRequest(payload, options) {
  const src = isPlainObject(payload) ? payload : {};
  const requestOptions = isPlainObject(options) ? options : {};
  const responseSchema = isPlainObject(src.responseSchema)
    ? cloneJson(src.responseSchema)
    : buildSemanticCapabilityDecisionJsonSchema();
  const input = isPlainObject(src.input) ? src.input : {};
  return {
    schemaVersion: safeToken(src.schemaVersion, 'semantic_capability_decision.v1'),
    provider: PROVIDER_GEMINI,
    model: normalizeText(requestOptions.model, 120) || resolveModel(requestOptions),
    prompt: normalizeText(src.prompt, 12000) || buildSemanticCapabilityPrompt(input),
    responseSchema,
    sanitizedResponseSchema: sanitizeSchemaForGeminiResponse(cloneJson(responseSchema)),
    input: cloneJson(input),
    timeoutMs: resolveTimeoutMs(Object.assign({}, requestOptions, {
      timeoutMs: src.timeoutMs != null ? src.timeoutMs : requestOptions.timeoutMs
    }))
  };
}

function buildPromptJsonOnlyInstruction() {
  return [
    'Return one strict JSON object only.',
    'Do not use markdown fences.',
    'Do not add commentary before or after the JSON.'
  ].join(' ');
}

function buildCapabilityPromptForRequestMode(prompt, requestMode) {
  const basePrompt = normalizeText(prompt, 12000) || '';
  if (requestMode !== 'prompt_json_only') return basePrompt;
  return `${basePrompt}\n${buildPromptJsonOnlyInstruction()}`;
}

function buildCapabilityClientRequest(request, requestMode, attemptTimeoutMs) {
  const src = isPlainObject(request) ? request : {};
  return compactJson({
    schemaVersion: src.schemaVersion,
    provider: src.provider,
    model: src.model,
    prompt: buildCapabilityPromptForRequestMode(src.prompt, requestMode),
    responseMimeType: requestMode === 'prompt_json_only' ? null : 'application/json',
    responseSchema: requestMode === 'schema'
      ? cloneJson(src.sanitizedResponseSchema || src.responseSchema || null)
      : null,
    input: cloneJson(src.input),
    timeoutMs: Number.isFinite(attemptTimeoutMs) ? attemptTimeoutMs : src.timeoutMs,
    requestMode
  }) || {};
}

function buildCapabilityFetchBody(request, requestMode, attemptTimeoutMs) {
  const clientRequest = buildCapabilityClientRequest(request, requestMode, attemptTimeoutMs);
  const generationConfig = {
    temperature: 0.1
  };
  if (requestMode === 'schema') {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = cloneJson(clientRequest.responseSchema);
  } else if (requestMode === 'json_mime_no_schema') {
    generationConfig.responseMimeType = 'application/json';
  }
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: clientRequest.prompt }]
      }
    ],
    generationConfig
  };
}

function callCapabilityClient(client, request) {
  if (typeof client === 'function') return client(request);
  if (client && typeof client.evaluateSemanticCapability === 'function') {
    return client.evaluateSemanticCapability(request);
  }
  if (client && typeof client.generateContent === 'function') {
    return client.generateContent(request);
  }
  if (client && typeof client.complete === 'function') {
    return client.complete(request);
  }
  throw new Error('semantic_capability_llm_client_invalid');
}

function normalizeHttpStatus(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function readStatusFromError(err) {
  const explicit = normalizeHttpStatus(err && (err.httpStatus || err.status));
  if (explicit) return explicit;
  const code = safeToken(err && (err.code || err.message), null);
  const match = code && code.match(/_http_(\d{3})$/);
  return match ? normalizeHttpStatus(match[1]) : null;
}

function readJsonPayload(response) {
  if (response && typeof response.text === 'function') {
    return response.text().then(rawText => {
      const text = normalizeText(rawText, 6000);
      if (!text) return {};
      return JSON.parse(text);
    });
  }
  if (response && typeof response.json === 'function') {
    return response.json();
  }
  return Promise.resolve({});
}

function extractApiErrorKind(payload) {
  const error = isPlainObject(payload && payload.error) ? payload.error : {};
  const status = safeToken(error.status, null);
  if (status) return status;
  const details = Array.isArray(error.details) ? error.details : [];
  for (const detail of details) {
    if (!isPlainObject(detail)) continue;
    const reason = safeToken(detail.reason, null);
    if (reason) return reason;
    const type = safeToken(detail.type || detail['@type'], null);
    if (type) return type;
  }
  return null;
}

function extractFieldViolations(payload) {
  const error = isPlainObject(payload && payload.error) ? payload.error : {};
  const details = Array.isArray(error.details) ? error.details : [];
  const fields = [];
  for (const detail of details) {
    if (!isPlainObject(detail)) continue;
    const violations = Array.isArray(detail.fieldViolations) ? detail.fieldViolations : [];
    for (const violation of violations) {
      if (!isPlainObject(violation)) continue;
      const field = safeFieldPath(violation.field);
      if (field) fields.push(field);
    }
  }
  return fields;
}

function buildSafeAdapterDiagnostic(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const violations = Array.isArray(src.fieldViolations) ? src.fieldViolations.map(safeFieldPath).filter(Boolean) : [];
  const rawAttemptPlan = Array.isArray(src.attemptPlan) ? src.attemptPlan : null;
  const safeAttemptPlan = rawAttemptPlan
    ? rawAttemptPlan.map(entry => compactJson({
        requestMode: LIVE_REQUEST_MODES.includes(entry && entry.requestMode) ? entry.requestMode : null,
        timeoutMs: Number.isFinite(entry && entry.timeoutMs) ? entry.timeoutMs : null
      })).filter(Boolean)
    : null;
  const rawComplexityReasons = Array.isArray(src.complexityReasons) ? src.complexityReasons : null;
  const safeComplexityReasons = rawComplexityReasons
    ? rawComplexityReasons.filter(r => typeof r === 'string' && /^[a-z][a-z0-9_]*$/.test(r))
    : null;
  return compactJson({
    adapterErrorCode: safeToken(src.adapterErrorCode, null),
    httpStatus: normalizeHttpStatus(src.httpStatus),
    requestMode: LIVE_REQUEST_MODES.includes(src.requestMode) ? src.requestMode : null,
    apiErrorKind: safeToken(src.apiErrorKind, null),
    fieldViolationCount: violations.length || null,
    firstFieldViolationField: violations[0] || null,
    totalTimeoutMs: Number.isFinite(src.totalTimeoutMs) ? src.totalTimeoutMs : null,
    terminalAttemptTimeoutMs: Number.isFinite(src.terminalAttemptTimeoutMs) ? src.terminalAttemptTimeoutMs : null,
    isComplexCapabilityRequest: typeof src.isComplexCapabilityRequest === 'boolean' ? src.isComplexCapabilityRequest : null,
    complexityReasons: safeComplexityReasons && safeComplexityReasons.length ? safeComplexityReasons : null,
    attemptPlan: safeAttemptPlan && safeAttemptPlan.length ? safeAttemptPlan : null,
    failureKind: safeToken(src.failureKind, null),
    fallbackLadderReachable: typeof src.fallbackLadderReachable === 'boolean' ? src.fallbackLadderReachable : null,
    laterModeSkipped: typeof src.laterModeSkipped === 'boolean' ? src.laterModeSkipped : null,
    skipReason: safeToken(src.skipReason, null),
    attemptedModes: safeAttemptedModes(src.attemptedModes),
    selectedMode: safeRequestMode(src.selectedMode),
    schemaAttempted: typeof src.schemaAttempted === 'boolean' ? src.schemaAttempted : null,
    schemaAttemptOutcomeFamily: safeAttemptOutcomeFamily(src.schemaAttemptOutcomeFamily),
    schemaAttemptHttpStatusFamily: safeHttpStatusFamily(src.schemaAttemptHttpStatusFamily),
    schemaFallbackObserved: typeof src.schemaFallbackObserved === 'boolean' ? src.schemaFallbackObserved : null,
    fallbackFromMode: safeRequestMode(src.fallbackFromMode),
    fallbackToMode: safeRequestMode(src.fallbackToMode),
    terminalMode: safeRequestMode(src.terminalMode),
    attemptCount: safeAttemptCount(src.attemptCount)
  });
}

function createCapabilityAdapterError(code, diagnostic, extra) {
  const err = new Error(code || 'semantic_capability_adapter_error');
  err.code = code || 'semantic_capability_adapter_error';
  if (diagnostic) err.safeDiagnostic = cloneJson(diagnostic);
  const extraFields = isPlainObject(extra) ? extra : {};
  for (const [key, value] of Object.entries(extraFields)) {
    err[key] = value;
  }
  return err;
}

function createCapabilityTimeoutError(requestMode) {
  return createCapabilityAdapterError('semantic_capability_adapter_timeout', buildSafeAdapterDiagnostic({
    adapterErrorCode: 'semantic_capability_adapter_timeout',
    requestMode
  }), {
    requestMode,
    httpStatus: null
  });
}

function buildSafeSuccessDiagnostic(requestMode) {
  return buildSafeAdapterDiagnostic({ requestMode });
}

function resolveFallbackAttemptFloorMs(totalTimeoutMs) {
  const scaled = Math.floor(totalTimeoutMs / 10);
  return Math.max(25, Math.min(250, scaled));
}

function isComplexCapabilityRequest(request) {
  const llmInput = request && isPlainObject(request.input) && isPlainObject(request.input.llmInput)
    ? request.input.llmInput
    : {};
  const activeContext = isPlainObject(llmInput.activeContext) ? llmInput.activeContext : {};
  const routing = isPlainObject(llmInput.routing) ? llmInput.routing : {};
  const gates = isPlainObject(llmInput.gates) ? llmInput.gates : {};
  const semanticCandidates = isPlainObject(llmInput.semanticCandidates) ? llmInput.semanticCandidates : {};
  const promptLength = request && typeof request.prompt === 'string'
    ? request.prompt.length
    : 0;

  return !!(
    llmInput.mediaAnalysisSummary
    || activeContext.summary
    || activeContext.hasActivePending === true
    || activeContext.hasActiveQuestion === true
    || routing.cortexEligible === true
    || (gates.writeEligibility && gates.writeEligibility !== 'none')
    || Object.keys(semanticCandidates).length > 1
    || promptLength > 1900
  );
}

function getComplexityReasons(request) {
  const llmInput = request && isPlainObject(request.input) && isPlainObject(request.input.llmInput)
    ? request.input.llmInput
    : {};
  const activeContext = isPlainObject(llmInput.activeContext) ? llmInput.activeContext : {};
  const routing = isPlainObject(llmInput.routing) ? llmInput.routing : {};
  const gates = isPlainObject(llmInput.gates) ? llmInput.gates : {};
  const semanticCandidates = isPlainObject(llmInput.semanticCandidates) ? llmInput.semanticCandidates : {};
  const promptLength = request && typeof request.prompt === 'string' ? request.prompt.length : 0;
  const reasons = [];
  if (llmInput.mediaAnalysisSummary) reasons.push('has_media_analysis');
  if (activeContext.summary) reasons.push('has_active_context_summary');
  if (activeContext.hasActivePending === true) reasons.push('has_active_pending');
  if (activeContext.hasActiveQuestion === true) reasons.push('has_active_question');
  if (routing.cortexEligible === true) reasons.push('cortex_eligible');
  if (gates.writeEligibility && gates.writeEligibility !== 'none') reasons.push('write_eligible');
  if (Object.keys(semanticCandidates).length > 1) reasons.push('multiple_semantic_candidates');
  if (promptLength > 1900) reasons.push('long_prompt');
  return reasons;
}

function buildCapabilityAttemptPlan(request) {
  const totalTimeoutMs = resolveTimeoutMs({
    timeoutMs: request && request.timeoutMs
  });
  const fallbackFloorMs = resolveFallbackAttemptFloorMs(totalTimeoutMs);
  let remaining = totalTimeoutMs;
  const plan = [];

  for (let index = 0; index < LIVE_REQUEST_MODES.length; index += 1) {
    const requestMode = LIVE_REQUEST_MODES[index];
    const remainingAttempts = LIVE_REQUEST_MODES.length - index - 1;
    const reserveMs = remainingAttempts * fallbackFloorMs;
    const attemptTimeoutMs = remainingAttempts === 0
      ? remaining
      : Math.max(fallbackFloorMs, remaining - reserveMs);

    plan.push({
      requestMode,
      timeoutMs: attemptTimeoutMs
    });
    remaining = Math.max(0, remaining - attemptTimeoutMs);
  }

  return plan;
}

async function raceWithTimeout(promiseFactory, timeoutMs, requestMode) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(promiseFactory),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(createCapabilityTimeoutError(requestMode)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeCapabilityAttemptError(err, requestMode) {
  if (err && err.code === 'semantic_capability_adapter_timeout') return err;
  if (err && err.safeDiagnostic && err.code) return err;
  if (err && err.name === 'AbortError') return createCapabilityTimeoutError(requestMode);

  const httpStatus = readStatusFromError(err);
  const safeDiagnostic = buildSafeAdapterDiagnostic({
    adapterErrorCode: httpStatus ? `gemini_http_${httpStatus}` : safeToken(err && (err.code || err.message), 'semantic_capability_adapter_request_failed'),
    httpStatus,
    requestMode,
    apiErrorKind: safeToken(err && (err.apiErrorKind || err.apiErrorStatus || err.status), null),
    fieldViolations: Array.isArray(err && err.fieldViolations)
      ? err.fieldViolations
      : Array.isArray(err && err.apiErrorFieldViolations)
        ? err.apiErrorFieldViolations
        : []
  });
  return createCapabilityAdapterError(
    safeDiagnostic && safeDiagnostic.adapterErrorCode || 'semantic_capability_adapter_request_failed',
    safeDiagnostic,
    {
      httpStatus,
      requestMode
    }
  );
}

function shouldRetryCapabilityAttempt(err, requestMode) {
  return !!err
    && normalizeHttpStatus(err.httpStatus) === 400
    && requestMode !== 'prompt_json_only';
}

function classifyHttpStatusFamily(value) {
  const httpStatus = normalizeHttpStatus(value);
  if (httpStatus === 400) return 'http_400';
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) return 'http_4xx_non_400';
  if (httpStatus !== null && httpStatus >= 500 && httpStatus < 600) return 'http_5xx';
  if (httpStatus !== null) return 'http_other';
  return 'none';
}

function classifyAttemptOutcomeFamily(err, requestMode) {
  if (!err) return 'success';
  if (err.code === 'semantic_capability_adapter_timeout') return 'timeout';
  const httpStatus = normalizeHttpStatus(err.httpStatus);
  if (httpStatus === 400 && shouldRetryCapabilityAttempt(err, requestMode)) return 'http_400_retryable';
  if (httpStatus !== null) return 'http_non_400';
  const code = safeToken(err.code || err.message, null);
  if (code === 'invalid_json_response' || code === 'parse_error') return 'parse_error';
  if (code && /network|fetch|econn|socket|dns/i.test(code)) return 'network_error';
  if (code && /provider|api|gemini/i.test(code)) return 'provider_error';
  return 'unknown_error';
}

function buildAttemptLadderDiagnostic(attemptRecords, selectedMode) {
  const records = Array.isArray(attemptRecords)
    ? attemptRecords.filter(entry => entry && LIVE_REQUEST_MODE_SET.has(entry.requestMode))
    : [];
  const attemptedModes = records.map(entry => entry.requestMode);
  const schemaIndex = records.findIndex(entry => entry.requestMode === 'schema');
  const schemaRecord = schemaIndex >= 0 ? records[schemaIndex] : null;
  const schemaFallbackObserved = !!(
    schemaRecord
    && schemaRecord.outcomeFamily !== 'success'
    && schemaRecord.outcomeFamily !== 'not_attempted'
    && records[schemaIndex + 1]
  );

  return {
    attemptedModes,
    selectedMode: safeRequestMode(selectedMode),
    schemaAttempted: !!schemaRecord,
    schemaAttemptOutcomeFamily: schemaRecord
      ? safeAttemptOutcomeFamily(schemaRecord.outcomeFamily) || 'unknown_error'
      : 'not_attempted',
    schemaAttemptHttpStatusFamily: schemaRecord
      ? safeHttpStatusFamily(schemaRecord.httpStatusFamily) || 'none'
      : 'none',
    schemaFallbackObserved,
    fallbackFromMode: schemaFallbackObserved ? schemaRecord.requestMode : null,
    fallbackToMode: schemaFallbackObserved && records[schemaIndex + 1]
      ? records[schemaIndex + 1].requestMode
      : null,
    terminalMode: safeRequestMode(selectedMode)
      || (records.length ? records[records.length - 1].requestMode : null),
    attemptCount: records.length
  };
}

async function performCapabilityClientAttempt(client, request, requestMode, attemptTimeoutMs) {
  const clientRequest = buildCapabilityClientRequest(request, requestMode, attemptTimeoutMs);
  try {
    return await raceWithTimeout(
      () => callCapabilityClient(client, clientRequest),
      attemptTimeoutMs,
      requestMode
    );
  } catch (err) {
    throw normalizeCapabilityAttemptError(err, requestMode);
  }
}

async function performCapabilityFetchAttempt(fetchImpl, url, request, requestMode, attemptTimeoutMs) {
  const controller = new AbortController();
  const body = buildCapabilityFetchBody(request, requestMode, attemptTimeoutMs);
  try {
    const response = await raceWithTimeout(async () => {
      const fetchResponse = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      let payload = {};
      try {
        payload = await readJsonPayload(fetchResponse);
      } catch (_) {
        payload = {};
      }

      if (!fetchResponse || fetchResponse.ok !== true) {
        const fieldViolations = extractFieldViolations(payload);
        const diagnostic = buildSafeAdapterDiagnostic({
          adapterErrorCode: `gemini_http_${fetchResponse && fetchResponse.status || 'unknown'}`,
          httpStatus: fetchResponse && fetchResponse.status,
          requestMode,
          apiErrorKind: extractApiErrorKind(payload),
          fieldViolations
        });
        throw createCapabilityAdapterError(
          diagnostic && diagnostic.adapterErrorCode || 'gemini_http_unknown',
          diagnostic,
          {
            httpStatus: normalizeHttpStatus(fetchResponse && fetchResponse.status),
            requestMode
          }
        );
      }

      return payload;
    }, attemptTimeoutMs, requestMode);
    return response;
  } catch (err) {
    if (err && err.code === 'semantic_capability_adapter_timeout') {
      try {
        controller.abort();
      } catch (_) {
        // best effort only
      }
    }
    throw normalizeCapabilityAttemptError(err, requestMode);
  }
}

function shouldContinueAfterFailure(err, requestMode, nextAttempt) {
  if (!nextAttempt) return false;
  return shouldRetryCapabilityAttempt(err, requestMode);
}

function classifyFailureKind(err) {
  if (!err) return 'decision_ok';
  if (err.code === 'semantic_capability_adapter_timeout') return 'timeout';
  const httpStatus = normalizeHttpStatus(err.httpStatus);
  if (httpStatus === 503) return 'http_503_provider';
  if (httpStatus === 400) return 'http_400_schema';
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) return 'http_4xx';
  if (httpStatus !== null && httpStatus >= 500 && httpStatus < 600) return 'http_5xx';
  return 'adapter_error';
}

function wrapCapabilityAttemptResult(payload, requestMode, extraDiagnosticFields) {
  return {
    result: payload,
    adapterDiagnostic: buildSafeAdapterDiagnostic(Object.assign({
      requestMode,
      failureKind: 'decision_ok'
    }, isPlainObject(extraDiagnosticFields) ? extraDiagnosticFields : {}))
  };
}

async function callLiveGeminiCapability(request, options) {
  const client = resolveInjectedCapabilityClient(options);
  const apiKey = client ? null : getApiKey();
  const fetchImpl = client ? null : (options && options.fetch || globalThis.fetch);

  if (!client && !apiKey) throw createCapabilityAdapterError('gemini_api_key_missing');
  if (!client && typeof fetchImpl !== 'function') throw createCapabilityAdapterError('fetch_unavailable');

  const url = client
    ? null
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const totalTimeoutMs = resolveTimeoutMs({ timeoutMs: request && request.timeoutMs });
  const fallbackFloorMs = resolveFallbackAttemptFloorMs(totalTimeoutMs);
  const complexRequest = isComplexCapabilityRequest(request);
  const complexityReasons = getComplexityReasons(request);
  const attemptPlan = buildCapabilityAttemptPlan(request);
  const startedAt = Date.now();
  const attemptRecords = [];
  let lastError = null;

  for (let index = 0; index < LIVE_REQUEST_MODES.length; index += 1) {
    const requestMode = LIVE_REQUEST_MODES[index];
    const remainingAttempts = LIVE_REQUEST_MODES.length - index - 1;
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    const remainingBudgetMs = Math.max(0, totalTimeoutMs - elapsedMs);
    const reserveMs = remainingAttempts * fallbackFloorMs;
    const attemptTimeoutMs = Math.max(fallbackFloorMs, remainingBudgetMs - reserveMs);
    const diagnosticExtras = {
      totalTimeoutMs,
      terminalAttemptTimeoutMs: attemptTimeoutMs,
      isComplexCapabilityRequest: complexRequest,
      complexityReasons,
      attemptPlan
    };
    const attemptRecord = {
      requestMode,
      outcomeFamily: 'unknown_error',
      httpStatusFamily: 'none'
    };
    attemptRecords.push(attemptRecord);

    try {
      const payload = client
        ? await performCapabilityClientAttempt(client, request, requestMode, attemptTimeoutMs)
        : await performCapabilityFetchAttempt(fetchImpl, url, request, requestMode, attemptTimeoutMs);
      attemptRecord.outcomeFamily = 'success';
      attemptRecord.httpStatusFamily = 'none';
      return wrapCapabilityAttemptResult(payload, requestMode, Object.assign(
        {},
        diagnosticExtras,
        buildAttemptLadderDiagnostic(attemptRecords, requestMode)
      ));
    } catch (err) {
      lastError = normalizeCapabilityAttemptError(err, requestMode);
      attemptRecord.outcomeFamily = classifyAttemptOutcomeFamily(lastError, requestMode);
      attemptRecord.httpStatusFamily = classifyHttpStatusFamily(lastError && lastError.httpStatus);
      const nextMode = LIVE_REQUEST_MODES[index + 1];
      if (!shouldContinueAfterFailure(lastError, requestMode, nextMode)) {
        if (isPlainObject(lastError.safeDiagnostic)) {
          const canContinueToNext = !!nextMode && shouldRetryCapabilityAttempt(lastError, requestMode);
          const fallbackLadderReachable = !!nextMode;
          const laterModeSkipped = !!nextMode && !canContinueToNext;
          const skipReason = !nextMode
            ? 'no_next_mode'
            : laterModeSkipped
              ? (lastError.code === 'semantic_capability_adapter_timeout'
                ? 'not_continuable_on_timeout'
                : 'not_http_400_schema')
              : null;
          lastError.safeDiagnostic = Object.assign({}, lastError.safeDiagnostic, {
            totalTimeoutMs: Number.isFinite(diagnosticExtras.totalTimeoutMs) ? diagnosticExtras.totalTimeoutMs : null,
            terminalAttemptTimeoutMs: Number.isFinite(diagnosticExtras.terminalAttemptTimeoutMs) ? diagnosticExtras.terminalAttemptTimeoutMs : null,
            isComplexCapabilityRequest: typeof diagnosticExtras.isComplexCapabilityRequest === 'boolean' ? diagnosticExtras.isComplexCapabilityRequest : null,
            complexityReasons: Array.isArray(diagnosticExtras.complexityReasons) ? diagnosticExtras.complexityReasons : null,
            attemptPlan: Array.isArray(diagnosticExtras.attemptPlan) ? diagnosticExtras.attemptPlan : null,
            failureKind: classifyFailureKind(lastError),
            fallbackLadderReachable,
            laterModeSkipped,
            skipReason
          }, buildAttemptLadderDiagnostic(attemptRecords, null));
        }
        break;
      }
    }
  }

  if (lastError && lastError.code === 'semantic_capability_adapter_timeout') throw lastError;
  throw lastError || createCapabilityAdapterError('semantic_capability_adapter_request_failed');
}

function createSemanticCapabilityLlmAdapter(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = getCapabilityAdapterMode(src.mode);

  return {
    schemaVersion: ADAPTER_SCHEMA_VERSION,
    adapterLabel: 'semantic_capability_llm_adapter',
    provider: PROVIDER_GEMINI,
    mode,
    async evaluateSemanticCapability(payload) {
      if (mode !== MODE_GEMINI_LIVE) {
        throw new Error('semantic_capability_adapter_disabled');
      }
      const request = buildCapabilityAdapterRequest(payload, src);
      return callLiveGeminiCapability(request, src);
    }
  };
}

module.exports = {
  ADAPTER_SCHEMA_VERSION,
  GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS,
  LIVE_REQUEST_MODES,
  MODE_DISABLED,
  MODE_GEMINI_LIVE,
  PROVIDER_GEMINI,
  buildCapabilityAdapterRequest,
  buildCapabilityAttemptPlan,
  buildCapabilityClientRequest,
  buildCapabilityFetchBody,
  buildCapabilityPromptForRequestMode,
  buildSafeAdapterDiagnostic,
  buildSemanticCapabilityPrompt,
  callLiveGeminiCapability,
  classifyFailureKind,
  createSemanticCapabilityLlmAdapter,
  getApiKey,
  getCapabilityAdapterMode,
  getComplexityReasons,
  isComplexCapabilityRequest,
  normalizeCapabilityAdapterMode,
  resolveFallbackAttemptFloorMs,
  resolveInjectedCapabilityClient,
  resolveTimeoutMs,
  sanitizeGeminiSchema,
  sanitizeSchemaForGeminiResponse
};
