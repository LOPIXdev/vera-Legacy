'use strict';

const {
  SCHEMA_VERSION: CORTEX_CAPABILITY_PROJECTION_SCHEMA_VERSION
} = require('../cortex_capability_projection_schema');
const {
  SCHEMA_VERSION: SEMANTIC_CAPABILITY_DECISION_SCHEMA_VERSION
} = require('../semantic_capability_decision_schema');
const {
  validateCapabilityProjectionSummary
} = require('./capability_projection_summary');

const ACCEPTED_PROVENANCE = new Set([
  'validated_capability_projection',
  'validated_semantic_capability_decision',
  'cortex_capability_projection',
  'structured_orch_decision',
  'capability_projection_summary'
]);

const REJECTED_PROVENANCE = new Set([
  'route_only',
  'legacy_route_only',
  'raw_text',
  'message_processor_branch',
  'response_text',
  'fallback',
  'access_required',
  'unknown',
  'shadow_wrapper',
  'shadow_non_authoritative'
]);

const SUPPORT_TOKEN_MAP = new Map([
  ['no_write_conversation_support', 'no_write_support_boundary'],
  ['support_boundary', 'no_write_support_boundary'],
  ['support_safe_reply', 'no_write_support_boundary'],
  ['no_write_support_boundary', 'no_write_support_boundary']
]);

const REPORT_TOKEN_MAP = new Map([
  ['report_generation', 'report_boundary'],
  ['report', 'report_boundary'],
  ['weekly_report', 'report_boundary'],
  ['report_boundary', 'report_boundary']
]);

const SOURCE_PRIORITY = Object.freeze([
  'validated_capability_projection',
  'validated_semantic_capability_decision',
  'cortex_capability_projection',
  'structured_orch_decision'
]);

const FORBIDDEN_FIELD_HINTS = Object.freeze([
  'raw',
  'text',
  'transcript',
  'response',
  'payload',
  'phone',
  'waid',
  'provideruserid',
  'sourcemessageid',
  'mediaid',
  'auth',
  'users',
  'runtime',
  'pending',
  'session',
  'secret',
  'stack',
  'error'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeToken(value, maxLength) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const token = value.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength || 64);
  return token || null;
}

function normalizeSourceType(value) {
  return normalizeToken(value, 64) || 'unknown';
}

function normalizeCapabilityToken(value) {
  const token = normalizeToken(value, 64);
  if (!token) return null;
  if (SUPPORT_TOKEN_MAP.has(token)) return SUPPORT_TOKEN_MAP.get(token);
  if (REPORT_TOKEN_MAP.has(token)) return REPORT_TOKEN_MAP.get(token);
  return null;
}

function scanForbiddenFieldCount(value) {
  let count = 0;

  function walk(item) {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isPlainObject(item)) return;

    for (const [key, child] of Object.entries(item)) {
      const normalizedKey = normalizeToken(key, 64) || '';
      if (normalizedKey) {
        for (const hint of FORBIDDEN_FIELD_HINTS) {
          if (normalizedKey.includes(hint)) {
            count += 1;
            break;
          }
        }
      }
      walk(child);
    }
  }

  walk(value);
  return count;
}

function collectMappedCandidates(input) {
  const source = isPlainObject(input) ? input : {};
  const tokens = [];

  function push(value) {
    const mappedToken = normalizeCapabilityToken(value);
    if (mappedToken) tokens.push(mappedToken);
  }

  push(source.candidateCapabilityToken);
  push(source.capabilityToken);
  push(source.capability);

  if (isPlainObject(source.orchestrationDecisionSummary)) {
    push(source.orchestrationDecisionSummary.candidateCapabilityToken);
  }

  if (isPlainObject(source.safeReplyDirective)) {
    push(source.safeReplyDirective.replyClass);
  }

  return Array.from(new Set(tokens));
}

function extractBoundedSupportReportToken(input) {
  const candidates = collectMappedCandidates(input);
  if (candidates.length !== 1) return null;
  return candidates[0];
}

function projectionLooksSafeStructured(projection) {
  if (!isPlainObject(projection)) return false;
  if (projection.schemaVersion !== CORTEX_CAPABILITY_PROJECTION_SCHEMA_VERSION) return false;

  const projectionStatus = normalizeToken(projection.projectionStatus, 32);
  const projectionSource = normalizeToken(projection.projectionSource, 48);
  const semanticSignalSource = normalizeToken(projection.semanticSignalSource, 48);

  if (projectionStatus !== 'strong' && projectionStatus !== 'advisory') return false;
  if (!projectionSource || projectionSource === 'legacy_route_metadata_only' || projectionSource === 'insufficient_signal') {
    return false;
  }
  if (!semanticSignalSource || semanticSignalSource === 'none') return false;
  if (projection.metadataOnly === true) return false;

  return true;
}

function semanticDecisionLooksValidated(decision) {
  return isPlainObject(decision)
    && decision.schemaVersion === SEMANTIC_CAPABILITY_DECISION_SCHEMA_VERSION;
}

function buildStructuredSourceInput(input, sourceType) {
  const source = isPlainObject(input) ? input : {};

  if (sourceType === 'capability_projection_summary') {
    const summaryInput = isPlainObject(source.capabilityProjectionSummary)
      ? source.capabilityProjectionSummary
      : source;
    const validation = validateCapabilityProjectionSummary(summaryInput);
    if (!validation.ok) return null;
    return {
      capabilityToken: validation.sanitized.capabilityToken,
      projectionStatus: validation.sanitized.projectionStatus,
      provenanceToken: validation.sanitized.provenanceToken,
      confidenceBand: validation.sanitized.confidenceBand,
      sourceRef: validation.sanitized.sourceRef,
      forbiddenFieldCount: validation.sanitized.forbiddenFieldCount
    };
  }

  if (sourceType === 'validated_capability_projection' || sourceType === 'cortex_capability_projection') {
    const capabilityProjection = isPlainObject(source.capabilityProjection)
      ? source.capabilityProjection
      : (isPlainObject(source.cortexCapabilityProjection) ? source.cortexCapabilityProjection : null);
    if (!projectionLooksSafeStructured(capabilityProjection)) return null;
    return {
      capability: capabilityProjection.capability
    };
  }

  if (sourceType === 'validated_semantic_capability_decision') {
    const capabilityDecision = isPlainObject(source.capabilityDecision)
      ? source.capabilityDecision
      : (isPlainObject(source.semanticCapabilityDecision) ? source.semanticCapabilityDecision : null);
    if (!semanticDecisionLooksValidated(capabilityDecision)) return null;
    return {
      capability: capabilityDecision.capability
    };
  }

  if (sourceType === 'structured_orch_decision') {
    return {
      candidateCapabilityToken: source.candidateCapabilityToken,
      capabilityToken: source.capabilityToken,
      orchestrationDecisionSummary: source.orchestrationDecisionSummary,
      safeReplyDirective: source.safeReplyDirective
    };
  }

  return null;
}

function normalizeSupportReportSignalFromStructuredCapability(input) {
  const source = isPlainObject(input) ? input : {};
  const sourceType = normalizeSourceType(
    source.sourceType
      || source.provenanceToken
      || source.provenance
      || (isPlainObject(source.capabilityProjectionSummary) ? 'capability_projection_summary' : null)
  );
  const forbiddenFieldCount = scanForbiddenFieldCount(source);
  const structuredSource = buildStructuredSourceInput(source, sourceType);
  const effectiveSourceType = sourceType === 'capability_projection_summary' && isPlainObject(structuredSource)
    ? normalizeSourceType(structuredSource.provenanceToken)
    : sourceType;
  const projectionStatusRejected = sourceType === 'capability_projection_summary'
    && isPlainObject(structuredSource)
    && structuredSource.projectionStatus !== 'strong'
    && structuredSource.projectionStatus !== 'advisory';
  const summaryForbiddenRejected = sourceType === 'capability_projection_summary'
    && isPlainObject(structuredSource)
    && structuredSource.forbiddenFieldCount !== 0;
  const candidateCapabilityToken = projectionStatusRejected || summaryForbiddenRejected
    ? null
    : extractBoundedSupportReportToken(structuredSource);
  const provenanceAccepted = ACCEPTED_PROVENANCE.has(effectiveSourceType) && structuredSource !== null;
  const provenanceRejected = REJECTED_PROVENANCE.has(sourceType) || !ACCEPTED_PROVENANCE.has(sourceType);

  return {
    sourceType: effectiveSourceType,
    candidateCapabilityToken,
    acceptedProvenance: provenanceAccepted && !!candidateCapabilityToken,
    structuredSourcePresent: structuredSource !== null,
    forbiddenFieldCount,
    reasonToken: candidateCapabilityToken
      ? 'bounded_support_report_token'
      : projectionStatusRejected
        ? 'projection_status_rejected'
        : summaryForbiddenRejected
          ? 'summary_forbidden_field_count_rejected'
      : provenanceRejected
        ? 'rejected_or_unknown_provenance'
        : structuredSource === null
          ? 'missing_or_unsafe_structured_source'
          : 'unsupported_capability_token'
  };
}

function buildSupportReportEvidenceTokenSummary(input) {
  const sourceList = Array.isArray(input)
    ? input
    : Array.isArray(input && input.sources)
      ? input.sources
      : [input];
  const normalized = sourceList
    .map(item => normalizeSupportReportSignalFromStructuredCapability(item))
    .filter(Boolean);

  const acceptedWithToken = normalized.filter(item => item.acceptedProvenance && item.candidateCapabilityToken);
  const uniqueTokens = Array.from(new Set(acceptedWithToken.map(item => item.candidateCapabilityToken)));
  const totalForbiddenFieldCount = normalized.reduce((sum, item) => sum + (item.forbiddenFieldCount || 0), 0);

  if (uniqueTokens.length !== 1) {
    return {
      candidateCapabilityToken: null,
      acceptedProvenance: false,
      sourceType: uniqueTokens.length > 1 ? 'unknown' : 'not_available',
      reasonToken: uniqueTokens.length > 1 ? 'ambiguous_structured_token' : 'no_safe_support_report_signal',
      forbiddenFieldCount: totalForbiddenFieldCount
    };
  }

  const selected = SOURCE_PRIORITY
    .map(sourceType => acceptedWithToken.find(item => item.sourceType === sourceType && item.candidateCapabilityToken === uniqueTokens[0]))
    .find(Boolean) || acceptedWithToken[0];

  return {
    candidateCapabilityToken: selected.candidateCapabilityToken,
    acceptedProvenance: true,
    sourceType: selected.sourceType,
    reasonToken: selected.reasonToken,
    forbiddenFieldCount: totalForbiddenFieldCount
  };
}

module.exports = {
  normalizeSupportReportSignalFromStructuredCapability,
  extractBoundedSupportReportToken,
  buildSupportReportEvidenceTokenSummary
};
