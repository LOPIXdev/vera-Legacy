'use strict';

const fs = require('fs');
const path = require('path');

const mediaStore = require('../modules/media_store');

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_FAST_MODEL = 'gemini-2.5-flash';
const DEFAULT_PRO_MODEL = 'gemini-2.5-pro';
const DEFAULT_TIMEOUT_MS = 25000;
const MIN_FOOD_CONFIDENCE = 0.50;
const ANALYSIS_VERSION = '6A.7.0';
const GEMINI_ENDPOINT_FAMILY = 'generativelanguage.googleapis.com';
const PHOTO_TYPES = ['food', 'drink', 'non_food', 'package_label', 'unclear'];
const UNCERTAINTY_LEVELS = ['low', 'medium', 'high'];
const FOOD_PHOTO_QUALITY_MODES = ['legacy', 'fast', 'pro', 'balanced'];
const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  'additionalProperties',
  'oneOf',
  'anyOf',
  'allOf',
  'patternProperties',
  'const',
  'if',
  'then',
  'else',
  'unevaluatedProperties',
  'minimum',
  'maximum',
  'format'
]);
const LIVE_REQUEST_MODES = ['schema', 'json_mime_no_schema', 'prompt_json_only'];

// MOCK_BOUNDARY: KNOWN_MEALS, DEFAULT_MOCK_FOOD_SCENE, and CAPTION_MAP are
// compatibility/test/local fallback fixtures. They are not production semantic
// truth, must not grow with new food/phrase lists, and must not be used to fix
// real user-understanding bugs outside the central semantic owner schema.
const KNOWN_MEALS = {
  'tavuk pilav': {
    mealName: 'tavuk pilav',
    visibleItems: [
      { name: 'tavuk', category: 'protein', estimatedPortion: '1 porsiyon', confidence: 0.82, notes: 'ızgara veya sote olabilir' },
      { name: 'pilav', category: 'grain', estimatedPortion: '1 porsiyon', confidence: 0.79, notes: 'yağ miktarı görüntüyle net değil' }
    ],
    caloriesMin: 600,
    caloriesMax: 780,
    proteinEstimateG: 34,
    carbsEstimateG: 68,
    fatEstimateG: 16,
    portionAssessment: 'orta-buyuk tabak',
    confidence: 0.78,
    uncertaintyLevel: 'medium',
    uncertainties: ['porsiyon derinliği net değil', 'yağ veya sos miktarı görüntüyle kesinleşmiyor']
  },
  'mercimek corbasi': {
    mealName: 'mercimek corbasi',
    visibleItems: [
      { name: 'mercimek corbasi', category: 'soup', estimatedPortion: '1 büyük kase', confidence: 0.80, notes: 'terbiyeli veya kremalı olup olmadığı net değil' }
    ],
    caloriesMin: 140,
    caloriesMax: 230,
    proteinEstimateG: 9,
    carbsEstimateG: 26,
    fatEstimateG: 6,
    portionAssessment: 'büyük kase',
    confidence: 0.76,
    uncertaintyLevel: 'medium',
    uncertainties: ['kase hacmi net değil', 'eklenen yağ miktarı bilinmiyor']
  },
  'izgara kofte': {
    mealName: 'izgara kofte',
    visibleItems: [
      { name: 'kofte', category: 'protein', estimatedPortion: '4-6 adet', confidence: 0.80, notes: 'pişirme yağı net değil' }
    ],
    caloriesMin: 380,
    caloriesMax: 500,
    proteinEstimateG: 35,
    carbsEstimateG: 8,
    fatEstimateG: 24,
    portionAssessment: 'orta porsiyon',
    confidence: 0.74,
    uncertaintyLevel: 'medium',
    uncertainties: ['adet sayısı net değil', 'pişirme yağı görüntüden kesinleşmiyor']
  },
  'sebzeli makarna': {
    mealName: 'sebzeli makarna',
    visibleItems: [
      { name: 'makarna', category: 'grain', estimatedPortion: '1 büyük porsiyon', confidence: 0.81, notes: 'sos tipi net değil' },
      { name: 'sebze', category: 'vegetable', estimatedPortion: 'az-orta', confidence: 0.58, notes: 'içerik tam seçilemiyor' }
    ],
    caloriesMin: 420,
    caloriesMax: 580,
    proteinEstimateG: 16,
    carbsEstimateG: 76,
    fatEstimateG: 14,
    portionAssessment: 'büyük porsiyon',
    confidence: 0.70,
    uncertaintyLevel: 'medium',
    uncertainties: ['sos miktarı net değil', 'peynir veya yağ eklenip eklenmediği bilinmiyor']
  },
  'karisik salata': {
    mealName: 'karisik salata',
    visibleItems: [
      { name: 'yesillik', category: 'vegetable', estimatedPortion: '1 büyük tabak', confidence: 0.78, notes: 'içerik kısmen seçiliyor' },
      { name: 'domates', category: 'vegetable', estimatedPortion: 'az-orta', confidence: 0.66, notes: '' }
    ],
    caloriesMin: 80,
    caloriesMax: 220,
    proteinEstimateG: 4,
    carbsEstimateG: 14,
    fatEstimateG: 10,
    portionAssessment: 'büyük tabak',
    confidence: 0.68,
    uncertaintyLevel: 'medium',
    uncertainties: ['sos veya yağ eklenip eklenmediği net değil']
  },
  'yogurtlu doner': {
    mealName: 'yogurtlu doner',
    visibleItems: [
      { name: 'doner', category: 'protein', estimatedPortion: '1 porsiyon', confidence: 0.82, notes: 'et veya tavuk olduğu tam net olmayabilir' },
      { name: 'yogurt', category: 'dairy', estimatedPortion: 'az-orta', confidence: 0.69, notes: '' }
    ],
    caloriesMin: 550,
    caloriesMax: 720,
    proteinEstimateG: 31,
    carbsEstimateG: 56,
    fatEstimateG: 21,
    portionAssessment: 'orta porsiyon',
    confidence: 0.73,
    uncertaintyLevel: 'medium',
    uncertainties: ['et miktarı net değil', 'ek sos veya yağ miktarı bilinmiyor']
  },
  'karniyarik': {
    mealName: 'karniyarik',
    visibleItems: [
      { name: 'karniyarik', category: 'main', estimatedPortion: '1 adet', confidence: 0.80, notes: 'iç harç miktarı net değil' },
      { name: 'pirinc veya yanlik', category: 'side', estimatedPortion: 'az-orta', confidence: 0.40, notes: 'yan ürün tam seçilemiyor' }
    ],
    caloriesMin: 450,
    caloriesMax: 620,
    proteinEstimateG: 22,
    carbsEstimateG: 36,
    fatEstimateG: 27,
    portionAssessment: 'orta porsiyon',
    confidence: 0.71,
    uncertaintyLevel: 'medium',
    uncertainties: ['iç harç ve yağ miktarı net değil']
  }
};

const DEFAULT_MOCK_FOOD_SCENE = {
  mealName: 'tavuk pilav',
  visibleItems: [
    { name: 'tavuk', category: 'protein', estimatedPortion: '1 porsiyon', confidence: 0.76, notes: 'mock medya yemeğe ayarlı' },
    { name: 'pilav', category: 'grain', estimatedPortion: '1 porsiyon', confidence: 0.73, notes: 'mock medya yemeğe ayarlı' }
  ],
  caloriesMin: 580,
  caloriesMax: 760,
  proteinEstimateG: 33,
  carbsEstimateG: 66,
  fatEstimateG: 16,
  portionAssessment: 'orta porsiyon',
  confidence: 0.72,
  uncertaintyLevel: 'medium',
  uncertainties: ['bu mock görüntü gerçek fotoğraf değil']
};

const CAPTION_MAP = [
  { keywords: ['tavuk', 'pilav'], meal: 'tavuk pilav' },
  { keywords: ['corba', 'corbasi', 'mercimek'], meal: 'mercimek corbasi' },
  { keywords: ['kofte'], meal: 'izgara kofte' },
  { keywords: ['makarna'], meal: 'sebzeli makarna' },
  { keywords: ['salata'], meal: 'karisik salata' },
  { keywords: ['doner', 'döner'], meal: 'yogurtlu doner' },
  { keywords: ['karniyarik', 'karnıyarık'], meal: 'karniyarik' }
];

const WATER_KEYWORDS = ['su', 'water', 'bottle', 'sise', 'şişe', 'bardak su', 'su sis', 'su şiş'];
const PACKAGE_KEYWORDS = ['etiket', 'label', 'paket', 'besin degeri', 'besin değeri', 'nutrition facts', 'ambalaj'];
const LIKELY_FOOD_CAPTION_KEYWORDS = [
  'yemek',
  'öğün',
  'ogun',
  'yedim',
  'durum',
  'dürüm',
  'doner',
  'döner',
  'pilav',
  'tavuk',
  'makarna',
  'kofte',
  'köfte',
  'corba',
  'çorba',
  'salata',
  'sos'
];
const MEXICAN_CONTEXT_KEYWORDS = [
  'mexican',
  'meksika',
  'taco',
  'quesadilla',
  'nacho',
  'guacamole',
  'salsa',
  'jalapeno',
  'jalapeño',
  'beans',
  'black beans'
];
const EXACT_TURKISH_LABEL_MAP = new Map([
  ['chicken and rice plate', 'tavuklu pilav tabağı'],
  ['chicken rice plate', 'tavuklu pilav tabağı'],
  ['shredded chicken', 'didiklenmiş tavuk'],
  ['white rice', 'beyaz pilav'],
  ['diced tomatoes', 'doğranmış domates'],
  ['pickles', 'turşu'],
  ['pickled peppers', 'biber turşusu'],
  ['white sauce', 'beyaz sos'],
  ['garlic sauce', 'sarımsaklı sos'],
  ['salad', 'salata'],
  ['tomato', 'domates'],
  ['water bottle', 'su şişesi'],
  ['water', 'su'],
  ['non-caloric drink', 'kalorisiz içecek'],
  ['wrapped flatbread', 'dürüm benzeri yiyecek']
]);
const PHOTO_TEXT_REPLACEMENTS = [
  [/chicken and rice plate/gi, 'tavuklu pilav tabağı'],
  [/shredded chicken/gi, 'didiklenmiş tavuk'],
  [/white rice/gi, 'beyaz pilav'],
  [/diced tomatoes/gi, 'doğranmış domates'],
  [/pickled peppers/gi, 'biber turşusu'],
  [/pickles/gi, 'turşu'],
  [/white sauce/gi, 'beyaz sos'],
  [/garlic sauce/gi, 'sarımsaklı sos'],
  [/water bottle/gi, 'su şişesi'],
  [/non-?caloric drink/gi, 'kalorisiz içecek'],
  [/filling is not visible/gi, 'iç malzeme görünmüyor'],
  [/filling not visible/gi, 'iç malzeme görünmüyor'],
  [/portion depth is unclear/gi, 'porsiyon derinliği net değil'],
  [/portion depth unclear/gi, 'porsiyon derinliği net değil'],
  [/portion size is unclear/gi, 'porsiyon boyutu net değil'],
  [/portion size unclear/gi, 'porsiyon boyutu net değil'],
  [/sauce type is unclear/gi, 'sosun türü net değil'],
  [/sauce type unclear/gi, 'sosun türü net değil'],
  [/sauce amount is unclear/gi, 'sos miktarı net değil'],
  [/sauce amount unclear/gi, 'sos miktarı net değil'],
  [/portion is unclear/gi, 'porsiyon net değil'],
  [/portion unclear/gi, 'porsiyon net değil'],
  [/not visible/gi, 'görünmüyor'],
  [/not clear/gi, 'net değil'],
  [/unclear/gi, 'belirsiz'],
  [/\bwith\b/gi, 'ile'],
  [/\band\b/gi, 've'],
  [/\bor\b/gi, 'veya'],
  [/appears to be/gi, 'şuna benziyor'],
  [/likely/gi, 'muhtemelen']
];

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampConfidence(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  if (num < 0) return 0;
  if (num > 1) return 1;
  return Math.round(num * 100) / 100;
}

function uniqueStrings(values) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(values) ? values : []) {
    const text = normalizeText(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function nullableNumber(value) {
  return isFiniteNumber(value) ? value : null;
}

function nullableString(value) {
  const text = normalizeText(value);
  return text || null;
}

function nullableStringSchema() {
  return {
    anyOf: [
      { type: 'string' },
      { type: 'null' }
    ]
  };
}

function truncateText(value, maxLen) {
  const text = normalizeText(value);
  if (!text) return '';
  if (!Number.isFinite(maxLen) || maxLen < 8 || text.length <= maxLen) return text;
  return text.slice(0, maxLen - 3).trimEnd() + '...';
}

function sanitizeDiagnosticMessage(value) {
  const raw = normalizeText(value)
    .replace(/data:[^,\s]+,[A-Za-z0-9+/=\s-]{20,}/ig, 'data:[REDACTED]')
    .replace(/https?:\/\/[^\s]+/gi, url => url.replace(/([?&]key=)[^&\s]+/ig, '$1[REDACTED]'))
    .replace(/([?&](?:key|api_key|token|access_token|auth_token|secret)=)[^&\s]+/ig, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{10,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:sk|rk|pk)_[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._=-]+\b/ig, 'Bearer [REDACTED]')
    .replace(/\b[A-Za-z0-9+/=]{80,}\b/g, '[REDACTED_BASE64]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret)\b\s*[:=]\s*[^\s,;]+/ig, match => {
      const parts = match.split(/[:=]/, 1);
      return (parts[0] || 'secret') + '=[REDACTED]';
    });
  return truncateText(raw, 200);
}

function dedupeTrimmedList(values) {
  return uniqueStrings((Array.isArray(values) ? values : []).map(item => normalizeText(item)));
}

function resolveTextTranslation(value, context) {
  const text = normalizeText(value);
  if (!text) return '';

  const ctx = context && typeof context === 'object' ? context : {};
  const folded = fold(text);
  if (EXACT_TURKISH_LABEL_MAP.has(folded)) {
    if (folded === 'burrito' && ctx.hasMexicanContext) return text;
    return EXACT_TURKISH_LABEL_MAP.get(folded);
  }

  if (folded === 'burrito' && !ctx.hasMexicanContext) {
    return 'dürüm benzeri yiyecek';
  }

  let translated = text;
  for (const [pattern, replacement] of PHOTO_TEXT_REPLACEMENTS) {
    translated = translated.replace(pattern, replacement);
  }

  if (!ctx.hasMexicanContext) {
    translated = translated.replace(/\bburrito\b/gi, 'dürüm benzeri yiyecek');
  }

  translated = translated.replace(/\s{2,}/g, ' ').trim();
  return translated || text;
}

function collectPhotoTextFragments(result, input) {
  const fragments = [];
  const source = isPlainObject(result) ? result : {};
  const srcInput = isPlainObject(input) ? input : {};
  if (source.mealName) fragments.push(source.mealName);
  if (source.nonFoodReason) fragments.push(source.nonFoodReason);
  if (source.suggestedUserQuestion) fragments.push(source.suggestedUserQuestion);
  if (Array.isArray(source.visibleItems)) {
    for (const item of source.visibleItems) {
      if (!isPlainObject(item)) continue;
      if (item.name) fragments.push(item.name);
      if (item.notes) fragments.push(item.notes);
    }
  }
  if (Array.isArray(source.uncertainties)) fragments.push(...source.uncertainties);
  if (srcInput.caption) fragments.push(srcInput.caption);
  return fragments.map(item => fold(item)).filter(Boolean);
}

function hasMexicanContext(result, input) {
  const fragments = collectPhotoTextFragments(result, input);
  return MEXICAN_CONTEXT_KEYWORDS.some(keyword => fragments.some(text => text.includes(fold(keyword))));
}

function captionSuggestsFood(input) {
  const src = isPlainObject(input) ? input : {};
  const caption = fold(src.caption);
  if (!caption) return false;
  if (CAPTION_MAP.some(rule => rule.keywords.some(keyword => caption.includes(fold(keyword))))) {
    return true;
  }
  return LIKELY_FOOD_CAPTION_KEYWORDS.some(keyword => caption.includes(fold(keyword)));
}

function resultLooksWaterLike(result) {
  const src = isPlainObject(result) ? result : {};
  if (src.nonFoodReason === 'water_like_non_caloric_drink') return true;
  const fragments = collectPhotoTextFragments(src, {});
  return fragments.some(text => /(^|\b)(su|water|kalorisiz|non-caloric|bottle|şişe|sise)(\b|$)/.test(text));
}

function applyTurkishPhotoLocalization(result, options) {
  const src = isPlainObject(result) ? cloneJson(result) : result;
  if (!isPlainObject(src)) return src;

  const opts = options && typeof options === 'object' ? options : {};
  const context = {
    hasMexicanContext: hasMexicanContext(src, opts.input || null)
  };

  if (src.mealName) src.mealName = resolveTextTranslation(src.mealName, context);
  if (src.portionAssessment) src.portionAssessment = resolveTextTranslation(src.portionAssessment, context);
  if (src.suggestedUserQuestion) src.suggestedUserQuestion = resolveTextTranslation(src.suggestedUserQuestion, context);
  if (Array.isArray(src.uncertainties)) {
    src.uncertainties = dedupeTrimmedList(src.uncertainties.map(item => resolveTextTranslation(item, context)));
  }
  if (Array.isArray(src.visibleItems)) {
    src.visibleItems = src.visibleItems.map(item => {
      if (!isPlainObject(item)) return item;
      const next = Object.assign({}, item);
      if (next.name) next.name = resolveTextTranslation(next.name, context);
      if (next.notes) next.notes = resolveTextTranslation(next.notes, context);
      if (next.estimatedPortion) next.estimatedPortion = resolveTextTranslation(next.estimatedPortion, context);
      return next;
    });
  }

  if (src.photoType === 'drink' && src.foodDetected !== true && resultLooksWaterLike(src)) {
    src.nonFoodReason = 'water_like_non_caloric_drink';
    if (!Array.isArray(src.visibleItems) || !src.visibleItems.length) {
      src.visibleItems = [{
        name: 'su şişesi',
        category: 'drink',
        estimatedPortion: null,
        confidence: clampConfidence(src.confidence || 0.8),
        notes: 'kalorisiz içecek gibi görünüyor'
      }];
    }
    if (!src.uncertainties || !src.uncertainties.length) {
      src.uncertainties = ['kalorili bir içecek olduğuna dair güvenilir bulgu yok'];
    }
  }

  return src;
}

function loadModelPolicy() {
  const fp = path.resolve(__dirname, '..', '..', 'config', 'model_policy.json');
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch (_) {
    return {};
  }
}

function resolveFoodPhotoModel(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  return normalizeText(opts.foodPhotoModel || opts.model)
    || normalizeText(process.env.VERA_FOOD_PHOTO_MODEL)
    || normalizeText(policy.food_photo_analysis_model)
    || normalizeText(policy.image_analysis_model)
    || normalizeText(process.env.VERA_GEMINI_MODEL)
    || normalizeText(policy.default_llm)
    || DEFAULT_MODEL;
}

function resolveFoodPhotoQualityModeSetting(options) {
  const opts = options || {};
  const provided = opts.foodPhotoQualityMode != null
    ? opts.foodPhotoQualityMode
    : opts.qualityMode != null
      ? opts.qualityMode
      : process.env.VERA_FOOD_PHOTO_QUALITY_MODE;
  const raw = fold(provided);

  if (raw === 'fast' || raw === 'pro' || raw === 'balanced') {
    return { qualityMode: raw, explicit: true, raw };
  }
  if (raw === 'legacy' || raw === 'override') {
    return { qualityMode: 'legacy', explicit: true, raw };
  }
  return {
    qualityMode: 'legacy',
    explicit: false,
    raw: raw || null
  };
}

function resolveFoodPhotoQualityMode(options) {
  return resolveFoodPhotoQualityModeSetting(options).qualityMode;
}

function resolveFoodPhotoFastModel(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  return normalizeText(opts.foodPhotoFastModel)
    || normalizeText(process.env.VERA_FOOD_PHOTO_FAST_MODEL)
    || normalizeText(policy.food_photo_fast_model)
    || DEFAULT_FAST_MODEL;
}

function resolveFoodPhotoProModel(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  return normalizeText(opts.foodPhotoProModel)
    || normalizeText(process.env.VERA_FOOD_PHOTO_PRO_MODEL)
    || normalizeText(policy.food_photo_pro_model)
    || DEFAULT_PRO_MODEL;
}

function resolveFoodPhotoRuntimeConfig(options) {
  const opts = options || {};
  const quality = resolveFoodPhotoQualityModeSetting(opts);
  const explicitModel = normalizeText(opts.foodPhotoModel || opts.model || process.env.VERA_FOOD_PHOTO_MODEL);
  const fastModel = normalizeFoodPhotoModelName(resolveFoodPhotoFastModel(opts));
  const proModel = normalizeFoodPhotoModelName(resolveFoodPhotoProModel(opts));
  const strategyModels = [];
  const warnings = [];
  const allowLiveNetwork = resolveAllowLiveNetwork(opts);
  let modelStrategy = 'single';
  let source = 'legacy_model_resolution';
  let overrideModel = null;
  let legacyOverrideActive = false;

  if (quality.explicit && quality.qualityMode !== 'legacy') {
    if (explicitModel) {
      warnings.push(`VERA_FOOD_PHOTO_MODEL ignored because explicit quality mode is ${quality.qualityMode}.`);
    }

    if (quality.qualityMode === 'fast') {
      strategyModels.push({ role: 'fast', model: fastModel });
      source = 'quality_mode_fast';
    } else if (quality.qualityMode === 'pro') {
      strategyModels.push({ role: 'pro', model: proModel });
      source = 'quality_mode_pro';
    } else if (quality.qualityMode === 'balanced') {
      strategyModels.push({ role: 'fast', model: fastModel });
      source = 'quality_mode_balanced';
      if (proModel !== fastModel) {
        strategyModels.push({ role: 'pro_fallback', model: proModel });
        modelStrategy = 'balanced';
      }
    }
  } else if (explicitModel) {
    overrideModel = normalizeFoodPhotoModelName(explicitModel);
    strategyModels.push({ role: 'override', model: overrideModel });
    source = 'explicit_model_override';
    legacyOverrideActive = true;
  } else if (quality.qualityMode === 'fast') {
    strategyModels.push({ role: 'fast', model: fastModel });
    source = 'quality_mode_fast';
  } else if (quality.qualityMode === 'pro') {
    strategyModels.push({ role: 'pro', model: proModel });
    source = 'quality_mode_pro';
  } else if (quality.qualityMode === 'balanced') {
    strategyModels.push({ role: 'fast', model: fastModel });
    source = 'quality_mode_balanced';
    if (proModel !== fastModel) {
      strategyModels.push({ role: 'pro_fallback', model: proModel });
      modelStrategy = 'balanced';
    }
  } else {
    strategyModels.push({ role: 'legacy', model: normalizeFoodPhotoModelName(resolveFoodPhotoModel(opts)) });
  }

  return {
    qualityMode: quality.qualityMode,
    qualityModeExplicit: quality.explicit,
    qualityModeSetting: quality.raw,
    modelStrategy,
    strategy: modelStrategy,
    source,
    overrideModel,
    fastModel,
    proModel,
    strategyModels: strategyModels.map(item => ({ role: item.role, model: item.model })),
    liveNetworkAllowed: allowLiveNetwork,
    legacyOverrideActive,
    warnings
  };
}

function resolveFoodPhotoStrategy(options) {
  const runtime = resolveFoodPhotoRuntimeConfig(options);
  return {
    qualityMode: runtime.qualityMode,
    strategy: runtime.modelStrategy,
    source: runtime.source,
    models: runtime.strategyModels.map(item => ({ role: item.role, model: item.model }))
  };
}

function normalizeFoodPhotoModelName(model) {
  const text = normalizeText(model)
    .replace(/^models\//i, '')
    .replace(/^publishers\/google\/models\//i, '');
  return text || DEFAULT_MODEL;
}

function resolveTimeoutMs(options) {
  const opts = options || {};
  const raw = opts.foodPhotoTimeoutMs != null
    ? opts.foodPhotoTimeoutMs
    : opts.timeoutMs != null
      ? opts.timeoutMs
      : process.env.VERA_FOOD_PHOTO_TIMEOUT_MS != null
        ? process.env.VERA_FOOD_PHOTO_TIMEOUT_MS
        : process.env.VERA_GEMINI_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 60000);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function resolveAllowLiveNetwork(options) {
  const opts = options || {};
  if (opts.allowLiveNetwork === true || opts.allowLiveNetwork === false) {
    return opts.allowLiveNetwork;
  }
  if (opts.metaAllowLiveNetwork === true || opts.metaAllowLiveNetwork === false) {
    return opts.metaAllowLiveNetwork;
  }
  return isExplicitTrue(process.env.VERA_META_ALLOW_LIVE_NETWORK);
}

function resolveImageAnalysisMode(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  const explicit = normalizeText(opts.foodPhotoAnalysisMode || opts.imageAnalysisMode || opts.mode);
  if (explicit === 'live' || explicit === 'gemini' || explicit === 'gemini_live' || explicit === 'gemini/live') return 'live';
  if (explicit === 'mock') return 'mock';
  if (explicit === 'stub') return 'stub';

  const envMode = normalizeText(process.env.VERA_FOOD_PHOTO_ANALYSIS_MODE || process.env.VERA_IMAGE_ANALYSIS_MODE);
  if (envMode === 'live' || envMode === 'gemini' || envMode === 'gemini_live' || envMode === 'gemini/live') return 'live';
  if (envMode === 'mock') return 'mock';

  const envEnabled = process.env.VERA_IMAGE_ANALYSIS_ENABLED;
  if (envEnabled === 'true') return 'live';

  const policyMode = normalizeText(policy.image_analysis_default_mode);
  if (policyMode === 'live') return 'live';
  if (policyMode === 'mock') return 'mock';

  return 'stub';
}

function liveImageAnalysisEnabled(options) {
  return resolveImageAnalysisMode(options) === 'live';
}

function resolveArtifactAbsolutePath(input, options) {
  const src = isPlainObject(input) ? input : {};
  const opts = options || {};
  const artifact = src.mediaArtifact && isPlainObject(src.mediaArtifact) ? src.mediaArtifact : {};
  const localPath = normalizeText(artifact.localPath);
  if (!localPath || !opts.rootDir) return null;
  return mediaStore.resolveLocalMediaPath(opts.rootDir, localPath);
}

function buildSafeDiagnostic(fields, options) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const diagnostic = {
    errorType: normalizeText(src.errorType) || 'vision_request_error',
    stage: normalizeText(src.stage) || 'request_failed',
    httpStatus: Number.isInteger(src.httpStatus) ? src.httpStatus : null,
    googleStatus: normalizeText(src.googleStatus) || null,
    googleMessage: sanitizeDiagnosticMessage(src.googleMessage || src.message),
    googleDetailTypes: Array.isArray(src.googleDetailTypes)
      ? uniqueStrings(src.googleDetailTypes.map(item => normalizeText(item))).slice(0, 8)
      : [],
    model: normalizeFoodPhotoModelName(src.model || resolveFoodPhotoModel(options)),
    endpointFamily: GEMINI_ENDPOINT_FAMILY,
    requestMode: LIVE_REQUEST_MODES.includes(src.requestMode) ? src.requestMode : 'schema'
  };
  if (!diagnostic.googleMessage) delete diagnostic.googleMessage;
  if (!diagnostic.httpStatus) delete diagnostic.httpStatus;
  if (!diagnostic.googleStatus) delete diagnostic.googleStatus;
  if (!diagnostic.googleDetailTypes.length) delete diagnostic.googleDetailTypes;
  return diagnostic;
}

function attachLiveMetadata(result, fields, options) {
  const base = isPlainObject(result) ? cloneJson(result) : result;
  if (!isPlainObject(base)) return base;
  const src = fields && typeof fields === 'object' ? fields : {};
  if (Array.isArray(src.requestAttempts) && src.requestAttempts.length) {
    base.requestAttempts = src.requestAttempts.map(item => cloneJson(item));
  }
  const diagnostic = buildSafeDiagnostic(src.diagnostic, options);
  if (diagnostic) base.diagnostic = diagnostic;
  if (normalizeText(src.finalRequestMode)) base.finalRequestMode = normalizeText(src.finalRequestMode);
  return base;
}

function isNullableUnion(schema) {
  return isPlainObject(schema)
    && Array.isArray(schema.anyOf)
    && schema.anyOf.length === 2
    && schema.anyOf.some(item => item && item.type === 'null');
}

function sanitizeSchemaForGemini(schema) {
  if (Array.isArray(schema)) {
    return schema
      .map(item => sanitizeSchemaForGemini(item))
      .filter(item => item !== undefined);
  }
  if (!isPlainObject(schema)) return schema;

  if (isNullableUnion(schema)) {
    const stringVariant = schema.anyOf.find(item => item && item.type === 'string') || { type: 'string' };
    const numberVariant = schema.anyOf.find(item => item && item.type === 'number');
    const variant = numberVariant || stringVariant;
    const sanitizedVariant = sanitizeSchemaForGemini(variant);
    return Object.assign({}, sanitizedVariant, { nullable: true });
  }

  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;

    if (key === 'properties' && isPlainObject(value)) {
      const props = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        const sanitizedProp = sanitizeSchemaForGemini(propSchema);
        if (sanitizedProp !== undefined) props[propName] = sanitizedProp;
      }
      out.properties = props;
      continue;
    }

    if (key === 'items' || key === 'required') {
      out[key] = sanitizeSchemaForGemini(value);
      continue;
    }

    out[key] = sanitizeSchemaForGemini(value);
  }
  return out;
}

function validateFoodPhotoAnalysisConfig(options) {
  const opts = options || {};
  const mode = resolveImageAnalysisMode(opts);
  const runtime = resolveFoodPhotoRuntimeConfig(opts);
  const apiKey = getApiKey();
  const rootDirPresent = !!opts.rootDir;
  const artifactPath = resolveArtifactAbsolutePath(opts.input || null, opts);
  const artifactPresent = !!artifactPath && fs.existsSync(artifactPath);
  const allowLiveNetwork = runtime.liveNetworkAllowed;
  const missingFields = [];
  const warnings = runtime.warnings.slice();

  if (mode === 'live' && !apiKey) missingFields.push('GEMINI_API_KEY');
  if (mode === 'live' && !rootDirPresent) missingFields.push('rootDir');
  if (mode === 'live' && !artifactPresent) missingFields.push('local_media_artifact');
  if (mode === 'live' && !allowLiveNetwork) missingFields.push('allowLiveNetwork');

  if (mode !== 'live') warnings.push('VERA_FOOD_PHOTO_ANALYSIS_MODE is not gemini/live.');
  if (mode === 'live' && !artifactPresent) warnings.push('Local media artifact missing.');
  if (mode === 'live' && !allowLiveNetwork) warnings.push('Live network permission is not enabled.');

  return {
    mode,
    model: runtime.strategyModels[0] ? runtime.strategyModels[0].model : resolveFoodPhotoModel(opts),
    liveReady: mode === 'live' && missingFields.length === 0,
    allowLiveNetwork,
    missingFields,
    warnings,
    qualityMode: runtime.qualityMode,
    modelStrategy: runtime.modelStrategy,
    strategyModels: runtime.strategyModels.map(item => ({ role: item.role, model: item.model })),
    overrideModel: runtime.overrideModel,
    fastModel: runtime.fastModel,
    proModel: runtime.proModel,
    legacyOverrideActive: runtime.legacyOverrideActive,
    env: {
      VERA_FOOD_PHOTO_ANALYSIS_MODE: mode,
      VERA_FOOD_PHOTO_MODEL: normalizeText(process.env.VERA_FOOD_PHOTO_MODEL) || '[UNSET]',
      VERA_FOOD_PHOTO_QUALITY_MODE: runtime.qualityMode,
      VERA_FOOD_PHOTO_FAST_MODEL: runtime.fastModel,
      VERA_FOOD_PHOTO_PRO_MODEL: runtime.proModel,
      resolvedStrategy: runtime.modelStrategy,
      resolvedStrategyModels: runtime.strategyModels.map(item => `${item.role}:${item.model}`).join(', ') || '[NONE]',
      legacyOverrideActive: runtime.legacyOverrideActive ? 'true' : 'false',
      GEMINI_API_KEY: apiKey ? '[SET]' : '[MISSING]',
      allowLiveNetwork: allowLiveNetwork ? 'true' : 'false',
      rootDirPresent: rootDirPresent ? 'true' : 'false',
      localMediaArtifactPresent: artifactPresent ? 'true' : 'false'
    }
  };
}

function sanitizeVisibleItems(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!isPlainObject(item)) continue;
    const name = normalizeText(item.name);
    if (!name) continue;
    out.push({
      name,
      category: nullableString(item.category) || 'unknown',
      estimatedPortion: nullableString(item.estimatedPortion),
      confidence: clampConfidence(item.confidence),
      notes: nullableString(item.notes)
    });
  }
  return out;
}

function sanitizeItemCalorieBreakdown(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!isPlainObject(item)) continue;
    const name = normalizeText(item.name || item.itemName || item.item_name);
    if (!name) continue;
    const caloriesMin = nullableNumber(firstDefined([item.caloriesMin, item.calories_min, item.kaloriMin, item.kalori_min]));
    const caloriesMax = nullableNumber(firstDefined([item.caloriesMax, item.calories_max, item.kaloriMax, item.kalori_max]));
    if (caloriesMin == null && caloriesMax == null) continue;
    out.push({
      name,
      caloriesMin,
      caloriesMax,
      notes: nullableString(item.notes || item.note || item.notlar || item.not)
    });
  }
  return out;
}

function deriveUncertaintyLevel(confidence, uncertainties, foodDetected) {
  if (!foodDetected) return 'high';
  if (confidence >= 0.78 && (!uncertainties || uncertainties.length <= 1)) return 'low';
  if (confidence >= MIN_FOOD_CONFIDENCE) return 'medium';
  return 'high';
}

function buildFoodAnalysis(base, overrides) {
  const src = isPlainObject(base) ? base : {};
  const extra = overrides || {};
  const visibleItems = sanitizeVisibleItems(extra.visibleItems || src.visibleItems);
  const confidence = clampConfidence(extra.confidence != null ? extra.confidence : src.confidence);
  const uncertainties = uniqueStrings(extra.uncertainties || src.uncertainties || [
    'porsiyon derinliği görüntüyle tam seçilemiyor',
    'yağ veya sos miktarı net değil'
  ]);
  return {
    ok: true,
    mode: normalizeText(extra.mode || src.mode) || 'mock_vision',
    photoType: extra.photoType || src.photoType || 'food',
    isFoodLikely: true,
    foodDetected: true,
    confidence,
    mealName: nullableString(extra.mealName || src.mealName),
    visibleItems,
    caloriesMin: nullableNumber(extra.caloriesMin != null ? extra.caloriesMin : src.caloriesMin),
    caloriesMax: nullableNumber(extra.caloriesMax != null ? extra.caloriesMax : src.caloriesMax),
    proteinEstimateG: nullableNumber(extra.proteinEstimateG != null ? extra.proteinEstimateG : src.proteinEstimateG),
    carbsEstimateG: nullableNumber(extra.carbsEstimateG != null ? extra.carbsEstimateG : src.carbsEstimateG),
    fatEstimateG: nullableNumber(extra.fatEstimateG != null ? extra.fatEstimateG : src.fatEstimateG),
    portionAssessment: nullableString(extra.portionAssessment || src.portionAssessment),
    portionConfidence: nullableNumber(extra.portionConfidence != null ? extra.portionConfidence : src.portionConfidence),
    calorieReasoningShort: nullableString(extra.calorieReasoningShort || src.calorieReasoningShort),
    itemCalorieBreakdown: sanitizeItemCalorieBreakdown(extra.itemCalorieBreakdown || src.itemCalorieBreakdown),
    uncertaintyLevel: extra.uncertaintyLevel || src.uncertaintyLevel || deriveUncertaintyLevel(confidence, uncertainties, true),
    uncertainties,
    nonFoodReason: null,
    rejectionReason: null,
    requiresConfirmation: true,
    suggestedUserQuestion: nullableString(extra.suggestedUserQuestion || src.suggestedUserQuestion),
    warnings: uniqueStrings(extra.warnings || src.warnings || [])
  };
}

function buildRejectedAnalysis(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const photoType = PHOTO_TYPES.includes(src.photoType) ? src.photoType : 'unclear';
  const foodDetected = src.foodDetected === true;
  const confidence = clampConfidence(src.confidence);
  const uncertainties = uniqueStrings(src.uncertainties || [
    photoType === 'unclear'
      ? 'fotoğraftaki içerik güvenilir analiz için yeterince net değil'
      : 'yemek dışı görüntü algısı baskın'
  ]);
  return {
    ok: false,
    mode: normalizeText(src.mode) || 'analysis_unavailable',
    photoType,
    isFoodLikely: src.isFoodLikely === true && foodDetected,
    foodDetected,
    confidence,
    mealName: nullableString(src.mealName),
    visibleItems: sanitizeVisibleItems(src.visibleItems),
    caloriesMin: foodDetected ? nullableNumber(src.caloriesMin) : null,
    caloriesMax: foodDetected ? nullableNumber(src.caloriesMax) : null,
    proteinEstimateG: foodDetected ? nullableNumber(src.proteinEstimateG) : null,
    carbsEstimateG: foodDetected ? nullableNumber(src.carbsEstimateG) : null,
    fatEstimateG: foodDetected ? nullableNumber(src.fatEstimateG) : null,
    portionAssessment: nullableString(src.portionAssessment),
    portionConfidence: foodDetected ? nullableNumber(src.portionConfidence) : null,
    calorieReasoningShort: foodDetected ? nullableString(src.calorieReasoningShort) : null,
    itemCalorieBreakdown: foodDetected ? sanitizeItemCalorieBreakdown(src.itemCalorieBreakdown) : [],
    uncertaintyLevel: src.uncertaintyLevel || deriveUncertaintyLevel(confidence, uncertainties, foodDetected),
    uncertainties,
    nonFoodReason: nullableString(src.nonFoodReason),
    rejectionReason: nullableString(src.rejectionReason) || (photoType === 'unclear' ? 'insufficient_photo_evidence' : 'non_food_detected'),
    requiresConfirmation: false,
    suggestedUserQuestion: nullableString(src.suggestedUserQuestion),
    warnings: uniqueStrings(src.warnings || [])
  };
}

function buildNonFoodAnalysis(reason, overrides) {
  const extra = overrides || {};
  const foldedReason = fold(reason);
  if (/water|su|kalorisiz/.test(foldedReason)) {
    return buildRejectedAnalysis(Object.assign({
      mode: 'mock_vision',
      photoType: 'drink',
      nonFoodReason: 'water_like_non_caloric_drink',
      rejectionReason: 'not_a_caloric_meal',
      confidence: 0.88,
      visibleItems: [
        {
          name: 'su şişesi',
          category: 'drink',
          estimatedPortion: null,
          confidence: 0.88,
          notes: 'kalorisiz içecek gibi görünüyor'
        }
      ],
      suggestedUserQuestion: 'Öğün olarak kaydetmedim. İstersen bunu daha sonra ayrı bir su/içecek alışkanlığı olarak takip edebiliriz.',
      uncertainties: ['kalorili bir içecek olduğuna dair güvenilir bulgu yok']
    }, extra));
  }
  if (/package|etiket|label/.test(foldedReason)) {
    return buildRejectedAnalysis(Object.assign({
      mode: 'mock_vision',
      photoType: 'package_label',
      nonFoodReason: 'package_label_detected',
      rejectionReason: 'package_label_not_meal',
      confidence: 0.82,
      suggestedUserQuestion: 'Yemeğin kendisini gösteren bir fotoğraf veya yazılı tarif daha faydalı olur.',
      uncertainties: ['paket veya etiket görüntüsü tek başına porsiyon çıkarmaya yetmiyor']
    }, extra));
  }
  return buildRejectedAnalysis(Object.assign({
    mode: 'mock_vision',
    photoType: 'non_food',
    nonFoodReason: 'non_food_detected',
    rejectionReason: 'non_food_detected',
    confidence: 0.80,
    suggestedUserQuestion: 'Yemeği yazıyla tarif edebilir ya da daha net bir yemek fotoğrafı gönderebilirsin.'
  }, extra));
}

function coerceLegacyEstimate(raw) {
  const src = isPlainObject(raw) ? raw : {};
  if (!isPlainObject(src.estimate)) return src;
  const estimate = src.estimate;
  const mealName = normalizeText(estimate.mealName);
  const mode = normalizeText(src.mode) || 'mock_vision';
  if (!mealName) {
    return buildRejectedAnalysis({
      mode,
      photoType: 'unclear',
      rejectionReason: 'legacy_estimate_missing_meal_name',
      warnings: uniqueStrings(src.warnings || [])
    });
  }
  return buildFoodAnalysis({
    mode,
    mealName,
    visibleItems: [{ name: mealName, category: 'unknown', estimatedPortion: estimate.portionEstimate || null, confidence: estimate.confidence || 0.5, notes: null }],
    caloriesMin: estimate.caloriesMin,
    caloriesMax: estimate.caloriesMax,
    proteinEstimateG: estimate.proteinEstimateG != null ? estimate.proteinEstimateG : estimate.proteinG,
    carbsEstimateG: estimate.carbsEstimateG != null ? estimate.carbsEstimateG : estimate.carbsG,
    fatEstimateG: estimate.fatEstimateG != null ? estimate.fatEstimateG : estimate.fatG,
    portionAssessment: estimate.portionAssessment || estimate.portionEstimate || null,
    confidence: estimate.confidence,
    uncertaintyLevel: estimate.uncertaintyLevel || null,
    uncertainties: estimate.uncertainties || [],
    warnings: src.warnings || []
  });
}

function normalizePhotoAnalysisResult(raw, options) {
  const src = coerceLegacyEstimate(raw);
  if (!isPlainObject(src)) {
    return buildRejectedAnalysis({
      mode: options && options.mode || 'analysis_unavailable',
      photoType: 'unclear',
      rejectionReason: 'analysis_not_object',
      warnings: ['analysis_not_object']
    });
  }

  const mode = normalizeText(options && options.mode || src.mode) || 'analysis_unavailable';
  const warnings = uniqueStrings((options && options.defaultWarnings || []).concat(src.warnings || []));
  const photoType = PHOTO_TYPES.includes(src.photoType) ? src.photoType : (src.foodDetected ? 'food' : 'unclear');
  const foodDetected = src.foodDetected === true;
  const isFoodLikely = src.isFoodLikely === true || foodDetected;
  const visibleItems = sanitizeVisibleItems(src.visibleItems);
  const confidence = clampConfidence(src.confidence);
  const uncertainties = uniqueStrings(src.uncertainties || []);
  const uncertaintyLevel = UNCERTAINTY_LEVELS.includes(src.uncertaintyLevel)
    ? src.uncertaintyLevel
    : deriveUncertaintyLevel(confidence, uncertainties, foodDetected);

  if (foodDetected && isFoodLikely) {
    const mealName = nullableString(src.mealName);
    const caloriesMin = nullableNumber(src.caloriesMin);
    const caloriesMax = nullableNumber(src.caloriesMax);
    const errors = [];

    if (!mealName) errors.push('mealName_required_for_food');
    if (!visibleItems.length) errors.push('visibleItems_required_for_food');
    if (!isFiniteNumber(caloriesMin) || !isFiniteNumber(caloriesMax)) errors.push('calorie_range_required_for_food');
    if (isFiniteNumber(caloriesMin) && isFiniteNumber(caloriesMax) && caloriesMin > caloriesMax) {
      errors.push('calorie_range_invalid');
    }
    if (confidence < MIN_FOOD_CONFIDENCE) errors.push('confidence_below_quality_gate');
    if (src.requiresConfirmation !== true) errors.push('requiresConfirmation_true_for_food');

    if (errors.length) {
      return buildRejectedAnalysis({
        mode,
        photoType: 'unclear',
        rejectionReason: 'quality_gate_rejected',
        confidence,
        visibleItems,
        warnings: warnings.concat(errors),
        suggestedUserQuestion: src.suggestedUserQuestion || 'Yemeği biraz daha net gösteren bir fotoğraf gönderebilir misin?',
        uncertainties: uncertainties.length ? uncertainties : ['görüntü güvenilir öğün tahmini için yetersiz']
      });
    }

    return applyTurkishPhotoLocalization(buildFoodAnalysis({
      mode,
      mealName,
      visibleItems,
      caloriesMin,
      caloriesMax,
      proteinEstimateG: nullableNumber(src.proteinEstimateG),
      carbsEstimateG: nullableNumber(src.carbsEstimateG),
      fatEstimateG: nullableNumber(src.fatEstimateG),
      portionAssessment: nullableString(src.portionAssessment),
      portionConfidence: nullableNumber(src.portionConfidence),
      calorieReasoningShort: nullableString(src.calorieReasoningShort),
      itemCalorieBreakdown: sanitizeItemCalorieBreakdown(src.itemCalorieBreakdown),
      confidence,
      uncertaintyLevel,
      uncertainties: uncertainties.length ? uncertainties : ['porsiyon görüntüyle yaklaşık tahmin edildi'],
      suggestedUserQuestion: nullableString(src.suggestedUserQuestion),
      warnings
    }), options);
  }

  return applyTurkishPhotoLocalization(buildRejectedAnalysis({
    mode,
    photoType,
    isFoodLikely: false,
    foodDetected: false,
    confidence,
    mealName: nullableString(src.mealName),
    visibleItems,
    uncertaintyLevel,
    uncertainties,
    nonFoodReason: src.nonFoodReason,
    rejectionReason: src.rejectionReason,
    suggestedUserQuestion: src.suggestedUserQuestion,
    warnings
  }), options);
}

function buildFoodPhotoAnalysisPrompt(input) {
  const src = isPlainObject(input) ? input : {};
  const caption = normalizeText(src.caption);
  const mediaId = normalizeText(src.mediaId || (src.mediaRef && src.mediaRef.mediaId) || '');
  const lines = [
    'You are the VERA food photo analyzer.',
    'Return JSON only. Do not include markdown.',
    'All human-facing food labels, visible item names, notes, and uncertainty text must be in Turkish.',
    'Be Türkiye-aware when the image visually supports it. Prefer natural Turkish dish names such as "döner dürüm", "tavuk dürüm", "lavaş dürüm", "tantuni", "tavuklu pilav", "pilav üstü tavuk", "tavuk döner pilav", "salata", "yoğurtlu sos", "sarımsaklı sos", "turşu", "domates", and "biber turşusu".',
    'Do not force a Turkish dish identity when the visual evidence is weak. If it resembles a wrapped flatbread but the filling is not visible, prefer "dürüm benzeri yiyecek" instead of "burrito".',
    'If it is a chicken plus rice plate, prefer "tavuklu pilav tabağı" unless there is strong evidence for a different dish.',
    'Be honest: if the image is unclear or not food, say so instead of guessing.',
    'Classify the photoType as one of: food, drink, non_food, package_label, unclear.',
    'Only mark foodDetected=true when there is strong visual evidence of a caloric meal or caloric drink.',
    'Water, water bottles, empty glasses, random objects, screenshots, labels, and packaging are not meal detections.',
    'If the image looks like water or another non-caloric drink, set photoType="drink", foodDetected=false, requiresConfirmation=false, and describe it specifically in Turkish.',
    'For real food, list visibleItems, explain uncertainty in Turkish, estimate calories as a range, and include compact Turkish calorie reasoning with optional item-level breakdown.',
    'Do not invent exact calories, exact fillings, or exact certainty when the portion depth, sauce, or filling is not visible.',
    'requiresConfirmation must be true only for acceptable food estimates.',
    'Output shape:',
    '{"ok":true,"mode":"gemini_vision_live","photoType":"food","isFoodLikely":true,"foodDetected":true,"confidence":0.72,"mealName":"...","visibleItems":[{"name":"...","category":"...","estimatedPortion":"...","confidence":0.7,"notes":"..."}],"caloriesMin":0,"caloriesMax":0,"proteinEstimateG":0,"carbsEstimateG":0,"fatEstimateG":0,"portionAssessment":"...","portionConfidence":0.7,"calorieReasoningShort":"pilav: 250-350 kcal; tavuk: 180-280 kcal; sos/yağ: 50-150 kcal","itemCalorieBreakdown":[{"name":"pilav","caloriesMin":250,"caloriesMax":350,"notes":"yaklaşık 1 porsiyon"}],"uncertaintyLevel":"medium","uncertainties":["..."],"nonFoodReason":null,"rejectionReason":null,"requiresConfirmation":true,"suggestedUserQuestion":null,"warnings":[]}',
    'Image reference: ' + (mediaId || '(no media id, analyze the image itself)'),
    'Caption from user: ' + (caption || '(no caption provided)')
  ];
  return lines.join('\n');
}

function buildPromptJsonOnlyInstruction() {
  return [
    'Return exactly one JSON object and no other text.',
    'If you are uncertain, still return valid JSON with ok=false, photoType="unclear", foodDetected=false, requiresConfirmation=false, and a short rejectionReason.'
  ].join('\n');
}

function buildFoodPhotoResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'ok',
      'mode',
      'photoType',
      'isFoodLikely',
      'foodDetected',
      'confidence',
      'visibleItems',
      'uncertaintyLevel',
      'uncertainties',
      'requiresConfirmation',
      'warnings'
    ],
    properties: {
      ok: { type: 'boolean' },
      mode: { type: 'string' },
      photoType: { type: 'string', enum: PHOTO_TYPES },
      isFoodLikely: { type: 'boolean' },
      foodDetected: { type: 'boolean' },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      mealName: nullableStringSchema(),
      visibleItems: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'category', 'estimatedPortion', 'confidence', 'notes'],
          properties: {
            name: { type: 'string' },
            category: { type: 'string' },
            estimatedPortion: nullableStringSchema(),
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            notes: nullableStringSchema()
          }
        }
      },
      caloriesMin: {
        anyOf: [
          { type: 'number', minimum: 0 },
          { type: 'null' }
        ]
      },
      caloriesMax: {
        anyOf: [
          { type: 'number', minimum: 0 },
          { type: 'null' }
        ]
      },
      proteinEstimateG: {
        anyOf: [
          { type: 'number', minimum: 0 },
          { type: 'null' }
        ]
      },
      carbsEstimateG: {
        anyOf: [
          { type: 'number', minimum: 0 },
          { type: 'null' }
        ]
      },
      fatEstimateG: {
        anyOf: [
          { type: 'number', minimum: 0 },
          { type: 'null' }
        ]
      },
      portionAssessment: nullableStringSchema(),
      portionConfidence: {
        anyOf: [
          { type: 'number', minimum: 0, maximum: 1 },
          { type: 'null' }
        ]
      },
      calorieReasoningShort: nullableStringSchema(),
      itemCalorieBreakdown: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'caloriesMin', 'caloriesMax', 'notes'],
          properties: {
            name: { type: 'string' },
            caloriesMin: {
              anyOf: [
                { type: 'number', minimum: 0 },
                { type: 'null' }
              ]
            },
            caloriesMax: {
              anyOf: [
                { type: 'number', minimum: 0 },
                { type: 'null' }
              ]
            },
            notes: nullableStringSchema()
          }
        }
      },
      uncertaintyLevel: { type: 'string', enum: UNCERTAINTY_LEVELS },
      uncertainties: { type: 'array', items: { type: 'string' } },
      nonFoodReason: nullableStringSchema(),
      rejectionReason: nullableStringSchema(),
      requiresConfirmation: { type: 'boolean' },
      suggestedUserQuestion: nullableStringSchema(),
      warnings: { type: 'array', items: { type: 'string' } }
    }
  };
}

function buildFoodPhotoGeminiRequestSchema() {
  return sanitizeSchemaForGemini(buildFoodPhotoResponseSchema());
}

function validateFoodPhotoEstimate(raw) {
  const normalized = normalizePhotoAnalysisResult(raw, {});
  const errors = [];
  const source = isPlainObject(raw) ? raw : {};
  const sourceLooksAcceptedFood = source.foodDetected === true
    || source.photoType === 'food'
    || source.requiresConfirmation === true;

  if (!PHOTO_TYPES.includes(normalized.photoType)) errors.push('photoType invalid');
  if (!UNCERTAINTY_LEVELS.includes(normalized.uncertaintyLevel)) errors.push('uncertaintyLevel invalid');
  if (!Array.isArray(normalized.visibleItems)) errors.push('visibleItems must be array');
  if (!Array.isArray(normalized.uncertainties)) errors.push('uncertainties must be array');
  if (!Array.isArray(normalized.warnings)) errors.push('warnings must be array');
  if (!isFiniteNumber(normalized.confidence) || normalized.confidence < 0 || normalized.confidence > 1) {
    errors.push('confidence must be number between 0 and 1');
  }
  if (sourceLooksAcceptedFood) {
    if (!normalizeText(source.mealName)) errors.push('mealName required for accepted food estimate');
    if (!Array.isArray(source.visibleItems) || !source.visibleItems.length) {
      errors.push('visibleItems required for accepted food estimate');
    }
    if (!isFiniteNumber(source.caloriesMin) || !isFiniteNumber(source.caloriesMax)) {
      errors.push('accepted food estimate must include calorie range');
    } else if (source.caloriesMin > source.caloriesMax) {
      errors.push('caloriesMin must be <= caloriesMax');
    }
    if (source.requiresConfirmation !== true) {
      errors.push('accepted food estimate must set requiresConfirmation=true');
    }
  }
  if (normalized.ok) {
    if (!normalizeText(normalized.mealName)) errors.push('mealName required for accepted food estimate');
    if (!normalized.visibleItems.length) errors.push('visibleItems required for accepted food estimate');
    if (!isFiniteNumber(normalized.caloriesMin) || !isFiniteNumber(normalized.caloriesMax)) {
      errors.push('accepted food estimate must include calorie range');
    } else if (normalized.caloriesMin > normalized.caloriesMax) {
      errors.push('caloriesMin must be <= caloriesMax');
    }
    if (normalized.foodDetected !== true) errors.push('accepted food estimate must set foodDetected=true');
    if (normalized.requiresConfirmation !== true) errors.push('accepted food estimate must set requiresConfirmation=true');
  } else if (normalized.requiresConfirmation !== false) {
    errors.push('rejected photo analysis must not require confirmation');
  }

  if (errors.length) {
    return { ok: false, errors, estimate: null };
  }
  return { ok: true, errors: [], estimate: normalized };
}

function safeFallbackResult(warnings, mode, extra) {
  const src = extra && typeof extra === 'object' ? extra : {};
  return buildRejectedAnalysis({
    mode: mode || src.mode || 'analysis_unavailable',
    photoType: src.photoType || 'unclear',
    nonFoodReason: src.nonFoodReason || null,
    rejectionReason: src.rejectionReason || 'analysis_unavailable',
    confidence: src.confidence != null ? src.confidence : 0,
    suggestedUserQuestion: src.suggestedUserQuestion || 'Daha net bir yemek fotoğrafı gönderebilir veya yemeği yazıyla tarif edebilirsin.',
    uncertainties: src.uncertainties || ['güvenilir bir foto analiz sonucu üretilemedi'],
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  });
}

function stripJsonFence(text) {
  const t = normalizeText(text);
  const match = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : t;
}

function firstDefined(values) {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function coerceBoolean(value) {
  if (value === true || value === false) return value;
  const text = normalizeText(value).toLowerCase();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return undefined;
}

function coerceLooseNumber(value) {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = normalizeText(value);
  if (!text) return undefined;
  const parsed = Number(text.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeLooseVisibleItem(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    name: firstDefined([src.name, src.itemName, src.item_name, src.ogeAdi, src.oge_adi, src.yemekAdi, src.yemek_adi]),
    category: firstDefined([src.category, src.itemCategory, src.item_category, src.kategori]),
    estimatedPortion: firstDefined([src.estimatedPortion, src.estimated_portion, src.portion, src.portionEstimate, src.portion_estimate, src.tahminiPorsiyon]),
    confidence: firstDefined([src.confidence, src.guven, src.guvenSkoru]),
    notes: firstDefined([src.notes, src.note, src.notlar, src.not])
  };
}

function unwrapGeminiEstimateEnvelope(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const warnings = uniqueStrings(src.warnings || []);
  const envelopeKeys = ['estimate', 'analysis', 'result', 'data'];
  for (const key of envelopeKeys) {
    if (!isPlainObject(src[key])) continue;
    const unwrapped = JSON.parse(JSON.stringify(src[key]));
    if (!Array.isArray(unwrapped.warnings) && warnings.length) {
      unwrapped.warnings = warnings.slice();
    } else if (warnings.length) {
      unwrapped.warnings = uniqueStrings(unwrapped.warnings.concat(warnings));
    }
    if (!unwrapped.mode && src.mode) unwrapped.mode = src.mode;
    if (!unwrapped.photoType && src.photoType) unwrapped.photoType = src.photoType;
    return unwrapped;
  }
  return JSON.parse(JSON.stringify(src));
}

function normalizeLooseGeminiResponse(raw) {
  const src = unwrapGeminiEstimateEnvelope(raw);
  if (!isPlainObject(src)) return src;
  const visibleItems = firstDefined([src.visibleItems, src.visible_items, src.items, src.gorunenOgeler, src.gorunen_ogeler]);
  return {
    ok: firstDefined([coerceBoolean(src.ok), coerceBoolean(src.success)]),
    mode: firstDefined([src.mode, src.analysisMode, src.analysis_mode]),
    photoType: firstDefined([src.photoType, src.photo_type, src.fotografTipi, src.fotograf_tipi]),
    isFoodLikely: firstDefined([coerceBoolean(src.isFoodLikely), coerceBoolean(src.is_food_likely), coerceBoolean(src.foodLikely), coerceBoolean(src.yemekOlasi)]),
    foodDetected: firstDefined([coerceBoolean(src.foodDetected), coerceBoolean(src.food_detected), coerceBoolean(src.yemekTespitEdildi), coerceBoolean(src.yemek_tespit_edildi)]),
    confidence: firstDefined([coerceLooseNumber(src.confidence), coerceLooseNumber(src.guven), coerceLooseNumber(src.guvenSkoru)]),
    mealName: firstDefined([src.mealName, src.meal_name, src.ogunAdi, src.ogun_adi, src.yemekAdi, src.yemek_adi]),
    visibleItems: Array.isArray(visibleItems) ? visibleItems.map(normalizeLooseVisibleItem) : visibleItems,
    caloriesMin: firstDefined([coerceLooseNumber(src.caloriesMin), coerceLooseNumber(src.calories_min), coerceLooseNumber(src.kaloriMin), coerceLooseNumber(src.kalori_min)]),
    caloriesMax: firstDefined([coerceLooseNumber(src.caloriesMax), coerceLooseNumber(src.calories_max), coerceLooseNumber(src.kaloriMax), coerceLooseNumber(src.kalori_max)]),
    proteinEstimateG: firstDefined([coerceLooseNumber(src.proteinEstimateG), coerceLooseNumber(src.protein_estimate_g), coerceLooseNumber(src.proteinG), coerceLooseNumber(src.protein_g)]),
    carbsEstimateG: firstDefined([coerceLooseNumber(src.carbsEstimateG), coerceLooseNumber(src.carbs_estimate_g), coerceLooseNumber(src.carbsG), coerceLooseNumber(src.carbs_g)]),
    fatEstimateG: firstDefined([coerceLooseNumber(src.fatEstimateG), coerceLooseNumber(src.fat_estimate_g), coerceLooseNumber(src.fatG), coerceLooseNumber(src.fat_g)]),
    portionAssessment: firstDefined([src.portionAssessment, src.portion_assessment, src.portionEstimate, src.portion_estimate, src.porsiyonDegerlendirmesi, src.porsiyon_degerlendirmesi]),
    portionConfidence: firstDefined([coerceLooseNumber(src.portionConfidence), coerceLooseNumber(src.portion_confidence), coerceLooseNumber(src.porsiyonGuveni), coerceLooseNumber(src.porsiyon_guveni)]),
    calorieReasoningShort: firstDefined([src.calorieReasoningShort, src.calorie_reasoning_short, src.kaloriGerekcesiKisa, src.kalori_gerekcesi_kisa]),
    itemCalorieBreakdown: firstDefined([src.itemCalorieBreakdown, src.item_calorie_breakdown, src.kalemKaloriDagilimi, src.kalem_kalori_dagilimi]),
    uncertaintyLevel: firstDefined([src.uncertaintyLevel, src.uncertainty_level, src.belirsizlikSeviyesi, src.belirsizlik_seviyesi]),
    uncertainties: firstDefined([src.uncertainties, src.belirsizlikler]),
    nonFoodReason: firstDefined([src.nonFoodReason, src.non_food_reason, src.yemekDisiNeden, src.yemek_disi_neden]),
    rejectionReason: firstDefined([src.rejectionReason, src.rejection_reason, src.redNedeni, src.red_nedeni]),
    requiresConfirmation: firstDefined([coerceBoolean(src.requiresConfirmation), coerceBoolean(src.requires_confirmation), coerceBoolean(src.onayGerekli), coerceBoolean(src.onay_gerekli)]),
    suggestedUserQuestion: firstDefined([src.suggestedUserQuestion, src.suggested_user_question, src.kullaniciSorusu, src.kullanici_sorusu]),
    warnings: firstDefined([src.warnings, src.uyarilar])
  };
}

function extractTextFromApiShape(rawResponse) {
  if (typeof rawResponse === 'string') return rawResponse;
  if (!isPlainObject(rawResponse)) throw new Error('response must be object or string');
  if (typeof rawResponse.output_text === 'string') return rawResponse.output_text;
  if (typeof rawResponse.text === 'string') return rawResponse.text;

  const candidate = rawResponse.candidates && rawResponse.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : null;
  if (parts) {
    const joined = parts.map(part => typeof part.text === 'string' ? part.text : '').filter(Boolean).join('');
    if (joined) return joined;
  }

  throw new Error('response text not found in API shape');
}

function parseGeminiFoodPhotoResponse(rawResponse) {
  if (isPlainObject(rawResponse) && Object.prototype.hasOwnProperty.call(rawResponse, 'estimate')) {
    return JSON.parse(JSON.stringify(rawResponse));
  }
  if (isPlainObject(rawResponse) && (Object.prototype.hasOwnProperty.call(rawResponse, 'photoType')
      || Object.prototype.hasOwnProperty.call(rawResponse, 'analysis')
      || Object.prototype.hasOwnProperty.call(rawResponse, 'result'))) {
    return normalizeLooseGeminiResponse(rawResponse);
  }
  const text = stripJsonFence(extractTextFromApiShape(rawResponse));
  return normalizeLooseGeminiResponse(JSON.parse(text));
}

function createAttemptSummary(fields, options) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const summary = {
    requestMode: LIVE_REQUEST_MODES.includes(src.requestMode) ? src.requestMode : 'schema',
    ok: src.ok === true,
    model: normalizeFoodPhotoModelName(src.model || resolveFoodPhotoModel(options)),
    accepted: src.accepted === true
  };
  if (normalizeText(src.modelRole)) summary.modelRole = normalizeText(src.modelRole);
  if (FOOD_PHOTO_QUALITY_MODES.includes(src.qualityMode)) summary.qualityMode = src.qualityMode;
  if (Number.isFinite(src.durationMs)) summary.durationMs = Math.max(0, Math.round(src.durationMs));
  if (Number.isInteger(src.httpStatus)) summary.httpStatus = src.httpStatus;
  if (src.warningCode) summary.warningCode = normalizeText(src.warningCode);
  if (normalizeText(src.fallbackReason)) summary.fallbackReason = normalizeText(src.fallbackReason);
  const diagnostic = buildSafeDiagnostic(src.diagnostic, options);
  if (diagnostic) summary.diagnostic = diagnostic;
  return summary;
}

function shouldRetryLiveRequest(summary) {
  const item = isPlainObject(summary) ? summary : {};
  if (item.ok === true) return false;
  if (Number(item.httpStatus) === 400) return true;
  const stage = normalizeText(item.diagnostic && item.diagnostic.stage);
  return stage === 'invalid_json' || stage === 'response_parse_failed' || stage === 'response_shape_error';
}

function hasValidCalorieRange(result) {
  const src = isPlainObject(result) ? result : {};
  return isFiniteNumber(src.caloriesMin)
    && isFiniteNumber(src.caloriesMax)
    && src.caloriesMin <= src.caloriesMax;
}

function calorieRangeLooksSuspicious(result) {
  if (!hasValidCalorieRange(result)) return true;
  const src = isPlainObject(result) ? result : {};
  const width = Math.max(0, Number(src.caloriesMax) - Number(src.caloriesMin));
  if (width > 700) return true;
  if (Number(src.caloriesMax) >= 250 && width / Number(src.caloriesMax) > 0.95) return true;
  return false;
}

function hasQualityGateWarnings(result) {
  const warnings = Array.isArray(result && result.warnings) ? result.warnings : [];
  return warnings.some(item => /(quality_gate|required_for_food|confidence_below|calorie_range)/.test(normalizeText(item)));
}

function buildGeminiVisionRequestBody(prompt, inlineMimeType, bytes, requestMode) {
  const contents = [{
    role: 'user',
    parts: [
      {
        text: requestMode === 'prompt_json_only'
          ? `${prompt}\n${buildPromptJsonOnlyInstruction()}`
          : prompt
      },
      {
        inlineData: {
          mimeType: inlineMimeType,
          data: bytes.toString('base64')
        }
      }
    ]
  }];
  const generationConfig = {
    temperature: 0.15
  };
  if (requestMode === 'schema') {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = buildFoodPhotoGeminiRequestSchema();
  } else if (requestMode === 'json_mime_no_schema') {
    generationConfig.responseMimeType = 'application/json';
  }
  return { contents, generationConfig };
}

async function readJsonPayload(response) {
  if (response && typeof response.text === 'function') {
    const rawText = await response.text();
    if (!normalizeText(rawText)) return {};
    return JSON.parse(rawText);
  }
  if (response && typeof response.json === 'function') {
    return response.json();
  }
  return {};
}

function extractErrorDetailTypes(payload) {
  const details = payload && payload.error && Array.isArray(payload.error.details)
    ? payload.error.details
    : [];
  return details.map(detail => {
    if (isPlainObject(detail) && normalizeText(detail['@type'])) return normalizeText(detail['@type']);
    if (isPlainObject(detail) && normalizeText(detail.type)) return normalizeText(detail.type);
    return '';
  }).filter(Boolean);
}

async function performGeminiVisionAttempt(context, requestMode) {
  const startedAt = Date.now();
  const response = await context.fetchImpl(context.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildGeminiVisionRequestBody(context.prompt, context.inlineMimeType, context.bytes, requestMode)),
    signal: context.signal
  });

  let payload = {};
  try {
    payload = await readJsonPayload(response);
  } catch (error) {
    return createAttemptSummary({
      requestMode,
      ok: false,
      model: context.model,
      modelRole: context.modelRole,
      qualityMode: context.qualityMode,
      durationMs: Date.now() - startedAt,
      httpStatus: response && Number.isInteger(response.status) ? response.status : null,
      warningCode: 'gemini_invalid_json',
      diagnostic: {
        errorType: 'response_parse_error',
        stage: 'invalid_json',
        httpStatus: response && Number.isInteger(response.status) ? response.status : null,
        model: context.model,
        requestMode,
        message: error && error.message || 'Gemini vision API returned invalid JSON.'
      }
    }, context.options);
  }

  if (!response.ok) {
    const googleError = payload && payload.error || {};
    return createAttemptSummary({
      requestMode,
      ok: false,
      model: context.model,
      modelRole: context.modelRole,
      qualityMode: context.qualityMode,
      durationMs: Date.now() - startedAt,
      httpStatus: response.status,
      warningCode: `gemini_http_${response.status}`,
      diagnostic: {
        errorType: 'http_error',
        stage: 'non_2xx',
        httpStatus: response.status,
        googleStatus: googleError.status,
        googleMessage: googleError.message || response.statusText || `HTTP ${response.status}`,
        googleDetailTypes: extractErrorDetailTypes(payload),
        model: context.model,
        requestMode
      }
    }, context.options);
  }

  let parsed;
  try {
    parsed = parseGeminiFoodPhotoResponse(payload);
  } catch (error) {
    return createAttemptSummary({
      requestMode,
      ok: false,
      model: context.model,
      modelRole: context.modelRole,
      qualityMode: context.qualityMode,
      durationMs: Date.now() - startedAt,
      httpStatus: response.status,
      warningCode: 'gemini_response_parse_failed',
      diagnostic: {
        errorType: 'response_shape_error',
        stage: 'response_parse_failed',
        httpStatus: response.status,
        message: error && error.message || 'Gemini vision response parse failed.',
        model: context.model,
        requestMode
      }
    }, context.options);
  }

  const validation = validateFoodPhotoEstimate(parsed);
  if (!validation.ok) {
    return createAttemptSummary({
      requestMode,
      ok: false,
      model: context.model,
      modelRole: context.modelRole,
      qualityMode: context.qualityMode,
      durationMs: Date.now() - startedAt,
      httpStatus: response.status,
      warningCode: 'gemini_quality_gate_rejected',
      diagnostic: {
        errorType: 'quality_gate_error',
        stage: 'quality_gate_failed',
        httpStatus: response.status,
        message: validation.errors.join('; '),
        model: context.model,
        requestMode
      },
      parsed
    }, context.options);
  }

  const normalized = normalizePhotoAnalysisResult(validation.estimate, {
    mode: 'gemini_vision_live',
    input: context.input
  });
  return Object.assign(createAttemptSummary({
    requestMode,
    ok: true,
    model: context.model,
    modelRole: context.modelRole,
    qualityMode: context.qualityMode,
    durationMs: Date.now() - startedAt,
    httpStatus: response.status
  }, context.options), {
    parsed,
    normalized
  });
}

function inferMealFromCaption(caption) {
  const text = fold(caption);
  for (const rule of CAPTION_MAP) {
    if (rule.keywords.some(keyword => text.includes(fold(keyword)))) {
      return KNOWN_MEALS[rule.meal] || null;
    }
  }
  return null;
}

function readMockArtifactHint(input) {
  const src = isPlainObject(input) ? input : {};
  const providerHint = src.mediaRef && src.mediaRef.providerHints && src.mediaRef.providerHints.mockVisionHint;
  if (providerHint) return normalizeText(providerHint);
  const artifactHint = src.mediaArtifact && src.mediaArtifact.mockVisionHint;
  if (artifactHint) return normalizeText(artifactHint);
  return '';
}

// MOCK_BOUNDARY: createMockVisionClient is a narrow compatibility/local mock
// boundary. It must not gain broader food or phrase authority.
function createMockVisionClient() {
  return {
    analyzePhoto(input) {
      const src = isPlainObject(input) ? input : {};
      const caption = fold(src.caption);
      const mockHint = fold(readMockArtifactHint(src));
      const genericMealPhotoHint =
        (caption.includes('yemek') && (caption.includes('resm') || caption.includes('foto')))
        || (mockHint.includes('yemek') && (mockHint.includes('resm') || mockHint.includes('foto')));

      if (WATER_KEYWORDS.some(keyword => caption.includes(fold(keyword)) || mockHint.includes(fold(keyword)))) {
        return buildNonFoodAnalysis('water', {
          mode: 'mock_vision',
          warnings: caption ? [] : ['mock_water_detection_without_caption']
        });
      }

      if (PACKAGE_KEYWORDS.some(keyword => caption.includes(fold(keyword)) || mockHint.includes(fold(keyword)))) {
        return buildNonFoodAnalysis('package_label', {
          mode: 'mock_vision'
        });
      }

      const knownMeal = inferMealFromCaption(caption) || inferMealFromCaption(mockHint);
      if (knownMeal) {
        return buildFoodAnalysis(knownMeal, {
          mode: 'mock_vision'
        });
      }

      if (genericMealPhotoHint) {
        return buildFoodAnalysis(DEFAULT_MOCK_FOOD_SCENE, {
          mode: 'mock_vision',
          warnings: ['generic_meal_photo_hint_used']
        });
      }

      if (!caption && (src.mediaRef || src.mediaArtifact)) {
        return buildFoodAnalysis(DEFAULT_MOCK_FOOD_SCENE, {
          mode: 'mock_vision',
          warnings: ['mock_media_artifact_used_without_caption']
        });
      }

      return buildRejectedAnalysis({
        mode: 'mock_vision',
        photoType: 'unclear',
        rejectionReason: caption ? 'mock_caption_not_specific_enough' : 'mock_no_caption',
      confidence: caption ? 0.28 : 0.12,
      suggestedUserQuestion: caption
          ? 'Yemekte görünen ana öğeleri biraz daha net yazar mısın?'
          : 'Daha net bir yemek fotoğrafı gönderebilir veya yemeği yazıyla tarif edebilirsin.',
        uncertainties: [
          caption
            ? 'metindeki ipuçları güvenilir yemek tespiti için yetersiz'
            : 'caption veya güvenilir görsel ipucu yok'
        ],
        warnings: caption ? ['mock_caption_not_specific_enough'] : ['no_caption_used']
      });
    }
  };
}

function shouldAcceptHighConfidenceFood(result) {
  const src = isPlainObject(result) ? result : {};
  return src.ok === true
    && src.foodDetected === true
    && src.photoType === 'food'
    && clampConfidence(src.confidence) >= 0.74
    && Array.isArray(src.visibleItems)
    && src.visibleItems.length >= 2
    && hasValidCalorieRange(src)
    && !calorieRangeLooksSuspicious(src)
    && (src.uncertaintyLevel === 'low' || src.uncertaintyLevel === 'medium')
    && !hasQualityGateWarnings(src);
}

function shouldAcceptHighConfidenceWater(result) {
  const src = isPlainObject(result) ? result : {};
  return src.photoType === 'drink'
    && src.foodDetected !== true
    && clampConfidence(src.confidence) >= 0.78
    && resultLooksWaterLike(src);
}

function getProFallbackReason(result, input, strategy, hadTransportFailure) {
  if (!strategy || strategy.qualityMode !== 'balanced') return null;
  const src = isPlainObject(result) ? result : {};
  if (hadTransportFailure) return 'transport_failure';
  if (shouldAcceptHighConfidenceFood(src)) return null;
  if (shouldAcceptHighConfidenceWater(src)) return null;
  if (src.ok === true) {
    if (clampConfidence(src.confidence) < 0.74) return 'fast_result_low_confidence';
    if (!Array.isArray(src.visibleItems) || src.visibleItems.length < 2) return 'fast_result_missing_visible_items';
    if (!hasValidCalorieRange(src)) return 'fast_result_missing_calorie_range';
    if (calorieRangeLooksSuspicious(src)) return 'fast_result_suspicious_calorie_range';
    if (src.uncertaintyLevel === 'high') return 'fast_result_high_uncertainty';
    if (hasQualityGateWarnings(src)) return 'fast_result_quality_warning';
    return null;
  }
  if (src.rejectionReason === 'quality_gate_rejected') return 'fast_result_quality_gate_rejected';
  if (src.photoType === 'unclear') {
    return captionSuggestsFood(input)
      ? 'caption_suggests_food_but_result_unclear'
      : 'fast_result_unclear';
  }
  if (src.photoType === 'drink') return captionSuggestsFood(input) ? 'caption_suggests_food_but_result_drink' : null;
  if (src.photoType === 'non_food' || src.photoType === 'package_label') {
    if (captionSuggestsFood(input)) return 'caption_suggests_food_but_result_non_food';
    if (Array.isArray(src.visibleItems) && src.visibleItems.length > 0) return 'fast_result_non_food_with_visible_items';
    return null;
  }
  return clampConfidence(src.confidence) < 0.74 ? 'fast_result_low_confidence' : null;
}

function shouldRetryWithPro(result, input, strategy, hadTransportFailure) {
  return !!getProFallbackReason(result, input, strategy, hadTransportFailure);
}

async function callLiveGeminiVisionSingleModel(input, options, modelSelection, shared) {
  const selected = modelSelection && typeof modelSelection === 'object' ? modelSelection : {};
  const sharedContext = shared && typeof shared === 'object' ? shared : {};
  const config = validateFoodPhotoAnalysisConfig(Object.assign({}, options, { input }));
  const apiKey = getApiKey();
  const requestAttempts = Array.isArray(sharedContext.requestAttempts) ? sharedContext.requestAttempts : [];
  if (!resolveAllowLiveNetwork(options)) {
    return attachLiveMetadata(safeFallbackResult(['live_network_not_allowed'], 'gemini_vision_live', {
      rejectionReason: 'live_network_not_allowed'
    }), { requestAttempts }, options);
  }
  if (!apiKey) {
    return attachLiveMetadata(safeFallbackResult(['gemini_api_key_missing'], 'gemini_vision_live', {
      rejectionReason: 'gemini_api_key_missing'
    }), { requestAttempts }, options);
  }
  if (!config.liveReady) {
    return attachLiveMetadata(safeFallbackResult(config.missingFields.map(field => `${field}_missing`), 'gemini_vision_live', {
      rejectionReason: 'live_configuration_missing'
    }), { requestAttempts }, options);
  }

  const fetchImpl = options && (options.fetch || options.fetchImpl || globalThis.fetch);
  if (typeof fetchImpl !== 'function') {
    return attachLiveMetadata(safeFallbackResult(['fetch_unavailable'], 'gemini_vision_live', {
      rejectionReason: 'fetch_unavailable'
    }), { requestAttempts }, options);
  }

  const artifactPath = resolveArtifactAbsolutePath(input, options);
  if (!artifactPath || !fs.existsSync(artifactPath)) {
    return attachLiveMetadata(safeFallbackResult(['local_media_artifact_missing'], 'gemini_vision_live', {
      rejectionReason: 'local_media_artifact_missing'
    }), { requestAttempts }, options);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), resolveTimeoutMs(options));

  try {
    const src = isPlainObject(input) ? input : {};
    const artifact = src.mediaArtifact && isPlainObject(src.mediaArtifact) ? src.mediaArtifact : {};
    const inlineMimeType = normalizeText(artifact.mimeType) || 'image/jpeg';
    const bytes = fs.readFileSync(artifactPath);
    const byteValidation = mediaStore.validateMediaConstraints(inlineMimeType, bytes.length);
    if (!byteValidation.ok) {
      return attachLiveMetadata(safeFallbackResult(['local_media_artifact_invalid'].concat(byteValidation.errors), 'gemini_vision_live', {
        rejectionReason: 'local_media_artifact_invalid'
      }), { requestAttempts }, options);
    }

    const model = normalizeFoodPhotoModelName(selected.model || resolveFoodPhotoModel(options));
    const prompt = buildFoodPhotoAnalysisPrompt(input);
    const url = `https://${GEMINI_ENDPOINT_FAMILY}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const context = {
      fetchImpl,
      inlineMimeType,
      bytes,
      input,
      model,
      modelRole: normalizeText(selected.role) || 'primary',
      options,
      prompt,
      qualityMode: sharedContext.qualityMode || resolveFoodPhotoQualityMode(options),
      signal: controller.signal,
      url
    };
    let successfulAttempt = null;
    let lastFailure = null;

    for (const requestMode of LIVE_REQUEST_MODES) {
      const summary = await performGeminiVisionAttempt(context, requestMode);
      requestAttempts.push(summary);
      if (summary.ok === true && summary.normalized) {
        successfulAttempt = summary;
        break;
      }
      lastFailure = summary;
      if (!shouldRetryLiveRequest(summary)) break;
    }

    if (successfulAttempt) {
      return attachLiveMetadata(successfulAttempt.normalized, {
        requestAttempts,
        finalRequestMode: successfulAttempt.requestMode,
        diagnostic: successfulAttempt.diagnostic || null
      }, options);
    }

    const warnings = requestAttempts
      .map(item => item.warningCode)
      .filter(Boolean);
    const lastWarningCode = normalizeText(lastFailure && lastFailure.warningCode);
    const fallback = safeFallbackResult(warnings.length ? warnings : ['gemini_live_failed'], 'gemini_vision_live', {
      rejectionReason: /^gemini_http_/.test(lastWarningCode)
        ? 'gemini_http_error'
        : (lastWarningCode === 'gemini_quality_gate_rejected'
          || lastWarningCode === 'gemini_invalid_json'
          || lastWarningCode === 'gemini_response_parse_failed')
          ? 'live_analysis_invalid'
          : 'gemini_request_failed'
    });
    return attachLiveMetadata(fallback, {
      requestAttempts,
      finalRequestMode: lastFailure && lastFailure.requestMode || 'schema',
      diagnostic: lastFailure && lastFailure.diagnostic || null
    }, options);
  } catch (error) {
    const diagnostic = {
      errorType: error && error.name === 'AbortError' ? 'timeout_error' : 'request_error',
      stage: 'request_failed',
      message: error && error.message || 'Gemini vision request failed.',
      model: normalizeFoodPhotoModelName(resolveFoodPhotoModel(options)),
      requestMode: requestAttempts.length
        ? requestAttempts[requestAttempts.length - 1].requestMode
        : 'schema'
    };
    return attachLiveMetadata(safeFallbackResult(['live_gemini_error'], 'gemini_vision_live', {
      rejectionReason: error && error.name === 'AbortError' ? 'gemini_timeout' : 'gemini_request_failed'
    }), {
      requestAttempts,
      diagnostic,
      finalRequestMode: diagnostic.requestMode
    }, options);
  } finally {
    clearTimeout(timer);
  }
}

async function callLiveGeminiVision(input, options) {
  const strategy = resolveFoodPhotoStrategy(options);
  const startedAt = Date.now();
  const shared = {
    qualityMode: strategy.qualityMode,
    requestAttempts: []
  };
  let lastResult = null;

  for (let index = 0; index < strategy.models.length; index += 1) {
    const modelSelection = strategy.models[index];
    const attemptStartIndex = shared.requestAttempts.length;
    const result = await callLiveGeminiVisionSingleModel(input, options, modelSelection, shared);
    lastResult = result;
    const recentAttempts = shared.requestAttempts.slice(attemptStartIndex);
    const hadTransportFailure = recentAttempts.some(item => item && item.ok !== true && item.warningCode && item.warningCode !== 'gemini_quality_gate_rejected');
    const fallbackReason = getProFallbackReason(result, input, strategy, hadTransportFailure);
    if (recentAttempts.length) {
      const finalAttempt = recentAttempts[recentAttempts.length - 1];
      if (finalAttempt && typeof finalAttempt === 'object') {
        finalAttempt.accepted = !fallbackReason;
        if (fallbackReason) finalAttempt.fallbackReason = fallbackReason;
      }
      if (Array.isArray(result && result.requestAttempts) && result.requestAttempts.length) {
        const resultFinalAttempt = result.requestAttempts[result.requestAttempts.length - 1];
        if (resultFinalAttempt && typeof resultFinalAttempt === 'object') {
          resultFinalAttempt.accepted = !fallbackReason;
          if (fallbackReason) resultFinalAttempt.fallbackReason = fallbackReason;
        }
      }
    }
    if (!fallbackReason) break;
  }

  const finalResult = isPlainObject(lastResult) ? cloneJson(lastResult) : safeFallbackResult(['gemini_live_failed'], 'gemini_vision_live');
  finalResult.qualityMode = strategy.qualityMode;
  finalResult.modelStrategy = strategy.strategy;
  finalResult.strategyModels = strategy.models.map(item => ({ role: item.role, model: item.model }));
  finalResult.analyzerDurationMs = Math.max(0, Date.now() - startedAt);
  finalResult.totalAnalysisDurationMs = finalResult.analyzerDurationMs;
  finalResult.analysisDurationMs = finalResult.analyzerDurationMs;
  if (Array.isArray(finalResult.requestAttempts)) {
    finalResult.requestAttempts = finalResult.requestAttempts.map(item => cloneJson(item));
  }
  return finalResult;
}

async function analyzeFoodPhotoAsync(input, options) {
  const opts = options || {};
  if (resolveImageAnalysisMode(opts) === 'live') {
    return callLiveGeminiVision(input, opts);
  }
  const syncResult = analyzeFoodPhoto(input, opts);
  if (syncResult && syncResult.rejectionReason === 'live_requires_async_call') {
    return callLiveGeminiVision(input, opts);
  }
  return syncResult;
}

async function analyzeFoodPhotoWithGemini(input, options) {
  const opts = options || {};
  if (resolveImageAnalysisMode(opts) === 'live') {
    return analyzeFoodPhotoAsync(input, opts);
  }

  const client = opts.visionClient || createMockVisionClient();
  try {
    const raw = typeof client.analyzePhoto === 'function'
      ? client.analyzePhoto(input)
      : client(input);
    const resolved = raw && typeof raw.then === 'function' ? await raw : raw;
    const normalized = normalizePhotoAnalysisResult(resolved, {
      mode: normalizeText(resolved && resolved.mode) || 'mock_vision',
      input
    });
    return normalized;
  } catch (_) {
    return safeFallbackResult(['mock_client_error'], 'mock_vision', {
      rejectionReason: 'mock_client_error'
    });
  }
}

function analyzeFoodPhoto(input, options) {
  const opts = options || {};
  const mode = resolveImageAnalysisMode(opts);
  if (mode === 'live') {
    return safeFallbackResult(['live_requires_async_call'], 'disabled', {
      rejectionReason: 'live_requires_async_call'
    });
  }

  const client = opts.visionClient || createMockVisionClient();
  try {
    const raw = typeof client.analyzePhoto === 'function'
      ? client.analyzePhoto(input)
      : client(input);
    if (raw && typeof raw.then === 'function') {
      return safeFallbackResult(['mock_client_returned_async'], 'mock_vision', {
        rejectionReason: 'mock_client_returned_async'
      });
    }
    return normalizePhotoAnalysisResult(raw, {
      mode: normalizeText(raw && raw.mode) || 'mock_vision',
      input
    });
  } catch (_) {
    return safeFallbackResult(['mock_client_error'], 'mock_vision', {
      rejectionReason: 'mock_client_error'
    });
  }
}

module.exports = {
  KNOWN_MEALS,
  ANALYSIS_VERSION,
  PHOTO_TYPES,
  UNCERTAINTY_LEVELS,
  MIN_FOOD_CONFIDENCE,
  buildFoodPhotoAnalysisPrompt,
  buildFoodPhotoResponseSchema,
  buildFoodPhotoGeminiRequestSchema,
  validateFoodPhotoEstimate,
  validateFoodPhotoAnalysisConfig,
  parseGeminiFoodPhotoResponse,
  analyzeFoodPhotoAsync,
  analyzeFoodPhotoWithGemini,
  analyzeFoodPhoto,
  createMockVisionClient,
  resolveImageAnalysisMode,
  resolveFoodPhotoModel,
  resolveFoodPhotoFastModel,
  resolveFoodPhotoProModel,
  resolveFoodPhotoQualityMode,
  resolveFoodPhotoRuntimeConfig,
  resolveFoodPhotoStrategy,
  liveImageAnalysisEnabled,
  safeFallbackResult,
  sanitizeDiagnosticMessage,
  normalizePhotoAnalysisResult,
  buildFoodAnalysis,
  buildRejectedAnalysis,
  buildNonFoodAnalysis
};
