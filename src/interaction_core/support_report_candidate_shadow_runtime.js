'use strict';

// ORCH-3B: Support/report candidate shadow dispatcher.
// Handles dispatch to report or support side based on capabilityToken.
// Support side: trace comparison only (no new LLM call in ORCH-3B scope).
// Report side: delegated to report_candidate_shadow_runtime (stub/hold).
// Default-off for both sides. No writes, no T-Core, no executor, no mutation.

const path = require('path');
const crypto = require('crypto');
const ds = require('../core/datastore');
const semanticCapabilityShadowRuntime = require('./semantic_capability_shadow_runtime');
const reportCandidateShadowRuntime = require('./report_candidate_shadow_runtime');

const SUPPORT_CANDIDATE_SHADOW_SCHEMA_VERSION = 'vera.support_candidate_shadow.v1';
const SUPPORT_CANDIDATE_SHADOW_MODE_ENV = 'VERA_S6E_SUPPORT_CANDIDATE_SHADOW_MODE';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const ACCEPTED_SUPPORT_CAPABILITY_TOKEN = 'no_write_conversation_support';
const ACCEPTED_DECISION_STATUS = 'validated';
const ACCEPTED_PROVENANCE = 'validated_semantic_capability_decision';
const SUPPORT_TRACE_RELATIVE_PATH = path.join('runtime', 's6e_support_candidate_shadow', 'events.jsonl');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeShortToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const token = value.trim().toLowerCase().replace(/\s+/g, '_');
  return /^[a-z0-9_:-]{1,64}$/.test(token) ? token : null;
}

function getSupportShadowMode(explicitMode) {
  const raw = explicitMode != null
    ? explicitMode
    : process.env[SUPPORT_CANDIDATE_SHADOW_MODE_ENV];
  return normalizeShortToken(raw) === SHADOW_MODE_TRACE_ONLY
    ? SHADOW_MODE_TRACE_ONLY
    : 'disabled';
}

function buildSupportTraceId() {
  return 'scand:no_write_conversation_support_' + crypto.randomBytes(8).toString('hex');
}

function resolveSuportTraceFilePath(rootDir) {
  return path.join(rootDir, SUPPORT_TRACE_RELATIVE_PATH);
}

function extractSemanticCapabilitySummary(source) {
  if (isPlainObject(source.semanticCapabilitySummary)) {
    return source.semanticCapabilitySummary;
  }
  const precomputed = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  return precomputed && isPlainObject(precomputed.semanticCapabilitySummary)
    ? precomputed.semanticCapabilitySummary
    : null;
}

function readSafeContextString(value) {
  return typeof value === 'string' && value ? value : null;
}

function resolveCandidateContext(source) {
  const state = isPlainObject(source.state) ? source.state : null;
  const ctx = isPlainObject(source.ctx) ? source.ctx : null;
  return {
    userId: readSafeContextString(state && state.userId)
      || readSafeContextString(ctx && ctx.userId)
      || null,
    dateStr: readSafeContextString(state && state.dateStr)
      || readSafeContextString(ctx && ctx.dateStr)
      || null
  };
}

function evaluateSupportCandidateShadow(args) {
  const source = isPlainObject(args) ? args : {};
  const mode = getSupportShadowMode(source.supportShadowMode != null ? source.supportShadowMode : null);

  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return { ok: true, evaluated: false, reason: 'shadow_disabled' };
  }

  const semanticCapabilitySummary = extractSemanticCapabilitySummary(source);
  if (!semanticCapabilitySummary) {
    return { ok: true, evaluated: false, reason: 'no_semantic_capability_summary' };
  }

  const validation = semanticCapabilityShadowRuntime.validateSemanticCapabilitySummary(
    semanticCapabilitySummary
  );
  if (!validation.ok) {
    return { ok: true, evaluated: false, reason: 'invalid_semantic_capability_summary' };
  }

  const normalized = validation.normalizedSummary;

  if (normalized.capabilityToken !== ACCEPTED_SUPPORT_CAPABILITY_TOKEN) {
    return { ok: true, evaluated: false, reason: 'capability_token_not_support' };
  }
  if (normalized.decisionStatus !== ACCEPTED_DECISION_STATUS) {
    return { ok: true, evaluated: false, reason: 'decision_status_not_validated' };
  }

  const legacyResponseTypeRef = normalizeShortToken(source.legacyResponseType);

  const record = {
    schemaVersion: SUPPORT_CANDIDATE_SHADOW_SCHEMA_VERSION,
    createdAtUtc: new Date().toISOString(),
    traceId: buildSupportTraceId(),
    capabilityToken: ACCEPTED_SUPPORT_CAPABILITY_TOKEN,
    provenanceToken: ACCEPTED_PROVENANCE,
    candidateKind: 'support_quality_trace_comparison',
    evaluated: true,
    resultClass: 'trace_comparison_only',
    resultReason: 'support_lm_candidate_deferred_to_orch3c',
    legacyResponseTypeRef: legacyResponseTypeRef || null,
    noWrite: true,
    noExecutor: true,
    noMutation: true,
    forbiddenFieldCount: 0,
    safetyClass: 'shadow_only_non_executing',
    decisionStatus: normalized.decisionStatus,
    confidenceBand: normalized.confidenceBand,
    sourceRef: normalized.sourceRef
  };

  const rootDir = typeof source.rootDir === 'string' && source.rootDir ? source.rootDir : null;
  if (rootDir) {
    try {
      ds.appendJsonl(resolveSuportTraceFilePath(rootDir), record);
    } catch (err) {
      return {
        ok: false,
        evaluated: true,
        resultClass: record.resultClass,
        reason: 'trace_write_error',
        errorToken: normalizeShortToken((err && err.message) || 'unknown') || 'write_error',
        noWrite: true,
        noExecutor: true,
        noMutation: true
      };
    }
  }

  return {
    ok: true,
    evaluated: true,
    resultClass: record.resultClass,
    resultReason: record.resultReason,
    safetyClass: record.safetyClass,
    capabilityToken: record.capabilityToken,
    noWrite: true,
    noExecutor: true,
    noMutation: true
  };
}

function maybeRunSupportReportCandidateShadow(args) {
  const source = isPlainObject(args) ? args : {};

  const preProjectionRuntime = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;

  if (!preProjectionRuntime || preProjectionRuntime.evaluated !== true) {
    return { ok: true, evaluated: false, reason: 'no_evaluated_precomputed_runtime' };
  }

  const semanticCapabilitySummary = isPlainObject(preProjectionRuntime.semanticCapabilitySummary)
    ? preProjectionRuntime.semanticCapabilitySummary
    : null;

  if (!semanticCapabilitySummary) {
    return { ok: true, evaluated: false, reason: 'no_semantic_capability_summary' };
  }

  const capabilityToken = typeof semanticCapabilitySummary.capabilityToken === 'string'
    ? semanticCapabilitySummary.capabilityToken
    : null;

  const rootDir = isPlainObject(source.ctx) && typeof source.ctx.rootDir === 'string'
    ? source.ctx.rootDir
    : null;

  const candidateContext = resolveCandidateContext(source);
  const userId = candidateContext.userId;
  const dateStr = candidateContext.dateStr;

  if (capabilityToken === 'report_generation') {
    return reportCandidateShadowRuntime.evaluateReportCandidateShadow({
      rootDir,
      userId,
      dateStr,
      semanticCapabilitySummary
    });
  }

  if (capabilityToken === 'no_write_conversation_support') {
    return evaluateSupportCandidateShadow({
      rootDir,
      semanticCapabilitySummary
    });
  }

  return { ok: true, evaluated: false, reason: 'unknown_or_insufficient_capability_token' };
}

module.exports = {
  SUPPORT_CANDIDATE_SHADOW_SCHEMA_VERSION,
  SUPPORT_CANDIDATE_SHADOW_MODE_ENV,
  SHADOW_MODE_TRACE_ONLY,
  SUPPORT_TRACE_RELATIVE_PATH,
  ACCEPTED_SUPPORT_CAPABILITY_TOKEN,
  ACCEPTED_PROVENANCE,
  getSupportShadowMode,
  resolveSuportTraceFilePath,
  evaluateSupportCandidateShadow,
  maybeRunSupportReportCandidateShadow
};
