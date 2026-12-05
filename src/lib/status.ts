/**
 * 战备判定：把 hub 的读数折算成「指挥所的语言」。
 *
 * 全部是纯函数，App / 沙盘 / 编成 / 花名册 / 战报共用同一份规则 —— 同一处阵地在任何
 * 视图里读到的状态必须一致。阈值是设计决定，改动只能改这里。
 */
import type { Node } from "./types.ts"
import { expiresInDays } from "./format.ts"

export type UnitStatus = "ready" | "attention" | "critical" | "offline"

/** 排序权重：最需要指挥干预的排最前。 */
export const STATUS_ORDER: Record<UnitStatus, number> = {
  critical: 0,
  attention: 1,
  offline: 2,
  ready: 3,
}

export const STATUS_LABEL: Record<UnitStatus, string> = {
  ready: "在岗",
  attention: "警戒",
  critical: "危急",
  offline: "失联",
}

export const STATUS_LATIN: Record<UnitStatus, string> = {
  ready: "READY",
  attention: "WATCH",
  critical: "CRITICAL",
  offline: "LOST",
}

/** 告警档位的固定顺序（战报图例、图例卡都用它）。 */
export const STATUS_LIST: UnitStatus[] = ["ready", "attention", "critical", "offline"]

/** 各项占用率（0–100）；数据不足的项是 null，不代表 0。 */
export interface Ratios {
  cpu: number | null
  mem: number | null
  disk: number | null
  /** 本月流量配额占用；没配额限制是 null。 */
  quota: number | null
  /** 1 分钟负载 / 核数（≥1 表示排队）。 */
  load: number | null
}

const clampPct = (value: number): number => Math.max(0, Math.min(100, Math.round(value * 10) / 10))

/** 内存占用率：实时读数优先，其次节点总表（老 agent 只报总量时也能得到比率）。 */
export function memRatioOf(node: Node): number | null {
  const m = node.metrics
  const total = m?.mem_total ?? node.mem_total
  const used = m?.mem_used
  if (total > 0 && typeof used === "number" && Number.isFinite(used)) return clampPct((used / total) * 100)
  return null
}

export function diskRatioOf(node: Node): number | null {
  const m = node.metrics
  const total = m?.disk_total ?? node.disk_total
  const used = m?.disk_used
  if (total > 0 && typeof used === "number" && Number.isFinite(used)) return clampPct((used / total) * 100)
  return null
}

/** 本月用量 / 配额；`traffic_base` 只影响显示单位，不影响比率。 */
export function quotaRatioOf(node: Node): number | null {
  const used = node.month_used ?? node.month_rx + node.month_tx
  if (!(node.traffic_limit > 0) || !(used >= 0)) return null
  return clampPct((used / node.traffic_limit) * 100)
}

export function loadRatioOf(node: Node): number | null {
  const load = node.metrics?.load
  if (!load || !(node.cpu_cores > 0)) return null
  return Math.round((load[0] / node.cpu_cores) * 100) / 100
}

export function ratiosOf(node: Node): Ratios {
  return {
    cpu: node.metrics && Number.isFinite(node.metrics.cpu) ? clampPct(node.metrics.cpu) : null,
    mem: memRatioOf(node),
    disk: diskRatioOf(node),
    quota: quotaRatioOf(node),
    load: loadRatioOf(node),
  }
}

/**
 * 一处阵地的战备状态。
 *
 * 在线但整块读数缺失（老 agent 只上报存活）按「警戒」算：指挥所不能把「不知道」
 * 当成「没事」。离线优先于一切。
 */
export function unitStatus(node: Node): UnitStatus {
  if (!node.online) return "offline"
  const m = node.metrics
  if (!m) return "attention"
  const { cpu, mem, disk, quota, load } = ratiosOf(node)
  if ((cpu ?? 0) >= 90 || (mem ?? 0) >= 90 || (disk ?? 0) >= 90 || (quota ?? 0) >= 90 || (load ?? 0) >= 2) {
    return "critical"
  }
  if ((cpu ?? 0) >= 75 || (mem ?? 0) >= 80 || (disk ?? 0) >= 85 || (quota ?? 0) >= 75 || (load ?? 0) >= 1) {
    return "attention"
  }
  return "ready"
}

/**
 * 战备值 0–100：取最紧的那项占用 L，50% 以内满值，之后线性下滑。
 * 失联 = 0；在线但无读数 = 45（比失联好，但指挥所不会把它当正常）。
 */
export function readinessOf(node: Node): number {
  const status = unitStatus(node)
  if (status === "offline") return 0
  if (!node.metrics) return 45
  const { cpu, mem, disk, quota, load } = ratiosOf(node)
  const pressure = Math.max(cpu ?? 0, mem ?? 0, disk ?? 0, quota ?? 0, (load ?? 0) * 100)
  if (pressure <= 50) return 100
  return Math.max(4, Math.round(100 - (pressure - 50) * 1.6))
}

/** 一处阵地的主告警原因（给日志/悬停卡用的一行中文）。 */
export function reasonOf(node: Node): string {
  if (!node.online) return "联络中断"
  if (!node.metrics) return "无遥测读数"
  const { cpu, mem, disk, quota, load } = ratiosOf(node)
  const items: Array<[number, string]> = [
    [cpu ?? 0, `CPU ${fmtPctInline(cpu)}`],
    [mem ?? 0, `内存 ${fmtPctInline(mem)}`],
    [disk ?? 0, `磁盘 ${fmtPctInline(disk)}`],
    [quota ?? 0, `本月配额 ${fmtPctInline(quota)}`],
    [(load ?? 0) * 100, `负载 ${load?.toFixed(2)} / ${node.cpu_cores} 核`],
  ]
  items.sort((a, b) => b[0] - a[0])
  const [value, text] = items[0]
  return value > 0 ? text : "读数正常"
}

const fmtPctInline = (value: number | null): string => (value == null ? "—" : `${value.toFixed(1)}%`)

/* ────────────────────────────── 战备等级 ────────────────────────────── */

export type DefconLevel = 1 | 2 | 3

export interface Defcon {
  level: DefconLevel
  /** 中文等级：一级 / 二级 / 三级。 */
  label: string
  /** LATIN 标记：READINESS I。 */
  latin: string
  /** 视觉色调 token。 */
  tone: "alert" | "warn" | "ready"
  /** 一句话战况。 */
  summary: string
}

export interface Counts {
  total: number
  online: number
  offline: number
  ready: number
  attention: number
  critical: number
}

export function countsOf(nodes: Node[]): Counts {
  const counts: Counts = { total: nodes.length, online: 0, offline: 0, ready: 0, attention: 0, critical: 0 }
  for (const node of nodes) {
    const status = unitStatus(node)
    // online/offline 与 status 不能各加一次：offline 状态本身也是一种状态，重复加会把失联数翻倍。
    if (node.online) counts.online += 1
    else counts.offline += 1
    if (status === "ready") counts.ready += 1
    else if (status === "attention") counts.attention += 1
    else if (status === "critical") counts.critical += 1
  }
  return counts
}

/** 站级战备等级：有失联/危急 → 一级；有警戒 → 二级；全在岗 → 三级。 */
export function defconOf(nodes: Node[]): Defcon {
  const counts = countsOf(nodes)
  // 0 台机器不是「全部在岗」：界面上那句「全境 0 处阵地 · 全部在岗」在语义上是错的
  // （对应 summary 已经单独处理，但等级/色调也要一致 —— 空站点该是「未知」而不是「三级就绪」）。
  const level: DefconLevel = counts.total === 0 ? 3 : counts.critical > 0 || counts.offline > 0 ? 1 : counts.attention > 0 ? 2 : 3
  const label = level === 1 ? "一级" : level === 2 ? "二级" : "三级"
  const latin = level === 1 ? "READINESS I" : level === 2 ? "READINESS II" : "READINESS III"
  const tone = counts.total === 0 ? "warn" : level === 1 ? "alert" : level === 2 ? "warn" : "ready"
  // 一律按「战备状态」统计：危急的机器还在线，但它显然不是「在岗」——
  // 拿 counts.online 当在岗数会让「4 处在岗 · 1 处待处置」这种自相矛盾的一行字出现。
  const onDuty = counts.ready
  const summary =
    counts.total === 0
      ? "暂无阵地入列"
      : counts.offline > 0 || counts.critical > 0
        ? `全境 ${counts.total} 处阵地 · ${onDuty} 处在岗 · ${counts.total - onDuty} 处待处置`
        : counts.attention > 0
          ? `全境 ${counts.total} 处阵地 · ${counts.attention} 处警戒`
          : `全境 ${counts.total} 处阵地 · 全部在岗`
  return { level, label, latin, tone, summary }
}

/* ────────────────────────────── 汇总结算 ────────────────────────────── */

export interface FleetStats {
  counts: Counts
  /** 全境瞬时上下行（字节/秒）。 */
  rx: number
  tx: number
  /** 本周期合计用量（字节，按各节点 plan 口径）。 */
  monthUsed: number
  /** 在线且有读数的 CPU 平均值；没有就是 null。 */
  cpuAvg: number | null
  /** 压力最大的一处阵地（战备值最低）。 */
  tightest: Node | null
  /** 14 天内到期的阵地（按剩余天数升序）。 */
  expiring: Node[]
}

export function fleetStatsOf(nodes: Node[]): FleetStats {
  let rx = 0
  let tx = 0
  let monthUsed = 0
  let cpuSum = 0
  let cpuCount = 0
  let tightest: Node | null = null
  let tightestReadiness = Infinity
  const expiring: Node[] = []
  for (const node of nodes) {
    const m = node.metrics
    if (node.online && m) {
      rx += m.net_rx
      tx += m.net_tx
      cpuSum += m.cpu
      cpuCount += 1
    }
    monthUsed += node.month_used ?? node.month_rx + node.month_tx
    const readiness = readinessOf(node)
    if (readiness < tightestReadiness) {
      tightestReadiness = readiness
      tightest = node
    }
    const days = expiresInDays(node)
    if (typeof days === "number" && days >= 0 && days <= 14) expiring.push(node)
  }
  expiring.sort((a, b) => (expiresInDays(a) ?? 0) - (expiresInDays(b) ?? 0))
  return {
    counts: countsOf(nodes),
    rx,
    tx,
    monthUsed,
    cpuAvg: cpuCount > 0 ? cpuSum / cpuCount : null,
    tightest,
    expiring,
  }
}

/* ────────────────────────────── 阵地上的一行告警 ────────────────────────────── */

export interface AlertItem {
  node: Node
  status: UnitStatus
  /** 稳定键：绘制/去重都用它，不随后续帧变化。 */
  key: string
  text: string
}

export function alertsOf(nodes: Node[]): AlertItem[] {
  const out: AlertItem[] = []
  for (const node of nodes) {
    const status = unitStatus(node)
    if (status === "ready") continue
    out.push({ node, status, key: `node-${node.id}`, text: `${node.name} · ${STATUS_LABEL[status]} · ${reasonOf(node)}` })
  }
  // 危急 → 警戒 → 失联（失联排后面，因为「已知的坏」比「不知道」更值得先看）
  out.sort((a, b) => {
    const rank = (s: UnitStatus) => (s === "critical" ? 0 : s === "attention" ? 1 : 2)
    return rank(a.status) - rank(b.status)
  })
  return out
}

/* ────────────────────────────── 筛选与代号 ────────────────────────────── */

/** 全站战区的顺序 = 首次出现的节点顺序（站长在后台的排序决定标签顺序）。 */
export function groupsOf(nodes: Node[]): string[] {
  const seen = new Set<string>()
  for (const node of nodes) {
    const group = node.group?.trim()
    if (group) seen.add(group)
  }
  return [...seen]
}

/** 编成 / 花名册筛选条里的「无分组」桶显示名（与 groupStatsOf 同一个字面量）。 */
export const UNGROUPED_LABEL = "独立阵地"

/**
 * 筛选条要列出的战区名（含「独立阵地」）。
 *
 * 为什么单独一个函数：groupsOf 只收真实分组名（战报的堆叠条按它画），而筛选条必须能选到
 * 未编组的阵地 —— 两处各写一遍就出现过「花名册有这一项、编成没有」的口径分叉。
 * 只在确实存在未编组节点时才补这一项，否则会凭空多出一个永远为空的筛选项。
 */
export function filterGroupsOf(nodes: Node[]): string[] {
  const list = groupsOf(nodes)
  if (nodes.some((node) => !node.group?.trim())) list.push(UNGROUPED_LABEL)
  return list
}

/**
 * 战区名 → App 的筛选键。未编组用空串（`node.group?.trim() || ""` 就是它），
 * 因此「有没有筛选」必须用 `!== null` 判断，不能用 falsy 判断 —— 空串是合法筛选键。
 */
export function groupFilterKey(name: string): string {
  return name === UNGROUPED_LABEL ? "" : name
}

export interface GroupStat {
  name: string
  total: number
  online: number
  alerts: number
  /** 组内平均战备值（0–100）。 */
  readiness: number
}

/** 编成视图、简报里的战区列表、战报的堆叠条共用这一份分组统计。 */
export function groupStatsOf(nodes: Node[]): GroupStat[] {
  const buckets = new Map<string, Node[]>()
  for (const node of nodes) {
    const key = node.group?.trim() || "独立阵地"
    const list = buckets.get(key)
    if (list) list.push(node)
    else buckets.set(key, [node])
  }
  const stats: GroupStat[] = []
  for (const [name, list] of buckets) {
    let readiness = 0
    let online = 0
    let alerts = 0
    for (const node of list) {
      readiness += readinessOf(node)
      if (node.online) online += 1
      if (unitStatus(node) !== "ready") alerts += 1
    }
    stats.push({ name, total: list.length, online, alerts, readiness: Math.round(readiness / list.length) })
  }
  return stats
}

/**
 * 搜索匹配：呼号 / 战区 / 国家码 / 国家名 / 备注 / 主机名。
 *
 * options.callsign 给定时**只按调用方允许的字段**匹配（隐私模式把真名换成了代号，
 * 这时再拿 node.name 去比就等于把真名当成了搜索索引）。
 */
export function matchesQuery(
  node: Node,
  query: string,
  countryName = "",
  options?: { callsign?: string },
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (options?.callsign !== undefined) {
    const allowed = [options.callsign, node.group ?? "", node.country, countryName]
    return allowed.some((part) => part.toLowerCase().includes(q))
  }
  const hay = [node.name, node.group ?? "", node.country, countryName, node.public_remark ?? "", node.hostname ?? ""]
  return hay.some((part) => part.toLowerCase().includes(q))
}

/**
 * 隐私模式的代号表：按 id 升序编号成「哨-01…」。一次挂载内稳定；访客之间互不相同
 * （因为只在本机生成，不落存储）。站长登录时用真名。
 */
export function callSignsOf(nodes: Node[]): Map<number, string> {
  const sorted = [...nodes].sort((a, b) => a.id - b.id)
  const map = new Map<number, string>()
  sorted.forEach((node, index) => {
    map.set(node.id, `哨-${String(index + 1).padStart(2, "0")}`)
  })
  return map
}

export interface NameOptions {
  privacy: boolean
  authed: boolean
  signs: Map<number, string>
}

export function displayNameOf(node: Node, options: NameOptions): string {
  if (options.privacy && !options.authed) return options.signs.get(node.id) ?? `哨-${String(node.id).padStart(2, "0")}`
  return node.name
}
