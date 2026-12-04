/**
 * 战报 plate 的统一外壳 + 图表图例 / 空状态 / 骨架。
 *
 * 为什么要这一层：战报是「一叠文书」，每张 plate 的抬头（kicker + 中文标题）、图例、
 * 空状态样式必须完全一致，否则八张 plate 会长出八种不同的空白页。
 */
import type { ReactNode } from "react"
import { cx } from "../../lib/cx.ts"
import { TONE_COLOR, type ChartTone } from "./chartUtils.ts"

/* ────────────────────────────── 图例 ────────────────────────────── */

export interface ChartLegendItem {
  label: string
  tone?: ChartTone
  /** 图例符号形状：线 / 块 / 虚线。 */
  shape?: "line" | "block" | "dash"
}

export function ChartLegend({ items, className }: { items: ChartLegendItem[]; className?: string }) {
  if (items.length === 0) return null
  return (
    <ul className={cx("chart-legend", className)} aria-label="图例">
      {items.map((item) => {
        const shape = item.shape ?? "line"
        return (
          <li key={`${shape}-${item.label}`} className="chart-legend-item">
            <i
              aria-hidden="true"
              className={cx("chart-swatch", `chart-swatch-${shape}`)}
              style={{ color: TONE_COLOR[item.tone ?? "brass"] }}
            />
            <span>{item.label}</span>
          </li>
        )
      })}
    </ul>
  )
}

/* ────────────────────────────── plate 外壳 ────────────────────────────── */

export interface PlateProps {
  /** 全大写英文标签（READINESS FILE / FLEET THROUGHPUT …）。 */
  kicker: string
  /** 中文标题（宋体只用在正式文书标题；plate 标题用无衬线更克制）。 */
  title: string
  /** 标题右侧的小读数/说明。 */
  meta?: ReactNode
  /** 图例（图表 plate 用）。 */
  legend?: ChartLegendItem[]
  /** plate 底部的注解（数据来源、时间窗口等）。 */
  hint?: ReactNode
  className?: string
  testId?: string
  children?: ReactNode
}

/** 一张战报 plate：section + kicker + h2 + 正文。 */
export function Plate({ kicker, title, meta, legend, hint, className, testId, children }: PlateProps) {
  return (
    <section className={cx("plate", className)} data-testid={testId}>
      <header className="plate-head">
        <div className="plate-head-title">
          <span className="kicker">{kicker}</span>
          <h2 className="plate-title">{title}</h2>
        </div>
        {meta ? <div className="plate-meta">{meta}</div> : null}
      </header>
      {legend && legend.length > 0 ? <ChartLegend items={legend} /> : null}
      {children ? <div className="plate-body">{children}</div> : null}
      {hint ? <p className="plate-hint">{hint}</p> : null}
    </section>
  )
}

/** 图表 plate：plate 外壳 + 图例。 */
export function ChartFrame(props: PlateProps) {
  return <Plate {...props} />
}

/* ────────────────────────────── 状态 ────────────────────────────── */

/** 空状态：一块留白 + 一行文书。 */
export function ChartEmpty({
  title = "暂无数据",
  hint,
  testId = "chart-empty",
}: {
  title?: string
  hint?: ReactNode
  testId?: string
}) {
  return (
    <div className="chart-empty" data-testid={testId}>
      <span className="chart-empty-rule" aria-hidden="true" />
      <p className="chart-empty-title doc">{title}</p>
      {hint ? <p className="chart-empty-hint">{hint}</p> : null}
    </div>
  )
}

/** 调阅中：等高骨架，避免加载时版面跳动。 */
export function ChartSkeleton({
  label = "调阅中",
  height = 140,
  testId,
}: {
  label?: string
  height?: number
  testId?: string
}) {
  return (
    <div className="chart-skeleton" data-testid={testId} style={{ height }} role="status" aria-live="polite">
      <span className="chart-skeleton-line" aria-hidden="true" />
      <span className="chart-skeleton-label label">{label}</span>
    </div>
  )
}
