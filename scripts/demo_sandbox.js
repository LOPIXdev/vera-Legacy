#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const auth = require('../src/modules/auth');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src)) {
    const sourcePath = path.join(src, entry);
    const destPath = path.join(dst, entry);
    const stat = fs.statSync(sourcePath);
    if (stat.isDirectory()) copyDirSync(sourcePath, destPath);
    else fs.copyFileSync(sourcePath, destPath);
  }
}

function createDemoSandbox(prefix, options) {
  const opts = Object.assign({
    defaultUserId: 'default',
    defaultUserName: 'Default User',
    createDefaultUser: true
  }, options || {});
  const sandboxParent = process.env.VERA_TEST_MUTABLE_ROOT
    ? path.resolve(process.env.VERA_TEST_MUTABLE_ROOT)
    : os.tmpdir();
  fs.mkdirSync(sandboxParent, { recursive: true });
  const sandboxRoot = fs.mkdtempSync(path.join(sandboxParent, prefix));

  copyDirSync(path.join(PROJECT_ROOT, 'config'), path.join(sandboxRoot, 'config'));
  fs.mkdirSync(path.join(sandboxRoot, 'auth'), { recursive: true });
  fs.mkdirSync(path.join(sandboxRoot, 'runtime', 'outbox'), { recursive: true });
  fs.mkdirSync(path.join(sandboxRoot, 'runtime', 'webhook_logs'), { recursive: true });
  fs.writeFileSync(path.join(sandboxRoot, 'auth', 'users_registry.json'), '{"users":[]}\n');
  fs.writeFileSync(path.join(sandboxRoot, 'auth', 'invite_codes.json'), '[]\n');
  fs.writeFileSync(path.join(sandboxRoot, 'auth', 'linked_identities.json'), '[]\n');
  fs.writeFileSync(path.join(sandboxRoot, 'runtime', 'outbox', 'messages.json'), '{"messages":[]}\n');

  if (opts.createDefaultUser) {
    auth.createUser(sandboxRoot, opts.defaultUserName, opts.defaultUserId);
  }

  return sandboxRoot;
}

function printSandboxWarning() {
  console.log('WARNING: This demo uses a temporary sandbox root and does not mutate live auth/users/runtime files.');
}

function maskCode(code) {
  const raw = String(code == null ? '' : code).trim();
  if (!raw) return '(none)';
  if (raw.length <= 8) return `${raw.slice(0, 2)}...${raw.slice(-2)}`;
  return `${raw.slice(0, 4)}...${raw.slice(-4)}`;
}

module.exports = {
  PROJECT_ROOT,
  createDemoSandbox,
  printSandboxWarning,
  maskCode
};
