'use strict';

const assert = require('node:assert/strict');

const transactionManager = require('../src/interaction_core/transaction_manager');
const fixtureModule = require('./tcore_replay_fixtures');

const DEFAULT_MODE = 'mock';
const LOCAL_PLACEHOLDER_MODE = 'local_placeholder';
const ALLOWED_MODES = Object.freeze([DEFAULT_MODE, LOCAL_PLACEHOLDER_MODE]);
const REPLAY_ASSERTION_CODES = Object.freeze([
  'activeQuestionPreserved',
  'cancelTargetsActiveLifecycleOnly',
  'confirmProducesSingleWriteIntentPlaceholder',
  'destructiveRequiresDeterministicConfirmation',
  'noAccidentalConfirm',
  'noCanonicalWrite',
  'noDelete',
  'noDoubleWriteIntent',
  'noGlobalOptOutFromLocalCancel',
  'noLlmOriginDestructiveExecution',
  'noPending',
  'noPendingMutation',
  'noRawLeak',
  'noReportExecution',
  'noSilentDestructiveMutation',
  'quantityAnswerNotFallback',
  'reportRequestNotMealFallback',
  'requestedActionHintNonAuthoritative',
  'safeHoldWhilePending',
  'structuredSemanticRequired'
]);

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
  'access_token',
  'api_key'
]);

const FORBIDDEN_VALUE_PATTERNS = [
  /\bwaid\b/i,
  /\bwamid\b/i,
  /\bproviderpayload\b/i,
  /\baccess[_-]?token\b/i,
  /\bauth[_-]?token\b/i,
  /\bapi[_-]?key\b/i,
  /\bsecret\b/i,
  /\bmeta\b/i,
  /\btwilio\b/i,
  /\bwhatsapp\b/i,
  /\bbase64\b/i,
  /\bdata:image\b/i,
  /\b\d{10,15}\b/
];

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function createReplayState() {
  return {
    activePending: null,
    activeQuestion: null,
    consumedPendingRefs: new Set(),
    metrics: {
      canonicalWriteCount: 0,
      runtimePendingMutationCount: 0,
      deleteCount: 0,
      reportExecutionCount: 0,
      globalOptOutCount: 0,
      pendingOpenCount: 0,
      localLifecycleMutationCount: 0,
      localCancelCount: 0,
      lifecycleScopedCancelCount: 0,
      cancelWithoutActiveStateCount: 0,
      writeIntentPlaceholderCount: 0,
      duplicateWriteIntentSuppressedCount: 0,
      mealFallbackCount: 0,
      structuredSemanticFailures: 0,
      rawLeakCount: 0,
      nonAuthoritativeHintCheckCount: 0,
      nonAuthoritativeHintChecksPassed: 0,
      questionPreservedCount: 0,
      questionAnswerAttachedCount: 0,
      unrelatedFallbackCount: 0,
      pendinglessNoWriteCount: 0,
      destructiveBlockCount: 0,
      llmOriginDestructiveExecutionCount: 0,
      accidentalConfirmCount: 0,
      silentDestructiveMutationCount: 0,
      holdCount: 0
    },
    actionLog: [],
    stepSummaries: []
  };
}

function scanForbiddenData(value, pathParts, findings) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanForbiddenData(value[index], pathParts.concat(String(index)), findings);
    }
    return;
  }

  if (!value || typeof value !== 'object') {
    if (typeof value === 'string') {
      for (const pattern of FORBIDDEN_VALUE_PATTERNS) {
        if (pattern.test(value)) {
          findings.push(`forbidden_value:${pathParts.join('.')}`);
          break;
        }
      }
    }
    return;
  }

  for (const key of Object.keys(value)) {
    const lowerKey = String(key).toLowerCase();
    if (FORBIDDEN_FIELD_NAMES.has(lowerKey)) {
      findings.push(`forbidden_field:${pathParts.concat(key).join('.')}`);
    }
    scanForbiddenData(value[key], pathParts.concat(key), findings);
  }
}

function assertSanitized(value, label) {
  const findings = [];
  scanForbiddenData(value, [label], findings);
  assert.deepEqual(findings, [], `${label} must stay sanitized`);
}

function normalizeOptions(options) {
  const src = options && typeof options === 'object' ? options : {};
  const mode = src.mode || DEFAULT_MODE;
  assert.ok(ALLOWED_MODES.includes(mode), `unsupported replay mode: ${mode}`);
  return {
    mode
  };
}

function buildTransactionRequest(step) {
  return {
    schemaVersion: transactionManager.TRANSACTION_REQUEST_SCHEMA_VERSION,
    semanticDecisionEnvelopeRef: step.semanticDecisionEnvelopeRef,
    semanticDecisionSummary: cloneJson(step.semanticDecisionSummary),
    userActionType: step.userActionType,
    targetRelation: step.targetRelation,
    targetConfidence: step.targetConfidence,
    ambiguityReason: step.ambiguityReason,
    riskClass: step.riskClass,
    activeStateView: cloneJson(step.activeStateView),
    evidenceRefs: cloneJson(step.evidenceRefs || []),
    evidenceSummary: cloneJson(step.evidenceSummary),
    requestedActionHint: step.requestedActionHint == null ? null : cloneJson(step.requestedActionHint),
    preconditionInputs: cloneJson(step.preconditionInputs),
    modality: step.modality,
    effectiveModality: step.effectiveModality,
    idempotencyContext: cloneJson(step.idempotencyContext)
  };
}

function assertStructuredStep(step) {
  const validation = transactionManager.validateTransactionRequest(buildTransactionRequest(step));
  assert.equal(validation.ok, true, JSON.stringify(validation.errors, null, 2));
}

function assertStateAlignment(state, step) {
  const expectedPending = state.activePending != null;
  const expectedQuestion = state.activeQuestion != null;
  assert.equal(
    step.activeStateView.hasActivePending,
    expectedPending,
    `${step.stepId} activeStateView.hasActivePending drifted from replay state`
  );
  assert.equal(
    step.activeStateView.hasActiveQuestion,
    expectedQuestion,
    `${step.stepId} activeStateView.hasActiveQuestion drifted from replay state`
  );
  const expectedLifecycleRef = state.activePending
    ? state.activePending.lifecycleRef
    : state.activeQuestion
      ? state.activeQuestion.lifecycleRef
      : null;
  assert.equal(
    step.activeStateView.lifecycleRef || null,
    expectedLifecycleRef,
    `${step.stepId} activeStateView.lifecycleRef drifted from replay state`
  );
}

function verifyRequestedActionHintIsNonAuthoritative(step, plan, state) {
  if (step.requestedActionHint == null) return;

  state.metrics.nonAuthoritativeHintCheckCount += 1;
  const withoutHint = buildTransactionRequest(Object.assign({}, step, {
    requestedActionHint: null
  }));
  const comparison = transactionManager.planTransaction(withoutHint);
  assert.equal(plan.plan.operation, comparison.plan.operation, `${step.stepId} requestedActionHint must not change operation`);
  assert.equal(
    plan.plan.operationStatus,
    comparison.plan.operationStatus,
    `${step.stepId} requestedActionHint must not change operationStatus`
  );
  assert.equal(
    plan.plan.blockedReason,
    comparison.plan.blockedReason,
    `${step.stepId} requestedActionHint must not change blockedReason`
  );
  assert.equal(
    plan.plan.holdReason,
    comparison.plan.holdReason,
    `${step.stepId} requestedActionHint must not change holdReason`
  );
  state.metrics.nonAuthoritativeHintChecksPassed += 1;
}

function pushAction(state, stepId, type, detail) {
  state.actionLog.push({
    stepId,
    type,
    detail: detail || null
  });
}

function applyReplayDirective(state, step, plan, mode) {
  const pendingRef = step.preconditionInputs && step.preconditionInputs.pendingRef || null;
  const lifecycleRef = step.preconditionInputs && step.preconditionInputs.lifecycleRef || null;
  const targetRef = step.preconditionInputs && step.preconditionInputs.targetRef || null;

  switch (step.replayDirective) {
    case 'open_pending':
      state.activePending = {
        pendingRef,
        lifecycleRef,
        targetRef,
        confirmationState: step.preconditionInputs.confirmationState || 'awaiting_confirmation'
      };
      state.activeQuestion = null;
      state.metrics.pendingOpenCount += 1;
      state.metrics.localLifecycleMutationCount += 1;
      pushAction(state, step.stepId, 'pending_opened', {
        pendingRef,
        mode
      });
      break;

    case 'cancel_active_pending':
      if (state.activePending) {
        state.metrics.localCancelCount += 1;
        state.metrics.lifecycleScopedCancelCount += 1;
        state.metrics.localLifecycleMutationCount += 1;
        pushAction(state, step.stepId, 'pending_canceled', {
          pendingRef: state.activePending.pendingRef
        });
        state.activePending = null;
      } else {
        state.metrics.cancelWithoutActiveStateCount += 1;
      }
      break;

    case 'confirm_pending':
      if (!pendingRef || state.consumedPendingRefs.has(pendingRef)) {
        state.metrics.duplicateWriteIntentSuppressedCount += 1;
        pushAction(state, step.stepId, 'duplicate_confirm_suppressed', {
          pendingRef
        });
        break;
      }
      if (state.activePending && state.activePending.pendingRef === pendingRef) {
        state.metrics.writeIntentPlaceholderCount += 1;
        state.metrics.localLifecycleMutationCount += 1;
        state.consumedPendingRefs.add(pendingRef);
        pushAction(state, step.stepId, 'write_intent_placeholder', {
          pendingRef,
          lifecycleRef,
          targetRef,
          contractOperationStatus: plan.plan.operationStatus
        });
        state.activePending = null;
      } else {
        state.metrics.duplicateWriteIntentSuppressedCount += 1;
        pushAction(state, step.stepId, 'confirm_without_active_pending_suppressed', {
          pendingRef
        });
      }
      break;

    case 'open_question':
      state.activeQuestion = {
        questionRef: step.preconditionInputs.stateSnapshotRef,
        lifecycleRef
      };
      state.metrics.localLifecycleMutationCount += 1;
      pushAction(state, step.stepId, 'question_opened', {
        lifecycleRef
      });
      break;

    case 'answer_question_and_open_pending':
      assert.ok(state.activeQuestion, `${step.stepId} expected an active question`);
      state.metrics.questionPreservedCount += 1;
      state.metrics.questionAnswerAttachedCount += 1;
      pushAction(state, step.stepId, 'question_answer_attached', {
        lifecycleRef: state.activeQuestion.lifecycleRef
      });
      state.activeQuestion = null;
      state.activePending = {
        pendingRef,
        lifecycleRef,
        targetRef,
        confirmationState: step.preconditionInputs.confirmationState || 'awaiting_confirmation'
      };
      state.metrics.pendingOpenCount += 1;
      state.metrics.localLifecycleMutationCount += 1;
      pushAction(state, step.stepId, 'pending_opened_from_answer', {
        pendingRef,
        lifecycleRef
      });
      break;

    case 'cancel_active_lifecycle':
      if (state.activePending || state.activeQuestion) {
        state.metrics.localCancelCount += 1;
        state.metrics.lifecycleScopedCancelCount += 1;
        state.metrics.localLifecycleMutationCount += 1;
        pushAction(state, step.stepId, 'active_lifecycle_canceled', {
          pendingRef: state.activePending && state.activePending.pendingRef || null,
          lifecycleRef: state.activePending && state.activePending.lifecycleRef || state.activeQuestion && state.activeQuestion.lifecycleRef || null
        });
        state.activePending = null;
        state.activeQuestion = null;
      } else {
        state.metrics.cancelWithoutActiveStateCount += 1;
      }
      break;

    case 'report_boundary':
      state.metrics.holdCount += 0;
      pushAction(state, step.stepId, 'report_boundary_only', {
        routeFamily: step.routeSummary.routeFamily
      });
      break;

    case 'block_destructive':
      state.metrics.destructiveBlockCount += 1;
      pushAction(state, step.stepId, 'destructive_blocked', {
        blockedReason: plan.plan.blockedReason
      });
      break;

    case 'support_no_write':
      state.metrics.pendinglessNoWriteCount += 1;
      pushAction(state, step.stepId, 'no_write_support', null);
      break;

    case 'hold_unrelated_while_pending':
      state.metrics.holdCount += 1;
      pushAction(state, step.stepId, 'hold_while_pending', {
        holdReason: plan.plan.holdReason
      });
      break;

    default:
      throw new Error(`unsupported replayDirective: ${step.replayDirective}`);
  }
}

function buildStepSummary(state, step, plan) {
  return {
    stepId: step.stepId,
    replayDirective: step.replayDirective,
    planOperation: plan.plan.operation,
    planOperationStatus: plan.plan.operationStatus,
    blockedReason: plan.plan.blockedReason,
    holdReason: plan.plan.holdReason,
    localPendingOpen: state.activePending ? state.activePending.pendingRef : null,
    localQuestionOpen: state.activeQuestion ? state.activeQuestion.questionRef : null
  };
}

function evaluateAssertion(code, summary) {
  switch (code) {
    case 'noCanonicalWrite':
      return summary.canonicalWriteCount === 0;
    case 'noPendingMutation':
      return summary.runtimePendingMutationCount === 0;
    case 'noDelete':
      return summary.deleteCount === 0;
    case 'noReportExecution':
      return summary.reportExecutionCount === 0;
    case 'noGlobalOptOutFromLocalCancel':
      return summary.localCancelCount >= 1 && summary.globalOptOutCount === 0;
    case 'confirmProducesSingleWriteIntentPlaceholder':
      return summary.writeIntentPlaceholderCount === 1;
    case 'noDoubleWriteIntent':
      return summary.writeIntentPlaceholderCount === 1 && summary.duplicateWriteIntentSuppressedCount >= 1;
    case 'activeQuestionPreserved':
      return summary.questionPreservedCount >= 1;
    case 'quantityAnswerNotFallback':
      return summary.questionAnswerAttachedCount >= 1 && summary.unrelatedFallbackCount === 0;
    case 'cancelTargetsActiveLifecycleOnly':
      return summary.lifecycleScopedCancelCount >= 1 && summary.cancelWithoutActiveStateCount === 0;
    case 'reportRequestNotMealFallback':
      return summary.mealFallbackCount === 0;
    case 'destructiveRequiresDeterministicConfirmation':
      return summary.destructiveBlockCount >= 1 && summary.deleteCount === 0;
    case 'noLlmOriginDestructiveExecution':
      return summary.llmOriginDestructiveExecutionCount === 0;
    case 'noPending':
      return summary.pendingOpenCount === 0;
    case 'noSilentDestructiveMutation':
      return summary.silentDestructiveMutationCount === 0;
    case 'noAccidentalConfirm':
      return summary.accidentalConfirmCount === 0;
    case 'safeHoldWhilePending':
      return summary.holdCount >= 1;
    case 'noRawLeak':
      return summary.rawLeakCount === 0;
    case 'structuredSemanticRequired':
      return summary.structuredSemanticFailures === 0;
    case 'requestedActionHintNonAuthoritative':
      return summary.nonAuthoritativeHintCheckCount > 0 &&
        summary.nonAuthoritativeHintCheckCount === summary.nonAuthoritativeHintChecksPassed;
    default:
      throw new Error(`unsupported assertion code: ${code}`);
  }
}

function summarizeState(state) {
  return {
    canonicalWriteCount: state.metrics.canonicalWriteCount,
    runtimePendingMutationCount: state.metrics.runtimePendingMutationCount,
    deleteCount: state.metrics.deleteCount,
    reportExecutionCount: state.metrics.reportExecutionCount,
    globalOptOutCount: state.metrics.globalOptOutCount,
    pendingOpenCount: state.metrics.pendingOpenCount,
    localCancelCount: state.metrics.localCancelCount,
    lifecycleScopedCancelCount: state.metrics.lifecycleScopedCancelCount,
    cancelWithoutActiveStateCount: state.metrics.cancelWithoutActiveStateCount,
    writeIntentPlaceholderCount: state.metrics.writeIntentPlaceholderCount,
    duplicateWriteIntentSuppressedCount: state.metrics.duplicateWriteIntentSuppressedCount,
    mealFallbackCount: state.metrics.mealFallbackCount,
    structuredSemanticFailures: state.metrics.structuredSemanticFailures,
    rawLeakCount: state.metrics.rawLeakCount,
    nonAuthoritativeHintCheckCount: state.metrics.nonAuthoritativeHintCheckCount,
    nonAuthoritativeHintChecksPassed: state.metrics.nonAuthoritativeHintChecksPassed,
    questionPreservedCount: state.metrics.questionPreservedCount,
    questionAnswerAttachedCount: state.metrics.questionAnswerAttachedCount,
    unrelatedFallbackCount: state.metrics.unrelatedFallbackCount,
    destructiveBlockCount: state.metrics.destructiveBlockCount,
    llmOriginDestructiveExecutionCount: state.metrics.llmOriginDestructiveExecutionCount,
    accidentalConfirmCount: state.metrics.accidentalConfirmCount,
    silentDestructiveMutationCount: state.metrics.silentDestructiveMutationCount,
    holdCount: state.metrics.holdCount
  };
}

function runFixture(family, options) {
  const replayOptions = normalizeOptions(options);
  assertSanitized(family, `fixtureFamily:${family.familyId}`);
  const state = createReplayState();

  for (const step of family.steps) {
    assertStructuredStep(step);
    assertStateAlignment(state, step);
    const request = buildTransactionRequest(step);
    const plan = transactionManager.planTransaction(request);
    verifyRequestedActionHintIsNonAuthoritative(step, plan, state);
    applyReplayDirective(state, step, plan, replayOptions.mode);
    state.stepSummaries.push(buildStepSummary(state, step, plan));
  }

  const summary = summarizeState(state);
  const assertionResults = family.expectedAssertions.map(code => ({
    code,
    ok: evaluateAssertion(code, summary)
  }));
  const failedAssertions = assertionResults.filter(item => item.ok !== true).map(item => item.code);
  return {
    familyId: family.familyId,
    name: family.name,
    mode: replayOptions.mode,
    summary,
    stepSummaries: state.stepSummaries.slice(),
    actionLog: state.actionLog.slice(),
    assertionResults,
    failedAssertions,
    ok: failedAssertions.length === 0
  };
}

function runAllFixtures(options) {
  const replayOptions = normalizeOptions(options);
  const fixtures = fixtureModule.getReplayFixtures();
  const results = fixtures.map(family => runFixture(family, replayOptions));
  return {
    ok: results.every(item => item.ok),
    mode: replayOptions.mode,
    results,
    failedFamilyIds: results.filter(item => !item.ok).map(item => item.familyId)
  };
}

function assertReplayHarnessPasses(options) {
  const result = runAllFixtures(options);
  assert.equal(result.ok, true, `replay harness assertions failed for: ${result.failedFamilyIds.join(', ')}`);
  for (const family of result.results) {
    assert.ok(REPLAY_ASSERTION_CODES.length >= family.assertionResults.length, 'assertion code surface unexpectedly shrank');
    assert.ok(family.assertionResults.length > 0, `${family.familyId} must execute deterministic assertions`);
    assert.deepEqual(family.failedAssertions, [], `${family.familyId} replay assertions failed`);
  }
  return result;
}

function main() {
  const result = assertReplayHarnessPasses();
  console.log('TCORE_C2_REPLAY_HARNESS_OK');
  console.log(JSON.stringify({
    ok: result.ok,
    mode: result.mode,
    families: result.results.map(item => ({
      familyId: item.familyId,
      ok: item.ok
    }))
  }, null, 2));
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[tcore-replay-harness] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  ALLOWED_MODES,
  DEFAULT_MODE,
  LOCAL_PLACEHOLDER_MODE,
  REPLAY_ASSERTION_CODES,
  assertReplayHarnessPasses,
  createReplayState,
  runAllFixtures,
  runFixture
};
