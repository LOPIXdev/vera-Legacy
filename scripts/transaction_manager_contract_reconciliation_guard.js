#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const transactionManager = require('../src/interaction_core/transaction_manager');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TRANSACTION_MANAGER_DIR = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager');
const A1_REPORT_PATH = path.join(
  PROJECT_ROOT,
  'reports',
  'VERA_TCORE_A1_AUTHORITY_INVENTORY_AND_CONTRACT_RECONCILIATION_2026-05-19.md'
);
const B1_REPORT_PATH = path.join(
  PROJECT_ROOT,
  'reports',
  'VERA_TCORE_B1_PURE_CONTRACT_SKELETON_FINAL_SUMMARY_2026-05-19.md'
);

const CORE_CONTRACT_JS_FILES = [
  'contracts.js',
  'validators.js',
  'transaction_manager.js',
  'index.js'
];

const AUXILIARY_JS_FILES = [
  'shadow_observer.js',
  'shadow_trace.js'
];

const REQUIRED_JS_FILES = CORE_CONTRACT_JS_FILES.concat(AUXILIARY_JS_FILES);

const EXPECTED_EXPORT_KEYS = [
  'EXECUTION_OPERATIONS',
  'EXECUTION_PLAN_SCHEMA_VERSION',
  'EXECUTION_PLAN_STATUSES',
  'FORBIDDEN_FIELD_NAMES',
  'MODALITY_TOKENS',
  'REQUESTED_ACTION_HINT_NOTE',
  'RISK_CLASSES',
  'TARGET_RELATIONS',
  'TRANSACTION_REQUEST_SCHEMA_VERSION',
  'USER_ACTION_TYPES',
  'createExecutionPlan',
  'isPlainObject',
  'normalizeExecutionPlan',
  'normalizeTransactionRequest',
  'planTransaction',
  'validateExecutionPlan',
  'validateTransactionRequest'
].sort();

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*message_processor[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*session_state[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /require\(['"]node:fs['"]\)/,
  /require\(['"]fs['"]\)/,
  /require\(['"]http['"]\)/,
  /require\(['"]https['"]\)/,
  /from ['"][^'"]*message_processor[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*session_state[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/,
  /from ['"]node:fs['"]/,
  /from ['"]fs['"]/,
  /from ['"]http['"]/,
  /from ['"]https['"]/
];

const CORE_FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'openai',
  'gemini',
  'twilio',
  'meta_whatsapp',
  'RegExp',
  '.match(',
  '.test(',
  'keyword',
  'phrase',
  'acceptance',
  'example',
  'process.env',
  'shadow',
  'trace',
  'hook',
  'writeFile',
  'appendFile',
  'rename(',
  'renameSync',
  'unlink',
  'rmSync',
  'mkdir',
  'spawn(',
  'exec(',
  'transactionstate',
  'TransactionState'
];

const AUXILIARY_FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'openai',
  'gemini',
  'twilio',
  'meta_whatsapp',
  'recordMeal',
  'createPendingAction',
  'confirmPendingAction',
  'cancelPendingAction',
  'buildDailyReport',
  'buildWeeklyReport',
  'appendFileSync',
  'writeFileSync'
];

const REQUIRED_PLAN_KEYS = [
  'schemaVersion',
  'operation',
  'operationStatus',
  'preconditions',
  'oneTimeExecutionToken',
  'idempotencyKey',
  'executorName',
  'safeReplyDirective',
  'blockedReason',
  'holdReason',
  'auditSummary',
  'provenanceSummary'
].sort();

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function buildValidRequest(overrides) {
  return Object.assign({
    schemaVersion: transactionManager.TRANSACTION_REQUEST_SCHEMA_VERSION,
    semanticDecisionEnvelopeRef: 'semantic-envelope-b2-001',
    semanticDecisionSummary: {
      decisionClass: 'confirm_candidate',
      decisionSummary: 'structured_confirmation_decision',
      decisionConfidence: 0.92,
      semanticSource: 'cortex_contract'
    },
    userActionType: 'confirm',
    targetRelation: 'active_pending',
    targetConfidence: 0.94,
    ambiguityReason: null,
    riskClass: 'confirm_then_write',
    activeStateView: {
      stateVersion: 'active_state_v1',
      lifecyclePhase: 'awaiting_confirmation',
      hasActivePending: true,
      hasActiveQuestion: false,
      pendingState: 'awaiting_confirmation',
      lifecycleRef: 'pending-b2-001'
    },
    evidenceRefs: ['semantic_owner:decision:b2:1'],
    evidenceSummary: {
      evidenceClass: 'semantic_decision',
      summaryTokens: ['confirm', 'pending'],
      provenanceNote: 'legacy_route_metadata_is_evidence_only'
    },
    preconditionInputs: {
      pendingRef: 'pending-b2-001',
      targetRef: 'meal-draft-b2-001',
      lifecycleRef: 'lifecycle-b2-001',
      confirmationState: 'awaiting_confirmation',
      stateSnapshotRef: 'state-snapshot-b2-001'
    },
    modality: 'text',
    effectiveModality: 'text',
    idempotencyContext: {
      scope: 'pending_confirmation',
      sourceRef: 'source-message-b2-001',
      deliveryRef: 'delivery-b2-001',
      pendingRef: 'pending-b2-001',
      correlationRef: 'correlation-b2-001'
    }
  }, overrides || {});
}

function assertDirectoryShape() {
  const jsFiles = fs.readdirSync(TRANSACTION_MANAGER_DIR)
    .filter(name => name.endsWith('.js'))
    .sort();
  assert.deepEqual(jsFiles, REQUIRED_JS_FILES.slice().sort(), 'transaction_manager directory shape drifted outside the B1/B2/C1 contract surface');
}

function assertExportSurface() {
  const exportKeys = Object.keys(transactionManager).sort();
  assert.deepEqual(exportKeys, EXPECTED_EXPORT_KEYS, 'transaction_manager export surface drifted');
}

function assertSourceLock() {
  for (const relPath of CORE_CONTRACT_JS_FILES) {
    const filePath = path.join(TRANSACTION_MANAGER_DIR, relPath);
    const text = readText(filePath);
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${relPath} must not import forbidden runtime/state modules`);
    }
    const lowerText = text.toLowerCase();
    for (const snippet of CORE_FORBIDDEN_SOURCE_SNIPPETS) {
      assert.equal(lowerText.includes(String(snippet).toLowerCase()), false, `${relPath} must not contain forbidden snippet ${snippet}`);
    }
  }

  for (const relPath of AUXILIARY_JS_FILES) {
    const filePath = path.join(TRANSACTION_MANAGER_DIR, relPath);
    const text = readText(filePath);
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${relPath} must not import forbidden runtime/state modules`);
    }
    const lowerText = text.toLowerCase();
    for (const snippet of AUXILIARY_FORBIDDEN_SOURCE_SNIPPETS) {
      assert.equal(lowerText.includes(String(snippet).toLowerCase()), false, `${relPath} must not contain forbidden snippet ${snippet}`);
    }
  }
}

function assertReportAlignment() {
  assert.ok(fs.existsSync(A1_REPORT_PATH), 'A1 report must exist');
  assert.ok(fs.existsSync(B1_REPORT_PATH), 'B1 report must exist');

  const a1 = readText(A1_REPORT_PATH).toLowerCase();
  const b1 = readText(B1_REPORT_PATH).toLowerCase();

  const a1RequiredPhrases = [
    'authority inventory',
    'contract reconciliation',
    'generic fallback meal promoter + report boundary',
    'test fidelity gap',
    'b1 hard boundaries'
  ];
  for (const phrase of a1RequiredPhrases) {
    assert.equal(a1.includes(phrase), true, `A1 report must include "${phrase}"`);
  }

  const b1RequiredPhrases = [
    'no behavior change.',
    'no runtime hook.',
    'no shadow trace.',
    'no env change, no service restart, no live whatsapp or provider test.',
    'no `src/core/message_processor.js` change.'
  ];
  for (const phrase of b1RequiredPhrases) {
    assert.equal(b1.includes(phrase), true, `B1 report must include "${phrase}"`);
  }
}

function assertTransactionRequestLock() {
  const valid = transactionManager.validateTransactionRequest(buildValidRequest());
  assert.equal(valid.ok, true, JSON.stringify(valid.errors, null, 2));
  assert.equal(valid.value.semanticDecisionEnvelopeRef, 'semantic-envelope-b2-001');
  assert.equal(valid.value.semanticDecisionSummary.decisionClass, 'confirm_candidate');
  assert.equal(valid.value.evidenceSummary.evidenceClass, 'semantic_decision');

  const missingSemanticDecision = transactionManager.validateTransactionRequest(buildValidRequest({
    semanticDecisionEnvelopeRef: null,
    semanticDecisionSummary: null
  }));
  assert.equal(missingSemanticDecision.ok, false);
  assert.ok(
    missingSemanticDecision.errors.some(item => item.includes('semanticDecisionEnvelopeRef or semanticDecisionSummary is required')),
    'TransactionRequest must require structured semantic decision summary/reference'
  );

  const requestedAction = transactionManager.validateTransactionRequest(buildValidRequest({
    requestedAction: 'record_meal'
  }));
  assert.equal(requestedAction.ok, false);
  assert.ok(
    requestedAction.errors.some(item => item.includes('requestedAction is not allowed')),
    'requestedAction must stay rejected'
  );

  const transcriptField = transactionManager.validateTransactionRequest(buildValidRequest({
    transcript: 'ham-veri-kabul-edilmez'
  }));
  assert.equal(transcriptField.ok, false);
  assert.ok(
    transcriptField.errors.some(item => item.includes('forbidden_field:transactionRequest.transcript')),
    'transcript field must be rejected'
  );

  const providerPayloadField = transactionManager.validateTransactionRequest(buildValidRequest({
    providerPayload: { body: 'raw-provider-payload' }
  }));
  assert.equal(providerPayloadField.ok, false);
  assert.ok(
    providerPayloadField.errors.some(item => item.includes('forbidden_field:transactionRequest.providerPayload')),
    'providerPayload field must be rejected'
  );
}

function pickPlanAuthorityFields(plan) {
  return {
    operation: plan.operation,
    operationStatus: plan.operationStatus,
    blockedReason: plan.blockedReason,
    holdReason: plan.holdReason,
    executorName: plan.executorName,
    idempotencyKey: plan.idempotencyKey,
    preconditions: plan.preconditions
  };
}

function assertEvidenceVsAuthorityLock() {
  const noHintPlan = transactionManager.planTransaction(buildValidRequest({
    semanticDecisionEnvelopeRef: null,
    semanticDecisionSummary: {
      decisionClass: 'report_candidate',
      decisionSummary: 'structured_report_request',
      decisionConfidence: 0.84,
      semanticSource: 'cortex_contract'
    },
    userActionType: 'ask_report',
    targetRelation: 'none',
    targetConfidence: 0.77,
    riskClass: 'no_write',
    activeStateView: {
      stateVersion: 'active_state_v1',
      lifecyclePhase: 'idle',
      hasActivePending: false,
      hasActiveQuestion: false,
      pendingState: null,
      lifecycleRef: null
    },
    preconditionInputs: {
      pendingRef: null,
      targetRef: null,
      lifecycleRef: null,
      confirmationState: 'not_required',
      stateSnapshotRef: 'state-snapshot-b2-002'
    },
    idempotencyContext: {
      scope: 'report_request',
      sourceRef: 'source-message-b2-002',
      deliveryRef: 'delivery-b2-002',
      pendingRef: null,
      correlationRef: 'correlation-b2-002'
    },
    requestedActionHint: null
  })).plan;

  const dailyHintPlan = transactionManager.planTransaction(buildValidRequest({
    semanticDecisionEnvelopeRef: null,
    semanticDecisionSummary: {
      decisionClass: 'report_candidate',
      decisionSummary: 'structured_report_request',
      decisionConfidence: 0.84,
      semanticSource: 'cortex_contract'
    },
    userActionType: 'ask_report',
    targetRelation: 'none',
    targetConfidence: 0.77,
    riskClass: 'no_write',
    activeStateView: {
      stateVersion: 'active_state_v1',
      lifecyclePhase: 'idle',
      hasActivePending: false,
      hasActiveQuestion: false,
      pendingState: null,
      lifecycleRef: null
    },
    preconditionInputs: {
      pendingRef: null,
      targetRef: null,
      lifecycleRef: null,
      confirmationState: 'not_required',
      stateSnapshotRef: 'state-snapshot-b2-002'
    },
    idempotencyContext: {
      scope: 'report_request',
      sourceRef: 'source-message-b2-002',
      deliveryRef: 'delivery-b2-002',
      pendingRef: null,
      correlationRef: 'correlation-b2-002'
    },
    requestedActionHint: {
      hintCode: 'build_daily_report',
      source: 'legacy_route_metadata'
    }
  })).plan;

  const mealHintPlan = transactionManager.planTransaction(buildValidRequest({
    semanticDecisionEnvelopeRef: null,
    semanticDecisionSummary: {
      decisionClass: 'report_candidate',
      decisionSummary: 'structured_report_request',
      decisionConfidence: 0.84,
      semanticSource: 'cortex_contract'
    },
    userActionType: 'ask_report',
    targetRelation: 'none',
    targetConfidence: 0.77,
    riskClass: 'no_write',
    activeStateView: {
      stateVersion: 'active_state_v1',
      lifecyclePhase: 'idle',
      hasActivePending: false,
      hasActiveQuestion: false,
      pendingState: null,
      lifecycleRef: null
    },
    preconditionInputs: {
      pendingRef: null,
      targetRef: null,
      lifecycleRef: null,
      confirmationState: 'not_required',
      stateSnapshotRef: 'state-snapshot-b2-002'
    },
    idempotencyContext: {
      scope: 'report_request',
      sourceRef: 'source-message-b2-002',
      deliveryRef: 'delivery-b2-002',
      pendingRef: null,
      correlationRef: 'correlation-b2-002'
    },
    requestedActionHint: {
      hintCode: 'record_meal',
      source: 'legacy_route_metadata'
    }
  })).plan;

  assert.deepEqual(
    pickPlanAuthorityFields(noHintPlan),
    pickPlanAuthorityFields(dailyHintPlan),
    'requestedActionHint must not change plan authority fields'
  );
  assert.deepEqual(
    pickPlanAuthorityFields(dailyHintPlan),
    pickPlanAuthorityFields(mealHintPlan),
    'conflicting requestedActionHint values must not route or authorize operations'
  );
  assert.equal(dailyHintPlan.safeReplyDirective.nonAuthoritativeHintPresent, true);
  assert.equal(mealHintPlan.safeReplyDirective.nonAuthoritativeHintPresent, true);
  assert.equal(dailyHintPlan.provenanceSummary.nonAuthoritativeHintPresent, true);
  assert.equal(mealHintPlan.provenanceSummary.nonAuthoritativeHintPresent, true);
  assert.equal(dailyHintPlan.provenanceSummary.note, transactionManager.REQUESTED_ACTION_HINT_NOTE);
}

function assertExecutionPlanLock() {
  const plan = transactionManager.planTransaction(buildValidRequest({
    ambiguityReason: 'structured_ambiguity',
    targetRelation: 'ambiguous',
    riskClass: 'unclear'
  })).plan;

  assert.deepEqual(Object.keys(plan).sort(), REQUIRED_PLAN_KEYS, 'ExecutionPlan top-level shape drifted');
  assert.ok(transactionManager.EXECUTION_OPERATIONS.includes(plan.operation), 'ExecutionPlan.operation must stay enum-based');
  assert.ok(transactionManager.EXECUTION_PLAN_STATUSES.includes(plan.operationStatus), 'ExecutionPlan.operationStatus must stay enum-based');
  assert.ok(Array.isArray(plan.preconditions), 'ExecutionPlan.preconditions must stay structured');
  assert.equal(typeof plan.executorName, 'string');
  assert.equal(typeof plan.oneTimeExecutionToken, 'string');
  assert.equal(typeof plan.idempotencyKey, 'string');
  assert.equal(plan.operation, 'noop');
  assert.equal(plan.operationStatus, 'hold');
  assert.equal(plan.holdReason, 'structured_ambiguity');

  for (const key of Object.keys(plan)) {
    assert.equal(key.startsWith('allow'), false, `ExecutionPlan must not use allow* boolean pile: ${key}`);
  }
}

function run() {
  assertDirectoryShape();
  assertExportSurface();
  assertSourceLock();
  assertReportAlignment();
  assertTransactionRequestLock();
  assertEvidenceVsAuthorityLock();
  assertExecutionPlanLock();
  console.log('TCORE_B2_CONTRACT_RECONCILIATION_LOCK_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[transaction-manager-contract-reconciliation-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
