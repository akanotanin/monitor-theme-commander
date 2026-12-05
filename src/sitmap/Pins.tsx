/**
 * 沙盘图钉：一枚 DOM 按钮代表一处阵地。
 *
 * 形状编码状态（圆=在岗 / 菱形=警戒 / 三角=危急 / 空心+斜杠=失联 / 星=指挥中枢），
 * 颜色只是第二重编码 —— 黑白打印或色弱也能分辨。图钉脚下的十字就是真实坐标。
 */
import { PinCross } from "../components/icons.tsx"
import { STATUS_LABEL, readinessOf, unitStatus } from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

export interface PinProps {
  node: Node
  /** 已按隐私模式处理过的显示名。 */
  label: string
  x: number
  y: number
  selected: boolean
  /** 是否指挥中枢。 */
  hq: boolean
  /** 点名正在点它。 */
  roll: boolean
  /** 标签摆向：靠右的图钉把标签摆左边，避免贴出地图边缘。 */
  /** "none" = 同城次要设备：默认不出标签（悬停/选中由 CSS 展开）。 */
  tagSide: "left" | "right" | "center" | "none"
  /** 同国集群的纵向错位（px），避免两枚标签叠在一起。 */
  tagOffset: number
  /** 横向额外位移：同一行的标签左右错开用。 */
  tagDx?: number
  onSelect: (id: number) => void
  onOpenDossier: (id: number) => void
}

export function Pin({ node, label, x, y, selected, hq, roll, tagSide, tagOffset, tagDx = 0, onSelect, onOpenDossier }: PinProps) {
  const status = unitStatus(node)
  const readiness = readinessOf(node)
  return (
    <button
      type="button"
      className="pin"
      style={{ left: `${x}px`, top: `${y}px` }}
      data-testid="pin"
      data-node-id={node.id}
      data-status={status}
      data-hq={hq ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-roll={roll ? "true" : undefined}
      /* side === "none" 表示「同城次要设备」：默认不出标签，悬停/选中时由 CSS 展开。 */
      data-show={tagSide === "none" ? "false" : "true"}
      data-side={tagSide === "none" ? "right" : tagSide}
      aria-pressed={selected}
      aria-label={`${label}，${STATUS_LABEL[status]}${hq ? "，指挥中枢" : ""}，战备 ${readiness}`}
      title={`${label} · ${STATUS_LABEL[status]}`}
      onClick={(event) => {
        event.stopPropagation()
        onSelect(node.id)
      }}
      onDoubleClick={(event) => {
        event.stopPropagation()
        onOpenDossier(node.id)
      }}
      onKeyDown={(event) => {
        // 键盘：Enter 先选中；已选中再 Enter = 调阅档案（鼠标是双击）
        if (event.key === "Enter" && selected) {
          event.preventDefault()
          event.stopPropagation()
          onOpenDossier(node.id)
        }
      }}
    >
      <span className="pin-cross" aria-hidden="true">
        <PinCross size={13} />
      </span>
      <span className="pin-stem" aria-hidden="true" />
      <span className="pin-head" aria-hidden="true" />
      <span className="pin-tag" data-testid="pin-tag" aria-hidden="true" style={{ marginTop: `${tagOffset}px`, "--tag-dx": `${tagDx}px` } as React.CSSProperties}>
        <strong>{label}</strong>
        <span>{hq ? `中枢 · ${STATUS_LABEL[status]}` : `${STATUS_LABEL[status]} · 战备 ${readiness}`}</span>
      </span>
    </button>
  )
}
