'use strict';

// ORCH-3B/3C: Report boundary shadow candidate runtime.
// Default-off (gate VERA_S6E_REPORT_CANDIDATE_SHADOW_MODE=trace_only required).
// Accepts only validated report_generation semanticCapabilitySummary.
// Produces a bounded, non-sending shadow trace record.
// No writes to canonical paths, no T-Core, no executor, no mutation, no live network calls.
// ORCH-3C: when rootDir/userId/dateStr are provided, invokes reports.buildDailyReport
// in non-writing mode (never calls writeDailyReportMarkdown).

const path = require('path');
const crypto = require('crypto');
const ds = require('../core/datastore');
const semanticCapabilityShadowRuntime = require('./semantic_capability_shadow_runtime');

let _reportsModule = null;
function _loadReportsModule() {
  if (_reportsModule === null) {
    try { _reportsModule = require('../modules/reports'); } catch (_err) { _reportsModule = false; }
  }
  return _reportsModule || null;
}

const REPORT_CANDIDATE_SHADOW_SCHEMA_VERSION = 'vera.report_candidate_shadow.v1';
const REPORT_CANDIDATE_SHADOW_MODE_ENV = 'VERA_S6E_REPORT_CANDIDATE_SHADOW_MODE';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const ACCEPTED_CAPABILITY_TOKEN = 'report_generation';
const ACCEPTED_DECISION_STATUS = 'validated';
const ACCEPTED_PROVENANCE = 'validated_semantic_capability_decision';
const TRACE_RELATIVE_PATH = path.join('runtime', 's6e_report_candidate_shadow', 'events.jsonl');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeShortToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const token = value.trim().toLowerCase().replace(/\s+/g, '_');
  return /^[a-z0-9_:-]{1,64}$/.test(token) ? token : null;
}

function getShadowMode(explicitMode) {
  const raw = explicitMode != null
    ? explicitMode
    : process.env[REPORT_CANDIDATE_SHADOW_MODE_ENV];
  return normalizeShortToken(raw) === SHADOW_MODE_TRACE_ONLY
    ? SHADOW_MODE_TRACE_ONLY
    : 'disabled';
}

function buildTraceId() {
  return 'rcand:report_generation_' + crypto.randomBytes(8).toString('hex');
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function validateReportSummaryInput(semanticCapabilitySummary) {
  const validation = semanticCapabilityShadowRuntime.validateSemanticCapabilitySummary(
    semanticCapabilitySummary
  );
  if (!validation.ok) {
    return { ok: false, reason: 'invalid_semantic_capability_summary' };
  }

  const normalized = validation.normalizedSummary;

  if (normalized.capabilityToken !== ACCEPTED_CAPABILITY_TOKEN) {
    return { ok: false, reason: 'capability_token_not_report_generation' };
  }
  if (normalized.decisionStatus !== ACCEPTED_DECISION_STATUS) {
    return { ok: false, reason: 'decision_status_not_validated' };
  }
  if (normalized.provenanceToken !== ACCEPTED_PROVENANCE) {
    return { ok: false, reason: 'provenance_not_validated_semantic_capability_decision' };
  }

  return { ok: true, normalized };
}

function buildSafeTraceRecord(normalized, legacyResponseTypeRef, overrides) {
  const o = isPlainObject(overrides) ? overrides : {};
  return {
    schemaVersion: REPORT_CANDIDATE_SHADOW_SCHEMA_VERSION,
    createdAtUtc: new Date().toISOString(),
    traceId: buildTraceId(),
    capabilityToken: ACCEPTED_CAPABILITY_TOKEN,
    provenanceToken: ACCEPTED_PROVENANCE,
    candidateKind: o.candidateKind || 'report_candidate_shadow',
    evaluated: true,
    resultClass: o.resultClass || 'candidate_generation_hold',
    resultReason: o.resultReason || 'deterministic_report_nonwriting_mode_unavailable',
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
}

function evaluateReportCandidateShadow(args) {
  const source = isPlainObject(args) ? args : {};
  const mode = getShadowMode(source.shadowMode != null ? source.shadowMode : null);

  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return { ok: true, evaluated: false, reason: 'shadow_disabled' };
  }

  const semanticCapabilitySummary = isPlainObject(source.semanticCapabilitySummary)
    ? source.semanticCapabilitySummary
    : null;

  if (!semanticCapabilitySummary) {
    return { ok: true, evaluated: false, reason: 'no_semantic_capability_summary' };
  }

  const validation = validateReportSummaryInput(semanticCapabilitySummary);
  if (!validation.ok) {
    return { ok: true, evaluated: false, reason: validation.reason };
  }

  const legacyResponseTypeRef = normalizeShortToken(source.legacyResponseType);
  const rootDir = typeof source.rootDir === 'string' && source.rootDir ? source.rootDir : null;
  const userId = typeof source.userId === 'string' && source.userId ? source.userId : null;
  const dateStr = typeof source.dateStr === 'string' && source.dateStr ? source.dateStr : null;

  // Attempt non-writing report candidate generation when full context is available.
  // Never calls writeDailyReportMarkdown — reads only, result not stored to canonical paths.
  let candidateKind = 'report_candidate_shadow';
  let resultClass = 'candidate_generation_hold';
  let resultReason = 'deterministic_report_nonwriting_mode_unavailable';

  if (rootDir && userId && dateStr) {
    const reportsModule = _loadReportsModule();
    if (reportsModule) {
      try {
        const reportObj = reportsModule.buildDailyReport(rootDir, userId, dateStr);
        reportsModule.dailyReportMarkdown(reportObj);
        candidateKind = 'daily_report_markdown';
        resultClass = 'candidate_generated';
        resultReason = 'report_generated_without_write';
      } catch (_err) {
        resultReason = 'report_module_read_failed';
      }
    } else {
      resultReason = 'report_module_load_failed';
    }
  } else if (!userId) {
    resultReason = 'missing_userid_for_report_candidate';
  } else if (!dateStr) {
    resultReason = 'missing_datestr_for_report_candidate';
  }

  const record = buildSafeTraceRecord(validation.normalized, legacyResponseTypeRef, {
    candidateKind,
    resultClass,
    resultReason
  });

  if (rootDir) {
    try {
      ds.appendJsonl(resolveTraceFilePath(rootDir), record);
    } catch (err) {
      return {
        ok: false,
        evaluated: true,
        resultClass: record.resultClass,
        resultReason: record.resultReason,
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

module.exports = {
  REPORT_CANDIDATE_SHADOW_SCHEMA_VERSION,
  REPORT_CANDIDATE_SHADOW_MODE_ENV,
  SHADOW_MODE_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  ACCEPTED_CAPABILITY_TOKEN,
  ACCEPTED_PROVENANCE,
  getShadowMode,
  resolveTraceFilePath,
  validateReportSummaryInput,
  evaluateReportCandidateShadow
};
