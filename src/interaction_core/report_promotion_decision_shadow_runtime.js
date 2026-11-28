'use strict';

// RP-11: Runtime shadow wrapper for the RP-10 promotion decision owner.
// Default-off. Gate: VERA_RP_REPORT_PROMOTION_MODE=shadow_decision.
// Invoked fire-and-forget via async_candidate_worker after the legacy response boundary.
// Never changes the live response, never activates promote mode, never writes report markdown.
// promoteNow and promotionAuthorized are unconditionally false in all code paths.
// Trace: runtime/rp_report_promotion_shadow_decision/events.jsonl (bounded, privacy-safe).

const path = require('path');
const crypto = require('crypto');

const ds = require('../core/datastore');
const reportPromotionDecisionOwner = require('./report_promotion_decision_owner');

const DECISION_SHADOW_RUNTIME_VERSION = 'vera.report_promotion_decision_shadow_runtime.v1';
const DECISION_SHADOW_EVENT_SCHEMA_VERSION = 'vera.report_promotion_decision_shadow_event.v1';
const PROMOTION_GATE_ENV = reportPromotionDecisionOwner.PROMOTION_GATE_ENV;
const MODE_OFF = reportPromotionDecisionOwner.MODE_OFF;
const MODE_SHADOW_DECISION = reportPromotionDecisionOwner.MODE_SHADOW_DECISION;
const TRACE_RELATIVE_PATH = path.join('runtime', 'rp_report_promotion_shadow_decision', 'events.jsonl');
const LEGACY_RESPONSE_OWNER = 'dispatchResolvedRoute';
const INVOCATION_BOUNDARY = 'post_dispatch_fire_and_forget';
const DECISION_SOURCE = 'rp_report_promotion_shadow_decision';
const REPORT_TARGET_SOURCE = 'route_intent_hint_after_validated_semantic_gate';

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
  return token === MODE_SHADOW_DECISION ? MODE_SHADOW_DECISION : MODE_OFF;
}

function getReportPromotionDecisionShadowMode(envOrValue) {
  if (isPlainObject(envOrValue)) {
    return normalizeMode(envOrValue[PROMOTION_GATE_ENV]);
  }
  return normalizeMode(envOrValue);
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function resolveContext(source) {
  const state = isPlainObject(source.state) ? source.state : {};
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  const context = isPlainObject(source.context) ? source.context : {};
  return {
    rootDir: normalizeString(source.rootDir)
      || normalizeString(context.rootDir)
      || normalizeString(state.rootDir)
      || normalizeString(ctx.rootDir)
      || null,
    userId: normalizeString(source.userId)
      || normalizeString(context.userId)
      || normalizeString(state.userId)
      || normalizeString(ctx.userId)
      || null,
    dateStr: normalizeString(source.dateStr)
      || normalizeString(context.dateStr)
      || normalizeString(state.dateStr)
      || normalizeString(ctx.dateStr)
      || null
  };
}

function resolveRouteIntent(source) {
  const explicit = normalizeShortToken(source && source.routeIntent, 64);
  if (explicit) return explicit;
  const preProjectionRuntime = isPlainObject(source && source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  return normalizeShortToken(
    preProjectionRuntime && preProjectionRuntime.event && preProjectionRuntime.event.routeIntent,
    64
  );
}

function mapRouteIntentToReportTarget(routeIntent) {
  if (routeIntent === 'report') return 'daily';
  if (routeIntent === 'weekly_report') return 'weekly';
  return 'unknown';
}

function resolveSemanticDecisionInput(source) {
  if (isPlainObject(source.semanticDecision)) return source.semanticDecision;
  if (isPlainObject(source.semanticCapabilitySummary)) return source.semanticCapabilitySummary;
  return null;
}

function buildDecisionOwnerInput(source, context, reportTarget) {
  return {
    mode: MODE_SHADOW_DECISION,
    context: {
      rootDir: context.rootDir,
      userId: context.userId,
      dateStr: context.dateStr
    },
    reportTarget,
    semanticDecision: resolveSemanticDecisionInput(source),
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false
  };
}

function hashRef(prefix, value) {
  const text = normalizeString(value);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

function buildBaseResult(details) {
  const source = isPlainObject(details) ? details : {};
  const previewSrc = isPlainObject(source.preview) ? source.preview : {};
  return {
    ok: source.ok !== false,
    skipped: source.skipped === true,
    mode: source.mode || MODE_OFF,
    version: DECISION_SHADOW_RUNTIME_VERSION,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    promoteNow: false,
    promotionAuthorized: false,
    invocationBoundary: INVOCATION_BOUNDARY,
    legacyResponseOwner: LEGACY_RESPONSE_OWNER,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    traceWritten: source.traceWritten === true,
    tracePath: normalizeString(source.tracePath),
    decisionComputed: source.decisionComputed === true,
    eligible: source.eligible === true,
    wouldPromote: source.wouldPromote === true,
    capability: normalizeShortToken(source.capability, 64) || 'unknown',
    reportTarget: normalizeShortToken(source.reportTarget, 32) || 'unknown',
    deterministicBoundary: normalizeShortToken(source.deterministicBoundary, 64) || 'none',
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeShortToken(source.reason, 120) || 'decision_not_computed',
    preview: {
      previewReady: previewSrc.previewReady === true,
      reportObjectPresent: previewSrc.reportObjectPresent === true,
      markdownPresent: previewSrc.markdownPresent === true,
      markdownCharCount: Number.isInteger(previewSrc.markdownCharCount) ? previewSrc.markdownCharCount : 0,
      markdownSha256: normalizeShortToken(previewSrc.markdownSha256, 80),
      markdownLineCount: Number.isInteger(previewSrc.markdownLineCount) ? previewSrc.markdownLineCount : 0
    }
  };
}

function buildReportPromotionShadowDecisionEvent(details) {
  const source = isPlainObject(details) ? details : {};
  const context = isPlainObject(source.context) ? source.context : {};
  const previewSrc = isPlainObject(source.preview) ? source.preview : {};
  return {
    schemaVersion: DECISION_SHADOW_EVENT_SCHEMA_VERSION,
    createdAtUtc: new Date().toISOString(),
    traceId: normalizeShortToken(source.traceId, 120)
      || `rpdecision:${crypto.randomBytes(8).toString('hex')}`,
    eventType: 'report_promotion_shadow_decision',
    mode: MODE_SHADOW_DECISION,
    source: DECISION_SOURCE,
    invocationBoundary: INVOCATION_BOUNDARY,
    legacyResponseOwner: LEGACY_RESPONSE_OWNER,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    promoteNow: false,
    promotionAuthorized: false,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    noExecutor: true,
    noMutation: true,
    userRef: context.userId ? { userHash: hashRef('user', context.userId) } : null,
    dateStr: normalizeString(context.dateStr),
    capability: normalizeShortToken(source.capability, 64) || 'unknown',
    reportTarget: normalizeShortToken(source.reportTarget, 32) || 'unknown',
    reportTargetSource: (source.reportTarget && source.reportTarget !== 'unknown')
      ? REPORT_TARGET_SOURCE
      : 'unknown',
    decisionComputed: source.decisionComputed === true,
    eligible: source.eligible === true,
    wouldPromote: source.wouldPromote === true,
    deterministicBoundary: normalizeShortToken(source.deterministicBoundary, 64) || 'none',
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeShortToken(source.reason, 120) || 'decision_not_computed',
    durationMs: Number.isInteger(source.durationMs) ? source.durationMs : 0,
    traceWriteOk: true,
    preview: {
      previewReady: previewSrc.previewReady === true,
      reportObjectPresent: previewSrc.reportObjectPresent === true,
      markdownPresent: previewSrc.markdownPresent === true,
      markdownCharCount: Number.isInteger(previewSrc.markdownCharCount) ? previewSrc.markdownCharCount : 0,
      markdownSha256: normalizeShortToken(previewSrc.markdownSha256, 80),
      markdownLineCount: Number.isInteger(previewSrc.markdownLineCount) ? previewSrc.markdownLineCount : 0
    }
  };
}

function appendReportPromotionShadowDecisionEvent(rootDir, event) {
  if (!rootDir || !isPlainObject(event)) {
    return { ok: false, written: false, reason: 'missing_rootdir_for_trace' };
  }
  const tracePath = resolveTraceFilePath(rootDir);
  ds.appendJsonl(tracePath, event);
  return { ok: true, written: true, tracePath, event };
}

function maybeRunReportPromotionShadowDecision(input, deps, options) {
  const startedAt = Date.now();
  const source = isPlainObject(input) ? input : {};

  const mode = getReportPromotionDecisionShadowMode(
    source.mode != null
      ? source.mode
      : (isPlainObject(options) && options.env ? options.env : process.env)
  );

  if (mode !== MODE_SHADOW_DECISION) {
    return buildBaseResult({
      ok: true,
      skipped: true,
      mode: MODE_OFF,
      reason: 'promotion_mode_off',
      failureReasons: []
    });
  }

  const context = resolveContext(source);
  const routeIntent = resolveRouteIntent(source);
  const reportTarget = mapRouteIntentToReportTarget(routeIntent);
  const traceId = normalizeShortToken(source.traceId || source.requestId, 120);

  const decisionInput = buildDecisionOwnerInput(source, context, reportTarget);

  let decisionResult;
  try {
    decisionResult = reportPromotionDecisionOwner.evaluateReportPromotionDecision(
      decisionInput,
      deps,
      options
    );
  } catch (_err) {
    return buildBaseResult({
      ok: false,
      mode: MODE_SHADOW_DECISION,
      reason: 'decision_owner_error',
      failureReasons: ['decision_owner_error']
    });
  }

  const baseResult = buildBaseResult({
    ok: true,
    mode: MODE_SHADOW_DECISION,
    decisionComputed: decisionResult.decisionComputed,
    eligible: decisionResult.eligible,
    wouldPromote: decisionResult.wouldPromote,
    capability: decisionResult.capability,
    reportTarget: decisionResult.reportTarget,
    deterministicBoundary: decisionResult.deterministicBoundary,
    failureReasons: decisionResult.failureReasons,
    reason: decisionResult.reason,
    preview: decisionResult.preview
  });

  if (!context.rootDir) {
    return baseResult;
  }

  try {
    const event = buildReportPromotionShadowDecisionEvent({
      traceId,
      context,
      capability: baseResult.capability,
      reportTarget: baseResult.reportTarget,
      decisionComputed: baseResult.decisionComputed,
      eligible: baseResult.eligible,
      wouldPromote: baseResult.wouldPromote,
      deterministicBoundary: baseResult.deterministicBoundary,
      failureReasons: baseResult.failureReasons,
      reason: baseResult.reason,
      durationMs: Math.max(0, Date.now() - startedAt),
      preview: baseResult.preview
    });
    const appendResult = appendReportPromotionShadowDecisionEvent(context.rootDir, event);
    return buildBaseResult(Object.assign({}, baseResult, {
      traceWritten: appendResult.written === true,
      tracePath: appendResult.tracePath || null
    }));
  } catch (_err) {
    return baseResult;
  }
}

module.exports = {
  DECISION_SHADOW_RUNTIME_VERSION,
  DECISION_SHADOW_EVENT_SCHEMA_VERSION,
  PROMOTION_GATE_ENV,
  MODE_OFF,
  MODE_SHADOW_DECISION,
  TRACE_RELATIVE_PATH,
  LEGACY_RESPONSE_OWNER,
  INVOCATION_BOUNDARY,
  getReportPromotionDecisionShadowMode,
  resolveTraceFilePath,
  buildReportPromotionShadowDecisionEvent,
  appendReportPromotionShadowDecisionEvent,
  maybeRunReportPromotionShadowDecision
};
