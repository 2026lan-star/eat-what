import type { JsonObject, Restaurant } from "./decision-engine.ts";

export type EligibilityPolicy = {
  version: string;
  food_top_level_types: string[];
  food_typecode_prefixes: string[];
  blocked_name_patterns: string[];
  non_food_business_tags: string[];
  food_business_tags: string[];
};

export type RestaurantEligibility = {
  valid: boolean;
  confidence: number;
  policy_version: string;
  evidence: string[];
  rejection_reasons: string[];
};

type EligibleRestaurant = Restaurant & { eligibility?: RestaurantEligibility };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function object(value: unknown): JsonObject {
  return value && typeof value === "object" ? value as JsonObject : {};
}

function typePaths(value: unknown): string[][] {
  return text(value).split("|").map((path) => path.split(";").map((part) => part.trim()).filter(Boolean)).filter((path) => path.length);
}

function includesAny(value: string, terms: string[]): string[] {
  const normalized = value.toLocaleLowerCase("zh-CN");
  return terms.filter((term) => normalized.includes(term.toLocaleLowerCase("zh-CN")));
}

export function evaluateRawPoiEligibility(poi: JsonObject, policy: EligibilityPolicy): RestaurantEligibility {
  const name = text(poi.name);
  const paths = typePaths(poi.type);
  const typecode = text(poi.typecode);
  const business = object(poi.business);
  const businessText = [business.keytag, business.rectag, business.tag].map(text).filter(Boolean).join("|");
  const evidence: string[] = [];
  const rejectionReasons: string[] = [];

  const blockedName = policy.blocked_name_patterns.find((pattern) => new RegExp(pattern, "iu").test(name));
  if (blockedName) rejectionReasons.push(`blocked_name:${blockedName}`);

  const nonFoodTags = includesAny(businessText, policy.non_food_business_tags);
  const foodTags = includesAny(businessText, policy.food_business_tags);
  if (nonFoodTags.length) rejectionReasons.push(`non_food_business_tag:${nonFoodTags.join(",")}`);
  if (foodTags.length) evidence.push(`food_business_tag:${foodTags.join(",")}`);

  const foodPaths = paths.filter((path) => policy.food_top_level_types.includes(path[0]));
  if (foodPaths.length) evidence.push(`food_type:${foodPaths.map((path) => path.join(">")).join("|")}`);
  const foodTypecode = policy.food_typecode_prefixes.some((prefix) => typecode.startsWith(prefix));
  if (foodTypecode) evidence.push(`food_typecode:${typecode}`);
  if (!foodPaths.length && !foodTypecode) rejectionReasons.push("missing_food_type_evidence");

  const contradictory = nonFoodTags.length > 0 && foodTags.length === 0;
  const valid = !blockedName && !contradictory && (foodPaths.length > 0 || foodTypecode);
  const confidence = valid
    ? Math.min(1, 0.55 + Number(foodPaths.length > 0) * 0.25 + Number(foodTags.length > 0) * 0.20)
    : Math.min(1, 0.70 + Number(Boolean(blockedName || contradictory)) * 0.30);

  return {
    valid,
    confidence,
    policy_version: policy.version,
    evidence,
    rejection_reasons: rejectionReasons,
  };
}

export function isValidRestaurant(restaurant: EligibleRestaurant): boolean {
  if (restaurant.eligibility) return restaurant.eligibility.valid;
  return restaurant.category_l1 === "餐饮服务"
    && restaurant.source_type.split("|").some((path) => path.trim().startsWith("餐饮服务;"));
}

export function guardValidRestaurants<T extends EligibleRestaurant>(restaurants: T[]): T[] {
  return restaurants.filter(isValidRestaurant);
}
