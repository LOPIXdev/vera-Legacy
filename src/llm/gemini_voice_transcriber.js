'use strict';

// Gemini Voice Transcriber Adapter — VERA Step 7A
//
// This module only returns structured transcription results.
// It never writes canonical files. Transcript execution must happen through
// semantic_intake / message_processor.

const fs = require('fs');
const path = require('path');

const mediaStore = require('../modules/media_store');

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 60000;
const TRANSCRIPTION_VERSION = '7A.2.0';
const GEMINI_ENDPOINT_FAMILY = 'generativelanguage.googleapis.com';
const LIVE_REQUEST_MODES = ['schema', 'json_mime_no_schema', 'prompt_json_only'];
const FORBIDDEN_DIAGNOSTIC_KEYS = new Set([
  'apiKey',
  'accessToken',
  'token',
  'authorization',
  'auth',
  'downloadUrl',
  'mediaUrl',
  'url',
  'signedUrl',
  'rawUrl',
  'base64',
  'audioBase64',
  'audioBytes',
  'bytes',
  'buffer',
  'headers'
]);

// MOCK_BOUNDARY: MOCK_TRANSCRIPTS is a deterministic compatibility/test
// transcript catalog. It is not production semantic truth and must not grow to
// solve real understanding bugs.
const MOCK_TRANSCRIPTS = {
  weight: 'Kilom doksan iki',
  meal: 'Az önce tavuk pilav yedim',
  profile: 'Brokoliyi sevmiyorum',
  report: 'Rapor ver',
  activity: 'Bugün 8000 adım attım',
  sleep_start: 'Uyudum',
  sleep_end: 'Uyandım',
  default: 'Bugün kahvaltıda iki yumurta yedim'
};

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function loadModelPolicy() {
  const fp = path.resolve(__dirname, '..', '..', 'config', 'model_policy.json');
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch (_) {
    return {};
  }
}

function resolveVoiceTranscriptionModel(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  return normalizeText(opts.voiceTranscriptionModel || opts.model)
    || normalizeText(process.env.VERA_VOICE_TRANSCRIPTION_MODEL)
    || normalizeText(policy.voice_transcription_model)
    || normalizeText(policy.default_llm)
    || DEFAULT_MODEL;
}

function resolveVoiceTimeoutMs(options) {
  const opts = options || {};
  const raw = opts.timeoutMs == null
    ? (process.env.VERA_GEMINI_VOICE_TIMEOUT_MS || process.env.VERA_GEMINI_TIMEOUT_MS)
    : opts.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 180000);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function resolveOptionalMediaMode(options) {
  const opts = options || {};
  const mediaMode = normalizeText(opts.mediaMode || opts.mediaDownloadMode);
  return mediaMode || null;
}

function resolveVoiceTranscriptionMode(options) {
  const opts = options || {};
  const policy = loadModelPolicy();

  const explicit = normalizeText(opts.voiceTranscriptionMode || opts.mode).toLowerCase();
  if (explicit === 'disabled' || explicit === 'stub') return 'disabled';
  if (explicit === 'mock' || explicit === 'mock_transcription') return 'mock';
  if (explicit === 'gemini' || explicit === 'live' || explicit === 'future_gemini_audio') return 'gemini';

  const envMode = normalizeText(process.env.VERA_VOICE_TRANSCRIPTION_MODE).toLowerCase();
  if (envMode === 'disabled' || envMode === 'stub') return 'disabled';
  if (envMode === 'mock' || envMode === 'mock_transcription') return 'mock';
  if (envMode === 'gemini' || envMode === 'live' || envMode === 'future_gemini_audio') return 'gemini';

  if (String(process.env.VERA_VOICE_TRANSCRIPTION_ENABLED || '').trim().toLowerCase() === 'true') {
    return 'gemini';
  }

  const policyMode = normalizeText(policy.voice_transcription_default_mode).toLowerCase();
  if (policyMode === 'mock') return 'mock';
  if (policyMode === 'gemini' || policyMode === 'live') return 'gemini';

  return 'disabled';
}

function isLiveNetworkAllowed(options) {
  const opts = options || {};
  const raw = opts.voiceAllowLiveNetwork != null
    ? opts.voiceAllowLiveNetwork
    : opts.allowLiveNetwork != null
      ? opts.allowLiveNetwork
      : process.env.VERA_VOICE_ALLOW_LIVE_NETWORK != null
        ? process.env.VERA_VOICE_ALLOW_LIVE_NETWORK
        : process.env.VERA_ALLOW_LIVE_NETWORK;
  return String(raw || '').trim().toLowerCase() === 'true';
}

function describeVoiceRuntimeConfig(options) {
  const opts = options || {};
  const transcriptionMode = resolveVoiceTranscriptionMode(opts);
  const liveNetworkAllowed = isLiveNetworkAllowed(opts);
  const hasGeminiApiKey = !!getApiKey();
  const mediaMode = resolveOptionalMediaMode(opts);
  const warnings = [];
  let refusalReason = null;

  if (transcriptionMode === 'disabled') {
    refusalReason = 'voice_transcription_disabled';
    warnings.push('Voice transcription mode is disabled.');
  } else if (transcriptionMode === 'mock') {
    refusalReason = 'voice_transcription_mock_mode';
    warnings.push('Voice transcription mode is mock; live transcription remains disabled.');
  } else {
    if (!hasGeminiApiKey) {
      refusalReason = 'gemini_api_key_missing';
      warnings.push('GEMINI_API_KEY or GOOGLE_API_KEY is missing.');
    }
    if (!liveNetworkAllowed) {
      refusalReason = refusalReason || 'voice_live_network_not_allowed';
      warnings.push('VERA_VOICE_ALLOW_LIVE_NETWORK or VERA_ALLOW_LIVE_NETWORK is not true.');
    }
  }

  return {
    transcriptionMode,
    model: resolveVoiceTranscriptionModel(opts),
    timeoutMs: resolveVoiceTimeoutMs(opts),
    liveNetworkAllowed,
    hasGeminiApiKey,
    readyForLive: transcriptionMode === 'gemini' && liveNetworkAllowed && hasGeminiApiKey,
    refusalReason,
    warnings,
    version: TRANSCRIPTION_VERSION,
    mediaMode
  };
}

function sanitizeDiagnosticValue(value) {
  if (value == null) return value;
  if (typeof value === 'string') {
    if (/https?:\/\//i.test(value)) return '[REDACTED_URL]';
    if (/authorization|bearer|token|apikey|api_key|base64/i.test(value)) return '[REDACTED]';
    if (value.length > 400) return '[REDACTED_LONG_STRING]';
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(item => sanitizeDiagnosticValue(item));
  }
  if (!isPlainObject(value)) return String(value);
  const out = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (FORBIDDEN_DIAGNOSTIC_KEYS.has(key)) continue;
    out[key] = sanitizeDiagnosticValue(rawValue);
  }
  return out;
}

function buildSafeDiagnostic(details) {
  return sanitizeDiagnosticValue(isPlainObject(details) ? details : {}) || null;
}

function sanitizeDiagnosticMessage(value) {
  const sanitized = sanitizeDiagnosticValue(value);
  const text = typeof sanitized === 'string' ? sanitized.trim() : '';
  if (!text) return null;
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function resolveArtifactAbsolutePath(input, options) {
  const src = isPlainObject(input) ? input : {};
  const opts = options || {};
  const artifact = src.mediaArtifact && isPlainObject(src.mediaArtifact) ? src.mediaArtifact : {};
  const localPath = normalizeText(artifact.localPath);
  if (!localPath || !opts.rootDir) return null;
  return mediaStore.resolveLocalMediaPath(opts.rootDir, localPath);
}

function validateTranscriptText(transcriptText) {
  const normalized = normalizeText(transcriptText);
  if (!normalized) return { ok: false, error: 'transcriptText must be non-empty' };
  if (normalized.length > 4000) return { ok: false, error: 'transcriptText too long' };
  return { ok: true, text: normalized };
}

function buildGeminiVoiceRequestBody(prompt, inlineMimeType, bytes, requestMode) {
  const contents = [{
    role: 'user',
    parts: [
      {
        text: requestMode === 'prompt_json_only'
          ? `${prompt}\nReturn JSON only with no markdown fence.`
          : prompt
      },
      {
        inlineData: {
          mimeType: inlineMimeType,
          data: bytes.toString('base64')
        }
      }
    ]
  }];
  const generationConfig = {
    temperature: 0.1
  };
  if (requestMode === 'schema') {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = buildVoiceTranscriptionResponseSchema();
  } else if (requestMode === 'json_mime_no_schema') {
    generationConfig.responseMimeType = 'application/json';
  }
  return { contents, generationConfig };
}

async function readJsonPayload(response) {
  if (response && typeof response.text === 'function') {
    const rawText = await response.text();
    if (!normalizeText(rawText)) return {};
    return JSON.parse(rawText);
  }
  if (response && typeof response.json === 'function') {
    return response.json();
  }
  return {};
}

function extractErrorDetailTypes(payload) {
  const details = payload && payload.error && Array.isArray(payload.error.details)
    ? payload.error.details
    : [];
  return details.map(detail => {
    if (isPlainObject(detail) && normalizeText(detail['@type'])) return normalizeText(detail['@type']);
    if (isPlainObject(detail) && normalizeText(detail.type)) return normalizeText(detail.type);
    return '';
  }).filter(Boolean);
}

function buildGeminiFailureDiagnostic(fields, options) {
  const src = isPlainObject(fields) ? fields : {};
  const diagnostic = {
    errorType: normalizeText(src.errorType) || 'voice_transcription_failed',
    stage: normalizeText(src.stage) || 'request_failed',
    model: normalizeText(src.model) || resolveVoiceTranscriptionModel(options),
    requestMode: LIVE_REQUEST_MODES.includes(src.requestMode) ? src.requestMode : 'schema'
  };
  if (Number.isInteger(src.httpStatus)) diagnostic.httpStatus = src.httpStatus;
  if (normalizeText(src.googleStatus)) diagnostic.googleStatus = normalizeText(src.googleStatus);
  if (sanitizeDiagnosticMessage(src.googleMessage || src.message)) {
    diagnostic.googleMessage = sanitizeDiagnosticMessage(src.googleMessage || src.message);
  }
  const detailTypes = Array.isArray(src.googleDetailTypes) ? src.googleDetailTypes.filter(Boolean).slice(0, 8) : [];
  if (detailTypes.length) diagnostic.googleDetailTypes = detailTypes;
  return buildSafeDiagnostic(diagnostic);
}

function buildResult(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const transcriptText = normalizeText(src.transcriptText || src.transcript);
  const warnings = Array.isArray(src.warnings) ? src.warnings.map(String) : [];
  const diagnostic = src.diagnostic == null ? null : buildSafeDiagnostic(src.diagnostic);
  const mode = resolveVoiceTranscriptionMode({ voiceTranscriptionMode: src.mode });
  const refusalReason = normalizeText(src.refusalReason) || null;
  const out = {
    ok: src.ok === true,
    mode,
    model: normalizeText(src.model) || resolveVoiceTranscriptionModel({}),
    transcriptText,
    transcript: transcriptText,
    language: normalizeText(src.language) || (transcriptText ? 'tr' : 'unknown'),
    confidence: Number.isFinite(src.confidence) ? src.confidence : null,
    durationMs: Number.isFinite(src.durationMs) ? Math.max(0, Math.round(src.durationMs)) : null,
    warnings,
    diagnostic,
    refusalReason
  };
  return out;
}

function safeFallbackResult(warnings, mode, extras) {
  const src = isPlainObject(extras) ? extras : {};
  return buildResult({
    ok: false,
    mode: mode || 'disabled',
    model: src.model || resolveVoiceTranscriptionModel(src),
    transcriptText: '',
    language: src.language || 'unknown',
    confidence: null,
    durationMs: src.durationMs,
    warnings: Array.isArray(warnings) ? warnings : [],
    diagnostic: src.diagnostic || null,
    refusalReason: src.refusalReason || null
  });
}

function buildVoiceTranscriptionPrompt(input) {
  const src = isPlainObject(input) ? input : {};
  const audioMetadata = isPlainObject(src.audioMetadata) ? src.audioMetadata : {};
  const mimeType = normalizeText(src.mimeType || audioMetadata.mimeType);
  const mediaItemId = normalizeText(src.mediaItemId || (src.mediaArtifact && src.mediaArtifact.mediaItemId));
  const durationSec = src.durationSeconds || audioMetadata.durationSeconds || null;

  return [
    'You are VERA voice transcriber.',
    'Return JSON only. Do not include markdown.',
    'Transcribe the Turkish audio exactly as spoken.',
    'Do not translate. Do not summarize. Do not write final assistant text.',
    'Output shape:',
    '{"ok":true,"mode":"gemini","model":"gemini-2.5-flash","transcriptText":"...","language":"tr","confidence":0.85,"durationMs":1200,"warnings":[],"diagnostic":null}',
    `Audio MIME type: ${mimeType || '(unknown)'}`,
    `Duration seconds: ${durationSec != null ? durationSec : '(unknown)'}`,
    `Media item ID: ${mediaItemId || '(none)'}`
  ].join('\n');
}

function buildVoiceTranscriptionResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'mode', 'model', 'transcriptText', 'language', 'confidence', 'durationMs', 'warnings', 'diagnostic'],
    properties: {
      ok: { type: 'boolean' },
      mode: { type: 'string', enum: ['disabled', 'mock', 'gemini'] },
      model: { type: 'string' },
      transcriptText: { type: 'string' },
      language: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      confidence: { anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, { type: 'null' }] },
      durationMs: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
      warnings: { type: 'array', items: { type: 'string' } },
      diagnostic: { anyOf: [{ type: 'object' }, { type: 'null' }] }
    }
  };
}

function validateVoiceTranscriptionResult(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['result must be an object'], result: null };
  }

  const transcriptText = Object.prototype.hasOwnProperty.call(raw, 'transcriptText')
    ? raw.transcriptText
    : raw.transcript;

  if (typeof raw.ok !== 'boolean') errors.push('ok must be boolean');
  if (!['disabled', 'mock', 'gemini'].includes(raw.mode)) errors.push('mode must be disabled|mock|gemini');
  if (typeof raw.model !== 'string' || !normalizeText(raw.model)) errors.push('model must be non-empty string');
  if (typeof transcriptText !== 'string') errors.push('transcriptText must be a string');
  if (raw.ok === true) {
    const transcriptValidation = validateTranscriptText(transcriptText);
    if (!transcriptValidation.ok) errors.push(transcriptValidation.error);
  }
  if (raw.language !== null && raw.language !== undefined && typeof raw.language !== 'string') {
    errors.push('language must be string or null');
  }
  if (raw.confidence !== null && raw.confidence !== undefined) {
    if (typeof raw.confidence !== 'number' || raw.confidence < 0 || raw.confidence > 1) {
      errors.push('confidence must be number between 0 and 1 or null');
    }
  }
  if (raw.durationMs !== null && raw.durationMs !== undefined) {
    if (typeof raw.durationMs !== 'number' || raw.durationMs < 0) {
      errors.push('durationMs must be number >= 0 or null');
    }
  }
  if (!Array.isArray(raw.warnings)) errors.push('warnings must be array');
  if (raw.diagnostic !== null && raw.diagnostic !== undefined && !isPlainObject(raw.diagnostic)) {
    errors.push('diagnostic must be object or null');
  }

  return {
    ok: errors.length === 0,
    errors,
    result: errors.length === 0
      ? buildResult(Object.assign({}, raw, { transcriptText }))
      : null
  };
}

function stripJsonFence(text) {
  const t = normalizeText(text);
  const match = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : t;
}

function extractTextFromApiShape(rawResponse) {
  if (typeof rawResponse === 'string') return rawResponse;
  if (!isPlainObject(rawResponse)) throw new Error('response must be object or string');
  if (typeof rawResponse.output_text === 'string') return rawResponse.output_text;
  if (typeof rawResponse.text === 'string') return rawResponse.text;

  const candidate = rawResponse.candidates && rawResponse.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : null;
  if (parts) {
    const joined = parts
      .map(part => typeof part.text === 'string' ? part.text : '')
      .filter(Boolean)
      .join('');
    if (joined) return joined;
  }

  throw new Error('response text not found in API shape');
}

function parseGeminiVoiceTranscriptionResponse(rawResponse) {
  if (isPlainObject(rawResponse) && (Object.prototype.hasOwnProperty.call(rawResponse, 'transcriptText') || Object.prototype.hasOwnProperty.call(rawResponse, 'transcript'))) {
    return buildResult(rawResponse);
  }
  const text = stripJsonFence(extractTextFromApiShape(rawResponse));
  return buildResult(JSON.parse(text));
}

// MOCK_BOUNDARY: pickMockTranscript selects from the fixed mock transcript
// boundary only. New understanding must go through the semantic owner path.
function pickMockTranscript(input) {
  const src = isPlainObject(input) ? input : {};
  const audioMetadata = isPlainObject(src.audioMetadata) ? src.audioMetadata : {};
  const explicit = normalizeText(src.mockTranscript || audioMetadata.mockTranscript);
  if (explicit) return explicit;

  const hint = normalizeText(src.transcriptHint || audioMetadata.transcriptHint).toLowerCase();
  if (hint && MOCK_TRANSCRIPTS[hint]) return MOCK_TRANSCRIPTS[hint];
  return MOCK_TRANSCRIPTS.default;
}

function createMockVoiceTranscription(input, options) {
  const startedAt = Date.now();
  const model = resolveVoiceTranscriptionModel(options);
  return buildResult({
    ok: true,
    mode: 'mock',
    model,
    transcriptText: pickMockTranscript(input),
    language: 'tr',
    confidence: 0.78,
    durationMs: Math.max(0, Date.now() - startedAt),
    warnings: [],
    diagnostic: {
      version: TRANSCRIPTION_VERSION,
      backend: 'mock_voice_transcriber'
    }
  });
}

function createMockVoiceTranscriber(defaultOptions) {
  const preset = defaultOptions && typeof defaultOptions === 'object'
    ? JSON.parse(JSON.stringify(defaultOptions))
    : {};
  return function mockVoiceTranscriber(input, overrideOptions) {
    return createMockVoiceTranscription(input, Object.assign({}, preset, overrideOptions, {
      voiceTranscriptionMode: 'mock'
    }));
  };
}

function resolveInjectedGeminiClient(options) {
  const opts = options || {};
  return opts.geminiClient || opts.client || null;
}

async function callInjectedGeminiClient(input, options) {
  const client = resolveInjectedGeminiClient(options);
  if (!client) {
    throw new Error('gemini_voice_client_missing');
  }

  if (typeof client === 'function') {
    return client(input, options);
  }
  if (typeof client.transcribeVoice === 'function') {
    return client.transcribeVoice(input, options);
  }
  if (typeof client.transcribeAudio === 'function') {
    return client.transcribeAudio(input, options);
  }

  throw new Error('gemini_voice_client_invalid');
}

function resolveFetchImpl(options) {
  const opts = options || {};
  if (typeof opts.fetchImpl === 'function') return opts.fetchImpl;
  if (typeof opts.fetch === 'function') return opts.fetch;
  if (typeof global.fetch === 'function') return global.fetch.bind(global);
  return null;
}

function prepareLocalAudioArtifact(input, options) {
  const src = isPlainObject(input) ? input : {};
  const opts = options || {};
  const artifact = src.mediaArtifact && isPlainObject(src.mediaArtifact) ? src.mediaArtifact : {};
  const absolutePath = resolveArtifactAbsolutePath(src, opts);
  const mimeType = mediaStore.normalizeMimeType(artifact.mimeType || src.mimeType || (src.audioMetadata && src.audioMetadata.mimeType)) || '';

  if (!opts.rootDir) {
    return { ok: false, error: 'rootDir_missing', absolutePath: null, mimeType, sizeBytes: null, bytes: null };
  }
  if (!normalizeText(artifact.localPath)) {
    return { ok: false, error: 'local_media_path_missing', absolutePath: null, mimeType, sizeBytes: null, bytes: null };
  }
  if (!absolutePath) {
    return { ok: false, error: 'local_media_path_unsafe', absolutePath: null, mimeType, sizeBytes: null, bytes: null };
  }
  if (!mimeType) {
    return { ok: false, error: 'local_media_mime_missing', absolutePath, mimeType, sizeBytes: null, bytes: null };
  }

  let stat;
  try {
    stat = fs.statSync(absolutePath);
  } catch (_) {
    return { ok: false, error: 'local_media_artifact_missing', absolutePath, mimeType, sizeBytes: null, bytes: null };
  }
  if (!stat.isFile()) {
    return { ok: false, error: 'local_media_artifact_not_file', absolutePath, mimeType, sizeBytes: null, bytes: null };
  }

  const constraints = mediaStore.validateMediaConstraints(mimeType, stat.size, {
    maxBytes: opts.maxBytes || mediaStore.DEFAULT_MAX_BYTES
  });
  if (!constraints.ok) {
    return {
      ok: false,
      error: 'local_media_artifact_invalid',
      absolutePath,
      mimeType,
      sizeBytes: stat.size,
      bytes: null,
      validationErrors: constraints.errors.slice()
    };
  }

  try {
    return {
      ok: true,
      error: null,
      absolutePath,
      mimeType,
      sizeBytes: stat.size,
      bytes: fs.readFileSync(absolutePath)
    };
  } catch (_) {
    return { ok: false, error: 'local_media_artifact_read_failed', absolutePath, mimeType, sizeBytes: stat.size, bytes: null };
  }
}

async function performGeminiVoiceFetchAttempt(context, requestMode) {
  const startedAt = Date.now();
  const response = await context.fetchImpl(context.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildGeminiVoiceRequestBody(context.prompt, context.inlineMimeType, context.bytes, requestMode)),
    signal: context.signal
  });

  let payload = {};
  try {
    payload = await readJsonPayload(response);
  } catch (error) {
    return {
      ok: false,
      requestMode,
      durationMs: Date.now() - startedAt,
      warningCode: 'gemini_invalid_json',
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: 'response_parse_error',
        stage: 'invalid_json',
        httpStatus: response && Number.isInteger(response.status) ? response.status : null,
        model: context.model,
        requestMode,
        message: error && error.message || 'Gemini voice API returned invalid JSON.'
      }, context.options)
    };
  }

  if (!response.ok) {
    const googleError = payload && payload.error || {};
    return {
      ok: false,
      requestMode,
      durationMs: Date.now() - startedAt,
      warningCode: `gemini_http_${response.status}`,
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: 'http_error',
        stage: 'non_2xx',
        httpStatus: response.status,
        googleStatus: googleError.status,
        googleMessage: googleError.message || response.statusText || `HTTP ${response.status}`,
        googleDetailTypes: extractErrorDetailTypes(payload),
        model: context.model,
        requestMode
      }, context.options)
    };
  }

  let parsed;
  try {
    parsed = parseGeminiVoiceTranscriptionResponse(payload);
  } catch (error) {
    return {
      ok: false,
      requestMode,
      durationMs: Date.now() - startedAt,
      warningCode: 'gemini_response_parse_failed',
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: 'response_shape_error',
        stage: 'response_parse_failed',
        httpStatus: response.status,
        model: context.model,
        requestMode,
        message: error && error.message || 'Gemini voice response parse failed.'
      }, context.options)
    };
  }

  const validation = validateVoiceTranscriptionResult(Object.assign({}, parsed, {
    mode: 'gemini',
    model: parsed.model || context.model,
    durationMs: parsed.durationMs != null ? parsed.durationMs : Date.now() - startedAt,
    diagnostic: parsed.diagnostic || {
      stage: 'completed',
      model: context.model,
      requestMode
    }
  }));
  if (!validation.ok) {
    return {
      ok: false,
      requestMode,
      durationMs: Date.now() - startedAt,
      warningCode: 'gemini_transcription_invalid',
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: 'quality_gate_error',
        stage: 'quality_gate_failed',
        httpStatus: response.status,
        model: context.model,
        requestMode,
        message: validation.errors.join('; ')
      }, context.options)
    };
  }

  return {
    ok: true,
    requestMode,
    durationMs: Date.now() - startedAt,
    result: buildResult(Object.assign({}, validation.result, {
      mode: 'gemini',
      model: validation.result.model || context.model,
      durationMs: validation.result.durationMs != null ? validation.result.durationMs : Date.now() - startedAt,
      diagnostic: validation.result.diagnostic || {
        stage: 'completed',
        model: context.model,
        requestMode
      }
    }))
  };
}

function validateGeminiVoiceConfig(input, options) {
  const opts = options || {};
  const runtime = describeVoiceRuntimeConfig(opts);
  const mediaArtifact = input && input.mediaArtifact && typeof input.mediaArtifact === 'object'
    ? input.mediaArtifact
    : null;
  const localMediaPresent = !!(mediaArtifact && normalizeText(mediaArtifact.localPath));
  const clientInjected = !!resolveInjectedGeminiClient(opts);
  const fetchAvailable = !!resolveFetchImpl(opts);
  const rootDirPresent = !!opts.rootDir;
  const apiRequirementSatisfied = runtime.hasGeminiApiKey || clientInjected;
  const missingFields = [];
  const warnings = runtime.warnings.slice();

  if (!runtime.liveNetworkAllowed) missingFields.push('VERA_VOICE_ALLOW_LIVE_NETWORK');
  if (!apiRequirementSatisfied) missingFields.push('GEMINI_API_KEY');
  if (!rootDirPresent) missingFields.push('rootDir');
  if (!localMediaPresent) warnings.push('local_media_artifact_missing');
  if (!clientInjected && !fetchAvailable) warnings.push('gemini_fetch_unavailable');

  return {
    mode: 'gemini',
    model: runtime.model,
    timeoutMs: runtime.timeoutMs,
    allowLiveNetwork: runtime.liveNetworkAllowed,
    apiKeyPresent: runtime.hasGeminiApiKey,
    apiRequirementSatisfied,
    localMediaPresent,
    clientInjected,
    fetchAvailable,
    rootDirPresent,
    runtimeReady: runtime.readyForLive,
    refusalReason: runtime.refusalReason,
    liveReady: runtime.liveNetworkAllowed
      && apiRequirementSatisfied
      && localMediaPresent
      && rootDirPresent
      && (clientInjected || fetchAvailable),
    missingFields,
    warnings,
    diagnostic: buildSafeDiagnostic({
      version: runtime.version,
      transcriptionMode: runtime.transcriptionMode,
      allowLiveNetwork: runtime.liveNetworkAllowed,
      apiKeyPresent: runtime.hasGeminiApiKey ? '[SET]' : '[MISSING]',
      apiRequirementSatisfied,
      localMediaPresent,
      clientInjected,
      fetchAvailable,
      rootDirPresent,
      timeoutMs: runtime.timeoutMs,
      runtimeReady: runtime.readyForLive,
      refusalReason: runtime.refusalReason
    })
  };
}

async function transcribeVoiceWithGemini(input, options) {
  const startedAt = Date.now();
  const config = validateGeminiVoiceConfig(input, options);
  if (!config.allowLiveNetwork) {
    return safeFallbackResult(['voice_live_network_not_allowed'], 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: Object.assign({}, config.diagnostic, { missingFields: ['VERA_VOICE_ALLOW_LIVE_NETWORK'] }),
      refusalReason: 'voice_live_network_not_allowed'
    });
  }
  if (!config.apiRequirementSatisfied) {
    return safeFallbackResult(['gemini_api_key_missing'], 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: Object.assign({}, config.diagnostic, { missingFields: ['GEMINI_API_KEY'] }),
      refusalReason: 'gemini_api_key_missing'
    });
  }
  if (!config.rootDirPresent) {
    return safeFallbackResult(['voice_media_root_missing'], 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: config.diagnostic,
      refusalReason: 'voice_media_root_missing'
    });
  }
  if (!config.localMediaPresent) {
    return safeFallbackResult(['voice_media_artifact_missing'], 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: config.diagnostic,
      refusalReason: 'voice_media_artifact_missing'
    });
  }

  const artifact = prepareLocalAudioArtifact(input, options);
  if (!artifact.ok) {
    const warnings = artifact.validationErrors && artifact.validationErrors.length
      ? ['voice_media_artifact_invalid'].concat(artifact.validationErrors)
      : ['voice_media_artifact_missing'];
    return safeFallbackResult(warnings, 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: 'artifact_error',
        stage: 'artifact_prepare_failed',
        model: config.model,
        requestMode: 'schema',
        message: artifact.error
      }, options),
      refusalReason: 'voice_media_artifact_missing'
    });
  }

  try {
    if (config.clientInjected) {
      const raw = await callInjectedGeminiClient(Object.assign({}, input, {
        mediaArtifact: Object.assign({}, input && input.mediaArtifact || {}, {
          mimeType: artifact.mimeType,
          sizeBytes: artifact.sizeBytes
        }),
        mimeType: artifact.mimeType,
        sizeBytes: artifact.sizeBytes
      }), Object.assign({}, options, {
        model: config.model,
        timeoutMs: config.timeoutMs
      }));
      const parsed = parseGeminiVoiceTranscriptionResponse(raw);
      const validation = validateVoiceTranscriptionResult(Object.assign({}, parsed, {
        mode: 'gemini',
        model: parsed.model || config.model,
        durationMs: parsed.durationMs != null ? parsed.durationMs : Date.now() - startedAt,
        diagnostic: parsed.diagnostic || config.diagnostic
      }));
      if (!validation.ok) {
        return safeFallbackResult(['gemini_transcription_invalid', ...validation.errors], 'gemini', {
          model: config.model,
          durationMs: Date.now() - startedAt,
          diagnostic: config.diagnostic,
          refusalReason: 'gemini_transcription_invalid'
        });
      }
      return validation.result;
    }

    const fetchImpl = resolveFetchImpl(options);
    if (!fetchImpl) {
      return safeFallbackResult(['gemini_fetch_unavailable'], 'gemini', {
        model: config.model,
        durationMs: Date.now() - startedAt,
        diagnostic: config.diagnostic,
        refusalReason: 'gemini_fetch_unavailable'
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    const prompt = buildVoiceTranscriptionPrompt({
      audioMetadata: input && input.audioMetadata || null,
      mediaArtifact: input && input.mediaArtifact || null,
      mimeType: artifact.mimeType,
      sizeBytes: artifact.sizeBytes
    });
    const url = `https://${GEMINI_ENDPOINT_FAMILY}/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(getApiKey())}`;
    let lastFailure = null;

    try {
      for (const requestMode of LIVE_REQUEST_MODES) {
        const attempt = await performGeminiVoiceFetchAttempt({
          fetchImpl,
          url,
          prompt,
          bytes: artifact.bytes,
          inlineMimeType: artifact.mimeType,
          model: config.model,
          signal: controller.signal,
          options
        }, requestMode);
        if (attempt.ok) return attempt.result;
        lastFailure = attempt;
        if (!(attempt.warningCode === 'gemini_http_400' && requestMode !== 'prompt_json_only')) break;
      }
    } finally {
      clearTimeout(timer);
    }

    return safeFallbackResult(
      [lastFailure && lastFailure.warningCode || 'gemini_transcription_failed'].filter(Boolean),
      'gemini',
      {
        model: config.model,
        durationMs: Date.now() - startedAt,
        diagnostic: lastFailure && lastFailure.diagnostic || config.diagnostic,
        refusalReason: lastFailure && lastFailure.warningCode === 'gemini_transcription_invalid'
          ? 'gemini_transcription_invalid'
          : 'gemini_transcription_failed'
      }
    );
  } catch (err) {
    return safeFallbackResult(['gemini_transcription_failed'], 'gemini', {
      model: config.model,
      durationMs: Date.now() - startedAt,
      diagnostic: buildGeminiFailureDiagnostic({
        errorType: err && err.name === 'AbortError' ? 'timeout_error' : 'request_error',
        stage: 'request_failed',
        model: config.model,
        requestMode: 'schema',
        message: err && err.message ? err.message : 'gemini_transcription_failed'
      }, options),
      refusalReason: 'gemini_transcription_failed'
    });
  }
}

async function transcribeVoiceMessage(input, options) {
  const mode = resolveVoiceTranscriptionMode(options);
  if (mode === 'disabled') {
    return safeFallbackResult(['voice_transcription_disabled'], 'disabled', {
      model: resolveVoiceTranscriptionModel(options),
      diagnostic: {
        version: TRANSCRIPTION_VERSION,
        allowLiveNetwork: isLiveNetworkAllowed(options)
      },
      refusalReason: 'voice_transcription_disabled'
    });
  }
  if (mode === 'mock') {
    return createMockVoiceTranscription(input, options);
  }
  return transcribeVoiceWithGemini(input, options);
}

function transcribeVoice(input, options) {
  const mode = resolveVoiceTranscriptionMode(options);
  if (mode === 'mock') return createMockVoiceTranscription(input, options);
  if (mode === 'disabled') {
    return safeFallbackResult(['voice_transcription_disabled'], 'disabled', {
      model: resolveVoiceTranscriptionModel(options),
      diagnostic: {
        version: TRANSCRIPTION_VERSION,
        allowLiveNetwork: isLiveNetworkAllowed(options)
      },
      refusalReason: 'voice_transcription_disabled'
    });
  }
  return safeFallbackResult(['voice_transcription_requires_async'], 'gemini', {
    model: resolveVoiceTranscriptionModel(options),
    diagnostic: {
      version: TRANSCRIPTION_VERSION,
      requiresAsync: true
    },
    refusalReason: 'voice_transcription_requires_async'
  });
}

module.exports = {
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  TRANSCRIPTION_VERSION,
  MOCK_TRANSCRIPTS,
  buildVoiceTranscriptionPrompt,
  buildVoiceTranscriptionResponseSchema,
  validateVoiceTranscriptionResult,
  parseGeminiVoiceTranscriptionResponse,
  describeVoiceRuntimeConfig,
  resolveVoiceTranscriptionMode,
  resolveVoiceTranscriptionModel,
  resolveVoiceTimeoutMs,
  isLiveNetworkAllowed,
  safeFallbackResult,
  pickMockTranscript,
  createMockVoiceTranscriber,
  createMockVoiceTranscription,
  validateGeminiVoiceConfig,
  transcribeVoiceWithGemini,
  transcribeVoiceMessage,
  transcribeVoice
};
