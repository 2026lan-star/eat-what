export const RESTAURANT_SEMANTIC_PROFILE_VERSION = "1.0" as const;

export const RESTAURANT_SEMANTIC_DIMENSIONS = [
  "solo",
  "date",
  "group",
  "quick_meal",
  "comfort",
  "treat_yourself",
  "novelty",
] as const;

export type RestaurantSemanticDimension = typeof RESTAURANT_SEMANTIC_DIMENSIONS[number];
export type SemanticEvidence = {
  source: "amap_field" | "taxonomy_rule" | "derived_asset" | "external_verified" | "user_feedback";
  detail: string;
  source_version?: string;
};

export type SemanticSignal = {
  score: number | null;
  confidence: number;
  evidence: SemanticEvidence[];
};

export type RestaurantSemanticProfile = {
  version: typeof RESTAURANT_SEMANTIC_PROFILE_VERSION;
  restaurant_id: string;
  dimensions: Record<RestaurantSemanticDimension, SemanticSignal>;
};

export type SemanticRuleConfig = {
  version: string;
  solo_categories: string[];
  date_categories: string[];
  group_categories: string[];
  quick_meal_intents: string[];
  comfort_categories: string[];
  treat_categories: string[];
  high_rating_threshold: number;
  treat_cost_threshold: number;
  novelty_max_category_count: number;
};

export type SemanticRestaurantInput = {
  id: string;
  specific_category: string;
  meal_intent: string;
  rating: number | null;
  cost: number | null;
};

export function createUnknownSemanticProfile(restaurantId: string): RestaurantSemanticProfile {
  const unknown = (): SemanticSignal => ({ score: null, confidence: 0, evidence: [] });
  return {
    version: RESTAURANT_SEMANTIC_PROFILE_VERSION,
    restaurant_id: restaurantId,
    dimensions: {
      solo: unknown(),
      date: unknown(),
      group: unknown(),
      quick_meal: unknown(),
      comfort: unknown(),
      treat_yourself: unknown(),
      novelty: unknown(),
    },
  };
}

function signal(score: number | null, confidence: number, evidence: SemanticEvidence[]): SemanticSignal {
  return { score, confidence, evidence };
}

function taxonomySignal(
  matched: boolean,
  score: number,
  confidence: number,
  detail: string,
  version: string,
): SemanticSignal {
  return matched
    ? signal(score, confidence, [{ source: "taxonomy_rule", detail, source_version: version }])
    : signal(null, 0, []);
}

export function generateSemanticProfile(
  restaurant: SemanticRestaurantInput,
  rules: SemanticRuleConfig,
  categoryCounts: ReadonlyMap<string, number>,
): RestaurantSemanticProfile {
  const category = restaurant.specific_category;
  const ratingEvidence = restaurant.rating !== null && restaurant.rating >= rules.high_rating_threshold;
  const costEvidence = restaurant.cost !== null && restaurant.cost >= rules.treat_cost_threshold;
  const uncommon = (categoryCounts.get(category) ?? Number.POSITIVE_INFINITY) <= rules.novelty_max_category_count;

  const solo = taxonomySignal(
    rules.solo_categories.includes(category),
    0.78,
    0.58,
    `具体类别“${category}”适合低协作成本用餐`,
    rules.version,
  );
  const dateBase = rules.date_categories.includes(category);
  const dateEvidence: SemanticEvidence[] = [];
  if (dateBase) dateEvidence.push({ source: "taxonomy_rule", detail: `具体类别“${category}”提供约会适配的弱信号`, source_version: rules.version });
  if (ratingEvidence) dateEvidence.push({ source: "amap_field", detail: `高德评分 ${restaurant.rating?.toFixed(1)}` });
  const date = dateEvidence.length
    ? signal(0.55 + Number(dateBase && ratingEvidence) * 0.15, dateBase && ratingEvidence ? 0.58 : 0.38, dateEvidence)
    : signal(null, 0, []);

  const group = taxonomySignal(
    rules.group_categories.includes(category),
    0.76,
    0.55,
    `具体类别“${category}”提供多人共享的弱信号`,
    rules.version,
  );
  const quickMeal = taxonomySignal(
    rules.quick_meal_intents.includes(restaurant.meal_intent),
    0.88,
    0.82,
    `meal_intent=${restaurant.meal_intent}`,
    rules.version,
  );
  const comfort = taxonomySignal(
    rules.comfort_categories.includes(category),
    0.70,
    0.46,
    `具体类别“${category}”提供 comfort 弱信号`,
    rules.version,
  );

  const treatEvidence: SemanticEvidence[] = [];
  if (rules.treat_categories.includes(category)) treatEvidence.push({ source: "taxonomy_rule", detail: `具体类别“${category}”提供犒劳型弱信号`, source_version: rules.version });
  if (ratingEvidence) treatEvidence.push({ source: "amap_field", detail: `高德评分 ${restaurant.rating?.toFixed(1)}` });
  if (costEvidence) treatEvidence.push({ source: "amap_field", detail: `高德人均 ¥${Math.round(restaurant.cost as number)}` });
  const treatYourself = treatEvidence.length >= 2
    ? signal(0.72, Math.min(0.62, 0.30 + treatEvidence.length * 0.10), treatEvidence)
    : signal(null, 0, []);

  const novelty = uncommon
    ? signal(0.70, 0.42, [{
      source: "derived_asset",
      detail: `当前缓存中“${category}”仅 ${categoryCounts.get(category) ?? 0} 家`,
      source_version: rules.version,
    }])
    : signal(null, 0, []);

  return {
    version: RESTAURANT_SEMANTIC_PROFILE_VERSION,
    restaurant_id: restaurant.id,
    dimensions: {
      solo,
      date,
      group,
      quick_meal: quickMeal,
      comfort,
      treat_yourself: treatYourself,
      novelty,
    },
  };
}

export function isSemanticSignal(value: unknown): value is SemanticSignal {
  if (!value || typeof value !== "object") return false;
  const signal = value as Partial<SemanticSignal>;
  return (signal.score === null || (typeof signal.score === "number" && signal.score >= 0 && signal.score <= 1))
    && typeof signal.confidence === "number"
    && signal.confidence >= 0
    && signal.confidence <= 1
    && Array.isArray(signal.evidence)
    && signal.evidence.every((item) => item && typeof item === "object" && typeof item.detail === "string");
}

export function isRestaurantSemanticProfile(value: unknown): value is RestaurantSemanticProfile {
  if (!value || typeof value !== "object") return false;
  const profile = value as Partial<RestaurantSemanticProfile>;
  if (profile.version !== RESTAURANT_SEMANTIC_PROFILE_VERSION || typeof profile.restaurant_id !== "string" || !profile.dimensions) return false;
  return RESTAURANT_SEMANTIC_DIMENSIONS.every((dimension) => isSemanticSignal(profile.dimensions?.[dimension]));
}
