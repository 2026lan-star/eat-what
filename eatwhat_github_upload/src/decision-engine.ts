export type JsonObject = Record<string, unknown>;

export type CategoryMapping = {
  version: string;
  description: string;
  fallback: { meal_type: string; category: string };
  l2_rules: Record<string, { meal_type: string; category: string }>;
  l3_rules: Record<string, { meal_type: string; category: string }>;
};

export type Restaurant = {
  id: string;
  name: string;
  distance: number | null;
  cost: number | null;
  cost_status: "known" | "unknown";
  rating: number | null;
  category_l1: string;
  category_l2: string;
  category_l3: string;
  meal_type: string;
  category: string;
  business_area: string | null;
  tags: string[];
  source_type: string;
  source_typecode: string;
};

export type QuestionType = "meal_type" | "distance" | "budget" | "category";

export type QuestionOption = {
  id: string;
  label: string;
  source_count: number;
  after_count: number;
  share: number;
  is_all: boolean;
  value?: string | number | { min: number | null; max: number | null };
};

export type Question = {
  type: QuestionType;
  label: string;
  score: number;
  score_components: {
    uniformity: number;
    coverage: number;
    expected_shrink: number;
  };
  options: QuestionOption[];
};

export type Answer = {
  question_type: QuestionType;
  option_id: string;
  option_label: string;
};

export type RankingItem = {
  rank: number;
  restaurant: Restaurant;
  score: {
    rating: number;
    distance: number;
    price_match: number;
    data_confidence: number;
    total: number;
  };
};

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function getBusiness(poi: JsonObject): JsonObject {
  return poi.business && typeof poi.business === "object" ? poi.business as JsonObject : {};
}

function primaryFoodPath(type: unknown): [string, string, string] {
  const paths = stringOrEmpty(type).split("|").map((path) => path.split(";").map((part) => part.trim()));
  const food = paths.find((parts) => parts[0] === "餐饮服务") ?? paths[0] ?? [];
  return [food[0] || "未知", food[1] || "未知", food[2] || "未知"];
}

function splitTags(...values: unknown[]): string[] {
  const tags = values.flatMap((value) => stringOrEmpty(value).split(/[,，;；]/))
    .map((value) => value.trim()).filter(Boolean);
  return [...new Set(tags)];
}

export function normalizePois(rawPois: JsonObject[], mapping: CategoryMapping): Restaurant[] {
  const seen = new Set<string>();
  const result: Restaurant[] = [];
  for (const [index, poi] of rawPois.entries()) {
    const id = stringOrEmpty(poi.id) || `missing_id_${index}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const business = getBusiness(poi);
    const [categoryL1, categoryL2, categoryL3] = primaryFoodPath(poi.type);
    const normalized = mapping.l3_rules[categoryL3]
      ?? mapping.l2_rules[categoryL2]
      ?? mapping.fallback;
    const cost = numberOrNull(business.cost);
    result.push({
      id,
      name: stringOrEmpty(poi.name) || "未命名餐饮 POI",
      distance: numberOrNull(poi.distance),
      cost,
      cost_status: cost === null ? "unknown" : "known",
      rating: numberOrNull(business.rating),
      category_l1: categoryL1,
      category_l2: categoryL2,
      category_l3: categoryL3,
      meal_type: normalized.meal_type,
      category: normalized.category,
      business_area: stringOrEmpty(business.business_area) || null,
      tags: splitTags(business.keytag, business.rectag, business.tag),
      source_type: stringOrEmpty(poi.type),
      source_typecode: stringOrEmpty(poi.typecode),
    });
  }
  return result;
}

function round(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

function normalizedEntropy(counts: number[]): number {
  const positive = counts.filter((count) => count > 0);
  const total = positive.reduce((sum, count) => sum + count, 0);
  if (positive.length <= 1 || total === 0) return 0;
  const entropy = -positive.reduce((sum, count) => {
    const probability = count / total;
    return sum + probability * Math.log(probability);
  }, 0);
  return entropy / Math.log(positive.length);
}

function finalizeQuestion(
  type: QuestionType,
  label: string,
  total: number,
  coverage: number,
  bucketCounts: number[],
  options: QuestionOption[],
): Question {
  const actionable = options.filter((option) => !option.is_all);
  const uniformity = normalizedEntropy(bucketCounts);
  const expectedShrink = actionable.length
    ? actionable.reduce((sum, option) => sum + (1 - option.after_count / Math.max(total, 1)), 0) / actionable.length
    : 0;
  const score = actionable.length <= 1 ? 0 : 0.30 * uniformity + 0.25 * coverage + 0.45 * expectedShrink;
  return {
    type,
    label,
    score: round(score),
    score_components: {
      uniformity: round(uniformity),
      coverage: round(coverage),
      expected_shrink: round(expectedShrink),
    },
    options,
  };
}

function categoricalQuestion(
  type: "meal_type" | "category",
  label: string,
  restaurants: Restaurant[],
  getter: (restaurant: Restaurant) => string,
): Question {
  const counts = new Map<string, number>();
  for (const restaurant of restaurants) {
    const value = getter(restaurant);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  const options: QuestionOption[] = sorted.map(([value, count]) => ({
    id: value,
    label: value,
    source_count: count,
    after_count: count,
    share: round(count / Math.max(restaurants.length, 1)),
    is_all: false,
    value,
  }));
  options.push({
    id: "all",
    label: "都可以",
    source_count: restaurants.length,
    after_count: restaurants.length,
    share: 1,
    is_all: true,
  });
  return finalizeQuestion(type, label, restaurants.length, restaurants.length ? 1 : 0, sorted.map(([, count]) => count), options);
}

const NICE_DISTANCE_THRESHOLDS = [100, 200, 300, 500, 800, 1000, 1500, 2000, 3000, 5000, 10000];

function distanceQuestion(restaurants: Restaurant[]): Question {
  const known = restaurants.map((restaurant) => restaurant.distance).filter((value): value is number => value !== null).sort((a, b) => a - b);
  const quantiles = [0.25, 0.5, 0.75].map((q) => known[Math.floor((known.length - 1) * q)] ?? 0);
  const thresholds = [...new Set(quantiles.map((value) => NICE_DISTANCE_THRESHOLDS.find((threshold) => threshold >= value) ?? Math.ceil(value / 100) * 100))]
    .filter((threshold) => threshold > 0 && threshold < (known.at(-1) ?? Infinity));
  if (!thresholds.length && known.length) thresholds.push(Math.ceil((known.at(-1) ?? 0) / 100) * 100);
  const bucketCounts: number[] = [];
  let previous = -Infinity;
  for (const threshold of thresholds) {
    bucketCounts.push(known.filter((value) => value > previous && value <= threshold).length);
    previous = threshold;
  }
  bucketCounts.push(known.filter((value) => value > previous).length);
  const options: QuestionOption[] = thresholds.map((threshold) => {
    const after = restaurants.filter((restaurant) => restaurant.distance === null || restaurant.distance <= threshold).length;
    return {
      id: `lte_${threshold}`,
      label: `${threshold}m 内`,
      source_count: known.filter((value) => value <= threshold).length,
      after_count: after,
      share: round(after / Math.max(restaurants.length, 1)),
      is_all: false,
      value: threshold,
    };
  });
  options.push({ id: "all", label: "都可以", source_count: restaurants.length, after_count: restaurants.length, share: 1, is_all: true });
  return finalizeQuestion("distance", "最多愿意走多远？", restaurants.length, known.length / Math.max(restaurants.length, 1), bucketCounts, options);
}

const BUDGET_BUCKETS = [
  { id: "lte_30", label: "¥30 以内", min: null, max: 30, test: (value: number) => value <= 30 },
  { id: "30_60", label: "¥30–60", min: 30, max: 60, test: (value: number) => value > 30 && value <= 60 },
  { id: "60_100", label: "¥60–100", min: 60, max: 100, test: (value: number) => value > 60 && value <= 100 },
  { id: "100_200", label: "¥100–200", min: 100, max: 200, test: (value: number) => value > 100 && value <= 200 },
  { id: "gt_200", label: "¥200 以上", min: 200, max: null, test: (value: number) => value > 200 },
];

function budgetQuestion(restaurants: Restaurant[]): Question {
  const known = restaurants.filter((restaurant) => restaurant.cost !== null);
  const unknownCount = restaurants.length - known.length;
  const bucketCounts = BUDGET_BUCKETS.map((bucket) => known.filter((restaurant) => bucket.test(restaurant.cost as number)).length);
  const options: QuestionOption[] = BUDGET_BUCKETS.filter((_, index) => bucketCounts[index] > 0).map((bucket) => {
    const sourceCount = known.filter((restaurant) => bucket.test(restaurant.cost as number)).length;
    const afterCount = sourceCount + unknownCount;
    return {
      id: bucket.id,
      label: `${bucket.label}（未知价格保留）`,
      source_count: sourceCount,
      after_count: afterCount,
      share: round(afterCount / Math.max(restaurants.length, 1)),
      is_all: false,
      value: { min: bucket.min, max: bucket.max },
    };
  });
  options.push({ id: "all", label: "都可以", source_count: restaurants.length, after_count: restaurants.length, share: 1, is_all: true });
  return finalizeQuestion("budget", "人均预算多少？", restaurants.length, known.length / Math.max(restaurants.length, 1), bucketCounts, options);
}

export function buildQuestions(restaurants: Restaurant[], answered: Set<QuestionType>): Question[] {
  const questions: Question[] = [];
  if (!answered.has("meal_type")) questions.push(categoricalQuestion("meal_type", "这顿想怎么吃？", restaurants, (restaurant) => restaurant.meal_type));
  if (!answered.has("distance")) questions.push(distanceQuestion(restaurants));
  if (!answered.has("budget")) questions.push(budgetQuestion(restaurants));
  if (!answered.has("category")) questions.push(categoricalQuestion("category", "更想吃哪一类？", restaurants, (restaurant) => restaurant.category));
  return questions.sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
}

export function selectNextQuestion(restaurants: Restaurant[], answered: Set<QuestionType>): Question | undefined {
  return buildQuestions(restaurants, answered)[0];
}

function budgetMatches(cost: number, optionId: string): boolean {
  const bucket = BUDGET_BUCKETS.find((candidate) => candidate.id === optionId);
  return bucket ? bucket.test(cost) : true;
}

export function applyAnswer(restaurants: Restaurant[], question: Question, optionId: string): Restaurant[] {
  if (optionId === "all") return [...restaurants];
  const option = question.options.find((candidate) => candidate.id === optionId);
  if (!option) throw new Error(`问题 ${question.type} 不存在选项 ${optionId}`);
  if (question.type === "meal_type") return restaurants.filter((restaurant) => restaurant.meal_type === optionId);
  if (question.type === "category") return restaurants.filter((restaurant) => restaurant.category === optionId);
  if (question.type === "distance") {
    const threshold = Number(option.value);
    return restaurants.filter((restaurant) => restaurant.distance === null || restaurant.distance <= threshold);
  }
  return restaurants.filter((restaurant) => restaurant.cost === null || budgetMatches(restaurant.cost, optionId));
}

function selectedBudget(answers: Answer[]): string | undefined {
  return answers.find((answer) => answer.question_type === "budget")?.option_id;
}

export function rankRestaurants(restaurants: Restaurant[], answers: Answer[], limit = 10): RankingItem[] {
  const maxDistance = Math.max(500, ...restaurants.map((restaurant) => restaurant.distance ?? 0));
  const budget = selectedBudget(answers);
  const ranked = restaurants.map((restaurant) => {
    const ratingScore = restaurant.rating === null ? 0.5 : Math.max(0, Math.min(1, restaurant.rating / 5));
    const distanceScore = restaurant.distance === null ? 0.35 : Math.max(0, 1 - restaurant.distance / maxDistance);
    let priceScore: number;
    if (restaurant.cost === null) priceScore = budget && budget !== "all" ? 0.3 : 0.35;
    else if (!budget || budget === "all") priceScore = 0.7;
    else priceScore = budgetMatches(restaurant.cost, budget) ? 1 : 0;
    const knownSignals = Number(restaurant.rating !== null) + Number(restaurant.distance !== null) + Number(restaurant.cost !== null);
    const confidence = 0.55 + 0.45 * knownSignals / 3;
    const base = 0.50 * ratingScore + 0.30 * distanceScore + 0.20 * priceScore;
    return {
      restaurant,
      score: {
        rating: round(ratingScore),
        distance: round(distanceScore),
        price_match: round(priceScore),
        data_confidence: round(confidence),
        total: round(base * confidence),
      },
    };
  }).sort((a, b) => b.score.total - a.score.total || (a.restaurant.distance ?? Infinity) - (b.restaurant.distance ?? Infinity));
  return ranked.slice(0, limit).map((item, index) => ({ rank: index + 1, ...item }));
}
