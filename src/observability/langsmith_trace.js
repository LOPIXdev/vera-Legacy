'use strict';

const crypto = require('crypto');

const TRACE_MODE_OFF = 'off';
const TRACE_MODE_TRACE_ONLY = 'trace_only';
const ALLOWED_TRACE_MODES = new Set([
  TRACE_MODE_OFF,
  TRACE_MODE_TRACE_ONLY
]);

const CHECKPOINT_NAME_PREFIX = 'vera.checkpoint.';
const TRACE_NAME = 'vera.whatsapp.message';
const TRACE_TAGS = Object.freeze(['vera', 'ls1', 'safe_trace']);
const DEFAULT_SAMPLE_RATE = 1;
const MIN_SAMPLE_RATE = 0;
const MAX_SAMPLE_RATE = 1;
const MAX_EVENTS = 32;
const MAX_NUMBER = 1000000;

const ALLOWED_SCALARS = Object.freeze({
  traceId: 'token',
  messageType: 'token',
  originalMessageType: 'token',
  effectiveSemanticMessageType: 'token',
  hasTranscript: 'boolean',
  transcriptLength: 'number',
  textLength: 'number',
  hasActivePending: 'boolean',
  activePendingType: 'token',
  activeQuestionType: 'token',
  cortexDecision: 'token',
  cortexReason: 'token',
  legacyIntent: 'token',
  routeIntent: 'token',
  mealEvidenceIntent: 'token',
  pendingCreated: 'boolean',
  pendingConfirmed: 'boolean',
  pendingCancelled: 'boolean',
  writeAttempted: 'boolean',
  deleteAttempted: 'boolean',
  reportAttempted: 'boolean',
  canonicalMutationKind: 'token',
  replyKind: 'token',
  outboxAttempted: 'boolean',
  errorToken: 'token',
  profileIntent: 'token',
  profileApplied: 'boolean',
  routeSource: 'token',
  fallbackReason: 'token',
  lifecycleStage: 'token',
  semanticFrontDecision: 'token',
  semanticFrontReason: 'token',
  semanticFrontApplied: 'boolean',
  tcoreDecision: 'token',
  tcorePhase: 'token',
  checkpointCount: 'number'
});

const PENDING_SUBMISSIONS = new Set();
let cachedLangSmithModule;

const NOOP_TRACE_SESSION = Object.freeze({
  mode: TRACE_MODE_OFF,
  enabled: false,
  sampled: false,
  traceId: null,
  run: null,
  finalized: true
});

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
  const token = text.slice(0, maxLength || 80).toLowerCase();
  return /^[a-z0-9_:-]+$/.test(token) ? token : null;
}

function normalizeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  const bounded = Math.max(-MAX_NUMBER, Math.min(MAX_NUMBER, Math.round(num)));
  return bounded;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeTraceMode(value) {
  const token = normalizeToken(value, 32);
  return ALLOWED_TRACE_MODES.has(token) ? token : TRACE_MODE_OFF;
}

function safeLoadLangSmith() {
  if (cachedLangSmithModule !== undefined) return cachedLangSmithModule;
  try {
    cachedLangSmithModule = require('langsmith');
  } catch (_err) {
    cachedLangSmithModule = null;
  }
  return cachedLangSmithModule;
}

function getTraceMode(explicitMode) {
  if (explicitMode != null) return normalizeTraceMode(explicitMode);
  return normalizeTraceMode(process.env.VERA_LANGSMITH_TRACE_MODE);
}

function resolveSampleRate(explicitRate) {
  const raw = explicitRate == null ? process.env.VERA_LANGSMITH_TRACE_SAMPLE_RATE : explicitRate;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_SAMPLE_RATE;
  return Math.max(MIN_SAMPLE_RATE, Math.min(MAX_SAMPLE_RATE, parsed));
}

function hashRef(prefix, value) {
  const text = normalizeText(value);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)}`;
}

function buildTraceSeed(fields) {
  const safeFields = isPlainObject(fields) ? fields : {};
  return JSON.stringify({
    provider: normalizeToken(safeFields.provider, 32) || '',
    messageType: normalizeToken(safeFields.messageType, 24) || '',
    originalMessageType: normalizeToken(safeFields.originalMessageType, 24) || '',
    effectiveSemanticMessageType: normalizeToken(safeFields.effectiveSemanticMessageType, 24) || '',
    nowIso: normalizeText(safeFields.nowIso) || '',
    sourceMessageIdHash: hashRef('source', safeFields.sourceMessageId) || '',
    providerUserHash: hashRef('provider_user', safeFields.providerUserId) || '',
    userHash: hashRef('user', safeFields.userId) || ''
  });
}

function buildTraceToken(fields) {
  return 'ls_trace_' + crypto.createHash('sha256').update(buildTraceSeed(fields), 'utf8').digest('hex').slice(0, 20);
}

function shouldSample(traceToken, sampleRate) {
  if (!(sampleRate > 0)) return false;
  if (sampleRate >= 1) return true;
  const token = normalizeText(traceToken) || 'ls_trace_fallback';
  const hex = crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 8);
  const value = Number.parseInt(hex, 16) / 0xffffffff;
  return value < sampleRate;
}

function sanitizeFieldValue(kind, value) {
  if (kind === 'token') return normalizeToken(value, 80);
  if (kind === 'boolean') return normalizeBoolean(value);
  if (kind === 'number') return normalizeNumber(value);
  return null;
}

function sanitizeSummaryFields(fields) {
  const src = isPlainObject(fields) ? fields : {};
  const out = {};
  for (const [key, kind] of Object.entries(ALLOWED_SCALARS)) {
    const sanitized = sanitizeFieldValue(kind, src[key]);
    if (sanitized == null) continue;
    out[key] = sanitized;
  }
  return out;
}

function buildCheckpointEvent(stage, fields, timestamp) {
  const stageToken = normalizeToken(stage, 48);
  if (!stageToken) return null;
  const payload = compactObject(Object.assign(
    { stage: stageToken },
    sanitizeSummaryFields(fields)
  ));
  return {
    name: CHECKPOINT_NAME_PREFIX + stageToken,
    time: normalizeText(timestamp) || new Date().toISOString(),
    message: JSON.stringify(payload || { stage: stageToken })
  };
}

function createLangSmithClient(explicitClient) {
  if (explicitClient && typeof explicitClient.createRun === 'function') return explicitClient;
  const langsmith = safeLoadLangSmith();
  if (!langsmith || typeof langsmith.Client !== 'function') return null;
  return new langsmith.Client({
    autoBatchTracing: false,
    manualFlushMode: true,
    blockOnRootRunFinalization: false
  });
}

function createRunTree(fields, client) {
  const langsmith = safeLoadLangSmith();
  if (!langsmith || typeof langsmith.RunTree !== 'function' || !client) return null;
  const traceToken = buildTraceToken(fields);
  const rootInput = compactObject(Object.assign(
    {
      traceId: traceToken
    },
    sanitizeSummaryFields(fields)
  )) || { traceId: traceToken };
  const metadata = compactObject({
    trace_mode: TRACE_MODE_TRACE_ONLY,
    safe_redaction: true,
    source: 'message_processor',
    sample_rate: resolveSampleRate(fields && fields.sampleRate)
  }) || {};
  return new langsmith.RunTree({
    client,
    name: TRACE_NAME,
    run_type: 'chain',
    project_name: normalizeText(process.env.LANGSMITH_PROJECT) || 'default',
    inputs: rootInput,
    tags: TRACE_TAGS.slice(),
    extra: {
      metadata
    }
  });
}

function createMessageTraceSession(options) {
  const opts = isPlainObject(options) ? options : {};
  const mode = getTraceMode(opts.traceMode);
  if (mode !== TRACE_MODE_TRACE_ONLY) {
    return NOOP_TRACE_SESSION;
  }

  const traceId = buildTraceToken(opts);
  const sampleRate = resolveSampleRate(opts.sampleRate);
  if (!shouldSample(traceId, sampleRate)) {
    return {
      mode,
      enabled: false,
      sampled: false,
      traceId,
      run: null,
      finalized: true
    };
  }

  const client = createLangSmithClient(opts.langsmithClient || opts.client);
  if (!client) {
    return {
      mode,
      enabled: false,
      sampled: true,
      traceId,
      run: null,
      client: null,
      finalized: true,
      errorToken: 'langsmith_unavailable'
    };
  }
  const run = createRunTree(Object.assign({}, opts, { traceId, sampleRate }), client);
  if (!run) {
    return {
      mode,
      enabled: false,
      sampled: true,
      traceId,
      run: null,
      client,
      finalized: true,
      errorToken: 'langsmith_unavailable'
    };
  }
  return {
    mode,
    enabled: true,
    sampled: true,
    traceId,
    run,
    client,
    finalized: false
  };
}

function recordCheckpoint(session, stage, fields, options) {
  const traceSession = session && typeof session === 'object' ? session : NOOP_TRACE_SESSION;
  if (!traceSession.enabled || !traceSession.run || traceSession.finalized) {
    return false;
  }
  const event = buildCheckpointEvent(stage, fields, options && options.timestamp);
  if (!event) return false;
  if (Array.isArray(traceSession.run.events) && traceSession.run.events.length >= MAX_EVENTS) {
    return false;
  }
  traceSession.run.addEvent(event);
  return true;
}

function buildFinalOutputs(fields, checkpointCount, traceId) {
  return compactObject(Object.assign(
    {
      traceId: traceId || null,
      checkpointCount
    },
    sanitizeSummaryFields(fields)
  )) || { checkpointCount: checkpointCount || 0 };
}

function trackSubmission(promise) {
  PENDING_SUBMISSIONS.add(promise);
  promise.finally(() => {
    PENDING_SUBMISSIONS.delete(promise);
  });
  return promise;
}

function cloneRunCreatePayload(run) {
  if (!run) return null;
  if (typeof run.toJSON === 'function') {
    try {
      return run.toJSON();
    } catch (_err) {
      return null;
    }
  }
  return isPlainObject(run) ? Object.assign({}, run) : null;
}

function buildRootRunPayload(run) {
  const payload = cloneRunCreatePayload(run);
  if (!payload) return null;
  payload.child_runs = [];
  return payload;
}

async function persistChildRun(childRun, fallbackClient) {
  if (!childRun) return false;
  if (typeof childRun.postRun === 'function') {
    const nestedChildren = Array.isArray(childRun.child_runs) ? childRun.child_runs.slice() : [];
    await childRun.postRun();
    await persistChildRuns(nestedChildren, childRun.client || fallbackClient);
    return true;
  }

  const payload = cloneRunCreatePayload(childRun);
  const client = childRun.client || fallbackClient;
  if (!payload || !client || typeof client.createRun !== 'function') {
    return false;
  }

  payload.child_runs = [];
  await client.createRun(payload);

  if (!Array.isArray(childRun.child_runs) || !childRun.child_runs.length) {
    return true;
  }

  for (const nestedChild of childRun.child_runs.slice()) {
    await persistChildRun(nestedChild, client);
  }
  childRun.child_runs = [];
  return true;
}

async function persistChildRuns(childRuns, fallbackClient) {
  const runs = Array.isArray(childRuns) ? childRuns.slice() : [];
  for (const childRun of runs) {
    try {
      await persistChildRun(childRun, fallbackClient);
    } catch (_err) {
      // Child-run persistence must never affect caller behavior.
    }
  }
}

async function submitRun(session) {
  const run = session && session.run;
  const client = session && session.client;
  if (!run || !client || typeof client.createRun !== 'function') {
    return {
      ok: false,
      traced: false,
      errorToken: 'missing_langsmith_client'
    };
  }
  try {
    const childRuns = Array.isArray(run.child_runs) ? run.child_runs.slice() : [];
    const payload = buildRootRunPayload(run);
    if (!payload) {
      return {
        ok: false,
        traced: false,
        traceId: session.traceId,
        errorToken: 'langsmith_submit_failed'
      };
    }
    await client.createRun(payload);
    await persistChildRuns(childRuns, client);
    if (Array.isArray(run.child_runs)) {
      run.child_runs = [];
    }
    return {
      ok: true,
      traced: true,
      traceId: session.traceId
    };
  } catch (_err) {
    return {
      ok: false,
      traced: false,
      traceId: session.traceId,
      errorToken: 'langsmith_submit_failed'
    };
  }
}

function finalizeTrace(session, fields, options) {
  const traceSession = session && typeof session === 'object' ? session : NOOP_TRACE_SESSION;
  if (!traceSession.enabled || !traceSession.run || traceSession.finalized) {
    return options && options.awaitFlush
      ? Promise.resolve({
        ok: true,
        traced: false,
        traceId: traceSession.traceId || null,
        mode: traceSession.mode || TRACE_MODE_OFF
      })
      : {
        ok: true,
        traced: false,
        traceId: traceSession.traceId || null,
        mode: traceSession.mode || TRACE_MODE_OFF
      };
  }

  traceSession.finalized = true;
  const checkpointCount = Array.isArray(traceSession.run.events) ? traceSession.run.events.length : 0;
  traceSession.run.end({
    outputs: buildFinalOutputs(fields, checkpointCount, traceSession.traceId)
  });

  const submission = trackSubmission(submitRun(traceSession));
  if (options && options.awaitFlush) return submission;
  submission.catch(() => {});
  return {
    ok: true,
    traced: true,
    traceId: traceSession.traceId,
    mode: traceSession.mode
  };
}

async function drainPendingTraces() {
  const pending = Array.from(PENDING_SUBMISSIONS);
  if (!pending.length) return [];
  return Promise.all(pending);
}

module.exports = {
  TRACE_MODE_OFF,
  TRACE_MODE_TRACE_ONLY,
  ALLOWED_SCALARS,
  getTraceMode,
  resolveSampleRate,
  buildTraceToken,
  sanitizeSummaryFields,
  createMessageTraceSession,
  recordCheckpoint,
  finalizeTrace,
  drainPendingTraces
};
