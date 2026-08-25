import type { AgentState } from "./dining-agent.ts";
import type { ContextDimension } from "./user-context.ts";
import { distanceQuestionIsMaterial } from "./dining-agent.ts";

/**
 * Question Ask-Worthiness — a generic, intent-aware gate that decides whether a
 * candidate question is actually worth showing the user.
 *
 * The old logic asked "which context dimension is still missing?" and asked it.
 * That let it ask "afternoon tea / dinner / snack?" right after the user said
 * "火锅" — a question that (a) conflicts with the strong cuisine intent and
 * (b) cannot re-rank the nearby hotpot candidates.
 *
 * This module scores each dimension purely from the real AgentState — supply
 * distributions, known intent, question history — and never hardcodes a specific
 * cuisine. It answers, for any dimension: is this compatible with what the user
 * already told us, and would different answers actually change the Top ranking?
 */

export type AskWorthiness = {
  dimension: ContextDimension;
  /** 0..1 — does this question fit the user's already-expressed intent? */
  semantic_compatibility: number;
  /** 0..1 — would different answers meaningfully move the Top ranking? */
  expected_ranking_impact: number;
  /** 0..1 — how cleanly do candidates split along this dimension? */
  candidate_partition_quality: number;
  /** 0..1 — is this already known/asked (1 = fully redundant)? */
  redundancy: number;
  /** 0..1 — does this clash with a strong intent (1 = hard clash)? */
  conflict_risk: number;
  /** Final scalar: compatibility × impact × partition − penalties. */
  ask_value: number;
  /** true when ask_value clears the threshold AND no blocking veto applies. */
  worth_asking: boolean;
  /** machine-readable reason, e.g. conflicts_with_known_cuisine_intent. */
  reason: string;
};

// A question must clear this combined value to be worth a user's tap.
export const ASK_VALUE_THRESHOLD = 0.28;

// Dimensions that describe a concrete, committing food choice. Once the user has
// given one of these, "which meal / is this a snack or a real meal" questions are
// almost always incompatible — the choice already implies a real meal intent.
const STRONG_INTENT_DIMENSIONS: ContextDimension[] = [
  "cuisine_preference",
  "dish_preference",
];

// Dimensions whose only job is to pin down "what kind of eating occasion is this".
// A committed cuisine/dish already answers that implicitly.
const OCCASION_LIKE_DIMENSIONS = new Set<ContextDimension>([
  "meal_occasion",
  "meal_goal",
  "meal_timing_intent",
]);

function knownSet(state: AgentState): Set<ContextDimension> {
  return new Set<ContextDimension>([
    ...state.already_known_dimensions,
    ...state.already_asked_dimensions,
  ]);
}

/** Does the user hold a strong, committing food intent already? */
export function hasStrongIntent(state: AgentState): boolean {
  return STRONG_INTENT_DIMENSIONS.some((dimension) =>
    state.already_known_dimensions.includes(dimension));
}

/** Shannon-style evenness of a distribution, normalised to 0..1. */
function partitionQuality(distribution: Record<string, number>): number {
  const counts = Object.entries(distribution)
    .filter(([key]) => key !== "unknown")
    .map(([, count]) => count)
    .filter((count) => count > 0);
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total <= 0 || counts.length < 2) return 0;
  const entropy = counts.reduce((sum, count) => {
    const p = count / total;
    return sum - p * Math.log2(p);
  }, 0);
  // Normalise by log2(buckets) so an even 2-way split and an even 5-way split
  // both approach 1. A lopsided split (one bucket dominates) stays low.
  return entropy / Math.log2(counts.length);
}

/**
 * Per-dimension ranking impact, derived from the real candidate distributions.
 * "Would different answers change which restaurants surface at the top?"
 *
 * Soft Explore dimensions (meal_goal / scene / mood / …) are the core mechanism
 * for forming intent when the user has none, so they carry a solid baseline. The
 * gate's job is to VETO incompatible / redundant / genuinely-dead questions —
 * not to re-litigate every legitimate Explore question.
 */
function rankingImpact(dimension: ContextDimension, state: AgentState): number {
  const summary = state.candidate_summary;
  switch (dimension) {
    case "budget":
      return partitionQuality(summary.price_distribution);
    case "distance_tolerance":
      return distanceQuestionIsMaterial(state) ? 0.7 : 0.05;
    case "cuisine_preference":
      return partitionQuality(summary.cuisine_distribution);
    case "meal_occasion":
      // Only high when the occasion is genuinely unresolved AND the user has no
      // committing intent — otherwise the answer won't re-rank anything.
      return state.meal_context.ambiguous && !hasStrongIntent(state) ? 0.6 : 0.05;
    case "party_size":
      // Party size lightly shifts venue fit but rarely re-ranks nearby supply,
      // so on its own it is not worth interrupting a committed choice for.
      return 0.3;
    default:
      // Soft context (scene/meal_goal/mood/energy/…): a legitimate Explore
      // intent-forming question when the user has not committed to a cuisine.
      return hasStrongIntent(state) ? 0.2 : 0.5;
  }
}

/**
 * Semantic compatibility with the user's already-expressed intent. A committed
 * cuisine/dish makes occasion-style questions incompatible; distance/budget/party
 * stay compatible because they refine the same committed choice.
 */
function semanticCompatibility(dimension: ContextDimension, state: AgentState): number {
  if (!hasStrongIntent(state)) return 1;
  if (OCCASION_LIKE_DIMENSIONS.has(dimension)) return 0.1;
  return 1;
}

function conflictRisk(dimension: ContextDimension, state: AgentState): number {
  // A committing cuisine/dish intent hard-clashes with occasion-style questions
  // ("is this a snack or dinner?" after the user asked for hotpot).
  if (hasStrongIntent(state) && OCCASION_LIKE_DIMENSIONS.has(dimension)) return 1;
  return 0;
}

/**
 * Score one candidate dimension. Pure and deterministic — every input comes from
 * the AgentState, nothing is invented and no cuisine is hardcoded.
 */
export function questionAskWorthiness(
  dimension: ContextDimension,
  state: AgentState,
): AskWorthiness {
  const known = knownSet(state);
  const redundancy = known.has(dimension) ? 1 : 0;
  const semantic_compatibility = semanticCompatibility(dimension, state);
  const expected_ranking_impact = rankingImpact(dimension, state);
  const candidate_partition_quality = dimension === "distance_tolerance"
    ? (distanceQuestionIsMaterial(state) ? 0.6 : 0)
    : dimension === "budget"
      ? partitionQuality(state.candidate_summary.price_distribution)
      : dimension === "cuisine_preference"
        ? partitionQuality(state.candidate_summary.cuisine_distribution)
        : 0.4;
  const conflict_risk = conflictRisk(dimension, state);

  const ask_value = semantic_compatibility
    * expected_ranking_impact
    * (0.4 + 0.6 * candidate_partition_quality)
    - redundancy
    - conflict_risk;

  let reason: string;
  let worth_asking: boolean;
  if (redundancy >= 1) {
    worth_asking = false;
    reason = "already_known_or_asked";
  } else if (conflict_risk >= 1) {
    worth_asking = false;
    reason = "conflicts_with_known_cuisine_intent";
  } else if (semantic_compatibility < 0.5) {
    worth_asking = false;
    reason = "incompatible_with_known_intent";
  } else if (expected_ranking_impact < 0.2) {
    worth_asking = false;
    reason = "insufficient_ranking_impact";
  } else if (ask_value < ASK_VALUE_THRESHOLD) {
    worth_asking = false;
    reason = "ask_value_below_threshold";
  } else {
    worth_asking = true;
    reason = "worth_asking";
  }

  return {
    dimension,
    semantic_compatibility: round(semantic_compatibility),
    expected_ranking_impact: round(expected_ranking_impact),
    candidate_partition_quality: round(candidate_partition_quality),
    redundancy,
    conflict_risk,
    ask_value: round(ask_value),
    worth_asking,
    reason,
  };
}

/** Convenience: is a single already-formed ASK dimension worth showing? */
export function questionIsWorthAsking(
  dimension: ContextDimension,
  state: AgentState,
): boolean {
  return questionAskWorthiness(dimension, state).worth_asking;
}

/**
 * V1 as a CHEAP QUALIFIER for Counterfactual Ranking V2 (see
 * counterfactual-question-value.ts). It answers only "is this question even
 * ELIGIBLE?" — redundant, semantically incompatible, or conflicting with a
 * committed intent — plus a coarse priority used to pick which few dimensions
 * are worth the (expensive) counterfactual simulation.
 *
 * Crucially, `expected_ranking_impact` from V1 is NOT returned as a decision
 * driver here: the V2 planner recomputes impact from real ranking movement.
 * V1's `expected_ranking_impact` survives only as the ordering `priority`, so a
 * bad-case fix is a counterfactual change, never a constant re-tune.
 */
export type DimensionQualifier = {
  semantic_compatibility: number;
  redundancy: number;
  conflict_risk: number;
  disqualified: boolean;
  reason: string;
  priority: number;
};

export function dimensionQualifier(
  dimension: ContextDimension,
  state: AgentState,
): DimensionQualifier {
  const worthiness = questionAskWorthiness(dimension, state);
  const disqualified = worthiness.redundancy >= 1
    || worthiness.conflict_risk >= 1
    || worthiness.semantic_compatibility < 0.5;
  const reason = worthiness.redundancy >= 1
    ? "already_known_or_asked"
    : worthiness.conflict_risk >= 1
      ? "conflicts_with_known_cuisine_intent"
      : worthiness.semantic_compatibility < 0.5
        ? "incompatible_with_known_intent"
        : "qualified";
  return {
    semantic_compatibility: worthiness.semantic_compatibility,
    redundancy: worthiness.redundancy,
    conflict_risk: worthiness.conflict_risk,
    disqualified,
    reason,
    // Priority only ORDERS which dimensions get simulated first; the ASK/RANK
    // decision itself comes from the counterfactual ranking value.
    priority: worthiness.expected_ranking_impact,
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
