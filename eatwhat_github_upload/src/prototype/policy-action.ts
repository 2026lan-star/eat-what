import {
  CONTEXT_ENUMS,
  isContextDimension,
  isContextValue,
  type ContextDimension,
  type ContextEnumDimension,
} from "./user-context.ts";

export const POLICY_ACTIONS = ["ASK_CONTEXT", "ASK_CONSTRAINT", "ASK_PREFERENCE", "RANK", "STOP"] as const;
export type PolicyAction = typeof POLICY_ACTIONS[number];
export const INTERACTION_TYPES = ["choice", "binary", "image_choice", "visual_choice", "hybrid", "free_text"] as const;
export type InteractionType = typeof INTERACTION_TYPES[number];

export type ModelQuestionOption = {
  label: string;
  value: string;
};

export type ModelPolicyDecision = {
  action: PolicyAction;
  dimension?: ContextDimension;
  question?: string;
  interaction_type?: InteractionType;
  options?: ModelQuestionOption[];
  reason?: string;
};

export type ContextQuestionOption = {
  id: string;
  label: string;
  value: unknown;
  is_all: boolean;
  source_count: number;
  after_count: number;
  share: number;
  members: string[];
};

export type ContextQuestion = {
  question_kind: "context";
  dimension: ContextDimension;
  label: string;
  score: number;
  interaction_type: InteractionType;
  options: ContextQuestionOption[];
};

export function isPolicyAction(value: unknown): value is PolicyAction {
  return typeof value === "string" && (POLICY_ACTIONS as readonly string[]).includes(value);
}

function validQuestionText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 80;
}

function validateContextQuestion(decision: ModelPolicyDecision): boolean {
  if (!decision.dimension || !isContextDimension(decision.dimension) || !(decision.dimension in CONTEXT_ENUMS)) return false;
  if (decision.dimension === "decision_intent" || !validQuestionText(decision.question) || !isInteractionType(decision.interaction_type)) return false;
  if (decision.interaction_type === "free_text") return decision.options === undefined || decision.options.length === 0;
  if (!Array.isArray(decision.options)) return false;
  if (decision.options.length < 2 || decision.options.length > 6) return false;
  const allOptions = decision.options.filter((option) => option.value === "any");
  const primaryOptions = decision.options.filter((option) => option.value !== "any");
  if (allOptions.length !== 1 || primaryOptions.length > 5) return false;
  if (decision.interaction_type === "binary" && primaryOptions.length !== 2) return false;
  if (decision.options.some((option) => !validQuestionText(option.label))) return false;
  if (new Set(decision.options.map((option) => option.value)).size !== decision.options.length) return false;
  return primaryOptions.every((option) => isContextValue(decision.dimension as ContextEnumDimension, option.value));
}

function validateV1Question(decision: ModelPolicyDecision, eligibleOptionValues: ReadonlySet<string>): boolean {
  if (!validQuestionText(decision.question) || !isInteractionType(decision.interaction_type) || !Array.isArray(decision.options)) return false;
  if (decision.interaction_type === "free_text") return false;
  if (decision.options.length < 2 || decision.options.length > 6) return false;
  const allOptions = decision.options.filter((option) => option.value === "all");
  const primaryOptions = decision.options.filter((option) => option.value !== "all");
  if (allOptions.length !== 1 || primaryOptions.length > 5) return false;
  if (decision.interaction_type === "binary" && primaryOptions.length !== 2) return false;
  if (decision.options.some((option) => !validQuestionText(option.label))) return false;
  if (new Set(decision.options.map((option) => option.value)).size !== decision.options.length) return false;
  return decision.options.every((option) => eligibleOptionValues.has(option.value));
}

export function validateModelPolicyDecision(
  value: unknown,
  eligibleOptionValues: ReadonlySet<string> = new Set(),
): value is ModelPolicyDecision {
  if (!value || typeof value !== "object") return false;
  const decision = value as ModelPolicyDecision;
  if (!isPolicyAction(decision.action)) return false;
  if (decision.reason !== undefined && (typeof decision.reason !== "string" || decision.reason.length > 200)) return false;

  if (decision.action === "RANK" || decision.action === "STOP") {
    return decision.dimension === undefined
      && decision.question === undefined
      && decision.interaction_type === undefined
      && decision.options === undefined;
  }
  if (decision.action === "ASK_CONTEXT") return validateContextQuestion(decision);
  if (decision.action === "ASK_CONSTRAINT") {
    if (decision.dimension !== "budget" && decision.dimension !== "distance_tolerance") return false;
    return validateV1Question(decision, eligibleOptionValues);
  }
  if (decision.dimension !== "cuisine_preference") return false;
  return validateV1Question(decision, eligibleOptionValues);
}

export function isInteractionType(value: unknown): value is InteractionType {
  return typeof value === "string" && (INTERACTION_TYPES as readonly string[]).includes(value);
}

export function toContextQuestion(decision: ModelPolicyDecision, candidateCount: number): ContextQuestion {
  if (decision.action !== "ASK_CONTEXT" || !validateContextQuestion(decision)) throw new Error("invalid_context_question");
  return {
    question_kind: "context",
    dimension: decision.dimension as ContextEnumDimension,
    label: decision.question as string,
    score: 0,
    interaction_type: decision.interaction_type as InteractionType,
    options: (decision.options ?? []).map((option) => ({
      id: option.value,
      label: option.label,
      value: option.value,
      is_all: option.value === "any",
      source_count: candidateCount,
      after_count: candidateCount,
      share: 1,
      members: [],
    })),
  };
}
