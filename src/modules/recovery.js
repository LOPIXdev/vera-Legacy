'use strict';

function buildRecoveryPlan(currentDailyTotals, target) {
  const k = (currentDailyTotals && currentDailyTotals.caloriesInKcal) || 0;
  const t = target || 0;
  const excess = Math.max(0, k - t);
  const dailySpread = excess > 0 ? Math.round(excess / 3) : 0;

  return {
    excessKcal: excess,
    spreadDays: 3,
    dailyDeficitSuggestionKcal: dailySpread,
    suggestions: [
      'Yarin yaklasik 30-40 dk yuruyus eklemeyi dene.',
      'Bir sonraki ogunde tabaginin yarisi sebze, dortte biri protein, dortte biri tahil olsun.',
      'Su tuketimini artir, ogunler arasi atistirmayi azalt.',
      'Ac kalmadan, mantikli bir denge ile devam edelim.'
    ],
    notes: 'Asla cok dusuk kalori veya cezalandirici hareket onerme. Plan yumusak ve surdurulebilir olmali.'
  };
}

module.exports = { buildRecoveryPlan };
