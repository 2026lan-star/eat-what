import type { V1Restaurant } from "./interaction-policy-v1.ts";
import { isValidRestaurant, type RestaurantEligibility } from "./restaurant-eligibility.ts";
import type { MealFitMode, MealFitProfile } from "./restaurant-meal-fit.ts";
import { semanticFit } from "./prototype/restaurant-semantic-fit.ts";
import type { MealOccasion, UserContext } from "./prototype/user-context.ts";

export const DINING_VENUE_TYPES = [
  "restaurant",
  "fast_food_restaurant",
  "food_court_stall",
  "mall_restaurant",
  "cafe",
  "bakery",
  "beverage_shop",
  "retail_food_counter",
  "supermarket",
  "convenience_store",
  "food_market",
  "unknown",
] as const;

export const MINIMUM_USABLE_SUPPLY = 30;

export type DiningVenueType = typeof DINING_VENUE_TYPES[number];

export type DiningVenueProfile = {
  venue_type: DiningVenueType;
  is_dining_destination: boolean;
  dining_destination_confidence: number;
  venue_evidence: string[];
};

export type CandidateQualityProfile = {
  restaurant_eligibility_pass: boolean;
  venue_gate_pass: boolean;
  meal_fit_gate_pass: boolean;
  hard_constraint_gate_pass: boolean;
  quality_gate_pass: boolean;
  quality_gate_reason: string;
  quality_rating_threshold: number | null;
  quality_penalty: number;
  final_usable: boolean;
};

export type VenueQualityDiagnostic = {
  restaurant_id: string;
  poi_name: string;
  poi_type: string;
  normalized_category: string;
  restaurant_eligibility_pass: boolean;
  venue_type: DiningVenueType;
  is_dining_destination: boolean;
  dining_destination_confidence: number;
  venue_evidence: string[];
  venue_gate: boolean;
  meal_type: string;
  meal_fit_gate: boolean;
  hard_constraint_gate: boolean;
  rating: number | null;
  quality_gate: boolean;
  quality_gate_reason: string;
  quality_rating_threshold: number | null;
  quality_penalty: number;
  final_usable: boolean;
  base_score: number | null;
  distance_score: number | null;
  final_score: number | null;
  final_guard_pass: boolean | null;
  final_guard_reject_reason: string[];
};

export type CandidateQualityFunnel = {
  restaurant_eligible_count: number;
  dining_venue_valid_count: number;
  meal_fit_valid_count: number;
  meal_occasion_fit_count: number;
  hard_constraint_valid_count: number;
  quality_valid_count: number;
  final_usable_candidate_count: number;
  quality_rating_threshold: number | null;
  supply_quality: "poor" | "adequate";
};

type VenueQualityRestaurant = V1Restaurant & {
  address?: string | null;
  eligibility?: RestaurantEligibility;
  meal_fit?: MealFitProfile;
  venue_profile?: DiningVenueProfile;
  quality_profile?: CandidateQualityProfile;
};

export type FinalUsablePool<T extends VenueQualityRestaurant> = {
  candidates: T[];
  evaluated_candidates: T[];
  diagnostics: VenueQualityDiagnostic[];
  funnel: CandidateQualityFunnel;
  applied_hard_filters: string[];
};

const SUPERMARKET_EVIDENCE = /生鲜超市|生活超市|食品超市|综合超市|社区超市|连锁超市|超市/iu;
const CONVENIENCE_EVIDENCE = /便利店|便利超市/iu;
const FRESH_FOOD_SHOP_EVIDENCE = /生鲜店|生鲜市场|菜市场|农贸市场|菜篮子|市集/iu;
const RETAIL_COUNTER_EVIDENCE = /熟食|卤味|酱肉|凉菜|主食厨房|食品零售|食品店|肉店|肉铺|现制熟食/iu;
const RETAIL_BODY_EVIDENCE = /熟食店$|食品店$|食品零售店$|卤味店$|酱肉店$|肉店$|肉铺$|主食厨房$/iu;
const FOOD_COURT_EVIDENCE = /美食城|美食广场|档口|食堂档口|餐饮档口/iu;
const MALL_CONTAINER_EVIDENCE = /商场|商城|购物中心|购物广场|百货|商业中心|商业广场|mall/iu;
const MALL_BODY_EVIDENCE = /商场$|商城$|购物中心$|购物广场$|百货$|商业中心$|商业广场$/iu;
const FOOD_MARKET_BODY_EVIDENCE = /美食城$|美食广场$|菜市场$|农贸市场$|市集$/iu;
const INDEPENDENT_DINING_EVIDENCE = /餐厅|饭店|饭馆|餐馆|面馆|米粉|米线|拉面|日料|火锅|烧烤|烤肉|麻辣烫|盖饭|料理|寿司|牛排|披萨|汉堡|炸鸡|馄饨|饺子|包子|小吃|快餐店|bistro|restaurant/iu;
const GENERIC_FAST_FOOD_EVIDENCE = /快餐厅|快餐简餐/iu;
const BREAKFAST_EVIDENCE = /早餐|早饭|包子|馒头|粥|豆浆|油条|馄饨|米粉|米线|面馆|拉面|煎饼|三明治|brunch/iu;
const HEAVY_DINNER_EVIDENCE = /火锅|烧烤|烤肉|羊肉串|小龙虾|酒馆/iu;

function round(value: number): number {
  return Number(value.toFixed(4));
}

function baseName(name: string): string {
  return name.replace(/[（(].*$/u, "").trim();
}

function hasIndependentDiningEvidence(restaurant: VenueQualityRestaurant): boolean {
  const evidence = [
    baseName(restaurant.name),
    restaurant.specific_category,
    restaurant.category_l2,
    restaurant.category_l3,
    restaurant.source_type,
    ...restaurant.tags,
  ].join("|").replace(/快餐厅|快餐简餐/giu, "");
  return INDEPENDENT_DINING_EVIDENCE.test(evidence);
}

function profile(
  venueType: DiningVenueType,
  isDestination: boolean,
  confidence: number,
  evidence: string[],
): DiningVenueProfile {
  return {
    venue_type: venueType,
    is_dining_destination: isDestination,
    dining_destination_confidence: round(confidence),
    venue_evidence: [...new Set(evidence)],
  };
}

export function classifyDiningVenue(
  restaurant: VenueQualityRestaurant,
): DiningVenueProfile {
  const name = restaurant.name;
  const rootName = baseName(name);
  const address = restaurant.address ?? "";
  const taxonomy = [
    restaurant.category_l1,
    restaurant.category_l2,
    restaurant.category_l3,
    restaurant.specific_category,
    restaurant.source_type,
  ].join("|");
  const tags = restaurant.tags.join("|");
  const allEvidence = [name, address, taxonomy, tags].join("|");
  const evidence: string[] = [];
  const independentDining = hasIndependentDiningEvidence(restaurant);
  const supermarketContainer = SUPERMARKET_EVIDENCE.test(name)
    || SUPERMARKET_EVIDENCE.test(address);
  const convenienceContainer = CONVENIENCE_EVIDENCE.test(name)
    || CONVENIENCE_EVIDENCE.test(address);
  const freshFoodContainer = FRESH_FOOD_SHOP_EVIDENCE.test(name)
    || FRESH_FOOD_SHOP_EVIDENCE.test(address);
  const retailCounter = RETAIL_COUNTER_EVIDENCE.test(allEvidence);
  const foodCourt = FOOD_COURT_EVIDENCE.test(name) || FOOD_COURT_EVIDENCE.test(address);
  const mallContainer = MALL_CONTAINER_EVIDENCE.test(name) || MALL_CONTAINER_EVIDENCE.test(address);

  if (SUPERMARKET_EVIDENCE.test(rootName)) {
    return profile("supermarket", false, 0.98, ["name:supermarket_body"]);
  }
  if (CONVENIENCE_EVIDENCE.test(rootName)) {
    return profile("convenience_store", false, 0.98, ["name:convenience_store_body"]);
  }
  if (FOOD_MARKET_BODY_EVIDENCE.test(rootName)) {
    return profile("food_market", false, 0.94, ["name:food_market_body"]);
  }
  if (MALL_BODY_EVIDENCE.test(rootName)) {
    return profile("unknown", false, 0.92, ["name:mall_body"]);
  }
  if (RETAIL_BODY_EVIDENCE.test(rootName)) {
    return profile("retail_food_counter", false, 0.94, ["name:retail_food_body"]);
  }

  if ((supermarketContainer || convenienceContainer || freshFoodContainer)
    && retailCounter
    && !independentDining) {
    if (supermarketContainer) evidence.push("container:supermarket");
    if (convenienceContainer) evidence.push("container:convenience_store");
    if (freshFoodContainer) evidence.push("container:fresh_food_shop");
    evidence.push("format:retail_food_counter");
    if (restaurant.tags.length) evidence.push(`tags:${restaurant.tags.join(",")}`);
    return profile("retail_food_counter", false, 0.96, evidence);
  }

  if (retailCounter && !independentDining) {
    return profile("retail_food_counter", false, 0.9, [
      "format:retail_food_counter",
      ...(restaurant.tags.length ? [`tags:${restaurant.tags.join(",")}`] : []),
    ]);
  }

  if (foodCourt && independentDining) {
    return profile("food_court_stall", true, 0.9, [
      "container:food_court",
      "independent_dining_evidence",
    ]);
  }

  if (restaurant.meal_fit?.meal_type === "bakery"
    || /糕饼|烘焙|面包房|饼屋/iu.test(taxonomy)) {
    return profile("bakery", true, 0.94, ["meal_fit:bakery"]);
  }
  if (restaurant.meal_fit?.meal_type === "coffee"
    || /咖啡厅|咖啡店/iu.test(taxonomy)) {
    return profile("cafe", true, 0.92, ["meal_fit:coffee"]);
  }
  if (restaurant.meal_fit?.meal_type === "beverage"
    || /茶饮|饮品|冷饮|奶茶/iu.test(taxonomy)) {
    return profile("beverage_shop", true, 0.94, ["meal_fit:beverage"]);
  }

  if (mallContainer && independentDining) {
    return profile("mall_restaurant", true, 0.9, [
      "container:mall",
      "independent_dining_evidence",
    ]);
  }

  if (GENERIC_FAST_FOOD_EVIDENCE.test(taxonomy)) {
    return profile("fast_food_restaurant", true, 0.82, [
      "taxonomy:fast_food",
      ...(independentDining ? ["independent_dining_evidence"] : []),
    ]);
  }

  if (independentDining || restaurant.meal_fit?.meal_type === "main_meal") {
    return profile("restaurant", true, independentDining ? 0.92 : 0.75, [
      independentDining ? "independent_dining_evidence" : "meal_fit:main_meal",
    ]);
  }

  if ((supermarketContainer || freshFoodContainer) && retailCounter) {
    return profile("retail_food_counter", false, 0.85, [
      "weak_retail_container",
      "format:retail_food_counter",
    ]);
  }
  if (supermarketContainer) return profile("supermarket", false, 0.85, ["container:supermarket"]);
  if (convenienceContainer) return profile("convenience_store", false, 0.9, ["container:convenience_store"]);
  if (freshFoodContainer) return profile("food_market", false, 0.8, ["container:fresh_food_market"]);
  return profile("unknown", false, 0.35, ["insufficient_venue_evidence"]);
}

export function diningVenueGate(
  venue: DiningVenueProfile,
  mode: MealFitMode,
): boolean {
  if (!venue.is_dining_destination) return false;
  if (mode === "any_meal" || mode === "breakfast") {
    return [
      "restaurant",
      "fast_food_restaurant",
      "food_court_stall",
      "mall_restaurant",
      "cafe",
      "bakery",
      "beverage_shop",
    ].includes(venue.venue_type);
  }
  if (mode === "ordinary_meal") {
    return [
      "restaurant",
      "fast_food_restaurant",
      "food_court_stall",
      "mall_restaurant",
    ].includes(venue.venue_type);
  }
  if (mode === "late_night") {
    return [
      "restaurant",
      "fast_food_restaurant",
      "food_court_stall",
      "mall_restaurant",
    ].includes(venue.venue_type);
  }
  if (mode === "coffee_dessert") {
    return [
      "restaurant",
      "mall_restaurant",
      "food_court_stall",
      "cafe",
      "bakery",
      "beverage_shop",
    ].includes(venue.venue_type);
  }
  return [
    "restaurant",
    "fast_food_restaurant",
    "food_court_stall",
    "mall_restaurant",
    "cafe",
    "bakery",
    "beverage_shop",
  ].includes(venue.venue_type);
}

export function diningMealFitGate(
  restaurant: VenueQualityRestaurant,
  mode: MealFitMode,
): boolean {
  const mealType = restaurant.meal_fit?.meal_type ?? "unknown";
  const evidence = [
    restaurant.name,
    restaurant.specific_category,
    restaurant.category_l2,
    restaurant.category_l3,
    ...restaurant.tags,
  ].join("|");
  if (mode === "any_meal") return true;
  if (mode === "breakfast") {
    if (["bakery", "coffee", "light_meal", "snack"].includes(mealType)) return true;
    return mealType === "main_meal"
      && BREAKFAST_EVIDENCE.test(evidence)
      && !HEAVY_DINNER_EVIDENCE.test(evidence);
  }
  if (mode === "ordinary_meal") return mealType === "main_meal" || mealType === "light_meal";
  if (mode === "coffee_dessert") {
    return ["coffee", "dessert", "bakery", "beverage", "light_meal"].includes(mealType);
  }
  if (mode === "late_night") {
    return ["main_meal", "light_meal", "snack"].includes(mealType);
  }
  return ["main_meal", "light_meal", "snack", "bakery", "coffee", "beverage"].includes(mealType);
}

function percentile(values: number[], amount: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * amount) - 1));
  return sorted[index];
}

function qualityReason(
  restaurant: VenueQualityRestaurant,
  threshold: number | null,
  pass: boolean,
): string {
  if (threshold === null) return "supply_below_quality_threshold";
  if (restaurant.rating === null) return "rating_unknown_preserved";
  return pass
    ? `rating_gte_${threshold.toFixed(1)}`
    : `rating_below_${threshold.toFixed(1)}`;
}

export function buildFinalUsablePool<T extends VenueQualityRestaurant>(args: {
  restaurants: T[];
  mode: MealFitMode;
  hard_filter: (restaurants: T[]) => {
    candidates: T[];
    applied_filters: string[];
  };
  minimum_quality_supply?: number;
}): FinalUsablePool<T> {
  const minimumSupply = args.minimum_quality_supply ?? MINIMUM_USABLE_SUPPLY;
  const annotated = args.restaurants.map((restaurant) => {
    const venueProfile = restaurant.venue_profile ?? classifyDiningVenue(restaurant);
    const venueGate = diningVenueGate(venueProfile, args.mode);
    const mealGate = diningMealFitGate({ ...restaurant, venue_profile: venueProfile }, args.mode);
    return {
      ...restaurant,
      venue_profile: venueProfile,
      quality_profile: {
        restaurant_eligibility_pass: isValidRestaurant(restaurant),
        venue_gate_pass: venueGate,
        meal_fit_gate_pass: mealGate,
        hard_constraint_gate_pass: false,
        quality_gate_pass: false,
        quality_gate_reason: "not_evaluated",
        quality_rating_threshold: null,
        quality_penalty: venueProfile.venue_type === "food_court_stall" ? 0.06 : 0,
        final_usable: false,
      },
    } as T;
  });
  const eligible = annotated.filter((restaurant) =>
    restaurant.quality_profile?.restaurant_eligibility_pass);
  const venueValid = eligible.filter((restaurant) => restaurant.quality_profile?.venue_gate_pass);
  const mealValid = venueValid.filter((restaurant) => restaurant.quality_profile?.meal_fit_gate_pass);
  const hardResult = args.hard_filter(mealValid);
  const hardIds = new Set(hardResult.candidates.map((restaurant) => restaurant.id));
  const knownRatings = hardResult.candidates
    .flatMap((restaurant) => restaurant.rating === null ? [] : [restaurant.rating]);
  const p40 = hardResult.candidates.length >= minimumSupply
    ? percentile(knownRatings, 0.4)
    : null;
  const ratingThreshold = p40 === null ? null : Math.max(4, p40);
  const qualityIds = new Set<string>();

  const finalized = annotated.map((restaurant) => {
    const hardPass = hardIds.has(restaurant.id);
    const qualityPass = hardPass
      && (ratingThreshold === null
        || restaurant.rating === null
        || restaurant.rating >= ratingThreshold);
    if (qualityPass) qualityIds.add(restaurant.id);
    return {
      ...restaurant,
      quality_profile: {
        ...(restaurant.quality_profile as CandidateQualityProfile),
        hard_constraint_gate_pass: hardPass,
        quality_gate_pass: qualityPass,
        quality_gate_reason: !restaurant.quality_profile?.restaurant_eligibility_pass
          ? "restaurant_eligibility_rejected"
          : !restaurant.quality_profile.venue_gate_pass
            ? "dining_venue_rejected"
            : !restaurant.quality_profile.meal_fit_gate_pass
              ? "meal_fit_rejected"
              : !hardPass
                ? "hard_constraint_rejected"
                : qualityReason(restaurant, ratingThreshold, qualityPass),
        quality_rating_threshold: ratingThreshold,
        final_usable: qualityPass,
      },
    } as T;
  });
  const candidates = finalized.filter((restaurant) => qualityIds.has(restaurant.id));
  const diagnostics = finalized.map((restaurant): VenueQualityDiagnostic => ({
    restaurant_id: restaurant.id,
    poi_name: restaurant.name,
    poi_type: restaurant.source_type,
    normalized_category: `${restaurant.cuisine_group} · ${restaurant.specific_category}`,
    restaurant_eligibility_pass: restaurant.quality_profile?.restaurant_eligibility_pass ?? false,
    venue_type: restaurant.venue_profile?.venue_type ?? "unknown",
    is_dining_destination: restaurant.venue_profile?.is_dining_destination ?? false,
    dining_destination_confidence: restaurant.venue_profile?.dining_destination_confidence ?? 0,
    venue_evidence: restaurant.venue_profile?.venue_evidence ?? [],
    venue_gate: restaurant.quality_profile?.venue_gate_pass ?? false,
    meal_type: restaurant.meal_fit?.meal_type ?? "unknown",
    meal_fit_gate: restaurant.quality_profile?.meal_fit_gate_pass ?? false,
    hard_constraint_gate: restaurant.quality_profile?.hard_constraint_gate_pass ?? false,
    rating: restaurant.rating,
    quality_gate: restaurant.quality_profile?.quality_gate_pass ?? false,
    quality_gate_reason: restaurant.quality_profile?.quality_gate_reason ?? "missing_quality_profile",
    quality_rating_threshold: restaurant.quality_profile?.quality_rating_threshold ?? null,
    quality_penalty: restaurant.quality_profile?.quality_penalty ?? 0,
    final_usable: restaurant.quality_profile?.final_usable ?? false,
    base_score: null,
    distance_score: null,
    final_score: null,
    final_guard_pass: null,
    final_guard_reject_reason: [],
  }));
  return {
    candidates,
    evaluated_candidates: finalized,
    diagnostics,
    funnel: {
      restaurant_eligible_count: eligible.length,
      dining_venue_valid_count: venueValid.length,
      meal_fit_valid_count: mealValid.length,
      meal_occasion_fit_count: mealValid.length,
      hard_constraint_valid_count: hardResult.candidates.length,
      quality_valid_count: candidates.length,
      final_usable_candidate_count: candidates.length,
      quality_rating_threshold: ratingThreshold,
      supply_quality: candidates.length >= minimumSupply ? "adequate" : "poor",
    },
    applied_hard_filters: hardResult.applied_filters,
  };
}

export function validateFinalRecommendation(
  restaurant: VenueQualityRestaurant,
  args: {
    mode: MealFitMode;
    allowed_candidate_ids: ReadonlySet<string>;
    rejected_restaurant_ids: ReadonlySet<string>;
    // v6.9: optional semantic guard inputs. When provided, a STRONG item-side
    // semantic conflict (e.g. dinner intent × a早点店 whose dinner_fit≈0.15) is a
    // hard reject so the guard can fall through to Top2. Optional so existing
    // callers (tests, debug loop) keep working unchanged.
    context?: UserContext;
    occasion?: MealOccasion | null;
  },
): { pass: boolean; rejection_reasons: string[] } {
  const rejectionReasons: string[] = [];
  if (!isValidRestaurant(restaurant)) rejectionReasons.push("restaurant_eligibility");
  const venue = restaurant.venue_profile ?? classifyDiningVenue(restaurant);
  if (!diningVenueGate(venue, args.mode)) rejectionReasons.push("dining_venue_gate");
  if (!diningMealFitGate(restaurant, args.mode)) rejectionReasons.push("meal_fit_gate");
  if (!args.allowed_candidate_ids.has(restaurant.id)) rejectionReasons.push("hard_constraint_or_quality_gate");
  if (!restaurant.quality_profile?.quality_gate_pass) rejectionReasons.push("quality_gate");
  if (args.rejected_restaurant_ids.has(restaurant.id)) rejectionReasons.push("session_rejected");
  // Semantic Compatibility Guard — only fires on a STRONG, evidence-backed
  // conflict; soft mismatches are handled by ranking, not the guard.
  if (args.context) {
    const fit = semanticFit({
      profile: restaurant.meal_fit,
      context: args.context,
      occasion: args.occasion ?? null,
    });
    if (fit.strong_conflict) rejectionReasons.push("semantic_meal_conflict");
  }
  return {
    pass: rejectionReasons.length === 0,
    rejection_reasons: rejectionReasons,
  };
}
