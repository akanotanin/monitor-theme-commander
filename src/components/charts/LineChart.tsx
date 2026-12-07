/**
 * 折线 / 面积图（单 y 轴、多序列）—— 档案历史曲线与战报速率图共用。
 *
 * 特点：
 * - 纯 SVG（1px 线 + 0.5 网格），颜色只走 tokens.css；
 * - hover / 键盘（← → Home End）出十字线与 tooltip，tooltip 是绝对定位 DOM；
 * - 数值里的 null 会断开线段；没有读数时说「无历史档案」，不画一条假的平线。
 */
import { useId, useMemo, useState } from "react"
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react"
import { cx } from "../../lib/cx.ts"
import { ChartEmpty } from "./ChartFrame.tsx"
import {
  TICK_FRACTIONS,
  TONE_COLOR,
  areaPath,
  axisTickTarget,
  clamp,
  niceMax,
  pickTickIndexes,
  polylinePath,
  runsOf,
  useChartWidth,
  type ChartTone,
} from "./chartUtils.ts"

export interface LineSeries {
  /** 图例/tooltip 里的序列名。 */
  label: string
  /** 与 labels 等长；null = 该时刻没有读数。 */
  values: Array<number | null>
  tone?: ChartTone
  /** 是否画淡色面积（默认不画）。 */
  area?: boolean
  /** 虚线（参考线用）。 */
  dashed?: boolean
}

export interface LineChartProps {
  /** x 轴时刻文案，与点等长。 */
  labels: string[]
  /**
   * x 轴的真实时刻（epoch ms），与点等长。
   *
   * 给了就按时间比例排布：断线/停更期间的点距会被拉开，露出的空档就是「那段时间没数据」。
   * 不给则按索引等距（历史曲线接口已经按 hours 分桶，等距是它的正确语义）。
   */
  xTimes?: number[]
  series: LineSeries[]
  /** y 轴下限，默认 0。 */
  min?: number
  /** y 轴上限；不传按数据自动取整。 */
  max?: number
  height?: number
  /** tooltip 里的数值格式。 */
  format?: (value: number) => string
  /** y 轴刻度格式（默认取整）。 */
  formatAxis?: (value: number) => string
  /** 读屏摘要（role="img" 的 aria-label）。 */
  ariaLabel: string
  emptyTitle?: string
  emptyHint?: ReactNode
  /** tooltip 首行（时刻）；默认用 labels。 */
  tipTitle?: (index: number) => string
  testId?: string
  className?: string
}

const DEFAULT_FORMAT = (value: number): string => (Math.abs(value) >= 100 ? String(Math.round(value)) : value.toFixed(1))
const DEFAULT_AXIS = (value: number): string => (Math.abs(value) >= 10 ? String(Math.round(value)) : value.toFixed(1))

export function LineChart({
  labels,
  xTimes,
  series,
  min = 0,
  max,
  height = 148,
  format = DEFAULT_FORMAT,
  formatAxis = DEFAULT_AXIS,
  ariaLabel,
  emptyTitle = "无历史档案",
  emptyHint,
  tipTitle,
  testId,
  className,
}: LineChartProps) {
  const { ref, width } = useChartWidth()
  const [hover, setHover] = useState<number | null>(null)
  const gradientPrefix = useId().replace(/:/g, "")

  const count = series.reduce((longest, item) => Math.max(longest, item.values.length), 0)
  let dataMax = -Infinity
  let hasValue = false
  for (const item of series) {
    for (const value of item.values) {
      if (value == null || !Number.isFinite(value)) continue
      hasValue = true
      if (value > dataMax) dataMax = value
    }
  }

  const tickIndexes = useMemo(() => pickTickIndexes(count, axisTickTarget(width)), [count, width])

  /* 空数据：也要保留同一个外层节点（ref 在它身上），否则数据晚到后就再也量不到宽度。 */
  if (!hasValue) {
    return (
      <div className={cx("chart-line", className)} data-testid={testId} role="img" aria-label={ariaLabel}>
        <ChartEmpty title={emptyTitle} hint={emptyHint} />
      </div>
    )
  }

  const yMin = min
  const yMaxBase = max ?? niceMax(dataMax)
  const yMax = yMaxBase <= yMin ? yMin + 1 : yMaxBase
  const tickValues = TICK_FRACTIONS.map((fraction) => yMin + (yMax - yMin) * fraction)
  const tickLabels = tickValues.map((value) => formatAxis(value))
  const leftPad = Math.min(64, Math.max(30, Math.max(...tickLabels.map((text) => text.length)) * 6.4 + 12))
  const pad = { top: 10, right: 10, bottom: 18, left: leftPad }
  const plotWidth = Math.max(20, width - pad.left - pad.right)
  const plotHeight = Math.max(20, height - pad.top - pad.bottom)
  const step = count > 1 ? plotWidth / (count - 1) : 0
  /** 按真实时刻映射（有 xTimes 时）：线性插值到绘图区宽度。 */
  const xByTime = ((): ((index: number) => number) | null => {
    if (!xTimes || xTimes.length < 2) return null
    let tMin = Infinity
    let tMax = -Infinity
    for (const ms of xTimes) {
      if (!Number.isFinite(ms)) continue
      if (ms < tMin) tMin = ms
      if (ms > tMax) tMax = ms
    }
    if (!(tMax > tMin)) return null
    const span = tMax - tMin
    return (index: number): number => {
      const ms = xTimes[index]
      if (!Number.isFinite(ms)) return pad.left
      return pad.left + ((ms - tMin) / span) * plotWidth
    }
  })()
  const xAt = (index: number): number =>
    xByTime ? xByTime(index) : count > 1 ? pad.left + step * index : pad.left + plotWidth / 2
  const yAt = (value: number): number =>
    pad.top + plotHeight - ((clamp(value, yMin, yMax) - yMin) / (yMax - yMin)) * plotHeight
  const baseline = pad.top + plotHeight
  const hoverIndex = hover == null ? null : clamp(hover, 0, Math.max(0, count - 1))
  const tipLeft = hoverIndex == null ? 0 : clamp(xAt(hoverIndex) + 12, 6, Math.max(6, width - 172))

  const handlePointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width <= 0) return
    const ratio = clamp((event.clientX - box.left) / box.width, 0, 1)
    if (xByTime) {
      // 时间轴：把指针位置反解成时刻，再找最近的采样点（不能按索引四舍五入）。
      let tMin = Infinity
      let tMax = -Infinity
      for (const ms of xTimes!) {
        if (!Number.isFinite(ms)) continue
        if (ms < tMin) tMin = ms
        if (ms > tMax) tMax = ms
      }
      const target = tMin + ratio * (tMax - tMin)
      let best = 0
      let bestGap = Infinity
      for (let i = 0; i < xTimes!.length; i += 1) {
        const gap = Math.abs(xTimes![i] - target)
        if (gap < bestGap) {
          bestGap = gap
          best = i
        }
      }
      setHover(best)
      return
    }
    setHover(count > 1 ? Math.round(ratio * (count - 1)) : 0)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const last = Math.max(0, count - 1)
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault()
      setHover((current) => {
        const base = current ?? last
        return clamp(base + (event.key === "ArrowRight" ? 1 : -1), 0, last)
      })
      return
    }
    if (event.key === "Home") {
      event.preventDefault()
      setHover(0)
      return
    }
    if (event.key === "End") {
      event.preventDefault()
      setHover(last)
      return
    }
    if (event.key === "Escape") setHover(null)
  }

  return (
    <div
      ref={ref}
      className={cx("chart-line", className)}
      data-testid={testId}
      role="img"
      aria-label={ariaLabel}
      style={{ height }}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onFocus={() => setHover((current) => current ?? Math.max(0, count - 1))}
      onBlur={() => setHover(null)}
    >
      {width === 0 ? (
        <span className="chart-void" aria-hidden="true" />
      ) : (
        <>
          <svg width={width} height={height} className="chart-svg" aria-hidden="true" focusable="false">
            {/* 横向网格 + y 轴刻度 */}
            {tickValues.map((value, tick) => {
              const y = yAt(value)
              return (
                <g key={`tick-${tick}`}>
                  <line className="chart-gridline" x1={pad.left} x2={width - pad.right} y1={y} y2={y} />
                  <text className="chart-axis-text" x={pad.left - 6} y={y + 3} textAnchor="end">
                    {tickLabels[tick]}
                  </text>
                </g>
              )
            })}

            {/* x 轴刻度 */}
            {tickIndexes.map((index) => (
              <text
                key={`x-${index}`}
                className="chart-axis-text chart-axis-x"
                x={xAt(index)}
                y={height - 4}
                textAnchor={index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
              >
                {labels[index] ?? ""}
              </text>
            ))}

            {/* 序列 */}
            {series.map((item, seriesIndex) => {
              const tone = item.tone ?? (seriesIndex === 0 ? "brass" : "ink")
              const runs = runsOf(item.values, (index, value) => ({ x: xAt(index), y: yAt(value) }))
              const gradientId = `chart-area-${gradientPrefix}-${seriesIndex}`
              return (
                <g key={`series-${item.label}`} style={{ color: TONE_COLOR[tone] }}>
                  {item.area ? (
                    <defs>
                      {/* 面积用「淡到无」的渐变：数据平稳时也不会变成一块实心色板 */}
                      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
                        <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                  ) : null}
                  {item.area
                    ? runs.map((run, runIndex) =>
                        run.length > 1 ? (
                          <path
                            key={`area-${runIndex}`}
                            d={areaPath(run, baseline)}
                            fill={`url(#${gradientId})`}
                            stroke="none"
                          />
                        ) : null,
                      )
                    : null}
                  {runs.map((run, runIndex) => {
                    if (run.length > 1) {
                      return (
                        <path
                          key={`line-${runIndex}`}
                          className="chart-line-path"
                          d={polylinePath(run)}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.5}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeDasharray={item.dashed ? "4 3" : undefined}
                        />
                      )
                    }
                    if (run.length === 1) {
                      return <circle key={`dot-${runIndex}`} cx={run[0].x} cy={run[0].y} r={1.7} fill="currentColor" />
                    }
                    return null
                  })}
                </g>
              )
            })}

            {/* hover 十字线 + 数据点 */}
            {hoverIndex == null ? null : (
              <g className="chart-cursor">
                <line
                  className="chart-crosshair"
                  x1={xAt(hoverIndex)}
                  x2={xAt(hoverIndex)}
                  y1={pad.top}
                  y2={baseline}
                />
                {series.map((item, seriesIndex) => {
                  const value = item.values[hoverIndex]
                  if (value == null || !Number.isFinite(value)) return null
                  return (
                    <circle
                      key={`hover-${item.label}`}
                      cx={xAt(hoverIndex)}
                      cy={yAt(value)}
                      r={2.6}
                      fill={TONE_COLOR[item.tone ?? (seriesIndex === 0 ? "brass" : "ink")]}
                      stroke="var(--plate)"
                      strokeWidth={1}
                    />
                  )
                })}
              </g>
            )}

            {/* 交互层：只在绘图区捕获指针 */}
            <rect
              x={pad.left}
              y={pad.top}
              width={plotWidth}
              height={plotHeight}
              fill="transparent"
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setHover(null)}
            />
          </svg>

          {hoverIndex == null ? null : (
            <div className="chart-tip" style={{ left: tipLeft, top: 6 }} aria-hidden="true">
              <span className="chart-tip-title">{tipTitle ? tipTitle(hoverIndex) : (labels[hoverIndex] ?? "")}</span>
              {series.map((item, seriesIndex) => {
                const value = item.values[hoverIndex]
                return (
                  <span key={`tip-${item.label}`} className="chart-tip-row">
                    <i
                      aria-hidden="true"
                      className="chart-tip-key"
                      style={{ background: TONE_COLOR[item.tone ?? (seriesIndex === 0 ? "brass" : "ink")] }}
                    />
                    <span className="chart-tip-label">{item.label}</span>
                    <strong className="tnum">{value == null || !Number.isFinite(value) ? "—" : format(value)}</strong>
                  </span>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
