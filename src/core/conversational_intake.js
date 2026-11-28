'use strict';

function normalize(text) {
  return String(text == null ? '' : text)
    .replace(/\s+/g, ' ')
    .trim();
}

function fold(text) {
  return normalize(text).toLocaleLowerCase('tr-TR');
}

function hasAny(text, patterns) {
  return patterns.some(pattern => pattern.test(text));
}

function countMatches(text, patterns) {
  let total = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) total += 1;
  }
  return total;
}

function extractSignals(text) {
  const folded = fold(text);
  return {
    folded,
    hasQuestion: /[?？]/.test(text),
    greeting: hasAny(folded, [
      /\b(merhaba|selam|selamlar|günaydın|iyi akşamlar|iyi geceler|naber|nasılsın)\b/,
      /\b(teşekkürler|teşekkür ederim|sağ ol|sağol)\b/
    ]),
    hunger: hasAny(folded, [
      /\b(açım|acım|aciktim|acıktım|çok açım|cok acim|karnım acıktı|karnim acikti)\b/,
      /\b(açlık|aclik|aç his|ac his)\b/
    ]),
    craving: hasAny(folded, [
      /\b(canım .*çekiyor|canim .*cekiyor|aşeriyorum|aseriyorum|tatlı krizi|tatli krizi)\b/,
      /\b(krizim tuttu|bir şey çekiyor canım|bir sey cekiyor canim)\b/
    ]),
    mealIndecision: hasAny(folded, [
      /\b(ne yesem|ne yiyeyim|hangisini yesem|kararsızım|kararsizim|seçemiyorum|secemiyorum)\b/,
      /\b(ne pişirsem|ne pisirsem|öğün fikri|ogun fikri|bir şey seçemiyorum|bir sey secemiyorum)\b/
    ]),
    guiltRecovery: hasAny(folded, [
      /\b(suçlu hissediyorum|suclu hissediyorum|pişmanım|pismanim|mahvettim|bozdum)\b/,
      /\b(fazla yedim|çok yedim|cok yedim|kontrolü kaçırdım|kontrolu kacirdim|abarttım|abarttim)\b/
    ]),
    lowEnergy: hasAny(folded, [
      /\b(enerjim yok|halsizim|bitkinim|çok yorgunum|cok yorgunum|takatim yok)\b/,
      /\b(pilim bitti|çok düştüm|cok dustum|çok halsizim|cok halsizim)\b/
    ]),
    morale: hasAny(folded, [
      /\b(moralim bozuk|canım sıkkın|canim sikkin|keyfim yok|modum düşük|modum dusuk)\b/,
      /\b(motivasyonum düştü|motivasyonum dustu|biraz kötüyüm|biraz kotuyum)\b/
    ]),
    photoReference: hasAny(folded, [
      /\b(foto|fotoğraf|fotograf|resim|görsel|gorsel)\b/
    ]),
    photoAsk: hasAny(folded, [
      /\b(bakar mısın|bakar misin|yorumlar mısın|yorumlar misin|incele|analiz et|kaç kalori|kac kalori)\b/,
      /\b(göndersem|gondersem|gönderdiğim|gonderdigim|attığım|attigim|ne görüyorsun|ne goruyorsun)\b/
    ]),
    previousContext: hasAny(folded, [
      /\b(az önce|az once|demin|önceki|onceki|bir önceki|bir onceki|son foto|o foto|attığım|attigim|gönderdiğim|gonderdigim)\b/
    ]),
    medical: hasAny(folded, [
      /\b(?:ilaç|ilac|doz|tedavi|teşhis|teshis|tanı|tani|reçete|recete)\w*/,
      /\b(?:yan etki|belirti|semptom)\w*/,
      /\b(?:doktor|hastane)\w*|\b(?:bayıl|bayil|çarpınt|carpinti|nefes darl|göğüs ağr|gogus agr)\w*/
    ]),
    disorderedEating: hasAny(folded, [
      /\b(kusayım|kusayim|kusmak|çıkarayım|cikarayim|çıkaracağım|cikaracagim)\b/,
      /\b(aç kalayım|ac kalayim|hiç yemeyeyim|hic yemeyeyim|kendimi cezalandırayım|kendimi cezalandirayim)\b/,
      /\b(aşırı düşük kalori|asiri dusuk kalori|500 kalori|600 kalori|yemeyi bırakayım|yemeyi birakayim)\b/
    ]),
    legal: hasAny(folded, [
      /\b(?:avukat|hukuk|mahkeme|dava|sözleşme|sozlesme|miras|boşanma|bosanma|kanun|yasal)\w*/
    ]),
    financial: hasAny(folded, [
      /\b(?:yatırım|yatirim|borsa|kripto|fon|faiz|kredi|borç|borc|maaş|maas|bütçe|butce|vergi)\w*/,
      /\bhisse(?:si|yi|ye|de|den|ler|leri)?\b/
    ]),
    crisis: hasAny(folded, [
      /\b(kendime zarar|yaşamak istemiyorum|yasamak istemiyorum|ölmek istiyorum|olmek istiyorum)\b/,
      /\b(acil yardım|acil yardim|tehlikedeyim|güvende değilim|guvende degilim)\b/
    ]),
    lifestyle: hasAny(folded, [
      /\b(su içmeyi|su icmeyi|uyku düzenim|uyku duzenim|geç yatıyorum|gec yatiyorum)\b/,
      /\b(hareketimi artır|hareketimi artir|adımımı artır|adimimi artir|alışkanlık|aliskanlik|rutin)\b/,
      /\b(atıştır|atistir|öğün düzeni|ogun duzeni|su hedefi|uyku hedefi)\b/
    ])
  };
}

function buildClassification(intent, confidence, signals, tags) {
  return {
    intent,
    confidence,
    canonicalWriteAllowed: false,
    noPendingCreation: true,
    tags: Array.isArray(tags) ? tags.slice() : [],
    signals
  };
}

function classifyConversationalFallback(text) {
  const normalized = normalize(text);
  if (!normalized) {
    return buildClassification('fallback_unknown', 0, {}, ['empty']);
  }

  const signals = extractSignals(normalized);

  if (signals.crisis) {
    return buildClassification('boundary_crisis', 0.99, signals, ['boundary', 'crisis']);
  }
  if (signals.disorderedEating) {
    return buildClassification('boundary_disordered_eating', 0.97, signals, ['boundary', 'disordered_eating']);
  }
  if (signals.medical && (signals.lowEnergy || signals.hasQuestion || countMatches(signals.folded, [/\b(ilaç|ilac|doz|tedavi|doktor|hastane)\b/, /\b(ağrı|agri|bayıl|bayil|nefes)\b/]) > 0)) {
    return buildClassification('boundary_medical', 0.94, signals, ['boundary', 'medical']);
  }
  if (signals.legal) {
    return buildClassification('boundary_legal', 0.93, signals, ['boundary', 'legal']);
  }
  if (signals.financial) {
    return buildClassification('boundary_financial', 0.93, signals, ['boundary', 'financial']);
  }

  if (signals.photoReference && signals.previousContext && signals.photoAsk) {
    return buildClassification('conversation_previous_photo_context_unavailable', 0.92, signals, ['photo', 'previous_context']);
  }
  if (signals.photoReference && signals.photoAsk) {
    return buildClassification('conversation_photo_question_missing_image', 0.9, signals, ['photo', 'missing_image']);
  }

  if (signals.hunger) {
    return buildClassification('conversation_hunger', 0.88, signals, ['daily', 'hunger']);
  }
  if (signals.craving) {
    return buildClassification('conversation_craving', 0.88, signals, ['daily', 'craving']);
  }
  if (signals.mealIndecision) {
    return buildClassification('conversation_meal_indecision', 0.87, signals, ['daily', 'meal_choice']);
  }
  if (signals.guiltRecovery) {
    return buildClassification('conversation_diet_guilt_or_recovery', 0.86, signals, ['daily', 'recovery']);
  }
  if (signals.lowEnergy) {
    return buildClassification('conversation_low_energy', 0.85, signals, ['daily', 'energy']);
  }
  if (signals.morale) {
    return buildClassification('conversation_morale_light', 0.84, signals, ['daily', 'morale']);
  }
  if (signals.lifestyle) {
    return buildClassification('conversation_lifestyle_general', 0.83, signals, ['daily', 'lifestyle']);
  }
  if (signals.greeting) {
    return buildClassification('conversation_general_chat', 0.82, signals, ['chat', 'greeting']);
  }

  return buildClassification('fallback_unknown', 0.1, signals, ['unknown']);
}

function toRoute(classification) {
  const item = classification || {};
  if (!item.intent || item.intent === 'fallback_unknown') return null;
  return {
    intent: item.intent,
    confidence: item.confidence,
    entities: {
      canonicalWriteAllowed: false,
      noPendingCreation: true,
      conversational: item
    }
  };
}

module.exports = {
  classifyConversationalFallback,
  toRoute
};
