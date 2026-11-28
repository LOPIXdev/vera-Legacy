#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const outbox = require('../src/modules/outbox');
const outboundSender = require('../src/channels/outbound_sender');
const { createWebhookServer } = require('../src/server/webhook_server');
const auth = require('../src/modules/auth');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    const sp = path.join(src, f);
    const dp = path.join(dst, f);
    if (fs.statSync(sp).isDirectory()) copyDirSync(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

function setupTmpRoot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-outbound-demo-'));
  copyDirSync(path.join(PROJECT_ROOT, 'config'), path.join(tmp, 'config'));
  fs.mkdirSync(path.join(tmp, 'auth'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'linked_identities.json'), '[]\n');
  auth.createUser(tmp, 'Demo User', 'default');
  return tmp;
}

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'fixtures', name), 'utf8'));
}

function cloneJson(v) { return JSON.parse(JSON.stringify(v)); }

function check(cond, msg) {
  if (!cond) throw new Error('ASSERTION FAILED: ' + msg);
}

function localHttpRequest(method, port, pathname, body) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body != null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: bodyBuf
        ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length }
        : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, body: raw, json });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function runDemo() {
  console.log('\nVERA Step 4B — Local Outbound Sender & Outbox Demo');
  console.log('===================================================');
  console.log('WARNING: Local skeleton only. Uses a temporary sandbox root and makes no live WhatsApp sending.\n');

  process.env.VERA_LLM_MODE = 'off';
  delete process.env.VERA_GEMINI_ENABLED;

  const tmpDir = setupTmpRoot();
  console.log(`  Sandbox root: ${tmpDir}\n`);
  let passed = 0;
  let failed = 0;

  async function step(label, fn) {
    process.stdout.write(`  [${passed + failed + 1}] ${label} ... `);
    try {
      await fn();
      console.log('OK');
      passed++;
    } catch (e) {
      console.log('FAIL: ' + e.message);
      failed++;
    }
  }

  try {
    // 1. Reset outbox
    await step('Reset outbox', async () => {
      outbox.resetOutbox(tmpDir);
      const msgs = outbox.listOutboxMessages(tmpDir);
      check(msgs.length === 0, 'Outbox should be empty after reset');
    });

    // 2. Enqueue a message in queue_only mode
    await step('Enqueue mock WhatsApp text message (queue_only mode)', async () => {
      const mockMessage = {
        provider: 'whatsapp',
        to: '12025550115',
        messageType: 'text',
        text: 'Kilon kaydedildi: 92.4 kg.',
        context: { inReplyToMessageId: 'wamid.WEIGHT' }
      };
      const result = outboundSender.sendOutboundMessage(mockMessage, {
        rootDir: tmpDir,
        outboundMode: 'queue_only',
        source: 'webhook',
        intent: 'weight_log'
      });
      check(result.ok === true, 'sendOutboundMessage should succeed');
      check(result.mode === 'queue_only', 'mode should be queue_only');
      check(result.outboxId && result.outboxId.startsWith('out_'), 'outboxId should be set');
      check(result.status === 'queued', 'status should be queued');
    });

    // 3. List outbox: verify queued
    await step('List outbox: 1 queued message', async () => {
      const msgs = outbox.listOutboxMessages(tmpDir);
      check(msgs.length === 1, `Expected 1 message, got ${msgs.length}`);
      check(msgs[0].status === 'queued', `Expected queued, got ${msgs[0].status}`);
      check(msgs[0].localOnly === true, 'localOnly should be true');
      check(!JSON.stringify(msgs[0]).includes('token'), 'No tokens in outbox');
      console.log(`      outboxId: ${msgs[0].outboxId}, status: ${msgs[0].status}`);
    });

    // 4. Process mock: mark sent
    await step('Process queued messages (mock mode -> sent_mock)', async () => {
      const result = outboundSender.processQueuedOutbox({ rootDir: tmpDir });
      check(result.ok === true, 'processQueuedOutbox should succeed');
      check(result.processed === 1, `Expected 1 processed, got ${result.processed}`);
      check(result.results[0].ok === true, 'First result should be ok');
      check(result.results[0].status === 'sent_mock', 'status should be sent_mock');
    });

    // 5. List outbox: verify sent_mock
    await step('List outbox: message is now sent_mock', async () => {
      const msgs = outbox.listOutboxMessages(tmpDir);
      check(msgs.length === 1, 'Should still have 1 message');
      check(msgs[0].status === 'sent_mock', `Expected sent_mock, got ${msgs[0].status}`);
    });

    // 6. Direct mock send
    await step('Direct mock send enqueues + marks sent_mock', async () => {
      outbox.resetOutbox(tmpDir);
      const mockMessage = {
        provider: 'whatsapp',
        to: '12025550130',
        messageType: 'text',
        text: '7200 adım kaydedildi!'
      };
      const result = outboundSender.sendOutboundMessage(mockMessage, {
        rootDir: tmpDir,
        outboundMode: 'mock',
        source: 'demo',
        intent: 'activity_log'
      });
      check(result.ok === true, 'mock send should succeed');
      check(result.mode === 'mock', `mode should be mock, got ${result.mode}`);
      check(result.status === 'sent_mock', `status should be sent_mock, got ${result.status}`);
    });

    // 7. Disabled mode refuses safely
    await step('Disabled mode refuses outbound safely', async () => {
      const mockMessage = {
        provider: 'whatsapp',
        to: '12025550115',
        messageType: 'text',
        text: 'test'
      };
      const result = outboundSender.sendOutboundMessage(mockMessage, {
        outboundMode: 'disabled'
      });
      check(result.ok === false, 'disabled mode should return ok:false');
      check(result.error === 'outbound_disabled', `error should be outbound_disabled, got ${result.error}`);
      check(result.localOnly === true, 'localOnly should be true');
    });

    // 8. Live mode refuses safely
    await step('Live mode refuses safely (not implemented)', async () => {
      const mockMessage = {
        provider: 'whatsapp',
        to: '12025550115',
        messageType: 'text',
        text: 'test'
      };
      const result = outboundSender.sendOutboundMessage(mockMessage, {
        outboundMode: 'live'
      });
      check(result.ok === false, 'live mode should return ok:false');
      check(result.error === 'live_not_implemented', `error should be live_not_implemented, got ${result.error}`);
    });

    await step('Meta live mode refuses safely without allowLiveNetwork', async () => {
      outbox.resetOutbox(tmpDir);
      const result = await outboundSender.sendOutboundMessage({
        provider: 'whatsapp',
        providerAdapter: 'meta_whatsapp',
        to: '12025550115',
        messageType: 'text',
        text: 'Kontrollu live test yok'
      }, {
        rootDir: tmpDir,
        outboundMode: 'live',
        outboundProvider: 'meta_whatsapp',
        metaPhoneNumberId: '12025550101',
        metaAccessToken: 'FAKE_META_ACCESS_TOKEN_DEMO_ONLY'
      });
      check(result.ok === false, 'meta live refusal should return ok:false');
      check(result.error === 'live_network_not_allowed', `error should be live_network_not_allowed, got ${result.error}`);
      check(result.status === 'failed_live', `status should be failed_live, got ${result.status}`);
      const failed = outbox.getOutboxMessage(tmpDir, result.outboxId);
      check(!!failed, 'failed live outbox audit should exist');
      check(failed.status === 'failed_live', `outbox status should be failed_live, got ${failed.status}`);
      check(!JSON.stringify(failed).includes('FAKE_META_ACCESS_TOKEN_DEMO_ONLY'), 'token must not be stored');
    });

    // 9. Webhook server with mock outbound mode
    outbox.resetOutbox(tmpDir);
    const inv = auth.createInviteCode(tmpDir, 'default', {});
    auth.linkIdentityToUser(tmpDir, 'whatsapp', '12025550115', inv.code);

    const server = createWebhookServer({
      rootDir: tmpDir,
      logging: false,
      outboundMode: 'mock'
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    await step('Webhook POST with outboundMode=mock includes outbound summary', async () => {
      const payload = loadFixture('whatsapp_text_weight.json');
      const r = await localHttpRequest('POST', port, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.outbound, 'response should have outbound field');
      check(r.json.outbound.mode === 'mock', `outbound.mode should be mock, got ${r.json.outbound.mode}`);
      check(r.json.outbound.outboxId, 'outbound.outboxId should be set');
      check(r.json.outbound.status === 'sent_mock', `outbound.status should be sent_mock, got ${r.json.outbound.status}`);
      check(r.json.outbound.ok === true, 'outbound.ok should be true');
      console.log(`      outboxId: ${r.json.outbound.outboxId}, status: ${r.json.outbound.status}`);
    });

    await step('Webhook POST: outbox has sent_mock message', async () => {
      const msgs = outbox.listOutboxMessages(tmpDir, { status: 'sent_mock' });
      check(msgs.length >= 1, `Expected at least 1 sent_mock, got ${msgs.length}`);
      check(msgs[0].localOnly === true, 'message should be localOnly');
      // Ensure no tokens stored
      const raw = JSON.stringify(msgs[0]);
      check(!raw.includes('WHATSAPP_ACCESS_TOKEN'), 'No token in outbox message');
    });

    await step('Webhook response does not include secrets or tokens', async () => {
      const payload = loadFixture('whatsapp_text_weight.json');
      const r = await localHttpRequest('POST', port, '/webhook/whatsapp', payload);
      const raw = JSON.stringify(r.json);
      check(!raw.includes('WHATSAPP_ACCESS_TOKEN'), 'No token in response');
      check(!raw.includes('base64'), 'No base64 in response');
    });

    await new Promise(resolve => server.close(resolve));

    // 10. Webhook server default mode (disabled) has no outbound field
    const server2 = createWebhookServer({
      rootDir: tmpDir,
      logging: false
      // no outboundMode -> disabled by default
    });
    await new Promise(resolve => server2.listen(0, '127.0.0.1', resolve));
    const port2 = server2.address().port;

    await step('Webhook POST default mode: no outbound field (disabled)', async () => {
      const payload = loadFixture('whatsapp_text_weight.json');
      const r = await localHttpRequest('POST', port2, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      check(!r.json.outbound, 'response should NOT have outbound field when disabled');
    });

    await new Promise(resolve => server2.close(resolve));

    // 11. markOutboxFailed works
    await step('markOutboxFailed sets failed_mock and lastError', async () => {
      outbox.resetOutbox(tmpDir);
      const enq = outbox.enqueueOutboundMessage(tmpDir, {
        provider: 'whatsapp', to: '12025550115', messageType: 'text', text: 'test'
      }, { source: 'test' });
      const failed = outbox.markOutboxFailed(tmpDir, enq.outboxId, 'mock_failure_reason');
      check(failed.status === 'failed_mock', `status should be failed_mock, got ${failed.status}`);
      check(failed.lastError === 'mock_failure_reason', 'lastError should be set');
      check(failed.attempts >= 1, 'attempts should be incremented');
    });

    // 12. resetOutbox clears queue
    await step('resetOutbox clears all messages', async () => {
      outbox.resetOutbox(tmpDir);
      const msgs = outbox.listOutboxMessages(tmpDir);
      check(msgs.length === 0, `Expected 0 messages after reset, got ${msgs.length}`);
    });

  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  console.log('');
  console.log(`  Result: ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    console.log('  Some demo steps failed — check output above.');
    process.exit(1);
  } else {
    console.log('  All demo steps passed. No live WhatsApp calls made.\n');
  }
}

runDemo().catch(err => {
  console.error('[outbound-demo] ' + (err && (err.stack || err.message) || err));
  process.exit(1);
});
