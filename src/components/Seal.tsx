/**
 * 印章：全站唯一允许「歪一点」的元素。
 *
 * 用在战备等级、点名结果、档案抬头、CLASSIFIED 标记。tone 决定颜色，
 * size 决定字号与边距；不做动画（落章动画由调用方在挂载时加一个 class 控制）。
 */
import type { ReactNode } from "react"
import { cx } from "../lib/cx.ts"

export type SealTone = "alert" | "warn" | "ready" | "brass" | "ink"

export interface SealProps {
  children: ReactNode
  tone?: SealTone
  /** 小章用于顶栏/卡片角标，大章用于点名结果与战备卷宗。 */
  size?: "xs" | "sm" | "md" | "lg"
  /** 旋转角度（度），默认 -2.5。 */
  rotate?: number
  /** 双线边框（正式文书的感觉）。 */
  double?: boolean
  className?: string
  /** 附加说明（如 READINESS II），小字排在下面。 */
  sub?: ReactNode
}

export function Seal({ children, tone = "brass", size = "sm", rotate = -2.5, double, className, sub }: SealProps) {
  return (
    <span
      className={cx("seal", `seal-${size}`, double && "seal-double", className)}
      data-tone={tone}
      style={{ rotate: `${rotate}deg` }}
    >
      <span className="seal-main">{children}</span>
      {sub ? <span className="seal-sub">{sub}</span> : null}
    </span>
  )
}
