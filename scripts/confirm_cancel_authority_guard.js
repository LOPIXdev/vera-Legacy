#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..');

const TARGET_CORE_FILES = Object.freeze([
  'src/core/pending_reply_understanding.js',
  'src/core/intent_router.js',
  'src/core/meal_semantic_intake.js',
  'src/core/message_processor.js'
]);

const KNOWN_AUTHORITY_LIST_ALLOWLIST = Object.freeze({
  'src/core/pending_reply_understanding.js': Object.freeze([
    'CONFIRM_EXACT',
    'DIRECT_CANCEL_EXACT'
  ]),
  'src/core/intent_router.js': Object.freeze([
    'RESERVED_OPTOUT',
    'CONFIRM_PHRASES',
    'CANCEL_PHRASES'
  ]),
  'src/core/meal_semantic_intake.js': Object.freeze([
    'MEAL_CONFIRM_WORDS',
    'MEAL_CANCEL_WORDS'
  ]),
  'src/core/interaction_orchestrator.js': Object.freeze([
    'CONFIRM_WORDS',
    'CANCEL_WORDS'
  ])
});

const FORBIDDEN_OBVIOUS_LIST_NAMES = new Set([
  'CONFIRM_WORDS',
  'CANCEL_WORDS',
  'CONFIRM_PHRASES',
  'CANCEL_PHRASES',
  'CONFIRM_EXACT',
  'DIRECT_CANCEL_EXACT',
  'OPTOUT_WORDS',
  'OPTOUT_PHRASES',
  'RESERVED_OPTOUT',
  'MEAL_CONFIRM_WORDS',
  'MEAL_CANCEL_WORDS'
]);

const AUTHORITY_PHRASES = Object.freeze([
  'evet',
  'evet kaydet',
  'kaydet',
  'tamam',
  'onayla',
  'onaylıyorum',
  'onayliyorum',
  'hayır',
  'hayir',
  'iptal',
  'iptal et',
  'silme',
  'vazgeç',
  'vazgec',
  'kaydetme',
  'gerek yok',
  'dur',
  'mesaj istemiyorum'
]);

const AUTHORITY_ANCHOR_SPECS = Object.freeze([
  {
    relPath: 'src/core/pending_reply_understanding.js',
    label: 'pending confirm exact list',
    kind: 'confirm_list',
    pattern: /const CONFIRM_EXACT = new Set\(\[/
  },
  {
    relPath: 'src/core/pending_reply_understanding.js',
    label: 'pending cancel exact list',
    kind: 'cancel_list',
    pattern: /const DIRECT_CANCEL_EXACT = new Set\(\[/
  },
  {
    relPath: 'src/core/pending_reply_understanding.js',
    label: 'pending strong global opt-out function',
    kind: 'optout_function',
    pattern: /function isStrongGlobalOptOut\(text, tokens\)/
  },
  {
    relPath: 'src/core/pending_reply_understanding.js',
    label: 'pending reply classifier',
    kind: 'classifier',
    pattern: /function classifyPendingReply\(rawText\)/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router reserved opt-out list',
    kind: 'optout_list',
    pattern: /const RESERVED_OPTOUT = \[/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router confirm phrases',
    kind: 'confirm_list',
    pattern: /const CONFIRM_PHRASES = \[/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router cancel phrases',
    kind: 'cancel_list',
    pattern: /const CANCEL_PHRASES = \[/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router opt-out detector',
    kind: 'optout_function',
    pattern: /function isOptOut\(text\)/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router confirm pending detector',
    kind: 'confirm_function',
    pattern: /function detectConfirmPending\(text\)/
  },
  {
    relPath: 'src/core/intent_router.js',
    label: 'router cancel pending detector',
    kind: 'cancel_function',
    pattern: /function detectCancelPending\(text\)/
  },
  {
    relPath: 'src/core/meal_semantic_intake.js',
    label: 'meal semantic confirm words',
    kind: 'confirm_list',
    pattern: /const MEAL_CONFIRM_WORDS = new Set\(\[/
  },
  {
    relPath: 'src/core/meal_semantic_intake.js',
    label: 'meal semantic cancel words',
    kind: 'cancel_list',
    pattern: /const MEAL_CANCEL_WORDS = new Set\(\[/
  },
  {
    relPath: 'src/core/meal_semantic_intake.js',
    label: 'meal lifecycle intent detector',
    kind: 'lifecycle_function',
    pattern: /function detectMealLifecycleIntent\(text, options\)/
  },
  {
    relPath: 'src/core/message_processor.js',
    label: 'pending reply route specs',
    kind: 'context_route_specs',
    pattern: /const PENDING_REPLY_CONTEXT_ROUTE_SPECS = Object\.freeze\(\{/
  },
  {
    relPath: 'src/core/message_processor.js',
    label: 'local correction clarification route specs',
    kind: 'context_route_specs',
    pattern: /const LOCAL_MEAL_CORRECTION_CLARIFICATION_ROUTE_SPECS = Object\.freeze\(\{/
  },
  {
    relPath: 'src/core/message_processor.js',
    label: 'pending reply route mapper helper',
    kind: 'helper',
    pattern: /function mapPendingReplyClassToContextRoute\(pendingReply, options\)/
  },
  {
    relPath: 'src/core/message_processor.js',
    label: 'pending context route helper',
    kind: 'helper',
    pattern: /function resolvePendingContextRoute\(ctx, state\)/
  },
  {
    relPath: 'src/core/message_processor.js',
    label: 'local correction clarification route helper',
    kind: 'helper',
    pattern: /function resolveLocalMealCorrectionClarificationRoute\(ctx, state\)/
  }
]);

const MESSAGE_PROCESSOR_HELPER_SPECS = Object.freeze([
  {
    label: 'pending_reply_understanding import',
    pattern: /const pendingReplyUnderstanding = require\('\.\/pending_reply_understanding'\);/
  },
  {
    label: 'pending route specs table',
    pattern: /const PENDING_REPLY_CONTEXT_ROUTE_SPECS = Object\.freeze\(\{/
  },
  {
    label: 'local correction route specs table',
    pattern: /const LOCAL_MEAL_CORRECTION_CLARIFICATION_ROUTE_SPECS = Object\.freeze\(\{/
  },
  {
    label: 'pending route mapper helper',
    pattern: /function mapPendingReplyClassToContextRoute\(pendingReply, options\)/
  },
  {
    label: 'resolvePendingContextRoute uses pending_reply_understanding and helper mapper',
    pattern: /function resolvePendingContextRoute\(ctx, state\)\s*\{[\s\S]*?pendingReplyUnderstanding\.classifyPendingReply\(ctx\.inputText\)[\s\S]*?mapPendingReplyClassToContextRoute\(understood,\s*\{/
  },
  {
    label: 'resolveLocalMealCorrectionClarificationRoute uses pending_reply_understanding and helper mapper',
    pattern: /function resolveLocalMealCorrectionClarificationRoute\(ctx, state\)\s*\{[\s\S]*?pendingReplyUnderstanding\.classifyPendingReply\(ctx\.inputText\)[\s\S]*?mapPendingReplyClassToContextRoute\(understood,\s*\{/
  },
  {
    label: 'sync process route uses pending helper boundary',
    pattern: /function resolveProcessRouteSync\(ctx, o, state\)\s*\{[\s\S]*?const pendingContextRoute = resolvePendingContextRoute\(ctx, state\);[\s\S]*?const localCorrectionClarificationRoute = resolveLocalMealCorrectionClarificationRoute\(ctx, state\);/
  },
  {
    label: 'async process route uses pending helper boundary',
    pattern: /async function resolveProcessRouteAsync\(ctx, o, state\)\s*\{[\s\S]*?const pendingContextRoute = resolvePendingContextRoute\(ctx, state\);[\s\S]*?const localCorrectionClarificationRoute = resolveLocalMealCorrectionClarificationRoute\(ctx, state\);/
  }
]);

const MESSAGE_PROCESSOR_EXECUTOR_SPECS = Object.freeze([
  {
    label: 'confirmLatestPendingActionForMeal',
    pattern: /function confirmLatestPendingActionForMeal\(ctx\)/
  },
  {
    label: 'cancelLatestPendingAction',
    pattern: /function cancelLatestPendingAction\(ctx, opts\)/
  },
  {
    label: 'cancelLatestPendingActionForMeal',
    pattern: /function cancelLatestPendingActionForMeal\(ctx\)/
  }
]);

function normalize(value) {
  return String(value == null ? '' : value);
}

function fold(value) {
  return normalize(value).toLocaleLowerCase('tr-TR');
}

function readUtf8(rootDir, relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function exists(rootDir, relPath) {
  return fs.existsSync(path.join(rootDir, relPath));
}

function lineNumberForIndex(text, index) {
  return normalize(text).slice(0, index).split(/\r?\n/).length;
}

function walkFiles(rootDir, relDir, out) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return;
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const relPath = path.posix.join(relDir, entry.name);
    const absPath = path.join(rootDir, relPath);
    if (entry.isDirectory()) {
      walkFiles(rootDir, relPath, out);
      continue;
    }
    out.push({ relPath, absPath });
  }
}

function listJsFiles(rootDir, relDir) {
  const files = [];
  walkFiles(rootDir, relDir, files);
  return files.filter(file => file.relPath.endsWith('.js'));
}

function addError(errors, relPath, rule, message) {
  errors.push({ relPath, rule, message });
}

function buildAnchorInventory(rootDir, errors) {
  const inventory = [];
  for (const spec of AUTHORITY_ANCHOR_SPECS) {
    if (!exists(rootDir, spec.relPath)) {
      addError(errors, spec.relPath, 'required_target_missing', 'Required authority file is missing.');
      continue;
    }
    const content = readUtf8(rootDir, spec.relPath);
    const match = spec.pattern.exec(content);
    if (!match) {
      addError(
        errors,
        spec.relPath,
        'authority_anchor_missing',
        `Missing required authority anchor: ${spec.label}`
      );
      continue;
    }
    inventory.push({
      kind: spec.kind,
      label: spec.label,
      file: spec.relPath,
      line: lineNumberForIndex(content, match.index)
    });
  }
  return inventory;
}

function buildMessageProcessorBoundaryInventory(rootDir, errors) {
  const relPath = 'src/core/message_processor.js';
  if (!exists(rootDir, relPath)) {
    addError(errors, relPath, 'required_target_missing', 'message_processor.js is required for the guard.');
    return [];
  }
  const content = readUtf8(rootDir, relPath);
  const anchors = [];
  for (const spec of MESSAGE_PROCESSOR_HELPER_SPECS) {
    const match = spec.pattern.exec(content);
    if (!match) {
      addError(
        errors,
        relPath,
        'message_processor_helper_boundary_missing',
        `Missing helper boundary anchor: ${spec.label}`
      );
      continue;
    }
    anchors.push({
      label: spec.label,
      file: relPath,
      line: lineNumberForIndex(content, match.index)
    });
  }
  return anchors;
}

function buildExecutorInventory(rootDir, errors) {
  const relPath = 'src/core/message_processor.js';
  if (!exists(rootDir, relPath)) {
    addError(errors, relPath, 'required_target_missing', 'message_processor.js is required for executor inventory.');
    return [];
  }
  const content = readUtf8(rootDir, relPath);
  const executors = [];
  for (const spec of MESSAGE_PROCESSOR_EXECUTOR_SPECS) {
    const match = spec.pattern.exec(content);
    if (!match) {
      addError(
        errors,
        relPath,
        'protected_executor_missing',
        `Missing protected executor anchor: ${spec.label}`
      );
      continue;
    }
    executors.push({
      label: spec.label,
      file: relPath,
      line: lineNumberForIndex(content, match.index)
    });
  }
  return executors;
}

function isAllowlistedAuthorityList(relPath, name) {
  const allowed = KNOWN_AUTHORITY_LIST_ALLOWLIST[relPath];
  return Array.isArray(allowed) && allowed.includes(name);
}

function collectAuthorityPhraseHits(body) {
  const lowered = fold(body);
  return AUTHORITY_PHRASES.filter(phrase => lowered.includes(fold(phrase)));
}

function scanAuthorityListDeclarations(rootDir, errors) {
  const files = listJsFiles(rootDir, 'src');
  const declarationRe = /const\s+([A-Z0-9_]+)\s*=\s*(?:new\s+Set\s*\(\s*|Object\.freeze\(\s*)?\[([\s\S]*?)\](?:\s*\))?\s*;/g;
  const allEntries = [];
  const suspiciousEntries = [];
  const forbiddenNameMatches = [];

  for (const file of files) {
    const content = readUtf8(rootDir, file.relPath);
    let match;
    while ((match = declarationRe.exec(content)) !== null) {
      const name = match[1];
      const body = match[2];
      const phraseHits = collectAuthorityPhraseHits(body);
      const obviousName = FORBIDDEN_OBVIOUS_LIST_NAMES.has(name)
        || /(?:^|_)(?:CONFIRM|CANCEL|OPTOUT)(?:_|$)/.test(name);
      const looksAuthorityLike = obviousName || phraseHits.length >= 2;
      if (!looksAuthorityLike) continue;

      const entry = {
        file: file.relPath,
        line: lineNumberForIndex(content, match.index),
        name,
        phraseHits
      };
      allEntries.push(entry);

      const allowlisted = isAllowlistedAuthorityList(file.relPath, name);
      if (!allowlisted) {
        suspiciousEntries.push(entry);
        addError(
          errors,
          file.relPath,
          'unallowlisted_confirm_cancel_authority_list',
          `Authority list ${name} is outside the explicit allowlist marker.`
        );
      }

      if (FORBIDDEN_OBVIOUS_LIST_NAMES.has(name) && !allowlisted) {
        forbiddenNameMatches.push(entry);
        addError(
          errors,
          file.relPath,
          'forbidden_obvious_list_name',
          `Forbidden obvious list name ${name} appeared outside approved boundaries.`
        );
      }
    }
  }

  const knownDuplicatePhraseLists = allEntries.map(entry => Object.assign({
    allowlisted: isAllowlistedAuthorityList(entry.file, entry.name),
    inPrimaryTargetSet: TARGET_CORE_FILES.includes(entry.file)
  }, entry));

  return {
    scannedFiles: files.map(file => file.relPath),
    allEntries,
    knownDuplicatePhraseLists,
    suspiciousEntries,
    forbiddenNameMatches
  };
}

function formatSummary(summary) {
  const headline = summary.ok
    ? '[confirm-cancel-authority-guard] PASS\n'
    : '[confirm-cancel-authority-guard] FAIL\n';
  return headline + JSON.stringify({
    allowlistMarker: 'KNOWN_AUTHORITY_LIST_ALLOWLIST',
    scannedFiles: summary.scannedFiles,
    inventory: summary.inventory,
    errors: summary.errors
  }, null, 2) + '\n';
}

function runGuard(options) {
  const opts = options || {};
  const rootDir = opts.rootDir || PROJECT_ROOT;
  const errors = [];

  if (!opts.skipRequiredRepoShape) {
    for (const relPath of TARGET_CORE_FILES) {
      if (!exists(rootDir, relPath)) {
        addError(errors, relPath, 'required_target_missing', 'Required confirm/cancel authority file is missing.');
      }
    }
  }

  const authorityLocations = buildAnchorInventory(rootDir, errors);
  const helperBoundary = buildMessageProcessorBoundaryInventory(rootDir, errors);
  const protectedExecutors = buildExecutorInventory(rootDir, errors);
  const authorityListScan = scanAuthorityListDeclarations(rootDir, errors);

  const inventory = {
    authorityLocations,
    duplicatePhraseListLocations: authorityListScan.knownDuplicatePhraseLists,
    messageProcessorContextRouteHelpers: helperBoundary,
    protectedExecutors,
    scanStats: {
      scannedJsFileCount: authorityListScan.scannedFiles.length,
      duplicatePhraseListCount: authorityListScan.knownDuplicatePhraseLists.length,
      suspiciousListCount: authorityListScan.suspiciousEntries.length,
      forbiddenNameCount: authorityListScan.forbiddenNameMatches.length
    }
  };

  const summary = {
    ok: errors.length === 0,
    scannedFiles: TARGET_CORE_FILES,
    inventory,
    errors
  };

  if (!opts.quiet) {
    process.stdout.write(formatSummary(summary));
  }

  return summary;
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let rootDir = PROJECT_ROOT;
  let json = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--root') {
      rootDir = path.resolve(args[index + 1] || rootDir);
      index++;
      continue;
    }
    if (arg === '--json') json = true;
  }
  return { rootDir, json };
}

function main() {
  const cli = parseCliArgs(process.argv);
  const result = runGuard({ rootDir: cli.rootDir, quiet: cli.json });
  if (cli.json) {
    console.log(JSON.stringify(result, null, 2));
  }
  process.exit(result.ok ? 0 : 1);
}

module.exports = {
  AUTHORITY_PHRASES,
  FORBIDDEN_OBVIOUS_LIST_NAMES,
  KNOWN_AUTHORITY_LIST_ALLOWLIST,
  MESSAGE_PROCESSOR_EXECUTOR_SPECS,
  MESSAGE_PROCESSOR_HELPER_SPECS,
  TARGET_CORE_FILES,
  formatSummary,
  runGuard
};

if (require.main === module) {
  main();
}
