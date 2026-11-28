'use strict';

const TAKEOVER_MODES = Object.freeze([
  'off',
  'shadow',
  'takeover_report',
  'takeover_correction',
  'takeover_report_correction'
]);

const RUNTIME_IMPLEMENTED_MODES = Object.freeze(TAKEOVER_MODES.slice());
const DEFAULT_RUNTIME_RECOMMENDATION = Object.freeze({
  recommendedMode: 'off',
  highestImplementedMode: 'takeover_report_correction',
  takeoverImplemented: true
});

function isAllowedTakeoverMode(value) {
  return TAKEOVER_MODES.includes(value);
}

function isRuntimeImplementedMode(value) {
  return RUNTIME_IMPLEMENTED_MODES.includes(value);
}

function getDefaultRuntimeRecommendation() {
  return DEFAULT_RUNTIME_RECOMMENDATION;
}

module.exports = {
  TAKEOVER_MODES,
  RUNTIME_IMPLEMENTED_MODES,
  DEFAULT_RUNTIME_RECOMMENDATION,
  getDefaultRuntimeRecommendation,
  isAllowedTakeoverMode,
  isRuntimeImplementedMode
};
