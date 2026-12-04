/**
 * 沙盘桌面：画布底图 + 指挥链路 + 图钉 + 桌上的仪表（标题/缩放/图例/比例尺/印章）。
 *
 * 尺寸由 ResizeObserver 量出来往上交给 SitmapView（useMapView 也需要它算 fit），
 * 所以这一层只负责「摆放」，不持有视图状态。滚轮/拖拽/捏合的事件与 ref 也从外面传进来。
 */
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react"
import { MapCanvas } from "./MapCanvas.tsx"
import { Links } from "./Links.tsx"
import { Pin } from "./Pins.tsx"
import { Seal } from "../components/Seal.tsx"
import { Minus, Plus, Target } from "../components/icons.tsx"
import { fmtClock } from "../lib/format.ts"
import { kmPerPx, placeNodes, type MapView, type Point, type Size } from "../lib/projection.ts"
import { STATUS_LABEL, unitStatus } from "../lib/status.ts"
import type { Node } from "../lib/types.ts"
import type { MapViewHandlers } from "./useMapView.ts"

/** 比例尺候选：取第一个在屏幕上不短于 60px 的整距离。 */
const SCALE_KM = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]

function scaleBar(size: Size, view: MapView): { km: number; px: number } {
  const kmPx = kmPerPx(size, view)
  if (!(kmPx > 0)) return { km: 2000, px: 96 }
  let km = SCALE_KM[0]
  for (const candidate of SCALE_KM) {
    km = candidate
    if (candidate / kmPx >= 60) break
  }
  return { km, px: Math.max(40, Math.min(190, km / kmPx)) }
}

/**
 * 图钉防重叠：同国/邻国的阵地在地理上本来就挨得近，投影后难免叠成一坨。
 * 用一次确定性的排斥松弛把小于 20px 的图钉推开（最多偏离真实坐标 22px）——
 * 地图是「态势」不是测绘，看得清比绝对精确重要。
 */
function relaxPositions(placed: Map<number, Point>, size: Size): Map<number, Point> {
  const ids = [...placed.keys()].sort((a, b) => a - b)
  const points = ids.map((id) => ({ ...(placed.get(id) as Point) }))
  const MIN_DIST = 21
  for (let iteration = 0; iteration < 28; iteration++) {
    let moved = false
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]
        const b = points[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy)
        if (distance >= MIN_DIST) continue
        const push = (MIN_DIST - distance) * 0.5
        const ux = distance > 0.001 ? dx / distance : 1
        const uy = distance > 0.001 ? dy / distance : 0
        a.x -= ux * push
        a.y -= uy * push
        b.x += ux * push
        b.y += uy * push
        moved = true
      }
    }
    if (!moved) break
  }
  const result = new Map<number, Point>()
  ids.forEach((id, index) => {
    const origin = placed.get(id) as Point
    const point = points[index]
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    const distance = Math.hypot(dx, dy)
    const ratio = distance > 22 ? 22 / distance : 1
    result.set(id, {
      x: Math.max(12, Math.min(Math.max(12, size.w - 12), origin.x + dx * ratio)),
      y: Math.max(28, Math.min(Math.max(28, size.h - 8), origin.y + dy * ratio)),
    })
  })
  return result
}


export interface MapSurfaceProps {
  nodes: Node[]
  skin: "night" | "paper"
  labelOf: (node: Node) => string
  size: Size
  onSize: (size: Size) => void
  view: MapView
  dragging: boolean
  stageRef: (element: HTMLDivElement | null) => void
  handlers: MapViewHandlers
  selectedId: number | null
  hqId: number | null
  rollCurrentId: number | null
  onSelect: (id: number) => void
  onOpenDossier: (id: number) => void
  onZoomBy: (factor: number) => void
  onResetView: () => void
  /** 最近一帧遥测的时刻（epoch ms）。 */
  syncAt: number
  /** 点名浮层等叠在最上面的东西。 */
  overlay?: ReactNode
}

export function MapSurface({
  nodes,
  skin,
  labelOf,
  size,
  onSize,
  view,
  dragging,
  stageRef,
  handlers,
  selectedId,
  hqId,
  rollCurrentId,
  onSelect,
  onOpenDossier,
  onZoomBy,
  onResetView,
  syncAt,
  overlay,
}: MapSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const onSizeRef = useRef(onSize)
  onSizeRef.current = onSize

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    let lastW = -1
    let lastH = -1
    const report = (width: number, height: number) => {
      const w = Math.max(1, Math.round(width))
      const h = Math.max(1, Math.round(height))
      if (w === lastW && h === lastH) return
      lastW = w
      lastH = h
      onSizeRef.current({ w, h })
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) report(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(host)
    const rect = host.getBoundingClientRect()
    report(rect.width, rect.height)
    return () => observer.disconnect()
  }, [])

  const placedBase = useMemo(() => placeNodes(nodes, size, view), [nodes, size, view])
  const placed = useMemo(() => relaxPositions(placedBase.placed, size), [placedBase, size])
  const unplotted = placedBase.unplotted

  // 标签排布：贪心避让。先占住所有图钉本体，再为每枚图钉依次试「右/左/右错位/左错位/上方」，
  // 第一个不与已有标签或图钉相交、且不出地图边界的位置就采用；都没位置就摆上方（允许重叠）。
  // 这样欧洲/东亚那种同国或邻国扎堆的集群也不会糊成一团。
  const tagPlacements = useMemo(() => {
    type Side = "left" | "right" | "center"
    const TAG_HEIGHT = 27
    const GAP = 3
    const result = new Map<number, { side: Side; offset: number }>()
    if (size.w <= 0) return result
    const estimate = (label: string): number => {
      let width = 12
      for (const char of label) width += /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? 10.6 : 6.3
      return Math.ceil(width)
    }
    type Rect = { x: number; y: number; w: number; h: number }
    const occupied: Rect[] = []
    const hits = (a: Rect, b: Rect): boolean => a.x < b.x + b.w + GAP && a.x + a.w + GAP > b.x && a.y < b.y + b.h + GAP && a.y + a.h + GAP > b.y
    const candidates: Array<{ side: Side; offset: number }> = [
      { side: "right", offset: 0 },
      { side: "left", offset: 0 },
      { side: "right", offset: 18 },
      { side: "left", offset: 18 },
      { side: "right", offset: 36 },
      { side: "left", offset: 36 },
      { side: "right", offset: 54 },
      { side: "left", offset: 54 },
      { side: "center", offset: 0 },
    ]
    const ordered = [...nodes].sort((a, b) => {
      const pa = placed.get(a.id)
      const pb = placed.get(b.id)
      return (pa?.y ?? 0) - (pb?.y ?? 0) || (pa?.x ?? 0) - (pb?.x ?? 0)
    })
    for (const node of ordered) {
      const point = placed.get(node.id)
      if (!point) continue
      occupied.push({ x: point.x - 8, y: point.y - 30, w: 16, h: 32 })
    }
    for (const node of ordered) {
      const point = placed.get(node.id)
      if (!point) continue
      const width = estimate(labelOf(node))
      let chosen: { side: Side; offset: number } = { side: "center", offset: 0 }
      for (const candidate of candidates) {
        const rect: Rect =
          candidate.side === "center"
            ? { x: point.x - width / 2, y: point.y - 32 - TAG_HEIGHT + 2, w: width, h: TAG_HEIGHT }
            : {
                x: candidate.side === "right" ? point.x + 13 : point.x - 13 - width,
                y: point.y - 32 + candidate.offset,
                w: width,
                h: TAG_HEIGHT,
              }
        const inBounds = rect.x > 2 && rect.x + rect.w < size.w - 2 && rect.y > 2
        if (!inBounds) continue
        if (occupied.some((area) => hits(area, rect))) continue
        occupied.push(rect)
        chosen = candidate
        break
      }
      result.set(node.id, chosen)
    }
    return result
  }, [nodes, placed, size.w, labelOf])

  const unplottedNodes = useMemo(() => {
    if (unplotted.length === 0) return []
    const byId = new Map(nodes.map((node) => [node.id, node]))
    return unplotted.map((id) => byId.get(id)).filter((node): node is Node => Boolean(node))
  }, [nodes, unplotted])

  const bar = scaleBar(size, view)
  const syncClock = fmtClock(new Date(syncAt || Date.now()))
  const pins = nodes.filter((node) => placed.has(node.id))

  return (
    <div className="map-table" data-testid="map-table" ref={hostRef} data-dragging={dragging ? "true" : undefined} role="region" aria-label="作战沙盘">
      <div className="map-surface" ref={stageRef} {...handlers} aria-label="作战沙盘：拖拽平移、滚轮或双指缩放、方向键平移、加减号缩放">
        <MapCanvas size={size} view={view} skin={skin} />
        {/* 桌面的灯光与阴影：让底图看起来是铺在桌上的纸/沙盘，而不是一块屏幕 */}
        <div className="map-light" aria-hidden="true" />
        <Links nodes={nodes} placed={placed} hqId={hqId} selectedId={selectedId} />
        <div className="map-pins">
          {pins.map((node) => {
            const point = placed.get(node.id)
            if (!point) return null
            const tag = tagPlacements.get(node.id) ?? { side: "right" as const, offset: 0 }
            return (
              <Pin
                key={node.id}
                node={node}
                label={labelOf(node)}
                x={point.x}
                y={point.y}
                selected={selectedId === node.id}
                hq={hqId === node.id}
                roll={rollCurrentId === node.id}
                tagSide={tag.side}
                tagOffset={tag.offset}
                onSelect={onSelect}
                onOpenDossier={onOpenDossier}
              />
            )
          })}
        </div>
      </div>

      <div className="map-chrome">
        <div className="map-title">
          <strong>SITMAP</strong>
          <span>作战沙盘 · GRID 15° · MERCATOR</span>
        </div>

        <div className="map-controls">
          <button type="button" className="map-ctl" onClick={() => onZoomBy(1 / 1.4)} aria-label="缩小">
            <Minus size={12} />
          </button>
          <span className="map-ctl" aria-hidden="true" style={{ cursor: "default" }}>
            <span className="tnum" style={{ fontSize: 9.5 }}>
              {Math.round(view.scale * 100)}%
            </span>
          </span>
          <button type="button" className="map-ctl" onClick={() => onZoomBy(1.4)} aria-label="放大">
            <Plus size={12} />
          </button>
          <button type="button" className="map-ctl" onClick={onResetView} aria-label="重置视角">
            <Target size={12} />
          </button>
        </div>

        <Seal className="map-classified" tone="alert" size="xs" rotate={-6} double>
          CLASSIFIED · 指挥所留存
        </Seal>

        {unplottedNodes.length > 0 ? (
          <div className="map-unplotted map-plate">
            <span className="map-unplotted-label">UNPLOTTED / 未定位 {String(unplottedNodes.length).padStart(2, "0")}</span>
            <div className="map-unplotted-list">
              {unplottedNodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className="map-unplotted-chip"
                  onClick={() => onSelect(node.id)}
                  title={`${labelOf(node)} · 无定位信息`}
                >
                  {labelOf(node)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="map-legend map-plate" aria-hidden="true">
          {(["ready", "attention", "critical", "offline"] as const).map((status) => (
            <span key={status} className="map-legend-row" data-status={status}>
              <i className="map-legend-mark" />
              {STATUS_LABEL[status]}
            </span>
          ))}
          <span className="map-legend-row" data-status="hq">
            <i className="map-legend-mark" />
            指挥中枢
          </span>
        </div>

        <div className="map-sync">
          <span>SYNC {syncClock.utc}</span>
          <span>FRAME 2s</span>
        </div>

        <div className="map-scale">
          <span className="map-scale-text tnum">≈ {bar.km >= 1000 ? `${bar.km / 1000}k` : bar.km} KM</span>
          <span className="map-scale-bar" style={{ width: `${bar.px}px` }} />
          <span className="map-scale-text">GRID 15°</span>
        </div>
      </div>

      <div className="map-brackets" aria-hidden="true">
        <span className="map-bracket tl" />
        <span className="map-bracket tr" />
        <span className="map-bracket bl" />
        <span className="map-bracket br" />
      </div>

      {overlay}
    </div>
  )
}

/** 让外部（SitmapView）知道某个节点当前是否在图上 —— 用于「定位」失败时的提示。 */
export function isOnMap(node: Node, nodes: Node[]): boolean {
  return nodes.some((item) => item.id === node.id) && unitStatus(node) !== undefined
}
