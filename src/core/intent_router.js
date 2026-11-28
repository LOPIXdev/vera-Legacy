'use strict';

// Deterministic intent router for VERA V0.1.
//
// Precedence (must stay stable, also documented in README.md):
//   1. opt-out reserved words
//   2. invite code (VERA-XXXX-XXXX)
//   3. sleep start/end
//   4. weight
//   5. activity
//   6. report (daily)
//   7. weekly report
//   8. cheat / recovery
//   9. recommendation
//   10. onboarding / profile help
//   11. confirm_pending (only when active pending action exists for user)
//   12. cancel_pending (only when active pending action exists for user)
//   13. semantic parser stub (meal/profile/general semantic layer)
//   14. fallback
//   (image messageType is routed to photo_meal_estimate in message_processor)
//
// The router has no side effects. It returns a structured intent object that
// message_processor uses to dispatch to the right module.

const RESERVED_OPTOUT = [
  'DUR',
  'IPTAL',
  'İPTAL',
  'MESAJ ISTEMIYORUM',
  'MESAJ İSTEMİYORUM'
];

function normalize(s) {
  return String(s == null ? '' : s).trim();
}

function fold(s) {
  return normalize(s).toLocaleLowerCase('tr-TR');
}

function parseNum(s) {
  return Number(String(s).replace(',', '.'));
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

  let total = 0;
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
  total += current;
  return total > 0 ? total : null;
}

function isOptOut(text) {
  if (!text) return false;
  const upper = normalize(text).toLocaleUpperCase('tr-TR');
  return RESERVED_OPTOUT.indexOf(upper) !== -1;
}

function detectInviteCode(text) {
  const m = normalize(text).match(/^VERA-[A-Z0-9]{4,}-[A-Z0-9]{4,}$/i);
  return m ? m[0].toUpperCase() : null;
}

function detectSleep(text) {
  const t = fold(text);
  if (/^uyudum$|^uyuyorum$/.test(t)) return { intent: 'sleep_start', entities: {} };
  if (/^uyandım$|^uyandim$/.test(t)) return { intent: 'sleep_end', entities: {} };
  return null;
}

function detectWeight(text) {
  const t = fold(text);
  let m;
  if ((m = t.match(/^kilo\s+(\d{2,3}(?:[.,]\d{1,2})?)\b/))) {
    return { intent: 'weight_log', entities: { weightKg: parseNum(m[1]) } };
  }
  if ((m = t.match(/^(?:tartı|tarti)\s+(\d{2,3}(?:[.,]\d{1,2})?)\b/))) {
    return { intent: 'weight_log', entities: { weightKg: parseNum(m[1]) } };
  }
  if ((m = t.match(/(?:^|\s)(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:çıktım|çiktim|ciktim|cıktım)\b/))) {
    return { intent: 'weight_log', entities: { weightKg: parseNum(m[1]) } };
  }
  if ((m = t.match(/^(?:kilom|kilo|tartı|tarti)\s+([a-zçğıöşü\s-]+)$/i))) {
    const parsed = parseTurkishNumberWords(m[1]);
    if (parsed != null) {
      return { intent: 'weight_log', entities: { weightKg: parsed } };
    }
  }
  return null;
}

function detectActivity(text) {
  const t = fold(text);
  let m;
  const ent = {};
  if ((m = t.match(/(\d{2,6})\s*(?:adım|adim)\b/))) {
    ent.steps = parseInt(m[1], 10);
  }
  if ((m = t.match(/(\d{1,3})\s*(?:dk|dakika)\s+(?:yür|yur)/))) {
    ent.walkingMinutes = parseInt(m[1], 10);
  }
  if (ent.steps != null || ent.walkingMinutes != null) {
    return { intent: 'activity_log', entities: ent };
  }
  return null;
}

function detectDailyReport(text) {
  const t = fold(text);
  if (/^rapor$/.test(t)) return { intent: 'report', entities: {} };
  if (/^rapor\s+ver(?:ir\s+misin)?$/.test(t)) return { intent: 'report', entities: {} };
  if (/^(günlük|gunluk)\s+rapor$/.test(t)) return { intent: 'report', entities: {} };
  if (/^(bugünkü|bugunku)\s+rapor$/.test(t)) return { intent: 'report', entities: {} };
  if (/(bugünkü|bugunku)\s+durumum\s+ne\??$/.test(t)) return { intent: 'report', entities: {} };
  return null;
}

function detectWeeklyReport(text) {
  const t = fold(text);
  if (/^(haftalık|haftalik)\s+rapor$/.test(t)) return { intent: 'weekly_report', entities: {} };
  return null;
}

function detectCheatRecovery(text) {
  const t = fold(text);
  if (/(kaçırdım|kacirdim|kaçamak|kacamak|diyeti\s+bozdum|cok\s+kaçirdim|çok\s+kaçırdım)/.test(t)) {
    return { intent: 'cheat_recovery', entities: {} };
  }
  return null;
}

function detectRecommendation(text) {
  const t = fold(text);
  let m;
  if ((m = t.match(/(\d{2,4})\s*kalorilik\s+yemek\s+(?:öner|oner)/))) {
    return { intent: 'recommendation', entities: { targetKcal: parseInt(m[1], 10) } };
  }
  if (/proteinli\s+hafif\s+yemek\s+(?:öner|oner)/.test(t)) {
    return { intent: 'recommendation', entities: { highProtein: true, light: true } };
  }
  if (/(akşam|aksam|öğlen|oglen|sabah)\s+ne\s+yesem\??$/.test(t) || /(ne\s+yemeliyim)\??$/.test(t)) {
    return { intent: 'recommendation', entities: {} };
  }
  return null;
}

function detectOnboardingHelp(text) {
  const t = fold(text);
  if (/^(kurulum|profil|baslangic\s+bilgileri|başlangıç\s+bilgileri)$/.test(t)) {
    return { intent: 'onboarding_help', entities: {} };
  }
  return null;
}

// Confirm phrases for pending action confirmation.
const CONFIRM_PHRASES = [
  'evet', 'evet kaydet', 'kaydet', 'tamam kaydet',
  'onayliyorum', 'onaylıyorum', 'onayla', 'tamam', 'dogru', 'doğru'
];

// Cancel phrases for pending action cancellation.
const CANCEL_PHRASES = [
  'hayir', 'hayır', 'iptal', 'iptal et', 'kaydetme', 'silme', 'vazgec', 'vazgeç', 'yanlis', 'yanlış'
];

function detectConfirmPending(text) {
  const t = fold(text);
  if (CONFIRM_PHRASES.indexOf(t) !== -1) {
    return { intent: 'confirm_pending', entities: {} };
  }
  return null;
}

function detectCancelPending(text) {
  const t = fold(text);
  if (CANCEL_PHRASES.indexOf(t) !== -1) {
    return { intent: 'cancel_pending', entities: {} };
  }
  return null;
}

function route(text, ctx) {
  const safe = normalize(text);
  if (!safe) {
    return { intent: 'fallback', confidence: 0, entities: {} };
  }

  if (isOptOut(safe)) {
    return { intent: 'optout', confidence: 1.0, entities: {} };
  }

  const code = detectInviteCode(safe);
  if (code) {
    return { intent: 'invite_code', confidence: 1.0, entities: { code } };
  }

  let m;
  if ((m = detectSleep(safe))) return Object.assign({ confidence: 0.95 }, m);
  if ((m = detectWeight(safe))) return Object.assign({ confidence: 0.9 }, m);
  if ((m = detectActivity(safe))) return Object.assign({ confidence: 0.9 }, m);
  if ((m = detectDailyReport(safe))) return Object.assign({ confidence: 0.95 }, m);
  if ((m = detectWeeklyReport(safe))) return Object.assign({ confidence: 0.95 }, m);
  if ((m = detectCheatRecovery(safe))) return Object.assign({ confidence: 0.85 }, m);
  if ((m = detectRecommendation(safe))) return Object.assign({ confidence: 0.85 }, m);
  if ((m = detectOnboardingHelp(safe))) return Object.assign({ confidence: 0.95 }, m);

  // Confirm/cancel pending — only fire if context signals an active pending action.
  if (ctx && ctx.hasActivePendingAction) {
    if ((m = detectConfirmPending(safe))) return Object.assign({ confidence: 0.95 }, m);
    if ((m = detectCancelPending(safe))) return Object.assign({ confidence: 0.95 }, m);
  }

  if (ctx && ctx.semanticParser && typeof ctx.semanticParser.parse === 'function') {
    const semanticInput = ctx.semanticInput && typeof ctx.semanticInput === 'object'
      ? Object.assign({}, ctx.semanticInput, { rawText: ctx.semanticInput.rawText || safe })
      : safe;
    const sp = ctx.semanticParser.parse(semanticInput, {
      rootDir: ctx.rootDir,
      semanticMode: ctx.semanticMode,
      geminiClient: ctx.geminiClient,
      mealSemanticMode: ctx.mealSemanticMode,
      mealGeminiClient: ctx.mealGeminiClient
    });
    if (sp && sp.intent && sp.intent !== 'fallback') {
      return sp;
    }
  }

  return { intent: 'fallback', confidence: 0, entities: {} };
}

module.exports = {
  RESERVED_OPTOUT,
  CONFIRM_PHRASES,
  CANCEL_PHRASES,
  route,
  isOptOut,
  detectInviteCode,
  detectSleep,
  detectWeight,
  detectActivity,
  detectDailyReport,
  detectWeeklyReport,
  detectCheatRecovery,
  detectRecommendation,
  detectOnboardingHelp,
  detectConfirmPending,
  detectCancelPending
};
