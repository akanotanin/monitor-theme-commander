/**
 * 沙盘视图交互（DESIGN §4.1 / §6.1 的 useMapView）。
 *
 * 为什么用回调 ref + 原生 wheel 监听：React 17+ 在 root 上代理 wheel 并用 passive 监听，
 * 在 onWheel 里 preventDefault() 会被忽略（还会在 console 报错）。缩放必须吃掉页面滚动，
 * 所以 MapSurface 把 stageRef 挂到地图容器上，这里直接在真实节点上
 * addEventListener("wheel", …, { passive: false })。
 *
 * 状态更新一律走 setView 的「函数式 updater」：滚轮是连续事件，同一帧可能来好几个，
 * 用闭包里的旧 view 会丢缩放量；updater 拿到的才是 React 队列里的最新值。
 * viewRef 只给「手势起手」用（pointerdown 时记下起始视图），在 effect 里同步，不在 render 里改。
 *
 * 交互约定（与 DESIGN §4.1 对齐）：
 *   - 滚轮：围绕指针缩放，scale ∈ [1, 4.5]；
 *   - 拖拽：pointer capture 平移（位移超过 4px 才 capture，纯点击/双击的 target 不被抢走），
 *     夹取到「最多 25% 视口溢出」；
 *   - 图钉等可交互子元素不参与拖拽/双击缩放：click / dblclick 必须靠 DOM 冒泡到达图钉，
 *     hook 绝不补发或拦截这些事件；
 *   - 双指：按两指距离比缩放，同时跟随双指中点平移（触屏有隐式 pointer capture）；
 *   - 双击（地图空白处）：1.6× 放大；
 *   - 键盘：+ / - / 0 / 方向键（方向键平移 40px，阻止页面滚动）；
 *   - focus(lon, lat, scale)：把某经纬度摆到容器正中并放大；
 *   - 尺寸变化：scale == 1 时重新 fit，否则保留用户缩放并把旧视口中心搬到新视口中心。
 *
 * MapSurface 需要做的事：<div ref={stageRef} {...handlers} />；容器要 position: relative，
 * handlers 里已带 tabIndex，容器可聚焦才能收到键盘事件。
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from "react"
import { clampScale, clampView, fitOf, fitView, unproject, worldPoint } from "../lib/projection.ts"
import type { MapView, Size } from "../lib/projection.ts"

/** 键盘 / 按钮一次缩放的倍数（滚轮用连续指数缩放，不走这个）。 */
const ZOOM_STEP = 1.2
/** 滚轮灵敏度：deltaY 1px ≈ 0.15% 缩放；触控板惯性不会一滑到底。 */
const WHEEL_ZOOM_SPEED = 0.0015
/** deltaMode 1=行、2=页 时换算成像素（Chrome 触控板是 0=像素）。 */
const LINE_HEIGHT_PX = 16
const PAGE_HEIGHT_PX = 100
/** 双击放大倍数（DESIGN §4.1）。 */
const DOUBLE_CLICK_ZOOM = 1.6
/** 方向键平移距离（CSS px，与缩放无关）。 */
const ARROW_PAN_PX = 40
/** focus() 默认放大倍数（点位特写约 2.1×）。 */
const FOCUS_SCALE = 2.1
/**
 * 拖拽判定阈值：按下后位移超过 4px 才 setPointerCapture 并开始拖拽。
 *
 * 为什么不能按下就 capture：setPointerCapture 会把后续 pointerup/click/dblclick
 * 的 target 重定向到地图容器，图钉（DOM 按钮）的 onClick/onDoubleClick 就永远收不到
 * ——点图钉不选中、双击不弹档案，反而触发地图自己的双击缩放。阈值内不 capture，
 * 纯点击/双击的 target 就还是图钉本身。
 */
const DRAG_THRESHOLD_PX = 4

type Anchor = { x: number; y: number }
/** client 坐标（与键盘/滚轮事件同一坐标空间），换算容器坐标时再减 rect。 */
type PointerPoint = { x: number; y: number }

type DragState = { startView: MapView; startX: number; startY: number; captured: boolean }
type PinchState = {
  startView: MapView
  startDistance: number
  /** 双指中点，容器坐标：缩放围绕它进行。 */
  anchorX: number
  anchorY: number
  /** 双指中点 client 坐标：手势同时平移时用它的位移。 */
  startMidX: number
  startMidY: number
}

export type MapViewHandlers = {
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void
  onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void
  onPointerUp(event: ReactPointerEvent<HTMLDivElement>): void
  onPointerCancel(event: ReactPointerEvent<HTMLDivElement>): void
  onWheel(event: ReactWheelEvent<HTMLDivElement>): void
  onDoubleClick(event: ReactMouseEvent<HTMLDivElement>): void
  onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void
  style: CSSProperties
  /** 容器可聚焦才能收到键盘；MapSurface 直接 spread handlers 就带上了。 */
  tabIndex: number
}

export type UseMapView = {
  view: MapView
  dragging: boolean
  /** 回调 ref：MapSurface 把它挂到地图容器（负责原生 passive:false 滚轮监听）。 */
  stageRef: (element: HTMLDivElement | null) => void
  reset(): void
  zoomBy(factor: number, anchor?: Anchor): void
  focus(lon: number, lat: number, scale?: number): void
  handlers: MapViewHandlers
}

/** 元素内的局部坐标（滚轮/双击的缩放锚点）。 */
function localPoint(clientX: number, clientY: number, element: HTMLElement): Anchor {
  const rect = element.getBoundingClientRect()
  return { x: clientX - rect.left, y: clientY - rect.top }
}

function distanceOf(a: PointerPoint, b: PointerPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/**
 * 事件是不是落在可交互子元素（图钉按钮、链接…）上。
 * 这些元素自己的 click / dblclick 必须原样收得到，地图层不能接管（不能拖拽、不能缩放）。
 * 画布不是可交互子元素：点地图空白处照常可以起拖。
 */
function isInteractiveChild(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!(target instanceof Element) || target === currentTarget) return false
  return target.closest("button, a, input, select, textarea, [role='button']") !== null
}

/** 围绕某个屏幕点把当前视图缩放 factor 倍（纯函数，方便反复用于函数式 updater）。 */
function zoomAround(current: MapView, factor: number, anchor: Anchor | undefined, size: Size): MapView {
  if (!(factor > 0) || !Number.isFinite(factor) || !(fitOf(size) > 0)) return current
  const nextScale = clampScale(current.scale * factor)
  const point = anchor ?? { x: size.w / 2, y: size.h / 2 }
  const ratio = nextScale / current.scale
  // 让锚点下的世界点保持不动：屏幕 = 世界 * fit * scale + t，解出新的 t。
  return clampView(
    {
      scale: nextScale,
      tx: point.x - (point.x - current.tx) * ratio,
      ty: point.y - (point.y - current.ty) * ratio,
    },
    size,
  )
}

export function useMapView(size: Size): UseMapView {
  const [view, setView] = useState<MapView>(() => fitView(size))
  const [dragging, setDragging] = useState(false)

  /** 最新已提交视图：手势起手（pointerdown / 双指变单指）时取它，避免闭包里的旧值。 */
  const viewRef = useRef(view)
  useEffect(() => {
    viewRef.current = view
  }, [view])

  const stageElRef = useRef<HTMLDivElement | null>(null)
  const pointersRef = useRef(new Map<number, PointerPoint>())
  const dragRef = useRef<DragState | null>(null)
  const pinchRef = useRef<PinchState | null>(null)
  /** 原生 wheel 处理的时刻：React 兜底 onWheel 看到它刚跑过就不再处理，避免缩放两次。 */
  const nativeWheelAtRef = useRef(-Infinity)

  /* ───────────────────────────── 对外动作 ───────────────────────────── */

  const zoomBy = useCallback(
    (factor: number, anchor?: Anchor) => {
      setView((current) => zoomAround(current, factor, anchor, size))
    },
    [size],
  )

  const reset = useCallback(() => {
    setView(fitView(size))
  }, [size])

  const focus = useCallback(
    (lon: number, lat: number, scale = FOCUS_SCALE) => {
      const nextScale = clampScale(scale)
      const fit = fitOf(size)
      if (!(fit > 0)) {
        setView({ scale: nextScale, tx: 0, ty: 0 })
        return
      }
      const point = worldPoint(lon, lat)
      setView(
        clampView(
          {
            scale: nextScale,
            tx: size.w / 2 - point.x * fit * nextScale,
            ty: size.h / 2 - point.y * fit * nextScale,
          },
          size,
        ),
      )
    },
    [size],
  )

  /* ───────────────────────────── 指针手势 ───────────────────────────── */

  /** 手势结束后按剩余的 pointer 重新起手：双指松开一根时不要跳一下。 */
  const reseedGestures = useCallback((element: HTMLElement) => {
    const points = [...pointersRef.current.values()]
    if (points.length >= 2) {
      const [a, b] = points
      const rect = element.getBoundingClientRect()
      const midX = (a.x + b.x) / 2
      const midY = (a.y + b.y) / 2
      pinchRef.current = {
        startView: viewRef.current,
        startDistance: Math.max(distanceOf(a, b), 1),
        anchorX: midX - rect.left,
        anchorY: midY - rect.top,
        startMidX: midX,
        startMidY: midY,
      }
      dragRef.current = null
      return
    }
    if (points.length === 1) {
      dragRef.current = {
        startView: viewRef.current,
        startX: points[0].x,
        startY: points[0].y,
        captured: false,
      }
      pinchRef.current = null
      return
    }
    dragRef.current = null
    pinchRef.current = null
    setDragging(false)
  }, [])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 鼠标只吃左键；右键菜单/中键滚动不归地图管。
      if (event.pointerType === "mouse" && event.button !== 0) return
      // 图钉等可交互子元素：不注册手势、不 capture，让 click/dblclick 落到它们自己身上。
      if (isInteractiveChild(event.target, event.currentTarget)) return
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      reseedGestures(event.currentTarget)
      setDragging(true)
      // 这里刻意不 setPointerCapture：等 pointermove 超过阈值再 capture（见 DRAG_THRESHOLD_PX）。
    },
    [reseedGestures],
  )

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(event.pointerId)) return
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })

      const pinch = pinchRef.current
      if (pinch !== null && pointersRef.current.size >= 2) {
        const [a, b] = [...pointersRef.current.values()]
        const midX = (a.x + b.x) / 2
        const midY = (a.y + b.y) / 2
        const scale = clampScale(pinch.startView.scale * (Math.max(distanceOf(a, b), 1) / pinch.startDistance))
        const ratio = scale / pinch.startView.scale
        // 围绕起始双指中点缩放，再叠加双指中点的位移（捏合的同时可以拖）。
        const tx = pinch.anchorX - (pinch.anchorX - pinch.startView.tx) * ratio + (midX - pinch.startMidX)
        const ty = pinch.anchorY - (pinch.anchorY - pinch.startView.ty) * ratio + (midY - pinch.startMidY)
        setView(clampView({ scale, tx, ty }, size))
        return
      }

      const drag = dragRef.current
      if (drag === null) return

      if (!drag.captured) {
        // 位移还没超过阈值：先不拖，也不抢事件（否则图钉的点击会被吞掉）。
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD_PX) return
        drag.captured = true
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          /* 元素已被移除/浏览器不支持时忽略：不 capture 也能拖，只是拖出容器会断 */
        }
        // 以「越过阈值的那一刻」为新起点：地图不会先跳 4px。
        drag.startView = viewRef.current
        drag.startX = event.clientX
        drag.startY = event.clientY
        return
      }

      // 拖拽用「起始视图 + 总位移」而不是增量累加：不会因为 clamp 产生漂移。
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      setView(clampView({ scale: drag.startView.scale, tx: drag.startView.tx + dx, ty: drag.startView.ty + dy }, size))
    },
    [size],
  )

  const finishPointer = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      pointersRef.current.delete(event.pointerId)
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* capture 已被浏览器回收 */
      }
      reseedGestures(event.currentTarget)
    },
    [reseedGestures],
  )

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => finishPointer(event), [finishPointer])
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => finishPointer(event),
    [finishPointer],
  )

  /* ───────────────────────────── 滚轮 / 双击 / 键盘 ───────────────────────────── */

  /** 滚轮统一逻辑：围绕指针做指数缩放。 */
  const applyWheel = useCallback(
    (deltaY: number, deltaMode: number, anchor: Anchor) => {
      const pixels = deltaY * (deltaMode === 1 ? LINE_HEIGHT_PX : deltaMode === 2 ? PAGE_HEIGHT_PX : 1)
      zoomBy(Math.exp(-pixels * WHEEL_ZOOM_SPEED), anchor)
    },
    [zoomBy],
  )

  /** 原生监听（stageRef 挂上去、passive:false）：这里才能 preventDefault 吃掉页面滚动。 */
  const onNativeWheel = useCallback(
    (event: WheelEvent) => {
      const element = stageElRef.current
      if (element === null) return
      event.preventDefault()
      nativeWheelAtRef.current = performance.now()
      applyWheel(event.deltaY, event.deltaMode, localPoint(event.clientX, event.clientY, element))
    },
    [applyWheel],
  )

  /**
   * React onWheel 只做兜底（MapSurface 万一没挂 stageRef 也还能缩放）。
   * 原生监听器先于 root 上的代理监听触发，所以刚跑过就直接跳过，避免一次滚动缩放两次。
   */
  const onWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (performance.now() - nativeWheelAtRef.current < 32) return
      applyWheel(event.deltaY, event.deltaMode, localPoint(event.clientX, event.clientY, event.currentTarget))
    },
    [applyWheel],
  )

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      // 图钉的双击（开档案）由按钮自己的 onDoubleClick 处理；
      // 它已经 stopPropagation，这里再防御一次，避免「双击图钉顺带放大地图」。
      if (isInteractiveChild(event.target, event.currentTarget)) return
      zoomBy(DOUBLE_CLICK_ZOOM, localPoint(event.clientX, event.clientY, event.currentTarget))
    },
    [zoomBy],
  )

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      let handled = true
      switch (event.key) {
        case "+":
        case "=":
        case "Add":
          zoomBy(ZOOM_STEP)
          break
        case "-":
        case "_":
        case "Subtract":
          zoomBy(1 / ZOOM_STEP)
          break
        case "0":
          reset()
          break
        case "ArrowLeft":
          setView((current) => clampView({ ...current, tx: current.tx - ARROW_PAN_PX }, size))
          break
        case "ArrowRight":
          setView((current) => clampView({ ...current, tx: current.tx + ARROW_PAN_PX }, size))
          break
        case "ArrowUp":
          setView((current) => clampView({ ...current, ty: current.ty - ARROW_PAN_PX }, size))
          break
        case "ArrowDown":
          setView((current) => clampView({ ...current, ty: current.ty + ARROW_PAN_PX }, size))
          break
        default:
          handled = false
      }
      // 方向键默认会滚页面；地图上必须吃掉。
      if (handled) event.preventDefault()
    },
    [reset, size, zoomBy],
  )

  /* ───────────────────────────── 生命周期 ───────────────────────────── */

  /**
   * 尺寸变化：fit 取决于容器尺寸，必须重算。
   * scale == 1（用户没主动缩放）→ 重新 fit；否则保留用户缩放，把旧视口中心的世界点
   * 搬到新视口中心，避免侧栏展开/窗口 resize 时地图「跳走」。
   */
  const previousSizeRef = useRef(size)
  useEffect(() => {
    const previous = previousSizeRef.current
    if (previous.w === size.w && previous.h === size.h) return
    previousSizeRef.current = size
    setView((current) => {
      if (current.scale <= 1 + 1e-6) return fitView(size)
      if (!(fitOf(size) > 0) || !(previous.w > 0) || !(previous.h > 0)) return fitView(size)
      const center = unproject(previous.w / 2, previous.h / 2, previous, current)
      const point = worldPoint(center.lon, center.lat)
      const fit = fitOf(size)
      return clampView(
        {
          scale: current.scale,
          tx: size.w / 2 - point.x * fit * current.scale,
          ty: size.h / 2 - point.y * fit * current.scale,
        },
        size,
      )
    })
  }, [size])

  /**
   * 回调 ref：MapSurface 挂/卸容器时同步原生 wheel 监听。
   * 用回调 ref 而不是 useRef + effect，是因为容器节点是父组件渲染的，
   * 这里拿不到「它什么时候挂上」的 effect 依赖。
   */
  const stageRef = useCallback(
    (element: HTMLDivElement | null) => {
      const previous = stageElRef.current
      if (previous === element) return
      if (previous !== null) previous.removeEventListener("wheel", onNativeWheel)
      stageElRef.current = element
      if (element !== null) element.addEventListener("wheel", onNativeWheel, { passive: false })
    },
    [onNativeWheel],
  )

  // 卸载时把监听摘干净（stageRef 的回调在卸载时也会被 React 以 null 调一次，双保险）。
  useEffect(
    () => () => {
      const element = stageElRef.current
      if (element !== null) element.removeEventListener("wheel", onNativeWheel)
      stageElRef.current = null
    },
    [onNativeWheel],
  )

  /** 拖拽时给容器打 data-dragging：CSS 可以据此把光标调成拖动状态。 */
  useEffect(() => {
    const element = stageElRef.current
    if (element === null) return
    if (dragging) element.setAttribute("data-dragging", "")
    else element.removeAttribute("data-dragging")
  }, [dragging])

  const style: CSSProperties = {
    // 触屏上 touch-action: none 才会把 pinch/拖动交给 pointer 事件，而不是页面滚动。
    touchAction: "none",
    // 拖拽时不要选中底下的文字 / 图标。
    userSelect: "none",
    WebkitUserSelect: "none",
    cursor: dragging ? "grabbing" : "grab",
    // 键盘焦点由 MapSurface 的 :focus-visible 样式表现，这里不画默认 outline。
    outline: "none",
  }

  return {
    view,
    dragging,
    stageRef,
    reset,
    zoomBy,
    focus,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onWheel,
      onDoubleClick,
      onKeyDown,
      style,
      tabIndex: 0,
    },
  }
}
