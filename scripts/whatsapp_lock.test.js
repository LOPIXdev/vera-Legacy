'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { offlineRuntime, runCommand, sendText, deliverMock } = require('./whatsapp_local');

const BEFORE_MIDNIGHT = '2026-05-09T20:59:59.000Z';
const MIDNIGHT = '2026-05-09T21:00:00.000Z';
const PREVIOUS_DAY = '2026-05-09';
const DAY = '2026-05-10';
const MEAL = 'Tavuk dürüm yedim';
const QUANTITY = '2 adet';
const WALKTHROUGH = ['kilo 92.4', MEAL, QUANTITY, 'evet', 'rapor', '/çık'];

function enter(runtime, lines, print = () => {}) {
  return runCommand(['chat'], runtime, Readable.from(lines.map(line => `${line}\n`)), print);
}

function snapshot(rootDir) {
  const files = new Map();
  for (const entry of fs.readdirSync(rootDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    files.set(path.relative(rootDir, file).split(path.sep).join('/'), digest);
  }
  return files;
}

function assertOnlyLedgerChanged(before, after) {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key));
  assert.equal(changed.length, 1);
  assert.match(changed[0], /^runtime\/idempotency\/provider_delivery\//);
}

async function verifyCleanStarts(runtime) {
  const outbox = require('../src/modules/outbox');
  const daily = require('../src/core/daily');
  const transcripts = [];
  try {
    for (const name of ['first', 'second']) {
      const clean = path.join(runtime, name);
      const session = path.join(clean, 'session');
      process.env.VERA_TEST_MUTABLE_ROOT = clean;
      assert.ok(!fs.existsSync(clean));
      const transcript = [];
      await enter(clean, WALKTHROUGH, line => transcript.push(line));
      transcripts.push(transcript);
      const day = daily.load(session, 'demo', DAY);
      assert.deepEqual([day.weightKg, day.meals.length, day.totals.caloriesInKcal, day.totals.proteinG], [92.4, 1, 330, 62]);
      assert.equal(day.meals[0].summary, '2 adet Tavuk dürüm');
      const messages = outbox.listOutboxMessages(session);
      assert.equal(messages.length, 5);
      assert.ok(messages.every(message => message.status === 'sent_mock' && message.to === 'demo-inbox' && message.localOnly));
      const files = [...snapshot(session).keys()];
      assert.ok(files.every(file => /^(?:\.vera-demo-session$|config\/|auth\/|users\/demo\/|runtime\/(?:outbox|idempotency)\/)/.test(file)));
      assert.ok(files.every(file => !/(?:trace|report|media|webhook_logs)\//.test(file)));
      await runCommand(['reset'], clean, undefined, () => {});
      assert.ok(!fs.existsSync(session));
    }
  } finally {
    process.env.VERA_TEST_MUTABLE_ROOT = runtime;
  }
  assert.deepEqual(transcripts[0], transcripts[1]);
  console.log('PASS 2 independent clean transcripts with identical output and data confined to each session');
}

function verifyIsolationAndRollover() {
  const { createDemoSandbox } = require('./demo_sandbox');
  const adapter = require('../src/channels/whatsapp_adapter');
  const auth = require('../src/modules/auth');
  const daily = require('../src/core/daily');
  const pendingActions = require('../src/modules/pending_actions');
  const time = require('../src/core/time_utils');
  const fixture = require('./fixtures/whatsapp_text_weight.json');
  const a = adapter.normalizeWhatsAppPayload(fixture).providerUserId;
  const b = '12025550198';
  const unlinked = '12025550197';
  const rootDir = createDemoSandbox('isolation-', { createDefaultUser: false });
  for (const [userId, identity] of [['alice', a], ['boran', b]]) {
    auth.createUser(rootDir, `Örnek ${userId}`, userId);
    const invite = auth.createInviteCode(rootDir, userId, { now: BEFORE_MIDNIGHT });
    assert.ok(auth.linkIdentityToUser(rootDir, 'whatsapp', identity, invite.code, { now: BEFORE_MIDNIGHT }).ok);
  }
  let id = 0;
  function turn(identity, text, now) {
    const payload = structuredClone(fixture);
    const value = payload.entry[0].changes[0].value;
    value.contacts[0].wa_id = identity;
    Object.assign(value.messages[0], {
      from: identity, id: `wamid.LOCK.${++id}`, timestamp: String(Date.parse(now) / 1000), text: { body: text }
    });
    const result = adapter.handleWhatsAppWebhookPayload(payload, {
      rootDir, now, profileSemanticMode: 'disabled', mealSemanticMode: 'mock', mealClarificationV2BridgeMode: 'off'
    }).coreResult;
    assert.equal(time.getNowOverride(), null);
    return result;
  }

  assert.equal(turn(a, 'kilo 92.4', BEFORE_MIDNIGHT).userId, 'alice');
  assert.equal(turn(b, 'kilo 78.6', BEFORE_MIDNIGHT).userId, 'boran');
  const boranDir = path.join(rootDir, 'users', 'boran');
  const aliceDir = path.join(rootDir, 'users', 'alice');
  const bBeforeDraft = snapshot(boranDir);
  assert.equal(turn(a, MEAL, BEFORE_MIDNIGHT).result.handled, 'meal_quantity_clarification_pending_open');
  assert.equal(turn(a, QUANTITY, BEFORE_MIDNIGHT).result.handled, 'meal_clarification_controller_v3_pending_confirmation');
  assert.deepEqual(snapshot(boranDir), bBeforeDraft);
  const pending = pendingActions.getLatestPendingAction(rootDir, 'alice');
  assert.equal(pending.raw.semantic.writeReady, true);
  assert.equal(pendingActions.getLatestPendingAction(rootDir, 'boran'), null);

  const beforeUnlinked = snapshot(rootDir);
  const wrong = turn(unlinked, 'kilo 88.8', MIDNIGHT);
  assert.equal(wrong.intent, 'await_invite_code');
  assert.equal(wrong.userId, null);
  assertOnlyLedgerChanged(beforeUnlinked, snapshot(rootDir));
  const beforeBConfirm = snapshot(aliceDir);
  assert.equal(turn(b, 'evet', MIDNIGHT).intent, 'fallback');
  const bReport = turn(b, 'rapor', BEFORE_MIDNIGHT).result;
  assert.deepEqual([bReport.date, bReport.weightKg, bReport.meals.length], [PREVIOUS_DAY, 78.6, 0]);
  assert.deepEqual(snapshot(aliceDir), beforeBConfirm);

  const oldReport = turn(a, 'rapor', BEFORE_MIDNIGHT).result;
  assert.deepEqual([oldReport.date, oldReport.weightKg, oldReport.meals.length, oldReport.totals.caloriesInKcal], [PREVIOUS_DAY, 92.4, 0, 0]);
  const bBeforeConfirm = snapshot(boranDir);
  const confirmed = turn(a, 'evet', MIDNIGHT);
  assert.equal(confirmed.intent, 'confirm_pending');
  assert.equal(confirmed.result.entry.pendingId, pending.pendingId);
  assert.equal(confirmed.result.entry.timestamp, MIDNIGHT);
  assert.deepEqual(snapshot(boranDir), bBeforeConfirm);
  const newReport = turn(a, 'rapor', MIDNIGHT).result;
  assert.deepEqual([newReport.date, newReport.weightKg, newReport.meals.length, newReport.totals.caloriesInKcal], [DAY, null, 1, 330]);
  assert.equal(daily.load(rootDir, 'alice', PREVIOUS_DAY).meals.length, 0);
  assert.equal(daily.load(rootDir, 'boran', DAY).meals.length, 0);
  const aBeforeBCancel = snapshot(aliceDir);
  assert.equal(turn(b, MEAL, MIDNIGHT).result.handled, 'meal_quantity_clarification_pending_open');
  assert.equal(turn(b, 'iptal', MIDNIGHT).intent, 'cancel_pending');
  const bNewReport = turn(b, 'rapor', MIDNIGHT).result;
  assert.deepEqual([bNewReport.date, bNewReport.weightKg, bNewReport.meals.length, bNewReport.totals.caloriesInKcal], [DAY, null, 0, 0]);
  assert.deepEqual(snapshot(aliceDir), aBeforeBCancel);
  console.log('PASS 2 linked users and 1 unlinked sender isolated, with confirmation booked on the new Istanbul day');
}

function verifyInterruptions() {
  const { createDemoSandbox } = require('./demo_sandbox');
  const adapter = require('../src/channels/whatsapp_adapter');
  const auth = require('../src/modules/auth');
  const datastore = require('../src/core/datastore');
  const daily = require('../src/core/daily');
  const outbox = require('../src/modules/outbox');
  const pendingActions = require('../src/modules/pending_actions');
  const { providerUserId } = adapter.normalizeWhatsAppPayload(require('./fixtures/whatsapp_text_weight.json'));

  function openPending() {
    const rootDir = createDemoSandbox('retry-', { defaultUserId: 'demo', defaultUserName: 'Örnek Kullanıcı' });
    const invite = auth.createInviteCode(rootDir, 'demo', { now: MIDNIGHT });
    assert.ok(auth.linkIdentityToUser(rootDir, 'whatsapp', providerUserId, invite.code, { now: MIDNIGHT }).ok);
    sendText(rootDir, MEAL);
    sendText(rootDir, QUANTITY);
    assert.equal(daily.load(rootDir, 'demo', DAY).meals.length, 0);
    assert.ok(pendingActions.getLatestPendingAction(rootDir, 'demo').raw.semantic.writeReady);
    return rootDir;
  }

  const pendingRoot = openPending();
  const pendingPath = pendingActions.pendingFilePath(pendingRoot, 'demo');
  const pendingBefore = fs.readFileSync(pendingPath, 'utf8');
  const originalWrite = datastore.writeJsonAtomic;
  const pendingEvent = 'wamid.LOCK.PENDING';
  datastore.writeJsonAtomic = (file, data) => {
    if (file === pendingPath && data.pending.some(item => item.status === 'confirmed')) {
      throw new Error('L4 synthetic interruption before pending status save');
    }
    return originalWrite(file, data);
  };
  try {
    assert.equal(sendText(pendingRoot, 'evet', pendingEvent).coreResult.ok, false);
  } finally {
    datastore.writeJsonAtomic = originalWrite;
  }
  const saved = daily.load(pendingRoot, 'demo', DAY);
  assert.deepEqual([saved.meals.length, saved.totals.caloriesInKcal], [1, 330]);
  assert.equal(fs.readFileSync(pendingPath, 'utf8'), pendingBefore);
  const pendingInterrupted = snapshot(pendingRoot);
  assert.equal(sendText(pendingRoot, 'evet', pendingEvent).outgoing, null);
  assertOnlyLedgerChanged(pendingInterrupted, snapshot(pendingRoot));
  const freshConfirm = sendText(pendingRoot, 'evet');
  assert.equal(freshConfirm.coreResult.result.deduplicated, true);
  assert.equal(freshConfirm.mockStatus, 'sent_mock');
  assert.deepEqual(daily.load(pendingRoot, 'demo', DAY), saved);
  assert.equal(pendingActions.getLatestPendingAction(pendingRoot, 'demo'), null);

  const outboxRoot = openPending();
  const mockEvent = 'wamid.LOCK.OUTBOX';
  const markSent = outbox.markOutboxSent;
  outbox.markOutboxSent = () => { throw new Error('L4 synthetic interruption before mock status save'); };
  try {
    assert.throws(() => sendText(outboxRoot, 'evet', mockEvent), /mock status save/);
  } finally {
    outbox.markOutboxSent = markSent;
  }
  assert.equal(pendingActions.getLatestPendingAction(outboxRoot, 'demo'), null);
  assert.equal(daily.load(outboxRoot, 'demo', DAY).meals.length, 1);
  const rows = outbox.listOutboxMessages(outboxRoot).filter(row => row.context.inReplyToMessageId === mockEvent);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'queued');
  const outboxInterrupted = snapshot(outboxRoot);
  assert.equal(sendText(outboxRoot, 'evet', mockEvent).outgoing, null);
  assertOnlyLedgerChanged(outboxInterrupted, snapshot(outboxRoot));
  const afterReplay = snapshot(outboxRoot);
  assert.equal(deliverMock(outboxRoot, { ...rows[0], meta: { localOnly: true } }, 'confirm_pending'), 'queued');
  assert.deepEqual(snapshot(outboxRoot), afterReplay);
  console.log('PASS 2 interruption points, no additional meal or outbox row on replay, queued mock recovery remains manual');
}

async function verifyFilesystemAndFlags(runtime) {
  const root = fs.realpathSync(path.join(__dirname, '..'));
  assert.throws(() => fs.closeSync(fs.openSync(path.join(root, 'package.json'), 'r+')), { code: 'ERR_ACCESS_DENIED' });
  assert.throws(() => fs.readdirSync(path.dirname(root)), { code: 'ERR_ACCESS_DENIED' });
  assert.equal(process.permission.has('net'), false);
  assert.equal(require('../src/modules/provider_delivery_ledger').resolveDedupMode(), 'enforce');
  assert.equal(require('../src/interaction_core/runtime_controller/meal_clarification_controller_v3').getMealClarificationControllerV3Mode(), 'takeover');
  assert.equal(require('../src/interaction_core/runtime_bridge/meal_clarification_bridge_v2').getMealClarificationV2BridgeMode(), 'off');
  assert.equal(require('../src/observability/langsmith_trace').getTraceMode(), 'off');
  assert.equal(require('../src/channels/outbound_sender').getOutboundMode(), 'disabled');
  assert.deepEqual(Object.keys(process.env).filter(name => !/^(SystemRoot|windir)$/i.test(name)).sort(), [
    'VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE', 'VERA_TEST_MUTABLE_ROOT'
  ]);

  await enter(runtime, ['/çık']);
  const session = path.join(runtime, 'session');
  const before = snapshot(session);
  const users = path.join(session, 'users');
  const realpath = fs.realpathSync;
  // The Windows host disallows creating junctions. Exercise the redirection guard without a fixture link.
  fs.realpathSync = (file, ...options) => file === users ? path.join(root, 'src') : realpath(file, ...options);
  try {
    for (const command of ['chat', 'outbox', 'reset']) {
      await assert.rejects(runCommand([command], runtime, Readable.from([]), () => {}), /bağlantı veya özel dosya/);
    }
  } finally {
    fs.realpathSync = realpath;
  }
  assert.deepEqual(snapshot(session), before);
  await runCommand(['reset'], runtime, undefined, () => {});
  assert.ok(!fs.existsSync(session));
  console.log('PASS offline flags, actual filesystem denials, and simulated nested redirection rejection on all 3 commands');
}

async function verifyTargetedContracts() {
  const { SCENARIO_CONTRACTS } = require('./scenario_contracts');
  const { runScenarioContracts } = require('./scenario_contract_harness');
  const ids = ['meal-clarification-v2-initial-quantity-question', 'duplicate-provider-delivery', 'access-gate'];
  const contracts = ids.map(id => SCENARIO_CONTRACTS.find(contract => contract.id === id));
  assert.ok(contracts.every(Boolean));
  const summary = await runScenarioContracts({ contracts, skipValidation: true, silent: true });
  assert.equal(summary.ok, true);
  assert.equal(summary.passingCurrent, ids.length);
  console.log(`PASS ${ids.length} targeted contracts (${ids.join(', ')})`);
}

async function main() {
  const runtime = offlineRuntime(true);
  fs.mkdirSync(runtime);
  try {
    await verifyCleanStarts(runtime);
    verifyIsolationAndRollover();
    verifyInterruptions();
    await verifyFilesystemAndFlags(runtime);
    await verifyTargetedContracts();
  } finally {
    assert.equal(fs.realpathSync(runtime), runtime);
    fs.rmSync(runtime, { recursive: true });
  }
}

main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
