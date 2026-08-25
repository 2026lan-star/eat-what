import {
  applyContextPatch,
  CONTEXT_ENUMS,
  CUISINE_VALUE_ENUMS,
  contextValue,
  type BudgetValue,
  type ContextDimension,
  type ContextPatch,
  type UserContext,
} from "./user-context.ts";
import { supplyCuisineLabel } from "../restaurant-supply-summary.ts";

/**
 * Counterfactual Ranking V2 — decide whether a question is worth asking by
 * SIMULATING each representative answer through the REAL ranking pipeline and
 * measuring how much the Top ranking actually moves.
 *
 * The V1 module (question-ask-worthiness.ts) still runs first as a cheap
 * qualifier: it vetoes redundant / semantically-incompatible / conflicting
 * questions using human-readable intent rules. What it must NOT do anymore is
 * decide "how important is this dimension" from hand-tuned constants
 * (budget = 0.6, party_size = 0.3, …). That job moves here:
 *
 *     Missing Information  ≠  Worth Asking
 *     Information Changes Decision  →  Worth Asking
 *
 * This module is pure and imports NO React and NO ranking code. The caller
 * injects `rankingPipeline: (context) => orderedRestaurantIds` — a closure that
 * runs the exact same `buildCandidatePipeline` + `rankV2` used to produce the
 * live recommendation, over a FIXED restaurant pool and FIXED prior answers,
 * varying only the counterfactual UserContext. So `expected_ranking_impact`
 * comes from real filter + real ranking, never a mock.
 *
 * Isolation guarantee: every simulated answer is applied with the immutable
 * `applyContextPatch` (spread-clone). The real UserContext is never mutated.
 */

// A minimal candidate view — enough to generate representative answers and count
// supply forks. The full restaurant objects live inside the injected pipeline.
export type CounterfactualCandidate = {
  id: string;
  cost: number | null;
  distance: number | null;
  specific_category: string;
  cuisine_group: string;
};

// Runs the REAL filter + ranking for a hypothetical context and returns the
// ordered restaurant ids (best first, full list — not truncated).
export type RankingPipeline = (context: UserContext) => string[];

// V1 qualifier result for one dimension (from question-ask-worthiness.ts).
export type DimensionQualifier = {
  semantic_compatibility: number;
  redundancy: number;
  conflict_risk: number;
  disqualified: boolean;
  reason: string;
};

export type AnswerScenario = {
  answer_label: string;
  is_anchor: boolean;
  candidate_count: number;
  top3: string[];
  top1_changed: boolean;
  top3_jaccard: number;
  top5_jaccard: number;
  rank_movement: number;
};

export type CounterfactualQuestionEvaluation = {
  dimension: ContextDimension;
  qualified: true;
  semantic_compatibility: number;
  redundancy: number;
  conflict_risk: number;
  baseline_top3: string[];
  answer_scenarios: AnswerScenario[];
  expected_ranking_impact: number;
  answer_partition_quality: number;
  interaction_cost: number;
  question_value: number;
  worth_asking: boolean;
  reason: string;
};

export type RejectedQuestion = {
  dimension: ContextDimension;
  reason: string;
  semantic_compatibility: number;
  redundancy: number;
  conflict_risk: number;
};

export type CounterfactualPlan = {
  action: "ASK" | "RANK";
  selected_dimension: ContextDimension | null;
  reason: string;
  baseline_top3: string[];
  ranking_runs: number;
  evaluations: CounterfactualQuestionEvaluation[];
  rejected: RejectedQuestion[];
};

// A question must clear this counterfactual value to be worth a user's tap.
export const QUESTION_VALUE_THRESHOLD = 0.12;
// Only the top few qualified dimensions get the (more expensive) counterfactual
// evaluation — see the perf notes in §16 of the design.
export const MAX_EVALUATED_DIMENSIONS = 3;
// At most four meaningful answers plus the "都可以" anchor.
export const MAX_ANSWERS_PER_QUESTION = 5;
// Distance caps (metres) we may offer, matched to the real distance vocabulary.
const DISTANCE_CAP_CANDIDATES = [300, 500, 800, 1000, 1500, 2000, 3000] as const;
// Cumulative budget ceilings the REAL ranking/filter understands (budgetMatches).
const BUDGET_CEILINGS: Array<{ value: BudgetValue; cap: number; label: string }> = [
  { value: "lte_30", cap: 30, label: "¥30以内" },
  { value: "lte_100", cap: 100, label: "¥100以内" },
  { value: "lte_200", cap: 200, label: "¥200以内" },
];

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}

function jaccard(left: string[], right: string[]): number {
  if (!left.length && !right.length) return 1;
  const a = new Set(left);
  const b = new Set(right);
  let intersection = 0;
  for (const id of a) if (b.has(id)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

function rankMovement(baseline: string[], counterfactual: string[], k: number): number {
  const baseTop = baseline.slice(0, k);
  const cfIndex = new Map(counterfactual.slice(0, k).map((id, index) => [id, index]));
  const moves: number[] = [];
  baseTop.forEach((id, index) => {
    const to = cfIndex.get(id);
    if (to !== undefined) moves.push(Math.abs(index - to));
  });
  if (!moves.length) return 0;
  const mean = moves.reduce((sum, value) => sum + value, 0) / moves.length;
  return k > 1 ? mean / (k - 1) : 0;
}

/** Shannon evenness of a distribution, normalised to 0..1 (>=2 non-empty buckets). */
function normalizedEntropy(counts: number[]): number {
  const positive = counts.filter((count) => count > 0);
  const total = positive.reduce((sum, count) => sum + count, 0);
  if (total <= 0 || positive.length < 2) return 0;
  const entropy = positive.reduce((sum, count) => {
    const p = count / total;
    return sum - p * Math.log2(p);
  }, 0);
  return entropy / Math.log2(positive.length);
}

export type RepresentativeAnswer = {
  label: string;
  is_anchor: boolean;
  value: unknown | null;
  // Filtering dimensions attach a predicate so we can measure the real supply fork.
  matches?: (candidate: CounterfactualCandidate) => boolean;
};

const ANCHOR: RepresentativeAnswer = { label: "都可以", is_anchor: true, value: null };

function enumLabel(value: string): string {
  const LABELS: Record<string, string> = {
    quick: "快点解决", comfort: "吃舒服点", satisfying: "吃得满足", relax: "放松一下",
    explore: "试点新的", occasion: "认真吃点好的", work_meal: "工作餐", casual: "普通吃顿饭",
    date: "约会", friends_gathering: "朋友聚餐", business_meal: "商务用餐", solo: "一个人",
    two_people: "两个人", group: "一群人", snack: "垫一口", normal: "正常", starving: "非常饿",
    exhausted: "很累", energetic: "有精神", low: "低", high: "高", happy: "开心",
    treat_myself: "犒劳自己", familiar: "吃熟悉的", balanced: "都行", breakfast: "早餐",
    brunch: "早午餐", lunch: "午饭", afternoon_tea: "下午茶", dinner: "晚饭", late_night: "夜宵",
  };
  return LABELS[value] ?? value;
}

/**
 * Representative answers for a dimension, generated from the REAL candidate
 * distribution — never a hardcoded 50/100/150. Filtering dimensions (budget /
 * distance / cuisine sub-category) only offer answers that actually split the
 * current pool; weighting dimensions (meal_goal / scene / …) offer spread enum
 * values. Every answer is expressed in a value the real pipeline understands.
 */
export function buildRepresentativeAnswers(
  dimension: ContextDimension,
  context: UserContext,
  candidates: readonly CounterfactualCandidate[],
): RepresentativeAnswer[] {
  if (dimension === "budget") {
    const costs = candidates.map((c) => c.cost).filter((c): c is number => c !== null);
    if (costs.length < 4) return [];
    const total = costs.length;
    const seenCounts = new Set<number>();
    const specific: RepresentativeAnswer[] = [];
    for (const ceiling of BUDGET_CEILINGS) {
      const kept = costs.filter((cost) => cost <= ceiling.cap).length;
      // Skip ceilings that keep everyone or no one, and de-dupe ceilings that
      // retain the exact same set (no candidates sit between them).
      if (kept <= 0 || kept >= total || seenCounts.has(kept)) continue;
      seenCounts.add(kept);
      specific.push({
        label: ceiling.label,
        is_anchor: false,
        value: ceiling.value,
        matches: (candidate) => candidate.cost !== null && candidate.cost <= ceiling.cap,
      });
    }
    return specific.length ? [...specific, ANCHOR] : [];
  }

  if (dimension === "distance_tolerance") {
    const distances = candidates.map((c) => c.distance).filter((d): d is number => d !== null);
    if (distances.length < 4) return [];
    const sorted = [...distances].sort((a, b) => a - b);
    const total = sorted.length;
    // Anchor the offered caps around the real near/middle/far spread.
    const targets = [quantile(sorted, 0.35), quantile(sorted, 0.65), quantile(sorted, 0.85)];
    const chosenCaps = new Set<number>();
    for (const target of targets) {
      let best: number | null = null;
      let bestGap = Infinity;
      for (const cap of DISTANCE_CAP_CANDIDATES) {
        const gap = Math.abs(cap - target);
        if (gap < bestGap) { bestGap = gap; best = cap; }
      }
      if (best !== null) chosenCaps.add(best);
    }
    const seenCounts = new Set<number>();
    const specific: RepresentativeAnswer[] = [];
    for (const cap of [...chosenCaps].sort((a, b) => a - b)) {
      const kept = sorted.filter((distance) => distance <= cap).length;
      if (kept <= 0 || kept >= total || seenCounts.has(kept)) continue;
      seenCounts.add(kept);
      specific.push({
        label: cap < 1000 ? `${cap}m内` : `${cap / 1000}km内`,
        is_anchor: false,
        value: cap,
        matches: (candidate) => candidate.distance !== null && candidate.distance <= cap,
      });
    }
    return specific.length ? [...specific, ANCHOR] : [];
  }

  if (dimension === "cuisine_preference") {
    // Only offer finer sub-categories the current candidates ACTUALLY have (and
    // that are valid enum members). If the data has no such granularity, no
    // pretend answers — return nothing so the question is not asked.
    const validCategories = new Set(CUISINE_VALUE_ENUMS.specific_category);
    const counts = new Map<string, number>();
    for (const candidate of candidates) {
      if (!validCategories.has(candidate.specific_category)) continue;
      counts.set(candidate.specific_category, (counts.get(candidate.specific_category) ?? 0) + 1);
    }
    const ranked = [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_ANSWERS_PER_QUESTION - 1);
    if (ranked.length < 2) return [];
    const specific = ranked.map(([category]) => ({
      label: supplyCuisineLabel(category),
      is_anchor: false,
      value: { level: "specific_category" as const, values: [category] },
      matches: (candidate: CounterfactualCandidate) => candidate.specific_category === category,
    }));
    return [...specific, ANCHOR];
  }

  if (dimension === "meal_goal") {
    const energy = contextValue(context, "energy");
    const scene = contextValue(context, "scene");
    const values = energy === "exhausted"
      ? ["quick", "comfort"]
      : scene === "date"
        ? ["relax", "occasion"]
        : ["quick", "comfort", "satisfying", "occasion"];
    return [
      ...values.map((value) => ({
        label: enumLabel(value),
        is_anchor: false,
        value,
      })),
      ANCHOR,
    ];
  }

  if (dimension === "scene") {
    const values = ["casual", "date", "friends_gathering", "business_meal"];
    return [
      ...values.map((value) => ({
        label: enumLabel(value),
        is_anchor: false,
        value,
      })),
      ANCHOR,
    ];
  }

  // Enum / weighting dimensions: spread values so different answers have the best
  // chance of producing genuinely different rankings. No candidate-level fork,
  // so partition quality comes from OUTCOME divergence (measured downstream).
  if (dimension in CONTEXT_ENUMS && dimension !== "decision_intent") {
    const values = [...CONTEXT_ENUMS[dimension as keyof typeof CONTEXT_ENUMS]]
      .filter((value) => contextValue(context, dimension) !== value);
    const picked = values.length <= MAX_ANSWERS_PER_QUESTION - 1
      ? values
      : [values[0], values[Math.floor(values.length / 2)], values[values.length - 1]];
    if (picked.length < 2) return [];
    const specific = picked.map((value) => ({
      label: enumLabel(value),
      is_anchor: false,
      value,
    }));
    return [...specific, ANCHOR];
  }

  return [];
}

function applyAnswer(
  context: UserContext,
  dimension: ContextDimension,
  value: unknown,
  now: string,
): UserContext | null {
  try {
    return applyContextPatch(context, {
      dimension,
      value,
      source: "explicit",
      confidence: 1,
      updated_at: now,
    } as ContextPatch);
  } catch {
    // Invalid representative answer for the real context — skip it rather than
    // crash (§20: never let a bad simulation take the Agent down).
    return null;
  }
}

/**
 * Simulate every representative answer for ONE dimension through the real
 * pipeline and compute how much the Top ranking moves. Returns the evaluation
 * plus how many ranking runs it consumed (the baseline is computed by the
 * caller and shared, so only the specific answers cost a run here).
 */
export function evaluateQuestionCounterfactually(args: {
  dimension: ContextDimension;
  context: UserContext;
  candidates: readonly CounterfactualCandidate[];
  baseline: string[];
  rankingPipeline: RankingPipeline;
  qualifier: DimensionQualifier;
  interaction_cost: number;
  now: string;
}): { evaluation: CounterfactualQuestionEvaluation | null; ranking_runs: number; skip_reason: string | null } {
  const answers = buildRepresentativeAnswers(args.dimension, args.context, args.candidates);
  const specific = answers.filter((answer) => !answer.is_anchor);
  if (specific.length < 1) {
    return { evaluation: null, ranking_runs: 0, skip_reason: "answers_do_not_partition" };
  }

  const baseline = args.baseline;
  const scenarios: AnswerScenario[] = [];
  const specificTopK: string[][] = [];
  let rankingRuns = 0;

  // The anchor ("都可以") adds no constraint, so it equals the baseline by
  // construction — synthesise it instead of spending a ranking run.
  scenarios.push({
    answer_label: ANCHOR.label,
    is_anchor: true,
    candidate_count: baseline.length,
    top3: baseline.slice(0, 3),
    top1_changed: false,
    top3_jaccard: 1,
    top5_jaccard: 1,
    rank_movement: 0,
  });

  for (const answer of specific) {
    const simulated = applyAnswer(args.context, args.dimension, answer.value, args.now);
    if (!simulated) continue;
    const cf = args.rankingPipeline(simulated);
    rankingRuns += 1;
    specificTopK.push(cf.slice(0, 5));
    scenarios.push({
      answer_label: answer.label,
      is_anchor: false,
      // The real post-answer pipeline count, including unknown price/distance
      // candidates preserved by production filters.
      candidate_count: cf.length,
      top3: cf.slice(0, 3),
      top1_changed: (baseline[0] ?? null) !== (cf[0] ?? null),
      top3_jaccard: round(jaccard(baseline.slice(0, 3), cf.slice(0, 3))),
      top5_jaccard: round(jaccard(baseline.slice(0, 5), cf.slice(0, 5))),
      rank_movement: round(rankMovement(baseline, cf, 5)),
    });
  }

  const evaluated = scenarios.filter((scenario) => !scenario.is_anchor);
  if (!evaluated.length) {
    return { evaluation: null, ranking_runs: rankingRuns, skip_reason: "answers_do_not_partition" };
  }

  // expected_ranking_impact — entirely from the counterfactual ranking movement.
  const top1ChangeRate = evaluated.filter((s) => s.top1_changed).length / evaluated.length;
  const avgTop3Jaccard = evaluated.reduce((sum, s) => sum + s.top3_jaccard, 0) / evaluated.length;
  const avgMovement = evaluated.reduce((sum, s) => sum + s.rank_movement, 0) / evaluated.length;
  const expected_ranking_impact = Math.max(0, Math.min(1,
    0.45 * top1ChangeRate + 0.35 * (1 - avgTop3Jaccard) + 0.20 * avgMovement));

  // answer_partition_quality — do the answers lead to DIFFERENT outcomes at all?
  // Supply fork (disjoint candidate buckets) OR outcome divergence (pairwise
  // Top-5 difference among the specific answers). Both from real data.
  const supplyPartition = (() => {
    const bucketSizes = specific.map(() => 0);
    let leftover = 0;
    for (const candidate of args.candidates) {
      const index = specific.findIndex((answer) => answer.matches?.(candidate));
      if (index >= 0) bucketSizes[index] += 1; else leftover += 1;
    }
    return normalizedEntropy([...bucketSizes, leftover]);
  })();
  const outcomePartition = (() => {
    if (specificTopK.length < 2) return 0;
    let sum = 0;
    let pairs = 0;
    for (let i = 0; i < specificTopK.length; i += 1) {
      for (let j = i + 1; j < specificTopK.length; j += 1) {
        sum += 1 - jaccard(specificTopK[i], specificTopK[j]);
        pairs += 1;
      }
    }
    return pairs ? sum / pairs : 0;
  })();
  const answer_partition_quality = Math.max(supplyPartition, outcomePartition);

  const question_value = expected_ranking_impact
    * answer_partition_quality
    * args.qualifier.semantic_compatibility
    - args.interaction_cost
    - args.qualifier.redundancy
    - args.qualifier.conflict_risk;

  let reason: string;
  if (expected_ranking_impact < 0.12) reason = "low_ranking_impact";
  else if (answer_partition_quality < 0.1) reason = "answers_do_not_partition";
  else if (question_value < QUESTION_VALUE_THRESHOLD) reason = "below_value_threshold";
  else reason = "counterfactual_high_value";

  return {
    evaluation: {
      dimension: args.dimension,
      qualified: true,
      semantic_compatibility: round(args.qualifier.semantic_compatibility),
      redundancy: round(args.qualifier.redundancy),
      conflict_risk: round(args.qualifier.conflict_risk),
      baseline_top3: baseline.slice(0, 3),
      answer_scenarios: scenarios,
      expected_ranking_impact: round(expected_ranking_impact),
      answer_partition_quality: round(answer_partition_quality),
      interaction_cost: round(args.interaction_cost),
      question_value: round(question_value),
      worth_asking: question_value >= QUESTION_VALUE_THRESHOLD,
      reason,
    },
    ranking_runs: rankingRuns,
    skip_reason: null,
  };
}

/**
 * Plan the next question by counterfactual value.
 *
 *   1. Cheap V1 qualifier vetoes redundant / incompatible / conflicting dims.
 *   2. Rank the survivors by V1 semantic priority, evaluate only the top few
 *      through the REAL ranking pipeline (perf control, §16).
 *   3. ASK the highest-value question if it clears the threshold, else RANK.
 *      "question_budget" caps how many we MAY ask — it never forces a question.
 */
export function planQuestionByCounterfactual(args: {
  dimensions: ContextDimension[];
  context: UserContext;
  candidates: readonly CounterfactualCandidate[];
  rankingPipeline: RankingPipeline;
  qualify: (dimension: ContextDimension) => DimensionQualifier & { priority: number };
  prior_question_count: number;
  now?: string;
}): CounterfactualPlan {
  const now = args.now ?? new Date().toISOString();
  const rejected: RejectedQuestion[] = [];
  const qualified: Array<{ dimension: ContextDimension; qualifier: DimensionQualifier; priority: number }> = [];

  for (const dimension of args.dimensions) {
    const result = args.qualify(dimension);
    if (result.disqualified) {
      rejected.push({
        dimension,
        reason: result.reason,
        semantic_compatibility: round(result.semantic_compatibility),
        redundancy: round(result.redundancy),
        conflict_risk: round(result.conflict_risk),
      });
      continue;
    }
    qualified.push({ dimension, qualifier: result, priority: result.priority });
  }

  // Baseline ranking from the REAL pipeline over the current (unpatched) context.
  const baseline = args.rankingPipeline(args.context);
  let rankingRuns = 1;
  const baselineTop3 = baseline.slice(0, 3);

  // Interaction cost escalates with how many questions the user already answered
  // (§13): the 3rd question must earn more ranking impact than the 1st.
  const interactionCost = 0.06 + 0.05 * Math.max(0, args.prior_question_count);

  const toEvaluate = qualified
    .sort((a, b) => b.priority - a.priority)
    .slice(0, MAX_EVALUATED_DIMENSIONS);

  const evaluations: CounterfactualQuestionEvaluation[] = [];
  for (const { dimension, qualifier } of toEvaluate) {
    const { evaluation, ranking_runs, skip_reason } = evaluateQuestionCounterfactually({
      dimension,
      context: args.context,
      candidates: args.candidates,
      baseline,
      rankingPipeline: args.rankingPipeline,
      qualifier,
      interaction_cost: interactionCost,
      now,
    });
    rankingRuns += ranking_runs;
    if (evaluation) evaluations.push(evaluation);
    else {
      rejected.push({
        dimension,
        reason: skip_reason ?? "answers_do_not_partition",
        semantic_compatibility: round(qualifier.semantic_compatibility),
        redundancy: round(qualifier.redundancy),
        conflict_risk: round(qualifier.conflict_risk),
      });
    }
  }

  evaluations.sort((a, b) => b.question_value - a.question_value);
  const best = evaluations[0];

  if (best && best.worth_asking) {
    return {
      action: "ASK",
      selected_dimension: best.dimension,
      reason: "counterfactual_high_value",
      baseline_top3: baselineTop3,
      ranking_runs: rankingRuns,
      evaluations,
      rejected,
    };
  }

  return {
    action: "RANK",
    selected_dimension: null,
    reason: evaluations.length ? "all_low_counterfactual_value" : "no_qualified_question",
    baseline_top3: baselineTop3,
    ranking_runs: rankingRuns,
    evaluations,
    rejected,
  };
}
