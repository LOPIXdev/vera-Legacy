'use strict';

const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function validateUserId(userId) {
  if (typeof userId !== 'string') {
    return { ok: false, reason: 'invalid_type' };
  }
  if (!userId.length) {
    return { ok: false, reason: 'empty' };
  }
  if (userId.trim() !== userId) {
    return { ok: false, reason: 'surrounding_whitespace' };
  }
  if (/[\0-\x1F\x7F]/.test(userId)) {
    return { ok: false, reason: 'control_chars' };
  }
  if (userId.startsWith('/') || userId.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(userId)) {
    return { ok: false, reason: 'absolute_path' };
  }
  if (userId.includes('/') || userId.includes('\\')) {
    return { ok: false, reason: 'path_separator' };
  }
  if (userId === '.' || userId === '..' || userId.includes('..')) {
    return { ok: false, reason: 'dot_segments' };
  }
  if (!SAFE_USER_ID_RE.test(userId)) {
    return { ok: false, reason: 'invalid_chars' };
  }
  return { ok: true, userId };
}

function assertSafeUserId(userId, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const label = opts.label || 'userId';
  const validation = validateUserId(userId);
  if (!validation.ok) {
    throw new Error(`${label} is unsafe: ${validation.reason}`);
  }
  return validation.userId;
}

module.exports = {
  SAFE_USER_ID_RE,
  validateUserId,
  assertSafeUserId
};
