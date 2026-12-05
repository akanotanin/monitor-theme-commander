/**
 * 值班屏上所有数字/时间的显示口径，全站唯一。
 *
 * 为什么集中在这里：同一处阵地的 CPU 会同时出现在沙盘浮卡、编组卡、花名册、档案里，
 * 两处算法漂移是最容易被站长抓到的 bug。所以读数怎么「说」只由本文件决定：
 * - 字节/速率按 hub 的 traffic_base 走 1000 或 1024（缺省 1024，与内存/磁盘口径一致）；
 * - 时间只负责格式化：离线秒数优先取 hub 算好的 last_seen_ago（见 api.ts 的
 *   offlineSeconds），到期天数优先取 expires_in，不拿访客时钟硬减；
 * - 所有函数对 NaN / 负数 / Infinity 都有兜底 —— 指挥所宁可显示「—」，也不显示错数。
 *
 * 时区口径：站点面向中文站长与访客，时钟按北京时间（Asia/Shanghai）显示；UTC 另给一份
 * （尾缀 Z，DESIGN §4.1 的 SYNC 时刻）。两处都用固定时区，不随访客浏览器漂移。
 */
import type { Node } from "./types.ts"

/** 1024 进制下的单位；1000 进制沿用同一套字（与 df -h / 商家流量口径一致）。 */
// 补到 EB / ZB：机器配额到此为止，但流量累计字段在老 hub 上可能溢出到 PB 以上，
// 只到 PB 时会显示成「1024 PB」这种不存在的单位。
const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"] as const
const LAST_UNIT = BYTE_UNITS.length - 1

const pad2 = (value: number): string => String(value).padStart(2, "0")

/* ────────────────────────────── 字节 / 速率 / 百分比 ────────────────────────────── */

/** 字节数 → "512 MB" / "1.5 GB" / "37.2 KB"；默认 1024 进制、1 位小数、≥100 取整。 */
export function fmtBytes(bytes: number, base: 1000 | 1024 = 1024, digits?: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—"
  if (bytes < base) return `${Math.round(bytes)} B`
  let index = Math.min(LAST_UNIT, Math.floor(Math.log(bytes) / Math.log(base)))
  let value = bytes / base ** index
  // 默认口径：≥100 的读数不带小数（「512 MB」比「512.0 MB」省两列，档案/表格都靠这个）；
  // 显式 digits 优先。四舍五入可能把 999.9 KB 抬成「1000 KB」，顺手进位到下一档。
  let places = digits === undefined ? (value >= 100 ? 0 : 1) : Math.max(0, Math.min(3, Math.floor(digits)))
  let text = value.toFixed(places)
  if (Number(text) >= base && index < LAST_UNIT) {
    index += 1
    value = bytes / base ** index
    places = digits === undefined ? (value >= 100 ? 0 : 1) : places
    text = value.toFixed(places)
  }
  // 顶级单位（YB = 1024^8，已经是 IEEE 754 双精度能表示的极限区）不再进位，
  // 显示原始倍数：宁可看到「1024.0 YB」也不编一个更大的假单位出来。
  if (index === LAST_UNIT && Number(text) >= base) text = value.toFixed(1)
  return `${text} ${BYTE_UNITS[index]}`
}

/** 瞬时速率 → "21.2 MB/s"；负值/NaN/Infinity → "—"。 */
export function fmtRate(bps: number, base: 1000 | 1024 = 1024): string {
  if (!Number.isFinite(bps) || bps < 0) return "—"
  return `${fmtBytes(bps, base)}/s`
}

/** 百分比 → "75%" / "8.5%"；默认两位数取整、个位数留一位（读数不至于被抹平）。 */
export function fmtPct(x: number, digits?: number): string {
  if (!Number.isFinite(x)) return "—"
  const places = digits === undefined ? (Math.abs(x) >= 10 ? 0 : 1) : Math.max(0, Math.min(3, Math.floor(digits)))
  return `${x.toFixed(places)}%`
}

/* ────────────────────────────── 时长 ────────────────────────────── */

/** 秒 → 「2 小时 14 分」（离线/中断时长用；只保留最大两档）。 */
export function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "—"
  const total = Math.floor(sec)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`
  if (minutes > 0) return `${minutes} 分`
  return `${total} 秒`
}

/** 秒 → 「37 天 04 时」（在线时长用；小时补零对齐，DESIGN §4.5 的服役记录）。 */
export function fmtUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "—"
  const total = Math.floor(sec)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  if (days > 0) return `${days} 天 ${pad2(hours)} 时`
  if (hours > 0) return `${hours} 时 ${pad2(minutes)} 分`
  if (minutes > 0) return `${minutes} 分`
  return `${total} 秒`
}

/* ────────────────────────────── 时刻 / 日期 ────────────────────────────── */

const SITE_TZ = "Asia/Shanghai"

// Intl 构造很贵，而且每帧都要用：按用途各缓存一个，进程内只建一次。
let clockFmt: Intl.DateTimeFormat | null = null
let utcFmt: Intl.DateTimeFormat | null = null
let dateFmt: Intl.DateTimeFormat | null = null

const clockFormatter = (): Intl.DateTimeFormat =>
  (clockFmt ??= new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: SITE_TZ,
  }))

const utcFormatter = (): Intl.DateTimeFormat =>
  (utcFmt ??= new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }))

const dateFormatter = (): Intl.DateTimeFormat =>
  (dateFmt ??= new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: SITE_TZ,
  }))

/** formatToParts 收成字段表；成组取字段，避免单字段 options 在 en-GB 下退化成非两位。 */
function partsOf(formatter: Intl.DateTimeFormat, date: Date): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") out[part.type] = part.value
  }
  return out
}

const CLOCK_FALLBACK = { local: "--:--:--", utc: "--:--:--Z", date: "—" }

/** 值更时钟：北京时间 24 小时制 + Z 时 + 日期（DESIGN §0 的「本地 + Z 时」）。 */
export function fmtClock(date?: Date): { local: string; utc: string; date: string } {
  const when = date ?? new Date()
  if (!Number.isFinite(when.getTime())) return { ...CLOCK_FALLBACK }
  const local = partsOf(clockFormatter(), when)
  const utc = partsOf(utcFormatter(), when)
  const day = partsOf(dateFormatter(), when)
  return {
    local: `${pad2(Number(local.hour))}:${pad2(Number(local.minute))}:${pad2(Number(local.second))}`,
    utc: `${pad2(Number(utc.hour))}:${pad2(Number(utc.minute))}:${pad2(Number(utc.second))}Z`,
    date: `${day.year}-${pad2(Number(day.month))}-${pad2(Number(day.day))}`,
  }
}

const AGO = { justNow: "刚刚" } as const

/** 距今多久 → "刚刚" / "12 秒前" / "3 分钟前" / "2 小时前" / "4 天前"。 */
export function fmtAgo(sec: number): string {
  if (!Number.isFinite(sec)) return "—"
  const total = Math.max(0, Math.floor(sec))
  if (total < 10) return AGO.justNow
  if (total < 60) return `${total} 秒前`
  if (total < 3_600) return `${Math.floor(total / 60)} 分钟前`
  if (total < 86_400) return `${Math.floor(total / 3_600)} 小时前`
  return `${Math.floor(total / 86_400)} 天前`
}

/** ISO 时间串 → "2026-12-05"（北京日历日）；null / 解析失败 → "—"。 */
export function fmtDate(iso: string | null): string {
  if (!iso) return "—"
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return "—"
  const day = partsOf(dateFormatter(), new Date(ms))
  return `${day.year}-${pad2(Number(day.month))}-${pad2(Number(day.day))}`
}

/* ────────────────────────────── 金额 / 数字 ────────────────────────────── */

/** 金额格式化器缓存；非法币种（Intl 抛 RangeError）缓存成 null，避免每帧都试一遍。 */
const moneyFmts = new Map<string, Intl.NumberFormat | null>()

function moneyFormat(code: string): Intl.NumberFormat | null {
  const cached = moneyFmts.get(code)
  if (cached !== undefined) return cached
  let formatter: Intl.NumberFormat | null = null
  try {
    formatter = new Intl.NumberFormat("zh-CN", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" })
  } catch {
    formatter = null
  }
  moneyFmts.set(code, formatter)
  return formatter
}

/**
 * 金额 → "¥47.00" / "$5.99"；未知币种不猜符号，退回 "CODE 金额"。
 * Intl 对非法币种抛 RangeError（hub 允许站长自填字符串），兜底也必须不抛。
 */
export function fmtMoney(amount: number, currency: string): string {
  if (!Number.isFinite(amount)) return "—"
  const code = (typeof currency === "string" && currency.trim() !== "" ? currency.trim() : "CNY").toUpperCase()
  const formatter = moneyFormat(code)
  if (!formatter) return `${code} ${amount}`
  try {
    return formatter.format(amount)
  } catch {
    return `${code} ${amount}`
  }
}

/** 千分位数字；digits 是固定小数位。NaN/Infinity → "—"。 */
export function fmtNumber(n: number, digits?: number): string {
  if (!Number.isFinite(n)) return "—"
  const places = digits === undefined ? 0 : Math.max(0, Math.min(6, Math.floor(digits)))
  try {
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: places,
      maximumFractionDigits: places,
    }).format(n)
  } catch {
    return String(n)
  }
}

/* ────────────────────────────── 派生读数 ────────────────────────────── */

/**
 * 跨机汇总（全境速率、全境本月流量）的显示进制。
 *
 * 这里是**汇总值**，没有单一节点的 traffic_base 可用：不同机器可能一个是 1000 一个是 1024。
 * 固定 1024 是刻意的取舍 —— 与内存/磁盘口径一致，且不会因为某台机器改了口径让总数跳变。
 * 单机读数一律走 trafficBase(node)（跟随 hub）。
 */
export const FLEET_BASE = 1024 as const

/**
 * 流量/速率的显示进制：hub 的 traffic_base（1000 或 1024），缺省 1024。
 *
 * 全站唯一一份 —— 各视图各写一行 `node.traffic_base === 1000 ? 1000 : 1024` 时，
 * 改口径就一定会漏掉某处。内存/磁盘这类固定口径的读数不要用它，直接 1024。
 */
export function trafficBase(node: Pick<Node, "traffic_base">): 1000 | 1024 {
  return node.traffic_base === 1000 ? 1000 : 1024
}

/** 北京日历日的零时刻（epoch ms）：到期天数按「日历日」算，不按小时差。 */
function calendarDay(ms: number): number {
  const day = partsOf(dateFormatter(), new Date(ms))
  return Date.UTC(Number(day.year), Number(day.month) - 1, Number(day.day))
}

/**
 * 距到期还有几天：负 = 已过期，0 = 今天到期，null = 没有到期信息。
 *
 * 口径：
 * - hub 1.4.0 的 expires_in 是权威值（按 hub 日历算好的整天差），优先直接用；
 * - 老 hub 没有 expires_in 时，拿 expires_at 与 nowMs 按**北京日历日**求整天差（与
 *   fmtDate 同一口径）。不按小时差算：否则「今天 23:59 到期」和「明天 00:01 到期」
 *   都显示成 0 天，Dy 到期预警就分不清了。非法日期 / 根本没有日期 → null（界面隐藏）。
 */
export function expiresInDays(node: Pick<Node, "expires_in" | "expires_at">, nowMs?: number): number | null {
  const hubDays = node.expires_in
  if (typeof hubDays === "number" && Number.isFinite(hubDays)) return Math.trunc(hubDays)
  if (!node.expires_at) return null
  const expires = Date.parse(node.expires_at)
  if (!Number.isFinite(expires)) return null
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now()
  return Math.round((calendarDay(expires) - calendarDay(now)) / 86_400_000)
}

/**
 * 本周期用量（字节）：hub 1.6.0 的 month_used 是权威值（按 plan 的 traffic_mode 算），
 * 缺了才退回 month_rx + month_tx（老 hub 的「按收发相加」口径）。负数/NaN 夹成 0。
 */
export function trafficUsed(node: Node): number {
  const used = node.month_used
  if (typeof used === "number" && Number.isFinite(used)) return Math.max(0, used)
  const rx = Number.isFinite(node.month_rx) ? node.month_rx : 0
  const tx = Number.isFinite(node.month_tx) ? node.month_tx : 0
  return Math.max(0, rx + tx)
}

/**
 * 配额占用百分比（0–100，超额时可能 >100，调用方画进度条自己夹）。
 * 没设配额（traffic_limit ≤ 0）→ null：界面不显示配额条（DESIGN §8 的兼容边界）。
 * ★ 与 status.ts 的 quotaRatioOf 同口径（month_used 优先），但这里不夹 100：
 *   档案里要能显示「配额已超额」。
 */
export function trafficRatio(node: Node): number | null {
  const limit = node.traffic_limit
  if (!Number.isFinite(limit) || limit <= 0) return null
  return (trafficUsed(node) / limit) * 100
}
