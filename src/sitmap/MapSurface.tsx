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
import { cityOf } from "../lib/geocode.ts"
import { STATUS_LABEL, readinessOf, unitStatus } from "../lib/status.ts"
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
 * 用一次确定性的排斥松弛把小于 MIN_DIST 的图钉推开。
 *
 * MIN_DIST 从 21 提到 30、最大偏离从 22 提到 40：原来 8 台的螺旋半径只到 45px，
 * 而标签宽度可达 265px —— 图钉本体太挤，标签再怎么错位也会叠。把本体拉开一点，
 * 标签避让才有腾挪空间（地图是「态势」不是测绘，偏 40px 换来可读性是划算的）。
 */
function relaxPositions(placed: Map<number, Point>, size: Size): Map<number, Point> {
  const ids = [...placed.keys()].sort((a, b) => a - b)
  const points = ids.map((id) => ({ ...(placed.get(id) as Point) }))
  /**
   * 同城聚类的识别：placeNodes 已经把它们摆在同一个锚点的黄金角螺旋上，
   * 所以「两个点相距 < CLUSTER_RADIUS」就视为同一簇（同城或极近的邻城）。
   *
   * 为什么必须区分簇内外：
   *   - 簇外排斥用 MIN_DIST=30，免得东京和首尔糊成一坨；
   *   - 簇内只保 MIN_SAME=17，够放下 16px 图钉本体就行 —— 它们的标签反正要挤在一起，
   *     把本体推得越开、标签越没处可放（实测首尔三台被推成 30px 间距后，
   *     三个标签无论怎么错位都要重叠）。
   */
  /**
   * 同城现在是竖向 22px 摞列（见 projection.ts 的 CITY_STACK_PX），
   * 所以簇半径要够到第三台（2*22=44），并留点余量。
   */
  const CLUSTER_RADIUS = 58
  const MIN_DIST = 30
  /** 簇内：22px 摞列已经够放下 16px 图钉，不再额外排斥（设 17 会把摞列推开、标签跟着散）。 */
  const MIN_SAME = 14
  const MAX_SHIFT = 40
  const sameCluster = (a: Point, b: Point): boolean => Math.hypot(b.x - a.x, b.y - a.y) < CLUSTER_RADIUS
  for (let iteration = 0; iteration < 28; iteration++) {
    let moved = false
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]
        const b = points[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy)
        const wanted = sameCluster(a, b) ? MIN_SAME : MIN_DIST
        if (distance >= wanted) continue
        const push = (wanted - distance) * 0.5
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
    const ratio = distance > MAX_SHIFT ? MAX_SHIFT / distance : 1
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
  // 第一个不与已有标签或图钉相交、且不出地图边界的位置就采用；都没位置时不硬摆
  // （悬停/选中仍会展开），避免把标签压到别人身上。
  // 这样欧洲/东亚那种同国或邻国扎堆的集群也不会糊成一团。
  const tagPlacements = useMemo(() => {
    type Side = "left" | "right" | "center" | "none"
    /**
     * 标签的排版尺寸，必须与 CSS 实际渲染一致 —— 少算 5px 就会让横向错开的两个标签在
     * 垂直方向撞上（实测 27 vs 真实 32 时，浏览器里 30 台机群仍有 5 对重叠，
     * 而算法自检报告「30/30 全部摆下」，因为自检用的也是这个错值）。
     */
    const TAG_HEIGHT = 32
    /**
     * 标签之间的最小间距。3px 时，两个标签的**内边距**几乎相贴，
     * 光学上会看成「叠在一起」；而侧向位移的档位只有 ±13px（贴着图钉左右），
     * 两枚图钉的标签稍一错位就会侵入对方的正文区。
     * 提到 8px，让「相邻但不重叠」看上去也是分开的两张纸。
     */
    const GAP = 8
    /**
     * 横向安全边距。见下面 inBounds 处的说明：ResizeObserver 的 offsetWidth
     * 与标签实际可用的 scrollWidth 会差 20px，留 24px 兜住这个差。
     */
    const MARGIN_X = 24
    /** 标签矩形（估算值，用于避让与引线落点）。 */
    type Rect = { x: number; y: number; w: number; h: number }
    const result = new Map<number, { side: Side; offset: number; dx: number; rect?: Rect }>()
    if (size.w <= 0) return result
    const estimate = (node: Node): number => {
      /**
       * 标签宽度由**两行里更宽的那行**决定：呼号是 10.5px，状态副行是 8px。
       * 只按呼号估算会低估 15~28px（实测“香港-03”估 53、真实 81），
       * 结果就是算法认为两张标签没撞、浏览器里已经压上。两行都算，取 max。
       */
      const lineWidth = (text: string, zh: number, latin: number): number => {
        let width = 12
        for (const char of text) width += /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? zh : latin
        return width
      }
      const status = unitStatus(node)
      const sub = hqId === node.id ? `中枢 · ${STATUS_LABEL[status]}` : `${STATUS_LABEL[status]} · 战备 ${readinessOf(node)}`
      const width = Math.max(lineWidth(labelOf(node), 10.6, 6.3), lineWidth(sub, 8.2, 4.9))
      // 与 .pin-tag strong 的 max-width 一致：实际渲染会被截断，估算也必须截断，
      // 否则避让按 265px 算、实际只画 156px，白白让出一大片位置。
      // 实测状态副行仍会比公式宽 4~7px（字距/字形差异），加 4px 安全边距；
      // 820px 的 30 台样本原先有 4×12px 的擦边重叠，加 4px 后归零。
      return Math.min(168, Math.ceil(width) + 4)
    }
    type Obstacle = Rect & { gap?: number }
    const occupied: Obstacle[] = []
    /**
     * 图钉障碍与标签障碍的间距规则不同：
     * - 标签之间留 GAP（8px），两张纸不能贴脸；
     * - 图钉只要求“不压住”，gap=0。若图钉也吃 8px，第一档贴针候选
     *   （标签左缘距图钉障碍 5px）会被永远拒掉，所有标签被推到 dx=96。
     */
    const hits = (a: Rect, b: Rect, gap = GAP): boolean => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
    const candidates: Array<{ side: Side; offset: number; dx: number }> = []
    /*
     * 档位步长必须 ≥ TAG_HEIGHT（32），不能是 16。
     *
     * 图钉本体的最小间距是 30px（relaxPositions 的 MIN_DIST），而标签高 32px ——
     * 相邻两枚图钉若都用 offset=0，标签**必然**垂直重叠。用 16px 档位时，
     * 「下一个 16px」还落在上一个标签内部，于是算法认为它摆下了、实际压着别人；
     * 实测 1440px 下 5 对重叠里 4 对是这种「offset 相同或只差一档」的情况。
     * 步长 32 保证每一档都是一整个标签的高度，退到哪里都不会压到上一档。
     */
    const STEP = TAG_HEIGHT + 2
    for (let k = 0; k < 14; k++) {
      // 先近后远：0、±34、±68……左右两侧各试一遍。
      const magnitude = k * STEP
      for (const side of ["right", "left"] as const) {
        candidates.push({ side, offset: magnitude, dx: 0 })
        if (magnitude > 0) candidates.push({ side, offset: -magnitude, dx: 0 })
      }
      /*
       * 同一行的横向错位。
       *
       * 只有纵向档位时，「东京 · 软银」和「首尔」都可能被推到 -68px 那一行，
       * 而两者的 side 都是 right、x 都是「图钉 x + 13」—— 必然水平重叠 34px
       * （实测 1700px 下就是这样）。横向再给 ±(labelWidth+PAD) 一档，
       * 第二个标签就能落在同一行的旁边，而不是压在第一个上。
       */
      for (const side of ["right", "left"] as const) {
        // 96 = 一张窄标签的宽度；再往外两档给长标签（113/168px）用。
        for (const dx of [96, 200, 300, 420]) {
          candidates.push({ side, offset: magnitude, dx })
          if (magnitude > 0) candidates.push({ side, offset: -magnitude, dx })
        }
      }
    }
    // 都摆不下时不硬摆：隐藏常驻标签，悬停/选中仍会展开。
    candidates.push({ side: "center", offset: 0, dx: 0 })
    const ordered = [...nodes].sort((a, b) => {
      const pa = placed.get(a.id)
      const pb = placed.get(b.id)
      return (pa?.y ?? 0) - (pb?.y ?? 0) || (pa?.x ?? 0) - (pb?.x ?? 0)
    })
    /*
     * 视野收缩：地图放不下全部标签时，同城只保留第一台的文字标签，
     * 第 2 台起改成图钉本体（悬停/选中时仍会展开）。
     *
     * 为什么必须这样做：30 台机群里「东京 ×3、香港 ×3、首尔 ×3」这种命名很常见，
     * 每张标签 76~168px 宽，而地图在 1440px 下可用的横向空间被三块大陆切成若干段。
     * 纯靠错位摆放，数学上就装不下 —— 调 GAP/STEP 只是把重叠从 A 挪到 B
     * （实测调 GAP 3→8，1700 从 0 对变 2 对，1440 从 5 对变 3 对，此消彼长）。
     * 只有减少同时显示的文字量才是收敛的解法，这也正是真实沙盘的做法：
     * 同一阵地多台设备只标主力，其余点开看。
     */
    const citySeen = new Set<string>()
    const showLabel = new Set<number>()
    /**
     * 窄屏（≤700px）CSS 只显示「指挥中枢 / 选中」两种标签；其余标签虽然被 CSS 隐藏，
     * 但如果仍参与避让，会把这些唯一的标签挤到无位置可放。这里让预算与 CSS 口径一致：
     * 手机只给中枢与选中项排标签，其余留空（悬停仍会展开）。
     */
    const compact = typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches
    for (const node of ordered) {
      if (compact) {
        if (node.id === hqId || node.id === selectedId) showLabel.add(node.id)
        continue
      }
      const city = cityOf(node.name ?? "", node.country ?? "")
      const key = city ? `c:${city.lat},${city.lon}` : `n:${node.id}`
      // 认不出城市的机器互不相干，一律给标签（它们本来就散落在国家中心附近）。
      if (city === null || !citySeen.has(key)) {
        showLabel.add(node.id)
        if (city !== null) citySeen.add(key)
      }
    }
    /**
     * 窄屏只有中枢/选中标签会显示，先把“正上方”试一次：
     * 视野里只有一两张纸时，摆在针上方比被推到 400px 外的横向档更可读。
     */
    const orderedCandidates = compact ? [{ side: "center" as const, offset: 0, dx: 0 }, ...candidates] : candidates
    for (const node of ordered) {
      const point = placed.get(node.id)
      if (!point) continue
      occupied.push({ x: point.x - 8, y: point.y - 30, w: 16, h: 32, gap: 0 })
    }
    for (const node of ordered) {
      const point = placed.get(node.id)
      if (!point) continue
      if (!showLabel.has(node.id)) {
        // 同城次要设备：不占标签位置（悬停/选中时由 CSS 强制展开）。
        result.set(node.id, { side: "none", offset: 0, dx: 0 })
        continue
      }
      const width = estimate(node)
      let chosen: { side: Side; offset: number; dx: number; rect: Rect } | null = null
      for (const candidate of orderedCandidates) {
        const rect: Rect =
          candidate.side === "center"
            ? { x: point.x - width / 2, y: point.y - 32 - TAG_HEIGHT + 2, w: width, h: TAG_HEIGHT }
            : {
                x: candidate.side === "right" ? point.x + 13 + candidate.dx : point.x - 13 - width - candidate.dx,
                y: point.y - 32 + candidate.offset,
                w: width,
                h: TAG_HEIGHT,
              }
        /*
         * 边界用 `size.w - 2` 会与实际渲染差 20px。
         *
         * 实测 1440px 视口：ResizeObserver 报 offsetWidth 1066，但同一元素
         * scrollWidth 是 1086 —— 标签按 rect 系统算出的右边缘落在 1064~1086 之间时
         * 算法认为「在界内」，浏览器里却已被 `overflow: hidden` 裁掉。
         * 这不是算法错，是两个宽度不同源。
         *
         * 留 24px 安全边距，宁可早一点退回左/中心，也不让半张标签被裁。
         */
        /*
         * 左/右用不同的边距：右侧 20px 那个差只发生在右边（scrollWidth 比
         * offsetWidth 大 20，多出来的是右侧滚动余量），左边没有这个现象。
         * 两侧都吃 24px 会白白砍掉左边一列位置，实测让重叠从 0 对回到 1~2 对。
         */
        const inBounds =
          rect.x > 4 && rect.x + rect.w < size.w - MARGIN_X && rect.y > 2 && rect.y + rect.h < size.h - 4
        if (!inBounds) continue
        if (occupied.some((area) => hits(area, rect, area.gap ?? GAP))) continue
        occupied.push(rect)
        chosen = { ...candidate, rect }
        break
      }
      /*
       * 全部候选都摆不下：不常驻标签（data-show=false，悬停/选中仍会展开），
       * 比压在别的标签上或飞出地图更好读。这一步也让 30 台机群的“兜底重叠”归零。
       */
      if (!chosen) {
        result.set(node.id, { side: "none", offset: 0, dx: 0 })
        continue
      }
      /*
       * center 候选是唯一允许“摆到图钉上方”的位置；它已经过 inBounds 检查。
       * 若居中被右边界夹取，切到 right 分支（center 的 CSS 用 translateX(-50%)，
       * --tag-dx 在它上面不生效），并把 rect 一起改到夹取后的位置，供引线使用。
       */
      if (chosen.side === "center") {
        const centered = point.x - width / 2
        const clamped = Math.max(MARGIN_X, Math.min(size.w - MARGIN_X - width, centered))
        if (clamped !== centered) {
          chosen = { side: "right", offset: 0, dx: clamped - (point.x + 13), rect: { ...chosen.rect, x: clamped } }
        }
      }
      result.set(node.id, chosen)
    }
    return result
  }, [nodes, placed, size.w, size.h, labelOf, hqId, selectedId])

  const unplottedNodes = useMemo(() => {
    if (unplotted.length === 0) return []
    const byId = new Map(nodes.map((node) => [node.id, node]))
    return unplotted.map((id) => byId.get(id)).filter((node): node is Node => Boolean(node))
  }, [nodes, unplotted])

  const bar = scaleBar(size, view)
  const syncClock = fmtClock(new Date(syncAt || Date.now()))
  const pins = nodes.filter((node) => placed.has(node.id))

  /*
   * 标签引线：标签被避让推到 40px 之外时，画一条从图钉头到标签最近边的细线。
   * 不参与排布、不改任何视觉尺寸；窄屏只有中枢/选中标签会生成引线。
   */
  const tagLeaders = useMemo(() => {
    const leaders: Array<{ id: number; x1: number; y1: number; x2: number; y2: number }> = []
    for (const node of nodes) {
      const point = placed.get(node.id)
      const tag = tagPlacements.get(node.id)
      if (!point || !tag?.rect || tag.side === "none") continue
      const cx = point.x
      const cy = point.y - 16
      const rect = tag.rect
      const ex = Math.max(rect.x, Math.min(cx, rect.x + rect.w))
      const ey = Math.max(rect.y, Math.min(cy, rect.y + rect.h))
      if (Math.hypot(ex - cx, ey - cy) < 40) continue
      leaders.push({ id: node.id, x1: cx, y1: cy, x2: ex, y2: ey })
    }
    return leaders
  }, [nodes, placed, tagPlacements])

  return (
    <div className="map-table" data-testid="map-table" ref={hostRef} data-dragging={dragging ? "true" : undefined} role="region" aria-label="作战沙盘">
      <div className="map-surface" ref={stageRef} {...handlers} aria-label="作战沙盘：拖拽平移、滚轮或双指缩放、方向键平移、加减号缩放">
        <MapCanvas size={size} view={view} skin={skin} />
        {/* 桌面的灯光与阴影：让底图看起来是铺在桌上的纸/沙盘，而不是一块屏幕 */}
        <div className="map-light" aria-hidden="true" />
        <Links nodes={nodes} placed={placed} hqId={hqId} selectedId={selectedId} />
        {tagLeaders.length > 0 ? (
          <svg className="pin-leaders" width={size.w} height={size.h} aria-hidden="true">
            {tagLeaders.map((line) => (
              <line key={line.id} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
            ))}
          </svg>
        ) : null}
        <div className="map-pins">
          {pins.map((node) => {
            const point = placed.get(node.id)
            if (!point) return null
            const tag = tagPlacements.get(node.id) ?? { side: "right" as const, offset: 0, dx: 0 }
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
                tagDx={tag.dx}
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
