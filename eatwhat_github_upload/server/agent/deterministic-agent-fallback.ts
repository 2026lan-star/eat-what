import type {
  AgentDecision,
  AgentQuestionOption,
  AgentState,
} from "../../src/prototype/dining-agent.ts";
import { distanceQuestionIsMaterial } from "../../src/prototype/dining-agent.ts";
import { questionIsWorthAsking } from "../../src/prototype/question-ask-worthiness.ts";
import type { ContextDimension } from "../../src/prototype/user-context.ts";
import { MINIMUM_USABLE_SUPPLY } from "../../src/restaurant-venue-quality.ts";

const EXPLORE_PRIORITY: ContextDimension[] = [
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

const DIRECTED_PRIORITY: ContextDimension[] = [
  "meal_occasion",
  "cuisine_preference",
  "meal_goal",
  "scene",
  "party_size",
  "budget",
  "distance_tolerance",
];

const QUESTION_TEXT: Partial<Record<ContextDimension, string>> = {
  meal_occasion: "这顿是现在吃点东西，还是在提前看下一顿？",
  meal_goal: "这顿饭你最想得到什么？",
  scene: "这顿饭是什么场景？",
  hunger: "现在大概有多饿？",
  energy: "现在还有多少精力？",
  mood: "今天更接近哪种心情？",
  work_stress: "今天工作压力怎么样？",
  novelty_preference: "这顿想稳一点，还是试点新的？",
  party_size: "今天几个人一起吃？",
  cuisine_preference: "这顿更想吃哪类？",
  budget: "这顿人均预算大概多少？",
  distance_tolerance: "最多愿意走多远？",
};

const VALUE_LABELS: Record<string, string> = {
  breakfast: "吃早餐",
  brunch: "早午餐",
  lunch: "吃午饭",
  afternoon_tea: "现在吃下午茶",
  dinner: "提前看看晚饭",
  late_night: "找点夜宵",
  quick: "快点解决",
  comfort: "吃舒服点",
  satisfying: "吃得满足",
  relax: "放松一下",
  explore: "试点新的",
  occasion: "认真吃点好的",
  work_meal: "工作餐",
  casual: "普通吃顿饭",
  date: "约会",
  friends_gathering: "朋友聚餐",
  business_meal: "商务用餐",
  snack: "垫一口",
  normal: "正常",
  starving: "非常饿",
  exhausted: "很累",
  energetic: "有精神",
  low: "低",
  high: "高",
  treat_myself: "犒劳自己",
  familiar: "吃熟悉的",
  balanced: "都可以",
  solo: "一个人",
  two_people: "两个人",
  group: "一群人",
  lte_30: "¥30以内",
  "30_60": "¥30-60",
  "60_100": "¥60-100",
  "100_200": "¥100-200",
  gt_200: "¥200以上",
  lte_100: "¥100以内",
  lte_200: "¥200以内",
};

function valueLabel(value: unknown): string {
  if (typeof value === "number") return value < 1000 ? `${value}m内` : `${value / 1000}km内`;
  if (typeof value === "string") return VALUE_LABELS[value] ?? value;
  if (value && typeof value === "object") {
    const values = (value as { values?: unknown }).values;
    if (Array.isArray(values)) return values.map(String).join(" / ");
  }
  return String(value);
}

function fallbackOptions(state: AgentState, dimension: ContextDimension): AgentQuestionOption[] {
  const values = dimension === "meal_occasion" && state.meal_context.ambiguous
    ? state.meal_context.meal_occasion_candidates
    : state.allowed_values[dimension] ?? [];
  return [
    ...values.slice(0, 4).map((value) => ({ label: valueLabel(value), value })),
    { label: "你替我选", value: "any" },
  ];
}

function rank(reasonCode: string, reason: string): AgentDecision {
  return { action: "RANK", reason_code: reasonCode, reason };
}

/**
 * Supply-aware reordering of the question priority. The supply summary is real,
 * so the deterministic path also respects "ask only when it materially changes
 * the recommendation": a cuisine question is only high-value when nearby supply
 * actually splits into >=2 meaningful cuisine clusters.
 */
function supplyAwarePriority(
  state: AgentState,
  base: ContextDimension[],
): ContextDimension[] {
  const supply = state.nearby_supply_summary;
  const strongClusters = supply
    ? supply.top_cuisine_clusters.filter((cluster) => cluster.count >= 3)
    : [];
  const cuisineIsSplittable = strongClusters.length >= 2;
  const knownOrAsked = new Set<ContextDimension>([
    ...state.already_known_dimensions,
    ...state.already_asked_dimensions,
  ]);
  if (cuisineIsSplittable
    && !knownOrAsked.has("cuisine_preference")
    && state.allowed_dimensions.includes("cuisine_preference")) {
    // Nearby genuinely offers different cuisines — splitting them changes the
    // candidate set the most, so ask that first.
    return ["cuisine_preference", ...base.filter((item) => item !== "cuisine_preference")];
  }
  if (!cuisineIsSplittable) {
    // Homogeneous supply (e.g. mostly fast food): a cuisine question has no
    // discriminative value, so push it to the very end.
    return [...base.filter((item) => item !== "cuisine_preference"), "cuisine_preference"];
  }
  return base;
}

export function deterministicAgentFallback(state: AgentState): AgentDecision {
  if (state.candidate_summary.usable_count <= 0) {
    if (!state.recall_state.coverage_complete) {
      return {
        action: "EXPAND_RECALL",
        reason_code: "zero_usable_before_full_recall",
        reason: "当前范围没有未看候选，先扩大召回再判断是否耗尽。",
      };
    }
    return {
      action: "RECOVER",
      reason_code: "zero_usable_candidates",
      reason: "当前没有合法候选，需要进入恢复状态。",
    };
  }

  if (!state.recall_state.coverage_complete
    && state.candidate_summary.usable_count < MINIMUM_USABLE_SUPPLY) {
    return {
      action: "EXPAND_RECALL",
      reason_code: "insufficient_usable_supply",
      reason: "未看候选不足且 3km 覆盖尚未完成。",
    };
  }

  const maxQuestions = state.decision_intent === "directed" ? 3 : 4;
  if (state.question_count >= maxQuestions) {
    return rank("question_limit_reached", "已达到问题上限，交给确定性排序。");
  }
  if (state.decision_intent === "explore" && state.question_count >= 3) {
    return rank("explore_ideal_question_limit", "已完成三问，继续追问的决策价值不足。");
  }
  if (state.consecutive_any_count >= 2) {
    return rank("two_consecutive_any", "用户连续表示都可以，不再增加回答成本。");
  }
  if (state.already_asked_dimensions.includes("meal_occasion")
    && state.already_known_dimensions.includes("meal_occasion")
    && state.meal_context.confirmed_meal_occasion !== null
    && (state.meal_context.meal_occasion_source === "explicit_user_text"
      || state.meal_context.meal_occasion_source === "agent_question")
    && state.candidate_summary.usable_count >= MINIMUM_USABLE_SUPPLY) {
    return rank("meal_occasion_sufficient", "餐别已确认且合法供给充足，继续追问价值不足。");
  }

  if (state.reject_history.length > 0
    && state.recall_state.coverage_complete
    && state.candidate_summary.unseen_count > 0) {
    return rank("reject_feedback_applied", "Reject 已更新状态，现有未看候选足够重新排序。");
  }

  if (state.decision_intent === "directed"
    && state.already_known_dimensions.length >= 2) {
    return rank("directed_context_sufficient", "Directed 信息已经足够执行排序。");
  }

  const priorities = supplyAwarePriority(
    state,
    state.decision_intent === "explore" ? EXPLORE_PRIORITY : DIRECTED_PRIORITY,
  );
  const dimension = priorities.find((item) => {
    if (!state.allowed_dimensions.includes(item)) return false;
    if ((state.allowed_values[item]?.length ?? 0) < 2) return false;
    // Distance is only worth asking when it would actually reshuffle the Top
    // ranking; otherwise skip it and let distance remain a soft ranking signal.
    if (item === "distance_tolerance" && !distanceQuestionIsMaterial(state)) return false;
    // Generic ask-worthiness: skip any dimension that conflicts with the user's
    // committed intent or can't move the Top ranking (e.g. meal_occasion after 火锅).
    if (!questionIsWorthAsking(item, state)) return false;
    return true;
  });
  if (!dimension) return rank("no_valuable_question_left", "没有剩余的高价值合法问题。");

  const interaction = dimension === "cuisine_preference"
    ? "visual_choice"
    : dimension === "novelty_preference"
      ? "binary"
      : "choice";
  return {
    action: "ASK",
    reason_code: `fallback_${dimension}_unknown`,
    reason: "模型不可用，使用确定性高价值问题兜底。",
    dimension,
    question: QUESTION_TEXT[dimension] ?? "这顿饭你更在意什么？",
    interaction_type: interaction,
    options: fallbackOptions(state, dimension),
  };
}
