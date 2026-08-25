import type { PrototypeRestaurant } from "./prototype/types.ts";

export type BusinessDistrictSeed = {
  id: string;
  name: string;
  longitude: number;
  latitude: number;
};

export type MapDisplayRestaurant = PrototypeRestaurant & {
  district_id: string;
};

export type MapDisplayPool = {
  version: string;
  generated_at: string;
  max_qps: number;
  districts: Array<BusinessDistrictSeed & {
    cache_status: "cached" | "seed_only" | "error";
    restaurant_count: number;
  }>;
  restaurants: MapDisplayRestaurant[];
};

export type MapDisplayItem =
  | { kind: "district"; district: MapDisplayPool["districts"][number] }
  | { kind: "restaurant"; restaurant: MapDisplayRestaurant };

export type MapZoomLevel = "city" | "district" | "street";

export function mapZoomLevel(zoom: number): MapZoomLevel {
  if (zoom <= 11.5) return "city";
  if (zoom <= 14.5) return "district";
  return "street";
}

export function selectMapDisplayItems(pool: MapDisplayPool, zoom: number): MapDisplayItem[] {
  const level = mapZoomLevel(zoom);
  if (level === "city") return pool.districts.map((district) => ({ kind: "district" as const, district }));

  const limitPerDistrict = level === "district" ? 3 : 10;
  const selected: MapDisplayRestaurant[] = [];
  for (const district of pool.districts) {
    selected.push(...pool.restaurants
      .filter((restaurant) => restaurant.district_id === district.id)
      .sort((left, right) => (right.rating ?? 0) - (left.rating ?? 0) || (left.distance ?? Infinity) - (right.distance ?? Infinity))
      .slice(0, limitPerDistrict));
  }
  return selected.map((restaurant) => ({ kind: "restaurant" as const, restaurant }));
}
