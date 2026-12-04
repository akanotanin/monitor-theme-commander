/**
 * src/lib/projection.ts 的纯函数单测。
 *
 * 为什么不用测试框架：scripts/test.mjs 会把每个 *.test.ts 用
 * `node --experimental-strip-types <file>` 单独跑，退出码即结果（DESIGN §7）。
 * 所以这里用顶层的断言；断言失败会抛错 → 进程退出码 1。
 *
 * 为什么不用 node:assert/strict：tsconfig.app.json 的 types 只声明了 ["vite/client"]，
 * `node:` 内建模块在 tsc -b 里解析不到 @types/node（那两处都不是本文件的所有权）。
 * 所以这里带一个 20 行的最小断言，语义与 assert/strict 相同（不等即抛错）。
 */
import {
  EARTH_EQUATOR_KM,
  MAX_SCALE,
  MIN_SCALE,
  WORLD,
  clampScale,
  clampView,
  fitOf,
  fitView,
  kmPerPx,
  placeNodes,
  project,
  unproject,
  worldPoint,
} from "./projection.ts"
import { COUNTRIES } from "../data/countries.ts"

function show(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || value === undefined) return String(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function fail(message: string): never {
  throw new Error(message)
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

const assert = {
  ok(value: unknown, message = "assert.ok 失败"): void {
    if (!value) fail(message)
  },
  equal(actual: unknown, expected: unknown, message = "assert.equal 失败"): void {
    // Object.is：区分 0 / -0 与 NaN 的语义与 strict 断言一致。
    if (!Object.is(actual, expected)) fail(`${message}: ${show(actual)} !== ${show(expected)}`)
  },
  deepEqual(actual: unknown, expected: unknown, message = "assert.deepEqual 失败"): void {
    if (!deepEqual(actual, expected)) fail(`${message}: ${show(actual)} 与 ${show(expected)} 不相等`)
  },
  notDeepEqual(actual: unknown, expected: unknown, message = "assert.notDeepEqual 失败"): void {
    if (deepEqual(actual, expected)) fail(`${message}: 两个值不应相等：${show(actual)}`)
  },
}

let passed = 0

function test(name: string, run: () => void): void {
  try {
    run()
    passed++
    console.log(`✓ ${name}`)
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

function approx(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} ≠ ${expected}（容差 ${tolerance}）`,
  )
}

/* 两种典型容器：宽屏横条（高度决定 fit）与竖屏手机（宽度决定 fit）。 */
const WIDE = { w: 1200, h: 520 }
const TALL = { w: 900, h: 900 }
const MOBILE = { w: 390, h: 844 }

const WIDE_VIEW = fitView(WIDE)

test("WORLD 常量：宽 1000、高度由墨卡托裁剪窗口算出", () => {
  assert.equal(WORLD.width, 1000)
  approx(WORLD.height, 511.113, 0.01, "WORLD.height")
  assert.deepEqual([WORLD.lonMin, WORLD.lonMax, WORLD.latMin, WORLD.latMax], [-180, 180, -58, 74])
})

test("0,0 投影落在世界中心附近（横向正中，纵向略低于中心）", () => {
  const point = project(0, 0, WIDE, WIDE_VIEW)
  // 经度窗口对称 → 本初子午线正好在容器横向中心。
  approx(point.x, WIDE.w / 2, 1e-6, "0,0 的 x")
  // 纬度窗口 [-58, 74] 偏北，赤道落在世界高度的 61% 处；不是几何中心，这是刻意的裁剪结果。
  assert.ok(point.y > WIDE.h * 0.5, `0,0 应在中心线以下，实际 y=${point.y}`)
  assert.ok(point.y < WIDE.h * 0.75, `0,0 不应掉到地图下四分之一，实际 y=${point.y}`)
})

test("经度左右对称：±lon 关于容器中线镜像", () => {
  for (const lon of [30, 60, 120, 170]) {
    const east = project(lon, 20, WIDE, WIDE_VIEW)
    const west = project(-lon, 20, WIDE, WIDE_VIEW)
    approx(east.x + west.x, WIDE.w, 1e-6, `±${lon}° 的 x 和`)
    approx(east.y, west.y, 1e-9, `±${lon}° 的 y`)
  }
})

test("纬度裁剪：±90° 压到 [-58, 74] 的上下边", () => {
  const north = project(0, 90, WIDE, WIDE_VIEW)
  const clippedNorth = project(0, WORLD.latMax, WIDE, WIDE_VIEW)
  const south = project(0, -90, WIDE, WIDE_VIEW)
  const clippedSouth = project(0, WORLD.latMin, WIDE, WIDE_VIEW)
  approx(north.y, clippedNorth.y, 1e-9, "北纬裁剪")
  approx(south.y, clippedSouth.y, 1e-9, "南纬裁剪")
  assert.deepEqual(worldPoint(0, 90), worldPoint(0, 74))
  assert.deepEqual(worldPoint(0, -90), worldPoint(0, -58))
  // 裁剪后的上下边就是世界框的上下边。
  approx(north.y, WIDE_VIEW.ty, 1e-6, "世界北边")
  approx(south.y, WIDE_VIEW.ty + WORLD.height * fitOf(WIDE), 1e-6, "世界南边")
  // 经度也夹在 ±180°：越界的点落到左右边框上，不会画出世界。
  assert.equal(worldPoint(270, 0).x, WORLD.width)
  assert.equal(worldPoint(-270, 0).x, 0)
})

test("fitView 居中：世界框在容器里水平/垂直居中，且不越界", () => {
  for (const size of [WIDE, TALL, MOBILE]) {
    const fit = fitOf(size)
    approx(fit, Math.min(size.w / WORLD.width, size.h / WORLD.height), 1e-12, "fit")
    const view = fitView(size)
    assert.equal(view.scale, 1)
    approx(view.tx, (size.w - WORLD.width * fit) / 2, 1e-9, "tx")
    approx(view.ty, (size.h - WORLD.height * fit) / 2, 1e-9, "ty")
    // 世界四角在屏幕上的位置：西北角 = (tx, ty)，东南角 = (tx + 宽, ty + 高)。
    const northWest = project(WORLD.lonMin, WORLD.latMax, size, view)
    const southEast = project(WORLD.lonMax, WORLD.latMin, size, view)
    approx(northWest.x, view.tx, 1e-6, "西北角 x")
    approx(northWest.y, view.ty, 1e-6, "西北角 y")
    approx(southEast.x - northWest.x, WORLD.width * fit, 1e-6, "世界屏幕宽")
    approx(southEast.y - northWest.y, WORLD.height * fit, 1e-6, "世界屏幕高")
    assert.ok(northWest.x >= -1e-6 && southEast.x <= size.w + 1e-6, "世界框超出容器宽度")
    assert.ok(northWest.y >= -1e-6 && southEast.y <= size.h + 1e-6, "世界框超出容器高度")
  }
})

test("fitOf 对 0 / 负尺寸返回 0（容器还没测出来时不除零）", () => {
  assert.equal(fitOf({ w: 0, h: 0 }), 0)
  assert.equal(fitOf({ w: -10, h: 100 }), 0)
  assert.equal(fitOf({ w: 100, h: 0 }), 0)
})

test("project / unproject 互逆", () => {
  const zoomed = { scale: 2.4, tx: -180, ty: -90 }
  const samples: Array<[number, number]> = [
    [0, 0],
    [-122.4, 37.8],
    [139.7, 35.7],
    [103.8, 1.35],
    [-43.2, -22.9],
    [151.2, -33.9],
    [-58, -34.6],
  ]
  for (const [lon, lat] of samples) {
    const screen = project(lon, lat, WIDE, zoomed)
    const back = unproject(screen.x, screen.y, WIDE, zoomed)
    approx(back.lon, lon, 1e-6, `经度回代 ${lon}`)
    approx(back.lat, lat, 1e-6, `纬度回代 ${lat}`)
  }
})

test("placeNodes：确定性、同国黄金角螺旋、未定位单独返回", () => {
  const nodes = [
    { id: 7, country: "CN" },
    { id: 2, country: "CN" },
    { id: 5, country: "CN" },
    { id: 9, country: "US" },
    { id: 3, country: "" },
    { id: 4, country: "ZZ" },
    { id: 11, country: " us " },
  ]
  const first = placeNodes(nodes, WIDE, WIDE_VIEW)
  const second = placeNodes(nodes, WIDE, WIDE_VIEW)

  // 未定位：国家码为空或不在 COUNTRIES 里（" us " 大小写/空格应被归一化命中）。
  assert.deepEqual(first.unplotted, [3, 4])
  assert.equal(first.placed.size, 5)
  assert.ok(first.placed.has(9) && first.placed.has(11), "US 的两个节点都应落图")

  // 确定性：同一输入 → 完全相同的坐标；输入顺序打乱也不改变结果。
  for (const [id, point] of first.placed) {
    assert.deepEqual(second.placed.get(id), point)
  }
  const shuffled = placeNodes([...nodes].reverse(), WIDE, WIDE_VIEW)
  for (const [id, point] of first.placed) {
    assert.deepEqual(shuffled.placed.get(id), point)
  }

  // 黄金角螺旋：第 k 个节点距国家中心 17√k px；偏移是屏幕像素，缩放时不变。
  const base = project(COUNTRIES.CN.lon, COUNTRIES.CN.lat, WIDE, WIDE_VIEW)
  const distance = (point: { x: number; y: number }) => Math.hypot(point.x - base.x, point.y - base.y)
  approx(distance(first.placed.get(2)!), 0, 1e-9, "k=0 距中心")
  approx(distance(first.placed.get(5)!), 17, 1e-9, "k=1 距中心")
  approx(distance(first.placed.get(7)!), 17 * Math.SQRT2, 1e-9, "k=2 距中心")
  // 三个点互不重合（不重叠的最低要求）。
  const points = [2, 5, 7].map((id) => first.placed.get(id)!)
  assert.notDeepEqual(points[0], points[1])
  assert.notDeepEqual(points[1], points[2])
  assert.ok(Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) > 10, "同国图钉间距太小")

  // 放大后螺旋偏移仍是 17px：图钉之间不会因为 zoom 被拉开/压扁。
  const zoomed = placeNodes(nodes, WIDE, { scale: 3, tx: -200, ty: -140 })
  const zoomedBase = project(COUNTRIES.CN.lon, COUNTRIES.CN.lat, WIDE, { scale: 3, tx: -200, ty: -140 })
  approx(Math.hypot(zoomed.placed.get(5)!.x - zoomedBase.x, zoomed.placed.get(5)!.y - zoomedBase.y), 17, 1e-9, "放大后 k=1 半径")

  // 全部节点没有定位时 unplotted 全收、placed 为空。
  const none = placeNodes([{ id: 1, country: "NOPE" }], WIDE, WIDE_VIEW)
  assert.equal(none.placed.size, 0)
  assert.deepEqual(none.unplotted, [1])
})

test("kmPerPx：赤道周长 / 世界宽 / 有效缩放，随 zoom 单调变小", () => {
  const fit = fitOf(WIDE)
  const atFit = kmPerPx(WIDE, WIDE_VIEW)
  approx(atFit, EARTH_EQUATOR_KM / WORLD.width / fit, 1e-12, "fit 时比例尺")
  approx(atFit, 39.39, 0.05, "fit 时比例尺经验值")
  const at2 = kmPerPx(WIDE, { scale: 2, tx: 0, ty: 0 })
  const at4 = kmPerPx(WIDE, { scale: 4.5, tx: 0, ty: 0 })
  assert.ok(at2 < atFit && at4 < at2, "缩放越大，每像素代表的 km 越小")
  approx(atFit / at2, 2, 1e-9, "scale 2 的比例尺是 fit 的一半")
  // 尺寸未测出来时不给出误导性的 0。
  assert.equal(kmPerPx({ w: 0, h: 0 }, WIDE_VIEW), Number.POSITIVE_INFINITY)
})

test("clampScale / clampView：比例夹在 1–4.5，平移不允许把地图甩出容器", () => {
  assert.equal(clampScale(0.2), MIN_SCALE)
  assert.equal(clampScale(9), MAX_SCALE)
  assert.equal(clampScale(Number.NaN), MIN_SCALE)
  assert.equal(clampScale(Number.POSITIVE_INFINITY), MIN_SCALE)

  const fit = fitOf(WIDE)
  // 本次 clamp 会把 scale 修到 MAX_SCALE，内容尺寸要按修正后的比例算。
  const contentW = WORLD.width * fit * MAX_SCALE
  const contentH = WORLD.height * fit * MAX_SCALE
  const clamped = clampView({ scale: 9, tx: 99_999, ty: -99_999 }, WIDE)
  assert.equal(clamped.scale, MAX_SCALE)
  // 地图左边缘最多出界 25% 视口；右边缘最多缩进到 75% 视口处。
  assert.ok(clamped.tx <= WIDE.w * 0.25 + 1e-9, `tx 超出右溢上限：${clamped.tx}`)
  assert.ok(clamped.tx + contentW >= WIDE.w * 0.75 - 1e-9, "地图被推到看不见")
  assert.ok(clamped.ty + contentH >= WIDE.h * 0.75 - 1e-9, "地图纵向被推到看不见")

  // 合法视图原样返回（不会因为夹取自己漂移）。
  const legal = { scale: 2, tx: -100, ty: -40 }
  assert.deepEqual(clampView(legal, WIDE), legal)
})

console.log(`projection: ${passed} 个用例全部通过`)
