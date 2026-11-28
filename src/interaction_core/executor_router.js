'use strict';

const { ALLOWED_EXECUTORS } = require('./contracts/decision_schema');

const EXECUTORS = Object.freeze({
  MEAL: 'meal_executor',
  REPORT: 'report_executor',
  CONVERSATION: 'conversation_executor',
  SAFETY: 'safety_executor',
  MEDIA: 'media_executor',
  VOICE: 'voice_executor',
  MEMORY: 'memory_executor',
  REMINDER: 'reminder_executor',
  NONE: 'none'
});

const ALLOWED_EXECUTOR_SET = new Set(ALLOWED_EXECUTORS);

function selectExecutor(decision) {
  const src = decision && typeof decision === 'object' ? decision : {};
  if (ALLOWED_EXECUTOR_SET.has(src.expectedExecutor)) return src.expectedExecutor;
  if (src.safetyClass && src.safetyClass !== 'normal') return EXECUTORS.SAFETY;
  if (src.lifecycle && src.lifecycle.family === 'meal_clarification_v2') return EXECUTORS.MEAL;
  if (src.lifecycle && src.lifecycle.family === 'pending_confirmation') return EXECUTORS.CONVERSATION;
  if (src.lifecycle && src.lifecycle.family === 'conversation_support') return EXECUTORS.CONVERSATION;
  if (src.intentFamily === 'meal_clarification' || src.intentFamily === 'meal_log') return EXECUTORS.MEAL;
  if (src.intentFamily === 'report') return EXECUTORS.REPORT;
  if (src.intentFamily === 'voice') return EXECUTORS.VOICE;
  if (src.intentFamily === 'media') return EXECUTORS.MEDIA;
  if (src.intentFamily === 'memory_candidate') return EXECUTORS.MEMORY;
  return EXECUTORS.NONE;
}

module.exports = {
  EXECUTORS,
  ALLOWED_EXECUTORS,
  selectExecutor
};
