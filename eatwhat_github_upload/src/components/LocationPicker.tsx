import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, LocateFixed, MapPin, Search, X } from "lucide-react";
import testLocations from "../../config/test-locations.json";
import type { DecisionLocation, LocationPermissionState, LocationState } from "../prototype/location.ts";

type LocationSearchResult = DecisionLocation & {
  district: string | null;
};

const QUICK_PRESET_IDS = [
  "beijing-sanlitun",
  "beijing-cbd",
  "beijing-wangjing",
  "beijing-zhongguancun",
];

const QUICK_PRESETS: DecisionLocation[] = testLocations.locations
  .filter((location) => QUICK_PRESET_IDS.includes(location.id))
  .map((location) => ({
    source: "preset",
    name: `${location.city}${location.name}`,
    address: location.address,
    lng: location.lng,
    lat: location.lat,
    coordinateSystem: "gcj02",
  }));

export default function LocationPicker({
  open,
  currentLocation,
  locationState,
  permissionState,
  switching,
  switchError,
  onClose,
  onUseCurrent,
  onSelect,
}: {
  open: boolean;
  currentLocation: DecisionLocation | null;
  locationState: LocationState;
  permissionState: LocationPermissionState;
  switching: boolean;
  switchError: string;
  onClose: () => void;
  onUseCurrent: () => void;
  onSelect: (location: DecisionLocation) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LocationSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => inputRef.current?.focus(), 120);
  }, [open]);

  useEffect(() => {
    const normalized = query.trim();
    if (!open || normalized.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError("");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");
      void fetch(`/api/location-search?q=${encodeURIComponent(normalized)}`, { signal: controller.signal })
        .then(async (response) => {
          const body = await response.json() as { locations?: LocationSearchResult[]; error?: string };
          if (!response.ok) throw new Error(body.error ?? "地点搜索失败");
          setResults(body.locations ?? []);
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setResults([]);
          setSearchError(error instanceof Error ? error.message : "地点搜索失败");
        })
        .finally(() => setSearching(false));
    }, 320);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const currentLocationHint = useMemo(() => {
    if (locationState === "locating") return "正在获取浏览器位置";
    if (permissionState === "denied") return "请先在浏览器网站设置中允许位置权限";
    return "使用浏览器提供的实时位置";
  }, [locationState, permissionState]);

  if (!open) return null;
  return <div className="location-sheet-layer" role="presentation" onMouseDown={(event) => {
    if (event.currentTarget === event.target && !switching) onClose();
  }}>
    <section className="location-sheet" role="dialog" aria-modal="true" aria-labelledby="location-sheet-title">
      <header>
        <div>
          <p className="eyebrow">切换位置</p>
          <h2 id="location-sheet-title">选择吃饭的位置</h2>
        </div>
        <button className="icon-button" onClick={onClose} disabled={switching} aria-label="关闭位置选择"><X size={20} /></button>
      </header>

      <label className="location-search">
        <Search size={18} />
        <input
          ref={inputRef}
          name="location_search"
          aria-label="搜索吃饭地点"
          value={query}
          onChange={(event) => setQuery(event.target.value.slice(0, 80))}
          placeholder="搜索商圈、地标、写字楼、商场"
          autoComplete="off"
        />
        {searching && <span className="location-searching">搜索中</span>}
      </label>

      {query.trim().length >= 2 && <div className="location-search-results" aria-live="polite">
        {searchError && <p className="inline-error">{searchError}</p>}
        {!searching && !searchError && results.length === 0 && <p className="location-empty">没有找到匹配地点，换个关键词试试。</p>}
        {results.map((location) => <button
          key={`${location.name}:${location.lng},${location.lat}`}
          className="location-result"
          disabled={switching}
          onClick={() => onSelect(location)}
        >
          <MapPin size={17} />
          <span><strong>{location.name}</strong><small>{[location.district, location.address].filter(Boolean).join(" · ") || "地址待确认"}</small></span>
          <ChevronRight size={17} />
        </button>)}
      </div>}

      {query.trim().length < 2 && <>
        <div className="location-sheet-section">
          <p>当前位置</p>
          <button className="location-result" disabled={switching || locationState === "locating"} onClick={onUseCurrent}>
            <LocateFixed size={18} />
            <span><strong>使用我的当前位置</strong><small>{currentLocationHint}</small></span>
            <ChevronRight size={17} />
          </button>
        </div>

        {currentLocation && <div className="location-sheet-section">
          <p>当前选择</p>
          <button className="location-result" disabled>
            <MapPin size={17} />
            <span><strong>{currentLocation.name}</strong><small>{currentLocation.address ?? "地址待确认"}</small></span>
          </button>
        </div>}

        <div className="location-sheet-section">
          <p>快捷地点</p>
          <div className="location-preset-grid">
            {QUICK_PRESETS.map((location) => <button
              key={location.name}
              disabled={switching}
              onClick={() => onSelect(location)}
            >{location.name.replace("北京", "")}</button>)}
          </div>
        </div>
      </>}

      {(switching || switchError) && <div className={`location-switch-status${switchError ? " is-error" : ""}`} role="status">
        {switching ? "正在看看附近有什么好吃的…" : switchError}
      </div>}
    </section>
  </div>;
}
