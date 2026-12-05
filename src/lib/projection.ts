/**
 * 墨卡托投影 + 视图变换（DESIGN §6.1 的契约实现）。
 *
 * 坐标约定（所有下游组件都只认这两个坐标系）：
 *   世界坐标：x ∈ [0, WORLD.width]，y ∈ [0, WORLD.height]；原点左上、北在上。
 *   屏幕坐标：地图容器内的 CSS 像素，屏幕 = 世界 * fit * scale + (tx, ty)。
 *
 * 为什么把裁剪后的「世界」做成固定窗口：底图（src/data/world.ts）是离线生成好的
 * 静态 path，和运行时容器尺寸无关；fit / scale / tx / ty 是唯一的可变部分，
 * 这样地图数据只需要生成一次，缩放、换尺寸都只是改 MapView。
 *
 * 除 §6.1 的契约外，这里还导出 fitOf / worldPoint / clampView / clampScale 给
 * useMapView 与 MapCanvas 复用，避免「fit 怎么算」在两处各写一遍而漂移。
 */
import { COUNTRIES } from "../data/countries.ts"
import type { CityPoint } from "../data/cities.ts"
import { cityOf } from "./geocode.ts"

export type MapView = { scale: number; tx: number; ty: number }
export type Size = { w: number; h: number }
export type Point = { x: number; y: number }
/** placeNodes 只关心这两个字段，不 import Node 类型，避免和 types.ts 的所有权纠缠。 */
/**
 * placeNodes 只关心这三个字段，不 import Node 类型，避免和 types.ts 的所有权纠缠。
 * `name` 可选：缺省时按 country 摆点（老行为），给了才尝试按城市名精确定位。
 */
export type PlaceableNode = { id: number; country: string; name?: string }

/** 世界逻辑宽度：1000 个世界单位（DESIGN §4.1）。 */
const WORLD_WIDTH = 1000
/** 经度窗口：全世界，不做 ±180° 之外的环绕展开。 */
const LON_MIN = -180
const LON_MAX = 180
/** 纬度裁剪：北到 74°（格陵兰顶），南到 −58°（切掉南极洲，避免底部一条大白带）。 */
const LAT_MIN = -58
const LAT_MAX = 74

const DEG = Math.PI / 180

/** 墨卡托的 y（弧度度量）；投影是等角圆柱投影，x/y 用同一个比例，地图才不变形。 */
function mercatorY(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2))
}

const Y_TOP = mercatorY(LAT_MAX)
const Y_BOTTOM = mercatorY(LAT_MIN)

/**
 * 世界高度由投影算出：让 x/y 共享同一比例尺（conformal）。
 * 高度 ≈ 511.113；这个值与 scripts/gen-world.mjs 里的公式一致，改窗口必须两边一起改。
 */
const WORLD_HEIGHT = (WORLD_WIDTH * (Y_TOP - Y_BOTTOM)) / (2 * Math.PI)

/** 缩放下限 1 = fit（整张世界地图正好放进容器），上限 4.5（DESIGN §4.1 交互）。 */
export const MIN_SCALE = 1
export const MAX_SCALE = 4.5
/** 平移时允许地图越出容器的比例：每条边最多让出视口的 25%。 */
export const PAN_OVERFLOW = 0.25
/** 赤道周长，比例尺用。 */
export const EARTH_EQUATOR_KM = 40075

export const WORLD: {
  width: number
  height: number
  lonMin: number
  lonMax: number
  latMin: number
  latMax: number
} = {
  width: WORLD_WIDTH,
  height: WORLD_HEIGHT,
  lonMin: LON_MIN,
  lonMax: LON_MAX,
  latMin: LAT_MIN,
  latMax: LAT_MAX,
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/** 世界单位 → CSS 像素的基础比例：整张世界地图塞进容器时的缩放。 */
export function fitOf(size: Size): number {
  if (!(size.w > 0) || !(size.h > 0)) return 0
  return Math.min(size.w / WORLD_WIDTH, size.h / WORLD_HEIGHT)
}

/** 初始视图：scale = 1，世界地图在容器里居中（宽或高有一边会留边）。 */
export function fitView(size: Size): MapView {
  const fit = fitOf(size)
  if (fit <= 0) return { scale: 1, tx: 0, ty: 0 }
  return {
    scale: 1,
    tx: (size.w - WORLD_WIDTH * fit) / 2,
    ty: (size.h - WORLD_HEIGHT * fit) / 2,
  }
}

/**
 * 经纬度 → 世界坐标。纬度/经度超出窗口时压到边缘（图钉落在边框上，而不是飞到画布外）；
 * 这也是「纬度裁剪 [-58, 74]」在投影层的体现。
 */
export function worldPoint(lon: number, lat: number): Point {
  const safeLon = Number.isFinite(lon) ? clamp(lon, LON_MIN, LON_MAX) : 0
  const safeLat = Number.isFinite(lat) ? clamp(lat, LAT_MIN, LAT_MAX) : 0
  return {
    x: ((safeLon - LON_MIN) / (LON_MAX - LON_MIN)) * WORLD_WIDTH,
    y: ((Y_TOP - mercatorY(safeLat)) / (Y_TOP - Y_BOTTOM)) * WORLD_HEIGHT,
  }
}

/** 经纬度 → 屏幕坐标。 */
export function project(lon: number, lat: number, size: Size, view: MapView): Point {
  const point = worldPoint(lon, lat)
  const scale = fitOf(size) * (Number.isFinite(view.scale) ? view.scale : 1)
  return { x: point.x * scale + view.tx, y: point.y * scale + view.ty }
}

/** 屏幕坐标 → 经纬度（project 的逆）。容器留边处会得到窗口外的经纬度，这是刻意的：不做二次裁剪。 */
export function unproject(x: number, y: number, size: Size, view: MapView): { lon: number; lat: number } {
  const scale = fitOf(size) * (Number.isFinite(view.scale) ? view.scale : 1)
  if (!(scale > 0)) return { lon: 0, lat: 0 }
  const worldX = (x - view.tx) / scale
  const worldY = (y - view.ty) / scale
  const lon = LON_MIN + (worldX / WORLD_WIDTH) * (LON_MAX - LON_MIN)
  const merc = Y_TOP - (worldY / WORLD_HEIGHT) * (Y_TOP - Y_BOTTOM)
  const lat = (2 * Math.atan(Math.exp(merc)) - Math.PI / 2) / DEG
  return { lon, lat }
}

/** 黄金角：同国多个阵地围着国家中心点散开时，用黄金角螺旋保证「确定、均匀、不重叠」。 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
/** 第 k 个偏移的半径 = 17 * √k px；屏幕上始终是像素，所以放缩时不会互相压住。 */
const CITY_STACK_PX = 22
const SPIRAL_STEP_PX = 17

/**
 * 把节点摆到它自己的城市（认得出来时）或国家中心点上；
 * 同一坐标上的多个节点沿黄金角螺旋偏移。
 *
 * 坐标优先级：节点名里的城市（lib/geocode.ts）> 国家中心点（data/countries.ts）。
 * 只按国家摆会把所有美国机器堆在堪萨斯，实测偏差可达 80+px（见 data/cities.ts）。
 */
export function placeNodes(
  nodes: readonly PlaceableNode[],
  size: Size,
  view: MapView,
): { placed: Map<number, Point>; unplotted: number[] } {
  const groups = new Map<string, number[]>()
  const unplotted: number[] = []
  /** 城市命中时的精确坐标；没命中才回退到国家中心点。 */
  const exact = new Map<number, CityPoint>()

  for (const node of nodes) {
    const code = typeof node.country === "string" ? node.country.trim().toUpperCase() : ""
    const city = cityOf(node.name ?? "", code)
    if (city) {
      exact.set(node.id, city)
      // 用城市坐标做去重键：同一城市多台机器仍然要螺旋散开。
      const key = `city:${city.lat.toFixed(3)},${city.lon.toFixed(3)}`
      const group = groups.get(key)
      if (group === undefined) groups.set(key, [node.id])
      else group.push(node.id)
      continue
    }
    if (code === "" || COUNTRIES[code] === undefined) {
      unplotted.push(node.id)
      continue
    }
    const group = groups.get(code)
    if (group === undefined) groups.set(code, [node.id])
    else group.push(node.id)
  }

  const placed = new Map<number, Point>()
  for (const [code, ids] of groups) {
    // 组的锚点：城市组用该城市坐标，国家组用国家中心点。
    const center: { lat: number; lon: number } =
      code.startsWith("city:") ? (exact.get(ids[0]) as CityPoint) : COUNTRIES[code]
    const base = project(center.lon, center.lat, size, view)
    // 同组节点按 id 排序后分配第 k 位：输入顺序不同也得到同一张图，点名/选中不会跳位。
    ids.sort((a, b) => a - b)
    /**
     * 同城第 k 台的偏移。
     *
     * 城市组（同一个 Incl. 城市）用**紧凑竖向摞列**：标签一律摆在图钉右侧，
     * 竖向每 22px 一台，正好是标签高度的 2/3，三个标签能并排放下而不打架。
     * 用黄金角螺旋的话，三台机会散在半径 20~35px 的一圈里，
     * 每个方向都「够到一点」，结果谁的标签都放不下 —— 实测首尔三台必然重叠。
     *
     * 国家组（认不出城市）仍用黄金角螺旋：那批机器本来就没有精确位置，
     * 螺旋能保证它们在地图上是「一片散点」而不是一根竖线。
     */
    const isCity = code.startsWith("city:")
    for (let k = 0; k < ids.length; k++) {
      if (k === 0) {
        placed.set(ids[0], { x: base.x, y: base.y })
        continue
      }
      if (isCity) {
        placed.set(ids[k], { x: base.x, y: base.y + k * CITY_STACK_PX })
        continue
      }
      const radius = SPIRAL_STEP_PX * Math.sqrt(k)
      const angle = k * GOLDEN_ANGLE
      placed.set(ids[k], {
        x: base.x + Math.cos(angle) * radius,
        y: base.y + Math.sin(angle) * radius,
      })
    }
  }
  return { placed, unplotted }
}

/**
 * 比例尺：赤道 40075 km / 世界宽 1000 / 有效缩放（fit * scale）。
 * 单位是「每 CSS 像素多少 km」；尺寸为 0（还没测量出来）时返回 Infinity，调用方显示占位即可。
 */
export function kmPerPx(size: Size, view: MapView): number {
  const effective = fitOf(size) * (Number.isFinite(view.scale) ? view.scale : 1)
  return effective > 0 ? EARTH_EQUATOR_KM / WORLD_WIDTH / effective : Number.POSITIVE_INFINITY
}

/** 缩放夹到 [1, 4.5]；NaN/Infinity 回落到 1，避免一次坏手势把视图搞成 NaN。 */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_SCALE
  return clamp(scale, MIN_SCALE, MAX_SCALE)
}

/**
 * 平移夹取：地图不能整张飘出容器。每条边最多溢出视口的 25%
 * （内容比可移动范围还小的极端尺寸下退化为居中）。
 */
function clampAxis(value: number, content: number, viewport: number): number {
  const min = viewport * (1 - PAN_OVERFLOW) - content
  const max = viewport * PAN_OVERFLOW
  if (min > max) return (viewport - content) / 2
  return clamp(value, min, max)
}

/** 缩放 + 平移一起做夹取（scale 越界也一并修正）。 */
export function clampView(view: MapView, size: Size): MapView {
  const scale = clampScale(view.scale)
  const fit = fitOf(size)
  if (fit <= 0) return { scale, tx: 0, ty: 0 }
  const contentW = WORLD_WIDTH * fit * scale
  const contentH = WORLD_HEIGHT * fit * scale
  return {
    scale,
    tx: clampAxis(Number.isFinite(view.tx) ? view.tx : 0, contentW, size.w),
    ty: clampAxis(Number.isFinite(view.ty) ? view.ty : 0, contentH, size.h),
  }
}
