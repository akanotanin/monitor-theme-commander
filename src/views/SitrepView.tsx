/**
 * 04 战报（SITREP）—— 一叠可打印的作战文书 plate。
 *
 * 八张 plate 全部由同一份快照现算：战备卷宗 / 机群速率 / 负载分布 / 各战区战备 /
 * 配额与流量 / 到期预警 / 值更记录 / 联络损耗（仅当主题设置里选了 ping 线路才出现）。
 * 图表全部是 src/components/charts 下的自绘 SVG，无图表库。
 */
import { useMemo } from "react"
import type { ReactNode } from "react"
import { ArrowRight, Target } from "../components/icons.tsx"
import { Seal } from "../components/Seal.tsx"
import { AreaChart } from "../components/charts/AreaChart.tsx"
import type { BarRowDatum } from "../components/charts/BarRow.tsx"
import { BucketChart } from "../components/charts/BucketChart.tsx"
import { ChartEmpty, Plate } from "../components/charts/ChartFrame.tsx"
import type { ChartTone } from "../components/charts/chartUtils.ts"
import { HBar } from "../components/charts/HBar.tsx"
import { StackedBar } from "../components/charts/StackedBar.tsx"
import { FLEET_BASE, fmtBytes, fmtClock, fmtDate, fmtRate, expiresInDays, trafficBase, trafficRatio, trafficUsed } from "../lib/format.ts"
import { rangesFor, useNodeHistory, type RangeSpec } from "../lib/history.ts"
import { LOG_LABEL, LOG_TONE, type LogEntry } from "../lib/log.ts"
import type { Motion, ViewId } from "../lib/settings.ts"
import {
  STATUS_LABEL,
  STATUS_LIST,
  UNGROUPED_LABEL,
  groupFilterKey,
  readinessOf,
  unitStatus,
  type Defcon,
  type FleetStats,
  type GroupStat,
  type UnitStatus,
} from "../lib/status.ts"
import type { History, Node } from "../lib/types.ts"

export interface RateSample {
  /** 采样时刻（epoch ms）。 */
  at: number
  rx: number
  tx: number
}

export interface SitrepViewProps {
  nodes: Node[]
  stats: FleetStats
  defcon: Defcon
  groups: GroupStat[]
  log: LogEntry[]
  labelOf: (node: Node) => string
  onOpenDossier: (id: number) => void
  onGoView: (view: ViewId) => void
  onGroupFilter: (group: string | null) => void
  motion: Motion
  /** 本次挂载累积的机群速率（约每 2s 一点）。 */
  rateSamples: RateSample[]
  historyDays: number
  pingLines: string[]
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

const UNGROUPED = UNGROUPED_LABEL

const STATUS_TONE: Record<UnitStatus, ChartTone> = {
  ready: "ready",
  attention: "warn",
  critical: "alert",
  offline: "offline",
}

/** 速率轴刻度：用 B/KB/MB 的紧凑写法，避免轴标签把绘图区挤没。 */
const axisRate = (value: number): string => fmtBytes(value, FLEET_BASE, 1).replace(" ", "")

/** 在线阵地 CPU 五档。 */
const CPU_BUCKETS: Array<{ label: string; limit: number; tone: ChartTone }> = [
  { label: "0–25", limit: 25, tone: "ready" },
  { label: "25–50", limit: 50, tone: "ready" },
  { label: "50–75", limit: 75, tone: "brass" },
  { label: "75–90", limit: 90, tone: "warn" },
  { label: "90–100", limit: 100, tone: "alert" },
]

/* ────────────────────────────── 联络损耗（仅配置了线路时挂载） ────────────────────────────── */

interface LineStat {
  name: string
  latency: number | null
  loss: number | null
}

/** 从一段 ping 历史里，按设置里的线路名匹配 probes，汇总平均延迟与丢包。 */
function matchLines(data: History, pingLines: string[]): LineStat[] {
  const wanted = new Map<string, number>()
  for (const [key, rawName] of Object.entries(data.probes)) {
    const name = rawName.trim()
    if (!name || wanted.has(name)) continue
    if (pingLines.some((line) => line.trim() === name)) wanted.set(name, Number(key))
  }
  const stats: LineStat[] = []
  for (const [name, taskId] of wanted) {
    let sum = 0
    let count = 0
    for (const point of data.ping) {
      if (point.task_id !== taskId || point.latency == null || !Number.isFinite(point.latency)) continue
      sum += point.latency
      count += 1
    }
    const loss = data.loss?.[String(taskId)]
    stats.push({
      name,
      latency: count > 0 ? sum / count : null,
      loss: typeof loss === "number" && Number.isFinite(loss) ? loss : null,
    })
  }
  return stats
}

function LinkLossRow({
  node,
  range,
  pingLines,
  label,
}: {
  node: Node
  range: RangeSpec
  pingLines: string[]
  label: string
}) {
  const { data, loading, error } = useNodeHistory(node.id, range, "ping")
  let body: ReactNode
  if (loading) {
    body = <span className="link-loss-status">调阅中…</span>
  } else if (error || !data) {
    body = <span className="link-loss-status">线路档案暂不可调阅</span>
  } else {
    const matches = matchLines(data, pingLines)
    body =
      matches.length === 0 ? (
        <span className="link-loss-status">无匹配线路</span>
      ) : (
        <span className="link-loss-values">
          {matches.map((line) => (
            <span className="link-loss-line" key={line.name}>
              <span className="link-loss-name">{line.name}</span>
              <span className="tnum">{line.latency == null ? "—" : `${line.latency.toFixed(0)} ms`}</span>
              {line.loss == null ? null : (
                <span className="link-loss-tag tnum">丢包 {(line.loss * 100).toFixed(1)}%</span>
              )}
            </span>
          ))}
        </span>
      )
  }
  return (
    <li className="link-loss-row">
      <span className="link-loss-node">{label}</span>
      {body}
    </li>
  )
}

function LinkQualityPlate({
  nodes,
  historyDays,
  pingLines,
  labelOf,
}: {
  nodes: Node[]
  historyDays: number
  pingLines: string[]
  labelOf: (node: Node) => string
}) {
  const ranges = rangesFor(historyDays)
  const range = ranges.find((item) => item.id === "1h") ?? ranges[ranges.length - 1]
  const targets = nodes.filter((node) => node.online).slice(0, 6)
  return (
    <Plate
      kicker="LINK LOSS"
      title="联络损耗"
      className="plate-link"
      meta={<span className="kicker tnum">{targets.length} 处 · 1 小时</span>}
      testId="sitrep-link"
      hint={`按显示设置里选定的 ${pingLines.length} 条 ping 线路汇总平均延迟与丢包；只取前 6 台在线阵地，避免打满 hub 的历史窗口。`}
    >
      {targets.length === 0 ? (
        <ChartEmpty title="暂无在线阵地" hint="没有在线阵地可供测线。" />
      ) : (
        <ul className="link-loss">
          {targets.map((node) => (
            <LinkLossRow key={node.id} node={node} range={range} pingLines={pingLines} label={labelOf(node)} />
          ))}
        </ul>
      )}
    </Plate>
  )
}

/* ────────────────────────────── 视图 ────────────────────────────── */

export function SitrepView({
  nodes,
  stats,
  defcon,
  groups,
  log,
  labelOf,
  onOpenDossier,
  onGoView,
  onGroupFilter,
  motion,
  rateSamples,
  historyDays,
  pingLines,
}: SitrepViewProps) {
  const counts = stats.counts

  /* ── ① 战备卷宗 ── */
  const heroCounts = [
    { label: "在线", value: counts.online, tone: "ready" as const },
    { label: "警戒", value: counts.attention, tone: "warn" as const },
    { label: "危急", value: counts.critical, tone: "alert" as const },
    { label: "失联", value: counts.offline, tone: "offline" as const },
  ]

  /* ── ② 机群速率 ── */
  const samples = rateSamples
  const times = useMemo(() => samples.map((sample) => sample.at), [samples])
  const rxValues = useMemo(() => samples.map((sample) => sample.rx), [samples])
  const txValues = useMemo(() => samples.map((sample) => sample.tx), [samples])
  const peakRx = rxValues.length > 0 ? Math.max(...rxValues) : 0
  const peakTx = txValues.length > 0 ? Math.max(...txValues) : 0
  const latest = samples.length > 0 ? samples[samples.length - 1] : null
  const rateAria =
    samples.length > 0
      ? `近三分钟机群速率：下行峰值 ${fmtRate(peakRx, FLEET_BASE)}，上行峰值 ${fmtRate(peakTx, FLEET_BASE)}。`
      : "近三分钟机群速率：样本积累中。"

  /* ── ③ 负载分布 ── */
  const onlineNodes = useMemo(() => nodes.filter((node) => node.online && node.metrics), [nodes])
  const buckets = useMemo(
    () =>
      CPU_BUCKETS.map((bucket, index) => {
        const lower = index === 0 ? 0 : CPU_BUCKETS[index - 1].limit
        const value = onlineNodes.filter((node) => {
          const cpu = node.metrics?.cpu
          if (cpu == null || !Number.isFinite(cpu)) return false
          if (index === CPU_BUCKETS.length - 1) return cpu > lower
          return cpu > lower && cpu <= bucket.limit
        }).length
        return { label: `${bucket.label}%`, value, tone: bucket.tone }
      }),
    [onlineNodes],
  )
  const bucketSummary = buckets.map((bucket) => `${bucket.label} ${bucket.value} 处`).join("，")

  /* ── ④ 各战区战备 ── */
  const stackRows = useMemo(
    () =>
      groups.map((group) => {
        const statuses: Record<UnitStatus, number> = { ready: 0, attention: 0, critical: 0, offline: 0 }
        for (const node of nodes) {
          if ((node.group?.trim() || UNGROUPED) !== group.name) continue
          statuses[unitStatus(node)] += 1
        }
        return {
          id: group.name,
          label: group.name,
          note: `${group.online}/${group.total} 在岗`,
          segments: STATUS_LIST.map((status) => ({
            key: status,
            label: STATUS_LABEL[status],
            value: statuses[status],
            tone: STATUS_TONE[status],
          })),
        }
      }),
    [groups, nodes],
  )
  const stackLegend = STATUS_LIST.map((status) => ({
    label: STATUS_LABEL[status],
    tone: STATUS_TONE[status],
    shape: "block" as const,
  }))

  /* ── ⑤ 配额与流量 Top 5 ── */
  const trafficItems = useMemo<BarRowDatum[]>(() => {
    const ranked = [...nodes].sort((a, b) => trafficUsed(b) - trafficUsed(a)).slice(0, 5)
    const max = ranked.length > 0 ? Math.max(1, ...ranked.map((node) => trafficUsed(node))) : 1
    return ranked.map((node) => {
      const base = trafficBase(node)
      const used = trafficUsed(node)
      const quota = trafficRatio(node)
      return {
        id: String(node.id),
        label: labelOf(node),
        valueText: fmtBytes(used, base),
        fraction: used / max,
        tone: quota != null && quota >= 90 ? "alert" : quota != null && quota >= 75 ? "warn" : "brass",
        quota,
        quotaText: quota == null ? undefined : quota >= 100 ? `超配额 ${Math.round(quota)}%` : `配额 ${Math.round(quota)}%`,
        title: node.traffic_limit > 0 ? `配额 ${fmtBytes(node.traffic_limit, base)}` : "未设流量配额",
      }
    })
  }, [nodes, labelOf])

  /* ── ⑥ 到期预警 ── */
  const expiring = useMemo(() => {
    const list: Array<{ node: Node; days: number }> = []
    for (const node of nodes) {
      const days = expiresInDays(node)
      if (days != null && days <= 14) list.push({ node, days })
    }
    list.sort((a, b) => a.days - b.days)
    return list
  }, [nodes])

  /* ── ⑦ 值更记录 ── */
  const recentLog = useMemo(() => log.slice(0, 12), [log])

  return (
    <div className="sitrep-view view-frame" data-testid="view-sitrep" data-motion={motion}>
      <div className="view-scroll sitrep-scroll">
        <div className="sitrep-grid">
          {/* ① 战备卷宗 */}
          <Plate
            kicker="READINESS FILE · 01"
            title="战备卷宗"
            className="plate-hero"
            meta={<span className="kicker tnum">{String(counts.total).padStart(2, "0")} POS</span>}
            testId="sitrep-readiness"
          >
            <div className="hero-body">
              <div className="hero-seal">
                <Seal tone={defcon.tone} size="lg" double rotate={-2.5} sub={defcon.latin}>
                  战备{defcon.label}
                </Seal>
              </div>
              <div className="hero-copy">
                <p className="hero-summary doc">{defcon.summary}</p>
                <ul className="hero-counts">
                  {heroCounts.map((item) => (
                    <li key={item.label} className="hero-count" data-tone={item.tone}>
                      <strong className="tnum">{item.value}</strong>
                      <span>{item.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <ul className="hero-extra">
              <li>
                <span>全境下行 RX</span>
                <strong className="tnum">{fmtRate(stats.rx, FLEET_BASE)}</strong>
              </li>
              <li>
                <span>全境上行 TX</span>
                <strong className="tnum">{fmtRate(stats.tx, FLEET_BASE)}</strong>
              </li>
              <li>
                <span>本月流量</span>
                <strong className="tnum">{fmtBytes(stats.monthUsed, FLEET_BASE)}</strong>
              </li>
              <li>
                <span>压力最大</span>
                <strong className="tnum">
                  {stats.tightest ? `${labelOf(stats.tightest)} · ${readinessOf(stats.tightest)}` : "—"}
                </strong>
              </li>
            </ul>
            <div className="hero-actions">
              <button type="button" className="btn" data-variant="primary" onClick={() => onGoView("sitmap")}>
                去沙盘点名 <ArrowRight size={13} />
              </button>
              <button type="button" className="btn" onClick={() => onGoView("oob")}>
                <Target size={13} /> 查看编成
              </button>
            </div>
          </Plate>

          {/* ② 机群速率 */}
          <Plate
            kicker="FLEET THROUGHPUT · 02"
            title="机群速率"
            className="plate-rate"
            legend={[
              { label: "下行 RX", tone: "ready", shape: "block" },
              { label: "上行 TX", tone: "brass", shape: "line" },
            ]}
            meta={
              <span className="tnum">
                RX {fmtRate(latest?.rx ?? stats.rx, FLEET_BASE)} · TX {fmtRate(latest?.tx ?? stats.tx, FLEET_BASE)}
              </span>
            }
            testId="sitrep-rate"
            hint="本次值守挂载以来约每 2 秒采样一次，上限 90 点。x 轴按真实时刻排布 —— 断线期间会留出空档。"
          >
            {samples.length < 8 ? (
              <div className="rate-pending" data-testid="sitrep-rate-pending">
                <div className="rate-pending-main">
                  <span className="kicker">CURRENT THROUGHPUT</span>
                  <strong className="tnum">{fmtRate(latest?.rx ?? stats.rx, FLEET_BASE)}</strong>
                  <span className="rate-pending-sub">下行 RX · 上行 {fmtRate(latest?.tx ?? stats.tx, FLEET_BASE)}</span>
                </div>
                <p className="rate-pending-hint">
                  本次值守样本积累中（{samples.length}/8）—— 至少 8 帧才画趋势，免得半截面积图像一块绿板。
                </p>
                <span className="rate-pending-bar" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, (samples.length / 8) * 100)}%` }} />
                </span>
              </div>
            ) : (
              <AreaChart
                times={times}
                series={[
                  { label: "下行 RX", values: rxValues, tone: "ready" },
                  { label: "上行 TX", values: txValues, tone: "brass" },
                ]}
                height={156}
                format={(value) => fmtRate(value)}
                formatAxis={axisRate}
                ariaLabel={rateAria}
                testId="sitrep-rate-chart"
              />
            )}
          </Plate>

          {/* ③ 负载分布 */}
          <Plate
            kicker="CPU BUCKETS · 03"
            title="负载分布"
            className="plate-load"
            meta={<span className="tnum">{onlineNodes.length} 在线</span>}
            testId="sitrep-load"
            hint="只统计有实时读数的在线阵地；空档表示该区间确实没有阵地。"
          >
            <BucketChart
              buckets={buckets}
              height={146}
              ariaLabel={`在线阵地 CPU 负载分布，共 ${onlineNodes.length} 处：${bucketSummary}。`}
              testId="sitrep-load-chart"
            />
          </Plate>

          {/* ④ 各战区战备 */}
          <Plate
            kicker="SECTOR READINESS · 04"
            title="各战区战备"
            className="plate-groups"
            legend={stackLegend}
            meta={<span className="tnum">{groups.length} 战区</span>}
            testId="sitrep-groups"
            hint="点战区条按该战区筛选编成 / 花名册。"
          >
            <StackedBar
              rows={stackRows}
              ariaLabel={`各战区战备构成，共 ${groups.length} 个战区。`}
              onActivate={(name) => onGroupFilter(groupFilterKey(name))}
              testId="sitrep-groups-chart"
              emptyTitle="暂无编成数据"
              emptyHint="hub 里还没有带分组的阵地。"
            />
          </Plate>

          {/* ⑤ 配额与流量 */}
          <Plate
            kicker="TRAFFIC & QUOTA · 05"
            title="配额与流量"
            className="plate-traffic"
            meta={<span className="tnum">全境 {fmtBytes(stats.monthUsed, FLEET_BASE)}</span>}
            testId="sitrep-traffic"
            hint="本月流量 Top 5；未设配额的阵地不画配额条。"
          >
            <HBar
              items={trafficItems}
              ariaLabel={`本月流量 Top ${trafficItems.length} 与配额占用。`}
              onActivate={(id) => onOpenDossier(Number(id))}
              emptyTitle="暂无流量档案"
              emptyHint="还没有阵地上报本月流量。"
              testId="sitrep-traffic-chart"
            />
          </Plate>

          {/* ⑥ 到期预警 */}
          <Plate
            kicker="EXPIRY WATCH · 06"
            title="到期预警"
            className="plate-expiry"
            meta={<span className="tnum">{expiring.length} 处 · ≤ 14 天</span>}
            testId="sitrep-expiry"
            hint="按 hub 的到期天数（缺省用到期日按北京日历日折算）；逾期阵地盖红章。"
          >
            {expiring.length === 0 ? (
              <ChartEmpty title="暂无到期预警" hint="未来 14 天内没有阵地到期。" />
            ) : (
              <ul className="expiry-list">
                {expiring.map(({ node, days }) => (
                  <li key={node.id} className="expiry-row">
                    <button type="button" className="expiry-open" onClick={() => onOpenDossier(node.id)}>
                      <span className="expiry-name">{labelOf(node)}</span>
                      <span className="expiry-date mono tnum">{fmtDate(node.expires_at)}</span>
                      <span
                        className="expiry-days tnum"
                        data-tone={days < 0 ? "alert" : days <= 7 ? "warn" : undefined}
                      >
                        {days < 0 ? `逾期 ${-days} 天` : days === 0 ? "今日到期" : `${days} 天`}
                      </span>
                    </button>
                    {days < 0 ? (
                      <Seal tone="alert" size="xs" rotate={-4}>
                        逾期
                      </Seal>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Plate>

          {/* ⑦ 值更记录 */}
          <Plate
            kicker="WATCH LOG · 07"
            title="值更记录"
            className="plate-log"
            meta={<span className="tnum">最近 {recentLog.length} 条</span>}
            testId="sitrep-log"
            hint="来自数据差分的真实事件：上线/离线、状态档变化、点名、链路变化。"
          >
            {recentLog.length === 0 ? (
              <ChartEmpty title="暂无值更记录" hint="指挥链路建立后，状态迁移会自动记入值更簿。" />
            ) : (
              <ol className="sitrep-log">
                {recentLog.map((entry) => (
                  <li key={entry.id} className="sitrep-log-row" data-tone={LOG_TONE[entry.kind]}>
                    <span className="sitrep-log-time mono tnum">{fmtClock(new Date(entry.at)).local}</span>
                    <span className="sitrep-log-kind">{LOG_LABEL[entry.kind]}</span>
                    <span className="sitrep-log-text">{entry.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </Plate>

          {/* ⑧ 联络损耗（仅当设置里选了 ping 线路） */}
          {pingLines.length > 0 ? (
            <LinkQualityPlate
              nodes={nodes}
              historyDays={historyDays}
              pingLines={pingLines}
              labelOf={labelOf}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
