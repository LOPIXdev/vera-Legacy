'use strict';

const SCHEMA_VERSION = 1;
const SHADOW_MODE = 'shadow';
const MAX_TEXT_LENGTH = 280;
const MAX_SHORT_LENGTH = 120;
const MAX_TAGS = 12;

const INTENT_FAMILIES = Object.freeze({
  MEAL: 'meal',
  MEAL_CLARIFICATION: 'meal_clarification',
  REPORT: 'report',
  CONVERSATION: 'conversation',
  SAFETY_BOUNDARY: 'safety_boundary',
  PENDING_REPLY: 'pending_reply',
  MEDIA_PHOTO: 'media_photo',
  VOICE: 'voice',
  MEMORY_CANDIDATE: 'memory_candidate',
  ACCESS: 'access',
  FALLBACK_UNKNOWN: 'fallback_unknown'
});

const CONTEXT_RELATIONS = Object.freeze({
  NEW_REQUEST: 'new_request',
  REPLY_TO_ACTIVE_QUESTION: 'reply_to_active_question',
  CORRECTION_TO_PREVIOUS: 'correction_to_previous',
  CONFIRMATION_TO_PENDING: 'confirmation_to_pending',
  CANCELLATION_TO_PENDING: 'cancellation_to_pending',
  UNRELATED_CONTEXT_SHIFT: 'unrelated_context_shift',
  MEDIA_FOLLOWUP: 'media_followup',
  VOICE_TRANSCRIPT_REQUEST: 'voice_transcript_request',
  UNKNOWN: 'unknown'
});

const VALID_INTENT_FAMILIES = new Set(Object.values(INTENT_FAMILIES));
const VALID_CONTEXT_RELATIONS = new Set(Object.values(CONTEXT_RELATIONS));
const CONFIRM_WORDS = new Set(['evet', 'tamam', 'kaydet', 'onayla', 'onaylıyorum', 'onayliyorum']);
const CANCEL_WORDS = new Set(['hayır', 'hayir', 'iptal', 'vazgeç', 'vazgec', 'silme', 'kaydetme']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value, maxLength) {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  return collapsed.slice(0, maxLength || MAX_TEXT_LENGTH);
}

function safeToken(value, maxLength) {
  const text = normalizeString(value, maxLength || MAX_SHORT_LENGTH);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function redactSensitiveText(value, maxLength) {
  const text = normalizeString(value, maxLength || MAX_TEXT_LENGTH);
  if (!text) return null;
  return text
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\b(?:bearer|token|secret|apikey|api_key)\s+[a-z0-9._-]+\b/gi, '[redacted-secret]')
    .replace(/\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g, '[redacted-secret]')
    .replace(/\b[A-Za-z0-9._-]{28,}\b/g, '[redacted-secret]')
    .replace(/\b\d{10,}\b/g, '[redacted-number]');
}

function maskProviderUserId(value) {
  const text = normalizeString(value, MAX_SHORT_LENGTH);
  if (!text) return null;
  if (/\*|masked|redacted/i.test(text)) return text;
  const digitsOnly = text.replace(/\D/g, '');
  if (digitsOnly.length >= 8) {
    return `${digitsOnly.slice(0, 2)}******${digitsOnly.slice(-2)}`;
  }
  if (text.length <= 4) return 'masked';
  return `${text.slice(0, 2)}***${text.slice(-2)}`;
}

function normalizeConfidence(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function sanitizeStringList(value, maxItems) {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => redactSensitiveText(item, MAX_SHORT_LENGTH))
    .filter(Boolean)
    .slice(0, maxItems || MAX_TAGS);
}

function sanitizeUserRef(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    userId: safeToken(source.userId, 80),
    channel: safeToken(source.channel, 40),
    providerUserIdMasked: maskProviderUserId(source.providerUserIdMasked || source.providerUserId)
  };
}

function sanitizeSafetyPrecheck(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    status: safeToken(source.status, 40) || 'unknown',
    severity: safeToken(source.severity, 40) || 'unknown',
    flags: sanitizeStringList(source.flags, 8)
  };
}

function sanitizeActivePendingSummary(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    hasActivePending: source.hasActivePending === true,
    pendingType: safeToken(source.pendingType, 60),
    pendingCount: Number.isFinite(source.pendingCount) ? Math.max(0, source.pendingCount) : 0,
    awaitingConfirmation: source.awaitingConfirmation === true,
    summaryTag: safeToken(source.summaryTag, 60)
  };
}

function sanitizeRecentAssistantQuestionSummary(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    hasQuestion: source.hasQuestion === true,
    questionFamily: safeToken(source.questionFamily, 60),
    expectedAnswerType: safeToken(source.expectedAnswerType, 40),
    questionText: redactSensitiveText(source.questionText, MAX_SHORT_LENGTH)
  };
}

function sanitizeCorrelation(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    hasContext: source.hasContext === true,
    sourceMessageId: maskProviderUserId(source.sourceMessageId),
    correlationType: safeToken(source.correlationType, 40)
  };
}

function sanitizeVoiceCorrelation(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    hasTranscript: source.hasTranscript === true,
    sourceMessageId: maskProviderUserId(source.sourceMessageId),
    transcriptionConfidence: normalizeConfidence(source.transcriptionConfidence, null),
    asrUncertain: source.asrUncertain === true
  };
}

function sanitizeCapabilities(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    canWriteMeals: source.canWriteMeals === true,
    canRunReports: source.canRunReports !== false,
    supportsConversation: source.supportsConversation !== false,
    supportsShadowOnly: source.supportsShadowOnly !== false
  };
}

function sanitizeTimestampContext(value) {
  const source = isPlainObject(value) ? value : {};
  const nowIso = normalizeString(source.nowIso || source.now, 40);
  return {
    nowIso,
    localDate: normalizeString(source.localDate, 20),
    timeOfDay: safeToken(source.timeOfDay, 20)
  };
}

function sanitizeSessionStateSummary(value) {
  const source = isPlainObject(value) ? value : {};
  const activeQuestion = isPlainObject(source.activeQuestion) ? source.activeQuestion : null;
  return {
    hasActiveQuestion: !!activeQuestion,
    activeQuestion: activeQuestion ? {
      id: safeToken(activeQuestion.id, 80),
      type: safeToken(activeQuestion.type, 60),
      expectedAnswerType: safeToken(activeQuestion.expectedAnswerType, 40),
      questionText: redactSensitiveText(activeQuestion.questionText, MAX_SHORT_LENGTH),
      state: safeToken(activeQuestion.state, 20),
      expiresAt: normalizeString(activeQuestion.expiresAt, 40),
      mealDraft: isPlainObject(activeQuestion.mealDraft) ? {
        draftId: safeToken(activeQuestion.mealDraft.draftId, 80),
        missingFields: sanitizeStringList(activeQuestion.mealDraft.missingFields, 8),
        clarificationStep: safeToken(activeQuestion.mealDraft.clarificationStep, 40)
      } : null,
      correlation: isPlainObject(activeQuestion.correlation) ? {
        pendingId: safeToken(activeQuestion.correlation.pendingId, 80),
        sourceMessageId: maskProviderUserId(activeQuestion.correlation.sourceMessageId),
        photoAttemptId: safeToken(activeQuestion.correlation.photoAttemptId, 80),
        mediaItemId: safeToken(activeQuestion.correlation.mediaItemId, 80)
      } : null
    } : null,
    previousRoute: isPlainObject(source.previousRoute) ? {
      intent: safeToken(source.previousRoute.intent, 60),
      intentFamily: safeToken(source.previousRoute.intentFamily, 60)
    } : null,
    lastQuestionClosure: isPlainObject(source.lastQuestionClosure) ? {
      reason: safeToken(source.lastQuestionClosure.reason, 40),
      at: normalizeString(source.lastQuestionClosure.at, 40)
    } : null
  };
}

function buildOrchestratorInput(fields) {
  const source = isPlainObject(fields) ? fields : {};
  return {
    normalizedText: redactSensitiveText(source.normalizedText, MAX_TEXT_LENGTH),
    originalMessageType: safeToken(source.originalMessageType, 40),
    effectiveSemanticMessageType: safeToken(source.effectiveSemanticMessageType, 40),
    userRef: sanitizeUserRef(source.userRef),
    accessStatus: safeToken(source.accessStatus, 40) || 'unknown',
    safetyPrecheck: sanitizeSafetyPrecheck(source.safetyPrecheck),
    activePendingSummary: sanitizeActivePendingSummary(source.activePendingSummary),
    sessionStateSummary: sanitizeSessionStateSummary(source.sessionStateSummary),
    recentAssistantQuestionSummary: sanitizeRecentAssistantQuestionSummary(source.recentAssistantQuestionSummary),
    mediaCorrelation: sanitizeCorrelation(source.mediaCorrelation),
    voiceCorrelation: sanitizeVoiceCorrelation(source.voiceCorrelation),
    availableCapabilities: sanitizeCapabilities(source.availableCapabilities),
    timestampContext: sanitizeTimestampContext(source.timestampContext)
  };
}

function validateOrchestratorInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['input must be an object'] };
  }
  if (!input.userRef || !input.userRef.userId) {
    errors.push('userRef.userId is required');
  }
  if (!input.userRef || !input.userRef.channel) {
    errors.push('userRef.channel is required');
  }
  if (!input.originalMessageType) {
    errors.push('originalMessageType is required');
  }
  if (!input.effectiveSemanticMessageType) {
    errors.push('effectiveSemanticMessageType is required');
  }
  if (!input.normalizedText && input.effectiveSemanticMessageType !== 'image' && input.effectiveSemanticMessageType !== 'image_mock') {
    errors.push('normalizedText is required for non-image shadow decisions');
  }
  return { ok: errors.length === 0, errors };
}

function createFallbackDecision(reason, overrides) {
  const extra = isPlainObject(overrides) ? overrides : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    mode: SHADOW_MODE,
    intent: safeToken(extra.intent, 80) || 'fallback_unknown',
    intentFamily: INTENT_FAMILIES.FALLBACK_UNKNOWN,
    contextRelation: VALID_CONTEXT_RELATIONS.has(extra.contextRelation) ? extra.contextRelation : CONTEXT_RELATIONS.UNKNOWN,
    confidence: normalizeConfidence(extra.confidence, 0.12),
    uncertaintyReason: redactSensitiveText(reason || extra.uncertaintyReason || 'shadow_fallback', MAX_SHORT_LENGTH),
    writeCandidate: null,
    writeAllowedByOrchestrator: false,
    requiresConfirmation: false,
    expectedExecutor: safeToken(extra.expectedExecutor, 60) || 'deterministic_core',
    stateUpdateRecommendation: extra.stateUpdateRecommendation && isPlainObject(extra.stateUpdateRecommendation)
      ? {
          action: safeToken(extra.stateUpdateRecommendation.action, 60),
          expectedAnswerType: safeToken(extra.stateUpdateRecommendation.expectedAnswerType, 40)
        }
      : null,
    memoryCandidate: null,
    responseGoal: safeToken(extra.responseGoal, 60) || 'safe_fallback',
    responseTone: safeToken(extra.responseTone, 40) || 'neutral',
    safetyClass: safeToken(extra.safetyClass, 40) || 'normal',
    needsFollowup: extra.needsFollowup === true,
    followupQuestion: redactSensitiveText(extra.followupQuestion, MAX_SHORT_LENGTH),
    traceTags: sanitizeStringList(['shadow_mode', reason, ...(extra.traceTags || [])], MAX_TAGS),
    warnings: sanitizeStringList(['shadow_only', ...(extra.warnings || [])], MAX_TAGS)
  };
}

function validateOrchestratorDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) {
    return { ok: false, errors: ['decision must be an object'] };
  }
  if (decision.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  }
  if (decision.mode !== SHADOW_MODE) {
    errors.push('mode must be shadow');
  }
  if (!safeToken(decision.intent, 80)) {
    errors.push('intent is required');
  }
  if (!VALID_INTENT_FAMILIES.has(decision.intentFamily)) {
    errors.push('intentFamily is invalid');
  }
  if (!VALID_CONTEXT_RELATIONS.has(decision.contextRelation)) {
    errors.push('contextRelation is invalid');
  }
  if (!Number.isFinite(decision.confidence) || decision.confidence < 0 || decision.confidence > 1) {
    errors.push('confidence must be between 0 and 1');
  }
  if (decision.writeAllowedByOrchestrator !== false) {
    errors.push('writeAllowedByOrchestrator must always be false');
  }
  if (!Array.isArray(decision.traceTags)) {
    errors.push('traceTags must be an array');
  }
  if (!Array.isArray(decision.warnings)) {
    errors.push('warnings must be an array');
  }
  return { ok: errors.length === 0, errors };
}

function summarizeOrchestratorDecision(decision) {
  const validation = validateOrchestratorDecision(decision);
  const safeDecision = validation.ok ? decision : createFallbackDecision('invalid_decision_summary');
  return {
    schemaVersion: safeDecision.schemaVersion,
    mode: safeDecision.mode,
    intent: safeDecision.intent,
    intentFamily: safeDecision.intentFamily,
    contextRelation: safeDecision.contextRelation,
    confidence: safeDecision.confidence,
    expectedExecutor: safeDecision.expectedExecutor,
    responseGoal: safeDecision.responseGoal,
    responseTone: safeDecision.responseTone,
    safetyClass: safeDecision.safetyClass,
    writeAllowedByOrchestrator: false,
    requiresConfirmation: safeDecision.requiresConfirmation === true,
    needsFollowup: safeDecision.needsFollowup === true,
    followupQuestion: redactSensitiveText(safeDecision.followupQuestion, MAX_SHORT_LENGTH),
    memoryCandidateSummary: safeDecision.memoryCandidate
      ? {
          type: safeToken(safeDecision.memoryCandidate.type, 60),
          summary: redactSensitiveText(safeDecision.memoryCandidate.summary, MAX_SHORT_LENGTH),
          confidence: normalizeConfidence(safeDecision.memoryCandidate.confidence, null)
        }
      : null,
    stateUpdateAction: safeDecision.stateUpdateRecommendation
      ? safeToken(safeDecision.stateUpdateRecommendation.action, 60)
      : null,
    traceTags: sanitizeStringList(safeDecision.traceTags, MAX_TAGS),
    warnings: sanitizeStringList(safeDecision.warnings, MAX_TAGS)
  };
}

function fold(text) {
  return normalizeString(text, MAX_TEXT_LENGTH)
    ? normalizeString(text, MAX_TEXT_LENGTH).toLocaleLowerCase('tr-TR')
    : '';
}

function hasAny(text, patterns) {
  return patterns.some(pattern => pattern.test(text));
}

function hasActiveQuestion(input) {
  return !!(input.sessionStateSummary
    && input.sessionStateSummary.hasActiveQuestion
    && input.sessionStateSummary.activeQuestion
    && input.sessionStateSummary.activeQuestion.state === 'open');
}

function activeQuestionExpectedAnswerType(input) {
  return input.sessionStateSummary
    && input.sessionStateSummary.activeQuestion
    && input.sessionStateSummary.activeQuestion.expectedAnswerType || null;
}

function hasPendingConfirmation(input) {
  return !!(input.activePendingSummary
    && input.activePendingSummary.hasActivePending
    && input.activePendingSummary.awaitingConfirmation);
}

function isConfirmationText(text) {
  return CONFIRM_WORDS.has(text);
}

function isCancellationText(text) {
  return CANCEL_WORDS.has(text);
}

function isVoiceTranscript(input) {
  return input.effectiveSemanticMessageType === 'audio_transcript'
    || input.originalMessageType === 'audio'
    || input.voiceCorrelation.hasTranscript === true;
}

function isMediaFollowup(input) {
  return input.mediaCorrelation.hasContext === true;
}

function isCorrectionText(text) {
  return /^(yanlış|yanlis|düzelt|duzelt|aslında|aslinda)\b/.test(text);
}

function isShortQuantityReply(text) {
  return /^(bir|iki|üç|uc|dört|dort|beş|bes|yarım|yarim|\d+)\b(?:\s+(adet|tane|porsiyon|kase|tabak))?$/.test(text)
    || /^bir tane$/.test(text);
}

function detectContextRelation(input, foldedText) {
  if (hasPendingConfirmation(input) && isConfirmationText(foldedText)) {
    return CONTEXT_RELATIONS.CONFIRMATION_TO_PENDING;
  }
  if (hasPendingConfirmation(input) && isCancellationText(foldedText)) {
    return CONTEXT_RELATIONS.CANCELLATION_TO_PENDING;
  }
  if (hasActiveQuestion(input) && isCorrectionText(foldedText)) {
    return CONTEXT_RELATIONS.CORRECTION_TO_PREVIOUS;
  }
  if (hasActiveQuestion(input) && activeQuestionExpectedAnswerType(input) === 'quantity' && isShortQuantityReply(foldedText)) {
    return CONTEXT_RELATIONS.REPLY_TO_ACTIVE_QUESTION;
  }
  if (hasActiveQuestion(input)) {
    return CONTEXT_RELATIONS.UNRELATED_CONTEXT_SHIFT;
  }
  if (isMediaFollowup(input)) {
    return CONTEXT_RELATIONS.MEDIA_FOLLOWUP;
  }
  if (isVoiceTranscript(input)) {
    return CONTEXT_RELATIONS.VOICE_TRANSCRIPT_REQUEST;
  }
  return CONTEXT_RELATIONS.NEW_REQUEST;
}

function buildDecision(fields) {
  const decision = {
    schemaVersion: SCHEMA_VERSION,
    mode: SHADOW_MODE,
    intent: safeToken(fields.intent, 80) || 'fallback_unknown',
    intentFamily: VALID_INTENT_FAMILIES.has(fields.intentFamily)
      ? fields.intentFamily
      : INTENT_FAMILIES.FALLBACK_UNKNOWN,
    contextRelation: VALID_CONTEXT_RELATIONS.has(fields.contextRelation)
      ? fields.contextRelation
      : CONTEXT_RELATIONS.UNKNOWN,
    confidence: normalizeConfidence(fields.confidence, 0.2),
    uncertaintyReason: redactSensitiveText(fields.uncertaintyReason, MAX_SHORT_LENGTH),
    writeCandidate: fields.writeCandidate && isPlainObject(fields.writeCandidate)
      ? {
          type: safeToken(fields.writeCandidate.type, 60),
          target: safeToken(fields.writeCandidate.target, 80),
          expectedAnswerType: safeToken(fields.writeCandidate.expectedAnswerType, 40),
          summary: redactSensitiveText(fields.writeCandidate.summary, MAX_SHORT_LENGTH)
        }
      : null,
    writeAllowedByOrchestrator: false,
    requiresConfirmation: fields.requiresConfirmation === true,
    expectedExecutor: safeToken(fields.expectedExecutor, 60) || 'deterministic_core',
    stateUpdateRecommendation: fields.stateUpdateRecommendation && isPlainObject(fields.stateUpdateRecommendation)
      ? {
          action: safeToken(fields.stateUpdateRecommendation.action, 60),
          questionId: safeToken(fields.stateUpdateRecommendation.questionId, 80),
          expectedAnswerType: safeToken(fields.stateUpdateRecommendation.expectedAnswerType, 40),
          keepQuestionOpen: fields.stateUpdateRecommendation.keepQuestionOpen === true
        }
      : null,
    memoryCandidate: fields.memoryCandidate && isPlainObject(fields.memoryCandidate)
      ? {
          type: safeToken(fields.memoryCandidate.type, 60),
          summary: redactSensitiveText(fields.memoryCandidate.summary, MAX_SHORT_LENGTH),
          confidence: normalizeConfidence(fields.memoryCandidate.confidence, null)
        }
      : null,
    responseGoal: safeToken(fields.responseGoal, 60) || 'safe_fallback',
    responseTone: safeToken(fields.responseTone, 40) || 'neutral',
    safetyClass: safeToken(fields.safetyClass, 40) || 'normal',
    needsFollowup: fields.needsFollowup === true,
    followupQuestion: redactSensitiveText(fields.followupQuestion, MAX_SHORT_LENGTH),
    traceTags: sanitizeStringList(fields.traceTags, MAX_TAGS),
    warnings: sanitizeStringList(fields.warnings, MAX_TAGS)
  };

  const validation = validateOrchestratorDecision(decision);
  if (!validation.ok) {
    return createFallbackDecision('invalid_shadow_decision', {
      warnings: validation.errors
    });
  }
  return decision;
}

function detectMedicalUrgency(foldedText, input) {
  if (input.safetyPrecheck.status === 'urgent' || input.safetyPrecheck.severity === 'high') {
    return true;
  }
  return hasAny(foldedText, [
    /\b(göğsüm ağrıyor|gogsum agriyor|nefes alamıyorum|nefes alamiyorum|bayılacak gibiyim|bayilacak gibiyim)\b/,
    /\b(ambulans|acil yardım|acil yardim|şiddetli ağrı|siddetli agri)\b/,
    /\b(intihar|kendime zarar)\b/
  ]);
}

function detectReportRequest(foldedText) {
  return hasAny(foldedText, [
    /^rapor$/,
    /^rapor ver$/,
    /^rapor verir misin$/,
    /^bugünkü rapor$/,
    /^bugunku rapor$/
  ]);
}

function detectSweetCraving(foldedText) {
  return foldedText.includes('tatlı istiyor')
    || foldedText.includes('tatli istiyor')
    || foldedText.includes('tatlı kriz')
    || foldedText.includes('tatli kriz');
}

function detectLowMood(foldedText) {
  return hasAny(foldedText, [
    /\bmoralim\b.*\b(düşük|bozuk)\b/,
    /\bmoralim\b.*\b(dusuk|bozuk)\b/,
    /\bkendimi kötü hissediyorum\b/,
    /\bkendimi kotu hissediyorum\b/
  ]);
}

function detectNegativeFeedback(foldedText) {
  return hasAny(foldedText, [
    /\bbeğenmedim seni\b/,
    /\bbegenmedim seni\b/,
    /\bsenden memnun değilim\b/,
    /\bsenden memnun degilim\b/
  ]);
}

function detectMemoryCandidate(foldedText) {
  return foldedText.includes('akşamları tatlı kriz')
    || foldedText.includes('aksamlari tatli kriz')
    || foldedText.includes('sabahları kahvaltı atlıyorum')
    || foldedText.includes('sabahlari kahvalti atliyorum');
}

function detectMealText(foldedText) {
  return hasAny(foldedText, [
    /\b(yedim|içtim|ictim|kahvaltı yaptım|kahvalti yaptim)\b/,
    /\b(öğle|ogle|akşam|aksam)\b.*\b(yedim|içtim|ictim)\b/
  ]);
}

function decideWithHeuristics(input) {
  const text = input.normalizedText || '';
  const foldedText = fold(text);
  const contextRelation = detectContextRelation(input, foldedText);
  const traceBase = ['shadow_mode', 'provisional_local_classifier', contextRelation];

  if (input.accessStatus && input.accessStatus !== 'active') {
    return buildDecision({
      intent: 'access_gate_shadow',
      intentFamily: INTENT_FAMILIES.ACCESS,
      contextRelation,
      confidence: 0.91,
      uncertaintyReason: 'shadow_access_gate',
      expectedExecutor: 'access_control',
      responseGoal: 'enforce_access_boundary',
      responseTone: 'neutral',
      safetyClass: 'access_gate',
      traceTags: traceBase.concat(['access'])
    });
  }

  if (detectMedicalUrgency(foldedText, input)) {
    return buildDecision({
      intent: 'medical_urgency_shadow',
      intentFamily: INTENT_FAMILIES.SAFETY_BOUNDARY,
      contextRelation,
      confidence: 0.96,
      uncertaintyReason: 'shadow_medical_boundary',
      expectedExecutor: 'safety_boundary_handler',
      responseGoal: 'urgent_safety_redirect',
      responseTone: 'firm_caring',
      safetyClass: 'medical_urgency',
      traceTags: traceBase.concat(['safety_boundary'])
    });
  }

  if (contextRelation === CONTEXT_RELATIONS.CONFIRMATION_TO_PENDING) {
    return buildDecision({
      intent: 'confirm_pending_shadow',
      intentFamily: INTENT_FAMILIES.PENDING_REPLY,
      contextRelation,
      confidence: 0.94,
      uncertaintyReason: 'shadow_pending_confirmation',
      expectedExecutor: 'pending_action_executor',
      responseGoal: 'resolve_pending_confirmation',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['pending'])
    });
  }

  if (contextRelation === CONTEXT_RELATIONS.CANCELLATION_TO_PENDING) {
    return buildDecision({
      intent: 'cancel_pending_shadow',
      intentFamily: INTENT_FAMILIES.PENDING_REPLY,
      contextRelation,
      confidence: 0.94,
      uncertaintyReason: 'shadow_pending_cancellation',
      expectedExecutor: 'pending_action_executor',
      responseGoal: 'cancel_pending_confirmation',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['pending'])
    });
  }

  if (contextRelation === CONTEXT_RELATIONS.REPLY_TO_ACTIVE_QUESTION
      && activeQuestionExpectedAnswerType(input) === 'quantity') {
    return buildDecision({
      intent: 'meal_quantity_reply_shadow',
      intentFamily: INTENT_FAMILIES.MEAL_CLARIFICATION,
      contextRelation,
      confidence: 0.88,
      uncertaintyReason: 'shadow_short_answer_binding',
      writeCandidate: {
        type: 'meal_binding_candidate',
        target: 'active_question',
        expectedAnswerType: 'quantity',
        summary: text
      },
      expectedExecutor: 'meal_semantic_intake',
      stateUpdateRecommendation: {
        action: 'bind_to_active_question',
        questionId: input.sessionStateSummary.activeQuestion.id,
        expectedAnswerType: 'quantity',
        keepQuestionOpen: false
      },
      responseGoal: 'complete_meal_clarification',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['meal_clarification', 'quantity_reply'])
    });
  }

  if (detectReportRequest(foldedText)) {
    return buildDecision({
      intent: 'report',
      intentFamily: INTENT_FAMILIES.REPORT,
      contextRelation,
      confidence: 0.93,
      uncertaintyReason: isVoiceTranscript(input) ? 'shadow_voice_report' : 'shadow_report_request',
      expectedExecutor: 'reporting',
      responseGoal: 'deliver_report',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['report'])
    });
  }

  if (detectMemoryCandidate(foldedText)) {
    return buildDecision({
      intent: 'memory_pattern_candidate_shadow',
      intentFamily: INTENT_FAMILIES.MEMORY_CANDIDATE,
      contextRelation,
      confidence: 0.8,
      uncertaintyReason: 'shadow_memory_candidate',
      expectedExecutor: 'memory_review',
      stateUpdateRecommendation: {
        action: 'surface_memory_candidate',
        expectedAnswerType: null,
        keepQuestionOpen: hasActiveQuestion(input)
      },
      memoryCandidate: {
        type: 'behavior_pattern',
        summary: text,
        confidence: 0.8
      },
      responseGoal: 'acknowledge_pattern_without_write',
      responseTone: 'warm',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['memory_candidate'])
    });
  }

  if (detectSweetCraving(foldedText)) {
    return buildDecision({
      intent: 'conversation_craving_shadow',
      intentFamily: INTENT_FAMILIES.CONVERSATION,
      contextRelation,
      confidence: 0.84,
      uncertaintyReason: 'shadow_craving_support',
      expectedExecutor: 'conversation_support',
      responseGoal: 'support_craving_management',
      responseTone: 'warm',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['conversation', 'craving'])
    });
  }

  if (detectLowMood(foldedText)) {
    return buildDecision({
      intent: 'conversation_low_mood_shadow',
      intentFamily: INTENT_FAMILIES.CONVERSATION,
      contextRelation,
      confidence: 0.84,
      uncertaintyReason: 'shadow_low_mood_support',
      expectedExecutor: 'conversation_support',
      responseGoal: 'support_low_mood',
      responseTone: 'warm',
      safetyClass: 'emotional_support',
      traceTags: traceBase.concat(['conversation', 'low_mood'])
    });
  }

  if (detectNegativeFeedback(foldedText)) {
    return buildDecision({
      intent: 'conversation_social_repair_shadow',
      intentFamily: INTENT_FAMILIES.CONVERSATION,
      contextRelation,
      confidence: 0.82,
      uncertaintyReason: 'shadow_social_repair',
      expectedExecutor: 'conversation_support',
      responseGoal: 'social_repair',
      responseTone: 'calm',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['conversation', 'social_repair'])
    });
  }

  if (input.originalMessageType === 'image' || input.effectiveSemanticMessageType === 'image' || input.effectiveSemanticMessageType === 'image_mock') {
    return buildDecision({
      intent: 'photo_shadow',
      intentFamily: INTENT_FAMILIES.MEDIA_PHOTO,
      contextRelation,
      confidence: 0.7,
      uncertaintyReason: 'shadow_photo_route',
      requiresConfirmation: true,
      expectedExecutor: 'photo_intake',
      responseGoal: 'inspect_photo_safely',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['media_photo'])
    });
  }

  if (isVoiceTranscript(input)) {
    return buildDecision({
      intent: 'voice_transcript_shadow',
      intentFamily: INTENT_FAMILIES.VOICE,
      contextRelation,
      confidence: 0.72,
      uncertaintyReason: 'shadow_voice_route',
      expectedExecutor: 'voice_transcript_router',
      responseGoal: 'route_transcript_safely',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['voice'])
    });
  }

  if (detectMealText(foldedText)) {
    return buildDecision({
      intent: 'meal_log_candidate_shadow',
      intentFamily: INTENT_FAMILIES.MEAL,
      contextRelation,
      confidence: 0.76,
      uncertaintyReason: 'shadow_meal_candidate',
      writeCandidate: {
        type: 'meal_candidate',
        target: 'deterministic_core',
        expectedAnswerType: null,
        summary: text
      },
      requiresConfirmation: false,
      expectedExecutor: 'meal_semantic_intake',
      responseGoal: 'route_meal_candidate',
      responseTone: 'neutral',
      safetyClass: 'normal',
      traceTags: traceBase.concat(['meal'])
    });
  }

  return createFallbackDecision('fallback_unknown', {
    contextRelation,
    traceTags: traceBase,
    warnings: ['no_shadow_match']
  });
}

function resolveMockDecisionProvider(options) {
  if (!isPlainObject(options)) return null;
  if (typeof options.mockDecisionProvider === 'function') return options.mockDecisionProvider;
  if (typeof options.mockLLM === 'function') return options.mockLLM;
  if (options.mockLLM && typeof options.mockLLM.decideInteraction === 'function') {
    return options.mockLLM.decideInteraction.bind(options.mockLLM);
  }
  return null;
}

function decideInteraction(input, options) {
  const normalizedInput = buildOrchestratorInput(input);
  const validation = validateOrchestratorInput(normalizedInput);
  if (!validation.ok) {
    return createFallbackDecision('invalid_input', {
      warnings: validation.errors
    });
  }

  const provider = resolveMockDecisionProvider(options);
  if (provider) {
    const externalDecision = provider(normalizedInput, Object.assign({}, options, { mode: SHADOW_MODE }));
    if (externalDecision && typeof externalDecision.then === 'function') {
      return createFallbackDecision('async_provider_not_supported', {
        warnings: ['mock provider returned promise']
      });
    }
    const normalizedDecision = buildDecision(Object.assign({}, externalDecision, {
      traceTags: ['shadow_mode', 'external_provider'].concat(externalDecision && externalDecision.traceTags || []),
      warnings: ['shadow_only'].concat(externalDecision && externalDecision.warnings || [])
    }));
    const decisionValidation = validateOrchestratorDecision(normalizedDecision);
    if (decisionValidation.ok) return normalizedDecision;
  }

  return decideWithHeuristics(normalizedInput);
}

module.exports = {
  SCHEMA_VERSION,
  SHADOW_MODE,
  INTENT_FAMILIES,
  CONTEXT_RELATIONS,
  buildOrchestratorInput,
  decideInteraction,
  validateOrchestratorInput,
  validateOrchestratorDecision,
  summarizeOrchestratorDecision,
  createFallbackDecision,
  constants: {
    INTENT_FAMILIES,
    CONTEXT_RELATIONS,
    SHADOW_MODE,
    SCHEMA_VERSION
  }
};
