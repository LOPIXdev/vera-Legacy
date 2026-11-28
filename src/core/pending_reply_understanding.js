'use strict';

const RESPONSE_CLASSES = Object.freeze({
  CONFIRM: 'confirm',
  DECLINE_CANCEL: 'decline_cancel',
  CORRECTION_OR_DISAGREEMENT: 'correction_or_disagreement',
  RETRY_REQUEST: 'retry_request',
  UNCLEAR: 'unclear',
  UNRELATED: 'unrelated',
  STRONG_GLOBAL_OPTOUT: 'strong_global_optout'
});

const CONFIRM_EXACT = new Set([
  'evet',
  'evet kaydet',
  'kaydet',
  'tamam',
  'tamam kaydet',
  'onayla',
  'onayliyorum',
  'onaylıyorum',
  'dogru',
  'doğru'
]);

const DIRECT_CANCEL_EXACT = new Set([
  'hayir',
  'hayır',
  'iptal',
  'iptal et',
  'kaydetme',
  'silme',
  'vazgec',
  'vazgeç',
  'olmasin',
  'olmasın',
  'gerek yok'
]);

const UNCLEAR_EXACT = new Set([
  '?',
  'ne',
  'nasil',
  'nasıl',
  'anlamadim',
  'anlamadım',
  'emin degilim',
  'emin değilim',
  'bilmiyorum',
  'hmm'
]);

function normalize(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalize(value).toLocaleLowerCase('tr-TR');
}

function compact(value) {
  return fold(value)
    .replace(/[^a-z0-9çğıöşü\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  const text = compact(value);
  return text ? text.split(' ') : [];
}

function includesPhrase(text, phrases) {
  return phrases.some(phrase => text === phrase || text.includes(phrase));
}

function includesAllTokens(tokens, required) {
  return required.every(token => tokens.includes(token));
}

const QUANTITY_CONTEXT_TOKENS = new Set([
  'kac',
  'kaç',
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
  'söylemedim',
  'belirtmedim',
  'demedim',
  'vermedim',
  'yazmadim',
  'yazmadım',
  'girmedim'
]);

function isStrongGlobalOptOut(text, tokens) {
  if (!text) return false;
  if (text === 'dur' || text === 'stop') return true;
  if (includesAllTokens(tokens, ['mesaj', 'istemiyorum'])) return true;
  return false;
}

function detectCorrectionKind(text, tokens) {
  if (!text) return false;
  if (/\b\d{2,4}\s+de(?:g|ğ)il\s+\d{2,4}\s+kalori\s+olsun$/.test(text)) {
    return null;
  }
  if (/\b[a-z0-9çğıöşü]+\s+de(?:g|ğ)il\s+[a-z0-9çğıöşü]+\s+yaz$/.test(text)) {
    return null;
  }
  const hasQuantityContext = tokens.some(token => QUANTITY_CONTEXT_TOKENS.has(token));
  const hasNegatedDeclaration = tokens.some(token => NEGATED_DECLARATION_TOKENS.has(token));
  if (hasQuantityContext && hasNegatedDeclaration) {
    return 'quantity_assumption';
  }
  if (includesPhrase(text, [
    'yanlis bildin',
    'yanlış bildin',
    'yanlis anlamissin',
    'yanlış anlamışsın',
    'dogru degil',
    'doğru değil',
    'oyle degil',
    'öyle değil',
    'bu nasil tahmin',
    'bu nasıl tahmin',
    'alakasi yok',
    'alakası yok'
  ])) {
    return 'generic';
  }

  if (tokens.includes('yanlis') || tokens.includes('yanlış')) return 'generic';
  if (tokens.includes('aslinda') || tokens.includes('aslında')) return 'generic';
  if (tokens.includes('degil') || tokens.includes('değil')) return 'generic';
  if ((tokens.includes('degil') || tokens.includes('değil'))
    && (tokens.includes('bu')
      || tokens.includes('boyle')
      || tokens.includes('böyle')
      || tokens.includes('oyle')
      || tokens.includes('öyle')
      || tokens.includes('dogru')
      || tokens.includes('doğru')
      || tokens.includes('tahmin')
      || tokens.includes('resim'))) {
    return 'generic';
  }
  if ((tokens.includes('olmadi') || tokens.includes('olmadı'))
    && (tokens.includes('bu') || tokens.includes('tahmin') || tokens.includes('resim'))) {
    return 'generic';
  }
  return null;
}

function isRetryRequest(text, tokens) {
  if (!text) return false;
  if (includesPhrase(text, [
    'tekrar bak',
    'yeniden bak',
    'bir daha bak',
    'tekrar dene',
    'yeniden dene',
    'tekrar kontrol et',
    'yeniden kontrol et'
  ])) {
    return true;
  }

  const hasAgain = tokens.includes('tekrar') || tokens.includes('yeniden');
  const hasReview = tokens.includes('bak') || tokens.includes('dene') || tokens.includes('kontrol') || tokens.includes('incele');
  return hasAgain && hasReview;
}

function isConfirm(text, tokens) {
  if (!text) return false;
  if (CONFIRM_EXACT.has(text)) return true;
  if (tokens.includes('evet')) return true;
  if (tokens.includes('kaydet') && (tokens.includes('tamam') || tokens.includes('evet') || tokens.includes('onayla'))) {
    return true;
  }
  return false;
}

function isDeclineCancel(text, tokens) {
  if (!text) return false;
  if (DIRECT_CANCEL_EXACT.has(text)) return true;
  if (tokens.includes('kaydetme') || tokens.includes('vazgec') || tokens.includes('vazgeç')) return true;
  if (tokens.includes('hayir') || tokens.includes('hayır')) return true;
  if (tokens.includes('iptal')) return true;
  if ((tokens.includes('istemiyorum') || tokens.includes('olmasin') || tokens.includes('olmasın')) && tokens.includes('kaydet')) {
    return true;
  }
  return false;
}

function isUnclear(text, rawText) {
  if (!text) return false;
  if (UNCLEAR_EXACT.has(text)) return true;
  return false;
}

function classifyPendingReply(rawText) {
  const text = compact(rawText);
  const tokens = tokenize(rawText);
  const correctionKind = detectCorrectionKind(text, tokens);

  if (isStrongGlobalOptOut(text, tokens)) {
    return { responseClass: RESPONSE_CLASSES.STRONG_GLOBAL_OPTOUT, normalizedText: text };
  }
  if (correctionKind) {
    return {
      responseClass: RESPONSE_CLASSES.CORRECTION_OR_DISAGREEMENT,
      normalizedText: text,
      correctionKind
    };
  }
  if (isRetryRequest(text, tokens)) {
    return { responseClass: RESPONSE_CLASSES.RETRY_REQUEST, normalizedText: text };
  }
  if (isConfirm(text, tokens)) {
    return { responseClass: RESPONSE_CLASSES.CONFIRM, normalizedText: text };
  }
  if (isDeclineCancel(text, tokens)) {
    return { responseClass: RESPONSE_CLASSES.DECLINE_CANCEL, normalizedText: text };
  }
  if (isUnclear(text, rawText)) {
    return { responseClass: RESPONSE_CLASSES.UNCLEAR, normalizedText: text };
  }
  return { responseClass: RESPONSE_CLASSES.UNRELATED, normalizedText: text };
}

module.exports = {
  RESPONSE_CLASSES,
  classifyPendingReply
};
