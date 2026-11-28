'use strict';

const path = require('path');
const fs = require('fs');
const ds = require('../core/datastore');
const daily = require('../core/daily');
const time = require('../core/time_utils');
const profile = require('./profile');

function reportsDir(rootDir, userId, kind) {
  return path.join(rootDir, 'users', userId, 'reports', kind);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function roundNumber(value) {
  return Math.round(Number(value) || 0);
}

function formatInt(value) {
  return new Intl.NumberFormat('tr-TR', {
    maximumFractionDigits: 0
  }).format(roundNumber(value));
}

function formatOneDecimal(value) {
  return new Intl.NumberFormat('tr-TR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  }).format(Number(value) || 0);
}

function formatSignedOneDecimal(value) {
  if (value == null || !Number.isFinite(value)) return null;
  const abs = formatOneDecimal(Math.abs(value));
  return `${value >= 0 ? '+' : '-'}${abs}`;
}

function humanMealType(value) {
  const map = {
    breakfast: 'kahvaltı',
    lunch: 'öğle',
    dinner: 'akşam',
    snack: 'ara öğün',
    meal: 'öğün'
  };
  return map[value] || 'öğün';
}

function joinTurkishList(items) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} ve ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} ve ${list[list.length - 1]}`;
}

function buildSleepDisplay(sleep) {
  if (!sleep || !sleep.durationMinutes) return null;
  const window = time.formatSleepWindow(sleep.sleepStartAt, sleep.sleepEndAt);
  const duration = time.formatDurationMinutesHuman(sleep.durationMinutes, { locale: 'tr', compact: false });
  return {
    window,
    duration,
    text: window ? `${window} (${duration})` : duration
  };
}

function summarizeMeals(meals) {
  const src = Array.isArray(meals) ? meals : [];
  const activeMeals = [];
  let deletedMealCount = 0;
  let correctedMealCount = 0;
  let correctionCount = 0;
  let totalKcal = 0;
  let totalProteinG = 0;
  let totalCarbsG = 0;
  let totalFatG = 0;

  for (const meal of src) {
    if (!meal) continue;
    const corrections = Array.isArray(meal.corrections) ? meal.corrections : [];
    if (corrections.length) {
      correctedMealCount += 1;
      correctionCount += corrections.length;
    }
    if (meal.deletedAt) {
      deletedMealCount += 1;
      continue;
    }
    activeMeals.push(meal);
    totalKcal += meal.totalKcal || 0;
    totalProteinG += meal.totalProteinG || 0;
    totalCarbsG += meal.totalCarbsG || 0;
    totalFatG += meal.totalFatG || 0;
  }

  return {
    activeMeals,
    activeMealCount: activeMeals.length,
    deletedMealCount,
    correctedMealCount,
    correctionCount,
    totalKcal: roundNumber(totalKcal),
    totalProteinG: roundNumber(totalProteinG),
    totalCarbsG: roundNumber(totalCarbsG),
    totalFatG: roundNumber(totalFatG)
  };
}

function hasActivityData(activity) {
  return !!(activity && (activity.steps || activity.walkingMinutes));
}

function collectAvailableSignals(report) {
  const signals = [];
  if (report.mealStats && report.mealStats.activeMealCount) signals.push('meal');
  if (report.weightKg != null) signals.push('weight');
  if (hasActivityData(report.activity)) signals.push('activity');
  if (report.sleepDisplay) signals.push('sleep');
  return signals;
}

function buildMissingFields(report) {
  const missing = [];
  if (!report.mealStats.activeMealCount) missing.push('öğün');
  if (report.weightKg == null) missing.push('kilo');
  if (!hasActivityData(report.activity)) missing.push('aktivite');
  if (!report.sleepDisplay) missing.push('uyku');
  return missing;
}

function buildMissingDataNote(report) {
  if (report.dataCompleteness.emptyDay) {
    return 'Bugün için henüz öğün, kilo, aktivite veya uyku kaydı yok.';
  }
  if (!report.dataCompleteness.missingFields.length) return null;
  return `Bugün ${joinTurkishList(report.dataCompleteness.missingFields)} kaydı görünmüyor.`;
}

function buildDailySuggestion(report) {
  const calories = report.totals.caloriesInKcal || 0;
  const protein = report.totals.proteinG || 0;
  const target = report.targetCaloriesKcal || 0;
  const proteinTarget = report.proteinTargetG || 0;

  if (report.dataCompleteness.emptyDay) {
    return 'Bugün ilk kayıt için bir öğün, kilo veya kısa aktivite bilgisi ekleyebilirsin.';
  }
  if (!report.mealStats.activeMealCount) {
    return 'Bir öğün eklersen günün enerji tarafı daha net görünür.';
  }
  if (target > 0 && calories >= target + 300) {
    return 'Bugünkü kayıtları yaklaşık değerler olarak düşün; porsiyonları net yazarsan tahmin daha iyi olur.';
  }
  if (proteinTarget > 0 && protein > 0 && protein < Math.round(proteinTarget * 0.6)) {
    return 'Bir sonraki öğünde protein kaynağını biraz daha net yazman raporu iyileştirir.';
  }
  if (proteinTarget > 0 && protein === 0) {
    return 'Bir sonraki öğünde protein kaynağını yazarsan özet daha dengeli görünür.';
  }
  if (!report.dataCompleteness.hasActivity) {
    return 'Kısa bir yürüyüş veya adım bilgisi eklersen hareket tarafı daha iyi görünür.';
  }
  if (!report.dataCompleteness.hasSleep) {
    return 'Uyku süreni de yazarsan günlük dengeyi daha net takip edebilirim.';
  }
  if (!report.dataCompleteness.hasWeight) {
    return 'Ara sıra kilo kaydı eklersen günlük özetleri birbirine bağlamak kolaylaşır.';
  }
  return 'Gün içinde kayıtları küçük parçalar halinde eklemek raporu daha net yapar.';
}

function buildSignalOnlyStatus(report) {
  const signals = collectAvailableSignals(report);
  if (signals.length === 1) {
    if (signals[0] === 'weight') {
      return 'Kilo kaydı alındı; günün diğer parçaları eklendikçe özet netleşir.';
    }
    if (signals[0] === 'activity') {
      return 'Hareket kaydı alındı; günün diğer kayıtları geldikçe tablo netleşir.';
    }
    if (signals[0] === 'sleep') {
      return 'Uyku kaydı alındı; gün içi kayıtlar geldikçe tablo netleşir.';
    }
  }
  return 'Bugün bazı kayıtlar var; öğün bilgisi geldikçe özet daha net olur.';
}

function buildDailyInsight(report) {
  const target = report.targetCaloriesKcal || 0;
  const calories = report.totals.caloriesInKcal || 0;
  const protein = report.totals.proteinG || 0;
  const steps = report.totals.steps || 0;

  if (report.dataCompleteness.emptyDay) {
    return 'Bugün için henüz yeterli kayıt yok.';
  }
  if (!report.mealStats.activeMealCount && !report.dataCompleteness.emptyDay) {
    return buildSignalOnlyStatus(report);
  }
  if (report.flags && report.flags.cheatDetected) {
    return 'Kalori toplamı bugün hedefin belirgin üstünde görünüyor.';
  }
  if (report.flags && report.flags.lowCalorieRisk) {
    return 'Kalori toplamı bugün düşük görünüyor; kayıtlar tamamlandıkça tablo netleşir.';
  }
  if (report.flags && report.flags.highDeficitRisk) {
    return 'Bugünkü toplam alım hedefin oldukça altında görünüyor.';
  }
  if (target > 0) {
    const delta = calories - target;
    if (Math.abs(delta) <= 150) {
      return 'Kalori toplamı bugün hedefe yakın görünüyor.';
    }
    if (delta < -150) {
      return report.flags && report.flags.incompleteDay
        ? 'Kalori toplamı düşük görünüyor; birkaç kayıt daha geldikçe tablo netleşir.'
        : 'Kalori toplamı bugün hedefin altında görünüyor.';
    }
    if (delta > 150) {
      return 'Kalori toplamı bugün hedefin üstünde görünüyor.';
    }
  }
  if (report.stepTarget && steps >= report.stepTarget) {
    return 'Hareket tarafı bugün düzenli görünüyor.';
  }
  if (report.proteinTargetG && protein >= report.proteinTargetG) {
    return 'Protein alımı bugün güçlü görünüyor.';
  }
  return 'Günlük kayıtlar dengeli görünüyor.';
}

function buildActivityLine(report) {
  const steps = report.totals.steps || 0;
  const walkingMinutes = report.totals.walkingMinutes || 0;
  if (!steps && !walkingMinutes) return 'Bugün için aktivite kaydı yok';
  if (steps && walkingMinutes) return `${formatInt(steps)} adım, ${formatInt(walkingMinutes)} dk yürüyüş`;
  if (steps) return `${formatInt(steps)} adım`;
  return `${formatInt(walkingMinutes)} dk yürüyüş`;
}

function buildWeightLine(weightKg) {
  return weightKg != null ? `${formatOneDecimal(weightKg)} kg` : 'Kilo kaydı yok';
}

function buildDailyReportWithProfile(rootDir, userId, dateStr, profileState) {
  const goals = profileState.effectiveGoals;
  const d = cloneJson(daily.load(rootDir, userId, dateStr, goals.targetCaloriesKcal));
  const mealStats = summarizeMeals(d.meals);
  const totals = Object.assign({}, d.totals, {
    caloriesInKcal: mealStats.totalKcal,
    proteinG: mealStats.totalProteinG,
    carbsG: mealStats.totalCarbsG,
    fatG: mealStats.totalFatG
  });
  const sleepDisplay = buildSleepDisplay(d.sleep);
  const hasWeight = d.weightKg != null;
  const hasActivity = hasActivityData(d.activity);
  const hasSleep = !!sleepDisplay;
  const hasAnySignal = hasWeight || hasActivity || hasSleep || mealStats.activeMealCount > 0;

  const report = Object.assign({}, d, {
    meals: mealStats.activeMeals,
    totals,
    targetCaloriesKcal: goals.targetCaloriesKcal,
    proteinTargetG: goals.proteinTargetG,
    stepTarget: goals.stepTarget,
    sleepTargetHours: goals.sleepTargetHours,
    mealStats,
    sleepDisplay,
    calorieDeltaKcal: goals.targetCaloriesKcal != null ? totals.caloriesInKcal - goals.targetCaloriesKcal : null
  });

  report.dataCompleteness = {
    hasWeight,
    hasActivity,
    hasSleep,
    hasMeals: mealStats.activeMealCount > 0,
    emptyDay: !hasAnySignal,
    missingFields: []
  };
  report.dataCompleteness.missingFields = buildMissingFields(report);
  report.activitySummaryLine = buildActivityLine(report);
  report.weightSummaryLine = buildWeightLine(report.weightKg);
  report.missingDataNote = buildMissingDataNote(report);
  report.statusLine = buildDailyInsight(report);
  report.suggestion = buildDailySuggestion(report);

  return report;
}

function buildDailyReport(rootDir, userId, dateStr) {
  const profileState = profile.load(rootDir, userId);
  return buildDailyReportWithProfile(rootDir, userId, dateStr, profileState);
}

function dailyReportMarkdown(report) {
  const r = report;
  const lines = [];
  lines.push(`# VERA Günlük Rapor - ${r.date}`);
  lines.push('');
  lines.push('## Özet');
  lines.push(`- Kalori: ${formatInt(r.totals.caloriesInKcal || 0)} / ${formatInt(r.targetCaloriesKcal || 0)} kcal`);
  lines.push(`- Protein: ${formatInt(r.totals.proteinG || 0)} g`);
  lines.push(`- Öğün sayısı: ${r.mealStats.activeMealCount}`);
  lines.push(`- Hareket: ${r.activitySummaryLine}`);
  lines.push(`- Uyku: ${r.sleepDisplay ? r.sleepDisplay.text : 'Uyku kaydı yok'}`);
  lines.push(`- Son kilo: ${r.weightSummaryLine}`);
  lines.push(`- Durum: ${r.statusLine}`);
  if (r.missingDataNote) {
    lines.push(`- Eksik veri notu: ${r.missingDataNote}`);
  }
  if (r.suggestion) {
    lines.push(`- Kısa öneri: ${r.suggestion}`);
  }
  lines.push('');
  lines.push('## Öğünler');
  if (!r.meals || !r.meals.length) {
    lines.push('- Bugün için öğün kaydı yok.');
  } else {
    for (const m of r.meals) {
      const summary = m.summary || m.rawText || '-';
      const approx = m.uncertain ? ' (yaklaşık)' : '';
      lines.push(`- ${humanMealType(m.mealType)}: ${formatInt(m.totalKcal || 0)} kcal, ${formatInt(m.totalProteinG || 0)} g protein${approx} | ${summary}`);
    }
  }
  lines.push('');
  lines.push('## Notlar');
  const notes = [];
  if (r.mealStats.correctedMealCount > 0) {
    notes.push(`${r.mealStats.correctedMealCount} öğünde toplam ${r.mealStats.correctionCount} düzeltme var.`);
  }
  if (r.mealStats.deletedMealCount > 0) {
    notes.push(`${r.mealStats.deletedMealCount} silinmiş öğün toplamların dışında bırakıldı.`);
  }
  if (r.flags && r.flags.cheatDetected) notes.push('Kalori alımı cheat eşiğinin üstünde.');
  if (r.flags && r.flags.lowCalorieRisk) notes.push('Düşük kalori riski işaretlendi.');
  if (r.flags && r.flags.highDeficitRisk) notes.push('Yüksek kalori açığı riski işaretlendi.');
  if (!notes.length) {
    lines.push('- Ek not yok.');
  } else {
    for (const note of notes) lines.push(`- ${note}`);
  }
  lines.push('');
  return lines.join('\n');
}

function writeDailyReportMarkdown(rootDir, userId, dateStr, md) {
  const dir = reportsDir(rootDir, userId, 'daily');
  ds.ensureDir(dir);
  const fp = path.join(dir, `${dateStr}.md`);
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, md, 'utf8');
  fs.renameSync(tmp, fp);
  return fp;
}

function buildWeeklyMissingDataNote(weekly) {
  if (!weekly.daysWithAnyData) {
    return 'Bu hafta henüz kayıt görünmüyor.';
  }
  const missing = [];
  if (!weekly.mealLoggingDays) missing.push('öğün');
  if (!weekly.activityDays) missing.push('aktivite');
  if (!weekly.sleepDays) missing.push('uyku');
  if (weekly.weightEntries.length < 2) missing.push('kilo');
  if (!missing.length) return null;
  return `Bu hafta ${joinTurkishList(missing)} kaydı daha az görünüyor.`;
}

function buildWeeklySuggestion(weekly) {
  if (!weekly.daysWithAnyData) {
    return 'Haftayı daha net görmek için birkaç güne öğün, kilo veya adım kaydı ekleyebilirsin.';
  }
  if (weekly.mealLoggingDays <= 2) {
    return 'Öğün kayıtlarını haftaya biraz daha yayarsan özet daha dengeli görünür.';
  }
  if (!weekly.activityDays) {
    return 'Hafta içine kısa yürüyüş veya adım bilgisi eklersen hareket tarafı daha net görünür.';
  }
  if (weekly.sleepDays <= 1) {
    return 'Birkaç gün uyku süreni de eklersen haftalık denge daha net görünür.';
  }
  if (weekly.weightEntries.length < 2) {
    return 'Hafta başı ve sonu gibi iki kilo kaydı eğilimi daha net gösterir.';
  }
  if (weekly.avgCalories > 0 && weekly.targetCaloriesKcal > 0 && weekly.avgCalories >= weekly.targetCaloriesKcal + 200) {
    return 'Porsiyonları biraz daha net yazman haftalık kalori ortalamasını iyileştirir.';
  }
  return null;
}

function buildWeeklyInsight(weekly) {
  if (!weekly.daysWithAnyData) {
    return 'Bu hafta için henüz yeterli veri yok.';
  }
  if (weekly.mealLoggingDays <= 2) {
    return 'Bu hafta öğün kayıtları az olduğu için kalori ortalaması sadece genel bir fikir veriyor.';
  }
  if (weekly.avgCalories > 0 && weekly.targetCaloriesKcal > 0) {
    const delta = weekly.avgCalories - weekly.targetCaloriesKcal;
    if (delta > 200) {
      return 'Haftalık kalori ortalaması hedefin üstünde görünüyor.';
    }
    if (delta < -250) {
      return weekly.mealLoggingDays < 5
        ? 'Kalori ortalaması düşük görünüyor; birkaç kayıt daha olsaydı tablo daha net olurdu.'
        : 'Haftalık kalori ortalaması hedefin altında görünüyor.';
    }
  }
  if (weekly.activityDays >= 4 && weekly.avgSteps >= weekly.stepTarget) {
    return 'Hareket tarafı hafta boyunca düzenli görünüyor.';
  }
  if (weekly.weightChangeKg != null && weekly.weightChangeKg <= -0.4 && weekly.mealLoggingDays >= 4) {
    return 'Kilo tarafında aşağı yönlü bir hareket görünüyor.';
  }
  return 'Hafta genelinde kayıt düzeni dengeli görünüyor.';
}

function buildWeeklyReport(rootDir, userId, refDateStr) {
  const profileState = profile.load(rootDir, userId);
  const goals = profileState.effectiveGoals;
  const dates = time.lastNDates(7, refDateStr);
  const days = dates.map(dateStr => buildDailyReportWithProfile(rootDir, userId, dateStr, profileState));

  let totalCalories = 0;
  let totalProtein = 0;
  let totalSteps = 0;
  let totalWalkingMinutes = 0;
  let totalSleepMinutes = 0;
  let mealLoggingDays = 0;
  let activityDays = 0;
  let sleepDays = 0;
  let daysWithAnyData = 0;
  let cheatDays = 0;
  let lowDays = 0;
  let correctionCount = 0;
  let deletedMealCount = 0;
  const weightEntries = [];

  for (const day of days) {
    if (!day.dataCompleteness.emptyDay) daysWithAnyData += 1;
    if (day.mealStats.activeMealCount > 0) {
      mealLoggingDays += 1;
      totalCalories += day.totals.caloriesInKcal || 0;
      totalProtein += day.totals.proteinG || 0;
    }
    if (hasActivityData(day.activity)) {
      activityDays += 1;
      totalSteps += day.totals.steps || 0;
      totalWalkingMinutes += day.totals.walkingMinutes || 0;
    }
    if (day.sleepDisplay) {
      sleepDays += 1;
      totalSleepMinutes += day.totals.sleepMinutes || 0;
    }
    if (day.weightKg != null) {
      weightEntries.push({ date: day.date, weightKg: day.weightKg });
    }
    if (day.flags && day.flags.cheatDetected) cheatDays += 1;
    if (day.flags && day.flags.lowCalorieRisk) lowDays += 1;
    correctionCount += day.mealStats.correctionCount;
    deletedMealCount += day.mealStats.deletedMealCount;
  }

  const firstWeight = weightEntries.length ? weightEntries[0].weightKg : null;
  const lastWeight = weightEntries.length ? weightEntries[weightEntries.length - 1].weightKg : null;
  const weekly = {
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    days,
    daysWithAnyData,
    mealLoggingDays,
    activityDays,
    sleepDays,
    weightEntries,
    avgCalories: mealLoggingDays ? totalCalories / mealLoggingDays : 0,
    avgProtein: mealLoggingDays ? totalProtein / mealLoggingDays : 0,
    totalSteps,
    avgSteps: activityDays ? totalSteps / activityDays : 0,
    totalWalkingMinutes,
    totalSleepMinutes,
    avgSleepHours: sleepDays ? (totalSleepMinutes / sleepDays) / 60 : 0,
    weightChangeKg: weightEntries.length >= 2 ? (lastWeight - firstWeight) : null,
    cheatDays,
    lowCalorieDays: lowDays,
    correctionCount,
    deletedMealCount,
    targetCaloriesKcal: goals.targetCaloriesKcal,
    proteinTargetG: goals.proteinTargetG,
    stepTarget: goals.stepTarget,
    bestSignal: activityDays >= 4 && (activityDays ? totalSteps / activityDays : 0) >= goals.stepTarget
      ? 'Hareket düzeni'
      : mealLoggingDays >= 5
        ? 'Öğün kaydı düzeni'
        : 'Takip devam ediyor',
    mainImprovementArea: mealLoggingDays < 4
      ? 'Öğün kaydı tutarlılığı'
      : activityDays < 3
        ? 'Aktivite kaydı düzeni'
        : 'Mevcut düzeni korumak'
  };

  weekly.mealLoggingConsistency = {
    daysLogged: mealLoggingDays,
    totalDays: days.length
  };
  weekly.missingDataNote = buildWeeklyMissingDataNote(weekly);
  weekly.statusLine = buildWeeklyInsight(weekly);
  weekly.suggestion = buildWeeklySuggestion(weekly);

  return weekly;
}

function weeklyReportMarkdown(weekly) {
  const lines = [];
  lines.push(`# VERA Haftalık Rapor - ${weekly.startDate} / ${weekly.endDate}`);
  lines.push('');
  lines.push('## Özet');
  lines.push(`- Dönem: ${weekly.startDate} - ${weekly.endDate}`);
  lines.push(`- Ortalama kalori: ${weekly.mealLoggingDays ? `${formatInt(weekly.avgCalories)} kcal/gün` : 'Öğün kaydı yok'}`);
  lines.push(`- Ortalama protein: ${weekly.mealLoggingDays ? `${formatInt(weekly.avgProtein)} g/gün` : 'Öğün kaydı yok'}`);
  lines.push(`- Adım: ${weekly.activityDays ? `toplam ${formatInt(weekly.totalSteps)}, ortalama ${formatInt(weekly.avgSteps)} / gün` : 'Aktivite kaydı yok'}`);
  lines.push(`- Öğün kaydı düzeni: ${weekly.mealLoggingDays}/${weekly.mealLoggingConsistency.totalDays} gün`);
  lines.push(`- Kilo değişimi: ${weekly.weightChangeKg != null ? `${formatSignedOneDecimal(weekly.weightChangeKg)} kg` : 'Yeterli kilo verisi yok'}`);
  lines.push(`- Durum: ${weekly.statusLine}`);
  if (weekly.missingDataNote) {
    lines.push(`- Eksik veri notu: ${weekly.missingDataNote}`);
  }
  if (weekly.suggestion) {
    lines.push(`- Kısa öneri: ${weekly.suggestion}`);
  }
  lines.push('');
  lines.push('## Notlar');
  lines.push(`- Veri olan gün sayısı: ${weekly.daysWithAnyData}/${weekly.days.length}`);
  lines.push(`- Uyku kaydı olan gün: ${weekly.sleepDays}/${weekly.days.length}`);
  lines.push(`- Düzeltme sayısı: ${weekly.correctionCount}`);
  lines.push(`- Silinen öğün sayısı: ${weekly.deletedMealCount}`);
  lines.push(`- Cheat işaretli gün: ${weekly.cheatDays}`);
  lines.push(`- Düşük kalori riskli gün: ${weekly.lowCalorieDays}`);
  lines.push('');
  return lines.join('\n');
}

function writeWeeklyReportMarkdown(rootDir, userId, weekly, md) {
  const dir = reportsDir(rootDir, userId, 'weekly');
  ds.ensureDir(dir);
  const fp = path.join(dir, `${weekly.endDate}.md`);
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, md, 'utf8');
  fs.renameSync(tmp, fp);
  return fp;
}

const RENDERER_BOUND_PERIOD_KINDS = new Set(['specific_day', 'specific_week', 'date_range']);
const RENDERER_CURRENT_PERIOD_KINDS = new Set(['current_day', 'current_week']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RENDERER_SAFE_NO_DATA_RP13_REASONS = new Set([
  'no_data',
  'data_missing'
]);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeRendererEvidenceToken(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const sliced = text.slice(0, 96);
  for (let i = 0; i < sliced.length; i += 1) {
    const code = sliced.charCodeAt(i);
    const ok = (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || sliced[i] === '_'
      || sliced[i] === ':'
      || sliced[i] === '-';
    if (!ok) return null;
  }
  return sliced;
}

function isValidIsoDateString(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime())
    && date.toISOString().slice(0, 10) === value;
}

function compareIsoDateStrings(a, b) {
  if (!isValidIsoDateString(a) || !isValidIsoDateString(b)) return null;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function rendererPeriodSource(kind, startDate, endDate, provenance, safetyStatus, currentPeriodExplicit, derivedFromRequestedPeriod) {
  return {
    kind,
    startDate,
    endDate,
    provenance,
    safetyStatus,
    currentPeriodExplicit,
    derivedFromRequestedPeriod
  };
}

function missingRendererPeriodSource() {
  return rendererPeriodSource('none', null, null, 'none', 'missing', false, false);
}

function unsafeRendererPeriodSource() {
  return rendererPeriodSource('none', null, null, 'none', 'unsafe', false, false);
}

function resolveRendererPeriodContractInput(input) {
  const source = isPlainObject(input) ? input : {};
  const decision = isPlainObject(source.decision) ? source.decision : null;
  if (isPlainObject(source.reportContractEvidence)) return source.reportContractEvidence;
  if (decision && isPlainObject(decision.reportContractEvidence)) return decision.reportContractEvidence;
  if (isPlainObject(source.reportTargetEvidence)
      || isPlainObject(source.requestedPeriod)
      || isPlainObject(source.reportIntentEvidence)
      || isPlainObject(source.reportCandidateEvidence)
      || isPlainObject(source.rp13PromotionEligibility)) {
    return source;
  }
  return null;
}

function resolveRendererPeriodTargetKind(contract) {
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence)
    ? contract.reportCandidateEvidence
    : {};
  const target = isPlainObject(contract && contract.reportTargetEvidence)
    ? contract.reportTargetEvidence
    : {};
  const kind = candidate.targetKind || target.targetKind;
  return kind === 'daily' || kind === 'weekly' ? kind : 'unknown';
}

function rendererPeriodMatchesTarget(periodKind, targetKind) {
  if (targetKind === 'daily') {
    return periodKind === 'specific_day' || periodKind === 'current_day' || periodKind === 'date_range';
  }
  if (targetKind === 'weekly') {
    return periodKind === 'specific_week' || periodKind === 'current_week' || periodKind === 'date_range';
  }
  return false;
}

function rp13FalseReasonAllowsSafeRendererSource(rp13) {
  if (!isPlainObject(rp13) || rp13.eligible === true) return false;
  const reason = normalizeRendererEvidenceToken(rp13.reason);
  if (!reason || !RENDERER_SAFE_NO_DATA_RP13_REASONS.has(reason)) return false;

  const blockers = Array.isArray(rp13.promotionBlockers) ? rp13.promotionBlockers : [];
  for (const blocker of blockers) {
    const token = normalizeRendererEvidenceToken(blocker);
    if (!token || !RENDERER_SAFE_NO_DATA_RP13_REASONS.has(token)) return false;
  }

  return true;
}

function rendererHasUnsafeUpstreamEvidence(contract) {
  const rp13 = isPlainObject(contract && contract.rp13PromotionEligibility)
    ? contract.rp13PromotionEligibility
    : null;
  const candidate = isPlainObject(contract && contract.reportCandidateEvidence)
    ? contract.reportCandidateEvidence
    : null;
  const intent = isPlainObject(contract && contract.reportIntentEvidence)
    ? contract.reportIntentEvidence
    : null;

  if (!rp13) return true;
  if (rp13.eligible === true) {
    if (Array.isArray(rp13.promotionBlockers) && rp13.promotionBlockers.length > 0) return true;
  } else if (!rp13FalseReasonAllowsSafeRendererSource(rp13)) {
    return true;
  }
  if (rp13.rawSignalOnly === true || rp13.explicitNonReport === true) return true;
  if (rp13.targetValidationStatus !== 'validated') return true;
  if (rp13.intentStrength !== 'strong_coherent_report_intent') return true;

  if (!candidate) return true;
  if (candidate.candidateKind !== 'validated') return true;
  if (candidate.candidateValidationStatus !== 'valid') return true;
  if (candidate.candidateSuppressed === true) return true;
  if (candidate.targetValidationStatus !== 'validated') return true;

  if (!intent) return true;
  if (intent.rawSignalOnly === true || intent.explicitNonReport === true) return true;
  if (intent.targetIntentStrength !== 'strong_coherent_report_intent') return true;

  return false;
}

function deriveBoundRendererPeriodSource(period, targetKind) {
  if (!RENDERER_BOUND_PERIOD_KINDS.has(period.kind)) return unsafeRendererPeriodSource(period.kind);
  if (period.periodBindingStatus !== 'bound') return unsafeRendererPeriodSource(period.kind);
  if (period.periodAnchorAbsent === true) return unsafeRendererPeriodSource(period.kind);
  if (period.isCurrentPeriodExplicit === true) return unsafeRendererPeriodSource(period.kind);
  if (!rendererPeriodMatchesTarget(period.kind, targetKind)) return unsafeRendererPeriodSource(period.kind);
  if (!isValidIsoDateString(period.startDate) || !isValidIsoDateString(period.endDate)) {
    return unsafeRendererPeriodSource(period.kind);
  }
  if (compareIsoDateStrings(period.startDate, period.endDate) > 0) {
    return unsafeRendererPeriodSource(period.kind);
  }
  if (period.kind === 'specific_day' && period.startDate !== period.endDate) {
    return unsafeRendererPeriodSource(period.kind);
  }
  return rendererPeriodSource(
    period.kind,
    period.startDate,
    period.endDate,
    'derived_from_requested_period',
    'safe',
    false,
    true
  );
}

function deriveCurrentRendererPeriodSource(period, targetKind, currentDateStr) {
  if (!RENDERER_CURRENT_PERIOD_KINDS.has(period.kind)) return unsafeRendererPeriodSource(period.kind);
  if (period.periodBindingStatus !== 'current_explicit') return unsafeRendererPeriodSource(period.kind);
  if (period.isCurrentPeriodExplicit !== true) return unsafeRendererPeriodSource(period.kind);
  if (period.periodAnchorAbsent === true) return unsafeRendererPeriodSource(period.kind);
  if (!rendererPeriodMatchesTarget(period.kind, targetKind)) return unsafeRendererPeriodSource(period.kind);
  if (!isValidIsoDateString(currentDateStr)) return unsafeRendererPeriodSource(period.kind);

  const startDate = period.kind === 'current_week'
    ? time.addDaysLocal(currentDateStr, -6)
    : currentDateStr;
  return rendererPeriodSource(
    period.kind,
    startDate,
    currentDateStr,
    'explicit_current',
    'safe',
    true,
    false
  );
}

function deriveRendererPeriodSourceFromContract(input) {
  const contract = resolveRendererPeriodContractInput(input);
  const source = isPlainObject(input) ? input : {};
  const currentDateStr = source.currentDateStr;
  let rendererPeriodSource = missingRendererPeriodSource();

  if (isPlainObject(contract)) {
    const period = isPlainObject(contract.requestedPeriod) ? contract.requestedPeriod : null;
    const targetKind = resolveRendererPeriodTargetKind(contract);

    if (!period) {
      const rp13 = isPlainObject(contract.rp13PromotionEligibility)
        ? contract.rp13PromotionEligibility
        : null;
      rendererPeriodSource = rp13 && rp13.eligible !== true
        ? unsafeRendererPeriodSource()
        : missingRendererPeriodSource();
    } else if (rendererHasUnsafeUpstreamEvidence(contract)) {
      rendererPeriodSource = unsafeRendererPeriodSource(period.kind);
    } else if (RENDERER_BOUND_PERIOD_KINDS.has(period.kind)) {
      rendererPeriodSource = deriveBoundRendererPeriodSource(period, targetKind);
    } else if (RENDERER_CURRENT_PERIOD_KINDS.has(period.kind)) {
      rendererPeriodSource = deriveCurrentRendererPeriodSource(period, targetKind, currentDateStr);
    } else {
      rendererPeriodSource = unsafeRendererPeriodSource(period.kind);
    }
  }

  const reportContractEvidence = isPlainObject(contract) ? cloneJson(contract) : {};
  reportContractEvidence.rendererPeriodSource = rendererPeriodSource;

  return {
    ok: rendererPeriodSource.safetyStatus === 'safe',
    safetyStatus: rendererPeriodSource.safetyStatus,
    rendererPeriodSource,
    reportContractEvidence
  };
}

module.exports = {
  reportsDir,
  buildDailyReport,
  buildSleepDisplay,
  dailyReportMarkdown,
  writeDailyReportMarkdown,
  buildWeeklyReport,
  weeklyReportMarkdown,
  writeWeeklyReportMarkdown,
  deriveRendererPeriodSourceFromContract
};
