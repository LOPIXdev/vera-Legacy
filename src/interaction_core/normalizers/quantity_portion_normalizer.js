'use strict';

const SEMANTIC_CLASSES = Object.freeze([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity',
  'ambiguous_quantity',
  'non_answer',
  'correction',
  'cancel',
  'confirm'
]);

const NUMBER_WORDS = Object.freeze({
  bir: 1,
  iki: 2,
  uc: 3,
  dort: 4,
  bes: 5,
  alti: 6,
  yedi: 7,
  sekiz: 8,
  dokuz: 9,
  on: 10
});

const PORTION_UNITS = ['porsiyon', 'kase', 'tabak', 'dilim', 'bardak'];
const COUNT_UNITS = ['adet', 'tane', 'parca'];
const GRAM_UNITS = ['gr', 'gram', 'g', 'kg', 'kilogram'];
const APPROXIMATE_MARKERS = /(yaklasik|civari|asagi yukari|ortalama)/;
const CORRECTION_MARKER_RE = /(duzelt|yanlis|aslinda|degil)/;
const QUANTITY_CONTEXT_TOKENS = new Set([
  'kac',
  'miktar',
  'adet',
  'tane',
  'gram',
  'gr',
  'porsiyon',
  'kase',
  'tabak',
  'bardak',
  'dilim',
  'ml'
]);
const NEGATED_DECLARATION_TOKENS = new Set([
  'soylemedim',
  'belirtmedim',
  'demedim',
  'vermedim',
  'yazmadim',
  'girmedim'
]);
const NUMBER_LIKE_TOKENS = new Set([
  ...Object.keys(NUMBER_WORDS),
  'yarim',
  'ceyrek',
  '1/2',
  '1/4'
]);
const EXPLICIT_QUANTITY_CLASSES = new Set([
  'count_quantity',
  'gram_quantity',
  'portion_quantity',
  'approximate_quantity',
  'fraction_quantity'
]);
const STANDALONE_EXPLICIT_QUANTITY_RE = new RegExp(
  `^(?:(?:yaklasik|civari|asagi yukari|ortalama)\\s+)?(?:\\d+(?:[.,]\\d+)?|${Object.keys(NUMBER_WORDS).join('|')}|yarim|ceyrek|1\\/2|1\\/4)\\s*(?:${[
    ...COUNT_UNITS,
    ...GRAM_UNITS,
    ...PORTION_UNITS,
    'ml'
  ].join('|')})$`
);

function foldText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0131\u0130]/g, 'i')
    .replace(/[\u015f]/g, 's')
    .replace(/[\u011f]/g, 'g')
    .replace(/[\u00fc]/g, 'u')
    .replace(/[\u00f6]/g, 'o')
    .replace(/[\u00e7]/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

function createResult(fields) {
  return Object.assign({
    semanticClass: 'non_answer',
    normalizedValue: null,
    normalizedUnit: null,
    displayText: null,
    confidence: 0.25,
    requiresFollowup: false,
    followupReason: null,
    isLifecycleCommand: false,
    normalizedText: ''
  }, fields || {});
}

function parseNumberToken(token) {
  if (!token) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(token)) {
    return Number(token.replace(',', '.'));
  }
  return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, token) ? NUMBER_WORDS[token] : null;
}

function buildDisplayText(value, unit) {
  if (value == null && !unit) return null;
  if (value == null) return String(unit);
  if (!unit) return String(value);
  return `${value} ${unit}`;
}

function tokenizeNormalizedText(normalizedText) {
  return normalizedText ? normalizedText.split(/\s+/).filter(Boolean) : [];
}

function countQuantityAnchors(tokens) {
  return tokens.reduce((total, token) => {
    if (!token) return total;
    if (/^\d+(?:[.,]\d+)?$/.test(token)) return total + 1;
    if (NUMBER_LIKE_TOKENS.has(token)) return total + 1;
    return total;
  }, 0);
}

function hasQuantityAssumptionObjection(tokens) {
  const hasQuantityContext = tokens.some(token => QUANTITY_CONTEXT_TOKENS.has(token));
  const hasNegatedDeclaration = tokens.some(token => NEGATED_DECLARATION_TOKENS.has(token));
  return hasQuantityContext && hasNegatedDeclaration;
}

function classifyConfirmCancelCommand(normalizedText) {
  if (/^(evet|kaydet|onayla|tamam)$/.test(normalizedText)) {
    return createResult({
      semanticClass: 'confirm',
      confidence: 0.95,
      isLifecycleCommand: true,
      normalizedText
    });
  }
  if (/^(iptal|vazgec|dur)$/.test(normalizedText)) {
    return createResult({
      semanticClass: 'cancel',
      confidence: 0.95,
      isLifecycleCommand: true,
      normalizedText
    });
  }
  return null;
}

function classifyCorrectionLifecycleCommand(normalizedText) {
  const tokens = tokenizeNormalizedText(normalizedText);
  if (hasQuantityAssumptionObjection(tokens)) {
    return createResult({
      semanticClass: 'correction',
      confidence: 0.92,
      isLifecycleCommand: true,
      normalizedText
    });
  }
  if (/(duzelt|yanlis|aslinda|degil)/.test(normalizedText)) {
    return createResult({
      semanticClass: 'correction',
      confidence: 0.9,
      isLifecycleCommand: true,
      normalizedText
    });
  }
  return null;
}

function classifyCorrectionWithSingleExplicitQuantity(normalizedText, approximate) {
  const tokens = tokenizeNormalizedText(normalizedText);
  if (!CORRECTION_MARKER_RE.test(normalizedText)) return null;
  if (countQuantityAnchors(tokens) !== 1) return null;
  const classifiers = [
    classifyFraction,
    classifyGram,
    classifyCount,
    classifyPortion
  ];
  for (const classifier of classifiers) {
    const result = classifier(normalizedText, approximate);
    if (result) return result;
  }
  return null;
}

function classifyFraction(normalizedText) {
  const match = normalizedText.match(/\b(yarim|ceyrek|1\/2|1\/4)(?:\s+(porsiyon|kase|tabak|dilim|bardak))?\b/);
  if (!match) return null;
  const fractionValue = match[1] === 'ceyrek' || match[1] === '1/4' ? 0.25 : 0.5;
  const unit = match[2] || null;
  return createResult({
    semanticClass: 'fraction_quantity',
    normalizedValue: fractionValue,
    normalizedUnit: unit,
    displayText: buildDisplayText(fractionValue, unit),
    confidence: 0.86,
    requiresFollowup: !unit,
    followupReason: unit ? null : 'portion_detail_missing',
    normalizedText
  });
}

function classifyGram(normalizedText, approximate) {
  const match = normalizedText.match(/\b(\d+(?:[.,]\d+)?)\s*(gr|gram|g|kg|kilogram)\b/);
  if (!match) return null;
  const rawValue = Number(match[1].replace(',', '.'));
  const unit = match[2] === 'kg' || match[2] === 'kilogram' ? 'gram' : 'gram';
  const normalizedValue = unit === 'gram' && (match[2] === 'kg' || match[2] === 'kilogram')
    ? rawValue * 1000
    : rawValue;
  return createResult({
    semanticClass: approximate ? 'approximate_quantity' : 'gram_quantity',
    normalizedValue,
    normalizedUnit: unit,
    displayText: buildDisplayText(normalizedValue, unit),
    confidence: approximate ? 0.84 : 0.96,
    requiresFollowup: false,
    followupReason: null,
    normalizedText
  });
}

function classifyCount(normalizedText, approximate) {
  const countPattern = new RegExp(`\\b(\\d+|${Object.keys(NUMBER_WORDS).join('|')})\\s*(${COUNT_UNITS.join('|')})\\b`);
  const match = normalizedText.match(countPattern);
  if (!match) return null;
  const normalizedValue = parseNumberToken(match[1]);
  if (!Number.isFinite(normalizedValue)) return null;
  return createResult({
    semanticClass: approximate ? 'approximate_quantity' : 'count_quantity',
    normalizedValue,
    normalizedUnit: 'adet',
    displayText: buildDisplayText(normalizedValue, 'adet'),
    confidence: approximate ? 0.82 : 0.94,
    requiresFollowup: false,
    followupReason: null,
    normalizedText
  });
}

function classifyPortion(normalizedText, approximate) {
  const portionPattern = new RegExp(`\\b(?:(\\d+|${Object.keys(NUMBER_WORDS).join('|')}|yarim|ceyrek|1\\/2|1\\/4)\\s+)?(${PORTION_UNITS.join('|')})\\b`);
  const match = normalizedText.match(portionPattern);
  if (!match) return null;
  let normalizedValue = 1;
  if (match[1]) {
    if (match[1] === 'yarim' || match[1] === '1/2') normalizedValue = 0.5;
    else if (match[1] === 'ceyrek' || match[1] === '1/4') normalizedValue = 0.25;
    else normalizedValue = parseNumberToken(match[1]);
  }
  return createResult({
    semanticClass: approximate ? 'approximate_quantity' : 'portion_quantity',
    normalizedValue: Number.isFinite(normalizedValue) ? normalizedValue : 1,
    normalizedUnit: match[2],
    displayText: buildDisplayText(Number.isFinite(normalizedValue) ? normalizedValue : 1, match[2]),
    confidence: approximate ? 0.8 : 0.88,
    requiresFollowup: false,
    followupReason: null,
    normalizedText
  });
}

function classifyAmbiguous(normalizedText, approximate) {
  if (/^(biraz|az|cok az|bir miktar)$/.test(normalizedText)) {
    return createResult({
      semanticClass: 'ambiguous_quantity',
      confidence: 0.74,
      requiresFollowup: true,
      followupReason: 'quantity_ambiguous',
      normalizedText
    });
  }

  if (/^\d+$/.test(normalizedText)) {
    return createResult({
      semanticClass: 'ambiguous_quantity',
      normalizedValue: Number(normalizedText),
      displayText: normalizedText,
      confidence: 0.72,
      requiresFollowup: true,
      followupReason: 'portion_detail_missing',
      normalizedText
    });
  }

  if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, normalizedText)) {
    return createResult({
      semanticClass: 'ambiguous_quantity',
      normalizedValue: NUMBER_WORDS[normalizedText],
      displayText: String(NUMBER_WORDS[normalizedText]),
      confidence: 0.7,
      requiresFollowup: true,
      followupReason: 'portion_detail_missing',
      normalizedText
    });
  }

  if (approximate) {
    return createResult({
      semanticClass: 'approximate_quantity',
      confidence: 0.68,
      requiresFollowup: true,
      followupReason: 'quantity_ambiguous',
      normalizedText
    });
  }

  return null;
}

function classifyQuantityPortion(input) {
  const normalizedText = foldText(input);
  if (!normalizedText) {
    return createResult({
      semanticClass: 'non_answer',
      confidence: 0.2,
      normalizedText
    });
  }

  const lifecycleCommand = classifyConfirmCancelCommand(normalizedText);
  if (lifecycleCommand) return lifecycleCommand;

  const approximate = APPROXIMATE_MARKERS.test(normalizedText);
  const correctedExplicitQuantity = classifyCorrectionWithSingleExplicitQuantity(normalizedText, approximate);
  if (correctedExplicitQuantity) return correctedExplicitQuantity;
  const classifiers = [
    classifyFraction,
    classifyGram,
    classifyCount,
    classifyPortion
  ];

  for (const classifier of classifiers) {
    const result = classifier(normalizedText, approximate);
    if (result) return result;
  }

  const ambiguous = classifyAmbiguous(normalizedText, approximate);
  if (ambiguous) return ambiguous;

  const correctionCommand = classifyCorrectionLifecycleCommand(normalizedText);
  if (correctionCommand) return correctionCommand;

  return createResult({
    semanticClass: 'non_answer',
    confidence: 0.25,
    normalizedText
  });
}

function normalizeQuantityPortionAnswer(input) {
  return classifyQuantityPortion(input);
}

function stripLeadingQuantityPhrase(input) {
  const text = String(input == null ? '' : input).trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const tokens = text.split(' ').filter(Boolean);
  if (tokens.length < 2) return text;

  const maxPrefixTokens = Math.min(tokens.length - 1, 6);
  let bestMatchLength = null;
  for (let end = 1; end <= maxPrefixTokens; end += 1) {
    const prefix = tokens.slice(0, end).join(' ');
    const classified = classifyQuantityPortion(prefix);
    if (!EXPLICIT_QUANTITY_CLASSES.has(classified.semanticClass)) continue;
    if (!classified.normalizedUnit) continue;
    if (!STANDALONE_EXPLICIT_QUANTITY_RE.test(foldText(prefix))) continue;
    if (!tokens.slice(end).length) continue;
    bestMatchLength = end;
  }

  if (bestMatchLength == null) return text;
  return tokens.slice(bestMatchLength).join(' ');
}

module.exports = {
  SEMANTIC_CLASSES,
  foldText,
  classifyQuantityPortion,
  normalizeQuantityPortionAnswer,
  stripLeadingQuantityPhrase
};
