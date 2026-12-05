/**
 * 本地桩 hub（纯 Node，零依赖）—— COMMANDER 的数据地基。
 *
 * 仿极简探针（Monitor）hub 的公开接口，供 `npm run mock`、`vite dev` 代理、smoke / shot 使用：
 *   GET /api/me
 *   GET /api/nodes
 *   GET /api/ws[?gzip]                              2s 一帧快照；文本或二进制 gzip 帧
 *   GET /api/nodes/<id>/metrics?hours=&points=&series=metrics|ping
 *   GET /api/themes/commander/config
 *   静态伺服 dist/ + SPA 回退
 *
 * 调试控制端点（只给门禁脚本用，不属于 hub 契约）：
 *   GET /__ws?mode=text|gzip|off   运行时切换帧编码 / 关掉 WS
 *   GET /__stats                   连接数、帧数、请求计数、关站状态
 *   GET /__reset                   清计数、重建数据、恢复初始 WS 模式并重新开站
 *   GET /__close                   模拟「hub 关公开页」：此后 /api/me、/api/nodes 回 401
 *   GET /__open                    重新开站（/__close 的逆操作）
 *   GET /__slow[?ms=800]           运行时给 /api 加延迟（ms=0 关闭）
 *   GET /__mock                    mock 状态页（dist 缺失时 "/" 也回它）
 *
 * CLI 选项：
 *   --port=18790        监听端口（0 = 随机；与 vite.config.ts 的 dev proxy 目标一致）
 *   --host=127.0.0.1    监听地址
 *   --nodes=16          节点数（默认 16；特殊样本按固定下标，超出的按公式补）
 *   --slow[=800]        给 /api 响应加延迟
 *   --fail=ws,nodes,... 指定接口返回 500（ws,nodes,me,config,metrics,all）
 *   --ws=gzip|text|off  初始帧模式；缺省按请求是否带 ?gzip 决定
 *   --frame=2000        WS 帧间隔（ms）
 *   --live              WS 每帧给读数加确定性抖动（默认冻结，便于截图比对）
 *   --seed=...          数据种子（默认固定；同种子 → 同数据）
 *   --dist=dist         静态目录（默认 <repo>/dist）
 *   --verbose           每个请求打一行
 *   --help
 *
 * 数据契约严格按 src/lib/types.ts：不造字段；可选字段用 null / undefined 表示「老 agent
 * 不报」。时间口径：Node.last_seen / last_seen_ago 是秒；MetricsPoint.ts / PingPoint.ts
 * 是 epoch 毫秒。
 *
 * 为什么数据要确定性：smoke 断言「16 枚图钉」「LIVE」，shot 的截图要能前后比对；随机数
 * 一抖，diff 全是噪声。所以固定种子 + 固定特殊样本，唯一随时间走的是本次进程启动时算出
 * 的 last_seen / 到期日。
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join, normalize, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"

/* ────────────────────────────── 常量 ────────────────────────────── */

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)))
const KIB = 1024
const MIB = 1024 * KIB
const GIB = 1024 * MIB
const DAY_MS = 86_400_000
const DAY_S = 86_400
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const THEME_SHORT = "commander"
const DEFAULT_SEED = 20_261_205
const DEFAULT_PORT = 18_790
const SITE_NAME = "远东指挥所"

/** 设置项兜底（theme.json 读不到时才用；正常情况下从 theme.json 读，保证契约不漂）。 */
const SETTINGS_FALLBACK = {
  default_view: "sitmap",
  hub_node: "",
  default_skin: "night",
  motion: "system",
  ping_lines: "",
  privacy_mode: false,
}

/** Demo 覆盖：截图与验收都指着「东京-01 是指挥中枢、默认夜战」。 */
const SETTINGS_DEMO_OVERRIDES = {
  hub_node: "东京-01",
  default_skin: "night",
}

/**
 * /__settings?key=value 的运行时覆盖（验收脚本用）。
 *
 * 为什么需要：主题里「默认视图」这类设置只有在**异步拉取到配置之后**才生效，
 * 一道门禁如果不改配置，永远测不到那条路径 —— 曾经的 bug（设置到达前就把 view
 * 钉死成 DEFAULTS）就是因此漏掉的。
 */
const SETTINGS_RUNTIME = {}

/** 站点信息。见 src/lib/types.ts 的 Me。 */
const ME = {
  authed: false,
  github: false,
  site_name: SITE_NAME,
  public_page: true,
  history_days: 7,
}

/* ────────────────────────────── 命令行 ────────────────────────────── */

/** 解析 CLI 参数；不读 process.argv，方便被 smoke/shot 以进程内方式复用。 */
export function parseArgs(argv) {
  const opts = {
    port: DEFAULT_PORT,
    host: "127.0.0.1",
    nodes: 16,
    slow: 0,
    fail: [],
    ws: "auto",
    frame: 2000,
    live: false,
    seed: DEFAULT_SEED,
    dist: join(ROOT, "dist"),
    verbose: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    const next = () => (inline === undefined ? argv[++i] : inline)
    switch (flag) {
      case "--port":
        opts.port = Math.max(0, Math.floor(Number(next()) || 0))
        break
      case "--host":
        opts.host = String(next() || "127.0.0.1")
        break
      case "--nodes":
        opts.nodes = Math.max(1, Math.floor(Number(next()) || 16))
        break
      case "--slow":
        // --slow 单用 = 800ms；--slow=0 关；--slow=250 指定。
        opts.slow = Math.max(0, Math.floor(Number(inline ?? 800) || 0))
        break
      case "--fail":
        opts.fail = String(next() ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
        break
      case "--ws": {
        const mode = String(next() ?? "")
        opts.ws = ["text", "gzip", "off"].includes(mode) ? mode : "auto"
        break
      }
      case "--frame":
        opts.frame = Math.max(200, Math.floor(Number(next()) || 2000))
        break
      case "--live":
        opts.live = true
        break
      case "--seed":
        opts.seed = Number(next()) || DEFAULT_SEED
        break
      case "--dist":
        opts.dist = resolve(String(next() ?? "dist"))
        break
      case "--verbose":
        opts.verbose = true
        break
      case "-h":
      case "--help":
        opts.help = true
        break
      default:
        if (arg.startsWith("-")) {
          process.stderr.write(`mockhub: 未知参数 ${arg}\n`)
          opts.help = true
        }
    }
  }
  return opts
}

const HELP = `mockhub —— COMMANDER 的本地桩 hub（纯 Node，零依赖）

用法：
  npm run mock                     # = node scripts/mockhub.mjs
  node scripts/mockhub.mjs [选项]

常用：
  --port=18790        端口（与 vite proxy 一致；0 = 随机）
  --nodes=16          节点数（默认 16）
  --slow[=800]        /api 响应加延迟
  --fail=ws,nodes     指定接口返回 500（ws,nodes,me,config,metrics,all）
  --ws=text|gzip|off  初始 WS 帧模式（缺省按 ?gzip 决定）
  --frame=2000        WS 帧间隔（ms）
  --live              WS 帧给读数加确定性抖动
  --seed=20261205     数据种子
  --dist=<dir>        静态目录（默认 dist/）
  --verbose           打请求日志
  --help

接口：
  /api/me  /api/nodes  /api/ws[?gzip]  /api/nodes/<id>/metrics  /api/themes/commander/config
控制端点（调试用）：
  /__ws?mode=text|gzip|off  /__stats  /__reset  /__close  /__open  /__slow?ms=  /__mock
`

/* ────────────────────────────── 确定性随机 ────────────────────────────── */

/** mulberry32：32 位种子的确定性 PRNG（同种子 → 同序列）。 */
function mulberry32(seed) {
  let a = seed >>> 0
  return function rng() {
    a = (a + 0x6d_2b_79_f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const round1 = (v) => Math.round(v * 10) / 10
const round2 = (v) => Math.round(v * 100) / 100
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/* ────────────────────────────── demo 数据 ────────────────────────────── */

/**
 * 16 处阵地的名字 / 战区 / 国家。坐标不是这里的字段（地图靠 country 投影）；
 * 这里只保证：分组覆盖 亚太/欧洲/北美/备用，国家码都是 ISO-3166 alpha-2。
 * 注意「东京-01」必须与 demo 的 hub_node 精确匹配（指挥中枢 → 星形针 + 链路）。
 */
const NAME_ROWS = [
  ["东京-01", "亚太", "JP"],
  ["首尔-02", "亚太", "KR"],
  ["香港-03", "亚太", "HK"],
  ["新加坡-04", "亚太", "SG"],
  ["孟买-05", "亚太", "IN"],
  ["悉尼-06", "亚太", "AU"],
  ["法兰克福-07", "欧洲", "DE"],
  ["伦敦-08", "欧洲", "GB"],
  ["阿姆斯特丹-09", "欧洲", "NL"],
  ["巴黎-10", "欧洲", "FR"],
  ["纽约-11", "北美", "US"],
  ["洛杉矶-12", "北美", "US"],
  ["西雅图-13", "北美", "US"],
  ["多伦多-14", "北美", "CA"],
  ["东京-备用-15", "备用", "JP"],
  ["圣保罗-16", "备用", "BR"],
]

/**
 * 特殊样本（下标 = id-1）。门禁与截图都指着它们：
 *   2 台失联（一台 3 分钟、一台 2 小时）、CPU 96.4 / 内存 93% / 磁盘 96% / 配额 92%、
 *   3 天后到期、1 台免费、老 agent 缺字段、在线但 metrics = null、若干 public_remark。
 */
const SPECIAL = {
  offlineShort: 11,
  offlineLong: 12,
  cpuHot: 1,
  cpuWarn: 14,
  memHot: 2,
  diskHot: 3,
  quotaHot: 6,
  expiring: 15,
  free: 14,
  oldAgent: 4,
  noMetrics: 13,
}

const OSES = ["Ubuntu 24.04", "Debian 12", "Debian 13", "AlmaLinux 9.4", "Rocky Linux 9.4"]
const KERNELS = ["6.8.0-51-generic", "6.1.0-28-amd64", "5.15.0-119-generic", "6.12.4-arch1-1"]
const VIRTS = ["KVM", "KVM", "KVM", "LXC", "OpenVZ"]
const CPU_NAMES = [
  "Intel Xeon E5-2680 v4",
  "Intel Xeon E-2288G",
  "AMD EPYC 7B12",
  "AMD Ryzen 9 5950X",
  "Intel Core i7-12700",
  "Ampere Altra Q80-30",
]
/** ping 线路名（DESIGN：线路名 电信/联通/移动/BGP）。 */
const PROBES = {
  1: "电信",
  2: "联通",
  3: "移动",
  4: "BGP",
}
/** 线路基准延迟（ms），下标与 task_id 对应。BGP 通常最快。 */
const PROBE_BASE = { 1: 42.6, 2: 38.2, 3: 51.4, 4: 26.8 }
const CYCLES = ["month", "month", "month", "quarter", "year"]
/** 币种：按 id 轮转，保证 CNY/USD/EUR/JPY 四种都出现（账单/货币格式化要靠它）。 */
const CURRENCIES = ["CNY", "CNY", "USD", "CNY", "EUR", "JPY", "CNY", "EUR", "USD", "JPY"]

const PUBLIC_REMARKS = {
  0: "BGP 优化 · 三网回程",
  3: "月付 · CN2 GIA",
  6: "KVM · 法兰克福机房",
  11: "东京 → 洛杉矶直连",
  14: "冷备机 · 免费额度",
}

function nameRow(i) {
  if (i < NAME_ROWS.length) return NAME_ROWS[i]
  // --nodes 超过 16 时按公式补：不抢特殊样本的名额，也不参与任何断言。
  return [`边缘-${String(i + 1).padStart(2, "0")}`, i % 2 === 0 ? "亚太" : "备用", "US"]
}

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function monthStart(ms) {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`
}

/**
 * 生成节点数组。纯函数：同样的 (count, seed, nowMs) → 完全相同的输出。
 * 时间字段以 nowMs 为基准算绝对值，所以同一进程的 /__reset 结果稳定。
 */
export function buildNodes(count, seed, nowMs) {
  const rng = mulberry32(seed)
  const pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length]
  const nowSec = Math.floor(nowMs / 1000)
  const nodes = []

  for (let i = 0; i < count; i++) {
    const [name, group, country] = nameRow(i)
    const id = i + 1
    const free = i === SPECIAL.free
    const offline = i === SPECIAL.offlineShort || i === SPECIAL.offlineLong

    /* —— 硬件 —— */
    const cores = pick([1, 2, 2, 4, 4, 8, 8, 16])
    const memGiB = pick([1, 2, 2, 4, 4, 8, 8, 16, 32])
    const diskGiB = pick([20, 40, 40, 80, 80, 160, 500])
    const memTotal = memGiB * GIB
    const diskTotal = diskGiB * GIB

    /* —— 读数 —— */
    let cpu = round1(1.5 + rng() * 38)
    let memRatio = 0.28 + rng() * 0.52
    let diskRatio = 0.2 + rng() * 0.55
    if (i === SPECIAL.cpuHot) cpu = 96.4
    if (i === SPECIAL.cpuWarn) cpu = 82.6
    if (i === SPECIAL.memHot) memRatio = 0.93
    if (i === SPECIAL.diskHot) diskRatio = 0.96
    const load = [cpu, cpu * 0.92, cpu * 0.85].map((v) => round2((v / 100) * cores * 1.15))
    const swapGiB = memGiB >= 8 ? 2 : 1
    const swapUsed = Math.round(swapGiB * GIB * rng() * 0.4)
    const netRx = Math.round(rng() * 48 * MIB)
    const netTx = Math.round(netRx * (0.18 + rng() * 0.6))

    /* —— 流量 / 账单 —— */
    const limitGiB = pick([0, 300, 500, 500, 1000, 2000])
    const trafficLimit = limitGiB * GIB
    let monthRx = Math.round(limitGiB > 0 ? trafficLimit * (0.05 + rng() * 0.35) : rng() * 120 * GIB)
    let monthTx = Math.round(monthRx * (0.25 + rng() * 0.5))
    const totalRx = Math.round(monthRx * (6 + rng() * 24))
    const totalTx = Math.round(monthTx * (6 + rng() * 24))
    const dayRx = Math.round(monthRx / 30)
    const dayTx = Math.round(monthTx / 30)
    const price = free ? 0 : round2(pick([2.5, 3.5, 5, 8, 12, 24, 47, 68, 88, 128]))
    const currency = free ? "CNY" : CURRENCIES[i % CURRENCIES.length]
    const cycle = pick(CYCLES)

    /* —— 到期 —— */
    let expiresAt = null
    let expiresIn = null
    if (i === SPECIAL.expiring) {
      expiresAt = isoDate(nowMs + 3 * DAY_MS)
      expiresIn = 3
    } else if (!free) {
      const days = 20 + Math.floor(rng() * 320)
      expiresAt = isoDate(nowMs + days * DAY_MS)
      expiresIn = days
    }

    /* —— 在线状态：失联时长固定，别在截图与重连测试里跳 —— */
    let lastSeenAgo
    if (i === SPECIAL.offlineShort) lastSeenAgo = 3 * 60
    else if (i === SPECIAL.offlineLong) lastSeenAgo = 2 * 3600
    else lastSeenAgo = 1 + Math.floor(rng() * 4)
    const lastSeen = nowSec - lastSeenAgo

    let metrics = {
      uptime: Math.round((3 + rng() * 80) * DAY_S),
      cpu,
      load,
      mem_total: memTotal,
      mem_used: Math.round(memTotal * memRatio),
      swap_total: swapGiB * GIB,
      swap_used: swapUsed,
      disk_total: diskTotal,
      disk_used: Math.round(diskTotal * diskRatio),
      net_rx: netRx,
      net_tx: netTx,
      total_rx: totalRx,
      total_tx: totalTx,
      month_rx: monthRx,
      month_tx: monthTx,
      day_rx: dayRx,
      day_tx: dayTx,
      tcp: 40 + Math.floor(rng() * 500),
      udp: Math.floor(rng() * 90),
      procs: 80 + Math.floor(rng() * 420),
    }

    let nodeMonthRx = monthRx
    let nodeMonthTx = monthTx
    let nodeMonthUsed = monthRx + monthTx
    // 1000 与 1024 两种口径都要覆盖（DESIGN §5：hub 1.6.0 的 traffic_base）。
    let trafficBase = i % 2 === 0 ? 1024 : 1000

    if (i === SPECIAL.quotaHot) {
      // 92%：month_used 是权威值，收发按 4:1 分摊。
      nodeMonthUsed = Math.round(trafficLimit * 0.92)
      nodeMonthRx = Math.round(nodeMonthUsed * 0.8)
      nodeMonthTx = nodeMonthUsed - nodeMonthRx
      metrics.month_rx = nodeMonthRx
      metrics.month_tx = nodeMonthTx
    }
    if (i === SPECIAL.oldAgent) {
      // 老 agent / 老 hub：缺可选字段，UI 必须降级而不是整块作废。
      metrics.load = null
      metrics.tcp = null
      metrics.udp = null
      metrics.procs = null
      nodeMonthUsed = null
      trafficBase = null
    }
    if (i === SPECIAL.noMetrics) metrics = null

    nodes.push({
      id,
      name,
      sort: (i + 1) * 10,
      public: true,
      online: !offline,
      country,
      group,
      public_remark: PUBLIC_REMARKS[i] ?? null,
      last_seen: lastSeen,
      last_seen_ago: lastSeenAgo,
      metrics,
      os: pick(OSES),
      kernel: pick(KERNELS),
      arch: i === 3 ? "aarch64" : "x86_64",
      virt: pick(VIRTS),
      cpu_name: pick(CPU_NAMES),
      cpu_cores: cores,
      mem_total: memTotal,
      swap_total: swapGiB * GIB,
      disk_total: diskTotal,
      agent_version: i === SPECIAL.oldAgent ? "1.2.5" : pick(["1.6.3", "1.6.3", "1.6.1", "1.5.0"]),
      price,
      currency,
      billing_cycle: cycle,
      expires_at: expiresAt,
      expires_in: expiresIn,
      traffic_limit: trafficLimit,
      traffic_mode: pick(["sum", "sum", "max"]),
      traffic_reset_day: pick([1, 1, 1, 15]),
      traffic_base: trafficBase,
      total_rx: totalRx,
      total_tx: totalTx,
      month_rx: nodeMonthRx,
      month_tx: nodeMonthTx,
      month_used: nodeMonthUsed,
      month_start: monthStart(nowMs),
      day_rx: dayRx,
      day_tx: dayTx,
    })
  }
  return nodes
}

/* ────────────────────────────── 历史合成 ────────────────────────────── */

/**
 * GET /api/nodes/<id>/metrics 的响应：{metrics, ping, probes, loss}。
 * ts 用 epoch 毫秒，按时间升序（画图常见顺序）。
 * 现有历史最多 7 天（ME.history_days），hours 参数按 1–168 夹取。
 */
export function buildHistory(node, hours, points, nowMs) {
  const rng = mulberry32(DEFAULT_SEED ^ Math.imul(node.id, 2_654_435_761) ^ Math.imul(hours, 97))
  const n = clamp(Math.floor(points), 12, 720)
  const span = hours * 3_600_000
  const step = span / Math.max(1, n - 1)
  const m = node.metrics
  const baseCpu = m ? m.cpu : 8
  const baseMem = m ? m.mem_used : node.mem_total * 0.5
  const baseDisk = m ? m.disk_used : node.disk_total * 0.5
  const baseRx = m ? m.net_rx : 1 * MIB
  const baseTx = m ? m.net_tx : 0.4 * MIB

  const metrics = []
  for (let k = 0; k < n; k++) {
    const wave = Math.sin((k / Math.max(6, n / 4)) * Math.PI * 2 + node.id)
    metrics.push({
      ts: Math.round(nowMs - span + k * step),
      cpu: round1(clamp(baseCpu + wave * Math.min(12, baseCpu * 0.35) + (rng() - 0.5) * 4, 0.3, 100)),
      mem_used: Math.round(clamp(baseMem * (1 + wave * 0.02 + (rng() - 0.5) * 0.015), 0, node.mem_total)),
      disk_used: Math.round(baseDisk),
      net_rx: Math.max(0, Math.round(baseRx * (0.55 + 0.6 * (wave + 1) * 0.5) + (rng() - 0.5) * baseRx * 0.15)),
      net_tx: Math.max(0, Math.round(baseTx * (0.55 + 0.6 * (wave + 1) * 0.5) + (rng() - 0.5) * baseTx * 0.15)),
      swap_used: m && typeof m.swap_used === "number" ? m.swap_used : undefined,
    })
  }

  const ping = []
  const loss = {}
  for (const taskId of Object.keys(PROBES).map(Number)) {
    const base = PROBE_BASE[taskId]
    let lost = 0
    for (let k = 0; k < n; k++) {
      const ts = Math.round(nowMs - span + k * step)
      const drop = rng() < 0.02
      if (drop) lost += 1
      const latency = drop ? null : round1(base + Math.sin(k / 5 + taskId) * base * 0.18 + (rng() - 0.5) * base * 0.12)
      ping.push({
        task_id: taskId,
        ts,
        latency,
        // band = 抖动区间（上传/下载的上下四分位），画带状阴影用。
        band: latency === null ? undefined : [round1(latency * 0.92), round1(latency * 1.08)],
        loss: drop ? 1 : 0,
      })
    }
    loss[String(taskId)] = n > 0 ? round2(Math.min(0.25, (lost / n) * 1.6 + rng() * 0.01)) : 0
  }

  return { metrics, ping, probes: { ...PROBES }, loss }
}

/* ────────────────────────────── 设置（/api/themes/commander/config） ────────────────────────────── */

/**
 * 从 theme.json 读默认值。为什么要读文件而不是抄一份：theme.json 是站长在 hub 后台
 * 看到的唯一事实来源，抄一份就会在改默认值时悄悄漂移（check-config 对拍的是
 * settings.ts，桩 hub 漂了 smoke 也看不出来）。
 */
function readSettings() {
  const values = { ...SETTINGS_FALLBACK }
  try {
    const theme = JSON.parse(readFileSync(join(ROOT, "theme.json"), "utf8"))
    for (const entry of theme.config ?? []) {
      if (entry && typeof entry.key === "string") values[entry.key] = entry.default ?? null
    }
  } catch {
    /* theme.json 缺了也用兜底值把服务起起来（门禁脚本不该被一个 JSON 拖死） */
  }
  return { ...values, ...SETTINGS_DEMO_OVERRIDES, ...SETTINGS_RUNTIME }
}

/* ────────────────────────────── WebSocket（手写，零依赖） ────────────────────────────── */

function wsAccept(key) {
  return createHash("sha1").update(key + WS_GUID).digest("base64")
}

/** 服务器 → 客户端帧（不掩码）。 */
function encodeFrame(opcode, payload) {
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len])
  } else if (len < 65_536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

/** 客户端 → 服务器帧解析：粘包/半包/多帧都要能处理。 */
function parseFrames(buffer, onMessage) {
  let rest = buffer
  for (;;) {
    if (rest.length < 2) return rest
    const fin = (rest[0] & 0x80) !== 0
    const opcode = rest[0] & 0x0f
    const masked = (rest[1] & 0x80) !== 0
    let len = rest[1] & 0x7f
    let offset = 2
    if (len === 126) {
      if (rest.length < 4) return rest
      len = rest.readUInt16BE(2)
      offset = 4
    } else if (len === 127) {
      if (rest.length < 10) return rest
      len = Number(rest.readBigUInt64BE(2))
      offset = 10
    }
    const maskLen = masked ? 4 : 0
    if (rest.length < offset + maskLen + len) return rest
    let payload = rest.subarray(offset + maskLen, offset + maskLen + len)
    if (masked) {
      const mask = rest.subarray(offset, offset + 4)
      payload = Buffer.from(payload)
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
    }
    rest = rest.subarray(offset + maskLen + len)
    if (!fin) continue // 真 hub 的客户端不会分片；收到就忽略这片，等 FIN。
    onMessage(opcode, payload)
  }
}

/* ────────────────────────────── 运行时 ────────────────────────────── */

/**
 * 建一份运行时状态 + HTTP/WS 服务（不 listen），smoke/shot 用 startMockHub 一步起。
 * opts 与 parseArgs 的返回同形；startMockHub 会做一次默认值合并。
 */
export function createMockHub(opts) {
  const startedAt = Date.now()
  const options = {
    port: DEFAULT_PORT,
    host: "127.0.0.1",
    nodes: 16,
    slow: 0,
    fail: [],
    ws: "auto",
    frame: 2000,
    live: false,
    seed: DEFAULT_SEED,
    dist: join(ROOT, "dist"),
    verbose: false,
    ...opts,
  }
  const failSet = new Set(options.fail)
  const shouldFail = (name) => failSet.has(name) || failSet.has("all")
  const settings = readSettings()

  const runtime = {
    /** 数据只在启动 / __reset 时重建：帧内容稳定，截图可比对。 */
    nodes: buildNodes(options.nodes, options.seed, startedAt),
    /** 初始帧模式："auto" = 按请求 ?gzip；"text"/"gzip" = 强制；"off" = 拒绝 WS。 */
    wsMode: options.ws,
    /** hub 关公开页：true 时 /api/me、/api/nodes、WS 升级都回 401。 */
    closed: false,
    /** /__slow?ms= 的运行时覆盖；null = 用 CLI 的 --slow。 */
    slowOverride: null,
    frameNo: 0,
    stats: {
      requests: 0,
      api: 0,
      static: 0,
      notFound: 0,
      errors: 0,
      wsConnections: 0,
      wsFrames: 0,
      wsBytes: 0,
      startedAt,
    },
    clients: new Set(),
  }

  const slowMs = () => (runtime.slowOverride === null ? options.slow : runtime.slowOverride)

  /* ── 帧内容 ── */

  function liveNodes() {
    // --live：同一帧号结果稳定、每帧不同 —— 截图默认关，联调时开。
    const t = runtime.frameNo
    return runtime.nodes.map((node) => {
      if (!node.metrics || !node.online) return node
      const wobble = (i) => Math.sin(t / 3 + node.id * 1.7 + i * 0.9) * 0.5 + 0.5
      const m = node.metrics
      return {
        ...node,
        metrics: {
          ...m,
          cpu: round1(clamp(m.cpu * 0.7 + 30 * wobble(0) * 0.5 + m.cpu * 0.3, 0.2, 100)),
          net_rx: Math.max(0, Math.round(m.net_rx * (0.6 + wobble(1) * 0.8))),
          net_tx: Math.max(0, Math.round(m.net_tx * (0.6 + wobble(2) * 0.8))),
        },
      }
    })
  }

  function framePayload() {
    const list = options.live ? liveNodes() : runtime.nodes
    return Buffer.from(JSON.stringify({ nodes: list }), "utf8")
  }

  /* ── WS 客户端管理 ── */

  function sendFrame(client) {
    if (client.socket.destroyed) return
    const json = framePayload()
    const binary = client.mode === "gzip"
    const payload = binary ? gzipSync(json, { level: 6 }) : json
    try {
      client.socket.write(encodeFrame(binary ? 0x2 : 0x1, payload))
      runtime.stats.wsFrames += 1
      runtime.stats.wsBytes += payload.length
    } catch {
      runtime.stats.errors += 1
    }
    runtime.frameNo += 1
  }

  function dropClient(client, code = 1001, reason = "mode change") {
    clearInterval(client.timer)
    runtime.clients.delete(client)
    if (client.socket.destroyed) return
    const body = Buffer.alloc(2 + Buffer.byteLength(reason))
    body.writeUInt16BE(code, 0)
    body.write(reason, 2)
    try {
      client.socket.write(encodeFrame(0x8, body))
    } catch {
      /* 已经断了就算了 */
    }
    client.socket.end()
  }

  function broadcastMode() {
    for (const client of Array.from(runtime.clients)) {
      if (runtime.wsMode === "off") {
        dropClient(client, 1001, "ws off")
      } else if (runtime.wsMode !== "auto" && client.mode !== runtime.wsMode) {
        client.mode = runtime.wsMode
      } else if (runtime.wsMode === "auto") {
        client.mode = client.wantsGzip ? "gzip" : "text"
      }
    }
  }

  function closeClients() {
    for (const client of Array.from(runtime.clients)) dropClient(client, 1001, "server closing")
  }

  /* ── WS 升级 ── */

  function handleUpgrade(req, socket, head) {
    const url = new URL(req.url ?? "/", "http://mock")
    if (url.pathname !== "/api/ws") {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n")
      return
    }
    runtime.stats.requests += 1
    runtime.stats.api += 1

    if (runtime.closed) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify({ error: "closed" }) + "\r\n")
      return
    }
    const mode = shouldFail("ws") ? "fail" : runtime.wsMode === "auto" ? (url.searchParams.has("gzip") ? "gzip" : "text") : runtime.wsMode
    if (mode === "off" || mode === "fail") {
      const status = mode === "fail" ? "503 Service Unavailable" : "426 Upgrade Required"
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ error: mode })}\r\n`)
      return
    }

    const key = req.headers["sec-websocket-key"]
    if (typeof key !== "string" || req.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
      return
    }

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${wsAccept(key)}`,
        "",
        "",
      ].join("\r\n"),
    )
    socket.setNoDelay(true)

    const client = { socket, mode, wantsGzip: url.searchParams.has("gzip"), timer: null }
    runtime.clients.add(client)
    runtime.stats.wsConnections += 1
    if (options.verbose) process.stdout.write(`  ws  +1 (${mode})  total=${runtime.clients.size}\n`)

    // 首帧立刻发，之后按 --frame 间隔。
    sendFrame(client)
    client.timer = setInterval(() => {
      if (runtime.wsMode === "off" || runtime.closed) {
        dropClient(client, 1001, runtime.closed ? "closed" : "ws off")
        return
      }
      sendFrame(client)
    }, options.frame)

    let pending = head && head.length > 0 ? head : Buffer.alloc(0)
    const onFrames = (opcode, payload) => {
      if (opcode === 0x8) dropClient(client, 1000, "")
      else if (opcode === 0x9) socket.write(encodeFrame(0xa, payload))
    }
    if (pending.length > 0) pending = parseFrames(pending, onFrames)
    socket.on("data", (chunk) => {
      pending = parseFrames(Buffer.concat([pending, chunk]), onFrames)
    })
    const closed = () => {
      clearInterval(client.timer)
      runtime.clients.delete(client)
      if (options.verbose) process.stdout.write(`  ws  -1  total=${runtime.clients.size}\n`)
    }
    socket.on("close", closed)
    socket.on("error", closed)
  }

  /* ── HTTP 工具 ── */

  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
  }

  function sendJson(res, status, body, extraHeaders = {}) {
    const payload = Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8")
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": payload.length,
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      ...extraHeaders,
    })
    res.end(payload)
  }

  function sendText(res, status, body, type = "text/plain; charset=utf-8") {
    const payload = Buffer.from(body, "utf8")
    res.writeHead(status, { "content-type": type, "content-length": payload.length, "cache-control": "no-store" })
    res.end(payload)
  }

  function withSlow(fn) {
    const delay = slowMs()
    if (delay <= 0) {
      fn()
      return
    }
    setTimeout(fn, delay)
  }

  /* ── 状态页 ── */

  function statusPage() {
    const distExists = existsSync(join(options.dist, "index.html"))
    const sample = runtime.nodes
      .slice(0, 8)
      .map(
        (n) =>
          `<tr><td>${n.id}</td><td>${escapeHtml(n.name)}</td><td>${escapeHtml(n.group ?? "")}</td><td>${n.online ? "online" : "offline"}</td></tr>`,
      )
      .join("")
    const settingRows = Object.entries(settings)
      .map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(JSON.stringify(v))}</td></tr>`)
      .join("")
    return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>mockhub · commander</title>
<style>body{background:#0a0d0a;color:#e9e5d3;font:14px/1.5 ui-monospace,Consolas,monospace;padding:2em}
a{color:#d3ac55}table{border-collapse:collapse;margin:.4em 0}td,th{padding:.1em .8em;text-align:left;border-bottom:1px solid #2b3427}th{color:#9b9883}</style></head>
<body>
<h1>mockhub · COMMANDER</h1>
<p>端口 ${actualPort} · ${runtime.nodes.length} 台（离线 ${runtime.nodes.filter((n) => !n.online).length}）·
站名 <b>${escapeHtml(ME.site_name)}</b> · WS 模式 <b>${runtime.wsMode}</b> · 帧间隔 ${options.frame}ms${
      slowMs() ? ` · 延迟 ${slowMs()}ms` : ""
    }${failSet.size ? ` · 失败注入 <b>${escapeHtml([...failSet].join(","))}</b>` : ""}${
      runtime.closed ? ' · <b style="color:#ee7a5e">已关站</b>' : ""
    }</p>
<p>dist/: ${distExists ? "<b>已构建</b>" : "<b>缺失</b>（先 npm run build；API 调试不受影响）"}</p>
<ul>
<li><a href="/api/me">/api/me</a> · <a href="/api/nodes">/api/nodes</a> · <a href="/api/nodes/1/metrics?hours=24&amp;points=60">/api/nodes/1/metrics</a> · <a href="/api/themes/commander/config">/api/themes/commander/config</a></li>
<li><a href="/__stats">/__stats</a> · <a href="/__ws?mode=text">/__ws?mode=text</a> · <a href="/__ws?mode=gzip">/__ws?mode=gzip</a> · <a href="/__ws?mode=off">/__ws?mode=off</a> · <a href="/__close">/__close</a> · <a href="/__open">/__open</a> · <a href="/__reset">/__reset</a></li>
</ul>
<h2>设置（来自 theme.json + demo 覆盖）</h2><table>${settingRows}</table>
<h2>前 8 台</h2><table><tr><th>id</th><th>name</th><th>group</th><th>state</th></tr>${sample}</table>
</body></html>`
  }

  /* ── API ── */

  function handleApi(req, res, url) {
    const path = url.pathname
    runtime.stats.api += 1

    if (runtime.closed) {
      // 模拟 hub 关公开页：页面拿到 401 → live.ts 进入 closed 终态。
      return sendJson(res, 401, { error: "closed", message: "公开页已由指挥所关闭" })
    }
    if (path === "/api/me") {
      if (shouldFail("me")) return sendJson(res, 500, { error: "mock: /api/me failed" })
      return withSlow(() => sendJson(res, 200, ME))
    }
    if (path === "/api/nodes") {
      if (shouldFail("nodes")) return sendJson(res, 500, { error: "mock: /api/nodes failed" })
      return withSlow(() => sendJson(res, 200, { nodes: runtime.nodes }))
    }
    if (path === `/api/themes/${THEME_SHORT}/config`) {
      if (shouldFail("config")) return sendJson(res, 500, { error: "mock: config failed" })
      // 同时给扁平、config、settings 三种视图：settings.ts 的 normalizeConfig 怎么读都能拿到。
      // 现读而不是用启动时的 settings 闭包：/__settings 可以在运行时改配置（门禁要测「设置生效」）。
      const live = readSettings()
      return withSlow(() => sendJson(res, 200, { theme: THEME_SHORT, ...live, config: { ...live }, settings: { ...live } }))
    }
    const metricMatch = /^\/api\/nodes\/(\d+)\/metrics$/u.exec(path)
    if (metricMatch) {
      if (shouldFail("metrics")) return sendJson(res, 500, { error: "mock: metrics failed" })
      const id = Number(metricMatch[1])
      const node = runtime.nodes.find((n) => n.id === id)
      if (!node) return sendJson(res, 404, { error: `node ${id} not found` })
      const hours = clamp(Number(url.searchParams.get("hours")) || 24, 1, 168)
      const points = clamp(Number(url.searchParams.get("points")) || 60, 12, 720)
      // series=ping 时只回 ping 相关；metrics 时全给（前端按需取用）。
      const body = buildHistory(node, hours, points, Date.now())
      const series = url.searchParams.get("series")
      if (series === "ping") return withSlow(() => sendJson(res, 200, { metrics: [], ping: body.ping, probes: body.probes, loss: body.loss }))
      return withSlow(() => sendJson(res, 200, body))
    }
    return sendJson(res, 404, { error: `no such api: ${path}` })
  }

  /* ── 控制端点 ── */

  function handleControl(req, res, url) {
    const path = url.pathname
    if (path === "/__ws") {
      const mode = url.searchParams.get("mode")
      if (mode === null) return sendJson(res, 200, { ok: true, mode: runtime.wsMode, clients: runtime.clients.size })
      if (!["text", "gzip", "off", "auto"].includes(mode)) {
        return sendJson(res, 400, { ok: false, error: "mode 只能是 text|gzip|off|auto" })
      }
      runtime.wsMode = mode
      broadcastMode()
      process.stdout.write(`  __ws mode=${mode} clients=${runtime.clients.size}\n`)
      return sendJson(res, 200, { ok: true, mode })
    }
    if (path === "/__stats") {
      return sendJson(res, 200, {
        ok: true,
        port: actualPort,
        site_name: ME.site_name,
        nodes: runtime.nodes.length,
        offline: runtime.nodes.filter((n) => !n.online).length,
        closed: runtime.closed,
        slow: slowMs(),
        fail: [...failSet],
        seed: options.seed,
        frameMs: options.frame,
        live: options.live,
        wsMode: runtime.wsMode,
        wsClients: runtime.clients.size,
        framesSent: runtime.stats.wsFrames,
        wsBytes: runtime.stats.wsBytes,
        wsConnections: runtime.stats.wsConnections,
        requests: runtime.stats.requests,
        apiRequests: runtime.stats.api,
        staticRequests: runtime.stats.static,
        notFound: runtime.stats.notFound,
        errors: runtime.stats.errors,
        startedAt: runtime.stats.startedAt,
        uptimeSec: Math.round((Date.now() - runtime.stats.startedAt) / 1000),
      })
    }
    if (path === "/__reset") {
      runtime.nodes = buildNodes(options.nodes, options.seed, startedAt)
      runtime.frameNo = 0
      runtime.closed = false
      runtime.wsMode = options.ws
      for (const key of Object.keys(runtime.stats)) {
        if (key !== "startedAt" && key !== "wsClients") runtime.stats[key] = 0
      }
      process.stdout.write("  __reset\n")
      return sendJson(res, 200, { ok: true, nodes: runtime.nodes.length, closed: runtime.closed })
    }
    if (path === "/__close") {
      runtime.closed = true
      closeClients()
      process.stdout.write("  __close（此后 /api/* 回 401）\n")
      return sendJson(res, 200, { ok: true, closed: true })
    }
    if (path === "/__open") {
      runtime.closed = false
      process.stdout.write("  __open\n")
      return sendJson(res, 200, { ok: true, closed: false })
    }
    if (path === "/__settings") {
      // /__settings?default_view=oob&privacy_mode=true —— 只接受 theme.json 里存在的键。
      // 按类型还原：boolean 键必须存真布尔，否则主题的 normalizeConfig（只认真布尔）
      // 会把它当脏配置丢掉，门禁就会测出一个和真实 hub 不一样的结论。
      for (const [key, value] of url.searchParams) {
        if (!(key in SETTINGS_FALLBACK)) continue
        const fallback = SETTINGS_FALLBACK[key]
        SETTINGS_RUNTIME[key] =
          typeof fallback === "boolean" ? value === "true" || value === "1" : value
      }
      return sendJson(res, 200, { ok: true, settings: { ...SETTINGS_RUNTIME } })
    }
    if (path === "/__slow") {
      const raw = url.searchParams.get("ms")
      if (raw === null) return sendJson(res, 200, { ok: true, slow: slowMs() })
      const ms = Math.max(0, Math.floor(Number(raw) || 0))
      runtime.slowOverride = ms
      process.stdout.write(`  __slow ms=${ms}\n`)
      return sendJson(res, 200, { ok: true, slow: ms })
    }
    if (path === "/__mock") {
      return sendText(res, 200, statusPage(), "text/html; charset=utf-8")
    }
    return false
  }

  /* ── 静态 ── */

  function serveStatic(req, res, url) {
    const distIndex = join(options.dist, "index.html")
    if (!existsSync(distIndex)) {
      runtime.stats.static += 1
      return sendText(res, 200, statusPage(), "text/html; charset=utf-8")
    }
    let rel
    try {
      rel = decodeURIComponent(url.pathname)
    } catch {
      runtime.stats.errors += 1
      return sendText(res, 400, "mockhub: 路径编码坏了\n")
    }
    if (rel === "/" || rel === "") rel = "/index.html"
    const target = normalize(join(options.dist, rel))
    const inside = target === options.dist || target.startsWith(options.dist + sep)
    let found = inside && existsSync(target) && statSync(target).isFile() ? target : null

    if (!found && !extname(rel)) {
      // SPA 回退：视图是内部状态不需要 URL 同步，但刷新任意深链都该回到 index.html。
      found = distIndex
    }
    if (!found) {
      runtime.stats.notFound += 1
      return sendText(res, 404, `mockhub: 404 ${rel}\n`)
    }
    try {
      const body = readFileSync(found)
      runtime.stats.static += 1
      const ext = extname(found).toLowerCase()
      res.writeHead(200, {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "content-length": body.length,
        "cache-control": ext === ".html" ? "no-store" : "no-cache",
      })
      res.end(req.method === "HEAD" ? undefined : body)
    } catch (error) {
      runtime.stats.errors += 1
      sendText(res, 500, `mockhub: 读文件失败 ${String(error)}\n`)
    }
  }

  /* ── 服务 ── */

  const server = createServer((req, res) => {
    const started = Date.now()
    runtime.stats.requests += 1
    res.on("finish", () => {
      if (options.verbose) process.stdout.write(`  ${req.method} ${req.url} → ${res.statusCode} (${Date.now() - started}ms)\n`)
    })
    try {
      const url = new URL(req.url ?? "/", "http://mock")
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,HEAD,OPTIONS",
          "access-control-allow-headers": "*",
        })
        res.end()
        return
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { error: "只读桩：仅支持 GET/HEAD" })
      }
      if (url.pathname.startsWith("/__")) {
        const handled = handleControl(req, res, url)
        if (handled !== false) return
      }
      if (url.pathname.startsWith("/api/")) return handleApi(req, res, url)
      return serveStatic(req, res, url)
    } catch (error) {
      runtime.stats.errors += 1
      try {
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
      } catch {
        res.end()
      }
    }
  })

  server.on("upgrade", (req, socket, head) => {
    try {
      handleUpgrade(req, socket, head)
    } catch (error) {
      runtime.stats.errors += 1
      socket.destroy(error instanceof Error ? error : undefined)
    }
  })

  let actualPort = options.port

  async function listen() {
    await new Promise((resolvePromise, reject) => {
      const onError = (error) => {
        server.off("listening", onListening)
        if (error.code === "EADDRINUSE") reject(new Error(`mockhub: 端口 ${options.port} 已被占用，换一个：--port=18791`))
        else reject(new Error(`mockhub: ${error.stack ?? error}`))
      }
      const onListening = () => {
        server.off("error", onError)
        const address = server.address()
        actualPort = typeof address === "object" && address ? address.port : options.port
        resolvePromise()
      }
      server.once("error", onError)
      server.once("listening", onListening)
      server.listen(options.port, options.host)
    })
    return actualPort
  }

  async function close() {
    closeClients()
    await new Promise((resolvePromise) => {
      server.close(() => resolvePromise())
      // server.close 等不到 keep-alive 连接时兜底（Node 18.2+ 有 closeAllConnections）。
      setTimeout(() => {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections()
        resolvePromise()
      }, 500).unref?.()
    })
  }

  return {
    options,
    runtime,
    server,
    listen,
    close,
    get port() {
      return actualPort
    },
    get url() {
      return `http://${options.host}:${actualPort}`
    },
    stats() {
      return { ...runtime.stats, wsClients: runtime.clients.size, closed: runtime.closed, wsMode: runtime.wsMode }
    },
  }
}

/** HTML 转义（状态页会显示节点名/设置值）。 */
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/gu, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch])
}

/**
 * 进程内起一个桩 hub（供 smoke / shot / 自测用）。
 * 返回 { url, port, host, close(), stats(), fetchJson(path) }。
 * args 与 CLI 同形（如 ["--live", "--frame=500"]），便于门禁脚本原样传递 --mock-args。
 */
export async function startMockHub({ port = 0, host = "127.0.0.1", args = [], ...rest } = {}) {
  const parsed = parseArgs(args)
  const hub = createMockHub({ ...parsed, ...rest, port, host, help: false })
  const actualPort = await hub.listen()
  return {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    host,
    hub,
    stats: () => hub.stats(),
    async close() {
      await hub.close()
    },
    async fetchJson(path) {
      const res = await fetch(new URL(path, `http://${host}:${actualPort}`))
      const text = await res.text()
      let body = null
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
      return { status: res.status, body }
    },
  }
}

/**
 * CLI 入口（scripts/mockhub.mjs 的薄包装调它）。
 * 返回退出码；服务开着时 promise 会一直挂着（event loop 被 server 撑住）。
 */
export async function runCli(argv) {
  const opts = parseArgs(argv)
  if (opts.help) {
    process.stdout.write(HELP)
    return 0
  }
  const hub = createMockHub(opts)
  let port
  try {
    port = await hub.listen()
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  const distHint = existsSync(join(opts.dist, "index.html")) ? "已构建" : "缺失（先 npm run build；当前只服务 API）"
  const lines = [
    `mockhub listening on http://${opts.host}:${port}`,
    `  nodes  ${hub.runtime.nodes.length} 台（离线 ${hub.runtime.nodes.filter((n) => !n.online).length}）· 站名 ${SITE_NAME}`,
    `  ws     ${hub.runtime.wsMode} · ${opts.frame}ms/帧${opts.live ? " · live 抖动" : ""}`,
    `  api    /api/me  /api/nodes  /api/ws  /api/nodes/:id/metrics  /api/themes/${THEME_SHORT}/config`,
    `  ctrl   /__ws?mode=text|gzip|off  /__stats  /__reset  /__close  /__open  /__slow?ms=  /__mock`,
    `  dist   ${opts.dist}  ${distHint}`,
    opts.fail.length > 0 ? `  fail   ${opts.fail.join(",")}` : "  fail   none",
    `  提示   vite dev 把 /api 代理到 127.0.0.1:${DEFAULT_PORT}；smoke 会自己起这个桩。`,
    "",
  ]
  process.stdout.write(lines.join("\n"))

  const shutdown = () => {
    hub.close().then(() => process.exit(0))
    setTimeout(() => process.exit(0), 800).unref()
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
  return 0
}
