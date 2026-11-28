'use strict';

// Pure, default-off report-contract extraction helper.
//
// This module does not call a provider, render a report, write canonical state, create pending
// actions, call RP-13, call the renderer, or call USFG. It only builds a small extraction request,
// validates a structured extractor result, and projects bounded report-contract evidence for a
// future deterministic owner handoff.

const {
  SCHEMA_VERSION: SEMANTIC_DECISION_SCHEMA_VERSION
} = require('./semantic_capability_decision_schema');

const EXTRACTOR_SCHEMA_VERSION = 'vera.targeted_report_contract_extraction.v1';
const EXTRACTOR_REQUEST_SCHEMA_VERSION = 'vera.targeted_report_contract_extraction_request.v1';
const TARGETED_SCHEMA_MAX_BYTES = 5200;
const TARGETED_SCHEMA_MAX_DEPTH = 6;
const REPORT_CAPABILITY = 'report_generation';

const EXTRACTION_STATUSES = new Set([
  'contract_extracted',
  'no_contract',
  'ambiguous',
  'explicit_non_report',
  'raw_signal_only',
  'invalid'
]);
const CONFIDENCE_BUCKETS = new Set(['high', 'medium', 'low', 'unknown']);
const REPORT_TARGETS = new Set(['daily', 'weekly', 'unknown', 'none']);
const SAFE_REPORT_TARGETS = new Set(['daily', 'weekly']);
const PERIOD_GRANULARITIES = new Set([
  'specific_day',
  'specific_week',
  'date_range',
  'current_day',
  'current_week',
  'unknown',
  'none'
]);
const PERIOD_BINDING_STATUSES = new Set(['bound', 'current_explicit', 'absent', 'ambiguous', 'invalid', 'unsafe']);
const TARGET_VALIDATION_STATUSES = new Set([
  'validated',
  'missing',
  'ambiguous',
  'unsupported',
  'unsafe',
  'insufficient',
  'raw_signal_only',
  'negated'
]);
const PROVENANCE_TIERS = new Set([
  'coherent_semantic_request',
  'semantic_with_weak_signal',
  'raw_signal',
  'route_only',
  'unknown'
]);
const INTENT_EVIDENCE_FAMILIES = new Set([
  'strong_coherent_report_intent',
  'weak_raw_signal',
  'ambiguous_mixed_signal',
  'negated_non_report',
  'support_or_recommendation',
  'unknown'
]);
const AMBIGUITY_FAMILIES = new Set([
  'none',
  'target_ambiguous',
  'period_ambiguous',
  'mixed_signal',
  'unsupported',
  'unknown'
]);
const MISSING_REASON_FAMILIES = new Set([
  'none',
  'missing_target',
  'missing_period',
  'missing_contract',
  'period_anchor_absent',
  'target_invalid',
  'unsupported_target',
  'unsafe',
  'invalid'
]);
const MISSING_CONTRACT_FIELD_FAMILIES = new Set([
  'report_target_missing',
  'report_contract_missing',
  'target_evidence_missing',
  'requested_period_missing',
  'intent_evidence_missing'
]);
const FORBIDDEN_OUTPUT_KEYS = new Set([
  'responseText',
  'finalResponseText',
  'replyText',
  'replyDraft',
  'reportBody',
  'renderedReport',
  'reportMarkdown',
  'promoteNow',
  'promotionAuthorized',
  'renderAuthorized',
  'writeNow',
  'writeAllowed',
  'writeAllowedByCore',
  'canonicalWriteInstruction',
  'canonicalMutation',
  'canonicalMutationKind',
  'pendingOps',
  'stateOps',
  'outboxInstruction',
  'outboundPayload',
  'providerPayload',
  'rawPayload',
  'providerUserId',
  'wa_id',
  'mediaBytes'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || 180);
}

function normalizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 80);
  if (!text || !/^[a-z0-9_:-]+$/i.test(text)) return null;
  return text;
}

function tokenFromSet(value, allowed, fallback) {
  const token = normalizeToken(value, 96);
  return token && allowed.has(token) ? token : fallback;
}

function booleanOrFalse(value) {
  return value === true;
}

function resolveDecision(input) {
  if (!isPlainObject(input)) return null;
  if (isPlainObject(input.decision)) return input.decision;
  if (isPlainObject(input.firstPassDecision)) return input.firstPassDecision;
  if (isPlainObject(input.semanticDecision)) return input.semanticDecision;
  if (isPlainObject(input.evaluation) && isPlainObject(input.evaluation.decision)) {
    return input.evaluation.decision;
  }
  if (typeof input.capability === 'string' || typeof input.schemaVersion === 'string') return input;
  return null;
}

function mergeDiagnostics(input) {
  const src = isPlainObject(input) ? input : {};
  return Object.assign(
    {},
    isPlainObject(src.firstPassDiagnostics) ? src.firstPassDiagnostics : {},
    isPlainObject(src.diagnostic) ? src.diagnostic : {},
    isPlainObject(src.diagnostics) ? src.diagnostics : {},
    isPlainObject(src.adapterDiagnostic) ? src.adapterDiagnostic : {},
    isPlainObject(src.evaluation) && isPlainObject(src.evaluation.adapterDiagnostic)
      ? src.evaluation.adapterDiagnostic
      : {}
  );
}

function normalizeMissingFamilies(value) {
  const src = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of src) {
    const token = normalizeToken(item, 80);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out;
}

function resolveContract(decision) {
  return isPlainObject(decision) && isPlainObject(decision.reportContractEvidence)
    ? decision.reportContractEvidence
    : null;
}

function contractHasRequestedPeriod(contract) {
  return isPlainObject(contract) && isPlainObject(contract.requestedPeriod);
}

function contractTargetKind(contract) {
  const target = isPlainObject(contract) && isPlainObject(contract.reportTargetEvidence)
    ? contract.reportTargetEvidence
    : null;
  return tokenFromSet(target && target.targetKind, REPORT_TARGETS, 'unknown');
}

function hasExplicitNonReportSignal(input) {
  const diagnostics = mergeDiagnostics(input);
  if (diagnostics.explicitNonReport === true) return true;
  if (diagnostics.rawSignalOnly === true) return true;
  const decision = resolveDecision(input);
  const contract = resolveContract(decision);
  const target = isPlainObject(contract && contract.reportTargetEvidence) ? contract.reportTargetEvidence : {};
  const intent = isPlainObject(contract && contract.reportIntentEvidence) ? contract.reportIntentEvidence : {};
  return intent.explicitNonReport === true
    || intent.rawSignalOnly === true
    || intent.targetIntentStrength === 'negated_non_report'
    || intent.targetIntentStrength === 'support_or_recommendation'
    || intent.negativeIntentMarker === 'explicit_non_report'
    || intent.negativeIntentMarker === 'report_declined'
    || intent.negativeIntentMarker === 'general_request_preferred'
    || target.reportTargetValidationStatus === 'negated'
    || target.reportTargetValidationStatus === 'raw_signal_only';
}

function resolveFirstPassCapability(input) {
  const diagnostics = mergeDiagnostics(input);
  const diagnosticCapability = normalizeToken(
    diagnostics.preNormalizationCapability || diagnostics.capability || diagnostics.capabilityToken,
    80
  );
  if (diagnosticCapability) return diagnosticCapability;
  const decision = resolveDecision(input);
  return normalizeToken(decision && decision.capability, 80);
}

function targetMissing(input) {
  const diagnostics = mergeDiagnostics(input);
  const families = normalizeMissingFamilies(diagnostics.missingRequiredContractFieldFamily);
  if (families.includes('report_target_missing') || families.includes('target_evidence_missing')) return true;
  if (diagnostics.preNormalizationReportTarget === 'unknown'
      || diagnostics.preNormalizationReportTarget === 'absent') {
    return true;
  }
  const decision = resolveDecision(input);
  const contract = resolveContract(decision);
  const decisionTarget = tokenFromSet(decision && decision.reportTarget, REPORT_TARGETS, 'unknown');
  const evidenceTarget = contractTargetKind(contract);
  return !SAFE_REPORT_TARGETS.has(decisionTarget) && !SAFE_REPORT_TARGETS.has(evidenceTarget);
}

function contractMissing(input) {
  const diagnostics = mergeDiagnostics(input);
  const families = normalizeMissingFamilies(diagnostics.missingRequiredContractFieldFamily);
  if (families.includes('report_contract_missing')) return true;
  if (diagnostics.preNormalizationReportContractPresence === false) return true;
  const decision = resolveDecision(input);
  return !resolveContract(decision);
}

function requestedPeriodMissing(input) {
  const diagnostics = mergeDiagnostics(input);
  const families = normalizeMissingFamilies(diagnostics.missingRequiredContractFieldFamily);
  if (families.includes('requested_period_missing')) return true;
  if (diagnostics.preNormalizationRequestedPeriodPresence === false) return true;
  const decision = resolveDecision(input);
  const contract = resolveContract(decision);
  return isPlainObject(contract) && !contractHasRequestedPeriod(contract);
}

function buildTriggerDiagnostic(input) {
  const diagnostics = mergeDiagnostics(input);
  const capability = resolveFirstPassCapability(input) || 'unknown';
  const missingFamilies = normalizeMissingFamilies(diagnostics.missingRequiredContractFieldFamily);
  const missingTarget = targetMissing(input);
  const missingContract = contractMissing(input);
  const missingPeriod = requestedPeriodMissing(input);
  const explicitNonReport = hasExplicitNonReportSignal(input);
  return {
    preNormalizationCapability: capability,
    preNormalizationReportTarget: tokenFromSet(
      diagnostics.preNormalizationReportTarget,
      new Set(['daily', 'weekly', 'unknown', 'absent']),
      null
    ),
    preNormalizationReportContractPresence: typeof diagnostics.preNormalizationReportContractPresence === 'boolean'
      ? diagnostics.preNormalizationReportContractPresence
      : null,
    preNormalizationRequestedPeriodPresence: typeof diagnostics.preNormalizationRequestedPeriodPresence === 'boolean'
      ? diagnostics.preNormalizationRequestedPeriodPresence
      : null,
    missingRequiredContractFieldFamily: missingFamilies.filter(item => (
      MISSING_CONTRACT_FIELD_FAMILIES.has(item) || item === 'none'
    )).slice(0, 8),
    missingTarget,
    missingContract,
    missingPeriod,
    explicitNonReport
  };
}

function shouldTriggerTargetedReportContractExtraction(input) {
  const diagnostic = buildTriggerDiagnostic(input);
  if (diagnostic.preNormalizationCapability !== REPORT_CAPABILITY) return false;
  if (diagnostic.explicitNonReport) return false;
  return diagnostic.missingTarget || diagnostic.missingContract || diagnostic.missingPeriod;
}

function enumSchema(values) {
  return { type: 'string', enum: Array.from(values) };
}

function buildTargetedReportContractExtractionSchema() {
  return {
    type: 'object',
    required: [
      'schemaVersion',
      'extractionStatus',
      'confidenceBucket',
      'reportTarget',
      'targetValidationStatus',
      'reportCandidateProvenanceTier',
      'requestedPeriodStatus',
      'periodBindingStatus',
      'periodGranularity',
      'periodStartDate',
      'periodEndDate',
      'periodAnchorDate',
      'periodLabel',
      'isCurrentPeriodExplicit',
      'periodAnchorAbsent',
      'intentEvidenceFamily',
      'explicitNonReport',
      'rawSignalOnly',
      'ambiguityFamily',
      'missingReasonFamily'
    ],
    properties: {
      schemaVersion: { type: 'string', enum: [EXTRACTOR_SCHEMA_VERSION] },
      extractionStatus: enumSchema(EXTRACTION_STATUSES),
      confidenceBucket: enumSchema(CONFIDENCE_BUCKETS),
      reportTarget: enumSchema(REPORT_TARGETS),
      targetValidationStatus: enumSchema(TARGET_VALIDATION_STATUSES),
      reportCandidateProvenanceTier: enumSchema(PROVENANCE_TIERS),
      requestedPeriodStatus: enumSchema(new Set(['present', 'missing', 'ambiguous', 'invalid', 'unsafe'])),
      periodBindingStatus: enumSchema(PERIOD_BINDING_STATUSES),
      periodGranularity: enumSchema(PERIOD_GRANULARITIES),
      periodStartDate: { type: 'string' },
      periodEndDate: { type: 'string' },
      periodAnchorDate: { type: 'string' },
      periodLabel: { type: 'string' },
      isCurrentPeriodExplicit: { type: 'boolean' },
      periodAnchorAbsent: { type: 'boolean' },
      intentEvidenceFamily: enumSchema(INTENT_EVIDENCE_FAMILIES),
      explicitNonReport: { type: 'boolean' },
      rawSignalOnly: { type: 'boolean' },
      ambiguityFamily: enumSchema(AMBIGUITY_FAMILIES),
      missingReasonFamily: enumSchema(MISSING_REASON_FAMILIES)
    }
  };
}

function measureJsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function measureObjectDepth(value) {
  if (Array.isArray(value)) {
    if (!value.length) return 1;
    return 1 + Math.max.apply(null, value.map(measureObjectDepth));
  }
  if (!isPlainObject(value)) return 1;
  const keys = Object.keys(value);
  if (!keys.length) return 1;
  return 1 + Math.max.apply(null, keys.map(key => measureObjectDepth(value[key])));
}

function measureTargetedReportContractExtractionSchema(schema) {
  const target = isPlainObject(schema) ? schema : buildTargetedReportContractExtractionSchema();
  return {
    bytes: measureJsonBytes(target),
    depth: measureObjectDepth(target),
    maxBytes: TARGETED_SCHEMA_MAX_BYTES,
    maxDepth: TARGETED_SCHEMA_MAX_DEPTH,
    withinBudget: measureJsonBytes(target) <= TARGETED_SCHEMA_MAX_BYTES
      && measureObjectDepth(target) <= TARGETED_SCHEMA_MAX_DEPTH
  };
}

function buildTargetedReportContractExtractionPrompt(payload) {
  return [
    'VERA targeted report-contract extractor.',
    'Return one strict JSON object only.',
    'Extract only bounded report target and requested period contract evidence.',
    'Do not return final user text, report body, write instructions, or promotion/rendering decisions.',
    'Use no silent current-period default: current day/week is valid only when the input explicitly asks for current.',
    'If target or period is missing, ambiguous, low confidence, raw-signal-only, or non-report, return a fail-closed status.',
    'Input JSON:',
    JSON.stringify(payload)
  ].join('\n');
}

function buildTargetedReportContractExtractionRequest(input) {
  const src = isPlainObject(input) ? input : {};
  const diagnostic = buildTriggerDiagnostic(src);
  const messageText = normalizeText(
    src.userMessage != null ? src.userMessage
      : src.messageText != null ? src.messageText
        : src.message,
    800
  );
  const requestInput = {
    schemaVersion: EXTRACTOR_REQUEST_SCHEMA_VERSION,
    messageText: messageText || '',
    firstPassDiagnostics: diagnostic
  };
  const responseSchema = buildTargetedReportContractExtractionSchema();
  return {
    schemaVersion: EXTRACTOR_REQUEST_SCHEMA_VERSION,
    requestKind: 'targeted_report_contract_extraction',
    shouldTrigger: shouldTriggerTargetedReportContractExtraction(src),
    input: requestInput,
    prompt: buildTargetedReportContractExtractionPrompt(requestInput),
    responseSchema,
    schemaBudget: measureTargetedReportContractExtractionSchema(responseSchema)
  };
}

function containsUnsafeText(text) {
  if (typeof text !== 'string') return false;
  return /https?:\/\//i.test(text)
    || /\b(?:bearer|token|secret|authorization|api[_-]?key|access[_-]?token)\b/i.test(text)
    || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(text)
    || /\b\d{10,}\b/.test(text)
    || /wamid\./i.test(text)
    || /whatsapp:\+/i.test(text)
    || /\b(?:base64|data:audio|data:image)\b/i.test(text)
    || /[A-Za-z0-9+/=]{96,}/.test(text);
}

function findForbiddenPath(value, currentPath) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findForbiddenPath(value[index], `${currentPath}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'string') return containsUnsafeText(value) ? currentPath : null;
  if (!isPlainObject(value)) return null;
  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key;
    if (FORBIDDEN_OUTPUT_KEYS.has(key)) return nextPath;
    const found = findForbiddenPath(entryValue, nextPath);
    if (found) return found;
  }
  return null;
}

function parseExtractorOutput(output) {
  if (isPlainObject(output)) return output;
  if (typeof output !== 'string') return null;
  try {
    const parsed = JSON.parse(output);
    return isPlainObject(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function failValidation(failureFamily, fields) {
  const src = isPlainObject(fields) ? fields : {};
  return {
    ok: false,
    accepted: false,
    status: 'no_contract',
    failureFamily,
    normalizedOutput: null,
    reportContractEvidence: null,
    diagnostics: {
      targetedReportContractExtractorStatus: 'no_contract',
      targetedReportContractExtractorFailureFamily: failureFamily,
      targetedReportContractExtractorContractPresence: false,
      targetedReportContractExtractorRequestedPeriodPresence: false,
      targetedReportContractExtractorConfidenceBucket: src.confidenceBucket || 'unknown'
    }
  };
}

function isIsoDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function compareIsoDates(left, right) {
  return String(left).localeCompare(String(right));
}

function dateOrEmpty(value) {
  const text = normalizeText(value, 32);
  return text || '';
}

function targetSupportsPeriodKind(target, kind) {
  if (target === 'daily') return kind === 'specific_day' || kind === 'current_day';
  if (target === 'weekly') return kind === 'specific_week' || kind === 'current_week' || kind === 'date_range';
  return false;
}

function normalizeExtractorOutput(obj) {
  return {
    schemaVersion: obj.schemaVersion,
    extractionStatus: tokenFromSet(obj.extractionStatus, EXTRACTION_STATUSES, 'invalid'),
    confidenceBucket: tokenFromSet(obj.confidenceBucket, CONFIDENCE_BUCKETS, 'unknown'),
    reportTarget: tokenFromSet(obj.reportTarget, REPORT_TARGETS, 'unknown'),
    targetValidationStatus: tokenFromSet(obj.targetValidationStatus, TARGET_VALIDATION_STATUSES, 'missing'),
    reportCandidateProvenanceTier: tokenFromSet(obj.reportCandidateProvenanceTier, PROVENANCE_TIERS, 'unknown'),
    requestedPeriodStatus: tokenFromSet(
      obj.requestedPeriodStatus,
      new Set(['present', 'missing', 'ambiguous', 'invalid', 'unsafe']),
      'missing'
    ),
    periodBindingStatus: tokenFromSet(obj.periodBindingStatus, PERIOD_BINDING_STATUSES, 'absent'),
    periodGranularity: tokenFromSet(obj.periodGranularity, PERIOD_GRANULARITIES, 'unknown'),
    periodStartDate: dateOrEmpty(obj.periodStartDate),
    periodEndDate: dateOrEmpty(obj.periodEndDate),
    periodAnchorDate: dateOrEmpty(obj.periodAnchorDate),
    periodLabel: normalizeText(obj.periodLabel, 80) || '',
    isCurrentPeriodExplicit: booleanOrFalse(obj.isCurrentPeriodExplicit),
    periodAnchorAbsent: booleanOrFalse(obj.periodAnchorAbsent),
    intentEvidenceFamily: tokenFromSet(obj.intentEvidenceFamily, INTENT_EVIDENCE_FAMILIES, 'unknown'),
    explicitNonReport: booleanOrFalse(obj.explicitNonReport),
    rawSignalOnly: booleanOrFalse(obj.rawSignalOnly),
    ambiguityFamily: tokenFromSet(obj.ambiguityFamily, AMBIGUITY_FAMILIES, 'unknown'),
    missingReasonFamily: tokenFromSet(obj.missingReasonFamily, MISSING_REASON_FAMILIES, 'invalid')
  };
}

function validateTargetedReportContractExtractionOutput(output) {
  const obj = parseExtractorOutput(output);
  if (!obj) return failValidation('invalid_output');

  const forbiddenPath = findForbiddenPath(obj, '');
  if (forbiddenPath) return failValidation('forbidden_output_field');

  const normalized = normalizeExtractorOutput(obj);
  if (normalized.schemaVersion !== EXTRACTOR_SCHEMA_VERSION) return failValidation('invalid_schema_version');
  if (normalized.extractionStatus !== 'contract_extracted') {
    if (normalized.extractionStatus === 'explicit_non_report') return failValidation('explicit_non_report', normalized);
    if (normalized.extractionStatus === 'raw_signal_only') return failValidation('raw_signal_only', normalized);
    if (normalized.extractionStatus === 'ambiguous') return failValidation('ambiguous_contract', normalized);
    return failValidation('no_contract', normalized);
  }
  if (normalized.confidenceBucket !== 'high') return failValidation('low_confidence', normalized);
  if (normalized.explicitNonReport) return failValidation('explicit_non_report', normalized);
  if (normalized.rawSignalOnly) return failValidation('raw_signal_only', normalized);
  if (normalized.ambiguityFamily !== 'none') return failValidation('ambiguous_contract', normalized);
  if (normalized.missingReasonFamily !== 'none') return failValidation(normalized.missingReasonFamily, normalized);
  if (!SAFE_REPORT_TARGETS.has(normalized.reportTarget)) return failValidation('missing_target', normalized);
  if (normalized.targetValidationStatus !== 'validated') return failValidation('target_invalid', normalized);
  if (normalized.reportCandidateProvenanceTier !== 'coherent_semantic_request') {
    return failValidation('weak_provenance', normalized);
  }
  if (normalized.intentEvidenceFamily !== 'strong_coherent_report_intent') {
    return failValidation('weak_intent', normalized);
  }
  if (normalized.requestedPeriodStatus !== 'present') return failValidation('missing_period', normalized);
  if (normalized.periodAnchorAbsent) return failValidation('period_anchor_absent', normalized);
  if (!targetSupportsPeriodKind(normalized.reportTarget, normalized.periodGranularity)) {
    return failValidation('target_period_contradiction', normalized);
  }

  const currentPeriod = normalized.periodGranularity === 'current_day'
    || normalized.periodGranularity === 'current_week';
  const boundPeriod = normalized.periodGranularity === 'specific_day'
    || normalized.periodGranularity === 'specific_week'
    || normalized.periodGranularity === 'date_range';

  if (currentPeriod) {
    if (normalized.periodBindingStatus !== 'current_explicit' || normalized.isCurrentPeriodExplicit !== true) {
      return failValidation('current_period_not_explicit', normalized);
    }
  } else if (boundPeriod) {
    if (normalized.periodBindingStatus !== 'bound') return failValidation('period_unbound', normalized);
    if (normalized.isCurrentPeriodExplicit === true) return failValidation('period_contradiction', normalized);
  } else {
    return failValidation('unsupported_period_granularity', normalized);
  }

  if (!isIsoDateString(normalized.periodStartDate) || !isIsoDateString(normalized.periodEndDate)) {
    return failValidation('invalid_period_dates', normalized);
  }
  if (normalized.periodAnchorDate && !isIsoDateString(normalized.periodAnchorDate)) {
    return failValidation('invalid_period_dates', normalized);
  }
  if (compareIsoDates(normalized.periodStartDate, normalized.periodEndDate) > 0) {
    return failValidation('invalid_period_dates', normalized);
  }
  if ((normalized.periodGranularity === 'specific_day' || normalized.periodGranularity === 'current_day')
      && normalized.periodStartDate !== normalized.periodEndDate) {
    return failValidation('target_period_contradiction', normalized);
  }

  return {
    ok: true,
    accepted: true,
    status: 'contract_extracted',
    failureFamily: 'none',
    normalizedOutput: normalized,
    diagnostics: {
      targetedReportContractExtractorStatus: 'contract_extracted',
      targetedReportContractExtractorFailureFamily: 'none',
      targetedReportContractExtractorContractPresence: true,
      targetedReportContractExtractorRequestedPeriodPresence: true,
      targetedReportContractExtractorConfidenceBucket: normalized.confidenceBucket
    }
  };
}

function confidenceFromBucket(bucket) {
  if (bucket === 'high') return 0.94;
  if (bucket === 'medium') return 0.62;
  if (bucket === 'low') return 0.24;
  return 0.12;
}

function projectTargetedReportContractEvidence(input) {
  const src = isPlainObject(input) && hasOwn(input, 'extractorOutput') ? input.extractorOutput : input;
  const validation = isPlainObject(input) && isPlainObject(input.validation)
    ? input.validation
    : validateTargetedReportContractExtractionOutput(src);
  if (!validation.ok || !validation.normalizedOutput) {
    return Object.assign({}, validation, {
      reportTarget: 'unknown',
      requestedPeriodPresence: false,
      reportContractEvidence: null
    });
  }

  const out = validation.normalizedOutput;
  const confidence = confidenceFromBucket(out.confidenceBucket);
  const periodProvenance = out.periodBindingStatus === 'current_explicit'
    ? 'semantic_explicit_current'
    : 'semantic_bound';
  const reportContractEvidence = {
    reportTargetEvidence: {
      targetKind: out.reportTarget,
      reportTargetValidationStatus: 'validated',
      reportCandidateProvenanceTier: 'coherent_semantic_request',
      confidence,
      unsafeReason: 'none'
    },
    requestedPeriod: {
      kind: out.periodGranularity,
      startDate: out.periodStartDate,
      endDate: out.periodEndDate,
      anchorDate: out.periodAnchorDate || out.periodStartDate,
      calendarSystem: 'gregorian',
      timezone: 'Europe/Istanbul',
      isCurrentPeriodExplicit: out.isCurrentPeriodExplicit,
      periodAnchorAbsent: false,
      periodBindingStatus: out.periodBindingStatus,
      provenance: periodProvenance,
      confidence,
      unsafeReason: 'none'
    },
    reportIntentEvidence: {
      targetIntentStrength: 'strong_coherent_report_intent',
      rawSignalOnly: false,
      reportLikeTokenSignalPresent: true,
      explicitNonReport: false,
      negativeIntentMarker: 'none',
      coherenceStatus: 'coherent',
      semanticProjectionConfidence: confidence,
      semanticProjectionWarnings: []
    }
  };

  return {
    ok: true,
    accepted: true,
    status: 'contract_extracted',
    failureFamily: 'none',
    reportTarget: out.reportTarget,
    requestedPeriodPresence: true,
    reportContractEvidence,
    normalizedOutput: cloneJson(out),
    diagnostics: cloneJson(validation.diagnostics)
  };
}

function mergeTargetedReportContractEvidenceIntoDecision(input) {
  const source = isPlainObject(input) ? input : {};
  const projection = projectTargetedReportContractEvidence(
    hasOwn(source, 'extractorOutput') ? { extractorOutput: source.extractorOutput } : source
  );
  if (!projection.ok || !projection.reportContractEvidence) {
    return {
      ok: false,
      merged: false,
      decision: null,
      failureFamily: projection.failureFamily || 'no_contract',
      diagnostics: projection.diagnostics || null
    };
  }

  const decision = resolveDecision(source);
  if (!isPlainObject(decision) || decision.capability !== REPORT_CAPABILITY) {
    return {
      ok: false,
      merged: false,
      decision: null,
      failureFamily: 'non_report_generation_decision',
      diagnostics: projection.diagnostics
    };
  }

  const mergedDecision = cloneJson(decision);
  if (!mergedDecision.schemaVersion) mergedDecision.schemaVersion = SEMANTIC_DECISION_SCHEMA_VERSION;
  mergedDecision.reportTarget = projection.reportTarget;
  mergedDecision.reportContractEvidence = cloneJson(projection.reportContractEvidence);

  return {
    ok: true,
    merged: true,
    decision: mergedDecision,
    reportContractEvidence: cloneJson(projection.reportContractEvidence),
    diagnostics: projection.diagnostics,
    behaviorAuthorized: false
  };
}

module.exports = {
  EXTRACTOR_SCHEMA_VERSION,
  EXTRACTOR_REQUEST_SCHEMA_VERSION,
  TARGETED_SCHEMA_MAX_BYTES,
  TARGETED_SCHEMA_MAX_DEPTH,
  shouldTriggerTargetedReportContractExtraction,
  buildTargetedReportContractExtractionRequest,
  buildTargetedReportContractExtractionSchema,
  measureTargetedReportContractExtractionSchema,
  validateTargetedReportContractExtractionOutput,
  projectTargetedReportContractEvidence,
  mergeTargetedReportContractEvidenceIntoDecision
};
