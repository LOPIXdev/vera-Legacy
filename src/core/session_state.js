'use strict';

const fs = require('fs');
const crypto = require('crypto');
const ds = require('./datastore');

const SCHEMA_VERSION = 1;
const DEFAULT_SESSION_TTL_MS = 15 * 60 * 1000;
const DEFAULT_ACTIVE_QUESTION_TTL_MS = 15 * 60 * 1000;
const DEFAULT_VOICE_SHORT_ANSWER_TTL_MS = 5 * 60 * 1000;
const MAX_SHORT_TEXT_LENGTH = 280;
const MAX_ID_LENGTH = 120;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeNowMs(now) {
  if (!now) return Date.now();
  const ts = new Date(now).getTime();
  return Number.isFinite(ts) ? ts : Date.now();
}

function normalizeIso(value, fallbackMs) {
  const ts = new Date(value || fallbackMs || Date.now()).getTime();
  return new Date(Number.isFinite(ts) ? ts : Date.now()).toISOString();
}

function plusMs(isoOrNow, ms) {
  return new Date(normalizeNowMs(isoOrNow) + ms).toISOString();
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeString(value, maxLength) {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  return collapsed.slice(0, maxLength || MAX_SHORT_TEXT_LENGTH);
}

function sanitizeQuestionText(value) {
  const text = safeString(value, MAX_SHORT_TEXT_LENGTH);
  if (!text) return null;
  return text
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\b\d{10,}\b/g, '[redacted-number]');
}

function isPhoneLike(value) {
  return /^\+?\d{8,20}$/.test(value || '');
}

function maskIdentifier(value, label) {
  const text = safeString(value, MAX_ID_LENGTH);
  if (!text) return null;
  if (isPhoneLike(text)) return `${label || 'ref'}_masked`;
  if (/^https?:\/\//i.test(text)) return `${label || 'ref'}_masked`;
  if (/[=@]/.test(text)) return `${label || 'ref'}_masked`;
  if (/^(pending_|photo_|media_|draft_|trace_|aq_|voice_|session_)/.test(text)) {
    return text;
  }
  if (text.length <= 12) return text;
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

function sanitizeToken(value, maxLength) {
  const token = safeString(value, maxLength || 40);
  if (!token) return null;
  const normalized = token.toLowerCase();
  return /^[a-z0-9_:-]{1,40}$/.test(normalized) ? normalized : null;
}

function sanitizeMissingFields(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => sanitizeToken(item, 40))
    .filter(Boolean)
    .slice(0, 10);
}

function sanitizeMealDraft(value) {
  if (!isPlainObject(value)) return null;
  const items = Array.isArray(value.items)
    ? value.items.slice(0, 8).map(item => ({
      name: sanitizeQuestionText(item && item.name),
      quantity: Number.isFinite(item && item.quantity) ? item.quantity : null,
      unit: sanitizeToken(item && item.unit, 20),
      amountText: safeString(item && item.amountText, 40)
    }))
      .filter(item => item.name || item.quantity != null || item.unit || item.amountText)
    : [];

  return {
    draftId: maskIdentifier(value.draftId, 'draft') || null,
    items,
    missingFields: sanitizeMissingFields(value.missingFields),
    clarificationStep: sanitizeToken(value.clarificationStep, 40)
  };
}

function sanitizeCorrelation(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    sourceMessageId: maskIdentifier(source.sourceMessageId, 'msg'),
    pendingId: maskIdentifier(source.pendingId, 'pending'),
    photoAttemptId: maskIdentifier(source.photoAttemptId, 'photo'),
    mediaItemId: maskIdentifier(source.mediaItemId, 'media')
  };
}

function sanitizePreviousRoute(value) {
  if (!isPlainObject(value)) {
    return { intent: null, intentFamily: null, handled: null, at: null };
  }
  return {
    intent: sanitizeToken(value.intent, 40),
    intentFamily: sanitizeToken(value.intentFamily, 40),
    handled: typeof value.handled === 'boolean' ? value.handled : null,
    at: value.at ? normalizeIso(value.at) : null
  };
}

function sanitizeLastAssistantAct(value) {
  if (!isPlainObject(value)) {
    return { type: null, messageFamily: null, questionText: null, at: null };
  }
  return {
    type: sanitizeToken(value.type, 40),
    messageFamily: sanitizeToken(value.messageFamily, 40),
    questionText: sanitizeQuestionText(value.questionText),
    at: value.at ? normalizeIso(value.at) : null
  };
}

function sanitizeLastUserAct(value) {
  if (!isPlainObject(value)) {
    return { type: null, at: null };
  }
  return {
    type: sanitizeToken(value.type, 40),
    at: value.at ? normalizeIso(value.at) : null
  };
}

function sanitizeMediaSummary(value) {
  if (!isPlainObject(value)) {
    return {
      lastPhotoAttemptId: null,
      lastMediaItemId: null,
      lastPendingId: null,
      status: null,
      updatedAt: null
    };
  }
  return {
    lastPhotoAttemptId: maskIdentifier(value.lastPhotoAttemptId, 'photo'),
    lastMediaItemId: maskIdentifier(value.lastMediaItemId, 'media'),
    lastPendingId: maskIdentifier(value.lastPendingId, 'pending'),
    status: sanitizeToken(value.status, 40),
    updatedAt: value.updatedAt ? normalizeIso(value.updatedAt) : null
  };
}

function sanitizeVoiceSummary(value, nowIso) {
  if (!isPlainObject(value)) {
    return {
      sourceMessageId: null,
      transcriptionConfidence: null,
      asrUncertain: false,
      bindingExpiresAt: null,
      updatedAt: null
    };
  }
  const confidence = Number(value.transcriptionConfidence);
  const updatedAt = value.updatedAt ? normalizeIso(value.updatedAt) : null;
  const bindingExpiresAt = value.bindingExpiresAt
    ? normalizeIso(value.bindingExpiresAt)
    : (updatedAt ? plusMs(updatedAt, DEFAULT_VOICE_SHORT_ANSWER_TTL_MS) : null);
  if (bindingExpiresAt && normalizeNowMs(bindingExpiresAt) <= normalizeNowMs(nowIso)) {
    return {
      sourceMessageId: null,
      transcriptionConfidence: null,
      asrUncertain: false,
      bindingExpiresAt: null,
      updatedAt
    };
  }
  return {
    sourceMessageId: maskIdentifier(value.sourceMessageId, 'voice'),
    transcriptionConfidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null,
    asrUncertain: value.asrUncertain === true,
    bindingExpiresAt,
    updatedAt
  };
}

function buildInitialSessionState(userId, now, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const opts = isPlainObject(options) ? options : {};
  const nowIso = normalizeIso(now);
  return {
    schemaVersion: SCHEMA_VERSION,
    userId: safeUserId,
    status: sanitizeToken(opts.status, 20) || 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
    expiresAt: plusMs(nowIso, DEFAULT_SESSION_TTL_MS),
    previousRoute: {
      intent: null,
      intentFamily: null,
      handled: null,
      at: null
    },
    lastAssistantAct: {
      type: null,
      messageFamily: null,
      questionText: null,
      at: null
    },
    lastUserAct: {
      type: null,
      at: null
    },
    activeQuestion: null,
    mediaSummary: {
      lastPhotoAttemptId: null,
      lastMediaItemId: null,
      lastPendingId: null,
      status: null,
      updatedAt: null
    },
    voiceSummary: {
      sourceMessageId: null,
      transcriptionConfidence: null,
      asrUncertain: false,
      bindingExpiresAt: null,
      updatedAt: null
    },
    traceRef: maskIdentifier(opts.traceRef, 'trace'),
    lastQuestionClosure: null
  };
}

function sessionStatePath(rootDir, userId) {
  return ds.userPath(rootDir, userId, 'state', 'session_state.json');
}

function generateQuestionId() {
  return 'aq_' + crypto.randomBytes(6).toString('hex');
}

function sanitizeActiveQuestion(value, nowIso) {
  if (!isPlainObject(value)) return null;

  const createdAt = normalizeIso(value.createdAt || nowIso);
  const expiresAt = value.expiresAt
    ? normalizeIso(value.expiresAt)
    : plusMs(createdAt, DEFAULT_ACTIVE_QUESTION_TTL_MS);
  const normalized = {
    id: maskIdentifier(value.id, 'aq') || generateQuestionId(),
    type: sanitizeToken(value.type, 60),
    expectedAnswerType: sanitizeToken(value.expectedAnswerType, 40),
    questionText: sanitizeQuestionText(value.questionText),
    sourceMessageId: maskIdentifier(value.sourceMessageId, 'msg'),
    createdAt,
    expiresAt,
    state: sanitizeToken(value.state, 20) || 'open',
    mealDraft: sanitizeMealDraft(value.mealDraft),
    correlation: sanitizeCorrelation(Object.assign({}, value.correlation, {
      sourceMessageId: value.correlation && value.correlation.sourceMessageId || value.sourceMessageId || null,
      pendingId: value.correlation && value.correlation.pendingId || value.pendingId || null,
      photoAttemptId: value.correlation && value.correlation.photoAttemptId || value.photoAttemptId || null,
      mediaItemId: value.correlation && value.correlation.mediaItemId || value.mediaItemId || null
    }))
  };

  if (!normalized.type || !normalized.expectedAnswerType || !normalized.questionText) {
    return null;
  }
  if (normalized.state !== 'open') return null;
  if (normalizeNowMs(expiresAt) <= normalizeNowMs(nowIso)) return null;
  return normalized;
}

function normalizeLastQuestionClosure(value) {
  if (!isPlainObject(value)) return null;
  return {
    questionId: maskIdentifier(value.questionId, 'aq'),
    reason: sanitizeToken(value.reason, 40),
    at: value.at ? normalizeIso(value.at) : null
  };
}

function stateExpired(state, nowIso) {
  if (!state || !state.expiresAt) return false;
  return normalizeNowMs(state.expiresAt) <= normalizeNowMs(nowIso);
}

function normalizeState(value, userId, now, options) {
  const opts = isPlainObject(options) ? options : {};
  const safeUserId = ds.assertSafeUserId(userId);
  const nowIso = normalizeIso(now);
  const base = buildInitialSessionState(safeUserId, nowIso, opts);
  if (!isPlainObject(value)) return base;
  if (value.schemaVersion !== SCHEMA_VERSION) return base;

  const createdAt = value.createdAt ? normalizeIso(value.createdAt, normalizeNowMs(nowIso)) : base.createdAt;
  const activeQuestion = sanitizeActiveQuestion(value.activeQuestion, nowIso);
  const voiceSummary = sanitizeVoiceSummary(value.voiceSummary, nowIso);
  const normalized = {
    schemaVersion: SCHEMA_VERSION,
    userId: safeUserId,
    status: sanitizeToken(value.status, 20) || 'active',
    createdAt,
    updatedAt: value.updatedAt ? normalizeIso(value.updatedAt, normalizeNowMs(nowIso)) : nowIso,
    expiresAt: value.expiresAt ? normalizeIso(value.expiresAt) : plusMs(nowIso, DEFAULT_SESSION_TTL_MS),
    previousRoute: sanitizePreviousRoute(value.previousRoute),
    lastAssistantAct: sanitizeLastAssistantAct(value.lastAssistantAct),
    lastUserAct: sanitizeLastUserAct(value.lastUserAct),
    activeQuestion,
    mediaSummary: sanitizeMediaSummary(value.mediaSummary),
    voiceSummary,
    traceRef: maskIdentifier(value.traceRef, 'trace'),
    lastQuestionClosure: normalizeLastQuestionClosure(value.lastQuestionClosure)
  };

  if (stateExpired(normalized, nowIso)) {
    const expiredReset = buildInitialSessionState(safeUserId, nowIso, { traceRef: normalized.traceRef });
    expiredReset.status = 'expired';
    expiredReset.lastQuestionClosure = normalized.lastQuestionClosure;
    return expiredReset;
  }

  if (activeQuestion) {
    normalized.expiresAt = normalizeNowMs(normalized.expiresAt) >= normalizeNowMs(activeQuestion.expiresAt)
      ? normalized.expiresAt
      : activeQuestion.expiresAt;
  }

  return normalized;
}

function loadStoredState(rootDir, userId) {
  const filePath = sessionStatePath(rootDir, userId);
  try {
    if (!fs.existsSync(filePath)) {
      return { ok: true, exists: false, state: null, filePath };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return { ok: false, exists: true, state: null, filePath, error: 'empty_file' };
    }
    return {
      ok: true,
      exists: true,
      state: JSON.parse(raw),
      filePath
    };
  } catch (err) {
    return {
      ok: false,
      exists: true,
      state: null,
      filePath,
      error: err.message
    };
  }
}

function ensureSessionStateFile(rootDir, userId, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const nowIso = normalizeIso(options && options.now);
  const stored = loadStoredState(rootDir, safeUserId);
  if (stored.ok && stored.exists) {
    return normalizeState(stored.state, safeUserId, nowIso);
  }
  const initial = buildInitialSessionState(safeUserId, nowIso);
  ds.writeJsonAtomic(sessionStatePath(rootDir, safeUserId), initial);
  return cloneJson(initial);
}

function readSessionState(rootDir, userId, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const nowIso = normalizeIso(options && options.now);
  const stored = loadStoredState(rootDir, safeUserId);
  if (!stored.ok) {
    if (options && options.strict) {
      throw new Error(`session_state: failed to read ${stored.filePath}: ${stored.error}`);
    }
    return buildInitialSessionState(safeUserId, nowIso);
  }
  return normalizeState(stored.state, safeUserId, nowIso);
}

function writeSessionState(rootDir, userId, state, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const nowIso = normalizeIso(options && options.now);
  const normalized = normalizeState(state, safeUserId, nowIso);
  normalized.updatedAt = nowIso;
  if (normalizeNowMs(normalized.expiresAt) <= normalizeNowMs(nowIso)) {
    normalized.expiresAt = plusMs(nowIso, DEFAULT_SESSION_TTL_MS);
  }
  ds.writeJsonAtomic(sessionStatePath(rootDir, safeUserId), normalized);
  return cloneJson(normalized);
}

function clearSessionState(rootDir, userId, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const opts = isPlainObject(options) ? options : {};
  const next = buildInitialSessionState(safeUserId, opts.now, {
    status: opts.status || 'cleared',
    traceRef: opts.traceRef || null
  });
  if (opts.reason) {
    next.lastQuestionClosure = {
      questionId: null,
      reason: sanitizeToken(opts.reason, 40),
      at: normalizeIso(opts.now)
    };
  }
  ds.writeJsonAtomic(sessionStatePath(rootDir, safeUserId), next);
  return cloneJson(next);
}

function getActiveQuestion(rootDir, userId, now) {
  const state = readSessionState(rootDir, userId, { now });
  return state.activeQuestion ? cloneJson(state.activeQuestion) : null;
}

function setActiveQuestion(rootDir, userId, question) {
  const safeUserId = ds.assertSafeUserId(userId);
  const current = readSessionState(rootDir, safeUserId, { now: question && question.now });
  const nowIso = normalizeIso(question && (question.createdAt || question.now));
  const expiresAt = question && question.expiresAt
    ? normalizeIso(question.expiresAt)
    : plusMs(nowIso, question && Number.isFinite(question.ttlMs) ? question.ttlMs : DEFAULT_ACTIVE_QUESTION_TTL_MS);
  const nextQuestion = sanitizeActiveQuestion(Object.assign({}, question, {
    id: question && question.id || generateQuestionId(),
    createdAt: nowIso,
    expiresAt,
    state: 'open'
  }), nowIso);

  if (!nextQuestion) {
    throw new Error('session_state: invalid active question');
  }

  const next = Object.assign({}, current, {
    userId: safeUserId,
    status: 'active',
    updatedAt: nowIso,
    expiresAt: normalizeNowMs(expiresAt) > normalizeNowMs(current.expiresAt) ? expiresAt : current.expiresAt,
    activeQuestion: nextQuestion,
    lastAssistantAct: {
      type: 'question',
      messageFamily: sanitizeToken(question && question.messageFamily, 40) || nextQuestion.type,
      questionText: nextQuestion.questionText,
      at: nowIso
    }
  });

  return writeSessionState(rootDir, safeUserId, next, { now: nowIso });
}

function clearActiveQuestion(rootDir, userId, reason, options) {
  const safeUserId = ds.assertSafeUserId(userId);
  const opts = isPlainObject(options) ? options : {};
  const nowIso = normalizeIso(opts.now);
  const current = readSessionState(rootDir, safeUserId, { now: nowIso });
  const previous = current.activeQuestion;
  const next = Object.assign({}, current, {
    updatedAt: nowIso,
    activeQuestion: null,
    lastQuestionClosure: {
      questionId: previous && previous.id || null,
      reason: sanitizeToken(reason, 40) || 'cleared',
      at: nowIso
    }
  });
  return writeSessionState(rootDir, safeUserId, next, { now: nowIso });
}

function summarizeSessionState(rootDir, userId, now) {
  const state = readSessionState(rootDir, userId, { now });
  return {
    schemaVersion: state.schemaVersion,
    userId: state.userId,
    status: state.status,
    expiresAt: state.expiresAt,
    previousRoute: cloneJson(state.previousRoute),
    lastAssistantAct: cloneJson(state.lastAssistantAct),
    lastUserAct: cloneJson(state.lastUserAct),
    activeQuestion: state.activeQuestion ? {
      id: state.activeQuestion.id,
      type: state.activeQuestion.type,
      expectedAnswerType: state.activeQuestion.expectedAnswerType,
      questionText: state.activeQuestion.questionText,
      expiresAt: state.activeQuestion.expiresAt,
      state: state.activeQuestion.state,
      mealDraft: cloneJson(state.activeQuestion.mealDraft),
      correlation: cloneJson(state.activeQuestion.correlation)
    } : null,
    mediaSummary: cloneJson(state.mediaSummary),
    voiceSummary: cloneJson(state.voiceSummary),
    traceRef: state.traceRef,
    lastQuestionClosure: cloneJson(state.lastQuestionClosure)
  };
}

function pruneExpiredSessionState(rootDir, userId, now) {
  const safeUserId = ds.assertSafeUserId(userId);
  const nowIso = normalizeIso(now);
  const stored = loadStoredState(rootDir, safeUserId);
  if (!stored.ok) {
    const reset = buildInitialSessionState(safeUserId, nowIso);
    ds.writeJsonAtomic(sessionStatePath(rootDir, safeUserId), reset);
    return cloneJson(reset);
  }

  const current = normalizeState(stored.state, safeUserId, nowIso);
  const rawActiveQuestion = isPlainObject(stored.state) ? stored.state.activeQuestion : null;
  const rawExpiredQuestion = isPlainObject(rawActiveQuestion)
    && rawActiveQuestion.expiresAt
    && normalizeNowMs(rawActiveQuestion.expiresAt) <= normalizeNowMs(nowIso);

  let next = cloneJson(current);
  let changed = !stored.exists;

  if (rawExpiredQuestion && current.activeQuestion == null) {
    next.lastQuestionClosure = {
      questionId: maskIdentifier(rawActiveQuestion.id, 'aq'),
      reason: 'expired',
      at: nowIso
    };
    next.updatedAt = nowIso;
    changed = true;
  }

  if (stored.exists && isPlainObject(stored.state) && stateExpired(stored.state, nowIso) && !rawExpiredQuestion) {
    next = buildInitialSessionState(safeUserId, nowIso);
    next.status = 'expired';
    next.lastQuestionClosure = {
      questionId: maskIdentifier(rawActiveQuestion && rawActiveQuestion.id, 'aq'),
      reason: 'session_expired',
      at: nowIso
    };
    changed = true;
  }

  if (changed || !stored.exists) {
    ds.writeJsonAtomic(sessionStatePath(rootDir, safeUserId), next);
  }

  return cloneJson(next);
}

module.exports = {
  SCHEMA_VERSION,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_ACTIVE_QUESTION_TTL_MS,
  DEFAULT_VOICE_SHORT_ANSWER_TTL_MS,
  sessionStatePath,
  ensureSessionStateFile,
  readSessionState,
  writeSessionState,
  clearSessionState,
  getActiveQuestion,
  setActiveQuestion,
  clearActiveQuestion,
  summarizeSessionState,
  pruneExpiredSessionState,
  buildInitialSessionState
};
