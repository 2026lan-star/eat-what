import { contextQuestionPriorities } from "../src/context-policy-v2.ts";
import type { V1QuestionType } from "../src/interaction-policy-v1.ts";
import {
  toContextQuestion,
  validateModelPolicyDecision,
  type ModelPolicyDecision,
  type PolicyAction,
} from "../src/prototype/policy-action.ts";
import {
  type NextQuestionRequest,
  type NextQuestionResponse,
  type StrategyQuestion,
} from "../src/prototype/question-orchestrator.ts";
import { CONTEXT_ENUMS, isUserContext, type ContextDimension } from "../src/prototype/user-context.ts";

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const DEFAULT_MODEL = "deepseek-v4-flash";
const TIMEOUT_MS = 12_000;

type DeepSeekBody = {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null };
  }>;
};

function actionForQuestion(question: StrategyQuestion): PolicyAction {
  if (question.type === "distance" || question.type === "budget") return "ASK_CONSTRAINT";
  return "ASK_PREFERENCE";
}

function dimensionForQuestion(question: StrategyQuestion): ContextDimension {
  if (question.type === "distance") return "distance_tolerance";
  if (question.type === "budget") return "budget";
  return "cuisine_preference";
}

function inputSummary(input: NextQuestionRequest): NextQuestionResponse["input_summary"] {
  const { eligible_questions: _eligibleQuestions, ...summary } = input;
  return summary;
}

function fallback(input: NextQuestionRequest, reason: string, startedAt = Date.now()): NextQuestionResponse {
  const question = input.eligible_questions[0];
  if (!question) {
    return {
      action: "RANK",
      policy_source: "fallback_v1",
      fallback_reason: `${reason}:no_v1_question`,
      latency_ms: Date.now() - startedAt,
      input_summary: inputSummary(input),
    };
  }
  return {
    action: actionForQuestion(question),
    dimension: dimensionForQuestion(question),
    question,
    policy_source: "fallback_v1",
    fallback_reason: reason,
    latency_ms: Date.now() - startedAt,
    input_summary: inputSummary(input),
  };
}

function rankFallback(input: NextQuestionRequest, reason: string, startedAt: number): NextQuestionResponse {
  return {
    action: "RANK",
    policy_source: "fallback_v1",
    fallback_reason: reason,
    latency_ms: Date.now() - startedAt,
    input_summary: inputSummary(input),
  };
}

function generatedV1Question(decision: ModelPolicyDecision, questions: StrategyQuestion[]): StrategyQuestion | null {
  const expectedType: V1QuestionType | null = decision.action === "ASK_CONSTRAINT"
    ? decision.dimension === "distance_tolerance" ? "distance" : decision.dimension === "budget" ? "budget" : null
    : decision.action === "ASK_PREFERENCE" ? null : null;
  const returnedOptions = decision.options ?? [];
  const selected = questions.find((question) => {
    if (expectedType && question.type !== expectedType) return false;
    if (decision.action === "ASK_PREFERENCE" && !["meal_intent", "cuisine_group", "specific_category"].includes(question.type)) return false;
    return returnedOptions.every((option) => question.options.some((canonical) => canonical.id === option.value));
  });
  if (!selected || !decision.question || !decision.interaction_type) return null;
  const options = returnedOptions.flatMap((option) => {
    const canonical = selected.options.find((item) => item.id === option.value);
    return canonical ? [{ ...canonical, label: option.label }] : [];
  });
  return {
    ...selected,
    label: decision.question,
    interaction_type: decision.interaction_type,
    options,
  };
}

function directedContextSufficient(input: NextQuestionRequest): boolean {
  if (input.decision_intent !== "directed") return false;
  const known = Object.entries(input.user_context.fields)
    .filter(([dimension, field]) => dimension !== "decision_intent" && field.value !== null)
    .length;
  return input.hard_constraints.length >= 2 || known >= 2;
}

function validateAndBuild(
  selection: unknown,
  input: NextQuestionRequest,
): { value: Omit<NextQuestionResponse, "policy_source" | "model"> | null; error?: string } {
  const eligibleValues = new Set(input.eligible_questions.flatMap((question) => question.options.map((option) => option.id)));
  if (!validateModelPolicyDecision(selection, eligibleValues)) return { value: null, error: "policy_decision" };
  const decision = selection as ModelPolicyDecision;

  if (decision.action === "RANK" || decision.action === "STOP") {
    if (input.question_count < 1 && !directedContextSufficient(input)) return { value: null, error: "rank_before_first_question" };
    return { value: { action: decision.action, model_reason: decision.reason?.slice(0, 160) } };
  }
  if (decision.action === "ASK_CONTEXT") {
    const alreadyKnown = input.user_context.fields[decision.dimension as keyof typeof input.user_context.fields]?.value !== null;
    const alreadyAsked = input.asked_questions.some((question) => question.dimension === decision.dimension);
    if (alreadyKnown) return { value: null, error: "context_already_known" };
    if (alreadyAsked) return { value: null, error: "context_already_asked" };
    if (input.question_count >= 4) return { value: null, error: "max_questions" };
    return { value: {
      action: decision.action,
      dimension: decision.dimension,
      question: toContextQuestion(decision, input.candidate_summary.candidate_count),
      model_reason: decision.reason?.slice(0, 160),
    } };
  }
  const question = generatedV1Question(decision, input.eligible_questions);
  if (!question) return { value: null, error: "v1_value_mismatch" };
  return { value: {
      action: decision.action,
      dimension: dimensionForQuestion(question),
      question,
      model_reason: decision.reason?.slice(0, 160),
    } };
}

export function promptFor(input: NextQuestionRequest): string {
  const askedDimensions = input.asked_questions.flatMap((question) => question.dimension ? [question.dimension] : []);
  const priorities = contextQuestionPriorities({
    context: input.user_context,
    currentTime: input.current_time,
    timezone: input.timezone,
    askedDimensions,
  });
  return JSON.stringify({
    task: "根据时间场景、用户 Context 缺口和候选供给，判断此刻最值得执行的一个动作。不可机械地先问餐饮类型。只能输出白名单动作，不得选餐厅、改分数、创建 filter 或引入 schema 外变量。",
    rules: {
      decision_intent: input.decision_intent,
      ideal_question_count: input.decision_intent === "directed" ? "0-2" : "2-3",
      max_question_count: input.decision_intent === "directed" ? 3 : 4,
      two_consecutive_any: "必须 RANK",
      low_incremental_value: "允许 RANK",
      context_priority_gate: "若仍未知的 context_question_priorities 中最高分 >= 0.8，优先 ASK_CONTEXT 询问该 dimension；只有该问题与当前状态明显无关时才可选择 V1 题，并在 reason 中说明。",
      one_question_per_response: true,
      context_question_options: "choice/binary/image_choice/hybrid 最多5个主要选项，并有且仅有一个 value=any；binary 恰好2个主要选项；free_text 不返回 options",
      v1_question_options: "可重写 question 与 option label，但每个 value 必须来自同一 eligible_v1_question；不得混用两题 value；必须保留 all",
    },
    current_time: input.current_time,
    day_of_week: input.day_of_week,
    timezone: input.timezone,
    location: input.location,
    decision_intent: input.decision_intent,
    candidate_summary: input.candidate_summary,
    user_context: input.user_context,
    hard_constraints: input.hard_constraints,
    answer_history: input.answers,
    asked_question_history: input.asked_questions,
    question_count: input.question_count,
    consecutive_all: input.consecutive_all,
    all_ok_count: input.all_ok_count,
    recent_no_shrink_count: input.recent_no_shrink_count,
    current_ranking_margin: input.ranking_margin,
    context_question_priorities: priorities,
    context_schema: {
      decision_intent: CONTEXT_ENUMS.decision_intent,
      party_size: ["solo", "two_people", "group"],
      scene: ["work_meal", "casual", "date", "friends_gathering", "business_meal"],
      mood: ["low", "normal", "happy", "treat_myself"],
      energy: ["exhausted", "normal", "energetic"],
      work_stress: ["high", "normal", "low"],
      hunger: ["snack", "normal", "starving"],
      meal_goal: ["quick", "comfort", "satisfying", "relax", "explore", "occasion"],
      novelty_preference: ["familiar", "balanced", "explore"],
    },
    eligible_v1_questions: input.eligible_questions.map((question) => ({
      action: actionForQuestion(question),
      dimension: dimensionForQuestion(question),
      question: question.label,
      policy_score: question.score,
      options: question.options.map((option) => ({ label: option.label, value: option.id })),
    })),
    output_schema: {
      action: "ASK_CONTEXT | ASK_CONSTRAINT | ASK_PREFERENCE | RANK | STOP",
      dimension: "ASK 时必填；必须是对应 schema dimension",
      question: "ASK 时必填；单个问题",
      interaction_type: "ASK 时必填：choice | binary | image_choice | hybrid | free_text",
      options: [{ label: "string", value: "非 free_text 时必填；ASK_CONTEXT 的“都可以”只能用 any；V1 value 来自同一 eligible question，其中“都可以”为 all" }],
      reason: "不超过80字",
    },
  });
}

export async function selectDeepSeekQuestion(input: NextQuestionRequest): Promise<NextQuestionResponse> {
  const startedAt = Date.now();
  const maxQuestions = input.decision_intent === "directed" ? 3 : 4;
  if (input.consecutive_all >= 2) return rankFallback(input, "two_consecutive_all", startedAt);
  if (input.question_count >= maxQuestions) return rankFallback(input, `max_${maxQuestions}_questions`, startedAt);
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) return fallback(input, "deepseek_not_configured", startedAt);
  const model = process.env.DEEPSEEK_MODEL ?? DEFAULT_MODEL;

  try {
    const response = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: "你是受严格约束的餐厅决策动作策略。只输出严格 JSON。你不能选最终餐厅，不能修改排序数值，不能杜撰餐厅事实，不能创建白名单外字段。",
          },
          { role: "user", content: promptFor(input) },
        ],
        response_format: { type: "json_object" },
        thinking: { type: "disabled" },
        temperature: 0,
        max_tokens: 900,
        stream: false,
      }),
    });
    if (!response.ok) return fallback(input, `deepseek_http_${response.status}`, startedAt);
    const body = await response.json() as DeepSeekBody;
    const choice = body.choices?.[0];
    if (choice?.finish_reason === "length") return fallback(input, "deepseek_truncated", startedAt);
    const content = choice?.message?.content?.trim();
    if (!content) return fallback(input, "deepseek_empty_content", startedAt);
    let selection: unknown;
    try {
      selection = JSON.parse(content);
    } catch {
      return fallback(input, "deepseek_invalid_json", startedAt);
    }
    const validated = validateAndBuild(selection, input);
    if (!validated.value) return fallback(input, `deepseek_schema_invalid:${validated.error ?? "unknown"}`, startedAt);
    return {
      ...validated.value,
      policy_source: "deepseek",
      model,
      latency_ms: Date.now() - startedAt,
      input_summary: inputSummary(input),
    };
  } catch (error) {
    const reason = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
      ? "deepseek_timeout"
      : "deepseek_request_failed";
    return fallback(input, reason, startedAt);
  }
}

export function isNextQuestionRequest(value: unknown): value is NextQuestionRequest {
  if (!value || typeof value !== "object") return false;
  const input = value as Partial<NextQuestionRequest>;
  return typeof input.current_time === "string"
    && !Number.isNaN(Date.parse(input.current_time))
    && typeof input.day_of_week === "string"
    && typeof input.timezone === "string"
    && (input.decision_intent === "explore" || input.decision_intent === "directed")
    && Boolean(input.location && typeof input.location.name === "string")
    && Boolean(input.candidate_summary && typeof input.candidate_summary.candidate_count === "number"
      && input.candidate_summary.candidate_count > 0 && input.candidate_summary.candidate_count <= 10_000)
    && isUserContext(input.user_context)
    && Array.isArray(input.hard_constraints)
    && Array.isArray(input.answers)
    && Array.isArray(input.asked_questions)
    && typeof input.question_count === "number" && input.question_count >= 0 && input.question_count <= 4
    && typeof input.consecutive_all === "number" && input.consecutive_all >= 0
    && typeof input.all_ok_count === "number" && input.all_ok_count >= 0
    && typeof input.recent_no_shrink_count === "number" && input.recent_no_shrink_count >= 0
    && typeof input.ranking_margin === "number"
    && Array.isArray(input.eligible_questions)
    && input.eligible_questions.length <= 5;
}
