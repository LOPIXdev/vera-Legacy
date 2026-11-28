'use strict';

const outbox = require('../modules/outbox');
const metaAdapter = require('../providers/meta_whatsapp_adapter');
const twilioAdapter = require('../providers/twilio_whatsapp_adapter');

const VALID_MODES = ['disabled', 'queue_only', 'mock', 'live'];
const VALID_PROVIDERS = ['disabled', 'meta_whatsapp', 'twilio_whatsapp'];

function getOutboundMode(options) {
  const opts = options || {};
  const mode = opts.outboundMode
    || process.env.VERA_OUTBOUND_MODE
    || 'disabled';
  return VALID_MODES.includes(mode) ? mode : 'disabled';
}

function getOutboundProvider(options) {
  const opts = options || {};
  const provider = opts.outboundProvider
    || process.env.VERA_OUTBOUND_PROVIDER
    || 'disabled';
  return VALID_PROVIDERS.includes(provider) ? provider : 'disabled';
}

function normalizeOutboundMessage(message) {
  if (!message || typeof message !== 'object') {
    return { ok: false, error: 'invalid_message', normalized: null };
  }
  const provider = message.provider || 'whatsapp';
  const to = String(message.to || '');
  if (!to) {
    return { ok: false, error: 'missing_to_field', normalized: null };
  }
  const normalized = {
    provider,
    providerAdapter: message.providerAdapter || null,
    to,
    messageType: message.messageType || 'text',
    text: message.text != null ? String(message.text) : null,
    context: message.context || null,
    meta: message.meta || null
  };
  return { ok: true, error: null, normalized };
}

function sendWhatsAppMock(message, options) {
  const opts = options || {};
  const rootDir = opts.rootDir;
  if (!rootDir) return { ok: false, error: 'rootDir_required', mode: 'mock', outboxId: null, status: null };

  const enqResult = outbox.enqueueOutboundMessage(rootDir, message, {
    source: opts.source || 'mock_send',
    intent: opts.intent || null,
    now: opts.now || null,
    userId: opts.userId || null,
    metadata: Object.assign({}, opts.metadata || {}, {
      responseSource: opts.responseSource || (opts.metadata && opts.metadata.responseSource) || null
    })
  });

  if (!enqResult.ok) {
    return { ok: false, error: enqResult.error || 'enqueue_failed', mode: 'mock', outboxId: null, status: null };
  }

  const sentResult = outbox.markOutboxSent(rootDir, enqResult.outboxId, { now: opts.now || null });
  return {
    ok: true,
    mode: 'mock',
    outboxId: enqResult.outboxId,
    status: sentResult.status,
    localOnly: true
  };
}

function sendWhatsAppLivePlaceholder(message, options) {
  const opts = options || {};
  const providerAdapter = opts.providerAdapter
    || (message && message.providerAdapter)
    || null;

  if (providerAdapter === 'twilio_whatsapp') {
    // Build Twilio request shape for future live integration (no network call)
    const twilioAdapterMod = require('../providers/twilio_whatsapp_adapter');
    const requestShape = twilioAdapterMod.buildTwilioOutboundRequest(message, opts);
    return {
      ok: false,
      mode: 'live',
      error: 'live_not_implemented',
      message: 'Live Twilio WhatsApp outbound sending is not yet implemented. Use queue_only or mock mode.',
      providerAdapter: 'twilio_whatsapp',
      requestShape: requestShape.request || null,
      outboxId: null,
      status: null,
      localOnly: true
    };
  }

  return {
    ok: false,
    mode: 'live',
    error: 'live_not_implemented',
    message: 'Live WhatsApp outbound sending is not yet implemented. Use queue_only or mock mode.',
    outboxId: null,
    status: null,
    localOnly: true
  };
}

async function sendTwilioWhatsAppLive(message, options) {
  const opts = options || {};
  const rootDir = opts.rootDir;
  const provider = 'twilio_whatsapp';

  if (!rootDir) {
    return {
      ok: false,
      mode: 'live',
      provider,
      error: 'rootDir_required',
      outboxId: null,
      status: null,
      localOnly: true
    };
  }

  const twilioMessage = Object.assign({}, message, { provider });
  const enqResult = outbox.enqueueOutboundMessage(rootDir, twilioMessage, {
    source: opts.source || 'live_send',
    intent: opts.intent || null,
    now: opts.now || null,
    userId: opts.userId || null,
    metadata: Object.assign({ provider }, opts.metadata || {}, {
      responseSource: opts.responseSource || (opts.metadata && opts.metadata.responseSource) || null
    })
  });

  const requestShape = twilioAdapter.buildTwilioOutboundRequest(twilioMessage, {
    twilioAccountSid: opts.twilioAccountSid || process.env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: opts.twilioAuthToken || process.env.TWILIO_AUTH_TOKEN || '',
    twilioWhatsAppFrom: opts.twilioWhatsAppFrom || process.env.TWILIO_WHATSAPP_FROM || ''
  });

  if (!requestShape.ok) {
    const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
      status: 'failed_live',
      provider,
      errorType: requestShape.error || 'config_invalid',
      errorMessage: 'Twilio outbound request could not be built safely.',
      metadata: { provider }
    });
    return {
      ok: false,
      mode: 'live',
      provider,
      error: requestShape.error || 'config_invalid',
      outboxId: enqResult.outboxId,
      status: failed.status,
      localOnly: true
    };
  }

  const readiness = twilioAdapter.validateTwilioConfig({
    TWILIO_ACCOUNT_SID: opts.twilioAccountSid || process.env.TWILIO_ACCOUNT_SID || '',
    TWILIO_AUTH_TOKEN: opts.twilioAuthToken || process.env.TWILIO_AUTH_TOKEN || '',
    TWILIO_WHATSAPP_FROM: opts.twilioWhatsAppFrom || process.env.TWILIO_WHATSAPP_FROM || '',
    VERA_PUBLIC_WEBHOOK_BASE_URL: opts.publicWebhookBaseUrl || process.env.VERA_PUBLIC_WEBHOOK_BASE_URL || '',
    VERA_TWILIO_SIGNATURE_MODE: opts.twilioSignatureMode || process.env.VERA_TWILIO_SIGNATURE_MODE || 'disabled',
    VERA_WEBHOOK_AUTO_OUTBOUND: opts.webhookAutoOutbound != null
      ? opts.webhookAutoOutbound
      : process.env.VERA_WEBHOOK_AUTO_OUTBOUND || 'false',
    VERA_TWILIO_ALLOW_LIVE_NETWORK: opts.twilioAllowLiveNetwork != null
      ? opts.twilioAllowLiveNetwork
      : process.env.VERA_TWILIO_ALLOW_LIVE_NETWORK || 'false',
    VERA_TWILIO_OUTBOUND_MODE: opts.twilioOutboundMode || process.env.VERA_TWILIO_OUTBOUND_MODE || '',
    VERA_OUTBOUND_MODE: 'live'
  });

  if (!readiness.liveSendReady || opts.allowLiveNetwork !== true) {
    const errorType = opts.allowLiveNetwork === true
      ? (requestShape.request && !requestShape.request.liveReady
          ? (!opts.twilioAccountSid && !(process.env.TWILIO_ACCOUNT_SID || '').trim()
              ? 'missing_account_sid'
              : !opts.twilioAuthToken && !(process.env.TWILIO_AUTH_TOKEN || '').trim()
                ? 'missing_auth_token'
                : 'missing_twilio_whatsapp_from')
          : 'config_invalid')
      : 'live_network_not_allowed';
    const errorMessage = opts.allowLiveNetwork === true
      ? 'Twilio live outbound is not ready. Check required env values.'
      : 'Live Twilio outbound requires explicit allowLiveNetwork=true.';
    const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
      status: 'failed_live',
      provider,
      errorType,
      errorMessage,
      metadata: { provider }
    });
    return {
      ok: false,
      mode: 'live',
      provider,
      error: errorType,
      errorMessage,
      outboxId: enqResult.outboxId,
      status: failed.status,
      localOnly: true
    };
  }

  const liveResult = await twilioAdapter.sendTwilioTextMessageLive({
    accountSid: opts.twilioAccountSid || process.env.TWILIO_ACCOUNT_SID || '',
    authToken: opts.twilioAuthToken || process.env.TWILIO_AUTH_TOKEN || '',
    from: opts.twilioWhatsAppFrom || process.env.TWILIO_WHATSAPP_FROM || '',
    to: twilioMessage.to,
    text: twilioMessage.text,
    allowLiveNetwork: true,
    fetchImpl: opts.fetchImpl,
    httpsImpl: opts.httpsImpl
  });

  if (liveResult.ok) {
    const sent = outbox.markOutboxSent(rootDir, enqResult.outboxId, {
      status: 'sent_live',
      provider,
      providerMessageId: liveResult.messageId || null,
      statusCode: liveResult.statusCode,
      now: opts.now || null,
      metadata: { provider }
    });
    return {
      ok: true,
      mode: 'live',
      provider,
      outboxId: enqResult.outboxId,
      status: sent.status,
      messageId: liveResult.messageId || null,
      statusCode: liveResult.statusCode,
      localOnly: false
    };
  }

  const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
    status: 'failed_live',
    provider,
    errorType: liveResult.errorType || 'twilio_api_error',
    errorMessage: liveResult.errorMessage || 'Twilio API request failed.',
    statusCode: liveResult.statusCode,
    providerMessageId: liveResult.messageId || null,
    metadata: { provider }
  });
  return {
    ok: false,
    mode: 'live',
    provider,
    error: liveResult.errorType || 'twilio_api_error',
    errorMessage: liveResult.errorMessage || 'Twilio API request failed.',
    outboxId: enqResult.outboxId,
    status: failed.status,
    messageId: liveResult.messageId || null,
    statusCode: liveResult.statusCode,
    localOnly: false
  };
}

async function sendMetaWhatsAppLive(message, options) {
  const opts = options || {};
  const rootDir = opts.rootDir;
  const provider = 'meta_whatsapp';

  if (!rootDir) {
    return {
      ok: false,
      mode: 'live',
      provider,
      error: 'rootDir_required',
      outboxId: null,
      status: null,
      localOnly: true
    };
  }

  const metaMessage = Object.assign({}, message, { provider });
  const enqResult = outbox.enqueueOutboundMessage(rootDir, metaMessage, {
    source: opts.source || 'live_send',
    intent: opts.intent || null,
    now: opts.now || null,
    userId: opts.userId || null,
    metadata: Object.assign({ provider }, opts.metadata || {}, {
      responseSource: opts.responseSource || (opts.metadata && opts.metadata.responseSource) || null
    })
  });

  const requestShape = metaAdapter.buildMetaOutboundRequest({
    phoneNumberId: opts.metaPhoneNumberId || process.env.META_PHONE_NUMBER_ID || '',
    accessToken: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
    to: metaMessage.to,
    text: metaMessage.text,
    previewUrl: opts.previewUrl === true
  });

  if (!requestShape.ok) {
    const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
      status: 'failed_live',
      provider,
      errorType: requestShape.error || 'config_invalid',
      errorMessage: 'Meta outbound request could not be built safely.',
      metadata: { provider }
    });
    return {
      ok: false,
      mode: 'live',
      provider,
      error: requestShape.error || 'config_invalid',
      outboxId: enqResult.outboxId,
      status: failed.status,
      requestShape: requestShape.redactedRequest || null,
      localOnly: true
    };
  }

  const readiness = metaAdapter.validateMetaConfig({
    META_PHONE_NUMBER_ID: opts.metaPhoneNumberId || process.env.META_PHONE_NUMBER_ID || '',
    META_ACCESS_TOKEN: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
    META_APP_SECRET: opts.metaAppSecret || process.env.META_APP_SECRET || '',
    VERA_PUBLIC_WEBHOOK_BASE_URL: opts.publicWebhookBaseUrl || process.env.VERA_PUBLIC_WEBHOOK_BASE_URL || '',
    VERA_META_SIGNATURE_MODE: opts.metaSignatureMode || process.env.VERA_META_SIGNATURE_MODE || 'disabled',
    VERA_OUTBOUND_PROVIDER: provider,
    VERA_OUTBOUND_MODE: 'live'
  });

  if (!readiness.liveSendReady || opts.allowLiveNetwork !== true) {
    const errorType = opts.allowLiveNetwork === true
      ? 'config_invalid'
      : 'live_network_not_allowed';
    const errorMessage = opts.allowLiveNetwork === true
      ? 'Meta live outbound is not ready. Check required env values.'
      : 'Live Meta outbound requires explicit allowLiveNetwork=true.';
    const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
      status: 'failed_live',
      provider,
      errorType,
      errorMessage,
      metadata: { provider }
    });
    return {
      ok: false,
      mode: 'live',
      provider,
      error: errorType,
      outboxId: enqResult.outboxId,
      status: failed.status,
      requestShape: requestShape.redactedRequest || null,
      localOnly: true
    };
  }

  const liveResult = await metaAdapter.sendMetaTextMessageLive({
    phoneNumberId: opts.metaPhoneNumberId || process.env.META_PHONE_NUMBER_ID || '',
    accessToken: opts.metaAccessToken || process.env.META_ACCESS_TOKEN || '',
    to: metaMessage.to,
    text: metaMessage.text,
    previewUrl: opts.previewUrl === true,
    allowLiveNetwork: true,
    fetchImpl: opts.fetchImpl
  });

  if (liveResult.ok) {
    const sent = outbox.markOutboxSent(rootDir, enqResult.outboxId, {
      status: 'sent_live',
      provider,
      providerMessageId: liveResult.messageId || null,
      statusCode: liveResult.statusCode,
      now: opts.now || null,
      metadata: { provider }
    });
    return {
      ok: true,
      mode: 'live',
      provider,
      outboxId: enqResult.outboxId,
      status: sent.status,
      messageId: liveResult.messageId || null,
      statusCode: liveResult.statusCode,
      localOnly: false
    };
  }

  const failed = outbox.markOutboxFailed(rootDir, enqResult.outboxId, {
    status: 'failed_live',
    provider,
    errorType: liveResult.errorType || 'meta_api_error',
    errorMessage: liveResult.errorMessage || 'Meta API request failed.',
    statusCode: liveResult.statusCode,
    providerMessageId: liveResult.messageId || null,
    metadata: { provider }
  });
  return {
    ok: false,
    mode: 'live',
    provider,
    error: liveResult.errorType || 'meta_api_error',
    errorMessage: liveResult.errorMessage || 'Meta API request failed.',
    outboxId: enqResult.outboxId,
    status: failed.status,
    messageId: liveResult.messageId || null,
    statusCode: liveResult.statusCode,
    localOnly: false
  };
}

function sendOutboundMessage(message, options) {
  const opts = options || {};
  const mode = getOutboundMode(opts);
  const rootDir = opts.rootDir;

  if (mode === 'disabled') {
    return { ok: false, mode: 'disabled', error: 'outbound_disabled', outboxId: null, status: null, localOnly: true };
  }

  const normResult = normalizeOutboundMessage(message);
  if (!normResult.ok) {
    return { ok: false, mode, error: normResult.error, outboxId: null, status: null, localOnly: true };
  }

  const normalized = normResult.normalized;

  if (mode === 'queue_only') {
    if (!rootDir) {
      return { ok: false, mode, error: 'rootDir_required', outboxId: null, status: null, localOnly: true };
    }
    const enqResult = outbox.enqueueOutboundMessage(rootDir, normalized, {
      source: opts.source || 'queue_only',
      intent: opts.intent || null,
      now: opts.now || null,
      userId: opts.userId || null,
      metadata: Object.assign({}, opts.metadata || {}, {
        responseSource: opts.responseSource || (opts.metadata && opts.metadata.responseSource) || null
      })
    });
    return {
      ok: enqResult.ok,
      mode: 'queue_only',
      outboxId: enqResult.outboxId || null,
      status: enqResult.status || null,
      localOnly: true
    };
  }

  if (mode === 'mock') {
    return sendWhatsAppMock(normalized, opts);
  }

  if (mode === 'live') {
    const providerAdapter = opts.providerAdapter
      || normalized.providerAdapter
      || getOutboundProvider(opts);
    if (providerAdapter === 'twilio_whatsapp') {
      return sendTwilioWhatsAppLive(normalized, opts);
    }
    if (providerAdapter === 'meta_whatsapp') {
      return sendMetaWhatsAppLive(normalized, opts);
    }
    return sendWhatsAppLivePlaceholder(normalized, opts);
  }

  return { ok: false, mode: 'disabled', error: 'outbound_disabled', outboxId: null, status: null, localOnly: true };
}

function processQueuedOutbox(options) {
  const opts = options || {};
  const rootDir = opts.rootDir;
  if (!rootDir) return { ok: false, error: 'rootDir_required', processed: 0, results: [] };

  const queued = outbox.listOutboxMessages(rootDir, { status: 'queued' });
  const results = [];

  for (const msg of queued) {
    try {
      const sentMsg = outbox.markOutboxSent(rootDir, msg.outboxId, { now: opts.now || null });
      results.push({ outboxId: msg.outboxId, ok: true, status: sentMsg.status });
    } catch (e) {
      try {
        outbox.markOutboxFailed(rootDir, msg.outboxId, e);
      } catch (_) {}
      results.push({ outboxId: msg.outboxId, ok: false, error: e.message });
    }
  }

  return { ok: true, processed: results.length, results };
}

module.exports = {
  getOutboundMode,
  getOutboundProvider,
  normalizeOutboundMessage,
  sendOutboundMessage,
  sendWhatsAppMock,
  sendWhatsAppLivePlaceholder,
  sendTwilioWhatsAppLive,
  sendMetaWhatsAppLive,
  processQueuedOutbox,
  VALID_MODES,
  VALID_PROVIDERS
};
