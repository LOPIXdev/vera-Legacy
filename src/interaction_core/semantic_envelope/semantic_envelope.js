'use strict';

const contracts = require('./contracts');
const validators = require('./validators');

function uniqueStrings(items) {
  return Array.from(new Set(Array.isArray(items) ? items.filter(Boolean) : []));
}

function buildReasonCodes(rejectedFields) {
  return uniqueStrings(rejectedFields.map(item => String(item).split(':', 1)[0]));
}

function buildDefaultSafeInputSummary(source) {
  const src = source && typeof source === 'object' ? source : {};
  return {
    textLength: validators.normalizeCount(src.textLength),
    transcriptLength: validators.normalizeCount(src.transcriptLength),
    attachmentCount: validators.normalizeCount(src.attachmentCount),
    mediaPartCount: validators.normalizeCount(src.mediaPartCount),
    tokenHints: Array.isArray(src.tokenHints)
      ? src.tokenHints.map(validators.normalizeLooseToken).filter(Boolean)
      : []
  };
}

function buildDefaultEvidenceSummary(source, evidenceRefs) {
  const src = source && typeof source === 'object' ? source : {};
  return {
    evidenceClass: validators.normalizeLooseToken(src.evidenceClass) || 'placeholder',
    summaryTokens: Array.isArray(src.summaryTokens)
      ? src.summaryTokens.map(validators.normalizeLooseToken).filter(Boolean)
      : [],
    refCount: validators.normalizeCount(src.refCount || evidenceRefs.length),
    provenanceNote: validators.normalizeLooseToken(src.provenanceNote) || 'evidence_only'
  };
}

function createInputEnvelope(input) {
  const sanitizedResult = validators.sanitizeEnvelopeFields(input);
  const src = sanitizedResult.sanitized;
  const textLength = validators.normalizeCount(src.textLength);
  const transcriptLength = validators.normalizeCount(src.transcriptLength);
  const safeInputSummary = buildDefaultSafeInputSummary(Object.assign(
    {},
    src.safeInputSummary,
    {
      textLength,
      transcriptLength
    }
  ));
  const hasMedia = validators.normalizeBoolean(src.hasMedia) || (src.mediaKind && src.mediaKind !== 'none');
  const mediaKind = validators.normalizeToken(
    src.mediaKind,
    contracts.MEDIA_KIND_TOKENS,
    hasMedia ? 'unknown' : 'none'
  );

  const envelopeSeed = validators.stableSortObject({
    sourceSystem: src.sourceSystem,
    channel: src.channel,
    modality: src.modality,
    effectiveModality: src.effectiveModality,
    messageKind: src.messageKind,
    inputKind: src.inputKind,
    inputRef: src.inputRef,
    sourceRef: src.sourceRef,
    textLength,
    transcriptLength,
    hasMedia,
    mediaKind
  });

  return {
    schemaVersion: contracts.INPUT_ENVELOPE_SCHEMA_VERSION,
    envelopeId: src.envelopeId || validators.hashRef('env', envelopeSeed),
    createdAt: typeof src.createdAt === 'string' && src.createdAt ? src.createdAt : null,
    sourceSystem: validators.normalizeToken(src.sourceSystem, contracts.SOURCE_SYSTEM_TOKENS, 'unknown'),
    channel: validators.normalizeToken(src.channel, contracts.CHANNEL_TOKENS, 'unknown'),
    modality: validators.normalizeToken(src.modality, contracts.MODALITY_TOKENS, 'unknown'),
    effectiveModality: validators.normalizeToken(
      src.effectiveModality || src.modality,
      contracts.MODALITY_TOKENS,
      'unknown'
    ),
    messageKind: validators.normalizeToken(src.messageKind, contracts.MESSAGE_KIND_TOKENS, 'unknown'),
    inputKind: validators.normalizeToken(src.inputKind, contracts.INPUT_KIND_TOKENS, 'unknown'),
    inputRef: src.inputRef || null,
    sourceRef: src.sourceRef || null,
    textLength,
    transcriptLength,
    hasTranscript: validators.normalizeBoolean(src.hasTranscript) || transcriptLength > 0,
    hasMedia: hasMedia === true,
    mediaKind,
    safeInputSummary,
    redactionPolicy: {
      mode: contracts.DEFAULT_REDACTION_MODE,
      droppedFieldCount: sanitizedResult.rejectedFields.length,
      reasonCodes: buildReasonCodes(sanitizedResult.rejectedFields)
    },
    provenanceRefs: Array.isArray(src.provenanceRefs) ? src.provenanceRefs.slice() : [],
    diagnosticTraceRef: src.diagnosticTraceRef || null
  };
}

function createSemanticDecisionEnvelope(input) {
  const sanitizedResult = validators.sanitizeEnvelopeFields(input);
  const src = sanitizedResult.sanitized;
  const evidenceRefs = Array.isArray(src.evidenceRefs) ? src.evidenceRefs.slice() : [];

  return {
    decisionSchemaVersion: contracts.SEMANTIC_DECISION_SCHEMA_VERSION,
    decisionOwner: validators.normalizeToken(src.decisionOwner, contracts.DECISION_OWNER_TOKENS, 'placeholder'),
    decisionStatus: validators.normalizeToken(src.decisionStatus, contracts.DECISION_STATUS_TOKENS, 'placeholder'),
    semanticClass: validators.normalizeToken(src.semanticClass, contracts.SEMANTIC_CLASS_TOKENS, 'unknown'),
    userActionType: validators.normalizeToken(src.userActionType, contracts.USER_ACTION_TYPE_TOKENS, 'unknown'),
    targetRelation: validators.normalizeToken(src.targetRelation, contracts.TARGET_RELATION_TOKENS, 'unknown'),
    targetConfidence: validators.normalizeConfidence(src.targetConfidence),
    ambiguityReason: validators.normalizeLooseToken(src.ambiguityReason),
    riskClass: validators.normalizeToken(src.riskClass, contracts.RISK_CLASS_TOKENS, 'unclear'),
    writeIntent: validators.normalizeToken(src.writeIntent, contracts.WRITE_INTENT_TOKENS, 'unknown'),
    destructiveIntent: validators.normalizeBoolean(src.destructiveIntent),
    reportIntent: validators.normalizeBoolean(src.reportIntent),
    supportIntent: validators.normalizeBoolean(src.supportIntent),
    clarificationIntent: validators.normalizeBoolean(src.clarificationIntent),
    evidenceRefs,
    evidenceSummary: buildDefaultEvidenceSummary(src.evidenceSummary, evidenceRefs),
    requestedActionHint: src.requestedActionHint ? {
      hintCode: src.requestedActionHint.hintCode || null,
      source: src.requestedActionHint.source || null,
      authority: 'non_authoritative',
      note: contracts.REQUESTED_ACTION_HINT_NOTE
    } : null
  };
}

function validateInputEnvelope(envelope) {
  const sanitizedResult = validators.sanitizeEnvelopeFields(envelope);
  const sanitized = createInputEnvelope(sanitizedResult.sanitized);
  return Object.assign(
    validators.buildInputEnvelopeValidation(
      sanitized,
      sanitizedResult.rejectedFields.slice(),
      sanitizedResult.warnings.slice()
    ),
    { sanitized }
  );
}

function validateSemanticDecisionEnvelope(decision) {
  const sanitizedResult = validators.sanitizeEnvelopeFields(decision);
  const sanitized = createSemanticDecisionEnvelope(sanitizedResult.sanitized);
  return Object.assign(
    validators.buildDecisionEnvelopeValidation(
      sanitized,
      sanitizedResult.rejectedFields.slice(),
      sanitizedResult.warnings.slice()
    ),
    { sanitized }
  );
}

function summarizeEnvelopeForDiagnostics(envelope) {
  if (envelope && typeof envelope === 'object' && Object.prototype.hasOwnProperty.call(envelope, 'decisionSchemaVersion')) {
    const validation = validateSemanticDecisionEnvelope(envelope);
    return {
      schemaVersion: validation.schemaVersion,
      summaryType: 'semantic_decision_envelope',
      ok: validation.ok,
      decisionOwner: validation.sanitized.decisionOwner,
      decisionStatus: validation.sanitized.decisionStatus,
      semanticClass: validation.sanitized.semanticClass,
      userActionType: validation.sanitized.userActionType,
      targetRelation: validation.sanitized.targetRelation,
      riskClass: validation.sanitized.riskClass,
      writeIntent: validation.sanitized.writeIntent,
      evidenceRefCount: validation.sanitized.evidenceRefs.length,
      hasRequestedActionHint: validation.sanitized.requestedActionHint != null,
      rejectedFieldCount: validation.rejectedFields.length
    };
  }

  const validation = validateInputEnvelope(envelope);
  return {
    schemaVersion: validation.schemaVersion,
    summaryType: 'input_envelope',
    ok: validation.ok,
    sourceSystem: validation.sanitized.sourceSystem,
    channel: validation.sanitized.channel,
    modality: validation.sanitized.modality,
    effectiveModality: validation.sanitized.effectiveModality,
    messageKind: validation.sanitized.messageKind,
    inputKind: validation.sanitized.inputKind,
    hasTranscript: validation.sanitized.hasTranscript,
    hasMedia: validation.sanitized.hasMedia,
    mediaKind: validation.sanitized.mediaKind,
    textLength: validation.sanitized.textLength,
    transcriptLength: validation.sanitized.transcriptLength,
    provenanceRefCount: validation.sanitized.provenanceRefs.length,
    rejectedFieldCount: validation.rejectedFields.length
  };
}

module.exports = {
  createInputEnvelope,
  createSemanticDecisionEnvelope,
  summarizeEnvelopeForDiagnostics,
  validateInputEnvelope,
  validateSemanticDecisionEnvelope
};
