import {
  applyContextPatch,
  contextValue,
  type ContextDimension,
  type ContextPatch,
  type ContextValueMap,
  type UserContext,
} from "./user-context.ts";
import type { IntentSignal, IntentUnderstanding } from "./free-text.ts";

/**
 * First Round is one decision card, not a fixed questionnaire. The planner owns
 * the dimension/question/options; this module only applies the selected option
 * to the canonical UserContext and preserves explicit-any semantics.
 */

export type FirstRoundDecisionOption = {
  id: string;
  label: string;
  value: unknown | null;
  is_any: boolean;
  candidate_count: number;
  candidate_share: number;
};

export type FirstRoundDecisionQuestion = {
  dimension: ContextDimension;
  question: string;
  reason: string;
  options: FirstRoundDecisionOption[];
  expected_impact: number;
  candidate_partition: number;
  question_value: number;
};

export type FirstRoundResult = {
  context: UserContext;
  explicit_any: ContextDimension[];
  soft_from_first_round: ContextDimension[];
  known_before: ContextDimension[];
  selected: Array<{
    dimension: ContextDimension;
    option: string;
  }>;
};

function optionById(
  question: FirstRoundDecisionQuestion,
  optionId: string,
): FirstRoundDecisionOption | undefined {
  return question.options.find((option) => option.id === optionId);
}

export function applyFirstRoundSelection(args: {
  base: UserContext;
  question: FirstRoundDecisionQuestion;
  optionId: string;
  hardDimensions?: ReadonlySet<ContextDimension>;
  now?: string;
}): FirstRoundResult {
  const now = args.now ?? new Date().toISOString();
  const knownBefore = knownDimensions(args.base);
  const option = optionById(args.question, args.optionId);
  if (!option) {
    return {
      context: args.base,
      explicit_any: [],
      soft_from_first_round: [],
      known_before: knownBefore,
      selected: [],
    };
  }

  if (option.is_any || option.value === null) {
    return {
      context: args.base,
      explicit_any: contextValue(args.base, args.question.dimension) === null
        ? [args.question.dimension]
        : [],
      soft_from_first_round: [],
      known_before: knownBefore,
      selected: [{ dimension: args.question.dimension, option: option.id }],
    };
  }

  if (args.hardDimensions?.has(args.question.dimension)) {
    return {
      context: args.base,
      explicit_any: [],
      soft_from_first_round: [],
      known_before: knownBefore,
      selected: [{ dimension: args.question.dimension, option: option.id }],
    };
  }

  const context = applyContextPatch(args.base, {
    dimension: args.question.dimension,
    value: option.value as ContextValueMap[typeof args.question.dimension],
    source: "system",
    confidence: 0.7,
    updated_at: now,
  } as ContextPatch);

  return {
    context,
    explicit_any: [],
    soft_from_first_round: [args.question.dimension],
    known_before: knownBefore,
    selected: [{ dimension: args.question.dimension, option: option.id }],
  };
}

export function knownDimensions(context: UserContext): ContextDimension[] {
  return (Object.keys(context.fields) as ContextDimension[]).filter(
    (dimension) => dimension !== "decision_intent"
      && contextValue(context, dimension) !== null,
  );
}

/**
 * First-round answers remain soft. Declaring the selected dimension in
 * IntentUnderstanding prevents filterRestaurantsByIntent from auto-promoting
 * the system-filled Context value to a hard constraint.
 */
export function mergeFirstRoundIntoUnderstanding(
  base: IntentUnderstanding,
  softDimensions: ContextDimension[],
  context: UserContext,
): IntentUnderstanding {
  const declared = new Set<ContextDimension>(
    [...base.hard_constraints, ...base.soft_preferences, ...base.context, ...base.negative_preferences]
      .flatMap((signal) => signal.dimension === "unsupported_preference"
        ? []
        : [signal.dimension]),
  );
  const added: IntentSignal[] = [];
  for (const dimension of softDimensions) {
    if (declared.has(dimension)) continue;
    const value = contextValue(context, dimension);
    if (value === null) continue;
    added.push({
      dimension,
      value,
      confidence: 0.7,
      evidence: "first_round_dynamic_decision",
    });
  }
  if (!added.length) return base;
  const soft = [...base.soft_preferences, ...added];
  const dimensions = [
    ...base.hard_constraints,
    ...soft,
    ...base.context,
    ...base.negative_preferences,
  ];
  const known = dimensions.flatMap((signal) =>
    signal.dimension === "unsupported_preference" ? [] : [signal.dimension]);
  return {
    ...base,
    soft_preferences: soft,
    dimensions,
    known_dimensions: [...new Set(known)],
  };
}
