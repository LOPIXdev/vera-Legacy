'use strict';

const geminiMealParser = require('../llm/gemini_meal_parser');
const legacyUserUnderstandingPatterns = require('./legacy_user_understanding_patterns');
const mockMealParser = require('../llm/mock_meal_parser');
const nutrition = require('../modules/nutrition');

const MEAL_WRITE_CONFIDENCE_THRESHOLD = 0.78;
const MEAL_DEFAULT_CLARIFICATION = 'Bunu kaydedebilmem için porsiyonu biraz daha net yazar mısın? Örnek: "1 kase", "120 gram" veya "2 adet".';
const MEAL_DISABLED_CLARIFICATION = 'Yemek kaydını güvenli şekilde anlayabilmem için yemek semantik modu açık olmalı.';
const SUPPORTED_MEAL_INTENTS = geminiMealParser.SUPPORTED_MEAL_INTENTS;
const MEAL_CONFIRM_WORDS = new Set(['evet', 'onayla', 'onaylıyorum', 'onayliyorum', 'tamam', 'kaydet', 'evet kaydet', 'tamam kaydet']);
const MEAL_CANCEL_WORDS = new Set(['vazgeç', 'vazgec', 'silme', 'hayır', 'hayir', 'iptal et']);
const QUANTITY_TOKENS = new Set([
  'sifir', 'sıfır', 'yarim', 'yarım', 'bucuk', 'buçuk', 'bir', 'iki', 'uc', 'üç',
  'dort', 'dört', 'bes', 'beş', 'alti', 'altı', 'yedi', 'sekiz', 'dokuz', 'on',
  'birkac', 'birkaç', 'cift', 'çift'
]);
const UNIT_TOKENS = new Set([
  'kg', 'kilo', 'kilogram', 'g', 'gr', 'gram', 'adet', 'tane', 'avuç', 'avuc',
  'kase', 'tabak', 'dilim', 'porsiyon', 'paket', 'bardak', 'fincan'
]);
const EXTRA_TOKEN_STOPWORDS = new Set([
  've', 'ile', 'birlikte', 'yanina', 'yanına', 'yaninda', 'yanında', 'sonra',
  'once', 'önce', 'az', 'biraz', 'azicik', 'azıcık', 'sadece', 'bugun', 'bugün',
  'sabah', 'ogle', 'öğle', 'aksam', 'akşam', 'ara', 'ogun', 'öğün', 'cok', 'çok',
  'buyuk', 'büyük', 'kucuk', 'küçük', 'orta', 'boy', 'ev', 'evde', 'annemin',
  'annem', 'babamin', 'babamın', 'yaptigi', 'yaptığı', 'yapimi', 'yapımı',
  'yedigim', 'yediğim', 'yemek', 'yedim', 'yiyorum', 'yedik', 'ictim', 'içtim',
  'iciyorum', 'içiyorum', 'ictik', 'içtik', 'olan', 'gibi', 'de', 'da'
]);
const COMPOUND_SIGNAL_TOKENS = new Set(['köfte', 'kofte']);
const FOOD_DESCRIPTOR_SUFFIX_RE = /(li|lı|lu|lü|siz|sız|suz|süz)$/;
const COMPOUND_MEAL_CLARIFICATION = 'Bu öğünde tek bir malzemeden fazlası var gibi görünüyor. Tam öğünü ve porsiyonu biraz daha net yazar mısın? Örnek: "1 tavuk döner dürüm", "1 tabak kuru fasulye pilav" veya "yarım porsiyon sebzeli makarna".';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeInput(input) {
  if (typeof input === 'string') {
    return {
      source: 'text',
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
    source: normalizeText(src.source) || 'text',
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

function createFallback(rawText, warnings, extra) {
  const fields = extra && typeof extra === 'object' ? extra : {};
  return {
    intent: 'fallback',
    confidence: 0,
    mealType: null,
    rawText: normalizeText(rawText),
    mealName: null,
    summary: null,
    subject: null,
    items: [],
    totalKcal: null,
    totalProteinG: null,
    totalCarbsG: null,
    totalFatG: null,
    uncertainty: 'high',
    requiresConfirmation: false,
    needsClarification: !!fields.needsClarification,
    clarificationQuestion: fields.clarificationQuestion == null ? null : String(fields.clarificationQuestion),
    warnings: Array.isArray(warnings) ? warnings.map(String) : [],
    correction: null,
    targetHint: null
  };
}

function createLifecycleResult(rawText, intent, extra) {
  const src = extra && typeof extra === 'object' ? extra : {};
  return {
    intent,
    confidence: src.confidence == null ? 0.96 : src.confidence,
    mealType: null,
    rawText: normalizeText(rawText),
    mealName: null,
    summary: src.summary || null,
    subject: null,
    items: [],
    totalKcal: null,
    totalProteinG: null,
    totalCarbsG: null,
    totalFatG: null,
    uncertainty: 'low',
    requiresConfirmation: false,
    needsClarification: !!src.needsClarification,
    clarificationQuestion: src.clarificationQuestion || null,
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : [],
    correction: src.correction || null,
    targetHint: src.targetHint || null,
    writeReady: false
  };
}

function resolveMealSemanticMode(options) {
  const opts = options || {};
  const explicit = normalizeText(opts.mealSemanticMode || opts.mode || process.env.VERA_MEAL_SEMANTIC_MODE).toLowerCase();
  if (explicit === 'mock') return 'mock';
  if (explicit === 'gemini') return 'gemini';
  return 'disabled';
}

function isTrustedMealWriteMode(mode) {
  return mode === 'mock' || mode === 'gemini';
}

function hasSimpleMealContext(text) {
  return legacyUserUnderstandingPatterns.hasLegacyMealSemanticFallbackContextSignal(text);
}

function hasSimpleMealKeyword(text) {
  return legacyUserUnderstandingPatterns.hasLegacyMealSemanticFallbackKeywordSignal(text);
}

function normalizeFragmentText(text) {
  return fold(text)
    .replace(/[()"'`.,;:!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function allowsBareSingleServeTemplate(template) {
  const reference = nutrition.buildTemplateReference(template || {});
  return !!(reference.baseUnit && reference.baseUnit !== 'g' && reference.baseUnit !== 'kg');
}

function extractAliasFragmentParts(text, alias) {
  const normalizedText = normalizeFragmentText(text);
  const normalizedAlias = normalizeFragmentText(alias);
  if (!normalizedText || !normalizedAlias) return null;
  const re = new RegExp(`(^|\\s)${escapeRe(normalizedAlias)}(\\s|$)`, 'i');
  const match = re.exec(normalizedText);
  if (!match) return null;
  const aliasStart = match.index + match[1].length;
  const aliasEnd = aliasStart + normalizedAlias.length;
  return {
    prefix: normalizedText.slice(0, aliasStart).trim(),
    suffix: normalizedText.slice(aliasEnd).trim()
  };
}

function isFullQuantityFragment(text) {
  const normalizedText = normalizeFragmentText(text);
  if (!normalizedText) return false;
  const quantity = nutrition.parseTrailingQuantity(normalizedText);
  return !!(quantity && normalizeFragmentText(quantity.matchedText) === normalizedText);
}

function tokenizeNormalizedText(text) {
  const normalizedText = normalizeFragmentText(text);
  return normalizedText ? normalizedText.split(/\s+/).filter(Boolean) : [];
}

function isNumericToken(token) {
  return /^\d+(?:[.,]\d+)?$/.test(token);
}

function isNeutralExtraToken(token) {
  return !token
    || token.length <= 1
    || isNumericToken(token)
    || QUANTITY_TOKENS.has(token)
    || UNIT_TOKENS.has(token)
    || EXTRA_TOKEN_STOPWORDS.has(token);
}

function loadKnownFoodTokens(rootDir) {
  const tokens = new Set();
  if (!rootDir) return tokens;

  let templates;
  try {
    templates = nutrition.loadMealTemplates(rootDir);
  } catch (_err) {
    return tokens;
  }

  for (const [key, template] of Object.entries(templates || {})) {
    const aliases = Array.isArray(template && template.aliases) && template.aliases.length
      ? template.aliases
      : [key];
    for (const alias of aliases) {
      for (const token of tokenizeNormalizedText(alias)) {
        if (!isNeutralExtraToken(token)) tokens.add(token);
      }
    }
  }

  return tokens;
}

function hasFoodDescriptorSignal(token, knownFoodTokens) {
  return knownFoodTokens.has(token)
    || COMPOUND_SIGNAL_TOKENS.has(token)
    || (token.length > 4 && FOOD_DESCRIPTOR_SUFFIX_RE.test(token));
}

function extractExtraFoodSignals(rawText, alias, rootDir) {
  const fragment = extractAliasFragmentParts(rawText, alias);
  if (!fragment) return [];

  const knownFoodTokens = loadKnownFoodTokens(rootDir);
  const signals = [];
  const seen = new Set();
  for (const token of tokenizeNormalizedText([fragment.prefix, fragment.suffix].filter(Boolean).join(' '))) {
    if (isNeutralExtraToken(token) || !hasFoodDescriptorSignal(token, knownFoodTokens)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    signals.push(token);
  }
  return signals;
}

function detectSingleItemCompoundRisk(rawText, parsed, rootDir) {
  if (!parsed || !parsed.matched || !Array.isArray(parsed.items) || parsed.items.length !== 1) return null;

  const alias = normalizeText(parsed.items[0] && (parsed.items[0].matchedAlias || parsed.items[0].name));
  if (!alias) return null;

  const signals = extractExtraFoodSignals(rawText, alias, rootDir);
  if (!signals.length) return null;

  return {
    alias,
    signals
  };
}

function extractMeaningfulDrinkTokens(text) {
  return tokenizeNormalizedText(text).filter(token => !isNeutralExtraToken(token));
}

function isNonCaloricDrinkOnly(text) {
  const tokens = extractMeaningfulDrinkTokens(text);
  if (!tokens.length) return false;

  const tokenSet = new Set(tokens);
  if (tokenSet.size === 1 && tokenSet.has('su')) return true;

  const isSugarFreeTea = tokenSet.size <= 2
    && (tokenSet.has('çay') || tokenSet.has('cay'))
    && (tokenSet.has('şekersiz') || tokenSet.has('sekersiz'));
  if (isSugarFreeTea) return true;

  const isZeroCola = tokenSet.size <= 2
    && tokenSet.has('kola')
    && (tokenSet.has('zero') || tokenSet.has('light') || tokenSet.has('sifir') || tokenSet.has('sıfır'));
  return isZeroCola;
}

function isClearVoiceFoodFragment(normalizedInput, text, rootDir, preparsed) {
  if (!normalizedInput || normalizedInput.source !== 'voice_transcription') return false;
  if (!rootDir || hasSimpleMealContext(text) || likelyNutritionQuestion(text) || likelyNoFood(text)) return false;

  const parsed = preparsed || mockMealParser.parseWith(rootDir, text);
  if (!parsed || !parsed.matched || !Array.isArray(parsed.items) || parsed.items.length !== 1) return false;

  const item = parsed.items[0];
  const alias = item && (item.matchedAlias || item.name);
  const fragment = extractAliasFragmentParts(text, alias);
  if (!fragment || fragment.suffix) return false;
  const prefix = fragment.prefix;

  if (!prefix) {
    const templateMatch = nutrition.findFoodTemplate(rootDir, alias || '');
    return !!(templateMatch && allowsBareSingleServeTemplate(templateMatch.template));
  }

  return isFullQuantityFragment(prefix);
}

function likelyMealText(text, rootDir, preparsed, normalizedInput) {
  if (!hasSimpleMealContext(text)) {
    return isClearVoiceFoodFragment(normalizedInput, text, rootDir, preparsed);
  }
  if (hasSimpleMealKeyword(text)) return true;
  const parsed = preparsed || (rootDir ? mockMealParser.parseWith(rootDir, text) : null);
  return !!(parsed && parsed.matched);
}

function likelyNutritionQuestion(text) {
  const t = fold(text);
  return /(kaç|kac)\s+(kalori|protein|karbonhidrat|yağ|yag)|besin değeri|besin degeri/.test(t);
}

function likelyNoFood(text) {
  const t = fold(text);
  return /(bug[uü]n\s+)?(hicbir sey|hiçbir şey|bir şey)\s+yemedim|a[cç]\s+de(?:ğ|g)ilim|kahvalt[ıi]\s+yapmad[ıi]m/.test(t);
}

function hasVaguePortionLanguage(text) {
  const t = fold(text);
  return /(biraz|az|çok büyük değildi|cok buyuk degildi|küçük|kucuk|orta boy|birkaç|birkac|çok değil|cok degil)/.test(t);
}

function looksLikeSingleServeBeverage(result) {
  if (!result || !Array.isArray(result.items) || result.items.length !== 1) return false;
  const item = result.items[0];
  const name = fold(item.name);
  return /(kahve|çay|cay)/.test(name) && (item.unit === 'fincan' || item.unit === 'bardak' || item.quantity === 1);
}

function detectMealLifecycleIntent(text, options) {
  const t = fold(text);
  const opts = options || {};
  if (opts.hasActivePendingMealAction && MEAL_CONFIRM_WORDS.has(t)) {
    return createLifecycleResult(text, 'meal_confirm');
  }
  if (opts.hasActivePendingMealAction && (MEAL_CANCEL_WORDS.has(t) || /^vazge[cç]$/.test(t))) {
    return createLifecycleResult(text, 'meal_cancel');
  }
  if (/^(son\s+yeme[ğg]i|az\s+önceki\s+yeme[ğg]i|az\s+onceki\s+yeme[ğg]i|son\s+ö[ğg]ünü|son\s+ogunu)\s+(sil|iptal\s+et)$/.test(t)) {
    return createLifecycleResult(text, 'meal_delete', {
      targetHint: 'last_active_meal'
    });
  }
  if (/^son\s+kayd[ıi]\s+düzelt$|^son\s+kaydi\s+duzelt$/.test(t)) {
    return createLifecycleResult(text, 'meal_correction', {
      needsClarification: true,
      clarificationQuestion: 'Son kaydı nasıl düzeltmemi istediğini net yazar mısın? Örnek: "300 değil 450 kalori olsun" veya "tavuk değil hindi yaz".'
    });
  }

  let match = t.match(/(?:^|.*\s)(\d{2,4})\s+de(?:ğ|g)il\s+(\d{2,4})\s+kalori\s+olsun$/u);
  if (match) {
    return createLifecycleResult(text, 'meal_correction', {
      correction: {
        type: 'set_total_kcal',
        previousTotalKcal: Number(match[1]),
        newTotalKcal: Number(match[2])
      },
      targetHint: 'last_active_or_pending_meal'
    });
  }

  match = t.match(/([a-z0-9çğıöşü]+)\s+de(?:ğ|g)il\s+([a-z0-9çğıöşü]+)\s+yaz$/u);
  if (match) {
    return createLifecycleResult(text, 'meal_correction', {
      correction: {
        type: 'rename_item',
        fromName: match[1],
        toName: match[2]
      },
      targetHint: 'last_active_or_pending_meal'
    });
  }

  return null;
}

function capNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(num, min), max);
}

function capItemQuantity(value, unit) {
  const normalizedUnit = nutrition.normalizePortionUnit(unit);
  if (normalizedUnit === 'g') return capNumber(value, 1, 5000, null);
  if (normalizedUnit === 'kg') return capNumber(value, 0.1, 10, null);
  return capNumber(value, 0.1, 100, null);
}

function normalizeItem(item, warnings) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    warnings.push('meal_item_non_object_removed');
    return null;
  }

  const name = normalizeText(item.name);
  if (!name) {
    warnings.push('meal_item_missing_name_removed');
    return null;
  }

  const uncertainty = ['low', 'medium', 'high'].includes(item.uncertainty) ? item.uncertainty : 'high';
  const normalizedUnit = item.unit == null ? null : normalizeText(item.unit);
  const quantity = item.quantity == null ? null : capItemQuantity(item.quantity, normalizedUnit);
  const estimatedCaloriesKcal = item.estimatedCaloriesKcal == null ? null : capNumber(item.estimatedCaloriesKcal, 0, 6000, null);
  const estimatedProteinG = item.estimatedProteinG == null ? null : capNumber(item.estimatedProteinG, 0, 600, null);
  const estimatedCarbsG = item.estimatedCarbsG == null ? null : capNumber(item.estimatedCarbsG, 0, 600, null);
  const estimatedFatG = item.estimatedFatG == null ? null : capNumber(item.estimatedFatG, 0, 400, null);

  return {
    name,
    quantity,
    unit: normalizedUnit,
    estimatedCaloriesKcal,
    estimatedProteinG,
    estimatedCarbsG,
    estimatedFatG,
    uncertainty,
    gramsEstimate: item.gramsEstimate == null ? null : capNumber(item.gramsEstimate, 1, 5000, null),
    quantitySource: item.quantitySource == null ? null : normalizeText(item.quantitySource),
    quantityConfidence: item.quantityConfidence == null ? null : normalizeText(item.quantityConfidence),
    displayQuantity: item.displayQuantity == null ? null : normalizeText(item.displayQuantity),
    displayName: item.displayName == null ? null : normalizeText(item.displayName)
  };
}

function aggregateItems(items) {
  let totalKcal = 0;
  let totalProteinG = 0;
  let totalCarbsG = 0;
  let totalFatG = 0;
  let hasAnyMacro = false;

  for (const item of items) {
    if (item.estimatedCaloriesKcal != null) {
      totalKcal += item.estimatedCaloriesKcal;
      hasAnyMacro = true;
    }
    if (item.estimatedProteinG != null) totalProteinG += item.estimatedProteinG;
    if (item.estimatedCarbsG != null) totalCarbsG += item.estimatedCarbsG;
    if (item.estimatedFatG != null) totalFatG += item.estimatedFatG;
  }

  return {
    totalKcal: hasAnyMacro ? Math.round(totalKcal) : null,
    totalProteinG: hasAnyMacro ? Math.round(totalProteinG * 10) / 10 : null,
    totalCarbsG: hasAnyMacro ? Math.round(totalCarbsG * 10) / 10 : null,
    totalFatG: hasAnyMacro ? Math.round(totalFatG * 10) / 10 : null
  };
}

function chooseMealUncertainty(items, explicitUncertainty, text) {
  if (explicitUncertainty === 'high' || hasVaguePortionLanguage(text)) return 'high';
  if (explicitUncertainty === 'medium') return 'medium';
  if (items.some(item => item.uncertainty === 'high')) return 'high';
  if (items.some(item => item.uncertainty === 'medium')) return 'medium';
  return 'low';
}

function buildMealSummary(items, rawText) {
  if (items && items.length) {
    return items
      .map(item => nutrition.summarizeMealItem(item))
      .filter(Boolean)
      .join(', ');
  }
  return normalizeText(rawText) || null;
}

function applyQuantityGuard(items, rawText, rootDir, warnings) {
  const guardedItems = [];
  let corrected = false;
  let largePortion = false;

  for (const item of items) {
    const guarded = rootDir
      ? nutrition.reconcileMealItemEstimate(rootDir, rawText, item)
      : { item, corrected: false, largePortion: false, warnings: [] };
    for (const warning of guarded.warnings || []) warnings.push(String(warning));
    if (guarded.corrected) corrected = true;
    if (guarded.largePortion) largePortion = true;
    guardedItems.push(guarded.item || item);
  }

  return {
    items: guardedItems,
    corrected,
    largePortion
  };
}

function normalizeQuestionSubject(text) {
  const stopWords = new Set([
    'kaç', 'kac', 'kalori', 'protein', 'karbonhidrat', 'yağ', 'yag',
    'var', 'kaçtır', 'kactir', 'kadar', 'besin', 'değeri', 'degeri'
  ]);
  return normalizeText(text)
    .replace(/\?+/g, '')
    .replace(/[()"'`.,;:!?]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter(token => !stopWords.has(token.toLocaleLowerCase('tr-TR')))
    .join(' ')
    .trim();
}

function normalizeNutritionQuestion(rawResult, rootDir, warnings) {
  const subject = normalizeText(rawResult.subject || rawResult.mealName || normalizeQuestionSubject(rawResult.rawText));
  const lookup = subject && rootDir ? nutrition.lookupFoodNutrition(rootDir, subject) : null;
  const sourceConfidence = capNumber(rawResult.confidence, 0, 1, 0);
  const lookupIsTrusted = !!lookup && sourceConfidence >= MEAL_WRITE_CONFIDENCE_THRESHOLD;
  const item = lookup ? {
    name: lookup.name,
    quantity: 1,
    unit: lookup.unit,
    estimatedCaloriesKcal: lookup.kcalPerUnit,
    estimatedProteinG: lookup.proteinG,
    estimatedCarbsG: lookup.carbsG,
    estimatedFatG: lookup.fatG,
    uncertainty: 'low'
  } : null;
  const questionWarnings = warnings.slice();

  if (lookup && !lookupIsTrusted) {
    questionWarnings.push('nutrition_low_confidence');
  } else if (!lookup) {
    questionWarnings.push('nutrition_subject_not_found');
  }

  return {
    intent: 'nutrition_question',
    confidence: lookupIsTrusted
      ? Math.max(sourceConfidence, 0.9)
      : Math.min(sourceConfidence || 0.55, 0.6),
    mealType: null,
    rawText: normalizeText(rawResult.rawText),
    mealName: lookupIsTrusted ? lookup.name : null,
    summary: lookupIsTrusted ? `${lookup.name} nutrition lookup` : null,
    subject: subject || null,
    items: lookupIsTrusted && item ? [item] : [],
    totalKcal: lookupIsTrusted && item ? item.estimatedCaloriesKcal : null,
    totalProteinG: lookupIsTrusted && item ? item.estimatedProteinG : null,
    totalCarbsG: lookupIsTrusted && item ? item.estimatedCarbsG : null,
    totalFatG: lookupIsTrusted && item ? item.estimatedFatG : null,
    uncertainty: lookupIsTrusted ? 'low' : 'high',
    requiresConfirmation: false,
    needsClarification: !lookupIsTrusted,
    clarificationQuestion: lookupIsTrusted ? null : 'Hangi yiyeceği sorduğunu biraz daha net yazar mısın?',
    warnings: questionWarnings
  };
}

function itemHasCompleteMealEstimate(item) {
  if (!item || typeof item !== 'object') return false;
  const hasQuantity = item.quantity != null || item.gramsEstimate != null;
  const hasCalories = item.estimatedCaloriesKcal != null && item.estimatedCaloriesKcal > 0;
  return hasQuantity && hasCalories;
}

function appendIncompleteMealWarnings(items, warnings) {
  let hasIncompleteItem = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    if (item.quantity == null && item.gramsEstimate == null) {
      warnings.push(`meal_item_${i}_missing_quantity`);
      hasIncompleteItem = true;
    }
    if (item.estimatedCaloriesKcal == null || item.estimatedCaloriesKcal <= 0) {
      warnings.push(`meal_item_${i}_missing_calories`);
      hasIncompleteItem = true;
    }
  }
  return hasIncompleteItem;
}

function validateMealSemanticResult(rawResult, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const normalizedInput = normalizeInput(opts.input || rawResult.rawText || '');
  const rawText = pickText(normalizedInput);
  const warnings = Array.isArray(rawResult && rawResult.warnings) ? rawResult.warnings.map(String) : [];
  const rootDir = opts.rootDir || null;

  if (!rawResult || typeof rawResult !== 'object' || Array.isArray(rawResult)) {
    return {
      ok: false,
      errors: ['meal_result_must_be_object'],
      result: createFallback(rawText, warnings.concat(['meal_result_must_be_object']))
    };
  }

  const intent = normalizeText(rawResult.intent) || 'fallback';
  if (SUPPORTED_MEAL_INTENTS.indexOf(intent) === -1) {
    return {
      ok: false,
      errors: ['meal_unsupported_intent'],
      result: createFallback(rawText, warnings.concat(['meal_unsupported_intent']))
    };
  }

  if (intent === 'fallback') {
    return {
      ok: true,
      errors: [],
      result: createFallback(
        rawResult.rawText || rawText,
        warnings,
        {
          needsClarification: !!rawResult.needsClarification,
          clarificationQuestion: rawResult.clarificationQuestion
        }
      )
    };
  }

  if (intent === 'meal_confirm' || intent === 'meal_cancel' || intent === 'meal_delete' || intent === 'meal_correction') {
    return {
      ok: true,
      errors: [],
      result: createLifecycleResult(rawResult.rawText || rawText, intent, {
        confidence: capNumber(rawResult.confidence, 0, 1, 0.96),
        needsClarification: !!rawResult.needsClarification,
        clarificationQuestion: rawResult.clarificationQuestion == null ? null : String(rawResult.clarificationQuestion),
        warnings,
        correction: rawResult.correction || null,
        targetHint: rawResult.targetHint || null
      })
    };
  }

  if (intent === 'no_food') {
    return {
      ok: true,
      errors: [],
      result: {
        intent: 'no_food',
        confidence: capNumber(rawResult.confidence, 0, 1, 0.95),
        mealType: null,
        rawText: normalizeText(rawResult.rawText || rawText),
        mealName: null,
        summary: normalizeText(rawResult.summary) || null,
        subject: null,
        items: [],
        totalKcal: null,
        totalProteinG: null,
        totalCarbsG: null,
        totalFatG: null,
        uncertainty: 'low',
        requiresConfirmation: false,
        needsClarification: false,
        clarificationQuestion: null,
        warnings
      }
    };
  }

  if (intent === 'nutrition_question') {
    return {
      ok: true,
      errors: [],
      result: normalizeNutritionQuestion({
        rawText: rawResult.rawText || rawText,
        subject: rawResult.subject,
        mealName: rawResult.mealName,
        confidence: rawResult.confidence,
        warnings
      }, rootDir, warnings)
    };
  }

  const rawItems = Array.isArray(rawResult.items) ? rawResult.items : [];
  const items = rawItems
    .map(item => normalizeItem(item, warnings))
    .filter(Boolean);

  if (!items.length) {
    return {
      ok: false,
      errors: ['meal_items_required'],
      result: createFallback(rawResult.rawText || rawText, warnings.concat(['meal_items_required']), {
        needsClarification: true,
        clarificationQuestion: MEAL_DEFAULT_CLARIFICATION
      })
    };
  }

  const quantityGuard = applyQuantityGuard(items, rawResult.rawText || rawText, rootDir, warnings);
  const guardedItems = quantityGuard.items;
  const totals = aggregateItems(guardedItems);
  const uncertainty = chooseMealUncertainty(guardedItems, rawResult.uncertainty, rawResult.rawText || rawText);
  let confidence = capNumber(rawResult.confidence, 0, 1, 0);
  let needsClarification = !!rawResult.needsClarification;
  let clarificationQuestion = rawResult.clarificationQuestion == null ? null : String(rawResult.clarificationQuestion);
  const hasIncompleteItems = appendIncompleteMealWarnings(guardedItems, warnings);

  if (uncertainty === 'high') {
    confidence = Math.min(confidence || 0.7, 0.66);
    needsClarification = true;
  } else if (uncertainty === 'medium' && confidence < 0.72 && !looksLikeSingleServeBeverage({ items })) {
    needsClarification = true;
  }

  if (hasVaguePortionLanguage(rawResult.rawText || rawText)) {
    needsClarification = true;
    confidence = Math.min(confidence || 0.7, 0.64);
  }

  if (hasIncompleteItems || totals.totalKcal == null || totals.totalKcal <= 0) {
    if (totals.totalKcal == null || totals.totalKcal <= 0) warnings.push('meal_total_kcal_missing');
    needsClarification = true;
    confidence = Math.min(confidence || 0.7, 0.66);
  }

  if (looksLikeSingleServeBeverage({ items })) {
    confidence = Math.max(confidence, 0.8);
    if (uncertainty === 'medium') needsClarification = false;
  }

  const normalized = {
    intent: 'meal_log',
    confidence,
    mealType: rawResult.mealType == null ? null : normalizeText(rawResult.mealType),
    rawText: normalizeText(rawResult.rawText || rawText),
    mealName: normalizeText(rawResult.mealName) || buildMealSummary(guardedItems, rawResult.rawText || rawText),
    summary: buildMealSummary(guardedItems, rawResult.rawText || rawText),
    subject: null,
    items: guardedItems,
    totalKcal: totals.totalKcal,
    totalProteinG: totals.totalProteinG,
    totalCarbsG: totals.totalCarbsG,
    totalFatG: totals.totalFatG,
    uncertainty,
    requiresConfirmation: !!rawResult.requiresConfirmation && !needsClarification,
    needsClarification,
    clarificationQuestion: needsClarification
      ? (clarificationQuestion || MEAL_DEFAULT_CLARIFICATION)
      : null,
    warnings,
    writeReady: false,
    quantityGuardCorrected: quantityGuard.corrected,
    largePortionWarning: quantityGuard.largePortion
  };

  if (normalized.totalKcal != null && normalized.totalKcal > 6000) {
    normalized.totalKcal = 6000;
    warnings.push('meal_total_kcal_capped');
    normalized.needsClarification = true;
    normalized.clarificationQuestion = MEAL_DEFAULT_CLARIFICATION;
  }

  normalized.writeReady =
    normalized.intent === 'meal_log'
    && normalized.confidence >= MEAL_WRITE_CONFIDENCE_THRESHOLD
    && normalized.totalKcal != null
    && normalized.totalKcal > 0
    && normalized.uncertainty !== 'high'
    && !normalized.needsClarification
    && !normalized.requiresConfirmation
    && normalized.items.every(itemHasCompleteMealEstimate);

  return { ok: true, errors: [], result: normalized };
}

function mealResultToRecord(result, mode) {
  const src = result && typeof result === 'object' ? result : {};
  const mealItems = Array.isArray(src.items) ? src.items.map(item => ({
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    estimatedCaloriesKcal: item.estimatedCaloriesKcal,
    estimatedProteinG: item.estimatedProteinG,
    estimatedCarbsG: item.estimatedCarbsG,
    estimatedFatG: item.estimatedFatG,
    uncertainty: item.uncertainty,
    gramsEstimate: item.gramsEstimate == null ? null : item.gramsEstimate,
    quantitySource: item.quantitySource || null,
    quantityConfidence: item.quantityConfidence || null,
    displayQuantity: item.displayQuantity || null,
    displayName: item.displayName || null
  })) : [];

  return {
    mealType: src.mealType || null,
    rawText: src.rawText || null,
    summary: src.summary || null,
    items: mealItems,
    totalKcal: src.totalKcal || 0,
    totalProteinG: src.totalProteinG || 0,
    totalCarbsG: src.totalCarbsG || 0,
    totalFatG: src.totalFatG || 0,
    confidence: src.confidence || 0,
    uncertain: src.uncertainty !== 'low',
    note: src.needsClarification ? src.clarificationQuestion : null,
    largePortionWarning: !!src.largePortionWarning,
    source: mode === 'gemini' ? 'meal_semantic_gemini' : 'meal_semantic_mock'
  };
}

function buildMockResult(normalizedInput, options) {
  const opts = options || {};
  const rawText = pickText(normalizedInput);
  const rootDir = opts.rootDir;
  const folded = fold(rawText);
  const lifecycle = detectMealLifecycleIntent(rawText, opts);

  if (lifecycle) return lifecycle;

  if (likelyNoFood(rawText)) {
    return {
      intent: 'no_food',
      confidence: 0.95,
      rawText,
      summary: 'No food logged',
      warnings: []
    };
  }

  if (isNonCaloricDrinkOnly(rawText)) {
    return {
      intent: 'no_food',
      confidence: 0.95,
      rawText,
      summary: 'Non-caloric drink only',
      warnings: []
    };
  }

  if (likelyNutritionQuestion(rawText)) {
    return {
      intent: 'nutrition_question',
      confidence: 0.92,
      rawText,
      subject: normalizeQuestionSubject(rawText),
      warnings: []
    };
  }

  if (!rootDir) {
    return createFallback(rawText, ['meal_mock_rootdir_required']);
  }

  const parsed = mockMealParser.parseWith(rootDir, rawText);
  if (!likelyMealText(rawText, rootDir, parsed, normalizedInput)) {
    return createFallback(rawText, []);
  }
  if (!parsed || !parsed.matched) return createFallback(rawText, []);

  const items = parsed.items.map(item => ({
    name: item.name,
    quantity: item.qty,
    unit: item.unit,
    estimatedCaloriesKcal: item.kcal,
    estimatedProteinG: item.protein_g,
    estimatedCarbsG: item.carbs_g,
    estimatedFatG: item.fat_g,
    uncertainty: item.hasQty ? 'low' : 'medium',
    gramsEstimate: item.gramsEstimate,
    quantitySource: item.hasQty ? 'mock_parser' : null,
    quantityConfidence: item.hasQty ? 'high' : null
  }));

  if (/kahve/.test(folded) && items.length === 1 && !parsed.items[0].hasQty) {
    items[0].quantity = 1;
    items[0].uncertainty = 'medium';
  }

  const compoundRisk = detectSingleItemCompoundRisk(rawText, parsed, rootDir);
  const warnings = [];
  let confidence = parsed.confidence;
  let uncertainty = parsed.uncertain ? 'medium' : 'low';
  let needsClarification = false;
  let clarificationQuestion = null;

  if (compoundRisk) {
    confidence = Math.min(confidence || 0.7, 0.62);
    uncertainty = 'high';
    needsClarification = true;
    clarificationQuestion = COMPOUND_MEAL_CLARIFICATION;
    warnings.push('meal_compound_match_requires_clarification');
  }

  return {
    intent: 'meal_log',
    confidence,
    mealType: parsed.mealType || null,
    rawText,
    mealName: items.map(item => item.name).join(', '),
    summary: rawText,
    items,
    totalKcal: parsed.totalKcal,
    totalProteinG: parsed.totalProteinG,
    totalCarbsG: parsed.totalCarbsG,
    totalFatG: parsed.totalFatG,
    uncertainty,
    requiresConfirmation: false,
    needsClarification,
    clarificationQuestion,
    warnings
  };
}

function resolveMealSemanticParseContext(input, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const normalizedInput = normalizeInput(input);
  const rawText = pickText(normalizedInput);
  const mode = resolveMealSemanticMode(opts);
  const lifecycle = detectMealLifecycleIntent(rawText, opts);

  return {
    opts,
    normalizedInput,
    rawText,
    mode,
    lifecycle
  };
}

function resolveDisabledMealSemanticResult(rawText, opts, normalizedInput) {
  if (likelyMealText(rawText, opts.rootDir, null, normalizedInput) || likelyNutritionQuestion(rawText) || likelyNoFood(rawText)) {
    return createFallback(rawText, ['meal_semantic_disabled'], {
      needsClarification: true,
      clarificationQuestion: MEAL_DISABLED_CLARIFICATION
    });
  }
  return createFallback(rawText, []);
}

function finalizeMealSemanticResult(rawResult, normalizedInput, opts) {
  const validation = validateMealSemanticResult(rawResult, {
    input: normalizedInput,
    rootDir: opts.rootDir
  });
  return validation.result;
}

function resolveInjectedMealGeminiClient(options) {
  const opts = options && typeof options === 'object' ? options : {};
  return opts.mealGeminiClient || opts.geminiClient || null;
}

function parseMealSemanticInput(input, options) {
  const {
    opts,
    normalizedInput,
    rawText,
    mode,
    lifecycle
  } = resolveMealSemanticParseContext(input, options);

  if (!rawText) return createFallback('', []);
  if (lifecycle) return lifecycle;

  if (mode === 'disabled') {
    return resolveDisabledMealSemanticResult(rawText, opts, normalizedInput);
  }

  let rawResult;
  if (mode === 'mock') {
    rawResult = buildMockResult(normalizedInput, opts);
  } else {
    rawResult = geminiMealParser.parseMealWithGeminiSync(normalizedInput, {
      client: resolveInjectedMealGeminiClient(opts) || geminiMealParser.createMockMealGeminiClient(opts.rootDir),
      model: opts.model,
      timeoutMs: opts.timeoutMs
    });
  }

  return finalizeMealSemanticResult(rawResult, normalizedInput, opts);
}

async function parseMealSemanticInputAsync(input, options) {
  const {
    opts,
    normalizedInput,
    rawText,
    mode,
    lifecycle
  } = resolveMealSemanticParseContext(input, options);

  if (!rawText) return createFallback('', []);
  if (lifecycle) return lifecycle;

  if (mode === 'disabled') {
    return resolveDisabledMealSemanticResult(rawText, opts, normalizedInput);
  }

  let rawResult;
  if (mode === 'mock') {
    rawResult = buildMockResult(normalizedInput, opts);
  } else {
    const client = resolveInjectedMealGeminiClient(opts);
    rawResult = await geminiMealParser.parseMealWithGemini(normalizedInput, {
      client,
      live: !client,
      model: opts.model,
      timeoutMs: opts.timeoutMs,
      fetch: opts.fetch
    });
  }

  return finalizeMealSemanticResult(rawResult, normalizedInput, opts);
}

module.exports = {
  SUPPORTED_MEAL_INTENTS,
  MEAL_WRITE_CONFIDENCE_THRESHOLD,
  MEAL_DEFAULT_CLARIFICATION,
  MEAL_DISABLED_CLARIFICATION,
  normalizeInput,
  resolveMealSemanticMode,
  isTrustedMealWriteMode,
  parseMealSemanticInput,
  parseMealSemanticInputAsync,
  validateMealSemanticResult,
  mealResultToRecord
};
