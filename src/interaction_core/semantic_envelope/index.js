'use strict';

const contracts = require('./contracts');
const validators = require('./validators');
const semanticEnvelope = require('./semantic_envelope');

module.exports = Object.assign({}, contracts, {
  FORBIDDEN_FIELD_NAMES: validators.FORBIDDEN_FIELD_NAMES,
  createInputEnvelope: semanticEnvelope.createInputEnvelope,
  createSemanticDecisionEnvelope: semanticEnvelope.createSemanticDecisionEnvelope,
  isForbiddenEnvelopeField: validators.isForbiddenEnvelopeField,
  sanitizeEnvelopeFields: validators.sanitizeEnvelopeFields,
  summarizeEnvelopeForDiagnostics: semanticEnvelope.summarizeEnvelopeForDiagnostics,
  validateInputEnvelope: semanticEnvelope.validateInputEnvelope,
  validateSemanticDecisionEnvelope: semanticEnvelope.validateSemanticDecisionEnvelope
});
