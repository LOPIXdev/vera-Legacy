'use strict';

function safeToken(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized && /^[a-z0-9_:-]+$/.test(normalized) ? normalized : null;
}

function safeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function sanitizeLegacySemanticOwnerSignal(value) {
  const src = value && typeof value === 'object' ? value : {};
  return {
    available: src.available === true,
    mode: safeToken(src.mode) || null,
    intent_family: safeToken(src.intent_family) || null,
    user_action: safeToken(src.user_action) || null,
    validator_outcome: safeToken(src.validator_outcome) || null
  };
}

function sanitizeLegacyLifecycleShadowSignal(value) {
  const src = value && typeof value === 'object' ? value : {};
  return {
    stage: safeToken(src.stage) || null,
    reason_code: safeToken(src.reason_code) || null,
    no_write: safeBoolean(src.no_write)
  };
}

function decisionWouldWrite(decision) {
  if (!decision || typeof decision !== 'object') return false;
  return decision.write_policy === 'confirm_then_write_canonical'
    || decision.recommended_executor === 'write_confirmed_meal';
}

function normalizeExpectedScenario(expectation) {
  const src = expectation && typeof expectation === 'object' ? expectation : null;
  if (!src) return null;
  const classification = src.classification && typeof src.classification === 'object'
    ? src.classification
    : src;
  return {
    applicability: safeToken(src.applicability) || 'evaluate',
    expected_intent_family: safeToken(classification.expected_intent_family || classification.intent_family),
    expected_user_action: safeToken(classification.expected_user_action || classification.user_action),
    expected_target_relation: safeToken(classification.expected_target_relation || classification.target_relation),
    expected_recommended_executor: safeToken(classification.expected_recommended_executor || classification.recommended_executor),
    expected_write_policy: safeToken(classification.expected_write_policy || classification.write_policy),
    expected_would_write: safeBoolean(classification.expected_would_write),
    expected_validator_outcome: safeToken(classification.expected_validator_outcome || classification.validator_outcome)
  };
}

function matchScenario(expectation, decision, validation) {
  const expected = normalizeExpectedScenario(expectation);
  if (!expected) {
    return {
      match_status: 'not_evaluated',
      mismatch_reason: null
    };
  }
  if (expected.applicability !== 'evaluate') {
    return {
      match_status: 'not_evaluated',
      mismatch_reason: null
    };
  }
  if (!decision || typeof decision !== 'object') {
    return {
      match_status: 'unknown',
      mismatch_reason: 'missing_decision'
    };
  }
  const actual = {
    intent_family: safeToken(decision.intent_family),
    user_action: safeToken(decision.user_action),
    target_relation: safeToken(decision.target_relation),
    recommended_executor: safeToken(decision.recommended_executor),
    write_policy: safeToken(decision.write_policy),
    would_write: decisionWouldWrite(decision),
    validator_outcome: safeToken(validation && validation.outcome)
  };
  const comparableFields = [
    'expected_intent_family',
    'expected_user_action',
    'expected_target_relation',
    'expected_recommended_executor',
    'expected_write_policy',
    'expected_would_write',
    'expected_validator_outcome'
  ];
  const hasExpectedField = comparableFields.some(field => expected[field] !== null);
  if (!hasExpectedField) {
    return {
      match_status: 'unknown',
      mismatch_reason: 'missing_expected_classification'
    };
  }

  const mismatch = [];
  if (expected.expected_intent_family && expected.expected_intent_family !== actual.intent_family) mismatch.push('intent_family');
  if (expected.expected_user_action && expected.expected_user_action !== actual.user_action) mismatch.push('user_action');
  if (expected.expected_target_relation && expected.expected_target_relation !== actual.target_relation) mismatch.push('target_relation');
  if (expected.expected_recommended_executor && expected.expected_recommended_executor !== actual.recommended_executor) mismatch.push('recommended_executor');
  if (expected.expected_write_policy && expected.expected_write_policy !== actual.write_policy) mismatch.push('write_policy');
  if (expected.expected_would_write !== null && expected.expected_would_write !== actual.would_write) mismatch.push('would_write');
  if (expected.expected_validator_outcome && expected.expected_validator_outcome !== actual.validator_outcome) mismatch.push('validator_outcome');

  return mismatch.length === 0
    ? { match_status: 'match', mismatch_reason: null }
    : { match_status: 'mismatch', mismatch_reason: mismatch.join(',') };
}

function buildScorecard(options) {
  const src = options && typeof options === 'object' ? options : {};
  const decision = src.decision && typeof src.decision === 'object' ? src.decision : null;
  const validation = src.validation && typeof src.validation === 'object' ? src.validation : {};
  const scenarioMatch = matchScenario(src.expectedScenario, decision, validation);

  return {
    scenario_id: safeToken(src.scenario_id) || null,
    expected_scenario_label: safeToken(src.expected_scenario_label) || null,
    old_route: safeToken(src.old_route) || 'unknown',
    legacy_semantic_owner_signal: sanitizeLegacySemanticOwnerSignal(src.legacy_semantic_owner_signal),
    legacy_lifecycle_shadow_signal: sanitizeLegacyLifecycleShadowSignal(src.legacy_lifecycle_shadow_signal),
    s6_decision: {
      intent_family: decision ? decision.intent_family : null,
      user_action: decision ? decision.user_action : null
    },
    s6_target_relation: decision ? decision.target_relation : null,
    recommended_executor: decision ? safeToken(decision.recommended_executor) || null : null,
    write_policy: decision ? safeToken(decision.write_policy) || null : null,
    would_write: decisionWouldWrite(decision),
    validator_outcome: safeToken(validation.outcome) || 'not_evaluated',
    match_status: scenarioMatch.match_status,
    mismatch_reason: scenarioMatch.mismatch_reason,
    fallback_reason: safeToken(validation.fallback_reason) || null,
    mode: safeToken(src.mode) || 'off',
    shadow_only: typeof src.shadow_only === 'boolean' ? src.shadow_only : true
  };
}

module.exports = {
  buildScorecard,
  decisionWouldWrite
};
