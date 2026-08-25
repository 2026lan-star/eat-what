import type { V2RankingItem } from "../context-policy-v2.ts";
import type { FreeTextParseResponse, IntentSignal, IntentUnderstanding } from "./free-text.ts";
import type { PoiResponse, PrototypeRestaurant } from "./types.ts";
import type { PolicyQuestion, QuestionHistoryEntry } from "./question-orchestrator.ts";
import type { RecommendationSessionState } from "./recommendation.ts";
import {
  summarizeCandidateSupply,
  type CandidateSupplySummary,
} from "../restaurant-supply-summary.ts";
import { MINIMUM_USABLE_SUPPLY } from "../restaurant-venue-quality.ts";
import {
  resolveMealOccasion,
  type MealOccasionResolution,
} from "./meal-occasion.ts";
import {
  BUDGET_VALUES,
  CONTEXT_ENUMS,
  isContextDimension,
  type ContextDimension,
  type DecisionIntent,
  type UserContext,
} from "./user-context.ts";

export const AGENT_ACTIONS = [
  "ASK",
  "RANK",
  "CALL_TOOL",
  "EXPAND_RECALL",
  "RECOVER",
  "STOP",
] as const;
export type AgentAction = typeof AGENT_ACTIONS[number];

export const AGENT_INTERACTION_TYPES = [
  "choice",
  "binary",
  "visual_choice",
  "hybrid",
  "free_text",
] as const;
export type AgentInteractionType = typeof AGENT_INTERACTION_TYPES[number];

export const AGENT_TOOL_NAMES = [
  "expand_restaurant_recall",
  "get_route_eta",
] as const;
export type AgentToolName = typeof AGENT_TOOL_NAMES[number];

export type AgentQuestionOption = {
  label: string;
  value: unknown;
};

export type AgentDecision = {
  action: AgentAction;
  reason_code: string;
  reason: string;
  dimension?: ContextDimension;
  question?: string;
  interaction_type?: AgentInteractionType;
  options?: AgentQuestionOption[];
  tool_name?: AgentToolName;
};

export type AgentCandidateSummary = {
  usable_count: number;
  main_meal_count: number;
  unseen_count: number;
  cuisine_distribution: Record<string, number>;
  category_distribution: Record<string, number>;
  price_distribution: Record<string, number>;
  distance_distribution: Record<string, number>;
};

export type AgentState = {
  version: "6.0";
  step: number;
  decision_intent: DecisionIntent;
  time_context: {
    current_time: string;
    timezone: string;
    weekday: string;
    meal_period: "breakfast" | "lunch" | "afternoon_tea" | "dinner" | "late_night";
  };
  meal_context: MealOccasionResolution;
  location: {
    name: string;
    source: PoiResponse["location"]["source"];
  };
  user_context: Record<string, unknown>;
  hard_constraints: Record<string, unknown>;
  soft_preferences: Record<string, unknown>;
  negative_preferences: Record<string, unknown>;
  unsupported_preferences: unknown[];
  candidate_summary: AgentCandidateSummary;
  nearby_supply_summary: CandidateSupplySummary;
  recall_state: {
    radius: number;
    coverage_complete: boolean;
    ring_0_1_count: number;
    ring_1_2_count: number;
    ring_2_3_count: number;
  };
  question_history: Array<{
    order: number;
    dimension: ContextDimension | null;
    question: string;
    source: "deepseek_generated" | "deterministic_fallback" | "legacy_fallback";
  }>;
  answer_history: Array<{
    order: number;
    dimension: ContextDimension | null;
    answer: string;
  }>;
  reject_history: Array<{
    restaurant_id: string;
    reason: string;
  }>;
  recommendation_history: Array<{
    restaurant_id: string;
    category: string | null;
  }>;
  available_tools: AgentToolName[];
  allowed_dimensions: ContextDimension[];
  allowed_values: Partial<Record<ContextDimension, unknown[]>>;
  already_known_dimensions: ContextDimension[];
  already_asked_dimensions: ContextDimension[];
  question_count: number;
  consecutive_any_count: number;
  ranking_margin: number;
};

export type AgentTraceStep = {
  step: number;
  observed_at: string;
  observe: AgentState;
  decide: {
    model_action: AgentAction | null;
    agent_action: AgentAction;
    reason_code: string;
    reason: string;
    dimension: ContextDimension | null;
    question: string | null;
    interaction_type: AgentInteractionType | null;
    options: AgentQuestionOption[];
    tool_name: AgentToolName | null;
    policy_source: "deepseek" | "deterministic_fallback";
    question_source: "deepseek_generated" | "deterministic_fallback" | null;
    fallback_reason: string | null;
    latency_ms: number;
    raw_model_output?: unknown;
  };
  guardrail: {
    override: boolean;
    final_action: AgentAction;
    override_reason: string | null;
  };
  execute?: {
    action: AgentAction;
    executor: string;
    status: "started" | "completed" | "failed";
  };
  tool?: {
    name: AgentToolName;
    input: Record<string, unknown>;
    result: Record<string, unknown>;
  };
  user?: {
    answer: string;
    value: unknown;
  };
  state_update?: {
    dimension: ContextDimension | null;
    before: unknown;
    after: unknown;
  };
  result?: {
    restaurant_id: string | null;
    restaurant_name: string | null;
    recommendation_state: string;
  };
};

export type AgentPolicyResponse = {
  agent_action: AgentAction;
  final_action: AgentAction;
  guardrail_override: boolean;
  override_reason: string | null;
  policy_source: "deepseek" | "deterministic_fallback";
  question_source?: "deepseek_generated" | "deterministic_fallback";
  model?: string;
  model_action?: AgentAction | null;
  reason_code: string;
  reason: string;
  dimension?: ContextDimension;
  question?: PolicyQuestion;
  tool_name?: AgentToolName;
  fallback_reason?: string;
  raw_model_output?: unknown;
  latency_ms: number;
  trace: AgentTraceStep;
};

const AGENT_ASK_DIMENSIONS: ContextDimension[] = [
  "meal_occasion",
  "meal_goal",
  "scene",
  "hunger",
  "energy",
  "mood",
  "work_stress",
  "novelty_preference",
  "party_size",
  "cuisine_preference",
  "budget",
  "distance_tolerance",
];

const DISTANCE_VALUES = [200, 300, 500, 800, 1000, 1500, 3000] as const;

function topCounts(
  candidates: PrototypeRestaurant[],
  getter: (restaurant: PrototypeRestaurant) => string,
  limit = 10,
): Record<string, number> {
  const counts = candidates.reduce((result, restaurant) => {
    const key = getter(restaurant);
    result.set(key, (result.get(key) ?? 0) + 1);
    return result;
  }, new Map<string, number>());
  return Object.fromEntries(
    [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN"))
      .slice(0, limit),
  );
}

function mealPeriod(currentTime: string, timezone: string): AgentState["time_context"]["meal_period"] {
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    hour12: false,
    timeZone: timezone,
  }).format(new Date(currentTime)));
  if (hour < 10) return "breakfast";
  if (hour < 14) return "lunch";
  if (hour < 17) return "afternoon_tea";
  if (hour < 22) return "dinner";
  return "late_night";
}

function signalRecord(signals: IntentSignal[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const signal of signals) result[signal.dimension] = signal.value;
  return result;
}

function emptyUnderstanding(): IntentUnderstanding {
  return {
    hard_constraints: [],
    soft_preferences: [],
    context: [],
    negative_preferences: [],
    unsupported_preferences: [],
    known_dimensions: [],
    dimensions: [],
    chips: [],
    evidence: [],
  };
}

function flattenedContext(context: UserContext): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(context.fields)
      .filter(([, field]) => field.value !== null)
      .map(([dimension, field]) => [dimension, field.value]),
  );
}

function questionSource(
  history: QuestionHistoryEntry,
  trace: AgentTraceStep[],
): AgentState["question_history"][number]["source"] {
  const traced = [...trace].reverse().find((entry) => entry.decide.question === history.label);
  if (traced?.decide.question_source) return traced.decide.question_source;
  return "legacy_fallback";
}

export function summarizeAgentCandidates(
  candidates: PrototypeRestaurant[],
  session: RecommendationSessionState,
): AgentCandidateSummary {
  const rejected = new Set(session.exposure.session_rejected_restaurants);
  const exposed = session.exposure.restaurant_exposure_count;
  const unseen = candidates.filter((restaurant) =>
    !rejected.has(restaurant.id) && !(exposed[restaurant.id] ?? 0));
  return {
    usable_count: unseen.length,
    main_meal_count: unseen.filter((restaurant) => restaurant.meal_fit?.meal_type === "main_meal").length,
    unseen_count: unseen.length,
    cuisine_distribution: topCounts(unseen, (restaurant) => restaurant.cuisine_group),
    category_distribution: topCounts(unseen, (restaurant) => restaurant.specific_category, 12),
    price_distribution: topCounts(
      unseen,
      (restaurant) => restaurant.cost === null
        ? "unknown"
        : restaurant.cost <= 30
          ? "lte_30"
          : restaurant.cost <= 60
            ? "30_60"
            : restaurant.cost <= 100
              ? "60_100"
              : restaurant.cost <= 200
                ? "100_200"
                : "gt_200",
      6,
    ),
    distance_distribution: topCounts(
      unseen,
      (restaurant) => restaurant.distance === null
        ? "unknown"
        : restaurant.distance <= 500
          ? "lte_500"
          : restaurant.distance <= 1000
            ? "500_1000"
            : restaurant.distance <= 2000
              ? "1000_2000"
              : "2000_3000",
      5,
    ),
  };
}

export function buildAgentState(args: {
  step: number;
  current_time: string;
  timezone: string;
  decision_intent: DecisionIntent;
  pool: PoiResponse;
  candidates: PrototypeRestaurant[];
  all_restaurants: PrototypeRestaurant[];
  ranking: V2RankingItem[];
  user_context: UserContext;
  free_text_parse: FreeTextParseResponse | null;
  question_history: QuestionHistoryEntry[];
  recommendation_session: RecommendationSessionState;
  agent_trace: AgentTraceStep[];
  consecutive_any_count: number;
  ranking_margin: number;
}): AgentState {
  const understanding = args.free_text_parse?.understanding ?? emptyUnderstanding();
  const mealContext = resolveMealOccasion({
    context: args.user_context,
    raw_text: args.free_text_parse
      ? [
        ...args.free_text_parse.understanding.hard_constraints,
        ...args.free_text_parse.understanding.soft_preferences,
        ...args.free_text_parse.understanding.context,
      ].map((signal) => signal.evidence).join(" ")
      : "",
    current_time: args.current_time,
    timezone: args.timezone,
  });
  const known = (Object.keys(args.user_context.fields) as ContextDimension[])
    .filter((dimension) => dimension !== "decision_intent" && args.user_context.fields[dimension].value !== null);
  if (mealContext.confirmed_meal_occasion && !known.includes("meal_occasion")) known.push("meal_occasion");
  const asked = args.question_history.flatMap((entry) => entry.dimension ? [entry.dimension] : []);
  const knownSet = new Set(known);
  const askedSet = new Set(asked);
  const summary = summarizeAgentCandidates(args.candidates, args.recommendation_session);
  const supplySummary = summarizeCandidateSupply({
    raw_count: args.all_restaurants.length,
    usable: args.candidates,
  });
  const allowedDimensions = AGENT_ASK_DIMENSIONS.filter((dimension) =>
    !knownSet.has(dimension) && !askedSet.has(dimension));
  const allowedValues: AgentState["allowed_values"] = {};

  for (const dimension of allowedDimensions) {
    if (dimension in CONTEXT_ENUMS) {
      allowedValues[dimension] = [...CONTEXT_ENUMS[dimension as keyof typeof CONTEXT_ENUMS]];
    } else if (dimension === "budget") {
      allowedValues.budget = [...BUDGET_VALUES];
    } else if (dimension === "distance_tolerance") {
      allowedValues.distance_tolerance = [...DISTANCE_VALUES];
    } else if (dimension === "cuisine_preference") {
      allowedValues.cuisine_preference = Object.keys(summary.category_distribution)
        .slice(0, 8);
    }
  }

  const byId = new Map(args.all_restaurants.map((restaurant) => [restaurant.id, restaurant]));
  const recommendationIds = Object.keys(args.recommendation_session.exposure.restaurant_exposure_count);
  return {
    version: "6.0",
    step: args.step,
    decision_intent: args.decision_intent,
    time_context: {
      current_time: args.current_time,
      timezone: args.timezone,
      weekday: new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        timeZone: args.timezone,
      }).format(new Date(args.current_time)),
      meal_period: mealPeriod(args.current_time, args.timezone),
    },
    meal_context: mealContext,
    location: {
      name: args.pool.location.name,
      source: args.pool.location.source,
    },
    user_context: flattenedContext(args.user_context),
    hard_constraints: signalRecord(understanding.hard_constraints),
    soft_preferences: signalRecord(understanding.soft_preferences),
    negative_preferences: signalRecord(understanding.negative_preferences),
    unsupported_preferences: understanding.unsupported_preferences.map((signal) => signal.value),
    candidate_summary: summary,
    nearby_supply_summary: supplySummary,
    recall_state: {
      radius: args.pool.radius,
      coverage_complete: args.pool.recall.complete,
      ring_0_1_count: args.pool.recall.ring_0_1_count,
      ring_1_2_count: args.pool.recall.ring_1_2_count,
      ring_2_3_count: args.pool.recall.ring_2_3_count,
    },
    question_history: args.question_history.slice(-8).map((entry) => ({
      order: entry.order,
      dimension: entry.dimension ?? null,
      question: entry.label,
      source: questionSource(entry, args.agent_trace),
    })),
    answer_history: args.question_history.slice(-8).flatMap((entry) => entry.answer ? [{
      order: entry.order,
      dimension: entry.dimension ?? null,
      answer: entry.answer,
    }] : []),
    reject_history: (args.recommendation_session.reject_history ?? []).slice(-12),
    recommendation_history: recommendationIds.slice(-12).map((restaurantId) => ({
      restaurant_id: restaurantId,
      category: byId.get(restaurantId)?.specific_category ?? null,
    })),
    available_tools: [...AGENT_TOOL_NAMES],
    allowed_dimensions: allowedDimensions,
    allowed_values: allowedValues,
    already_known_dimensions: known,
    already_asked_dimensions: [...new Set(asked)],
    question_count: args.question_history.length,
    consecutive_any_count: args.consecutive_any_count,
    ranking_margin: args.ranking_margin,
  };
}

/**
 * Distance materiality check — "ask only when the answer likely changes the Top ranking".
 *
 * A distance question is only worth asking when nearby supply is spread across
 * rings such that tightening the radius would genuinely reshuffle the top
 * candidates. If almost everything usable is already close, or supply is so thin
 * that we cannot afford to drop the far ones, asking "最多愿意走多远？" is noise.
 *
 * Pure, deterministic, and derived only from the real candidate distance
 * distribution — never invented.
 */
export function distanceQuestionIsMaterial(state: AgentState): boolean {
  const distribution = state.candidate_summary.distance_distribution;
  const near = (distribution.lte_500 ?? 0) + (distribution["500_1000"] ?? 0);
  const far = (distribution["1000_2000"] ?? 0) + (distribution["2000_3000"] ?? 0);
  const usable = state.candidate_summary.usable_count;
  if (usable <= 0) return false;
  // Not enough usable supply overall: we need every candidate, so a distance cap
  // would only hurt. Don't ask.
  if (usable < MINIMUM_USABLE_SUPPLY) return false;
  // There must be a meaningful pool both near and far — otherwise capping distance
  // either changes nothing (all near) or is unsafe (mostly far, few near).
  const NEAR_FLOOR = 8;
  const FAR_FLOOR = 8;
  if (near < NEAR_FLOOR) return false;
  if (far < FAR_FLOOR) return false;
  // The far pool must be a non-trivial share of what's usable; if only a sliver is
  // far away, dropping it barely moves the Top ranking.
  const farShare = far / (near + far);
  return farShare >= 0.25;
}

export function isAgentAction(value: unknown): value is AgentAction {
  return typeof value === "string" && (AGENT_ACTIONS as readonly string[]).includes(value);
}

export function isAgentInteractionType(value: unknown): value is AgentInteractionType {
  return typeof value === "string"
    && (AGENT_INTERACTION_TYPES as readonly string[]).includes(value);
}

export function isAgentToolName(value: unknown): value is AgentToolName {
  return typeof value === "string" && (AGENT_TOOL_NAMES as readonly string[]).includes(value);
}

export function isAgentState(value: unknown): value is AgentState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<AgentState>;
  return state.version === "6.0"
    && typeof state.step === "number"
    && state.step >= 1
    && (state.decision_intent === "explore" || state.decision_intent === "directed")
    && Boolean(state.time_context && typeof state.time_context.current_time === "string")
    && Boolean(state.meal_context
      && typeof state.meal_context.local_time === "string"
      && Array.isArray(state.meal_context.meal_occasion_candidates)
      && typeof state.meal_context.ambiguous === "boolean")
    && Boolean(state.location && typeof state.location.name === "string")
    && Boolean(state.candidate_summary
      && typeof state.candidate_summary.usable_count === "number"
      && state.candidate_summary.usable_count >= 0
      && typeof state.candidate_summary.unseen_count === "number"
      && state.candidate_summary.unseen_count >= 0)
    && Boolean(state.nearby_supply_summary
      && typeof state.nearby_supply_summary.final_usable_count === "number"
      && state.nearby_supply_summary.final_usable_count >= 0)
    && Boolean(state.recall_state && typeof state.recall_state.coverage_complete === "boolean")
    && Array.isArray(state.question_history)
    && state.question_history.length <= 20
    && Array.isArray(state.answer_history)
    && state.answer_history.length <= 20
    && Array.isArray(state.reject_history)
    && state.reject_history.length <= 30
    && Array.isArray(state.recommendation_history)
    && state.recommendation_history.length <= 30
    && Array.isArray(state.available_tools)
    && state.available_tools.every(isAgentToolName)
    && Array.isArray(state.allowed_dimensions)
    && state.allowed_dimensions.every(isContextDimension)
    && Array.isArray(state.already_known_dimensions)
    && state.already_known_dimensions.every(isContextDimension)
    && Array.isArray(state.already_asked_dimensions)
    && state.already_asked_dimensions.every(isContextDimension)
    && typeof state.question_count === "number"
    && state.question_count >= 0
    && state.question_count <= 20
    && typeof state.consecutive_any_count === "number"
    && state.consecutive_any_count >= 0
    && typeof state.ranking_margin === "number"
    && Number.isFinite(state.ranking_margin);
}

export async function requestDiningAgentDecision(
  state: AgentState,
  signal?: AbortSignal,
): Promise<AgentPolicyResponse> {
  const response = await fetch("/api/agent/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(state),
    signal,
  });
  const body = await response.json() as AgentPolicyResponse & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "Dining Agent 决策失败");
  return body;
}
