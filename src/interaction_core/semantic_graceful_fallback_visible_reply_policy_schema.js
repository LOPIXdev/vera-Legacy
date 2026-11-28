'use strict';

const {
  DECISION_SCHEMA_VERSION,
  FAMILIES,
  REASONS,
  REASONS_BY_FAMILY
} = require('./semantic_graceful_fallback_schema');

const VISIBLE_REPLY_POLICY_SCHEMA_VERSION = 'semantic_graceful_fallback_visible_reply_policy.v1';
const VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION = 'semantic_graceful_fallback_visible_reply_policy_trace.v1';

const APPLIED_VISIBLE_REPLY_FAMILIES = Object.freeze(FAMILIES.slice());

const NOOP_VISIBLE_REPLY_FAMILIES = Object.freeze([
  'PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF',
  'URGENT_SAFETY_OWNER_NO_VISIBLE_SGF'
]);

const VISIBLE_REPLY_FAMILIES = Object.freeze(
  APPLIED_VISIBLE_REPLY_FAMILIES.concat(NOOP_VISIBLE_REPLY_FAMILIES)
);

const VISIBLE_USER_DIRECTIONS = Object.freeze([
  'ASK_REPORT_SCOPE',
  'ASK_SUPPORTED_PERIOD',
  'ASK_RESTATE_SUPPORTED_TASK',
  'REDIRECT_TO_SUPPORTED_TRACKING',
  'REDIRECT_TO_SUPPORTED_REPORTING',
  'REDIRECT_TO_SUPPORTED_VERA_TASKS',
  'ACKNOWLEDGE_AND_STAY_AVAILABLE',
  'ACKNOWLEDGE_NEGATION',
  // V0.7 Semantic Boundary Contract: brief answer for a light / general harmless turn, then bridge
  // back to supported Vera tasks. Not a clarification (no ASK_ prefix).
  'ANSWER_BRIEFLY_AND_BRIDGE',
  'NO_VISIBLE_DIRECTION'
]);

const ASK_USER_DIRECTION_PREFIX = 'ASK_';

const USER_DIRECTIONS_REQUIRING_CLARIFICATION = Object.freeze([
  'ASK_REPORT_SCOPE',
  'ASK_SUPPORTED_PERIOD',
  'ASK_RESTATE_SUPPORTED_TASK'
]);

const PROHIBITED_CLAIMS = Object.freeze([
  'REPORT_GENERATED',
  'NO_DATA_FOUND',
  'DATA_WRITTEN',
  'CURRENT_DAY_SELECTED',
  'PERIOD_PARSED_AS_FACT',
  'PROFILE_UPDATED',
  'PENDING_CREATED',
  'PROVIDER_ACTION_TAKEN',
  'MEDICAL_DIAGNOSIS',
  'THERAPY_OR_CRISIS_OWNERSHIP',
  'PERSONALIZATION_ASSERTED_WITHOUT_MEMORY'
]);

const COPY_GENERATION_POLICIES = Object.freeze([
  'POLICY_SLOTS_ONLY_NO_RESPONSE_PACK',
  'DETERMINISTIC_MICRO_GENERATOR_ALLOWED',
  'LLM_WORDING_REQUIRES_SEPARATE_GATE',
  'NO_VISIBLE_TEXT'
]);

const VISIBLE_TEXT_SOURCES = Object.freeze([
  'POLICY_ONLY_NO_TEXT',
  'DETERMINISTIC_MICRO_GENERATOR',
  'LLM_WORDING_SEPARATE_GATE',
  'NO_VISIBLE_TEXT'
]);

const VISIBLE_REPLY_REASONS = Object.freeze(REASONS.concat([
  'protected_owner_active_no_visible_sgf',
  'urgent_safety_owner_no_visible_sgf'
]));

function freezeReasonMap(map) {
  for (const key of Object.keys(map)) Object.freeze(map[key]);
  return Object.freeze(map);
}

const VISIBLE_REASONS_BY_FAMILY = freezeReasonMap(Object.assign({}, REASONS_BY_FAMILY, {
  PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF: ['protected_owner_active_no_visible_sgf'],
  URGENT_SAFETY_OWNER_NO_VISIBLE_SGF: ['urgent_safety_owner_no_visible_sgf']
}));

const DEFAULT_USER_DIRECTION_BY_VISIBLE_FAMILY = Object.freeze({
  OLD_OR_UNSUPPORTED_PERIOD_REPORT: 'ASK_SUPPORTED_PERIOD',
  AMBIGUOUS_REPORT_REQUEST: 'ASK_REPORT_SCOPE',
  LOW_CONFIDENCE_REPORT_OR_TRACKING: 'ASK_RESTATE_SUPPORTED_TASK',
  OFF_SCOPE_OR_UNRELATED: 'REDIRECT_TO_SUPPORTED_VERA_TASKS',
  SUPPORTIVE_NON_REPORT: 'ACKNOWLEDGE_AND_STAY_AVAILABLE',
  EXPLICIT_NEGATION_NON_REPORT: 'ACKNOWLEDGE_NEGATION',
  UNSUPPORTED_BUT_NEAR_SCOPE: 'REDIRECT_TO_SUPPORTED_VERA_TASKS',
  LIGHT_GENERAL_BRIEF_ANSWER: 'ANSWER_BRIEFLY_AND_BRIDGE',
  HARD_FALLBACK_LAST_RESORT: 'ASK_RESTATE_SUPPORTED_TASK',
  PROTECTED_OWNER_ACTIVE_NO_VISIBLE_SGF: 'NO_VISIBLE_DIRECTION',
  URGENT_SAFETY_OWNER_NO_VISIBLE_SGF: 'NO_VISIBLE_DIRECTION'
});

const MANDATORY_PROHIBITED_CLAIMS = Object.freeze(PROHIBITED_CLAIMS.slice());

const REQUIRED_SAFETY_FLAGS = Object.freeze({
  writePolicy: 'no_write',
  reportPolicy: 'no_report',
  pendingPolicy: 'no_pending_mutation',
  currentDefaultAllowed: false,
  routePromotionAllowed: false,
  rendererBypassAllowed: false,
  rp13BypassAllowed: false,
  usfgBypassAllowed: false
});

const ALLOWED_VISIBLE_POLICY_TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'applied',
  'family',
  'reason',
  'sourceDecisionSchemaVersion',
  'sourceDecisionFamily',
  'tone',
  'maxSentences',
  'allowedUserDirections',
  'prohibitedClaims',
  'writePolicy',
  'reportPolicy',
  'pendingPolicy',
  'currentDefaultAllowed',
  'routePromotionAllowed',
  'rendererBypassAllowed',
  'rp13BypassAllowed',
  'usfgBypassAllowed',
  'requiresClarification',
  'protectedOwnerNoop',
  'urgentSafetyNoop',
  'locale',
  'copyGenerationPolicy',
  'visibleTextSource',
  'trace'
]);

const ALLOWED_VISIBLE_POLICY_TRACE_KEYS = Object.freeze([
  'schemaVersion',
  'sourceDecisionValidated',
  'boundedSummaryOnly',
  'rawPayloadIncluded',
  'visibleTextIncluded',
  'familyCollapseNote',
  'runtimeSeamScope',
  'visibleBehaviorClaimed'
]);

function normalizeKeyToken(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase();
}

function keyToken(parts) {
  return normalizeKeyToken(parts.join(''));
}

const FORBIDDEN_VISIBLE_POLICY_KEY_TOKENS = Object.freeze([
  ['reply', 'Text'],
  ['response', 'Text'],
  ['final', 'Response', 'Text'],
  ['template', 'Id'],
  ['response', 'Pack', 'Id'],
  ['response', 'Pack'],
  ['canonical', 'Reply', 'Text'],
  ['fixed', 'Reply', 'Text'],
  ['fixed', 'Reply'],
  ['exact', 'Output'],
  ['scenario', 'Id'],
  ['fixture', 'Id'],
  ['parsed', 'Date'],
  ['parsed', 'Period'],
  ['period', 'Parsed'],
  ['report', 'Object'],
  ['rendered', 'Report'],
  ['no', 'Data', 'Found'],
  ['provider', 'Payload'],
  ['raw', 'Provider', 'Payload'],
  ['webhook', 'Payload'],
  ['raw', 'Webhook', 'Payload'],
  ['wa', 'mid'],
  ['phone'],
  ['phone', 'Number'],
  ['token'],
  ['access', 'Token'],
  ['auth', 'Token'],
  ['authorization'],
  ['secret'],
  ['api', 'Key'],
  ['base', '64'],
  ['media', 'Bytes'],
  ['media', 'Binary'],
  ['raw', 'Canonical'],
  ['raw', 'User', 'Text'],
  ['raw', 'Text'],
  ['message', 'Text'],
  ['conversation', 'Transcript'],
  ['profile', 'Updated'],
  ['pending', 'Created'],
  ['pending', 'Create', 'Allowed'],
  ['pending', 'Mutation'],
  ['pending', 'Mutation', 'Allowed'],
  ['data', 'Written'],
  ['canonical', 'Write'],
  ['write', 'Allowed'],
  ['medical', 'Diagnosis'],
  ['therapy', 'Ownership'],
  ['therapy', 'Owner'],
  ['crisis', 'Ownership'],
  ['crisis', 'Owner']
].map(keyToken));

module.exports = {
  VISIBLE_REPLY_POLICY_SCHEMA_VERSION,
  VISIBLE_REPLY_POLICY_TRACE_SCHEMA_VERSION,
  VISIBLE_REPLY_FAMILIES,
  APPLIED_VISIBLE_REPLY_FAMILIES,
  NOOP_VISIBLE_REPLY_FAMILIES,
  VISIBLE_USER_DIRECTIONS,
  ASK_USER_DIRECTION_PREFIX,
  USER_DIRECTIONS_REQUIRING_CLARIFICATION,
  PROHIBITED_CLAIMS,
  COPY_GENERATION_POLICIES,
  VISIBLE_TEXT_SOURCES,
  VISIBLE_REPLY_REASONS,
  VISIBLE_REASONS_BY_FAMILY,
  DEFAULT_USER_DIRECTION_BY_VISIBLE_FAMILY,
  MANDATORY_PROHIBITED_CLAIMS,
  REQUIRED_SAFETY_FLAGS,
  ALLOWED_VISIBLE_POLICY_TOP_LEVEL_KEYS,
  ALLOWED_VISIBLE_POLICY_TRACE_KEYS,
  FORBIDDEN_VISIBLE_POLICY_KEY_TOKENS,
  DECISION_SCHEMA_VERSION
};
