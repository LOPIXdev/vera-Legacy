'use strict';

// WhatsApp media (voice/audio) handling — STUB ONLY in V0.1.
//
// Future plan:
//   1. WhatsApp adapter forwards a media reference (e.g. media_id, mimeType,
//      durationSeconds) to this module.
//   2. This module downloads the media via the provider's media API.
//   3. The downloaded audio is handed to a future transcription layer
//      (Gemini 2.5 Flash audio input or a dedicated STT provider).
//   4. The transcribed text is returned with confidence; the WhatsApp
//      adapter then normalizes it through src/core/semantic_intake.js
//      before deterministic execution.
//
// V0.1 rules:
//   - DO NOT download any media.
//   - DO NOT call any transcription API.
//   - DO NOT make HTTP requests.

function downloadAndTranscribe(/* mediaRef */) {
  throw new Error('whatsapp_media.stub: live media download/transcription is disabled in VERA V0.1');
}

function describeFutureInterface() {
  return {
    inputShape: {
      mediaId: 'string',
      mimeType: 'string',
      durationSeconds: 'number',
      providerHints: 'object'
    },
    outputShape: {
      messageType: 'audio',
      rawText: null,
      transcribedText: 'string | null',
      transcriptionConfidence: 'number in [0, 1]',
      audioMetadata: { durationSeconds: 'number | null', mimeType: 'string | null' }
    },
    notes: [
      'Future implementation must obey config/model_policy.json.',
      'Failed transcription must downgrade to a polite Turkish fallback message',
      'rather than silently dropping the user input.',
      'The future flow is media download -> transcription -> semantic_intake -> deterministic executor.'
    ]
  };
}

module.exports = { downloadAndTranscribe, describeFutureInterface };
