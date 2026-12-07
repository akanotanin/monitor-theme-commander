/**
 * 单机档案（DOSSIER）—— 一张盖过章的战区文件。
 *
 * 结构：抬头（DOSSIER / 编号 / CLASSIFIED / 状态章）+ 六节文书（身份 / 实时读数 /
 * 历史曲线 / 服役记录 / 备注 / 账单）+ 底部动作。抽屉用现成的 Sheet（焦点陷阱、
 * Esc、遮罩关闭都是它的职责），这里只负责文书排版与真实数据。
 *
 * 历史曲线：rangesFor(history_days) 生成时间档（默认 24h），四张自绘 LineChart
 * （CPU% / 内存% / 磁盘% / 网络速率双线）+ 一张线路延迟图。加载骨架、失败重试、
 * 空档案都有独立状态；图表容器统一带 data-testid="dossier-chart"（smoke 断言 ≥3）。
 */
import { useMemo, useState } from "react"
import type { ReactNode } from "react"
import { ChartEmpty, ChartLegend, ChartSkeleton } from "../components/charts/ChartFrame.tsx"
import { LineChart } from "../components/charts/LineChart.tsx"
import { Meter } from "../components/Meter.tsx"
import { Ring } from "../components/Ring.tsx"
import { Seal, type SealTone } from "../components/Seal.tsx"
import { Sheet } from "../components/Sheet.tsx"
import { RegionTag, StatusTag } from "../components/StatusTag.tsx"
import { Chevron, Target } from "../components/icons.tsx"
import { COUNTRIES } from "../data/countries.ts"
import { offlineSeconds } from "../lib/api.ts"
import { cx } from "../lib/cx.ts"
import {
  expiresInDays,
  fmtBytes,
  fmtClock,
  fmtDate,
  fmtDuration,
  fmtMoney,
  fmtRate,
  fmtUptime,
  trafficBase,
  trafficRatio,
  trafficUsed,
} from "../lib/format.ts"
import { rangesFor, useNodeHistory, type RangeId, type RangeSpec } from "../lib/history.ts"
import type { Motion } from "../lib/settings.ts"
import { STATUS_LABEL, ratiosOf, readinessOf, reasonOf, unitStatus, type UnitStatus } from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

export interface DossierProps {
  node: Node | null
  /** 已按隐私模式处理过的显示名。 */
  label: string
  hq: boolean
  historyDays: number
  pingLines: string[]
  motion: Motion
  authed: boolean
  onClose: () => void
  onLocate: (id: number) => void
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

const UNGROUPED = "独立阵地"

/** 状态 → 印章色调（失联用墨色：它是「不知道」，不是「坏」）。 */
const STATUS_SEAL_TONE: Record<UnitStatus, SealTone> = {
  ready: "ready",
  attention: "warn",
  critical: "alert",
  offline: "ink",
}

const BILLING_LABEL: Record<string, string> = {
  month: "月付",
  monthly: "月付",
  quarter: "季付",
  quarterly: "季付",
  half_year: "半年付",
  halfyear: "半年付",
  year: "年付",
  yearly: "年付",
  annual: "年付",
}

const TRAFFIC_MODE_LABEL: Record<string, string> = {
  sum: "上行 + 下行合计",
  max: "取上行/下行较大值",
  up: "仅计上行",
  down: "仅计下行",
  rx: "仅计下行",
  tx: "仅计上行",
}

function ratioPct(value: number, total: number): number | null {
  if (!(total > 0) || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, (value / total) * 100))
}

/**
 * 历史曲线 x 轴刻度：6 小时以内只写「时:分」；24 小时 / 7 天窗口跨日，
 * 补上「月-日 时」，否则首尾刻度会是同一个时刻（跨日窗口尤其误导）。
 */
function historyLabel(ms: number, hours: number): string {
  const clock = fmtClock(new Date(ms))
  return hours > 6 ? `${clock.date.slice(5)} ${clock.local.slice(0, 2)}` : clock.local.slice(0, 5)
}

function historyTip(ms: number, hours: number): string {
  const clock = fmtClock(new Date(ms))
  return hours > 6 ? `${clock.date.slice(5)} ${clock.local}` : clock.local
}

function billingLabel(cycle: string): string {
  if (!cycle) return "—"
  return BILLING_LABEL[cycle.trim().toLowerCase()] ?? cycle
}

function trafficModeLabel(mode: string): string {
  if (!mode) return "—"
  return TRAFFIC_MODE_LABEL[mode.trim().toLowerCase()] ?? mode
}

/* ────────────────────────────── 文书籍件 ────────────────────────────── */

function DocRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="doc-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function DocSection({
  index,
  kicker,
  title,
  action,
  children,
}: {
  index: string
  kicker: string
  title: string
  /** 标题右侧的操作（如服役记录的展开/收起）。 */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="doc-section" aria-label={title}>
      <header className="doc-section-head">
        <span className="kicker">
          {index} · {kicker}
        </span>
        <h3 className="doc-section-title doc">{title}</h3>
        {action ? <div className="doc-section-action">{action}</div> : null}
      </header>
      {children}
    </section>
  )
}

function ChartBlock({
  label,
  hint,
  inlineLegend,
  legend,
  wide,
  children,
}: {
  label: string
  hint?: ReactNode
  /** 标题行里的小图例（多线网络图用）。 */
  inlineLegend?: ReactNode
  /** 序列图例（多线路延迟图用）：色键 + 线路名 + 平均值。 */
  legend?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div className={cx("dossier-chart-block", wide && "dossier-chart-wide")}>
      <div className="dossier-chart-head">
        <span className="label">{label}</span>
        {inlineLegend ? <div className="dossier-chart-inline-legend">{inlineLegend}</div> : null}
        {hint == null ? null : <span className="dossier-chart-hint tnum">{hint}</span>}
      </div>
      {legend}
      {children}
    </div>
  )
}

/* ────────────────────────────── 历史曲线 ────────────────────────────── */

const CHART_HEIGHT = 118
const METRICS_ERROR_TITLE = "档案暂不可调阅"

function DossierHistoryBody({
  node,
  range,
  pingLines,
  onRetry,
}: {
  node: Node
  range: RangeSpec
  pingLines: string[]
  onRetry: () => void
}) {
  const metricsQuery = useNodeHistory(node.id, range, "metrics")
  const pingQuery = useNodeHistory(node.id, range, "ping")

  const base = trafficBase(node)
  const points = metricsQuery.data?.metrics ?? []
  const labels = points.map((point) => historyLabel(point.ts, range.hours))
  const memTotal = node.metrics?.mem_total ?? node.mem_total
  const diskTotal = node.metrics?.disk_total ?? node.disk_total
  const cpuValues = points.map((point) => (Number.isFinite(point.cpu) ? point.cpu : null))
  const memValues = points.map((point) => ratioPct(point.mem_used, memTotal))
  const diskValues = points.map((point) => ratioPct(point.disk_used, diskTotal))
  const rxValues = points.map((point) => (Number.isFinite(point.net_rx) ? point.net_rx : null))
  const txValues = points.map((point) => (Number.isFinite(point.net_tx) ? point.net_tx : null))
  const lastPoint = points.length > 0 ? points[points.length - 1] : null

  const metricState: "loading" | "error" | "empty" | "ready" =
    metricsQuery.loading && points.length === 0
      ? "loading"
      : metricsQuery.error && points.length === 0
        ? "error"
        : points.length === 0
          ? "empty"
          : "ready"

  const peak = (values: Array<number | null>): number => {
    let max = 0
    for (const value of values) if (value != null && Number.isFinite(value) && value > max) max = value
    return max
  }
  const tipTitle = (index: number) => (points[index] ? historyTip(points[index].ts, range.hours) : "")

  /* ── 线路延迟：最多 3 条。设置里的线路优先并按填写顺序；没配置就取平均延迟最低的 3 条 ── */
  const PING_MAX_LINES = 3
  const PING_TONES = ["brass", "ready", "alert"] as const
  const pingData = pingQuery.data
  const pingPicks: Array<{ taskId: number; name: string }> = []
  let pingIssue: "none" | "no-lines" | "no-match" = "none"
  if (pingData && pingData.ping.length > 0) {
    const probes = Object.entries(pingData.probes)
      .map(([key, name]) => ({ taskId: Number(key), name: name.trim() }))
      .filter((probe) => Number.isFinite(probe.taskId) && probe.name !== "")
    /* 每条线路的平均延迟：自动挑线用，也直接做图例里的读数。 */
    const buckets = new Map<number, { sum: number; count: number }>()
    for (const point of pingData.ping) {
      if (point.latency == null || !Number.isFinite(point.latency)) continue
      const bucket = buckets.get(point.task_id) ?? { sum: 0, count: 0 }
      bucket.sum += point.latency
      bucket.count += 1
      buckets.set(point.task_id, bucket)
    }
    const averageOf = (taskId: number): number => {
      const bucket = buckets.get(taskId)
      return bucket && bucket.count > 0 ? bucket.sum / bucket.count : Number.POSITIVE_INFINITY
    }
    const wanted = pingLines.map((line) => line.trim()).filter(Boolean)
    if (probes.length === 0) {
      pingIssue = "no-lines"
    } else if (wanted.length > 0) {
      for (const name of wanted) {
        const hit = probes.find((probe) => probe.name === name)
        if (hit && !pingPicks.some((pick) => pick.taskId === hit.taskId)) {
          pingPicks.push(hit)
          if (pingPicks.length >= PING_MAX_LINES) break
        }
      }
      if (pingPicks.length === 0) pingIssue = "no-match"
    } else {
      const ranked = [...probes].filter((probe) => Number.isFinite(averageOf(probe.taskId))).sort((a, b) => averageOf(a.taskId) - averageOf(b.taskId))
      pingPicks.push(...ranked.slice(0, PING_MAX_LINES))
      if (pingPicks.length === 0) pingIssue = "no-lines"
    }
  } else if (pingData) {
    pingIssue = "no-lines"
  }

  /*
   * 时刻轴取所选线路的并集：hub 正常按同一批桶返回（实测 9 条线路 61 个 ts 完全相同），
   * 某条线路在某个时刻丢包 / 缺读数就是 null —— 折线图会在这里断开，而不是连成假趋势。
   */
  const pingChart = (() => {
    if (!pingData || pingPicks.length === 0) return null
    const ids = new Set(pingPicks.map((pick) => pick.taskId))
    const times: number[] = []
    const seen = new Set<number>()
    for (const point of pingData.ping) {
      if (!ids.has(point.task_id) || !Number.isFinite(point.ts) || seen.has(point.ts)) continue
      seen.add(point.ts)
      times.push(point.ts)
    }
    if (times.length === 0) return null
    times.sort((a, b) => a - b)
    const byTask = new Map<number, Map<number, number | null>>()
    for (const pick of pingPicks) byTask.set(pick.taskId, new Map())
    for (const point of pingData.ping) {
      const slot = byTask.get(point.task_id)
      if (slot) slot.set(point.ts, point.latency == null || !Number.isFinite(point.latency) ? null : point.latency)
    }
    const lines = pingPicks.map((pick) => {
      const slot = byTask.get(pick.taskId)
      const values = times.map((ts) => slot?.get(ts) ?? null)
      let sum = 0
      let count = 0
      for (const value of values) {
        if (value == null) continue
        sum += value
        count += 1
      }
      return { ...pick, values, average: count > 0 ? sum / count : null }
    })
    return { times, lines }
  })()

  /*
   * 延迟图的 y 轴要贴着数据：LineChart 默认的 niceMax（1/2/5×10ⁿ）会把 27–52ms 画到
   * 0–100 的轴里，三条线挤在下半张图上，差的 5ms 只占 5px。这里按数据量级取刻度
   * （5 / 10 / 25 / 100ms 一档），再留 8% 余量，三条线的间距才看得出来。
   */
  const pingAxisMax = (() => {
    let peak = 0
    for (const line of pingChart?.lines ?? []) {
      for (const value of line.values) if (value != null && Number.isFinite(value) && value > peak) peak = value
    }
    if (!(peak > 0)) return undefined
    const step = peak <= 20 ? 5 : peak <= 60 ? 10 : peak <= 150 ? 25 : peak <= 600 ? 100 : 250
    return Math.ceil((peak * 1.08) / step) * step
  })()

  const pingAverages = (pingChart?.lines ?? [])
    .map((line) => line.average)
    .filter((average): average is number => average != null && Number.isFinite(average))
  const pingHint =
    pingAverages.length === 0
      ? undefined
      : pingAverages.length === 1
        ? `平均 ${pingAverages[0].toFixed(0)} ms`
        : `各线均值 ${Math.min(...pingAverages).toFixed(0)}–${Math.max(...pingAverages).toFixed(0)} ms`

  const pingLegend =
    pingChart && pingChart.lines.length > 0 ? (
      <div className="dossier-ping-legend">
        {pingChart.lines.map((line, index) => (
          <span className="dossier-ping-key" key={line.taskId}>
            <i aria-hidden="true" data-tone={PING_TONES[index]} />
            <span className="dossier-ping-name">{line.name}</span>
            <b className="tnum">{line.average == null ? "—" : `${line.average.toFixed(0)} ms`}</b>
          </span>
        ))}
      </div>
    ) : null

  const pingBlock = (
    <ChartBlock label="线路延迟" wide legend={pingLegend} hint={pingHint}>
      {pingQuery.loading && !pingQuery.data ? (
        <ChartSkeleton testId="dossier-chart" height={CHART_HEIGHT} label="调阅线路档案" />
      ) : pingQuery.error ? (
        <div className="dossier-chart-error" data-testid="dossier-chart">
          <p>线路档案暂不可调阅</p>
          <button type="button" className="btn" data-size="sm" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : pingIssue === "no-lines" || !pingData ? (
        <div className="dossier-chart-state" data-testid="dossier-chart">
          <ChartEmpty
            title="未配置延迟线路"
            hint="站长在主题设置里填写 ping 任务名后，这里会显示线路延迟曲线。"
          />
        </div>
      ) : pingIssue === "no-match" ? (
        <div className="dossier-chart-state" data-testid="dossier-chart">
          <ChartEmpty
            title="无匹配线路"
            hint={`主题设置里的线路名没有出现在本次 ping 档案里：${pingLines.join("、")}`}
          />
        </div>
      ) : !pingChart || pingChart.lines.every((line) => line.values.every((value) => value == null)) ? (
        <div className="dossier-chart-state" data-testid="dossier-chart">
          <ChartEmpty title="无历史档案" hint="这个时间档里没有线路延迟读数。" />
        </div>
      ) : (
        <LineChart
          labels={pingChart.times.map((ts) => historyLabel(ts, range.hours))}
          series={pingChart.lines.map((line, index) => ({
            label: line.name,
            values: line.values,
            tone: PING_TONES[index],
            area: index === 0,
          }))}
          height={CHART_HEIGHT}
          max={pingAxisMax}
          format={(value) => `${value.toFixed(1)} ms`}
          formatAxis={(value) => `${Math.round(value)}`}
          ariaLabel={`线路延迟历史曲线（${pingChart.lines
            .map((line) => `${line.name} ${line.average == null ? "无读数" : `${line.average.toFixed(0)} 毫秒`}`)
            .join("、")}），${range.label}窗口。`}
          tipTitle={(index) => (pingChart.times[index] ? historyTip(pingChart.times[index], range.hours) : "")}
          testId="dossier-chart"
        />
      )}
    </ChartBlock>
  )

  if (metricState === "loading") {
    return (
      <div className="dossier-charts">
        {Array.from({ length: 4 }, (_, index) => (
          <ChartSkeleton key={index} testId="dossier-chart" height={CHART_HEIGHT} />
        ))}
        {pingBlock}
      </div>
    )
  }

  if (metricState === "error") {
    return (
      <div className="dossier-charts">
        <div className="dossier-chart-error dossier-chart-wide" data-testid="dossier-chart" role="alert">
          <p>{METRICS_ERROR_TITLE}</p>
          <span className="dossier-chart-error-hint">hub 的历史窗口暂时没有响应。</span>
          <button type="button" className="btn" data-size="sm" onClick={onRetry}>
            重试
          </button>
        </div>
        {pingBlock}
      </div>
    )
  }

  if (metricState === "empty") {
    return (
      <div className="dossier-charts">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="dossier-chart-state" data-testid="dossier-chart">
            <ChartEmpty title="无历史档案" hint="hub 没有保留这段时间的读数。" />
          </div>
        ))}
        {pingBlock}
      </div>
    )
  }

  return (
    <div className="dossier-charts">
      <ChartBlock label="CPU 占用" hint={lastPoint ? `当前 ${lastPoint.cpu.toFixed(1)}%` : undefined}>
        <LineChart
          labels={labels}
          series={[{ label: "CPU", values: cpuValues, tone: "brass", area: true }]}
          max={100}
          height={CHART_HEIGHT}
          format={(value) => `${value.toFixed(1)}%`}
          formatAxis={(value) => `${Math.round(value)}%`}
          ariaLabel={`CPU 占用历史曲线，${range.label}窗口，峰值 ${peak(cpuValues).toFixed(1)}%。`}
          tipTitle={tipTitle}
          testId="dossier-chart"
        />
      </ChartBlock>

      <ChartBlock label="内存占用" hint={lastPoint && memTotal > 0 ? fmtBytes(lastPoint.mem_used) : undefined}>
        <LineChart
          labels={labels}
          series={[{ label: "内存", values: memValues, tone: "ready", area: true }]}
          max={100}
          height={CHART_HEIGHT}
          format={(value) => `${value.toFixed(1)}%`}
          formatAxis={(value) => `${Math.round(value)}%`}
          ariaLabel={`内存占用历史曲线，${range.label}窗口，峰值 ${peak(memValues).toFixed(1)}%。`}
          tipTitle={tipTitle}
          testId="dossier-chart"
        />
      </ChartBlock>

      <ChartBlock label="磁盘占用" hint={lastPoint && diskTotal > 0 ? fmtBytes(lastPoint.disk_used) : undefined}>
        <LineChart
          labels={labels}
          series={[{ label: "磁盘", values: diskValues, tone: "warn", area: true }]}
          max={100}
          height={CHART_HEIGHT}
          format={(value) => `${value.toFixed(1)}%`}
          formatAxis={(value) => `${Math.round(value)}%`}
          ariaLabel={`磁盘占用历史曲线，${range.label}窗口，峰值 ${peak(diskValues).toFixed(1)}%。`}
          tipTitle={tipTitle}
          testId="dossier-chart"
        />
      </ChartBlock>

      <ChartBlock
        label="网络速率"
        hint={lastPoint ? `↓ ${fmtRate(lastPoint.net_rx, base)}` : undefined}
        inlineLegend={
          <ChartLegend
            items={[
              { label: "下行 RX", tone: "ready", shape: "block" },
              { label: "上行 TX", tone: "brass", shape: "line" },
            ]}
          />
        }
      >
        <LineChart
          labels={labels}
          series={[
            { label: "下行 RX", values: rxValues, tone: "ready", area: true },
            { label: "上行 TX", values: txValues, tone: "brass" },
          ]}
          height={CHART_HEIGHT}
          format={(value) => fmtRate(value, base)}
          formatAxis={(value) => `${fmtBytes(value, base, 1).replace(" ", "")}/s`}
          ariaLabel={`网络速率历史曲线，${range.label}窗口，下行峰值 ${fmtRate(peak(rxValues), base)}，上行峰值 ${fmtRate(peak(txValues), base)}。`}
          tipTitle={tipTitle}
          testId="dossier-chart"
        />
      </ChartBlock>

      {pingBlock}
    </div>
  )
}

function DossierHistory({ node, historyDays, pingLines }: { node: Node; historyDays: number; pingLines: string[] }) {
  const ranges = useMemo(() => rangesFor(historyDays), [historyDays])
  const [rangeId, setRangeId] = useState<RangeId>(() =>
    ranges.some((range) => range.id === "24h") ? "24h" : ranges[ranges.length - 1].id,
  )
  const [attempt, setAttempt] = useState(0)
  const active = ranges.find((range) => range.id === rangeId) ?? ranges[ranges.length - 1]

  return (
    <DocSection index="03" kicker="HISTORY" title="历史曲线">
      <div className="dossier-range">
        <div className="range-tabs" role="group" aria-label="历史时间档">
          {ranges.map((range) => (
            <button
              key={range.id}
              type="button"
              className="chip"
              aria-pressed={range.id === active.id}
              onClick={() => setRangeId(range.id)}
            >
              {range.label}
            </button>
          ))}
        </div>
        <span className="kicker">保留 {historyDays} 天</span>
      </div>
      <DossierHistoryBody
        key={`${node.id}:${active.id}:${attempt}`}
        node={node}
        range={active}
        pingLines={pingLines}
        onRetry={() => setAttempt((current) => current + 1)}
      />
    </DocSection>
  )
}

/* ────────────────────────────── 档案本体 ────────────────────────────── */

function DossierSheet({
  node,
  label,
  hq,
  historyDays,
  pingLines,
  motion,
  authed,
  onClose,
  onLocate,
}: DossierProps & { node: Node }) {
  const status = unitStatus(node)
  const readiness = readinessOf(node)
  const ratios = ratiosOf(node)
  const base = trafficBase(node)
  const metrics = node.metrics
  const country = node.country ? (COUNTRIES[node.country]?.name ?? "") : ""
  const group = node.group?.trim() || UNGROUPED
  const offline = offlineSeconds(node)
  const expires = expiresInDays(node)
  const quota = trafficRatio(node)
  /** 服役记录默认收起：静态规格低频查看，把首屏让给实时读数与历史曲线。 */
  const [serviceOpen, setServiceOpen] = useState(false)
  const quotaValue = quota == null ? null : Math.min(100, quota)
  const quotaText = quota == null ? "不限" : `${quota.toFixed(1)}%`
  const quotaHint =
    node.traffic_limit > 0 ? `${fmtBytes(trafficUsed(node), base)} / ${fmtBytes(node.traffic_limit, base)}` : undefined
  const netRx = metrics?.net_rx ?? 0
  const netTx = metrics?.net_tx ?? 0
  const netTotal = netRx + netTx
  const rxShare = netTotal > 0 ? (netRx / netTotal) * 100 : 0
  const txShare = netTotal > 0 ? (netTx / netTotal) * 100 : 0
  const swapUsed = metrics?.swap_used ?? null

  const serviceRows: Array<{ label: string; value: ReactNode }> = [
    { label: "系统", value: node.os || "—" },
    { label: "内核", value: node.kernel || "—" },
    { label: "架构", value: node.arch || "—" },
    { label: "虚拟化", value: node.virt || "—" },
    { label: "CPU", value: node.cpu_name || "—" },
    { label: "核心", value: node.cpu_cores > 0 ? `${node.cpu_cores} 核` : "—" },
    { label: "内存", value: fmtBytes(node.metrics?.mem_total ?? node.mem_total) },
    {
      label: "Swap",
      value:
        node.swap_total > 0
          ? swapUsed != null
            ? `${fmtBytes(swapUsed)} / ${fmtBytes(node.swap_total)}`
            : fmtBytes(node.swap_total)
          : "—",
    },
    { label: "磁盘", value: fmtBytes(node.metrics?.disk_total ?? node.disk_total) },
    { label: "agent 版本", value: node.agent_version || "—" },
    {
      label: "在线时长",
      value: node.online
        ? metrics
          ? fmtUptime(metrics.uptime)
          : "—"
        : offline != null
          ? `联络中断 ${fmtDuration(offline)}`
          : "—",
    },
  ]
  if (authed) {
    serviceRows.push({ label: "主机名", value: node.hostname || "—" })
    serviceRows.push({ label: "IP 地址", value: node.ip || "—" })
  }
  /** 收起时的一行摘要：留住最常用的识别信息，不让「折叠」变成「隐藏」。 */
  const serviceSummary = [
    node.os || "—",
    node.kernel || "—",
    node.arch || "—",
    node.cpu_cores > 0 ? `${node.cpu_cores} 核` : null,
    fmtBytes(node.metrics?.mem_total ?? node.mem_total),
  ]
    .filter(Boolean)
    .join(" · ")

  const billingRows: Array<{ label: string; value: ReactNode }> = [
    {
      label: "价格",
      value: node.price > 0 ? fmtMoney(node.price, node.currency) : node.price === 0 ? "免费" : "—",
    },
    { label: "币种", value: node.currency || "—" },
    { label: "计费周期", value: billingLabel(node.billing_cycle) },
    {
      label: "到期",
      value:
        expires == null
          ? "—"
          : expires < 0
            ? `已逾期 ${-expires} 天（${fmtDate(node.expires_at)}）`
            : `${expires} 天（${fmtDate(node.expires_at)}）`,
    },
    {
      label: "本月用量",
      value:
        node.traffic_limit > 0
          ? `${fmtBytes(trafficUsed(node), base)} / ${fmtBytes(node.traffic_limit, base)}`
          : `${fmtBytes(trafficUsed(node), base)}（无配额）`,
    },
    { label: "配额占用", value: quota == null ? "不限" : `${quota.toFixed(1)}%` },
    { label: "流量口径", value: trafficModeLabel(node.traffic_mode) },
    { label: "重置日", value: node.traffic_reset_day > 0 ? `每月 ${node.traffic_reset_day} 日` : "—" },
  ]

  return (
    <Sheet
      open
      onClose={onClose}
      side="right"
      label={`单机档案：${label}`}
      testId="dossier"
      className="dossier-sheet"
    >
      <div className="dossier" data-motion={motion}>
        <header className="dossier-head">
          <div className="dossier-head-line">
            <span className="kicker">DOSSIER</span>
            <span className="dossier-id mono tnum">#{String(node.id).padStart(2, "0")}</span>
            <Seal tone="ink" size="xs" rotate={2}>
              CLASSIFIED
            </Seal>
            <Seal tone={STATUS_SEAL_TONE[status]} size="sm" rotate={-2}>
              {STATUS_LABEL[status]}
            </Seal>
          </div>
          <h2 className="dossier-title doc">单机档案</h2>
        </header>

        <div className="dossier-body">
          {/* 01 身份 */}
          <DocSection index="01" kicker="IDENTITY" title="身份">
            <div className="dossier-identity">
              <div className="dossier-identity-main">
                <h2 className="dossier-name doc">{label}</h2>
                <div className="dossier-identity-meta">
                  <StatusTag status={status} />
                  <RegionTag code={node.country} name={country} />
                  <span className="dossier-sep" aria-hidden="true">
                    /
                  </span>
                  <span className="dossier-group">{group}</span>
                  {hq ? (
                    <Seal tone="brass" size="xs" rotate={-3}>
                      指挥中枢
                    </Seal>
                  ) : null}
                </div>
                <p className="dossier-reason">
                  {reasonOf(node)}
                  {node.online ? "" : offline != null ? ` · 联络中断 ${fmtDuration(offline)}` : ""}
                </p>
              </div>
              <div className="dossier-identity-side">
                <Ring value={readiness} size={72} />
                <span className="dossier-identity-status" data-status={status}>
                  {STATUS_LABEL[status]}
                </span>
              </div>
            </div>
          </DocSection>

          {/* 02 实时读数 */}
          <DocSection index="02" kicker="LIVE READOUT" title="实时读数">
            <div className="dossier-live">
              <div className="dossier-meters">
                <Meter label="CPU" value={ratios.cpu} />
                <Meter
                  label="负载"
                  value={ratios.load == null ? null : Math.min(100, ratios.load * 100)}
                  valueText={ratios.load == null ? "—" : ratios.load.toFixed(2)}
                  hint={`${node.cpu_cores} 核 · 1 分钟`}
                />
                <Meter
                  label="内存"
                  value={ratios.mem}
                  hint={metrics ? `${fmtBytes(metrics.mem_used)} / ${fmtBytes(metrics.mem_total)}` : undefined}
                />
                <Meter
                  label="磁盘"
                  value={ratios.disk}
                  hint={metrics ? `${fmtBytes(metrics.disk_used)} / ${fmtBytes(metrics.disk_total)}` : undefined}
                />
                <Meter label="本月配额" value={quotaValue} valueText={quotaText} hint={quotaHint} />
                <div className="meter dossier-rate">
                  <div className="meter-head">
                    <span className="meter-label">网络吞吐</span>
                    <span className="meter-value tnum">↓ {fmtRate(netRx, base)}</span>
                  </div>
                  <div className="dossier-rate-track" aria-hidden="true">
                    <i style={{ width: `${rxShare}%`, background: "var(--ready)" }} />
                    <i style={{ width: `${txShare}%`, background: "var(--brass)" }} />
                  </div>
                  <p className="meter-hint">上行 TX {fmtRate(netTx, base)}</p>
                </div>
              </div>
              <div className="dossier-live-side">
                <span className="kicker">READINESS</span>
                <strong className="dossier-live-ready tnum">{readiness}</strong>
                <p>{STATUS_LABEL[status]}</p>
                <p className="dossier-live-sub">{reasonOf(node)}</p>
              </div>
            </div>
          </DocSection>

          {/* 03 历史曲线 */}
          <DossierHistory node={node} historyDays={historyDays} pingLines={pingLines} />

          {/* 04 服役记录：静态规格，默认收起；展开状态不写回，档案重开回到收起 */}
          <DocSection
            index="04"
            kicker="SERVICE RECORD"
            title="服役记录"
            action={
              <button
                type="button"
                className="doc-section-toggle"
                aria-expanded={serviceOpen}
                aria-controls="dossier-service"
                aria-label={serviceOpen ? "收起服役记录" : "展开服役记录"}
                title={serviceOpen ? "收起服役记录" : "展开服役记录"}
                onClick={() => setServiceOpen((open) => !open)}
              >
                <Chevron dir={serviceOpen ? "up" : "down"} size={14} />
              </button>
            }
          >
            {serviceOpen ? (
              <dl id="dossier-service" className="doc-list">
                {serviceRows.map((row) => (
                  <DocRow key={row.label} label={row.label}>
                    {row.value}
                  </DocRow>
                ))}
              </dl>
            ) : (
              <p id="dossier-service" className="doc-list-summary tnum" title={serviceSummary}>
                {serviceSummary}
              </p>
            )}
          </DocSection>

          {/* 05 备注 */}
          <DocSection index="05" kicker="NOTES" title="备注">
            <div className="dossier-note-rule" aria-hidden="true" />
            {node.public_remark ? (
              <p className="dossier-note doc">{node.public_remark}</p>
            ) : (
              <p className="dossier-empty">暂无公开备注。</p>
            )}
            {authed && node.remark ? (
              <div className="dossier-note-internal">
                <span className="kicker">内部批注 · 仅登录可见</span>
                <p className="dossier-note doc">{node.remark}</p>
              </div>
            ) : null}
          </DocSection>

          {/* 06 账单 */}
          <DocSection index="06" kicker="BILLING" title="账单">
            <dl className="doc-list">
              {billingRows.map((row) => (
                <DocRow key={row.label} label={row.label}>
                  {row.value}
                </DocRow>
              ))}
            </dl>
          </DocSection>
        </div>

        <footer className="dossier-foot">
          <button type="button" className="btn" onClick={() => onLocate(node.id)}>
            <Target size={12} /> 在地图上定位
          </button>
          <button type="button" className="btn" data-variant="ghost" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </Sheet>
  )
}

export function Dossier(props: DossierProps) {
  const { node } = props
  if (!node) return null
  return <DossierSheet {...props} node={node} />
}
