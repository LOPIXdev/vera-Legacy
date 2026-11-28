'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cortexRuntimeProbe = require('../diagnostics/cortex_runtime_probe');

const OUTBOX_REL_DIR = path.join('runtime', 'outbox');
const MESSAGES_FILE = 'messages.json';

const VALID_STATUSES = ['queued', 'sent_mock', 'failed_mock', 'sent_live', 'failed_live', 'cancelled'];

function outboxDir(rootDir) {
  return path.join(rootDir, OUTBOX_REL_DIR);
}

function messagesPath(rootDir) {
  return path.join(outboxDir(rootDir), MESSAGES_FILE);
}

function ensureOutbox(rootDir) {
  const dir = outboxDir(rootDir);
  fs.mkdirSync(dir, { recursive: true });
  const fp = messagesPath(rootDir);
  if (!fs.existsSync(fp)) {
    atomicWrite(fp, { messages: [] });
  }
  return { dir, messagesFile: fp };
}

function atomicWrite(fp, data) {
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, fp);
}

function loadMessages(rootDir) {
  ensureOutbox(rootDir);
  const fp = messagesPath(rootDir);
  try {
    const raw = fs.readFileSync(fp, 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.messages)) {
      throw new Error('outbox: messages field is not an array');
    }
    return data;
  } catch (e) {
    throw new Error('outbox: failed to load messages — ' + e.message);
  }
}

function saveMessages(rootDir, data) {
  const fp = messagesPath(rootDir);
  atomicWrite(fp, data);
}

function newOutboxId() {
  return 'out_' + crypto.randomBytes(8).toString('hex');
}

function enqueueOutboundMessage(rootDir, message, options) {
  const opts = options || {};
  if (!rootDir) throw new Error('enqueueOutboundMessage: rootDir required');
  if (!message || typeof message !== 'object') throw new Error('enqueueOutboundMessage: message required');

  const now = opts.now || new Date().toISOString();
  const outboxId = opts.outboxId || newOutboxId();

  const entry = {
    outboxId,
    provider: message.provider || 'whatsapp',
    to: message.to || '',
    messageType: message.messageType || 'text',
    text: message.text || null,
    context: message.context || null,
    status: 'queued',
    attempts: 0,
    createdAt: now,
    updatedAt: now,
    sentAt: null,
    providerMessageId: null,
    statusCode: null,
    lastError: null,
    lastErrorType: null,
    localOnly: true,
    metadata: Object.assign({
      source: opts.source || 'unknown',
      intent: opts.intent || null
    }, opts.metadata || {})
  };

  const data = loadMessages(rootDir);
  data.messages.push(entry);
  saveMessages(rootDir, data);

  cortexRuntimeProbe.logEvent(rootDir, {
    timestamp: now,
    eventKind: 'outbound_prepared',
    userId: opts.userId || null,
    messageType: entry.messageType,
    outboxSource: entry.metadata && entry.metadata.source || null,
    finalIntent: entry.metadata && entry.metadata.intent || null,
    finalResponseSource: entry.metadata && entry.metadata.responseSource || null,
    responseSource: entry.metadata && entry.metadata.responseSource || null,
    localOnly: entry.localOnly === true,
    status: entry.status
  });

  return { ok: true, outboxId, status: 'queued', entry };
}

function listOutboxMessages(rootDir, filters) {
  const f = filters || {};
  const data = loadMessages(rootDir);
  let msgs = data.messages;

  if (f.status) {
    msgs = msgs.filter(m => m.status === f.status);
  }
  if (f.provider) {
    msgs = msgs.filter(m => m.provider === f.provider);
  }

  return msgs;
}

function getOutboxMessage(rootDir, outboxId) {
  const data = loadMessages(rootDir);
  return data.messages.find(m => m.outboxId === outboxId) || null;
}

function updateOutboxMessage(rootDir, outboxId, patch) {
  if (!outboxId) throw new Error('updateOutboxMessage: outboxId required');
  const data = loadMessages(rootDir);
  const idx = data.messages.findIndex(m => m.outboxId === outboxId);
  if (idx === -1) throw new Error('updateOutboxMessage: message not found: ' + outboxId);

  const now = (patch && patch.now) || new Date().toISOString();
  const cleanPatch = Object.assign({}, patch);
  delete cleanPatch.now;

  for (const key of Object.keys(cleanPatch)) {
    if (cleanPatch[key] === undefined) {
      delete cleanPatch[key];
    }
  }

  const current = data.messages[idx];
  if (cleanPatch.metadata && typeof cleanPatch.metadata === 'object') {
    cleanPatch.metadata = Object.assign({}, current.metadata || {}, cleanPatch.metadata);
  }

  Object.assign(current, cleanPatch, { updatedAt: now });
  saveMessages(rootDir, data);
  return current;
}

function markOutboxSent(rootDir, outboxId, result) {
  const r = result || {};
  const now = r.now || new Date().toISOString();
  const status = r.status || 'sent_mock';
  return updateOutboxMessage(rootDir, outboxId, {
    status,
    provider: r.provider || undefined,
    sentAt: now,
    providerMessageId: r.providerMessageId || null,
    statusCode: Number.isInteger(r.statusCode) ? r.statusCode : null,
    lastError: null,
    lastErrorType: null,
    metadata: r.metadata || undefined,
    now
  });
}

function markOutboxFailed(rootDir, outboxId, error) {
  const e = (error && typeof error === 'object' && !Array.isArray(error))
    ? error
    : { errorMessage: typeof error === 'string' ? error : ((error && error.message) || 'unknown_error') };
  const now = e.now || new Date().toISOString();
  const errMsg = e.errorMessage || e.message || 'unknown_error';
  const msg = getOutboxMessage(rootDir, outboxId);
  if (!msg) throw new Error('markOutboxFailed: message not found: ' + outboxId);
  return updateOutboxMessage(rootDir, outboxId, {
    status: e.status || 'failed_mock',
    provider: e.provider || undefined,
    attempts: (msg.attempts || 0) + (e.incrementAttempts === false ? 0 : 1),
    statusCode: Number.isInteger(e.statusCode) ? e.statusCode : null,
    providerMessageId: e.providerMessageId || null,
    lastError: errMsg,
    lastErrorType: e.errorType || null,
    metadata: e.metadata || undefined,
    now
  });
}

function resetOutbox(rootDir) {
  ensureOutbox(rootDir);
  const fp = messagesPath(rootDir);
  atomicWrite(fp, { messages: [] });
  return { ok: true, reset: true };
}

module.exports = {
  ensureOutbox,
  enqueueOutboundMessage,
  listOutboxMessages,
  getOutboxMessage,
  updateOutboxMessage,
  markOutboxSent,
  markOutboxFailed,
  resetOutbox,
  VALID_STATUSES,
  outboxDir,
  messagesPath
};
