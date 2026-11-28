#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const semanticEnvelope = require('../src/interaction_core/semantic_envelope');
const langsmithDiagnosticSpanGuard = require('./langsmith_diagnostic_span_guard');
const langsmithChildRunPersistenceGuard = require('./langsmith_child_run_persistence_guard');
const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const tcoreC1ShadowHookGuard = require('./transaction_manager_shadow_hook_guard');
const tcoreC2ReplayHarnessGuard = require('./tcore_replay_harness_guard');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const MODULE_DIR = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'semantic_envelope');
const MESSAGE_PROCESSOR_PATH = path.join(PROJECT_ROOT, 'src', 'core', 'message_processor.js');
const RUN_TESTS_PATH = path.join(PROJECT_ROOT, 'scripts', 'run_tests.js');
const PACKAGE_JSON_PATH = path.join(PROJECT_ROOT, 'package.json');
const PACKAGE_LOCK_PATH = path.join(PROJECT_ROOT, 'package-lock.json');

const REQUIRED_FILES = [
  'contracts.js',
  'validators.js',
  'semantic_envelope.js',
  'index.js'
];

const EXPECTED_EXPORT_KEYS = [
  'CHANNEL_TOKENS',
  'DECISION_OWNER_TOKENS',
  'DECISION_STATUS_TOKENS',
  'DEFAULT_REDACTION_MODE',
  'EVIDENCE_SUMMARY_FIELDS',
  'FORBIDDEN_FIELD_NAMES',
  'INPUT_ENVELOPE_FIELDS',
  'INPUT_ENVELOPE_SCHEMA_VERSION',
  'INPUT_KIND_TOKENS',
  'MEDIA_KIND_TOKENS',
  'MESSAGE_KIND_TOKENS',
  'MODALITY_TOKENS',
  'REDACTION_POLICY_FIELDS',
  'REQUESTED_ACTION_HINT_FIELDS',
  'REQUESTED_ACTION_HINT_NOTE',
  'RISK_CLASS_TOKENS',
  'SAFE_INPUT_SUMMARY_FIELDS',
  'SEMANTIC_CLASS_TOKENS',
  'SEMANTIC_DECISION_FIELDS',
  'SEMANTIC_DECISION_SCHEMA_VERSION',
  'SOURCE_SYSTEM_TOKENS',
  'TARGET_RELATION_TOKENS',
  'USER_ACTION_TYPE_TOKENS',
  'WRITE_INTENT_TOKENS',
  'createInputEnvelope',
  'createSemanticDecisionEnvelope',
  'isForbiddenEnvelopeField',
  'sanitizeEnvelopeFields',
  'summarizeEnvelopeForDiagnostics',
  'validateInputEnvelope',
  'validateSemanticDecisionEnvelope'
].sort();

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*message_processor[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /require\(['"][^'"]*auth[^'"]*['"]\)/,
  /require\(['"][^'"]*runtime[^'"]*['"]\)/,
  /require\(['"][^'"]*openai[^'"]*['"]\)/,
  /require\(['"][^'"]*gemini[^'"]*['"]\)/,
  /require\(['"][^'"]*twilio[^'"]*['"]\)/,
  /require\(['"][^'"]*meta[^'"]*['"]\)/,
  /from ['"][^'"]*message_processor[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/,
  /from ['"][^'"]*auth[^'"]*['"]/,
  /from ['"][^'"]*runtime[^'"]*['"]/,
  /from ['"][^'"]*openai[^'"]*['"]/,
  /from ['"][^'"]*gemini[^'"]*['"]/,
  /from ['"][^'"]*twilio[^'"]*['"]/,
  /from ['"][^'"]*meta[^'"]*['"]/
];

const FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'process.env',
  '/etc/vera/vera.env',
  'writefilesync',
  'appendfilesync',
  'renamesync',
  'unlinksync',
  'rmsync',
  'mkdirsync',
  'createwritestream',
  'spawn(',
  'exec(',
  'keyword',
  'phrase',
  'kahvalt',
  'kalori',
  'protein',
  'food_photo'
];

const D1_ABSENT_FILES = [
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_adapter.js'),
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_authority.js'),
  path.join(PROJECT_ROOT, 'scripts', 'tcore_meal_lifecycle_authority_guard.js')
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function fileSignature(filePath) {
  if (!fs.existsSync(filePath)) return 'missing';
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function directoryMetadataMap(rootDir) {
  const metadata = {};
  if (!fs.existsSync(rootDir)) return metadata;

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const stat = fs.statSync(fullPath);
      metadata[path.relative(rootDir, fullPath)] = {
        isDirectory: entry.isDirectory(),
        size: stat.size,
        mode: stat.mode & 0o777,
        mtimeMs: stat.mtimeMs
      };
      if (entry.isDirectory()) walk(fullPath);
    }
  }

  walk(rootDir);
  return metadata;
}

function buildValidInputEnvelope() {
  return {
    schemaVersion: semanticEnvelope.INPUT_ENVELOPE_SCHEMA_VERSION,
    envelopeId: 'env_seed_input_001',
    createdAt: '2026-05-20T00:00:00.000Z',
    sourceSystem: 'cortex',
    channel: 'internal',
    modality: 'voice',
    effectiveModality: 'text',
    messageKind: 'user_message',
    inputKind: 'message',
    inputRef: 'source-message-001',
    sourceRef: 'provider-message-001',
    textLength: 18,
    transcriptLength: 0,
    hasTranscript: false,
    hasMedia: true,
    mediaKind: 'audio',
    safeInputSummary: {
      attachmentCount: 1,
      mediaPartCount: 1,
      tokenHints: ['voice', 'single_part']
    },
    provenanceRefs: ['semantic-owner-001', 'state-view-001'],
    diagnosticTraceRef: 'diagnostic-trace-001'
  };
}

function buildValidDecisionEnvelope(overrides) {
  return Object.assign({
    decisionSchemaVersion: semanticEnvelope.SEMANTIC_DECISION_SCHEMA_VERSION,
    decisionOwner: 'cortex',
    decisionStatus: 'candidate',
    semanticClass: 'clarification',
    userActionType: 'confirm',
    targetRelation: 'active_pending',
    targetConfidence: 0.82,
    ambiguityReason: 'pending_target_candidate',
    riskClass: 'confirm_then_write',
    writeIntent: 'deferred_write_candidate',
    destructiveIntent: false,
    reportIntent: false,
    supportIntent: false,
    clarificationIntent: true,
    evidenceRefs: ['decision-evidence-001', 'decision-evidence-002'],
    evidenceSummary: {
      evidenceClass: 'semantic_projection',
      summaryTokens: ['pending', 'clarify'],
      refCount: 2,
      provenanceNote: 'placeholder_only'
    }
  }, overrides || {});
}

function assertFilesExist() {
  const jsFiles = fs.readdirSync(MODULE_DIR)
    .filter(name => name.endsWith('.js'))
    .sort();
  assert.deepEqual(jsFiles, REQUIRED_FILES.slice().sort(), 'semantic_envelope directory shape drifted');
}

function assertExportSurface() {
  const exportKeys = Object.keys(semanticEnvelope).sort();
  assert.deepEqual(exportKeys, EXPECTED_EXPORT_KEYS, 'semantic_envelope export surface drifted');
}

function scanSourceBoundaries() {
  for (const relPath of REQUIRED_FILES) {
    const text = readText(path.join(MODULE_DIR, relPath));
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${relPath} must not import runtime/state owners`);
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
    /const semanticEnvelopeContractGuard = require\('\.\/semantic_envelope_contract_guard'\);/,
    'run_tests.js must require the semantic envelope guard'
  );
  assert.match(
    text,
    /test\('CORTEX-SE1 semantic envelope contract guard passes', \(\) => \{\s*semanticEnvelopeContractGuard\.run\(\);\s*\}\);/m,
    'run_tests.js must execute the semantic envelope guard'
  );
}

function assertNoRuntimeHookRequired() {
  const messageProcessorText = readText(MESSAGE_PROCESSOR_PATH);
  assert.equal(messageProcessorText.includes('semantic_envelope'), false, 'message_processor must not reference semantic_envelope');
}

function assertD1Absent() {
  for (const filePath of D1_ABSENT_FILES) {
    assert.equal(fs.existsSync(filePath), false, `D1 file must remain absent: ${path.relative(PROJECT_ROOT, filePath)}`);
  }
}

function assertForbiddenFieldHandling() {
  const rawInput = Object.assign(buildValidInputEnvelope(), {
    rawText: 'forbidden raw text',
    transcript: 'forbidden transcript',
    providerPayload: { unsafe: true },
    waId: '12025550115',
    phoneNumber: '+12025550115',
    META_ACCESS_TOKEN: 'secret',
    GEMINI_API_KEY: 'secret',
    mediaBytes: 'AAAA',
    mysteryField: 'drop_me'
  });

  const sanitized = semanticEnvelope.sanitizeEnvelopeFields(rawInput);
  const serialized = JSON.stringify(sanitized.sanitized);
  assert.equal(serialized.includes('forbidden raw text'), false);
  assert.equal(serialized.includes('forbidden transcript'), false);
  assert.equal(serialized.includes('12025550115'), false);
  assert.equal(serialized.includes('META_ACCESS_TOKEN'), false);
  assert.equal(serialized.includes('GEMINI_API_KEY'), false);
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:rawText'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:transcript'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:providerPayload'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:waId'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:phoneNumber'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:META_ACCESS_TOKEN'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:GEMINI_API_KEY'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'forbidden:mediaBytes'));
  assert.ok(sanitized.rejectedFields.some(item => item === 'unknown:mysteryField'));

  const validation = semanticEnvelope.validateInputEnvelope(rawInput);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some(item => item.includes('rejectedField:forbidden:rawText')));

  const created = semanticEnvelope.createInputEnvelope(rawInput);
  const createdValidation = semanticEnvelope.validateInputEnvelope(created);
  assert.equal(createdValidation.ok, true, JSON.stringify(createdValidation.errors, null, 2));
}

function assertRequestedActionBoundary() {
  const rawDecision = buildValidDecisionEnvelope({
    requestedAction: 'record_meal',
    requestedActionHint: {
      hintCode: 'record_meal',
      source: 'legacy_route_metadata'
    }
  });

  const validation = semanticEnvelope.validateSemanticDecisionEnvelope(rawDecision);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some(item => item.includes('rejectedField:forbidden:requestedAction')));

  const withoutHint = semanticEnvelope.createSemanticDecisionEnvelope(buildValidDecisionEnvelope());
  const withHint = semanticEnvelope.createSemanticDecisionEnvelope(buildValidDecisionEnvelope({
    requestedActionHint: {
      hintCode: 'record_meal',
      source: 'legacy_route_metadata'
    }
  }));

  assert.equal(withHint.requestedActionHint.authority, 'non_authoritative');
  assert.equal(withHint.requestedActionHint.note, semanticEnvelope.REQUESTED_ACTION_HINT_NOTE);
  assert.deepEqual(
    {
      decisionOwner: withHint.decisionOwner,
      decisionStatus: withHint.decisionStatus,
      semanticClass: withHint.semanticClass,
      userActionType: withHint.userActionType,
      targetRelation: withHint.targetRelation,
      riskClass: withHint.riskClass,
      writeIntent: withHint.writeIntent
    },
    {
      decisionOwner: withoutHint.decisionOwner,
      decisionStatus: withoutHint.decisionStatus,
      semanticClass: withoutHint.semanticClass,
      userActionType: withoutHint.userActionType,
      targetRelation: withoutHint.targetRelation,
      riskClass: withoutHint.riskClass,
      writeIntent: withoutHint.writeIntent
    },
    'requestedActionHint must not change the semantic decision result'
  );
}

function assertDiagnosticsSummaryIsSafe() {
  const summary = semanticEnvelope.summarizeEnvelopeForDiagnostics(Object.assign(
    buildValidInputEnvelope(),
    {
      rawText: 'forbidden raw text',
      providerPayload: { unsafe: true }
    }
  ));
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('forbidden raw text'), false);
  assert.equal(serialized.includes('providerPayload'), false);
  assert.equal(serialized.includes('inputRef'), false);
  assert.equal(serialized.includes('sourceRef'), false);
  assert.equal(serialized.includes('diagnosticTraceRef'), false);
  assert.equal(summary.summaryType, 'input_envelope');
  assert.equal(typeof summary.textLength, 'number');
  assert.equal(typeof summary.provenanceRefCount, 'number');
}

function assertNoMutation() {
  const beforeRuntime = directoryMetadataMap(path.join(PROJECT_ROOT, 'runtime'));
  const beforeUsers = directoryMetadataMap(path.join(PROJECT_ROOT, 'users'));
  const beforeAuth = directoryMetadataMap(path.join(PROJECT_ROOT, 'auth'));
  const beforePackageJson = fileSignature(PACKAGE_JSON_PATH);
  const beforePackageLock = fileSignature(PACKAGE_LOCK_PATH);

  semanticEnvelope.createInputEnvelope(buildValidInputEnvelope());
  semanticEnvelope.validateInputEnvelope(buildValidInputEnvelope());
  semanticEnvelope.createSemanticDecisionEnvelope(buildValidDecisionEnvelope());
  semanticEnvelope.validateSemanticDecisionEnvelope(buildValidDecisionEnvelope());

  const afterRuntime = directoryMetadataMap(path.join(PROJECT_ROOT, 'runtime'));
  const afterUsers = directoryMetadataMap(path.join(PROJECT_ROOT, 'users'));
  const afterAuth = directoryMetadataMap(path.join(PROJECT_ROOT, 'auth'));
  const afterPackageJson = fileSignature(PACKAGE_JSON_PATH);
  const afterPackageLock = fileSignature(PACKAGE_LOCK_PATH);

  assert.deepEqual(afterRuntime, beforeRuntime, 'semantic envelope module must not mutate runtime');
  assert.deepEqual(afterUsers, beforeUsers, 'semantic envelope module must not mutate users');
  assert.deepEqual(afterAuth, beforeAuth, 'semantic envelope module must not mutate auth');
  assert.equal(afterPackageJson, beforePackageJson, 'package.json must remain unchanged');
  assert.equal(afterPackageLock, beforePackageLock, 'package-lock.json must remain unchanged');
}

function assertDependentGuardsPass() {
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
  assertNoRuntimeHookRequired();
  assertD1Absent();
  assertForbiddenFieldHandling();
  assertRequestedActionBoundary();
  assertDiagnosticsSummaryIsSafe();
  assertNoMutation();
  assertDependentGuardsPass();
  console.log('SEMANTIC_ENVELOPE_CONTRACT_GUARD_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[semantic-envelope-contract-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
