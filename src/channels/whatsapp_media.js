'use strict';

const https = require('https');

const mediaStore = require('../modules/media_store');
const { GRAPH_API_VERSION } = require('../providers/meta_whatsapp_adapter');
const userIds = require('../core/user_ids');

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function getMediaDownloadMode(opts) {
  const o = opts || {};
  const explicit = String(o.mediaDownloadMode || '').trim().toLowerCase();
  if (explicit === 'mock') return 'mock';
  if (explicit === 'meta' || explicit === 'live' || explicit === 'meta_live' || explicit === 'meta/live') return 'meta_live';
  if (explicit === 'disabled') return 'disabled';

  const envMode = String(process.env.VERA_MEDIA_DOWNLOAD_MODE || '').trim().toLowerCase();
  if (envMode === 'mock') return 'mock';
  if (envMode === 'meta' || envMode === 'live' || envMode === 'meta_live' || envMode === 'meta/live') return 'meta_live';

  return 'disabled';
}

function normalizeMediaRef(mediaRef) {
  const src = mediaRef && typeof mediaRef === 'object' ? mediaRef : {};
  const providerHints = src.providerHints && typeof src.providerHints === 'object'
    ? JSON.parse(JSON.stringify(src.providerHints))
    : {};
  const providerHintsMessageType = providerHints.messageType || providerHints.mediaType || null;
  const normalizedMimeType = mediaStore.normalizeMimeType(src.mimeType || src.mime_type || null) || null;
  const inferredMessageType = normalizedMimeType && /^audio\//.test(normalizedMimeType) ? 'audio' : 'image';

  return {
    mediaId: src.mediaId || src.id || null,
    mimeType: normalizedMimeType,
    sha256: src.sha256 || null,
    fileSize: src.fileSize || src.file_size || null,
    providerUserId: src.providerUserId || src.from || null,
    sourceMessageId: src.sourceMessageId || src.messageId || null,
    photoAttemptId: src.photoAttemptId || null,
    provider: src.provider || providerHints.provider || 'whatsapp',
    messageType: src.messageType || providerHintsMessageType || inferredMessageType,
    providerHints
  };
}

function validateWhatsAppMediaRef(mediaRef) {
  const ref = normalizeMediaRef(mediaRef);
  const errors = [];
  if (!ref.mediaId) errors.push('missing_mediaId');
  if (!ref.mimeType) errors.push('missing_mimeType');
  if (ref.mimeType && !mediaStore.ALLOWED_MIME_TYPES.includes(ref.mimeType)) {
    errors.push(`unsupported_mimeType: ${ref.mimeType}`);
  }
  return { ok: errors.length === 0, errors, ref };
}

function getMaxBytes(opts) {
  const o = opts || {};
  const raw = o.maxBytes != null ? o.maxBytes : process.env.VERA_MEDIA_MAX_BYTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return mediaStore.DEFAULT_MAX_BYTES;
  return Math.min(Math.round(parsed), mediaStore.DEFAULT_MAX_BYTES);
}

function resolveMediaUserId(options) {
  const o = options || {};
  const validation = userIds.validateUserId(o.userId);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.reason === 'invalid_type' ? 'userId_required' : 'unsafe_userId',
      reason: validation.reason,
      userId: null
    };
  }
  return { ok: true, userId: validation.userId };
}

function downloadWhatsAppMediaMock(mediaRef, options) {
  const o = options || {};
  const rootDir = o.rootDir;
  const userIdResolution = resolveMediaUserId(o);

  if (!rootDir) {
    return {
      ok: false,
      mode: 'mock',
      error: 'rootDir_required_for_mock_download',
      mediaArtifact: null
    };
  }
  if (!userIdResolution.ok) {
    return {
      ok: false,
      mode: 'mock',
      error: userIdResolution.error,
      reason: userIdResolution.reason,
      mediaArtifact: null
    };
  }

  const validation = validateWhatsAppMediaRef(mediaRef);
  if (!validation.ok) {
    return {
      ok: false,
      mode: 'mock',
      error: 'invalid_media_ref',
      errors: validation.errors,
      mediaArtifact: null
    };
  }

  const ref = validation.ref;
  const artifact = mediaStore.storeMockMediaArtifact(rootDir, userIdResolution.userId, ref, {
    provider: ref.provider,
    providerUserId: ref.providerUserId || o.providerUserId || null,
    sourceMessageId: ref.sourceMessageId || o.sourceMessageId || null,
    photoAttemptId: ref.photoAttemptId || o.photoAttemptId || null,
    messageType: ref.messageType,
    sizeBytes: 1024,
    maxBytes: getMaxBytes(o)
  });

  if (!artifact.ok) {
    return {
      ok: false,
      mode: 'mock',
      error: 'media_store_rejected',
      errors: artifact.errors,
      mediaArtifact: null
    };
  }

  return {
    ok: true,
    mode: 'mock',
    mediaArtifact: {
      mediaItemId: artifact.mediaItemId,
      localPath: artifact.localPath,
      mimeType: artifact.mimeType,
      sizeBytes: artifact.sizeBytes,
      expiresAt: artifact.expiresAt,
      status: artifact.status,
      sourceMessageId: artifact.sourceMessageId || null,
      mediaId: artifact.mediaId || null,
      photoAttemptId: artifact.photoAttemptId || null
    }
  };
}

function validateLiveMediaDownloadConfig(options) {
  const o = options || {};
  const mode = getMediaDownloadMode(o);
  const userIdResolution = resolveMediaUserId(o);
  const accessToken = o.metaAccessToken || process.env.META_ACCESS_TOKEN || '';
  const allowLiveNetwork = isExplicitTrue(
    o.allowLiveNetwork != null
      ? o.allowLiveNetwork
      : o.metaAllowLiveNetwork != null
        ? o.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK
  );
  const rootDirPresent = !!o.rootDir;
  const userIdPresent = userIdResolution.ok;
  const missingFields = [];
  const warnings = [];

  if (!rootDirPresent) missingFields.push('rootDir');
  if (!userIdPresent) missingFields.push('userId');
  if (!accessToken) missingFields.push('META_ACCESS_TOKEN');
  if (!allowLiveNetwork) missingFields.push('VERA_META_ALLOW_LIVE_NETWORK');

  if (mode !== 'meta_live') warnings.push('VERA_MEDIA_DOWNLOAD_MODE is not meta/live.');
  if (!accessToken) warnings.push('META_ACCESS_TOKEN missing.');
  if (!allowLiveNetwork) warnings.push('VERA_META_ALLOW_LIVE_NETWORK is not true.');
  if (!userIdPresent && userIdResolution.reason) warnings.push(`userId rejected: ${userIdResolution.reason}.`);

  return {
    provider: 'meta_whatsapp',
    mode,
    liveReady: mode === 'meta_live' && missingFields.length === 0,
    allowLiveNetwork,
    userId: userIdResolution.userId,
    missingFields,
    warnings,
    env: {
      VERA_MEDIA_DOWNLOAD_MODE: mode,
      META_ACCESS_TOKEN: accessToken ? '[SET]' : '[MISSING]',
      VERA_META_ALLOW_LIVE_NETWORK: allowLiveNetwork ? 'true' : 'false',
      rootDirPresent: rootDirPresent ? 'true' : 'false',
      userIdPresent: userIdPresent ? 'true' : 'false'
    }
  };
}

async function httpGet(url, headers, options) {
  const fetchImpl = options && typeof options.fetchImpl === 'function'
    ? options.fetchImpl
    : (typeof global.fetch === 'function' ? global.fetch.bind(global) : null);

  if (fetchImpl) {
    const response = await fetchImpl(url, { method: 'GET', headers });
    const arrayBuffer = await response.arrayBuffer();
    return {
      ok: response.ok,
      statusCode: response.status,
      headers: {
        contentType: response.headers.get('content-type') || null,
        contentLength: response.headers.get('content-length') || null
      },
      body: Buffer.from(arrayBuffer)
    };
  }

  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          ok: !!res.statusCode && res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode || null,
          headers: {
            contentType: res.headers['content-type'] || null,
            contentLength: res.headers['content-length'] || null
          },
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchMetaMediaMetadata(ref, options) {
  const o = options || {};
  const accessToken = o.metaAccessToken || process.env.META_ACCESS_TOKEN || '';
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(String(ref.mediaId))}`;
  const response = await httpGet(url, { Authorization: `Bearer ${accessToken}` }, o);
  if (!response.ok) {
    return {
      ok: false,
      error: response.statusCode ? `meta_media_metadata_http_${response.statusCode}` : 'meta_media_metadata_failed',
      metadata: null
    };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(response.body.toString('utf8'));
  } catch (_) {
    return {
      ok: false,
      error: 'meta_media_metadata_invalid_json',
      metadata: null
    };
  }

  return {
    ok: true,
    error: null,
    metadata: {
      downloadUrl: parsed && parsed.url || null,
      mimeType: mediaStore.normalizeMimeType(parsed && parsed.mime_type || ref.mimeType || null) || null,
      fileSize: parsed && parsed.file_size != null ? Number(parsed.file_size) : null,
      sha256: parsed && parsed.sha256 || ref.sha256 || null
    }
  };
}

async function downloadMetaMediaBinary(downloadUrl, options) {
  const o = options || {};
  const accessToken = o.metaAccessToken || process.env.META_ACCESS_TOKEN || '';
  const response = await httpGet(downloadUrl, { Authorization: `Bearer ${accessToken}` }, o);
  if (!response.ok) {
    return {
      ok: false,
      error: response.statusCode ? `meta_media_download_http_${response.statusCode}` : 'meta_media_download_failed',
      buffer: null,
      headers: response.headers
    };
  }

  return {
    ok: true,
    error: null,
    buffer: response.body,
    headers: response.headers
  };
}

async function downloadWhatsAppMediaLiveAsync(mediaRef, options) {
  const o = options || {};
  const config = validateLiveMediaDownloadConfig(o);
  const validation = validateWhatsAppMediaRef(mediaRef);

  if (!validation.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: 'invalid_media_ref',
      errors: validation.errors,
      mediaArtifact: null
    };
  }

  if (!config.liveReady) {
    return {
      ok: false,
      mode: 'meta_live',
      error: config.allowLiveNetwork ? 'live_media_config_missing' : 'live_network_not_allowed',
      missingFields: config.missingFields,
      mediaArtifact: null
    };
  }

  const ref = validation.ref;
  const metadataResult = await fetchMetaMediaMetadata(ref, o);
  if (!metadataResult.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: metadataResult.error,
      mediaArtifact: null
    };
  }

  const metadata = metadataResult.metadata || {};
  const resolvedMimeType = mediaStore.normalizeMimeType(metadata.mimeType || ref.mimeType) || null;
  const declaredSize = metadata.fileSize;
  const constraints = mediaStore.validateMediaConstraints(
    resolvedMimeType,
    declaredSize == null ? undefined : declaredSize,
    { maxBytes: getMaxBytes(o) }
  );
  if (!constraints.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: 'meta_media_constraints_failed',
      errors: constraints.errors,
      mediaArtifact: null
    };
  }

  if (!metadata.downloadUrl) {
    return {
      ok: false,
      mode: 'meta_live',
      error: 'meta_media_download_url_missing',
      mediaArtifact: null
    };
  }

  const binaryResult = await downloadMetaMediaBinary(metadata.downloadUrl, o);
  if (!binaryResult.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: binaryResult.error,
      mediaArtifact: null
    };
  }

  const headerMimeType = binaryResult.headers && binaryResult.headers.contentType
    ? mediaStore.normalizeMimeType(binaryResult.headers.contentType)
    : null;
  const finalMimeType = headerMimeType && mediaStore.ALLOWED_MIME_TYPES.includes(headerMimeType)
    ? headerMimeType
    : resolvedMimeType;
  const finalConstraints = mediaStore.validateMediaConstraints(finalMimeType, binaryResult.buffer.length, {
    maxBytes: getMaxBytes(o)
  });
  if (!finalConstraints.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: 'downloaded_media_constraints_failed',
      errors: finalConstraints.errors,
      mediaArtifact: null
    };
  }

  const stored = mediaStore.storeDownloadedMediaArtifact(o.rootDir, config.userId, Object.assign({}, ref, {
    mimeType: finalMimeType,
    sha256: metadata.sha256 || ref.sha256 || null
  }), binaryResult.buffer, {
    provider: ref.provider || 'whatsapp',
    providerUserId: ref.providerUserId || o.providerUserId || null,
    sourceMessageId: ref.sourceMessageId || o.sourceMessageId || null,
    photoAttemptId: ref.photoAttemptId || o.photoAttemptId || null,
    messageType: ref.messageType,
    mimeType: finalMimeType,
    sha256: metadata.sha256 || ref.sha256 || null,
    maxBytes: getMaxBytes(o),
    notes: 'meta_live_media_download'
  });

  if (!stored.ok) {
    return {
      ok: false,
      mode: 'meta_live',
      error: 'media_store_rejected',
      errors: stored.errors,
      mediaArtifact: null
    };
  }

  return {
    ok: true,
    mode: 'meta_live',
    mediaArtifact: {
      mediaItemId: stored.mediaItemId,
      localPath: stored.localPath,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      expiresAt: stored.expiresAt,
      status: stored.status,
      sourceMessageId: stored.sourceMessageId || null,
      mediaId: stored.mediaId || null,
      photoAttemptId: stored.photoAttemptId || null
    }
  };
}

function downloadWhatsAppMediaLive(mediaRef, options) {
  const config = validateLiveMediaDownloadConfig(options);
  const validation = validateWhatsAppMediaRef(mediaRef);
  return {
    ok: false,
    mode: 'meta_live',
    error: validation.ok ? 'live_download_requires_async_call' : 'invalid_media_ref',
    errors: validation.ok ? undefined : validation.errors,
    missingFields: config.liveReady ? [] : config.missingFields,
    mediaArtifact: null
  };
}

function downloadWhatsAppMedia(mediaRef, options) {
  const mode = getMediaDownloadMode(options);

  if (mode === 'mock') return downloadWhatsAppMediaMock(mediaRef, options);
  if (mode === 'meta_live') return downloadWhatsAppMediaLive(mediaRef, options);

  return {
    ok: false,
    mode: 'disabled',
    error: 'media_download_disabled',
    mediaArtifact: null,
    note: 'Set VERA_MEDIA_DOWNLOAD_MODE=mock for local tests or meta/live for controlled live preparation.'
  };
}

async function downloadWhatsAppMediaAsync(mediaRef, options) {
  const mode = getMediaDownloadMode(options);

  if (mode === 'mock') return downloadWhatsAppMediaMock(mediaRef, options);
  if (mode === 'meta_live') return downloadWhatsAppMediaLiveAsync(mediaRef, options);

  return {
    ok: false,
    mode: 'disabled',
    error: 'media_download_disabled',
    mediaArtifact: null,
    note: 'Set VERA_MEDIA_DOWNLOAD_MODE=mock for local tests or meta/live for controlled live preparation.'
  };
}

module.exports = {
  normalizeMediaRef,
  validateWhatsAppMediaRef,
  downloadWhatsAppMedia,
  downloadWhatsAppMediaAsync,
  downloadWhatsAppMediaMock,
  downloadWhatsAppMediaLive,
  downloadWhatsAppMediaLiveAsync,
  getMediaDownloadMode,
  validateLiveMediaDownloadConfig
};
