'use strict';

const contracts = require('./contracts');
const validators = require('./validators');
const stateFacade = require('./state_facade');

module.exports = Object.assign({}, contracts, {
  FORBIDDEN_FIELD_NAMES: validators.FORBIDDEN_FIELD_NAMES,
  createMutationIntent: stateFacade.createMutationIntent,
  createStateSnapshot: stateFacade.createStateSnapshot,
  isForbiddenStateFacadeField: validators.isForbiddenStateFacadeField,
  sanitizeStateFacadeFields: validators.sanitizeStateFacadeFields,
  summarizeMutationIntentForDiagnostics: stateFacade.summarizeMutationIntentForDiagnostics,
  summarizeStateSnapshotForDiagnostics: stateFacade.summarizeStateSnapshotForDiagnostics,
  validateMutationIntent: stateFacade.validateMutationIntent,
  validateStateSnapshot: stateFacade.validateStateSnapshot
});
