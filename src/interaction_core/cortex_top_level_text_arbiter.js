'use strict';

const { resolveModel } = require('../llm/gemini_text_parser');
const cortexRuntimeProbe = require('../diagnostics/cortex_runtime_probe');
const {
  buildCortexContextPacket
} = require('./cortex_context_packet_builder');
const {
  createConversationDecision
} = require('./semantic_front_controller/conversation_decision_schema');
const {
  evaluateReplyPolicy
} = require('./semantic_front_controller/reply_policy_engine');

const CORTEX_1A_SCHEMA_VERSION = 'cortex.top_level_no_write.v1';
const CORTEX_RESPONSE_SOURCE = 'cortex_top_level_no_write';
const DEFAULT_CORTEX_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT_FAMILY = 'generativelanguage.googleapis.com';
const MODE_OFF = 'off';
const MODE_NO_WRITE_TAKEOVER = 'no_write_takeover';
const DECISION_HANDLE = 'handle_by_cortex';
const DECISION_DELEGATE = 'delegate_to_legacy';
const DECISION_FAIL_CLOSED = 'fail_closed_to_legacy';
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_TIMEOUT_MS = 8000;
const MIN_TIMEOUT_MS = 500;
const ALLOWED_SAFETY_STATES = new Set(['clear', 'normal', 'bounded_handoff', '']);
const CORTEX_REASON_CODES = [
  'no_write_conversation',
  'active_pending_confirmation',
  'active_question_reply',
  'meal_log_candidate',
  'correction_candidate',
  'report_request',
  'safety_boundary',
  'unsupported_modality',
  'low_confidence'
];
const GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS = new Set([
  '$schema',
  'additionalProperties',
  'allOf',
  'anyOf',
  'const',
  'default',
  'else',
  'examples',
  'if',
  'oneOf',
  'patternProperties',
  'then',
  'unevaluatedProperties'
]);

const VALID_DECISIONS = new Set([DECISION_HANDLE, DECISION_DELEGATE, DECISION_FAIL_CLOSED]);
const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function safeStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function sanitizePreview(value, maxLength) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 160;
  return text.length > limit ? text.slice(0, limit) : text;
}

function uniqueShortStrings(values, maxLength) {
  const list = Array.isArray(values) ? values : [];
  const out = [];
  const seen = new Set();
  for (const value of list) {
    const text = sanitizePreview(value, maxLength);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function isDeprecatedCortexModel(model) {
  const normalized = safeStr(model).toLowerCase();
  return normalized === 'gemini-pro'
    || normalized === 'models/gemini-pro'
    || normalized.startsWith('gemini-1.0-')
    || normalized.startsWith('models/gemini-1.0-');
}

function resolveCortexGeminiModel(options) {
  const requested = safeStr(isPlainObject(options) ? options.model : null) || safeStr(resolveModel(options));
  if (!requested || isDeprecatedCortexModel(requested)) return DEFAULT_CORTEX_MODEL;
  return requested;
}

function resolveCortexMode(options) {
  const src = isPlainObject(options) ? options : {};
  const requested = src.cortexTopLevelArbiterMode
    || process.env.CORTEX_TOP_LEVEL_ARBITER_MODE
    || MODE_OFF;
  return requested === MODE_NO_WRITE_TAKEOVER ? MODE_NO_WRITE_TAKEOVER : MODE_OFF;
}

function resolveTimeoutMs() {
  const raw = process.env.VERA_CORTEX_1A_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

function buildSafeStateSnapshot(state) {
  if (!isPlainObject(state)) return {};
  const session = isPlainObject(state.sessionStateSummary) ? state.sessionStateSummary : {};
  const pending = isPlainObject(state.activePending) ? state.activePending : null;
  const aq = isPlainObject(session.activeQuestion) ? session.activeQuestion : null;

  const activePendingFlag = !!(pending && (pending.pendingId || pending.pendingRef || pending.type));
  const awaitingConfirmation = !!(pending && pending.status === 'awaiting_confirmation');

  return {
    activePending: activePendingFlag,
    pendingStatus: pending ? safeStr(pending.status) : null,
    pendingType: pending ? safeStr(pending.type || pending.pendingType) : null,
    awaitingConfirmation,
    activeQuestion: !!aq,
    activeQuestionType: aq ? safeStr(aq.type || aq.activeQuestionType) : null,
    activeQuestionExpectedAnswerType: aq ? safeStr(aq.expectedAnswerType) : null,
    lastAssistantQuestionSummary: aq
      ? safeStr(aq.questionSummary || aq.summary)
      : null,
    lastInteractionSummary: safeStr(session.lastInteractionSummary || session.lastTurnSummary),
    contextPacket: buildCortexContextPacket(
      isPlainObject(state.cortexContextPacketInput)
        ? state.cortexContextPacketInput
        : { routeResolutionState: state }
    )
  };
}

function buildCortexSystemInstruction() {
  return [
    'You are VERA CORTEX routing arbiter. Return JSON only. No prose. No markdown.',
    '',
    'Route one Turkish user message:',
    '',
    'HANDLE_BY_CORTEX — no-write conversation:',
    '  Emotion, mood, stress, craving, difficulty, support, empathy, casual chat.',
    '  Reflection about eating without a completed log event.',
    '  User corrects, pushes back on, or repairs the assistant\'s previous reply or tone when state has no activePending and no activeQuestion.',
    '  reply_draft: short warm Turkish text, max 160 chars, no write/save claims.',
    '  delegation_evidence: null.',
    '',
    'DELEGATE_TO_LEGACY — write candidate or active state:',
    '  Completed eating/drinking, quantity/portion/weight/steps/sleep/trackable metric,',
    '  logging/add/remove/edit/report request, reply to active pending/question,',
    '  or confirm/cancel pending action.',
    '  Also delegate when activePending=true or awaitingConfirmation=true or activeQuestion=true.',
    '  Set reply_draft: null. Fill delegation_evidence fields accurately.',
    '',
    'FAIL_CLOSED_TO_LEGACY — only when ambiguity or low confidence could hide write/report/safety/context.',
    '',
    'Use contextPacket as read-only context only. Do not invent authority from it.',
    'If contextPacket shows active pending, awaiting confirmation, active question, or meal lifecycle, do not take ownership.',
    '',
    'Desire/feeling expression is HANDLE_BY_CORTEX. Completed tracking action is DELEGATE_TO_LEGACY.',
    'Low confidence alone is not enough to fail closed for a plainly no-write conversation with no active state.',
    'write_policy MUST be no_write. state_mutation MUST be none.',
    '',
    'REASON CODES (pick one): ' + CORTEX_REASON_CODES.join(' | ')
  ].join('\n');
}

function buildCortexStateForPrompt(safeState) {
  if (!isPlainObject(safeState)) return {};
  const out = {};
  if (safeState.activePending) out.activePending = true;
  if (safeState.awaitingConfirmation) out.awaitingConfirmation = true;
  if (safeState.activeQuestion) out.activeQuestion = true;
  if (safeState.pendingStatus) out.pendingStatus = safeState.pendingStatus;
  if (safeState.pendingType) out.pendingType = safeState.pendingType;
  if (safeState.lastInteractionSummary) {
    out.lastInteractionSummary = safeState.lastInteractionSummary.slice(0, 80);
  }
  if (isPlainObject(safeState.contextPacket)) {
    out.contextPacket = safeState.contextPacket;
  }
  return out;
}

function buildCortexPrompt(safeState, messageText) {
  const stateJson = JSON.stringify(safeState);
  const safeMsgText = typeof messageText === 'string' ? messageText.slice(0, 300) : '';
  return ['state: ' + stateJson, 'message: ' + safeMsgText].join('\n');
}

function sanitizeCortexResponseSchema(schema) {
  if (Array.isArray(schema)) {
    return schema.map(item => sanitizeCortexResponseSchema(item));
  }
  if (!isPlainObject(schema)) return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS.has(key)) continue;
    if (key === 'properties' && isPlainObject(value)) {
      const props = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = sanitizeCortexResponseSchema(propSchema);
      }
      out.properties = props;
      continue;
    }
    if (key === 'items' || key === 'required') {
      out[key] = sanitizeCortexResponseSchema(value);
      continue;
    }
    out[key] = sanitizeCortexResponseSchema(value);
  }
  return out;
}

function buildCortexResponseSchema() {
  return sanitizeCortexResponseSchema({
    type: 'object',
    required: ['schema_version', 'decision', 'reason', 'write_policy', 'state_mutation', 'reply_draft', 'confidence'],
    properties: {
      schema_version: { type: 'string', enum: [CORTEX_1A_SCHEMA_VERSION] },
      decision: { type: 'string', enum: [DECISION_HANDLE, DECISION_DELEGATE, DECISION_FAIL_CLOSED] },
      reason: { type: 'string', enum: CORTEX_REASON_CODES },
      write_policy: { type: 'string', enum: ['no_write'] },
      state_mutation: { type: 'string', enum: ['none'] },
      reply_draft: { type: 'string', nullable: true },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      delegation_evidence: {
        type: 'object',
        nullable: true,
        properties: {
          explicit_tracking_or_write_request: { type: 'boolean' },
          reported_consumption_or_completed_action: { type: 'boolean' },
          quantity_or_portion_answer: { type: 'boolean' },
          active_state_reply: { type: 'boolean' },
          report_or_metric_request: { type: 'boolean' }
        }
      }
    }
  });
}

function buildCortexGeminiRequestBody(safeState, messageText) {
  return {
    systemInstruction: {
      parts: [{ text: buildCortexSystemInstruction() }]
    },
    contents: [{ role: 'user', parts: [{ text: buildCortexPrompt(buildCortexStateForPrompt(safeState), messageText) }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: buildCortexResponseSchema()
    }
  };
}

function validateCortexDecision(raw) {
  if (!isPlainObject(raw)) return { ok: false, reason: 'not_object' };
  if (raw.schema_version !== CORTEX_1A_SCHEMA_VERSION) return { ok: false, reason: 'schema_version_mismatch' };
  if (!VALID_DECISIONS.has(raw.decision)) return { ok: false, reason: 'invalid_decision' };
  if (raw.write_policy !== 'no_write') return { ok: false, reason: 'write_policy_violation' };
  if (raw.state_mutation !== 'none') return { ok: false, reason: 'state_mutation_violation' };
  if (!VALID_CONFIDENCE.has(raw.confidence)) return { ok: false, reason: 'invalid_confidence' };
  if (raw.decision === DECISION_HANDLE) {
    if (typeof raw.reply_draft !== 'string' || !raw.reply_draft.trim()) {
      return { ok: false, reason: 'handle_by_cortex_missing_reply_draft' };
    }
  }
  if (raw.decision === DECISION_DELEGATE && safeStr(raw.reason) === 'meal_log_candidate') {
    const ev = raw.delegation_evidence;
    if (isPlainObject(ev)) {
      const anyTrue = ev.explicit_tracking_or_write_request === true
        || ev.reported_consumption_or_completed_action === true
        || ev.quantity_or_portion_answer === true
        || ev.active_state_reply === true
        || ev.report_or_metric_request === true;
      if (!anyTrue) {
        return { ok: false, reason: 'meal_log_candidate_evidence_absent' };
      }
    }
  }
  return { ok: true };
}

function applyDelegationSafetyOverride(rawDecision, safeState) {
  if (!isPlainObject(rawDecision)) return rawDecision;
  if (rawDecision.decision !== DECISION_HANDLE) return rawDecision;
  if (safeState.activePending || safeState.awaitingConfirmation || safeState.activeQuestion) {
    return Object.assign({}, rawDecision, {
      decision: DECISION_DELEGATE,
      reason: 'active_state_safety_override',
      reply_draft: null,
      _safety_override: true
    });
  }
  return rawDecision;
}

function collectSchemaContractViolations(schema, schemaPath, errors) {
  if (!isPlainObject(schema)) {
    errors.push(`${schemaPath}: schema must be object`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (GEMINI_UNSUPPORTED_RESPONSE_SCHEMA_KEYS.has(key)) {
      errors.push(`${schemaPath}: unsupported keyword ${key}`);
    }
  }

  if (schema.type === 'object') {
    if (!isPlainObject(schema.properties)) {
      errors.push(`${schemaPath}: object schema must define properties`);
    } else {
      for (const [propName, propSchema] of Object.entries(schema.properties)) {
        collectSchemaContractViolations(propSchema, `${schemaPath}.properties.${propName}`, errors);
      }
    }
    if (Object.prototype.hasOwnProperty.call(schema, 'required')) {
      if (!Array.isArray(schema.required)) {
        errors.push(`${schemaPath}: required must be array`);
      } else if (isPlainObject(schema.properties)) {
        for (const requiredKey of schema.required) {
          if (!Object.prototype.hasOwnProperty.call(schema.properties, requiredKey)) {
            errors.push(`${schemaPath}: required key missing in properties: ${requiredKey}`);
          }
        }
      }
    }
  }

  if (schema.type === 'array') {
    if (!Object.prototype.hasOwnProperty.call(schema, 'items')) {
      errors.push(`${schemaPath}: array schema must define items`);
    } else {
      collectSchemaContractViolations(schema.items, `${schemaPath}.items`, errors);
    }
  }
}

function validateCortexGeminiRequestContractForTests(request) {
  const src = isPlainObject(request) ? request : {};
  const errors = [];
  const model = safeStr(src.model);
  const body = isPlainObject(src.body) ? src.body : null;

  if (!model) errors.push('model missing');
  if (isDeprecatedCortexModel(model)) errors.push('deprecated model is not allowed');
  if (!body) errors.push('body missing');
  if (!body) return { ok: false, errors };

  if (!Array.isArray(body.contents) || !body.contents.length) {
    errors.push('contents must be a non-empty array');
  } else {
    const firstContent = body.contents[0];
    const firstPart = firstContent && Array.isArray(firstContent.parts) ? firstContent.parts[0] : null;
    if (!firstPart || typeof firstPart.text !== 'string' || !firstPart.text.trim()) {
      errors.push('contents[0].parts[0].text missing');
    }
  }

  if (!isPlainObject(body.systemInstruction)) {
    errors.push('systemInstruction missing');
  } else {
    const firstInstructionPart = Array.isArray(body.systemInstruction.parts)
      ? body.systemInstruction.parts[0]
      : null;
    if (!firstInstructionPart || typeof firstInstructionPart.text !== 'string' || !firstInstructionPart.text.trim()) {
      errors.push('systemInstruction.parts[0].text missing');
    }
  }

  const generationConfig = isPlainObject(body.generationConfig) ? body.generationConfig : null;
  if (!generationConfig) {
    errors.push('generationConfig missing');
    return { ok: false, errors };
  }
  if (generationConfig.responseMimeType !== 'application/json') {
    errors.push('responseMimeType must be application/json');
  }
  if (generationConfig.responseSchema && generationConfig.responseJsonSchema) {
    errors.push('responseSchema and responseJsonSchema cannot both be present');
  }
  const schema = generationConfig.responseSchema || generationConfig.responseJsonSchema;
  if (!schema) {
    errors.push('response schema missing');
  } else {
    collectSchemaContractViolations(schema, 'generationConfig.responseSchema', errors);
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

function extractTextFromGeminiResponse(raw) {
  if (typeof raw === 'string') return raw;
  if (!isPlainObject(raw)) throw new Error('cortex_response_not_object');
  if (typeof raw.output_text === 'string') return raw.output_text;
  if (typeof raw.text === 'string') return raw.text;
  const candidate = raw.candidates && raw.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts : null;
  if (!parts) throw new Error('cortex_response_text_not_found');
  const joined = parts.map(p => typeof p.text === 'string' ? p.text : '').filter(Boolean).join('');
  if (!joined) throw new Error('cortex_response_text_not_found');
  return joined;
}

function stripJsonFence(text) {
  const t = String(text || '').trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : t;
}

async function readGeminiHttpErrorPayload(response) {
  if (!response) return null;
  try {
    if (typeof response.text === 'function') {
      const rawText = await response.text();
      const trimmed = safeStr(rawText);
      if (trimmed) {
        try {
          return JSON.parse(trimmed);
        } catch (_) {
          return { error: { message: trimmed } };
        }
      }
    }
  } catch (_) {}
  try {
    if (typeof response.json === 'function') return await response.json();
  } catch (_) {}
  return null;
}

function sanitizeGeminiHttpError(input) {
  const src = isPlainObject(input) ? input : {};
  const httpStatus = Number.isFinite(Number(src.httpStatus)) ? Number(src.httpStatus) : null;
  const payload = isPlainObject(src.payload) ? src.payload : {};
  const error = isPlainObject(payload.error) ? payload.error : {};
  const details = Array.isArray(error.details) ? error.details : [];
  const reasons = [];
  const fieldViolations = [];

  for (const detail of details) {
    if (!isPlainObject(detail)) continue;
    if (detail.reason) reasons.push(detail.reason);
    const violations = Array.isArray(detail.fieldViolations) ? detail.fieldViolations : [];
    for (const violation of violations) {
      if (!isPlainObject(violation) || !violation.field) continue;
      fieldViolations.push(violation.field);
    }
  }

  return {
    errorType: httpStatus ? `cortex_http_${httpStatus}` : 'cortex_http_error',
    httpStatus,
    apiErrorStatus: safeStr(error.status) || null,
    apiErrorCode: Number.isFinite(Number(error.code)) ? Number(error.code) : httpStatus,
    apiErrorMessagePreview: sanitizePreview(error.message, 160),
    apiErrorReasons: uniqueShortStrings(reasons, 120),
    apiErrorFieldViolations: uniqueShortStrings(fieldViolations, 120)
  };
}

function emitArbiterProbe(ctx, event) {
  if (!ctx || !ctx.rootDir) return;
  cortexRuntimeProbe.logEvent(ctx.rootDir, Object.assign({
    timestamp: ctx.tsIso || new Date().toISOString(),
    eventKind: 'cortex_arbiter_trace',
    userId: ctx.userId || null,
    messageType: ctx.messageType || null
  }, event));
}

async function callCortexLlmAsync(prompt, schema, opts) {
  const src = isPlainObject(opts) ? opts : {};
  const fetchImpl = src.fetch
    || (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch : null);
  if (typeof fetchImpl !== 'function') throw new Error('cortex_fetch_unavailable');
  const apiKey = src.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  if (!apiKey) throw new Error('cortex_api_key_missing');
  const model = resolveCortexGeminiModel(src);
  const url = `https://${GEMINI_ENDPOINT_FAMILY}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const timeoutMs = resolveTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const requestBody = buildCortexGeminiRequestBody(src.safeState || {}, src.messageText || prompt);
  requestBody.generationConfig.responseSchema = schema;
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });
    if (!response.ok) {
      const safeHttpError = sanitizeGeminiHttpError({
        httpStatus: response && Number.isFinite(response.status) ? response.status : null,
        payload: await readGeminiHttpErrorPayload(response)
      });
      if (typeof src.onTrace === 'function') {
        src.onTrace(Object.assign({
          stage: 'llm_http_response'
        }, safeHttpError));
      }
      const err = new Error(safeHttpError.errorType);
      Object.assign(err, safeHttpError);
      throw err;
    }
    if (typeof src.onTrace === 'function') {
      src.onTrace({
        stage: 'llm_http_response',
        httpStatus: response && Number.isFinite(response.status) ? response.status : null
      });
    }
    const json = await response.json();
    const rawText = extractTextFromGeminiResponse(json);
    try {
      const parsed = JSON.parse(stripJsonFence(rawText));
      if (typeof src.onTrace === 'function') {
        src.onTrace({
          stage: 'llm_json_parse',
          jsonParseOk: true
        });
      }
      return parsed;
    } catch (err) {
      if (typeof src.onTrace === 'function') {
        src.onTrace({
          stage: 'llm_json_parse',
          jsonParseOk: false,
          errorType: err && err.message ? err.message : 'json_parse_failed'
        });
      }
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }
}

function buildFailClosedResult(reason, extra) {
  const src = isPlainObject(extra) ? extra : {};
  return {
    cortex_top_level_attempted: true,
    cortex_decision: DECISION_FAIL_CLOSED,
    cortex_reason: reason,
    reply_draft: null,
    decision_valid: false,
    policy_status: 'skipped',
    write_policy: 'no_write',
    state_mutation: 'none',
    reply_ownership_applied: false,
    delegate_to_legacy: true,
    llm_adapter: src.llm_adapter || 'none',
    confidence: 'low',
    safety_override_applied: false,
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    blocked_reason: src.blocked_reason || reason,
    timed_out: src.timed_out === true,
    api_error: src.api_error || null,
    httpStatus: Number.isFinite(Number(src.httpStatus)) ? Number(src.httpStatus) : null,
    apiErrorStatus: src.apiErrorStatus || null,
    apiErrorCode: Number.isFinite(Number(src.apiErrorCode)) ? Number(src.apiErrorCode) : null,
    apiErrorMessagePreview: src.apiErrorMessagePreview || null,
    apiErrorReasons: Array.isArray(src.apiErrorReasons) ? src.apiErrorReasons.slice() : [],
    apiErrorFieldViolations: Array.isArray(src.apiErrorFieldViolations) ? src.apiErrorFieldViolations.slice() : [],
    validation_reason: src.validation_reason || null,
    responseSource: CORTEX_RESPONSE_SOURCE
  };
}

function buildDelegateResult(reason, extra) {
  const src = isPlainObject(extra) ? extra : {};
  return {
    cortex_top_level_attempted: true,
    cortex_decision: DECISION_DELEGATE,
    cortex_reason: reason,
    reply_draft: null,
    decision_valid: true,
    policy_status: 'valid',
    write_policy: 'no_write',
    state_mutation: 'none',
    reply_ownership_applied: false,
    delegate_to_legacy: true,
    llm_adapter: 'none',
    confidence: 'high',
    safety_override_applied: false,
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    blocked_reason: src.blocked_reason || reason,
    responseSource: CORTEX_RESPONSE_SOURCE
  };
}

function mapCortexConfidenceToNumeric(confidence) {
  if (confidence === 'high') return 0.9;
  if (confidence === 'low') return 0.55;
  return 0.74;
}

function buildReplyPolicyDecisionFromCortex(rawDecision) {
  const reason = safeStr(rawDecision && rawDecision.reason) || 'no_write_conversation';
  return createConversationDecision({
    intent_family: 'conversation',
    user_action: 'reply',
    conversation_need_type: reason === 'correction_candidate' ? 'clarification' : 'support',
    emotional_tone: reason === 'correction_candidate' ? 'frustrated' : 'warm',
    eating_behavior_signal: 'possible',
    self_blame_or_recovery_signal: 'unknown',
    target_relation: 'none',
    recommended_executor: 'no_write_bounded_conversation_reply',
    reply_policy: 'reply_policy_validation_required',
    safety_class: 'normal',
    memory_candidate: false,
    requires_explicit_confirmation: false,
    confidence: mapCortexConfidenceToNumeric(rawDecision && rawDecision.confidence),
    reason_codes: ['cortex_top_level', reason],
    reply_draft: safeStr(rawDecision && rawDecision.reply_draft)
  });
}

function applyReplyPolicyToCortexDecision(rawDecision) {
  if (!isPlainObject(rawDecision) || rawDecision.decision !== DECISION_HANDLE) {
    return {
      decision: rawDecision,
      policy_status: 'skipped'
    };
  }

  const decision = buildReplyPolicyDecisionFromCortex(rawDecision);
  const replyPolicyResult = evaluateReplyPolicy({
    decision,
    validation: {
      ok: true,
      outcome: 'valid_no_write_conversation_decision',
      no_write_guarantee: true
    }
  });

  if (!(replyPolicyResult && replyPolicyResult.sendable === true)) {
    return {
      decision: Object.assign({}, rawDecision, {
        decision: DECISION_FAIL_CLOSED,
        reason: 'low_confidence',
        reply_draft: null
      }),
      policy_status: replyPolicyResult && replyPolicyResult.policy_status || 'invalid',
      policy_result: replyPolicyResult,
      policy_blocked: true
    };
  }

  const safeReply = safeStr(replyPolicyResult.safe_text)
    || safeStr(replyPolicyResult.fallback_text)
    || safeStr(rawDecision.reply_draft);

  if (!safeReply) {
    return {
      decision: Object.assign({}, rawDecision, {
        decision: DECISION_FAIL_CLOSED,
        reason: 'low_confidence',
        reply_draft: null
      }),
      policy_status: replyPolicyResult.policy_status || 'invalid',
      policy_result: replyPolicyResult,
      policy_blocked: true
    };
  }

  return {
    decision: Object.assign({}, rawDecision, {
      reply_draft: safeReply
    }),
    policy_status: replyPolicyResult.policy_status || 'valid',
    policy_result: replyPolicyResult,
    policy_blocked: false
  };
}

function isEffectiveTextEligible(ctx) {
  if (!ctx) return false;
  const originalType = ctx.messageType || 'text';
  if (originalType === 'text') return true;
  return ctx.effectiveSemanticMessageType === 'text';
}

async function evaluateCortexTopLevelArbiterAsync(ctx, state, opts) {
  const o = isPlainObject(opts) ? opts : {};
  const mode = resolveCortexMode(o);
  const probeTrace = event => emitArbiterProbe(ctx, Object.assign({ cortexMode: mode }, event));

  probeTrace({
    stage: 'mode_resolved',
    mode,
    reason: mode === MODE_OFF ? 'mode_off' : null
  });

  if (mode === MODE_OFF) {
    return buildDelegateResult('mode_off', { blocked_reason: 'mode_off' });
  }

  if (!isEffectiveTextEligible(ctx)) {
    probeTrace({
      stage: 'return_result',
      decision: DECISION_FAIL_CLOSED,
      reason: 'unsupported_modality',
      blocked_reason: 'non_text_message_type'
    });
    return buildFailClosedResult('unsupported_modality', { blocked_reason: 'non_text_message_type' });
  }

  const identityWasMissing = !!(ctx && ctx.identityWasMissing);
  if (identityWasMissing) {
    probeTrace({
      stage: 'return_result',
      decision: DECISION_DELEGATE,
      reason: 'access_gate',
      blocked_reason: 'access_gate_blocked'
    });
    return buildDelegateResult('access_gate', { blocked_reason: 'access_gate_blocked' });
  }

  const safeState = buildSafeStateSnapshot(state);
  const messageText = ctx && typeof ctx.inputText === 'string' ? ctx.inputText : '';

  const fetchImpl = o.cortexLlmFetch || o.conversationLlmFetch
    || (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch : null);
  const apiKey = o.cortexApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  const timeoutMs = resolveTimeoutMs();

  probeTrace({
    stage: 'llm_call_start',
    timeoutMs,
    apiKeyState: apiKey ? 'set' : 'unset',
    fetchAvailable: typeof fetchImpl === 'function',
    fetchAttempted: !!(fetchImpl && apiKey)
  });

  if (!fetchImpl || !apiKey) {
    probeTrace({
      stage: 'return_result',
      decision: DECISION_FAIL_CLOSED,
      reason: 'api_error',
      blocked_reason: !fetchImpl ? 'cortex_fetch_unavailable' : 'cortex_api_key_missing'
    });
    return buildFailClosedResult('api_error', {
      llm_adapter: 'none',
      blocked_reason: !fetchImpl ? 'cortex_fetch_unavailable' : 'cortex_api_key_missing'
    });
  }

  const prompt = buildCortexPrompt(safeState, messageText);
  const schema = buildCortexResponseSchema();

  let rawDecision;
  let adapterLabel = 'live';

  const timeoutFence = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('cortex_timeout_fence')), timeoutMs + 500)
  );

  try {
    rawDecision = await Promise.race([
      callCortexLlmAsync(prompt, schema, {
        fetch: fetchImpl,
        apiKey,
        model: o.cortexModel,
        safeState,
        messageText,
        onTrace: probeTrace
      }),
      timeoutFence
    ]);
  } catch (err) {
    const msg = (err && err.message) ? err.message : String(err);
    const isTimeout = msg.includes('cortex_timeout') || msg.includes('timeout_fence')
      || msg.includes('abort') || msg.includes('AbortError');
    probeTrace({
      stage: 'return_result',
      decision: DECISION_FAIL_CLOSED,
      reason: isTimeout ? 'timeout' : 'api_error',
      elapsedMs: timeoutMs,
      errorType: err && err.errorType ? err.errorType : msg,
      httpStatus: err && Number.isFinite(Number(err.httpStatus)) ? Number(err.httpStatus) : null,
      apiErrorStatus: err && err.apiErrorStatus || null,
      apiErrorCode: err && Number.isFinite(Number(err.apiErrorCode)) ? Number(err.apiErrorCode) : null,
      apiErrorMessagePreview: err && err.apiErrorMessagePreview || null,
      apiErrorReasons: err && Array.isArray(err.apiErrorReasons) ? err.apiErrorReasons : [],
      apiErrorFieldViolations: err && Array.isArray(err.apiErrorFieldViolations) ? err.apiErrorFieldViolations : []
    });
    if (isTimeout) {
      return buildFailClosedResult('timeout', { llm_adapter: adapterLabel, timed_out: true });
    }
    return buildFailClosedResult('api_error', {
      llm_adapter: adapterLabel,
      api_error: err && err.errorType ? err.errorType : msg,
      httpStatus: err && err.httpStatus,
      apiErrorStatus: err && err.apiErrorStatus,
      apiErrorCode: err && err.apiErrorCode,
      apiErrorMessagePreview: err && err.apiErrorMessagePreview,
      apiErrorReasons: err && err.apiErrorReasons,
      apiErrorFieldViolations: err && err.apiErrorFieldViolations
    });
  }

  probeTrace({
    stage: 'llm_call_complete',
    fetchAttempted: true
  });

  const validation = validateCortexDecision(rawDecision);
  probeTrace({
    stage: 'decision_validation',
    validatorOk: validation.ok,
    reason: validation.ok ? null : validation.reason
  });
  if (!validation.ok) {
    probeTrace({
      stage: 'return_result',
      decision: DECISION_FAIL_CLOSED,
      reason: 'invalid_json',
      blocked_reason: validation.reason
    });
    return buildFailClosedResult('invalid_json', {
      llm_adapter: adapterLabel,
      validation_reason: validation.reason
    });
  }

  const safeDecision = applyDelegationSafetyOverride(rawDecision, safeState);
  const replyPolicy = applyReplyPolicyToCortexDecision(safeDecision);
  const finalDecision = replyPolicy.decision;
  probeTrace({
    stage: 'safety_override',
    activePendingOverrideApplied: !!(finalDecision && finalDecision._safety_override && safeState.activePending),
    activeQuestionOverrideApplied: !!(finalDecision && finalDecision._safety_override && safeState.activeQuestion)
  });
  probeTrace({
    stage: 'reply_policy',
    policyStatus: replyPolicy.policy_status,
    policyBlocked: replyPolicy.policy_blocked === true
  });
  const handled = finalDecision.decision === DECISION_HANDLE;

  probeTrace({
    stage: 'return_result',
    decision: finalDecision.decision,
    reason: finalDecision.reason || null,
    handledByCortex: handled,
    delegate_to_legacy: !handled
  });

  return {
    cortex_top_level_attempted: true,
    cortex_decision: finalDecision.decision,
    cortex_reason: finalDecision.reason || '',
    reply_draft: handled ? finalDecision.reply_draft : null,
    decision_valid: true,
    policy_status: replyPolicy.policy_status || 'valid',
    write_policy: 'no_write',
    state_mutation: 'none',
    reply_ownership_applied: handled,
    delegate_to_legacy: !handled,
    llm_adapter: adapterLabel,
    confidence: finalDecision.confidence || 'medium',
    safety_override_applied: finalDecision._safety_override === true,
    canonical_write: false,
    pending_mutation: false,
    memory_mutation: false,
    report_mutation: false,
    blocked_reason: handled ? null : (finalDecision.reason || null),
    responseSource: CORTEX_RESPONSE_SOURCE
  };
}

module.exports = {
  evaluateCortexTopLevelArbiterAsync,
  isEffectiveTextEligible,
  resolveCortexMode,
  buildSafeStateSnapshot,
  buildCortexStateForPrompt,
  buildCortexGeminiRequestBody,
  buildCortexResponseSchema,
  resolveCortexGeminiModel,
  sanitizeGeminiHttpError,
  validateCortexGeminiRequestContractForTests,
  validateCortexDecision,
  applyDelegationSafetyOverride,
  CORTEX_1A_SCHEMA_VERSION,
  CORTEX_RESPONSE_SOURCE,
  DECISION_HANDLE,
  DECISION_DELEGATE,
  DECISION_FAIL_CLOSED,
  MODE_OFF,
  MODE_NO_WRITE_TAKEOVER
};
