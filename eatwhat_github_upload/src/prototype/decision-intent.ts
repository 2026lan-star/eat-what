import type { DecisionIntent, UserContext } from "./user-context.ts";

export const DECISION_INTENT_POLICY = {
  explore: { ideal_min: 2, ideal_max: 3, max_questions: 4 },
  directed: { ideal_min: 0, ideal_max: 2, max_questions: 3 },
} as const;

export function knownContextCount(context: UserContext): number {
  return Object.entries(context.fields)
    .filter(([dimension, field]) => dimension !== "decision_intent" && field.value !== null)
    .length;
}

export function evaluateIntentStopPolicy(args: {
  intent: DecisionIntent;
  questionCount: number;
  consecutiveAll: number;
  context: UserContext;
  nextQuestionValue?: number;
}): { stop: boolean; reason: string } {
  const policy = DECISION_INTENT_POLICY[args.intent];
  if (args.consecutiveAll >= 2) return { stop: true, reason: "two_consecutive_all" };
  if (args.questionCount >= policy.max_questions) return { stop: true, reason: `max_${policy.max_questions}_questions` };
  const known = knownContextCount(args.context);
  if (args.intent === "directed" && args.questionCount === 0 && known >= 3) return { stop: true, reason: "directed_context_sufficient" };
  if (args.questionCount >= policy.ideal_min && (args.nextQuestionValue ?? 1) < 0.25) return { stop: true, reason: "next_question_value_low" };
  if (args.intent === "directed" && args.questionCount >= 1 && known >= 4) return { stop: true, reason: "directed_context_sufficient" };
  return { stop: false, reason: "ask_next_question" };
}
