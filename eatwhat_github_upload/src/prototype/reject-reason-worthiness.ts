import type { PrototypeRestaurant } from "./types.ts";
import type { CandidateSupplySummary } from "../restaurant-supply-summary.ts";
import { supplyCuisineLabel } from "../restaurant-supply-summary.ts";
import {
  contextValue,
  type ContextDimension,
  type UserContext,
} from "./user-context.ts";
import type { RejectReason } from "./recommendation.ts";

export type FeedbackDimension =
  | "restaurant_only"
  | "category"
  | "staple_food"
  | "taste"
  | "price"
  | "distance"
  | "meal_weight"
  | "scene"
  | "novelty"
  | "diversify"
  | "free_text";

export type FeedbackRestaurant = Pick<
  PrototypeRestaurant,
  | "id"
  | "name"
  | "distance"
  | "cost"
  | "specific_category"
  | "cuisine_group"
  | "meal_type"
  | "tags"
  | "rating"
> & Pick<PrototypeRestaurant, "meal_fit">;

export type FeedbackHistoryEntry = {
  restaurant_id: string;
  category: string | null;
  cuisine_group: string | null;
  action: RejectReason;
  dimension: FeedbackDimension | null;
  value: string | null;
};

export type FeedbackOption = {
  id: string;
  label: string;
  description?: string;
  dimension: FeedbackDimension;
  value: string;
  action: RejectReason;
  target_candidate_ids: string[];
  target_count: number;
};

export type FeedbackDimensionCandidate = {
  id: string;
  dimension: FeedbackDimension;
  label: string;
  description?: string;
  value: string;
  action: RejectReason;
  applicable: boolean;
  restaurant_feature_significance: number;
  remaining_supply_separation: number;
  expected_ranking_impact: number;
  history_novelty: number;
  score: number;
  evidence: string[];
  target_candidate_ids: string[];
  target_count: number;
  selected: boolean;
  rejected_reason: string | null;
  removed_by_asked_dimensions: boolean;
  removed_by_supply_validation: boolean;
  removed_by_history: boolean;
};

export type RemainingFeedbackSupply = {
  total: number;
  category_distribution: Record<string, number>;
  price_distribution: Record<string, number>;
  distance_distribution: Record<string, number>;
  meal_type_distribution: Record<string, number>;
  staple_distribution: Record<string, number>;
  taste_distribution: Record<string, number>;
};

export type FeedbackQuestionInput = {
  currentRestaurant: FeedbackRestaurant;
  userPreferences: UserContext;
  interactionHistory: {
    asked_dimensions: ReadonlyArray<ContextDimension>;
    feedback: ReadonlyArray<FeedbackHistoryEntry>;
    recommended_restaurant_ids: ReadonlyArray<string>;
  };
  remainingCandidates: ReadonlyArray<FeedbackRestaurant>;
  remainingSupplySummary?: CandidateSupplySummary | null;
};

export type FeedbackNextAction = "RECOMMEND" | "ASK" | "EXPAND";

export type FeedbackDecisionContext = {
  feedback?: Pick<FeedbackOption, "dimension" | "value" | "target_count"> | null;
  free_text?: string | null;
  parsed_signal_count?: number;
  feedback_question_shown: boolean;
  fresh_unshown_count: number;
  recall_complete: boolean;
};

export type FeedbackRecommendationChange = {
  title: string;
  detail: string;
};

export type FeedbackQuestion = {
  title: string;
  subtitle?: string;
  options: FeedbackOption[];
  detected_attributes: string[];
  already_asked: ContextDimension[];
  recent_feedback: FeedbackHistoryEntry[];
  remaining_supply: RemainingFeedbackSupply;
  candidate_dimensions: FeedbackDimensionCandidate[];
  selected_dimensions: FeedbackDimension[];
  generation_debug: {
    generated_options: string[];
    removed_by_asked_dimensions: string[];
    removed_by_supply_validation: string[];
    options_after_filter: string[];
    backfilled_options: string[];
    final_options: string[];
  };
};

const VAGUE_FEEDBACK =
  /^(?:就是)?(?:没感觉|不太对|说不上来|不喜欢|不想吃(?:这个|这家)?|不合适|换一个|换一家)$/u;

export function decideNextAction(
  context: FeedbackDecisionContext,
): FeedbackNextAction {
  if (context.fresh_unshown_count <= 0) return "EXPAND";
  if (!context.recall_complete && context.fresh_unshown_count < 3) return "EXPAND";
  if (!context.feedback) return "ASK";
  if (context.feedback.dimension !== "free_text") return "RECOMMEND";
  if (context.feedback_question_shown) return "RECOMMEND";
  if ((context.parsed_signal_count ?? 0) > 0) return "RECOMMEND";
  const text = context.free_text?.trim() ?? "";
  return !text || VAGUE_FEEDBACK.test(text) ? "ASK" : "RECOMMEND";
}

export function feedbackAcknowledgement(
  option: Pick<FeedbackOption, "dimension" | "value" | "label">,
): string {
  if (option.dimension === "price") return "收到，这轮往实惠一点找。";
  if (option.dimension === "distance") return "好，这次优先找更近的。";
  if (option.dimension === "restaurant_only") return "明白，口味不变，只换店。";
  if (option.dimension === "diversify") return "行，这次直接换个方向。";
  if (option.dimension === "meal_weight" && option.value === "lighter") {
    return "好，这次往轻一点找。";
  }
  if (option.dimension === "meal_weight") return "好，这次找更满足一点的。";
  if (option.dimension === "staple_food") return "明白，这次换个主食。";
  if (option.dimension === "taste") return "收到，这次换个味道。";
  if (option.dimension === "category") return "行，这次避开刚才的方向。";
  if (option.dimension === "scene") return "明白，这次按用餐场景重排。";
  if (option.dimension === "novelty") return "好，这次优先看没出现过的。";
  return `收到，按“${option.label}”重新找。`;
}

export function feedbackRecommendationChange(args: {
  previous: FeedbackRestaurant;
  next: FeedbackRestaurant;
  feedback: FeedbackOption;
}): FeedbackRecommendationChange | null {
  const { previous, next, feedback } = args;
  const matchedTarget = feedback.target_candidate_ids.includes(next.id);
  if (!matchedTarget) return null;

  if (feedback.dimension === "price"
    && previous.cost !== null
    && next.cost !== null
    && next.cost < previous.cost) {
    return {
      title: "这家更实惠",
      detail: `人均从 ¥${Math.round(previous.cost)} 降到 ¥${Math.round(next.cost)}。`,
    };
  }
  if (feedback.dimension === "distance"
    && previous.distance !== null
    && next.distance !== null
    && next.distance < previous.distance) {
    return {
      title: "这家更近",
      detail: `距离从 ${Math.round(previous.distance)}m 缩短到 ${Math.round(next.distance)}m。`,
    };
  }
  if (feedback.dimension === "restaurant_only"
    && next.specific_category === previous.specific_category) {
    return {
      title: "口味不变，只换了家店",
      detail: `继续看${foodDirectionLabel(previous)}，但排除了刚才那家。`,
    };
  }
  if (feedback.dimension === "restaurant_only"
    && next.cuisine_group === previous.cuisine_group) {
    return {
      title: "方向不变，只换了家店",
      detail: `继续看${supplyCuisineLabel(previous.cuisine_group)}，从${foodDirectionLabel(previous)}换到${foodDirectionLabel(next)}。`,
    };
  }
  if ((feedback.dimension === "category" || feedback.dimension === "diversify")
    && (next.specific_category !== previous.specific_category
      || next.cuisine_group !== previous.cuisine_group)) {
    return {
      title: "这次换了个方向",
      detail: `从${foodDirectionLabel(previous)}换到${foodDirectionLabel(next)}。`,
    };
  }
  if (["staple_food", "taste", "meal_weight", "scene", "novelty"]
    .includes(feedback.dimension)) {
    return {
      title: `这次按“${feedback.label}”重排`,
      detail: `${next.specific_category}是剩余供给里更贴近这个方向的选择。`,
    };
  }
  return null;
}

export function applyFeedbackRankingAdjustment<
  T extends {
    rank: number;
    restaurant: { id: string };
    score: { total: number };
  },
>(
  ranking: ReadonlyArray<T>,
  targetCandidateIds: ReadonlyArray<string>,
  feedback?: Pick<FeedbackOption, "dimension" | "value">,
): T[] {
  const targets = new Set(targetCandidateIds);
  if (!targets.size) return [...ranking];
  const matchedCount = ranking.filter((item) => targets.has(item.restaurant.id)).length;
  if (matchedCount < MIN_TARGET_COUNT || matchedCount >= ranking.length) {
    return [...ranking];
  }
  return ranking
    .map((item) => {
      const isTarget = targets.has(item.restaurant.id);
      const directional = feedback !== undefined
        && feedback.dimension !== "free_text";
      const total = directional
        ? isTarget
          ? 0.58 + item.score.total * 0.42
          : item.score.total * 0.58
        : item.score.total + (isTarget ? 0.08 : -0.015);
      return {
        ...item,
        score: {
          ...item.score,
          total: Math.max(0, Math.min(1, total)),
        },
      };
    })
    .sort((left, right) =>
      right.score.total - left.score.total
      || left.restaurant.id.localeCompare(right.restaurant.id))
    .map((item, index) => ({ ...item, rank: index + 1 }));
}

type Staple = "rice" | "noodle" | "none";
type Weight = "light" | "hearty" | "neutral";
type Taste = "heavy" | "mild" | "neutral";

type RestaurantTraits = {
  staple: Staple;
  weight: Weight;
  taste: Taste;
  warm: boolean;
  hotpot: boolean;
  solo_friendly: boolean;
  evidence: string[];
};

const MAX_DYNAMIC_OPTIONS = 3;
const MIN_TARGET_COUNT = 1;
const MIN_FEEDBACK_SCORE = 0.1;

const RICE_EVIDENCE = /盖饭|焖鸡|煲仔|炒饭|米饭|便当|卤肉饭|鸡公煲|饭堂|饭馆/iu;
const NOODLE_EVIDENCE = /面馆|拉面|小面|拌面|刀削面|米线|米粉|河粉|馄饨|饺子|粉面|粉店/iu;
const LIGHT_EVIDENCE = /轻食|沙拉|poke|三明治|低卡|健康餐/iu;
const HEARTY_EVIDENCE = /火锅|烧烤|烤肉|盖饭|焖鸡|麻辣烫|炸鸡|汉堡|牛排|大盘鸡|烤鱼/iu;
const HEAVY_EVIDENCE = /麻辣|香辣|重辣|川湘|川菜|湘菜|火锅|烧烤|烤肉|炸|油焖|干锅/iu;
const MILD_EVIDENCE = /清淡|粤菜|粥|汤|轻食|沙拉|素食|蒸|炖/iu;
const WARM_EVIDENCE = /火锅|汤|面|粉|馄饨|粥|煲|炖|麻辣烫|热菜|砂锅/iu;
const COLD_EVIDENCE = /沙拉|轻食|刺身|寿司|冷面|冰|凉菜/iu;
const HOTPOT_EVIDENCE = /火锅|串串|涮|麻辣烫/iu;

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function median(values: number[]): number | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function evidenceText(restaurant: FeedbackRestaurant): string {
  return [
    restaurant.name,
    restaurant.specific_category,
    restaurant.meal_type,
    ...restaurant.tags,
    ...(restaurant.meal_fit?.semantic_tags ?? []),
    ...(restaurant.meal_fit?.evidence ?? []),
  ].join("|");
}

function traitsFor(restaurant: FeedbackRestaurant): RestaurantTraits {
  const text = evidenceText(restaurant);
  const staple: Staple = RICE_EVIDENCE.test(text)
    ? "rice"
    : NOODLE_EVIDENCE.test(text)
      ? "noodle"
      : "none";
  const mealType = restaurant.meal_fit?.meal_type;
  const weight: Weight = mealType === "light_meal" || LIGHT_EVIDENCE.test(text)
    ? "light"
    : HEARTY_EVIDENCE.test(text)
      || (restaurant.meal_fit?.goal_fit.satisfying ?? 0) >= 0.72
      ? "hearty"
      : "neutral";
  const taste: Taste = HEAVY_EVIDENCE.test(text)
    ? "heavy"
    : MILD_EVIDENCE.test(text)
      ? "mild"
      : "neutral";
  const evidence = [
    `category:${restaurant.specific_category}`,
    staple !== "none" ? `staple:${staple}` : null,
    weight !== "neutral" ? `meal_weight:${weight}` : null,
    taste !== "neutral" ? `taste:${taste}` : null,
    restaurant.cost !== null ? `cost:${Math.round(restaurant.cost)}` : null,
    restaurant.distance !== null ? `distance:${Math.round(restaurant.distance)}` : null,
  ].filter((item): item is string => Boolean(item));
  return {
    staple,
    weight,
    taste,
    warm: WARM_EVIDENCE.test(text) && !COLD_EVIDENCE.test(text),
    hotpot: HOTPOT_EVIDENCE.test(text),
    solo_friendly: (restaurant.meal_fit?.party_fit.solo ?? 0) >= 0.65
      || restaurant.meal_fit?.semantic_tags.includes("quick_solo") === true,
    evidence,
  };
}

function countBy<T>(items: ReadonlyArray<T>, key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const value = key(item);
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

function summarizeRemaining(candidates: ReadonlyArray<FeedbackRestaurant>): RemainingFeedbackSupply {
  return {
    total: candidates.length,
    category_distribution: countBy(candidates, (candidate) =>
      supplyCuisineLabel(candidate.specific_category)),
    price_distribution: countBy(candidates, (candidate) => {
      if (candidate.cost === null) return "unknown";
      if (candidate.cost <= 40) return "lte_40";
      if (candidate.cost <= 70) return "40_70";
      if (candidate.cost <= 100) return "70_100";
      return "gt_100";
    }),
    distance_distribution: countBy(candidates, (candidate) => {
      if (candidate.distance === null) return "unknown";
      if (candidate.distance <= 500) return "lte_500m";
      if (candidate.distance <= 1000) return "500m_1km";
      return "gt_1km";
    }),
    meal_type_distribution: countBy(candidates, (candidate) =>
      candidate.meal_fit?.meal_type ?? candidate.meal_type ?? "unknown"),
    staple_distribution: countBy(candidates, (candidate) => traitsFor(candidate).staple),
    taste_distribution: countBy(candidates, (candidate) => traitsFor(candidate).taste),
  };
}

function supplySeparation(targetCount: number, total: number): number {
  if (targetCount < MIN_TARGET_COUNT || total <= 0) return 0;
  const share = targetCount / total;
  const partition = 1 - Math.abs(0.5 - share) * 2;
  return Math.min(1, targetCount / 5) * (0.6 + 0.4 * Math.max(0, partition));
}

function historyNovelty(
  input: FeedbackQuestionInput,
  dimension: FeedbackDimension,
  value: string,
): number {
  const recent = input.interactionHistory.feedback.slice(-5);
  const sameValueIndex = [...recent].reverse().findIndex((entry) =>
    entry.dimension === dimension && entry.value === value);
  if (sameValueIndex === 0) return 0;
  if (sameValueIndex > 0) return 0.18;
  const sameDimensionIndex = [...recent].reverse().findIndex((entry) =>
    entry.dimension === dimension);
  if (sameDimensionIndex === 0) return 0.2;
  if (sameDimensionIndex > 0) return 0.55;
  return 1;
}

function knownOrAsked(
  input: FeedbackQuestionInput,
  feedbackDimension: FeedbackDimension,
): boolean {
  const asked = new Set(input.interactionHistory.asked_dimensions);
  if (feedbackDimension === "price") {
    return contextValue(input.userPreferences, "budget") !== null || asked.has("budget");
  }
  if (feedbackDimension === "distance") {
    return contextValue(input.userPreferences, "distance_tolerance") !== null
      || asked.has("distance_tolerance");
  }
  if (feedbackDimension === "scene") {
    return contextValue(input.userPreferences, "party_size") !== null
      || contextValue(input.userPreferences, "scene") !== null
      || asked.has("party_size")
      || asked.has("scene");
  }
  if (feedbackDimension === "meal_weight") {
    return contextValue(input.userPreferences, "meal_goal") !== null
      || contextValue(input.userPreferences, "hunger") !== null
      || asked.has("meal_goal")
      || asked.has("hunger");
  }
  if (feedbackDimension === "taste") {
    return contextValue(input.userPreferences, "avoid_preferences") !== null
      || asked.has("avoid_preferences");
  }
  if (feedbackDimension === "novelty") {
    return contextValue(input.userPreferences, "novelty_preference") !== null
      || asked.has("novelty_preference");
  }
  return false;
}

function candidate(args: {
  input: FeedbackQuestionInput;
  id: string;
  dimension: FeedbackDimension;
  label: string;
  description?: string;
  value: string;
  action: RejectReason;
  targets: ReadonlyArray<FeedbackRestaurant>;
  feature: number;
  impact: number;
  evidence: string[];
  conflict?: boolean;
  historyNoveltyOverride?: number;
}): FeedbackDimensionCandidate {
  const targetIds = [...new Set(args.targets.map((item) => item.id))];
  const separation = supplySeparation(targetIds.length, args.input.remainingCandidates.length);
  const novelty = args.historyNoveltyOverride
    ?? historyNovelty(args.input, args.dimension, args.value);
  const known = knownOrAsked(args.input, args.dimension);
  const removedBySupply = targetIds.length < MIN_TARGET_COUNT;
  const removedByHistory = novelty === 0;
  const applicable = !args.conflict && !known && !removedBySupply && !removedByHistory;
  const score = applicable
    ? args.feature * separation * args.impact * novelty
    : -1;
  return {
    id: args.id,
    dimension: args.dimension,
    label: args.label,
    description: args.description,
    value: args.value,
    action: args.action,
    applicable,
    restaurant_feature_significance: round(args.feature),
    remaining_supply_separation: round(separation),
    expected_ranking_impact: round(args.impact),
    history_novelty: round(novelty),
    score: round(score),
    evidence: [
      ...args.evidence,
      `target_candidates:${targetIds.length}`,
      known ? "rejected:already_known_or_asked" : null,
      novelty === 0 ? "rejected:recently_used" : null,
      targetIds.length < MIN_TARGET_COUNT ? "rejected:insufficient_remaining_supply" : null,
    ].filter((item): item is string => Boolean(item)),
    target_candidate_ids: targetIds,
    target_count: targetIds.length,
    selected: false,
    removed_by_asked_dimensions: known,
    removed_by_supply_validation: removedBySupply,
    removed_by_history: removedByHistory,
    rejected_reason: applicable
      ? null
      : known
        ? "already_known_or_asked"
        : removedByHistory
          ? "recently_used"
          : removedBySupply
            ? "insufficient_remaining_supply"
            : "conflicts_with_context",
  };
}

function categoryLabel(restaurant: FeedbackRestaurant): string {
  return supplyCuisineLabel(restaurant.specific_category);
}

function foodDirectionLabel(restaurant: FeedbackRestaurant): string {
  const text = evidenceText(restaurant);
  if (/涮肉/iu.test(text)) return "涮肉";
  if (/麻辣烫/iu.test(text)) return "麻辣烫";
  if (/烤肉/iu.test(text)) return "烤肉";
  if (/烧烤|烤串/iu.test(text)) return "烧烤";
  return categoryLabel(restaurant);
}

function consecutiveSameCuisine(input: FeedbackQuestionInput): number {
  const group = input.currentRestaurant.cuisine_group;
  let count = 0;
  for (let index = input.interactionHistory.feedback.length - 1; index >= 0; index -= 1) {
    if (input.interactionHistory.feedback[index].cuisine_group === group) count += 1;
    else break;
  }
  return count;
}

function titleFor(input: FeedbackQuestionInput, traits: RestaurantTraits): {
  title: string;
  subtitle: string;
} {
  const rejectCount = input.interactionHistory.feedback.length;
  const sameCuisine = consecutiveSameCuisine(input);
  const lastFeedback = input.interactionHistory.feedback.at(-1);
  const lastRejectedCategory = lastFeedback?.dimension === "category"
    && (lastFeedback.value === "change"
      || lastFeedback.value?.startsWith("exclude_group:") === true);
  const categoryEscalation = sameCuisine >= 2
    || (sameCuisine >= 1 && lastRejectedCategory);
  const category = categoryLabel(input.currentRestaurant);
  if (categoryEscalation) {
    return {
      title: `看起来今天不太想吃${category}？`,
      subtitle: "我会避开前面反复出现的方向。",
    };
  }
  if (traits.hotpot) {
    return {
      title: `${rejectCount ? "这次" : "今天"}不想吃${foodDirectionLabel(input.currentRestaurant)}，是哪种感觉？`,
      subtitle: rejectCount >= 4
        ? "结合前面的反馈，这次只保留还能改变结果的方向。"
        : "选一个最接近的，我直接重新排。",
    };
  }
  if (traits.weight === "light") {
    return {
      title: `${foodDirectionLabel(input.currentRestaurant)}哪里不太对？`,
      subtitle: "附近有别的真实选择可以接住你的偏好。",
    };
  }
  if (traits.staple === "noodle") {
    return {
      title: "这碗面哪里没戳中？",
      subtitle: "我会沿着剩余供给换个方向。",
    };
  }
  return {
    title: `${foodDirectionLabel(input.currentRestaurant)}哪里不太对？`,
    subtitle: rejectCount >= 4
      ? "结合前面的反馈，这次只保留还能改变结果的方向。"
      : "告诉我一点，我下一家会挑得更准。",
  };
}

function optionFrom(candidateValue: FeedbackDimensionCandidate): FeedbackOption {
  return {
    id: candidateValue.id,
    label: candidateValue.label,
    description: candidateValue.description,
    dimension: candidateValue.dimension,
    value: candidateValue.value,
    action: candidateValue.action,
    target_candidate_ids: candidateValue.target_candidate_ids,
    target_count: candidateValue.target_count,
  };
}

export function generateFeedbackQuestion(input: FeedbackQuestionInput): FeedbackQuestion {
  const currentTraits = traitsFor(input.currentRestaurant);
  const remaining = input.remainingCandidates.filter((candidateValue) =>
    candidateValue.id !== input.currentRestaurant.id);
  const traits = new Map(remaining.map((item) => [item.id, traitsFor(item)]));
  const values: FeedbackDimensionCandidate[] = [];
  const add = (value: FeedbackDimensionCandidate) => values.push(value);
  const byTrait = (test: (trait: RestaurantTraits, item: FeedbackRestaurant) => boolean) =>
    remaining.filter((item) => test(traits.get(item.id)!, item));

  const costs = remaining.flatMap((item) => item.cost === null ? [] : [item.cost]);
  const medianCost = median(costs);
  if (input.currentRestaurant.cost !== null && medianCost !== null
    && input.currentRestaurant.cost >= Math.max(100, medianCost * 1.3)
    && input.currentRestaurant.cost - medianCost >= 30) {
    const cheaper = remaining.filter((item) =>
      item.cost !== null
      && item.cost <= Math.min(input.currentRestaurant.cost! * 0.75, medianCost));
    add(candidate({
      input,
      id: "price_lower",
      dimension: "price",
      label: "有点贵",
      description: "换个更划算的",
      value: "lower",
      action: "too_expensive",
      targets: cheaper,
      feature: 0.95,
      impact: 0.9,
      evidence: [
        `current_cost:${Math.round(input.currentRestaurant.cost)}`,
        `remaining_median:${Math.round(medianCost)}`,
      ],
    }));
  }

  const distances = remaining.flatMap((item) => item.distance === null ? [] : [item.distance]);
  const medianDistance = median(distances);
  if (input.currentRestaurant.distance !== null && medianDistance !== null
    && input.currentRestaurant.distance >= 1000
    && input.currentRestaurant.distance >= medianDistance * 1.5
    && input.currentRestaurant.distance - medianDistance >= 350) {
    const nearer = remaining.filter((item) =>
      item.distance !== null
      && item.distance <= Math.min(800, input.currentRestaurant.distance! * 0.6));
    add(candidate({
      input,
      id: "distance_nearer",
      dimension: "distance",
      label: "有点远",
      description: "找个近一点的",
      value: "nearer",
      action: "too_far",
      targets: nearer,
      feature: 0.95,
      impact: 0.9,
      evidence: [
        `current_distance:${Math.round(input.currentRestaurant.distance)}`,
        `remaining_median:${Math.round(medianDistance)}`,
      ],
    }));
  }

  if (currentTraits.staple === "rice") {
    add(candidate({
      input,
      id: "staple_no_rice",
      dimension: "staple_food",
      label: "今天不想吃米饭",
      description: "换点面、粉、馄饨",
      value: "avoid_rice",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.staple === "noodle"),
      feature: 0.95,
      impact: 0.85,
      evidence: ["current_staple:rice"],
    }));
  } else if (currentTraits.staple === "noodle") {
    add(candidate({
      input,
      id: "staple_no_noodles",
      dimension: "staple_food",
      label: "不想吃面",
      description: "换成米饭或别的主食",
      value: "avoid_noodles",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.staple === "rice"),
      feature: 0.95,
      impact: 0.85,
      evidence: ["current_staple:noodle"],
    }));
  }

  if (currentTraits.weight === "hearty") {
    add(candidate({
      input,
      id: "meal_weight_lighter",
      dimension: "meal_weight",
      label: "想吃轻一点",
      description: "换个没这么顶饱的",
      value: "lighter",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.weight === "light"),
      feature: 0.85,
      impact: 0.75,
      evidence: ["current_meal_weight:hearty"],
    }));
  } else if (currentTraits.weight === "light") {
    add(candidate({
      input,
      id: "meal_weight_satisfying",
      dimension: "meal_weight",
      label: "怕吃不饱",
      description: "换个更扎实、更满足的",
      value: "more_satisfying",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.weight === "hearty"),
      feature: 0.92,
      impact: 0.82,
      evidence: ["current_meal_weight:light"],
    }));
    add(candidate({
      input,
      id: "temperature_warmer",
      dimension: "taste",
      label: "想吃点热乎的",
      description: "换成汤面、热菜或火锅",
      value: "warmer",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.warm),
      feature: 0.82,
      impact: 0.74,
      evidence: ["current_meal_weight:light", "target_temperature:warm"],
    }));
  }

  if (currentTraits.taste === "heavy") {
    add(candidate({
      input,
      id: "taste_milder",
      dimension: "taste",
      label: "今天不想吃这么重",
      description: "换个清爽、温和一点的",
      value: "milder",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.taste === "mild" || trait.weight === "light"),
      feature: 0.9,
      impact: 0.8,
      evidence: ["current_taste:heavy"],
    }));
  } else if (currentTraits.taste === "mild") {
    add(candidate({
      input,
      id: "taste_more_flavor",
      dimension: "taste",
      label: "想换点更有味道的",
      description: "附近有更浓郁的选择",
      value: "more_flavor",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.taste === "heavy"),
      feature: 0.78,
      impact: 0.7,
      evidence: ["current_taste:mild"],
    }));
  } else {
    add(candidate({
      input,
      id: "taste_more_flavor",
      dimension: "taste",
      label: "想换点更有味道的",
      description: "附近有更浓郁的选择",
      value: "more_flavor",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.taste === "heavy"),
      feature: 0.55,
      impact: 0.64,
      evidence: ["current_taste:neutral", "target_taste:heavy"],
    }));
  }

  if (currentTraits.hotpot && !knownOrAsked(input, "scene")) {
    add(candidate({
      input,
      id: "scene_solo_easier",
      dimension: "scene",
      label: "一个人吃不太方便",
      description: "换成更适合单人吃的",
      value: "solo_easier",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.solo_friendly),
      feature: 0.82,
      impact: 0.72,
      evidence: ["current_type:hotpot"],
    }));
  }
  const refined = input.currentRestaurant.meal_fit?.semantic_tags.includes("refined") === true
    || (input.currentRestaurant.meal_fit?.goal_fit.ritual ?? 0) >= 0.65;
  if (refined && !knownOrAsked(input, "scene")) {
    add(candidate({
      input,
      id: "scene_simpler",
      dimension: "scene",
      label: "想吃简单一点",
      description: "换成更轻松、更省事的",
      value: "simpler",
      action: "not_this_restaurant",
      targets: byTrait((trait) => trait.solo_friendly),
      feature: 0.72,
      impact: 0.68,
      evidence: ["current_scene:refined", "target_scene:quick_solo"],
    }));
  }

  const sameCuisineRejects = consecutiveSameCuisine(input);
  const lastFeedback = input.interactionHistory.feedback.at(-1);
  const lastRejectedCategory = lastFeedback?.dimension === "category"
    && (lastFeedback.value === "change"
      || lastFeedback.value?.startsWith("exclude_group:") === true);
  const categoryEscalation = sameCuisineRejects >= 2
    || (sameCuisineRejects >= 1 && lastRejectedCategory);
  const outsideCategory = remaining.filter((item) =>
    item.specific_category !== input.currentRestaurant.specific_category);
  const outsideCuisineGroup = remaining.filter((item) =>
    item.cuisine_group !== input.currentRestaurant.cuisine_group);
  const categoryCounts = Object.entries(countBy(remaining, (item) => item.specific_category))
    .filter(([category]) =>
      category !== input.currentRestaurant.specific_category
      && category !== "其他餐饮")
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN"));
  add(candidate({
    input,
    id: "category_avoid_current",
    dimension: "category",
    label: `今天不想吃${foodDirectionLabel(input.currentRestaurant)}`,
    description: "换个其他吃法",
    value: `avoid:${input.currentRestaurant.specific_category}`,
    action: "not_this_category",
    targets: outsideCategory,
    feature: 0.88,
    impact: 0.84,
    evidence: [`current_direction:${foodDirectionLabel(input.currentRestaurant)}`],
  }));
  const recentCategoryFeedback = input.interactionHistory.feedback
    .slice(-2)
    .some((entry) => entry.dimension === "category");
  if (categoryEscalation) {
    add(candidate({
      input,
      id: "category_exclude_group",
      dimension: "category",
      label: "这类今天都不太想吃",
      description: "避开前面反复出现的方向",
      value: `exclude_group:${input.currentRestaurant.cuisine_group}`,
      action: "not_this_category",
      targets: outsideCuisineGroup,
      feature: 0.96,
      impact: 0.9,
      evidence: [`consecutive_same_cuisine_rejects:${sameCuisineRejects}`],
      historyNoveltyOverride: 0.75,
    }));
  } else if (!recentCategoryFeedback) {
    add(candidate({
      input,
      id: "category_change",
      dimension: "category",
      label: "想换种口味",
      description: "避开刚才这种味型",
      value: "change",
      action: "not_this_category",
      targets: outsideCategory,
      feature: 0.68,
      impact: 0.72,
      evidence: [`current_category:${input.currentRestaurant.specific_category}`],
    }));
  }

  const sameCategoryRemaining = remaining.filter((item) =>
    item.specific_category === input.currentRestaurant.specific_category);
  const sameCuisineRemaining = remaining.filter((item) =>
    item.cuisine_group === input.currentRestaurant.cuisine_group);
  const similarRemaining = sameCategoryRemaining.length
    ? sameCategoryRemaining
    : sameCuisineRemaining.length
      ? sameCuisineRemaining
      : remaining;
  const hasSimilarDirection = sameCategoryRemaining.length > 0
    || sameCuisineRemaining.length > 0;
  const similarDirectionLabel = sameCategoryRemaining.length
    ? foodDirectionLabel(input.currentRestaurant)
    : supplyCuisineLabel(input.currentRestaurant.cuisine_group);
  const recentRestaurantOnly = input.interactionHistory.feedback
    .slice(-2)
    .filter((entry) => entry.dimension === "restaurant_only").length;
  add(candidate({
    input,
    id: "restaurant_only",
    dimension: "restaurant_only",
    label: hasSimilarDirection
      ? `${similarDirectionLabel}可以，只换一家`
      : "只换一家，其他先不改",
    description: hasSimilarDirection ? "继续找类似的" : "保留刚才的要求",
    value: "reject_only",
    action: "not_this_restaurant",
    targets: similarRemaining,
    feature: Math.max(0.35, 0.7 - sameCuisineRejects * 0.2),
    impact: 0.6,
    evidence: [
      `same_category_remaining:${sameCategoryRemaining.length}`,
      `same_cuisine_remaining:${sameCuisineRemaining.length}`,
    ],
    conflict: categoryEscalation || recentRestaurantOnly >= 2,
  }));
  const diversifyTargets = outsideCuisineGroup.length
    ? outsideCuisineGroup
    : outsideCategory.length
      ? outsideCategory
      : remaining;
  add(candidate({
    input,
    id: "diversify",
    dimension: "diversify",
    label: outsideCategory.length ? "换个完全不一样的" : "换个其他吃法",
    description: categoryCounts.length
      ? `附近还有 ${categoryCounts.slice(0, 2).map(([category]) =>
        supplyCuisineLabel(category)).join(" / ")}`
      : "从剩余选择里换个方向",
    value: "diversify",
    action: "not_this_restaurant",
    targets: diversifyTargets,
    feature: 0.62,
    impact: 0.72,
    evidence: [`outside_cuisine_group:${outsideCuisineGroup.length}`],
  }));

  const priorAppearances = input.interactionHistory.recommended_restaurant_ids
    .filter((id) => id === input.currentRestaurant.id).length;
  if (priorAppearances > 1) {
    add(candidate({
      input,
      id: "novelty_seen_before",
      dimension: "novelty",
      label: "这家之前看过了",
      description: "优先换点新的",
      value: "prefer_new",
      action: "recently_ate",
      targets: remaining.filter((item) =>
        !input.interactionHistory.recommended_restaurant_ids.includes(item.id)),
      feature: 0.85,
      impact: 0.7,
      evidence: [`prior_appearances:${priorAppearances}`],
    }));
  }

  for (const [category, count] of categoryCounts.slice(0, 3)) {
    add(candidate({
      input,
      id: `category_prefer:${category}`,
      dimension: "category",
      label: `改吃${supplyCuisineLabel(category)}`,
      description: `附近还有 ${count} 家真实可选`,
      value: `prefer:${category}`,
      action: "not_this_restaurant",
      targets: remaining.filter((item) => item.specific_category === category),
      feature: 0.56,
      impact: 0.66,
      evidence: [`remaining_category:${category}:${count}`],
    }));
  }

  values.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  const selected: FeedbackDimensionCandidate[] = [];
  const selectedDimensions = new Set<FeedbackDimension>();
  const optionsAfterFilter = values.filter((value) =>
    value.applicable && value.score >= MIN_FEEDBACK_SCORE);
  for (const value of optionsAfterFilter) {
    if (selected.length >= MAX_DYNAMIC_OPTIONS) break;
    if (selectedDimensions.has(value.dimension)) continue;
    selected.push(value);
    selectedDimensions.add(value.dimension);
  }

  const backfilled: FeedbackDimensionCandidate[] = [];
  const canBackfill = (value: FeedbackDimensionCandidate): boolean =>
    !value.removed_by_asked_dimensions
    && !value.removed_by_supply_validation
    && value.rejected_reason !== "conflicts_with_context"
    && !selectedDimensions.has(value.dimension)
    && !selected.some((item) => item.id === value.id);
  const addBackfill = (value: FeedbackDimensionCandidate | undefined) => {
    if (!value || selected.length >= MAX_DYNAMIC_OPTIONS || !canBackfill(value)) return;
    selected.push(value);
    selectedDimensions.add(value.dimension);
    backfilled.push(value);
  };
  const attributeDimensions = new Set<FeedbackDimension>([
    "staple_food",
    "taste",
    "meal_weight",
    "scene",
    "novelty",
  ]);
  for (const value of values.filter((item) =>
    attributeDimensions.has(item.dimension) && !item.removed_by_history)) {
    addBackfill(value);
  }
  for (const id of [
    "restaurant_only",
    "category_avoid_current",
    "category_exclude_group",
    "category_change",
    "diversify",
  ]) {
    addBackfill(values.find((value) => value.id === id));
  }
  for (const value of values.filter((item) =>
    item.id.startsWith("category_prefer:"))) {
    addBackfill(value);
  }
  for (const value of values) {
    if (selected.length >= MAX_DYNAMIC_OPTIONS) break;
    addBackfill(value);
  }

  const selectedIds = new Set(selected.map((value) => value.id));
  const candidates = values.map((value) => ({
    ...value,
    selected: selectedIds.has(value.id),
    rejected_reason: selectedIds.has(value.id)
      ? null
      : value.rejected_reason ?? "lower_feedback_value",
  }));
  const fallback: FeedbackOption = {
    id: "free_text",
    label: "我自己说",
    description: "告诉我哪里不对",
    dimension: "free_text",
    value: "custom",
    action: "other",
    target_candidate_ids: remaining.map((item) => item.id),
    target_count: remaining.length,
  };
  const heading = titleFor(input, currentTraits);
  const finalOptions = [...selected.map(optionFrom), fallback];
  const debugLabel = (value: { id: string; label: string }) =>
    `${value.id}｜${value.label}`;

  return {
    ...heading,
    options: finalOptions,
    detected_attributes: [
      ...currentTraits.evidence,
      ...(input.remainingSupplySummary
        ? [`remaining_supply:${input.remainingSupplySummary.final_usable_count}`]
        : []),
    ],
    already_asked: [...new Set(input.interactionHistory.asked_dimensions)],
    recent_feedback: input.interactionHistory.feedback.slice(-5),
    remaining_supply: summarizeRemaining(remaining),
    candidate_dimensions: candidates,
    selected_dimensions: selected.map((value) => value.dimension),
    generation_debug: {
      generated_options: values.map(debugLabel),
      removed_by_asked_dimensions: values
        .filter((value) => value.removed_by_asked_dimensions)
        .map(debugLabel),
      removed_by_supply_validation: values
        .filter((value) => value.removed_by_supply_validation)
        .map(debugLabel),
      options_after_filter: optionsAfterFilter.map(debugLabel),
      backfilled_options: backfilled.map(debugLabel),
      final_options: finalOptions.map(debugLabel),
    },
  };
}
