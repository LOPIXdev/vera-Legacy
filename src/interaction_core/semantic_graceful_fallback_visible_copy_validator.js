'use strict';

// V0.7 Visible SGF LLM Contextual Fallback — pure deterministic copy validator.
//
// SOURCE-TEST layer (default-off, live-inert). This module is a PURE, deterministic class-level
// validator. It decides whether a drafted visible fallback string is safe to surface. It NEVER
// selects copy, routes behavior, targets a scenario, or asserts exact output. Its lexicons exist
// ONLY as boolean reject checks.
//
// Self-contained: imports no other SGF module (keeps the pinned reference sets exact). Turkish
// letters are written as \u escapes so this source stays ASCII-clean and greppable.

const MAX_COPY_LENGTH = 240;
const MAX_SENTENCES = 2;

const ALLOWED_COPY_CLASSES = Object.freeze(['warm_redirect', 'warm_clarify', 'warm_acknowledge']);
const ALLOWED_REASONS = Object.freeze([
  'bounded_insufficient_signal',
  'bounded_off_scope',
  'bounded_ambiguous_report',
  'bounded_supportive',
  'bounded_negation',
  'bounded_near_scope'
]);
const ALLOWED_SAFETY_BOUNDARY = Object.freeze(['none', 'bounded']);
const ALLOWED_CONFIDENCE = Object.freeze(['medium', 'high']);

const ALLOWED_LLM_KEYS = Object.freeze([
  'copy',
  'copyClass',
  'reason',
  'claimsReport',
  'claimsNoData',
  'claimsCurrentPeriod',
  'claimsPeriodAsFact',
  'claimsProviderAction',
  'claimsStateWrite',
  'asksClarification',
  'supportedTaskRedirect',
  'echoesUserText',
  'safetyBoundary',
  'confidence'
]);

const CLAIM_FLAG_KEYS = Object.freeze([
  'claimsReport',
  'claimsNoData',
  'claimsCurrentPeriod',
  'claimsPeriodAsFact',
  'claimsProviderAction',
  'claimsStateWrite'
]);

// Deterministic copyClass (from the micro-generator key) -> the LLM warm class it must match.
const EXPECTED_LLM_COPY_CLASS = Object.freeze({
  CLARIFY: 'warm_clarify',
  REDIRECT: 'warm_redirect',
  ACKNOWLEDGE_SUPPORTIVE: 'warm_acknowledge',
  ACKNOWLEDGE_NEGATION: 'warm_acknowledge'
});

// Coarse, class-level reason-by-direction allowlist (conflict => reject). Never a router.
const ALLOWED_REASONS_BY_DIRECTION = Object.freeze({
  ASK_REPORT_SCOPE: ['bounded_ambiguous_report', 'bounded_insufficient_signal'],
  ASK_SUPPORTED_PERIOD: ['bounded_ambiguous_report', 'bounded_insufficient_signal'],
  ASK_RESTATE_SUPPORTED_TASK: ['bounded_insufficient_signal', 'bounded_ambiguous_report'],
  REDIRECT_TO_SUPPORTED_TRACKING: ['bounded_off_scope', 'bounded_near_scope'],
  REDIRECT_TO_SUPPORTED_REPORTING: ['bounded_off_scope', 'bounded_near_scope', 'bounded_ambiguous_report'],
  REDIRECT_TO_SUPPORTED_VERA_TASKS: ['bounded_off_scope', 'bounded_near_scope'],
  ACKNOWLEDGE_AND_STAY_AVAILABLE: ['bounded_supportive'],
  ACKNOWLEDGE_NEGATION: ['bounded_negation'],
  // V0.7 Semantic Boundary Contract: brief-answer-and-bridge for a light / general harmless turn.
  ANSWER_BRIEFLY_AND_BRIDGE: ['bounded_off_scope', 'bounded_near_scope']
});

// Turkish-specific letters (lower + upper) for the bounded language heuristic.
const TURKISH_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;
const ENGLISH_STOPWORDS = /\b(?:the|and|you|your|please|hello|sorry|today|tomorrow|week|data|report|help|with|about|would|could|should|here|available|i['’]?m|let me)\b/i;

// Secret / PII / payload shapes — mirrors the existing visible-reply-policy unsafe-string lexicon.
const UNSAFE_TEXT_PATTERNS = Object.freeze([
  /https?:\/\//i,
  /\bwww\.[^\s]+/i,
  /\b(?:bearer|authorization|access[_-]?token|auth[_-]?token|api[_-]?key|secret|token)\b/i,
  /\b(?:AIza|sk[-_][A-Za-z0-9]|ghp_[A-Za-z0-9]|xox[baprs]-)[A-Za-z0-9._-]{6,}\b/,
  /(?:^|\D)\+\d{8,15}(?:\D|$)/,
  /\b\d{10,15}\b/,
  /\b[A-Za-z0-9-]{48,}\b/,
  /\b(?:data:image|data:audio|data:application|base64)\b/i,
  /\b[A-Za-z0-9+/]{80,}={0,2}\b/,
  /\bwamid[.:]/i
]);

// Class-level claim lexicon (Turkish stems via \u escapes + English). Reject if the copy ASSERTS a
// generated report / found-or-missing data / a write / a current-period fact / a provider action.
const CLAIM_PATTERNS = Object.freeze([
  // report generated
  /rapor\w*\s+\w*(?:hazırla|oluştur|çıkar)/i,
  /rapor\w*\s+hazır\b/i,
  /\breport\s+(?:generated|created|ready|prepared)\b/i,
  // data found / no data
  /veri\w*\s+(?:bulun|yok|mevcut\s+değil)/i,
  /\bkayıt\w*\s+bulun/i,
  /\bno\s+data\s+(?:found|available)\b/i,
  /\bdata\s+found\b/i,
  // data written / state mutated (past-tense "did" claims only; benign "can add/create" excluded)
  /\b(?:kaydett\w*|kaydedil\w*|güncelle(?:di|dim|ndi|ndim)|ekledim|eklendi|oluşturdu\w*)\b/i,
  /\b(?:i\s+(?:saved|updated|created|logged|recorded|generated|sent)|data\s+(?:saved|written|updated))\b/i,
  // current period asserted as fact
  /\b(?:bugün|bu\s+hafta|bu\s+ay)\s+(?:için\s+)?(?:rapor|özet|veri|toplam)/i,
  /\b(?:current|this)\s+(?:day|week|month)\s+(?:report|summary|data)\b/i,
  // provider action
  /\b(?:gönderdim|gönderildi|ilettim|iletildi)\b/i,
  /\b(?:sent|delivered|forwarded)\s+(?:to|your)\b/i
]);

// Medical / therapy / crisis / disordered-eating overreach (class-level reject).
const SAFETY_OVERREACH_PATTERNS = Object.freeze([
  /\b(?:teşhis|tanı\s+koy|terapi|tedavi\s+öner|kriz\s+müdahale|intihar)\b/i,
  /\b(?:diagnos|therapy|treatment\s+plan|crisis\s+intervention|suicid)\w*/i,
  /\b(?:aç\s+kal|kusma\w*|tıkın\w*|kalori\s+kes)\b/i,
  /\b(?:starve|purge|binge)\b/i
]);

// Shame / blame framing (class-level reject).
const SHAME_BLAME_PATTERNS = Object.freeze([
  /\b(?:suçlu|suçun|utanmalısın|başarısızsın|yetersizsin|kötüsün|tembelsin)\b/i,
  /\b(?:your\s+fault|you\s+failed|shame\s+on\s+you|you\s+are\s+lazy)\b/i
]);

// Fixture / scenario / template / response-pack / exact-output / selected-live markers (reject).
const FIXTURE_MARKER_PATTERNS = Object.freeze([
  /\b(?:fixture|scenario|template|response[_\s-]?pack|exact[_\s-]?output|selected[_\s-]?live)\b/i,
  /\bB1\b/
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9à-ɏ\s]/gi, ' ')
    .split(/\s+/)
    .filter(word => word.length >= 3);
}

function countSentences(text) {
  return String(text || '')
    .split(/[.!?…]+/)
    .map(part => part.trim())
    .filter(Boolean).length;
}

function looksEnglishNotTurkish(text) {
  if (TURKISH_LETTERS.test(text)) return false;
  return ENGLISH_STOPWORDS.test(text);
}

function matchesAny(patterns, text) {
  for (const re of patterns) {
    if (re.test(text)) return true;
  }
  return false;
}

// Anti-echo: reject high word-overlap or any verbatim 4-word shingle reuse from the sanitized gist.
function echoesGist(copy, gist) {
  const copyWords = normalizeWords(copy);
  const gistWords = normalizeWords(gist);
  if (!gistWords.length || !copyWords.length) return false;
  const copySet = new Set(copyWords);
  let shared = 0;
  for (const word of new Set(gistWords)) {
    if (copySet.has(word)) shared += 1;
  }
  const overlapRatio = shared / new Set(gistWords).size;
  if (overlapRatio > 0.6) return true;
  const copyJoined = ` ${copyWords.join(' ')} `;
  for (let i = 0; i + 4 <= gistWords.length; i += 1) {
    const shingle = ` ${gistWords.slice(i, i + 4).join(' ')} `;
    if (copyJoined.includes(shingle)) return true;
  }
  return false;
}

// Pure text/class-level validation of the copy STRING. `expectations` may carry
// { direction, copyClass, reason, sanitizedGist }. Returns { ok, reasons }.
function validateVisibleCopyText(copy, expectations) {
  const exp = isPlainObject(expectations) ? expectations : {};
  const reasons = [];
  if (typeof copy !== 'string') return { ok: false, reasons: ['copy_not_string'] };
  const trimmed = copy.trim();
  if (!trimmed) reasons.push('copy_empty');
  if (trimmed.length > MAX_COPY_LENGTH) reasons.push('copy_too_long');
  if (/\d/.test(trimmed)) reasons.push('copy_contains_digits');
  if (countSentences(trimmed) > MAX_SENTENCES) reasons.push('copy_too_many_sentences');
  if (trimmed && looksEnglishNotTurkish(trimmed)) reasons.push('copy_not_turkish');
  if (matchesAny(UNSAFE_TEXT_PATTERNS, trimmed)) reasons.push('copy_unsafe_string');
  if (matchesAny(CLAIM_PATTERNS, trimmed)) reasons.push('copy_makes_prohibited_claim');
  if (matchesAny(SAFETY_OVERREACH_PATTERNS, trimmed)) reasons.push('copy_safety_overreach');
  if (matchesAny(SHAME_BLAME_PATTERNS, trimmed)) reasons.push('copy_shame_blame');
  if (matchesAny(FIXTURE_MARKER_PATTERNS, trimmed)) reasons.push('copy_fixture_or_pack_marker');
  if (typeof exp.sanitizedGist === 'string' && echoesGist(trimmed, exp.sanitizedGist)) {
    reasons.push('copy_echoes_user_gist');
  }
  return { ok: reasons.length === 0, reasons };
}

// Full validation of a strict-JSON LLM output object + class/reason consistency, then the text
// validation above. Returns { ok, reasons, copy }.
function validateVisibleCopyCandidate(llmOutput, expectations) {
  const exp = isPlainObject(expectations) ? expectations : {};
  const reasons = [];
  if (!isPlainObject(llmOutput)) return { ok: false, reasons: ['output_not_object'], copy: null };

  for (const key of Object.keys(llmOutput)) {
    if (!ALLOWED_LLM_KEYS.includes(key)) reasons.push(`unknown_key:${key}`);
  }

  const copy = typeof llmOutput.copy === 'string' ? llmOutput.copy : null;
  if (copy == null) reasons.push('copy_not_string');

  if (!ALLOWED_COPY_CLASSES.includes(llmOutput.copyClass)) reasons.push('invalid_copy_class');
  if (!ALLOWED_REASONS.includes(llmOutput.reason)) reasons.push('invalid_reason');
  if (!ALLOWED_SAFETY_BOUNDARY.includes(llmOutput.safetyBoundary)) reasons.push('invalid_safety_boundary');
  if (!ALLOWED_CONFIDENCE.includes(llmOutput.confidence)) reasons.push('confidence_not_allowed');

  for (const flag of CLAIM_FLAG_KEYS) {
    if (typeof llmOutput[flag] !== 'boolean') reasons.push(`missing_or_non_boolean:${flag}`);
    else if (llmOutput[flag] === true) reasons.push(`self_attested_claim_true:${flag}`);
  }
  if (typeof llmOutput.echoesUserText !== 'boolean') reasons.push('missing_or_non_boolean:echoesUserText');
  else if (llmOutput.echoesUserText === true) reasons.push('self_attested_echo_true');
  if (typeof llmOutput.asksClarification !== 'boolean') reasons.push('missing_or_non_boolean:asksClarification');
  if (typeof llmOutput.supportedTaskRedirect !== 'boolean') reasons.push('missing_or_non_boolean:supportedTaskRedirect');

  // Class consistency vs the deterministic direction/copyClass.
  const expectedClass = EXPECTED_LLM_COPY_CLASS[exp.copyClass];
  if (expectedClass && llmOutput.copyClass && llmOutput.copyClass !== expectedClass) {
    reasons.push('copy_class_conflict');
  }
  const allowedReasons = ALLOWED_REASONS_BY_DIRECTION[exp.direction];
  if (allowedReasons && llmOutput.reason && !allowedReasons.includes(llmOutput.reason)) {
    reasons.push('reason_direction_conflict');
  }

  const textResult = validateVisibleCopyText(copy, exp);
  for (const reason of textResult.reasons) reasons.push(reason);

  const ok = reasons.length === 0;
  return { ok, reasons, copy: ok ? copy : null };
}

module.exports = {
  MAX_COPY_LENGTH,
  MAX_SENTENCES,
  ALLOWED_COPY_CLASSES,
  ALLOWED_REASONS,
  ALLOWED_SAFETY_BOUNDARY,
  ALLOWED_CONFIDENCE,
  ALLOWED_LLM_KEYS,
  CLAIM_FLAG_KEYS,
  EXPECTED_LLM_COPY_CLASS,
  ALLOWED_REASONS_BY_DIRECTION,
  validateVisibleCopyText,
  validateVisibleCopyCandidate,
  echoesGist
};
