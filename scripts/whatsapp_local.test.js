'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { offlineRuntime, runCommand, sendText, deliverMock } = require('./whatsapp_local');

const DAY = '2026-05-10';
const MEAL = 'Tavuk dürüm yedim';
const QUANTITY = '2 adet';

async function verify(runtime) {
  const auth = require('../src/modules/auth');
  const outbox = require('../src/modules/outbox');
  const reports = require('../src/modules/reports');
  const responses = require('../src/core/response_builder');
  const session = path.join(runtime, 'session');
  const dailyFile = path.join(session, 'users', 'demo', 'data', 'daily', `${DAY}.json`);
  const pendingFile = path.join(session, 'users', 'demo', 'data', 'pending_actions.json');
  const outboxFile = outbox.messagesPath(session);
  const output = [];
  const print = line => output.push(line);
  const enter = (...lines) => runCommand(['chat'], runtime, Readable.from(lines.map(line => `${line}\n`)), print);
  const file = name => fs.readFileSync(name, 'utf8');

  await enter('kilo 92.4', MEAL, 'rapor', '/çık');
  assert.match(output.join('\n'), /Kilon kaydedildi: 92\.4 kg\./);
  assert.match(output.join('\n'), /Tavuk dürüm için porsiyonu netleştirir misin\?/);
  const openReport = outbox.listOutboxMessages(session).at(-1);
  assert.match(openReport.text, /Günlük özet \(2026-05-10\)/);
  assert.match(openReport.text, /Kalori: 0 \/ 1900 kcal/);
  assert.match(openReport.text, /Öğün sayısı: 0/);
  assert.deepEqual(JSON.parse(file(dailyFile)).meals, []);
  const identityBytes = file(path.join(session, 'auth', 'linked_identities.json'));

  await enter(QUANTITY, 'rapor', 'evet', 'rapor', '/giden', '/çık');
  const transcript = output.join('\n');
  assert.match(transcript, /Onaylarsan kaydedeceğim/);
  assert.match(transcript, /Kaydettim: 2 adet Tavuk dürüm/);
  assert.match(transcript, /Kayıtlı öğünler · 2 adet Tavuk dürüm/);
  assert.match(transcript, /Yerel giden kutusu · 7 yanıt/);
  assert.equal(file(path.join(session, 'auth', 'linked_identities.json')), identityBytes);
  const rows = outbox.listOutboxMessages(session);
  assert.equal(rows.length, 7);
  assert.equal(new Set(rows.map(row => row.context.inReplyToMessageId)).size, 7);
  assert.ok(rows.every(row => row.to === 'demo-inbox' && row.localOnly && row.status === 'sent_mock' && row.providerMessageId === null));
  assert.match(rows[4].text, /Öğün sayısı: 0/);
  assert.match(rows[4].text, /Kalori: 0 \/ 1900 kcal/);
  const day = JSON.parse(file(dailyFile));
  const report = reports.buildDailyReport(session, 'demo', DAY);
  assert.equal(day.date, DAY);
  assert.equal(day.weightKg, 92.4);
  assert.equal(day.meals.length, 1);
  assert.equal(day.totals.caloriesInKcal, 330);
  assert.equal(day.totals.proteinG, 62);
  assert.deepEqual(report.meals, day.meals);
  assert.equal(report.date, day.date);
  assert.equal(report.weightKg, day.weightKg);
  assert.deepEqual(report.totals, day.totals);
  assert.equal(rows.at(-1).text, responses.reportDaily(report));
  assert.match(rows.at(-1).text, /Son kilo: 92,4 kg/);
  assert.match(rows.at(-1).text, /Kalori: 330 \/ 1900 kcal/);
  assert.match(rows.at(-1).text, /Öğün sayısı: 1/);
  assert.doesNotMatch(transcript, /wamid\.|demo-inbox|out_[0-9a-f]+/);
  assert.ok(!transcript.includes(auth.loadIdentities(session)[0].providerUserId));
  assert.ok(auth.loadInvites(session).every(invite => !transcript.includes(invite.code)));
  console.log('PASS Turkish input and persisted session, Istanbul day, canonical weight and one confirmed meal, and mock outbox');

  const dailyBefore = file(dailyFile);
  await enter(MEAL, QUANTITY, 'iptal', 'rapor', '/çık');
  const pending = JSON.parse(file(pendingFile)).pending;
  assert.equal(pending.at(-1).status, 'cancelled');
  assert.equal(file(dailyFile), dailyBefore);
  assert.equal(outbox.listOutboxMessages(session).at(-1).text, responses.reportDaily(report));
  console.log('PASS pending and canceled meals excluded from rapor');

  const outboxBeforeDuplicate = file(outboxFile);
  const replay = sendText(session, 'kilo 92.4', rows[0].context.inReplyToMessageId);
  assert.equal(replay.coreResult.intent, 'duplicate_provider_delivery');
  assert.equal(replay.outgoing, null);
  assert.equal(replay.mockStatus, null);
  assert.equal(file(dailyFile), dailyBefore);
  assert.equal(file(outboxFile), outboxBeforeDuplicate);
  const accepted = sendText(session, 'rapor');
  assert.equal(accepted.mockStatus, 'sent_mock');
  const afterReport = file(outboxFile);
  assert.equal(deliverMock(session, accepted.outgoing, 'report'), 'sent_mock');
  assert.equal(file(outboxFile), afterReport);
  console.log('PASS same provider event and direct replay of the same outgoing envelope');

  await assert.rejects(runCommand(['reset', '../src'], runtime, undefined, print), /Dosya yolu kabul edilmez/);
  assert.equal(file(outboxFile), afterReport);
  const outsideSession = path.join(runtime, 'keep');
  const sentinel = path.join(outsideSession, 'keep.txt');
  fs.mkdirSync(outsideSession);
  fs.writeFileSync(sentinel, 'keep');
  const lock = path.join(runtime, '.active');
  fs.mkdirSync(lock);
  try {
    await assert.rejects(runCommand(['reset'], runtime, undefined, print), /Demo dizini kilitli/);
    assert.equal(file(outboxFile), afterReport);
  } finally {
    fs.rmdirSync(lock);
  }
  await runCommand(['reset'], runtime, undefined, print);
  await runCommand(['reset'], runtime, undefined, print);
  await runCommand(['outbox'], runtime, undefined, print);
  assert.match(output.at(-1), /0 yanıt/);
  assert.ok(!fs.existsSync(session));
  assert.equal(file(sentinel), 'keep');
  fs.mkdirSync(session);
  const foreignFile = path.join(session, 'keep.txt');
  fs.writeFileSync(foreignFile, 'another directory');
  await assert.rejects(runCommand(['reset'], runtime, undefined, print), /demo oturumu olarak tanınmadı/);
  assert.equal(file(foreignFile), 'another directory');
  fs.unlinkSync(foreignFile);
  fs.rmdirSync(session);
  await enter('rapor', '/çık');
  const fresh = outbox.listOutboxMessages(session);
  assert.equal(fresh.length, 1);
  assert.match(fresh[0].text, /Öğün sayısı: 0/);
  assert.match(fresh[0].text, /Son kilo: Kilo kaydı yok/);
  console.log('PASS reset refuses outside paths, active locks, and unrecognized sessions, preserves neighboring data, and starts clean');
}

async function main() {
  const runtime = offlineRuntime(true);
  fs.mkdirSync(runtime);
  try {
    await verify(runtime);
  } finally {
    assert.equal(fs.realpathSync(runtime), runtime);
    fs.rmSync(runtime, { recursive: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
