import { Check } from "lucide-react";
import type { FoodSupplyRailItem, HomeSelectableChip } from "../food-supply-rail.ts";

export default function FoodSupplyRail({
  items,
  selectedLabels,
  disabled,
  onToggle,
}: {
  items: readonly FoodSupplyRailItem[];
  selectedLabels: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (selection: HomeSelectableChip) => void;
}) {
  if (!items.length) return null;

  return (
    <div className="food-supply-rail" aria-label="附近主要餐饮供给">
      {items.map((item) => {
        const selected = selectedLabels.has(item.label);
        return (
          <button
            className={`food-supply-item${selected ? " is-selected" : ""}`}
            key={item.category_key}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onToggle(item.selection)}
          >
            <span className="food-supply-image">
              <img src={item.asset_src} alt={item.asset_alt} decoding="async" />
              <span className="food-supply-check" aria-hidden="true"><Check size={13} /></span>
            </span>
            <span className="food-supply-meta">
              <strong>{item.label}</strong>
              <small>附近 {item.count} 家</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
