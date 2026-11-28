#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const langsmithDiagnostics = require('../src/observability/langsmith_diagnostics');
const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const tcoreC1ShadowHookGuard = require('./transaction_manager_shadow_hook_guard');
const tcoreC2ReplayHarnessGuard = require('./tcore_replay_harness_guard');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIAGNOSTICS_PATH = path.join(PROJECT_ROOT, 'src', 'observability', 'langsmith_diagnostics.js');
const TRACE_PATH = path.join(PROJECT_ROOT, 'src', 'observability', 'langsmith_trace.js');
const MESSAGE_PROCESSOR_PATH = path.join(PROJECT_ROOT, 'src', 'core', 'message_processor.js');
const SHADOW_OBSERVER_PATH = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'shadow_observer.js');
const RUN_TESTS_PATH = path.join(PROJECT_ROOT, 'scripts', 'run_tests.js');

const D1_ABSENT_FILES = [
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_adapter.js'),
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_authority.js'),
  path.join(PROJECT_ROOT, 'scripts', 'tcore_meal_lifecycle_authority_guard.js')
];

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*openai[^'"]*['"]\)/,
  /require\(['"][^'"]*twilio[^'"]*['"]\)/,
  /require\(['"][^'"]*meta_whatsapp[^'"]*['"]\)/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*openai[^'"]*['"]/,
  /from ['"][^'"]*twilio[^'"]*['"]/,
  /from ['"][^'"]*meta_whatsapp[^'"]*['"]/
];

const FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'Bearer',
  '/etc/vera/vera.env',
  'recordMeal(',
  'createPendingAction(',
  'confirmPendingAction(',
  'cancelPendingAction(',
  'buildDailyReport(',
  'buildWeeklyReport('
];

const FORBIDDEN_ACCEPTANCE_TEXT = [
  'Dürüm yedim',
  '1 adet',
  'evet',
  'sabah iki yumurta bir dilim ekmek yedim',
  'bugün çok kaçırdım',
  'akşam ne yesem'
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function withEnvVars(vars, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }

  function restore() {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }

  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

function createFakeTraceSession(store) {
  return {
    enabled: true,
    finalized: false,
    run: {
      createChild(definition) {
        return {
          end(payload) {
            store.push({
              name: definition.name,
              inputs: definition.inputs,
              extra: definition.extra,
              payload
            });
          }
        };
      }
    }
  };
}

function assertSourceContracts() {
  assert.equal(fs.existsSync(DIAGNOSTICS_PATH), true, 'diagnostics helper must exist');

  const diagnosticsText = readText(DIAGNOSTICS_PATH);
  const traceText = readText(TRACE_PATH);
  const messageProcessorText = readText(MESSAGE_PROCESSOR_PATH);
  const shadowObserverText = readText(SHADOW_OBSERVER_PATH);
  const runTestsText = readText(RUN_TESTS_PATH);

  assert.match(diagnosticsText, /function isLangSmithDiagnosticsEnabled/, 'helper must expose default-off gate');
  assert.match(diagnosticsText, /function sanitizeDiagnosticFields/, 'helper must expose sanitizer');
  assert.match(diagnosticsText, /function withDiagnosticSpan/, 'helper must expose span wrapper');
  assert.match(diagnosticsText, /function recordDiagnosticEvent/, 'helper must expose event recorder');
  assert.equal(diagnosticsText.includes("require('langsmith')"), false, 'helper must lazy-load by avoiding direct LangSmith imports');

  for (const fileText of [diagnosticsText, shadowObserverText, traceText]) {
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(fileText, pattern, 'observability files must stay isolated from execution authorities');
    }
    for (const snippet of FORBIDDEN_SOURCE_SNIPPETS) {
      assert.equal(fileText.includes(snippet), false, `observability files must not contain ${snippet}`);
    }
  }

  for (const sample of FORBIDDEN_ACCEPTANCE_TEXT) {
    assert.equal(diagnosticsText.includes(sample), false, `diagnostics helper must not mention acceptance example text: ${sample}`);
  }

  const importCount = (messageProcessorText.match(/langsmithDiagnostics = require\('\.\.\/observability\/langsmith_diagnostics'\)/g) || []).length;
  assert.equal(importCount, 1, 'message_processor must import LangSmith diagnostics exactly once');

  for (const spanName of langsmithDiagnostics.REQUIRED_SPAN_NAMES) {
    const escaped = spanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      messageProcessorText + diagnosticsText,
      new RegExp(escaped),
      `required diagnostic span name must be supported: ${spanName}`
    );
  }

  assert.match(runTestsText, /const langsmithDiagnosticSpanGuard = require\('\.\/langsmith_diagnostic_span_guard'\);/, 'run_tests must import the LS2 guard');
  assert.match(runTestsText, /await langsmithDiagnosticSpanGuard\.run\(\);/, 'run_tests must execute the LS2 guard');
}

function assertRequiredSpanSupport() {
  for (const spanName of langsmithDiagnostics.REQUIRED_SPAN_NAMES) {
    assert.equal(
      langsmithDiagnostics.isSupportedDiagnosticSpanName(spanName),
      true,
      `helper must support required span name: ${spanName}`
    );
  }
  assert.equal(langsmithDiagnostics.isSupportedDiagnosticSpanName('unsupported_span'), false);
}

function assertDefaultOffBehavior() {
  const captured = [];
  const session = createFakeTraceSession(captured);
  withEnvVars({
    VERA_LANGSMITH_DIAGNOSTICS: null,
    LANGSMITH_ENABLED: null
  }, () => {
    assert.equal(
      langsmithDiagnostics.isLangSmithDiagnosticsEnabled({ traceSession: session }),
      false,
      'diagnostics must stay off without an explicit env gate'
    );
    const eventResult = langsmithDiagnostics.recordDiagnosticEvent(
      'inbound_message_received',
      { status: 'received', messageType: 'text' },
      { traceSession: session }
    );
    const spanResult = langsmithDiagnostics.withDiagnosticSpan(
      'legacy_route_resolution',
      { status: 'attempt', decisionOwner: 'legacy_router' },
      () => 'ok',
      {
        traceSession: session,
        resolveOutputFields: () => ({ status: 'resolved', routeIntent: 'meal_log' })
      }
    );
    assert.equal(eventResult, false);
    assert.equal(spanResult, 'ok');
  });
  assert.equal(captured.length, 0, 'default-off diagnostics must not emit any spans');
}

function assertSanitizerAndRecording() {
  const sanitized = langsmithDiagnostics.sanitizeDiagnosticFields({
    status: 'RECEIVED',
    routeIntent: 'Meal_Log',
    activePending: true,
    textLength: 12.7,
    durationMs: 42.4,
    sourceRef: 'wamid.TEST.LS2.001',
    rawText: 'ham mesaj',
    prompt: 'should_drop',
    waId: '12025550115',
    providerPayload: { raw: true },
    token: 'secret',
    unknownField: 'drop_me'
  });

  assert.equal(sanitized.status, 'received');
  assert.equal(sanitized.routeIntent, 'meal_log');
  assert.equal(sanitized.activePending, true);
  assert.equal(sanitized.textLength, 13);
  assert.equal(sanitized.durationMs, 42);
  assert.match(sanitized.sourceRef, /^sourceref_[a-f0-9]{16}$/);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'rawText'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'waId'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'providerPayload'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'unknownField'), false);

  const captured = [];
  withEnvVars({
    VERA_LANGSMITH_DIAGNOSTICS: '1',
    LANGSMITH_ENABLED: null
  }, () => {
    const session = createFakeTraceSession(captured);
    const eventResult = langsmithDiagnostics.recordDiagnosticEvent(
      'inbound_message_received',
      {
        status: 'received',
        messageType: 'audio',
        textLength: 14,
        rawText: 'ham mesaj',
        sourceRef: 'wamid.TEST.LS2.002'
      },
      { traceSession: session }
    );
    assert.equal(eventResult, true);

    const value = langsmithDiagnostics.withDiagnosticSpan(
      'legacy_route_resolution',
      {
        status: 'attempt',
        decisionOwner: 'legacy_router'
      },
      () => ({ intent: 'meal_log' }),
      {
        traceSession: session,
        resolveOutputFields: result => ({
          status: 'resolved',
          routeIntent: result.intent,
          providerPayload: 'drop_me'
        })
      }
    );
    assert.deepEqual(value, { intent: 'meal_log' });
  });

  assert.equal(captured.length, 2, 'enabled diagnostics must emit child spans');
  const payloadText = JSON.stringify(captured);
  assert.equal(payloadText.includes('ham mesaj'), false);
  assert.equal(payloadText.includes('12025550115'), false);
  assert.equal(payloadText.includes('providerPayload'), false);
  assert.equal(captured[0].name, 'inbound_message_received');
  assert.equal(captured[1].name, 'legacy_route_resolution');
}

function assertD1FilesAbsent() {
  for (const filePath of D1_ABSENT_FILES) {
    assert.equal(fs.existsSync(filePath), false, `D1 file must remain absent: ${path.relative(PROJECT_ROOT, filePath)}`);
  }
}

async function assertExistingGuardsPass() {
  tcoreB1NoopGuard.run();
  tcoreB2ContractReconciliationGuard.run();
  tcoreC1ShadowHookGuard.run();
  tcoreC2ReplayHarnessGuard.run();
}

async function run() {
  assertSourceContracts();
  assertRequiredSpanSupport();
  assertDefaultOffBehavior();
  assertSanitizerAndRecording();
  assertD1FilesAbsent();
  await assertExistingGuardsPass();
  return {
    ok: true,
    guard: 'langsmith_diagnostic_span_guard',
    checkedFiles: [
      'src/observability/langsmith_diagnostics.js',
      'src/observability/langsmith_trace.js',
      'src/core/message_processor.js',
      'src/interaction_core/transaction_manager/shadow_observer.js',
      'scripts/langsmith_diagnostic_span_guard.js',
      'scripts/run_tests.js'
    ]
  };
}

if (require.main === module) {
  run().then(result => {
    console.log('LANGSMITH_DIAGNOSTIC_SPAN_GUARD_OK');
    console.log(JSON.stringify(result, null, 2));
  }).catch(err => {
    console.error('[langsmith-diagnostic-span-guard] FAIL');
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  run
};
