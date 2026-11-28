'use strict';

const crypto = require('crypto');
const reportPromotionContract = require('./report_promotion_contract');
const reportPromotionPreview = require('./report_promotion_preview');

const DECISION_OWNER_VERSION = 'vera.report_promotion_decision_owner.v1';
const PROMOTION_GATE_ENV = 'VERA_RP_REPORT_PROMOTION_MODE';
const MODE_OFF = 'off';
const MODE_SHADOW_DECISION = 'shadow_decision';
const MODE_PROMOTE = 'promote';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeMode(value) {
  const token = normalizeString(value);
  if (token === MODE_SHADOW_DECISION) return MODE_SHADOW_DECISION;
  if (token === MODE_PROMOTE) return MODE_PROMOTE;
  return MODE_OFF;
}

function getReportPromotionMode(envOrValue) {
  if (isPlainObject(envOrValue)) {
    return normalizeMode(envOrValue[PROMOTION_GATE_ENV]);
  }
  return normalizeMode(envOrValue);
}

function resolveMode(input) {
  const source = isPlainObject(input) ? input : {};
  if (source.mode != null) return normalizeMode(source.mode);
  if (isPlainObject(source.env)) return getReportPromotionMode(source.env);
  return getReportPromotionMode(process.env);
}

function boundedTextEvidence(text) {
  if (!text || typeof text !== 'string') {
    return {
      responseTextPresent: false,
      responseTextSha256: null,
      responseTextCharCount: 0,
      responseTextLineCount: 0
    };
  }
  return {
    responseTextPresent: true,
    responseTextSha256: crypto.createHash('sha256').update(text).digest('hex'),
    responseTextCharCount: text.length,
    responseTextLineCount: text.split(/\r?\n/).length
  };
}

function buildPreviewEvidence(previewResult, capturedMarkdown) {
  const preview = isPlainObject(previewResult) ? previewResult : {};
  const report = isPlainObject(preview.report) ? preview.report : {};
  const md = typeof capturedMarkdown === 'string' && capturedMarkdown ? capturedMarkdown : null;
  return {
    previewReady: preview.previewReady === true,
    reportObjectPresent: report.objectPresent === true,
    markdownPresent: report.markdownPresent === true,
    markdownCharCount: md ? md.length : 0,
    markdownSha256: md ? crypto.createHash('sha256').update(md).digest('hex') : null,
    markdownLineCount: md ? md.split(/\r?\n/).length : 0
  };
}

function createObservingDeps(deps) {
  const source = isPlainObject(deps) ? deps : {};
  const capture = { markdown: null, reportObject: null };
  const observed = Object.assign({}, source);

  if (typeof source.buildDailyReport === 'function') {
    observed.buildDailyReport = function observedBuildDailyReport(rootDir, userId, dateStr) {
      const result = source.buildDailyReport(rootDir, userId, dateStr);
      capture.reportObject = result;
      return result;
    };
  }
  if (typeof source.dailyReportMarkdown === 'function') {
    observed.dailyReportMarkdown = function observedDailyReportMarkdown(report) {
      const md = source.dailyReportMarkdown(report);
      if (typeof md === 'string') capture.markdown = md;
      return md;
    };
  }
  if (typeof source.buildWeeklyReport === 'function') {
    observed.buildWeeklyReport = function observedBuildWeeklyReport(rootDir, userId, dateStr) {
      const result = source.buildWeeklyReport(rootDir, userId, dateStr);
      capture.reportObject = result;
      return result;
    };
  }
  if (typeof source.weeklyReportMarkdown === 'function') {
    observed.weeklyReportMarkdown = function observedWeeklyReportMarkdown(report) {
      const md = source.weeklyReportMarkdown(report);
      if (typeof md === 'string') capture.markdown = md;
      return md;
    };
  }

  return { capture, deps: observed };
}

function buildCandidateEvidence(contractResult, capture, deps) {
  if (!isPlainObject(deps)) return null;
  try {
    const renderFn = contractResult.reportTarget === 'daily'
      ? deps.renderDailyResponse
      : deps.renderWeeklyResponse;
    if (typeof renderFn !== 'function' || capture.reportObject == null) return null;
    const responseText = renderFn(capture.reportObject);
    if (typeof responseText === 'string') return boundedTextEvidence(responseText);
  } catch (_err) {
    // candidate evidence is optional — safe fail closed
  }
  return null;
}

function buildBaseResult(overrides) {
  const source = isPlainObject(overrides) ? overrides : {};
  const previewSrc = isPlainObject(source.preview) ? source.preview : {};
  const candidateSrc = isPlainObject(source.candidate) ? source.candidate : {};
  return {
    version: DECISION_OWNER_VERSION,
    mode: normalizeString(source.mode) || MODE_OFF,
    ok: source.ok !== false,
    decisionComputed: source.decisionComputed === true,
    eligible: source.eligible === true,
    wouldPromote: source.wouldPromote === true,
    promoteNow: false,
    promotionAuthorized: false,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    legacyResponseUnchanged: true,
    capability: normalizeString(source.capability) || 'unsupported',
    reportTarget: normalizeString(source.reportTarget) || 'unknown',
    deterministicBoundary: normalizeString(source.deterministicBoundary) || 'none',
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    contract: isPlainObject(source.contract) ? source.contract : null,
    preview: {
      previewReady: previewSrc.previewReady === true,
      reportObjectPresent: previewSrc.reportObjectPresent === true,
      markdownPresent: previewSrc.markdownPresent === true,
      markdownCharCount: Number.isInteger(previewSrc.markdownCharCount) ? previewSrc.markdownCharCount : 0,
      markdownSha256: normalizeString(previewSrc.markdownSha256),
      markdownLineCount: Number.isInteger(previewSrc.markdownLineCount) ? previewSrc.markdownLineCount : 0
    },
    candidate: {
      responseTextPresent: candidateSrc.responseTextPresent === true,
      responseTextSha256: normalizeString(candidateSrc.responseTextSha256),
      responseTextCharCount: Number.isInteger(candidateSrc.responseTextCharCount) ? candidateSrc.responseTextCharCount : 0,
      responseTextLineCount: Number.isInteger(candidateSrc.responseTextLineCount) ? candidateSrc.responseTextLineCount : 0
    },
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeString(source.reason) || 'no_decision'
  };
}

function normalizeReportPromotionDecisionResult(result) {
  return buildBaseResult(isPlainObject(result) ? result : {});
}

function evaluateReportPromotionDecision(input, deps, options) {
  const source = isPlainObject(input) ? input : {};
  const mode = resolveMode(source);

  if (mode === MODE_OFF) {
    return buildBaseResult({
      mode: MODE_OFF,
      ok: true,
      decisionComputed: false,
      eligible: false,
      wouldPromote: false,
      failureReasons: [],
      reason: 'promotion_mode_off'
    });
  }

  if (mode === MODE_PROMOTE) {
    return buildBaseResult({
      mode: MODE_PROMOTE,
      ok: true,
      decisionComputed: false,
      eligible: false,
      wouldPromote: false,
      failureReasons: ['promote_mode_not_implemented_in_rp10'],
      reason: 'promote_mode_not_implemented_in_rp10'
    });
  }

  // shadow_decision: evaluate contract then preview
  const contractResult = reportPromotionContract.evaluateReportPromotionContract(source);

  if (!contractResult || contractResult.eligible !== true) {
    return buildBaseResult({
      mode: MODE_SHADOW_DECISION,
      ok: true,
      decisionComputed: true,
      eligible: false,
      wouldPromote: false,
      capability: contractResult ? contractResult.capability : null,
      reportTarget: contractResult ? contractResult.reportTarget : null,
      deterministicBoundary: contractResult ? contractResult.deterministicBoundary : null,
      contract: contractResult,
      failureReasons: contractResult && Array.isArray(contractResult.failureReasons)
        ? contractResult.failureReasons
        : ['contract_ineligible'],
      reason: contractResult && contractResult.reason ? contractResult.reason : 'contract_ineligible'
    });
  }

  // contract eligible: build preview via injected deps
  const observedDeps = createObservingDeps(deps);
  let previewResult;
  try {
    previewResult = reportPromotionPreview.buildReportPromotionPreview(source, observedDeps.deps, options);
  } catch (_err) {
    return buildBaseResult({
      mode: MODE_SHADOW_DECISION,
      ok: false,
      decisionComputed: true,
      eligible: true,
      wouldPromote: false,
      capability: contractResult.capability,
      reportTarget: contractResult.reportTarget,
      deterministicBoundary: contractResult.deterministicBoundary,
      contract: contractResult,
      failureReasons: ['preview_builder_error'],
      reason: 'preview_builder_error'
    });
  }

  const previewEvidence = buildPreviewEvidence(previewResult, observedDeps.capture.markdown);
  const wouldPromote = previewResult != null && previewResult.previewReady === true;
  const candidateEvidence = wouldPromote
    ? buildCandidateEvidence(contractResult, observedDeps.capture, deps)
    : null;

  return buildBaseResult({
    mode: MODE_SHADOW_DECISION,
    ok: true,
    decisionComputed: true,
    eligible: true,
    wouldPromote,
    capability: contractResult.capability,
    reportTarget: contractResult.reportTarget,
    deterministicBoundary: contractResult.deterministicBoundary,
    contract: contractResult,
    preview: previewEvidence,
    candidate: candidateEvidence,
    failureReasons: previewResult && Array.isArray(previewResult.failureReasons)
      ? previewResult.failureReasons
      : [],
    reason: previewResult && previewResult.reason ? previewResult.reason : 'preview_not_ready'
  });
}

function buildReportPromotionDecisionEvent(decision, options) {
  const source = isPlainObject(decision) ? decision : {};
  const preview = isPlainObject(source.preview) ? source.preview : {};
  const candidate = isPlainObject(source.candidate) ? source.candidate : {};
  return {
    schemaVersion: DECISION_OWNER_VERSION,
    createdAtUtc: new Date().toISOString(),
    mode: normalizeString(source.mode) || MODE_OFF,
    decisionComputed: source.decisionComputed === true,
    eligible: source.eligible === true,
    wouldPromote: source.wouldPromote === true,
    promoteNow: false,
    promotionAuthorized: false,
    behaviorVisible: false,
    userVisibleReplyChanged: false,
    responseOwnershipChanged: false,
    capability: normalizeString(source.capability) || 'unsupported',
    reportTarget: normalizeString(source.reportTarget) || 'unknown',
    deterministicBoundary: normalizeString(source.deterministicBoundary) || 'none',
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    preview: {
      previewReady: preview.previewReady === true,
      reportObjectPresent: preview.reportObjectPresent === true,
      markdownPresent: preview.markdownPresent === true,
      markdownCharCount: Number.isInteger(preview.markdownCharCount) ? preview.markdownCharCount : 0,
      markdownSha256: normalizeString(preview.markdownSha256),
      markdownLineCount: Number.isInteger(preview.markdownLineCount) ? preview.markdownLineCount : 0
    },
    candidate: {
      responseTextPresent: candidate.responseTextPresent === true,
      responseTextCharCount: Number.isInteger(candidate.responseTextCharCount) ? candidate.responseTextCharCount : 0
    },
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeString(source.reason) || 'no_decision'
  };
}

module.exports = {
  DECISION_OWNER_VERSION,
  PROMOTION_GATE_ENV,
  MODE_OFF,
  MODE_SHADOW_DECISION,
  MODE_PROMOTE,
  getReportPromotionMode,
  evaluateReportPromotionDecision,
  buildReportPromotionDecisionEvent,
  normalizeReportPromotionDecisionResult
};
