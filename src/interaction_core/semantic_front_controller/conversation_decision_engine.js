'use strict';

const {
  buildConversationContext
} = require('./conversation_context_builder');
const {
  MODE_LIVE,
  MODE_MOCK,
  MODE_OFF,
  runConversationLlmAdapter,
  runConversationLlmAdapterAsync
} = require('./conversation_llm_adapter');
const {
  buildReplyPolicyHandoff
} = require('./conversation_reply_policy_stub');
const {
  validateConversationDecision
} = require('./conversation_decision_validator');

const ENGINE_SCHEMA_VERSION = 's6.conversation_engine.v2';
const MODE_TEST = 'test';
const MODE_PRODUCTION = 'production';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function resolveConversationDecisionEngineMode(options) {
  const src = isPlainObject(options) ? options : {};
  if (src.conversationEngineMode === MODE_TEST) return MODE_TEST;
  if (src.conversationEngineMode === MODE_PRODUCTION) return MODE_PRODUCTION;
  return MODE_OFF;
}

function resolveConversationLlmMode(engineMode, options) {
  const src = isPlainObject(options) ? options : {};
  if (src.conversationLlmMode === MODE_MOCK) return MODE_MOCK;
  if (src.conversationLlmMode === MODE_LIVE) return MODE_LIVE;
  return engineMode === MODE_PRODUCTION ? MODE_LIVE : MODE_MOCK;
}

function buildConversationEngineMetadata(mode, extra) {
  const src = isPlainObject(extra) ? extra : {};
  const decision = src.decision || null;
  const validation = src.validation || null;
  const handoff = src.reply_policy_handoff || buildReplyPolicyHandoff(decision, validation);

  return {
    schema_version: ENGINE_SCHEMA_VERSION,
    enabled: mode !== MODE_OFF,
    evaluated: src.evaluated === true,
    mode,
    llm: src.llm || {
      mode: MODE_OFF,
      adapter_label: MODE_OFF,
      provider: null,
      live_requested: false,
      live_ready: false,
      used_live_network: false,
      fail_closed: true,
      timed_out: false,
      errors: []
    },
    context_summary: src.context_summary || null,
    decision,
    validation,
    reply_policy_handoff: handoff,
    direct_whatsapp_send_allowed: false,
    no_write_guarantee: true
  };
}

function buildAdapterValidation(adapterResult) {
  return {
    ok: false,
    outcome: 'invalid_conversation_decision',
    errors: adapterResult && Array.isArray(adapterResult.errors)
      ? adapterResult.errors.slice()
      : ['llm_adapter_failure'],
    warnings: [],
    fail_closed: true,
    no_write_guarantee: true
  };
}

function finalizeEvaluation(mode, context, adapterResult) {
  if (!adapterResult.ok || !adapterResult.decision) {
    const validation = buildAdapterValidation(adapterResult);
    const metadata = buildConversationEngineMetadata(mode, {
      evaluated: true,
      llm: {
        mode: adapterResult.mode,
        adapter_label: adapterResult.adapter_label || null,
        provider: adapterResult.provider || null,
        live_requested: adapterResult.live_requested === true,
        live_ready: adapterResult.live_ready === true,
        used_live_network: adapterResult.used_live_network === true,
        fail_closed: adapterResult.fail_closed === true,
        timed_out: adapterResult.timed_out === true,
        errors: adapterResult.errors || []
      },
      context_summary: context.safe_summary,
      decision: null,
      validation: Object.assign({}, validation, {
        direct_whatsapp_send_allowed: false,
        requires_reply_policy_validation: false,
        reply_draft_sendable: false,
        reply_policy_handoff: buildReplyPolicyHandoff(null, validation)
      })
    });
    return Object.assign({}, metadata, { metadata });
  }

  const validation = validateConversationDecision(adapterResult.decision);
  const metadata = buildConversationEngineMetadata(mode, {
    evaluated: true,
    llm: {
      mode: adapterResult.mode,
      adapter_label: adapterResult.adapter_label || null,
      provider: adapterResult.provider || null,
      live_requested: adapterResult.live_requested === true,
      live_ready: adapterResult.live_ready === true,
      used_live_network: adapterResult.used_live_network === true,
      fail_closed: adapterResult.fail_closed === true,
      timed_out: adapterResult.timed_out === true,
      errors: adapterResult.errors || []
    },
    context_summary: context.safe_summary,
    decision: adapterResult.decision,
    validation,
    reply_policy_handoff: buildReplyPolicyHandoff(adapterResult.decision, validation)
  });
  return Object.assign({}, metadata, { metadata });
}

function buildAdapterOptions(mode, context, options) {
  const src = isPlainObject(options) ? options : {};
  return {
    mode: resolveConversationLlmMode(mode, src),
    context,
    mockDecision: src.mockConversationDecision,
    mockRawResponse: src.mockConversationRawResponse,
    forceTimeout: src.forceConversationLlmTimeout === true,
    conversationLlmClient: src.conversationLlmClient || src.llmClient || src.client || null,
    client: src.conversationLlmClient || src.llmClient || src.client || null,
    fetch: src.conversationLlmFetch || src.fetch || null,
    timeoutMs: src.conversationLlmTimeoutMs
  };
}

function evaluateConversationDecisionEngine(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveConversationDecisionEngineMode(src);

  if (mode === MODE_OFF) {
    return {
      schema_version: ENGINE_SCHEMA_VERSION,
      enabled: false,
      evaluated: false,
      mode,
      metadata: null
    };
  }

  try {
    const context = buildConversationContext(src);
    const adapterResult = runConversationLlmAdapter(buildAdapterOptions(mode, context, src));
    return finalizeEvaluation(mode, context, adapterResult);
  } catch (err) {
    const validation = {
      ok: false,
      outcome: 'invalid_conversation_decision',
      errors: [err && err.message ? err.message : 'conversation_engine_failed_closed'],
      warnings: [],
      fail_closed: true,
      no_write_guarantee: true
    };
    const metadata = buildConversationEngineMetadata(mode, {
      evaluated: true,
      llm: {
        mode: resolveConversationLlmMode(mode, src),
        adapter_label: resolveConversationLlmMode(mode, src),
        provider: resolveConversationLlmMode(mode, src) === MODE_LIVE ? 'gemini' : null,
        live_requested: resolveConversationLlmMode(mode, src) === MODE_LIVE,
        live_ready: false,
        used_live_network: false,
        fail_closed: true,
        timed_out: false,
        errors: [err && err.message ? err.message : 'conversation_engine_failed_closed']
      },
      context_summary: null,
      decision: null,
      validation: Object.assign({}, validation, {
        direct_whatsapp_send_allowed: false,
        requires_reply_policy_validation: false,
        reply_draft_sendable: false,
        reply_policy_handoff: buildReplyPolicyHandoff(null, validation)
      })
    });
    return Object.assign({}, metadata, { metadata });
  }
}

async function evaluateConversationDecisionEngineAsync(options) {
  const src = isPlainObject(options) ? options : {};
  const mode = resolveConversationDecisionEngineMode(src);

  if (mode === MODE_OFF) {
    return {
      schema_version: ENGINE_SCHEMA_VERSION,
      enabled: false,
      evaluated: false,
      mode,
      metadata: null
    };
  }

  try {
    const context = buildConversationContext(src);
    const adapterResult = await runConversationLlmAdapterAsync(buildAdapterOptions(mode, context, src));
    return finalizeEvaluation(mode, context, adapterResult);
  } catch (err) {
    const validation = {
      ok: false,
      outcome: 'invalid_conversation_decision',
      errors: [err && err.message ? err.message : 'conversation_engine_failed_closed'],
      warnings: [],
      fail_closed: true,
      no_write_guarantee: true
    };
    const metadata = buildConversationEngineMetadata(mode, {
      evaluated: true,
      llm: {
        mode: resolveConversationLlmMode(mode, src),
        adapter_label: resolveConversationLlmMode(mode, src),
        provider: resolveConversationLlmMode(mode, src) === MODE_LIVE ? 'gemini' : null,
        live_requested: resolveConversationLlmMode(mode, src) === MODE_LIVE,
        live_ready: false,
        used_live_network: false,
        fail_closed: true,
        timed_out: false,
        errors: [err && err.message ? err.message : 'conversation_engine_failed_closed']
      },
      context_summary: null,
      decision: null,
      validation: Object.assign({}, validation, {
        direct_whatsapp_send_allowed: false,
        requires_reply_policy_validation: false,
        reply_draft_sendable: false,
        reply_policy_handoff: buildReplyPolicyHandoff(null, validation)
      })
    });
    return Object.assign({}, metadata, { metadata });
  }
}

module.exports = {
  ENGINE_SCHEMA_VERSION,
  MODE_OFF,
  MODE_PRODUCTION,
  MODE_TEST,
  evaluateConversationDecisionEngine,
  evaluateConversationDecisionEngineAsync,
  resolveConversationDecisionEngineMode
};
