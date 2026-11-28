'use strict';

const LIFECYCLE_FAMILY = 'cancel_correction';

const CANCEL_CORRECTION_STATES = Object.freeze({
  IDLE: 'idle',
  CANCEL_REQUESTED: 'cancel_requested',
  CORRECTION_REQUESTED: 'correction_requested',
  LOCALLY_CANCELLED: 'locally_cancelled',
  CORRECTION_QUEUED: 'correction_queued',
  FAILED_SAFE: 'failed_safe'
});

const STATE_SET = new Set(Object.values(CANCEL_CORRECTION_STATES));

function isValidCancelCorrectionState(state) {
  return STATE_SET.has(state);
}

function planCancelCorrectionTransition(inputSummary) {
  const src = inputSummary && typeof inputSummary === 'object' ? JSON.parse(JSON.stringify(inputSummary)) : {};
  const currentState = isValidCancelCorrectionState(src.currentState)
    ? src.currentState
    : CANCEL_CORRECTION_STATES.IDLE;
  const signal = typeof src.signal === 'string' ? src.signal.trim() : 'unknown';
  let nextState = currentState;
  const stateOps = [];
  const pendingOps = [];
  const warnings = [];

  if (signal === 'cancel') {
    nextState = CANCEL_CORRECTION_STATES.LOCALLY_CANCELLED;
    stateOps.push({ op: 'close_local_lifecycle', reason: 'cancel_signal' });
    pendingOps.push({ op: 'drop_pending_summary', reason: 'cancel_signal' });
  } else if (signal === 'correction') {
    nextState = CANCEL_CORRECTION_STATES.CORRECTION_QUEUED;
    stateOps.push({ op: 'queue_correction_summary', reason: 'correction_signal' });
  } else {
    warnings.push('no_transition_applied');
  }

  return {
    lifecycle: {
      family: LIFECYCLE_FAMILY,
      state: currentState,
      active: ![
        CANCEL_CORRECTION_STATES.LOCALLY_CANCELLED,
        CANCEL_CORRECTION_STATES.FAILED_SAFE
      ].includes(nextState),
      nextState,
      source: 'sandbox_planner'
    },
    stateOps,
    pendingOps,
    warnings
  };
}

module.exports = {
  LIFECYCLE_FAMILY,
  CANCEL_CORRECTION_STATES,
  isValidCancelCorrectionState,
  planCancelCorrectionTransition
};
