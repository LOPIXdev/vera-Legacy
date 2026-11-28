'use strict';

const transcriber = require('../llm/gemini_voice_transcriber');
const semanticIntake = require('../core/semantic_intake');

const MIN_EXECUTABLE_TRANSCRIPT_CHARS = 2;
const MOCK_EXECUTION_CONFIDENCE_THRESHOLD = 0.35;
const DEFAULT_EXECUTION_CONFIDENCE_THRESHOLD = 0.50;
const GEMINI_EXECUTION_CONFIDENCE_THRESHOLD = 0.55;
const UNCLEAR_TRANSCRIPT_SIGNAL_RE = /\b(?:anlaşılmadı|anlasilmadi|anlaşılamadı|anlasilamadi|duyulmadı|duyulmadi|duyamadım|duyamadim|net değil|net degil|belirsiz|unclear|inaudible|garbled|not understood|cannot transcribe|noise only|ses yok)\b/i;
const BLOCKING_REFUSAL_SIGNAL_RE = /\b(?:refus|unclear|inaudible|garbled|not[_ -]?understood|empty|silence|silent|truncated|low[_ -]?confidence)\b/i;
const SEMANTIC_CONTENT_RE = /[0-9A-Za-zÇĞİÖŞÜçğıöşü]/;

function normalizeInput(audioInput) {
  return audioInput && typeof audioInput === 'object' ? audioInput : {};
}

function normalizeTranscriptText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function normalizeWarnings(value) {
  return Array.isArray(value) ? value.map(item => String(item || '').trim()).filter(Boolean) : [];
}

function hasExecutableTranscriptShape(text) {
  if (!text || text.length < MIN_EXECUTABLE_TRANSCRIPT_CHARS) return false;
  const tokens = text
    .split(/\s+/)
    .map(token => token.replace(/^[^0-9A-Za-zÇĞİÖŞÜçğıöşü]+|[^0-9A-Za-zÇĞİÖŞÜçğıöşü]+$/g, ''))
    .filter(Boolean);
  if (!tokens.length) return false;
  return tokens.some(token => token.length >= MIN_EXECUTABLE_TRANSCRIPT_CHARS || /^\d+$/.test(token))
    && SEMANTIC_CONTENT_RE.test(text);
}

function collectDiagnosticStrings(value, target) {
  if (!value) return target;
  if (typeof value === 'string') {
    target.push(value);
    return target;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDiagnosticStrings(item, target);
    return target;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) collectDiagnosticStrings(item, target);
  }
  return target;
}

function executionConfidenceThreshold(mode) {
  if (mode === 'gemini') return GEMINI_EXECUTION_CONFIDENCE_THRESHOLD;
  if (mode === 'mock') return MOCK_EXECUTION_CONFIDENCE_THRESHOLD;
  return DEFAULT_EXECUTION_CONFIDENCE_THRESHOLD;
}

function shouldExecuteVoiceTranscript(input) {
  const src = normalizeInput(input);
  const messageType = src.messageType || 'audio';
  const mode = src.transcriptionMode || src.mode || transcriber.resolveVoiceTranscriptionMode(src);
  const transcriptText = normalizeTranscriptText(
    src.transcribedText || src.transcriptText || src.transcript || ''
  );
  const warnings = normalizeWarnings(src.transcriptionWarnings || src.warnings);
  const refusalReason = String(src.transcriptionRefusalReason || src.refusalReason || '').trim();
  const confidence = Number.isFinite(src.transcriptionConfidence)
    ? src.transcriptionConfidence
    : (Number.isFinite(src.confidence) ? src.confidence : null);
  const threshold = executionConfidenceThreshold(mode);
  const diagnosticSignals = collectDiagnosticStrings(
    src.transcriptionDiagnostic || src.diagnostic || null,
    []
  );
  const signalBlob = [refusalReason]
    .concat(warnings)
    .concat(diagnosticSignals)
    .join(' ')
    .trim();

  if (messageType !== 'audio') {
    return { ok: true, reason: null, mode, confidence, threshold, transcriptText };
  }

  if (src.transcriptionOk === false || src.ok === false) {
    return { ok: false, reason: 'transcription_not_ok', mode, confidence, threshold, transcriptText };
  }

  if (!transcriptText) {
    return { ok: false, reason: 'transcript_empty', mode, confidence, threshold, transcriptText };
  }

  if (!hasExecutableTranscriptShape(transcriptText)) {
    return { ok: false, reason: 'transcript_too_short', mode, confidence, threshold, transcriptText };
  }

  if (signalBlob && BLOCKING_REFUSAL_SIGNAL_RE.test(signalBlob)) {
    return { ok: false, reason: 'transcription_unclear', mode, confidence, threshold, transcriptText };
  }

  if (UNCLEAR_TRANSCRIPT_SIGNAL_RE.test(transcriptText)) {
    return { ok: false, reason: 'transcript_uncertain', mode, confidence, threshold, transcriptText };
  }

  if (mode === 'gemini' && confidence == null) {
    return { ok: false, reason: 'confidence_missing', mode, confidence, threshold, transcriptText };
  }

  if (confidence != null && threshold != null && confidence < threshold) {
    return { ok: false, reason: 'transcription_low_confidence', mode, confidence, threshold, transcriptText };
  }

  return { ok: true, reason: null, mode, confidence, threshold, transcriptText };
}

function buildVoiceSourceMetadata(input, transcriptionResult) {
  const src = normalizeInput(input);
  const mediaArtifact = src.mediaArtifact && typeof src.mediaArtifact === 'object' ? src.mediaArtifact : null;
  const mediaRef = src.mediaRef && typeof src.mediaRef === 'object' ? src.mediaRef : null;
  const audioMetadata = src.audioMetadata && typeof src.audioMetadata === 'object' ? src.audioMetadata : null;

  return {
    sourceMessageId: src.sourceMessageId
      || (mediaArtifact && mediaArtifact.sourceMessageId)
      || (mediaRef && mediaRef.sourceMessageId)
      || null,
    mediaId: src.mediaId
      || (mediaArtifact && mediaArtifact.mediaId)
      || (mediaRef && mediaRef.mediaId)
      || (audioMetadata && audioMetadata.mediaId)
      || null,
    mediaItemId: src.mediaItemId
      || (mediaArtifact && mediaArtifact.mediaItemId)
      || null,
    originalMessageType: 'audio',
    effectiveSemanticMessageType: 'text',
    routeAsText: true,
    transcriptionConfidence: transcriptionResult && transcriptionResult.confidence != null
      ? transcriptionResult.confidence
      : null
  };
}

function buildSemanticResult(input, transcriptionResult, options) {
  if (!transcriptionResult || transcriptionResult.ok !== true || !transcriptionResult.transcriptText) {
    return null;
  }

  const src = normalizeInput(input);
  const sourceMetadata = buildVoiceSourceMetadata(src, transcriptionResult);
  return semanticIntake.parseSemanticInput({
    source: 'voice_transcription',
    rawText: null,
    transcribedText: transcriptionResult.transcriptText,
    messageType: sourceMetadata.effectiveSemanticMessageType,
    provider: src.provider || 'whatsapp',
    providerUserId: src.providerUserId || null,
    metadata: {
      audioMetadata: src.audioMetadata || null,
      transcriptionConfidence: transcriptionResult.confidence,
      mediaArtifact: src.mediaArtifact || null,
      sourceMessageId: sourceMetadata.sourceMessageId,
      mediaId: sourceMetadata.mediaId,
      mediaItemId: sourceMetadata.mediaItemId,
      originalMessageType: sourceMetadata.originalMessageType,
      effectiveSemanticMessageType: sourceMetadata.effectiveSemanticMessageType,
      routeAsText: sourceMetadata.routeAsText
    }
  }, options || {});
}

function buildVoicePipelineResult(input, transcriptionResult, options) {
  const src = normalizeInput(input);
  const semanticResult = buildSemanticResult(src, transcriptionResult, options);
  const sourceMetadata = buildVoiceSourceMetadata(src, transcriptionResult);
  return {
    ok: transcriptionResult && transcriptionResult.ok === true,
    messageType: 'audio',
    originalMessageType: sourceMetadata.originalMessageType,
    effectiveSemanticMessageType: sourceMetadata.effectiveSemanticMessageType,
    routeAsText: sourceMetadata.routeAsText,
    transcriptionResult,
    transcriptText: transcriptionResult && transcriptionResult.transcriptText || '',
    transcript: transcriptionResult && transcriptionResult.transcriptText || null,
    transcriptionConfidence: transcriptionResult && transcriptionResult.confidence != null
      ? transcriptionResult.confidence
      : null,
    transcriptionMode: transcriptionResult && transcriptionResult.mode || transcriber.resolveVoiceTranscriptionMode(options),
    semanticResult,
    warnings: transcriptionResult && Array.isArray(transcriptionResult.warnings)
      ? transcriptionResult.warnings.slice()
      : [],
    refusalReason: transcriptionResult && transcriptionResult.refusalReason || null,
    audioMetadata: src.audioMetadata || null,
    mediaArtifact: src.mediaArtifact || null,
    sourceMetadata,
    futurePipeline: [
      'whatsapp_media',
      'voice_transcription',
      'semantic_intake',
      'deterministic_executor'
    ],
    diagnostic: transcriptionResult && transcriptionResult.diagnostic || null
  };
}

function mockTranscribe(audioMeta) {
  return {
    messageType: 'audio',
    rawText: null,
    transcribedText: null,
    transcriptionConfidence: 0,
    audioMetadata: {
      durationSeconds: audioMeta && audioMeta.durationSeconds || null,
      mimeType: audioMeta && audioMeta.mimeType || null
    },
    backend: 'stub',
    nextStage: 'semantic_intake'
  };
}

function resolveVoiceTranscriptionMode(options) {
  return transcriber.resolveVoiceTranscriptionMode(options);
}

function describeVoiceRuntimeConfig(options) {
  return transcriber.describeVoiceRuntimeConfig(options);
}

function transcribeAudio(input, options) {
  return buildVoicePipelineResult(
    input,
    transcriber.transcribeVoice(input, options),
    options
  );
}

async function transcribeAudioAsync(input, options) {
  return buildVoicePipelineResult(
    input,
    await transcriber.transcribeVoiceMessage(input, options),
    options
  );
}

function describeFutureInterface() {
  return {
    expectedShape: {
      messageType: 'audio',
      transcriptText: 'string',
      confidence: 'number | null',
      mediaArtifact: 'safe local tmp metadata only'
    },
    notes: [
      'Default mode is disabled and makes no network call.',
      'Mock mode returns deterministic Turkish transcript text.',
      'Gemini mode is gated behind explicit live-network env flags and a provided client.',
      'Transcript must flow into semantic_intake / message_processor before canonical writes.',
      'Never log audio bytes, base64, token, signed URL, or authorization headers.'
    ]
  };
}

module.exports = {
  mockTranscribe,
  describeFutureInterface,
  describeVoiceRuntimeConfig,
  resolveVoiceTranscriptionMode,
  shouldExecuteVoiceTranscript,
  transcribeAudio,
  transcribeAudioAsync
};
