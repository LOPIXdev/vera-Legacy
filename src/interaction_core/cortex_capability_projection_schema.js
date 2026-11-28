'use strict';

const SCHEMA_VERSION = 'cortex_capability_projection.v1';

const PROJECTION_STATUSES = Object.freeze([
  'strong',
  'advisory',
  'insufficient_signal',
  'fail_closed'
]);

const CAPABILITIES = Object.freeze([
  'report_generation',
  'meal_lifecycle',
  'meal_pending_reply',
  'photo_pending_or_correction',
  'no_write_conversation_support',
  'safety_boundary',
  'memory_candidate',
  'access_boundary',
  'unknown_or_unclear_safe_fallback',
  'unavailable'
]);

const CONFIDENCE_TIERS = Object.freeze([
  'high',
  'medium',
  'low',
  'none'
]);

const PROJECTION_SOURCES = Object.freeze([
  'cortex_semantic_signal',
  'cortex_policy_validation',
  'validated_semantic_capability_decision',
  'unified_semantic_event',
  'legacy_route_metadata_only',
  'mixed_safe_sources',
  'insufficient_signal'
]);

const SEMANTIC_SIGNAL_SOURCES = Object.freeze([
  'cortex_semantic_signal',
  'cortex_policy_validation',
  'validated_semantic_capability_decision',
  'unified_semantic_event',
  'mixed_safe_sources',
  'none'
]);

const EVIDENCE_SOURCES = Object.freeze([
  'cortex_semantic_signal',
  'cortex_policy_validation',
  'validated_semantic_capability_decision',
  'unified_semantic_event',
  'legacy_route_metadata'
]);

const REQUIRED_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'projectionStatus',
  'capability',
  'confidenceTier',
  'projectionSource',
  'evidenceSources',
  'semanticSignalSource',
  'metadataOnly',
  'safety',
  'diagnostics'
]);

const ALLOWED_TOP_LEVEL_KEYS = Object.freeze(REQUIRED_TOP_LEVEL_KEYS.slice());

const FORBIDDEN_OUTPUT_KEYS = Object.freeze([
  'rawText',
  'transcript',
  'providerUserId',
  'wa_id',
  'messageId',
  'sourceMessageId',
  'mediaBytes',
  'rawPayload',
  'responseText',
  'token',
  'secret',
  'authorization',
  'phoneNumber'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 48);
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 48);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function normalizeEnum(value, allowed, fallback) {
  const token = normalizeToken(value, 64);
  return token && allowed.includes(token) ? token : fallback;
}

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  return fallback === true;
}

function normalizeTokenList(value, allowed, maxItems) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const token = normalizeToken(item, 48);
    if (!token) continue;
    if (Array.isArray(allowed) && !allowed.includes(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= (maxItems || 8)) break;
  }
  return out;
}

function normalizeDiagnostics(value) {
  const src = isPlainObject(value) ? value : {};
  return {
    reasonCodes: normalizeTokenList(src.reasonCodes, null, 10),
    evidenceHints: normalizeTokenList(src.evidenceHints, null, 10),
    ambiguityFlags: normalizeTokenList(src.ambiguityFlags, null, 6)
  };
}

function createCortexCapabilityProjection(overrides) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    projectionStatus: normalizeEnum(src.projectionStatus, PROJECTION_STATUSES, 'fail_closed'),
    capability: normalizeEnum(src.capability, CAPABILITIES, 'unavailable'),
    confidenceTier: normalizeEnum(src.confidenceTier, CONFIDENCE_TIERS, 'none'),
    projectionSource: normalizeEnum(src.projectionSource, PROJECTION_SOURCES, 'insufficient_signal'),
    evidenceSources: normalizeTokenList(src.evidenceSources, EVIDENCE_SOURCES, 4),
    semanticSignalSource: normalizeEnum(src.semanticSignalSource, SEMANTIC_SIGNAL_SOURCES, 'none'),
    metadataOnly: normalizeBoolean(src.metadataOnly, false),
    safety: {
      noWrite: normalizeBoolean(src.safety && src.safety.noWrite, true),
      noExecutorCall: normalizeBoolean(src.safety && src.safety.noExecutorCall, true),
      noCanonicalMutation: normalizeBoolean(src.safety && src.safety.noCanonicalMutation, true),
      noPendingMutation: normalizeBoolean(src.safety && src.safety.noPendingMutation, true),
      noReportMutation: normalizeBoolean(src.safety && src.safety.noReportMutation, true),
      noMemoryMutation: normalizeBoolean(src.safety && src.safety.noMemoryMutation, true)
    },
    diagnostics: normalizeDiagnostics(src.diagnostics)
  };
}

module.exports = {
  SCHEMA_VERSION,
  PROJECTION_STATUSES,
  CAPABILITIES,
  CONFIDENCE_TIERS,
  PROJECTION_SOURCES,
  SEMANTIC_SIGNAL_SOURCES,
  EVIDENCE_SOURCES,
  REQUIRED_TOP_LEVEL_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  FORBIDDEN_OUTPUT_KEYS,
  createCortexCapabilityProjection
};
