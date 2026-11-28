'use strict';

// Deterministic mock meal parser. Uses config/meal_templates.json + alias map.
// Future Gemini 2.5 Flash semantic parser will replace this; the interface
// (.parse(text) -> { matched, items, totals, confidence, uncertain, ... })
// will stay stable.

const path = require('path');
const ds = require('../core/datastore');
const nutrition = require('../modules/nutrition');

const MEAL_TYPE_KEYWORDS = [
  { type: 'breakfast', words: ['sabah', 'kahvalti', 'kahvaltı'] },
  { type: 'lunch', words: ['ogle', 'öğle', 'oglen', 'öğlen'] },
  { type: 'dinner', words: ['aksam', 'akşam'] },
  { type: 'snack', words: ['ara ogun', 'ara öğün', 'atistirma', 'atıştırma'] }
];

function fold(s) {
  return String(s == null ? '' : s).toLocaleLowerCase('tr-TR');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function aliasBoundaryRe(alias) {
  return new RegExp(`(^|[\\s()"'\\\`.,;:!?-])${escapeRe(alias)}(?=$|[\\s()"'\\\`.,;:!?-])`, 'gi');
}

function detectMealType(textFolded) {
  for (const m of MEAL_TYPE_KEYWORDS) {
    for (const w of m.words) {
      const re = new RegExp(`(^|\\s)${escapeRe(w)}(\\s|$)`);
      if (re.test(textFolded)) return m.type;
    }
  }
  return null;
}

function loadTemplates(rootDir) {
  return ds.readJsonRequired(path.join(rootDir, 'config', 'meal_templates.json'));
}

function buildAliasList(templates) {
  const list = [];
  for (const key of Object.keys(templates)) {
    const t = templates[key];
    const aliases = (t.aliases && t.aliases.length ? t.aliases : [key]).slice();
    for (const alias of aliases) {
      list.push({ key, alias });
    }
  }
  list.sort((left, right) => {
    const byAliasLength = right.alias.length - left.alias.length;
    if (byAliasLength !== 0) return byAliasLength;
    return left.key.localeCompare(right.key, 'tr-TR');
  });
  return list;
}

function parseQuantityBeforeAlias(beforeText) {
  const parsed = nutrition.parseTrailingQuantity(beforeText);
  if (!parsed) return { qty: 1, unit: null, hasQty: false, explicitUnit: false };
  return {
    qty: parsed.amount,
    unit: parsed.unit,
    hasQty: true,
    explicitUnit: parsed.explicitUnit
  };
}

// MOCK_BOUNDARY: alias/template parsing is a mock compatibility boundary.
// It is not production semantic truth, must not grow into a food/phrase
// authority, and must not be used to solve real understanding bugs outside the
// central semantic owner schema.
function parseWith(rootDir, text) {
  if (!rootDir) throw new Error('mock_meal_parser: rootDir required');
  const templates = loadTemplates(rootDir);
  const aliasList = buildAliasList(templates);
  const folded = fold(text);
  let cursor = folded;
  const matches = [];

  for (const { key, alias } of aliasList) {
    const re = aliasBoundaryRe(alias);
    let m;
    while ((m = re.exec(cursor)) !== null) {
      const aliasStart = m.index + m[1].length;
      const before = cursor.slice(Math.max(0, aliasStart - 24), aliasStart);
      const quantity = parseQuantityBeforeAlias(before);
      matches.push({
        key,
        alias,
        index: aliasStart,
        qty: quantity.qty,
        unit: quantity.unit,
        hasQty: quantity.hasQty,
        explicitUnit: quantity.explicitUnit
      });
      const aliasEnd = aliasStart + alias.length;
      cursor = cursor.slice(0, aliasStart) + '#'.repeat(alias.length) + cursor.slice(aliasEnd);
      re.lastIndex = aliasEnd;
    }
  }

  if (!matches.length) {
    return { matched: false };
  }

  const items = matches.map(mm => {
    const t = templates[mm.key];
    const aliasUnit = nutrition.normalizePortionUnit(String(mm.alias || '').split(/\s+/)[0]);
    const inferredUnit = mm.unit || aliasUnit || null;
    const portion = nutrition.createPortionFromQuantity(mm.qty, inferredUnit, t, {
      explicitUnit: mm.explicitUnit,
      source: 'mock_parser'
    });
    const scaled = nutrition.scaleNutritionForPortion(t, portion);
    return {
      key: mm.key,
      name: (t.aliases && t.aliases[0]) || mm.alias || mm.key,
      matchedAlias: mm.alias,
      qty: mm.qty,
      unit: mm.hasQty ? ((portion && portion.unit) || inferredUnit || t.unit) : null,
      gramsEstimate: portion && portion.gramsEstimate != null ? Math.round(portion.gramsEstimate) : null,
      hasQty: mm.hasQty,
      kcal: scaled ? scaled.kcal : (t.kcal_per_unit || 0) * mm.qty,
      protein_g: scaled ? scaled.proteinG : (t.protein_g || 0) * mm.qty,
      carbs_g: scaled ? scaled.carbsG : (t.carbs_g || 0) * mm.qty,
      fat_g: scaled ? scaled.fatG : (t.fat_g || 0) * mm.qty
    };
  });

  let kcal = 0, p = 0, c = 0, f = 0;
  for (const it of items) { kcal += it.kcal; p += it.protein_g; c += it.carbs_g; f += it.fat_g; }
  const allHaveQty = items.every(i => i.hasQty);
  const conf = allHaveQty ? 0.88 : 0.58;
  const uncertain = !allHaveQty;

  return {
    matched: true,
    rawText: text,
    mealType: detectMealType(folded),
    items,
    totalKcal: Math.round(kcal),
    totalProteinG: Math.round(p * 10) / 10,
    totalCarbsG: Math.round(c * 10) / 10,
    totalFatG: Math.round(f * 10) / 10,
    confidence: conf,
    uncertain,
    note: uncertain ? 'Porsiyon belirtilmedi, tahmin yaklasik.' : null
  };
}

function makeParser(rootDir) {
  return {
    parse: (text) => parseWith(rootDir, text)
  };
}

module.exports = { parseWith, makeParser, loadTemplates, detectMealType };
