/**
 * 同源公开接口的统一入口：超时、错误归类、AbortSignal 合并，以及把 hub 的原始 JSON
 * 收窄成 types.ts 里的安全形状。
 *
 * 主题只读 hub 的公开接口、全部匿名。数据层的第一条纪律是「一帧坏数据不许把整站搞崩」：
 * - 整帧形状不对 → normalizeNodes 返回 null（调用方保留上一帧，不闪空表）；
 * - 单条没有 id/name → 丢掉这一条，其余照收；
 * - metrics 的 REQUIRED 缺一项 → 这台机器整块读数置 null（宁可显示 — 也不显示错数），
 *   可选项（swap/tcp/udp/procs…）缺了只是少一列，绝不让整块读数消失。
 */
import type { History, Me, Metrics, MetricsPoint, Node, PingPoint } from "./types.ts"

/** 单次请求上限：12 秒没回就当断链，交给上层走轮询/降级。 */
export const API_TIMEOUT_MS = 12_000

export type ApiErrorCode = "timeout" | "net" | "http" | "parse" | "abort"

/**
 * 把多条中止来源合并成一条。
 *
 * 为什么不直接写 `caller && AbortSignal.any ? AbortSignal.any(...) : (caller ?? timeout)`：
 * Chrome 116 / Safari 17.4 之前没有 AbortSignal.any，那个写法会把**超时整个丢掉**
 * （优先拿 caller），于是一次不返回的请求会永远挂着 —— 上层永远等不到 fetch-fail，
 * 也不会走轮询降级。这里在没有原生 any 时手工建一条合并信号。
 */
function mergeSignals(signals: AbortSignal[]): AbortSignal {
  if (signals.length === 1) return signals[0]
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals)
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort()
      break
    }
    signal.addEventListener("abort", abort, { once: true })
  }
  return controller.signal
}

/** 归类后的接口错误：上层只看 code/status，不解析浏览器的原始异常。 */
export class ApiError extends Error {
  /** HTTP 状态码；网络层/超时/主动取消为 0。 */
  status: number
  code: ApiErrorCode

  constructor(status: number, message: string, code: ApiErrorCode = "http") {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
  }
}

/** 只读 GET 封装。path 以 / 开头（"/nodes"），这里统一拼 /api 前缀。 */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = new AbortController()
  const timer = setTimeout(() => {
    timeout.abort()
  }, API_TIMEOUT_MS)
  const caller = init?.signal
  // 两条中止来源（调用方取消 / 12 秒超时）合并成一条：任一触发 fetch 都会停下。
  const signal: AbortSignal = caller ? mergeSignals([caller, timeout.signal]) : timeout.signal
  try {
    const headers = init?.body
      ? { "content-type": "application/json", ...init.headers }
      : init?.headers
    const res = await fetch(`/api${path}`, { ...init, signal, headers })
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new ApiError(res.status, text || res.statusText || `HTTP ${res.status}`, "http")
    }
    if (res.status === 204) return undefined as T
    try {
      return (await res.json()) as T
    } catch {
      throw new ApiError(res.status, "响应不是 JSON", "parse")
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    // DOMException 的 name 在浏览器与 Node 的 fetch 里都叫 AbortError。
    const aborted = typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "AbortError"
    if (aborted) {
      // 调用方主动 cancel 与超时是两件事：前者让上层静默，后者要报「连接超时」。
      if (caller?.aborted) throw new ApiError(0, "请求已取消", "abort")
      throw new ApiError(0, "请求超时", "timeout")
    }
    throw new ApiError(0, error instanceof Error ? error.message : "网络错误", "net")
  } finally {
    clearTimeout(timer)
  }
}

/** 错误 → 一句人话（状态栏 / 档案降级文案用）。 */
export function describeApiError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "timeout") return "连接超时"
    if (error.code === "net") return "网络不可达"
    if (error.code === "parse") return "数据格式错误"
    if (error.code === "abort") return "请求已取消"
    if (error.status === 401 || error.status === 403) return "权限不足"
    if (error.status === 404) return "接口不存在"
    if (error.status === 503) return "服务繁忙"
    return `HTTP ${error.status}`
  }
  return error instanceof Error ? error.message : "未知错误"
}

/* ────────────────────────────── 形状工具 ────────────────────────────── */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isNum = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

const num = (value: unknown, fallback = 0): number => (isNum(value) ? value : fallback)

const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback)

/* ────────────────────────────── /api/me ────────────────────────────── */

/** 站名缺失（老 hub）时用平台名兜底，标题至少不会空着。 */
export function normalizeMe(raw: unknown): Me {
  const source = isRecord(raw) ? raw : {}
  const days = source.history_days
  const me: Me = {
    authed: source.authed === true,
    github: source.github === true,
    site_name: str(source.site_name).trim() || "Monitor",
    public_page: source.public_page !== false,
  }
  if (isNum(days)) me.history_days = Math.max(1, Math.min(365, Math.floor(days)))
  return me
}

/* ────────────────────────────── /api/nodes ────────────────────────────── */

/** 缺了这几项，这台机器的读数就不完整（整块置 null，不许半真半假）。 */
const REQUIRED_METRICS = ["uptime", "cpu", "mem_total", "mem_used", "disk_total", "disk_used", "net_rx", "net_tx"] as const

/** 缺了只是少一列（老 agent / 老 hub 不报），补 null 即可。 */
const OPTIONAL_METRICS = [
  "swap_total",
  "swap_used",
  "total_rx",
  "total_tx",
  "month_rx",
  "month_tx",
  "day_rx",
  "day_tx",
  "tcp",
  "udp",
  "procs",
] as const

function normalizeMetrics(raw: unknown): Metrics | null {
  if (!isRecord(raw)) return null
  for (const key of REQUIRED_METRICS) if (!isNum(raw[key])) return null
  const loadRaw = raw.load
  const load: [number, number, number] | null =
    Array.isArray(loadRaw) && loadRaw.length === 3 && loadRaw.every(isNum)
      ? [loadRaw[0] as number, loadRaw[1] as number, loadRaw[2] as number]
      : null
  const metrics: Record<string, unknown> = { load }
  for (const key of REQUIRED_METRICS) metrics[key] = raw[key]
  for (const key of OPTIONAL_METRICS) metrics[key] = isNum(raw[key]) ? raw[key] : null
  return metrics as unknown as Metrics
}

/**
 * 字节口径：hub 1.6.0 起直接下发 traffic_base（1000 或 1024）。
 *
 * 老 hub 没有这个字段时不要一律按 1024 显示 —— 商家流量常按 1000 进制（1 GB = 10^9），
 * 差 2.4% 会让「配额还剩多少」看起来对不上账单。这里用总量字段的量级推断：把读数写成
 * X × 10^k 与 X × 1024^k 两种假设各算一次残差，取更整齐的那个。字段缺失且无从推断 → null
 * （调用方按 1024 显示，与内存/磁盘口径一致）。
 */
function normalizeTrafficBase(raw: Record<string, unknown>): number | null {
  const declared = raw.traffic_base
  if (isNum(declared) && (declared === 1000 || declared === 1024)) return declared
  // 只用「配额」推断：它是站长按整 GB/TB 填的规整数，实时速率与累计流量都带噪声。
  const limit = raw.traffic_limit
  if (!isNum(limit) || limit <= 1000) return null
  // 整 GB/TB 的配额在各自进制下应当能被整除；1024 进制必然也能被 1000 进制的
  // 整 GB 整除得很难看，所以两个假设各算一次整除余数，取更干净的那个。
  const gcdBase = (base: number): number => {
    let rest = 0
    for (const exponent of [1, 2, 3, 4]) rest += limit % base ** exponent
    return rest
  }
  const err1000 = gcdBase(1000)
  const err1024 = gcdBase(1024)
  if (err1000 === 0 && err1024 !== 0) return 1000
  if (err1024 === 0 && err1000 !== 0) return 1024
  return null
}

function normalizeNode(raw: unknown): Node | null {
  if (!isRecord(raw)) return null
  const id = raw.id
  const name = raw.name
  // id 必须能定位、呼号必须能显示：缺一个就不是一处阵地，丢掉这一条。
  if (!isNum(id) || typeof name !== "string" || name.trim() === "") return null
  return {
    id,
    name,
    sort: num(raw.sort),
    public: raw.public !== false,
    online: raw.online === true,
    country: str(raw.country).trim().toUpperCase(),
    group: typeof raw.group === "string" && raw.group.trim() !== "" ? raw.group.trim() : undefined,
    public_remark: typeof raw.public_remark === "string" ? raw.public_remark : null,
    last_seen: num(raw.last_seen),
    last_seen_ago: isNum(raw.last_seen_ago) ? Math.max(0, raw.last_seen_ago) : null,
    metrics: normalizeMetrics(raw.metrics),
    os: str(raw.os),
    kernel: str(raw.kernel),
    arch: str(raw.arch),
    virt: str(raw.virt),
    cpu_name: str(raw.cpu_name),
    cpu_cores: num(raw.cpu_cores),
    mem_total: num(raw.mem_total),
    swap_total: num(raw.swap_total),
    disk_total: num(raw.disk_total),
    agent_version: str(raw.agent_version),
    price: num(raw.price),
    currency: str(raw.currency).trim().toUpperCase() || "CNY",
    billing_cycle: str(raw.billing_cycle) || "month",
    expires_at: typeof raw.expires_at === "string" && raw.expires_at.trim() !== "" ? raw.expires_at : null,
    expires_in: isNum(raw.expires_in) ? raw.expires_in : null,
    traffic_limit: num(raw.traffic_limit),
    traffic_mode: str(raw.traffic_mode) || "sum",
    traffic_reset_day: num(raw.traffic_reset_day),
    traffic_base: normalizeTrafficBase(raw),
    total_rx: num(raw.total_rx),
    total_tx: num(raw.total_tx),
    month_rx: num(raw.month_rx),
    month_tx: num(raw.month_tx),
    month_used: isNum(raw.month_used) ? raw.month_used : null,
    month_start: str(raw.month_start),
    day_rx: num(raw.day_rx),
    day_tx: num(raw.day_tx),
    hostname: typeof raw.hostname === "string" ? raw.hostname : undefined,
    ip: typeof raw.ip === "string" ? raw.ip : undefined,
    remark: typeof raw.remark === "string" ? raw.remark : undefined,
  }
}

/**
 * /api/nodes 与 WS 帧共用：接受 `{nodes:[…]}` 或裸数组；整帧形状不对返回 null。
 * 返回 [] 是合法结果（hub 上真的一台都没入列），与 null 是两件事。
 */
export function normalizeNodes(raw: unknown): Node[] | null {
  const list = isRecord(raw) && Array.isArray(raw.nodes) ? raw.nodes : raw
  if (!Array.isArray(list)) return null
  const nodes: Node[] = []
  for (const item of list) {
    const node = normalizeNode(item)
    if (node) nodes.push(node)
  }
  return nodes
}

/* ────────────────────────────── 历史接口 ────────────────────────────── */

/**
 * hub 的时间戳是 **epoch 秒**（不是毫秒）。这里统一换算成毫秒，下游只认毫秒。
 *
 * 判据是量级而不是「小于某年」：2026 年的秒级时间戳是 1.79e9，毫秒级是 1.79e12 ——
 * 差三个数量级。取 1e11 当分界（2146 年前的毫秒 / 5138 年前的秒都不会误判）。
 */
const TO_MS_THRESHOLD = 1e11
function toEpochMs(value: number): number {
  return value < TO_MS_THRESHOLD ? value * 1000 : value
}

function normalizeMetricsPoint(raw: unknown): MetricsPoint | null {
  if (!isRecord(raw)) return null
  const { ts, cpu, mem_used, disk_used, net_rx, net_tx } = raw
  // 画图要的六列缺一个，这个采样点就不可信（宁可断线，也不画一个假的 0）。
  if (!isNum(ts) || !isNum(cpu) || !isNum(mem_used) || !isNum(disk_used) || !isNum(net_rx) || !isNum(net_tx)) return null
  return {
    ts: toEpochMs(ts),
    cpu,
    mem_used,
    disk_used,
    net_rx,
    net_tx,
    swap_used: isNum(raw.swap_used) ? raw.swap_used : undefined,
  }
}

function normalizePingPoint(raw: unknown): PingPoint | null {
  if (!isRecord(raw)) return null
  const { task_id: taskId, ts } = raw
  if (!isNum(taskId) || !isNum(ts)) return null
  const point: PingPoint = { task_id: taskId, ts: toEpochMs(ts), latency: isNum(raw.latency) ? raw.latency : null }
  const band = raw.band
  if (Array.isArray(band) && band.length === 2 && isNum(band[0]) && isNum(band[1])) {
    point.band = [band[0], band[1]]
  }
  if (isNum(raw.loss)) point.loss = raw.loss
  return point
}

/** 历史响应；缺键按空表处理，坏点逐条丢弃，绝不抛。 */
export function normalizeHistory(raw: unknown): History {
  const source = isRecord(raw) ? raw : {}
  const metrics: MetricsPoint[] = []
  if (Array.isArray(source.metrics)) {
    for (const item of source.metrics) {
      const point = normalizeMetricsPoint(item)
      if (point) metrics.push(point)
    }
  }
  const ping: PingPoint[] = []
  if (Array.isArray(source.ping)) {
    for (const item of source.ping) {
      const point = normalizePingPoint(item)
      if (point) ping.push(point)
    }
  }
  const probes: Record<string, string> = {}
  if (isRecord(source.probes)) {
    for (const [key, value] of Object.entries(source.probes)) {
      if (typeof value === "string") probes[key] = value
    }
  }
  const loss: Record<string, number> = {}
  if (isRecord(source.loss)) {
    for (const [key, value] of Object.entries(source.loss)) {
      if (isNum(value)) loss[key] = value
    }
  }
  return { metrics, ping, probes, loss }
}

/* ────────────────────────────── 派生 ────────────────────────────── */

/**
 * 一台机器「离现在多久没上报」（秒）。
 *
 * hub 1.4.0 起公开视图里带 last_seen_ago，是**按 hub 的时钟**算好的 —— 访客浏览器
 * 时钟偏了（快 8 小时那种）也照样对，所以优先用它。老 hub 没有这个字段，才退回
 * 「现在 − last_seen」自己算（只在访客时钟准的时候对）。从未上报 → null。
 */
export function offlineSeconds(node: Node, nowMs: number = Date.now()): number | null {
  if (isNum(node.last_seen_ago)) return Math.max(0, Math.floor(node.last_seen_ago))
  if (!isNum(node.last_seen) || node.last_seen <= 0) return null
  const now = Number.isFinite(nowMs) ? nowMs : Date.now()
  return Math.max(0, Math.floor(now / 1000) - node.last_seen)
}
