'use strict';

const path = require('path');
const ds = require('../core/datastore');

const QUANTITY_WORDS = {
  sifir: 0,
  sıfır: 0,
  yarim: 0.5,
  yarım: 0.5,
  bucuk: 0.5,
  buçuk: 0.5,
  bir: 1,
  iki: 2,
  uc: 3,
  üç: 3,
  dort: 4,
  dört: 4,
  bes: 5,
  beş: 5,
  alti: 6,
  altı: 6,
  yedi: 7,
  sekiz: 8,
  dokuz: 9,
  on: 10
};

const UNIT_ALIASES = {
  kilo: 'kg',
  kilogram: 'kg',
  kg: 'kg',
  gram: 'g',
  gr: 'g',
  g: 'g',
  adet: 'adet',
  tane: 'adet',
  avuc: 'avuç',
  avuç: 'avuç',
  kase: 'kase',
  tabak: 'tabak',
  dilim: 'dilim',
  porsiyon: 'porsiyon',
  paket: 'paket',
  bardak: 'bardak',
  fincan: 'fincan'
};

const EXPLICIT_UNIT_TOKENS = Object.keys(UNIT_ALIASES).sort((left, right) => right.length - left.length);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

function round3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function hasPositiveNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0;
}

function isMassUnit(unit) {
  return unit === 'g' || unit === 'kg';
}

function normalizePortionUnit(value) {
  const folded = fold(value);
  return UNIT_ALIASES[folded] || null;
}

function parseNum(value) {
  const parsed = Number(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseQuantityExpression(text) {
  const normalized = fold(text).replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  let match = normalized.match(/^(\d+(?:[.,]\d+)?)$/);
  if (match) return parseNum(match[1]);

  match = normalized.match(/^(\d+(?:[.,]\d+)?)\s+(?:bucuk|buçuk)$/);
  if (match) return parseNum(match[1]) + 0.5;

  match = normalized.match(/^([a-zçğıöşü]+)\s+(?:bucuk|buçuk)$/);
  if (match && Object.prototype.hasOwnProperty.call(QUANTITY_WORDS, match[1])) {
    return QUANTITY_WORDS[match[1]] + 0.5;
  }

  if (Object.prototype.hasOwnProperty.call(QUANTITY_WORDS, normalized)) {
    return QUANTITY_WORDS[normalized];
  }

  return null;
}

function parseTrailingQuantity(beforeText) {
  const normalized = fold(beforeText)
    .replace(/[()"'`.,;:!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;

  for (const unitToken of EXPLICIT_UNIT_TOKENS) {
    if (normalized === unitToken || normalized.endsWith(` ${unitToken}`)) {
      const amountText = normalized.slice(0, normalized.length - unitToken.length).trim();
      const parts = amountText ? amountText.split(/\s+/) : [];
      const candidates = [];
      if (parts.length >= 2) candidates.push(parts.slice(-2).join(' '));
      if (parts.length >= 1) candidates.push(parts.slice(-1).join(' '));
      if (!parts.length) candidates.push('');

      for (const candidate of candidates) {
        const amount = parseQuantityExpression(candidate);
        if (amount != null) {
          return {
            amount,
            unit: normalizePortionUnit(unitToken),
            explicitUnit: true,
            matchedText: `${candidate} ${unitToken}`.trim()
          };
        }
      }
    }
  }

  const parts = normalized.split(/\s+/);
  const candidates = [];
  if (parts.length >= 2) candidates.push(parts.slice(-2).join(' '));
  if (parts.length >= 1) candidates.push(parts.slice(-1).join(' '));

  for (const candidate of candidates) {
    const amount = parseQuantityExpression(candidate);
    if (amount != null) {
      return {
        amount,
        unit: null,
        explicitUnit: false,
        matchedText: candidate
      };
    }
  }

  return null;
}

function loadDefaults(rootDir) {
  return ds.readJsonRequired(path.join(rootDir, 'config', 'defaults.json'));
}

function loadMealTemplates(rootDir) {
  return ds.readJsonRequired(path.join(rootDir, 'config', 'meal_templates.json'));
}

function normalizeFoodName(value) {
  const stopWords = new Set([
    'kaç', 'kac', 'kalori', 'protein', 'karbonhidrat', 'yağ', 'yag',
    'var', 'kadar', 'besin', 'değeri', 'degeri'
  ]);
  return String(value == null ? '' : value)
    .toLocaleLowerCase('tr-TR')
    .replace(/[()"'`.,;:!?]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter(token => !stopWords.has(token))
    .join(' ')
    .trim();
}

function normalizeGramsByUnit(value) {
  const src = value && typeof value === 'object' ? value : {};
  const out = {};
  for (const [rawUnit, rawGrams] of Object.entries(src)) {
    const normalizedUnit = normalizePortionUnit(rawUnit);
    const grams = Number(rawGrams);
    if (!normalizedUnit || !Number.isFinite(grams) || grams <= 0) continue;
    out[normalizedUnit] = grams;
  }
  return out;
}

function buildTemplateReference(template) {
  const tpl = template && typeof template === 'object' ? template : {};
  const rawUnit = normalizeText(tpl.unit);
  const gramsByUnit = normalizeGramsByUnit(tpl.grams_by_unit);
  let baseUnit = normalizePortionUnit(rawUnit);
  let baseAmount = 1;
  let baseGrams = null;

  const massMatch = rawUnit.match(/^(\d+(?:[.,]\d+)?)\s*(?:gram|gr|g)$/i);
  if (massMatch) {
    baseUnit = 'g';
    baseAmount = parseNum(massMatch[1]);
    baseGrams = baseAmount;
  } else if (baseUnit === 'g') {
    baseGrams = 1;
  } else if (baseUnit === 'kg') {
    baseGrams = 1000;
  } else if (Number.isFinite(Number(tpl.grams_per_unit)) && Number(tpl.grams_per_unit) > 0) {
    baseGrams = Number(tpl.grams_per_unit);
  }

  if (baseGrams != null && baseUnit && !Object.prototype.hasOwnProperty.call(gramsByUnit, baseUnit)) {
    gramsByUnit[baseUnit] = baseGrams;
  }

  return {
    baseUnit: baseUnit || rawUnit || null,
    baseAmount,
    baseGrams,
    gramsByUnit
  };
}

function findFoodTemplate(rootDir, foodName) {
  const query = normalizeFoodName(foodName);
  if (!query) return null;

  const templates = loadMealTemplates(rootDir);
  for (const [key, template] of Object.entries(templates)) {
    const aliases = Array.isArray(template.aliases) && template.aliases.length ? template.aliases : [key];
    for (const alias of aliases) {
      const normalizedAlias = normalizeFoodName(alias);
      if (query === normalizedAlias || query.endsWith(normalizedAlias) || normalizedAlias.endsWith(query)) {
        return { key, template, alias };
      }
    }
  }

  return null;
}

function lookupFoodNutrition(rootDir, foodName) {
  const match = findFoodTemplate(rootDir, foodName);
  if (!match) return null;
  const template = match.template;
  const reference = buildTemplateReference(template);
  return {
    key: match.key,
    name: match.alias,
    unit: template.unit || null,
    kcalPerUnit: template.kcal_per_unit || 0,
    proteinG: template.protein_g || 0,
    carbsG: template.carbs_g || 0,
    fatG: template.fat_g || 0,
    gramsPerUnit: reference.baseGrams,
    gramsByUnit: reference.gramsByUnit
  };
}

function createPortionFromQuantity(quantity, unit, template, options) {
  const amount = Number(quantity);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const opts = options && typeof options === 'object' ? options : {};
  const reference = buildTemplateReference(template);
  let normalizedUnit = normalizePortionUnit(unit);
  let gramsEstimate = null;

  if (!normalizedUnit && !opts.explicitUnit) {
    if (reference.baseUnit && !isMassUnit(reference.baseUnit)) {
      normalizedUnit = reference.baseUnit;
    } else if (reference.baseGrams != null) {
      gramsEstimate = amount * reference.baseGrams;
    }
  }

  if (normalizedUnit === 'g') {
    gramsEstimate = amount;
  } else if (normalizedUnit === 'kg') {
    gramsEstimate = amount * 1000;
  } else if (normalizedUnit && Object.prototype.hasOwnProperty.call(reference.gramsByUnit, normalizedUnit)) {
    gramsEstimate = amount * reference.gramsByUnit[normalizedUnit];
  }

  return {
    amount,
    unit: normalizedUnit || null,
    gramsEstimate,
    explicitUnit: !!opts.explicitUnit,
    source: opts.source || 'quantity'
  };
}

function findPortionForFood(rootDir, rawText, foodName) {
  const match = findFoodTemplate(rootDir, foodName);
  if (!match) return null;

  const text = fold(rawText);
  const aliases = Array.isArray(match.template.aliases) && match.template.aliases.length
    ? match.template.aliases.slice()
    : [match.alias || foodName];
  aliases.sort((left, right) => right.length - left.length);

  for (const alias of aliases) {
    const aliasFolded = fold(alias);
    const re = new RegExp(`(^|\\s)${escapeRe(aliasFolded)}(\\s|$)`, 'gi');
    let found;
    while ((found = re.exec(text)) !== null) {
      const aliasStart = found.index + found[1].length;
      const before = text.slice(Math.max(0, aliasStart - 40), aliasStart);
      const portion = parseTrailingQuantity(before);
      if (!portion) continue;
      const normalized = createPortionFromQuantity(
        portion.amount,
        portion.unit,
        match.template,
        {
          explicitUnit: portion.explicitUnit,
          source: 'raw_text'
        }
      );
      if (normalized) {
        normalized.alias = alias;
        return normalized;
      }
    }
  }

  return null;
}

function scaleNutritionForPortion(template, portion) {
  if (!template || !portion) return null;
  const reference = buildTemplateReference(template);
  let factor = null;

  if (portion.gramsEstimate != null && reference.baseGrams != null) {
    factor = portion.gramsEstimate / reference.baseGrams;
  } else if (portion.unit && normalizePortionUnit(portion.unit) === reference.baseUnit) {
    factor = portion.amount / (reference.baseAmount || 1);
  }

  if (!Number.isFinite(factor) || factor <= 0) return null;

  return {
    kcal: Math.round((template.kcal_per_unit || 0) * factor),
    proteinG: round1((template.protein_g || 0) * factor),
    carbsG: round1((template.carbs_g || 0) * factor),
    fatG: round1((template.fat_g || 0) * factor),
    factor: round3(factor)
  };
}

function createDisplayQuantity(amount, unit) {
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) return null;
  const numeric = Number(amount);
  const normalizedUnit = normalizePortionUnit(unit) || unit || '';
  if (!normalizedUnit) return null;
  const compact = Number.isInteger(numeric) ? String(numeric) : String(round1(numeric)).replace('.', ',');
  if (normalizedUnit === 'kg') return `${compact} kg`;
  if (normalizedUnit === 'g') return `${compact} g`;
  return `${compact} ${normalizedUnit}`;
}

function summarizeMealItem(item) {
  if (!item || typeof item !== 'object') return '';
  const displayName = normalizeText(item.displayName);
  if (displayName) return displayName;
  const name = normalizeText(item.name);
  const quantityText = createDisplayQuantity(item.quantity, item.unit);
  if (quantityText && name) return `${quantityText} ${name}`;
  return name;
}

function isLargePortion(portion, expectedKcal) {
  if (!portion) return false;
  if (portion.gramsEstimate != null && portion.gramsEstimate >= 500) return true;
  if (Number.isFinite(expectedKcal) && expectedKcal >= 900) return true;
  if (!isMassUnit(portion.unit) && Number.isFinite(portion.amount) && portion.amount >= 4) return true;
  return false;
}

function shouldReplaceEstimates(existingItem, expected) {
  if (!expected) return false;
  if (existingItem == null || existingItem.estimatedCaloriesKcal == null) return true;
  const diff = Math.abs(Number(existingItem.estimatedCaloriesKcal) - expected.kcal);
  if (!Number.isFinite(diff)) return true;
  const baseline = Math.max(1, expected.kcal);
  return diff >= 60 || diff / baseline >= 0.2;
}

function reconcileMealItemEstimate(rootDir, rawText, item) {
  const normalizedItem = item && typeof item === 'object' ? cloneJson(item) : {};
  const match = rootDir ? findFoodTemplate(rootDir, normalizedItem.name) : null;
  if (!match) {
    return {
      item: normalizedItem,
      corrected: false,
      portion: null,
      largePortion: false,
      warnings: []
    };
  }

  let portion = null;
  if (rawText) {
    portion = findPortionForFood(rootDir, rawText, normalizedItem.name);
  }
  if (!portion) {
    portion = createPortionFromQuantity(normalizedItem.quantity, normalizedItem.unit, match.template, {
      explicitUnit: !!normalizePortionUnit(normalizedItem.unit),
      source: 'item_fields'
    });
  }
  if (!portion) {
    return {
      item: normalizedItem,
      corrected: false,
      portion: null,
      largePortion: false,
      warnings: []
    };
  }

  const expected = scaleNutritionForPortion(match.template, portion);
  const displayQuantity = createDisplayQuantity(portion.amount, portion.unit || normalizedItem.unit);
  const corrected = Object.assign({}, normalizedItem, {
    quantity: portion.amount,
    unit: portion.unit || normalizedItem.unit || null,
    gramsEstimate: portion.gramsEstimate == null ? null : Math.round(portion.gramsEstimate),
    quantitySource: portion.source,
    quantityConfidence: portion.explicitUnit || portion.source === 'raw_text' ? 'high' : 'medium',
    displayQuantity,
    displayName: displayQuantity ? `${displayQuantity} ${normalizeText(normalizedItem.name)}` : normalizeText(normalizedItem.name)
  });

  const warnings = [];
  let correctedEstimate = false;
  if (expected && shouldReplaceEstimates(normalizedItem, expected)) {
    corrected.estimatedCaloriesKcal = expected.kcal;
    corrected.estimatedProteinG = expected.proteinG;
    corrected.estimatedCarbsG = expected.carbsG;
    corrected.estimatedFatG = expected.fatG;
    correctedEstimate = true;
    warnings.push('meal_quantity_guard_corrected');
  }

  return {
    item: corrected,
    corrected: correctedEstimate,
    portion,
    largePortion: isLargePortion(portion, expected && expected.kcal),
    warnings
  };
}

function aggregateMacros(items) {
  let kcal = 0;
  let p = 0;
  let c = 0;
  let f = 0;
  for (const it of items || []) {
    kcal += (it.kcal || 0);
    p += (it.protein_g || it.proteinG || 0);
    c += (it.carbs_g || it.carbsG || 0);
    f += (it.fat_g || it.fatG || 0);
  }
  return {
    totalKcal: Math.round(kcal),
    totalProteinG: Math.round(p * 10) / 10,
    totalCarbsG: Math.round(c * 10) / 10,
    totalFatG: Math.round(f * 10) / 10
  };
}

function hasReliablePositiveCalorieEstimate(estimate) {
  const src = estimate && typeof estimate === 'object' ? estimate : {};
  if (hasPositiveNumber(src.totalKcal)) return true;
  if (hasPositiveNumber(src.caloriesMin) || hasPositiveNumber(src.caloriesMax)) return true;

  if (Array.isArray(src.items)) {
    for (const item of src.items) {
      if (!item || typeof item !== 'object') continue;
      if (hasPositiveNumber(item.estimatedCaloriesKcal)
          || hasPositiveNumber(item.totalKcal)
          || hasPositiveNumber(item.kcal)
          || hasPositiveNumber(item.calories)
          || hasPositiveNumber(item.caloriesMin)
          || hasPositiveNumber(item.caloriesMax)) {
        return true;
      }
    }
  }

  if (Array.isArray(src.itemCalorieBreakdown)) {
    for (const item of src.itemCalorieBreakdown) {
      if (!item || typeof item !== 'object') continue;
      if (hasPositiveNumber(item.caloriesMin)
          || hasPositiveNumber(item.caloriesMax)
          || hasPositiveNumber(item.kcal)
          || hasPositiveNumber(item.calories)) {
        return true;
      }
    }
  }

  return false;
}

function estimateActivityKcal(steps, walkingMinutes, cfg) {
  const kcalPerStep = (cfg && cfg.activity && cfg.activity.kcalPerStep) || 0.04;
  const kcalPerMin = (cfg && cfg.activity && cfg.activity.kcalPerWalkingMinute) || 4;
  const total = (steps || 0) * kcalPerStep + (walkingMinutes || 0) * kcalPerMin;
  return Math.round(total);
}

module.exports = {
  loadDefaults,
  loadMealTemplates,
  normalizeFoodName,
  normalizePortionUnit,
  buildTemplateReference,
  parseTrailingQuantity,
  findFoodTemplate,
  lookupFoodNutrition,
  createPortionFromQuantity,
  findPortionForFood,
  scaleNutritionForPortion,
  createDisplayQuantity,
  summarizeMealItem,
  reconcileMealItemEstimate,
  aggregateMacros,
  hasReliablePositiveCalorieEstimate,
  estimateActivityKcal
};
