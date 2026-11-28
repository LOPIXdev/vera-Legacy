'use strict';

const CONTRACT_VERSION = 'vera.report_promotion_contract.v1';
const ACCEPTED_CAPABILITY = 'report_generation';
const ACCEPTED_PROVENANCE_TOKEN = 'validated_semantic_capability_decision';
const ACCEPTED_SOURCES = new Set([
  'cortex_semantic_decision',
  'validated_projection'
]);
const REJECTED_SOURCES = new Set([
  'legacy_route_metadata_only',
  'route_only_metadata',
  'route_only',
  'fallback_metadata',
  'fallback',
  'response_text',
  'response-text',
  'raw_text',
  'raw-text',
  'legacy_only',
  'unknown'
]);
const REPORT_TARGET_BOUNDARIES = {
  daily: 'daily_report_read_format',
  weekly: 'weekly_report_read_format',
  unknown: 'none'
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeBoolean(value) {
  return value === true;
}

function normalizeInteger(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function normalizeCapability(value) {
  const token = normalizeString(value);
  return token || null;
}

function normalizeReportTarget(value) {
  const token = normalizeString(value);
  if (token === 'daily') return 'daily';
  if (token === 'weekly') return 'weekly';
  return 'unknown';
}

function normalizeSource(value, fallbackSource) {
  const explicit = normalizeString(value);
  if (explicit && ACCEPTED_SOURCES.has(explicit)) return explicit;
  if (explicit && REJECTED_SOURCES.has(explicit)) return explicit;
  return fallbackSource || 'unknown';
}

function isDigitChar(char) {
  return char >= '0' && char <= '9';
}

function parseDatePart(text, start, end) {
  let value = 0;
  for (let index = start; index < end; index += 1) {
    const char = text[index];
    if (!isDigitChar(char)) return null;
    value = (value * 10) + (char.charCodeAt(0) - 48);
  }
  return value;
}

function isLeapYear(year) {
  if (year % 400 === 0) return true;
  if (year % 100 === 0) return false;
  return year % 4 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function isValidDateStr(value) {
  const text = normalizeString(value);
  if (!text || text.length !== 10) return false;
  if (text[4] !== '-' || text[7] !== '-') return false;

  const year = parseDatePart(text, 0, 4);
  const month = parseDatePart(text, 5, 7);
  const day = parseDatePart(text, 8, 10);

  if (year == null || month == null || day == null) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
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

function resolveContext(input) {
  const context = isPlainObject(input && input.context) ? input.context : null;
  const state = isPlainObject(input && input.state) ? input.state : null;
  const ctx = isPlainObject(input && input.ctx) ? input.ctx : null;

  return {
    userId: readStructuredContextValue(context, 'userId')
      || readStructuredContextValue(state, 'userId')
      || readStructuredContextValue(ctx, 'userId')
      || null,
    dateStr: readStructuredContextValue(context, 'dateStr')
      || readStructuredContextValue(state, 'dateStr')
      || readStructuredContextValue(ctx, 'dateStr')
      || null
  };
}

function deriveSemanticDecision(input) {
  const explicitDecision = isPlainObject(input && input.semanticDecision)
    ? input.semanticDecision
    : null;
  const summaryShape = isPlainObject(input) && !explicitDecision ? input : null;
  const source = explicitDecision || summaryShape || {};
  const fallbackSource = explicitDecision ? 'cortex_semantic_decision' : 'validated_projection';
  const decisionStatus = normalizeString(source.decisionStatus);
  const explicitValidated = Object.prototype.hasOwnProperty.call(source, 'validated')
    ? source.validated
    : undefined;
  const validated = explicitValidated === undefined
    ? decisionStatus === 'validated'
    : normalizeBoolean(explicitValidated);

  return {
    validated,
    capability: normalizeCapability(source.capability || source.capabilityToken),
    source: normalizeSource(source.source, fallbackSource),
    provenanceToken: normalizeString(source.provenanceToken),
    decisionStatus: decisionStatus || (validated ? 'validated' : 'unknown'),
    capabilityToken: normalizeCapability(source.capabilityToken || source.capability),
    noWrite: normalizeBoolean(source.noWrite),
    noExecutor: normalizeBoolean(source.noExecutor),
    noMutation: normalizeBoolean(source.noMutation),
    forbiddenFieldCount: normalizeInteger(source.forbiddenFieldCount),
    writePolicy: normalizeString(source.writePolicy),
    mutationAllowed: source.mutationAllowed === true
  };
}

function buildFailureResult(normalized, failureReasons) {
  const reportTarget = normalized.reportTarget;
  return {
    ok: false,
    eligible: false,
    reason: failureReasons[0] || 'contract_rejected',
    version: CONTRACT_VERSION,
    capability: ACCEPTED_CAPABILITY === normalized.semanticDecision.capability
      ? ACCEPTED_CAPABILITY
      : 'unsupported',
    reportTarget,
    deterministicBoundary: REPORT_TARGET_BOUNDARIES[reportTarget] || 'none',
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    source: normalized.semanticDecision.source,
    userId: normalized.context.userId,
    dateStr: normalized.context.dateStr,
    failureReasons: failureReasons.slice()
  };
}

function normalizeReportPromotionContractInput(input) {
  const normalizedInput = isPlainObject(input) ? input : {};
  const semanticDecision = deriveSemanticDecision(normalizedInput);
  const context = resolveContext(normalizedInput);
  const reportTarget = normalizeReportTarget(normalizedInput.reportTarget);
  const writePolicy = normalizeString(normalizedInput.writePolicy)
    || semanticDecision.writePolicy
    || 'no_write';
  const mutationAllowed = normalizedInput.mutationAllowed === true || semanticDecision.mutationAllowed === true;
  const routeOnlyMetadataAllowed = normalizedInput.routeOnlyMetadataAllowed === true;

  return {
    semanticDecision,
    context,
    reportTarget,
    writePolicy,
    mutationAllowed,
    routeOnlyMetadataAllowed
  };
}

function evaluateReportPromotionContract(input) {
  const normalized = normalizeReportPromotionContractInput(input);
  const decision = normalized.semanticDecision;
  const failureReasons = [];

  if (decision.validated !== true) failureReasons.push('decision_not_validated');
  if (decision.decisionStatus !== 'validated') failureReasons.push('decision_status_not_validated');
  if (decision.capability !== ACCEPTED_CAPABILITY) failureReasons.push('capability_not_report_generation');
  if (decision.capabilityToken && decision.capabilityToken !== ACCEPTED_CAPABILITY) {
    failureReasons.push('capability_token_not_report_generation');
  }
  if (decision.provenanceToken !== ACCEPTED_PROVENANCE_TOKEN) {
    failureReasons.push('invalid_validated_provenance');
  }
  if (!ACCEPTED_SOURCES.has(decision.source)) failureReasons.push('invalid_semantic_source');
  if (REJECTED_SOURCES.has(decision.source)) failureReasons.push('rejected_semantic_source');
  if (normalized.routeOnlyMetadataAllowed === true) failureReasons.push('route_only_metadata_not_allowed');
  if (decision.noWrite !== true) failureReasons.push('no_write_must_be_true');
  if (decision.noExecutor !== true) failureReasons.push('no_executor_must_be_true');
  if (decision.noMutation !== true) failureReasons.push('no_mutation_must_be_true');
  if (decision.forbiddenFieldCount !== 0) failureReasons.push('forbidden_field_count_must_be_zero');
  if (!normalized.context.userId) failureReasons.push('missing_userid');
  if (!normalized.context.dateStr) failureReasons.push('missing_datestr');
  if (normalized.context.dateStr && !isValidDateStr(normalized.context.dateStr)) {
    failureReasons.push('invalid_datestr');
  }
  if (normalized.reportTarget === 'unknown') failureReasons.push('unknown_report_target');
  if (normalized.writePolicy !== 'no_write') failureReasons.push('write_policy_must_be_no_write');
  if (normalized.mutationAllowed === true) failureReasons.push('mutation_not_allowed');

  if (failureReasons.length) {
    return buildFailureResult(normalized, failureReasons);
  }

  return {
    ok: true,
    eligible: true,
    reason: 'eligible_for_future_report_promotion_consideration',
    version: CONTRACT_VERSION,
    capability: ACCEPTED_CAPABILITY,
    reportTarget: normalized.reportTarget,
    deterministicBoundary: REPORT_TARGET_BOUNDARIES[normalized.reportTarget],
    writePolicy: 'no_write',
    mutationAllowed: false,
    routeOnlyMetadataAllowed: false,
    source: decision.source,
    userId: normalized.context.userId,
    dateStr: normalized.context.dateStr,
    failureReasons: []
  };
}

function isReportPromotionEligible(input) {
  return evaluateReportPromotionContract(input).eligible === true;
}

module.exports = {
  CONTRACT_VERSION,
  ACCEPTED_CAPABILITY,
  ACCEPTED_PROVENANCE_TOKEN,
  normalizeReportPromotionContractInput,
  evaluateReportPromotionContract,
  isReportPromotionEligible
};
