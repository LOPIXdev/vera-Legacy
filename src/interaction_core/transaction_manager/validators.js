'use strict';

const contracts = require('./contracts');

const FORBIDDEN_FIELD_NAMES = new Set([
  'rawtext',
  'transcript',
  'messagetext',
  'originaltext',
  'usertext',
  'prompt',
  'providerpayload',
  'mediabytes',
  'phonenumber',
  'waid',
  'secret',
  'token',
  'requestedaction'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function cloneJsonValue(value) {
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = cloneJsonValue(value[key]);
    return out;
  }
  return value;
}

function scanForbiddenFieldNames(value, errors, pathParts) {
  if (!isPlainObject(value) && !Array.isArray(value)) return;

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanForbiddenFieldNames(value[index], errors, pathParts.concat(String(index)));
    }
    return;
  }

  for (const key of Object.keys(value)) {
    const lowerKey = String(key).toLowerCase();
    if (FORBIDDEN_FIELD_NAMES.has(lowerKey)) {
      errors.push(`forbidden_field:${pathParts.concat(key).join('.')}`);
    }
    scanForbiddenFieldNames(value[key], errors, pathParts.concat(key));
  }
}

function normalizeEvidenceSummary(value, errors, fieldName) {
  if (value == null) return null;
  if (!isPlainObject(value)) {
    errors.push(`${fieldName} must be an object when provided`);
    return null;
  }
  return {
    evidenceClass: normalizeString(value.evidenceClass),
    summaryTokens: Array.isArray(value.summaryTokens)
      ? value.summaryTokens.map(item => normalizeString(item)).filter(Boolean)
      : [],
    provenanceNote: normalizeString(value.provenanceNote)
  };
}

function normalizeSemanticDecisionSummary(value, errors) {
  if (value == null) return null;
  if (!isPlainObject(value)) {
    errors.push('semanticDecisionSummary must be an object');
    return null;
  }

  const summary = {
    decisionClass: normalizeString(value.decisionClass),
    decisionSummary: normalizeString(value.decisionSummary),
    decisionConfidence: typeof value.decisionConfidence === 'number' ? value.decisionConfidence : null,
    semanticSource: normalizeString(value.semanticSource),
    riskNote: normalizeString(value.riskNote)
  };

  if (!summary.decisionClass) errors.push('semanticDecisionSummary.decisionClass is required');
  if (!summary.decisionSummary) errors.push('semanticDecisionSummary.decisionSummary is required');
  if (summary.decisionConfidence != null && (summary.decisionConfidence < 0 || summary.decisionConfidence > 1)) {
    errors.push('semanticDecisionSummary.decisionConfidence must be between 0 and 1');
  }

  return summary;
}

function normalizeActiveStateView(value, errors) {
  if (!isPlainObject(value)) {
    errors.push('activeStateView is required');
    return null;
  }

  return {
    stateVersion: normalizeString(value.stateVersion) || 'unspecified',
    lifecyclePhase: normalizeString(value.lifecyclePhase) || 'unknown',
    hasActivePending: value.hasActivePending === true,
    hasActiveQuestion: value.hasActiveQuestion === true,
    pendingState: normalizeString(value.pendingState),
    lifecycleRef: normalizeString(value.lifecycleRef)
  };
}

function normalizePreconditionInputs(value, errors) {
  if (!isPlainObject(value)) {
    errors.push('preconditionInputs is required');
    return null;
  }

  return {
    pendingRef: normalizeString(value.pendingRef),
    targetRef: normalizeString(value.targetRef),
    lifecycleRef: normalizeString(value.lifecycleRef),
    confirmationState: normalizeString(value.confirmationState),
    stateSnapshotRef: normalizeString(value.stateSnapshotRef)
  };
}

function normalizeIdempotencyContext(value, errors) {
  if (!isPlainObject(value)) {
    errors.push('idempotencyContext is required');
    return null;
  }

  return {
    scope: normalizeString(value.scope) || 'transaction_request',
    sourceRef: normalizeString(value.sourceRef),
    deliveryRef: normalizeString(value.deliveryRef),
    pendingRef: normalizeString(value.pendingRef),
    correlationRef: normalizeString(value.correlationRef)
  };
}

function normalizeRequestedActionHint(value, errors) {
  if (value == null) return null;

  if (typeof value === 'string') {
    return {
      hintCode: normalizeString(value),
      note: contracts.REQUESTED_ACTION_HINT_NOTE
    };
  }

  if (!isPlainObject(value)) {
    errors.push('requestedActionHint must be a string or object');
    return null;
  }

  return {
    hintCode: normalizeString(value.hintCode || value.code || value.actionHint),
    source: normalizeString(value.source),
    note: contracts.REQUESTED_ACTION_HINT_NOTE
  };
}

function normalizeTransactionRequest(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['TransactionRequest must be an object'], value: null };
  }

  scanForbiddenFieldNames(input, errors, ['transactionRequest']);

  const schemaVersion = normalizeString(input.schemaVersion);
  if (schemaVersion !== contracts.TRANSACTION_REQUEST_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${contracts.TRANSACTION_REQUEST_SCHEMA_VERSION}`);
  }

  const semanticDecisionEnvelopeRef = normalizeString(input.semanticDecisionEnvelopeRef);
  const semanticDecisionSummary = normalizeSemanticDecisionSummary(input.semanticDecisionSummary, errors);
  if (!semanticDecisionEnvelopeRef && !semanticDecisionSummary) {
    errors.push('semanticDecisionEnvelopeRef or semanticDecisionSummary is required');
  }

  const userActionType = normalizeString(input.userActionType);
  if (!contracts.USER_ACTION_TYPES.includes(userActionType)) {
    errors.push(`unsupported userActionType: ${String(input.userActionType)}`);
  }

  const targetRelation = normalizeString(input.targetRelation);
  if (!contracts.TARGET_RELATIONS.includes(targetRelation)) {
    errors.push(`unsupported targetRelation: ${String(input.targetRelation)}`);
  }

  let targetConfidence = null;
  if (input.targetConfidence != null) {
    if (typeof input.targetConfidence !== 'number' || input.targetConfidence < 0 || input.targetConfidence > 1) {
      errors.push('targetConfidence must be between 0 and 1 when provided');
    } else {
      targetConfidence = input.targetConfidence;
    }
  }

  const ambiguityReason = normalizeString(input.ambiguityReason);

  const riskClass = normalizeString(input.riskClass);
  if (!contracts.RISK_CLASSES.includes(riskClass)) {
    errors.push(`unsupported riskClass: ${String(input.riskClass)}`);
  }

  const modality = normalizeString(input.modality);
  if (!contracts.MODALITY_TOKENS.includes(modality)) {
    errors.push(`unsupported modality: ${String(input.modality)}`);
  }

  const effectiveModality = normalizeString(input.effectiveModality);
  if (!contracts.MODALITY_TOKENS.includes(effectiveModality)) {
    errors.push(`unsupported effectiveModality: ${String(input.effectiveModality)}`);
  }

  const activeStateView = normalizeActiveStateView(input.activeStateView, errors);
  const evidenceRefs = Array.isArray(input.evidenceRefs)
    ? input.evidenceRefs.map(item => normalizeString(item)).filter(Boolean)
    : [];
  const evidenceSummary = normalizeEvidenceSummary(input.evidenceSummary, errors, 'evidenceSummary');
  const requestedActionHint = normalizeRequestedActionHint(input.requestedActionHint, errors);
  const preconditionInputs = normalizePreconditionInputs(input.preconditionInputs, errors);
  const idempotencyContext = normalizeIdempotencyContext(input.idempotencyContext, errors);

  if (Object.prototype.hasOwnProperty.call(input, 'requestedAction')) {
    errors.push('requestedAction is not allowed; use requestedActionHint only as non-authoritative evidence');
  }

  const normalized = {
    schemaVersion: contracts.TRANSACTION_REQUEST_SCHEMA_VERSION,
    semanticDecisionEnvelopeRef,
    semanticDecisionSummary,
    userActionType,
    targetRelation,
    targetConfidence,
    ambiguityReason,
    riskClass,
    activeStateView,
    evidenceRefs,
    evidenceSummary,
    requestedActionHint,
    preconditionInputs,
    modality,
    effectiveModality,
    idempotencyContext
  };

  return {
    ok: errors.length === 0,
    errors,
    value: errors.length === 0 ? normalized : null
  };
}

function normalizePreconditions(value, errors) {
  if (!Array.isArray(value)) {
    errors.push('preconditions must be an array');
    return [];
  }

  const out = [];
  for (const item of value) {
    if (!isPlainObject(item)) {
      errors.push('preconditions entries must be objects');
      continue;
    }
    const code = normalizeString(item.code);
    const status = normalizeString(item.status);
    if (!code) errors.push('preconditions.code is required');
    if (!status) errors.push('preconditions.status is required');
    out.push({
      code,
      status,
      detail: normalizeString(item.detail)
    });
  }
  return out;
}

function normalizeSafeReplyDirective(value, errors) {
  if (!isPlainObject(value)) {
    errors.push('safeReplyDirective is required');
    return null;
  }

  const replyClass = normalizeString(value.replyClass);
  if (!replyClass) errors.push('safeReplyDirective.replyClass is required');

  return {
    replyClass,
    note: normalizeString(value.note),
    nonAuthoritativeHintPresent: value.nonAuthoritativeHintPresent === true
  };
}

function normalizeExecutionPlan(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['ExecutionPlan must be an object'], value: null };
  }

  scanForbiddenFieldNames(input, errors, ['executionPlan']);

  const schemaVersion = normalizeString(input.schemaVersion);
  if (schemaVersion !== contracts.EXECUTION_PLAN_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${contracts.EXECUTION_PLAN_SCHEMA_VERSION}`);
  }

  const operation = normalizeString(input.operation);
  if (!contracts.EXECUTION_OPERATIONS.includes(operation)) {
    errors.push(`unknown operation: ${String(input.operation)}`);
  }

  const operationStatus = normalizeString(input.operationStatus);
  if (!contracts.EXECUTION_PLAN_STATUSES.includes(operationStatus)) {
    errors.push(`unsupported operationStatus: ${String(input.operationStatus)}`);
  }

  const preconditions = normalizePreconditions(input.preconditions, errors);
  const oneTimeExecutionToken = input.oneTimeExecutionToken == null ? null : normalizeString(input.oneTimeExecutionToken);
  const idempotencyKey = input.idempotencyKey == null ? null : normalizeString(input.idempotencyKey);
  const executorName = normalizeString(input.executorName);
  if (!executorName) errors.push('executorName is required');

  const safeReplyDirective = normalizeSafeReplyDirective(input.safeReplyDirective, errors);

  if (input.blockedReason != null && !normalizeString(input.blockedReason)) {
    errors.push('blockedReason must be a non-empty string when provided');
  }
  if (input.holdReason != null && !normalizeString(input.holdReason)) {
    errors.push('holdReason must be a non-empty string when provided');
  }
  if (input.auditSummary != null && !isPlainObject(input.auditSummary)) {
    errors.push('auditSummary must be an object when provided');
  }
  if (input.provenanceSummary != null && !isPlainObject(input.provenanceSummary)) {
    errors.push('provenanceSummary must be an object when provided');
  }

  return {
    ok: errors.length === 0,
    errors,
    value: errors.length === 0 ? {
      schemaVersion: contracts.EXECUTION_PLAN_SCHEMA_VERSION,
      operation,
      operationStatus,
      preconditions,
      oneTimeExecutionToken,
      idempotencyKey,
      executorName,
      safeReplyDirective,
      blockedReason: input.blockedReason == null ? null : normalizeString(input.blockedReason),
      holdReason: input.holdReason == null ? null : normalizeString(input.holdReason),
      auditSummary: input.auditSummary == null ? null : cloneJsonValue(input.auditSummary),
      provenanceSummary: input.provenanceSummary == null ? null : cloneJsonValue(input.provenanceSummary)
    } : null
  };
}

module.exports = {
  FORBIDDEN_FIELD_NAMES,
  isPlainObject,
  normalizeTransactionRequest,
  validateTransactionRequest: normalizeTransactionRequest,
  normalizeExecutionPlan,
  validateExecutionPlan: normalizeExecutionPlan
};
