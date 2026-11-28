'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ds = require('../core/datastore');
const time = require('../core/time_utils');
const auth = require('./auth');

function accessGrantsPath(rootDir) {
  return path.join(rootDir, 'auth', 'access_grants.json');
}

function ensureAccessGrantsFile(rootDir) {
  const fp = accessGrantsPath(rootDir);
  ds.ensureDir(path.dirname(fp));
  if (!fs.existsSync(fp)) ds.writeJsonAtomic(fp, []);
}

function normalizeGrant(grant) {
  const g = Object.assign({}, grant || {});
  return {
    grantId: g.grantId || `grant_${crypto.randomBytes(6).toString('hex')}`,
    userId: g.userId || null,
    provider: g.provider || null,
    providerUserId: g.providerUserId || null,
    plan: g.plan || 'trial',
    status: g.status || 'active',
    startedAt: g.startedAt || g.createdAt || null,
    expiresAt: g.expiresAt || null,
    createdByCode: g.createdByCode || null,
    createdAt: g.createdAt || g.startedAt || null,
    revokedAt: g.revokedAt == null ? null : g.revokedAt,
    reason: g.reason || null,
    notes: g.notes || ''
  };
}

function resolveNowDate(input) {
  if (!input) return time.now();
  if (input instanceof Date) return input;
  const d = time.parseFlexibleIso(input);
  if (!d) throw new Error(`Invalid now value: ${input}`);
  return d;
}

function parseGrantTimeMs(value) {
  if (value == null || value === '') return null;
  const parsed = time.parseFlexibleIso(value);
  return parsed ? parsed.getTime() : null;
}

function evaluateGrantWindow(grant, nowInput) {
  const normalized = normalizeGrant(grant);
  const nowMs = resolveNowDate(nowInput).getTime();
  const storedStatus = normalized.status || 'active';
  const startedAtMs = parseGrantTimeMs(normalized.startedAt);
  const expiresAtMs = parseGrantTimeMs(normalized.expiresAt);
  const startsInFuture = startedAtMs != null && startedAtMs > nowMs;
  const expiredByTime = expiresAtMs != null && nowMs >= expiresAtMs;

  let effectiveStatus = storedStatus;
  let accessActive = false;
  let reason = storedStatus;

  if (storedStatus === 'active') {
    if (expiredByTime) {
      effectiveStatus = 'expired';
      reason = 'expired';
    } else if (startsInFuture) {
      effectiveStatus = 'scheduled';
      reason = 'not_started';
    } else {
      effectiveStatus = 'active';
      accessActive = true;
      reason = 'active';
    }
  } else if (storedStatus === 'expired') {
    effectiveStatus = 'expired';
    reason = 'expired';
  }

  return {
    grant: normalized,
    storedStatus,
    effectiveStatus,
    accessActive,
    reason,
    startedAtMs,
    expiresAtMs,
    startsInFuture,
    expiredByTime
  };
}

function describeGrant(grant, nowInput) {
  const evaluated = evaluateGrantWindow(grant, nowInput);
  return Object.assign({}, evaluated.grant, {
    storedStatus: evaluated.storedStatus,
    effectiveStatus: evaluated.effectiveStatus,
    accessActive: evaluated.accessActive,
    accessReason: evaluated.reason,
    startsInFuture: evaluated.startsInFuture,
    expiredByTime: evaluated.expiredByTime
  });
}

function loadAccessGrants(rootDir) {
  ensureAccessGrantsFile(rootDir);
  const r = ds.readJsonSafe(accessGrantsPath(rootDir), []);
  if (!r.ok) throw new Error(r.error);
  const list = Array.isArray(r.data) ? r.data : [];
  return list.map(normalizeGrant);
}

function saveAccessGrants(rootDir, list) {
  ensureAccessGrantsFile(rootDir);
  ds.writeJsonAtomic(accessGrantsPath(rootDir), list);
}

function syncGrantStatuses(rootDir, nowInput) {
  const list = loadAccessGrants(rootDir);
  let changed = false;
  for (const g of list) {
    const evaluated = evaluateGrantWindow(g, nowInput);
    if (g.status === 'active' && evaluated.effectiveStatus === 'expired') {
      g.status = 'expired';
      changed = true;
    }
  }
  if (changed) saveAccessGrants(rootDir, list);
  return list;
}

function grantsForIdentity(list, provider, providerUserId) {
  return list
    .filter(g => g.provider === provider && g.providerUserId === providerUserId)
    .sort((a, b) => {
      const aa = new Date(a.createdAt || a.startedAt || 0).getTime();
      const bb = new Date(b.createdAt || b.startedAt || 0).getTime();
      return bb - aa;
    });
}

function getAccessGrantForIdentity(rootDir, provider, providerUserId, nowInput) {
  const list = syncGrantStatuses(rootDir, nowInput);
  const grants = grantsForIdentity(list, provider, providerUserId);
  return grants[0] ? describeGrant(grants[0], nowInput) : null;
}

function isAccessActive(rootDir, provider, providerUserId, nowInput) {
  const grant = getAccessGrantForIdentity(rootDir, provider, providerUserId, nowInput);
  return !!(grant && grant.accessActive);
}

function createAccessGrant(rootDir, opts) {
  const o = opts || {};
  const nowDate = resolveNowDate(o.now);
  const nowIso = nowDate.toISOString();
  const grantDays = o.grantDays == null ? 30 : parseInt(o.grantDays, 10);
  if (!o.userId) throw new Error('createAccessGrant: userId required');
  if (!o.provider) throw new Error('createAccessGrant: provider required');
  if (!o.providerUserId) throw new Error('createAccessGrant: providerUserId required');
  const userId = auth.assertKnownUser(rootDir, o.userId, { label: 'createAccessGrant userId' });

  const list = syncGrantStatuses(rootDir, nowIso);
  for (const g of list) {
    if (g.provider === o.provider && g.providerUserId === o.providerUserId && g.status === 'active') {
      g.status = 'revoked';
      g.revokedAt = nowIso;
      g.reason = 'superseded_by_newer_access_grant';
      if (!g.notes) g.notes = 'Superseded by newer access grant.';
    }
  }

  const grant = normalizeGrant({
    grantId: `grant_${crypto.randomBytes(6).toString('hex')}`,
    userId,
    provider: o.provider,
    providerUserId: o.providerUserId,
    plan: o.plan || 'trial',
    status: 'active',
    startedAt: nowIso,
    expiresAt: new Date(nowDate.getTime() + grantDays * 24 * 60 * 60 * 1000).toISOString(),
    createdByCode: o.code || null,
    createdAt: nowIso,
    revokedAt: null,
    notes: o.notes || ''
  });
  list.push(grant);
  saveAccessGrants(rootDir, list);
  grant.grantDays = grantDays;
  return grant;
}

function requireAccessOrInviteCode(rootDir, opts) {
  const o = opts || {};
  const userId = auth.resolveUserByIdentity(rootDir, o.provider, o.providerUserId);
  if (!userId) {
    return { ok: false, status: 'unlinked', userId: null, grant: null };
  }
  const grant = getAccessGrantForIdentity(rootDir, o.provider, o.providerUserId, o.now);
  if (grant && grant.accessActive) {
    return { ok: true, status: 'active', userId, grant };
  }
  return {
    ok: false,
    status: grant ? grant.effectiveStatus : 'expired',
    reason: grant ? grant.accessReason : 'missing_grant',
    userId,
    grant
  };
}

function renewAccessWithCode(rootDir, opts) {
  const o = opts || {};
  const identities = auth.loadIdentities(rootDir);
  const identity = identities.find(i =>
    i.provider === o.provider && i.providerUserId === o.providerUserId && i.status === 'active');
  if (!identity) return { ok: false, reason: 'identity_not_linked' };

  const identityUserId = auth.assertKnownUser(rootDir, identity.userId, { label: 'identity.userId' });
  const v = auth.validateInviteCode(rootDir, o.code, { now: o.now });
  if (!v.ok) return { ok: false, reason: v.reason };
  const invite = v.entry;
  if ((invite.purpose || 'trial_access') !== 'trial_access') {
    return { ok: false, reason: 'wrong_purpose' };
  }
  const inviteUserId = auth.assertKnownUser(rootDir, invite.userId, { label: 'invite.userId' });
  if (inviteUserId !== identityUserId) {
    return { ok: false, reason: 'code_user_mismatch', expectedUserId: identityUserId, codeUserId: inviteUserId };
  }

  auth.markInviteCodeUsed(rootDir, invite.code, o.provider, o.providerUserId, { now: o.now });
  const grant = createAccessGrant(rootDir, {
    userId: identityUserId,
    provider: o.provider,
    providerUserId: o.providerUserId,
    code: invite.code,
    grantDays: invite.grantDays || 30,
    now: o.now
  });
  return { ok: true, userId: identityUserId, grant };
}

function revokeAccessGrant(rootDir, grantId, options) {
  const opts = options || {};
  const list = syncGrantStatuses(rootDir, opts.now);
  const idx = list.findIndex(g => g.grantId === grantId);
  if (idx === -1) return null;
  const grant = list[idx];
  if (grant.status !== 'active') return Object.assign({}, grant);
  grant.status = 'revoked';
  grant.revokedAt = resolveNowDate(opts.now).toISOString();
  grant.reason = opts.reason || 'admin_revoke';
  grant.notes = opts.notes || grant.notes || '';
  list[idx] = grant;
  saveAccessGrants(rootDir, list);
  return Object.assign({}, grant);
}

module.exports = {
  accessGrantsPath,
  ensureAccessGrantsFile,
  loadAccessGrants,
  saveAccessGrants,
  evaluateGrantWindow,
  describeGrant,
  createAccessGrant,
  getAccessGrantForIdentity,
  isAccessActive,
  requireAccessOrInviteCode,
  renewAccessWithCode,
  revokeAccessGrant,
  syncGrantStatuses
};
