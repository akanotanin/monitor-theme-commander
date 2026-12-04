/**
 * 顶栏（Rail）：徽记 + 字标 + 值守站名 + 四个视图 + 战备/在线/告警/链路/时钟/设置。
 * 窄屏由 responsive.css 收窄：隐藏站名与时钟、视图标签换到底部导航。
 */
import { Gear, Sigil } from "../components/icons.tsx"
import { fmtClock } from "../lib/format.ts"
import type { Channel } from "../lib/live.ts"
import type { ViewId } from "../lib/settings.ts"
import type { Defcon } from "../lib/status.ts"
import { VIEWS } from "./viewMeta.ts"
import { CHANNEL_LATIN, CHANNEL_ZH } from "./channelLabel.ts"

export interface HeaderProps {
  /** 站名；接口没回来之前用「指挥所」。 */
  siteName: string
  view: ViewId
  onView: (view: ViewId) => void
  channel: Channel
  defcon: Defcon
  online: number
  total: number
  alertCount: number
  /** 是否处于「只看异常」筛选。 */
  alertsActive: boolean
  onAlerts: () => void
  onSettings: () => void
  now: number
}

export function Header({
  siteName,
  view,
  onView,
  channel,
  defcon,
  online,
  total,
  alertCount,
  alertsActive,
  onAlerts,
  onSettings,
  now,
}: HeaderProps) {
  const clock = fmtClock(new Date(now))
  return (
    <header className="app-rail" data-testid="app-rail">
      <div className="rail-brand">
        <span className="rail-sigil" aria-hidden="true">
          <Sigil size={24} />
        </span>
        <span className="rail-wordmark">
          <strong>COMMANDER</strong>
          <em>战情指挥所</em>
        </span>
      </div>

      <div className="rail-site">
        <span className="kicker">值守 SITE</span>
        <span className="rail-site-name" data-testid="site-name" title={siteName}>
          {siteName}
        </span>
      </div>

      <nav className="rail-tabs" aria-label="视图">
        {VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="rail-tab"
            aria-current={view === item.id ? "page" : undefined}
            onClick={() => onView(item.id)}
            data-testid={`tab-${item.id}`}
            title={`${item.zh}（${item.key}）`}
          >
            <span className="rail-tab-index">{item.index}</span>
            <span className="rail-tab-zh">{item.zh}</span>
            <span className="rail-tab-en">{item.en}</span>
          </button>
        ))}
      </nav>

      <div className="rail-status">
        <span className="rail-defcon" data-tone={defcon.tone} data-testid="defcon" title={`${defcon.latin} · ${defcon.summary}`}>
          <span className="kicker">战备</span>
          <strong>{defcon.label}</strong>
        </span>

        <span className="rail-cell" title="在线 / 编制">
          <span className="kicker">在线</span>
          <strong className="tnum">
            {online}
            <i>/{total}</i>
          </strong>
        </span>

        <button
          type="button"
          className="rail-alerts"
          data-active={alertsActive || alertCount > 0}
          onClick={onAlerts}
          aria-pressed={alertsActive}
          title="只看有告警的阵地"
        >
          <span className="kicker">告警</span>
          <strong className="tnum" data-testid="alert-count">
            {String(alertCount).padStart(2, "0")}
          </strong>
        </button>

        <span className="rail-channel" data-channel={channel} data-latin={CHANNEL_LATIN[channel]} data-testid="channel" title={CHANNEL_ZH[channel]}>
          <i aria-hidden="true" />
          <span>{CHANNEL_LATIN[channel]}</span>
        </span>

        <span className="rail-clock" aria-label={`本地时间 ${clock.local}，协调世界时 ${clock.utc}`}>
          <span className="rail-clock-utc tnum">Z {clock.utc.replace(/Z$/, "")}</span>
          <span className="rail-clock-local tnum">LOC {clock.local}</span>
        </span>

        <button type="button" className="rail-gear" onClick={onSettings} aria-label="显示设置" data-testid="settings-button">
          <Gear size={15} />
        </button>
      </div>
    </header>
  )
}
