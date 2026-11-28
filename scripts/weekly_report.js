#!/usr/bin/env node
'use strict';

const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const reports = require('../src/modules/reports');
const time = require('../src/core/time_utils');

function buildWeekly(rootDir, userId, dateStr) {
  rootDir = rootDir || ROOT;
  userId = userId || 'default';
  const w = reports.buildWeeklyReport(rootDir, userId, dateStr);
  const md = reports.weeklyReportMarkdown(w);
  const fp = reports.writeWeeklyReportMarkdown(rootDir, userId, w, md);
  return { weekly: w, file: fp };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let user = 'default', date = null, now = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--user') user = args[++i];
    else if (args[i] === '--date') date = args[++i];
    else if (args[i] === '--now') now = args[++i];
  }
  if (now) time.setNowOverride(now);
  try {
    const r = buildWeekly(ROOT, user, date);
    console.log('Weekly report:', r.file);
  } catch (err) {
    console.error('[weekly_report] ' + err.message);
    process.exit(1);
  }
}

module.exports = { buildWeekly };
