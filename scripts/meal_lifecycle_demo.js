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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-meal-lifecycle-demo-'));
  copyDirSync(path.join(PROJECT_ROOT, 'config'), path.join(tmpDir, 'config'));
  fs.mkdirSync(path.join(tmpDir, 'auth'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(tmpDir, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(tmpDir, 'auth', 'linked_identities.json'), '[]\n');
  auth.createUser(tmpDir, 'Sandbox User', 'default');
  return tmpDir;
}

function readDaily(rootDir, dateStr) {
  const filePath = path.join(rootDir, 'users', 'default', 'data', 'daily', `${dateStr}.json`);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function runStep(rootDir, message, now, mealSemanticMode) {
  const result = processMessage({
    rootDir,
    userId: 'default',
    message,
    now,
    mealSemanticMode
  });
  console.log(`Input:    ${message}`);
  console.log(`Intent:   ${result.intent}`);
  console.log(`Response: ${result.responseText}`);
  console.log('');
}

function main() {
  const tmpDir = setupTmpRoot();
  const dateStr = '2026-05-11';

  try {
    console.log('VERA Step 5B — Meal Lifecycle Demo');
    console.log('==================================');
    console.log('WARNING: This demo uses a /tmp sandbox root and never touches live users/default data.');
    console.log(`Sandbox root: ${tmpDir}`);
    console.log('');

    runStep(tmpDir, 'öğlen tavuk pilav yedim çok büyük değildi', '2026-05-11T12:00:00Z', 'mock');
    runStep(tmpDir, 'o 300 değil 450 kalori olsun', '2026-05-11T12:01:00Z');
    runStep(tmpDir, 'onayla', '2026-05-11T12:02:00Z');
    runStep(tmpDir, 'tavuk değil hindi yaz', '2026-05-11T12:03:00Z');
    runStep(tmpDir, 'son yemeği sil', '2026-05-11T12:04:00Z');

    const daily = readDaily(tmpDir, dateStr);
    console.log('Daily snapshot:');
    console.log(JSON.stringify(daily, null, 2));
    console.log('');

    const report = reports.buildDailyReport(tmpDir, 'default', dateStr);
    console.log('Report snapshot:');
    console.log(JSON.stringify({
      meals: report.meals.length,
      caloriesInKcal: report.totals.caloriesInKcal
    }, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main();
}
