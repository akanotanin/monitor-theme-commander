/**
 * 自绘 SVG 图表的共用工具：量容器宽度、算刻度、切线段、映射色调。
 *
 * 为什么不用图表库：DESIGN §1 明确禁止；这里需要的只是「1px 线 + 等宽数字 + 纸面
 * 配色」的一小组图，手写 SVG 反而更容易跟两套皮肤与减弱动效对齐。
 *
 * 约定：
 * - 颜色一律走 TONE_COLOR → tokens.css 的 CSS 变量，图表组件里不出现字面颜色；
 * - 数值里的 null 会断开线段（没有读数的地方不能连成一条假趋势）；
 * - 所有组件在容器宽度为 0（视图 hidden）时只画一个等高占位，宽度到位后自动重绘。
 */
import { useEffect, useRef, useState } from "react"
import type { RefObject } from "react"

/** 图表色调：映射到 tokens.css 的变量名，不做自创配色。 */
export type ChartTone = "brass" | "ready" | "warn" | "alert" | "offline" | "ink"

export const TONE_COLOR: Record<ChartTone, string> = {
  brass: "var(--brass)",
  ready: "var(--ready)",
  warn: "var(--warn)",
  alert: "var(--alert)",
  offline: "var(--offline)",
  ink: "var(--ink-3)",
}

export interface ChartPoint {
  x: number
  y: number
}

export function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value
}

/** 容器宽度：ResizeObserver 驱动；视图 hidden 时是 0，显示后自动补量一次。 */
export function useChartWidth(): { ref: RefObject<HTMLDivElement | null>; width: number } {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const next = Math.max(0, Math.floor(element.getBoundingClientRect().width))
      setWidth((current) => (current === next ? current : next))
    }
    measure()
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure)
      return () => window.removeEventListener("resize", measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

/** 「好看」的轴上限：1 / 2 / 5 × 10^n。 */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const power = Math.pow(10, Math.floor(Math.log10(value)))
  const unit = value / power
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10
  return nice * power
}

/** 横向网格线的比例（0 = 底边，1 = 顶边）。 */
export const TICK_FRACTIONS = [0, 0.5, 1] as const

/**
 * 把数值序列切成连续段：null / 非有限值处断开。
 * 断开的理由很实际 —— 一台机器断线的那段历史，不该被画成一条穿过去的直线。
 */
export function runsOf(
  values: Array<number | null>,
  toPoint: (index: number, value: number) => ChartPoint,
): ChartPoint[][] {
  const runs: ChartPoint[][] = []
  let current: ChartPoint[] | null = null
  values.forEach((value, index) => {
    if (value == null || !Number.isFinite(value)) {
      current = null
      return
    }
    const point = toPoint(index, value)
    if (current === null) {
      current = []
      runs.push(current)
    }
    current.push(point)
  })
  return runs
}

export function polylinePath(points: ChartPoint[]): string {
  return points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ")
}

/** 连续段下方的面积路径（基线 = 绘图区底边）；单点段没有面积。 */
export function areaPath(points: ChartPoint[], baseline: number): string {
  if (points.length < 2) return ""
  const first = points[0]
  const last = points[points.length - 1]
  return `${polylinePath(points)} L${last.x.toFixed(1)} ${baseline.toFixed(1)} L${first.x.toFixed(1)} ${baseline.toFixed(1)} Z`
}

/** x 轴取几个整点刻度（首尾必取）。 */
export function pickTickIndexes(count: number, target: number): number[] {
  if (count <= 0 || target <= 0) return []
  if (count <= target) return Array.from({ length: count }, (_, index) => index)
  const indexes = new Set<number>()
  for (let tick = 0; tick < target; tick += 1) {
    indexes.add(Math.round((tick / (target - 1)) * (count - 1)))
  }
  return [...indexes].sort((a, b) => a - b)
}

/** 窄屏少画几个 x 刻度，免得标签叠在一起。 */
export function axisTickTarget(width: number): number {
  if (width < 320) return 3
  if (width < 560) return 4
  return 5
}
