#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const { processMessage } = require('../src/core/message_processor');
const auth = require('../src/modules/auth');
const memory = require('../src/modules/memory');
const time = require('../src/core/time_utils');
const reset = require('./reset_demo_user');
const { createDemoSandbox, printSandboxWarning, maskCode } = require('./demo_sandbox');

function send(rootDir, opts) {
  const displayMessage = typeof opts.maskMessage === 'function' ? opts.maskMessage(opts.message) : opts.message;
  const r = processMessage(Object.assign({ rootDir }, opts));
  console.log(`> [${opts.provider || 'cli'}] ${displayMessage}`);
  console.log(`  intent  : ${r.intent}`);
  console.log(`  user    : ${r.userId || '(unlinked)'}`);
  console.log(`  reply   : ${String(r.responseText || '').split('\n').join('\n            ')}`);
  console.log('');
  return r;
}

function listFilesUnder(rootDir, dir, depth) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  function walk(d, dleft) {
    if (dleft < 0) return;
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, dleft - 1);
      else found.push(path.relative(rootDir, p));
    }
  }
  walk(dir, depth == null ? 4 : depth);
  return found.sort();
}

function main() {
  const sandboxRoot = createDemoSandbox('vera-run-demo-');

  console.log('=== VERA V0.1 Demo ===\n');
  printSandboxWarning();
  console.log(`Sandbox root: ${sandboxRoot}\n`);

  console.log('--- Reset demo user (users/default) ---');
  reset.reset(sandboxRoot, 'default');
  auth.ensureDefaultUser(sandboxRoot);
  time.clearNowOverride();
  console.log('OK\n');

  const provider = 'whatsapp';
  const identity = '12025550115';
  const baseNow = '2026-05-10T08:00:00';

  console.log('--- Create one-time invite code for default user ---');
  const invite = auth.createInviteCode(sandboxRoot, 'default', { now: baseNow });
  console.log(`Generated: ${maskCode(invite.code)}\n`);

  console.log('--- Step 0: unlinked WhatsApp identity sends a message ---');
  send(sandboxRoot, { provider, providerUserId: identity, message: 'profil', now: baseNow });

  console.log('--- Step 1: identity sends invite code -> linking ---');
  send(sandboxRoot, { provider, providerUserId: identity, message: invite.code, now: baseNow, maskMessage: maskCode });

  console.log('--- Linked sequence ---');
  send(sandboxRoot, { provider, providerUserId: identity, message: 'profil', now: baseNow });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'kilo 92.4', now: baseNow });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'sabah 2 yumurta 1 dilim ekmek yedim', now: baseNow, mealSemanticMode: 'mock' });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'bugun 7200 adim attim', now: baseNow });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'uyudum', now: '2026-05-09T23:30:00' });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'uyandim', now: '2026-05-10T07:05:00' });
  send(sandboxRoot, { provider, providerUserId: identity, message: 'rapor', now: baseNow });

  console.log('--- Update MEMORY.md ---');
  const memPath = memory.update(sandboxRoot, 'default');
  console.log('  ' + path.relative(sandboxRoot, memPath) + '\n');

  console.log('--- Created files (sample) ---');
  const sample = listFilesUnder(sandboxRoot, path.join(sandboxRoot, 'users', 'default'), 4);
  for (const f of sample.slice(0, 40)) console.log('  ' + f);
  if (sample.length > 40) console.log(`  ... (+${sample.length - 40} more)`);

  console.log('\n=== Demo done ===');
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[run_demo] ' + (err.stack || err.message));
    process.exit(1);
  }
}
