import type { CSSProperties } from "react";

type FoodStampProps = {
  label?: string;
  className?: string;
  style?: CSSProperties;
};

/**
 * 揭晓印章：番茄红实心 + 倾斜 -6° + 内阴影 + 右上高光。
 * 入场动画由 styles.css 中 `stamp-drop` 关键帧驱动，
 * 通过把 key 与外部 "结果揭晓" 一起重置触发再次播放。
 */
export default function FoodStamp({
  label = "就它了",
  className,
  style,
}: FoodStampProps) {
  return (
    <span
      className={["decision-stamp", className].filter(Boolean).join(" ")}
      style={style}
      aria-label={label}
      role="status"
    >
      <span className="decision-stamp-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
