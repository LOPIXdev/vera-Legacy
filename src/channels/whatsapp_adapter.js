'use strict';

const { processMessage, processMessageAsync } = require('../core/message_processor');
const { createRuntimeShadowWrapper } = require('../interaction_core/orchestrator/runtime_shadow_wrapper');
const auth = require('../modules/auth');
const access = require('../modules/access');
const voice = require('../modules/voice');
const mediaIntake = require('../modules/media_intake');
const responses = require('../core/response_builder');
const providerDeliveryLedger = require('../modules/provider_delivery_ledger');

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPromiseLike(value) {
  return !!value && typeof value.then === 'function';
}

function toIsoTimestamp(ts) {
  if (ts == null || ts === '') return null;
  const raw = String(ts).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    return new Date(num * 1000).toISOString();
  }
  const d = new Date(raw);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

function payloadValue(payload) {
  if (payload && Array.isArray(payload.entry) && payload.entry[0]
    && Array.isArray(payload.entry[0].changes) && payload.entry[0].changes[0]) {
    return payload.entry[0].changes[0].value || {};
  }
  if (payload && payload.value && typeof payload.value === 'object') return payload.value;
  return payload || {};
}

function isWhatsAppStatusCallbackPayload(payload) {
  const value = payloadValue(payload);
  const statuses = Array.isArray(value && value.statuses) ? value.statuses : [];
  const messages = Array.isArray(value && value.messages) ? value.messages : [];
  return statuses.length > 0 && messages.length === 0;
}

function summarizeWhatsAppStatusCallback(payload) {
  const value = payloadValue(payload);
  const statuses = Array.isArray(value && value.statuses) ? value.statuses : [];
  const status = statuses[0] || {};
  return {
    status: status.status || null,
    recipientId: status.recipient_id || null,
    messageId: status.id || null,
    timestamp: toIsoTimestamp(status.timestamp || null)
  };
}

function primaryMessage(value) {
  const messages = Array.isArray(value && value.messages) ? value.messages : [];
  if (!messages.length) {
    throw new Error('normalizeWhatsAppPayload: no messages found');
  }
  return messages[0];
}

function primaryContact(value, providerUserId) {
  const contacts = Array.isArray(value && value.contacts) ? value.contacts : [];
  return contacts.find(c => c && c.wa_id === providerUserId) || contacts[0] || null;
}

function isAudioMimeType(mimeType) {
  return /^audio\//i.test(String(mimeType || '').trim());
}

function extractAudioPayload(message) {
  const msg = message && typeof message === 'object' ? message : {};
  const audio = msg.audio && typeof msg.audio === 'object' ? msg.audio : null;
  if (msg.type === 'audio' || msg.type === 'voice') return audio || {};
  if (audio && isAudioMimeType(audio.mime_type)) return audio;
  return null;
}

function normalizeWhatsAppPayload(payload) {
  const value = payloadValue(payload);
  const message = primaryMessage(value);
  const providerUserId = message.from || null;
  if (!providerUserId) {
    throw new Error('normalizeWhatsAppPayload: providerUserId missing');
  }

  const contact = primaryContact(value, providerUserId);
  const normalized = {
    provider: 'whatsapp',
    source: 'future_whatsapp',
    providerUserId,
    phone: providerUserId,
    profileName: contact && contact.profile ? contact.profile.name || null : null,
    messageId: message.id || null,
    timestamp: toIsoTimestamp(message.timestamp),
    messageType: 'unsupported',
    text: null,
    rawText: null,
    audioMetadata: null,
    mediaRef: null,
    rawType: message.type || null,
    payload: cloneJson(payload)
  };

  if (message.type === 'text') {
    const body = message.text && typeof message.text.body === 'string'
      ? message.text.body
      : '';
    normalized.messageType = 'text';
    normalized.text = body;
    normalized.rawText = body;
    return normalized;
  }

  const audio = extractAudioPayload(message);
  if (audio) {
    normalized.messageType = 'audio';
    normalized.audioMetadata = {
      mediaId: audio.id || null,
      mimeType: audio.mime_type || null,
      sha256: audio.sha256 || null,
      voice: !!audio.voice,
      durationSeconds: audio.duration_seconds || null
    };
    normalized.mediaRef = {
      mediaId: audio.id || null,
      mimeType: audio.mime_type || null,
      sha256: audio.sha256 || null,
      provider: 'meta_whatsapp',
      providerUserId,
      sourceMessageId: normalized.messageId,
      messageType: 'audio',
      providerHints: {
        provider: 'meta_whatsapp',
        transport: 'meta_webhook',
        messageType: 'audio',
        messageId: normalized.messageId,
        providerUserId
      }
    };
    return normalized;
  }

  if (message.type === 'image') {
    const image = message.image || {};
    normalized.messageType = 'image';
    normalized.caption = image.caption || null;
    normalized.rawText = image.caption || null;
    normalized.mediaRef = {
      mediaId: image.id || null,
      mimeType: image.mime_type || null,
      sha256: image.sha256 || null,
      provider: 'meta_whatsapp',
      providerUserId,
      sourceMessageId: normalized.messageId,
      messageType: 'image',
      providerHints: {
        provider: 'meta_whatsapp',
        transport: 'meta_webhook',
        messageType: 'image',
        messageId: normalized.messageId,
        providerUserId
      }
    };
    return normalized;
  }

  return normalized;
}

function buildWhatsAppTextResponse(to, text, options) {
  const opts = options || {};
  const out = {
    provider: 'whatsapp',
    to: String(to || ''),
    messageType: 'text',
    text: String(text == null ? '' : text)
  };
  if (opts.context) out.context = opts.context;
  if (opts.meta) out.meta = opts.meta;
  return out;
}

function unsupportedTypeResponse(normalized) {
  return {
    ok: false,
    intent: 'unsupported_message_type',
    responseText: 'Bu mesaj türü bu aşamada desteklenmiyor. Şimdilik yazı mesajı gönderebilirsin.'
  };
}

function audioStubResponse(normalized) {
  return {
    ok: true,
    intent: 'audio_stub',
    responseText: 'Sesli mesaj desteği hazır ama bu aşamada aktif değil. Şimdilik yazılı mesaj gönderebilirsin.',
    futurePipeline: ['whatsapp_media', 'voice_transcription', 'semantic_intake', 'deterministic_executor'],
    audioStub: voice.mockTranscribe({
      durationSeconds: normalized.audioMetadata && normalized.audioMetadata.durationSeconds || null,
      mimeType: normalized.audioMetadata && normalized.audioMetadata.mimeType || null
    })
  };
}

function voiceTranscriptionFailureResponse(normalized, mediaResult) {
  const result = mediaResult || {};
  return {
    ok: false,
    intent: 'voice_transcription_failed',
    responseText: result.responseText || 'Sesli mesajını şu an güvenilir şekilde yazıya çeviremedim. İstersen daha kısa ve net tekrar gönderebilir veya metin olarak yazabilirsin.',
    transcript: result.transcript || null,
    transcriptText: result.transcriptText || '',
    transcriptionMode: result.transcriptionMode || null,
    transcriptionConfidence: result.transcriptionConfidence || null,
    refusalReason: result.refusalReason || null,
    failureReason: result.failureReason || null,
    diagnostic: result.diagnostic || null,
    voiceTranscriptionResult: result.mediaIntakeEvent && result.mediaIntakeEvent.result
      ? {
          mode: result.mediaIntakeEvent.result.transcriptionMode || null,
          diagnostic: result.mediaIntakeEvent.result.diagnostic || null,
          refusalReason: result.mediaIntakeEvent.result.refusalReason || result.refusalReason || null
        }
      : null
  };
}

function imageMediaIntakeResponse(normalized, opts) {
  const o = opts || {};
  const mediaResult = mediaIntake.handleMediaInput({
    messageType: 'image',
    provider: normalized.provider,
    providerUserId: normalized.providerUserId,
    mediaRef: normalized.mediaRef,
    caption: normalized.caption,
    source: normalized.source,
    messageId: normalized.messageId,
    sourceMessageId: normalized.messageId
  }, o);
  return mediaResult;
}

function accessRequiredResponseText(accessState) {
  if (accessState && accessState.status === 'scheduled') {
    return responses.accessNotStartedPrompt();
  }
  return responses.accessExpiredPrompt();
}

function finalizeWebhookResult(normalized, coreResult) {
  const responseText = coreResult && coreResult.responseText != null
    ? String(coreResult.responseText)
    : '';
  const outgoing = responseText.trim()
    ? buildWhatsAppTextResponse(
        normalized.phone || normalized.providerUserId,
        responseText,
        {
          context: normalized.messageId ? { inReplyToMessageId: normalized.messageId } : undefined,
          meta: { localOnly: true }
        }
      )
    : null;
  return {
    ok: !!coreResult.ok,
    normalized,
    coreResult,
    outgoing
  };
}

function buildDuplicateWebhookResult(normalized, claim) {
  return finalizeWebhookResult(normalized, {
    ok: true,
    userId: null,
    intent: 'duplicate_provider_delivery',
    responseText: null,
    reason: 'duplicate_provider_delivery',
    result: {
      handled: 'duplicate_provider_delivery',
      canonicalEffect: 'duplicate_noop'
    },
    sourceMetadata: {
      sourceMessageId: normalized && normalized.messageId || null,
      providerDeliveryKeyHash: claim
        && claim.deliveryContext
        && claim.deliveryContext.deliveryKeyHash || null,
      mediaId: normalized && normalized.mediaRef && normalized.mediaRef.mediaId || null,
      mediaItemId: null,
      originalMessageType: normalized && normalized.messageType || null,
      effectiveSemanticMessageType: normalized && normalized.messageType || null,
      routeAsText: false,
      transcriptionConfidence: null
    }
  });
}

function handleWhatsAppWebhookPayloadCore(payload, options, messageProcessor) {
  const opts = options || {};
  if (!opts.rootDir) throw new Error('handleWhatsAppWebhookPayload: rootDir required');

  const normalized = normalizeWhatsAppPayload(payload);
  const processIncomingMessage = msgOpts => messageProcessor(msgOpts);

  if (normalized.messageType === 'text') {
    const coreResult = processIncomingMessage({
      rootDir: opts.rootDir,
      provider: 'whatsapp',
      providerUserId: normalized.providerUserId,
      message: normalized.text,
      messageId: normalized.messageId,
      sourceMessageId: normalized.messageId,
      providerDeliveryRoute: opts.source || normalized.source,
      source: opts.source || normalized.source,
      now: opts.now || null,
      mealClarificationV2BridgeMode: opts.mealClarificationV2BridgeMode || null,
      mealSemanticMode: opts.mealSemanticMode || null,
      mealGeminiClient: opts.mealGeminiClient || opts.geminiClient || null,
      profileSemanticMode: opts.profileSemanticMode || null,
      profileGeminiClient: opts.profileGeminiClient || opts.geminiClient || null,
      conversationLlmFetch: opts.conversationLlmFetch || null,
      conversationLlmClient: opts.conversationLlmClient || null,
      includeS6FrontControllerMeta: opts.includeS6FrontControllerMeta || false
    });
    if (isPromiseLike(coreResult)) {
      return coreResult.then(result => finalizeWebhookResult(normalized, result));
    }
    return finalizeWebhookResult(normalized, coreResult);
  } else if (normalized.messageType === 'audio') {
    const providerDeliveryClaim = providerDeliveryLedger.claimDelivery(opts.rootDir, {
      provider: normalized.provider,
      providerUserId: normalized.providerUserId,
      channelIdentity: normalized.providerUserId,
      messageId: normalized.messageId,
      sourceMessageId: normalized.messageId,
      route: opts.source || normalized.source,
      messageType: normalized.messageType
    }, {
      now: opts.now || null
    });
    if (providerDeliveryClaim && providerDeliveryClaim.duplicate) {
      return buildDuplicateWebhookResult(normalized, providerDeliveryClaim);
    }

    const executeTranscript = opts.executeVoiceTranscript !== false;
    const resolvedVoiceMode = voice.resolveVoiceTranscriptionMode({
      voiceTranscriptionMode: opts.voiceTranscriptionMode || null
    });
    const accessState = access.requireAccessOrInviteCode(opts.rootDir, {
      provider: 'whatsapp',
      providerUserId: normalized.providerUserId,
      now: opts.now || null
    });
    if (!accessState.ok) {
      if (accessState.status === 'unlinked') {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: true,
          status: 'processed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        return finalizeWebhookResult(normalized, {
          ok: true,
          userId: null,
          intent: 'await_invite_code',
          responseText: responses.inviteCodePrompt()
        });
      }
      providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
        ok: false,
        status: 'failed',
        canonicalEffect: 'none'
      }, { now: opts.now || null });
      return finalizeWebhookResult(normalized, {
        ok: false,
        userId: accessState.userId || null,
        intent: 'access_required',
        responseText: accessRequiredResponseText(accessState)
      });
    }

    const linkedUserId = auth.assertKnownUser(
      opts.rootDir,
      accessState.userId,
      { label: 'audio runtime userId' }
    );
    const mediaHandler = resolvedVoiceMode === 'gemini'
      ? mediaIntake.handleMediaInputAsync
      : mediaIntake.handleMediaInput;
    let mediaResult;
    try {
      mediaResult = mediaHandler({
        messageType: 'audio',
        provider: normalized.provider,
        providerUserId: normalized.providerUserId,
        mediaRef: normalized.mediaRef,
        audioMetadata: normalized.audioMetadata,
        source: opts.source || normalized.source,
        sourceMessageId: normalized.messageId,
        mockTranscript: opts.mockTranscript || null
      }, {
        rootDir: opts.rootDir,
        userId: linkedUserId,
        mediaDownloadMode: opts.mediaDownloadMode || null,
        voiceTranscriptionMode: opts.voiceTranscriptionMode || null,
        voiceAllowLiveNetwork: opts.voiceAllowLiveNetwork,
        allowLiveNetwork: opts.allowLiveNetwork,
        metaAllowLiveNetwork: opts.metaAllowLiveNetwork,
        metaAccessToken: opts.metaAccessToken,
        mediaFetchImpl: opts.mediaFetchImpl || null,
        fetchImpl: opts.voiceFetchImpl || opts.fetchImpl || null,
        geminiClient: opts.voiceGeminiClient || opts.geminiClient || null
      });
    } catch (err) {
      providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
        ok: false,
        status: 'failed',
        canonicalEffect: 'none'
      }, { now: opts.now || null });
      throw err;
    }

    const finalizeAudioPipeline = mediaCoreResult => {
      if (mediaCoreResult.intent === 'audio_stub') {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: true,
          status: 'processed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        return finalizeWebhookResult(normalized, audioStubResponse(normalized));
      }

      if (mediaCoreResult.intent === 'voice_transcription_failed') {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: false,
          status: 'failed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        return finalizeWebhookResult(normalized, voiceTranscriptionFailureResponse(normalized, mediaCoreResult));
      }

      if (mediaCoreResult.intent !== 'audio_transcription' || !mediaCoreResult.transcriptText) {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: false,
          status: 'failed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        return finalizeWebhookResult(normalized, voiceTranscriptionFailureResponse(normalized, mediaCoreResult));
      }

      if (!executeTranscript) {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: true,
          status: 'processed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        return finalizeWebhookResult(normalized, {
          ok: true,
          intent: 'audio_transcription',
          responseText: `Sesli mesaj deşifre edildi: "${mediaCoreResult.transcriptText}"`,
          transcript: mediaCoreResult.transcriptText,
          transcriptText: mediaCoreResult.transcriptText,
          transcriptionMode: mediaCoreResult.transcriptionMode,
          transcriptionConfidence: mediaCoreResult.transcriptionConfidence,
          mediaIntakeEvent: mediaCoreResult.mediaIntakeEvent,
          audioStub: voice.mockTranscribe({
            durationSeconds: normalized.audioMetadata && normalized.audioMetadata.durationSeconds || null,
            mimeType: normalized.audioMetadata && normalized.audioMetadata.mimeType || null
          })
        });
      }

      const pmResult = processIncomingMessage({
        rootDir: opts.rootDir,
        provider: 'whatsapp',
        providerUserId: normalized.providerUserId,
        message: '',
        messageId: normalized.messageId,
        sourceMessageId: normalized.messageId,
        providerDeliveryClaim,
        providerDeliveryRoute: opts.source || normalized.source,
        mediaId: normalized.mediaRef && normalized.mediaRef.mediaId || null,
        mediaItemId: mediaCoreResult.mediaIntakeEvent
          && mediaCoreResult.mediaIntakeEvent.mediaArtifact
          && mediaCoreResult.mediaIntakeEvent.mediaArtifact.mediaItemId || null,
        messageType: 'audio',
        transcribedText: mediaCoreResult.transcriptText,
        audioMetadata: Object.assign({}, normalized.audioMetadata || {}, {
          sourceMessageId: normalized.messageId,
          mediaId: normalized.mediaRef && normalized.mediaRef.mediaId || null,
          mediaItemId: mediaCoreResult.mediaIntakeEvent
            && mediaCoreResult.mediaIntakeEvent.mediaArtifact
            && mediaCoreResult.mediaIntakeEvent.mediaArtifact.mediaItemId || null
        }),
        source: 'voice_transcription',
        now: opts.now || null,
        transcriptionConfidence: mediaCoreResult.transcriptionConfidence || null,
        mealClarificationV2BridgeMode: opts.mealClarificationV2BridgeMode || null,
        mealSemanticMode: opts.mealSemanticMode || null,
        mealGeminiClient: opts.mealGeminiClient || opts.geminiClient || null,
        profileSemanticMode: opts.profileSemanticMode || null,
        profileGeminiClient: opts.profileGeminiClient || opts.geminiClient || null
      });

      if (isPromiseLike(pmResult)) {
        return pmResult.then(result => finalizeWebhookResult(normalized, Object.assign({}, result, {
          mediaIntakeEvent: mediaCoreResult.mediaIntakeEvent,
          voiceTranscriptionResult: mediaCoreResult.mediaIntakeEvent && mediaCoreResult.mediaIntakeEvent.result
            ? {
                mode: mediaCoreResult.transcriptionMode || null,
                transcriptText: mediaCoreResult.transcriptText,
                diagnostic: mediaCoreResult.mediaIntakeEvent.result.diagnostic || null
              }
            : null,
          transcript: mediaCoreResult.transcriptText,
          transcriptText: mediaCoreResult.transcriptText,
          transcriptionMode: mediaCoreResult.transcriptionMode,
          transcriptionConfidence: mediaCoreResult.transcriptionConfidence
        })), err => {
          providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
            ok: false,
            status: 'failed',
            canonicalEffect: 'none'
          }, { now: opts.now || null });
          throw err;
        });
      }

      return finalizeWebhookResult(normalized, Object.assign({}, pmResult, {
        mediaIntakeEvent: mediaCoreResult.mediaIntakeEvent,
        voiceTranscriptionResult: mediaCoreResult.mediaIntakeEvent && mediaCoreResult.mediaIntakeEvent.result
          ? {
              mode: mediaCoreResult.transcriptionMode || null,
              transcriptText: mediaCoreResult.transcriptText,
              diagnostic: mediaCoreResult.mediaIntakeEvent.result.diagnostic || null
            }
          : null,
        transcript: mediaCoreResult.transcriptText,
        transcriptText: mediaCoreResult.transcriptText,
        transcriptionMode: mediaCoreResult.transcriptionMode,
        transcriptionConfidence: mediaCoreResult.transcriptionConfidence
      }));
    };

    if (isPromiseLike(mediaResult)) {
      return mediaResult.then(finalizeAudioPipeline, err => {
        providerDeliveryLedger.finalizeDelivery(opts.rootDir, providerDeliveryClaim, {
          ok: false,
          status: 'failed',
          canonicalEffect: 'none'
        }, { now: opts.now || null });
        throw err;
      });
    }
    return finalizeAudioPipeline(mediaResult);
  } else if (normalized.messageType === 'image') {
    const coreResult = processIncomingMessage({
      rootDir: opts.rootDir,
      provider: 'whatsapp',
      providerUserId: normalized.providerUserId,
      message: normalized.caption || '',
      messageId: normalized.messageId,
      sourceMessageId: normalized.messageId,
      providerDeliveryRoute: opts.source || normalized.source,
      messageType: 'image',
      imageMetadata: normalized.mediaRef,
      imageCaption: normalized.caption,
      source: opts.source || normalized.source,
      now: opts.now || null,
      _imageNormalized: normalized,
      mediaDownloadMode: opts.mediaDownloadMode || null,
      imageAnalysisMode: opts.imageAnalysisMode || null,
      foodPhotoAnalysisMode: opts.foodPhotoAnalysisMode || null,
      foodPhotoModel: opts.foodPhotoModel || null,
      foodPhotoTimeoutMs: opts.foodPhotoTimeoutMs || null,
      timeoutMs: opts.timeoutMs || opts.foodPhotoTimeoutMs || null,
      allowLiveNetwork: opts.allowLiveNetwork != null ? opts.allowLiveNetwork : opts.metaAllowLiveNetwork,
      metaAllowLiveNetwork: opts.metaAllowLiveNetwork,
      metaAccessToken: opts.metaAccessToken,
      mediaFetchImpl: opts.mediaFetchImpl || opts.fetchImpl || null,
      visionFetchImpl: opts.visionFetchImpl || opts.fetchImpl || null,
      mealClarificationV2BridgeMode: opts.mealClarificationV2BridgeMode || null,
      mealSemanticMode: opts.mealSemanticMode || null,
      mealGeminiClient: opts.mealGeminiClient || opts.geminiClient || null,
      profileSemanticMode: opts.profileSemanticMode || null,
      profileGeminiClient: opts.profileGeminiClient || opts.geminiClient || null
    });
    if (isPromiseLike(coreResult)) {
      return coreResult.then(result => finalizeWebhookResult(normalized, result));
    }
    return finalizeWebhookResult(normalized, coreResult);
  } else {
    return finalizeWebhookResult(normalized, unsupportedTypeResponse(normalized));
  }
}

// ORCH-1C: default-off shadow wrapper — created once, default-off, legacy result always returned unchanged.
const _wrappedProcessMessageAsync = createRuntimeShadowWrapper(processMessageAsync);

function handleWhatsAppWebhookPayload(payload, options) {
  return handleWhatsAppWebhookPayloadCore(payload, options, processMessage);
}

async function handleWhatsAppWebhookPayloadAsync(payload, options) {
  return handleWhatsAppWebhookPayloadCore(payload, options, _wrappedProcessMessageAsync);
}

module.exports = {
  normalizeWhatsAppPayload,
  handleWhatsAppWebhookPayload,
  handleWhatsAppWebhookPayloadAsync,
  buildWhatsAppTextResponse,
  isWhatsAppStatusCallbackPayload,
  summarizeWhatsAppStatusCallback
};
