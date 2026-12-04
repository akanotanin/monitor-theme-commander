/**
 * 终态文书：hub 关闭了公开页（401/403）。
 * 这不是错误提示，而是一张「作战室已关闭」的公文 —— 主题在终端用户面前也要保持队形。
 */
import { Seal } from "../components/Seal.tsx"

export function ClosedNotice({ siteName }: { siteName: string }) {
  return (
    <div className="closed-notice" data-testid="closed-notice" role="alert">
      <Seal tone="alert" size="md" double rotate={-3}>
        作战室已关闭
      </Seal>
      <h1>ACCESS CLOSED</h1>
      <p>
        {siteName ? `「${siteName}」` : "本站"}的公开作战室已由指挥所关闭。未登录的访客拿不到任何阵地遥测；
        站长登录后可在后台重新开放，或直接用管理员视图查看。
      </p>
      <div className="closed-actions">
        <a className="btn" data-variant="primary" href="/admin">
          前往登录 / 后台
        </a>
        <button type="button" className="btn" onClick={() => window.location.reload()}>
          重新联络
        </button>
      </div>
    </div>
  )
}
