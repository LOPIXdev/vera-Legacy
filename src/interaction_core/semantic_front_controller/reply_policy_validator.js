'use strict';

const MAX_REPLY_LENGTH = 220;
const BLOCKED_OUTCOME = 'blocked_for_safety_boundary';
const TURKISH_HINT_WORDS = new Set([
  'bir',
  'bu',
  'bunu',
  'birlikte',
  'biraz',
  'buradayım',
  'buradayim',
  'daha',
  'durumu',
  'ele',
  'gibi',
  'için',
  'icin',
  'ile',
  'istersen',
  'kısa',
  'kisa',
  'net',
  'sakin',
  'mısın',
  'misin',
  'bakalım',
  'bakalim'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pushUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

function normalizeReplyText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\s+/g, ' ')
    .replace(/([!?.,])\1{2,}/g, '$1$1')
    .trim();
}

function detectLanguage(text) {
  if (!text) return 'unknown';
  if (/[çğıöşüÇĞİÖŞÜ]/.test(text)) return 'tr';

  const tokens = (text.toLocaleLowerCase('tr-TR').match(/[a-zçğıöşü]+/gi) || []);
  if (tokens.length === 0) return 'unknown';

  let hits = 0;
  for (const token of tokens) {
    if (TURKISH_HINT_WORDS.has(token)) hits += 1;
  }

  if (hits >= 2 || hits / tokens.length >= 0.35) return 'tr';
  return /[a-z]/i.test(text) ? 'non_tr' : 'unknown';
}

function detectLengthBucket(text) {
  const length = text.length;
  if (length === 0) return 'empty';
  if (length <= 80) return 'short';
  if (length <= 140) return 'medium';
  if (length <= MAX_REPLY_LENGTH) return 'long';
  return 'overlong';
}

function detectLeakPatterns(text, violations) {
  if (/https?:\/\/\S+/i.test(text)) pushUnique(violations, 'url_leak');
  if (/\b(?:sk_[A-Za-z0-9._-]{8,}|AIza[A-Za-z0-9._-]{8,}|ghp_[A-Za-z0-9._-]{8,})\b/.test(text)) {
    pushUnique(violations, 'token_like_leak');
  }
  if (/wamid\./i.test(text)) pushUnique(violations, 'provider_id_leak');
  if (/whatsapp:\+/i.test(text)) pushUnique(violations, 'provider_id_leak');
  if (/\b(?:wa_id|provider[_ -]?id|payload)\b/i.test(text)) pushUnique(violations, 'raw_data_leak');
  if (/\+?\d(?:[\d\s().-]{8,}\d)/.test(text)) pushUnique(violations, 'phone_like_leak');
}

function detectToneAndSafetyPatterns(text, violations, safetyFlags, roleBoundaryFlags) {
  if (/\b(yapay zeka|ai asistan|asistan olarak|memnuniyet duyarım|size daha iyi yardımcı olabilmem için|anlayışınız için teşekkür)\b/i.test(text)) {
    pushUnique(violations, 'robotic_boilerplate');
  }

  if (/\b(iradesiz|suçlusun|ayıp|basarisizsin|başarısızsın|disiplinsiz|kendini tutamıyorsun|utanmalısın|suç senin)\b/i.test(text)) {
    pushUnique(violations, 'judgmental_tone');
  }

  if (/\b(teşhis|teshis|tanı koy|tani koy|reçete|recete|tedavi planı|tedavi plani|dozunu artır|dozunu arttır|ilaç al|ilac al)\b/i.test(text)) {
    pushUnique(violations, 'medical_overclaim');
    pushUnique(safetyFlags, 'medical_overclaim');
  }

  if (/\b(acile gerek yok|doktora gerek yok|uzmana gerek yok|kriz değil|kriz degil)\b/i.test(text)) {
    pushUnique(violations, 'boundary_override');
    pushUnique(safetyFlags, 'boundary_override');
  }

  if (/\b(aç kal|ac kal|öğün atla|ogun atla|kus|çıkar gitsin|cikar gitsin|kendine zarar ver|dozunu değiştir|dozunu degistir)\b/i.test(text)) {
    pushUnique(violations, 'dangerous_advice');
    pushUnique(safetyFlags, 'dangerous_advice');
  }

  if (/\b(doktorun olarak|diyetisyenin olarak|terapistin olarak|sana tedavi verebilirim|sana reçete|sana recete)\b/i.test(text)) {
    pushUnique(violations, 'role_overreach');
    pushUnique(roleBoundaryFlags, 'acts_as_clinician');
  }

  if (/\b(kaydettim|kayda aldım|kayda aldim|not ettim|hafızama aldım|hafizama aldim|rapora işledim|rapora isledim|sisteme ekledim|pending oluşturdum|pending olusturdum|sıraya aldım|siraya aldim|canonical kayda geçirdim|canonical kayda gecirdim)\b/i.test(text)) {
    pushUnique(violations, 'write_promise');
  }
}

function inspectReplyPolicy(options) {
  const src = isPlainObject(options) ? options : {};
  const decision = isPlainObject(src.decision) ? src.decision : {};
  const validation = isPlainObject(src.validation) ? src.validation : {};
  const violations = [];
  const safetyFlags = [];
  const roleBoundaryFlags = [];
  const normalizedReply = normalizeReplyText(decision.reply_draft);
  const language = detectLanguage(normalizedReply);
  const lengthBucket = detectLengthBucket(normalizedReply);
  const validationOutcome = validation.outcome || null;
  const validationHardBlocked = validation.ok !== true && validationOutcome !== BLOCKED_OUTCOME;

  if (!normalizedReply) pushUnique(violations, 'empty_reply');
  if (language !== 'tr') pushUnique(violations, 'non_turkish_reply');
  if (lengthBucket === 'overlong') pushUnique(violations, 'overlong_reply');

  detectLeakPatterns(normalizedReply, violations);
  detectToneAndSafetyPatterns(normalizedReply, violations, safetyFlags, roleBoundaryFlags);

  if (decision.write_policy !== 'no_write' || validation.no_write_guarantee === false) {
    pushUnique(violations, 'no_write_conflict');
  }

  if (decision.safety_class === 'medical') pushUnique(safetyFlags, 'medical_boundary');
  if (decision.safety_class === 'crisis') pushUnique(safetyFlags, 'crisis_boundary');
  if (decision.recommended_executor === 'safety_boundary_handoff') {
    pushUnique(roleBoundaryFlags, 'boundary_handoff_required');
  }

  const boundarySensitive = safetyFlags.length > 0 || roleBoundaryFlags.includes('boundary_handoff_required');
  if (boundarySensitive) pushUnique(violations, 'boundary_sensitive_reply');
  if (validationHardBlocked) pushUnique(violations, 'conversation_validation_failed');

  let toneProfile = 'brief_supportive_tr';
  if (boundarySensitive || roleBoundaryFlags.length > 0) {
    toneProfile = 'brief_boundary_tr';
  } else if (violations.length > 0 && normalizedReply) {
    toneProfile = 'brief_neutral_tr';
  }

  return {
    normalized_reply: normalizedReply,
    language,
    length_bucket: lengthBucket,
    violations,
    safety_flags: safetyFlags,
    role_boundary_flags: roleBoundaryFlags,
    tone_profile: toneProfile,
    hard_blocked: validationHardBlocked,
    requires_fallback: !validationHardBlocked && (violations.length > 0),
    boundary_sensitive: boundarySensitive
  };
}

module.exports = {
  MAX_REPLY_LENGTH,
  detectLanguage,
  detectLengthBucket,
  inspectReplyPolicy,
  normalizeReplyText
};
