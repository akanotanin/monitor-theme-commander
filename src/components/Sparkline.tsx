/**
 * 迷你走势线：卡片、悬停卡、值更摘要用。不画坐标轴，只给形状。
 * 数据里的 null 会断开线段（没有读数的地方不能连成一条假趋势）。
 */
import { useId } from "react"
import { cx } from "../lib/cx.ts"
import type { SealTone } from "./Seal.tsx"

export interface SparklineProps {
  /** 按时间从旧到新。 */
  values: Array<number | null>
  height?: number
  tone?: SealTone | "ready" | "warn" | "alert" | "offline"
  /** 画一条淡淡的面积。 */
  area?: boolean
  className?: string
  /** 读屏文案（默认不播报）。 */
  label?: string
}

export function Sparkline({ values, height = 26, tone = "brass", area, className, label }: SparklineProps) {
  const id = useId().replace(/[:]/g, "")
  const width = 100
  const points: Array<[number, number]> = []
  let min = Infinity
  let max = -Infinity
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue
    if (value < min) min = value
    if (value > max) max = value
  }
  const span = max - min || 1
  let index = 0
  const step = values.length > 1 ? width / (values.length - 1) : width
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) {
      index += 1
      continue
    }
    const x = index * step
    const y = height - 2 - ((value - min) / span) * (height - 4)
    points.push([x, y])
    index += 1
  }
  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")
  const areaPath = points.length > 1 ? `${line} L${points[points.length - 1][0].toFixed(1)} ${height} L${points[0][0].toFixed(1)} ${height} Z` : ""

  return (
    <svg
      className={cx("sparkline", className)}
      data-tone={tone}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {area && areaPath ? (
        <>
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={areaPath} fill={`url(#spark-${id})`} stroke="none" />
        </>
      ) : null}
      <path className="sparkline-line" d={line} fill="none" stroke="currentColor" strokeWidth="1.4" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}
