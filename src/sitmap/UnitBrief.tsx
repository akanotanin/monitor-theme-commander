/**
 * 右侧态势简报：未选中阵地时是指挥所的摘要，选中后变成该阵地的简报。
 * 所有数字都从 hub 快照现算，没有任何写死值。
 */
import { AlertTriangle, ArrowRight, Close, Target } from "../components/icons.tsx"
import { Meter } from "../components/Meter.tsx"
import { Ring } from "../components/Ring.tsx"
import { Seal } from "../components/Seal.tsx"
import { RegionTag, StatusTag } from "../components/StatusTag.tsx"
import { fmtBytes, fmtDuration, fmtRate, fmtUptime, trafficRatio, trafficUsed } from "../lib/format.ts"
import { offlineSeconds } from "../lib/api.ts"
import { COUNTRIES } from "../data/countries.ts"
import {
  STATUS_LABEL,
  ratiosOf,
  readinessOf,
  reasonOf,
  unitStatus,
  type Defcon,
  type FleetStats,
  type GroupStat,
} from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

function baseOf(node: Node): 1000 | 1024 {
  return node.traffic_base === 1000 ? 1000 : 1024
}

function countryName(code: string): string {
  return COUNTRIES[code]?.name ?? ""
}

/* ────────────────────────────── 摘要 ────────────────────────────── */

export interface BriefSummaryProps {
  stats: FleetStats
  defcon: Defcon
  groups: GroupStat[]
  onGroup: (group: string) => void
  onAlerts: () => void
}

export function BriefSummary({ stats, defcon, groups, onGroup, onAlerts }: BriefSummaryProps) {
  const counts = stats.counts
  const monthBase = 1024
  return (
    <aside className="brief" aria-label="态势简报" data-testid="unit-brief">
      <div className="brief-head">
        <h2>
          态势简报 <span className="kicker">SITUATION BRIEF</span>
        </h2>
        <span className="kicker tnum">{String(counts.total).padStart(2, "0")} POS</span>
      </div>

      <section className="brief-section">
        <div className="brief-defcon">
          <Seal tone={defcon.tone} size="md" double rotate={-2.5} sub={defcon.latin}>
            战备{defcon.label}
          </Seal>
          <div className="brief-defcon-copy">
            <p>{defcon.summary}</p>
            <button type="button" className="btn btn-sm" data-variant="ghost" onClick={onAlerts} style={{ alignSelf: "flex-start", paddingInline: 0 }}>
              <AlertTriangle size={12} /> 查看告警（{counts.attention + counts.critical + counts.offline}）
              <ArrowRight size={12} />
            </button>
          </div>
        </div>
      </section>

      <section className="brief-section">
        <div className="brief-stats">
          <span className="brief-stat" data-tone="ready">
            <strong className="tnum">{counts.online}</strong>
            <span>在线 POS</span>
          </span>
          <span className="brief-stat" data-tone="warn">
            <strong className="tnum">{counts.attention}</strong>
            <span>警戒 WATCH</span>
          </span>
          <span className="brief-stat" data-tone="alert">
            <strong className="tnum">{counts.critical}</strong>
            <span>危急 CRIT</span>
          </span>
          <span className="brief-stat" data-tone="offline">
            <strong className="tnum">{counts.offline}</strong>
            <span>失联 LOST</span>
          </span>
        </div>
        <div className="brief-rates">
          <span className="brief-rate">
            <strong className="tnum">{fmtRate(stats.rx, monthBase)}</strong>
            <span>全境下行 RX</span>
          </span>
          <span className="brief-rate">
            <strong className="tnum">{fmtRate(stats.tx, monthBase)}</strong>
            <span>全境上行 TX</span>
          </span>
          <span className="brief-rate">
            <strong className="tnum">{fmtBytes(stats.monthUsed, monthBase)}</strong>
            <span>本月流量</span>
          </span>
        </div>
      </section>

      <section className="brief-section">
        <div className="section-title">
          战区编成 <span className="kicker">SECTORS</span>
        </div>
        <div className="brief-groups">
          {groups.length === 0 ? (
            <p className="hint">还没有编组：在 hub 后台给节点填写「分组」后，这里会按战区列出。</p>
          ) : (
            groups.map((group) => (
              <button key={group.name} type="button" className="brief-group" onClick={() => onGroup(group.name)} title={`只看 ${group.name}`}>
                <span>{group.name}</span>
                <span className="brief-group-bar" aria-hidden="true">
                  <i style={{ width: `${group.readiness}%`, background: group.alerts > 0 ? "var(--warn)" : "var(--ready)" }} />
                </span>
                <span className="brief-group-count tnum">
                  {group.online}/{group.total}
                </span>
              </button>
            ))
          )}
        </div>
      </section>

      <p className="brief-hint">
        点地图上的图钉看阵地简报，双击图钉（或按 <span className="kbd">Enter</span>）调阅单机档案。
        按 <span className="kbd">R</span> 发起点名，<span className="kbd">/</span> 搜索阵地。
      </p>
    </aside>
  )
}

/* ────────────────────────────── 单机 ────────────────────────────── */

export interface BriefUnitProps {
  node: Node
  label: string
  hq: boolean
  onOpenDossier: (id: number) => void
  onFocus: (id: number) => void
  onClear: () => void
}

export function BriefUnit({ node, label, hq, onOpenDossier, onFocus, onClear }: BriefUnitProps) {
  const status = unitStatus(node)
  const readiness = readinessOf(node)
  const ratios = ratiosOf(node)
  const metrics = node.metrics
  const base = baseOf(node)
  const quota = trafficRatio(node)
  const used = trafficUsed(node)
  const offline = offlineSeconds(node)
  const country = countryName(node.country)

  return (
    <aside className="brief" aria-label="阵地简报" data-testid="unit-brief">
      <div className="brief-head">
        <h2>
          阵地简报 <span className="kicker">UNIT BRIEF</span>
        </h2>
        <div className="brief-head-actions">
          <button type="button" className="btn btn-sm" data-variant="ghost" data-icon="only" onClick={onClear} aria-label="取消选中">
            <Close size={13} />
          </button>
        </div>
      </div>

      <section className="brief-section">
        <div>
          <div className="unit-name doc">{label}</div>
          <div className="unit-meta">
            <StatusTag status={status} />
            <RegionTag code={node.country} name={country} />
            {hq ? (
              <Seal tone="brass" size="xs" rotate={-3}>
                指挥中枢
              </Seal>
            ) : null}
          </div>
        </div>

        <div className="unit-readiness">
          <Ring value={readiness} size={58} />
          <div className="unit-readiness-copy">
            <strong>战备值 {readiness}</strong>
            <p>
              {STATUS_LABEL[status]} · {status === "ready" ? "读数正常" : reasonOf(node)}
              {node.online ? "" : offline != null ? ` · 联络中断 ${fmtDuration(offline)}` : ""}
            </p>
          </div>
        </div>

        <div className="unit-meters">
          <Meter label="CPU" value={ratios.cpu} />
          <Meter label="内存" value={ratios.mem} />
          <Meter label="磁盘" value={ratios.disk} />
          <Meter
            label="本月配额"
            value={quota}
            valueText={quota == null ? (node.traffic_limit > 0 ? "—" : "不限") : `${quota.toFixed(0)}%`}
            hint={node.traffic_limit > 0 ? `${fmtBytes(used, base)} / ${fmtBytes(node.traffic_limit, base)}` : undefined}
          />
        </div>
      </section>

      <section className="brief-section">
        <div className="unit-facts">
          <span className="unit-fact">
            <span>下行 RX</span>
            <strong className="tnum">{metrics ? fmtRate(metrics.net_rx, base) : "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>上行 TX</span>
            <strong className="tnum">{metrics ? fmtRate(metrics.net_tx, base) : "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>在线时长</span>
            <strong className="tnum">{metrics ? fmtUptime(metrics.uptime) : "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>距到期</span>
            <strong className="tnum">{node.expires_in == null ? "—" : node.expires_in < 0 ? "已过期" : `${node.expires_in} 天`}</strong>
          </span>
        </div>
        {node.public_remark ? <p className="unit-note">{node.public_remark}</p> : null}
      </section>

      <section className="brief-section">
        <div className="section-title">
          制式 <span className="kicker">SPEC</span>
        </div>
        <div className="unit-facts">
          <span className="unit-fact">
            <span>系统</span>
            <strong>{node.os || "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>内核</span>
            <strong>{node.kernel || "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>CPU</span>
            <strong>{node.cpu_name || "—"}</strong>
          </span>
          <span className="unit-fact">
            <span>核心 / 内存</span>
            <strong>{node.cpu_cores ? `${node.cpu_cores} 核 · ${fmtBytes(node.mem_total, base)}` : "—"}</strong>
          </span>
        </div>
      </section>

      <div className="unit-actions">
        <button type="button" className="btn" data-variant="primary" onClick={() => onOpenDossier(node.id)}>
          调阅档案 <ArrowRight size={13} />
        </button>
        <button type="button" className="btn" onClick={() => onFocus(node.id)}>
          <Target size={13} /> 定位
        </button>
        <button type="button" className="btn" data-variant="ghost" onClick={onClear}>
          取消
        </button>
      </div>
    </aside>
  )
}
