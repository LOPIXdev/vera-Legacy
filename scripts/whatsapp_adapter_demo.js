#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const auth = require('../src/modules/auth');
const time = require('../src/core/time_utils');
const adapter = require('../src/channels/whatsapp_adapter');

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-whatsapp-demo-'));
  copyDirSync(path.join(ROOT, 'config'), path.join(tmp, 'config'));
  fs.mkdirSync(path.join(tmp, 'auth'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(tmp, 'auth', 'linked_identities.json'), '[]\n');
  auth.createUser(tmp, 'Default User', 'default');
  return tmp;
}

function loadFixture(name) {
  const fp = path.join(ROOT, 'scripts', 'fixtures', name);
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function setTextBody(payload, body) {
  payload.entry[0].changes[0].value.messages[0].text.body = body;
  return payload;
}

function printRun(rootDir, title, payload, options) {
  const res = adapter.handleWhatsAppWebhookPayload(payload, Object.assign({ rootDir }, options));
  console.log(`--- ${title} ---`);
  console.log('Normalized:');
  console.log(JSON.stringify(res.normalized, null, 2));
  console.log('Core result:');
  console.log(JSON.stringify(res.coreResult, null, 2));
  console.log('Mock outgoing:');
  console.log(JSON.stringify(res.outgoing, null, 2));
  console.log('');
}

function main() {
  console.log('=== VERA WhatsApp Adapter Demo ===\n');
  console.log('WARNING: Demo uses a temporary sandbox root and does not mutate live auth/users/outbox.\n');
  const tmpDir = setupTmpRoot();

  try {
    time.clearNowOverride();

    const startNow = '2026-05-10T08:00:00';
    const expiredNow = '2026-06-10T08:00:00';
    const invite = auth.createInviteCode(tmpDir, 'default', { now: startNow });
    console.log(`Sandbox root: ${tmpDir}`);
    console.log(`Generated first access code: ${invite.code}\n`);

    printRun(tmpDir, 'Unlinked text message: profil', loadFixture('whatsapp_text_unlinked.json'), { now: startNow });

    const invitePayload = setTextBody(loadFixture('whatsapp_text_invite_code.json'), invite.code);
    printRun(tmpDir, 'Invite code linking + 30-day access grant', invitePayload, { now: startNow });

    printRun(tmpDir, 'Linked active text message: kilo 92.4', loadFixture('whatsapp_text_weight.json'), { now: startNow });

    const expiredReportPayload = setTextBody(cloneJson(loadFixture('whatsapp_text_weight.json')), 'rapor');
    expiredReportPayload.entry[0].changes[0].value.messages[0].id = 'wamid.REPORT.EXPIRED';
    printRun(tmpDir, 'Linked but expired identity sends rapor', expiredReportPayload, { now: expiredNow });

    const secondInvite = auth.createInviteCode(tmpDir, 'default', { now: expiredNow });
    console.log(`Generated renewal code: ${secondInvite.code}\n`);

    const renewPayload = setTextBody(cloneJson(loadFixture('whatsapp_text_invite_code.json')), secondInvite.code);
    renewPayload.entry[0].changes[0].value.messages[0].id = 'wamid.RENEW';
    printRun(tmpDir, 'Expired identity sends new code -> access renewed', renewPayload, { now: expiredNow });

    const renewedReportPayload = setTextBody(cloneJson(loadFixture('whatsapp_text_weight.json')), 'rapor');
    renewedReportPayload.entry[0].changes[0].value.messages[0].id = 'wamid.REPORT.RENEWED';
    printRun(tmpDir, 'Renewed identity sends rapor again', renewedReportPayload, { now: expiredNow });

    printRun(tmpDir, 'Audio payload stub', loadFixture('whatsapp_audio_stub.json'), { now: startNow });

    console.log('=== Demo done ===');
  } finally {
    time.clearNowOverride();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[whatsapp_adapter_demo] ' + (err.stack || err.message));
    process.exit(1);
  }
}
