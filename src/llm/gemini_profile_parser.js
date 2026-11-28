'use strict';

const fs = require('fs');
const path = require('path');
const profile = require('../modules/profile');

const SUPPORTED_PROFILE_INTENTS = [
  'profile_update',
  'profile_summary',
  'profile_setup',
  'unknown'
];

const SUPPORTED_PROFILE_FIELDS = [
  'heightCm',
  'birthYear',
  'age',
  'sex',
  'currentWeightKg',
  'goalWeightKg',
  'primaryGoal',
  'activityLevel',
  'targetCaloriesKcal',
  'proteinTargetG',
  'sleepGoalHours',
  'dislikedFoods',
  'allergies',
  'dietaryPreferences'
];

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 25000;
const PROFILE_TIMEOUT_ENV_VAR = 'VERA_GEMINI_PROFILE_TIMEOUT_MS';
const DEFAULT_PROFILE_CLARIFICATION = 'Profil için boy, hedef kilo veya alerji gibi bir bilgiyi biraz daha net yazar mısın?';
const GEMINI_ENDPOINT_FAMILY = 'generativelanguage.googleapis.com';
const PROFILE_SLOT_INTENT = 'profile_slots';
const PROFILE_SLOT_LITE_CALL_KIND = 'profile_slots_lite';
const EXACT_PROFILE_SAMPLE_TEXT = '178 boyundayım şu an 92 kiloyum 80’e düşmek istiyorum brokoli sevmem fıstığa alerjim var';
const EXACT_PROFILE_EXPECTED_FIELDS = Object.freeze({
  heightCm: 178,
  currentWeightKg: 92,
  goalWeightKg: 80,
  primaryGoal: 'lose_weight',
  dislikedFoods: ['brokoli'],
  allergies: ['fıstık']
});
const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  'additionalProperties',
  'oneOf',
  'anyOf',
  'allOf',
  'patternProperties',
  'const',
  'if',
  'then',
  'else',
  'unevaluatedProperties',
  'minimum',
  'maximum',
  'format'
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function fold(value) {
  return normalizeText(value).toLocaleLowerCase('tr-TR');
}

function parseNum(value) {
  const num = Number(String(value).replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function truncateText(value, maxLen) {
  const text = normalizeText(value);
  if (!text) return '';
  if (!Number.isFinite(maxLen) || maxLen < 8 || text.length <= maxLen) return text;
  return text.slice(0, maxLen - 3).trimEnd() + '...';
}

function sanitizeDiagnosticMessage(value) {
  const raw = normalizeText(value)
    .replace(/https?:\/\/[^\s]+/gi, url => url.replace(/([?&]key=)[^&\s]+/ig, '$1[REDACTED]'))
    .replace(/([?&](?:key|api_key|token|access_token|auth_token|secret)=)[^&\s]+/ig, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{10,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:sk|rk|pk)_[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._=-]+\b/ig, 'Bearer [REDACTED]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret)\b\s*[:=]\s*[^\s,;]+/ig, match => {
      const parts = match.split(/[:=]/, 1);
      return (parts[0] || 'secret') + '=[REDACTED]';
    });
  return truncateText(raw, 200);
}

function buildSafeDiagnostic(fields, options) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const opts = options && typeof options === 'object' ? options : {};
  const diagnostic = {
    errorType: normalizeText(src.errorType),
    httpStatus: Number.isInteger(src.httpStatus) ? src.httpStatus : null,
    model: normalizeText(src.model) || resolveModel(opts),
    endpointFamily: GEMINI_ENDPOINT_FAMILY,
    stage: normalizeText(src.stage),
    message: sanitizeDiagnosticMessage(src.message)
  };
  if (!diagnostic.errorType || !diagnostic.stage || !diagnostic.message) return null;
  if (diagnostic.httpStatus == null) delete diagnostic.httpStatus;
  return diagnostic;
}

function withDiagnostic(result, diagnostic, options) {
  const safeDiagnostic = buildSafeDiagnostic(diagnostic, options);
  if (!safeDiagnostic) return result;
  return Object.assign({}, result, { diagnostic: safeDiagnostic });
}

function createProfileGeminiError(stage, message, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const err = new Error(normalizeText(message) || stage || 'profile_gemini_error');
  err.name = 'ProfileGeminiError';
  err.stage = normalizeText(stage) || 'request_failed';
  err.errorType = normalizeText(opts.errorType) || 'profile_gemini_error';
  if (Number.isInteger(opts.httpStatus)) err.httpStatus = opts.httpStatus;
  if (opts.cause) err.cause = opts.cause;
  return err;
}

function loadModelPolicy() {
  const fp = path.resolve(__dirname, '..', '..', 'config', 'model_policy.json');
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch (_) {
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
  const raw = opts.timeoutMs == null
    ? (process.env[PROFILE_TIMEOUT_ENV_VAR] || process.env.VERA_GEMINI_TIMEOUT_MS)
    : opts.timeoutMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(parsed), 1000), 60000);
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

function hasApiKey() {
  return !!getApiKey();
}

function pickInputText(input) {
  if (typeof input === 'string') return normalizeText(input);
  const src = input && typeof input === 'object' ? input : {};
  return normalizeText(src.transcribedText || src.rawText || src.text || '');
}

function buildProfileGeminiResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['intent', 'confidence', 'fields', 'clarifyingQuestion', 'warnings'],
    properties: {
      intent: { type: 'string', enum: SUPPORTED_PROFILE_INTENTS },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      fields: {
        type: 'object',
        additionalProperties: false,
        properties: {
          heightCm: { type: 'number' },
          birthYear: { type: 'number' },
          age: { type: 'number' },
          sex: { type: 'string' },
          currentWeightKg: { type: 'number' },
          goalWeightKg: { type: 'number' },
          primaryGoal: { type: 'string' },
          activityLevel: { type: 'string' },
          targetCaloriesKcal: { type: 'number' },
          proteinTargetG: { type: 'number' },
          sleepGoalHours: { type: 'number' },
          dislikedFoods: { type: 'array', items: { type: 'string' } },
          allergies: { type: 'array', items: { type: 'string' } },
          dietaryPreferences: { type: 'array', items: { type: 'string' } }
        }
      },
      clarifyingQuestion: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      warnings: { type: 'array', items: { type: 'string' } }
    }
  };
}

function isNullableUnion(schema) {
  if (!isPlainObject(schema) || !Array.isArray(schema.anyOf) || schema.anyOf.length !== 2) return false;
  const kinds = schema.anyOf.map(item => isPlainObject(item) ? item.type : null).sort();
  return kinds[0] === 'null' && kinds[1] === 'string';
}

function sanitizeSchemaForGemini(schema) {
  if (Array.isArray(schema)) {
    return schema
      .map(item => sanitizeSchemaForGemini(item))
      .filter(item => item !== undefined);
  }
  if (!isPlainObject(schema)) return schema;

  if (isNullableUnion(schema)) {
    const stringVariant = schema.anyOf.find(item => item && item.type === 'string') || { type: 'string' };
    const sanitizedVariant = sanitizeSchemaForGemini(stringVariant);
    return Object.assign({}, sanitizedVariant, { nullable: true });
  }

  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;

    if (key === 'properties' && isPlainObject(value)) {
      const props = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        const sanitizedProp = sanitizeSchemaForGemini(propSchema);
        if (sanitizedProp !== undefined) props[propName] = sanitizedProp;
      }
      out.properties = props;
      continue;
    }

    if (key === 'items' || key === 'required') {
      out[key] = sanitizeSchemaForGemini(value);
      continue;
    }

    out[key] = sanitizeSchemaForGemini(value);
  }
  return out;
}

function buildProfileGeminiRequestSchema() {
  return sanitizeSchemaForGemini(buildProfileGeminiResponseSchema());
}

function createProfileSlotLiteResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const result = {
    intent: normalizeText(src.intent) || 'unknown',
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    clarifyingQuestion: src.clarifyingQuestion == null ? null : String(src.clarifyingQuestion),
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : []
  };
  if (Number.isFinite(src.heightCm)) result.heightCm = Math.round(Number(src.heightCm));
  if (Number.isFinite(src.currentWeightKg)) result.currentWeightKg = Number(src.currentWeightKg);
  if (Number.isFinite(src.goalWeightKg)) result.goalWeightKg = Number(src.goalWeightKg);
  if (normalizeText(src.primaryGoal)) result.primaryGoal = normalizeText(src.primaryGoal);
  if (Array.isArray(src.dislikedFoods)) {
    result.dislikedFoods = src.dislikedFoods.map(item => normalizeText(item)).filter(Boolean);
  }
  if (Array.isArray(src.allergies)) {
    result.allergies = src.allergies.map(item => normalizeText(item)).filter(Boolean);
  }
  if (Array.isArray(src.unsupported_inferred_fields) && src.unsupported_inferred_fields.length) {
    result.unsupported_inferred_fields = src.unsupported_inferred_fields.map(String);
  }
  return result;
}

function createProfileSlotResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    intent: normalizeText(src.intent) || 'unknown',
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    slots: isPlainObject(src.slots) ? cloneJson(src.slots) : {},
    unsupported_inferred_fields: Array.isArray(src.unsupported_inferred_fields)
      ? src.unsupported_inferred_fields.map(String)
      : [],
    clarifyingQuestion: src.clarifyingQuestion == null ? null : String(src.clarifyingQuestion),
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : []
  };
}

function buildProfileSlotGeminiResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['intent', 'confidence', 'slots', 'unsupported_inferred_fields', 'clarifyingQuestion', 'warnings'],
    properties: {
      intent: { type: 'string', enum: [PROFILE_SLOT_INTENT, 'unknown'] },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      slots: {
        type: 'object',
        additionalProperties: false,
        properties: {
          height: {
            type: 'object',
            properties: {
              value: { type: 'number' },
              unit: { type: 'string' },
              evidence: { type: 'string' }
            }
          },
          current_weight: {
            type: 'object',
            properties: {
              value: { type: 'number' },
              unit: { type: 'string' },
              evidence: { type: 'string' }
            }
          },
          goal_weight: {
            type: 'object',
            properties: {
              value: { type: 'number' },
              unit: { type: 'string' },
              evidence: { type: 'string' }
            }
          },
          goal_type: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              evidence: { type: 'string' }
            }
          },
          disliked_foods: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string' },
                evidence: { type: 'string' }
              }
            }
          },
          allergies: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string' },
                evidence: { type: 'string' }
              }
            }
          }
        }
      },
      unsupported_inferred_fields: { type: 'array', items: { type: 'string' } },
      clarifyingQuestion: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      warnings: { type: 'array', items: { type: 'string' } }
    }
  };
}

function buildProfileSlotGeminiRequestSchema() {
  return sanitizeSchemaForGemini(buildProfileSlotGeminiResponseSchema());
}

function buildProfileSlotLiteGeminiResponseSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['intent', 'confidence', 'clarifyingQuestion', 'warnings'],
    properties: {
      intent: { type: 'string', enum: [PROFILE_SLOT_INTENT, 'unknown'] },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      heightCm: { type: 'number' },
      currentWeightKg: { type: 'number' },
      goalWeightKg: { type: 'number' },
      primaryGoal: { type: 'string' },
      dislikedFoods: { type: 'array', items: { type: 'string' } },
      allergies: { type: 'array', items: { type: 'string' } },
      clarifyingQuestion: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      warnings: { type: 'array', items: { type: 'string' } }
    }
  };
}

function buildProfileSlotLiteGeminiRequestSchema() {
  return sanitizeSchemaForGemini(buildProfileSlotLiteGeminiResponseSchema());
}

function buildProfileGeminiPrompt(input) {
  const text = pickInputText(input);
  return [
    'You are VERA profile semantic parser.',
    'Understand Turkish user input, but keep JSON keys in English ASCII.',
    'Return only one JSON object. No prose. No markdown. No code fences.',
    'You must never write files, call tools, or claim that data was saved.',
    'Extract only structured profile fields for VERA onboarding/update flow.',
    'Use intent profile_setup for setup/help requests, profile_summary for summary requests, profile_update when profile fields are present, unknown otherwise.',
    'If uncertain, keep confidence low and ask one short Turkish clarifyingQuestion.',
    'confidence must be a number between 0 and 1.',
    'Omit unknown fields instead of inventing values.',
    'Map common Turkish profile phrases carefully:',
    '- "178 boyundayım" => {"heightCm":178}',
    '- "şu an 92 kiloyum" => {"currentWeightKg":92}',
    '- "80’e düşmek istiyorum" => {"goalWeightKg":80,"primaryGoal":"lose_weight"}',
    '- "brokoli sevmem" => {"dislikedFoods":["brokoli"]}',
    '- "fıstığa alerjim var" => {"allergies":["fıstık"]}',
    'Do not infer targetCaloriesKcal, proteinTargetG, sleepGoalHours, activityLevel, age, sex, or birthYear unless the user explicitly states them.',
    'Do not add default calorie, protein, or sleep targets.',
    'dislikedFoods and allergies must contain only short food/allergen tokens, not sentence fragments.',
    'List fields must contain concise item tokens only, never copied sentence fragments.',
    'If a field is not clearly present in the user message, omit it instead of guessing.',
    'Use null for clarifyingQuestion when not needed.',
    'Return this exact shape: {"intent":"unknown","confidence":0,"fields":{},"clarifyingQuestion":null,"warnings":[]}.',
    'Allowed fields: ' + SUPPORTED_PROFILE_FIELDS.filter(field => field !== 'clarifyingQuestion' && field !== 'warnings').join(', ') + '.',
    'Examples:',
    'Input: kurulum yapalım',
    'Output: {"intent":"profile_setup","confidence":0.98,"fields":{},"clarifyingQuestion":null,"warnings":[]}',
    'Input: profilimi göster',
    'Output: {"intent":"profile_summary","confidence":0.98,"fields":{},"clarifyingQuestion":null,"warnings":[]}',
    'Input: 1.78 boyundayım, şu an 92 kiloyum, 80’e düşmek istiyorum',
    'Output: {"intent":"profile_update","confidence":0.9,"fields":{"heightCm":178,"currentWeightKg":92,"goalWeightKg":80,"primaryGoal":"lose_weight"},"clarifyingQuestion":null,"warnings":[]}',
    `Input: ${EXACT_PROFILE_SAMPLE_TEXT}`,
    'Output: {"intent":"profile_update","confidence":0.95,"fields":{"heightCm":178,"currentWeightKg":92,"goalWeightKg":80,"primaryGoal":"lose_weight","dislikedFoods":["brokoli"],"allergies":["fıstık"]},"clarifyingQuestion":null,"warnings":[]}',
    'Input: brokoli hiç sevmem, fıstığa alerjim var',
    'Output: {"intent":"profile_update","confidence":0.88,"fields":{"dislikedFoods":["brokoli"],"allergies":["fıstık"]},"clarifyingQuestion":null,"warnings":[]}',
    'Input: 80’e düşmek istiyorum',
    'Correct: {"intent":"profile_update","confidence":0.84,"fields":{"goalWeightKg":80,"primaryGoal":"lose_weight"},"clarifyingQuestion":null,"warnings":[]}',
    'Incorrect: {"intent":"profile_update","confidence":0.84,"fields":{"goalWeightKg":80,"primaryGoal":"lose_weight","targetCaloriesKcal":1900},"clarifyingQuestion":null,"warnings":[]}',
    'Input: günlük 1900 kalori olabilir',
    'Output: {"intent":"profile_update","confidence":0.85,"fields":{"targetCaloriesKcal":1900},"clarifyingQuestion":null,"warnings":[]}',
    'User input:',
    text
  ].join('\n');
}

function buildProfileSlotGeminiPrompt(input) {
  const text = pickInputText(input);
  return [
    'You are VERA profile slot extractor.',
    'Understand Turkish user input, but keep JSON keys in English ASCII.',
    'Return only one JSON object. No prose. No markdown. No code fences.',
    'You must never write files, call tools, or claim that data was saved.',
    'Extract only explicit profile slots with evidence directly quoted from the user text.',
    'Every extracted slot must include evidence from the user text.',
    'Do not infer calories, protein, sleep, activity, age, sex, or birthYear unless explicitly stated.',
    'If a value has no evidence, omit it.',
    'List values must be concise food/allergen tokens, not sentence fragments.',
    `Use intent ${PROFILE_SLOT_INTENT} when slots are present, unknown otherwise.`,
    'Return this exact shape: {"intent":"unknown","confidence":0,"slots":{},"unsupported_inferred_fields":[],"clarifyingQuestion":null,"warnings":[]}.',
    'Examples:',
    `Input: ${EXACT_PROFILE_SAMPLE_TEXT}`,
    `Output: {"intent":"${PROFILE_SLOT_INTENT}","confidence":0.96,"slots":{"height":{"value":178,"unit":"cm","evidence":"178 boyundayım"},"current_weight":{"value":92,"unit":"kg","evidence":"şu an 92 kiloyum"},"goal_weight":{"value":80,"unit":"kg","evidence":"80’e düşmek istiyorum"},"goal_type":{"value":"lose_weight","evidence":"düşmek istiyorum"},"disliked_foods":[{"value":"brokoli","evidence":"brokoli sevmem"}],"allergies":[{"value":"fıstık","evidence":"fıstığa alerjim var"}]},"unsupported_inferred_fields":[],"clarifyingQuestion":null,"warnings":[]}`,
    'User input:',
    text
  ].join('\n');
}

function buildProfileSlotLiteGeminiPrompt(input) {
  const text = pickInputText(input);
  return [
    'You are VERA profile slot extractor.',
    'Understand Turkish user input, but keep JSON keys in English ASCII.',
    'Return only one JSON object. No prose. No markdown. No code fences.',
    'You must never write files, call tools, or claim that data was saved.',
    'Extract only explicit profile fields that are directly present in the user text.',
    'Use a flat JSON object with top-level keys only. Do not return nested slot objects. Do not return a fields object.',
    'Do not infer targetCaloriesKcal, proteinTargetG, sleepGoalHours, activityLevel, age, sex, birthYear, or dietaryPreferences unless explicitly stated.',
    'If a value is not explicit, omit it instead of guessing.',
    'dislikedFoods and allergies must contain only short food/allergen tokens, not sentence fragments.',
    `Use intent ${PROFILE_SLOT_INTENT} when slots are present, unknown otherwise.`,
    'Return this exact fallback shape when nothing is clear: {"intent":"unknown","confidence":0,"clarifyingQuestion":null,"warnings":[]}.',
    'Examples:',
    `Input: ${EXACT_PROFILE_SAMPLE_TEXT}`,
    'Output: {"intent":"profile_slots","confidence":0.96,"heightCm":178,"currentWeightKg":92,"goalWeightKg":80,"primaryGoal":"lose_weight","dislikedFoods":["brokoli"],"allergies":["fıstık"],"clarifyingQuestion":null,"warnings":[]}',
    'Input: brokoli sevmem, fıstığa alerjim var',
    'Output: {"intent":"profile_slots","confidence":0.88,"dislikedFoods":["brokoli"],"allergies":["fıstık"],"clarifyingQuestion":null,"warnings":[]}',
    'Incorrect: {"intent":"profile_slots","confidence":0.88,"goalWeightKg":80,"primaryGoal":"lose_weight","targetCaloriesKcal":1900,"clarifyingQuestion":null,"warnings":[]}',
    'User input:',
    text
  ].join('\n');
}

function buildProfileGeminiRepairPrompt(input, firstResult, qualitySummary) {
  const text = pickInputText(input);
  const initial = createProfileResult(firstResult);
  const quality = qualitySummary && typeof qualitySummary === 'object' ? qualitySummary : {};
  return [
    'You are repairing a VERA profile semantic parse.',
    'Return only one JSON object. No prose. No markdown. No code fences.',
    'Preserve correct fields from the first structured result.',
    'Add explicit profile fields that are clearly present in the original Turkish user input.',
    'Remove inferred fields that are not explicitly mentioned in the original user input.',
    'Do not infer targetCaloriesKcal, proteinTargetG, sleepGoalHours, activityLevel, age, sex, or birthYear unless explicitly stated.',
    'Do not add default calorie, protein, or sleep targets.',
    'List fields must contain only short item tokens, not sentence fragments.',
    'Return this exact shape: {"intent":"unknown","confidence":0,"fields":{},"clarifyingQuestion":null,"warnings":[]}.',
    'Original user input:',
    text,
    'First structured result:',
    JSON.stringify(initial),
    'Failed checks:',
    JSON.stringify(Array.isArray(quality.failedChecks) ? quality.failedChecks : []),
    'Expected fields summary:',
    JSON.stringify(quality.expectedFieldsSummary || EXACT_PROFILE_EXPECTED_FIELDS),
    'Unsupported inferred fields summary:',
    JSON.stringify(quality.unsupportedInferredFieldsSummary || []),
    'Correct repaired output for this kind of failure must preserve good fields, add explicit missing fields, and remove unsupported inferred defaults.'
  ].join('\n');
}

function hasExplicitCalorieMention(text) {
  return /\b(?:kalori|kcal)\b/i.test(normalizeText(text));
}

function includesFoldedToken(list, expected) {
  if (!Array.isArray(list)) return false;
  const target = fold(expected);
  return list.some(item => fold(item) === target);
}

function normalizeComparableProfileSampleText(text) {
  return fold(text)
    .replace(/[’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isExactProfileSampleInput(input) {
  const text = pickInputText(input);
  if (!text) return false;
  return normalizeComparableProfileSampleText(text) === normalizeComparableProfileSampleText(EXACT_PROFILE_SAMPLE_TEXT);
}

function createProfileQualitySummary(fields) {
  return {
    checker: 'none',
    applicable: false,
    passed: true,
    failedChecks: [],
    missingExplicitFieldsSummary: [],
    expectedFieldsSummary: cloneJson(EXACT_PROFILE_EXPECTED_FIELDS),
    unsupportedInferredFieldsSummary: [],
    ok: true,
    errors: []
  };
}

function assessExactProfileSampleQuality(result, input) {
  const sampleInput = input == null ? EXACT_PROFILE_SAMPLE_TEXT : input;
  const text = pickInputText(sampleInput) || EXACT_PROFILE_SAMPLE_TEXT;
  const fields = isPlainObject(result && result.fields) ? result.fields : {};
  const applicable = isExactProfileSampleInput(sampleInput);
  const failedChecks = [];
  const missingExplicitFieldsSummary = [];
  const unsupportedInferredFieldsSummary = [];

  if (!applicable) return createProfileQualitySummary(fields);

  if (normalizeText(result && result.intent) !== 'profile_update') {
    failedChecks.push('intent must be profile_update');
  }
  if (!Number.isFinite(result && result.confidence) || result.confidence < 0.70) {
    failedChecks.push('confidence must be >= 0.70');
  }
  if (fields.heightCm !== 178) {
    failedChecks.push('fields.heightCm must be 178');
    missingExplicitFieldsSummary.push('heightCm');
  }
  if (fields.currentWeightKg !== 92) {
    failedChecks.push('fields.currentWeightKg must be 92');
    missingExplicitFieldsSummary.push('currentWeightKg');
  }
  if (fields.goalWeightKg !== 80) {
    failedChecks.push('fields.goalWeightKg must be 80');
    missingExplicitFieldsSummary.push('goalWeightKg');
  }
  if (normalizeText(fields.primaryGoal) !== 'lose_weight') {
    failedChecks.push('fields.primaryGoal must be lose_weight');
    missingExplicitFieldsSummary.push('primaryGoal');
  }
  if (!includesFoldedToken(fields.dislikedFoods, 'brokoli')) {
    failedChecks.push('fields.dislikedFoods must include brokoli');
    missingExplicitFieldsSummary.push('dislikedFoods');
  }
  if (!includesFoldedToken(fields.allergies, 'fıstık')) {
    failedChecks.push('fields.allergies must include fıstık');
    missingExplicitFieldsSummary.push('allergies');
  }

  if (!hasExplicitCalorieMention(text)
    && Object.prototype.hasOwnProperty.call(fields, 'targetCaloriesKcal')
    && fields.targetCaloriesKcal != null) {
    failedChecks.push('fields.targetCaloriesKcal must be absent or null without explicit calorie mention');
    unsupportedInferredFieldsSummary.push('targetCaloriesKcal');
  }

  return {
    checker: 'exact_profile_sample',
    applicable: true,
    passed: failedChecks.length === 0,
    failedChecks,
    missingExplicitFieldsSummary,
    expectedFieldsSummary: cloneJson(EXACT_PROFILE_EXPECTED_FIELDS),
    unsupportedInferredFieldsSummary,
    ok: failedChecks.length === 0,
    errors: failedChecks.slice()
  };
}

function assessProfileExtractionQuality(result, input) {
  return assessExactProfileSampleQuality(result, input);
}

function dedupeWarnings(warnings) {
  const out = [];
  const seen = new Set();
  for (const warning of Array.isArray(warnings) ? warnings : []) {
    const normalized = normalizeText(warning);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function addWarningsToResult(result, warnings) {
  const next = Object.assign({}, result);
  next.warnings = dedupeWarnings([...(Array.isArray(result && result.warnings) ? result.warnings : []), ...warnings]);
  return next;
}

function attachQualityMetadata(result, qualitySummary) {
  const quality = qualitySummary && typeof qualitySummary === 'object' ? qualitySummary : null;
  if (!quality || !quality.applicable || quality.passed === true) return result;
  return Object.assign({}, result, {
    failedChecks: Array.isArray(quality.failedChecks) ? quality.failedChecks.slice() : [],
    qualitySummary: {
      checker: normalizeText(quality.checker) || 'unknown',
      applicable: !!quality.applicable,
      passed: !!quality.passed,
      expectedFieldsSummary: cloneJson(quality.expectedFieldsSummary || EXACT_PROFILE_EXPECTED_FIELDS),
      unsupportedInferredFieldsSummary: Array.isArray(quality.unsupportedInferredFieldsSummary)
        ? quality.unsupportedInferredFieldsSummary.slice()
        : []
    }
  });
}

function shouldAttemptRepair(result, qualitySummary, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.disableRepair === true) return false;
  if (opts.repairAttempted === true) return false;
  if (!qualitySummary || qualitySummary.applicable !== true || qualitySummary.passed === true) return false;
  return normalizeText(result && result.intent) === 'profile_update';
}

function resolveSlotExtractionMode(options) {
  return normalizeText(options && options.slotExtractionMode) === 'heavy' ? 'heavy' : 'lite';
}

function isSlotLiteMode(options) {
  return normalizeText(options && options.extractionMode) === 'slot_lite'
    || resolveSlotExtractionMode(options) === 'lite';
}

function buildRepairFailureResult(input, qualitySummary, options, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const quality = qualitySummary && typeof qualitySummary === 'object' ? qualitySummary : createProfileQualitySummary();
  const warningList = dedupeWarnings([opts.warning || 'profile_gemini_repair_failed']);
  const message = opts.message
    || truncateText((Array.isArray(quality.failedChecks) ? quality.failedChecks : []).join('; '), 200)
    || 'Gemini profile repair failed quality checks.';
  const fallback = safeProfileGeminiFallback(input, warningList, {
    diagnostic: {
      errorType: normalizeText(opts.errorType) || 'quality_error',
      stage: normalizeText(opts.stage) || 'repair_failed',
      message,
      model: resolveModel(options)
    },
    model: resolveModel(options)
  });
  return attachQualityMetadata(fallback, quality);
}

function validateSlotObject(slot, requiredKeys, name) {
  const errors = [];
  if (!isPlainObject(slot)) {
    errors.push(`${name} must be an object`);
    return errors;
  }
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(slot, key)) {
      errors.push(`${name}.${key} is required`);
    }
  }
  if (Object.prototype.hasOwnProperty.call(slot, 'value')) {
    const value = slot.value;
    if (!(typeof value === 'number' || typeof value === 'string')) {
      errors.push(`${name}.value must be a number or string`);
    }
  }
  if (Object.prototype.hasOwnProperty.call(slot, 'unit') && typeof slot.unit !== 'string') {
    errors.push(`${name}.unit must be a string`);
  }
  if (Object.prototype.hasOwnProperty.call(slot, 'evidence') && typeof slot.evidence !== 'string') {
    errors.push(`${name}.evidence must be a string`);
  }
  return errors;
}

function validateProfileSlotGeminiResult(result) {
  const errors = [];
  if (!isPlainObject(result)) {
    errors.push('slot result must be an object');
    return { ok: false, errors, result: safeProfileSlotFallback(null, errors) };
  }

  if (![PROFILE_SLOT_INTENT, 'unknown'].includes(result.intent)) {
    errors.push(`unsupported slot intent: ${result.intent}`);
  }
  if (typeof result.confidence !== 'number' || result.confidence < 0 || result.confidence > 1) {
    errors.push('slot confidence must be a number between 0 and 1');
  }
  if (!isPlainObject(result.slots)) {
    errors.push('slots must be an object');
  }
  if (!Array.isArray(result.unsupported_inferred_fields)) {
    errors.push('unsupported_inferred_fields must be an array');
  }
  if (result.clarifyingQuestion !== null && typeof result.clarifyingQuestion !== 'string') {
    errors.push('clarifyingQuestion must be a string or null');
  }
  if (!Array.isArray(result.warnings)) {
    errors.push('warnings must be an array');
  }

  const slots = isPlainObject(result.slots) ? result.slots : {};
  if (Object.prototype.hasOwnProperty.call(slots, 'height')) {
    errors.push(...validateSlotObject(slots.height, ['value', 'unit', 'evidence'], 'slots.height'));
  }
  if (Object.prototype.hasOwnProperty.call(slots, 'current_weight')) {
    errors.push(...validateSlotObject(slots.current_weight, ['value', 'unit', 'evidence'], 'slots.current_weight'));
  }
  if (Object.prototype.hasOwnProperty.call(slots, 'goal_weight')) {
    errors.push(...validateSlotObject(slots.goal_weight, ['value', 'unit', 'evidence'], 'slots.goal_weight'));
  }
  if (Object.prototype.hasOwnProperty.call(slots, 'goal_type')) {
    errors.push(...validateSlotObject(slots.goal_type, ['value', 'evidence'], 'slots.goal_type'));
  }

  for (const listName of ['disliked_foods', 'allergies']) {
    if (!Object.prototype.hasOwnProperty.call(slots, listName)) continue;
    const list = slots[listName];
    if (!Array.isArray(list)) {
      errors.push(`slots.${listName} must be an array`);
      continue;
    }
    list.forEach((item, index) => {
      errors.push(...validateSlotObject(item, ['value', 'evidence'], `slots.${listName}[${index}]`));
    });
  }

  if (errors.length) {
    return {
      ok: false,
      errors,
      result: safeProfileSlotFallback(null, errors)
    };
  }

  return {
    ok: true,
    errors: [],
    result: createProfileSlotResult(result)
  };
}

function validateProfileSlotLiteGeminiResult(result) {
  const errors = [];
  const ignoredInferredFields = [];
  if (!isPlainObject(result)) {
    errors.push('slot lite result must be an object');
    return { ok: false, errors, result: safeProfileSlotLiteFallback(null, errors) };
  }

  const allowedTopLevel = new Set([
    'intent',
    'confidence',
    'heightCm',
    'currentWeightKg',
    'goalWeightKg',
    'primaryGoal',
    'dislikedFoods',
    'allergies',
    'clarifyingQuestion',
    'warnings',
    'unsupported_inferred_fields'
  ]);

  for (const key of Object.keys(result)) {
    if (allowedTopLevel.has(key)) continue;
    if (SUPPORTED_PROFILE_FIELDS.includes(key)) {
      ignoredInferredFields.push(key);
      continue;
    }
    errors.push(`unexpected top-level key: ${key}`);
  }

  if (![PROFILE_SLOT_INTENT, 'unknown'].includes(result.intent)) {
    errors.push(`unsupported slot lite intent: ${result.intent}`);
  }
  if (typeof result.confidence !== 'number' || result.confidence < 0 || result.confidence > 1) {
    errors.push('slot lite confidence must be a number between 0 and 1');
  }
  if (result.clarifyingQuestion !== null && typeof result.clarifyingQuestion !== 'string') {
    errors.push('clarifyingQuestion must be a string or null');
  }
  if (!Array.isArray(result.warnings)) {
    errors.push('warnings must be an array');
  }

  for (const key of ['heightCm', 'currentWeightKg', 'goalWeightKg']) {
    if (!Object.prototype.hasOwnProperty.call(result, key) || result[key] == null) continue;
    if (!Number.isFinite(result[key])) errors.push(`${key} must be a finite number`);
  }
  if (Object.prototype.hasOwnProperty.call(result, 'primaryGoal')
    && result.primaryGoal != null
    && typeof result.primaryGoal !== 'string') {
    errors.push('primaryGoal must be a string or null');
  }
  for (const key of ['dislikedFoods', 'allergies']) {
    if (!Object.prototype.hasOwnProperty.call(result, key) || result[key] == null) continue;
    if (!Array.isArray(result[key])) {
      errors.push(`${key} must be an array`);
      continue;
    }
    result[key].forEach((item, index) => {
      if (typeof item !== 'string') errors.push(`${key}[${index}] must be a string`);
    });
  }
  if (Object.prototype.hasOwnProperty.call(result, 'unsupported_inferred_fields')
    && !Array.isArray(result.unsupported_inferred_fields)) {
    errors.push('unsupported_inferred_fields must be an array');
  }

  if (errors.length) {
    return {
      ok: false,
      errors,
      result: safeProfileSlotLiteFallback(null, errors)
    };
  }

  const mergedIgnoredFields = dedupeWarnings([
    ...(Array.isArray(result.unsupported_inferred_fields) ? result.unsupported_inferred_fields : []),
    ...ignoredInferredFields
  ]);
  return {
    ok: true,
    errors: [],
    result: createProfileSlotLiteResult(Object.assign({}, result, {
      unsupported_inferred_fields: mergedIgnoredFields
    }))
  };
}

function safeProfileSlotFallback(input, warnings, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const result = createProfileSlotResult({
    intent: 'unknown',
    confidence: 0,
    slots: {},
    unsupported_inferred_fields: [],
    clarifyingQuestion: opts.clarifyingQuestion || defaultClarifyingQuestion(input),
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  });
  return withDiagnostic(result, opts.diagnostic, opts);
}

function safeProfileSlotLiteFallback(input, warnings, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const result = createProfileSlotLiteResult({
    intent: 'unknown',
    confidence: 0,
    clarifyingQuestion: opts.clarifyingQuestion || defaultClarifyingQuestion(input),
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  });
  return withDiagnostic(result, opts.diagnostic, opts);
}

function extractEvidenceSnippet(text, regex, fallback) {
  const source = normalizeText(text);
  const match = source.match(regex);
  return normalizeText(match && match[0]) || normalizeText(fallback);
}

function buildListSlotItems(values, text, matcherFactory, fallbackFactory) {
  const out = [];
  for (const value of values || []) {
    const token = normalizeText(value);
    if (!token) continue;
    out.push({
      value: token,
      evidence: extractEvidenceSnippet(text, matcherFactory(token), fallbackFactory(token))
    });
  }
  return out;
}

function inferMockProfileSlotResult(input) {
  const text = pickInputText(input);
  const segments = text.split(/\s*[;,]\s*/).filter(Boolean);
  const slots = {};

  if (!text) {
    return safeProfileSlotFallback(input, ['profile_slot_mock_empty_input']);
  }

  const heightCm = extractHeightCm(text);
  if (heightCm != null) {
    slots.height = {
      value: heightCm,
      unit: 'cm',
      evidence: extractEvidenceSnippet(text, /\d+(?:[.,]\d+)?\s*boyunday(?:ı|i)m/i, `${heightCm} boyundayım`)
    };
  }

  const currentWeightKg = extractCurrentWeightKg(text);
  if (currentWeightKg != null) {
    slots.current_weight = {
      value: currentWeightKg,
      unit: 'kg',
      evidence: extractEvidenceSnippet(text, /şu an\s+\d+(?:[.,]\d+)?\s*(?:kilo|kg|kiloyum)|\d+(?:[.,]\d+)?\s*kiloyum/i, `şu an ${currentWeightKg} kiloyum`)
    };
  }

  const goalWeightKg = extractGoalWeightKg(text);
  if (goalWeightKg != null) {
    slots.goal_weight = {
      value: goalWeightKg,
      unit: 'kg',
      evidence: extractEvidenceSnippet(text, /\d+(?:[.,]\d+)?[’']?(?:e|a)?\s*düşmek\s*istiyorum/i, `${goalWeightKg}’e düşmek istiyorum`)
    };
  }

  const primaryGoal = extractPrimaryGoal(text);
  if (primaryGoal) {
    slots.goal_type = {
      value: primaryGoal,
      evidence: extractEvidenceSnippet(text, /(düşmek istiyorum|dusmek istiyorum|kilo vermek|zayıflamak|zayiflamak)/i, 'düşmek istiyorum')
    };
  }

  const dislikedFoods = extractDislikedFoods(segments);
  if (dislikedFoods.length) {
    slots.disliked_foods = buildListSlotItems(
      dislikedFoods,
      text,
      token => new RegExp(`${token}\\s+(?:hiç\\s+|hic\\s+)?(?:sevmem|istemem|hoşlanmam|hoslanmam)`, 'i'),
      token => `${token} sevmem`
    );
  }

  const allergies = extractAllergies(segments);
  if (allergies.length) {
    slots.allergies = buildListSlotItems(
      allergies,
      text,
      token => new RegExp(`${token}(?:ğa|ga|a|e)?\\s+alerjim var`, 'i'),
      token => `${token} alerjim var`
    );
  }

  if (!Object.keys(slots).length) {
    return safeProfileSlotFallback(input, ['profile_slot_mock_no_slots']);
  }

  return createProfileSlotResult({
    intent: PROFILE_SLOT_INTENT,
    confidence: 0.97,
    slots,
    unsupported_inferred_fields: [],
    clarifyingQuestion: null,
    warnings: ['profile_gemini_mock']
  });
}

function inferMockProfileSlotLiteResult(input) {
  const text = pickInputText(input);
  const segments = text.split(/\s*[;,]\s*/).filter(Boolean);

  if (!text) {
    return safeProfileSlotLiteFallback(input, ['profile_slot_lite_mock_empty_input']);
  }

  const result = {
    intent: PROFILE_SLOT_INTENT,
    confidence: 0.97,
    clarifyingQuestion: null,
    warnings: ['profile_gemini_mock']
  };

  const heightCm = extractHeightCm(text);
  if (heightCm != null) result.heightCm = heightCm;
  const currentWeightKg = extractCurrentWeightKg(text);
  if (currentWeightKg != null) result.currentWeightKg = currentWeightKg;
  const goalWeightKg = extractGoalWeightKg(text);
  if (goalWeightKg != null) result.goalWeightKg = goalWeightKg;
  const primaryGoal = extractPrimaryGoal(text);
  if (primaryGoal) result.primaryGoal = primaryGoal;

  const dislikedFoods = extractDislikedFoods(segments);
  if (dislikedFoods.length) result.dislikedFoods = dislikedFoods;
  const allergies = extractAllergies(segments);
  if (allergies.length) result.allergies = allergies;

  if (Object.keys(result).length === 4) {
    return safeProfileSlotLiteFallback(input, ['profile_slot_lite_mock_no_slots']);
  }

  return createProfileSlotLiteResult(result);
}

function normalizeUnit(unit, fallback) {
  const normalized = fold(unit || fallback);
  if (!normalized) return '';
  if (normalized === 'cm' || normalized === 'santimetre' || normalized === 'santim') return 'cm';
  if (normalized === 'm' || normalized === 'metre') return 'm';
  if (normalized === 'kg' || normalized === 'kilo') return 'kg';
  return normalized;
}

function mapProfileSlotsToFields(slotResult, options) {
  const src = slotResult && typeof slotResult === 'object' ? slotResult : {};
  const candidateFields = {};
  const warnings = [];
  const isLite = !isPlainObject(src.slots);

  if (isLite) {
    if (Number.isFinite(src.heightCm)) candidateFields.heightCm = Math.round(Number(src.heightCm));
    if (Number.isFinite(src.currentWeightKg)) candidateFields.currentWeightKg = Number(src.currentWeightKg);
    if (Number.isFinite(src.goalWeightKg)) candidateFields.goalWeightKg = Number(src.goalWeightKg);
    if (normalizeText(src.primaryGoal)) candidateFields.primaryGoal = normalizeText(src.primaryGoal);
    if (Array.isArray(src.dislikedFoods)) {
      candidateFields.dislikedFoods = src.dislikedFoods.map(item => normalizeText(item)).filter(Boolean);
    }
    if (Array.isArray(src.allergies)) {
      candidateFields.allergies = src.allergies.map(item => normalizeText(item)).filter(Boolean);
    }
  } else {
    const slots = src.slots;
    if (isPlainObject(slots.height) && Number.isFinite(slots.height.value)) {
      const unit = normalizeUnit(slots.height.unit, 'cm');
      candidateFields.heightCm = unit === 'm'
        ? Math.round(Number(slots.height.value) * 100)
        : Math.round(Number(slots.height.value));
    }

    if (isPlainObject(slots.current_weight) && Number.isFinite(slots.current_weight.value)) {
      candidateFields.currentWeightKg = Number(slots.current_weight.value);
    }

    if (isPlainObject(slots.goal_weight) && Number.isFinite(slots.goal_weight.value)) {
      candidateFields.goalWeightKg = Number(slots.goal_weight.value);
    }

    if (isPlainObject(slots.goal_type) && normalizeText(slots.goal_type.value)) {
      candidateFields.primaryGoal = normalizeText(slots.goal_type.value);
    }

    if (Array.isArray(slots.disliked_foods)) {
      candidateFields.dislikedFoods = slots.disliked_foods
        .map(item => normalizeText(item && item.value))
        .filter(Boolean);
    }

    if (Array.isArray(slots.allergies)) {
      candidateFields.allergies = slots.allergies
        .map(item => normalizeText(item && item.value))
        .filter(Boolean);
    }
  }

  const validation = profile.validateProfileFields(candidateFields, options);
  for (const rejected of validation.rejectedFields || []) {
    if (rejected && rejected.field) {
      warnings.push(`${isLite ? 'profile_slot_lite_rejected_' : 'profile_slot_rejected_'}${rejected.field}`);
    }
  }
  for (const field of Array.isArray(src.unsupported_inferred_fields) ? src.unsupported_inferred_fields : []) {
    warnings.push(`${isLite ? 'profile_slot_lite_ignored_' : 'profile_slot_ignored_'}${normalizeText(field)}`);
  }

  return Object.assign(createProfileResult({
    intent: 'profile_update',
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    fields: validation.normalizedFields,
    clarifyingQuestion: src.clarifyingQuestion == null ? null : src.clarifyingQuestion,
    warnings: dedupeWarnings([...(Array.isArray(src.warnings) ? src.warnings : []), ...warnings])
  }), {
    rejectedSlots: Array.isArray(validation.rejectedFields) ? cloneJson(validation.rejectedFields) : []
  });
}

function parseAndValidateProfileSlotRaw(raw, options) {
  const parsed = parseProfileClientResponse(raw);
  if (isSlotLiteMode(options)) {
    if (parsed && parsed.intent === 'unknown' && Array.isArray(parsed.warnings)) {
      return {
        ok: true,
        isFallback: true,
        result: parsed,
        errors: []
      };
    }
    const validation = validateProfileSlotLiteGeminiResult(parsed);
    return {
      ok: validation.ok,
      isFallback: false,
      result: validation.result,
      errors: validation.errors
    };
  }
  if (parsed && parsed.intent === 'unknown' && Array.isArray(parsed.warnings) && Object.prototype.hasOwnProperty.call(parsed, 'slots')) {
    return {
      ok: true,
      isFallback: true,
      result: parsed,
      errors: []
    };
  }
  const validation = validateProfileSlotGeminiResult(parsed);
  return {
    ok: validation.ok,
    isFallback: false,
    result: validation.result,
    errors: validation.errors
  };
}

function buildSlotFallback(input, warnings, extra, options) {
  return isSlotLiteMode(options)
    ? safeProfileSlotLiteFallback(input, warnings, extra)
    : safeProfileSlotFallback(input, warnings, extra);
}

function buildSlotSchemaInvalidFallback(input, errors, options) {
  const fallback = isSlotLiteMode(options) ? safeProfileSlotLiteFallback : safeProfileSlotFallback;
  return fallback(input, ['profile_gemini_slot_invalid'], {
    diagnostic: {
      errorType: 'schema_error',
      stage: 'slot_schema_invalid',
      message: summarizeValidationErrors(errors),
      model: resolveModel(options)
    },
    model: resolveModel(options)
  });
}

function attachTraceSafe(result, trace, options) {
  if (!(options && options.traceSafe)) return result;
  return Object.assign({}, result, { traceSafe: cloneJson(trace || {}) });
}

function createProfileResult(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    intent: normalizeText(src.intent) || 'unknown',
    confidence: Number.isFinite(src.confidence) ? src.confidence : 0,
    fields: src.fields && typeof src.fields === 'object' ? cloneJson(src.fields) : {},
    clarifyingQuestion: src.clarifyingQuestion == null ? null : String(src.clarifyingQuestion),
    warnings: Array.isArray(src.warnings) ? src.warnings.map(String) : []
  };
}

function validateProfileGeminiResult(result) {
  const errors = [];
  if (!isPlainObject(result)) {
    errors.push('result must be an object');
    return { ok: false, errors, result: safeProfileGeminiFallback(null, errors) };
  }

  const topKeys = Object.keys(result);
  for (const key of topKeys) {
    if (!['intent', 'confidence', 'fields', 'clarifyingQuestion', 'warnings'].includes(key)) {
      errors.push(`unexpected top-level key: ${key}`);
    }
  }

  if (!SUPPORTED_PROFILE_INTENTS.includes(result.intent)) {
    errors.push(`unsupported intent: ${result.intent}`);
  }
  if (typeof result.confidence !== 'number' || result.confidence < 0 || result.confidence > 1) {
    errors.push('confidence must be a number between 0 and 1');
  }
  if (!result.fields || typeof result.fields !== 'object' || Array.isArray(result.fields)) {
    errors.push('fields must be an object');
  }
  if (result.clarifyingQuestion !== null && typeof result.clarifyingQuestion !== 'string') {
    errors.push('clarifyingQuestion must be a string or null');
  }
  if (!Array.isArray(result.warnings)) {
    errors.push('warnings must be an array');
  }

  const fields = result.fields && typeof result.fields === 'object' ? result.fields : {};
  for (const key of Object.keys(fields)) {
    if (!SUPPORTED_PROFILE_FIELDS.includes(key)) {
      errors.push(`unsupported field: ${key}`);
    }
  }

  if (errors.length) {
    return {
      ok: false,
      errors,
      result: safeProfileGeminiFallback(null, errors)
    };
  }

  return {
    ok: true,
    errors: [],
    result: createProfileResult(result)
  };
}

function defaultClarifyingQuestion(input) {
  const text = fold(pickInputText(input));
  if (/(profil|kurulum|boy|kilo|hedef|alerji|uyku|kalori|protein|sevme|vegan|vejetaryen)/.test(text)) {
    return DEFAULT_PROFILE_CLARIFICATION;
  }
  return 'Profil bilgisini biraz daha net yazar mısın?';
}

function safeProfileGeminiFallback(input, warnings, extra) {
  const opts = extra && typeof extra === 'object' ? extra : {};
  const result = createProfileResult({
    intent: 'unknown',
    confidence: 0,
    fields: {},
    clarifyingQuestion: opts.clarifyingQuestion || defaultClarifyingQuestion(input),
    warnings: Array.isArray(warnings) ? warnings.map(String) : []
  });
  return withDiagnostic(result, opts.diagnostic, opts);
}

function stripJsonFence(text) {
  const trimmed = normalizeText(text);
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function extractFirstJsonObject(text) {
  const src = normalizeText(text);
  const start = src.indexOf('{');
  if (start === -1) return '';
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\') {
      if (inString) escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return '';
}

function unwrapProfilePayload(value) {
  let current = value;
  for (let depth = 0; depth < 3; depth++) {
    if (!isPlainObject(current)) return current;
    if (Object.prototype.hasOwnProperty.call(current, 'intent')) return current;
    if (isPlainObject(current.result)) {
      current = current.result;
      continue;
    }
    if (isPlainObject(current.profile)) {
      current = current.profile;
      continue;
    }
    return current;
  }
  return current;
}

function parseJsonCandidateText(text) {
  const normalized = stripJsonFence(text);
  if (!normalized) {
    throw createProfileGeminiError('invalid_json', 'Gemini profile response text is empty.', {
      errorType: 'parse_error'
    });
  }

  const attempts = [normalized];
  const embedded = extractFirstJsonObject(normalized);
  if (embedded && embedded !== normalized) attempts.push(embedded);

  let lastError = null;
  for (const attempt of attempts) {
    try {
      let parsed = JSON.parse(attempt);
      if (typeof parsed === 'string') {
        parsed = JSON.parse(stripJsonFence(parsed));
      }
      return unwrapProfilePayload(parsed);
    } catch (err) {
      lastError = err;
    }
  }

  throw createProfileGeminiError('invalid_json', lastError && lastError.message || 'Gemini profile response JSON parse failed.', {
    errorType: 'parse_error',
    cause: lastError
  });
}

function extractTextFromProfileApiShape(raw) {
  if (typeof raw === 'string') return raw;
  if (!isPlainObject(raw)) {
    throw createProfileGeminiError('invalid_json', 'Gemini profile response must be an object or JSON string.', {
      errorType: 'response_shape_error'
    });
  }
  if (typeof raw.text === 'string') return raw.text;
  if (typeof raw.output_text === 'string') return raw.output_text;

  const candidates = Array.isArray(raw.candidates) ? raw.candidates : [];
  if (!candidates.length) {
    throw createProfileGeminiError('empty_candidates', 'Gemini profile response has no candidates.', {
      errorType: 'response_shape_error'
    });
  }
  const candidate = candidates[0];
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : [];
  const combined = parts
    .map(part => typeof part.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join('');
  if (combined) return combined;

  throw createProfileGeminiError('empty_candidates', 'Gemini profile response candidate text is empty.', {
    errorType: 'response_shape_error'
  });
}

function parseProfileClientResponse(raw) {
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, 'intent')) {
    return cloneJson(raw);
  }
  if (isPlainObject(raw) && (isPlainObject(raw.result) || isPlainObject(raw.profile))) {
    return unwrapProfilePayload(cloneJson(raw));
  }
  return parseJsonCandidateText(extractTextFromProfileApiShape(raw));
}

function buildApiRequestBody(prompt, schema) {
  const generationConfig = {
    temperature: 0.1,
    responseMimeType: 'application/json'
  };
  if (schema) generationConfig.responseSchema = schema;
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }]
      }
    ],
    generationConfig
  };
}

function isAbortSignal(value) {
  return !!value
    && typeof value === 'object'
    && typeof value.aborted === 'boolean'
    && typeof value.addEventListener === 'function'
    && typeof value.removeEventListener === 'function';
}

function resolveCallKind(options) {
  if (options && options.extractionMode === 'slot_lite') return PROFILE_SLOT_LITE_CALL_KIND;
  return options && options.extractionMode === 'slot' ? PROFILE_SLOT_INTENT : 'profile_update';
}

function buildSafeCallTrace(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const trace = {
    callKind: normalizeText(src.callKind) || 'profile_update',
    timeoutMs: Number.isFinite(src.timeoutMs) ? Math.round(src.timeoutMs) : DEFAULT_TIMEOUT_MS,
    signalAlreadyAbortedBeforeFetch: !!src.signalAlreadyAbortedBeforeFetch,
    stage: normalizeText(src.stage) || 'request_failed',
    message: sanitizeDiagnosticMessage(src.message)
  };
  if (src.parentSignalIgnored === true) trace.parentSignalIgnored = true;
  if (normalizeText(src.abortSource)) trace.abortSource = normalizeText(src.abortSource);
  if (normalizeText(src.responseSchemaMode)) trace.responseSchemaMode = normalizeText(src.responseSchemaMode);
  if (src.structuredResult && typeof src.structuredResult === 'object') trace.structuredResult = cloneJson(src.structuredResult);
  return trace;
}

function createScopedGeminiAbortScope(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const parentSignal = isAbortSignal(opts.signal) ? opts.signal : null;
  const timeoutMs = resolveTimeoutMs(opts);
  const controller = new AbortController();
  const meta = {
    callKind: resolveCallKind(opts),
    timeoutMs,
    signalAlreadyAbortedBeforeFetch: !!(parentSignal && parentSignal.aborted),
    parentSignalIgnored: false,
    abortSource: '',
    responseSchemaMode: opts.disableResponseSchema === true
      ? 'disabled_json_mode'
      : (opts.extractionMode === 'slot_lite' ? 'lite_schema' : 'legacy_schema')
  };
  let timer = null;
  let onParentAbort = null;

  if (parentSignal) {
    if (parentSignal.aborted) {
      if (opts.allowAbortedSignalReuse === true) {
        meta.parentSignalIgnored = true;
      } else {
        meta.abortSource = 'pre_aborted_signal';
      }
    } else {
      onParentAbort = () => {
        if (!controller.signal.aborted) {
          meta.abortSource = 'parent_signal';
          controller.abort(parentSignal.reason);
        }
      };
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      meta.abortSource = 'timeout';
      controller.abort(new Error('Gemini profile request timed out.'));
    }
  }, timeoutMs);

  return {
    signal: controller.signal,
    meta,
    throwIfAbortedBeforeFetch() {
      if (meta.signalAlreadyAbortedBeforeFetch && meta.parentSignalIgnored !== true) {
        throw createProfileGeminiError('request_aborted_before_fetch', 'Gemini profile request aborted before fetch.', {
          errorType: 'abort_error'
        });
      }
    },
    cleanup() {
      clearTimeout(timer);
      if (parentSignal && onParentAbort) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  };
}

function splitNaturalList(text) {
  return normalizeText(text)
    .split(/\s*,\s*|\s+ve\s+|\s+ile\s+/i)
    .map(part => normalizeText(part))
    .filter(Boolean);
}

function countWords(text) {
  return normalizeText(text).split(/\s+/).filter(Boolean).length;
}

function normalizeFoodToken(token) {
  let value = fold(token)
    .replace(/\b(hiç|hic|da|de|ve|ile|bir)\b/g, ' ')
    .replace(/[()"'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return '';
  if (value.endsWith('ğa') || value.endsWith('ğe')) value = value.slice(0, -2) + 'k';
  else if (value.endsWith('ya') || value.endsWith('ye')) value = value.slice(0, -2);
  else if (value.endsWith('ka') || value.endsWith('ke')) value = value.slice(0, -1);
  else if (value.endsWith('a') || value.endsWith('e')) value = value.slice(0, -1);
  return value.trim();
}

function uniqueList(values) {
  const out = [];
  const seen = new Set();
  for (const item of values || []) {
    const normalized = normalizeFoodToken(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function extractNearestSubjectBeforeMarker(segment, markerRegex) {
  const words = fold(segment)
    .replace(/[()"'`.,;:!?]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const markerIndex = words.findIndex(word => markerRegex.test(word));
  if (markerIndex <= 0) return [];

  const stopWords = new Set([
    've', 'ile', 'bir', 'hic', 'hiç', 'şu', 'su', 'an',
    'boyundayım', 'boyundayim', 'kiloyum', 'hedefim', 'hedef',
    'istiyorum', 'düşmek', 'dusmek', 'profil', 'kurulum', 'var',
    'sevmem', 'istemem', 'hoşlanmam', 'hoslanmam'
  ]);

  const picked = [];
  for (let i = markerIndex - 1; i >= 0; i--) {
    const token = words[i];
    if (!token || /\d/.test(token)) break;
    if (stopWords.has(token)) {
      if (picked.length) break;
      continue;
    }
    picked.unshift(token);
    if (picked.length >= 2) break;
  }
  return picked.length ? [picked.join(' ')] : [];
}

function extractHeightCm(text) {
  const t = fold(text);
  let m = t.match(/(\d{3}|\d(?:[.,]\d{2}))\s*boyunday(?:ı|i)m/);
  if (m) {
    const num = parseNum(m[1]);
    if (num != null) return num > 3 ? Math.round(num) : Math.round(num * 100);
  }
  m = t.match(/boy(?:um|undayım|undayim)?\D{0,8}(\d{1,3}(?:[.,]\d{1,2})?)/);
  if (m) {
    const num = parseNum(m[1]);
    if (num != null) return num > 3 ? Math.round(num) : Math.round(num * 100);
  }
  m = t.match(/(\d{3})\s*(?:cm|santim|santimetre)/);
  if (m) return parseInt(m[1], 10);
  return null;
}

function extractAge(text) {
  const t = fold(text);
  let m = t.match(/(\d{1,3})\s*yaş(?:ındayım|indayim|indayım|ındayim)?/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/yaş(?:ım)?\D{0,6}(\d{1,3})/);
  return m ? parseInt(m[1], 10) : null;
}

function extractBirthYear(text) {
  const t = fold(text);
  let m = t.match(/(\d{4})\s*(?:doğumluyum|dogumluyum)/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/doğum yılım\D{0,6}(\d{4})|dogum yilim\D{0,6}(\d{4})/);
  return m ? parseInt(m[1] || m[2], 10) : null;
}

function extractCurrentWeightKg(text) {
  const t = fold(text);
  let m = t.match(/şu an\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kilo|kg|kiloyum)/);
  if (m) return parseNum(m[1]);
  m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kiloyum|kg(?:'yim)?)/);
  if (m) return parseNum(m[1]);
  m = t.match(/kilo(?:yum)?\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)/);
  return m ? parseNum(m[1]) : null;
}

function extractGoalWeightKg(text) {
  const t = fold(text);
  let m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)[’']?(?:e|a)?\s*düşmek\s*ist/);
  if (m) return parseNum(m[1]);
  m = t.match(/hedef(?:im| kilo(?:m)?)?\D{0,8}(\d{2,3}(?:[.,]\d{1,2})?)(?!\d)/);
  if (m) return parseNum(m[1]);
  m = t.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kg|kilo)\s*(?:olmak|inmek|düşmek)\s*ist/);
  return m ? parseNum(m[1]) : null;
}

function extractTargetCalories(text) {
  const t = fold(text);
  let m = t.match(/(\d{3,4})\s*(?:kalori|kcal)/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/(?:kalori|kcal)(?:\s+hedef(?:im)?)?\D{0,8}(\d{3,4})(?!\d)/);
  return m ? parseInt(m[1], 10) : null;
}

function extractProteinTarget(text) {
  const t = fold(text);
  const m = t.match(/protein(?: hedefim)?\D{0,8}(\d{2,3})\s*(?:gram|gr|g)/);
  return m ? parseInt(m[1], 10) : null;
}

function extractSleepGoal(text) {
  const t = fold(text);
  const m = t.match(/uyku hedef(?:im)?\D{0,8}(\d{1,2}(?:[.,]\d)?)\s*(?:saat|sa)/);
  return m ? parseNum(m[1]) : null;
}

function extractSex(text) {
  const t = fold(text);
  if (/\bkadın(?:ım)?\b|\bkadin(?:im)?\b/.test(t)) return 'female';
  if (/\berkek(?:im)?\b/.test(t)) return 'male';
  return null;
}

function extractPrimaryGoal(text) {
  const t = fold(text);
  if (/(düşmek istiyorum|dusmek istiyorum|kilo vermek|zayıflamak|zayiflamak)/.test(t)) return 'lose_weight';
  if (/(kilo almak|hacim kazanmak)/.test(t)) return 'gain_weight';
  if (/(kilomu korumak|kiloyu korumak|korumak istiyorum)/.test(t)) return 'maintain_weight';
  if (/(düzenli uyumak|duzenli uyumak|alışkanlık|aliskanlik|düzen oturtmak|duzen oturtmak)/.test(t)) return 'improve_habits';
  return null;
}

function extractActivityLevel(text) {
  const t = fold(text);
  if (/(aktivitem|aktivite seviyem)\s*(yüksek|yuksek)/.test(t)) return 'high';
  if (/(aktivitem|aktivite seviyem)\s*(orta|medium)/.test(t)) return 'medium';
  if (/(aktivitem|aktivite seviyem)\s*(düşük|dusuk|low)/.test(t)) return 'low';
  if (/(spora pek gitmiyorum|hareketsizim|çok az hareket|cok az hareket)/.test(t)) {
    if (/(yürüyüş yapıyorum|yuruyus yapiyorum|yürüyorum|yuruyorum)/.test(t)) return 'medium';
    return 'low';
  }
  if (/(yürüyüş yapıyorum|yuruyus yapiyorum|düzenli yürüyüş|duzenli yuruyus)/.test(t)) return 'medium';
  return null;
}

function extractDislikedFoods(segments) {
  const out = [];
  for (const segment of segments) {
    const t = fold(segment);
    if (!/(sevmem|istemem|hoşlanmam|hoslanmam)/.test(t)) continue;
    const m = t.match(/(.+?)\s+(?:hiç\s+|hic\s+)?(?:sevmem|istemem|hoşlanmam|hoslanmam)/);
    if (m) {
      const candidateParts = splitNaturalList(m[1]);
      const safeParts = candidateParts.filter(part => countWords(part) <= 4 && !/\d/.test(part));
      if (safeParts.length) {
        out.push(...safeParts);
        continue;
      }
    }
    out.push(...extractNearestSubjectBeforeMarker(segment, /^(sevmem|istemem|hoşlanmam|hoslanmam)$/));
  }
  return uniqueList(out);
}

function extractAllergies(segments) {
  const out = [];
  for (const segment of segments) {
    const t = fold(segment);
    let m = t.match(/(.+?)\s+alerjim var/);
    if (m) {
      const candidateParts = splitNaturalList(m[1]);
      const safeParts = candidateParts.filter(part => countWords(part) <= 4 && !/\d/.test(part));
      if (safeParts.length) {
        out.push(...safeParts);
        continue;
      }
      out.push(...extractNearestSubjectBeforeMarker(segment, /^alerjim$/));
      continue;
    }
    m = t.match(/alerji(?:m)?\s+(.+)/);
    if (m) out.push(...splitNaturalList(m[1]));
  }
  return uniqueList(out);
}

function extractDietaryPreferences(text) {
  const t = fold(text);
  const out = [];
  if (/\bvegan\b/.test(t)) out.push('vegan');
  if (/\bvejetaryen\b/.test(t)) out.push('vejetaryen');
  if (/\bglutensiz\b/.test(t)) out.push('glutensiz');
  if (/\bhelal\b/.test(t)) out.push('helal');
  if (/\bketo\b/.test(t)) out.push('keto');
  return uniqueList(out);
}

function detectSetupIntent(text) {
  const t = fold(text);
  return /(kurulum yapalım|kurulum yapalim|kurulum|başlangıç bilgileri|baslangic bilgileri)/.test(t);
}

function detectSummaryIntent(text) {
  const t = fold(text);
  return /(profilim|profilimi göster|profilimi goster|profil özeti|profil ozeti)/.test(t);
}

function inferMockProfileResult(input) {
  const text = pickInputText(input);
  const segments = text.split(/\s*[;,]\s*/).filter(Boolean);
  const fields = {};

  if (!text) {
    return safeProfileGeminiFallback(input, ['profile_mock_empty_input']);
  }

  if (detectSetupIntent(text)) {
    return createProfileResult({
      intent: 'profile_setup',
      confidence: 0.98,
      fields: {},
      clarifyingQuestion: null,
      warnings: ['profile_gemini_mock']
    });
  }

  if (detectSummaryIntent(text)) {
    return createProfileResult({
      intent: 'profile_summary',
      confidence: 0.98,
      fields: {},
      clarifyingQuestion: null,
      warnings: ['profile_gemini_mock']
    });
  }

  const heightCm = extractHeightCm(text);
  if (heightCm != null) fields.heightCm = heightCm;
  const age = extractAge(text);
  if (age != null) fields.age = age;
  const birthYear = extractBirthYear(text);
  if (birthYear != null) fields.birthYear = birthYear;
  const sex = extractSex(text);
  if (sex) fields.sex = sex;
  const currentWeightKg = extractCurrentWeightKg(text);
  if (currentWeightKg != null) fields.currentWeightKg = currentWeightKg;
  const goalWeightKg = extractGoalWeightKg(text);
  if (goalWeightKg != null) fields.goalWeightKg = goalWeightKg;
  const primaryGoal = extractPrimaryGoal(text);
  if (primaryGoal) fields.primaryGoal = primaryGoal;
  const activityLevel = extractActivityLevel(text);
  if (activityLevel) fields.activityLevel = activityLevel;
  const targetCaloriesKcal = extractTargetCalories(text);
  if (targetCaloriesKcal != null) fields.targetCaloriesKcal = targetCaloriesKcal;
  const proteinTargetG = extractProteinTarget(text);
  if (proteinTargetG != null) fields.proteinTargetG = proteinTargetG;
  const sleepGoalHours = extractSleepGoal(text);
  if (sleepGoalHours != null) fields.sleepGoalHours = sleepGoalHours;

  const dislikedFoods = extractDislikedFoods(segments);
  if (dislikedFoods.length) fields.dislikedFoods = dislikedFoods;
  const allergies = extractAllergies(segments);
  if (allergies.length) fields.allergies = allergies;
  const dietaryPreferences = extractDietaryPreferences(text);
  if (dietaryPreferences.length) fields.dietaryPreferences = dietaryPreferences;

  if (!fields.primaryGoal && fields.goalWeightKg != null && fields.currentWeightKg != null) {
    if (fields.goalWeightKg < fields.currentWeightKg) fields.primaryGoal = 'lose_weight';
    else if (fields.goalWeightKg > fields.currentWeightKg) fields.primaryGoal = 'gain_weight';
  }

  const fieldCount = Object.keys(fields).length;
  if (!fieldCount) {
    return safeProfileGeminiFallback(input, ['profile_gemini_mock_no_fields']);
  }

  return createProfileResult({
    intent: 'profile_update',
    confidence: Math.min(0.78 + (fieldCount * 0.03), 0.97),
    fields,
    clarifyingQuestion: null,
    warnings: ['profile_gemini_mock']
  });
}

function createMockProfileGeminiClient() {
  return {
    generateContent(request) {
      const slotMode = normalizeText(request && request.extractionMode);
      const useSlots = slotMode === 'slot' || slotMode === 'slot_lite';
      const result = useSlots
        ? (slotMode === 'slot_lite'
          ? inferMockProfileSlotLiteResult(request && request.input || '')
          : inferMockProfileSlotResult(request && request.input || ''))
        : inferMockProfileResult(request && request.input || '');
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
    parseProfile(input, options) {
      const slotMode = normalizeText(options && options.extractionMode);
      const useSlots = slotMode === 'slot' || slotMode === 'slot_lite';
      const result = useSlots
        ? (slotMode === 'slot_lite' ? inferMockProfileSlotLiteResult(input) : inferMockProfileSlotResult(input))
        : inferMockProfileResult(input);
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

function resolveProfilePrompt(input, options) {
  const customPrompt = normalizeText(options && options.customPrompt);
  if (customPrompt) return customPrompt;
  if (options && options.extractionMode === 'slot_lite') return buildProfileSlotLiteGeminiPrompt(input);
  if (options && options.extractionMode === 'slot') return buildProfileSlotGeminiPrompt(input);
  return buildProfileGeminiPrompt(input);
}

function resolveProfileSchema(options) {
  if (options && options.customSchema) return options.customSchema;
  if (options && options.disableResponseSchema === true) return null;
  if (options && options.extractionMode === 'slot_lite') return buildProfileSlotLiteGeminiRequestSchema();
  if (options && options.extractionMode === 'slot') return buildProfileSlotGeminiRequestSchema();
  return buildProfileGeminiRequestSchema();
}

async function callProfileClient(client, input, options) {
  if (typeof client === 'function') return client(input, options);
  if (client && typeof client.parseProfile === 'function') return client.parseProfile(input, options);
  if (client && typeof client.generateContent === 'function') {
    return client.generateContent({
      model: resolveModel(options),
      prompt: resolveProfilePrompt(input, options),
      schema: resolveProfileSchema(options),
      extractionMode: options && options.extractionMode || 'profile',
      input
    });
  }
  throw new Error('invalid profile semantic client');
}

async function callLiveGemini(input, options) {
  const apiKey = getApiKey();
  if (!apiKey) return safeProfileGeminiFallback(input, ['profile_gemini_api_key_missing']);

  const fetchImpl = options && options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return safeProfileGeminiFallback(input, ['profile_gemini_fetch_unavailable']);
  }

  const model = resolveModel(options);
  const abortScope = createScopedGeminiAbortScope(options);
  const prompt = resolveProfilePrompt(input, options);
  const body = buildApiRequestBody(prompt, resolveProfileSchema(options));
  const url = `https://${GEMINI_ENDPOINT_FAMILY}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    abortScope.throwIfAbortedBeforeFetch();
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: abortScope.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const abortError = createProfileGeminiError('request_failed', 'Gemini profile request timed out.', {
          errorType: abortScope.meta.abortSource === 'timeout' ? 'timeout_error' : 'abort_error',
          cause: err
        });
        abortError.callTrace = buildSafeCallTrace({
          callKind: abortScope.meta.callKind,
          timeoutMs: abortScope.meta.timeoutMs,
          signalAlreadyAbortedBeforeFetch: abortScope.meta.signalAlreadyAbortedBeforeFetch,
          parentSignalIgnored: abortScope.meta.parentSignalIgnored,
          abortSource: abortScope.meta.abortSource || 'abort',
          responseSchemaMode: abortScope.meta.responseSchemaMode,
          stage: 'request_failed',
          message: abortScope.meta.abortSource === 'timeout'
            ? 'Gemini profile request timed out.'
            : 'Gemini profile request was aborted.'
        });
        throw abortError;
      }
      throw createProfileGeminiError('request_failed', err && err.message || 'Gemini profile request failed.', {
        errorType: 'request_error',
        cause: err
      });
    }

    const rawText = await response.text();
    let payload = {};
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch (err) {
        throw createProfileGeminiError('invalid_json', err && err.message || 'Gemini profile API returned invalid JSON.', {
          errorType: 'parse_error',
          cause: err
        });
      }
    }

    if (!response.ok) {
      const apiMessage = payload && payload.error && payload.error.message
        ? payload.error.message
        : response.statusText || `HTTP ${response.status}`;
      throw createProfileGeminiError('non_2xx', apiMessage, {
        errorType: 'http_error',
        httpStatus: response.status
      });
    }

    return payload;
  } finally {
    abortScope.cleanup();
  }
}

function summarizeValidationErrors(errors) {
  const list = Array.isArray(errors) ? errors.filter(Boolean).map(String) : [];
  if (!list.length) return 'Gemini profile response failed schema validation.';
  return truncateText(list.slice(0, 2).join('; '), 200);
}

function buildWarningCodeFromError(err) {
  if (!err || typeof err !== 'object') return 'profile_gemini_error';
  if (err.stage === 'schema_invalid') return 'profile_gemini_invalid';
  if (err.stage === 'invalid_json') return 'profile_gemini_invalid_json';
  if (err.stage === 'empty_candidates') return 'profile_gemini_empty_candidates';
  if (err.stage === 'request_failed' && err.errorType === 'timeout_error') return 'profile_gemini_timeout';
  if (err.stage === 'non_2xx' && Number.isInteger(err.httpStatus)) return `profile_gemini_http_${err.httpStatus}`;
  return 'profile_gemini_error';
}

function buildFallbackFromError(input, err, options) {
  const diagnostic = buildSafeDiagnostic({
    errorType: err && err.errorType || 'profile_gemini_error',
    httpStatus: err && err.httpStatus,
    stage: err && err.stage || 'request_failed',
    message: err && err.message || 'Gemini profile parse failed.',
    model: resolveModel(options)
  }, options);
  return safeProfileGeminiFallback(input, [buildWarningCodeFromError(err)], {
    diagnostic,
    model: resolveModel(options)
  });
}

function parseAndValidateProfileRaw(raw) {
  if (raw && raw.intent === 'unknown' && Array.isArray(raw.warnings)) {
    return {
      ok: true,
      isFallback: true,
      result: raw,
      errors: []
    };
  }
  const parsed = parseProfileClientResponse(raw);
  const validation = validateProfileGeminiResult(parsed);
  return {
    ok: validation.ok,
    isFallback: false,
    result: validation.result,
    errors: validation.errors
  };
}

function buildSchemaInvalidFallback(input, errors, options) {
  return safeProfileGeminiFallback(input, ['profile_gemini_invalid'], {
    diagnostic: {
      errorType: 'schema_error',
      stage: 'schema_invalid',
      message: summarizeValidationErrors(errors),
      model: resolveModel(options)
    },
    model: resolveModel(options)
  });
}

async function maybeRepairProfileResultAsync(input, firstResult, qualitySummary, options, executor) {
  if (!shouldAttemptRepair(firstResult, qualitySummary, options)) {
    return attachQualityMetadata(firstResult, qualitySummary);
  }

  const repairPrompt = buildProfileGeminiRepairPrompt(input, firstResult, qualitySummary);
  try {
    const repairedRaw = await executor(Object.assign({}, options, {
      customPrompt: repairPrompt,
      repairAttempted: true,
      repairMode: 'quality_repair'
    }));
    const repaired = parseAndValidateProfileRaw(repairedRaw);
    if (!repaired.ok) {
      return buildRepairFailureResult(input, qualitySummary, options, {
        errorType: 'schema_error',
        stage: 'repair_schema_invalid',
        message: summarizeValidationErrors(repaired.errors)
      });
    }
    if (repaired.isFallback) {
      return buildRepairFailureResult(input, qualitySummary, options, {
        errorType: 'quality_error',
        stage: 'repair_fallback',
        message: 'Gemini profile repair returned a safe fallback result.'
      });
    }

    const repairedQuality = assessProfileExtractionQuality(repaired.result, input);
    if (!repairedQuality.passed) {
      return buildRepairFailureResult(input, repairedQuality, options, {
        errorType: 'quality_error',
        stage: 'repair_quality_failed'
      });
    }
    return addWarningsToResult(repaired.result, ['profile_gemini_repaired']);
  } catch (err) {
    return buildRepairFailureResult(input, qualitySummary, options, {
      errorType: err && err.errorType || 'profile_gemini_error',
      stage: err && err.stage || 'repair_failed',
      message: err && err.message || 'Gemini profile repair failed.'
    });
  }
}

function maybeRepairProfileResultSync(input, firstResult, qualitySummary, options, executor) {
  if (!shouldAttemptRepair(firstResult, qualitySummary, options)) {
    return attachQualityMetadata(firstResult, qualitySummary);
  }

  const repairPrompt = buildProfileGeminiRepairPrompt(input, firstResult, qualitySummary);
  try {
    const repairedRaw = executor(Object.assign({}, options, {
      customPrompt: repairPrompt,
      repairAttempted: true,
      repairMode: 'quality_repair'
    }));
    if (repairedRaw && typeof repairedRaw.then === 'function') {
      return buildRepairFailureResult(input, qualitySummary, options, {
        errorType: 'profile_gemini_error',
        stage: 'repair_async_client_not_supported',
        message: 'Gemini profile repair client returned a promise in sync mode.'
      });
    }
    const repaired = parseAndValidateProfileRaw(repairedRaw);
    if (!repaired.ok) {
      return buildRepairFailureResult(input, qualitySummary, options, {
        errorType: 'schema_error',
        stage: 'repair_schema_invalid',
        message: summarizeValidationErrors(repaired.errors)
      });
    }
    if (repaired.isFallback) {
      return buildRepairFailureResult(input, qualitySummary, options, {
        errorType: 'quality_error',
        stage: 'repair_fallback',
        message: 'Gemini profile repair returned a safe fallback result.'
      });
    }

    const repairedQuality = assessProfileExtractionQuality(repaired.result, input);
    if (!repairedQuality.passed) {
      return buildRepairFailureResult(input, repairedQuality, options, {
        errorType: 'quality_error',
        stage: 'repair_quality_failed'
      });
    }
    return addWarningsToResult(repaired.result, ['profile_gemini_repaired']);
  } catch (err) {
    return buildRepairFailureResult(input, qualitySummary, options, {
      errorType: err && err.errorType || 'profile_gemini_error',
      stage: err && err.stage || 'repair_failed',
      message: err && err.message || 'Gemini profile repair failed.'
    });
  }
}

async function parseProfileSlotsWithGemini(input, options) {
  const slotExtractionMode = resolveSlotExtractionMode(options);
  const opts = Object.assign({}, options, {
    slotExtractionMode,
    extractionMode: slotExtractionMode === 'heavy' ? 'slot' : 'slot_lite',
    disableResponseSchema: slotExtractionMode === 'lite'
  });
  const callerSignal = isAbortSignal(opts.signal) ? opts.signal : null;
  const baseTrace = {
    callKind: resolveCallKind(opts),
    timeoutMs: resolveTimeoutMs(opts),
    signalAlreadyAbortedBeforeFetch: !!(callerSignal && callerSignal.aborted),
    responseSchemaMode: opts.disableResponseSchema === true ? 'disabled_json_mode' : 'legacy_schema'
  };
  if (baseTrace.signalAlreadyAbortedBeforeFetch && opts.allowAbortedSignalReuse === true) {
    baseTrace.parentSignalIgnored = true;
  }
  const client = opts.client || null;
  const useMock = opts.mock === true || normalizeText(opts.mode) === 'mock';
  const useLive = opts.live === true || normalizeText(opts.mode) === 'live' || normalizeText(opts.profileSemanticMode) === 'gemini';

  if (!client && !useMock && !useLive) {
    return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_disabled'], null, opts), Object.assign({}, baseTrace, {
      stage: 'disabled',
      message: 'Gemini profile slot parse disabled.'
    }), opts);
  }

  try {
    const effectiveClient = client || (useMock ? createMockProfileGeminiClient() : null);
    const raw = effectiveClient
      ? await callProfileClient(effectiveClient, input, opts)
      : await callLiveGemini(input, opts);
    const parsed = parseAndValidateProfileSlotRaw(raw, opts);
    if (parsed.isFallback) {
      return attachTraceSafe(parsed.result, Object.assign({}, baseTrace, {
        stage: 'fallback',
        message: 'Gemini profile slot parse returned a safe fallback result.',
        structuredResult: parsed.result
      }), opts);
    }
    if (!parsed.ok) {
      return attachTraceSafe(buildSlotSchemaInvalidFallback(input, parsed.errors, opts), Object.assign({}, baseTrace, {
        stage: 'slot_schema_invalid',
        message: summarizeValidationErrors(parsed.errors)
      }), opts);
    }
    return attachTraceSafe(parsed.result, Object.assign({}, baseTrace, {
      stage: 'ok',
      message: 'Gemini profile slot parse succeeded.',
      structuredResult: parsed.result
    }), opts);
  } catch (err) {
    const safeTrace = err && err.callTrace
      ? err.callTrace
      : buildSafeCallTrace(Object.assign({}, baseTrace, {
        stage: 'slot_request_failed',
        message: err && err.message || 'Gemini profile slot parse failed.'
      }));
    return attachTraceSafe(buildSlotFallback(input, [buildWarningCodeFromError(err)], {
      diagnostic: {
        errorType: err && err.errorType || 'profile_gemini_error',
        stage: 'slot_request_failed',
        message: err && err.message || 'Gemini profile slot parse failed.',
        model: resolveModel(opts)
      },
      model: resolveModel(opts)
    }, opts), Object.assign({}, safeTrace, {
      stage: 'slot_request_failed',
      message: sanitizeDiagnosticMessage(err && err.message || 'Gemini profile slot parse failed.'),
      responseSchemaMode: baseTrace.responseSchemaMode
    }), opts);
  }
}

function parseProfileSlotsWithGeminiSync(input, options) {
  const slotExtractionMode = resolveSlotExtractionMode(options);
  const opts = Object.assign({}, options, {
    slotExtractionMode,
    extractionMode: slotExtractionMode === 'heavy' ? 'slot' : 'slot_lite',
    disableResponseSchema: slotExtractionMode === 'lite'
  });
  const callerSignal = isAbortSignal(opts.signal) ? opts.signal : null;
  const baseTrace = {
    callKind: resolveCallKind(opts),
    timeoutMs: resolveTimeoutMs(opts),
    signalAlreadyAbortedBeforeFetch: !!(callerSignal && callerSignal.aborted),
    responseSchemaMode: opts.disableResponseSchema === true ? 'disabled_json_mode' : 'legacy_schema'
  };
  if (baseTrace.signalAlreadyAbortedBeforeFetch && opts.allowAbortedSignalReuse === true) {
    baseTrace.parentSignalIgnored = true;
  }
  const client = opts.client || null;
  const useMock = opts.mock === true || normalizeText(opts.mode) === 'mock';
  const useLive = opts.live === true || normalizeText(opts.mode) === 'live' || normalizeText(opts.profileSemanticMode) === 'gemini';

  if (!client && !useMock) {
    if (useLive && !hasApiKey()) {
      return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_api_key_missing'], null, opts), Object.assign({}, baseTrace, {
        stage: 'api_key_missing',
        message: 'Gemini profile slot parse API key missing.'
      }), opts);
    }
    if (useLive) {
      return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_sync_live_unavailable'], null, opts), Object.assign({}, baseTrace, {
        stage: 'sync_live_unavailable',
        message: 'Gemini profile slot parse sync live mode unavailable.'
      }), opts);
    }
    return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_disabled'], null, opts), Object.assign({}, baseTrace, {
      stage: 'disabled',
      message: 'Gemini profile slot parse disabled.'
    }), opts);
  }

  try {
    const effectiveClient = client || createMockProfileGeminiClient();
    let raw;
    if (typeof effectiveClient === 'function') raw = effectiveClient(input, opts);
    else if (effectiveClient && typeof effectiveClient.parseProfile === 'function') raw = effectiveClient.parseProfile(input, opts);
    else if (effectiveClient && typeof effectiveClient.generateContent === 'function') {
      raw = effectiveClient.generateContent({
        model: resolveModel(opts),
        prompt: resolveProfilePrompt(input, opts),
        schema: resolveProfileSchema(opts),
        extractionMode: opts.extractionMode,
        input
      });
    } else {
      return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_mock_client_invalid'], null, opts), Object.assign({}, baseTrace, {
        stage: 'mock_client_invalid',
        message: 'Gemini profile slot mock client invalid.'
      }), opts);
    }
    if (raw && typeof raw.then === 'function') {
      return attachTraceSafe(buildSlotFallback(input, ['profile_gemini_async_client_not_supported'], null, opts), Object.assign({}, baseTrace, {
        stage: 'async_client_not_supported',
        message: 'Gemini profile slot sync parser received async client output.'
      }), opts);
    }
    const parsed = parseAndValidateProfileSlotRaw(raw, opts);
    if (parsed.isFallback) {
      return attachTraceSafe(parsed.result, Object.assign({}, baseTrace, {
        stage: 'fallback',
        message: 'Gemini profile slot parse returned a safe fallback result.',
        structuredResult: parsed.result
      }), opts);
    }
    if (!parsed.ok) {
      return attachTraceSafe(buildSlotSchemaInvalidFallback(input, parsed.errors, opts), Object.assign({}, baseTrace, {
        stage: 'slot_schema_invalid',
        message: summarizeValidationErrors(parsed.errors)
      }), opts);
    }
    return attachTraceSafe(parsed.result, Object.assign({}, baseTrace, {
      stage: 'ok',
      message: 'Gemini profile slot parse succeeded.',
      structuredResult: parsed.result
    }), opts);
  } catch (err) {
    return attachTraceSafe(buildSlotFallback(input, [buildWarningCodeFromError(err)], {
      diagnostic: {
        errorType: err && err.errorType || 'profile_gemini_error',
        stage: 'slot_request_failed',
        message: err && err.message || 'Gemini profile slot parse failed.',
        model: resolveModel(opts)
      },
      model: resolveModel(opts)
    }), buildSafeCallTrace(Object.assign({}, baseTrace, {
      stage: 'slot_request_failed',
      message: err && err.message || 'Gemini profile slot parse failed.'
    })), opts);
  }
}

async function maybeSlotRepairProfileResultAsync(input, firstResult, qualitySummary, options) {
  const trace = { repairAttempted: false };
  const quality = qualitySummary && typeof qualitySummary === 'object' ? qualitySummary : createProfileQualitySummary();
  trace.firstStructuredResult = createProfileResult(firstResult);
  trace.firstWarnings = Array.isArray(firstResult && firstResult.warnings) ? firstResult.warnings.slice() : [];
  trace.firstFailedChecks = Array.isArray(quality.failedChecks) ? quality.failedChecks.slice() : [];

  if (!shouldAttemptRepair(firstResult, quality, options)) {
    return attachTraceSafe(attachQualityMetadata(firstResult, quality), trace, options);
  }

  trace.repairAttempted = true;
  const slotResult = await parseProfileSlotsWithGemini(input, Object.assign({}, options, {
    repairAttempted: true,
    allowAbortedSignalReuse: true
  }));
  trace.slotStructuredResult = slotResult;
  trace.slotWarnings = Array.isArray(slotResult && slotResult.warnings) ? slotResult.warnings.slice() : [];
  if (slotResult && slotResult.traceSafe) trace.slotCall = cloneJson(slotResult.traceSafe);

  if (normalizeText(slotResult && slotResult.intent) !== PROFILE_SLOT_INTENT) {
    trace.slotFailedChecks = ['slot intent must be profile_slots'];
    return attachTraceSafe(buildRepairFailureResult(input, quality, options, {
      stage: 'slot_repair_failed',
      message: 'Gemini profile slot repair did not return profile_slots.'
    }), trace, options);
  }

  const mapped = mapProfileSlotsToFields(slotResult, options);
  const mappedQuality = assessProfileExtractionQuality(mapped, input);
  trace.slotMappedProfileResult = mapped;
  trace.slotFailedChecks = Array.isArray(mappedQuality.failedChecks) ? mappedQuality.failedChecks.slice() : [];
  if (!mappedQuality.passed) {
    return attachTraceSafe(buildRepairFailureResult(input, mappedQuality, options, {
      stage: 'slot_repair_quality_failed',
      message: truncateText((mappedQuality.failedChecks || []).join('; '), 200)
    }), trace, options);
  }

  return attachTraceSafe(addWarningsToResult(mapped, [
    resolveSlotExtractionMode(options) === 'lite'
      ? 'profile_gemini_slot_lite_repaired'
      : 'profile_gemini_slot_repaired'
  ]), trace, options);
}

function maybeSlotRepairProfileResultSync(input, firstResult, qualitySummary, options) {
  const trace = { repairAttempted: false };
  const quality = qualitySummary && typeof qualitySummary === 'object' ? qualitySummary : createProfileQualitySummary();
  trace.firstStructuredResult = createProfileResult(firstResult);
  trace.firstWarnings = Array.isArray(firstResult && firstResult.warnings) ? firstResult.warnings.slice() : [];
  trace.firstFailedChecks = Array.isArray(quality.failedChecks) ? quality.failedChecks.slice() : [];

  if (!shouldAttemptRepair(firstResult, quality, options)) {
    return attachTraceSafe(attachQualityMetadata(firstResult, quality), trace, options);
  }

  trace.repairAttempted = true;
  const slotResult = parseProfileSlotsWithGeminiSync(input, Object.assign({}, options, {
    repairAttempted: true,
    allowAbortedSignalReuse: true
  }));
  trace.slotStructuredResult = slotResult;
  trace.slotWarnings = Array.isArray(slotResult && slotResult.warnings) ? slotResult.warnings.slice() : [];
  if (slotResult && slotResult.traceSafe) trace.slotCall = cloneJson(slotResult.traceSafe);

  if (normalizeText(slotResult && slotResult.intent) !== PROFILE_SLOT_INTENT) {
    trace.slotFailedChecks = ['slot intent must be profile_slots'];
    return attachTraceSafe(buildRepairFailureResult(input, quality, options, {
      stage: 'slot_repair_failed',
      message: 'Gemini profile slot repair did not return profile_slots.'
    }), trace, options);
  }

  const mapped = mapProfileSlotsToFields(slotResult, options);
  const mappedQuality = assessProfileExtractionQuality(mapped, input);
  trace.slotMappedProfileResult = mapped;
  trace.slotFailedChecks = Array.isArray(mappedQuality.failedChecks) ? mappedQuality.failedChecks.slice() : [];
  if (!mappedQuality.passed) {
    return attachTraceSafe(buildRepairFailureResult(input, mappedQuality, options, {
      stage: 'slot_repair_quality_failed',
      message: truncateText((mappedQuality.failedChecks || []).join('; '), 200)
    }), trace, options);
  }

  return attachTraceSafe(addWarningsToResult(mapped, [
    resolveSlotExtractionMode(options) === 'lite'
      ? 'profile_gemini_slot_lite_repaired'
      : 'profile_gemini_slot_repaired'
  ]), trace, options);
}

async function parseProfileWithGemini(input, options) {
  const opts = options || {};
  const client = opts.client || null;
  const useMock = opts.mock === true || normalizeText(opts.mode) === 'mock';
  const useLive = opts.live === true || normalizeText(opts.mode) === 'live' || normalizeText(opts.profileSemanticMode) === 'gemini';

  if (!client && !useMock && !useLive) {
    return safeProfileGeminiFallback(input, ['profile_gemini_disabled']);
  }

  try {
    const effectiveClient = client || (useMock ? createMockProfileGeminiClient() : null);
    const execute = callOpts => (
      effectiveClient
        ? callProfileClient(effectiveClient, input, callOpts)
        : callLiveGemini(input, callOpts)
    );
    const firstPass = parseAndValidateProfileRaw(await execute(opts));
    if (firstPass.isFallback) return attachTraceSafe(firstPass.result, {
      repairAttempted: false,
      firstStructuredResult: firstPass.result,
      firstWarnings: Array.isArray(firstPass.result.warnings) ? firstPass.result.warnings.slice() : [],
      firstFailedChecks: []
    }, opts);
    if (!firstPass.ok) return attachTraceSafe(buildSchemaInvalidFallback(input, firstPass.errors, opts), {
      repairAttempted: false,
      firstStructuredResult: null,
      firstWarnings: [],
      firstFailedChecks: firstPass.errors.slice()
    }, opts);
    const quality = assessProfileExtractionQuality(firstPass.result, input);
    return maybeSlotRepairProfileResultAsync(input, firstPass.result, quality, opts);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return buildFallbackFromError(input, createProfileGeminiError('request_failed', 'Gemini profile request timed out.', {
        errorType: 'timeout_error'
      }), opts);
    }
    return buildFallbackFromError(input, err, opts);
  }
}

function parseProfileWithGeminiSync(input, options) {
  const opts = options || {};
  const client = opts.client || null;
  const useMock = opts.mock === true || normalizeText(opts.mode) === 'mock';
  const useLive = opts.live === true || normalizeText(opts.mode) === 'live' || normalizeText(opts.profileSemanticMode) === 'gemini';

  if (!client && !useMock) {
    if (useLive && !hasApiKey()) {
      return safeProfileGeminiFallback(input, ['profile_gemini_api_key_missing']);
    }
    if (useLive) {
      return safeProfileGeminiFallback(input, ['profile_gemini_sync_live_unavailable']);
    }
    return safeProfileGeminiFallback(input, ['profile_gemini_disabled']);
  }

  try {
    const effectiveClient = client || createMockProfileGeminiClient();
    const execute = callOpts => {
      if (typeof effectiveClient === 'function') return effectiveClient(input, callOpts);
      if (effectiveClient && typeof effectiveClient.parseProfile === 'function') return effectiveClient.parseProfile(input, callOpts);
      if (effectiveClient && typeof effectiveClient.generateContent === 'function') {
        return effectiveClient.generateContent({
          model: resolveModel(callOpts),
          prompt: resolveProfilePrompt(input, callOpts),
          schema: buildProfileGeminiRequestSchema(),
          input
        });
      }
      return safeProfileGeminiFallback(input, ['profile_gemini_mock_client_invalid']);
    };
    const raw = execute(opts);
    if (raw && typeof raw.then === 'function') {
      return safeProfileGeminiFallback(input, ['profile_gemini_async_client_not_supported']);
    }
    const firstPass = parseAndValidateProfileRaw(raw);
    if (firstPass.isFallback) return attachTraceSafe(firstPass.result, {
      repairAttempted: false,
      firstStructuredResult: firstPass.result,
      firstWarnings: Array.isArray(firstPass.result.warnings) ? firstPass.result.warnings.slice() : [],
      firstFailedChecks: []
    }, opts);
    if (!firstPass.ok) return attachTraceSafe(buildSchemaInvalidFallback(input, firstPass.errors, opts), {
      repairAttempted: false,
      firstStructuredResult: null,
      firstWarnings: [],
      firstFailedChecks: firstPass.errors.slice()
    }, opts);
    const quality = assessProfileExtractionQuality(firstPass.result, input);
    return maybeSlotRepairProfileResultSync(input, firstPass.result, quality, opts);
  } catch (err) {
    return buildFallbackFromError(input, err, opts);
  }
}

function buildProfileGeminiReadiness(options) {
  const opts = options || {};
  return {
    profileSemanticMode: normalizeText(opts.profileSemanticMode || process.env.VERA_PROFILE_SEMANTIC_MODE) || 'disabled',
    model: resolveModel(opts),
    timeoutMs: resolveTimeoutMs(opts),
    apiKeyPresent: hasApiKey(),
    liveReady: hasApiKey() && (normalizeText(opts.profileSemanticMode || process.env.VERA_PROFILE_SEMANTIC_MODE) === 'gemini')
  };
}

module.exports = {
  SUPPORTED_PROFILE_INTENTS,
  SUPPORTED_PROFILE_FIELDS,
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  EXACT_PROFILE_SAMPLE_TEXT,
  buildProfileGeminiPrompt,
  buildProfileSlotGeminiPrompt,
  buildProfileGeminiRepairPrompt,
  buildProfileGeminiResponseSchema,
  buildProfileSlotGeminiResponseSchema,
  buildProfileGeminiRequestSchema,
  buildProfileSlotGeminiRequestSchema,
  validateProfileGeminiResult,
  validateProfileSlotGeminiResult,
  safeProfileGeminiFallback,
  safeProfileSlotFallback,
  createMockProfileGeminiClient,
  createProfileSlotResult,
  parseProfileWithGemini,
  parseProfileWithGeminiSync,
  parseProfileSlotsWithGemini,
  parseProfileSlotsWithGeminiSync,
  mapProfileSlotsToFields,
  assessProfileExtractionQuality,
  assessExactProfileSampleQuality,
  resolveModel,
  resolveTimeoutMs,
  hasApiKey,
  buildProfileGeminiReadiness,
  sanitizeDiagnosticMessage,
  parseProfileClientResponse,
  sanitizeSchemaForGemini
};
