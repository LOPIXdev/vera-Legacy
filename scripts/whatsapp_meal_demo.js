#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const USER_ID = 'demo';
const DAY = '2026-05-10';
const START = Date.parse('2026-05-10T10:00:00.000Z');
const FILES = {
  daily: `users/${USER_ID}/data/daily/${DAY}.json`,
  pending: `users/${USER_ID}/data/pending_actions.json`,
  session: `users/${USER_ID}/state/session_state.json`,
  events: `users/${USER_ID}/data/events/${DAY}.jsonl`
};

function snapshot(rootDir) {
  const files = new Map();
  for (const entry of fs.readdirSync(rootDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(path.relative(rootDir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8'));
  }
  return files;
}

function createScenario() {
  const { createDemoSandbox } = require('./demo_sandbox');
  const auth = require('../src/modules/auth');
  const { normalizeWhatsAppPayload } = require('../src/channels/whatsapp_adapter');
  const payload = require('./fixtures/whatsapp_text_weight.json');
  const rootDir = createDemoSandbox('meal-', { defaultUserId: USER_ID, defaultUserName: 'Demo User' });
  const now = new Date(START).toISOString();
  const { providerUserId } = normalizeWhatsAppPayload(payload);
  const invite = auth.createInviteCode(rootDir, USER_ID, { now });
  assert.ok(auth.linkIdentityToUser(rootDir, 'whatsapp', providerUserId, invite.code, { now }).ok);
  return { rootDir, payload, turn: 0 };
}

function send(scenario, text, expected) {
  const adapter = require('../src/channels/whatsapp_adapter');
  const ledger = require('../src/modules/provider_delivery_ledger');
  const time = require('../src/core/time_utils');
  scenario.turn += 1;
  const messageId = expected.replayId || `wamid.L2.${scenario.turn}`;
  const now = new Date(START + scenario.turn * 1000).toISOString();
  const payload = structuredClone(scenario.payload);
  const message = payload.entry[0].changes[0].value.messages[0];
  message.id = messageId;
  message.text.body = text;
  const normalized = adapter.normalizeWhatsAppPayload(payload);
  const deliveryPath = ledger.recordPath(scenario.rootDir, ledger.buildDeliveryContext({
    ...normalized,
    route: normalized.source
  }));
  const deliveryFile = path.relative(scenario.rootDir, deliveryPath).split(path.sep).join('/');

  const before = snapshot(scenario.rootDir);
  const result = adapter.handleWhatsAppWebhookPayload(payload, {
    rootDir: scenario.rootDir,
    now,
    profileSemanticMode: 'disabled',
    mealSemanticMode: 'mock',
    mealClarificationV2BridgeMode: 'off'
  });
  const after = snapshot(scenario.rootDir);
  assert.equal(time.getNowOverride(), null);
  assert.equal(result.ok, !expected.failure);
  assert.equal(result.coreResult.intent, expected.intent);
  if (expected.handled) assert.equal(result.coreResult.result?.handled, expected.handled);
  if (expected.replayId) {
    assert.equal(result.outgoing, null);
  } else {
    assert.equal(result.outgoing.meta.localOnly, true);
    assert.equal(result.outgoing.context.inReplyToMessageId, messageId);
    assert.equal(result.outgoing.text, result.coreResult.responseText);
  }

  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter(file => before.get(file) !== after.get(file));
  const expectedFiles = [...expected.files, deliveryFile];
  if (!expected.replayId && !expected.failure) {
    expectedFiles.push(FILES.events);
    const previous = before.get(FILES.events) || '';
    const events = after.get(FILES.events);
    assert.ok(events.startsWith(previous));
    assert.equal(JSON.parse(events.slice(previous.length)).type, expected.intent);
    assert.ok(!events.includes(normalized.providerUserId));
  }
  assert.deepEqual(changed.sort(), expectedFiles.sort(), `unexpected file delta for ${text}`);
  const delivery = JSON.parse(after.get(deliveryFile));
  if (expected.replayId) {
    const prior = JSON.parse(before.get(deliveryFile));
    assert.equal(delivery.duplicateCount, prior.duplicateCount + 1);
    assert.equal(delivery.status, prior.status);
  } else {
    assert.equal(delivery.duplicateCount, 0);
    assert.equal(delivery.status, expected.failure ? 'failed' : 'processed');
  }
  if (expected.effect) assert.equal(delivery.canonicalEffect, expected.effect);

  const daily = after.has(FILES.daily) ? JSON.parse(after.get(FILES.daily)) : null;
  const session = after.has(FILES.session) ? JSON.parse(after.get(FILES.session)) : null;
  return {
    messageId,
    core: result.coreResult,
    reply: result.outgoing?.text,
    pending: JSON.parse(after.get(FILES.pending)).pending,
    question: session?.activeQuestion || null,
    closure: session?.lastQuestionClosure || null,
    meals: daily?.meals || [],
    kcal: daily?.totals.caloriesInKcal || 0
  };
}

function openDraft(scenario, text) {
  const state = send(scenario, text, {
    intent: 'meal_log', handled: 'meal_quantity_clarification_pending_open',
    files: [FILES.pending, FILES.session], effect: 'pending_write'
  });
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].status, 'awaiting_confirmation');
  assert.equal(state.pending[0].raw.semantic.writeReady, false);
  assert.equal(state.question.expectedAnswerType, 'quantity');
  assert.equal(state.question.correlation.pendingId, state.pending[0].pendingId);
  assert.equal(state.closure, null);
  assert.deepEqual([state.meals.length, state.kcal], [0, 0]);
  return state;
}

function bindQuantity(scenario, text, opened) {
  const state = send(scenario, text, {
    intent: 'meal_log', handled: 'meal_clarification_controller_v3_pending_confirmation',
    files: [FILES.pending, FILES.session]
  });
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].pendingId, opened.pending[0].pendingId);
  assert.equal(state.pending[0].status, 'awaiting_confirmation');
  assert.equal(state.pending[0].raw.semantic.writeReady, true);
  assert.equal(state.pending[0].mealDraft.items[0].quantity, 2);
  assert.equal(state.pending[0].mealDraft.totalKcal, 330);
  assert.equal(state.question, null);
  assert.equal(state.closure.reason, 'resolved');
  assert.deepEqual([state.meals.length, state.kcal], [0, 0]);
  return state;
}

function confirmDraft(scenario, text, ready, existingMeal) {
  const state = send(scenario, text, {
    intent: 'confirm_pending', handled: 'meal_pending_confirmed', effect: 'meal_write',
    files: existingMeal ? [FILES.pending] : [FILES.pending, FILES.daily]
  });
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].pendingId, ready.pending[0].pendingId);
  assert.equal(state.pending[0].status, 'confirmed');
  assert.equal(state.question, null);
  assert.deepEqual([state.meals.length, state.kcal], [1, 330]);
  assert.equal(state.meals[0].pendingId, ready.pending[0].pendingId);
  assert.equal(state.meals[0].summary, '2 adet Tavuk dürüm');
  assert.equal(state.meals[0].uncertain, true);
  if (existingMeal) {
    assert.equal(state.core.result.deduplicated, true);
    assert.deepEqual(state.meals[0], existingMeal);
  }
  return state;
}

async function replayConversation([meal, quantity, confirm], interactive) {
  const input = interactive ? readline.createInterface({ input: process.stdin }) : null;
  const lines = input?.[Symbol.asyncIterator]();
  async function readTurn(expected) {
    if (lines) {
      console.log(`Siz (sentetik örnek: ${expected})`);
      const next = await lines.next();
      assert.ok(!next.done && next.value.trim() === expected, 'Bu örnekte gösterilen mesajı girin.');
      return next.value.trim();
    }
    console.log(`Siz  ${expected}`);
    return expected;
  }
  function show(state) {
    console.log(`VERA  ${state.reply}`);
    console.log(`      ${state.core.result.handled} | meals=${state.meals.length} | kcal=${state.kcal}`);
  }

  const scenario = createScenario();
  try {
    const opened = openDraft(scenario, await readTurn(meal));
    show(opened);
    const ready = bindQuantity(scenario, await readTurn(quantity), opened);
    show(ready);
    const confirmed = confirmDraft(scenario, await readTurn(confirm), ready);
    show(confirmed);
    return { scenario, confirmed };
  } finally {
    input?.close();
  }
}

function verifyEdgeCases([meal, quantity, confirm], cancel, { scenario, confirmed }) {
  const duplicate = send(scenario, confirm, {
    intent: 'duplicate_provider_delivery', handled: 'duplicate_provider_delivery',
    files: [], replayId: confirmed.messageId, effect: 'meal_write'
  });
  assert.deepEqual(duplicate.meals, confirmed.meals);
  const repeated = send(scenario, confirm, { intent: 'fallback', handled: 'fallback', files: [] });
  assert.deepEqual(repeated.meals, confirmed.meals);
  console.log('PASS duplicate delivery and fresh-ID confirm after completion');

  const cancelledScenario = createScenario();
  const idle = send(cancelledScenario, confirm, { intent: 'fallback', handled: 'fallback', files: [] });
  assert.deepEqual([idle.pending.length, idle.meals.length, idle.kcal], [0, 0, 0]);
  const opened = openDraft(cancelledScenario, meal);
  for (const text of ['0 adet', confirm]) {
    const invalid = send(cancelledScenario, text, {
      intent: 'meal_log', handled: 'meal_clarification_controller_v3_followup_open', files: [FILES.session]
    });
    assert.deepEqual(invalid.pending, opened.pending);
    assert.equal(invalid.question.id, opened.question.id);
    assert.equal(invalid.question.correlation.pendingId, opened.pending[0].pendingId);
    assert.deepEqual([invalid.meals.length, invalid.kcal], [0, 0]);
  }
  const cancelled = send(cancelledScenario, cancel, {
    intent: 'cancel_pending', handled: 'meal_clarification_controller_v3_local_cancel',
    files: [FILES.pending, FILES.session]
  });
  assert.equal(cancelled.pending[0].pendingId, opened.pending[0].pendingId);
  assert.equal(cancelled.pending[0].status, 'cancelled');
  assert.equal(cancelled.question, null);
  assert.equal(cancelled.closure.reason, 'cancelled');
  const stale = send(cancelledScenario, confirm, { intent: 'fallback', handled: 'fallback', files: [] });
  assert.deepEqual([stale.pending[0].status, stale.meals.length, stale.kcal], ['cancelled', 0, 0]);

  const readyCancelScenario = createScenario();
  const readyToCancel = bindQuantity(readyCancelScenario, quantity, openDraft(readyCancelScenario, meal));
  const cancelledReady = send(readyCancelScenario, cancel, {
    intent: 'cancel_pending', handled: 'cancelled', files: [FILES.pending]
  });
  assert.equal(cancelledReady.pending[0].pendingId, readyToCancel.pending[0].pendingId);
  const staleReady = send(readyCancelScenario, confirm, { intent: 'fallback', handled: 'fallback', files: [] });
  assert.deepEqual([staleReady.pending[0].status, staleReady.meals.length, staleReady.kcal], ['cancelled', 0, 0]);
  console.log('PASS no pending, invalid portion, premature confirm, local cancel before and after quantity, and stale confirms');

  const retry = createScenario();
  const ready = bindQuantity(retry, quantity, openDraft(retry, meal));
  const datastore = require('../src/core/datastore');
  const originalWrite = datastore.writeJsonAtomic;
  const pendingPath = path.join(retry.rootDir, FILES.pending);
  const interruption = 'L2 simulated interruption before pending status save';
  datastore.writeJsonAtomic = (file, data) => {
    if (file === pendingPath && data.pending.some(pending => pending.status === 'confirmed')) {
      throw new Error(interruption);
    }
    return originalWrite(file, data);
  };
  let failed;
  try {
    failed = send(retry, confirm, { intent: 'confirm_pending', failure: true, files: [FILES.daily] });
  } finally {
    datastore.writeJsonAtomic = originalWrite;
  }
  assert.equal(failed.core.error, interruption);
  assert.deepEqual([failed.pending[0].status, failed.meals.length, failed.kcal], ['awaiting_confirmation', 1, 330]);
  const failedReplay = send(retry, confirm, {
    intent: 'duplicate_provider_delivery', handled: 'duplicate_provider_delivery', files: [], replayId: failed.messageId
  });
  assert.deepEqual(failedReplay.meals, failed.meals);
  assert.equal(failedReplay.pending[0].status, 'awaiting_confirmation');
  confirmDraft(retry, confirm, ready, failed.meals[0]);
  console.log('PASS interruption after daily save, provider redelivery, and same-pending-ID recovery');
}

async function main() {
  const projectRoot = fs.realpathSync(path.join(__dirname, '..'));
  const sandbox = path.join(projectRoot, '.vera-l2-sandbox');
  assert.ok(process.allowedNodeEnvironmentFlags.has('--allow-net') && process.permission?.has('net') === false,
    'Start L2 with a Node permission model that denies network access.');
  assert.ok(process.permission.has('fs.write', sandbox) && !process.permission.has('fs.write', projectRoot),
    'Grant write permission only to the L2 sandbox.');
  for (const name of Object.keys(process.env)) {
    if (process.platform === 'win32' && /^(SystemRoot|windir)$/i.test(name)) continue;
    delete process.env[name];
  }
  process.env.VERA_TEST_MUTABLE_ROOT = sandbox;
  // The synchronous text adapter forwards the V2 option, while V3 is selected through its existing environment gate.
  process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE = 'takeover';

  fs.mkdirSync(sandbox);
  try {
    const { SCENARIO_CONTRACTS } = require('./scenario_contracts');
    const adapterCase = SCENARIO_CONTRACTS.find(contract => contract.id === 'meal-clarification-v2-local-adapter-path-2-adet');
    const confirmCase = SCENARIO_CONTRACTS.find(contract => contract.id === 'meal-clarification-v2-confirm-idempotency-contract');
    const cancelCase = SCENARIO_CONTRACTS.find(contract => contract.id === 'meal-clarification-v2-local-cancel-priority');
    const texts = confirmCase.steps.slice(0, 3).map(step => step.message);
    assert.deepEqual(texts.slice(0, 2), adapterCase.steps.map(step => step.message));
    assert.equal(texts[0], cancelCase.steps[0].message);
    console.log('VERA L2 · Yerel WhatsApp metni · Sentetik örnek, taklit öğün yorumlama, beslenme tavsiyesi değildir.');
    const replay = await replayConversation(texts, process.argv.includes('--interactive'));
    if (process.argv.includes('--verify')) {
      verifyEdgeCases(texts, cancelCase.steps[1].message, replay);
      console.log('PASS staged adapter, confirmation and cancellation fixtures on the synchronous V3 path');
    }
  } finally {
    const resolved = fs.realpathSync(sandbox);
    assert.equal(resolved, sandbox);
    fs.rmSync(resolved, { recursive: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
