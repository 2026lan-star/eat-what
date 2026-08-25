import {
  haversineMeters,
  type DecisionLocation,
} from "./location.ts";
import { offsetCoordinate } from "./recall-coverage.ts";

export const SPATIAL_RECALL_LAYERS = [
  "0_500",
  "500_1000",
  "1000_2000",
  "2000_3000",
] as const;

export type SpatialRecallLayer = typeof SPATIAL_RECALL_LAYERS[number];
export type SpatialQueryStatus = "fetched" | "cache_hit" | "failed";

export type SpatialQueryPlanItem = {
  id: string;
  layer: SpatialRecallLayer;
  bearing: number | null;
  lng: number;
  lat: number;
  queryRadius: number;
  pages: number;
};

export type SpatialQueryResult = SpatialQueryPlanItem & {
  status: SpatialQueryStatus;
  requestCount: number;
  poiCount: number;
  latencyMs: number;
  error: string | null;
};

export type SpatialRecallMetadata = {
  targetRadius: number;
  activeRadius: number;
  requestedLayer: SpatialRecallLayer;
  completedLayers: SpatialRecallLayer[];
  complete500m: boolean;
  complete1km: boolean;
  complete2km: boolean;
  complete3km: boolean;
  queryCenters: SpatialQueryResult[];
  queryCount: number;
  successfulQueryCount: number;
  failedQueryCount: number;
  cacheHits: number;
  requestCount: number;
  maxSpatialQueryCount: number;
};

export const MAX_SPATIAL_QUERY_COUNT = 18;

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function spatialPoiLocation(
  poi: Record<string, unknown>,
): [number, number] | null {
  const value = textValue(poi.location);
  if (!value) return null;
  const [longitude, latitude] = value.split(",").map(Number);
  return Number.isFinite(longitude) && Number.isFinite(latitude)
    ? [longitude, latitude]
    : null;
}

export function deduplicateSpatialPois<T extends Record<string, unknown>>(
  pois: readonly T[],
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const poi of pois) {
    const location = spatialPoiLocation(poi);
    const id = textValue(poi.id);
    const name = textValue(poi.name) ?? "";
    const fallback = location
      ? `${name}:${location[0].toFixed(5)},${location[1].toFixed(5)}`
      : name;
    const key = id ? `id:${id}` : `fallback:${fallback}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(poi);
  }
  return unique;
}

export function recomputeOriginDistances<T extends Record<string, unknown>>(
  pois: readonly T[],
  location: Pick<DecisionLocation, "lng" | "lat">,
  radius: number,
): Array<T & { distance: string }> {
  return pois.flatMap((poi) => {
    const coordinate = spatialPoiLocation(poi);
    if (!coordinate) return [];
    const distance = Math.round(haversineMeters(
      location.lng,
      location.lat,
      coordinate[0],
      coordinate[1],
    ));
    return distance <= radius
      ? [{ ...poi, distance: String(distance) }]
      : [];
  });
}

const LAYER_RADIUS: Record<SpatialRecallLayer, number> = {
  "0_500": 500,
  "500_1000": 1000,
  "1000_2000": 2000,
  "2000_3000": 3000,
};

export function spatialLayerIndex(layer: SpatialRecallLayer): number {
  return SPATIAL_RECALL_LAYERS.indexOf(layer);
}

export function spatialLayerForRadius(radius: number): SpatialRecallLayer {
  if (radius <= 500) return "0_500";
  if (radius <= 1000) return "500_1000";
  if (radius <= 2000) return "1000_2000";
  return "2000_3000";
}

export function spatialLayerRadius(layer: SpatialRecallLayer): number {
  return LAYER_RADIUS[layer];
}

export function nextSpatialLayer(
  current: SpatialRecallLayer,
  targetRadius: number,
): SpatialRecallLayer | null {
  const maximumIndex = spatialLayerIndex(spatialLayerForRadius(targetRadius));
  const nextIndex = spatialLayerIndex(current) + 1;
  return nextIndex <= maximumIndex
    ? SPATIAL_RECALL_LAYERS[nextIndex] ?? null
    : null;
}

export function parseSpatialLayer(
  value: string | null,
  targetRadius: number,
  forceFull: boolean,
): SpatialRecallLayer {
  const maximumLayer = spatialLayerForRadius(targetRadius);
  if (forceFull) return maximumLayer;
  if (!value || !SPATIAL_RECALL_LAYERS.includes(value as SpatialRecallLayer)) {
    return "0_500";
  }
  const requested = value as SpatialRecallLayer;
  return spatialLayerIndex(requested) <= spatialLayerIndex(maximumLayer)
    ? requested
    : maximumLayer;
}

function ring(
  location: DecisionLocation,
  layer: SpatialRecallLayer,
  distance: number,
  queryRadius: number,
  bearings: readonly number[],
): SpatialQueryPlanItem[] {
  return bearings.map((bearing) => ({
    id: `${layer}:${bearing}`,
    layer,
    bearing,
    ...offsetCoordinate(location, distance, bearing),
    queryRadius,
    pages: 1,
  }));
}

export function spatialRecallPlan(
  location: DecisionLocation,
  targetRadius: number,
): SpatialQueryPlanItem[] {
  const plan: SpatialQueryPlanItem[] = [{
    id: "0_500:center",
    layer: "0_500",
    bearing: null,
    lng: location.lng,
    lat: location.lat,
    queryRadius: Math.min(targetRadius, 800),
    pages: 2,
  }];
  if (targetRadius > 500) {
    plan.push(...ring(
      location,
      "500_1000",
      700,
      550,
      [0, 90, 180, 270],
    ));
  }
  if (targetRadius > 1000) {
    plan.push(...ring(
      location,
      "1000_2000",
      1500,
      800,
      [0, 90, 180, 270],
    ));
  }
  if (targetRadius > 2000) {
    plan.push(...ring(
      location,
      "2000_3000",
      2400,
      900,
      [0, 45, 90, 135, 180, 225, 270, 315],
    ));
  }
  if (plan.reduce((count, item) => count + item.pages, 0) > MAX_SPATIAL_QUERY_COUNT) {
    throw new Error("Spatial recall plan exceeds MAX_SPATIAL_QUERY_COUNT");
  }
  return plan;
}

export function planThroughLayer(
  plan: readonly SpatialQueryPlanItem[],
  requestedLayer: SpatialRecallLayer,
): SpatialQueryPlanItem[] {
  const maximumIndex = spatialLayerIndex(requestedLayer);
  return plan.filter((item) => spatialLayerIndex(item.layer) <= maximumIndex);
}

export function buildSpatialRecallMetadata(args: {
  targetRadius: number;
  requestedLayer: SpatialRecallLayer;
  queryCenters: SpatialQueryResult[];
}): SpatialRecallMetadata {
  const completeLayers = SPATIAL_RECALL_LAYERS.filter((layer) => {
    if (spatialLayerIndex(layer) > spatialLayerIndex(args.requestedLayer)) {
      return false;
    }
    const layerQueries = args.queryCenters.filter((item) => item.layer === layer);
    return layerQueries.length > 0
      && layerQueries.every((item) => item.status !== "failed");
  });
  const completeThrough = (layer: SpatialRecallLayer) => {
    const index = spatialLayerIndex(layer);
    return SPATIAL_RECALL_LAYERS
      .slice(0, index + 1)
      .every((candidate) => completeLayers.includes(candidate));
  };
  return {
    targetRadius: args.targetRadius,
    activeRadius: Math.min(
      args.targetRadius,
      spatialLayerRadius(args.requestedLayer),
    ),
    requestedLayer: args.requestedLayer,
    completedLayers: completeLayers,
    complete500m: completeThrough("0_500"),
    complete1km: completeThrough("500_1000"),
    complete2km: completeThrough("1000_2000"),
    complete3km: completeThrough("2000_3000"),
    queryCenters: args.queryCenters,
    queryCount: args.queryCenters.length,
    successfulQueryCount: args.queryCenters.filter(
      (item) => item.status !== "failed",
    ).length,
    failedQueryCount: args.queryCenters.filter(
      (item) => item.status === "failed",
    ).length,
    cacheHits: args.queryCenters.filter(
      (item) => item.status === "cache_hit",
    ).length,
    requestCount: args.queryCenters.reduce(
      (count, item) => count + item.requestCount,
      0,
    ),
    maxSpatialQueryCount: MAX_SPATIAL_QUERY_COUNT,
  };
}
