import {
  rankV1,
  rankingWeights,
  type V1Answer,
  type V1RankingItem,
  type V1Restaurant,
  type V1Weights,
} from "./interaction-policy-v1.ts";
import type { RestaurantSemanticDimension, RestaurantSemanticProfile } from "./restaurant-semantic-profile.ts";
import type { MealFitProfile } from "./restaurant-meal-fit.ts";
import { semanticFit } from "./prototype/restaurant-semantic-fit.ts";
import { resolveMealOccasion } from "./prototype/meal-occasion.ts";
import {
  contextValue,
  type AvoidPreference,
  type CuisinePreference,
  type ContextDimension,
  type DishPreference,
  type MealOccasion,
  type UserContext,
} from "./prototype/user-context.ts";
import type { IntentUnderstanding } from "./prototype/free-text.ts";
import { guardValidRestaurants } from "./restaurant-eligibility.ts";
import type { CandidateQualityProfile } from "./restaurant-venue-quality.ts";

export type EffectDefinition = {
  ranking_delta: V1Weights;
  semantic_weights: Partial<Record<RestaurantSemanticDimension, number>>;
  meal_intent_adjustments: Partial<Record<string, number>>;
  question_priority: Partial<Record<ContextDimension, number>>;
  question_budget_delta: number;
  distance_tolerance_multiplier: number;
  budget_tolerance_multiplier: number;
  decision_cost_sensitivity: number;
};

export type CompiledContextStrategy = {
  base_weights: V1Weights;
  final_weights: V1Weights;
  weight_delta: V1Weights;
  semantic_weights: Record<RestaurantSemanticDimension, number>;
  meal_intent_adjustments: Record<string, number>;
  question_priority: Partial<Record<ContextDimension, number>>;
  question_budget: number;
  distance_tolerance_multiplier: number;
  budget_tolerance_multiplier: number;
  decision_cost_sensitivity: number;
  applied_effects: Array<{ dimension: ContextDimension; value: unknown; effect: EffectDefinition }>;
};

export type V2RankingItem = V1RankingItem & {
  score: V1RankingItem["score"] & {
    context_adjustment: number;
    meal_intent_adjustment: number;
    semantic_adjustment: number;
    constraint_adjustment: number;
    venue_quality_adjustment: number;
    // v6.9 item-side semantic fit: soft reward inside the clamp, hard conflict
    // penalty outside it (mirrors venue_quality_adjustment).
    semantic_fit_adjustment: number;
    semantic_conflict_penalty: number;
  };
};

const noDelta = (): V1Weights => ({ rating: 0, distance: 0, price: 0 });
const effect = (value: Partial<EffectDefinition>): EffectDefinition => ({
  ranking_delta: value.ranking_delta ?? noDelta(),
  semantic_weights: value.semantic_weights ?? {},
  meal_intent_adjustments: value.meal_intent_adjustments ?? {},
  question_priority: value.question_priority ?? {},
  question_budget_delta: value.question_budget_delta ?? 0,
  distance_tolerance_multiplier: value.distance_tolerance_multiplier ?? 1,
  budget_tolerance_multiplier: value.budget_tolerance_multiplier ?? 1,
  decision_cost_sensitivity: value.decision_cost_sensitivity ?? 1,
});

export const CONTEXT_STRATEGY_EFFECTS = {
  decision_intent: {
    explore: effect({ question_priority: { mood: 0.25, meal_goal: 0.30, cuisine_preference: -0.10 } }),
    directed: effect({ question_priority: { budget: 0.25, distance_tolerance: 0.25, cuisine_preference: 0.35 }, decision_cost_sensitivity: 1.15 }),
  },
  meal_occasion: {
    breakfast: effect({ semantic_weights: { quick_meal: 0.12 }, meal_intent_adjustments: { "快速解决": 0.12, "咖啡甜品": 0.06, "正餐": -0.06 } }),
    brunch: effect({ semantic_weights: { comfort: 0.06 }, meal_intent_adjustments: { "快速解决": 0.05, "咖啡甜品": 0.08, "正餐": 0.04 } }),
    lunch: effect({ meal_intent_adjustments: { "正餐": 0.12, "快速解决": 0.05, "咖啡甜品": -0.12 } }),
    afternoon_tea: effect({ semantic_weights: { comfort: 0.04 }, meal_intent_adjustments: { "咖啡甜品": 0.18, "正餐": -0.14 } }),
    dinner: effect({ meal_intent_adjustments: { "正餐": 0.14, "咖啡甜品": -0.16 } }),
    late_night: effect({ semantic_weights: { quick_meal: 0.08 }, meal_intent_adjustments: { "正餐": 0.08, "快速解决": 0.12, "咖啡甜品": -0.12 } }),
    snack: effect({ meal_intent_adjustments: { "快速解决": 0.1, "咖啡甜品": 0.08, "正餐": -0.08 } }),
  },
  meal_timing_intent: {
    now: effect({}),
    later: effect({ distance_tolerance_multiplier: 1.1 }),
  },
  party_size: {
    solo: effect({ semantic_weights: { solo: 0.10, quick_meal: 0.04 }, question_priority: { meal_goal: 0.20 } }),
    two_people: effect({ semantic_weights: { date: 0.04 }, question_priority: { scene: 0.45 } }),
    group: effect({ semantic_weights: { group: 0.12 }, meal_intent_adjustments: { "正餐": 0.04 }, question_priority: { scene: 0.35, budget: 0.10 } }),
  },
  scene: {
    work_meal: effect({ ranking_delta: { rating: -0.05, distance: 0.10, price: -0.05 }, semantic_weights: { quick_meal: 0.12 }, meal_intent_adjustments: { "快速解决": 0.10 }, question_budget_delta: -1 }),
    casual: effect({ question_priority: { cuisine_preference: 0.20, budget: 0.10 } }),
    date: effect({ ranking_delta: { rating: 0.12, distance: -0.07, price: -0.05 }, semantic_weights: { date: 0.16, treat_yourself: 0.06 }, distance_tolerance_multiplier: 1.20, budget_tolerance_multiplier: 1.15 }),
    friends_gathering: effect({ ranking_delta: { rating: 0.06, distance: -0.03, price: -0.03 }, semantic_weights: { group: 0.16 }, meal_intent_adjustments: { "正餐": 0.06 }, distance_tolerance_multiplier: 1.10 }),
    business_meal: effect({ ranking_delta: { rating: 0.12, distance: -0.04, price: -0.08 }, semantic_weights: { group: 0.10, treat_yourself: 0.08 }, meal_intent_adjustments: { "正餐": 0.08 }, budget_tolerance_multiplier: 1.20 }),
  },
  mood: {
    low: effect({ ranking_delta: { rating: 0.02, distance: 0.03, price: -0.05 }, semantic_weights: { comfort: 0.16 }, question_priority: { meal_goal: 0.30 } }),
    normal: effect({ question_priority: { cuisine_preference: 0.10 } }),
    happy: effect({ ranking_delta: { rating: 0.04, distance: -0.02, price: -0.02 }, semantic_weights: { treat_yourself: 0.05 } }),
    treat_myself: effect({ ranking_delta: { rating: 0.10, distance: -0.04, price: -0.06 }, semantic_weights: { treat_yourself: 0.18 }, budget_tolerance_multiplier: 1.25 }),
  },
  energy: {
    exhausted: effect({ ranking_delta: { rating: -0.10, distance: 0.15, price: -0.05 }, semantic_weights: { quick_meal: 0.16, comfort: 0.08 }, meal_intent_adjustments: { "快速解决": 0.12 }, question_priority: { distance_tolerance: 0.55, meal_goal: 0.45 }, question_budget_delta: -1, distance_tolerance_multiplier: 0.75 }),
    normal: effect({ question_priority: { cuisine_preference: 0.10 } }),
    energetic: effect({ ranking_delta: { rating: 0.05, distance: -0.05, price: 0 }, semantic_weights: { novelty: 0.06 }, question_priority: { novelty_preference: 0.20 }, distance_tolerance_multiplier: 1.20 }),
  },
  work_stress: {
    high: effect({ ranking_delta: { rating: -0.04, distance: 0.08, price: -0.04 }, semantic_weights: { comfort: 0.18, quick_meal: 0.08 }, question_priority: { meal_goal: 0.45 }, question_budget_delta: -1, decision_cost_sensitivity: 1.35 }),
    normal: effect({ question_priority: { meal_goal: 0.05 } }),
    low: effect({ semantic_weights: { novelty: 0.05 }, question_priority: { novelty_preference: 0.20 }, distance_tolerance_multiplier: 1.10 }),
  },
  hunger: {
    snack: effect({ meal_intent_adjustments: { "咖啡甜品": 0.14, "正餐": -0.08 }, question_priority: { budget: 0.10 } }),
    normal: effect({ question_priority: { cuisine_preference: 0.10 } }),
    starving: effect({ semantic_weights: { quick_meal: 0.06 }, meal_intent_adjustments: { "正餐": 0.14, "快速解决": 0.05, "咖啡甜品": -0.18 }, question_priority: { meal_goal: 0.30 } }),
  },
  meal_goal: {
    quick: effect({ ranking_delta: { rating: -0.06, distance: 0.12, price: -0.06 }, semantic_weights: { quick_meal: 0.18 }, meal_intent_adjustments: { "快速解决": 0.16 }, question_budget_delta: -1 }),
    comfort: effect({ ranking_delta: { rating: 0.04, distance: 0.02, price: -0.06 }, semantic_weights: { comfort: 0.18 }, meal_intent_adjustments: { "正餐": 0.05 } }),
    satisfying: effect({ meal_intent_adjustments: { "正餐": 0.14, "咖啡甜品": -0.12 }, semantic_weights: { group: 0.03 } }),
    relax: effect({ ranking_delta: { rating: 0.06, distance: -0.02, price: -0.04 }, semantic_weights: { comfort: 0.12 }, question_priority: { cuisine_preference: 0.12 } }),
    explore: effect({ ranking_delta: { rating: 0.07, distance: -0.04, price: -0.03 }, semantic_weights: { novelty: 0.20 }, question_priority: { cuisine_preference: 0.25 }, distance_tolerance_multiplier: 1.15 }),
    occasion: effect({ ranking_delta: { rating: 0.13, distance: -0.06, price: -0.07 }, semantic_weights: { date: 0.08, group: 0.06, treat_yourself: 0.16 }, budget_tolerance_multiplier: 1.25 }),
  },
  novelty_preference: {
    familiar: effect({ semantic_weights: { novelty: -0.12 }, question_priority: { cuisine_preference: 0.30 } }),
    balanced: effect({ semantic_weights: { novelty: 0.03 }, question_priority: { cuisine_preference: 0.10 } }),
    explore: effect({ ranking_delta: { rating: 0.04, distance: -0.02, price: -0.02 }, semantic_weights: { novelty: 0.20 }, question_priority: { cuisine_preference: 0.20 } }),
  },
} as const;

function round(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

function normalizeWeights(weights: V1Weights): V1Weights {
  const bounded = {
    rating: Math.max(0.05, weights.rating),
    distance: Math.max(0.05, weights.distance),
    price: Math.max(0.05, weights.price),
  };
  const total = bounded.rating + bounded.distance + bounded.price;
  const normalized = {
    rating: round(bounded.rating / total),
    distance: round(bounded.distance / total),
    price: round(bounded.price / total),
  };
  if (normalized.distance <= 0.28) return normalized;
  const excess = normalized.distance - 0.28;
  const nonDistance = normalized.rating + normalized.price;
  return {
    rating: round(normalized.rating + excess * normalized.rating / nonDistance),
    distance: 0.28,
    price: round(normalized.price + excess * normalized.price / nonDistance),
  };
}

export function compileContextStrategy(context: UserContext, answers: V1Answer[] = []): CompiledContextStrategy {
  const base = rankingWeights(answers);
  const delta = noDelta();
  const semantic = Object.fromEntries([
    "solo", "date", "group", "quick_meal", "comfort", "treat_yourself", "novelty",
  ].map((key) => [key, 0])) as Record<RestaurantSemanticDimension, number>;
  const mealIntent: Record<string, number> = {};
  const priority: Partial<Record<ContextDimension, number>> = {};
  const applied: CompiledContextStrategy["applied_effects"] = [];
  let questionBudget = contextValue(context, "decision_intent") === "directed" ? 3 : 4;
  let distanceMultiplier = 1;
  let budgetMultiplier = 1;
  let decisionCostSensitivity = 1;

  for (const dimension of Object.keys(CONTEXT_STRATEGY_EFFECTS) as Array<keyof typeof CONTEXT_STRATEGY_EFFECTS>) {
    const value = contextValue(context, dimension);
    if (value === null) continue;
    const definition = CONTEXT_STRATEGY_EFFECTS[dimension][value as never] as EffectDefinition;
    if (!definition) continue;
    delta.rating += definition.ranking_delta.rating;
    delta.distance += definition.ranking_delta.distance;
    delta.price += definition.ranking_delta.price;
    for (const [key, amount] of Object.entries(definition.semantic_weights)) semantic[key as RestaurantSemanticDimension] += amount ?? 0;
    for (const [key, amount] of Object.entries(definition.meal_intent_adjustments)) mealIntent[key] = (mealIntent[key] ?? 0) + (amount ?? 0);
    for (const [key, amount] of Object.entries(definition.question_priority)) priority[key as ContextDimension] = (priority[key as ContextDimension] ?? 0) + (amount ?? 0);
    questionBudget += definition.question_budget_delta;
    distanceMultiplier *= definition.distance_tolerance_multiplier;
    budgetMultiplier *= definition.budget_tolerance_multiplier;
    decisionCostSensitivity *= definition.decision_cost_sensitivity;
    applied.push({ dimension, value, effect: definition });
  }

  const finalWeights = normalizeWeights({
    rating: base.rating + delta.rating,
    distance: base.distance + delta.distance,
    price: base.price + delta.price,
  });
  return {
    base_weights: base,
    final_weights: finalWeights,
    weight_delta: {
      rating: round(finalWeights.rating - base.rating),
      distance: round(finalWeights.distance - base.distance),
      price: round(finalWeights.price - base.price),
    },
    semantic_weights: semantic,
    meal_intent_adjustments: mealIntent,
    question_priority: priority,
    question_budget: Math.max(2, Math.min(4, questionBudget)),
    distance_tolerance_multiplier: round(distanceMultiplier),
    budget_tolerance_multiplier: round(budgetMultiplier),
    decision_cost_sensitivity: round(decisionCostSensitivity),
    applied_effects: applied,
  };
}

function semanticAdjustment(profile: RestaurantSemanticProfile | undefined, strategy: CompiledContextStrategy): number {
  if (!profile) return 0;
  return Object.entries(strategy.semantic_weights).reduce((sum, [dimension, weight]) => {
    const signal = profile.dimensions[dimension as RestaurantSemanticDimension];
    if (signal.score === null) return sum;
    return sum + weight * signal.score * signal.confidence;
  }, 0);
}

function constraintAdjustment(restaurant: V1Restaurant, context: UserContext): number {
  let adjustment = 0;
  const budget = contextValue(context, "budget");
  if (budget !== null && restaurant.cost !== null) adjustment += budgetMatches(restaurant.cost, budget) ? 0.08 : -0.12;
  const distance = contextValue(context, "distance_tolerance");
  if (distance !== null && restaurant.distance !== null) adjustment += restaurant.distance <= distance ? 0.02 : -0.03;
  const dish = contextValue(context, "dish_preference");
  if (dish !== null) adjustment += dishMatches(restaurant, dish) ? 0.18 : -0.02;
  return adjustment;
}

function openingHoursAdjustment(
  restaurant: V1Restaurant & { opentime_today?: string | null },
  context: UserContext,
): number {
  if (contextValue(context, "meal_occasion") !== "late_night") return 0;
  const opening = restaurant.opentime_today;
  if (!opening) return 0;
  if (/24小时|全天营业/iu.test(opening)) return 0.08;
  const closingHours = [...opening.matchAll(/-\s*(\d{1,2}):\d{2}/gu)]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite)
    .map((hour) => hour <= 5 ? hour + 24 : hour);
  if (!closingHours.length) return 0;
  const latestClosing = Math.max(...closingHours);
  if (latestClosing >= 24) return 0.07;
  if (latestClosing >= 22) return 0.04;
  return -0.12;
}

export function rankV2(
  restaurants: Array<V1Restaurant & {
    semantic_profile?: RestaurantSemanticProfile;
    quality_profile?: CandidateQualityProfile;
    meal_fit?: MealFitProfile;
    opentime_today?: string | null;
  }>,
  answers: V1Answer[],
  context: UserContext,
  limit = 10,
  options: { occasion?: MealOccasion | null; rawText?: string } = {},
): { ranking: V2RankingItem[]; strategy: CompiledContextStrategy } {
  const strategy = compileContextStrategy(context, answers);
  // Resolve the meal occasion once for the whole pool (user context first, then
  // time prior) so semantic fit knows which daypart we're actually ranking for.
  const occasion: MealOccasion | null = options.occasion !== undefined
    ? options.occasion
    : resolveMealOccasion({
      context,
      raw_text: options.rawText ?? "",
      current_time: new Date(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).meal_occasion;
  const eligible = guardValidRestaurants(restaurants).filter((restaurant) =>
    restaurant.quality_profile?.final_usable !== false);
  const base = rankV1(eligible, answers, eligible.length, strategy.final_weights);
  const ranking = base.map((item) => {
    const mealAdjustment = strategy.meal_intent_adjustments[item.restaurant.meal_intent] ?? 0;
    const evidenceAdjustment = semanticAdjustment(
      (item.restaurant as V1Restaurant & { semantic_profile?: RestaurantSemanticProfile }).semantic_profile,
      strategy,
    );
    const constraintMatchAdjustment = constraintAdjustment(item.restaurant, context);
    const openingAdjustment = openingHoursAdjustment(item.restaurant, context);
    const venueQualityAdjustment = -(
      (item.restaurant as V1Restaurant & { quality_profile?: CandidateQualityProfile })
        .quality_profile?.quality_penalty ?? 0
    );
    // Item-side semantic fit: soft reward stays inside the clamp with the other
    // context adjustments; the strong-conflict penalty is applied OUTSIDE the clamp
    // (like venue_quality) so an extreme mismatch — e.g. dinner × a早点店 — is pulled
    // clearly apart, not merely nudged.
    const fit = semanticFit({
      profile: (item.restaurant as { meal_fit?: MealFitProfile }).meal_fit,
      context,
      occasion,
    });
    const contextAdjustment = Math.max(
      -0.18,
      Math.min(0.18, mealAdjustment + evidenceAdjustment + constraintMatchAdjustment + openingAdjustment + fit.semantic_score),
    );
    return {
      ...item,
      score: {
        ...item.score,
        context_adjustment: round(contextAdjustment),
        meal_intent_adjustment: round(mealAdjustment),
        semantic_adjustment: round(evidenceAdjustment),
        constraint_adjustment: round(constraintMatchAdjustment),
        venue_quality_adjustment: round(venueQualityAdjustment),
        semantic_fit_adjustment: round(fit.semantic_score),
        semantic_conflict_penalty: round(fit.semantic_conflict_penalty),
        total: round(Math.max(0, Math.min(1,
          item.score.total + contextAdjustment + venueQualityAdjustment + fit.semantic_conflict_penalty))),
      },
    };
  }).sort((left, right) => right.score.total - left.score.total
    || (left.restaurant.distance ?? Infinity) - (right.restaurant.distance ?? Infinity))
    .slice(0, limit)
    .map((item, index) => ({ ...item, rank: index + 1 }));
  return { ranking, strategy };
}

export function contextQuestionPriorities(args: {
  context: UserContext;
  currentTime: string;
  timezone: string;
  askedDimensions: ContextDimension[];
}): Partial<Record<ContextDimension, number>> {
  const priorities: Partial<Record<ContextDimension, number>> = {
    decision_intent: -1,
    party_size: 0.55,
    scene: 0.45,
    mood: 0.25,
    energy: 0.35,
    work_stress: 0.35,
    hunger: 0.45,
    meal_goal: 0.60,
    novelty_preference: 0.20,
  };
  const local = new Date(args.currentTime);
  const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: args.timezone }).format(local));
  const weekdayLabel = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: args.timezone }).format(local);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayLabel);
  if (hour >= 11 && hour <= 14 && weekday >= 1 && weekday <= 5) {
    priorities.meal_goal = 0.95;
    priorities.scene = 0.65;
    priorities.energy = 0.50;
  } else if (hour >= 17 && (weekday === 0 || weekday === 6)) {
    priorities.scene = 0.95;
    priorities.party_size = 0.80;
    priorities.meal_goal = 0.70;
  }
  const compiled = compileContextStrategy(args.context);
  for (const [dimension, amount] of Object.entries(compiled.question_priority)) {
    priorities[dimension as ContextDimension] = (priorities[dimension as ContextDimension] ?? 0) + (amount ?? 0);
  }
  for (const dimension of Object.keys(args.context.fields) as ContextDimension[]) {
    if (args.context.fields[dimension].value !== null) priorities[dimension] = -1;
  }
  for (const dimension of args.askedDimensions) priorities[dimension] = -1;
  return priorities;
}

const AVOID_MATCHERS: Record<AvoidPreference, RegExp> = {
  spicy: /辣|川|湘|麻/,
  sweet: /甜|蛋糕|糕点|烘焙|糖/,
  greasy: /油炸|炸鸡|烧烤|烤肉/,
  cold: /冷饮|冰品|冰淇淋/,
  raw: /刺身|生食|生鱼/,
  seafood: /海鲜|鱼|虾|蟹/,
  alcohol: /酒吧|酒馆|精酿|啤酒|葡萄酒/,
};

const CUISINE_EVIDENCE_MATCHERS: Record<string, RegExp> = {
  "烧烤": /烧烤|烤串|串店|羊肉串|烤肉|炭火|炭烤/iu,
};

function cuisineMatches(
  restaurant: V1Restaurant,
  preference: CuisinePreference,
): boolean {
  const evidence = [
    restaurant.name,
    restaurant.meal_intent,
    restaurant.cuisine_group,
    restaurant.specific_category,
    restaurant.category_l2,
    restaurant.category_l3,
    ...restaurant.tags,
  ].join("|");
  return preference.values.some((value) =>
    restaurant[preference.level] === value
    || Boolean(CUISINE_EVIDENCE_MATCHERS[value]?.test(evidence)));
}

function dishMatches(
  restaurant: V1Restaurant,
  preference: DishPreference,
): boolean {
  const evidence = [
    restaurant.name,
    restaurant.source_type,
    restaurant.category_l2,
    restaurant.category_l3,
    restaurant.meal_intent,
    restaurant.cuisine_group,
    restaurant.specific_category,
    ...restaurant.tags,
  ].join("|").toLocaleLowerCase("zh-CN");
  return preference.values.some((value) =>
    evidence.includes(value.toLocaleLowerCase("zh-CN")));
}

export function budgetMatches(cost: number, budget: string): boolean {
  if (budget === "lte_30") return cost <= 30;
  if (budget === "lte_100") return cost <= 100;
  if (budget === "lte_200") return cost <= 200;
  if (budget === "30_60") return cost >= 30 && cost <= 60;
  if (budget === "60_100") return cost >= 60 && cost <= 100;
  if (budget === "100_200") return cost > 100 && cost <= 200;
  if (budget === "gt_200") return cost > 200;
  return true;
}

export function filterRestaurantsByContext<T extends V1Restaurant>(
  restaurants: T[],
  context: UserContext,
): { candidates: T[]; applied_filters: string[] } {
  let candidates = guardValidRestaurants(restaurants);
  const appliedFilters: string[] = [];
  const applySafeFilter = (label: string, predicate: (restaurant: T) => boolean) => {
    const proposed = candidates.filter(predicate);
    if (proposed.length >= 2) {
      candidates = proposed;
      appliedFilters.push(label);
    } else {
      appliedFilters.push(`relaxed:${label};would_leave=${proposed.length}`);
    }
  };
  const cuisine = contextValue(context, "cuisine_preference");
  if (cuisine !== null) {
    applySafeFilter(
      `${cuisine.level} in ${cuisine.values.join(",")}`,
      (restaurant) => cuisineMatches(restaurant, cuisine),
    );
  }
  const avoids = contextValue(context, "avoid_preferences");
  if (avoids !== null) {
    applySafeFilter(`avoid=${avoids.join(",")};evidence_only`, (restaurant) => {
      const evidence = [restaurant.name, restaurant.specific_category, restaurant.cuisine_group, ...restaurant.tags].join("|");
      return !avoids.some((avoid) => AVOID_MATCHERS[avoid].test(evidence));
    });
  }
  const distance = contextValue(context, "distance_tolerance");
  if (distance !== null) {
    applySafeFilter(`distance<=${distance};unknown_preserved`, (restaurant) => restaurant.distance === null || restaurant.distance <= distance);
  }
  const budget = contextValue(context, "budget");
  if (budget !== null) {
    applySafeFilter(`budget=${budget};unknown_preserved`, (restaurant) => restaurant.cost === null || budgetMatches(restaurant.cost, budget));
  }
  return { candidates, applied_filters: appliedFilters };
}

export function filterRestaurantsByIntent<T extends V1Restaurant>(
  restaurants: T[],
  context: UserContext,
  understanding: IntentUnderstanding | null,
): { candidates: T[]; applied_filters: string[] } {
  if (!understanding) return filterRestaurantsByContext(restaurants, context);
  const parsedDimensions = new Set([
    ...understanding.hard_constraints,
    ...understanding.soft_preferences,
    ...understanding.context,
    ...understanding.negative_preferences,
  ].flatMap((signal) => signal.dimension === "unsupported_preference" ? [] : [signal.dimension]));
  const hardDimensions = new Set(understanding.hard_constraints
    .flatMap((signal) => signal.dimension === "unsupported_preference" ? [] : [signal.dimension]));
  for (const [dimension, field] of Object.entries(context.fields)) {
    // distance_tolerance is intentionally excluded: a distance value that the user
    // did not explicitly hard-constrain (e.g. clicking an agent-offered "100m内"
    // option, or a distance chip) must stay a SOFT preference, so it never sends the
    // user to a dead-end "无解" page just because nothing sits inside that radius.
    if (dimension === "distance_tolerance") continue;
    if (field.value !== null && !parsedDimensions.has(dimension as ContextDimension)) {
      hardDimensions.add(dimension as ContextDimension);
    }
  }
  let candidates = guardValidRestaurants(restaurants);
  const appliedFilters: string[] = [];
  const applyHardFilter = (label: string, predicate: (restaurant: T) => boolean) => {
    const before = candidates.length;
    candidates = candidates.filter(predicate);
    appliedFilters.push(`hard:${label};${before}->${candidates.length}`);
  };
  // Soft filter: applied only when it still leaves a usable pool; otherwise relaxed.
  // Used for preferences the user did not make a hard requirement (soft_distance_preference).
  const applySoftFilter = (label: string, predicate: (restaurant: T) => boolean) => {
    const proposed = candidates.filter(predicate);
    if (proposed.length >= 2) {
      appliedFilters.push(`soft:${label};${candidates.length}->${proposed.length}`);
      candidates = proposed;
    } else {
      appliedFilters.push(`soft_relaxed:${label};would_leave=${proposed.length}`);
    }
  };
  if (hardDimensions.has("cuisine_preference")) {
    const cuisine = contextValue(context, "cuisine_preference");
    if (cuisine) {
      applyHardFilter(
        `${cuisine.level} in ${cuisine.values.join(",")}`,
        (restaurant) => cuisineMatches(restaurant, cuisine),
      );
    }
  }
  if (hardDimensions.has("dish_preference")) {
    const dish = contextValue(context, "dish_preference");
    if (dish) {
      applyHardFilter(
        `dish in ${dish.values.join(",")}`,
        (restaurant) => dishMatches(restaurant, dish),
      );
    }
  }
  if (hardDimensions.has("avoid_preferences")) {
    const avoids = contextValue(context, "avoid_preferences");
    if (avoids) {
      applyHardFilter(`avoid=${avoids.join(",")}`, (restaurant) => {
        const evidence = [restaurant.name, restaurant.specific_category, restaurant.cuisine_group, ...restaurant.tags].join("|");
        return !avoids.some((avoid) => AVOID_MATCHERS[avoid].test(evidence));
      });
    }
  }
  if (hardDimensions.has("distance_tolerance")) {
    // Only reached when the user EXPLICITLY hard-constrained distance in free text
    // (e.g. "必须100m以内"): honour it as a hard filter.
    const distance = contextValue(context, "distance_tolerance");
    if (distance !== null) applyHardFilter(`distance<=${distance}`, (restaurant) => restaurant.distance === null || restaurant.distance <= distance);
  } else {
    // Agent-offered / chip-selected distance: soft_distance_preference. Prefer nearby
    // but relax automatically rather than emptying the pool.
    const distance = contextValue(context, "distance_tolerance");
    if (distance !== null) applySoftFilter(`distance<=${distance};soft_preference`, (restaurant) => restaurant.distance === null || restaurant.distance <= distance);
  }
  if (hardDimensions.has("budget")) {
    const budget = contextValue(context, "budget");
    if (budget !== null) applyHardFilter(`budget=${budget}`, (restaurant) => restaurant.cost === null || budgetMatches(restaurant.cost, budget));
  }
  for (const signal of understanding.negative_preferences) {
    if (signal.dimension !== "cuisine_preference" || typeof signal.value !== "string") continue;
    const before = candidates.length;
    const pattern = signal.value;
    const proposed = candidates.filter((restaurant) =>
      ![restaurant.specific_category, restaurant.cuisine_group, restaurant.name, ...restaurant.tags]
        .some((value) => value.includes(pattern)));
    candidates = proposed;
    appliedFilters.push(`hard:negative_cuisine=${pattern};${before}->${proposed.length}`);
  }
  return { candidates, applied_filters: appliedFilters };
}
