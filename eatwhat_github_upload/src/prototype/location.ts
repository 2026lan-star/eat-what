export const LOCATION_RECALL_VERSION = "v7.0" as const;

export type LocationSource = "browser_geolocation" | "amap_poi_search" | "preset";

export type DecisionLocation = {
  source: LocationSource;
  name: string;
  address: string | null;
  lng: number;
  lat: number;
  coordinateSystem: "gcj02";
};

export type LocationState =
  | "idle"
  | "locating"
  | "success"
  | "permission_denied"
  | "unavailable"
  | "recall_error";

export type PoiDataState =
  | "idle"
  | "loading"
  | "fresh"
  | "cache_hit"
  | "refreshing"
  | "error";

export type LocationPermissionState = "granted" | "denied" | "prompt" | "unsupported" | "unknown";

export type CoordinatePair = {
  lng: number;
  lat: number;
};

export type LocationDiagnostic = {
  location_state: LocationState;
  permission_state: LocationPermissionState;
  location_source: LocationSource | null;
  location_name: string | null;
  raw_wgs84: CoordinatePair | null;
  final_gcj02: CoordinatePair | null;
  coordinate_conversion: "wgs84_to_gcj02" | "not_required" | "not_started";
  geolocation_error: {
    code: number | null;
    kind: "permission_denied" | "position_unavailable" | "timeout" | "browser_not_supported" | "unknown" | null;
    message: string | null;
  };
  poi_data_state: PoiDataState;
  recommendation_cache_key: string | null;
  cache_hit: boolean;
  cache_age_ms: number | null;
  request_generation: number;
  recall_count: number;
};

export const EMPTY_LOCATION_DIAGNOSTIC: LocationDiagnostic = {
  location_state: "idle",
  permission_state: "unknown",
  location_source: null,
  location_name: null,
  raw_wgs84: null,
  final_gcj02: null,
  coordinate_conversion: "not_started",
  geolocation_error: {
    code: null,
    kind: null,
    message: null,
  },
  poi_data_state: "idle",
  recommendation_cache_key: null,
  cache_hit: false,
  cache_age_ms: null,
  request_generation: 0,
  recall_count: 0,
};

function outsideChina(longitude: number, latitude: number): boolean {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271;
}

function transformLatitude(longitude: number, latitude: number): number {
  let result = -100 + 2 * longitude + 3 * latitude + 0.2 * latitude * latitude
    + 0.1 * longitude * latitude + 0.2 * Math.sqrt(Math.abs(longitude));
  result += (20 * Math.sin(6 * longitude * Math.PI) + 20 * Math.sin(2 * longitude * Math.PI)) * 2 / 3;
  result += (20 * Math.sin(latitude * Math.PI) + 40 * Math.sin(latitude / 3 * Math.PI)) * 2 / 3;
  result += (160 * Math.sin(latitude / 12 * Math.PI) + 320 * Math.sin(latitude * Math.PI / 30)) * 2 / 3;
  return result;
}

function transformLongitude(longitude: number, latitude: number): number {
  let result = 300 + longitude + 2 * latitude + 0.1 * longitude * longitude
    + 0.1 * longitude * latitude + 0.1 * Math.sqrt(Math.abs(longitude));
  result += (20 * Math.sin(6 * longitude * Math.PI) + 20 * Math.sin(2 * longitude * Math.PI)) * 2 / 3;
  result += (20 * Math.sin(longitude * Math.PI) + 40 * Math.sin(longitude / 3 * Math.PI)) * 2 / 3;
  result += (150 * Math.sin(longitude / 12 * Math.PI) + 300 * Math.sin(longitude / 30 * Math.PI)) * 2 / 3;
  return result;
}

export function wgs84ToGcj02(longitude: number, latitude: number): [number, number] {
  if (outsideChina(longitude, latitude)) return [longitude, latitude];
  const earthRadius = 6378245;
  const eccentricity = 0.006693421622965943;
  const deltaLat = transformLatitude(longitude - 105, latitude - 35);
  const deltaLng = transformLongitude(longitude - 105, latitude - 35);
  const radLat = latitude / 180 * Math.PI;
  const magic = 1 - eccentricity * Math.sin(radLat) ** 2;
  const sqrtMagic = Math.sqrt(magic);
  const adjustedLat = deltaLat * 180 / ((earthRadius * (1 - eccentricity)) / (magic * sqrtMagic) * Math.PI);
  const adjustedLng = deltaLng * 180 / (earthRadius / sqrtMagic * Math.cos(radLat) * Math.PI);
  return [longitude + adjustedLng, latitude + adjustedLat];
}

export function geolocationErrorKind(code: number): NonNullable<LocationDiagnostic["geolocation_error"]["kind"]> {
  if (code === 1) return "permission_denied";
  if (code === 2) return "position_unavailable";
  if (code === 3) return "timeout";
  return "unknown";
}

export function isDecisionLocation(value: unknown): value is DecisionLocation {
  if (!value || typeof value !== "object") return false;
  const location = value as Partial<DecisionLocation>;
  return ["browser_geolocation", "amap_poi_search", "preset"].includes(location.source ?? "")
    && typeof location.name === "string"
    && location.name.trim().length > 0
    && (location.address === null || typeof location.address === "string")
    && typeof location.lng === "number"
    && Number.isFinite(location.lng)
    && location.lng >= -180
    && location.lng <= 180
    && typeof location.lat === "number"
    && Number.isFinite(location.lat)
    && location.lat >= -90
    && location.lat <= 90
    && location.coordinateSystem === "gcj02";
}

export function locationCacheKey(location: Pick<DecisionLocation, "lng" | "lat">, radius: number): string {
  return [
    LOCATION_RECALL_VERSION,
    location.lng.toFixed(3),
    location.lat.toFixed(3),
    Math.round(radius),
    "050000",
  ].join(":");
}

export function haversineMeters(
  originLongitude: number,
  originLatitude: number,
  targetLongitude: number,
  targetLatitude: number,
): number {
  const earthRadius = 6_371_000;
  const toRadians = (value: number) => value * Math.PI / 180;
  const deltaLat = toRadians(targetLatitude - originLatitude);
  const deltaLng = toRadians(targetLongitude - originLongitude);
  const originLat = toRadians(originLatitude);
  const targetLat = toRadians(targetLatitude);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(originLat) * Math.cos(targetLat) * Math.sin(deltaLng / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
