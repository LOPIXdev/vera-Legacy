'use strict';

const path = require('path');
const ds = require('../core/datastore');

function loadTemplates(rootDir) {
  return ds.readJsonRequired(path.join(rootDir, 'config', 'meal_templates.json'));
}

const RECIPE_BANK = [
  { label: 'Yogurt + 1 dilim ekmek + domates', kcal: 230, proteinG: 12, light: true, highProtein: false },
  { label: '2 yumurta + 1 dilim ekmek + soguk yesil salata', kcal: 280, proteinG: 17, light: true, highProtein: true },
  { label: 'Izgara tavuk gogus 100g + bol salata', kcal: 280, proteinG: 33, light: true, highProtein: true },
  { label: 'Mercimek corbasi + 1 dilim ekmek', kcal: 320, proteinG: 14, light: true, highProtein: false },
  { label: 'Tavuklu bulgur pilavi (kucuk porsiyon)', kcal: 420, proteinG: 28, light: false, highProtein: true },
  { label: '1 kase yogurt + 1 muz + tarcin', kcal: 240, proteinG: 9, light: true, highProtein: false },
  { label: 'Kepekli makarna + ton baligi', kcal: 480, proteinG: 28, light: false, highProtein: true }
];

function buildRecommendations(rootDir, params) {
  const p = params || {};
  let pool = RECIPE_BANK.slice();
  if (p.targetKcal) {
    pool.sort((a, b) => Math.abs(a.kcal - p.targetKcal) - Math.abs(b.kcal - p.targetKcal));
  } else if (p.highProtein && p.light) {
    pool = pool.filter(r => r.highProtein && r.light);
  } else if (p.remainingKcal != null) {
    pool = pool.filter(r => r.kcal <= p.remainingKcal + 50);
    pool.sort((a, b) => b.proteinG - a.proteinG);
  } else {
    pool.sort((a, b) => b.proteinG - a.proteinG);
  }
  const items = pool.slice(0, 3);
  return items;
}

module.exports = { loadTemplates, buildRecommendations, RECIPE_BANK };
