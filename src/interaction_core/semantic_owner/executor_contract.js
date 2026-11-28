'use strict';

const { validateDecision } = require('./decision_schema');
const {
  findCandidateTargetBySyntheticId,
  isActivePendingTargetOpen,
  isSafeLatestCanonicalMealTarget,
  validateCandidateTargets
} = require('./candidate_targets');

const CONTRACT_SCHEMA_VERSION = 'semantic_owner.executor_contract.s4d1.v1';
const MAX_NON_CANONICAL_WRITE_INTENTS = new Set(['no_write', 'state_only', 'pending_only']);
const DISALLOWED_FIRST_TAKEOVER_RELATIONS = new Set([
  'active_question',
  'latest_photo_pending',
  'new_request'
]);
const DISALLOWED_FIRST_TAKEOVER_INTENTS = new Set([
  'advisory',
  'conversation',
  'photo',
  'pending_reply',
  'meal'
]);
const NON_OWNED_AUTHORITIES = Object.freeze([
  'local_cancel',
  'global_opt_out',
  'positive_energy_validation'
]);
const CONTRACT_RULES = Object.freeze({
  report: Object.freeze({
    noMutation: true,
    preservesActivePending: true,
    preservesActiveQuestion: true,
    allowsCanonicalWrite: false
  }),
  correction_active_pending: Object.freeze({
    allowsCanonicalWrite: false,
    requiresDeterministicValidation: true
  }),
  correction_latest_canonical: Object.freeze({
    allowsCanonicalWrite: false,
    requiresDeterministicApplyFlow: true,
    requiresConfirmation: true
  }),
  correction_ambiguous: Object.freeze({
    allowsCanonicalWrite: false,
    createsWriteReadyState: false
  })
});

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pushError(errors, condition, message) {
  if (!condition) errors.push(message);
}

function resolveTarget(decision, candidateTargets) {
  if (!decision || !decision.targetRef || typeof decision.targetRef.syntheticId !== 'string') return null;
  return findCandidateTargetBySyntheticId(candidateTargets, decision.targetRef.syntheticId);
}

function extractEnergyCandidate(decision) {
  if (!isPlainObject(decision)) return undefined;
  if (isPlainObject(decision.correctionUpdate) && Object.prototype.hasOwnProperty.call(decision.correctionUpdate, 'energyKcal')) {
    return decision.correctionUpdate.energyKcal;
  }
  if (isPlainObject(decision.slots) && Object.prototype.hasOwnProperty.call(decision.slots, 'energyKcal')) {
    return decision.slots.energyKcal;
  }
  return undefined;
}

function validateBaseContext(decision, options) {
  const errors = [];
  const candidateTargets = Array.isArray(options && options.candidateTargets) ? options.candidateTargets : [];
  const decisionValidation = validateDecision(decision);
  if (!decisionValidation.ok) {
    errors.push.apply(errors, decisionValidation.errors);
  }
  const targetValidation = validateCandidateTargets(candidateTargets);
  if (!targetValidation.ok) {
    errors.push.apply(errors, targetValidation.errors);
  }

  if (decision && (decision.userActionType === 'cancel' || (Array.isArray(decision.safetyFlags) && decision.safetyFlags.includes('global_opt_out_requested')))) {
    errors.push('S4D.1 executor contract does not own local cancel or global opt-out authority');
  }

  const energyCandidate = extractEnergyCandidate(decision);
  if (energyCandidate === 0 || energyCandidate === null) {
    pushError(
      errors,
      Array.isArray(decision.safetyFlags) && decision.safetyFlags.includes('requires_positive_energy_validation'),
      'requires_positive_energy_validation cannot be bypassed'
    );
    pushError(
      errors,
      decision.writeIntent !== 'deferred_write_candidate',
      'invalid or zero estimates remain executor-blocked'
    );
  }

  return { errors, candidateTargets };
}

function rejectDisallowedScope(decision, errors) {
  if (DISALLOWED_FIRST_TAKEOVER_INTENTS.has(decision.intentFamily)) {
    errors.push('intentFamily is outside first-takeover scope');
  }
  if (decision.intentFamily === 'meal_correction' && DISALLOWED_FIRST_TAKEOVER_RELATIONS.has(decision.targetRelation)) {
    errors.push('targetRelation is outside first-takeover correction scope');
  }
  if (decision.intentFamily === 'meal_correction' && decision.targetRelation === 'new_request') {
    errors.push('new_request meal_correction takeover is out of scope');
  }
}

function validateReportTakeover(decision) {
  const errors = [];
  pushError(errors, decision.intentFamily === 'report', 'report takeover requires intentFamily=report');
  pushError(errors, decision.userActionType === 'ask_report', 'report takeover requires userActionType=ask_report');
  pushError(errors, decision.targetRelation === 'none', 'report takeover requires targetRelation=none');
  pushError(errors, decision.writeIntent === 'no_write', 'report takeover requires writeIntent=no_write');
  pushError(errors, decision.recommendedExecutor === 'report_executor', 'report takeover requires recommendedExecutor=report_executor');
  pushError(errors, decision.requiresConfirmation === false, 'report takeover must be no-mutation');
  pushError(errors, decision.targetRef === null, 'report takeover cannot bind a mutable local target');

  return {
    ok: errors.length === 0,
    contractType: 'report',
    errors,
    metadata: CONTRACT_RULES.report
  };
}

function validateActivePendingCorrection(decision, options, candidateTargets) {
  const errors = [];
  const target = resolveTarget(decision, candidateTargets);

  pushError(errors, decision.intentFamily === 'meal_correction', 'active pending correction requires intentFamily=meal_correction');
  pushError(errors, decision.userActionType === 'correct', 'active pending correction requires userActionType=correct');
  pushError(errors, decision.targetRelation === 'active_pending', 'active pending correction requires targetRelation=active_pending');
  pushError(errors, decision.recommendedExecutor === 'meal_executor', 'active pending correction requires recommendedExecutor=meal_executor');
  pushError(errors, MAX_NON_CANONICAL_WRITE_INTENTS.has(decision.writeIntent), 'active pending correction cannot be write-ready');
  pushError(errors, decision.writeIntent !== 'deferred_write_candidate', 'active pending correction must not canonical-write directly');
  pushError(errors, !!target, 'active pending correction requires a valid active_pending candidate target');
  pushError(errors, !target || isActivePendingTargetOpen(target), 'active pending target must stay active and not stale');

  if (target) {
    pushError(errors, target.relation === 'active_pending', 'candidate target relation must be active_pending');
  }

  if (isPlainObject(options) && options.pendingTargetState === 'stale') {
    errors.push('active pending target must stay active and not stale');
  }

  return {
    ok: errors.length === 0,
    contractType: 'correction_active_pending',
    errors,
    metadata: CONTRACT_RULES.correction_active_pending
  };
}

function validateLatestCanonicalCorrection(decision, candidateTargets) {
  const errors = [];
  const target = resolveTarget(decision, candidateTargets);

  pushError(errors, decision.intentFamily === 'meal_correction', 'latest canonical correction requires intentFamily=meal_correction');
  pushError(errors, decision.userActionType === 'correct', 'latest canonical correction requires userActionType=correct');
  pushError(errors, decision.targetRelation === 'latest_canonical_meal', 'latest canonical correction requires targetRelation=latest_canonical_meal');
  pushError(errors, !!target, 'latest canonical correction requires a safe latest canonical meal candidate target');
  pushError(errors, !target || isSafeLatestCanonicalMealTarget(target), 'latest canonical correction rejects stale/deleted/unsafe target summaries');
  pushError(errors, decision.requiresConfirmation === true, 'latest canonical correction must require deterministic confirmation/apply flow');
  pushError(errors, MAX_NON_CANONICAL_WRITE_INTENTS.has(decision.writeIntent), 'latest canonical correction must not canonical-write directly');
  pushError(errors, decision.writeIntent !== 'deferred_write_candidate', 'latest canonical correction cannot be write-ready');

  return {
    ok: errors.length === 0,
    contractType: 'correction_latest_canonical',
    errors,
    metadata: CONTRACT_RULES.correction_latest_canonical
  };
}

function validateAmbiguousCorrection(decision) {
  const errors = [];

  pushError(errors, decision.intentFamily === 'meal_correction', 'ambiguous correction requires intentFamily=meal_correction');
  pushError(errors, decision.userActionType === 'correct', 'ambiguous correction requires userActionType=correct');
  pushError(errors, decision.targetRelation === 'ambiguous', 'ambiguous correction requires targetRelation=ambiguous');
  pushError(errors, decision.writeIntent === 'no_write', 'ambiguous correction requires writeIntent=no_write');
  pushError(errors, decision.userResponseStyle === 'clarify', 'ambiguous correction requires userResponseStyle=clarify');
  pushError(errors, decision.requiresConfirmation === false, 'ambiguous correction must not create write-ready confirmation state');

  return {
    ok: errors.length === 0,
    contractType: 'correction_ambiguous',
    errors,
    metadata: CONTRACT_RULES.correction_ambiguous
  };
}

function validateS4D1ExecutorContract(decision, options) {
  const base = validateBaseContext(decision, options);
  const candidateTargets = base.candidateTargets;
  const errors = base.errors.slice();

  if (errors.length > 0) {
    return {
      ok: false,
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      contractType: null,
      errors,
      metadata: {
        nonOwnedAuthorities: NON_OWNED_AUTHORITIES
      }
    };
  }

  rejectDisallowedScope(decision, errors);
  if (errors.length > 0) {
    return {
      ok: false,
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      contractType: null,
      errors,
      metadata: {
        nonOwnedAuthorities: NON_OWNED_AUTHORITIES
      }
    };
  }

  let result;
  if (decision.intentFamily === 'report') {
    result = validateReportTakeover(decision);
  } else if (decision.intentFamily === 'meal_correction' && decision.targetRelation === 'active_pending') {
    result = validateActivePendingCorrection(decision, options, candidateTargets);
  } else if (decision.intentFamily === 'meal_correction' && decision.targetRelation === 'latest_canonical_meal') {
    result = validateLatestCanonicalCorrection(decision, candidateTargets);
  } else if (decision.intentFamily === 'meal_correction' && decision.targetRelation === 'ambiguous') {
    result = validateAmbiguousCorrection(decision);
  } else {
    result = {
      ok: false,
      contractType: null,
      errors: ['decision is outside S4D.1 executor contract scope'],
      metadata: {}
    };
  }

  return {
    ok: result.ok,
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    contractType: result.contractType,
    errors: errors.concat(result.errors || []),
    metadata: Object.assign({
      nonOwnedAuthorities: NON_OWNED_AUTHORITIES
    }, result.metadata || {})
  };
}

module.exports = {
  CONTRACT_SCHEMA_VERSION,
  CONTRACT_RULES,
  DISALLOWED_FIRST_TAKEOVER_INTENTS,
  DISALLOWED_FIRST_TAKEOVER_RELATIONS,
  NON_OWNED_AUTHORITIES,
  validateS4D1ExecutorContract
};
