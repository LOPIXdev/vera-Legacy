'use strict';

const LIFECYCLE_FAMILY = 'conversation_support';

const CONVERSATION_SUPPORT_STATES = Object.freeze({
  IDLE: 'idle',
  RESPONDING: 'responding',
  AWAITING_USER: 'awaiting_user',
  CLOSED: 'closed',
  FAILED_SAFE: 'failed_safe'
});

const STATE_SET = new Set(Object.values(CONVERSATION_SUPPORT_STATES));

function isValidConversationSupportState(state) {
  return STATE_SET.has(state);
}

function planConversationSupportTransition(inputSummary) {
  const src = inputSummary && typeof inputSummary === 'object' ? JSON.parse(JSON.stringify(inputSummary)) : {};
  const currentState = isValidConversationSupportState(src.currentState)
    ? src.currentState
    : CONVERSATION_SUPPORT_STATES.IDLE;
  const signal = typeof src.signal === 'string' ? src.signal.trim() : 'continue';
  let nextState = currentState;
  const stateOps = [];
  const pendingOps = [];
  const warnings = [];

  if (signal === 'close') {
    nextState = CONVERSATION_SUPPORT_STATES.CLOSED;
    stateOps.push({ op: 'close_support_context', reason: 'close_signal' });
  } else if (signal === 'await_user') {
    nextState = CONVERSATION_SUPPORT_STATES.AWAITING_USER;
    stateOps.push({ op: 'keep_support_context_open', reason: 'await_user_signal' });
  } else if (signal === 'continue') {
    nextState = CONVERSATION_SUPPORT_STATES.RESPONDING;
    stateOps.push({ op: 'continue_support_summary', reason: 'continue_signal' });
  } else {
    warnings.push('no_transition_applied');
  }

  return {
    lifecycle: {
      family: LIFECYCLE_FAMILY,
      state: currentState,
      active: ![
        CONVERSATION_SUPPORT_STATES.CLOSED,
        CONVERSATION_SUPPORT_STATES.FAILED_SAFE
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
  CONVERSATION_SUPPORT_STATES,
  isValidConversationSupportState,
  planConversationSupportTransition
};
