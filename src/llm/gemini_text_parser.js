'use strict';

const fs = require('fs');
const path = require('path');
const profileSemantic = require('../core/profile_semantic_intake');

const ALLOWED_INTENTS = [
  'meal_log',
  'weight_log',
  'activity_log',
  'sleep_start',
  'sleep_end',
  'report',
  'weekly_report',
  'recommendation',
  'recovery',
  'onboarding_help',
  'optout',
  'invite_code',
  'fallback',
  'photo_meal_estimate',
  'voice_transcript',
  'confirm_pending',
  'cancel_pending',
  'profile_update',
  'profile_summary',
  'profile_setup'
];

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 25000;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function parseNum(value) {
  return Number(String(value).replace(',', '.'));
}

function pickInputText(input) {
  if (typeof input === 'string') return normalizeText(input);
  const src = input && typeof input === 'object' ? input : {};
  return normalizeText(src.transcribedText || src.imageAnalysisText || src.rawText || src.text || '');
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function loadModelPolicy() {
  const fp = path.resolve(__dirname, '..', '..', 'config', 'model_policy.json');
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch (err) {
    return {};
  }
}

function resolveModel(options) {
  const opts = options || {};
  const policy = loadModelPolicy();
  return normalizeText(opts.model)
    || normalizeText(process.env.VERA_GEMINI_MODEL)
    || normalizeText(policy.default_llm)
    || DEFAULT_MODEL;
}

function resolveTimeoutMs(options) {
  const opts = options || {};
  const raw = opts.timeoutMs == null ? process.env.VERA_GEMINI_TIMEOUT_MS : opts.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 60000);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function liveGeminiEnabled(options) {
  const opts = options || {};
  if (opts.live === true) return true;
  if (normalizeText(opts.mode) === 'live' || normalizeText(opts.semanticMode) === 'live-gemini') return true;
  return process.env.VERA_LLM_MODE === 'live' || process.env.VERA_GEMINI_ENABLED === 'true';
}

function mockGeminiEnabled(options) {
  const opts = options || {};
  return opts.mock === true
    || normalizeText(opts.mode) === 'mock'
    || normalizeText(opts.semanticMode) === 'mock-gemini'
    || process.env.VERA_LLM_MODE === 'mock';
}

function buildGeminiResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'mode', 'intents', 'needsClarification', 'clarificationQuestion', 'warnings'],
    properties: {
      ok: { type: 'boolean' },
      mode: { type: 'string', enum: ['future_gemini'] },
      intents: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['intent', 'confidence', 'entities', 'needsClarification', 'clarificationQuestion'],
          properties: {
            intent: { type: 'string', enum: ALLOWED_INTENTS },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            entities: { type: 'object' },
            needsClarification: { type: 'boolean' },
            clarificationQuestion: { anyOf: [{ type: 'string' }, { type: 'null' }] }
          }
        }
      },
      needsClarification: { type: 'boolean' },
      clarificationQuestion: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      warnings: { type: 'array', items: { type: 'string' } }
    }
  };
}

function buildGeminiTextParserPrompt(input) {
  const text = pickInputText(input);
  return [
    'You are VERA semantic parser.',
    'Return JSON only. Do not include markdown.',
    'Use Turkish understanding, but output JSON keys in English ASCII.',
    'Do not give diet advice.',
    'Do not claim to save anything.',
    'Do not write the user-facing final response.',
    'Only classify intent and extract entities.',
    'If uncertain, set needsClarification true and provide a short clarificationQuestion.',
    'Do not invent exact calories.',
    'Meal details may be approximate; mark uncertainty in entities when uncertain.',
    'Allowed intents: ' + ALLOWED_INTENTS.join(', ') + '.',
    'Return this shape exactly: {"ok":true,"mode":"future_gemini","intents":[{"intent":"fallback","confidence":0,"entities":{},"needsClarification":false,"clarificationQuestion":null}],"needsClarification":false,"clarificationQuestion":null,"warnings":[]}.',
    'Examples:',
    'Input: bugün tartıda 92.4 gördüm',
    'Output intent: weight_log, entities.weightKg: 92.4',
    'Input: sabah iki yumurta bir dilim ekmek yedim',
    'Output intent: meal_log, entities.mealText and entities.mealType: breakfast',
    'Input: akşam ne yesem',
    'Output intent: recommendation',
    'Input: bugün çok kaçırdım',
    'Output intent: recovery',
    'Input: rapor verir misin',
    'Output intent: report',
    'Input: uyandım',
    'Output intent: sleep_end',
    'Input: kurulum yapalım',
    'Output intent: profile_setup',
    'Input: profilimi göster',
    'Output intent: profile_summary',
    'Input: 1.78 boyundayım, 80’e düşmek istiyorum',
    'Output intent: profile_update, entities.fields.heightCm: 178, entities.fields.goalWeightKg: 80',
    'User input:',
    text
  ].join('\n');
}

function safeGeminiFallback(warnings) {
  return {
    ok: false,
    mode: 'future_gemini',
    intents: [
      {
        intent: 'fallback',
        confidence: 0,
        entities: {},
        needsClarification: false,
        clarificationQuestion: null
      }
    ],
    needsClarification: false,
    clarificationQuestion: null,
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  };
}

function normalizeIntent(intent) {
  return {
    intent: normalizeText(intent.intent),
    confidence: intent.confidence,
    entities: intent.entities,
    needsClarification: intent.needsClarification,
    clarificationQuestion: intent.clarificationQuestion == null ? null : String(intent.clarificationQuestion)
  };
}

function validateGeminiSemanticResult(result) {
  const errors = [];
  if (!isPlainObject(result)) {
    errors.push('result must be object');
    return { ok: false, errors, result: safeGeminiFallback(errors) };
  }

  if (typeof result.ok !== 'boolean') errors.push('ok must be boolean');
  if (normalizeText(result.mode) !== 'future_gemini') errors.push('mode must be future_gemini');
  if (!Array.isArray(result.intents)) errors.push('intents must be array');
  if (typeof result.needsClarification !== 'boolean') errors.push('needsClarification must be boolean');
  if (result.clarificationQuestion !== null && typeof result.clarificationQuestion !== 'string') {
    errors.push('clarificationQuestion must be string or null');
  }
  if (!Array.isArray(result.warnings)) errors.push('warnings must be array');

  const intents = Array.isArray(result.intents) ? result.intents : [];
  if (!intents.length) errors.push('intents must not be empty');
  for (const item of intents) {
    if (!isPlainObject(item)) {
      errors.push('intent entries must be objects');
      continue;
    }
    if (ALLOWED_INTENTS.indexOf(item.intent) === -1) {
      errors.push(`unsupported intent: ${item.intent}`);
    }
    if (typeof item.confidence !== 'number' || item.confidence < 0 || item.confidence > 1) {
      errors.push(`invalid confidence for intent: ${item.intent}`);
    }
    if (!isPlainObject(item.entities)) {
      errors.push(`entities must be object for intent: ${item.intent}`);
    }
    if (typeof item.needsClarification !== 'boolean') {
      errors.push(`needsClarification must be boolean for intent: ${item.intent}`);
    }
    if (item.clarificationQuestion !== null && typeof item.clarificationQuestion !== 'string') {
      errors.push(`clarificationQuestion must be string or null for intent: ${item.intent}`);
    }
  }

  if (errors.length) {
    return { ok: false, errors, result: safeGeminiFallback(errors) };
  }

  return {
    ok: true,
    errors: [],
    result: {
      ok: result.ok,
      mode: 'future_gemini',
      intents: intents.map(normalizeIntent),
      needsClarification: result.needsClarification,
      clarificationQuestion: result.clarificationQuestion == null ? null : String(result.clarificationQuestion),
      warnings: result.warnings.map(String)
    }
  };
}

function extractTextFromApiShape(rawResponse) {
  if (typeof rawResponse === 'string') return rawResponse;
  if (!isPlainObject(rawResponse)) throw new Error('gemini response must be object or string');
  if (typeof rawResponse.output_text === 'string') return rawResponse.output_text;
  if (typeof rawResponse.text === 'string') return rawResponse.text;

  const candidate = rawResponse.candidates && rawResponse.candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : null;
  if (parts) {
    const joined = parts
      .map(part => typeof part.text === 'string' ? part.text : '')
      .filter(Boolean)
      .join('');
    if (joined) return joined;
  }

  throw new Error('gemini response text not found');
}

function stripJsonFence(text) {
  const trimmed = normalizeText(text);
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function parseGeminiStructuredResponse(rawResponse) {
  if (isPlainObject(rawResponse) && Object.prototype.hasOwnProperty.call(rawResponse, 'intents')) {
    return JSON.parse(JSON.stringify(rawResponse));
  }
  const text = stripJsonFence(extractTextFromApiShape(rawResponse));
  return JSON.parse(text);
}

function buildApiRequestBody(prompt, schema) {
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: schema || buildGeminiResponseSchema()
    }
  };
}

async function callClient(client, input, options) {
  if (typeof client === 'function') return client(input, options);
  if (client && typeof client.parseText === 'function') return client.parseText(input, options);
  if (client && typeof client.generateContent === 'function') {
    const prompt = buildGeminiTextParserPrompt(input);
    return client.generateContent({
      model: resolveModel(options),
      prompt,
      schema: buildGeminiResponseSchema(),
      input
    });
  }
  throw new Error('gemini mock client is invalid');
}

async function callLiveGemini(input, options) {
  const apiKey = getApiKey();
  if (!apiKey) return safeGeminiFallback(['gemini_api_key_missing']);

  const fetchImpl = options && options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return safeGeminiFallback(['fetch_unavailable']);

  const model = resolveModel(options);
  const timeoutMs = resolveTimeoutMs(options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const prompt = buildGeminiTextParserPrompt(input);
  const body = buildApiRequestBody(prompt, buildGeminiResponseSchema());
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`gemini_http_${response.status}`);
    }
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function parseTextWithGemini(input, options) {
  const opts = options || {};
  const client = opts.client || null;
  if (!client && !mockGeminiEnabled(opts) && !liveGeminiEnabled(opts)) {
    return safeGeminiFallback(['gemini_disabled']);
  }

  try {
    const effectiveClient = client || (mockGeminiEnabled(opts) ? createMockGeminiClient() : null);
    const raw = effectiveClient
      ? await callClient(effectiveClient, input, opts)
      : await callLiveGemini(input, opts);
    if (raw && raw.ok === false && Array.isArray(raw.warnings)) return raw;
    const parsed = parseGeminiStructuredResponse(raw);
    const validation = validateGeminiSemanticResult(parsed);
    return validation.ok ? validation.result : validation.result;
  } catch (err) {
    return safeGeminiFallback(['gemini_error']);
  }
}

function parseTextWithGeminiSync(input, options) {
  const opts = options || {};
  const client = opts.client || (mockGeminiEnabled(opts) ? createMockGeminiClient() : null);
  if (!client) return safeGeminiFallback(['gemini_unavailable']);

  try {
    let raw;
    if (typeof client === 'function') raw = client(input, opts);
    else if (client && typeof client.parseText === 'function') raw = client.parseText(input, opts);
    else if (client && typeof client.generateContent === 'function') {
      raw = client.generateContent({
        model: resolveModel(opts),
        prompt: buildGeminiTextParserPrompt(input),
        schema: buildGeminiResponseSchema(),
        input
      });
    } else {
      return safeGeminiFallback(['gemini_mock_client_invalid']);
    }
    if (raw && typeof raw.then === 'function') return safeGeminiFallback(['gemini_async_client_not_supported']);
    if (raw && raw.ok === false && Array.isArray(raw.warnings)) return raw;
    const parsed = parseGeminiStructuredResponse(raw);
    const validation = validateGeminiSemanticResult(parsed);
    return validation.ok ? validation.result : validation.result;
  } catch (err) {
    return safeGeminiFallback(['gemini_error']);
  }
}

function makeResult(intent, confidence, entities, extra) {
  const fields = extra || {};
  return {
    ok: true,
    mode: 'future_gemini',
    intents: [
      {
        intent,
        confidence,
        entities: entities || {},
        needsClarification: !!fields.needsClarification,
        clarificationQuestion: fields.clarificationQuestion == null ? null : String(fields.clarificationQuestion)
      }
    ],
    needsClarification: !!fields.needsClarification,
    clarificationQuestion: fields.clarificationQuestion == null ? null : String(fields.clarificationQuestion),
    warnings: Array.isArray(fields.warnings) ? fields.warnings.map(String) : []
  };
}

// MOCK_BOUNDARY: inferMockResult is a compatibility/test/local fallback shim.
// It is not production semantic truth. Do not expand these branches to solve
// real user-understanding bugs; new understanding belongs in the central
// semantic owner schema.
function inferMockResult(text) {
  const raw = pickInputText(text);
  const t = fold(raw);
  let m;
  if (/(kurulum yapalım|kurulum yapalim|başlangıç bilgileri|baslangic bilgileri)/.test(t)) {
    return makeResult('profile_setup', 0.97, {});
  }
  if (/(profilim|profilimi göster|profilimi goster|profil özeti|profil ozeti)/.test(t)) {
    return makeResult('profile_summary', 0.97, {});
  }
  if ((m = t.match(/(?:tarti|tartı|kilo|kilom)\D{0,16}(\d{2,3}(?:[.,]\d{1,2})?)\b/))) {
    return makeResult('weight_log', 0.93, { weightKg: parseNum(m[1]) });
  }
  if ((m = t.match(/(?:^|\s)(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:gordum|gördüm|ciktim|çıktım|çiktim|cıktım)\b/))) {
    return makeResult('weight_log', 0.9, { weightKg: parseNum(m[1]) });
  }
  if (/uyandim|uyandım/.test(t)) return makeResult('sleep_end', 0.94, {});
  if (/uyudum|uyuyorum/.test(t)) return makeResult('sleep_start', 0.94, {});
  if (/(rapor\s+ver|^rapor$|rapor\s+ist)/.test(t)) return makeResult('report', 0.88, {});
  if (/(haftalik|haftalık)\s+rapor/.test(t)) return makeResult('weekly_report', 0.9, {});
  if (/(aksam|akşam|ogle|öğle|sabah)\s+ne\s+yesem|ne\s+yemeliyim/.test(t)) {
    return makeResult('recommendation', 0.86, {});
  }
  if (/(cok\s+kacirdim|çok\s+kaçırdım|kacamak|kaçamak|diyeti\s+bozdum)/.test(t)) {
    return makeResult('recovery', 0.86, {});
  }
  const profileResult = profileSemantic.parseProfileSemanticInput({ rawText: raw }, { profileSemanticMode: 'mock' });
  if (profileResult.intent === 'profile_update') {
    return makeResult('profile_update', profileResult.confidence, {
      fields: profileResult.fields
    }, {
      needsClarification: !!profileResult.clarifyingQuestion,
      clarificationQuestion: profileResult.clarifyingQuestion
    });
  }
  if (/(yedim|ictim|içtim|kahvalt|sabah|ogle|öğle|aksam|akşam)/.test(t)) {
    const mealType = /(kahvalt|sabah)/.test(t) ? 'breakfast'
      : /(ogle|öğle)/.test(t) ? 'lunch'
        : /(aksam|akşam)/.test(t) ? 'dinner'
          : null;
    return makeResult('meal_log', 0.82, {
      mealText: raw,
      mealType,
      approximate: true
    });
  }
  return makeResult('fallback', 0.05, {});
}

// MOCK_BOUNDARY: createMockGeminiClient preserves compatibility/test behavior
// only. It must stay narrow and must not become production semantic truth.
function createMockGeminiClient() {
  return {
    generateContent(request) {
      const result = inferMockResult(request && request.input || '');
      return {
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(result) }]
            }
          }
        ]
      };
    },
    parseText(input) {
      const result = inferMockResult(input);
      return {
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(result) }]
            }
          }
        ]
      };
    }
  };
}

module.exports = {
  ALLOWED_INTENTS,
  DEFAULT_MODEL,
  buildGeminiTextParserPrompt,
  buildGeminiResponseSchema,
  parseGeminiStructuredResponse,
  validateGeminiSemanticResult,
  parseTextWithGemini,
  parseTextWithGeminiSync,
  createMockGeminiClient,
  safeGeminiFallback,
  resolveModel,
  liveGeminiEnabled,
  mockGeminiEnabled
};
