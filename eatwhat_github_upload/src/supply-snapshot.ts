import type { FinalUsablePool } from "./restaurant-venue-quality.ts";
import { supplyCuisineLabel } from "./restaurant-supply-summary.ts";
import type { DecisionLocation } from "./prototype/location.ts";
import type { PoiResponse, PrototypeRestaurant } from "./prototype/types.ts";

export type ResolvedLocationSource =
  | "device_geolocation"
  | "manual_selected"
  | "preset";

export type ResolvedLocationContext = {
  locationId: string;
  displayName: string;
  lat: number;
  lng: number;
  source: ResolvedLocationSource;
  generation: number;
};

export type SupplyCategoryCount = {
  category: string;
  label: string;
  count: number;
};

export type SupplySnapshot = {
  locationId: string;
  locationGeneration: number;
  generatedAt: number;
  rawSupplyCount: number;
  eligibleSupplyCount: number;
  within1kmCount: number;
  categoryDistribution: SupplyCategoryCount[];
  searchRadius: number;
  expandedRange: boolean;
  supplyQuality: "poor" | "adequate";
};

function resolvedSource(source: DecisionLocation["source"]): ResolvedLocationSource {
  if (source === "browser_geolocation") return "device_geolocation";
  if (source === "amap_poi_search") return "manual_selected";
  return "preset";
}

export function buildResolvedLocationContext(
  pool: PoiResponse,
  generation: number,
): ResolvedLocationContext {
  const source = resolvedSource(pool.location.source);
  return {
    locationId: [
      source,
      pool.location.lng.toFixed(6),
      pool.location.lat.toFixed(6),
    ].join(":"),
    displayName: pool.location.name,
    lat: pool.location.lat,
    lng: pool.location.lng,
    source,
    generation,
  };
}

export function sameLocationContext(
  left: ResolvedLocationContext,
  right: ResolvedLocationContext,
): boolean {
  return left.locationId === right.locationId
    && left.generation === right.generation;
}

export function locationContextMatchesPool(
  location: ResolvedLocationContext,
  pool: PoiResponse,
): boolean {
  const candidate = buildResolvedLocationContext(pool, location.generation);
  return sameLocationContext(location, candidate);
}

export function buildSupplySnapshot(args: {
  location: ResolvedLocationContext;
  pool: PoiResponse;
  pipeline: Pick<
    FinalUsablePool<PrototypeRestaurant>,
    "candidates" | "funnel"
  >;
  generatedAt?: number;
}): SupplySnapshot {
  if (!locationContextMatchesPool(args.location, args.pool)) {
    throw new Error("SupplySnapshot location does not match its POI pool");
  }
  if (
    args.pipeline.funnel.final_usable_candidate_count
    !== args.pipeline.candidates.length
  ) {
    throw new Error("SupplySnapshot pipeline funnel does not match its candidates");
  }

  const categoryCounts = new Map<string, number>();
  let within1kmCount = 0;
  for (const restaurant of args.pipeline.candidates) {
    if (restaurant.distance !== null && restaurant.distance <= 1000) {
      within1kmCount += 1;
    }
    const category = restaurant.specific_category
      || restaurant.cuisine_group
      || "其他餐饮";
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }

  const snapshot: SupplySnapshot = {
    locationId: args.location.locationId,
    locationGeneration: args.location.generation,
    generatedAt: args.generatedAt ?? Date.now(),
    rawSupplyCount: args.pool.restaurants.length,
    eligibleSupplyCount: args.pipeline.candidates.length,
    within1kmCount,
    categoryDistribution: [...categoryCounts.entries()]
      .map(([category, count]) => ({
        category,
        label: supplyCuisineLabel(category),
        count,
      }))
      .sort((left, right) =>
        right.count - left.count
        || left.category.localeCompare(right.category, "zh-CN")),
    searchRadius: args.pool.radius,
    expandedRange: args.pool.recall.seed_count > 1,
    supplyQuality: args.pipeline.funnel.supply_quality,
  };
  assertSupplySnapshot(snapshot);
  return snapshot;
}

export function supplySnapshotInvariantViolations(
  snapshot: SupplySnapshot,
): string[] {
  const violations: string[] = [];
  if (snapshot.eligibleSupplyCount > snapshot.rawSupplyCount) {
    violations.push("eligibleSupplyCount exceeds rawSupplyCount");
  }
  if (snapshot.within1kmCount > snapshot.eligibleSupplyCount) {
    violations.push("within1kmCount exceeds eligibleSupplyCount");
  }
  for (const item of snapshot.categoryDistribution) {
    if (item.count > snapshot.eligibleSupplyCount) {
      violations.push(
        `categoryDistribution[${item.category}] exceeds eligibleSupplyCount`,
      );
    }
  }
  const categoryCount = snapshot.categoryDistribution.reduce(
    (sum, item) => sum + item.count,
    0,
  );
  if (categoryCount > snapshot.eligibleSupplyCount) {
    violations.push("categoryDistribution exceeds eligibleSupplyCount");
  }
  if (
    snapshot.rawSupplyCount < 0
    || snapshot.eligibleSupplyCount < 0
    || snapshot.within1kmCount < 0
    || snapshot.categoryDistribution.some((item) => item.count < 0)
  ) {
    violations.push("SupplySnapshot contains a negative count");
  }
  return violations;
}

export function assertSupplySnapshot(snapshot: SupplySnapshot): void {
  const violations = supplySnapshotInvariantViolations(snapshot);
  if (violations.length) {
    throw new Error(`Invalid SupplySnapshot: ${violations.join("; ")}`);
  }
}

export function assertSupplyRecommendationLocation(
  snapshot: SupplySnapshot,
  recommendationLocation: ResolvedLocationContext,
): void {
  if (
    snapshot.locationId !== recommendationLocation.locationId
    || snapshot.locationGeneration !== recommendationLocation.generation
  ) {
    throw new Error("SupplySnapshot and Recommendation location are out of sync");
  }
}
