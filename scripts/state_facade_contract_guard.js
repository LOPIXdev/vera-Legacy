#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const stateFacade = require('../src/interaction_core/state_facade/index.js');
const semanticEnvelopeContractGuard = require('./semantic_envelope_contract_guard');
const langsmithDiagnosticSpanGuard = require('./langsmith_diagnostic_span_guard');
const langsmithChildRunPersistenceGuard = require('./langsmith_child_run_persistence_guard');
const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const tcoreC1ShadowHookGuard = require('./transaction_manager_shadow_hook_guard');
const tcoreC2ReplayHarnessGuard = require('./tcore_replay_harness_guard');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const MODULE_DIR = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'state_facade');
const RUN_TESTS_PATH = path.join(PROJECT_ROOT, 'scripts', 'run_tests.js');
const MESSAGE_PROCESSOR_PATH = path.join(PROJECT_ROOT, 'src', 'core', 'message_processor.js');

const REQUIRED_FILES = [
  'adapter_view.js',
  'contracts.js',
  'validators.js',
  'state_facade.js',
  'index.js'
];

const EXPECTED_EXPORT_KEYS = [
  'ACTIVE_STATE_VIEW_FIELDS',
  'FORBIDDEN_FIELD_NAMES',
  'MUTATION_INTENT_FIELDS',
  'MUTATION_INTENT_SCHEMA_VERSION',
  'MUTATION_KIND_TOKENS',
  'RISK_CLASS_TOKENS',
  'SAFE_MUTATION_SUMMARY_FIELDS',
  'SAFE_STATE_SUMMARY_FIELDS',
  'SESSION_STATUS_TOKENS',
  'STATE_SNAPSHOT_FIELDS',
  'STATE_SNAPSHOT_SCHEMA_VERSION',
  'VALIDATION_RESULT_FIELDS',
  'VALIDATION_SCHEMA_VERSION',
  'createMutationIntent',
  'createStateSnapshot',
  'isForbiddenStateFacadeField',
  'sanitizeStateFacadeFields',
  'summarizeMutationIntentForDiagnostics',
  'summarizeStateSnapshotForDiagnostics',
  'validateMutationIntent',
  'validateStateSnapshot'
].sort();

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"]fs['"]\)/,
  /require\(['"]node:fs['"]\)/,
  /require\(['"]path['"]\)/,
  /require\(['"]node:path['"]\)/,
  /require\(['"]os['"]\)/,
  /require\(['"]child_process['"]\)/,
  /require\(['"][^'"]*message_processor[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /require\(['"][^'"]*transaction_manager[^'"]*['"]\)/,
  /require\(['"][^'"]*executor_router[^'"]*['"]\)/,
  /require\(['"][^'"]*auth[^'"]*['"]\)/,
  /require\(['"][^'"]*users[^'"]*['"]\)/,
  /require\(['"][^'"]*runtime[^'"]*['"]\)/,
  /require\(['"][^'"]*openai[^'"]*['"]\)/,
  /require\(['"][^'"]*gemini[^'"]*['"]\)/,
  /require\(['"][^'"]*twilio[^'"]*['"]\)/,
  /require\(['"][^'"]*meta[^'"]*['"]\)/,
  /require\(['"]http['"]\)/,
  /require\(['"]https['"]\)/,
  /from ['"][^'"]*message_processor[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/,
  /from ['"][^'"]*transaction_manager[^'"]*['"]/,
  /from ['"][^'"]*executor_router[^'"]*['"]/,
  /from ['"][^'"]*auth[^'"]*['"]/,
  /from ['"][^'"]*users[^'"]*['"]/,
  /from ['"][^'"]*runtime[^'"]*['"]/,
  /from ['"][^'"]*openai[^'"]*['"]/,
  /from ['"][^'"]*gemini[^'"]*['"]/,
  /from ['"][^'"]*twilio[^'"]*['"]/,
  /from ['"][^'"]*meta[^'"]*['"]/,
  /from ['"]http['"]/,
  /from ['"]https['"]/
];

const FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'axios',
  'process.env',
  '/etc/vera/vera.env',
  'readfilesync',
  'writefilesync',
  'appendfilesync',
  'readdirsync',
  'mkdirsync',
  'renamesync',
  'unlinksync',
  'rmsync',
  'createwritestream',
  'spawn(',
  'exec(',
  'socket',
  'webhook',
  'twilio',
  'meta_whatsapp',
  'gemini',
  'openai'
];

const D1_ABSENT_FILES = [
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_adapter.js'),
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_authority.js'),
  path.join(PROJECT_ROOT, 'scripts', 'tcore_meal_lifecycle_authority_guard.js')
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function buildValidStateSnapshot() {
  return {
    schemaVersion: stateFacade.STATE_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: 'snapshot-seed-001',
    createdAt: '2026-05-20T00:00:00.000Z',
    userRef: 'user-seed-001',
    activePending: true,
    activePendingType: 'confirm_flow',
    activePendingRef: 'pending-seed-001',
    activeQuestion: true,
    activeQuestionType: 'structured_prompt',
    expectedAnswerType: 'token',
    hasQuestionCorrelation: true,
    lastQuestionClosureReason: 'awaiting_answer',
    pendingCount: 2,
    sessionStatus: 'active',
    mealWriteOpen: false,
    reportRequestOpen: true,
    destructiveActionOpen: false,
    safeStateSummary: {
      pendingRefCount: 1,
      questionRefCount: 1,
      openFlagCount: 3,
      stateTokenCount: 4,
      summaryTokens: ['confirm_flow', 'structured_prompt'],
      statusTokens: ['active'],
      provenanceRefCount: 2
    },
    provenanceRefs: ['prov-seed-001', 'prov-seed-002'],
    diagnosticTraceRef: 'trace-seed-001'
  };
}

function buildValidMutationIntent(overrides) {
  return Object.assign({
    mutationSchemaVersion: stateFacade.MUTATION_INTENT_SCHEMA_VERSION,
    mutationIntentId: 'mutation-seed-001',
    mutationKind: 'report_request',
    mutationOwner: 'state_facade_contract',
    requestedBy: 'diagnostic_guard',
    targetRef: 'target-seed-001',
    targetType: 'report_window',
    idempotencyKey: 'idem-seed-001',
    preconditionRefs: ['precondition-seed-001', 'precondition-seed-002'],
    riskClass: 'no_write',
    writeIntent: false,
    destructiveIntent: false,
    reportIntent: true,
    safeMutationSummary: {
      preconditionRefCount: 2,
      targetCount: 1,
      intentFlagCount: 1,
      mutationTokenCount: 4,
      summaryTokens: ['report_request', 'report_window'],
      riskTokens: ['no_write']
    }
  }, overrides || {});
}

function assertFilesExist() {
  const jsFiles = fs.readdirSync(MODULE_DIR).filter(name => name.endsWith('.js')).sort();
  assert.deepEqual(jsFiles, REQUIRED_FILES.slice().sort(), 'state_facade directory shape drifted');
}

function assertExportSurface() {
  const exportKeys = Object.keys(stateFacade).sort();
  assert.deepEqual(exportKeys, EXPECTED_EXPORT_KEYS, 'state_facade export surface drifted');
}

// adapter_view.js is the SF2 adapter — it intentionally reads pending_actions and
// session_state. Its import boundaries are checked by state_facade_adapter_view_guard.js.
const CONTRACT_ONLY_FILES = REQUIRED_FILES.filter(f => f !== 'adapter_view.js');

function scanSourceBoundaries() {
  for (const relPath of CONTRACT_ONLY_FILES) {
    const text = readText(path.join(MODULE_DIR, relPath));
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${relPath} must not import runtime, executors, or filesystem owners`);
    }
    const lowerText = text.toLowerCase();
    for (const snippet of FORBIDDEN_SOURCE_SNIPPETS) {
      assert.equal(lowerText.includes(String(snippet).toLowerCase()), false, `${relPath} must not contain ${snippet}`);
    }
  }
}

function assertRunTestsIntegration() {
  const text = readText(RUN_TESTS_PATH);
  assert.match(
    text,
    /const stateFacadeContractGuard = require\('\.\/state_facade_contract_guard'\);/,
    'run_tests.js must require the state facade guard'
  );
  assert.match(
    text,
    /test\('CORTEX-SF1 state facade contract guard passes', \(\) => \{\s*stateFacadeContractGuard\.run\(\);\s*\}\);/m,
    'run_tests.js must execute the state facade guard'
  );
}

function assertNoMessageProcessorHook() {
  const text = readText(MESSAGE_PROCESSOR_PATH);
  assert.equal(text.includes('state_facade/index'), false, 'message_processor must not reference the SF1 contract module');
  assert.equal(text.includes('createStateSnapshot'), false, 'message_processor must not create SF1 snapshots');
  assert.equal(text.includes('createMutationIntent'), false, 'message_processor must not create SF1 mutation intents');
}

function assertD1Absent() {
  for (const filePath of D1_ABSENT_FILES) {
    assert.equal(fs.existsSync(filePath), false, `D1 file must remain absent: ${path.relative(PROJECT_ROOT, filePath)}`);
  }
}

function assertForbiddenFieldHandling() {
  const rawState = Object.assign(buildValidStateSnapshot(), {
    pendingPayload: { action: 'unsafe' },
    session: { internal: 'unsafe' },
    userId: 'user-raw-123',
    waId: '12025550115',
    providerPayload: { id: 'provider-raw' },
    mediaBytes: 'AAAA',
    auth: { role: 'admin' },
    canonicalMeal: { id: 'meal-raw' },
    transcript: 'unsafe transcript',
    mysteryField: 'drop_me'
  });

  const sanitized = stateFacade.sanitizeStateFacadeFields(rawState);
  const serialized = JSON.stringify(sanitized.sanitized);
  assert.equal(serialized.includes('user-raw-123'), false);
  assert.equal(serialized.includes('12025550115'), false);
  assert.equal(serialized.includes('unsafe transcript'), false);
  assert.equal(serialized.includes('provider-raw'), false);
  assert.equal(serialized.includes('meal-raw'), false);
  assert.ok(sanitized.rejectedFields.includes('forbidden:pendingPayload'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:session'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:userId'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:waId'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:providerPayload'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:mediaBytes'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:auth'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:canonicalMeal'));
  assert.ok(sanitized.rejectedFields.includes('forbidden:transcript'));
  assert.ok(sanitized.rejectedFields.includes('unknown:mysteryField'));

  const validation = stateFacade.validateStateSnapshot(rawState);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some(item => item.includes('rejectedField:forbidden:pendingPayload')));

  const created = stateFacade.createStateSnapshot(rawState);
  const createdValidation = stateFacade.validateStateSnapshot(created);
  assert.equal(createdValidation.ok, true, JSON.stringify(createdValidation.errors, null, 2));
}

function assertMutationIntentIsNonExecuting() {
  const rawIntent = buildValidMutationIntent({
    mutationKind: 'canonical_meal_write',
    executorName: 'unsafe_executor',
    executeNow: true,
    pendingPayload: { action: 'unsafe' },
    providerPayload: { transport: 'unsafe' }
  });

  const validation = stateFacade.validateMutationIntent(rawIntent);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some(item => item.includes('rejectedField:forbidden:pendingPayload')));
  assert.ok(validation.errors.some(item => item.includes('rejectedField:forbidden:providerPayload')));
  assert.ok(validation.errors.some(item => item.includes('rejectedField:unknown:executorName')));
  assert.ok(validation.errors.some(item => item.includes('rejectedField:unknown:executeNow')));

  const created = stateFacade.createMutationIntent(rawIntent);
  assert.equal(Object.prototype.hasOwnProperty.call(created, 'executorName'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(created, 'executeNow'), false);
  assert.equal(created.mutationSchemaVersion, stateFacade.MUTATION_INTENT_SCHEMA_VERSION);
}

function assertDiagnosticsAreSafe() {
  const stateSummary = stateFacade.summarizeStateSnapshotForDiagnostics(Object.assign(
    buildValidStateSnapshot(),
    {
      userRef: 'user-raw-999',
      transcript: 'unsafe transcript',
      providerPayload: { transport: 'unsafe' }
    }
  ));
  const mutationSummary = stateFacade.summarizeMutationIntentForDiagnostics(Object.assign(
    buildValidMutationIntent(),
    {
      targetRef: 'target-raw-999',
      providerPayload: { transport: 'unsafe' }
    }
  ));

  const stateSerialized = JSON.stringify(stateSummary);
  const mutationSerialized = JSON.stringify(mutationSummary);
  assert.equal(stateSerialized.includes('unsafe transcript'), false);
  assert.equal(stateSerialized.includes('user-raw-999'), false);
  assert.equal(stateSerialized.includes('userRef'), false);
  assert.equal(stateSerialized.includes('activePendingRef'), false);
  assert.equal(stateSerialized.includes('diagnosticTraceRef'), false);
  assert.equal(mutationSerialized.includes('target-raw-999'), false);
  assert.equal(mutationSerialized.includes('targetRef'), false);
  assert.equal(mutationSerialized.includes('idempotencyKey'), false);
  assert.equal(mutationSummary.summaryType, 'mutation_intent');
  assert.equal(typeof mutationSummary.preconditionRefCount, 'number');
}

function assertContractsCreateStableSafeShapes() {
  const snapshot = stateFacade.createStateSnapshot(buildValidStateSnapshot());
  const intent = stateFacade.createMutationIntent(buildValidMutationIntent());

  assert.equal(snapshot.schemaVersion, stateFacade.STATE_SNAPSHOT_SCHEMA_VERSION);
  assert.equal(intent.mutationSchemaVersion, stateFacade.MUTATION_INTENT_SCHEMA_VERSION);
  assert.match(snapshot.snapshotId, /^snap_[a-f0-9]{16}$/);
  assert.match(snapshot.userRef, /^uref_[a-f0-9]{16}$/);
  assert.match(intent.mutationIntentId, /^mut_[a-f0-9]{16}$/);
  assert.match(intent.idempotencyKey, /^idem_[a-f0-9]{16}$/);
  assert.equal(Array.isArray(snapshot.provenanceRefs), true);
  assert.equal(Array.isArray(intent.preconditionRefs), true);
}

function assertDependentGuardsPass() {
  semanticEnvelopeContractGuard.run();
  langsmithDiagnosticSpanGuard.run();
  langsmithChildRunPersistenceGuard.run();
  tcoreB1NoopGuard.run();
  tcoreB2ContractReconciliationGuard.run();
  tcoreC1ShadowHookGuard.run();
  tcoreC2ReplayHarnessGuard.run();
}

function run() {
  assertFilesExist();
  assertExportSurface();
  scanSourceBoundaries();
  assertRunTestsIntegration();
  assertNoMessageProcessorHook();
  assertD1Absent();
  assertForbiddenFieldHandling();
  assertMutationIntentIsNonExecuting();
  assertDiagnosticsAreSafe();
  assertContractsCreateStableSafeShapes();
  assertDependentGuardsPass();
  console.log('STATE_FACADE_CONTRACT_GUARD_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[state-facade-contract-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
