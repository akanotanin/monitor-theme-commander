/**
 * 读数条：标签 + 数值 + 占用横条 + 警戒刻度。
 *
 * 刻度线画在 75 / 90 处 —— 与 status.ts 的警戒/危急阈值一致，指挥的人不用记数字。
 * value 为 null 时不画条，显示「—」：宁可不显示，也不把缺失画成 0。
 */
import { cx } from "../lib/cx.ts"
import type { SealTone } from "./Seal.tsx"

export type MeterTone = SealTone | "ready" | "warn" | "alert" | "offline"

/** 占用率 → 色调（与状态判定同口径）。 */
export function ratioTone(value: number | null, warn = 75, alert = 90): MeterTone {
  if (value == null) return "ink"
  if (value >= alert) return "alert"
  if (value >= warn) return "warn"
  return "ready"
}

export interface MeterProps {
  label: string
  /** 0–100 的占用率；null = 无数据。 */
  value: number | null
  /** 右侧显示的文本，默认 `${value}%`。 */
  valueText?: string
  /** 附加说明（容量、速率等）。 */
  hint?: string
  tone?: MeterTone
  warn?: number
  alert?: number
  compact?: boolean
  className?: string
}

export function Meter({ label, value, valueText, hint, tone, warn = 75, alert = 90, compact, className }: MeterProps) {
  const safe = value == null ? null : Math.max(0, Math.min(100, value))
  const resolvedTone = tone ?? ratioTone(safe, warn, alert)
  return (
    <div className={cx("meter", compact && "meter-compact", className)} data-tone={resolvedTone}>
      <div className="meter-head">
        <span className="meter-label">{label}</span>
        <span className="meter-value tnum">{valueText ?? (safe == null ? "—" : `${safe.toFixed(1)}%`)}</span>
      </div>
      <div className="meter-track" role="presentation" aria-hidden="true">
        <span className="meter-fill" style={safe == null ? undefined : { width: `${safe}%` }} data-empty={safe == null ? "true" : "false"} />
        <i className="meter-tick" style={{ left: `${warn}%` }} />
        <i className="meter-tick meter-tick-alert" style={{ left: `${alert}%` }} />
      </div>
      {hint ? <p className="meter-hint">{hint}</p> : null}
    </div>
  )
}
