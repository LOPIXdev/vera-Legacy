'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ds = require('../core/datastore');

const SCHEMA_VERSION = 1;
const DEFAULT_DEDUP_MODE = 'enforce';
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_STALE_PROCESSING_MS = 5 * 60 * 1000;

function normalizeIsoNow(now) {
  if (!now) return new Date().toISOString();
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return new Date().toISOString();
  return date.toISOString();
}

function isoPlusMs(iso, ms) {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}

function sanitizeSegment(value, fallback) {
  const normalized = String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  return normalized || fallback;
}

function hashOpaqueValue(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function resolveDedupMode(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const raw = opts.dedupMode != null
    ? opts.dedupMode
    : process.env.VERA_PROVIDER_DELIVERY_DEDUP_MODE;
  const normalized = String(raw || '').trim().toLowerCase();
  if (normalized === 'off') return 'off';
  return DEFAULT_DEDUP_MODE;
}

function shouldBypassClaim(input, options) {
  const src = input && typeof input === 'object' ? input : {};
  if (resolveDedupMode(options) === 'off') return 'dedup_mode_off';
  if (!src.provider) return 'provider_missing';
  if (!(src.providerUserId || src.channelIdentity)) return 'provider_user_missing';
  if (!(src.messageId || src.sourceMessageId)) return 'message_id_missing';
  return null;
}

function buildDeliveryContext(input) {
  const src = input && typeof input === 'object' ? input : {};
  const provider = sanitizeSegment(src.provider, 'unknown_provider');
  const route = sanitizeSegment(src.route || src.source || 'process_message', 'process_message');
  const messageType = sanitizeSegment(src.messageType || 'text', 'text');
  const providerUserHash = hashOpaqueValue(src.providerUserId || src.channelIdentity || '');
  const messageIdHash = hashOpaqueValue(src.messageId || src.sourceMessageId || '');
  const deliveryKeyHash = hashOpaqueValue(
    `v1|${provider}|${route}|${messageType}|${providerUserHash}|${messageIdHash}`
  );
  return {
    provider,
    route,
    messageType,
    providerUserHash,
    messageIdHash,
    deliveryKeyHash
  };
}

function providerShardDir(rootDir, deliveryContext) {
  return path.join(
    rootDir,
    'runtime',
    'idempotency',
    'provider_delivery',
    deliveryContext.provider,
    deliveryContext.providerUserHash
  );
}

function recordPath(rootDir, deliveryContext) {
  return path.join(providerShardDir(rootDir, deliveryContext), `${deliveryContext.deliveryKeyHash}.json`);
}

function readRecord(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('record is not an object');
    }
    return parsed;
  } catch (err) {
    throw new Error(`provider_delivery_ledger: failed to read ${filePath}: ${err.message}`);
  }
}

function isExpired(record, nowIso) {
  if (!record || !record.expiresAt) return false;
  return new Date(record.expiresAt).getTime() <= new Date(nowIso).getTime();
}

function isStaleProcessing(record, nowIso, staleProcessingMs) {
  if (!record || record.status !== 'processing' || !record.lastSeenAt) return false;
  const ageMs = new Date(nowIso).getTime() - new Date(record.lastSeenAt).getTime();
  return Number.isFinite(ageMs) && ageMs >= staleProcessingMs;
}

function pruneExpiredShardEntries(shardDir, nowIso) {
  try {
    if (!fs.existsSync(shardDir)) return;
    const entries = fs.readdirSync(shardDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const filePath = path.join(shardDir, entry.name);
      const parsed = readRecord(filePath);
      if (isExpired(parsed, nowIso)) {
        try {
          fs.unlinkSync(filePath);
        } catch (err) {
          throw new Error(`provider_delivery_ledger: failed to prune ${filePath}: ${err.message}`);
        }
      }
    }
  } catch (err) {
    throw new Error(`provider_delivery_ledger: prune failed for ${shardDir}: ${err.message}`);
  }
}

function createProcessingRecord(deliveryContext, nowIso, retentionMs) {
  return {
    schemaVersion: SCHEMA_VERSION,
    provider: deliveryContext.provider,
    route: deliveryContext.route,
    messageType: deliveryContext.messageType,
    providerUserHash: deliveryContext.providerUserHash,
    messageIdHash: deliveryContext.messageIdHash,
    deliveryKeyHash: deliveryContext.deliveryKeyHash,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    expiresAt: isoPlusMs(nowIso, retentionMs),
    status: 'processing',
    canonicalEffect: 'unknown',
    duplicateCount: 0,
    pendingId: null,
    mealId: null,
    outboxId: null
  };
}

function updateDuplicateRecord(filePath, record, nowIso, retentionMs, staleProcessingMs) {
  const next = Object.assign({}, record, {
    lastSeenAt: nowIso,
    expiresAt: isoPlusMs(nowIso, retentionMs),
    duplicateCount: Number.isFinite(record.duplicateCount) ? record.duplicateCount + 1 : 1
  });
  if (isStaleProcessing(record, nowIso, staleProcessingMs)) {
    next.status = 'stale_processing';
  }
  ds.writeJsonAtomic(filePath, next);
  return next;
}

function claimDelivery(rootDir, input, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const bypassReason = shouldBypassClaim(input, opts);
  if (bypassReason) {
    return {
      ok: true,
      bypassed: true,
      bypassReason
    };
  }

  const nowIso = normalizeIsoNow(opts.now);
  const retentionMs = Number.isFinite(Number(opts.retentionMs)) ? Number(opts.retentionMs) : DEFAULT_RETENTION_MS;
  const staleProcessingMs = Number.isFinite(Number(opts.staleProcessingMs))
    ? Number(opts.staleProcessingMs)
    : DEFAULT_STALE_PROCESSING_MS;
  const deliveryContext = buildDeliveryContext(input);
  const shardDir = providerShardDir(rootDir, deliveryContext);
  const filePath = recordPath(rootDir, deliveryContext);

  pruneExpiredShardEntries(shardDir, nowIso);
  ds.ensureDir(shardDir);

  const initialRecord = createProcessingRecord(deliveryContext, nowIso, retentionMs);
  try {
    const fd = fs.openSync(filePath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(initialRecord, null, 2) + '\n', 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    return {
      ok: true,
      bypassed: false,
      duplicate: false,
      filePath,
      record: initialRecord,
      deliveryContext
    };
  } catch (err) {
    if (err && err.code !== 'EEXIST') {
      throw new Error(`provider_delivery_ledger: failed to claim ${filePath}: ${err.message}`);
    }
  }

  const existingRecord = readRecord(filePath);
  if (isExpired(existingRecord, nowIso)) {
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      throw new Error(`provider_delivery_ledger: failed to clear expired record ${filePath}: ${err.message}`);
    }
    return claimDelivery(rootDir, input, opts);
  }

  const updatedRecord = updateDuplicateRecord(
    filePath,
    existingRecord,
    nowIso,
    retentionMs,
    staleProcessingMs
  );
  return {
    ok: true,
    bypassed: false,
    duplicate: true,
    filePath,
    record: updatedRecord,
    deliveryContext
  };
}

function finalizeDelivery(rootDir, claim, outcome, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const claimed = claim && typeof claim === 'object' ? claim : {};
  if (claimed.bypassed || claimed.duplicate || !claimed.filePath) {
    return claimed.record || null;
  }

  const nowIso = normalizeIsoNow(opts.now);
  const retentionMs = Number.isFinite(Number(opts.retentionMs)) ? Number(opts.retentionMs) : DEFAULT_RETENTION_MS;
  const existing = readRecord(claimed.filePath);
  const nextOutcome = outcome && typeof outcome === 'object' ? outcome : {};
  const next = Object.assign({}, existing, {
    lastSeenAt: nowIso,
    expiresAt: isoPlusMs(nowIso, retentionMs),
    status: nextOutcome.status || (nextOutcome.ok === false ? 'failed' : 'processed'),
    canonicalEffect: nextOutcome.canonicalEffect || existing.canonicalEffect || 'unknown'
  });

  if (Object.prototype.hasOwnProperty.call(nextOutcome, 'pendingId')) next.pendingId = nextOutcome.pendingId || null;
  if (Object.prototype.hasOwnProperty.call(nextOutcome, 'mealId')) next.mealId = nextOutcome.mealId || null;
  if (Object.prototype.hasOwnProperty.call(nextOutcome, 'outboxId')) next.outboxId = nextOutcome.outboxId || null;

  ds.writeJsonAtomic(claimed.filePath, next);
  return next;
}

module.exports = {
  SCHEMA_VERSION,
  DEFAULT_DEDUP_MODE,
  DEFAULT_RETENTION_MS,
  DEFAULT_STALE_PROCESSING_MS,
  resolveDedupMode,
  hashOpaqueValue,
  buildDeliveryContext,
  providerShardDir,
  recordPath,
  claimDelivery,
  finalizeDelivery
};
