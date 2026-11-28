'use strict';

const https = require('https');

const META_PROVIDER = 'meta_whatsapp';
const GRAPH_API_VERSION = 'v25.0';
const VALID_SIGNATURE_MODES = ['disabled', 'optional', 'required'];

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function normalizeMetaWhatsAppTo(value) {
  if (!value || typeof value !== 'string') return '';
  let v = value.trim();
  if (!v) return '';
  if (v.toLowerCase().startsWith('whatsapp:')) {
    v = v.slice('whatsapp:'.length);
  }
  if (v.startsWith('+')) {
    v = v.slice(1);
  }
  const digits = v.replace(/\D+/g, '');
  return digits || '';
}

function buildMetaMessageBody(to, text, previewUrl) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: {
      preview_url: !!previewUrl,
      body: text
    }
  };
}

function buildMetaOutboundRequest({ phoneNumberId, accessToken, to, text, previewUrl = false }) {
  const normalizedTo = normalizeMetaWhatsAppTo(to);
  const safeText = text != null ? String(text) : '';

  if (!phoneNumberId) {
    return { ok: false, error: 'missing_phone_number_id', request: null, redactedRequest: null, liveReady: false };
  }
  if (!accessToken) {
    return { ok: false, error: 'missing_access_token', request: null, redactedRequest: null, liveReady: false };
  }
  if (!normalizedTo) {
    return { ok: false, error: 'missing_to', request: null, redactedRequest: null, liveReady: false };
  }

  const request = {
    method: 'POST',
    url: `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(String(phoneNumberId))}/messages`,
    headers: {
      Authorization: 'Bearer [REDACTED]',
      'Content-Type': 'application/json'
    },
    body: buildMetaMessageBody(normalizedTo, safeText, previewUrl),
    hasAuthToken: true
  };

  return {
    ok: true,
    error: null,
    request,
    redactedRequest: JSON.parse(JSON.stringify(request)),
    liveReady: true
  };
}

function getConfigValue(envLike, key) {
  if (envLike && Object.prototype.hasOwnProperty.call(envLike, key)) {
    return envLike[key] || '';
  }
  return process.env[key] || '';
}

function validateMetaConfig(envLike) {
  const phoneNumberId = getConfigValue(envLike, 'META_PHONE_NUMBER_ID');
  const accessToken = getConfigValue(envLike, 'META_ACCESS_TOKEN');
  const appSecret = getConfigValue(envLike, 'META_APP_SECRET');
  const publicWebhookBaseUrl = getConfigValue(envLike, 'VERA_PUBLIC_WEBHOOK_BASE_URL');
  const webhookAutoOutbound = getConfigValue(envLike, 'VERA_WEBHOOK_AUTO_OUTBOUND') || 'false';
  const metaAllowLiveNetwork = getConfigValue(envLike, 'VERA_META_ALLOW_LIVE_NETWORK') || 'false';
  const signatureModeRaw = getConfigValue(envLike, 'VERA_META_SIGNATURE_MODE') || 'disabled';
  const outboundProvider = getConfigValue(envLike, 'VERA_OUTBOUND_PROVIDER') || 'disabled';
  const outboundMode = getConfigValue(envLike, 'VERA_OUTBOUND_MODE') || 'disabled';
  const signatureMode = VALID_SIGNATURE_MODES.includes(signatureModeRaw) ? signatureModeRaw : 'disabled';
  const autoOutboundEnabled = isExplicitTrue(webhookAutoOutbound);
  const liveNetworkAllowed = isExplicitTrue(metaAllowLiveNetwork);

  const missingFields = [];
  if (!phoneNumberId) missingFields.push('META_PHONE_NUMBER_ID');
  if (!accessToken) missingFields.push('META_ACCESS_TOKEN');

  const warnings = [];
  if (!publicWebhookBaseUrl) {
    warnings.push('VERA_PUBLIC_WEBHOOK_BASE_URL missing — webhook endpoint can still run locally, but public Meta verification is not ready.');
  }
  if (outboundProvider !== META_PROVIDER) {
    warnings.push('VERA_OUTBOUND_PROVIDER is not meta_whatsapp — live Meta outbound remains disabled.');
  }
  if (outboundMode !== 'live') {
    warnings.push('VERA_OUTBOUND_MODE is not live — live Meta outbound remains disabled.');
  }
  if (!autoOutboundEnabled) {
    warnings.push('VERA_WEBHOOK_AUTO_OUTBOUND is not true — webhook auto-reply remains disabled.');
  }
  if (!liveNetworkAllowed) {
    warnings.push('VERA_META_ALLOW_LIVE_NETWORK is not true — live Meta network calls remain blocked.');
  }
  if (missingFields.length > 0) {
    warnings.push(`Missing live credentials: ${missingFields.join(', ')} (values never shown).`);
  }
  if (signatureMode === 'required' && !appSecret) {
    warnings.push('META_APP_SECRET missing while VERA_META_SIGNATURE_MODE=required.');
  }

  return {
    provider: META_PROVIDER,
    localReady: true,
    liveSendReady: missingFields.length === 0
      && outboundProvider === META_PROVIDER
      && outboundMode === 'live',
    autoReplyReady: missingFields.length === 0
      && outboundProvider === META_PROVIDER
      && outboundMode === 'live'
      && autoOutboundEnabled
      && liveNetworkAllowed,
    webhookSignatureReady: signatureMode === 'required'
      ? !!appSecret
      : true,
    missingFields,
    warnings,
    signatureMode,
    webhookAutoOutbound: autoOutboundEnabled,
    metaAllowLiveNetwork: liveNetworkAllowed,
    outboundProvider,
    outboundMode,
    env: {
      META_PHONE_NUMBER_ID: phoneNumberId ? '[SET]' : '[MISSING]',
      META_ACCESS_TOKEN: accessToken ? '[SET]' : '[MISSING]',
      META_APP_SECRET: appSecret ? '[SET]' : '[MISSING]',
      VERA_PUBLIC_WEBHOOK_BASE_URL: publicWebhookBaseUrl ? '[SET]' : '[MISSING]',
      VERA_WEBHOOK_AUTO_OUTBOUND: autoOutboundEnabled ? 'true' : 'false',
      VERA_META_ALLOW_LIVE_NETWORK: liveNetworkAllowed ? 'true' : 'false'
    }
  };
}

function safeParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function resolveMetaError(statusCode, parsedJson) {
  if (parsedJson && parsedJson.error) {
    return {
      errorType: parsedJson.error.type || parsedJson.error.code || 'meta_api_error',
      errorMessage: parsedJson.error.message || `Meta API request failed with status ${statusCode}`
    };
  }
  return {
    errorType: statusCode ? 'http_error' : 'network_error',
    errorMessage: statusCode
      ? `Meta API request failed with status ${statusCode}`
      : 'Meta API request failed before an HTTP response was received.'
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

function httpRequestWithHttps(urlString, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(urlString, {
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

async function sendMetaTextMessageLive(args) {
  const opts = args || {};
  const provider = META_PROVIDER;
  const phoneNumberId = opts.phoneNumberId || process.env.META_PHONE_NUMBER_ID || '';
  const accessToken = opts.accessToken || process.env.META_ACCESS_TOKEN || '';
  const previewUrl = opts.previewUrl === true;
  const requestResult = buildMetaOutboundRequest({
    phoneNumberId,
    accessToken,
    to: opts.to,
    text: opts.text,
    previewUrl
  });

  if (!requestResult.ok) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: requestResult.error || 'config_invalid',
      errorMessage: 'Meta outbound request could not be built safely.'
    };
  }

  if (opts.allowLiveNetwork !== true) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'live_network_not_allowed',
      errorMessage: 'Live Meta network calls require allowLiveNetwork=true.'
    };
  }

  const request = requestResult.request;
  const rawBody = JSON.stringify(request.body);
  const liveHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(rawBody, 'utf8')
  };

  try {
    const fetchImpl = typeof opts.fetchImpl === 'function'
      ? opts.fetchImpl
      : (typeof global.fetch === 'function' ? global.fetch.bind(global) : null);
    const transportResult = fetchImpl
      ? await httpRequestWithFetch(request.url, liveHeaders, rawBody, fetchImpl)
      : await httpRequestWithHttps(request.url, liveHeaders, rawBody);

    const parsed = safeParseJson(transportResult.bodyText);
    const statusCode = transportResult.statusCode;
    const ok = !!statusCode && statusCode >= 200 && statusCode < 300 && !(parsed && parsed.error);
    const messageId = parsed && Array.isArray(parsed.messages) && parsed.messages[0]
      ? parsed.messages[0].id || null
      : null;

    if (!ok) {
      const metaError = resolveMetaError(statusCode, parsed);
      return {
        ok: false,
        provider,
        messageId,
        statusCode,
        errorType: metaError.errorType,
        errorMessage: metaError.errorMessage
      };
    }

    return {
      ok: true,
      provider,
      messageId,
      statusCode,
      errorType: null,
      errorMessage: null
    };
  } catch (error) {
    return {
      ok: false,
      provider,
      messageId: null,
      statusCode: null,
      errorType: 'network_error',
      errorMessage: error && error.message ? error.message : 'Meta API request failed.'
    };
  }
}

module.exports = {
  META_PROVIDER,
  GRAPH_API_VERSION,
  normalizeMetaWhatsAppTo,
  buildMetaOutboundRequest,
  validateMetaConfig,
  sendMetaTextMessageLive
};
