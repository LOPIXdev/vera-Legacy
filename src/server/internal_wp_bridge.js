'use strict';

const fs = require('fs');
const path = require('path');

const { assertSafeUserId, validateUserId } = require('../core/user_ids');
const ds = require('../core/datastore');
const redaction = require('../core/redaction');
const auth = require('../modules/auth');
const access = require('../modules/access');

const BRIDGE_HEADER = 'x-vera-bridge';
const BRIDGE_HEADER_VALUE = 'wordpress-local';
const MAX_JSON_BODY_BYTES = 16 * 1024;

function parseInternalWpUrl(req, parsedUrl) {
  if (parsedUrl && typeof parsedUrl.pathname === 'string' && parsedUrl.query && typeof parsedUrl.query === 'object') {
    return parsedUrl;
  }

  const rawUrl = req && typeof req.url === 'string' ? req.url : '/';
  const urlObject = new URL(rawUrl, 'http://127.0.0.1');
  const query = {};
  for (const [key, value] of urlObject.searchParams.entries()) {
    query[key] = value;
  }

  return {
    pathname: urlObject.pathname,
    query
  };
}

function readPackageVersion(rootDir) {
  try {
    const pkgPath = path.join(rootDir || process.cwd(), 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch (_) {
    return null;
  }
}

function checkBridgeHeader(req) {
  const header = (req.headers && req.headers[BRIDGE_HEADER]) || '';
  return header.trim().toLowerCase() === BRIDGE_HEADER_VALUE;
}

function isLoopbackRequest(req) {
  const remoteAddress = (req.socket && req.socket.remoteAddress) || '';
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function sendJson(res, statusCode, body) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function rejectUnauthorized(res) {
  sendJson(res, 403, { ok: false, error: 'forbidden' });
}

function sendMethodNotAllowed(res) {
  sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    let raw = '';

    req.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        reject(new Error('request_body_too_large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });

    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }

      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('invalid_json_body'));
          return;
        }
        resolve(parsed);
      } catch (_) {
        reject(new Error('invalid_json_body'));
      }
    });

    req.on('error', err => {
      reject(err);
    });
  });
}

function maskGrantId(grantId) {
  const src = String(grantId || '');
  if (!src) return null;
  return src.length <= 4
    ? '*'.repeat(src.length)
    : `${'*'.repeat(src.length - 4)}${src.slice(-4)}`;
}

function buildCodeId(code) {
  return `invite_${redaction.shortFingerprint(String(code || '').toUpperCase())}`;
}

function normalizeTrialCodeStatus(entry) {
  const status = String(entry && entry.status || '');
  if (status === 'active') return 'created';
  if (status === 'deactivated') return 'revoked';
  if (status === 'used') return 'used';
  if (status === 'expired') return 'expired';
  return status || 'unknown';
}

function findGrantForInvite(grants, entry) {
  if (!entry || !entry.code) return null;
  return grants.find(grant => grant.createdByCode === entry.code && grant.userId === entry.userId) || null;
}

function buildTrialCodeView(entry, grants) {
  const grant = findGrantForInvite(grants, entry);
  const grantView = grant ? access.describeGrant(grant) : null;

  return {
    userId: entry.userId,
    codeId: buildCodeId(entry.code),
    maskedCode: redaction.maskInviteCode(entry.code),
    purpose: entry.purpose || 'trial_access',
    status: normalizeTrialCodeStatus(entry),
    inviteStatus: entry.status || 'active',
    grantDays: entry.grantDays == null ? 30 : entry.grantDays,
    createdAt: entry.createdAt || null,
    expiresAt: entry.expiresAt || null,
    usedAt: entry.usedAt || null,
    linkedIdentityMasked: entry.usedByIdentity ? redaction.maskProviderUserId(entry.usedByIdentity) : null,
    grantStatus: grantView ? (grantView.effectiveStatus || grantView.status) : null,
    grantStoredStatus: grantView ? (grantView.storedStatus || grantView.status) : null,
    accessActive: grantView ? !!grantView.accessActive : false,
    grantIdMasked: grantView && grantView.grantId ? maskGrantId(grantView.grantId) : null
  };
}

function listTrialCodesForUser(rootDir, userId) {
  const safeUserId = auth.assertKnownUser(rootDir, userId, { label: 'trial-code userId' });
  const grants = access.syncGrantStatuses(rootDir);
  const invites = auth.loadInvites(rootDir)
    .filter(entry => entry.userId === safeUserId)
    .sort((a, b) => {
      const aa = new Date(a.createdAt || 0).getTime();
      const bb = new Date(b.createdAt || 0).getTime();
      return bb - aa;
    });

  return invites.map(entry => buildTrialCodeView(entry, grants));
}

function findInviteByCodeId(rootDir, userId, codeId) {
  const safeUserId = auth.assertKnownUser(rootDir, userId, { label: 'trial-code revoke userId' });
  const targetCodeId = String(codeId || '').trim().toLowerCase();
  if (!/^invite_[a-f0-9]{8}$/.test(targetCodeId)) {
    throw new Error('invalid_codeId');
  }

  const matches = auth.loadInvites(rootDir)
    .filter(entry => entry.userId === safeUserId && buildCodeId(entry.code).toLowerCase() === targetCodeId);

  if (matches.length > 1) {
    throw new Error('ambiguous_codeId');
  }

  return matches[0] || null;
}

function handleBridgeHealth(req, res, opts) {
  const rootDir = (opts && opts.rootDir) || process.cwd();
  const version = readPackageVersion(rootDir);
  sendJson(res, 200, {
    ok: true,
    bridge: 'vera-wordpress',
    mode: 'internal-admin-bridge',
    timestamp: new Date().toISOString(),
    backend: {
      ready: true,
      version: version || 'unknown'
    }
  });
}

function grantsForUserId(rootDir, userId) {
  try {
    const grants = access.loadAccessGrants(rootDir);
    return grants.filter(g => g.userId === userId);
  } catch (_) {
    return [];
  }
}

function activeGrantForUserId(rootDir, userId) {
  const grants = grantsForUserId(rootDir, userId);
  const now = Date.now();
  for (const g of grants) {
    if (g.status !== 'active') continue;
    const expiresAtMs = g.expiresAt ? new Date(g.expiresAt).getTime() : null;
    if (expiresAtMs !== null && now >= expiresAtMs) continue;
    const startedAtMs = g.startedAt ? new Date(g.startedAt).getTime() : null;
    if (startedAtMs !== null && startedAtMs > now) continue;
    return g;
  }
  return null;
}

function summarizeAccessForUser(rootDir, userId) {
  const grants = grantsForUserId(rootDir, userId);
  if (!grants.length) {
    return { status: 'none', plan: null, expiresAt: null, daysRemaining: null };
  }
  const now = Date.now();
  let best = null;
  let bestScore = -1;
  for (const g of grants) {
    const evaluated = access.evaluateGrantWindow(g, new Date());
    let score = 0;
    if (evaluated.effectiveStatus === 'active') score = 4;
    else if (evaluated.effectiveStatus === 'scheduled') score = 3;
    else if (g.status === 'active') score = 2;
    else score = 1;
    if (score > bestScore) {
      bestScore = score;
      best = { g, evaluated };
    }
  }
  if (!best) return { status: 'none', plan: null, expiresAt: null, daysRemaining: null };

  const { g, evaluated } = best;
  let daysRemaining = null;
  if (g.expiresAt) {
    const expiresMs = new Date(g.expiresAt).getTime();
    const diffMs = expiresMs - now;
    daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  }
  return {
    status: evaluated.effectiveStatus,
    plan: g.plan || null,
    expiresAt: g.expiresAt || null,
    daysRemaining
  };
}

function summarizeWhatsApp(rootDir, userId) {
  try {
    const identities = auth.loadIdentities(rootDir);
    const linked = identities.find(
      id => id.userId === userId && id.status === 'active' && id.provider === 'whatsapp'
    );
    if (!linked) return { linked: false, providerMasked: null };
    const raw = linked.providerUserId || '';
    const masked = raw.length > 4
      ? raw.slice(0, 2) + '****' + raw.slice(-2)
      : '****';
    return { linked: true, providerMasked: masked };
  } catch (_) {
    return { linked: false, providerMasked: null };
  }
}

function summarizeProfile(rootDir, userId) {
  const userDir = path.join(rootDir, 'users', userId);
  const result = {
    hasProfile: false,
    hasOnboarding: false,
    hasGoals: false,
    hasPreferences: false
  };
  try {
    result.hasProfile = fs.existsSync(path.join(userDir, 'profile.json'));
    result.hasOnboarding = fs.existsSync(path.join(userDir, 'onboarding.json'));
    result.hasGoals = fs.existsSync(path.join(userDir, 'goals.json'));
    result.hasPreferences = fs.existsSync(path.join(userDir, 'preferences.json'));
  } catch (_) {}
  return result;
}

function summarizeData(rootDir, userId) {
  const dataDir = path.join(rootDir, 'users', userId, 'data');
  const result = {
    hasDailyData: false,
    hasWeightData: false,
    latestDailyDate: null
  };
  try {
    const weightPath = path.join(dataDir, 'weight.json');
    if (fs.existsSync(weightPath)) {
      const w = ds.readJsonSafe(weightPath, { entries: [] });
      result.hasWeightData = w.ok && Array.isArray(w.data.entries) && w.data.entries.length > 0;
    }

    const dailyDir = path.join(dataDir, 'daily');
    if (fs.existsSync(dailyDir)) {
      const files = fs.readdirSync(dailyDir)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse();
      if (files.length) {
        result.hasDailyData = true;
        result.latestDailyDate = files[0].replace('.json', '');
      }
    }
  } catch (_) {}
  return result;
}

function handleUserStatus(req, res, opts, query) {
  const rootDir = (opts && opts.rootDir) || process.cwd();
  const rawUserId = (query && query.userId) || '';

  const validation = validateUserId(rawUserId);
  if (!validation.ok) {
    return sendJson(res, 400, {
      ok: false,
      error: 'invalid_userId',
      reason: validation.reason
    });
  }

  let userId;
  try {
    userId = assertSafeUserId(rawUserId);
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: 'invalid_userId', reason: e.message });
  }

  const userRecord = auth.getUser(rootDir, userId);
  const exists = !!userRecord;

  if (!exists) {
    return sendJson(res, 200, {
      ok: true,
      userId,
      exists: false,
      profile: { hasProfile: false, hasOnboarding: false, hasGoals: false, hasPreferences: false },
      access: { status: 'none', plan: null, expiresAt: null, daysRemaining: null },
      whatsapp: { linked: false, providerMasked: null },
      data: { hasDailyData: false, hasWeightData: false, latestDailyDate: null }
    });
  }

  const profileSummary = summarizeProfile(rootDir, userId);
  const accessSummary = summarizeAccessForUser(rootDir, userId);
  const whatsappSummary = summarizeWhatsApp(rootDir, userId);
  const dataSummary = summarizeData(rootDir, userId);

  sendJson(res, 200, {
    ok: true,
    userId,
    exists: true,
    profile: profileSummary,
    access: accessSummary,
    whatsapp: whatsappSummary,
    data: dataSummary
  });
}

function handleDashboardSummary(req, res, opts, query) {
  const rootDir = (opts && opts.rootDir) || process.cwd();
  const rawUserId = (query && query.userId) || '';

  const validation = validateUserId(rawUserId);
  if (!validation.ok) {
    return sendJson(res, 400, {
      ok: false,
      error: 'invalid_userId',
      reason: validation.reason
    });
  }

  let userId;
  try {
    userId = assertSafeUserId(rawUserId);
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: 'invalid_userId', reason: e.message });
  }

  const userRecord = auth.getUser(rootDir, userId);
  const userExists = !!userRecord;
  const accessSummary = userExists ? summarizeAccessForUser(rootDir, userId) : { status: 'none', plan: null, expiresAt: null, daysRemaining: null };
  const dataSummary = userExists ? summarizeData(rootDir, userId) : { hasDailyData: false, hasWeightData: false, latestDailyDate: null };

  let latestDailySummary = null;
  if (userExists && dataSummary.latestDailyDate) {
    try {
      const dailyPath = path.join(rootDir, 'users', userId, 'data', 'daily', `${dataSummary.latestDailyDate}.json`);
      const r = ds.readJsonSafe(dailyPath, null);
      if (r.ok && r.data) {
        const d = r.data;
        latestDailySummary = {
          date: dataSummary.latestDailyDate,
          caloriesIn: typeof d.caloriesIn === 'number' ? d.caloriesIn : null,
          mealsCount: Array.isArray(d.meals) ? d.meals.length : null,
          weightKg: typeof d.weightKg === 'number' ? d.weightKg : null
        };
      }
    } catch (_) {}
  }

  sendJson(res, 200, {
    ok: true,
    userExists,
    access: accessSummary,
    latestDailySummary,
    weeklySummary: { status: 'not_implemented' }
  });
}

async function handleTrialCodeCreate(req, res, opts) {
  if (req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  const rootDir = (opts && opts.rootDir) || process.cwd();

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message || 'invalid_json_body' });
  }

  const rawUserId = String(body.userId || '').trim();
  const purpose = String(body.purpose || 'trial_access').trim();
  const grantDays = body.grantDays == null ? 30 : parseInt(body.grantDays, 10);

  if (!validateUserId(rawUserId).ok) {
    return sendJson(res, 400, { ok: false, error: 'invalid_userId' });
  }
  if (purpose !== 'trial_access') {
    return sendJson(res, 400, { ok: false, error: 'invalid_purpose' });
  }
  if (!Number.isInteger(grantDays) || grantDays < 1 || grantDays > 60) {
    return sendJson(res, 400, { ok: false, error: 'invalid_grantDays' });
  }

  try {
    const safeUserId = auth.assertKnownUser(rootDir, assertSafeUserId(rawUserId), {
      label: 'trial-code create userId'
    });
    const rotated = auth.rotateInviteCode(rootDir, safeUserId, {
      purpose,
      grantDays,
      expiresDays: grantDays,
      reason: 'wp_trial_code_create'
    });
    const created = rotated.created;

    return sendJson(res, 200, {
      ok: true,
      code: created.code,
      codeId: buildCodeId(created.code),
      maskedCode: redaction.maskInviteCode(created.code),
      userId: created.userId,
      purpose: created.purpose || 'trial_access',
      grantDays: created.grantDays == null ? grantDays : created.grantDays,
      createdAt: created.createdAt || null,
      expiresAt: created.expiresAt || null,
      deactivatedUnusedActiveCount: rotated.deactivated.length
    });
  } catch (err) {
    const isUnknownUser = /^Unknown user: /.test(err.message || '');
    return sendJson(res, isUnknownUser ? 404 : 400, {
      ok: false,
      error: isUnknownUser ? 'unknown_user' : 'trial_code_create_failed'
    });
  }
}

function handleTrialCodeList(req, res, opts, query) {
  if (req.method !== 'GET') {
    return sendMethodNotAllowed(res);
  }

  const rootDir = (opts && opts.rootDir) || process.cwd();
  const rawUserId = String((query && query.userId) || '').trim();

  if (!validateUserId(rawUserId).ok) {
    return sendJson(res, 400, { ok: false, error: 'invalid_userId' });
  }

  try {
    const safeUserId = assertSafeUserId(rawUserId);
    return sendJson(res, 200, {
      ok: true,
      userId: safeUserId,
      codes: listTrialCodesForUser(rootDir, safeUserId)
    });
  } catch (err) {
    const isUnknownUser = /^Unknown user: /.test(err.message || '');
    return sendJson(res, isUnknownUser ? 404 : 400, {
      ok: false,
      error: isUnknownUser ? 'unknown_user' : 'trial_code_list_failed'
    });
  }
}

async function handleTrialCodeRevoke(req, res, opts) {
  if (req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  const rootDir = (opts && opts.rootDir) || process.cwd();

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message || 'invalid_json_body' });
  }

  const rawUserId = String(body.userId || '').trim();
  const rawCodeId = String(body.codeId || '').trim();

  if (!validateUserId(rawUserId).ok) {
    return sendJson(res, 400, { ok: false, error: 'invalid_userId' });
  }

  try {
    const invite = findInviteByCodeId(rootDir, rawUserId, rawCodeId);
    if (!invite) {
      return sendJson(res, 404, { ok: false, error: 'code_not_found' });
    }

    const updated = auth.deactivateInviteCode(rootDir, invite.code, {
      reason: 'wp_trial_code_revoke'
    });
    const grants = access.syncGrantStatuses(rootDir);
    const view = buildTrialCodeView(updated || invite, grants);

    return sendJson(res, 200, {
      ok: true,
      userId: view.userId || rawUserId,
      codeId: view.codeId,
      maskedCode: view.maskedCode,
      status: view.status,
      inviteStatus: view.inviteStatus,
      deactivatedAt: updated && updated.deactivatedAt ? updated.deactivatedAt : null
    });
  } catch (err) {
    if (err.message === 'invalid_codeId') {
      return sendJson(res, 400, { ok: false, error: 'invalid_codeId' });
    }
    if (err.message === 'ambiguous_codeId') {
      return sendJson(res, 409, { ok: false, error: 'ambiguous_codeId' });
    }
    const isUnknownUser = /^Unknown user: /.test(err.message || '');
    return sendJson(res, isUnknownUser ? 404 : 400, {
      ok: false,
      error: isUnknownUser ? 'unknown_user' : 'trial_code_revoke_failed'
    });
  }
}

async function handleInternalWpRequest(req, res, opts, parsedUrl) {
  if (!isLoopbackRequest(req) || !checkBridgeHeader(req)) {
    return rejectUnauthorized(res);
  }

  const requestUrl = parseInternalWpUrl(req, parsedUrl);
  const pathname = requestUrl.pathname;
  const query = requestUrl.query || {};

  if (pathname === '/internal/wp/bridge-health') {
    return handleBridgeHealth(req, res, opts);
  }

  if (pathname === '/internal/wp/user-status') {
    return handleUserStatus(req, res, opts, query);
  }

  if (pathname === '/internal/wp/dashboard-summary') {
    return handleDashboardSummary(req, res, opts, query);
  }

  if (pathname === '/internal/wp/trial-code/create') {
    return handleTrialCodeCreate(req, res, opts);
  }

  if (pathname === '/internal/wp/trial-code/list') {
    return handleTrialCodeList(req, res, opts, query);
  }

  if (pathname === '/internal/wp/trial-code/revoke') {
    return handleTrialCodeRevoke(req, res, opts);
  }

  sendJson(res, 404, { ok: false, error: 'not_found' });
}

module.exports = {
  handleInternalWpRequest,
  handleBridgeHealth,
  handleUserStatus,
  handleDashboardSummary,
  checkBridgeHeader,
  isLoopbackRequest,
  summarizeAccessForUser,
  summarizeWhatsApp,
  summarizeProfile,
  summarizeData,
  readPackageVersion,
  parseInternalWpUrl,
  listTrialCodesForUser,
  buildCodeId,
  BRIDGE_HEADER,
  BRIDGE_HEADER_VALUE
};
