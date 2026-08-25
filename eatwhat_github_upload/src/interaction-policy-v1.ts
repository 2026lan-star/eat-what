import type { Answer, Restaurant } from "./decision-engine.ts";

export type V1QuestionType = "meal_intent" | "cuisine_group" | "specific_category" | "distance" | "budget";
export type RejectFeedback = "too_far" | "too_expensive" | "dislike_category" | "recently_visited" | "no_reason";

export type V1Restaurant = Restaurant & {
  meal_intent: string;
  cuisine_group: string;
  specific_category: string;
};

export type V1Taxonomy = {
  version: string;
  description: string;
  specific_to_cuisine_group: Record<string, string>;
};

export type V1Option = {
  id: string;
  label: string;
  members: string[];
  source_count: number;
  after_count: number;
  share: number;
  is_all: boolean;
  numeric_value?: number | { min: number | null; max: number | null };
};

export type V1Question = {
  type: V1QuestionType;
  label: string;
  score: number;
  score_components: {
    information_gain: number;
    field_coverage: number;
    option_count_penalty: number;
    cognitive_cost: number;
    asked_penalty: number;
  };
  options: V1Option[];
};

export type V1Answer = {
  question_type: V1QuestionType;
  option_id: string;
  option_label: string;
  members: string[];
};

export type V1Weights = { rating: number; distance: number; price: number };

export type V1RankingItem = {
  rank: number;
  restaurant: V1Restaurant;
  score: {
    rating: number;
    distance: number;
    price_match: number;
    data_confidence: number;
    total: number;
  };
};

const QUESTION_LABELS: Record<V1QuestionType, string> = {
  meal_intent: "这顿想怎么吃？",
  cuisine_group: "更偏向哪一类风味？",
  specific_category: "具体想吃什么？",
  distance: "最多愿意走多远？",
  budget: "人均预算多少？",
};

const COGNITIVE_COST: Record<V1QuestionType, number> = {
  meal_intent: 0.15,
  distance: 0.15,
  budget: 0.25,
  cuisine_group: 0.35,
  specific_category: 0.50,
};

const BUDGET_BUCKETS = [
  { id: "lte_30", label: "¥30 以内", min: null, max: 30, test: (value: number) => value <= 30 },
  { id: "30_60", label: "¥30–60", min: 30, max: 60, test: (value: number) => value > 30 && value <= 60 },
  { id: "60_100", label: "¥60–100", min: 60, max: 100, test: (value: number) => value > 60 && value <= 100 },
  { id: "100_200", label: "¥100–200", min: 100, max: 200, test: (value: number) => value > 100 && value <= 200 },
  { id: "gt_200", label: "¥200 以上", min: 200, max: null, test: (value: number) => value > 200 },
];

const DISTANCE_THRESHOLDS = [100, 200, 300, 500, 800, 1000, 1500, 2000, 3000];

function round(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

function normalizedEntropy(counts: number[]): number {
  const positive = counts.filter((count) => count > 0);
  const total = positive.reduce((sum, count) => sum + count, 0);
  if (positive.length <= 1 || !total) return 0;
  const entropy = -positive.reduce((sum, count) => {
    const probability = count / total;
    return sum + probability * Math.log(probability);
  }, 0);
  return entropy / Math.log(Math.min(5, positive.length));
}

export function addV1Taxonomy(restaurants: Restaurant[], taxonomy: V1Taxonomy): V1Restaurant[] {
  return restaurants.map((restaurant) => ({
    ...restaurant,
    meal_intent: restaurant.meal_type,
    cuisine_group: taxonomy.specific_to_cuisine_group[restaurant.category] ?? "其他餐饮",
    specific_category: restaurant.category,
  }));
}

function capCategoricalOptions(counts: Map<string, number>, total: number): V1Option[] {
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  const direct = sorted.length <= 5 ? sorted : sorted.slice(0, 4);
  const options: V1Option[] = direct.map(([value, count]) => ({
    id: value,
    label: value,
    members: [value],
    source_count: count,
    after_count: count,
    share: round(count / Math.max(total, 1)),
    is_all: false,
  }));
  if (sorted.length > 5) {
    const tail = sorted.slice(4);
    const count = tail.reduce((sum, [, value]) => sum + value, 0);
    options.push({
      id: "other_options",
      label: `其他类别（${tail.length}类）`,
      members: tail.map(([value]) => value),
      source_count: count,
      after_count: count,
      share: round(count / Math.max(total, 1)),
      is_all: false,
    });
  }
  return options;
}

function scoreQuestion(
  type: V1QuestionType,
  options: V1Option[],
  coverage: number,
  asked: boolean,
  cognitiveExtra = 0,
): V1Question {
  const actionable = options.filter((option) => !option.is_all);
  const informationGain = normalizedEntropy(actionable.map((option) => option.source_count));
  const optionPenalty = Math.max(0, (actionable.length - 1) / 4);
  const askedPenalty = asked ? 1 : 0;
  const cognitiveCost = Math.min(1, COGNITIVE_COST[type] + cognitiveExtra);
  const rawScore = 0.45 * informationGain
    + 0.25 * coverage
    - 0.10 * optionPenalty
    - 0.15 * cognitiveCost
    - 0.65 * askedPenalty;
  return {
    type,
    label: QUESTION_LABELS[type],
    score: round(rawScore),
    score_components: {
      information_gain: round(informationGain),
      field_coverage: round(coverage),
      option_count_penalty: round(optionPenalty),
      cognitive_cost: round(cognitiveCost),
      asked_penalty: askedPenalty,
    },
    options,
  };
}

function categoricalQuestion(
  type: "meal_intent" | "cuisine_group" | "specific_category",
  restaurants: V1Restaurant[],
  answered: Set<V1QuestionType>,
  cognitiveExtra = 0,
): V1Question {
  const counts = new Map<string, number>();
  for (const restaurant of restaurants) {
    const value = restaurant[type];
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const options = capCategoricalOptions(counts, restaurants.length);
  options.push({ id: "all", label: "都可以", members: [], source_count: restaurants.length, after_count: restaurants.length, share: 1, is_all: true });
  return scoreQuestion(type, options, restaurants.length ? 1 : 0, answered.has(type), cognitiveExtra);
}

function distanceQuestion(restaurants: V1Restaurant[], answered: Set<V1QuestionType>): V1Question {
  const known = restaurants.map((restaurant) => restaurant.distance).filter((value): value is number => value !== null).sort((a, b) => a - b);
  const quantiles = [0.25, 0.5, 0.75].map((q) => known[Math.floor((known.length - 1) * q)] ?? 0);
  const thresholds = [...new Set(quantiles.map((value) => DISTANCE_THRESHOLDS.find((threshold) => threshold >= value) ?? Math.ceil(value / 100) * 100))]
    .filter((threshold) => threshold > 0 && threshold < (known.at(-1) ?? Infinity));
  if (!thresholds.length && known.length) thresholds.push(Math.ceil((known.at(-1) ?? 0) / 100) * 100);
  const options: V1Option[] = thresholds.slice(0, 5).map((threshold) => {
    const sourceCount = known.filter((value) => value <= threshold).length;
    const afterCount = restaurants.filter((restaurant) => restaurant.distance === null || restaurant.distance <= threshold).length;
    return {
      id: `lte_${threshold}`,
      label: `${threshold}m 内`,
      members: [],
      source_count: sourceCount,
      after_count: afterCount,
      share: round(afterCount / Math.max(restaurants.length, 1)),
      is_all: false,
      numeric_value: threshold,
    };
  });
  options.push({ id: "all", label: "都可以", members: [], source_count: restaurants.length, after_count: restaurants.length, share: 1, is_all: true });
  return scoreQuestion("distance", options, known.length / Math.max(restaurants.length, 1), answered.has("distance"));
}

function budgetQuestion(restaurants: V1Restaurant[], answered: Set<V1QuestionType>): V1Question {
  const known = restaurants.filter((restaurant) => restaurant.cost !== null);
  const unknown = restaurants.length - known.length;
  const options: V1Option[] = BUDGET_BUCKETS.map((bucket) => {
    const sourceCount = known.filter((restaurant) => bucket.test(restaurant.cost as number)).length;
    return {
      id: bucket.id,
      label: `${bucket.label}（未知价格保留）`,
      members: [],
      source_count: sourceCount,
      after_count: sourceCount + unknown,
      share: round((sourceCount + unknown) / Math.max(restaurants.length, 1)),
      is_all: false,
      numeric_value: { min: bucket.min, max: bucket.max },
    };
  }).filter((option) => option.source_count > 0);
  options.push({ id: "all", label: "都可以", members: [], source_count: restaurants.length, after_count: restaurants.length, share: 1, is_all: true });
  return scoreQuestion("budget", options, known.length / Math.max(restaurants.length, 1), answered.has("budget"));
}

export function buildV1Questions(restaurants: V1Restaurant[], answered: Set<V1QuestionType>, answers: V1Answer[] = []): V1Question[] {
  const mealIntentAll = answers.find((answer) => answer.question_type === "meal_intent")?.option_id === "all";
  const cuisineGroupAll = answers.find((answer) => answer.question_type === "cuisine_group")?.option_id === "all";
  const questions: V1Question[] = [
    categoricalQuestion("meal_intent", restaurants, answered),
    distanceQuestion(restaurants, answered),
    budgetQuestion(restaurants, answered),
  ];
  if (answered.has("meal_intent")) questions.push(categoricalQuestion("cuisine_group", restaurants, answered, mealIntentAll ? 0.35 : 0));
  if (answered.has("cuisine_group")) questions.push(categoricalQuestion("specific_category", restaurants, answered, cuisineGroupAll ? 0.35 : 0));
  return questions.sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
}

export function selectV1Question(restaurants: V1Restaurant[], answered: Set<V1QuestionType>, answers: V1Answer[] = []): V1Question | undefined {
  return buildV1Questions(restaurants, answered, answers).find((question) => !answered.has(question.type));
}

function budgetMatches(cost: number, optionId: string): boolean {
  return BUDGET_BUCKETS.find((bucket) => bucket.id === optionId)?.test(cost) ?? true;
}

export function applyV1Answer(restaurants: V1Restaurant[], question: V1Question, option: V1Option): V1Restaurant[] {
  if (option.is_all) return [...restaurants];
  if (question.type === "meal_intent" || question.type === "cuisine_group" || question.type === "specific_category") {
    const categoryType = question.type;
    const members = new Set(option.members);
    return restaurants.filter((restaurant) => members.has(restaurant[categoryType]));
  }
  if (question.type === "distance") {
    const threshold = Number(option.numeric_value);
    return restaurants.filter((restaurant) => restaurant.distance === null || restaurant.distance <= threshold);
  }
  return restaurants.filter((restaurant) => restaurant.cost === null || budgetMatches(restaurant.cost, option.id));
}

function answerFor(answers: V1Answer[], type: V1QuestionType): V1Answer | undefined {
  return answers.find((answer) => answer.question_type === type);
}

function normalizeWeights(weights: V1Weights): V1Weights {
  const total = weights.rating + weights.distance + weights.price;
  return { rating: weights.rating / total, distance: weights.distance / total, price: weights.price / total };
}

export function rankingWeights(answers: V1Answer[], override?: V1Weights): V1Weights {
  if (override) return normalizeWeights(override);
  const hasDistance = Boolean(answerFor(answers, "distance") && answerFor(answers, "distance")?.option_id !== "all");
  const hasBudget = Boolean(answerFor(answers, "budget") && answerFor(answers, "budget")?.option_id !== "all");
  if (hasDistance && hasBudget) return { rating: 0.35, distance: 0.30, price: 0.35 };
  if (hasBudget) return { rating: 0.40, distance: 0.25, price: 0.35 };
  if (hasDistance) return { rating: 0.40, distance: 0.40, price: 0.20 };
  return { rating: 0.50, distance: 0.30, price: 0.20 };
}

export function rankV1(restaurants: V1Restaurant[], answers: V1Answer[], limit = 10, overrideWeights?: V1Weights): V1RankingItem[] {
  const weights = rankingWeights(answers, overrideWeights);
  const maxDistance = Math.max(500, ...restaurants.map((restaurant) => restaurant.distance ?? 0));
  const budget = answerFor(answers, "budget")?.option_id;
  const ranked = restaurants.map((restaurant) => {
    const ratingScore = restaurant.rating === null ? 0.5 : Math.max(0, Math.min(1, restaurant.rating / 5));
    const distanceScore = restaurant.distance === null ? 0.35 : Math.max(0, 1 - restaurant.distance / maxDistance);
    let priceScore = restaurant.cost === null ? (budget && budget !== "all" ? 0.3 : 0.35) : 0.7;
    if (restaurant.cost !== null && budget && budget !== "all") priceScore = budgetMatches(restaurant.cost, budget) ? 1 : 0;
    const known = Number(restaurant.rating !== null) + Number(restaurant.distance !== null) + Number(restaurant.cost !== null);
    const confidence = 0.55 + 0.45 * known / 3;
    const total = (weights.rating * ratingScore + weights.distance * distanceScore + weights.price * priceScore) * confidence;
    return {
      restaurant,
      score: {
        rating: round(ratingScore), distance: round(distanceScore), price_match: round(priceScore),
        data_confidence: round(confidence), total: round(total),
      },
    };
  }).sort((a, b) => b.score.total - a.score.total || (a.restaurant.distance ?? Infinity) - (b.restaurant.distance ?? Infinity));
  return ranked.slice(0, limit).map((item, index) => ({ rank: index + 1, ...item }));
}

export function rankingMargin(ranking: V1RankingItem[]): number {
  if (ranking.length < 2) return ranking.length === 1 ? 1 : 0;
  return round(ranking[0].score.total - ranking[1].score.total);
}

export function evaluateStopPolicy(args: {
  candidateCount: number;
  questionCount: number;
  ranking: V1RankingItem[];
  nextQuestion?: V1Question;
  consecutiveNoChangeAnswers?: number;
}): { stop: boolean; reason: string; margin: number; next_question_value: number } {
  const margin = rankingMargin(args.ranking);
  const fatigueMultiplier = 1 - Math.min(0.6, (args.consecutiveNoChangeAnswers ?? 0) * 0.3);
  const nextValue = Math.max(0, args.nextQuestion?.score ?? 0) * fatigueMultiplier;
  if (args.candidateCount <= 3) return { stop: true, reason: "candidate_count_lte_3", margin, next_question_value: nextValue };
  if (args.questionCount >= 4) return { stop: true, reason: "max_4_questions", margin, next_question_value: nextValue };
  if (args.questionCount === 0) return { stop: false, reason: "need_initial_preference", margin, next_question_value: nextValue };
  if (margin >= 0.06) return { stop: true, reason: "ranking_margin_gte_0_06", margin, next_question_value: nextValue };
  if (margin >= 0.035 && nextValue < 0.45) return { stop: true, reason: "margin_sufficient_and_next_value_low", margin, next_question_value: nextValue };
  if (args.candidateCount <= 10 && margin >= 0.015) return { stop: true, reason: "small_pool_and_margin_sufficient", margin, next_question_value: nextValue };
  if (args.questionCount >= 2 && nextValue < 0.28) return { stop: true, reason: "next_question_value_low", margin, next_question_value: nextValue };
  if (args.candidateCount <= 20 && margin >= 0.02) return { stop: true, reason: "medium_pool_and_margin_sufficient", margin, next_question_value: nextValue };
  return { stop: false, reason: "ask_next_question", margin, next_question_value: nextValue };
}

export function applyRejectFeedback(args: {
  feedback: RejectFeedback;
  candidates: V1Restaurant[];
  answers: V1Answer[];
  ranking: V1RankingItem[];
}): {
  candidates: V1Restaurant[];
  ranking: V1RankingItem[];
  action: string;
  weights: V1Weights;
  fallback_used: boolean;
} {
  const rejected = args.ranking[0]?.restaurant;
  const baseWeights = rankingWeights(args.answers);
  if (!rejected) return { candidates: args.candidates, ranking: [], action: "无可拒绝结果", weights: baseWeights, fallback_used: false };
  let filtered = args.candidates.filter((restaurant) => restaurant.id !== rejected.id);
  let weights = baseWeights;
  let action = `排除 POI ${rejected.id}`;
  if (args.feedback === "too_far" && rejected.distance !== null) {
    const threshold = Math.max(100, Math.floor(rejected.distance * 0.8 / 50) * 50);
    const proposed = args.candidates.filter((restaurant) => restaurant.id !== rejected.id && (restaurant.distance === null || restaurant.distance <= threshold));
    filtered = proposed;
    weights = normalizeWeights({ rating: baseWeights.rating - 0.10, distance: baseWeights.distance + 0.20, price: baseWeights.price - 0.10 });
    action = `距离上限收紧到 ${threshold}m，并提高距离权重`;
  } else if (args.feedback === "too_expensive" && rejected.cost !== null) {
    const threshold = Math.max(30, Math.floor(rejected.cost * 0.8 / 10) * 10);
    filtered = args.candidates.filter((restaurant) => restaurant.id !== rejected.id && (restaurant.cost === null || restaurant.cost <= threshold));
    weights = normalizeWeights({ rating: baseWeights.rating - 0.10, distance: baseWeights.distance - 0.10, price: baseWeights.price + 0.20 });
    action = `预算上限收紧到 ¥${threshold}，未知价格保留并提高价格权重`;
  } else if (args.feedback === "dislike_category") {
    filtered = args.candidates.filter((restaurant) => restaurant.id !== rejected.id && restaurant.specific_category !== rejected.specific_category);
    action = `排除具体类别“${rejected.specific_category}”`;
  } else if (args.feedback === "recently_visited") {
    action = "仅排除最近吃过的 POI，保留同类餐厅";
  } else if (args.feedback === "no_reason") {
    action = "无明确原因：仅排除当前 Top1，避免过度推断";
  }
  let fallbackUsed = false;
  if (filtered.length < 2 && args.candidates.length >= 2) {
    filtered = args.candidates.filter((restaurant) => restaurant.id !== rejected.id);
    fallbackUsed = true;
    action += "；过滤过强，回退为仅排除当前 Top1";
  }
  return {
    candidates: filtered,
    ranking: rankV1(filtered, args.answers, 10, weights),
    action,
    weights,
    fallback_used: fallbackUsed,
  };
}

export function toV0Answers(answers: V1Answer[]): Answer[] {
  return answers.filter((answer) => answer.question_type === "distance" || answer.question_type === "budget")
    .map((answer) => ({ question_type: answer.question_type as "distance" | "budget", option_id: answer.option_id, option_label: answer.option_label }));
}
