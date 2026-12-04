/**
 * 堆叠横条（战报「各战区战备」）：每行是一条按状态分段的 100% 条。
 *
 * 分段宽度按该行自己的总数归一 —— 行与行之间比的是「构成比例」，不是绝对数量；
 * 绝对数量放在右侧的「n 处」里。分段带 0.5 的缝，黑白打印也能看出边界。
 */
import type { ReactNode } from "react"
import { cx } from "../../lib/cx.ts"
import { ChartEmpty } from "./ChartFrame.tsx"
import { TONE_COLOR, type ChartTone } from "./chartUtils.ts"

export interface StackSegment {
  key: string
  label: string
  value: number
  tone: ChartTone
}

export interface StackRow {
  id: string
  label: string
  segments: StackSegment[]
  note?: string
}

export interface StackedBarProps {
  rows: StackRow[]
  /** 读屏摘要，例如「各战区战备构成，共 4 个战区」。 */
  ariaLabel: string
  emptyTitle?: string
  emptyHint?: ReactNode
  /** 有值时可整行点击（如按战区筛选）。 */
  onActivate?: (id: string) => void
  testId?: string
  className?: string
}

interface Mark {
  segment: StackSegment
  start: number
  width: number
}

function marksOf(segments: StackSegment[]): { marks: Mark[]; total: number } {
  let total = 0
  for (const segment of segments) total += Math.max(0, segment.value)
  const marks: Mark[] = []
  let cursor = 0
  for (const segment of segments) {
    const value = Math.max(0, segment.value)
    const width = total > 0 ? (value / total) * 100 : 0
    marks.push({ segment, start: cursor, width })
    cursor += width
  }
  return { marks, total }
}

export function StackedBar({
  rows,
  ariaLabel,
  emptyTitle = "暂无编成数据",
  emptyHint,
  onActivate,
  testId,
  className,
}: StackedBarProps) {
  if (rows.length === 0) {
    return (
      <div className={cx("chart-stack", className)} data-testid={testId}>
        <ChartEmpty title={emptyTitle} hint={emptyHint} />
      </div>
    )
  }
  return (
    <ul className={cx("chart-stack", className)} data-testid={testId} aria-label={ariaLabel}>
      {rows.map((row) => {
        const { marks, total } = marksOf(row.segments)
        const detail = row.segments.map((segment) => `${segment.label} ${segment.value}`).join("，")
        const body = (
          <>
            <span className="stack-head">
              <span className="stack-label">{row.label}</span>
              <span className="stack-total tnum">{total > 0 ? `${total} 处` : "无阵地"}</span>
            </span>
            <span className="stack-track">
              <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <rect className="stack-track-bg" x={0} y={0} width={100} height={10} />
                {marks.map((mark) =>
                  mark.width > 0 ? (
                    <rect
                      key={mark.segment.key}
                      x={mark.start + 0.25}
                      y={0}
                      width={Math.max(0, mark.width - 0.5)}
                      height={10}
                      style={{ fill: TONE_COLOR[mark.segment.tone] }}
                    />
                  ) : null,
                )}
              </svg>
            </span>
            <span className="sr-only">
              {row.label}：{detail}
              {row.note ? `（${row.note}）` : ""}
            </span>
          </>
        )

        return (
          <li key={row.id} className="stack-row">
            {onActivate ? (
              <button
                type="button"
                className="stack-row-inner stack-row-action"
                onClick={() => onActivate(row.id)}
                title={row.note}
                aria-label={`${row.label}：${detail}`}
              >
                {body}
              </button>
            ) : (
              <div className="stack-row-inner" title={row.note}>
                {body}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
