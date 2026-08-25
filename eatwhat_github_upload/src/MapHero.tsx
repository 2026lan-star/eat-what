import { useEffect, useRef, useState } from "react";
import { load as loadAmap } from "@amap/amap-jsapi-loader";
import { ArrowLeft, LocateFixed, MapPin, Utensils } from "lucide-react";
import { mapZoomLevel, selectMapDisplayItems, type MapDisplayPool, type MapDisplayRestaurant } from "./map-display-pool.ts";
import { foodPhotoForRestaurant } from "./prototype/food-photo-quality.ts";
import { haversineMeters } from "./prototype/location.ts";
import type { PoiResponse, PrototypeRestaurant } from "./prototype/types.ts";

declare global {
  interface Window {
    _AMapSecurityConfig?: { serviceHost?: string };
  }
}

type MapState = "locating" | "ready" | "fallback" | "error";

type MarkerBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

const DISTRICT_MARKER_WIDTH = 60;
const DISTRICT_MARKER_HEIGHT = 34;
const DISTRICT_MARKER_GAP = 4;

function coordinates(restaurant: PrototypeRestaurant): [number, number] | null {
  const [longitude, latitude] = (restaurant.location ?? "").split(",").map(Number);
  return Number.isFinite(longitude) && Number.isFinite(latitude) ? [longitude, latitude] : null;
}

function spatiallyThinRestaurants(
  restaurants: PrototypeRestaurant[],
  minimumDistanceMeters: number,
  limit: number,
): PrototypeRestaurant[] {
  const selected: Array<{ restaurant: PrototypeRestaurant; position: [number, number] }> = [];
  for (const restaurant of restaurants) {
    const position = coordinates(restaurant);
    if (!position) continue;
    const hasRoom = selected.every((item) =>
      haversineMeters(position[0], position[1], item.position[0], item.position[1]) >= minimumDistanceMeters);
    if (!hasRoom) continue;
    selected.push({ restaurant, position });
    if (selected.length >= limit) break;
  }
  return selected.map((item) => item.restaurant);
}

function overlaps(left: MarkerBounds, right: MarkerBounds): boolean {
  return !(
    left.right + DISTRICT_MARKER_GAP <= right.left
    || right.right + DISTRICT_MARKER_GAP <= left.left
    || left.bottom + DISTRICT_MARKER_GAP <= right.top
    || right.bottom + DISTRICT_MARKER_GAP <= left.top
  );
}

function districtMarkerOffset(
  map: AMap.Map,
  position: [number, number],
  occupied: MarkerBounds[],
): [number, number] {
  const anchor = map.lngLatToContainer(position);
  const container = map.getContainer();
  const candidates: Array<[number, number]> = [
    [-30, -17],
    [-30, -55],
    [-30, 21],
    [8, -17],
    [-68, -17],
    [8, -55],
    [-68, -55],
    [8, 21],
    [-68, 21],
    [46, -55],
    [-106, -55],
    [46, 21],
    [-106, 21],
    [-30, -89],
    [-30, 55],
    [46, -89],
    [-106, -89],
    [46, 55],
    [-106, 55],
  ];
  const safeArea = {
    left: 8,
    top: 88,
    right: container.clientWidth - 8,
    bottom: container.clientHeight - 72,
  };

  for (const [offsetX, offsetY] of candidates) {
    const bounds = {
      left: anchor.getX() + offsetX,
      top: anchor.getY() + offsetY,
      right: anchor.getX() + offsetX + DISTRICT_MARKER_WIDTH,
      bottom: anchor.getY() + offsetY + DISTRICT_MARKER_HEIGHT,
    };
    const insideSafeArea = bounds.left >= safeArea.left
      && bounds.top >= safeArea.top
      && bounds.right <= safeArea.right
      && bounds.bottom <= safeArea.bottom;
    if (insideSafeArea && occupied.every((item) => !overlaps(bounds, item))) {
      occupied.push(bounds);
      return [offsetX, offsetY];
    }
  }

  const fallback: [number, number] = [-30, -17];
  occupied.push({
    left: anchor.getX() + fallback[0],
    top: anchor.getY() + fallback[1],
    right: anchor.getX() + fallback[0] + DISTRICT_MARKER_WIDTH,
    bottom: anchor.getY() + fallback[1] + DISTRICT_MARKER_HEIGHT,
  });
  return fallback;
}

function districtContent(name: string, count: number, cached: boolean): HTMLElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `amap-district-marker${cached ? "" : " is-seed-only"}`;
  element.setAttribute("aria-label", `查看${name}餐厅，约${count}家`);
  const title = document.createElement("strong");
  title.textContent = name;
  const detail = document.createElement("span");
  detail.textContent = String(count);
  element.append(title, detail);
  return element;
}

function restaurantContent(restaurant: MapDisplayRestaurant | PrototypeRestaurant, currentArea: boolean): HTMLElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `amap-compact-food-marker${currentArea ? " is-current-area" : ""}`;
  element.setAttribute("aria-label", `查看 ${restaurant.name}`);
  const imageUrl = foodPhotoForRestaurant(restaurant)?.url ?? restaurant.photo_url;
  if (imageUrl) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = "";
    image.onerror = () => {
      image.remove();
      element.textContent = "餐";
    };
    element.append(image);
  } else {
    element.textContent = "餐";
  }
  return element;
}

function infoContent(restaurant: PrototypeRestaurant): HTMLElement {
  const card = document.createElement("div");
  card.className = "amap-restaurant-info";
  const title = document.createElement("strong");
  title.textContent = restaurant.name;
  const facts = document.createElement("div");
  const rating = restaurant.rating === null ? "评分待确认" : `★ ${restaurant.rating.toFixed(1)}`;
  const cost = restaurant.cost === null ? "人均待确认" : `人均 ¥${Math.round(restaurant.cost)}`;
  const distance = restaurant.distance === null ? "距离待确认" : restaurant.distance < 1000 ? `${restaurant.distance}m` : `${(restaurant.distance / 1000).toFixed(1)}km`;
  facts.textContent = `${rating} · ${cost} · ${distance}`;
  card.append(title, facts);
  return card;
}

export default function MapHero({
  pool,
  displayPool,
  state,
  onClose,
}: {
  pool: PoiResponse | null;
  displayPool: MapDisplayPool | null;
  state: MapState;
  onClose: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMap.Map | null>(null);
  const overlayRef = useRef<AMap.Marker[]>([]);
  const [mapError, setMapError] = useState("");
  const [zoom, setZoom] = useState(pool ? 14.8 : 11);
  const showBeijingLegend = !pool || haversineMeters(
    116.4074,
    39.9042,
    pool.location.lng,
    pool.location.lat,
  ) < 100_000;

  useEffect(() => {
    if (!containerRef.current || !displayPool || !import.meta.env.VITE_AMAP_JS_API_KEY) return;
    let disposed = false;
    window._AMapSecurityConfig = { serviceHost: `${window.location.origin}/_AMapService` };

    void loadAmap({
      key: import.meta.env.VITE_AMAP_JS_API_KEY,
      version: "2.0",
      plugins: ["AMap.Scale", "AMap.ToolBar"],
    }).then((AMapApi: typeof AMap) => {
      if (disposed || !containerRef.current) return;
      const initialCenter: [number, number] = pool
        ? [pool.location.lng, pool.location.lat]
        : [116.4074, 39.9042];
      const showBeijingDisplay = !pool || haversineMeters(
        116.4074,
        39.9042,
        pool.location.lng,
        pool.location.lat,
      ) < 100_000;
      const map = new AMapApi.Map(containerRef.current, {
        center: initialCenter,
        zoom: pool ? 14.8 : 11,
        mapStyle: "amap://styles/whitesmoke",
        features: ["bg", "road", "building", "point"],
        viewMode: "2D",
        showLabel: true,
      });
      const Scale = (AMapApi as typeof AMap & { Scale: new (options: { position: string }) => AMap.Control }).Scale;
      const ToolBar = (AMapApi as typeof AMap & { ToolBar: new (options: { position: { top: string; right: string } }) => AMap.Control }).ToolBar;
      map.addControl(new Scale({ position: "LB" }));
      map.addControl(new ToolBar({ position: { top: "88px", right: "14px" } }));
      const infoWindow = new AMapApi.InfoWindow({ isCustom: true, offset: new AMapApi.Pixel(0, -28) });
      let viewportRestaurants: PrototypeRestaurant[] = [];
      let viewportTimer: number | null = null;
      let viewportController: AbortController | null = null;
      let viewportGeneration = 0;

      const renderMarkers = () => {
        if (overlayRef.current.length) map.remove(overlayRef.current);
        overlayRef.current = [];
        infoWindow.close();
        const currentZoom = map.getZoom();
        setZoom(currentZoom);
        const level = mapZoomLevel(currentZoom);
        const overlays: AMap.Marker[] = [];

        if (level === "city" && showBeijingDisplay) {
          const occupied: MarkerBounds[] = [];
          for (const district of displayPool.districts) {
            const position: [number, number] = [district.longitude, district.latitude];
            const [offsetX, offsetY] = districtMarkerOffset(map, position, occupied);
            const marker = new AMapApi.Marker({
              position,
              content: districtContent(district.name, district.restaurant_count, district.cache_status === "cached"),
              offset: new AMapApi.Pixel(offsetX, offsetY),
              zIndex: district.cache_status === "cached" ? 140 : 100,
            });
            marker.on("click", () => map.setZoomAndCenter(14, [district.longitude, district.latitude]));
            overlays.push(marker);
          }
        } else {
          const mapCenter = map.getCenter();
          const displayItems = showBeijingDisplay && level === "district"
            ? selectMapDisplayItems(displayPool, currentZoom)
              .filter((item) => {
                if (item.kind !== "restaurant") return false;
                const position = coordinates(item.restaurant);
                return position && haversineMeters(mapCenter.getLng(), mapCenter.getLat(), position[0], position[1]) <= 8000;
              })
              .slice(0, 40)
            : [];
          const displayIds = new Set<string>();
          for (const item of displayItems) {
            if (item.kind !== "restaurant") continue;
            const position = coordinates(item.restaurant);
            if (!position) continue;
            displayIds.add(item.restaurant.id);
            const marker = new AMapApi.Marker({
              position,
              content: restaurantContent(item.restaurant, false),
              offset: new AMapApi.Pixel(-25, -25),
              zIndex: 120,
            });
            marker.on("click", () => {
              infoWindow.setContent(infoContent(item.restaurant));
              infoWindow.open(map, position);
            });
            overlays.push(marker);
          }

          if (level === "district" && showBeijingDisplay) {
            for (const district of displayPool.districts.filter((item) => item.cache_status !== "cached")) {
              const marker = new AMapApi.Marker({
                position: [district.longitude, district.latitude],
                content: districtContent(district.name, district.restaurant_count, false),
                offset: new AMapApi.Pixel(-30, -14),
                zIndex: 90,
              });
              marker.on("click", () => map.setZoomAndCenter(15.5, [district.longitude, district.latitude]));
              overlays.push(marker);
            }
          }

          const currentAreaById = new Map<string, PrototypeRestaurant>();
          for (const restaurant of [...(pool?.restaurants ?? []), ...viewportRestaurants]) {
            currentAreaById.set(restaurant.id, restaurant);
          }
          if (currentAreaById.size) {
            const markerLimit = level === "street" ? 80 : 20;
            const minimumDistance = level === "street"
              ? currentZoom >= 16 ? 70 : currentZoom >= 15 ? 140 : 260
              : 300;
            const markerRestaurants = spatiallyThinRestaurants(
              [...currentAreaById.values()]
              .filter((item) => !displayIds.has(item.id) && coordinates(item))
              .sort((left, right) => (left.distance ?? Infinity) - (right.distance ?? Infinity)),
              minimumDistance,
              markerLimit,
            );
            for (const restaurant of markerRestaurants) {
              const position = coordinates(restaurant) as [number, number];
              const marker = new AMapApi.Marker({
                position,
                content: restaurantContent(restaurant, true),
                offset: new AMapApi.Pixel(-25, -25),
                zIndex: 150,
              });
              marker.on("click", () => {
                infoWindow.setContent(infoContent(restaurant));
                infoWindow.open(map, position);
              });
              overlays.push(marker);
            }
          }
        }

        map.add(overlays);
        overlayRef.current = overlays;
      };

      const loadViewport = () => {
        const currentZoom = map.getZoom();
        if (currentZoom <= 14.5) return;
        if (viewportTimer !== null) window.clearTimeout(viewportTimer);
        viewportTimer = window.setTimeout(() => {
          viewportController?.abort();
          viewportController = new AbortController();
          const generation = viewportGeneration + 1;
          viewportGeneration = generation;
          const center = map.getCenter();
          const params = new URLSearchParams({
            longitude: String(center.getLng()),
            latitude: String(center.getLat()),
            radius: currentZoom >= 16 ? "1200" : "2200",
          });
          void fetch(`/api/map-viewport?${params}`, { signal: viewportController.signal })
            .then(async (response) => {
              const body = await response.json() as { restaurants?: PrototypeRestaurant[]; error?: string };
              if (!response.ok) throw new Error(body.error ?? "地图视口加载失败");
              if (generation !== viewportGeneration) return;
              viewportRestaurants = body.restaurants ?? [];
              renderMarkers();
            })
            .catch((error: unknown) => {
              if (error instanceof DOMException && error.name === "AbortError") return;
              setMapError(error instanceof Error ? error.message : "地图视口加载失败");
            });
        }, 360);
      };

      map.on("zoomend", () => {
        renderMarkers();
        loadViewport();
      });
      map.on("moveend", () => {
        setZoom(map.getZoom());
        loadViewport();
      });
      map.on("click", () => infoWindow.close());
      renderMarkers();
      loadViewport();
      mapRef.current = map;
      setMapError("");

      const originalDestroy = map.destroy.bind(map);
      map.destroy = () => {
        if (viewportTimer !== null) window.clearTimeout(viewportTimer);
        viewportController?.abort();
        originalDestroy();
      };
    }).catch((error: unknown) => {
      if (!disposed) setMapError(error instanceof Error ? error.message : "地图加载失败");
    });

    return () => {
      disposed = true;
      mapRef.current?.destroy();
      mapRef.current = null;
      overlayRef.current = [];
    };
  }, [displayPool, pool]);

  const level = mapZoomLevel(zoom);
  return (
    <section className="map-explorer" aria-label={`${pool?.location.name ?? "北京"}餐厅探索地图`}>
      <div className="map-explorer-toolbar">
        <button className="icon-button" onClick={onClose} aria-label="返回首页"><ArrowLeft size={20} /></button>
        <div>
          <strong>{pool?.location.name ?? "北京"}美食地图</strong>
          <span>{level === "city" ? "城市商圈" : level === "district" ? "附近代表餐厅" : "街区真实餐厅"}</span>
        </div>
        <span className="map-zoom-readout">Z {zoom.toFixed(1)}</span>
      </div>
      <div className="map-explorer-canvas" ref={containerRef} />
      <div className="map-explorer-legend">
        <span><i className="legend-current" /> 当前区域餐厅</span>
        {showBeijingLegend && <span><i className="legend-display" /> 地图展示池</span>}
        {showBeijingLegend && <span><MapPin size={13} /> {displayPool?.districts.length ?? 0} 个商圈</span>}
      </div>
      {!displayPool && <div className="map-loading" role="status"><LocateFixed size={23} /><strong>正在准备餐厅地图</strong></div>}
      {state === "fallback" && !mapError && <div className="map-mode-badge">当前推荐使用三里屯缓存</div>}
      {mapError && <div className="map-error"><Utensils size={24} /><strong>地图暂时不可用</strong><span>{mapError}</span></div>}
    </section>
  );
}
