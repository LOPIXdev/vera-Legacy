'use strict';

const crypto = require('crypto');

const SCHEMA_VERSION = 's6e.unified_semantic_event.v1';
const ALLOWED_MODALITIES = new Set(['text', 'voice', 'image', 'mixed']);
const DEFAULT_UNCERTAINTY = 'medium';
const MAX_TEXT_LENGTH = 500;
const MAX_SUMMARY_LENGTH = 200;

const MEAL_INTENTS = new Set([
  'meal_log',
  'confirm_pending',
  'cancel_pending',
  'meal_confirm',
  'meal_cancel',
  'meal_delete',
  'pending_clarify'
]);
const REPORT_INTENTS = new Set(['report', 'weekly_report']);
const ACCESS_INTENTS = new Set([
  'await_invite_code',
  'access_required',
  'access_renewed',
  'access_denied'
]);
const CORRECTION_INTENTS = new Set([
  'meal_correction',
  'pending_correction_rejected',
  'pending_retry_request',
  'meal_correction_clarification_cancel'
]);
const SAFETY_INTENT_RE = /^safety[_-]/i;
const CONVERSATION_INTENT_RE = /^(conversation|recovery|fallback|voice_transcript)$/i;
const DETERMINISTIC_AUTHORITY_DELEGATE_TARGETS = new Set([
  'meal_lifecycle',
  'photo_pending',
  'reporting',
  'safety',
  'access'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, maxLength) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength || MAX_TEXT_LENGTH);
}

function redactSensitiveText(value, maxLength) {
  const text = normalizeText(value, maxLength || MAX_TEXT_LENGTH);
  if (!text) return null;
  return text
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\b(?:bearer|token|secret|apikey|api_key)\s+[a-z0-9._-]+\b/gi, '[redacted-secret]')
    .replace(/\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g, '[redacted-secret]')
    .replace(/\b[A-Za-z0-9._-]{28,}\b/g, '[redacted-secret]')
    .replace(/\b\d{10,}\b/g, '[redacted-number]');
}

function sanitizeToken(value, maxLength) {
  const text = normalizeText(value, maxLength || 80);
  if (!text) return null;
  return /^[a-z0-9_:-]+$/i.test(text) ? text : null;
}

function toBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  return fallback == null ? null : fallback;
}

function toConfidence(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback == null ? null : fallback;
  return Math.max(0, Math.min(1, num));
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function compactObject(value) {
  if (!isPlainObject(value)) return null;
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return '[' + value.map(item => stableStringify(item)).join(',') + ']';
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function hashRef(prefix, value) {
  const text = normalizeText(value, 240);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

function defaultOriginalMessageType(modality) {
  if (modality === 'voice') return 'audio';
  if (modality === 'image') return 'image';
  return 'text';
}

function defaultEffectiveSemanticMessageType(modality) {
  if (modality === 'voice') return 'text';
  if (modality === 'image') return 'image';
  return 'text';
}

function normalizeModality(value) {
  const token = sanitizeToken(value, 20);
  if (token && ALLOWED_MODALITIES.has(token)) return token;
  return 'text';
}

function buildSource(input, modality) {
  const src = isPlainObject(input.source) ? input.source : {};
  const originalMessageType = sanitizeToken(
    src.originalMessageType || input.originalMessageType || input.messageType || defaultOriginalMessageType(modality),
    40
  ) || defaultOriginalMessageType(modality);
  const effectiveSemanticMessageType = sanitizeToken(
    src.effectiveSemanticMessageType || input.effectiveSemanticMessageType || defaultEffectiveSemanticMessageType(modality),
    40
  ) || defaultEffectiveSemanticMessageType(modality);
  const routeAsText = toBoolean(
    src.routeAsText,
    input.routeAsText != null
      ? input.routeAsText
      : modality === 'voice'
  ) === true;

  return {
    modality,
    originalMessageType,
    effectiveSemanticMessageType,
    routeAsText,
    sourceMessageId: hashRef('srcmsg', src.sourceMessageId || input.sourceMessageId || input.messageId),
    mediaId: hashRef('media', src.mediaId || input.mediaId),
    mediaItemId: hashRef('mitem', src.mediaItemId || input.mediaItemId),
    photoAttemptId: hashRef('photo', src.photoAttemptId || input.photoAttemptId)
  };
}

function summarizePhotoAnalysis(analysis) {
  const src = isPlainObject(analysis) ? analysis : {};
  const explicit = redactSensitiveText(src.mediaAnalysisSummary || src.summary, MAX_SUMMARY_LENGTH);
  if (explicit) return explicit;

  const parts = [];
  const photoType = sanitizeToken(src.photoType, 40);
  const mealName = redactSensitiveText(src.mealName, 80);
  if (photoType) parts.push(photoType);
  if (mealName) parts.push(mealName);
  if (Number.isFinite(src.caloriesMin) && Number.isFinite(src.caloriesMax)) {
    parts.push(`${Math.round(src.caloriesMin)}-${Math.round(src.caloriesMax)} kcal`);
  }
  const rejectionReason = sanitizeToken(src.rejectionReason || src.nonFoodReason, 60);
  if (!parts.length && rejectionReason) parts.push(rejectionReason);
  const summary = parts.join(' | ');
  return summary ? summary.slice(0, MAX_SUMMARY_LENGTH) : null;
}

function buildContent(input, modality) {
  const src = isPlainObject(input.content) ? input.content : {};
  const analysis = isPlainObject(input.analysis)
    ? input.analysis
    : (isPlainObject(input.estimate) ? input.estimate : (isPlainObject(src.analysis) ? src.analysis : {}));

  return compactObject({
    rawText: redactSensitiveText(src.rawText || input.rawText || input.text, MAX_TEXT_LENGTH),
    transcript: redactSensitiveText(
      src.transcript || input.transcript || input.transcriptText || input.transcribedText,
      MAX_TEXT_LENGTH
    ),
    transcriptConfidence: toConfidence(
      src.transcriptConfidence != null ? src.transcriptConfidence : input.transcriptConfidence,
      null
    ),
    transcriptAccepted: toBoolean(
      src.transcriptAccepted,
      input.transcriptAccepted != null ? input.transcriptAccepted : modality !== 'voice'
    ),
    mediaAnalysisSummary: summarizePhotoAnalysis(Object.keys(analysis).length ? analysis : src),
    mediaConfidence: toConfidence(
      src.mediaConfidence != null ? src.mediaConfidence : analysis.confidence,
      null
    )
  });
}

function buildCandidateSummary(name, value) {
  if (value == null || value === false) return null;
  if (value === true) {
    return { present: true, summary: name };
  }
  if (typeof value === 'string') {
    return {
      present: true,
      summary: redactSensitiveText(value, MAX_SUMMARY_LENGTH)
    };
  }
  const src = isPlainObject(value) ? value : {};
  return compactObject({
    present: true,
    summary: redactSensitiveText(src.summary || src.mealName || src.intent || src.reason, MAX_SUMMARY_LENGTH),
    type: sanitizeToken(src.type || src.kind || src.reportType || src.targetType, 40),
    confidence: toConfidence(src.confidence, null),
    requiresConfirmation: toBoolean(src.requiresConfirmation, null)
  }) || { present: true };
}

function buildCandidatesFromIntent(routeIntent, semanticResult) {
  const intent = sanitizeToken(routeIntent, 80)
    || sanitizeToken(semanticResult && semanticResult.intent, 80)
    || sanitizeToken(
      Array.isArray(semanticResult && semanticResult.intents) && semanticResult.intents[0] && semanticResult.intents[0].intent,
      80
    );
  if (!intent) return {};

  if (MEAL_INTENTS.has(intent)) {
    return { mealCandidate: { present: true, summary: intent } };
  }
  if (REPORT_INTENTS.has(intent)) {
    return { reportCandidate: { present: true, summary: intent } };
  }
  if (ACCESS_INTENTS.has(intent)) {
    return { accessCandidate: { present: true, summary: intent } };
  }
  if (CORRECTION_INTENTS.has(intent)) {
    return { correctionCandidate: { present: true, summary: intent } };
  }
  if (SAFETY_INTENT_RE.test(intent)) {
    return { safetyCandidate: { present: true, summary: intent } };
  }
  if (CONVERSATION_INTENT_RE.test(intent)) {
    return { conversationCandidate: { present: true, summary: intent } };
  }
  return {};
}

function buildSemanticCandidates(input) {
  const explicit = isPlainObject(input.semanticCandidates) ? input.semanticCandidates : {};
  const derived = buildCandidatesFromIntent(input.routeIntent, input.semanticResult);
  return compactObject({
    mealCandidate: buildCandidateSummary('meal', explicit.mealCandidate || derived.mealCandidate),
    reportCandidate: buildCandidateSummary('report', explicit.reportCandidate || derived.reportCandidate),
    accessCandidate: buildCandidateSummary('access', explicit.accessCandidate || derived.accessCandidate),
    safetyCandidate: buildCandidateSummary('safety', explicit.safetyCandidate || derived.safetyCandidate),
    correctionCandidate: buildCandidateSummary('correction', explicit.correctionCandidate || derived.correctionCandidate),
    conversationCandidate: buildCandidateSummary('conversation', explicit.conversationCandidate || derived.conversationCandidate)
  }) || {};
}

function normalizePendingSummary(value) {
  const src = isPlainObject(value) ? value : {};
  return compactObject({
    present: src.present === true || !!(src.pendingId || src.type || src.status),
    type: sanitizeToken(src.type || src.pendingType, 60),
    status: sanitizeToken(src.status, 40),
    pendingRef: hashRef('pending', src.pendingId || src.pendingRef),
    summary: redactSensitiveText(src.summary || src.summaryTag, MAX_SUMMARY_LENGTH)
  });
}

function normalizeQuestionSummary(value) {
  const src = isPlainObject(value) ? value : {};
  return compactObject({
    present: src.present === true || !!(src.id || src.type || src.questionText),
    type: sanitizeToken(src.type || src.questionFamily, 60),
    expectedAnswerType: sanitizeToken(src.expectedAnswerType, 40),
    questionRef: hashRef('question', src.id || src.questionId),
    summary: redactSensitiveText(src.questionText || src.summary, MAX_SUMMARY_LENGTH)
  });
}

function buildContext(input) {
  const src = isPlainObject(input.context) ? input.context : {};
  return compactObject({
    activePending: normalizePendingSummary(src.activePending || input.activePending),
    activeQuestion: normalizeQuestionSummary(src.activeQuestion || input.activeQuestion),
    lifecycle: compactObject({
      family: sanitizeToken(
        src.lifecycle && src.lifecycle.family
          || src.lifecycleFamily
          || input.lifecycleFamily,
        60
      ),
      state: sanitizeToken(
        src.lifecycle && src.lifecycle.state
          || src.lifecycleState
          || input.lifecycleState,
        60
      ),
      summary: redactSensitiveText(
        src.lifecycle && src.lifecycle.summary
          || src.lifecycleSummary
          || input.lifecycleSummary,
        MAX_SUMMARY_LENGTH
      )
    })
  });
}

function inferWriteEligibility(modality, candidates, confirmationRequired, explicit) {
  const token = sanitizeToken(explicit, 60);
  if (token) return token;
  if (confirmationRequired === true) return 'pending_only';
  if (candidates.safetyCandidate || candidates.reportCandidate || candidates.accessCandidate) return 'none';
  if (candidates.conversationCandidate) return 'none';
  if (modality === 'voice' && candidates.mealCandidate) return 'eligible_via_deterministic_executor';
  if (modality === 'text' && (candidates.mealCandidate || candidates.correctionCandidate)) {
    return 'eligible_via_deterministic_executor';
  }
  if (modality === 'image' && candidates.mealCandidate) return 'pending_only';
  return 'none';
}

function buildGatePreview(input, modality, candidates) {
  const src = isPlainObject(input.gates) ? input.gates : {};
  const analysis = isPlainObject(input.analysis)
    ? input.analysis
    : (isPlainObject(input.estimate) ? input.estimate : {});
  const confirmationRequired = toBoolean(
    src.confirmationRequired,
    input.confirmationRequired != null
      ? input.confirmationRequired
      : (analysis.requiresConfirmation === true)
  ) === true;

  return {
    accessStatus: sanitizeToken(src.accessStatus || input.accessStatus, 40) || 'unknown',
    safetyPrecheck: compactObject({
      status: sanitizeToken(
        src.safetyPrecheck && src.safetyPrecheck.status
          || input.safetyPrecheck && input.safetyPrecheck.status
          || src.safetyStatus
          || input.safetyStatus,
        40
      ) || 'unknown',
      severity: sanitizeToken(
        src.safetyPrecheck && src.safetyPrecheck.severity
          || input.safetyPrecheck && input.safetyPrecheck.severity,
        40
      ),
      summary: redactSensitiveText(
        src.safetyPrecheck && src.safetyPrecheck.summary
          || input.safetyPrecheck && input.safetyPrecheck.summary,
        MAX_SUMMARY_LENGTH
      )
    }) || { status: 'unknown' },
    writeEligibility: inferWriteEligibility(
      modality,
      candidates,
      confirmationRequired,
      src.writeEligibility || input.writeEligibility
    ),
    confirmationRequired
  };
}

function inferDelegateTarget(modality, candidates, gates, context, explicit) {
  const token = sanitizeToken(explicit, 60);
  if (token) return token;
  if (gates.accessStatus && gates.accessStatus !== 'active' && gates.accessStatus !== 'unknown') return 'access';
  if (candidates.accessCandidate) return 'access';
  if (candidates.safetyCandidate) return 'safety';
  if (candidates.reportCandidate) return 'reporting';
  if (candidates.conversationCandidate && gates.writeEligibility === 'none') return 'cortex_no_write';
  if (modality === 'image' && candidates.mealCandidate) return 'photo_pending';
  if (candidates.mealCandidate || candidates.correctionCandidate) return 'meal_lifecycle';
  if (context && (context.activePending || context.activeQuestion)) return 'legacy_context_preserve';
  return 'unknown';
}

function delegateTargetRequiresDeterministicAuthority(delegateTarget) {
  const token = sanitizeToken(delegateTarget, 60);
  return !!(token && DETERMINISTIC_AUTHORITY_DELEGATE_TARGETS.has(token));
}

function inferDeterministicAuthorityRequired(input, modality, candidates, delegateTarget) {
  const src = isPlainObject(input.gates) ? input.gates : {};
  const explicit = toBoolean(
    src.deterministicAuthorityRequired,
    input.deterministicAuthorityRequired
  );
  if (typeof explicit === 'boolean') return explicit;
  if (delegateTargetRequiresDeterministicAuthority(delegateTarget)) return true;
  if (candidates.mealCandidate || candidates.correctionCandidate) return true;
  if (modality === 'image' && candidates.mealCandidate) return true;
  return false;
}

function inferCortexEligibility(target, gates, context, explicit) {
  if (typeof explicit === 'boolean') return explicit;
  const safetyStatus = gates && gates.safetyPrecheck && gates.safetyPrecheck.status || 'unknown';
  const hasActivePending = !!(context && context.activePending && context.activePending.present);
  const hasActiveQuestion = !!(context && context.activeQuestion && context.activeQuestion.present);
  return target === 'cortex_no_write'
    && gates.writeEligibility === 'none'
    && !hasActivePending
    && !hasActiveQuestion
    && (safetyStatus === 'clear' || safetyStatus === 'normal' || safetyStatus === 'unknown');
}

function inferCortexReasonIfNotEligible(target, context, explicit) {
  const token = sanitizeToken(explicit, 60);
  if (token) return token;
  if (context && context.activePending && context.activePending.present) return 'active_pending_context';
  if (context && context.activeQuestion && context.activeQuestion.present) return 'active_question_context';
  if (target && target !== 'cortex_no_write') return 'delegate_target_not_cortex';
  return null;
}

function buildRouting(input, modality, candidates, gates, context) {
  const src = isPlainObject(input.routing) ? input.routing : {};
  const suggestedDelegateTarget = inferDelegateTarget(
    modality,
    candidates,
    gates,
    context,
    src.suggestedDelegateTarget || input.suggestedDelegateTarget
  );
  const cortexEligible = inferCortexEligibility(
    suggestedDelegateTarget,
    gates,
    context,
    src.cortexEligible
  );
  return compactObject({
    suggestedDelegateTarget,
    cortexEligible,
    cortexReasonIfNotEligible: cortexEligible
      ? null
      : inferCortexReasonIfNotEligible(
        suggestedDelegateTarget,
        context,
        src.cortexReasonIfNotEligible || input.cortexReasonIfNotEligible
      )
  });
}

function buildConfidence(input, content, candidates) {
  const src = isPlainObject(input.confidence) ? input.confidence : {};
  const semanticSummary = candidates.mealCandidate
    || candidates.reportCandidate
    || candidates.accessCandidate
    || candidates.safetyCandidate
    || candidates.correctionCandidate
    || candidates.conversationCandidate
    || null;
  return {
    sourceConfidence: toConfidence(
      src.sourceConfidence != null ? src.sourceConfidence : (
        content.transcriptConfidence != null ? content.transcriptConfidence : content.mediaConfidence
      ),
      null
    ),
    semanticConfidence: toConfidence(
      src.semanticConfidence != null ? src.semanticConfidence : semanticSummary && semanticSummary.confidence,
      null
    ),
    userFacingUncertainty: sanitizeToken(src.userFacingUncertainty || input.userFacingUncertainty, 20)
      || DEFAULT_UNCERTAINTY
  };
}

function computeEventId(parts) {
  const digest = crypto.createHash('sha256').update(stableStringify(parts)).digest('hex').slice(0, 16);
  return `usev1_${digest}`;
}

function buildUnifiedSemanticEvent(input) {
  const src = isPlainObject(input) ? cloneJson(input) : {};
  const modality = normalizeModality(src.modality || src.source && src.source.modality);
  const source = buildSource(src, modality);
  const content = buildContent(src, modality);
  const semanticCandidates = buildSemanticCandidates(src);
  const context = buildContext(src);
  const gatePreview = buildGatePreview(src, modality, semanticCandidates);
  const routing = buildRouting(src, modality, semanticCandidates, gatePreview, context);
  const gates = Object.assign({}, gatePreview, {
    deterministicAuthorityRequired: inferDeterministicAuthorityRequired(
      src,
      modality,
      semanticCandidates,
      routing && routing.suggestedDelegateTarget
    )
  });
  const confidence = buildConfidence(src, content, semanticCandidates);

  const event = {
    schemaVersion: SCHEMA_VERSION,
    eventId: null,
    source,
    content,
    semanticCandidates,
    context,
    gates,
    confidence,
    routing
  };
  event.eventId = computeEventId({
    schemaVersion: event.schemaVersion,
    source,
    content,
    semanticCandidates,
    context,
    gates,
    routing
  });
  return event;
}

function buildTextUnifiedSemanticEvent(input) {
  if (typeof input === 'string') {
    return buildUnifiedSemanticEvent({
      modality: 'text',
      rawText: input
    });
  }
  const src = isPlainObject(input) ? input : {};
  return buildUnifiedSemanticEvent(Object.assign({}, src, {
    modality: 'text',
    originalMessageType: src.originalMessageType || 'text',
    effectiveSemanticMessageType: src.effectiveSemanticMessageType || 'text',
    routeAsText: src.routeAsText === true
  }));
}

function buildVoiceTranscriptUnifiedSemanticEvent(input) {
  const src = isPlainObject(input) ? input : {};
  const sourceMetadata = isPlainObject(src.sourceMetadata) ? src.sourceMetadata : {};
  return buildUnifiedSemanticEvent(Object.assign({}, src, {
    modality: 'voice',
    originalMessageType: sourceMetadata.originalMessageType || src.originalMessageType || 'audio',
    effectiveSemanticMessageType: sourceMetadata.effectiveSemanticMessageType || src.effectiveSemanticMessageType || 'text',
    routeAsText: sourceMetadata.routeAsText != null ? sourceMetadata.routeAsText : true,
    transcript: src.transcript || src.transcriptText || src.transcribedText,
    transcriptConfidence: src.transcriptConfidence != null
      ? src.transcriptConfidence
      : (src.transcriptionConfidence != null ? src.transcriptionConfidence : sourceMetadata.transcriptionConfidence),
    transcriptAccepted: src.transcriptAccepted != null ? src.transcriptAccepted : true,
    sourceMessageId: sourceMetadata.sourceMessageId || src.sourceMessageId,
    mediaId: sourceMetadata.mediaId || src.mediaId,
    mediaItemId: sourceMetadata.mediaItemId || src.mediaItemId
  }));
}

function buildPhotoAnalysisUnifiedSemanticEvent(input) {
  const src = isPlainObject(input) ? input : {};
  const analysis = isPlainObject(src.analysis)
    ? src.analysis
    : (isPlainObject(src.estimate) ? src.estimate : src);
  return buildUnifiedSemanticEvent(Object.assign({}, src, {
    modality: 'image',
    originalMessageType: src.originalMessageType || 'image',
    effectiveSemanticMessageType: src.effectiveSemanticMessageType || 'image',
    routeAsText: false,
    analysis,
    confirmationRequired: src.confirmationRequired != null
      ? src.confirmationRequired
      : analysis.requiresConfirmation === true,
    mediaConfidence: src.mediaConfidence != null ? src.mediaConfidence : analysis.confidence,
    sourceMessageId: src.sourceMessageId || analysis.sourceMessageId,
    mediaId: src.mediaId || analysis.mediaId,
    mediaItemId: src.mediaItemId || analysis.mediaItemId,
    photoAttemptId: src.photoAttemptId || analysis.photoAttemptId
  }));
}

module.exports = {
  SCHEMA_VERSION,
  delegateTargetRequiresDeterministicAuthority,
  buildUnifiedSemanticEvent,
  buildTextUnifiedSemanticEvent,
  buildVoiceTranscriptUnifiedSemanticEvent,
  buildPhotoAnalysisUnifiedSemanticEvent
};
