'use strict';

// ORCH-3H: Non-blocking async candidate worker.
// Default-off. Gate: VERA_S6E_ASYNC_CANDIDATE_WORKER_MODE=trace_only.
// Invoked fire-and-forget after legacy response selection/dispatch boundary.
// Never mutates response, ctx, state, route, pending, canonical, report, profile, or outbox.
// All errors caught internally. Fails closed. Trace-only.

const path = require('path');
const crypto = require('crypto');
const ds = require('../core/datastore');
const semanticCapabilityShadowRuntime = require('./semantic_capability_shadow_runtime');
const reportCandidateShadowRuntime = require('./report_candidate_shadow_runtime');
const reportPreviewShadowRuntime = require('./report_preview_shadow_runtime');
const reportPromotionDecisionShadowRuntime = require('./report_promotion_decision_shadow_runtime');
const supportReportCandidateShadowRuntime = require('./support_report_candidate_shadow_runtime');

let _reportsModule = null;
function _loadReportsModule() {
  if (_reportsModule === null) {
    try { _reportsModule = require('../modules/reports'); } catch (_err) { _reportsModule = false; }
  }
  return _reportsModule || null;
}

const ASYNC_WORKER_SCHEMA_VERSION = 'vera.async_candidate_worker.v1';
const ASYNC_WORKER_MODE_ENV = 'VERA_S6E_ASYNC_CANDIDATE_WORKER_MODE';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const TRACE_RELATIVE_PATH = path.join('runtime', 's6e_async_candidate_worker', 'events.jsonl');
const INTERNAL_TIMEOUT_MS = 8000;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeShortToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const token = value.trim().toLowerCase().replace(/\s+/g, '_');
  return /^[a-z0-9_:-]{1,64}$/.test(token) ? token : null;
}

function getWorkerMode(explicitMode) {
  const raw = explicitMode != null
    ? explicitMode
    : process.env[ASYNC_WORKER_MODE_ENV];
  return normalizeShortToken(raw) === SHADOW_MODE_TRACE_ONLY
    ? SHADOW_MODE_TRACE_ONLY
    : 'disabled';
}

function buildTraceId() {
  return 'acw:async_candidate_worker_' + crypto.randomBytes(8).toString('hex');
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function extractSemanticSummary(preProjectionRuntime) {
  if (!isPlainObject(preProjectionRuntime) || preProjectionRuntime.evaluated !== true) return null;
  const summary = preProjectionRuntime.semanticCapabilitySummary;
  return isPlainObject(summary) ? summary : null;
}

function resolveRootDir(ctx) {
  return isPlainObject(ctx) && typeof ctx.rootDir === 'string' && ctx.rootDir
    ? ctx.rootDir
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

function resolveRouteIntent(source, preProjectionRuntime) {
  const explicitRouteIntent = isPlainObject(source) && typeof source.routeIntent === 'string'
    ? source.routeIntent
    : null;
  if (explicitRouteIntent) return explicitRouteIntent;
  if (isPlainObject(preProjectionRuntime) && isPlainObject(preProjectionRuntime.event)) {
    if (typeof preProjectionRuntime.event.routeIntent === 'string') {
      return preProjectionRuntime.event.routeIntent;
    }
    const semanticCandidates = isPlainObject(preProjectionRuntime.event.semanticCandidates)
      ? preProjectionRuntime.event.semanticCandidates
      : null;
    const reportCandidate = semanticCandidates && isPlainObject(semanticCandidates.reportCandidate)
      ? semanticCandidates.reportCandidate
      : null;
    if (typeof (reportCandidate && reportCandidate.summary) === 'string') {
      if (reportCandidate.summary === 'report') return 'report';
      if (reportCandidate.summary === 'weekly_report') return 'weekly_report';
    }
  }
  return null;
}

function buildReportPreviewShadowDeps(injectedDeps) {
  if (isPlainObject(injectedDeps)) return injectedDeps;
  const reportsModule = _loadReportsModule();
  if (!reportsModule) return {};
  return {
    buildDailyReport: reportsModule.buildDailyReport,
    dailyReportMarkdown: reportsModule.dailyReportMarkdown,
    buildWeeklyReport: reportsModule.buildWeeklyReport,
    weeklyReportMarkdown: reportsModule.weeklyReportMarkdown
  };
}

function resolveReportPreviewShadowModeInput(source) {
  const safeSource = isPlainObject(source) ? source : {};
  const ctx = isPlainObject(safeSource.ctx) ? safeSource.ctx : {};
  if (ctx.reportPreviewShadowMode != null) {
    return ctx.reportPreviewShadowMode;
  }
  if (safeSource.reportPreviewShadowMode != null) {
    return safeSource.reportPreviewShadowMode;
  }
  return process.env;
}

function maybeRunReportPreviewShadowSidecar(source, rootDir, candidateContext, preProjectionRuntime, semanticCapabilitySummary) {
  const safeSource = isPlainObject(source) ? source : {};
  const ctx = isPlainObject(safeSource.ctx) ? safeSource.ctx : {};
  const previewShadowRuntime = safeSource.reportPreviewShadowRuntime || reportPreviewShadowRuntime;
  if (!previewShadowRuntime
    || typeof previewShadowRuntime.getReportPreviewShadowMode !== 'function'
    || typeof previewShadowRuntime.maybeRunReportPreviewShadow !== 'function') {
    return null;
  }

  const previewMode = previewShadowRuntime.getReportPreviewShadowMode(
    resolveReportPreviewShadowModeInput(safeSource)
  );
  if (previewMode !== previewShadowRuntime.SHADOW_MODE_TRACE_ONLY) {
    return null;
  }

  const previewDeps = buildReportPreviewShadowDeps(safeSource.reportPreviewShadowDeps);
  const previewOptions = isPlainObject(safeSource.reportPreviewShadowOptions)
    ? safeSource.reportPreviewShadowOptions
    : {};

  return previewShadowRuntime.maybeRunReportPreviewShadow({
    shadowMode: previewMode,
    rootDir,
    userId: candidateContext.userId,
    dateStr: candidateContext.dateStr,
    routeIntent: resolveRouteIntent(source, preProjectionRuntime),
    semanticCapabilitySummary,
    preProjectionSemanticCapabilityRuntime: preProjectionRuntime,
    ctx: safeSource.ctx,
    state: safeSource.state,
    traceId: safeSource.traceId || safeSource.requestId || null
  }, previewDeps, previewOptions);
}

function resolveReportPromotionModeInput(source) {
  const safeSource = isPlainObject(source) ? source : {};
  const ctx = isPlainObject(safeSource.ctx) ? safeSource.ctx : {};
  if (ctx.reportPromotionMode != null) {
    return ctx.reportPromotionMode;
  }
  if (safeSource.reportPromotionMode != null) {
    return safeSource.reportPromotionMode;
  }
  return process.env;
}

function maybeRunReportPromotionDecisionSidecar(source, rootDir, candidateContext, preProjectionRuntime, semanticCapabilitySummary) {
  const safeSource = isPlainObject(source) ? source : {};
  const decisionRuntime = safeSource.reportPromotionDecisionShadowRuntime || reportPromotionDecisionShadowRuntime;
  if (!decisionRuntime
    || typeof decisionRuntime.getReportPromotionDecisionShadowMode !== 'function'
    || typeof decisionRuntime.maybeRunReportPromotionShadowDecision !== 'function') {
    return null;
  }

  const promotionMode = decisionRuntime.getReportPromotionDecisionShadowMode(
    resolveReportPromotionModeInput(safeSource)
  );
  if (promotionMode !== decisionRuntime.MODE_SHADOW_DECISION) {
    return null;
  }

  const decisionDeps = buildReportPreviewShadowDeps(safeSource.reportPromotionDecisionDeps);
  const decisionOptions = isPlainObject(safeSource.reportPromotionDecisionOptions)
    ? safeSource.reportPromotionDecisionOptions
    : {};

  return decisionRuntime.maybeRunReportPromotionShadowDecision({
    mode: promotionMode,
    rootDir,
    userId: candidateContext.userId,
    dateStr: candidateContext.dateStr,
    routeIntent: resolveRouteIntent(source, preProjectionRuntime),
    semanticCapabilitySummary,
    preProjectionSemanticCapabilityRuntime: preProjectionRuntime,
    ctx: safeSource.ctx,
    state: safeSource.state,
    traceId: safeSource.traceId || safeSource.requestId || null
  }, decisionDeps, decisionOptions);
}

function writeWorkerTraceRecord(rootDir, record) {
  if (!rootDir) return false;
  try {
    ds.appendJsonl(resolveTraceFilePath(rootDir), record);
    return true;
  } catch (_err) {
    return false;
  }
}

function buildWorkerTraceRecord(details) {
  const source = isPlainObject(details) ? details : {};
  return {
    schemaVersion: ASYNC_WORKER_SCHEMA_VERSION,
    createdAtUtc: new Date().toISOString(),
    traceId: buildTraceId(),
    capabilityToken: normalizeShortToken(source.capabilityToken) || 'unknown',
    resultClass: normalizeShortToken(source.resultClass) || 'unknown',
    resultReason: normalizeShortToken(source.resultReason) || 'unknown',
    candidateResultClass: normalizeShortToken(source.candidateResultClass) || null,
    candidateResultReason: normalizeShortToken(source.candidateResultReason) || null,
    evaluated: true,
    workerEvaluated: true,
    candidateEvaluated: source.candidateEvaluated === true,
    noWrite: true,
    noExecutor: true,
    noMutation: true,
    safetyClass: 'shadow_only_non_executing',
    invocationBoundary: 'post_dispatch_fire_and_forget'
  };
}

function buildWorkerResult(details) {
  const source = isPlainObject(details) ? details : {};
  return {
    ok: source.ok !== false,
    evaluated: source.evaluated === true,
    workerEvaluated: true,
    candidateEvaluated: source.candidateEvaluated === true,
    capabilityToken: normalizeShortToken(source.capabilityToken) || null,
    resultClass: normalizeShortToken(source.resultClass) || null,
    resultReason: normalizeShortToken(source.resultReason) || null,
    reason: normalizeShortToken(source.reason) || null,
    candidateResult: isPlainObject(source.candidateResult)
      ? {
          resultClass: normalizeShortToken(source.candidateResult.resultClass) || null,
          resultReason: normalizeShortToken(source.candidateResult.resultReason) || null,
          evaluated: source.candidateResult.evaluated === true,
          noWrite: true,
          noExecutor: true,
          noMutation: true
        }
      : null,
    noWrite: true,
    noExecutor: true,
    noMutation: true
  };
}

async function runAsyncCandidateWork(args) {
  const source = isPlainObject(args) ? args : {};
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  const workerMode = getWorkerMode(ctx.asyncCandidateWorkerMode != null ? ctx.asyncCandidateWorkerMode : null);

  if (workerMode !== SHADOW_MODE_TRACE_ONLY) {
    return { ok: true, evaluated: false, reason: 'disabled' };
  }

  const rootDir = resolveRootDir(ctx);
  const preProjectionRuntime = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;

  if (!preProjectionRuntime) {
    const record = buildWorkerTraceRecord({
      resultClass: 'worker_invoked_prerequisite_missing',
      resultReason: 'missing_pre_projection_semantic_runtime',
      candidateResultClass: 'not_attempted',
      candidateResultReason: 'missing_pre_projection_semantic_runtime',
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  if (preProjectionRuntime.evaluated !== true) {
    const record = buildWorkerTraceRecord({
      resultClass: 'worker_invoked_prerequisite_missing',
      resultReason: 'semantic_runtime_not_evaluated',
      candidateResultClass: 'not_attempted',
      candidateResultReason: 'semantic_runtime_not_evaluated',
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  const semanticCapabilitySummary = extractSemanticSummary(preProjectionRuntime);
  if (!semanticCapabilitySummary) {
    const record = buildWorkerTraceRecord({
      resultClass: 'worker_invoked_prerequisite_missing',
      resultReason: 'missing_semantic_capability_summary',
      candidateResultClass: 'not_attempted',
      candidateResultReason: 'missing_semantic_capability_summary',
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  const validation = semanticCapabilityShadowRuntime.validateSemanticCapabilitySummary(semanticCapabilitySummary);
  if (!validation.ok || !validation.normalizedSummary) {
    const record = buildWorkerTraceRecord({
      resultClass: 'worker_invoked_prerequisite_rejected',
      resultReason: 'semantic_summary_not_validated',
      candidateResultClass: 'not_attempted',
      candidateResultReason: 'semantic_summary_not_validated',
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  const normalized = validation.normalizedSummary;
  if (normalized.decisionStatus !== 'validated') {
    const resultReason = normalized.decisionStatus === 'fail_closed'
      ? 'fail_closed_semantic_summary'
      : 'semantic_summary_not_validated';
    const record = buildWorkerTraceRecord({
      capabilityToken: normalized.capabilityToken,
      resultClass: 'worker_invoked_prerequisite_rejected',
      resultReason,
      candidateResultClass: 'not_attempted',
      candidateResultReason: resultReason,
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      capabilityToken: normalized.capabilityToken,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  const candidateContext = resolveCandidateContext(source);
  const userId = candidateContext.userId;
  const dateStr = candidateContext.dateStr;
  const capabilityToken = normalized.capabilityToken;

  let candidateResult;
  if (capabilityToken === 'report_generation') {
    candidateResult = reportCandidateShadowRuntime.evaluateReportCandidateShadow({
      shadowMode: SHADOW_MODE_TRACE_ONLY,
      rootDir,
      userId,
      dateStr,
      semanticCapabilitySummary
    });
    try {
      maybeRunReportPreviewShadowSidecar(
        source,
        rootDir,
        candidateContext,
        preProjectionRuntime,
        semanticCapabilitySummary
      );
    } catch (_previewErr) {
      // preview shadow sidecar must never affect existing candidate behavior
    }
    try {
      maybeRunReportPromotionDecisionSidecar(
        source,
        rootDir,
        candidateContext,
        preProjectionRuntime,
        semanticCapabilitySummary
      );
    } catch (_promotionDecisionErr) {
      // promotion decision shadow sidecar must never affect candidate behavior
    }
  } else if (capabilityToken === 'no_write_conversation_support') {
    candidateResult = supportReportCandidateShadowRuntime.evaluateSupportCandidateShadow({
      supportShadowMode: SHADOW_MODE_TRACE_ONLY,
      rootDir,
      semanticCapabilitySummary
    });
  } else {
    const record = buildWorkerTraceRecord({
      capabilityToken,
      resultClass: 'worker_invoked_prerequisite_rejected',
      resultReason: 'unsupported_capability_token',
      candidateResultClass: 'not_attempted',
      candidateResultReason: 'unsupported_capability_token',
      candidateEvaluated: false
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      evaluated: false,
      candidateEvaluated: false,
      capabilityToken,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason
    });
  }

  const candidateEvaluated = !!(candidateResult && candidateResult.evaluated);
  const candidateResultClass = (candidateResult && candidateResult.resultClass) || 'candidate_error';
  const candidateResultReason = (candidateResult && (
    candidateResult.resultReason
    || candidateResult.reason
  )) || 'candidate_error_sanitized';

  if (!candidateResult || candidateResult.ok !== true) {
    const record = buildWorkerTraceRecord({
      capabilityToken,
      resultClass: 'worker_invoked_candidate_failed_closed',
      resultReason: 'candidate_error_sanitized',
      candidateResultClass,
      candidateResultReason,
      candidateEvaluated
    });
    writeWorkerTraceRecord(rootDir, record);
    return buildWorkerResult({
      ok: false,
      evaluated: false,
      candidateEvaluated,
      capabilityToken,
      resultClass: record.resultClass,
      resultReason: record.resultReason,
      reason: record.resultReason,
      candidateResult
    });
  }

  const record = buildWorkerTraceRecord({
    capabilityToken,
    resultClass: 'worker_invoked_candidate_attempted',
    resultReason: candidateResultClass,
    candidateResultClass,
    candidateResultReason,
    candidateEvaluated
  });
  writeWorkerTraceRecord(rootDir, record);

  return buildWorkerResult({
    evaluated: true,
    candidateEvaluated,
    capabilityToken,
    resultClass: record.resultClass,
    resultReason: record.resultReason,
    candidateResult
  });
}

async function maybeRunAsyncCandidateWorker(args) {
  try {
    return await runAsyncCandidateWork(args);
  } catch (_err) {
    try {
      const source = isPlainObject(args) ? args : {};
      const ctx = isPlainObject(source.ctx) ? source.ctx : {};
      const workerMode = getWorkerMode(ctx.asyncCandidateWorkerMode != null ? ctx.asyncCandidateWorkerMode : null);
      if (workerMode === SHADOW_MODE_TRACE_ONLY) {
        const record = buildWorkerTraceRecord({
          resultClass: 'worker_invoked_candidate_failed_closed',
          resultReason: 'candidate_error_sanitized',
          candidateResultClass: 'candidate_error',
          candidateResultReason: 'candidate_error_sanitized',
          candidateEvaluated: false
        });
        writeWorkerTraceRecord(resolveRootDir(ctx), record);
      }
    } catch (_traceErr) {
      // worker trace failure must not propagate
    }
    return buildWorkerResult({
      ok: false,
      evaluated: false,
      candidateEvaluated: false,
      resultClass: 'worker_invoked_candidate_failed_closed',
      resultReason: 'candidate_error_sanitized',
      reason: 'worker_error_fail_closed'
    });
  }
}

module.exports = {
  ASYNC_WORKER_SCHEMA_VERSION,
  ASYNC_WORKER_MODE_ENV,
  SHADOW_MODE_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  INTERNAL_TIMEOUT_MS,
  getWorkerMode,
  resolveTraceFilePath,
  maybeRunAsyncCandidateWorker
};
