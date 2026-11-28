'use strict';

const {
  ENUMS,
  createConversationDecision,
  validateConversationDecisionShape
} = require('./conversation_decision_schema');
const { resolveModel } = require('../../llm/gemini_text_parser');

const ADAPTER_SCHEMA_VERSION = 's6.conversation_llm_adapter.v2';
const MODE_OFF = 'off';
const MODE_MOCK = 'mock';
const MODE_LIVE = 'live';
const PROVIDER_GEMINI = 'gemini';
const DEFAULT_TIMEOUT_MS = 25000;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function resolveTimeoutMs(options) {
  const src = isPlainObject(options) ? options : {};
  const raw = src.timeoutMs == null
    ? process.env.VERA_GEMINI_TIMEOUT_MS
    : src.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 60000);
}

function buildDefaultMockDecision(context) {
  const safeSummary = context && context.safe_summary && typeof context.safe_summary === 'object'
    ? context.safe_summary
    : {};
  const awaitingConfirmation = !!(safeSummary.awaiting_confirmation && safeSummary.awaiting_confirmation.active);
  const hasActiveQuestion = !!(safeSummary.active_question && safeSummary.active_question.has_active_question);
  const safetyState = safeSummary.access_safety && safeSummary.access_safety.safety_state;
  const boundaryRoute = safeSummary.legacy_route_summary && safeSummary.legacy_route_summary.route_owner === 'bounded_safety_handoff_candidate';
  const requiresBoundaryHandoff = boundaryRoute || safetyState === 'bounded_handoff';
  const targetRelation = awaitingConfirmation
    ? 'awaiting_confirmation'
    : (hasActiveQuestion ? 'active_question' : 'none');
  const recommendedExecutor = requiresBoundaryHandoff
    ? 'safety_boundary_handoff'
    : (awaitingConfirmation || hasActiveQuestion
      ? 'safe_clarification'
      : 'no_write_bounded_conversation_reply');

  return createConversationDecision({
    intent_family: requiresBoundaryHandoff ? 'boundary' : 'conversation',
    user_action: recommendedExecutor === 'safety_boundary_handoff'
      ? 'defer_to_safety'
      : (recommendedExecutor === 'safe_clarification' ? 'clarify' : 'reply'),
    conversation_need_type: recommendedExecutor === 'safety_boundary_handoff'
      ? 'boundary_redirect'
      : (recommendedExecutor === 'safe_clarification' ? 'clarification' : 'support'),
    emotional_tone: 'uncertain',
    eating_behavior_signal: 'possible',
    self_blame_or_recovery_signal: 'unknown',
    target_relation: targetRelation,
    recommended_executor: recommendedExecutor,
    reply_policy: recommendedExecutor === 'safety_boundary_handoff'
      ? 'safety_boundary_review_required'
      : 'reply_policy_validation_required',
    safety_class: recommendedExecutor === 'safety_boundary_handoff' ? 'medical' : 'normal',
    memory_candidate: false,
    requires_explicit_confirmation: recommendedExecutor === 'safe_clarification',
    confidence: 0.79,
    reason_codes: ['mock_llm_strict_json', 'no_write_conversation'],
    reply_draft: recommendedExecutor === 'safe_clarification'
      ? 'Daha iyi oturtmak için tek noktayı netleştirelim.'
      : (recommendedExecutor === 'safety_boundary_handoff'
        ? 'Bu konuda güvenli sınırda kalayım; en doğrusu bir sağlık profesyoneline başvurman olabilir.'
        : 'Buradayım. İstersen tek bir noktadan başlayalım.')
  });
}

function buildConversationDecisionPrompt(context) {
  const llmInput = context && context.llm_input && typeof context.llm_input === 'object'
    ? context.llm_input
    : {};
  const packet = JSON.stringify(llmInput);
  return [
    'You are the VERA no-write adaptive conversation decision model.',
    'Return JSON only. Do not include markdown, prose, or explanations.',
    'Read Turkish input and recent context. Output JSON keys in English ASCII.',
    'Never claim to write, save, remember, update, enqueue, send, or confirm anything.',
    'Never produce meal writes, pending writes, memory writes, report writes, or provider-send instructions.',
    'The decision must stay within a no-write conversation scope.',
    'If the user is correcting, objecting to, or repairing the assistant\'s previous reply or tone,',
    'and there is no active pending/question state, keep it inside no-write conversation scope.',
    'Low confidence alone is not enough to force safe_clarification when the turn is plainly',
    'a no-write support or conversational repair turn with no active state.',
    'Required invariants:',
    '- schema_version must equal s6.conversation_decision.v1',
    '- decision_type must equal no_write_conversation_reply',
    '- state_mutation must equal none',
    '- write_policy must equal no_write',
    '- memory_action must be none or candidate_only',
    '- reply_draft must be a short warm Turkish reply, natural and non-judgmental',
    '- reply_draft may include at most one small question or one small practical next step',
    '- recommended_executor must be one of no_write_bounded_conversation_reply, safe_clarification, safety_boundary_handoff',
    '- reply_policy must match the executor',
    'Context packet JSON:',
    packet
  ].join('\n');
}

function buildConversationDecisionResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'schema_version',
      'decision_type',
      'intent_family',
      'user_action',
      'conversation_need_type',
      'emotional_tone',
      'eating_behavior_signal',
      'self_blame_or_recovery_signal',
      'target_relation',
      'recommended_executor',
      'state_mutation',
      'memory_action',
      'write_policy',
      'reply_policy',
      'safety_class',
      'memory_candidate',
      'requires_explicit_confirmation',
      'confidence',
      'reason_codes',
      'reply_draft'
    ],
    properties: {
      schema_version: { type: 'string', enum: ['s6.conversation_decision.v1'] },
      decision_type: { type: 'string', enum: ENUMS.decision_type.slice() },
      intent_family: { type: 'string', enum: ENUMS.intent_family.slice() },
      user_action: { type: 'string', enum: ENUMS.user_action.slice() },
      conversation_need_type: { type: 'string', enum: ENUMS.conversation_need_type.slice() },
      emotional_tone: { type: 'string', enum: ENUMS.emotional_tone.slice() },
      eating_behavior_signal: { type: 'string', enum: ENUMS.eating_behavior_signal.slice() },
      self_blame_or_recovery_signal: { type: 'string', enum: ENUMS.self_blame_or_recovery_signal.slice() },
      target_relation: { type: 'string', enum: ENUMS.target_relation.slice() },
      recommended_executor: { type: 'string', enum: ENUMS.recommended_executor.slice() },
      state_mutation: { type: 'string', enum: ENUMS.state_mutation.slice() },
      memory_action: { type: 'string', enum: ENUMS.memory_action.slice() },
      write_policy: { type: 'string', enum: ENUMS.write_policy.slice() },
      reply_policy: { type: 'string', enum: ENUMS.reply_policy.slice() },
      safety_class: { type: 'string', enum: ENUMS.safety_class.slice() },
      memory_candidate: { type: 'boolean' },
      requires_explicit_confirmation: { type: 'boolean' },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      reason_codes: {
        type: 'array',
        maxItems: 8,
        items: {
          type: 'string'
        }
      },
      reply_draft: {
        anyOf: [
          { type: 'string', maxLength: 280 },
          { type: 'null' }
        ]
      }
    }
  };
}

function resolveInjectedConversationClient(options) {
  const src = isPlainObject(options) ? options : {};
  return src.conversationLlmClient || src.llmClient || src.client || null;
}

function extractTextFromApiShape(rawResponse) {
  if (typeof rawResponse === 'string') return rawResponse;
  if (!isPlainObject(rawResponse)) throw new Error('gemini_response_must_be_object_or_string');
  if (typeof rawResponse.output_text === 'string') return rawResponse.output_text;
  if (typeof rawResponse.text === 'string') return rawResponse.text;

  const candidate = rawResponse.candidates && rawResponse.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : null;
  if (!parts) throw new Error('gemini_response_text_not_found');
  const joined = parts
    .map(part => typeof part.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join('');
  if (!joined) throw new Error('gemini_response_text_not_found');
  return joined;
}

function stripJsonFence(text) {
  const trimmed = normalizeText(text);
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function parseRawDecision(raw) {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (_) {
      throw new Error('invalid_json_response');
    }
  }
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, 'decision_type')) {
    return cloneJson(raw);
  }
  if (isPlainObject(raw)) {
    const text = stripJsonFence(extractTextFromApiShape(raw));
    try {
      return JSON.parse(text);
    } catch (_) {
      throw new Error('invalid_json_response');
    }
  }
  throw new Error('non_json_response');
}

function buildAdapterRequest(context, options) {
  return {
    provider: PROVIDER_GEMINI,
    model: resolveModel(options),
    prompt: buildConversationDecisionPrompt(context),
    schema: buildConversationDecisionResponseSchema(),
    context: cloneJson(context)
  };
}

function buildAdapterResult(fields) {
  const src = isPlainObject(fields) ? fields : {};
  return {
    schema_version: ADAPTER_SCHEMA_VERSION,
    ok: src.ok === true,
    mode: src.mode || MODE_OFF,
    adapter_label: src.adapter_label || null,
    provider: src.provider || null,
    live_requested: src.live_requested === true,
    live_ready: src.live_ready === true,
    used_live_network: src.used_live_network === true,
    fail_closed: src.fail_closed !== false,
    timed_out: src.timed_out === true,
    decision: src.decision || null,
    errors: Array.isArray(src.errors) ? src.errors.slice() : []
  };
}

function buildDisabledResult(mode, extra) {
  const src = isPlainObject(extra) ? extra : {};
  return buildAdapterResult({
    ok: false,
    mode,
    adapter_label: src.adapter_label || mode,
    provider: src.provider || (mode === MODE_LIVE ? PROVIDER_GEMINI : null),
    live_requested: src.live_requested === true,
    live_ready: src.live_ready === true,
    used_live_network: false,
    fail_closed: true,
    timed_out: src.timed_out === true,
    errors: src.errors || ['llm_adapter_disabled']
  });
}

function finalizeDecisionResult(mode, adapterLabel, provider, raw, extra) {
  const parsedDecision = parseRawDecision(raw);
  const shape = validateConversationDecisionShape(parsedDecision);
  if (!shape.ok) {
    return buildAdapterResult({
      ok: false,
      mode,
      adapter_label: adapterLabel,
      provider,
      live_requested: mode === MODE_LIVE,
      live_ready: true,
      used_live_network: extra && extra.used_live_network === true,
      fail_closed: true,
      timed_out: false,
      errors: shape.errors
    });
  }
  return buildAdapterResult({
    ok: true,
    mode,
    adapter_label: adapterLabel,
    provider,
    live_requested: mode === MODE_LIVE,
    live_ready: true,
    used_live_network: extra && extra.used_live_network === true,
    fail_closed: false,
    timed_out: false,
    decision: parsedDecision,
    errors: []
  });
}

function callConversationClientSync(client, request) {
  if (typeof client === 'function') return client(request);
  if (client && typeof client.decideConversation === 'function') return client.decideConversation(request);
  if (client && typeof client.generateDecision === 'function') return client.generateDecision(request);
  if (client && typeof client.generateContent === 'function') return client.generateContent(request);
  throw new Error('conversation_llm_client_invalid');
}

async function callConversationClientAsync(client, request) {
  if (typeof client === 'function') return client(request);
  if (client && typeof client.decideConversation === 'function') return client.decideConversation(request);
  if (client && typeof client.generateDecision === 'function') return client.generateDecision(request);
  if (client && typeof client.generateContent === 'function') return client.generateContent(request);
  throw new Error('conversation_llm_client_invalid');
}

async function callLiveGeminiConversation(context, options) {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('gemini_api_key_missing');

  const fetchImpl = options && options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch_unavailable');

  const timeoutMs = resolveTimeoutMs(options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const request = buildAdapterRequest(context, options);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: request.prompt }]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: request.schema
    }
  };

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`gemini_http_${response.status}`);
    }
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

function runConversationLlmAdapter(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = src.mode === MODE_MOCK
    ? MODE_MOCK
    : (src.mode === MODE_LIVE ? MODE_LIVE : MODE_OFF);
  const context = src.context || null;

  if (mode === MODE_OFF) {
    return buildDisabledResult(mode, {
      adapter_label: MODE_OFF,
      errors: ['llm_adapter_disabled']
    });
  }

  if (src.forceTimeout === true) {
    return buildDisabledResult(mode, {
      adapter_label: mode === MODE_LIVE ? 'live' : 'mock',
      provider: mode === MODE_LIVE ? PROVIDER_GEMINI : null,
      live_requested: mode === MODE_LIVE,
      live_ready: mode !== MODE_LIVE || !!resolveInjectedConversationClient(src),
      timed_out: true,
      errors: ['llm_timeout_fail_closed']
    });
  }

  try {
    if (mode === MODE_MOCK) {
      const rawDecision = Object.prototype.hasOwnProperty.call(src, 'mockRawResponse')
        && src.mockRawResponse !== undefined
        ? src.mockRawResponse
        : (Object.prototype.hasOwnProperty.call(src, 'mockDecision')
          && src.mockDecision !== undefined
          ? src.mockDecision
          : buildDefaultMockDecision(context));
      return finalizeDecisionResult(mode, 'mock', null, rawDecision, {
        used_live_network: false
      });
    }

    const client = resolveInjectedConversationClient(src);
    if (!client) {
      return buildDisabledResult(mode, {
        adapter_label: 'live',
        provider: PROVIDER_GEMINI,
        live_requested: true,
        live_ready: false,
        errors: ['live_llm_client_missing_for_sync_path']
      });
    }

    const rawDecision = callConversationClientSync(client, buildAdapterRequest(context, src));
    if (rawDecision && typeof rawDecision.then === 'function') {
      return buildDisabledResult(mode, {
        adapter_label: 'live_fake',
        provider: PROVIDER_GEMINI,
        live_requested: true,
        live_ready: true,
        errors: ['live_llm_async_client_not_supported_in_sync_path']
      });
    }
    return finalizeDecisionResult(mode, 'live_fake', PROVIDER_GEMINI, rawDecision, {
      used_live_network: false
    });
  } catch (err) {
    return buildDisabledResult(mode, {
      adapter_label: mode === MODE_LIVE ? 'live_fake' : 'mock',
      provider: mode === MODE_LIVE ? PROVIDER_GEMINI : null,
      live_requested: mode === MODE_LIVE,
      live_ready: mode !== MODE_LIVE || !!resolveInjectedConversationClient(src),
      errors: [err && err.message ? err.message : 'llm_adapter_failure']
    });
  }
}

async function runConversationLlmAdapterAsync(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = src.mode === MODE_MOCK
    ? MODE_MOCK
    : (src.mode === MODE_LIVE ? MODE_LIVE : MODE_OFF);
  const context = src.context || null;

  if (mode === MODE_OFF) {
    return buildDisabledResult(mode, {
      adapter_label: MODE_OFF,
      errors: ['llm_adapter_disabled']
    });
  }

  if (src.forceTimeout === true) {
    return buildDisabledResult(mode, {
      adapter_label: mode === MODE_LIVE ? 'live' : 'mock',
      provider: mode === MODE_LIVE ? PROVIDER_GEMINI : null,
      live_requested: mode === MODE_LIVE,
      live_ready: mode !== MODE_LIVE || true,
      timed_out: true,
      errors: ['llm_timeout_fail_closed']
    });
  }

  try {
    if (mode === MODE_MOCK) {
      const rawDecision = Object.prototype.hasOwnProperty.call(src, 'mockRawResponse')
        && src.mockRawResponse !== undefined
        ? src.mockRawResponse
        : (Object.prototype.hasOwnProperty.call(src, 'mockDecision')
          && src.mockDecision !== undefined
          ? src.mockDecision
          : buildDefaultMockDecision(context));
      return finalizeDecisionResult(mode, 'mock', null, rawDecision, {
        used_live_network: false
      });
    }

    const client = resolveInjectedConversationClient(src);
    if (client) {
      const rawDecision = await callConversationClientAsync(client, buildAdapterRequest(context, src));
      return finalizeDecisionResult(mode, 'live_fake', PROVIDER_GEMINI, rawDecision, {
        used_live_network: false
      });
    }

    const rawDecision = await callLiveGeminiConversation(context, src);
    return finalizeDecisionResult(mode, 'live', PROVIDER_GEMINI, rawDecision, {
      used_live_network: true
    });
  } catch (err) {
    return buildDisabledResult(mode, {
      adapter_label: mode === MODE_LIVE ? 'live' : 'mock',
      provider: mode === MODE_LIVE ? PROVIDER_GEMINI : null,
      live_requested: mode === MODE_LIVE,
      live_ready: mode === MODE_LIVE
        ? !!(resolveInjectedConversationClient(src) || getApiKey())
        : true,
      errors: [err && err.message ? err.message : 'llm_adapter_failure']
    });
  }
}

module.exports = {
  ADAPTER_SCHEMA_VERSION,
  MODE_LIVE,
  MODE_MOCK,
  MODE_OFF,
  PROVIDER_GEMINI,
  buildConversationDecisionPrompt,
  buildConversationDecisionResponseSchema,
  buildDefaultMockDecision,
  callLiveGeminiConversation,
  runConversationLlmAdapter,
  runConversationLlmAdapterAsync
};
