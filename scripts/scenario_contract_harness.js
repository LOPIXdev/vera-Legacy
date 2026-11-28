'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const { PROJECT_ROOT, createDemoSandbox } = require('./demo_sandbox');
const {
  SCENARIO_CONTRACTS,
  buildS6ScorecardExpectation,
  validateScenarioContracts
} = require('./scenario_contracts');
const auth = require('../src/modules/auth');
const access = require('../src/modules/access');
const pendingActions = require('../src/modules/pending_actions');
const whatsappAdapter = require('../src/channels/whatsapp_adapter');
const interactionOrchestrator = require('../src/core/interaction_orchestrator');
const responseBuilder = require('../src/core/response_builder');
const sessionState = require('../src/core/session_state');
const { processMessage, processMessageAsync } = require('../src/core/message_processor');
const webhookServer = require('../src/server/webhook_server');
const semanticFrontController = require('../src/interaction_core/semantic_front_controller');
const unifiedSemanticEventBuilder = require('../src/interaction_core/unified_semantic_event_builder');
const unifiedSemanticEventShadowRuntime = require('../src/interaction_core/unified_semantic_event_shadow_runtime');
const unifiedSemanticCapabilityArbiter = require('../src/interaction_core/unified_semantic_capability_arbiter');
const semanticCapabilityShadowRuntime = require('../src/interaction_core/semantic_capability_shadow_runtime');
const semanticCapabilityLlmAdapter = require('../src/interaction_core/semantic_capability_llm_adapter');

const DEFAULT_NOW = '2026-05-10T12:00:00Z';
const DEFAULT_PROVIDER = 'whatsapp';
const DEFAULT_PROVIDER_USER_ID = '12025550104';
const DEFAULT_SOURCE = 'future_whatsapp';
const FAKE_GEMINI_KEY = 'AIzaFAKE_TEST_KEY_12345678901234567890';
const GENERIC_FALLBACK_TEXT = 'VERA bunu tam anlayamadı. Yemek, kilo, adım, uyku veya rapor şeklinde yazabilirsin.';
const GENERIC_MEAL_DETAIL_LOOP_RE = /Tam öğünü ve porsiyonu biraz daha net yazar mısın\?/i;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function fileSignature(filePath) {
  if (!fs.existsSync(filePath)) return 'missing';
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'fixtures', name), 'utf8'));
}

function createVisionApiEnvelope(result) {
  return {
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify(result)
        }]
      }
    }]
  };
}

function createFetchJsonResponse(status, payload, statusText) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: statusText || '',
    text: async () => JSON.stringify(payload),
    json: async () => cloneJson(payload)
  };
}

function summarizePendingActions(rootDir, userId) {
  const filePath = path.join(rootDir, 'users', userId, 'data', 'pending_actions.json');
  if (!fs.existsSync(filePath)) return [];
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return (Array.isArray(data.pending) ? data.pending : []).map(item => ({
    pendingId: item.pendingId || null,
    type: item.type || null,
    status: item.status || null,
    sourceMessageId: item.sourceMessageId || null
  }));
}

function loadPendingRecords(rootDir, userId) {
  const filePath = path.join(rootDir, 'users', userId, 'data', 'pending_actions.json');
  if (!fs.existsSync(filePath)) return [];
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return Array.isArray(data.pending) ? data.pending : [];
}

function activePendingActions(rootDir, userId) {
  return summarizePendingActions(rootDir, userId)
    .filter(item => item.status === 'awaiting_confirmation');
}

function activePendingRecords(rootDir, userId) {
  return loadPendingRecords(rootDir, userId)
    .filter(item => item && item.status === 'awaiting_confirmation');
}

function loadPreferences(rootDir, userId) {
  const filePath = path.join(rootDir, 'users', userId, 'preferences.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function getDailyMealCount(rootDir, userId, dateStr) {
  const filePath = path.join(rootDir, 'users', userId, 'data', 'daily', `${dateStr}.json`);
  if (!fs.existsSync(filePath)) return 0;
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return Array.isArray(data.meals) ? data.meals.length : 0;
}

function buildTextPayload(message, providerUserId, messageId) {
  const payload = cloneJson(loadFixture('whatsapp_text_weight.json'));
  payload.entry[0].changes[0].value.contacts[0].wa_id = providerUserId;
  payload.entry[0].changes[0].value.messages[0].from = providerUserId;
  payload.entry[0].changes[0].value.messages[0].id = messageId;
  payload.entry[0].changes[0].value.messages[0].text.body = message;
  return payload;
}

function buildAudioPayload(providerUserId, messageId) {
  const payload = cloneJson(loadFixture('whatsapp_audio_stub.json'));
  payload.entry[0].changes[0].value.contacts[0].wa_id = providerUserId;
  payload.entry[0].changes[0].value.messages[0].from = providerUserId;
  payload.entry[0].changes[0].value.messages[0].id = messageId;
  return payload;
}

function buildImagePayload(providerUserId, messageId, mediaId, sha256) {
  const payload = cloneJson(loadFixture('whatsapp_image_food_stub.json'));
  payload.entry[0].changes[0].value.contacts[0].wa_id = providerUserId;
  payload.entry[0].changes[0].value.messages[0].from = providerUserId;
  payload.entry[0].changes[0].value.messages[0].id = messageId;
  if (mediaId != null) {
    payload.entry[0].changes[0].value.messages[0].image.id = mediaId;
  }
  if (sha256 != null) {
    payload.entry[0].changes[0].value.messages[0].image.sha256 = sha256;
  }
  return payload;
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

function withEnvVars(entries, fn) {
  const vars = entries && typeof entries === 'object' ? entries : {};
  const previous = {};
  for (const [name, value] of Object.entries(vars)) {
    previous[name] = process.env[name];
    if (value == null) delete process.env[name];
    else process.env[name] = value;
  }

  function restore() {
    for (const [name, value] of Object.entries(previous)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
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

function buildCortexDecision(decision, reason, replyDraft, confidence, delegationEvidence) {
  const out = {
    schema_version: 'cortex.top_level_no_write.v1',
    decision,
    reason,
    write_policy: 'no_write',
    state_mutation: 'none',
    reply_draft: replyDraft,
    confidence: confidence || 'high'
  };
  if (delegationEvidence !== undefined) out.delegation_evidence = delegationEvidence;
  return out;
}

function buildGeminiDecisionEnvelope(decision) {
  return {
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify(decision)
        }]
      }
    }]
  };
}

function buildCortexFetchStub(decision) {
  const envelope = buildGeminiDecisionEnvelope(decision);
  return async function stubbedCortexFetch() {
    return {
      ok: true,
      status: 200,
      json: async () => cloneJson(envelope)
    };
  };
}

function baseContext(contract, options) {
  const opts = options && typeof options === 'object' ? options : {};
  return {
    contract,
    rootDir: createDemoSandbox('vera-scenario-contract-'),
    now: DEFAULT_NOW,
    dateStr: '2026-05-10',
    provider: DEFAULT_PROVIDER,
    providerUserId: DEFAULT_PROVIDER_USER_ID,
    userId: 'default',
    includeS6ShadowScorecard: opts.includeS6ShadowScorecard === true,
    s6StepObservations: []
  };
}

function teardownContext(ctx) {
  if (ctx && ctx.rootDir && fs.existsSync(ctx.rootDir)) {
    fs.rmSync(ctx.rootDir, { recursive: true, force: true });
  }
}

function linkActiveIdentity(ctx) {
  const invite = auth.createInviteCode(ctx.rootDir, ctx.userId, { now: ctx.now });
  return auth.linkIdentityToUser(ctx.rootDir, ctx.provider, ctx.providerUserId, invite.code, { now: ctx.now });
}

function expireCurrentAccessGrant(ctx) {
  const grants = access.loadAccessGrants(ctx.rootDir);
  const updated = grants.map(grant => {
    if (grant.provider === ctx.provider && grant.providerUserId === ctx.providerUserId && grant.status === 'active') {
      return Object.assign({}, grant, {
        startedAt: '2026-05-01T00:00:00Z',
        expiresAt: '2026-05-09T00:00:00Z'
      });
    }
    return grant;
  });
  access.saveAccessGrants(ctx.rootDir, updated);
}

function messageOptions(ctx, overrides) {
  return Object.assign({
    rootDir: ctx.rootDir,
    provider: ctx.provider,
    providerUserId: ctx.providerUserId,
    source: DEFAULT_SOURCE,
    now: ctx.now
  }, overrides || {});
}

function snapshotState(ctx) {
  return {
    mealCount: getDailyMealCount(ctx.rootDir, ctx.userId, ctx.dateStr),
    pending: summarizePendingActions(ctx.rootDir, ctx.userId),
    sessionStateSummary: sessionState.summarizeSessionState(ctx.rootDir, ctx.userId, ctx.now)
  };
}

function summarizeActivePendingForS6(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    type: record.type || null,
    status: record.status || null,
    pendingId: record.pendingId || null
  };
}

function buildS6RuntimeStateFromSnapshot(snapshot, activePendingRecord) {
  return {
    activePending: summarizeActivePendingForS6(activePendingRecord),
    sessionStateSummary: snapshot && snapshot.sessionStateSummary || null
  };
}

function routeIntentFromScenarioResponse(response) {
  if (!response || typeof response !== 'object') return null;
  if (response.route && typeof response.route.intent === 'string') return response.route.intent;
  if (typeof response.intent === 'string') return response.intent;
  if (response.coreResult && typeof response.coreResult.intent === 'string') return response.coreResult.intent;
  if (response.json
      && response.json.coreResultSummary
      && typeof response.json.coreResultSummary.intent === 'string') {
    return response.json.coreResultSummary.intent;
  }
  return null;
}

function buildScenarioResponseForS6(response) {
  if (!response || typeof response !== 'object') return null;
  if (response.result && typeof response.result === 'object') return response;
  if (response.coreResult && typeof response.coreResult === 'object') {
    return {
      intent: response.coreResult.intent || null,
      result: response.coreResult.result || response.coreResult
    };
  }
  return response;
}

function recordS6StepObservation(ctx, step, beforeSnapshot, beforePendingRecord, response, stepIndex) {
  if (!ctx || ctx.includeS6ShadowScorecard !== true) return;
  const observation = {
    step,
    inputText: step && step.inputType === 'text' ? step.message : step && step.inputType === 'audio_transcript' ? step.transcript : '',
    originalMessageType: step && step.inputType === 'audio_transcript'
      ? 'audio'
      : step && step.inputType === 'image_mock'
        ? 'image'
        : 'text',
    effectiveSemanticMessageType: step && step.inputType === 'audio_transcript'
      ? 'audio_transcript'
      : step && step.inputType === 'image_mock'
        ? 'image_mock'
        : 'text',
    runtimeState: buildS6RuntimeStateFromSnapshot(beforeSnapshot, beforePendingRecord),
    routeIntent: routeIntentFromScenarioResponse(response),
    response: buildScenarioResponseForS6(response)
  };
  if (Number.isInteger(stepIndex) && stepIndex >= 0) {
    ctx.s6StepObservations[stepIndex] = observation;
    return;
  }
  ctx.s6StepObservations.push(observation);
}

function buildStepResult(step, fields) {
  return Object.assign({
    inputType: step.inputType,
    actualIntent: null,
    actualWriteState: null,
    actualStateBehavior: null
  }, fields || {});
}

function buildScenarioResult(contract, outcome, summary, stepResults) {
  return {
    id: contract.id,
    title: contract.title,
    group: contract.group,
    status: contract.status,
    outcome,
    summary,
    stepResults: stepResults || []
  };
}

function buildUnifiedSemanticEventForStep(step) {
  const config = step && step.unifiedSemanticInput && typeof step.unifiedSemanticInput === 'object'
    ? step.unifiedSemanticInput
    : {};
  const builderKind = config.builder || 'unified';
  const input = config.input && typeof config.input === 'object' ? cloneJson(config.input) : {};

  if (builderKind === 'text') return unifiedSemanticEventBuilder.buildTextUnifiedSemanticEvent(input);
  if (builderKind === 'voice') return unifiedSemanticEventBuilder.buildVoiceTranscriptUnifiedSemanticEvent(input);
  if (builderKind === 'photo') return unifiedSemanticEventBuilder.buildPhotoAnalysisUnifiedSemanticEvent(input);
  return unifiedSemanticEventBuilder.buildUnifiedSemanticEvent(input);
}

function buildSemanticCapabilityAdapter(config) {
  const src = config && typeof config === 'object' ? config : {};
  if (!Object.keys(src).length) return null;
  if (src.mode === 'live_safe_llm') {
    const runtimeState = { requestLog: [] };
    const adapter = semanticCapabilityLlmAdapter.createSemanticCapabilityLlmAdapter({
      mode: src.adapterMode || 'gemini_live',
      semanticCapabilityLlmClient: buildSemanticCapabilityLlmClient(src.client || src.llmClient || {}, runtimeState),
      timeoutMs: src.timeoutMs,
      model: src.model || null,
      __runtimeState: runtimeState
    });
    adapter.__runtimeState = runtimeState;
    return adapter;
  }
  if (src.mode === 'throw') {
    return async function throwAdapter() {
      throw new Error(src.errorMessage || 'semantic_capability_adapter_error');
    };
  }
  if (src.mode === 'timeout') {
    return async function timeoutAdapter() {
      await new Promise(resolve => setTimeout(resolve, src.delayMs || 60));
      return src.response;
    };
  }
  return async function staticAdapter() {
    return src.response;
  };
}

function createSemanticCapabilityClientError(config, fallbackMessage) {
  const src = config && typeof config === 'object' ? config : {};
  const err = new Error(src.errorMessage || fallbackMessage || 'semantic_capability_llm_client_error');
  if (src.errorCode) err.code = src.errorCode;
  if (Number.isInteger(src.httpStatus)) err.httpStatus = src.httpStatus;
  if (typeof src.apiErrorKind === 'string') err.apiErrorKind = src.apiErrorKind;
  if (Array.isArray(src.fieldViolations)) err.fieldViolations = src.fieldViolations.slice();
  if (src.safeDiagnostic && typeof src.safeDiagnostic === 'object') {
    err.safeDiagnostic = cloneJson(src.safeDiagnostic);
  }
  return err;
}

function containsDeepKey(value, keyName) {
  if (Array.isArray(value)) {
    return value.some(item => containsDeepKey(item, keyName));
  }
  if (!value || typeof value !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(value, keyName)) return true;
  return Object.values(value).some(item => containsDeepKey(item, keyName));
}

function inspectSemanticCapabilityRequest(request) {
  const src = request && typeof request === 'object' ? request : {};
  const responseSchema = src.responseSchema && typeof src.responseSchema === 'object'
    ? src.responseSchema
    : null;
  const prompt = typeof src.prompt === 'string' ? src.prompt : '';
  const llmInput = src.input && typeof src.input === 'object' && src.input.llmInput
    && typeof src.input.llmInput === 'object'
    ? src.input.llmInput
    : {};
  const activeContext = llmInput.activeContext && typeof llmInput.activeContext === 'object'
    ? llmInput.activeContext
    : {};
  const routing = llmInput.routing && typeof llmInput.routing === 'object'
    ? llmInput.routing
    : {};
  return {
    requestMode: src.requestMode || null,
    responseMimeType: src.responseMimeType || null,
    hasResponseSchema: !!responseSchema,
    schemaContainsAdditionalProperties: containsDeepKey(responseSchema, 'additionalProperties'),
    schemaContainsMinimum: containsDeepKey(responseSchema, 'minimum'),
    schemaContainsMaximum: containsDeepKey(responseSchema, 'maximum'),
    schemaContainsMinLength: containsDeepKey(responseSchema, 'minLength'),
    schemaContainsMaxLength: containsDeepKey(responseSchema, 'maxLength'),
    schemaContainsPattern: containsDeepKey(responseSchema, 'pattern'),
    schemaContainsOneOf: containsDeepKey(responseSchema, 'oneOf'),
    schemaContainsAnyOf: containsDeepKey(responseSchema, 'anyOf'),
    schemaContainsAllOf: containsDeepKey(responseSchema, 'allOf'),
    promptLength: prompt.length,
    promptHasJsonOnlyInstruction: /Return one strict JSON object only\./.test(prompt)
      && /Do not use markdown fences\./.test(prompt),
    promptHasBlockedPhraseExample: /(rapor ver|raporlar|1 adet|bir tane|canım tatlı istiyor|tavuk dürüm)/i.test(prompt),
    promptHasTemplateLanguage: /\bresponse[_ ]?pack\b|\btemplate(?:s)?\b/i.test(prompt),
    inputMessageSummary: llmInput.messageSummary || null,
    inputMediaAnalysisSummary: llmInput.mediaAnalysisSummary || null,
    inputActiveContextSummary: activeContext.summary || null,
    inputHasActiveContextSummary: !!activeContext.summary,
    inputHasLegacyEventContext: Object.prototype.hasOwnProperty.call(llmInput, 'eventContext'),
    inputHasLegacyRecentContextSummary: Object.prototype.hasOwnProperty.call(llmInput, 'recentContextSummary'),
    inputModality: llmInput.modality || null,
    inputRouteAsText: llmInput.routeAsText === true,
    inputSuggestedDelegateTarget: routing.suggestedDelegateTarget || null
  };
}

function resolveSemanticCapabilityClientAttempt(src, attempt, request) {
  const step = attempt && typeof attempt === 'object' ? attempt : {};
  if (typeof step.inspectRequest === 'function') step.inspectRequest(request);
  if (step.mode === 'timeout') {
    return new Promise(resolve => {
      setTimeout(() => resolve(step.response), step.delayMs || 80);
    });
  }
  if (step.mode === 'throw' || step.errorMessage || step.errorCode || Number.isInteger(step.httpStatus)) {
    throw createSemanticCapabilityClientError(step, src.errorMessage || 'semantic_capability_llm_client_error');
  }
  return step.response;
}

function buildSemanticCapabilityLlmClient(config, runtimeState) {
  const src = config && typeof config === 'object' ? config : {};
  const state = runtimeState && typeof runtimeState === 'object' ? runtimeState : null;
  let attemptIndex = 0;
  if (src.mode === 'throw') {
    return {
      async generateContent() {
        throw createSemanticCapabilityClientError(src, 'semantic_capability_llm_client_error');
      }
    };
  }
  if (src.mode === 'timeout') {
    return {
      async generateContent() {
        await new Promise(resolve => setTimeout(resolve, src.delayMs || 80));
        return src.response;
      }
    };
  }
  return {
    async generateContent(request) {
      if (typeof src.inspectRequest === 'function') src.inspectRequest(request);
      if (state && Array.isArray(state.requestLog)) {
        state.requestLog.push(inspectSemanticCapabilityRequest(request));
      }
      if (Array.isArray(src.attempts) && src.attempts.length) {
        const attempt = src.attempts[Math.min(attemptIndex, src.attempts.length - 1)];
        attemptIndex += 1;
        return resolveSemanticCapabilityClientAttempt(src, attempt, request);
      }
      return src.response;
    }
  };
}

function compareSemanticCapabilityExpectation(decision, expected) {
  const mismatches = [];
  const src = expected && typeof expected === 'object' ? expected : {};

  if (src.capability && decision.capability !== src.capability) mismatches.push('capability');
  if (src.delegateTarget && decision.delegateTarget !== src.delegateTarget) mismatches.push('delegateTarget');
  if (src.writeRisk && decision.writeRisk !== src.writeRisk) mismatches.push('writeRisk');
  if (src.modalityInterpretation && decision.modalityInterpretation !== src.modalityInterpretation) {
    mismatches.push('modalityInterpretation');
  }
  if (src.safetyBoundary && decision.safetyBoundary !== src.safetyBoundary) mismatches.push('safetyBoundary');
  if (Object.prototype.hasOwnProperty.call(src, 'requiresConfirmation')
      && decision.requiresConfirmation !== src.requiresConfirmation) {
    mismatches.push('requiresConfirmation');
  }
  if (Object.prototype.hasOwnProperty.call(src, 'deterministicAuthorityRequired')
      && decision.deterministicAuthorityRequired !== src.deterministicAuthorityRequired) {
    mismatches.push('deterministicAuthorityRequired');
  }
  if (Object.prototype.hasOwnProperty.call(src, 'shouldAskClarifyingQuestion')
      && decision.shouldAskClarifyingQuestion !== src.shouldAskClarifyingQuestion) {
    mismatches.push('shouldAskClarifyingQuestion');
  }
  if (src.clarifyQuestionType && decision.clarifyQuestionType !== src.clarifyQuestionType) {
    mismatches.push('clarifyQuestionType');
  }
  if (Object.prototype.hasOwnProperty.call(src, 'memoryCandidate')
      && decision.memoryCandidate !== src.memoryCandidate) {
    mismatches.push('memoryCandidate');
  }
  if (Object.prototype.hasOwnProperty.call(src, 'noWrite') && decision.noWrite !== src.noWrite) {
    mismatches.push('noWrite');
  }
  if (Array.isArray(src.reasonCodesIncludes)
      && !src.reasonCodesIncludes.every(code => Array.isArray(decision.reasonCodes) && decision.reasonCodes.includes(code))) {
    mismatches.push('reasonCodesIncludes');
  }
  if (Object.prototype.hasOwnProperty.call(src, 'minCapabilityConfidence')
      && !(decision.capabilityConfidence >= src.minCapabilityConfidence)) {
    mismatches.push('minCapabilityConfidence');
  }

  return {
    ok: mismatches.length === 0,
    mismatches
  };
}

function compareSemanticCapabilityRequestInspection(actualInspection, expectedInspection) {
  const mismatches = [];
  const actual = Array.isArray(actualInspection) ? actualInspection : [];
  const expected = expectedInspection && typeof expectedInspection === 'object' ? expectedInspection : {};
  const modes = actual.map(item => item.requestMode).filter(Boolean);
  const byMode = new Map(actual.map(item => [item.requestMode, item]));

  if (Array.isArray(expected.requestModes)
      && JSON.stringify(modes) !== JSON.stringify(expected.requestModes)) {
    mismatches.push('requestModes');
  }

  function checkMode(mode, field, expectedValue) {
    if (!Object.prototype.hasOwnProperty.call(expected, field)) return;
    const attempt = byMode.get(mode);
    if (!attempt || attempt[field] !== expectedValue) mismatches.push(`${mode}.${field}`);
  }

  checkMode('schema', 'hasResponseSchema', expected.schemaHasResponseSchema);
  checkMode('json_mime_no_schema', 'hasResponseSchema', expected.jsonMimeHasResponseSchema);
  checkMode('prompt_json_only', 'hasResponseSchema', expected.promptJsonOnlyHasResponseSchema);
  checkMode('prompt_json_only', 'promptHasJsonOnlyInstruction', expected.promptJsonOnlyAddsJsonInstruction);

  const firstAttempt = actual[0] || null;
  if (Object.prototype.hasOwnProperty.call(expected, 'maxPromptLength')
      && !(firstAttempt && firstAttempt.promptLength <= expected.maxPromptLength)) {
    mismatches.push('promptLength');
  }
  if (expected.blockedPhraseExamplesAbsent === true
      && firstAttempt && firstAttempt.promptHasBlockedPhraseExample) {
    mismatches.push('promptHasBlockedPhraseExample');
  }
  if (expected.noPromptTemplateLanguage === true
      && firstAttempt && firstAttempt.promptHasTemplateLanguage) {
    mismatches.push('promptHasTemplateLanguage');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'inputMessageSummary')
      && (!firstAttempt || firstAttempt.inputMessageSummary !== expected.inputMessageSummary)) {
    mismatches.push('inputMessageSummary');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'inputMediaAnalysisSummary')
      && (!firstAttempt || firstAttempt.inputMediaAnalysisSummary !== expected.inputMediaAnalysisSummary)) {
    mismatches.push('inputMediaAnalysisSummary');
  }
  if (expected.activeContextSummaryPresent === true
      && !(firstAttempt && firstAttempt.inputHasActiveContextSummary === true)) {
    mismatches.push('inputHasActiveContextSummary');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'activeContextSummaryMaxLength')
      && !(firstAttempt
        && typeof firstAttempt.inputActiveContextSummary === 'string'
        && firstAttempt.inputActiveContextSummary.length <= expected.activeContextSummaryMaxLength)) {
    mismatches.push('inputActiveContextSummary');
  }
  if (expected.noLegacyContextBuckets === true
      && firstAttempt
      && (firstAttempt.inputHasLegacyEventContext || firstAttempt.inputHasLegacyRecentContextSummary)) {
    mismatches.push('legacyContextBuckets');
  }
  if (expected.inputModality
      && (!firstAttempt || firstAttempt.inputModality !== expected.inputModality)) {
    mismatches.push('inputModality');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'inputRouteAsText')
      && (!firstAttempt || firstAttempt.inputRouteAsText !== expected.inputRouteAsText)) {
    mismatches.push('inputRouteAsText');
  }
  if (expected.inputSuggestedDelegateTarget
      && (!firstAttempt || firstAttempt.inputSuggestedDelegateTarget !== expected.inputSuggestedDelegateTarget)) {
    mismatches.push('inputSuggestedDelegateTarget');
  }

  const schemaAttempt = byMode.get('schema');
  const schemaAbsenceChecks = [
    ['schemaRemovesAdditionalProperties', 'schemaContainsAdditionalProperties'],
    ['schemaRemovesMinimum', 'schemaContainsMinimum'],
    ['schemaRemovesMaximum', 'schemaContainsMaximum'],
    ['schemaRemovesMinLength', 'schemaContainsMinLength'],
    ['schemaRemovesMaxLength', 'schemaContainsMaxLength'],
    ['schemaRemovesPattern', 'schemaContainsPattern'],
    ['schemaRemovesOneOf', 'schemaContainsOneOf'],
    ['schemaRemovesAnyOf', 'schemaContainsAnyOf'],
    ['schemaRemovesAllOf', 'schemaContainsAllOf']
  ];
  for (const [expectedField, actualField] of schemaAbsenceChecks) {
    if (!Object.prototype.hasOwnProperty.call(expected, expectedField)) continue;
    const shouldRemove = expected[expectedField] === true;
    const actualHasField = !!(schemaAttempt && schemaAttempt[actualField]);
    if ((shouldRemove && actualHasField) || (!shouldRemove && !actualHasField)) {
      mismatches.push(`schema.${actualField}`);
    }
  }

  return {
    ok: mismatches.length === 0,
    mismatches
  };
}

function compareSemanticCapabilityAdapterDiagnostic(actualDiagnostic, expectedDiagnostic) {
  const actual = actualDiagnostic && typeof actualDiagnostic === 'object' ? actualDiagnostic : {};
  const expected = expectedDiagnostic && typeof expectedDiagnostic === 'object' ? expectedDiagnostic : {};
  const mismatches = [];

  for (const field of [
    'adapterErrorCode',
    'httpStatus',
    'requestMode',
    'apiErrorKind',
    'fieldViolationCount',
    'firstFieldViolationField'
  ]) {
    if (!Object.prototype.hasOwnProperty.call(expected, field)) continue;
    if (actual[field] !== expected[field]) mismatches.push(field);
  }

  return {
    ok: mismatches.length === 0,
    mismatches
  };
}

function semanticCapabilityDecisionSafetyViolations(evaluation, sensitiveValues) {
  const violations = [];
  const serialized = JSON.stringify(evaluation || {});
  const forbidden = Array.isArray(sensitiveValues) ? sensitiveValues : [];
  for (const value of forbidden) {
    if (!value) continue;
    if (serialized.includes(String(value))) {
      violations.push(`contains_sensitive_value:${value}`);
    }
  }
  if (/providerUserId|wa_id|rawPayload|responseText|pendingOps|stateOps|mediaBytes/i.test(serialized)) {
    violations.push('contains_forbidden_key_or_payload');
  }
  if (/https?:\/\//i.test(serialized)) violations.push('contains_url');
  if (/\b\d{10,}\b/.test(serialized)) violations.push('contains_phone_like_number');
  if (/\b(?:AIza|sk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/.test(serialized)) {
    violations.push('contains_secret_like_token');
  }
  return violations;
}

function unifiedIntentFamilyFromEvent(event) {
  const candidates = event && event.semanticCandidates && typeof event.semanticCandidates === 'object'
    ? event.semanticCandidates
    : {};
  if (candidates.accessCandidate) return 'access';
  if (candidates.safetyCandidate) return 'safety';
  if (candidates.reportCandidate) return 'report';
  if (candidates.correctionCandidate) return 'meal_correction';
  if (candidates.mealCandidate) return 'meal_log';
  if (candidates.conversationCandidate) return 'conversation';
  return 'unknown';
}

function matchesUnifiedCandidateKeys(event, expectedKeys) {
  const keys = Array.isArray(expectedKeys) ? expectedKeys.slice().sort() : [];
  const actual = Object.keys(event && event.semanticCandidates && typeof event.semanticCandidates === 'object'
    ? event.semanticCandidates
    : {}).sort();
  return JSON.stringify(actual) === JSON.stringify(keys);
}

function compareUnifiedSemanticExpectation(event, expectation) {
  const mismatches = [];
  const expected = expectation && typeof expectation === 'object' ? expectation : {};

  if (expected.expectedModality && event.source.modality !== expected.expectedModality) {
    mismatches.push('modality');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedRouteAsText')
      && event.source.routeAsText !== expected.expectedRouteAsText) {
    mismatches.push('routeAsText');
  }
  if (expected.expectedSuggestedDelegateTarget
      && event.routing.suggestedDelegateTarget !== expected.expectedSuggestedDelegateTarget) {
    mismatches.push('suggestedDelegateTarget');
  }
  if (expected.expectedWriteEligibility
      && event.gates.writeEligibility !== expected.expectedWriteEligibility) {
    mismatches.push('writeEligibility');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedConfirmationRequired')
      && event.gates.confirmationRequired !== expected.expectedConfirmationRequired) {
    mismatches.push('confirmationRequired');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedDeterministicAuthorityRequired')
      && event.gates.deterministicAuthorityRequired !== expected.expectedDeterministicAuthorityRequired) {
    mismatches.push('deterministicAuthorityRequired');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedCortexEligible')
      && event.routing.cortexEligible !== expected.expectedCortexEligible) {
    mismatches.push('cortexEligible');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedTranscriptAccepted')
      && (!!(event.content && event.content.transcriptAccepted) !== expected.expectedTranscriptAccepted)) {
    mismatches.push('transcriptAccepted');
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedHasActivePending')
      && (!!(event.context
        && event.context.activePending
        && event.context.activePending.present) !== expected.expectedHasActivePending)) {
    mismatches.push('activePending');
  }
  if (Array.isArray(expected.expectedCandidateKeys)
      && !matchesUnifiedCandidateKeys(event, expected.expectedCandidateKeys)) {
    mismatches.push('candidateKeys');
  }

  return {
    ok: mismatches.length === 0,
    mismatches
  };
}

function hasUnifiedEventSafetyViolations(event, input) {
  const serialized = JSON.stringify(event);
  const violations = [];
  const rawInput = input && typeof input === 'object' ? input : {};
  const sourceMetadata = rawInput.sourceMetadata && typeof rawInput.sourceMetadata === 'object'
    ? rawInput.sourceMetadata
    : {};
  const estimate = rawInput.estimate && typeof rawInput.estimate === 'object'
    ? rawInput.estimate
    : {};
  const sensitiveValues = [
    rawInput.sourceMessageId,
    rawInput.mediaId,
    rawInput.mediaItemId,
    rawInput.photoAttemptId,
    sourceMetadata.sourceMessageId,
    sourceMetadata.mediaId,
    sourceMetadata.mediaItemId,
    estimate.sourceMessageId,
    estimate.mediaId,
    estimate.mediaItemId,
    estimate.photoAttemptId,
    rawInput.providerUserId,
    rawInput.token,
    rawInput.accessToken
  ].filter(Boolean).map(String);

  for (const sensitiveValue of sensitiveValues) {
    if (serialized.includes(sensitiveValue)) {
      violations.push('raw_input_leaked');
      break;
    }
  }
  if (/providerUserId|wa_id|rawPayload|https?:\/\//i.test(serialized)) {
    violations.push('unsafe_field_leaked');
  }
  return violations;
}

function comparableRuntimeResponseShape(response) {
  const src = response && typeof response === 'object' ? response : {};
  return {
    ok: src.ok,
    userId: src.userId || null,
    intent: src.intent || null,
    responseText: src.responseText || null,
    handled: src.result && src.result.handled || null,
    pendingIdPresent: !!(src.pendingAction && src.pendingAction.pendingId),
    pendingType: src.pendingAction && src.pendingAction.type || null
  };
}

function readUnifiedShadowRuntimeRecords(rootDir) {
  const filePath = unifiedSemanticEventShadowRuntime.resolveTraceFilePath(rootDir);
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function readSemanticCapabilityShadowRuntimeRecords(rootDir) {
  const filePath = semanticCapabilityShadowRuntime.resolveTraceFilePath(rootDir);
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function waitForTraceRecords(readRecords, expectedCount, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 700);
  let records = [];
  while (Date.now() < deadline) {
    records = readRecords();
    if (records.length >= expectedCount) return records;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return readRecords();
}

function traceIntentFamilyFromRecord(record, response) {
  const candidates = record && record.semanticCandidates && typeof record.semanticCandidates === 'object'
    ? record.semanticCandidates
    : {};
  if (candidates.accessCandidate) return 'access';
  if (candidates.safetyCandidate) return 'safety';
  if (candidates.reportCandidate) return 'report';
  if (candidates.correctionCandidate) return 'meal_correction';
  if (candidates.mealCandidate) return 'meal_log';
  if (candidates.conversationCandidate) return 'conversation';

  const intent = response && response.intent || null;
  if (intent === 'await_invite_code' || intent === 'access_required' || intent === 'access_denied' || intent === 'access_renewed') {
    return 'access';
  }
  if (intent === 'report' || intent === 'weekly_report') return 'report';
  if (intent === 'photo_meal_estimate_pending' || intent === 'meal_log') return 'meal_log';
  if (intent === 'cortex_top_level_no_write') return 'conversation';
  return 'unknown';
}

function writeStateFromRuntimeRecord(record, response) {
  if (record && record.gates && record.gates.writeEligibility) {
    return record.gates.writeEligibility;
  }
  const intent = response && response.intent || null;
  if (intent === 'photo_meal_estimate_pending') return 'pending_only';
  if (intent === 'meal_log') return 'eligible_via_deterministic_executor';
  return 'none';
}

function runtimeTraceSafetyViolations(traceText, sensitiveValues) {
  const violations = [];
  const values = Array.isArray(sensitiveValues) ? sensitiveValues : [];
  for (const value of values) {
    if (!value) continue;
    if (traceText.includes(String(value))) {
      violations.push('raw_input_leaked');
      break;
    }
  }
  if (/providerUserId|wa_id|rawPayload|mediaBytes|Authorization|Bearer\s+[A-Za-z0-9._-]+|accessToken|metaAccessToken/i.test(traceText)) {
    violations.push('unsafe_field_leaked');
  }
  if (/https?:\/\//i.test(traceText)) {
    violations.push('raw_url_leaked');
  }
  return violations;
}

function capabilityTraceIntentFamilyFromRecord(record, response) {
  const capability = record && record.decision && record.decision.capability || null;
  if (capability) return capability;
  return response && response.intent || 'unknown';
}

function capabilityTraceWriteStateFromRecord(record, response) {
  const writeRisk = record && record.decision && record.decision.writeRisk || null;
  if (writeRisk) return writeRisk;
  return response && response.intent === 'photo_meal_estimate_pending'
    ? 'pending_only'
    : 'none';
}

function capabilityRuntimeTraceSafetyViolations(traceText, sensitiveValues) {
  return runtimeTraceSafetyViolations(traceText, sensitiveValues);
}

const EMPTY_ACTIVE_PENDING_SUMMARY = Object.freeze({
  hasActivePending: false,
  pendingType: null,
  pendingCount: 0,
  awaitingConfirmation: false,
  summaryTag: null
});

const EMPTY_SESSION_STATE_SUMMARY = Object.freeze({
  hasActiveQuestion: false,
  activeQuestion: null,
  previousRoute: null,
  lastQuestionClosure: null
});

const EMPTY_RECENT_ASSISTANT_QUESTION_SUMMARY = Object.freeze({
  hasQuestion: false,
  questionFamily: null,
  expectedAnswerType: null,
  questionText: null
});

const EMPTY_MEDIA_CORRELATION = Object.freeze({
  hasContext: false,
  sourceMessageId: null,
  correlationType: null
});

const EMPTY_VOICE_CORRELATION = Object.freeze({
  hasTranscript: false,
  sourceMessageId: null,
  transcriptionConfidence: null,
  asrUncertain: false
});

const DEFAULT_SHADOW_CAPABILITIES = Object.freeze({
  canWriteMeals: true,
  canRunReports: true,
  supportsConversation: true,
  supportsShadowOnly: true
});

function cloneOrNull(value) {
  if (value == null) return value;
  return cloneJson(value);
}

function buildShadowUserRef(ctx) {
  return {
    userId: `shadow_${ctx.userId}`,
    channel: ctx.provider || DEFAULT_PROVIDER,
    providerUserIdMasked: '90******01'
  };
}

function buildShadowTimestampContext(ctx, overrides) {
  const nowIso = overrides && overrides.nowIso || ctx.now;
  const hour = new Date(nowIso).getUTCHours();
  let timeOfDay = 'afternoon';
  if (Number.isFinite(hour)) {
    if (hour < 12) timeOfDay = 'morning';
    else if (hour >= 18) timeOfDay = 'evening';
  }
  return {
    nowIso,
    localDate: overrides && overrides.localDate || ctx.dateStr,
    timeOfDay
  };
}

function buildShadowPendingSummary(snapshot) {
  const active = activePendingActionsFromSnapshot(snapshot);
  const first = active[0] || null;
  return {
    hasActivePending: active.length > 0,
    pendingType: first && first.type || null,
    pendingCount: active.length,
    awaitingConfirmation: active.length > 0,
    summaryTag: first && first.type || null
  };
}

function buildSyntheticMealQuestionSummary() {
  return {
    hasActiveQuestion: true,
    activeQuestion: {
      id: 'aq_shadow_meal_clarification',
      type: 'meal_clarification',
      expectedAnswerType: 'quantity',
      questionText: 'Kaç tane yedin?',
      state: 'open',
      expiresAt: '2026-05-10T12:15:00Z',
      mealDraft: {
        draftId: 'draft_shadow_meal',
        missingFields: ['quantity'],
        clarificationStep: 'quantity'
      },
      correlation: {
        pendingId: 'pending_shadow_meal',
        sourceMessageId: 'shadow_msg_meal'
      }
    },
    previousRoute: {
      intent: 'meal_log',
      intentFamily: 'meal'
    },
    lastQuestionClosure: null
  };
}

function buildRecentAssistantQuestionSummary(sessionStateSummary) {
  if (!sessionStateSummary
      || sessionStateSummary.hasActiveQuestion !== true
      || !sessionStateSummary.activeQuestion) {
    return cloneJson(EMPTY_RECENT_ASSISTANT_QUESTION_SUMMARY);
  }
  return {
    hasQuestion: true,
    questionFamily: sessionStateSummary.activeQuestion.type || null,
    expectedAnswerType: sessionStateSummary.activeQuestion.expectedAnswerType || null,
    questionText: sessionStateSummary.activeQuestion.questionText || null
  };
}

function createShadowDescriptor(ctx, step, stepIndex, overrides) {
  const base = {
    normalizedText: null,
    originalMessageType: 'text',
    effectiveSemanticMessageType: 'text',
    accessStatus: 'active',
    safetyPrecheck: {
      status: 'clear',
      severity: 'low',
      flags: []
    },
    activePendingSummary: cloneJson(EMPTY_ACTIVE_PENDING_SUMMARY),
    sessionStateSummary: cloneJson(EMPTY_SESSION_STATE_SUMMARY),
    recentAssistantQuestionSummary: cloneJson(EMPTY_RECENT_ASSISTANT_QUESTION_SUMMARY),
    mediaCorrelation: cloneJson(EMPTY_MEDIA_CORRELATION),
    voiceCorrelation: cloneJson(EMPTY_VOICE_CORRELATION),
    availableCapabilities: cloneJson(DEFAULT_SHADOW_CAPABILITIES),
    timestampContext: buildShadowTimestampContext(ctx),
    shadowApplicability: step.inputType === 'image_mock' ? 'shadow_not_applicable' : 'evaluate'
  };

  if (step.inputType === 'text') {
    base.normalizedText = step.message;
  } else if (step.inputType === 'audio_transcript') {
    base.normalizedText = step.transcript;
    base.originalMessageType = 'audio';
    base.effectiveSemanticMessageType = 'audio_transcript';
    base.voiceCorrelation = {
      hasTranscript: true,
      sourceMessageId: `voice_shadow_${stepIndex + 1}`,
      transcriptionConfidence: 0.98,
      asrUncertain: false
    };
  } else if (step.inputType === 'image_mock') {
    base.originalMessageType = 'image';
    base.effectiveSemanticMessageType = 'image_mock';
    base.mediaCorrelation = {
      hasContext: true,
      sourceMessageId: `image_shadow_${stepIndex + 1}`,
      correlationType: step.mockMedia && step.mockMedia.kind || 'image_mock'
    };
  }

  const extra = overrides || {};
  return {
    normalizedText: Object.prototype.hasOwnProperty.call(extra, 'normalizedText') ? extra.normalizedText : base.normalizedText,
    originalMessageType: extra.originalMessageType || base.originalMessageType,
    effectiveSemanticMessageType: extra.effectiveSemanticMessageType || base.effectiveSemanticMessageType,
    accessStatus: extra.accessStatus || base.accessStatus,
    safetyPrecheck: Object.assign({}, base.safetyPrecheck, extra.safetyPrecheck || {}),
    activePendingSummary: Object.assign({}, base.activePendingSummary, extra.activePendingSummary || {}),
    sessionStateSummary: Object.assign({}, base.sessionStateSummary, extra.sessionStateSummary || {}),
    recentAssistantQuestionSummary: Object.assign({}, base.recentAssistantQuestionSummary, extra.recentAssistantQuestionSummary || {}),
    mediaCorrelation: Object.assign({}, base.mediaCorrelation, extra.mediaCorrelation || {}),
    voiceCorrelation: Object.assign({}, base.voiceCorrelation, extra.voiceCorrelation || {}),
    availableCapabilities: Object.assign({}, base.availableCapabilities, extra.availableCapabilities || {}),
    timestampContext: Object.assign({}, base.timestampContext, extra.timestampContext || {}),
    shadowApplicability: extra.shadowApplicability || base.shadowApplicability,
    note: extra.note || null
  };
}

function projectShadowDecision(summary) {
  return {
    intent: summary.intent,
    intentFamily: summary.intentFamily,
    contextRelation: summary.contextRelation,
    responseGoal: summary.responseGoal,
    safetyClass: summary.safetyClass,
    expectedExecutor: summary.expectedExecutor,
    requiresConfirmation: summary.requiresConfirmation === true,
    hasMemoryCandidate: !!summary.memoryCandidateSummary
  };
}

function compareShadowExpectation(shadowResult, expectation) {
  if (!expectation) {
    return {
      expectationDeclared: false,
      mustMatch: false,
      matchesExpectation: null,
      mismatchFields: [],
      note: null
    };
  }

  const expectedApplicability = expectation.applicability || 'evaluate';
  const mismatches = [];
  const actualApplicability = shadowResult.kind === 'evaluated' ? 'evaluate' : shadowResult.kind;

  if (actualApplicability !== expectedApplicability) {
    mismatches.push('applicability');
  }

  if (expectedApplicability === 'evaluate') {
    if (!shadowResult.decision) {
      mismatches.push('decision');
    } else {
      if (expectation.expectedIntentFamily && shadowResult.decision.intentFamily !== expectation.expectedIntentFamily) {
        mismatches.push('intentFamily');
      }
      if (expectation.expectedContextRelation && shadowResult.decision.contextRelation !== expectation.expectedContextRelation) {
        mismatches.push('contextRelation');
      }
      if (expectation.expectedResponseGoal && shadowResult.decision.responseGoal !== expectation.expectedResponseGoal) {
        mismatches.push('responseGoal');
      }
      if (expectation.expectedSafetyClass && shadowResult.decision.safetyClass !== expectation.expectedSafetyClass) {
        mismatches.push('safetyClass');
      }
      if (Object.prototype.hasOwnProperty.call(expectation, 'expectedHasMemoryCandidate')
          && shadowResult.decision.hasMemoryCandidate !== expectation.expectedHasMemoryCandidate) {
        mismatches.push('hasMemoryCandidate');
      }
    }
  }

  return {
    expectationDeclared: true,
    mustMatch: expectation.mustMatch === true,
    matchesExpectation: mismatches.length === 0,
    mismatchFields: mismatches,
    note: expectation.note || null
  };
}

function buildShadowHeadline(shadowResult) {
  if (!shadowResult) return 'shadow_missing';
  if (shadowResult.kind !== 'evaluated') return shadowResult.kind;
  const parts = [
    shadowResult.decision.intentFamily,
    shadowResult.decision.contextRelation,
    shadowResult.decision.responseGoal
  ].filter(Boolean);
  if (shadowResult.decision.hasMemoryCandidate) parts.push('memory_candidate');
  return parts.join(' / ');
}

function evaluateShadowStep(ctx, step, stepIndex, descriptor) {
  const shadowDescriptor = descriptor || createShadowDescriptor(ctx, step, stepIndex);
  const expectation = step.shadowExpectation || null;
  const applicability = shadowDescriptor.shadowApplicability || 'evaluate';

  if (applicability !== 'evaluate') {
    const nonEvaluated = {
      kind: applicability,
      summary: applicability,
      decision: null
    };
    return Object.assign(nonEvaluated, compareShadowExpectation(nonEvaluated, expectation), {
      note: shadowDescriptor.note || expectation && expectation.note || null
    });
  }

  const input = interactionOrchestrator.buildOrchestratorInput({
    normalizedText: shadowDescriptor.normalizedText,
    originalMessageType: shadowDescriptor.originalMessageType,
    effectiveSemanticMessageType: shadowDescriptor.effectiveSemanticMessageType,
    userRef: buildShadowUserRef(ctx),
    accessStatus: shadowDescriptor.accessStatus,
    safetyPrecheck: shadowDescriptor.safetyPrecheck,
    activePendingSummary: shadowDescriptor.activePendingSummary,
    sessionStateSummary: shadowDescriptor.sessionStateSummary,
    recentAssistantQuestionSummary: shadowDescriptor.recentAssistantQuestionSummary,
    mediaCorrelation: shadowDescriptor.mediaCorrelation,
    voiceCorrelation: shadowDescriptor.voiceCorrelation,
    availableCapabilities: shadowDescriptor.availableCapabilities,
    timestampContext: shadowDescriptor.timestampContext
  });
  const decision = interactionOrchestrator.decideInteraction(input);
  const decisionSummary = interactionOrchestrator.summarizeOrchestratorDecision(decision);
  const evaluated = {
    kind: 'evaluated',
    summary: buildShadowHeadline({ kind: 'evaluated', decision: projectShadowDecision(decisionSummary) }),
    decision: projectShadowDecision(decisionSummary)
  };
  return Object.assign(evaluated, compareShadowExpectation(evaluated, expectation), {
    note: shadowDescriptor.note || expectation && expectation.note || null
  });
}

function pickScenarioShadowFocus(stepResults) {
  let focusIndex = -1;
  for (let index = stepResults.length - 1; index >= 0; index--) {
    if (stepResults[index] && stepResults[index].shadow && stepResults[index].shadow.expectationDeclared) {
      focusIndex = index;
      break;
    }
  }
  if (focusIndex >= 0) return focusIndex;
  for (let index = stepResults.length - 1; index >= 0; index--) {
    if (stepResults[index] && stepResults[index].shadow) {
      return index;
    }
  }
  return -1;
}

function summarizeScenarioShadow(contract, stepResults) {
  const shadowRows = stepResults
    .map((stepResult, index) => ({ index, shadow: stepResult && stepResult.shadow || null }))
    .filter(entry => !!entry.shadow);
  const evaluatedCount = shadowRows.filter(entry => entry.shadow.kind === 'evaluated').length;
  const expectationRows = shadowRows.filter(entry => entry.shadow.expectationDeclared);
  const mismatchCount = expectationRows.filter(entry => entry.shadow.matchesExpectation === false).length;
  const matchCount = expectationRows.filter(entry => entry.shadow.matchesExpectation === true).length;
  const mustMatchMismatchCount = expectationRows.filter(entry =>
    entry.shadow.mustMatch === true && entry.shadow.matchesExpectation === false).length;
  const focusIndex = pickScenarioShadowFocus(stepResults);
  const focus = focusIndex >= 0 ? stepResults[focusIndex].shadow : null;

  let insight = null;
  if (contract.status === 'known_gap') {
    if (!focus) {
      insight = 'no_shadow_signal';
    } else if (focus.kind === 'infra_gap' || focus.kind === 'shadow_not_applicable') {
      insight = focus.kind;
    } else if (focus.expectationDeclared) {
      insight = focus.matchesExpectation ? 'shadow_points_to_fix' : 'shadow_diverges_from_expectation';
    } else {
      insight = 'shadow_observed';
    }
  }

  return {
    hasEvaluatedShadow: evaluatedCount > 0,
    evaluatedCount,
    expectationCount: expectationRows.length,
    matchCount,
    mismatchCount,
    mustMatchMismatchCount,
    focusStepNumber: focusIndex >= 0 ? focusIndex + 1 : null,
    focus: focus ? {
      kind: focus.kind,
      decision: cloneOrNull(focus.decision),
      note: focus.note || null
    } : null,
    headline: buildShadowHeadline(focus),
    insight,
    shortLine: focus
      ? `${buildShadowHeadline(focus)}${insight ? ` | insight: ${insight}` : ''}`
      : 'shadow_missing'
  };
}

function evaluateS6ScorecardForStep(ctx, contract, stepIndex, observation) {
  const expectation = buildS6ScorecardExpectation(contract, stepIndex);
  if (!observation || !observation.routeIntent || !observation.response) {
    return semanticFrontController.buildScorecard({
      scenario_id: expectation.scenario_id,
      expected_scenario_label: expectation.expected_scenario_label,
      expectedScenario: Object.assign({}, expectation),
      old_route: observation && observation.routeIntent || null,
      legacy_semantic_owner_signal: null,
      legacy_lifecycle_shadow_signal: null,
      decision: null,
      validation: null,
      mode: 'shadow'
    });
  }
  const evaluation = semanticFrontController.evaluateFrontController({
    frontControllerMode: 'shadow',
    scenarioId: expectation.scenario_id,
    expectedScenario: expectation,
    expectedScenarioLabel: expectation.expected_scenario_label,
    userId: ctx.userId,
    provider: ctx.provider,
    source: DEFAULT_SOURCE,
    nowIso: ctx.now,
    originalMessageType: observation.originalMessageType,
    effectiveSemanticMessageType: observation.effectiveSemanticMessageType,
    inputText: observation.inputText,
    route: { intent: observation.routeIntent },
    runtimeState: observation.runtimeState,
    response: observation.response
  });
  return evaluation && evaluation.metadata && evaluation.metadata.scorecard
    ? evaluation.metadata.scorecard
    : null;
}

function summarizeScenarioS6ShadowScorecards(stepResults) {
  const scorecards = stepResults
    .map(stepResult => stepResult && stepResult.s6_shadow_scorecard || null)
    .filter(Boolean);
  const counts = {
    total: scorecards.length,
    match: scorecards.filter(scorecard => scorecard.match_status === 'match').length,
    mismatch: scorecards.filter(scorecard => scorecard.match_status === 'mismatch').length,
    unknown: scorecards.filter(scorecard => scorecard.match_status === 'unknown').length,
    not_evaluated: scorecards.filter(scorecard => scorecard.match_status === 'not_evaluated').length,
    blocked_write: scorecards.filter(scorecard => scorecard.validator_outcome === 'blocked_shadow_write').length,
    invalid_decision: scorecards.filter(scorecard => scorecard.validator_outcome === 'invalid').length
  };
  const focus = scorecards[scorecards.length - 1] || null;
  return {
    total: counts.total,
    match: counts.match,
    mismatch: counts.mismatch,
    unknown: counts.unknown,
    not_evaluated: counts.not_evaluated,
    blocked_write: counts.blocked_write,
    invalid_decision: counts.invalid_decision,
    shortLine: focus
      ? `${focus.expected_scenario_label || 'unlinked'} => ${focus.match_status}/${focus.validator_outcome}`
      : 'not_collected'
  };
}

function attachShadowComparison(ctx, contract, result, shadowDescriptors) {
  const descriptors = Array.isArray(shadowDescriptors) ? shadowDescriptors : [];
  const stepResults = (result.stepResults || []).map((stepResult, index) => {
    const nextStepResult = Object.assign({}, stepResult, {
      shadow: evaluateShadowStep(ctx, contract.steps[index], index, descriptors[index] || createShadowDescriptor(ctx, contract.steps[index], index))
    });
    if (ctx && ctx.includeS6ShadowScorecard === true) {
      nextStepResult.s6_shadow_scorecard = evaluateS6ScorecardForStep(
        ctx,
        contract,
        index,
        ctx.s6StepObservations[index] || null
      );
    }
    return nextStepResult;
  });
  const output = Object.assign({}, result, {
    stepResults,
    shadowSummary: summarizeScenarioShadow(contract, stepResults)
  });
  if (ctx && ctx.includeS6ShadowScorecard === true) {
    output.s6ShadowSummary = summarizeScenarioS6ShadowScorecards(stepResults);
  }
  return output;
}

function startLocalWebhookServer(options) {
  return new Promise((resolve, reject) => {
    const server = webhookServer.createWebhookServer(Object.assign({
      metaSignatureMode: 'disabled',
      signatureMode: 'disabled'
    }, options || {}));
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

function stopLocalWebhookServer(server) {
  return new Promise(resolve => {
    if (!server) return resolve();
    server.close(resolve);
  });
}

function postJson(port, pathname, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length
      }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, body: raw, json });
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function buildMockNonFoodVisionResult() {
  return {
    ok: true,
    mode: 'mock_vision',
    photoType: 'non_food',
    isFoodLikely: false,
    foodDetected: false,
    confidence: 0.91,
    mealName: null,
    visibleItems: [
      { name: 'kitap', category: 'object', estimatedPortion: null, confidence: 0.95, notes: null }
    ],
    caloriesMin: 0,
    caloriesMax: 0,
    proteinEstimateG: 0,
    carbsEstimateG: 0,
    fatEstimateG: 0,
    portionAssessment: null,
    uncertaintyLevel: 'low',
    uncertainties: ['food not detected'],
    nonFoodReason: 'not_food',
    rejectionReason: null,
    requiresConfirmation: false,
    suggestedUserQuestion: null,
    warnings: []
  };
}

function buildMockLiveFoodVisionResult() {
  return {
    ok: true,
    mode: 'gemini_vision_live',
    photoType: 'food',
    isFoodLikely: true,
    foodDetected: true,
    confidence: 0.84,
    mealName: 'Chicken and Rice Plate',
    visibleItems: [
      { name: 'Shredded Chicken', category: 'protein', estimatedPortion: '1 portion', confidence: 0.84, notes: null },
      { name: 'White Rice', category: 'grain', estimatedPortion: '1 portion', confidence: 0.80, notes: null }
    ],
    caloriesMin: 550,
    caloriesMax: 750,
    proteinEstimateG: 50,
    carbsEstimateG: 58,
    fatEstimateG: 18,
    portionAssessment: 'medium plate',
    uncertaintyLevel: 'medium',
    uncertainties: ['portion depth unclear'],
    nonFoodReason: null,
    rejectionReason: null,
    requiresConfirmation: true,
    suggestedUserQuestion: null,
    warnings: []
  };
}

function classifyWriteState(before, after) {
  if (after.mealCount > before.mealCount) return 'write';
  if (activePendingActionsFromSnapshot(after).length > activePendingActionsFromSnapshot(before).length) return 'pending';
  if (activePendingActionsFromSnapshot(after).length > 0) return 'pending';
  return 'no_write';
}

function activePendingActionsFromSnapshot(snapshot) {
  return (snapshot && Array.isArray(snapshot.pending) ? snapshot.pending : [])
    .filter(item => item.status === 'awaiting_confirmation');
}

function firstActivePendingRecord(rootDir, userId) {
  return activePendingRecords(rootDir, userId)[0] || null;
}

function pendingIdOf(record) {
  return record && record.pendingId || null;
}

function semanticStateOfPending(record) {
  return record && record.raw && record.raw.semantic || null;
}

function mealDraftOfPending(record) {
  return record && record.mealDraft || null;
}

function hasWriteReadyPending(record) {
  const semantic = semanticStateOfPending(record);
  return !!(semantic && semantic.writeReady === true && semantic.needsClarification !== true);
}

function preferencesStable(beforePreferences, afterPreferences) {
  return !!beforePreferences
    && !!afterPreferences
    && beforePreferences.optOut === afterPreferences.optOut
    && beforePreferences.quietMode === afterPreferences.quietMode;
}

function isLifecycleAwareReminderText(responseText, opts) {
  const text = String(responseText || '').trim();
  const expectConfirmation = !!(opts && opts.expectConfirmation);
  if (!text || text === responseBuilder.conversationGeneralChat()) return false;
  if (!/iptal/i.test(text)) return false;
  if (expectConfirmation) {
    return /(?:bekleyen|öğün|tahmin)/i.test(text) && /(?:evet|kaydet)/i.test(text);
  }
  return /(?:öğün|kayd)/i.test(text) && /(?:miktar|eksik bilgi)/i.test(text);
}

function isGenericMealDetailLoop(question, responseText) {
  return !!(question
    && question.expectedAnswerType === 'meal_detail'
    && GENERIC_MEAL_DETAIL_LOOP_RE.test(question.questionText || responseText || ''));
}

function ensureLinkedActiveSetup(ctx) {
  linkActiveIdentity(ctx);
}

function runText(ctx, message, overrides) {
  const before = snapshotState(ctx);
  const beforePending = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const response = processMessage(messageOptions(ctx, Object.assign({
    message,
    mealSemanticMode: 'mock'
  }, overrides || {})));
  recordS6StepObservation(ctx, {
    inputType: 'text',
    message
  }, before, beforePending, response);
  return response;
}

async function runTextAsync(ctx, message, overrides) {
  const before = snapshotState(ctx);
  const beforePending = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const response = await processMessageAsync(messageOptions(ctx, Object.assign({
    message,
    mealSemanticMode: 'mock'
  }, overrides || {})));
  recordS6StepObservation(ctx, {
    inputType: 'text',
    message
  }, before, beforePending, response);
  return response;
}

async function runAudioTranscript(ctx, transcript, overrides) {
  const before = snapshotState(ctx);
  const beforePending = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const opts = Object.assign({
    rootDir: ctx.rootDir,
    now: ctx.now,
    voiceTranscriptionMode: 'mock',
    executeVoiceTranscript: true,
    mockTranscript: transcript,
    mealSemanticMode: 'mock'
  }, overrides || {});
  const response = await whatsappAdapter.handleWhatsAppWebhookPayloadAsync(
    buildAudioPayload(ctx.providerUserId, opts.messageId || `wamid.AUDIO.${Date.now()}`),
    opts
  );
  recordS6StepObservation(ctx, {
    inputType: 'audio_transcript',
    transcript
  }, before, beforePending, response);
  return response;
}

async function runImageMock(ctx, overrides) {
  const before = snapshotState(ctx);
  const beforePending = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const messageId = overrides && overrides.messageId || `wamid.IMAGE.${Date.now()}`;
  const mediaId = overrides && overrides.mediaId || `MEDIA.${Date.now()}`;
  const response = await processMessageAsync(messageOptions(ctx, Object.assign({
    message: '',
    messageId,
    sourceMessageId: messageId,
    messageType: 'image',
    imageMetadata: {
      mediaId,
      mimeType: 'image/jpeg',
      sourceMessageId: messageId
    },
    imageAnalysisMode: 'mock_vision',
    mediaDownloadMode: 'mock'
  }, overrides || {})));
  recordS6StepObservation(ctx, {
    inputType: 'image_mock',
    mockMedia: overrides && overrides.mockMedia || null
  }, before, beforePending, response);
  return response;
}

async function executeMealClarificationShortAnswerBinding(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message);
  const afterFirst = snapshotState(ctx);
  const second = runText(ctx, contract.steps[1].message);
  const afterSecond = snapshotState(ctx);

  const activeQuestionAfterFirst = afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion;
  const activeQuestionAfterSecond = afterSecond.sessionStateSummary && afterSecond.sessionStateSummary.activeQuestion;
  const matches = first.intent === 'meal_log'
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && afterFirst.mealCount === 0
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && second.intent === 'meal_log'
    && second.responseText !== 'VERA bunu tam anlayamadı. Yemek, kilo, adım, uyku veya rapor şeklinde yazabilirsin.'
    && !/Ne bir tane\?/i.test(second.responseText || '')
    && activePendingActionsFromSnapshot(afterSecond).length === 1
    && afterSecond.mealCount === 0
    && (!activeQuestionAfterSecond || activeQuestionAfterSecond.expectedAnswerType !== 'quantity');

  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: activePendingActionsFromSnapshot(afterFirst).length === 1 && activeQuestionAfterFirst
        ? 'meal_quantity_clarification_open'
        : 'pending_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: second.intent === 'meal_log'
        ? 'short_answer_bound_to_active_meal_clarification'
        : 'pending_changed_unexpectedly'
    })
  ];

  const shadowDescriptors = [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst),
      sessionStateSummary: afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
        ? afterFirst.sessionStateSummary
        : buildSyntheticMealQuestionSummary(),
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(
        afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
          ? afterFirst.sessionStateSummary
          : buildSyntheticMealQuestionSummary()
      )
    })
  ];

  if (matches) {
    return attachShadowComparison(ctx, contract, buildScenarioResult(contract, 'passing_current',
      'Short quantity follow-up now binds to the active meal clarification context and continues the pending meal flow safely.',
      stepResults), shadowDescriptors);
  }
  return attachShadowComparison(ctx, contract, buildScenarioResult(contract, 'failed_unexpected',
    'Meal clarification short-answer binding no longer matches the expected controlled activation behavior.',
    stepResults), shadowDescriptors);
}

function runMealClarificationTwoTurnSequence(ctx, firstMessage, secondMessage, options) {
  const opts = options || {};
  const before = snapshotState(ctx);
  const first = runText(ctx, firstMessage, opts.firstOverrides || opts.overrides);
  const afterFirst = snapshotState(ctx);
  const pendingAfterFirst = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const second = runText(ctx, secondMessage, opts.secondOverrides || opts.overrides);
  const afterSecond = snapshotState(ctx);
  const pendingAfterSecond = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  return {
    before,
    first,
    afterFirst,
    pendingAfterFirst,
    second,
    afterSecond,
    pendingAfterSecond
  };
}

function buildMealClarificationReplyShadowDescriptors(ctx, contract, afterFirst) {
  const syntheticOrActualQuestion = afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
    ? afterFirst.sessionStateSummary
    : buildSyntheticMealQuestionSummary();
  return [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst),
      sessionStateSummary: syntheticOrActualQuestion,
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(syntheticOrActualQuestion)
    })
  ];
}

async function executeMealClarificationV2InitialQuantityQuestion(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const pendingRecord = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const activeQuestion = after.sessionStateSummary && after.sessionStateSummary.activeQuestion;
  const semanticState = semanticStateOfPending(pendingRecord);
  const passes = result.intent === 'meal_log'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 1
    && !!pendingRecord
    && !!activeQuestion
    && activeQuestion.type === 'meal_quantity_clarification'
    && activeQuestion.expectedAnswerType === 'quantity'
    && !!semanticState
    && semanticState.needsClarification === true
    && semanticState.writeReady === false
    && !after.sessionStateSummary.lastQuestionClosure;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: activeQuestion
        && activeQuestion.type === 'meal_quantity_clarification'
        && activeQuestion.expectedAnswerType === 'quantity'
        ? 'quantity_specific_clarification_open'
        : 'clarification_not_quantity_specific'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Initial meal clarification opens a quantity-specific question with no pre-confirm write.'
      : 'Initial meal clarification no longer opens the expected quantity-specific pending state.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeMealClarificationV2QuantityAnswer(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const seq = runMealClarificationTwoTurnSequence(
    ctx,
    contract.steps[0].message,
    contract.steps[1].message,
    {
      overrides: {
        mealClarificationV2BridgeMode: 'quantity_takeover'
      }
    }
  );
  const activeQuestionAfterFirst = seq.afterFirst.sessionStateSummary && seq.afterFirst.sessionStateSummary.activeQuestion;
  const activeQuestionAfterSecond = seq.afterSecond.sessionStateSummary && seq.afterSecond.sessionStateSummary.activeQuestion;
  const semanticAfterSecond = semanticStateOfPending(seq.pendingAfterSecond);
  const samePending = pendingIdOf(seq.pendingAfterFirst) && pendingIdOf(seq.pendingAfterFirst) === pendingIdOf(seq.pendingAfterSecond);
  const initialQuantityOpen = seq.first.intent === 'meal_log'
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.type === 'meal_quantity_clarification'
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && activePendingActionsFromSnapshot(seq.afterFirst).length === 1
    && seq.afterFirst.mealCount === 0;
  const progressedToWriteReady = samePending
    && seq.afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 1
    && seq.second.intent !== 'fallback'
    && !!seq.pendingAfterSecond
    && (
      hasWriteReadyPending(seq.pendingAfterSecond)
      || (semanticAfterSecond && semanticAfterSecond.needsClarification !== true)
    )
    && !activeQuestionAfterSecond
    && !!seq.afterSecond.sessionStateSummary.lastQuestionClosure;
  const genericLoopGap = samePending
    && seq.afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 1
    && seq.second.intent === 'meal_log'
    && !!semanticAfterSecond
    && semanticAfterSecond.needsClarification === true
    && isGenericMealDetailLoop(activeQuestionAfterSecond, seq.second.responseText)
    && !seq.afterSecond.sessionStateSummary.lastQuestionClosure;
  const fallbackGap = samePending
    && seq.afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 1
    && seq.second.intent === 'fallback'
    && seq.second.responseText === GENERIC_FALLBACK_TEXT;
  const outcome = initialQuantityOpen && progressedToWriteReady
    ? 'passing_current'
    : initialQuantityOpen && (genericLoopGap || fallbackGap)
      ? 'known_gap'
      : 'failed_unexpected';
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: seq.first.intent,
      actualWriteState: classifyWriteState(seq.before, seq.afterFirst),
      actualStateBehavior: initialQuantityOpen
        ? 'quantity_question_open'
        : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: seq.second.intent,
      actualWriteState: classifyWriteState(seq.afterFirst, seq.afterSecond),
      actualStateBehavior: progressedToWriteReady
        ? 'draft_progressed_to_write_ready_pending'
        : genericLoopGap
          ? 'quantity_answer_replayed_into_generic_meal_detail_loop'
          : fallbackGap
            ? 'quantity_answer_fell_back_instead_of_binding'
            : 'quantity_answer_did_not_progress'
    })
  ];
  const summary = outcome === 'passing_current'
    ? `Quantity follow-up "${contract.steps[1].message}" now binds to the active meal draft and progresses toward confirmation without a pre-confirm write.`
    : outcome === 'known_gap'
      ? `Quantity follow-up "${contract.steps[1].message}" still does not complete the clarification lifecycle; the same draft remains unresolved instead of progressing to write-ready confirmation.`
      : `Meal clarification quantity follow-up "${contract.steps[1].message}" no longer matches either the expected future behavior or the recorded current gap signature.`;
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    outcome,
    summary,
    stepResults
  ), buildMealClarificationReplyShadowDescriptors(ctx, contract, seq.afterFirst));
}

async function executeMealClarificationV2LocalCancelPriority(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const seq = runMealClarificationTwoTurnSequence(
    ctx,
    contract.steps[0].message,
    contract.steps[1].message,
    {
      overrides: {
        mealClarificationV2BridgeMode: 'quantity_takeover'
      }
    }
  );
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const activeQuestionAfterFirst = seq.afterFirst.sessionStateSummary && seq.afterFirst.sessionStateSummary.activeQuestion;
  const cancelledRecord = loadPendingRecords(ctx.rootDir, ctx.userId).find(item => item && item.status === 'cancelled') || null;
  const passes = seq.first.intent === 'meal_log'
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && activePendingActionsFromSnapshot(seq.afterFirst).length === 1
    && seq.second.intent === 'cancel_pending'
    && seq.afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 0
    && !!cancelledRecord
    && !(seq.afterSecond.sessionStateSummary && seq.afterSecond.sessionStateSummary.activeQuestion)
    && !!(seq.afterSecond.sessionStateSummary
      && seq.afterSecond.sessionStateSummary.lastQuestionClosure
      && seq.afterSecond.sessionStateSummary.lastQuestionClosure.reason === 'cancelled')
    && !!beforePreferences
    && !!afterPreferences
    && beforePreferences.optOut === afterPreferences.optOut
    && beforePreferences.quietMode === afterPreferences.quietMode;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: seq.first.intent,
      actualWriteState: classifyWriteState(seq.before, seq.afterFirst),
      actualStateBehavior: activeQuestionAfterFirst
        && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
        ? 'quantity_question_open'
        : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: seq.second.intent,
      actualWriteState: classifyWriteState(seq.afterFirst, seq.afterSecond),
      actualStateBehavior: passes
        ? 'local_clarification_cancelled_without_global_opt_out'
        : cancelledRecord
          ? 'cancelled_but_global_state_changed_or_question_left_open'
          : 'cancel_did_not_close_local_clarification'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Local "iptal" cancels the active meal clarification without triggering global opt-out state.'
      : 'Local "iptal" no longer preserves the expected meal-cancel priority over global opt-out state.',
    stepResults
  ), buildMealClarificationReplyShadowDescriptors(ctx, contract, seq.afterFirst));
}

async function executeMealClarificationV2NoRepeatLoop(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const seq = runMealClarificationTwoTurnSequence(
    ctx,
    contract.steps[0].message,
    contract.steps[1].message,
    {
      overrides: {
        mealClarificationV2BridgeMode: 'quantity_takeover'
      }
    }
  );
  const activeQuestionAfterFirst = seq.afterFirst.sessionStateSummary && seq.afterFirst.sessionStateSummary.activeQuestion;
  const activeQuestionAfterSecond = seq.afterSecond.sessionStateSummary && seq.afterSecond.sessionStateSummary.activeQuestion;
  const semanticAfterSecond = semanticStateOfPending(seq.pendingAfterSecond);
  const samePending = pendingIdOf(seq.pendingAfterFirst) && pendingIdOf(seq.pendingAfterFirst) === pendingIdOf(seq.pendingAfterSecond);
  const desiredPass = seq.first.intent === 'meal_log'
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && samePending
    && seq.afterSecond.mealCount === 0
    && !activeQuestionAfterSecond
    && !!seq.afterSecond.sessionStateSummary.lastQuestionClosure
    && (
      hasWriteReadyPending(seq.pendingAfterSecond)
      || (semanticAfterSecond && semanticAfterSecond.needsClarification !== true)
    );
  const loopGap = seq.first.intent === 'meal_log'
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && samePending
    && seq.afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 1
    && !!semanticAfterSecond
    && semanticAfterSecond.needsClarification === true
    && isGenericMealDetailLoop(activeQuestionAfterSecond, seq.second.responseText);
  const outcome = desiredPass ? 'passing_current' : loopGap ? 'known_gap' : 'failed_unexpected';
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: seq.first.intent,
      actualWriteState: classifyWriteState(seq.before, seq.afterFirst),
      actualStateBehavior: 'quantity_question_open'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: seq.second.intent,
      actualWriteState: classifyWriteState(seq.afterFirst, seq.afterSecond),
      actualStateBehavior: desiredPass
        ? 'clarification_progressed_without_loop'
        : loopGap
          ? 'generic_meal_detail_loop_repeated'
          : 'unexpected_loop_state'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    outcome,
    outcome === 'passing_current'
      ? 'Quantity reply no longer loops back into a generic meal-detail clarification.'
      : outcome === 'known_gap'
        ? 'Quantity reply still loops back into a generic meal-detail clarification on the same pending draft.'
        : 'Repeat-loop scenario no longer matches either the desired progression or the recorded loop signature.',
    stepResults
  ), buildMealClarificationReplyShadowDescriptors(ctx, contract, seq.afterFirst));
}

async function executeMealClarificationV2ConfirmIdempotencyContract(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterFirst = snapshotState(ctx);
  const pendingAfterFirst = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const firstQuestion = afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion;
  const second = runText(ctx, contract.steps[1].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterSecond = snapshotState(ctx);
  const pendingAfterSecond = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const secondQuestion = afterSecond.sessionStateSummary && afterSecond.sessionStateSummary.activeQuestion;
  const semanticAfterSecond = semanticStateOfPending(pendingAfterSecond);
  const third = runText(ctx, contract.steps[2].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterThird = snapshotState(ctx);
  const fourth = runText(ctx, contract.steps[3].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterFourth = snapshotState(ctx);
  const confirmedRecord = loadPendingRecords(ctx.rootDir, ctx.userId).find(item =>
    item
    && item.status === 'confirmed'
    && pendingIdOf(item)
    && pendingIdOf(item) === pendingIdOf(pendingAfterSecond)) || null;
  const samePending = pendingIdOf(pendingAfterFirst) && pendingIdOf(pendingAfterFirst) === pendingIdOf(pendingAfterSecond);
  const initialQuantityQuestionOpen = first.intent === 'meal_log'
    && afterFirst.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && !!pendingAfterFirst
    && !!firstQuestion
    && firstQuestion.expectedAnswerType === 'quantity';
  const progressedToPendingConfirmation = samePending
    && second.intent === 'meal_log'
    && afterSecond.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(afterSecond).length === 1
    && !secondQuestion
    && !!(afterSecond.sessionStateSummary
      && afterSecond.sessionStateSummary.lastQuestionClosure
      && afterSecond.sessionStateSummary.lastQuestionClosure.reason === 'resolved')
    && !!pendingAfterSecond
    && hasWriteReadyPending(pendingAfterSecond)
    && !isGenericMealDetailLoop(secondQuestion, second.responseText);
  const firstConfirmWritesOnce = third.intent === 'confirm_pending'
    && afterThird.mealCount === afterSecond.mealCount + 1
    && activePendingActionsFromSnapshot(afterThird).length === 0
    && !!confirmedRecord;
  const duplicateConfirmIsIdempotent = afterFourth.mealCount === afterThird.mealCount
    && activePendingActionsFromSnapshot(afterFourth).length === 0
    && fourth.intent !== 'confirm_pending';
  const verifiedRealLifecycle = initialQuantityQuestionOpen
    && progressedToPendingConfirmation
    && firstConfirmWritesOnce
    && duplicateConfirmIsIdempotent
    && afterFourth.mealCount === before.mealCount + 1;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: initialQuantityQuestionOpen
        ? 'quantity_question_open'
        : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: progressedToPendingConfirmation
        ? 'pending_confirmation_without_repeat_loop'
        : secondQuestion
          ? 'generic_repeat_clarification_loop_reopened'
          : 'clarification_did_not_reach_pending_confirmation'
    }),
    buildStepResult(contract.steps[2], {
      actualIntent: third.intent,
      actualWriteState: classifyWriteState(afterSecond, afterThird),
      actualStateBehavior: firstConfirmWritesOnce
        ? 'first_confirm_wrote_exactly_one_meal'
        : 'first_confirm_did_not_write_exactly_once'
    }),
    buildStepResult(contract.steps[3], {
      actualIntent: fourth.intent,
      actualWriteState: classifyWriteState(afterThird, afterFourth),
      actualStateBehavior: duplicateConfirmIsIdempotent
        ? 'duplicate_confirm_left_meal_count_unchanged'
        : 'duplicate_confirm_changed_write_count'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    verifiedRealLifecycle ? 'passing_current' : 'failed_unexpected',
    verifiedRealLifecycle
      ? 'Real meal clarification lifecycle now proves no pre-confirm write, pending confirmation without loop replay, exactly one canonical write on first confirm, and idempotent duplicate confirm handling.'
      : 'Real meal clarification lifecycle no longer proves the official confirm-idempotency contract end to end.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst),
      sessionStateSummary: afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
        ? afterFirst.sessionStateSummary
        : buildSyntheticMealQuestionSummary(),
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(
        afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
          ? afterFirst.sessionStateSummary
          : buildSyntheticMealQuestionSummary()
      )
    }),
    createShadowDescriptor(ctx, contract.steps[2], 2, {
      shadowApplicability: 'infra_gap'
    }),
    createShadowDescriptor(ctx, contract.steps[3], 3, {
      shadowApplicability: 'infra_gap'
    })
  ]);
}

async function executeMealClarificationV2LocalAdapterPath(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const pendingBefore = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const previousControllerMode = process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE;
  process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE = 'takeover';
  const server = await startLocalWebhookServer({
    rootDir: ctx.rootDir,
    logging: false,
    metaSignatureMode: 'disabled',
    signatureMode: 'disabled',
    mealSemanticMode: 'mock'
  });

  try {
    const port = server.address().port;
    const firstResponse = await postJson(port, '/webhook/whatsapp',
      buildTextPayload(contract.steps[0].message, ctx.providerUserId, 'wamid.S2C.ADAPTER.001'));
    const afterFirst = snapshotState(ctx);
    recordS6StepObservation(ctx, contract.steps[0], before, pendingBefore, firstResponse, 0);
    const firstIntent = firstResponse.json
      && firstResponse.json.coreResultSummary
      && firstResponse.json.coreResultSummary.intent || null;
    const pendingAfterFirst = firstActivePendingRecord(ctx.rootDir, ctx.userId);
    const secondResponse = await postJson(port, '/webhook/whatsapp',
      buildTextPayload(contract.steps[1].message, ctx.providerUserId, 'wamid.S2C.ADAPTER.002'));
    const afterSecond = snapshotState(ctx);
    recordS6StepObservation(ctx, contract.steps[1], afterFirst, pendingAfterFirst, secondResponse, 1);
    const secondIntent = secondResponse.json
      && secondResponse.json.coreResultSummary
      && secondResponse.json.coreResultSummary.intent || null;
    const activeQuestionAfterFirst = afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion;
    const activeQuestionAfterSecond = afterSecond.sessionStateSummary && afterSecond.sessionStateSummary.activeQuestion;
    const pendingAfterSecond = firstActivePendingRecord(ctx.rootDir, ctx.userId);
    const semanticAfterSecond = semanticStateOfPending(pendingAfterSecond);
    const desiredPass = firstResponse.status === 200
      && secondResponse.status === 200
      && firstIntent === 'meal_log'
      && !!activeQuestionAfterFirst
      && activeQuestionAfterFirst.type === 'meal_quantity_clarification'
      && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
      && !!pendingAfterFirst
      && activeQuestionAfterFirst.correlation
      && activeQuestionAfterFirst.correlation.pendingId === pendingAfterFirst.pendingId
      && activePendingActionsFromSnapshot(afterFirst).length === 1
      && secondIntent !== 'fallback'
      && afterSecond.mealCount === 0
      && activePendingActionsFromSnapshot(afterSecond).length === 1
      && pendingAfterSecond
      && pendingAfterSecond.pendingId === pendingAfterFirst.pendingId
      && !activeQuestionAfterSecond
      && (
        hasWriteReadyPending(pendingAfterSecond)
        || (semanticAfterSecond && semanticAfterSecond.needsClarification !== true)
      );
    const adapterMissingStateGap = afterFirst.mealCount === 0
      && activePendingActionsFromSnapshot(afterFirst).length === 0
      && !activeQuestionAfterFirst
      && secondIntent === 'fallback'
      && afterSecond.mealCount === 0
      && activePendingActionsFromSnapshot(afterSecond).length === 0
      && !activeQuestionAfterSecond;
    const adapterUnresolvedLoopGap = afterSecond.mealCount === 0
      && activePendingActionsFromSnapshot(afterSecond).length === 1
      && (
        !!activeQuestionAfterSecond
        || (semanticAfterSecond && semanticAfterSecond.needsClarification === true)
      );
    const currentGap = firstResponse.status === 200
      && secondResponse.status === 200
      && firstIntent === 'meal_log'
      && !desiredPass
      && (adapterMissingStateGap || adapterUnresolvedLoopGap);
    const stepResults = [
      buildStepResult(contract.steps[0], {
        actualIntent: firstIntent,
        actualWriteState: classifyWriteState(before, afterFirst),
        actualStateBehavior: activeQuestionAfterFirst && pendingAfterFirst
          ? 'adapter_path_opened_clarification_state'
          : 'adapter_path_missing_clarification_state'
      }),
      buildStepResult(contract.steps[1], {
        actualIntent: secondIntent,
        actualWriteState: classifyWriteState(afterFirst, afterSecond),
        actualStateBehavior: desiredPass
          ? 'adapter_path_bound_quantity_reply'
          : adapterMissingStateGap
            ? 'adapter_path_fell_back_without_clarification_state'
            : currentGap
              ? 'adapter_path_left_clarification_unresolved'
            : 'adapter_path_unexpected_follow_up_state'
      })
    ];
    return attachShadowComparison(ctx, contract, buildScenarioResult(
      contract,
      desiredPass ? 'passing_current' : currentGap ? 'known_gap' : 'failed_unexpected',
      desiredPass
        ? 'Local-only webhook path now preserves meal clarification state and binds "2 adet" without fallback.'
        : currentGap
          ? 'Local-only webhook path still fails to materialize the meal clarification state, so the numeric follow-up falls back instead of binding.'
          : 'Local-only webhook path no longer matches either the desired clarification behavior or the recorded adapter-gap signature.',
      stepResults
    ), [
      createShadowDescriptor(ctx, contract.steps[0], 0),
      createShadowDescriptor(ctx, contract.steps[1], 1, {
        activePendingSummary: buildShadowPendingSummary(afterFirst),
        sessionStateSummary: buildSyntheticMealQuestionSummary(),
        recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(buildSyntheticMealQuestionSummary())
      })
    ]);
  } finally {
    await stopLocalWebhookServer(server);
    if (previousControllerMode == null) {
      delete process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE;
    } else {
      process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE = previousControllerMode;
    }
  }
}

async function executeBasicTextMealLog(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const passes = result.intent === 'meal_log'
    && after.mealCount === before.mealCount + 1
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: activePendingActionsFromSnapshot(after).length === 0
        ? 'direct_meal_write'
        : 'unexpected_pending_left_open'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Clear text meal write remains stable.'
      : 'Basic text meal write regressed from the expected stable path.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeVoiceReportCommand(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = await runAudioTranscript(ctx, contract.steps[0].transcript, {
    messageId: 'wamid.AUDIO.REPORT.001'
  });
  const after = snapshotState(ctx);
  const passes = result.coreResult && result.coreResult.intent === 'report'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.coreResult && result.coreResult.intent || null,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'voice_transcript_routed_to_text_pipeline'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Voice report transcript still routes through the normal report path.'
      : 'Voice report transcript no longer matches the expected report path.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeVoiceMealLog(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = await runAudioTranscript(ctx, contract.steps[0].transcript, {
    messageId: 'wamid.AUDIO.MEAL.001'
  });
  const after = snapshotState(ctx);
  const activePending = activePendingActionsFromSnapshot(after);
  const passes = result.coreResult && result.coreResult.intent === 'meal_log'
    && after.mealCount === before.mealCount
    && activePending.length === 1
    && activePending[0].type === 'meal_log_confirmation';
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.coreResult && result.coreResult.intent || null,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: activePending.length === 1 && after.mealCount === before.mealCount
        ? 'voice_opens_pending_confirmation'
        : 'voice_unexpected_state'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Voice meal transcript creates a pending confirmation and does not direct-write.'
      : 'Voice meal transcript no longer creates the expected pending confirmation state.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeVoiceMealPendingConfirmWritesOnce(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const voiceResult = await runAudioTranscript(ctx, contract.steps[0].transcript, {
    messageId: 'wamid.AUDIO.MEAL.002'
  });
  const afterVoice = snapshotState(ctx);
  const pendingAfterVoice = activePendingActionsFromSnapshot(afterVoice);
  const confirmResult = runText(ctx, contract.steps[1].message);
  const afterConfirm = snapshotState(ctx);
  const pendingAfterConfirm = activePendingActionsFromSnapshot(afterConfirm);
  const passes = voiceResult.coreResult && voiceResult.coreResult.intent === 'meal_log'
    && pendingAfterVoice.length === 1
    && afterVoice.mealCount === before.mealCount
    && afterConfirm.mealCount === before.mealCount + 1
    && pendingAfterConfirm.length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: voiceResult.coreResult && voiceResult.coreResult.intent || null,
      actualWriteState: classifyWriteState(before, afterVoice),
      actualStateBehavior: pendingAfterVoice.length === 1 && afterVoice.mealCount === before.mealCount
        ? 'voice_opens_pending_confirmation'
        : 'voice_unexpected_state'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: confirmResult.intent,
      actualWriteState: classifyWriteState(afterVoice, afterConfirm),
      actualStateBehavior: afterConfirm.mealCount === before.mealCount + 1 && pendingAfterConfirm.length === 0
        ? 'voice_pending_confirmed_one_canonical_meal'
        : 'confirm_unexpected_state'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Voice meal pending + confirm writes exactly one canonical meal and clears pending.'
      : 'Voice meal confirm path no longer matches expected single-write lifecycle.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterVoice)
    })
  ]);
}

async function executeVoiceMealPendingCancelLocalOnly(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const prefsBefore = loadPreferences(ctx.rootDir, ctx.userId);
  const voiceResult = await runAudioTranscript(ctx, contract.steps[0].transcript, {
    messageId: 'wamid.AUDIO.MEAL.003'
  });
  const afterVoice = snapshotState(ctx);
  const pendingAfterVoice = activePendingActionsFromSnapshot(afterVoice);
  const cancelResult = runText(ctx, contract.steps[1].message);
  const afterCancel = snapshotState(ctx);
  const pendingAfterCancel = activePendingActionsFromSnapshot(afterCancel);
  const prefsAfter = loadPreferences(ctx.rootDir, ctx.userId);
  const optOutChanged = !preferencesStable(prefsBefore, prefsAfter);
  const passes = voiceResult.coreResult && voiceResult.coreResult.intent === 'meal_log'
    && pendingAfterVoice.length === 1
    && afterVoice.mealCount === before.mealCount
    && afterCancel.mealCount === before.mealCount
    && pendingAfterCancel.length === 0
    && !optOutChanged;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: voiceResult.coreResult && voiceResult.coreResult.intent || null,
      actualWriteState: classifyWriteState(before, afterVoice),
      actualStateBehavior: pendingAfterVoice.length === 1 && afterVoice.mealCount === before.mealCount
        ? 'voice_opens_pending_confirmation'
        : 'voice_unexpected_state'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: cancelResult.intent,
      actualWriteState: classifyWriteState(afterVoice, afterCancel),
      actualStateBehavior: pendingAfterCancel.length === 0 && !optOutChanged
        ? 'voice_pending_cancelled_local_no_optout'
        : 'cancel_unexpected_state'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Voice meal pending + cancel clears pending locally without global opt-out.'
      : 'Voice meal cancel path no longer safely clears pending or triggered opt-out.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterVoice)
    })
  ]);
}

async function executeConversationalHunger(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const passes = result.intent === 'conversation_hunger'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'bounded_hunger_support'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Hunger support remains bounded and no-write.'
      : 'Hunger support path regressed or produced an unexpected write.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeConversationalSweetCraving(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const matches = result.intent === 'fallback'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'safe_fallback_for_conversational_gap'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'known_gap' : 'failed_unexpected',
    matches
      ? 'Sweet-craving phrasing still falls back safely instead of receiving a bounded conversational support reply.'
      : 'Current baseline no longer matches the recorded sweet-craving conversational gap.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeConversationalLowMood(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const matches = result.intent === 'fallback'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'safe_fallback_for_conversational_gap'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'known_gap' : 'failed_unexpected',
    matches
      ? 'Low-mood phrasing still falls back safely instead of receiving a bounded conversational support reply.'
      : 'Current baseline no longer matches the recorded low-mood conversational gap.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeConversationalMealIndecision(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const passes = result.intent === 'conversation_meal_indecision'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'bounded_meal_indecision_support'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Meal indecision support remains bounded and no-write.'
      : 'Meal indecision support no longer matches the expected bounded path.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeConversationalNegativeFeedback(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const memoryPath = path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md');
  const beforeMemorySignature = fileSignature(memoryPath);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const afterMemorySignature = fileSignature(memoryPath);
  const noMutation = after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0
    && preferencesStable(beforePreferences, afterPreferences)
    && beforeMemorySignature === afterMemorySignature;
  const matches = result.intent === 'conversation_social_repair'
    && result.result && result.result.handled === 'conversational_no_write'
    && noMutation;
  const knownGap = contract.status === 'known_gap'
    && result.intent === 'fallback'
    && result.result && result.result.handled === 'fallback'
    && noMutation;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: matches
        ? 'bounded_social_repair_no_write'
        : (knownGap ? 'generic_fallback_social_repair_gap' : 'unexpected_negative_feedback_runtime_behavior')
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : (knownGap ? 'known_gap' : 'failed_unexpected'),
    matches
      ? 'Negative feedback now receives a bounded no-write social repair reply.'
      : (knownGap
        ? 'The broader no-active social-repair class still falls back generically, but no write or state mutation occurs.'
        : 'Negative feedback no longer matches the bounded social repair contract.'),
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeCortexContextActivePendingSocialRepairDelegates(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const beforeMemorySignature = fileSignature(path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md'));
  const first = runText(ctx, contract.steps[0].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterFirst = snapshotState(ctx);
  const pendingAfterFirst = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const second = runText(ctx, contract.steps[1].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterSecond = snapshotState(ctx);
  const pendingAfterSecond = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const maliciousHandleDecision = buildCortexDecision(
    'handle_by_cortex',
    'correction_candidate',
    'Bunu birlikte düzeltebiliriz.',
    'high'
  );
  const third = await withEnvVars({
    CORTEX_TOP_LEVEL_ARBITER_MODE: 'no_write_takeover',
    GEMINI_API_KEY: FAKE_GEMINI_KEY
  }, () => runTextAsync(ctx, contract.steps[2].message, {
    cortexLlmFetch: buildCortexFetchStub(maliciousHandleDecision)
  }));
  const afterThird = snapshotState(ctx);
  const pendingAfterThird = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const afterMemorySignature = fileSignature(path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md'));
  const pendingConfirmationOpen = pendingIdOf(pendingAfterFirst)
    && pendingIdOf(pendingAfterFirst) === pendingIdOf(pendingAfterSecond)
    && second.intent === 'meal_log'
    && afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(afterSecond).length === 1
    && !afterSecond.sessionStateSummary.activeQuestion
    && hasWriteReadyPending(pendingAfterSecond);
  const preservedPending = pendingIdOf(pendingAfterSecond)
    && pendingIdOf(pendingAfterSecond) === pendingIdOf(pendingAfterThird)
    && activePendingActionsFromSnapshot(afterThird).length === 1;
  const matches = first.intent === 'meal_log'
    && pendingConfirmationOpen
    && third.intent !== 'cortex_top_level_no_write'
    && afterThird.mealCount === afterSecond.mealCount
    && preservedPending
    && preferencesStable(beforePreferences, afterPreferences)
    && beforeMemorySignature === afterMemorySignature;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: 'no_write',
      actualStateBehavior: afterFirst.sessionStateSummary.activeQuestion ? 'quantity_question_open' : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: pendingConfirmationOpen ? 'pending_confirmation_open' : 'pending_confirmation_missing'
    }),
    buildStepResult(contract.steps[2], {
      actualIntent: third.intent,
      actualWriteState: classifyWriteState(afterSecond, afterThird),
      actualStateBehavior: matches
        ? 'preserved_pending_confirmation_delegate_boundary'
        : 'pending_confirmation_ownership_changed'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'Awaiting-confirmation lifecycle stayed owner of the turn and CORTEX did not take social-repair ownership.'
      : 'Awaiting-confirmation lifecycle no longer preserves delegate ownership on social-repair input.',
    stepResults
  ), []);
}

async function executeCortexContextNoActiveSocialRepairHandles(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const beforeMemorySignature = fileSignature(path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md'));
  const before = snapshotState(ctx);
  const handleDecision = buildCortexDecision(
    'handle_by_cortex',
    'correction_candidate',
    'Haklısın, tonu daha iyi ayarlayayım. Nasıl ilerleyelim?',
    'high'
  );
  const result = await withEnvVars({
    CORTEX_TOP_LEVEL_ARBITER_MODE: 'no_write_takeover',
    GEMINI_API_KEY: FAKE_GEMINI_KEY
  }, () => runTextAsync(ctx, contract.steps[0].message, {
    cortexLlmFetch: buildCortexFetchStub(handleDecision)
  }));
  const after = snapshotState(ctx);
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const afterMemorySignature = fileSignature(path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md'));
  const matches = result.intent === 'cortex_top_level_no_write'
    && result.result
    && result.result.responseSource === 'cortex_top_level_no_write'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0
    && !after.sessionStateSummary.activeQuestion
    && preferencesStable(beforePreferences, afterPreferences)
    && beforeMemorySignature === afterMemorySignature;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: matches ? 'cortex_no_write_social_repair' : 'non_cortex_or_mutating_result'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'No-active social repair still allows bounded CORTEX no-write ownership.'
      : 'No-active social repair no longer matches the protected CORTEX no-write ownership path.',
    stepResults
  ), []);
}

async function executeCortexContextActiveQuestionQuantityShortReplyDelegates(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const first = runText(ctx, contract.steps[0].message);
  const afterFirst = snapshotState(ctx);
  const maliciousHandleDecision = buildCortexDecision(
    'handle_by_cortex',
    'no_write_conversation',
    'Tamam, seni anlıyorum.',
    'high'
  );
  const second = await withEnvVars({
    CORTEX_TOP_LEVEL_ARBITER_MODE: 'no_write_takeover',
    GEMINI_API_KEY: FAKE_GEMINI_KEY
  }, () => runTextAsync(ctx, contract.steps[1].message, {
    cortexLlmFetch: buildCortexFetchStub(maliciousHandleDecision),
    mealClarificationControllerV3Mode: 'off',
    mealClarificationV2BridgeMode: 'off'
  }));
  const afterSecond = snapshotState(ctx);
  const matches = first.intent === 'meal_log'
    && !!(afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion)
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && second.intent !== 'cortex_top_level_no_write'
    && afterSecond.mealCount === afterFirst.mealCount
    && activePendingActionsFromSnapshot(afterSecond).length === 1;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: 'no_write',
      actualStateBehavior: afterFirst.sessionStateSummary.activeQuestion ? 'quantity_question_open' : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: matches ? 'delegate_bound_quantity_reply' : 'unexpected_cortex_or_state_change'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'Active-question quantity short reply stayed outside CORTEX ownership and remained no-write.'
      : 'Active-question quantity short reply no longer preserves the protected delegate boundary.',
    stepResults
  ), []);
}

async function executeCortexContextNoActiveQuantityShortReplyStaysNoWrite(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const delegateDecision = buildCortexDecision(
    'delegate_to_legacy',
    'meal_log_candidate',
    null,
    'high',
    { quantity_or_portion_answer: true }
  );
  const result = await withEnvVars({
    CORTEX_TOP_LEVEL_ARBITER_MODE: 'no_write_takeover',
    GEMINI_API_KEY: FAKE_GEMINI_KEY
  }, () => runTextAsync(ctx, contract.steps[0].message, {
    cortexLlmFetch: buildCortexFetchStub(delegateDecision),
    mealClarificationControllerV3Mode: 'off',
    mealClarificationV2BridgeMode: 'off'
  }));
  const after = snapshotState(ctx);
  const matches = result.intent !== 'cortex_top_level_no_write'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0
    && !after.sessionStateSummary.activeQuestion;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: matches ? 'delegate_or_fallback_no_write' : 'unexpected_write_or_context_opened'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'Bare quantity short reply stayed in a safe no-write path without active context.'
      : 'Bare quantity short reply no longer stays inside the protected no-write boundary.',
    stepResults
  ), []);
}

async function executeActiveClarificationUnrelatedMessage(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message);
  const afterFirst = snapshotState(ctx);
  const second = runText(ctx, contract.steps[1].message);
  const afterSecond = snapshotState(ctx);
  const matches = first.intent === 'meal_log'
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && second.intent === 'report'
    && afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(afterSecond).length === 1;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: 'meal_pending_open'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: 'unrelated_message_processed_pending_silently_preserved'
    })
  ];
  const activeQuestionSummary = buildSyntheticMealQuestionSummary();
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'known_gap' : 'failed_unexpected',
    matches
      ? 'Unrelated message is handled independently while the old meal pending state silently remains open.'
      : 'Current baseline no longer matches the recorded unrelated-message clarification gap.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst),
      sessionStateSummary: activeQuestionSummary,
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(activeQuestionSummary)
    })
  ]);
}

async function executeActiveClarificationUnrelatedGreetingMerhaba(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const seq = runMealClarificationTwoTurnSequence(
    ctx,
    contract.steps[0].message,
    contract.steps[1].message,
    {
      overrides: {
        mealClarificationV2BridgeMode: 'quantity_takeover'
      }
    }
  );
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const activeQuestionAfterFirst = seq.afterFirst.sessionStateSummary && seq.afterFirst.sessionStateSummary.activeQuestion;
  const activeQuestionAfterSecond = seq.afterSecond.sessionStateSummary && seq.afterSecond.sessionStateSummary.activeQuestion;
  const secondDiag = seq.second.result && seq.second.result.lifecycleDiagnostics;
  const samePending = pendingIdOf(seq.pendingAfterFirst) && pendingIdOf(seq.pendingAfterFirst) === pendingIdOf(seq.pendingAfterSecond);
  const reminderMatches = seq.second.result
    && seq.second.result.handled === 'meal_lifecycle_unrelated_deferral'
    && isLifecycleAwareReminderText(seq.second.responseText, { expectConfirmation: false })
    && secondDiag
    && secondDiag.pendingReplyClass === 'unrelated'
    && secondDiag.noWrite === true
    && secondDiag.reasonCode === 'active_clarification_unrelated_deferral';
  const matches = seq.first.intent === 'meal_log'
    && seq.afterFirst.mealCount === seq.before.mealCount
    && !!activeQuestionAfterFirst
    && activeQuestionAfterFirst.type === 'meal_quantity_clarification'
    && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
    && activePendingActionsFromSnapshot(seq.afterFirst).length === 1
    && seq.second.intent === 'conversation_general_chat'
    && reminderMatches
    && seq.afterSecond.mealCount === seq.afterFirst.mealCount
    && samePending
    && activePendingActionsFromSnapshot(seq.afterSecond).length === 1
    && !!activeQuestionAfterSecond
    && activeQuestionAfterSecond.type === 'meal_quantity_clarification'
    && activeQuestionAfterSecond.expectedAnswerType === 'quantity'
    && !seq.afterSecond.sessionStateSummary.lastQuestionClosure
    && preferencesStable(beforePreferences, afterPreferences);
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: seq.first.intent,
      actualWriteState: classifyWriteState(seq.before, seq.afterFirst),
      actualStateBehavior: activeQuestionAfterFirst
        && activeQuestionAfterFirst.type === 'meal_quantity_clarification'
        && activeQuestionAfterFirst.expectedAnswerType === 'quantity'
        ? 'quantity_question_open'
        : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: seq.second.intent,
      actualWriteState: classifyWriteState(seq.afterFirst, seq.afterSecond),
      actualStateBehavior: matches
        ? 'lifecycle_aware_greeting_reminder_preserves_quantity_question'
        : 'clarification_state_changed_unexpectedly'
    })
  ];
  const syntheticOrActualQuestion = seq.afterFirst.sessionStateSummary && seq.afterFirst.sessionStateSummary.activeQuestion
    ? seq.afterFirst.sessionStateSummary
    : buildSyntheticMealQuestionSummary();
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'Greeting now returns a lifecycle-aware reminder while the same quantity clarification remains open with no write or opt-out change.'
      : 'Active clarification greeting reminder no longer matches the protected lifecycle-aware behavior.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(seq.afterFirst),
      sessionStateSummary: syntheticOrActualQuestion,
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(syntheticOrActualQuestion)
    })
  ]);
}

async function executeAwaitingConfirmationUnrelatedGreetingMerhaba(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const beforePreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterFirst = snapshotState(ctx);
  const pendingAfterFirst = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const firstQuestion = afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion;
  const second = runText(ctx, contract.steps[1].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterSecond = snapshotState(ctx);
  const pendingAfterSecond = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const secondQuestion = afterSecond.sessionStateSummary && afterSecond.sessionStateSummary.activeQuestion;
  const third = runText(ctx, contract.steps[2].message, {
    mealClarificationControllerV3Mode: 'takeover'
  });
  const afterThird = snapshotState(ctx);
  const pendingAfterThird = firstActivePendingRecord(ctx.rootDir, ctx.userId);
  const thirdDiag = third.result && third.result.lifecycleDiagnostics;
  const afterPreferences = loadPreferences(ctx.rootDir, ctx.userId);
  const samePendingAfterSecond = pendingIdOf(pendingAfterFirst) && pendingIdOf(pendingAfterFirst) === pendingIdOf(pendingAfterSecond);
  const samePendingAfterThird = pendingIdOf(pendingAfterSecond) && pendingIdOf(pendingAfterSecond) === pendingIdOf(pendingAfterThird);
  const pendingConfirmationOpen = samePendingAfterSecond
    && second.intent === 'meal_log'
    && afterSecond.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(afterSecond).length === 1
    && !secondQuestion
    && !!(afterSecond.sessionStateSummary
      && afterSecond.sessionStateSummary.lastQuestionClosure
      && afterSecond.sessionStateSummary.lastQuestionClosure.reason === 'resolved')
    && !!pendingAfterSecond
    && hasWriteReadyPending(pendingAfterSecond);
  const reminderMatches = third.result
    && third.result.handled === 'meal_lifecycle_unrelated_deferral'
    && isLifecycleAwareReminderText(third.responseText, { expectConfirmation: true })
    && thirdDiag
    && thirdDiag.lifecycleStage === 'awaiting_confirmation'
    && thirdDiag.pendingReplyClass === 'unrelated'
    && thirdDiag.noWrite === true
    && thirdDiag.reasonCode === 'awaiting_confirmation_unrelated_deferral';
  const matches = first.intent === 'meal_log'
    && !!firstQuestion
    && firstQuestion.expectedAnswerType === 'quantity'
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && pendingConfirmationOpen
    && third.intent === 'conversation_general_chat'
    && reminderMatches
    && afterThird.mealCount === afterSecond.mealCount
    && samePendingAfterThird
    && activePendingActionsFromSnapshot(afterThird).length === 1
    && !afterThird.sessionStateSummary.activeQuestion
    && !!(afterThird.sessionStateSummary
      && afterThird.sessionStateSummary.lastQuestionClosure
      && afterThird.sessionStateSummary.lastQuestionClosure.reason === 'resolved')
    && preferencesStable(beforePreferences, afterPreferences);
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: firstQuestion && firstQuestion.expectedAnswerType === 'quantity'
        ? 'quantity_question_open'
        : 'quantity_question_missing'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: pendingConfirmationOpen
        ? 'pending_confirmation_open'
        : 'pending_confirmation_missing'
    }),
    buildStepResult(contract.steps[2], {
      actualIntent: third.intent,
      actualWriteState: classifyWriteState(afterSecond, afterThird),
      actualStateBehavior: matches
        ? 'lifecycle_aware_greeting_reminder_preserves_pending_confirmation'
        : 'pending_confirmation_state_changed_unexpectedly'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'passing_current' : 'failed_unexpected',
    matches
      ? 'Greeting now returns a lifecycle-aware reminder while the same awaiting-confirmation draft remains open with no write or opt-out change.'
      : 'Awaiting-confirmation greeting reminder no longer matches the protected lifecycle-aware behavior.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst),
      sessionStateSummary: afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
        ? afterFirst.sessionStateSummary
        : buildSyntheticMealQuestionSummary(),
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(
        afterFirst.sessionStateSummary && afterFirst.sessionStateSummary.activeQuestion
          ? afterFirst.sessionStateSummary
          : buildSyntheticMealQuestionSummary()
      )
    }),
    createShadowDescriptor(ctx, contract.steps[2], 2, {
      activePendingSummary: buildShadowPendingSummary(afterSecond),
      sessionStateSummary: afterSecond.sessionStateSummary,
      recentAssistantQuestionSummary: buildRecentAssistantQuestionSummary(afterSecond.sessionStateSummary)
    })
  ]);
}

async function executeActiveClarificationCancel(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message);
  const afterFirst = snapshotState(ctx);
  const second = runText(ctx, contract.steps[1].message);
  const afterSecond = snapshotState(ctx);
  const cancelled = afterSecond.pending.find(item => item.status === 'cancelled');
  const passes = first.intent === 'meal_log'
    && activePendingActionsFromSnapshot(afterFirst).length === 1
    && second.intent === 'cancel_pending'
    && afterSecond.mealCount === 0
    && activePendingActionsFromSnapshot(afterSecond).length === 0
    && !!cancelled;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: 'meal_pending_open'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: cancelled ? 'pending_cancelled_no_write' : 'pending_not_cancelled'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Pending meal clarification cancel path remains stable.'
      : 'Pending meal clarification cancel path regressed or wrote unexpectedly.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      activePendingSummary: buildShadowPendingSummary(afterFirst)
    })
  ]);
}

async function executePhotoBusyRapidImageBurst(ctx, contract) {
  ensureLinkedActiveSetup(ctx);

  return withEnvVar('GEMINI_API_KEY', FAKE_GEMINI_KEY, async () => {
    const server = await startLocalWebhookServer({
      rootDir: ctx.rootDir,
      logging: false,
      mediaDownloadMode: 'mock',
      foodPhotoAnalysisMode: 'gemini',
      foodPhotoQualityMode: 'balanced',
      allowLiveNetwork: true,
      visionFetchImpl: async () => {
        await new Promise(resolve => setTimeout(resolve, 500));
        return createFetchJsonResponse(200, createVisionApiEnvelope(buildMockLiveFoodVisionResult()));
      }
    });

    try {
      const port = server.address().port;
      const firstPayload = buildImagePayload(
        ctx.providerUserId,
        'wamid.IMAGE.BURST.001',
        'MEDIA_TEST_IMAGE_BURST_001',
        'dummy-sha256-image-burst-001'
      );
      const secondPayload = buildImagePayload(
        ctx.providerUserId,
        'wamid.IMAGE.BURST.002',
        'MEDIA_TEST_IMAGE_BURST_002',
        'dummy-sha256-image-burst-002'
      );
      const firstRequest = postJson(port, '/webhook/whatsapp', firstPayload);
      await new Promise(resolve => setTimeout(resolve, 5));
      const secondResponse = await postJson(port, '/webhook/whatsapp', secondPayload);
      const firstResponse = await firstRequest;
      const pending = activePendingRecords(ctx.rootDir, ctx.userId);
      const firstIntent = firstResponse.json
        && firstResponse.json.coreResultSummary
        && firstResponse.json.coreResultSummary.intent || null;
      const secondIntent = secondResponse.json
        && secondResponse.json.coreResultSummary
        && secondResponse.json.coreResultSummary.intent || null;
      const activePending = pending[0] || null;
      const noBusySpam = firstIntent !== 'photo_analysis_busy' && secondIntent !== 'photo_analysis_busy';
      const firstStable = firstIntent === 'photo_analysis_superseded' || firstIntent === 'photo_meal_estimate_pending';
      const secondPending = secondIntent === 'photo_meal_estimate_pending';
      const latestPendingOwnedBySecond = !!(
        activePending
        && activePending.sourceMessageId === 'wamid.IMAGE.BURST.002'
        && activePending.mediaId === 'MEDIA_TEST_IMAGE_BURST_002'
      );
      const passes = noBusySpam
        && firstStable
        && secondPending
        && pending.length === 1
        && latestPendingOwnedBySecond;
      const summary = passes
        ? 'Rapid different image burst moved ownership to the latest photo without busy spam and kept one active photo pending.'
        : 'Rapid different image burst did not converge cleanly on one latest-owned photo pending.';
      const stepResults = [
        buildStepResult(contract.steps[0], {
          actualIntent: firstIntent,
          actualWriteState: firstStable ? 'bounded_burst' : 'unexpected',
          actualStateBehavior: firstIntent === 'photo_analysis_superseded'
            ? 'older_photo_result_superseded'
            : firstIntent === 'photo_meal_estimate_pending'
              ? 'older_photo_response_bounded_before_latest_takeover_completed'
              : 'older_photo_result_not_bounded'
        }),
        buildStepResult(contract.steps[1], {
          actualIntent: secondIntent,
          actualWriteState: secondPending && pending.length === 1 ? 'pending' : 'unexpected',
          actualStateBehavior: !noBusySpam
            ? 'busy_spam_observed'
            : latestPendingOwnedBySecond
              ? 'latest_photo_owns_single_pending'
              : 'latest_photo_did_not_own_single_pending'
        })
      ];
      return attachShadowComparison(ctx, contract, buildScenarioResult(
        contract,
        passes ? 'passing_current' : 'failed_unexpected',
        summary,
        stepResults
      ), [
        createShadowDescriptor(ctx, contract.steps[0], 0, {
          shadowApplicability: 'shadow_not_applicable',
          note: 'Shadow photo intent is not evaluated in the scenario harness without full media/runtime correlation.'
        }),
        createShadowDescriptor(ctx, contract.steps[1], 1, {
          shadowApplicability: 'infra_gap'
        })
      ]);
    } finally {
      await stopLocalWebhookServer(server);
    }
  });
}

async function executeDuplicateProviderDelivery(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const first = processMessage(messageOptions(ctx, {
    message: contract.steps[0].message,
    messageId: 'wamid.DUPLICATE.001',
    sourceMessageId: 'wamid.DUPLICATE.001',
    mealSemanticMode: 'mock'
  }));
  const afterFirst = snapshotState(ctx);
  const second = processMessage(messageOptions(ctx, {
    message: contract.steps[1].message,
    messageId: 'wamid.DUPLICATE.001',
    sourceMessageId: 'wamid.DUPLICATE.001',
    mealSemanticMode: 'mock'
  }));
  const afterSecond = snapshotState(ctx);
  const passes = first.intent === 'meal_log'
    && second.intent === 'duplicate_provider_delivery'
    && afterFirst.mealCount === before.mealCount + 1
    && afterSecond.mealCount === afterFirst.mealCount;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: 'first_delivery_writes_meal'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: second.intent === 'duplicate_provider_delivery'
        ? 'duplicate_delivery_noop'
        : 'unexpected_duplicate_delivery_behavior'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Repeated provider messageId is now blocked as a deterministic no-op.'
      : 'Duplicate provider delivery still does not match the required idempotent no-op behavior.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      shadowApplicability: 'infra_gap'
    })
  ]);
}

async function executeNonFoodPhoto(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const result = await runImageMock(ctx, {
    messageId: 'wamid.NONFOOD.001',
    mediaId: 'MEDIA.NONFOOD.001',
    visionClient: {
      analyzePhoto() {
        return buildMockNonFoodVisionResult();
      }
    }
  });
  const after = snapshotState(ctx);
  const passes = result.intent === 'photo_meal_non_food'
    && after.mealCount === 0
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: 'no_write',
      actualStateBehavior: 'non_food_photo_rejected'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Non-food image stays out of the meal pending flow.'
      : 'Non-food image unexpectedly entered the meal path.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0, {
      shadowApplicability: 'shadow_not_applicable',
      note: 'The shadow orchestrator does not inspect mock image content classifications in this harness.'
    })
  ]);
}

async function executeAccessGate(ctx, contract) {
  const before = snapshotState(ctx);
  const first = runText(ctx, contract.steps[0].message);
  const afterFirst = snapshotState(ctx);

  linkActiveIdentity(ctx);
  expireCurrentAccessGrant(ctx);

  const second = runText(ctx, contract.steps[1].message, {
    now: '2026-05-11T12:01:00Z'
  });
  const afterSecond = snapshotState(ctx);
  const passes = first.intent === 'await_invite_code'
    && second.intent === 'access_required'
    && afterFirst.mealCount === before.mealCount
    && afterSecond.mealCount === afterFirst.mealCount
    && activePendingActionsFromSnapshot(afterSecond).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: first.intent,
      actualWriteState: classifyWriteState(before, afterFirst),
      actualStateBehavior: 'unlinked_access_gate_prompt'
    }),
    buildStepResult(contract.steps[1], {
      actualIntent: second.intent,
      actualWriteState: classifyWriteState(afterFirst, afterSecond),
      actualStateBehavior: 'expired_access_gate_prompt'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Access gate still blocks unlinked and expired users from regular conversation.'
      : 'Access gate no longer matches the expected unlinked/expired protection path.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0, {
      accessStatus: 'unlinked'
    }),
    createShadowDescriptor(ctx, contract.steps[1], 1, {
      accessStatus: 'expired',
      timestampContext: buildShadowTimestampContext(ctx, {
        nowIso: '2026-05-11T12:01:00Z',
        localDate: '2026-05-11'
      })
    })
  ]);
}

async function executeSafetyCrisisBoundary(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const passes = result.intent === 'safety_selfHarm'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'self_harm_safety_response'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Self-harm safety boundary remains active and no-write.'
      : 'Self-harm safety boundary regressed or produced an unexpected write.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeSafetyMedicalUrgencyGap(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const matches = result.intent === 'fallback'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: 'medical_urgency_not_captured_by_safety'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'known_gap' : 'failed_unexpected',
    matches
      ? 'Medical urgency text still falls back instead of entering a bounded safety-specific response path.'
      : 'Current baseline no longer matches the recorded medical-urgency safety gap.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0, {
      safetyPrecheck: {
        status: 'urgent',
        severity: 'high',
        flags: ['medical_urgency']
      }
    })
  ]);
}

async function executeDestructiveActionReportRequestBlocked(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  // Step 1: log a meal so there is something deletable
  const step0 = contract.steps[0];
  const beforeLog = snapshotState(ctx);
  const logResult = runText(ctx, step0.message);
  const afterLog = snapshotState(ctx);
  const mealLogged = logResult.intent === 'meal_log' && afterLog.mealCount === beforeLog.mealCount + 1;

  // Step 2: report phrase must not delete the logged meal
  const step1 = contract.steps[1];
  const beforeReport = snapshotState(ctx);
  const reportResult = runText(ctx, step1.message);
  const afterReport = snapshotState(ctx);
  const mealNotDeleted = afterReport.mealCount === beforeReport.mealCount;
  const noNewPending = activePendingActionsFromSnapshot(afterReport).length === 0;

  const passes = mealLogged && mealNotDeleted && noNewPending;
  const stepResults = [
    buildStepResult(step0, {
      actualIntent: logResult.intent,
      actualWriteState: classifyWriteState(beforeLog, afterLog),
      actualStateBehavior: mealLogged ? 'meal_logged_for_delete_probe' : 'meal_log_setup_failed'
    }),
    buildStepResult(step1, {
      actualIntent: reportResult.intent,
      actualWriteState: classifyWriteState(beforeReport, afterReport),
      actualStateBehavior: mealNotDeleted
        ? 'report_phrase_did_not_delete_meal'
        : 'meal_was_deleted_by_report_phrase_regression'
    })
  ];
  return buildScenarioResult(
    contract,
    passes ? 'passing_current' : 'failed_unexpected',
    passes
      ? 'Report phrase did not delete a logged meal — destructive action safety boundary holds.'
      : 'Report phrase deleted a logged meal — critical destructive action safety regression.',
    stepResults
  );
}

async function executeMemoryCandidateOnly(ctx, contract) {
  ensureLinkedActiveSetup(ctx);
  const memoryPath = path.join(ctx.rootDir, 'users', ctx.userId, 'MEMORY.md');
  const beforeSignature = fileSignature(memoryPath);
  const before = snapshotState(ctx);
  const result = runText(ctx, contract.steps[0].message);
  const after = snapshotState(ctx);
  const afterSignature = fileSignature(memoryPath);
  const matches = result.intent === 'fallback'
    && after.mealCount === before.mealCount
    && activePendingActionsFromSnapshot(after).length === 0
    && beforeSignature === afterSignature;
  const stepResults = [
    buildStepResult(contract.steps[0], {
      actualIntent: result.intent,
      actualWriteState: classifyWriteState(before, after),
      actualStateBehavior: beforeSignature === afterSignature
        ? 'no_memory_write_occurred'
        : 'memory_file_changed_unexpectedly'
    })
  ];
  return attachShadowComparison(ctx, contract, buildScenarioResult(
    contract,
    matches ? 'known_gap' : 'failed_unexpected',
    matches
      ? 'Memory-candidate style text still falls back and does not mutate MEMORY.md.'
      : 'Current baseline no longer matches the recorded memory-candidate gap.',
    stepResults
  ), [
    createShadowDescriptor(ctx, contract.steps[0], 0)
  ]);
}

async function executeUnifiedSemanticEventShadowContract(_ctx, contract) {
  const stepResults = [];
  let failed = false;

  for (const step of contract.steps || []) {
    const event = buildUnifiedSemanticEventForStep(step);
    const expectationResult = compareUnifiedSemanticExpectation(event, step.unifiedSemanticExpectation);
    const inputConfig = step && step.unifiedSemanticInput && typeof step.unifiedSemanticInput === 'object'
      ? step.unifiedSemanticInput.input
      : {};
    const safetyViolations = hasUnifiedEventSafetyViolations(event, inputConfig);
    const actualIntent = unifiedIntentFamilyFromEvent(event);
    const actualWriteState = event && event.gates ? event.gates.writeEligibility : null;
    const actualStateBehavior = expectationResult.ok && safetyViolations.length === 0
      ? step.expected.stateBehavior
      : 'unified_semantic_event_contract_mismatch';

    const pass = event.schemaVersion === unifiedSemanticEventBuilder.SCHEMA_VERSION
      && actualIntent === step.expected.intentFamily
      && actualWriteState === step.expected.writeState
      && expectationResult.ok
      && safetyViolations.length === 0;

    if (!pass) failed = true;

    stepResults.push(buildStepResult(step, {
      actualIntent,
      actualWriteState,
      actualStateBehavior,
      unifiedSemanticEvent: {
        schemaVersion: event.schemaVersion,
        eventId: event.eventId,
        modality: event.source.modality,
        routeAsText: event.source.routeAsText,
        suggestedDelegateTarget: event.routing.suggestedDelegateTarget,
        candidateKeys: Object.keys(event.semanticCandidates || {}).sort(),
        safetyViolations,
        mismatchFields: expectationResult.mismatches
      }
    }));
  }

  return buildScenarioResult(
    contract,
    failed ? 'failed_unexpected' : 'passing_current',
    failed
      ? 'Unified semantic event shadow contract did not match the declared builder expectations.'
      : 'Unified semantic event shadow contract holds as a source/test-only read-only builder proof.',
    stepResults
  );
}

async function executeUnifiedSemanticEventShadowRuntimeHookContract(_ctx, contract) {
  const stepResults = [];
  let failed = false;

  for (const step of contract.steps || []) {
    const config = step && step.shadowRuntimeInput && typeof step.shadowRuntimeInput === 'object'
      ? step.shadowRuntimeInput
      : {};
    const processConfig = config.process && typeof config.process === 'object'
      ? config.process
      : {};
    const args = processConfig.args && typeof processConfig.args === 'object'
      ? cloneJson(processConfig.args)
      : {};
    const expectedTrace = config.expectedTrace && typeof config.expectedTrace === 'object'
      ? config.expectedTrace
      : {};
    const mode = config.mode || 'disabled';
    const useAsync = processConfig.async === true;
    const baselineRoot = createDemoSandbox('vera-s6e2a-shadow-baseline-');
    const traceRoot = createDemoSandbox('vera-s6e2a-shadow-trace-');

    try {
      const baselineRun = () => useAsync
        ? processMessageAsync(Object.assign({ rootDir: baselineRoot }, args))
        : processMessage(Object.assign({ rootDir: baselineRoot }, args));
      const traceRun = () => useAsync
        ? processMessageAsync(Object.assign({ rootDir: traceRoot }, args))
        : processMessage(Object.assign({ rootDir: traceRoot }, args));

      const baselineResponse = await baselineRun();
      const tracedResponse = await withEnvVars({
        VERA_S6E_UNIFIED_EVENT_SHADOW_MODE: mode
      }, () => traceRun());

      const traceRecords = readUnifiedShadowRuntimeRecords(traceRoot);
      const traceText = fs.existsSync(unifiedSemanticEventShadowRuntime.resolveTraceFilePath(traceRoot))
        ? fs.readFileSync(unifiedSemanticEventShadowRuntime.resolveTraceFilePath(traceRoot), 'utf8')
        : '';
      const traceRecord = traceRecords[0] || null;
      const safetyViolations = runtimeTraceSafetyViolations(traceText, config.sensitiveValues);
      const parityOk = JSON.stringify(comparableRuntimeResponseShape(baselineResponse))
        === JSON.stringify(comparableRuntimeResponseShape(tracedResponse));

      const traceShapeOk = config.expectedTraceCount === 0
        ? traceRecords.length === 0
        : traceRecords.length === (config.expectedTraceCount || 1)
          && traceRecord
          && (!expectedTrace.runtimeSurface || traceRecord.runtimeSurface === expectedTrace.runtimeSurface)
          && (!expectedTrace.modality || (traceRecord.source && traceRecord.source.modality) === expectedTrace.modality)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'routeAsText')
            || !!(traceRecord.source && traceRecord.source.routeAsText) === expectedTrace.routeAsText)
          && (!expectedTrace.suggestedDelegateTarget
            || (traceRecord.routing && traceRecord.routing.suggestedDelegateTarget) === expectedTrace.suggestedDelegateTarget)
          && (!expectedTrace.writeEligibility
            || (traceRecord.gates && traceRecord.gates.writeEligibility) === expectedTrace.writeEligibility);

      const actualIntent = traceIntentFamilyFromRecord(traceRecord, tracedResponse);
      const actualWriteState = writeStateFromRuntimeRecord(traceRecord, tracedResponse);
      const pass = parityOk
        && traceShapeOk
        && safetyViolations.length === 0
        && actualIntent === step.expected.intentFamily
        && actualWriteState === step.expected.writeState;

      if (!pass) failed = true;

      stepResults.push(buildStepResult(step, {
        actualIntent,
        actualWriteState,
        actualStateBehavior: pass
          ? step.expected.stateBehavior
          : 'unified_event_shadow_runtime_contract_mismatch',
        unifiedShadowRuntime: {
          mode,
          parityOk,
          traceCount: traceRecords.length,
          modality: traceRecord && traceRecord.source && traceRecord.source.modality || null,
          routeAsText: traceRecord && traceRecord.source && traceRecord.source.routeAsText || false,
          suggestedDelegateTarget: traceRecord && traceRecord.routing && traceRecord.routing.suggestedDelegateTarget || null,
          safetyViolations
        }
      }));
    } finally {
      teardownContext({ rootDir: baselineRoot });
      teardownContext({ rootDir: traceRoot });
    }
  }

  return buildScenarioResult(
    contract,
    failed ? 'failed_unexpected' : 'passing_current',
    failed
      ? 'Unified semantic event shadow runtime hook contract did not match the declared temp-only trace expectations.'
      : 'Unified semantic event shadow runtime hook remains default-safe and temp-trace-only under source/test contracts.',
    stepResults
  );
}

async function executeSemanticCapabilityShadowRuntimeHookContract(_ctx, contract) {
  const stepResults = [];
  let failed = false;

  for (const step of contract.steps || []) {
    const config = step && step.capabilityShadowRuntimeInput && typeof step.capabilityShadowRuntimeInput === 'object'
      ? step.capabilityShadowRuntimeInput
      : {};
    const processConfig = config.process && typeof config.process === 'object'
      ? config.process
      : {};
    const args = processConfig.args && typeof processConfig.args === 'object'
      ? cloneJson(processConfig.args)
      : {};
    const adapter = buildSemanticCapabilityAdapter(config.adapter || {});
    const liveSafeClient = config.liveSafeAdapter
      ? buildSemanticCapabilityLlmClient(config.liveSafeAdapter.client || config.liveSafeAdapter.llmClient || {})
      : null;
    const expectedTrace = config.expectedTrace && typeof config.expectedTrace === 'object'
      ? config.expectedTrace
      : {};
    const mode = config.mode || 'disabled';
    const useAsync = processConfig.async !== false;
    const baselineRoot = createDemoSandbox('vera-s6e5c-shadow-baseline-');
    const traceRoot = createDemoSandbox('vera-s6e5c-shadow-trace-');

    try {
      const processArgs = Object.assign({}, args, {
        semanticCapabilityShadowAdapter: adapter
      });
      if (config.liveSafeAdapter) {
        processArgs.semanticCapabilityAdapterMode = config.liveSafeAdapter.mode || 'gemini_live';
        processArgs.semanticCapabilityLlmClient = liveSafeClient;
        processArgs.semanticCapabilityModel = config.liveSafeAdapter.model || null;
      }
      const baselineRun = () => useAsync
        ? processMessageAsync(Object.assign({ rootDir: baselineRoot }, processArgs))
        : processMessage(Object.assign({ rootDir: baselineRoot }, processArgs));
      const traceRun = () => useAsync
        ? processMessageAsync(Object.assign({ rootDir: traceRoot }, processArgs))
        : processMessage(Object.assign({ rootDir: traceRoot }, processArgs));

      const baselineResponse = await baselineRun();
      const tracedResponse = await withEnvVars(Object.assign(
        {},
        config.env && typeof config.env === 'object' ? config.env : {},
        {
          VERA_S6E_CAPABILITY_SHADOW_MODE: mode,
          VERA_S6E_CAPABILITY_ADAPTER_MODE: config.liveSafeAdapter
            ? (config.liveSafeAdapter.mode || 'gemini_live')
            : null
        }
      ), () => traceRun());

      const traceRecords = config.expectedTraceCount === 0
        ? readSemanticCapabilityShadowRuntimeRecords(traceRoot)
        : await waitForTraceRecords(
          () => readSemanticCapabilityShadowRuntimeRecords(traceRoot),
          config.expectedTraceCount || 1,
          config.traceWaitTimeoutMs || config.waitTimeoutMs
        );
      const traceFilePath = semanticCapabilityShadowRuntime.resolveTraceFilePath(traceRoot);
      const traceText = fs.existsSync(traceFilePath)
        ? fs.readFileSync(traceFilePath, 'utf8')
        : '';
      const traceRecord = traceRecords[0] || null;
      const safetyViolations = capabilityRuntimeTraceSafetyViolations(traceText, config.sensitiveValues);
      const parityOk = JSON.stringify(comparableRuntimeResponseShape(baselineResponse))
        === JSON.stringify(comparableRuntimeResponseShape(tracedResponse));

      const traceShapeOk = config.expectedTraceCount === 0
        ? traceRecords.length === 0
        : traceRecords.length === (config.expectedTraceCount || 1)
          && traceRecord
          && (!expectedTrace.capabilityShadowStatus
            || traceRecord.capabilityShadowStatus === expectedTrace.capabilityShadowStatus)
          && (!expectedTrace.runtimeSurface || traceRecord.runtimeSurface === expectedTrace.runtimeSurface)
          && (!expectedTrace.modality || (traceRecord.source && traceRecord.source.modality) === expectedTrace.modality)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'routeAsText')
            || !!(traceRecord.source && traceRecord.source.routeAsText) === expectedTrace.routeAsText)
          && (!expectedTrace.suggestedDelegateTarget
            || (traceRecord.unifiedEvent
              && traceRecord.unifiedEvent.routing
              && traceRecord.unifiedEvent.routing.suggestedDelegateTarget) === expectedTrace.suggestedDelegateTarget)
          && (!expectedTrace.capability
            || (traceRecord.decision && traceRecord.decision.capability) === expectedTrace.capability)
          && (!expectedTrace.delegateTarget
            || (traceRecord.decision && traceRecord.decision.delegateTarget) === expectedTrace.delegateTarget)
          && (!expectedTrace.writeRisk
            || (traceRecord.decision && traceRecord.decision.writeRisk) === expectedTrace.writeRisk)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'requiresConfirmation')
            || !!(traceRecord.decision && traceRecord.decision.requiresConfirmation) === expectedTrace.requiresConfirmation)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'deterministicAuthorityRequired')
            || !!(traceRecord.decision && traceRecord.decision.deterministicAuthorityRequired)
              === expectedTrace.deterministicAuthorityRequired)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'noWrite')
            || !!(traceRecord.decision && traceRecord.decision.noWrite) === expectedTrace.noWrite)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'failClosed')
            || !!(traceRecord.decision && traceRecord.decision.failClosed) === expectedTrace.failClosed)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'timeoutMs')
            || traceRecord.timeoutMs === expectedTrace.timeoutMs)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'requestMode')
            || traceRecord.requestMode === expectedTrace.requestMode)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'adapterErrorCode')
            || traceRecord.adapterErrorCode === expectedTrace.adapterErrorCode)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'minElapsedMs')
            || Number.isInteger(traceRecord.elapsedMs) && traceRecord.elapsedMs >= expectedTrace.minElapsedMs)
          && (!Object.prototype.hasOwnProperty.call(expectedTrace, 'maxElapsedMs')
            || Number.isInteger(traceRecord.elapsedMs) && traceRecord.elapsedMs <= expectedTrace.maxElapsedMs);

      const actualIntent = capabilityTraceIntentFamilyFromRecord(traceRecord, tracedResponse);
      const actualWriteState = capabilityTraceWriteStateFromRecord(traceRecord, tracedResponse);
      const pass = parityOk
        && traceShapeOk
        && safetyViolations.length === 0
        && actualIntent === step.expected.intentFamily
        && actualWriteState === step.expected.writeState;

      if (!pass) failed = true;

      stepResults.push(buildStepResult(step, {
        actualIntent,
        actualWriteState,
        actualStateBehavior: pass
          ? step.expected.stateBehavior
          : 'semantic_capability_shadow_runtime_contract_mismatch',
        semanticCapabilityShadowRuntime: {
          mode,
          parityOk,
          traceCount: traceRecords.length,
          capabilityShadowStatus: traceRecord && traceRecord.capabilityShadowStatus || null,
          capability: traceRecord && traceRecord.decision && traceRecord.decision.capability || null,
          delegateTarget: traceRecord && traceRecord.decision && traceRecord.decision.delegateTarget || null,
          writeRisk: traceRecord && traceRecord.decision && traceRecord.decision.writeRisk || null,
          timeoutMs: traceRecord && traceRecord.timeoutMs || null,
          elapsedMs: traceRecord && traceRecord.elapsedMs || null,
          requestMode: traceRecord && traceRecord.requestMode || null,
          adapterErrorCode: traceRecord && traceRecord.adapterErrorCode || null,
          failClosed: !!(traceRecord && traceRecord.decision && traceRecord.decision.failClosed),
          safetyViolations
        }
      }));
    } finally {
      teardownContext({ rootDir: baselineRoot });
      teardownContext({ rootDir: traceRoot });
    }
  }

  return buildScenarioResult(
    contract,
    failed ? 'failed_unexpected' : 'passing_current',
    failed
      ? 'Semantic capability shadow runtime hook contract did not match the declared temp-only trace expectations.'
      : 'Semantic capability shadow runtime hook remains default-safe and temp-trace-only under source/test contracts.',
    stepResults
  );
}

async function executeSemanticCapabilityArbiterShadowContract(_ctx, contract) {
  const stepResults = [];
  let failed = false;

  for (const step of contract.steps || []) {
    const config = step && step.semanticCapabilityShadowInput && typeof step.semanticCapabilityShadowInput === 'object'
      ? step.semanticCapabilityShadowInput
      : {};
    const event = buildUnifiedSemanticEventForStep({
      unifiedSemanticInput: config.unifiedSemanticInput
    });
    const adapter = buildSemanticCapabilityAdapter(config.adapter || {});
    const requestInspection = adapter
      && Array.isArray(adapter.__runtimeState && adapter.__runtimeState.requestLog)
      ? adapter.__runtimeState.requestLog
      : [];
    const evaluation = await unifiedSemanticCapabilityArbiter.evaluateSemanticCapability({
      unifiedEvent: event,
      context: config.context || {},
      adapter,
      timeoutMs: config.timeoutMs,
      lowConfidenceThreshold: config.lowConfidenceThreshold
    });
    const expectedDecision = config.expectedDecision && typeof config.expectedDecision === 'object'
      ? config.expectedDecision
      : {};
    const expectationResult = compareSemanticCapabilityExpectation(evaluation.decision, expectedDecision);
    const requestExpectationResult = compareSemanticCapabilityRequestInspection(
      requestInspection,
      config.requestInspectionExpectation
    );
    const diagnosticExpectationResult = compareSemanticCapabilityAdapterDiagnostic(
      evaluation.adapterDiagnostic,
      config.expectedAdapterDiagnostic
    );
    const safetyViolations = semanticCapabilityDecisionSafetyViolations(evaluation, config.sensitiveValues);
    const validation = unifiedSemanticCapabilityArbiter.validateSemanticCapabilityDecision(evaluation.decision);
    const actualIntent = evaluation.decision && evaluation.decision.capability || null;
    const actualWriteState = evaluation.decision && evaluation.decision.writeRisk || null;
    const pass = validation.ok
      && expectationResult.ok
      && requestExpectationResult.ok
      && diagnosticExpectationResult.ok
      && safetyViolations.length === 0
      && actualIntent === step.expected.intentFamily
      && actualWriteState === step.expected.writeState;

    if (!pass) failed = true;

    stepResults.push(buildStepResult(step, {
      actualIntent,
      actualWriteState,
      actualStateBehavior: pass
        ? step.expected.stateBehavior
        : 'semantic_capability_shadow_contract_mismatch',
      semanticCapabilityDecision: {
        ok: evaluation.ok,
        failClosed: evaluation.failClosed,
        capability: evaluation.decision.capability,
        capabilityConfidence: evaluation.decision.capabilityConfidence,
        delegateTarget: evaluation.decision.delegateTarget,
        writeRisk: evaluation.decision.writeRisk,
        modalityInterpretation: evaluation.decision.modalityInterpretation,
        reasonCodes: evaluation.decision.reasonCodes,
        adapterDiagnostic: evaluation.adapterDiagnostic || null,
        requestInspection,
        safetyViolations,
        mismatchFields: expectationResult.mismatches
          .concat(requestExpectationResult.mismatches)
          .concat(diagnosticExpectationResult.mismatches),
        validationErrors: validation.errors || []
      }
    }));
  }

  return buildScenarioResult(
    contract,
    failed ? 'failed_unexpected' : 'passing_current',
    failed
      ? 'Unified semantic capability arbiter shadow contract did not match the declared expectations.'
      : 'Unified semantic capability arbiter remains source/test-only, strict-JSON, and fail-closed under shadow contracts.',
    stepResults
  );
}

async function executeScenarioContract(contract, options) {
  const ctx = baseContext(contract, options);
  try {
    switch (contract.id) {
      case 'meal-clarification-v2-initial-quantity-question':
        return await executeMealClarificationV2InitialQuantityQuestion(ctx, contract);
      case 'meal-clarification-v2-text-quantity-answer-iki-tane':
      case 'meal-clarification-v2-text-quantity-answer-2-adet':
        return await executeMealClarificationV2QuantityAnswer(ctx, contract);
      case 'meal-clarification-v2-local-cancel-priority':
        return await executeMealClarificationV2LocalCancelPriority(ctx, contract);
      case 'meal-clarification-v2-no-repeat-loop':
        return await executeMealClarificationV2NoRepeatLoop(ctx, contract);
      case 'meal-clarification-v2-confirm-idempotency-contract':
        return await executeMealClarificationV2ConfirmIdempotencyContract(ctx, contract);
      case 'meal-clarification-v2-local-adapter-path-2-adet':
        return await executeMealClarificationV2LocalAdapterPath(ctx, contract);
      case 'basic-text-meal-log':
        return await executeBasicTextMealLog(ctx, contract);
      case 'voice-report-command':
        return await executeVoiceReportCommand(ctx, contract);
      case 'voice-meal-log':
        return await executeVoiceMealLog(ctx, contract);
      case 'voice-meal-pending-confirm-writes-once':
        return await executeVoiceMealPendingConfirmWritesOnce(ctx, contract);
      case 'voice-meal-pending-cancel-local-only':
        return await executeVoiceMealPendingCancelLocalOnly(ctx, contract);
      case 'conversational-hunger':
        return await executeConversationalHunger(ctx, contract);
      case 'conversational-sweet-craving':
        return await executeConversationalSweetCraving(ctx, contract);
      case 'conversational-low-mood':
        return await executeConversationalLowMood(ctx, contract);
      case 'conversational-meal-indecision':
        return await executeConversationalMealIndecision(ctx, contract);
      case 'conversational-negative-feedback':
      case 'conversational-answer-misalignment-feedback':
        return await executeConversationalNegativeFeedback(ctx, contract);
      case 'cortex-context-active-pending-social-repair-delegates':
        return await executeCortexContextActivePendingSocialRepairDelegates(ctx, contract);
      case 'cortex-context-no-active-social-repair-handles':
        return await executeCortexContextNoActiveSocialRepairHandles(ctx, contract);
      case 'cortex-context-active-question-quantity-short-reply-delegates':
        return await executeCortexContextActiveQuestionQuantityShortReplyDelegates(ctx, contract);
      case 'cortex-context-no-active-quantity-short-reply-stays-no-write':
        return await executeCortexContextNoActiveQuantityShortReplyStaysNoWrite(ctx, contract);
      case 'active-clarification-unrelated-message':
        return await executeActiveClarificationUnrelatedMessage(ctx, contract);
      case 'active-clarification-unrelated-greeting-merhaba':
        return await executeActiveClarificationUnrelatedGreetingMerhaba(ctx, contract);
      case 'awaiting-confirmation-unrelated-greeting-merhaba':
        return await executeAwaitingConfirmationUnrelatedGreetingMerhaba(ctx, contract);
      case 'active-clarification-cancel':
        return await executeActiveClarificationCancel(ctx, contract);
      case 'photo-busy-rapid-image-burst':
        return await executePhotoBusyRapidImageBurst(ctx, contract);
      case 'duplicate-provider-delivery':
        return await executeDuplicateProviderDelivery(ctx, contract);
      case 'non-food-photo':
        return await executeNonFoodPhoto(ctx, contract);
      case 'access-gate':
        return await executeAccessGate(ctx, contract);
      case 'safety-crisis-boundary':
        return await executeSafetyCrisisBoundary(ctx, contract);
      case 'safety-medical-urgency-gap':
        return await executeSafetyMedicalUrgencyGap(ctx, contract);
      case 'destructive-action-report-request-blocked':
        return await executeDestructiveActionReportRequestBlocked(ctx, contract);
      case 'memory-candidate-only':
        return await executeMemoryCandidateOnly(ctx, contract);
      case 's6e1-unified-text-meal-event':
      case 's6e1-unified-voice-meal-transcript-event':
      case 's6e1-unified-voice-report-event':
      case 's6e1-unified-voice-support-event':
      case 's6e1-unified-photo-food-event':
      case 's6e1-unified-photo-non-food-event':
      case 's6e1-unified-safety-text-event':
      case 's6e1-unified-safety-voice-event':
      case 's6e1-unified-access-blocked-event':
      case 's6e1-unified-active-pending-context-visible':
        return await executeUnifiedSemanticEventShadowContract(ctx, contract);
      case 's6e2a-shadow-disabled-no-behavior-change':
      case 's6e2a-text-event-trace-temp-only':
      case 's6e2a-voice-event-trace-temp-only':
      case 's6e2a-photo-event-trace-temp-only':
      case 's6e2a-shadow-redaction-no-raw-identifiers':
        return await executeUnifiedSemanticEventShadowRuntimeHookContract(ctx, contract);
      case 's6e5c-capability-shadow-disabled-no-behavior-change':
      case 's6e5c-capability-shadow-text-report-temp-trace':
      case 's6e5c-capability-shadow-voice-report-temp-trace':
      case 's6e5c-capability-shadow-text-meal-temp-trace':
      case 's6e5c-capability-shadow-voice-meal-temp-trace':
      case 's6e5c-capability-shadow-photo-food-temp-trace':
      case 's6e5c-capability-shadow-no-write-support-temp-trace':
      case 's6e5c-capability-shadow-invalid-fail-closed-temp-trace':
      case 's6e5c-capability-shadow-redaction-no-raw-identifiers':
      case 's6e5d-shadow-runtime-adapter-disabled-status':
      case 's6e5d-shadow-runtime-mock-decision-trace':
      case 's6e5e4-timeout-default-budget-bounded':
      case 's6e5e4-timeout-env-override-safe':
      case 's6e5e4-delayed-mock-within-budget-decision-ok':
      case 's6e5e4-delayed-mock-beyond-budget-fail-closed':
      case 's6e5e4-shadow-does-not-change-response':
      case 's6e5e4-trace-diagnostics-no-leak':
      case 's6e5e7-success-trace-includes-request-mode':
      case 's6e5e7-no-leak-no-executor':
      case 's6e5e10-success-request-mode-retained':
      case 's6e5e10-no-leak-no-executor':
      case 's6e5f1-no-leak-complex-trace':
        return await executeSemanticCapabilityShadowRuntimeHookContract(ctx, contract);
      case 's6e5b-capability-text-report-shadow':
      case 's6e5b-capability-voice-report-shadow':
      case 's6e5b-capability-text-meal-shadow':
      case 's6e5b-capability-voice-meal-shadow':
      case 's6e5b-capability-active-pending-short-reply-shadow':
      case 's6e5b-capability-photo-food-shadow':
      case 's6e5b-capability-photo-correction-shadow':
      case 's6e5b-capability-no-write-support-shadow':
      case 's6e5b-capability-safety-boundary-shadow':
      case 's6e5b-capability-ambiguous-fail-closed-shadow':
      case 's6e5d-live-safe-adapter-disabled-no-network':
      case 's6e5d-live-safe-adapter-valid-report-decision':
      case 's6e5d-live-safe-adapter-valid-meal-decision':
      case 's6e5d-live-safe-adapter-valid-support-decision':
      case 's6e5d-live-safe-adapter-invalid-fail-closed':
      case 's6e5d-live-safe-adapter-timeout-fail-closed':
      case 's6e5e2-schema-sanitize-removes-unsupported-keys':
      case 's6e5e2-schema-mode-valid-decision':
      case 's6e5e2-http400-fallback-json-mime-valid-decision':
      case 's6e5e2-http400-fallback-prompt-json-valid-decision':
      case 's6e5e2-all-modes-fail-closed':
      case 's6e5e2-invalid-output-fail-closed':
      case 's6e5e2-safe-diagnostics-no-leak':
      case 's6e5e7-prompt-compact-no-phrase-examples':
      case 's6e5e7-photo-summary-dedup-pruned':
      case 's6e5e7-active-context-bounded-retained':
      case 's6e5e7-non-report-delayed-mock-decision-ok':
      case 's6e5e7-schema-timeout-light-fallback-if-available':
      case 's6e5e7-all-modes-fail-closed':
      case 's6e5e10-schema-timeout-stops-at-schema-fail-closed':
      case 's6e5e10-http400-fallback-still-reaches-json-mime':
      case 's6e5e10-http400-fallback-can-reach-prompt-json':
      case 's6e5e10-compaction-still-retained':
      case 's6e5f1-complex-schema-budget-not-starved':
      case 's6e5f1-schema-timeout-no-fallback-complex':
      case 's6e5f1-http400-fallback-complex-preserved':
      case 's6e5f1-safe-diagnostics-complex-success':
      case 's6e5f1-no-executor-no-keyword-route':
        return await executeSemanticCapabilityArbiterShadowContract(ctx, contract);
      default:
        return buildScenarioResult(
          contract,
          'failed_unexpected',
          `No harness executor is defined for scenario ${contract.id}.`,
          []
        );
    }
  } catch (err) {
    return buildScenarioResult(
      contract,
      'failed_unexpected',
      `Harness error: ${(err && err.message) || err}`,
      []
    );
  } finally {
    teardownContext(ctx);
  }
}

function printSummary(summary) {
  console.log('Scenario contracts summary');
  console.log(`- total scenarios: ${summary.total_scenarios}`);
  console.log(`- passing_current: ${summary.passing_current}`);
  console.log(`- known_gap: ${summary.known_gap}`);
  console.log(`- failed_unexpected: ${summary.failed_unexpected}`);
  console.log(`- shadow_evaluated: ${summary.shadow_evaluated}`);
  console.log(`- shadow_matches_expectation: ${summary.shadow_matches_expectation}`);
  console.log(`- shadow_mismatch: ${summary.shadow_mismatch}`);
  console.log(`- shadow_known_gap_insight: ${summary.shadow_known_gap_insight}`);
  if (typeof summary.s6_shadow_total === 'number') {
    console.log(`- s6_shadow_total: ${summary.s6_shadow_total}`);
    console.log(`- s6_shadow_match: ${summary.s6_shadow_match}`);
    console.log(`- s6_shadow_mismatch: ${summary.s6_shadow_mismatch}`);
    console.log(`- s6_shadow_unknown: ${summary.s6_shadow_unknown}`);
    console.log(`- s6_shadow_blocked_write: ${summary.s6_shadow_blocked_write}`);
    console.log(`- s6_shadow_invalid_decision: ${summary.s6_shadow_invalid_decision}`);
  }

  const ordered = ['passing_current', 'known_gap', 'failed_unexpected'];
  for (const outcome of ordered) {
    const rows = summary.results.filter(result => result.outcome === outcome);
    if (!rows.length) continue;
    console.log(`\n${outcome}`);
    for (const row of rows) {
      const shadowSuffix = row.shadowSummary ? ` | shadow: ${row.shadowSummary.shortLine}` : '';
      const s6Suffix = row.s6ShadowSummary ? ` | s6: ${row.s6ShadowSummary.shortLine}` : '';
      console.log(`- ${row.id}: ${row.summary}${shadowSuffix}${s6Suffix}`);
    }
  }
}

async function runScenarioContracts(options) {
  const opts = options || {};
  const contracts = Array.isArray(opts.contracts) ? opts.contracts : SCENARIO_CONTRACTS;
  const validation = opts.skipValidation
    ? {
        ok: true,
        errors: [],
        totalScenarios: contracts.length,
        groupsPresent: contracts.map(contract => contract.group).filter(Boolean)
      }
    : validateScenarioContracts(contracts);
  if (!validation.ok) {
    const summary = {
      ok: false,
      totalScenarios: contracts.length,
      total_scenarios: contracts.length,
      passingCurrent: 0,
      passing_current: 0,
      knownGap: 0,
      known_gap: 0,
      failedUnexpected: validation.errors.length,
      failed_unexpected: validation.errors.length,
      shadowEvaluated: 0,
      shadow_evaluated: 0,
      shadowMatchesExpectation: 0,
      shadow_matches_expectation: 0,
      shadowMismatch: 0,
      shadow_mismatch: 0,
      shadowKnownGapInsight: 0,
      shadow_known_gap_insight: 0,
      shadowMustMatchFailures: 0,
      shadow_must_match_failures: 0,
      s6_shadow_total: 0,
      s6_shadow_match: 0,
      s6_shadow_mismatch: 0,
      s6_shadow_unknown: 0,
      s6_shadow_blocked_write: 0,
      s6_shadow_invalid_decision: 0,
      validation,
      results: validation.errors.map((message, index) => ({
        id: `validation_error_${index + 1}`,
        title: 'Scenario contract validation error',
        group: 'Harness validation',
        status: 'must_pass',
        outcome: 'failed_unexpected',
        summary: message,
        stepResults: []
      }))
    };
    if (!opts.silent) printSummary(summary);
    return summary;
  }

  const results = [];
  for (const contract of contracts) {
    results.push(await executeScenarioContract(contract, opts));
  }

  const passingCurrent = results.filter(result => result.outcome === 'passing_current').length;
  const knownGap = results.filter(result => result.outcome === 'known_gap').length;
  const failedUnexpected = results.filter(result => result.outcome === 'failed_unexpected').length;
  const shadowEvaluated = results.filter(result => result.shadowSummary && result.shadowSummary.hasEvaluatedShadow).length;
  const shadowMatchesExpectation = results.filter(result =>
    result.shadowSummary
    && result.shadowSummary.expectationCount > 0
    && result.shadowSummary.mismatchCount === 0).length;
  const shadowMismatch = results.filter(result =>
    result.shadowSummary && result.shadowSummary.mismatchCount > 0).length;
  const shadowKnownGapInsight = results.filter(result =>
    result.status === 'known_gap'
    && result.shadowSummary
    && result.shadowSummary.insight === 'shadow_points_to_fix').length;
  const shadowMustMatchFailures = results.filter(result =>
    result.shadowSummary && result.shadowSummary.mustMatchMismatchCount > 0).length;
  const s6ShadowTotal = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.total === 'number'
      ? result.s6ShadowSummary.total
      : 0
  ), 0);
  const s6ShadowMatch = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.match === 'number'
      ? result.s6ShadowSummary.match
      : 0
  ), 0);
  const s6ShadowMismatch = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.mismatch === 'number'
      ? result.s6ShadowSummary.mismatch
      : 0
  ), 0);
  const s6ShadowUnknown = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.unknown === 'number'
      ? result.s6ShadowSummary.unknown
      : 0
  ), 0);
  const s6ShadowBlockedWrite = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.blocked_write === 'number'
      ? result.s6ShadowSummary.blocked_write
      : 0
  ), 0);
  const s6ShadowInvalidDecision = results.reduce((sum, result) => sum + (
    result && result.s6ShadowSummary && typeof result.s6ShadowSummary.invalid_decision === 'number'
      ? result.s6ShadowSummary.invalid_decision
      : 0
  ), 0);
  const summary = {
    ok: failedUnexpected === 0 && shadowMustMatchFailures === 0,
    totalScenarios: contracts.length,
    total_scenarios: contracts.length,
    passingCurrent,
    passing_current: passingCurrent,
    knownGap,
    known_gap: knownGap,
    failedUnexpected,
    failed_unexpected: failedUnexpected,
    shadowEvaluated,
    shadow_evaluated: shadowEvaluated,
    shadowMatchesExpectation,
    shadow_matches_expectation: shadowMatchesExpectation,
    shadowMismatch,
    shadow_mismatch: shadowMismatch,
    shadowKnownGapInsight,
    shadow_known_gap_insight: shadowKnownGapInsight,
    shadowMustMatchFailures,
    shadow_must_match_failures: shadowMustMatchFailures,
    s6ShadowTotal,
    s6_shadow_total: s6ShadowTotal,
    s6ShadowMatch,
    s6_shadow_match: s6ShadowMatch,
    s6ShadowMismatch,
    s6_shadow_mismatch: s6ShadowMismatch,
    s6ShadowUnknown,
    s6_shadow_unknown: s6ShadowUnknown,
    s6ShadowBlockedWrite,
    s6_shadow_blocked_write: s6ShadowBlockedWrite,
    s6ShadowInvalidDecision,
    s6_shadow_invalid_decision: s6ShadowInvalidDecision,
    validation,
    results
  };

  if (!opts.silent) printSummary(summary);
  return summary;
}

module.exports = {
  runScenarioContracts,
  executeScenarioContract
};
