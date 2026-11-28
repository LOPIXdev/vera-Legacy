'use strict';

const path = require('path');
const interactionCore = require('./interaction_core');

module.exports = {
  rootDir: path.resolve(__dirname, '..'),
  interactionCore,
  evaluateSemanticCapability: interactionCore.evaluateSemanticCapability,
  buildSemanticCapabilityInput: interactionCore.buildSemanticCapabilityInput,
  validateSemanticCapabilityDecision: interactionCore.validateSemanticCapabilityDecision,
  createSemanticCapabilityLlmAdapter: interactionCore.createSemanticCapabilityLlmAdapter,
  recordSemanticCapabilityShadowRuntime: interactionCore.recordSemanticCapabilityShadowRuntime,
  core: {
    messageProcessor: require('./core/message_processor'),
    intentRouter: require('./core/intent_router'),
    semanticParser: require('./core/semantic_parser.stub'),
    datastore: require('./core/datastore'),
    daily: require('./core/daily'),
    timeUtils: require('./core/time_utils'),
    validators: require('./core/validators'),
    responseBuilder: require('./core/response_builder')
  },
  modules: {
    profile: require('./modules/profile'),
    onboarding: require('./modules/onboarding'),
    auth: require('./modules/auth'),
    access: require('./modules/access'),
    nutrition: require('./modules/nutrition'),
    weight: require('./modules/weight'),
    activity: require('./modules/activity'),
    sleep: require('./modules/sleep'),
    meals: require('./modules/meals'),
    voice: require('./modules/voice'),
    reports: require('./modules/reports'),
    memory: require('./modules/memory'),
    recovery: require('./modules/recovery'),
    recommendations: require('./modules/recommendations'),
    safety: require('./modules/safety'),
    exportSchema: require('./modules/export_schema'),
    dietitianReview: require('./modules/dietitian_review')
  },
  llm: {
    mockMealParser: require('./llm/mock_meal_parser'),
    geminiAdapter: require('./llm/gemini_adapter.stub')
  },
  channels: {
    whatsapp: require('./channels/whatsapp_adapter'),
    whatsappStub: require('./channels/whatsapp_adapter.stub'),
    whatsappMedia: require('./channels/whatsapp_media.stub'),
    openclaw: require('./channels/openclaw_adapter.stub')
  }
};
