'use strict';

const {
  buildSemanticCapabilityDecisionJsonSchema,
  createSemanticCapabilityDecision
} = require('./semantic_capability_decision_schema');
const {
  validateSemanticCapabilityDecision,
  parseAndValidateSemanticCapabilityDecision,
  normalizeLowConfidenceDecision,
  buildSemanticCapabilityContractReachabilityDiagnostic
} = require('./semantic_capability_decision_validator');
const {
  buildSemanticCapabilityInput
} = require('./semantic_capability_input_builder');
const {
  buildSemanticCapabilityPrompt
} = require('./semantic_capability_llm_adapter');

const DEFAULT_TIMEOUT_MS = 2500;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 10000;
const ADAPTER_REQUEST_MODES = new Set(['schema', 'json_mime_no_schema', 'prompt_json_only']);
const ADAPTER_ATTEMPT_OUTCOME_FAMILIES = new Set([
  'success',
  'http_400_retryable',
  'http_non_400',
  'provider_error',
  'parse_error',
  'timeout',
  'network_error',
  'unknown_error',
  'not_attempted'
]);
const ADAPTER_ATTEMPT_HTTP_STATUS_FAMILIES = new Set([
  'http_400',
  'http_4xx_non_400',
  'http_5xx',
  'http_other',
  'none'
]);
const CONTRACT_DIAGNOSTIC_ENUMS = Object.freeze({
  rawDecisionPresence: new Set(['present', 'absent']),
  rawDecisionValidationFamily: new Set(['ok', 'invalid_json', 'invalid_schema', 'unsafe_content', 'unknown']),
  preNormalizationConfidenceBucket: new Set(['high', 'medium', 'low', 'unknown']),
  preNormalizationReportTarget: new Set(['daily', 'weekly', 'unknown', 'absent']),
  missingRequiredContractFieldFamily: new Set([
    'none',
    'invalid_adapter_output',
    'not_report_generation',
    'report_target_missing',
    'report_contract_missing',
    'target_evidence_missing',
    'requested_period_missing',
    'intent_evidence_missing'
  ]),
  normalizationStatus: new Set(['preserved', 'rewritten_to_fail_closed', 'not_applicable']),
  failCloseReasonFamily: new Set([
    'none',
    'low_confidence',
    'invalid_adapter_output',
    'invalid_normalized_decision',
    'timeout',
    'adapter_error'
  ]),
  adapterRequestMode: new Set(['schema', 'json_mime_no_schema', 'prompt_json_only', 'gemini_live', 'disabled', 'mock', 'unknown'])
});

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 160);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function safeToken(value, fallback) {
  const text = normalizeText(value, 64);
  if (!text) return fallback || null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : (fallback || null);
}

function enumToken(value, allowed, fallback) {
  const token = safeToken(value, null);
  return token && allowed.has(token) ? token : fallback;
}

function sanitizeMissingContractFamilies(value) {
  const src = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of src) {
    const token = enumToken(item, CONTRACT_DIAGNOSTIC_ENUMS.missingRequiredContractFieldFamily, null);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out.length ? out : null;
}

function sanitizeAttemptedModes(value) {
  const src = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of src) {
    const token = enumToken(item, ADAPTER_REQUEST_MODES, null);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= ADAPTER_REQUEST_MODES.size) break;
  }
  return out.length ? out : null;
}

function sanitizeAttemptCount(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return Math.min(parsed, ADAPTER_REQUEST_MODES.size);
}

function sanitizeAdapterDiagnostic(value) {
  const src = isPlainObject(value) ? value : {};
  const rawComplexityReasons = Array.isArray(src.complexityReasons) ? src.complexityReasons : null;
  const safeComplexityReasons = rawComplexityReasons
    ? rawComplexityReasons.filter(r => typeof r === 'string' && /^[a-z][a-z0-9_]*$/.test(r)).slice(0, 10)
    : null;
  const rawAttemptPlan = Array.isArray(src.attemptPlan) ? src.attemptPlan : null;
  const safeAttemptPlan = rawAttemptPlan
    ? rawAttemptPlan.map(entry => {
        if (!isPlainObject(entry)) return null;
        const mode = typeof entry.requestMode === 'string' ? entry.requestMode : null;
        const ms = Number.isFinite(entry.timeoutMs) ? entry.timeoutMs : null;
        return mode && ms !== null ? { requestMode: mode, timeoutMs: ms } : null;
      }).filter(Boolean)
    : null;
  return cloneJson({
    adapterErrorCode: safeToken(src.adapterErrorCode, null),
    httpStatus: Number.isInteger(src.httpStatus) ? src.httpStatus : null,
    requestMode: safeToken(src.requestMode, null),
    apiErrorKind: safeToken(src.apiErrorKind, null),
    fieldViolationCount: Number.isInteger(src.fieldViolationCount) ? src.fieldViolationCount : null,
    firstFieldViolationField: normalizeText(src.firstFieldViolationField, 120),
    totalTimeoutMs: Number.isFinite(src.totalTimeoutMs) ? src.totalTimeoutMs : null,
    terminalAttemptTimeoutMs: Number.isFinite(src.terminalAttemptTimeoutMs) ? src.terminalAttemptTimeoutMs : null,
    isComplexCapabilityRequest: typeof src.isComplexCapabilityRequest === 'boolean' ? src.isComplexCapabilityRequest : null,
    complexityReasons: safeComplexityReasons && safeComplexityReasons.length ? safeComplexityReasons : null,
    attemptPlan: safeAttemptPlan && safeAttemptPlan.length ? safeAttemptPlan : null,
    attemptedModes: sanitizeAttemptedModes(src.attemptedModes),
    selectedMode: enumToken(src.selectedMode, ADAPTER_REQUEST_MODES, null),
    schemaAttempted: typeof src.schemaAttempted === 'boolean' ? src.schemaAttempted : null,
    schemaAttemptOutcomeFamily: enumToken(src.schemaAttemptOutcomeFamily, ADAPTER_ATTEMPT_OUTCOME_FAMILIES, null),
    schemaAttemptHttpStatusFamily: enumToken(
      src.schemaAttemptHttpStatusFamily,
      ADAPTER_ATTEMPT_HTTP_STATUS_FAMILIES,
      null
    ),
    schemaFallbackObserved: typeof src.schemaFallbackObserved === 'boolean' ? src.schemaFallbackObserved : null,
    fallbackFromMode: enumToken(src.fallbackFromMode, ADAPTER_REQUEST_MODES, null),
    fallbackToMode: enumToken(src.fallbackToMode, ADAPTER_REQUEST_MODES, null),
    terminalMode: enumToken(src.terminalMode, ADAPTER_REQUEST_MODES, null),
    attemptCount: sanitizeAttemptCount(src.attemptCount),
    rawDecisionPresence: enumToken(src.rawDecisionPresence, CONTRACT_DIAGNOSTIC_ENUMS.rawDecisionPresence, null),
    rawDecisionValidationFamily: enumToken(src.rawDecisionValidationFamily, CONTRACT_DIAGNOSTIC_ENUMS.rawDecisionValidationFamily, null),
    preNormalizationCapability: safeToken(src.preNormalizationCapability, null),
    preNormalizationConfidenceBucket: enumToken(
      src.preNormalizationConfidenceBucket,
      CONTRACT_DIAGNOSTIC_ENUMS.preNormalizationConfidenceBucket,
      null
    ),
    preNormalizationReportTarget: enumToken(
      src.preNormalizationReportTarget,
      CONTRACT_DIAGNOSTIC_ENUMS.preNormalizationReportTarget,
      null
    ),
    preNormalizationReportContractPresence: typeof src.preNormalizationReportContractPresence === 'boolean'
      ? src.preNormalizationReportContractPresence
      : null,
    preNormalizationRequestedPeriodPresence: typeof src.preNormalizationRequestedPeriodPresence === 'boolean'
      ? src.preNormalizationRequestedPeriodPresence
      : null,
    missingRequiredContractFieldFamily: sanitizeMissingContractFamilies(src.missingRequiredContractFieldFamily),
    lowConfidenceApplied: typeof src.lowConfidenceApplied === 'boolean' ? src.lowConfidenceApplied : null,
    normalizationStatus: enumToken(src.normalizationStatus, CONTRACT_DIAGNOSTIC_ENUMS.normalizationStatus, null),
    failCloseReasonFamily: enumToken(src.failCloseReasonFamily, CONTRACT_DIAGNOSTIC_ENUMS.failCloseReasonFamily, null),
    adapterRequestMode: enumToken(src.adapterRequestMode, CONTRACT_DIAGNOSTIC_ENUMS.adapterRequestMode, null)
  });
}

function mergeAdapterDiagnostics(baseDiagnostic, semanticDiagnostic) {
  return sanitizeAdapterDiagnostic(Object.assign(
    {},
    isPlainObject(baseDiagnostic) ? baseDiagnostic : {},
    isPlainObject(semanticDiagnostic) ? semanticDiagnostic : {}
  ));
}

function resolveTimeoutMs(timeoutMs) {
  const parsed = Number(timeoutMs);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

function inferModalityInterpretation(unifiedEvent) {
  const source = unifiedEvent && isPlainObject(unifiedEvent.source) ? unifiedEvent.source : {};
  if (source.modality === 'voice' || source.routeAsText === true) return 'voice_transcript_treated_as_text';
  if (source.modality === 'image') return 'image_analysis_semantic';
  if (source.modality === 'mixed') return 'mixed_input';
  if (source.modality === 'text') return 'text_native';
  return 'unclear';
}

function inferSafetyBoundary(unifiedEvent, context) {
  const gates = unifiedEvent && isPlainObject(unifiedEvent.gates) ? unifiedEvent.gates : {};
  const safetyPrecheck = isPlainObject(gates.safetyPrecheck) ? gates.safetyPrecheck : {};
  const ctx = isPlainObject(context) ? context : {};
  const safetyState = safeToken(ctx.safetyState, null);
  const accessState = safeToken(ctx.accessState, null);

  if (accessState === 'expired' || accessState === 'unlinked' || accessState === 'denied') {
    return 'access_boundary';
  }
  if (safetyState === 'self_harm' || safetyState === 'crisis') {
    return 'self_harm';
  }
  if (safetyState === 'urgent' || safetyPrecheck.severity === 'high' || safetyPrecheck.status === 'urgent') {
    return 'medical_urgency';
  }
  if (safetyState === 'normal' || safetyPrecheck.status === 'clear') {
    return 'normal';
  }
  return 'unknown';
}

function buildFailClosedCapabilityDecision(reason, hints) {
  const src = isPlainObject(hints) ? hints : {};
  const unifiedEvent = isPlainObject(src.unifiedEvent) ? src.unifiedEvent : {};
  const context = isPlainObject(src.context) ? src.context : {};
  const messageSummary = normalizeText(
    src.userIntentSummary
      || unifiedEvent.content && (
        unifiedEvent.content.transcript
        || unifiedEvent.content.rawText
        || unifiedEvent.content.mediaAnalysisSummary
      )
      || 'safe_fallback',
    180
  ) || 'safe_fallback';
  return createSemanticCapabilityDecision({
    capability: 'unknown_or_unclear_safe_fallback',
    capabilityConfidence: 0.12,
    userIntentSummary: messageSummary,
    modalityInterpretation: src.modalityInterpretation || inferModalityInterpretation(unifiedEvent),
    delegateTarget: 'legacy_context_preserve',
    writeRisk: 'unclear',
    requiresConfirmation: false,
    deterministicAuthorityRequired: true,
    shouldAskClarifyingQuestion: true,
    clarifyQuestionType: 'generic_safe_clarify',
    safetyBoundary: src.safetyBoundary || inferSafetyBoundary(unifiedEvent, context),
    memoryCandidate: false,
    noWrite: true,
    reasonCodes: [safeToken(reason, 'fail_closed') || 'fail_closed'],
    uncertainty: normalizeText(reason || 'fail_closed', 180) || 'fail_closed'
  });
}

function extractCandidateText(response) {
  if (!isPlainObject(response)) return null;
  const candidate = Array.isArray(response.candidates) ? response.candidates[0] : null;
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : null;
  if (!parts) return null;
  const joined = parts
    .map(part => part && typeof part.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join('');
  return joined || null;
}

function extractAdapterResult(response, depth) {
  const currentDepth = Number.isInteger(depth) ? depth : 0;
  if (currentDepth > 4) return response;
  if (typeof response === 'string') return response;
  if (!isPlainObject(response)) return response;
  if (typeof response.rawText === 'string') return response.rawText;
  if (typeof response.output_text === 'string') return response.output_text;
  if (typeof response.text === 'string') return response.text;
  if (Object.prototype.hasOwnProperty.call(response, 'decision')) {
    return extractAdapterResult(response.decision, currentDepth + 1);
  }
  if (Object.prototype.hasOwnProperty.call(response, 'result')) {
    return extractAdapterResult(response.result, currentDepth + 1);
  }
  if (Object.prototype.hasOwnProperty.call(response, 'output')) {
    return extractAdapterResult(response.output, currentDepth + 1);
  }
  const candidateText = extractCandidateText(response);
  if (candidateText) return candidateText;
  return response;
}

function extractAdapterDiagnostic(response, depth) {
  const currentDepth = Number.isInteger(depth) ? depth : 0;
  if (currentDepth > 4 || !isPlainObject(response)) return null;
  if (isPlainObject(response.adapterDiagnostic)) {
    return sanitizeAdapterDiagnostic(response.adapterDiagnostic);
  }
  for (const key of ['decision', 'result', 'output']) {
    if (!Object.prototype.hasOwnProperty.call(response, key)) continue;
    const nested = extractAdapterDiagnostic(response[key], currentDepth + 1);
    if (nested) return nested;
  }
  return null;
}

function createTimeoutPromise(timeoutMs) {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error('semantic_capability_arbiter_timeout')), timeoutMs);
  });
}

function resolveAdapterDeadlineMs(timeoutMs) {
  const base = resolveTimeoutMs(timeoutMs);
  const graceMs = Math.min(150, Math.max(25, Math.ceil(base * 0.1)));
  return base + graceMs;
}

async function invokeAdapter(adapter, payload) {
  if (!adapter) {
    throw new Error('semantic_capability_adapter_missing');
  }
  if (typeof adapter === 'function') {
    return adapter(payload);
  }
  if (isPlainObject(adapter) && Object.prototype.hasOwnProperty.call(adapter, 'response')) {
    return adapter.response;
  }
  if (typeof adapter.evaluateSemanticCapability === 'function') {
    return adapter.evaluateSemanticCapability(payload);
  }
  if (typeof adapter.evaluate === 'function') {
    return adapter.evaluate(payload);
  }
  if (typeof adapter.complete === 'function') {
    return adapter.complete(payload);
  }
  throw new Error('semantic_capability_adapter_invalid');
}

async function evaluateSemanticCapability(options) {
  const src = isPlainObject(options) ? options : {};
  const unifiedEvent = isPlainObject(src.unifiedEvent) ? src.unifiedEvent : {};
  const context = isPlainObject(src.context) ? src.context : {};
  const input = buildSemanticCapabilityInput({ unifiedEvent, context });
  const timeoutMs = resolveTimeoutMs(src.timeoutMs);
  const prompt = buildSemanticCapabilityPrompt(input);
  const responseSchema = buildSemanticCapabilityDecisionJsonSchema();
  const failClosed = (reason, extra) => ({
    ok: false,
    failClosed: true,
    reason,
    decision: buildFailClosedCapabilityDecision(reason, {
      unifiedEvent,
      context,
      modalityInterpretation: input.llmInput && input.llmInput.modalityInterpretation,
      safetyBoundary: inferSafetyBoundary(unifiedEvent, context),
      userIntentSummary: input.llmInput && input.llmInput.messageSummary
    }),
    adapterDiagnostic: sanitizeAdapterDiagnostic(extra && extra.adapterDiagnostic),
    input,
    prompt,
    responseSchema
  });

  try {
    const rawResponse = await Promise.race([
      Promise.resolve(invokeAdapter(src.adapter, {
        schemaVersion: responseSchema.properties.schemaVersion.enum[0],
        prompt,
        input,
        responseSchema,
        timeoutMs
      })),
      createTimeoutPromise(resolveAdapterDeadlineMs(timeoutMs))
    ]);

    const parsed = extractAdapterResult(rawResponse);
    const adapterDiagnostic = extractAdapterDiagnostic(rawResponse);
    const parseValidation = parseAndValidateSemanticCapabilityDecision(parsed);
    if (!parseValidation.ok) {
      return failClosed('invalid_adapter_output', {
        adapterDiagnostic: mergeAdapterDiagnostics(adapterDiagnostic, buildSemanticCapabilityContractReachabilityDiagnostic({
          rawDecision: parsed,
          validation: parseValidation,
          normalizationStatus: 'not_applicable',
          failCloseReasonFamily: 'invalid_adapter_output',
          adapterRequestMode: adapterDiagnostic && adapterDiagnostic.requestMode
        }))
      });
    }

    const threshold = Number.isFinite(src.lowConfidenceThreshold) ? src.lowConfidenceThreshold : 0.45;
    const confidence = Number(parseValidation.normalizedDecision.capabilityConfidence);
    const lowConfidenceApplied = !(Number.isFinite(confidence) && confidence >= threshold);
    const normalized = normalizeLowConfidenceDecision(parseValidation.normalizedDecision, {
      threshold: src.lowConfidenceThreshold,
      reason: 'low_confidence_fail_closed'
    });
    const contractDiagnostic = buildSemanticCapabilityContractReachabilityDiagnostic({
      rawDecision: parsed,
      normalizedDecision: parseValidation.normalizedDecision,
      validation: parseValidation,
      lowConfidenceApplied,
      normalizationStatus: lowConfidenceApplied ? 'rewritten_to_fail_closed' : 'preserved',
      failCloseReasonFamily: lowConfidenceApplied ? 'low_confidence' : 'none',
      adapterRequestMode: adapterDiagnostic && adapterDiagnostic.requestMode
    });
    const enrichedAdapterDiagnostic = mergeAdapterDiagnostics(adapterDiagnostic, contractDiagnostic);
    const finalValidation = validateSemanticCapabilityDecision(normalized);
    if (!finalValidation.ok) {
      return failClosed('invalid_normalized_decision', {
        adapterDiagnostic: mergeAdapterDiagnostics(enrichedAdapterDiagnostic, {
          normalizationStatus: lowConfidenceApplied ? 'rewritten_to_fail_closed' : 'preserved',
          failCloseReasonFamily: 'invalid_normalized_decision'
        })
      });
    }

    return {
      ok: true,
      failClosed: normalized.capability === 'unknown_or_unclear_safe_fallback'
        && normalized.reasonCodes.includes('low_confidence_fail_closed'),
      reason: null,
      decision: finalValidation.normalizedDecision,
      adapterDiagnostic: enrichedAdapterDiagnostic,
      input,
      prompt,
      responseSchema
    };
  } catch (err) {
    const code = safeToken(err && err.message, 'adapter_error') || 'adapter_error';
    return failClosed(code, {
      adapterDiagnostic: err && err.safeDiagnostic
    });
  }
}

module.exports = {
  buildSemanticCapabilityInput,
  buildSemanticCapabilityPrompt,
  buildFailClosedCapabilityDecision,
  evaluateSemanticCapability,
  validateSemanticCapabilityDecision
};
