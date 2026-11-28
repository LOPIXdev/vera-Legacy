#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

function reset(rootDir, userId) {
  userId = userId || 'default';
  if (userId !== 'default') {
    throw new Error(`reset_demo_user is only allowed for users/default, got: ${userId}`);
  }
  const userDir = path.join(rootDir, 'users', userId);
  if (!fs.existsSync(userDir)) {
    throw new Error(`User dir not found: ${userDir}`);
  }

  const wipeDirs = [
    path.join(userDir, 'data', 'daily'),
    path.join(userDir, 'data', 'events'),
    path.join(userDir, 'reports', 'daily'),
    path.join(userDir, 'reports', 'weekly'),
    path.join(userDir, 'reports', 'dietitian'),
    path.join(userDir, 'exports', 'sheets_preview'),
    // Step 3E: wipe tmp media files on reset
    path.join(userDir, 'media', 'tmp')
  ];
  for (const d of wipeDirs) {
    if (fs.existsSync(d)) {
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        try {
          const st = fs.statSync(p);
          if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true });
          else fs.rmSync(p, { force: true });
        } catch (err) {
          console.error(`[reset_demo_user] cannot remove ${p}: ${err.message}`);
        }
      }
    } else {
      fs.mkdirSync(d, { recursive: true });
    }
  }

  fs.writeFileSync(path.join(userDir, 'data', 'weight.json'), '{\n  "entries": []\n}\n');
  fs.writeFileSync(path.join(userDir, 'data', 'activity.json'), '{\n  "entries": []\n}\n');
  fs.writeFileSync(path.join(userDir, 'data', 'sleep.json'),
    '{\n  "openSleepSession": null,\n  "entries": []\n}\n');
  fs.writeFileSync(path.join(userDir, 'data', 'pending_actions.json'),
    '{\n  "pending": []\n}\n');

  fs.writeFileSync(path.join(userDir, 'MEMORY.md'),
    `# VERA Memory - ${userId}\n\n_Last updated: never_\n`);

  // Step 3E: reset media manifest (keep directory, wipe manifest)
  const mediaDir = path.join(userDir, 'media');
  fs.mkdirSync(path.join(mediaDir, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'manifest.json'),
    '{\n  "items": []\n}\n');

  const onboarding = require('../src/modules/onboarding');
  onboarding.save(rootDir, userId, onboarding.defaultOnboarding());

  const auth = require('../src/modules/auth');
  const ids = auth.loadIdentities(rootDir);
  auth.saveIdentities(rootDir, ids.filter(i => i.userId !== userId));
  const codes = auth.loadInvites(rootDir);
  auth.saveInvites(rootDir, codes.filter(c => c.userId !== userId));
  const access = require('../src/modules/access');
  const grants = access.loadAccessGrants(rootDir);
  access.saveAccessGrants(rootDir, grants.filter(g => g.userId !== userId));
}

if (require.main === module) {
  const ROOT = path.resolve(__dirname, '..');
  const args = process.argv.slice(2);
  let userId = 'default';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--user') userId = args[++i];
  }
  try {
    reset(ROOT, userId);
    console.log(`Reset complete for users/${userId}.`);
  } catch (err) {
    console.error('[reset_demo_user] ' + err.message);
    process.exit(1);
  }
}

module.exports = { reset };
