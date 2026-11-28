'use strict';

const { isSafeSyntheticId } = require('./decision_schema');

const TARGET_RELATIONS = Object.freeze([
  'active_pending',
  'active_question',
  'latest_canonical_meal',
  'latest_photo_pending',
  'new_request',
  'none'
]);

function buildCandidateTarget(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  return {
    relation: src.relation || 'none',
    kind: src.kind || 'none',
    syntheticId: src.syntheticId || 'ct_none_target',
    summary: src.summary || 'no active target',
    state: src.state || 'absent',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : null
  };
}

function createActivePendingMealTarget(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'active_pending',
    kind: src.kind || 'meal_pending',
    syntheticId: src.syntheticId || 'ct_active_pending_meal_001',
    summary: src.summary || 'pending meal clarification',
    state: src.state || 'open',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : 0.94
  });
}

function createActiveQuestionTarget(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'active_question',
    kind: src.kind || 'clarification_question',
    syntheticId: src.syntheticId || 'ct_active_question_001',
    summary: src.summary || 'active quantity question',
    state: src.state || 'awaiting_reply',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : 0.91
  });
}

function createLatestCanonicalMealTarget(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'latest_canonical_meal',
    kind: src.kind || 'canonical_meal',
    syntheticId: src.syntheticId || 'ct_latest_canonical_meal_001',
    summary: src.summary || 'latest saved meal entry',
    state: src.state || 'written',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : 0.88
  });
}

function createLatestPhotoPendingTarget(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'latest_photo_pending',
    kind: src.kind || 'photo_pending',
    syntheticId: src.syntheticId || 'ct_latest_photo_pending_001',
    summary: src.summary || 'latest photo pending confirmation',
    state: src.state || 'awaiting_confirmation',
    confidence: Object.prototype.hasOwnProperty.call(src, 'confidence') ? src.confidence : 0.89
  });
}

function createNoTargetCandidate(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'none',
    kind: 'none',
    syntheticId: src.syntheticId || 'ct_none_target',
    summary: src.summary || 'no local target',
    state: src.state || 'absent',
    confidence: null
  });
}

function createNewRequestCandidate(overrides) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  return buildCandidateTarget({
    relation: 'new_request',
    kind: 'new_request',
    syntheticId: src.syntheticId || 'ct_new_request_target',
    summary: src.summary || 'new request candidate',
    state: src.state || 'available',
    confidence: null
  });
}

function findCandidateTargetByRelation(candidateTargets, relation) {
  if (!Array.isArray(candidateTargets)) return null;
  return candidateTargets.find(target => target && target.relation === relation) || null;
}

function findCandidateTargetBySyntheticId(candidateTargets, syntheticId) {
  if (!Array.isArray(candidateTargets) || typeof syntheticId !== 'string' || !syntheticId) return null;
  return candidateTargets.find(target => target && target.syntheticId === syntheticId) || null;
}

function isActivePendingTargetOpen(target) {
  if (!target || target.relation !== 'active_pending') return false;
  return target.state === 'open' || target.state === 'active' || target.state === 'awaiting_confirmation';
}

function isSafeLatestCanonicalMealTarget(target) {
  if (!target || target.relation !== 'latest_canonical_meal') return false;
  if (target.state === 'stale' || target.state === 'deleted' || target.state === 'unsafe') return false;
  if (typeof target.summary !== 'string' || !target.summary.trim()) return false;
  return !/\b(?:stale|deleted|unsafe)\b/i.test(target.summary);
}

function buildCandidateTargetsFromSummary(summary) {
  const src = summary && typeof summary === 'object' ? summary : {};
  const stateSummary = {
    activePendingSummary: src.activePendingSummary && typeof src.activePendingSummary === 'object'
      ? src.activePendingSummary
      : {},
    activeQuestionSummary: src.activeQuestionSummary && typeof src.activeQuestionSummary === 'object'
      ? src.activeQuestionSummary
      : {},
    latestCanonicalMealSummary: src.latestCanonicalMealSummary && typeof src.latestCanonicalMealSummary === 'object'
      ? src.latestCanonicalMealSummary
      : {},
    latestPhotoPendingSummary: src.latestPhotoPendingSummary && typeof src.latestPhotoPendingSummary === 'object'
      ? src.latestPhotoPendingSummary
      : {}
  };

  const targets = [];

  if (stateSummary.activePendingSummary.hasActivePending === true) {
    targets.push(createActivePendingMealTarget({
      syntheticId: 'ct_active_pending_shadow',
      kind: stateSummary.activePendingSummary.pendingType === 'photo_meal_estimate' ? 'photo_pending' : 'meal_pending',
      summary: stateSummary.activePendingSummary.summary || 'active pending action',
      state: stateSummary.activePendingSummary.state || undefined
    }));
  }

  if (stateSummary.activeQuestionSummary.hasActiveQuestion === true) {
    targets.push(createActiveQuestionTarget({
      syntheticId: 'ct_active_question_shadow',
      kind: stateSummary.activeQuestionSummary.questionType || 'clarification_question',
      summary: stateSummary.activeQuestionSummary.questionSummary || 'active question',
      state: stateSummary.activeQuestionSummary.state || undefined
    }));
  }

  if (stateSummary.latestCanonicalMealSummary.hasLatestCanonicalMeal === true) {
    targets.push(createLatestCanonicalMealTarget({
      syntheticId: 'ct_latest_canonical_meal_shadow',
      summary: stateSummary.latestCanonicalMealSummary.summary || 'latest saved meal entry',
      state: stateSummary.latestCanonicalMealSummary.state || undefined
    }));
  }

  if (stateSummary.latestPhotoPendingSummary.hasLatestPhotoPending === true) {
    targets.push(createLatestPhotoPendingTarget({
      syntheticId: 'ct_latest_photo_pending_shadow',
      summary: stateSummary.latestPhotoPendingSummary.summary || 'latest photo pending confirmation',
      state: stateSummary.latestPhotoPendingSummary.state || undefined
    }));
  }

  targets.push(createNewRequestCandidate());
  targets.push(createNoTargetCandidate());

  return targets;
}

function validateCandidateTarget(target) {
  const errors = [];
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return { ok: false, errors: ['candidate target must be an object'] };
  }
  if (!TARGET_RELATIONS.includes(target.relation)) {
    errors.push('candidate target relation must be allowed');
  }
  if (typeof target.kind !== 'string' || !target.kind.trim()) {
    errors.push('candidate target kind is required');
  }
  if (!isSafeSyntheticId(target.syntheticId, 'ct')) {
    errors.push('candidate target syntheticId must be safe');
  }
  if (typeof target.summary !== 'string' || !target.summary.trim()) {
    errors.push('candidate target summary is required');
  }
  if (typeof target.summary === 'string' && target.summary.length > 160) {
    errors.push('candidate target summary must stay compact');
  }
  if (!(target.confidence === null || (typeof target.confidence === 'number' && target.confidence >= 0 && target.confidence <= 1))) {
    errors.push('candidate target confidence must be null or between 0 and 1');
  }
  return { ok: errors.length === 0, errors };
}

function validateCandidateTargets(candidateTargets) {
  if (!Array.isArray(candidateTargets)) {
    return { ok: false, errors: ['candidateTargets must be an array'] };
  }
  const errors = [];
  const seenIds = new Set();
  for (const target of candidateTargets) {
    const result = validateCandidateTarget(target);
    if (!result.ok) {
      errors.push.apply(errors, result.errors);
      continue;
    }
    if (seenIds.has(target.syntheticId)) {
      errors.push('candidate target syntheticId must be unique: ' + target.syntheticId);
      continue;
    }
    seenIds.add(target.syntheticId);
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  TARGET_RELATIONS,
  buildCandidateTarget,
  createActivePendingMealTarget,
  createActiveQuestionTarget,
  createLatestCanonicalMealTarget,
  createLatestPhotoPendingTarget,
  createNewRequestCandidate,
  createNoTargetCandidate,
  findCandidateTargetByRelation,
  findCandidateTargetBySyntheticId,
  buildCandidateTargetsFromSummary,
  isActivePendingTargetOpen,
  isSafeLatestCanonicalMealTarget,
  validateCandidateTarget,
  validateCandidateTargets
};
