/**
 * 状态标签：颜色 + 文字 + 小方块，三重编码（色弱/黑白打印也能读）。
 * 状态词是设计决定，统一从 status.ts 取。
 */
import { STATUS_LABEL, type UnitStatus } from "../lib/status.ts"
import { cx } from "../lib/cx.ts"

export function StatusTag({ status, short, className }: { status: UnitStatus; short?: boolean; className?: string }) {
  return (
    <span className={cx("status-tag", className)} data-status={status}>
      <i aria-hidden="true" className="status-shape" />
      <span>{short ? STATUS_LABEL[status].slice(0, 1) : STATUS_LABEL[status]}</span>
    </span>
  )
}

/** 国家/地域标记：ISO 码 + 英文名；没有定位信息时显示「未定位」。 */
export function RegionTag({ code, name, className }: { code: string; name?: string; className?: string }) {
  if (!code) {
    return (
      <span className={cx("region-tag", "region-tag-unknown", className)}>
        <span className="region-code">—</span>
        <span className="region-name">未定位</span>
      </span>
    )
  }
  return (
    <span className={cx("region-tag", className)}>
      <span className="region-code">{code}</span>
      {name ? <span className="region-name">{name}</span> : null}
    </span>
  )
}
