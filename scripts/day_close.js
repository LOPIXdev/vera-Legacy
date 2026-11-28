#!/usr/bin/env node
'use strict';

const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const dailyMod = require('../src/core/daily');
const reports = require('../src/modules/reports');
const memory = require('../src/modules/memory');
const dietitian = require('../src/modules/dietitian_review');
const time = require('../src/core/time_utils');
const profileMod = require('../src/modules/profile');
const ds = require('../src/core/datastore');

function dayClose(rootDir, userId, dateStr) {
  rootDir = rootDir || ROOT;
  userId = userId || 'default';
  dateStr = dateStr || time.localDateString();

  const goals = ds.readJsonRequired(profileMod.goalsPath(rootDir, userId));
  const d = dailyMod.load(rootDir, userId, dateStr, goals.targetCaloriesKcal);
  d.status = 'closed';
  d.closedAt = time.nowIso();
  dailyMod.recomputeTotals(d, {});
  dailyMod.save(rootDir, userId, dateStr, d);

  const dailyReport = reports.buildDailyReport(rootDir, userId, dateStr);
  dailyReport.status = 'closed';
  const md = reports.dailyReportMarkdown(dailyReport);
  const dailyReportFp = reports.writeDailyReportMarkdown(rootDir, userId, dateStr, md);

  const memPath = memory.update(rootDir, userId);

  const review = dietitian.buildReview(rootDir, userId, dateStr);
  const revMd = dietitian.reviewMarkdown(review);
  const revPath = dietitian.writeReviewMarkdown(rootDir, userId, review, revMd);

  return {
    dateStr,
    dailyReport: dailyReportFp,
    memoryFile: memPath,
    dietitianReview: revPath
  };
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
    const r = dayClose(ROOT, user, date);
    console.log('Day close complete.');
    console.log('  Date         :', r.dateStr);
    console.log('  Daily report :', r.dailyReport);
    console.log('  Memory file  :', r.memoryFile);
    console.log('  Dietitian rev:', r.dietitianReview);
  } catch (err) {
    console.error('[day_close] ' + err.message);
    process.exit(1);
  }
}

module.exports = { dayClose };
