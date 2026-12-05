/**
 * 抽屉/弹层：设置面板、值更簿、单机档案共用。
 *
 * 三个必须守住的点：
 *  - Esc 关闭；遮罩点击关闭；
 *  - 焦点陷阱 + 关闭后把焦点还给打开它的元素；
 *  - 打开时锁住页面滚动（主题本身就是一屏，锁住的是视图容器的滚动）。
 */
import { useEffect, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Close } from "./icons.tsx"
import { cx } from "../lib/cx.ts"

export type SheetSide = "right" | "left" | "bottom" | "center"

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface SheetProps {
  open: boolean
  onClose: () => void
  /** 无障碍名（aria-label）；复杂内容也可用 aria-labelledby。 */
  label: string
  side?: SheetSide
  className?: string
  children: ReactNode
  /** 隐藏右上角关闭按钮（调用方自己放了关闭按钮时）。 */
  hideClose?: boolean
  testId?: string
}

export function Sheet({ open, onClose, label, side = "right", className, children, hideClose, testId }: SheetProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  /**
   * onClose 存进 ref：调用方普遍传内联箭头函数（`onClose={() => setX(null)}`），每次父组件
   * 重渲它都换新身份。若它进 effect 依赖，App 的秒针每渲染一次就会重跑这个 effect ——
   * 焦点被强行拉回第一个可聚焦元素，抽屉里根本没法用键盘连续操作。
   */
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const panel = panelRef.current
    const focusables = () => (panel ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)) : [])
    const first = focusables()[0]
    first?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== "Tab") return
      const list = focusables()
      if (list.length === 0) return
      const firstEl = list[0]
      const lastEl = list[list.length - 1]
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault()
        lastEl.focus()
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault()
        firstEl.focus()
      }
    }
    document.addEventListener("keydown", onKey, true)
    document.body.dataset.sheetOpen = "true"
    return () => {
      document.removeEventListener("keydown", onKey, true)
      delete document.body.dataset.sheetOpen
      restoreRef.current?.focus?.()
    }
  }, [open])

  if (!open) return null
  return createPortal(
    <div className={cx("sheet-layer", `sheet-layer-${side}`)}>
      <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        className={cx("sheet", `sheet-${side}`, className)}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-testid={testId}
      >
        {children}
        {hideClose ? null : (
          <button type="button" className="sheet-close" onClick={onClose} aria-label="关闭">
            <Close size={14} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  )
}
