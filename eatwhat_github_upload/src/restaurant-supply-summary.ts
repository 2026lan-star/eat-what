import type { PrototypeRestaurant } from "./prototype/types.ts";
import type { MealType } from "./restaurant-meal-fit.ts";
import type { DiningVenueType } from "./restaurant-venue-quality.ts";
import type { MealOccasion } from "./prototype/user-context.ts";

/**
 * Restaurant Semantic Aggregation → Candidate Supply Summary.
 *
 * Turns the Final Usable restaurant pool into a compact, model-free summary of
 * "what is actually worth eating nearby". Every number here is derived from real
 * POI taxonomy / tags / rating / restaurant profile — the model is never allowed
 * to invent distributions or cluster names.
 */

export const SUPPLY_QUALITY_TIERS = ["excellent", "good", "average", "unrated"] as const;
export type SupplyQualityTier = typeof SUPPLY_QUALITY_TIERS[number];

export type SupplyCluster = {
  key: string;
  label: string;
  count: number;
};

export type CandidateSupplySummary = {
  raw_count: number;
  final_usable_count: number;

  meal_type_distribution: Record<string, number>;
  cuisine_distribution: Record<string, number>;
  venue_distribution: Record<string, number>;
  quality_distribution: Record<SupplyQualityTier, number>;
  meal_occasion_distribution: Record<string, number>;

  top_cuisine_clusters: SupplyCluster[];
  high_quality_clusters: SupplyCluster[];
  scarce_supply: SupplyCluster[];

  /** True only when there is enough real evidence to describe the supply in words. */
  has_descriptive_evidence: boolean;
};

/**
 * Which meal occasions a restaurant can realistically serve, derived purely from
 * its resolved meal_type (real taxonomy). No guessing per-POI occasion.
 */
const MEAL_TYPE_TO_OCCASIONS: Record<MealType, MealOccasion[]> = {
  main_meal: ["lunch", "dinner"],
  light_meal: ["lunch", "dinner", "snack"],
  bakery: ["breakfast", "brunch", "afternoon_tea"],
  dessert: ["afternoon_tea", "snack"],
  coffee: ["brunch", "afternoon_tea"],
  beverage: ["afternoon_tea", "snack"],
  snack: ["snack", "late_night"],
  unknown: [],
};

/** Human labels for cuisine clusters shown on the home Supply Insight. */
const CUISINE_LABELS: Record<string, string> = {
  中式正餐: "中餐",
  异国料理: "异国菜",
  快餐轻食: "快餐简餐",
  咖啡饮品: "咖啡饮品",
  甜品烘焙: "甜品烘焙",
  中餐综合: "中餐",
  川湘云贵: "川湘菜",
  火锅: "火锅",
  粤闽菜: "粤菜",
  京味北方菜: "京味菜",
  海鲜: "海鲜",
  素食清真: "素食清真",
  地方特色: "地方特色",
  烧烤: "烤肉",
  日料: "日料",
  韩餐: "韩餐",
  西餐: "西餐",
  亚洲料理: "亚洲菜",
  其他异国料理: "异国菜",
  快餐简餐: "快餐简餐",
  轻食休闲: "轻食",
  咖啡: "咖啡",
  茶饮冷饮: "茶饮",
  烘焙甜品: "烘焙甜品",
  其他餐饮: "其他",
};

export function supplyCuisineLabel(category: string): string {
  return CUISINE_LABELS[category] ?? category;
}

function qualityTier(rating: number | null): SupplyQualityTier {
  if (rating === null) return "unrated";
  if (rating >= 4.5) return "excellent";
  if (rating >= 4.0) return "good";
  return "average";
}

function bump(map: Record<string, number>, key: string | null | undefined): void {
  if (!key) return;
  map[key] = (map[key] ?? 0) + 1;
}

function sortedClusters(
  distribution: Record<string, number>,
  labels: Record<string, string> = {},
): SupplyCluster[] {
  return Object.entries(distribution)
    .map(([key, count]) => ({ key, label: labels[key] ?? key, count }))
    .sort((a, b) => (b.count - a.count) || a.key.localeCompare(b.key));
}

export type SupplySummaryInput = {
  raw_count: number;
  usable: readonly PrototypeRestaurant[];
};

/** Empty summary for initial states / tests before any pool exists. */
export function emptyCandidateSupplySummary(): CandidateSupplySummary {
  return {
    raw_count: 0,
    final_usable_count: 0,
    meal_type_distribution: {},
    cuisine_distribution: {},
    venue_distribution: {},
    quality_distribution: { excellent: 0, good: 0, average: 0, unrated: 0 },
    meal_occasion_distribution: {},
    top_cuisine_clusters: [],
    high_quality_clusters: [],
    scarce_supply: [],
    has_descriptive_evidence: false,
  };
}

export function summarizeCandidateSupply(input: SupplySummaryInput): CandidateSupplySummary {
  const usable = input.usable;
  const meal_type_distribution: Record<string, number> = {};
  const cuisine_distribution: Record<string, number> = {};
  const venue_distribution: Record<string, number> = {};
  const meal_occasion_distribution: Record<string, number> = {};
  const quality_distribution: Record<SupplyQualityTier, number> = {
    excellent: 0,
    good: 0,
    average: 0,
    unrated: 0,
  };
  // High-quality (rating >= 4.5) grouped by cuisine, so we only claim
  // "good japanese nearby" when the good ones are actually japanese.
  const high_quality_by_cuisine: Record<string, number> = {};

  for (const restaurant of usable) {
    const mealType = (restaurant.meal_fit?.meal_type ?? "unknown") as MealType;
    const venueType = (restaurant.venue_profile?.venue_type ?? "unknown") as DiningVenueType;
    const cuisine = restaurant.specific_category || restaurant.cuisine_group || "其他餐饮";

    bump(meal_type_distribution, mealType);
    bump(cuisine_distribution, cuisine);
    bump(venue_distribution, venueType);

    const tier = qualityTier(restaurant.rating);
    quality_distribution[tier] += 1;
    if (tier === "excellent") bump(high_quality_by_cuisine, cuisine);

    const occasions = MEAL_TYPE_TO_OCCASIONS[mealType] ?? [];
    for (const occasion of occasions) bump(meal_occasion_distribution, occasion);
  }

  const top_cuisine_clusters = sortedClusters(cuisine_distribution, CUISINE_LABELS).slice(0, 5);
  const high_quality_clusters = sortedClusters(high_quality_by_cuisine, CUISINE_LABELS)
    .filter((cluster) => cluster.count >= 2)
    .slice(0, 4);

  // Scarce supply: cuisines that exist nearby but are genuinely thin (1 option),
  // useful for the Agent to know what NOT to promise.
  const scarce_supply = sortedClusters(cuisine_distribution, CUISINE_LABELS)
    .filter((cluster) => cluster.count === 1)
    .slice(0, 5);

  const final_usable_count = usable.length;
  const distinctCuisines = Object.keys(cuisine_distribution).length;
  const has_descriptive_evidence = final_usable_count >= 8 && distinctCuisines >= 2;

  return {
    raw_count: input.raw_count,
    final_usable_count,
    meal_type_distribution,
    cuisine_distribution,
    venue_distribution,
    quality_distribution,
    meal_occasion_distribution,
    top_cuisine_clusters,
    high_quality_clusters,
    scarce_supply,
    has_descriptive_evidence,
  };
}

/**
 * Natural-language cluster phrase for the home Supply Insight, e.g.
 * "日料、烤肉和中餐". Returns null when evidence is insufficient — the caller
 * must then show the count only and never fabricate a description.
 */
export function supplyInsightPhrase(summary: CandidateSupplySummary): string | null {
  if (!summary.has_descriptive_evidence) return null;
  const leaders = summary.top_cuisine_clusters.filter((cluster) => cluster.count >= 3).slice(0, 3);
  if (leaders.length < 2) return null;
  const labels = leaders.map((cluster) => cluster.label);
  const head = labels.slice(0, -1).join("、");
  const tail = labels[labels.length - 1];
  return `${head}和${tail}选择比较多`;
}
