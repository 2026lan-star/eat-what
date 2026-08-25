export const USER_CONTEXT_VERSION = "2.0" as const;

export const DECISION_INTENTS = ["explore", "directed"] as const;
export type DecisionIntent = typeof DECISION_INTENTS[number];

export const CONTEXT_ENUMS = {
  decision_intent: DECISION_INTENTS,
  meal_occasion: ["breakfast", "brunch", "lunch", "afternoon_tea", "dinner", "late_night", "snack"],
  meal_timing_intent: ["now", "later"],
  party_size: ["solo", "two_people", "group"],
  scene: ["work_meal", "casual", "date", "friends_gathering", "business_meal"],
  mood: ["low", "normal", "happy", "treat_myself"],
  energy: ["exhausted", "normal", "energetic"],
  work_stress: ["high", "normal", "low"],
  hunger: ["snack", "normal", "starving"],
  meal_goal: ["quick", "comfort", "satisfying", "relax", "explore", "occasion"],
  novelty_preference: ["familiar", "balanced", "explore"],
} as const;

export const AVOID_PREFERENCES = ["spicy", "sweet", "greasy", "cold", "raw", "seafood", "alcohol"] as const;
export type AvoidPreference = typeof AVOID_PREFERENCES[number];
export const BUDGET_VALUES = ["lte_30", "30_60", "60_100", "100_200", "gt_200", "lte_100", "lte_200"] as const;
export type BudgetValue = typeof BUDGET_VALUES[number];

export type ContextEnumDimension = keyof typeof CONTEXT_ENUMS;
export type MealOccasion = typeof CONTEXT_ENUMS.meal_occasion[number];
export type MealTimingIntent = typeof CONTEXT_ENUMS.meal_timing_intent[number];
export type PartySize = typeof CONTEXT_ENUMS.party_size[number];
export type Scene = typeof CONTEXT_ENUMS.scene[number];
export type Mood = typeof CONTEXT_ENUMS.mood[number];
export type Energy = typeof CONTEXT_ENUMS.energy[number];
export type WorkStress = typeof CONTEXT_ENUMS.work_stress[number];
export type Hunger = typeof CONTEXT_ENUMS.hunger[number];
export type MealGoal = typeof CONTEXT_ENUMS.meal_goal[number];
export type NoveltyPreference = typeof CONTEXT_ENUMS.novelty_preference[number];
export type ContextDimension =
  | ContextEnumDimension
  | "budget"
  | "distance_tolerance"
  | "cuisine_preference"
  | "dish_preference"
  | "avoid_preferences";
export type ContextSource = "explicit" | "system" | "derived" | "feedback";

export type CuisinePreference = {
  level: "meal_intent" | "cuisine_group" | "specific_category";
  values: string[];
};

export type DishPreference = {
  values: string[];
};

export const CUISINE_VALUE_ENUMS: Record<CuisinePreference["level"], readonly string[]> = {
  meal_intent: ["正餐", "快速解决", "咖啡甜品", "其他餐饮"],
  cuisine_group: ["中式正餐", "异国料理", "快餐轻食", "咖啡饮品", "甜品烘焙", "其他餐饮"],
  specific_category: [
    "中餐综合", "川湘云贵", "火锅", "粤闽菜", "京味北方菜", "海鲜", "素食清真", "地方特色",
    "烧烤", "日料", "韩餐", "西餐", "亚洲料理", "其他异国料理", "快餐简餐", "轻食休闲", "咖啡",
    "茶饮冷饮", "烘焙甜品", "其他餐饮",
  ],
};

export type ContextValueMap = {
  decision_intent: DecisionIntent;
  meal_occasion: MealOccasion;
  meal_timing_intent: MealTimingIntent;
  party_size: PartySize;
  scene: Scene;
  mood: Mood;
  energy: Energy;
  work_stress: WorkStress;
  hunger: Hunger;
  meal_goal: MealGoal;
  budget: BudgetValue;
  distance_tolerance: number;
  cuisine_preference: CuisinePreference;
  dish_preference: DishPreference;
  novelty_preference: NoveltyPreference;
  avoid_preferences: AvoidPreference[];
};

export type ContextField<T> = {
  value: T | null;
  source: ContextSource | null;
  confidence: number;
  updated_at: string | null;
};

export type UserContext = {
  version: typeof USER_CONTEXT_VERSION;
  fields: { [K in ContextDimension]: ContextField<ContextValueMap[K]> };
};

export type ContextPatch<K extends ContextDimension = ContextDimension> = {
  dimension: K;
  value: ContextValueMap[K];
  source: ContextSource;
  confidence: number;
  updated_at: string;
};

const SOURCE_PRIORITY: Record<ContextSource, number> = {
  system: 1,
  derived: 2,
  feedback: 3,
  explicit: 4,
};

function emptyField<T>(): ContextField<T> {
  return { value: null, source: null, confidence: 0, updated_at: null };
}

export function createUserContext(): UserContext {
  return {
    version: USER_CONTEXT_VERSION,
    fields: {
      decision_intent: emptyField(),
      meal_occasion: emptyField(),
      meal_timing_intent: emptyField(),
      party_size: emptyField(),
      scene: emptyField(),
      mood: emptyField(),
      energy: emptyField(),
      work_stress: emptyField(),
      hunger: emptyField(),
      meal_goal: emptyField(),
      budget: emptyField(),
      distance_tolerance: emptyField(),
      cuisine_preference: emptyField(),
      dish_preference: emptyField(),
      novelty_preference: emptyField(),
      avoid_preferences: emptyField(),
    },
  };
}

export function isContextDimension(value: unknown): value is ContextDimension {
  return typeof value === "string" && [
    ...Object.keys(CONTEXT_ENUMS),
    "budget",
    "distance_tolerance",
    "cuisine_preference",
    "dish_preference",
    "avoid_preferences",
  ].includes(value);
}

export function isContextValue<K extends ContextDimension>(dimension: K, value: unknown): value is ContextValueMap[K] {
  if (dimension in CONTEXT_ENUMS) {
    return typeof value === "string"
      && (CONTEXT_ENUMS[dimension as ContextEnumDimension] as readonly string[]).includes(value);
  }
  if (dimension === "budget") return typeof value === "string" && (BUDGET_VALUES as readonly string[]).includes(value);
  if (dimension === "distance_tolerance") return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000;
  if (dimension === "cuisine_preference") {
    if (!value || typeof value !== "object") return false;
    const preference = value as Partial<CuisinePreference>;
    return ["meal_intent", "cuisine_group", "specific_category"].includes(preference.level ?? "")
      && Array.isArray(preference.values)
      && preference.values.length > 0
      && preference.values.length <= 5
      && preference.values.every((item) => typeof item === "string"
        && CUISINE_VALUE_ENUMS[preference.level as CuisinePreference["level"]].includes(item));
  }
  if (dimension === "dish_preference") {
    if (!value || typeof value !== "object") return false;
    const preference = value as Partial<DishPreference>;
    return Array.isArray(preference.values)
      && preference.values.length > 0
      && preference.values.length <= 5
      && new Set(preference.values).size === preference.values.length
      && preference.values.every((item) =>
        typeof item === "string"
        && item.trim() === item
        && item.length >= 1
        && item.length <= 24
        && !/[\u0000-\u001f\u007f]/u.test(item));
  }
  if (dimension === "avoid_preferences") {
    return Array.isArray(value)
      && value.length > 0
      && value.length <= AVOID_PREFERENCES.length
      && new Set(value).size === value.length
      && value.every((item) => (AVOID_PREFERENCES as readonly unknown[]).includes(item));
  }
  return false;
}

export function isContextPatch(value: unknown): value is ContextPatch {
  if (!value || typeof value !== "object") return false;
  const patch = value as Partial<ContextPatch>;
  return isContextDimension(patch.dimension)
    && isContextValue(patch.dimension, patch.value)
    && ["explicit", "system", "derived", "feedback"].includes(patch.source ?? "")
    && typeof patch.confidence === "number"
    && Number.isFinite(patch.confidence)
    && patch.confidence >= 0
    && patch.confidence <= 1
    && typeof patch.updated_at === "string"
    && !Number.isNaN(Date.parse(patch.updated_at));
}

export function applyContextPatch(context: UserContext, patch: ContextPatch): UserContext {
  if (!isContextPatch(patch)) throw new Error("invalid_context_patch");
  const current = (context.fields[patch.dimension] ?? emptyField()) as ContextField<unknown>;
  const currentPriority = current.source ? SOURCE_PRIORITY[current.source] : 0;
  const incomingPriority = SOURCE_PRIORITY[patch.source];
  if (current.value !== null && incomingPriority < currentPriority && patch.confidence <= current.confidence) return context;

  return {
    ...context,
    fields: {
      ...context.fields,
      [patch.dimension]: {
        value: patch.value,
        source: patch.source,
        confidence: patch.confidence,
        updated_at: patch.updated_at,
      },
    },
  };
}

export function contextValue<K extends ContextDimension>(context: UserContext, dimension: K): ContextValueMap[K] | null {
  return context.fields[dimension]?.value ?? null;
}

export function isUserContext(value: unknown): value is UserContext {
  if (!value || typeof value !== "object") return false;
  const context = value as Partial<UserContext>;
  if (context.version !== USER_CONTEXT_VERSION || !context.fields || typeof context.fields !== "object") return false;
  return (Object.keys(createUserContext().fields) as ContextDimension[]).every((dimension) => {
    const field = context.fields?.[dimension] as ContextField<unknown> | undefined;
    if (!field && dimension === "dish_preference") return true;
    return Boolean(field)
      && (field?.value === null || isContextValue(dimension, field?.value))
      && (field?.source === null || ["explicit", "system", "derived", "feedback"].includes(field?.source ?? ""))
      && typeof field?.confidence === "number"
      && field.confidence >= 0
      && field.confidence <= 1
      && (field.updated_at === null || (typeof field.updated_at === "string" && !Number.isNaN(Date.parse(field.updated_at))));
  });
}
