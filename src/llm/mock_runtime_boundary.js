'use strict';

// MOCK_BOUNDARY:
// Mock parsers, analyzers, and transcribers in src/llm are compatibility,
// test, and local fallback boundaries only.
// They are not production semantic truth.
// Do not expand food lists, phrase lists, alias maps, caption maps, or mock
// transcript catalogs here.
// Do not use these mock surfaces to solve real user-understanding bugs.
// New semantic understanding must go through the central semantic owner schema.
// The deterministic executor remains the safety/write gate for canonical data
// and pending-action effects.

const MOCK_BOUNDARY_TEXT = [
  'Mock parsers/analyzers/transcribers are compatibility, test, and local fallback boundaries.',
  'They are not production semantic truth.',
  'Do not expand food/phrase lists here.',
  'Do not use these mock surfaces to solve real user-understanding bugs.',
  'New semantic understanding must go through the central semantic owner schema.',
  'The deterministic executor remains the safety/write gate.'
].join('\n');

const REQUIRED_WORDING = [
  'not production semantic truth',
  'do not expand',
  'semantic owner'
];

const TARGET_MARKERS = {
  mockMealParser: 'MOCK_BOUNDARY: alias/template parsing is a mock compatibility boundary.',
  geminiTextInfer: 'MOCK_BOUNDARY: inferMockResult is a compatibility/test/local fallback shim.',
  geminiTextClient: 'MOCK_BOUNDARY: createMockGeminiClient preserves compatibility/test behavior only.',
  foodAnalyzerFixtures: 'MOCK_BOUNDARY: KNOWN_MEALS, DEFAULT_MOCK_FOOD_SCENE, and CAPTION_MAP are compatibility/test/local fallback fixtures.',
  foodAnalyzerClient: 'MOCK_BOUNDARY: createMockVisionClient is a narrow compatibility/local mock boundary.',
  voiceTranscripts: 'MOCK_BOUNDARY: MOCK_TRANSCRIPTS is a deterministic compatibility/test transcript catalog.',
  voicePicker: 'MOCK_BOUNDARY: pickMockTranscript selects from the fixed mock transcript boundary only.'
};

const PROTECTED_FILE_SIGNATURES = {
  'src/core/semantic_intake.js': 'f827cd66eba179b067a33c28ff4d932c8cc41e80aed4fc5e9415554ad6f8da22',
  'src/core/meal_semantic_intake.js': 'c7049a2265984617223384baa256a849dc5dfd55567be6bcfd3984cc5f326aa3',
  'src/core/intent_router.js': 'da1ad53fb70c4344817b925869cd63110f2fe358a5c46e63e3bc60e48bfe7eab',
  'src/core/pending_reply_understanding.js': '6cc51d0e36fcee79718717dab91c55e98e05fe7b84bf92ac442033043f25cac2',
  'src/core/message_processor.js': '6dc6e748750b4f0d8ae9f21e9a829f10957bf1a069e7ef70a24910fe0249290a',
  'src/interaction_core/semantic_owner/takeover_modes.js': 'fee1bfd8535a3a4770506ef4766b747de36836b3bee2b9c461c9be1bbd00edc0',
  'src/interaction_core/semantic_owner/shadow_runtime.js': 'aa55485fa1610837ea5b08bdf11d29c526d45a7bf3660bed2afd8a0aa2543fd8',
  'src/interaction_core/semantic_owner/shadow_owner.js': '468a1a6ee5e318da9134fcc3b39ea40bd72f33c699f0d564eeb2773046b62422',
  'src/interaction_core/semantic_owner/shadow_summary.js': '90a5137d71f23c4060854cc967e7971e48baeceb78bd960974df1f265ebfe8f0',
  'src/interaction_core/semantic_owner/decision_schema.js': 'ef3697df6e16ab8175921bfc3cc61167a77055f2c448cb894195c14e026ed693',
  'src/interaction_core/semantic_owner/executor_contract.js': 'f9c8a1e41708471bf0ec8bf77a4a3da8362ed6420ab710c1e359ad79d6a84db9',
  'src/interaction_core/semantic_owner/candidate_targets.js': 'f3c5428fab896803a776820a2980758167602a7a80f11297f07ba145db014357'
};

const PROTECTED_ENV_METADATA = {
  path: '/etc/vera/vera.env',
  modeOctal: 0o600,
  owner: 'root',
  group: 'root',
  sizeBytes: 1914
};

const FIXTURE_BASELINES = {
  mealTypeKeywords: ['breakfast', 'lunch', 'dinner', 'snack'],
  knownMealKeys: [
    'izgara kofte',
    'karisik salata',
    'karniyarik',
    'mercimek corbasi',
    'sebzeli makarna',
    'tavuk pilav',
    'yogurtlu doner'
  ],
  captionMeals: [
    'tavuk pilav',
    'mercimek corbasi',
    'izgara kofte',
    'sebzeli makarna',
    'karisik salata',
    'yogurtlu doner',
    'karniyarik'
  ],
  mockTranscriptKeys: [
    'activity',
    'default',
    'meal',
    'profile',
    'report',
    'sleep_end',
    'sleep_start',
    'weight'
  ]
};

module.exports = {
  MOCK_BOUNDARY_TEXT,
  REQUIRED_WORDING,
  TARGET_MARKERS,
  PROTECTED_FILE_SIGNATURES,
  PROTECTED_ENV_METADATA,
  FIXTURE_BASELINES
};
