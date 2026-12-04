/**
 * 空状态 / 加载 / 关闭：都用同一种「文书」样式，避免出现三套不同味道的空白页。
 */
import type { ReactNode } from "react"
import { cx } from "../lib/cx.ts"

export function EmptyState({
  title,
  hint,
  children,
  className,
  testId = "empty-state",
}: {
  title: string
  hint?: ReactNode
  children?: ReactNode
  className?: string
  testId?: string
}) {
  return (
    <div className={cx("empty-state", className)} data-testid={testId}>
      <span className="empty-rule" aria-hidden="true" />
      <p className="empty-title doc">{title}</p>
      {hint ? <p className="empty-hint">{hint}</p> : null}
      {children}
      <span className="empty-rule" aria-hidden="true" />
    </div>
  )
}

export function LoadingNotice({ label = "正在建立指挥链路", hint }: { label?: string; hint?: ReactNode }) {
  return (
    <div className="loading-notice" data-testid="loading" role="status" aria-live="polite">
      <span className="loading-sweep" aria-hidden="true" />
      <p className="label">{label}</p>
      {hint ? <p className="loading-hint">{hint}</p> : null}
    </div>
  )
}
