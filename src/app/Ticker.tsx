/**
 * 战况条：一行「最近战况」+ 右侧帧时刻。
 * 它不是第二本日志，只是把最新一条放到视线最高处；完整记录在值更簿。
 */
import { LOG_LABEL } from "../lib/log.ts"
import type { LogEntry } from "../lib/log.ts"
import { fmtClock } from "../lib/format.ts"
import type { Channel } from "../lib/live.ts"
import { CHANNEL_LATIN, CHANNEL_ZH } from "./channelLabel.ts"

export interface TickerProps {
  latest: LogEntry | null
  channel: Channel
  /** 最近一帧的健康数据时刻（epoch ms）；0 = 还没有。 */
  frameAt: number
  now: number
}

export function Ticker({ latest, channel, frameAt, now }: TickerProps) {
  const frameClock = fmtClock(new Date(frameAt || now))
  const latestClock = latest ? fmtClock(new Date(latest.at)) : null
  return (
    <div className="app-ticker" data-testid="ticker">
      <span className="ticker-tag">SITUATION</span>
      <span className="ticker-event">
        {latest && latestClock ? (
          <>
            <span className="ticker-time tnum">{latestClock.local}</span>
            <span className="ticker-kind">{LOG_LABEL[latest.kind]}</span>
            <span className="ticker-text">{latest.text}</span>
          </>
        ) : (
          <span className="ticker-text">{channel === "closed" ? CHANNEL_ZH.closed : "指挥链路建立中 · 等待首批遥测"}</span>
        )}
      </span>
      <span className="ticker-meta">
        <span>{CHANNEL_LATIN[channel]}</span>
        <span className="tnum">{frameAt ? `FRAME ${frameClock.utc}` : "FRAME —"}</span>
        <span>GRID 15°</span>
      </span>
    </div>
  )
}
