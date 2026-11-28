'use strict';

const crypto = require('crypto');

const contracts = require('./contracts');
const validators = require('./validators');

function stableStringify(value) {
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const key of keys) {
      parts.push(JSON.stringify(key) + ':' + stableStringify(value[key]));
    }
    return '{' + parts.join(',') + '}';
  }
  return JSON.stringify(value);
}

function buildHash(prefix, value) {
  return prefix + '_' + crypto.createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 20);
}

function decideOperationStatus(request) {
  if (request.riskClass === 'destructive') {
    return {
      operationStatus: 'blocked',
      blockedReason: 'destructive_execution_disabled_in_b1',
      holdReason: null,
      replyClass: 'safe_blocked'
    };
  }

  if (request.riskClass === 'unclear' || request.targetRelation === 'ambiguous' || request.ambiguityReason) {
    return {
      operationStatus: 'hold',
      blockedReason: null,
      holdReason: request.ambiguityReason || 'structured_semantic_ambiguity',
      replyClass: 'safe_hold'
    };
  }

  if (request.riskClass === 'pending_only' || request.riskClass === 'confirm_then_write') {
    return {
      operationStatus: 'blocked',
      blockedReason: 'b1_no_execution_authority',
      holdReason: null,
      replyClass: 'safe_blocked'
    };
  }

  return {
    operationStatus: 'noop',
    blockedReason: null,
    holdReason: null,
    replyClass: 'safe_noop'
  };
}

function buildPreconditions(request, status) {
  const preconditions = [{
    code: 'structured_contract_valid',
    status: 'satisfied',
    detail: 'validated_without_raw_text_or_authoritative_requested_action'
  }];

  preconditions.push({
    code: 'semantic_decision_present',
    status: request.semanticDecisionEnvelopeRef || request.semanticDecisionSummary ? 'satisfied' : 'blocked',
    detail: request.semanticDecisionEnvelopeRef ? 'semanticDecisionEnvelopeRef' : 'semanticDecisionSummary'
  });

  preconditions.push({
    code: 'execution_mode',
    status: status.operationStatus === 'hold' ? 'hold' : status.operationStatus === 'blocked' ? 'blocked' : 'satisfied',
    detail: 'b1_noop_only'
  });

  return preconditions;
}

function buildSafeReplyDirective(request, status) {
  return {
    replyClass: status.replyClass,
    note: contracts.REQUESTED_ACTION_HINT_NOTE,
    nonAuthoritativeHintPresent: request.requestedActionHint != null
  };
}

function buildAuditSummary(request, status) {
  return {
    schemaFamily: 'tcore_b1',
    normalizedRiskClass: request.riskClass,
    userActionType: request.userActionType,
    targetRelation: request.targetRelation,
    operationStatus: status.operationStatus
  };
}

function buildProvenanceSummary(request) {
  return {
    semanticDecisionEnvelopeRef: request.semanticDecisionEnvelopeRef,
    semanticDecisionClass: request.semanticDecisionSummary && request.semanticDecisionSummary.decisionClass || null,
    modality: request.modality,
    effectiveModality: request.effectiveModality,
    evidenceRefCount: request.evidenceRefs.length,
    nonAuthoritativeHintPresent: request.requestedActionHint != null,
    note: contracts.REQUESTED_ACTION_HINT_NOTE
  };
}

function planTransaction(input) {
  const validation = validators.validateTransactionRequest(input);
  if (!validation.ok) {
    throw new TypeError(validation.errors.join('; '));
  }

  const request = validation.value;
  const status = decideOperationStatus(request);
  const preconditions = buildPreconditions(request, status);
  const plan = contracts.createExecutionPlan({
    operation: 'noop',
    operationStatus: status.operationStatus,
    preconditions,
    oneTimeExecutionToken: buildHash('tcore_once', request),
    idempotencyKey: buildHash('tcore_idem', {
      envelopeRef: request.semanticDecisionEnvelopeRef,
      semanticDecisionSummary: request.semanticDecisionSummary,
      idempotencyContext: request.idempotencyContext
    }),
    executorName: 'tcore.transaction_manager.noop',
    safeReplyDirective: buildSafeReplyDirective(request, status),
    blockedReason: status.blockedReason,
    holdReason: status.holdReason,
    auditSummary: buildAuditSummary(request, status),
    provenanceSummary: buildProvenanceSummary(request)
  });

  const planValidation = validators.validateExecutionPlan(plan);
  if (!planValidation.ok) {
    throw new TypeError(planValidation.errors.join('; '));
  }

  return {
    request,
    plan: planValidation.value
  };
}

module.exports = {
  planTransaction
};
