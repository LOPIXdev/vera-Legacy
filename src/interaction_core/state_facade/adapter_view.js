'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { createStateSnapshot } = require('./state_facade');
const ds = require('../../core/datastore');

// Session state stays on the existing read-only path.
const { readSessionState } = require('../../core/session_state');

// Structured meal-type tokens that indicate an open meal write boundary.
// Matched by token only — never by raw food text or user text.
const MEAL_PENDING_TYPE_TOKENS = new Set([
  'photo_meal_estimate',
  'meal_confirmation',
  'meal_log',
  'meal',
  'meal_create',
  'meal_clarification'
]);

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function readJsonFileReadOnly(filePath, defaultValue) {
  try {
    if (!fs.existsSync(filePath)) return cloneJson(defaultValue);
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return cloneJson(defaultValue);
    return JSON.parse(raw);
  } catch (_) {
    return cloneJson(defaultValue);
  }
}

function pendingFilePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'data', 'pending_actions.json');
}

function readPendingListReadOnly(rootDir, userId) {
  const pendingState = readJsonFileReadOnly(pendingFilePath(rootDir, userId), { pending: [] });
  return getPendingList(pendingState);
}

function safeHashRef(prefix, value) {
  if (value == null) return null;
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return `${prefix}_${crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16)}`;
}

function tokenFrom(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const n = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return n || null;
}

function isActivePendingEntry(entry, nowMs) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.status !== 'awaiting_confirmation') return false;
  if (entry.expiresAt) {
    const exp = new Date(entry.expiresAt).getTime();
    if (Number.isFinite(exp) && nowMs >= exp) return false;
  }
  return true;
}

function normalizePendingAdapterView(pendingList, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const list = Array.isArray(pendingList) ? pendingList : [];
  const activeEntries = list.filter(e => isActivePendingEntry(e, now));
  const latest = activeEntries.length > 0 ? activeEntries[activeEntries.length - 1] : null;

  const activePending = latest !== null;
  const rawType = latest ? (latest.type || latest.actionType || latest.kind || null) : null;
  const activePendingType = tokenFrom(rawType);
  const rawPendingId = latest ? (latest.pendingId || null) : null;
  const activePendingRef = rawPendingId != null ? safeHashRef('pref', rawPendingId) : null;
  const pendingCount = activeEntries.length;
  const mealWriteOpen = activePending && activePendingType != null && MEAL_PENDING_TYPE_TOKENS.has(activePendingType);

  return { activePending, activePendingType, activePendingRef, pendingCount, mealWriteOpen, _rawPendingId: rawPendingId };
}

function normalizeSessionAdapterView(sessionObj, rawPendingId) {
  if (!sessionObj || typeof sessionObj !== 'object') {
    return {
      activeQuestion: false,
      activeQuestionType: null,
      expectedAnswerType: null,
      hasQuestionCorrelation: false,
      lastQuestionClosureReason: null
    };
  }

  const aq = sessionObj.activeQuestion || null;
  const activeQuestion = aq !== null && typeof aq === 'object';
  const activeQuestionType = activeQuestion ? tokenFrom(aq.type) : null;
  const expectedAnswerType = activeQuestion ? tokenFrom(aq.expectedAnswerType) : null;

  let hasQuestionCorrelation = false;
  if (activeQuestion && rawPendingId && aq.correlation && aq.correlation.pendingId) {
    hasQuestionCorrelation = (
      safeHashRef('pref', aq.correlation.pendingId) === safeHashRef('pref', rawPendingId)
    );
  }

  const lqc = sessionObj.lastQuestionClosure || null;
  const lastQuestionClosureReason = lqc ? tokenFrom(lqc.reason) : null;

  return { activeQuestion, activeQuestionType, expectedAnswerType, hasQuestionCorrelation, lastQuestionClosureReason };
}

function inferSessionStatus(activePending, activeQuestion) {
  if (!activePending && !activeQuestion) return 'idle';
  if (activePending && !activeQuestion) return 'awaiting_confirmation';
  if (!activePending && activeQuestion) return 'awaiting_reply';
  return 'active';
}

function getPendingList(mockPendingState) {
  if (Array.isArray(mockPendingState)) return mockPendingState;
  if (mockPendingState && typeof mockPendingState === 'object' && Array.isArray(mockPendingState.pending)) {
    return mockPendingState.pending;
  }
  return [];
}

function buildSnapshotInput(pendingView, sessionView, options) {
  const opts = (options && typeof options === 'object') ? options : {};
  return {
    createdAt: typeof opts.createdAt === 'string' ? opts.createdAt : new Date().toISOString(),
    userRef: opts.userRef || null,
    activePending: pendingView.activePending,
    activePendingType: pendingView.activePendingType,
    activePendingRef: pendingView.activePendingRef,
    activeQuestion: sessionView.activeQuestion,
    activeQuestionType: sessionView.activeQuestionType,
    expectedAnswerType: sessionView.expectedAnswerType,
    hasQuestionCorrelation: sessionView.hasQuestionCorrelation,
    lastQuestionClosureReason: sessionView.lastQuestionClosureReason,
    pendingCount: pendingView.pendingCount,
    sessionStatus: inferSessionStatus(pendingView.activePending, sessionView.activeQuestion),
    mealWriteOpen: pendingView.mealWriteOpen,
    reportRequestOpen: opts.reportRequestOpen === true,
    destructiveActionOpen: opts.destructiveActionOpen === true,
    provenanceRefs: Array.isArray(opts.provenanceRefs) ? opts.provenanceRefs : [],
    diagnosticTraceRef: opts.diagnosticTraceRef || null
  };
}

// Synchronous. Accepts pre-loaded mock pending/session-like objects.
// Used by tests and guards. Never returns raw pending/session objects.
function createStateSnapshotFromMockState(mockPendingState, mockSessionState, options) {
  const pendingList = getPendingList(mockPendingState);
  const pendingView = normalizePendingAdapterView(pendingList);
  const sessionView = normalizeSessionAdapterView(mockSessionState, pendingView._rawPendingId);
  const input = buildSnapshotInput(pendingView, sessionView, options);
  return createStateSnapshot(input);
}

// Async. Reads live-compatible pending/session state through read-only module APIs.
// Accepts rootDir so tests can point to a temp/sandbox root.
// options.pendingProvider and options.sessionProvider are injectable for guard isolation.
// Must not write anything.
async function createStateSnapshotFromLiveState(userId, rootDir, options) {
  const opts = (options && typeof options === 'object') ? options : {};

  const pendingProvider = typeof opts.pendingProvider === 'function' ? opts.pendingProvider : null;
  const sessionProvider = typeof opts.sessionProvider === 'function' ? opts.sessionProvider : null;

  const allPending = pendingProvider
    ? await Promise.resolve(pendingProvider(rootDir, userId))
    : readPendingListReadOnly(rootDir, userId);

  const session = sessionProvider
    ? await Promise.resolve(sessionProvider(rootDir, userId))
    : readSessionState(rootDir, userId);

  const pendingList = Array.isArray(allPending) ? allPending : [];
  const pendingView = normalizePendingAdapterView(pendingList);
  const sessionView = normalizeSessionAdapterView(session, pendingView._rawPendingId);
  const input = buildSnapshotInput(pendingView, sessionView, opts);
  return createStateSnapshot(input);
}

// Safe diagnostic summary. Counts, booleans, safe tokens only. No raw fields.
function summarizeLiveStateForDiagnostics(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { summaryType: 'adapter_view_diagnostic', ok: false, error: 'invalid_snapshot' };
  }
  return {
    summaryType: 'adapter_view_diagnostic',
    schemaVersion: snapshot.schemaVersion || null,
    activePending: snapshot.activePending === true,
    activeQuestion: snapshot.activeQuestion === true,
    pendingCount: typeof snapshot.pendingCount === 'number' ? snapshot.pendingCount : 0,
    sessionStatus: typeof snapshot.sessionStatus === 'string' ? snapshot.sessionStatus : 'unknown',
    mealWriteOpen: snapshot.mealWriteOpen === true,
    reportRequestOpen: snapshot.reportRequestOpen === true,
    destructiveActionOpen: snapshot.destructiveActionOpen === true,
    hasQuestionCorrelation: snapshot.hasQuestionCorrelation === true,
    pendingRefPresent: snapshot.activePendingRef != null,
    provenanceRefCount: Array.isArray(snapshot.provenanceRefs) ? snapshot.provenanceRefs.length : 0,
    safeStateSummaryPresent: snapshot.safeStateSummary != null
  };
}

module.exports = {
  createStateSnapshotFromMockState,
  createStateSnapshotFromLiveState,
  summarizeLiveStateForDiagnostics
};
