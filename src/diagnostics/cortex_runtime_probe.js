'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_PROBE_REL_PATH = path.join('runtime', 'cortex_debug', 'cortex_probe.jsonl');

const ALLOWED_KEYS = new Set([
  'timestamp',
  'eventKind',
  'userId',
  'messageType',
  'messagePreviewRedacted',
  'messageTextLength',
  'messageTextHash',
  'responseTextPreviewRedacted',
  'responseTextLength',
  'responseTextHash',
  'cortexMode',
  'debugProbeEnabled',
  'activePending',
  'awaitingConfirmation',
  'activeQuestion',
  'activeQuestionType',
  'pendingType',
  'stage',
  'decision',
  'reason',
  'delegate_to_legacy',
  'handledByCortex',
  'llm_adapter',
  'decision_valid',
  'policy_status',
  'reply_ownership_applied',
  'timeoutMs',
  'elapsedMs',
  'errorType',
  'blocked_reason',
  'fallback_reason',
  'finalResponseSource',
  'responseTextSourceClass',
  'finalIntent',
  'finalHandled',
  'cortexAttempted',
  'cortexHandled',
  'legacyRan',
  'noWrite',
  'canonical_write',
  'pending_mutation',
  'memory_mutation',
  'report_mutation',
  'cortexTopLevelArbiterMode',
  'veraCortex1aTimeoutMs',
  's6FrontControllerMode',
  's6AdaptiveConversationMode',
  's6AllowNoWriteTakeover',
  's6AllowAdaptiveConversationTakeover',
  's6AllowAdaptiveConversationReplyOwnership',
  'geminiApiKeyState',
  'willAttempt',
  'failClosedToLegacy',
  'stackFirstLine',
  'mode',
  'apiKeyState',
  'fetchAvailable',
  'fetchAttempted',
  'httpStatus',
  'jsonParseOk',
  'validatorOk',
  'apiErrorStatus',
  'apiErrorCode',
  'apiErrorMessagePreview',
  'apiErrorReasons',
  'apiErrorFieldViolations',
  'activePendingOverrideApplied',
  'activeQuestionOverrideApplied',
  'outboxSource',
  'localOnly',
  'status',
  'responseSource'
]);
const ARRAY_STRING_KEYS = new Set([
  'apiErrorReasons',
  'apiErrorFieldViolations'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeEnabledFlag(value) {
  if (value === true) return true;
  if (value === false || value == null) return false;
  return String(value).trim().toLowerCase() === 'true';
}

function isEnabled(options) {
  const opts = isPlainObject(options) ? options : {};
  const enabled = Object.prototype.hasOwnProperty.call(opts, 'debugProbeEnabled')
    ? opts.debugProbeEnabled
    : process.env.CORTEX_DEBUG_PROBE;
  return normalizeEnabledFlag(enabled);
}

function resolveProbeFilePath(rootDir, options) {
  const opts = isPlainObject(options) ? options : {};
  const configured = typeof opts.debugProbePath === 'string' && opts.debugProbePath.trim()
    ? opts.debugProbePath.trim()
    : (typeof process.env.CORTEX_DEBUG_PROBE_PATH === 'string' && process.env.CORTEX_DEBUG_PROBE_PATH.trim()
      ? process.env.CORTEX_DEBUG_PROBE_PATH.trim()
      : DEFAULT_PROBE_REL_PATH);
  if (path.isAbsolute(configured)) return configured;
  return path.join(rootDir, configured);
}

function hashText(text) {
  if (typeof text !== 'string' || !text.length) return null;
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function buildTextSummary(text, kind) {
  if (typeof text !== 'string' || !text.length) return {};
  const hash = hashText(text);
  const length = text.length;
  if (kind === 'response') {
    return {
      responseTextPreviewRedacted: `[redacted len=${length} sha256=${hash}]`,
      responseTextLength: length,
      responseTextHash: hash
    };
  }
  return {
    messagePreviewRedacted: `[redacted len=${length} sha256=${hash}]`,
    messageTextLength: length,
    messageTextHash: hash
  };
}

function envSetState(value) {
  return typeof value === 'string' && value.trim() ? 'set' : 'unset';
}

function sanitizeString(value, maxLength) {
  if (value == null) return null;
  const str = String(value).replace(/\s+/g, ' ').trim();
  if (!str) return null;
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 200;
  return str.length > limit ? str.slice(0, limit) : str;
}

function sanitizeScalar(key, value) {
  if (value == null) return null;
  if (ARRAY_STRING_KEYS.has(key) && Array.isArray(value)) {
    const items = value
      .map(item => sanitizeString(item, 120))
      .filter(Boolean)
      .slice(0, 8);
    return items.length ? items : null;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return sanitizeString(value, key === 'stackFirstLine' ? 240 : 200);
  return null;
}

function sanitizeEvent(event) {
  if (!isPlainObject(event)) return null;
  const out = {};
  for (const [key, value] of Object.entries(event)) {
    if (!ALLOWED_KEYS.has(key)) continue;
    const sanitized = sanitizeScalar(key, value);
    if (sanitized == null) continue;
    out[key] = sanitized;
  }
  if (!out.timestamp) out.timestamp = new Date().toISOString();
  if (!out.eventKind) return null;
  return out;
}

function sanitizeError(err) {
  if (!err) return { errorType: 'unknown_error', stackFirstLine: null };
  const message = sanitizeString(err && err.message ? err.message : String(err), 200) || 'unknown_error';
  const stack = typeof err.stack === 'string' ? err.stack.split('\n')[0] : null;
  return {
    errorType: message,
    stackFirstLine: sanitizeString(stack, 240)
  };
}

function logEvent(rootDir, event, options) {
  if (!rootDir || !isEnabled(options)) return false;
  const safeEvent = sanitizeEvent(event);
  if (!safeEvent) return false;
  try {
    const filePath = resolveProbeFilePath(rootDir, options);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(safeEvent) + '\n', 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  DEFAULT_PROBE_REL_PATH,
  buildTextSummary,
  envSetState,
  hashText,
  isEnabled,
  logEvent,
  resolveProbeFilePath,
  sanitizeError
};
