'use strict';

const fs = require('fs');
const path = require('path');

const datastore = require('../core/datastore');

const TELNYX_SMS_REL_DIR = path.join('runtime', 'telnyx_sms');
const INBOX_FILE = 'inbox.jsonl';
const LATEST_FILE = 'latest.json';
const DEFAULT_MAX_RECORDS = 100;

function telnyxSmsDir(rootDir) {
  return path.join(rootDir, TELNYX_SMS_REL_DIR);
}

function inboxPath(rootDir) {
  return path.join(telnyxSmsDir(rootDir), INBOX_FILE);
}

function latestPath(rootDir) {
  return path.join(telnyxSmsDir(rootDir), LATEST_FILE);
}

function ensureTelnyxSmsDir(rootDir) {
  const dir = telnyxSmsDir(rootDir);
  try {
    datastore.ensureDir(dir);
    return dir;
  } catch (err) {
    throw new Error(`telnyx_sms_inbox: failed to ensure runtime dir: ${err.message}`);
  }
}

function normalizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function clipString(value, maxLen) {
  const text = normalizeString(value);
  if (!text) return null;
  return text.length > maxLen ? text.slice(0, maxLen) : text;
}

function toIsoTimestamp(value, fallback) {
  const text = normalizeString(value);
  if (!text) return fallback;
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : fallback;
}

function firstArrayItem(value) {
  return Array.isArray(value) && value.length > 0 ? value[0] : null;
}

function extractPhoneNumber(value) {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number') {
    return normalizeString(value);
  }
  if (typeof value !== 'object') return null;
  return normalizeString(
    value.phone_number
      || value.phoneNumber
      || value.address
      || value.msisdn
      || value.id
      || null
  );
}

function pickFirstString(candidates) {
  for (const candidate of candidates) {
    const text = normalizeString(candidate);
    if (text) return text;
  }
  return null;
}

function extractInboundMessage(payload, options) {
  const opts = options || {};
  const now = opts.now || new Date().toISOString();
  const input = payload && typeof payload === 'object' ? payload : {};
  const data = input.data && typeof input.data === 'object' ? input.data : {};
  const providerPayload = data.payload && typeof data.payload === 'object' ? data.payload : {};
  const firstTo = firstArrayItem(providerPayload.to);

  const from = pickFirstString([
    extractPhoneNumber(providerPayload.from),
    extractPhoneNumber(input.from),
    extractPhoneNumber(data.from)
  ]);

  const to = pickFirstString([
    extractPhoneNumber(firstTo),
    extractPhoneNumber(providerPayload.to),
    extractPhoneNumber(input.to),
    extractPhoneNumber(data.to)
  ]);

  const bodyText = pickFirstString([
    providerPayload.text,
    providerPayload.body,
    providerPayload.message,
    data.text,
    input.text
  ]) || '';

  const eventType = pickFirstString([
    data.event_type,
    input.event_type
  ]) || 'message.received';

  const direction = pickFirstString([
    providerPayload.direction,
    data.direction
  ]) || 'inbound';

  const messageType = pickFirstString([
    providerPayload.type,
    providerPayload.message_type,
    data.message_type
  ]) || 'sms';

  const occurredAt = toIsoTimestamp(
    pickFirstString([
      data.occurred_at,
      providerPayload.occurred_at,
      providerPayload.received_at,
      providerPayload.timestamp,
      input.occurred_at
    ]),
    now
  );

  return {
    provider: 'telnyx_sms',
    receivedAt: now,
    occurredAt,
    eventType,
    direction,
    messageType,
    from: clipString(from, 64),
    to: clipString(to, 64),
    bodyText: clipString(bodyText, 4000) || '',
    providerMessageId: clipString(pickFirstString([
      data.id,
      providerPayload.id,
      input.id
    ]), 128),
    tokenRequired: opts.tokenRequired === true,
    providerMeta: {
      webhookEventId: clipString(pickFirstString([data.id, input.id]), 128),
      webhookOccurredAt: clipString(normalizeString(data.occurred_at), 64),
      payloadId: clipString(pickFirstString([providerPayload.id, providerPayload.message_id]), 128)
    }
  };
}

function writeJsonlAtomic(filePath, records) {
  const dir = path.dirname(filePath);
  const tmpPath = filePath + '.tmp';
  try {
    datastore.ensureDir(dir);
    const lines = records.map(record => JSON.stringify(record)).join('\n');
    const content = lines ? lines + '\n' : '';
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw new Error(`telnyx_sms_inbox: failed to write inbox JSONL: ${err.message}`);
  }
}

function loadInboxRecords(rootDir) {
  try {
    return datastore.readJsonlAll(inboxPath(rootDir));
  } catch (err) {
    throw new Error(`telnyx_sms_inbox: failed to read inbox JSONL: ${err.message}`);
  }
}

function trimRecords(records, maxRecords) {
  const max = Number.isInteger(maxRecords) && maxRecords > 0 ? maxRecords : DEFAULT_MAX_RECORDS;
  return records.slice(-max);
}

function storeInboundMessage(rootDir, payload, options) {
  const opts = options || {};
  const maxRecords = Number.isInteger(opts.maxRecords) && opts.maxRecords > 0
    ? opts.maxRecords
    : DEFAULT_MAX_RECORDS;

  ensureTelnyxSmsDir(rootDir);
  const record = extractInboundMessage(payload, opts);
  const existing = loadInboxRecords(rootDir);
  const records = trimRecords(existing.concat(record), maxRecords);
  const inboxFilePath = inboxPath(rootDir);
  const latestFilePath = latestPath(rootDir);

  writeJsonlAtomic(inboxFilePath, records);

  const latest = {
    ok: true,
    provider: 'telnyx_sms',
    updatedAt: opts.now || new Date().toISOString(),
    messageCount: records.length,
    latest: record
  };

  try {
    datastore.writeJsonAtomic(latestFilePath, latest);
  } catch (err) {
    throw new Error(`telnyx_sms_inbox: failed to write latest summary: ${err.message}`);
  }

  return {
    ok: true,
    record,
    latest,
    messageCount: records.length,
    inboxFilePath,
    latestFilePath
  };
}

function readLatestSummary(rootDir) {
  const result = datastore.readJsonSafe(latestPath(rootDir), {
    ok: true,
    provider: 'telnyx_sms',
    updatedAt: null,
    messageCount: 0,
    latest: null
  });
  if (!result.ok) {
    throw new Error(`telnyx_sms_inbox: failed to read latest summary: ${result.error}`);
  }
  return result.data;
}

function listRecentMessages(rootDir, options) {
  const opts = options || {};
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 10;
  const records = loadInboxRecords(rootDir);
  return records.slice(-limit).reverse();
}

module.exports = {
  TELNYX_SMS_REL_DIR,
  INBOX_FILE,
  LATEST_FILE,
  DEFAULT_MAX_RECORDS,
  telnyxSmsDir,
  inboxPath,
  latestPath,
  ensureTelnyxSmsDir,
  extractInboundMessage,
  loadInboxRecords,
  storeInboundMessage,
  readLatestSummary,
  listRecentMessages
};
