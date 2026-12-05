/**
 * 渲染期错误边界。
 *
 * 为什么必须有：主题对数据做了大量 normalize（缺字段、坏值、老 hub），但**代码缺陷**
 * 与**未预料的组合**永远存在。没有边界时，任何一个组件在渲染期 throw 都会让 React
 * 卸载整棵树 —— 用户看到的是纯白页面，连「出错了」都没有。这正是 hub 1.4.1 修过的
 * 同一类事故（存储被禁导致整页空白），不该在主题层再犯一次。
 *
 * 设计取舍：
 * - 只在**根节点**包一层，网住一切；分区边界（比如只保住地图）会把页面切成两半更难看。
 * - 崩溃后给一张「文书」而不是错误堆栈：这是给访客看的，不是给开发者。
 * - 提供「重新载入」；不做自动重试（同一个错误会自动重演，反而像页面在抽搐）。
 */
import { Component, type ErrorInfo, type ReactNode } from "react"

interface CrashBoundaryProps {
  children: ReactNode
}

interface CrashBoundaryState {
  error: Error | null
}

export class CrashBoundary extends Component<CrashBoundaryProps, CrashBoundaryState> {
  state: CrashBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): CrashBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 不吞掉：留给浏览器控制台（站点排查时唯一能拿到的东西）。
    console.error("[commander] 渲染期异常：", error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error === null) return this.props.children
    return (
      <div className="crash-notice" data-testid="crash-notice" role="alert">
        <span className="kicker">FAULT / 故障</span>
        <h1>指挥所暂时失联</h1>
        <p>
          页面渲染时遇到一处未预料的异常，已中止本次渲染以免数据错乱。遥测本身没有被改动，
          重新载入通常即可恢复。
        </p>
        <pre className="crash-detail mono">{this.state.error.message || String(this.state.error)}</pre>
        <div className="crash-actions">
          <button type="button" className="btn" data-variant="primary" onClick={() => window.location.reload()}>
            重新载入
          </button>
          <a className="btn" href="/admin">
            前往后台
          </a>
        </div>
      </div>
    )
  }
}
