/**
 * 指挥所外壳：一条数据链（useLiveNodes）+ 一份站点设置 + 一本值更簿，
 * 把四个视图、点名、档案和访客偏好接起来。所有派生数字都从同一份快照算。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AppNav } from "./app/AppNav.tsx"
import { ClosedNotice } from "./app/ClosedNotice.tsx"
import { Header } from "./app/Header.tsx"
import { SettingsSheet } from "./app/SettingsSheet.tsx"
import { Ticker } from "./app/Ticker.tsx"
import { WatchLogSheet, WatchLogStrip } from "./app/WatchLog.tsx"
import { CHANNEL_LATIN, CHANNEL_ZH, channelAnnouncement } from "./app/channelLabel.ts"
import { VIEWS } from "./app/viewMeta.ts"
import { EmptyState, LoadingNotice } from "./components/EmptyState.tsx"
import { COUNTRIES } from "./data/countries.ts"
import { isTypingTarget } from "./lib/cx.ts"
import { useLiveNodes } from "./lib/live.ts"
import { useFleetLog, useWatchLog } from "./lib/log.ts"
import { useSiteMeta } from "./lib/meta.ts"
import { useRollCall } from "./lib/rollcall.ts"
import {
  alertsOf,
  callSignsOf,
  defconOf,
  displayNameOf,
  fleetStatsOf,
  groupStatsOf,
  groupsOf,
  matchesQuery,
  unitStatus,
} from "./lib/status.ts"
import {
  applySkinToDom,
  readVisitorPrefs,
  useResolvedMotion,
  useResolvedSkin,
  useSettings,
  writeVisitorPrefs,
  type MotionMode,
  type SkinMode,
  type ViewId,
} from "./lib/settings.ts"
import type { Node } from "./lib/types.ts"
import { Dossier } from "./views/Dossier.tsx"
import { OrderView } from "./views/OrderView.tsx"
import { RosterView } from "./views/RosterView.tsx"
import { SitmapView } from "./views/SitmapView.tsx"
import { SitrepView, type RateSample } from "./views/SitrepView.tsx"

/** 战报里机群速率的采样上限（2s 一帧 × 90 ≈ 3 分钟）。 */
const RATE_SAMPLE_LIMIT = 90

export default function App() {
  // ── 数据与站点 ────────────────────────────────────────────────
  const { nodes, channel, lastFrameAt, error, closed, refresh } = useLiveNodes()
  const { meta } = useSiteMeta()
  const { settings, loading: settingsLoading } = useSettings()

  // ── 皮肤与动效：站点默认 + 访客本机覆盖 ────────────────────────
  const [visitorSkin, setVisitorSkin] = useState<SkinMode | null>(() => readVisitorPrefs().skin)
  const [visitorMotion, setVisitorMotion] = useState<MotionMode | null>(() => readVisitorPrefs().motion)
  const skin = useResolvedSkin(settings.defaultSkin, visitorSkin ?? undefined)
  const motion = useResolvedMotion(settings.motion, visitorMotion ?? undefined)

  useEffect(() => {
    // 站点设置还没回来时先别动 DOM：首帧内联脚本已经按上次的皮肤挂好了，
    // 这时按 DEFAULTS 重新落一次会在「站点默认=paper」的站上闪一帧夜战。
    if (settingsLoading) return
    applySkinToDom(skin)
  }, [skin, settingsLoading])

  useEffect(() => {
    document.documentElement.dataset.motion = motion
  }, [motion])

  // ── 视图与筛选 ────────────────────────────────────────────────
  const [view, setView] = useState<ViewId | null>(null)
  useEffect(() => {
    setView((current) => current ?? settings.defaultView)
  }, [settings.defaultView])
  const activeView: ViewId = view ?? settings.defaultView

  const [query, setQuery] = useState("")
  const [groupFilter, setGroupFilter] = useState<string | null>(null)
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [dossierId, setDossierId] = useState<number | null>(null)
  const [focusRequest, setFocusRequest] = useState<{ id: number; at: number } | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [announcement, setAnnouncement] = useState("")
  const searchRef = useRef<HTMLInputElement | null>(null)

  const all = useMemo(() => nodes ?? [], [nodes])
  const stats = useMemo(() => fleetStatsOf(all), [all])
  const defcon = useMemo(() => defconOf(all), [all])
  const regionStats = useMemo(() => groupStatsOf(all), [all])
  const groupNames = useMemo(() => groupsOf(all), [all])
  const alertCount = useMemo(() => alertsOf(all).length, [all])

  const filtered = useMemo(() => {
    let list = all
    if (onlyAlerts) list = list.filter((node) => unitStatus(node) !== "ready")
    if (groupFilter != null) list = list.filter((node) => (node.group?.trim() || "") === groupFilter)
    if (query.trim()) list = list.filter((node) => matchesQuery(node, query, COUNTRIES[node.country]?.name ?? ""))
    return list
  }, [all, onlyAlerts, groupFilter, query])

  // ── 隐私代号与显示名 ──────────────────────────────────────────
  const signs = useMemo(() => callSignsOf(all), [all])
  const authed = meta?.authed ?? false
  const labelOf = useCallback(
    (node: Node) => displayNameOf(node, { privacy: settings.privacy, authed, signs }),
    [settings.privacy, authed, signs],
  )

  // ── 值更簿与点名 ──────────────────────────────────────────────
  const watchLog = useWatchLog()
  useFleetLog(nodes, labelOf, watchLog.append)
  const roll = useRollCall(filtered, { nameOf: labelOf, instant: motion === "calm" })
  const { state: rollState, start: startRoll, cancel: cancelRoll, dismiss: dismissRoll } = roll

  const loggedRollPhase = useRef(rollState.phase)
  useEffect(() => {
    if (rollState.phase === loggedRollPhase.current) return
    loggedRollPhase.current = rollState.phase
    if (rollState.phase === "done") {
      const absent = rollState.entries.filter((entry) => !entry.present)
      watchLog.append({
        kind: "rollcall",
        text: `点名完毕 · 实到 ${rollState.present}/${rollState.total}${absent.length > 0 ? ` · 缺勤 ${absent.map((entry) => entry.name).join("、")}` : ""}`,
      })
    } else if (rollState.phase === "cancelled") {
      watchLog.append({ kind: "rollcall", text: "点名中止" })
    }
  }, [rollState, watchLog])

  useEffect(() => {
    if (rollState.phase !== "done" && rollState.phase !== "cancelled") return
    const timer = window.setTimeout(dismissRoll, rollState.phase === "done" ? 9000 : 4000)
    return () => window.clearTimeout(timer)
  }, [rollState.phase, dismissRoll])

  // ── 链路状态进值更簿 + 读屏播报 ────────────────────────────────
  const previousChannel = useRef(channel)
  /** 第一次进入 LIVE 之前不记「轮询降级」：那是启动期正常的 HTTP 首帧，不是故障。 */
  const everLive = useRef(false)
  useEffect(() => {
    const previous = previousChannel.current
    if (previous === channel) return
    previousChannel.current = channel
    const announcementText = channelAnnouncement(channel)
    if (announcementText) setAnnouncement(announcementText)
    if (channel === "live" && !everLive.current) {
      everLive.current = true
      return // 首帧建立已经有「指挥链路建立」那一条了
    }
    if (!everLive.current) return
    watchLog.append({ kind: "link", text: `${CHANNEL_LATIN[channel]} · ${CHANNEL_ZH[channel]}` })
  }, [channel, watchLog])

  // 站名进来时记一笔（同时也是标题接管的时机，meta.ts 自己做）
  const metaLogged = useRef(false)
  useEffect(() => {
    if (!meta || metaLogged.current) return
    metaLogged.current = true
    watchLog.append({ kind: "system", text: `值守站点：${meta.site_name}${meta.history_days ? ` · 历史档案 ${meta.history_days} 天` : ""}` })
  }, [meta, watchLog])

  // ── 战报用的机群速率采样 ──────────────────────────────────────
  const [rateSamples, setRateSamples] = useState<RateSample[]>([])
  useEffect(() => {
    if (nodes === null) return
    const sample: RateSample = { at: Date.now(), rx: stats.rx, tx: stats.tx }
    setRateSamples((previous) => {
      const next = previous.length >= RATE_SAMPLE_LIMIT ? previous.slice(previous.length - RATE_SAMPLE_LIMIT + 1) : [...previous]
      next.push(sample)
      return next
    })
  }, [stats, nodes])

  // ── 秒针（时钟） ──────────────────────────────────────────────
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  // ── 操作 ──────────────────────────────────────────────────────
  const openDossier = useCallback((id: number) => {
    setSelectedId(id)
    setDossierId(id)
  }, [])

  const locate = useCallback((id: number) => {
    setDossierId(null)
    setSelectedId(id)
    setView("sitmap")
    setFocusRequest({ id, at: Date.now() })
  }, [])

  const toggleAlerts = useCallback(() => {
    setOnlyAlerts((current) => !current)
  }, [])

  const handleSkin = useCallback(
    (mode: SkinMode) => {
      setVisitorSkin(mode)
      writeVisitorPrefs({ skin: mode })
      watchLog.append({ kind: "system", text: `外观：${mode === "night" ? "夜战" : mode === "paper" ? "晨图" : "跟随系统"}` })
    },
    [watchLog],
  )

  const handleMotion = useCallback(
    (mode: MotionMode) => {
      setVisitorMotion(mode)
      writeVisitorPrefs({ motion: mode })
      watchLog.append({ kind: "system", text: `动效：${mode === "full" ? "完整" : mode === "calm" ? "克制" : "跟随系统"}` })
    },
    [watchLog],
  )

  const resetPrefs = useCallback(() => {
    setVisitorSkin(null)
    setVisitorMotion(null)
    writeVisitorPrefs({ skin: null, motion: null })
    watchLog.append({ kind: "system", text: "显示偏好已恢复为站点默认" })
  }, [watchLog])

  // 档案里的节点消失（重新编成）就收起档案
  const dossierNode = dossierId == null ? null : (all.find((node) => node.id === dossierId) ?? null)
  useEffect(() => {
    if (dossierId != null && dossierNode === null) setDossierId(null)
  }, [dossierId, dossierNode])

  // ── 全局快捷键 ────────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const typing = isTypingTarget(event.target)
      if (event.key === "Escape") {
        if (typing) {
          ;(event.target as HTMLElement).blur()
          return
        }
        if (dossierId != null) {
          setDossierId(null)
          return
        }
        if (rollState.phase === "done" || rollState.phase === "cancelled") {
          dismissRoll()
          return
        }
        if (selectedId != null) {
          setSelectedId(null)
          return
        }
        if (searchRef.current && document.activeElement === searchRef.current) {
          searchRef.current.blur()
        }
        return
      }
      if (typing) return
      if (event.key === "/") {
        event.preventDefault()
        setView("sitmap")
        window.requestAnimationFrame(() => searchRef.current?.focus())
        return
      }
      if (event.key === "r" || event.key === "R") {
        event.preventDefault()
        if (rollState.phase !== "running") startRoll()
        return
      }
      const digit = Number.parseInt(event.key, 10)
      if (digit >= 1 && digit <= VIEWS.length) {
        event.preventDefault()
        setView(VIEWS[digit - 1].id)
        return
      }
      if (event.key === "Enter" && selectedId != null) {
        event.preventDefault()
        openDossier(selectedId)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [dismissRoll, dossierId, openDossier, rollState.phase, selectedId, startRoll])

  // 数据层暴露了一个未被 UI 用到的刷新入口：留一个手动重连的入口（设置面板底部）
  const refreshLink = useCallback(() => {
    refresh()
    watchLog.append({ kind: "link", text: "手动重连指挥链路" })
  }, [refresh, watchLog])

  const siteName = meta?.site_name ?? "指挥所"
  const searching = !nodes && !closed

  return (
    <div className="app">
      <h1 className="sr-only">
        {siteName} · COMMANDER 战情指挥所
      </h1>
      <Header
        siteName={siteName}
        view={activeView}
        onView={setView}
        channel={channel}
        defcon={defcon}
        online={stats.counts.online}
        total={stats.counts.total}
        alertCount={alertCount}
        alertsActive={onlyAlerts}
        onAlerts={toggleAlerts}
        onSettings={() => setSettingsOpen(true)}
        now={now}
      />
      <Ticker latest={watchLog.latest} channel={channel} frameAt={lastFrameAt} now={now} />

      <main id="main" className="app-body">
        {closed ? (
          <ClosedNotice siteName={meta?.site_name ?? ""} />
        ) : searching ? (
          <LoadingNotice hint={error ? `链路异常：${error}` : "正在向 hub 请求阵地遥测"} />
        ) : all.length === 0 ? (
          <EmptyState
            title="暂无阵地入列"
            hint="hub 里还没有公开节点。站长在后台添加节点并选择公开后，这里会出现第一枚图钉。"
          >
            <button type="button" className="btn" onClick={refreshLink}>
              重新联络
            </button>
          </EmptyState>
        ) : (
          <>
            <section className="app-view" hidden={activeView !== "sitmap"} data-view="sitmap">
              <SitmapView
                nodes={filtered}
                allNodes={all}
                stats={stats}
                defcon={defcon}
                groups={regionStats}
                counts={stats.counts}
                skin={skin}
                motion={motion}
                groupFilter={groupFilter}
                onGroupFilter={setGroupFilter}
                onlyAlerts={onlyAlerts}
                onOnlyAlerts={toggleAlerts}
                query={query}
                onQuery={setQuery}
                searchRef={searchRef}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onOpenDossier={openDossier}
                labelOf={labelOf}
                hqName={settings.hubNode}
                roll={rollState}
                onRollStart={startRoll}
                onRollCancel={cancelRoll}
                onRollDismiss={dismissRoll}
                syncAt={lastFrameAt}
                focusRequest={focusRequest}
              />
            </section>

            <section className="app-view" hidden={activeView !== "oob"} data-view="oob">
              <OrderView
                nodes={filtered}
                allNodes={all}
                groups={regionStats}
                labelOf={labelOf}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onOpenDossier={openDossier}
                groupFilter={groupFilter}
                onGroupFilter={setGroupFilter}
                onlyAlerts={onlyAlerts}
                onOnlyAlerts={toggleAlerts}
                query={query}
                onQuery={setQuery}
                searchRef={searchRef}
                hqName={settings.hubNode}
              />
            </section>

            <section className="app-view" hidden={activeView !== "roster"} data-view="roster">
              <RosterView
                nodes={filtered}
                allNodes={all}
                groups={groupNames}
                labelOf={labelOf}
                onOpenDossier={openDossier}
                groupFilter={groupFilter}
                onGroupFilter={setGroupFilter}
                onlyAlerts={onlyAlerts}
                onOnlyAlerts={toggleAlerts}
                query={query}
                onQuery={setQuery}
                searchRef={searchRef}
              />
            </section>

            <section className="app-view" hidden={activeView !== "sitrep"} data-view="sitrep">
              <SitrepView
                nodes={all}
                stats={stats}
                defcon={defcon}
                groups={regionStats}
                log={watchLog.entries}
                labelOf={labelOf}
                onOpenDossier={openDossier}
                onGoView={setView}
                onGroupFilter={setGroupFilter}
                motion={motion}
                rateSamples={rateSamples}
                historyDays={meta?.history_days ?? 7}
                pingLines={settings.pingLines}
              />
            </section>
          </>
        )}
      </main>

      <WatchLogStrip entries={watchLog.entries} onOpen={() => setLogOpen(true)} />
      <AppNav view={activeView} onView={setView} onLog={() => setLogOpen(true)} logCount={watchLog.entries.length} />

      <WatchLogSheet open={logOpen} onClose={() => setLogOpen(false)} entries={watchLog.entries} />
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        siteName={siteName}
        visitorSkin={visitorSkin ?? settings.defaultSkin}
        visitorMotion={visitorMotion ?? settings.motion}
        onSkin={handleSkin}
        onMotion={handleMotion}
        onReset={resetPrefs}
        siteDefaultSkin={settings.defaultSkin}
        siteDefaultMotion={settings.motion}
        privacyOn={settings.privacy}
        hubNode={settings.hubNode}
      />
      <Dossier
        node={dossierNode}
        label={dossierNode ? labelOf(dossierNode) : ""}
        hq={dossierNode != null && settings.hubNode !== "" && dossierNode.name === settings.hubNode}
        historyDays={meta?.history_days ?? 7}
        pingLines={settings.pingLines}
        motion={motion}
        authed={authed}
        onClose={() => setDossierId(null)}
        onLocate={locate}
      />

      <div className="sr-only" aria-live="polite" role="status">
        {announcement}
      </div>
    </div>
  )
}
