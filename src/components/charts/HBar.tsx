/**
 * 横条排行（战报「配额与流量」、将来任何 Top N）：一组 BarRow。
 * 容器带 aria-label 摘要，行本身是纯文本（可点击时是 button）。
 */
import type { ReactNode } from "react"
import { cx } from "../../lib/cx.ts"
import { BarRow, type BarRowDatum } from "./BarRow.tsx"
import { ChartEmpty } from "./ChartFrame.tsx"

export interface HBarProps {
  items: BarRowDatum[]
  /** 读屏摘要，例如「本月流量 Top 5 与配额占用」。 */
  ariaLabel: string
  emptyTitle?: string
  emptyHint?: ReactNode
  onActivate?: (id: string) => void
  testId?: string
  className?: string
}

export function HBar({
  items,
  ariaLabel,
  emptyTitle = "暂无数据",
  emptyHint,
  onActivate,
  testId,
  className,
}: HBarProps) {
  if (items.length === 0) {
    return (
      <div className={cx("hbar", className)} data-testid={testId}>
        <ChartEmpty title={emptyTitle} hint={emptyHint} />
      </div>
    )
  }
  return (
    <ul className={cx("hbar", className)} data-testid={testId} aria-label={ariaLabel}>
      {items.map((item) => (
        <li key={item.id} className="hbar-item">
          <BarRow datum={item} onActivate={onActivate} />
        </li>
      ))}
    </ul>
  )
}
