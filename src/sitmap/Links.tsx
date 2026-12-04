/**
 * 指挥链路：中枢 → 每一处在线阵地。
 *
 * 只画中枢出发的链路，不画阵地之间的乱线：指挥所关心的是「谁还听得见中枢」，
 * 不是一张社交网络。颜色跟着目标阵地的状态走，选中时那一条加亮。
 */
import type { Point } from "../lib/projection.ts"
import { unitStatus } from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

export interface LinksProps {
  nodes: Node[]
  placed: Map<number, Point>
  /** 指挥中枢节点 id；null = 没设或不在当前筛选里。 */
  hqId: number | null
  selectedId: number | null
}

export function Links({ nodes, placed, hqId, selectedId }: LinksProps) {
  if (hqId == null) return null
  const hq = nodes.find((node) => node.id === hqId)
  const origin = placed.get(hqId)
  if (!hq || !hq.online || !origin) return null

  return (
    <svg className="map-links" aria-hidden="true">
      {nodes
        .filter((node) => node.id !== hqId && node.online && placed.has(node.id))
        .map((node) => {
          const target = placed.get(node.id)
          if (!target) return null
          const dx = target.x - origin.x
          const dy = target.y - origin.y
          const length = Math.hypot(dx, dy) || 1
          // 垂直方向弯一点点：多条链路不会叠成一根直棍
          const bend = Math.min(90, length * 0.16)
          const nx = (-dy / length) * bend
          const ny = (dx / length) * bend
          const cx = (origin.x + target.x) / 2 + nx
          const cy = (origin.y + target.y) / 2 + ny
          return (
            <path
              key={node.id}
              d={`M${origin.x.toFixed(1)} ${origin.y.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${target.x.toFixed(1)} ${target.y.toFixed(1)}`}
              data-status={unitStatus(node)}
              data-strong={selectedId === node.id ? "true" : undefined}
            />
          )
        })}
    </svg>
  )
}
