import {
  contextValue,
  type MealOccasion,
  type MealTimingIntent,
  type UserContext,
} from "./user-context.ts";

export type MealOccasionSource =
  | "explicit_user_text"
  | "agent_question"
  | "agent_inferred_after_user_delegation"
  | "time_prior";

export type MealOccasionPrior = {
  local_time: string;
  primary: MealOccasion;
  candidates: MealOccasion[];
  confidence: number;
};

export type ExplicitMealOccasion = {
  meal_occasion: MealOccasion;
  meal_timing_intent: MealTimingIntent;
  confidence: number;
  evidence: string;
};

export type MealOccasionResolution = {
  local_time: string;
  meal_occasion_prior: MealOccasion;
  meal_occasion_candidates: MealOccasion[];
  confirmed_meal_occasion: MealOccasion | null;
  meal_occasion: MealOccasion | null;
  meal_occasion_confidence: number;
  meal_occasion_source: MealOccasionSource | null;
  meal_timing_intent: MealTimingIntent;
  ambiguity: "none" | "high";
  ambiguous: boolean;
  explicit_evidence: string | null;
};

function localTimeParts(
  currentTime: string | Date,
  timezone: string,
): { hour: number; minute: number; label: string } {
  const date = currentTime instanceof Date ? currentTime : new Date(currentTime);
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: timezone,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return {
    hour,
    minute,
    label: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

export function mealOccasionPrior(
  currentTime: string | Date,
  timezone: string,
): MealOccasionPrior {
  const local = localTimeParts(currentTime, timezone);
  const amount = local.hour + local.minute / 60;
  if (amount >= 0.5 && amount < 5.5) {
    return { local_time: local.label, primary: "late_night", candidates: ["late_night"], confidence: 0.94 };
  }
  if (amount >= 5.5 && amount < 10) {
    return { local_time: local.label, primary: "breakfast", candidates: ["breakfast"], confidence: 0.92 };
  }
  if (amount >= 10 && amount < 11.5) {
    return {
      local_time: local.label,
      primary: "brunch",
      candidates: ["breakfast", "brunch", "lunch"],
      confidence: 0.56,
    };
  }
  if (amount >= 11.5 && amount < 14) {
    return { local_time: local.label, primary: "lunch", candidates: ["lunch"], confidence: 0.94 };
  }
  if (amount >= 14 && amount < 16.5) {
    return {
      local_time: local.label,
      primary: "afternoon_tea",
      candidates: ["afternoon_tea", "dinner", "snack"],
      confidence: 0.54,
    };
  }
  if (amount >= 16.5 && amount < 18) {
    return {
      local_time: local.label,
      primary: "dinner",
      candidates: ["afternoon_tea", "dinner", "snack"],
      confidence: 0.58,
    };
  }
  if (amount >= 18 && amount < 21.5) {
    return { local_time: local.label, primary: "dinner", candidates: ["dinner"], confidence: 0.95 };
  }
  if (amount >= 21.5 || amount < 0.5) {
    return {
      local_time: local.label,
      primary: "late_night",
      candidates: ["late_night", "dinner"],
      confidence: 0.86,
    };
  }
  return { local_time: local.label, primary: "dinner", candidates: ["dinner"], confidence: 0.8 };
}

export function parseExplicitMealOccasion(text: string): ExplicitMealOccasion | null {
  const normalized = text.trim().toLocaleLowerCase("zh-CN");
  const later = /明早|明天早|明天中午|明晚|今晚|晚上|晚点|待会|等会|提前/u.test(normalized);
  const timing: MealTimingIntent = /现在|马上|立刻|这会儿/u.test(normalized)
    ? "now"
    : later
      ? "later"
      : "now";
  const match = (
    pattern: RegExp,
    mealOccasion: MealOccasion,
    confidence: number,
  ): ExplicitMealOccasion | null => {
    const evidence = normalized.match(pattern)?.[0];
    return evidence
      ? {
        meal_occasion: mealOccasion,
        meal_timing_intent: timing,
        confidence,
        evidence,
      }
      : null;
  };

  return match(/明早|明天早上|早餐|早饭|早上吃/u, "breakfast", 0.98)
    ?? match(/早午餐|brunch/u, "brunch", 0.98)
    ?? match(/午饭|午餐|中午吃/u, "lunch", 0.97)
    ?? match(/晚饭|晚餐|晚宴|今晚|晚上想吃|晚上吃/u, "dinner", 0.98)
    ?? match(/夜宵|宵夜|半夜吃/u, "late_night", 0.98)
    ?? match(/下午茶|咖啡.*(?:甜|蛋糕|面包)|(?:甜品|蛋糕|面包).*(?:咖啡|茶)|喝杯?咖啡|奶茶/u, "afternoon_tea", 0.94)
    ?? match(/垫一口|随便垫|吃点小吃|不太饿/u, "snack", 0.9);
}

export function resolveMealOccasion(args: {
  context: UserContext;
  raw_text: string;
  current_time: string | Date;
  timezone: string;
}): MealOccasionResolution {
  const prior = mealOccasionPrior(args.current_time, args.timezone);
  const explicit = parseExplicitMealOccasion(args.raw_text);
  const contextOccasion = contextValue(args.context, "meal_occasion");
  const contextTiming = contextValue(args.context, "meal_timing_intent");

  if (contextOccasion) {
    const resolution: MealOccasionResolution = {
      local_time: prior.local_time,
      meal_occasion_prior: prior.primary,
      meal_occasion_candidates: prior.candidates,
      confirmed_meal_occasion: contextOccasion,
      meal_occasion: contextOccasion,
      meal_occasion_confidence: args.context.fields.meal_occasion.confidence,
      meal_occasion_source: args.context.fields.meal_occasion.source === "feedback"
        ? "agent_inferred_after_user_delegation"
        : args.context.fields.meal_occasion.source === "derived"
          || args.context.fields.meal_occasion.source === "system"
        ? "time_prior"
        : explicit?.meal_occasion === contextOccasion
          ? "explicit_user_text"
          : "agent_question",
      meal_timing_intent: contextTiming ?? explicit?.meal_timing_intent ?? "now",
      ambiguity: "none",
      ambiguous: false,
      explicit_evidence: explicit?.evidence ?? null,
    };
    return resolution;
  }

  if (explicit) {
    const resolution: MealOccasionResolution = {
      local_time: prior.local_time,
      meal_occasion_prior: prior.primary,
      meal_occasion_candidates: prior.candidates,
      confirmed_meal_occasion: explicit.meal_occasion,
      meal_occasion: explicit.meal_occasion,
      meal_occasion_confidence: explicit.confidence,
      meal_occasion_source: "explicit_user_text",
      meal_timing_intent: explicit.meal_timing_intent,
      ambiguity: "none",
      ambiguous: false,
      explicit_evidence: explicit.evidence,
    };
    return resolution;
  }

  const ambiguous = prior.candidates.length > 1 && prior.confidence < 0.8;
  const resolution: MealOccasionResolution = {
    local_time: prior.local_time,
    meal_occasion_prior: prior.primary,
    meal_occasion_candidates: prior.candidates,
    confirmed_meal_occasion: ambiguous ? null : prior.primary,
    meal_occasion: ambiguous ? null : prior.primary,
    meal_occasion_confidence: prior.confidence,
    meal_occasion_source: ambiguous ? null : "time_prior",
    meal_timing_intent: "now",
    ambiguity: ambiguous ? "high" : "none",
    ambiguous,
    explicit_evidence: null,
  };
  return resolution;
}

export function mealOccasionNeedsClarification(
  resolution: MealOccasionResolution,
): boolean {
  return resolution.ambiguous
    && resolution.confirmed_meal_occasion === null
    && resolution.meal_occasion_candidates.length > 1;
}
