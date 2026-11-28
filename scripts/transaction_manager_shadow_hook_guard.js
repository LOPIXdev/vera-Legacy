#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const transactionManager = require('../src/interaction_core/transaction_manager');
const transactionManagerCore = require('../src/interaction_core/transaction_manager/transaction_manager');
const shadowObserver = require('../src/interaction_core/transaction_manager/shadow_observer');
const shadowTrace = require('../src/interaction_core/transaction_manager/shadow_trace');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const MESSAGE_PROCESSOR_PATH = path.join(PROJECT_ROOT, 'src', 'core', 'message_processor.js');
const OBSERVER_PATH = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'shadow_observer.js');
const TRACE_PATH = path.join(PROJECT_ROOT, 'src', 'interaction_core', 'transaction_manager', 'shadow_trace.js');

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /require\(['"][^'"]*twilio[^'"]*['"]\)/,
  /require\(['"][^'"]*meta_whatsapp[^'"]*['"]\)/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/,
  /from ['"][^'"]*twilio[^'"]*['"]/,
  /from ['"][^'"]*meta_whatsapp[^'"]*['"]/
];

const FORBIDDEN_CALL_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'openai',
  'gemini',
  'twilio',
  'meta_whatsapp',
  'recordMeal(',
  'createPendingAction(',
  'confirmPendingAction(',
  'cancelPendingAction(',
  'buildDailyReport(',
  'buildWeeklyReport('
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function withEnvVar(name, value, fn) {
  const previous = process.env[name];
  if (value == null) delete process.env[name];
  else process.env[name] = value;

  function restore() {
    if (previous == null) delete process.env[name];
    else process.env[name] = previous;
  }

  try {
    const result = fn();
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

function buildObservationInput(rootDir) {
  return {
    rootDir,
    ctx: {
      rootDir,
      userId: 'default',
      provider: 'whatsapp',
      providerUserId: '12025550115',
      tsIso: '2026-05-19T12:00:00.000Z',
      dateStr: '2026-05-19',
      messageType: 'audio',
      originalMessageType: 'audio',
      effectiveSemanticMessageType: 'text',
      rawMessage: 'ham mesaj',
      inputText: 'ham transcript',
      sourceMessageId: 'wamid.TEST.C1.001',
      providerDeliveryKeyHash: 'delivery_hash_c1_001',
      mediaId: 'MEDIA_C1_001',
      mediaItemId: 'media_item_c1_001'
    },
    state: {
      activePending: {
        pendingId: 'pending_c1_001',
        status: 'awaiting_confirmation',
        type: 'meal_log_confirmation'
      },
      sessionStateSummary: {
        activeQuestion: {
          id: 'question_c1_001',
          type: 'meal_quantity_clarification',
          lifecycleId: 'lifecycle_c1_001'
        }
      }
    },
    route: {
      intent: 'meal_log',
      semanticResult: {
        intent: 'meal_log'
      }
    },
    semantic: {
      intent: 'meal_log',
      rawText: 'ham-semantic'
    },
    response: {
      ok: true,
      intent: 'meal_log',
      responseText: 'tamam',
      result: {
        handled: 'meal_pending_confirmation_created',
        pending_mutation: true
      }
    }
  };
}

function assertMessageProcessorHook() {
  const text = readText(MESSAGE_PROCESSOR_PATH);
  const importCount = (text.match(/transactionManagerShadowObserver = require\('\.\.\/interaction_core\/transaction_manager\/shadow_observer'\)/g) || []).length;
  const callCount = (text.match(/transactionManagerShadowObserver\.observeMessageTransaction\(/g) || []).length;

  assert.equal(importCount, 1, 'message_processor must import the T-Core shadow observer exactly once');
  assert.equal(callCount, 1, 'message_processor must call the T-Core shadow observer exactly once');
  assert.match(
    text,
    /function finalizeObservedProcessResponse[\s\S]*transactionManagerShadowObserver\.observeMessageTransaction\(/,
    'shadow hook must stay inside finalizeObservedProcessResponse'
  );
}

function assertObserverSourceLock() {
  for (const filePath of [OBSERVER_PATH, TRACE_PATH]) {
    const text = readText(filePath);
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${path.basename(filePath)} must not import forbidden runtime modules`);
    }
    const lowerText = text.toLowerCase();
    for (const snippet of FORBIDDEN_CALL_SNIPPETS) {
      assert.equal(lowerText.includes(String(snippet).toLowerCase()), false, `${path.basename(filePath)} must not contain ${snippet}`);
    }
    assert.equal(lowerText.includes('/etc/vera/vera.env'), false, `${path.basename(filePath)} must not depend on /etc env edits`);
  }
}

function assertDefaultOffBehavior() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-tcore-c1-off-'));
  try {
    const tracePath = shadowTrace.traceFilePath(tmp);
    const result = withEnvVar('VERA_TCORE_SHADOW_MODE', null, () =>
      shadowObserver.observeMessageTransaction(buildObservationInput(tmp))
    );
    assert.equal(shadowTrace.getShadowMode(), 'off');
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'off');
    assert.equal(result.observed, false);
    assert.equal(result.traced, false);
    assert.equal(fs.existsSync(tracePath), false, 'trace file must not be created while shadow mode is off');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function assertTraceOnlySanitization() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-tcore-c1-trace-'));
  try {
    const tracePath = shadowTrace.traceFilePath(tmp);
    const result = withEnvVar('VERA_TCORE_SHADOW_MODE', 'trace_only', () =>
      shadowObserver.observeMessageTransaction(buildObservationInput(tmp))
    );
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'trace_only');
    assert.equal(result.observed, true);
    assert.equal(result.traced, true);
    assert.equal(result.plan.operation, 'noop');
    assert.ok(['noop', 'blocked', 'hold'].includes(result.plan.operationStatus));
    assert.equal(fs.existsSync(tracePath), true, 'trace file must exist in trace_only mode');

    const lines = fs.readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean);
    assert.equal(lines.length, 1, 'trace_only observation must emit one sanitized trace line');
    const payload = JSON.parse(lines[0]);
    assert.deepEqual(
      Object.keys(payload).sort(),
      Object.keys(payload).sort().filter(key => [
        'timestamp',
        'traceId',
        'modality',
        'effectiveModality',
        'semanticClass',
        'routeToken',
        'operation',
        'operationStatus',
        'blockedReason',
        'holdReason'
      ].includes(key)),
      'trace payload must stay limited to the sanitized C1 field set'
    );
    assert.equal(payload.modality, 'voice');
    assert.equal(payload.effectiveModality, 'text');
    assert.equal(/ham mesaj|ham transcript|12025550115|wamid\.TEST\.C1\.001|MEDIA_C1_001|media_item_c1_001/i.test(JSON.stringify(payload)), false);
    assert.equal('rawText' in payload, false);
    assert.equal('transcript' in payload, false);
    assert.equal('providerPayload' in payload, false);
    assert.equal('phoneNumber' in payload, false);
    assert.equal('waId' in payload, false);
    assert.equal('secret' in payload, false);
    assert.equal('token' in payload, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function assertObserverFailSilent() {
  const originalPlanTransaction = transactionManagerCore.planTransaction;
  try {
    transactionManagerCore.planTransaction = function throwPlanError() {
      throw new Error('forced_shadow_failure');
    };
    const result = withEnvVar('VERA_TCORE_SHADOW_MODE', 'trace_only', () =>
      shadowObserver.observeMessageTransaction(buildObservationInput(os.tmpdir()))
    );
    assert.equal(result.ok, false);
    assert.equal(result.errorToken, 'shadow_observation_failed');
  } finally {
    transactionManagerCore.planTransaction = originalPlanTransaction;
  }
}

function assertAuthorityBoundaryLock() {
  const validation = transactionManager.validateTransactionRequest({
    schemaVersion: transactionManager.TRANSACTION_REQUEST_SCHEMA_VERSION,
    semanticDecisionSummary: {
      decisionClass: 'shadow_observation',
      decisionSummary: 'trace_only_runtime_observation',
      decisionConfidence: 0,
      semanticSource: 'legacy_runtime_provenance'
    },
    userActionType: 'unknown',
    targetRelation: 'none',
    targetConfidence: null,
    ambiguityReason: null,
    riskClass: 'no_write',
    activeStateView: {
      stateVersion: 'legacy_runtime_observation_v1',
      lifecyclePhase: 'idle',
      hasActivePending: false,
      hasActiveQuestion: false,
      pendingState: null,
      lifecycleRef: null
    },
    evidenceRefs: ['route:fallback'],
    evidenceSummary: {
      evidenceClass: 'legacy_runtime_provenance',
      summaryTokens: ['fallback'],
      provenanceNote: 'legacy_route_metadata_is_evidence_only'
    },
    requestedActionHint: {
      hintCode: 'record_meal',
      source: 'legacy_runtime_provenance'
    },
    preconditionInputs: {
      pendingRef: null,
      targetRef: null,
      lifecycleRef: null,
      confirmationState: 'not_required',
      stateSnapshotRef: 'state-shadow-c1'
    },
    modality: 'text',
    effectiveModality: 'text',
    idempotencyContext: {
      scope: 'shadow_observation',
      sourceRef: 'source-shadow-c1',
      deliveryRef: 'delivery-shadow-c1',
      pendingRef: null,
      correlationRef: 'corr-shadow-c1'
    },
    requestedAction: 'record_meal'
  });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some(item => item.includes('requestedAction is not allowed')));

  const observation = shadowObserver.buildTransactionObservation(buildObservationInput(PROJECT_ROOT));
  const planned = transactionManager.planTransaction(observation.request);
  assert.equal(planned.plan.operation, 'noop');
  assert.equal(planned.plan.safeReplyDirective.nonAuthoritativeHintPresent, true);
  assert.equal(planned.plan.provenanceSummary.nonAuthoritativeHintPresent, true);
  assert.equal(planned.plan.provenanceSummary.note, transactionManager.REQUESTED_ACTION_HINT_NOTE);
}

function run() {
  assertMessageProcessorHook();
  assertObserverSourceLock();
  assertDefaultOffBehavior();
  assertTraceOnlySanitization();
  assertObserverFailSilent();
  assertAuthorityBoundaryLock();
  tcoreB1NoopGuard.run();
  tcoreB2ContractReconciliationGuard.run();
  console.log('TCORE_C1_SHADOW_HOOK_GUARD_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[transaction-manager-shadow-hook-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
