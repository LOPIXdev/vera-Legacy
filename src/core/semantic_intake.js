'use strict';

const geminiTextParser = require('../llm/gemini_text_parser');
const legacyUserUnderstandingPatterns = require('./legacy_user_understanding_patterns');
const profileSemantic = require('./profile_semantic_intake');

const SUPPORTED_INTENTS = [
  'meal_log',
  'weight_log',
  'activity_log',
  'sleep_start',
  'sleep_end',
  'report',
  'weekly_report',
  'recommendation',
  'recovery',
  'onboarding_help',
  'optout',
  'invite_code',
  'fallback',
  'photo_meal_estimate',
  'voice_transcript',
  'confirm_pending',
  'cancel_pending',
  'meal_confirm',
  'meal_cancel',
  'meal_delete',
  'meal_correction',
  'profile_update',
  'profile_summary',
  'profile_setup'
];

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function parseNum(value) {
  return Number(String(value).replace(',', '.'));
}

function parseTurkishNumberWords(text) {
  const units = {
    sifir: 0, sıfır: 0,
    bir: 1, iki: 2, uc: 3, üç: 3, dort: 4, dört: 4, bes: 5, beş: 5,
    alti: 6, altı: 6, yedi: 7, sekiz: 8, dokuz: 9
  };
  const tens = {
    on: 10, yirmi: 20, otuz: 30, kirk: 40, kırk: 40, elli: 50,
    altmis: 60, altmış: 60, yetmis: 70, yetmiş: 70, seksen: 80, doksan: 90
  };
  const tokens = fold(text).replace(/[^a-zçğıöşü\s-]/gi, ' ').split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;

  let current = 0;
  for (const token of tokens) {
    if (token === 'yuz' || token === 'yüz') {
      current = (current || 1) * 100;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(tens, token)) {
      current += tens[token];
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(units, token)) {
      current += units[token];
      continue;
    }
    return null;
  }
  return current > 0 ? current : null;
}

function pickSource(input) {
  if (input.transcribedText) return normalizeText(input.transcribedText);
  if (input.imageAnalysisText) return normalizeText(input.imageAnalysisText);
  return normalizeText(input.rawText);
}

function normalizeSemanticInput(input) {
  if (typeof input === 'string') {
    return {
      source: 'text',
      rawText: normalizeText(input),
      transcribedText: null,
      imageAnalysisText: null,
      messageType: 'text',
      provider: 'cli',
      providerUserId: null,
      metadata: {}
    };
  }

  const src = input && typeof input === 'object' ? input : {};
  return {
    source: normalizeText(src.source) || 'text',
    rawText: src.rawText == null ? null : normalizeText(src.rawText),
    transcribedText: src.transcribedText == null ? null : normalizeText(src.transcribedText),
    imageAnalysisText: src.imageAnalysisText == null ? null : normalizeText(src.imageAnalysisText),
    messageType: normalizeText(src.messageType) || 'text',
    provider: normalizeText(src.provider) || 'cli',
    providerUserId: src.providerUserId == null ? null : String(src.providerUserId),
    metadata: src.metadata && typeof src.metadata === 'object'
      ? JSON.parse(JSON.stringify(src.metadata))
      : {}
  };
}

function createSemanticIntent(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const intent = normalizeText(src.intent) || 'fallback';
  return {
    intent,
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    entities: src.entities && typeof src.entities === 'object' ? src.entities : {},
    needsClarification: !!src.needsClarification,
    clarificationQuestion: src.clarificationQuestion == null ? null : String(src.clarificationQuestion)
  };
}

function createSemanticIntentResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const intents = Array.isArray(src.intents) ? src.intents.map(createSemanticIntent) : [];
  return {
    ok: src.ok !== false,
    mode: normalizeText(src.mode) || 'local_heuristic',
    intents,
    needsClarification: !!src.needsClarification,
    clarificationQuestion: src.clarificationQuestion == null ? null : String(src.clarificationQuestion),
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : []
  };
}

function resolveSemanticMode(options) {
  const opts = options || {};
  const explicit = normalizeText(opts.semanticMode || opts.mode);
  if (explicit === 'gemini' || explicit === 'mock-gemini' || explicit === 'live-gemini') return explicit;
  if (explicit === 'local' || explicit === 'local_only' || explicit === 'local_heuristic') return 'local';
  if (process.env.VERA_LLM_MODE === 'mock') return 'mock-gemini';
  if (process.env.VERA_LLM_MODE === 'live' || process.env.VERA_GEMINI_ENABLED === 'true') return 'live-gemini';
  return 'local';
}

function geminiModeToAdapterMode(mode) {
  if (mode === 'mock-gemini') return 'mock';
  if (mode === 'live-gemini') return 'live';
  if (process.env.VERA_LLM_MODE === 'mock') return 'mock';
  if (process.env.VERA_LLM_MODE === 'live' || process.env.VERA_GEMINI_ENABLED === 'true') return 'live';
  return 'mock';
}

function parseWithGeminiFallback(normalized, options) {
  const opts = options || {};
  const localResult = parseWithLocalHeuristics(normalized);
  const mode = resolveSemanticMode(opts);
  const geminiResult = geminiTextParser.parseTextWithGeminiSync(normalized, {
    mode: geminiModeToAdapterMode(mode),
    semanticMode: mode,
    client: opts.geminiClient || opts.client || null,
    model: opts.model,
    timeoutMs: opts.timeoutMs
  });

  const geminiValidation = geminiTextParser.validateGeminiSemanticResult(geminiResult);
  if (geminiResult && geminiResult.ok === true && geminiValidation.ok) {
    const semanticResult = createSemanticIntentResult(geminiValidation.result);
    const validation = validateSemanticResult(semanticResult);
    if (validation.ok) return semanticResult;
    localResult.warnings.push('gemini_invalid_fallback_used');
    for (const err of validation.errors) localResult.warnings.push(err);
    return localResult;
  }

  localResult.warnings.push('gemini_unavailable_fallback_used');
  const warnings = geminiResult && Array.isArray(geminiResult.warnings) ? geminiResult.warnings : [];
  for (const warning of warnings) localResult.warnings.push(String(warning));
  return localResult;
}

function inferMealType(textFolded) {
  if (/(kahvalt|sabah)/.test(textFolded)) return 'breakfast';
  if (/(ogle|öğle)/.test(textFolded)) return 'lunch';
  if (/(aksam|akşam)/.test(textFolded)) return 'dinner';
  return null;
}

function detectMeal(text) {
  const raw = normalizeText(text);
  const t = fold(raw);
  if (!legacyUserUnderstandingPatterns.hasLegacyMealContextSignal(t)) {
    return null;
  }
  if (!legacyUserUnderstandingPatterns.hasLegacySemanticIntakeMealKeywordSignal(t)) {
    return null;
  }
  return createSemanticIntent({
    intent: 'meal_log',
    confidence: 0.82,
    entities: {
      mealText: raw,
      mealType: inferMealType(t)
    }
  });
}

function detectWeight(text) {
  const t = fold(text);
  let m;
  if ((m = t.match(/(?:tarti|tartı|kilo|kilom)\D{0,12}(\d{2,3}(?:[.,]\d{1,2})?)\b/))) {
    return createSemanticIntent({
      intent: 'weight_log',
      confidence: 0.91,
      entities: { weightKg: parseNum(m[1]) }
    });
  }
  if ((m = t.match(/(?:^|\s)(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:ciktim|çıktım|çiktim|cıktım)\b/))) {
    return createSemanticIntent({
      intent: 'weight_log',
      confidence: 0.9,
      entities: { weightKg: parseNum(m[1]) }
    });
  }
  if ((m = t.match(/(?:tarti|tartı|kilo|kilom)\s+([a-zçğıöşü\s-]+)$/i))) {
    const parsed = parseTurkishNumberWords(m[1]);
    if (parsed != null) {
      return createSemanticIntent({
        intent: 'weight_log',
        confidence: 0.83,
        entities: { weightKg: parsed }
      });
    }
  }
  return null;
}

function detectActivity(text) {
  const t = fold(text);
  const entities = {};
  let m;
  if ((m = t.match(/(\d{2,6})\s*(?:adim|adım)\b/))) {
    entities.steps = parseInt(m[1], 10);
  }
  if ((m = t.match(/(\d{1,3})\s*(?:dk|dakika)\s+(?:yur|yür)/))) {
    entities.walkingMinutes = parseInt(m[1], 10);
  }
  if (!Object.keys(entities).length) return null;
  return createSemanticIntent({
    intent: 'activity_log',
    confidence: 0.88,
    entities
  });
}

function detectSleep(text) {
  const t = fold(text);
  if (/^uyudum$|^uyuyorum$/.test(t)) {
    return createSemanticIntent({ intent: 'sleep_start', confidence: 0.95 });
  }
  if (/^uyandim$|^uyandım$/.test(t)) {
    return createSemanticIntent({ intent: 'sleep_end', confidence: 0.95 });
  }
  return null;
}

function detectReport(text) {
  const t = fold(text);
  if (
    /rapor\s+istiyorum/.test(t)
    || /^rapor$/.test(t)
    || /^rapor\s+ver(?:ir\s+misin)?$/.test(t)
    || /^(gunluk|günlük)\s+rapor$/.test(t)
    || /^(bugunku|bugünkü)\s+rapor$/.test(t)
    || /(bugunku|bugünkü)\s+durumum\s+ne/.test(t)
  ) {
    return createSemanticIntent({ intent: 'report', confidence: 0.86 });
  }
  if (/(haftalik|haftalık)\s+rapor/.test(t)) {
    return createSemanticIntent({ intent: 'weekly_report', confidence: 0.9 });
  }
  return null;
}

function detectRecommendation(text) {
  const t = fold(text);
  if (/(aksam|akşam|ogle|öğle|sabah)\s+ne\s+yesem/.test(t) || /ne\s+yemeliyim/.test(t)) {
    return createSemanticIntent({ intent: 'recommendation', confidence: 0.84 });
  }
  return null;
}

function detectRecovery(text) {
  const t = fold(text);
  if (/(kacamak|kaçamak|diyeti\s+bozdum|cok\s+kacirdim|çok\s+kaçırdım|kacirdim|kaçırdım)/.test(t)) {
    return createSemanticIntent({ intent: 'recovery', confidence: 0.84 });
  }
  return null;
}

function detectOnboarding(text) {
  const t = fold(text);
  if (/^(profil|kurulum|baslangic\s+bilgileri|başlangıç\s+bilgileri)$/.test(t)) {
    return createSemanticIntent({ intent: 'onboarding_help', confidence: 0.95 });
  }
  return null;
}

function detectProfileSemantic(text) {
  const result = profileSemantic.parseProfileSemanticInput({ rawText: text }, { profileSemanticMode: 'mock' });
  if (!result || result.intent === 'unknown') return null;
  return createSemanticIntent({
    intent: result.intent,
    confidence: result.confidence,
    entities: { fields: result.fields || {} },
    needsClarification: !!result.clarifyingQuestion,
    clarificationQuestion: result.clarifyingQuestion
  });
}

function detectOptout(text) {
  const t = normalizeText(text).toLocaleUpperCase('tr-TR');
  if (t === 'DUR' || t === 'IPTAL' || t === 'İPTAL' || t === 'MESAJ ISTEMIYORUM' || t === 'MESAJ İSTEMİYORUM') {
    return createSemanticIntent({ intent: 'optout', confidence: 1.0 });
  }
  return null;
}

function detectInviteCode(text) {
  const raw = normalizeText(text);
  const match = raw.match(/^VERA-[A-Z0-9]{4,}-[A-Z0-9]{4,}$/i);
  if (!match) return null;
  return createSemanticIntent({
    intent: 'invite_code',
    confidence: 1.0,
    entities: { code: match[0].toUpperCase() }
  });
}

function detectSingleIntent(text) {
  return detectOptout(text)
    || detectInviteCode(text)
    || detectSleep(text)
    || detectWeight(text)
    || detectActivity(text)
    || detectReport(text)
    || detectRecommendation(text)
    || detectRecovery(text)
    || detectOnboarding(text)
    || detectProfileSemantic(text)
    || detectMeal(text)
    || null;
}

function detectSingleIntentWithoutMeal(text) {
  return detectOptout(text)
    || detectInviteCode(text)
    || detectSleep(text)
    || detectWeight(text)
    || detectActivity(text)
    || detectReport(text)
    || detectRecommendation(text)
    || detectRecovery(text)
    || detectOnboarding(text)
    || detectProfileSemantic(text)
    || null;
}

function uniqueIntents(intents) {
  const out = [];
  const seen = new Set();
  for (const intent of intents) {
    const key = JSON.stringify([intent.intent, intent.entities]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(intent);
  }
  return out;
}

function parseWithLocalHeuristics(input) {
  const normalized = normalizeSemanticInput(input);
  const selectedText = pickSource(normalized);
  const warnings = [];
  const opts = arguments[1] && typeof arguments[1] === 'object' ? arguments[1] : {};

  if (normalized.messageType === 'audio' && !normalized.transcribedText) {
    warnings.push('audio_transcript_missing');
  }
  if (normalized.messageType === 'image' && !normalized.imageAnalysisText) {
    warnings.push('image_analysis_missing');
  }

  if (!selectedText) {
    return createSemanticIntentResult({
      ok: true,
      mode: 'local_heuristic',
      intents: [createSemanticIntent({ intent: 'fallback', confidence: 0 })],
      warnings
    });
  }

  const segments = selectedText
    .split(/\s*,\s*|\s*;\s*|\s+bir\s+de\s+/i)
    .map(part => normalizeText(part))
    .filter(Boolean);
  const intents = [];

  for (const segment of segments.length ? segments : [selectedText]) {
    const detected = opts.disableMealDetection
      ? detectSingleIntentWithoutMeal(segment)
      : detectSingleIntent(segment);
    if (detected) intents.push(detected);
  }

  if (!intents.length) {
    return createSemanticIntentResult({
      ok: true,
      mode: 'local_heuristic',
      intents: [createSemanticIntent({ intent: 'fallback', confidence: 0.05 })],
      needsClarification: normalized.messageType !== 'text',
      clarificationQuestion: normalized.messageType !== 'text'
        ? 'Bunu anlayabilmem icin once metin cozumlemesi gerekecek.'
        : null,
      warnings
    });
  }

  return createSemanticIntentResult({
    ok: true,
    mode: 'local_heuristic',
    intents: uniqueIntents(intents),
    warnings
  });
}

function validateSemanticResult(result) {
  const errors = [];
  if (!result || typeof result !== 'object') {
    errors.push('result must be an object');
  } else {
    if (typeof result.ok !== 'boolean') errors.push('ok must be boolean');
    if (!normalizeText(result.mode)) errors.push('mode must be a non-empty string');
    if (!Array.isArray(result.intents)) errors.push('intents must be an array');
    if (typeof result.needsClarification !== 'boolean') errors.push('needsClarification must be boolean');
    if (result.clarificationQuestion !== null && typeof result.clarificationQuestion !== 'string') {
      errors.push('clarificationQuestion must be string or null');
    }
    if (!Array.isArray(result.warnings)) errors.push('warnings must be an array');
  }

  if (result && Array.isArray(result.intents)) {
    for (const intent of result.intents) {
      if (!intent || typeof intent !== 'object') {
        errors.push('intent entries must be objects');
        continue;
      }
      if (SUPPORTED_INTENTS.indexOf(intent.intent) === -1) {
        errors.push(`unsupported intent: ${intent.intent}`);
      }
      if (typeof intent.confidence !== 'number' || intent.confidence < 0 || intent.confidence > 1) {
        errors.push(`invalid confidence for intent: ${intent.intent}`);
      }
      if (!intent.entities || typeof intent.entities !== 'object' || Array.isArray(intent.entities)) {
        errors.push(`entities must be an object for intent: ${intent.intent}`);
      }
      if (typeof intent.needsClarification !== 'boolean') {
        errors.push(`needsClarification must be boolean for intent: ${intent.intent}`);
      }
      if (intent.clarificationQuestion !== null && typeof intent.clarificationQuestion !== 'string') {
        errors.push(`clarificationQuestion must be string or null for intent: ${intent.intent}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors
  };
}

function parseSemanticInput(input, options) {
  const opts = options || {};
  const normalized = normalizeSemanticInput(input);
  const mode = resolveSemanticMode(opts);
  if (mode === 'gemini' || mode === 'mock-gemini' || mode === 'live-gemini') {
    return parseWithGeminiFallback(normalized, opts);
  }
  if (opts.mode && opts.mode !== 'local_only' && opts.mode !== 'local_heuristic' && opts.mode !== 'local') {
    return createSemanticIntentResult({
      ok: true,
      mode: 'local_heuristic',
      intents: [createSemanticIntent({ intent: 'fallback', confidence: 0 })],
      warnings: ['unsupported_mode_requested']
    });
  }
  return parseWithLocalHeuristics(normalized, opts);
}

module.exports = {
  SUPPORTED_INTENTS,
  normalizeSemanticInput,
  createSemanticIntent,
  createSemanticIntentResult,
  parseWithLocalHeuristics,
  parseSemanticInput,
  validateSemanticResult,
  resolveSemanticMode
};
