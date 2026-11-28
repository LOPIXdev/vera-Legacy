'use strict';

const REDACTED = '[redacted]';
const FORBIDDEN_KEYS = new Set([
  'rawMessage',
  'rawText',
  'rawPayload',
  'providerUserId',
  'wa_id',
  'phone',
  'phoneNumber',
  'mediaUrl',
  'llm_input',
  'current_message_text',
  'recent_context',
  'assistant_text',
  'reply_text',
  'reply_draft',
  'safe_text',
  'fallback_text',
  'mockRawResponse',
  'mockConversationRawResponse',
  'responseText',
  'outboxResponseText'
]);

function redactString(value) {
  return String(value)
    .replace(/https?:\/\/\S+/gi, REDACTED)
    .replace(/\+?\d(?:[\d\s().-]{8,}\d)/g, REDACTED)
    .replace(/\b\d{10,}\b/g, REDACTED)
    .replace(/\b(?:AIza|sk_[A-Za-z0-9]|pk_[A-Za-z0-9]|ghp_[A-Za-z0-9])[A-Za-z0-9._-]{8,}\b/g, REDACTED)
    .slice(0, 200);
}

function sanitizeDeep(value) {
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' ? redactString(value) : value;
  }

  const output = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    output[key] = sanitizeDeep(entryValue);
  }
  return output;
}

function buildSafeDiagnostics(options) {
  const src = options && typeof options === 'object' ? options : {};
  return sanitizeDeep({
    mode: src.mode || 'off',
    evaluated: src.evaluated === true,
    shadow_only: typeof src.shadow_only === 'boolean' ? src.shadow_only : true,
    execution: src.execution || null,
    legacy_behavior: src.legacy_behavior || null,
    conversation_engine: src.conversation_engine || null,
    adaptive_conversation: src.adaptive_conversation || null,
    takeover: src.takeover || null,
    apply_plan: src.apply_plan || null,
    context_packet: src.context_packet || null,
    decision: src.decision || null,
    validation: src.validation || null,
    scorecard: src.scorecard || null,
    fail_closed: src.fail_closed === true,
    fail_reason: src.fail_reason || null
  });
}

module.exports = {
  FORBIDDEN_KEYS,
  buildSafeDiagnostics,
  sanitizeDeep
};
