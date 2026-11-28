'use strict';

const responses = require('../core/response_builder');
const nutrition = require('./nutrition');
const analyzer = require('../llm/gemini_food_photo_analyzer');
const whatsappMedia = require('../channels/whatsapp_media');
const mediaStore = require('./media_store');
const voice = require('./voice');

function normalizeMediaInput(input) {
  const src = input && typeof input === 'object' ? input : {};
  const mediaRef = src.mediaRef && typeof src.mediaRef === 'object' ? src.mediaRef : null;
  const sourceMessageId = src.sourceMessageId || src.messageId || (mediaRef && mediaRef.sourceMessageId) || null;
  const mediaId = src.mediaId || (mediaRef && mediaRef.mediaId) || null;
  return {
    ok: true,
    messageType: src.messageType || 'unsupported',
    provider: src.provider || 'whatsapp',
    providerUserId: src.providerUserId || null,
    mediaRef: src.mediaRef || null,
    messageId: src.messageId || null,
    sourceMessageId,
    mediaId,
    photoAttemptId: src.photoAttemptId || null,
    caption: src.caption || null,
    source: src.source || 'future_whatsapp',
    analysisMode: 'stub',
    result: null
  };
}

function sanitizeMediaArtifact(artifact) {
  if (!artifact || typeof artifact !== 'object') return null;
  return {
    mediaItemId: artifact.mediaItemId || null,
    messageType: artifact.messageType || null,
    localPath: artifact.localPath || null,
    mimeType: artifact.mimeType || null,
    sizeBytes: artifact.sizeBytes != null ? artifact.sizeBytes : null,
    createdAt: artifact.createdAt || null,
    expiresAt: artifact.expiresAt || null,
    status: artifact.status || null,
    provider: artifact.provider || null,
    mediaId: artifact.mediaId || null,
    sourceMessageId: artifact.sourceMessageId || null,
    photoAttemptId: artifact.photoAttemptId || null
  };
}

function sanitizeMediaDownloadResult(result) {
  const src = result && typeof result === 'object' ? result : {};
  return {
    ok: src.ok === true,
    mode: src.mode || 'disabled',
    error: src.error || null,
    missingFields: Array.isArray(src.missingFields) ? src.missingFields.slice() : [],
    warnings: Array.isArray(src.warnings) ? src.warnings.slice() : [],
    artifactRejected: src.artifactRejected === true,
    artifactRejectionReason: src.artifactRejectionReason || null,
    mediaArtifact: sanitizeMediaArtifact(src.mediaArtifact),
    durationMs: Number.isFinite(src.durationMs) ? Math.max(0, Math.round(src.durationMs)) : null
  };
}

function enforceUsableMediaArtifact(result, opts) {
  const normalized = sanitizeMediaDownloadResult(result);
  const o = opts && typeof opts === 'object' ? opts : {};
  if (!normalized.mediaArtifact || !o.rootDir || !o.userId) {
    return normalized;
  }

  const usable = mediaStore.ensureUsableMediaArtifact(
    o.rootDir,
    o.userId,
    normalized.mediaArtifact,
    { now: o.now || null }
  );

  if (usable.ok) {
    normalized.mediaArtifact = sanitizeMediaArtifact(usable.mediaArtifact);
    return normalized;
  }

  normalized.ok = false;
  normalized.error = usable.error || normalized.error || 'media_artifact_unusable';
  normalized.artifactRejected = true;
  normalized.artifactRejectionReason = usable.error || 'media_artifact_unusable';
  normalized.mediaArtifact = null;
  if (!normalized.warnings.includes(normalized.error)) {
    normalized.warnings.push(normalized.error);
  }
  return normalized;
}

function tryMediaDownload(input, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const src = input && typeof input === 'object' ? input : {};
  const mediaRef = src.mediaRef || {};
  const startedAt = Date.now();
  const result = enforceUsableMediaArtifact(whatsappMedia.downloadWhatsAppMedia(
    Object.assign({}, mediaRef, {
      provider: src.provider || 'whatsapp',
      providerUserId: src.providerUserId || null,
      sourceMessageId: src.sourceMessageId || null,
      photoAttemptId: src.photoAttemptId || null,
      messageType: src.messageType || 'image',
      mimeType: mediaRef.mimeType || 'image/jpeg'
    }),
    {
      rootDir: o.rootDir,
      userId: o.userId || null,
      providerUserId: src.providerUserId || null,
      sourceMessageId: src.sourceMessageId || null,
      photoAttemptId: src.photoAttemptId || null,
      mediaDownloadMode: o.mediaDownloadMode || null,
      allowLiveNetwork: o.allowLiveNetwork,
      metaAllowLiveNetwork: o.metaAllowLiveNetwork,
      metaAccessToken: o.metaAccessToken,
      fetchImpl: o.mediaFetchImpl || o.fetchImpl
    }
  ), o);
  result.durationMs = Math.max(0, Date.now() - startedAt);
  return result;
}

async function tryMediaDownloadAsync(input, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const src = input && typeof input === 'object' ? input : {};
  const mediaRef = src.mediaRef || {};
  const startedAt = Date.now();
  const result = enforceUsableMediaArtifact(await whatsappMedia.downloadWhatsAppMediaAsync(
    Object.assign({}, mediaRef, {
      provider: src.provider || 'whatsapp',
      providerUserId: src.providerUserId || null,
      sourceMessageId: src.sourceMessageId || null,
      photoAttemptId: src.photoAttemptId || null,
      messageType: src.messageType || 'image',
      mimeType: mediaRef.mimeType || 'image/jpeg'
    }),
    {
      rootDir: o.rootDir,
      userId: o.userId || null,
      providerUserId: src.providerUserId || null,
      sourceMessageId: src.sourceMessageId || null,
      photoAttemptId: src.photoAttemptId || null,
      mediaDownloadMode: o.mediaDownloadMode || null,
      allowLiveNetwork: o.allowLiveNetwork,
      metaAllowLiveNetwork: o.metaAllowLiveNetwork,
      metaAccessToken: o.metaAccessToken,
      fetchImpl: o.mediaFetchImpl || o.fetchImpl
    }
  ), o);
  result.durationMs = Math.max(0, Date.now() - startedAt);
  return result;
}

function createAudioStubResult(input, mediaArtifact, opts) {
  const src = input && typeof input === 'object' ? input : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const artifact = sanitizeMediaArtifact(mediaArtifact);
  const transcriptionMode = voice.resolveVoiceTranscriptionMode(o);
  const artifactRejected = o.mediaDownload && o.mediaDownload.artifactRejected === true;

  if (artifactRejected) {
    return {
      type: 'audio_transcription_failed',
      transcriptionMode,
      transcriptText: '',
      transcript: null,
      transcriptionConfidence: null,
      transcriptionDurationMs: null,
      refusalReason: 'voice_media_artifact_missing',
      warnings: Array.isArray(o.mediaDownload && o.mediaDownload.warnings)
        ? o.mediaDownload.warnings.slice()
        : [],
      semanticResult: null,
      audioMetadata: src.audioMetadata || null,
      mediaArtifact: null,
      futurePipeline: [
        'whatsapp_media',
        'voice_transcription',
        'semantic_intake',
        'deterministic_executor'
      ],
      diagnostic: null
    };
  }

  if (transcriptionMode === 'mock') {
    const transcribeResult = voice.transcribeAudio({
      audioMetadata: src.audioMetadata || null,
      mediaRef: src.mediaRef || null,
      provider: src.provider || 'whatsapp',
      providerUserId: src.providerUserId || null,
      mediaArtifact: artifact || null,
      mockTranscript: src.mockTranscript || null
    }, o);
    if (transcribeResult.ok && transcribeResult.transcriptText) {
      return {
        type: 'audio_transcription',
        transcriptionMode,
        transcriptText: transcribeResult.transcriptText,
        transcript: transcribeResult.transcript,
        transcriptionConfidence: transcribeResult.transcriptionConfidence,
        transcriptionDurationMs: transcribeResult.transcriptionResult && transcribeResult.transcriptionResult.durationMs || null,
        semanticResult: transcribeResult.semanticResult || null,
        audioMetadata: src.audioMetadata || null,
        mediaArtifact: artifact || null,
        futurePipeline: transcribeResult.futurePipeline,
        diagnostic: transcribeResult.diagnostic || null
      };
    }
    return {
      type: 'audio_transcription_failed',
      transcriptionMode,
      transcriptText: '',
      transcript: null,
      transcriptionConfidence: transcribeResult.transcriptionConfidence,
      transcriptionDurationMs: transcribeResult.transcriptionResult && transcribeResult.transcriptionResult.durationMs || null,
      refusalReason: transcribeResult.refusalReason || null,
      warnings: Array.isArray(transcribeResult.warnings) ? transcribeResult.warnings.slice() : [],
      semanticResult: null,
      audioMetadata: src.audioMetadata || null,
      mediaArtifact: artifact || null,
      futurePipeline: transcribeResult.futurePipeline,
      diagnostic: transcribeResult.diagnostic || null
    };
  }

  const result = {
    type: 'audio_stub',
    transcriptionMode,
    futurePipeline: [
      'whatsapp_media',
      'voice_transcription',
      'semantic_intake',
      'deterministic_executor'
    ],
    audioMetadata: src.audioMetadata || null,
    message: 'Sesli mesaj desteği hazırlanıyor...'
  };
  if (artifact) result.mediaArtifact = artifact;
  return result;
}

async function createAudioTranscriptionResultAsync(input, mediaArtifact, opts) {
  const src = input && typeof input === 'object' ? input : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const artifact = sanitizeMediaArtifact(mediaArtifact);
  const transcriptionMode = voice.resolveVoiceTranscriptionMode(o);
  const artifactRejected = o.mediaDownload && o.mediaDownload.artifactRejected === true;

  if (transcriptionMode === 'disabled') {
    return createAudioStubResult(src, artifact, o);
  }

  if (artifactRejected) {
    return {
      type: 'audio_transcription_failed',
      transcriptionMode,
      transcriptText: '',
      transcript: null,
      transcriptionConfidence: null,
      transcriptionDurationMs: null,
      refusalReason: 'voice_media_artifact_missing',
      warnings: Array.isArray(o.mediaDownload && o.mediaDownload.warnings)
        ? o.mediaDownload.warnings.slice()
        : [],
      semanticResult: null,
      audioMetadata: src.audioMetadata || null,
      mediaArtifact: null,
      futurePipeline: [
        'whatsapp_media',
        'voice_transcription',
        'semantic_intake',
        'deterministic_executor'
      ],
      diagnostic: null
    };
  }

  const transcribeResult = await voice.transcribeAudioAsync({
    audioMetadata: src.audioMetadata || null,
    mediaRef: src.mediaRef || null,
    provider: src.provider || 'whatsapp',
    providerUserId: src.providerUserId || null,
    mediaArtifact: artifact || null,
    mockTranscript: src.mockTranscript || null
  }, o);

  if (transcribeResult.ok && transcribeResult.transcriptText) {
    return {
      type: 'audio_transcription',
      transcriptionMode,
      transcriptText: transcribeResult.transcriptText,
      transcript: transcribeResult.transcript,
      transcriptionConfidence: transcribeResult.transcriptionConfidence,
      transcriptionDurationMs: transcribeResult.transcriptionResult && transcribeResult.transcriptionResult.durationMs || null,
      semanticResult: transcribeResult.semanticResult || null,
      audioMetadata: src.audioMetadata || null,
      mediaArtifact: artifact || null,
      futurePipeline: transcribeResult.futurePipeline,
      diagnostic: transcribeResult.diagnostic || null
    };
  }

  return {
    type: 'audio_transcription_failed',
    transcriptionMode,
    transcriptText: '',
    transcript: null,
    transcriptionConfidence: transcribeResult.transcriptionConfidence,
    transcriptionDurationMs: transcribeResult.transcriptionResult && transcribeResult.transcriptionResult.durationMs || null,
    refusalReason: transcribeResult.refusalReason || null,
    warnings: Array.isArray(transcribeResult.warnings) ? transcribeResult.warnings.slice() : [],
    semanticResult: null,
    audioMetadata: src.audioMetadata || null,
    mediaArtifact: artifact || null,
    futurePipeline: transcribeResult.futurePipeline,
    diagnostic: transcribeResult.diagnostic || null
  };
}

function requestedLiveMediaMode(opts) {
  return whatsappMedia.getMediaDownloadMode({ mediaDownloadMode: opts && opts.mediaDownloadMode }) === 'meta_live';
}

function requestedLivePhotoAnalysisMode(opts) {
  return analyzer.resolveImageAnalysisMode({
    foodPhotoAnalysisMode: opts && opts.foodPhotoAnalysisMode,
    imageAnalysisMode: opts && opts.imageAnalysisMode
  }) === 'live';
}

function isExplicitLivePhotoMode(opts) {
  return requestedLiveMediaMode(opts) && requestedLivePhotoAnalysisMode(opts);
}

function buildAnalyzerInput(input, mediaDownload) {
  const src = input && typeof input === 'object' ? input : {};
  const download = mediaDownload && typeof mediaDownload === 'object' ? mediaDownload : {};
  return {
    messageType: 'image',
    caption: src.caption || null,
    mediaRef: src.mediaRef || null,
    mediaId: src.mediaRef && src.mediaRef.mediaId || null,
    sourceMessageId: src.sourceMessageId || (src.mediaRef && src.mediaRef.sourceMessageId) || null,
    photoAttemptId: src.photoAttemptId || null,
    provider: src.provider || 'whatsapp',
    providerUserId: src.providerUserId || null,
    mediaArtifact: sanitizeMediaArtifact(download.mediaArtifact)
  };
}

function buildPhotoCorrelation(input, artifact, estimate, overrides) {
  const src = input && typeof input === 'object' ? input : {};
  const mediaRef = src.mediaRef && typeof src.mediaRef === 'object' ? src.mediaRef : {};
  const mediaArtifact = artifact && typeof artifact === 'object' ? artifact : {};
  const estimateSrc = estimate && typeof estimate === 'object' ? estimate : {};
  const extra = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    sourceMessageId: extra.sourceMessageId || estimateSrc.sourceMessageId || src.sourceMessageId || mediaRef.sourceMessageId || mediaArtifact.sourceMessageId || null,
    mediaId: extra.mediaId || estimateSrc.mediaId || src.mediaId || mediaRef.mediaId || mediaArtifact.mediaId || null,
    mediaItemId: extra.mediaItemId || estimateSrc.mediaItemId || mediaArtifact.mediaItemId || null,
    photoAttemptId: extra.photoAttemptId || estimateSrc.photoAttemptId || src.photoAttemptId || mediaArtifact.photoAttemptId || null,
    pendingId: extra.pendingId || estimateSrc.pendingId || null
  };
}

function enforceLivePhotoStrictness(result, mediaDownload, opts) {
  if (!isExplicitLivePhotoMode(opts)) {
    return result;
  }

  if (!mediaDownload.ok || !mediaDownload.mediaArtifact) {
    return analyzer.safeFallbackResult(
      ['live_media_download_failed'].concat(mediaDownload.error ? [String(mediaDownload.error)] : []),
      'gemini_vision_live',
      {
        rejectionReason: mediaDownload.error || 'media_download_failed'
      }
    );
  }

  if (!result || result.mode !== 'gemini_vision_live') {
    return analyzer.safeFallbackResult(
      ['live_analysis_not_executed'],
      'gemini_vision_live',
      {
        rejectionReason: 'live_analysis_not_executed'
      }
    );
  }

  return result;
}

function finalizeImageEstimate(result, analyzerInput, mediaDownload, opts, metrics) {
  const timing = metrics && typeof metrics === 'object' ? metrics : {};
  const input = analyzerInput && typeof analyzerInput === 'object' ? analyzerInput : {};
  const normalized = analyzer.normalizePhotoAnalysisResult(
    enforceLivePhotoStrictness(result, mediaDownload, opts),
    {
      mode: result && result.mode || null,
      input: {
        caption: input.caption || null,
        mediaId: input.mediaId || null,
        sourceMessageId: input.sourceMessageId || null,
        photoAttemptId: input.photoAttemptId || null,
        mediaRef: input.mediaRef || null,
        mediaArtifact: mediaDownload && mediaDownload.mediaArtifact || null
      }
    }
  );
  const artifact = sanitizeMediaArtifact(mediaDownload && mediaDownload.mediaArtifact);
  const warnings = Array.isArray(normalized.warnings) ? normalized.warnings.slice() : [];
  if (mediaDownload && Array.isArray(mediaDownload.warnings)) {
    warnings.push(...mediaDownload.warnings.map(String));
  }
  if (mediaDownload && !mediaDownload.ok && mediaDownload.error) {
    warnings.push(String(mediaDownload.error));
  }

  const out = Object.assign({}, normalized, {
    analysisMode: normalized.mode || 'stub',
    captionUsed: input.caption || null,
    warnings: Array.from(new Set(warnings)),
    analysisVersion: analyzer.ANALYSIS_VERSION,
    estimateSource: normalized.mode === 'gemini_vision_live'
      ? 'gemini_food_photo_analyzer_live'
      : 'gemini_food_photo_analyzer',
    mediaDownloadMode: mediaDownload && mediaDownload.mode || 'disabled',
    mediaDownloadOk: !!(mediaDownload && mediaDownload.ok && mediaDownload.mediaArtifact),
    mediaDownloadError: mediaDownload && !mediaDownload.ok ? mediaDownload.error || null : null,
    qualityMode: normalized.qualityMode || result && result.qualityMode || null,
    modelStrategy: normalized.modelStrategy || result && result.modelStrategy || null,
    strategyModels: Array.isArray(result && result.strategyModels) ? result.strategyModels.slice() : [],
    requestAttempts: Array.isArray(result && result.requestAttempts)
      ? result.requestAttempts.map(item => JSON.parse(JSON.stringify(item)))
      : [],
    finalRequestMode: result && result.finalRequestMode || null,
    mediaDownloadDurationMs: Number.isFinite(timing.mediaDownloadDurationMs)
      ? Math.max(0, Math.round(timing.mediaDownloadDurationMs))
      : (mediaDownload && Number.isFinite(mediaDownload.durationMs) ? mediaDownload.durationMs : null),
    analyzerDurationMs: Number.isFinite(timing.analyzerDurationMs)
      ? Math.max(0, Math.round(timing.analyzerDurationMs))
      : (result && Number.isFinite(result.analyzerDurationMs)
        ? Math.max(0, Math.round(result.analyzerDurationMs))
        : (result && Number.isFinite(result.analysisDurationMs)
          ? Math.max(0, Math.round(result.analysisDurationMs))
          : null)),
    totalAnalysisDurationMs: Number.isFinite(timing.totalAnalysisDurationMs)
      ? Math.max(0, Math.round(timing.totalAnalysisDurationMs))
      : (result && Number.isFinite(result.totalAnalysisDurationMs)
        ? Math.max(0, Math.round(result.totalAnalysisDurationMs))
        : null)
  });
  out.analysisDurationMs = out.analyzerDurationMs;

  if (artifact) {
    out.mediaItemId = artifact.mediaItemId;
    out.mediaLocalPath = artifact.localPath;
    out.mediaExpiresAt = artifact.expiresAt;
    out.estimateSource = normalized.mode === 'gemini_vision_live'
      ? 'meta_live_media_pipeline'
      : 'mock_media_pipeline';
  } else {
    out.mediaItemId = null;
    out.mediaLocalPath = null;
    out.mediaExpiresAt = null;
  }

  const correlation = buildPhotoCorrelation({
    mediaRef: input.mediaRef || null,
    sourceMessageId: input.sourceMessageId || null,
    photoAttemptId: input.photoAttemptId || null,
    mediaId: input.mediaId || null
  }, artifact, out);
  out.sourceMessageId = correlation.sourceMessageId;
  out.mediaId = correlation.mediaId;
  out.photoAttemptId = correlation.photoAttemptId;
  out.correlation = correlation;

  return out;
}

function buildSafePhotoAnalysisMetadata(estimate) {
  const src = estimate && typeof estimate === 'object' ? estimate : {};
  return {
    photoType: src.photoType || null,
    foodDetected: src.foodDetected === true,
    mediaItemId: src.mediaItemId || null,
    photoAttemptId: src.photoAttemptId || null,
    pendingId: src.pendingId || null,
    qualityMode: src.qualityMode || null,
    modelStrategy: src.modelStrategy || null,
    finalRequestMode: src.finalRequestMode || null,
    strategyModels: Array.isArray(src.strategyModels)
      ? src.strategyModels.map(item => ({
        role: item && item.role || null,
        model: item && item.model || null
      }))
      : [],
    totalAnalysisDurationMs: Number.isFinite(src.totalAnalysisDurationMs) ? src.totalAnalysisDurationMs : null,
    mediaDownloadDurationMs: Number.isFinite(src.mediaDownloadDurationMs) ? src.mediaDownloadDurationMs : null,
    analyzerDurationMs: Number.isFinite(src.analyzerDurationMs) ? src.analyzerDurationMs : null,
    requestAttempts: Array.isArray(src.requestAttempts)
      ? src.requestAttempts.map(item => ({
        modelRole: item && item.modelRole || null,
        qualityMode: item && item.qualityMode || null,
        model: item && item.model || null,
        requestMode: item && item.requestMode || null,
        durationMs: Number.isFinite(item && item.durationMs) ? item.durationMs : null,
        ok: item && item.ok === true,
        accepted: item && item.accepted === true,
        fallbackReason: item && item.fallbackReason || null,
        warningCode: item && item.warningCode || null,
        httpStatus: Number.isInteger(item && item.httpStatus) ? item.httpStatus : null
      }))
      : []
  };
}

function buildSafeVoiceAnalysisMetadata(event) {
  const src = event && typeof event === 'object' ? event : {};
  const mediaDownload = src.mediaDownload && typeof src.mediaDownload === 'object' ? src.mediaDownload : {};
  const mediaArtifact = sanitizeMediaArtifact(src.mediaArtifact || mediaDownload.mediaArtifact || null);
  const result = src.result && typeof src.result === 'object' ? src.result : {};
  const diagnostic = result.diagnostic && typeof result.diagnostic === 'object'
    ? {
        httpStatus: Number.isInteger(result.diagnostic.httpStatus) ? result.diagnostic.httpStatus : null,
        googleStatus: result.diagnostic.googleStatus || null,
        googleMessage: result.diagnostic.googleMessage || null,
        model: result.diagnostic.model || null,
        requestMode: result.diagnostic.requestMode || null
      }
    : null;

  return {
    voiceTranscriptionMode: result.transcriptionMode || null,
    audioMediaDownloaded: !!(mediaDownload.ok && mediaArtifact),
    mediaItemId: mediaArtifact && mediaArtifact.mediaItemId || null,
    mimeType: mediaArtifact && mediaArtifact.mimeType
      || result.audioMetadata && result.audioMetadata.mimeType
      || src.mediaRef && src.mediaRef.mimeType
      || null,
    sizeBytes: mediaArtifact && Number.isFinite(mediaArtifact.sizeBytes) ? mediaArtifact.sizeBytes : null,
    mediaDownloadMode: mediaDownload.mode || null,
    mediaDownloadError: mediaDownload.ok ? null : mediaDownload.error || null,
    transcriptionDurationMs: Number.isFinite(result.transcriptionDurationMs) ? result.transcriptionDurationMs : null,
    model: result.diagnostic && result.diagnostic.model || null,
    failureReason: !result.transcriptText
      ? result.refusalReason || mediaDownload.error || null
      : null,
    diagnostic
  };
}

function looksLikeWaterOrNonCaloricDrink(estimate) {
  const e = estimate && typeof estimate === 'object' ? estimate : {};
  const fragments = Array.isArray(e.visibleItems)
    ? e.visibleItems.map(item => String(item && item.name || '').toLocaleLowerCase('tr-TR'))
    : [];
  if (e.mealName) fragments.push(String(e.mealName).toLocaleLowerCase('tr-TR'));
  const hasWaterItem = fragments.some(name => /(^|\b)(su|water|kalorisiz|şişe|sise|bottled water|water bottle)(\b|$)/.test(name));
  const zeroCalories = e.caloriesMin === 0 && e.caloriesMax === 0;
  return e.photoType === 'drink'
    && e.foodDetected !== true
    && (e.nonFoodReason === 'water_like_non_caloric_drink' || hasWaterItem || zeroCalories);
}

function buildPhotoAnalysisDecision(estimate) {
  const e = estimate && typeof estimate === 'object' ? estimate : {};
  if (looksLikeWaterOrNonCaloricDrink(e)) {
    return {
      ok: true,
      intent: 'photo_meal_non_food',
      createPending: false,
      responseText: responses.photoMealWaterDetected(e)
    };
  }

  if (e.photoType === 'non_food' || e.photoType === 'package_label' || (e.photoType === 'drink' && e.foodDetected !== true)) {
    return {
      ok: true,
      intent: 'photo_meal_non_food',
      createPending: false,
      responseText: responses.photoMealNoFoodDetected(e)
    };
  }

  if (e.ok === true && e.foodDetected === true && e.requiresConfirmation === true) {
    if (!nutrition.hasReliablePositiveCalorieEstimate(e)) {
      return {
        ok: true,
        intent: 'photo_meal_analysis_failed',
        createPending: false,
        responseText: responses.mealEstimateClarification()
      };
    }
    return {
      ok: true,
      intent: 'photo_meal_estimate_pending',
      createPending: true,
      responseText: responses.photoMealPending(e)
    };
  }

  return {
    ok: true,
    intent: 'photo_meal_analysis_failed',
    createPending: false,
    responseText: responses.photoMealAnalysisUnavailable(e)
  };
}

function createImageMealEstimateStub(input, opts, mediaDownloadResult) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const startedAt = Date.now();
  const mediaDownload = mediaDownloadResult || tryMediaDownload(input, o);
  const analyzerInput = buildAnalyzerInput(input, mediaDownload);
  const analyzerStartedAt = Date.now();
  const result = analyzer.analyzeFoodPhoto(analyzerInput, {
    imageAnalysisMode: o.foodPhotoAnalysisMode || o.imageAnalysisMode || null,
    foodPhotoAnalysisMode: o.foodPhotoAnalysisMode || null,
    visionClient: o.visionClient || null,
    rootDir: o.rootDir,
    allowLiveNetwork: o.allowLiveNetwork,
    foodPhotoModel: o.foodPhotoModel || null,
    foodPhotoFastModel: o.foodPhotoFastModel || null,
    foodPhotoProModel: o.foodPhotoProModel || null,
    foodPhotoQualityMode: o.foodPhotoQualityMode || null,
    foodPhotoTimeoutMs: o.foodPhotoTimeoutMs || null,
    timeoutMs: o.timeoutMs || o.foodPhotoTimeoutMs || null
  });
  return finalizeImageEstimate(result, analyzerInput, mediaDownload, o, {
    mediaDownloadDurationMs: mediaDownload && mediaDownload.durationMs,
    analyzerDurationMs: Math.max(0, Date.now() - analyzerStartedAt),
    totalAnalysisDurationMs: Math.max(0, Date.now() - startedAt)
  });
}

async function createImageMealEstimateAsync(input, opts, mediaDownloadResult) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const startedAt = Date.now();
  const mediaDownload = mediaDownloadResult || await tryMediaDownloadAsync(input, o);
  const analyzerInput = buildAnalyzerInput(input, mediaDownload);
  const analyzerStartedAt = Date.now();
  const result = await analyzer.analyzeFoodPhotoAsync(analyzerInput, {
    imageAnalysisMode: o.foodPhotoAnalysisMode || o.imageAnalysisMode || null,
    foodPhotoAnalysisMode: o.foodPhotoAnalysisMode || null,
    visionClient: o.visionClient || null,
    rootDir: o.rootDir,
    fetch: o.visionFetchImpl || o.fetchImpl,
    allowLiveNetwork: o.allowLiveNetwork,
    foodPhotoModel: o.foodPhotoModel || null,
    foodPhotoFastModel: o.foodPhotoFastModel || null,
    foodPhotoProModel: o.foodPhotoProModel || null,
    foodPhotoQualityMode: o.foodPhotoQualityMode || null,
    foodPhotoTimeoutMs: o.foodPhotoTimeoutMs || null,
    timeoutMs: o.timeoutMs || o.foodPhotoTimeoutMs || null
  });
  return finalizeImageEstimate(result, analyzerInput, mediaDownload, o, {
    mediaDownloadDurationMs: mediaDownload && mediaDownload.durationMs,
    analyzerDurationMs: result && Number.isFinite(result.analyzerDurationMs)
      ? result.analyzerDurationMs
      : Math.max(0, Date.now() - analyzerStartedAt),
    totalAnalysisDurationMs: Math.max(0, Date.now() - startedAt)
  });
}

function createMediaIntakeEvent(input, options) {
  const normalized = normalizeMediaInput(input);
  const opts = options && typeof options === 'object' ? options : {};
  const mediaDownload = (normalized.messageType === 'image' || normalized.messageType === 'audio')
    ? tryMediaDownload(input, opts)
    : sanitizeMediaDownloadResult(null);

  if (normalized.messageType === 'image') {
    normalized.result = createImageMealEstimateStub(input, opts, mediaDownload);
    normalized.analysisMode = normalized.result && normalized.result.analysisMode || 'stub';
  } else if (normalized.messageType === 'audio') {
    normalized.result = createAudioStubResult(input, mediaDownload.mediaArtifact, Object.assign({}, opts, {
      mediaDownload
    }));
  }

  normalized.mediaDownload = mediaDownload;
  if (mediaDownload.mediaArtifact) normalized.mediaArtifact = mediaDownload.mediaArtifact;
  return normalized;
}

async function createMediaIntakeEventAsync(input, options) {
  const normalized = normalizeMediaInput(input);
  const opts = options && typeof options === 'object' ? options : {};
  const mediaDownload = (normalized.messageType === 'image' || normalized.messageType === 'audio')
    ? await tryMediaDownloadAsync(input, opts)
    : sanitizeMediaDownloadResult(null);

  if (normalized.messageType === 'image') {
    normalized.result = await createImageMealEstimateAsync(input, opts, mediaDownload);
    normalized.analysisMode = normalized.result && normalized.result.analysisMode || 'stub';
  } else if (normalized.messageType === 'audio') {
    normalized.result = await createAudioTranscriptionResultAsync(input, mediaDownload.mediaArtifact, Object.assign({}, opts, {
      mediaDownload
    }));
  }

  normalized.mediaDownload = mediaDownload;
  if (mediaDownload.mediaArtifact) normalized.mediaArtifact = mediaDownload.mediaArtifact;
  return normalized;
}

function buildPhotoMealConfirmationText(estimate) {
  return responses.photoMealPending(estimate);
}

function buildMediaInputResponse(event, messageType) {
  if (messageType === 'audio') {
    const audioResult = event.result || {};
    if (audioResult.type === 'audio_transcription' && audioResult.transcript) {
      return {
        ok: true,
        intent: 'audio_transcription',
        mediaIntakeEvent: event,
        transcriptText: audioResult.transcriptText || audioResult.transcript,
        transcript: audioResult.transcript,
        transcriptionMode: audioResult.transcriptionMode,
        transcriptionConfidence: audioResult.transcriptionConfidence,
        semanticResult: audioResult.semanticResult,
        responseText: 'Sesli mesaj alındı ve deşifre edildi.',
        futurePipeline: audioResult.futurePipeline || []
      };
    }
    if (audioResult.type === 'audio_transcription_failed') {
      return {
        ok: false,
        intent: 'voice_transcription_failed',
        mediaIntakeEvent: event,
        transcriptText: '',
        transcript: null,
        transcriptionMode: audioResult.transcriptionMode || null,
        transcriptionConfidence: audioResult.transcriptionConfidence || null,
        refusalReason: audioResult.refusalReason || null,
        failureReason: event.mediaDownload && !event.mediaDownload.ok
          ? event.mediaDownload.error || audioResult.refusalReason || null
          : audioResult.refusalReason || null,
        warnings: Array.isArray(audioResult.warnings) ? audioResult.warnings.slice() : [],
        diagnostic: audioResult.diagnostic || null,
        responseText: responses.voiceTranscriptionUnavailable(audioResult.refusalReason),
        futurePipeline: audioResult.futurePipeline || []
      };
    }
    return {
      ok: true,
      intent: 'audio_stub',
      mediaIntakeEvent: event,
      responseText: 'Sesli mesaj desteği hazır ama bu aşamada aktif değil. Şimdilik yazılı mesaj gönderebilirsin.',
      futurePipeline: event.result && event.result.futurePipeline || []
    };
  }

  if (messageType === 'image') {
    const estimate = event.result;
    const decision = buildPhotoAnalysisDecision(estimate);
    return {
      ok: decision.ok,
      intent: decision.intent,
      mediaIntakeEvent: event,
      estimate,
      responseText: decision.responseText
    };
  }

  return {
    ok: false,
    intent: 'unsupported_media_type',
    mediaIntakeEvent: event,
    responseText: 'Bu medya türü şu an desteklenmiyor. Şimdilik yazı mesajı gönderebilirsin.'
  };
}

function handleMediaInput(input, options) {
  const src = input && typeof input === 'object' ? input : {};
  return buildMediaInputResponse(createMediaIntakeEvent(src, options), src.messageType);
}

async function handleMediaInputAsync(input, options) {
  const src = input && typeof input === 'object' ? input : {};
  return buildMediaInputResponse(await createMediaIntakeEventAsync(src, options), src.messageType);
}

module.exports = {
  normalizeMediaInput,
  createMediaIntakeEvent,
  createMediaIntakeEventAsync,
  createAudioStubResult,
  createAudioTranscriptionResultAsync,
  createImageMealEstimateStub,
  createImageMealEstimateAsync,
  buildPhotoMealConfirmationText,
  buildPhotoAnalysisDecision,
  handleMediaInput,
  handleMediaInputAsync,
  tryMediaDownload,
  tryMediaDownloadAsync,
  sanitizeMediaArtifact,
  sanitizeMediaDownloadResult,
  buildSafePhotoAnalysisMetadata,
  buildSafeVoiceAnalysisMetadata,
  requestedLiveMediaMode,
  requestedLivePhotoAnalysisMode,
  isExplicitLivePhotoMode
};
