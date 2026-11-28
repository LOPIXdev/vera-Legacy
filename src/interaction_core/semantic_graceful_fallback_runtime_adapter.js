'use strict';

const {
  INPUT_SCHEMA_VERSION
} = require('./semantic_graceful_fallback_schema');
const {
  validateSemanticGracefulFallbackDecision,
  validateSemanticGracefulFallbackInput
} = require('./semantic_graceful_fallback_validator');
const {
  deriveSemanticGracefulFallback
} = require('./semantic_graceful_fallback_policy');
const {
  projectSemanticBoundaryToSgfInput
} = require('./semantic_conversation_boundary_projection');

const ADAPTER_MODULE_NAME = 'semantic_graceful_fallback_runtime_adapter';

const STATUS_BUILT = 'built';
const STATUS_REJECTED = 'rejected_invalid_bundle';

const ERROR_CODES = Object.freeze([
  'bundle_not_object',
  'bundle_contains_forbidden_key',
  'bundle_contains_unsafe_string',
  'bundle_summary_not_object',
  'bundle_missing_required_shape',
  'generated_input_invalid',
  'generated_decision_invalid'
]);

const ERROR_CODE_SET = new Set(ERROR_CODES);

const ALLOWED_BUNDLE_TOP_LEVEL_KEYS = new Set([
  'capabilityRuntimeSummary',
  'reportPromotionSummary',
  'validatedReportCandidateSummary',
  'usfgCandidateSummary',
  'safetyBoundarySummary',
  'conversationContextFlags',
  'routeSummary',
  'activeStateSummary',
  // V0.7 Semantic Boundary Runtime Adapter activation: a bounded, enum-only conversation boundary the
  // producer may carry. Projected into the SGF input (conversationContextSummary.semanticBoundary) by
  // buildInput; absent for every legacy bundle, so the path stays inert-by-absence.
  'conversationBoundarySummary'
]);

const INPUT_STRING_TOKEN_RE = /^[A-Za-z0-9_.:-]+$/;

function joinParts(parts) {
  return parts.join('');
}

function normalizeKey(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase();
}

function keyToken(parts) {
  return normalizeKey(joinParts(parts));
}

const FORBIDDEN_KEY_PARTS = Object.freeze([
  ['raw', 'User', 'Text'],
  ['raw', 'Text'],
  ['message', 'Text'],
  ['raw', 'Transcript'],
  ['transcript'],
  ['conversation', 'Transcript'],
  ['provider', 'Payload'],
  ['raw', 'Provider', 'Payload'],
  ['webhook', 'Payload'],
  ['raw', 'Webhook', 'Payload'],
  ['media', 'Bytes'],
  ['media', 'Binary'],
  ['media', 'Base', '64'],
  ['base', '64'],
  ['tok', 'en'],
  ['access', 'Token'],
  ['auth', 'Token'],
  ['authorization'],
  ['secret'],
  ['api', 'Key'],
  ['credential'],
  ['credentials'],
  ['cookie'],
  ['session'],
  ['session', 'File'],
  ['phone'],
  ['phone', 'Number'],
  ['wa', 'mid'],
  ['parsed', 'Period'],
  ['report', 'Period'],
  ['requested', 'Period'],
  ['period', 'Start'],
  ['period', 'End'],
  ['start', 'Date'],
  ['end', 'Date'],
  ['anchor', 'Date'],
  ['target', 'Date'],
  ['resolved', 'Date'],
  ['report', 'Target'],
  ['report', 'Target', 'Kind'],
  ['template', 'Id'],
  ['response', 'Pack', 'Id'],
  ['response', 'Pack'],
  ['exact', 'Output'],
  ['canonical', 'Reply', 'Text'],
  ['fixed', 'Reply'],
  ['reply', 'Text'],
  ['response', 'Text'],
  ['final', 'Response', 'Text'],
  ['turkish', 'Reply'],
  ['reply', 'Copy'],
  ['canonical', 'Copy'],
  ['scenario', 'Id'],
  ['fixture', 'Id'],
  ['fixture', 'Name'],
  ['case', 'Id'],
  ['test', 'Case', 'Id'],
  ['selected', 'Scenario'],
  ['medical', 'Diagnosis'],
  ['diagnosis'],
  ['diagnose'],
  ['therapy', 'Owner'],
  ['therapist'],
  ['crisis', 'Owner'],
  ['report', 'Markdown'],
  ['rendered', 'Report'],
  ['report', 'Html'],
  ['generated', 'Report'],
  ['report', 'Object'],
  ['promotion', 'Authorized'],
  ['write', 'Allowed'],
  ['canonical', 'Write', 'Allowed'],
  ['deterministic', 'Write', 'Authorized'],
  ['pending', 'Mutation', 'Allowed'],
  ['pending', 'Create', 'Allowed'],
  ['pending', 'Mutation'],
  ['canonical', 'Write'],
  ['memory', 'Write'],
  ['fake', 'Report'],
  ['fake', 'No', 'Data']
]);

const FORBIDDEN_KEY_TOKEN_SET = new Set(FORBIDDEN_KEY_PARTS.map(keyToken));

const PROTECTED_OWNER_TOKENS = new Set([
  'safety_boundary_owner',
  'meal_lifecycle',
  'meal_clarification',
  'meal_pending_confirmation',
  'profile_semantic',
  'profile_write',
  'media',
  'photo',
  'voice_transcription_retry',
  'access',
  'access_gate',
  'auth',
  'identity',
  'identity_linking',
  'active_pending',
  'active_question'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function uniqueErrors(errors) {
  const out = [];
  for (const code of errors) {
    if (ERROR_CODE_SET.has(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

function rejected(errors) {
  return {
    adapterStatus: STATUS_REJECTED,
    input: null,
    decision: null,
    errors: uniqueErrors(errors)
  };
}

function containsUnsafeString(value) {
  if (typeof value !== 'string') return false;
  return value.length > 80
    || !INPUT_STRING_TOKEN_RE.test(value)
    || /https?:\/\//i.test(value)
    || /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret)\b/i.test(value)
    || /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{8,}\b/.test(value)
    || /(?:^|\D)\+\d{8,15}(?:\D|$)/.test(value)
    || /\b\d{10,15}\b/.test(value)
    || /\bwamid(?:\.|:)[A-Za-z0-9._-]{8,}/i.test(value)
    || /\b[A-Za-z0-9-]{48,}\b/.test(value)
    || /\b(?:data:image|data:audio|base64)\b/i.test(value)
    || /\b[A-Za-z0-9+/]{80,}={0,2}\b/.test(value);
}

function keyIsForbidden(key) {
  const normalized = normalizeKey(key);
  if (normalized === keyToken(['capability', 'Token'])) return false;
  if (normalized === keyToken(['write', 'Policy'])) return false;
  if (normalized === keyToken(['promote', 'Now'])) return false;
  return FORBIDDEN_KEY_TOKEN_SET.has(normalized);
}

function scanBundleValue(value, errors, depth) {
  if (depth > 6) {
    errors.push('bundle_missing_required_shape');
    return;
  }

  if (value == null) return;

  if (Array.isArray(value)) {
    if (value.length > 8) errors.push('bundle_missing_required_shape');
    for (const entry of value) scanBundleValue(entry, errors, depth + 1);
    return;
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 32) errors.push('bundle_missing_required_shape');
    for (const [key, entryValue] of Object.entries(value)) {
      if (keyIsForbidden(key)) errors.push('bundle_contains_forbidden_key');
      scanBundleValue(entryValue, errors, depth + 1);
    }
    return;
  }

  if (typeof value === 'string') {
    if (containsUnsafeString(value)) errors.push('bundle_contains_unsafe_string');
    return;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) errors.push('bundle_missing_required_shape');
    return;
  }

  if (typeof value === 'boolean') return;
  errors.push('bundle_missing_required_shape');
}

function validateBundle(bundle) {
  const errors = [];
  if (!isPlainObject(bundle)) return ['bundle_not_object'];

  for (const [key, value] of Object.entries(bundle)) {
    if (!ALLOWED_BUNDLE_TOP_LEVEL_KEYS.has(key)) errors.push('bundle_contains_forbidden_key');
    if (!isPlainObject(value)) errors.push('bundle_summary_not_object');
  }

  const capabilityRuntimeSummary = isPlainObject(bundle.capabilityRuntimeSummary)
    ? bundle.capabilityRuntimeSummary
    : {};
  if (hasOwn(capabilityRuntimeSummary, 'targetedExtractor')
    && !isPlainObject(capabilityRuntimeSummary.targetedExtractor)) {
    errors.push('bundle_missing_required_shape');
  }

  scanBundleValue(bundle, errors, 0);
  return uniqueErrors(errors);
}

function summary(bundle, key) {
  return isPlainObject(bundle && bundle[key]) ? bundle[key] : {};
}

function nestedSummary(obj, key) {
  return isPlainObject(obj && obj[key]) ? obj[key] : {};
}

function assignIfPresent(out, outKey, src, srcKey) {
  const sourceKey = srcKey || outKey;
  if (hasOwn(src, sourceKey)) out[outKey] = src[sourceKey];
}

function protectedOwnerTokenFromValue(value) {
  return typeof value === 'string' && PROTECTED_OWNER_TOKENS.has(value) ? value : null;
}

function scanForProtectedOwnerToken(value) {
  if (protectedOwnerTokenFromValue(value)) return true;
  if (Array.isArray(value)) return value.some(scanForProtectedOwnerToken);
  if (!isPlainObject(value)) return false;
  return Object.values(value).some(scanForProtectedOwnerToken);
}

function hasProtectedOwnerSignal(bundle) {
  const route = summary(bundle, 'routeSummary');
  const active = summary(bundle, 'activeStateSummary');
  const safety = summary(bundle, 'safetyBoundarySummary');
  const flags = summary(bundle, 'conversationContextFlags');

  return route.protectedOwnerActive === true
    || active.protectedOwnerActive === true
    || safety.protectedOwnerActive === true
    || safety.urgentSafetyOwnerActive === true
    || flags.pendingLifecycleOwnerActive === true
    || flags.activePendingOwner === true
    || flags.activeQuestionPresent === true
    || scanForProtectedOwnerToken(bundle);
}

function buildRouteResultSummary(bundle, protectedOwnerActive) {
  const route = summary(bundle, 'routeSummary');
  const out = {};
  assignIfPresent(out, 'currentOwner', route);
  assignIfPresent(out, 'routeFamily', route);
  out.protectedOwnerActive = route.protectedOwnerActive === true || protectedOwnerActive;
  assignIfPresent(out, 'currentResponseSource', route);
  return out;
}

function buildCapabilitySummary(bundle) {
  const capability = summary(bundle, 'capabilityRuntimeSummary');
  const out = {};
  for (const key of [
    'capabilityToken',
    'confidenceBucket',
    'intentFamily',
    'offScope',
    'unsupportedNearScope',
    'capabilityStatus',
    'reportOrTrackingSignal',
    'lowConfidenceReportOrTracking'
  ]) {
    assignIfPresent(out, key, capability);
  }
  return out;
}

function buildTargetedExtractorSummary(bundle) {
  const capability = summary(bundle, 'capabilityRuntimeSummary');
  const targeted = nestedSummary(capability, 'targetedExtractor');
  const out = {
    statusFamily: 'not_applicable',
    contractPresence: false,
    requestedPeriodPresence: false
  };
  for (const key of [
    'statusFamily',
    'failureFamily',
    'requestMode',
    'contractPresence',
    'requestedPeriodPresence'
  ]) {
    assignIfPresent(out, key, targeted);
  }
  return out;
}

function buildReportContractSummary(bundle) {
  const capability = summary(bundle, 'capabilityRuntimeSummary');
  const out = {};
  for (const key of [
    'reportIntentPresent',
    'writeIntentPresent',
    'explicitNonReport',
    'intentStrength',
    'periodSignal',
    'periodStatus',
    'targetStatus',
    'safeReportContractAvailable'
  ]) {
    assignIfPresent(out, key, capability);
  }
  return out;
}

function buildReportCandidateSummary(bundle) {
  const candidate = summary(bundle, 'validatedReportCandidateSummary');
  const out = {};
  assignIfPresent(out, 'validatedReportCandidate', candidate);
  assignIfPresent(out, 'candidateStatus', candidate);
  assignIfPresent(out, 'candidateSummary', candidate, 'summary');
  assignIfPresent(out, 'candidateProvenanceTier', candidate, 'provenanceTier');
  assignIfPresent(out, 'currentDefaultRiskObserved', candidate);
  return out;
}

function buildUsfgSummary(bundle) {
  const usfg = summary(bundle, 'usfgCandidateSummary');
  const out = {};
  for (const key of [
    'reached',
    'applied',
    'policy',
    'reason',
    'currentDayFramingBlocked'
  ]) {
    assignIfPresent(out, key, usfg);
  }
  return out;
}

function buildFinalizationSummary(bundle, protectedOwnerActive) {
  const active = summary(bundle, 'activeStateSummary');
  const promotion = summary(bundle, 'reportPromotionSummary');
  return {
    protectedOwnerActive: active.protectedOwnerActive === true || protectedOwnerActive,
    safeFallbackAllowed: protectedOwnerActive
      ? true
      : (hasOwn(active, 'safeFallbackAllowed') ? active.safeFallbackAllowed : true),
    noWriteProof: true,
    noPendingProof: true,
    routePromotionBlocked: promotion.promoteNow !== true,
    currentDefaultBlocked: true
  };
}

function buildSafetyBoundarySummary(bundle, protectedOwnerActive) {
  const safety = summary(bundle, 'safetyBoundarySummary');
  const out = {};
  assignIfPresent(out, 'capabilityToken', safety);
  assignIfPresent(out, 'safetyBoundaryProvenance', safety);
  assignIfPresent(out, 'writePolicy', safety);
  out.protectedOwnerActive = safety.protectedOwnerActive === true || protectedOwnerActive;
  out.urgentSafetyOwnerActive = safety.urgentSafetyOwnerActive === true;
  assignIfPresent(out, 'safetyClass', safety);
  return out;
}

function buildConversationContextSummary(bundle, protectedOwnerActive) {
  const flags = summary(bundle, 'conversationContextFlags');
  return {
    pendingLifecycleOwnerActive: flags.pendingLifecycleOwnerActive === true || protectedOwnerActive,
    activePendingOwner: flags.activePendingOwner === true
      || flags.activeQuestionPresent === true
      || protectedOwnerActive,
    explicitNegationPresent: flags.explicitNegationPresent === true,
    supportiveNeedPresent: flags.supportiveNeedPresent === true,
    pureNoWriteConversation: flags.pureNoWriteConversation === true
  };
}

// V0.7 Semantic Boundary Runtime Adapter activation (env-free, inert-by-absence): if the producer
// carried a bounded enum-only boundary on the bundle, project it into the SGF input under
// conversationContextSummary.semanticBoundary so the policy can reach a distinct, non-collapsing
// family. No boundary (legacy bundle) -> the original input is returned byte-identical; an invalid
// boundary is rejected inside the projection and likewise leaves the input unchanged. No env, no
// provider, no state write.
function maybeProjectSemanticBoundary(bundle, input) {
  const boundary = isPlainObject(bundle) && isPlainObject(bundle.conversationBoundarySummary)
    ? bundle.conversationBoundarySummary
    : null;
  if (!boundary) return input;
  return projectSemanticBoundaryToSgfInput(boundary, input);
}

function buildInput(bundle) {
  const protectedOwnerActive = hasProtectedOwnerSignal(bundle);
  const input = {
    schemaVersion: INPUT_SCHEMA_VERSION,
    routeResultSummary: buildRouteResultSummary(bundle, protectedOwnerActive),
    capabilitySummary: buildCapabilitySummary(bundle),
    targetedExtractorSummary: buildTargetedExtractorSummary(bundle),
    reportContractSummary: buildReportContractSummary(bundle),
    reportCandidateSummary: buildReportCandidateSummary(bundle),
    usfgSummary: buildUsfgSummary(bundle),
    finalizationSummary: buildFinalizationSummary(bundle, protectedOwnerActive),
    safetyBoundarySummary: buildSafetyBoundarySummary(bundle, protectedOwnerActive),
    conversationContextSummary: buildConversationContextSummary(bundle, protectedOwnerActive)
  };
  return maybeProjectSemanticBoundary(bundle, input);
}

function buildSemanticGracefulFallbackInputFromEvidenceBundle(bundle) {
  const bundleErrors = validateBundle(bundle);
  if (bundleErrors.length > 0) return rejected(bundleErrors);

  const input = buildInput(bundle);
  const inputValidation = validateSemanticGracefulFallbackInput(input);
  if (!inputValidation.valid) return rejected(['generated_input_invalid']);

  return {
    adapterStatus: STATUS_BUILT,
    input,
    decision: null,
    errors: []
  };
}

function deriveSemanticGracefulFallbackFromEvidenceBundle(bundle) {
  const buildResult = buildSemanticGracefulFallbackInputFromEvidenceBundle(bundle);
  if (buildResult.adapterStatus !== STATUS_BUILT) return buildResult;

  const decision = deriveSemanticGracefulFallback(buildResult.input);
  const decisionValidation = validateSemanticGracefulFallbackDecision(decision);
  if (!decisionValidation.valid) return rejected(['generated_decision_invalid']);

  return {
    adapterStatus: STATUS_BUILT,
    input: buildResult.input,
    decision,
    errors: []
  };
}

module.exports = {
  ADAPTER_MODULE_NAME,
  buildSemanticGracefulFallbackInputFromEvidenceBundle,
  deriveSemanticGracefulFallbackFromEvidenceBundle
};
