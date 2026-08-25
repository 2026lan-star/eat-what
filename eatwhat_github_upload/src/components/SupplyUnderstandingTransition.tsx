import { ArrowRight, Check, MapPin, Utensils } from "lucide-react";
import type { CSSProperties } from "react";
import {
  SUPPLY_FOOD_ASSETS,
  buildFoodSupplyRail,
} from "../food-supply-rail.ts";
import { supplyResultJudgement } from "../supply-understanding-copy.ts";
import type {
  ResolvedLocationContext,
  SupplySnapshot,
} from "../supply-snapshot.ts";

export type SupplyUnderstandingPhase =
  | "idle"
  | "locating"
  | "recalling"
  | "summarizing"
  | "ready_await_confirm"
  | "confirmed";

export default function SupplyUnderstandingTransition({
  phase,
  snapshot,
  location,
  pendingLocationName,
  mealPeriodLabel,
  onConfirm,
}: {
  phase: Exclude<SupplyUnderstandingPhase, "idle" | "confirmed">;
  snapshot: SupplySnapshot | null;
  location: ResolvedLocationContext | null;
  pendingLocationName: string;
  mealPeriodLabel: string;
  onConfirm: () => void;
}) {
  const topClusters = snapshot?.categoryDistribution.map((item) => ({
    key: item.category,
    label: item.label,
    count: item.count,
  })) ?? [];
  const visualItems = snapshot
    ? buildFoodSupplyRail(topClusters)
    : [];
  const images = visualItems.length
    ? visualItems.map((item) => item.asset_src)
    : [
      SUPPLY_FOOD_ASSETS.chinese_hot_dish.src,
      SUPPLY_FOOD_ASSETS.hotpot.src,
      SUPPLY_FOOD_ASSETS.ramen.src,
    ];

  const isReady = phase === "ready_await_confirm";
  const displayLocation = (location?.displayName || pendingLocationName || "当前位置")
    .replace(/^北京/u, "");
  const title = phase === "locating"
    ? "正在确认你附近的位置…"
    : phase === "recalling"
      ? "正在看看附近现在有什么可以吃…"
      : snapshot?.supplyQuality === "poor" && snapshot.expandedRange
        ? "附近选择不算多，正在扩大范围"
        : `找到附近 ${snapshot?.rawSupplyCount ?? 0} 家餐饮供给`;

  const detail = phase === "locating"
    ? "拿到位置后，我会先看真实供给"
    : phase === "recalling"
      ? `已定位 · ${pendingLocationName || "当前位置"}附近`
      : "正在排除太远、未营业和当前不适合的选择";

  return (
    <section
      className={`supply-understanding-screen is-${phase}`}
      aria-live="polite"
      aria-label={isReady ? "附近餐饮供给理解结果" : "正在理解附近餐饮供给"}
    >
      <div className="supply-understanding-visual" aria-hidden="true">
        {images.slice(0, 3).map((src, index) => (
          <img src={src} alt="" key={`${src}-${index}`} style={{ "--supply-image-index": index } as CSSProperties} />
        ))}
        <div className="supply-understanding-scrim" />
      </div>

      {isReady && snapshot && location
        ? <div className="supply-result-card">
          <header className="supply-result-header">
            <span className="supply-insight-state"><Check size={14} /> 附近已经看明白了</span>
            <h1>附近吃什么，我已经帮你看过了</h1>
            <p><MapPin size={14} /> {displayLocation} · {mealPeriodLabel}</p>
          </header>

          <div className="supply-result-body">
            <p className="supply-result-recall">
              帮你看了附近 <strong>{snapshot.rawSupplyCount}</strong> 家餐饮供给
            </p>
            <p className="supply-result-primary">
              其中 <strong>{snapshot.eligibleSupplyCount} 家</strong> 现在适合选择
            </p>
            <p className="supply-result-distance">
              <MapPin size={14} /> 1km 内 {snapshot.within1kmCount} 家
            </p>
            <div className="supply-insight-clusters" aria-label="附近主要品类">
              {snapshot.categoryDistribution.slice(0, 4).map((item) => (
                <span key={item.category}>{item.label} {item.count}家</span>
              ))}
            </div>
            <p className={`supply-result-judgement${snapshot.supplyQuality === "poor" ? " is-sparse" : ""}`}>
              {supplyResultJudgement({
                sparse: snapshot.supplyQuality === "poor",
                expandedRange: snapshot.expandedRange,
              })}
            </p>
          </div>

          <button className="button primary supply-confirm-button" onClick={onConfirm}>
            我知道了 <ArrowRight size={18} />
          </button>
        </div>
        : <div className="supply-insight-card">
          <span className="supply-insight-state">
            <Utensils size={14} /> 正在理解附近
          </span>
          <h1>{title}</h1>
          <p>{detail}</p>

          {snapshot && phase === "summarizing" && (
            <>
              <div className="supply-insight-facts">
                <span><strong>{snapshot.eligibleSupplyCount}</strong> 家适合现在</span>
                <span><strong>{snapshot.within1kmCount}</strong> 家在 1km 内</span>
              </div>
              <div className="supply-insight-clusters">
                {snapshot.categoryDistribution.slice(0, 4).map((item) => (
                  <span key={item.category}>{item.label} {item.count}</span>
                ))}
              </div>
              {snapshot.supplyQuality === "poor" && snapshot.expandedRange && (
                <p className="supply-insight-range">
                  <MapPin size={14} /> 正在往更远一点看到 3km
                </p>
              )}
            </>
          )}
        </div>}
    </section>
  );
}
