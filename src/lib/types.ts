/**
 * hub 公开接口的数据形状。
 *
 * 契约来源：极简探针（Monitor）的公开接口 —— /api/me、/api/nodes、/api/ws、
 * /api/nodes/<id>/metrics、/api/themes/<short>/config。字段的可选性按 hub 1.3.x → 1.6.x
 * 的能力线放宽：缺字段一律降级显示，不许把整块数据作废。
 *
 * 只放「数据形状」。派生规则（战备值、状态词、告警、点名）在 status.ts / log.ts 里。
 */

/** 实时读数。REQUIRED 之外的字段都可能是 null（老 agent / 老 hub 不报）。 */
export interface Metrics {
  /** 开机秒数。 */
  uptime: number
  /** 0–100。 */
  cpu: number
  /** 三档负载；老 agent 不报时 null。 */
  load: [number, number, number] | null
  mem_total: number
  mem_used: number
  swap_total: number | null
  swap_used: number | null
  disk_total: number
  disk_used: number
  /** 瞬时上下行速率，字节/秒。 */
  net_rx: number
  net_tx: number
  total_rx: number | null
  total_tx: number | null
  month_rx: number | null
  month_tx: number | null
  day_rx: number | null
  day_tx: number | null
  tcp: number | null
  udp: number | null
  procs: number | null
}

/** 一处阵地（一台被监控的机器，hub 公开视图）。 */
export interface Node {
  id: number
  name: string
  sort: number
  public: boolean
  online: boolean
  /** ISO 3166-1 alpha-2；定位不到时是空串。 */
  country: string
  /** 站长编的战区；空 = 未编组。老 hub 没有这个键。 */
  group?: string
  /** 站长写给访客的一行说明（≤100 字）。 */
  public_remark?: string | null
  /** 最近一次上报的 epoch 秒。 */
  last_seen: number
  /** 距最近上报的秒数，按 hub 时钟算（hub 1.4.0+）；从未上报为 null。 */
  last_seen_ago?: number | null
  metrics: Metrics | null
  os: string
  kernel: string
  arch: string
  virt: string
  cpu_name: string
  cpu_cores: number
  mem_total: number
  swap_total: number
  disk_total: number
  agent_version: string
  price: number
  currency: string
  billing_cycle: string
  expires_at: string | null
  /** 距到期的天数，按 hub 日历算（hub 1.4.0+）。 */
  expires_in?: number | null
  traffic_limit: number
  /** hub 的流量计量口径：sum / max(rx,tx) / …，只用于文案，不参与计算。 */
  traffic_mode: string
  traffic_reset_day: number
  /** 1000 或 1024（hub 1.6.0+）；缺省按 1024 显示。 */
  traffic_base?: number | null
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  /** 本周期用量，按 plan 的计量口径算（hub 1.6.0+）；缺省用 month_rx+month_tx。 */
  month_used?: number | null
  month_start: string
  day_rx: number
  day_tx: number
  /** 以下两个字段只对登录的站长下发。 */
  hostname?: string
  ip?: string
  remark?: string
}

/** GET /api/me */
export interface Me {
  authed: boolean
  github?: boolean
  site_name: string
  public_page: boolean
  /** 历史保留天数（1–365）；老 hub 不给，按 7 天算。 */
  history_days?: number
}

/* ────────────────────────────── 历史接口 ────────────────────────────── */

export interface MetricsPoint {
  /**
   * 采样时刻。
   *
   * ★ hub 的历史接口下发的是 **epoch 秒**（例：1796428140），不是毫秒 ——
   * 与 Node.last_seen 同单位。api.ts 的 normalizeMetricsPoint 会统一换算成毫秒，
   * 之后所有下游（图表 / tooltip / 时间轴）只认毫秒，别再各自乘除。
   */
  ts: number
  cpu: number
  mem_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  swap_used?: number
}

export interface PingPoint {
  task_id: number
  /** 采样时刻；同样是 hub 下发的 epoch 秒，api.ts 归一化时换算成毫秒。 */
  ts: number
  latency: number | null
  band?: [number, number]
  loss?: number
}

/** GET /api/nodes/<id>/metrics?hours=&points=&series=metrics|ping */
export interface History {
  metrics: MetricsPoint[]
  ping: PingPoint[]
  /** 线路名：任务 id → 显示名。 */
  probes: Record<string, string>
  loss?: Record<string, number>
}
