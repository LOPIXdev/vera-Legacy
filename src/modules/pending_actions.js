'use strict';

// Pending actions module — temporary confirmation state for VERA V0.1.
//
// Canonical user data is NEVER written here.  This module only manages
// the per-user pending_actions.json file which holds transient confirmation
// state (e.g. a photo meal estimate awaiting user confirmation).
//
// Rules:
//   - Atomic writes via datastore.writeJsonAtomic.
//   - Default expiry is 2 hours from creation.
//   - Confirmation acts on the latest active pending action of the given type
//     unless an explicit pendingId is supplied.
//   - If no active pending action exists, confirm/cancel are no-ops.
//   - Expired actions are cleaned up lazily on every read.

const path = require('path');
const crypto = require('crypto');
const ds = require('../core/datastore');
const providerDeliveryLedger = require('./provider_delivery_ledger');

const DEFAULT_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours

function pendingFilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'pending_actions.json');
}

function newPendingId() {
  return 'pending_' + crypto.randomBytes(6).toString('hex');
}

function loadRaw(rootDir, userId) {
  const fp = pendingFilePath(rootDir, userId);
  const r = ds.readJsonSafe(fp, { pending: [] });
  if (!r.ok) throw new Error(`pending_actions: failed to read ${fp}: ${r.error}`);
  const data = r.data;
  if (!Array.isArray(data.pending)) data.pending = [];
  return data;
}

function saveRaw(rootDir, userId, data) {
  const fp = pendingFilePath(rootDir, userId);
  ds.writeJsonAtomic(fp, data);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeNowMs(now) {
  if (!now) return Date.now();
  const ts = new Date(now).getTime();
  return Number.isFinite(ts) ? ts : Date.now();
}

function isExpired(action, now) {
  if (!action.expiresAt) return false;
  const exp = new Date(action.expiresAt).getTime();
  return (now || Date.now()) >= exp;
}

function isActive(action, now) {
  return action.status === 'awaiting_confirmation' && !isExpired(action, now);
}

function refreshCorrelationMetadata(action) {
  if (!action || typeof action !== 'object') return action;
  const estimate = action.estimate && typeof action.estimate === 'object' ? action.estimate : null;
  const rawMediaRef = action.raw && action.raw.mediaRef && typeof action.raw.mediaRef === 'object'
    ? action.raw.mediaRef
    : null;
  if (action.sourceMessageId == null && estimate && estimate.sourceMessageId != null) action.sourceMessageId = estimate.sourceMessageId;
  if (action.sourceMessageId == null && rawMediaRef && rawMediaRef.sourceMessageId != null) action.sourceMessageId = rawMediaRef.sourceMessageId;
  if (action.mediaId == null && estimate && estimate.mediaId != null) action.mediaId = estimate.mediaId;
  if (action.mediaId == null && rawMediaRef && rawMediaRef.mediaId != null) action.mediaId = rawMediaRef.mediaId;
  if (action.mediaItemId == null && estimate && estimate.mediaItemId != null) action.mediaItemId = estimate.mediaItemId;
  if (action.photoAttemptId == null && estimate && estimate.photoAttemptId != null) action.photoAttemptId = estimate.photoAttemptId;

  action.correlation = {
    sourceMessageId: action.sourceMessageId || null,
    mediaId: action.mediaId || null,
    mediaItemId: action.mediaItemId || null,
    photoAttemptId: action.photoAttemptId || null,
    pendingId: action.pendingId || null
  };

  if (estimate) {
    if (estimate.sourceMessageId == null) estimate.sourceMessageId = action.sourceMessageId || null;
    if (estimate.mediaId == null) estimate.mediaId = action.mediaId || null;
    if (estimate.mediaItemId == null) estimate.mediaItemId = action.mediaItemId || null;
    if (estimate.photoAttemptId == null) estimate.photoAttemptId = action.photoAttemptId || null;
    estimate.pendingId = action.pendingId || null;
    estimate.correlation = Object.assign({}, action.correlation);
  }

  return action;
}

function applyLazyMaintenance(data, nowTs) {
  let changed = false;
  for (const action of data.pending) {
    const before = JSON.stringify(action);
    if (action.status === 'awaiting_confirmation' && isExpired(action, nowTs)) {
      action.status = 'expired';
    }
    refreshCorrelationMetadata(action);
    if (JSON.stringify(action) !== before) changed = true;
  }
  return changed;
}

function getAwaitingCandidates(data, opts, nowTs) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const typeFilter = o.type || null;
  return data.pending.filter(action => (
    isActive(action, nowTs)
    && (!typeFilter || action.type === typeFilter)
  ));
}

function findPendingByIdempotencyKeyHash(data, idempotencyKeyHash) {
  if (!idempotencyKeyHash) return null;
  for (const action of data.pending) {
    if (action.idempotencyKeyHash === idempotencyKeyHash) {
      return action;
    }
  }
  return null;
}

function supersedeMatchingActionsInData(data, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const nowIso = o.now || new Date().toISOString();
  const nowTs = normalizeNowMs(nowIso);
  applyLazyMaintenance(data, nowTs);

  const affected = [];
  for (const action of data.pending) {
    if (!isActive(action, nowTs)) continue;
    if (o.type && action.type !== o.type) continue;
    if (o.excludePendingId && action.pendingId === o.excludePendingId) continue;
    action.status = 'superseded';
    action.supersededAt = nowIso;
    action.statusReason = o.reason || 'superseded_by_newer_pending';
    action.supersededByPendingId = o.supersededByPendingId || null;
    action.supersededByPhotoAttemptId = o.supersededByPhotoAttemptId || null;
    action.supersededBySourceMessageId = o.supersededBySourceMessageId || null;
    action.supersededByMediaId = o.supersededByMediaId || null;
    action.updatedAt = nowIso;
    refreshCorrelationMetadata(action);
    affected.push(cloneJson(action));
  }
  return affected;
}

// Loads pending actions for a user, expiring stale ones lazily.
function getPendingActions(rootDir, userId) {
  const data = loadRaw(rootDir, userId);
  const now = Date.now();
  const changed = applyLazyMaintenance(data, now);
  if (changed) saveRaw(rootDir, userId, data);
  return data.pending;
}

// Creates a new pending action and persists it.
function createPendingAction(rootDir, userId, fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const now = Date.now();
  const createdAt = src.createdAt || new Date(now).toISOString();
  const expiresAt = src.expiresAt || new Date(now + DEFAULT_EXPIRY_MS).toISOString();
  const idempotencyKeyHash = src.idempotencyKey
    ? providerDeliveryLedger.hashOpaqueValue(src.idempotencyKey)
    : null;

  const action = {
    pendingId: src.pendingId || newPendingId(),
    type: src.type || 'photo_meal_estimate',
    status: 'awaiting_confirmation',
    createdAt,
    expiresAt,
    source: src.source || 'future_whatsapp',
    provider: src.provider || 'whatsapp',
    providerUserId: src.providerUserId || null,
    sourceMessageId: src.sourceMessageId || null,
    mediaId: src.mediaId || null,
    photoAttemptId: src.photoAttemptId || null,
    estimate: src.estimate || null,
    raw: src.raw || null,
    // Step 3E: safe media artifact reference (no binary, no tokens)
    mediaItemId: src.mediaItemId || null,
    mediaLocalPath: src.mediaLocalPath || null,
    mediaExpiresAt: src.mediaExpiresAt || null,
    analysisMode: src.analysisMode || null,
    estimateSource: src.estimateSource || null,
    mealDraft: src.mealDraft || null,
    correctionHints: src.correctionHints || null
  };
  refreshCorrelationMetadata(action);

  const data = loadRaw(rootDir, userId);
  const nowTs = Date.now();
  applyLazyMaintenance(data, nowTs);

  const existingByIdempotency = findPendingByIdempotencyKeyHash(data, idempotencyKeyHash);
  if (existingByIdempotency) {
    saveRaw(rootDir, userId, data);
    return cloneJson(existingByIdempotency);
  }

  const supersedeExisting = src.supersedeExisting && typeof src.supersedeExisting === 'object'
    ? src.supersedeExisting
    : null;
  if (supersedeExisting) {
    const superseded = supersedeMatchingActionsInData(data, {
      type: supersedeExisting.type || null,
      excludePendingId: action.pendingId,
      now: createdAt,
      reason: supersedeExisting.reason || null,
      supersededByPendingId: action.pendingId,
      supersededByPhotoAttemptId: action.photoAttemptId || null,
      supersededBySourceMessageId: action.sourceMessageId || null,
      supersededByMediaId: action.mediaId || null
    });
    if (superseded.length) {
      action.supersedesPendingIds = superseded.map(item => item.pendingId);
    }
  }

  data.pending.push(action);
  action.idempotencyKeyHash = idempotencyKeyHash;
  saveRaw(rootDir, userId, data);
  return action;
}

// Returns the latest active pending action matching optional type filter.
function getLatestPendingAction(rootDir, userId, filter) {
  const actions = getPendingActions(rootDir, userId);
  const typeFilter = filter && filter.type || null;
  const now = Date.now();
  const candidates = actions.filter(a => isActive(a, now) && (!typeFilter || a.type === typeFilter));
  if (!candidates.length) return null;
  return candidates[candidates.length - 1];
}

function getActivePendingActionById(rootDir, userId, pendingId) {
  if (!pendingId) return null;
  const actions = getPendingActions(rootDir, userId);
  const now = Date.now();
  return actions.find(action => action.pendingId === pendingId && isActive(action, now)) || null;
}

// Returns true if there is at least one active pending action.
function hasActivePendingAction(rootDir, userId, filter) {
  return getLatestPendingAction(rootDir, userId, filter) !== null;
}

// Marks a pending action as confirmed.  Returns the confirmed action or null.
function confirmPendingAction(rootDir, userId, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const data = loadRaw(rootDir, userId);
  const nowTs = Date.now();
  applyLazyMaintenance(data, nowTs);

  let target = null;
  if (o.pendingId) {
    target = data.pending.find(a => a.pendingId === o.pendingId && a.status === 'awaiting_confirmation');
  } else {
    const candidates = getAwaitingCandidates(data, { type: o.type || null }, nowTs);
    if (candidates.length) target = candidates[candidates.length - 1];
  }

  if (!target) {
    saveRaw(rootDir, userId, data);
    return null;
  }

  target.status = 'confirmed';
  target.confirmedAt = o.confirmedAt || new Date().toISOString();
  saveRaw(rootDir, userId, data);
  return target;
}

// Marks a pending action as cancelled.  Returns the cancelled action or null.
function cancelPendingAction(rootDir, userId, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const data = loadRaw(rootDir, userId);
  const nowTs = Date.now();
  applyLazyMaintenance(data, nowTs);

  let target = null;
  if (o.pendingId) {
    target = data.pending.find(a => a.pendingId === o.pendingId && a.status === 'awaiting_confirmation');
  } else {
    const candidates = getAwaitingCandidates(data, { type: o.type || null }, nowTs);
    if (candidates.length) target = candidates[candidates.length - 1];
  }

  if (!target) {
    saveRaw(rootDir, userId, data);
    return null;
  }

  target.status = 'cancelled';
  target.cancelledAt = o.cancelledAt || new Date().toISOString();
  saveRaw(rootDir, userId, data);
  return target;
}

// Marks all active pending actions as expired.
function expireOldPendingActions(rootDir, userId, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const data = loadRaw(rootDir, userId);
  const nowTs = normalizeNowMs(o.now);
  let count = 0;
  for (const a of data.pending) {
    if (a.status === 'awaiting_confirmation' && isExpired(a, nowTs)) {
      a.status = 'expired';
      count++;
    }
    refreshCorrelationMetadata(a);
  }
  saveRaw(rootDir, userId, data);
  return count;
}

// Ensures the pending_actions.json file exists with a default shape.
function ensurePendingActionsFile(rootDir, userId) {
  const fp = pendingFilePath(rootDir, userId);
  const r = ds.readJsonSafe(fp, null);
  if (r.source === 'default' || r.source === 'empty' || !r.data || !Array.isArray(r.data.pending)) {
    ds.writeJsonAtomic(fp, { pending: [] });
  }
}

function updatePendingAction(rootDir, userId, pendingId, updater) {
  if (!pendingId) return null;
  const data = loadRaw(rootDir, userId);
  const nowTs = Date.now();
  applyLazyMaintenance(data, nowTs);

  const target = data.pending.find(a => a.pendingId === pendingId && a.status === 'awaiting_confirmation');
  if (!target) {
    saveRaw(rootDir, userId, data);
    return null;
  }

  const next = typeof updater === 'function'
    ? updater(JSON.parse(JSON.stringify(target)))
    : updater;
  if (!next || typeof next !== 'object') {
    saveRaw(rootDir, userId, data);
    return null;
  }

  Object.assign(target, next);
  target.updatedAt = new Date().toISOString();
  refreshCorrelationMetadata(target);
  saveRaw(rootDir, userId, data);
  return target;
}

function supersedePendingActions(rootDir, userId, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const data = loadRaw(rootDir, userId);
  const superseded = supersedeMatchingActionsInData(data, {
    type: o.type || null,
    excludePendingId: o.excludePendingId || null,
    now: o.now || new Date().toISOString(),
    reason: o.reason || null,
    supersededByPendingId: o.supersededByPendingId || null,
    supersededByPhotoAttemptId: o.supersededByPhotoAttemptId || null,
    supersededBySourceMessageId: o.supersededBySourceMessageId || null,
    supersededByMediaId: o.supersededByMediaId || null
  });
  saveRaw(rootDir, userId, data);
  return superseded;
}

module.exports = {
  getPendingActions,
  createPendingAction,
  getLatestPendingAction,
  getActivePendingActionById,
  hasActivePendingAction,
  confirmPendingAction,
  cancelPendingAction,
  expireOldPendingActions,
  ensurePendingActionsFile,
  updatePendingAction,
  supersedePendingActions,
  pendingFilePath
};
