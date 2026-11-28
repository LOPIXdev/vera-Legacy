'use strict';

// VERA Step 4C: Twilio WhatsApp Provider Adapter
// Converts Twilio WhatsApp form fields into VERA-compatible payload shapes.
// Live outbound sending remains behind explicit env flags and test-injected transport hooks.

const https = require('https');

const WHATSAPP_PREFIX = 'whatsapp:';
const TWILIO_PROVIDER = 'twilio_whatsapp';
const VALID_TWILIO_SIGNATURE_MODES = ['disabled', 'optional', 'required'];
const VALID_TWILIO_OUTBOUND_MODES = ['disabled', 'queue_only', 'mock', 'live'];

// Strips the "whatsapp:" prefix and "+" from a Twilio address.
// "whatsapp:+905551234567" -> "905551234567"
function normalizeTwilioAddress(value) {
  if (!value || typeof value !== 'string') return '';
  let v = value.trim();
  if (v.toLowerCase().startsWith(WHATSAPP_PREFIX)) {
    v = v.slice(WHATSAPP_PREFIX.length);
  }
  if (v.startsWith('+')) v = v.slice(1);
  return v;
}

// Adds "whatsapp:+" prefix to a plain phone number.
// "905551234567" -> "whatsapp:+905551234567"
function denormalizeTwilioWhatsAppAddress(phone) {
  if (!phone || typeof phone !== 'string') return '';
  const p = phone.trim();
  if (p.toLowerCase().startsWith(WHATSAPP_PREFIX)) {
    const remainder = p.slice(WHATSAPP_PREFIX.length).trim();
    if (!remainder) return '';
    return denormalizeTwilioWhatsAppAddress(remainder);
  }
  if (p.startsWith('+')) return WHATSAPP_PREFIX + p;
  const digits = p.replace(/\D+/g, '');
  if (!digits) return '';
  return WHATSAPP_PREFIX + '+' + digits;
}

// Maps Twilio MIME type to VERA messageType string.
function mimeTypeToMessageType(mimeType) {
  if (!mimeType) return 'unsupported';
  const m = mimeType.toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  return 'unsupported';
}

// Builds a safe mediaRef from Twilio form media fields at a given index.
// Does NOT download or store the MediaUrl content.
// Does NOT log the full MediaUrl (may contain provider-signed tokens).
function twilioMediaToMediaRef(form, index) {
  const i = index == null ? 0 : index;
  const typeKey = `MediaContentType${i}`;
  const urlKey = `MediaUrl${i}`;
  const mimeType = (form[typeKey] || '').trim();
  const messageSid = (form.MessageSid || form.SmsMessageSid || '').trim();
  const urlPresent = !!(form[urlKey] && String(form[urlKey]).trim());

  return {
    mediaId: null,
    mimeType: mimeType || null,
    sha256: null,
    provider: 'twilio_whatsapp',
    providerUserId: normalizeTwilioAddress(form.WaId || form.From || ''),
    sourceMessageId: messageSid || null,
    providerHints: {
      provider: 'twilio',
      messageSid: messageSid || null,
      mediaUrlIndex: i,
      mediaUrlPresent: urlPresent
    }
  };
}

// Converts Twilio WhatsApp form fields to the VERA normalized shape.
// This shape matches the output of normalizeWhatsAppPayload in whatsapp_adapter.js.
function twilioFormToVeraPayload(form, options) {
  const opts = options || {};
  if (!form || typeof form !== 'object') {
    throw new Error('twilioFormToVeraPayload: form input required');
  }

  const providerUserId = normalizeTwilioAddress(form.WaId || form.From || '');
  if (!providerUserId) {
    throw new Error('twilioFormToVeraPayload: missing WaId/From in Twilio form');
  }

  const messageId = (form.MessageSid || form.SmsMessageSid || '').trim() || null;
  const profileName = (form.ProfileName || '').trim() || null;
  const numMedia = parseInt(form.NumMedia || '0', 10) || 0;

  const normalized = {
    provider: 'whatsapp',
    source: 'twilio_whatsapp',
    providerUserId,
    phone: providerUserId,
    profileName,
    messageId,
    timestamp: opts.now || null,
    messageType: 'unsupported',
    text: null,
    rawText: null,
    audioMetadata: null,
    mediaRef: null,
    rawType: null
  };

  if (numMedia > 0) {
    const mimeType = (form.MediaContentType0 || '').trim();
    const msgType = mimeTypeToMessageType(mimeType);
    normalized.messageType = msgType || 'unsupported';
    normalized.rawType = mimeType || null;
    normalized.mediaRef = twilioMediaToMediaRef(form, 0);

    if (msgType === 'audio') {
      normalized.audioMetadata = {
        mediaId: null,
        mimeType: mimeType || null,
        sha256: null,
        voice: true,
        durationSeconds: null
      };
    } else if (msgType === 'image') {
      const caption = (form.Body || '').trim() || null;
      normalized.caption = caption;
      normalized.rawText = caption;
    }
  } else {
    const body = (form.Body != null ? String(form.Body) : '').trim();
    normalized.messageType = 'text';
    normalized.text = body;
    normalized.rawText = body;
    normalized.rawType = 'text';
  }

  return normalized;
}

// Converts a Twilio WhatsApp form into a VERA-compatible payload that
// handleWhatsAppWebhookPayload can accept (uses payload.value shorthand
// supported by payloadValue() in whatsapp_adapter.js).
// No live API call. No URL download.
function normalizeTwilioWhatsAppWebhook(input, options) {
  const opts = options || {};

  let form = input;
  if (typeof input === 'string') {
    form = {};
    for (const [k, v] of new URLSearchParams(input)) {
      form[k] = v;
    }
  }

  if (!form || typeof form !== 'object') {
    throw new Error('normalizeTwilioWhatsAppWebhook: invalid input');
  }

  const twilioNormalized = twilioFormToVeraPayload(form, opts);

  // Build message object in Meta-like shape for whatsapp_adapter to parse
  const message = {
    from: twilioNormalized.providerUserId,
    id: twilioNormalized.messageId || 'TWILIO_UNKNOWN',
    timestamp: null,
    type: 'text'
  };

  if (twilioNormalized.messageType === 'text') {
    message.type = 'text';
    message.text = { body: twilioNormalized.text || '' };
  } else if (twilioNormalized.messageType === 'audio') {
    message.type = 'audio';
    message.audio = {
      id: null,
      mime_type: twilioNormalized.audioMetadata && twilioNormalized.audioMetadata.mimeType || null,
      sha256: null,
      voice: true,
      duration_seconds: null
    };
  } else if (twilioNormalized.messageType === 'image') {
    message.type = 'image';
    message.image = {
      id: null,
      mime_type: twilioNormalized.mediaRef && twilioNormalized.mediaRef.mimeType || null,
      sha256: null,
      caption: twilioNormalized.caption || null
    };
  } else {
    message.type = twilioNormalized.rawType || 'unsupported';
  }

  const contact = {
    profile: { name: twilioNormalized.profileName || '' },
    wa_id: twilioNormalized.providerUserId
  };

  // Using payload.value shorthand supported by payloadValue() in whatsapp_adapter
  const veraPayload = {
    value: {
      messaging_product: 'whatsapp',
      metadata: { source: 'twilio_whatsapp' },
      contacts: [contact],
      messages: [message]
    },
    _source: 'twilio_whatsapp'
  };

  return {
    ok: true,
    veraPayload,
    twilioNormalized
  };
}

function getConfigValue(envLike, key) {
  if (envLike && Object.prototype.hasOwnProperty.call(envLike, key)) {
    return envLike[key] || '';
  }
  return process.env[key] || '';
}

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function resolveTwilioOutboundMode(options) {
  const raw = options && Object.prototype.hasOwnProperty.call(options, 'twilioOutboundMode')
    ? options.twilioOutboundMode
    : getConfigValue(options, 'VERA_TWILIO_OUTBOUND_MODE') || getConfigValue(options, 'VERA_OUTBOUND_MODE') || 'disabled';
  return VALID_TWILIO_OUTBOUND_MODES.includes(raw) ? raw : 'disabled';
}

function resolveTwilioAllowLiveNetwork(options) {
  const raw = options && Object.prototype.hasOwnProperty.call(options, 'twilioAllowLiveNetwork')
    ? options.twilioAllowLiveNetwork
    : getConfigValue(options, 'VERA_TWILIO_ALLOW_LIVE_NETWORK');
  return isExplicitTrue(raw);
}

function redactTwilioOutboundRequest(request) {
  if (!request || typeof request !== 'object') return null;
  const form = request.form && typeof request.form === 'object' ? request.form : {};
  return {
    method: request.method || 'POST',
    url: 'https://api.twilio.com/2010-04-01/Accounts/[REDACTED]/Messages.json',
    form: {
      From: form.From ? 'whatsapp:+[REDACTED]' : null,
      To: form.To ? 'whatsapp:+[REDACTED]' : null,
      Body: form.Body ? '[REDACTED]' : ''
    },
    hasAuthToken: !!request.hasAuthToken,
    liveReady: !!request.liveReady
  };
}

// Builds a Twilio outbound request shape without exposing the auth token.
function buildTwilioOutboundRequest(message, options) {
  const opts = options || {};

  if (!message || typeof message !== 'object') {
    return { ok: false, error: 'invalid_message', request: null, liveReady: false };
  }

  const to = String(message.to || '').trim();
  if (!to) {
    return { ok: false, error: 'missing_to', request: null, liveReady: false };
  }

  const fromRaw = opts.twilioWhatsAppFrom
    || process.env.TWILIO_WHATSAPP_FROM
    || '';
  const accountSid = opts.twilioAccountSid
    || process.env.TWILIO_ACCOUNT_SID
    || null;
  const authToken = opts.twilioAuthToken
    || process.env.TWILIO_AUTH_TOKEN
    || null;

  const From = fromRaw.toLowerCase().startsWith(WHATSAPP_PREFIX)
    ? fromRaw
    : denormalizeTwilioWhatsAppAddress(fromRaw);
  const To = denormalizeTwilioWhatsAppAddress(to);
  const Body = message.text != null ? String(message.text) : '';

  const request = {
    method: 'POST',
    url: accountSid
      ? `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(String(accountSid))}/Messages.json`
      : 'https://api.twilio.com/2010-04-01/Accounts/[MISSING]/Messages.json',
    form: { From, To, Body },
    hasAuthToken: !!authToken,
    liveReady: !!(accountSid && authToken && From)
  };

  return {
    ok: true,
    error: null,
    request,
    redactedRequest: redactTwilioOutboundRequest(request),
    liveReady: request.liveReady
  };
}

function buildTwilioFormBody(form) {
  return new URLSearchParams(form).toString();
}

function safeParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function resolveTwilioError(statusCode, parsedJson) {
  if (parsedJson && typeof parsedJson === 'object') {
    const message = parsedJson.message || parsedJson.error_message || null;
    const code = parsedJson.code || parsedJson.error_code || null;
    if (message || code) {
      return {
        errorType: code ? `twilio_${String(code)}` : 'twilio_api_error',
        errorMessage: message || `Twilio API request failed with status ${statusCode}`
      };
    }
  }
  return {
    errorType: statusCode ? 'http_error' : 'network_error',
    errorMessage: statusCode
      ? `Twilio API request failed with status ${statusCode}`
      : 'Twilio API request failed before an HTTP response was received.'
  };
}

async function httpRequestWithFetch(url, headers, body, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body
  });
  const text = await response.text();
  return {
    statusCode: response.status,
    bodyText: text
  };
}

function httpRequestWithHttps(urlString, headers, body, httpsImpl) {
  const transport = httpsImpl || https;
  return new Promise((resolve, reject) => {
    const req = transport.request(urlString, {
      method: 'POST',
      headers
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || null,
          bodyText: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function sendTwilioTextMessageLive(args) {
  const opts = args || {};
  const provider = TWILIO_PROVIDER;
  const accountSid = opts.accountSid || process.env.TWILIO_ACCOUNT_SID || '';
  const authToken = opts.authToken || process.env.TWILIO_AUTH_TOKEN || '';
  const requestResult = buildTwilioOutboundRequest({
    to: opts.to,
    text: opts.text
  }, {
    twilioAccountSid: accountSid,
    twilioAuthToken: authToken,
    twilioWhatsAppFrom: opts.from || process.env.TWILIO_WHATSAPP_FROM || ''
  });

  if (!requestResult.ok) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: requestResult.error || 'config_invalid',
      errorMessage: 'Twilio outbound request could not be built safely.'
    };
  }

  if (opts.allowLiveNetwork !== true) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'live_network_not_allowed',
      errorMessage: 'Live Twilio network calls require allowLiveNetwork=true.'
    };
  }

  if (!accountSid) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'missing_account_sid',
      errorMessage: 'Twilio outbound request could not be built safely.'
    };
  }

  if (!authToken) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'missing_auth_token',
      errorMessage: 'Twilio outbound request could not be built safely.'
    };
  }

  const request = requestResult.request;
  const rawBody = buildTwilioFormBody(request.form);
  const authHeader = `Basic ${Buffer.from(`${accountSid}:${authToken}`, 'utf8').toString('base64')}`;
  const liveHeaders = {
    Authorization: authHeader,
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(rawBody, 'utf8')
  };

  try {
    const fetchImpl = typeof opts.fetchImpl === 'function'
      ? opts.fetchImpl
      : (typeof global.fetch === 'function' ? global.fetch.bind(global) : null);
    const transportResult = fetchImpl
      ? await httpRequestWithFetch(request.url, liveHeaders, rawBody, fetchImpl)
      : await httpRequestWithHttps(request.url, liveHeaders, rawBody, opts.httpsImpl);
    const parsed = safeParseJson(transportResult.bodyText);

    if (transportResult.statusCode >= 200 && transportResult.statusCode < 300) {
      return {
        ok: true,
        provider,
        messageId: parsed && (parsed.sid || parsed.messageSid) || null,
        statusCode: transportResult.statusCode,
        errorType: null,
        errorMessage: null
      };
    }

    const resolvedError = resolveTwilioError(transportResult.statusCode, parsed);
    return {
      ok: false,
      provider,
      messageId: parsed && (parsed.sid || parsed.messageSid) || null,
      statusCode: transportResult.statusCode,
      errorType: resolvedError.errorType,
      errorMessage: resolvedError.errorMessage
    };
  } catch (error) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'network_error',
      errorMessage: error && error.message
        ? error.message
        : 'Twilio API request failed before an HTTP response was received.'
    };
  }
}

// Validates Twilio config readiness without printing secret values.
function validateTwilioConfig(envOrOptions) {
  const env = envOrOptions || {};
  const get = key => getConfigValue(env, key);

  const accountSid = get('TWILIO_ACCOUNT_SID');
  const authToken = get('TWILIO_AUTH_TOKEN');
  const fromNumber = get('TWILIO_WHATSAPP_FROM');
  const publicUrl = get('VERA_PUBLIC_WEBHOOK_BASE_URL');
  const webhookAutoOutbound = get('VERA_WEBHOOK_AUTO_OUTBOUND') || 'false';
  const sigModeRaw = get('VERA_TWILIO_SIGNATURE_MODE') || 'disabled';
  const sigMode = VALID_TWILIO_SIGNATURE_MODES.includes(sigModeRaw) ? sigModeRaw : 'disabled';
  const outboundMode = resolveTwilioOutboundMode(env);
  const liveNetworkAllowed = resolveTwilioAllowLiveNetwork(env);

  const liveMissing = [];
  if (!accountSid) liveMissing.push('TWILIO_ACCOUNT_SID');
  if (!authToken) liveMissing.push('TWILIO_AUTH_TOKEN');
  if (!fromNumber) liveMissing.push('TWILIO_WHATSAPP_FROM');
  const missing = liveMissing.slice();
  const webhookMissing = [];
  if (!publicUrl) missing.push('VERA_PUBLIC_WEBHOOK_BASE_URL');
  if (!publicUrl) webhookMissing.push('VERA_PUBLIC_WEBHOOK_BASE_URL');

  const liveSendReady = liveMissing.length === 0
    && outboundMode === 'live'
    && liveNetworkAllowed;
  const autoReplyReady = liveSendReady
    && isExplicitTrue(webhookAutoOutbound)
    && sigMode === 'required'
    && webhookMissing.length === 0;
  const liveReady = autoReplyReady;

  const warnings = [];
  if (sigMode === 'disabled') {
    warnings.push('VERA_TWILIO_SIGNATURE_MODE=disabled — signature validation off. Set required for production.');
  }
  if (outboundMode !== 'live') {
    warnings.push('Twilio outbound mode is not live — channel-aware Twilio live replies remain disabled.');
  }
  if (!isExplicitTrue(webhookAutoOutbound)) {
    warnings.push('VERA_WEBHOOK_AUTO_OUTBOUND is not true — webhook auto-reply remains disabled.');
  }
  if (!liveNetworkAllowed) {
    warnings.push('VERA_TWILIO_ALLOW_LIVE_NETWORK is not true — live Twilio network calls remain blocked.');
  }
  if (liveMissing.length > 0) {
    warnings.push(`Missing live credentials: ${liveMissing.join(', ')} (values not shown)`);
  }
  if (webhookMissing.length > 0) {
    warnings.push(`Missing webhook settings: ${webhookMissing.join(', ')} (values not shown)`);
  }

  return {
    provider: TWILIO_PROVIDER,
    localReady: true,
    liveReady,
    liveSendReady,
    autoReplyReady,
    missingFields: missing,
    warnings,
    signatureMode: sigMode,
    outboundMode,
    webhookAutoOutbound: isExplicitTrue(webhookAutoOutbound),
    liveNetworkAllowed,
    env: {
      TWILIO_ACCOUNT_SID: accountSid ? '[SET]' : '[MISSING]',
      TWILIO_AUTH_TOKEN: authToken ? '[SET]' : '[MISSING]',
      TWILIO_WHATSAPP_FROM: fromNumber ? '[SET]' : '[MISSING]',
      VERA_PUBLIC_WEBHOOK_BASE_URL: publicUrl ? '[SET]' : '[MISSING]',
      VERA_TWILIO_ALLOW_LIVE_NETWORK: liveNetworkAllowed ? 'true' : 'false',
      VERA_WEBHOOK_AUTO_OUTBOUND: isExplicitTrue(webhookAutoOutbound) ? 'true' : 'false'
    }
  };
}

module.exports = {
  normalizeTwilioAddress,
  denormalizeTwilioWhatsAppAddress,
  mimeTypeToMessageType,
  twilioMediaToMediaRef,
  twilioFormToVeraPayload,
  normalizeTwilioWhatsAppWebhook,
  buildTwilioOutboundRequest,
  validateTwilioConfig,
  sendTwilioTextMessageLive,
  resolveTwilioOutboundMode,
  resolveTwilioAllowLiveNetwork,
  TWILIO_PROVIDER
};
