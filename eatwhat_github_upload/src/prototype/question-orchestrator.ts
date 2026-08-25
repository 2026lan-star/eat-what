import { buildV1Questions, type V1Answer, type V1Option, type V1Question, type V1QuestionType } from "../interaction-policy-v1.ts";
import type { ContextQuestion, InteractionType, PolicyAction } from "./policy-action.ts";
import { contextValue, type ContextDimension, type DecisionIntent, type UserContext } from "./user-context.ts";
import type { PoiResponse, PrototypeRestaurant } from "./types.ts";

export type StrategySignal =
  | { kind: "filter"; field: V1QuestionType; operator: "in" | "lte" | "range"; value: unknown; preserve_unknown?: boolean }
  | { kind: "ranking_weight"; field: "distance" | "price"; effect: "increase" }
  | { kind: "user_context"; key: string; value: unknown }
  | { kind: "stop_policy"; rule: "consecutive_all"; effect: "increment" };

export type StrategyOption = V1Option & { strategy_signals: StrategySignal[] };
export type StrategyQuestion = Omit<V1Question, "options"> & {
  question_kind: "v1";
  interaction_type: InteractionType;
  options: StrategyOption[];
};
export type PolicyQuestion = StrategyQuestion | ContextQuestion;

export type CandidateSummary = {
  candidate_count: number;
  field_coverage: { rating: number; cost: number; distance: number };
  meal_intent_distribution: Record<string, number>;
  cuisine_distribution: Record<string, number>;
  price_distribution: Record<string, number>;
  distance_distribution: Record<string, number>;
  rating_distribution: Record<string, number>;
};

export type QuestionHistoryEntry = {
  order: number;
  action: PolicyAction;
  type?: V1QuestionType;
  dimension?: ContextDimension;
  label: string;
  answer?: string;
  interaction_type?: InteractionType;
};

export type NextQuestionRequest = {
  current_time: string;
  day_of_week: string;
  timezone: string;
  location: PoiResponse["location"];
  decision_intent: DecisionIntent;
  candidate_summary: CandidateSummary;
  user_context: UserContext;
  hard_constraints: Array<{ dimension: "budget" | "distance_tolerance" | "cuisine_preference" | "avoid_preferences"; value: unknown }>;
  answers: V1Answer[];
  asked_questions: QuestionHistoryEntry[];
  question_count: number;
  consecutive_all: number;
  all_ok_count: number;
  recent_no_shrink_count: number;
  ranking_margin: number;
  eligible_questions: StrategyQuestion[];
};

export type NextPolicyInput = Omit<NextQuestionRequest, "day_of_week" | "decision_intent" | "candidate_summary" | "hard_constraints" | "eligible_questions" | "all_ok_count"> & {
  candidates: PrototypeRestaurant[];
};

export type NextQuestionResponse = {
  action: PolicyAction;
  dimension?: ContextDimension;
  question?: PolicyQuestion;
  policy_source: "deepseek" | "fallback_v1";
  model?: string;
  model_reason?: string;
  fallback_reason?: string;
  latency_ms?: number;
  input_summary?: Omit<NextQuestionRequest, "eligible_questions">;
};

function round(value: number): number {
  return Number(value.toFixed(4));
}

function countBy(candidates: PrototypeRestaurant[], getter: (restaurant: PrototypeRestaurant) => string): Record<string, number> {
  return Object.fromEntries([...candidates.reduce((counts, restaurant) => {
    const key = getter(restaurant);
    return counts.set(key, (counts.get(key) ?? 0) + 1);
  }, new Map<string, number>())].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN")));
}

export function summarizeCandidates(candidates: PrototypeRestaurant[]): CandidateSummary {
  const total = Math.max(candidates.length, 1);
  return {
    candidate_count: candidates.length,
    field_coverage: {
      rating: round(candidates.filter((item) => item.rating !== null).length / total),
      cost: round(candidates.filter((item) => item.cost !== null).length / total),
      distance: round(candidates.filter((item) => item.distance !== null).length / total),
    },
    meal_intent_distribution: countBy(candidates, (item) => item.meal_intent),
    cuisine_distribution: countBy(candidates, (item) => item.cuisine_group),
    price_distribution: countBy(candidates, (item) => item.cost === null ? "unknown" : item.cost <= 30 ? "lte_30" : item.cost <= 60 ? "30_60" : item.cost <= 100 ? "60_100" : item.cost <= 200 ? "100_200" : "gt_200"),
    distance_distribution: countBy(candidates, (item) => item.distance === null ? "unknown" : item.distance <= 200 ? "lte_200" : item.distance <= 500 ? "200_500" : item.distance <= 1000 ? "500_1000" : "gt_1000"),
    rating_distribution: countBy(candidates, (item) => item.rating === null ? "unknown" : item.rating < 4 ? "lt_4" : item.rating < 4.5 ? "4_4_5" : "gte_4_5"),
  };
}

export function signalsFor(question: V1Question, option: V1Option): StrategySignal[] {
  if (option.is_all) {
    return [
      { kind: "user_context", key: `${question.type}.flexible`, value: true },
      { kind: "stop_policy", rule: "consecutive_all", effect: "increment" },
    ];
  }
  if (question.type === "meal_intent" || question.type === "cuisine_group" || question.type === "specific_category") {
    return [
      { kind: "filter", field: question.type, operator: "in", value: option.members },
      { kind: "user_context", key: "cuisine_preference", value: { level: question.type, values: option.members } },
    ];
  }
  if (question.type === "distance") {
    return [
      { kind: "filter", field: "distance", operator: "lte", value: option.numeric_value, preserve_unknown: true },
      { kind: "ranking_weight", field: "distance", effect: "increase" },
      { kind: "user_context", key: "distance_tolerance", value: option.numeric_value },
    ];
  }
  return [
    { kind: "filter", field: "budget", operator: "range", value: option.numeric_value, preserve_unknown: true },
    { kind: "ranking_weight", field: "price", effect: "increase" },
    { kind: "user_context", key: "budget", value: option.id },
  ];
}

export function withStrategySignals(question: V1Question): StrategyQuestion {
  return {
    ...question,
    question_kind: "v1",
    interaction_type: question.type === "cuisine_group" || question.type === "specific_category" ? "image_choice" : "choice",
    options: question.options.map((option): StrategyOption => ({
      ...option,
      strategy_signals: signalsFor(question, option),
    })),
  };
}

function hardConstraints(answers: V1Answer[], context: UserContext): NextQuestionRequest["hard_constraints"] {
  const constraints: NextQuestionRequest["hard_constraints"] = [];
  for (const answer of answers) {
    if (answer.option_id === "all") continue;
    if (answer.question_type === "distance") constraints.push({ dimension: "distance_tolerance", value: answer.option_id });
    else if (answer.question_type === "budget") constraints.push({ dimension: "budget", value: answer.option_id });
    else constraints.push({ dimension: "cuisine_preference", value: { level: answer.question_type, values: answer.members } });
  }
  const avoids = contextValue(context, "avoid_preferences");
  if (avoids?.length) constraints.push({ dimension: "avoid_preferences", value: avoids });
  return constraints;
}

function eligibleQuestions(input: NextPolicyInput): StrategyQuestion[] {
  const answered = new Set<V1QuestionType>(input.asked_questions.flatMap((entry) => entry.type ? [entry.type] : []));
  return buildV1Questions(input.candidates, answered, input.answers)
    .filter((question) => !answered.has(question.type))
    .map(withStrategySignals);
}

export async function requestNextQuestion(input: NextPolicyInput): Promise<NextQuestionResponse> {
  const payload: NextQuestionRequest = {
    current_time: input.current_time,
    day_of_week: new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: input.timezone }).format(new Date(input.current_time)),
    timezone: input.timezone,
    location: input.location,
    decision_intent: contextValue(input.user_context, "decision_intent") ?? "explore",
    candidate_summary: summarizeCandidates(input.candidates),
    user_context: input.user_context,
    hard_constraints: hardConstraints(input.answers, input.user_context),
    answers: input.answers,
    asked_questions: input.asked_questions,
    question_count: input.question_count,
    consecutive_all: input.consecutive_all,
    all_ok_count: input.consecutive_all,
    recent_no_shrink_count: input.recent_no_shrink_count,
    ranking_margin: input.ranking_margin,
    eligible_questions: eligibleQuestions(input),
  };
  const response = await fetch("/api/next-question", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json() as NextQuestionResponse & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "下一问生成失败");
  return body;
}
