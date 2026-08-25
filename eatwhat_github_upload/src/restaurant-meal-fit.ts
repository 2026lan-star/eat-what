import type { V1Restaurant } from "./interaction-policy-v1.ts";
import type { CuisinePreference, UserContext } from "./prototype/user-context.ts";
import { contextValue } from "./prototype/user-context.ts";
import { resolveMealOccasion } from "./prototype/meal-occasion.ts";

export const MEAL_TYPES = [
  "main_meal",
  "light_meal",
  "bakery",
  "dessert",
  "coffee",
  "beverage",
  "snack",
  "unknown",
] as const;

export type MealType = typeof MEAL_TYPES[number];

// Item-side occasion fit: "how well does THIS restaurant serve each daypart?".
// This is the field that was missing and let a 早点/粥铺 (main_meal, but breakfast-
// oriented) win a dinner Top1. All 0..1, derived deterministically from real POI
// name/category/tags so it also covers live AMAP POIs (not just the cached pool).
export type OccasionFit = {
  breakfast: number;
  brunch: number;
  lunch: number;
  afternoon_tea: number;
  dinner: number;
  late_night: number;
};

// Item-side meal-goal fit ("适合随便吃 / 正经吃一顿 / 吃点好的 …").
export type GoalFit = {
  quick: number;
  casual: number;
  satisfying: number;
  indulgent: number;
  novelty: number;
  ritual: number;
};

// Item-side party fit ("适合一个人 / 两个人 / 约会 / 小聚 / 多人").
export type PartyFit = {
  solo: number;
  two_people: number;
  date: number;
  small_group: number;
  large_group: number;
};

// Item-side scene fit ("工作餐 / 随便 / 约会 / 朋友 / 商务").
export type SceneFit = {
  work_meal: number;
  casual: number;
  date: number;
  friends: number;
  business: number;
};

export type MealFitProfile = {
  meal_type: MealType;
  main_meal_confidence: number;
  confidence: number;
  evidence: string[];
  // --- item-side semantic fit (v6.9) ---
  occasion_fit: OccasionFit;
  goal_fit: GoalFit;
  party_fit: PartyFit;
  scene_fit: SceneFit;
  semantic_tags: string[];
  // Confidence in the item-side fit specifically (0 when we have no strong signal).
  fit_confidence: number;
};

export type MealFitMode =
  | "any_meal"
  | "breakfast"
  | "ordinary_meal"
  | "light_meal"
  | "coffee_dessert"
  | "late_night";

type MealFitRestaurant = V1Restaurant & {
  category_l2: string;
  category_l3: string;
  source_type: string;
  tags: string[];
  meal_fit?: MealFitProfile;
};

const MAIN_MEAL_CATEGORIES = /中餐|川湘|火锅|粤闽|京味|海鲜|地方特色|日料|韩餐|西餐|亚洲料理|快餐简餐|素食清真/;
const LIGHT_MEAL_EVIDENCE = /轻食|沙拉|brunch|早午餐|简餐/iu;
const BAKERY_EVIDENCE = /面包|烘焙|糕点|饼屋|bakery|boulangerie/iu;
const DESSERT_EVIDENCE = /甜品|蛋糕|冰淇淋|糖水|甜点|dessert/iu;
const COFFEE_EVIDENCE = /咖啡|coffee|cafe|café/iu;
const BEVERAGE_EVIDENCE = /奶茶|茶饮|冷饮|果汁|饮品/iu;
const SNACK_EVIDENCE = /小吃|零食|熟食|卤味|炸串/iu;
const COMPOSITE_MEAL_EVIDENCE = /餐厅|酒馆|bistro|restaurant|牛排|意面|披萨|汉堡|正餐/iu;

export function classifyMealFit(restaurant: MealFitRestaurant): MealFitProfile {
  const evidenceText = [
    restaurant.name,
    restaurant.specific_category,
    restaurant.category_l2,
    restaurant.category_l3,
    restaurant.source_type,
    ...restaurant.tags,
  ].join("|");
  const base = classifyMealType(restaurant, evidenceText);
  const fit = computeItemFit(restaurant, evidenceText, base);
  return { ...base, ...fit };
}

type MealTypeResult = Pick<MealFitProfile, "meal_type" | "main_meal_confidence" | "confidence" | "evidence">;

function classifyMealType(restaurant: MealFitRestaurant, evidenceText: string): MealTypeResult {
  const evidence: string[] = [];

  if (MAIN_MEAL_CATEGORIES.test(restaurant.specific_category)) {
    evidence.push(`category:${restaurant.specific_category}`);
    return { meal_type: "main_meal", main_meal_confidence: 0.9, confidence: 0.9, evidence };
  }
  if (LIGHT_MEAL_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_tag:light_meal");
    return { meal_type: "light_meal", main_meal_confidence: 0.45, confidence: 0.82, evidence };
  }
  const compositeMeal = COMPOSITE_MEAL_EVIDENCE.test(evidenceText);
  if (COFFEE_EVIDENCE.test(evidenceText) && compositeMeal) {
    evidence.push("coffee_with_meal_evidence");
    return { meal_type: "light_meal", main_meal_confidence: 0.58, confidence: 0.7, evidence };
  }
  if (BAKERY_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_name:bakery");
    return { meal_type: "bakery", main_meal_confidence: compositeMeal ? 0.45 : 0.08, confidence: compositeMeal ? 0.62 : 0.9, evidence };
  }
  if (DESSERT_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_name:dessert");
    return { meal_type: "dessert", main_meal_confidence: 0.08, confidence: 0.9, evidence };
  }
  if (COFFEE_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_name:coffee");
    return { meal_type: "coffee", main_meal_confidence: 0.12, confidence: 0.88, evidence };
  }
  if (BEVERAGE_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_name:beverage");
    return { meal_type: "beverage", main_meal_confidence: 0.04, confidence: 0.92, evidence };
  }
  if (SNACK_EVIDENCE.test(evidenceText)) {
    evidence.push("taxonomy_or_name:snack");
    return { meal_type: "snack", main_meal_confidence: 0.25, confidence: 0.72, evidence };
  }
  if (restaurant.meal_intent === "正餐") {
    evidence.push("meal_intent:正餐");
    return { meal_type: "main_meal", main_meal_confidence: 0.7, confidence: 0.7, evidence };
  }
  return { meal_type: "unknown", main_meal_confidence: 0, confidence: 0, evidence: [] };
}

// --- Item-side semantic fit evidence patterns (v6.9) -----------------------
// Every pattern is matched against real POI name/category/tags — never invented.
const BREAKFAST_EVIDENCE = /早点|早餐|早饭|包子|豆浆|油条|粥|肠粉|馄饨|生煎|煎饼|烧饼|胡辣汤/iu;
const HOTPOT_BBQ_EVIDENCE = /火锅|烤肉|烧烤|串串|铁板|炙子|涮/iu;
const QUICK_EVIDENCE = /快餐|简餐|拉面|面馆|米线|盖饭|沙县|黄焖|麻辣烫|便当|饭团|汉堡|三明治/iu;
const REFINED_EVIDENCE = /私房|会所|料理|怀石|omakase|牛排|法餐|意餐|西餐厅|融合菜|主厨|fine\s*dining/iu;
const GROUP_EVIDENCE = /火锅|烤肉|烧烤|川菜|湘菜|粤菜|东北菜|海鲜|大排档|农家|饭庄|酒楼|烤鱼/iu;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Deterministic item-side semantic fit. Answers "what daypart / goal / party /
 * scene does THIS restaurant actually suit" from real POI evidence. This is the
 * field whose absence let a 早点/粥铺 (a main_meal, but a breakfast店) win a dinner
 * Top1. Pure and cheap — runs on every POI (including live ones), no LLM, no
 * keyword blocklist ("早点" isn't banned; it just scores low on dinner/ritual).
 */
function computeItemFit(
  restaurant: MealFitRestaurant,
  evidenceText: string,
  base: MealTypeResult,
): Pick<MealFitProfile, "occasion_fit" | "goal_fit" | "party_fit" | "scene_fit" | "semantic_tags" | "fit_confidence"> {
  const tags: string[] = [];
  const type = base.meal_type;
  const isBreakfast = BREAKFAST_EVIDENCE.test(evidenceText);
  const isHotpotBbq = HOTPOT_BBQ_EVIDENCE.test(evidenceText);
  const isQuick = QUICK_EVIDENCE.test(evidenceText);
  const isRefined = REFINED_EVIDENCE.test(evidenceText);
  const isGroup = GROUP_EVIDENCE.test(evidenceText);
  const cost = restaurant.cost;
  const rating = restaurant.rating;

  // --- occasion_fit: the load-bearing dimension for the bad case -------------
  // Start from meal_type baselines, then let name evidence sharpen the daypart.
  let occasion: OccasionFit;
  if (isBreakfast) {
    // 早点/粥铺: strong breakfast, weak dinner/late-night regardless of being a "main meal".
    occasion = { breakfast: 0.95, brunch: 0.7, lunch: 0.55, afternoon_tea: 0.2, dinner: 0.2, late_night: 0.1 };
    tags.push("breakfast_oriented");
  } else if (type === "main_meal") {
    occasion = { breakfast: 0.25, brunch: 0.45, lunch: 0.85, afternoon_tea: 0.2, dinner: 0.9, late_night: isHotpotBbq ? 0.75 : 0.4 };
  } else if (type === "light_meal") {
    occasion = { breakfast: 0.5, brunch: 0.7, lunch: 0.75, afternoon_tea: 0.5, dinner: 0.6, late_night: 0.35 };
  } else if (type === "bakery") {
    occasion = { breakfast: 0.8, brunch: 0.75, lunch: 0.35, afternoon_tea: 0.8, dinner: 0.12, late_night: 0.08 };
  } else if (type === "dessert") {
    occasion = { breakfast: 0.2, brunch: 0.4, lunch: 0.2, afternoon_tea: 0.95, dinner: 0.12, late_night: 0.3 };
  } else if (type === "coffee") {
    occasion = { breakfast: 0.55, brunch: 0.7, lunch: 0.35, afternoon_tea: 0.95, dinner: 0.12, late_night: 0.15 };
  } else if (type === "beverage") {
    occasion = { breakfast: 0.25, brunch: 0.4, lunch: 0.25, afternoon_tea: 0.9, dinner: 0.1, late_night: 0.4 };
  } else if (type === "snack") {
    occasion = { breakfast: 0.45, brunch: 0.5, lunch: 0.5, afternoon_tea: 0.6, dinner: 0.45, late_night: 0.8 };
  } else {
    // unknown: neutral, low confidence — never a strong signal in any direction.
    occasion = { breakfast: 0.5, brunch: 0.5, lunch: 0.5, afternoon_tea: 0.5, dinner: 0.5, late_night: 0.5 };
  }
  if (isHotpotBbq) { occasion.dinner = Math.max(occasion.dinner, 0.92); occasion.late_night = Math.max(occasion.late_night, 0.8); tags.push("dinner_social"); }

  // --- goal_fit --------------------------------------------------------------
  const goal: GoalFit = {
    quick: clamp01((isQuick ? 0.85 : 0) + (type === "snack" ? 0.5 : 0) + (type === "light_meal" ? 0.4 : 0) + (isBreakfast ? 0.6 : 0)),
    casual: type === "main_meal" || type === "light_meal" || isQuick ? 0.7 : 0.45,
    satisfying: clamp01((type === "main_meal" ? 0.75 : 0.15) + (isHotpotBbq ? 0.2 : 0) - (isBreakfast ? 0.5 : 0)),
    indulgent: clamp01((isRefined ? 0.7 : 0) + (isHotpotBbq ? 0.3 : 0) + (cost !== null && cost >= 150 ? 0.3 : 0)),
    novelty: isRefined ? 0.5 : 0.3,
    ritual: clamp01((isRefined ? 0.7 : 0) + (isGroup ? 0.3 : 0) + (cost !== null && cost >= 150 ? 0.3 : 0) + (rating !== null && rating >= 4.6 ? 0.15 : 0) - (isBreakfast || isQuick ? 0.6 : 0)),
  };
  if (isQuick) tags.push("quick_solo");
  if (isRefined) tags.push("refined");

  // --- party_fit -------------------------------------------------------------
  const party: PartyFit = {
    solo: clamp01((isQuick ? 0.85 : 0) + (isBreakfast ? 0.8 : 0) + (type === "snack" || type === "light_meal" ? 0.5 : 0.35) - (isGroup ? 0.25 : 0)),
    two_people: 0.6,
    date: clamp01((isRefined ? 0.7 : 0) + (rating !== null && rating >= 4.6 ? 0.2 : 0) + (cost !== null && cost >= 120 ? 0.2 : 0) - (isQuick || isBreakfast ? 0.5 : 0)),
    small_group: clamp01((isGroup ? 0.85 : 0.4) - (isQuick || isBreakfast ? 0.3 : 0)),
    large_group: clamp01((isGroup ? 0.8 : 0.3) - (isQuick || isBreakfast || type === "snack" ? 0.4 : 0)),
  };
  if (isGroup) tags.push("group_friendly");

  // --- scene_fit -------------------------------------------------------------
  const scene: SceneFit = {
    work_meal: clamp01((isQuick ? 0.7 : 0) + (type === "main_meal" ? 0.4 : 0.2)),
    casual: 0.7,
    date: party.date,
    friends: clamp01((isGroup || isHotpotBbq ? 0.8 : 0.4)),
    business: clamp01((isRefined ? 0.6 : 0) + (cost !== null && cost >= 150 ? 0.35 : 0) + (rating !== null && rating >= 4.6 ? 0.15 : 0)),
  };

  // fit_confidence: how much specific evidence we actually had. A named 早点/火锅/
  // 甜品 gives high confidence; a bare "unknown" gives near-zero (→ graceful fallback).
  const strongSignals = [isBreakfast, isHotpotBbq, isQuick, isRefined].filter(Boolean).length;
  const typeConfidence = type === "unknown" ? 0 : base.confidence;
  const fit_confidence = clamp01(0.35 * typeConfidence + 0.2 * strongSignals + (type === "unknown" ? 0 : 0.25));

  return {
    occasion_fit: occasion,
    goal_fit: goal,
    party_fit: party,
    scene_fit: scene,
    semantic_tags: [...new Set(tags)],
    fit_confidence: Number(fit_confidence.toFixed(3)),
  };
}

function cuisineRequestsCoffeeOrLight(preference: CuisinePreference | null): boolean {
  if (!preference) return false;
  return preference.values.some((value) => /咖啡|甜品|烘焙|茶饮|冷饮|轻食/.test(value));
}

export function mealFitMode(
  context: UserContext,
  rawText: string,
  currentTime = new Date(),
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): MealFitMode {
  const resolution = resolveMealOccasion({
    context,
    raw_text: rawText,
    current_time: currentTime,
    timezone,
  });
  if (
    contextValue(context, "dish_preference") !== null
    && resolution.meal_occasion_source === "time_prior"
  ) return "any_meal";
  if (resolution.confirmed_meal_occasion === "breakfast" || resolution.confirmed_meal_occasion === "brunch") return "breakfast";
  if (resolution.confirmed_meal_occasion === "lunch" || resolution.confirmed_meal_occasion === "dinner") return "ordinary_meal";
  if (resolution.confirmed_meal_occasion === "afternoon_tea") return "coffee_dessert";
  if (resolution.confirmed_meal_occasion === "late_night") return "late_night";
  if (resolution.confirmed_meal_occasion === "snack"
    || contextValue(context, "hunger") === "snack") return "light_meal";
  if (cuisineRequestsCoffeeOrLight(contextValue(context, "cuisine_preference"))) return "coffee_dessert";
  return "any_meal";
}

export function mealFitAdjustment(profile: MealFitProfile | undefined, mode: MealFitMode): number {
  if (!profile || profile.meal_type === "unknown") return 0;
  if (mode === "any_meal") return 0;
  if (mode === "breakfast") {
    if (["bakery", "coffee", "light_meal", "snack"].includes(profile.meal_type)) return 0.1 * profile.confidence;
    if (profile.meal_type === "main_meal") return -0.08;
    return 0;
  }
  if (mode === "coffee_dessert") {
    if (["coffee", "dessert", "bakery", "beverage"].includes(profile.meal_type)) return 0.14 * profile.confidence;
    if (profile.meal_type === "main_meal") return -0.04;
    return 0.04;
  }
  if (mode === "light_meal") {
    if (["light_meal", "bakery", "coffee", "snack"].includes(profile.meal_type)) return 0.09 * profile.confidence;
    return 0;
  }
  if (mode === "late_night") {
    if (["main_meal", "light_meal", "snack"].includes(profile.meal_type)) return 0.08 * profile.confidence;
    if (["bakery", "dessert", "coffee", "beverage"].includes(profile.meal_type)) return -0.18 * profile.confidence;
    return 0;
  }
  if (profile.meal_type === "main_meal") return 0.08 * profile.main_meal_confidence;
  if (profile.meal_type === "light_meal") return -0.02;
  if (["bakery", "dessert", "coffee", "beverage"].includes(profile.meal_type)) return -0.22 * profile.confidence;
  return -0.04;
}

export function enforceMealFitTop(
  restaurantIds: string[],
  restaurants: ReadonlyMap<string, MealFitRestaurant>,
  mode: MealFitMode,
  guardedCount = 3,
): { ids: string[]; displaced: string[] } {
  if (mode !== "ordinary_meal") return { ids: restaurantIds, displaced: [] };
  const main = restaurantIds.filter((id) => restaurants.get(id)?.meal_fit?.meal_type === "main_meal");
  if (main.length < guardedCount) return { ids: restaurantIds, displaced: [] };
  const guarded = main.slice(0, guardedCount);
  const displaced = restaurantIds.slice(0, guardedCount).filter((id) => !guarded.includes(id));
  return {
    ids: [...guarded, ...restaurantIds.filter((id) => !guarded.includes(id))],
    displaced,
  };
}
