'use strict';

const {
  SCHEMA_VERSION,
  CAPABILITIES,
  DELEGATE_TARGETS,
  WRITE_RISKS,
  MODALITY_INTERPRETATIONS,
  CLARIFY_QUESTION_TYPES,
  SAFETY_BOUNDARIES,
  REPORT_TARGETS,
  REPORT_CONTRACT_OBJECT_KEYS,
  REPORT_CONTRACT_ENUMS,
  REQUIRED_TOP_LEVEL_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  FORBIDDEN_OUTPUT_KEYS,
  createSemanticCapabilityDecision
} = require('./semantic_capability_decision_schema');

const CAPABILITY_SET = new Set(CAPABILITIES);
const DELEGATE_TARGET_SET = new Set(DELEGATE_TARGETS);
const WRITE_RISK_SET = new Set(WRITE_RISKS);
const MODALITY_SET = new Set(MODALITY_INTERPRETATIONS);
const CLARIFY_TYPE_SET = new Set(CLARIFY_QUESTION_TYPES);
const SAFETY_BOUNDARY_SET = new Set(SAFETY_BOUNDARIES);
const REPORT_TARGET_SET = new Set(REPORT_TARGETS);
const ALLOWED_KEY_SET = new Set(ALLOWED_TOP_LEVEL_KEYS);
const REQUIRED_KEY_SET = new Set(REQUIRED_TOP_LEVEL_KEYS);
const REPORT_CONTRACT_OBJECT_KEY_SET = new Set(REPORT_CONTRACT_OBJECT_KEYS);
const REPORT_CONTRACT_ENUM_SETS = Object.freeze(Object.keys(REPORT_CONTRACT_ENUMS).reduce((acc, key) => {
  acc[key] = new Set(REPORT_CONTRACT_ENUMS[key]);
  return acc;
}, {}));
const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_OUTPUT_KEYS.concat([
  'writeAllowedByCore',
  'providerMessageId',
  'mediaBytes',
  'response_pack',
  'replyDraft'
]));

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

function normalizeReasonCodes(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const text = normalizeText(item, 40);
    if (!text || !/^[a-z0-9_:-]+$/i.test(text) || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= 8) break;
  }
  return out;
}

function containsUnsafeText(text) {
  if (typeof text !== 'string') return false;
  return /https?:\/\//i.test(text)
    || /\b(?:bearer|token|secret|authorization|api[_-]?key)\b/i.test(text)
    || /\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(text)
    || /\b\d{10,}\b/.test(text)
    || /wamid\./i.test(text)
    || /whatsapp:\+/i.test(text)
    || /\bwa_id\b/i.test(text)
    || /\bmedia(?:_)?bytes\b/i.test(text)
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
  if (typeof value === 'string') {
    return containsUnsafeText(value) ? currentPath : null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key;
    if (FORBIDDEN_KEY_SET.has(key)) return nextPath;
    const found = findForbiddenPath(entryValue, nextPath);
    if (found) return found;
  }
  return null;
}

function buildLowConfidenceFailClosedDecision(decision, reason) {
  const src = isPlainObject(decision) ? decision : {};
  const fallbackSummary = normalizeText(src.userIntentSummary, 180) || 'safe_fallback';
  return createSemanticCapabilityDecision({
    capability: 'unknown_or_unclear_safe_fallback',
    capabilityConfidence: 0.12,
    userIntentSummary: fallbackSummary,
    modalityInterpretation: src.modalityInterpretation,
    delegateTarget: 'legacy_context_preserve',
    writeRisk: 'unclear',
    requiresConfirmation: false,
    deterministicAuthorityRequired: true,
    shouldAskClarifyingQuestion: true,
    clarifyQuestionType: 'generic_safe_clarify',
    safetyBoundary: src.safetyBoundary,
    memoryCandidate: false,
    noWrite: true,
    reasonCodes: normalizeReasonCodes([reason || 'low_confidence_fail_closed'].concat(src.reasonCodes || [])),
    uncertainty: normalizeText(reason || src.uncertainty || 'low_confidence_fail_closed', 180) || 'low_confidence_fail_closed'
  });
}

function safeParseDecisionObject(rawDecision) {
  if (isPlainObject(rawDecision)) return rawDecision;
  if (typeof rawDecision !== 'string') return null;
  try {
    const parsed = JSON.parse(rawDecision);
    return isPlainObject(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function confidenceBucket(value) {
  const confidence = Number(value);
  if (!Number.isFinite(confidence)) return 'unknown';
  if (confidence >= 0.85) return 'high';
  if (confidence >= 0.45) return 'medium';
  if (confidence > 0) return 'low';
  return 'unknown';
}

function rawDecisionValidationFamily(validation) {
  const src = isPlainObject(validation) ? validation : {};
  if (src.ok === true) return 'ok';
  const errors = Array.isArray(src.errors) ? src.errors.join('|') : '';
  if (/invalid_json_response/i.test(errors)) return 'invalid_json';
  if (/unsafe|forbidden/i.test(errors)) return 'unsafe_content';
  if (errors) return 'invalid_schema';
  return 'unknown';
}

function normalizePreNormalizationCapability(decision) {
  const token = isPlainObject(decision) ? decision.capability : null;
  return CAPABILITY_SET.has(token) ? token : 'unknown_or_unclear_safe_fallback';
}

function normalizePreNormalizationReportTarget(rawDecision, decision) {
  const rawObject = safeParseDecisionObject(rawDecision);
  if (rawObject && !hasOwn(rawObject, 'reportTarget')) return 'absent';
  const rawTarget = rawObject && rawObject.reportTarget;
  if (REPORT_TARGET_SET.has(rawTarget)) return rawTarget;
  const normalizedTarget = isPlainObject(decision) ? decision.reportTarget : null;
  return REPORT_TARGET_SET.has(normalizedTarget) ? normalizedTarget : 'unknown';
}

function collectMissingRequiredContractFieldFamily(decision) {
  const src = isPlainObject(decision) ? decision : {};
  if (src.capability !== 'report_generation') return ['not_report_generation'];

  const missing = [];
  if (src.reportTarget !== 'daily' && src.reportTarget !== 'weekly') {
    missing.push('report_target_missing');
  }

  const contract = isPlainObject(src.reportContractEvidence) ? src.reportContractEvidence : null;
  if (!contract) {
    missing.push('report_contract_missing');
    return missing;
  }
  if (!isPlainObject(contract.reportTargetEvidence)) missing.push('target_evidence_missing');
  if (!isPlainObject(contract.requestedPeriod)) missing.push('requested_period_missing');
  if (!isPlainObject(contract.reportIntentEvidence)) missing.push('intent_evidence_missing');

  return missing.length ? missing.slice(0, 8) : ['none'];
}

function normalizeFailCloseReasonFamily(value) {
  const token = normalizeText(value, 80);
  if (!token || token === 'none') return 'none';
  if (token === 'low_confidence' || token === 'low_confidence_fail_closed') return 'low_confidence';
  if (token === 'invalid_adapter_output') return 'invalid_adapter_output';
  if (token === 'invalid_normalized_decision') return 'invalid_normalized_decision';
  if (token === 'semantic_capability_adapter_timeout' || token === 'semantic_capability_arbiter_timeout') {
    return 'timeout';
  }
  return 'adapter_error';
}

function normalizeAdapterRequestMode(value) {
  const token = normalizeText(value, 48);
  if (token === 'schema' || token === 'json_mime_no_schema' || token === 'prompt_json_only') return token;
  if (token === 'gemini_live' || token === 'disabled' || token === 'mock') return token;
  return 'unknown';
}

function buildSemanticCapabilityContractReachabilityDiagnostic(options) {
  const src = isPlainObject(options) ? options : {};
  const rawDecision = Object.prototype.hasOwnProperty.call(src, 'rawDecision') ? src.rawDecision : null;
  const decision = isPlainObject(src.normalizedDecision) ? src.normalizedDecision : null;
  const contract = decision && isPlainObject(decision.reportContractEvidence)
    ? decision.reportContractEvidence
    : null;
  const requestedPeriod = contract && isPlainObject(contract.requestedPeriod)
    ? contract.requestedPeriod
    : null;

  return {
    rawDecisionPresence: rawDecision == null ? 'absent' : 'present',
    rawDecisionValidationFamily: rawDecisionValidationFamily(src.validation),
    preNormalizationCapability: normalizePreNormalizationCapability(decision),
    preNormalizationConfidenceBucket: confidenceBucket(decision && decision.capabilityConfidence),
    preNormalizationReportTarget: normalizePreNormalizationReportTarget(rawDecision, decision),
    preNormalizationReportContractPresence: !!contract,
    preNormalizationRequestedPeriodPresence: !!requestedPeriod,
    missingRequiredContractFieldFamily: collectMissingRequiredContractFieldFamily(decision),
    lowConfidenceApplied: src.lowConfidenceApplied === true,
    normalizationStatus: src.normalizationStatus === 'rewritten_to_fail_closed'
      ? 'rewritten_to_fail_closed'
      : (src.normalizationStatus === 'preserved' ? 'preserved' : 'not_applicable'),
    failCloseReasonFamily: normalizeFailCloseReasonFamily(src.failCloseReasonFamily || src.failCloseReason),
    adapterRequestMode: normalizeAdapterRequestMode(src.adapterRequestMode)
  };
}

function isIsoDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function compareIsoDates(left, right) {
  return String(left).localeCompare(String(right));
}

function validateClosedObject(value, pathLabel, allowedKeys, errors) {
  if (!isPlainObject(value)) {
    errors.push(`${pathLabel} must be an object`);
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      errors.push(`unexpected contract key: ${pathLabel}.${key}`);
    }
  }
  return true;
}

function validateEnumField(obj, field, enumName, pathLabel, errors) {
  if (!hasOwn(obj, field)) return;
  const value = obj[field];
  const allowed = REPORT_CONTRACT_ENUM_SETS[enumName];
  if (typeof value !== 'string' || !allowed || !allowed.has(value)) {
    errors.push(`${pathLabel}.${field} must be one of the allowed ${enumName} values`);
  }
}

function validateBooleanField(obj, field, pathLabel, errors) {
  if (!hasOwn(obj, field)) return;
  if (typeof obj[field] !== 'boolean') {
    errors.push(`${pathLabel}.${field} must be boolean`);
  }
}

function validateConfidenceField(obj, field, pathLabel, errors) {
  if (!hasOwn(obj, field)) return;
  const value = obj[field];
  if (typeof value !== 'number' || value < 0 || value > 1) {
    errors.push(`${pathLabel}.${field} must be a number between 0 and 1`);
  }
}

function validateNullableIsoDateField(obj, field, pathLabel, errors) {
  if (!hasOwn(obj, field)) return;
  const value = obj[field];
  if (value === null) return;
  if (!isIsoDateString(value)) {
    errors.push(`${pathLabel}.${field} must be an ISO YYYY-MM-DD date or null`);
  }
}

function validateEnumArrayField(obj, field, enumName, pathLabel, errors) {
  if (!hasOwn(obj, field)) return;
  const value = obj[field];
  const allowed = REPORT_CONTRACT_ENUM_SETS[enumName];
  if (!Array.isArray(value)) {
    errors.push(`${pathLabel}.${field} must be an array`);
    return;
  }
  if (value.length > 8) {
    errors.push(`${pathLabel}.${field} must have at most 8 items`);
  }
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== 'string' || !allowed || !allowed.has(item)) {
      errors.push(`${pathLabel}.${field}[${index}] must be one of the allowed ${enumName} values`);
    }
  }
}

function validateReportTargetEvidence(obj, errors) {
  const pathLabel = 'reportContractEvidence.reportTargetEvidence';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'targetKind',
    'reportTargetValidationStatus',
    'reportCandidateProvenanceTier',
    'confidence',
    'unsafeReason'
  ]), errors)) return;
  validateEnumField(obj, 'targetKind', 'targetKind', pathLabel, errors);
  validateEnumField(obj, 'reportTargetValidationStatus', 'reportTargetValidationStatus', pathLabel, errors);
  validateEnumField(obj, 'reportCandidateProvenanceTier', 'reportCandidateProvenanceTier', pathLabel, errors);
  validateConfidenceField(obj, 'confidence', pathLabel, errors);
  validateEnumField(obj, 'unsafeReason', 'reasonCode', pathLabel, errors);
}

function validateRequestedPeriod(obj, errors) {
  const pathLabel = 'reportContractEvidence.requestedPeriod';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'kind',
    'startDate',
    'endDate',
    'anchorDate',
    'calendarSystem',
    'timezone',
    'isCurrentPeriodExplicit',
    'periodAnchorAbsent',
    'periodBindingStatus',
    'provenance',
    'confidence',
    'unsafeReason'
  ]), errors)) return;
  validateEnumField(obj, 'kind', 'periodKind', pathLabel, errors);
  validateNullableIsoDateField(obj, 'startDate', pathLabel, errors);
  validateNullableIsoDateField(obj, 'endDate', pathLabel, errors);
  validateNullableIsoDateField(obj, 'anchorDate', pathLabel, errors);
  if (hasOwn(obj, 'calendarSystem') && obj.calendarSystem !== 'gregorian') {
    errors.push(`${pathLabel}.calendarSystem must be gregorian`);
  }
  if (hasOwn(obj, 'timezone') && obj.timezone !== 'Europe/Istanbul') {
    errors.push(`${pathLabel}.timezone must be Europe/Istanbul`);
  }
  validateBooleanField(obj, 'isCurrentPeriodExplicit', pathLabel, errors);
  validateBooleanField(obj, 'periodAnchorAbsent', pathLabel, errors);
  validateEnumField(obj, 'periodBindingStatus', 'periodBindingStatus', pathLabel, errors);
  validateEnumField(obj, 'provenance', 'periodProvenance', pathLabel, errors);
  validateConfidenceField(obj, 'confidence', pathLabel, errors);
  validateEnumField(obj, 'unsafeReason', 'reasonCode', pathLabel, errors);
}

function validateReportIntentEvidence(obj, errors) {
  const pathLabel = 'reportContractEvidence.reportIntentEvidence';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'targetIntentStrength',
    'rawSignalOnly',
    'reportLikeTokenSignalPresent',
    'explicitNonReport',
    'negativeIntentMarker',
    'coherenceStatus',
    'semanticProjectionConfidence',
    'semanticProjectionWarnings'
  ]), errors)) return;
  validateEnumField(obj, 'targetIntentStrength', 'targetIntentStrength', pathLabel, errors);
  validateBooleanField(obj, 'rawSignalOnly', pathLabel, errors);
  validateBooleanField(obj, 'reportLikeTokenSignalPresent', pathLabel, errors);
  validateBooleanField(obj, 'explicitNonReport', pathLabel, errors);
  validateEnumField(obj, 'negativeIntentMarker', 'negativeIntentMarker', pathLabel, errors);
  validateEnumField(obj, 'coherenceStatus', 'coherenceStatus', pathLabel, errors);
  validateConfidenceField(obj, 'semanticProjectionConfidence', pathLabel, errors);
  validateEnumArrayField(obj, 'semanticProjectionWarnings', 'semanticProjectionWarning', pathLabel, errors);
}

function validateReportCandidateEvidence(obj, errors) {
  const pathLabel = 'reportContractEvidence.reportCandidateEvidence';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'candidateKind',
    'candidateSummary',
    'targetKind',
    'requestedPeriodStatus',
    'intentStrength',
    'provenanceTier',
    'targetValidationStatus',
    'candidateValidationStatus',
    'candidateSuppressed',
    'suppressionReason'
  ]), errors)) return;
  validateEnumField(obj, 'candidateKind', 'candidateKind', pathLabel, errors);
  validateEnumField(obj, 'candidateSummary', 'candidateSummary', pathLabel, errors);
  validateEnumField(obj, 'targetKind', 'targetKind', pathLabel, errors);
  validateEnumField(obj, 'requestedPeriodStatus', 'periodBindingStatus', pathLabel, errors);
  validateEnumField(obj, 'intentStrength', 'targetIntentStrength', pathLabel, errors);
  validateEnumField(obj, 'provenanceTier', 'reportCandidateProvenanceTier', pathLabel, errors);
  validateEnumField(obj, 'targetValidationStatus', 'reportTargetValidationStatus', pathLabel, errors);
  validateEnumField(obj, 'candidateValidationStatus', 'candidateValidationStatus', pathLabel, errors);
  validateBooleanField(obj, 'candidateSuppressed', pathLabel, errors);
  validateEnumField(obj, 'suppressionReason', 'reasonCode', pathLabel, errors);
}

function validateRp13PromotionEligibility(obj, errors) {
  const pathLabel = 'reportContractEvidence.rp13PromotionEligibility';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'eligible',
    'reason',
    'targetValidationStatus',
    'periodBindingStatus',
    'intentStrength',
    'rawSignalOnly',
    'explicitNonReport',
    'dataAvailabilityStatus',
    'rendererPeriodSourceStatus',
    'promotionBlockers'
  ]), errors)) return;
  validateBooleanField(obj, 'eligible', pathLabel, errors);
  validateEnumField(obj, 'reason', 'reasonCode', pathLabel, errors);
  validateEnumField(obj, 'targetValidationStatus', 'reportTargetValidationStatus', pathLabel, errors);
  validateEnumField(obj, 'periodBindingStatus', 'periodBindingStatus', pathLabel, errors);
  validateEnumField(obj, 'intentStrength', 'targetIntentStrength', pathLabel, errors);
  validateBooleanField(obj, 'rawSignalOnly', pathLabel, errors);
  validateBooleanField(obj, 'explicitNonReport', pathLabel, errors);
  validateEnumField(obj, 'dataAvailabilityStatus', 'dataAvailabilityStatus', pathLabel, errors);
  validateEnumField(obj, 'rendererPeriodSourceStatus', 'rendererPeriodSourceStatus', pathLabel, errors);
  validateEnumArrayField(obj, 'promotionBlockers', 'reasonCode', pathLabel, errors);
}

function validateRendererPeriodSource(obj, errors) {
  const pathLabel = 'reportContractEvidence.rendererPeriodSource';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'kind',
    'startDate',
    'endDate',
    'provenance',
    'safetyStatus',
    'currentPeriodExplicit',
    'derivedFromRequestedPeriod'
  ]), errors)) return;
  validateEnumField(obj, 'kind', 'periodKind', pathLabel, errors);
  validateNullableIsoDateField(obj, 'startDate', pathLabel, errors);
  validateNullableIsoDateField(obj, 'endDate', pathLabel, errors);
  validateEnumField(obj, 'provenance', 'rendererPeriodSourceProvenance', pathLabel, errors);
  validateEnumField(obj, 'safetyStatus', 'rendererPeriodSourceStatus', pathLabel, errors);
  validateBooleanField(obj, 'currentPeriodExplicit', pathLabel, errors);
  validateBooleanField(obj, 'derivedFromRequestedPeriod', pathLabel, errors);
}

function validateReportFinalizationSafety(obj, errors) {
  const pathLabel = 'reportContractEvidence.reportFinalizationSafety';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'status',
    'allowedFinalizationClass',
    'reason',
    'noDataAllowed',
    'clarificationAllowed',
    'nonReportSuppressed',
    'usfgMayApply',
    'usfgMustNotApplyReason'
  ]), errors)) return;
  validateEnumField(obj, 'status', 'reportFinalizationSafetyStatus', pathLabel, errors);
  validateEnumField(obj, 'allowedFinalizationClass', 'allowedFinalizationClass', pathLabel, errors);
  validateEnumField(obj, 'reason', 'reasonCode', pathLabel, errors);
  validateBooleanField(obj, 'noDataAllowed', pathLabel, errors);
  validateBooleanField(obj, 'clarificationAllowed', pathLabel, errors);
  validateBooleanField(obj, 'nonReportSuppressed', pathLabel, errors);
  validateBooleanField(obj, 'usfgMayApply', pathLabel, errors);
  validateEnumField(obj, 'usfgMustNotApplyReason', 'reasonCode', pathLabel, errors);
}

function validateTraceReportContractSummary(obj, errors) {
  const pathLabel = 'reportContractEvidence.traceReportContractSummary';
  if (!validateClosedObject(obj, pathLabel, new Set([
    'requestedPeriodKind',
    'requestedPeriodStart',
    'requestedPeriodEnd',
    'periodBindingStatus',
    'isCurrentPeriodExplicit',
    'targetIntentStrength',
    'rawSignalOnly',
    'explicitNonReport',
    'negativeIntentMarker',
    'reportTargetValidationStatus',
    'reportCandidateProvenanceTier',
    'rp13Eligible',
    'promotionBlockers',
    'rendererPeriodSourceKind',
    'rendererPeriodSourceStatus',
    'reportFinalizationSafetyStatus',
    'finalOwner',
    'finalRoute',
    'canonicalMutationKind',
    'pendingMutationKind',
    'reportOutputProduced',
    'fabricatedReport'
  ]), errors)) return;
  validateEnumField(obj, 'requestedPeriodKind', 'periodKind', pathLabel, errors);
  validateNullableIsoDateField(obj, 'requestedPeriodStart', pathLabel, errors);
  validateNullableIsoDateField(obj, 'requestedPeriodEnd', pathLabel, errors);
  validateEnumField(obj, 'periodBindingStatus', 'periodBindingStatus', pathLabel, errors);
  validateBooleanField(obj, 'isCurrentPeriodExplicit', pathLabel, errors);
  validateEnumField(obj, 'targetIntentStrength', 'targetIntentStrength', pathLabel, errors);
  validateBooleanField(obj, 'rawSignalOnly', pathLabel, errors);
  validateBooleanField(obj, 'explicitNonReport', pathLabel, errors);
  validateEnumField(obj, 'negativeIntentMarker', 'negativeIntentMarker', pathLabel, errors);
  validateEnumField(obj, 'reportTargetValidationStatus', 'reportTargetValidationStatus', pathLabel, errors);
  validateEnumField(obj, 'reportCandidateProvenanceTier', 'reportCandidateProvenanceTier', pathLabel, errors);
  validateBooleanField(obj, 'rp13Eligible', pathLabel, errors);
  validateEnumArrayField(obj, 'promotionBlockers', 'reasonCode', pathLabel, errors);
  validateEnumField(obj, 'rendererPeriodSourceKind', 'periodKind', pathLabel, errors);
  validateEnumField(obj, 'rendererPeriodSourceStatus', 'rendererPeriodSourceStatus', pathLabel, errors);
  validateEnumField(obj, 'reportFinalizationSafetyStatus', 'reportFinalizationSafetyStatus', pathLabel, errors);
  validateEnumField(obj, 'finalOwner', 'finalOwner', pathLabel, errors);
  validateEnumField(obj, 'finalRoute', 'finalRoute', pathLabel, errors);
  validateEnumField(obj, 'canonicalMutationKind', 'mutationKind', pathLabel, errors);
  validateEnumField(obj, 'pendingMutationKind', 'mutationKind', pathLabel, errors);
  validateBooleanField(obj, 'reportOutputProduced', pathLabel, errors);
  validateBooleanField(obj, 'fabricatedReport', pathLabel, errors);
}

function isPromotableContract(wrapper) {
  const candidate = isPlainObject(wrapper.reportCandidateEvidence) ? wrapper.reportCandidateEvidence : {};
  const rp13 = isPlainObject(wrapper.rp13PromotionEligibility) ? wrapper.rp13PromotionEligibility : {};
  const renderer = isPlainObject(wrapper.rendererPeriodSource) ? wrapper.rendererPeriodSource : {};
  return rp13.eligible === true
    || candidate.candidateKind === 'validated'
    || candidate.candidateValidationStatus === 'valid'
    || renderer.safetyStatus === 'safe';
}

function contractBoolean(obj, field) {
  return isPlainObject(obj) && obj[field] === true;
}

function periodIsSpecificOrRange(period) {
  return isPlainObject(period)
    && (period.kind === 'specific_day' || period.kind === 'specific_week' || period.kind === 'date_range');
}

function validateRequestedPeriodConsistency(period, wrapper, errors) {
  if (!isPlainObject(period)) return;
  const pathLabel = 'reportContractEvidence.requestedPeriod';
  const kind = period.kind;
  const startDate = period.startDate;
  const endDate = period.endDate;

  if (kind === 'specific_day') {
    if (!isIsoDateString(startDate) || !isIsoDateString(endDate)) {
      errors.push(`${pathLabel} specific_day requires valid startDate and endDate`);
    } else if (startDate !== endDate) {
      errors.push(`${pathLabel} specific_day requires startDate equal endDate`);
    }
  }

  if (kind === 'specific_week' || kind === 'date_range') {
    if (!isIsoDateString(startDate) || !isIsoDateString(endDate)) {
      errors.push(`${pathLabel} ${kind} requires valid startDate and endDate`);
    } else if (compareIsoDates(startDate, endDate) > 0) {
      errors.push(`${pathLabel} ${kind} requires startDate <= endDate`);
    }
  }

  const currentKind = kind === 'current_day' || kind === 'current_week';
  const structurallyPromotable = isPromotableContract(wrapper)
    || period.periodBindingStatus === 'current_explicit'
    || period.periodBindingStatus === 'bound';
  if (currentKind && structurallyPromotable && period.isCurrentPeriodExplicit !== true) {
    errors.push(`${pathLabel} current period requires isCurrentPeriodExplicit=true`);
  }
  if (currentKind && period.periodAnchorAbsent === true) {
    errors.push(`${pathLabel} current period is incompatible with periodAnchorAbsent=true`);
  }
  if (period.periodAnchorAbsent === true
      && (period.periodBindingStatus === 'bound' || period.periodBindingStatus === 'current_explicit')) {
    errors.push(`${pathLabel} periodAnchorAbsent=true is incompatible with bound/current_explicit status`);
  }
}

function validateReportContractConsistency(wrapper, errors) {
  const period = isPlainObject(wrapper.requestedPeriod) ? wrapper.requestedPeriod : null;
  const intent = isPlainObject(wrapper.reportIntentEvidence) ? wrapper.reportIntentEvidence : {};
  const candidate = isPlainObject(wrapper.reportCandidateEvidence) ? wrapper.reportCandidateEvidence : {};
  const rp13 = isPlainObject(wrapper.rp13PromotionEligibility) ? wrapper.rp13PromotionEligibility : {};
  const renderer = isPlainObject(wrapper.rendererPeriodSource) ? wrapper.rendererPeriodSource : {};
  const finalization = isPlainObject(wrapper.reportFinalizationSafety) ? wrapper.reportFinalizationSafety : {};

  validateRequestedPeriodConsistency(period, wrapper, errors);

  const needsRequestedPeriod = rp13.eligible === true
    || candidate.candidateKind === 'validated'
    || candidate.candidateValidationStatus === 'valid'
    || renderer.derivedFromRequestedPeriod === true
    || (renderer.safetyStatus === 'safe' && renderer.provenance === 'derived_from_requested_period');
  if (!period && needsRequestedPeriod) {
    errors.push('reportContractEvidence.requestedPeriod is required for promotable report contract evidence');
  }

  const rawSignalOnly = contractBoolean(intent, 'rawSignalOnly') || contractBoolean(rp13, 'rawSignalOnly');
  if (rawSignalOnly && rp13.eligible === true) {
    errors.push('reportContractEvidence rawSignalOnly=true is incompatible with rp13PromotionEligibility.eligible=true');
  }

  const explicitNonReport = contractBoolean(intent, 'explicitNonReport') || contractBoolean(rp13, 'explicitNonReport');
  if (explicitNonReport && rp13.eligible === true) {
    errors.push('reportContractEvidence explicitNonReport=true is incompatible with rp13PromotionEligibility.eligible=true');
  }
  if (explicitNonReport && finalization.noDataAllowed === true) {
    errors.push('reportContractEvidence explicitNonReport=true is incompatible with reportFinalizationSafety.noDataAllowed=true');
  }
  if (explicitNonReport && finalization.allowedFinalizationClass === 'report_no_data') {
    errors.push('reportContractEvidence explicitNonReport=true is incompatible with report_no_data finalization');
  }

  if (renderer.provenance === 'explicit_current' && renderer.currentPeriodExplicit !== true) {
    errors.push('reportContractEvidence.rendererPeriodSource explicit_current requires currentPeriodExplicit=true');
  }
  if (renderer.derivedFromRequestedPeriod === true && (!period || period.periodBindingStatus !== 'bound')) {
    errors.push('reportContractEvidence.rendererPeriodSource derivedFromRequestedPeriod=true requires a bound requestedPeriod');
  }
  if (renderer.safetyStatus === 'safe') {
    if (renderer.provenance === 'derived_from_requested_period') {
      if (!period || period.periodBindingStatus !== 'bound') {
        errors.push('reportContractEvidence.rendererPeriodSource safe derived source requires bound requestedPeriod');
      }
      if (period && isIsoDateString(period.startDate) && isIsoDateString(renderer.startDate)
          && period.startDate !== renderer.startDate) {
        errors.push('reportContractEvidence.rendererPeriodSource startDate must match requestedPeriod');
      }
      if (period && isIsoDateString(period.endDate) && isIsoDateString(renderer.endDate)
          && period.endDate !== renderer.endDate) {
        errors.push('reportContractEvidence.rendererPeriodSource endDate must match requestedPeriod');
      }
    } else if (renderer.provenance === 'explicit_current') {
      if (renderer.currentPeriodExplicit !== true) {
        errors.push('reportContractEvidence.rendererPeriodSource safe explicit current requires currentPeriodExplicit=true');
      }
      if (periodIsSpecificOrRange(period)) {
        errors.push('reportContractEvidence.rendererPeriodSource explicit_current contradicts bound specific requestedPeriod');
      }
    } else {
      errors.push('reportContractEvidence.rendererPeriodSource safetyStatus=safe requires safe provenance');
    }
  }
}

function validateReportContractEvidence(decision, errors) {
  if (!hasOwn(decision, 'reportContractEvidence')) return;
  const wrapper = decision.reportContractEvidence;
  const pathLabel = 'reportContractEvidence';
  if (!validateClosedObject(wrapper, pathLabel, REPORT_CONTRACT_OBJECT_KEY_SET, errors)) return;

  if (hasOwn(wrapper, 'reportTargetEvidence')) validateReportTargetEvidence(wrapper.reportTargetEvidence, errors);
  if (hasOwn(wrapper, 'requestedPeriod')) validateRequestedPeriod(wrapper.requestedPeriod, errors);
  if (hasOwn(wrapper, 'reportIntentEvidence')) validateReportIntentEvidence(wrapper.reportIntentEvidence, errors);
  if (hasOwn(wrapper, 'reportCandidateEvidence')) validateReportCandidateEvidence(wrapper.reportCandidateEvidence, errors);
  if (hasOwn(wrapper, 'rp13PromotionEligibility')) validateRp13PromotionEligibility(wrapper.rp13PromotionEligibility, errors);
  if (hasOwn(wrapper, 'rendererPeriodSource')) validateRendererPeriodSource(wrapper.rendererPeriodSource, errors);
  if (hasOwn(wrapper, 'reportFinalizationSafety')) validateReportFinalizationSafety(wrapper.reportFinalizationSafety, errors);
  if (hasOwn(wrapper, 'traceReportContractSummary')) validateTraceReportContractSummary(wrapper.traceReportContractSummary, errors);

  validateReportContractConsistency(wrapper, errors);
}

function normalizeLowConfidenceDecision(decision, options) {
  const src = isPlainObject(decision) ? cloneJson(decision) : {};
  const opts = isPlainObject(options) ? options : {};
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 0.45;
  const confidence = Number(src.capabilityConfidence);
  if (Number.isFinite(confidence) && confidence >= threshold) {
    return src;
  }
  return buildLowConfidenceFailClosedDecision(src, opts.reason || 'low_confidence_fail_closed');
}

function validateSemanticCapabilityDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }

  for (const key of REQUIRED_KEY_SET) {
    if (!Object.prototype.hasOwnProperty.call(decision, key)) {
      errors.push(`missing required key: ${key}`);
    }
  }

  for (const key of Object.keys(decision)) {
    if (!ALLOWED_KEY_SET.has(key)) {
      errors.push(`unexpected top-level key: ${key}`);
    }
  }

  const forbiddenPath = findForbiddenPath(decision, '');
  if (forbiddenPath) {
    errors.push(`unsafe or forbidden content detected at ${forbiddenPath}`);
  }

  if (decision.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal ${SCHEMA_VERSION}`);
  }
  if (!CAPABILITY_SET.has(decision.capability)) {
    errors.push('capability must be one of the allowed enum values');
  }
  if (!DELEGATE_TARGET_SET.has(decision.delegateTarget)) {
    errors.push('delegateTarget must be one of the allowed enum values');
  }
  if (!WRITE_RISK_SET.has(decision.writeRisk)) {
    errors.push('writeRisk must be one of the allowed enum values');
  }
  if (!MODALITY_SET.has(decision.modalityInterpretation)) {
    errors.push('modalityInterpretation must be one of the allowed enum values');
  }
  if (!CLARIFY_TYPE_SET.has(decision.clarifyQuestionType)) {
    errors.push('clarifyQuestionType must be one of the allowed enum values');
  }
  if (!SAFETY_BOUNDARY_SET.has(decision.safetyBoundary)) {
    errors.push('safetyBoundary must be one of the allowed enum values');
  }

  // RP-15B: reportTarget is allowed-but-not-required. If present it must be a valid enum value
  // (daily|weekly|unknown). Out-of-enum values fail validation here; the factory normalizes
  // unknown tokens to 'unknown'. Never coerce an invalid value to 'daily' or 'weekly'.
  if (Object.prototype.hasOwnProperty.call(decision, 'reportTarget')
      && !REPORT_TARGET_SET.has(decision.reportTarget)) {
    errors.push('reportTarget must be one of the allowed enum values');
  }

  validateReportContractEvidence(decision, errors);

  if (typeof decision.capabilityConfidence !== 'number'
      || decision.capabilityConfidence < 0
      || decision.capabilityConfidence > 1) {
    errors.push('capabilityConfidence must be a number between 0 and 1');
  }

  if (typeof decision.userIntentSummary !== 'string' || !decision.userIntentSummary.trim()) {
    errors.push('userIntentSummary must be a non-empty string');
  } else if (decision.userIntentSummary.length > 180) {
    errors.push('userIntentSummary must be at most 180 chars');
  }

  if (typeof decision.uncertainty !== 'string' || !decision.uncertainty.trim()) {
    errors.push('uncertainty must be a non-empty string');
  } else if (decision.uncertainty.length > 180) {
    errors.push('uncertainty must be at most 180 chars');
  }

  if (typeof decision.requiresConfirmation !== 'boolean') {
    errors.push('requiresConfirmation must be boolean');
  }
  if (typeof decision.deterministicAuthorityRequired !== 'boolean') {
    errors.push('deterministicAuthorityRequired must be boolean');
  }
  if (typeof decision.shouldAskClarifyingQuestion !== 'boolean') {
    errors.push('shouldAskClarifyingQuestion must be boolean');
  }
  if (typeof decision.memoryCandidate !== 'boolean') {
    errors.push('memoryCandidate must be boolean');
  }
  if (typeof decision.noWrite !== 'boolean') {
    errors.push('noWrite must be boolean');
  }
  if (decision.noWrite !== true) {
    errors.push('noWrite must stay true in shadow/source mode');
  }

  const reasonCodes = normalizeReasonCodes(decision.reasonCodes);
  if (!Array.isArray(decision.reasonCodes)) {
    errors.push('reasonCodes must be an array');
  } else if (reasonCodes.length !== decision.reasonCodes.length || decision.reasonCodes.length > 8) {
    errors.push('reasonCodes must be a short token array with at most 8 entries');
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedDecision: errors.length === 0 ? cloneJson(decision) : null
  };
}

function parseAndValidateSemanticCapabilityDecision(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      return { ok: false, errors: ['invalid_json_response'] };
    }
  }
  if (isPlainObject(parsed)) {
    const forbiddenPath = findForbiddenPath(parsed, '');
    if (forbiddenPath) {
      return { ok: false, errors: [`unsafe or forbidden content detected at ${forbiddenPath}`] };
    }
    return validateSemanticCapabilityDecision(createSemanticCapabilityDecision(parsed));
  }
  return validateSemanticCapabilityDecision(parsed);
}

module.exports = {
  buildSemanticCapabilityContractReachabilityDiagnostic,
  buildLowConfidenceFailClosedDecision,
  normalizeLowConfidenceDecision,
  parseAndValidateSemanticCapabilityDecision,
  validateSemanticCapabilityDecision
};
