import {
  isAgentAction,
  isAgentInteractionType,
  isAgentToolName,
  distanceQuestionIsMaterial,
  type AgentAction,
  type AgentDecision,
  type AgentPolicyResponse,
  type AgentQuestionOption,
  type AgentState,
} from "../../src/prototype/dining-agent.ts";
import type {
  ContextQuestion,
  ContextQuestionOption,
} from "../../src/prototype/policy-action.ts";
import type { ContextDimension } from "../../src/prototype/user-context.ts";
import { MINIMUM_USABLE_SUPPLY } from "../../src/restaurant-venue-quality.ts";
import { questionIsWorthAsking } from "../../src/prototype/question-ask-worthiness.ts";
import { deterministicAgentFallback } from "./deterministic-agent-fallback.ts";
import {
  DINING_AGENT_POLICY_SYSTEM_PROMPT,
  diningAgentPolicyPrompt,
} from "../prompts/dining-agent-policy.ts";

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const DEFAULT_MODEL = "deepseek-v4-flash";
const TIMEOUT_MS = 12_000;

type DeepSeekBody = {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null };
  }>;
};

type GuardrailResult = {
  final_action: AgentAction;
  override: boolean;
  reason: string | null;
};

const DECISION_KEYS = new Set([
  "action",
  "reason_code",
  "reason",
  "dimension",
  "question",
  "interaction_type",
  "options",
  "tool_name",
]);

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalValueAllowed(value: unknown, allowed: unknown[]): boolean {
  if (value === "any") return true;
  const serialized = stableValue(value);
  return allowed.some((candidate) => stableValue(candidate) === serialized);
}

function validText(value: unknown, minimum: number, maximum: number): value is string {
  return typeof value === "string"
    && value.trim().length >= minimum
    && value.trim().length <= maximum;
}

function validReasonCode(value: unknown): value is string {
  return typeof value === "string"
    && /^[a-z][a-z0-9_]{2,79}$/u.test(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function normalizeModelDecision(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const normalized = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== null),
  );
  if (normalized.action !== "ASK") {
    for (const key of ["dimension", "question", "interaction_type", "options"] as const) {
      const item = normalized[key];
      if (item === "" || (Array.isArray(item) && item.length === 0)) delete normalized[key];
    }
    if (normalized.action !== "CALL_TOOL"
      && normalized.action !== "EXPAND_RECALL"
      && normalized.tool_name === "") {
      delete normalized.tool_name;
    }
  }
  return normalized;
}

function validateAskOptions(
  options: unknown,
  interactionType: AgentDecision["interaction_type"],
  allowedValues: unknown[],
): options is AgentQuestionOption[] {
  if (interactionType === "free_text") return options === undefined
    || (Array.isArray(options) && options.length === 0);
  if (!Array.isArray(options) || options.length < 3 || options.length > 6) return false;
  const parsed = options as AgentQuestionOption[];
  if (!parsed.every((option) =>
    option
    && typeof option === "object"
    && hasOnlyKeys(option as unknown as Record<string, unknown>, new Set(["label", "value"]))
    && validText(option.label, 1, 40)
    && canonicalValueAllowed(option.value, allowedValues))) return false;
  const anyOptions = parsed.filter((option) => option.value === "any");
  const primaryOptions = parsed.filter((option) => option.value !== "any");
  if (anyOptions.length !== 1 || primaryOptions.length < 2 || primaryOptions.length > 5) return false;
  if (interactionType === "binary" && primaryOptions.length !== 2) return false;
  if (new Set(parsed.map((option) => stableValue(option.value))).size !== parsed.length) return false;
  return new Set(parsed.map((option) => option.label.trim())).size === parsed.length;
}

export function validateAgentDecision(
  value: unknown,
  state: AgentState,
): value is AgentDecision {
  if (!value || typeof value !== "object") return false;
  const decision = value as Partial<AgentDecision>;
  const record = value as Record<string, unknown>;
  if (!hasOnlyKeys(record, DECISION_KEYS)
    || !isAgentAction(decision.action)
    || !validReasonCode(decision.reason_code)
    || !validText(decision.reason, 2, 200)) return false;

  if (decision.action === "ASK") {
    if (!decision.dimension
      || !state.allowed_dimensions.includes(decision.dimension)
      || state.already_known_dimensions.includes(decision.dimension)
      || state.already_asked_dimensions.includes(decision.dimension)
      || !validText(decision.question, 2, 80)
      || !isAgentInteractionType(decision.interaction_type)
      || decision.tool_name !== undefined) return false;
    const allowedValues = state.allowed_values[decision.dimension] ?? [];
    return validateAskOptions(decision.options, decision.interaction_type, allowedValues);
  }

  if (decision.action === "CALL_TOOL") {
    return isAgentToolName(decision.tool_name)
      && state.available_tools.includes(decision.tool_name)
      && decision.dimension === undefined
      && decision.question === undefined
      && decision.interaction_type === undefined
      && decision.options === undefined;
  }

  if (decision.action === "EXPAND_RECALL") {
    return (decision.tool_name === undefined || decision.tool_name === "expand_restaurant_recall")
      && decision.dimension === undefined
      && decision.question === undefined
      && decision.interaction_type === undefined
      && decision.options === undefined;
  }

  return decision.dimension === undefined
    && decision.question === undefined
    && decision.interaction_type === undefined
    && decision.options === undefined
    && decision.tool_name === undefined;
}

export function applyAgentGuardrails(
  decision: AgentDecision,
  state: AgentState,
): GuardrailResult {
  if (state.candidate_summary.usable_count <= 0) {
    if (!state.recall_state.coverage_complete) {
      return {
        final_action: "EXPAND_RECALL",
        override: decision.action !== "EXPAND_RECALL",
        reason: decision.action === "EXPAND_RECALL"
          ? null
          : "ZERO_USABLE_BEFORE_FULL_RECALL",
      };
    }
    return {
      final_action: "RECOVER",
      override: decision.action !== "RECOVER",
      reason: decision.action === "RECOVER" ? null : "ZERO_USABLE_CANDIDATES",
    };
  }

  // Only force a meal_occasion question when the occasion is genuinely unresolved
  // AND the user has NOT already committed to a strong food intent (cuisine/dish).
  // "火锅" already implies a real meal, so asking "afternoon tea / dinner / snack?"
  // conflicts with intent and cannot re-rank hotpot candidates.
  const mealOccasionAmbiguous = state.meal_context.ambiguous
    && state.meal_context.confirmed_meal_occasion === null
    && state.allowed_dimensions.includes("meal_occasion")
    && questionIsWorthAsking("meal_occasion", state);
  if (mealOccasionAmbiguous
    && (decision.action !== "ASK" || decision.dimension !== "meal_occasion")) {
    return {
      final_action: "ASK",
      override: true,
      reason: "MEAL_OCCASION_AMBIGUOUS",
    };
  }

  const maxQuestions = state.decision_intent === "directed" ? 3 : 4;
  if (decision.action === "ASK" && state.consecutive_any_count >= 2) {
    return {
      final_action: "RANK",
      override: true,
      reason: "TWO_CONSECUTIVE_ANY",
    };
  }
  if (decision.action === "ASK" && state.question_count >= maxQuestions) {
    return {
      final_action: "RANK",
      override: true,
      reason: "QUESTION_LIMIT_REACHED",
    };
  }
  if (decision.action === "ASK"
    && state.decision_intent === "explore"
    && state.question_count >= 3) {
    return {
      final_action: "RANK",
      override: true,
      reason: "EXPLORE_IDEAL_QUESTION_LIMIT",
    };
  }
  if (decision.action === "ASK"
    && state.already_asked_dimensions.includes("meal_occasion")
    && state.already_known_dimensions.includes("meal_occasion")
    && state.meal_context.confirmed_meal_occasion !== null
    && (state.meal_context.meal_occasion_source === "explicit_user_text"
      || state.meal_context.meal_occasion_source === "agent_question")
    && state.candidate_summary.usable_count >= MINIMUM_USABLE_SUPPLY) {
    return {
      final_action: "RANK",
      override: true,
      reason: "MEAL_OCCASION_SUFFICIENT_TO_RANK",
    };
  }

  if ((decision.action === "ASK" || decision.action === "RANK")
    && !state.recall_state.coverage_complete
    && state.candidate_summary.usable_count < MINIMUM_USABLE_SUPPLY) {
    return {
      final_action: "EXPAND_RECALL",
      override: true,
      reason: "INSUFFICIENT_USABLE_SUPPLY",
    };
  }

  if (decision.action === "ASK"
    && decision.dimension === "distance_tolerance"
    && !distanceQuestionIsMaterial(state)) {
    // "Ask only when the answer likely changes the Top ranking." Nearby supply
    // does not split materially by distance, so a distance question is noise —
    // rank instead and let distance stay a soft ranking signal. Placed after the
    // EXPAND_RECALL gate so thin supply still expands recall rather than ranking early.
    return {
      final_action: "RANK",
      override: true,
      reason: "DISTANCE_QUESTION_NOT_MATERIAL",
    };
  }

  if (decision.action === "ASK"
    && state.decision_intent === "directed"
    && state.already_known_dimensions.length >= 3) {
    return {
      final_action: "RANK",
      override: true,
      reason: "DIRECTED_CONTEXT_SUFFICIENT",
    };
  }

  // General ask-worthiness gate: catch ANY ASK (from DeepSeek or fallback) whose
  // dimension is incompatible with the user's committed intent, redundant, or too
  // low-impact to change the Top ranking. This is what stops "afternoon tea /
  // dinner / snack?" after the user asked for 火锅 / 日料 / 烧烤 — without hardcoding
  // any cuisine. If the ASK is not worth it, hand off to the deterministic planner
  // for the next best question or a RANK.
  if (decision.action === "ASK"
    && decision.dimension
    && !questionIsWorthAsking(decision.dimension, state)) {
    return {
      final_action: "ASK",
      override: true,
      reason: "QUESTION_NOT_WORTH_ASKING",
    };
  }

  if (decision.action === "ASK"
    && state.reject_history.length > 0
    && state.recall_state.coverage_complete
    && state.candidate_summary.unseen_count > 0) {
    return {
      final_action: "RANK",
      override: true,
      reason: "REJECT_STATE_READY_TO_RANK",
    };
  }

  if (decision.action === "EXPAND_RECALL" && state.recall_state.coverage_complete) {
    return {
      final_action: "RANK",
      override: true,
      reason: "RECALL_ALREADY_COMPLETE",
    };
  }

  if (decision.action === "CALL_TOOL") {
    if (!decision.tool_name || !state.available_tools.includes(decision.tool_name)) {
      return {
        final_action: "RANK",
        override: true,
        reason: "TOOL_UNAVAILABLE",
      };
    }
    if (decision.tool_name === "expand_restaurant_recall"
      && state.recall_state.coverage_complete) {
      return {
        final_action: "RANK",
        override: true,
        reason: "RECALL_ALREADY_COMPLETE",
      };
    }
    if (decision.tool_name === "get_route_eta"
      && state.recommendation_history.length === 0) {
      return {
        final_action: "RANK",
        override: true,
        reason: "ROUTE_REQUIRES_RECOMMENDATION",
      };
    }
  }

  return {
    final_action: decision.action,
    override: false,
    reason: null,
  };
}

function questionOption(
  option: AgentQuestionOption,
  dimension: ContextDimension,
  candidateCount: number,
): ContextQuestionOption {
  const value = dimension === "cuisine_preference"
    && typeof option.value === "string"
    && option.value !== "any"
    ? { level: "specific_category", values: [option.value] }
    : option.value;
  const members = value && typeof value === "object"
    && Array.isArray((value as { values?: unknown }).values)
    ? (value as { values: unknown[] }).values.map(String)
    : [];
  return {
    id: stableValue(option.value),
    label: option.label.trim(),
    value,
    is_all: option.value === "any",
    source_count: candidateCount,
    after_count: candidateCount,
    share: 1,
    members,
  };
}

export function decisionToQuestion(
  decision: AgentDecision,
  state: AgentState,
): ContextQuestion | undefined {
  if (decision.action !== "ASK" || !decision.dimension || !decision.question || !decision.interaction_type) return undefined;
  return {
    question_kind: "context",
    dimension: decision.dimension,
    label: decision.question.trim(),
    score: 0,
    interaction_type: decision.interaction_type,
    options: (decision.options ?? []).map((option) =>
      questionOption(option, decision.dimension as ContextDimension, state.candidate_summary.usable_count)),
  };
}

function responseFromDecision(args: {
  decision: AgentDecision;
  state: AgentState;
  policy_source: AgentPolicyResponse["policy_source"];
  model?: string;
  model_action: AgentAction | null;
  fallback_reason?: string;
  raw_model_output?: unknown;
  started_at: number;
}): AgentPolicyResponse {
  const guardrail = applyAgentGuardrails(args.decision, args.state);
  const rawModelOutput = process.env.NODE_ENV === "production"
    ? undefined
    : args.raw_model_output;
  // When the guardrail asks us to re-plan the question (ambiguous occasion, or an
  // ASK that isn't worth showing), hand off to the deterministic planner. It may
  // pick a genuinely useful question OR decide to RANK — we honour whichever.
  const replanQuestion = guardrail.reason === "MEAL_OCCASION_AMBIGUOUS"
    || guardrail.reason === "QUESTION_NOT_WORTH_ASKING";
  const replanned = replanQuestion ? deterministicAgentFallback(args.state) : null;
  const effectiveDecision = replanned ?? args.decision;
  const finalAction = replanned ? replanned.action : guardrail.final_action;
  const question = finalAction === "ASK"
    ? decisionToQuestion(effectiveDecision, args.state)
    : undefined;
  const questionSource = question
    ? effectiveDecision !== args.decision
      ? "deterministic_fallback"
      : args.policy_source === "deepseek"
      ? "deepseek_generated"
      : "deterministic_fallback"
    : undefined;
  const latency = Date.now() - args.started_at;
  const trace = {
    step: args.state.step,
    observed_at: new Date().toISOString(),
    observe: args.state,
    decide: {
      model_action: args.model_action,
      agent_action: args.decision.action,
      reason_code: args.decision.reason_code,
      reason: args.decision.reason,
      dimension: args.decision.dimension ?? null,
      question: args.decision.question ?? null,
      interaction_type: args.decision.interaction_type ?? null,
      options: args.decision.options ?? [],
      tool_name: args.decision.tool_name ?? null,
      policy_source: args.policy_source,
      question_source: questionSource ?? null,
      fallback_reason: args.fallback_reason ?? null,
      latency_ms: latency,
      raw_model_output: rawModelOutput,
    },
    guardrail: {
      override: guardrail.override,
      final_action: finalAction,
      override_reason: guardrail.reason,
    },
  } satisfies AgentPolicyResponse["trace"];
  return {
    agent_action: args.decision.action,
    final_action: finalAction,
    guardrail_override: guardrail.override,
    override_reason: guardrail.reason,
    policy_source: args.policy_source,
    question_source: questionSource,
    model: args.model,
    model_action: args.model_action,
    reason_code: args.decision.reason_code,
    reason: args.decision.reason,
    dimension: effectiveDecision.dimension,
    question,
    tool_name: effectiveDecision.tool_name,
    fallback_reason: args.fallback_reason,
    raw_model_output: rawModelOutput,
    latency_ms: latency,
    trace,
  };
}

function fallbackResponse(
  state: AgentState,
  reason: string,
  startedAt: number,
  modelAction: AgentAction | null = null,
  rawModelOutput?: unknown,
): AgentPolicyResponse {
  return responseFromDecision({
    decision: deterministicAgentFallback(state),
    state,
    policy_source: "deterministic_fallback",
    model_action: modelAction,
    fallback_reason: reason,
    raw_model_output: rawModelOutput,
    started_at: startedAt,
  });
}

export async function decideDiningAgent(state: AgentState): Promise<AgentPolicyResponse> {
  const startedAt = Date.now();
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) return fallbackResponse(state, "deepseek_not_configured", startedAt);
  const model = process.env.DEEPSEEK_MODEL ?? DEFAULT_MODEL;

  try {
    const response = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: DINING_AGENT_POLICY_SYSTEM_PROMPT },
          { role: "user", content: diningAgentPolicyPrompt(state) },
        ],
        response_format: { type: "json_object" },
        thinking: { type: "disabled" },
        temperature: 0.65,
        max_tokens: 1000,
        stream: false,
      }),
    });
    if (!response.ok) return fallbackResponse(state, `deepseek_http_${response.status}`, startedAt);
    const body = await response.json() as DeepSeekBody;
    const choice = body.choices?.[0];
    if (choice?.finish_reason === "length") {
      return fallbackResponse(state, "deepseek_truncated", startedAt);
    }
    const content = choice?.message?.content?.trim();
    if (!content) return fallbackResponse(state, "deepseek_empty_content", startedAt);

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return fallbackResponse(state, "deepseek_invalid_json", startedAt);
    }
    const normalized = normalizeModelDecision(parsed);
    const modelAction = normalized && typeof normalized === "object"
      && isAgentAction((normalized as { action?: unknown }).action)
      ? (normalized as { action: AgentAction }).action
      : null;
    if (!validateAgentDecision(normalized, state)) {
      return fallbackResponse(state, "deepseek_schema_invalid", startedAt, modelAction, parsed);
    }
    return responseFromDecision({
      decision: normalized,
      state,
      policy_source: "deepseek",
      model,
      model_action: normalized.action,
      raw_model_output: parsed,
      started_at: startedAt,
    });
  } catch (error) {
    const reason = error instanceof Error
      && (error.name === "TimeoutError" || error.name === "AbortError")
      ? "deepseek_timeout"
      : "deepseek_request_failed";
    return fallbackResponse(state, reason, startedAt);
  }
}
