'use strict';

const contracts = require('./contracts');
const validators = require('./validators');

function uniqueStrings(items) {
  return Array.from(new Set(Array.isArray(items) ? items.filter(Boolean) : []));
}

function buildReasonCodes(rejectedFields) {
  return uniqueStrings(rejectedFields.map(item => String(item).split(':', 1)[0]));
}

function buildDefaultSafeStateSummary(source, provenanceRefs) {
  const src = source && typeof source === 'object' ? source : {};
  const summaryTokens = uniqueStrings((src.summaryTokens || []).concat([
    src.activePendingType,
    src.activeQuestionType,
    src.expectedAnswerType
  ].map(validators.normalizeLooseToken).filter(Boolean)));
  const statusTokens = uniqueStrings((src.statusTokens || []).concat([
    validators.normalizeToken(src.sessionStatus, contracts.SESSION_STATUS_TOKENS, 'unknown')
  ]));
  const openFlagCount = [
    src.activePending,
    src.activeQuestion,
    src.mealWriteOpen,
    src.reportRequestOpen,
    src.destructiveActionOpen,
    src.hasQuestionCorrelation
  ].filter(Boolean).length;

  return {
    pendingRefCount: validators.normalizeCount(
      src.pendingRefCount != null ? src.pendingRefCount : (src.activePendingRef ? 1 : 0)
    ),
    questionRefCount: validators.normalizeCount(
      src.questionRefCount != null ? src.questionRefCount : (src.hasQuestionCorrelation ? 1 : 0)
    ),
    openFlagCount: validators.normalizeCount(
      src.openFlagCount != null ? src.openFlagCount : openFlagCount
    ),
    stateTokenCount: validators.normalizeCount(
      src.stateTokenCount != null ? src.stateTokenCount : uniqueStrings(summaryTokens.concat(statusTokens)).length
    ),
    summaryTokens,
    statusTokens,
    provenanceRefCount: validators.normalizeCount(
      src.provenanceRefCount != null ? src.provenanceRefCount : provenanceRefs.length
    )
  };
}

function buildDefaultSafeMutationSummary(source, preconditionRefs) {
  const src = source && typeof source === 'object' ? source : {};
  const summaryTokens = uniqueStrings((src.summaryTokens || []).concat([
    src.mutationKind,
    src.mutationOwner,
    src.requestedBy,
    src.targetType
  ].map(validators.normalizeLooseToken).filter(Boolean)));
  const riskTokens = uniqueStrings((src.riskTokens || []).concat([
    validators.normalizeToken(src.riskClass, contracts.RISK_CLASS_TOKENS, 'unknown')
  ]));
  const intentFlagCount = [
    src.writeIntent,
    src.destructiveIntent,
    src.reportIntent
  ].filter(Boolean).length;

  return {
    preconditionRefCount: validators.normalizeCount(
      src.preconditionRefCount != null ? src.preconditionRefCount : preconditionRefs.length
    ),
    targetCount: validators.normalizeCount(
      src.targetCount != null ? src.targetCount : (src.targetRef ? 1 : 0)
    ),
    intentFlagCount: validators.normalizeCount(
      src.intentFlagCount != null ? src.intentFlagCount : intentFlagCount
    ),
    mutationTokenCount: validators.normalizeCount(
      src.mutationTokenCount != null ? src.mutationTokenCount : uniqueStrings(summaryTokens.concat(riskTokens)).length
    ),
    summaryTokens,
    riskTokens
  };
}

function createStateSnapshot(input) {
  const sanitizedResult = validators.sanitizeFieldsForMode(input, 'snapshot');
  const src = sanitizedResult.sanitized;
  const provenanceRefs = Array.isArray(src.provenanceRefs) ? src.provenanceRefs.slice() : [];
  const snapshotSeed = validators.stableSortObject({
    createdAt: src.createdAt,
    userRef: src.userRef,
    activePending: validators.normalizeBoolean(src.activePending),
    activePendingType: src.activePendingType || null,
    activePendingRef: src.activePendingRef || null,
    activeQuestion: validators.normalizeBoolean(src.activeQuestion),
    activeQuestionType: src.activeQuestionType || null,
    expectedAnswerType: src.expectedAnswerType || null,
    hasQuestionCorrelation: validators.normalizeBoolean(src.hasQuestionCorrelation),
    lastQuestionClosureReason: src.lastQuestionClosureReason || null,
    pendingCount: validators.normalizeCount(src.pendingCount),
    sessionStatus: validators.normalizeToken(src.sessionStatus, contracts.SESSION_STATUS_TOKENS, 'unknown'),
    mealWriteOpen: validators.normalizeBoolean(src.mealWriteOpen),
    reportRequestOpen: validators.normalizeBoolean(src.reportRequestOpen),
    destructiveActionOpen: validators.normalizeBoolean(src.destructiveActionOpen),
    provenanceRefs
  });

  return {
    schemaVersion: contracts.STATE_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: src.snapshotId || validators.hashRef('snap', snapshotSeed),
    createdAt: typeof src.createdAt === 'string' && src.createdAt ? src.createdAt : null,
    userRef: src.userRef || null,
    activePending: validators.normalizeBoolean(src.activePending),
    activePendingType: src.activePendingType || null,
    activePendingRef: src.activePendingRef || null,
    activeQuestion: validators.normalizeBoolean(src.activeQuestion),
    activeQuestionType: src.activeQuestionType || null,
    expectedAnswerType: src.expectedAnswerType || null,
    hasQuestionCorrelation: validators.normalizeBoolean(src.hasQuestionCorrelation),
    lastQuestionClosureReason: src.lastQuestionClosureReason || null,
    pendingCount: validators.normalizeCount(src.pendingCount),
    sessionStatus: validators.normalizeToken(src.sessionStatus, contracts.SESSION_STATUS_TOKENS, 'unknown'),
    mealWriteOpen: validators.normalizeBoolean(src.mealWriteOpen),
    reportRequestOpen: validators.normalizeBoolean(src.reportRequestOpen),
    destructiveActionOpen: validators.normalizeBoolean(src.destructiveActionOpen),
    safeStateSummary: buildDefaultSafeStateSummary(Object.assign({}, src.safeStateSummary, src), provenanceRefs),
    provenanceRefs,
    diagnosticTraceRef: src.diagnosticTraceRef || null
  };
}

function createMutationIntent(input) {
  const sanitizedResult = validators.sanitizeFieldsForMode(input, 'mutation');
  const src = sanitizedResult.sanitized;
  const preconditionRefs = Array.isArray(src.preconditionRefs) ? src.preconditionRefs.slice() : [];
  const mutationSeed = validators.stableSortObject({
    mutationOwner: src.mutationOwner || null,
    requestedBy: src.requestedBy || null,
    mutationKind: validators.normalizeToken(src.mutationKind, contracts.MUTATION_KIND_TOKENS, 'blocked'),
    targetRef: src.targetRef || null,
    targetType: src.targetType || null,
    riskClass: validators.normalizeToken(src.riskClass, contracts.RISK_CLASS_TOKENS, 'unknown'),
    writeIntent: validators.normalizeBoolean(src.writeIntent),
    destructiveIntent: validators.normalizeBoolean(src.destructiveIntent),
    reportIntent: validators.normalizeBoolean(src.reportIntent),
    preconditionRefs
  });

  return {
    mutationSchemaVersion: contracts.MUTATION_INTENT_SCHEMA_VERSION,
    mutationIntentId: src.mutationIntentId || validators.hashRef('mut', mutationSeed),
    mutationKind: validators.normalizeToken(src.mutationKind, contracts.MUTATION_KIND_TOKENS, 'blocked'),
    mutationOwner: src.mutationOwner || 'placeholder',
    requestedBy: src.requestedBy || 'placeholder',
    targetRef: src.targetRef || null,
    targetType: src.targetType || null,
    idempotencyKey: src.idempotencyKey || validators.hashRef('idem', mutationSeed),
    preconditionRefs,
    riskClass: validators.normalizeToken(src.riskClass, contracts.RISK_CLASS_TOKENS, 'unknown'),
    writeIntent: validators.normalizeBoolean(src.writeIntent),
    destructiveIntent: validators.normalizeBoolean(src.destructiveIntent),
    reportIntent: validators.normalizeBoolean(src.reportIntent),
    safeMutationSummary: buildDefaultSafeMutationSummary(Object.assign({}, src.safeMutationSummary, src), preconditionRefs)
  };
}

function validateStateSnapshot(snapshot) {
  const sanitizedResult = validators.sanitizeFieldsForMode(snapshot, 'snapshot');
  const sanitized = createStateSnapshot(sanitizedResult.sanitized);
  const errors = [];
  if (snapshot && typeof snapshot === 'object'
      && snapshot.schemaVersion != null
      && snapshot.schemaVersion !== contracts.STATE_SNAPSHOT_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${contracts.STATE_SNAPSHOT_SCHEMA_VERSION}`);
  }
  return validators.buildValidationResult(
    sanitized,
    sanitizedResult.rejectedFields.slice(),
    sanitizedResult.warnings.slice(),
    errors
  );
}

function validateMutationIntent(intent) {
  const sanitizedResult = validators.sanitizeFieldsForMode(intent, 'mutation');
  const sanitized = createMutationIntent(sanitizedResult.sanitized);
  const errors = [];
  if (intent && typeof intent === 'object'
      && intent.mutationSchemaVersion != null
      && intent.mutationSchemaVersion !== contracts.MUTATION_INTENT_SCHEMA_VERSION) {
    errors.push(`mutationSchemaVersion must be ${contracts.MUTATION_INTENT_SCHEMA_VERSION}`);
  }
  return validators.buildValidationResult(
    sanitized,
    sanitizedResult.rejectedFields.slice(),
    sanitizedResult.warnings.slice(),
    errors
  );
}

function summarizeStateSnapshotForDiagnostics(snapshot) {
  const validation = validateStateSnapshot(snapshot);
  return {
    schemaVersion: validation.schemaVersion,
    summaryType: 'state_snapshot',
    ok: validation.ok,
    sessionStatus: validation.sanitized.sessionStatus,
    activePending: validation.sanitized.activePending,
    activeQuestion: validation.sanitized.activeQuestion,
    pendingCount: validation.sanitized.pendingCount,
    mealWriteOpen: validation.sanitized.mealWriteOpen,
    reportRequestOpen: validation.sanitized.reportRequestOpen,
    destructiveActionOpen: validation.sanitized.destructiveActionOpen,
    provenanceRefCount: validation.sanitized.provenanceRefs.length,
    safeStateTokenCount: validation.sanitized.safeStateSummary.stateTokenCount,
    rejectedFieldCount: validation.rejectedFields.length,
    warningCodeCount: buildReasonCodes(validation.rejectedFields).length
  };
}

function summarizeMutationIntentForDiagnostics(intent) {
  const validation = validateMutationIntent(intent);
  return {
    schemaVersion: validation.schemaVersion,
    summaryType: 'mutation_intent',
    ok: validation.ok,
    mutationKind: validation.sanitized.mutationKind,
    riskClass: validation.sanitized.riskClass,
    writeIntent: validation.sanitized.writeIntent,
    destructiveIntent: validation.sanitized.destructiveIntent,
    reportIntent: validation.sanitized.reportIntent,
    preconditionRefCount: validation.sanitized.preconditionRefs.length,
    safeMutationTokenCount: validation.sanitized.safeMutationSummary.mutationTokenCount,
    rejectedFieldCount: validation.rejectedFields.length,
    warningCodeCount: buildReasonCodes(validation.rejectedFields).length
  };
}

module.exports = {
  createMutationIntent,
  createStateSnapshot,
  summarizeMutationIntentForDiagnostics,
  summarizeStateSnapshotForDiagnostics,
  validateMutationIntent,
  validateStateSnapshot
};
