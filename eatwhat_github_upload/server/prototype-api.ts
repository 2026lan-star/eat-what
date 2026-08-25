import { appendFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import amapFoodCategoryMappingAsset from "../config/amap_food_category_mapping.json" with { type: "json" };
import beijingBusinessDistrictsAsset from "../config/beijing-business-districts.json" with { type: "json" };
import interactionPolicyTaxonomyAsset from "../config/interaction_policy_v1_taxonomy.json" with { type: "json" };
import restaurantEligibilityAsset from "../config/restaurant_eligibility_v1.json" with { type: "json" };
import beijingMapDisplayAsset from "../data/beijing_map_display_cache_v1.json" with { type: "json" };
import rawPoiResponseAsset from "../data/raw_poi_response.json" with { type: "json" };
import restaurantSemanticProfilesAsset from "../data/restaurant_semantic_profiles_v1.json" with { type: "json" };
import sanlitunSpatialRecallAsset from "../data/sanlitun_spatial_recall_cache.json" with { type: "json" };
import { addV1Taxonomy, type V1Restaurant, type V1Taxonomy } from "../src/interaction-policy-v1.ts";
import { normalizePois, type CategoryMapping, type JsonObject } from "../src/decision-engine.ts";
import {
  evaluateRawPoiEligibility,
  type EligibilityPolicy,
  type RestaurantEligibility,
} from "../src/restaurant-eligibility.ts";
import type { RestaurantSemanticProfile } from "../src/restaurant-semantic-profile.ts";
import type { BusinessDistrictSeed, MapDisplayPool } from "../src/map-display-pool.ts";
import { classifyMealFit, type MealFitProfile } from "../src/restaurant-meal-fit.ts";
import {
  classifyDiningVenue,
  type DiningVenueProfile,
} from "../src/restaurant-venue-quality.ts";
import {
  LOCATION_RECALL_VERSION,
  isDecisionLocation,
  locationCacheKey,
  wgs84ToGcj02,
  type DecisionLocation,
} from "../src/prototype/location.ts";
import {
  recallCoverage,
  type RecallCoverage,
} from "../src/prototype/recall-coverage.ts";
import {
  buildSpatialRecallMetadata,
  deduplicateSpatialPois as deduplicatePois,
  parseSpatialLayer,
  planThroughLayer,
  recomputeOriginDistances as withOriginDistance,
  spatialPoiLocation as poiLocation,
  spatialRecallPlan,
  type SpatialQueryPlanItem,
  type SpatialQueryResult,
  type SpatialRecallLayer,
  type SpatialRecallMetadata,
} from "../src/prototype/spatial-recall.ts";
import { isAgentState } from "../src/prototype/dining-agent.ts";
import { decideDiningAgent } from "./agent/dining-agent-policy.ts";
import { isFreeTextParseRequest, parseFreeTextContext } from "./deepseek-context.ts";
import { isNextQuestionRequest, selectDeepSeekQuestion } from "./deepseek-question.ts";

const PORT = Number(process.env.PROTOTYPE_API_PORT ?? 8788);
const LOCAL_EVENT_LOG = new URL("../data/prototype_events.ndjson", import.meta.url);
const BUNDLED_JSON_ASSETS: Readonly<Record<string, unknown>> = Object.freeze({
  "config/amap_food_category_mapping.json": amapFoodCategoryMappingAsset,
  "config/beijing-business-districts.json": beijingBusinessDistrictsAsset,
  "config/interaction_policy_v1_taxonomy.json": interactionPolicyTaxonomyAsset,
  "config/restaurant_eligibility_v1.json": restaurantEligibilityAsset,
  "data/beijing_map_display_cache_v1.json": beijingMapDisplayAsset,
  "data/raw_poi_response.json": rawPoiResponseAsset,
  "data/restaurant_semantic_profiles_v1.json": restaurantSemanticProfilesAsset,
  "data/sanlitun_spatial_recall_cache.json": sanlitunSpatialRecallAsset,
});
const TEST_LOCATION: DecisionLocation = {
  source: "preset",
  name: "北京三里屯",
  address: "北京市朝阳区三里屯",
  lng: 116.454118,
  lat: 39.935589,
  coordinateSystem: "gcj02",
};
const PAGE_SIZE = 25;
const RECALL_CACHE_TTL_MS = 15 * 60 * 1000;
const MIN_AMAP_INTERVAL_MS = 500;

type DisplayFields = {
  address: string | null;
  location: string | null;
  photo_url: string | null;
  photo_urls: string[];
  opentime_today: string | null;
  eligibility: RestaurantEligibility;
  semantic_profile?: RestaurantSemanticProfile;
  meal_fit?: MealFitProfile;
  venue_profile?: DiningVenueProfile;
};

type PrototypeRestaurant = V1Restaurant & DisplayFields;

async function readJson<T>(path: string): Promise<T> {
  if (!Object.hasOwn(BUNDLED_JSON_ASSETS, path)) {
    throw new Error(`未注册的服务端 JSON 资产：${path}`);
  }
  return BUNDLED_JSON_ASSETS[path] as T;
}

async function readOptionalJson<T>(path: string): Promise<T | null> {
  try {
    return await readJson<T>(path);
  } catch {
    return null;
  }
}

function object(value: unknown): JsonObject {
  return value && typeof value === "object" ? value as JsonObject : {};
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function enrich(
  restaurants: V1Restaurant[],
  rawPois: JsonObject[],
  eligibilityById: ReadonlyMap<string, RestaurantEligibility>,
  semanticById: ReadonlyMap<string, RestaurantSemanticProfile>,
): PrototypeRestaurant[] {
  const rawById = new Map(rawPois.map((poi) => [String(poi.id ?? ""), poi]));
  return restaurants.map((restaurant) => {
    const poi = rawById.get(restaurant.id) ?? {};
    const business = object(poi.business);
    const photos = Array.isArray(poi.photos) ? poi.photos : [];
    const firstPhoto = object(photos[0]);
    const photoUrls = photos.map((photo) => textValue(object(photo).url)?.replace(/^http:/, "https:") ?? null).filter((url): url is string => Boolean(url));
    const enriched: PrototypeRestaurant = {
      ...restaurant,
      address: textValue(poi.address),
      location: textValue(poi.location),
      photo_url: textValue(firstPhoto.url)?.replace(/^http:/, "https:") ?? null,
      photo_urls: photoUrls,
      opentime_today: textValue(business.opentime_today),
      eligibility: eligibilityById.get(restaurant.id) as RestaurantEligibility,
      semantic_profile: semanticById.get(restaurant.id),
    };
    enriched.meal_fit = classifyMealFit(enriched);
    enriched.venue_profile = classifyDiningVenue(enriched);
    return enriched;
  });
}

type NormalizedPool = {
  restaurants: PrototypeRestaurant[];
  eligibility: { raw_unique: number; valid: number; rejected: number };
};

async function normalizeForPrototype(rawPois: JsonObject[]): Promise<NormalizedPool> {
  const [mapping, taxonomy, eligibilityPolicy, semanticAsset] = await Promise.all([
    readJson<CategoryMapping>("config/amap_food_category_mapping.json"),
    readJson<V1Taxonomy>("config/interaction_policy_v1_taxonomy.json"),
    readJson<EligibilityPolicy>("config/restaurant_eligibility_v1.json"),
    readOptionalJson<{ profiles?: RestaurantSemanticProfile[] }>("data/restaurant_semantic_profiles_v1.json"),
  ]);
  const eligibilityById = new Map<string, RestaurantEligibility>();
  for (const poi of rawPois) {
    const id = String(poi.id ?? "");
    if (id && !eligibilityById.has(id)) eligibilityById.set(id, evaluateRawPoiEligibility(poi, eligibilityPolicy));
  }
  const eligiblePois = rawPois.filter((poi) => eligibilityById.get(String(poi.id ?? ""))?.valid);
  const semanticById = new Map((semanticAsset?.profiles ?? []).map((profile) => [profile.restaurant_id, profile]));
  const restaurants = enrich(addV1Taxonomy(normalizePois(eligiblePois, mapping), taxonomy), eligiblePois, eligibilityById, semanticById);
  return {
    restaurants,
    eligibility: {
      raw_unique: eligibilityById.size,
      valid: restaurants.length,
      rejected: eligibilityById.size - restaurants.length,
    },
  };
}

async function cachedTestPool(): Promise<NormalizedPool> {
  const raw = await readJson<{ pages: Array<{ response?: { pois?: JsonObject[] } }> }>("data/raw_poi_response.json");
  const pois = raw.pages.flatMap((page) => page.response?.pois ?? []);
  return normalizeForPrototype(pois);
}

async function cachedMapDisplayPool(): Promise<MapDisplayPool> {
  const cached = await readOptionalJson<MapDisplayPool>("data/beijing_map_display_cache_v1.json");
  if (cached) return cached;
  const config = await readJson<{ version: string; districts: BusinessDistrictSeed[] }>("config/beijing-business-districts.json");
  return {
    version: config.version,
    generated_at: new Date(0).toISOString(),
    max_qps: 2,
    districts: config.districts.map((district) => ({ ...district, cache_status: "seed_only", restaurant_count: 0 })),
    restaurants: [],
  };
}

type RecallMetadata = RecallCoverage & {
  seed_count: number;
  raw_poi_count: number;
  dedup_count: number;
  valid_count: number;
  complete: boolean;
};

type RecallResult = NormalizedPool & {
  requests: number;
  recall: RecallMetadata;
  spatial_recall: SpatialRecallMetadata;
  cache: {
    key: string;
    hit: boolean;
    age_ms: number | null;
    recall_version: string;
  };
};

type SpatialPresetCache = {
  version: "spatial-preset-v1";
  generated_at: string;
  source_endpoint: string;
  response: RecallResult & {
    location: DecisionLocation;
    source: "amap_live_poi_v2";
    radius: number;
    location_diagnostic?: {
      raw_wgs84: { lng: number; lat: number } | null;
      final_gcj02: { lng: number; lat: number };
      coordinate_conversion: "wgs84_to_gcj02" | "not_required";
    };
  };
};

type SpatialQueryCacheEntry = {
  stored_at: number;
  pois: JsonObject[];
};

const spatialQueryCache = new Map<string, SpatialQueryCacheEntry>();
const mapViewportCache = new Map<string, {
  stored_at: number;
  pool: NormalizedPool & { requests: number };
}>();
let amapQueue: Promise<void> = Promise.resolve();
let lastAmapRequestAt = 0;
let amapActualRequests = 0;

async function rateLimitedAmapFetch(url: string, signal?: AbortSignal): Promise<Response> {
  let release: () => void = () => {};
  const previous = amapQueue;
  amapQueue = new Promise<void>((resolveQueue) => {
    release = resolveQueue;
  });
  await previous;
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const wait = Math.max(0, MIN_AMAP_INTERVAL_MS - (Date.now() - lastAmapRequestAt));
      if (wait) await new Promise((resolveWait) => setTimeout(resolveWait, wait));
      if (signal?.aborted) throw new DOMException("Request aborted", "AbortError");
      lastAmapRequestAt = Date.now();
      amapActualRequests += 1;
      try {
        return await fetch(url, { signal });
      } catch (error) {
        lastError = error;
        const cause = error instanceof Error && "cause" in error
          ? (error as Error & { cause?: { code?: string; message?: string } }).cause
          : undefined;
        console.error("[amap] request failed", {
          path: new URL(url).pathname,
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
          cause_code: cause?.code,
          cause_message: cause?.message,
        });
        if (signal?.aborted) throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("高德网络请求失败");
  } finally {
    release();
  }
}

function coverageForPois(pois: JsonObject[], location: DecisionLocation): RecallCoverage {
  return recallCoverage(location, pois.flatMap((poi) => {
    const coordinate = poiLocation(poi);
    return coordinate ? [{ lng: coordinate[0], lat: coordinate[1], distance: Number(poi.distance) }] : [];
  }));
}

async function amapSeedPois(
  longitude: number,
  latitude: number,
  radius: number,
  pages: number,
  signal?: AbortSignal,
): Promise<{
  pois: JsonObject[];
  requests: number;
  complete: boolean;
  error: string | null;
}> {
  const key = process.env.AMAP_WEB_SERVICE_KEY;
  if (!key) throw new Error("服务端未配置 AMAP_WEB_SERVICE_KEY");
  const pois: JsonObject[] = [];
  const requestStart = amapActualRequests;
  let complete = true;
  let pageError: string | null = null;
  for (let page = 1; page <= pages; page += 1) {
    const params = new URLSearchParams({
      key,
      location: `${longitude},${latitude}`,
      radius: String(radius),
      types: "050000",
      sortrule: "distance",
      show_fields: "business,photos,navi",
      page_size: String(PAGE_SIZE),
      page_num: String(page),
    });
    try {
      const response = await rateLimitedAmapFetch(
        `https://restapi.amap.com/v5/place/around?${params}`,
        signal,
      );
      if (!response.ok) {
        throw new Error(`高德请求失败：HTTP ${response.status}`);
      }
      const body = await response.json() as {
        infocode?: string;
        info?: string;
        pois?: JsonObject[];
      };
      if (body.infocode !== "10000") {
        throw new Error(
          `高德请求失败：${body.info ?? body.infocode ?? "未知错误"}`,
        );
      }
      const pagePois = body.pois ?? [];
      pois.push(...pagePois);
      if (pagePois.length < PAGE_SIZE) break;
    } catch (error) {
      if (page === 1) throw error;
      complete = false;
      pageError = error instanceof Error ? error.message : String(error);
      break;
    }
  }
  return {
    pois,
    requests: amapActualRequests - requestStart,
    complete,
    error: pageError,
  };
}

function spatialQueryCacheKey(
  location: DecisionLocation,
  radius: number,
  query: SpatialQueryPlanItem,
): string {
  return `${locationCacheKey(location, radius)}:${query.id}`;
}

async function progressiveNearby(
  location: DecisionLocation,
  radius: number,
  requestedLayer: SpatialRecallLayer,
  forceRefresh: boolean,
  signal?: AbortSignal,
): Promise<RecallResult> {
  const plan = planThroughLayer(
    spatialRecallPlan(location, radius),
    requestedLayer,
  );
  const rawPois: JsonObject[] = [];
  const queryCenters: SpatialQueryResult[] = [];
  const cacheAges: number[] = [];

  for (const query of plan) {
    const cacheKey = spatialQueryCacheKey(location, radius, query);
    const cached = spatialQueryCache.get(cacheKey);
    if (
      cached
      && Date.now() - cached.stored_at <= RECALL_CACHE_TTL_MS
      && !forceRefresh
    ) {
      rawPois.push(...cached.pois);
      cacheAges.push(Date.now() - cached.stored_at);
      queryCenters.push({
        ...query,
        status: "cache_hit",
        requestCount: 0,
        poiCount: cached.pois.length,
        latencyMs: 0,
        error: null,
      });
      continue;
    }

    const startedAt = performance.now();
    const requestsBefore = amapActualRequests;
    try {
      const result = await amapSeedPois(
        query.lng,
        query.lat,
        query.queryRadius,
        query.pages,
        signal,
      );
      rawPois.push(...result.pois);
      if (result.complete) {
        spatialQueryCache.set(cacheKey, {
          stored_at: Date.now(),
          pois: result.pois,
        });
      }
      const queryResult: SpatialQueryResult = {
        ...query,
        status: result.complete ? "fetched" : "failed",
        requestCount: result.requests,
        poiCount: result.pois.length,
        latencyMs: Math.round(performance.now() - startedAt),
        error: result.error,
      };
      queryCenters.push(queryResult);
    } catch (error) {
      const queryResult: SpatialQueryResult = {
        ...query,
        status: "failed",
        requestCount: amapActualRequests - requestsBefore,
        poiCount: 0,
        latencyMs: Math.round(performance.now() - startedAt),
        error: error instanceof Error ? error.message : String(error),
      };
      queryCenters.push(queryResult);
    }
  }

  const spatial = buildSpatialRecallMetadata({
    targetRadius: radius,
    requestedLayer,
    queryCenters,
  });
  const deduplicated = withOriginDistance(
    deduplicatePois(rawPois),
    location,
    spatial.activeRadius,
  );
  const measuredCoverage = coverageForPois(deduplicated, location);
  const coverage: RecallCoverage = {
    ...measuredCoverage,
    complete_3km: spatial.complete3km,
  };
  const pool = await normalizeForPrototype(deduplicated);
  const result: Omit<RecallResult, "cache"> = {
    ...pool,
    requests: spatial.requestCount,
    spatial_recall: spatial,
    recall: {
      ...coverage,
      seed_count: spatial.successfulQueryCount,
      raw_poi_count: rawPois.length,
      dedup_count: deduplicated.length,
      valid_count: pool.restaurants.length,
      complete: spatial.complete3km,
    },
  };
  return {
    ...result,
    cache: {
      key: `${locationCacheKey(location, radius)}:${requestedLayer}`,
      hit: spatial.cacheHits === spatial.queryCount,
      age_ms: cacheAges.length ? Math.max(...cacheAges) : null,
      recall_version: LOCATION_RECALL_VERSION,
    },
  };
}

async function searchAmapLocations(query: string, signal?: AbortSignal): Promise<Array<DecisionLocation & {
  district: string | null;
}>> {
  const key = process.env.AMAP_WEB_SERVICE_KEY;
  if (!key) throw new Error("服务端未配置 AMAP_WEB_SERVICE_KEY");
  const params = new URLSearchParams({
    key,
    keywords: query,
    page_size: "8",
    page_num: "1",
    show_fields: "business",
  });
  const response = await rateLimitedAmapFetch(`https://restapi.amap.com/v5/place/text?${params}`, signal);
  if (!response.ok) throw new Error(`高德地点搜索失败：HTTP ${response.status}`);
  const body = await response.json() as { infocode?: string; info?: string; pois?: JsonObject[] };
  if (body.infocode !== "10000") throw new Error(`高德地点搜索失败：${body.info ?? body.infocode ?? "未知错误"}`);
  return (body.pois ?? []).flatMap((poi) => {
    const coordinate = poiLocation(poi);
    const name = textValue(poi.name);
    if (!coordinate || !name) return [];
    const business = object(poi.business);
    const address = textValue(poi.address);
    const district = textValue(poi.adname) ?? textValue(business.business_area);
    return [{
      source: "amap_poi_search" as const,
      name,
      address,
      lng: coordinate[0],
      lat: coordinate[1],
      coordinateSystem: "gcj02" as const,
      district,
    }];
  });
}

async function mapViewportRestaurants(
  longitude: number,
  latitude: number,
  radius: number,
): Promise<NormalizedPool & { requests: number; cache_hit: boolean; cache_key: string }> {
  const cacheKey = `map-v1:${longitude.toFixed(2)}:${latitude.toFixed(2)}:${Math.round(radius / 500) * 500}`;
  const cached = mapViewportCache.get(cacheKey);
  if (cached && Date.now() - cached.stored_at < 10 * 60 * 1000) {
    return { ...cached.pool, cache_hit: true, cache_key: cacheKey };
  }
  const result = await amapSeedPois(longitude, latitude, radius, 2);
  const deduplicated = withOriginDistance(deduplicatePois(result.pois), {
    lng: longitude,
    lat: latitude,
  }, radius);
  const normalized = await normalizeForPrototype(deduplicated);
  const pool = {
    ...normalized,
    restaurants: normalized.restaurants
      .sort((left, right) => (left.distance ?? Infinity) - (right.distance ?? Infinity))
      .slice(0, 80),
    requests: result.requests,
  };
  mapViewportCache.set(cacheKey, { stored_at: Date.now(), pool });
  return { ...pool, cache_hit: false, cache_key: cacheKey };
}

async function walkingRouteEta(origin: string, destination: string): Promise<{
  distance_meters: number;
  duration_seconds: number;
}> {
  const key = process.env.AMAP_WEB_SERVICE_KEY;
  if (!key) throw new Error("服务端未配置 AMAP_WEB_SERVICE_KEY");
  const params = new URLSearchParams({
    key,
    origin,
    destination,
    show_fields: "cost",
  });
  const response = await rateLimitedAmapFetch(`https://restapi.amap.com/v5/direction/walking?${params}`);
  if (!response.ok) throw new Error(`步行路线请求失败：HTTP ${response.status}`);
  const body = await response.json() as {
    infocode?: string;
    info?: string;
    route?: { paths?: Array<{ distance?: string; cost?: { duration?: string } }> };
  };
  if (body.infocode !== "10000") throw new Error(`步行路线请求失败：${body.info ?? body.infocode ?? "未知错误"}`);
  const path = body.route?.paths?.[0];
  const distance = Number(path?.distance);
  const duration = Number(path?.cost?.duration);
  if (!Number.isFinite(distance) || !Number.isFinite(duration)) throw new Error("步行路线缺少距离或耗时");
  return { distance_meters: distance, duration_seconds: duration };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "http://127.0.0.1:5173",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  });
  response.end(JSON.stringify(body));
}

async function bodyJson(request: IncomingMessage): Promise<unknown> {
  const requestWithBody = request as IncomingMessage & { body?: unknown };
  if (requestWithBody.body !== undefined) {
    if (Buffer.isBuffer(requestWithBody.body)) {
      return JSON.parse(requestWithBody.body.toString("utf8") || "{}");
    }
    if (typeof requestWithBody.body === "string") {
      return JSON.parse(requestWithBody.body || "{}");
    }
    return requestWithBody.body;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function proxyAmapService(url: URL, response: ServerResponse): Promise<void> {
  const securityCode = process.env.AMAP_JS_SECURITY_CODE;
  if (!securityCode) return json(response, 500, { error: "服务端未配置 AMAP_JS_SECURITY_CODE" });
  const relativePath = url.pathname.replace(/^\/_AMapService/, "") || "/";
  const upstreamOrigin = relativePath.startsWith("/v4/map/styles") ? "https://webapi.amap.com" : "https://restapi.amap.com";
  const params = new URLSearchParams(url.searchParams);
  params.set("jscode", securityCode);
  const upstream = await fetch(`${upstreamOrigin}${relativePath}?${params.toString()}`);
  const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
  const cacheControl = upstream.headers.get("cache-control") ?? "private, max-age=300";
  const body = Buffer.from(await upstream.arrayBuffer());
  response.writeHead(upstream.status, {
    "content-type": contentType,
    "cache-control": cacheControl,
    "access-control-allow-origin": "http://127.0.0.1:5173",
  });
  response.end(body);
}

export async function handlePrototypeRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    if (request.method === "OPTIONS") return json(response, 204, {});
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);

    if (request.method === "GET" && url.pathname.startsWith("/_AMapService/")) {
      return await proxyAmapService(url, response);
    }

    if (request.method === "GET" && url.pathname === "/api/test-location") {
      const spatialCache = await readOptionalJson<SpatialPresetCache>(
        "data/sanlitun_spatial_recall_cache.json",
      );
      if (spatialCache) {
        const generatedAt = Date.parse(spatialCache.generated_at);
        const cachedSpatial: SpatialRecallMetadata = {
          ...spatialCache.response.spatial_recall,
          queryCenters: spatialCache.response.spatial_recall.queryCenters.map(
            (query) => ({
              ...query,
              status: "cache_hit",
              requestCount: 0,
              latencyMs: 0,
              error: null,
            }),
          ),
          cacheHits: spatialCache.response.spatial_recall.queryCount,
          requestCount: 0,
        };
        return json(response, 200, {
          ...spatialCache.response,
          location: TEST_LOCATION,
          source: "amap_cached_real_poi",
          requests: 0,
          spatial_recall: cachedSpatial,
          recall: {
            ...spatialCache.response.recall,
            complete_3km: cachedSpatial.complete3km,
            complete: cachedSpatial.complete3km,
          },
          cache: {
            key: locationCacheKey(TEST_LOCATION, 3000),
            hit: true,
            age_ms: Number.isFinite(generatedAt)
              ? Math.max(0, Date.now() - generatedAt)
              : null,
            recall_version: LOCATION_RECALL_VERSION,
          },
        });
      }
      const pool = await cachedTestPool();
      const coverage = recallCoverage(TEST_LOCATION, pool.restaurants.flatMap((restaurant) => {
        const coordinate = restaurant.location?.split(",").map(Number);
        return coordinate?.length === 2 && coordinate.every(Number.isFinite)
          ? [{ lng: coordinate[0], lat: coordinate[1], distance: restaurant.distance }]
          : [];
      }));
      return json(response, 200, {
        location: TEST_LOCATION,
        source: "amap_cached_real_poi",
        requests: 0,
        radius: 3000,
        cache: {
          key: locationCacheKey(TEST_LOCATION, 3000),
          hit: true,
          age_ms: 0,
          recall_version: LOCATION_RECALL_VERSION,
        },
        recall: {
          ...coverage,
          seed_count: 1,
          raw_poi_count: pool.eligibility.raw_unique,
          dedup_count: pool.eligibility.raw_unique,
          valid_count: pool.restaurants.length,
          complete: false,
        },
        spatial_recall: buildSpatialRecallMetadata({
          targetRadius: 3000,
          requestedLayer: "0_500",
          queryCenters: [{
            id: "0_500:legacy-center",
            layer: "0_500",
            bearing: null,
            lng: TEST_LOCATION.lng,
            lat: TEST_LOCATION.lat,
            queryRadius: 3000,
            pages: 9,
            status: "cache_hit",
            requestCount: 0,
            poiCount: pool.eligibility.raw_unique,
            latencyMs: 0,
            error: null,
          }],
        }),
        location_diagnostic: {
          raw_wgs84: null,
          final_gcj02: { lng: TEST_LOCATION.lng, lat: TEST_LOCATION.lat },
          coordinate_conversion: "not_required",
        },
        ...pool,
      });
    }

    if (request.method === "GET" && url.pathname === "/api/map-display-pool") {
      return json(response, 200, await cachedMapDisplayPool());
    }

    if (request.method === "GET" && url.pathname === "/api/location-search") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query.length < 2 || query.length > 80) return json(response, 400, { error: "地点关键词需为 2～80 个字符" });
      return json(response, 200, {
        query,
        locations: await searchAmapLocations(query),
      });
    }

    if (request.method === "GET" && url.pathname === "/api/map-viewport") {
      const longitude = Number(url.searchParams.get("longitude"));
      const latitude = Number(url.searchParams.get("latitude"));
      const radius = Math.min(3000, Math.max(500, Number(url.searchParams.get("radius") ?? 2000)));
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return json(response, 400, { error: "地图视口缺少有效经纬度" });
      return json(response, 200, await mapViewportRestaurants(longitude, latitude, radius));
    }

    if (request.method === "GET" && url.pathname === "/api/route-eta") {
      const origin = url.searchParams.get("origin") ?? "";
      const destination = url.searchParams.get("destination") ?? "";
      const coordinatePattern = /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/;
      if (!coordinatePattern.test(origin) || !coordinatePattern.test(destination)) {
        return json(response, 400, { error: "步行路线缺少有效起终点" });
      }
      return json(response, 200, await walkingRouteEta(origin, destination));
    }

    if (request.method === "GET" && url.pathname === "/api/nearby") {
      const longitude = Number(url.searchParams.get("longitude"));
      const latitude = Number(url.searchParams.get("latitude"));
      const radius = Math.min(3000, Math.max(100, Number(url.searchParams.get("radius") ?? 3000)));
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return json(response, 400, { error: "缺少有效经纬度" });
      const coordinateSystem = url.searchParams.get("coordinate_system") === "gcj02" ? "gcj02" : "wgs84";
      const source = url.searchParams.get("source") ?? (coordinateSystem === "wgs84" ? "browser_geolocation" : "amap_poi_search");
      const [amapLongitude, amapLatitude] = coordinateSystem === "wgs84"
        ? wgs84ToGcj02(longitude, latitude)
        : [longitude, latitude];
      const location: DecisionLocation = {
        source: source === "preset" ? "preset" : source === "amap_poi_search" ? "amap_poi_search" : "browser_geolocation",
        name: (url.searchParams.get("name") ?? "").trim() || (coordinateSystem === "wgs84" ? "我的位置" : "已选位置"),
        address: (url.searchParams.get("address") ?? "").trim() || null,
        lng: amapLongitude,
        lat: amapLatitude,
        coordinateSystem: "gcj02",
      };
      if (!isDecisionLocation(location)) return json(response, 400, { error: "位置结构无效" });
      const requestedLayer = parseSpatialLayer(
        url.searchParams.get("spatial_layer"),
        radius,
        url.searchParams.get("expand") === "full",
      );
      const result = await progressiveNearby(
        location,
        radius,
        requestedLayer,
        url.searchParams.get("refresh") === "1",
      );
      return json(response, 200, {
        location,
        source: "amap_live_poi_v2",
        radius,
        location_diagnostic: {
          raw_wgs84: coordinateSystem === "wgs84" ? { lng: longitude, lat: latitude } : null,
          final_gcj02: { lng: amapLongitude, lat: amapLatitude },
          coordinate_conversion: coordinateSystem === "wgs84" ? "wgs84_to_gcj02" : "not_required",
        },
        ...result,
      });
    }

    if (request.method === "POST" && url.pathname === "/api/next-question") {
      const input = await bodyJson(request);
      if (!isNextQuestionRequest(input)) return json(response, 400, { error: "下一问请求结构无效" });
      return json(response, 200, await selectDeepSeekQuestion(input));
    }

    if (request.method === "POST" && url.pathname === "/api/agent/decide") {
      const input = await bodyJson(request);
      if (!isAgentState(input)) return json(response, 400, { error: "AgentState 请求结构无效" });
      return json(response, 200, await decideDiningAgent(input));
    }

    if (request.method === "POST" && url.pathname === "/api/parse-context") {
      const input = await bodyJson(request);
      if (!isFreeTextParseRequest(input)) return json(response, 400, { error: "自由输入请求结构无效" });
      return json(response, 200, await parseFreeTextContext(input));
    }

    if (request.method === "POST" && url.pathname === "/api/events") {
      const event = await bodyJson(request);
      if (process.env.VERCEL !== "1") {
        await appendFile(LOCAL_EVENT_LOG, `${JSON.stringify(event)}\n`, "utf8");
      }
      return json(response, 202, { ok: true });
    }

    return json(response, 404, { error: "not_found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知服务端错误";
    return json(response, 500, { error: message });
  }
}

if (process.env.VERCEL !== "1") {
  const server = createServer(handlePrototypeRequest);
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Prototype API listening on http://127.0.0.1:${PORT}`);
  });
}
