'use strict';

const path = require('path');
const crypto = require('crypto');

const ds = require('../core/datastore');
const reportPromotionContract = require('./report_promotion_contract');
const reportPromotionPreview = require('./report_promotion_preview');

const SHADOW_RUNTIME_VERSION = 'vera.report_preview_shadow_runtime.v1';
const SHADOW_EVENT_SCHEMA_VERSION = 'vera.report_preview_shadow_event.v1';
const SHADOW_MODE_ENV = 'VERA_S6E_REPORT_PREVIEW_SHADOW_MODE';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const SHADOW_MODE_OFF = 'off';
const TRACE_RELATIVE_PATH = path.join('runtime', 'rp_report_preview_shadow', 'events.jsonl');
const REPORT_TARGET_SOURCE = 'route_intent_hint_after_validated_semantic_gate';
const LEGACY_RESPONSE_OWNER = 'dispatchResolvedRoute';
const INVOCATION_BOUNDARY = 'post_dispatch_fire_and_forget';
const SHADOW_SOURCE = 'rp_report_preview_shadow';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeShortToken(value, maxLength) {
  const text = normalizeString(value);
  if (!text) return null;
  const bounded = text.slice(0, maxLength || 96);
  return /^[a-z0-9_:-]+$/i.test(bounded) ? bounded : null;
}

function normalizeMode(value) {
  const token = normalizeShortToken(value, 32);
  return token === SHADOW_MODE_TRACE_ONLY ? SHADOW_MODE_TRACE_ONLY : SHADOW_MODE_OFF;
}

function getReportPreviewShadowMode(envOrValue) {
  if (isPlainObject(envOrValue)) {
    return normalizeMode(envOrValue[SHADOW_MODE_ENV]);
  }
  return normalizeMode(envOrValue);
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function readStructuredContextValue(source, directKey) {
  if (!isPlainObject(source)) return null;
  const state = isPlainObject(source.state) ? source.state : null;
  const ctx = isPlainObject(source.ctx) ? source.ctx : null;
  const context = isPlainObject(source.context) ? source.context : null;

  return normalizeString(source[directKey])
    || normalizeString(context && context[directKey])
    || normalizeString(state && state[directKey])
    || normalizeString(ctx && ctx[directKey])
    || null;
}

function resolveContext(source) {
  return {
    rootDir: readStructuredContextValue(source, 'rootDir'),
    userId: readStructuredContextValue(source, 'userId'),
    dateStr: readStructuredContextValue(source, 'dateStr')
  };
}

function resolveRouteIntent(source) {
  const explicit = normalizeShortToken(source && source.routeIntent, 64);
  if (explicit) return explicit;
  const preProjectionRuntime = isPlainObject(source && source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  return normalizeShortToken(preProjectionRuntime && preProjectionRuntime.event && preProjectionRuntime.event.routeIntent, 64);
}

function mapRouteIntentToReportTarget(routeIntent) {
  if (routeIntent === 'report') return 'daily';
  if (routeIntent === 'weekly_report') return 'weekly';
  return 'unknown';
}

function resolveSemanticDecisionInput(source) {
  if (isPlainObject(source && source.semanticDecision)) {
    return { semanticDecision: source.semanticDecision };
  }
  if (isPlainObject(source && source.semanticCapabilitySummary)) {
    return Object.assign({}, source.semanticCapabilitySummary);
  }
  return {};
}

function resolveCapabilityToken(source) {
  const semanticDecision = isPlainObject(source && source.semanticDecision) ? source.semanticDecision : null;
  const semanticSummary = isPlainObject(source && source.semanticCapabilitySummary) ? source.semanticCapabilitySummary : null;
  return normalizeShortToken(
    (semanticDecision && (semanticDecision.capability || semanticDecision.capabilityToken))
    || (semanticSummary && (semanticSummary.capability || semanticSummary.capabilityToken)),
    64
  ) || 'unknown';
}

function shouldWriteTraceForAttempt(source, contractResult) {
  const capabilityToken = resolveCapabilityToken(source);
  if (capabilityToken === 'report_generation') return true;
  return !!(contractResult && contractResult.capability === 'report_generation');
}

function hashRef(prefix, value) {
  const text = normalizeString(value);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

function summarizeMarkdown(markdown) {
  const text = typeof markdown === 'string' ? markdown : '';
  if (!text) {
    return {
      reportObjectPresent: false,
      markdownPresent: false,
      markdownCharCount: 0,
      markdownSha256: null,
      markdownLineCount: 0
    };
  }
  return {
    reportObjectPresent: false,
    markdownPresent: true,
    markdownCharCount: text.length,
    markdownSha256: crypto.createHash('sha256').update(text).digest('hex'),
    markdownLineCount: text.split(/\r?\n/).length
  };
}

function buildPreviewEvidence(previewResult, capture) {
  const safePreview = isPlainObject(previewResult) ? previewResult : {};
  const report = isPlainObject(safePreview.report) ? safePreview.report : {};
  const fullMarkdown = typeof capture.markdown === 'string' ? capture.markdown : '';
  const summary = summarizeMarkdown(fullMarkdown);
  summary.reportObjectPresent = report.objectPresent === true;
  if (report.markdownPresent !== true) {
    summary.markdownPresent = false;
    summary.markdownCharCount = 0;
    summary.markdownSha256 = null;
    summary.markdownLineCount = 0;
  }
  return summary;
}

function createObservedPreviewDeps(deps) {
  const sourceDeps = isPlainObject(deps) ? deps : {};
  const capture = {
    reportObject: null,
    markdown: null
  };
  const observedDeps = Object.assign({}, sourceDeps);

  if (typeof sourceDeps.buildDailyReport === 'function') {
    observedDeps.buildDailyReport = function buildDailyReport(rootDir, userId, dateStr) {
      const reportObject = sourceDeps.buildDailyReport(rootDir, userId, dateStr);
      capture.reportObject = reportObject;
      return reportObject;
    };
  }

  if (typeof sourceDeps.dailyReportMarkdown === 'function') {
    observedDeps.dailyReportMarkdown = function dailyReportMarkdown(reportObject) {
      const markdown = sourceDeps.dailyReportMarkdown(reportObject);
      capture.markdown = typeof markdown === 'string' ? markdown : null;
      return markdown;
    };
  }

  if (typeof sourceDeps.buildWeeklyReport === 'function') {
    observedDeps.buildWeeklyReport = function buildWeeklyReport(rootDir, userId, dateStr) {
      const reportObject = sourceDeps.buildWeeklyReport(rootDir, userId, dateStr);
      capture.reportObject = reportObject;
      return reportObject;
    };
  }

  if (typeof sourceDeps.weeklyReportMarkdown === 'function') {
    observedDeps.weeklyReportMarkdown = function weeklyReportMarkdown(reportObject) {
      const markdown = sourceDeps.weeklyReportMarkdown(reportObject);
      capture.markdown = typeof markdown === 'string' ? markdown : null;
      return markdown;
    };
  }

  return {
    capture,
    deps: observedDeps
  };
}

function buildBaseResult(details) {
  const source = isPlainObject(details) ? details : {};
  return {
    ok: source.ok !== false,
    skipped: source.skipped === true,
    mode: source.mode || SHADOW_MODE_OFF,
    version: SHADOW_RUNTIME_VERSION,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    invocationBoundary: INVOCATION_BOUNDARY,
    legacyResponseOwner: LEGACY_RESPONSE_OWNER,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    traceWritten: source.traceWritten === true,
    tracePath: normalizeString(source.tracePath),
    previewReady: source.previewReady === true,
    contractEligible: source.contractEligible === true,
    reportTarget: source.reportTarget || 'unknown',
    deterministicBoundary: source.deterministicBoundary || 'none',
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeShortToken(source.reason, 120) || 'shadow_disabled',
    resultClass: normalizeShortToken(source.resultClass, 64) || null,
    resultReason: normalizeShortToken(source.resultReason, 120) || null,
    previewEvidence: isPlainObject(source.previewEvidence)
      ? {
          reportObjectPresent: source.previewEvidence.reportObjectPresent === true,
          markdownPresent: source.previewEvidence.markdownPresent === true,
          markdownCharCount: Number.isInteger(source.previewEvidence.markdownCharCount)
            ? source.previewEvidence.markdownCharCount
            : 0,
          markdownSha256: normalizeShortToken(source.previewEvidence.markdownSha256, 80),
          markdownLineCount: Number.isInteger(source.previewEvidence.markdownLineCount)
            ? source.previewEvidence.markdownLineCount
            : 0
        }
      : null
  };
}

function buildReportPreviewShadowEvent(details) {
  const source = isPlainObject(details) ? details : {};
  const context = isPlainObject(source.context) ? source.context : {};
  return {
    schemaVersion: SHADOW_EVENT_SCHEMA_VERSION,
    createdAtUtc: new Date().toISOString(),
    traceId: normalizeShortToken(source.traceId, 120)
      || `rpshadow:${crypto.randomBytes(8).toString('hex')}`,
    eventType: 'report_preview_shadow',
    mode: SHADOW_MODE_TRACE_ONLY,
    source: SHADOW_SOURCE,
    invocationBoundary: INVOCATION_BOUNDARY,
    legacyResponseOwner: LEGACY_RESPONSE_OWNER,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    noExecutor: true,
    noMutation: true,
    userRef: context.userId ? { userHash: hashRef('user', context.userId) } : null,
    dateStr: normalizeString(context.dateStr),
    capability: normalizeShortToken(source.capability, 64) || 'unknown',
    reportTarget: source.reportTarget || 'unknown',
    reportTargetSource: source.reportTarget === 'unknown' ? 'unknown' : REPORT_TARGET_SOURCE,
    contractEligible: source.contractEligible === true,
    previewReady: source.previewReady === true,
    deterministicBoundary: source.deterministicBoundary || 'none',
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeShortToken(source.reason, 120) || 'shadow_disabled',
    durationMs: Number.isInteger(source.durationMs) ? source.durationMs : 0,
    traceWriteOk: true,
    previewEvidence: isPlainObject(source.previewEvidence)
      ? {
          reportObjectPresent: source.previewEvidence.reportObjectPresent === true,
          markdownPresent: source.previewEvidence.markdownPresent === true,
          markdownCharCount: Number.isInteger(source.previewEvidence.markdownCharCount)
            ? source.previewEvidence.markdownCharCount
            : 0,
          markdownSha256: normalizeShortToken(source.previewEvidence.markdownSha256, 80),
          markdownLineCount: Number.isInteger(source.previewEvidence.markdownLineCount)
            ? source.previewEvidence.markdownLineCount
            : 0
        }
      : {
          reportObjectPresent: false,
          markdownPresent: false,
          markdownCharCount: 0,
          markdownSha256: null,
          markdownLineCount: 0
        }
  };
}

function appendReportPreviewShadowEvent(rootDir, event) {
  if (!rootDir || !isPlainObject(event)) {
    return { ok: false, written: false, reason: 'missing_rootdir_for_trace' };
  }

  const tracePath = resolveTraceFilePath(rootDir);
  ds.appendJsonl(tracePath, event);
  return {
    ok: true,
    written: true,
    tracePath,
    event
  };
}

function buildContractInput(source, context, reportTarget) {
  return Object.assign({}, resolveSemanticDecisionInput(source), {
    context: {
      rootDir: context.rootDir,
      userId: context.userId,
      dateStr: context.dateStr
    },
    reportTarget,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false
  });
}

function maybeRunReportPreviewShadow(input, deps, options) {
  const startedAt = Date.now();
  const source = isPlainObject(input) ? input : {};
  const mode = getReportPreviewShadowMode(
    source.shadowMode != null
      ? source.shadowMode
      : (source.reportPreviewShadowMode != null
        ? source.reportPreviewShadowMode
        : (isPlainObject(options) && options.env ? options.env : process.env))
  );

  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return buildBaseResult({
      ok: true,
      skipped: true,
      mode: SHADOW_MODE_OFF,
      reason: 'shadow_disabled',
      resultClass: 'preview_shadow_skipped',
      resultReason: 'shadow_disabled'
    });
  }

  const context = resolveContext(source);
  const routeIntent = resolveRouteIntent(source);
  const reportTarget = mapRouteIntentToReportTarget(routeIntent);
  const contractInput = buildContractInput(source, context, reportTarget);
  const contractResult = reportPromotionContract.evaluateReportPromotionContract(contractInput);
  const traceId = normalizeShortToken(source.traceId || source.requestId, 120);
  const shouldTrace = shouldWriteTraceForAttempt(source, contractResult);

  if (!contractResult || contractResult.eligible !== true) {
    const failureResult = buildBaseResult({
      ok: true,
      skipped: false,
      mode,
      previewReady: false,
      contractEligible: false,
      reportTarget: contractResult && contractResult.reportTarget || reportTarget,
      deterministicBoundary: contractResult && contractResult.deterministicBoundary || 'none',
      failureReasons: contractResult && contractResult.failureReasons || ['contract_ineligible'],
      reason: contractResult && contractResult.reason || 'contract_ineligible',
      resultClass: 'preview_shadow_fail_closed',
      resultReason: contractResult && contractResult.reason || 'contract_ineligible',
      previewEvidence: {
        reportObjectPresent: false,
        markdownPresent: false,
        markdownCharCount: 0,
        markdownSha256: null,
        markdownLineCount: 0
      }
    });

    if (!shouldTrace || !context.rootDir) {
      return failureResult;
    }

    try {
      const event = buildReportPreviewShadowEvent({
        traceId,
        context,
        capability: resolveCapabilityToken(source),
        reportTarget: failureResult.reportTarget,
        contractEligible: false,
        previewReady: false,
        deterministicBoundary: failureResult.deterministicBoundary,
        failureReasons: failureResult.failureReasons,
        reason: failureResult.reason,
        durationMs: Math.max(0, Date.now() - startedAt),
        previewEvidence: failureResult.previewEvidence
      });
      const appendResult = appendReportPreviewShadowEvent(context.rootDir, event);
      return buildBaseResult(Object.assign({}, failureResult, {
        traceWritten: appendResult.written === true,
        tracePath: appendResult.tracePath || null
      }));
    } catch (_err) {
      return failureResult;
    }
  }

  const observedDeps = createObservedPreviewDeps(deps);

  try {
    const previewResult = reportPromotionPreview.buildReportPromotionPreview(
      contractInput,
      observedDeps.deps,
      options
    );
    const previewEvidence = buildPreviewEvidence(previewResult, observedDeps.capture);
    const baseResult = buildBaseResult({
      ok: true,
      skipped: false,
      mode,
      previewReady: previewResult && previewResult.previewReady === true,
      contractEligible: true,
      reportTarget: previewResult && previewResult.reportTarget || contractResult.reportTarget,
      deterministicBoundary: previewResult && previewResult.deterministicBoundary || contractResult.deterministicBoundary,
      failureReasons: previewResult && previewResult.failureReasons || [],
      reason: previewResult && previewResult.reason || 'preview_not_ready',
      resultClass: previewResult && previewResult.previewReady === true
        ? 'preview_shadow_candidate_built'
        : 'preview_shadow_fail_closed',
      resultReason: previewResult && previewResult.reason || 'preview_not_ready',
      previewEvidence
    });

    if (!context.rootDir) {
      return baseResult;
    }

    const event = buildReportPreviewShadowEvent({
      traceId,
      context,
      capability: contractResult.capability,
      reportTarget: baseResult.reportTarget,
      contractEligible: true,
      previewReady: baseResult.previewReady,
      deterministicBoundary: baseResult.deterministicBoundary,
      failureReasons: baseResult.failureReasons,
      reason: baseResult.reason,
      durationMs: Math.max(0, Date.now() - startedAt),
      previewEvidence
    });
    const appendResult = appendReportPreviewShadowEvent(context.rootDir, event);
    return buildBaseResult(Object.assign({}, baseResult, {
      traceWritten: appendResult.written === true,
      tracePath: appendResult.tracePath || null
    }));
  } catch (_err) {
    const errorResult = buildBaseResult({
      ok: false,
      skipped: false,
      mode,
      previewReady: false,
      contractEligible: true,
      reportTarget: contractResult.reportTarget,
      deterministicBoundary: contractResult.deterministicBoundary,
      failureReasons: ['preview_shadow_runtime_error'],
      reason: 'preview_shadow_runtime_error',
      resultClass: 'preview_shadow_error',
      resultReason: 'preview_shadow_runtime_error',
      previewEvidence: {
        reportObjectPresent: false,
        markdownPresent: false,
        markdownCharCount: 0,
        markdownSha256: null,
        markdownLineCount: 0
      }
    });

    if (!context.rootDir) {
      return errorResult;
    }

    try {
      const event = buildReportPreviewShadowEvent({
        traceId,
        context,
        capability: contractResult.capability,
        reportTarget: errorResult.reportTarget,
        contractEligible: true,
        previewReady: false,
        deterministicBoundary: errorResult.deterministicBoundary,
        failureReasons: errorResult.failureReasons,
        reason: errorResult.reason,
        durationMs: Math.max(0, Date.now() - startedAt),
        previewEvidence: errorResult.previewEvidence
      });
      const appendResult = appendReportPreviewShadowEvent(context.rootDir, event);
      return buildBaseResult(Object.assign({}, errorResult, {
        traceWritten: appendResult.written === true,
        tracePath: appendResult.tracePath || null
      }));
    } catch (_traceErr) {
      return errorResult;
    }
  }
}

module.exports = {
  SHADOW_RUNTIME_VERSION,
  SHADOW_EVENT_SCHEMA_VERSION,
  SHADOW_MODE_ENV,
  SHADOW_MODE_TRACE_ONLY,
  SHADOW_MODE_OFF,
  TRACE_RELATIVE_PATH,
  REPORT_TARGET_SOURCE,
  getReportPreviewShadowMode,
  resolveTraceFilePath,
  buildReportPreviewShadowEvent,
  appendReportPreviewShadowEvent,
  maybeRunReportPreviewShadow
};
