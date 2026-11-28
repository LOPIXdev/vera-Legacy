'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const ds = require('../core/datastore');
const time = require('../core/time_utils');
const onboarding = require('./onboarding');
const profileMod = require('./profile');

function registryPath(rootDir) {
  return path.join(rootDir, 'auth', 'users_registry.json');
}
function invitesPath(rootDir) {
  return path.join(rootDir, 'auth', 'invite_codes.json');
}
function identitiesPath(rootDir) {
  return path.join(rootDir, 'auth', 'linked_identities.json');
}

function loadRegistry(rootDir) {
  const r = ds.readJsonSafe(registryPath(rootDir), { users: [] });
  if (!r.ok) throw new Error(r.error);
  if (!r.data.users) r.data.users = [];
  return r.data;
}

function saveRegistry(rootDir, data) {
  ds.writeJsonAtomic(registryPath(rootDir), data);
}

function loadInvites(rootDir) {
  const r = ds.readJsonSafe(invitesPath(rootDir), []);
  if (!r.ok) throw new Error(r.error);
  const list = Array.isArray(r.data) ? r.data : [];
  return list.map(inv => ({
    code: inv.code,
    userId: inv.userId,
    status: inv.status || 'active',
    purpose: inv.purpose || 'trial_access',
    grantDays: inv.grantDays == null ? 30 : inv.grantDays,
    createdAt: inv.createdAt || null,
    expiresAt: inv.expiresAt || null,
    usedAt: inv.usedAt == null ? null : inv.usedAt,
    usedByIdentity: inv.usedByIdentity == null ? null : inv.usedByIdentity,
    deactivatedAt: inv.deactivatedAt == null ? null : inv.deactivatedAt,
    reason: inv.reason || null,
    notes: inv.notes || ''
  }));
}

function saveInvites(rootDir, list) {
  ds.writeJsonAtomic(invitesPath(rootDir), list);
}

function loadIdentities(rootDir) {
  const r = ds.readJsonSafe(identitiesPath(rootDir), []);
  if (!r.ok) throw new Error(r.error);
  const list = Array.isArray(r.data) ? r.data : [];
  return list.map(identity => ({
    provider: identity.provider || null,
    providerUserId: identity.providerUserId || null,
    phone: identity.phone == null ? null : identity.phone,
    userId: identity.userId || null,
    linkedAt: identity.linkedAt || null,
    status: identity.status || 'active',
    unlinkedAt: identity.unlinkedAt == null ? null : identity.unlinkedAt,
    reason: identity.reason || null,
    notes: identity.notes || ''
  }));
}

function saveIdentities(rootDir, list) {
  ds.writeJsonAtomic(identitiesPath(rootDir), list);
}

function ensureDefaultUser(rootDir) {
  const defaultUserId = assertSafeUserId('default');
  const reg = loadRegistry(rootDir);
  if (!reg.users.find(u => u.userId === defaultUserId)) {
    reg.users.push({
      userId: defaultUserId,
      displayName: 'Default User',
      status: 'active',
      userDir: `users/${defaultUserId}`,
      createdAt: time.nowIso(),
      updatedAt: time.nowIso()
    });
    saveRegistry(rootDir, reg);
  }
  const userDir = ds.userDir(rootDir, defaultUserId);
  ds.ensureDir(path.join(userDir, 'data', 'daily'));
  ds.ensureDir(path.join(userDir, 'data', 'events'));
  ds.ensureDir(path.join(userDir, 'reports', 'daily'));
  ds.ensureDir(path.join(userDir, 'reports', 'weekly'));
  ds.ensureDir(path.join(userDir, 'reports', 'dietitian'));
  ds.ensureDir(path.join(userDir, 'exports', 'sheets_preview'));
  // Step 3E: lazy media dirs
  ds.ensureDir(path.join(userDir, 'media', 'tmp'));
  return reg;
}

function createUser(rootDir, displayName, optionalUserId) {
  const reg = loadRegistry(rootDir);
  const requestedUserId = optionalUserId || slugify(displayName) || `u-${shortId()}`;
  const userId = assertSafeUserId(requestedUserId, { label: 'createUser userId' });
  if (reg.users.find(u => u.userId === userId)) {
    throw new Error(`User already exists: ${userId}`);
  }
  const userDir = ds.userDir(rootDir, userId);
  ds.ensureDir(path.join(userDir, 'data', 'daily'));
  ds.ensureDir(path.join(userDir, 'data', 'events'));
  ds.ensureDir(path.join(userDir, 'reports', 'daily'));
  ds.ensureDir(path.join(userDir, 'reports', 'weekly'));
  ds.ensureDir(path.join(userDir, 'reports', 'dietitian'));
  ds.ensureDir(path.join(userDir, 'exports', 'sheets_preview'));
  // Step 3E: lazy media dirs
  ds.ensureDir(path.join(userDir, 'media', 'tmp'));

  const nowIso = time.nowIso();
  ds.writeJsonAtomic(path.join(userDir, 'profile.json'), profileMod.defaultProfile(userId, displayName, nowIso));
  ds.writeJsonAtomic(path.join(userDir, 'goals.json'), profileMod.defaultGoals(nowIso));
  ds.writeJsonAtomic(path.join(userDir, 'preferences.json'), profileMod.defaultPreferences());
  ds.writeJsonAtomic(path.join(userDir, 'onboarding.json'), onboarding.defaultOnboarding());
  ds.writeJsonAtomic(path.join(userDir, 'data', 'weight.json'), { entries: [] });
  ds.writeJsonAtomic(path.join(userDir, 'data', 'activity.json'), { entries: [] });
  ds.writeJsonAtomic(path.join(userDir, 'data', 'sleep.json'), { openSleepSession: null, entries: [] });
  ds.writeJsonAtomic(path.join(userDir, 'data', 'pending_actions.json'), { pending: [] });
  fs.writeFileSync(path.join(userDir, 'MEMORY.md'),
    `# VERA Memory - ${userId}\n\n_Last updated: never_\n`, 'utf8');

  reg.users.push({
    userId, displayName, status: 'active',
    userDir: `users/${userId}`,
    createdAt: nowIso, updatedAt: nowIso
  });
  saveRegistry(rootDir, reg);
  return reg.users[reg.users.length - 1];
}

function getUser(rootDir, userId) {
  const safeUserId = assertSafeUserId(userId, { label: 'getUser userId' });
  const reg = loadRegistry(rootDir);
  return reg.users.find(u => u.userId === safeUserId) || null;
}

function shortId(n) {
  return crypto.randomBytes(n || 4).toString('hex').toUpperCase();
}

function resolveNowDate(input) {
  if (!input) return time.now();
  if (input instanceof Date) return input;
  const d = time.parseFlexibleIso(input);
  if (!d) throw new Error(`Invalid now value: ${input}`);
  return d;
}

function slugify(s) {
  return String(s || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 30);
}

function generateInviteCode() {
  return `VERA-${shortId(2)}-${shortId(2)}`;
}

function createInviteCode(rootDir, userId, options) {
  const opts = options || {};
  const safeUserId = assertKnownUser(rootDir, userId, { label: 'createInviteCode userId' });
  const list = loadInvites(rootDir);
  let code = opts.code || generateInviteCode();
  while (list.find(c => c.code === code)) {
    code = generateInviteCode();
  }
  const purpose = opts.purpose || 'trial_access';
  const grantDays = opts.grantDays == null ? 30 : parseInt(opts.grantDays, 10);
  const expiresDays = opts.expiresDays == null ? 7 : parseInt(opts.expiresDays, 10);
  const nowDate = resolveNowDate(opts.now);
  const ttlMs = opts.ttlMs == null ? (expiresDays > 0 ? expiresDays * 24 * 60 * 60 * 1000 : 0) : opts.ttlMs;
  const nowMs = nowDate.getTime();
  const entry = {
    code,
    userId: safeUserId,
    status: 'active',
    purpose,
    grantDays,
    createdAt: nowDate.toISOString(),
    expiresAt: ttlMs > 0 ? new Date(nowMs + ttlMs).toISOString() : null,
    usedAt: null,
    usedByIdentity: null
  };
  list.push(entry);
  saveInvites(rootDir, list);
  return entry;
}

function deactivateUnusedActiveInviteCodesForUser(rootDir, userId, options) {
  const opts = options || {};
  const safeUserId = assertKnownUser(rootDir, userId, {
    label: opts.label || 'deactivateUnusedActiveInviteCodesForUser userId'
  });
  const targetPurpose = opts.purpose || 'trial_access';
  const list = loadInvites(rootDir);
  const deactivatedAt = resolveNowDate(opts.now).toISOString();
  const reason = opts.reason || 'admin_rotate';
  const notes = opts.notes || '';
  const updated = [];

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const isUnused = !entry.usedAt && !entry.usedByIdentity;
    if (
      entry.userId !== safeUserId ||
      entry.purpose !== targetPurpose ||
      entry.status !== 'active' ||
      !isUnused
    ) {
      continue;
    }
    entry.status = 'deactivated';
    entry.deactivatedAt = deactivatedAt;
    entry.reason = reason;
    entry.notes = notes;
    list[i] = entry;
    updated.push(Object.assign({}, entry));
  }

  if (updated.length) saveInvites(rootDir, list);
  return updated;
}

function rotateInviteCode(rootDir, userId, options) {
  const opts = options || {};
  const safeUserId = assertKnownUser(rootDir, userId, { label: 'rotateInviteCode userId' });
  const purpose = opts.purpose || 'trial_access';
  const deactivated = deactivateUnusedActiveInviteCodesForUser(rootDir, safeUserId, {
    purpose,
    now: opts.now,
    reason: opts.reason || 'admin_rotate',
    notes: opts.notes || ''
  });
  const created = createInviteCode(rootDir, safeUserId, {
    purpose,
    grantDays: opts.grantDays,
    expiresDays: opts.expiresDays,
    ttlMs: opts.ttlMs,
    now: opts.now
  });
  return {
    userId: safeUserId,
    purpose,
    deactivated,
    created
  };
}

function validateInviteCode(rootDir, code, options) {
  const opts = options || {};
  if (!code) return { ok: false, reason: 'empty' };
  const list = loadInvites(rootDir);
  const idx = list.findIndex(c => c.code === String(code).toUpperCase());
  if (idx === -1) return { ok: false, reason: 'not_found' };
  const entry = list[idx];
  if (entry.status !== 'active') return { ok: false, reason: entry.status };
  const nowMs = resolveNowDate(opts.now).getTime();
  if (entry.expiresAt && new Date(entry.expiresAt).getTime() < nowMs) {
    entry.status = 'expired';
    list[idx] = entry;
    saveInvites(rootDir, list);
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, entry };
}

function markInviteCodeUsed(rootDir, code, provider, providerUserId, options) {
  const opts = options || {};
  const list = loadInvites(rootDir);
  const idx = list.findIndex(c => c.code === String(code).toUpperCase());
  if (idx === -1) return false;
  list[idx].status = 'used';
  list[idx].usedAt = resolveNowDate(opts.now).toISOString();
  list[idx].usedByIdentity = `${provider}:${providerUserId}`;
  saveInvites(rootDir, list);
  return true;
}

function linkIdentityToUser(rootDir, provider, providerUserId, code, options) {
  const opts = options || {};
  const v = validateInviteCode(rootDir, code, opts);
  if (!v.ok) return { ok: false, reason: v.reason };
  const ids = loadIdentities(rootDir);
  const dup = ids.find(i =>
    i.provider === provider && i.providerUserId === providerUserId && i.status === 'active');
  if (dup) {
    return { ok: false, reason: 'identity_already_linked', linkedTo: dup.userId };
  }
  const inviteUserId = assertKnownUser(rootDir, v.entry.userId, { label: 'invite.userId' });
  const entry = {
    provider,
    providerUserId,
    phone: provider === 'whatsapp' ? providerUserId : null,
    userId: inviteUserId,
    linkedAt: time.nowIso(),
    status: 'active'
  };
  ids.push(entry);
  saveIdentities(rootDir, ids);

  markInviteCodeUsed(rootDir, v.entry.code, provider, providerUserId, opts);
  // Identity linking in V0.1 also activates local access immediately.
  const access = require('./access');
  const grant = access.createAccessGrant(rootDir, {
    userId: inviteUserId,
    provider,
    providerUserId,
    code: v.entry.code,
    grantDays: v.entry.grantDays || 30,
    now: opts.now
  });
  return { ok: true, identity: entry, invite: Object.assign({}, v.entry), grant };
}

function resolveUserByIdentity(rootDir, provider, providerUserId) {
  const ids = loadIdentities(rootDir);
  const found = ids.find(i =>
    i.provider === provider && i.providerUserId === providerUserId && i.status === 'active');
  if (!found) return null;
  return assertKnownUser(rootDir, found.userId, { label: 'linked identity userId' });
}

function unlinkIdentity(rootDir, provider, providerUserId) {
  return unlinkIdentityWithOptions(rootDir, provider, providerUserId, {});
}

function unlinkIdentityWithOptions(rootDir, provider, providerUserId, options) {
  const opts = options || {};
  const ids = loadIdentities(rootDir);
  let updated = null;
  for (const id of ids) {
    if (id.provider === provider && id.providerUserId === providerUserId && id.status === 'active') {
      id.status = 'unlinked';
      id.unlinkedAt = resolveNowDate(opts.now).toISOString();
      id.reason = opts.reason || 'admin_unlink';
      id.notes = opts.notes || '';
      updated = Object.assign({}, id);
    }
  }
  if (updated) saveIdentities(rootDir, ids);
  return updated;
}

function deactivateInviteCode(rootDir, code, options) {
  const opts = options || {};
  const list = loadInvites(rootDir);
  const idx = list.findIndex(c => c.code === String(code).toUpperCase());
  if (idx === -1) return null;
  const entry = list[idx];
  if (entry.status !== 'active') {
    return Object.assign({}, entry);
  }
  entry.status = 'deactivated';
  entry.deactivatedAt = resolveNowDate(opts.now).toISOString();
  entry.reason = opts.reason || 'admin_deactivate';
  entry.notes = opts.notes || '';
  list[idx] = entry;
  saveInvites(rootDir, list);
  return Object.assign({}, entry);
}

function listUsers(rootDir) {
  const reg = loadRegistry(rootDir);
  return reg.users;
}

function assertSafeUserId(userId, options) {
  return ds.assertSafeUserId(userId, options);
}

function assertKnownUser(rootDir, userId, options) {
  const safeUserId = assertSafeUserId(userId, options);
  if (!getUser(rootDir, safeUserId)) {
    throw new Error(`Unknown user: ${safeUserId}`);
  }
  return safeUserId;
}

module.exports = {
  registryPath, invitesPath, identitiesPath,
  loadRegistry, saveRegistry,
  loadInvites, saveInvites,
  loadIdentities, saveIdentities,
  assertSafeUserId, assertKnownUser,
  ensureDefaultUser,
  createUser, getUser, listUsers,
  generateInviteCode, createInviteCode, validateInviteCode, markInviteCodeUsed,
  linkIdentityToUser, resolveUserByIdentity, unlinkIdentity, unlinkIdentityWithOptions,
  deactivateInviteCode, deactivateUnusedActiveInviteCodesForUser, rotateInviteCode
};
