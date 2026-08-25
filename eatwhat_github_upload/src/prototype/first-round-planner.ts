import {
  buildRepresentativeAnswers,
  evaluateQuestionCounterfactually,
  type CounterfactualCandidate,
  type DimensionQualifier,
  type RankingPipeline,
  type RepresentativeAnswer,
} from "./counterfactual-question-value.ts";
import {
  knownDimensions,
  type FirstRoundDecisionOption,
  type FirstRoundDecisionQuestion,
} from "./first-round.ts";
import {
  contextValue,
  type ContextDimension,
  type UserContext,
} from "./user-context.ts";

/**
 * First Round Planner — one deterministic, supply-aware decision question.
 *
 * It evaluates the same controlled dimensions and representative answers used by
 * Counterfactual Question Value. The UI receives the highest-value question with
 * real option partitions, or null when the ranking is already stable enough.
 */

export const FIRST_ROUND_DIMENSIONS: ContextDimension[] = [
  "cuisine_preference",
  "meal_goal",
  "budget",
  "distance_tolerance",
  "party_size",
  "scene",
  "novelty_preference",
];

export const FIRST_ROUND_VALUE_THRESHOLD = 0.14;
const FIRST_ROUND_INTERACTION_COST = 0.1;

export type FirstRoundSkipReason =
  | "already_known"
  | "user_deferred"
  | "conflict_with_known_intent"
  | "sufficient_context_to_rank"
  | "insufficient_supply_evidence"
  | "low_ranking_impact"
  | "low_partition_value";

export type FirstRoundDimensionEvaluation = {
  dimension: ContextDimension;
  expected_impact: number;
  candidate_partition: number;
  candidate_reduction: number;
  interaction_cost: number;
  question_value: number;
  qualified: boolean;
  reason: string;
  question: string | null;
  options: FirstRoundDecisionOption[];
};

export type FirstRoundPlan = {
  question: FirstRoundDecisionQuestion | null;
  candidate_count: number;
  evaluations: FirstRoundDimensionEvaluation[];
  skipped: Array<{
    dimension: ContextDimension;
    reason: FirstRoundSkipReason | string;
  }>;
  known_dimensions: ContextDimension[];
  ranking_runs: number;
};

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function candidateReduction(
  scenarios: Array<{ is_anchor: boolean; candidate_count: number }>,
  poolSize: number,
): number {
  if (poolSize <= 0) return 0;
  const specific = scenarios.filter((scenario) =>
    !scenario.is_anchor
    && scenario.candidate_count > 0
    && scenario.candidate_count < poolSize);
  if (!specific.length) return 0;
  return Math.max(...specific.map((scenario) =>
    (poolSize - scenario.candidate_count) / poolSize));
}

function questionText(
  dimension: ContextDimension,
  context: UserContext,
): string {
  if (dimension === "cuisine_preference") {
    return "这顿更想往哪个方向吃？";
  }
  if (dimension === "distance_tolerance") {
    if (contextValue(context, "energy") === "exhausted") {
      return "今天挺累，更想就在附近解决吗？";
    }
    if (contextValue(context, "scene") === "date") {
      return "约会的话，远一点换更合适的店能接受吗？";
    }
    return "更想离得近一点，还是多看看几家？";
  }
  if (dimension === "meal_goal") {
    if (contextValue(context, "energy") === "exhausted") {
      return "今晚更想省点事，还是吃顿舒服的？";
    }
    if (contextValue(context, "scene") === "date") {
      return "今晚更想随意一点，还是有点仪式感？";
    }
    return "这顿更想省点事，还是认真吃好一点？";
  }
  if (dimension === "budget") return "这顿更想轻松一点，还是预算放宽多看看？";
  if (dimension === "party_size") return "这顿大概是自己吃，还是和人一起？";
  if (dimension === "scene") return "这顿更接近哪种场景？";
  if (dimension === "novelty_preference") return "这顿想稳一点，还是试点新的？";
  return "现在最值得确认的是这一点：";
}

function optionLabel(
  dimension: ContextDimension,
  answer: RepresentativeAnswer,
): string {
  if (answer.is_anchor) return "都可以，你直接帮我选";
  if (dimension === "distance_tolerance" && typeof answer.value === "number") {
    if (answer.value <= 500) return "就附近走走";
    if (answer.value <= 1000) return "1km 左右都行";
    if (answer.value <= 1500) return "1.5km 内多看看";
    if (answer.value <= 2000) return "2km 内多看看";
    return "远一点也可以";
  }
  return answer.label;
}

function optionsFor(
  dimension: ContextDimension,
  answers: RepresentativeAnswer[],
  scenarios: Array<{
    answer_label: string;
    is_anchor: boolean;
    candidate_count: number;
    top1_changed: boolean;
    top3_jaccard: number;
    rank_movement: number;
  }>,
  candidates: readonly CounterfactualCandidate[],
): FirstRoundDecisionOption[] {
  const poolSize = candidates.length;
  const effectiveAnswers = answers.filter((answer) => {
    if (answer.is_anchor) return true;
    const scenario = scenarios.find((item) =>
      !item.is_anchor && item.answer_label === answer.label);
    if (!scenario || scenario.candidate_count <= 0) return false;
    const changesCandidateSet = scenario.candidate_count < poolSize;
    const changesRanking = scenario.top1_changed
      || scenario.top3_jaccard <= 0.8
      || scenario.rank_movement >= 0.12;
    return changesCandidateSet || changesRanking;
  });
  return effectiveAnswers.map((answer) => {
    const scenario = scenarios.find((item) =>
      item.is_anchor === answer.is_anchor
      && item.answer_label === answer.label);
    const count = dimension === "cuisine_preference" && answer.matches
      ? candidates.filter(answer.matches).length
      : scenario?.candidate_count ?? poolSize;
    return {
      id: answer.is_anchor
        ? "any"
        : typeof answer.value === "object"
          ? JSON.stringify(answer.value)
          : String(answer.value),
      label: optionLabel(dimension, answer),
      value: answer.value,
      is_any: answer.is_anchor,
      candidate_count: count,
      candidate_share: round(count / Math.max(poolSize, 1)),
    };
  });
}

export function planFirstRound(args: {
  context: UserContext;
  candidates: readonly CounterfactualCandidate[];
  rankingPipeline: RankingPipeline;
  qualify: (dimension: ContextDimension) => DimensionQualifier;
  deferred?: ReadonlySet<ContextDimension>;
  now?: string;
}): FirstRoundPlan {
  const now = args.now ?? new Date().toISOString();
  const deferred = args.deferred ?? new Set<ContextDimension>();
  const known = new Set(knownDimensions(args.context));
  const baseline = args.rankingPipeline(args.context);
  const evaluations: FirstRoundDimensionEvaluation[] = [];
  const skipped: FirstRoundPlan["skipped"] = [];
  let rankingRuns = 1;

  for (const dimension of FIRST_ROUND_DIMENSIONS) {
    if (known.has(dimension)) {
      skipped.push({ dimension, reason: "already_known" });
      continue;
    }
    if (deferred.has(dimension)) {
      skipped.push({ dimension, reason: "user_deferred" });
      continue;
    }
    const qualifier = args.qualify(dimension);
    if (qualifier.disqualified) {
      skipped.push({
        dimension,
        reason: qualifier.reason === "sufficient_context_to_rank"
          ? "sufficient_context_to_rank"
          : "conflict_with_known_intent",
      });
      continue;
    }

    const representativeAnswers = buildRepresentativeAnswers(
      dimension,
      args.context,
      args.candidates,
    );
    if (representativeAnswers.filter((answer) => !answer.is_anchor).length < 2) {
      skipped.push({ dimension, reason: "insufficient_supply_evidence" });
      continue;
    }

    const result = evaluateQuestionCounterfactually({
      dimension,
      context: args.context,
      candidates: args.candidates,
      baseline,
      rankingPipeline: args.rankingPipeline,
      qualifier,
      interaction_cost: FIRST_ROUND_INTERACTION_COST,
      now,
    });
    rankingRuns += result.ranking_runs;
    if (!result.evaluation) {
      skipped.push({
        dimension,
        reason: result.skip_reason ?? "insufficient_supply_evidence",
      });
      continue;
    }

    const impact = result.evaluation.expected_ranking_impact;
    const partition = result.evaluation.answer_partition_quality;
    const reduction = candidateReduction(
      result.evaluation.answer_scenarios,
      args.candidates.length,
    );
    const value = round(
      0.55 * impact
      + 0.30 * partition
      + 0.15 * reduction
      - FIRST_ROUND_INTERACTION_COST,
    );
    const options = optionsFor(
      dimension,
      representativeAnswers,
      result.evaluation.answer_scenarios,
      args.candidates,
    );
    const effectiveOptionCount = options.filter((option) => !option.is_any).length;
    const reason = effectiveOptionCount < 2
      ? "insufficient_supply_evidence"
      : impact < 0.12
        ? "low_ranking_impact"
        : partition < 0.1
          ? "low_partition_value"
          : value < FIRST_ROUND_VALUE_THRESHOLD
            ? "low_ranking_impact"
            : "high_first_round_value";
    const qualified = reason === "high_first_round_value";
    evaluations.push({
      dimension,
      expected_impact: round(impact),
      candidate_partition: round(partition),
      candidate_reduction: round(reduction),
      interaction_cost: FIRST_ROUND_INTERACTION_COST,
      question_value: value,
      qualified,
      reason,
      question: questionText(dimension, args.context),
      options,
    });
    if (!qualified) {
      skipped.push({ dimension, reason });
    }
  }

  evaluations.sort((left, right) =>
    right.question_value - left.question_value
    || right.expected_impact - left.expected_impact);
  const selected = evaluations.find((evaluation) => evaluation.qualified);
  const question: FirstRoundDecisionQuestion | null = selected
    ? {
      dimension: selected.dimension,
      question: selected.question as string,
      reason: selected.reason,
      options: selected.options,
      expected_impact: selected.expected_impact,
      candidate_partition: selected.candidate_partition,
      question_value: selected.question_value,
    }
    : null;

  return {
    question,
    candidate_count: args.candidates.length,
    evaluations,
    skipped,
    known_dimensions: [...known],
    ranking_runs: rankingRuns,
  };
}

export function prefilledDimensions(context: UserContext): ContextDimension[] {
  return FIRST_ROUND_DIMENSIONS.filter((dimension) =>
    contextValue(context, dimension) !== null);
}

const STRONG_INTENT_DIMENSIONS: ContextDimension[] = [
  "cuisine_preference",
  "dish_preference",
];
const OCCASION_LIKE_DIMENSIONS = new Set<ContextDimension>([
  "meal_occasion",
  "meal_goal",
  "meal_timing_intent",
]);
const EXECUTABLE_DIMENSIONS: ContextDimension[] = [
  "cuisine_preference",
  "dish_preference",
  "budget",
  "distance_tolerance",
];

export function firstRoundQualify(
  dimension: ContextDimension,
  context: UserContext,
): DimensionQualifier {
  const hasStrongIntent = STRONG_INTENT_DIMENSIONS.some((candidate) =>
    contextValue(context, candidate) !== null);
  const executableKnown = EXECUTABLE_DIMENSIONS.filter((candidate) =>
    contextValue(context, candidate) !== null).length;
  const sufficient = executableKnown >= 3;
  const conflict = hasStrongIntent && OCCASION_LIKE_DIMENSIONS.has(dimension);
  return {
    semantic_compatibility: conflict || sufficient ? 0 : 1,
    redundancy: 0,
    conflict_risk: conflict ? 1 : 0,
    disqualified: conflict || sufficient,
    reason: sufficient
      ? "sufficient_context_to_rank"
      : conflict
        ? "conflicts_with_known_cuisine_intent"
        : "qualified",
  };
}
