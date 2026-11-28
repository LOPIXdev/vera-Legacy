'use strict';

// Media store module — VERA Step 3E.
//
// Manages safe local temporary storage for media artifacts.
// Media is never stored permanently. Manifest tracks artifacts with expiry.
// Real binary content is never printed or stored in JSON.
//
// Storage layout:
//   users/<userId>/media/tmp/   — temporary media files (placeholder bytes only)
//   users/<userId>/media/manifest.json — artifact manifest
//
// Rules:
//   - All file names are generated internally — never trust provider names.
//   - localPath stored in manifest is relative to rootDir.
//   - No binary content in JSON.
//   - No API tokens stored.
//   - Default expiry: 24 hours.
//   - Max file size: 8 MB.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ds = require('../core/datastore');

const DEFAULT_EXPIRY_HOURS = 24;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024; // 8 MB

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac'
]);

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac'
};

function normalizeMimeType(mimeType) {
  const raw = String(mimeType || '').trim().toLowerCase();
  if (!raw) return '';
  return raw.split(';')[0].trim();
}

// ── Path helpers ─────────────────────────────────────────────────────────────

function mediaTmpDir(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'media', 'tmp');
}

function mediaManifestPath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'media', 'manifest.json');
}

function relativeLocalPath(rootDir, absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

// ── Safe file name generation ─────────────────────────────────────────────────

function generateMediaItemId() {
  return 'media_' + crypto.randomBytes(8).toString('hex');
}

function safeFileName(mediaItemId, mimeType) {
  const ext = MIME_TO_EXT[normalizeMimeType(mimeType)] || '.bin';
  // Only alphanumeric + underscore in name — no user-supplied content
  return mediaItemId.replace(/[^a-z0-9_]/g, '_') + ext;
}

// ── Directory bootstrap ───────────────────────────────────────────────────────

function ensureMediaDirs(rootDir, userId) {
  const tmpDir = mediaTmpDir(rootDir, userId);
  fs.mkdirSync(tmpDir, { recursive: true });
  const manifestFp = mediaManifestPath(rootDir, userId);
  if (!fs.existsSync(manifestFp)) {
    writeManifestAtomic(manifestFp, { items: [] });
  }
  return { tmpDir, manifestFp };
}

// ── Manifest read/write ───────────────────────────────────────────────────────

function writeManifestAtomic(manifestFp, data) {
  const tmp = manifestFp + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, manifestFp);
}

function getMediaManifest(rootDir, userId) {
  ensureMediaDirs(rootDir, userId);
  const manifestFp = mediaManifestPath(rootDir, userId);
  try {
    const raw = fs.readFileSync(manifestFp, 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.items)) data.items = [];
    return data;
  } catch (_) {
    return { items: [] };
  }
}

function saveManifest(rootDir, userId, data) {
  const manifestFp = mediaManifestPath(rootDir, userId);
  writeManifestAtomic(manifestFp, data);
}

function cloneArtifactRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    mediaItemId: record.mediaItemId || null,
    userId: record.userId || null,
    provider: record.provider || null,
    providerUserId: record.providerUserId || null,
    sourceMessageId: record.sourceMessageId || null,
    mediaId: record.mediaId || null,
    photoAttemptId: record.photoAttemptId || null,
    messageType: record.messageType || null,
    mimeType: normalizeMimeType(record.mimeType || null) || null,
    sha256: record.sha256 || null,
    localPath: record.localPath || null,
    sizeBytes: Number.isFinite(record.sizeBytes) ? record.sizeBytes : null,
    status: record.status || null,
    createdAt: record.createdAt || null,
    expiresAt: record.expiresAt || null,
    deletedAt: record.deletedAt || null,
    notes: record.notes || ''
  };
}

// ── Validation ────────────────────────────────────────────────────────────────

function validateMediaConstraints(mimeType, sizeBytes, opts) {
  const o = opts || {};
  const maxBytes = o.maxBytes != null ? o.maxBytes : DEFAULT_MAX_BYTES;
  const errors = [];
  const normalizedMimeType = normalizeMimeType(mimeType);

  if (!normalizedMimeType || !ALLOWED_MIME_TYPES.has(normalizedMimeType)) {
    errors.push(`unsupported_mime_type: ${mimeType}`);
  }
  if (typeof sizeBytes === 'number' && sizeBytes > maxBytes) {
    errors.push(`file_too_large: ${sizeBytes} > ${maxBytes}`);
  }
  if (typeof sizeBytes === 'number' && sizeBytes < 0) {
    errors.push('negative_size');
  }

  return { ok: errors.length === 0, errors };
}

// ── Safe path check ───────────────────────────────────────────────────────────

function isSafeRelativePath(relPath) {
  if (!relPath || typeof relPath !== 'string') return false;
  // Reject absolute paths, path traversal, null bytes
  if (path.isAbsolute(relPath)) return false;
  if (relPath.includes('..')) return false;
  if (relPath.includes('\0')) return false;
  if (/[<>:"|?*]/.test(relPath)) return false;
  return true;
}

function findManifestItemIndex(items, artifact) {
  const list = Array.isArray(items) ? items : [];
  const src = artifact && typeof artifact === 'object' ? artifact : {};
  if (src.mediaItemId) {
    const byId = list.findIndex(item => item && item.mediaItemId === src.mediaItemId);
    if (byId >= 0) return byId;
  }
  if (src.localPath) {
    return list.findIndex(item => item && item.localPath === src.localPath);
  }
  return -1;
}

function markItemDeletedInManifest(item, nowIso) {
  if (!item || typeof item !== 'object') return false;
  if (item.status === 'deleted' && item.deletedAt) return false;
  item.status = 'deleted';
  item.deletedAt = nowIso || new Date().toISOString();
  return true;
}

// ── Mock media file writing ───────────────────────────────────────────────────

// Writes a small safe placeholder file (not real binary, not base64).
// Content is a deterministic ASCII placeholder — never real image/audio bytes.
function saveMockMediaFile(rootDir, userId, mediaItemId, mimeType) {
  ensureMediaDirs(rootDir, userId);
  const tmpDir = mediaTmpDir(rootDir, userId);
  const fileName = safeFileName(mediaItemId, mimeType);
  const absPath = path.join(tmpDir, fileName);

  // Safe placeholder content — ASCII only, no real media bytes
  const placeholder = `VERA_MOCK_MEDIA|id=${mediaItemId}|mime=${mimeType}|mock=true\n`;
  fs.writeFileSync(absPath, placeholder, 'utf8');

  return {
    absPath,
    localPath: relativeLocalPath(rootDir, absPath),
    sizeBytes: Buffer.byteLength(placeholder, 'utf8'),
    fileName
  };
}

function saveMediaBufferFile(rootDir, userId, mediaItemId, mimeType, buffer) {
  ensureMediaDirs(rootDir, userId);
  const tmpDir = mediaTmpDir(rootDir, userId);
  const fileName = safeFileName(mediaItemId, mimeType);
  const absPath = path.join(tmpDir, fileName);
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');

  fs.writeFileSync(absPath, bytes);

  return {
    absPath,
    localPath: relativeLocalPath(rootDir, absPath),
    sizeBytes: bytes.length,
    fileName
  };
}

// ── Manifest operations ───────────────────────────────────────────────────────

function registerMediaItem(rootDir, userId, fields) {
  const f = fields && typeof fields === 'object' ? fields : {};
  const now = new Date();
  const expiresAt = f.expiresAt
    || new Date(now.getTime() + DEFAULT_EXPIRY_HOURS * 60 * 60 * 1000).toISOString();

  const item = {
    mediaItemId: f.mediaItemId || generateMediaItemId(),
    userId,
    provider: f.provider || 'whatsapp',
    providerUserId: f.providerUserId || null,
    sourceMessageId: f.sourceMessageId || null,
    mediaId: f.mediaId || null,
    photoAttemptId: f.photoAttemptId || null,
    messageType: f.messageType || 'image',
    mimeType: normalizeMimeType(f.mimeType || 'image/jpeg') || 'image/jpeg',
    sha256: f.sha256 || 'mock',
    localPath: f.localPath || null,
    sizeBytes: f.sizeBytes != null ? f.sizeBytes : 0,
    status: 'stored',
    createdAt: now.toISOString(),
    expiresAt,
    deletedAt: null,
    notes: f.notes || ''
  };

  const manifest = getMediaManifest(rootDir, userId);
  manifest.items.push(item);
  saveManifest(rootDir, userId, manifest);
  return item;
}

function markMediaDeleted(rootDir, userId, mediaItemId, opts) {
  const o = opts || {};
  const manifest = getMediaManifest(rootDir, userId);
  const item = manifest.items.find(i => i.mediaItemId === mediaItemId);
  if (!item) return null;

  markItemDeletedInManifest(item, o.now || new Date().toISOString());

  const shouldDeleteFile = o.deletePhysicalFile !== false;
  if (shouldDeleteFile && item.localPath && isSafeRelativePath(item.localPath)) {
    const absPath = path.join(rootDir, item.localPath.split('/').join(path.sep));
    try {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    } catch (_) {
      // Best effort deletion
    }
  }

  saveManifest(rootDir, userId, manifest);
  return item;
}

// Marks expired media as deleted and removes their files.
// opts.now can be an ISO string for deterministic testing.
function cleanupExpiredMedia(rootDir, userId, opts) {
  const o = opts || {};
  const now = o.now ? new Date(o.now).getTime() : Date.now();
  const manifest = getMediaManifest(rootDir, userId);
  let count = 0;

  for (const item of manifest.items) {
    if (item.status === 'stored' && item.expiresAt) {
      const exp = new Date(item.expiresAt).getTime();
      if (now >= exp) {
        markItemDeletedInManifest(item, new Date(now).toISOString());

        if (item.localPath && isSafeRelativePath(item.localPath)) {
          const absPath = path.join(rootDir, item.localPath.split('/').join(path.sep));
          try {
            if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
          } catch (_) {
            // Best effort
          }
        }
        count++;
      }
    }
  }

  saveManifest(rootDir, userId, manifest);
  return count;
}

// Resolves the absolute path for a media item given its relative localPath.
// Returns null if path is unsafe or not found.
function resolveLocalMediaPath(rootDir, localPath) {
  if (!isSafeRelativePath(localPath)) return null;
  const rootAbs = path.resolve(rootDir);
  const absPath = path.resolve(rootAbs, localPath.split('/').join(path.sep));
  if (absPath !== rootAbs && !absPath.startsWith(rootAbs + path.sep)) return null;
  return absPath;
}

function ensureUsableMediaArtifact(rootDir, userId, artifact, opts) {
  const o = opts || {};
  const nowMs = o.now ? new Date(o.now).getTime() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const manifest = getMediaManifest(rootDir, userId);
  const idx = findManifestItemIndex(manifest.items, artifact);
  const item = idx >= 0 ? manifest.items[idx] : null;
  let manifestChanged = false;

  if (!item) {
    return {
      ok: false,
      error: 'media_manifest_item_missing',
      mediaArtifact: cloneArtifactRecord(artifact),
      absolutePath: null,
      manifestChanged: false
    };
  }

  if (item.status !== 'stored') {
    return {
      ok: false,
      error: 'media_artifact_not_usable',
      mediaArtifact: cloneArtifactRecord(item),
      absolutePath: null,
      manifestChanged: false
    };
  }

  if (item.expiresAt) {
    const expiresAtMs = new Date(item.expiresAt).getTime();
    if (Number.isFinite(expiresAtMs) && nowMs >= expiresAtMs) {
      manifestChanged = markItemDeletedInManifest(item, nowIso) || manifestChanged;
      if (manifestChanged) saveManifest(rootDir, userId, manifest);
      return {
        ok: false,
        error: 'media_artifact_expired',
        mediaArtifact: cloneArtifactRecord(item),
        absolutePath: null,
        manifestChanged
      };
    }
  }

  if (!item.localPath) {
    manifestChanged = markItemDeletedInManifest(item, nowIso) || manifestChanged;
    if (manifestChanged) saveManifest(rootDir, userId, manifest);
    return {
      ok: false,
      error: 'media_local_path_missing',
      mediaArtifact: cloneArtifactRecord(item),
      absolutePath: null,
      manifestChanged
    };
  }

  const absolutePath = resolveLocalMediaPath(rootDir, item.localPath);
  if (!absolutePath) {
    manifestChanged = markItemDeletedInManifest(item, nowIso) || manifestChanged;
    if (manifestChanged) saveManifest(rootDir, userId, manifest);
    return {
      ok: false,
      error: 'media_local_path_unsafe',
      mediaArtifact: cloneArtifactRecord(item),
      absolutePath: null,
      manifestChanged
    };
  }

  try {
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile()) {
      manifestChanged = markItemDeletedInManifest(item, nowIso) || manifestChanged;
      if (manifestChanged) saveManifest(rootDir, userId, manifest);
      return {
        ok: false,
        error: 'media_artifact_not_file',
        mediaArtifact: cloneArtifactRecord(item),
        absolutePath: null,
        manifestChanged
      };
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      manifestChanged = markItemDeletedInManifest(item, nowIso) || manifestChanged;
      if (manifestChanged) saveManifest(rootDir, userId, manifest);
      return {
        ok: false,
        error: 'media_artifact_missing',
        mediaArtifact: cloneArtifactRecord(item),
        absolutePath: null,
        manifestChanged
      };
    }
    throw err;
  }

  return {
    ok: true,
    error: null,
    mediaArtifact: cloneArtifactRecord(item),
    absolutePath,
    manifestChanged: false
  };
}

// ── Convenience: full mock pipeline in one call ───────────────────────────────

// Validates constraints, writes mock file, registers in manifest, returns item.
function storeMockMediaArtifact(rootDir, userId, mediaRef, opts) {
  const o = opts || {};
  const ref = mediaRef && typeof mediaRef === 'object' ? mediaRef : {};
  const mimeType = normalizeMimeType(ref.mimeType || 'image/jpeg') || 'image/jpeg';
  const sizeBytes = o.sizeBytes != null ? o.sizeBytes : 1024;

  const validation = validateMediaConstraints(mimeType, sizeBytes, { maxBytes: o.maxBytes });
  if (!validation.ok) {
    return {
      ok: false,
      errors: validation.errors,
      mediaItemId: null,
      localPath: null
    };
  }

  const mediaItemId = generateMediaItemId();
  const { localPath, sizeBytes: actualBytes } = saveMockMediaFile(rootDir, userId, mediaItemId, mimeType);

  const item = registerMediaItem(rootDir, userId, {
    mediaItemId,
    provider: o.provider || ref.provider || 'whatsapp',
    providerUserId: o.providerUserId || ref.providerUserId || null,
    sourceMessageId: o.sourceMessageId || ref.sourceMessageId || null,
    mediaId: ref.mediaId || null,
    photoAttemptId: o.photoAttemptId || ref.photoAttemptId || null,
    messageType: o.messageType || 'image',
    mimeType,
    sha256: 'mock',
    localPath,
    sizeBytes: actualBytes,
    notes: 'mock_media_pipeline'
  });

  return { ok: true, errors: [], ...item };
}

function storeDownloadedMediaArtifact(rootDir, userId, mediaRef, buffer, opts) {
  const o = opts || {};
  const ref = mediaRef && typeof mediaRef === 'object' ? mediaRef : {};
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  const mimeType = normalizeMimeType(ref.mimeType || o.mimeType || 'image/jpeg') || 'image/jpeg';

  const validation = validateMediaConstraints(mimeType, bytes.length, { maxBytes: o.maxBytes });
  if (!validation.ok) {
    return {
      ok: false,
      errors: validation.errors,
      mediaItemId: null,
      localPath: null
    };
  }

  const mediaItemId = generateMediaItemId();
  const { localPath, sizeBytes } = saveMediaBufferFile(rootDir, userId, mediaItemId, mimeType, bytes);
  const sha256 = o.sha256 || crypto.createHash('sha256').update(bytes).digest('hex');

  const item = registerMediaItem(rootDir, userId, {
    mediaItemId,
    provider: o.provider || ref.provider || 'whatsapp',
    providerUserId: o.providerUserId || ref.providerUserId || null,
    sourceMessageId: o.sourceMessageId || ref.sourceMessageId || null,
    mediaId: ref.mediaId || null,
    photoAttemptId: o.photoAttemptId || ref.photoAttemptId || null,
    messageType: o.messageType || ref.messageType || 'image',
    mimeType,
    sha256,
    localPath,
    sizeBytes,
    notes: o.notes || 'live_media_pipeline'
  });

  return { ok: true, errors: [], ...item };
}

module.exports = {
  ALLOWED_MIME_TYPES: [...ALLOWED_MIME_TYPES],
  DEFAULT_MAX_BYTES,
  DEFAULT_EXPIRY_HOURS,
  normalizeMimeType,
  ensureMediaDirs,
  getMediaManifest,
  saveManifest,
  validateMediaConstraints,
  saveMockMediaFile,
  saveMediaBufferFile,
  registerMediaItem,
  markMediaDeleted,
  cleanupExpiredMedia,
  resolveLocalMediaPath,
  ensureUsableMediaArtifact,
  storeMockMediaArtifact,
  storeDownloadedMediaArtifact,
  generateMediaItemId,
  isSafeRelativePath
};
