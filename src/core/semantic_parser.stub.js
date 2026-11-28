'use strict';

const mealSemantic = require('./meal_semantic_intake');
const semanticIntake = require('./semantic_intake');

// VERA semantic parser stub.
//
// FUTURE PLAN:
//   This module will eventually route arbitrary user text through Gemini 2.5
//   Flash (with Flash-Lite for cheap classification) and return a structured
//   intent object the same shape as below. V0.1 is deterministic-only; this
//   stub exists so feature modules can already depend on the interface.
//
// In V0.1 we never call any external API. The deterministic regex-based
// intent_router is responsible for all real behavior. This stub returns a
// neutral 'fallback' so the router can chain it as a last attempt.
//
// Router-facing returned shape:
//   {
//     intent: string,
//     confidence: number in [0, 1],
//     entities: object,
//     needsClarification: boolean,
//     clarificationQuestion: string | null,
//     backend: 'semantic_intake_stub',
//     semanticResult: { ...structured result... }
//   }

function mapIntentForRouter(intentName) {
  if (intentName === 'recovery') return 'cheat_recovery';
  return intentName;
}

function buildMealEntities(mealResult, ctx) {
  if (mealResult.intent !== 'meal_log') {
    return {
      mealSemantic: mealResult,
      correction: mealResult.correction || null,
      targetHint: mealResult.targetHint || null
    };
  }
  const mode = mealSemantic.resolveMealSemanticMode({
    mealSemanticMode: ctx && ctx.mealSemanticMode
  });
  return {
    parsed: mealSemantic.mealResultToRecord(mealResult, mode),
    mealSemantic: mealResult
  };
}

function toRouteResult(structured, ctx) {
  const primaryIntent = structured.intents[0];
  if (!primaryIntent || primaryIntent.intent === 'fallback') {
    return {
      intent: 'fallback',
      confidence: primaryIntent ? primaryIntent.confidence : 0,
      entities: {},
      needsClarification: structured.needsClarification,
      clarificationQuestion: structured.clarificationQuestion,
      backend: 'semantic_intake_stub',
      semanticResult: structured
    };
  }

  const routerIntent = mapIntentForRouter(primaryIntent.intent);
  let entities = primaryIntent.entities || {};
  if (primaryIntent.intent === 'meal_log') {
    entities = buildMealEntities(primaryIntent, ctx);
    if (!entities) {
      return {
        intent: 'fallback',
        confidence: 0,
        entities: {},
        needsClarification: true,
        clarificationQuestion: 'Yemegi kaydetmek icin biraz daha net yazar misin?',
        backend: 'semantic_intake_stub',
        semanticResult: structured
      };
    }
  }

  return {
    intent: routerIntent,
    confidence: primaryIntent.confidence,
    entities,
    needsClarification: structured.needsClarification || primaryIntent.needsClarification,
    clarificationQuestion: structured.clarificationQuestion || primaryIntent.clarificationQuestion,
    backend: 'semantic_intake_stub',
    semanticResult: structured
  };
}

function toMealRouteResult(mealResult, ctx) {
  return {
    intent: mealResult.intent,
    confidence: mealResult.confidence,
    entities: buildMealEntities(mealResult, ctx),
    needsClarification: mealResult.needsClarification,
    clarificationQuestion: mealResult.clarificationQuestion,
    backend: 'meal_semantic_intake',
    semanticResult: mealResult
  };
}

function toMealFallbackRouteResult(mealResult) {
  return {
    intent: 'fallback',
    confidence: mealResult.confidence || 0,
    entities: {},
    needsClarification: !!mealResult.needsClarification,
    clarificationQuestion: mealResult.clarificationQuestion || null,
    backend: 'meal_semantic_intake',
    semanticResult: mealResult
  };
}

function buildMealParseOptions(ctx) {
  return {
    mealSemanticMode: ctx && ctx.mealSemanticMode,
    rootDir: ctx && ctx.rootDir,
    mealGeminiClient: ctx && ctx.mealGeminiClient,
    geminiClient: ctx && ctx.mealGeminiClient,
    hasActivePendingMealAction: !!(ctx && ctx.hasActivePendingMealAction)
  };
}

function finalizeMealFirstParse(input, ctx, mealResult) {
  const mealValidation = mealSemantic.validateMealSemanticResult(mealResult, {
    input,
    rootDir: ctx && ctx.rootDir
  });
  if (mealValidation.ok && mealValidation.result.intent !== 'fallback') {
    return toMealRouteResult(mealValidation.result, ctx);
  }
  if (mealValidation.ok && (mealValidation.result.needsClarification || mealValidation.result.clarificationQuestion)) {
    return toMealFallbackRouteResult(mealValidation.result);
  }

  const semanticMode = ctx && ctx.semanticMode;
  const structured = semanticIntake.parseSemanticInput(input, {
    mode: semanticMode ? undefined : 'local_only',
    semanticMode,
    geminiClient: ctx && ctx.geminiClient,
    disableMealDetection: true
  });
  const validation = semanticIntake.validateSemanticResult(structured);
  if (!validation.ok) {
    return {
      intent: 'fallback',
      confidence: 0,
      entities: {},
      needsClarification: false,
      clarificationQuestion: null,
      backend: 'semantic_intake_stub',
      semanticResult: semanticIntake.createSemanticIntentResult({
        ok: true,
        mode: 'local_heuristic',
        intents: [semanticIntake.createSemanticIntent({ intent: 'fallback', confidence: 0 })],
        warnings: validation.errors
      })
    };
  }

  return toRouteResult(structured, ctx);
}

function parse(input, ctx) {
  const mealResult = mealSemantic.parseMealSemanticInput(input, buildMealParseOptions(ctx));
  return finalizeMealFirstParse(input, ctx, mealResult);
}

async function parseAsync(input, ctx) {
  const mealResult = await mealSemantic.parseMealSemanticInputAsync(input, buildMealParseOptions(ctx));
  return finalizeMealFirstParse(input, ctx, mealResult);
}

function parseStructured(input, options) {
  return semanticIntake.parseSemanticInput(input, options);
}

function describeFutureInterface() {
  return {
    expectedReturnShape: {
      ok: true,
      mode: 'local_heuristic | future_gemini',
      intents: [
        {
          intent: 'meal_log | nutrition_question | weight_log | ...',
          confidence: 0.0,
          entities: {},
          needsClarification: false,
          clarificationQuestion: null
        }
      ],
      needsClarification: false,
      clarificationQuestion: null,
      warnings: []
    },
    rules: [
      'Semantic parsing must return structured JSON only.',
      'The deterministic VERA core remains responsible for validation, writes, and calculations.',
      'Live Gemini calls stay disabled in V0.1.'
    ]
  };
}

module.exports = { parse, parseAsync, parseStructured, describeFutureInterface };
