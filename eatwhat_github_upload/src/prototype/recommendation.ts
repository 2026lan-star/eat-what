import type { V2RankingItem } from "../context-policy-v2.ts";
import {
  enforceMealFitTop,
  mealFitAdjustment,
  type MealFitMode,
  type MealFitProfile,
} from "../restaurant-meal-fit.ts";
import type { CandidateQualityProfile } from "../restaurant-venue-quality.ts";

export const REJECT_REASONS = [
  "not_this_restaurant",
  "not_this_category",
  "too_far",
  "too_expensive",
  "recently_ate",
  "other",
] as const;

export type RejectReason = typeof REJECT_REASONS[number];

export type RecoveryLevel =
  | "window"
  | "full_pool"
  | "expand_recall"
  | "soft_relaxation"
  | "hard_constraint";

export type ExhaustReason =
  | "hard_constraints_zero"
  | "full_3km_seen"
  | "recall_unavailable";

export type RecommendationState =
  | { type: "loading" }
  | { type: "result"; restaurantId: string }
  | { type: "recovering"; level: RecoveryLevel; message: string }
  | { type: "exhausted"; reason: ExhaustReason }
  | { type: "error"; error: string };

export type ExposureMemory = {
  restaurant_exposure_count: Record<string, number>;
  brand_exposure_count: Record<string, number>;
  category_exposure_count: Record<string, number>;
  session_rejected_restaurants: string[];
  rejected_categories: string[];
  accepted_restaurants: string[];
};

export type RecommendationWindow = {
  version: number;
  size: number;
  candidate_ids: string[];
};

export type SoftConstraintState = {
  budget_max: number | null;
  distance_max: number | null;
  relaxation_level: number;
};

export type DiversityContribution = {
  restaurant_id: string;
  base_score: number;
  restaurant_repeat_penalty: number;
  brand_repeat_penalty: number;
  category_similarity_penalty: number;
  recent_similarity_penalty: number;
  meal_fit_adjustment: number;
  exploration_bonus: number;
  final_score: number;
};

export type RecommendationSessionState = {
  reject_count: number;
  reject_survival_count: number;
  window_refresh_count: number;
  expand_recall_count: number;
  last_reject_reason: RejectReason | null;
  reject_history: Array<{
    restaurant_id: string;
    reason: RejectReason;
    feedback_dimension?: string | null;
    feedback_value?: string | null;
    category?: string | null;
    cuisine_group?: string | null;
  }>;
  current_restaurant_id: string | null;
  exposure: ExposureMemory;
  window: RecommendationWindow;
  soft_constraints: SoftConstraintState;
  recovery_level: RecoveryLevel | null;
  expand_recall_triggered: boolean;
  recommendation_state: RecommendationState;
  empty_reason: ExhaustReason | null;
  contributions: DiversityContribution[];
};

type RecommendationRestaurant = V2RankingItem["restaurant"] & {
  meal_fit?: MealFitProfile;
  quality_profile?: CandidateQualityProfile;
};

export type RecommendationRankingItem = V2RankingItem & {
  restaurant: RecommendationRestaurant;
  diversity: DiversityContribution;
};

export const DEFAULT_WINDOW_SIZE = 20;
export const MAX_SOFT_RELAXATION_LEVEL = 2;

export function createRecommendationSessionState(
  softConstraints: Partial<SoftConstraintState> = {},
): RecommendationSessionState {
  return {
    reject_count: 0,
    reject_survival_count: 0,
    window_refresh_count: 0,
    expand_recall_count: 0,
    last_reject_reason: null,
    reject_history: [],
    current_restaurant_id: null,
    exposure: {
      restaurant_exposure_count: {},
      brand_exposure_count: {},
      category_exposure_count: {},
      session_rejected_restaurants: [],
      rejected_categories: [],
      accepted_restaurants: [],
    },
    window: {
      version: 1,
      size: DEFAULT_WINDOW_SIZE,
      candidate_ids: [],
    },
    soft_constraints: {
      budget_max: softConstraints.budget_max ?? null,
      distance_max: softConstraints.distance_max ?? null,
      relaxation_level: softConstraints.relaxation_level ?? 0,
    },
    recovery_level: null,
    expand_recall_triggered: false,
    recommendation_state: { type: "loading" },
    empty_reason: null,
    contributions: [],
  };
}

export function brandKey(name: string): string {
  const normalized = name
    .replace(/[（(].*?[）)]/gu, "")
    .replace(/(?:北京|上海|南京)?(?:首店|总店|旗舰店|分店)$/u, "")
    .trim()
    .toLocaleLowerCase("zh-CN");
  return normalized.split(/[·•｜|/]/u)[0]?.trim() || normalized;
}

function stableJitter(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0xffffffff;
}

function round(value: number): number {
  return Number(value.toFixed(4));
}

export function exposeRecommendation(
  state: RecommendationSessionState,
  restaurant: RecommendationRestaurant,
): RecommendationSessionState {
  const brand = brandKey(restaurant.name);
  const category = restaurant.specific_category;
  return {
    ...state,
    reject_survival_count: state.current_restaurant_id === null && state.reject_count > state.reject_survival_count
      ? state.reject_survival_count + 1
      : state.reject_survival_count,
    current_restaurant_id: restaurant.id,
    exposure: {
      ...state.exposure,
      restaurant_exposure_count: {
        ...state.exposure.restaurant_exposure_count,
        [restaurant.id]: (state.exposure.restaurant_exposure_count[restaurant.id] ?? 0) + 1,
      },
      brand_exposure_count: {
        ...state.exposure.brand_exposure_count,
        [brand]: (state.exposure.brand_exposure_count[brand] ?? 0) + 1,
      },
      category_exposure_count: {
        ...state.exposure.category_exposure_count,
        [category]: (state.exposure.category_exposure_count[category] ?? 0) + 1,
      },
    },
    recommendation_state: { type: "result", restaurantId: restaurant.id },
    empty_reason: null,
  };
}

export function markRejectHandled(state: RecommendationSessionState): RecommendationSessionState {
  if (state.reject_survival_count >= state.reject_count) return state;
  return {
    ...state,
    reject_survival_count: state.reject_survival_count + 1,
  };
}

export function applySessionReject(
  state: RecommendationSessionState,
  restaurant: RecommendationRestaurant,
  reason: RejectReason,
  feedback?: {
    dimension: string;
    value: string;
    category?: string | null;
    cuisine_group?: string | null;
    enforce_filter?: boolean;
  },
): RecommendationSessionState {
  const rejectedRestaurants = new Set(state.exposure.session_rejected_restaurants);
  rejectedRestaurants.add(restaurant.id);
  const rejectedCategories = new Set(state.exposure.rejected_categories);
  const enforceFeedbackFilter = feedback?.enforce_filter ?? true;
  if (enforceFeedbackFilter && reason === "not_this_category") {
    rejectedCategories.add(restaurant.specific_category);
  }
  const nextSoft = { ...state.soft_constraints };
  if (enforceFeedbackFilter && reason === "too_far" && restaurant.distance !== null) {
    const tightened = Math.max(300, Math.floor(restaurant.distance * 0.85 / 100) * 100);
    nextSoft.distance_max = Math.min(nextSoft.distance_max ?? tightened, tightened);
  }
  if (enforceFeedbackFilter && reason === "too_expensive" && restaurant.cost !== null) {
    const tightened = Math.max(30, Math.floor(restaurant.cost * 0.85 / 10) * 10);
    nextSoft.budget_max = Math.min(nextSoft.budget_max ?? tightened, tightened);
  }
  return {
    ...state,
    reject_count: state.reject_count + 1,
    last_reject_reason: reason,
    reject_history: [
      ...(state.reject_history ?? []),
      feedback
        ? {
          restaurant_id: restaurant.id,
          reason,
          feedback_dimension: feedback.dimension,
          feedback_value: feedback.value,
          category: feedback.category ?? restaurant.specific_category,
          cuisine_group: feedback.cuisine_group ?? restaurant.cuisine_group,
        }
        : { restaurant_id: restaurant.id, reason },
    ].slice(-30),
    current_restaurant_id: null,
    exposure: {
      ...state.exposure,
      session_rejected_restaurants: [...rejectedRestaurants],
      rejected_categories: [...rejectedCategories],
    },
    soft_constraints: nextSoft,
    recommendation_state: {
      type: "recovering",
      level: "window",
      message: state.reject_count < 1 ? "行，换一家。" : state.reject_count < 3 ? "收到，再换个方向。" : "这几家都不对胃口，我再往附近翻翻。",
    },
    recovery_level: "window",
  };
}

function softConstraintAdjustment(
  restaurant: RecommendationRestaurant,
  soft: SoftConstraintState,
): number {
  let adjustment = 0;
  if (soft.distance_max !== null && restaurant.distance !== null) {
    adjustment += restaurant.distance <= soft.distance_max ? 0.04 : -0.08;
  }
  if (soft.budget_max !== null && restaurant.cost !== null) {
    adjustment += restaurant.cost <= soft.budget_max ? 0.04 : -0.08;
  }
  return adjustment;
}

function isWithinSoftConstraints(
  restaurant: RecommendationRestaurant,
  soft: SoftConstraintState,
): boolean {
  const withinDistance = soft.distance_max === null
    || restaurant.distance === null
    || restaurant.distance <= soft.distance_max;
  const withinBudget = soft.budget_max === null
    || restaurant.cost === null
    || restaurant.cost <= soft.budget_max;
  return withinDistance && withinBudget;
}

function isFinalUsableCandidate(restaurant: RecommendationRestaurant): boolean {
  return restaurant.quality_profile?.final_usable !== false;
}

function recentSimilarityPenalty(
  restaurant: RecommendationRestaurant,
  state: RecommendationSessionState,
): number {
  const recent = state.reject_history.slice(-2);
  const latest = recent.at(-1);
  if (!latest || latest.feedback_dimension === "restaurant_only") return 0;

  if (latest.feedback_dimension === "diversify") {
    if (latest.category === restaurant.specific_category) return 0.24;
    if (latest.cuisine_group === restaurant.cuisine_group) return 0.16;
  }
  if (latest.feedback_dimension === "category") {
    if (latest.category === restaurant.specific_category) return 0.2;
    if (latest.feedback_value?.startsWith("exclude_group:")
      && latest.cuisine_group === restaurant.cuisine_group) return 0.16;
  }

  const repeatedCategory = recent.length === 2
    && recent[0].category !== null
    && recent[0].category === recent[1].category
    ? recent[0].category
    : null;
  return repeatedCategory === restaurant.specific_category ? 0.12 : 0;
}

export function availableBaseRanking(
  ranking: V2RankingItem[],
  state: RecommendationSessionState,
): V2RankingItem[] {
  const rejectedIds = new Set(state.exposure.session_rejected_restaurants);
  const rejectedCategories = new Set(state.exposure.rejected_categories);
  return ranking.filter((item) => !rejectedIds.has(item.restaurant.id)
    && !rejectedCategories.has(item.restaurant.specific_category)
    && isFinalUsableCandidate(item.restaurant as RecommendationRestaurant)
    && isWithinSoftConstraints(item.restaurant as RecommendationRestaurant, state.soft_constraints));
}

export function selectRecommendationWindow(
  ranking: V2RankingItem[],
  state: RecommendationSessionState,
): { candidates: V2RankingItem[]; version: number; recovery_level: RecoveryLevel | null } {
  const rejectedIds = new Set(state.exposure.session_rejected_restaurants);
  const rejectedCategories = new Set(state.exposure.rejected_categories);
  const categoryEligible = ranking.filter((item) =>
    !rejectedCategories.has(item.restaurant.specific_category)
    && isFinalUsableCandidate(item.restaurant as RecommendationRestaurant)
    && isWithinSoftConstraints(item.restaurant as RecommendationRestaurant, state.soft_constraints));
  const exposed = state.exposure.restaurant_exposure_count;
  let version = Math.max(1, state.window.version);
  while ((version - 1) * state.window.size < categoryEligible.length) {
    const start = (version - 1) * state.window.size;
    const candidates = categoryEligible.slice(start, start + state.window.size)
      .filter((item) => !rejectedIds.has(item.restaurant.id) && !exposed[item.restaurant.id]);
    if (candidates.length) {
      return {
        candidates,
        version,
        recovery_level: version === state.window.version ? "window" : "full_pool",
      };
    }
    version += 1;
  }
  const anyUnseen = categoryEligible.filter((item) =>
    !rejectedIds.has(item.restaurant.id) && !exposed[item.restaurant.id]);
  return {
    candidates: anyUnseen,
    version,
    recovery_level: anyUnseen.length ? "full_pool" : null,
  };
}

export function diversityRerank(args: {
  base_ranking: V2RankingItem[];
  state: RecommendationSessionState;
  session_id: string;
  meal_fit_mode: MealFitMode;
  explicit_category: boolean;
  limit?: number;
}): {
  ranking: RecommendationRankingItem[];
  window_version: number;
  window_candidate_ids: string[];
  recovery_level: RecoveryLevel | null;
  unseen_full_pool_count: number;
} {
  const selection = selectRecommendationWindow(args.base_ranking, args.state);
  const topBaseScore = selection.candidates[0]?.score.total ?? 0;
  const contributions = selection.candidates.map((item) => {
    const restaurant = item.restaurant as RecommendationRestaurant;
    const restaurantExposure = args.state.exposure.restaurant_exposure_count[restaurant.id] ?? 0;
    const brandExposure = args.state.exposure.brand_exposure_count[brandKey(restaurant.name)] ?? 0;
    const categoryExposure = args.state.exposure.category_exposure_count[restaurant.specific_category] ?? 0;
    const latestFeedback = args.state.reject_history.at(-1);
    const keepCurrentDirection = latestFeedback?.feedback_dimension === "restaurant_only"
      && (latestFeedback.category === restaurant.specific_category
        || latestFeedback.cuisine_group === restaurant.cuisine_group);
    const restaurantPenalty = restaurantExposure > 0 ? 1 : 0;
    const brandPenalty = Math.min(0.18, brandExposure * 0.07);
    const categoryPenalty = keepCurrentDirection
      ? 0
      : Math.min(
        args.explicit_category ? 0.04 : 0.14,
        categoryExposure * (args.explicit_category ? 0.01 : 0.035),
      );
    const similarityPenalty = recentSimilarityPenalty(restaurant, args.state);
    const mealAdjustment = mealFitAdjustment(restaurant.meal_fit, args.meal_fit_mode);
    const withinExplorationRange = topBaseScore - item.score.total <= 0.12;
    const explorationBonus = withinExplorationRange && restaurantExposure === 0
      ? 0.025 + stableJitter(`${args.session_id}:${selection.version}:${restaurant.id}`) * 0.025
      : 0;
    const finalScore = item.score.total
      - restaurantPenalty
      - brandPenalty
      - categoryPenalty
      - similarityPenalty
      + mealAdjustment
      + explorationBonus
      + softConstraintAdjustment(restaurant, args.state.soft_constraints);
    const diversity: DiversityContribution = {
      restaurant_id: restaurant.id,
      base_score: round(item.score.total),
      restaurant_repeat_penalty: round(restaurantPenalty),
      brand_repeat_penalty: round(brandPenalty),
      category_similarity_penalty: round(categoryPenalty),
      recent_similarity_penalty: round(similarityPenalty),
      meal_fit_adjustment: round(mealAdjustment),
      exploration_bonus: round(explorationBonus),
      final_score: round(finalScore),
    };
    return { ...item, restaurant, diversity };
  }).sort((left, right) => right.diversity.final_score - left.diversity.final_score
    || left.restaurant.id.localeCompare(right.restaurant.id));

  const byId = new Map(contributions.map((item) => [item.restaurant.id, item]));
  const guarded = enforceMealFitTop(
    contributions.map((item) => item.restaurant.id),
    new Map(contributions.map((item) => [item.restaurant.id, item.restaurant])),
    args.meal_fit_mode,
  );
  const ranking = guarded.ids.map((id) => byId.get(id)).filter((item): item is RecommendationRankingItem => Boolean(item))
    .slice(0, args.limit ?? 5)
    .map((item, index) => ({ ...item, rank: index + 1 }));
  const rejectedIds = new Set(args.state.exposure.session_rejected_restaurants);
  const unseenFullPoolCount = args.base_ranking.filter((item) =>
    !rejectedIds.has(item.restaurant.id)
    && !(args.state.exposure.restaurant_exposure_count[item.restaurant.id] ?? 0)
    && isFinalUsableCandidate(item.restaurant as RecommendationRestaurant)
    && isWithinSoftConstraints(item.restaurant as RecommendationRestaurant, args.state.soft_constraints)).length;
  return {
    ranking,
    window_version: selection.version,
    window_candidate_ids: selection.candidates.map((item) => item.restaurant.id),
    recovery_level: selection.recovery_level,
    unseen_full_pool_count: unseenFullPoolCount,
  };
}

export function canRelaxSoftConstraints(state: RecommendationSessionState): boolean {
  const soft = state.soft_constraints;
  if (soft.relaxation_level >= MAX_SOFT_RELAXATION_LEVEL) return false;
  return soft.budget_max !== null || soft.distance_max !== null;
}

export function relaxSoftConstraints(state: RecommendationSessionState): RecommendationSessionState {
  if (!canRelaxSoftConstraints(state)) return state;
  const level = state.soft_constraints.relaxation_level + 1;
  const hasBudget = state.soft_constraints.budget_max !== null;
  const hasDistance = state.soft_constraints.distance_max !== null;
  const relaxBudget = hasBudget && (level === 1 || !hasDistance);
  const relaxDistance = hasDistance && (level === 2 || !hasBudget);
  return {
    ...state,
    soft_constraints: {
      budget_max: relaxBudget && state.soft_constraints.budget_max !== null
        ? Math.round(state.soft_constraints.budget_max * (level === 1 ? 1.5 : 2))
        : state.soft_constraints.budget_max,
      distance_max: relaxDistance && state.soft_constraints.distance_max !== null
        ? Math.min(3000, Math.round(state.soft_constraints.distance_max * (level === 1 ? 1.5 : 2)))
        : state.soft_constraints.distance_max,
      relaxation_level: level,
    },
    recovery_level: "soft_relaxation",
    recommendation_state: {
      type: "recovering",
      level: "soft_relaxation",
      message: relaxBudget && !relaxDistance
        ? "我先保留你的主要要求，把预算稍微放宽一点。"
        : relaxDistance && !relaxBudget
          ? hasBudget
            ? "预算先不动，再把距离稍微放宽一点。"
            : "我先保留你的主要要求，把距离稍微放宽一点。"
          : "我先保留你的主要要求，把预算和距离稍微放宽一点。",
    },
  };
}

export function restoreRejected(state: RecommendationSessionState): RecommendationSessionState {
  return {
    ...state,
    exposure: {
      ...state.exposure,
      restaurant_exposure_count: {},
      session_rejected_restaurants: [],
      rejected_categories: [],
    },
    window: { ...state.window, version: 1, candidate_ids: [] },
    empty_reason: null,
    recovery_level: "full_pool",
    recommendation_state: {
      type: "recovering",
      level: "full_pool",
      message: "重新看看刚才错过的。",
    },
  };
}
