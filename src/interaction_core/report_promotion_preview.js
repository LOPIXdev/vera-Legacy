'use strict';

const reportPromotionContract = require('./report_promotion_contract');

const PREVIEW_VERSION = 'vera.report_promotion_preview.v1';
const PREVIEW_SOURCE = 'rp3_default_off_report_preview';
const DEFAULT_MARKDOWN_PREVIEW_LIMIT = 240;
const MIN_MARKDOWN_PREVIEW_LIMIT = 24;
const MAX_MARKDOWN_PREVIEW_LIMIT = 480;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeReportTarget(value) {
  return value === 'daily' || value === 'weekly' ? value : 'unknown';
}

function normalizeCapability(value) {
  return value === 'report_generation' ? 'report_generation' : 'unsupported';
}

function clampMarkdownPreviewLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return DEFAULT_MARKDOWN_PREVIEW_LIMIT;
  if (parsed < MIN_MARKDOWN_PREVIEW_LIMIT) return MIN_MARKDOWN_PREVIEW_LIMIT;
  if (parsed > MAX_MARKDOWN_PREVIEW_LIMIT) return MAX_MARKDOWN_PREVIEW_LIMIT;
  return parsed;
}

function truncateMarkdownPreview(markdown, limit) {
  const text = normalizeString(markdown);
  if (!text) return null;
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return text.slice(0, limit - 3) + '...';
}

function readStructuredContextValue(source, directKey) {
  if (!isPlainObject(source)) return null;
  const state = isPlainObject(source.state) ? source.state : null;
  const ctx = isPlainObject(source.ctx) ? source.ctx : null;

  return normalizeString(state && state[directKey])
    || normalizeString(source[directKey])
    || normalizeString(ctx && ctx[directKey])
    || null;
}

function resolveRootDir(input) {
  const source = isPlainObject(input) ? input : {};
  return readStructuredContextValue(source.context, 'rootDir')
    || readStructuredContextValue(source.state, 'rootDir')
    || readStructuredContextValue(source.ctx, 'rootDir')
    || normalizeString(source.rootDir)
    || null;
}

function buildReportSection(kind, reportObject, markdown, options) {
  const limit = clampMarkdownPreviewLimit(options && options.markdownPreviewLimit);
  return {
    kind,
    objectPresent: reportObject != null,
    markdownPresent: normalizeString(markdown) != null,
    markdownPreview: truncateMarkdownPreview(markdown, limit)
  };
}

function buildBaseResult(contractResult, overrides) {
  const source = isPlainObject(overrides) ? overrides : {};
  const contractShape = isPlainObject(contractResult) ? contractResult : null;
  const reportTarget = normalizeReportTarget(source.reportTarget || (contractShape && contractShape.reportTarget));
  const capability = normalizeCapability(source.capability || (contractShape && contractShape.capability));
  const deterministicBoundary = normalizeString(source.deterministicBoundary)
    || normalizeString(contractShape && contractShape.deterministicBoundary)
    || 'none';
  const report = isPlainObject(source.report)
    ? {
        kind: normalizeReportTarget(source.report.kind),
        objectPresent: source.report.objectPresent === true,
        markdownPresent: source.report.markdownPresent === true,
        markdownPreview: source.report.markdownPreview == null
          ? null
          : String(source.report.markdownPreview)
      }
    : {
        kind: reportTarget,
        objectPresent: false,
        markdownPresent: false,
        markdownPreview: null
      };

  return {
    ok: source.ok === true,
    previewReady: source.previewReady === true,
    version: PREVIEW_VERSION,
    source: PREVIEW_SOURCE,
    behaviorVisible: false,
    runtimeActivated: false,
    userVisibleReplyChanged: false,
    capability,
    reportTarget,
    deterministicBoundary,
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    contract: contractShape,
    report,
    failureReasons: Array.isArray(source.failureReasons) ? source.failureReasons.slice() : [],
    reason: normalizeString(source.reason) || 'preview_not_ready'
  };
}

function normalizeReportPromotionPreviewResult(result) {
  return buildBaseResult(isPlainObject(result) ? result.contract : null, result);
}

function buildFailurePreview(contractResult, details) {
  const source = isPlainObject(details) ? details : {};
  return normalizeReportPromotionPreviewResult(buildBaseResult(contractResult, {
    ok: false,
    previewReady: false,
    capability: source.capability,
    reportTarget: source.reportTarget,
    deterministicBoundary: source.deterministicBoundary,
    report: source.report,
    failureReasons: source.failureReasons,
    reason: source.reason
  }));
}

function ensureFunction(value) {
  return typeof value === 'function';
}

function validateDependencies(reportTarget, deps) {
  const source = isPlainObject(deps) ? deps : {};
  if (reportTarget === 'daily') {
    if (!ensureFunction(source.buildDailyReport)) return 'missing_buildDailyReport_dependency';
    if (!ensureFunction(source.dailyReportMarkdown)) return 'missing_dailyReportMarkdown_dependency';
    return null;
  }
  if (reportTarget === 'weekly') {
    if (!ensureFunction(source.buildWeeklyReport)) return 'missing_buildWeeklyReport_dependency';
    if (!ensureFunction(source.weeklyReportMarkdown)) return 'missing_weeklyReportMarkdown_dependency';
    return null;
  }
  return 'unknown_report_target';
}

function buildDailyPreview(contractResult, input, deps, options) {
  const rootDir = resolveRootDir(input);
  if (!rootDir) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'daily',
      deterministicBoundary: 'daily_report_read_format',
      failureReasons: ['missing_rootdir'],
      reason: 'preview_missing_rootdir'
    });
  }

  let reportObject;
  let markdown;
  try {
    reportObject = deps.buildDailyReport(rootDir, contractResult.userId, contractResult.dateStr);
  } catch (_error) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'daily',
      deterministicBoundary: 'daily_report_read_format',
      failureReasons: ['daily_builder_error'],
      reason: 'preview_daily_builder_failed'
    });
  }

  try {
    markdown = deps.dailyReportMarkdown(reportObject);
  } catch (_error) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'daily',
      deterministicBoundary: 'daily_report_read_format',
      failureReasons: ['daily_formatter_error'],
      reason: 'preview_daily_formatter_failed'
    });
  }

  const report = buildReportSection('daily', reportObject, markdown, options);
  if (report.objectPresent !== true) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'daily',
      deterministicBoundary: 'daily_report_read_format',
      report,
      failureReasons: ['daily_report_object_missing'],
      reason: 'preview_daily_object_missing'
    });
  }
  if (report.markdownPresent !== true) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'daily',
      deterministicBoundary: 'daily_report_read_format',
      report,
      failureReasons: ['daily_markdown_missing'],
      reason: 'preview_daily_markdown_missing'
    });
  }

  return normalizeReportPromotionPreviewResult(buildBaseResult(contractResult, {
    ok: true,
    previewReady: true,
    reportTarget: 'daily',
    deterministicBoundary: 'daily_report_read_format',
    report,
    failureReasons: [],
    reason: 'preview_daily_candidate_built'
  }));
}

function buildWeeklyPreview(contractResult, input, deps, options) {
  const rootDir = resolveRootDir(input);
  if (!rootDir) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'weekly',
      deterministicBoundary: 'weekly_report_read_format',
      failureReasons: ['missing_rootdir'],
      reason: 'preview_missing_rootdir'
    });
  }

  let reportObject;
  let markdown;
  try {
    reportObject = deps.buildWeeklyReport(rootDir, contractResult.userId, contractResult.dateStr);
  } catch (_error) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'weekly',
      deterministicBoundary: 'weekly_report_read_format',
      failureReasons: ['weekly_builder_error'],
      reason: 'preview_weekly_builder_failed'
    });
  }

  try {
    markdown = deps.weeklyReportMarkdown(reportObject);
  } catch (_error) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'weekly',
      deterministicBoundary: 'weekly_report_read_format',
      failureReasons: ['weekly_formatter_error'],
      reason: 'preview_weekly_formatter_failed'
    });
  }

  const report = buildReportSection('weekly', reportObject, markdown, options);
  if (report.objectPresent !== true) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'weekly',
      deterministicBoundary: 'weekly_report_read_format',
      report,
      failureReasons: ['weekly_report_object_missing'],
      reason: 'preview_weekly_object_missing'
    });
  }
  if (report.markdownPresent !== true) {
    return buildFailurePreview(contractResult, {
      reportTarget: 'weekly',
      deterministicBoundary: 'weekly_report_read_format',
      report,
      failureReasons: ['weekly_markdown_missing'],
      reason: 'preview_weekly_markdown_missing'
    });
  }

  return normalizeReportPromotionPreviewResult(buildBaseResult(contractResult, {
    ok: true,
    previewReady: true,
    reportTarget: 'weekly',
    deterministicBoundary: 'weekly_report_read_format',
    report,
    failureReasons: [],
    reason: 'preview_weekly_candidate_built'
  }));
}

function buildReportPromotionPreview(input, deps, options) {
  const contractResult = reportPromotionContract.evaluateReportPromotionContract(input);

  if (!contractResult || contractResult.eligible !== true) {
    return buildFailurePreview(contractResult, {
      reportTarget: contractResult && contractResult.reportTarget,
      deterministicBoundary: contractResult && contractResult.deterministicBoundary,
      failureReasons: contractResult && Array.isArray(contractResult.failureReasons)
        ? contractResult.failureReasons
        : ['contract_ineligible'],
      reason: 'preview_contract_ineligible'
    });
  }

  const depFailure = validateDependencies(contractResult.reportTarget, deps);
  if (depFailure) {
    return buildFailurePreview(contractResult, {
      reportTarget: contractResult.reportTarget,
      deterministicBoundary: contractResult.deterministicBoundary,
      failureReasons: [depFailure],
      reason: 'preview_dependency_missing'
    });
  }

  if (contractResult.reportTarget === 'daily') {
    return buildDailyPreview(contractResult, input, deps, options);
  }
  if (contractResult.reportTarget === 'weekly') {
    return buildWeeklyPreview(contractResult, input, deps, options);
  }

  return buildFailurePreview(contractResult, {
    reportTarget: contractResult.reportTarget,
    deterministicBoundary: 'none',
    failureReasons: ['unknown_report_target'],
    reason: 'preview_unknown_report_target'
  });
}

function createReportPromotionPreview(input, deps, options) {
  return buildReportPromotionPreview(input, deps, options);
}

module.exports = {
  PREVIEW_VERSION,
  PREVIEW_SOURCE,
  DEFAULT_MARKDOWN_PREVIEW_LIMIT,
  normalizeReportPromotionPreviewResult,
  buildReportPromotionPreview,
  createReportPromotionPreview
};
