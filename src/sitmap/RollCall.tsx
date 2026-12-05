/**
 * 点名浮层：跑动时是一条「正在应答」的进度卡，结束后是一张盖章的结果文书。
 * 这是全站唯一的仪式性交互，所以允许它有仪式感的排版（宋体、印章、进度）。
 */
import { useEffect, useRef } from "react"
import { Seal } from "../components/Seal.tsx"
import type { RollCallState } from "../lib/rollcall.ts"

export interface RollCallOverlayProps {
  state: RollCallState
  onDismiss: () => void
  onCancel: () => void
}

/**
 * 结果文书本体（独立组件）。
 *
 * 为什么不让 hooks 留在这里：RollCallOverlay 在 phase === "idle" / "running" 时会提前
 * return，hooks 写在 return 之后就违反规则；拆一层才能安全地做自动聚焦。
 */
function RollCallResult({ state, onDismiss }: { state: RollCallState; onDismiss: () => void }) {
  const dismissRef = useRef<HTMLButtonElement | null>(null)

  // 结果出来就把焦点交给「收起文书」：点名可能由键盘 R 触发，焦点不该留在被遮住的地图上。
  useEffect(() => {
    dismissRef.current?.focus()
  }, [])

  const cancelled = state.phase === "cancelled"
  const absent = state.entries.filter((entry) => !entry.present)
  return (
    <div className="rollcall-layer" data-phase="done" onClick={onDismiss} role="presentation">
      <div className="rollcall-veil" aria-hidden="true" />
      <div className="rollcall-card" data-testid="rollcall-result" role="dialog" aria-label="点名结果" aria-modal="false">
        <Seal tone={cancelled ? "ink" : absent.length > 0 ? "alert" : "ready"} size="md" double rotate={-2}>
          {cancelled ? "点名中止" : "点名完毕"}
        </Seal>
        <span className="kicker">ROLL CALL · {cancelled ? "CANCELLED" : "COMPLETE"}</span>
        <div className="rollcall-stats">
          <span className="rollcall-stat">
            <strong className="tnum">{state.present}</strong>
            <span>实到</span>
          </span>
          <span className="rollcall-stat">
            <strong className="tnum">{state.total}</strong>
            <span>应到</span>
          </span>
          <span className="rollcall-stat" data-tone="alert">
            <strong className="tnum">{absent.length}</strong>
            <span>缺勤</span>
          </span>
        </div>
        {absent.length > 0 ? (
          <p className="rollcall-absent">缺勤：{absent.map((entry) => entry.name).join("、")}</p>
        ) : (
          <p className="rollcall-note">应到尽到，全境应答。</p>
        )}
        <div className="rollcall-rule" />
        <button ref={dismissRef} type="button" className="btn btn-sm" onClick={onDismiss}>
          收起文书
        </button>
      </div>
    </div>
  )
}

export function RollCallOverlay({ state, onDismiss, onCancel }: RollCallOverlayProps) {
  if (state.phase === "idle") return null
  const total = Math.max(1, state.total)
  const current = state.cursor >= 0 ? state.entries[state.cursor] : null
  const progress = Math.min(100, Math.round(((Math.max(0, state.cursor) + 1) / total) * 100))

  if (state.phase === "running") {
    return (
      <div className="rollcall-layer" data-phase="running">
        <div className="rollcall-card" role="status" aria-live="polite">
          <span className="kicker">ROLL CALL / 点名</span>
          <h3>正在点名</h3>
          <div className="rollcall-progress">
            <div className="rollcall-progress-label">
              <span>{current ? current.name : "—"}</span>
              <span className="tnum">
                {Math.max(1, state.cursor + 1)} / {state.total}
              </span>
            </div>
            <div className="rollcall-progress-track" aria-hidden="true">
              <i className="rollcall-progress-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>
          <p className="rollcall-note">
            按 <span className="kbd">Esc</span> 中止点名
          </p>
          <button type="button" className="btn btn-sm" onClick={onCancel}>
            中止
          </button>
        </div>
      </div>
    )
  }

  return <RollCallResult state={state} onDismiss={onDismiss} />
}

