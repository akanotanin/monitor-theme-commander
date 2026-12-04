/**
 * 手机底部导航：四个视图 + 值更簿。桌面隐藏（顶栏标签接管）。
 * 这是窄屏唯一的常驻导航；样式在 responsive.css 的 ≤820px 里。
 */
import { VIEWS } from "./viewMeta.ts"
import type { ViewId } from "../lib/settings.ts"

export interface AppNavProps {
  view: ViewId
  onView: (view: ViewId) => void
  onLog: () => void
  logCount: number
}

export function AppNav({ view, onView, onLog, logCount }: AppNavProps) {
  return (
    <nav className="app-nav" aria-label="主导航">
      {VIEWS.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-current={view === item.id ? "page" : undefined}
          onClick={() => onView(item.id)}
          data-testid={`nav-${item.id}`}
        >
          <span className="app-nav-index">{item.index}</span>
          <span className="app-nav-label">{item.zh}</span>
        </button>
      ))}
      <button type="button" onClick={onLog} data-testid="nav-log">
        <span className="app-nav-index tnum">{String(logCount).padStart(2, "0")}</span>
        <span className="app-nav-label">值更</span>
      </button>
    </nav>
  )
}
