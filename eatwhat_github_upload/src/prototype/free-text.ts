import {
  applyContextPatch,
  isContextDimension,
  isContextPatch,
  isContextValue,
  type CuisinePreference,
  type ContextDimension,
  type ContextPatch,
  type ContextValueMap,
  type DishPreference,
  type UserContext,
} from "./user-context.ts";
import { parseExplicitMealOccasion } from "./meal-occasion.ts";

export type UnderstandingState =
  | "idle"
  | "parsing"
  | "parsed"
  | "uncertain"
  | "error";

export type ParsedContextValue = {
  dimension: ContextDimension;
  value: unknown;
  confidence: number;
};

export type FreeTextParseRequest = {
  text: string;
  current_time: string;
  timezone: string;
  user_context: UserContext;
};

export type IntentSignal = {
  dimension: ContextDimension | "unsupported_preference";
  value: unknown;
  confidence: number;
  evidence: string;
};

export type IntentUnderstanding = {
  hard_constraints: IntentSignal[];
  soft_preferences: IntentSignal[];
  context: IntentSignal[];
  negative_preferences: IntentSignal[];
  unsupported_preferences: IntentSignal[];
  known_dimensions: ContextDimension[];
  dimensions: IntentSignal[];
  chips: string[];
  evidence: string[];
};

export type ParseConflict = {
  dimension: ContextDimension;
  local_value: unknown;
  deepseek_value: unknown;
  resolution: "local_explicit_wins" | "deepseek_retained";
};

export type FreeTextParseResponse = {
  patches: ContextPatch[];
  understanding: IntentUnderstanding;
  policy_source: "deepseek" | "fallback_local";
  reason?: string;
  fallback_reason?: string;
  latency_ms: number;
  raw_text_length: number;
  local_parse: ParsedContextValue[];
  deepseek_parse: ParsedContextValue[];
  merged_parse: ParsedContextValue[];
  parse_conflicts: ParseConflict[];
  deepseek_raw_response: string | null;
  deepseek_normalized: ParsedContextValue[];
  merged_understanding: IntentUnderstanding;
  normalize_warnings: string[];
  parse_error: string | null;
  ui_fallback_used: boolean;
};

export const UNDERSTANDING_FALLBACK_MESSAGE = "刚才没完全听懂，但可以按这句话继续找。";

function textEvidence(text: string, dimension: ContextDimension): string {
  const normalized = text.trim();
  if (dimension === "budget") return normalized.match(/(?:人均|每人|预算)?\s*\d{2,4}\s*(?:元|块)?\s*(?:左右|以内|以下|上下)?/)?.[0] ?? normalized;
  if (dimension === "distance_tolerance") return normalized.match(/(?:\d{1,4}\s*(?:米|m|公里|km)\s*(?:内|以内|左右)?|别太远|近一点|走路能到|步行能到)/iu)?.[0] ?? normalized;
  if (dimension === "cuisine_preference") return normalized.match(/(?:烧烤|烤串|日料|日本料理|寿司|刺身|韩餐|韩国料理|火锅|中餐|西餐|牛排|意面|川菜|湘菜|咖啡|甜品|蛋糕|烘焙|面包|奶茶|茶饮|快餐|汉堡)/u)?.[0] ?? normalized;
  if (dimension === "dish_preference") return normalized;
  return normalized;
}

export function buildIntentUnderstanding(text: string, values: ParsedContextValue[]): IntentUnderstanding {
  const hard: IntentSignal[] = [];
  const soft: IntentSignal[] = [];
  const context: IntentSignal[] = [];
  const negative: IntentSignal[] = [];
  const unsupported: IntentSignal[] = [];
  const normalized = text.toLocaleLowerCase("zh-CN");
  const negativeCuisine = normalized.match(/(?:不想吃|不要|最近不想吃|别来)(?:点|了|再)?\s*(烧烤|日料|日本料理|韩餐|火锅|中餐|西餐|川菜|湘菜|咖啡|甜品|奶茶)/u);

  if (negativeCuisine) {
    negative.push({
      dimension: "cuisine_preference",
      value: negativeCuisine[1],
      confidence: 0.94,
      evidence: negativeCuisine[0],
    });
  }
  if (/不想排队|不要排队|别排队/u.test(normalized)) {
    unsupported.push({
      dimension: "unsupported_preference",
      value: "queue",
      confidence: 0.96,
      evidence: normalized.match(/不想排队|不要排队|别排队/u)?.[0] ?? "排队",
    });
  }

  for (const value of values) {
    if (value.dimension === "cuisine_preference" && negativeCuisine) continue;
    const signal: IntentSignal = {
      dimension: value.dimension,
      value: value.value,
      confidence: value.confidence,
      evidence: textEvidence(text, value.dimension),
    };
    if (value.dimension === "avoid_preferences") {
      negative.push(signal);
    } else if (value.dimension === "budget") {
      (/以内|以下|不能超过|不超过|最多/u.test(normalized) ? hard : soft).push(signal);
    } else if (value.dimension === "distance_tolerance") {
      (/以内|必须|不能超过|不超过|最多/u.test(normalized) ? hard : soft).push(signal);
    } else if (value.dimension === "cuisine_preference") {
      (/有点想|可以试试|倾向/u.test(normalized) ? soft : hard).push(signal);
    } else if (value.dimension === "dish_preference") {
      hard.push(signal);
    } else {
      context.push(signal);
    }
  }

  const dimensions = [...hard, ...soft, ...context, ...negative, ...unsupported];
  const knownDimensions = dimensions
    .flatMap((signal) => signal.dimension === "unsupported_preference" ? [] : [signal.dimension]);
  const evidence = [...new Set(dimensions.map((signal) => signal.evidence).filter(Boolean))];
  return {
    hard_constraints: hard,
    soft_preferences: soft,
    context,
    negative_preferences: negative,
    unsupported_preferences: unsupported,
    known_dimensions: [...new Set(knownDimensions)],
    dimensions,
    chips: evidence,
    evidence,
  };
}

type UnderstandingNormalizationOptions = {
  text: string;
  current_time: string;
  parse_error?: string | null;
  ui_fallback_used?: boolean;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isIntentSignal(value: unknown): value is IntentSignal {
  if (!value || typeof value !== "object") return false;
  const signal = value as Partial<IntentSignal>;
  const validDimension = signal.dimension === "unsupported_preference"
    || isContextDimension(signal.dimension);
  const validValue = signal.dimension === "unsupported_preference"
    ? typeof signal.value === "string" && signal.value.trim().length > 0
    : signal.dimension === "cuisine_preference" && typeof signal.value === "string"
      ? signal.value.trim().length > 0
    : isContextDimension(signal.dimension)
      && isContextValue(signal.dimension, signal.value);
  return validDimension
    && validValue
    && typeof signal.confidence === "number"
    && Number.isFinite(signal.confidence)
    && signal.confidence >= 0
    && signal.confidence <= 1
    && typeof signal.evidence === "string";
}

function stableSignal(signal: IntentSignal): string {
  return `${signal.dimension}:${JSON.stringify(signal.value)}:${signal.evidence}`;
}

function normalizeSignals(
  value: unknown,
  fallback: IntentSignal[],
  field: string,
  warnings: string[],
): IntentSignal[] {
  const parsed = Array.isArray(value) && value.every(isIntentSignal)
    ? value
    : [];
  if (!Array.isArray(value)) warnings.push(`${field}_missing_or_not_array`);
  else if (!value.every(isIntentSignal)) warnings.push(`${field}_contains_invalid_signal`);
  return [...fallback, ...parsed].filter((signal, index, all) =>
    all.findIndex((candidate) => stableSignal(candidate) === stableSignal(signal)) === index);
}

export function normalizeUnderstandingResult(
  value: unknown,
  options: UnderstandingNormalizationOptions,
): FreeTextParseResponse {
  const raw = record(value);
  const warnings = Array.isArray(raw.normalize_warnings)
    ? raw.normalize_warnings.filter((item): item is string => typeof item === "string")
    : [];
  const localFallback = parseContextLocally(options.text);
  const responsePatches = Array.isArray(raw.patches)
    ? raw.patches.filter(isContextPatch).map((patch) => ({
      dimension: patch.dimension,
      value: patch.value,
      confidence: patch.confidence,
    }))
    : [];
  if (!Array.isArray(raw.patches)) warnings.push("patches_missing_or_not_array");
  else if (responsePatches.length !== raw.patches.length) warnings.push("patches_contains_invalid_patch");

  const localParsed = validateParsedContextValues(raw.local_parse);
  const deepseekParsed = validateParsedContextValues(raw.deepseek_parse);
  const mergedParsed = validateParsedContextValues(raw.merged_parse);
  if (!localParsed) warnings.push("local_parse_missing_or_invalid");
  if (!deepseekParsed) warnings.push("deepseek_parse_missing_or_invalid");
  if (!mergedParsed) warnings.push("merged_parse_missing_or_invalid");
  if (!Array.isArray(raw.parse_conflicts)) warnings.push("parse_conflicts_missing_or_not_array");

  const local = mergeParsedContextValues({
    local: localFallback,
    deepseek: localParsed ?? [],
  }).values;
  const deepseek = deepseekParsed ?? responsePatches;
  const merged = mergeParsedContextValues({
    local,
    deepseek: mergedParsed ?? deepseek,
  });
  const fallbackUnderstanding = buildIntentUnderstanding(options.text, merged.values);
  const rawUnderstanding = record(raw.understanding);
  const hard = normalizeSignals(
    rawUnderstanding.hard_constraints,
    fallbackUnderstanding.hard_constraints,
    "hard_constraints",
    warnings,
  );
  const soft = normalizeSignals(
    rawUnderstanding.soft_preferences,
    fallbackUnderstanding.soft_preferences,
    "soft_preferences",
    warnings,
  );
  const context = normalizeSignals(
    rawUnderstanding.context,
    fallbackUnderstanding.context,
    "context",
    warnings,
  );
  const negative = normalizeSignals(
    rawUnderstanding.negative_preferences,
    fallbackUnderstanding.negative_preferences,
    "negative_preferences",
    warnings,
  );
  const unsupported = normalizeSignals(
    rawUnderstanding.unsupported_preferences,
    fallbackUnderstanding.unsupported_preferences,
    "unsupported_preferences",
    warnings,
  );
  const dimensions = [...hard, ...soft, ...context, ...negative, ...unsupported];
  const knownDimensions = dimensions.flatMap((signal) =>
    signal.dimension === "unsupported_preference" ? [] : [signal.dimension]);
  const evidence = [...new Set(dimensions.map((signal) => signal.evidence).filter(Boolean))];
  const understanding: IntentUnderstanding = {
    hard_constraints: hard,
    soft_preferences: soft,
    context,
    negative_preferences: negative,
    unsupported_preferences: unsupported,
    known_dimensions: [...new Set(knownDimensions)],
    dimensions,
    chips: evidence,
    evidence,
  };
  const conflicts = Array.isArray(raw.parse_conflicts)
    ? raw.parse_conflicts.filter((item): item is ParseConflict => {
      if (!item || typeof item !== "object") return false;
      const conflict = item as Partial<ParseConflict>;
      return isContextDimension(conflict.dimension)
        && ["local_explicit_wins", "deepseek_retained"].includes(conflict.resolution ?? "");
    })
    : [];

  return {
    patches: parsedValuesToPatches(merged.values, options.current_time),
    understanding,
    policy_source: raw.policy_source === "deepseek" ? "deepseek" : "fallback_local",
    reason: typeof raw.reason === "string" ? raw.reason.slice(0, 160) : undefined,
    fallback_reason: typeof raw.fallback_reason === "string"
      ? raw.fallback_reason.slice(0, 160)
      : undefined,
    latency_ms: typeof raw.latency_ms === "number" && Number.isFinite(raw.latency_ms)
      ? Math.max(0, raw.latency_ms)
      : 0,
    raw_text_length: options.text.length,
    local_parse: local,
    deepseek_parse: deepseek,
    merged_parse: merged.values,
    parse_conflicts: conflicts.length ? conflicts : merged.conflicts,
    deepseek_raw_response: typeof raw.deepseek_raw_response === "string"
      ? raw.deepseek_raw_response
      : null,
    deepseek_normalized: validateParsedContextValues(raw.deepseek_normalized) ?? deepseek,
    merged_understanding: understanding,
    normalize_warnings: [...new Set(warnings)],
    parse_error: typeof raw.parse_error === "string"
      ? raw.parse_error
      : options.parse_error ?? null,
    ui_fallback_used: raw.ui_fallback_used === true || options.ui_fallback_used === true,
  };
}

export function isParsedContextValue(value: unknown): value is ParsedContextValue {
  if (!value || typeof value !== "object") return false;
  const parsed = value as Partial<ParsedContextValue>;
  return isContextDimension(parsed.dimension)
    && parsed.dimension !== "decision_intent"
    && isContextValue(parsed.dimension, parsed.value)
    && typeof parsed.confidence === "number"
    && Number.isFinite(parsed.confidence)
    && parsed.confidence >= 0.3
    && parsed.confidence <= 1;
}

export function validateParsedContextValues(value: unknown): ParsedContextValue[] | null {
  if (!Array.isArray(value) || value.length > 10 || !value.every(isParsedContextValue)) return null;
  const dimensions = value.map((patch) => patch.dimension);
  return new Set(dimensions).size === dimensions.length ? value : null;
}

export function parsedValuesToPatches(values: ParsedContextValue[], updatedAt: string): ContextPatch[] {
  return values.map((patch) => ({
    dimension: patch.dimension,
    value: patch.value as ContextValueMap[typeof patch.dimension],
    source: "explicit",
    confidence: patch.confidence,
    updated_at: updatedAt,
  })) as ContextPatch[];
}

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

export function mergeParsedContextValues(args: {
  local: ParsedContextValue[];
  deepseek: ParsedContextValue[];
}): { values: ParsedContextValue[]; conflicts: ParseConflict[] } {
  const merged = [...args.deepseek];
  const conflicts: ParseConflict[] = [];
  for (const localValue of args.local) {
    if (localValue.confidence < 0.8) continue;
    const index = merged.findIndex((item) => item.dimension === localValue.dimension);
    if (index < 0) {
      merged.push(localValue);
      continue;
    }
    const deepseekValue = merged[index];
    if (stableValue(localValue.value) === stableValue(deepseekValue.value)) {
      if (localValue.confidence > deepseekValue.confidence) merged[index] = localValue;
      continue;
    }
    const localWins = localValue.confidence >= 0.85;
    conflicts.push({
      dimension: localValue.dimension,
      local_value: localValue.value,
      deepseek_value: deepseekValue.value,
      resolution: localWins ? "local_explicit_wins" : "deepseek_retained",
    });
    if (localWins) merged[index] = localValue;
  }
  return { values: merged, conflicts };
}

export function applyContextPatches(context: UserContext, patches: ContextPatch[]): UserContext {
  return patches.reduce((current, patch) => applyContextPatch(current, patch), context);
}

export async function requestFreeTextParse(
  input: FreeTextParseRequest,
  signal?: AbortSignal,
): Promise<FreeTextParseResponse> {
  let response: Response;
  try {
    response = await fetch("/api/parse-context", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
  } catch (caught) {
    if (signal?.aborted) throw caught;
    throw new Error(UNDERSTANDING_FALLBACK_MESSAGE, { cause: caught });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (!response.ok) throw new Error(UNDERSTANDING_FALLBACK_MESSAGE);
    return normalizeUnderstandingResult({}, {
      text: input.text,
      current_time: input.current_time,
      parse_error: "response_invalid_json",
      ui_fallback_used: true,
    });
  }
  if (!response.ok) throw new Error(UNDERSTANDING_FALLBACK_MESSAGE);
  return normalizeUnderstandingResult(body, {
    text: input.text,
    current_time: input.current_time,
  });
}

function patch<K extends ContextDimension>(dimension: K, value: ContextValueMap[K], confidence = 0.78): ParsedContextValue {
  return { dimension, value, confidence };
}

export function parseDishPreferenceLocally(text: string): DishPreference | null {
  // Strip a leading time phrase and an optional party/companion phrase before the
  // meal verb, so "一个人吃火锅" reduces to "火锅" (a cuisine, not a literal dish)
  // instead of capturing the whole sentence as a dish hard-constraint that would
  // match no restaurant and dead-end into a "无解" page.
  const candidate = text.trim().toLocaleLowerCase("zh-CN")
    .replace(/^(?:今天|今晚|现在|中午|晚上|下午|早上)?\s*(?:一个人|两个人|俩人|仨人|一群人|几个人|独自|自己|单人|我们|咱们|跟(?:朋友|同事|家人|对象|闺蜜)|和(?:朋友|同事|家人|对象|闺蜜)|带(?:娃|孩子|老人|家人))?\s*(?:就)?\s*(?:想要?|要)?\s*(?:吃|来)(?:个|点|份)?\s*/u, "")
    .trim();
  if (!/^[\p{Script=Han}·]{2,16}$/u.test(candidate)) return null;
  if (/随便|都行|都可以|不知道|有意思|好吃|什么|饭|一顿/u.test(candidate)) return null;
  if (/^(?:火锅|烧烤|烤串|日料|日本料理|韩餐|韩国料理|中餐|西餐|川菜|湘菜|咖啡|甜品|蛋糕|烘焙|面包|奶茶|茶饮|快餐)$/u.test(candidate)) return null;
  return { values: [candidate] };
}

export function parseContextLocally(text: string): ParsedContextValue[] {
  const normalized = text.trim().toLocaleLowerCase("zh-CN");
  const patches: ParsedContextValue[] = [];
  const set = <K extends ContextDimension>(dimension: K, value: ContextValueMap[K], confidence?: number) => {
    if (!patches.some((item) => item.dimension === dimension)) patches.push(patch(dimension, value, confidence));
  };

  if (/累死|累麻|累坏|没力气|精疲力尽|太累/.test(normalized)) set("energy", "exhausted", 0.92);
  else if (/精力充沛|有精神|状态很好/.test(normalized)) set("energy", "energetic", 0.82);
  if (/加班|压力大|忙疯|工作太累|高压/.test(normalized)) set("work_stress", "high", 0.90);
  else if (/没压力|很轻松|今天不忙/.test(normalized)) set("work_stress", "low", 0.82);

  if (/约会|对象|男朋友|女朋友/.test(normalized)) set("scene", "date", 0.94);
  else if (/商务|客户|工作应酬|请客户/.test(normalized)) set("scene", "business_meal", 0.90);
  else if (/朋友|聚餐|同学|大家一起/.test(normalized)) set("scene", "friends_gathering", 0.88);
  else if (/工作餐|午休|上班吃/.test(normalized)) set("scene", "work_meal", 0.86);

  if (/一个人|独自|自己(?:随便)?吃|单人/.test(normalized)) set("party_size", "solo", 0.94);
  else if (/两个人|俩人|二人|2个人/.test(normalized)) set("party_size", "two_people", 0.94);
  else if (/一群|多人|大家|团队|聚餐/.test(normalized)) set("party_size", "group", 0.86);

  if (/饿死|饿坏|非常饿|特别饿|狠狠干|大吃一顿/.test(normalized)) set("hunger", "starving", 0.90);
  else if (/不太饿|垫一口|小吃|随便垫/.test(normalized)) set("hunger", "snack", 0.82);

  if (/赶时间|快点|快速解决|马上吃/.test(normalized)) set("meal_goal", "quick", 0.88);
  else if (/仪式感|精致|庆祝|纪念日/.test(normalized)) set("meal_goal", "occasion", 0.90);
  else if (/犒劳|吃点好的|奖励自己/.test(normalized)) {
    set("mood", "treat_myself", 0.88);
    set("meal_goal", "occasion", 0.76);
  } else if (/舒服|安慰|暖和|治愈|热乎|热的/.test(normalized)) set("meal_goal", "comfort", 0.84);
  else if (/聊天|放松|坐一会/.test(normalized)) set("meal_goal", "relax", 0.82);
  else if (/尝鲜|新店|没吃过|新口味/.test(normalized)) {
    set("meal_goal", "explore", 0.86);
    set("novelty_preference", "explore", 0.84);
  } else if (/吃饱|顶饱|扎实/.test(normalized)) set("meal_goal", "satisfying", 0.84);

  const explicitDistance = normalized.match(/(\d{2,4})\s*(?:米|m)\s*(?:内|以内|左右)?/);
  if (explicitDistance) set("distance_tolerance", Math.min(5000, Number(explicitDistance[1])), 0.94);
  else if (/走路能到|步行能到/.test(normalized)) set("distance_tolerance", 1000, 0.76);
  else if (/别太远|近一点|就在附近/.test(normalized)) set("distance_tolerance", 800, 0.76);
  else if (/不介意走|远点也行/.test(normalized)) set("distance_tolerance", 3000, 0.72);

  const budgetRange = normalized.match(
    /(?:人均|每人|预算)?\s*(\d{2,4})\s*(?:-|—|~|～|至|到)\s*(\d{2,4})\s*(?:元|块)?/,
  );
  const budget = normalized.match(/(?:人均|每人|预算)?\s*(\d{2,4})\s*(?:元|块)?\s*(?:左右|以内|以下|上下)?/);
  if (budgetRange) {
    const upper = Math.max(Number(budgetRange[1]), Number(budgetRange[2]));
    const bucket = upper <= 30 ? "lte_30" : upper <= 60 ? "30_60" : upper <= 100 ? "60_100" : upper <= 200 ? "100_200" : "gt_200";
    set("budget", bucket, 0.94);
  } else if (budget) {
    const amount = Number(budget[1]);
    const bucket = amount <= 30 ? "lte_30" : amount <= 60 ? "30_60" : amount <= 100 ? "60_100" : amount <= 200 ? "100_200" : "gt_200";
    set("budget", bucket, 0.90);
  } else if (/一百多|100多/.test(normalized)) set("budget", "100_200", 0.88);

  const explicitOccasion = parseExplicitMealOccasion(normalized);
  if (explicitOccasion) {
    set("meal_occasion", explicitOccasion.meal_occasion, explicitOccasion.confidence);
    set("meal_timing_intent", explicitOccasion.meal_timing_intent, explicitOccasion.confidence);
  }

  const dishPreference = parseDishPreferenceLocally(normalized);
  if (dishPreference) set("dish_preference", dishPreference, 0.90);

  const cuisines: Array<[RegExp, CuisinePreference]> = [
    [/烧烤|烤串|羊肉串/, { level: "specific_category", values: ["烧烤"] }],
    [/日料|日本料理|寿司|刺身/, { level: "specific_category", values: ["日料"] }],
    [/韩餐|韩国料理/, { level: "specific_category", values: ["韩餐"] }],
    [/火锅/, { level: "specific_category", values: ["火锅"] }],
    [/中餐|中国菜|家常菜/, { level: "cuisine_group", values: ["中式正餐"] }],
    [/西餐|牛排|意面/, { level: "specific_category", values: ["西餐"] }],
    [/川菜|湘菜/, { level: "specific_category", values: ["川湘云贵"] }],
    [/咖啡/, { level: "specific_category", values: ["咖啡"] }],
    [/甜品|蛋糕|烘焙|面包/, { level: "specific_category", values: ["烘焙甜品"] }],
    [/奶茶|茶饮/, { level: "specific_category", values: ["茶饮冷饮"] }],
    [/快餐|汉堡/, { level: "specific_category", values: ["快餐简餐"] }],
  ];
  const negativeCuisine = /(?:不想吃|不要|最近不想吃|别来)(?:点|了|再)?\s*(?:烧烤|日料|日本料理|寿司|刺身|韩餐|韩国料理|火锅|中餐|西餐|牛排|意面|川菜|湘菜|咖啡|甜品|蛋糕|烘焙|面包|奶茶|茶饮|快餐|汉堡)/.test(normalized);
  const cuisine = negativeCuisine || dishPreference
    ? undefined
    : cuisines.find(([pattern]) => pattern.test(normalized));
  if (cuisine) set("cuisine_preference", cuisine[1], 0.94);

  const avoids = [
    [/不(?:要|想吃)?辣|不能吃辣|忌辣/, "spicy"],
    [/不(?:要|想吃)?甜|忌甜/, "sweet"],
    [/不(?:要|想吃)?油|清淡点/, "greasy"],
    [/不(?:要|想吃)?凉|不吃冷的/, "cold"],
    [/不吃生|不要刺身/, "raw"],
    [/不吃海鲜|海鲜过敏/, "seafood"],
    [/不喝酒|不要酒吧/, "alcohol"],
  ].flatMap(([pattern, value]) => (pattern as RegExp).test(normalized) ? [value as ContextValueMap["avoid_preferences"][number]] : []);
  if (avoids.length) set("avoid_preferences", [...new Set(avoids)], 0.92);

  return patches;
}
