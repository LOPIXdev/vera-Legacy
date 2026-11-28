'use strict';

const LIFECYCLE_FAMILY = 'pending_confirmation';

const PENDING_CONFIRMATION_STATES = Object.freeze({
  IDLE: 'idle',
  AWAITING_CONFIRMATION: 'awaiting_confirmation',
  CONFIRMED: 'confirmed',
  DECLINED: 'declined',
  EXPIRED: 'expired',
  FAILED_SAFE: 'failed_safe'
});

const STATE_SET = new Set(Object.values(PENDING_CONFIRMATION_STATES));

function isValidPendingConfirmationState(state) {
  return STATE_SET.has(state);
}

function planPendingConfirmationTransition(inputSummary) {
  const src = inputSummary && typeof inputSummary === 'object' ? JSON.parse(JSON.stringify(inputSummary)) : {};
  const currentState = isValidPendingConfirmationState(src.currentState)
    ? src.currentState
    : PENDING_CONFIRMATION_STATES.IDLE;
  const signal = typeof src.signal === 'string' ? src.signal.trim() : 'unknown';
  let nextState = currentState;
  const stateOps = [];
  const pendingOps = [];
  const warnings = [];

  if (signal === 'confirm' && currentState === PENDING_CONFIRMATION_STATES.AWAITING_CONFIRMATION) {
    nextState = PENDING_CONFIRMATION_STATES.CONFIRMED;
    pendingOps.push({ op: 'mark_confirmed_summary', reason: 'confirm_signal' });
  } else if (signal === 'cancel') {
    nextState = PENDING_CONFIRMATION_STATES.DECLINED;
    pendingOps.push({ op: 'mark_declined_summary', reason: 'cancel_signal' });
  } else if (signal === 'expired') {
    nextState = PENDING_CONFIRMATION_STATES.EXPIRED;
    stateOps.push({ op: 'expire_pending_confirmation', reason: 'expired_signal' });
  } else {
    warnings.push('no_transition_applied');
  }

  return {
    lifecycle: {
      family: LIFECYCLE_FAMILY,
      state: currentState,
      active: ![
        PENDING_CONFIRMATION_STATES.CONFIRMED,
        PENDING_CONFIRMATION_STATES.DECLINED,
        PENDING_CONFIRMATION_STATES.EXPIRED,
        PENDING_CONFIRMATION_STATES.FAILED_SAFE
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
  PENDING_CONFIRMATION_STATES,
  isValidPendingConfirmationState,
  planPendingConfirmationTransition
};
