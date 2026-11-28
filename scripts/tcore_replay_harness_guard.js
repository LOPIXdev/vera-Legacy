#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const tcoreB1NoopGuard = require('./transaction_manager_noop_guard');
const tcoreB2ContractReconciliationGuard = require('./transaction_manager_contract_reconciliation_guard');
const tcoreC1ShadowHookGuard = require('./transaction_manager_shadow_hook_guard');
const replayHarness = require('./tcore_replay_harness');
const replayFixtures = require('./tcore_replay_fixtures');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const HARNESS_PATH = path.join(PROJECT_ROOT, 'scripts', 'tcore_replay_harness.js');
const FIXTURES_PATH = path.join(PROJECT_ROOT, 'scripts', 'tcore_replay_fixtures.js');
const RUN_TESTS_PATH = path.join(PROJECT_ROOT, 'scripts', 'run_tests.js');

const FORBIDDEN_IMPORT_PATTERNS = [
  /require\(['"][^'"]*message_processor[^'"]*['"]\)/,
  /require\(['"][^'"]*intent_router[^'"]*['"]\)/,
  /require\(['"][^'"]*pending_actions[^'"]*['"]\)/,
  /require\(['"][^'"]*meals[^'"]*['"]\)/,
  /require\(['"][^'"]*profile[^'"]*['"]\)/,
  /require\(['"][^'"]*reports[^'"]*['"]\)/,
  /from ['"][^'"]*message_processor[^'"]*['"]/,
  /from ['"][^'"]*intent_router[^'"]*['"]/,
  /from ['"][^'"]*pending_actions[^'"]*['"]/,
  /from ['"][^'"]*meals[^'"]*['"]/,
  /from ['"][^'"]*profile[^'"]*['"]/,
  /from ['"][^'"]*reports[^'"]*['"]/
];

const FORBIDDEN_SOURCE_SNIPPETS = [
  'fetch(',
  'http.request',
  'https.request',
  'axios',
  'openai',
  'gemini',
  'process.env',
  'writefilesync',
  'appendfilesync',
  'renamesync',
  'unlinksync',
  'rmsync',
  'mkdirsync',
  'createwritestream',
  '/etc/vera/vera.env'
];

const FORBIDDEN_RUNTIME_PATH_SNIPPETS = [
  "path.join(PROJECT_ROOT, 'runtime'",
  "path.join(PROJECT_ROOT, 'auth'",
  "path.join(PROJECT_ROOT, 'users'"
];

const FORBIDDEN_FIXTURE_PATTERNS = [
  /\bwaid\b/i,
  /\bwamid\b/i,
  /\bproviderpayload\b/i,
  /\bmedia(bytes|id)\b/i,
  /\baccess[_-]?token\b/i,
  /\bauth[_-]?token\b/i,
  /\bapi[_-]?key\b/i,
  /\bsecret\b/i,
  /\bwhatsapp\b/i,
  /\btwilio\b/i,
  /\bmeta\b/i,
  /\bbase64\b/i,
  /\bdata:image\b/i,
  /\b\d{10,15}\b/
];

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function scanSourceBoundaries() {
  for (const filePath of [HARNESS_PATH, FIXTURES_PATH]) {
    const text = readText(filePath);
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${path.basename(filePath)} must not import runtime authorities`);
    }
    const lowerText = text.toLowerCase();
    for (const snippet of FORBIDDEN_SOURCE_SNIPPETS) {
      assert.equal(lowerText.includes(String(snippet).toLowerCase()), false, `${path.basename(filePath)} must not contain ${snippet}`);
    }
    for (const snippet of FORBIDDEN_RUNTIME_PATH_SNIPPETS) {
      assert.equal(text.includes(snippet), false, `${path.basename(filePath)} must not add runtime path coupling`);
    }
  }
}

function scanSanitizedFixtures() {
  const families = replayFixtures.getReplayFixtures();
  const expectedFamilyIds = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  assert.deepEqual(
    families.map(item => item.familyId),
    expectedFamilyIds,
    'fixture family coverage drifted'
  );
  for (const family of families) {
    assert.ok(Array.isArray(family.steps) && family.steps.length > 0, `${family.familyId} must include steps`);
    assert.ok(Array.isArray(family.expectedAssertions) && family.expectedAssertions.length > 0, `${family.familyId} must include assertions`);
    const serialized = JSON.stringify(family);
    for (const pattern of FORBIDDEN_FIXTURE_PATTERNS) {
      assert.equal(pattern.test(serialized), false, `${family.familyId} fixture must stay sanitized`);
    }
  }
}

function assertHarnessSurface() {
  assert.ok(fs.existsSync(HARNESS_PATH), 'replay harness must exist');
  assert.ok(fs.existsSync(FIXTURES_PATH), 'replay fixtures must exist');
  assert.equal(replayHarness.DEFAULT_MODE, 'mock');
  assert.ok(replayHarness.ALLOWED_MODES.includes('local_placeholder'));
  assert.ok(Array.isArray(replayHarness.REPLAY_ASSERTION_CODES));
  assert.ok(replayHarness.REPLAY_ASSERTION_CODES.includes('noCanonicalWrite'));
  assert.ok(replayHarness.REPLAY_ASSERTION_CODES.includes('noDoubleWriteIntent'));
}

function assertRunTestsIntegration() {
  const text = readText(RUN_TESTS_PATH);
  assert.match(
    text,
    /const tcoreC2ReplayHarnessGuard = require\('\.\/tcore_replay_harness_guard'\);/,
    'run_tests.js must require the C2 replay harness guard'
  );
  assert.match(
    text,
    /test\('TCORE-C2 replay harness guard passes', \(\) => \{\s*tcoreC2ReplayHarnessGuard\.run\(\);\s*\}\);/m,
    'run_tests.js must execute the C2 replay harness guard'
  );
}

function assertHarnessBehavior() {
  const result = replayHarness.assertReplayHarnessPasses();
  assert.equal(result.ok, true);
  assert.deepEqual(result.failedFamilyIds, []);
  for (const family of result.results) {
    assert.ok(family.summary.canonicalWriteCount === 0, `${family.familyId} must not create canonical writes`);
    assert.ok(family.summary.runtimePendingMutationCount === 0, `${family.familyId} must not mutate pending runtime state`);
    assert.ok(family.summary.deleteCount === 0, `${family.familyId} must not execute delete`);
    assert.ok(family.summary.rawLeakCount === 0, `${family.familyId} must not leak raw data`);
  }
}

function run() {
  scanSourceBoundaries();
  scanSanitizedFixtures();
  assertHarnessSurface();
  assertRunTestsIntegration();
  assertHarnessBehavior();
  tcoreB1NoopGuard.run();
  tcoreB2ContractReconciliationGuard.run();
  tcoreC1ShadowHookGuard.run();
  console.log('TCORE_C2_REPLAY_HARNESS_GUARD_OK');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('[tcore-replay-harness-guard] FAIL');
    console.error(err && (err.stack || err.message) || err);
    process.exit(1);
  }
}

module.exports = {
  run
};
