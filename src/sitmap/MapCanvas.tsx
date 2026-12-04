/**
 * 沙盘底图画布（DESIGN §4.1 的 MapCanvas）。
 *
 * 只做「底图」：海洋、陆地、海岸线、半调点阵、经纬网、边缘度数标签、很淡的分区字母。
 * 图钉 / 链路 / 比例尺 / 边框刻度全部是别的层（DOM/SVG），这里不画。
 *
 * 颜色一律从 CSS 变量读（--map-*），组件完全不知道自己是夜战还是晨图；
 * skin prop 只用来触发「换肤后重读一次变量 / 重画一帧」。
 *
 * 性能约定：
 *   - LAND_PATH / LAND_DOTS 的 Path2D 只在首次绘制时创建并缓存，平移缩放不重建；
 *   - 父组件的 view/size 每帧变，重画用 requestAnimationFrame 合并（同一帧多次 schedule 只画一次）；
 *   - 线宽在世界变换里换算成 1/s，屏幕上恒为 1 个 CSS 像素。
 */
import { useCallback, useEffect, useRef } from "react"
import type { ReactElement } from "react"
import { LAND_DOTS, LAND_PATH } from "../data/world.ts"
import { WORLD, fitOf, worldPoint } from "../lib/projection.ts"
import type { MapView, Size } from "../lib/projection.ts"

type Skin = "night" | "paper"

export type MapCanvasProps = {
  size: Size
  view: MapView
  skin: Skin
}

/**
 * 底图用到的 CSS 变量。为什么集中成一张表：漏读一个变量在夜战/晨图里
 * 只会在某一次换肤后才暴露，集中起来改一处即可。
 */
const PALETTE_VARS = {
  ocean: "--map-ocean",
  land: "--map-land",
  coast: "--map-land-line",
  dot: "--map-dot",
  grid: "--map-grid",
  gridMajor: "--map-grid-major",
  label: "--map-label",
} as const

type PaletteKey = keyof typeof PALETTE_VARS
type Palette = Record<PaletteKey, string>

/** 半调点半径（世界单位）：跟着缩放一起变大，像印刷网点。 */
const DOT_RADIUS_WORLD = 0.85
/** 边缘度数标签字号（DESIGN：屏幕空间 9–10px）。 */
const LABEL_FONT = '10px "Space Mono", monospace'
/** 分区字母数量（SECTOR A…）。 */
const SECTOR_COUNT = 6
const SECTOR_ALPHA = 0.3

const TAU = Math.PI * 2

/* ────────────────────────────── 缓存与调色板 ────────────────────────────── */

let landPathCache: Path2D | null = null
let dotPathCache: Path2D | null = null

/** 陆地轮廓 Path2D：生成器已经把环序压好，evenodd 填充能正确挖掉里海这类内水。 */
function getLandPath(): Path2D {
  if (landPathCache === null) landPathCache = new Path2D(LAND_PATH)
  return landPathCache
}

/** 半调点阵 Path2D：3.6k 个圆只建一次，之后每帧只 fill。 */
function getDotPath(): Path2D {
  if (dotPathCache !== null) return dotPathCache
  const path = new Path2D()
  for (let i = 0; i < LAND_DOTS.length; i += 2) {
    const x = LAND_DOTS[i]
    const y = LAND_DOTS[i + 1]
    path.moveTo(x + DOT_RADIUS_WORLD, y)
    path.arc(x, y, DOT_RADIUS_WORLD, 0, TAU)
  }
  dotPathCache = path
  return path
}

/**
 * 读底图颜色。取不到变量时用 transparent：宁可少画一层，
 * 也不在 canvas 里写死第二套颜色（tokens.css 是唯一来源）。
 */
function readPalette(canvas: HTMLCanvasElement): Palette {
  const computed = getComputedStyle(canvas)
  const palette = {} as Palette
  for (const key of Object.keys(PALETTE_VARS) as PaletteKey[]) {
    const value = computed.getPropertyValue(PALETTE_VARS[key]).trim()
    palette[key] = value.length > 0 ? value : "transparent"
  }
  return palette
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function formatLon(lon: number): string {
  if (lon === 0) return "0°"
  return lon < 0 ? `${-lon}°W` : `${lon}°E`
}

function formatLat(lat: number): string {
  if (lat === 0) return "0°"
  return lat < 0 ? `${-lat}°S` : `${lat}°N`
}

/* ────────────────────────────── 图层 ────────────────────────────── */

/** 经纬网：15° 细线 / 30° 加重。绘制时调用方已套好世界变换。 */
function drawGraticule(ctx: CanvasRenderingContext2D, s: number, palette: Palette): void {
  ctx.beginPath()
  for (let lon = -180; lon <= 180; lon += 15) {
    if (lon % 30 === 0) continue // 30° 的线由下一层用加重色画
    const x = ((lon + 180) / 360) * WORLD.width
    ctx.moveTo(x, 0)
    ctx.lineTo(x, WORLD.height)
  }
  for (let lat = -45; lat <= 60; lat += 15) {
    if (lat % 30 === 0) continue
    const y = worldPoint(0, lat).y
    ctx.moveTo(0, y)
    ctx.lineTo(WORLD.width, y)
  }
  ctx.strokeStyle = palette.grid
  ctx.lineWidth = 0.6 / s
  ctx.stroke()

  ctx.beginPath()
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = ((lon + 180) / 360) * WORLD.width
    ctx.moveTo(x, 0)
    ctx.lineTo(x, WORLD.height)
  }
  for (let lat = -30; lat <= 60; lat += 30) {
    const y = worldPoint(0, lat).y
    ctx.moveTo(0, y)
    ctx.lineTo(WORLD.width, y)
  }
  ctx.strokeStyle = palette.gridMajor
  ctx.lineWidth = 1 / s
  ctx.stroke()
}

/**
 * 屏幕空间标注：
 *   - 经度标签贴着世界框下边缘（缩放时被夹在画布内），纬度标签贴着左边缘；
 *   - 分区字母很淡、只做氛围，SECTOR A/B/C…。
 */
function drawLabels(ctx: CanvasRenderingContext2D, size: Size, s: number, view: MapView, palette: Palette): void {
  const toScreenX = (worldX: number): number => worldX * s + view.tx
  const toScreenY = (worldY: number): number => worldY * s + view.ty

  ctx.font = LABEL_FONT
  ctx.fillStyle = palette.label

  // 经度：30° 一条，沿下边缘。世界框底边可能被缩放到画布外，标签夹在画布内。
  ctx.textAlign = "center"
  ctx.textBaseline = "bottom"
  const bottomLabelY = clampNumber(toScreenY(WORLD.height) - 6, 12, size.h - 4)
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = toScreenX(worldPoint(lon, 0).x)
    if (x < 16 || x > size.w - 16) continue
    ctx.fillText(formatLon(lon), x, bottomLabelY)
  }

  // 纬度：30° 一条，沿左边缘；只画裁剪窗口内的整 30°（-30 / 0 / 30 / 60）。
  ctx.textAlign = "left"
  ctx.textBaseline = "middle"
  const leftLabelX = clampNumber(toScreenX(0) + 6, 4, size.w - 34)
  for (let lat = -30; lat <= 60; lat += 30) {
    if (lat < WORLD.latMin || lat > WORLD.latMax) continue
    const y = toScreenY(worldPoint(0, lat).y)
    if (y < 12 || y > size.h - 8) continue
    ctx.fillText(formatLat(lat), leftLabelX, y)
  }

  // 分区字母：等分 6 列，压在中上部，透明度很低（别抢图钉的注意力）。
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.globalAlpha = SECTOR_ALPHA
  for (let i = 0; i < SECTOR_COUNT; i++) {
    const x = toScreenX(WORLD.width * ((i + 0.5) / SECTOR_COUNT))
    const y = toScreenY(WORLD.height * 0.2)
    if (x < 30 || x > size.w - 30 || y < 14 || y > size.h - 14) continue
    ctx.fillText(`SECTOR ${String.fromCharCode(65 + i)}`, x, y)
  }
  ctx.globalAlpha = 1
}

/* ────────────────────────────── 整帧绘制 ────────────────────────────── */

/**
 * 画一帧。DPR 每帧重读：拖到不同缩放比的显示器 / 浏览器缩放下都会重设 backing store。
 * 只有 canvas.width/height 真的变了才赋值（赋值会清空画布并使状态重置）。
 */
function paint(canvas: HTMLCanvasElement, size: Size, view: MapView, palette: Palette): void {
  if (!(size.w > 0) || !(size.h > 0)) return
  const ctx = canvas.getContext("2d")
  if (ctx === null) return

  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const pixelWidth = Math.max(1, Math.round(size.w * dpr))
  const pixelHeight = Math.max(1, Math.round(size.h * dpr))
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight

  const fit = fitOf(size)
  if (!(fit > 0)) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    return
  }
  const s = fit * view.scale
  const startedAt = performance.now()

  // 1. 海面铺满整张画布：容器比世界框宽/高时，留边也是海而不是透明。
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = palette.ocean
  ctx.fillRect(0, 0, size.w, size.h)

  // 2. 经纬网画在陆地下面：海面有网，陆地保持干净。
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.tx, dpr * view.ty)
  drawGraticule(ctx, s, palette)

  // 3. 陆地：填充（evenodd 处理里海等内水）→ 半调点阵 → 海岸线。
  const land = getLandPath()
  ctx.fillStyle = palette.land
  ctx.fill(land, "evenodd")
  ctx.fillStyle = palette.dot
  ctx.fill(getDotPath())
  ctx.strokeStyle = palette.coast
  ctx.lineJoin = "round"
  ctx.lineWidth = 1 / s // 世界变换里的 1/s = 屏幕上的 1 CSS px
  ctx.stroke(land)

  // 4. 屏幕空间：度数标签 / 分区字母（不受缩放影响，始终 10px）。
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  drawLabels(ctx, size, s, view, palette)

  // 留给演示页/调试的耗时读数（不影响生产渲染逻辑）。
  canvas.dataset.paintMs = (performance.now() - startedAt).toFixed(2)
}

/* ────────────────────────────── 组件 ────────────────────────────── */

export function MapCanvas({ size, view, skin }: MapCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const paletteRef = useRef<{ skin: Skin; palette: Palette } | null>(null)
  const frameRef = useRef(0)
  /** rAF 回调永远画「最后一帧」的参数，不画过期值；在 effect 里同步（不在 render 里改 ref）。 */
  const latestRef = useRef({ size, view, skin })

  const paintNow = useCallback(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const latest = latestRef.current
    // 换肤才重读 CSS 变量：getComputedStyle 每帧调用是没必要的开销。
    if (paletteRef.current === null || paletteRef.current.skin !== latest.skin) {
      paletteRef.current = { skin: latest.skin, palette: readPalette(canvas) }
    }
    paint(canvas, latest.size, latest.view, paletteRef.current.palette)
  }, [])

  const schedule = useCallback(() => {
    if (frameRef.current !== 0) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0
      paintNow()
    })
  }, [paintNow])

  // view 每帧都可能换新对象；rAF 合并保证一次事件最多重画一帧。
  // latestRef 在 effect 里跟新（render 期间改 ref 会被 React 的 lint 规则拦下）。
  useEffect(() => {
    latestRef.current = { size, view, skin }
    schedule()
  }, [schedule, size, view, skin])

  useEffect(() => {
    const onResize = () => schedule()
    window.addEventListener("resize", onResize)

    // 拖到缩放比不同的显示器上不一定触发 resize，用 matchMedia 监听 DPR 变化；
    // 每次变化后重新登记，因为查询串里写死了当前的 DPR。
    const onDprChange = () => {
      schedule()
      watchDpr()
    }
    let dprQuery: MediaQueryList | null = null
    const watchDpr = () => {
      dprQuery?.removeEventListener("change", onDprChange)
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      dprQuery.addEventListener("change", onDprChange)
    }
    watchDpr()

    let cancelled = false
    // 字体异步加载：加载完再画一次，边缘度数标签才会用上 Space Mono。
    document.fonts.ready
      .then(() => {
        if (!cancelled) schedule()
      })
      .catch(() => {
        /* 字体加载失败就继续用 fallback，不阻断底图 */
      })
    return () => {
      cancelled = true
      window.removeEventListener("resize", onResize)
      dprQuery?.removeEventListener("change", onDprChange)
      if (frameRef.current !== 0) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = 0
      }
    }
  }, [schedule])

  return (
    <canvas
      ref={canvasRef}
      className="map-canvas"
      data-testid="sitmap-canvas"
      // 底图纯装饰：图钉/链路/文字都在 DOM 层，读屏不需要这层。
      aria-hidden="true"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }}
    />
  )
}
