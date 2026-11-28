#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { createWebhookServer } = require('../src/server/webhook_server');
const auth = require('../src/modules/auth');
const telnyxSmsInbox = require('../src/modules/telnyx_sms_inbox');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEMO_VERIFY_TOKEN = 'vera-demo-local-verify-token';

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-webhook-demo-'));
  copyDirSync(path.join(PROJECT_ROOT, 'config'), path.join(tmp, 'config'));
  fs.mkdirSync(path.join(tmp, 'auth'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'runtime', 'outbox'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'runtime', 'webhook_logs'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'linked_identities.json'), '[]\n');
  fs.writeFileSync(path.join(tmp, 'runtime', 'outbox', 'messages.json'), '{"messages":[]}\n');
  auth.createUser(tmp, 'Demo User', 'default');
  return tmp;
}

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'fixtures', name), 'utf8'));
}

function cloneJson(v) { return JSON.parse(JSON.stringify(v)); }

function localHttpRequest(method, baseUrl, pathname, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + pathname);
    const bodyBuf = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const options = {
      hostname: u.hostname,
      port: parseInt(u.port, 10),
      path: u.pathname + u.search,
      method,
      headers: bodyBuf
        ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length }
        : {}
    };
    const req = http.request(options, res => {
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

function check(cond, msg) {
  if (!cond) throw new Error('ASSERTION FAILED: ' + msg);
}

async function runDemo() {
  console.log('\nVERA Local Webhook Server Demo');
  console.log('==============================');
  console.log('WARNING: Local skeleton only. Uses a temporary sandbox root and makes no live WhatsApp send.\n');

  const tmpDir = setupTmpRoot();

  process.env.VERA_LLM_MODE = 'off';
  delete process.env.VERA_GEMINI_ENABLED;

  const server = createWebhookServer({
    rootDir: tmpDir,
    logging: false,
    verifyToken: DEMO_VERIFY_TOKEN
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  console.log(`  Sandbox root: ${tmpDir}`);
  console.log(`  Server: ${base}\n`);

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
    await step('GET /health', async () => {
      const r = await localHttpRequest('GET', base, '/health');
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.ok === true, 'ok true');
      check(r.json.mode === 'local', 'mode local');
      check(r.json.runtimeMode === 'local', 'runtimeMode local');
      check(r.json.service === 'VERA webhook server', 'service name');
      check(typeof r.json.startedAt === 'string', 'startedAt string');
      check(typeof r.json.uptimeSec === 'number', 'uptimeSec number');
    });

    await step('GET /webhook/whatsapp with correct token (challenge returned)', async () => {
      const path_ = '/webhook/whatsapp?hub.mode=subscribe'
        + `&hub.verify_token=${DEMO_VERIFY_TOKEN}`
        + '&hub.challenge=demo-challenge-xyz';
      const r = await localHttpRequest('GET', base, path_);
      check(r.status === 200, `status ${r.status}`);
      check(r.body === 'demo-challenge-xyz', `body: ${r.body}`);
    });

    await step('GET /webhook/whatsapp with wrong token (403)', async () => {
      const path_ = '/webhook/whatsapp?hub.mode=subscribe'
        + '&hub.verify_token=wrong-token'
        + '&hub.challenge=xyz';
      const r = await localHttpRequest('GET', base, path_);
      check(r.status === 403, `expected 403, got ${r.status}`);
    });

    await step('POST /webhook/whatsapp with invalid JSON (400)', async () => {
      const options = {
        hostname: '127.0.0.1',
        port,
        path: '/webhook/whatsapp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': 5 }
      };
      const r = await new Promise((resolve, reject) => {
        const req = http.request(options, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
            resolve({ status: res.statusCode, json });
          });
        });
        req.on('error', reject);
        req.write('{bad!');
        req.end();
      });
      check(r.status === 400, `expected 400, got ${r.status}`);
      check(r.json && r.json.ok === false, 'ok false');
    });

    await step('POST /webhook/whatsapp unlinked text -> await_invite_code', async () => {
      const payload = loadFixture('whatsapp_text_unlinked.json');
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.coreResultSummary, 'has coreResultSummary');
      const intent = r.json.coreResultSummary.intent;
      check(intent === 'await_invite_code', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Create invite code
    const inv = auth.createInviteCode(tmpDir, 'default', {});
    const inviteCode = inv.code;
    const maskedCode = inviteCode.slice(0, -4) + '****';
    console.log(`  [*] Invite code created: ${maskedCode}`);

    await step('POST /webhook/whatsapp invite code -> invite_code_linked', async () => {
      const payload = cloneJson(loadFixture('whatsapp_text_unlinked.json'));
      payload.entry[0].changes[0].value.messages[0].text.body = inviteCode;
      payload.entry[0].changes[0].value.messages[0].type = 'text';
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'invite_code_linked', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    await step('POST /webhook/whatsapp weight -> weight_log', async () => {
      const payload = loadFixture('whatsapp_text_weight.json');
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'weight_log', `intent: ${intent}`);
      check(!r.json.outbound, 'auto outbound should stay disabled by default');
      console.log(`      intent: ${intent}`);
    });

    await step('POST /webhook/whatsapp audio -> audio_stub (default mode)', async () => {
      const payload = loadFixture('whatsapp_audio_stub.json');
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'audio_stub', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    await step('POST /webhook/whatsapp image -> photo_meal_estimate_pending', async () => {
      const payload = loadFixture('whatsapp_image_food_stub.json');
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'photo_meal_estimate_pending', `intent: ${intent}`);
      check(r.json.localOnly === true, 'localOnly true');
      console.log(`      intent: ${intent}`);
    });

    await step('POST /webhook/whatsapp status callback -> status_callback_ignored', async () => {
      const payload = loadFixture('whatsapp_status_callback.json');
      const r = await localHttpRequest('POST', base, '/webhook/whatsapp', payload);
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.intent === 'status_callback_ignored', `intent: ${r.json && r.json.intent}`);
      check(!r.json.outbound, 'status callback should not trigger outbound');
    });

    await step('POST /webhook/telnyx/sms stores local inbox record only', async () => {
      const payload = {
        data: {
          id: 'evt_telnyx_demo_1',
          event_type: 'message.received',
          occurred_at: '2026-05-10T08:30:00.000Z',
          payload: {
            id: 'msg_telnyx_demo_1',
            direction: 'inbound',
            type: 'sms',
            from: { phone_number: '+12025550112' },
            to: [{ phone_number: '+12025550100' }],
            text: 'OTP 482913'
          }
        }
      };
      const r = await localHttpRequest('POST', base, '/webhook/telnyx/sms', payload);
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.ok === true, 'ok true');
      check(r.json && r.json.received === true, 'received true');
      check(r.json && r.json.tokenRequired === false, 'tokenRequired false in local mode');
      const latest = telnyxSmsInbox.readLatestSummary(tmpDir);
      check(latest && latest.latest && latest.latest.bodyText === 'OTP 482913', 'latest inbox body');
      const records = telnyxSmsInbox.listRecentMessages(tmpDir, { limit: 5 });
      check(records.length === 1, `record count: ${records.length}`);
      check(records[0].from === '+12025550112', `from: ${records[0].from}`);
      check(records[0].to === '+12025550100', `to: ${records[0].to}`);
    });

    await step('POST /webhook/whatsapp live auto-reply gate refuses without allowLiveNetwork', async () => {
      const liveServer = createWebhookServer({
        rootDir: tmpDir,
        logging: false,
        outboundMode: 'live',
        outboundProvider: 'meta_whatsapp',
        webhookAutoOutbound: 'true',
        metaAllowLiveNetwork: 'false',
        metaPhoneNumberId: '12025550101',
        metaAccessToken: 'FAKE_META_ACCESS_TOKEN_DEMO_ONLY'
      });
      await new Promise(resolve => liveServer.listen(0, '127.0.0.1', resolve));
      const livePort = liveServer.address().port;
      try {
        const payload = loadFixture('whatsapp_text_weight.json');
        const r = await localHttpRequest('POST', `http://127.0.0.1:${livePort}`, '/webhook/whatsapp', payload);
        check(r.status === 200, `status ${r.status}`);
        check(r.json && r.json.outbound, 'outbound summary should exist');
        check(r.json.outbound.provider === 'meta_whatsapp', `provider: ${r.json.outbound.provider}`);
        check(r.json.outbound.status === 'failed_live', `status: ${r.json.outbound.status}`);
        check(r.json.outbound.errorType === 'live_network_not_allowed', `errorType: ${r.json.outbound.errorType}`);
        check(r.json.localOnly === true, 'refused live path must stay localOnly');
        check(!JSON.stringify(r.json).includes('FAKE_META_ACCESS_TOKEN_DEMO_ONLY'), 'token must not appear in response');
      } finally {
        await new Promise(resolve => liveServer.close(resolve));
      }
    });

  } finally {
    await new Promise(resolve => server.close(resolve));
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log('');
  console.log(`  Result: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('  Some demo steps failed — check output above.');
    process.exit(1);
  } else {
    console.log('  All demo steps passed. Server closed cleanly.\n');
  }
}

runDemo().catch(err => {
  console.error('[webhook-demo] ' + (err && (err.stack || err.message) || err));
  process.exit(1);
});
