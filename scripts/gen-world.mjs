#!/usr/bin/env node
/**
 * 生成世界底图数据（src/data/world.ts）与国家中心点（src/data/countries.ts）。
 *
 * 为什么自己写 TopoJSON 解码：运行时不许加依赖（DESIGN §6），而 world-atlas 的
 * land-110m.json 只是「增量编码的整数弧 + 一个线性 transform」，解码不到 40 行；
 * 为了一个静态底图引 topojson-client 不划算。
 *
 * 为什么离线优先：构建/复查不该依赖网络。tools/cache/（已 gitignore）有文件就直接读，
 * 只有缓存缺失（或 --refresh）才去 CDN 取；取到立刻写缓存，之后断网也能重跑。
 *
 * 数据源（public domain / 可再分发，出处写进产物头注释）：
 *   - 陆地：Natural Earth 110m land，经 world-atlas@2 的 TopoJSON 分发。
 *   - 国家：world-countries@5.1.0（mledoze/countries 的 npm 打包版），cca2 + name.common + latlng。
 *
 * 产物稳定性：不写时间戳、不用随机数；环顺序 = 源数据顺序，国家按 cca2 字典序。
 * 重复运行会打印「未变化 / 已更新」，可据此判断提交的生成物是否过期。
 *
 * 用法：
 *   node scripts/gen-world.mjs            # 缓存缺失才联机
 *   node scripts/gen-world.mjs --refresh  # 强制重新下载（然后重写缓存）
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const CACHE_DIR = resolve(ROOT, "tools/cache")
const OUT_DIR = resolve(ROOT, "src/data")
const OUT_WORLD = resolve(OUT_DIR, "world.ts")
const OUT_COUNTRIES = resolve(OUT_DIR, "countries.ts")

/* ─────────────────────────── 世界窗口（必须与 src/lib/projection.ts 的 WORLD 一致） ─────────────────────────── */

/** 世界逻辑宽度：1000 个世界单位。投影模块按同样的公式算出高度。 */
const WORLD_WIDTH = 1000
const LON_MIN = -180
const LON_MAX = 180
/** 纬度裁剪：北到 74°（格陵兰顶），南到 −58°（去掉南极洲与南冰洋）。 */
const LAT_MIN = -58
const LAT_MAX = 74

const DEG = Math.PI / 180
const mercatorY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2))
const Y_TOP = mercatorY(LAT_MAX)
const Y_BOTTOM = mercatorY(LAT_MIN)
const WORLD_HEIGHT = (WORLD_WIDTH * (Y_TOP - Y_BOTTOM)) / (2 * Math.PI)

/** 点阵步长（世界单位，≈ 地图在 fit 时的屏幕像素）。 */
const DOT_STEP = 6.5

/* ────────────────────────────── 数据源与缓存 ────────────────────────────── */

const LAND_CACHE = resolve(CACHE_DIR, "land-110m.json")
const COUNTRY_CACHE = resolve(CACHE_DIR, "countries.json")

const LAND_URLS = [
  "https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json",
  "https://unpkg.com/world-atlas@2/land-110m.json",
]
const COUNTRY_URLS = [
  "https://cdn.jsdelivr.net/npm/world-countries@5.1.0/dist/countries.json",
  "https://unpkg.com/world-countries@5.1.0/dist/countries.json",
]

const refresh = process.argv.includes("--refresh")

/**
 * 有缓存读缓存，没有才下载；下载成功写回缓存。
 * 返回解析好的 JSON。坏缓存（半截文件）会被重新下载覆盖。
 */
async function loadJson(cachePath, urls, label) {
  if (!refresh && existsSync(cachePath)) {
    try {
      return JSON.parse(readFileSync(cachePath, "utf8"))
    } catch {
      console.warn(`[world] ${label} 缓存读不出来，重新下载：${cachePath}`)
    }
  }
  mkdirSync(CACHE_DIR, { recursive: true })
  let lastError = null
  for (const url of urls) {
    try {
      console.log(`[world] 下载 ${label}: ${url}`)
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      const parsed = JSON.parse(text)
      // 先写临时文件再改名：半截下载不会留下坏缓存。
      const tmp = `${cachePath}.tmp`
      writeFileSync(tmp, text)
      renameSync(tmp, cachePath)
      return parsed
    } catch (error) {
      lastError = error
      console.warn(`[world] 下载失败（${url}）：${error.message}`)
    }
  }
  throw new Error(
    `[world] 取不到 ${label}，且 tools/cache 里没有缓存：${lastError?.message ?? "unknown"}\n` +
      `       联网跑一次即可，缓存会留在 tools/cache/（gitignore），之后可离线重跑。`,
  )
}

/* ────────────────────────────── TopoJSON 解码 ────────────────────────────── */

/**
 * 把 TopoJSON 的 land 对象展开成「多边形 → 环 → 点」：
 *   polygons: number[][][]  // [polygon][ring][point] = [lon, lat]
 *
 * TopoJSON 的弧是量化后的增量编码：先累加，再乘 transform.scale 加 translate。
 * 环由若干弧拼成；负索引表示反向弧；相邻弧共享端点（拼接时跳过重复的首点）。
 */
function decodeLand(topo) {
  if (topo.type !== "Topology" || !topo.objects?.land) {
    throw new Error("[world] land-110m.json 格式不对：缺少 Topology.objects.land")
  }
  const scale = topo.transform?.scale ?? [1, 1]
  const translate = topo.transform?.translate ?? [0, 0]

  // 每条弧解码成绝对经纬度点，只算一次。
  const arcs = topo.arcs.map((arc) => {
    let qx = 0
    let qy = 0
    const points = new Array(arc.length)
    for (let i = 0; i < arc.length; i++) {
      qx += arc[i][0]
      qy += arc[i][1]
      points[i] = [qx * scale[0] + translate[0], qy * scale[1] + translate[1]]
    }
    return points
  })

  const rings = [] // [ring][point] = [lon, lat]；环不显式闭合
  const pushRing = (arcIndexes) => {
    const points = []
    for (const rawIndex of arcIndexes) {
      const forward = rawIndex >= 0
      const arc = forward ? arcs[rawIndex] : arcs[-rawIndex - 1]
      const from = forward ? 0 : arc.length - 1
      const to = forward ? arc.length : -1
      const step = forward ? 1 : -1
      for (let i = from; i !== to; i += step) {
        const point = arc[i]
        const prev = points.length > 0 ? points[points.length - 1] : null
        // 相邻弧共享端点：拼接时只跳过完全重合的那个点。
        if (prev && Math.abs(prev[0] - point[0]) < 1e-9 && Math.abs(prev[1] - point[1]) < 1e-9) continue
        points.push(point)
      }
    }
    if (points.length >= 3) rings.push(points)
  }

  const visit = (geometry) => {
    if (geometry.type === "GeometryCollection") {
      for (const child of geometry.geometries) visit(child)
      return
    }
    if (geometry.type === "Polygon") {
      for (const ring of geometry.arcs) pushRing(ring)
      return
    }
    if (geometry.type === "MultiPolygon") {
      for (const polygon of geometry.arcs) {
        for (const ring of polygon) pushRing(ring)
      }
      return
    }
    throw new Error(`[world] 不认识的 geometry 类型：${geometry.type}`)
  }
  visit(topo.objects.land)
  return rings
}

/* ────────────────────────────── 投影 / 裁剪 / 抽稀 ────────────────────────────── */

/**
 * 把跨 ±180° 经线的环「拉直」成连续经度。
 *
 * 为什么必须处理：Natural Earth 的陆地环用 -180 → +180 的跳变表示跨日界线
 * （俄罗斯楚科奇、Wrangel 岛、斐济都是这样）。直接投影会在世界地图上拉出一条
 * 横贯全图的假线段，even-odd 填充还会因此多补出一片假陆地。
 * 拉直后由 wrapRingCopies 生成 ±360° 的可见副本，各自裁剪后拼回窗口两侧。
 */
function unwrapRing(ring) {
  const points = [[ring[0][0], ring[0][1]]]
  for (let i = 1; i < ring.length; i++) {
    const previousLon = points[points.length - 1][0]
    let lon = ring[i][0]
    // 把跳变折回到上一个点的 ±180° 以内（普通相邻点 diff < 180，这里不动）。
    lon -= 360 * Math.round((lon - previousLon) / 360)
    points.push([lon, ring[i][1]])
  }
  // 环的闭合边也可能跨经线：补一个「平移到末点旁边」的首点作为闭合点。
  const lastLon = points[points.length - 1][0]
  const closedFirstLon = points[0][0] - 360 * Math.round((points[0][0] - lastLon) / 360)
  if (Math.abs(closedFirstLon - points[0][0]) > 1e-9) points.push([closedFirstLon, points[0][1]])
  return points
}

/**
 * 拉直后的环可能整个在窗口外（比如经度 -377..-169 的楚科奇）。
 * 窗口只有 360° 宽，所以可见副本最多 2 个：把环按 ±360° 平移，取与窗口有正重叠的那些。
 */
function wrapRingCopies(ring) {
  let minLon = Infinity
  let maxLon = -Infinity
  for (const [lon] of ring) {
    if (lon < minLon) minLon = lon
    if (lon > maxLon) maxLon = lon
  }
  const copies = []
  for (let k = -2; k <= 2; k++) {
    const shift = k * 360
    const overlap = Math.min(maxLon + shift, LON_MAX) - Math.max(minLon + shift, LON_MIN)
    if (!(overlap > 1e-9)) continue
    copies.push(ring.map(([lon, lat]) => [lon + shift, lat]))
  }
  return copies
}

/** 经纬度 → 世界坐标（x∈[0,1000]，y∈[0,worldHeight]，北在上）。 */
function projectLonLat(lon, lat) {
  const x = ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * WORLD_WIDTH
  const y = ((Y_TOP - mercatorY(lat)) / (Y_TOP - Y_BOTTOM)) * WORLD_HEIGHT
  return [x, y]
}

/**
 * Sutherland–Hodgman：把环裁剪到世界矩形。
 * 为什么必须真裁剪而不是把 y 夹到边界：格陵兰/俄罗斯北部会压成一条水平实心带，
 * 而矩形裁剪保留的是一条真正的海岸线。
 */
function clipRingToWorld(ring) {
  let points = ring
  const edges = [
    (p) => p[1] >= 0,
    (p) => p[1] <= WORLD_HEIGHT,
    (p) => p[0] >= 0,
    (p) => p[0] <= WORLD_WIDTH,
  ]
  const axes = [1, 1, 0, 0]
  const bounds = [0, WORLD_HEIGHT, 0, WORLD_WIDTH]
  for (let e = 0; e < edges.length; e++) {
    const inside = edges[e]
    const axis = axes[e]
    const bound = bounds[e]
    const out = []
    for (let i = 0; i < points.length; i++) {
      const cur = points[i]
      const prev = points[(i + points.length - 1) % points.length]
      const curIn = inside(cur)
      const prevIn = inside(prev)
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur, axis, bound))
        out.push(cur)
      } else if (prevIn) {
        out.push(intersect(prev, cur, axis, bound))
      }
    }
    points = out
    if (points.length < 3) return []
  }
  return points
}

function intersect(a, b, axis, bound) {
  const t = (bound - a[axis]) / (b[axis] - a[axis])
  return axis === 0
    ? [bound, a[1] + (b[1] - a[1]) * t]
    : [a[0] + (b[0] - a[0]) * t, bound]
}

/** 去掉连续重复点与首尾重合点（裁剪/拼接会留下它们）。 */
function dedupe(ring) {
  const out = []
  for (const point of ring) {
    const prev = out.length > 0 ? out[out.length - 1] : null
    if (prev && Math.abs(prev[0] - point[0]) < 1e-7 && Math.abs(prev[1] - point[1]) < 1e-7) continue
    out.push(point)
  }
  while (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.abs(first[0] - last[0]) < 1e-7 && Math.abs(first[1] - last[1]) < 1e-7) out.pop()
    else break
  }
  return out
}

/** 环面积（鞋带公式，世界坐标）。 */
function ringArea(ring) {
  let area = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    area += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(area) / 2
}

/** Ramer–Douglas–Peucker：把折线抽稀到「点到保留折线的最大距离 ≤ tolerance」。 */
function simplifyRdp(points, tolerance) {
  if (points.length <= 2) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const tolerance2 = tolerance * tolerance
  const stack = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop()
    const x1 = points[first][0]
    const y1 = points[first][1]
    const x2 = points[last][0]
    const y2 = points[last][1]
    const dx = x2 - x1
    const dy = y2 - y1
    const length2 = dx * dx + dy * dy
    let maxDistance2 = -1
    let maxIndex = -1
    for (let i = first + 1; i < last; i++) {
      const px = points[i][0]
      const py = points[i][1]
      let distance2
      if (length2 === 0) {
        const ex = px - x1
        const ey = py - y1
        distance2 = ex * ex + ey * ey
      } else {
        const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / length2))
        const ex = px - (x1 + t * dx)
        const ey = py - (y1 + t * dy)
        distance2 = ex * ex + ey * ey
      }
      if (distance2 > maxDistance2) {
        maxDistance2 = distance2
        maxIndex = i
      }
    }
    if (maxIndex !== -1 && maxDistance2 > tolerance2) {
      keep[maxIndex] = 1
      stack.push([first, maxIndex], [maxIndex, last])
    }
  }
  return points.filter((_, index) => keep[index] === 1)
}

/**
 * 环的抽稀：先把环闭合成首尾同点的折线再跑 RDP，
 * 否则「最后一点 → 第一点」这段闭合边永远不会被检查到，环会变尖。
 */
function simplifyRing(ring, tolerance) {
  const closed = [...ring, ring[0]]
  const simplified = simplifyRdp(closed, tolerance)
  simplified.pop() // 去掉补上的收尾点，SVG 的 Z 会闭合
  return simplified
}

/* ────────────────────────────── 陆地路径 / 半调点阵 ────────────────────────────── */

/** 世界坐标保留 2 位小数；Number(x).toString() 去掉 42.50 这种多余零，路径更小。 */
function fmt2(value) {
  const rounded = Math.round(value * 100) / 100
  if (Object.is(rounded, -0)) return "0"
  return String(rounded)
}

/** 世界坐标点数组 → SVG path（每个环一个 M…L…Z 子路径，用 evenodd 填充）。 */
function ringsToPath(rings) {
  const parts = []
  for (const ring of rings) {
    const first = ring[0]
    const chunk = [`M${fmt2(first[0])} ${fmt2(first[1])}`]
    for (let i = 1; i < ring.length; i++) {
      const point = ring[i]
      chunk.push(`L${fmt2(point[0])} ${fmt2(point[1])}`)
    }
    chunk.push("Z")
    parts.push(chunk.join(""))
  }
  return parts.join("")
}

/**
 * 半调点阵：按行扫描（奇偶规则）求出陆地区间，再在 6.5 世界单位的网格上取点。
 * 为什么不用逐点 point-in-polygon：行扫描是 O(行 × 边)，一次就够；逐点要乘上点数量。
 * 收缩 1 个世界单位，避免点压在海岸线上显得脏。
 */
function landDots(rings) {
  const dots = []
  const rowStart = DOT_STEP / 2
  for (let y = rowStart; y <= WORLD_HEIGHT - rowStart; y += DOT_STEP) {
    const crossings = []
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % ring.length]
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
          crossings.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
        }
      }
    }
    crossings.sort((a, b) => a - b)
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const left = crossings[i] + 1
      const right = crossings[i + 1] - 1
      if (right <= left) continue
      const firstColumn = Math.ceil((left - rowStart) / DOT_STEP)
      for (let column = firstColumn; ; column++) {
        const x = rowStart + column * DOT_STEP
        if (x >= right) break
        dots.push(Math.round(x), Math.round(y))
      }
    }
  }
  return dots
}

/* ────────────────────────────── 国家中心点 ────────────────────────────── */

function buildCountries(raw) {
  if (!Array.isArray(raw)) throw new Error("[world] countries.json 应该是数组")
  const entries = []
  for (const country of raw) {
    const code = typeof country?.cca2 === "string" ? country.cca2.toUpperCase() : ""
    const name = country?.name?.common
    const latlng = country?.latlng
    // 契约：缺 latlng 的国家跳过（没有中心点就没法落图钉）。
    if (!/^[A-Z]{2}$/.test(code)) continue
    if (typeof name !== "string" || name.length === 0) continue
    if (!Array.isArray(latlng) || latlng.length < 2) continue
    const lat = Number(latlng[0])
    const lon = Number(latlng[1])
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue
    entries.push({ code, name, lat: Math.round(lat * 10_000) / 10_000, lon: Math.round(lon * 10_000) / 10_000 })
  }
  entries.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const seen = new Set()
  for (const entry of entries) {
    if (seen.has(entry.code)) throw new Error(`[world] 国家码重复：${entry.code}`)
    seen.add(entry.code)
  }
  return entries
}

/* ────────────────────────────── 自检 ────────────────────────────── */

function check(condition, message) {
  if (!condition) throw new Error(`[world] 自检失败：${message}`)
}

function parsePath(path) {
  const numbers = path.match(/-?\d+(?:\.\d+)?/g) ?? []
  const values = numbers.map(Number)
  for (const value of values) check(Number.isFinite(value), `path 里有非数字：${value}`)
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < values.length; i += 2) {
    const x = values[i]
    const y = values[i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return {
    points: values.length / 2,
    subpaths: (path.match(/Z/g) ?? []).length,
    moves: (path.match(/M/g) ?? []).length,
    bbox: { minX, maxX, minY, maxY },
  }
}

/**
 * 统计「横贯全图的水平线段」：正常海岸线不会在 150 个世界单位里一纬度都不换。
 * 出现这种线段说明跨日界线的环没拆干净（会在世界地图上拉一条假边），必须报错。
 */
function countWrapSegments(path) {
  let count = 0
  for (const subpath of path.split("Z")) {
    if (subpath.length === 0) continue
    const numbers = subpath.match(/-?\d+(?:\.\d+)?/g) ?? []
    const points = []
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      points.push([Number(numbers[i]), Number(numbers[i + 1])])
    }
    for (let i = 0; i < points.length; i++) {
      const a = points[i]
      const b = points[(i + 1) % points.length]
      if (Math.abs(b[1] - a[1]) < 0.5 && Math.abs(b[0] - a[0]) > 150) count++
    }
  }
  return count
}

function bboxOfDots(dots) {  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < dots.length; i += 2) {
    const x = dots[i]
    const y = dots[i + 1]
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("[world] LAND_DOTS 必须是整数")
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return { minX, maxX, minY, maxY }
}

/* ────────────────────────────── 产物文件 ────────────────────────────── */

const HEADER = `/**
 * 自动生成，请勿手改 —— 运行 \`npm run world\` 重新生成（scripts/gen-world.mjs）。
 * 数据源：Natural Earth 110m land（public domain），经 world-atlas@2 TopoJSON 分发；
 * 已投影为墨卡托、裁剪到 lat ∈ [${LAT_MIN}, ${LAT_MAX}]、经度 [-180, 180]，并抽稀到 1 世界单位以内。
 * 世界坐标与 src/lib/projection.ts 的 WORLD 对齐：宽 ${WORLD_WIDTH}，高 ${WORLD_HEIGHT.toFixed(4)}。
 */`

function renderWorld(path, dots) {
  return `${HEADER}
export const LAND_PATH = "${path}"

/** 陆地半调点阵：x0,y0,x1,y1,…（世界坐标，Int16，步长约 ${DOT_STEP}）。用 evenodd 语义落在陆地上。 */
export const LAND_DOTS = new Int16Array([${dots.join(",")}])
`
}

function renderCountries(entries) {
  const lines = entries.map((entry) => {
    return `  ${entry.code}: { name: ${JSON.stringify(entry.name)}, lat: ${entry.lat}, lon: ${entry.lon} },`
  })
  return `/**
 * 自动生成，请勿手改 —— 运行 \`npm run world\` 重新生成（scripts/gen-world.mjs）。
 * 数据源：world-countries@5.1.0（cca2 + name.common + latlng）。缺 latlng 的国家已跳过。
 * 用途：沙盘按 Node.country 取国家中心点；命中不了的国家由 projection.placeNodes 放进 unplotted。
 */
export type CountryPoint = { name: string; lat: number; lon: number }

export const COUNTRIES: Record<string, CountryPoint> = {
${lines.join("\n")}
}
`
}

function writeIfChanged(file, content, label) {
  const previous = existsSync(file) ? readFileSync(file, "utf8") : null
  if (previous === content) {
    console.log(`[world] ${label} 未变化（${Buffer.byteLength(content)} bytes）`)
    return false
  }
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(file, content)
  console.log(`[world] ${label} 已更新（${Buffer.byteLength(content)} bytes）`)
  return true
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

async function main() {
  const started = Date.now()
  console.log(
    `[world] 世界窗口 ${WORLD_WIDTH}×${WORLD_HEIGHT.toFixed(4)}（lon ${LON_MIN}..${LON_MAX}, lat ${LAT_MIN}..${LAT_MAX}）`,
  )

  const topo = await loadJson(LAND_CACHE, LAND_URLS, "land-110m")
  const countriesRaw = await loadJson(COUNTRY_CACHE, COUNTRY_URLS, "countries")

  /* 1. 解码 + 投影 + 裁剪。 */
  const lonLatRings = decodeLand(topo)
  check(lonLatRings.length >= 100, `陆地环太少（${lonLatRings.length}）`)
  let rawPoints = 0
  for (const ring of lonLatRings) rawPoints += ring.length

  const clipped = []
  for (const lonLatRing of lonLatRings) {
    // 跨日界线的环先拉直，再按 ±360° 平移出窗口能看见的副本；
    // 普通环只有一个副本，和原来完全一致。
    for (const copy of wrapRingCopies(unwrapRing(lonLatRing))) {
      // 南极点/北极圈外的环在投影后会被裁剪掉；这里不预先过滤，统一交给矩形裁剪。
      const worldRing = dedupe(copy.map(([lon, lat]) => projectLonLat(lon, lat)))
      if (worldRing.length < 3) continue
      const ring = clipRingToWorld(worldRing)
      if (ring.length < 3) continue
      if (ringArea(ring) < 0.8) continue // 面积不到 1 世界单位²的小岛画出来只是一粒噪点
      const simplified = simplifyRing(dedupe(ring), 0.3)
      if (simplified.length < 3) continue
      clipped.push(simplified)
    }
  }
  check(clipped.length >= 80, `裁剪后陆地环太少（${clipped.length}）`)

  /* 2. 点阵用未抽稀的裁剪环：海岸线精度对半调图案更重要。 */
  const dots = landDots(clipped)
  check(dots.length % 2 === 0, "点阵坐标数必须是偶数")

  /* 3. SVG path。 */
  const path = ringsToPath(clipped)
  const parsedPath = parsePath(path)
  const dotBox = bboxOfDots(dots)

  /* 4. 数量 / 包围盒自检：防数据源换版或解码写错后静默产出废图。 */
  check(parsedPath.subpaths === clipped.length, `path 子路径数 ${parsedPath.subpaths} ≠ 环数 ${clipped.length}`)
  check(parsedPath.moves === parsedPath.subpaths, "path 的 M 与 Z 数量不一致")
  check(parsedPath.points >= 1500, `path 点数太少（${parsedPath.points}）`)
  const wrapSegments = countWrapSegments(path)
  check(wrapSegments === 0, `path 里有 ${wrapSegments} 条横贯全图的假线段（跨日界线的环没拆干净）`)
  check(parsedPath.bbox.minX >= -0.01 && parsedPath.bbox.maxX <= WORLD_WIDTH + 0.01, "path 越出世界宽度")
  check(parsedPath.bbox.minY >= -0.01 && parsedPath.bbox.maxY <= WORLD_HEIGHT + 0.01, "path 越出世界高度")
  check(parsedPath.bbox.maxX - parsedPath.bbox.minX > 900, "path 横向没有铺满世界（数据可能不是全球陆地）")
  check(parsedPath.bbox.maxY - parsedPath.bbox.minY > 350, "path 纵向跨度太小")

  check(dots.length / 2 >= 1500 && dots.length / 2 <= 8000, `点阵数量异常（${dots.length / 2}）`)
  check(dotBox.minX >= 0 && dotBox.maxX <= WORLD_WIDTH, "点阵越出世界宽度")
  check(dotBox.minY >= 0 && dotBox.maxY <= WORLD_HEIGHT, "点阵越出世界高度")
  check(dotBox.maxX - dotBox.minX > 800, "点阵横向覆盖太小")
  check(dotBox.maxY - dotBox.minY > 300, "点阵纵向覆盖太小")

  const worldTs = renderWorld(path, dots)
  check(Buffer.byteLength(worldTs) <= 120 * 1024, `world.ts 超过 120KB（${Buffer.byteLength(worldTs)}）`)

  /* 5. 国家中心点。 */
  const countries = buildCountries(countriesRaw)
  check(countries.length >= 200, `国家太少（${countries.length}）`)
  // 抽查几个已知坐标，防 lat/lon 顺序写反（反了会全在南极附近）。
  const spot = { US: [38, -97], CN: [35, 105], AU: [-27, 133], BR: [-10, -55] }
  for (const [code, [lat, lon]] of Object.entries(spot)) {
    const entry = countries.find((item) => item.code === code)
    check(entry !== undefined, `缺国家 ${code}`)
    check(Math.abs(entry.lat - lat) < 6 && Math.abs(entry.lon - lon) < 6, `${code} 中心点不对：${entry.lat},${entry.lon}`)
  }
  const countriesTs = renderCountries(countries)

  /* 6. 落盘（内容相同则不写，mtime 也不动）。 */
  const worldChanged = writeIfChanged(OUT_WORLD, worldTs, "src/data/world.ts")
  const countriesChanged = writeIfChanged(OUT_COUNTRIES, countriesTs, "src/data/countries.ts")

  console.log(
    `[world] 陆地环 ${clipped.length}（源点 ${rawPoints} → 抽稀后 ${parsedPath.points}）` +
      ` · path ${Buffer.byteLength(path)} bytes · 点阵 ${dots.length / 2} 个` +
      ` · 国家 ${countries.length} · 用时 ${Date.now() - started}ms`,
  )
  console.log(
    `[world] 路径包围盒 x[${parsedPath.bbox.minX.toFixed(1)}, ${parsedPath.bbox.maxX.toFixed(1)}] ` +
      `y[${parsedPath.bbox.minY.toFixed(1)}, ${parsedPath.bbox.maxY.toFixed(1)}]；` +
      `点阵包围盒 x[${dotBox.minX}, ${dotBox.maxX}] y[${dotBox.minY}, ${dotBox.maxY}]`,
  )
  console.log(`[world] 产物${worldChanged || countriesChanged ? "有更新" : "未变化"}；world.ts ${Buffer.byteLength(worldTs)} bytes`)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
