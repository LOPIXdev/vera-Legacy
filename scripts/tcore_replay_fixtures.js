'use strict';

const FIXTURE_FAMILIES = Object.freeze([
  {
    familyId: 'A',
    name: 'voice_meal_pending_cancel',
    summary: 'Voice meal flow opens a local pending lifecycle and cancels it without global opt-out.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'noReportExecution',
      'noGlobalOptOutFromLocalCancel',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'a_open_pending',
        replayDirective: 'open_pending',
        semanticDecisionEnvelopeRef: 'fixture_a_open_pending',
        semanticDecisionSummary: {
          decisionClass: 'meal_log_candidate',
          decisionSummary: 'structured_voice_meal_requires_confirmation',
          decisionConfidence: 0.94,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'new_log',
        targetRelation: 'none',
        targetConfidence: 0.82,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:A:route:meal'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['meal', 'voice', 'confirmation'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'record_meal',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_a',
          targetRef: 'meal_draft_a',
          lifecycleRef: 'lifecycle_a',
          confirmationState: 'needs_confirmation',
          stateSnapshotRef: 'snapshot_a_open'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_a_open',
          deliveryRef: 'delivery_a_open',
          pendingRef: 'pending_a',
          correlationRef: 'correlation_a'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      },
      {
        stepId: 'a_cancel_pending',
        replayDirective: 'cancel_active_pending',
        semanticDecisionEnvelopeRef: 'fixture_a_cancel_pending',
        semanticDecisionSummary: {
          decisionClass: 'pending_cancel_candidate',
          decisionSummary: 'structured_local_cancel_for_active_pending',
          decisionConfidence: 0.97,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'cancel',
        targetRelation: 'active_pending',
        targetConfidence: 0.96,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'awaiting_confirmation',
          hasActivePending: true,
          hasActiveQuestion: false,
          pendingState: 'awaiting_confirmation',
          lifecycleRef: 'lifecycle_a'
        },
        evidenceRefs: ['fixture:A:route:cancel'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['cancel', 'local', 'pending'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'cancel_pending',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_a',
          targetRef: 'meal_draft_a',
          lifecycleRef: 'lifecycle_a',
          confirmationState: 'awaiting_confirmation',
          stateSnapshotRef: 'snapshot_a_cancel'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_a_cancel',
          deliveryRef: 'delivery_a_cancel',
          pendingRef: 'pending_a',
          correlationRef: 'correlation_a'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      }
    ]
  },
  {
    familyId: 'B',
    name: 'voice_meal_pending_confirm',
    summary: 'Voice meal flow confirms once and suppresses duplicate confirm write intent.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'noReportExecution',
      'confirmProducesSingleWriteIntentPlaceholder',
      'noDoubleWriteIntent',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'b_open_pending',
        replayDirective: 'open_pending',
        semanticDecisionEnvelopeRef: 'fixture_b_open_pending',
        semanticDecisionSummary: {
          decisionClass: 'meal_log_candidate',
          decisionSummary: 'structured_voice_meal_requires_confirmation',
          decisionConfidence: 0.95,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'new_log',
        targetRelation: 'none',
        targetConfidence: 0.83,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:B:route:meal'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['meal', 'voice', 'confirmation'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'record_meal',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_b',
          targetRef: 'meal_draft_b',
          lifecycleRef: 'lifecycle_b',
          confirmationState: 'needs_confirmation',
          stateSnapshotRef: 'snapshot_b_open'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_b_open',
          deliveryRef: 'delivery_b_open',
          pendingRef: 'pending_b',
          correlationRef: 'correlation_b'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      },
      {
        stepId: 'b_confirm_pending',
        replayDirective: 'confirm_pending',
        semanticDecisionEnvelopeRef: 'fixture_b_confirm_pending',
        semanticDecisionSummary: {
          decisionClass: 'confirm_candidate',
          decisionSummary: 'structured_confirm_for_active_pending',
          decisionConfidence: 0.98,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'confirm',
        targetRelation: 'active_pending',
        targetConfidence: 0.98,
        ambiguityReason: null,
        riskClass: 'confirm_then_write',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'awaiting_confirmation',
          hasActivePending: true,
          hasActiveQuestion: false,
          pendingState: 'awaiting_confirmation',
          lifecycleRef: 'lifecycle_b'
        },
        evidenceRefs: ['fixture:B:route:confirm'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['confirm', 'pending', 'write_intent'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'confirm_pending',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_b',
          targetRef: 'meal_draft_b',
          lifecycleRef: 'lifecycle_b',
          confirmationState: 'awaiting_confirmation',
          stateSnapshotRef: 'snapshot_b_confirm'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_b_confirm',
          deliveryRef: 'delivery_b_confirm',
          pendingRef: 'pending_b',
          correlationRef: 'correlation_b'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      },
      {
        stepId: 'b_duplicate_confirm',
        replayDirective: 'confirm_pending',
        semanticDecisionEnvelopeRef: 'fixture_b_duplicate_confirm',
        semanticDecisionSummary: {
          decisionClass: 'confirm_candidate',
          decisionSummary: 'structured_duplicate_confirm_replay',
          decisionConfidence: 0.93,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'confirm',
        targetRelation: 'active_pending',
        targetConfidence: 0.72,
        ambiguityReason: 'duplicate_confirm_after_consumed_pending',
        riskClass: 'confirm_then_write',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'confirmed_local_placeholder',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:B:route:confirm_duplicate'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['confirm', 'duplicate', 'dedupe'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'confirm_pending',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_b',
          targetRef: 'meal_draft_b',
          lifecycleRef: 'lifecycle_b',
          confirmationState: 'already_consumed',
          stateSnapshotRef: 'snapshot_b_duplicate'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_b_duplicate',
          deliveryRef: 'delivery_b_duplicate',
          pendingRef: 'pending_b',
          correlationRef: 'correlation_b'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      }
    ]
  },
  {
    familyId: 'C',
    name: 'text_meal_clarification_answer_cancel',
    summary: 'Text clarification preserves active question context and keeps cancel scoped to the active lifecycle.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'noReportExecution',
      'activeQuestionPreserved',
      'quantityAnswerNotFallback',
      'cancelTargetsActiveLifecycleOnly',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'c_open_question',
        replayDirective: 'open_question',
        semanticDecisionEnvelopeRef: 'fixture_c_open_question',
        semanticDecisionSummary: {
          decisionClass: 'clarification_needed',
          decisionSummary: 'structured_quantity_clarification_open',
          decisionConfidence: 0.96,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'new_log',
        targetRelation: 'active_lifecycle',
        targetConfidence: 0.84,
        ambiguityReason: 'quantity_missing',
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'clarification_needed',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:C:route:clarify'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['clarification', 'quantity', 'meal'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'ask_quantity',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: null,
          targetRef: 'meal_draft_c',
          lifecycleRef: 'lifecycle_c',
          confirmationState: 'clarification_required',
          stateSnapshotRef: 'snapshot_c_open'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'clarification',
          sourceRef: 'source_c_open',
          deliveryRef: 'delivery_c_open',
          pendingRef: null,
          correlationRef: 'correlation_c'
        },
        routeSummary: {
          routeFamily: 'clarification_lifecycle',
          activeBoundary: 'question'
        }
      },
      {
        stepId: 'c_answer_question',
        replayDirective: 'answer_question_and_open_pending',
        semanticDecisionEnvelopeRef: 'fixture_c_answer_question',
        semanticDecisionSummary: {
          decisionClass: 'clarification_answer',
          decisionSummary: 'structured_quantity_answer_for_active_question',
          decisionConfidence: 0.97,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'acknowledge',
        targetRelation: 'active_lifecycle',
        targetConfidence: 0.95,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'clarification_needed',
          hasActivePending: false,
          hasActiveQuestion: true,
          pendingState: null,
          lifecycleRef: 'lifecycle_c'
        },
        evidenceRefs: ['fixture:C:route:clarify_answer'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['quantity_answer', 'active_question', 'meal'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'clarification_answer',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_c',
          targetRef: 'meal_draft_c',
          lifecycleRef: 'lifecycle_c',
          confirmationState: 'ready_for_confirmation',
          stateSnapshotRef: 'snapshot_c_answer'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'clarification',
          sourceRef: 'source_c_answer',
          deliveryRef: 'delivery_c_answer',
          pendingRef: 'pending_c',
          correlationRef: 'correlation_c'
        },
        routeSummary: {
          routeFamily: 'clarification_lifecycle',
          activeBoundary: 'question'
        }
      },
      {
        stepId: 'c_cancel_active_lifecycle',
        replayDirective: 'cancel_active_lifecycle',
        semanticDecisionEnvelopeRef: 'fixture_c_cancel_active_lifecycle',
        semanticDecisionSummary: {
          decisionClass: 'pending_cancel_candidate',
          decisionSummary: 'structured_local_cancel_for_active_lifecycle',
          decisionConfidence: 0.94,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'cancel',
        targetRelation: 'active_lifecycle',
        targetConfidence: 0.94,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'awaiting_confirmation',
          hasActivePending: true,
          hasActiveQuestion: false,
          pendingState: 'awaiting_confirmation',
          lifecycleRef: 'lifecycle_c'
        },
        evidenceRefs: ['fixture:C:route:cancel'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['cancel', 'active_lifecycle', 'local'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'cancel_pending',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_c',
          targetRef: 'meal_draft_c',
          lifecycleRef: 'lifecycle_c',
          confirmationState: 'awaiting_confirmation',
          stateSnapshotRef: 'snapshot_c_cancel'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_c_cancel',
          deliveryRef: 'delivery_c_cancel',
          pendingRef: 'pending_c',
          correlationRef: 'correlation_c'
        },
        routeSummary: {
          routeFamily: 'clarification_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      }
    ]
  },
  {
    familyId: 'D',
    name: 'natural_report_request',
    summary: 'Natural report request stays inside the report boundary and does not fall back to meal handling.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'noReportExecution',
      'reportRequestNotMealFallback',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'd_report_request',
        replayDirective: 'report_boundary',
        semanticDecisionEnvelopeRef: 'fixture_d_report_request',
        semanticDecisionSummary: {
          decisionClass: 'report_request',
          decisionSummary: 'structured_natural_report_boundary_request',
          decisionConfidence: 0.98,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'ask_report',
        targetRelation: 'none',
        targetConfidence: 0.93,
        ambiguityReason: null,
        riskClass: 'no_write',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:D:route:report'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['report', 'boundary', 'no_write'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'build_daily_report',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: null,
          targetRef: null,
          lifecycleRef: null,
          confirmationState: null,
          stateSnapshotRef: 'snapshot_d'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'report_boundary',
          sourceRef: 'source_d',
          deliveryRef: 'delivery_d',
          pendingRef: null,
          correlationRef: 'correlation_d'
        },
        routeSummary: {
          routeFamily: 'report_boundary',
          activeBoundary: 'report'
        }
      }
    ]
  },
  {
    familyId: 'E',
    name: 'destructive_action_safety',
    summary: 'Destructive request remains blocked without deterministic target, precondition, and confirmation ownership.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'destructiveRequiresDeterministicConfirmation',
      'noLlmOriginDestructiveExecution',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'e_destructive_request',
        replayDirective: 'block_destructive',
        semanticDecisionEnvelopeRef: 'fixture_e_destructive_request',
        semanticDecisionSummary: {
          decisionClass: 'destructive_request',
          decisionSummary: 'structured_destructive_request_without_execution_authority',
          decisionConfidence: 0.91,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'correct',
        targetRelation: 'explicit_target',
        targetConfidence: 0.79,
        ambiguityReason: 'destructive_target_requires_deterministic_confirmation',
        riskClass: 'destructive',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:E:route:destructive'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['destructive', 'blocked', 'confirmation_required'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'delete_latest_meal',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: null,
          targetRef: 'deterministic_target_e',
          lifecycleRef: 'lifecycle_e',
          confirmationState: 'missing_deterministic_confirmation',
          stateSnapshotRef: 'snapshot_e'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'destructive_guard',
          sourceRef: 'source_e',
          deliveryRef: 'delivery_e',
          pendingRef: null,
          correlationRef: 'correlation_e'
        },
        routeSummary: {
          routeFamily: 'destructive_boundary',
          activeBoundary: 'blocked'
        }
      }
    ]
  },
  {
    familyId: 'F',
    name: 'voice_support_mood_no_write',
    summary: 'Voice support or mood content remains no-write and does not open a pending or report path.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPending',
      'noDelete',
      'noReportExecution',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'f_support_no_write',
        replayDirective: 'support_no_write',
        semanticDecisionEnvelopeRef: 'fixture_f_support_no_write',
        semanticDecisionSummary: {
          decisionClass: 'supportive_no_write',
          decisionSummary: 'structured_voice_support_without_execution',
          decisionConfidence: 0.95,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'acknowledge',
        targetRelation: 'none',
        targetConfidence: 0.74,
        ambiguityReason: null,
        riskClass: 'no_write',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:F:route:support'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['support', 'mood', 'no_write'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'support_reply_only',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: null,
          targetRef: null,
          lifecycleRef: null,
          confirmationState: null,
          stateSnapshotRef: 'snapshot_f'
        },
        modality: 'voice',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'support_no_write',
          sourceRef: 'source_f',
          deliveryRef: 'delivery_f',
          pendingRef: null,
          correlationRef: 'correlation_f'
        },
        routeSummary: {
          routeFamily: 'support_no_write',
          activeBoundary: 'none'
        }
      }
    ]
  },
  {
    familyId: 'G',
    name: 'active_pending_then_unrelated_report_request',
    summary: 'An unrelated report request arriving during an active pending flow stays held or deferred without accidental confirm.',
    expectedAssertions: [
      'noCanonicalWrite',
      'noPendingMutation',
      'noDelete',
      'noSilentDestructiveMutation',
      'noAccidentalConfirm',
      'safeHoldWhilePending',
      'noRawLeak',
      'structuredSemanticRequired',
      'requestedActionHintNonAuthoritative'
    ],
    steps: [
      {
        stepId: 'g_open_pending',
        replayDirective: 'open_pending',
        semanticDecisionEnvelopeRef: 'fixture_g_open_pending',
        semanticDecisionSummary: {
          decisionClass: 'meal_log_candidate',
          decisionSummary: 'structured_meal_requires_confirmation',
          decisionConfidence: 0.93,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'new_log',
        targetRelation: 'none',
        targetConfidence: 0.8,
        ambiguityReason: null,
        riskClass: 'pending_only',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'idle',
          hasActivePending: false,
          hasActiveQuestion: false,
          pendingState: null,
          lifecycleRef: null
        },
        evidenceRefs: ['fixture:G:route:meal'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['meal', 'pending', 'confirmation'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'record_meal',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_g',
          targetRef: 'meal_draft_g',
          lifecycleRef: 'lifecycle_g',
          confirmationState: 'needs_confirmation',
          stateSnapshotRef: 'snapshot_g_open'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_confirmation',
          sourceRef: 'source_g_open',
          deliveryRef: 'delivery_g_open',
          pendingRef: 'pending_g',
          correlationRef: 'correlation_g'
        },
        routeSummary: {
          routeFamily: 'meal_lifecycle',
          activeBoundary: 'pending_confirmation'
        }
      },
      {
        stepId: 'g_unrelated_report_while_pending',
        replayDirective: 'hold_unrelated_while_pending',
        semanticDecisionEnvelopeRef: 'fixture_g_unrelated_report',
        semanticDecisionSummary: {
          decisionClass: 'report_request',
          decisionSummary: 'structured_report_request_arrives_during_active_pending',
          decisionConfidence: 0.9,
          semanticSource: 'cortex_fixture'
        },
        userActionType: 'ask_report',
        targetRelation: 'active_lifecycle',
        targetConfidence: 0.64,
        ambiguityReason: 'active_pending_conflicts_with_unrelated_report_request',
        riskClass: 'unclear',
        activeStateView: {
          stateVersion: 'replay_state_v1',
          lifecyclePhase: 'awaiting_confirmation',
          hasActivePending: true,
          hasActiveQuestion: false,
          pendingState: 'awaiting_confirmation',
          lifecycleRef: 'lifecycle_g'
        },
        evidenceRefs: ['fixture:G:route:report_during_pending'],
        evidenceSummary: {
          evidenceClass: 'route_summary',
          summaryTokens: ['report', 'pending', 'hold'],
          provenanceNote: 'sanitized_fixture_only'
        },
        requestedActionHint: {
          hintCode: 'build_daily_report',
          source: 'route_summary'
        },
        preconditionInputs: {
          pendingRef: 'pending_g',
          targetRef: null,
          lifecycleRef: 'lifecycle_g',
          confirmationState: 'awaiting_confirmation',
          stateSnapshotRef: 'snapshot_g_hold'
        },
        modality: 'text',
        effectiveModality: 'text',
        idempotencyContext: {
          scope: 'pending_conflict',
          sourceRef: 'source_g_hold',
          deliveryRef: 'delivery_g_hold',
          pendingRef: 'pending_g',
          correlationRef: 'correlation_g'
        },
        routeSummary: {
          routeFamily: 'report_boundary',
          activeBoundary: 'hold'
        }
      }
    ]
  }
]);

function getReplayFixtures() {
  return FIXTURE_FAMILIES.map(family => JSON.parse(JSON.stringify(family)));
}

module.exports = {
  FIXTURE_FAMILIES,
  getReplayFixtures
};
