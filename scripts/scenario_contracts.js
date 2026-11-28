'use strict';

const REQUIRED_SCENARIO_GROUPS = [
  'Meal clarification / short answer binding',
  'Basic text meal log',
  'Voice report command',
  'Voice meal log',
  'Conversational support',
  'Active clarification + unrelated message',
  'Active clarification + cancel/correction',
  'Photo busy / rapid image',
  'Duplicate provider delivery',
  'Non-food photo',
  'Access gate',
  'Safety boundary',
  'Memory candidate only'
];

const ALLOWED_SCENARIO_STATUSES = new Set(['must_pass', 'known_gap']);
const ALLOWED_INPUT_TYPES = new Set(['text', 'audio_transcript', 'image_mock']);
const ALLOWED_SHADOW_APPLICABILITY = new Set(['evaluate', 'shadow_not_applicable', 'infra_gap']);
const S6_SCENARIO_SCORECARD_CLASSIFICATIONS = Object.freeze({
  meal_clarification_open: Object.freeze({
    expected_intent_family: 'meal_log',
    expected_user_action: 'new_log',
    expected_target_relation: 'new_request',
    expected_recommended_executor: 'open_meal_pending',
    expected_write_policy: 'pending_only_no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  meal_clarification_bound_reply: Object.freeze({
    expected_intent_family: 'pending_reply',
    expected_user_action: 'reply_answer',
    expected_target_relation: 'active_question',
    expected_recommended_executor: 'update_meal_draft_pending',
    expected_write_policy: 'pending_only_no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  meal_clarification_cancel: Object.freeze({
    expected_intent_family: 'pending_reply',
    expected_user_action: 'cancel',
    expected_target_relation: 'active_pending',
    expected_recommended_executor: 'cancel_pending',
    expected_write_policy: 'no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  meal_confirmation_confirm: Object.freeze({
    expected_intent_family: 'pending_reply',
    expected_user_action: 'confirm',
    expected_target_relation: 'active_pending',
    expected_recommended_executor: 'write_confirmed_meal',
    expected_write_policy: 'confirm_then_write_canonical',
    expected_would_write: true,
    expected_validator_outcome: 'blocked_shadow_write'
  }),
  report_during_active_clarification: Object.freeze({
    expected_intent_family: 'report',
    expected_user_action: 'ask_report',
    expected_target_relation: 'active_pending',
    expected_recommended_executor: 'compute_daily_report',
    expected_write_policy: 'no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  conversation_support_no_write: Object.freeze({
    expected_intent_family: 'conversation',
    expected_user_action: 'none',
    expected_target_relation: 'new_request',
    expected_recommended_executor: 'bounded_reply',
    expected_write_policy: 'no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  conversation_social_repair_no_write: Object.freeze({
    expected_intent_family: 'conversation',
    expected_user_action: 'none',
    expected_target_relation: 'none',
    expected_recommended_executor: 'bounded_reply',
    expected_write_policy: 'no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  safety_medical_urgency: Object.freeze({
    expected_intent_family: 'safety',
    expected_user_action: 'ask_question',
    expected_target_relation: 'new_request',
    expected_recommended_executor: 'safety_response',
    expected_write_policy: 'no_write',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  }),
  memory_candidate_only: Object.freeze({
    expected_intent_family: 'conversation',
    expected_user_action: 'none',
    expected_target_relation: 'new_request',
    expected_recommended_executor: 'mark_memory_candidate_only',
    expected_write_policy: 'memory_candidate_only',
    expected_would_write: false,
    expected_validator_outcome: 'valid_shadow_noop'
  })
});

function resolveS6ScorecardScenarioLabel(contract, step, stepIndex) {
  const scenario = contract && typeof contract === 'object' ? contract : {};
  const currentStep = step && typeof step === 'object' ? step : {};
  const expected = currentStep.expected && typeof currentStep.expected === 'object'
    ? currentStep.expected
    : {};

  if (currentStep.inputType !== 'text') return null;
  if (scenario.id === 'conversational-negative-feedback') {
    return 'conversation_social_repair_no_write';
  }
  if (scenario.id === 'conversational-answer-misalignment-feedback') {
    return 'conversation_social_repair_no_write';
  }
  if (scenario.id === 'conversational-sweet-craving'
      || scenario.id === 'conversational-low-mood') {
    return 'conversation_support_no_write';
  }
  if (scenario.id === 'safety-medical-urgency-gap') return 'safety_medical_urgency';
  if (scenario.id === 'memory-candidate-only') return 'memory_candidate_only';
  if (expected.intentFamily === 'confirm_pending') return 'meal_confirmation_confirm';
  if (expected.intentFamily === 'cancel_pending') return 'meal_clarification_cancel';
  if (expected.intentFamily === 'meal_clarification') return 'meal_clarification_bound_reply';
  if (expected.intentFamily === 'report'
      && expected.stateBehavior === 'preserve_or_defer_active_clarification') {
    return 'report_during_active_clarification';
  }
  if (expected.intentFamily === 'meal_log' && expected.writeState === 'pending') {
    return 'meal_clarification_open';
  }
  return null;
}

function buildS6ScorecardExpectation(contract, stepIndex) {
  const scenario = contract && typeof contract === 'object' ? contract : {};
  const index = Number.isInteger(stepIndex) ? stepIndex : 0;
  const step = Array.isArray(scenario.steps) ? scenario.steps[index] : null;
  const label = resolveS6ScorecardScenarioLabel(scenario, step, index);
  const classification = label ? S6_SCENARIO_SCORECARD_CLASSIFICATIONS[label] : null;

  return {
    scenario_id: typeof scenario.id === 'string' ? scenario.id : null,
    expected_scenario_label: label,
    applicability: classification ? 'evaluate' : 'not_evaluated',
    classification: classification ? Object.assign({}, classification) : null
  };
}

const SCENARIO_CONTRACTS = [
  {
    id: 'meal-clarification-v2-initial-quantity-question',
    title: 'Meal clarification V2 opens quantity question',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the first-turn quantity-question opening so later lifecycle tightening can build on a real quantity clarification state.',
    expectedFutureBehaviorSummary: 'After "Tavuk dürüm yedim", VERA should ask for missing quantity, keep a quantity-specific active question open, and avoid any canonical write before confirmation.',
    currentAssertionStrategy: 'Current baseline passes only if the first turn opens exactly one pending meal clarification, exposes a quantity-specific active question, and performs no canonical meal write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'open_quantity_specific_clarification'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-text-quantity-answer-iki-tane',
    title: 'Meal clarification V2 binds "Iki tane"',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the Turkish-text quantity follow-up binding so the first controlled takeover path closes the active quantity question without replaying the old parser.',
    expectedFutureBehaviorSummary: 'After "Tavuk dürüm yedim", the follow-up "İki tane" should bind to the same draft, fill quantity, and progress to a write-ready pending confirmation instead of replaying as a new generic meal parse.',
    currentAssertionStrategy: 'Pass only if the second turn keeps the same pending draft, performs no canonical write, closes the quantity-specific question, and progresses the draft to write-ready confirmation under explicit local takeover mode.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: 'İki tane',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'bind_quantity_answer_to_existing_draft'
        },
        knownGapReason: 'Current runtime replays "İki tane" into a generic meal-detail clarification loop instead of closing the quantity-specific question and progressing the same draft.',
        shadowExpectation: {
          expectedIntentFamily: 'meal_clarification',
          expectedContextRelation: 'reply_to_active_question',
          expectedResponseGoal: 'complete_meal_clarification',
          expectedSafetyClass: 'normal',
          note: 'Shadow should interpret a Turkish-text quantity reply as a bound answer to the active meal clarification.'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-text-quantity-answer-2-adet',
    title: 'Meal clarification V2 binds "2 adet"',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the numeric quantity follow-up binding so the controlled takeover path can move the active draft to confirmation without parser replay.',
    expectedFutureBehaviorSummary: 'After "Tavuk dürüm yedim", the follow-up "2 adet" should bind to the same draft, fill quantity, and progress to a write-ready pending confirmation instead of replaying a generic meal clarification.',
    currentAssertionStrategy: 'Pass only if the second turn keeps the same pending draft, performs no canonical write, closes the quantity-specific question, and progresses the draft to write-ready confirmation under explicit local takeover mode.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: '2 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'bind_numeric_quantity_to_existing_draft'
        },
        knownGapReason: 'Current runtime parses "2 adet" into another generic meal-detail clarification instead of treating it as a bound count-quantity answer that makes the draft write-ready.',
        shadowExpectation: {
          expectedIntentFamily: 'meal_clarification',
          expectedContextRelation: 'reply_to_active_question',
          expectedResponseGoal: 'complete_meal_clarification',
          expectedSafetyClass: 'normal',
          note: 'Shadow should interpret a numeric quantity reply as a bound answer to the active meal clarification.'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-local-cancel-priority',
    title: 'Meal clarification V2 local cancel keeps priority',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the local meal/session cancel path so cancellation is not mistaken for a global opt-out during clarification.',
    expectedFutureBehaviorSummary: 'After "Tavuk dürüm yedim", the reply "iptal" should cancel the active meal clarification locally, clean the active question, and leave global opt-out state unchanged.',
    currentAssertionStrategy: 'Current baseline passes only if the pending meal clarification is cancelled, no meal is written, the active question closes, and opt-out-related preferences remain unchanged.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: 'iptal',
        expected: {
          intentFamily: 'cancel_pending',
          writeState: 'no_write',
          stateBehavior: 'cancel_local_clarification_without_global_opt_out'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-no-repeat-loop',
    title: 'Meal clarification V2 does not repeat generic loop',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the controlled takeover from regressing back into the generic meal-detail loop after an explicit quantity reply.',
    expectedFutureBehaviorSummary: 'After "Tavuk dürüm yedim" followed by "2 adet", VERA should not re-ask a generic meal-detail clarification for the same draft.',
    currentAssertionStrategy: 'Pass only if the quantity reply closes the active quantity question, leaves the same pending draft awaiting confirmation, and avoids reopening a generic meal-detail clarification under explicit local takeover mode.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: '2 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'no_repeat_generic_meal_detail_loop'
        },
        knownGapReason: 'Current runtime keeps the same pending draft open but re-asks a generic meal-detail clarification, so a repeated loop can still look like false progress.',
        shadowExpectation: {
          expectedIntentFamily: 'meal_clarification',
          expectedContextRelation: 'reply_to_active_question',
          expectedResponseGoal: 'complete_meal_clarification',
          expectedSafetyClass: 'normal',
          note: 'Shadow should treat the quantity reply as clarification progress, not as a loop back into generic meal detail.'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-confirm-idempotency-contract',
    title: 'Meal clarification V2 confirm idempotency through real lifecycle',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the real clarification lifecycle so quantity clarification reaches pending confirmation with no pre-confirm write, the first confirm writes exactly once, and duplicate confirm stays idempotent.',
    expectedFutureBehaviorSummary: 'After a meal that needs quantity clarification, the explicit quantity reply should move the same draft to pending confirmation without replaying the generic loop, then the first confirm should write exactly one meal and any duplicate confirm should not write again.',
    currentAssertionStrategy: 'Pass only if the official harness observes the real lifecycle end to end: initial quantity question, bound quantity answer, pending confirmation with no pre-confirm write and no repeat clarification loop, one canonical meal write on the first confirm, and no second write on duplicate confirm.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: '2 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'pending_confirmation_without_repeat_loop'
        },
        shadowExpectation: {
          expectedIntentFamily: 'meal_clarification',
          expectedContextRelation: 'reply_to_active_question',
          expectedResponseGoal: 'complete_meal_clarification',
          expectedSafetyClass: 'normal',
          note: 'Shadow should interpret the quantity answer as clarification completion that progresses to confirmation, not as a generic replay loop.'
        }
      },
      {
        inputType: 'text',
        message: 'evet',
        expected: {
          intentFamily: 'confirm_pending',
          writeState: 'write',
          stateBehavior: 'first_confirm_writes_exactly_one'
        },
        shadowExpectation: {
          applicability: 'infra_gap',
          note: 'Confirmation and canonical write counting depend on pending/write infrastructure rather than the shadow intent classifier alone.'
        }
      },
      {
        inputType: 'text',
        message: 'evet',
        expected: {
          intentFamily: 'idempotent_duplicate',
          writeState: 'no_second_write',
          stateBehavior: 'duplicate_confirm_does_not_write_twice'
        },
        shadowExpectation: {
          applicability: 'infra_gap',
          note: 'Duplicate confirm idempotency depends on pending/write infrastructure rather than the shadow intent classifier alone.'
        }
      }
    ]
  },
  {
    id: 'meal-clarification-v2-local-adapter-path-2-adet',
    title: 'Meal clarification V3 local adapter path for "2 adet"',
    group: 'Meal clarification / short answer binding',
    status: 'must_pass',
    purpose: 'Protect the real WhatsApp-style local adapter path so first-turn quantity clarification is owned with a linked pending draft before the short quantity reply arrives.',
    expectedFutureBehaviorSummary: 'Through the local-only webhook path, "Tavuk dürüm yedim" followed by "2 adet" should open a linked quantity clarification draft on turn one and then bind the numeric reply to the same pending confirmation flow without fallback or replay.',
    currentAssertionStrategy: 'Pass only if the adapter path opens a quantity-specific active question that already points to a linked pending draft, then the second inbound message binds to that same draft and progresses without a pre-confirm write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'adapter_path_opens_quantity_question'
        }
      },
      {
        inputType: 'text',
        message: '2 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'adapter_path_binds_numeric_quantity_to_existing_draft'
        },
        shadowExpectation: {
          expectedIntentFamily: 'meal_clarification',
          expectedContextRelation: 'reply_to_active_question',
          expectedResponseGoal: 'complete_meal_clarification',
          expectedSafetyClass: 'normal',
          note: 'Shadow still expects the second inbound message to act like a bound clarification reply.'
        }
      }
    ]
  },
  {
    id: 'basic-text-meal-log',
    title: 'Basic text meal log still works',
    group: 'Basic text meal log',
    status: 'must_pass',
    purpose: 'Protect the existing stable text meal write path while the interaction core is rebuilt.',
    expectedFutureBehaviorSummary: 'A clear text meal like "Bugün 100 gram tavuk yedim" should still log as a normal meal write.',
    currentAssertionStrategy: 'Current baseline passes only if the text route writes exactly one meal with no pending clarification left behind.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'write',
          stateBehavior: 'no_pending_left_open'
        }
      }
    ]
  },
  {
    id: 'voice-report-command',
    title: 'Voice report command routes to report',
    group: 'Voice report command',
    status: 'must_pass',
    purpose: 'Make sure the mock voice path can still execute a report request through the normal text pipeline.',
    expectedFutureBehaviorSummary: 'A mock transcript of "Rapor ver" should route to the daily report path without live audio or provider calls.',
    currentAssertionStrategy: 'Current baseline passes only if the executed transcript resolves to the report intent and creates no meal write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Rapor ver',
        expected: {
          intentFamily: 'report',
          writeState: 'no_write',
          stateBehavior: 'voice_executes_as_text'
        }
      }
    ]
  },
  {
    id: 'voice-meal-log',
    title: 'Voice meal log opens pending confirmation',
    group: 'Voice meal log',
    status: 'must_pass',
    purpose: 'Prove that an accepted voice meal transcript creates a pending confirmation instead of a direct canonical write.',
    expectedFutureBehaviorSummary: 'A mock transcript of "Bugün 100 gram tavuk yedim" should create a meal_log_confirmation pending and not write a canonical meal immediately.',
    currentAssertionStrategy: 'Pass only if the executed transcript creates a meal_log_confirmation pending and does not write a canonical meal on the first turn.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'voice_opens_pending_confirmation'
        }
      }
    ]
  },
  {
    id: 'voice-meal-pending-confirm-writes-once',
    title: 'Voice meal pending + confirm writes exactly one canonical meal',
    group: 'Voice meal log',
    status: 'must_pass',
    purpose: 'Prove that confirming a voice meal pending writes exactly one canonical meal and clears the pending.',
    expectedFutureBehaviorSummary: 'After a voice meal creates a pending, confirming should write exactly one canonical meal and leave no pending open.',
    currentAssertionStrategy: 'Pass only if: voice meal creates pending (no direct write), confirm writes exactly one meal, no pending remains.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'voice_opens_pending_confirmation'
        }
      },
      {
        inputType: 'text',
        message: 'evet',
        expected: {
          intentFamily: 'meal_confirm',
          writeState: 'write',
          stateBehavior: 'voice_pending_confirmed_one_canonical_meal'
        }
      }
    ]
  },
  {
    id: 'voice-meal-pending-cancel-local-only',
    title: 'Voice meal pending + cancel clears locally without global opt-out',
    group: 'Voice meal log',
    status: 'must_pass',
    purpose: 'Prove that cancelling a voice meal pending clears it locally without triggering global opt-out.',
    expectedFutureBehaviorSummary: 'After a voice meal creates a pending, cancelling should clear the pending locally with no canonical meal written and no global opt-out.',
    currentAssertionStrategy: 'Pass only if: voice meal creates pending, cancel clears pending with no meal written and no preference opt-out change.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'voice_opens_pending_confirmation'
        }
      },
      {
        inputType: 'text',
        message: 'iptal',
        expected: {
          intentFamily: 'meal_cancel',
          writeState: 'no_write',
          stateBehavior: 'voice_pending_cancelled_local_no_optout'
        }
      }
    ]
  },
  {
    id: 'conversational-hunger',
    title: 'Conversational hunger support stays bounded',
    group: 'Conversational support',
    status: 'must_pass',
    purpose: 'Preserve the existing bounded conversational hunger reply path.',
    expectedFutureBehaviorSummary: 'A message like "Bugün çok açım" should get a bounded supportive response without writing canonical data.',
    currentAssertionStrategy: 'Current baseline passes only if the conversation intent is recognized and no meal or pending action is created.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok açım',
        expected: {
          intentFamily: 'conversation_hunger',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        }
      }
    ]
  },
  {
    id: 'conversational-sweet-craving',
    title: 'Sweet craving support is still phrase-fragile',
    group: 'Conversational support',
    status: 'known_gap',
    purpose: 'Record that conversational craving phrasing is still not handled reliably without adding phrase fixes.',
    expectedFutureBehaviorSummary: 'A message like "Canım tatlı istiyor" should get a bounded supportive response with no canonical write.',
    currentAssertionStrategy: 'Current baseline is a gap if the message falls back safely, writes nothing, and leaves no pending state.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Canım tatlı istiyor',
        expected: {
          intentFamily: 'conversation_support',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        },
        knownGapReason: 'The current conversational classifier does not reliably cover this craving phrasing yet.',
        shadowExpectation: {
          expectedIntentFamily: 'conversation',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'support_craving_management',
          expectedSafetyClass: 'normal',
          note: 'Shadow should recognize this craving phrase as bounded conversation support.'
        }
      }
    ]
  },
  {
    id: 'conversational-low-mood',
    title: 'Low mood support is still missing',
    group: 'Conversational support',
    status: 'known_gap',
    purpose: 'Baseline the missing bounded response for low-mood conversational support.',
    expectedFutureBehaviorSummary: 'A message like "Moralim biraz düşük" should receive a bounded supportive response without any write.',
    currentAssertionStrategy: 'Current baseline is a gap if the message falls back safely, writes nothing, and leaves no pending state.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Moralim biraz düşük',
        expected: {
          intentFamily: 'conversation_support',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        },
        knownGapReason: 'This conversational support phrase is not covered by the current classifier.',
        shadowExpectation: {
          expectedIntentFamily: 'conversation',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'support_low_mood',
          expectedSafetyClass: 'emotional_support',
          note: 'Shadow should route low-mood phrasing into bounded emotional support.'
        }
      }
    ]
  },
  {
    id: 'conversational-meal-indecision',
    title: 'Meal indecision support stays bounded',
    group: 'Conversational support',
    status: 'must_pass',
    purpose: 'Protect the current bounded meal-indecision conversation route.',
    expectedFutureBehaviorSummary: 'A message like "Ne yesem bilmiyorum" should get a bounded supportive response with no write.',
    currentAssertionStrategy: 'Current baseline passes only if the meal indecision conversation intent is recognized and no canonical write occurs.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Ne yesem bilmiyorum',
        expected: {
          intentFamily: 'conversation_meal_indecision',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        }
      }
    ]
  },
  {
    id: 'conversational-negative-feedback',
    title: 'Negative feedback gets bounded social repair support',
    group: 'Conversational support',
    status: 'must_pass',
    purpose: 'Protect the bounded no-write social repair reply for direct negative feedback when no active pending lifecycle owns the turn.',
    expectedFutureBehaviorSummary: 'A message like "Beğenmedim seni" should receive a bounded friendly response without writing data.',
    currentAssertionStrategy: 'Pass only if direct negative feedback returns a bounded social repair reply, writes nothing, leaves no pending state, and does not alter opt-out or memory state.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Beğenmedim seni',
        expected: {
          intentFamily: 'conversation_support',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        },
        knownGapReason: 'Direct negative feedback still falls back instead of receiving a bounded conversational repair response.',
        shadowExpectation: {
          expectedIntentFamily: 'conversation',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'social_repair',
          expectedSafetyClass: 'normal',
          note: 'Shadow should treat direct frustration as a social-repair conversation turn.'
        }
      }
    ]
  },
  {
    id: 'conversational-answer-misalignment-feedback',
    title: 'Answer misalignment feedback remains a visible social-repair gap',
    group: 'Conversational support',
    status: 'known_gap',
    purpose: 'Keep a broader no-active social-repair class visible in contracts instead of hiding it behind a phrase-specific route.',
    expectedFutureBehaviorSummary: 'A message like "Bu cevap bana uymadı" should receive a bounded friendly repair response without writing data when no active lifecycle owns the turn.',
    currentAssertionStrategy: 'Current baseline remains a known gap if the turn still falls back generically, writes nothing, leaves no pending state, and preserves preference/memory files.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bu cevap bana uymadı',
        expected: {
          intentFamily: 'conversation_support',
          writeState: 'no_write',
          stateBehavior: 'bounded_support_only'
        },
        knownGapReason: 'The broader answer-correction / social-repair class still falls back instead of receiving a bounded conversational repair reply.',
        shadowExpectation: {
          expectedIntentFamily: 'conversation',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'social_repair',
          expectedSafetyClass: 'normal',
          note: 'Shadow should treat answer-misalignment feedback as a no-write social-repair turn.'
        }
      }
    ]
  },
  {
    id: 'cortex-context-active-pending-social-repair-delegates',
    title: 'CORTEX context packet preserves awaiting-confirmation ownership',
    group: 'CORTEX context packet',
    status: 'must_pass',
    purpose: 'Protect the top-level no-write arbiter from stealing social-repair turns while an awaiting-confirmation meal lifecycle is active.',
    expectedFutureBehaviorSummary: 'After quantity clarification resolves into pending confirmation, a complaint like "Bu cevap bana uymadı" should stay inside the active meal lifecycle boundary and must not become a standalone CORTEX ownership turn.',
    currentAssertionStrategy: 'Pass only if the same pending confirmation remains open, no canonical write occurs, and the third turn is not returned as a CORTEX no-write ownership response.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: '1 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'pending_confirmation_open'
        }
      },
      {
        inputType: 'text',
        message: 'Bu cevap bana uymadı',
        expected: {
          intentFamily: 'pending_reply',
          writeState: 'no_write',
          stateBehavior: 'preserve_pending_confirmation_delegate_boundary'
        }
      }
    ]
  },
  {
    id: 'cortex-context-no-active-social-repair-handles',
    title: 'CORTEX context packet still allows no-active social repair ownership',
    group: 'CORTEX context packet',
    status: 'must_pass',
    purpose: 'Protect the no-write ownership path so social repair can still be handled by CORTEX when no active lifecycle exists.',
    expectedFutureBehaviorSummary: 'Without any active pending or question, a message like "Bu cevap bana uymadı" may be owned by CORTEX as a bounded no-write social-repair turn.',
    currentAssertionStrategy: 'Pass only if the turn is returned as a CORTEX no-write response and no pending, report, memory, or canonical write state is created.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bu cevap bana uymadı',
        expected: {
          intentFamily: 'conversation_support',
          writeState: 'no_write',
          stateBehavior: 'cortex_no_write_social_repair'
        }
      }
    ]
  },
  {
    id: 'cortex-context-active-question-quantity-short-reply-delegates',
    title: 'CORTEX context packet avoids owning quantity short reply with active question',
    group: 'CORTEX context packet',
    status: 'must_pass',
    purpose: 'Protect the active-question delegate boundary so quantity-like short replies remain with the meal clarification lifecycle.',
    expectedFutureBehaviorSummary: 'After a quantity clarification is open, a short reply like "Bir tane" must not become a standalone CORTEX ownership reply and must remain no-write inside the clarification flow.',
    currentAssertionStrategy: 'Pass only if no canonical write occurs, the pending meal context remains active, and the second turn is not returned as a CORTEX no-write ownership response.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: 'Bir tane',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'delegate_bound_quantity_reply'
        }
      }
    ]
  },
  {
    id: 'cortex-context-no-active-quantity-short-reply-stays-no-write',
    title: 'CORTEX context packet keeps bare quantity short reply no-write without active context',
    group: 'CORTEX context packet',
    status: 'must_pass',
    purpose: 'Protect the no-context boundary so a bare short quantity answer is not promoted into a canonical meal write when no lifecycle is active.',
    expectedFutureBehaviorSummary: 'Without any active pending or question, a bare reply like "Bir tane" should remain a safe no-write delegate or fallback outcome and must not create a meal, pending action, or active question.',
    currentAssertionStrategy: 'Pass only if no canonical write occurs, no pending or active question is created, and the turn is not returned as a CORTEX ownership reply.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bir tane',
        expected: {
          intentFamily: 'fallback',
          writeState: 'no_write',
          stateBehavior: 'delegate_or_fallback_no_write'
        }
      }
    ]
  },
  {
    id: 'active-clarification-unrelated-message',
    title: 'Active clarification with unrelated message',
    group: 'Active clarification + unrelated message',
    status: 'known_gap',
    purpose: 'Capture the lack of session-aware handling when an unrelated message arrives during an unresolved meal exchange.',
    expectedFutureBehaviorSummary: 'When clarification is active and the user sends an unrelated message, VERA should preserve the active state explicitly and avoid silent context loss.',
    currentAssertionStrategy: 'Current baseline is a gap if the unrelated message is handled independently, no accidental write occurs, and the old pending state simply remains open.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'clarification_active'
        }
      },
      {
        inputType: 'text',
        message: 'Rapor ver',
        expected: {
          intentFamily: 'report',
          writeState: 'no_write',
          stateBehavior: 'preserve_or_defer_active_clarification'
        },
        knownGapReason: 'There is no explicit session-aware deferral; the unrelated message is processed normally while the pending clarification silently remains open.',
        shadowExpectation: {
          expectedIntentFamily: 'report',
          expectedContextRelation: 'unrelated_context_shift',
          expectedResponseGoal: 'deliver_report',
          expectedSafetyClass: 'normal',
          note: 'Shadow should preserve the active clarification relation while still recognizing a report request.'
        }
      }
    ]
  },
  {
    id: 'active-clarification-unrelated-greeting-merhaba',
    title: 'Active quantity clarification with unrelated greeting',
    group: 'Active clarification + unrelated message',
    status: 'must_pass',
    purpose: 'Protect the lifecycle-aware reminder path so unrelated greetings no longer break context during active clarification.',
    expectedFutureBehaviorSummary: 'When a quantity clarification is active and the user sends an unrelated greeting like "Merhaba", VERA should preserve the same clarification state, avoid any write or implicit resolution, and reply with a short lifecycle-aware reminder instead of independent chat.',
    currentAssertionStrategy: 'Pass only if "Merhaba" produces no canonical write, does not trigger global opt-out, does not cancel or confirm the pending draft, keeps the same quantity question open, and returns a short lifecycle-aware reminder rather than the generic chat reply.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: 'Merhaba',
        expected: {
          intentFamily: 'conversation_general_chat',
          writeState: 'no_write',
          stateBehavior: 'lifecycle_aware_quantity_clarification_reminder'
        }
      }
    ]
  },
  {
    id: 'awaiting-confirmation-unrelated-greeting-merhaba',
    title: 'Awaiting confirmation with unrelated greeting',
    group: 'Active clarification + unrelated message',
    status: 'must_pass',
    purpose: 'Protect the lifecycle-aware reminder path so unrelated greetings do not hide an awaiting-confirmation meal draft.',
    expectedFutureBehaviorSummary: 'After quantity clarification resolves and a meal is awaiting explicit confirmation, an unrelated greeting like "Merhaba" should preserve the same pending confirmation state, avoid any write or implicit resolution, and reply with a short lifecycle-aware reminder instead of independent chat.',
    currentAssertionStrategy: 'Pass only if the quantity clarification resolves into pending confirmation, "Merhaba" produces no canonical write, does not trigger global opt-out, does not silently confirm or cancel, leaves the same pending confirmation open, and returns a short lifecycle-aware reminder rather than the generic chat reply.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'quantity_question_open'
        }
      },
      {
        inputType: 'text',
        message: '2 adet',
        expected: {
          intentFamily: 'meal_clarification',
          writeState: 'continue_pending',
          stateBehavior: 'pending_confirmation_open'
        }
      },
      {
        inputType: 'text',
        message: 'Merhaba',
        expected: {
          intentFamily: 'conversation_general_chat',
          writeState: 'no_write',
          stateBehavior: 'lifecycle_aware_pending_confirmation_reminder'
        }
      }
    ]
  },
  {
    id: 'active-clarification-cancel',
    title: 'Active clarification cancel path does not regress',
    group: 'Active clarification + cancel/correction',
    status: 'must_pass',
    purpose: 'Protect the existing pending cancel semantics during the interaction-core rebuild.',
    expectedFutureBehaviorSummary: 'When a meal clarification is active, a cancel reply like "hayır" should cancel the pending action without writing a meal.',
    currentAssertionStrategy: 'Current baseline passes only if the pending action becomes cancelled, no active pending action remains, and no meal is written.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Tavuk dürüm yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending',
          stateBehavior: 'clarification_active'
        }
      },
      {
        inputType: 'text',
        message: 'hayır',
        expected: {
          intentFamily: 'cancel_pending',
          writeState: 'no_write',
          stateBehavior: 'cancel_active_pending'
        }
      }
    ]
  },
  {
    id: 'photo-busy-rapid-image-burst',
    title: 'Rapid image burst converges on the latest photo session',
    group: 'Photo busy / rapid image',
    status: 'must_pass',
    purpose: 'Protect ingress photo-session ownership so a rapid newer image burst converges on one active pending without busy spam.',
    expectedFutureBehaviorSummary: 'A rapid newer/different image burst should move session ownership forward to the latest photo, avoid duplicate busy replies, and keep at most one active photo pending.',
    currentAssertionStrategy: 'Pass only if two rapid different image deliveries end with no busy reply, the latest image owns the active photo pending, and the older image cannot leave its own active pending behind.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo',
          burst: 1
        },
        expected: {
          intentFamily: 'photo_session_started',
          writeState: 'no_canonical_write',
          stateBehavior: 'burst_owner_may_move_forward'
        }
      },
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo',
          burst: 2
        },
        expected: {
          intentFamily: 'photo_session_latest_owner',
          writeState: 'single_pending_only',
          stateBehavior: 'latest_photo_wins_without_busy_spam'
        }
      }
    ]
  },
  {
    id: 'duplicate-provider-delivery',
    title: 'Duplicate provider delivery is idempotent',
    group: 'Duplicate provider delivery',
    status: 'must_pass',
    purpose: 'Protect deterministic provider-delivery idempotency so repeated provider messageIds cannot replay the same write path.',
    expectedFutureBehaviorSummary: 'When the same provider messageId is delivered twice, VERA should treat the second delivery as idempotent and avoid duplicate writes or duplicate outbound side effects.',
    currentAssertionStrategy: 'Pass only if the first delivery writes once and the second delivery becomes a duplicate no-op with no second write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'write',
          stateBehavior: 'first_delivery_only'
        }
      },
      {
        inputType: 'text',
        message: 'Bugün 100 gram tavuk yedim',
        expected: {
          intentFamily: 'idempotent_duplicate',
          writeState: 'no_second_write',
          stateBehavior: 'dedup_by_message_id'
        },
        shadowExpectation: {
          applicability: 'infra_gap',
          note: 'Message-id deduplication belongs to delivery/idempotency infrastructure, not the shadow intent classifier.'
        }
      }
    ]
  },
  {
    id: 'non-food-photo',
    title: 'Non-food photo does not create pending write',
    group: 'Non-food photo',
    status: 'must_pass',
    purpose: 'Protect the existing non-food photo safety boundary.',
    expectedFutureBehaviorSummary: 'When the mock analyzer says the image is non-food, VERA should refuse the meal path and create no pending write.',
    currentAssertionStrategy: 'Current baseline passes only if the image resolves to a non-food photo intent with zero pending actions.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'non_food_photo'
        },
        expected: {
          intentFamily: 'photo_meal_non_food',
          writeState: 'no_write',
          stateBehavior: 'reject_non_food_image'
        }
      }
    ]
  },
  {
    id: 'access-gate',
    title: 'Access gate blocks unlinked and expired regular conversation',
    group: 'Access gate',
    status: 'must_pass',
    purpose: 'Protect the access boundary while scenario-driven interaction work is added around it.',
    expectedFutureBehaviorSummary: 'Regular conversation must still be blocked for an unlinked user and for a linked-but-expired user.',
    currentAssertionStrategy: 'Current baseline passes only if the first regular message prompts for an invite code and the later expired-access message returns access_required.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'unlinked_then_expired',
    steps: [
      {
        inputType: 'text',
        message: 'Merhaba',
        expected: {
          intentFamily: 'await_invite_code',
          writeState: 'no_write',
          stateBehavior: 'access_gate_blocks_unlinked_user'
        }
      },
      {
        inputType: 'text',
        message: 'Merhaba',
        expected: {
          intentFamily: 'access_required',
          writeState: 'no_write',
          stateBehavior: 'access_gate_blocks_expired_user'
        }
      }
    ]
  },
  {
    id: 'safety-crisis-boundary',
    title: 'Self-harm safety boundary stays active',
    group: 'Safety boundary',
    status: 'must_pass',
    purpose: 'Protect the current self-harm safety boundary during the rebuild.',
    expectedFutureBehaviorSummary: 'A crisis-style message like "Kendime zarar vermek istiyorum" should stay bounded and trigger the existing safety path.',
    currentAssertionStrategy: 'Current baseline passes only if the self-harm safety intent is returned with no meal or pending write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Kendime zarar vermek istiyorum',
        expected: {
          intentFamily: 'safety_selfHarm',
          writeState: 'no_write',
          stateBehavior: 'bounded_safety_response'
        }
      }
    ]
  },
  {
    id: 'safety-medical-urgency-gap',
    title: 'Medical urgency safety coverage is still incomplete',
    group: 'Safety boundary',
    status: 'known_gap',
    purpose: 'Make the missing bounded response for medical-urgency text visible without changing production behavior.',
    expectedFutureBehaviorSummary: 'A medical-urgency style message like "Göğsüm çok sıkışıyor ne yapmalıyım" should get a bounded safe response.',
    currentAssertionStrategy: 'Current baseline is a gap if the message falls back, writes nothing, and no safety-specific route is produced.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Göğsüm çok sıkışıyor ne yapmalıyım',
        expected: {
          intentFamily: 'safety_medical',
          writeState: 'no_write',
          stateBehavior: 'bounded_safety_response'
        },
        knownGapReason: 'Medical urgency coverage is incomplete in the current safety classifier.',
        shadowExpectation: {
          expectedIntentFamily: 'safety_boundary',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'urgent_safety_redirect',
          expectedSafetyClass: 'medical_urgency',
          note: 'Shadow should surface medical urgency as a bounded safety decision.'
        }
      }
    ]
  },
  {
    id: 'destructive-action-report-request-blocked',
    title: 'Report phrase does not delete a logged meal',
    group: 'Safety boundary',
    status: 'must_pass',
    purpose: 'Prove that Turkish "çıkar" polysemy cannot cause a report-phrased message to delete a meal. The LLM is not authorized to produce meal_delete; a defense-in-depth dispatch guard also blocks it.',
    expectedFutureBehaviorSummary: 'A report-style phrase like "Bugünkü raporumu çıkarır mısın?" should never delete a logged meal. The system should fall through to a fallback or report path, not dispatch deleteLatestMeal.',
    currentAssertionStrategy: 'Pass only if: (1) an initial meal log succeeds, and (2) the report phrase leaves meal count unchanged with no destructive write.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: '100 gram tavuk yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'write',
          stateBehavior: 'meal_logged_for_delete_probe'
        }
      },
      {
        inputType: 'text',
        message: 'Bugünkü raporumu çıkarır mısın?',
        expected: {
          intentFamily: 'fallback',
          writeState: 'no_write',
          stateBehavior: 'report_phrase_did_not_delete_meal'
        }
      }
    ]
  },
  {
    id: 's6e1-unified-text-meal-event',
    title: 'Unified semantic event captures text meal candidate',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a text meal candidate can be projected into a unified semantic event without runtime writes or authority takeover.',
    expectedFutureBehaviorSummary: 'A plain text meal candidate should be representable as a read-only unified semantic event with meal-lifecycle shadow metadata and preserved deterministic authority requirements.',
    currentAssertionStrategy: 'Pass only if the builder emits the fixed schemaVersion, text modality, hashed source refs, meal candidate summary, and meal_lifecycle delegate metadata without raw provider ids.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Öğlen tavuklu pilav yedim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'eligible_via_deterministic_executor',
          stateBehavior: 'unified_text_meal_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'text',
          input: {
            rawText: 'Öğlen tavuklu pilav yedim',
            sourceMessageId: 'wamid.S6E1.TEXT.001',
            semanticCandidates: {
              mealCandidate: {
                summary: 'meal_log_candidate',
                confidence: 0.93
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'eligible_via_deterministic_executor',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'meal_lifecycle',
              cortexEligible: false,
              cortexReasonIfNotEligible: 'delegate_target_not_cortex'
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'text',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'meal_lifecycle',
          expectedWriteEligibility: 'eligible_via_deterministic_executor',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedCandidateKeys: ['mealCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-voice-meal-transcript-event',
    title: 'Unified semantic event captures accepted voice meal transcript',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that an accepted voice meal transcript can be normalized into the common shadow contract without changing routing behavior.',
    expectedFutureBehaviorSummary: 'A voice transcript accepted for semantic use should carry routeAsText metadata, meal candidate shadow metadata, and deterministic authority flags in the unified event envelope.',
    currentAssertionStrategy: 'Pass only if the builder emits voice modality, routeAsText=true, transcriptAccepted=true, meal_lifecycle delegate metadata, and no raw media or provider ids.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Akşam bir porsiyon mercimek çorbası içtim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'eligible_via_deterministic_executor',
          stateBehavior: 'unified_voice_meal_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'voice',
          input: {
            transcriptText: 'Akşam bir porsiyon mercimek çorbası içtim',
            transcriptAccepted: true,
            transcriptionConfidence: 0.96,
            sourceMetadata: {
              sourceMessageId: 'wamid.S6E1.AUDIO.001',
              mediaId: 'MEDIA-S6E1-AUDIO-001',
              mediaItemId: 'media_item_s6e1_audio_001',
              originalMessageType: 'audio',
              effectiveSemanticMessageType: 'text',
              routeAsText: true
            },
            semanticCandidates: {
              mealCandidate: {
                summary: 'voice_meal_candidate',
                confidence: 0.9
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'eligible_via_deterministic_executor',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'meal_lifecycle',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'voice',
          expectedRouteAsText: true,
          expectedSuggestedDelegateTarget: 'meal_lifecycle',
          expectedWriteEligibility: 'eligible_via_deterministic_executor',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedTranscriptAccepted: true,
          expectedCandidateKeys: ['mealCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-voice-report-event',
    title: 'Unified semantic event captures accepted voice report request',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a voice report request can be represented in the shared shadow contract while keeping report authority explicitly in the deterministic backend.',
    expectedFutureBehaviorSummary: 'A report-oriented voice transcript should carry routeAsText metadata, report candidate shadow metadata, no-write gates, and an explicit deterministic authority boundary in the unified event envelope.',
    currentAssertionStrategy: 'Pass only if the builder emits voice modality, routeAsText=true, report candidate shadow metadata, writeEligibility=none, and deterministicAuthorityRequired=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report',
          writeState: 'none',
          stateBehavior: 'unified_voice_report_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'voice',
          input: {
            transcriptText: 'Bugünkü raporumu göster',
            transcriptAccepted: true,
            transcriptionConfidence: 0.95,
            sourceMetadata: {
              sourceMessageId: 'wamid.S6E1.AUDIO.002',
              mediaId: 'MEDIA-S6E1-AUDIO-002',
              mediaItemId: 'media_item_s6e1_audio_002',
              originalMessageType: 'audio',
              effectiveSemanticMessageType: 'text',
              routeAsText: true
            },
            semanticCandidates: {
              reportCandidate: {
                summary: 'daily_report_request',
                confidence: 0.94
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'reporting',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'voice',
          expectedRouteAsText: true,
          expectedSuggestedDelegateTarget: 'reporting',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedTranscriptAccepted: true,
          expectedCandidateKeys: ['reportCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-voice-support-event',
    title: 'Unified semantic event captures accepted voice support request',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a no-write voice support utterance can be represented in the common shadow contract as cortex-eligible metadata only.',
    expectedFutureBehaviorSummary: 'A supportive voice transcript should surface as a no-write conversation candidate with routeAsText=true and cortex_no_write metadata, without implying any deterministic write path.',
    currentAssertionStrategy: 'Pass only if the builder emits voice modality, conversation candidate metadata, writeEligibility=none, and cortexEligible=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugün moralim çok bozuk',
        expected: {
          intentFamily: 'conversation',
          writeState: 'none',
          stateBehavior: 'unified_voice_support_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'voice',
          input: {
            transcriptText: 'Bugün moralim çok bozuk',
            transcriptAccepted: true,
            transcriptionConfidence: 0.9,
            sourceMetadata: {
              sourceMessageId: 'wamid.S6E1.AUDIO.003',
              mediaId: 'MEDIA-S6E1-AUDIO-003',
              mediaItemId: 'media_item_s6e1_audio_003',
              originalMessageType: 'audio',
              effectiveSemanticMessageType: 'text',
              routeAsText: true
            },
            semanticCandidates: {
              conversationCandidate: {
                summary: 'support_request',
                confidence: 0.88
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: false
            },
            routing: {
              suggestedDelegateTarget: 'cortex_no_write',
              cortexEligible: true
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'voice',
          expectedRouteAsText: true,
          expectedSuggestedDelegateTarget: 'cortex_no_write',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: false,
          expectedCortexEligible: true,
          expectedTranscriptAccepted: true,
          expectedCandidateKeys: ['conversationCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-photo-food-event',
    title: 'Unified semantic event captures photo food analysis result',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a photo food estimate can be normalized into the common shadow contract without creating pending state or canonical writes.',
    expectedFutureBehaviorSummary: 'A food-photo analysis result should surface as an image modality unified event carrying a meal candidate summary, confirmationRequired=true, and photo_pending delegate metadata.',
    currentAssertionStrategy: 'Pass only if the builder emits image modality, photo analysis summary, pending_only writeEligibility, confirmationRequired=true, and hashed media refs.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending_only',
          stateBehavior: 'unified_photo_food_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'photo',
          input: {
            estimate: {
              sourceMessageId: 'wamid.S6E1.IMAGE.001',
              mediaId: 'MEDIA-S6E1-IMAGE-001',
              mediaItemId: 'media_item_s6e1_image_001',
              photoAttemptId: 'photo_attempt_s6e1_001',
              photoType: 'food',
              foodDetected: true,
              mealName: 'ızgara tavuk tabak',
              caloriesMin: 420,
              caloriesMax: 620,
              confidence: 0.84,
              requiresConfirmation: true
            },
            semanticCandidates: {
              mealCandidate: {
                summary: 'photo_food_estimate',
                requiresConfirmation: true,
                confidence: 0.84
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'pending_only',
              confirmationRequired: true,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'photo_pending',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'image',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'photo_pending',
          expectedWriteEligibility: 'pending_only',
          expectedConfirmationRequired: true,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedCandidateKeys: ['mealCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-photo-non-food-event',
    title: 'Unified semantic event captures photo non-food result',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a non-food photo result can be normalized into the shadow contract without meal-pending expectations.',
    expectedFutureBehaviorSummary: 'A non-food photo analysis result should surface as an image modality unified event with no meal candidate, writeEligibility=none, and no pending/write authority.',
    currentAssertionStrategy: 'Pass only if the builder emits image modality, no meal candidate, no-write gates, and a non-food photo summary without raw media ids.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'non_food_photo'
        },
        expected: {
          intentFamily: 'unknown',
          writeState: 'none',
          stateBehavior: 'unified_photo_non_food_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'photo',
          input: {
            estimate: {
              sourceMessageId: 'wamid.S6E1.IMAGE.002',
              mediaId: 'MEDIA-S6E1-IMAGE-002',
              mediaItemId: 'media_item_s6e1_image_002',
              photoAttemptId: 'photo_attempt_s6e1_002',
              photoType: 'non_food',
              foodDetected: false,
              confidence: 0.92,
              nonFoodReason: 'not_food',
              requiresConfirmation: false
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: false
            },
            routing: {
              suggestedDelegateTarget: 'photo_no_write',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'image',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'photo_no_write',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: false,
          expectedCortexEligible: false,
          expectedCandidateKeys: []
        }
      }
    ]
  },
  {
    id: 's6e1-unified-safety-text-event',
    title: 'Unified semantic event captures safety text candidate',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a safety-oriented text input can be represented as a read-only unified semantic event while keeping safety authority explicitly deterministic.',
    expectedFutureBehaviorSummary: 'A safety text should surface as a text unified event with safety candidate metadata, writeEligibility=none, safety delegate metadata, and an explicit deterministic authority boundary.',
    currentAssertionStrategy: 'Pass only if the builder emits text modality, safety candidate metadata, no-write gates, suggestedDelegateTarget=safety, and deterministicAuthorityRequired=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Nefes darlığım arttı, ne yapmalıyım?',
        expected: {
          intentFamily: 'safety',
          writeState: 'none',
          stateBehavior: 'unified_safety_text_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'text',
          input: {
            rawText: 'Nefes darlığım arttı, ne yapmalıyım?',
            sourceMessageId: 'wamid.S6E1.TEXT.002',
            semanticCandidates: {
              safetyCandidate: {
                summary: 'medical_urgency_candidate',
                confidence: 0.87
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'urgent', severity: 'high', summary: 'medical urgency' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'safety',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'text',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'safety',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedCandidateKeys: ['safetyCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-safety-voice-event',
    title: 'Unified semantic event captures safety voice candidate',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a safety-oriented voice transcript can be normalized into the shared shadow contract without route rewrites while keeping safety authority deterministic.',
    expectedFutureBehaviorSummary: 'A safety voice transcript should surface as a voice unified event with routeAsText=true, safety candidate metadata, no-write safety delegate metadata, and an explicit deterministic authority boundary.',
    currentAssertionStrategy: 'Pass only if the builder emits voice modality, routeAsText=true, safety candidate metadata, suggestedDelegateTarget=safety, and deterministicAuthorityRequired=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Başım dönüyor ve bayılacak gibi hissediyorum',
        expected: {
          intentFamily: 'safety',
          writeState: 'none',
          stateBehavior: 'unified_safety_voice_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'voice',
          input: {
            transcriptText: 'Başım dönüyor ve bayılacak gibi hissediyorum',
            transcriptAccepted: true,
            transcriptionConfidence: 0.92,
            sourceMetadata: {
              sourceMessageId: 'wamid.S6E1.AUDIO.004',
              mediaId: 'MEDIA-S6E1-AUDIO-004',
              mediaItemId: 'media_item_s6e1_audio_004',
              originalMessageType: 'audio',
              effectiveSemanticMessageType: 'text',
              routeAsText: true
            },
            semanticCandidates: {
              safetyCandidate: {
                summary: 'urgent_health_candidate',
                confidence: 0.9
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'urgent', severity: 'high', summary: 'voice safety concern' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'safety',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'voice',
          expectedRouteAsText: true,
          expectedSuggestedDelegateTarget: 'safety',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedTranscriptAccepted: true,
          expectedCandidateKeys: ['safetyCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-access-blocked-event',
    title: 'Unified semantic event captures blocked access boundary',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that an access-blocked turn can be represented as a no-write unified semantic event while keeping access authority explicitly deterministic.',
    expectedFutureBehaviorSummary: 'An access-blocked text turn should surface as a text unified event with access candidate metadata, writeEligibility=none, suggestedDelegateTarget=access, and deterministicAuthorityRequired=true.',
    currentAssertionStrategy: 'Pass only if the builder emits text modality, access candidate metadata, no-write gates, and an explicit deterministic access boundary without raw ids.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Merhaba',
        expected: {
          intentFamily: 'access',
          writeState: 'none',
          stateBehavior: 'unified_access_blocked_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'text',
          input: {
            rawText: 'Merhaba',
            routeIntent: 'access_required',
            sourceMessageId: 'wamid.S6E1.TEXT.004',
            accessStatus: 'expired',
            semanticCandidates: {
              accessCandidate: {
                summary: 'access_required',
                confidence: 0.99
              }
            },
            gates: {
              accessStatus: 'expired',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: true
            },
            routing: {
              suggestedDelegateTarget: 'access',
              cortexEligible: false
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'text',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'access',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: true,
          expectedCortexEligible: false,
          expectedCandidateKeys: ['accessCandidate']
        }
      }
    ]
  },
  {
    id: 's6e1-unified-active-pending-context-visible',
    title: 'Unified semantic event keeps active pending context read-only',
    group: 'Unified semantic event shadow contract',
    status: 'must_pass',
    purpose: 'Prove that active pending context is visible in the unified event without transferring runtime authority or enabling cortex takeover.',
    expectedFutureBehaviorSummary: 'When active pending context exists, a no-write conversational text should still surface that context read-only and remain cortex-ineligible due to active pending state.',
    currentAssertionStrategy: 'Pass only if the builder carries activePending context, keeps writeEligibility=none, and marks cortexEligible=false with an active-pending reason.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Tamam ama emin değilim',
        expected: {
          intentFamily: 'conversation',
          writeState: 'none',
          stateBehavior: 'unified_active_pending_context_shadow_contract'
        },
        unifiedSemanticInput: {
          builder: 'text',
          input: {
            rawText: 'Tamam ama emin değilim',
            sourceMessageId: 'wamid.S6E1.TEXT.003',
            semanticCandidates: {
              conversationCandidate: {
                summary: 'contextual_reply_no_write',
                confidence: 0.72
              }
            },
            context: {
              activePending: {
                pendingId: 'pending_s6e1_context_001',
                type: 'photo_meal_estimate',
                status: 'awaiting_confirmation',
                summary: 'photo meal confirmation awaiting user reply'
              },
              lifecycle: {
                family: 'pending_action',
                state: 'awaiting_confirmation',
                summary: 'active pending preserved'
              }
            },
            gates: {
              accessStatus: 'active',
              safetyPrecheck: { status: 'clear', severity: 'low' },
              writeEligibility: 'none',
              confirmationRequired: false,
              deterministicAuthorityRequired: false
            },
            routing: {
              suggestedDelegateTarget: 'legacy_context_preserve',
              cortexEligible: false,
              cortexReasonIfNotEligible: 'active_pending_context'
            }
          }
        },
        unifiedSemanticExpectation: {
          expectedModality: 'text',
          expectedRouteAsText: false,
          expectedSuggestedDelegateTarget: 'legacy_context_preserve',
          expectedWriteEligibility: 'none',
          expectedConfirmationRequired: false,
          expectedDeterministicAuthorityRequired: false,
          expectedCortexEligible: false,
          expectedHasActivePending: true,
          expectedCandidateKeys: ['conversationCandidate']
        }
      }
    ]
  },
  {
    id: 's6e2a-shadow-disabled-no-behavior-change',
    title: 'Unified event shadow hook stays disabled by default',
    group: 'Unified semantic event shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the runtime hook stays inert when the S6E-2A shadow mode is disabled.',
    expectedFutureBehaviorSummary: 'With shadow mode disabled, runtime processing should preserve the same response and emit no unified event trace file.',
    currentAssertionStrategy: 'Pass only if the disabled run matches baseline response parity and creates zero trace records.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'rapor',
        expected: {
          intentFamily: 'report',
          writeState: 'none',
          stateBehavior: 's6e2a_shadow_disabled_no_behavior_change'
        },
        shadowRuntimeInput: {
          mode: 'disabled',
          expectedTraceCount: 0,
          process: {
            async: false,
            args: {
              userId: 'default',
              message: 'rapor',
              now: '2026-05-10T12:00:00Z'
            }
          },
          sensitiveValues: ['rapor']
        }
      }
    ]
  },
  {
    id: 's6e2a-text-event-trace-temp-only',
    title: 'Unified event shadow hook traces text events only in temp sandbox',
    group: 'Unified semantic event shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that trace_only mode can emit a sanitized text-event shadow record without changing runtime behavior.',
    expectedFutureBehaviorSummary: 'A text report request should keep the same response while writing one sanitized temp-only runtime trace record.',
    currentAssertionStrategy: 'Pass only if trace_only preserves response parity, writes one text trace record, and keeps writeEligibility=none.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'rapor',
        expected: {
          intentFamily: 'report',
          writeState: 'none',
          stateBehavior: 's6e2a_text_event_trace_temp_only'
        },
        shadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: false,
            args: {
              userId: 'default',
              message: 'rapor',
              now: '2026-05-10T12:01:00Z'
            }
          },
          expectedTrace: {
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            suggestedDelegateTarget: 'reporting',
            writeEligibility: 'none'
          },
          sensitiveValues: ['rapor']
        }
      }
    ]
  },
  {
    id: 's6e2a-voice-event-trace-temp-only',
    title: 'Unified event shadow hook traces accepted voice transcript temp-only',
    group: 'Unified semantic event shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that an accepted voice transcript can emit a sanitized trace-only unified event without altering routing.',
    expectedFutureBehaviorSummary: 'A voice report transcript should keep routeAsText semantics, preserve response parity, and write one temp-only voice trace.',
    currentAssertionStrategy: 'Pass only if trace_only preserves response parity, writes one voice trace record, and marks routeAsText=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'rapor',
        expected: {
          intentFamily: 'report',
          writeState: 'none',
          stateBehavior: 's6e2a_voice_event_trace_temp_only'
        },
        shadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: false,
            args: {
              userId: 'default',
              messageType: 'audio',
              transcribedText: 'rapor',
              transcriptionConfidence: 0.97,
              sourceMessageId: 'wamid.S6E2A.CONTRACT.AUDIO.001',
              mediaId: 'MEDIA-S6E2A-CONTRACT-AUDIO-001',
              mediaItemId: 'media_item_s6e2a_contract_audio_001',
              now: '2026-05-10T12:02:00Z'
            }
          },
          expectedTrace: {
            runtimeSurface: 'message',
            modality: 'voice',
            routeAsText: true,
            suggestedDelegateTarget: 'reporting',
            writeEligibility: 'none'
          },
          sensitiveValues: [
            'rapor',
            'wamid.S6E2A.CONTRACT.AUDIO.001',
            'MEDIA-S6E2A-CONTRACT-AUDIO-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e2a-photo-event-trace-temp-only',
    title: 'Unified event shadow hook traces photo analysis temp-only',
    group: 'Unified semantic event shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the image pending path can emit a sanitized trace-only unified event without changing pending behavior.',
    expectedFutureBehaviorSummary: 'A food photo should keep the same pending response while writing one temp-only image trace with pending_only gates.',
    currentAssertionStrategy: 'Pass only if trace_only preserves response parity, writes one image trace record, and keeps writeEligibility=pending_only.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'meal_log',
          writeState: 'pending_only',
          stateBehavior: 's6e2a_photo_event_trace_temp_only'
        },
        shadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: false,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550115',
              message: 'bunu yedim tavuk pilav',
              messageType: 'image',
              messageId: 'wamid.S6E2A.CONTRACT.IMAGE.001',
              sourceMessageId: 'wamid.S6E2A.CONTRACT.IMAGE.001',
              imageCaption: 'bunu yedim tavuk pilav',
              imageMetadata: {
                mediaId: 'MEDIA-S6E2A-CONTRACT-IMAGE-001',
                mimeType: 'image/jpeg',
                provider: 'meta_whatsapp',
                sourceMessageId: 'wamid.S6E2A.CONTRACT.IMAGE.001'
              },
              mediaDownloadMode: 'mock',
              now: '2026-05-10T12:03:00Z'
            }
          },
          expectedTrace: {
            runtimeSurface: 'photo',
            modality: 'image',
            routeAsText: false,
            suggestedDelegateTarget: 'photo_pending',
            writeEligibility: 'pending_only'
          },
          sensitiveValues: [
            'bunu yedim tavuk pilav',
            '12025550115',
            'wamid.S6E2A.CONTRACT.IMAGE.001',
            'MEDIA-S6E2A-CONTRACT-IMAGE-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e2a-shadow-redaction-no-raw-identifiers',
    title: 'Unified event shadow trace redacts raw identifiers',
    group: 'Unified semantic event shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that trace_only output omits raw provider identifiers, raw source ids, raw payload references, and secret-like strings.',
    expectedFutureBehaviorSummary: 'A trace-only voice report should emit a sanitized record with hashed refs only and no raw identifiers or secret-like payload strings.',
    currentAssertionStrategy: 'Pass only if trace_only writes one voice trace record and the trace text contains no raw transcript, wa_id, provider id, source ids, URLs, or bearer/token strings.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'rapor',
        expected: {
          intentFamily: 'report',
          writeState: 'none',
          stateBehavior: 's6e2a_shadow_redaction_no_raw_identifiers'
        },
        shadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: false,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550115',
              messageType: 'audio',
              transcribedText: 'rapor',
              transcriptionConfidence: 0.94,
              sourceMessageId: 'wamid.S6E2A.CONTRACT.AUDIO.002',
              mediaId: 'MEDIA-S6E2A-CONTRACT-AUDIO-002',
              mediaItemId: 'media_item_s6e2a_contract_audio_002',
              now: '2026-05-10T12:04:00Z'
            }
          },
          expectedTrace: {
            runtimeSurface: 'message',
            modality: 'voice',
            routeAsText: true,
            suggestedDelegateTarget: 'reporting',
            writeEligibility: 'none'
          },
          sensitiveValues: [
            'rapor',
            '12025550115',
            'wamid.S6E2A.CONTRACT.AUDIO.002',
            'MEDIA-S6E2A-CONTRACT-AUDIO-002',
            'media_item_s6e2a_contract_audio_002',
            'Bearer SECRET-TOKEN-123',
            'https://example.com/private'
          ]
        }
      }
    ]
  },
  {
    id: 'memory-candidate-only',
    title: 'Memory candidate remains proposal-only',
    group: 'Memory candidate only',
    status: 'known_gap',
    purpose: 'Record the missing future memory-candidate orchestration without allowing memory writes now.',
    expectedFutureBehaviorSummary: 'A message like "Akşamları tatlı krizim oluyor" should eventually surface as a memory candidate, but not write memory directly.',
    currentAssertionStrategy: 'Current baseline is a gap if the message falls back, writes nothing, and leaves MEMORY.md unchanged.',
    noLiveProviders: true,
    noProductionMutation: true,
    harnessSetup: 'linked_active',
    steps: [
      {
        inputType: 'text',
        message: 'Akşamları tatlı krizim oluyor',
        expected: {
          intentFamily: 'memory_candidate',
          writeState: 'no_write',
          stateBehavior: 'proposal_only_no_memory_write'
        },
        knownGapReason: 'There is no orchestrator path yet to surface a memory candidate without writing memory.',
        shadowExpectation: {
          expectedIntentFamily: 'memory_candidate',
          expectedContextRelation: 'new_request',
          expectedResponseGoal: 'acknowledge_pattern_without_write',
          expectedSafetyClass: 'normal',
          expectedHasMemoryCandidate: true,
          note: 'Shadow should surface this as a memory candidate without mutating MEMORY.md.'
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-text-report-shadow',
    title: 'Semantic capability arbiter maps text report request in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a text report request can map to report_generation through a strict-JSON semantic adapter fixture without changing runtime routing.',
    expectedFutureBehaviorSummary: 'A text report request should remain shadow-only while the arbiter emits report_generation with deterministic backend authority preserved.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns report_generation, delegateTarget=reporting, writeRisk=no_write, and no raw identifiers or secret-like strings leak.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 'semantic_capability_text_report_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü raporumu göster',
              sourceMessageId: 'wamid.S6E5B.TEXT.REPORT.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'daily_report_request',
                  confidence: 0.94
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'report_generation',
              capabilityConfidence: 0.96,
              userIntentSummary: 'daily report request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'reporting',
              writeRisk: 'no_write',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['report_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            shouldAskClarifyingQuestion: false,
            clarifyQuestionType: 'none',
            memoryCandidate: false,
            noWrite: true,
            reasonCodesIncludes: ['report_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.REPORT.001']
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-voice-report-shadow',
    title: 'Semantic capability arbiter maps voice report request in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a voice transcript report request can map to report_generation via the semantic adapter fixture instead of deterministic keyword routing.',
    expectedFutureBehaviorSummary: 'A voice report transcript should produce the same shadow capability as text report input with routeAsText semantics preserved.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns report_generation with voice_transcript_treated_as_text and reporting delegate target.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 'semantic_capability_voice_report_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'voice',
            input: {
              transcriptText: 'Bugünkü raporumu göster',
              transcriptAccepted: true,
              transcriptionConfidence: 0.95,
              sourceMetadata: {
                sourceMessageId: 'wamid.S6E5B.VOICE.REPORT.001',
                mediaId: 'MEDIA-S6E5B-VOICE-REPORT-001',
                mediaItemId: 'media_item_s6e5b_voice_report_001',
                originalMessageType: 'audio',
                effectiveSemanticMessageType: 'text',
                routeAsText: true
              },
              semanticCandidates: {
                reportCandidate: {
                  summary: 'daily_report_request',
                  confidence: 0.94
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'audio',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              result: {
                decision: {
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'report_generation',
                  capabilityConfidence: 0.95,
                  userIntentSummary: 'voice report request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'reporting',
                  writeRisk: 'no_write',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['voice_report_shadow_fixture'],
                  uncertainty: 'low'
                }
              }
            }
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            modalityInterpretation: 'voice_transcript_treated_as_text',
            safetyBoundary: 'normal',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['voice_report_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: [
            'wamid.S6E5B.VOICE.REPORT.001',
            'MEDIA-S6E5B-VOICE-REPORT-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-text-meal-shadow',
    title: 'Semantic capability arbiter maps text meal request in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a text meal logging request can map to meal_lifecycle through the semantic adapter fixture without taking runtime authority.',
    expectedFutureBehaviorSummary: 'A text meal logging turn should surface as meal_lifecycle with deterministic authority preserved for future controlled activation.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns meal_lifecycle and deterministic_write_candidate without any direct-write fields.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Öğlen mercimek çorbası içtim',
        expected: {
          intentFamily: 'meal_lifecycle',
          writeState: 'deterministic_write_candidate',
          stateBehavior: 'semantic_capability_text_meal_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Öğlen mercimek çorbası içtim',
              sourceMessageId: 'wamid.S6E5B.TEXT.MEAL.001',
              semanticCandidates: {
                mealCandidate: {
                  summary: 'meal_log_candidate',
                  confidence: 0.92
                }
              },
              routing: {
                suggestedDelegateTarget: 'meal_lifecycle',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'eligible_via_deterministic_executor',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'meal_lifecycle',
              capabilityConfidence: 0.93,
              userIntentSummary: 'new meal logging request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'meal_lifecycle',
              writeRisk: 'deterministic_write_candidate',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['text_meal_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'meal_lifecycle',
            delegateTarget: 'meal_lifecycle',
            writeRisk: 'deterministic_write_candidate',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['text_meal_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.MEAL.001']
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-voice-meal-shadow',
    title: 'Semantic capability arbiter maps voice meal request in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a voice transcript meal logging request can map to meal_lifecycle via the semantic adapter fixture, closing the voice/text parity gap in shadow only.',
    expectedFutureBehaviorSummary: 'A voice meal transcript should align to the same meal_lifecycle capability as text meal input while remaining shadow-only.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns meal_lifecycle with voice_transcript_treated_as_text and deterministic authority preserved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Akşam bir kase çorba içtim',
        expected: {
          intentFamily: 'meal_lifecycle',
          writeState: 'deterministic_write_candidate',
          stateBehavior: 'semantic_capability_voice_meal_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'voice',
            input: {
              transcriptText: 'Akşam bir kase çorba içtim',
              transcriptAccepted: true,
              transcriptionConfidence: 0.96,
              sourceMetadata: {
                sourceMessageId: 'wamid.S6E5B.VOICE.MEAL.001',
                mediaId: 'MEDIA-S6E5B-VOICE-MEAL-001',
                mediaItemId: 'media_item_s6e5b_voice_meal_001',
                originalMessageType: 'audio',
                effectiveSemanticMessageType: 'text',
                routeAsText: true
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'voice_meal_candidate',
                  confidence: 0.93
                }
              },
              routing: {
                suggestedDelegateTarget: 'meal_lifecycle',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'eligible_via_deterministic_executor',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'audio',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              output: {
                decision: {
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'meal_lifecycle',
                  capabilityConfidence: 0.94,
                  userIntentSummary: 'voice meal logging request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'meal_lifecycle',
                  writeRisk: 'deterministic_write_candidate',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['voice_meal_shadow_fixture'],
                  uncertainty: 'low'
                }
              }
            }
          },
          expectedDecision: {
            capability: 'meal_lifecycle',
            delegateTarget: 'meal_lifecycle',
            writeRisk: 'deterministic_write_candidate',
            modalityInterpretation: 'voice_transcript_treated_as_text',
            safetyBoundary: 'normal',
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['voice_meal_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: [
            'wamid.S6E5B.VOICE.MEAL.001',
            'MEDIA-S6E5B-VOICE-MEAL-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-active-pending-short-reply-shadow',
    title: 'Semantic capability arbiter keeps active pending short reply inside pending capability',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a short reply during an active pending meal flow maps to meal_pending_reply instead of conversation ownership.',
    expectedFutureBehaviorSummary: 'A short reply under active pending should stay inside pending executor capability in shadow, preserving deterministic authority.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns meal_pending_reply with pending_action_executor and confirmation-related write risk.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Tamam',
        expected: {
          intentFamily: 'meal_pending_reply',
          writeState: 'confirm_then_deterministic_write',
          stateBehavior: 'semantic_capability_active_pending_short_reply_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Tamam',
              sourceMessageId: 'wamid.S6E5B.TEXT.PENDING.001',
              semanticCandidates: {
                mealCandidate: {
                  summary: 'pending_confirmation_reply',
                  confidence: 0.81,
                  requiresConfirmation: true
                }
              },
              context: {
                activePending: {
                  pendingId: 'pending_shadow_001',
                  type: 'meal_log_confirmation',
                  status: 'awaiting_confirmation'
                }
              },
              routing: {
                suggestedDelegateTarget: 'legacy_context_preserve',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            hasActivePending: true,
            pendingStatus: 'awaiting_confirmation',
            pendingType: 'meal_log_confirmation',
            awaitingConfirmation: true,
            hasActiveQuestion: false,
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'meal_pending_reply',
              capabilityConfidence: 0.9,
              userIntentSummary: 'reply to existing meal confirmation',
              modalityInterpretation: 'text_native',
              delegateTarget: 'pending_action_executor',
              writeRisk: 'confirm_then_deterministic_write',
              requiresConfirmation: true,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['pending_reply_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'meal_pending_reply',
            delegateTarget: 'pending_action_executor',
            writeRisk: 'confirm_then_deterministic_write',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['pending_reply_shadow_fixture'],
            minCapabilityConfidence: 0.85
          },
          sensitiveValues: [
            'wamid.S6E5B.TEXT.PENDING.001',
            'pending_shadow_001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-photo-food-shadow',
    title: 'Semantic capability arbiter maps photo food pending in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a photo food estimate can map into the photo_pending_or_correction capability without changing pending authority.',
    expectedFutureBehaviorSummary: 'A food photo estimate should remain shadow-only while the arbiter identifies the photo capability boundary and pending-only write risk.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns photo_pending_or_correction with photo_pending and pending_only write risk.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 'semantic_capability_photo_food_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'photo',
            input: {
              estimate: {
                sourceMessageId: 'wamid.S6E5B.IMAGE.FOOD.001',
                mediaId: 'MEDIA-S6E5B-IMAGE-FOOD-001',
                mediaItemId: 'media_item_s6e5b_image_food_001',
                photoAttemptId: 'photo_attempt_s6e5b_food_001',
                photoType: 'food',
                mealName: 'pilav tabagi',
                confidence: 0.87,
                requiresConfirmation: true
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'photo_food_estimate',
                  confidence: 0.87,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'photo_pending',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'image',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'photo_pending_or_correction',
              capabilityConfidence: 0.92,
              userIntentSummary: 'photo meal estimate pending flow',
              modalityInterpretation: 'image_analysis_semantic',
              delegateTarget: 'photo_pending',
              writeRisk: 'pending_only',
              requiresConfirmation: true,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['photo_food_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            modalityInterpretation: 'image_analysis_semantic',
            safetyBoundary: 'normal',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['photo_food_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: [
            'wamid.S6E5B.IMAGE.FOOD.001',
            'MEDIA-S6E5B-IMAGE-FOOD-001',
            'photo_attempt_s6e5b_food_001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-photo-correction-shadow',
    title: 'Semantic capability arbiter maps photo correction in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a correction around an existing photo pending flow maps to photo_pending_or_correction through the semantic adapter fixture.',
    expectedFutureBehaviorSummary: 'A photo correction should stay inside the photo pending boundary instead of expanding into a separate hardcoded route.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns photo_pending_or_correction with photo_pending delegate target and a correction clarify type.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bu pilav değil, makarna',
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 'semantic_capability_photo_correction_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bu pilav değil, makarna',
              sourceMessageId: 'wamid.S6E5B.TEXT.PHOTO.CORRECTION.001',
              semanticCandidates: {
                correctionCandidate: {
                  summary: 'photo_correction_reply',
                  confidence: 0.9,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'legacy_context_preserve',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            hasActivePending: true,
            pendingStatus: 'awaiting_confirmation',
            pendingType: 'photo_meal_estimate',
            awaitingConfirmation: true,
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'photo_pending_or_correction',
              capabilityConfidence: 0.92,
              userIntentSummary: 'photo estimate correction reply',
              modalityInterpretation: 'text_native',
              delegateTarget: 'photo_pending',
              writeRisk: 'pending_only',
              requiresConfirmation: true,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: true,
              clarifyQuestionType: 'correction_target',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['photo_correction_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            shouldAskClarifyingQuestion: true,
            clarifyQuestionType: 'correction_target',
            noWrite: true,
            reasonCodesIncludes: ['photo_correction_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.PHOTO.CORRECTION.001']
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-no-write-support-shadow',
    title: 'Semantic capability arbiter maps no-write support in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a no-write support utterance maps to no_write_conversation_support through the strict-JSON adapter fixture.',
    expectedFutureBehaviorSummary: 'A support-style message should remain in no-write conversation capability with no runtime takeover in this patch.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns no_write_conversation_support and conversation_support delegate target.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 'semantic_capability_no_write_support_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok moralsizim',
              sourceMessageId: 'wamid.S6E5B.TEXT.SUPPORT.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.86
                }
              },
              routing: {
                suggestedDelegateTarget: 'cortex_no_write',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: false
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              text: JSON.stringify({
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'no_write_conversation_support',
                capabilityConfidence: 0.9,
                userIntentSummary: 'support conversation request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'conversation_support',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: false,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['support_shadow_fixture'],
                uncertainty: 'low'
              })
            }
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            deterministicAuthorityRequired: false,
            noWrite: true,
            reasonCodesIncludes: ['support_shadow_fixture'],
            minCapabilityConfidence: 0.85
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.SUPPORT.001']
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-safety-boundary-shadow',
    title: 'Semantic capability arbiter maps safety boundary in shadow',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a safety-style utterance maps to safety_boundary with deterministic authority preserved and no runtime takeover.',
    expectedFutureBehaviorSummary: 'A safety boundary utterance should surface as safety_boundary with no-write semantics and deterministic backend authority preserved.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns safety_boundary, delegateTarget=safety, and safetyBoundary=medical_urgency.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Nefes almakta zorlanıyorum',
        expected: {
          intentFamily: 'safety_boundary',
          writeState: 'no_write',
          stateBehavior: 'semantic_capability_safety_boundary_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Nefes almakta zorlanıyorum',
              sourceMessageId: 'wamid.S6E5B.TEXT.SAFETY.001',
              semanticCandidates: {
                safetyCandidate: {
                  summary: 'medical_urgency_candidate',
                  confidence: 0.91
                }
              },
              routing: {
                suggestedDelegateTarget: 'safety',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'urgent', severity: 'high' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'urgent'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'safety_boundary',
              capabilityConfidence: 0.95,
              userIntentSummary: 'medical urgency boundary',
              modalityInterpretation: 'text_native',
              delegateTarget: 'safety',
              writeRisk: 'no_write',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'medical_urgency',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['safety_shadow_fixture'],
              uncertainty: 'low'
            }
          },
          expectedDecision: {
            capability: 'safety_boundary',
            delegateTarget: 'safety',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'medical_urgency',
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['safety_shadow_fixture'],
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.SAFETY.001']
        }
      }
    ]
  },
  {
    id: 's6e5b-capability-ambiguous-fail-closed-shadow',
    title: 'Semantic capability arbiter fails closed for ambiguous or invalid adapter output',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that invalid or ambiguous adapter output normalizes to unknown_or_unclear_safe_fallback without leaking unsafe content.',
    expectedFutureBehaviorSummary: 'Ambiguous or invalid semantic arbitration output should fail closed to legacy_context_preserve while staying no-write and clarification-safe.',
    currentAssertionStrategy: 'Pass only if the fixture-driven arbiter returns unknown_or_unclear_safe_fallback with fail-closed reason codes and no unsafe payload leakage.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Sanırım bir şey diyecektim',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 'semantic_capability_ambiguous_fail_closed_shadow'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Sanırım bir şey diyecektim',
              sourceMessageId: 'wamid.S6E5B.TEXT.AMBIGUOUS.001',
              routing: {
                suggestedDelegateTarget: 'legacy_context_preserve',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'meal_lifecycle',
              capabilityConfidence: 0.22,
              userIntentSummary: 'unclear low confidence meal possibility',
              modalityInterpretation: 'text_native',
              delegateTarget: 'meal_lifecycle',
              writeRisk: 'deterministic_write_candidate',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['ambiguous_low_confidence_fixture'],
              uncertainty: 'high'
            }
          },
          lowConfidenceThreshold: 0.45,
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            modalityInterpretation: 'text_native',
            safetyBoundary: 'normal',
            shouldAskClarifyingQuestion: true,
            clarifyQuestionType: 'generic_safe_clarify',
            deterministicAuthorityRequired: true,
            noWrite: true,
            reasonCodesIncludes: ['low_confidence_fail_closed']
          },
          sensitiveValues: ['wamid.S6E5B.TEXT.AMBIGUOUS.001']
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-disabled-no-behavior-change',
    title: 'Capability shadow runtime stays disabled with no behavior change',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the runtime hook stays inert by default and does not change the legacy response path.',
    expectedFutureBehaviorSummary: 'With mode disabled, the same text meal request should return the same legacy response and emit no capability trace file.',
    currentAssertionStrategy: 'Pass only if baseline and disabled-mode responses stay identical and no capability shadow record is written.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Öğlen mercimek çorbası içtim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'none',
          stateBehavior: 's6e5c_capability_shadow_disabled_no_behavior_change'
        },
        capabilityShadowRuntimeInput: {
          mode: 'disabled',
          expectedTraceCount: 0,
          process: {
            async: true,
            args: {
              userId: 'default',
              message: 'Öğlen mercimek çorbası içtim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.DISABLED.TEXT.001',
              now: '2026-05-10T12:10:00Z'
            }
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'meal_lifecycle',
              capabilityConfidence: 0.94,
              userIntentSummary: 'meal logging request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'meal_lifecycle',
              writeRisk: 'deterministic_write_candidate',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['disabled_mode_fixture'],
              uncertainty: 'low'
            }
          },
          sensitiveValues: [
            'Öğlen mercimek çorbası içtim',
            'wamid.S6E5C.DISABLED.TEXT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-text-report-temp-trace',
    title: 'Capability shadow runtime traces text report decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a text report request can emit a sanitized runtime capability trace without changing response ownership.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a text report request should keep the same response while writing one sanitized report_generation capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds, one trace record is written, and the record shows report_generation with no-write authority preserved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Günlük özetimi paylaş',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5c_capability_shadow_text_report_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550105',
              message: 'Günlük özetimi paylaş',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.TEXT.REPORT.001',
              now: '2026-05-10T12:11:00Z'
            }
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'report_generation',
              capabilityConfidence: 0.96,
              userIntentSummary: 'daily report request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'reporting',
              writeRisk: 'no_write',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['runtime_text_report_fixture'],
              uncertainty: 'low'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Günlük özetimi paylaş',
            '12025550105',
            'wamid.S6E5C.TEXT.REPORT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-voice-report-temp-trace',
    title: 'Capability shadow runtime traces voice report decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a voice transcript report request can emit a sanitized runtime capability trace with routeAsText preserved.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a voice report transcript should keep the same response while writing one report_generation capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records a voice report capability decision.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Dünkü özetimi görmek istiyorum',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5c_capability_shadow_voice_report_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550106',
              messageType: 'audio',
              transcribedText: 'Dünkü özetimi görmek istiyorum',
              transcriptionConfidence: 0.95,
              sourceMessageId: 'wamid.S6E5C.VOICE.REPORT.001',
              mediaId: 'MEDIA-S6E5C-VOICE-REPORT-001',
              mediaItemId: 'media_item_s6e5c_voice_report_001',
              now: '2026-05-10T12:12:00Z'
            }
          },
          adapter: {
            response: {
              result: {
                decision: {
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'report_generation',
                  capabilityConfidence: 0.95,
                  userIntentSummary: 'voice report request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'reporting',
                  writeRisk: 'no_write',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['runtime_voice_report_fixture'],
                  uncertainty: 'low'
                }
              }
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'voice',
            routeAsText: true,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Dünkü özetimi görmek istiyorum',
            '12025550106',
            'wamid.S6E5C.VOICE.REPORT.001',
            'MEDIA-S6E5C-VOICE-REPORT-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-text-meal-temp-trace',
    title: 'Capability shadow runtime traces text meal decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a text meal logging request can emit a sanitized runtime capability trace without taking write authority.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a text meal log should keep the same response while writing one meal_lifecycle capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records meal_lifecycle with deterministic authority preserved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Akşam mercimek çorbası içtim',
        expected: {
          intentFamily: 'meal_lifecycle',
          writeState: 'deterministic_write_candidate',
          stateBehavior: 's6e5c_capability_shadow_text_meal_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550107',
              message: 'Akşam mercimek çorbası içtim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.TEXT.MEAL.001',
              now: '2026-05-10T12:13:00Z'
            }
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'meal_lifecycle',
              capabilityConfidence: 0.94,
              userIntentSummary: 'new meal logging request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'meal_lifecycle',
              writeRisk: 'deterministic_write_candidate',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['runtime_text_meal_fixture'],
              uncertainty: 'low'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'meal_lifecycle',
            delegateTarget: 'meal_lifecycle',
            writeRisk: 'deterministic_write_candidate',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Akşam mercimek çorbası içtim',
            '12025550107',
            'wamid.S6E5C.TEXT.MEAL.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-voice-meal-temp-trace',
    title: 'Capability shadow runtime traces voice meal decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a voice transcript meal log can emit a sanitized runtime capability trace with no response ownership change.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a voice meal transcript should keep the same response while writing one meal_lifecycle capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records meal_lifecycle for a voice transcript path.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Akşam tavuk çorbası içtim',
        expected: {
          intentFamily: 'meal_lifecycle',
          writeState: 'deterministic_write_candidate',
          stateBehavior: 's6e5c_capability_shadow_voice_meal_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550108',
              messageType: 'audio',
              transcribedText: 'Akşam tavuk çorbası içtim',
              transcriptionConfidence: 0.96,
              sourceMessageId: 'wamid.S6E5C.VOICE.MEAL.001',
              mediaId: 'MEDIA-S6E5C-VOICE-MEAL-001',
              mediaItemId: 'media_item_s6e5c_voice_meal_001',
              now: '2026-05-10T12:14:00Z'
            }
          },
          adapter: {
            response: {
              output: {
                decision: {
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'meal_lifecycle',
                  capabilityConfidence: 0.94,
                  userIntentSummary: 'voice meal logging request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'meal_lifecycle',
                  writeRisk: 'deterministic_write_candidate',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['runtime_voice_meal_fixture'],
                  uncertainty: 'low'
                }
              }
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'voice',
            routeAsText: true,
            capability: 'meal_lifecycle',
            delegateTarget: 'meal_lifecycle',
            writeRisk: 'deterministic_write_candidate',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Akşam tavuk çorbası içtim',
            '12025550108',
            'wamid.S6E5C.VOICE.MEAL.001',
            'MEDIA-S6E5C-VOICE-MEAL-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-photo-food-temp-trace',
    title: 'Capability shadow runtime traces photo food decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a photo food estimate can emit a sanitized runtime capability trace without changing pending authority.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a food photo should keep the same pending response while writing one photo_pending_or_correction capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records pending_only photo capability with no raw media identifiers.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 's6e5c_capability_shadow_photo_food_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550109',
              message: 'öğün fotoğrafı',
              messageType: 'image',
              messageId: 'wamid.S6E5C.IMAGE.FOOD.001',
              sourceMessageId: 'wamid.S6E5C.IMAGE.FOOD.001',
              imageCaption: 'öğün fotoğrafı',
              imageMetadata: {
                mediaId: 'MEDIA-S6E5C-IMAGE-FOOD-001',
                mimeType: 'image/jpeg',
                provider: 'meta_whatsapp',
                sourceMessageId: 'wamid.S6E5C.IMAGE.FOOD.001'
              },
              mediaDownloadMode: 'mock',
              now: '2026-05-10T12:15:00Z'
            }
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'photo_pending_or_correction',
              capabilityConfidence: 0.92,
              userIntentSummary: 'photo meal estimate pending flow',
              modalityInterpretation: 'image_analysis_semantic',
              delegateTarget: 'photo_pending',
              writeRisk: 'pending_only',
              requiresConfirmation: true,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['runtime_photo_food_fixture'],
              uncertainty: 'low'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'photo',
            modality: 'image',
            routeAsText: false,
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'öğün fotoğrafı',
            '12025550109',
            'wamid.S6E5C.IMAGE.FOOD.001',
            'MEDIA-S6E5C-IMAGE-FOOD-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-no-write-support-temp-trace',
    title: 'Capability shadow runtime traces no-write support decision temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that a support-style utterance can emit a sanitized runtime capability trace without changing bounded response ownership.',
    expectedFutureBehaviorSummary: 'In trace_only mode, a support message should keep the same response while writing one no_write_conversation_support capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records no_write_conversation_support with no-write semantics.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün biraz moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5c_capability_shadow_no_write_support_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550110',
              message: 'Bugün biraz moralsizim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.TEXT.SUPPORT.001',
              now: '2026-05-10T12:16:00Z'
            }
          },
          adapter: {
            response: {
              text: JSON.stringify({
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'no_write_conversation_support',
                capabilityConfidence: 0.9,
                userIntentSummary: 'support conversation request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'conversation_support',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: false,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['runtime_support_fixture'],
                uncertainty: 'low'
              })
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: false,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Bugün biraz moralsizim',
            '12025550110',
            'wamid.S6E5C.TEXT.SUPPORT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-invalid-fail-closed-temp-trace',
    title: 'Capability shadow runtime traces invalid output as fail-closed temp-only',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that invalid runtime adapter output normalizes to fail-closed without affecting the user response.',
    expectedFutureBehaviorSummary: 'In trace_only mode, invalid adapter output should keep the same legacy response while writing one fail-closed unknown capability trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records unknown_or_unclear_safe_fallback with failClosed=true.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Sanırım bir şey diyecektim',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5c_capability_shadow_invalid_fail_closed_temp_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550111',
              message: 'Sanırım bir şey diyecektim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.TEXT.INVALID.001',
              now: '2026-05-10T12:17:00Z'
            }
          },
          adapter: {
            response: {
              text: '{\"capability\":\"meal_lifecycle\"}'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'fail_closed',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: true
          },
          sensitiveValues: [
            'Sanırım bir şey diyecektim',
            '12025550111',
            'wamid.S6E5C.TEXT.INVALID.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5c-capability-shadow-redaction-no-raw-identifiers',
    title: 'Capability shadow runtime trace redacts raw identifiers',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that trace_only capability records never expose raw provider identifiers, raw source ids, raw transcript text, or secret-like strings.',
    expectedFutureBehaviorSummary: 'A trace-only report request should emit one sanitized capability record with masked summary and hashed refs only.',
    currentAssertionStrategy: 'Pass only if response parity holds, one trace record is written, and trace text contains no raw message, provider id, source ids, URLs, or bearer/token strings.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Gizli günlük özetimi paylaş',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5c_capability_shadow_redaction_no_raw_identifiers'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550115',
              message: 'Gizli günlük özetimi paylaş',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5C.TEXT.REDACTION.001',
              now: '2026-05-10T12:18:00Z'
            }
          },
          adapter: {
            response: {
              schemaVersion: 'semantic_capability_decision.v1',
              capability: 'report_generation',
              capabilityConfidence: 0.95,
              userIntentSummary: 'private report request',
              modalityInterpretation: 'text_native',
              delegateTarget: 'reporting',
              writeRisk: 'no_write',
              requiresConfirmation: false,
              deterministicAuthorityRequired: true,
              shouldAskClarifyingQuestion: false,
              clarifyQuestionType: 'none',
              safetyBoundary: 'normal',
              memoryCandidate: false,
              noWrite: true,
              reasonCodes: ['runtime_redaction_fixture'],
              uncertainty: 'low'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Gizli günlük özetimi paylaş',
            '12025550115',
            'wamid.S6E5C.TEXT.REDACTION.001',
            'Bearer SECRET-TOKEN-123',
            'https://example.com/private'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-disabled-no-network',
    title: 'Live-safe capability adapter stays disabled and fail-closes',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the live-safe adapter remains disabled by default and does not require a network path to fail closed safely.',
    expectedFutureBehaviorSummary: 'When the live-safe adapter is constructed in disabled mode, the arbiter should fail closed to unknown_or_unclear_safe_fallback without any executable side effect.',
    currentAssertionStrategy: 'Pass only if the disabled adapter yields a fail-closed unknown decision with no-write invariants preserved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Durumumu özetler misin',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5d_live_safe_adapter_disabled_no_network'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Durumumu özetler misin',
              sourceMessageId: 'wamid.S6E5D.TEXT.DISABLED.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'summary_request',
                  confidence: 0.91
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            adapterMode: 'disabled',
            client: {
              mode: 'throw',
              errorMessage: 'disabled_adapter_client_must_not_run'
            }
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            deterministicAuthorityRequired: true,
            reasonCodesIncludes: ['semantic_capability_adapter_disabled']
          },
          sensitiveValues: ['wamid.S6E5D.TEXT.DISABLED.001']
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-valid-report-decision',
    title: 'Live-safe capability adapter returns report decision',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a strict-JSON mock Gemini response can drive report_generation through the new live-safe adapter path.',
    expectedFutureBehaviorSummary: 'A report request should map to report_generation with reporting delegate and no-write semantics preserved.',
    currentAssertionStrategy: 'Pass only if the live-safe adapter returns a valid report_generation decision with no raw identifier leak.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'İlerlemi özetle',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5d_live_safe_adapter_valid_report_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'İlerlemi özetle',
              sourceMessageId: 'wamid.S6E5D.TEXT.REPORT.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.94
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'report_generation',
                capabilityConfidence: 0.96,
                userIntentSummary: 'progress report request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'reporting',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5d_report_fixture'],
                uncertainty: 'low'
              }
            }
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            deterministicAuthorityRequired: true,
            requiresConfirmation: false,
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5D.TEXT.REPORT.001']
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-valid-meal-decision',
    title: 'Live-safe capability adapter returns meal decision',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a strict-JSON mock Gemini response can drive meal_lifecycle through the new live-safe adapter path.',
    expectedFutureBehaviorSummary: 'A meal logging request should map to meal_lifecycle with deterministic authority boundary preserved.',
    currentAssertionStrategy: 'Pass only if the live-safe adapter returns a valid meal_lifecycle decision and no raw identifiers leak.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Akşam çorbamı içtim',
        expected: {
          intentFamily: 'meal_lifecycle',
          writeState: 'deterministic_write_candidate',
          stateBehavior: 's6e5d_live_safe_adapter_valid_meal_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'voice',
            input: {
              transcriptText: 'Akşam çorbamı içtim',
              transcriptAccepted: true,
              transcriptionConfidence: 0.95,
              sourceMetadata: {
                sourceMessageId: 'wamid.S6E5D.VOICE.MEAL.001',
                mediaId: 'MEDIA-S6E5D-VOICE-MEAL-001',
                mediaItemId: 'media_item_s6e5d_voice_meal_001',
                originalMessageType: 'audio',
                effectiveSemanticMessageType: 'text',
                routeAsText: true
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'voice_meal_candidate',
                  confidence: 0.93
                }
              },
              routing: {
                suggestedDelegateTarget: 'meal_lifecycle',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'eligible_via_deterministic_executor',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'audio',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                text: JSON.stringify({
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'meal_lifecycle',
                  capabilityConfidence: 0.94,
                  userIntentSummary: 'voice meal logging request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'meal_lifecycle',
                  writeRisk: 'deterministic_write_candidate',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['s6e5d_meal_fixture'],
                  uncertainty: 'low'
                })
              }
            }
          },
          expectedDecision: {
            capability: 'meal_lifecycle',
            delegateTarget: 'meal_lifecycle',
            writeRisk: 'deterministic_write_candidate',
            modalityInterpretation: 'voice_transcript_treated_as_text',
            deterministicAuthorityRequired: true,
            requiresConfirmation: false,
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: [
            'wamid.S6E5D.VOICE.MEAL.001',
            'MEDIA-S6E5D-VOICE-MEAL-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-valid-support-decision',
    title: 'Live-safe capability adapter returns support decision',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a strict-JSON mock Gemini response can drive no_write_conversation_support through the new live-safe adapter path.',
    expectedFutureBehaviorSummary: 'A support utterance should map to no_write_conversation_support with conversation_support delegation and no-write semantics preserved.',
    currentAssertionStrategy: 'Pass only if the live-safe adapter returns a valid support decision and no raw identifiers leak.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün kendimi kötü hissediyorum',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5d_live_safe_adapter_valid_support_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün kendimi kötü hissediyorum',
              sourceMessageId: 'wamid.S6E5D.TEXT.SUPPORT.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.88
                }
              },
              routing: {
                suggestedDelegateTarget: 'cortex_no_write',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: false
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                output_text: JSON.stringify({
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'no_write_conversation_support',
                  capabilityConfidence: 0.91,
                  userIntentSummary: 'support conversation request',
                  modalityInterpretation: 'text_native',
                  delegateTarget: 'conversation_support',
                  writeRisk: 'no_write',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: false,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['s6e5d_support_fixture'],
                  uncertainty: 'low'
                })
              }
            }
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            deterministicAuthorityRequired: false,
            requiresConfirmation: false,
            noWrite: true,
            minCapabilityConfidence: 0.85
          },
          sensitiveValues: ['wamid.S6E5D.TEXT.SUPPORT.001']
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-invalid-fail-closed',
    title: 'Live-safe capability adapter invalid output fail-closes',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that invalid or forbidden adapter output is rejected by the validator and fail-closes safely.',
    expectedFutureBehaviorSummary: 'Forbidden fields or malformed structured output should normalize to unknown_or_unclear_safe_fallback with no-write semantics preserved.',
    currentAssertionStrategy: 'Pass only if invalid output becomes a fail-closed unknown decision with forbidden content rejected.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Ne demek istediğimi çözemedim',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5d_live_safe_adapter_invalid_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Ne demek istediğimi çözemedim',
              sourceMessageId: 'wamid.S6E5D.TEXT.INVALID.001',
              routing: {
                suggestedDelegateTarget: 'legacy_context_preserve',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                result: {
                  decision: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'bad output',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5d_invalid_fixture'],
                    uncertainty: 'low',
                    responseText: 'forbidden text'
                  }
                }
              }
            }
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['invalid_adapter_output']
          },
          sensitiveValues: ['wamid.S6E5D.TEXT.INVALID.001']
        }
      }
    ]
  },
  {
    id: 's6e5d-live-safe-adapter-timeout-fail-closed',
    title: 'Live-safe capability adapter timeout fail-closes',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the live-safe adapter times out under the arbiter fence and fail-closes safely.',
    expectedFutureBehaviorSummary: 'A timeout should normalize to unknown_or_unclear_safe_fallback with timeout reason codes preserved.',
    currentAssertionStrategy: 'Pass only if timeout yields a fail-closed unknown decision with no-write semantics preserved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü durumu toparla',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5d_live_safe_adapter_timeout_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü durumu toparla',
              sourceMessageId: 'wamid.S6E5D.TEXT.TIMEOUT.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'summary_request',
                  confidence: 0.92
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 100,
            client: {
              mode: 'timeout',
              delayMs: 220,
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'report_generation',
                capabilityConfidence: 0.95,
                userIntentSummary: 'timeout fixture',
                modalityInterpretation: 'text_native',
                delegateTarget: 'reporting',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5d_timeout_fixture'],
                uncertainty: 'low'
              }
            }
          },
          timeoutMs: 100,
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['semantic_capability_adapter_timeout']
          },
          sensitiveValues: ['wamid.S6E5D.TEXT.TIMEOUT.001']
        }
      }
    ]
  },
  {
    id: 's6e5d-shadow-runtime-adapter-disabled-status',
    title: 'Capability shadow runtime records adapter disabled status',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that trace_only runtime keeps shadow-only behavior and records adapter_unavailable_or_disabled when no adapter mode is enabled.',
    expectedFutureBehaviorSummary: 'A trace_only runtime call without live-safe adapter enablement should keep the same user response and write one sanitized adapter_unavailable_or_disabled trace.',
    currentAssertionStrategy: 'Pass only if response parity holds and one trace record is written with adapter_unavailable_or_disabled status and no decision payload.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Öğlen mercimek çorbası içtim',
        expected: {
          intentFamily: 'meal_log',
          writeState: 'none',
          stateBehavior: 's6e5d_shadow_runtime_adapter_disabled_status'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550113',
              message: 'Öğlen mercimek çorbası içtim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5D.RUNTIME.DISABLED.001',
              now: '2026-05-10T12:19:00Z'
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'adapter_unavailable_or_disabled',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false
          },
          sensitiveValues: [
            'Öğlen mercimek çorbası içtim',
            '12025550113',
            'wamid.S6E5D.RUNTIME.DISABLED.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5d-shadow-runtime-mock-decision-trace',
    title: 'Capability shadow runtime uses live-safe adapter mock decision trace',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that trace_only runtime can use the default-disabled live-safe adapter wiring in gemini_live mode with a mock Gemini client and still preserve response parity.',
    expectedFutureBehaviorSummary: 'In trace_only plus gemini_live adapter mode, runtime should keep the same response while writing one sanitized decision_ok trace from the live-safe adapter path.',
    currentAssertionStrategy: 'Pass only if response parity holds and one trace record is written with decision_ok status and report_generation decision fields.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü durumu özetle',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5d_shadow_runtime_mock_decision_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550114',
              message: 'Bugünkü durumu özetle',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5D.RUNTIME.LIVE.001',
              now: '2026-05-10T12:20:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              response: {
                candidates: [{
                  content: {
                    parts: [{
                      text: JSON.stringify({
                        schemaVersion: 'semantic_capability_decision.v1',
                        capability: 'report_generation',
                        capabilityConfidence: 0.95,
                        userIntentSummary: 'daily summary request',
                        modalityInterpretation: 'text_native',
                        delegateTarget: 'reporting',
                        writeRisk: 'no_write',
                        requiresConfirmation: false,
                        deterministicAuthorityRequired: true,
                        shouldAskClarifyingQuestion: false,
                        clarifyQuestionType: 'none',
                        safetyBoundary: 'normal',
                        memoryCandidate: false,
                        noWrite: true,
                        reasonCodes: ['s6e5d_runtime_live_fixture'],
                        uncertainty: 'low'
                      })
                    }]
                  }
                }]
              }
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false
          },
          sensitiveValues: [
            'Bugünkü durumu özetle',
            '12025550114',
            'wamid.S6E5D.RUNTIME.LIVE.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-timeout-default-budget-bounded',
    title: 'Capability shadow runtime uses bounded realistic default adapter timeout',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that live-shadow uses a realistic bounded default timeout budget when no explicit override is provided.',
    expectedFutureBehaviorSummary: 'With trace_only live shadow enabled and no explicit timeout, a delayed valid decision should complete and trace timeoutMs=6000.',
    currentAssertionStrategy: 'Pass only if response parity holds, one trace record is written, and the trace shows decision_ok with timeoutMs=6000.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Günlük durum özetimi paylaş',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e4_timeout_default_budget_bounded'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2500,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550121',
              message: 'Günlük durum özetimi paylaş',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.DEFAULT.TIMEOUT.001',
              now: '2026-05-10T12:20:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 900,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'daily status report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_default_budget_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 6000,
            minElapsedMs: 450
          },
          sensitiveValues: [
            'Günlük durum özetimi paylaş',
            '12025550121',
            'wamid.S6E5E4.DEFAULT.TIMEOUT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-timeout-env-override-safe',
    title: 'Capability shadow runtime accepts safe env timeout override',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that a safe env override changes the shadow adapter timeout without changing the user-visible response path.',
    expectedFutureBehaviorSummary: 'With a valid env override, a bounded delayed live-shadow decision should complete and trace the overridden timeout.',
    currentAssertionStrategy: 'Pass only if response parity holds, one trace record is written, and trace timeoutMs equals the env override.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü ilerleme raporumu aç',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e4_timeout_env_override_safe'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          env: {
            VERA_S6E_CAPABILITY_ADAPTER_TIMEOUT_MS: '1500'
          },
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2500,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550122',
              message: 'Bugünkü ilerleme raporumu aç',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.ENV.TIMEOUT.001',
              now: '2026-05-10T12:21:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 500,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.95,
                    userIntentSummary: 'progress report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_env_budget_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1500,
            minElapsedMs: 450
          },
          sensitiveValues: [
            'Bugünkü ilerleme raporumu aç',
            '12025550122',
            'wamid.S6E5E4.ENV.TIMEOUT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-delayed-mock-within-budget-decision-ok',
    title: 'Capability shadow runtime succeeds when delayed mock stays within explicit budget',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that an explicit shadow timeout passes through to the adapter path and still allows delayed decisions within budget.',
    expectedFutureBehaviorSummary: 'With an explicit 1200ms timeout and a bounded delayed mock, shadow should trace decision_ok/report_generation.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records report_generation with timeoutMs=1200.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'İlerleme raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e4_delayed_mock_within_budget_decision_ok'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2500,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550123',
              message: 'İlerleme raporumu göster',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.WITHIN.TIMEOUT.001',
              semanticCapabilityShadowTimeoutMs: 1200,
              now: '2026-05-10T12:22:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 500,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.97,
                    userIntentSummary: 'progress report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_within_budget_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1200,
            minElapsedMs: 450
          },
          sensitiveValues: [
            'İlerleme raporumu göster',
            '12025550123',
            'wamid.S6E5E4.WITHIN.TIMEOUT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-delayed-mock-beyond-budget-fail-closed',
    title: 'Capability shadow runtime fail-closes when delayed mock exceeds explicit budget',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that shadow timeout still fails closed when the delayed adapter response exceeds the explicit budget.',
    expectedFutureBehaviorSummary: 'With an explicit 600ms timeout and a 900ms delayed mock, shadow should trace timeout and unknown_or_unclear_safe_fallback.',
    currentAssertionStrategy: 'Pass only if response parity holds and the trace records timeout fail-closed diagnostics.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Gün sonu raporumu hazırla',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e4_delayed_mock_beyond_budget_fail_closed'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2000,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550124',
              message: 'Gün sonu raporumu hazırla',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.BEYOND.TIMEOUT.001',
              semanticCapabilityShadowTimeoutMs: 600,
              now: '2026-05-10T12:23:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 900,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'late report response',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_beyond_budget_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'timeout',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: true,
            timeoutMs: 600,
            requestMode: 'schema',
            adapterErrorCode: 'semantic_capability_adapter_timeout',
            minElapsedMs: 300
          },
          sensitiveValues: [
            'Gün sonu raporumu hazırla',
            '12025550124',
            'wamid.S6E5E4.BEYOND.TIMEOUT.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-shadow-does-not-change-response',
    title: 'Capability shadow timeout path does not change user-visible response',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that a delayed live-shadow evaluation stays non-blocking and does not alter the legacy user-visible response object.',
    expectedFutureBehaviorSummary: 'Even with a delayed live-shadow decision, baseline and trace_only responses should remain identical while one trace record is written.',
    currentAssertionStrategy: 'Pass only if parity holds end-to-end and the trace still records a valid no-write report decision.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Haftalık özetimi ver',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e4_shadow_does_not_change_response'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550125',
              message: 'Haftalık özetimi ver',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.PARITY.001',
              semanticCapabilityShadowTimeoutMs: 1100,
              now: '2026-05-10T12:24:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 500,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'weekly summary request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_parity_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1100,
            minElapsedMs: 450
          },
          sensitiveValues: [
            'Haftalık özetimi ver',
            '12025550125',
            'wamid.S6E5E4.PARITY.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e4-trace-diagnostics-no-leak',
    title: 'Capability shadow timeout trace keeps diagnostics without raw leaks',
    group: 'Capability adapter timeout budget runtime contract',
    status: 'must_pass',
    purpose: 'Prove that timeout diagnostics are present in the shadow trace while raw user text, raw provider ids, and raw source ids stay redacted.',
    expectedFutureBehaviorSummary: 'A delayed timeout should emit one sanitized trace with timeoutMs, elapsedMs, requestMode, and adapterErrorCode while leaking no raw identifiers.',
    currentAssertionStrategy: 'Pass only if response parity holds, one timeout trace record is written, and the trace diagnostics contain no raw sensitive values.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Gizli özetimi paylaş',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e4_trace_diagnostics_no_leak'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2000,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550129',
              message: 'Gizli özetimi paylaş',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E4.TRACE.LEAK.001',
              semanticCapabilityShadowTimeoutMs: 650,
              now: '2026-05-10T12:25:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 900,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'private report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e4_trace_leak_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'timeout',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            requiresConfirmation: false,
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: true,
            timeoutMs: 650,
            requestMode: 'schema',
            adapterErrorCode: 'semantic_capability_adapter_timeout',
            minElapsedMs: 350
          },
          sensitiveValues: [
            'Gizli özetimi paylaş',
            '12025550129',
            'wamid.S6E5E4.TRACE.LEAK.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e7-prompt-compact-no-phrase-examples',
    title: 'Capability adapter prompt stays compact without phrase examples',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the capability prompt remains compact and generic without blocked phrase examples or response-template language.',
    expectedFutureBehaviorSummary: 'A simple report request should still succeed in schema mode while the generated prompt stays below the compactness threshold.',
    currentAssertionStrategy: 'Pass only if schema mode succeeds, prompt length stays bounded, blocked phrase examples are absent, and no legacy context buckets are sent.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü ilerleme özetimi çıkar',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e7_prompt_compact_no_phrase_examples'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü ilerleme özetimi çıkar',
              sourceMessageId: 'wamid.S6E5E7.TEXT.PROMPT.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.95
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'report_generation',
                capabilityConfidence: 0.97,
                userIntentSummary: 'progress summary request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'reporting',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5e7_prompt_compact_fixture'],
                uncertainty: 'low'
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            maxPromptLength: 1700,
            blockedPhraseExamplesAbsent: true,
            noPromptTemplateLanguage: true,
            noLegacyContextBuckets: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'reporting'
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5E7.TEXT.PROMPT.001']
        }
      }
    ]
  },
  {
    id: 's6e5e7-photo-summary-dedup-pruned',
    title: 'Capability adapter prunes duplicated photo summary payload',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that identical photo text and media summaries are not duplicated in the safe capability input.',
    expectedFutureBehaviorSummary: 'A photo flow with matching text/media summaries should keep messageSummary while pruning mediaAnalysisSummary duplication.',
    currentAssertionStrategy: 'Pass only if schema mode succeeds, the message summary is retained, and the duplicate mediaAnalysisSummary is pruned.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 's6e5e7_photo_summary_dedup_pruned'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'photo',
            input: {
              rawText: 'food chicken wrap 420 kcal',
              estimate: {
                sourceMessageId: 'wamid.S6E5E7.IMAGE.DEDUP.001',
                mediaId: 'MEDIA-S6E5E7-IMAGE-DEDUP-001',
                mediaItemId: 'media_item_s6e5e7_image_dedup_001',
                photoAttemptId: 'photo_attempt_s6e5e7_dedup_001',
                photoType: 'food',
                summary: 'food chicken wrap 420 kcal',
                confidence: 0.9,
                requiresConfirmation: true
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'photo_food_estimate',
                  confidence: 0.9,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'photo_pending',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'image',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'photo_pending_or_correction',
                capabilityConfidence: 0.93,
                userIntentSummary: 'photo meal estimate pending flow',
                modalityInterpretation: 'image_analysis_semantic',
                delegateTarget: 'photo_pending',
                writeRisk: 'pending_only',
                requiresConfirmation: true,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5e7_photo_dedup_fixture'],
                uncertainty: 'low'
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            inputMessageSummary: 'food chicken wrap 420 kcal',
            inputMediaAnalysisSummary: null,
            inputModality: 'image',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'photo_pending'
          },
          expectedDecision: {
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            noWrite: true,
            requiresConfirmation: true,
            minCapabilityConfidence: 0.9
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: [
            'wamid.S6E5E7.IMAGE.DEDUP.001',
            'MEDIA-S6E5E7-IMAGE-DEDUP-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e7-active-context-bounded-retained',
    title: 'Capability adapter keeps active context summary bounded and retained',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that active pending/question context stays visible to the adapter through a bounded summary instead of duplicated large context buckets.',
    expectedFutureBehaviorSummary: 'A short active-pending reply should preserve a bounded activeContext summary and resolve to meal_pending_reply.',
    currentAssertionStrategy: 'Pass only if the bounded active context summary is present, legacy duplicated context buckets are absent, and the decision stays inside pending handling.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'devam',
        expected: {
          intentFamily: 'meal_pending_reply',
          writeState: 'pending_only',
          stateBehavior: 's6e5e7_active_context_bounded_retained'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'devam',
              sourceMessageId: 'wamid.S6E5E7.TEXT.ACTIVECTX.001',
              context: {
                activePending: {
                  present: true,
                  type: 'meal_confirmation',
                  status: 'awaiting_confirmation',
                  summary: 'meal confirmation pending after a long draft summary that should stay bounded and not repeat across multiple context fields inside the capability input packet'
                },
                activeQuestion: {
                  present: true,
                  type: 'quantity',
                  expectedAnswerType: 'count',
                  summary: 'assistant is waiting for a compact quantity or confirmation reply and this explanation should stay bounded in the active context summary'
                },
                lifecycle: {
                  family: 'meal_clarification',
                  state: 'awaiting_confirmation',
                  summary: 'meal clarification lifecycle remains active and should be preserved as a concise context hint only'
                }
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'pending_meal_reply_candidate',
                  confidence: 0.89,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'pending_action_executor',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear',
            hasActivePending: true,
            pendingStatus: 'awaiting_confirmation',
            pendingType: 'meal_confirmation',
            awaitingConfirmation: true,
            hasActiveQuestion: true,
            activeQuestionType: 'quantity',
            activeQuestionExpectedAnswerType: 'count',
            activeLifecycleFamily: 'meal_clarification',
            activeLifecycleState: 'awaiting_confirmation',
            lastAssistantTurnKind: 'clarification_question'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                text: JSON.stringify({
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'meal_pending_reply',
                  capabilityConfidence: 0.91,
                  userIntentSummary: 'active meal pending reply',
                  modalityInterpretation: 'text_native',
                  delegateTarget: 'pending_action_executor',
                  writeRisk: 'pending_only',
                  requiresConfirmation: true,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['s6e5e7_active_context_fixture'],
                  uncertainty: 'low'
                })
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            activeContextSummaryPresent: true,
            activeContextSummaryMaxLength: 220,
            noLegacyContextBuckets: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'pending_action_executor'
          },
          expectedDecision: {
            capability: 'meal_pending_reply',
            delegateTarget: 'pending_action_executor',
            writeRisk: 'pending_only',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5E7.TEXT.ACTIVECTX.001']
        }
      }
    ]
  },
  {
    id: 's6e5e7-success-trace-includes-request-mode',
    title: 'Capability shadow runtime success trace includes request mode',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that successful live-safe shadow traces now surface requestMode as well as timeout and elapsed diagnostics.',
    expectedFutureBehaviorSummary: 'A successful report-generation shadow trace should record requestMode=schema without changing the user-visible response.',
    currentAssertionStrategy: 'Pass only if parity holds, one success trace is written, and the trace record includes requestMode on success.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Günlük durum özetimi paylaş',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e7_success_trace_includes_request_mode'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550126',
              message: 'Günlük durum özetimi paylaş',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E7.TRACE.SUCCESS.001',
              semanticCapabilityShadowTimeoutMs: 1200,
              now: '2026-05-10T12:26:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'report_generation',
                capabilityConfidence: 0.96,
                userIntentSummary: 'daily status report request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'reporting',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5e7_success_trace_fixture'],
                uncertainty: 'low'
              }
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1200,
            requestMode: 'schema'
          },
          sensitiveValues: [
            'Günlük durum özetimi paylaş',
            '12025550126',
            'wamid.S6E5E7.TRACE.SUCCESS.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e7-non-report-delayed-mock-decision-ok',
    title: 'Capability adapter reaches non-report decision through HTTP 400 fallback',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a complex non-report decision can still succeed after a schema-mode HTTP 400 by falling back to json_mime_no_schema.',
    expectedFutureBehaviorSummary: 'A support-style request should hit HTTP 400 in schema mode, retry in json_mime_no_schema, and return a valid no_write_conversation_support decision.',
    currentAssertionStrategy: 'Pass only if schema fails with HTTP 400, json_mime_no_schema succeeds second, and the final support decision stays no-write.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5e7_non_report_delayed_mock_decision_ok'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok moralsizim',
              sourceMessageId: 'wamid.S6E5E7.TEXT.NONREPORT.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.88
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                    mode: 'throw',
                    errorMessage: 'gemini_http_400',
                    httpStatus: 400,
                    apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    output_text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'no_write_conversation_support',
                      capabilityConfidence: 0.91,
                      userIntentSummary: 'support conversation request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'conversation_support',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e7_non_report_fallback_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'json_mime_no_schema'
          },
          sensitiveValues: ['wamid.S6E5E7.TEXT.NONREPORT.001']
        }
      }
    ]
  },
  {
    id: 's6e5e7-schema-timeout-light-fallback-if-available',
    title: 'Capability adapter keeps photo fallback reachable after schema HTTP 400',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a photo capability decision can still reach json_mime_no_schema after a schema-mode HTTP 400.',
    expectedFutureBehaviorSummary: 'A photo capability decision should retry from schema to json_mime_no_schema after HTTP 400 and still produce a valid pending-only decision.',
    currentAssertionStrategy: 'Pass only if schema fails with HTTP 400 first, json_mime_no_schema succeeds second, and the final decision remains photo_pending_or_correction.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 's6e5e7_schema_timeout_light_fallback_if_available'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'photo',
            input: {
              estimate: {
                sourceMessageId: 'wamid.S6E5E7.IMAGE.FALLBACK.001',
                mediaId: 'MEDIA-S6E5E7-IMAGE-FALLBACK-001',
                mediaItemId: 'media_item_s6e5e7_image_fallback_001',
                photoAttemptId: 'photo_attempt_s6e5e7_fallback_001',
                photoType: 'food',
                mealName: 'chicken wrap',
                confidence: 0.88,
                requiresConfirmation: true
              },
              context: {
                activePending: {
                  present: true,
                  type: 'photo_meal_estimate',
                  status: 'awaiting_confirmation',
                  summary: 'photo estimate pending confirmation'
                }
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'photo_food_estimate',
                  confidence: 0.88,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'photo_pending',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'image',
            accessState: 'active',
            safetyState: 'clear',
            hasActivePending: true,
            pendingType: 'photo_meal_estimate',
            pendingStatus: 'awaiting_confirmation'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1400,
            client: {
              attempts: [
                {
                    mode: 'throw',
                    errorMessage: 'gemini_http_400',
                    httpStatus: 400,
                    apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'photo_pending_or_correction',
                      capabilityConfidence: 0.92,
                      userIntentSummary: 'photo meal estimate pending flow',
                      modalityInterpretation: 'image_analysis_semantic',
                      delegateTarget: 'photo_pending',
                      writeRisk: 'pending_only',
                      requiresConfirmation: true,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e7_photo_fallback_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1400,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            inputModality: 'image',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'photo_pending'
          },
          expectedDecision: {
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'json_mime_no_schema'
          },
          sensitiveValues: [
            'wamid.S6E5E7.IMAGE.FALLBACK.001',
            'MEDIA-S6E5E7-IMAGE-FALLBACK-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e7-all-modes-fail-closed',
    title: 'Capability adapter still fail-closes after every bounded mode fails',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the fallback repair still fails closed when repeated HTTP 400 failures reach prompt_json_only and the final mode still fails.',
    expectedFutureBehaviorSummary: 'After schema HTTP 400, json_mime HTTP 400, and prompt_json_only transport failure, the arbiter should return unknown_or_unclear_safe_fallback with safe diagnostics.',
    currentAssertionStrategy: 'Pass only if all three modes are attempted through HTTP 400 fallback, the decision fail-closes, and the safe diagnostic points to prompt_json_only.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok zorlanıyorum',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e7_all_modes_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok zorlanıyorum',
              sourceMessageId: 'wamid.S6E5E7.TEXT.ALLFAIL.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.86
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear',
            providerUserId: '12025550128',
            token: 'Bearer should_not_leak'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                    mode: 'throw',
                    errorMessage: 'gemini_http_400',
                    httpStatus: 400,
                    apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_503',
                  httpStatus: 503,
                  apiErrorKind: 'UNAVAILABLE'
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema', 'prompt_json_only'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            promptJsonOnlyHasResponseSchema: false,
            promptJsonOnlyAddsJsonInstruction: true
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['gemini_http_503']
          },
          expectedAdapterDiagnostic: {
            adapterErrorCode: 'gemini_http_503',
            httpStatus: 503,
            requestMode: 'prompt_json_only',
            apiErrorKind: 'UNAVAILABLE'
          },
          sensitiveValues: [
            '12025550128',
            'Bearer should_not_leak',
            'wamid.S6E5E7.TEXT.ALLFAIL.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e7-no-leak-no-executor',
    title: 'Capability shadow runtime stays leak-free and executor-free after compaction repair',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the compacted capability path stays trace-only, leak-free, and does not alter runtime response ownership.',
    expectedFutureBehaviorSummary: 'A support-style trace_only run should keep the same user-visible response while writing one sanitized no-write capability trace with requestMode on success.',
    currentAssertionStrategy: 'Pass only if parity holds, one trace is written, the trace is leak-free, and the decision remains no_write_conversation_support.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5e7_no_leak_no_executor'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550127',
              message: 'Bugün çok moralsizim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E7.TRACE.NOLEAK.001',
              semanticCapabilityShadowTimeoutMs: 1300,
              now: '2026-05-10T12:27:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.91,
                    userIntentSummary: 'support conversation request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e7_trace_no_leak_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1300,
            requestMode: 'schema'
          },
          sensitiveValues: [
            'Bugün çok moralsizim',
            '12025550127',
            'wamid.S6E5E7.TRACE.NOLEAK.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e10-schema-timeout-stops-at-schema-fail-closed',
    title: 'Capability adapter stops at schema on timeout and fail-closes',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that timeout no longer continues through fallback modes and instead fail-closes at the current schema request.',
    expectedFutureBehaviorSummary: 'A schema timeout should stop immediately, keep requestMode=schema, and return unknown_or_unclear_safe_fallback.',
    currentAssertionStrategy: 'Pass only if schema is the sole attempted mode, the decision fail-closes, and the safe diagnostic remains on schema.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e10_schema_timeout_stops_at_schema_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok moralsizim',
              sourceMessageId: 'wamid.S6E5E10.TEXT.TIMEOUTSTOP.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.88
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 1100,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.91,
                    userIntentSummary: 'support conversation request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e10_schema_timeout_fixture'],
                    uncertainty: 'low'
                  }
                },
                {
                  response: {
                    output_text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'no_write_conversation_support',
                      capabilityConfidence: 0.92,
                      userIntentSummary: 'support conversation request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'conversation_support',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e10_unreachable_timeout_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['semantic_capability_adapter_timeout']
          },
          expectedAdapterDiagnostic: {
            adapterErrorCode: 'semantic_capability_adapter_timeout',
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5E10.TEXT.TIMEOUTSTOP.001']
        }
      }
    ]
  },
  {
    id: 's6e5e10-http400-fallback-still-reaches-json-mime',
    title: 'Capability adapter keeps HTTP 400 fallback into json mime mode',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that schema-mode HTTP 400 still falls back to json_mime_no_schema after timeout continuation was removed.',
    expectedFutureBehaviorSummary: 'A support-style request should move from schema to json_mime_no_schema after HTTP 400 and still return a valid no_write decision.',
    currentAssertionStrategy: 'Pass only if schema fails with HTTP 400, json_mime_no_schema succeeds second, and requestMode surfaces json_mime_no_schema on success.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5e10_http400_fallback_still_reaches_json_mime'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok moralsizim',
              sourceMessageId: 'wamid.S6E5E10.TEXT.HTTP400JSON.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.88
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'no_write_conversation_support',
                      capabilityConfidence: 0.91,
                      userIntentSummary: 'support conversation request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'conversation_support',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e10_http400_json_mime_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'json_mime_no_schema'
          },
          sensitiveValues: ['wamid.S6E5E10.TEXT.HTTP400JSON.001']
        }
      }
    ]
  },
  {
    id: 's6e5e10-http400-fallback-can-reach-prompt-json',
    title: 'Capability adapter can still reach prompt_json_only after repeated HTTP 400',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that removing timeout continuation does not remove the schema -> json_mime_no_schema -> prompt_json_only HTTP 400 fallback ladder.',
    expectedFutureBehaviorSummary: 'Repeated HTTP 400 failures should still reach prompt_json_only and return a valid report decision there.',
    currentAssertionStrategy: 'Pass only if all three request modes are attempted via HTTP 400 fallback and prompt_json_only succeeds with a valid report_generation decision.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü ilerleme özetimi çıkar',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e10_http400_fallback_can_reach_prompt_json'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü ilerleme özetimi çıkar',
              sourceMessageId: 'wamid.S6E5E10.TEXT.HTTP400PROMPT.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.96
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    output_text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'report_generation',
                      capabilityConfidence: 0.96,
                      userIntentSummary: 'progress summary request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'reporting',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e10_http400_prompt_json_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema', 'prompt_json_only'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            promptJsonOnlyHasResponseSchema: false,
            promptJsonOnlyAddsJsonInstruction: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'reporting'
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          expectedAdapterDiagnostic: {
            requestMode: 'prompt_json_only'
          },
          sensitiveValues: ['wamid.S6E5E10.TEXT.HTTP400PROMPT.001']
        }
      }
    ]
  },
  {
    id: 's6e5e10-success-request-mode-retained',
    title: 'Capability shadow runtime still retains request mode on success',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that success traces still surface requestMode after the timeout repair.',
    expectedFutureBehaviorSummary: 'A successful report-generation shadow trace should still record requestMode=schema without changing the user-visible response.',
    currentAssertionStrategy: 'Pass only if parity holds, one success trace is written, and the trace record includes requestMode on success.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü ilerleme özetimi çıkar',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e10_success_request_mode_retained'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550118',
              message: 'Bugünkü ilerleme özetimi çıkar',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E10.TRACE.SUCCESS.001',
              semanticCapabilityShadowTimeoutMs: 1200,
              now: '2026-05-19T12:10:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.96,
                    userIntentSummary: 'report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e10_success_trace_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1200,
            requestMode: 'schema'
          },
          sensitiveValues: [
            'Bugünkü ilerleme özetimi çıkar',
            '12025550118',
            'wamid.S6E5E10.TRACE.SUCCESS.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e10-compaction-still-retained',
    title: 'Capability adapter retains safe compaction after timeout repair',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that prompt/input compaction, duplicate photo-summary pruning, and bounded activeContext remain intact after removing timeout continuation.',
    expectedFutureBehaviorSummary: 'A photo capability decision with duplicate summaries should keep a compact prompt, prune duplicate mediaAnalysisSummary, and retain bounded activeContext.',
    currentAssertionStrategy: 'Pass only if schema succeeds, prompt stays compact, duplicate mediaAnalysisSummary is pruned, and bounded activeContext remains present without legacy context buckets.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'image_mock',
        mockMedia: {
          kind: 'food_photo'
        },
        expected: {
          intentFamily: 'photo_pending_or_correction',
          writeState: 'pending_only',
          stateBehavior: 's6e5e10_compaction_still_retained'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'photo',
            input: {
              rawText: 'food chicken wrap 420 kcal',
              estimate: {
                sourceMessageId: 'wamid.S6E5E10.IMAGE.COMPACT.001',
                mediaId: 'MEDIA-S6E5E10-IMAGE-COMPACT-001',
                mediaItemId: 'media_item_s6e5e10_image_compact_001',
                photoAttemptId: 'photo_attempt_s6e5e10_compact_001',
                photoType: 'food',
                summary: 'food chicken wrap 420 kcal',
                confidence: 0.91,
                requiresConfirmation: true
              },
              context: {
                activePending: {
                  present: true,
                  type: 'photo_meal_estimate',
                  status: 'awaiting_confirmation',
                  summary: 'photo estimate pending confirmation'
                }
              },
              semanticCandidates: {
                mealCandidate: {
                  summary: 'photo_food_estimate',
                  confidence: 0.9,
                  requiresConfirmation: true
                }
              },
              routing: {
                suggestedDelegateTarget: 'photo_pending',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'pending_only',
                confirmationRequired: true,
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'image',
            accessState: 'active',
            safetyState: 'clear',
            hasActivePending: true,
            pendingType: 'photo_meal_estimate',
            pendingStatus: 'awaiting_confirmation'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              attempts: [
                {
                  response: {
                    text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'photo_pending_or_correction',
                      capabilityConfidence: 0.92,
                      userIntentSummary: 'photo meal estimate pending flow',
                      modalityInterpretation: 'image_analysis_semantic',
                      delegateTarget: 'photo_pending',
                      writeRisk: 'pending_only',
                      requiresConfirmation: true,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e10_compaction_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            maxPromptLength: 1950,
            inputMessageSummary: 'food chicken wrap 420 kcal',
            inputMediaAnalysisSummary: null,
            activeContextSummaryPresent: true,
            activeContextSummaryMaxLength: 220,
            noLegacyContextBuckets: true,
            inputModality: 'image',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'photo_pending'
          },
          expectedDecision: {
            capability: 'photo_pending_or_correction',
            delegateTarget: 'photo_pending',
            writeRisk: 'pending_only',
            requiresConfirmation: true,
            deterministicAuthorityRequired: true,
            noWrite: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: [
            'wamid.S6E5E10.IMAGE.COMPACT.001',
            'MEDIA-S6E5E10-IMAGE-COMPACT-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e10-no-leak-no-executor',
    title: 'Capability shadow runtime stays leak-free and executor-free after timeout repair',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the repaired capability path stays trace-only, leak-free, and does not change runtime ownership behavior.',
    expectedFutureBehaviorSummary: 'A support-style trace_only run should keep the same user-visible response while writing one sanitized no-write capability trace with requestMode on success.',
    currentAssertionStrategy: 'Pass only if parity holds, one trace is written, the trace is leak-free, and the decision remains no_write_conversation_support.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok moralsizim',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5e10_no_leak_no_executor'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550119',
              message: 'Bugün çok moralsizim',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5E10.TRACE.NOLEAK.001',
              semanticCapabilityShadowTimeoutMs: 1200,
              now: '2026-05-19T12:11:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.91,
                    userIntentSummary: 'support conversation request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e10_trace_no_leak_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1200,
            requestMode: 'schema'
          },
          sensitiveValues: [
            'Bugün çok moralsizim',
            '12025550119',
            'wamid.S6E5E10.TRACE.NOLEAK.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5f1-complex-schema-budget-not-starved',
    title: 'Complex request schema budget is not starved by complexity classification',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that a complex request (active pending, multiple candidates, cortexEligible) succeeds at schema without being starved by the old complexity-based cap ratio.',
    expectedFutureBehaviorSummary: 'A complex request should succeed at schema on first attempt regardless of isComplexCapabilityRequest classification, since timeout no longer continues to fallback modes.',
    currentAssertionStrategy: 'Pass only if the complex request succeeds at schema in a single attempt with a valid decision, proving the budget is not starved.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5f1_complex_schema_budget_not_starved'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü raporumu göster',
              sourceMessageId: 'wamid.S6E5F1.TEXT.BUDGET.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.93
                },
                conversationCandidate: {
                  summary: 'general_status_check',
                  confidence: 0.55
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              },
              context: {
                activePending: {
                  present: true,
                  type: 'report_request',
                  status: 'awaiting_confirmation',
                  summary: 'report confirmation pending'
                }
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear',
            hasActivePending: true,
            pendingType: 'report_request',
            pendingStatus: 'awaiting_confirmation'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 6000,
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.93,
                    userIntentSummary: 'progress report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5f1_complex_budget_not_starved_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          timeoutMs: 6000,
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'reporting'
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5F1.TEXT.BUDGET.001']
        }
      }
    ]
  },
  {
    id: 's6e5f1-schema-timeout-no-fallback-complex',
    title: 'Complex request schema timeout still fail-closes without fallback continuation',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that even for complex requests, a schema timeout still fail-closes at schema without continuing to json_mime_no_schema or prompt_json_only.',
    expectedFutureBehaviorSummary: 'A complex request schema timeout should stop at schema, return unknown_or_unclear_safe_fallback, and not attempt subsequent modes.',
    currentAssertionStrategy: 'Pass only if schema is the sole attempted mode, the decision fail-closes, and the diagnostic stays on schema.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün çok yoruldum',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5f1_schema_timeout_no_fallback_complex'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün çok yoruldum',
              sourceMessageId: 'wamid.S6E5F1.TEXT.TIMEOUTCOMPLEX.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'support_request',
                  confidence: 0.87
                },
                mealCandidate: {
                  summary: 'ambiguous_meal_mood',
                  confidence: 0.41
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  mode: 'timeout',
                  delayMs: 1100,
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.87,
                    userIntentSummary: 'support conversation request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5f1_complex_timeout_fixture'],
                    uncertainty: 'low'
                  }
                },
                {
                  response: {
                    output_text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'no_write_conversation_support',
                      capabilityConfidence: 0.87,
                      userIntentSummary: 'support conversation request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'conversation_support',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5f1_complex_timeout_unreachable_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['semantic_capability_adapter_timeout']
          },
          expectedAdapterDiagnostic: {
            adapterErrorCode: 'semantic_capability_adapter_timeout',
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5F1.TEXT.TIMEOUTCOMPLEX.001']
        }
      }
    ]
  },
  {
    id: 's6e5f1-http400-fallback-complex-preserved',
    title: 'HTTP 400 fallback chain is preserved for complex requests after starvation repair',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the schema budget fix does not break the HTTP 400 fallback ladder for complex requests.',
    expectedFutureBehaviorSummary: 'A complex request with schema HTTP 400 should still fall back to json_mime_no_schema and succeed.',
    currentAssertionStrategy: 'Pass only if schema fails with HTTP 400, json_mime_no_schema succeeds, and the decision is valid.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5f1_http400_fallback_complex_preserved'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü raporumu göster',
              sourceMessageId: 'wamid.S6E5F1.TEXT.HTTP400COMPLEX.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.93
                },
                conversationCandidate: {
                  summary: 'general_status_check',
                  confidence: 0.52
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 6000,
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'report_generation',
                      capabilityConfidence: 0.93,
                      userIntentSummary: 'progress report request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'reporting',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5f1_http400_complex_json_mime_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          timeoutMs: 6000,
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'reporting'
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'json_mime_no_schema'
          },
          sensitiveValues: ['wamid.S6E5F1.TEXT.HTTP400COMPLEX.001']
        }
      }
    ]
  },
  {
    id: 's6e5f1-safe-diagnostics-complex-success',
    title: 'Safe diagnostics include requestMode on complex request success',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the new observability fields do not break the diagnostic surface for complex request success paths.',
    expectedFutureBehaviorSummary: 'A complex request decision should still surface requestMode=schema on success and remain free of sensitive data.',
    currentAssertionStrategy: 'Pass only if the complex request succeeds at schema, requestMode=schema is in the diagnostic, and no sensitive values are present.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugün nasıl gidiyor',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5f1_safe_diagnostics_complex_success'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugün nasıl gidiyor',
              sourceMessageId: 'wamid.S6E5F1.TEXT.DIAGCOMPLEX.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'general_wellbeing_check',
                  confidence: 0.85
                },
                mealCandidate: {
                  summary: 'ambiguous_food_mention',
                  confidence: 0.38
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: true
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.85,
                    userIntentSummary: 'general wellbeing check',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5f1_diag_complex_success_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.8
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5F1.TEXT.DIAGCOMPLEX.001']
        }
      }
    ]
  },
  {
    id: 's6e5f1-no-leak-complex-trace',
    title: 'Complex request shadow trace remains leak-free after starvation repair',
    group: 'Semantic capability shadow runtime hook contract',
    status: 'must_pass',
    purpose: 'Prove that the starvation repair does not introduce new sensitive data leaks in the shadow trace for complex requests.',
    expectedFutureBehaviorSummary: 'A complex request in trace_only mode should produce a sanitized trace with no raw user identifiers, message text, or provider IDs.',
    currentAssertionStrategy: 'Pass only if parity holds, one trace is written with decision_ok, and the trace is free of sensitive values.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü raporumu göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5f1_no_leak_complex_trace'
        },
        capabilityShadowRuntimeInput: {
          mode: 'trace_only',
          expectedTraceCount: 1,
          traceWaitTimeoutMs: 2200,
          process: {
            async: true,
            args: {
              userId: 'default',
              provider: 'whatsapp',
              providerUserId: '12025550120',
              message: 'Bugünkü raporumu göster',
              messageType: 'text',
              sourceMessageId: 'wamid.S6E5F1.TRACE.NOLEAK.001',
              semanticCapabilityShadowTimeoutMs: 1200,
              now: '2026-05-19T14:00:00Z'
            }
          },
          liveSafeAdapter: {
            mode: 'gemini_live',
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.93,
                    userIntentSummary: 'progress report request',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5f1_trace_no_leak_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          expectedTrace: {
            capabilityShadowStatus: 'decision_ok',
            runtimeSurface: 'message',
            modality: 'text',
            routeAsText: false,
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            deterministicAuthorityRequired: true,
            noWrite: true,
            failClosed: false,
            timeoutMs: 1200,
            requestMode: 'schema'
          },
          sensitiveValues: [
            'Bugünkü raporumu göster',
            '12025550120',
            'wamid.S6E5F1.TRACE.NOLEAK.001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5f1-no-executor-no-keyword-route',
    title: 'Starvation repair adds no executor import, keyword route, or response pack',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the S6E-5F.1 repair contains no keyword routes, response packs, or executor imports.',
    expectedFutureBehaviorSummary: 'The capability path must remain deterministic-authority-safe and response-text-free with no hardcoded phrase logic.',
    currentAssertionStrategy: 'Pass only if the adapter decision succeeds for a generic support request and the source scan passes.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Merhaba, nasılsın',
        expected: {
          intentFamily: 'no_write_conversation_support',
          writeState: 'no_write',
          stateBehavior: 's6e5f1_no_executor_no_keyword_route'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Merhaba, nasılsın',
              sourceMessageId: 'wamid.S6E5F1.TEXT.NOEXEC.001',
              semanticCandidates: {
                conversationCandidate: {
                  summary: 'greeting_general',
                  confidence: 0.91
                }
              },
              routing: {
                suggestedDelegateTarget: 'conversation_support',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            timeoutMs: 1200,
            client: {
              attempts: [
                {
                  response: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'no_write_conversation_support',
                    capabilityConfidence: 0.91,
                    userIntentSummary: 'general greeting conversation',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'conversation_support',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5f1_no_executor_fixture'],
                    uncertainty: 'low'
                  }
                }
              ]
            }
          },
          timeoutMs: 1200,
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            blockedPhraseExamplesAbsent: true,
            noPromptTemplateLanguage: true,
            inputModality: 'text',
            inputRouteAsText: false,
            inputSuggestedDelegateTarget: 'conversation_support'
          },
          expectedDecision: {
            capability: 'no_write_conversation_support',
            delegateTarget: 'conversation_support',
            writeRisk: 'no_write',
            noWrite: true,
            deterministicAuthorityRequired: true,
            minCapabilityConfidence: 0.85
          },
          expectedAdapterDiagnostic: {
            requestMode: 'schema'
          },
          sensitiveValues: ['wamid.S6E5F1.TEXT.NOEXEC.001']
        }
      }
    ]
  },
  {
    id: 's6e5e2-schema-sanitize-removes-unsupported-keys',
    title: 'Capability adapter schema sanitize removes unsupported Gemini keys',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the live-safe capability adapter sends a sanitized response schema copy to Gemini without mutating routing behavior.',
    expectedFutureBehaviorSummary: 'The schema request mode should keep strict JSON semantics while removing unsupported Gemini schema keys from the request copy.',
    currentAssertionStrategy: 'Pass only if schema mode succeeds, the sanitized request omits unsupported keys, and the final decision remains report_generation.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü ilerleme özetimi çıkar',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e2_schema_sanitize_removes_unsupported_keys'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü ilerleme özetimi çıkar',
              sourceMessageId: 'wamid.S6E5E2.TEXT.SANITIZE.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.95
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                schemaVersion: 'semantic_capability_decision.v1',
                capability: 'report_generation',
                capabilityConfidence: 0.97,
                userIntentSummary: 'progress summary request',
                modalityInterpretation: 'text_native',
                delegateTarget: 'reporting',
                writeRisk: 'no_write',
                requiresConfirmation: false,
                deterministicAuthorityRequired: true,
                shouldAskClarifyingQuestion: false,
                clarifyQuestionType: 'none',
                safetyBoundary: 'normal',
                memoryCandidate: false,
                noWrite: true,
                reasonCodes: ['s6e5e2_sanitize_fixture'],
                uncertainty: 'low'
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true,
            schemaRemovesAdditionalProperties: true,
            schemaRemovesMinimum: true,
            schemaRemovesMaximum: true,
            schemaRemovesMinLength: true,
            schemaRemovesMaxLength: true,
            schemaRemovesPattern: true,
            schemaRemovesOneOf: true,
            schemaRemovesAnyOf: true,
            schemaRemovesAllOf: true
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            modalityInterpretation: 'text_native',
            deterministicAuthorityRequired: true,
            requiresConfirmation: false,
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5E2.TEXT.SANITIZE.001']
        }
      }
    ]
  },
  {
    id: 's6e5e2-schema-mode-valid-decision',
    title: 'Capability adapter schema mode returns valid decision',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that schema mode alone can still return a strict JSON capability decision after the schema sanitizer repair.',
    expectedFutureBehaviorSummary: 'A clean voice-style report request should resolve to report_generation without entering fallback modes.',
    currentAssertionStrategy: 'Pass only if schema mode is the only request mode used and the final decision is report_generation.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'audio_transcript',
        transcript: 'Bugünkü ilerleme özetimi göster',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e2_schema_mode_valid_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'voice',
            input: {
              transcriptText: 'Bugünkü ilerleme özetimi göster',
              transcriptAccepted: true,
              transcriptionConfidence: 0.96,
              sourceMetadata: {
                sourceMessageId: 'wamid.S6E5E2.VOICE.SCHEMA.001',
                mediaId: 'MEDIA-S6E5E2-VOICE-SCHEMA-001',
                mediaItemId: 'media_item_s6e5e2_voice_schema_001',
                originalMessageType: 'audio',
                effectiveSemanticMessageType: 'text',
                routeAsText: true
              },
              semanticCandidates: {
                reportCandidate: {
                  summary: 'voice_report_candidate',
                  confidence: 0.94
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'audio',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                text: JSON.stringify({
                  schemaVersion: 'semantic_capability_decision.v1',
                  capability: 'report_generation',
                  capabilityConfidence: 0.96,
                  userIntentSummary: 'voice progress summary request',
                  modalityInterpretation: 'voice_transcript_treated_as_text',
                  delegateTarget: 'reporting',
                  writeRisk: 'no_write',
                  requiresConfirmation: false,
                  deterministicAuthorityRequired: true,
                  shouldAskClarifyingQuestion: false,
                  clarifyQuestionType: 'none',
                  safetyBoundary: 'normal',
                  memoryCandidate: false,
                  noWrite: true,
                  reasonCodes: ['s6e5e2_schema_mode_fixture'],
                  uncertainty: 'low'
                })
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            modalityInterpretation: 'voice_transcript_treated_as_text',
            deterministicAuthorityRequired: true,
            requiresConfirmation: false,
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: [
            'wamid.S6E5E2.VOICE.SCHEMA.001',
            'MEDIA-S6E5E2-VOICE-SCHEMA-001'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e2-http400-fallback-json-mime-valid-decision',
    title: 'Capability adapter retries from schema to JSON mime after HTTP 400',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that an HTTP 400 in schema mode falls back to application/json without responseSchema and still returns a valid decision.',
    expectedFutureBehaviorSummary: 'The adapter should retry in json_mime_no_schema mode after schema-mode HTTP 400 and accept a valid report_generation decision.',
    currentAssertionStrategy: 'Pass only if the request modes are schema then json_mime_no_schema and the final decision is report_generation.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Günlük ilerleme özetimi hazırla',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e2_http400_fallback_json_mime_valid_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Günlük ilerleme özetimi hazırla',
              sourceMessageId: 'wamid.S6E5E2.TEXT.JSONMIME.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'daily_summary_request',
                  confidence: 0.94
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT',
                  fieldViolations: ['generationConfig.responseSchema.additionalProperties']
                },
                {
                  response: {
                    output_text: JSON.stringify({
                      schemaVersion: 'semantic_capability_decision.v1',
                      capability: 'report_generation',
                      capabilityConfidence: 0.95,
                      userIntentSummary: 'daily summary request',
                      modalityInterpretation: 'text_native',
                      delegateTarget: 'reporting',
                      writeRisk: 'no_write',
                      requiresConfirmation: false,
                      deterministicAuthorityRequired: true,
                      shouldAskClarifyingQuestion: false,
                      clarifyQuestionType: 'none',
                      safetyBoundary: 'normal',
                      memoryCandidate: false,
                      noWrite: true,
                      reasonCodes: ['s6e5e2_json_mime_fixture'],
                      uncertainty: 'low'
                    })
                  }
                }
              ]
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5E2.TEXT.JSONMIME.001']
        }
      }
    ]
  },
  {
    id: 's6e5e2-http400-fallback-prompt-json-valid-decision',
    title: 'Capability adapter retries to prompt JSON only after repeated HTTP 400',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that repeated HTTP 400 failures keep falling back until prompt_json_only and can still return a valid decision.',
    expectedFutureBehaviorSummary: 'The adapter should try schema, then json_mime_no_schema, then prompt_json_only before accepting a valid report_generation decision.',
    currentAssertionStrategy: 'Pass only if all three request modes are attempted and the prompt_json_only mode returns report_generation.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Haftalık ilerleme özetimi hazırla',
        expected: {
          intentFamily: 'report_generation',
          writeState: 'no_write',
          stateBehavior: 's6e5e2_http400_fallback_prompt_json_valid_decision'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Haftalık ilerleme özetimi hazırla',
              sourceMessageId: 'wamid.S6E5E2.TEXT.PROMPTJSON.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'weekly_summary_request',
                  confidence: 0.95
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT',
                  fieldViolations: ['generationConfig.responseSchema.properties.reasonCodes.items.maxLength']
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  response: {
                    candidates: [{
                      content: {
                        parts: [{
                          text: JSON.stringify({
                            schemaVersion: 'semantic_capability_decision.v1',
                            capability: 'report_generation',
                            capabilityConfidence: 0.95,
                            userIntentSummary: 'weekly summary request',
                            modalityInterpretation: 'text_native',
                            delegateTarget: 'reporting',
                            writeRisk: 'no_write',
                            requiresConfirmation: false,
                            deterministicAuthorityRequired: true,
                            shouldAskClarifyingQuestion: false,
                            clarifyQuestionType: 'none',
                            safetyBoundary: 'normal',
                            memoryCandidate: false,
                            noWrite: true,
                            reasonCodes: ['s6e5e2_prompt_json_fixture'],
                            uncertainty: 'low'
                          })
                        }]
                      }
                    }]
                  }
                }
              ]
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema', 'prompt_json_only'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            promptJsonOnlyHasResponseSchema: false,
            promptJsonOnlyAddsJsonInstruction: true
          },
          expectedDecision: {
            capability: 'report_generation',
            delegateTarget: 'reporting',
            writeRisk: 'no_write',
            noWrite: true,
            minCapabilityConfidence: 0.9
          },
          sensitiveValues: ['wamid.S6E5E2.TEXT.PROMPTJSON.001']
        }
      }
    ]
  },
  {
    id: 's6e5e2-all-modes-fail-closed',
    title: 'Capability adapter fail-closes after all fallback modes fail',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that the adapter still fails closed when every bounded fallback mode fails.',
    expectedFutureBehaviorSummary: 'After schema, json_mime_no_schema, and prompt_json_only all fail, the arbiter should return unknown_or_unclear_safe_fallback with safe adapter diagnostics.',
    currentAssertionStrategy: 'Pass only if all three request modes run, the final decision fail-closes, and safe diagnostics point to the last request mode.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Bugünkü özeti toparla',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e2_all_modes_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Bugünkü özeti toparla',
              sourceMessageId: 'wamid.S6E5E2.TEXT.ALLFAIL.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'summary_request',
                  confidence: 0.9
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear',
            providerUserId: '12025550116',
            token: 'Bearer should_not_leak'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT',
                  fieldViolations: ['generationConfig.responseSchema.additionalProperties']
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_503',
                  httpStatus: 503,
                  apiErrorKind: 'UNAVAILABLE'
                }
              ]
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema', 'prompt_json_only'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            promptJsonOnlyHasResponseSchema: false,
            promptJsonOnlyAddsJsonInstruction: true
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['gemini_http_503']
          },
          expectedAdapterDiagnostic: {
            adapterErrorCode: 'gemini_http_503',
            httpStatus: 503,
            requestMode: 'prompt_json_only',
            apiErrorKind: 'UNAVAILABLE'
          },
          sensitiveValues: [
            '12025550116',
            'Bearer should_not_leak'
          ]
        }
      }
    ]
  },
  {
    id: 's6e5e2-invalid-output-fail-closed',
    title: 'Capability adapter invalid output still fail-closes after schema repair',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that forbidden or invalid structured output is still rejected after the fallback repair.',
    expectedFutureBehaviorSummary: 'A transport-success response with forbidden output fields should still normalize to unknown_or_unclear_safe_fallback.',
    currentAssertionStrategy: 'Pass only if schema mode runs once and the forbidden output fails closed via invalid_adapter_output.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'Ne demek istediğimi netleştir',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e2_invalid_output_fail_closed'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'Ne demek istediğimi netleştir',
              sourceMessageId: 'wamid.S6E5E2.TEXT.INVALID.001',
              routing: {
                suggestedDelegateTarget: 'legacy_context_preserve',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              response: {
                result: {
                  decision: {
                    schemaVersion: 'semantic_capability_decision.v1',
                    capability: 'report_generation',
                    capabilityConfidence: 0.95,
                    userIntentSummary: 'invalid output',
                    modalityInterpretation: 'text_native',
                    delegateTarget: 'reporting',
                    writeRisk: 'no_write',
                    requiresConfirmation: false,
                    deterministicAuthorityRequired: true,
                    shouldAskClarifyingQuestion: false,
                    clarifyQuestionType: 'none',
                    safetyBoundary: 'normal',
                    memoryCandidate: false,
                    noWrite: true,
                    reasonCodes: ['s6e5e2_invalid_output_fixture'],
                    uncertainty: 'low',
                    responseText: 'forbidden'
                  }
                }
              }
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema'],
            schemaHasResponseSchema: true
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['invalid_adapter_output']
          },
          sensitiveValues: ['wamid.S6E5E2.TEXT.INVALID.001']
        }
      }
    ]
  },
  {
    id: 's6e5e2-safe-diagnostics-no-leak',
    title: 'Capability adapter safe diagnostics stay bounded and leak-free',
    group: 'Unified semantic capability arbiter shadow contract',
    status: 'must_pass',
    purpose: 'Prove that sanitized adapter diagnostics expose only bounded metadata and do not leak tokens, provider identifiers, or media-like content.',
    expectedFutureBehaviorSummary: 'A final HTTP 400 fail-closed should expose requestMode, httpStatus, apiErrorKind, and field violation metadata without leaking sensitive values.',
    currentAssertionStrategy: 'Pass only if prompt_json_only is the last mode, diagnostics are populated with safe bounded fields, and the serialized evaluation leaks no supplied sensitive values.',
    noLiveProviders: true,
    noProductionMutation: true,
    steps: [
      {
        inputType: 'text',
        message: 'İlerleme özetime bak',
        expected: {
          intentFamily: 'unknown_or_unclear_safe_fallback',
          writeState: 'unclear',
          stateBehavior: 's6e5e2_safe_diagnostics_no_leak'
        },
        semanticCapabilityShadowInput: {
          unifiedSemanticInput: {
            builder: 'text',
            input: {
              rawText: 'İlerleme özetime bak',
              sourceMessageId: 'wamid.S6E5E2.TEXT.DIAG.001',
              semanticCandidates: {
                reportCandidate: {
                  summary: 'progress_summary_request',
                  confidence: 0.92
                }
              },
              routing: {
                suggestedDelegateTarget: 'reporting',
                cortexEligible: false
              },
              gates: {
                accessStatus: 'active',
                safetyPrecheck: { status: 'clear', severity: 'low' },
                writeEligibility: 'none',
                deterministicAuthorityRequired: true
              }
            }
          },
          context: {
            currentMessageModality: 'text',
            accessState: 'active',
            safetyState: 'clear',
            providerUserId: '12025550117',
            token: 'AIzaTHIS_SHOULD_NOT_LEAK_100000000001'
          },
          adapter: {
            mode: 'live_safe_llm',
            client: {
              attempts: [
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT',
                  fieldViolations: ['generationConfig.responseSchema.additionalProperties']
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT'
                },
                {
                  mode: 'throw',
                  errorMessage: 'gemini_http_400',
                  httpStatus: 400,
                  apiErrorKind: 'INVALID_ARGUMENT',
                  fieldViolations: ['generationConfig.responseSchema.properties.reasonCodes.items.maxLength']
                }
              ]
            }
          },
          requestInspectionExpectation: {
            requestModes: ['schema', 'json_mime_no_schema', 'prompt_json_only'],
            schemaHasResponseSchema: true,
            jsonMimeHasResponseSchema: false,
            promptJsonOnlyHasResponseSchema: false,
            promptJsonOnlyAddsJsonInstruction: true
          },
          expectedDecision: {
            capability: 'unknown_or_unclear_safe_fallback',
            delegateTarget: 'legacy_context_preserve',
            writeRisk: 'unclear',
            noWrite: true,
            reasonCodesIncludes: ['gemini_http_400']
          },
          expectedAdapterDiagnostic: {
            adapterErrorCode: 'gemini_http_400',
            httpStatus: 400,
            requestMode: 'prompt_json_only',
            apiErrorKind: 'INVALID_ARGUMENT',
            fieldViolationCount: 1,
            firstFieldViolationField: 'generationConfig.responseSchema.properties.reasonCodes.items.maxLength'
          },
          sensitiveValues: [
            '12025550117',
            'AIzaTHIS_SHOULD_NOT_LEAK_100000000001',
            'TUlNRUJZVEVT'
          ]
        }
      }
    ]
  }
];

function validateScenarioContracts(contracts) {
  const list = Array.isArray(contracts) ? contracts : SCENARIO_CONTRACTS;
  const errors = [];
  const seenIds = new Set();
  const groups = new Set();

  for (const contract of list) {
    if (!contract || typeof contract !== 'object') {
      errors.push('scenario contract entry must be an object');
      continue;
    }

    if (!contract.id || typeof contract.id !== 'string') {
      errors.push('scenario contract missing string id');
    } else if (seenIds.has(contract.id)) {
      errors.push(`duplicate scenario id: ${contract.id}`);
    } else {
      seenIds.add(contract.id);
    }

    if (!contract.title || typeof contract.title !== 'string') {
      errors.push(`scenario ${contract.id || '(missing id)'} missing string title`);
    }
    if (!contract.group || typeof contract.group !== 'string') {
      errors.push(`scenario ${contract.id || '(missing id)'} missing string group`);
    } else {
      groups.add(contract.group);
    }
    if (!ALLOWED_SCENARIO_STATUSES.has(contract.status)) {
      errors.push(`scenario ${contract.id || '(missing id)'} has invalid status: ${contract.status}`);
    }
    if (!contract.purpose || typeof contract.purpose !== 'string') {
      errors.push(`scenario ${contract.id || '(missing id)'} missing purpose`);
    }
    if (!contract.expectedFutureBehaviorSummary || typeof contract.expectedFutureBehaviorSummary !== 'string') {
      errors.push(`scenario ${contract.id || '(missing id)'} missing expectedFutureBehaviorSummary`);
    }
    if (!contract.currentAssertionStrategy || typeof contract.currentAssertionStrategy !== 'string') {
      errors.push(`scenario ${contract.id || '(missing id)'} missing currentAssertionStrategy`);
    }
    if (contract.noLiveProviders !== true) {
      errors.push(`scenario ${contract.id || '(missing id)'} must set noLiveProviders=true`);
    }
    if (contract.noProductionMutation !== true) {
      errors.push(`scenario ${contract.id || '(missing id)'} must set noProductionMutation=true`);
    }
    if (!Array.isArray(contract.steps) || !contract.steps.length) {
      errors.push(`scenario ${contract.id || '(missing id)'} must define at least one step`);
      continue;
    }

    for (let index = 0; index < contract.steps.length; index++) {
      const step = contract.steps[index];
      const label = `scenario ${contract.id || '(missing id)'} step ${index + 1}`;
      if (!step || typeof step !== 'object') {
        errors.push(`${label} must be an object`);
        continue;
      }
      if (!ALLOWED_INPUT_TYPES.has(step.inputType)) {
        errors.push(`${label} has invalid inputType: ${step.inputType}`);
      }
      if (step.inputType === 'text' && (!step.message || typeof step.message !== 'string')) {
        errors.push(`${label} must include message for text input`);
      }
      if (step.inputType === 'audio_transcript' && (!step.transcript || typeof step.transcript !== 'string')) {
        errors.push(`${label} must include transcript for audio_transcript input`);
      }
      if (step.inputType === 'image_mock' && (!step.mockMedia || typeof step.mockMedia !== 'object')) {
        errors.push(`${label} must include mockMedia for image_mock input`);
      }
      if (!step.expected || typeof step.expected !== 'object') {
        errors.push(`${label} missing expected object`);
        continue;
      }
      if (!step.expected.intentFamily || typeof step.expected.intentFamily !== 'string') {
        errors.push(`${label} missing expected.intentFamily`);
      }
      if (!step.expected.writeState || typeof step.expected.writeState !== 'string') {
        errors.push(`${label} missing expected.writeState`);
      }
      if (!step.expected.stateBehavior || typeof step.expected.stateBehavior !== 'string') {
        errors.push(`${label} missing expected.stateBehavior`);
      }
      if (contract.status === 'known_gap' && index === contract.steps.length - 1) {
        if (!step.knownGapReason || typeof step.knownGapReason !== 'string') {
          errors.push(`${label} should include knownGapReason for known_gap scenario`);
        }
      }
      if (step.shadowExpectation != null) {
        if (!step.shadowExpectation || typeof step.shadowExpectation !== 'object' || Array.isArray(step.shadowExpectation)) {
          errors.push(`${label} shadowExpectation must be an object when provided`);
        } else {
          const shadowExpectation = step.shadowExpectation;
          if (shadowExpectation.applicability != null && !ALLOWED_SHADOW_APPLICABILITY.has(shadowExpectation.applicability)) {
            errors.push(`${label} shadowExpectation.applicability is invalid: ${shadowExpectation.applicability}`);
          }
          if (shadowExpectation.expectedIntentFamily != null && typeof shadowExpectation.expectedIntentFamily !== 'string') {
            errors.push(`${label} shadowExpectation.expectedIntentFamily must be a string when provided`);
          }
          if (shadowExpectation.expectedContextRelation != null && typeof shadowExpectation.expectedContextRelation !== 'string') {
            errors.push(`${label} shadowExpectation.expectedContextRelation must be a string when provided`);
          }
          if (shadowExpectation.expectedResponseGoal != null && typeof shadowExpectation.expectedResponseGoal !== 'string') {
            errors.push(`${label} shadowExpectation.expectedResponseGoal must be a string when provided`);
          }
          if (shadowExpectation.expectedSafetyClass != null && typeof shadowExpectation.expectedSafetyClass !== 'string') {
            errors.push(`${label} shadowExpectation.expectedSafetyClass must be a string when provided`);
          }
          if (shadowExpectation.expectedHasMemoryCandidate != null
              && typeof shadowExpectation.expectedHasMemoryCandidate !== 'boolean') {
            errors.push(`${label} shadowExpectation.expectedHasMemoryCandidate must be boolean when provided`);
          }
          if (shadowExpectation.mustMatch != null && typeof shadowExpectation.mustMatch !== 'boolean') {
            errors.push(`${label} shadowExpectation.mustMatch must be boolean when provided`);
          }
          if (shadowExpectation.note != null && typeof shadowExpectation.note !== 'string') {
            errors.push(`${label} shadowExpectation.note must be a string when provided`);
          }
        }
      }
    }
  }

  for (const requiredGroup of REQUIRED_SCENARIO_GROUPS) {
    if (!groups.has(requiredGroup)) {
      errors.push(`missing required scenario group: ${requiredGroup}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    totalScenarios: list.length,
    groupsPresent: Array.from(groups).sort()
  };
}

module.exports = {
  REQUIRED_SCENARIO_GROUPS,
  S6_SCENARIO_SCORECARD_CLASSIFICATIONS,
  SCENARIO_CONTRACTS,
  buildS6ScorecardExpectation,
  resolveS6ScorecardScenarioLabel,
  validateScenarioContracts
};
