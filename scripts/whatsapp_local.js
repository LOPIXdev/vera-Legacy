#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const USER_ID = 'demo';
const PROFILE = 'Örnek Kullanıcı';
const NOW = '2026-05-09T21:00:00.000Z';
const DESTINATION = 'demo-inbox';
const SESSION_MARKER = '.vera-demo-session';

function offlineRuntime(test = false) {
  const projectRoot = fs.realpathSync(path.join(__dirname, '..'));
  const runtime = path.join(projectRoot, test ? '.vera-local-test' : '.vera-local-runtime');
  assert.ok(process.allowedNodeEnvironmentFlags.has('--allow-net') && process.permission?.has('net') === false,
    'VERA yerel örneğini ağ erişimi kapalı Node izinleriyle başlatın.');
  assert.ok(process.permission.has('fs.write', runtime) && !process.permission.has('fs.write', projectRoot),
    'Yazma iznini yalnızca demo çalışma dizinine verin.');
  for (const name of Object.keys(process.env)) {
    if (process.platform === 'win32' && /^(SystemRoot|windir)$/i.test(name)) continue;
    delete process.env[name];
  }
  process.env.VERA_TEST_MUTABLE_ROOT = runtime;
  process.env.VERA_MEAL_CLARIFICATION_CONTROLLER_V3_MODE = 'takeover';
  return runtime;
}

function isLocalDirectory(dir) {
  const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory() || fs.realpathSync(dir) !== dir) {
    throw new Error('Demo dizini yerel ve bağlantısız bir klasör olmalı.');
  }
  return true;
}

function assertPlainDemoTree(dir) {
  for (const name of fs.readdirSync(dir)) {
    const child = path.join(dir, name);
    const stat = fs.lstatSync(child);
    if (stat.isFile()) continue;
    if (!stat.isDirectory() || fs.realpathSync(child) !== child) {
      throw new Error('Demo dizininde bağlantı veya özel dosya var. İşlem durduruldu.');
    }
    assertPlainDemoTree(child);
  }
}

function removeDemoDirectory(runtime, dir) {
  if (path.dirname(dir) !== runtime) throw new Error('Demo çalışma dizini dışında silme yapılamaz.');
  if (!isLocalDirectory(dir)) return;
  assertPlainDemoTree(dir);
  fs.rmSync(dir, { recursive: true });
}

function hasSession(session) {
  if (!isLocalDirectory(session)) return false;
  const marker = fs.lstatSync(path.join(session, SESSION_MARKER), { throwIfNoEntry: false });
  if (!marker?.isFile()) throw new Error('Bu klasör VERA demo oturumu olarak tanınmadı.');
  assertPlainDemoTree(session);
  return true;
}

function seedSession(runtime, session) {
  const { createDemoSandbox } = require('./demo_sandbox');
  const auth = require('../src/modules/auth');
  const adapter = require('../src/channels/whatsapp_adapter');
  const fixture = require('./fixtures/whatsapp_text_weight.json');
  const seed = createDemoSandbox('seed-', { defaultUserId: USER_ID, defaultUserName: PROFILE });
  try {
    const { providerUserId } = adapter.normalizeWhatsAppPayload(fixture);
    const invite = auth.createInviteCode(seed, USER_ID, { now: NOW });
    assert.ok(auth.linkIdentityToUser(seed, 'whatsapp', providerUserId, invite.code, { now: NOW }).ok);
    fs.writeFileSync(path.join(seed, SESSION_MARKER), 'VERA local demo\n');
    fs.renameSync(seed, session);
  } catch (error) {
    removeDemoDirectory(runtime, seed);
    throw error;
  }
}

function deliverMock(rootDir, reply, intent) {
  const outbox = require('../src/modules/outbox');
  const sender = require('../src/channels/outbound_sender');
  const messageId = reply.context?.inReplyToMessageId;
  assert.ok(messageId && reply.meta?.localOnly && reply.provider === 'whatsapp');
  const existing = outbox.listOutboxMessages(rootDir, { provider: 'whatsapp' }).find(entry =>
    entry.to === DESTINATION && entry.context?.inReplyToMessageId === messageId);
  if (existing) return existing.status;

  const sent = sender.sendOutboundMessage({ ...reply, to: DESTINATION }, {
    rootDir, outboundMode: 'mock', source: 'local_demo', intent, now: NOW, userId: USER_ID
  });
  if (!sent.ok || !sent.localOnly) throw new Error('Yanıt yerel giden kutusuna kaydedilemedi.');
  return sent.status;
}

function sendText(rootDir, text, messageId = `wamid.DEMO.${crypto.randomUUID()}`) {
  const adapter = require('../src/channels/whatsapp_adapter');
  const payload = structuredClone(require('./fixtures/whatsapp_text_weight.json'));
  const value = payload.entry[0].changes[0].value;
  const message = value.messages[0];
  value.contacts[0].profile.name = PROFILE;
  message.text.body = text;
  message.id = messageId;
  message.timestamp = String(Date.parse(NOW) / 1000);
  const result = adapter.handleWhatsAppWebhookPayload(payload, {
    rootDir, now: NOW, profileSemanticMode: 'disabled', mealSemanticMode: 'mock',
    mealClarificationV2BridgeMode: 'off'
  });
  assert.ok(result.coreResult, 'Yerel metin işlemi eşzamanlı tamamlanmalı.');
  return {
    ...result,
    mockStatus: result.outgoing ? deliverMock(rootDir, result.outgoing, result.coreResult.intent) : null
  };
}

function showOutbox(session, print) {
  const outbox = require('../src/modules/outbox');
  const entries = hasSession(session) ? outbox.listOutboxMessages(session) : [];
  print(`Yerel giden kutusu · ${entries.length} yanıt`);
  for (const [index, entry] of entries.entries()) {
    print(`${index + 1}. ${entry.status} · ${entry.text}`);
  }
}

async function chat(session, input, print) {
  const time = require('../src/core/time_utils');
  print(`VERA · ${PROFILE} · ${time.localDateString(new Date(NOW))} Europe/Istanbul`);
  print('WhatsApp benzetimi ve taklit öğün yorumu. Yalnızca kurmaca veriler kullanın.');
  print('/giden  Yerel giden kutusu    /çık  Çıkış');
  const lines = readline.createInterface({ input, terminal: Boolean(input.isTTY), output: process.stdout });
  lines.on('SIGINT', () => lines.close());
  lines.setPrompt('Siz > ');
  try {
    if (input.isTTY) lines.prompt();
    for await (const line of lines) {
      const text = line.trim();
      if (text === '/çık') break;
      if (text === '/giden') {
        showOutbox(session, print);
      } else if (text) {
        const result = sendText(session, text);
        if (result.outgoing) {
          print(`VERA  ${result.outgoing.text}`);
          if (result.coreResult.intent === 'report' && result.coreResult.ok) {
            const meals = result.coreResult.result.meals;
            if (meals.length) print(`Kayıtlı öğünler · ${meals.map(meal => meal.summary).join(', ')}`);
          }
          print(`Yerel teslim · ${result.mockStatus}`);
        }
      }
      if (input.isTTY) lines.prompt();
    }
  } finally {
    lines.close();
  }
}

async function runCommand(args, runtime, input = process.stdin, print = console.log) {
  const [command = 'chat'] = args;
  if (args.length > 1 || !['chat', 'outbox', 'reset'].includes(command)) {
    throw new Error('Kullanım: npm run local -- [chat|outbox|reset]. Dosya yolu kabul edilmez.');
  }
  assert.equal(runtime, process.env.VERA_TEST_MUTABLE_ROOT, 'Demo çalışma dizini doğrulanamadı.');
  const session = path.join(runtime, 'session');
  const exists = isLocalDirectory(runtime);
  if (!exists && command !== 'chat') {
    return print(command === 'reset' ? 'Sıfırlanacak demo oturumu yok.' : 'Yerel giden kutusu · 0 yanıt');
  }
  if (!exists) fs.mkdirSync(runtime);
  const lock = path.join(runtime, '.active');
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Demo dizini kilitli. Açık yerel oturumu kapatın.');
    throw error;
  }
  try {
    if (command === 'outbox') {
      showOutbox(session, print);
    } else if (command === 'reset') {
      if (hasSession(session)) removeDemoDirectory(runtime, session);
      print('Demo oturumu ve yerel giden kutusu sıfırlandı.');
    } else {
      if (!hasSession(session)) seedSession(runtime, session);
      await chat(session, input, print);
    }
  } finally {
    fs.rmdirSync(lock);
  }
}

if (require.main === module) {
  (async () => runCommand(process.argv.slice(2), offlineRuntime()))().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { offlineRuntime, runCommand, sendText, deliverMock };
