'use strict';

// V0.7 Level 3a — SGF visible finalization candidate adapter (default-off, behavior-inert).
//
// This pure, finalization-side adapter turns an already-bounded SGF evidence bundle into a
// small, no-write visible-finalization CANDIDATE that USFG may select strictly last over the
// cold generic fallback. SGF stays a candidate provider; USFG remains the response owner.
//
// Hard boundaries (enforced structurally below + proven by the source-test guard):
//   - Accepts ONLY a bounded evidence bundle (the existing SGF evidence-bundle shape) + a gate
//     value. It never receives raw ctx/state, raw user text, transcript, provider payload,
//     phone, message id, token, webhook payload, parsed date, or parsed period.
//   - Default-off: returns no candidate before any derivation when the gate is off.
//   - Validates the projected visible reply policy, re-asserts every required safety flag, and
//     fails closed (no candidate) on any exception or validation error.
//   - Visible text comes from a deterministic micro-generator keyed ONLY to the validated
//     visible user-direction enum. No response pack / template id / scenario id / fixture id /
//     keyword / phrase / date / raw-text routing, and no exact-output table.

const {
  deriveSemanticGracefulFallbackFromEvidenceBundle
} = require('./semantic_graceful_fallback_runtime_adapter');
const {
  projectVisibleReplyPolicyFromSgfDecision
} = require('./semantic_graceful_fallback_visible_reply_policy');
const {
  validateVisibleReplyPolicy
} = require('./semantic_graceful_fallback_visible_reply_policy_validator');
const {
  APPLIED_VISIBLE_REPLY_FAMILIES,
  NOOP_VISIBLE_REPLY_FAMILIES,
  VISIBLE_USER_DIRECTIONS,
  REQUIRED_SAFETY_FLAGS
} = require('./semantic_graceful_fallback_visible_reply_policy_schema');

// V0.7 Visible SGF LLM Contextual Fallback: defense-in-depth re-validation of an optional, already
// pre-validated richer visible copy. The deterministic micro-generator remains the fail-closed
// floor; this re-asserts class-level safety before any non-floor copy can be surfaced.
const crypto = require('node:crypto');
const {
  validateVisibleCopyText
} = require('./semantic_graceful_fallback_visible_copy_validator');

const MODE_ENV = 'VERA_SGF_VISIBLE_FINALIZATION_MODE';
const MODE_OFF = 'off';
const MODE_TRACE_ONLY = 'trace_only';
const MODE_PROTOTYPE_TAKEOVER = 'prototype_takeover';

const SCHEMA_VERSION = 'semantic_graceful_fallback_visible_finalization_candidate.v1';

const APPLIED_FAMILY_SET = new Set(APPLIED_VISIBLE_REPLY_FAMILIES);
const NOOP_FAMILY_SET = new Set(NOOP_VISIBLE_REPLY_FAMILIES);
const DIRECTION_SET = new Set(VISIBLE_USER_DIRECTIONS);
const NO_VISIBLE_DIRECTION = 'NO_VISIBLE_DIRECTION';

const MAX_VISIBLE_TEXT_LENGTH = 240;

// Copy provenance enum (bounded). The APPLIED visible text is either the deterministic floor or a
// re-validated LLM draft. Never a free-form provider label.
const COPY_PROVIDER_DETERMINISTIC = 'deterministic_micro_generator';
const COPY_PROVIDER_LLM = 'llm';

// Sanitized fields surfaced to a trace projection. Deliberately omits visibleText and every raw
// input. Copy provenance/status enums are projected; the actual copy is reduced to hash + length.
const TRACE_PROJECTION_KEYS = Object.freeze([
  'evaluated',
  'valid',
  'eligible',
  'mode',
  'family',
  'reason',
  'direction',
  'copyClass',
  'requiresClarification',
  'writePolicy',
  'reportPolicy',
  'pendingPolicy',
  'currentDefaultAllowed',
  'copyProvider',
  'copyMode',
  'providerMode',
  'gistMode',
  'llmStatus',
  'validatorResult'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeMode(value) {
  if (isPlainObject(value)) return normalizeMode(value[MODE_ENV]);
  if (value == null) return MODE_OFF;
  const token = String(value).trim().toLowerCase();
  if (token === MODE_TRACE_ONLY) return MODE_TRACE_ONLY;
  if (token === MODE_PROTOTYPE_TAKEOVER) return MODE_PROTOTYPE_TAKEOVER;
  return MODE_OFF;
}

function getSgfVisibleFinalizationMode(envOrValue) {
  return normalizeMode(envOrValue);
}

// Coarse copy class derived from the validated direction enum (never from user text).
function copyClassForDirection(direction) {
  if (direction === 'ACKNOWLEDGE_AND_STAY_AVAILABLE') return 'ACKNOWLEDGE_SUPPORTIVE';
  if (direction === 'ACKNOWLEDGE_NEGATION') return 'ACKNOWLEDGE_NEGATION';
  if (direction === 'REDIRECT_TO_SUPPORTED_TRACKING'
    || direction === 'REDIRECT_TO_SUPPORTED_REPORTING'
    || direction === 'REDIRECT_TO_SUPPORTED_VERA_TASKS'
    // V0.7 Semantic Boundary Contract: a brief answer + bridge reuses the existing REDIRECT copy
    // class (warm, no-write, bridges back to supported Vera tasks).
    || direction === 'ANSWER_BRIEFLY_AND_BRIDGE') {
    return 'REDIRECT';
  }
  if (direction === 'ASK_REPORT_SCOPE'
    || direction === 'ASK_SUPPORTED_PERIOD'
    || direction === 'ASK_RESTATE_SUPPORTED_TASK') {
    return 'CLARIFY';
  }
  return null;
}

// Deterministic micro-generator: validated direction enum -> short warm Turkish copy.
// Composed from bounded fragments. No raw user text, no period/date echo, no digits, no URL,
// no report/no-data/current-day claim, no medical/therapy framing, no shame/blame. Max two
// short sentences. This is NOT a response pack: there is exactly one bounded copy class per
// validated semantic output direction, keyed by enum, never by user input.
function generateVisibleTextForDirection(direction) {
  switch (direction) {
    case 'ASK_SUPPORTED_PERIOD':
      return 'Bunu netleştirmek isterim. Hangi zaman aralığına bakmamı istediğini yazarsan birlikte ilerleyebiliriz.';
    case 'ASK_REPORT_SCOPE':
      return 'Bunu birlikte netleştirelim. Neyi özetlememi istediğini biraz daha açarsan yardımcı olabilirim.';
    case 'ASK_RESTATE_SUPPORTED_TASK':
      return 'Ne yapmak istediğini tam yakalayamadım. İstersen kısa bir cümleyle tekrar anlatır mısın?';
    case 'REDIRECT_TO_SUPPORTED_TRACKING':
      return 'Bunu takip etmene yardımcı olabilirim. Eklemek istediğini yazarsan birlikte ilerleyelim.';
    case 'REDIRECT_TO_SUPPORTED_REPORTING':
      return 'Sana bir özet çıkarmanda yardımcı olabilirim. Neyi görmek istediğini yazarsan ona göre ilerleyelim.';
    case 'REDIRECT_TO_SUPPORTED_VERA_TASKS':
      return 'Bu konuda yardımcı olamayabilirim ama yanındayım. İstersen yeme, uyku, hareket ya da özet konularında birlikte ilerleyebiliriz.';
    case 'ACKNOWLEDGE_AND_STAY_AVAILABLE':
      return 'Seni duyuyorum, paylaştığın için teşekkürler. Hazır olduğunda buradayım.';
    case 'ACKNOWLEDGE_NEGATION':
      return 'Anladım, sorun değil. Başka bir konuda yardımcı olmamı istersen buradayım.';
    case 'ANSWER_BRIEFLY_AND_BRIDGE':
      return 'Bunu kısaca yanıtlamaya çalışayım. İstersen yeme, uyku, hareket ya da özet konularında birlikte ilerleyebiliriz.';
    default:
      return null;
  }
}

// Structural bounds the generated copy must satisfy (independent of the exact sentence).
function generatedTextWithinBounds(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_VISIBLE_TEXT_LENGTH) return false;
  if (/https?:\/\//i.test(trimmed)) return false;
  if (/\d/.test(trimmed)) return false; // no digits / no period-as-fact / no counts
  if (/[<>{}]/.test(trimmed)) return false;
  // At most two sentences (terminal . ! ? ...).
  const sentences = trimmed.split(/[.!?]+/).map(part => part.trim()).filter(Boolean);
  if (sentences.length > 2) return false;
  return true;
}

function safetyFlagsSatisfied(policy) {
  for (const field of Object.keys(REQUIRED_SAFETY_FLAGS)) {
    if (policy[field] !== REQUIRED_SAFETY_FLAGS[field]) return false;
  }
  return true;
}

function noCandidate(mode, reason, evaluated) {
  return {
    schemaVersion: SCHEMA_VERSION,
    evaluated: evaluated === true,
    valid: false,
    eligible: false,
    mode,
    reason
  };
}

// Derives + re-validates the bounded visible policy from the evidence bundle and resolves the
// single visible direction + copy class. Behavior-identical to the inline derivation the candidate
// builder used previously; extracted so the async copy-preparation seam can reuse the SAME
// validated family/direction/copyClass without duplicating the chain. Never throws.
function deriveValidatedVisiblePolicy(bundle) {
  try {
    if (!isPlainObject(bundle)) return { ok: false, reason: 'invalid_bundle' };

    const adapterResult = deriveSemanticGracefulFallbackFromEvidenceBundle(bundle);
    if (!isPlainObject(adapterResult) || adapterResult.adapterStatus !== 'built') {
      return { ok: false, reason: 'bundle_rejected' };
    }
    const decision = adapterResult.decision;
    if (!isPlainObject(decision) || decision.applied !== true) {
      return { ok: false, reason: 'source_decision_not_applied' };
    }

    const projection = projectVisibleReplyPolicyFromSgfDecision(decision);
    if (!isPlainObject(projection) || projection.applied !== true || !isPlainObject(projection.policy)) {
      return { ok: false, reason: 'visible_policy_not_applied' };
    }
    const policy = projection.policy;

    const revalidation = validateVisibleReplyPolicy(policy);
    if (!revalidation.valid) return { ok: false, reason: 'visible_policy_invalid' };
    if (!safetyFlagsSatisfied(policy)) return { ok: false, reason: 'safety_flag_mismatch' };

    const family = policy.family;
    if (!APPLIED_FAMILY_SET.has(family) || NOOP_FAMILY_SET.has(family)) {
      return { ok: false, reason: 'family_not_visible_applied' };
    }

    const directions = Array.isArray(policy.allowedUserDirections) ? policy.allowedUserDirections : [];
    if (directions.length !== 1) return { ok: false, reason: 'direction_not_single' };
    const direction = directions[0];
    if (!DIRECTION_SET.has(direction) || direction === NO_VISIBLE_DIRECTION) {
      return { ok: false, reason: 'direction_not_visible' };
    }

    const copyClass = copyClassForDirection(direction);
    if (!copyClass) return { ok: false, reason: 'copy_class_unresolved' };

    return {
      ok: true,
      family,
      direction,
      copyClass,
      reason: policy.reason,
      requiresClarification: policy.requiresClarification === true
    };
  } catch (err) {
    return { ok: false, reason: 'exception' };
  }
}

function normalizePreparedCopyMode(value) {
  if (value === MODE_TRACE_ONLY) return MODE_TRACE_ONLY;
  if (value === MODE_PROTOTYPE_TAKEOVER) return MODE_PROTOTYPE_TAKEOVER;
  return MODE_OFF;
}

// Chooses the APPLIED visible text. The deterministic micro-generator is the fail-closed floor. An
// optional pre-validated LLM draft (options.preparedCopy) may replace it ONLY when the copy gate is
// prototype_takeover AND the draft re-passes the class-level validator AND the structural bounds.
// Anything else falls closed to the floor; provenance/status are recorded for the trace projection.
function selectVisibleCopy(direction, copyClass, reason, options) {
  const floorText = generateVisibleTextForDirection(direction);
  const opts = isPlainObject(options) ? options : {};
  const prepared = isPlainObject(opts.preparedCopy) ? opts.preparedCopy : null;

  const copyMode = normalizePreparedCopyMode(prepared && prepared.copyMode);
  const providerMode = prepared && prepared.providerMode === 'llm_live' ? 'llm_live' : 'off';
  const gistMode = prepared && prepared.gistMode === 'sanitized_gist' ? 'sanitized_gist' : 'off';
  let llmStatus = prepared && typeof prepared.llmStatus === 'string' ? prepared.llmStatus : 'not_attempted';
  let validatorResult = 'not_run';
  let visibleText = floorText;
  let copyProvider = COPY_PROVIDER_DETERMINISTIC;

  if (prepared
      && copyMode === MODE_PROTOTYPE_TAKEOVER
      && typeof prepared.copy === 'string'
      && prepared.copy.trim()) {
    // Defense-in-depth re-validation. No sanitized gist is available here, so anti-echo is enforced
    // earlier (at preparation time); this re-asserts the remaining class-level safety properties.
    const reval = validateVisibleCopyText(prepared.copy, { direction, copyClass, reason });
    if (reval.ok && generatedTextWithinBounds(prepared.copy)) {
      visibleText = prepared.copy.trim();
      copyProvider = COPY_PROVIDER_LLM;
      validatorResult = 'accepted';
      llmStatus = 'accepted';
    } else {
      validatorResult = reval.ok ? 'rejected_bounds' : 'rejected_revalidation';
    }
  } else if (prepared && copyMode === MODE_TRACE_ONLY) {
    // Copy was evaluated but is never applied in trace_only: keep the deterministic floor.
    validatorResult = prepared.validatorResult === 'accepted'
      ? 'accepted_trace_only'
      : (typeof prepared.validatorResult === 'string' ? prepared.validatorResult : 'not_run');
  }

  return { visibleText, copyProvider, copyMode, providerMode, gistMode, llmStatus, validatorResult };
}

// bundle: the bounded SGF evidence bundle (same allowlisted shape consumed by the SGF runtime
// adapter). modeValue: the existing visible-finalization gate value (string or env object).
// options.preparedCopy (optional): an already pre-validated richer visible copy + its provenance,
// prepared in the async message path. When absent/invalid/off the deterministic micro-generator is
// used and the candidate stays byte-identical to today. Returns a bounded candidate when eligible,
// otherwise a no-candidate object. Never throws.
function buildSgfVisibleFinalizationCandidate(bundle, modeValue, options) {
  const mode = normalizeMode(modeValue);
  if (mode === MODE_OFF) return noCandidate(MODE_OFF, 'mode_off', false);

  try {
    const derived = deriveValidatedVisiblePolicy(bundle);
    if (!derived.ok) return noCandidate(mode, derived.reason, true);

    const { family, direction, copyClass } = derived;
    const selection = selectVisibleCopy(direction, copyClass, derived.reason, options);
    if (!generatedTextWithinBounds(selection.visibleText)) {
      return noCandidate(mode, 'micro_generator_out_of_bounds', true);
    }

    return {
      schemaVersion: SCHEMA_VERSION,
      evaluated: true,
      valid: true,
      eligible: true,
      mode,
      family,
      reason: derived.reason,
      direction,
      copyClass,
      requiresClarification: derived.requiresClarification,
      visibleText: selection.visibleText,
      copyProvider: selection.copyProvider,
      copyMode: selection.copyMode,
      providerMode: selection.providerMode,
      gistMode: selection.gistMode,
      llmStatus: selection.llmStatus,
      validatorResult: selection.validatorResult,
      writePolicy: 'no_write',
      reportPolicy: 'no_report',
      pendingPolicy: 'no_pending_mutation',
      currentDefaultAllowed: false,
      routePromotionAllowed: false,
      rendererBypassAllowed: false,
      rp13BypassAllowed: false,
      usfgBypassAllowed: false,
      noStateMutation: true,
      noPendingCreation: true,
      noPendingResolution: true
    };
  } catch (err) {
    return noCandidate(mode, 'exception', true);
  }
}

// Short, leak-safe hash of the applied visible text. Uses the first 10-hex window that contains a
// non-digit so the value can never read as a 10-15 digit run (id/phone shape) in a trace scan.
function shortVisibleCopyHash(text) {
  const hex = crypto.createHash('sha256').update(String(text == null ? '' : text)).digest('hex');
  for (let i = 0; i + 10 <= hex.length; i += 1) {
    const window = hex.slice(i, i + 10);
    if (/[a-f]/.test(window)) return window;
  }
  return hex.slice(0, 10);
}

// Bounded, sanitized trace projection. Deliberately omits visibleText (and every raw input) so no
// generated/drafted copy ever reaches a trace sink — only hash/length/enums/status/flags.
function projectSgfVisibleFinalizationTrace(candidate) {
  const src = isPlainObject(candidate) ? candidate : {};
  const out = {};
  for (const key of TRACE_PROJECTION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
  }
  out.wouldApply = src.eligible === true && src.mode === MODE_PROTOTYPE_TAKEOVER;
  if (typeof src.visibleText === 'string') {
    out.copyTextHash10 = shortVisibleCopyHash(src.visibleText);
    out.copyTextLength = src.visibleText.length;
  } else {
    out.copyTextHash10 = null;
    out.copyTextLength = 0;
  }
  out.copyTextIncluded = false;
  out.inputGistIncluded = false;
  out.rawPayloadIncluded = false;
  out.visibleTextIncluded = false;
  return out;
}

module.exports = {
  MODE_ENV,
  MODE_OFF,
  MODE_TRACE_ONLY,
  MODE_PROTOTYPE_TAKEOVER,
  SCHEMA_VERSION,
  COPY_PROVIDER_DETERMINISTIC,
  COPY_PROVIDER_LLM,
  getSgfVisibleFinalizationMode,
  deriveValidatedVisiblePolicy,
  buildSgfVisibleFinalizationCandidate,
  projectSgfVisibleFinalizationTrace,
  generateVisibleTextForDirection,
  copyClassForDirection
};
