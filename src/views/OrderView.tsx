/**
 * 02 编成（OOB / ORDER OF BATTLE）—— 按战区编组的阵地卡。
 *
 * 这是指挥所的「花名册台账」：先看战区，再看每组的状态分布，最后落到单台阵地。
 * 规则全部来自 src/lib/status.ts（状态词、战备值、分组）与 format.ts（读数口径），
 * 这一层只负责排版与交互，不重新发明任何数字。
 *
 * 交互：单击卡片选中（高亮），双击或「档案 ↳」打开单机档案；键盘 Enter 开档案、
 * Space 切换选中。卡片本身可聚焦，档案按钮是独立的真按钮（Tab 可达）。
 */
import { useMemo } from "react"
import type { RefObject } from "react"
import { EmptyState } from "../components/EmptyState.tsx"
import { Meter } from "../components/Meter.tsx"
import { Ring } from "../components/Ring.tsx"
import { Seal } from "../components/Seal.tsx"
import { RegionTag, StatusTag } from "../components/StatusTag.tsx"
import { ArrowRight, Flag, Search } from "../components/icons.tsx"
import { COUNTRIES } from "../data/countries.ts"
import { offlineSeconds } from "../lib/api.ts"
import { cx } from "../lib/cx.ts"
import { expiresInDays, fmtDuration, fmtRate, fmtUptime, trafficBase } from "../lib/format.ts"
import {
  STATUS_LABEL,
  UNGROUPED_LABEL,
  groupFilterKey,
  filterGroupsOf,
  groupStatsOf,
  ratiosOf,
  readinessOf,
  unitStatus,
  type GroupStat,
} from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

export interface OrderViewProps {
  /** 筛选后的阵地。 */
  nodes: Node[]
  /** 全量阵地（战区计数用）。 */
  allNodes: Node[]
  groups: GroupStat[]
  labelOf: (node: Node) => string
  selectedId: number | null
  onSelect: (id: number | null) => void
  onOpenDossier: (id: number) => void
  groupFilter: string | null
  onGroupFilter: (group: string | null) => void
  onlyAlerts: boolean
  onOnlyAlerts: () => void
  query: string
  onQuery: (query: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  hqName: string
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

function countryNameOf(code: string): string {
  return code ? (COUNTRIES[code]?.name ?? "") : ""
}

/** 编成里「无分组」这个桶的显示名与筛选键（App 的筛选键是空串）。 */
const UNGROUPED = UNGROUPED_LABEL
const filterKeyOf = groupFilterKey

interface GroupBlock {
  name: string
  nodes: Node[]
  stat: GroupStat | null
  rx: number
  tx: number
  alerts: number
  /** 组内速率的显示进制（组里全 1000 才是 1000）。 */
  base: 1000 | 1024
}

/* ────────────────────────────── 卡片 ────────────────────────────── */

interface OrderCardProps {
  node: Node
  label: string
  hq: boolean
  selected: boolean
  onSelect: (id: number | null) => void
  onOpenDossier: (id: number) => void
}

function OrderCard({ node, label, hq, selected, onSelect, onOpenDossier }: OrderCardProps) {
  const status = unitStatus(node)
  const ratios = ratiosOf(node)
  const readiness = readinessOf(node)
  const base = trafficBase(node)
  const metrics = node.metrics
  const country = countryNameOf(node.country)
  const offline = offlineSeconds(node)
  const expires = expiresInDays(node)
  const flagged = status === "critical" || status === "offline"

  const open = () => onOpenDossier(node.id)
  const isButton = (event: { target: EventTarget }) =>
    event.target instanceof HTMLElement && Boolean(event.target.closest("button"))

  return (
    // 卡片是「可选中 + 可双击开档案」的容器，键盘给了等价的 Enter / Space；
    // 真正的按钮（档案 ↳）在卡片底部，保证 Tab 顺序里有一个标准动作。
    <article
      className={cx("oob-card", selected && "oob-card-selected")}
      data-status={status}
      data-selected={selected ? "true" : "false"}
      tabIndex={0}
      aria-label={`${label}，${STATUS_LABEL[status]}，战备值 ${readiness}`}
      onClick={(event) => {
        if (isButton(event)) return
        onSelect(selected ? null : node.id)
      }}
      onDoubleClick={(event) => {
        if (isButton(event)) return
        open()
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          open()
        } else if (event.key === " ") {
          event.preventDefault()
          onSelect(selected ? null : node.id)
        }
      }}
    >
      <span className="oob-card-rule" aria-hidden="true" />
      {flagged ? (
        <span className="oob-flag" data-kind={status}>
          <Flag size={10} />
          {STATUS_LABEL[status]}
        </span>
      ) : null}

      <header className="oob-card-head">
        <div className="oob-card-title">
          <h3 className="oob-name doc">{label}</h3>
          <span className="oob-code mono tnum">#{String(node.id).padStart(2, "0")}</span>
          {hq ? (
            <Seal tone="brass" size="xs" rotate={-3}>
              指挥中枢
            </Seal>
          ) : null}
        </div>
        <RegionTag code={node.country} name={country} />
      </header>

      <div className="oob-readout">
        <Ring value={readiness} size={50} />
        <div className="oob-meters">
          <Meter compact label="CPU" value={ratios.cpu} />
          <Meter compact label="内存" value={ratios.mem} />
          <Meter compact label="磁盘" value={ratios.disk} />
        </div>
      </div>

      <ul className="oob-facts">
        <li>
          <span>下行 RX</span>
          <strong className="tnum">{metrics ? fmtRate(metrics.net_rx, base) : "—"}</strong>
        </li>
        <li>
          <span>上行 TX</span>
          <strong className="tnum">{metrics ? fmtRate(metrics.net_tx, base) : "—"}</strong>
        </li>
        <li>
          <span>{node.online ? "在线时长" : "联络中断"}</span>
          <strong className="tnum">
            {node.online
              ? metrics
                ? fmtUptime(metrics.uptime)
                : "—"
              : offline == null
                ? "—"
                : fmtDuration(offline)}
          </strong>
        </li>
        <li>
          <span>距到期</span>
          <strong className="tnum">
            {expires == null ? "—" : expires < 0 ? "已过期" : `${expires} 天`}
          </strong>
        </li>
      </ul>

      <footer className="oob-card-foot">
        <StatusTag status={status} />
        <span className="oob-card-readiness mono">战备 {readiness}</span>
        <button
          type="button"
          className="btn oob-archive"
          data-size="sm"
          onClick={(event) => {
            event.stopPropagation()
            open()
          }}
          aria-label={`调阅 ${label} 的档案`}
        >
          档案 <ArrowRight size={12} />
        </button>
      </footer>
    </article>
  )
}

/* ────────────────────────────── 视图 ────────────────────────────── */

export function OrderView({
  nodes,
  allNodes,
  groups,
  labelOf,
  selectedId,
  onSelect,
  onOpenDossier,
  groupFilter,
  onGroupFilter,
  onlyAlerts,
  onOnlyAlerts,
  query,
  onQuery,
  searchRef,
  hqName,
}: OrderViewProps) {
  /** 筛选后的阵地按战区归桶；空组不渲染（筛选后没有阵地的战区整块消失）。 */
  const blocks = useMemo<GroupBlock[]>(() => {
    const order = new Map<string, number>()
    groups.forEach((group, index) => order.set(group.name, index))
    const buckets = new Map<string, Node[]>()
    for (const node of nodes) {
      const name = node.group?.trim() || UNGROUPED
      const list = buckets.get(name)
      if (list) list.push(node)
      else buckets.set(name, [node])
    }
    const stats = new Map(groupStatsOf(nodes).map((stat) => [stat.name, stat]))
    const result: GroupBlock[] = []
    for (const [name, list] of buckets) {
      let rx = 0
      let tx = 0
      let alerts = 0
      for (const node of list) {
        if (node.online && node.metrics) {
          rx += node.metrics.net_rx
          tx += node.metrics.net_tx
        }
        if (unitStatus(node) !== "ready") alerts += 1
      }
      // 组内显示进制：只有组里所有与 hub 一致的节点都用 1000 时才用 1000，混编时退回 1024。
      const allKm = list.every((node) => trafficBase(node) === 1000)
      result.push({ name, nodes: list, stat: stats.get(name) ?? null, rx, tx, alerts, base: allKm ? 1000 : 1024 })
    }
    // 战区顺序 = 后台排序（props.groups 的顺序）；同时出现的桶按名字兜底排序。
    result.sort((a, b) => (order.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.name) ?? Number.MAX_SAFE_INTEGER))
    return result
  }, [nodes, groups])

  const alertCount = useMemo(() => allNodes.filter((node) => unitStatus(node) !== "ready").length, [allNodes])
  const hasFilters = Boolean(query.trim()) || groupFilter !== null || onlyAlerts
  /** 筛选条：真实战区 + 「独立阵地」；计数按全量算（与花名册同一份口径）。 */
  const filterChips = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of allNodes) {
      const name = node.group?.trim() || UNGROUPED
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return filterGroupsOf(allNodes).map((name) => ({ name, total: counts.get(name) ?? 0 }))
  }, [allNodes])

  return (
    <div className="oob-view view-frame" data-testid="view-oob">
      <div className="view-toolbar" data-testid="oob-toolbar">
        <div className="command-filters">
          <div className="command-groups" role="group" aria-label="按战区筛选">
          <button
            type="button"
            className="chip"
            aria-pressed={groupFilter === null && !onlyAlerts}
            onClick={() => {
              onGroupFilter(null)
              if (onlyAlerts) onOnlyAlerts()
            }}
          >
            全部战区 <span className="chip-count tnum">{String(allNodes.length).padStart(2, "0")}</span>
          </button>
          {filterChips.map((group) => {
            const key = filterKeyOf(group.name)
            return (
              <button
                key={group.name}
                type="button"
                className="chip"
                aria-pressed={groupFilter === key}
                onClick={() => onGroupFilter(groupFilter === key ? null : key)}
              >
                {group.name}
                <span className="chip-count tnum">{String(group.total).padStart(2, "0")}</span>
              </button>
            )
          })}
        </div>

        {/* 告警筛选钉在滚动区外：窄屏上战区 chip 会把它推出屏外。 */}
        <button
          type="button"
          className="chip command-alert"
          data-tone={alertCount > 0 ? "alert" : undefined}
          aria-pressed={onlyAlerts}
          onClick={onOnlyAlerts}
        >
          <i className="view-alert-dot" aria-hidden="true" />
          只看异常 <span className="chip-count tnum">{String(alertCount).padStart(2, "0")}</span>
        </button>
        </div>

        <label className="field command-search">
          <Search size={13} />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="搜索呼号 / 战区 / 国家"
            aria-label="搜索阵地"
            data-testid="search-input"
          />
          <kbd className="kbd">/</kbd>
        </label>

        <div className="view-toolbar-meta">
          <span className="tnum">
            显示 {nodes.length} / {allNodes.length}
          </span>
        </div>
      </div>

      <div className="view-scroll oob-scroll">
        {nodes.length === 0 ? (
          <EmptyState
            title="没有符合条件的阵地"
            hint={hasFilters ? "调整战区 / 搜索 / 只看异常，或清除筛选后重新编成。" : "待探针接入后编成。"}
          >
            {hasFilters ? (
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onGroupFilter(null)
                    onQuery("")
                    if (onlyAlerts) onOnlyAlerts()
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : null}
          </EmptyState>
        ) : (
          <>
            {blocks.map((block) => (
              <section className="oob-group" key={block.name} aria-label={`战区 ${block.name}`}>
                <header className="oob-group-head">
                  <div className="oob-group-title">
                    <span className="kicker">SECTOR · {String(block.nodes.length).padStart(2, "0")} POS</span>
                    <h3 className="doc">{block.name}</h3>
                  </div>
                  <dl className="oob-group-stats">
                    <div>
                      <dt>阵地</dt>
                      <dd className="tnum">{block.nodes.length}</dd>
                    </div>
                    <div>
                      <dt>平均战备</dt>
                      <dd className="tnum">{block.stat ? block.stat.readiness : "—"}</dd>
                    </div>
                    <div>
                      <dt>合计下行</dt>
                      <dd className="tnum">{fmtRate(block.rx, block.base)}</dd>
                    </div>
                    <div>
                      <dt>合计上行</dt>
                      <dd className="tnum">{fmtRate(block.tx, block.base)}</dd>
                    </div>
                    <div>
                      <dt>告警</dt>
                      <dd className="tnum" data-tone={block.alerts > 0 ? "alert" : "ready"}>
                        {block.alerts}
                      </dd>
                    </div>
                  </dl>
                </header>
                <div className="oob-grid">
                  {block.nodes.map((node) => (
                    <OrderCard
                      key={node.id}
                      node={node}
                      label={labelOf(node)}
                      hq={hqName !== "" && node.name === hqName}
                      selected={selectedId === node.id}
                      onSelect={onSelect}
                      onOpenDossier={onOpenDossier}
                    />
                  ))}
                </div>
              </section>
            ))}
            <p className="view-hint">
              单击卡片选中阵地，双击卡片或「档案 ↳」调阅单机档案；未编组的阵地归入「{UNGROUPED}」。
            </p>
          </>
        )}
      </div>
    </div>
  )
}
