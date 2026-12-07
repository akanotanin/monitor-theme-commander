/**
 * 01 沙盘：命令条 + 地图桌 + 右侧态势简报 + 点名浮层。
 *
 * 这一层负责把「筛选 / 选中 / 点名 / 地图视图」四件事接起来；地图视图状态
 * （scale/tx/ty）由 useMapView 持有，尺寸由 MapSurface 量出来传上来。
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type { RefObject } from "react"
import { AlertTriangle, Search, Target } from "../components/icons.tsx"
import { cx } from "../lib/cx.ts"
import { COUNTRIES } from "../data/countries.ts"
import type { Node } from "../lib/types.ts"
import { useMapView } from "../sitmap/useMapView.ts"
import { MapSurface } from "../sitmap/MapSurface.tsx"
import { RollCallOverlay } from "../sitmap/RollCall.tsx"
import { BriefSummary, BriefUnit } from "../sitmap/UnitBrief.tsx"
import type { RollCallState } from "../lib/rollcall.ts"
import { groupFilterKey, type Defcon, type FleetStats, type GroupStat } from "../lib/status.ts"
import type { Size } from "../lib/projection.ts"
import type { Motion } from "../lib/settings.ts"

export interface SitmapViewProps {
  /** 筛选后的阵地（地图与简报里的「显示」）。 */
  nodes: Node[]
  /** 全量阵地（摘要统计、战备等级、战区列表用）。 */
  allNodes: Node[]
  stats: FleetStats
  defcon: Defcon
  groups: GroupStat[]
  counts: { total: number; offline: number; attention: number; critical: number }
  skin: "night" | "paper"
  motion: Motion
  groupFilter: string | null
  onGroupFilter: (group: string | null) => void
  onlyAlerts: boolean
  onOnlyAlerts: () => void
  query: string
  onQuery: (query: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  selectedId: number | null
  onSelect: (id: number | null) => void
  onOpenDossier: (id: number) => void
  labelOf: (node: Node) => string
  hqName: string
  roll: RollCallState
  onRollStart: () => void
  onRollCancel: () => void
  onRollDismiss: () => void
  /** 最近一次健康帧的时刻。 */
  syncAt: number
  /** 「在地图上定位」请求：at 变化就聚焦一次（从档案/花名册跳过来时）。 */
  focusRequest: { id: number; at: number } | null
}

export function SitmapView({
  nodes,
  allNodes,
  stats,
  defcon,
  groups,
  counts,
  skin,
  motion,
  groupFilter,
  onGroupFilter,
  onlyAlerts,
  onOnlyAlerts,
  query,
  onQuery,
  searchRef,
  selectedId,
  onSelect,
  onOpenDossier,
  labelOf,
  hqName,
  roll,
  onRollStart,
  onRollCancel,
  onRollDismiss,
  syncAt,
  focusRequest,
}: SitmapViewProps) {
  const [size, setSize] = useState<Size>({ w: 0, h: 0 })
  const map = useMapView(size)
  const selected = selectedId == null ? null : (allNodes.find((node) => node.id === selectedId) ?? null)
  const hqId = hqName ? (allNodes.find((node) => node.name === hqName)?.id ?? null) : null
  const briefRef = useRef<HTMLDivElement | null>(null)

  // 选中后把简报带到视线里（窄屏时它在地图下面）
  useEffect(() => {
    if (selected && window.matchMedia("(max-width: 1200px)").matches) {
      briefRef.current?.scrollIntoView({ block: "nearest", behavior: motion === "full" ? "smooth" : "auto" })
    }
  }, [selected, motion])

  const focusNode = useCallback(
    (id: number) => {
      const node = allNodes.find((item) => item.id === id)
      if (!node) return
      const country = node.country ? COUNTRIES[node.country.toUpperCase()] : undefined
      if (country) map.focus(country.lon, country.lat, 2.3)
      onSelect(id)
    },
    [allNodes, map, onSelect],
  )

  // 外部（档案「在地图上定位」、花名册）发来的定位请求：at 变了才执行一次
  const lastFocusAt = useRef(0)
  const focusNodeRef = useRef(focusNode)
  focusNodeRef.current = focusNode
  useEffect(() => {
    if (!focusRequest || focusRequest.at === lastFocusAt.current) return
    lastFocusAt.current = focusRequest.at
    focusNodeRef.current(focusRequest.id)
  }, [focusRequest])

  const alertChip = counts.attention + counts.critical + counts.offline

  return (
    <div className="sitmap-view" data-testid="view-sitmap">
      <div className="sitmap-main">
        <div className="command-bar" data-testid="command-bar">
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
            {groups.map((group) => (
              <button
                key={group.name}
                type="button"
                className="chip"
                aria-pressed={groupFilter === groupFilterKey(group.name)}
                onClick={() => onGroupFilter(groupFilter === groupFilterKey(group.name) ? null : groupFilterKey(group.name))}
              >
                {group.name}
                <span className="chip-count tnum">{String(group.total).padStart(2, "0")}</span>
              </button>
            ))}
          </div>

          {/* 告警筛选钉在滚动区外：窄屏上 5 个战区 chip 会把它推出屏外。 */}
          <button
            type="button"
            className="chip command-alert"
            data-tone={alertChip > 0 ? "alert" : undefined}
            aria-pressed={onlyAlerts}
            onClick={onOnlyAlerts}
          >
            <AlertTriangle size={11} />
            只看异常 <span className="chip-count tnum">{String(alertChip).padStart(2, "0")}</span>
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

          <div className="command-actions">
            <span className="view-toolbar-meta" style={{ marginLeft: 0 }}>
              <span className="tnum">
                显示 {nodes.length} / {allNodes.length}
              </span>
            </span>
            <button type="button" className="btn" onClick={() => map.reset()} title="重置视角">
              <Target size={13} /> 复位
            </button>
            <button
              type="button"
              className="btn"
              data-variant="primary"
              onClick={onRollStart}
              data-testid="rollcall-button"
              disabled={nodes.length === 0}
            >
              点名 <span className="kbd" style={{ borderColor: "color-mix(in srgb, var(--brass-ink) 40%, transparent)", color: "inherit" }}>R</span>
            </button>
          </div>
        </div>

        <MapSurface
          nodes={nodes}
          skin={skin}
          labelOf={labelOf}
          size={size}
          onSize={setSize}
          view={map.view}
          dragging={map.dragging}
          stageRef={map.stageRef}
          handlers={map.handlers}
          selectedId={selectedId}
          hqId={hqId}
          rollCurrentId={roll.phase === "running" ? roll.currentId : null}
          onSelect={(id) => onSelect(selectedId === id ? null : id)}
          onOpenDossier={onOpenDossier}
          onZoomBy={(factor) => map.zoomBy(factor)}
          onResetView={map.reset}
          syncAt={syncAt}
          overlay={
            <>
              <RollCallOverlay state={roll} onDismiss={onRollDismiss} onCancel={onRollCancel} />
              {/* 筛选后 0 处阵地：地图上不会再有图钉，得明确说一句「是筛没了，不是加载失败」。 */}
              {nodes.length === 0 && allNodes.length > 0 ? (
                <div className="sitmap-filter-empty" role="status">
                  <span className="kicker">NO MATCH</span>
                  <p className="doc">当前筛选下没有阵地</p>
                  <button
                    type="button"
                    className="btn"
                    data-size="sm"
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
            </>
          }
        />
      </div>

      <div ref={briefRef} className={cx("brief-slot")} data-testid="brief">
        {selected ? (
          <BriefUnit
            node={selected}
            label={labelOf(selected)}
            hq={selected.id === hqId}
            onOpenDossier={onOpenDossier}
            onFocus={focusNode}
            onClear={() => onSelect(null)}
          />
        ) : (
          <BriefSummary
            stats={stats}
            defcon={defcon}
            groups={groups}
            onGroup={(group) => onGroupFilter(groupFilter === groupFilterKey(group) ? null : groupFilterKey(group))}
            onAlerts={onOnlyAlerts}
          />
        )}
      </div>
    </div>
  )
}
