/**
 * 值更簿：底栏的最新三条 + 展开后的完整记录（底部抽屉）。
 * 记录全部来自真实状态迁移（见 lib/log.ts），不做装饰性假事件。
 */
import { Chevron } from "../components/icons.tsx"
import { Sheet } from "../components/Sheet.tsx"
import { fmtClock } from "../lib/format.ts"
import { LOG_LABEL, LOG_TONE, type LogEntry } from "../lib/log.ts"

function LogTime({ at }: { at: number }) {
  const clock = fmtClock(new Date(at))
  return (
    <time className="watchlog-time tnum" dateTime={new Date(at).toISOString()}>
      {clock.local}
    </time>
  )
}

export function WatchLogStrip({ entries, onOpen }: { entries: LogEntry[]; onOpen: () => void }) {
  return (
    <footer className="watchlog" data-testid="watchlog">
      <div className="watchlog-head">
        <span className="kicker">值更簿 / WATCH LOG</span>
        <span className="watchlog-count tnum">{String(entries.length).padStart(2, "0")}</span>
      </div>
      <ol className="watchlog-strip">
        {entries.length === 0 ? (
          <li className="watchlog-empty">等待首批战况…</li>
        ) : (
          entries.slice(0, 3).map((entry) => (
            <li key={entry.id} className="watchlog-item" data-tone={LOG_TONE[entry.kind]}>
              <LogTime at={entry.at} />
              <span className="watchlog-kind">{LOG_LABEL[entry.kind]}</span>
              <span>{entry.text}</span>
            </li>
          ))
        )}
      </ol>
      <button type="button" className="watchlog-toggle" onClick={onOpen} data-testid="watchlog-toggle" aria-haspopup="dialog">
        展开 <Chevron dir="up" size={12} />
      </button>
    </footer>
  )
}

export function WatchLogSheet({
  open,
  onClose,
  entries,
}: {
  open: boolean
  onClose: () => void
  entries: LogEntry[]
}) {
  return (
    <Sheet open={open} onClose={onClose} label="值更簿" side="bottom" className="watchlog-sheet" testId="watchlog-sheet">
      <div className="log-sheet-head">
        <div>
          <span className="kicker">WATCH LOG / 值更簿</span>
          <h2>本次值守记录</h2>
        </div>
        <span className="kicker tnum">{entries.length} 条</span>
      </div>
      {entries.length === 0 ? (
        <p className="log-empty">还没有值得记的事。归队、失联、警戒、恢复、点名都会写在这里。</p>
      ) : (
        <ol className="log-list">
          {entries.map((entry) => {
            const clock = fmtClock(new Date(entry.at))
            return (
              <li key={entry.id} className="log-row" data-tone={LOG_TONE[entry.kind]}>
                <time className="tnum" dateTime={new Date(entry.at).toISOString()}>
                  {clock.local}
                </time>
                <span className="log-kind">{LOG_LABEL[entry.kind]}</span>
                <span>{entry.text}</span>
              </li>
            )
          })}
        </ol>
      )}
    </Sheet>
  )
}
