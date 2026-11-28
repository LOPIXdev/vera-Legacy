'use strict';

const profile = require('../modules/profile');
const profileGeminiParser = require('../llm/gemini_profile_parser');

const SUPPORTED_PROFILE_INTENTS = profileGeminiParser.SUPPORTED_PROFILE_INTENTS;

const SUPPORTED_PROFILE_FIELDS = profileGeminiParser.SUPPORTED_PROFILE_FIELDS;

const PROFILE_WRITE_CONFIDENCE_THRESHOLD = 0.70;
const PROFILE_SEMANTIC_DEFAULT_CLARIFICATION = 'Profil için boy, hedef kilo veya alerji gibi bir bilgiyi biraz daha net yazar mısın?';
const PROFILE_SEMANTIC_DISABLED_CLARIFICATION = 'Bu profil bilgisini güvenli şekilde anlamak için semantik yorumlama açık olmalı. Boy, kilo, hedef ve alerji bilgilerini ayrı ayrı yazabilir veya sistemi Gemini semantic mode ile çalıştırabiliriz.';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function parseNum(value) {
  const num = Number(String(value).replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeInput(input) {
  if (typeof input === 'string') {
    return {
      rawText: normalizeText(input),
      transcribedText: null,
      messageType: 'text',
      provider: 'cli',
      providerUserId: null,
      metadata: {}
    };
  }

  const src = input && typeof input === 'object' ? input : {};
  return {
    rawText: normalizeText(src.rawText || src.text),
    transcribedText: normalizeText(src.transcribedText) || null,
    messageType: normalizeText(src.messageType) || 'text',
    provider: normalizeText(src.provider) || 'cli',
    providerUserId: src.providerUserId == null ? null : String(src.providerUserId),
    metadata: src.metadata && typeof src.metadata === 'object'
      ? cloneJson(src.metadata)
      : {}
  };
}

function pickText(normalized) {
  return normalizeText(normalized.transcribedText || normalized.rawText);
}

function createResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    intent: normalizeText(src.intent) || 'unknown',
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    fields: src.fields && typeof src.fields === 'object' ? cloneJson(src.fields) : {},
    clarifyingQuestion: src.clarifyingQuestion == null ? null : String(src.clarifyingQuestion),
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : []
  };
}

function buildProfileSemanticClarification(question) {
  const text = normalizeText(question);
  return text || PROFILE_SEMANTIC_DEFAULT_CLARIFICATION;
}

function hasExplicitCalorieMention(text) {
  return /\b(?:kalori|kcal)\b/.test(fold(text));
}

function hasExplicitProteinMention(text) {
  return /\bprotein\b/.test(fold(text));
}

function hasExplicitSleepMention(text) {
  return /\b(?:uyku|sleep)\b/.test(fold(text));
}

function hasExplicitActivityLevelMention(text) {
  return /\b(?:aktivitem|aktivite seviyem|activity level)\b/.test(fold(text));
}

function applyNoInferenceProfileWriteGuard(input, fields, warnings) {
  const nextFields = fields && typeof fields === 'object' ? cloneJson(fields) : {};
  const nextWarnings = Array.isArray(warnings) ? warnings.slice() : [];
  const text = pickText(normalizeInput(input));
  const guardedFields = [
    {
      field: 'targetCaloriesKcal',
      isExplicit: hasExplicitCalorieMention
    },
    {
      field: 'proteinTargetG',
      isExplicit: hasExplicitProteinMention
    },
    {
      field: 'sleepGoalHours',
      isExplicit: hasExplicitSleepMention
    },
    {
      field: 'activityLevel',
      isExplicit: hasExplicitActivityLevelMention
    }
  ];

  for (const item of guardedFields) {
    if (!Object.prototype.hasOwnProperty.call(nextFields, item.field)) continue;
    if (item.isExplicit(text)) continue;
    delete nextFields[item.field];
    nextWarnings.push(`profile_no_inference_removed_${item.field}`);
  }

  return {
    fields: nextFields,
    warnings: nextWarnings
  };
}

function buildProfileGeminiResponseSchema() {
  return profileGeminiParser.buildProfileGeminiResponseSchema();
}

function buildProfileGeminiPrompt(input) {
  return profileGeminiParser.buildProfileGeminiPrompt(input);
}

function validateProfileSemanticResult(result) {
  const validation = profileGeminiParser.validateProfileGeminiResult(result);
  return {
    ok: validation.ok,
    errors: validation.errors
  };
}

function normalizeFoodToken(token) {
  let value = fold(token)
    .replace(/\b(hiç|hic|da|de|ve|ile|bir|da\b|de\b)\b/g, ' ')
    .replace(/[()"'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return '';
  if (/(yi|yı|yu|yü|ni|nı|nu|nü)$/.test(value)) value = value.slice(0, -2);
  if (value.endsWith('ğa') || value.endsWith('ğe')) value = value.slice(0, -2) + 'k';
  else if (value.endsWith('ya') || value.endsWith('ye')) value = value.slice(0, -2);
  else if (value.endsWith('ka') || value.endsWith('ke')) value = value.slice(0, -1);
  else if (value.endsWith('a') || value.endsWith('e')) value = value.slice(0, -1);
  return value.trim();
}

function uniqueList(values) {
  const out = [];
  const seen = new Set();
  for (const item of values || []) {
    const normalized = normalizeFoodToken(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function splitNaturalList(text) {
  return normalizeText(text)
    .split(/\s*,\s*|\s+ve\s+|\s+ile\s+/i)
    .map(part => normalizeText(part))
    .filter(Boolean);
}

function countWords(text) {
  return normalizeText(text).split(/\s+/).filter(Boolean).length;
}

function extractNearestSubjectBeforeMarker(segment, markerRegex) {
  const words = fold(segment)
    .replace(/[()"'`.,;:!?]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const markerIndex = words.findIndex(word => markerRegex.test(word));
  if (markerIndex <= 0) return [];

  const stopWords = new Set([
    've', 'ile', 'bir', 'hic', 'hiç', 'şu', 'su', 'an',
    'boyundayım', 'boyundayim', 'kiloyum', 'hedefim', 'hedef',
    'istiyorum', 'düşmek', 'dusmek', 'profil', 'kurulum', 'var',
    'sevmem', 'istemem', 'hoşlanmam', 'hoslanmam'
  ]);

  const picked = [];
  for (let i = markerIndex - 1; i >= 0; i--) {
    const token = words[i];
    if (!token || /\d/.test(token)) break;
    if (stopWords.has(token)) {
      if (picked.length) break;
      continue;
    }
    picked.unshift(token);
    if (picked.length >= 2) break;
  }
  return picked.length ? [picked.join(' ')] : [];
}

function extractHeightCm(text) {
  const t = fold(text);
  let m = t.match(/(\d{3}|\d(?:[.,]\d{2}))\s*boyunday(?:ı|i)m/);
  if (m) {
    const num = parseNum(m[1]);
    if (num != null) return num > 3 ? Math.round(num) : Math.round(num * 100);
  }
  m = t.match(/boy(?:um|undayım|undayim)?\D{0,8}(\d{1,3}(?:[.,]\d{1,2})?)/);
  if (m) {
    const num = parseNum(m[1]);
    if (num != null) return num > 3 ? Math.round(num) : Math.round(num * 100);
  }
  m = t.match(/(\d{3})\s*(?:cm|santim|santimetre)/);
  if (m) return parseInt(m[1], 10);
  return null;
}

function extractAge(text) {
  const t = fold(text);
  let m = t.match(/(\d{1,3})\s*yaş(?:ındayım|indayim|indayım|ındayim)?/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/yaş(?:ım)?\D{0,6}(\d{1,3})/);
  return m ? parseInt(m[1], 10) : null;
}

function extractBirthYear(text) {
  const t = fold(text);
  let m = t.match(/(\d{4})\s*(?:doğumluyum|dogumluyum)/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/doğum yılım\D{0,6}(\d{4})|dogum yilim\D{0,6}(\d{4})/);
  return m ? parseInt(m[1] || m[2], 10) : null;
}

function extractCurrentWeightKg(text) {
  const t = fold(text);
  let m = t.match(/şu an\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kilo|kg|kiloyum)/);
  if (m) return parseNum(m[1]);
  m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kiloyum|kg(?:'yim)?)/);
  if (m) return parseNum(m[1]);
  m = t.match(/kilo(?:yum)?\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)/);
  return m ? parseNum(m[1]) : null;
}

function extractGoalWeightKg(text) {
  const t = fold(text);
  let m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)[’']?(?:e|a)?\s*düşmek\s*ist/);
  if (m) return parseNum(m[1]);
  m = t.match(/hedef(?:im| kilo(?:m)?)?\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)(?!\d)/);
  if (m) return parseNum(m[1]);
  m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kg|kilo)\s*(?:olmak|inmek|düşmek)\s*ist/);
  return m ? parseNum(m[1]) : null;
}

function extractTargetCalories(text) {
  const t = fold(text);
  let m = t.match(/(\d{3,4})\s*(?:kalori|kcal)/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/(?:kalori|kcal)(?:\s+hedef(?:im)?)?\D{0,8}(\d{3,4})(?!\d)/);
  return m ? parseInt(m[1], 10) : null;
}

function extractProteinTarget(text) {
  const t = fold(text);
  const m = t.match(/protein(?: hedefim)?\D{0,8}(\d{2,3})\s*(?:gram|gr|g)/);
  return m ? parseInt(m[1], 10) : null;
}

function extractSleepGoal(text) {
  const t = fold(text);
  const m = t.match(/uyku hedef(?:im)?\D{0,8}(\d{1,2}(?:[.,]\d)?)\s*(?:saat|sa)/);
  return m ? parseNum(m[1]) : null;
}

function extractSex(text) {
  const t = fold(text);
  if (/\bkadın(?:ım)?\b|\bkadin(?:im)?\b/.test(t)) return 'female';
  if (/\berkek(?:im)?\b/.test(t)) return 'male';
  return null;
}

function extractPrimaryGoal(text) {
  const t = fold(text);
  if (/(düşmek istiyorum|dusmek istiyorum|kilo vermek|zayıflamak|zayiflamak)/.test(t)) return 'lose_weight';
  if (/(kilo almak|hacim kazanmak)/.test(t)) return 'gain_weight';
  if (/(kilomu korumak|kiloyu korumak|korumak istiyorum)/.test(t)) return 'maintain_weight';
  if (/(düzenli uyumak|duzenli uyumak|alışkanlık|aliskanlik|düzen oturtmak|duzen oturtmak)/.test(t)) return 'improve_habits';
  return null;
}

function extractActivityLevel(text) {
  const t = fold(text);
  if (/(aktivitem|aktivite seviyem)\s*(yüksek|yuksek)/.test(t)) return 'high';
  if (/(aktivitem|aktivite seviyem)\s*(orta|medium)/.test(t)) return 'medium';
  if (/(aktivitem|aktivite seviyem)\s*(düşük|dusuk|low)/.test(t)) return 'low';
  if (/(spora pek gitmiyorum|hareketsizim|çok az hareket|cok az hareket)/.test(t)) {
    if (/(yürüyüş yapıyorum|yuruyus yapiyorum|yürüyorum|yuruyorum)/.test(t)) return 'medium';
    return 'low';
  }
  if (/(yürüyüş yapıyorum|yuruyus yapiyorum|düzenli yürüyüş|duzenli yuruyus)/.test(t)) return 'medium';
  return null;
}

function extractDislikedFoods(segments) {
  const out = [];
  for (const segment of segments) {
    const t = fold(segment);
    if (!/(sevmem|istemem|hoşlanmam|hoslanmam|sevmiyorum|sevmiyom)/.test(t)) continue;
    const m = t.match(/(.+?)\s+(?:hiç\s+|hic\s+)?(?:sevmem|istemem|hoşlanmam|hoslanmam|sevmiyorum|sevmiyom)/);
    if (m) {
      const candidateParts = splitNaturalList(m[1]);
      const safeParts = candidateParts.filter(part => countWords(part) <= 4 && !/\d/.test(part));
      if (safeParts.length) {
        out.push(...safeParts);
        continue;
      }
    }
    out.push(...extractNearestSubjectBeforeMarker(segment, /^(sevmem|istemem|hoşlanmam|hoslanmam|sevmiyorum|sevmiyom)$/));
  }
  return uniqueList(out);
}

function extractAllergies(segments) {
  const out = [];
  for (const segment of segments) {
    const t = fold(segment);
    let m = t.match(/(.+?)\s+alerjim var/);
    if (m) {
      const candidateParts = splitNaturalList(m[1]);
      const safeParts = candidateParts.filter(part => countWords(part) <= 4 && !/\d/.test(part));
      if (safeParts.length) {
        out.push(...safeParts);
        continue;
      }
      out.push(...extractNearestSubjectBeforeMarker(segment, /^alerjim$/));
      continue;
    }
    m = t.match(/alerji(?:m)?\s+(.+)/);
    if (m) out.push(...splitNaturalList(m[1]));
  }
  return uniqueList(out);
}

function extractDietaryPreferences(text) {
  const t = fold(text);
  const out = [];
  if (/\bvegan\b/.test(t)) out.push('vegan');
  if (/\bvejetaryen\b/.test(t)) out.push('vejetaryen');
  if (/\bglutensiz\b/.test(t)) out.push('glutensiz');
  if (/\bhelal\b/.test(t)) out.push('helal');
  if (/\bketo\b/.test(t)) out.push('keto');
  return uniqueList(out);
}

function detectSetupIntent(text) {
  const t = fold(text);
  return /(kurulum yapalım|kurulum yapalim|kurulum|başlangıç bilgileri|baslangic bilgileri)/.test(t);
}

function detectSummaryIntent(text) {
  const t = fold(text);
  return /^(profil|profilim|profilimi göster|profilimi goster|profil özeti|profil ozeti)$/.test(t);
}

function inferLocalProfileResult(input, options) {
  const normalized = normalizeInput(input);
  const text = pickText(normalized);
  const segments = text.split(/\s*[;,]\s*/).filter(Boolean);
  const fields = {};
  const warnings = [];

  if (!text) {
    return createResult({
      intent: 'unknown',
      confidence: 0,
      fields: {},
      warnings: ['empty_profile_input']
    });
  }

  if (detectSetupIntent(text)) {
    return createResult({
      intent: 'profile_setup',
      confidence: 0.98,
      fields: {},
      warnings: ['profile_local_parser_used']
    });
  }

  if (detectSummaryIntent(text)) {
    return createResult({
      intent: 'profile_summary',
      confidence: 0.98,
      fields: {},
      warnings: ['profile_local_parser_used']
    });
  }

  const heightCm = extractHeightCm(text);
  if (heightCm != null) fields.heightCm = heightCm;
  const age = extractAge(text);
  if (age != null) fields.age = age;
  const birthYear = extractBirthYear(text);
  if (birthYear != null) fields.birthYear = birthYear;
  const sex = extractSex(text);
  if (sex) fields.sex = sex;
  const currentWeightKg = extractCurrentWeightKg(text);
  if (currentWeightKg != null) fields.currentWeightKg = currentWeightKg;
  const goalWeightKg = extractGoalWeightKg(text);
  if (goalWeightKg != null) fields.goalWeightKg = goalWeightKg;
  const primaryGoal = extractPrimaryGoal(text);
  if (primaryGoal) fields.primaryGoal = primaryGoal;
  const activityLevel = extractActivityLevel(text);
  if (activityLevel) fields.activityLevel = activityLevel;
  const targetCaloriesKcal = extractTargetCalories(text);
  if (targetCaloriesKcal != null) fields.targetCaloriesKcal = targetCaloriesKcal;
  const proteinTargetG = extractProteinTarget(text);
  if (proteinTargetG != null) fields.proteinTargetG = proteinTargetG;
  const sleepGoalHours = extractSleepGoal(text);
  if (sleepGoalHours != null) fields.sleepGoalHours = sleepGoalHours;

  const dislikedFoods = extractDislikedFoods(segments);
  if (dislikedFoods.length) fields.dislikedFoods = dislikedFoods;
  const allergies = extractAllergies(segments);
  if (allergies.length) fields.allergies = allergies;
  const dietaryPreferences = extractDietaryPreferences(text);
  if (dietaryPreferences.length) fields.dietaryPreferences = dietaryPreferences;

  if (!fields.primaryGoal && fields.goalWeightKg != null && fields.currentWeightKg != null) {
    if (fields.goalWeightKg < fields.currentWeightKg) fields.primaryGoal = 'lose_weight';
    else if (fields.goalWeightKg > fields.currentWeightKg) fields.primaryGoal = 'gain_weight';
  }

  const fieldCount = Object.keys(fields).length;
  const profileContextHit = /(boy|hedef|alerji|profil|kurulum|aktivite|uyku|kalori|protein|sevmem|sevmiyorum|hoşlanmam|hoslanmam|vegan|vejetaryen|glutensiz)/.test(fold(text));
  if (fieldCount === 1 && fields.currentWeightKg != null && !profileContextHit) {
    return createResult({
      intent: 'unknown',
      confidence: 0.05,
      fields: {},
      warnings: ['profile_local_parser_skipped_weight_only']
    });
  }
  if (!fieldCount) {
    return createResult({
      intent: 'unknown',
      confidence: 0.08,
      fields: {},
      clarifyingQuestion: /(profil|kurulum|boy|kilo|hedef|alerji|uyku|kalori|protein)/.test(fold(text))
        ? 'Profil için boy, hedef kilo veya alerji gibi bir bilgiyi biraz daha net yazar mısın?'
        : null,
      warnings: ['profile_local_parser_used']
    });
  }

  const explicitPreferenceOnly = fieldCount === 1
    && (Array.isArray(fields.dislikedFoods) && fields.dislikedFoods.length
      || Array.isArray(fields.allergies) && fields.allergies.length
      || Array.isArray(fields.dietaryPreferences) && fields.dietaryPreferences.length);

  return createResult({
    intent: 'profile_update',
    confidence: explicitPreferenceOnly
      ? 0.78
      : Math.min(0.6 + (fieldCount * 0.07), 0.96),
    fields,
    warnings: warnings.concat('profile_local_parser_used')
  });
}

function resolveProfileSemanticMode(options) {
  const opts = options || {};
  const explicit = fold(opts.profileSemanticMode || opts.semanticMode || opts.mode);
  if (explicit === 'mock' || explicit === 'mock-gemini' || explicit === 'local' || explicit === 'local_only') {
    return 'mock';
  }
  if (explicit === 'gemini' || explicit === 'live-gemini') return 'gemini';
  if (explicit === 'disabled' || explicit === 'off') return 'disabled';

  const envMode = fold(process.env.VERA_PROFILE_SEMANTIC_MODE);
  if (envMode === 'mock' || envMode === 'gemini' || envMode === 'disabled') return envMode;
  return 'disabled';
}

function isTrustedProfileWriteMode(mode) {
  return mode === 'mock' || mode === 'gemini';
}

function makeUnknownProfileResult(localResult, warning) {
  const warnings = [];
  if (warning) warnings.push(String(warning));
  if (localResult && Array.isArray(localResult.warnings)) warnings.push(...localResult.warnings);
  return createResult({
    intent: 'unknown',
    confidence: localResult && Number.isFinite(localResult.confidence) ? localResult.confidence : 0,
    fields: {},
    clarifyingQuestion: localResult ? localResult.clarifyingQuestion : null,
    warnings
  });
}

function makeBlockedProfileUpdate(localResult, warning, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const warnings = [];
  if (warning) warnings.push(String(warning));
  if (Array.isArray(opts.warnings)) warnings.push(...opts.warnings.map(String));
  return createResult({
    intent: 'profile_update',
    confidence: Number.isFinite(opts.confidence)
      ? Math.min(opts.confidence, PROFILE_WRITE_CONFIDENCE_THRESHOLD - 0.01)
      : 0.2,
    fields: opts.keepFields && opts.fields && typeof opts.fields === 'object'
      ? cloneJson(opts.fields)
      : {},
    clarifyingQuestion: buildProfileSemanticClarification(
      opts.clarifyingQuestion
      || (localResult && localResult.clarifyingQuestion)
      || null
    ),
    warnings
  });
}

function stripJsonFence(text) {
  const trimmed = normalizeText(text);
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function parseClientResponse(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.intent) {
    return cloneJson(raw);
  }
  if (typeof raw === 'string') return JSON.parse(stripJsonFence(raw));
  if (!raw || typeof raw !== 'object') throw new Error('invalid profile semantic client response');
  if (typeof raw.text === 'string') return JSON.parse(stripJsonFence(raw.text));
  if (typeof raw.output_text === 'string') return JSON.parse(stripJsonFence(raw.output_text));
  const candidate = raw.candidates && raw.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : [];
  const combined = parts
    .map(part => typeof part.text === 'string' ? part.text : '')
    .join('');
  if (combined) return JSON.parse(stripJsonFence(combined));
  throw new Error('profile semantic response text missing');
}

function callProfileClientSync(client, input, options) {
  if (typeof client === 'function') return client(input, options);
  if (client && typeof client.parseProfile === 'function') return client.parseProfile(input, options);
  if (client && typeof client.generateContent === 'function') {
    return client.generateContent({
      model: normalizeText(options && options.model) || process.env.VERA_GEMINI_MODEL || 'gemini-2.5-flash',
      prompt: buildProfileGeminiPrompt(input),
      schema: buildProfileGeminiResponseSchema(),
      input
    });
  }
  throw new Error('invalid profile semantic client');
}

function finalizeGeminiProfileResult(result, localResult, input) {
  const validation = validateProfileSemanticResult(result);
  if (!validation.ok) {
    if (localResult.intent === 'profile_update') {
      return makeBlockedProfileUpdate(localResult, 'profile_gemini_invalid', {
        warnings: validation.errors,
        clarifyingQuestion: result.clarifyingQuestion
      });
    }
    return makeUnknownProfileResult(localResult, 'profile_gemini_invalid');
  }

  if (result.intent === 'profile_update' && result.confidence < PROFILE_WRITE_CONFIDENCE_THRESHOLD) {
    result.clarifyingQuestion = buildProfileSemanticClarification(result.clarifyingQuestion);
    result.warnings.push('profile_gemini_low_confidence');
    return result;
  }

  if (result.intent === 'unknown' && localResult.intent === 'profile_update') {
    return makeBlockedProfileUpdate(localResult, 'profile_gemini_unknown', {
      warnings: result.warnings,
      clarifyingQuestion: result.clarifyingQuestion
    });
  }

  if (result.intent === 'profile_update') {
    const guarded = applyNoInferenceProfileWriteGuard(input, result.fields, result.warnings);
    result.fields = guarded.fields;
    result.warnings = guarded.warnings;
  }

  return result;
}

function parseProfileSemanticInput(input, options) {
  const mode = resolveProfileSemanticMode(options);
  const localResult = inferLocalProfileResult(input, options);
  const client = options && (options.profileGeminiClient || options.geminiClient || options.client);

  if (localResult.intent === 'profile_setup' || localResult.intent === 'profile_summary') {
    return localResult;
  }

  if (mode === 'mock') {
    if (localResult.intent === 'profile_update') {
      const guarded = applyNoInferenceProfileWriteGuard(input, localResult.fields, localResult.warnings);
      localResult.fields = guarded.fields;
      localResult.warnings = guarded.warnings;
    }
    return localResult;
  }

  if (mode === 'disabled') {
    if (localResult.intent === 'profile_update') {
      return makeBlockedProfileUpdate(localResult, 'profile_semantic_disabled');
    }
    return makeUnknownProfileResult(localResult, 'profile_semantic_disabled');
  }

  try {
    const result = createResult(profileGeminiParser.parseProfileWithGeminiSync(input, {
      profileSemanticMode: 'gemini',
      mode: client ? 'sync-client' : 'live',
      client,
      model: options && options.model,
      timeoutMs: options && options.timeoutMs
    }));
    return finalizeGeminiProfileResult(result, localResult, input);
  } catch (err) {
    if (localResult.intent === 'profile_update') {
      return makeBlockedProfileUpdate(localResult, 'profile_gemini_error');
    }
    return makeUnknownProfileResult(localResult, 'profile_gemini_error');
  }
}

async function parseProfileSemanticInputAsync(input, options) {
  const mode = resolveProfileSemanticMode(options);
  const localResult = inferLocalProfileResult(input, options);
  const client = options && (options.profileGeminiClient || options.geminiClient || options.client);

  if (localResult.intent === 'profile_setup' || localResult.intent === 'profile_summary') {
    return localResult;
  }

  if (mode === 'mock') {
    if (localResult.intent === 'profile_update') {
      const guarded = applyNoInferenceProfileWriteGuard(input, localResult.fields, localResult.warnings);
      localResult.fields = guarded.fields;
      localResult.warnings = guarded.warnings;
    }
    return localResult;
  }

  if (mode === 'disabled') {
    if (localResult.intent === 'profile_update') {
      return makeBlockedProfileUpdate(localResult, 'profile_semantic_disabled');
    }
    return makeUnknownProfileResult(localResult, 'profile_semantic_disabled');
  }

  try {
    const result = createResult(await profileGeminiParser.parseProfileWithGemini(input, {
      profileSemanticMode: 'gemini',
      mode: client ? 'async-client' : 'live',
      client,
      model: options && options.model,
      timeoutMs: options && options.timeoutMs
    }));
    return finalizeGeminiProfileResult(result, localResult, input);
  } catch (err) {
    if (localResult.intent === 'profile_update') {
      return makeBlockedProfileUpdate(localResult, 'profile_gemini_error');
    }
    return makeUnknownProfileResult(localResult, 'profile_gemini_error');
  }
}

function validateDeterministicFields(fields, options) {
  return profile.validateProfileFields(fields, options);
}

module.exports = {
  SUPPORTED_PROFILE_INTENTS,
  SUPPORTED_PROFILE_FIELDS,
  PROFILE_WRITE_CONFIDENCE_THRESHOLD,
  PROFILE_SEMANTIC_DISABLED_CLARIFICATION,
  normalizeInput,
  createResult,
  buildProfileGeminiResponseSchema,
  buildProfileGeminiPrompt,
  buildProfileSemanticClarification,
  validateProfileSemanticResult,
  parseProfileSemanticInput,
  parseProfileSemanticInputAsync,
  applyNoInferenceProfileWriteGuard,
  validateDeterministicFields,
  resolveProfileSemanticMode,
  isTrustedProfileWriteMode
};
