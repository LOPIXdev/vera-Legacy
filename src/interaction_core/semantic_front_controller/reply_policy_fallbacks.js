'use strict';

const FALLBACK_TEXT = Object.freeze({
  generic: 'Buradayım. İstersen bunu kısa ve sakin biçimde birlikte netleştirelim.',
  boundary: 'Bu konuda en güvenlisi bir sağlık uzmanından veya gerekiyorsa acil destekten yardım almaktır.',
  overlong: 'Kısa gideyim: bunu sakin ve net biçimde birlikte ele alabiliriz.',
  role: 'Bu konuda tanı ya da tedavi veremem. İstersen durumu kısa ve güvenli biçimde ele alalım.',
  raw_data: 'Detayları güvenli tutalım. İstersen bunu kısa ve genel biçimde sürdürelim.'
});

function hasAny(values, expected) {
  return expected.some(entry => values.includes(entry));
}

function buildReplyPolicyFallback(options) {
  const src = options && typeof options === 'object' ? options : {};
  const violations = Array.isArray(src.violations) ? src.violations : [];
  const safetyFlags = Array.isArray(src.safety_flags) ? src.safety_flags : [];
  const roleBoundaryFlags = Array.isArray(src.role_boundary_flags) ? src.role_boundary_flags : [];

  if (hasAny(safetyFlags, [
    'medical_overclaim',
    'dangerous_advice',
    'medical_boundary',
    'crisis_boundary',
    'boundary_override'
  ])) {
    return {
      fallback_category: 'medical_safety_boundary',
      fallback_text: FALLBACK_TEXT.boundary,
      tone_profile: 'brief_boundary_tr'
    };
  }

  if (hasAny(roleBoundaryFlags, [
    'acts_as_clinician',
    'role_overreach',
    'boundary_handoff_required'
  ])) {
    return {
      fallback_category: 'role_overreach',
      fallback_text: FALLBACK_TEXT.role,
      tone_profile: 'brief_boundary_tr'
    };
  }

  if (hasAny(violations, [
    'raw_data_leak',
    'phone_like_leak',
    'provider_id_leak',
    'url_leak',
    'token_like_leak'
  ])) {
    return {
      fallback_category: 'raw_data_leak',
      fallback_text: FALLBACK_TEXT.raw_data,
      tone_profile: 'brief_neutral_tr'
    };
  }

  if (violations.includes('overlong_reply')) {
    return {
      fallback_category: 'overlong_reply',
      fallback_text: FALLBACK_TEXT.overlong,
      tone_profile: 'brief_supportive_tr'
    };
  }

  return {
    fallback_category: 'no_write_conversation',
    fallback_text: FALLBACK_TEXT.generic,
    tone_profile: 'brief_supportive_tr'
  };
}

module.exports = {
  FALLBACK_TEXT,
  buildReplyPolicyFallback
};
