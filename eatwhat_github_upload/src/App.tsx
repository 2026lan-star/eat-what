import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Compass,
  Map as MapIcon,
  MapPin,
  MessageCircle,
  Navigation,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Star,
  Utensils,
  WalletCards,
  X,
} from "lucide-react";
import {
  rankingMargin,
  selectV1Question,
  type V1Answer,
  type V1Option,
  type V1Question,
  type V1QuestionType,
  type V1RankingItem,
} from "./interaction-policy-v1.ts";
import { compileContextStrategy, filterRestaurantsByIntent, rankV2, type CompiledContextStrategy, type V2RankingItem } from "./context-policy-v2.ts";
import type { MapDisplayPool } from "./map-display-pool.ts";
import { createAnalytics } from "./prototype/analytics.ts";
import {
  buildAgentState,
  requestDiningAgentDecision,
  type AgentAction,
  type AgentPolicyResponse,
  type AgentState,
  type AgentTraceStep,
} from "./prototype/dining-agent.ts";
import { questionAskWorthiness, hasStrongIntent, dimensionQualifier } from "./prototype/question-ask-worthiness.ts";
import {
  planQuestionByCounterfactual,
  buildRepresentativeAnswers,
  type CounterfactualCandidate,
  type CounterfactualPlan,
  type CounterfactualQuestionEvaluation,
} from "./prototype/counterfactual-question-value.ts";
import {
  applyFeedbackRankingAdjustment,
  decideNextAction,
  feedbackAcknowledgement,
  feedbackRecommendationChange,
  generateFeedbackQuestion,
  type FeedbackDimension,
  type FeedbackOption,
  type FeedbackQuestionInput,
  type FeedbackRecommendationChange,
} from "./prototype/reject-reason-worthiness.ts";
import {
  buildRecommendationEvidence,
  recommendationReasonText,
} from "./prototype/recommendation-evidence.ts";
import {
  applyFirstRoundSelection,
  mergeFirstRoundIntoUnderstanding,
  knownDimensions as firstRoundKnownDimensions,
  type FirstRoundDecisionQuestion,
  type FirstRoundResult,
} from "./prototype/first-round.ts";
import {
  FIRST_ROUND_DIMENSIONS,
  planFirstRound,
  prefilledDimensions,
  firstRoundQualify,
  type FirstRoundPlan,
} from "./prototype/first-round-planner.ts";
import type { ContextQuestion, ContextQuestionOption, PolicyAction } from "./prototype/policy-action.ts";
import {
  withStrategySignals,
  type PolicyQuestion,
  type QuestionHistoryEntry,
  type StrategyQuestion,
} from "./prototype/question-orchestrator.ts";
import { foodPhotoForRestaurant } from "./prototype/food-photo-quality.ts";
import {
  applyContextPatches,
  buildIntentUnderstanding,
  normalizeUnderstandingResult,
  parseContextLocally,
  parsedValuesToPatches,
  requestFreeTextParse,
  UNDERSTANDING_FALLBACK_MESSAGE,
  type FreeTextParseResponse,
  type IntentSignal,
  type IntentUnderstanding,
  type UnderstandingState,
} from "./prototype/free-text.ts";
import { resolveMealOccasion } from "./prototype/meal-occasion.ts";
import {
  EMPTY_LOCATION_DIAGNOSTIC,
  geolocationErrorKind,
  type DecisionLocation,
  type LocationDiagnostic,
  type LocationPermissionState,
  type LocationState,
} from "./prototype/location.ts";
import { nextSpatialLayer } from "./prototype/spatial-recall.ts";
import { EXPLORE_STAGE_MS, waitForMinimumLoading } from "./prototype/loading-policy.ts";
import {
  applySessionReject,
  canRelaxSoftConstraints,
  createRecommendationSessionState,
  diversityRerank,
  exposeRecommendation,
  markRejectHandled,
  relaxSoftConstraints,
  restoreRejected,
  type RecommendationSessionState,
  type RecommendationState,
  type RecommendationRankingItem,
  type RejectReason,
  type SoftConstraintState,
} from "./prototype/recommendation.ts";
import { currentMealPeriodLabel } from "./prototype/time-copy.ts";
import { advanceSession, questionScores, startQuestion } from "./prototype/session.ts";
import type { DebugSnapshot, FunnelStep, PoiResponse, PrototypeRestaurant, QuestionSnapshot } from "./prototype/types.ts";
import {
  applyContextPatch,
  contextValue,
  createUserContext,
  type BudgetValue,
  type ContextDimension,
  type ContextPatch,
  type DecisionIntent,
  type UserContext,
} from "./prototype/user-context.ts";
import DebugPage, { DEBUG_STORAGE_KEY } from "./DebugPage.tsx";
import MapHero from "./MapHero.tsx";
import FoodArrivalLoading from "./components/FoodArrivalLoading.tsx";
import FoodSupplyRail from "./components/FoodSupplyRail.tsx";
import LocationPicker from "./components/LocationPicker.tsx";
import RestaurantReveal from "./components/RestaurantReveal.tsx";
import SupplyUnderstandingTransition, {
  type SupplyUnderstandingPhase,
} from "./components/SupplyUnderstandingTransition.tsx";
import {
  buildFoodSupplyRail,
  type HomeSelectableChip,
} from "./food-supply-rail.ts";
import { mealFitMode } from "./restaurant-meal-fit.ts";
import {
  buildFinalUsablePool,
  MINIMUM_USABLE_SUPPLY,
  validateFinalRecommendation,
  type CandidateQualityFunnel,
  type FinalUsablePool,
  type VenueQualityDiagnostic,
} from "./restaurant-venue-quality.ts";
import {
  assertSupplyRecommendationLocation,
  buildResolvedLocationContext,
  buildSupplySnapshot,
  locationContextMatchesPool,
  sameLocationContext,
  supplySnapshotInvariantViolations,
  type ResolvedLocationContext,
  type SupplySnapshot,
} from "./supply-snapshot.ts";

type View = "location" | "first_round" | "map" | "loading" | "question" | "recommendation" | "reject" | "accepted" | "error";
type AgentExecutorState = {
  pool: PoiResponse;
  candidates: PrototypeRestaurant[];
  ranking: V2RankingItem[];
  session: RecommendationSessionState;
};
type ResolvedSupplyState = {
  location: ResolvedLocationContext;
  pool: PoiResponse;
  pipeline: FinalUsablePool<PrototypeRestaurant>;
  snapshot: SupplySnapshot;
};
type PolicySelection = AgentPolicyResponse & { executor: AgentExecutorState };
type PolicyOption = V1Option | ContextQuestionOption;
const DEBUG_ENABLED = import.meta.env.DEV;

const TEST_DECISION_LOCATION: DecisionLocation = {
  source: "preset",
  name: "北京三里屯",
  address: "北京市朝阳区三里屯",
  lng: 116.454118,
  lat: 39.935589,
  coordinateSystem: "gcj02",
};

function legacyFeedbackDimension(reason: RejectReason): FeedbackDimension {
  if (reason === "too_far") return "distance";
  if (reason === "too_expensive") return "price";
  if (reason === "not_this_category") return "category";
  if (reason === "recently_ate") return "novelty";
  if (reason === "other") return "free_text";
  return "restaurant_only";
}

const CONTEXT_EMOJI: Partial<Record<ContextDimension, Record<string, string>>> = {
  meal_occasion: { breakfast: "🥣", brunch: "🍳", lunch: "🍚", afternoon_tea: "☕", dinner: "🍲", late_night: "🌙", snack: "🥪" },
  party_size: { solo: "👤", two_people: "👥", group: "🥂" },
  scene: { work_meal: "💼", casual: "🍽️", date: "🌹", friends_gathering: "🍻", business_meal: "🤝" },
  mood: { low: "😮‍💨", normal: "🙂", happy: "😄", treat_myself: "✨" },
  energy: { exhausted: "🪫", normal: "🔋", energetic: "⚡" },
  work_stress: { high: "🫠", normal: "💻", low: "🌿" },
  hunger: { snack: "🥨", normal: "🍚", starving: "🔥" },
  meal_goal: { quick: "⏱️", comfort: "🍲", satisfying: "🥩", relax: "☕", explore: "🧭", occasion: "🥂" },
  novelty_preference: { familiar: "🏠", balanced: "⚖️", explore: "🗺️" },
};

const SESSION_ID_STORAGE_KEY = "today-eat-session-id-v5";
const SESSION_MEMORY_STORAGE_KEY = "today-eat-session-memory-v5";
const EMPTY_INTENT_UNDERSTANDING: IntentUnderstanding = buildIntentUnderstanding("", []);

function decisionNow(): Date {
  if (typeof window !== "undefined") {
    const value = new URLSearchParams(window.location.search).get("test_time");
    if (value && !Number.isNaN(Date.parse(value))) return new Date(value);
  }
  return new Date();
}

function localParseResponse(text: string, currentTime: string): FreeTextParseResponse {
  const values = parseContextLocally(text);
  const understanding = buildIntentUnderstanding(text, values);
  return normalizeUnderstandingResult({
    patches: parsedValuesToPatches(values, currentTime),
    understanding,
    policy_source: "fallback_local",
    fallback_reason: "local_first",
    latency_ms: 0,
    raw_text_length: text.length,
    local_parse: values,
    deepseek_parse: [],
    merged_parse: values,
    parse_conflicts: [],
    deepseek_raw_response: null,
    deepseek_normalized: [],
    merged_understanding: understanding,
    normalize_warnings: [],
    parse_error: null,
    ui_fallback_used: false,
  }, { text, current_time: currentTime });
}

function contextWithIntent(intent: DecisionIntent): UserContext {
  return applyContextPatch(createUserContext(), {
    dimension: "decision_intent",
    value: intent,
    source: "explicit",
    confidence: 1,
    updated_at: new Date().toISOString(),
  });
}

function budgetUpperBound(budget: BudgetValue | null): number | null {
  if (budget === "lte_30") return 30;
  if (budget === "30_60") return 60;
  if (budget === "60_100" || budget === "lte_100") return 100;
  if (budget === "100_200" || budget === "lte_200") return 200;
  return null;
}

function softConstraintsFromIntent(
  context: UserContext,
  understanding: IntentUnderstanding | null,
): Partial<SoftConstraintState> {
  if (!understanding) return {};
  const softDimensions = new Set(understanding.soft_preferences.map((signal) => signal.dimension));
  return {
    budget_max: softDimensions.has("budget")
      ? budgetUpperBound(contextValue(context, "budget"))
      : null,
    distance_max: softDimensions.has("distance_tolerance")
      ? contextValue(context, "distance_tolerance")
      : null,
  };
}

function buildCandidatePipeline(args: {
  restaurants: PrototypeRestaurant[];
  context: UserContext;
  understanding: IntentUnderstanding | null;
  raw_text: string;
}): FinalUsablePool<PrototypeRestaurant> {
  return buildFinalUsablePool({
    restaurants: args.restaurants,
    mode: mealFitMode(args.context, args.raw_text, decisionNow()),
    hard_filter: (restaurants) =>
      filterRestaurantsByIntent(restaurants, args.context, args.understanding),
  });
}

function buildResolvedSupplyState(
  pool: PoiResponse,
  generation: number,
): ResolvedSupplyState {
  const neutralContext = createUserContext();
  const pipeline = buildCandidatePipeline({
    restaurants: pool.restaurants,
    context: neutralContext,
    understanding: null,
    raw_text: "",
  });
  const location = buildResolvedLocationContext(pool, generation);
  return {
    location,
    pool,
    pipeline,
    snapshot: buildSupplySnapshot({
      location,
      pool,
      pipeline,
    }),
  };
}

function clearContextDimensions(
  context: UserContext,
  dimensions: ReadonlySet<ContextDimension>,
): UserContext {
  const fields = { ...context.fields } as Record<
    ContextDimension,
    UserContext["fields"][ContextDimension]
  >;
  for (const dimension of dimensions) {
    fields[dimension] = {
      value: null,
      source: null,
      confidence: 0,
      updated_at: new Date().toISOString(),
    };
  }
  return { ...context, fields: fields as UserContext["fields"] };
}

function withoutIntentDimensions(
  parse: FreeTextParseResponse | null,
  dimensions: ReadonlySet<ContextDimension>,
): FreeTextParseResponse | null {
  if (!parse) return null;
  const keep = (signal: IntentSignal) =>
    signal.dimension === "unsupported_preference" || !dimensions.has(signal.dimension);
  return {
    ...parse,
    patches: parse.patches.filter((patch) => !dimensions.has(patch.dimension)),
    understanding: {
      ...parse.understanding,
      hard_constraints: parse.understanding.hard_constraints.filter(keep),
      soft_preferences: parse.understanding.soft_preferences.filter(keep),
      context: parse.understanding.context.filter(keep),
      negative_preferences: parse.understanding.negative_preferences.filter(keep),
      known_dimensions: parse.understanding.known_dimensions.filter((dimension) => !dimensions.has(dimension)),
    },
  };
}

function nextSessionId(): string {
  const existing = sessionStorage.getItem(SESSION_ID_STORAGE_KEY);
  if (existing) return existing;
  const created = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `session-${Date.now()}`;
  sessionStorage.setItem(SESSION_ID_STORAGE_KEY, created);
  return created;
}

function readRecommendationSession(): RecommendationSessionState {
  try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_MEMORY_STORAGE_KEY) ?? "null") as RecommendationSessionState | null;
    return stored?.exposure && stored.window && stored.recommendation_state
      ? stored
      : createRecommendationSessionState();
  } catch {
    return createRecommendationSessionState();
  }
}

function displayDistance(distance: number | null): string {
  if (distance === null) return "距离未知";
  return distance < 1000 ? `${distance}m` : `${(distance / 1000).toFixed(1)}km`;
}

function displayCost(cost: number | null): string {
  return cost === null ? "人均待确认" : `人均 ¥${Math.round(cost)}`;
}

function displayOptionLabel(option: Pick<PolicyOption, "label">): string {
  return option.label.replace("（未知价格保留）", "");
}

function intentSignalLabel(signal: IntentSignal): string {
  if (signal.dimension === "meal_occasion") {
    const labels: Record<string, string> = {
      breakfast: "早餐",
      brunch: "早午餐",
      lunch: "午饭",
      afternoon_tea: "下午茶",
      dinner: "晚饭",
      late_night: "夜宵",
      snack: "垫一口",
    };
    return labels[String(signal.value)] ?? signal.evidence;
  }
  if (signal.dimension === "meal_timing_intent") {
    return signal.value === "later" ? "稍后吃" : "现在吃";
  }
  if (signal.dimension === "party_size") {
    return signal.value === "solo" ? "一个人" : signal.value === "two_people" ? "两个人" : "多人聚餐";
  }
  if (signal.dimension === "cuisine_preference" && signal.value && typeof signal.value === "object") {
    const values = (signal.value as { values?: string[] }).values;
    return values?.join(" / ") ?? signal.evidence;
  }
  if (signal.dimension === "dish_preference" && signal.value && typeof signal.value === "object") {
    const values = (signal.value as { values?: string[] }).values;
    return values?.join(" / ") ?? signal.evidence;
  }
  if (signal.dimension === "budget") return signal.evidence;
  if (signal.dimension === "distance_tolerance") return signal.evidence === signal.value ? `${signal.value}m` : signal.evidence;
  if (signal.dimension === "meal_goal") {
    const labels: Record<string, string> = { quick: "快速解决", comfort: "想吃舒服点", satisfying: "想吃满足", relax: "轻松聊天", explore: "想尝鲜", occasion: "有仪式感" };
    return labels[String(signal.value)] ?? signal.evidence;
  }
  if (signal.dimension === "scene") {
    const labels: Record<string, string> = { work_meal: "工作餐", casual: "轻松聊天", date: "约会", friends_gathering: "朋友聚餐", business_meal: "商务用餐" };
    return labels[String(signal.value)] ?? signal.evidence;
  }
  if (signal.dimension === "work_stress") return signal.value === "high" ? "工作压力大" : signal.evidence;
  if (signal.dimension === "energy") return signal.value === "exhausted" ? "今天很累" : signal.evidence;
  if (signal.dimension === "unsupported_preference") return `暂不支持：${signal.evidence}`;
  return signal.evidence;
}

function isContextQuestion(question: PolicyQuestion): question is ContextQuestion {
  return question.question_kind === "context";
}

function counterfactualQuestionText(
  dimension: ContextDimension,
  context: UserContext,
): string {
  if (dimension === "cuisine_preference") return "这顿更想往哪个方向吃？";
  if (dimension === "distance_tolerance") {
    if (contextValue(context, "energy") === "exhausted") {
      return "今天挺累，更想就在附近解决吗？";
    }
    if (contextValue(context, "scene") === "date") {
      return "约会的话，远一点换更合适的店能接受吗？";
    }
    return "更想离得近一点，还是多看看几家？";
  }
  if (dimension === "meal_goal") {
    if (contextValue(context, "energy") === "exhausted") {
      return "今晚更想省点事，还是吃顿舒服的？";
    }
    if (contextValue(context, "scene") === "date") {
      return "今晚更想随意一点，还是有点仪式感？";
    }
    return "这顿更想省点事，还是认真吃好一点？";
  }
  const labels: Partial<Record<ContextDimension, string>> = {
    budget: "这顿更想轻松一点，还是预算放宽多看看？",
    scene: "这顿更接近哪种场景？",
    party_size: "这顿大概是自己吃，还是和人一起？",
    hunger: "现在大概有多饿？",
    energy: "现在还有多少精力？",
    mood: "今天更接近哪种心情？",
    work_stress: "今天工作压力怎么样？",
    novelty_preference: "这顿想稳一点，还是试点新的？",
    meal_occasion: "这顿大概想怎么吃？",
  };
  return labels[dimension] ?? "现在最值得确认的是这一点：";
}

function stableOptionId(value: unknown): string {
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Build a real ContextQuestion from the counterfactual's representative answers
 * for `dimension`. Every option value is one the real ranking/filter already
 * simulated, so answering it flows through the normal applyContextPatch path.
 * Returns null when no valid options can be formed (caller then keeps RANK).
 */
function synthesizeContextQuestion(
  dimension: ContextDimension,
  context: UserContext,
  candidates: CounterfactualCandidate[],
  usableCount: number,
  evaluation?: CounterfactualQuestionEvaluation,
): ContextQuestion | null {
  const answers = buildRepresentativeAnswers(dimension, context, candidates);
  const specific = answers.filter((answer) => {
    if (answer.is_anchor) return false;
    const scenario = evaluation?.answer_scenarios.find((item) =>
      !item.is_anchor && item.answer_label === answer.label);
    if (!scenario) return true;
    const changesCandidateSet = scenario.candidate_count > 0
      && scenario.candidate_count < usableCount;
    const changesRanking = scenario.top1_changed
      || scenario.top3_jaccard <= 0.8
      || scenario.rank_movement >= 0.12;
    return changesCandidateSet || changesRanking;
  });
  if (specific.length < 2) return null;
  const options: ContextQuestionOption[] = specific.map((answer) => {
    const scenario = evaluation?.answer_scenarios.find((item) =>
      !item.is_anchor && item.answer_label === answer.label);
    const count = dimension === "cuisine_preference" && answer.matches
      ? candidates.filter(answer.matches).length
      : scenario?.candidate_count
        ?? (answer.matches ? candidates.filter(answer.matches).length : usableCount);
    const label = dimension === "distance_tolerance"
      && typeof answer.value === "number"
      ? answer.value <= 500
        ? "就附近走走"
        : answer.value <= 1000
          ? "1km 左右都行"
          : answer.value <= 1500
            ? "1.5km 内多看看"
            : answer.value <= 2000
              ? "2km 内多看看"
              : "远一点也可以"
      : answer.label;
    return {
      id: stableOptionId(answer.value),
      label,
      value: answer.value,
      is_all: false,
      source_count: count,
      after_count: count,
      share: count / Math.max(usableCount, 1),
      members: [],
    };
  });
  options.push({
    id: "any",
    label: "都可以，你直接帮我选",
    value: "any",
    is_all: true,
    source_count: usableCount,
    after_count: usableCount,
    share: 1,
    members: [],
  });
  return {
    question_kind: "context",
    dimension,
    label: counterfactualQuestionText(dimension, context),
    score: 0,
    interaction_type: dimension === "cuisine_preference"
      ? "visual_choice"
      : specific.length === 2
        ? "binary"
        : "choice",
    options,
  };
}

type CounterfactualDebug = NonNullable<DebugSnapshot["counterfactual_question_value"]>;

/**
 * Convert a CounterfactualPlan into the /debug-serializable shape, resolving
 * restaurant ids to names so the panel can print "Top3: 店A / 店B / 店C". Pure.
 */
function serializeCounterfactualPlan(
  plan: CounterfactualPlan,
  sourceAction: AgentAction | null,
  byId: Map<string, PrototypeRestaurant>,
  outcome: CounterfactualDebug["outcome"] | "pending",
): CounterfactualDebug {
  const named = (ids: string[]) => ids.map((id) => ({ id, name: byId.get(id)?.name ?? id }));
  return {
    action: plan.action,
    selected_dimension: plan.selected_dimension,
    reason: plan.reason,
    source_action: sourceAction,
    outcome: outcome === "pending" ? "kept" : outcome,
    fallback_reason: null,
    baseline_top3: named(plan.baseline_top3),
    ranking_runs: plan.ranking_runs,
    evaluations: plan.evaluations.map((evaluation) => ({
      dimension: evaluation.dimension,
      semantic_compatibility: evaluation.semantic_compatibility,
      redundancy: evaluation.redundancy,
      conflict_risk: evaluation.conflict_risk,
      expected_ranking_impact: evaluation.expected_ranking_impact,
      answer_partition_quality: evaluation.answer_partition_quality,
      interaction_cost: evaluation.interaction_cost,
      question_value: evaluation.question_value,
      worth_asking: evaluation.worth_asking,
      reason: evaluation.reason,
      answer_scenarios: evaluation.answer_scenarios.map((scenario) => ({
        answer_label: scenario.answer_label,
        is_anchor: scenario.is_anchor,
        candidate_count: scenario.candidate_count,
        top3: named(scenario.top3),
        top1_changed: scenario.top1_changed,
        top3_jaccard: scenario.top3_jaccard,
        top5_jaccard: scenario.top5_jaccard,
        rank_movement: scenario.rank_movement,
      })),
    })),
    rejected: plan.rejected,
  };
}

function fallbackAction(question: V1Question): PolicyAction {
  return question.type === "distance" || question.type === "budget" ? "ASK_CONSTRAINT" : "ASK_PREFERENCE";
}

function policyActionForAgent(action: AgentAction, dimension?: ContextDimension): PolicyAction {
  if (action === "ASK") {
    if (dimension === "budget" || dimension === "distance_tolerance") return "ASK_CONSTRAINT";
    if (dimension === "cuisine_preference") return "ASK_PREFERENCE";
    return "ASK_CONTEXT";
  }
  return action === "STOP" ? "STOP" : "RANK";
}

function fallbackDimension(question: V1Question): ContextDimension {
  if (question.type === "distance") return "distance_tolerance";
  if (question.type === "budget") return "budget";
  return "cuisine_preference";
}

function patchFromV1(question: V1Question, option: V1Option, updatedAt: string): ContextPatch | null {
  if (option.is_all) return null;
  if (question.type === "distance" && typeof option.numeric_value === "number") {
    return { dimension: "distance_tolerance", value: option.numeric_value, source: "explicit", confidence: 1, updated_at: updatedAt };
  }
  if (question.type === "budget") {
    return { dimension: "budget", value: option.id as BudgetValue, source: "explicit", confidence: 1, updated_at: updatedAt };
  }
  if (question.type === "meal_intent" || question.type === "cuisine_group" || question.type === "specific_category") {
    return {
      dimension: "cuisine_preference",
      value: { level: question.type, values: option.members },
      source: "explicit",
      confidence: 1,
      updated_at: updatedAt,
    };
  }
  return null;
}

function recommendationReason(restaurant: PrototypeRestaurant, context: UserContext, rawText: string): string {
  // Grounded reason (v6.9): only clauses backed by real POI fields + the item
  // semantic profile. Never claims occasion/date fit without evidence — this is
  // what stopped a 早点店 from being praised as a great dinner.
  const occasion = resolveMealOccasion({
    context,
    raw_text: rawText,
    current_time: decisionNow(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }).meal_occasion;
  return recommendationReasonText(
    restaurant,
    buildRecommendationEvidence({ restaurant, context, occasion }),
  );
}

function virtualFoodEmoji(option: Pick<V1Option, "label" | "members">): string {
  const evidence = [option.label, ...option.members].join("|");
  if (/火锅|川湘|中式/.test(evidence)) return "🍲";
  if (/日料|日本|寿司/.test(evidence)) return "🍣";
  if (/韩餐|韩国/.test(evidence)) return "🥩";
  if (/西餐|异国|意式/.test(evidence)) return "🍝";
  if (/咖啡/.test(evidence)) return "☕";
  if (/甜品|烘焙/.test(evidence)) return "🍰";
  if (/茶饮|冷饮/.test(evidence)) return "🧋";
  if (/快餐|轻食/.test(evidence)) return "🍔";
  return "🍽️";
}

function isFoodPreferenceQuestion(question: PolicyQuestion): question is StrategyQuestion {
  return !isContextQuestion(question) && (question.type === "cuisine_group" || question.type === "specific_category");
}

const MEAL_INTENT_META: Record<string, { emoji: string; detail: string }> = {
  "正餐": { emoji: "🍚", detail: "认真吃顿饭" },
  "快速解决": { emoji: "⚡", detail: "快一点也好吃" },
  "咖啡甜品": { emoji: "🍰", detail: "来点甜的" },
  "其他餐饮": { emoji: "✨", detail: "看看别的灵感" },
};

function rationalOptionDetail(question: V1Question, option: V1Option): string | null {
  if (option.is_all) return null;
  if (question.type === "distance" && typeof option.numeric_value === "number") return `步行约 ${Math.max(2, Math.round(option.numeric_value / 80))} 分钟`;
  if (question.type === "budget") return option.after_count > option.source_count ? "价格未知的也先保留" : "按人均筛选";
  return null;
}

function QuestionOptionContent({ question, option }: { question: PolicyQuestion; option: PolicyOption }) {
  if (option.is_all) return <><span className="option-label">{displayOptionLabel(option)}</span><ChevronRight size={18} /></>;
  if (isContextQuestion(question)) {
    const contextOption = option as ContextQuestionOption;
    if (question.interaction_type === "visual_choice") {
      return <><span className="decision-option-copy"><strong>{displayOptionLabel(option)}</strong><small>{contextOption.after_count} 家候选</small></span><ChevronRight size={18} /></>;
    }
    const emoji = typeof contextOption.value === "string"
      ? CONTEXT_EMOJI[question.dimension]?.[contextOption.value]
      : undefined;
    return <><span className="scene-option-copy">{emoji && <span className="scene-emoji" aria-hidden="true">{emoji}</span>}<strong>{displayOptionLabel(option)}</strong></span><ChevronRight size={18} /></>;
  }
  if (question.type === "meal_intent") {
    const meta = MEAL_INTENT_META[option.label] ?? { emoji: "🍽️", detail: "跟着感觉选" };
    return <><span className="scene-option-copy"><span className="scene-emoji" aria-hidden="true">{meta.emoji}</span><strong>{displayOptionLabel(option)}</strong><small>{meta.detail}</small></span><ChevronRight size={18} /></>;
  }
  if (isFoodPreferenceQuestion(question)) {
    return <><span className="option-image-wrap is-virtual" aria-hidden="true">{virtualFoodEmoji(option as V1Option)}</span><span className="option-label">{displayOptionLabel(option)}</span><ChevronRight size={18} /></>;
  }
  return <><span className="rational-option-copy"><strong>{displayOptionLabel(option)}</strong><small>{rationalOptionDetail(question, option as V1Option)}</small></span><ChevronRight size={18} /></>;
}

const BUDGET_CHIP_LABELS: Record<string, string> = {
  lte_30: "人均30内",
  "30_60": "人均30-60",
  "60_100": "人均60-100",
  "100_200": "人均100-200",
  gt_200: "人均200+",
  lte_100: "人均100内",
  lte_200: "人均200内",
};

// Turn the already-understood UserContext into short human chips like 火锅 · 一个人.
// Only confirmed dimensions are shown; this is descriptive context, never a step counter.
function understoodContextChips(context: UserContext): string[] {
  const chips: string[] = [];
  const cuisine = contextValue(context, "cuisine_preference");
  if (cuisine?.values?.length) chips.push(cuisine.values.join(" / "));
  const dish = contextValue(context, "dish_preference");
  if (dish?.values?.length) chips.push(dish.values.join(" / "));
  const party = contextValue(context, "party_size");
  if (party) chips.push(party === "solo" ? "一个人" : party === "two_people" ? "两个人" : "多人");
  const occasion = contextValue(context, "meal_occasion");
  if (occasion) {
    const labels: Record<string, string> = { breakfast: "早餐", brunch: "早午餐", lunch: "午饭", afternoon_tea: "下午茶", dinner: "晚饭", late_night: "夜宵", snack: "垫一口" };
    chips.push(labels[occasion] ?? occasion);
  }
  const scene = contextValue(context, "scene");
  if (scene) {
    const labels: Record<string, string> = { work_meal: "工作餐", casual: "轻松", date: "约会", friends_gathering: "朋友聚餐", business_meal: "商务" };
    chips.push(labels[scene] ?? scene);
  }
  const goal = contextValue(context, "meal_goal");
  if (goal) {
    const labels: Record<string, string> = { quick: "快速解决", comfort: "吃舒服点", satisfying: "吃满足", relax: "轻松", explore: "想尝鲜", occasion: "有仪式感" };
    chips.push(labels[goal] ?? goal);
  }
  const budget = contextValue(context, "budget");
  if (budget) chips.push(BUDGET_CHIP_LABELS[budget] ?? String(budget));
  const distance = contextValue(context, "distance_tolerance");
  if (typeof distance === "number") chips.push(`${displayDistance(distance)}内`);
  return chips;
}

// Non-numeric question progress. The old fixed "N / N" counter was misleading because the
// Agent has no fixed question budget; we now show a reassurance line plus understood context.
function QuestionProgress({ context }: { context: UserContext }) {
  const chips = understoodContextChips(context);
  return <div className="progress-wrap" aria-label="正在帮你缩小选择">
    <div className="progress-copy"><span>正在帮你缩小选择</span></div>
    {chips.length > 0 && <div className="context-chip-row" aria-label="已经理解的信息">
      {chips.map((chip, index) => <span className="context-chip" key={`${chip}-${index}`}>{chip}</span>)}
    </div>}
  </div>;
}

function RestaurantFacts({
  restaurant,
  routeEta,
}: {
  restaurant: PrototypeRestaurant;
  routeEta?: { distance_meters: number; duration_seconds: number } | null;
}) {
  return <div className="facts" aria-label="餐厅信息">
    {restaurant.rating !== null && <span><Star size={15} fill="currentColor" /> {restaurant.rating.toFixed(1)}</span>}
    <span>{routeEta ? <Clock3 size={15} /> : <Navigation size={15} />} {routeEta ? `步行 ${Math.max(1, Math.ceil(routeEta.duration_seconds / 60))} 分钟` : displayDistance(restaurant.distance)}</span>
    <span><WalletCards size={15} /> {displayCost(restaurant.cost)}</span>
  </div>;
}

export default function App() {
  if (DEBUG_ENABLED && window.location.pathname === "/debug") return <DebugPage />;

  const [sessionId, setSessionId] = useState(nextSessionId);
  const track = useMemo(() => createAnalytics(sessionId), [sessionId]);
  const clickCountRef = useRef(0);
  const sessionStartedAt = useRef(performance.now());
  const questionStartedAt = useRef(performance.now());
  const locationGenerationRef = useRef(0);
  const resolvedSupplyRef = useRef<ResolvedSupplyState | null>(null);
  const recommendationLocationContextRef =
    useRef<ResolvedLocationContext | null>(null);
  const locationAbortRef = useRef<AbortController | null>(null);
  const supplyTransitionTimerRef = useRef<number | null>(null);
  const supplyConfirmInFlightRef = useRef(false);
  const agentAbortRef = useRef<AbortController | null>(null);
  const directedParseAbortRef = useRef<AbortController | null>(null);
  const rejectGenerationRef = useRef(0);
  const rejectAbortRef = useRef<AbortController | null>(null);
  const rejectInFlightRef = useRef(false);
  const [feedbackEffect, setFeedbackEffect] = useState<DebugSnapshot["feedback_effect"]>(null);
  const [feedbackChangeReason, setFeedbackChangeReason] =
    useState<FeedbackRecommendationChange | null>(null);
  // Latest Counterfactual Question Value plan (Question Planner V2). Held in a ref
  // because it is produced inside selectQuestion (an async event handler) and only
  // ever read by the /debug snapshot effect — it must not trigger re-renders.
  const counterfactualPlanRef = useRef<DebugSnapshot["counterfactual_question_value"]>(null);
  // Dimensions the user explicitly deferred in the First Round ("都可以/还没定").
  // The Counterfactual Planner must NOT re-ask these (spec §14 state B), so they
  // are disqualified as user_deferred inside reconcileWithCounterfactual. Held in
  // a ref so it survives the whole decision session without prop threading.
  const deferredDimensionsRef = useRef<Set<ContextDimension>>(new Set());
  // Current home quick chips (dynamic, from real supply). Kept in a ref so the
  // toggle handler and context builder can resolve a chip label → its patch
  // without threading the memoised list through every closure.
  const homeQuickChipsRef = useRef<Array<{ label: string; dimension: ContextDimension; value: unknown }>>([]);
  const [view, setView] = useState<View>("location");
  const [error, setError] = useState("");
  const [locationName, setLocationName] = useState("");
  const [activeLocation, setActiveLocation] = useState<DecisionLocation | null>(null);
  const [locationState, setLocationState] = useState<LocationState>("idle");
  const [permissionState, setPermissionState] = useState<LocationPermissionState>("unknown");
  const [locationDiagnostic, setLocationDiagnostic] = useState<LocationDiagnostic>(EMPTY_LOCATION_DIAGNOSTIC);
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [locationSwitching, setLocationSwitching] = useState(false);
  const [locationSwitchError, setLocationSwitchError] = useState("");
  const [supplyUnderstandingPhase, setSupplyUnderstandingPhase] =
    useState<SupplyUnderstandingPhase>("idle");
  const [supplyUnderstandingConfirmedAt, setSupplyUnderstandingConfirmedAt] =
    useState<string | null>(null);
  const [resolvedSupply, setResolvedSupply] =
    useState<ResolvedSupplyState | null>(null);
  const [recommendationLocationContext, setRecommendationLocationContext] =
    useState<ResolvedLocationContext | null>(null);
  const [source, setSource] = useState("");
  const [decisionIntent, setDecisionIntent] = useState<DecisionIntent | null>(null);
  const [rawFreeText, setRawFreeText] = useState("");
  const [freeTextParse, setFreeTextParse] = useState<FreeTextParseResponse | null>(null);
  const [understandingState, setUnderstandingState] = useState<UnderstandingState>("idle");
  const [directedText, setDirectedText] = useState("");
  const [directedContext, setDirectedContext] = useState<UserContext>(createUserContext);
  const [dismissedIntentDimensions, setDismissedIntentDimensions] = useState<Set<ContextDimension>>(new Set());
  const [selectedDirectedChips, setSelectedDirectedChips] = useState<Set<string>>(new Set());
  // First Round is one supply-aware Decision Card. The planner owns the
  // dimension/options; the user answers once or the flow skips it entirely.
  const [entrySource, setEntrySource] = useState<"expression" | "no_preference">("no_preference");
  const [firstRoundBase, setFirstRoundBase] = useState<UserContext>(createUserContext);
  const [firstRoundResult, setFirstRoundResult] = useState<FirstRoundResult | null>(null);
  // The value-driven plan for THIS first round: which dimension won and why the
  // rest were skipped. Drives the single Decision Card and debug panel.
  const [firstRoundPlan, setFirstRoundPlan] = useState<FirstRoundPlan | null>(null);
  const [questionTextOpen, setQuestionTextOpen] = useState(false);
  const [questionText, setQuestionText] = useState("");
  const [parseError, setParseError] = useState("");
  const [understandingUiFallbackUsed, setUnderstandingUiFallbackUsed] = useState(false);
  const [understandingUiError, setUnderstandingUiError] = useState<string | null>(null);
  const [initialCount, setInitialCount] = useState(0);
  const [candidates, setCandidates] = useState<PrototypeRestaurant[]>([]);
  const [answers, setAnswers] = useState<V1Answer[]>([]);
  const [answered, setAnswered] = useState<Set<V1QuestionType>>(new Set());
  const [question, setQuestion] = useState<PolicyQuestion>();
  const [consecutiveAll, setConsecutiveAll] = useState(0);
  const [ranking, setRanking] = useState<V1RankingItem[]>([]);
  const [baseRanking, setBaseRanking] = useState<V2RankingItem[]>([]);
  const [fullCandidates, setFullCandidates] = useState<PrototypeRestaurant[]>([]);
  const [recommendationSession, setRecommendationSession] = useState<RecommendationSessionState>(readRecommendationSession);
  const [recommendationState, setRecommendationState] = useState<RecommendationState>({ type: "loading" });
  const [rejecting, setRejecting] = useState(false);
  const [rejectTransition, setRejectTransition] = useState<"idle" | "leaving">("idle");
  const [rejectTextOpen, setRejectTextOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");
  const [routeEta, setRouteEta] = useState<{ distance_meters: number; duration_seconds: number } | null>(null);
  const [userContext, setUserContext] = useState<UserContext>(createUserContext);
  const [contextStrategy, setContextStrategy] = useState<CompiledContextStrategy>(() => compileContextStrategy(createUserContext()));
  const [questionHistory, setQuestionHistory] = useState<QuestionHistoryEntry[]>([]);
  const [funnel, setFunnel] = useState<FunnelStep[]>([]);
  // Canonical count of questions actually shown to and answerable by the user in the
  // current decision flow. Incremented ONLY when a question is rendered; never by
  // internal agent decide/observe/fallback/tool/recovery/rerender steps.
  const [visibleQuestionCount, setVisibleQuestionCount] = useState(0);
  const [questionSnapshots, setQuestionSnapshots] = useState<QuestionSnapshot[]>([]);
  const [decisionQuestions, setDecisionQuestions] =
    useState<DebugSnapshot["decision_questions"]>([]);
  const agentTraceRef = useRef<AgentTraceStep[]>([]);
  const [agentTrace, setAgentTrace] = useState<AgentTraceStep[]>([]);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [rerankNote, setRerankNote] = useState("");
  const [decisionTransition, setDecisionTransition] = useState({
    title: "正在比较附近的选择",
    detail: "每次回答都会重新跑真实候选和排序",
  });
  const [selecting, setSelecting] = useState(false);
  const heroPool = resolvedSupply?.pool ?? null;
  const resolvedLocationContext = resolvedSupply?.location ?? null;
  const supplySnapshot = resolvedSupply?.snapshot ?? null;
  const [mapDisplayPool, setMapDisplayPool] = useState<MapDisplayPool | null>(null);
  const [candidateQuality, setCandidateQuality] = useState<{
    funnel: CandidateQualityFunnel | null;
    diagnostics: VenueQualityDiagnostic[];
  }>({ funnel: null, diagnostics: [] });
  const [finalGuardDebug, setFinalGuardDebug] = useState<DebugSnapshot["final_guard"]>({
    original_top1: null,
    guard_pass: null,
    guard_reject_reason: [],
    replacement_top1: null,
  });

  const bumpClick = () => {
    clickCountRef.current += 1;
    return clickCountRef.current;
  };

  const replaceAgentTrace = (next: AgentTraceStep[]) => {
    agentTraceRef.current = next;
    setAgentTrace(next);
  };

  const appendAgentTrace = (step: AgentTraceStep) => {
    replaceAgentTrace([...agentTraceRef.current, step].slice(-30));
  };

  const updateLatestAgentTrace = (update: (step: AgentTraceStep) => AgentTraceStep) => {
    if (!agentTraceRef.current.length) return;
    const next = [...agentTraceRef.current];
    next[next.length - 1] = update(next[next.length - 1]);
    replaceAgentTrace(next);
  };

  const appendDecisionQuestion = (
    entry: DebugSnapshot["decision_questions"][number],
  ) => {
    setDecisionQuestions((current) => [...current, entry].slice(-12));
  };

  const buildFeedbackQuestionInput = (
    currentRestaurant: PrototypeRestaurant,
  ): FeedbackQuestionInput => {
    const restaurantById = new Map(
      [...fullCandidates, ...candidates, currentRestaurant]
        .map((restaurant) => [restaurant.id, restaurant]),
    );
    const rejectedIds = new Set(
      recommendationSession.exposure.session_rejected_restaurants,
    );
    const askedDimensions = [
      ...questionHistory.flatMap((entry) => entry.dimension ? [entry.dimension] : []),
      ...(firstRoundResult?.selected.map((entry) => entry.dimension) ?? []),
    ];
    return {
      currentRestaurant,
      userPreferences: userContext,
      interactionHistory: {
        asked_dimensions: askedDimensions,
        feedback: (recommendationSession.reject_history ?? []).map((entry) => {
          const restaurant = restaurantById.get(entry.restaurant_id);
          return {
            restaurant_id: entry.restaurant_id,
            category: entry.category ?? restaurant?.specific_category ?? null,
            cuisine_group: entry.cuisine_group ?? restaurant?.cuisine_group ?? null,
            action: entry.reason,
            dimension: (entry.feedback_dimension as FeedbackDimension | undefined)
              ?? legacyFeedbackDimension(entry.reason),
            value: entry.feedback_value ?? entry.reason,
          };
        }),
        recommended_restaurant_ids: Object.keys(
          recommendationSession.exposure.restaurant_exposure_count,
        ),
      },
      remainingCandidates: candidates.filter((restaurant) =>
        restaurant.id !== currentRestaurant.id && !rejectedIds.has(restaurant.id)),
      remainingSupplySummary:
        agentTrace.at(-1)?.observe.nearby_supply_summary ?? null,
    };
  };

  useEffect(() => {
    if (!DEBUG_ENABLED) return;
    const baseById = new Map(baseRanking.map((item) => [item.restaurant.id, item]));
    const diversityById = new Map(recommendationSession.contributions.map((item) => [item.restaurant_id, item]));
    const restaurantById = new Map(fullCandidates.map((restaurant) => [restaurant.id, restaurant]));
    for (const restaurant of candidates) restaurantById.set(restaurant.id, restaurant);
    const allowedIds = new Set(baseRanking.map((item) => item.restaurant.id));
    const rejectedIds = new Set(recommendationSession.exposure.session_rejected_restaurants);
    const activeMealMode = mealFitMode(userContext, rawFreeText || directedText, decisionNow());
    const mealOccasion = resolveMealOccasion({
      context: userContext,
      raw_text: rawFreeText || directedText,
      current_time: decisionNow(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const debugSignals = freeTextParse
      ? [
        ...freeTextParse.understanding.hard_constraints,
        ...freeTextParse.understanding.soft_preferences,
        ...freeTextParse.understanding.context,
        ...freeTextParse.understanding.negative_preferences,
      ].filter((signal) =>
        signal.dimension === "unsupported_preference"
        || !dismissedIntentDimensions.has(signal.dimension))
      : [];
    const qualityDiagnostics = candidateQuality.diagnostics.map((diagnostic) => {
      const base = baseById.get(diagnostic.restaurant_id);
      const restaurant = restaurantById.get(diagnostic.restaurant_id);
      const finalGuard = restaurant
        ? validateFinalRecommendation(restaurant, {
          mode: activeMealMode,
          allowed_candidate_ids: allowedIds,
          rejected_restaurant_ids: rejectedIds,
        })
        : { pass: false, rejection_reasons: ["restaurant_missing"] };
      return {
        ...diagnostic,
        base_score: base?.score.total ?? null,
        distance_score: base?.score.distance ?? null,
        final_score: diversityById.get(diagnostic.restaurant_id)?.final_score
          ?? base?.score.total
          ?? null,
        final_guard_pass: finalGuard.pass,
        final_guard_reject_reason: finalGuard.rejection_reasons,
      };
    });
    const snapshot: DebugSnapshot = {
      updated_at: new Date().toISOString(),
      session_id: sessionId,
      location_name: resolvedLocationContext?.displayName ?? locationName,
      source: resolvedLocationContext?.source ?? source,
      location_context: resolvedLocationContext,
      recommendation_location_context: recommendationLocationContext,
      supply_snapshot: supplySnapshot,
      supply_snapshot_invariants: supplySnapshot ? {
        violations: supplySnapshotInvariantViolations(supplySnapshot),
        recommendation_location_matches: recommendationLocationContext
          ? supplySnapshot.locationId === recommendationLocationContext.locationId
            && supplySnapshot.locationGeneration === recommendationLocationContext.generation
          : null,
      } : null,
      decision_intent: decisionIntent,
      raw_free_text: rawFreeText || null,
      free_text_parse: freeTextParse,
      understanding: {
        state: understandingState,
        raw_text: rawFreeText || null,
        local_parse: freeTextParse?.local_parse ?? [],
        deepseek_parse: freeTextParse?.deepseek_parse ?? [],
        merged_parse: freeTextParse?.merged_parse ?? [],
        parse_conflicts: freeTextParse?.parse_conflicts ?? [],
        displayed_chips: debugSignals.map(intentSignalLabel),
        deepseek_raw_response: freeTextParse?.deepseek_raw_response ?? null,
        deepseek_normalized: freeTextParse?.deepseek_normalized ?? [],
        merged_understanding: freeTextParse?.merged_understanding
          ?? EMPTY_INTENT_UNDERSTANDING,
        normalize_warnings: freeTextParse?.normalize_warnings ?? [],
        parse_error: freeTextParse?.parse_error ?? null,
        ui_fallback_used: understandingUiFallbackUsed
          || freeTextParse?.ui_fallback_used === true,
        ui_error_stack: understandingUiError,
      },
      meal_occasion: mealOccasion,
      final_guard: finalGuardDebug,
      initial_count: initialCount,
      current_count: candidates.length,
      stop_reason: stopReason,
      funnel,
      questions: questionSnapshots,
      ranking,
      base_ranking: baseRanking.slice(0, 100),
      user_context: userContext,
      context_strategy: contextStrategy,
      question_history: questionHistory,
      map_display_pool: {
        district_count: mapDisplayPool?.districts.length ?? 0,
        restaurant_count: mapDisplayPool?.restaurants.length ?? 0,
        cached_district_count: mapDisplayPool?.districts.filter((district) => district.cache_status === "cached").length ?? 0,
      },
      recommendation_pool: {
        initial_count: initialCount,
        current_count: candidates.length,
        eligibility_rejected: heroPool?.eligibility?.rejected ?? 0,
      },
      latest_policy: questionSnapshots.length ? {
        action: stopReason ? "RANK" : questionSnapshots.at(-1)?.action ?? "RANK",
        dimension: stopReason ? undefined : questionSnapshots.at(-1)?.dimension,
        question: stopReason ? undefined : questionSnapshots.at(-1)?.selected?.label,
        policy_source: stopReason ? "fallback_v1" : questionSnapshots.at(-1)?.policy_source ?? "fallback_v1",
        fallback_reason: stopReason ?? questionSnapshots.at(-1)?.fallback_reason,
      } : null,
      location_diagnostic: locationDiagnostic,
      recall: heroPool?.recall ?? null,
      spatial_recall: heroPool?.spatial_recall ?? null,
      meal_fit_distribution: fullCandidates.reduce<Record<string, number>>((counts, restaurant) => {
        const mealType = restaurant.meal_fit?.meal_type ?? "unknown";
        counts[mealType] = (counts[mealType] ?? 0) + 1;
        return counts;
      }, {}),
      recommendation_session: recommendationSession,
      agent_trace: agentTrace,
      candidate_quality: {
        funnel: candidateQuality.funnel,
        diagnostics: qualityDiagnostics,
      },
      supply_understanding: (() => {
        if (supplyUnderstandingPhase === "idle") return null;
        return {
          phase: supplyUnderstandingPhase,
          raw_recall_count: supplySnapshot?.rawSupplyCount ?? null,
          final_usable_count: supplySnapshot?.eligibleSupplyCount ?? null,
          within_1km_count: supplySnapshot?.within1kmCount ?? null,
          top_clusters: supplySnapshot?.categoryDistribution.slice(0, 5).map((item) => ({
            key: item.category,
            label: item.label,
            count: item.count,
          })) ?? [],
          confirmed_at: supplyUnderstandingConfirmedAt,
          location_name: resolvedLocationContext?.displayName
            ?? locationDiagnostic.location_name,
          meal_period_label: currentMealPeriodLabel(
            supplySnapshot ? new Date(supplySnapshot.generatedAt) : decisionNow(),
          ),
          expanded_range: supplySnapshot?.expandedRange ?? null,
          sparse: supplySnapshot
            ? supplySnapshot.supplyQuality === "poor"
            : null,
        };
      })(),
      food_supply_rail: buildFoodSupplyRail(
        supplySnapshot?.categoryDistribution.map((item) => ({
          key: item.category,
          label: item.label,
          count: item.count,
        })) ?? [],
      ).map((item) => ({
        category_key: item.category_key,
        category: item.label,
        count: item.count,
        asset_key: item.asset_key,
      })),
      supply_understanding_transition: {
        phase: supplyUnderstandingPhase,
        location_name: resolvedLocationContext?.displayName ?? null,
        recalled_count: supplySnapshot?.rawSupplyCount ?? null,
        final_usable_count: supplySnapshot?.eligibleSupplyCount ?? null,
        one_km_count: supplySnapshot?.within1kmCount ?? null,
        expanded_range: supplySnapshot?.expandedRange ?? null,
        top_clusters: supplySnapshot?.categoryDistribution.slice(0, 5).map((item) => ({
          key: item.category,
          label: item.label,
          count: item.count,
        })) ?? [],
        confirmed_at: supplyUnderstandingConfirmedAt,
      },
      agent_supply_context: (() => {
        const latest = agentTrace.at(-1);
        if (!latest) return null;
        const supply = latest.observe.nearby_supply_summary;
        const decide = latest.decide;
        const asked = decide.dimension ?? null;
        const distinctCuisines = supply ? Object.keys(supply.cuisine_distribution).length : 0;
        const impact = decide.agent_action !== "ASK"
          ? `动作 ${decide.agent_action}，未新增提问`
          : asked === "cuisine_preference"
            ? `附近有 ${distinctCuisines} 类菜系，问菜系可显著切分候选集合`
            : supply && supply.top_cuisine_clusters.length >= 2
              ? `按 ${asked ?? "该维度"} 提问，用于在 ${supply.top_cuisine_clusters.slice(0, 2).map((cluster) => cluster.label).join(" / ")} 等真实供给间做区分`
              : `按 ${asked ?? "该维度"} 提问`;
        return {
          supply_summary_sent_to_llm: supply ?? null,
          supply_sensitive_question: {
            dimension: asked,
            question: decide.question ?? null,
            action: decide.agent_action ?? null,
          },
          expected_ranking_impact: impact,
        };
      })(),
      interaction_counters: {
        // The ONLY user-facing count: questions actually rendered and answered.
        visible_question_count: visibleQuestionCount,
        // Every OBSERVE→DECIDE loop the Agent ran, including internal ones the user never saw.
        agent_decision_count: agentTrace.length,
        // OBSERVE snapshots taken (one per trace step).
        observe_count: agentTrace.filter((step) => Boolean(step.observe)).length,
        // Tool invocations (EXPAND_RECALL / route eta / etc.), never counted as questions.
        tool_call_count: agentTrace.filter((step) =>
          step.decide.agent_action === "CALL_TOOL"
          || step.decide.agent_action === "EXPAND_RECALL"
          || Boolean(step.tool)).length,
      },
      question_selection: (() => {
        const latest = agentTrace.at(-1);
        if (!latest) return null;
        const observed = latest.observe;
        // Score every dimension the Agent could have asked at this step, so /debug
        // can explain both the chosen question and why others were rejected.
        const candidates = observed.allowed_dimensions.map((dimension) =>
          questionAskWorthiness(dimension, observed));
        return {
          action: latest.guardrail.final_action,
          selected_dimension: latest.decide.dimension,
          override_reason: latest.guardrail.override_reason,
          has_strong_intent: hasStrongIntent(observed),
          candidates: candidates.sort((a, b) => b.ask_value - a.ask_value),
        };
      })(),
      reject_reason_selection: (() => {
        const current = ranking[0]?.restaurant as PrototypeRestaurant | undefined;
        if (!current) return null;
        const question = generateFeedbackQuestion(
          buildFeedbackQuestionInput(current),
        );
        const rejected = new Set(
          recommendationSession.exposure.session_rejected_restaurants,
        );
        const exposed = recommendationSession.exposure.restaurant_exposure_count;
        const freshUnshownCount = baseRanking.filter((item) =>
          !rejected.has(item.restaurant.id)
          && !(exposed[item.restaurant.id] ?? 0)).length;
        return {
          current_restaurant: {
            id: current.id,
            name: current.name,
            category: current.specific_category,
            cuisine_group: current.cuisine_group,
            avg_price: current.cost,
            distance: current.distance,
            tags: current.tags,
            scene_tags: current.meal_fit?.semantic_tags ?? [],
          },
          title: question.title,
          subtitle: question.subtitle ?? null,
          detected_attributes: question.detected_attributes,
          already_asked: question.already_asked,
          recent_feedback: question.recent_feedback,
          remaining_supply: question.remaining_supply,
          selected_options: question.options.map((option) => ({
            id: option.id,
            label: option.label,
            description: option.description,
            dimension: option.dimension,
            value: option.value,
            action: option.action,
            target_count: option.target_count,
          })),
          generation_debug: question.generation_debug,
          candidate_dimensions: question.candidate_dimensions,
          next_action: decideNextAction({
            feedback: null,
            feedback_question_shown: false,
            fresh_unshown_count: freshUnshownCount,
            recall_complete: heroPool?.recall.complete ?? false,
          }),
        };
      })(),
      feedback_effect: feedbackEffect,
      counterfactual_question_value: counterfactualPlanRef.current,
      first_round_preference: firstRoundResult ? {
        entry_source: entrySource,
        raw_expression: entrySource === "expression" ? (rawFreeText || directedText || null) : null,
        known_before: firstRoundResult.known_before,
        selected: firstRoundResult.selected,
        explicit_any: firstRoundResult.explicit_any,
        unknown_after: FIRST_ROUND_DIMENSIONS.filter((dimension) =>
          contextValue(firstRoundResult.context, dimension) === null
          && !firstRoundResult.explicit_any.includes(dimension)),
        context_after: firstRoundResult.context,
      } : null,
      first_round_plan: firstRoundPlan ? {
        entry_source: entrySource,
        candidate_count: firstRoundPlan.candidate_count,
        known_dimensions: firstRoundPlan.known_dimensions,
        prefilled_dimensions: prefilledDimensions(firstRoundBase),
        explicit_any: [...deferredDimensionsRef.current],
        ranking_runs: firstRoundPlan.ranking_runs,
        selected_question: firstRoundPlan.question ? {
          dimension: firstRoundPlan.question.dimension,
          question: firstRoundPlan.question.question,
          options: firstRoundPlan.question.options.map((option) => ({
            label: option.label,
            candidate_count: option.candidate_count,
            candidate_share: option.candidate_share,
            is_any: option.is_any,
          })),
        } : null,
        evaluated_dimensions: firstRoundPlan.evaluations,
        skipped_dimensions: firstRoundPlan.skipped,
      } : null,
      decision_questions: decisionQuestions,
      restaurant_semantic_profiles: (() => {
        const source = baseRanking.length ? baseRanking : ranking as V2RankingItem[];
        if (!source.length) return null;
        const occasion = resolveMealOccasion({
          context: userContext,
          raw_text: rawFreeText || directedText,
          current_time: decisionNow(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }).meal_occasion;
        const allowed = new Set(candidates.map((restaurant) => restaurant.id));
        const rejected = new Set(recommendationSession.exposure.session_rejected_restaurants);
        const mode = mealFitMode(userContext, rawFreeText || directedText, decisionNow());
        return {
          occasion,
          items: source.slice(0, 10).map((item) => {
            const restaurant = item.restaurant as PrototypeRestaurant;
            const fit = restaurant.meal_fit;
            const guard = validateFinalRecommendation(restaurant, {
              mode,
              allowed_candidate_ids: allowed,
              rejected_restaurant_ids: rejected,
              context: userContext,
              occasion,
            });
            return {
              poi_id: restaurant.id,
              name: restaurant.name,
              rank: item.rank,
              occasion_fit: fit?.occasion_fit ?? {},
              goal_fit: fit?.goal_fit ?? {},
              party_fit: fit?.party_fit ?? {},
              scene_fit: fit?.scene_fit ?? {},
              semantic_tags: fit?.semantic_tags ?? [],
              fit_confidence: fit?.fit_confidence ?? 0,
              base_score: item.score.rating,
              semantic_fit_adjustment: item.score.semantic_fit_adjustment ?? 0,
              semantic_conflict_penalty: item.score.semantic_conflict_penalty ?? 0,
              final_score: item.score.total,
              semantic_guard_pass: !guard.rejection_reasons.includes("semantic_meal_conflict"),
              guard_reject_reason: guard.rejection_reasons,
            };
          }),
        };
      })(),
    };
    localStorage.setItem(DEBUG_STORAGE_KEY, JSON.stringify(snapshot));
  }, [agentTrace, baseRanking, candidateQuality, candidates, contextStrategy, decisionIntent, decisionQuestions, directedText, dismissedIntentDimensions, entrySource, feedbackEffect, finalGuardDebug, firstRoundBase, firstRoundPlan, firstRoundResult, freeTextParse, fullCandidates, funnel, heroPool, initialCount, locationDiagnostic, locationName, mapDisplayPool, questionHistory, questionSnapshots, ranking, rawFreeText, recommendationLocationContext, recommendationSession, resolvedLocationContext, sessionId, source, stopReason, supplySnapshot, supplyUnderstandingConfirmedAt, supplyUnderstandingPhase, understandingState, understandingUiError, understandingUiFallbackUsed, userContext, visibleQuestionCount]);

  useEffect(() => {
    sessionStorage.setItem(SESSION_MEMORY_STORAGE_KEY, JSON.stringify(recommendationSession));
  }, [recommendationSession]);

  useEffect(() => {
    const restaurant = ranking[0]?.restaurant as PrototypeRestaurant | undefined;
    if (view !== "recommendation" || recommendationState.type !== "result" || !activeLocation || !restaurant?.location) {
      setRouteEta(null);
      return;
    }
    const destination = restaurant.location.split(",").map(Number);
    if (destination.length !== 2 || !destination.every(Number.isFinite)) {
      setRouteEta(null);
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      origin: `${activeLocation.lng},${activeLocation.lat}`,
      destination: `${destination[0]},${destination[1]}`,
    });
    void fetch(`/api/route-eta?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as { distance_meters?: number; duration_seconds?: number };
        if (!response.ok || !Number.isFinite(body.distance_meters) || !Number.isFinite(body.duration_seconds)) return;
        setRouteEta({ distance_meters: body.distance_meters as number, duration_seconds: body.duration_seconds as number });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activeLocation, ranking, recommendationState.type, view]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [view, question?.label]);

  // Shared REAL ranking pipeline: (hypothetical context) → ordered restaurant ids,
  // running the exact buildCandidatePipeline + rankV2 that produces the live
  // recommendation over a FIXED pool and FIXED prior answers. Both the First Round
  // Planner and the Counterfactual Question Planner inject this — one ranking path,
  // never a mock. Pure w.r.t. the real UserContext (each call clones via patches).
  const buildRankingPipeline = (config: {
    poolRestaurants: PrototypeRestaurant[];
    understanding: IntentUnderstanding | null;
    rawText: string;
    answers: V1Answer[];
  }) => (context: UserContext): string[] => {
    const pipeline = buildCandidatePipeline({
      restaurants: config.poolRestaurants,
      context,
      understanding: config.understanding,
      raw_text: config.rawText,
    });
    return rankV2(pipeline.candidates, config.answers, context, pipeline.candidates.length)
      .ranking.map((item) => item.restaurant.id);
  };

  // Minimal candidate view for the planners (full objects live in the pipeline).
  const toCounterfactualCandidates = (restaurants: PrototypeRestaurant[]): CounterfactualCandidate[] =>
    restaurants.map((restaurant) => ({
      id: restaurant.id,
      cost: restaurant.cost,
      distance: restaurant.distance,
      specific_category: restaurant.specific_category,
      cuisine_group: restaurant.cuisine_group,
    }));

  // Question Planner V2 — Counterfactual Ranking. Given the selection the model +
  // server guardrail produced, decide the FINAL ASK/RANK by simulating each
  // candidate question's representative answers through the REAL ranking pipeline
  // (buildCandidatePipeline + rankV2 over the same restaurant pool), and keeping
  // only questions that actually move the Top ranking. This reconciles the
  // network policy (which only sees the AgentState summary) with the real,
  // full-restaurant ranking that produces the live recommendation.
  //
  // It NEVER mutates real state: it patches a cloned UserContext per simulation.
  // On any failure it degrades to the V1 selection and records fallback_reason.
  const reconcileWithCounterfactual = (args: {
    selection: AgentPolicyResponse;
    pool: PoiResponse;
    restaurants: PrototypeRestaurant[];
    answers: V1Answer[];
    context: UserContext;
    state: AgentState;
    parseOverride?: FreeTextParseResponse | null;
  }): AgentPolicyResponse => {
    const { selection, state } = args;
    const sourceAction = selection.final_action;
    const actionableKnownCount = state.already_known_dimensions
      .filter((dimension) => dimension !== "meal_occasion").length;
    if (sourceAction === "RANK"
      && state.decision_intent === "directed"
      && actionableKnownCount >= 2) {
      counterfactualPlanRef.current = {
        action: "RANK",
        selected_dimension: null,
        reason: "directed_context_sufficient",
        source_action: sourceAction,
        outcome: "kept",
        fallback_reason: null,
        baseline_top3: [],
        ranking_runs: 0,
        evaluations: [],
        rejected: [],
      };
      return selection;
    }
    // Reconcile every ASK/RANK. Legacy V1 fallback questions may still be emitted
    // when the Agent API is unavailable, but they are never shown directly: the
    // deterministic counterfactual planner still owns the final dimension/options.
    const isContextAsk = selection.final_action === "ASK"
      && Boolean(selection.question)
      && selection.question?.question_kind === "context"
      && Boolean(selection.dimension);
    const isAsk = selection.final_action === "ASK" && Boolean(selection.question);
    const isRank = selection.final_action === "RANK" || selection.final_action === "STOP";
    if (!isAsk && !isRank) {
      counterfactualPlanRef.current = {
        action: "RANK", selected_dimension: null, reason: "non_context_action",
        source_action: sourceAction, outcome: "not_applicable", fallback_reason: null,
        baseline_top3: [], ranking_runs: 0, evaluations: [], rejected: [],
      };
      return selection;
    }

    try {
      const understanding = contextValue(args.context, "decision_intent") === "directed"
        ? args.parseOverride?.understanding ?? freeTextParse?.understanding ?? EMPTY_INTENT_UNDERSTANDING
        : null;
      const rawText = rawFreeText || directedText;
      const poolRestaurants = args.pool.restaurants;
      const byId = new Map(poolRestaurants.map((restaurant) => [restaurant.id, restaurant]));
      // The REAL ranking pipeline, parameterised only by a hypothetical context.
      const rankingPipeline = buildRankingPipeline({
        poolRestaurants,
        understanding,
        rawText,
        answers: args.answers,
      });
      const candidates = toCounterfactualCandidates(args.restaurants);
      // The dimensions worth considering: those the Agent could still ask.
      const dimensions = state.allowed_dimensions;
      const deferred = deferredDimensionsRef.current;
      const plan = planQuestionByCounterfactual({
        dimensions,
        context: args.context,
        candidates,
        rankingPipeline,
        qualify: (dimension) => {
          // Spec §14/§19: a dimension the user explicitly marked "都可以/还没定" in
          // the first round must NOT be re-asked, even if it would move the ranking.
          if (deferred.has(dimension)) {
            return {
              semantic_compatibility: 0,
              redundancy: 1,
              conflict_risk: 0,
              disqualified: true,
              reason: "user_deferred",
              priority: 0,
            };
          }
          const firstRoundGate = firstRoundQualify(dimension, args.context);
          if (firstRoundGate.disqualified) {
            return {
              ...firstRoundGate,
              priority: 0,
            };
          }
          return dimensionQualifier(dimension, state);
        },
        prior_question_count: state.question_count,
        now: decisionNow().toISOString(),
      });
      counterfactualPlanRef.current = serializeCounterfactualPlan(plan, sourceAction, byId, "pending");
      const usableCount = state.candidate_summary.usable_count;

      // The FINAL ASK/RANK is decided by Counterfactual Question Value, not by the
      // model's dimension weights. Three outcomes:
      if (plan.action === "RANK") {
        // No question moves the Top ranking enough to be worth a tap -> RANK.
        counterfactualPlanRef.current = serializeCounterfactualPlan(
          plan, sourceAction, byId, isRank ? "kept" : "downgraded_to_rank");
        appendDecisionQuestion({
          stage: "agent",
          candidate_count: args.restaurants.length,
          action: "RANK",
          evaluated_dimensions: plan.evaluations.map((evaluation) => ({
            dimension: evaluation.dimension,
            expected_impact: evaluation.expected_ranking_impact,
            candidate_partition: evaluation.answer_partition_quality,
            question_value: evaluation.question_value,
            selected: false,
            reason: evaluation.reason,
          })),
          selected_dimension: null,
          question: null,
          options: [],
        });
        if (isRank) return selection;
        return {
          ...selection,
          agent_action: "RANK",
          final_action: "RANK",
          guardrail_override: true,
          override_reason: "COUNTERFACTUAL_NO_VALUABLE_QUESTION",
          dimension: undefined,
          question: undefined,
        };
      }

      // plan.action === "ASK": deterministic ranking owns dimension AND options.
      // DeepSeek may only contribute the natural-language question when it picked
      // the same dimension.
      const synthesized = plan.selected_dimension
        ? synthesizeContextQuestion(
          plan.selected_dimension,
          args.context,
          candidates,
          usableCount,
          plan.evaluations.find((evaluation) =>
            evaluation.dimension === plan.selected_dimension),
        )
        : null;
      if (!synthesized) {
        // Could not build a valid question for the winning dimension (e.g. options
        // collapsed) — do not ship a broken ASK. Keep the model action; record it.
        counterfactualPlanRef.current = serializeCounterfactualPlan(
          plan, sourceAction, byId, isRank ? "kept" : "downgraded_to_rank");
        if (isRank) return selection;
        return {
          ...selection,
          agent_action: "RANK",
          final_action: "RANK",
          guardrail_override: true,
          override_reason: "COUNTERFACTUAL_QUESTION_UNBUILDABLE",
          dimension: undefined,
          question: undefined,
        };
      }
      const modelWording = isContextAsk
        && selection.dimension === plan.selected_dimension
        && selection.question?.label
        ? selection.question.label
        : null;
      const deterministicQuestion = modelWording
        ? { ...synthesized, label: modelWording }
        : synthesized;
      appendDecisionQuestion({
        stage: "agent",
        candidate_count: args.restaurants.length,
        action: "ASK",
        evaluated_dimensions: plan.evaluations.map((evaluation) => ({
          dimension: evaluation.dimension,
          expected_impact: evaluation.expected_ranking_impact,
          candidate_partition: evaluation.answer_partition_quality,
          question_value: evaluation.question_value,
          selected: evaluation.dimension === plan.selected_dimension,
          reason: evaluation.reason,
        })),
        selected_dimension: plan.selected_dimension,
        question: deterministicQuestion.label,
        options: deterministicQuestion.options.map((option) => ({
          label: option.label,
          candidate_count: option.after_count,
          is_any: option.is_all,
        })),
      });
      if (modelWording) {
        counterfactualPlanRef.current = serializeCounterfactualPlan(
          plan,
          sourceAction,
          byId,
          "kept",
        );
        return {
          ...selection,
          question: deterministicQuestion,
        };
      }
      // Upgrade RANK->ASK or retarget ASK->different dimension, driven by the
      // counterfactual value. The question object is locally built and valid.
      counterfactualPlanRef.current = serializeCounterfactualPlan(
        plan, sourceAction, byId, sourceAction === "ASK" ? "retargeted" : "upgraded_to_ask");
      return {
        ...selection,
        agent_action: "ASK",
        final_action: "ASK",
        guardrail_override: true,
        override_reason: `COUNTERFACTUAL_ASK_${plan.selected_dimension}`.toUpperCase(),
        dimension: plan.selected_dimension ?? undefined,
        question: deterministicQuestion,
        question_source: "deterministic_fallback",
      };
    } catch (error) {
      // §20: never let a failed simulation crash the Agent. Fall back to V1.
      counterfactualPlanRef.current = {
        action: selection.final_action === "ASK" ? "ASK" : "RANK",
        selected_dimension: selection.dimension ?? null,
        reason: "counterfactual_unavailable",
        source_action: sourceAction,
        outcome: "fallback_v1",
        fallback_reason: error instanceof Error ? error.message : "counterfactual_failed",
        baseline_top3: [], ranking_runs: 0, evaluations: [], rejected: [],
      };
      return selection;
    }
  };

  const selectQuestion = async (args: {
    pool: PoiResponse;
    restaurants: PrototypeRestaurant[];
    answers: V1Answer[];
    history: QuestionHistoryEntry[];
    fallbackQuestion?: V1Question;
    context: UserContext;
    nextConsecutiveAll: number;
    ranking: V2RankingItem[];
    session: RecommendationSessionState;
    parseOverride?: FreeTextParseResponse | null;
  }): Promise<PolicySelection> => {
    const boundLocation = resolvedSupplyRef.current?.location;
    if (!boundLocation || !locationContextMatchesPool(boundLocation, args.pool)) {
      throw new Error("STALE_LOCATION_CONTEXT");
    }
    let pool = args.pool;
    let restaurants = args.restaurants;
    let currentRanking = args.ranking;
    let session = args.session;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const controller = new AbortController();
    agentAbortRef.current?.abort();
    agentAbortRef.current = controller;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const currentTime = decisionNow().toISOString();
      const state = buildAgentState({
        step: agentTraceRef.current.length + 1,
        current_time: currentTime,
        timezone,
        decision_intent: contextValue(args.context, "decision_intent") ?? "explore",
        pool,
        candidates: restaurants,
        all_restaurants: pool.restaurants,
        ranking: currentRanking,
        user_context: args.context,
        free_text_parse: args.parseOverride ?? freeTextParse,
        question_history: args.history,
        recommendation_session: session,
        agent_trace: agentTraceRef.current,
        consecutive_any_count: args.nextConsecutiveAll,
        ranking_margin: rankingMargin(currentRanking),
      });

      let selection: AgentPolicyResponse;
      try {
        selection = await requestDiningAgentDecision(state, controller.signal);
      } catch {
        const fallbackQuestion = args.fallbackQuestion;
        const fallbackAgentAction: AgentAction = fallbackQuestion ? "ASK" : "RANK";
        const fallbackDimensionValue = fallbackQuestion
          ? fallbackDimension(fallbackQuestion)
          : undefined;
        const fallbackPolicyQuestion = fallbackQuestion
          ? withStrategySignals(fallbackQuestion)
          : undefined;
        const trace: AgentTraceStep = {
          step: state.step,
          observed_at: new Date().toISOString(),
          observe: state,
          decide: {
            model_action: null,
            agent_action: fallbackAgentAction,
            reason_code: "client_request_failed",
            reason: "Agent API 不可用，使用本地确定性 fallback。",
            dimension: fallbackDimensionValue ?? null,
            question: fallbackPolicyQuestion?.label ?? null,
            interaction_type: (fallbackPolicyQuestion
              ? fallbackPolicyQuestion.interaction_type === "image_choice"
                ? "visual_choice"
                : fallbackPolicyQuestion.interaction_type
              : null) as AgentTraceStep["decide"]["interaction_type"],
            options: fallbackPolicyQuestion?.options.map((option) => ({
              label: option.label,
              value: option.id,
            })) ?? [],
            tool_name: null,
            policy_source: "deterministic_fallback",
            question_source: fallbackPolicyQuestion ? "deterministic_fallback" : null,
            fallback_reason: "client_request_failed",
            latency_ms: 0,
          },
          guardrail: {
            override: false,
            final_action: fallbackAgentAction,
            override_reason: null,
          },
        };
        selection = {
          agent_action: fallbackAgentAction,
          final_action: fallbackAgentAction,
          guardrail_override: false,
          override_reason: null,
          policy_source: "deterministic_fallback",
          question_source: fallbackPolicyQuestion ? "deterministic_fallback" : undefined,
          model_action: null,
          reason_code: "client_request_failed",
          reason: "Agent API 不可用，使用本地确定性 fallback。",
          dimension: fallbackDimensionValue,
          question: fallbackPolicyQuestion,
          fallback_reason: "client_request_failed",
          latency_ms: 0,
          trace,
        };
      }

      appendAgentTrace(selection.trace);
      const executor = { pool, candidates: restaurants, ranking: currentRanking, session };
      const expandRequested = selection.final_action === "EXPAND_RECALL"
        || (selection.final_action === "CALL_TOOL"
          && selection.tool_name === "expand_restaurant_recall");
      if (!expandRequested) {
        if (agentAbortRef.current === controller) agentAbortRef.current = null;
        // Question Planner V2: run the counterfactual ranking gate on the final
        // decision. It may downgrade an ASK to RANK (no question moves the Top
        // ranking) or record a re-target. Reuses the real ranking pipeline.
        const reconciled = reconcileWithCounterfactual({
          selection,
          pool,
          restaurants,
          answers: args.answers,
          context: args.context,
          state,
          parseOverride: args.parseOverride,
        });
        if (reconciled.final_action !== selection.final_action) {
          // Reflect the counterfactual override in the trace so /debug and the
          // question snapshot show the FINAL action, not the pre-gate one.
          updateLatestAgentTrace((step) => ({
            ...step,
            guardrail: {
              override: true,
              final_action: reconciled.final_action,
              override_reason: reconciled.override_reason,
            },
          }));
        }
        return { ...reconciled, executor };
      }
      const nextLayer = nextSpatialLayer(
        pool.spatial_recall.requestedLayer,
        pool.radius,
      );
      if (!nextLayer) {
        if (agentAbortRef.current === controller) agentAbortRef.current = null;
        return {
          ...selection,
          final_action: "RECOVER",
          guardrail_override: true,
          override_reason: "SPATIAL_RECALL_COMPLETE",
          executor,
        };
      }

      updateLatestAgentTrace((step) => ({
        ...step,
        execute: {
          action: selection.final_action,
          executor: "expand_restaurant_recall",
          status: "started",
        },
      }));
      try {
        const params = new URLSearchParams({
          longitude: String(pool.location.lng),
          latitude: String(pool.location.lat),
          coordinate_system: "gcj02",
          source: pool.location.source,
          name: pool.location.name,
          address: pool.location.address ?? "",
          radius: "3000",
          spatial_layer: nextLayer,
        });
        const response = await fetch(`/api/nearby?${params}`, { signal: controller.signal });
        const expanded = await response.json() as PoiResponse & { error?: string };
        if (!response.ok) throw new Error(expanded.error ?? "扩展附近餐厅失败");
        const mergedById = new Map(pool.restaurants.map((restaurant) => [restaurant.id, restaurant]));
        for (const restaurant of expanded.restaurants) mergedById.set(restaurant.id, restaurant);
        const merged = [...mergedById.values()];
        const understanding = contextValue(args.context, "decision_intent") === "directed"
          ? args.parseOverride?.understanding ?? freeTextParse?.understanding ?? EMPTY_INTENT_UNDERSTANDING
          : null;
        const qualityPipeline = buildCandidatePipeline({
          restaurants: merged,
          context: args.context,
          understanding,
          raw_text: rawFreeText || directedText,
        });
        restaurants = qualityPipeline.candidates;
        currentRanking = rankV2(restaurants, args.answers, args.context, restaurants.length).ranking;
        pool = { ...expanded, restaurants: merged };
        const currentResolved = resolvedSupplyRef.current;
        if (
          !currentResolved
          || !sameLocationContext(currentResolved.location, boundLocation)
          || !locationContextMatchesPool(boundLocation, pool)
        ) {
          throw new Error("STALE_LOCATION_CONTEXT");
        }
        const nextResolved = buildResolvedSupplyState(
          pool,
          boundLocation.generation,
        );
        resolvedSupplyRef.current = nextResolved;
        setResolvedSupply(nextResolved);
        session = {
          ...session,
          expand_recall_triggered: true,
          expand_recall_count: session.expand_recall_count + 1,
          recovery_level: "expand_recall",
          window: {
            ...session.window,
            version: 1,
            candidate_ids: [],
          },
        };
        setFullCandidates(qualityPipeline.evaluated_candidates);
        setCandidates(restaurants);
        setBaseRanking(currentRanking);
        setCandidateQuality({
          funnel: qualityPipeline.funnel,
          diagnostics: qualityPipeline.diagnostics,
        });
        setInitialCount(restaurants.length);
        updateLatestAgentTrace((step) => ({
          ...step,
          execute: {
            action: selection.final_action,
            executor: "expand_restaurant_recall",
            status: "completed",
          },
          tool: {
            name: "expand_restaurant_recall",
            input: { radius: 3000, previous_count: executor.pool.restaurants.length },
            result: {
              added_candidates: merged.length - executor.pool.restaurants.length,
              total_candidates: merged.length,
              usable_candidates: restaurants.length,
              spatial_layer: nextLayer,
              quality_funnel: qualityPipeline.funnel,
              coverage_complete: pool.recall.complete,
            },
          },
        }));
      } catch (caught) {
        if (
          caught instanceof Error
          && caught.message === "STALE_LOCATION_CONTEXT"
        ) throw caught;
        updateLatestAgentTrace((step) => ({
          ...step,
          execute: {
            action: selection.final_action,
            executor: "expand_restaurant_recall",
            status: "failed",
          },
          tool: {
            name: "expand_restaurant_recall",
            input: { radius: 3000 },
            result: {
              error: caught instanceof Error ? caught.message : "recall_failed",
            },
          },
        }));
        if (agentAbortRef.current === controller) agentAbortRef.current = null;
        return {
          ...selection,
          final_action: "RECOVER",
          guardrail_override: true,
          override_reason: "RECALL_TOOL_FAILED",
          executor,
        };
      }
    }

    const fallbackQuestion = args.fallbackQuestion;
    const state = buildAgentState({
      step: agentTraceRef.current.length + 1,
      current_time: decisionNow().toISOString(),
      timezone,
      decision_intent: contextValue(args.context, "decision_intent") ?? "explore",
      pool,
      candidates: restaurants,
      all_restaurants: pool.restaurants,
      ranking: currentRanking,
      user_context: args.context,
      free_text_parse: args.parseOverride ?? freeTextParse,
      question_history: args.history,
      recommendation_session: session,
      agent_trace: agentTraceRef.current,
      consecutive_any_count: args.nextConsecutiveAll,
      ranking_margin: rankingMargin(currentRanking),
    });
    const trace: AgentTraceStep = {
      step: state.step,
      observed_at: new Date().toISOString(),
      observe: state,
      decide: {
        model_action: null,
        agent_action: fallbackQuestion ? "ASK" : "RANK",
        reason_code: "agent_loop_limit",
        reason: "Agent Tool 循环达到上限。",
        dimension: fallbackQuestion ? fallbackDimension(fallbackQuestion) : null,
        question: fallbackQuestion?.label ?? null,
        interaction_type: (fallbackQuestion
          ? withStrategySignals(fallbackQuestion).interaction_type === "image_choice"
            ? "visual_choice"
            : withStrategySignals(fallbackQuestion).interaction_type
          : null) as AgentTraceStep["decide"]["interaction_type"],
        options: [],
        tool_name: null,
        policy_source: "deterministic_fallback",
        question_source: fallbackQuestion ? "deterministic_fallback" : null,
        fallback_reason: "agent_loop_limit",
        latency_ms: 0,
      },
      guardrail: {
        override: false,
        final_action: fallbackQuestion ? "ASK" : "RANK",
        override_reason: null,
      },
    };
    appendAgentTrace(trace);
    if (agentAbortRef.current === controller) agentAbortRef.current = null;
    return {
      agent_action: fallbackQuestion ? "ASK" : "RANK",
      final_action: fallbackQuestion ? "ASK" : "RANK",
      guardrail_override: false,
      override_reason: null,
      policy_source: "deterministic_fallback",
      question_source: fallbackQuestion ? "deterministic_fallback" : undefined,
      model_action: null,
      reason_code: "agent_loop_limit",
      reason: "Agent Tool 循环达到上限。",
      dimension: fallbackQuestion ? fallbackDimension(fallbackQuestion) : undefined,
      question: fallbackQuestion ? withStrategySignals(fallbackQuestion) : undefined,
      fallback_reason: "agent_loop_limit",
      latency_ms: 0,
      trace,
      executor: { pool, candidates: restaurants, ranking: currentRanking, session },
    };
  };

  const beginPool = async (
    payload: PoiResponse,
    intent: DecisionIntent,
    context: UserContext,
    loadingStartedAt: number,
    parseOverride: FreeTextParseResponse | null = null,
    locationContext: ResolvedLocationContext,
    pipelineOverride: FinalUsablePool<PrototypeRestaurant> | null = null,
  ) => {
    if (!payload.restaurants.length) throw new Error("附近没有召回可用餐厅");
    const currentResolved = resolvedSupplyRef.current;
    if (
      !currentResolved
      || !sameLocationContext(currentResolved.location, locationContext)
      || !locationContextMatchesPool(locationContext, payload)
    ) {
      throw new Error("STALE_LOCATION_CONTEXT");
    }
    const activeUnderstanding = intent === "directed"
      ? parseOverride?.understanding ?? EMPTY_INTENT_UNDERSTANDING
      : null;
    const qualityPipeline = pipelineOverride ?? buildCandidatePipeline({
        restaurants: payload.restaurants,
        context,
        understanding: activeUnderstanding,
        raw_text: rawFreeText || directedText,
      });
    const restaurants = qualityPipeline.candidates;
    setCandidateQuality({
      funnel: qualityPipeline.funnel,
      diagnostics: qualityPipeline.diagnostics,
    });
    const initialRecommendationSession = createRecommendationSessionState(
      softConstraintsFromIntent(context, activeUnderstanding),
    );
    const initialRanking = rankV2(restaurants, [], context, restaurants.length);
    const fallbackQuestion = startQuestion(restaurants);
    const selection = await selectQuestion({
      pool: payload,
      restaurants,
      answers: [],
      history: [],
      fallbackQuestion,
      context,
      nextConsecutiveAll: 0,
      ranking: initialRanking.ranking,
      session: initialRecommendationSession,
      parseOverride,
    });
    const activePool = selection.executor.pool;
    const activeRestaurants = selection.executor.candidates;
    const activeRanking = selection.executor.ranking;
    const activeSession = selection.executor.session;
    const activeQualityPipeline = activePool === payload
      ? qualityPipeline
      : buildCandidatePipeline({
        restaurants: activePool.restaurants,
        context,
        understanding: activeUnderstanding,
        raw_text: rawFreeText || directedText,
      });
    const latestResolved = resolvedSupplyRef.current;
    if (
      !latestResolved
      || !sameLocationContext(latestResolved.location, locationContext)
      || !locationContextMatchesPool(locationContext, activePool)
    ) {
      throw new Error("STALE_LOCATION_CONTEXT");
    }
    assertSupplyRecommendationLocation(
      latestResolved.snapshot,
      locationContext,
    );
    recommendationLocationContextRef.current = locationContext;
    setRecommendationLocationContext(locationContext);
    setLocationName(locationContext.displayName);
    setActiveLocation(activePool.location);
    setSource(locationContext.source);
    setDecisionIntent(intent);
    setInitialCount(activeRestaurants.length);
    setCandidates(activeRestaurants);
    setFullCandidates(activeQualityPipeline.evaluated_candidates);
    setBaseRanking(activeRanking);
    setCandidateQuality({
      funnel: activeQualityPipeline.funnel,
      diagnostics: activeQualityPipeline.diagnostics,
    });
    setRecommendationSession(activeSession);
    setRecommendationState({ type: "loading" });
    setUserContext(context);
    setContextStrategy(rankV2(activeRestaurants, [], context, activeRestaurants.length).strategy);
    track("poi_pool_loaded", {
      session_click_count: clickCountRef.current,
      decision_intent: intent,
      location: locationContext.displayName,
      location_id: locationContext.locationId,
      location_source: locationContext.source,
      location_generation: locationContext.generation,
      supply_snapshot: latestResolved.snapshot,
      source: activePool.source,
      candidate_before: activePool.restaurants.length,
      candidate_after: activeRestaurants.length,
      context_filters: activeQualityPipeline.applied_hard_filters,
      quality_funnel: activeQualityPipeline.funnel,
      eligibility_rejected: activePool.eligibility?.rejected ?? 0,
      api_request_count: activePool.requests,
    });
    await waitForMinimumLoading(
      loadingStartedAt,
      undefined,
      intent === "explore" ? EXPLORE_STAGE_MS : undefined,
    );
    const resolvedAfterLoading = resolvedSupplyRef.current;
    if (
      !resolvedAfterLoading
      || !sameLocationContext(resolvedAfterLoading.location, locationContext)
    ) {
      throw new Error("STALE_LOCATION_CONTEXT");
    }

    if (selection.final_action === "RECOVER") {
      const exhausted: RecommendationState = {
        type: "exhausted",
        reason: activeRestaurants.length ? "full_3km_seen" : "hard_constraints_zero",
      };
      setRanking([]);
      setRecommendationState(exhausted);
      setRecommendationSession({
        ...activeSession,
        recommendation_state: exhausted,
        recovery_level: activeRestaurants.length ? "full_pool" : "hard_constraint",
        empty_reason: exhausted.reason,
      });
      setStopReason(selection.reason_code);
      updateLatestAgentTrace((step) => ({
        ...step,
        execute: {
          action: "RECOVER",
          executor: "recommendation_recovery",
          status: "completed",
        },
        result: {
          restaurant_id: null,
          restaurant_name: null,
          recommendation_state: exhausted.reason,
        },
      }));
      setView("recommendation");
      return;
    }

    const snapshotAction = policyActionForAgent(selection.final_action, selection.dimension);
    if (selection.final_action === "RANK"
      || selection.final_action === "STOP"
      || !selection.question) {
      setQuestion(undefined);
      setQuestionHistory([]);
      setVisibleQuestionCount(0);
      setQuestionSnapshots([{
        order: 0,
        action: snapshotAction,
        dimension: selection.dimension,
        all_scores: questionScores(activeRestaurants, new Set(), []),
        policy_source: selection.policy_source,
        fallback_reason: selection.fallback_reason,
        model_reason: selection.reason,
        latency_ms: selection.latency_ms,
        agent_action: selection.agent_action,
        final_action: selection.final_action,
        guardrail_override: selection.guardrail_override,
        override_reason: selection.override_reason,
        question_source: selection.question_source,
      }]);
      showRecommendation(
        activeRanking,
        selection.final_action === "STOP" ? "agent_stop" : "agent_rank",
        0,
        intent,
        context,
        activeSession,
      );
      return;
    }

    const firstQuestion = selection.question;
    const firstHistory: QuestionHistoryEntry = {
      order: 1,
      action: snapshotAction,
      type: isContextQuestion(firstQuestion) ? undefined : firstQuestion.type,
      dimension: selection.dimension,
      label: firstQuestion.label,
      interaction_type: firstQuestion.interaction_type,
    };
    setQuestion(firstQuestion);
    setQuestionHistory([firstHistory]);
    setQuestionSnapshots([{
      order: 1,
      action: snapshotAction,
      dimension: selection.dimension,
      selected: firstQuestion,
      all_scores: questionScores(activeRestaurants, new Set(), []),
      policy_source: selection.policy_source,
      fallback_reason: selection.fallback_reason,
      model_reason: selection.reason,
      latency_ms: selection.latency_ms,
      agent_action: selection.agent_action,
      final_action: selection.final_action,
      guardrail_override: selection.guardrail_override,
      override_reason: selection.override_reason,
      question_source: selection.question_source,
    }]);
    questionStartedAt.current = performance.now();
    setVisibleQuestionCount(1);
    setView("question");
    track("question_policy_selected", {
      session_click_count: clickCountRef.current,
      decision_intent: intent,
      question_order: 1,
      question_type: isContextQuestion(firstQuestion) ? firstQuestion.dimension : firstQuestion.type,
      policy_action: selection.final_action,
      interaction_type: firstQuestion.interaction_type,
      question_text: firstQuestion.label,
      options_shown: firstQuestion.options.map((option) => option.label),
      policy_source: selection.policy_source,
      question_source: selection.question_source,
      agent_action: selection.agent_action,
      final_action: selection.final_action,
      guardrail_override: selection.guardrail_override,
      override_reason: selection.override_reason,
      deepseek_latency_ms: selection.latency_ms ?? null,
      fallback_reason: selection.fallback_reason ?? null,
    });
  };

  useEffect(() => {
    let active = true;
    void fetch("/api/map-display-pool").then(async (response) => {
      if (!response.ok) throw new Error("地图展示池加载失败");
      const body = await response.json() as MapDisplayPool;
      if (active) setMapDisplayPool(body);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    // Home typing and submission use the same current Home Context source.
    if (view !== "location") return;
    directedParseAbortRef.current?.abort();
    const normalizedText = directedText.trim();
    const chipContext = contextFromHomeChips(selectedDirectedChips);
    if (normalizedText.length < 2) {
      setRawFreeText("");
      setFreeTextParse(null);
      setDirectedContext(chipContext);
      setUnderstandingState(selectedDirectedChips.size ? "parsed" : "idle");
      setParseError("");
      return;
    }

    const currentTime = decisionNow().toISOString();
    const local = localParseResponse(normalizedText, currentTime);
    const localContext = applyContextPatches(
      chipContext,
      local.patches.filter((patch) => !dismissedIntentDimensions.has(patch.dimension)),
    );
    setRawFreeText(normalizedText);
    setFreeTextParse(local);
    setDirectedContext(localContext);
    setUnderstandingState(local.merged_parse.length ? "parsed" : "parsing");
    setParseError("");
    setUnderstandingUiFallbackUsed(false);
    setUnderstandingUiError(null);

    const controller = new AbortController();
    directedParseAbortRef.current = controller;
    const timer = window.setTimeout(() => {
      void requestFreeTextParse({
        text: normalizedText,
        current_time: currentTime,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        user_context: chipContext,
      }, controller.signal).then((parsed) => {
        if (controller.signal.aborted) return;
        const context = applyContextPatches(
          chipContext,
          parsed.patches.filter((patch) => !dismissedIntentDimensions.has(patch.dimension)),
        );
        setFreeTextParse(parsed);
        setDirectedContext(context);
        setUnderstandingState(parsed.merged_parse.length ? "parsed" : "uncertain");
        setUnderstandingUiFallbackUsed(parsed.ui_fallback_used);
        setUnderstandingUiError(null);
      }).catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        const fallback = normalizeUnderstandingResult({
          ...local,
          parse_error: caught instanceof Error ? caught.message : "unknown_parse_error",
          ui_fallback_used: true,
        }, {
          text: normalizedText,
          current_time: currentTime,
          parse_error: caught instanceof Error ? caught.message : "unknown_parse_error",
          ui_fallback_used: true,
        });
        setFreeTextParse(fallback);
        setDirectedContext(localContext);
        setUnderstandingState(local.merged_parse.length ? "parsed" : "error");
        setUnderstandingUiFallbackUsed(true);
        setUnderstandingUiError(caught instanceof Error ? caught.stack ?? caught.message : String(caught));
        setParseError(local.merged_parse.length ? "" : UNDERSTANDING_FALLBACK_MESSAGE);
      });
    }, 450);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (directedParseAbortRef.current === controller) directedParseAbortRef.current = null;
    };
  }, [directedText, selectedDirectedChips, view]);

  const resetDecisionForLocation = (options?: {
    preserveHomeExpression?: boolean;
  }) => {
    const preserveHomeExpression = options?.preserveHomeExpression === true
      && directedText.trim().length > 0;
    setDecisionIntent(null);
    if (!preserveHomeExpression) {
      setRawFreeText("");
      setFreeTextParse(null);
      setUnderstandingState("idle");
      setDirectedText("");
      setDirectedContext(createUserContext());
      setDismissedIntentDimensions(new Set());
    }
    setSelectedDirectedChips(new Set());
    setEntrySource("no_preference");
    setFirstRoundBase(createUserContext());
    setFirstRoundResult(null);
    setFirstRoundPlan(null);
    deferredDimensionsRef.current = new Set();
    setQuestionText("");
    setQuestionTextOpen(false);
    setParseError("");
    setAnswers([]);
    setAnswered(new Set());
    setQuestion(undefined);
    setConsecutiveAll(0);
    setRanking([]);
    setBaseRanking([]);
    setFunnel([]);
    setQuestionSnapshots([]);
    setDecisionQuestions([]);
    setQuestionHistory([]);
    setVisibleQuestionCount(0);
    replaceAgentTrace([]);
    setCandidateQuality({ funnel: null, diagnostics: [] });
    setFinalGuardDebug({
      original_top1: null,
      guard_pass: null,
      guard_reject_reason: [],
      replacement_top1: null,
    });
    const context = createUserContext();
    setUserContext(context);
    setContextStrategy(compileContextStrategy(context));
    setStopReason(null);
    setRerankNote("");
    setFeedbackEffect(null);
    setFeedbackChangeReason(null);
    setRecommendationSession(createRecommendationSessionState());
    setRecommendationState({ type: "loading" });
    setRejecting(false);
    setRejectTransition("idle");
    setRejectTextOpen(false);
    setRejectText("");
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    directedParseAbortRef.current?.abort();
    directedParseAbortRef.current = null;
    rejectAbortRef.current?.abort();
    rejectAbortRef.current = null;
    rejectInFlightRef.current = false;
    supplyConfirmInFlightRef.current = false;
    recommendationLocationContextRef.current = null;
    setRecommendationLocationContext(null);
    setSupplyUnderstandingConfirmedAt(null);
    setView("location");
  };

  const invalidateResolvedSupply = () => {
    resolvedSupplyRef.current = null;
    setResolvedSupply(null);
    setLocationName("");
    setActiveLocation(null);
    setSource("");
    setInitialCount(0);
    setCandidates([]);
    setFullCandidates([]);
    setBaseRanking([]);
    setRanking([]);
    setCandidateQuality({ funnel: null, diagnostics: [] });
  };

  const revealSupplyUnderstanding = (generation: number) => {
    if (supplyTransitionTimerRef.current !== null) {
      window.clearTimeout(supplyTransitionTimerRef.current);
    }
    setSupplyUnderstandingPhase("summarizing");
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const readyDelay = reducedMotion ? 120 : 620;
    supplyTransitionTimerRef.current = window.setTimeout(() => {
      if (generation !== locationGenerationRef.current) return;
      setSupplyUnderstandingPhase("ready_await_confirm");
      supplyTransitionTimerRef.current = null;
    }, readyDelay);
  };

  const commitLocationPool = (
    next: ResolvedSupplyState,
    generation: number,
  ) => {
    if (generation !== locationGenerationRef.current) return;
    const payload = next.pool;
    if (!payload.restaurants.length) throw new Error("这个位置附近没有召回到可用餐厅");
    resolvedSupplyRef.current = next;
    setResolvedSupply(next);
    setFullCandidates(next.pipeline.evaluated_candidates);
    setCandidates(next.pipeline.candidates);
    setInitialCount(next.snapshot.eligibleSupplyCount);
    setCandidateQuality({
      funnel: next.pipeline.funnel,
      diagnostics: next.pipeline.diagnostics,
    });
    setActiveLocation(payload.location);
    setLocationName(next.location.displayName);
    setSource(next.location.source);
    setLocationState("success");
    setLocationDiagnostic((current) => ({
      ...current,
      location_state: "success",
      location_source: payload.location.source,
      location_name: payload.location.name,
      raw_wgs84: payload.location_diagnostic?.raw_wgs84 ?? current.raw_wgs84,
      final_gcj02: payload.location_diagnostic?.final_gcj02 ?? { lng: payload.location.lng, lat: payload.location.lat },
      coordinate_conversion: payload.location_diagnostic?.coordinate_conversion ?? "not_required",
      geolocation_error: { code: null, kind: null, message: null },
      poi_data_state: payload.cache.hit ? "cache_hit" : "fresh",
      recommendation_cache_key: payload.cache.key,
      cache_hit: payload.cache.hit,
      cache_age_ms: payload.cache.age_ms,
      request_generation: generation,
      recall_count: payload.restaurants.length,
    }));
    setLocationSwitching(false);
    setLocationSwitchError("");
    setLocationPickerOpen(false);
    track("location_recall_succeeded", {
      session_click_count: clickCountRef.current,
      location_id: next.location.locationId,
      location_source: next.location.source,
      location: next.location.displayName,
      request_generation: generation,
      cache_hit: payload.cache.hit,
      candidate_after: payload.restaurants.length,
      recall_request_count: payload.requests,
      recall_3km_coverage: payload.recall,
      supply_snapshot: next.snapshot,
    });
  };

  const recallCoordinates = async (args: {
    longitude: number;
    latitude: number;
    coordinateSystem: "wgs84" | "gcj02";
    source: DecisionLocation["source"];
    name: string;
    address: string | null;
    generation: number;
    useTestCache?: boolean;
  }) => {
    const controller = new AbortController();
    locationAbortRef.current?.abort();
    locationAbortRef.current = controller;
    if (supplyTransitionTimerRef.current !== null) {
      window.clearTimeout(supplyTransitionTimerRef.current);
      supplyTransitionTimerRef.current = null;
    }
    setSupplyUnderstandingConfirmedAt(null);
    supplyConfirmInFlightRef.current = false;
    setSupplyUnderstandingPhase("recalling");
    setLocationSwitching(true);
    setLocationSwitchError("");
    setLocationDiagnostic((current) => ({
      ...current,
      location_state: "locating",
      location_source: args.source,
      location_name: args.name,
      raw_wgs84: args.coordinateSystem === "wgs84" ? { lng: args.longitude, lat: args.latitude } : null,
      final_gcj02: args.coordinateSystem === "gcj02" ? { lng: args.longitude, lat: args.latitude } : null,
      coordinate_conversion: args.coordinateSystem === "wgs84" ? "not_started" : "not_required",
      geolocation_error: { code: null, kind: null, message: null },
      poi_data_state: "loading",
      request_generation: args.generation,
      recall_count: 0,
    }));
    try {
      let totalRequests = 0;
      let body: PoiResponse & { error?: string };
      let next: ResolvedSupplyState;
      if (args.useTestCache) {
        const response = await fetch("/api/test-location", {
          signal: controller.signal,
        });
        body = await response.json() as PoiResponse & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "附近餐厅召回失败");
        next = buildResolvedSupplyState(body, args.generation);
      } else {
        const params = new URLSearchParams({
          longitude: String(args.longitude),
          latitude: String(args.latitude),
          coordinate_system: args.coordinateSystem,
          source: args.source,
          name: args.name,
          address: args.address ?? "",
          radius: "3000",
        });
        const initialLayers = [
          "0_500",
          "500_1000",
          "1000_2000",
          "2000_3000",
        ] as const;
        let layerIndex = 0;
        do {
          params.set("spatial_layer", initialLayers[layerIndex]);
          const response = await fetch(`/api/nearby?${params}`, {
            signal: controller.signal,
          });
          body = await response.json() as PoiResponse & { error?: string };
          if (!response.ok) throw new Error(body.error ?? "附近餐厅召回失败");
          totalRequests += body.requests;
          body = {
            ...body,
            requests: totalRequests,
            spatial_recall: {
              ...body.spatial_recall,
              requestCount: totalRequests,
            },
          };
          next = buildResolvedSupplyState(body, args.generation);
          layerIndex += 1;
        } while (
          next.snapshot.eligibleSupplyCount < MINIMUM_USABLE_SUPPLY
          && layerIndex < initialLayers.length
        );
      }
      if (args.generation !== locationGenerationRef.current) return;
      commitLocationPool(next, args.generation);
      revealSupplyUnderstanding(args.generation);
    } catch (caught) {
      if (controller.signal.aborted || args.generation !== locationGenerationRef.current) return;
      const message = caught instanceof Error ? caught.message : "附近餐厅召回失败";
      setSupplyUnderstandingPhase("idle");
      setLocationSwitching(false);
      setLocationSwitchError(message);
      setLocationState("recall_error");
      setLocationDiagnostic((current) => ({
        ...current,
        location_state: "recall_error",
        poi_data_state: "error",
        request_generation: args.generation,
        recall_count: 0,
      }));
    }
  };

  const selectDecisionLocation = (location: DecisionLocation) => {
    const generation = locationGenerationRef.current + 1;
    locationGenerationRef.current = generation;
    resetDecisionForLocation({
      preserveHomeExpression: directedText.trim().length > 0,
    });
    invalidateResolvedSupply();
    void recallCoordinates({
      longitude: location.lng,
      latitude: location.lat,
      coordinateSystem: "gcj02",
      source: location.source,
      name: location.name,
      address: location.address,
      generation,
      useTestCache: location.source === "preset" && /三里屯/.test(location.name),
    });
  };

  const requestCurrentLocation = async () => {
    const generation = locationGenerationRef.current + 1;
    locationGenerationRef.current = generation;
    resetDecisionForLocation({
      preserveHomeExpression: directedText.trim().length > 0,
    });
    invalidateResolvedSupply();
    locationAbortRef.current?.abort();
    if (supplyTransitionTimerRef.current !== null) {
      window.clearTimeout(supplyTransitionTimerRef.current);
      supplyTransitionTimerRef.current = null;
    }
    setSupplyUnderstandingConfirmedAt(null);
    supplyConfirmInFlightRef.current = false;
    setSupplyUnderstandingPhase("locating");
    setLocationState("locating");
    setLocationSwitching(true);
    setLocationSwitchError("");
    let permission: LocationPermissionState = "unknown";
    if (navigator.permissions?.query) {
      try {
        permission = (await navigator.permissions.query({ name: "geolocation" })).state;
      } catch {
        permission = "unknown";
      }
    } else {
      permission = "unsupported";
    }
    if (generation !== locationGenerationRef.current) return;
    setPermissionState(permission);
    setLocationDiagnostic((current) => ({
      ...current,
      location_state: "locating",
      permission_state: permission,
      location_source: "browser_geolocation",
      location_name: "我的位置",
      raw_wgs84: null,
      final_gcj02: null,
      coordinate_conversion: "not_started",
      geolocation_error: { code: null, kind: null, message: null },
      poi_data_state: "idle",
      request_generation: generation,
      recall_count: 0,
    }));
    if (!navigator.geolocation) {
      setSupplyUnderstandingPhase("idle");
      setLocationState("unavailable");
      setLocationSwitching(false);
      setLocationDiagnostic((current) => ({
        ...current,
        location_state: "unavailable",
        geolocation_error: { code: null, kind: "browser_not_supported", message: "当前浏览器不支持定位" },
      }));
      return;
    }
    navigator.geolocation.getCurrentPosition((position) => {
      if (generation !== locationGenerationRef.current) return;
      void recallCoordinates({
        longitude: position.coords.longitude,
        latitude: position.coords.latitude,
        coordinateSystem: "wgs84",
        source: "browser_geolocation",
        name: "我的位置",
        address: null,
        generation,
      });
    }, (geolocationError) => {
      if (generation !== locationGenerationRef.current) return;
      const kind = geolocationErrorKind(geolocationError.code);
      const nextState: LocationState = kind === "permission_denied" ? "permission_denied" : "unavailable";
      setSupplyUnderstandingPhase("idle");
      setLocationState(nextState);
      setLocationSwitching(false);
      setPermissionState(kind === "permission_denied" ? "denied" : permission);
      setLocationDiagnostic((current) => ({
        ...current,
        location_state: nextState,
        permission_state: kind === "permission_denied" ? "denied" : current.permission_state,
        geolocation_error: {
          code: geolocationError.code,
          kind,
          message: geolocationError.message || (kind === "timeout" ? "定位请求超时" : "暂时无法获取位置"),
        },
        poi_data_state: "idle",
      }));
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  };

  useEffect(() => {
    void requestCurrentLocation();
    return () => locationAbortRef.current?.abort();
    // Initial geolocation is intentionally attempted once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Unified home → First Round Preference flow -------------------------
  // Both home actions lead to the SAME first-round page. There is no user-facing
  // Explore/Directed mode choice anymore; `decision_intent` is derived internally
  // from how many dimensions are known (spec §25/§26/§27).

  /** Build a directed UserContext from the currently-selected home chip labels. */
  const contextFromHomeChips = (labels: ReadonlySet<string>): UserContext => {
    let context = contextWithIntent("directed");
    for (const chip of homeQuickChipsRef.current) {
      if (!labels.has(chip.label)) continue;
      context = applyContextPatch(context, {
        dimension: chip.dimension,
        value: chip.value,
        source: "explicit",
        confidence: 1,
        updated_at: new Date().toISOString(),
      } as ContextPatch);
    }
    return context;
  };

  /** Toggle a home quick chip. Home chips are dynamic (real supply), so we keep a
   * separate selected-label set and rebuild directedContext from chip + free text. */
  const toggleHomeChip = (chip: { label: string; dimension: ContextDimension; value: unknown }) => {
    const next = new Set(selectedDirectedChips);
    if (next.has(chip.label)) {
      next.delete(chip.label);
    } else {
      // One chip per dimension: drop any other selected home chip on same dimension.
      for (const other of homeQuickChipsRef.current) {
        if (other.dimension === chip.dimension) next.delete(other.label);
      }
      next.add(chip.label);
    }
    setSelectedDirectedChips(next);
    const chipContext = contextFromHomeChips(next);
    setDirectedContext(applyContextPatches(
      chipContext,
      freeTextParse?.patches.filter((patch) => !dismissedIntentDimensions.has(patch.dimension)) ?? [],
    ));
  };

  /** Build the base UserContext from the current home free-text + quick chips. */
  const buildExpressionContext = (): { context: UserContext; parsed: FreeTextParseResponse | null } => {
    const normalizedText = directedText.trim();
    let context = contextFromHomeChips(selectedDirectedChips);
    let parsed = normalizedText && rawFreeText === normalizedText ? freeTextParse : null;
    if (normalizedText && !parsed) parsed = localParseResponse(normalizedText, decisionNow().toISOString());
    if (parsed) context = applyContextPatches(context, parsed.patches.filter((patch) => !dismissedIntentDimensions.has(patch.dimension)));
    return { context, parsed };
  };

  /** Run the shared ranking flow: keep first-round soft dims soft, derive internal
   * intent, and hand the real context+understanding to beginPool. Used both by the
   * first-round SKIP path (planner found nothing worth asking) and the submit path. */
  const runRankingFlow = async (args: {
    context: UserContext;
    parsed: FreeTextParseResponse | null;
    softFromFirstRound: ContextDimension[];
    startedAt: number;
    transition?: { title: string; detail: string };
  }) => {
    const known = firstRoundKnownDimensions(args.context);
    const intent: DecisionIntent = known.length > 0 ? "directed" : "explore";
    const baseUnderstanding = args.parsed?.understanding ?? EMPTY_INTENT_UNDERSTANDING;
    const mergedUnderstanding = mergeFirstRoundIntoUnderstanding(
      baseUnderstanding,
      args.softFromFirstRound,
      args.context,
    );
    const parseOverride: FreeTextParseResponse | null = intent === "directed"
      ? { ...(args.parsed ?? localParseResponse("", decisionNow().toISOString())), understanding: mergedUnderstanding }
      : null;
    setUserContext(args.context);
    setDecisionTransition(args.transition ?? {
      title: known.length ? "按这个想法重新看了一下…" : "正在比较附近的选择",
      detail: "重新跑真实候选和排序，很快就有答案",
    });
    setView("loading");
    setError("");
    setParseError("");
    const currentSupply = resolvedSupplyRef.current;
    if (!currentSupply) {
      setError("当前位置的供给快照已失效，请重新选择地点。");
      setView("error");
      return;
    }
    try {
      await beginPool(
        currentSupply.pool,
        intent,
        args.context,
        args.startedAt,
        parseOverride,
        currentSupply.location,
        intent === "explore" ? currentSupply.pipeline : null,
      );
    } catch (caught) {
      if (
        caught instanceof Error
        && caught.message === "STALE_LOCATION_CONTEXT"
      ) return;
      setError(caught instanceof Error ? caught.message : "决策流程启动失败");
      setView("error");
    }
  };

  /** Home action → real baseline + one highest-value Decision Question, or skip. */
  const goToFirstRound = async (source: "expression" | "no_preference") => {
    const currentSupply = resolvedSupplyRef.current;
    if (!currentSupply) {
      setError("附近餐厅还在加载，请稍后再试。 ");
      setView("error");
      return;
    }
    const clicks = bumpClick();
    deferredDimensionsRef.current = new Set();
    const startedAt = performance.now();
    const { context, parsed } = source === "expression"
      ? buildExpressionContext()
      : { context: createUserContext(), parsed: null };
    setFirstRoundBase(context);
    setEntrySource(source);
    setParseError("");
    track(source === "expression" ? "home_expression_submit" : "home_no_preference_click", {
      session_click_count: clicks,
      free_text_length: directedText.trim().length,
      known_before: firstRoundKnownDimensions(context),
    });

    // Build the REAL baseline, then let FirstRoundPlanner choose one dynamic
    // dimension/question/options from real candidate partitions.
    const understanding = parsed?.understanding ?? null;
    const pipeline = source === "no_preference"
      ? currentSupply.pipeline
      : buildCandidatePipeline({
        restaurants: currentSupply.pool.restaurants,
        context,
        understanding,
        raw_text: rawFreeText || directedText,
      });
    const rankingPipeline = buildRankingPipeline({
      poolRestaurants: currentSupply.pool.restaurants,
      understanding,
      rawText: rawFreeText || directedText,
      answers: [],
    });
    const plan = planFirstRound({
      context,
      candidates: toCounterfactualCandidates(pipeline.candidates),
      rankingPipeline,
      qualify: (dimension) => firstRoundQualify(dimension, context),
      deferred: deferredDimensionsRef.current,
      now: decisionNow().toISOString(),
    });
    setFirstRoundPlan(plan);
    appendDecisionQuestion({
      stage: "first_round",
      candidate_count: pipeline.candidates.length,
      action: plan.question ? "ASK" : "RANK",
      evaluated_dimensions: plan.evaluations.map((evaluation) => ({
        dimension: evaluation.dimension,
        expected_impact: evaluation.expected_impact,
        candidate_partition: evaluation.candidate_partition,
        question_value: evaluation.question_value,
        selected: evaluation.dimension === plan.question?.dimension,
        reason: evaluation.reason,
      })),
      selected_dimension: plan.question?.dimension ?? null,
      question: plan.question?.question ?? null,
      options: plan.question?.options.map((option) => ({
        label: option.label,
        candidate_count: option.candidate_count,
        is_any: option.is_any,
      })) ?? [],
    });

    if (!plan.question) {
      setFirstRoundResult(null);
      track("first_round_skipped", {
        session_click_count: clickCountRef.current,
        entry_source: source,
        known_before: firstRoundKnownDimensions(context),
        skipped_dimensions: plan.skipped.map((item) => `${item.dimension}:${item.reason}`),
      });
      await runRankingFlow({ context, parsed, softFromFirstRound: [], startedAt });
      return;
    }

    setView("first_round");
    track("first_round_view", {
      session_click_count: clickCountRef.current,
      entry_source: source,
      known_before: firstRoundKnownDimensions(context),
      selected_dimension: plan.question.dimension,
      question: plan.question.question,
      options: plan.question.options.map((option) => ({
        label: option.label,
        candidate_count: option.candidate_count,
      })),
    });
  };

  const confirmSupplyUnderstanding = () => {
    if (supplyUnderstandingPhase !== "ready_await_confirm"
      || !resolvedSupply
      || supplyConfirmInFlightRef.current) return;
    const { location, snapshot } = resolvedSupply;
    assertSupplyRecommendationLocation(snapshot, location);
    supplyConfirmInFlightRef.current = true;
    const confirmedAt = new Date().toISOString();
    setSupplyUnderstandingConfirmedAt(confirmedAt);
    setSupplyUnderstandingPhase("confirmed");
    track("supply_understanding_confirmed", {
      session_click_count: clickCountRef.current + 1,
      location: location.displayName,
      location_id: location.locationId,
      location_source: location.source,
      location_generation: location.generation,
      raw_recall_count: snapshot.rawSupplyCount,
      final_usable_count: snapshot.eligibleSupplyCount,
      within_1km_count: snapshot.within1kmCount,
      top_clusters: snapshot.categoryDistribution.slice(0, 5).map((item) => ({
        key: item.category,
        label: item.label,
        count: item.count,
      })),
      confirmed_at: confirmedAt,
    });
    void goToFirstRound(
      directedText.trim().length > 0 || selectedDirectedChips.size > 0
        ? "expression"
        : "no_preference",
    );
  };

  /** A Decision Card answer immediately reruns the production pipeline. */
  const answerFirstRound = async (optionId: string) => {
    const decisionQuestion = firstRoundPlan?.question;
    if (!heroPool || !decisionQuestion) {
      setError("附近餐厅还在加载，请稍后再试。 ");
      setView("error");
      return;
    }
    const clicks = bumpClick();
    const startedAt = performance.now();
    // Natural-language HARD constraints must never be softened/overwritten by the
    // first round (spec §16). Everything the parse marked hard stays hard.
    const { parsed } = entrySource === "expression" ? buildExpressionContext() : { parsed: null };
    const hardDimensions = new Set<ContextDimension>(
      (parsed?.understanding.hard_constraints ?? [])
        .flatMap((signal) => signal.dimension === "unsupported_preference" ? [] : [signal.dimension]),
    );
    const result = applyFirstRoundSelection({
      base: firstRoundBase,
      question: decisionQuestion,
      optionId,
      hardDimensions,
      now: decisionNow().toISOString(),
    });
    // Record explicit-any deferrals so the Counterfactual Planner won't re-ask them.
    deferredDimensionsRef.current = new Set([...deferredDimensionsRef.current, ...result.explicit_any]);
    setFirstRoundResult(result);

    track("first_round_decision_answered", {
      session_click_count: clicks,
      entry_source: entrySource,
      known_before: result.known_before,
      dimension: decisionQuestion.dimension,
      question: decisionQuestion.question,
      selected_option: optionId,
      explicit_any_dimensions: result.explicit_any,
      unknown_after: FIRST_ROUND_DIMENSIONS.filter((dimension) =>
        contextValue(result.context, dimension) === null
        && !result.explicit_any.includes(dimension)),
    });

    await runRankingFlow({
      context: result.context,
      parsed,
      softFromFirstRound: result.soft_from_first_round,
      startedAt,
      transition: {
        title: "按这个想法重新看了一下…",
        detail: optionId === "any"
          ? "这条先不限定，继续看哪家最稳"
          : "正在比较回答前后的候选变化",
      },
    });
  };

  const loadTestLocation = () => {
    const clicks = bumpClick();
    track("location_selected", { session_click_count: clicks, answer: "北京三里屯测试位置" });
    selectDecisionLocation(TEST_DECISION_LOCATION);
  };

  const showRecommendation = (
    items: V2RankingItem[],
    reason: string,
    order: number,
    intentOverride?: DecisionIntent,
    contextOverride?: UserContext,
    sessionOverride?: RecommendationSessionState,
    stableBaseOverride?: V2RankingItem[],
  ): RecommendationRankingItem[] => {
    const currentSupply = resolvedSupplyRef.current;
    const recommendationLocation = recommendationLocationContextRef.current;
    if (
      !currentSupply
      || !recommendationLocation
      || !sameLocationContext(currentSupply.location, recommendationLocation)
    ) {
      setRanking([]);
      setRecommendationState({
        type: "error",
        error: "位置已更新，旧推荐结果已失效。",
      });
      setView("error");
      return [];
    }
    assertSupplyRecommendationLocation(
      currentSupply.snapshot,
      recommendationLocation,
    );
    const activeContext = contextOverride ?? userContext;
    const activeSession = sessionOverride ?? recommendationSession;
    const activeMealMode = mealFitMode(activeContext, rawFreeText || directedText, decisionNow());
    const allowedCandidateIds = new Set(items.map((item) => item.restaurant.id));
    let sessionForRanking = activeSession;
    let diverse = diversityRerank({
      base_ranking: items,
      state: sessionForRanking,
      session_id: sessionId,
      meal_fit_mode: activeMealMode,
      explicit_category: contextValue(activeContext, "cuisine_preference") !== null,
    });
    while (!diverse.ranking.length && canRelaxSoftConstraints(sessionForRanking)) {
      sessionForRanking = relaxSoftConstraints(sessionForRanking);
      updateLatestAgentTrace((step) => ({
        ...step,
        guardrail: {
          override: true,
          final_action: "RANK",
          override_reason: "SOFT_CONSTRAINT_RELAXATION",
        },
      }));
      diverse = diversityRerank({
        base_ranking: items,
        state: sessionForRanking,
        session_id: sessionId,
        meal_fit_mode: activeMealMode,
        explicit_category: contextValue(activeContext, "cuisine_preference") !== null,
      });
    }
    const rejectedRestaurantIds = new Set(
      sessionForRanking.exposure.session_rejected_restaurants,
    );
    // Resolve the meal occasion once so the Semantic Guard knows the current daypart.
    const guardOccasion = resolveMealOccasion({
      context: activeContext,
      raw_text: rawFreeText || directedText,
      current_time: decisionNow(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).meal_occasion;
    const finalGuardResults = diverse.ranking.map((item) => ({
      item,
      result: validateFinalRecommendation(
        item.restaurant as PrototypeRestaurant,
        {
          mode: activeMealMode,
          allowed_candidate_ids: allowedCandidateIds,
          rejected_restaurant_ids: rejectedRestaurantIds,
          context: activeContext,
          occasion: guardOccasion,
        },
      ),
    }));
    const guardedRankingStrict = finalGuardResults
      .filter(({ result }) => result.pass)
      .map(({ item }, index) => ({ ...item, rank: index + 1 }));
    // Safety net: the semantic guard must never empty the pool by itself. If the
    // ONLY thing rejecting every survivor is semantic_meal_conflict, fall back to
    // those candidates (ranking already penalised them, so the least-bad leads) —
    // an imperfect real recommendation beats a dead-end "exhausted" screen.
    const guardedRanking = guardedRankingStrict.length
      ? guardedRankingStrict
      : finalGuardResults
        .filter(({ result }) =>
          result.rejection_reasons.length > 0
          && result.rejection_reasons.every((r) => r === "semantic_meal_conflict"))
        .map(({ item }, index) => ({ ...item, rank: index + 1 }));
    const finalGuardRejectedCount = finalGuardResults.length - guardedRanking.length;
    const originalGuard = finalGuardResults[0];
    setBaseRanking(stableBaseOverride ?? items);
    setStopReason(reason);
    setView("recommendation");
    if (!guardedRanking.length) {
      setFinalGuardDebug({
        original_top1: originalGuard
          ? { id: originalGuard.item.restaurant.id, name: originalGuard.item.restaurant.name }
          : null,
        guard_pass: originalGuard?.result.pass ?? null,
        guard_reject_reason: originalGuard?.result.rejection_reasons ?? [],
        replacement_top1: null,
      });
      const exhausted: RecommendationState = {
        type: "exhausted",
        reason: items.length ? "full_3km_seen" : "hard_constraints_zero",
      };
      setRanking([]);
      setRecommendationState(exhausted);
      setRecommendationSession(markRejectHandled({
        ...sessionForRanking,
        window: { ...sessionForRanking.window, version: diverse.window_version, candidate_ids: [] },
        recovery_level: diverse.recovery_level,
        recommendation_state: exhausted,
        empty_reason: exhausted.reason,
      }));
      updateLatestAgentTrace((step) => step.result ? step : ({
        ...step,
        guardrail: {
          override: true,
          final_action: "RECOVER",
          override_reason: finalGuardRejectedCount
            ? "FINAL_RECOMMENDATION_GUARD"
            : "ZERO_UNSEEN_AFTER_RANK",
        },
        execute: {
          action: "RECOVER",
          executor: "recommendation_recovery",
          status: "completed",
        },
        result: {
          restaurant_id: null,
          restaurant_name: null,
          recommendation_state: exhausted.reason,
        },
      }));
      return [];
    }
    const first = guardedRanking[0].restaurant as PrototypeRestaurant;
    setFinalGuardDebug({
      original_top1: originalGuard
        ? { id: originalGuard.item.restaurant.id, name: originalGuard.item.restaurant.name }
        : null,
      guard_pass: originalGuard?.result.pass ?? null,
      guard_reject_reason: originalGuard?.result.rejection_reasons ?? [],
      replacement_top1: originalGuard && originalGuard.item.restaurant.id !== first.id
        ? { id: first.id, name: first.name }
        : null,
    });
    const nextSession = exposeRecommendation({
      ...sessionForRanking,
      window: {
        ...sessionForRanking.window,
        version: diverse.window_version,
        candidate_ids: diverse.window_candidate_ids,
      },
      recovery_level: sessionForRanking.recovery_level === "soft_relaxation"
        ? "soft_relaxation"
        : diverse.recovery_level,
      contributions: guardedRanking.map((item) => item.diversity),
    }, first);
    if (sessionForRanking.soft_constraints.relaxation_level > activeSession.soft_constraints.relaxation_level) {
      setRerankNote("保留主要要求，预算和距离已稍微放宽。");
    }
    setRanking(guardedRanking);
    setRecommendationSession(nextSession);
    setRecommendationState(nextSession.recommendation_state);
    updateLatestAgentTrace((step) => step.result ? step : {
      ...step,
      guardrail: finalGuardRejectedCount
        ? {
          override: true,
          final_action: "RANK",
          override_reason: "FINAL_RECOMMENDATION_GUARD",
        }
        : step.guardrail,
      execute: {
        action: step.guardrail.final_action,
        executor: "eligibility_dining_venue_meal_fit_hard_constraint_quality_ranking_diversity_final_guard",
        status: "completed",
      },
      result: {
        restaurant_id: first.id,
        restaurant_name: first.name,
        recommendation_state: "result",
      },
    });
    track("recommendation_shown", {
      session_click_count: clickCountRef.current,
      decision_intent: intentOverride ?? decisionIntent,
      question_order: order,
      total_question_count: order,
      total_click_count: clickCountRef.current,
      decision_duration_ms: Math.round(performance.now() - sessionStartedAt.current),
      recommendation: { id: first.id, name: first.name },
      accept_reject: null,
      "accept/reject": null,
      recommendation_window_version: diverse.window_version,
      full_pool_unseen_count: diverse.unseen_full_pool_count,
      meal_fit_mode: activeMealMode,
      final_guard_rejected_count: finalGuardRejectedCount,
    });
    return guardedRanking;
  };

  const chooseOption = async (option: PolicyOption) => {
    if (!question || selecting) return;
    setSelecting(true);
    const clicks = bumpClick();
    const before = candidates.length;
    const answerTime = Math.round(performance.now() - questionStartedAt.current);
    const order = questionHistory.length;
    const updatedAt = new Date().toISOString();
    const nextConsecutiveAll = option.is_all ? consecutiveAll + 1 : 0;
    let nextCandidates = candidates;
    let nextAnswers = answers;
    let nextAnswered = answered;
    let nextContext = userContext;

    if (isContextQuestion(question)) {
      if (!option.is_all) {
        nextContext = applyContextPatch(userContext, {
          dimension: question.dimension,
          value: (option as ContextQuestionOption).value,
          source: "explicit",
          confidence: 1,
          updated_at: updatedAt,
        } as ContextPatch);
      } else {
        deferredDimensionsRef.current = new Set([
          ...deferredDimensionsRef.current,
          question.dimension,
        ]);
        if (question.dimension === "meal_occasion") {
          const resolution = resolveMealOccasion({
            context: userContext,
            raw_text: rawFreeText || directedText,
            current_time: decisionNow(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
          nextContext = applyContextPatch(userContext, {
            dimension: "meal_occasion",
            value: resolution.meal_occasion_prior,
            source: "feedback",
            confidence: resolution.meal_occasion_confidence,
            updated_at: updatedAt,
          });
        }
      }
    } else {
      const patch = patchFromV1(question, option as V1Option, updatedAt);
      if (patch) nextContext = applyContextPatch(userContext, patch);
    }

    const activeUnderstanding = decisionIntent === "directed"
      ? freeTextParse?.understanding ?? EMPTY_INTENT_UNDERSTANDING
      : null;
    const qualityPipeline = buildCandidatePipeline({
      restaurants: heroPool?.restaurants ?? fullCandidates,
      context: nextContext,
      understanding: activeUnderstanding,
      raw_text: rawFreeText || directedText,
    });
    nextCandidates = qualityPipeline.candidates;
    if (!isContextQuestion(question)) {
      const result = advanceSession({
        candidates: nextCandidates,
        answers,
        answered,
        question,
        option: option as V1Option,
        consecutiveAll,
      });
      nextCandidates = result.candidates as PrototypeRestaurant[];
      nextAnswers = [...answers, result.answer];
      nextAnswered = result.answered;
    }
    const ranked = rankV2(nextCandidates, nextAnswers, nextContext, nextCandidates.length);
    const answeredHistory = questionHistory.map((entry) => entry.order === order ? { ...entry, answer: option.label } : entry);
    const newFunnel = [...funnel, {
      order,
      question: isContextQuestion(question) ? question.dimension : question.type,
      answer: option.label,
      before,
      after: nextCandidates.length,
      shrink_rate: before ? Number((1 - nextCandidates.length / before).toFixed(4)) : 0,
    }];

    track("question_answered", {
      session_click_count: clicks,
      decision_intent: decisionIntent,
      question_order: order,
      question_source: questionSnapshots.at(-1)?.question_source
        ?? questionSnapshots.at(-1)?.policy_source
        ?? "fallback_v1",
      question_action: questionSnapshots.at(-1)?.action ?? fallbackAction(question as V1Question),
      question_dimension: isContextQuestion(question) ? question.dimension : fallbackDimension(question),
      question_text: question.label,
      interaction_type: question.interaction_type,
      options_shown: question.options.map((item) => item.label),
      answer: option.label,
      answer_time_ms: answerTime,
      candidate_before: before,
      candidate_after: nextCandidates.length,
      context_before: userContext,
      context_after: nextContext,
      context_dimension: isContextQuestion(question) ? question.dimension : fallbackDimension(question),
      deepseek_latency_ms: questionSnapshots.at(-1)?.latency_ms ?? 0,
      fallback_reason: questionSnapshots.at(-1)?.fallback_reason ?? null,
      recommendation: null,
      accept_reject: null,
      reject_reason: null,
    });
    setCandidates(nextCandidates);
    setFullCandidates(qualityPipeline.evaluated_candidates);
    setCandidateQuality({
      funnel: qualityPipeline.funnel,
      diagnostics: qualityPipeline.diagnostics,
    });
    setAnswers(nextAnswers);
    setAnswered(nextAnswered);
    setUserContext(nextContext);
    setContextStrategy(ranked.strategy);
    setConsecutiveAll(nextConsecutiveAll);
    setQuestionHistory(answeredHistory);
    setFunnel(newFunnel);
    const answeredDimension = isContextQuestion(question)
      ? question.dimension
      : fallbackDimension(question);
    updateLatestAgentTrace((step) => ({
      ...step,
      user: {
        answer: option.label,
        value: (option as ContextQuestionOption).value ?? option.id,
      },
      state_update: {
        dimension: answeredDimension,
        before: contextValue(userContext, answeredDimension),
        after: contextValue(nextContext, answeredDimension),
      },
    }));

    const fallbackQuestion = selectV1Question(nextCandidates, nextAnswered, nextAnswers);
    if (!heroPool) {
      showRecommendation(ranked.ranking, "missing_agent_pool", order, undefined, nextContext);
      setSelecting(false);
      return;
    }
    const selection = await selectQuestion({
      pool: heroPool,
      restaurants: nextCandidates,
      answers: nextAnswers,
      history: answeredHistory,
      fallbackQuestion,
      context: nextContext,
      nextConsecutiveAll,
      ranking: ranked.ranking,
      session: recommendationSession,
      parseOverride: freeTextParse,
    });
    setCandidates(selection.executor.candidates);
    setBaseRanking(selection.executor.ranking);

    if (selection.final_action === "RECOVER") {
      const exhausted: RecommendationState = {
        type: "exhausted",
        reason: selection.executor.candidates.length ? "full_3km_seen" : "hard_constraints_zero",
      };
      setRanking([]);
      setRecommendationState(exhausted);
      setRecommendationSession({
        ...selection.executor.session,
        recommendation_state: exhausted,
        recovery_level: selection.executor.candidates.length ? "full_pool" : "hard_constraint",
        empty_reason: exhausted.reason,
      });
      updateLatestAgentTrace((step) => ({
        ...step,
        execute: { action: "RECOVER", executor: "recommendation_recovery", status: "completed" },
        result: {
          restaurant_id: null,
          restaurant_name: null,
          recommendation_state: exhausted.reason,
        },
      }));
      setView("recommendation");
      setSelecting(false);
      return;
    }

    if (selection.final_action === "RANK"
      || selection.final_action === "STOP"
      || !selection.question) {
      showRecommendation(
        selection.executor.ranking,
        selection.final_action === "STOP" ? "agent_stop" : "agent_rank",
        order,
        undefined,
        nextContext,
        selection.executor.session,
      );
      setSelecting(false);
      return;
    }

    const nextQuestion = selection.question;
    const nextOrder = order + 1;
    const snapshotAction = policyActionForAgent(selection.final_action, selection.dimension);
    const historyEntry: QuestionHistoryEntry = {
      order: nextOrder,
      action: snapshotAction,
      type: isContextQuestion(nextQuestion) ? undefined : nextQuestion.type,
      dimension: selection.dimension,
      label: nextQuestion.label,
      interaction_type: nextQuestion.interaction_type,
    };
    setQuestion(nextQuestion);
    setQuestionHistory([...answeredHistory, historyEntry]);
    setVisibleQuestionCount((count) => count + 1);
    setQuestionSnapshots((current) => [...current, {
      order: nextOrder,
      action: snapshotAction,
      dimension: selection.dimension,
      selected: nextQuestion,
      all_scores: questionScores(nextCandidates, nextAnswered, nextAnswers),
      policy_source: selection.policy_source,
      fallback_reason: selection.fallback_reason,
      model_reason: selection.reason,
      latency_ms: selection.latency_ms,
      agent_action: selection.agent_action,
      final_action: selection.final_action,
      guardrail_override: selection.guardrail_override,
      override_reason: selection.override_reason,
      question_source: selection.question_source,
    }]);
    track("question_policy_selected", {
      session_click_count: clickCountRef.current,
      question_order: nextOrder,
      question_type: isContextQuestion(nextQuestion) ? nextQuestion.dimension : nextQuestion.type,
      policy_action: selection.final_action,
      question_text: nextQuestion.label,
      interaction_type: nextQuestion.interaction_type,
      options_shown: nextQuestion.options.map((option) => option.label),
      policy_source: selection.policy_source,
      question_source: selection.question_source,
      agent_action: selection.agent_action,
      final_action: selection.final_action,
      guardrail_override: selection.guardrail_override,
      override_reason: selection.override_reason,
      deepseek_latency_ms: selection.latency_ms ?? 0,
      fallback_reason: selection.fallback_reason ?? null,
    });
    questionStartedAt.current = performance.now();
    window.setTimeout(() => setSelecting(false), 180);
  };

  const submitQuestionFreeText = async () => {
    const text = questionText.trim();
    if (!question || !text || selecting) return;
    setSelecting(true);
    setParseError("");
    const clicks = bumpClick();
    const before = candidates.length;
    const order = questionHistory.length;
    const answerTime = Math.round(performance.now() - questionStartedAt.current);
    try {
      const parsed = await requestFreeTextParse({
        text,
        current_time: decisionNow().toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        user_context: userContext,
      });
      if (!parsed.patches.length) {
        setParseError("这句话还不够明确，换个说法，或者点一个选项。");
        setSelecting(false);
        return;
      }
      const nextContext = applyContextPatches(userContext, parsed.patches);
      const nextRawText = rawFreeText ? `${rawFreeText}\n${text}` : text;
      const qualityPipeline = buildCandidatePipeline({
        restaurants: heroPool?.restaurants ?? fullCandidates,
        context: nextContext,
        understanding: parsed.understanding,
        raw_text: nextRawText || directedText,
      });
      const nextCandidates = qualityPipeline.candidates;
      const ranked = rankV2(nextCandidates, answers, nextContext, nextCandidates.length);
      const answeredHistory = questionHistory.map((entry) => entry.order === order ? { ...entry, answer: text } : entry);
      const newFunnel = [...funnel, {
        order,
        question: isContextQuestion(question) ? question.dimension : question.type,
        answer: text,
        before,
        after: nextCandidates.length,
        shrink_rate: before ? Number((1 - nextCandidates.length / before).toFixed(4)) : 0,
      }];
      setRawFreeText(nextRawText);
      setFreeTextParse(parsed);
      setUserContext(nextContext);
      setCandidates(nextCandidates);
      setFullCandidates(qualityPipeline.evaluated_candidates);
      setCandidateQuality({
        funnel: qualityPipeline.funnel,
        diagnostics: qualityPipeline.diagnostics,
      });
      setContextStrategy(ranked.strategy);
      setQuestionHistory(answeredHistory);
      setFunnel(newFunnel);
      setQuestionText("");
      setQuestionTextOpen(false);
      track("question_answered", {
        session_click_count: clicks,
        decision_intent: decisionIntent,
        question_order: order,
        question_source: questionSnapshots.at(-1)?.question_source
          ?? questionSnapshots.at(-1)?.policy_source
          ?? "fallback_v1",
        question_action: questionSnapshots.at(-1)?.action ?? "ASK_CONTEXT",
        question_dimension: isContextQuestion(question) ? question.dimension : fallbackDimension(question),
        question_text: question.label,
        interaction_type: "free_text",
        options_shown: question.options.map((item) => item.label),
        answer: text,
        answer_time_ms: answerTime,
        candidate_before: before,
        candidate_after: nextCandidates.length,
        context_before: userContext,
        context_after: nextContext,
        deepseek_latency_ms: parsed.latency_ms,
        fallback_reason: parsed.fallback_reason ?? null,
      });

      const fallbackQuestion = selectV1Question(nextCandidates, answered, answers);
      const answeredDimension = isContextQuestion(question)
        ? question.dimension
        : fallbackDimension(question);
      updateLatestAgentTrace((step) => ({
        ...step,
        user: { answer: text, value: text },
        state_update: {
          dimension: answeredDimension,
          before: contextValue(userContext, answeredDimension),
          after: contextValue(nextContext, answeredDimension),
        },
      }));
      if (!heroPool) {
        showRecommendation(ranked.ranking, "missing_agent_pool", order, undefined, nextContext);
        setSelecting(false);
        return;
      }
      const selection = await selectQuestion({
        pool: heroPool,
        restaurants: nextCandidates,
        answers,
        history: answeredHistory,
        fallbackQuestion,
        context: nextContext,
        nextConsecutiveAll: 0,
        ranking: ranked.ranking,
        session: recommendationSession,
        parseOverride: parsed,
      });
      setCandidates(selection.executor.candidates);
      setBaseRanking(selection.executor.ranking);
      if (selection.final_action === "RECOVER") {
        const exhausted: RecommendationState = {
          type: "exhausted",
          reason: selection.executor.candidates.length ? "full_3km_seen" : "hard_constraints_zero",
        };
        setRanking([]);
        setRecommendationState(exhausted);
        setRecommendationSession({
          ...selection.executor.session,
          recommendation_state: exhausted,
          recovery_level: selection.executor.candidates.length ? "full_pool" : "hard_constraint",
          empty_reason: exhausted.reason,
        });
        updateLatestAgentTrace((step) => ({
          ...step,
          execute: { action: "RECOVER", executor: "recommendation_recovery", status: "completed" },
          result: {
            restaurant_id: null,
            restaurant_name: null,
            recommendation_state: exhausted.reason,
          },
        }));
        setView("recommendation");
        setSelecting(false);
        return;
      }
      if (selection.final_action === "RANK"
        || selection.final_action === "STOP"
        || !selection.question) {
        showRecommendation(
          selection.executor.ranking,
          selection.final_action === "STOP" ? "agent_stop" : "agent_rank",
          order,
          undefined,
          nextContext,
          selection.executor.session,
        );
        setSelecting(false);
        return;
      }
      const nextQuestion = selection.question;
      const nextOrder = order + 1;
      const snapshotAction = policyActionForAgent(selection.final_action, selection.dimension);
      setQuestion(nextQuestion);
      setVisibleQuestionCount((count) => count + 1);
      setQuestionHistory([...answeredHistory, {
        order: nextOrder,
        action: snapshotAction,
        type: isContextQuestion(nextQuestion) ? undefined : nextQuestion.type,
        dimension: selection.dimension,
        label: nextQuestion.label,
        interaction_type: nextQuestion.interaction_type,
      }]);
      setQuestionSnapshots((current) => [...current, {
        order: nextOrder,
        action: snapshotAction,
        dimension: selection.dimension,
        selected: nextQuestion,
        all_scores: questionScores(nextCandidates, answered, answers),
        policy_source: selection.policy_source,
        fallback_reason: selection.fallback_reason,
        model_reason: selection.reason,
        latency_ms: selection.latency_ms,
        agent_action: selection.agent_action,
        final_action: selection.final_action,
        guardrail_override: selection.guardrail_override,
        override_reason: selection.override_reason,
        question_source: selection.question_source,
      }]);
      track("question_policy_selected", {
        session_click_count: clickCountRef.current,
        question_order: nextOrder,
        question_type: isContextQuestion(nextQuestion) ? nextQuestion.dimension : nextQuestion.type,
        policy_action: selection.final_action,
        question_text: nextQuestion.label,
        interaction_type: nextQuestion.interaction_type,
        options_shown: nextQuestion.options.map((option) => option.label),
        policy_source: selection.policy_source,
        question_source: selection.question_source,
        agent_action: selection.agent_action,
        final_action: selection.final_action,
        guardrail_override: selection.guardrail_override,
        override_reason: selection.override_reason,
        deepseek_latency_ms: selection.latency_ms,
        fallback_reason: selection.fallback_reason ?? null,
      });
      questionStartedAt.current = performance.now();
      window.setTimeout(() => setSelecting(false), 180);
    } catch (caught) {
      setUnderstandingUiFallbackUsed(true);
      setUnderstandingUiError(caught instanceof Error ? caught.stack ?? caught.message : String(caught));
      setParseError(UNDERSTANDING_FALLBACK_MESSAGE);
      setSelecting(false);
    }
  };

  const acceptRecommendation = () => {
    const clicks = bumpClick();
    const first = ranking[0]?.restaurant;
    track("recommendation_decision", {
      session_click_count: clicks,
      decision_intent: decisionIntent,
      total_question_count: funnel.length,
      total_click_count: clicks,
      decision_duration_ms: Math.round(performance.now() - sessionStartedAt.current),
      recommendation: first ? { id: first.id, name: first.name } : null,
      accept_reject: "accept",
      "accept/reject": "accept",
      reject_reason: null,
    });
    setView("accepted");
  };

  const rejectRecommendation = () => {
    const clicks = bumpClick();
    const first = ranking[0]?.restaurant;
    track("recommendation_decision", {
      session_click_count: clicks,
      decision_intent: decisionIntent,
      total_question_count: funnel.length,
      total_click_count: clicks,
      decision_duration_ms: Math.round(performance.now() - sessionStartedAt.current),
      recommendation: first ? { id: first.id, name: first.name } : null,
      accept_reject: "reject",
      "accept/reject": "reject",
      reject_reason: null,
    });
    setRejectTextOpen(false);
    setRejectText("");
    setParseError("");
    setRerankNote("");
    setFeedbackChangeReason(null);
    setView("reject");
  };

  const applyFeedbackOption = async (
    option: FeedbackOption,
    contextOverride?: {
      context: UserContext;
      parse: FreeTextParseResponse | null;
      rawText: string;
    },
  ) => {
    if (rejectInFlightRef.current) return;
    rejectInFlightRef.current = true;
    const clicks = bumpClick();
    const reason = option.action;
    const before = ranking[0]?.restaurant as PrototypeRestaurant | undefined;
    if (!before) {
      setRecommendationState({ type: "error", error: "当前推荐状态已失效，请重新开始。" });
      setView("recommendation");
      rejectInFlightRef.current = false;
      return;
    }
    const feedbackQuestionAtSelection = generateFeedbackQuestion(
      buildFeedbackQuestionInput(before),
    );
    // Snapshot the Top ranking before feedback, so /debug can show what the
    // selected reason actually changed.
    const rankingBefore = ranking.slice(0, 3).map((item) => ({
      id: item.restaurant.id,
      name: item.restaurant.name,
    }));
    const generation = rejectGenerationRef.current + 1;
    rejectGenerationRef.current = generation;
    rejectAbortRef.current?.abort();
    const controller = new AbortController();
    rejectAbortRef.current = controller;
    setRejecting(true);
    setRejectTransition("leaving");
    await new Promise((resolve) => window.setTimeout(resolve, 160));
    if (generation !== rejectGenerationRef.current) {
      rejectInFlightRef.current = false;
      setRejecting(false);
      setRejectTransition("idle");
      return;
    }
    let nextSession = applySessionReject(recommendationSession, before, reason, {
      dimension: option.dimension,
      value: option.value,
      category: before.specific_category,
      cuisine_group: before.cuisine_group,
      enforce_filter: false,
    });
    setRecommendationSession(nextSession);
    setRecommendationState(nextSession.recommendation_state);
    // Feedback effect that lives in UserContext (not session): "recently ate /
    // seen too much of this" nudges novelty preference up so the re-rank favours
    // something different, not just a different POI of the same kind.
    let feedbackContext = contextOverride?.context ?? userContext;
    const feedbackRawText = contextOverride?.rawText
      ?? (rawFreeText || directedText);
    if (reason === "recently_ate" && contextValue(userContext, "novelty_preference") !== "explore") {
      feedbackContext = applyContextPatch(feedbackContext, {
        dimension: "novelty_preference",
        value: "explore",
        source: "feedback",
        confidence: 0.8,
        updated_at: new Date().toISOString(),
      });
      setUserContext(feedbackContext);
    }
    if (contextOverride) {
      setUserContext(feedbackContext);
      setRawFreeText(contextOverride.rawText);
    }
    setRejectTextOpen(false);
    setRejectText("");
    setRejectTransition("idle");
    setFeedbackChangeReason(null);
    setView("recommendation");
    const acknowledgement = feedbackAcknowledgement(option);
    setRerankNote(acknowledgement);
    await new Promise((resolve) => window.setTimeout(resolve, 240));
    if (generation !== rejectGenerationRef.current) {
      rejectInFlightRef.current = false;
      setRejecting(false);
      return;
    }

    if (!heroPool) {
      setRecommendationState({ type: "error", error: "Agent 缺少当前候选池，请重新开始。" });
      setRejecting(false);
      rejectInFlightRef.current = false;
      return;
    }
    const diagnosticUnderstanding = contextValue(feedbackContext, "decision_intent") === "directed"
      ? contextOverride?.parse?.understanding
        ?? freeTextParse?.understanding
        ?? EMPTY_INTENT_UNDERSTANDING
      : null;
    const diagnosticPipeline = buildCandidatePipeline({
      restaurants: heroPool.restaurants,
      context: feedbackContext,
      understanding: diagnosticUnderstanding,
      raw_text: feedbackRawText,
    });
    const diagnosticRanking = rankV2(
      diagnosticPipeline.candidates,
      answers,
      feedbackContext,
      diagnosticPipeline.candidates.length,
    ).ranking;
    const rejectedIds = new Set(
      nextSession.exposure.session_rejected_restaurants,
    );
    const freshUnshown = diagnosticRanking.filter((item) =>
      !rejectedIds.has(item.restaurant.id)
      && !(nextSession.exposure.restaurant_exposure_count[item.restaurant.id] ?? 0));
    const nextAction = decideNextAction({
      feedback: option,
      free_text: option.dimension === "free_text" ? option.value : null,
      parsed_signal_count: contextOverride?.parse?.merged_parse.length ?? 0,
      feedback_question_shown: true,
      fresh_unshown_count: freshUnshown.length,
      recall_complete: heroPool.recall.complete,
    });
    if (nextAction === "ASK") {
      setRecommendationSession(nextSession);
      setView("reject");
      setRejecting(false);
      rejectInFlightRef.current = false;
      return;
    }

    let executor: AgentExecutorState = {
      pool: heroPool,
      candidates: diagnosticPipeline.candidates,
      ranking: diagnosticRanking,
      session: nextSession,
    };
    let finalAction: AgentAction = "RANK";
    let actionReasonCode = "feedback_direct_recommend";
    if (nextAction === "EXPAND") {
      const fallbackQuestion = selectV1Question(
        diagnosticPipeline.candidates,
        answered,
        answers,
      );
      const selection = await selectQuestion({
        pool: heroPool,
        restaurants: diagnosticPipeline.candidates,
        answers,
        history: questionHistory,
        fallbackQuestion,
        context: feedbackContext,
        nextConsecutiveAll: consecutiveAll,
        ranking: diagnosticRanking,
        session: nextSession,
        parseOverride: contextOverride?.parse ?? freeTextParse,
      });
      executor = selection.executor;
      finalAction = selection.final_action;
      actionReasonCode = selection.reason_code;
    }
    if (generation !== rejectGenerationRef.current) {
      rejectInFlightRef.current = false;
      setRejecting(false);
      return;
    }
    nextSession = executor.session;
    const stableBaseRanking = executor.ranking;
    const effectiveRanking = applyFeedbackRankingAdjustment(
      stableBaseRanking,
      option.target_candidate_ids,
      option,
    );
    setCandidates(executor.candidates);
    setBaseRanking(stableBaseRanking);
    const stableEligible = stableBaseRanking.filter((item) =>
      !rejectedIds.has(item.restaurant.id));
    const stableUnshown = stableEligible.filter((item) =>
      !(nextSession.exposure.restaurant_exposure_count[item.restaurant.id] ?? 0));

    if (finalAction === "RECOVER" && stableUnshown.length === 0) {
      const exhausted: RecommendationState = {
        type: "exhausted",
        reason: executor.pool.recall.complete
          ? stableBaseRanking.length ? "full_3km_seen" : "hard_constraints_zero"
          : "recall_unavailable",
      };
      nextSession = markRejectHandled({
        ...nextSession,
        recommendation_state: exhausted,
        recovery_level: executor.pool.recall.complete
          ? stableBaseRanking.length ? "full_pool" : "hard_constraint"
          : "expand_recall",
        empty_reason: exhausted.reason,
      });
      setRanking([]);
      setRecommendationState(exhausted);
      setRecommendationSession(nextSession);
      updateLatestAgentTrace((step) => ({
        ...step,
        execute: { action: "RECOVER", executor: "recommendation_recovery", status: "completed" },
        result: {
          restaurant_id: null,
          restaurant_name: null,
          recommendation_state: exhausted.reason,
        },
      }));
      setRejecting(false);
      rejectInFlightRef.current = false;
      return;
    }

    let preflight = diversityRerank({
      base_ranking: effectiveRanking,
      state: nextSession,
      session_id: sessionId,
      meal_fit_mode: mealFitMode(feedbackContext, feedbackRawText, decisionNow()),
      explicit_category: contextValue(feedbackContext, "cuisine_preference") !== null,
    });
    let rankingForRecommendation = effectiveRanking;

    if (generation !== rejectGenerationRef.current) {
      rejectInFlightRef.current = false;
      setRejecting(false);
      return;
    }
    while (!preflight.ranking.length && canRelaxSoftConstraints(nextSession)) {
      nextSession = relaxSoftConstraints(nextSession);
      updateLatestAgentTrace((step) => ({
        ...step,
        guardrail: {
          override: true,
          final_action: "RANK",
          override_reason: "SOFT_CONSTRAINT_RELAXATION",
        },
      }));
      setRecommendationSession(nextSession);
      setRecommendationState(nextSession.recommendation_state);
      setRerankNote(nextSession.recommendation_state.type === "recovering"
        ? nextSession.recommendation_state.message
        : "保留主要要求，稍微放宽 Soft 条件。");
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      if (generation !== rejectGenerationRef.current) {
        rejectInFlightRef.current = false;
        setRejecting(false);
        return;
      }
      preflight = diversityRerank({
        base_ranking: effectiveRanking,
        state: nextSession,
        session_id: sessionId,
        meal_fit_mode: mealFitMode(feedbackContext, feedbackRawText, decisionNow()),
        explicit_category: contextValue(feedbackContext, "cuisine_preference") !== null,
      });
    }
    if (!preflight.ranking.length && stableUnshown.length > 0) {
      nextSession = {
        ...nextSession,
        window: {
          ...nextSession.window,
          version: 1,
          candidate_ids: [],
        },
      };
      preflight = diversityRerank({
        base_ranking: stableBaseRanking,
        state: nextSession,
        session_id: sessionId,
        meal_fit_mode: mealFitMode(feedbackContext, feedbackRawText, decisionNow()),
        explicit_category: contextValue(feedbackContext, "cuisine_preference") !== null,
      });
      rankingForRecommendation = stableBaseRanking;
    }
    if (preflight.ranking.length) {
      const windowAdvanced = preflight.window_version > recommendationSession.window.version;
      nextSession = {
        ...nextSession,
        window_refresh_count: nextSession.window_refresh_count + (windowAdvanced ? 1 : 0),
        window: {
          ...nextSession.window,
          version: preflight.window_version,
        },
      };
      const finalRanking = showRecommendation(
        rankingForRecommendation,
        "reject_recovery",
        funnel.length,
        undefined,
        feedbackContext,
        nextSession,
        stableBaseRanking,
      );
      const nextRestaurant = finalRanking[0]?.restaurant as PrototypeRestaurant | undefined;
      const changeReason = nextRestaurant
        ? feedbackRecommendationChange({
          previous: before,
          next: nextRestaurant,
          feedback: option,
        })
        : null;
      setFeedbackChangeReason(changeReason);
      if (!changeReason) {
        setRerankNote("");
      } else {
        window.setTimeout(() => {
          setRerankNote((current) =>
            current === acknowledgement ? "" : current);
        }, 480);
      }
      // Record what this reject actually changed, for /debug FEEDBACK EFFECT.
      setFeedbackEffect({
        selected_reason: reason,
        feedback_dimension: option.dimension,
        feedback_value: option.value,
        current_restaurant: {
          id: before.id,
          name: before.name,
          category: before.specific_category,
        },
        current_feedback: {
          label: option.label,
          dimension: option.dimension,
          value: option.value,
        },
        rejected_restaurant: { id: before.id, name: before.name },
        state_update: {
          distance_max: nextSession.soft_constraints.distance_max,
          budget_max: nextSession.soft_constraints.budget_max,
          rejected_categories: [...nextSession.exposure.rejected_categories],
          novelty_preference: contextValue(feedbackContext, "novelty_preference"),
        },
        updated_preferences: {
          score_preference: {
            dimension: option.dimension,
            value: option.value,
            target_count: option.target_count,
          },
          budget: contextValue(feedbackContext, "budget"),
          distance_tolerance: contextValue(feedbackContext, "distance_tolerance"),
          novelty_preference: contextValue(feedbackContext, "novelty_preference"),
        },
        recent_categories: nextSession.reject_history
          .slice(-5)
          .flatMap((entry) => entry.category ? [entry.category] : []),
        generated_feedback_dimensions:
          feedbackQuestionAtSelection.candidate_dimensions
            .filter((candidate) => candidate.selected)
            .map((candidate) => candidate.dimension),
        selected_feedback_options:
          feedbackQuestionAtSelection.options.map((feedbackOption) => ({
            label: feedbackOption.label,
            dimension: feedbackOption.dimension,
            value: feedbackOption.value,
            target_count: feedbackOption.target_count,
          })),
        next_action: nextAction,
        ranking_before: rankingBefore,
        ranking_after: finalRanking.slice(0, 3).map((item) => ({
          id: item.restaurant.id,
          name: item.restaurant.name,
        })),
        recommendation_change_reason: changeReason,
      });
      setRejecting(false);
      rejectInFlightRef.current = false;
    } else {
      const exhausted: RecommendationState = {
        type: "exhausted",
        reason: executor.pool.recall.complete
          ? stableBaseRanking.length ? "full_3km_seen" : "hard_constraints_zero"
          : "recall_unavailable",
      };
      setRanking([]);
      setRecommendationState(exhausted);
      nextSession = markRejectHandled({
        ...nextSession,
        recommendation_state: exhausted,
        recovery_level: executor.pool.recall.complete
          ? stableBaseRanking.length ? "full_pool" : "hard_constraint"
          : "expand_recall",
        empty_reason: exhausted.reason,
      });
      setRecommendationSession(nextSession);
      updateLatestAgentTrace((step) => ({
        ...step,
        guardrail: {
          override: true,
          final_action: "RECOVER",
          override_reason: "ZERO_UNSEEN_AFTER_RANK",
        },
        execute: {
          action: "RECOVER",
          executor: "recommendation_recovery",
          status: "completed",
        },
        result: {
          restaurant_id: null,
          restaurant_name: null,
          recommendation_state: exhausted.reason,
        },
      }));
      setRejecting(false);
      rejectInFlightRef.current = false;
    }
    if (rejectAbortRef.current === controller) rejectAbortRef.current = null;
    track("reject_feedback_applied", {
      session_click_count: clicks,
      recommendation: preflight.ranking[0]
        ? { id: preflight.ranking[0].restaurant.id, name: preflight.ranking[0].restaurant.name }
        : null,
      previous_recommendation: { id: before.id, name: before.name },
      accept_reject: "reject",
      "accept/reject": "reject",
      reject_reason: reason,
      feedback_dimension: option.dimension,
      feedback_value: option.value,
      feedback_target_count: option.target_count,
      feedback_next_action: nextAction,
      feedback_action_reason: actionReasonCode,
      candidate_before: baseRanking.length,
      candidate_after: preflight.unseen_full_pool_count,
      recommendation_window_version: preflight.window_version,
      recovery_level: nextSession.recovery_level,
      expand_recall_triggered: nextSession.expand_recall_triggered,
      reject_generation: generation,
      reject_survival_rate: nextSession.reject_count
        ? (preflight.ranking.length
          ? Math.min(1, (nextSession.reject_survival_count + 1) / nextSession.reject_count)
          : nextSession.reject_survival_count / nextSession.reject_count)
        : 1,
    });
  };

  const submitRejectText = async () => {
    const text = rejectText.trim();
    if (!text || rejecting) return;
    const currentTime = decisionNow().toISOString();
    let parsed: FreeTextParseResponse | null = null;
    try {
      parsed = await requestFreeTextParse({
        text,
        current_time: currentTime,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        user_context: userContext,
      });
    } catch {
      parsed = localParseResponse(text, currentTime);
    }
    const feedbackContext = parsed.patches.length
      ? applyContextPatches(userContext, parsed.patches)
      : userContext;
    const nextRawText = rawFreeText ? `${rawFreeText}\n${text}` : text;
    await applyFeedbackOption({
      id: "free_text",
      label: "我自己说",
      description: text,
      dimension: "free_text",
      value: text,
      action: "other",
      target_candidate_ids: candidates
        .filter((candidate) => candidate.id !== ranking[0]?.restaurant.id)
        .map((candidate) => candidate.id),
      target_count: Math.max(0, candidates.length - 1),
    }, {
      context: feedbackContext,
      parse: parsed,
      rawText: nextRawText,
    });
  };

  const restart = () => {
    const clicks = bumpClick();
    track("session_restarted", { session_click_count: clicks });
    sessionStorage.removeItem(SESSION_ID_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_MEMORY_STORAGE_KEY);
    setSessionId(nextSessionId());
    sessionStartedAt.current = performance.now();
    clickCountRef.current = 0;
    resetDecisionForLocation();
    const currentSupply = resolvedSupplyRef.current;
    setInitialCount(currentSupply?.snapshot.eligibleSupplyCount ?? 0);
    setCandidates(currentSupply?.pipeline.candidates ?? []);
    setFullCandidates(currentSupply?.pipeline.evaluated_candidates ?? []);
    setCandidateQuality(currentSupply ? {
      funnel: currentSupply.pipeline.funnel,
      diagnostics: currentSupply.pipeline.diagnostics,
    } : { funnel: null, diagnostics: [] });
  };

  const cancelReject = () => {
    const clicks = bumpClick();
    track("reject_feedback_cancelled", {
      session_click_count: clicks,
      recommendation: ranking[0] ? { id: ranking[0].restaurant.id, name: ranking[0].restaurant.name } : null,
    });
    setRejectTextOpen(false);
    setRejectText("");
    setParseError("");
    setView("recommendation");
  };

  const restoreRejectedRecommendations = () => {
    const restored = restoreRejected(recommendationSession);
    setRecommendationSession(restored);
    setRecommendationState(restored.recommendation_state);
    showRecommendation(baseRanking, "restore_rejected", funnel.length, undefined, userContext, restored);
  };

  const changeLocationFromRecovery = () => {
    setView("location");
    setLocationPickerOpen(true);
  };

  const retryWithConstraintChange = (
    nextContext: UserContext,
    nextParse: FreeTextParseResponse | null,
    reason: string,
  ) => {
    const understanding = decisionIntent === "directed"
      ? nextParse?.understanding ?? EMPTY_INTENT_UNDERSTANDING
      : null;
    const qualityPipeline = buildCandidatePipeline({
      restaurants: heroPool?.restaurants ?? fullCandidates,
      context: nextContext,
      understanding,
      raw_text: rawFreeText || directedText,
    });
    const ranked = rankV2(
      qualityPipeline.candidates,
      answers,
      nextContext,
      qualityPipeline.candidates.length,
    );
    setUserContext(nextContext);
    setDirectedContext(nextContext);
    setContextStrategy(ranked.strategy);
    setFreeTextParse(nextParse);
    setCandidates(qualityPipeline.candidates);
    setFullCandidates(qualityPipeline.evaluated_candidates);
    setCandidateQuality({
      funnel: qualityPipeline.funnel,
      diagnostics: qualityPipeline.diagnostics,
    });
    setBaseRanking(ranked.ranking);
    setRerankNote(reason);
    showRecommendation(
      ranked.ranking,
      "user_relaxed_hard_constraint",
      funnel.length,
      undefined,
      nextContext,
      recommendationSession,
    );
  };

  const relaxHardDistance = () => {
    const current = contextValue(userContext, "distance_tolerance");
    const nextDistance = current === null ? 1000 : Math.min(3000, Math.max(1000, current * 2));
    const nextContext = applyContextPatch(userContext, {
      dimension: "distance_tolerance",
      value: nextDistance,
      source: "explicit",
      confidence: 1,
      updated_at: new Date().toISOString(),
    });
    retryWithConstraintChange(nextContext, freeTextParse, `范围已放宽到 ${displayDistance(nextDistance)}。`);
  };

  const relaxHardBudget = () => {
    const current = contextValue(userContext, "budget");
    const nextBudget: BudgetValue | null = current === "lte_30" || current === "30_60"
      ? "lte_100"
      : current === "60_100" || current === "lte_100"
        ? "lte_200"
        : null;
    if (nextBudget === null) {
      const dimensions = new Set<ContextDimension>(["budget"]);
      retryWithConstraintChange(
        clearContextDimensions(userContext, dimensions),
        withoutIntentDimensions(freeTextParse, dimensions),
        "预算限制已移除，其他要求保持不变。",
      );
      return;
    }
    const nextContext = applyContextPatch(userContext, {
      dimension: "budget",
      value: nextBudget,
      source: "explicit",
      confidence: 1,
      updated_at: new Date().toISOString(),
    });
    retryWithConstraintChange(
      nextContext,
      freeTextParse,
      `预算已放宽到人均 ¥${budgetUpperBound(nextBudget)} 内。`,
    );
  };

  const keepCuisineRelaxOthers = () => {
    const dimensions = new Set<ContextDimension>(["budget", "distance_tolerance"]);
    retryWithConstraintChange(
      clearContextDimensions(userContext, dimensions),
      withoutIntentDimensions(freeTextParse, dimensions),
      "保留菜系要求，预算和距离由你之后再定。",
    );
  };

  const top = ranking[0]?.restaurant as PrototypeRestaurant | undefined;
  const alternatives = ranking.slice(1, 3).map((item) => item.restaurant as PrototypeRestaurant);
  const rejectFeedbackQuestion = top
    ? generateFeedbackQuestion(buildFeedbackQuestionInput(top))
    : null;
  const hardConstraintDimensions = new Set<ContextDimension>(
    freeTextParse?.understanding.hard_constraints.flatMap((signal) =>
      signal.dimension === "unsupported_preference" ? [] : [signal.dimension]) ?? [],
  );
  for (const chip of homeQuickChipsRef.current.filter((item) =>
    selectedDirectedChips.has(item.label))) {
    hardConstraintDimensions.add(chip.dimension);
  }
  const hardCuisine = contextValue(userContext, "cuisine_preference");
  const hardCuisineLabel = hardCuisine?.values.join(" / ") ?? "当前菜系";
  const hardDistance = contextValue(userContext, "distance_tolerance");
  const nextHardDistance = hardDistance === null
    ? 1000
    : Math.min(3000, Math.max(1000, hardDistance * 2));
  const contextQuestion = question ? isContextQuestion(question) : false;
  const v1QuestionType = question && !contextQuestion ? (question as StrategyQuestion).type : null;
  const questionHeadline = question?.label ?? "";
  const questionDimension = question
    ? contextQuestion ? (question as ContextQuestion).dimension : fallbackDimension(question as V1Question)
    : null;
  const stateDimension = questionDimension !== null && ["mood", "energy", "work_stress", "hunger"].includes(questionDimension);
  const questionLayout = question?.interaction_type === "binary"
    ? "binary-options"
    : question?.interaction_type === "image_choice"
      || question?.interaction_type === "visual_choice"
      || (question && isFoodPreferenceQuestion(question))
      ? "visual-options"
      : stateDimension
        ? "state-options"
        : contextQuestion || v1QuestionType === "meal_intent"
          ? "scene-options"
          : `${v1QuestionType ?? "context"}-options`;
  const forceTextComposer = question?.interaction_type === "free_text" || question?.interaction_type === "hybrid";
  const effectiveRecommendationState: RecommendationState = recommendationState.type === "result" && !top
    ? { type: "error", error: "推荐结果缺失，请重新计算。" }
    : recommendationState;
  const locationReady = locationState === "success"
    && Boolean(resolvedSupply?.pool.restaurants.length)
    && Boolean(supplySnapshot);
  // Home expression = current text OR a selected chip. The single CTA uses this to
  // choose the existing expression/no-preference route; cached parse state never drives it.
  const hasHomeExpression = directedText.trim().length > 0 || selectedDirectedChips.size > 0;
  const heroMapState = locationState === "locating"
    ? "locating"
    : locationReady
      ? heroPool?.source === "amap_cached_real_poi" ? "fallback" : "ready"
      : "error";
  const homeSupplyClusters = useMemo(
    () => supplySnapshot?.categoryDistribution.map((item) => ({
      key: item.category,
      label: item.label,
      count: item.count,
    })) ?? [],
    [supplySnapshot],
  );
  const homeFoodSupplyRail = useMemo(
    () => buildFoodSupplyRail(homeSupplyClusters),
    [homeSupplyClusters],
  );
  // Cuisine selection lives in the rail. Keep only non-cuisine, high-frequency
  // shortcuts below it so the page never repeats the same category twice.
  const homeQuickChips = useMemo<HomeSelectableChip[]>(() => [
    { label: "一个人", dimension: "party_size", value: "solo" },
    { label: "100元左右", dimension: "budget", value: "60_100" },
  ], []);
  const homeSelectableChips = useMemo<HomeSelectableChip[]>(
    () => [...homeFoodSupplyRail.map((item) => item.selection), ...homeQuickChips],
    [homeFoodSupplyRail, homeQuickChips],
  );
  homeQuickChipsRef.current = homeSelectableChips;
  // What the current home free-text already resolved to (shown as "我先记住了" chips).
  const homeUnderstoodChips = useMemo(
    () => understoodContextChips(directedContext),
    [directedContext],
  );
  // Chips inherited into the first-round page from the natural-language expression.
  const firstRoundInheritedChips = useMemo(
    () => understoodContextChips(firstRoundBase),
    [firstRoundBase],
  );
  const firstRoundQuestion: FirstRoundDecisionQuestion | null =
    firstRoundPlan?.question ?? null;
  const homeMealPeriodLabel = currentMealPeriodLabel(decisionNow());
  const homeSupplyLine = locationReady && supplySnapshot && supplySnapshot.eligibleSupplyCount > 0
    ? {
      place: `${resolvedLocationContext?.displayName ?? "当前位置"} · ${homeMealPeriodLabel}`,
      count: `附近 ${supplySnapshot.eligibleSupplyCount} 家现在可选`,
      context: supplySnapshot.supplyQuality === "poor"
        && supplySnapshot.expandedRange
        ? "选择不算多，已看到 3km 范围"
        : `${supplySnapshot.categoryDistribution.slice(0, 3).map((item) => item.label).join(" / ")}选择最多`,
    }
    : null;
  const locationStatusCopy = locationState === "locating"
    ? { title: "正在定位", detail: "正在从你附近召回真实餐厅" }
    : locationState === "permission_denied"
      ? { title: "还没有位置权限", detail: "允许定位，或直接告诉我在哪儿吃" }
      : locationState === "unavailable"
        ? { title: "暂时没拿到你的位置", detail: "可以重试，或手动选个地点" }
        : locationState === "recall_error"
          ? { title: "附近餐厅没加载出来", detail: "位置拿到了，餐厅还没召回成功" }
          : locationReady
            ? {
              title: resolvedLocationContext?.displayName ?? "已选位置",
              detail: `附近 ${supplySnapshot?.eligibleSupplyCount ?? 0} 家现在可选`,
            }
            : { title: "先选个吃饭的位置", detail: "定位好，我才能从附近开始找" };
  const activeSupplyUnderstandingPhase = supplyUnderstandingPhase === "locating"
    || supplyUnderstandingPhase === "recalling"
    || supplyUnderstandingPhase === "summarizing"
    || supplyUnderstandingPhase === "ready_await_confirm"
    ? supplyUnderstandingPhase
    : null;

  return <main className={`app-shell${view === "map" ? " is-map-open" : ""}`}>
    {view !== "map" && <header className="brand-bar">
      <span className="brand-identity"><span className="brand-mark"><Utensils size={17} /></span><span>今天吃什么</span></span>
      <button className="brand-location" onClick={() => setLocationPickerOpen(true)}>
        <MapPin size={13} /> {locationReady ? locationName : locationStatusCopy.title}<ChevronRight size={13} />
      </button>
    </header>}

    {view === "location" && activeSupplyUnderstandingPhase && (
      <SupplyUnderstandingTransition
        phase={activeSupplyUnderstandingPhase}
        snapshot={supplySnapshot}
        location={resolvedLocationContext}
        pendingLocationName={locationDiagnostic.location_name ?? "当前位置"}
        mealPeriodLabel={homeMealPeriodLabel}
        onConfirm={confirmSupplyUnderstanding}
      />
    )}

    {view === "location" && !activeSupplyUnderstandingPhase && <section className="screen location-screen">
      <div className="screen-copy home-copy">
        <h1>今天想吃点什么？</h1>
        <p>看看附近现在有什么，有想法也可以直接告诉我。</p>
      </div>
      <div className={`home-supply-strip is-${locationState}`}>
        <div className="home-supply-details">
          <span className="home-supply-place">
            <MapPin size={13} />
            {homeSupplyLine?.place ?? locationStatusCopy.title}
          </span>
          <strong>{homeSupplyLine?.count ?? locationStatusCopy.detail}</strong>
          {homeSupplyLine?.context && <small>{homeSupplyLine.context}</small>}
        </div>
        {locationReady
          ? <button className="home-map-action" disabled={!mapDisplayPool} onClick={() => setView("map")}><MapIcon size={17} /> 看地图</button>
          : <button className="home-map-action" onClick={() => setLocationPickerOpen(true)}><MapIcon size={17} /> 选位置</button>}
      </div>
      <FoodSupplyRail
        items={homeFoodSupplyRail}
        selectedLabels={selectedDirectedChips}
        disabled={!locationReady}
        onToggle={toggleHomeChip}
      />
      <div className="home-decision">
        <div className="quick-chip-list home-quick-chips" aria-label="快捷条件">
          {homeQuickChips.map((chip) => <button
            className={selectedDirectedChips.has(chip.label) ? "is-selected" : ""}
            key={chip.label}
            onClick={() => toggleHomeChip(chip)}
            aria-pressed={selectedDirectedChips.has(chip.label)}
            disabled={!locationReady}
          >{chip.label}</button>)}
        </div>
        <label className="home-composer">
          <Search size={17} aria-hidden="true" />
          <input
            id="home-meal-input"
            name="home_meal_input"
            type="text"
            value={directedText}
            onChange={(event) => {
              setDirectedText(event.target.value.slice(0, 500));
              setDismissedIntentDimensions(new Set());
              setUnderstandingUiFallbackUsed(false);
              setUnderstandingUiError(null);
            }}
            placeholder="比如：一个人吃火锅，100左右"
          />
        </label>
        {homeUnderstoodChips.length > 0 && <div className="home-understood" aria-label="已经理解的信息">
          <span className="home-understood-label">我先记住了</span>
          {homeUnderstoodChips.map((chip, index) => <span className="context-chip" key={`${chip}-${index}`}>{chip}</span>)}
        </div>}
        <button
          className="button primary home-decision-submit"
          disabled={!locationReady || !heroPool}
          onClick={() => void goToFirstRound(hasHomeExpression ? "expression" : "no_preference")}
        >
          {locationReady
            ? hasHomeExpression ? "按这个想法帮我挑" : "帮我挑一家"
            : "正在看看附近吃什么…"}
          <ArrowRight size={18} />
        </button>
      </div>
      {locationState === "permission_denied" && <div className="location-state-actions">
        <p>浏览器已拒绝定位时，代码无法强行重新弹窗。请在网站设置中允许位置权限。</p>
        <button onClick={requestCurrentLocation}>重新定位</button>
        <button onClick={() => setLocationPickerOpen(true)}>手动选位置</button>
        <button onClick={loadTestLocation}>使用三里屯测试位置</button>
      </div>}
      {(locationState === "unavailable" || locationState === "recall_error") && <div className="location-state-actions">
        <button onClick={requestCurrentLocation}>再试一次</button>
        <button onClick={() => setLocationPickerOpen(true)}>手动选位置</button>
      </div>}
    </section>}

    {view === "first_round" && <section className="screen first-round-screen">
      <button className="text-back" onClick={() => setView("location")}><X size={17} /> 返回</button>
      {firstRoundInheritedChips.length > 0 && <div className="home-understood first-round-inherited" aria-label="已经记住的信息">
        <span className="home-understood-label">我先记住了</span>
        {firstRoundInheritedChips.map((chip, index) => <span className="context-chip" key={`${chip}-${index}`}>{chip}</span>)}
      </div>}
      {firstRoundQuestion && <div className="decision-card">
        <p className="decision-card-kicker"><Compass size={15} /> 帮你再缩小一点</p>
        <p className="decision-card-context">
          {firstRoundPlan?.candidate_count ?? candidates.length} 家里，现在最能改变结果的是
        </p>
        <h1>{firstRoundQuestion.question}</h1>
        <div className={`decision-card-options is-${firstRoundQuestion.dimension}`}>
          {firstRoundQuestion.options.map((option) => <button
            className={option.is_any ? "is-any" : ""}
            key={option.id}
            onClick={() => void answerFirstRound(option.id)}
          >
            <span>{option.label}</span>
            {!option.is_any && firstRoundQuestion.dimension === "cuisine_preference"
              && <small>{option.candidate_count} 家</small>}
            <ChevronRight size={17} />
          </button>)}
        </div>
      </div>}
    </section>}

    {view === "map" && <MapHero pool={heroPool} displayPool={mapDisplayPool} state={heroMapState} onClose={() => setView("location")} />}

    {view === "loading" && <FoodArrivalLoading
      title={decisionTransition.title}
      detail={decisionTransition.detail}
    />}

    {view === "question" && question && <section className="screen question-screen">
      <QuestionProgress context={userContext} />
      <div className="location-chip"><MapPin size={14} /> {locationName}</div>
      <div className="question-copy" key={contextQuestion ? (question as ContextQuestion).dimension : v1QuestionType ?? question.label}>
        <p className="eyebrow">帮你再缩小一点</p>
        <h1>{questionHeadline}</h1>
        {v1QuestionType === "budget" && <p>价格未知的餐厅会先保留，不会被误删。</p>}
      </div>
      <div className={`option-list ${questionLayout}`}>
        {question.options.map((option) => <button
          className={`option-button ${option.is_all ? "all-option" : ""} ${(contextQuestion || v1QuestionType === "meal_intent") && !option.is_all ? "scene-option" : ""} ${(isFoodPreferenceQuestion(question) || (contextQuestion && question.interaction_type === "visual_choice")) && !option.is_all ? "image-option" : ""}`}
          disabled={selecting}
          key={option.id}
          onClick={() => chooseOption(option)}
        >
          <QuestionOptionContent question={question} option={option} />
        </button>)}
      </div>
      <div className={`question-text-disclosure${questionTextOpen || forceTextComposer ? " is-open" : ""}`}>
        {!forceTextComposer && <button className="question-text-toggle" onClick={() => setQuestionTextOpen((open) => !open)}>
          <MessageCircle size={16} /> 有特别想说的？直接告诉我
        </button>}
        {(questionTextOpen || forceTextComposer) && <div className="question-inline-composer">
          <textarea
            id="question-free-text"
            name="question_free_text"
            aria-label="补充这一顿的想法"
            rows={2}
            value={questionText}
            onChange={(event) => setQuestionText(event.target.value.slice(0, 500))}
            placeholder="比如：今天很累，想吃点舒服的"
          />
          <button className="icon-button is-send" onClick={submitQuestionFreeText} disabled={!questionText.trim() || selecting} aria-label="发送"><Send size={18} /></button>
        </div>}
      </div>
      {parseError && <p className="inline-error" role="alert">{parseError}</p>}
      {visibleQuestionCount <= 1 && !forceTextComposer && <p className="question-helper">选不出来也行，点“都可以”我也能继续。</p>}
    </section>}

    {view === "recommendation" && effectiveRecommendationState.type === "recovering" && <section className="screen recovery-screen" aria-live="polite">
      <div className="recovery-motion" aria-hidden="true"><span><Utensils size={24} /></span></div>
      <p className="eyebrow">正在换一个答案</p>
      <h1>{effectiveRecommendationState.message}</h1>
      <p>已划掉的餐厅不会偷偷回来。</p>
    </section>}

    {view === "recommendation" && effectiveRecommendationState.type === "exhausted" && <section className="screen recovery-screen is-exhausted">
      <div className="recovery-mark"><MapPin size={28} /></div>
      <p className="eyebrow">{effectiveRecommendationState.reason === "hard_constraints_zero" ? "条件暂时无解" : "这一圈真的被你挑完了"}</p>
      <h1>{effectiveRecommendationState.reason === "hard_constraints_zero"
        ? "附近暂时没有完全符合这些条件的了"
        : "要不换个范围，或者重新看看刚才错过的？"}</h1>
      <div className="recovery-actions">
        {effectiveRecommendationState.reason === "hard_constraints_zero" && hardConstraintDimensions.has("distance_tolerance")
          && <button className="button primary" onClick={relaxHardDistance}><Navigation size={18} /> 放宽到 {displayDistance(nextHardDistance)}</button>}
        {effectiveRecommendationState.reason === "hard_constraints_zero" && hardConstraintDimensions.has("budget")
          && <button className="button secondary" onClick={relaxHardBudget}><WalletCards size={18} /> 预算放宽一点</button>}
        {effectiveRecommendationState.reason === "hard_constraints_zero" && hardConstraintDimensions.has("cuisine_preference")
          && (hardConstraintDimensions.has("budget") || hardConstraintDimensions.has("distance_tolerance"))
          && <button className="button secondary" onClick={keepCuisineRelaxOthers}><Utensils size={18} /> 只保留{hardCuisineLabel}要求</button>}
        <button className={effectiveRecommendationState.reason === "hard_constraints_zero" && hardConstraintDimensions.size ? "button secondary" : "button primary"} onClick={changeLocationFromRecovery}><MapPin size={18} /> 换个吃饭地点</button>
        <button className="button secondary" onClick={() => setView("location")}><Sparkles size={18} /> 调整我的想法</button>
        {recommendationSession.exposure.session_rejected_restaurants.length > 0
          && <button className="text-action" onClick={restoreRejectedRecommendations}>重新看看之前划掉的</button>}
      </div>
    </section>}

    {view === "recommendation" && effectiveRecommendationState.type === "error" && <section className="screen recovery-screen is-error">
      <div className="error-mark"><X size={28} /></div>
      <p className="eyebrow">推荐状态出了问题</p>
      <h1>没有把你留在空页面</h1>
      <p>{effectiveRecommendationState.error}</p>
      <button className="button primary" onClick={restart}>重新开始</button>
    </section>}

    {view === "recommendation" && effectiveRecommendationState.type === "result" && top && <section className="screen recommendation-screen">
      <div className="result-heading"><div><p className="hero-kicker">帮你挑好了</p><h1>今晚，就它了</h1></div></div>
      {rerankNote && <div className="rerank-note" role="status"><RefreshCw size={16} /> {rerankNote}</div>}
      <RestaurantReveal restaurant={top} reason={recommendationReason(top, userContext, rawFreeText || directedText)} />
      {feedbackChangeReason && <div className="feedback-change-reason" role="status">
        <strong>{feedbackChangeReason.title}</strong>
        <span>{feedbackChangeReason.detail}</span>
      </div>}
      {routeEta && <p className="route-eta-note"><Clock3 size={15} /> 走过去大概 {Math.max(1, Math.ceil(routeEta.duration_seconds / 60))} 分钟 · {Math.round(routeEta.distance_meters)}m</p>}
      <div className="decision-actions">
        <button className="button primary" disabled={rejecting} onClick={acceptRecommendation}><Check size={19} /> 就吃这家</button>
        <button className="button secondary" disabled={rejecting} onClick={rejectRecommendation}><RefreshCw size={18} /> 再翻翻附近</button>
      </div>
      {alternatives.length > 0 && <div className="alternatives">
        <p>顺手留两个备选</p>
        {alternatives.map((restaurant) => {
          const photo = foodPhotoForRestaurant(restaurant);
          return <div className="alternative-row" key={restaurant.id}>
            <div className="alt-info">
              <div className="alt-name">
                <span className="alt-thumb" aria-hidden="true">
                  {photo ? <img src={photo.url} alt="" /> : <Utensils size={20} />}
                </span>
                <div className="alt-text">
                  <div className="alt-meta">{restaurant.name}</div>
                  <div className="alt-sub">{restaurant.specific_category} · {displayDistance(restaurant.distance)}</div>
                </div>
              </div>
            </div>
            {restaurant.rating !== null && <span className="mini-rating"><Star size={13} fill="currentColor" /> {restaurant.rating.toFixed(1)}</span>}
          </div>;
        })}
      </div>}
    </section>}

    {view === "reject" && top && rejectFeedbackQuestion && <section className="screen reject-screen">
      <button className="text-back" onClick={cancelReject}><X size={17} /> 先不换了</button>
      <div className="reject-copy">
        <p className="eyebrow">跟我说说</p>
        <h1>{rejectFeedbackQuestion.title}</h1>
        {rejectFeedbackQuestion.subtitle && <p>{rejectFeedbackQuestion.subtitle}</p>}
      </div>
      <div className={`reject-current${rejectTransition === "leaving" ? " is-leaving" : ""}`}>
        <span className="reject-thumb" aria-hidden="true">
          {(() => {
            const photo = foodPhotoForRestaurant(top);
            return photo ? <img src={photo.url} alt="" /> : <Utensils size={22} />;
          })()}
        </span>
        <div className="reject-info">
          <span>刚才帮你挑的</span>
          <strong>{top.name}</strong>
        </div>
      </div>
      <div className="option-list">
        {rejectFeedbackQuestion.options.map((option) => <button
          className={`option-button feedback-option${option.dimension === "free_text" ? " is-free-text" : ""}`}
          disabled={rejecting}
          key={option.id}
          onClick={() => {
            if (option.dimension === "free_text") {
              setRejectTextOpen(true);
              setParseError("");
              return;
            }
            void applyFeedbackOption(option);
          }}
        >
          <span className="feedback-option-copy">
            <strong>{option.label}</strong>
            {option.description && <small>{option.description}</small>}
          </span>
          <ChevronRight size={19} />
        </button>)}
      </div>
      {rejectTextOpen && <div className="question-inline-composer reject-inline-composer">
        <textarea
          value={rejectText}
          onChange={(event) => setRejectText(event.target.value.slice(0, 200))}
          placeholder="比如：今天不想吃辣，想吃点热乎的"
          aria-label="告诉我哪里不对"
          rows={2}
          autoFocus
        />
        <button
          className="icon-button is-send"
          onClick={() => void submitRejectText()}
          disabled={!rejectText.trim() || rejecting}
          aria-label="发送反馈"
        >
          <Send size={18} />
        </button>
      </div>}
      {parseError && <p className="inline-error" role="alert">{parseError}</p>}
    </section>}

    {view === "accepted" && top && <section className="screen accepted-screen">
      <div className="success-mark"><CheckCircle2 size={42} /></div>
      <p className="eyebrow">今天就这么定了</p>
      <h1>{top.name}</h1>
      <RestaurantFacts restaurant={top} routeEta={routeEta} />
      <p>不用再纠结了，去吃吧。</p>
      <div className="accepted-acts">
        <button className="button primary" onClick={restart}><RefreshCw size={19} /> 再帮我选一次</button>
      </div>
    </section>}

    {view === "error" && <section className="screen error-screen">
      <div className="error-mark"><X size={28} /></div>
      <p className="eyebrow">这次没定位成功</p>
      <h1>换个方式继续</h1>
      <p>{error}</p>
      <button className="button primary" onClick={loadTestLocation}><MapPin size={19} /> 使用北京三里屯测试位置</button>
      <button className="button secondary" onClick={restart}>返回</button>
    </section>}
    <LocationPicker
      open={locationPickerOpen}
      currentLocation={activeLocation}
      locationState={locationState}
      permissionState={permissionState}
      switching={locationSwitching}
      switchError={locationSwitchError}
      onClose={() => setLocationPickerOpen(false)}
      onUseCurrent={() => void requestCurrentLocation()}
      onSelect={selectDecisionLocation}
    />
  </main>;
}
