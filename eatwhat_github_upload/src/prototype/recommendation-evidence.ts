import type { PrototypeRestaurant } from "./types.ts";
import type { MealOccasion, UserContext } from "./user-context.ts";
import { contextValue } from "./user-context.ts";
import { semanticFit } from "./restaurant-semantic-fit.ts";
import { budgetMatches } from "../context-policy-v2.ts";
import { supplyCuisineLabel } from "../restaurant-supply-summary.ts";

/**
 * Grounded Recommendation Evidence — build the recommendation sentence ONLY from
 * facts we can point to (real POI fields + the item semantic profile). The old
 * template appended a hardcoded "更像今晚这顿会让你满意的一家" regardless of whether the
 * restaurant actually fit the occasion — that is exactly how a 早点店 got praised
 * as a great dinner. Here every clause must trace to evidence, and we NEVER claim
 * dinner-fit / date-suitability / "安静" without the corresponding profile signal.
 */

export type RecommendationEvidence = {
  cuisine_match?: string;
  price_match?: string;
  distance_match?: string;
  meal_fit?: string;
  meal_goal_fit?: string;
  party_fit?: string;
  scene_fit?: string;
  rating?: string;
};

const OCCASION_LABEL: Record<MealOccasion, string> = {
  breakfast: "早餐",
  brunch: "早午餐",
  lunch: "午饭",
  afternoon_tea: "下午茶",
  dinner: "晚餐",
  late_night: "夜宵",
  snack: "垫一口",
};

function displayDistanceMeters(distance: number): string {
  return distance < 1000 ? `${distance}m` : `${(distance / 1000).toFixed(1)}km`;
}

/**
 * Extract only the evidence that genuinely holds for this restaurant + context.
 * Fields are omitted when there is no real support (never fabricated).
 */
export function buildRecommendationEvidence(args: {
  restaurant: PrototypeRestaurant;
  context: UserContext;
  occasion: MealOccasion | null;
}): RecommendationEvidence {
  const { restaurant, context, occasion } = args;
  const evidence: RecommendationEvidence = {};
  const mealFit = restaurant.meal_fit;

  // cuisine match — only when the user actually committed to a cuisine.
  const cuisine = contextValue(context, "cuisine_preference");
  if (cuisine && cuisine.values.length) {
    const hit = cuisine.values.find((value) =>
      restaurant.specific_category.includes(value) || restaurant.cuisine_group.includes(value) || value.includes(restaurant.specific_category));
    if (hit || cuisine.values.includes(restaurant.specific_category)) {
      evidence.cuisine_match = cuisine.level === "specific_category"
        ? `就是你想的${supplyCuisineLabel(restaurant.specific_category)}`
        : `符合你想吃的${cuisine.values.map(supplyCuisineLabel).join(" / ")}方向`;
    }
  }

  // distance — grounded in the real distance value.
  if (restaurant.distance !== null) {
    evidence.distance_match = restaurant.distance <= 800
      ? `就在附近 ${displayDistanceMeters(restaurant.distance)}`
      : `距离 ${displayDistanceMeters(restaurant.distance)}`;
  }

  // price — "在你的预算附近" is only valid when the production budget matcher
  // accepts this exact cost for the user's bucket.
  const budget = contextValue(context, "budget");
  if (budget !== null && restaurant.cost !== null) {
    evidence.price_match = budgetMatches(restaurant.cost, budget)
      ? `人均 ¥${Math.round(restaurant.cost)}，在你的预算附近`
      : `人均 ¥${Math.round(restaurant.cost)}`;
  } else if (restaurant.cost !== null) {
    evidence.price_match = `人均 ¥${Math.round(restaurant.cost)}`;
  }

  // meal occasion fit — ONLY assert suitability when the item profile supports it.
  if (mealFit && occasion && mealFit.fit_confidence > 0) {
    const occFit = mealFit.occasion_fit[occasion as keyof typeof mealFit.occasion_fit];
    if (occFit !== undefined && occFit >= 0.7) {
      evidence.meal_fit = `${OCCASION_LABEL[occasion] ?? "这一顿"}挺合适`;
    }
    // If occFit is low we simply say nothing about the occasion — never the reverse.
  }

  // meal goal fit — only when the store genuinely supports the user's goal.
  const goal = contextValue(context, "meal_goal");
  if (mealFit && mealFit.fit_confidence > 0) {
    if (goal === "satisfying" && mealFit.goal_fit.satisfying >= 0.7) evidence.meal_goal_fit = "正经吃一顿刚好";
    else if (goal === "quick" && mealFit.goal_fit.quick >= 0.7) evidence.meal_goal_fit = "想快点解决的话很顺手";
    else if (goal === "occasion" && mealFit.goal_fit.ritual >= 0.7) evidence.meal_goal_fit = "想吃好点这家够有仪式感";
  }

  // party / scene fit — only with real profile support (this is the guard against
  // "适合约会" with no evidence).
  const scene = contextValue(context, "scene");
  const party = contextValue(context, "party_size");
  if (mealFit && mealFit.fit_confidence > 0) {
    if (scene === "date" && mealFit.scene_fit.date >= 0.6) evidence.scene_fit = "约会氛围也撑得住";
    else if (scene === "friends_gathering" && mealFit.scene_fit.friends >= 0.7) evidence.scene_fit = "适合一伙人热闹吃";
    if (party === "solo" && mealFit.party_fit.solo >= 0.7) evidence.party_fit = "一个人吃也自在";
    else if (party === "group" && mealFit.party_fit.small_group >= 0.7) evidence.party_fit = "人多也坐得开";
  }

  // rating — a mild, always-grounded fallback signal.
  if (restaurant.rating !== null) {
    evidence.rating = `${restaurant.rating.toFixed(1)} 分`;
  }

  return evidence;
}

/**
 * Compose the recommendation sentence from grounded evidence. No hardcoded
 * "会让你满意" claim; if we only have a rating, we say only that.
 */
export function recommendationReasonText(
  restaurant: PrototypeRestaurant,
  evidence: RecommendationEvidence,
): string {
  // Preferred clause order: occasion/goal fit first (the thing we newly ground),
  // then cuisine, price, distance, party/scene, rating.
  const clauses = [
    evidence.meal_fit,
    evidence.meal_goal_fit,
    evidence.cuisine_match,
    evidence.price_match,
    evidence.distance_match,
    evidence.party_fit,
    evidence.scene_fit,
  ].filter((clause): clause is string => Boolean(clause));

  const head = `给你挑了这家${restaurant.specific_category}`;
  if (clauses.length) {
    return `${head}——${clauses.slice(0, 3).join("，")}。`;
  }
  // Nothing occasion/fit-specific held: fall back to the plainest grounded fact,
  // WITHOUT claiming it suits the occasion.
  if (evidence.rating) return `${head}——附近同类里 ${evidence.rating}，相对稳妥。`;
  if (evidence.distance_match) return `${head}——${evidence.distance_match}，先看看合不合适。`;
  return `${head}，先看看合不合适。`;
}

/** Whether the current recommendation has ANY occasion/goal/scene grounding. */
export function hasOccasionGrounding(evidence: RecommendationEvidence): boolean {
  return Boolean(evidence.meal_fit || evidence.meal_goal_fit || evidence.scene_fit || evidence.party_fit);
}

/** Convenience: build evidence + text in one call from the real profile. */
export function groundedRecommendationReason(args: {
  restaurant: PrototypeRestaurant;
  context: UserContext;
  occasion: MealOccasion | null;
}): { text: string; evidence: RecommendationEvidence; fit: ReturnType<typeof semanticFit> } {
  const evidence = buildRecommendationEvidence(args);
  const fit = semanticFit({ profile: args.restaurant.meal_fit, context: args.context, occasion: args.occasion });
  return { text: recommendationReasonText(args.restaurant, evidence), evidence, fit };
}
