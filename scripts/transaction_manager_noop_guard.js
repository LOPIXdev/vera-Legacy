#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const transactionManager = require('../src/interaction_core/transaction_manager');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TRANSACTION_MANAGER_DIR = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager');
const REQUIRED_FILES = [
  'contracts.js',
  'validators.js',
  'transaction_manager.js',
  'index.js'
];

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*message_processor[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /from ['"][^'"]*message_processor[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/
];

const FORBIDDEN_CALL_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'gemini',
  'openai',
  'twilio',
  'meta_whatsapp'
];

const FORBIDDEN_IMPLEMENTATION_SNIPPETS = [
  'writeFileSync',
  'appendFileSync',
  'renameSync',
  'unlinkSync',
  'rmSync',
  'mkdirSync',
  'recordMeal',
  'createPendingAction',
  'confirmPendingAction',
  'cancelPendingAction',
  'buildDailyReport',
  'buildWeeklyReport'
];

const FORBIDDEN_ROUTING_SNIPPETS = [
  'RegExp',
  '.match(',
  '.test(',
  'keyword',
  'phrase'
];

const FORBIDDEN_RUNTIME_SNIPPETS = [
  'process.env',
  'shadow',
  'trace',
  'hook'
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function buildValidRequest(overrides) {
  return Object.assign({
    schemaVersion: transactionManager.TRANSACTION_REQUEST_SCHEMA_VERSION,
    semanticDecisionEnvelopeRef: 'semantic-envelope-001',
    semanticDecisionSummary: {
      decisionClass: 'confirm_candidate',
      decisionSummary: 'structured_confirm_path',
      decisionConfidence: 0.91,
      semanticSource: 'cortex_contract'
    },
    userActionType: 'confirm',
    targetRelation: 'active_pending',
    targetConfidence: 0.93,
    ambiguityReason: null,
    riskClass: 'confirm_then_write',
    activeStateView: {
      stateVersion: 'active_state_v1',
      lifecyclePhase: 'awaiting_confirmation',
      hasActivePending: true,
      hasActiveQuestion: false,
      pendingState: 'awaiting_confirmation',
      lifecycleRef: 'pending-001'
    },
    evidenceRefs: ['semantic_owner:decision:1'],
    evidenceSummary: {
      evidenceClass: 'semantic_decision',
      summaryTokens: ['confirm', 'pending'],
      provenanceNote: 'legacy_route_metadata_is_evidence_only'
    },
    preconditionInputs: {
      pendingRef: 'pending-001',
      targetRef: 'meal-draft-001',
      lifecycleRef: 'lifecycle-001',
      confirmationState: 'awaiting_confirmation',
      stateSnapshotRef: 'state-snapshot-001'
    },
    modality: 'text',
    effectiveModality: 'text',
    idempotencyContext: {
      scope: 'pending_confirmation',
      sourceRef: 'source-message-001',
      deliveryRef: 'delivery-001',
      pendingRef: 'pending-001',
      correlationRef: 'correlation-001'
    }
  }, overrides || {});
}

function assertFilesExist() {
  for (const relPath of REQUIRED_FILES) {
    const absPath = path.join(TRANSACTION_MANAGER_DIR, relPath);
    assert.ok(fs.existsSync(absPath), `missing file: ${relPath}`);
  }
}

function scanSource() {
  const fileTexts = REQUIRED_FILES.map(relPath => ({
    relPath,
    text: readText(path.join(TRANSACTION_MANAGER_DIR, relPath))
  }));

  for (const file of fileTexts) {
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(file.text, pattern, `${file.relPath} must not import forbidden runtime modules`);
    }
    for (const snippet of FORBIDDEN_CALL_SNIPPETS) {
      assert.equal(file.text.includes(snippet), false, `${file.relPath} must not call ${snippet}`);
    }
    for (const snippet of FORBIDDEN_ROUTING_SNIPPETS) {
      assert.equal(file.text.includes(snippet), false, `${file.relPath} must not add routing snippet ${snippet}`);
    }
    for (const snippet of FORBIDDEN_RUNTIME_SNIPPETS) {
      assert.equal(file.text.includes(snippet), false, `${file.relPath} must not add runtime snippet ${snippet}`);
    }
  }

  const managerText = readText(path.join(TRANSACTION_MANAGER_DIR, 'transaction_manager.js'));
  for (const snippet of FORBIDDEN_IMPLEMENTATION_SNIPPETS) {
    assert.equal(managerText.includes(snippet), false, `transaction_manager.js must not contain ${snippet}`);
  }

  const validatorText = readText(path.join(TRANSACTION_MANAGER_DIR, 'validators.js'));
  assert.ok(
    validatorText.includes('requestedAction is not allowed; use requestedActionHint only as non-authoritative evidence'),
    'validators.js must reject authoritative requestedAction'
  );
  assert.ok(
    validatorText.includes('requestedActionHint') && validatorText.includes('non-authoritative'),
    'requestedActionHint must be documented as non-authoritative'
  );
}

function assertBehavior() {
  const validation = transactionManager.validateTransactionRequest(buildValidRequest());
  assert.equal(validation.ok, true, JSON.stringify(validation.errors, null, 2));

  const hold = transactionManager.planTransaction(buildValidRequest({
    targetRelation: 'ambiguous',
    riskClass: 'unclear',
    ambiguityReason: 'ambiguous_target'
  }));
  assert.equal(hold.plan.operation, 'noop');
  assert.equal(hold.plan.operationStatus, 'hold');
  assert.equal(hold.plan.holdReason, 'ambiguous_target');

  const blocked = transactionManager.planTransaction(buildValidRequest({
    riskClass: 'destructive',
    userActionType: 'correct',
    targetRelation: 'latest_canonical_meal'
  }));
  assert.equal(blocked.plan.operation, 'noop');
  assert.equal(blocked.plan.operationStatus, 'blocked');
  assert.equal(blocked.plan.blockedReason, 'destructive_execution_disabled_in_b1');

  const hinted = transactionManager.planTransaction(buildValidRequest({
    requestedActionHint: {
      hintCode: 'record_meal',
      source: 'legacy_route_metadata'
    }
  }));
  assert.equal(hinted.plan.operation, 'noop');
  assert.equal(hinted.plan.safeReplyDirective.nonAuthoritativeHintPresent, true);
  assert.equal(hinted.plan.provenanceSummary.nonAuthoritativeHintPresent, true);
  assert.equal(hinted.plan.provenanceSummary.note, transactionManager.REQUESTED_ACTION_HINT_NOTE);

  const rawFieldValidation = transactionManager.validateTransactionRequest(Object.assign(
    buildValidRequest(),
    { rawText: 'must_not_be_accepted' }
  ));
  assert.equal(rawFieldValidation.ok, false);
  assert.ok(rawFieldValidation.errors.some(item => item.includes('forbidden_field:transactionRequest.rawText')));

  const requestedActionValidation = transactionManager.validateTransactionRequest(Object.assign(
    buildValidRequest(),
    { requestedAction: 'record_meal' }
  ));
  assert.equal(requestedActionValidation.ok, false);
  assert.ok(requestedActionValidation.errors.some(item => item.includes('requestedAction is not allowed')));
}

function run() {
  assertFilesExist();
  scanSource();
  assertBehavior();
  console.log('TCORE_B1_NOOP_GUARD_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[transaction-manager-noop-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
