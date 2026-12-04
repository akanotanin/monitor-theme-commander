/**
 * 03 花名册（ROSTER）—— 可排序的密排表格。
 *
 * 表格是「值班时最快的一眼」：一屏把 16 台机器摊开，表头点击排序，行 hover 高亮，
 * 点行/Enter 直接调阅档案。键盘：↑ ↓ 在行间移动焦点，Enter 开档案，Home/End 跳到首尾。
 *
 * 窄屏（<900px）收起为「呼号 / 状态 / CPU / 流量」四列，首列粘住；表格内部横向滚动，
 * 页面本身永远不出现横向滚动条。
 */
import { useMemo, useRef, useState } from "react"
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react"
import { EmptyState } from "../components/EmptyState.tsx"
import { ratioTone } from "../components/Meter.tsx"
import { RegionTag, StatusTag } from "../components/StatusTag.tsx"
import { Search } from "../components/icons.tsx"
import { COUNTRIES } from "../data/countries.ts"
import { offlineSeconds } from "../lib/api.ts"
import { cx } from "../lib/cx.ts"
import {
  expiresInDays,
  fmtBytes,
  fmtDuration,
  fmtRate,
  fmtUptime,
  trafficRatio,
  trafficUsed,
} from "../lib/format.ts"
import {
  STATUS_LABEL,
  STATUS_ORDER,
  ratiosOf,
  readinessOf,
  unitStatus,
  type Ratios,
  type UnitStatus,
} from "../lib/status.ts"
import type { Node } from "../lib/types.ts"

export interface RosterViewProps {
  nodes: Node[]
  allNodes: Node[]
  labelOf: (node: Node) => string
  onOpenDossier: (id: number) => void
  groupFilter: string | null
  onGroupFilter: (group: string | null) => void
  onlyAlerts: boolean
  onOnlyAlerts: () => void
  query: string
  onQuery: (query: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  groups: string[]
}

/* ────────────────────────────── 列定义 ────────────────────────────── */

type SortKey =
  | "id"
  | "name"
  | "group"
  | "region"
  | "status"
  | "readiness"
  | "cpu"
  | "mem"
  | "disk"
  | "load"
  | "rx"
  | "tx"
  | "traffic"
  | "expires"
  | "uptime"

type SortDirection = "asc" | "desc"

interface RosterColumn {
  key: SortKey
  label: string
  latin: string
  /** 窄屏保留的四列之一。 */
  mobile: boolean
  numeric: boolean
  sortValue: (node: Node) => number | string | null
}

const UNGROUPED = "独立阵地"

const COLUMNS: RosterColumn[] = [
  { key: "id", label: "编号", latin: "ID", mobile: false, numeric: true, sortValue: (node) => node.id },
  { key: "name", label: "呼号", latin: "CALLSIGN", mobile: true, numeric: false, sortValue: (node) => node.name },
  {
    key: "group",
    label: "战区",
    latin: "SECTOR",
    mobile: false,
    numeric: false,
    sortValue: (node) => node.group?.trim() || UNGROUPED,
  },
  { key: "region", label: "地域", latin: "REGION", mobile: false, numeric: false, sortValue: (node) => node.country || "" },
  {
    key: "status",
    label: "状态",
    latin: "STATUS",
    mobile: true,
    numeric: false,
    sortValue: (node) => STATUS_ORDER[unitStatus(node)],
  },
  {
    key: "readiness",
    label: "战备值",
    latin: "READY",
    mobile: false,
    numeric: true,
    sortValue: (node) => readinessOf(node),
  },
  { key: "cpu", label: "CPU", latin: "CPU", mobile: true, numeric: true, sortValue: (node) => ratiosOf(node).cpu },
  { key: "mem", label: "内存", latin: "MEM", mobile: false, numeric: true, sortValue: (node) => ratiosOf(node).mem },
  { key: "disk", label: "磁盘", latin: "DISK", mobile: false, numeric: true, sortValue: (node) => ratiosOf(node).disk },
  { key: "load", label: "负载", latin: "LOAD", mobile: false, numeric: true, sortValue: (node) => ratiosOf(node).load },
  { key: "rx", label: "下行", latin: "RX", mobile: false, numeric: true, sortValue: (node) => node.metrics?.net_rx ?? null },
  { key: "tx", label: "上行", latin: "TX", mobile: false, numeric: true, sortValue: (node) => node.metrics?.net_tx ?? null },
  {
    key: "traffic",
    label: "本月流量",
    latin: "TRAFFIC",
    mobile: true,
    numeric: true,
    sortValue: (node) => trafficUsed(node),
  },
  {
    key: "expires",
    label: "到期",
    latin: "EXPIRY",
    mobile: false,
    numeric: true,
    sortValue: (node) => expiresInDays(node),
  },
  {
    key: "uptime",
    label: "在线时长",
    latin: "UPTIME",
    mobile: false,
    numeric: true,
    sortValue: (node) => node.metrics?.uptime ?? null,
  },
]

/** 状态 → 排序权重来自 status.ts，这里只需要一个反向标签。 */
const STATUS_ORDER_OF = (status: UnitStatus): number => STATUS_ORDER[status]

/* ────────────────────────────── 单元格 ────────────────────────────── */

interface RowFacts {
  status: UnitStatus
  ratios: Ratios
  readiness: number
  base: 1000 | 1024
}

function trafficBase(node: Node): 1000 | 1024 {
  return node.traffic_base === 1000 ? 1000 : 1024
}

function countryNameOf(node: Node): string {
  return node.country ? (COUNTRIES[node.country]?.name ?? "") : ""
}

function PercentCell({ value, warn = 75, alert = 90 }: { value: number | null; warn?: number; alert?: number }) {
  const tone = ratioTone(value, warn, alert)
  return (
    <span className="roster-num tnum" data-tone={tone}>
      {value == null ? "—" : `${value.toFixed(1)}%`}
    </span>
  )
}

function renderCell(node: Node, key: SortKey, label: string, facts: RowFacts): ReactNode {
  const metrics = node.metrics
  switch (key) {
    case "id":
      return <span className="mono tnum roster-muted">#{String(node.id).padStart(2, "0")}</span>
    case "name":
      return <span className="roster-callsign">{label}</span>
    case "group":
      return <span className="roster-muted">{node.group?.trim() || UNGROUPED}</span>
    case "region":
      return <RegionTag code={node.country} name={countryNameOf(node)} />
    case "status":
      return (
        <span className="roster-status">
          <StatusTag status={facts.status} />
          <span className="roster-mini-track" aria-hidden="true">
            <i data-status={facts.status} style={{ width: `${facts.readiness}%` }} />
          </span>
        </span>
      )
    case "readiness":
      return (
        <span className="roster-ready tnum" data-status={facts.status}>
          {facts.readiness}
        </span>
      )
    case "cpu":
      return <PercentCell value={facts.ratios.cpu} />
    case "mem":
      return <PercentCell value={facts.ratios.mem} warn={80} alert={90} />
    case "disk":
      return <PercentCell value={facts.ratios.disk} warn={85} alert={90} />
    case "load":
      return (
        <span className="roster-num tnum" title={node.metrics?.load ? `1 分钟负载 ${node.metrics.load[0]}` : undefined}>
          {facts.ratios.load == null ? "—" : facts.ratios.load.toFixed(2)}
        </span>
      )
    case "rx":
      return <span className="roster-num tnum">{metrics ? fmtRate(metrics.net_rx, facts.base) : "—"}</span>
    case "tx":
      return <span className="roster-num tnum">{metrics ? fmtRate(metrics.net_tx, facts.base) : "—"}</span>
    case "traffic": {
      const used = trafficUsed(node)
      const quota = trafficRatio(node)
      const hint = quota == null ? "未设配额" : `配额占用 ${quota.toFixed(1)}%`
      return (
        <span className="roster-num tnum" title={hint}>
          {fmtBytes(used, facts.base)}
        </span>
      )
    }
    case "expires": {
      const days = expiresInDays(node)
      if (days == null) return <span className="roster-num tnum">—</span>
      if (days < 0) return <span className="roster-overdue">已过期</span>
      return <span className="roster-num tnum">{days} 天</span>
    }
    case "uptime": {
      if (node.online) {
        return <span className="roster-num tnum">{metrics ? fmtUptime(metrics.uptime) : "—"}</span>
      }
      const offline = offlineSeconds(node)
      return (
        <span className="roster-num tnum" data-tone="offline">
          {offline == null ? "—" : `中断 ${fmtDuration(offline)}`}
        </span>
      )
    }
    default:
      return null
  }
}

/* ────────────────────────────── 视图 ────────────────────────────── */

export function RosterView({
  nodes,
  allNodes,
  labelOf,
  onOpenDossier,
  groupFilter,
  onGroupFilter,
  onlyAlerts,
  onOnlyAlerts,
  query,
  onQuery,
  searchRef,
  groups,
}: RosterViewProps) {
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDirection }>({ key: "status", dir: "asc" })
  const rowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map())

  const rows = useMemo(() => {
    const list = [...nodes]
    const column = COLUMNS.find((item) => item.key === sort.key) ?? COLUMNS[0]
    list.sort((a, b) => {
      if (sort.key === "status") {
        const diff = STATUS_ORDER_OF(unitStatus(a)) - STATUS_ORDER_OF(unitStatus(b))
        if (diff !== 0) return sort.dir === "asc" ? diff : -diff
        return readinessOf(a) - readinessOf(b)
      }
      const left = column.sortValue(a)
      const right = column.sortValue(b)
      const leftNull = left == null || left === ""
      const rightNull = right == null || right === ""
      if (leftNull || rightNull) {
        if (leftNull && rightNull) return a.id - b.id
        return leftNull ? 1 : -1 // 缺失值永远排最后，不随方向翻转
      }
      const result =
        typeof left === "number" && typeof right === "number"
          ? left - right
          : String(left).localeCompare(String(right), "zh-Hans-CN")
      return (sort.dir === "asc" ? result : -result) || a.id - b.id
    })
    return list
  }, [nodes, sort])

  const alertCount = useMemo(() => allNodes.filter((node) => unitStatus(node) !== "ready").length, [allNodes])
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of allNodes) {
      const name = node.group?.trim() || UNGROUPED
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [allNodes])
  const groupOptions = useMemo(() => {
    const list = [...groups]
    if (allNodes.some((node) => !(node.group?.trim()))) list.push(UNGROUPED)
    return list
  }, [groups, allNodes])
  const hasFilters = Boolean(query.trim()) || groupFilter !== null || onlyAlerts
  const filterKeyOf = (name: string): string => (name === UNGROUPED ? "" : name)

  const focusRow = (index: number) => {
    const target = rows[index]
    if (target) rowRefs.current.get(target.id)?.focus()
  }

  const toggleSort = (key: SortKey) => {
    setSort((current) =>
      current.key === key ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    )
  }

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, index: number, node: Node) => {
    if (event.key === "Enter") {
      event.preventDefault()
      onOpenDossier(node.id)
      return
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      focusRow(index + (event.key === "ArrowDown" ? 1 : -1))
      return
    }
    if (event.key === "Home") {
      event.preventDefault()
      focusRow(0)
      return
    }
    if (event.key === "End") {
      event.preventDefault()
      focusRow(rows.length - 1)
    }
  }

  return (
    <div className="roster-view view-frame" data-testid="view-roster">
      <div className="view-toolbar" data-testid="roster-toolbar">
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
          {groupOptions.map((name) => {
            const key = filterKeyOf(name)
            return (
              <button
                key={name}
                type="button"
                className="chip"
                aria-pressed={groupFilter === key}
                onClick={() => onGroupFilter(groupFilter === key ? null : key)}
              >
                {name}
                <span className="chip-count tnum">{String(groupCounts.get(name) ?? 0).padStart(2, "0")}</span>
              </button>
            )
          })}
          <button
            type="button"
            className="chip"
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
            显示 {rows.length} / {allNodes.length}
          </span>
        </div>
      </div>

      <div className="roster-sheet">
        {rows.length === 0 ? (
          <EmptyState
            title="没有符合条件的阵地"
            hint={hasFilters ? "调整战区 / 搜索 / 只看异常，或清除筛选后重新检索。" : "待探针接入后入册。"}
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
          <div className="roster-scroll">
            <table className="roster-table">
              <caption className="sr-only">
                花名册：当前筛选下共 {rows.length} 处阵地。表头可点击排序，行可点击或按 Enter 调阅档案。
              </caption>
              <thead>
                <tr>
                  {COLUMNS.map((column) => {
                    const active = sort.key === column.key
                    return (
                      <th
                        key={column.key}
                        scope="col"
                        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                        className={cx(
                          "roster-th",
                          column.mobile ? "col-mobile" : "col-opt",
                          column.key === "name" && "roster-col-name",
                          column.numeric && "roster-th-num",
                        )}
                      >
                        <button
                          type="button"
                          className={cx("roster-sort-button", active && "is-active")}
                          onClick={() => toggleSort(column.key)}
                        >
                          <span className="roster-th-label">{column.label}</span>
                          <span className="roster-th-latin" aria-hidden="true">
                            {column.latin}
                          </span>
                          <span className="roster-sort-mark" aria-hidden="true">
                            {active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
                          </span>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((node, index) => {
                  const facts: RowFacts = {
                    status: unitStatus(node),
                    ratios: ratiosOf(node),
                    readiness: readinessOf(node),
                    base: trafficBase(node),
                  }
                  const label = labelOf(node)
                  return (
                    <tr
                      key={node.id}
                      ref={(element) => {
                        if (element) rowRefs.current.set(node.id, element)
                        else rowRefs.current.delete(node.id)
                      }}
                      className="roster-row"
                      data-status={facts.status}
                      tabIndex={0}
                      aria-label={`${label}，${STATUS_LABEL[facts.status]}，战备值 ${facts.readiness}；按 Enter 调阅档案`}
                      onClick={() => onOpenDossier(node.id)}
                      onKeyDown={(event) => handleRowKeyDown(event, index, node)}
                    >
                      {COLUMNS.map((column) => (
                        <td
                          key={column.key}
                          className={cx(
                            "roster-td",
                            column.mobile ? "col-mobile" : "col-opt",
                            column.numeric && "roster-td-num",
                            column.key === "name" && "roster-col-name",
                          )}
                        >
                          {renderCell(node, column.key, label, facts)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="view-hint">
        表头点击排序（默认按状态危险度与战备值升序）；↑ ↓ 移动焦点，Enter 调阅档案。
      </p>
    </div>
  )
}
