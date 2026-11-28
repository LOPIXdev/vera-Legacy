#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const mockRuntimeBoundary = require('../src/llm/mock_runtime_boundary');
const langsmithTrace = require('../src/observability/langsmith_trace');
const langsmithDiagnostics = require('../src/observability/langsmith_diagnostics');
const langsmithDiagnosticSpanGuard = require('./langsmith_diagnostic_span_guard');
const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const tcoreC1ShadowHookGuard = require('./transaction_manager_shadow_hook_guard');
const tcoreC2ReplayHarnessGuard = require('./tcore_replay_harness_guard');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TRACE_PATH = path.join(PROJECT_ROOT, 'src', 'observability', 'langsmith_trace.js');
const DIAGNOSTICS_PATH = path.join(PROJECT_ROOT, 'src', 'observability', 'langsmith_diagnostics.js');
const MESSAGE_PROCESSOR_PATH = path.join(PROJECT_ROOT, 'src', 'core', 'message_processor.js');
const RUN_TESTS_PATH = path.join(PROJECT_ROOT, 'scripts', 'run_tests.js');
const PACKAGE_JSON_PATH = path.join(PROJECT_ROOT, 'package.json');
const PACKAGE_LOCK_PATH = path.join(PROJECT_ROOT, 'package-lock.json');

const D1_ABSENT_FILES = [
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_adapter.js'),
  path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'meal_lifecycle_authority.js'),
  path.join(PROJECT_ROOT, 'scripts', 'tcore_meal_lifecycle_authority_guard.js')
];

let guardRunQueue = Promise.resolve();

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
      if (entry.isDirectory()) {
        walk(fullPath);
      }
    }
  }

  walk(rootDir);
  return metadata;
}

function createMockClient(store, options) {
  const opts = options || {};
  return {
    async createRun(run) {
      const payload = JSON.parse(JSON.stringify(run));
      if (typeof opts.failWhen === 'function' && opts.failWhen(payload)) {
        throw new Error('forced_langsmith_failure');
      }
      store.push(payload);
    }
  };
}

function collectNonRootRuns(runs) {
  return runs.filter(run => run && run.parent_run_id != null);
}

function assertNoSensitiveValues(serialized) {
  const forbiddenValues = [
    'ham mesaj',
    'ham transcript',
    '12025550115',
    'wamid.TEST.LS2C.001',
    'providerUserId',
    'rawText',
    'messageText',
    'transcript',
    'waId',
    'META_ACCESS_TOKEN',
    'GEMINI_API_KEY',
    'providerPayload'
  ];
  for (const value of forbiddenValues) {
    assert.equal(serialized.includes(value), false, `payload must not contain forbidden value: ${value}`);
  }
}

function assertSourceContracts() {
  const traceText = readText(TRACE_PATH);
  const diagnosticsText = readText(DIAGNOSTICS_PATH);
  const messageProcessorText = readText(MESSAGE_PROCESSOR_PATH);
  const runTestsText = readText(RUN_TESTS_PATH);

  assert.match(traceText, /function persistChildRun/, 'trace module must implement explicit child-run persistence');
  assert.match(traceText, /childRun\.postRun\(\)/, 'trace module must use RunTree child postRun lifecycle when available');
  assert.match(traceText, /payload\.child_runs = \[\]/, 'root payload must exclude nested child runs to avoid duplicate root attachment-only submission');
  assert.match(traceText, /await persistChildRuns\(childRuns, client\);/, 'trace finalization must persist child runs after root creation');
  assert.match(diagnosticsText, /parentRun\.createChild/, 'diagnostic spans must still attach through createChild');

  const traceImportCount = (messageProcessorText.match(/langsmithTrace = require\('\.\.\/observability\/langsmith_trace'\)/g) || []).length;
  const diagnosticsImportCount = (messageProcessorText.match(/langsmithDiagnostics = require\('\.\.\/observability\/langsmith_diagnostics'\)/g) || []).length;
  assert.equal(traceImportCount, 1, 'message_processor must import langsmith_trace exactly once');
  assert.equal(diagnosticsImportCount, 1, 'message_processor must import langsmith_diagnostics exactly once');
  assert.match(messageProcessorText, /langsmithTrace\.finalizeTrace\(/, 'message_processor must still finalize through the trace wrapper');
  assert.equal(messageProcessorText.includes('postRun('), false, 'message_processor must not directly persist child runs');
  assert.equal(messageProcessorText.includes('createRun('), false, 'message_processor must not directly create LangSmith runs');
  assert.equal(messageProcessorText.includes('parent_run_id'), false, 'message_processor must not manage LangSmith parent linkage directly');

  assert.match(
    runTestsText,
    /const langsmithChildRunPersistenceGuard = require\('\.\/langsmith_child_run_persistence_guard'\);/,
    'run_tests must import the LS2C-B guard'
  );
  assert.match(
    runTestsText,
    /await langsmithChildRunPersistenceGuard\.run\(\);/,
    'run_tests must execute the LS2C-B guard'
  );

  for (const filePath of D1_ABSENT_FILES) {
    assert.equal(fs.existsSync(filePath), false, `D1 file must remain absent: ${path.relative(PROJECT_ROOT, filePath)}`);
  }
}

function assertSanitizerStillDropsForbiddenFields() {
  const sanitized = langsmithDiagnostics.sanitizeDiagnosticFields({
    status: 'RECORDED',
    routeIntent: 'Meal_Log',
    decisionOwner: 'legacy_router',
    activePending: true,
    count: 2.4,
    durationMs: 17.8,
    sourceRef: 'wamid.TEST.LS2C.001',
    rawText: 'ham mesaj',
    transcript: 'ham transcript',
    providerPayload: { raw: true },
    waId: '12025550115',
    token: 'secret',
    prompt: 'forbidden'
  });

  assert.equal(sanitized.status, 'recorded');
  assert.equal(sanitized.routeIntent, 'meal_log');
  assert.equal(sanitized.decisionOwner, 'legacy_router');
  assert.equal(sanitized.activePending, true);
  assert.equal(sanitized.count, 2);
  assert.equal(sanitized.durationMs, 18);
  assert.match(sanitized.sourceRef, /^sourceref_[a-f0-9]{16}$/);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'rawText'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'transcript'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'providerPayload'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, 'waId'), false);
}

async function assertChildPersistenceWithFakeClient() {
  const capturedRuns = [];
  await withEnvVars({
    VERA_LANGSMITH_TRACE_MODE: 'trace_only',
    VERA_LANGSMITH_TRACE_SAMPLE_RATE: '1',
    VERA_LANGSMITH_DIAGNOSTICS: '1',
    LANGSMITH_ENABLED: null
  }, async () => {
    const session = langsmithTrace.createMessageTraceSession({
      langsmithClient: createMockClient(capturedRuns),
      provider: 'whatsapp',
      providerUserId: '12025550115',
      userId: 'default',
      messageType: 'text',
      originalMessageType: 'text',
      effectiveSemanticMessageType: 'text',
      nowIso: '2026-05-20T13:00:00.000Z',
      sourceMessageId: 'wamid.TEST.LS2C.001',
      textLength: 9
    });

    assert.equal(session.enabled, true, 'trace session must activate in trace_only mode');

    const eventRecorded = langsmithDiagnostics.recordDiagnosticEvent(
      'inbound_message_received',
      {
        status: 'received',
        messageType: 'text',
        textLength: 9,
        sourceRef: 'wamid.TEST.LS2C.001',
        rawText: 'ham mesaj'
      },
      { traceSession: session }
    );
    assert.equal(eventRecorded, true, 'diagnostic event must create a child span when enabled');

    const spanValue = await langsmithDiagnostics.withDiagnosticSpan(
      'legacy_route_resolution',
      {
        status: 'attempt',
        routeIntent: 'meal_log',
        decisionOwner: 'legacy_router',
        rawText: 'ham mesaj'
      },
      async () => 'ok',
      {
        traceSession: session,
        resolveOutputFields: result => ({
          status: result,
          routeIntent: 'meal_log',
          count: 1
        })
      }
    );
    assert.equal(spanValue, 'ok');

    const result = await langsmithTrace.finalizeTrace(session, {
      routeIntent: 'meal_log',
      replyKind: 'legacy_response_builder',
      writeAttempted: false
    }, { awaitFlush: true });

    assert.equal(result.ok, true);
    assert.equal(result.traced, true);
  });

  assert.equal(capturedRuns.length, 3, 'finalization must persist one root run plus two child runs');

  const rootRuns = capturedRuns.filter(run => run && run.parent_run_id == null);
  const childRuns = collectNonRootRuns(capturedRuns);
  assert.equal(rootRuns.length, 1, 'exactly one root LangSmith run must be created');
  assert.equal(childRuns.length, 2, 'diagnostic child spans must be persisted as non-root runs');

  const rootRun = rootRuns[0];
  assert.equal(rootRun.name, 'vera.whatsapp.message');
  assert.deepEqual(rootRun.child_runs, [], 'root payload must not rely on nested child attachment-only persistence');

  const childNames = childRuns.map(run => run.name).sort();
  assert.deepEqual(childNames, ['inbound_message_received', 'legacy_route_resolution']);
  for (const childRun of childRuns) {
    assert.ok(childRun.parent_run_id, 'child run must carry parent_run_id');
    assert.equal(childRun.parent_run_id, rootRun.id, 'child parent_run_id must match root id');
    assert.equal(childRun.trace_id, rootRun.trace_id, 'child trace_id must match root trace_id');
  }

  const serialized = JSON.stringify(capturedRuns);
  assertNoSensitiveValues(serialized);
}

async function assertDefaultOffNoChildPersistence() {
  const diagnosticsOffRuns = [];
  await withEnvVars({
    VERA_LANGSMITH_TRACE_MODE: 'trace_only',
    VERA_LANGSMITH_TRACE_SAMPLE_RATE: '1',
    VERA_LANGSMITH_DIAGNOSTICS: null,
    LANGSMITH_ENABLED: null
  }, async () => {
    const session = langsmithTrace.createMessageTraceSession({
      langsmithClient: createMockClient(diagnosticsOffRuns),
      provider: 'whatsapp',
      providerUserId: '12025550115',
      userId: 'default',
      messageType: 'text',
      originalMessageType: 'text',
      effectiveSemanticMessageType: 'text',
      nowIso: '2026-05-20T13:05:00.000Z',
      sourceMessageId: 'wamid.TEST.LS2C.002',
      textLength: 5
    });

    assert.equal(
      langsmithDiagnostics.recordDiagnosticEvent(
        'inbound_message_received',
        { status: 'received', messageType: 'text' },
        { traceSession: session }
      ),
      false,
      'diagnostic child persistence must stay off without an explicit diagnostics gate'
    );

    await langsmithTrace.finalizeTrace(session, {
      routeIntent: 'fallback',
      replyKind: 'fallback'
    }, { awaitFlush: true });
  });

  assert.equal(diagnosticsOffRuns.length, 1, 'diagnostics-off trace mode must only persist the root run');
  assert.equal(collectNonRootRuns(diagnosticsOffRuns).length, 0, 'diagnostics-off mode must not create child persistence calls');

  const traceOffRuns = [];
  await withEnvVars({
    VERA_LANGSMITH_TRACE_MODE: 'off',
    VERA_LANGSMITH_TRACE_SAMPLE_RATE: '1',
    VERA_LANGSMITH_DIAGNOSTICS: '1',
    LANGSMITH_ENABLED: null
  }, async () => {
    const session = langsmithTrace.createMessageTraceSession({
      langsmithClient: createMockClient(traceOffRuns),
      provider: 'whatsapp',
      providerUserId: '12025550115',
      userId: 'default',
      messageType: 'text',
      originalMessageType: 'text',
      effectiveSemanticMessageType: 'text',
      nowIso: '2026-05-20T13:06:00.000Z',
      sourceMessageId: 'wamid.TEST.LS2C.003',
      textLength: 5
    });
    assert.equal(session.enabled, false, 'default-off trace mode must disable tracing');
    await langsmithTrace.finalizeTrace(session, {
      routeIntent: 'fallback'
    }, { awaitFlush: true });
  });

  assert.equal(traceOffRuns.length, 0, 'default-off mode must not issue any LangSmith createRun calls');
}

async function assertChildPersistenceFailureSilent() {
  const capturedRuns = [];
  let childPostRunAttempts = 0;

  await withEnvVars({
    VERA_LANGSMITH_TRACE_MODE: 'trace_only',
    VERA_LANGSMITH_TRACE_SAMPLE_RATE: '1',
    VERA_LANGSMITH_DIAGNOSTICS: '1',
    LANGSMITH_ENABLED: null
  }, async () => {
    const session = langsmithTrace.createMessageTraceSession({
      langsmithClient: createMockClient(capturedRuns, {
        failWhen(payload) {
          return payload && payload.parent_run_id != null;
        }
      }),
      provider: 'whatsapp',
      providerUserId: '12025550115',
      userId: 'default',
      messageType: 'text',
      originalMessageType: 'text',
      effectiveSemanticMessageType: 'text',
      nowIso: '2026-05-20T13:10:00.000Z',
      sourceMessageId: 'wamid.TEST.LS2C.004',
      textLength: 5
    });

    assert.equal(
      langsmithDiagnostics.recordDiagnosticEvent(
        'owner_failure_summary',
        { status: 'blocked', failureStatus: 'hold', blockedReason: 'guard_test' },
        { traceSession: session }
      ),
      true
    );

    const childRuns = Array.isArray(session.run && session.run.child_runs)
      ? session.run.child_runs
      : [];
    assert.equal(childRuns.length, 1, 'guard setup must create one child run before finalization');
    assert.equal(typeof childRuns[0].postRun, 'function', 'child run must expose postRun lifecycle persistence');
    childRuns[0].postRun = async () => {
      childPostRunAttempts += 1;
      throw new Error('forced_child_postrun_failure');
    };

    const result = await langsmithTrace.finalizeTrace(session, {
      fallbackReason: 'guard_test',
      replyKind: 'fallback'
    }, { awaitFlush: true });

    assert.equal(result.ok, true, 'child persistence failure must not fail the caller once the root run is created');
    assert.equal(result.traced, true);
  });

  assert.equal(capturedRuns.length, 1, 'child persistence failure must not duplicate the root run');
  assert.equal(capturedRuns[0].parent_run_id == null, true, 'remaining successful submission must be the root run');
  assert.equal(childPostRunAttempts, 1, 'child postRun failure should stay internal to LangSmith lifecycle handling');
}

async function assertExistingGuardsAndNoProjectMutation() {
  const trackedProjectDirs = ['auth', 'users', 'runtime'];
  const beforeDirs = {};
  for (const relPath of trackedProjectDirs) {
    beforeDirs[relPath] = directoryMetadataMap(path.join(PROJECT_ROOT, relPath));
  }
  const beforePackageJson = fileSignature(PACKAGE_JSON_PATH);
  const beforePackageLock = fileSignature(PACKAGE_LOCK_PATH);
  const envMeta = mockRuntimeBoundary.PROTECTED_ENV_METADATA;
  const beforeEnvStat = fs.statSync(envMeta.path);

  await langsmithDiagnosticSpanGuard.run();
  tcoreB1NoopGuard.run();
  tcoreB2ContractReconciliationGuard.run();
  tcoreC1ShadowHookGuard.run();
  tcoreC2ReplayHarnessGuard.run();

  const afterDirs = {};
  for (const relPath of trackedProjectDirs) {
    afterDirs[relPath] = directoryMetadataMap(path.join(PROJECT_ROOT, relPath));
  }
  const afterPackageJson = fileSignature(PACKAGE_JSON_PATH);
  const afterPackageLock = fileSignature(PACKAGE_LOCK_PATH);
  const afterEnvStat = fs.statSync(envMeta.path);

  assert.deepEqual(afterDirs, beforeDirs, 'child-run persistence guard must not mutate project auth/users/runtime state');
  assert.equal(afterPackageJson, beforePackageJson, 'guard execution must not mutate package.json');
  assert.equal(afterPackageLock, beforePackageLock, 'guard execution must not mutate package-lock.json');
  assert.equal(afterEnvStat.uid, beforeEnvStat.uid);
  assert.equal(afterEnvStat.gid, beforeEnvStat.gid);
  assert.equal(afterEnvStat.mode & 0o777, beforeEnvStat.mode & 0o777);
  assert.equal(afterEnvStat.size, beforeEnvStat.size);
  assert.equal(afterEnvStat.mtimeMs, beforeEnvStat.mtimeMs);
}

async function runGuardChecks() {
  assertSourceContracts();
  assertSanitizerStillDropsForbiddenFields();
  await assertChildPersistenceWithFakeClient();
  await assertDefaultOffNoChildPersistence();
  await assertChildPersistenceFailureSilent();
  await assertExistingGuardsAndNoProjectMutation();
  return {
    ok: true,
    guard: 'langsmith_child_run_persistence_guard',
    checkedFiles: [
      'src/observability/langsmith_trace.js',
      'src/observability/langsmith_diagnostics.js',
      'src/core/message_processor.js',
      'scripts/langsmith_child_run_persistence_guard.js',
      'scripts/run_tests.js'
    ]
  };
}

function run() {
  const taskPromise = guardRunQueue.then(() => runGuardChecks(), () => runGuardChecks());
  guardRunQueue = taskPromise.catch(() => {});
  return taskPromise;
}

if (require.main === module) {
  run().then(result => {
    console.log('LANGSMITH_CHILD_RUN_PERSISTENCE_GUARD_OK');
    console.log(JSON.stringify(result, null, 2));
  }).catch(err => {
    console.error('[langsmith-child-run-persistence-guard] FAIL');
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  run
};
