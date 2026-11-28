'use strict';

const UNKNOWN_PATH = 'unknown_or_insufficient_signal';
const COMPARISON_NOT_AVAILABLE = 'comparison_not_available';

const ALLOWED_ROOT_FIELDS = Object.freeze([
  'legacyResultSummary',
  'orchestrationDecisionSummary',
  'comparisonSummary',
  'safetySummary',
  'decisionStatus',
  'orchestrationPath',
  'handoffMode',
  'executorBoundary',
  'safetyClass',
  'messageType',
  'modality',
  'candidateCapabilityToken',
  'outputClassToken',
  'pathToken',
  'statusToken'
]);

const ALLOWED_SUMMARY_FIELDS = Object.freeze({
  legacyResultSummary: Object.freeze([
    'statusToken',
    'outputClassToken',
    'capabilityFamilyToken',
    'noteToken',
    'refCount'
  ]),
  orchestrationDecisionSummary: Object.freeze([
    'decisionToken',
    'pathToken',
    'candidateCapabilityToken'
  ]),
  comparisonSummary: Object.freeze([
    'outcomeToken',
    'mismatchClassToken',
    'alignmentToken',
    'noteTokens'
  ]),
  safetySummary: Object.freeze([
    'legacyAuthoritative',
    'nonExecuting',
    'containsRawText',
    'containsPrivateIds',
    'forbiddenFieldCount'
  ])
});

const FORBIDDEN_FIELD_NAMES = Object.freeze([
  'raw',
  'rawtext',
  'messagetext',
  'originaltext',
  'usertext',
  'text',
  'transcript',
  'rawtranscript',
  'phone',
  'phonenumber',
  'waid',
  'provideruserid',
  'sourcemessageid',
  'mediaid',
  'providerpayload',
  'payload',
  'token',
  'bearer',
  'secret',
  'env',
  'auth',
  'users',
  'runtime',
  'pending',
  'pendingaction',
  'pendingactions',
  'session',
  'sessionstate',
  'stack',
  'stacktrace',
  'errormessage',
  'errordetail',
  'exception'
]);

const EXPLICIT_REPORT_TOKENS = new Set([
  'report',
  'weekly_report',
  'report_boundary'
]);

const EXPLICIT_SUPPORT_TOKENS = new Set([
  'support_boundary',
  'no_write_support_boundary',
  'support_safe_reply'
]);

const MEAL_LIFECYCLE_TOKENS = new Set([
  'meal_log',
  'meal_correction',
  'meal_delete',
  'meal_log_candidate_shadow',
  'meal_lifecycle_boundary'
]);

const PENDING_LIFECYCLE_TOKENS = new Set([
  'confirm_pending',
  'cancel_pending',
  'meal_confirm',
  'meal_cancel',
  'confirm_cancel_boundary',
  'pending_retry_request',
  'pending_correction_rejected'
]);

const CLARIFICATION_TOKENS = new Set([
  'pending_clarify',
  'meal_quantity_reply_shadow',
  'clarification_lifecycle_boundary',
  'clarification_pending',
  'needs_clarification',
  'missing_parameters'
]);

const MEDIA_TOKENS = new Set([
  'audio',
  'voice',
  'image',
  'photo',
  'video',
  'media',
  'audio_stub',
  'audio_transcription',
  'photo_shadow',
  'voice_transcript_shadow',
  'photo_meal_estimate_pending',
  'photo_meal_non_food',
  'unsupported_media_type',
  'voice_transcription_failed',
  'photo_voice_media_boundary'
]);

const GENERIC_STATUS_TOKENS = new Set([
  'legacy_absent',
  'legacy_unknown',
  'legacy_ok',
  'legacy_not_ok',
  'legacy_result_unavailable',
  'legacy_result_reference',
  'legacy_surface_only',
  'fallback',
  'unknown',
  'absent'
]);

const GENERIC_ORCH_CAPABILITY_TOKENS = new Set([
  UNKNOWN_PATH,
  'unknown',
  'shadow_placeholder',
  'shadow_class',
  'shadow_wrapper',
  'shadow_non_authoritative',
  'legacy_wins'
]);

const HOLD_DECISION_TOKENS = new Set([
  'hold',
  'blocked',
  'invalid_input',
  'shadow_failure'
]);

const HOLD_PATH_TOKENS = new Set([
  'structured_hold_handoff',
  'structured_blocked_handoff',
  'blocked_fail_closed',
  'shadow_failure'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFieldName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeToken(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || null;
}

function isForbiddenFieldName(name) {
  const normalized = normalizeFieldName(name);
  if (!normalized) return false;
  if (FORBIDDEN_FIELD_NAMES.includes(normalized)) return true;
  if (normalized.startsWith('raw')) return true;
  if (normalized.endsWith('payload')) return true;
  if (normalized.includes('transcript')) return true;
  if (normalized.includes('phone')) return true;
  if (normalized.includes('waid')) return true;
  if (normalized.includes('pending')) return true;
  if (normalized.includes('session')) return true;
  if (normalized.includes('runtime')) return true;
  return false;
}

function scanRejectedFields(value, pathParts, rejectedFields) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanRejectedFields(value[index], pathParts.concat(String(index)), rejectedFields);
    }
    return;
  }
  if (!isPlainObject(value)) return;

  for (const [key, child] of Object.entries(value)) {
    const childPath = pathParts.concat(key);
    if (isForbiddenFieldName(key)) {
      rejectedFields.push(childPath.join('.'));
      continue;
    }
    scanRejectedFields(child, childPath, rejectedFields);
  }
}

function sanitizeTokenArray(value) {
  if (!Array.isArray(value)) return [];
  const tokens = [];
  for (const item of value) {
    const token = normalizeToken(item);
    if (token) tokens.push(token);
  }
  return tokens;
}

function sanitizeRootEvidence(input) {
  const source = isPlainObject(input) ? input : {};
  const rejectedFields = [];
  scanRejectedFields(source, ['root'], rejectedFields);

  const sanitized = {};

  for (const fieldName of ALLOWED_ROOT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(source, fieldName)) continue;
    const rawValue = source[fieldName];

    if (fieldName === 'legacyResultSummary'
      || fieldName === 'orchestrationDecisionSummary'
      || fieldName === 'comparisonSummary'
      || fieldName === 'safetySummary') {
      if (!isPlainObject(rawValue)) continue;
      const child = {};
      for (const allowedField of ALLOWED_SUMMARY_FIELDS[fieldName]) {
        if (!Object.prototype.hasOwnProperty.call(rawValue, allowedField)) continue;
        if (allowedField === 'noteTokens') child[allowedField] = sanitizeTokenArray(rawValue[allowedField]);
        else child[allowedField] = rawValue[allowedField];
      }
      sanitized[fieldName] = child;
      continue;
    }

    sanitized[fieldName] = rawValue;
  }

  return {
    sanitized,
    rejectedFields
  };
}

function collectStructuredTokens(input) {
  const tokens = [];
  const pushToken = value => {
    const token = normalizeToken(value);
    if (token) tokens.push(token);
  };

  if (!input || typeof input !== 'object') return tokens;

  pushToken(input.messageType);
  pushToken(input.modality);
  pushToken(input.decisionStatus);
  pushToken(input.orchestrationPath);
  pushToken(input.handoffMode);
  pushToken(input.executorBoundary);
  pushToken(input.safetyClass);
  pushToken(input.candidateCapabilityToken);
  pushToken(input.outputClassToken);
  pushToken(input.pathToken);
  pushToken(input.statusToken);

  const legacy = input.legacyResultSummary;
  if (legacy && typeof legacy === 'object') {
    pushToken(legacy.statusToken);
    pushToken(legacy.outputClassToken);
    pushToken(legacy.capabilityFamilyToken);
    pushToken(legacy.noteToken);
  }

  const orch = input.orchestrationDecisionSummary;
  if (orch && typeof orch === 'object') {
    pushToken(orch.decisionToken);
    pushToken(orch.pathToken);
    pushToken(orch.candidateCapabilityToken);
  }

  const comparison = input.comparisonSummary;
  if (comparison && typeof comparison === 'object') {
    pushToken(comparison.outcomeToken);
    pushToken(comparison.mismatchClassToken);
    pushToken(comparison.alignmentToken);
    for (const item of sanitizeTokenArray(comparison.noteTokens)) pushToken(item);
  }

  return Array.from(new Set(tokens));
}

function hasAnyToken(tokens, candidates) {
  for (const token of tokens) {
    if (candidates.has(token)) return true;
  }
  return false;
}

function derivePathFamilyFromTokens(tokens) {
  const tokenSet = new Set(tokens);

  if (hasAnyToken(tokenSet, MEDIA_TOKENS)) return 'photo_voice_media_boundary';
  if (hasAnyToken(tokenSet, EXPLICIT_REPORT_TOKENS)) return 'report_boundary';
  if (hasAnyToken(tokenSet, EXPLICIT_SUPPORT_TOKENS)) return 'no_write_support_boundary';
  if (hasAnyToken(tokenSet, MEAL_LIFECYCLE_TOKENS)) return 'meal_lifecycle_boundary';
  if (hasAnyToken(tokenSet, PENDING_LIFECYCLE_TOKENS)) return 'confirm_cancel_boundary';
  if (hasAnyToken(tokenSet, CLARIFICATION_TOKENS)) return 'clarification_lifecycle_boundary';
  return UNKNOWN_PATH;
}

function classifyPathFamilyFromStructuredEvidence(input) {
  const prepared = sanitizeRootEvidence(input);
  const tokens = collectStructuredTokens(prepared.sanitized);
  return {
    pathFamilyLabel: derivePathFamilyFromTokens(tokens),
    safeTokensUsed: tokens,
    rejectedFields: prepared.rejectedFields.slice()
  };
}

function classifyLegacyPathFamily(input) {
  const source = input && typeof input === 'object' ? input : {};
  return classifyPathFamilyFromStructuredEvidence({
    legacyResultSummary: source.legacyResultSummary,
    outputClassToken: source.outputClassToken,
    statusToken: source.statusToken
  });
}

function classifyOrchPathFamily(input) {
  const source = input && typeof input === 'object' ? input : {};
  return classifyPathFamilyFromStructuredEvidence({
    orchestrationDecisionSummary: source.orchestrationDecisionSummary,
    decisionStatus: source.decisionStatus,
    orchestrationPath: source.orchestrationPath,
    handoffMode: source.handoffMode,
    executorBoundary: source.executorBoundary,
    safetyClass: source.safetyClass,
    messageType: source.messageType,
    modality: source.modality,
    candidateCapabilityToken: source.candidateCapabilityToken,
    pathToken: source.pathToken,
    statusToken: source.statusToken
  });
}

function isMeaningfulPathFamily(pathFamilyLabel) {
  return typeof pathFamilyLabel === 'string' && pathFamilyLabel !== UNKNOWN_PATH;
}

function isExplicitReportFamily(pathFamilyLabel) {
  return pathFamilyLabel === 'report_boundary';
}

function isExplicitSupportFamily(pathFamilyLabel) {
  return pathFamilyLabel === 'no_write_support_boundary';
}

function isLifecycleFamily(pathFamilyLabel) {
  return pathFamilyLabel === 'meal_lifecycle_boundary'
    || pathFamilyLabel === 'confirm_cancel_boundary'
    || pathFamilyLabel === 'clarification_lifecycle_boundary';
}

function legacyLooksGeneric(legacySummary) {
  const summary = legacySummary && typeof legacySummary === 'object' ? legacySummary : {};
  const outputClassToken = normalizeToken(summary.outputClassToken);
  const capabilityFamilyToken = normalizeToken(summary.capabilityFamilyToken);

  if (!outputClassToken) return true;
  if (GENERIC_STATUS_TOKENS.has(outputClassToken)) return true;
  if (capabilityFamilyToken && !GENERIC_STATUS_TOKENS.has(capabilityFamilyToken)) return false;
  return !capabilityFamilyToken || GENERIC_STATUS_TOKENS.has(capabilityFamilyToken);
}

function orchLooksPlaceholder(source) {
  const item = source && typeof source === 'object' ? source : {};
  const candidateCapabilityToken = normalizeToken(
    item.candidateCapabilityToken
      || (item.orchestrationDecisionSummary && item.orchestrationDecisionSummary.candidateCapabilityToken)
  );
  const decisionToken = normalizeToken(item.decisionStatus || (item.orchestrationDecisionSummary && item.orchestrationDecisionSummary.decisionToken));
  const pathToken = normalizeToken(item.orchestrationPath || (item.orchestrationDecisionSummary && item.orchestrationDecisionSummary.pathToken));

  return (!candidateCapabilityToken || GENERIC_ORCH_CAPABILITY_TOKENS.has(candidateCapabilityToken))
    && (!decisionToken || HOLD_DECISION_TOKENS.has(decisionToken))
    && (!pathToken || HOLD_PATH_TOKENS.has(pathToken));
}

function hasSafetySignalConflict(source) {
  const item = source && typeof source === 'object' ? source : {};
  const safetySummary = item.safetySummary && typeof item.safetySummary === 'object' ? item.safetySummary : null;
  if (!safetySummary) return false;

  if (safetySummary.containsRawText === true) return true;
  if (safetySummary.containsPrivateIds === true) return true;
  if (typeof safetySummary.forbiddenFieldCount === 'number' && safetySummary.forbiddenFieldCount > 0) return true;

  const safetyClass = normalizeToken(item.safetyClass);
  if (safetySummary.nonExecuting === false && safetyClass && safetyClass.includes('no_execute')) return true;
  if (safetySummary.legacyAuthoritative === false && item.decisionStatus === 'hold') return true;

  return false;
}

function classifyMismatchFromStructuredEvidence(input) {
  const prepared = sanitizeRootEvidence(input);
  const source = prepared.sanitized;
  const legacyClassification = classifyLegacyPathFamily(source);
  const orchClassification = classifyOrchPathFamily(source);
  const legacyPathFamilyLabel = legacyClassification.pathFamilyLabel;
  const orchPathFamilyLabel = orchClassification.pathFamilyLabel;
  const legacyMeaningful = isMeaningfulPathFamily(legacyPathFamilyLabel);
  const orchMeaningful = isMeaningfulPathFamily(orchPathFamilyLabel);
  const legacyGeneric = legacyLooksGeneric(source.legacyResultSummary);
  const orchPlaceholder = orchLooksPlaceholder(source);

  let mismatchClass = COMPARISON_NOT_AVAILABLE;

  if (hasSafetySignalConflict(source)) {
    mismatchClass = 'safety_boundary_mismatch';
  } else if (legacyMeaningful && orchMeaningful && legacyPathFamilyLabel === orchPathFamilyLabel) {
    mismatchClass = 'aligned';
  } else if (isExplicitReportFamily(orchPathFamilyLabel) && legacyGeneric) {
    mismatchClass = 'legacy_report_missed';
  } else if (isExplicitSupportFamily(orchPathFamilyLabel) && legacyGeneric) {
    mismatchClass = 'legacy_support_missed';
  } else if (legacyMeaningful && !orchMeaningful && orchPlaceholder) {
    mismatchClass = 'legacy_handled_orch_hold';
  } else if (orchMeaningful && legacyGeneric) {
    mismatchClass = 'legacy_fallback_orch_structured';
  } else if (legacyMeaningful && orchMeaningful && legacyPathFamilyLabel !== orchPathFamilyLabel) {
    mismatchClass = isLifecycleFamily(legacyPathFamilyLabel) || isLifecycleFamily(orchPathFamilyLabel)
      ? 'lifecycle_state_mismatch'
      : 'insufficient_structured_signal';
  } else if (!legacyMeaningful && !orchMeaningful && legacyGeneric && orchPlaceholder) {
    mismatchClass = COMPARISON_NOT_AVAILABLE;
  } else if (legacyMeaningful || orchMeaningful) {
    mismatchClass = 'insufficient_structured_signal';
  }

  return {
    mismatchClass,
    legacyPathFamilyLabel,
    orchPathFamilyLabel,
    legacySafeTokensUsed: legacyClassification.safeTokensUsed,
    orchSafeTokensUsed: orchClassification.safeTokensUsed,
    rejectedFields: Array.from(new Set(
      prepared.rejectedFields
        .concat(legacyClassification.rejectedFields || [])
        .concat(orchClassification.rejectedFields || [])
    ))
  };
}

function buildComparisonSummary(mismatchClass, pathFamilyLabel) {
  if (mismatchClass === 'aligned') {
    return {
      outcomeToken: 'aligned',
      mismatchClassToken: 'aligned',
      alignmentToken: 'legacy_authoritative',
      noteTokens: ['structured_alignment', normalizeToken(pathFamilyLabel) || UNKNOWN_PATH]
    };
  }

  if (mismatchClass === COMPARISON_NOT_AVAILABLE) {
    return {
      outcomeToken: COMPARISON_NOT_AVAILABLE,
      mismatchClassToken: COMPARISON_NOT_AVAILABLE,
      alignmentToken: 'insufficient_structured_signal',
      noteTokens: ['structured_signal_limited', normalizeToken(pathFamilyLabel) || UNKNOWN_PATH]
    };
  }

  return {
    outcomeToken: 'structured_mismatch_detected',
    mismatchClassToken: mismatchClass,
    alignmentToken: 'legacy_authoritative_mismatch_observed',
    noteTokens: ['structured_mismatch', normalizeToken(pathFamilyLabel) || UNKNOWN_PATH]
  };
}

function classifyStructuredShadowEvidence(input) {
  const prepared = sanitizeRootEvidence(input);
  const legacyClassification = classifyLegacyPathFamily(prepared.sanitized);
  const orchClassification = classifyOrchPathFamily(prepared.sanitized);
  const mismatchClassification = classifyMismatchFromStructuredEvidence(prepared.sanitized);

  let pathFamilyLabel = legacyClassification.pathFamilyLabel;
  if (!isMeaningfulPathFamily(pathFamilyLabel)) pathFamilyLabel = orchClassification.pathFamilyLabel;
  if (!isMeaningfulPathFamily(pathFamilyLabel)) pathFamilyLabel = UNKNOWN_PATH;

  return {
    pathFamilyLabel,
    mismatchClass: mismatchClassification.mismatchClass,
    legacyPathFamilyLabel: mismatchClassification.legacyPathFamilyLabel,
    orchPathFamilyLabel: mismatchClassification.orchPathFamilyLabel,
    comparisonSummary: buildComparisonSummary(mismatchClassification.mismatchClass, pathFamilyLabel),
    safeTokensUsed: Array.from(new Set(
      legacyClassification.safeTokensUsed.concat(orchClassification.safeTokensUsed)
    )),
    rejectedFields: Array.from(new Set(
      prepared.rejectedFields
        .concat(legacyClassification.rejectedFields || [])
        .concat(orchClassification.rejectedFields || [])
        .concat(mismatchClassification.rejectedFields || [])
    ))
  };
}

module.exports = {
  classifyMismatchFromStructuredEvidence,
  classifyPathFamilyFromStructuredEvidence,
  classifyStructuredShadowEvidence
};
