'use strict';

const crypto = require('crypto');
const path = require('path');

const ds = require('../core/datastore');
const builder = require('./unified_semantic_event_builder');

const SHADOW_MODE_DISABLED = 'disabled';
const SHADOW_MODE_TRACE_ONLY = 'trace_only';
const TRACE_RELATIVE_PATH = path.join('runtime', 's6e_unified_event_shadow', 'events.jsonl');

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeToken(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function compactObject(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const [key, entryValue] of Object.entries(src)) {
    if (entryValue === null || entryValue === undefined) continue;
    out[key] = entryValue;
  }
  return Object.keys(out).length ? out : null;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeBoolean(value) {
  return value === true ? true : (value === false ? false : null);
}

function normalizeNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : null;
}

function hashRef(prefix, value) {
  const text = normalizeToken(value);
  if (!text) return null;
  return `${prefix}_${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

function normalizeShadowMode(value) {
  const token = normalizeToken(value);
  if (!token) return SHADOW_MODE_DISABLED;
  if (token === SHADOW_MODE_TRACE_ONLY) return SHADOW_MODE_TRACE_ONLY;
  return SHADOW_MODE_DISABLED;
}

function getShadowMode(explicitMode) {
  return normalizeShadowMode(explicitMode != null
    ? explicitMode
    : process.env.VERA_S6E_UNIFIED_EVENT_SHADOW_MODE);
}

function resolveTraceFilePath(rootDir) {
  return path.join(rootDir, TRACE_RELATIVE_PATH);
}

function buildActivePendingContext(activePending) {
  const src = isPlainObject(activePending) ? activePending : {};
  if (!src.pendingId && !src.type && !src.status && !src.pendingType) return null;
  return {
    pendingId: src.pendingId || null,
    type: src.type || src.pendingType || null,
    status: src.status || null,
    summaryTag: src.type || src.pendingType || null
  };
}

function buildActiveQuestionContext(sessionStateSummary) {
  const question = sessionStateSummary
    && isPlainObject(sessionStateSummary.activeQuestion)
      ? sessionStateSummary.activeQuestion
      : null;
  if (!question) return null;
  return {
    id: question.id || question.questionId || null,
    type: question.type || question.questionFamily || null,
    expectedAnswerType: question.expectedAnswerType || null,
    questionText: question.questionText || null
  };
}

function buildSafetyPrecheck(routeIntent) {
  const intent = normalizeToken(routeIntent) || '';
  if (/^(safety[_-]|boundary_)/i.test(intent)) {
    return { status: 'urgent', severity: 'high' };
  }
  return { status: 'clear', severity: 'low' };
}

function buildBaseUnifiedEventInput(args) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const state = isPlainObject(args && args.state) ? args.state : {};
  const response = isPlainObject(args && args.response) ? args.response : {};
  const route = isPlainObject(args && args.route) ? args.route : {};
  const routeIntent = route.intent || response.intent || null;

  return compactObject({
    routeIntent,
    semanticResult: route.semanticResult || null,
    accessStatus: ctx.identityWasMissing ? 'identity_missing' : 'active',
    safetyPrecheck: buildSafetyPrecheck(routeIntent),
    context: compactObject({
      activePending: buildActivePendingContext(state.activePending),
      activeQuestion: buildActiveQuestionContext(state.sessionStateSummary)
    })
  }) || {};
}

function buildMessageUnifiedEvent(args) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const base = buildBaseUnifiedEventInput(args);
  const commonInput = Object.assign({}, base, {
    sourceMessageId: ctx.sourceMessageId || null,
    mediaId: ctx.mediaId || null,
    mediaItemId: ctx.mediaItemId || null
  });

  if (ctx.originalMessageType === 'audio' && ctx.routeAsText === true) {
    return builder.buildVoiceTranscriptUnifiedSemanticEvent(Object.assign({}, commonInput, {
      transcriptText: ctx.inputText || null,
      transcriptAccepted: true,
      transcriptionConfidence: ctx.transcriptionConfidence != null ? ctx.transcriptionConfidence : null,
      sourceMetadata: {
        sourceMessageId: ctx.sourceMessageId || null,
        mediaId: ctx.mediaId || null,
        mediaItemId: ctx.mediaItemId || null,
        originalMessageType: ctx.originalMessageType || 'audio',
        effectiveSemanticMessageType: ctx.effectiveSemanticMessageType || 'text',
        routeAsText: true,
        transcriptionConfidence: ctx.transcriptionConfidence != null ? ctx.transcriptionConfidence : null
      }
    }));
  }

  if (ctx.effectiveSemanticMessageType !== 'text') return null;

  return builder.buildTextUnifiedSemanticEvent(Object.assign({}, commonInput, {
    rawText: ctx.rawMessage || ctx.inputText || null,
    originalMessageType: ctx.originalMessageType || 'text',
    effectiveSemanticMessageType: ctx.effectiveSemanticMessageType || 'text',
    routeAsText: ctx.routeAsText === true
  }));
}

function buildPhotoUnifiedEvent(args) {
  const photoAnalysis = isPlainObject(args && args.photoAnalysis) ? args.photoAnalysis : null;
  if (!photoAnalysis) return null;
  const decision = isPlainObject(args && args.photoDecision) ? args.photoDecision : {};
  const pendingAction = isPlainObject(args && args.pendingAction) ? args.pendingAction : null;
  const safeEstimate = cloneJson(photoAnalysis);
  const semanticCandidates = decision.createPending
    ? {
        mealCandidate: {
          summary: 'photo_food_estimate',
          requiresConfirmation: true,
          confidence: photoAnalysis.confidence != null ? photoAnalysis.confidence : null
        }
      }
    : {};

  return builder.buildPhotoAnalysisUnifiedSemanticEvent({
    estimate: safeEstimate,
    semanticCandidates,
    context: pendingAction ? {
      activePending: {
        pendingId: pendingAction.pendingId || null,
        type: pendingAction.type || 'photo_meal_estimate',
        status: pendingAction.status || 'awaiting_confirmation',
        summaryTag: pendingAction.type || 'photo_meal_estimate'
      }
    } : null,
    gates: {
      accessStatus: 'active',
      safetyPrecheck: { status: 'clear', severity: 'low' },
      writeEligibility: decision.createPending ? 'pending_only' : 'none',
      confirmationRequired: decision.createPending === true,
      deterministicAuthorityRequired: decision.createPending === true
    },
    routing: {
      suggestedDelegateTarget: decision.createPending ? 'photo_pending' : 'photo_no_write',
      cortexEligible: false
    }
  });
}

function buildRuntimeUnifiedSemanticEvent(args) {
  const kind = normalizeToken(args && args.kind) || 'message';
  if (kind === 'photo') return buildPhotoUnifiedEvent(args);
  return buildMessageUnifiedEvent(args);
}

function sanitizeCandidateSummary(value) {
  if (value == null || value === false) return null;
  if (value === true) return { present: true };
  const src = isPlainObject(value) ? value : {};
  if (src.present === false) return { present: false };
  return compactObject({
    present: true,
    type: normalizeToken(src.type || src.kind),
    confidence: normalizeNumber(src.confidence),
    requiresConfirmation: normalizeBoolean(src.requiresConfirmation)
  }) || { present: true };
}

function buildSafeCandidateSummaryMap(candidates) {
  const src = isPlainObject(candidates) ? candidates : {};
  const out = {};
  for (const [key, value] of Object.entries(src)) {
    const candidate = sanitizeCandidateSummary(value);
    if (!candidate) continue;
    out[key] = candidate;
  }
  return Object.keys(out).length ? out : null;
}

function resolveExplicitCandidateProvenance(sourceSummary) {
  if (!isPlainObject(sourceSummary)) return null;
  if (isPlainObject(sourceSummary.candidateProvenance)) return sourceSummary.candidateProvenance;
  if (isPlainObject(sourceSummary.semanticCandidateProvenance)) return sourceSummary.semanticCandidateProvenance;
  if (isPlainObject(sourceSummary.provenance) && isPlainObject(sourceSummary.provenance.candidateSources)) {
    return sourceSummary.provenance.candidateSources;
  }
  return null;
}

function buildSafeCandidateProvenanceMap(args, semanticCandidates, sourceSummary) {
  const candidateKeys = Object.keys(semanticCandidates || {});
  if (!candidateKeys.length) return null;

  const explicitProvenance = resolveExplicitCandidateProvenance(sourceSummary);
  const out = {};
  for (const key of candidateKeys) {
    let provenance = explicitProvenance && normalizeToken(explicitProvenance[key]);
    if (!provenance) {
      provenance = normalizeToken(
        sourceSummary
          && isPlainObject(sourceSummary.provenance)
          && sourceSummary.provenance.defaultCandidateSource
      );
    }
    if (!provenance) {
      provenance = normalizeToken(args && args.kind) === 'photo'
        ? 'photo_analysis'
        : 'route_intent_only';
    }
    out[key] = provenance;
  }

  return Object.keys(out).length ? out : null;
}

function buildSafeUnifiedSemanticEventSummary(args) {
  const sourceSummary = isPlainObject(args && args.safeUnifiedSemanticEvent)
    ? args.safeUnifiedSemanticEvent
    : (isPlainObject(args && args.unifiedSemanticEvent) ? args.unifiedSemanticEvent : null);

  let semanticCandidates = buildSafeCandidateSummaryMap(sourceSummary && sourceSummary.semanticCandidates);
  if (!semanticCandidates) {
    const event = buildRuntimeUnifiedSemanticEvent(args);
    semanticCandidates = buildSafeCandidateSummaryMap(event && event.semanticCandidates);
  }
  if (!semanticCandidates) return null;

  const candidateProvenance = buildSafeCandidateProvenanceMap(args, semanticCandidates, sourceSummary);
  return compactObject({
    semanticCandidates,
    candidateProvenance
  });
}

function buildCandidateSummaryMap(event) {
  const candidates = isPlainObject(event && event.semanticCandidates) ? event.semanticCandidates : {};
  const out = {};
  for (const [key, value] of Object.entries(candidates)) {
    if (!isPlainObject(value)) continue;
    out[key] = compactObject({
      present: value.present === true ? true : undefined,
      summary: value.summary || null,
      type: value.type || null,
      requiresConfirmation: typeof value.requiresConfirmation === 'boolean'
        ? value.requiresConfirmation
        : null,
      confidence: typeof value.confidence === 'number' ? value.confidence : null
    });
  }
  return out;
}

function buildSanitizedShadowTraceRecord(args, event) {
  const ctx = isPlainObject(args && args.ctx) ? args.ctx : {};
  const source = isPlainObject(event && event.source) ? event.source : {};
  const content = isPlainObject(event && event.content) ? event.content : {};
  const context = isPlainObject(event && event.context) ? event.context : {};
  const gates = isPlainObject(event && event.gates) ? event.gates : {};
  const routing = isPlainObject(event && event.routing) ? event.routing : {};
  const confidence = isPlainObject(event && event.confidence) ? event.confidence : {};

  return compactObject({
    traceVersion: 's6e.unified_event_shadow_runtime.trace.v1',
    traceMode: SHADOW_MODE_TRACE_ONLY,
    timestamp: ctx.tsIso || args.nowIso || null,
    localDate: ctx.dateStr || args.localDate || null,
    runtimeSurface: normalizeToken(args && args.kind) || 'message',
    schemaVersion: event && event.schemaVersion || null,
    eventId: event && event.eventId || null,
    userRef: compactObject({
      userHash: hashRef('user', ctx.userId),
      providerUserHash: hashRef('provider_user', ctx.providerUserId),
      sourceRef: hashRef('source', ctx.provider && ctx.providerUserId ? `${ctx.provider}:${ctx.providerUserId}` : null)
    }),
    source: compactObject({
      modality: source.modality || null,
      originalMessageType: source.originalMessageType || null,
      effectiveSemanticMessageType: source.effectiveSemanticMessageType || null,
      routeAsText: source.routeAsText === true,
      sourceMessageRef: source.sourceMessageId || null,
      mediaRef: source.mediaId || source.mediaItemId || null,
      photoAttemptRef: source.photoAttemptId || null
    }),
    content: compactObject({
      hasRawText: !!content.rawText,
      hasTranscript: !!content.transcript,
      transcriptAccepted: typeof content.transcriptAccepted === 'boolean' ? content.transcriptAccepted : null,
      transcriptConfidence: typeof content.transcriptConfidence === 'number' ? content.transcriptConfidence : null,
      hasMediaAnalysisSummary: !!content.mediaAnalysisSummary,
      mediaConfidence: typeof content.mediaConfidence === 'number' ? content.mediaConfidence : null
    }),
    semanticCandidates: buildCandidateSummaryMap(event),
    context: compactObject({
      activePending: context.activePending || null,
      activeQuestion: context.activeQuestion || null,
      lifecycle: context.lifecycle || null
    }),
    gates: compactObject({
      accessStatus: gates.accessStatus || null,
      safetyStatus: gates.safetyPrecheck && gates.safetyPrecheck.status || null,
      safetySeverity: gates.safetyPrecheck && gates.safetyPrecheck.severity || null,
      writeEligibility: gates.writeEligibility || null,
      confirmationRequired: typeof gates.confirmationRequired === 'boolean' ? gates.confirmationRequired : null,
      deterministicAuthorityRequired: typeof gates.deterministicAuthorityRequired === 'boolean'
        ? gates.deterministicAuthorityRequired
        : null
    }),
    routing: compactObject({
      suggestedDelegateTarget: routing.suggestedDelegateTarget || null,
      cortexEligible: typeof routing.cortexEligible === 'boolean' ? routing.cortexEligible : null,
      cortexReasonIfNotEligible: routing.cortexReasonIfNotEligible || null
    }),
    confidence: compactObject({
      sourceConfidence: typeof confidence.sourceConfidence === 'number' ? confidence.sourceConfidence : null,
      semanticConfidence: typeof confidence.semanticConfidence === 'number' ? confidence.semanticConfidence : null,
      userFacingUncertainty: confidence.userFacingUncertainty || null
    })
  }) || {};
}

function recordUnifiedSemanticEventShadowRuntime(args) {
  const rootDir = normalizeToken(args && args.rootDir);
  if (!rootDir) {
    throw new Error('rootDir is required for unified semantic event shadow runtime');
  }

  const mode = getShadowMode(args && args.shadowMode);
  if (mode !== SHADOW_MODE_TRACE_ONLY) {
    return {
      ok: true,
      mode,
      written: false,
      reason: 'shadow_disabled'
    };
  }

  const event = buildRuntimeUnifiedSemanticEvent(args);
  if (!event) {
    return {
      ok: true,
      mode,
      written: false,
      reason: 'not_applicable'
    };
  }

  const record = buildSanitizedShadowTraceRecord(args, event);
  const traceFilePath = resolveTraceFilePath(rootDir);
  ds.appendJsonl(traceFilePath, record);
  return {
    ok: true,
    mode,
    written: true,
    traceFilePath,
    event,
    record
  };
}

module.exports = {
  SHADOW_MODE_DISABLED,
  SHADOW_MODE_TRACE_ONLY,
  TRACE_RELATIVE_PATH,
  normalizeShadowMode,
  getShadowMode,
  resolveTraceFilePath,
  buildRuntimeUnifiedSemanticEvent,
  buildSafeUnifiedSemanticEventSummary,
  buildSanitizedShadowTraceRecord,
  recordUnifiedSemanticEventShadowRuntime
};
