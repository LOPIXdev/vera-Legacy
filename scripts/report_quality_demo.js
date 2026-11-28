#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const auth = require('../src/modules/auth');
const reports = require('../src/modules/reports');
const { processMessage } = require('../src/core/message_processor');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const item of fs.readdirSync(src)) {
    const srcPath = path.join(src, item);
    const dstPath = path.join(dst, item);
    if (fs.statSync(srcPath).isDirectory()) copyDirSync(srcPath, dstPath);
    else fs.copyFileSync(srcPath, dstPath);
  }
}

function setupTmpRoot() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-report-quality-demo-'));
  copyDirSync(path.join(PROJECT_ROOT, 'config'), path.join(tmpDir, 'config'));
  fs.mkdirSync(path.join(tmpDir, 'auth'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(tmpDir, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(tmpDir, 'auth', 'linked_identities.json'), '[]\n');
  auth.createUser(tmpDir, 'Sandbox User', 'default');
  return tmpDir;
}

function printStep(title, message, result) {
  console.log(`--- ${title} ---`);
  if (message) console.log(`Girdi: ${message}`);
  console.log(result.responseText);
  console.log('');
}

function runMessage(rootDir, message, now, mealSemanticMode) {
  return processMessage({
    rootDir,
    userId: 'default',
    message,
    now,
    mealSemanticMode
  });
}

function main() {
  const tmpDir = setupTmpRoot();

  try {
    console.log('VERA Step 5C — Report Quality Demo');
    console.log('==================================');
    console.log('WARNING: Demo uses a temporary sandbox root under /tmp and does not mutate live auth/users/outbox/data files.');
    console.log(`Sandbox root: ${tmpDir}`);
    console.log('');

    const emptyReport = runMessage(tmpDir, 'rapor', '2026-05-11T09:00:00Z');
    printStep('Boş gün raporu', 'rapor', emptyReport);

    runMessage(tmpDir, 'kilo 92', '2026-05-08T07:30:00Z');
    runMessage(tmpDir, '6500 adım attım', '2026-05-08T18:00:00Z');
    runMessage(tmpDir, 'sabah 2 yumurta bir dilim ekmek yedim', '2026-05-08T08:00:00Z', 'mock');
    const corrected = runMessage(tmpDir, 'o 300 değil 450 kalori olsun', '2026-05-08T08:05:00Z');
    printStep('Kalori düzeltmesi', 'o 300 değil 450 kalori olsun', corrected);
    const correctedReport = runMessage(tmpDir, 'rapor', '2026-05-08T20:00:00Z');
    printStep('Düzeltilmiş öğün sonrası günlük rapor', 'rapor', correctedReport);

    const deleted = runMessage(tmpDir, 'son yemeği sil', '2026-05-08T20:05:00Z');
    printStep('Öğün silme', 'son yemeği sil', deleted);
    const deletedReport = runMessage(tmpDir, 'rapor', '2026-05-08T20:06:00Z');
    printStep('Soft-delete sonrası günlük rapor', 'rapor', deletedReport);

    runMessage(tmpDir, 'kilo 91.6', '2026-05-09T07:30:00Z');
    runMessage(tmpDir, 'öğlen 1 tavuk 1 pilav yedim', '2026-05-09T12:00:00Z', 'mock');
    runMessage(tmpDir, '5400 adım attım', '2026-05-09T19:00:00Z');
    runMessage(tmpDir, 'uyudum', '2026-05-09T23:40:00Z');
    runMessage(tmpDir, 'uyandım', '2026-05-10T07:10:00Z');
    runMessage(tmpDir, 'kilo 91.4', '2026-05-10T07:20:00Z');
    runMessage(tmpDir, 'akşam tavuk pilav yedim', '2026-05-10T19:00:00Z', 'mock');
    runMessage(tmpDir, '7200 adım attım', '2026-05-10T20:00:00Z');

    const weekly = reports.buildWeeklyReport(tmpDir, 'default', '2026-05-11');
    console.log('--- Haftalık rapor ---');
    const weeklyLines = [
      `Haftalık özet (${weekly.startDate} - ${weekly.endDate}):`,
      `- Ortalama kalori: ${weekly.mealLoggingDays ? Math.round(weekly.avgCalories) + ' kcal/gün' : 'Öğün kaydı yok'}`,
      `- Ortalama protein: ${weekly.mealLoggingDays ? Math.round(weekly.avgProtein) + ' g/gün' : 'Öğün kaydı yok'}`,
      `- Adım: ${weekly.activityDays ? 'toplam ' + weekly.totalSteps + ', ortalama ' + Math.round(weekly.avgSteps) + '/gün' : 'Aktivite kaydı yok'}`,
      `- Öğün düzeni: ${weekly.mealLoggingDays}/${weekly.days.length} gün`,
      `- Kilo değişimi: ${weekly.weightChangeKg != null ? weekly.weightChangeKg.toFixed(1) + ' kg' : 'Yeterli kilo verisi yok'}`,
      `- Durum: ${weekly.statusLine}`
    ];
    if (weekly.missingDataNote) weeklyLines.push(`- Eksik veri notu: ${weekly.missingDataNote}`);
    if (weekly.suggestion) weeklyLines.push(`- Kısa öneri: ${weekly.suggestion}`);
    console.log(weeklyLines.join('\n'));
    console.log('');
    console.log('=== Demo done ===');
  } finally {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[report_quality_demo] ' + (err.stack || err.message));
    process.exit(1);
  }
}
