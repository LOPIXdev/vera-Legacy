'use strict';

const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  normalizeWhatsAppPayload,
  buildWhatsAppTextResponse,
  handleWhatsAppWebhookPayload,
  handleWhatsAppWebhookPayloadAsync,
  isWhatsAppStatusCallbackPayload,
  summarizeWhatsAppStatusCallback
} = require('../channels/whatsapp_adapter');
const outboundSender = require('../channels/outbound_sender');
const twilioAdapter = require('../providers/twilio_whatsapp_adapter');
const redaction = require('../core/redaction');
const metaSignature = require('../security/meta_signature');
const twilioSignature = require('../security/twilio_signature');
const mediaIntake = require('../modules/media_intake');
const voice = require('../modules/voice');
const responses = require('../core/response_builder');
const foodPhotoAnalyzer = require('../llm/gemini_food_photo_analyzer');
const auth = require('../modules/auth');
const access = require('../modules/access');
const telnyxSmsInbox = require('../modules/telnyx_sms_inbox');
const runtimeInspection = require('./runtime_inspection');
const internalWpBridge = require('./internal_wp_bridge');
const localStructuredTrace = require('../observability/local_structured_trace');

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_VERIFY_TOKEN = '';
const LOG_REL_DIR = path.join('runtime', 'webhook_logs');
const LOG_FILE = 'webhook_events.jsonl';
const DEFAULT_PHOTO_BUSY_GUARD_TTL_MS = 2 * 60 * 1000;
const DEFAULT_PHOTO_BUSY_RECENT_REQUEST_LIMIT = 8;

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function buildWebhookLocalTraceContext(normalized, options) {
  const safeNormalized = normalized && typeof normalized === 'object' ? normalized : {};
  const opts = options || {};
  return localStructuredTrace.makeLocalTraceContext({
    rootDir: opts.rootDir || process.cwd(),
    route: opts.route || null,
    provider: safeNormalized.provider || opts.provider || 'whatsapp',
    providerUserId: safeNormalized.providerUserId || null,
    messageType: safeNormalized.messageType || null,
    providerMessageId: safeNormalized.messageId || null,
    providerEventPayload: Object.prototype.hasOwnProperty.call(opts, 'providerEventPayload')
      ? opts.providerEventPayload
      : null,
    text: safeNormalized.text || safeNormalized.rawText || safeNormalized.caption || null
  });
}

function appendWebhookLocalTrace(checkpoint, traceContext, payload, options) {
  const traceCtx = traceContext && typeof traceContext === 'object' ? traceContext : {};
  const opts = options || {};
  const tracePayload = Object.assign({}, payload && typeof payload === 'object' ? payload : {});
  if (tracePayload.traceId == null && traceCtx.traceId) tracePayload.traceId = traceCtx.traceId;
  if (tracePayload.providerMessageHash == null && traceCtx.providerMessageHash) {
    tracePayload.providerMessageHash = traceCtx.providerMessageHash;
  }
  if (tracePayload.providerDeliveryHash == null && traceCtx.providerDeliveryHash) {
    tracePayload.providerDeliveryHash = traceCtx.providerDeliveryHash;
  }
  if (tracePayload.providerEventHash == null && traceCtx.providerEventHash) {
    tracePayload.providerEventHash = traceCtx.providerEventHash;
  }
  localStructuredTrace.appendLocalTraceEvent(checkpoint, tracePayload, {
    rootDir: opts.rootDir || traceCtx.rootDir || process.cwd(),
    outputPath: traceCtx.outputPath || null,
    mode: traceCtx.mode || null,
    runId: traceCtx.runId || null,
    traceId: traceCtx.traceId || null
  });
}

function resolveVerifyToken(options) {
  const opts = options || {};
  return opts.verifyToken
    || process.env.VERA_WEBHOOK_VERIFY_TOKEN
    || DEFAULT_VERIFY_TOKEN;
}

function resolvePhotoBusyGuardEnabled(options) {
  const opts = options || {};
  if (opts.photoBusyGuardEnabled === true || opts.photoBusyGuardEnabled === false) {
    return opts.photoBusyGuardEnabled;
  }
  const envValue = process.env.VERA_PHOTO_BUSY_GUARD;
  if (envValue != null && String(envValue).trim()) {
    return isExplicitTrue(envValue);
  }
  return true;
}

function resolvePhotoBusyGuardTtlMs(options) {
  const opts = options || {};
  const raw = opts.photoBusyGuardTtlMs != null
    ? opts.photoBusyGuardTtlMs
    : process.env.VERA_PHOTO_BUSY_GUARD_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PHOTO_BUSY_GUARD_TTL_MS;
  return Math.max(10, Math.round(parsed));
}

function hashPhotoBusyValue(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function pushRecentPhotoRequestHash(currentList, requestHash) {
  const next = Array.isArray(currentList) ? currentList.slice() : [];
  if (!requestHash) return next;
  next.push(requestHash);
  if (next.length <= DEFAULT_PHOTO_BUSY_RECENT_REQUEST_LIMIT) return next;
  return next.slice(next.length - DEFAULT_PHOTO_BUSY_RECENT_REQUEST_LIMIT);
}

function createPhotoBusyGuard(options) {
  const activeKeys = new Map();
  const defaultTtlMs = resolvePhotoBusyGuardTtlMs(options);

  function normalizeNowMs(now) {
    if (now == null) return Date.now();
    const ts = new Date(now).getTime();
    return Number.isFinite(ts) ? ts : Date.now();
  }

  function cleanupExpired(now) {
    const nowMs = normalizeNowMs(now);
    for (const [key, entry] of activeKeys.entries()) {
      if (!entry || !Number.isFinite(entry.expiresAtMs) || nowMs < entry.expiresAtMs) continue;
      activeKeys.delete(key);
    }
  }

  function buildActiveEntry(token, nowMs, ttlMs, opts, prev) {
    const requestHash = opts && opts.requestHash || null;
    const previous = prev && typeof prev === 'object' ? prev : null;
    const recentRequestHashes = pushRecentPhotoRequestHash(
      previous && previous.recentRequestHashes,
      requestHash
    );
    return {
      token,
      startedAtMs: nowMs,
      startedAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + ttlMs,
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      ownerRequestHash: requestHash,
      recentRequestHashes
    };
  }

  return {
    isActive(key, opts) {
      cleanupExpired(opts && opts.now);
      return !!key && activeKeys.has(key);
    },
    tryStart(key, opts) {
      cleanupExpired(opts && opts.now);
      if (!key || activeKeys.has(key)) {
        const current = key ? activeKeys.get(key) || null : null;
        return {
          acquired: false,
          token: current && current.token || null,
          startedAt: current && current.startedAt || null,
          expiresAt: current && current.expiresAt || null
        };
      }
      const nowMs = normalizeNowMs(opts && opts.now);
      const ttlMs = resolvePhotoBusyGuardTtlMs(Object.assign({}, options || {}, opts || {}));
      const token = opts && opts.token || `photo_lock_${crypto.randomBytes(6).toString('hex')}`;
      const entry = buildActiveEntry(token, nowMs, ttlMs, opts, null);
      activeKeys.set(key, entry);
      return {
        acquired: true,
        token: entry.token,
        startedAt: entry.startedAt,
        expiresAt: entry.expiresAt
      };
    },
    claimPhotoSession(key, opts) {
      cleanupExpired(opts && opts.now);
      if (!key) {
        return {
          acquired: false,
          duplicate: false,
          supersededPrevious: false,
          busy: true,
          token: null,
          startedAt: null,
          expiresAt: null
        };
      }

      const current = activeKeys.get(key) || null;
      if (!current) {
        return this.tryStart(key, opts);
      }

      const requestHash = opts && opts.requestHash || null;
      if (requestHash && Array.isArray(current.recentRequestHashes) && current.recentRequestHashes.includes(requestHash)) {
        return {
          acquired: false,
          duplicate: true,
          supersededPrevious: false,
          busy: false,
          token: current.token || null,
          startedAt: current.startedAt || null,
          expiresAt: current.expiresAt || null
        };
      }

      if (!requestHash) {
        return {
          acquired: false,
          duplicate: false,
          supersededPrevious: false,
          busy: true,
          token: current.token || null,
          startedAt: current.startedAt || null,
          expiresAt: current.expiresAt || null
        };
      }

      const nowMs = normalizeNowMs(opts && opts.now);
      const ttlMs = resolvePhotoBusyGuardTtlMs(Object.assign({}, options || {}, opts || {}));
      const token = opts && opts.token || `photo_lock_${crypto.randomBytes(6).toString('hex')}`;
      const entry = buildActiveEntry(token, nowMs, ttlMs, opts, current);
      activeKeys.set(key, entry);
      return {
        acquired: true,
        duplicate: false,
        supersededPrevious: true,
        busy: false,
        previousToken: current.token || null,
        token: entry.token,
        startedAt: entry.startedAt,
        expiresAt: entry.expiresAt
      };
    },
    finish(key, token, opts) {
      cleanupExpired(opts && opts.now);
      if (!key) return false;
      const current = activeKeys.get(key);
      if (!current) return false;
      if (token && current.token !== token) return false;
      activeKeys.delete(key);
      return true;
    },
    isCurrentToken(key, token, opts) {
      cleanupExpired(opts && opts.now);
      if (!key || !token) return false;
      const current = activeKeys.get(key);
      return !!current && current.token === token;
    },
    async runExclusive(key, task, opts) {
      const start = this.tryStart(key, opts);
      if (!start.acquired) return { acquired: false, value: undefined, token: start.token || null };
      try {
        return {
          acquired: true,
          token: start.token,
          value: await task(start.token)
        };
      } finally {
        this.finish(key, start.token, opts);
      }
    },
    activeCount(opts) {
      cleanupExpired(opts && opts.now);
      return activeKeys.size;
    },
    ttlMs() {
      return defaultTtlMs;
    }
  };
}

const DEFAULT_PHOTO_BUSY_GUARD = createPhotoBusyGuard();

function getPhotoBusyGuard(options) {
  const opts = options || {};
  return opts.photoBusyGuard || DEFAULT_PHOTO_BUSY_GUARD;
}

function createPhotoBusyGuardKey(normalized) {
  const src = normalized && typeof normalized === 'object' ? normalized : {};
  const provider = String(src.provider || '').trim();
  const providerUserId = String(src.providerUserId || '').trim();
  if (!provider || !providerUserId || src.messageType !== 'image') return null;
  return `photo_busy_user_${hashPhotoBusyValue(`v1|${provider}|${providerUserId}`).slice(0, 24)}`;
}

function createPhotoBusyRequestHash(normalized) {
  const src = normalized && typeof normalized === 'object' ? normalized : {};
  if (src.messageType !== 'image') return null;
  const provider = String(src.provider || '').trim();
  const providerUserId = String(src.providerUserId || '').trim();
  const messageId = String(src.messageId || '').trim();
  const mediaId = String(src.mediaRef && src.mediaRef.mediaId || '').trim();
  if (!provider || !providerUserId || (!messageId && !mediaId)) return null;
  return hashPhotoBusyValue(`v1|${provider}|${providerUserId}|${messageId}|${mediaId}`);
}

function buildPhotoRuntimeHealth(options) {
  const opts = options || {};
  const runtime = foodPhotoAnalyzer.resolveFoodPhotoRuntimeConfig({
    foodPhotoQualityMode: opts.foodPhotoQualityMode || process.env.VERA_FOOD_PHOTO_QUALITY_MODE || null,
    foodPhotoModel: opts.foodPhotoModel || process.env.VERA_FOOD_PHOTO_MODEL || null,
    foodPhotoFastModel: opts.foodPhotoFastModel || process.env.VERA_FOOD_PHOTO_FAST_MODEL || null,
    foodPhotoProModel: opts.foodPhotoProModel || process.env.VERA_FOOD_PHOTO_PRO_MODEL || null,
    allowLiveNetwork: opts.allowLiveNetwork != null
      ? opts.allowLiveNetwork
      : opts.metaAllowLiveNetwork != null
        ? opts.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK
  });

  return {
    analysisMode: foodPhotoAnalyzer.resolveImageAnalysisMode({
      foodPhotoAnalysisMode: opts.foodPhotoAnalysisMode || process.env.VERA_FOOD_PHOTO_ANALYSIS_MODE || null,
      imageAnalysisMode: opts.imageAnalysisMode || process.env.VERA_IMAGE_ANALYSIS_MODE || null
    }),
    qualityMode: runtime.qualityMode,
    modelStrategy: runtime.modelStrategy,
    overrideModel: runtime.overrideModel,
    fastModel: runtime.fastModel,
    proModel: runtime.proModel,
    strategyModels: runtime.strategyModels.map(item => ({
      role: item.role,
      model: item.model
    })),
    liveNetworkAllowed: runtime.liveNetworkAllowed,
    legacyOverrideActive: runtime.legacyOverrideActive,
    warnings: runtime.warnings.slice()
  };
}

function buildVoiceRuntimeHealth(options) {
  const opts = options || {};
  const runtime = voice.describeVoiceRuntimeConfig({
    voiceTranscriptionMode: opts.voiceTranscriptionMode || process.env.VERA_VOICE_TRANSCRIPTION_MODE || null,
    voiceTranscriptionModel: opts.voiceTranscriptionModel || process.env.VERA_VOICE_TRANSCRIPTION_MODEL || null,
    timeoutMs: opts.voiceTimeoutMs || process.env.VERA_GEMINI_VOICE_TIMEOUT_MS || process.env.VERA_GEMINI_TIMEOUT_MS || null,
    voiceAllowLiveNetwork: opts.voiceAllowLiveNetwork != null
      ? opts.voiceAllowLiveNetwork
      : process.env.VERA_VOICE_ALLOW_LIVE_NETWORK,
    allowLiveNetwork: opts.allowLiveNetwork != null
      ? opts.allowLiveNetwork
      : process.env.VERA_ALLOW_LIVE_NETWORK,
    mediaDownloadMode: opts.mediaDownloadMode || process.env.VERA_MEDIA_DOWNLOAD_MODE || null
  });

  return {
    transcriptionMode: runtime.transcriptionMode,
    model: runtime.model,
    timeoutMs: runtime.timeoutMs,
    liveNetworkAllowed: runtime.liveNetworkAllowed,
    hasGeminiApiKey: runtime.hasGeminiApiKey,
    readyForLive: runtime.readyForLive,
    warnings: runtime.warnings.slice()
  };
}

function handleHealthRequest(req, res, options) {
  const opts = options || {};
  const guard = getPhotoBusyGuard(opts);
  const runtimeMode = runtimeInspection.resolveRuntimeMode(opts);
  const version = runtimeInspection.readPackageVersion(opts.rootDir || process.cwd());
  const readiness = runtimeInspection.buildRuntimeReadinessSummary(opts);
  const serverState = opts.serverState && typeof opts.serverState === 'object'
    ? opts.serverState
    : {};
  const startedAt = serverState.startedAt || new Date().toISOString();
  const startedAtMs = Date.parse(startedAt);
  const uptimeSec = Number.isFinite(startedAtMs)
    ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
    : 0;
  const bind = serverState.bind && typeof serverState.bind === 'object'
    ? {
        host: serverState.bind.host || null,
        port: serverState.bind.port || null
      }
    : null;
  const body = JSON.stringify({
    ok: true,
    service: 'VERA webhook server',
    mode: runtimeMode,
    runtimeMode,
    version,
    startedAt,
    uptimeSec,
    bind,
    ready: readiness.ready,
    readiness,
    webhookLogging: {
      enabled: readiness.webhookLoggingEnabled
    },
    outbound: readiness.outbound,
    signatureModes: readiness.outbound.signatureModes,
    photoRuntime: buildPhotoRuntimeHealth(opts),
    voiceRuntime: buildVoiceRuntimeHealth(opts),
    photoBusyGuard: {
      enabled: resolvePhotoBusyGuardEnabled(opts),
      ttlMs: typeof guard.ttlMs === 'function' ? guard.ttlMs() : DEFAULT_PHOTO_BUSY_GUARD_TTL_MS,
      activeUsers: typeof guard.activeCount === 'function' ? guard.activeCount() : 0
    }
  });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(body);
}

function handleWhatsAppVerifyRequest(req, res, options) {
  const opts = options || {};
  const parsed = url.parse(req.url, true);
  const query = parsed.query;
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];

  const expectedToken = resolveVerifyToken(opts);

  if (mode === 'subscribe' && expectedToken && token === expectedToken) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(challenge || '');
    return;
  }

  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'verification_failed' }));
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('invalid_json'));
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseFormBody(rawBody) {
  const form = {};
  for (const [k, v] of new URLSearchParams(rawBody)) {
    form[k] = v;
  }
  return form;
}

function resolveTelnyxSmsWebhookToken(options) {
  const opts = options || {};
  const token = opts.telnyxSmsWebhookToken != null
    ? opts.telnyxSmsWebhookToken
    : process.env.VERA_TELNYX_SMS_WEBHOOK_TOKEN;
  const normalized = String(token || '').trim();
  return normalized || null;
}

function validateTelnyxSmsWebhookToken(req, options) {
  const opts = options || {};
  const parsed = url.parse(req.url, true);
  const expectedToken = resolveTelnyxSmsWebhookToken(opts);
  const providedToken = String(
    parsed.query.token
      || req.headers['x-vera-telnyx-token']
      || ''
  ).trim();

  if (!expectedToken) {
    return { ok: true, tokenRequired: false };
  }

  if (providedToken && providedToken === expectedToken) {
    return { ok: true, tokenRequired: true };
  }

  return { ok: false, tokenRequired: true, error: 'forbidden' };
}

function buildWebhookResponse(result) {
  const r = result || {};
  const norm = r.normalized || null;
  const core = r.coreResult || null;
  const out = r.outgoing || null;
  return {
    ok: !!r.ok,
    provider: (norm && norm.provider) || 'whatsapp',
    normalizedSummary: norm ? {
      provider: norm.provider,
      providerUserId: norm.providerUserId,
      messageType: norm.messageType,
      messageId: norm.messageId,
      timestamp: norm.timestamp
    } : null,
    coreResultSummary: core ? {
      ok: !!core.ok,
      intent: core.intent || null,
      userId: core.userId || null,
      responseText: core.responseText || null
    } : null,
    outgoing: out ? {
      provider: out.provider,
      to: out.to,
      messageType: out.messageType,
      text: out.text,
      meta: out.meta
    } : null,
    localOnly: true
  };
}

function buildIgnoredStatusCallbackResponse() {
  return {
    ok: true,
    provider: 'whatsapp',
    intent: 'status_callback_ignored',
    localOnly: true
  };
}

function buildPhotoBusyGuardResult(normalized) {
  const responseText = responses.photoBusyGuardNotice();
  return {
    ok: true,
    normalized,
    coreResult: {
      ok: true,
      intent: 'photo_analysis_busy',
      userId: null,
      responseText
    },
    outgoing: buildWhatsAppTextResponse(
      normalized && (normalized.phone || normalized.providerUserId),
      responseText,
      {
        context: normalized && normalized.messageId
          ? { inReplyToMessageId: normalized.messageId }
          : undefined,
        meta: { localOnly: true }
      }
    )
  };
}

function buildWebhookAutoReplyMessage(result) {
  const normalized = result && result.normalized;
  const coreResult = result && result.coreResult;
  const outgoing = result && result.outgoing;

  const recipient = normalized && normalized.providerUserId
    ? String(normalized.providerUserId).trim()
    : '';
  const responseText = coreResult && coreResult.responseText != null
    ? String(coreResult.responseText)
    : '';

  if (!recipient || !responseText.trim()) {
    return null;
  }

  return {
    provider: 'whatsapp',
    to: recipient,
    messageType: 'text',
    text: responseText,
    context: outgoing && outgoing.context ? outgoing.context : null,
    meta: { localOnly: true }
  };
}

function buildSafeOutboundSummary(sendResult, fallbackProvider) {
  const result = sendResult || {};
  const summary = {
    provider: result.provider || fallbackProvider || null,
    mode: result.mode || null,
    status: result.status || null,
    outboxId: result.outboxId || null,
    ok: !!result.ok,
    localOnly: result.localOnly !== false
  };

  if (result.messageId) {
    summary.messageId = result.messageId;
  }
  if (!result.ok && result.error) {
    summary.errorType = result.error;
  }
  if (!result.ok && result.errorMessage) {
    summary.errorMessage = result.errorMessage;
  }

  return summary;
}

function resolveWebhookAutoReplyProvider(result, options) {
  const opts = options || {};
  const normalized = result && result.normalized && typeof result.normalized === 'object'
    ? result.normalized
    : {};
  const inboundProvider = String(
    opts.inboundProvider
      || normalized.provider
      || normalized.source
      || ''
  ).trim();
  const route = String(opts.route || '').trim();

  if (inboundProvider === 'twilio_whatsapp' || route === '/webhook/twilio/whatsapp') {
    return 'twilio_whatsapp';
  }
  return 'meta_whatsapp';
}

function resolveIdentityAccessMetadata(options) {
  const opts = options || {};
  const rootDir = opts.rootDir || process.cwd();
  const identityProvider = opts.identityProvider || null;
  const providerUserId = opts.providerUserId || null;
  const fallbackUserId = opts.userId || opts.resolvedUserId || null;
  const fallbackAccessStatus = opts.accessStatus || null;

  const summary = {
    userId: fallbackUserId,
    resolvedUserId: fallbackUserId,
    providerUserIdMasked: providerUserId ? redaction.maskProviderUserId(providerUserId) : null,
    accessStatus: fallbackAccessStatus,
    accessActive: fallbackAccessStatus === 'active'
  };

  if (!identityProvider || !providerUserId) {
    return summary;
  }

  try {
    const resolvedUserId = auth.resolveUserByIdentity(rootDir, identityProvider, providerUserId);
    if (resolvedUserId) {
      summary.userId = resolvedUserId;
      summary.resolvedUserId = resolvedUserId;
    }
  } catch (_) {}

  if (opts.skipAccessLookup !== true) {
    try {
      const accessState = access.requireAccessOrInviteCode(rootDir, {
        provider: identityProvider,
        providerUserId,
        now: opts.now || null
      });
      if (accessState && accessState.status) {
        summary.accessStatus = accessState.status;
        summary.accessActive = !!accessState.ok;
      }
      if (accessState && accessState.userId && !summary.resolvedUserId) {
        summary.userId = accessState.userId;
        summary.resolvedUserId = accessState.userId;
      }
    } catch (_) {}
  }

  return summary;
}

function buildWebhookLogEntry(details, options) {
  const opts = options || {};
  const entry = details && typeof details === 'object' ? details : {};
  const identity = resolveIdentityAccessMetadata({
    rootDir: opts.rootDir,
    identityProvider: entry.identityProvider || (entry.provider === 'twilio_whatsapp' ? 'whatsapp' : entry.provider),
    providerUserId: entry.providerUserId || null,
    userId: entry.userId || entry.resolvedUserId || null,
    accessStatus: entry.accessStatus || null,
    skipAccessLookup: entry.accessStatus === 'ignored',
    now: opts.now || null
  });

  const outbound = entry.outbound && typeof entry.outbound === 'object'
    ? {
        attempted: true,
        provider: entry.outbound.provider || null,
        mode: entry.outbound.mode || null,
        status: entry.outbound.status || null,
        outboxId: entry.outbound.outboxId || null,
        ok: !!entry.outbound.ok,
        localOnly: entry.outbound.localOnly !== false,
        errorType: entry.outbound.errorType || null
      }
    : {
        attempted: false,
        provider: null,
        mode: null,
        status: null,
        outboxId: null,
        ok: null,
        localOnly: true,
        errorType: null
      };

  const safe = {
    timestamp: entry.timestamp || new Date().toISOString(),
    route: entry.route || null,
    provider: entry.provider || null,
    ok: entry.ok !== false,
    error: entry.error || null,
    messageType: entry.messageType || null,
    intent: entry.intent || null,
    responseType: entry.responseType || entry.intent || null,
    userId: identity.userId || null,
    resolvedUserId: identity.resolvedUserId || null,
    providerUserIdMasked: identity.providerUserIdMasked || null,
    accessStatus: identity.accessStatus || null,
    accessActive: identity.accessActive,
    outbound,
    localOnly: entry.localOnly !== false
  };

  if (entry.photoAnalysis) safe.photoAnalysis = entry.photoAnalysis;
  if (entry.voiceAnalysis) safe.voiceAnalysis = entry.voiceAnalysis;

  return redaction.safeJsonForAudit(safe, 'webhookLogEntry');
}

async function maybeHandleWebhookOutbound(result, options) {
  const opts = options || {};
  const outboundMessage = buildWebhookAutoReplyMessage(result);
  if (!outboundMessage) {
    return null;
  }
  const traceContext = opts.localStructuredTraceContext
    || buildWebhookLocalTraceContext(result && result.normalized, {
      rootDir: opts.rootDir,
      route: opts.route || null,
      providerEventPayload: null
    });

  const autoReplyProvider = resolveWebhookAutoReplyProvider(result, opts);
  const outboundMode = outboundSender.getOutboundMode(opts);
  const outboundProvider = outboundSender.getOutboundProvider(opts);
  const autoOutboundEnabled = isExplicitTrue(
    opts.webhookAutoOutbound != null
      ? opts.webhookAutoOutbound
      : process.env.VERA_WEBHOOK_AUTO_OUTBOUND
  );

  if (outboundMode === 'queue_only' || outboundMode === 'mock') {
    try {
      appendWebhookLocalTrace('outbound_send_attempt', traceContext, {
        provider: autoReplyProvider,
        route: opts.route || null,
        outboundMode,
        outboundProvider: autoReplyProvider,
        localOnly: true,
        outboundText: outboundMessage.text
      }, opts);
      const sendResult = outboundSender.sendOutboundMessage(outboundMessage, {
        rootDir: opts.rootDir,
        outboundMode,
        source: opts.outboundSource || 'webhook',
        intent: result.coreResult && result.coreResult.intent || null,
        now: opts.now || null
      });
      const summary = buildSafeOutboundSummary(
        sendResult,
        autoReplyProvider
      );
      appendWebhookLocalTrace('outbound_send_result', traceContext, Object.assign({
        provider: autoReplyProvider,
        route: opts.route || null,
        outboundMode,
        outboundProvider: autoReplyProvider,
        outboundText: outboundMessage.text
      }, summary), opts);
      return summary;
    } catch (e) {
      const summary = {
        provider: autoReplyProvider,
        mode: outboundMode,
        status: null,
        outboxId: null,
        ok: false,
        errorType: 'outbound_send_failed',
        errorMessage: e.message,
        localOnly: true
      };
      appendWebhookLocalTrace('outbound_send_result', traceContext, Object.assign({
        provider: autoReplyProvider,
        route: opts.route || null,
        outboundMode,
        outboundProvider: autoReplyProvider,
        outboundText: outboundMessage.text
      }, summary), opts);
      return summary;
    }
  }

  if (outboundMode !== 'live' || !autoOutboundEnabled) {
    return null;
  }

  try {
    if (autoReplyProvider === 'twilio_whatsapp') {
      const allowLiveNetwork = twilioAdapter.resolveTwilioAllowLiveNetwork({
        twilioAllowLiveNetwork: opts.twilioAllowLiveNetwork != null
          ? opts.twilioAllowLiveNetwork
          : process.env.VERA_TWILIO_ALLOW_LIVE_NETWORK
      });
      appendWebhookLocalTrace('outbound_send_attempt', traceContext, {
        provider: autoReplyProvider,
        route: opts.route || null,
        outboundMode: 'live',
        outboundProvider: 'twilio_whatsapp',
        localOnly: false,
        outboundText: outboundMessage.text
      }, opts);
      const sendResult = await outboundSender.sendOutboundMessage(
        Object.assign({}, outboundMessage, {
          providerAdapter: 'twilio_whatsapp'
        }),
        {
          rootDir: opts.rootDir,
          outboundMode: 'live',
          outboundProvider: 'twilio_whatsapp',
          allowLiveNetwork,
          source: opts.outboundSource || 'twilio_webhook_auto_reply',
          intent: result.coreResult && result.coreResult.intent || null,
          now: opts.now || null,
          webhookAutoOutbound: opts.webhookAutoOutbound != null
            ? opts.webhookAutoOutbound
            : process.env.VERA_WEBHOOK_AUTO_OUTBOUND || 'false',
          twilioAccountSid: opts.twilioAccountSid || process.env.TWILIO_ACCOUNT_SID || '',
          twilioAuthToken: opts.twilioAuthToken || process.env.TWILIO_AUTH_TOKEN || '',
          twilioWhatsAppFrom: opts.twilioWhatsAppFrom || process.env.TWILIO_WHATSAPP_FROM || '',
          twilioSignatureMode: opts.twilioSignatureMode || process.env.VERA_TWILIO_SIGNATURE_MODE || 'disabled',
          twilioAllowLiveNetwork: allowLiveNetwork,
          twilioOutboundMode: opts.twilioOutboundMode || process.env.VERA_TWILIO_OUTBOUND_MODE || '',
          publicWebhookBaseUrl: opts.publicWebhookBaseUrl || process.env.VERA_PUBLIC_WEBHOOK_BASE_URL || '',
          fetchImpl: opts.fetchImpl,
          httpsImpl: opts.httpsImpl
        }
      );
      const summary = buildSafeOutboundSummary(sendResult, 'twilio_whatsapp');
      appendWebhookLocalTrace('outbound_send_result', traceContext, Object.assign({
        provider: autoReplyProvider,
        route: opts.route || null,
        outboundMode: 'live',
        outboundProvider: 'twilio_whatsapp',
        outboundText: outboundMessage.text
      }, summary), opts);
      return summary;
    }

    if (outboundProvider !== 'meta_whatsapp') {
      return null;
    }

    const allowLiveNetwork = isExplicitTrue(
      opts.metaAllowLiveNetwork != null
        ? opts.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK
    );
    appendWebhookLocalTrace('outbound_send_attempt', traceContext, {
      provider: autoReplyProvider,
      route: opts.route || null,
      outboundMode: 'live',
      outboundProvider: 'meta_whatsapp',
      localOnly: false,
      outboundText: outboundMessage.text
    }, opts);
    const sendResult = await outboundSender.sendOutboundMessage(
      Object.assign({}, outboundMessage, {
        providerAdapter: 'meta_whatsapp'
      }),
      {
        rootDir: opts.rootDir,
        outboundMode: 'live',
        outboundProvider: 'meta_whatsapp',
        allowLiveNetwork,
        source: opts.outboundSource || 'webhook_auto_reply',
        intent: result.coreResult && result.coreResult.intent || null,
        now: opts.now || null,
        metaPhoneNumberId: opts.metaPhoneNumberId || process.env.META_PHONE_NUMBER_ID || '',
        metaAccessToken: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
        metaAppSecret: opts.metaAppSecret || process.env.META_APP_SECRET || '',
        metaSignatureMode: opts.metaSignatureMode || process.env.VERA_META_SIGNATURE_MODE || 'disabled',
        publicWebhookBaseUrl: opts.publicWebhookBaseUrl || process.env.VERA_PUBLIC_WEBHOOK_BASE_URL || '',
        fetchImpl: opts.fetchImpl
      }
    );
    const summary = buildSafeOutboundSummary(sendResult, 'meta_whatsapp');
    appendWebhookLocalTrace('outbound_send_result', traceContext, Object.assign({
      provider: autoReplyProvider,
      route: opts.route || null,
      outboundMode: 'live',
      outboundProvider: 'meta_whatsapp',
      outboundText: outboundMessage.text
    }, summary), opts);
    return summary;
  } catch (e) {
    const summary = {
      provider: autoReplyProvider,
      mode: 'live',
      status: null,
      outboxId: null,
      ok: false,
      errorType: 'outbound_send_failed',
      errorMessage: e.message,
      localOnly: true
    };
    appendWebhookLocalTrace('outbound_send_result', traceContext, Object.assign({
      provider: autoReplyProvider,
      route: opts.route || null,
      outboundMode: 'live',
      outboundProvider: autoReplyProvider,
      outboundText: outboundMessage.text
    }, summary), opts);
    return summary;
  }
}

function writeWebhookLog(entry, options) {
  const opts = options || {};
  if (!runtimeInspection.resolveWebhookLoggingEnabled(opts)) return;
  const rootDir = opts.rootDir || process.cwd();
  const logDir = path.join(rootDir, LOG_REL_DIR);
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, LOG_FILE);
    const safeEntry = buildWebhookLogEntry(entry, opts);
    fs.appendFileSync(logPath, JSON.stringify(safeEntry) + '\n', 'utf8');
  } catch (e) {
    // Non-fatal: log failures must not crash the server
  }
}

function extractPhotoAnalysisForLog(result) {
  const coreResult = result && result.coreResult && typeof result.coreResult === 'object'
    ? result.coreResult
    : {};
  if (coreResult.photoAnalysis && typeof coreResult.photoAnalysis === 'object') {
    return mediaIntake.buildSafePhotoAnalysisMetadata(coreResult.photoAnalysis);
  }
  const pendingAction = coreResult.pendingAction && typeof coreResult.pendingAction === 'object'
    ? coreResult.pendingAction
    : {};
  if (pendingAction.estimate && typeof pendingAction.estimate === 'object') {
    return mediaIntake.buildSafePhotoAnalysisMetadata(pendingAction.estimate);
  }
  return null;
}

function extractVoiceAnalysisForLog(result) {
  const coreResult = result && result.coreResult && typeof result.coreResult === 'object'
    ? result.coreResult
    : {};
  if (coreResult.mediaIntakeEvent && typeof coreResult.mediaIntakeEvent === 'object') {
    return mediaIntake.buildSafeVoiceAnalysisMetadata(coreResult.mediaIntakeEvent);
  }
  return null;
}

async function handleWhatsAppWebhookPost(req, res, options) {
  const opts = options || {};

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'invalid_body', localOnly: true }));
    return;
  }

  const metaSigMode = metaSignature.getMetaWebhookSecurityMode(opts);
  if (metaSigMode !== 'disabled') {
    const signatureResult = metaSignature.verifyMetaSignature256({
      rawBody,
      signatureHeader: req.headers['x-hub-signature-256'] || null,
      appSecret: opts.metaAppSecret || process.env.META_APP_SECRET || null,
      mode: metaSigMode
    });
    if (!signatureResult.ok) {
      writeWebhookLog({
        timestamp: new Date().toISOString(),
        route: '/webhook/whatsapp',
        provider: 'whatsapp',
        ok: false,
        error: signatureResult.error,
        localOnly: true
      }, opts);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: signatureResult.error || 'signature_invalid', localOnly: true }));
      return;
    }
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'invalid_json', localOnly: true }));
    return;
  }

  if (isWhatsAppStatusCallbackPayload(payload)) {
    const statusSummary = summarizeWhatsAppStatusCallback(payload);
    const response = buildIgnoredStatusCallbackResponse();
    writeWebhookLog({
      timestamp: new Date().toISOString(),
      route: '/webhook/whatsapp',
      provider: 'whatsapp',
      providerUserId: statusSummary.recipientId || null,
      messageType: 'status_callback',
      intent: response.intent,
      ok: true,
      accessStatus: 'ignored',
      localOnly: true
    }, opts);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
    return;
  }

  let normalizedForBusyGuard = null;
  try {
    normalizedForBusyGuard = normalizeWhatsAppPayload(payload);
  } catch (_) {}
  const webhookTraceContext = normalizedForBusyGuard
    ? buildWebhookLocalTraceContext(normalizedForBusyGuard, {
      rootDir: opts.rootDir,
      route: '/webhook/whatsapp',
      providerEventPayload: payload
    })
    : null;

  const busyGuardEnabled = resolvePhotoBusyGuardEnabled(opts);
  const busyGuard = getPhotoBusyGuard(opts);
  const photoBusyKey = busyGuardEnabled ? createPhotoBusyGuardKey(normalizedForBusyGuard) : null;
  const photoBusyRequestHash = photoBusyKey ? createPhotoBusyRequestHash(normalizedForBusyGuard) : null;
  let busyGuardToken = null;
  let webhookReceivedTraced = false;

  if (photoBusyKey) {
    const busyGuardStart = typeof busyGuard.claimPhotoSession === 'function'
      ? busyGuard.claimPhotoSession(photoBusyKey, {
          now: opts.now || null,
          requestHash: photoBusyRequestHash
        })
      : busyGuard.tryStart(photoBusyKey, { now: opts.now || null });
    if (webhookTraceContext) {
      appendWebhookLocalTrace('webhook_received', webhookTraceContext, {
        provider: 'whatsapp',
        route: '/webhook/whatsapp',
        inboundMessageType: normalizedForBusyGuard && normalizedForBusyGuard.messageType || null,
        text: normalizedForBusyGuard && (
          normalizedForBusyGuard.text
          || normalizedForBusyGuard.rawText
          || normalizedForBusyGuard.caption
        ) || null,
        duplicateHint: busyGuardStart.duplicate === true ? 'photo_busy_guard_duplicate' : null,
        retryHint: busyGuardStart.supersededPrevious === true ? 'photo_busy_guard_superseded_previous' : null
      }, opts);
      webhookReceivedTraced = true;
    }
    busyGuardToken = busyGuardStart.acquired ? (busyGuardStart.token || null) : null;
    if (!busyGuardStart.acquired && busyGuardStart.duplicate !== true) {
      const busyResult = buildPhotoBusyGuardResult(normalizedForBusyGuard);
      const response = buildWebhookResponse(busyResult);
      const outboundSummary = await maybeHandleWebhookOutbound(busyResult, Object.assign({}, opts, {
        outboundSource: 'webhook_busy_guard',
        inboundProvider: 'meta_whatsapp',
        route: '/webhook/whatsapp',
        localStructuredTraceContext: webhookTraceContext
      }));

      if (outboundSummary) {
        response.outbound = outboundSummary;
        response.localOnly = response.localOnly && outboundSummary.localOnly !== false;
      }

      writeWebhookLog({
        timestamp: new Date().toISOString(),
        route: '/webhook/whatsapp',
        provider: response.provider,
        providerUserId: normalizedForBusyGuard && normalizedForBusyGuard.providerUserId || null,
        messageType: normalizedForBusyGuard && normalizedForBusyGuard.messageType || null,
        intent: 'photo_analysis_busy',
        ok: true,
        userId: busyResult.coreResult && busyResult.coreResult.userId || null,
        outbound: outboundSummary,
        localOnly: response.localOnly
      }, opts);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
      return;
    }
  }
  if (webhookTraceContext && webhookReceivedTraced !== true) {
    appendWebhookLocalTrace('webhook_received', webhookTraceContext, {
      provider: 'whatsapp',
      route: '/webhook/whatsapp',
      inboundMessageType: normalizedForBusyGuard && normalizedForBusyGuard.messageType || null,
      text: normalizedForBusyGuard && (
        normalizedForBusyGuard.text
        || normalizedForBusyGuard.rawText
        || normalizedForBusyGuard.caption
      ) || null
    }, opts);
  }

  let result;
  try {
    result = await handleWhatsAppWebhookPayloadAsync(payload, {
      rootDir: opts.rootDir,
      source: 'webhook_local',
      now: opts.now || null,
      photoAttemptId: busyGuardToken || null,
      photoAttemptRegistry: busyGuard,
      photoBusyKey,
      mediaDownloadMode: opts.mediaDownloadMode || process.env.VERA_MEDIA_DOWNLOAD_MODE || null,
      imageAnalysisMode: opts.imageAnalysisMode || process.env.VERA_IMAGE_ANALYSIS_MODE || null,
      foodPhotoAnalysisMode: opts.foodPhotoAnalysisMode || process.env.VERA_FOOD_PHOTO_ANALYSIS_MODE || null,
      foodPhotoQualityMode: opts.foodPhotoQualityMode || process.env.VERA_FOOD_PHOTO_QUALITY_MODE || null,
      foodPhotoModel: opts.foodPhotoModel || process.env.VERA_FOOD_PHOTO_MODEL || null,
      foodPhotoFastModel: opts.foodPhotoFastModel || process.env.VERA_FOOD_PHOTO_FAST_MODEL || null,
      foodPhotoProModel: opts.foodPhotoProModel || process.env.VERA_FOOD_PHOTO_PRO_MODEL || null,
      foodPhotoTimeoutMs: opts.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      timeoutMs: opts.timeoutMs || opts.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      allowLiveNetwork: opts.allowLiveNetwork != null
        ? opts.allowLiveNetwork
        : opts.metaAllowLiveNetwork != null
          ? opts.metaAllowLiveNetwork
          : process.env.VERA_META_ALLOW_LIVE_NETWORK,
      metaAllowLiveNetwork: opts.metaAllowLiveNetwork != null
        ? opts.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK,
      metaAccessToken: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
      mediaFetchImpl: opts.mediaFetchImpl || opts.fetchImpl || null,
      visionFetchImpl: opts.visionFetchImpl || opts.fetchImpl || null,
      voiceTranscriptionMode: opts.voiceTranscriptionMode || process.env.VERA_VOICE_TRANSCRIPTION_MODE || null,
      voiceAllowLiveNetwork: opts.voiceAllowLiveNetwork != null
        ? opts.voiceAllowLiveNetwork
        : process.env.VERA_VOICE_ALLOW_LIVE_NETWORK,
      voiceFetchImpl: opts.voiceFetchImpl || opts.fetchImpl || null,
      voiceGeminiClient: opts.voiceGeminiClient || opts.geminiClient || null,
      executeVoiceTranscript: opts.executeVoiceTranscript != null ? opts.executeVoiceTranscript : true,
      mealClarificationV2BridgeMode: opts.mealClarificationV2BridgeMode || process.env.VERA_MEAL_CLARIFICATION_V2_BRIDGE_MODE || null,
      mealSemanticMode: opts.mealSemanticMode || process.env.VERA_MEAL_SEMANTIC_MODE || null,
      mealGeminiClient: opts.mealGeminiClient || opts.geminiClient || null,
      profileSemanticMode: opts.profileSemanticMode || process.env.VERA_PROFILE_SEMANTIC_MODE || null,
      profileGeminiClient: opts.profileGeminiClient || opts.geminiClient || null
    });
  } catch (e) {
    writeWebhookLog({
      timestamp: new Date().toISOString(),
      route: '/webhook/whatsapp',
      provider: 'whatsapp',
      ok: false,
      error: e.message,
      localOnly: true
    }, opts);
    res.writeHead(422, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: e.message, localOnly: true }));
    return;
  } finally {
    if (busyGuardToken) {
      busyGuard.finish(photoBusyKey, busyGuardToken, { now: opts.now || null });
    }
  }

  const response = buildWebhookResponse(result);

  const outboundSummary = await maybeHandleWebhookOutbound(result, Object.assign({}, opts, {
    outboundSource: 'webhook',
    inboundProvider: 'meta_whatsapp',
    route: '/webhook/whatsapp',
    localStructuredTraceContext: webhookTraceContext
  }));

  if (outboundSummary) {
    response.outbound = outboundSummary;
    response.localOnly = response.localOnly && outboundSummary.localOnly !== false;
  }

  writeWebhookLog({
    timestamp: new Date().toISOString(),
    route: '/webhook/whatsapp',
    provider: response.provider,
    providerUserId: result.normalized && result.normalized.providerUserId || null,
    messageType: result.normalized && result.normalized.messageType || null,
    intent: result.coreResult && result.coreResult.intent || null,
    userId: result.coreResult && result.coreResult.userId || null,
    ok: response.ok,
    outbound: outboundSummary,
    photoAnalysis: extractPhotoAnalysisForLog(result),
    voiceAnalysis: extractVoiceAnalysisForLog(result),
    localOnly: response.localOnly
  }, opts);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(response));
}

async function handleTwilioWhatsAppPost(req, res, options) {
  const opts = options || {};
  const contentType = (req.headers['content-type'] || '').toLowerCase();

  let form;
  try {
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const rawBody = await readRawBody(req);
      form = parseFormBody(rawBody);
    } else {
      form = await parseJsonBody(req);
    }
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'invalid_body', localOnly: true }));
    return;
  }

  // Optional signature validation (default: disabled for local dev)
  const sigMode = twilioSignature.getTwilioWebhookSecurityMode(opts);
  if (sigMode !== 'disabled') {
    const authToken = opts.twilioAuthToken || process.env.TWILIO_AUTH_TOKEN || null;
    const sig = req.headers['x-twilio-signature'] || null;
    const baseUrl = opts.twilioWebhookUrl
      || (process.env.VERA_PUBLIC_WEBHOOK_BASE_URL
        ? process.env.VERA_PUBLIC_WEBHOOK_BASE_URL + '/webhook/twilio/whatsapp'
        : 'http://localhost/webhook/twilio/whatsapp');
    const sigResult = twilioSignature.validateTwilioSignature({
      url: baseUrl,
      params: form,
      signature: sig,
      authToken,
      mode: sigMode
    });
    if (!sigResult.ok) {
      writeWebhookLog({
        timestamp: new Date().toISOString(),
        route: '/webhook/twilio/whatsapp',
        provider: 'twilio_whatsapp',
        ok: false,
        error: sigResult.error,
        localOnly: true
      }, opts);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: sigResult.error || 'signature_invalid', localOnly: true }));
      return;
    }
  }

  // Normalize Twilio form into VERA-compatible payload
  let normalizeResult;
  try {
    normalizeResult = twilioAdapter.normalizeTwilioWhatsAppWebhook(form, {
      now: opts.now || null
    });
  } catch (e) {
    writeWebhookLog({
      timestamp: new Date().toISOString(),
      route: '/webhook/twilio/whatsapp',
      provider: 'twilio_whatsapp',
      ok: false,
      error: e.message,
      localOnly: true
    }, opts);
    res.writeHead(422, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: e.message, localOnly: true }));
    return;
  }

  const busyGuardEnabled = resolvePhotoBusyGuardEnabled(opts);
  const busyGuard = getPhotoBusyGuard(opts);
  const photoBusyKey = busyGuardEnabled ? createPhotoBusyGuardKey(normalizeResult.twilioNormalized) : null;
  const photoBusyRequestHash = photoBusyKey ? createPhotoBusyRequestHash(normalizeResult.twilioNormalized) : null;
  let busyGuardToken = null;

  if (photoBusyKey) {
    const busyGuardStart = typeof busyGuard.claimPhotoSession === 'function'
      ? busyGuard.claimPhotoSession(photoBusyKey, {
          now: opts.now || null,
          requestHash: photoBusyRequestHash
        })
      : busyGuard.tryStart(photoBusyKey, { now: opts.now || null });
    busyGuardToken = busyGuardStart.acquired ? (busyGuardStart.token || null) : null;
    if (!busyGuardStart.acquired && busyGuardStart.duplicate !== true) {
      const busyResult = buildPhotoBusyGuardResult(normalizeResult.twilioNormalized);
      const response = buildWebhookResponse(busyResult);
      response.provider = 'twilio_whatsapp';
      const outboundSummary = await maybeHandleWebhookOutbound(busyResult, Object.assign({}, opts, {
        outboundSource: 'twilio_webhook_busy_guard',
        inboundProvider: 'twilio_whatsapp',
        route: '/webhook/twilio/whatsapp'
      }));

      if (outboundSummary) {
        response.outbound = outboundSummary;
        response.localOnly = response.localOnly && outboundSummary.localOnly !== false;
      }

      writeWebhookLog({
        timestamp: new Date().toISOString(),
        route: '/webhook/twilio/whatsapp',
        provider: 'twilio_whatsapp',
        providerUserId: normalizeResult.twilioNormalized && normalizeResult.twilioNormalized.providerUserId || null,
        messageType: normalizeResult.twilioNormalized && normalizeResult.twilioNormalized.messageType || null,
        intent: 'photo_analysis_busy',
        ok: true,
        identityProvider: 'whatsapp',
        userId: busyResult.coreResult && busyResult.coreResult.userId || null,
        outbound: outboundSummary,
        localOnly: response.localOnly
      }, opts);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
      return;
    }
  }

  // Route through existing VERA WhatsApp adapter + core
  let result;
  try {
    result = await handleWhatsAppWebhookPayloadAsync(normalizeResult.veraPayload, {
      rootDir: opts.rootDir,
      source: 'twilio_webhook',
      now: opts.now || null,
      photoAttemptId: busyGuardToken || null,
      photoAttemptRegistry: busyGuard,
      photoBusyKey,
      mediaDownloadMode: opts.mediaDownloadMode || process.env.VERA_MEDIA_DOWNLOAD_MODE || null,
      imageAnalysisMode: opts.imageAnalysisMode || process.env.VERA_IMAGE_ANALYSIS_MODE || null,
      foodPhotoAnalysisMode: opts.foodPhotoAnalysisMode || process.env.VERA_FOOD_PHOTO_ANALYSIS_MODE || null,
      foodPhotoQualityMode: opts.foodPhotoQualityMode || process.env.VERA_FOOD_PHOTO_QUALITY_MODE || null,
      foodPhotoModel: opts.foodPhotoModel || process.env.VERA_FOOD_PHOTO_MODEL || null,
      foodPhotoFastModel: opts.foodPhotoFastModel || process.env.VERA_FOOD_PHOTO_FAST_MODEL || null,
      foodPhotoProModel: opts.foodPhotoProModel || process.env.VERA_FOOD_PHOTO_PRO_MODEL || null,
      foodPhotoTimeoutMs: opts.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      timeoutMs: opts.timeoutMs || opts.foodPhotoTimeoutMs || process.env.VERA_FOOD_PHOTO_TIMEOUT_MS || null,
      allowLiveNetwork: opts.allowLiveNetwork != null
        ? opts.allowLiveNetwork
        : opts.metaAllowLiveNetwork != null
          ? opts.metaAllowLiveNetwork
          : process.env.VERA_META_ALLOW_LIVE_NETWORK,
      metaAllowLiveNetwork: opts.metaAllowLiveNetwork != null
        ? opts.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK,
      metaAccessToken: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
      mediaFetchImpl: opts.mediaFetchImpl || opts.fetchImpl || null,
      visionFetchImpl: opts.visionFetchImpl || opts.fetchImpl || null,
      voiceTranscriptionMode: opts.voiceTranscriptionMode || process.env.VERA_VOICE_TRANSCRIPTION_MODE || null,
      voiceAllowLiveNetwork: opts.voiceAllowLiveNetwork != null
        ? opts.voiceAllowLiveNetwork
        : process.env.VERA_VOICE_ALLOW_LIVE_NETWORK,
      voiceFetchImpl: opts.voiceFetchImpl || opts.fetchImpl || null,
      voiceGeminiClient: opts.voiceGeminiClient || opts.geminiClient || null,
      executeVoiceTranscript: opts.executeVoiceTranscript != null ? opts.executeVoiceTranscript : true,
      mealSemanticMode: opts.mealSemanticMode || process.env.VERA_MEAL_SEMANTIC_MODE || null,
      mealGeminiClient: opts.mealGeminiClient || opts.geminiClient || null,
      profileSemanticMode: opts.profileSemanticMode || process.env.VERA_PROFILE_SEMANTIC_MODE || null,
      profileGeminiClient: opts.profileGeminiClient || opts.geminiClient || null
    });
  } catch (e) {
    writeWebhookLog({
      timestamp: new Date().toISOString(),
      route: '/webhook/twilio/whatsapp',
      provider: 'twilio_whatsapp',
      ok: false,
      error: e.message,
      localOnly: true
    }, opts);
    res.writeHead(422, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: e.message, localOnly: true }));
    return;
  } finally {
    if (busyGuardToken) {
      busyGuard.finish(photoBusyKey, busyGuardToken, { now: opts.now || null });
    }
  }

  const response = buildWebhookResponse(result);
  response.provider = 'twilio_whatsapp';

  const outboundSummary = await maybeHandleWebhookOutbound(result, Object.assign({}, opts, {
    outboundSource: 'twilio_webhook',
    inboundProvider: 'twilio_whatsapp',
    route: '/webhook/twilio/whatsapp'
  }));

  if (outboundSummary) {
    response.outbound = outboundSummary;
    response.localOnly = response.localOnly && outboundSummary.localOnly !== false;
  }

  writeWebhookLog({
    timestamp: new Date().toISOString(),
    route: '/webhook/twilio/whatsapp',
    provider: 'twilio_whatsapp',
    providerUserId: normalizeResult.twilioNormalized && normalizeResult.twilioNormalized.providerUserId || null,
    messageType: normalizeResult.twilioNormalized && normalizeResult.twilioNormalized.messageType || null,
    intent: result.coreResult && result.coreResult.intent || null,
    identityProvider: 'whatsapp',
    userId: result.coreResult && result.coreResult.userId || null,
    ok: response.ok,
    outbound: outboundSummary,
    photoAnalysis: extractPhotoAnalysisForLog(result),
    voiceAnalysis: extractVoiceAnalysisForLog(result),
    localOnly: response.localOnly
  }, opts);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(response));
}

async function handleTelnyxSmsWebhookPost(req, res, options) {
  const opts = options || {};
  const tokenCheck = validateTelnyxSmsWebhookToken(req, opts);

  if (!tokenCheck.ok) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: tokenCheck.error, tokenRequired: true, localOnly: true }));
    return;
  }

  let payload;
  try {
    payload = await parseJsonBody(req);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'invalid_json', tokenRequired: tokenCheck.tokenRequired, localOnly: true }));
    return;
  }

  try {
    telnyxSmsInbox.storeInboundMessage(opts.rootDir || process.cwd(), payload, {
      now: opts.now || null,
      tokenRequired: tokenCheck.tokenRequired
    });
  } catch (err) {
    res.writeHead(422, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: err.message, tokenRequired: tokenCheck.tokenRequired, localOnly: true }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    ok: true,
    received: true,
    tokenRequired: tokenCheck.tokenRequired,
    localOnly: true
  }));
}

function createWebhookServer(options) {
  const opts = options || {};
  const serverState = {
    startedAt: opts.startedAt || new Date().toISOString(),
    bind: null
  };

  const server = http.createServer(async (req, res) => {
    const parsed = url.parse(req.url);
    const pathname = parsed.pathname;
    const method = req.method;

    try {
      if (method === 'GET' && pathname === '/health') {
        return handleHealthRequest(req, res, Object.assign({}, opts, { serverState }));
      }
      if (pathname.startsWith('/internal/wp/')) {
        return await internalWpBridge.handleInternalWpRequest(req, res, opts, parsed);
      }
      if (method === 'GET' && pathname === '/webhook/whatsapp') {
        return handleWhatsAppVerifyRequest(req, res, opts);
      }
      if (method === 'POST' && pathname === '/webhook/whatsapp') {
        return await handleWhatsAppWebhookPost(req, res, opts);
      }
      if (method === 'POST' && pathname === '/webhook/twilio/whatsapp') {
        return await handleTwilioWhatsAppPost(req, res, opts);
      }
      if (method === 'POST' && pathname === '/webhook/telnyx/sms') {
        return await handleTelnyxSmsWebhookPost(req, res, opts);
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
    } catch (e) {
      try {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'internal_server_error' }));
      } catch (_) {}
    }
  });

  server.on('listening', () => {
    const address = server.address();
    if (address && typeof address === 'object') {
      serverState.bind = {
        host: address.address || null,
        port: address.port || null
      };
    }
  });

  server.veraRuntimeState = serverState;

  return server;
}

module.exports = {
  createWebhookServer,
  createPhotoBusyGuard,
  createPhotoBusyGuardKey,
  createPhotoBusyRequestHash,
  resolvePhotoBusyGuardEnabled,
  buildPhotoRuntimeHealth,
  buildVoiceRuntimeHealth,
  handleHealthRequest,
  handleWhatsAppVerifyRequest,
  handleWhatsAppWebhookPost,
  handleTwilioWhatsAppPost,
  handleTelnyxSmsWebhookPost,
  parseJsonBody,
  parseFormBody,
  readRawBody,
  buildWebhookResponse,
  buildIgnoredStatusCallbackResponse,
  buildWebhookAutoReplyMessage,
  buildSafeOutboundSummary,
  buildWebhookLogEntry,
  maybeHandleWebhookOutbound,
  writeWebhookLog,
  resolveVerifyToken,
  resolveTelnyxSmsWebhookToken,
  validateTelnyxSmsWebhookToken,
  resolveRuntimeMode: runtimeInspection.resolveRuntimeMode,
  resolveWebhookLoggingEnabled: runtimeInspection.resolveWebhookLoggingEnabled,
  buildRuntimeReadinessSummary: runtimeInspection.buildRuntimeReadinessSummary,
  DEFAULT_PORT,
  DEFAULT_HOST,
  DEFAULT_VERIFY_TOKEN
};
