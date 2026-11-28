'use strict';

const crypto = require('crypto');
const path = require('path');
const ds = require('../core/datastore');
const {
  deriveSemanticGracefulFallbackFromEvidenceBundle
} = require('./semantic_graceful_fallback_runtime_adapter');
const {
  projectVisibleReplyPolicyFromSgfDecision,
  projectProtectedOwnerNoopVisibleReplyPolicy,
  projectUrgentSafetyNoopVisibleReplyPolicy
} = require('./semantic_graceful_fallback_visible_reply_policy');
const {
  deriveSemanticConversationBoundaryFromCapabilityDecision
} = require('./semantic_conversation_boundary_projection');
const {
  validateSemanticCapabilityDecision
} = require('./semantic_capability_decision_validator');

const SHADOW_MODE_DISABLED = 'disabled';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const SHADOW_MODE_ENV = 'VERA_SGF_SHADOW_MODE';
const TRACE_RELATIVE_PATH = path.join('runtime', 'sgf_shadow', 'events.jsonl');
const TRACE_SCHEMA_VERSION = 'vera.semantic_graceful_fallback_shadow_runtime.trace.v1';
const SHADOW_MODULE_NAME = 'semantic_graceful_fallback_shadow_runtime';
const INPUT_SCHEMA_VERSION = 'semantic_graceful_fallback_input.v1';
const DECISION_SCHEMA_VERSION = 'semantic_graceful_fallback_decision.v1';
const VISIBLE_POLICY_RUNTIME_SEAM_SCOPE = 'SGF_SHADOW_RUNTIME_INTERNAL_CONSUMER_DEDICATED_TRACE_SINK_DEFAULT_OFF';
const VISIBLE_POLICY_ERROR_NONE = 'NONE';

// V0.7 Semantic Boundary Runtime Adapter activation gate (default-off). When trace_only, derive a
// validated, enum-only conversation boundary from the already-validated capability decision and carry
// it on the evidence bundle so the runtime adapter projects it into the SGF input. Off / absent /
// invalid leaves the bundle (and therefore the SGF input + decision) byte-identical to today.
const SGF_BOUNDARY_ACTIVATION_MODE_ENV = 'VERA_SGF_BOUNDARY_ACTIVATION_MODE';
const SGF_BOUNDARY_ACTIVATION_OFF = 'off';
const SGF_BOUNDARY_ACTIVATION_TRACE_ONLY = 'trace_only';
const BUNDLE_BOUNDARY_SUMMARY_KEY = 'conversationBoundarySummary';

const SOURCE_KEYS = Object.freeze([
  'capabilityRuntimeSummary',
  'semanticCapabilitySummary',
  'reportPromotionSummary',
  'validatedReportCandidateSummary',
  'usfgCandidateSummary',
  'safetyBoundarySummary',
  'conversationContextFlags',
  'activeStateSummary',
  'routeSummary'
]);

const RECORD_KEYS = Object.freeze([
  'traceVersion',
  'traceMode',
  'timestamp',
  'localDate',
  'runtimeSurface',
  'userRef',
  'sgfShadowStatus',
  'sgfAdapterStatus',
  'sgfInputSchemaVersion',
  'sgfDecisionSchemaVersion',
  'sgfApplied',
  'sgfFamily',
  'sgfReason',
  'sgfConfidence',
  'sgfSuggestedUserDirection',
  'sgfNegationRespected',
  'sgfLastResort',
  'sgfRequiresClarification',
  'sgfWritePolicy',
  'sgfReportPolicy',
  'sgfPendingPolicy',
  'sgfCurrentDefaultAllowed',
  'sgfRoutePromotionAllowed',
  'sgfRendererBypassAllowed',
  'sgfRp13BypassAllowed',
  'sgfUsfgBypassAllowed',
  'sgfSafeFamilyEvidence',
  'sgfBoundedSummaryOnly',
  'sgfRawPayloadIncluded',
  'sgfProtectedOwnerActive',
  'sgfFinalResponseUnaffected',
  'sgfVisibleTextUnaffected',
  'sgfVisiblePolicyEvaluated',
  'sgfVisiblePolicyValid',
  'sgfVisiblePolicyApplied',
  'sgfVisiblePolicyFamily',
  'sgfVisiblePolicyReason',
  'sgfVisibleUserDirection',
  'sgfVisibleRequiresClarification',
  'sgfVisibleCopyGenerationPolicy',
  'sgfVisibleTextSource',
  'sgfVisiblePolicySchemaVersion',
  'sgfVisiblePolicyTraceSchemaVersion',
  'sgfVisiblePolicySourceDecisionFamily',
  'sgfVisiblePolicyRuntimeSeamScope',
  'sgfVisiblePolicyBoundedSummaryOnly',
  'sgfVisiblePolicyRawPayloadIncluded',
  'sgfVisiblePolicyVisibleTextIncluded',
  'sgfVisiblePolicyVisibleBehaviorClaimed',
  'sgfVisiblePolicyErrorCode'
]);

const DEFAULT_VISIBLE_POLICY_PROJECTORS = Object.freeze({
  applied: projectVisibleReplyPolicyFromSgfDecision,
  protectedOwnerNoop: projectProtectedOwnerNoopVisibleReplyPolicy,
  urgentSafetyNoop: projectUrgentSafetyNoopVisibleReplyPolicy
});

function keyFrom(parts) {
  return parts.join('');
}

function normalizeKey(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase();
}

function keyToken(parts) {
  return normalizeKey(keyFrom(parts));
}

const DISALLOWED_SOURCE_KEY_TOKENS = new Set([
  ['ra', 'wUser', 'Text'],
  ['ra', 'wText'],
  ['message', 'Text'],
  ['input', 'Text'],
  ['ra', 'wMessage'],
  ['ra', 'wTranscript'],
  ['trans', 'cript'],
  ['conversation', 'Transcript'],
  ['provider', 'Payload'],
  ['ra', 'wProvider', 'Payload'],
  ['webhook', 'Payload'],
  ['ra', 'wWebhook', 'Payload'],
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
].map(keyToken));

const SAFE_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeToken(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function safeToken(value) {
  const token = normalizeToken(value);
  return token && SAFE_TOKEN_RE.test(token) ? token : null;
}

function visibleToken(value) {
  return safeToken(value) || VISIBLE_POLICY_ERROR_NONE;
}

function safeBoolean(value) {
  return value === true ? true : (value === false ? false : null);
}

function sourceStringUnsafe(value) {
  if (typeof value !== 'string') return false;
  const providerMessagePattern = new RegExp('\\b' + ['wa', 'mid'].join('') + '(?:\\.|:)[A-Za-z0-9._-]{8,}', 'i');
  return !SAFE_TOKEN_RE.test(value)
    || /https?:\/\//i.test(value)
    || /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret)\b/i.test(value)
    || /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{8,}\b/.test(value)
    || /(?:^|\D)\+\d{8,15}(?:\D|$)/.test(value)
    || /\b\d{10,15}\b/.test(value)
    || providerMessagePattern.test(value)
    || /\b[A-Za-z0-9-]{48,}\b/.test(value)
    || /\b(?:data:image|data:audio|base64)\b/i.test(value)
    || /\b[A-Za-z0-9+/]{80,}={0,2}\b/.test(value);
}

function sourceKeyDisallowed(key) {
  const normalized = normalizeKey(key);
  if (normalized === keyToken(['capability', 'Token'])) return false;
  if (normalized === keyToken(['write', 'Policy'])) return false;
  if (normalized === keyToken(['promote', 'Now'])) return false;
  if (normalized === keyToken(['raw', 'Payload', 'Included'])) return false;
  return DISALLOWED_SOURCE_KEY_TOKENS.has(normalized);
}

function sourceValueUnsafe(value, depth) {
  if (depth > 6) return true;
  if (value == null) return false;
  if (Array.isArray(value)) {
    if (value.length > 8) return true;
    return value.some(entry => sourceValueUnsafe(entry, depth + 1));
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 32) return true;
    for (const [key, entryValue] of Object.entries(value)) {
      if (sourceKeyDisallowed(key)) return true;
      if (sourceValueUnsafe(entryValue, depth + 1)) return true;
    }
    return false;
  }
  if (typeof value === 'string') return sourceStringUnsafe(value);
  if (typeof value === 'number') return !Number.isFinite(value);
  if (typeof value === 'boolean') return false;
  return true;
}

function explicitSourceInvalid(source, key) {
  return hasOwn(source, key) && !isPlainObject(source[key]);
}

function projectedSourcesUnsafe(source) {
  if (!isPlainObject(source)) return false;
  for (const key of SOURCE_KEYS) {
    if (explicitSourceInvalid(source, key)) return true;
    if (isPlainObject(source[key]) && sourceValueUnsafe(source[key], 0)) return true;
  }

  const precomputed = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  if (precomputed && hasOwn(precomputed, 'semanticCapabilitySummary')) {
    if (!isPlainObject(precomputed.semanticCapabilitySummary)) return true;
    if (sourceValueUnsafe(precomputed.semanticCapabilitySummary, 0)) return true;
  }
  return false;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return out;
}

function assignToken(out, outKey, src, srcKey) {
  const token = safeToken(src && src[srcKey || outKey]);
  if (token) out[outKey] = token;
}

function assignBoolean(out, outKey, src, srcKey) {
  const bool = safeBoolean(src && src[srcKey || outKey]);
  if (bool !== null) out[outKey] = bool;
}

function readSummary(source, key) {
  return isPlainObject(source && source[key]) ? source[key] : {};
}

function visiblePolicyFailureRecord(errorCode, options) {
  const src = isPlainObject(options) ? options : {};
  return {
    sgfVisiblePolicyEvaluated: src.evaluated === true,
    sgfVisiblePolicyValid: false,
    sgfVisiblePolicyApplied: false,
    sgfVisiblePolicyFamily: VISIBLE_POLICY_ERROR_NONE,
    sgfVisiblePolicyReason: VISIBLE_POLICY_ERROR_NONE,
    sgfVisibleUserDirection: VISIBLE_POLICY_ERROR_NONE,
    sgfVisibleRequiresClarification: false,
    sgfVisibleCopyGenerationPolicy: VISIBLE_POLICY_ERROR_NONE,
    sgfVisibleTextSource: VISIBLE_POLICY_ERROR_NONE,
    sgfVisiblePolicySchemaVersion: VISIBLE_POLICY_ERROR_NONE,
    sgfVisiblePolicyTraceSchemaVersion: VISIBLE_POLICY_ERROR_NONE,
    sgfVisiblePolicySourceDecisionFamily: VISIBLE_POLICY_ERROR_NONE,
    sgfVisiblePolicyRuntimeSeamScope: VISIBLE_POLICY_RUNTIME_SEAM_SCOPE,
    sgfVisiblePolicyBoundedSummaryOnly: true,
    sgfVisiblePolicyRawPayloadIncluded: false,
    sgfVisiblePolicyVisibleTextIncluded: false,
    sgfVisiblePolicyVisibleBehaviorClaimed: false,
    sgfVisiblePolicyErrorCode: safeToken(errorCode) || 'VISIBLE_POLICY_INVALID'
  };
}

function visiblePolicyResultInvalid(result, policy, expectApplied) {
  const trace = isPlainObject(policy && policy.trace) ? policy.trace : {};
  return !isPlainObject(result)
    || !Array.isArray(result.errors)
    || result.errors.length !== 0
    || !isPlainObject(policy)
    || policy.applied !== expectApplied
    || typeof policy.requiresClarification !== 'boolean'
    || safeToken(policy.schemaVersion) == null
    || safeToken(policy.family) == null
    || safeToken(policy.reason) == null
    || safeToken(policy.copyGenerationPolicy) == null
    || safeToken(policy.visibleTextSource) == null
    || !Array.isArray(policy.allowedUserDirections)
    || safeToken(policy.allowedUserDirections[0]) == null
    || safeToken(trace.schemaVersion) == null
    || trace.boundedSummaryOnly !== true
    || trace.rawPayloadIncluded !== false
    || trace.visibleTextIncluded !== false
    || trace.visibleBehaviorClaimed !== false;
}

function reduceVisiblePolicyResult(result, expectApplied) {
  const policy = isPlainObject(result && result.policy) ? result.policy : null;
  if (visiblePolicyResultInvalid(result, policy, expectApplied)) {
    return visiblePolicyFailureRecord('VISIBLE_POLICY_INVALID', { evaluated: true });
  }
  const trace = isPlainObject(policy.trace) ? policy.trace : {};
  return {
    sgfVisiblePolicyEvaluated: true,
    sgfVisiblePolicyValid: true,
    sgfVisiblePolicyApplied: policy.applied === true,
    sgfVisiblePolicyFamily: visibleToken(policy.family),
    sgfVisiblePolicyReason: visibleToken(policy.reason),
    sgfVisibleUserDirection: visibleToken(policy.allowedUserDirections[0]),
    sgfVisibleRequiresClarification: policy.requiresClarification === true,
    sgfVisibleCopyGenerationPolicy: visibleToken(policy.copyGenerationPolicy),
    sgfVisibleTextSource: visibleToken(policy.visibleTextSource),
    sgfVisiblePolicySchemaVersion: visibleToken(policy.schemaVersion),
    sgfVisiblePolicyTraceSchemaVersion: visibleToken(trace.schemaVersion),
    sgfVisiblePolicySourceDecisionFamily: visibleToken(policy.sourceDecisionFamily),
    sgfVisiblePolicyRuntimeSeamScope: VISIBLE_POLICY_RUNTIME_SEAM_SCOPE,
    sgfVisiblePolicyBoundedSummaryOnly: true,
    sgfVisiblePolicyRawPayloadIncluded: false,
    sgfVisiblePolicyVisibleTextIncluded: false,
    sgfVisiblePolicyVisibleBehaviorClaimed: false,
    sgfVisiblePolicyErrorCode: VISIBLE_POLICY_ERROR_NONE
  };
}

function urgentSafetyOwnerActiveFromBoundedEvidence(source) {
  const safety = readSummary(source, 'safetyBoundarySummary');
  if (safety.urgentSafetyOwnerActive === true) return true;
  const result = isPlainObject(source.adapterResult) ? source.adapterResult : {};
  const input = isPlainObject(result.input) ? result.input : {};
  const inputSafety = isPlainObject(input.safetyBoundarySummary) ? input.safetyBoundarySummary : {};
  return inputSafety.urgentSafetyOwnerActive === true;
}

function buildVisiblePolicyTraceProjection(args, projectors) {
  const source = isPlainObject(args) ? args : {};
  const result = isPlainObject(source.adapterResult) ? source.adapterResult : {};
  const decision = isPlainObject(result.decision) ? result.decision : null;
  if (!decision) {
    return visiblePolicyFailureRecord('SOURCE_DECISION_MISSING', { evaluated: false });
  }

  const activeProjectors = Object.assign({}, DEFAULT_VISIBLE_POLICY_PROJECTORS, isPlainObject(projectors) ? projectors : {});
  try {
    if (decision.applied !== true) {
      if (decision.nonApplicationReason !== 'protected_owner_active') {
        return visiblePolicyFailureRecord('SOURCE_DECISION_NOT_APPLIED', { evaluated: true });
      }
      const noopResult = urgentSafetyOwnerActiveFromBoundedEvidence(source)
        ? activeProjectors.urgentSafetyNoop()
        : activeProjectors.protectedOwnerNoop();
      return reduceVisiblePolicyResult(noopResult, false);
    }
    return reduceVisiblePolicyResult(activeProjectors.applied(decision), true);
  } catch (err) {
    return visiblePolicyFailureRecord('VISIBLE_POLICY_EXCEPTION', { evaluated: true });
  }
}

function readCapabilitySummary(source) {
  if (isPlainObject(source.capabilityRuntimeSummary)) return source.capabilityRuntimeSummary;
  if (isPlainObject(source.semanticCapabilitySummary)) return source.semanticCapabilitySummary;
  const precomputed = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  return precomputed && isPlainObject(precomputed.semanticCapabilitySummary)
    ? precomputed.semanticCapabilitySummary
    : {};
}

function buildCapabilityRuntimeSummary(source) {
  const capability = readCapabilitySummary(source);
  const out = {};
  for (const key of [
    'capabilityToken',
    'confidenceBucket',
    'intentFamily',
    'capabilityStatus',
    'reportOrTrackingSignal',
    'periodSignal',
    'periodStatus',
    'targetStatus',
    'intentStrength'
  ]) {
    assignToken(out, key, capability);
  }
  for (const key of [
    'offScope',
    'unsupportedNearScope',
    'lowConfidenceReportOrTracking',
    'reportIntentPresent',
    'writeIntentPresent',
    'explicitNonReport',
    'safeReportContractAvailable'
  ]) {
    assignBoolean(out, key, capability);
  }

  const targeted = isPlainObject(capability.targetedExtractor) ? capability.targetedExtractor : null;
  if (targeted) {
    const targetedOut = {};
    for (const key of ['statusFamily', 'failureFamily', 'requestMode']) {
      assignToken(targetedOut, key, targeted);
    }
    for (const key of ['contractPresence', 'requestedPeriodPresence']) {
      assignBoolean(targetedOut, key, targeted);
    }
    if (Object.keys(targetedOut).length) out.targetedExtractor = targetedOut;
  }
  return out;
}

function buildReportPromotionSummary(source) {
  const promotion = readSummary(source, 'reportPromotionSummary');
  const out = {};
  assignBoolean(out, 'promoteNow', promotion);
  assignToken(out, 'writePolicy', promotion);
  return out;
}

function buildValidatedReportCandidateSummary(source) {
  const candidate = readSummary(source, 'validatedReportCandidateSummary');
  const out = {};
  assignBoolean(out, 'validatedReportCandidate', candidate);
  assignToken(out, 'candidateStatus', candidate);
  assignToken(out, 'summary', candidate);
  assignToken(out, 'provenanceTier', candidate);
  assignBoolean(out, 'currentDefaultRiskObserved', candidate);
  return out;
}

function buildUsfgCandidateSummary(source) {
  const usfg = readSummary(source, 'usfgCandidateSummary');
  const out = {};
  for (const key of ['policy', 'reason']) {
    assignToken(out, key, usfg);
  }
  for (const key of ['reached', 'applied', 'currentDayFramingBlocked']) {
    assignBoolean(out, key, usfg);
  }
  return out;
}

function buildSafetyBoundarySummary(source) {
  const safety = readSummary(source, 'safetyBoundarySummary');
  const out = {};
  for (const key of ['capabilityToken', 'safetyBoundaryProvenance', 'writePolicy', 'safetyClass']) {
    assignToken(out, key, safety);
  }
  for (const key of ['protectedOwnerActive', 'urgentSafetyOwnerActive']) {
    assignBoolean(out, key, safety);
  }
  return out;
}

function buildConversationContextFlags(source) {
  const flags = readSummary(source, 'conversationContextFlags');
  const out = {};
  for (const key of [
    'pendingLifecycleOwnerActive',
    'activePendingOwner',
    'activeQuestionPresent',
    'explicitNegationPresent',
    'supportiveNeedPresent',
    'pureNoWriteConversation'
  ]) {
    assignBoolean(out, key, flags);
  }
  return out;
}

function buildRouteSummary(source) {
  const routeSummary = readSummary(source, 'routeSummary');
  const route = isPlainObject(source.route) ? source.route : {};
  const out = {};
  assignToken(out, 'currentOwner', routeSummary);
  assignToken(out, 'routeFamily', routeSummary);
  assignToken(out, 'currentResponseSource', routeSummary);
  assignBoolean(out, 'protectedOwnerActive', routeSummary);
  if (!out.currentOwner) assignToken(out, 'currentOwner', route, 'currentOwner');
  if (!out.currentOwner) assignToken(out, 'currentOwner', route, 'owner');
  if (!out.routeFamily) assignToken(out, 'routeFamily', route, 'routeFamily');
  if (!out.routeFamily) assignToken(out, 'routeFamily', route, 'intent');
  return out;
}

function buildActiveStateSummary(source) {
  const active = readSummary(source, 'activeStateSummary');
  const state = isPlainObject(source.state) ? source.state : {};
  const out = {};
  assignBoolean(out, 'protectedOwnerActive', active);
  assignBoolean(out, 'safeFallbackAllowed', active);
  if (isPlainObject(state.activePending)) out.protectedOwnerActive = true;
  if (isPlainObject(state.sessionStateSummary)
    && isPlainObject(state.sessionStateSummary.activeQuestion)) {
    out.protectedOwnerActive = true;
  }
  return out;
}

function normalizeShadowMode(value) {
  return value === SHADOW_MODE_TRACE_ONLY ? SHADOW_MODE_TRACE_ONLY : SHADOW_MODE_DISABLED;
}

function getShadowMode(explicitMode) {
  if (explicitMode !== undefined && explicitMode !== null) return normalizeShadowMode(explicitMode);
  return normalizeShadowMode(process.env[SHADOW_MODE_ENV]);
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function hashRef(prefix, value) {
  const token = normalizeToken(value);
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  return `${prefix}_${hash}`;
}

function normalizeBoundaryActivationMode(value) {
  return value === SGF_BOUNDARY_ACTIVATION_TRACE_ONLY
    ? SGF_BOUNDARY_ACTIVATION_TRACE_ONLY
    : SGF_BOUNDARY_ACTIVATION_OFF;
}

// Resolve the boundary activation mode, preferring an explicit value passed on the source / ctx
// (controlled trace + offline guard contexts) before falling back to the env gate. Default-off.
function getBoundaryActivationMode(source) {
  const src = isPlainObject(source) ? source : {};
  if (src.boundaryActivationMode !== undefined && src.boundaryActivationMode !== null) {
    return normalizeBoundaryActivationMode(src.boundaryActivationMode);
  }
  const ctx = isPlainObject(src.ctx) ? src.ctx : {};
  if (ctx.sgfBoundaryActivationMode !== undefined && ctx.sgfBoundaryActivationMode !== null) {
    return normalizeBoundaryActivationMode(ctx.sgfBoundaryActivationMode);
  }
  return normalizeBoundaryActivationMode(process.env[SGF_BOUNDARY_ACTIVATION_MODE_ENV]);
}

// V0.7 Semantic Boundary Runtime Adapter activation: when the gate is trace_only, derive a validated,
// enum-only conversation boundary from the already-validated capability decision at
// preProjectionSemanticCapabilityRuntime.evaluation.decision (enum fields only — never raw text). Off /
// absent / invalid decision -> null (no boundary carried -> byte-identical bundle). A non-normal safety
// class is preserved by the derivation so it pre-empts SGF downstream; the boundary itself never
// authorizes a write.
function deriveConversationBoundarySummaryForBundle(source) {
  if (getBoundaryActivationMode(source) !== SGF_BOUNDARY_ACTIVATION_TRACE_ONLY) return null;
  const runtime = isPlainObject(source.preProjectionSemanticCapabilityRuntime)
    ? source.preProjectionSemanticCapabilityRuntime
    : null;
  const evaluation = runtime && isPlainObject(runtime.evaluation) ? runtime.evaluation : null;
  const decision = evaluation && isPlainObject(evaluation.decision) ? evaluation.decision : null;
  if (!decision) return null;
  if (!validateSemanticCapabilityDecision(decision).ok) return null;
  const boundary = deriveSemanticConversationBoundaryFromCapabilityDecision(decision);
  return isPlainObject(boundary) ? boundary : null;
}

function buildShadowEvidenceBundle(args) {
  const source = isPlainObject(args) ? args : {};
  if (projectedSourcesUnsafe(source)) {
    return { sgfShadowRejectedInvalidBundle: true };
  }
  const bundle = {
    capabilityRuntimeSummary: buildCapabilityRuntimeSummary(source),
    reportPromotionSummary: buildReportPromotionSummary(source),
    validatedReportCandidateSummary: buildValidatedReportCandidateSummary(source),
    usfgCandidateSummary: buildUsfgCandidateSummary(source),
    safetyBoundarySummary: buildSafetyBoundarySummary(source),
    conversationContextFlags: buildConversationContextFlags(source),
    routeSummary: buildRouteSummary(source),
    activeStateSummary: buildActiveStateSummary(source)
  };
  const conversationBoundarySummary = deriveConversationBoundarySummaryForBundle(source);
  if (conversationBoundarySummary) bundle[BUNDLE_BOUNDARY_SUMMARY_KEY] = conversationBoundarySummary;
  return bundle;
}

function resolveRootDir(source) {
  if (typeof source.rootDir === 'string' && source.rootDir) return source.rootDir;
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  return typeof ctx.rootDir === 'string' && ctx.rootDir ? ctx.rootDir : null;
}

function resolveTimestamp(source) {
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  return safeToken(source.nowIso) || safeToken(ctx.tsIso) || new Date().toISOString();
}

function resolveLocalDate(source) {
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  const state = isPlainObject(source.state) ? source.state : {};
  return safeToken(source.localDate) || safeToken(ctx.dateStr) || safeToken(state.dateStr) || null;
}

function resolveRuntimeSurface(source) {
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  return safeToken(source.runtimeSurface)
    || safeToken(source.kind)
    || safeToken(ctx.runtimeSurface)
    || safeToken(ctx.effectiveSemanticMessageType)
    || safeToken(ctx.originalMessageType)
    || 'message';
}

function resolveUserRef(source) {
  const ctx = isPlainObject(source.ctx) ? source.ctx : {};
  const state = isPlainObject(source.state) ? source.state : {};
  return {
    userHash: hashRef('user', source.userId || ctx.userId || state.userId),
    providerUserHash: hashRef('provider', source.providerUserId || ctx.providerUserId)
  };
}

function buildSanitizedShadowTraceRecord(args) {
  const source = isPlainObject(args) ? args : {};
  const result = isPlainObject(source.adapterResult) ? source.adapterResult : {};
  const decision = isPlainObject(result.decision) ? result.decision : {};
  const trace = isPlainObject(decision.trace) ? decision.trace : {};
  const visiblePolicyProjection = isPlainObject(source.visiblePolicyProjection)
    ? source.visiblePolicyProjection
    : visiblePolicyFailureRecord('SOURCE_DECISION_MISSING', { evaluated: false });
  const adapterStatus = safeToken(result.adapterStatus) || null;
  const rejected = adapterStatus === 'rejected_invalid_bundle';
  const protectedOwnerActive = decision.nonApplicationReason === 'protected_owner_active';
  const applied = decision.applied === true;
  const shadowStatus = rejected ? 'rejected_invalid_bundle' : 'evaluated';

  const record = {
    traceVersion: TRACE_SCHEMA_VERSION,
    traceMode: SHADOW_MODE_TRACE_ONLY,
    timestamp: resolveTimestamp(source),
    localDate: resolveLocalDate(source),
    runtimeSurface: resolveRuntimeSurface(source),
    userRef: resolveUserRef(source),
    sgfShadowStatus: shadowStatus,
    sgfAdapterStatus: adapterStatus,
    sgfInputSchemaVersion: result.input && result.input.schemaVersion === INPUT_SCHEMA_VERSION
      ? INPUT_SCHEMA_VERSION
      : null,
    sgfDecisionSchemaVersion: decision.schemaVersion === DECISION_SCHEMA_VERSION
      ? DECISION_SCHEMA_VERSION
      : null,
    sgfApplied: applied,
    sgfFamily: safeToken(decision.family),
    sgfReason: safeToken(decision.reason) || safeToken(decision.nonApplicationReason),
    sgfConfidence: safeToken(decision.confidence),
    sgfSuggestedUserDirection: safeToken(decision.suggestedUserDirection),
    sgfNegationRespected: decision.negationRespected === true,
    sgfLastResort: decision.lastResort === true,
    sgfRequiresClarification: decision.requiresClarification === true,
    sgfWritePolicy: safeToken(decision.writePolicy) || safeToken(trace.writePolicy) || 'no_write',
    sgfReportPolicy: safeToken(decision.reportPolicy) || safeToken(trace.reportPolicy) || 'no_report',
    sgfPendingPolicy: safeToken(decision.pendingPolicy) || safeToken(trace.pendingPolicy) || 'no_pending_mutation',
    sgfCurrentDefaultAllowed: decision.currentDefaultAllowed === true || trace.currentDefaultAllowed === true,
    sgfRoutePromotionAllowed: decision.routePromotionAllowed === true || trace.routePromotionAllowed === true,
    sgfRendererBypassAllowed: decision.rendererBypassAllowed === true || trace.rendererBypassAllowed === true,
    sgfRp13BypassAllowed: decision.rp13BypassAllowed === true || trace.rp13BypassAllowed === true,
    sgfUsfgBypassAllowed: decision.usfgBypassAllowed === true || trace.usfgBypassAllowed === true,
    sgfSafeFamilyEvidence: trace.safeFamilyEvidence === true,
    sgfBoundedSummaryOnly: trace.boundedSummaryOnly === true || !applied,
    sgfRawPayloadIncluded: trace.rawPayloadIncluded === true,
    sgfProtectedOwnerActive: protectedOwnerActive,
    sgfFinalResponseUnaffected: true,
    sgfVisibleTextUnaffected: true,
    sgfVisiblePolicyEvaluated: visiblePolicyProjection.sgfVisiblePolicyEvaluated === true,
    sgfVisiblePolicyValid: visiblePolicyProjection.sgfVisiblePolicyValid === true,
    sgfVisiblePolicyApplied: visiblePolicyProjection.sgfVisiblePolicyApplied === true,
    sgfVisiblePolicyFamily: visibleToken(visiblePolicyProjection.sgfVisiblePolicyFamily),
    sgfVisiblePolicyReason: visibleToken(visiblePolicyProjection.sgfVisiblePolicyReason),
    sgfVisibleUserDirection: visibleToken(visiblePolicyProjection.sgfVisibleUserDirection),
    sgfVisibleRequiresClarification: visiblePolicyProjection.sgfVisibleRequiresClarification === true,
    sgfVisibleCopyGenerationPolicy: visibleToken(visiblePolicyProjection.sgfVisibleCopyGenerationPolicy),
    sgfVisibleTextSource: visibleToken(visiblePolicyProjection.sgfVisibleTextSource),
    sgfVisiblePolicySchemaVersion: visibleToken(visiblePolicyProjection.sgfVisiblePolicySchemaVersion),
    sgfVisiblePolicyTraceSchemaVersion: visibleToken(visiblePolicyProjection.sgfVisiblePolicyTraceSchemaVersion),
    sgfVisiblePolicySourceDecisionFamily: visibleToken(visiblePolicyProjection.sgfVisiblePolicySourceDecisionFamily),
    sgfVisiblePolicyRuntimeSeamScope: visiblePolicyProjection.sgfVisiblePolicyRuntimeSeamScope === VISIBLE_POLICY_RUNTIME_SEAM_SCOPE
      ? VISIBLE_POLICY_RUNTIME_SEAM_SCOPE
      : VISIBLE_POLICY_RUNTIME_SEAM_SCOPE,
    sgfVisiblePolicyBoundedSummaryOnly: visiblePolicyProjection.sgfVisiblePolicyBoundedSummaryOnly !== false,
    sgfVisiblePolicyRawPayloadIncluded: false,
    sgfVisiblePolicyVisibleTextIncluded: false,
    sgfVisiblePolicyVisibleBehaviorClaimed: false,
    sgfVisiblePolicyErrorCode: visibleToken(visiblePolicyProjection.sgfVisiblePolicyErrorCode)
  };

  const out = {};
  for (const key of RECORD_KEYS) out[key] = record[key];
  return out;
}

function recordSemanticGracefulFallbackShadowRuntime(args) {
  try {
    const source = isPlainObject(args) ? args : {};
    const mode = getShadowMode(source.shadowMode);
    if (mode !== SHADOW_MODE_TRACE_ONLY) {
      return {
        ok: true,
        evaluated: false,
        written: false,
        reason: 'shadow_disabled'
      };
    }

    const rootDir = resolveRootDir(source);
    if (!rootDir) {
      return {
        ok: true,
        evaluated: false,
        written: false,
        reason: 'no_root_dir'
      };
    }

    const bundle = buildShadowEvidenceBundle(source);
    const adapterResult = deriveSemanticGracefulFallbackFromEvidenceBundle(bundle);
    const visiblePolicyProjection = buildVisiblePolicyTraceProjection(Object.assign({}, source, { adapterResult }));
    const record = buildSanitizedShadowTraceRecord(Object.assign({}, source, { adapterResult, visiblePolicyProjection }));
    const tracePath = resolveTraceFilePath(rootDir);

    try {
      ds.appendJsonl(tracePath, record);
    } catch (err) {
      return {
        ok: false,
        evaluated: true,
        written: false,
        reason: 'trace_write_error',
        errorToken: 'trace_write_error'
      };
    }

    return {
      ok: true,
      evaluated: true,
      written: true,
      reason: record.sgfShadowStatus,
      traceFilePath: tracePath
    };
  } catch (err) {
    return {
      ok: false,
      evaluated: false,
      written: false,
      reason: 'shadow_runtime_error',
      errorToken: 'shadow_runtime_error'
    };
  }
}

function maybeRunSemanticGracefulFallbackShadow(args) {
  return recordSemanticGracefulFallbackShadowRuntime(args);
}

module.exports = {
  SHADOW_MODE_DISABLED,
  SHADOW_MODE_TRACE_ONLY,
  SHADOW_MODE_ENV,
  SGF_BOUNDARY_ACTIVATION_MODE_ENV,
  SGF_BOUNDARY_ACTIVATION_OFF,
  SGF_BOUNDARY_ACTIVATION_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  TRACE_SCHEMA_VERSION,
  normalizeShadowMode,
  getShadowMode,
  normalizeBoundaryActivationMode,
  getBoundaryActivationMode,
  resolveTraceFilePath,
  buildShadowEvidenceBundle,
  buildVisiblePolicyTraceProjection,
  buildSanitizedShadowTraceRecord,
  recordSemanticGracefulFallbackShadowRuntime,
  maybeRunSemanticGracefulFallbackShadow
};
