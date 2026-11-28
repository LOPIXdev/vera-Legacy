#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { createWebhookServer } = require('../src/server/webhook_server');
const twilioAdapter = require('../src/providers/twilio_whatsapp_adapter');
const twilioSignature = require('../src/security/twilio_signature');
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-twilio-demo-'));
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

function localHttpRequestJson(port, pathname, bodyObj) {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

function localHttpRequestForm(port, pathname, formObj) {
  return new Promise((resolve, reject) => {
    const bodyStr = new URLSearchParams(formObj).toString();
    const bodyBuf = Buffer.from(bodyStr, 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': bodyBuf.length
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

async function runDemo() {
  console.log('\nVERA Step 4C — Twilio WhatsApp Adapter Demo');
  console.log('=============================================');
  console.log('WARNING: Local skeleton only. No live Twilio API calls.\n');

  process.env.VERA_LLM_MODE = 'off';
  delete process.env.VERA_GEMINI_ENABLED;

  const tmpDir = setupTmpRoot();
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

  // Start webhook server
  const server = createWebhookServer({ rootDir: tmpDir, logging: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  console.log(`  Server: http://127.0.0.1:${port}\n`);

  try {
    // Step 1: Unlinked Twilio user -> await_invite_code
    // Uses invite_code fixture (unlinked WaId: 12025550131)
    await step('Twilio unlinked text -> await_invite_code', async () => {
      const form = loadFixture('twilio_whatsapp_text_invite_code.json');
      const r = await localHttpRequestJson(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'await_invite_code', `intent: ${intent}`);
      check(r.json.provider === 'twilio_whatsapp', `provider: ${r.json.provider}`);
      console.log(`      intent: ${intent}`);
    });

    // Create invite code for default user
    const inv = auth.createInviteCode(tmpDir, 'default', {});
    const inviteCode = inv.code;
    const maskedCode = inviteCode.slice(0, -4) + '****';
    console.log(`  [*] Invite code created: ${maskedCode}`);

    // Step 2: Twilio invite code -> invite_code_linked
    await step('Twilio invite code text -> invite_code_linked', async () => {
      const form = cloneJson(loadFixture('twilio_whatsapp_text_invite_code.json'));
      form.Body = inviteCode;
      const r = await localHttpRequestJson(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'invite_code_linked', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Now use the weight fixture (WaId 12025550115 — pre-linked below)
    const inv2 = auth.createInviteCode(tmpDir, 'default', {});
    auth.linkIdentityToUser(tmpDir, 'whatsapp', '12025550115', inv2.code);

    // Step 3: Twilio linked weight text -> weight_log
    await step('Twilio linked weight text -> weight_log', async () => {
      const form = loadFixture('twilio_whatsapp_text_weight.json');
      const r = await localHttpRequestJson(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'weight_log', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Step 4: Twilio audio -> audio_stub
    await step('Twilio audio form -> audio_stub', async () => {
      const form = loadFixture('twilio_whatsapp_audio_stub.json');
      const r = await localHttpRequestJson(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'audio_stub', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Step 5: Twilio image -> photo_meal_estimate_pending
    await step('Twilio image form -> photo_meal_estimate_pending', async () => {
      const form = loadFixture('twilio_whatsapp_image_stub.json');
      const r = await localHttpRequestJson(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'photo_meal_estimate_pending', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Step 6: form-urlencoded also works
    await step('Twilio form-urlencoded body accepted', async () => {
      const form = loadFixture('twilio_whatsapp_text_weight.json');
      const r = await localHttpRequestForm(port, '/webhook/twilio/whatsapp', form);
      check(r.status === 200, `status ${r.status}`);
      const intent = r.json && r.json.coreResultSummary && r.json.coreResultSummary.intent;
      check(intent === 'weight_log', `intent: ${intent}`);
      console.log(`      intent: ${intent}`);
    });

    // Step 7: Existing Meta endpoint still works
    await step('Existing POST /webhook/whatsapp still works (Meta endpoint)', async () => {
      const metaPayload = JSON.parse(
        fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'fixtures', 'whatsapp_text_weight.json'), 'utf8')
      );
      const bodyBuf = Buffer.from(JSON.stringify(metaPayload), 'utf8');
      const r = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1', port,
          path: '/webhook/whatsapp', method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length }
        }, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
            resolve({ status: res.statusCode, json });
          });
        });
        req.on('error', reject);
        req.write(bodyBuf);
        req.end();
      });
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.coreResultSummary, 'has coreResultSummary');
    });

  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  // Step 8: Build future Twilio outbound request (no network call)
  await step('buildTwilioOutboundRequest creates request shape without network call', async () => {
    const msg = { provider: 'whatsapp', to: '12025550115', messageType: 'text', text: 'Kilon kaydedildi: 92.4 kg.' };
    const result = twilioAdapter.buildTwilioOutboundRequest(msg, {
      twilioWhatsAppFrom: 'whatsapp:+12025550102',
      twilioAccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
    });
    check(result.ok === true, 'buildTwilioOutboundRequest should succeed');
    check(result.liveReady === false, 'liveReady must be false');
    check(result.request && result.request.form, 'request.form must exist');
    check(result.request.form.To === 'whatsapp:+12025550115', `To: ${result.request.form.To}`);
    check(result.request.form.From === 'whatsapp:+12025550102', `From: ${result.request.form.From}`);
    check(result.request.form.Body === 'Kilon kaydedildi: 92.4 kg.', `Body: ${result.request.form.Body}`);
    const raw = JSON.stringify(result);
    check(!raw.includes('TWILIO_AUTH_TOKEN') && !raw.includes('real-token'), 'No token in request');
    console.log(`      To: ${result.request.form.To}, liveReady: ${result.liveReady}`);
  });

  // Step 9: Config validation shows not live-ready with missing credentials
  await step('validateTwilioConfig: not live-ready without credentials', async () => {
    const result = twilioAdapter.validateTwilioConfig({
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_WHATSAPP_FROM: '',
      VERA_PUBLIC_WEBHOOK_BASE_URL: ''
    });
    check(result.localReady === true, 'localReady should be true');
    check(result.liveReady === false, 'liveReady should be false with missing credentials');
    check(result.missingFields.includes('TWILIO_ACCOUNT_SID'), 'Should report missing SID');
    check(result.missingFields.includes('TWILIO_AUTH_TOKEN'), 'Should report missing token');
    const raw = JSON.stringify(result);
    check(!raw.includes('real-token') && !raw.includes('Bearer '), 'No secrets in output');
    console.log(`      localReady: ${result.localReady}, liveReady: ${result.liveReady}, missing: ${result.missingFields.length}`);
  });

  // Step 10: Signature helper self-test with fake token
  await step('Signature helper self-consistency test with fake token', async () => {
    const fakeToken = 'FAKE_LOCAL_TEST_TOKEN_NOT_REAL';
    const fakeUrl = 'https://example.com/webhook/twilio/whatsapp';
    const fakeParams = { Body: 'kilo 92.4', From: 'whatsapp:+12025550115', NumMedia: '0' };

    const sig = twilioSignature.computeTwilioSignature(fakeUrl, fakeParams, fakeToken);
    check(typeof sig === 'string' && sig.length > 0, 'signature should be non-empty string');

    const valid = twilioSignature.validateTwilioSignature({
      url: fakeUrl,
      params: fakeParams,
      signature: sig,
      authToken: fakeToken,
      mode: 'required'
    });
    check(valid.ok === true, `signature should be valid, got: ${valid.error}`);

    const invalid = twilioSignature.validateTwilioSignature({
      url: fakeUrl,
      params: fakeParams,
      signature: 'INVALIDSIGNATURE==',
      authToken: fakeToken,
      mode: 'required'
    });
    check(invalid.ok === false, 'wrong signature should fail');
    check(invalid.error === 'signature_mismatch', `error: ${invalid.error}`);

    // disabled mode always passes
    const disabled = twilioSignature.validateTwilioSignature({
      url: fakeUrl, params: fakeParams, signature: null, authToken: null, mode: 'disabled'
    });
    check(disabled.ok === true, 'disabled mode should always pass');

    console.log(`      sig computed, valid: ${valid.ok}, invalid correctly rejected: ${!invalid.ok}`);
  });

  // Cleanup tmp dir
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}

  console.log('');
  console.log(`  Result: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('  Some demo steps failed — check output above.');
    process.exit(1);
  } else {
    console.log('  All demo steps passed. No live Twilio calls made.\n');
  }
}

runDemo().catch(err => {
  console.error('[twilio-demo] ' + (err && (err.stack || err.message) || err));
  process.exit(1);
});
