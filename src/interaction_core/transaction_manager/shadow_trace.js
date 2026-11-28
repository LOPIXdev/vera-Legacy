'use strict';

const crypto = require('crypto');
const path = require('path');

const ds = require('../../core/datastore');

const SHADOW_MODE_OFF = 'off';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const ALLOWED_SHADOW_MODES = new Set([
  SHADOW_MODE_OFF,
  SHADOW_MODE_TRACE_ONLY
]);

function normalizeText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 64).toLowerCase();
  return /^[a-z0-9_:-]+$/.test(bounded) ? bounded : null;
}

function normalizeShadowMode(value) {
  const token = normalizeToken(value, 32);
  return ALLOWED_SHADOW_MODES.has(token) ? token : SHADOW_MODE_OFF;
}

function getShadowMode(explicitMode) {
  if (explicitMode != null) return normalizeShadowMode(explicitMode);
  return normalizeShadowMode(process.env.VERA_TCORE_SHADOW_MODE);
}

function traceFilePath(rootDir) {
  return path.join(rootDir, 'runtime', 'traces', 'tcore_shadow', 'transaction_manager_trace.jsonl');
}

function buildTraceId(fields) {
  const safeFields = fields && typeof fields === 'object' ? fields : {};
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({
    timestamp: normalizeText(safeFields.timestamp) || '',
    modality: normalizeToken(safeFields.modality, 16) || '',
    effectiveModality: normalizeToken(safeFields.effectiveModality, 16) || '',
    semanticClass: normalizeToken(safeFields.semanticClass, 64) || '',
    routeToken: normalizeToken(safeFields.routeToken, 64) || '',
    operationStatus: normalizeToken(safeFields.operationStatus, 16) || '',
    blockedReason: normalizeToken(safeFields.blockedReason, 64) || '',
    holdReason: normalizeToken(safeFields.holdReason, 64) || ''
  }));
  return 'tcore_trace_' + hash.digest('hex').slice(0, 20);
}

function normalizeTraceOperation(value) {
  const token = normalizeToken(value, 16);
  return token === 'blocked' || token === 'hold' ? token : 'noop';
}

function buildSanitizedTraceEntry(fields) {
  const safeFields = fields && typeof fields === 'object' ? fields : {};
  const entry = {
    timestamp: normalizeText(safeFields.timestamp) || new Date().toISOString(),
    traceId: normalizeToken(safeFields.traceId, 64) || buildTraceId(safeFields),
    modality: normalizeToken(safeFields.modality, 16) || 'unknown',
    effectiveModality: normalizeToken(safeFields.effectiveModality, 16) || 'unknown',
    semanticClass: normalizeToken(safeFields.semanticClass, 64),
    routeToken: normalizeToken(safeFields.routeToken, 64),
    operation: normalizeTraceOperation(safeFields.operationStatus),
    operationStatus: normalizeTraceOperation(safeFields.operationStatus),
    blockedReason: normalizeToken(safeFields.blockedReason, 64),
    holdReason: normalizeToken(safeFields.holdReason, 64)
  };

  if (!entry.semanticClass) delete entry.semanticClass;
  if (!entry.routeToken) delete entry.routeToken;
  if (!entry.blockedReason) delete entry.blockedReason;
  if (!entry.holdReason) delete entry.holdReason;
  return entry;
}

function recordShadowTrace(fields) {
  const safeFields = fields && typeof fields === 'object' ? fields : {};
  const mode = getShadowMode(safeFields.shadowMode);
  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return {
      ok: true,
      mode,
      written: false
    };
  }

  try {
    const rootDir = normalizeText(safeFields.rootDir);
    if (!rootDir) {
      return {
        ok: false,
        mode,
        written: false,
        errorToken: 'missing_root_dir'
      };
    }
    const tracePath = traceFilePath(rootDir);
    const entry = buildSanitizedTraceEntry(safeFields);
    ds.appendJsonl(tracePath, entry);
    return {
      ok: true,
      mode,
      written: true,
      tracePath
    };
  } catch (_err) {
    return {
      ok: false,
      mode,
      written: false,
      errorToken: 'trace_write_failed'
    };
  }
}

module.exports = {
  SHADOW_MODE_OFF,
  SHADOW_MODE_TRACE_ONLY,
  getShadowMode,
  traceFilePath,
  buildTraceId,
  buildSanitizedTraceEntry,
  recordShadowTrace
};
