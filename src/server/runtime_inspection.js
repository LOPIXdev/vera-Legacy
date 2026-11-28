'use strict';

const fs = require('fs');
const path = require('path');

const outboundSender = require('../channels/outbound_sender');
const metaSignature = require('../security/meta_signature');
const twilioSignature = require('../security/twilio_signature');

const VALID_RUNTIME_MODES = ['local', 'production'];
const OUTBOX_MESSAGES_REL_PATH = path.join('runtime', 'outbox', 'messages.json');
const ACCESS_GRANTS_REL_PATH = path.join('auth', 'access_grants.json');

function isExplicitTrue(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function isExplicitFalse(value) {
  return String(value || '').trim().toLowerCase() === 'false';
}

function resolveRuntimeMode(options) {
  const opts = options || {};
  const mode = String(opts.runtimeMode || process.env.VERA_RUNTIME_MODE || 'local').trim().toLowerCase();
  return VALID_RUNTIME_MODES.includes(mode) ? mode : 'local';
}

function resolveWebhookLoggingEnabled(options) {
  const opts = options || {};
  if (opts.logging === true || opts.logging === false) {
    return opts.logging;
  }

  const envValue = process.env.VERA_WEBHOOK_LOGGING;
  if (envValue != null && String(envValue).trim()) {
    return !isExplicitFalse(envValue);
  }

  return true;
}

function readPackageVersion(rootDir) {
  const candidatePaths = [
    path.join(rootDir || process.cwd(), 'package.json'),
    path.resolve(__dirname, '..', '..', 'package.json')
  ];

  for (const packagePath of candidatePaths) {
    try {
      const raw = fs.readFileSync(packagePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version) {
        return String(parsed.version);
      }
    } catch (_) {}
  }

  return null;
}

function hasWriteAccess(targetPath) {
  try {
    fs.accessSync(targetPath, fs.constants.W_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function inspectDirectory(rootDir, relativePath) {
  const absolutePath = path.join(rootDir, relativePath);

  try {
    const stat = fs.statSync(absolutePath);
    const isDirectory = stat.isDirectory();
    const writable = isDirectory && hasWriteAccess(absolutePath);
    return {
      path: relativePath,
      exists: true,
      isDirectory,
      writable,
      ok: isDirectory && writable,
      error: isDirectory ? (writable ? null : 'not_writable') : 'not_directory'
    };
  } catch (_) {
    return {
      path: relativePath,
      exists: false,
      isDirectory: false,
      writable: false,
      ok: false,
      error: 'missing'
    };
  }
}

function buildRuntimePathChecks(rootDir) {
  const targetRoot = rootDir || process.cwd();
  return {
    auth: inspectDirectory(targetRoot, 'auth'),
    users: inspectDirectory(targetRoot, 'users'),
    runtime: inspectDirectory(targetRoot, path.join('runtime')),
    outbox: inspectDirectory(targetRoot, path.join('runtime', 'outbox')),
    webhookLogs: inspectDirectory(targetRoot, path.join('runtime', 'webhook_logs'))
  };
}

function readOutboxBacklog(rootDir) {
  const messagesPath = path.join(rootDir || process.cwd(), OUTBOX_MESSAGES_REL_PATH);

  if (!fs.existsSync(messagesPath)) {
    return {
      ok: false,
      exists: false,
      queuedCount: null,
      totalMessages: null,
      error: 'missing'
    };
  }

  try {
    const raw = fs.readFileSync(messagesPath, 'utf8');
    const parsed = JSON.parse(raw);
    const messages = Array.isArray(parsed && parsed.messages) ? parsed.messages : null;
    if (!messages) {
      return {
        ok: false,
        exists: true,
        queuedCount: null,
        totalMessages: null,
        error: 'invalid_shape'
      };
    }

    return {
      ok: true,
      exists: true,
      queuedCount: messages.filter(item => item && item.status === 'queued').length,
      totalMessages: messages.length,
      error: null
    };
  } catch (_) {
    return {
      ok: false,
      exists: true,
      queuedCount: null,
      totalMessages: null,
      error: 'invalid_json'
    };
  }
}

function readUserStoreSummary(rootDir) {
  const usersPath = path.join(rootDir || process.cwd(), 'users');

  try {
    const entries = fs.readdirSync(usersPath, { withFileTypes: true });
    const userCount = entries.filter(entry => entry.isDirectory()).length;
    return {
      ok: true,
      userCount,
      error: null
    };
  } catch (_) {
    return {
      ok: false,
      userCount: null,
      error: 'unreadable'
    };
  }
}

function readAccessGrantSummary(rootDir) {
  const grantsPath = path.join(rootDir || process.cwd(), ACCESS_GRANTS_REL_PATH);

  if (!fs.existsSync(grantsPath)) {
    return {
      ok: true,
      exists: false,
      total: 0,
      active: 0,
      revoked: 0,
      expired: 0,
      other: 0,
      error: null
    };
  }

  try {
    const raw = fs.readFileSync(grantsPath, 'utf8');
    const parsed = JSON.parse(raw);
    const grants = Array.isArray(parsed) ? parsed : null;
    if (!grants) {
      return {
        ok: false,
        exists: true,
        total: null,
        active: null,
        revoked: null,
        expired: null,
        other: null,
        error: 'invalid_shape'
      };
    }

    let active = 0;
    let revoked = 0;
    let expired = 0;
    let other = 0;

    for (const grant of grants) {
      const status = grant && grant.status ? String(grant.status) : '';
      if (status === 'active') active++;
      else if (status === 'revoked') revoked++;
      else if (status === 'expired') expired++;
      else other++;
    }

    return {
      ok: true,
      exists: true,
      total: grants.length,
      active,
      revoked,
      expired,
      other,
      error: null
    };
  } catch (_) {
    return {
      ok: false,
      exists: true,
      total: null,
      active: null,
      revoked: null,
      expired: null,
      other: null,
      error: 'invalid_json'
    };
  }
}

function buildOutboundRuntimeSummary(options) {
  const opts = options || {};
  return {
    mode: outboundSender.getOutboundMode(opts),
    provider: outboundSender.getOutboundProvider(opts),
    webhookAutoOutboundEnabled: isExplicitTrue(
      opts.webhookAutoOutbound != null
        ? opts.webhookAutoOutbound
        : process.env.VERA_WEBHOOK_AUTO_OUTBOUND
    ),
    metaLiveNetworkAllowed: isExplicitTrue(
      opts.metaAllowLiveNetwork != null
        ? opts.metaAllowLiveNetwork
        : process.env.VERA_META_ALLOW_LIVE_NETWORK
    ),
    signatureModes: {
      metaWebhookPost: metaSignature.getMetaWebhookSecurityMode(opts),
      twilioWebhookPost: twilioSignature.getTwilioWebhookSecurityMode(opts)
    }
  };
}

function buildRuntimeReadinessSummary(options) {
  const opts = options || {};
  const rootDir = opts.rootDir || process.cwd();
  const runtimeMode = resolveRuntimeMode(opts);
  const pathChecks = buildRuntimePathChecks(rootDir);
  const outbox = readOutboxBacklog(rootDir);
  const users = readUserStoreSummary(rootDir);
  const access = readAccessGrantSummary(rootDir);
  const outbound = buildOutboundRuntimeSummary(opts);
  const warnings = [];
  const failures = [];

  for (const [label, check] of Object.entries(pathChecks)) {
    if (!check.ok) {
      failures.push(`${label}:${check.error}`);
    }
  }

  if (!outbox.ok) {
    warnings.push(`outbox:${outbox.error}`);
  }
  if (!users.ok) {
    warnings.push(`users:${users.error}`);
  }
  if (!access.ok) {
    warnings.push(`access:${access.error}`);
  }

  if (runtimeMode === 'production' && outbound.signatureModes.metaWebhookPost !== 'required') {
    failures.push('production:meta_signature_not_required');
  }
  if (runtimeMode === 'production' && outbound.signatureModes.twilioWebhookPost === 'disabled') {
    warnings.push('production:twilio_signature_disabled');
  }

  return {
    ready: failures.length === 0,
    runtimeMode,
    webhookLoggingEnabled: resolveWebhookLoggingEnabled(opts),
    paths: pathChecks,
    outbox,
    users,
    access,
    outbound,
    warnings,
    failures
  };
}

module.exports = {
  VALID_RUNTIME_MODES,
  isExplicitTrue,
  isExplicitFalse,
  resolveRuntimeMode,
  resolveWebhookLoggingEnabled,
  readPackageVersion,
  buildRuntimePathChecks,
  readOutboxBacklog,
  readUserStoreSummary,
  readAccessGrantSummary,
  buildOutboundRuntimeSummary,
  buildRuntimeReadinessSummary
};
