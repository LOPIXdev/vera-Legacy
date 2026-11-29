#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const USER_ID = 'demo';
const NOW = '2026-05-09T21:00:00.000Z';
const LOCAL_DATE = '2026-05-10';
const REPLY = 'Kilon kaydedildi: 92.4 kg.';

function relativeFile(rootDir, filePath) {
  return path.relative(rootDir, filePath).split(path.sep).join('/');
}

function snapshotFiles(rootDir) {
  const files = new Map();
  for (const entry of fs.readdirSync(rootDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    files.set(relativeFile(rootDir, filePath), fs.readFileSync(filePath, 'utf8'));
  }
  return files;
}

function assertChangedFiles(before, after, expected) {
  const paths = new Set([...before.keys(), ...after.keys()]);
  const changed = [...paths].filter(file => before.get(file) !== after.get(file));
  assert.deepEqual(changed.sort(), expected.slice().sort());
}

function textFixtureWith(payload, messageId, text, from) {
  const copy = structuredClone(payload);
  const { contacts, messages } = copy.entry[0].changes[0].value;
  messages[0].id = messageId;
  messages[0].text.body = text;
  if (from) {
    contacts[0].wa_id = from;
    messages[0].from = from;
  }
  return copy;
}

function runWeightDemo(verifyRejections) {
  const { createDemoSandbox } = require('./demo_sandbox');
  const payload = require('./fixtures/whatsapp_text_weight.json');
  const adapter = require('../src/channels/whatsapp_adapter');
  const auth = require('../src/modules/auth');
  const daily = require('../src/core/daily');
  const time = require('../src/core/time_utils');
  const profile = require('../src/modules/profile');
  const weight = require('../src/modules/weight');
  const ledger = require('../src/modules/provider_delivery_ledger');
  const { eventLogPath } = require('../src/core/message_processor');

  const normalized = adapter.normalizeWhatsAppPayload(payload);
  time.setNowOverride(NOW);
  let rootDir;
  try {
    rootDir = createDemoSandbox('weight-', { defaultUserId: USER_ID, defaultUserName: 'Demo User' });
    const invite = auth.createInviteCode(rootDir, USER_ID, { now: NOW });
    const linked = auth.linkIdentityToUser(rootDir, 'whatsapp', normalized.providerUserId, invite.code, { now: NOW });
    assert.ok(linked.ok, 'synthetic identity must have active access');
  } finally {
    time.clearNowOverride();
  }

  const options = { rootDir, now: NOW, profileSemanticMode: 'disabled', mealSemanticMode: 'disabled' };
  const weightFile = relativeFile(rootDir, weight.weightFilePath(rootDir, USER_ID));
  const dayFile = relativeFile(rootDir, daily.dailyFilePath(rootDir, USER_ID, LOCAL_DATE));
  const goalsFile = relativeFile(rootDir, profile.goalsPath(rootDir, USER_ID));
  const eventFile = relativeFile(rootDir, eventLogPath(rootDir, USER_ID, LOCAL_DATE));
  const deliveryFile = relativeFile(rootDir, ledger.recordPath(rootDir, ledger.buildDeliveryContext({
    ...normalized,
    route: normalized.source
  })));

  const before = snapshotFiles(rootDir);
  assert.deepEqual(JSON.parse(before.get(weightFile)).entries, []);
  const result = adapter.handleWhatsAppWebhookPayload(payload, options);
  assert.equal(result.ok, true);
  assert.equal(result.coreResult.intent, 'weight_log');
  assert.equal(result.coreResult.userId, USER_ID);
  assert.deepEqual(result.outgoing, {
    provider: 'whatsapp',
    to: normalized.providerUserId,
    messageType: 'text',
    text: REPLY,
    context: { inReplyToMessageId: normalized.messageId },
    meta: { localOnly: true }
  });

  const written = snapshotFiles(rootDir);
  assertChangedFiles(before, written, [weightFile, dayFile, goalsFile, eventFile, deliveryFile]);
  const entries = JSON.parse(written.get(weightFile)).entries;
  assert.deepEqual(entries, [{ timestamp: NOW, date: LOCAL_DATE, weightKg: 92.4, note: null }]);
  assert.equal(JSON.parse(written.get(dayFile)).weightKg, 92.4);
  const goals = JSON.parse(written.get(goalsFile));
  assert.equal(goals.currentWeightKg, 92.4);
  assert.equal(goals.startWeightKg, 92.4);
  const event = JSON.parse(written.get(eventFile).trim());
  assert.equal(event.type, 'weight_log');
  assert.ok(!written.get(eventFile).includes(normalized.providerUserId));
  assert.ok(!written.get(eventFile).includes(normalized.text));
  const delivery = JSON.parse(written.get(deliveryFile));
  assert.equal(delivery.status, 'processed');
  assert.equal(delivery.canonicalEffect, 'state_only');
  assert.equal(delivery.duplicateCount, 0);

  const duplicate = adapter.handleWhatsAppWebhookPayload(payload, options);
  assert.equal(duplicate.coreResult.intent, 'duplicate_provider_delivery');
  assert.equal(duplicate.outgoing, null);
  const repeated = snapshotFiles(rootDir);
  assertChangedFiles(written, repeated, [deliveryFile]);
  assert.equal(JSON.parse(repeated.get(deliveryFile)).duplicateCount, 1);
  assert.equal(time.getNowOverride(), null);

  console.log(`[WhatsApp · yerel] ${normalized.text}`);
  console.log(`[VERA] ${result.outgoing.text}`);
  console.log(`Europe/Istanbul ${LOCAL_DATE} | weight entries: ${entries.length} | daily and goals: ${goals.currentWeightKg} kg`);
  console.log('Duplicate delivery changed only the delivery ledger and generated no second reply.');

  if (verifyRejections) {
    const invalid = textFixtureWith(payload, 'wamid.DEMO.INVALID.WEIGHT', 'kilo 450');
    assert.equal(adapter.handleWhatsAppWebhookPayload(invalid, options).ok, false);
    const unlinked = textFixtureWith(payload, 'wamid.DEMO.UNLINKED.WEIGHT', normalized.text, '12025550199');
    const denied = adapter.handleWhatsAppWebhookPayload(unlinked, options);
    assert.equal(denied.coreResult.intent, 'await_invite_code');
    assert.equal(denied.coreResult.userId, null);
    const checked = snapshotFiles(rootDir);
    for (const file of [weightFile, dayFile, goalsFile, 'runtime/outbox/messages.json']) {
      assert.equal(checked.get(file), written.get(file), `rejected input changed ${file}`);
    }
    assert.equal(time.getNowOverride(), null);
    console.log('L1 checks passed for the linked sender, duplicate delivery, out-of-range weight and unlinked sender.');
  }
}

function main() {
  const projectRoot = fs.realpathSync(path.join(__dirname, '..'));
  const sandboxParent = path.join(projectRoot, '.vera-l1-sandbox');
  assert.ok(process.allowedNodeEnvironmentFlags.has('--allow-net') && process.permission?.has('net') === false,
    'Start L1 with a Node permission model that denies network access.');
  assert.ok(process.permission.has('fs.write', sandboxParent) && !process.permission.has('fs.write', projectRoot),
    'Grant write permission only to the L1 sandbox.');

  // Keep the Windows OS directories needed by OpenSSL and drop inherited application settings.
  for (const name of Object.keys(process.env)) {
    if (process.platform === 'win32' && /^(SystemRoot|windir)$/i.test(name)) continue;
    delete process.env[name];
  }
  process.env.VERA_TEST_MUTABLE_ROOT = sandboxParent;

  // Exclusive creation ensures an existing workspace directory is never owned by this run.
  fs.mkdirSync(sandboxParent);
  try {
    runWeightDemo(process.argv.includes('--verify'));
  } finally {
    const resolved = fs.realpathSync(sandboxParent);
    assert.equal(resolved, sandboxParent);
    fs.rmSync(resolved, { recursive: true });
  }
}

main();
