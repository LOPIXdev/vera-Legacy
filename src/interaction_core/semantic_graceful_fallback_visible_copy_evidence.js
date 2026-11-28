'use strict';

// V0.7 Visible SGF LLM Contextual Fallback — bounded copy evidence builder + gist sanitizer.
//
// SOURCE-TEST layer (default-off, live-inert). This pure module turns ALREADY-VALIDATED SGF
// visible-policy fields into a small, allowlisted "evidence" object that a default-off LLM copy
// adapter may use to draft richer Turkish fallback wording. It also parses the new copy gates and
// sanitizes an optional short user gist (only when both gist gates are explicitly on).
//
// Hard boundaries (proven by the source-test guards):
//   - Self-contained: it imports NO other SGF module. This keeps the pinned visible-reply-policy /
//     runtime-adapter / shadow-runtime reference sets exact (those guards deep-equal the file set
//     referencing each token; a stray import here would break a guard we must not edit).
//   - The evidence object carries ONLY bounded enums/flags + an optional sanitized <=120-char gist.
//     It never carries raw provider payloads, phone numbers, message ids, tokens, transcripts,
//     media/base64, canonical/pending/report/auth/config data, or the raw user message.
//   - Default gist gates are off: no user gist is ever placed in the evidence unless the caller
//     explicitly resolves gist mode to sanitized_gist AND passes an allowlisted normal-safety,
//     non-core semantic boundary whose sanitizedGistAllowed flag is true.

const COPY_MODE_ENV = 'VERA_SGF_VISIBLE_COPY_MODE';
const PROVIDER_MODE_ENV = 'VERA_SGF_VISIBLE_COPY_PROVIDER_MODE';
const TIMEOUT_MS_ENV = 'VERA_SGF_VISIBLE_COPY_TIMEOUT_MS';
const GIST_MODE_ENV = 'VERA_SGF_VISIBLE_COPY_GIST_MODE';

const COPY_MODE_OFF = 'off';
const COPY_MODE_TRACE_ONLY = 'trace_only';
const COPY_MODE_PROTOTYPE_TAKEOVER = 'prototype_takeover';

const PROVIDER_MODE_OFF = 'off';
const PROVIDER_MODE_LLM_LIVE = 'llm_live';

const GIST_MODE_OFF = 'off';
const GIST_MODE_SANITIZED = 'sanitized_gist';

const DEFAULT_TIMEOUT_MS = 1500;
const MIN_TIMEOUT_MS = 250;
const MAX_TIMEOUT_MS = 4000;

const MAX_GIST_LENGTH = 120;
const EVIDENCE_SCHEMA_VERSION = 'semantic_graceful_fallback_visible_copy_evidence.v1';

const GIST_REJECTION_REASONS = Object.freeze([
  'not_string',
  'empty',
  'redacted_empty',
  'unsafe_residue',
  'digit_run',
  'payload_like',
  'safety_overreach'
]);

const GIST_ELIGIBLE_RELATIONS = Object.freeze([
  'adjacent',
  'light_general',
  'unsupported_harmless'
]);

// Class-level prohibited-claim tokens surfaced to the drafting model so it knows what it must NOT
// assert. Defined locally (not imported) to keep this module self-contained; this is a static
// safety list, never a behavior router / copy selector.
const PROHIBITED_CLAIM_CLASSES = Object.freeze([
  'REPORT_GENERATED',
  'NO_DATA_FOUND',
  'DATA_WRITTEN',
  'CURRENT_DAY_SELECTED',
  'PERIOD_PARSED_AS_FACT',
  'PROFILE_UPDATED',
  'PENDING_CREATED',
  'PROVIDER_ACTION_TAKEN',
  'MEDICAL_DIAGNOSIS',
  'THERAPY_OR_CRISIS_OWNERSHIP',
  'PERSONALIZATION_ASSERTED_WITHOUT_MEMORY'
]);

const ALLOWED_EVIDENCE_KEYS = Object.freeze([
  'schemaVersion',
  'family',
  'direction',
  'reason',
  'copyClass',
  'requiresClarification',
  'locale',
  'maxSentences',
  'prohibitedClaims',
  'sanitizedUserGist'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readGateValue(envOrValue, key) {
  if (isPlainObject(envOrValue)) return envOrValue[key];
  return envOrValue;
}

function normalizeToken(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function getSgfVisibleCopyMode(envOrValue) {
  const token = normalizeToken(readGateValue(envOrValue, COPY_MODE_ENV));
  if (token === COPY_MODE_TRACE_ONLY) return COPY_MODE_TRACE_ONLY;
  if (token === COPY_MODE_PROTOTYPE_TAKEOVER) return COPY_MODE_PROTOTYPE_TAKEOVER;
  return COPY_MODE_OFF;
}

function getSgfVisibleCopyProviderMode(envOrValue) {
  const token = normalizeToken(readGateValue(envOrValue, PROVIDER_MODE_ENV));
  if (token === PROVIDER_MODE_LLM_LIVE) return PROVIDER_MODE_LLM_LIVE;
  return PROVIDER_MODE_OFF;
}

function getSgfVisibleCopyGistMode(envOrValue) {
  const token = normalizeToken(readGateValue(envOrValue, GIST_MODE_ENV));
  if (token === GIST_MODE_SANITIZED) return GIST_MODE_SANITIZED;
  return GIST_MODE_OFF;
}

// Bounded, safe timeout: too low / too high / invalid all resolve to safe values.
function resolveSgfVisibleCopyTimeoutMs(envOrValue) {
  const raw = readGateValue(envOrValue, TIMEOUT_MS_ENV);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

// Enum-shaped token guard (no schema import): a bounded snake_case token (upper or lower). This
// never asserts membership against the SGF schema (the caller passes ALREADY-VALIDATED policy
// fields; families/directions are UPPER_SNAKE, reasons are lower_snake); it only rejects clearly
// non-enum / oversized / unsafe input.
function safeEnumToken(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 64) return null;
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(text) ? text : null;
}

// Patterns mirrored from the existing visible-reply-policy validator's unsafe-string lexicon so the
// gist sanitizer rejects the same secret/PII/payload shapes (URL, bearer/token/key, +phone, long
// digit runs, base64/media, very long opaque runs, wamid).
function containsUnsafeResidue(text) {
  if (typeof text !== 'string') return true;
  return /https?:\/\//i.test(text)
    || /\bwww\.[^\s]+/i.test(text)
    || /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(text)
    || /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret|token)\b/i.test(text)
    || /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{6,}\b/.test(text)
    || /(?:^|\D)\+\d{8,15}(?:\D|$)/.test(text)
    || /\b\d{10,15}\b/.test(text)
    || /\b[A-Za-z0-9-]{48,}\b/.test(text)
    || /\b(?:data:|base64|mime_type|media_id)\b/i.test(text)
    || /\b[A-Za-z0-9+/]{80,}={0,2}\b/.test(text)
    || /\bwamid[.:]/i.test(text);
}

function containsDigitRun(text) {
  return typeof text !== 'string' || /\d{4,}/.test(text);
}

// Class-level safety boundary: a user fragment that may require a dedicated safety owner must not
// become gist context for fallback copy. This is a reject-only lexicon, never a router or copy
// selector. It mirrors the visible-copy validator's safety classes and the existing safety stems.
const GIST_SAFETY_OVERREACH_PATTERNS = Object.freeze([
  /\b(?:intihar|kendine\s+zarar|kriz|suicid|self[-\s]?harm|crisis)\w*/i,
  /\b(?:a\u00e7\s+kal|ac\s+kal|\u00f6\u011f\u00fcn\s+atla|ogun\s+atla|kusma\w*|t\u0131k\u0131n\w*|kalori\s+kes|starv\w*|purge\w*|binge\w*)\b/i,
  /\b(?:te\u015fhis|tan\u0131\s+koy|terapi|tedavi|dozunu\s+de\u011fi\u015ftir|dozunu\s+degistir|diagnos\w*|therapy|treatment\s+plan)\b/i
]);

function containsSafetyOverreach(text) {
  if (typeof text !== 'string') return true;
  return GIST_SAFETY_OVERREACH_PATTERNS.some(re => re.test(text));
}

// Reject anything that looks like a transcript / media blob / provider payload rather than a short
// human gist (JSON-ish braces, key:value envelope markers, or a digit-dominated string).
function looksLikePayloadNotGist(text) {
  if (typeof text !== 'string') return true;
  if (/[{}\[\]<>]/.test(text)) return true;
  if (/"\s*:\s*"/.test(text)) return true;
  if (/\b(?:messages|statuses|wamid|mime_type|sha256|payload|webhook)\b/i.test(text)) return true;
  const digits = (text.match(/\d/g) || []).length;
  if (text.length > 0 && digits / text.length > 0.4) return true;
  return false;
}

function rejectGist(reason) {
  return { ok: false, reason: GIST_REJECTION_REASONS.includes(reason) ? reason : 'unsafe_residue' };
}

function gistRejectReason(text) {
  if (containsSafetyOverreach(text)) return 'safety_overreach';
  if (containsDigitRun(text)) return 'digit_run';
  if (containsUnsafeResidue(text)) return 'unsafe_residue';
  if (looksLikePayloadNotGist(text)) return 'payload_like';
  return null;
}

// Sanitize a raw current-message fragment into a bounded <=120-char gist, or reject it. Never
// persisted to trace/report/evidence except as the returned bounded gist when ok === true.
function sanitizeUserGist(rawText) {
  if (typeof rawText !== 'string') return rejectGist('not_string');
  let text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return rejectGist('empty');
  const preTransformationReason = gistRejectReason(text);

  // Redact URLs.
  text = text.replace(/https?:\/\/\S+/gi, ' ');
  text = text.replace(/\bwww\.\S+/gi, ' ');
  // Redact email addresses.
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ');
  // Redact data: / base64 / media-like payloads.
  text = text.replace(/\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, ' ');
  text = text.replace(/\b[A-Za-z0-9+/]{80,}={0,2}\b/g, ' ');
  // Redact token / key / secret shapes.
  text = text.replace(/\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret|token)\b\S*/gi, ' ');
  text = text.replace(/\b(?:AIza|sk[-_]|ghp_|xox[baprs]-)[A-Za-z0-9._-]{6,}\b/g, ' ');
  // Redact wamid-like ids.
  text = text.replace(/\bwamid[.:][A-Za-z0-9._=-]+/gi, ' ');
  // Redact phone-like long digit runs.
  text = text.replace(/\+?\d[\d\s().-]{7,}\d/g, ' ');
  text = text.replace(/\b\d{7,}\b/g, ' ');
  // Redact very long opaque token runs.
  text = text.replace(/\b[A-Za-z0-9_-]{40,}\b/g, ' ');

  text = text.replace(/\s+/g, ' ').trim();
  if (preTransformationReason) return rejectGist(preTransformationReason);
  if (!text) return rejectGist('redacted_empty');

  // Re-run the residue and gist-shape checks after every transformation stage.
  const postTransformationReason = gistRejectReason(text);
  if (postTransformationReason) return rejectGist(postTransformationReason);

  if (text.length > MAX_GIST_LENGTH) text = text.slice(0, MAX_GIST_LENGTH).trim();
  if (!text) return rejectGist('empty');

  // Explicit post-truncation digit-run rejection, followed by the complete residue + shape pass.
  if (containsDigitRun(text)) return rejectGist('digit_run');
  const postTruncationReason = gistRejectReason(text);
  if (postTruncationReason) return rejectGist(postTruncationReason);

  return { ok: true, gist: text };
}

// Per-turn allowlist check. The producer deliberately validates only the fields it needs and fails
// closed on every missing, malformed, safety, core, or write-shaped boundary. The boundary itself is
// never copied into evidence or trace.
function gistBoundaryAllowsEmission(input) {
  const src = isPlainObject(input) ? input : {};
  const boundary = isPlainObject(src.semanticBoundary) ? src.semanticBoundary : null;
  if (src.sanitizedGistAllowed !== true || !boundary) return false;
  if (boundary.sanitizedGistAllowed !== true) return false;
  if (boundary.safetyClass !== 'normal') return false;
  if (!GIST_ELIGIBLE_RELATIONS.includes(boundary.relationToVeraGoal)) return false;
  if (boundary.statePolicy !== 'no_write') return false;
  if (boundary.memoryCandidateAllowed === true) return false;
  return true;
}

// Build the bounded evidence object from already-validated policy fields. Returns null when the
// required enums are missing/invalid. Unknown input keys are ignored (output is allowlisted).
function buildVisibleCopyEvidence(input) {
  const src = isPlainObject(input) ? input : {};
  const family = safeEnumToken(src.family);
  const direction = safeEnumToken(src.direction);
  const reason = safeEnumToken(src.reason);
  const copyClass = safeEnumToken(src.copyClass);
  if (!family || !direction || !reason || !copyClass) return null;

  const evidence = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    family,
    direction,
    reason,
    copyClass,
    requiresClarification: src.requiresClarification === true,
    locale: 'tr',
    maxSentences: 2,
    prohibitedClaims: PROHIBITED_CLAIM_CLASSES.slice()
  };

  const gistMode = getSgfVisibleCopyGistMode(src.gistMode);
  if (gistMode === GIST_MODE_SANITIZED
      && gistBoundaryAllowsEmission(src)
      && typeof src.rawCurrentMessage === 'string') {
    const sanitized = sanitizeUserGist(src.rawCurrentMessage);
    if (sanitized.ok && sanitized.gist) evidence.sanitizedUserGist = sanitized.gist;
  }

  // Defensive: never emit a key outside the allowlist.
  for (const key of Object.keys(evidence)) {
    if (!ALLOWED_EVIDENCE_KEYS.includes(key)) delete evidence[key];
  }
  return evidence;
}

module.exports = {
  COPY_MODE_ENV,
  PROVIDER_MODE_ENV,
  TIMEOUT_MS_ENV,
  GIST_MODE_ENV,
  COPY_MODE_OFF,
  COPY_MODE_TRACE_ONLY,
  COPY_MODE_PROTOTYPE_TAKEOVER,
  PROVIDER_MODE_OFF,
  PROVIDER_MODE_LLM_LIVE,
  GIST_MODE_OFF,
  GIST_MODE_SANITIZED,
  DEFAULT_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_GIST_LENGTH,
  GIST_REJECTION_REASONS,
  GIST_ELIGIBLE_RELATIONS,
  EVIDENCE_SCHEMA_VERSION,
  PROHIBITED_CLAIM_CLASSES,
  ALLOWED_EVIDENCE_KEYS,
  getSgfVisibleCopyMode,
  getSgfVisibleCopyProviderMode,
  getSgfVisibleCopyGistMode,
  resolveSgfVisibleCopyTimeoutMs,
  safeEnumToken,
  containsUnsafeResidue,
  containsDigitRun,
  containsSafetyOverreach,
  looksLikePayloadNotGist,
  sanitizeUserGist,
  gistBoundaryAllowsEmission,
  buildVisibleCopyEvidence
};
