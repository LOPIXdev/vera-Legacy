'use strict';

const fs = require('fs');
const path = require('path');

const outbox = require('../modules/outbox');

const RUNTIME_REL_DIR = 'runtime';
const OUTBOX_REL_DIR = path.join('runtime', 'outbox');
const WEBHOOK_LOGS_REL_DIR = path.join('runtime', 'webhook_logs');

function ensureDirectory(rootDir, relativePath) {
  const absolutePath = path.join(rootDir, relativePath);

  try {
    const stat = fs.statSync(absolutePath);
    if (!stat.isDirectory()) {
      throw new Error(`${relativePath} exists but is not a directory`);
    }
    return { path: relativePath, status: 'exists', absolutePath };
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      throw err;
    }
  }

  try {
    fs.mkdirSync(absolutePath, { recursive: true });
    return { path: relativePath, status: 'created', absolutePath };
  } catch (err) {
    throw new Error(`failed to create ${relativePath}: ${err.message}`);
  }
}

function inspectMessagesFile(rootDir) {
  const filePath = outbox.messagesPath(rootDir);

  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      throw new Error('messages.json exists but is not a file');
    }
    return { path: path.join(OUTBOX_REL_DIR, 'messages.json'), status: 'exists', absolutePath: filePath };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { path: path.join(OUTBOX_REL_DIR, 'messages.json'), status: 'missing', absolutePath: filePath };
    }
    throw err;
  }
}

function bootstrapRuntimeDirs(options) {
  const opts = options || {};
  const rootDir = path.resolve(opts.rootDir || process.cwd());

  try {
    const runtime = ensureDirectory(rootDir, RUNTIME_REL_DIR);
    const outboxDir = ensureDirectory(rootDir, OUTBOX_REL_DIR);
    const beforeMessages = inspectMessagesFile(rootDir);
    const ensuredOutbox = outbox.ensureOutbox(rootDir);
    const webhookLogs = ensureDirectory(rootDir, WEBHOOK_LOGS_REL_DIR);
    const messages = {
      path: path.join(OUTBOX_REL_DIR, 'messages.json'),
      status: beforeMessages.status === 'missing' ? 'created' : 'exists',
      absolutePath: ensuredOutbox.messagesFile
    };

    return {
      rootDir,
      runtime,
      outbox: outboxDir,
      webhookLogs,
      messages
    };
  } catch (err) {
    throw new Error(`runtime bootstrap failed: ${err.message}`);
  }
}

module.exports = {
  RUNTIME_REL_DIR,
  OUTBOX_REL_DIR,
  WEBHOOK_LOGS_REL_DIR,
  bootstrapRuntimeDirs
};
