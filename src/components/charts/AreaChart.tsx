/**
 * 面积图：机群上下行速率这类「累积采样」用的折线 + 淡面积。
 *
 * 只是 LineChart 的一层语义包装：第一条序列画面积、x 轴标签与 tooltip 时刻统一按
 * 站点时区从 epoch ms 格式化，调用方只需要给 times + values。
 *
 * 注意：x 轴是按**采样时刻**排布的。断线期间不会有采样点，所以点的疏密本身就是
 * 「哪段时间没有数据」的证据 —— LineChart 会把 times 转成等距坐标并把空缺画成断口。
 */
import type { ReactNode } from "react"
import { fmtClock } from "../../lib/format.ts"
import type { ChartTone } from "./chartUtils.ts"
import { LineChart, type LineSeries } from "./LineChart.tsx"

export interface AreaChartSeries {
  label: string
  /** 与 times 等长；null = 该时刻没有采样。 */
  values: Array<number | null>
  tone?: ChartTone
}

export interface AreaChartProps {
  /** 采样时刻（epoch ms），与 values 等长。 */
  times: number[]
  series: AreaChartSeries[]
  height?: number
  format?: (value: number) => string
  formatAxis?: (value: number) => string
  ariaLabel: string
  emptyTitle?: string
  emptyHint?: ReactNode
  testId?: string
  className?: string
}

/** x 轴刻度取「分:秒」——机群速率是 3 分钟窗口，只到分钟会让相邻刻度全一样。 */
const axisTime = (ms: number): string => fmtClock(new Date(ms)).local.slice(3)
const tipTime = (ms: number): string => fmtClock(new Date(ms)).local

export function AreaChart({
  times,
  series,
  height,
  format,
  formatAxis,
  ariaLabel,
  emptyTitle,
  emptyHint,
  testId,
  className,
}: AreaChartProps) {
  const labels = times.map((ms) => axisTime(ms))
  const lineSeries: LineSeries[] = series.map((item, index) => ({
    label: item.label,
    values: item.values,
    tone: item.tone,
    area: index === 0,
  }))
  return (
    <LineChart
      labels={labels}
      xTimes={times}
      series={lineSeries}
      height={height}
      format={format}
      formatAxis={formatAxis}
      ariaLabel={ariaLabel}
      emptyTitle={emptyTitle}
      emptyHint={emptyHint}
      testId={testId}
      className={className}
      tipTitle={(index) => (times[index] == null ? "" : tipTime(times[index]))}
    />
  )
}
