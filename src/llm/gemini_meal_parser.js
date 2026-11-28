'use strict';

const mockMealParser = require('./mock_meal_parser');
const nutrition = require('../modules/nutrition');

const SUPPORTED_MEAL_INTENTS = [
  'meal_log',
  'nutrition_question',
  'no_food',
  'meal_confirm',
  'meal_cancel',
  'meal_delete',
  'meal_correction',
  'fallback'
];

// LLM is not granted authority to produce meal_delete — destructive actions must come from
// the deterministic lifecycle path only (detectMealLifecycleIntent with targetHint set).
const LLM_SAFE_MEAL_INTENTS = SUPPORTED_MEAL_INTENTS.filter(i => i !== 'meal_delete');

const SUPPORTED_MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', null];
const SUPPORTED_UNCERTAINTY = ['low', 'medium', 'high'];
const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set(['additionalProperties']);

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 60000;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pickInputText(input) {
  if (typeof input === 'string') return normalizeText(input);
  const src = input && typeof input === 'object' ? input : {};
  return normalizeText(src.transcribedText || src.rawText || src.text || '');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function resolveModel(options) {
  const opts = options || {};
  return normalizeText(opts.model)
    || normalizeText(process.env.VERA_GEMINI_MODEL)
    || DEFAULT_MODEL;
}

function resolveTimeoutMs(options) {
  const opts = options || {};
  const raw = opts.timeoutMs == null ? process.env.VERA_GEMINI_MEAL_TIMEOUT_MS : opts.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 60000);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function buildMealGeminiResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'intent',
      'confidence',
      'mealType',
      'rawText',
      'mealName',
      'summary',
      'items',
      'totalKcal',
      'totalProteinG',
      'totalCarbsG',
      'totalFatG',
      'uncertainty',
      'requiresConfirmation',
      'needsClarification',
      'clarificationQuestion',
      'warnings'
    ],
    properties: {
      intent: { type: 'string', enum: LLM_SAFE_MEAL_INTENTS },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      mealType: { type: 'string', nullable: true },
      rawText: { type: 'string' },
      mealName: { type: 'string', nullable: true },
      summary: { type: 'string', nullable: true },
      subject: { type: 'string', nullable: true },
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'name',
            'quantity',
            'unit',
            'estimatedCaloriesKcal',
            'estimatedProteinG',
            'estimatedCarbsG',
            'estimatedFatG',
            'uncertainty'
          ],
          properties: {
            name: { type: 'string' },
            quantity: { type: 'number', nullable: true },
            unit: { type: 'string', nullable: true },
            estimatedCaloriesKcal: { type: 'number', nullable: true },
            estimatedProteinG: { type: 'number', nullable: true },
            estimatedCarbsG: { type: 'number', nullable: true },
            estimatedFatG: { type: 'number', nullable: true },
            uncertainty: { type: 'string', enum: SUPPORTED_UNCERTAINTY }
          }
        }
      },
      totalKcal: { type: 'number', nullable: true },
      totalProteinG: { type: 'number', nullable: true },
      totalCarbsG: { type: 'number', nullable: true },
      totalFatG: { type: 'number', nullable: true },
      uncertainty: { type: 'string', enum: SUPPORTED_UNCERTAINTY },
      requiresConfirmation: { type: 'boolean' },
      needsClarification: { type: 'boolean' },
      clarificationQuestion: { type: 'string', nullable: true },
      warnings: { type: 'array', items: { type: 'string' } },
      targetHint: { type: 'string', nullable: true },
      correction: {
        type: 'object',
        nullable: true,
        additionalProperties: true
      }
    }
  };
}

function buildMealGeminiPrompt(input) {
  const text = pickInputText(input);
  return [
    'You are VERA meal semantic parser.',
    'Return JSON only. Do not include markdown.',
    'Understand natural Turkish meal text.',
    'Never claim to save data.',
    'Never write files.',
    'Extract structured meal information only.',
    'Allowed intents: meal_log, nutrition_question, no_food, meal_confirm, meal_cancel, meal_correction, fallback.',
    'For nutrition questions, do not convert the message into a meal log.',
    'For vague portions, set needsClarification true and ask a short Turkish clarification question.',
    'Do not invent exact calories when the portion is vague.',
    'Use mealType only when clear: breakfast, lunch, dinner, snack.',
    'Use uncertainty: low, medium, high.',
    'Return this exact top-level shape with English ASCII keys.',
    'User input:',
    text
  ].join('\n');
}

function sanitizeSchemaForGeminiApi(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeSchemaForGeminiApi);
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const sanitized = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
    sanitized[key] = sanitizeSchemaForGeminiApi(nestedValue);
  }
  return sanitized;
}

function safeMealFallback(rawText, warnings) {
  return {
    intent: 'fallback',
    confidence: 0,
    mealType: null,
    rawText: normalizeText(rawText),
    mealName: null,
    summary: null,
    subject: null,
    items: [],
    totalKcal: null,
    totalProteinG: null,
    totalCarbsG: null,
    totalFatG: null,
    uncertainty: 'high',
    requiresConfirmation: false,
    needsClarification: false,
    clarificationQuestion: null,
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  };
}

function inferDefaultNeedsClarification(result) {
  const intent = normalizeText(result && result.intent);
  if (typeof (result && result.needsClarification) === 'boolean') return result.needsClarification;
  if (normalizeText(result && result.clarificationQuestion)) return true;
  if (intent === 'meal_log') return false;
  if (intent === 'fallback') return false;
  if (intent === 'nutrition_question' || intent === 'no_food') return false;
  if (intent === 'meal_confirm' || intent === 'meal_cancel' || intent === 'meal_delete' || intent === 'meal_correction') {
    return false;
  }
  return false;
}

function normalizeRepairableMealResult(result, input) {
  if (!isPlainObject(result)) return result;

  const normalized = cloneJson(result);
  const repairWarnings = [];
  const inputText = pickInputText(input);

  if (!Array.isArray(normalized.items)) {
    normalized.items = [];
    repairWarnings.push('items_defaulted_empty');
  }

  if (!Array.isArray(normalized.warnings)) {
    normalized.warnings = [];
    repairWarnings.push('warnings_defaulted_empty');
  } else {
    normalized.warnings = normalized.warnings.map(String);
  }

  if (typeof normalized.requiresConfirmation !== 'boolean') {
    normalized.requiresConfirmation = false;
    repairWarnings.push('requiresConfirmation_defaulted_false');
  }

  if (typeof normalized.needsClarification !== 'boolean') {
    normalized.needsClarification = inferDefaultNeedsClarification(normalized);
    repairWarnings.push(`needsClarification_defaulted_${normalized.needsClarification ? 'true' : 'false'}`);
  }

  if (!normalizeText(normalized.rawText) && inputText) {
    normalized.rawText = inputText;
  }

  if (repairWarnings.length) {
    normalized.warnings = normalized.warnings.concat(repairWarnings);
  }

  return normalized;
}

function validateItem(item, index, errors) {
  if (!isPlainObject(item)) {
    errors.push(`item_${index}_must_be_object`);
    return null;
  }
  const uncertainty = normalizeText(item.uncertainty) || 'high';
  if (SUPPORTED_UNCERTAINTY.indexOf(uncertainty) === -1) {
    errors.push(`item_${index}_invalid_uncertainty`);
  }
  return {
    name: normalizeText(item.name),
    quantity: item.quantity == null ? null : Number(item.quantity),
    unit: item.unit == null ? null : normalizeText(item.unit),
    estimatedCaloriesKcal: item.estimatedCaloriesKcal == null ? null : Number(item.estimatedCaloriesKcal),
    estimatedProteinG: item.estimatedProteinG == null ? null : Number(item.estimatedProteinG),
    estimatedCarbsG: item.estimatedCarbsG == null ? null : Number(item.estimatedCarbsG),
    estimatedFatG: item.estimatedFatG == null ? null : Number(item.estimatedFatG),
    uncertainty
  };
}

function validateMealGeminiResult(result) {
  const errors = [];
  if (!isPlainObject(result)) {
    return { ok: false, errors: ['result_must_be_object'], result: safeMealFallback('', ['result_must_be_object']) };
  }

  const intent = normalizeText(result.intent);
  if (intent === 'meal_delete') errors.push('meal_delete_not_allowed_from_llm');
  else if (LLM_SAFE_MEAL_INTENTS.indexOf(intent) === -1) errors.push('unsupported_intent');

  const confidence = Number(result.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) errors.push('invalid_confidence');

  const mealType = result.mealType == null ? null : normalizeText(result.mealType);
  if (SUPPORTED_MEAL_TYPES.indexOf(mealType) === -1) errors.push('invalid_meal_type');

  const uncertainty = normalizeText(result.uncertainty) || 'high';
  if (SUPPORTED_UNCERTAINTY.indexOf(uncertainty) === -1) errors.push('invalid_uncertainty');

  if (!Array.isArray(result.items)) errors.push('items_must_be_array');
  if (typeof result.requiresConfirmation !== 'boolean') errors.push('requiresConfirmation_must_be_boolean');
  if (typeof result.needsClarification !== 'boolean') errors.push('needsClarification_must_be_boolean');
  if (result.clarificationQuestion !== null && result.clarificationQuestion !== undefined && typeof result.clarificationQuestion !== 'string') {
    errors.push('clarificationQuestion_must_be_string_or_null');
  }
  if (!Array.isArray(result.warnings)) errors.push('warnings_must_be_array');

  const items = [];
  if (Array.isArray(result.items)) {
    for (let i = 0; i < result.items.length; i++) {
      const normalizedItem = validateItem(result.items[i], i, errors);
      if (normalizedItem) items.push(normalizedItem);
    }
  }

  const normalized = {
    intent: intent || 'fallback',
    confidence: Number.isFinite(confidence) ? confidence : 0,
    mealType,
    rawText: normalizeText(result.rawText),
    mealName: result.mealName == null ? null : normalizeText(result.mealName),
    summary: result.summary == null ? null : normalizeText(result.summary),
    subject: result.subject == null ? null : normalizeText(result.subject),
    items,
    totalKcal: result.totalKcal == null ? null : Number(result.totalKcal),
    totalProteinG: result.totalProteinG == null ? null : Number(result.totalProteinG),
    totalCarbsG: result.totalCarbsG == null ? null : Number(result.totalCarbsG),
    totalFatG: result.totalFatG == null ? null : Number(result.totalFatG),
    uncertainty,
    requiresConfirmation: !!result.requiresConfirmation,
    needsClarification: !!result.needsClarification,
    clarificationQuestion: result.clarificationQuestion == null ? null : String(result.clarificationQuestion),
    warnings: Array.isArray(result.warnings) ? result.warnings.map(String) : [],
    targetHint: result.targetHint == null ? null : String(result.targetHint),
    correction: result.correction && isPlainObject(result.correction) ? cloneJson(result.correction) : null
  };

  if (errors.length) {
    return { ok: false, errors, result: safeMealFallback(normalized.rawText, errors) };
  }

  return { ok: true, errors: [], result: normalized };
}

function stripJsonFence(text) {
  const trimmed = normalizeText(text);
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function extractTopLevelJsonObjects(text) {
  const src = String(text == null ? '' : text);
  const objects = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }

    if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        objects.push(src.slice(start, i + 1));
        start = -1;
      }
    }
  }

  return objects;
}

function collectJsonCandidates(text) {
  const trimmed = normalizeText(text);
  const candidates = [];
  const seen = new Set();
  const fenceRe = /```(?:json)?\s*([\s\S]*?)\s*```/gi;

  function pushCandidate(value) {
    const candidate = normalizeText(value);
    if (!candidate || seen.has(candidate)) return;
    seen.add(candidate);
    candidates.push(candidate);
  }

  pushCandidate(trimmed);

  const stripped = stripJsonFence(trimmed);
  if (stripped !== trimmed) pushCandidate(stripped);

  let match;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    pushCandidate(match[1]);
  }

  for (const candidate of extractTopLevelJsonObjects(trimmed)) {
    pushCandidate(candidate);
  }

  return candidates;
}

function extractSingleStructuredJsonValue(text) {
  const parsedByShape = new Map();

  for (const candidate of collectJsonCandidates(text)) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch (_err) {
      continue;
    }

    if (!isPlainObject(parsed)) continue;
    const key = JSON.stringify(parsed);
    if (!parsedByShape.has(key)) parsedByShape.set(key, parsed);
  }

  if (parsedByShape.size === 1) {
    return cloneJson(Array.from(parsedByShape.values())[0]);
  }

  if (parsedByShape.size > 1) {
    throw new Error('multiple_structured_json_objects_found');
  }

  throw new Error('structured_json_object_not_found');
}

function extractTextFromApiShape(rawResponse) {
  if (typeof rawResponse === 'string') return rawResponse;
  if (!isPlainObject(rawResponse)) throw new Error('meal gemini response must be object or string');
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
  throw new Error('meal gemini response text not found');
}

function parseGeminiStructuredResponse(rawResponse) {
  if (isPlainObject(rawResponse) && Object.prototype.hasOwnProperty.call(rawResponse, 'intent')) {
    return cloneJson(rawResponse);
  }
  return extractSingleStructuredJsonValue(extractTextFromApiShape(rawResponse));
}

function buildApiRequestBody(prompt, schema) {
  const responseSchema = sanitizeSchemaForGeminiApi(schema || buildMealGeminiResponseSchema());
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
      responseSchema
    }
  };
}

function callClient(client, input, options) {
  if (typeof client === 'function') return client(input, options);
  if (client && typeof client.parseMeal === 'function') return client.parseMeal(input, options);
  if (client && typeof client.generateContent === 'function') {
    return client.generateContent({
      model: resolveModel(options),
      prompt: buildMealGeminiPrompt(input),
      schema: sanitizeSchemaForGeminiApi(buildMealGeminiResponseSchema()),
      input
    });
  }
  throw new Error('meal gemini client is invalid');
}

async function callLiveGemini(input, options) {
  const apiKey = getApiKey();
  if (!apiKey) return safeMealFallback(pickInputText(input), ['meal_gemini_api_key_missing']);

  const fetchImpl = options && options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return safeMealFallback(pickInputText(input), ['fetch_unavailable']);

  const model = resolveModel(options);
  const timeoutMs = resolveTimeoutMs(options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const prompt = buildMealGeminiPrompt(input);
  const body = buildApiRequestBody(prompt, buildMealGeminiResponseSchema());
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`meal_gemini_http_${response.status}`);
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizeQuestionSubject(text) {
  const stopWords = new Set([
    'kaç', 'kac', 'kalori', 'protein', 'karbonhidrat', 'yağ', 'yag',
    'var', 'kaçtır', 'kactir', 'kadar', 'besin', 'değeri', 'degeri'
  ]);
  return normalizeText(text)
    .replace(/\?+/g, '')
    .replace(/[()"'`.,;:!?]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter(token => !stopWords.has(token.toLocaleLowerCase('tr-TR')))
    .join(' ')
    .trim();
}

function buildMockMealResult(rootDir, rawText) {
  const text = normalizeText(rawText);
  const folded = fold(text);
  if (/(bug[uü]n|hic|hiç).*(hicbir sey|hiçbir şey|bir sey|bir şey)\s+yemedim/.test(folded) || /(hicbir sey|hiçbir şey)\s+yemedim/.test(folded)) {
    return {
      intent: 'no_food',
      confidence: 0.95,
      mealType: null,
      rawText: text,
      mealName: null,
      summary: 'No food logged',
      subject: null,
      items: [],
      totalKcal: null,
      totalProteinG: null,
      totalCarbsG: null,
      totalFatG: null,
      uncertainty: 'low',
      requiresConfirmation: false,
      needsClarification: false,
      clarificationQuestion: null,
      warnings: []
    };
  }

  if (/(kaç|kac)\s+(kalori|protein|karbonhidrat|yağ|yag)|besin değeri|besin degeri/.test(folded)) {
    const subject = normalizeQuestionSubject(text);
    const lookup = rootDir ? nutrition.lookupFoodNutrition(rootDir, subject) : null;
    return {
      intent: 'nutrition_question',
      confidence: lookup ? 0.93 : 0.55,
      mealType: null,
      rawText: text,
      mealName: lookup ? lookup.name : null,
      summary: lookup ? `${lookup.name} nutrition lookup` : null,
      subject: subject || null,
      items: lookup ? [{
        name: lookup.name,
        quantity: 1,
        unit: lookup.unit,
        estimatedCaloriesKcal: lookup.kcalPerUnit,
        estimatedProteinG: lookup.proteinG,
        estimatedCarbsG: lookup.carbsG,
        estimatedFatG: lookup.fatG,
        uncertainty: 'low'
      }] : [],
      totalKcal: lookup ? lookup.kcalPerUnit : null,
      totalProteinG: lookup ? lookup.proteinG : null,
      totalCarbsG: lookup ? lookup.carbsG : null,
      totalFatG: lookup ? lookup.fatG : null,
      uncertainty: lookup ? 'low' : 'high',
      requiresConfirmation: false,
      needsClarification: !lookup,
      clarificationQuestion: lookup ? null : 'Hangi yiyeceği sorduğunu biraz daha net yazar mısın?',
      warnings: lookup ? [] : ['nutrition_subject_not_found']
    };
  }

  if (!rootDir) {
    return safeMealFallback(text, ['meal_mock_rootdir_required']);
  }

  const parsed = mockMealParser.parseWith(rootDir, text);
  if (!parsed || !parsed.matched) return safeMealFallback(text, []);

  return {
    intent: 'meal_log',
    confidence: parsed.confidence,
    mealType: parsed.mealType || null,
    rawText: text,
    mealName: parsed.items.map(item => item.name).join(', ') || null,
    summary: text,
    subject: null,
    items: parsed.items.map(item => ({
      name: item.name,
      quantity: item.qty,
      unit: item.unit || null,
      estimatedCaloriesKcal: item.kcal,
      estimatedProteinG: item.protein_g,
      estimatedCarbsG: item.carbs_g,
      estimatedFatG: item.fat_g,
      uncertainty: item.hasQty ? 'low' : 'medium'
    })),
    totalKcal: parsed.totalKcal,
    totalProteinG: parsed.totalProteinG,
    totalCarbsG: parsed.totalCarbsG,
    totalFatG: parsed.totalFatG,
    uncertainty: parsed.uncertain ? 'medium' : 'low',
    requiresConfirmation: false,
    needsClarification: false,
    clarificationQuestion: null,
    warnings: []
  };
}

function createMockMealGeminiClient(rootDir) {
  return {
    generateContent(request) {
      const result = buildMockMealResult(rootDir, request && request.input || '');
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
    parseMeal(input) {
      const result = buildMockMealResult(rootDir, input);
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

async function parseMealWithGemini(input, options) {
  const opts = options || {};
  const client = opts.client || null;
  const text = pickInputText(input);
  if (!client && !opts.live) {
    return safeMealFallback(text, ['meal_gemini_disabled']);
  }

  try {
    const raw = client ? await callClient(client, input, opts) : await callLiveGemini(input, opts);
    const parsed = normalizeRepairableMealResult(parseGeminiStructuredResponse(raw), input);
    return validateMealGeminiResult(parsed).result;
  } catch (_) {
    return safeMealFallback(text, ['meal_gemini_error']);
  }
}

function parseMealWithGeminiSync(input, options) {
  const opts = options || {};
  const text = pickInputText(input);
  const client = opts.client || null;
  if (!client) return safeMealFallback(text, ['meal_gemini_unavailable']);

  try {
    const raw = callClient(client, input, opts);
    if (raw && typeof raw.then === 'function') return safeMealFallback(text, ['meal_gemini_async_client_not_supported']);
    const parsed = normalizeRepairableMealResult(parseGeminiStructuredResponse(raw), input);
    return validateMealGeminiResult(parsed).result;
  } catch (_) {
    return safeMealFallback(text, ['meal_gemini_error']);
  }
}

module.exports = {
  SUPPORTED_MEAL_INTENTS,
  LLM_SAFE_MEAL_INTENTS,
  SUPPORTED_MEAL_TYPES,
  SUPPORTED_UNCERTAINTY,
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  buildMealGeminiResponseSchema,
  buildMealGeminiPrompt,
  buildApiRequestBody,
  validateMealGeminiResult,
  parseMealWithGemini,
  parseMealWithGeminiSync,
  createMockMealGeminiClient,
  resolveModel,
  resolveTimeoutMs,
  safeMealFallback
};
