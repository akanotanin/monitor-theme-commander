/**
 * 战备环：一个 0–100 的圆环读数（档案、编成卡用）。纯 SVG，无动画依赖。
 * 环的起点在 12 点方向；null 显示虚线空环（表示「无读数」而不是 0）。
 */
import { cx } from "../lib/cx.ts"
import { ratioTone } from "./Meter.tsx"
import type { SealTone } from "./Seal.tsx"

export interface RingProps {
  /** 0–100；null = 无读数。 */
  value: number | null
  size?: number
  strokeWidth?: number
  /** 环内文字（默认显示数值）。 */
  label?: string
  tone?: SealTone | "ready" | "warn" | "alert" | "offline"
  className?: string
}

export function Ring({ value, size = 54, strokeWidth = 3, label, tone, className }: RingProps) {
  const safe = value == null ? null : Math.max(0, Math.min(100, value))
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const filled = safe == null ? 0 : (safe / 100) * circumference
  const resolvedTone = tone ?? ratioTone(safe, 60, 36)
  return (
    <span
      className={cx("ring", className)}
      data-tone={resolvedTone}
      data-empty={safe == null ? "true" : "false"}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={strokeWidth} />
        <circle
          className="ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={`${filled} ${circumference - filled}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="ring-text tnum">
        <strong>{label ?? (safe == null ? "—" : safe)}</strong>
        {label ? null : <em>战备</em>}
      </span>
    </span>
  )
}
