'use strict';

const fs = require('fs');
const path = require('path');
const userIds = require('./user_ids');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readJsonSafe(filePath, defaultValue) {
  try {
    if (!fs.existsSync(filePath)) {
      return { ok: true, data: defaultValue, source: 'default' };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return { ok: true, data: defaultValue, source: 'empty' };
    }
    const parsed = JSON.parse(raw);
    return { ok: true, data: parsed, source: 'file' };
  } catch (err) {
    console.error(`[datastore] Failed to read JSON: ${filePath}: ${err.message}`);
    return { ok: false, error: err.message, filePath };
  }
}

function readJsonRequired(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Required file missing: ${filePath}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read ${filePath}: ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Corrupt JSON in ${filePath}: ${err.message}`);
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmp = filePath + '.tmp';
  const json = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw new Error(`Failed atomic write to ${filePath}: ${err.message}`);
  }
}

function appendJsonl(filePath, obj) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  try {
    fs.appendFileSync(filePath, JSON.stringify(obj) + '\n', 'utf8');
  } catch (err) {
    throw new Error(`Failed to append JSONL to ${filePath}: ${err.message}`);
  }
}

function readJsonlAll(filePath) {
  if (!fs.existsSync(filePath)) return [];
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read ${filePath}: ${err.message}`);
  }
  const out = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch (err) {
      console.error(`[datastore] Skipping corrupt JSONL line ${i + 1} in ${filePath}: ${err.message}`);
    }
  }
  return out;
}

function userDir(rootDir, userId) {
  const safeUserId = userIds.assertSafeUserId(userId);
  return path.join(rootDir, 'users', safeUserId);
}

function userPath(rootDir, userId, ...parts) {
  return path.join(userDir(rootDir, userId), ...parts);
}

function projectRoot(startFromFile) {
  return path.resolve(path.dirname(startFromFile), '..', '..');
}

module.exports = {
  ensureDir,
  readJsonSafe,
  readJsonRequired,
  writeJsonAtomic,
  appendJsonl,
  readJsonlAll,
  validateUserId: userIds.validateUserId,
  assertSafeUserId: userIds.assertSafeUserId,
  userDir,
  userPath,
  projectRoot
};
