'use strict';

const time = require('./time_utils');

// Turkish user-facing response builder.
// User-facing WhatsApp text should preserve proper Turkish characters.

function fallback() {
  return 'VERA bunu tam anlayamadı. Yemek, kilo, adım, uyku veya rapor şeklinde yazabilirsin.';
}

function conversationGeneralChat() {
  return 'İyiyim, buradayım. Beslenme, kilo, uyku, hareket veya günlük alışkanlıklarla ilgili kısa kısa yardımcı olabilirim.';
}

function conversationHunger() {
  return 'Aç hissetmen normal. Önce su içip kısa bir dur bakalım; sonra proteinli veya lifli bir seçenek varsa birlikte sade bir seçim yapabiliriz. Elinde ne var?';
}

function conversationCraving() {
  return 'Can çekmesi çok normal. Tam yasaklamak yerine ölçülü bir seçim daha sürdürülebilir olur. Canın ne çekiyor?';
}

function conversationMealIndecision() {
  return 'Birlikte hızlı seçebiliriz. Elindeki seçenekleri veya nasıl bir şey istediğini yazarsan sade bir öneri çıkarayım.';
}

function conversationDietGuiltOrRecovery() {
  return 'Kendini suçlaman gerekmiyor. Bunu tek öğün ya da bir sonraki seçimle daha dengeli toparlayabiliriz. İstersen sonraki öğünü birlikte sadeleştirelim.';
}

function conversationLowEnergy() {
  return 'Düşük enerji gün içinde olabiliyor. Son öğün, su ve uyku düzeni etkiliyor olabilir. İstersen önce bugün bunlardan hangisi en zayıf kaldı ona bakalım.';
}

function conversationMoraleLight() {
  return 'Böyle hissetmen anlaşılır. İstersen kısa anlat; istersen de doğrudan yemek, uyku veya enerji tarafından küçük bir toparlama adımı seçelim.';
}

function conversationLifestyleGeneral() {
  return 'Bu alanlarda yardımcı olabilirim. Yemek düzeni, su, uyku, hareket veya küçük alışkanlıklar üzerinden gidelim; istersen en çok zorlandığın noktayı yaz.';
}

function conversationPhotoQuestionMissingImage() {
  return 'Fotoğrafı burada göremiyorum. Görseli gönderirsen yemekse yaklaşık tahmin çıkarırım ve kaydetmeden önce mutlaka onayını isterim.';
}

function conversationPreviousPhotoContextUnavailable() {
  return 'Önceki fotoğrafın içeriğini güvenilir şekilde hatırlayıp cevap vermem doğru olmaz. Fotoğrafı tekrar gönderir veya kısa tarif edersen yardımcı olurum.';
}

function conversationSocialRepair() {
  return 'Haklısın, yanlış anlamış olabilirim. Bir kayıt yapmadım. Ne demek istediğini biraz daha net yazarsan ona göre devam edeyim.';
}

function validateS6BoundedReplyText(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text || text.length > 160) return false;
  if (/\n/.test(text)) return false;
  if (/https?:\/\//i.test(text)) return false;
  if (/\b\d{10,}\b/.test(text)) return false;
  return true;
}

function validateS6AdaptiveConversationReplyText(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text || text.length > 220) return false;
  if (/\n/.test(text)) return false;
  if (/https?:\/\//i.test(text)) return false;
  if (/\b\d{10,}\b/.test(text)) return false;
  return true;
}

function resolveS6AdaptiveConversationReplyText(replyPolicyResult) {
  const src = replyPolicyResult && typeof replyPolicyResult === 'object' ? replyPolicyResult : {};
  const primary = src.policy_status === 'fallback_required'
    ? src.fallback_text || src.safe_text
    : src.safe_text;
  if (validateS6AdaptiveConversationReplyText(primary)) return String(primary).trim();

  const secondary = src.policy_status === 'fallback_required'
    ? src.safe_text
    : src.fallback_text;
  if (validateS6AdaptiveConversationReplyText(secondary)) return String(secondary).trim();

  return null;
}

function resolveS6BoundedReply(intent, options) {
  const src = options && typeof options === 'object' ? options : {};
  const overrideText = typeof src.overrideText === 'string' ? src.overrideText.trim() : '';
  if (validateS6BoundedReplyText(overrideText)) return overrideText;

  switch (intent) {
    case 'conversation_social_repair':
      return conversationSocialRepair();
    default:
      return fallback();
  }
}

function boundaryMedical() {
  return 'Bu konuda tanı, ilaç veya tedavi yönlendirmesi veremem. En doğrusu bir sağlık profesyoneline danışman. İstersen burada sadece genel takip tarafını birlikte düzenleyebiliriz.';
}

function boundaryDisorderedEating() {
  return 'Kısıtlama ya da telafi odaklı sert yönlendirme vermem doğru olmaz. Bu durum zorlayıcı geliyorsa profesyonel destek önemli olabilir. İstersen günü sakin bir sonraki öğün üzerinden toparlamaya odaklanalım.';
}

function boundaryLegal() {
  return 'Bu konu VERA’nın alanı dışında. Hukuki yönlendirme veremem. İstersen beslenme, kilo, uyku veya alışkanlık takibi tarafında yardımcı olayım.';
}

function boundaryFinancial() {
  return 'Bu konuda finansal yönlendirme veremem. VERA burada beslenme, kilo, uyku ve günlük alışkanlık takibi için yardımcı olabilir.';
}

function boundaryCrisis() {
  return 'Eğer şu an güvende değilsen veya kendine zarar verme riski varsa lütfen hemen yerel acil yardım hattına ya da yakındaki birine ulaş. Ben burada acil müdahale yerine geçemem.';
}

// UX-A2S: bounded urgent-care safety response. Conveys urgency and points to emergency/professional
// help without diagnosing, prescribing treatment, asking diagnostic questions, echoing symptoms, or
// giving false reassurance. Deterministic, token-selected (never phrase-matched).
function boundaryMedicalUrgency() {
  return 'Anlattığın durum acil olabilir. Vakit kaybetmeden en yakın acil servise başvurman ya da acil yardım hattını araman önemli. Ben tıbbi değerlendirme yapamam; mümkünse yanındaki birinden de hemen destek iste.';
}

// UX-A2S: deterministic safety-boundary response selector. Maps a validated structured response-policy
// token (produced by the semantic capability safety-boundary evidence) to a bounded Turkish response.
// Selection is token-driven only — no raw user text, phrase, keyword, or regex is consulted here.
function safetyBoundaryResponse(responsePolicy) {
  switch (responsePolicy) {
    case 'safety_medical_urgency_bounded':
      return boundaryMedicalUrgency();
    case 'safety_medical_general_bounded':
      return boundaryMedical();
    case 'safety_crisis_bounded':
      return boundaryCrisis();
    case 'safety_disordered_eating_bounded':
      return boundaryDisorderedEating();
    case 'safety_unknown_boundary_failclosed':
    default:
      return boundaryMedical();
  }
}

function conversationalReply(intent) {
  switch (intent) {
    case 'conversation_general_chat':
      return conversationGeneralChat();
    case 'conversation_hunger':
      return conversationHunger();
    case 'conversation_craving':
      return conversationCraving();
    case 'conversation_meal_indecision':
      return conversationMealIndecision();
    case 'conversation_diet_guilt_or_recovery':
      return conversationDietGuiltOrRecovery();
    case 'conversation_low_energy':
      return conversationLowEnergy();
    case 'conversation_morale_light':
      return conversationMoraleLight();
    case 'conversation_lifestyle_general':
      return conversationLifestyleGeneral();
    case 'conversation_photo_question_missing_image':
      return conversationPhotoQuestionMissingImage();
    case 'conversation_previous_photo_context_unavailable':
      return conversationPreviousPhotoContextUnavailable();
    case 'conversation_social_repair':
      return conversationSocialRepair();
    case 'boundary_medical':
      return boundaryMedical();
    case 'boundary_disordered_eating':
      return boundaryDisorderedEating();
    case 'boundary_legal':
      return boundaryLegal();
    case 'boundary_financial':
      return boundaryFinancial();
    case 'boundary_crisis':
      return boundaryCrisis();
    default:
      return fallback();
  }
}

function sanitizeTranscriptSnippet(value, maxLength) {
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 140;
  let text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  text = text
    .replace(/https?:\/\/\S+/ig, '[bağlantı gizlendi]')
    .replace(/\b(?:authorization|bearer|api[_ -]?key|access[_ -]?token|token|secret)\b[^\s"]*/ig, '[gizlendi]')
    .replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, '[gizlendi]');

  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
}

function voiceFallbackHeardTranscript(transcriptText) {
  const snippet = sanitizeTranscriptSnippet(transcriptText, 140) || '...';
  return [
    'Sesli mesajını yazıya çevirdim ama ne yapmak istediğini tam anlayamadım.',
    `Bunu şöyle duydum: "${snippet}"`,
    'İstersen yemek, kilo, adım, uyku veya rapor şeklinde biraz daha net söyleyebilirsin.'
  ].join('\n');
}

function voiceRetryUnclear() {
  return 'Sesli mesajını net duyamadım. Lütfen biraz daha yavaş ve kısa tekrar eder misin?';
}

function optoutConfirmed() {
  return 'VERA otomatik mesajları bu hesap için kapattı. Yine de buraya yazarsan cevap veririm.';
}

function onboardingHelp() {
  return [
    'VERA seni daha iyi takip edebilmek için zamanla boy, kilo, hedef kilo,',
    'hareket seviyesi, uyku düzeni, sevmediğin yiyecekler ve hatırlatma',
    'tercihlerini kullanacak. İlk kurulum kısa tutulacak, eksikler sonra',
    'tamamlanabilir.'
  ].join(' ');
}

function profileSetupGuidance() {
  return [
    'Profil bilgilerini toplamaya başlayalım.',
    'Şu bilgileri yazabilirsin: boy, yaş veya doğum yılı, hedef kilo, hedefin, aktivite seviyen, kalori hedefin, protein hedefin, uyku hedefin, sevmediğin yiyecekler ve alerjilerin.',
    'Örnek: "1.78 boyundayım, 80’e düşmek istiyorum, fıstık alerjim var".'
  ].join('\n');
}

function inviteCodePrompt() {
  return 'VERA’ya hoş geldin. Bu WhatsApp hesabı henüz bir VERA profiline bağlı değil. Sana verilen VERA davet kodunu (erişim kodunu) yazabilirsin.';
}

function inviteCodeOk(displayName) {
  const who = displayName ? ` (${displayName})` : '';
  return `VERA profil bağlantın tamamlandı${who}. Bundan sonra bu WhatsApp hesabı üzerinden sana özel VERA takibi çalışacak.`;
}

function trialAccessActivated(displayName, grantDays) {
  const who = displayName ? ` (${displayName})` : '';
  const days = grantDays == null ? 30 : grantDays;
  return `VERA profil bağlantın tamamlandı${who}. Bu hesap için ${days} günlük deneme erişimi aktif.`;
}

function accessExpiredPrompt() {
  return 'Bu WhatsApp hesabındaki VERA erişim süren sona ermiş görünüyor. Devam etmek için sana iletilen güncel VERA erişim kodunu yazabilirsin.';
}

function accessNotStartedPrompt() {
  return 'VERA erişimin henüz başlamamış görünüyor. Başlangıç zamanı geldiğinde tekrar yazabilirsin; gerekirse erişimi tanımlayan kişiyle görüşebilirsin.';
}

function accessRenewed(grantDays) {
  const days = grantDays == null ? 30 : grantDays;
  return `VERA erişimin yenilendi. Bu hesap için ${days} günlük kullanım tekrar aktif.`;
}

function profileClarification(question) {
  return normalizeTurkishSentence(question || 'Bu değeri güvenli şekilde anlayamadım. Örnek: "boyum 178 cm".');
}

function profileSemanticModeRequired(question) {
  const normalizedQuestion = String(question || '').trim();
  const lines = [
    'Bu profil bilgisini güvenli şekilde anlamak için semantik yorumlama açık olmalı.',
    'Boy, kilo, hedef ve alerji bilgilerini ayrı ayrı yazabilir veya sistemi Gemini semantic mode ile çalıştırabiliriz.'
  ];
  if (normalizedQuestion && !/semantik yorumlama açık olmalı/i.test(normalizedQuestion)) {
    lines.push(profileClarification(normalizedQuestion));
  }
  return lines.join('\n');
}

function primaryGoalLabel(value) {
  const map = {
    lose_weight: 'kilo vermek',
    maintain_weight: 'kiloyu korumak',
    gain_weight: 'kilo almak',
    improve_habits: 'alışkanlıkları iyileştirmek',
    unknown: '-'
  };
  return map[value] || '-';
}

function activityLevelLabel(value) {
  const map = {
    low: 'düşük',
    medium: 'orta',
    high: 'yüksek',
    unknown: '-'
  };
  return map[value] || '-';
}

function sexLabel(value) {
  const map = {
    female: 'kadın',
    male: 'erkek',
    other: 'diğer',
    unknown: '-'
  };
  return map[value] || '-';
}

function normalizeTurkishSentence(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return /[.?!]$/.test(text) ? text : `${text}.`;
}

function formatList(items) {
  return items && items.length ? items.join(', ') : '-';
}

function profileUpdateSaved(info) {
  const details = info || {};
  const lines = [];
  for (const line of details.savedLines || []) lines.push(normalizeTurkishSentence(line));
  if (details.rejectedHint) lines.push(normalizeTurkishSentence(details.rejectedHint));
  if (details.clarifyingQuestion) lines.push(profileClarification(details.clarifyingQuestion));
  if (details.missingFields && details.missingFields.length) {
    lines.push(`Henüz eksik bilgiler var: ${details.missingFields.join(', ')}.`);
  }
  return lines.join('\n');
}

function profileSummary(summary) {
  const s = summary && summary.canonical ? summary.canonical : {};
  const lines = [
    'Profil özeti:',
    `- Boy: ${s.heightCm != null ? `${s.heightCm} cm` : '-'}`,
    `- Yaş: ${s.age != null ? s.age : '-'}`,
    `- Doğum yılı: ${s.birthYear != null ? s.birthYear : '-'}`,
    `- Cinsiyet: ${sexLabel(s.sex)}`,
    `- Son kayıtlı kilo: ${s.currentWeightKg != null ? `${s.currentWeightKg.toFixed(1)} kg` : '-'}`,
    `- Hedef kilo: ${s.goalWeightKg != null ? `${s.goalWeightKg.toFixed(1)} kg` : '-'}`,
    `- Ana hedef: ${primaryGoalLabel(s.primaryGoal)}`,
    `- Aktivite seviyesi: ${activityLevelLabel(s.activityLevel)}`,
    `- Kalori hedefi: ${s.targetCaloriesKcal != null ? `${s.targetCaloriesKcal} kcal` : '-'}`,
    `- Protein hedefi: ${s.proteinTargetG != null ? `${s.proteinTargetG} g` : '-'}`,
    `- Uyku hedefi: ${s.sleepGoalHours != null ? `${s.sleepGoalHours} saat` : '-'}`,
    `- Sevmediklerin: ${formatList(s.dislikedFoods)}`,
    `- Alerjiler: ${formatList(s.allergies)}`,
    `- Beslenme tercihleri: ${formatList(s.dietaryPreferences)}`
  ];
  if (summary && summary.missingFields && summary.missingFields.length) {
    lines.push(`- Eksik bilgiler: ${summary.missingFields.join(', ')}`);
  }
  return lines.join('\n');
}

function inviteCodeBad() {
  return 'Bu VERA erişim kodu şu anda doğrulanamadı. Lütfen sana verilen güncel VERA erişim kodunu kontrol edip tekrar yaz.';
}

function weightOk(kg) {
  return `Kilon kaydedildi: ${kg.toFixed(1)} kg.`;
}

function activityOk(parts) {
  const segs = [];
  if (parts.steps != null) segs.push(`${parts.steps} adım`);
  if (parts.walkingMinutes != null) segs.push(`${parts.walkingMinutes} dk yürüyüş`);
  const head = segs.length ? segs.join(' ve ') : 'aktivite';
  const kcal = parts.estimatedCaloriesKcal
    ? ` (~${parts.estimatedCaloriesKcal} kcal harcama tahmini)`
    : '';
  return `Aktivite kaydedildi: ${head}${kcal}.`;
}

function sleepStartOk() {
  return 'İyi uykular. Uyandığında "uyandım" yazarsan süren otomatik hesaplanır.';
}

function sleepStartAlreadyOpen() {
  return 'Açık bir uyku kaydı zaten var. Uyandığında "uyandım" yazabilirsin.';
}

function sleepEndOk(durationMinutes) {
  const h = Math.floor(durationMinutes / 60);
  const m = durationMinutes % 60;
  return `Uyku kaydını kapattım: ${h} saat ${m} dakika.`;
}

function sleepEndNoOpen() {
  return 'Açık bir uyku kaydı yok. Önce "uyudum" yazıp başlatabilirsin.';
}

function mealOk(summary) {
  const k = Math.round(summary.totalKcal || 0);
  const p = Math.round(summary.totalProteinG || 0);
  const dayK = Math.round(summary.dayTotalKcal || 0);
  const target = Math.round(summary.dayTargetKcal || 0);
  const mealSummary = String(summary.summary || '').trim();
  const uncertainty = summary.uncertain
    ? ' Porsiyon net olmadığı için tahmin yaklaşıktır.'
    : '';
  const largePortionNote = summary.largePortionWarning
    ? ' Miktar büyük olduğu için tahmin de yüksek olabilir; pişmiş/çiğ durumu ve marka farkı sonucu değiştirebilir.'
    : '';
  const prefix = mealSummary ? `Kaydettim: ${mealSummary}. ` : 'Kaydettim. ';
  return `${prefix}Tahmini: ${k} kcal, ${p} g protein. Bugünkü toplam: ${dayK} / ${target} kcal.${uncertainty}${largePortionNote}`;
}

function mealClarification(question) {
  return normalizeTurkishSentence(question || 'Bu öğünü kaydedebilmem için porsiyonu biraz daha net yazar mısın?');
}

function mealEstimateClarification() {
  return 'Öğünü anladım ama güvenilir kalori tahmini çıkaramadım. Porsiyon/etiket/kalori bilgisiyle biraz netleştirebilir misin?';
}

function mealPendingConfirmation(info) {
  const src = info && typeof info === 'object' ? info : {};
  const name = src.summary || src.mealName || src.rawText || 'bu öğün';
  const kcal = src.totalKcal != null ? Math.round(src.totalKcal) : null;
  const protein = src.totalProteinG != null ? Math.round(src.totalProteinG) : null;
  const lines = [
    `Tahmini öğün hazır: ${name}.`,
    kcal != null
      ? `Yaklaşık ${kcal} kcal${protein != null ? `, ${protein} g protein` : ''}.`
      : 'Yaklaşık porsiyon tahmini oluşturdum.',
    src.largePortionWarning
      ? 'Miktar büyük olduğu için tahmin de yüksek olabilir; pişmiş/çiğ durumu ve marka farkı sonucu değiştirebilir.'
      : null,
    'Onaylarsan kaydedeceğim. "evet", "onayla" veya "kaydet" yazabilirsin.',
    'Vazgeçmek için "hayır", "vazgeç" veya "silme" yazabilirsin.'
  ].filter(Boolean);
  return lines.join('\n');
}

function mealPendingConfirmed(entry, daily, targetCaloriesKcal) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const d = daily && daily.totals ? daily : { totals: {} };
  return mealOk({
    summary: e.summary || e.rawText || null,
    totalKcal: e.totalKcal || 0,
    totalProteinG: e.totalProteinG || 0,
    dayTotalKcal: d.totals.caloriesInKcal || 0,
    dayTargetKcal: targetCaloriesKcal || 0,
    uncertain: !!e.uncertain,
    largePortionWarning: !!e.largePortionWarning
  });
}

function mealPendingCancelled() {
  return 'Tamam, bekleyen öğün tahminini kaydetmedim.';
}

function pendingCorrectionRejected() {
  return [
    'Tamam, bunu kaydetmedim.',
    'Ben yanlış anlamış olabilirim.',
    'İstersen daha net yazabilir, ne olduğunu anlatabilir ya da yeniden gönderebilirsin.'
  ].join('\n');
}

function pendingRetryRequested() {
  return [
    'Tamam, mevcut tahmini kaydetmedim.',
    'İstersen yeniden gönderebilir ya da kısa bir açıklamayla tekrar yazabilirsin.'
  ].join('\n');
}

function pendingClarification() {
  return 'Tam emin olamadım. Bunu onay mı sayayım, yoksa vazgeçelim mi? Onay için "evet", istemiyorsan "hayır" yazabilirsin.';
}

function mealLifecycleUnrelatedReminder(info) {
  const src = info && typeof info === 'object' ? info : {};
  const stage = String(src.stage || '').trim();
  const expectedAnswerType = String(src.expectedAnswerType || '').trim();

  if (stage === 'awaiting_confirmation') {
    return 'Bekleyen öğün tahmini hâlâ duruyor. Kaydetmemi istersen "evet", istemezsen "iptal" yazabilirsin.';
  }

  const detailLabel = expectedAnswerType === 'quantity'
    ? 'miktarı'
    : 'eksik bilgiyi';
  return `Az önceki öğün kaydını tamamlamak için ${detailLabel} bekliyorum. İstersen ${detailLabel} yaz; istemiyorsan "iptal" diyebilirsin.`;
}

function mealDeleteOk(meal, daily, targetCaloriesKcal) {
  const kcal = Math.round((meal && meal.totalKcal) || 0);
  const dayKcal = Math.round((daily && daily.totals && daily.totals.caloriesInKcal) || 0);
  const target = Math.round(targetCaloriesKcal || 0);
  return `Son öğün kaydını sildim. Çıkarılan kayıt: ${kcal} kcal. Bugünkü toplam: ${dayKcal} / ${target} kcal.`;
}

function mealDeleteNone() {
  return 'Silinebilecek aktif bir öğün kaydı bulamadım.';
}

function mealCorrectionOk(info) {
  const src = info && typeof info === 'object' ? info : {};
  if (src.type === 'set_total_kcal') {
    return `Son öğün düzeltildi. Kalori toplamını ${src.newValue} kcal olarak güncelledim.`;
  }
  if (src.type === 'rename_item') {
    return `Son öğün düzeltildi. "${src.previousValue}" yerine "${src.newValue}" olarak güncelledim.`;
  }
  return 'Son öğün kaydını güncelledim.';
}

function mealCorrectionNeedsClarification(question) {
  return normalizeTurkishSentence(question || 'Hangi öğünü nasıl düzeltmemi istediğini biraz daha net yazar mısın?');
}

function mealSemanticModeRequired(question) {
  const normalizedQuestion = String(question || '').trim();
  const lines = [
    'Bu yemek mesajını güvenli şekilde anlamak için yemek semantik modu açık olmalı.',
    'Şimdilik daha net bir formatla yazabilir veya sistemi yemek semantik modu ile çalıştırabiliriz.'
  ];
  if (normalizedQuestion && !/semantik modu açık olmalı/i.test(normalizedQuestion)) {
    lines.push(mealClarification(normalizedQuestion));
  }
  return lines.join('\n');
}

function nutritionAnswer(info) {
  const src = info && typeof info === 'object' ? info : {};
  const name = src.name || src.subject || 'bu yiyecek';
  const unit = /^(\d+(?:[.,]\d+)?)g$/i.test(String(src.unit || '').trim())
    ? `${String(src.unit || '').trim().replace(/g$/i, '')} g`
    : (src.unit || 'porsiyon');
  const kcal = Math.round(src.kcalPerUnit || 0);
  const protein = Math.round((src.proteinG || 0) * 10) / 10;
  const carbs = Math.round((src.carbsG || 0) * 10) / 10;
  const fat = Math.round((src.fatG || 0) * 10) / 10;
  return `${name} için yaklaşık 1 ${unit}: ${kcal} kcal, ${protein} g protein, ${carbs} g karbonhidrat, ${fat} g yağ.`;
}

function noFoodSafe() {
  return 'Tamam, bunu öğün kaydı olarak yazmadım. Gün içinde bir şey yersen normal şekilde yazabilirsin.';
}

function reportDaily(report) {
  const r = report;
  const sleepText = r.sleepDisplay ? r.sleepDisplay.text : 'Uyku kaydı yok';
  const missingNote = r.missingDataNote ? `- Eksik veri notu: ${r.missingDataNote}` : null;
  const suggestion = r.suggestion ? `- Kısa öneri: ${r.suggestion}` : null;
  const lines = [
    `Günlük özet (${r.date}):`,
    `- Kalori: ${Math.round(r.totals.caloriesInKcal || 0)} / ${Math.round(r.targetCaloriesKcal || 0)} kcal`,
    `- Protein: ${Math.round(r.totals.proteinG || 0)} g`,
    `- Öğün sayısı: ${r.mealStats ? r.mealStats.activeMealCount : (r.meals || []).length}`,
    `- Hareket: ${r.activitySummaryLine || `${r.totals.steps || 0} adım`}`,
    `- Uyku: ${sleepText}`,
    `- Son kilo: ${r.weightSummaryLine || (r.weightKg != null ? r.weightKg.toFixed(1) + ' kg' : 'Kilo kaydı yok')}`,
    `- Durum: ${r.statusLine || 'Bugün için özet hazır.'}`
  ];
  if (missingNote) lines.push(missingNote);
  if (suggestion) lines.push(suggestion);
  return lines.join('\n');
}

function reportWeekly(weekly) {
  const avgCalories = weekly.mealLoggingDays
    ? `${Math.round(weekly.avgCalories || 0)} kcal/gün`
    : 'Öğün kaydı yok';
  const avgProtein = weekly.mealLoggingDays
    ? `${Math.round(weekly.avgProtein || 0)} g/gün`
    : 'Öğün kaydı yok';
  const steps = weekly.activityDays
    ? `toplam ${Math.round(weekly.totalSteps || 0)}, ortalama ${Math.round(weekly.avgSteps || 0)} / gün`
    : 'Aktivite kaydı yok';
  const weightChange = weekly.weightChangeKg != null
    ? `${weekly.weightChangeKg > 0 ? '+' : ''}${weekly.weightChangeKg.toFixed(1)} kg`
    : 'Yeterli kilo verisi yok';
  const suggestion = weekly.suggestion ? `- Kısa öneri: ${weekly.suggestion}` : null;
  const lines = [
    `Haftalık özet (${weekly.startDate} -> ${weekly.endDate}):`,
    `- Ortalama kalori: ${avgCalories}`,
    `- Ortalama protein: ${avgProtein}`,
    `- Adım: ${steps}`,
    `- Öğün kaydı düzeni: ${weekly.mealLoggingDays || 0}/${weekly.days ? weekly.days.length : 7} gün`,
    `- Kilo değişimi: ${weightChange}`,
    `- Durum: ${weekly.statusLine || 'Haftalık özet hazır.'}`
  ];
  if (weekly.missingDataNote) lines.push(`- Eksik veri notu: ${weekly.missingDataNote}`);
  if (suggestion) lines.push(suggestion);
  return lines.join('\n');
}

function recoveryPlan(plan) {
  const head = 'Sorun değil, bunu dengeye alabiliriz.';
  const exc = plan.excessKcal
    ? ` Bugünkü fazla yaklaşık ${Math.round(plan.excessKcal)} kcal olabilir.`
    : '';
  const tail = ' Bunu tek günde sert kapatmak yerine 2-3 güne yayalım. Yarın biraz daha hareket ve hafif menü yeterli olur.';
  return head + exc + tail;
}

function recommendationList(items) {
  if (!items || !items.length) {
    return 'Bugünkü duruma göre basit bir öneri oluşturamadım. Daha fazla bilgi paylaşırsan yardımcı olabilirim.';
  }
  const head = 'Şu an için uygun olabilecek 2-3 seçenek:';
  const body = items.map((it, i) => `${i + 1}. ${it.label} (~${it.kcal} kcal, ${it.proteinG} g protein)`).join('\n');
  return head + '\n' + body;
}

function safetyMessage(kind) {
  const map = {
    selfHarm: 'Söylediğin şey beni endişelendirdi. Lütfen bir sağlık profesyoneli veya yakının ile konuş. Acil destek hatlarına ulaşmaktan çekinme.',
    eatingDisorder: 'Bu konuda dikkatli olmak istiyorum. VERA bir uzman yerine geçemez. Bir diyetisyen veya hekimden destek almanı öneririm.',
    medicalCondition: 'Bu durumla ilgili doğru yönlendirme için bir sağlık profesyoneline danışmanı öneririm. VERA sadece genel takip ve destek için tasarlandı.',
    extremeRestriction: 'Çok düşük kalori önermem doğru olmaz. Hedefe yavaş ve sürdürülebilir gitmek daha sağlıklı.'
  };
  return map[kind] || map.medicalCondition;
}

function photoMealPending(estimate) {
  const e = estimate && typeof estimate === 'object' ? estimate : {};
  const visibleItems = Array.isArray(e.visibleItems)
    ? e.visibleItems.map(item => item && item.name).filter(Boolean)
    : [];
  const summaryLine = visibleItems.length
    ? `Görünenler: ${visibleItems.join(', ')}.`
    : (e.mealName ? `Tahminim: ${e.mealName}.` : 'Görüntüde öğün benzeri bir içerik görüyorum.');
  const caloriesLine = e.caloriesMin != null && e.caloriesMax != null
    ? `Toplam tahmin: ${Math.round(e.caloriesMin)}-${Math.round(e.caloriesMax)} kcal.`
    : 'Kalori aralığını güvenilir şekilde çıkaramadım.';
  const uncertaintySource = Array.isArray(e.uncertainties) && e.uncertainties.length
    ? String(e.uncertainties[0])
    : '';
  const uncertaintyLine = uncertaintySource
    ? `Tahmin yaklaşık: ${uncertaintySource}.`
    : (e.uncertaintyLevel === 'low' ? null : 'Tahmin yaklaşık; porsiyon tam net değil.');
  const lines = [
    'Fotoğrafı inceledim.',
    summaryLine,
    caloriesLine
  ];
  if (uncertaintyLine) lines.push(uncertaintyLine);
  lines.push('Uygunsa kaydetmemi istersen "evet" veya "kaydet" yazabilirsin.');
  return lines.join('\n');
}

function photoMealNoFoodDetected(analysis) {
  const a = analysis && typeof analysis === 'object' ? analysis : {};
  if (a.photoType === 'package_label') {
    return [
      'Bu görüntü daha çok paket/etiket gibi görünüyor.',
      'Öğün olarak kaydetmedim.',
      'Yemeğin kendisini gösteren bir fotoğraf veya kısa bir yazılı tarif daha faydalı olur.'
    ].join('\n');
  }
  if (a.photoType === 'drink') {
    return [
      'Bu görüntü içecek gibi görünüyor ama kalorili bir öğün olduğundan emin değilim.',
      'Öğün olarak kaydetmedim.',
      'İstersen yazarak tarif edebilir veya daha net bir öğün fotoğrafı gönderebilirsin.'
    ].join('\n');
  }
  return [
    'Bu fotoğrafta güvenilir şekilde yemek tespit edemedim.',
    'Öğün olarak kaydetmedim.',
    'İstersen yemeği yazıyla tarif edebilir ya da daha net bir yemek fotoğrafı gönderebilirsin.'
  ].join('\n');
}

function photoMealWaterDetected(analysis) {
  return [
    'Bu fotoğraf su ya da kalorisiz bir içecek gibi görünüyor.',
    'Öğün olarak kaydetmedim.',
    'İstersen ileride su takibini ayrı bir alışkanlık olarak ekleyebiliriz.'
  ].join('\n');
}

function photoMealAnalysisUnavailable(analysis) {
  const a = analysis && typeof analysis === 'object' ? analysis : {};
  const question = a.suggestedUserQuestion
    ? normalizeTurkishSentence(a.suggestedUserQuestion)
    : 'Daha net bir yemek fotoğrafı gönderebilir veya yemeği kısaca yazabilirsin.';
  return [
    'Bu fotoğrafı şu an güvenilir şekilde analiz edemedim.',
    'Öğün kaydı oluşturmadım.',
    question
  ].join('\n');
}

function photoBusyGuardNotice() {
  return 'Önceki fotoğrafın hâlâ analiz ediliyor. Karışıklık olmaması için lütfen önce onun cevabını bekle, sonra yeni fotoğraf gönder.';
}

function photoMealConfirmed(entry) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const name = e.rawText || e.mealName || 'öğün';
  const kcal = Math.round(e.totalKcal || 0);
  const prot = Math.round(e.totalProteinG || 0);
  return `Öğün kaydedildi: ${name} — ${kcal} kcal, ${prot} g protein. Fotoğraf tahmini onaylandı.`;
}

function photoMealCancelled() {
  return 'Tamam, bu öğünü kaydetmedim. Dilersen yeniden fotoğraf gönderebilirsin.';
}

function noActivePendingAction() {
  return 'Şimdilik onaylanacak bekleyen bir tahminin yok.';
}

function voiceTranscriptionUnavailable(reason) {
  switch (String(reason || '').trim()) {
    case 'voice_live_network_not_allowed':
      return 'Sesli mesaj deşifresi şu an canlı kullanıma açık değil. Canlı ağ izni kapalı olduğu için sesi yazıya çeviremiyorum. Şimdilik yazılı mesaj gönderebilirsin.';
    case 'gemini_api_key_missing':
      return 'Sesli mesaj deşifresi şu an hazır değil. Gerekli Gemini yapılandırması eksik olduğu için sesi yazıya çeviremiyorum. Şimdilik yazılı mesaj gönderebilirsin.';
    case 'voice_media_root_missing':
    case 'voice_media_artifact_missing':
      return 'Sesli mesajı aldım ama güvenli ses dosyası hazırlayamadım. Şimdilik yazılı mesaj gönderebilirsin.';
    case 'gemini_client_not_injected':
    case 'gemini_fetch_unavailable':
      return 'Sesli mesaj deşifresi bu ortamda henüz tamamlanmadı. Şimdilik yazılı mesaj gönderebilirsin.';
    case 'voice_transcription_disabled':
      return 'Sesli mesaj deşifresi şu an kapalı. Şimdilik yazılı mesaj gönderebilirsin.';
    default:
      return 'Sesli mesajını şu an güvenilir şekilde yazıya çeviremedim. İstersen daha kısa ve net tekrar gönderebilir veya metin olarak yazabilirsin.';
  }
}

function devError(devMsg) {
  return 'Sistem şu an isteği tamamlayamadı. Lütfen biraz sonra tekrar dener misin?';
}

module.exports = {
  fallback,
  conversationalReply,
  resolveS6BoundedReply,
  validateS6BoundedReplyText,
  resolveS6AdaptiveConversationReplyText,
  validateS6AdaptiveConversationReplyText,
  conversationGeneralChat,
  conversationHunger,
  conversationCraving,
  conversationMealIndecision,
  conversationDietGuiltOrRecovery,
  conversationLowEnergy,
  conversationMoraleLight,
  conversationLifestyleGeneral,
  conversationPhotoQuestionMissingImage,
  conversationPreviousPhotoContextUnavailable,
  conversationSocialRepair,
  boundaryMedical,
  boundaryMedicalUrgency,
  boundaryDisorderedEating,
  boundaryLegal,
  boundaryFinancial,
  boundaryCrisis,
  safetyBoundaryResponse,
  voiceFallbackHeardTranscript,
  voiceRetryUnclear,
  optoutConfirmed,
  onboardingHelp,
  profileSetupGuidance,
  profileClarification,
  profileSemanticModeRequired,
  profileUpdateSaved,
  profileSummary,
  inviteCodePrompt,
  inviteCodeOk,
  trialAccessActivated,
  accessNotStartedPrompt,
  accessExpiredPrompt,
  accessRenewed,
  inviteCodeBad,
  weightOk,
  activityOk,
  sleepStartOk,
  sleepStartAlreadyOpen,
  sleepEndOk,
  sleepEndNoOpen,
  mealOk,
  mealClarification,
  mealEstimateClarification,
  mealPendingConfirmation,
  mealPendingConfirmed,
  mealPendingCancelled,
  pendingCorrectionRejected,
  pendingRetryRequested,
  pendingClarification,
  mealLifecycleUnrelatedReminder,
  mealDeleteOk,
  mealDeleteNone,
  mealCorrectionOk,
  mealCorrectionNeedsClarification,
  mealSemanticModeRequired,
  nutritionAnswer,
  noFoodSafe,
  reportDaily,
  reportWeekly,
  recoveryPlan,
  recommendationList,
  safetyMessage,
  devError,
  photoMealPending,
  photoMealNoFoodDetected,
  photoMealWaterDetected,
  photoMealAnalysisUnavailable,
  photoBusyGuardNotice,
  photoMealConfirmed,
  photoMealCancelled,
  noActivePendingAction,
  voiceTranscriptionUnavailable
};
