/**
 * 五档柱状图（战报「负载分布」）：每档一根柱 + 计数，纯 SVG。
 * 计数为 0 的档也画空轨道 —— 指挥的人要看到「这一档确实没人」。
 */
import type { ReactNode } from "react"
import { cx } from "../../lib/cx.ts"
import { ChartEmpty } from "./ChartFrame.tsx"
import { TONE_COLOR, useChartWidth, type ChartTone } from "./chartUtils.ts"

export interface BucketDatum {
  label: string
  value: number
  tone?: ChartTone
}

export interface BucketChartProps {
  buckets: BucketDatum[]
  height?: number
  /** 读屏摘要，例如「在线阵地 CPU 负载分布，共 11 处」。 */
  ariaLabel: string
  emptyTitle?: string
  emptyHint?: ReactNode
  testId?: string
  className?: string
}

export function BucketChart({
  buckets,
  height = 150,
  ariaLabel,
  emptyTitle = "暂无数据",
  emptyHint,
  testId,
  className,
}: BucketChartProps) {
  const { ref, width } = useChartWidth()
  const hasValue = buckets.length > 0
  const pad = { top: 18, right: 8, bottom: 24, left: 8 }
  const plotWidth = Math.max(20, width - pad.left - pad.right)
  const plotHeight = Math.max(20, height - pad.top - pad.bottom)
  const max = Math.max(1, ...buckets.map((bucket) => Math.max(0, bucket.value)))
  const slot = buckets.length > 0 ? plotWidth / buckets.length : plotWidth
  const barWidth = Math.max(8, Math.min(34, slot * 0.52))

  return (
    <div
      ref={ref}
      className={cx("chart-bucket", className)}
      data-testid={testId}
      role="img"
      aria-label={ariaLabel}
      style={{ height }}
    >
      {!hasValue ? (
        <ChartEmpty title={emptyTitle} hint={emptyHint} />
      ) : width === 0 ? (
        <span className="chart-void" aria-hidden="true" />
      ) : (
        <svg width={width} height={height} className="chart-svg" aria-hidden="true" focusable="false">
          <line
            className="chart-gridline"
            x1={pad.left}
            x2={width - pad.right}
            y1={pad.top + plotHeight}
            y2={pad.top + plotHeight}
          />
          {buckets.map((bucket, index) => {
            const tone = bucket.tone ?? "brass"
            const barHeight = (Math.max(0, bucket.value) / max) * plotHeight
            const x = pad.left + slot * index + (slot - barWidth) / 2
            const y = pad.top + plotHeight - barHeight
            return (
              <g key={bucket.label} style={{ color: TONE_COLOR[tone] }}>
                <rect
                  className="chart-bucket-track"
                  x={x}
                  y={pad.top}
                  width={barWidth}
                  height={plotHeight}
                />
                <rect x={x} y={y} width={barWidth} height={Math.max(0, barHeight)} fill="currentColor" />
                <text className="chart-bar-value tnum" x={x + barWidth / 2} y={Math.max(10, y - 5)} textAnchor="middle">
                  {bucket.value}
                </text>
                <text className="chart-axis-text" x={x + barWidth / 2} y={height - 6} textAnchor="middle">
                  {bucket.label}
                </text>
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}
