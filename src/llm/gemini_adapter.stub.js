'use strict';

// Gemini adapter — STUB ONLY in V0.1.
//
// Future plan:
//   - Default production LLM for VERA will be Gemini 2.5 Flash.
//     It will handle natural meal parsing, recommendations, recovery
//     planning, report wording, and user-facing Turkish responses.
//   - Gemini 2.5 Flash-Lite may later be used for cheap routing /
//     classification (very short prompts, low-stakes intent disambiguation).
//   - Gemini 2.5 Pro may later be used only for occasional deep dietitian-
//     review reports where higher reasoning depth is worth the cost.
//
// V0.1 rules:
//   - DO NOT call any Gemini API.
//   - DO NOT add real model credentials, API keys, or environment secrets.
//   - DO NOT make network requests.
//   - Only document the future interface here.
//
// The `complete()` and `classifyIntent()` functions intentionally throw if
// invoked, so any future code path that accidentally tries to call them in
// V0.1 will fail loudly instead of silently doing nothing.

function complete(/* { systemPrompt, userText, model, temperature } */) {
  throw new Error('gemini_adapter.stub: live Gemini calls are disabled in VERA V0.1');
}

function classifyIntent(/* { text, candidates } */) {
  throw new Error('gemini_adapter.stub: live Gemini calls are disabled in VERA V0.1');
}

function describeFutureInterface() {
  return {
    defaultModel: 'gemini-2.5-flash',
    cheapModel: 'gemini-2.5-flash-lite',
    deepReviewModel: 'gemini-2.5-pro',
    expectedFunctions: ['complete(opts)', 'classifyIntent(opts)', 'parseSemanticIntents(opts)', 'parseMeal(opts)'],
    expectedReturns: {
      complete: 'string',
      classifyIntent: '{ intent: string, confidence: number, entities: object }',
      parseSemanticIntents: '{ ok: boolean, mode: string, intents: [], needsClarification: boolean, clarificationQuestion: string | null, warnings: [] }',
      parseMeal: '{ matched: boolean, items: [], totalKcal: number, ... }'
    },
    notes: [
      'Implementations must respect config/model_policy.json.',
      'Implementations must NOT log raw API keys or secrets.',
      'Implementations must return structured JSON only; they must never write canonical files directly.',
      'Implementations must safely fall back to deterministic logic when API is unavailable.'
    ]
  };
}

module.exports = { complete, classifyIntent, describeFutureInterface };
