'use strict';

// OpenClaw adapter — STUB ONLY in V0.1.
//
// Future plan:
//   - OpenClaw will be able to call VERA Core directly with a normalized
//     message and identity, and VERA will return a structured response.
//   - This will allow VERA to live alongside the other OpenClaw agents
//     (C-LOPAI, SHAPER, FIXER, MINDER, HEALER, FORCER) without each one
//     needing to know VERA-specific data layout.
//
// V0.1 rules:
//   - Do NOT touch any global OpenClaw config, agent files, or services.
//   - Do NOT register VERA globally.
//   - This module is documentation-only for V0.1.

function handleOpenClawCall(/* { userKey, text, source } */) {
  throw new Error('openclaw_adapter.stub: live OpenClaw integration is disabled in VERA V0.1');
}

function describeFutureInterface() {
  return {
    expectedCall: {
      userKey: 'string — VERA userId or a future provider:identity tuple',
      text: 'string',
      source: 'openclaw'
    },
    expectedReturn: {
      ok: 'boolean',
      userId: 'string | null',
      intent: 'string',
      responseText: 'string'
    },
    notes: [
      'No global OpenClaw config edits in V0.1.',
      'VERA stays self-contained under ./vera/.'
    ]
  };
}

module.exports = { handleOpenClawCall, describeFutureInterface };
