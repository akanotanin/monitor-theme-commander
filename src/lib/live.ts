/**
 * 实时通道：WS gzip 帧（优先）+ /api/nodes 轮询兜底 + 12s/30s 看门狗 + 切后台暂停。
 *
 * 状态机（DESIGN §5.1 的链路示意）：
 *
 *   connecting ──首帧/轮询帧──→ poll ──WS 健康帧──→ live
 *        ↑                        │                  │
 *        └──────── 永远等不到帧 ───┴── 12s 无帧 ──→ stale ── 30s ──→ lost（立即重连）
 *                                                         ↑          │
 *                                                         └──健康帧──┘
 *   任何通道上的 401/403 → closed（终态：不再重连、不再轮询）
 *
 * 必须守住的几条纪律：
 * - 只有「健康帧」（成功解出并归一化的一整帧 nodes）才把通道恢复到 live、把重连次数归零；
 *   WS open 本身不算健康，避免握手成功但没数据的假 live。
 * - 二进制帧是 gzip：解压是异步的，按到达顺序串一条 Promise 链；连接换代（重连/切后台）
 *   之后旧连接迟到的帧一律丢弃 —— 它描述的不是现在这一刻。
 * - WS 失败立刻用 5s 轮询兜底，重连退避 5s / 10s / 封顶 30s（健康帧才归零）。
 * - 页面隐藏：关 WS、停轮询、abort 在途请求；回前台先补一次 /api/nodes 再重连。
 *
 * 副作用全部收在浏览器 API 调用点；「通道状态怎么推进」拆成导出纯函数 advanceChannel，
 * 单测直接喂事件序列，不依赖 React 与网络。
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, api, describeApiError, normalizeNodes } from "./api.ts"
import type { Node } from "./types.ts"

/** 12 秒没有健康帧 → stale（读数可能已经过期，但还没到失联）。 */
export const STALE_MS = 12_000
/** 30 秒没有健康帧 → lost，并立即重连。 */
export const LOST_MS = 30_000
/** WS 失败后的轮询兜底周期。 */
export const POLL_MS = 5_000
/** WS 重连退避：5s → 10s → 封顶 30s（健康帧后归零）。 */
export const WS_BACKOFF_MS: readonly number[] = [5_000, 10_000, 30_000]

/** 看门狗心跳：1s 一次足够（12s/30s 两个阈值，不需要更细）。 */
const WATCHDOG_TICK_MS = 1_000

/** 链路指示灯的状态（DESIGN §0 的 LIVE / POLL / STALE / LOST）。 */
export type Channel = "connecting" | "live" | "poll" | "stale" | "lost" | "closed"

/* ────────────────────────────── 纯状态机 ────────────────────────────── */

export interface ChannelState {
  channel: Channel
  /** 最近一帧健康数据的时刻（epoch ms）；0 = 还没收到过。 */
  lastFrameAt: number
  /** 看门狗基线：挂载时刻。还没收到第一帧时用它判断「连了 30 秒还没数据」。 */
  startedAt: number
  /** 最近一次降级/失败的可展示文案；健康帧到达时清空。 */
  error: string | null
  /** 401/403 终态。 */
  closed: boolean
}

export type ChannelEvent =
  /** WS 上收到并归一化成功的一帧。 */
  | { type: "frame"; now: number }
  /** /api/nodes 轮询（或手动刷新）拿到的健康帧。 */
  | { type: "poll-frame"; now: number }
  /** WS 握手成功（还没有健康帧）。 */
  | { type: "ws-open" }
  /** WS 断开/出错；error 是一句可展示的说明。 */
  | { type: "ws-down"; now: number; error?: string }
  /** 一次补拉失败。 */
  | { type: "fetch-fail"; now: number; error: string }
  /** 401/403：公开页已关闭。 */
  | { type: "auth"; now: number }
  /** 看门狗心跳。 */
  | { type: "watchdog"; now: number }

export function initialChannelState(now: number): ChannelState {
  return { channel: "connecting", lastFrameAt: 0, startedAt: now, error: null, closed: false }
}

/** 通道状态推进（纯函数）。closed 是终态：之后来的任何帧/心跳都作废。 */
export function advanceChannel(prev: ChannelState, event: ChannelEvent): ChannelState {
  if (prev.closed) return prev
  switch (event.type) {
    case "auth":
      // 公开页被 hub 关掉：不等重试，直接进终态（整页换成「作战室已关闭」文书）。
      return { ...prev, channel: "closed", closed: true, error: null }
    case "frame":
      // 只有健康帧才算 LIVE：WS 握手成功不等于有数据。
      return { ...prev, channel: "live", lastFrameAt: event.now, error: null }
    case "poll-frame":
      // 轮询/补拉成功的帧：WS 正在 live 时保持 live（手动刷新不该把灯打回 POLL），
      // 其余情况说明此刻靠轮询供数。
      return {
        ...prev,
        channel: prev.channel === "live" ? "live" : "poll",
        lastFrameAt: event.now,
        error: null,
      }
    case "ws-open":
      // 握手成功但还没帧：什么都不变，等第一帧。
      return prev
    case "ws-down":
      return {
        ...prev,
        // WS 断了就落到轮询兜底；从没拿到过数据时仍显示 connecting（数据层自己会重试）。
        channel: prev.channel === "live" ? "poll" : prev.channel,
        error: event.error ?? prev.error,
      }
    case "fetch-fail":
      // 只记错误文案；降级统一交给看门狗按 12s/30s 推进，避免每次轮询失败都跳一下灯。
      return { ...prev, error: event.error }
    case "watchdog": {
      const healthyAt = prev.lastFrameAt > 0 ? prev.lastFrameAt : prev.startedAt
      const age = event.now - healthyAt
      if (age >= LOST_MS) return prev.channel === "lost" ? prev : { ...prev, channel: "lost" }
      if (age >= STALE_MS) return prev.channel === "stale" ? prev : { ...prev, channel: "stale" }
      return prev
    }
  }
}

/* ────────────────────────────── 帧解码 ────────────────────────────── */

const supportsGzip = (): boolean => typeof DecompressionStream === "function"

/**
 * WS 帧 → JSON 文本：文本帧原样返回；二进制帧按 gzip 解压（hub 只在 ?gzip 时推二进制，
 * 而 ?gzip 只在浏览器支持 DecompressionStream 时才带上）。导出给单测直接喂两种帧。
 */
/** gzip 魔数（0x1f 0x8b）：决定一个二进制帧要不要解压。 */
function looksGzip(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

/** 用 DecompressionStream 解一段 gzip 字节（浏览器与 Node 18+ 都有）。 */
async function gunzipBytes(bytes: Uint8Array): Promise<string> {
  if (!supportsGzip()) throw new Error("当前环境不支持 DecompressionStream，无法解压实时帧")
  // 拷进一个真正的 ArrayBuffer：Blob 不接受 ArrayBufferLike（可能是 SharedArrayBuffer）。
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"))
  return await new Response(stream).text()
}

/**
 * WS 帧 → JSON 文本。
 *
 * 必须同时认三种形态，少一种就会「实时链路静默失效」：
 *   1. 文本帧            —— 老 hub、站长登录视图（原样返回）；
 *   2. Blob（gzip）      —— 浏览器把 binaryType 设成 "blob" 时的常态；
 *   3. ArrayBuffer       —— 扩展注入、被 polyfill 的 WebSocket、部分 WebView 会无视
 *      binaryType 给 ArrayBuffer。这里**按魔数判断**要不要解压：
 *      原来直接 TextDecoder 当文本解，gzip 帧会变成乱码 → JSON.parse 失败 → 整条实时
 *      链路只剩轮询兜底，而日志上什么都看不出来。
 */
export async function decodeFrame(data: unknown): Promise<string> {
  if (typeof data === "string") return data
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    if (!supportsGzip()) throw new Error("当前环境不支持 DecompressionStream，无法解压实时帧")
    return await gunzipBytes(new Uint8Array(await data.arrayBuffer()))
  }
  if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) {
    const bytes = new Uint8Array(data)
    if (looksGzip(bytes)) return await gunzipBytes(bytes)
    return new TextDecoder().decode(bytes)
  }
  if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView
    // 拷一份：view.buffer 的类型是 ArrayBufferLike（可能是 SharedArrayBuffer）。
    const bytes = new Uint8Array(view.byteLength)
    bytes.set(new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength))
    if (looksGzip(bytes)) return await gunzipBytes(bytes)
    return new TextDecoder().decode(bytes)
  }
  throw new Error("无法识别的实时帧类型")
}

/** 401/403 → 终态；其余错误按普通网络错误处理。 */
function isAuthError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 401 || error.status === 403
  if (typeof error !== "object" || error === null || !("status" in error)) return false
  const status = (error as { status?: unknown }).status
  return status === 401 || status === 403
}

/* ────────────────────────────── Hook ────────────────────────────── */

export interface LiveNodes {
  nodes: Node[] | null
  channel: Channel
  lastFrameAt: number
  error: string | null
  closed: boolean
  refresh(): void
}

/**
 * 订阅节点实时状态。
 *
 * 调用约束：一个页面只挂一处（App 顶层），把返回值往下传 —— 每个调用点都是一条 WS
 * 连接，反代按 IP 限并发时多个实例会互相挤。SSR/无 DOM 环境不要调用。
 */
export function useLiveNodes(): LiveNodes {
  const [state, setState] = useState<ChannelState>(() => initialChannelState(Date.now()))
  const [nodes, setNodes] = useState<Node[] | null>(null)
  // 通道状态只经 apply()（异步回调/定时器里）推进：ref 是那条路径的「此刻」视图，
  // 不需要在渲染期同步 —— 每次 apply 都先写 ref 再 setState，两者始终一致。
  const stateRef = useRef(state)

  const refreshRef = useRef<() => void>(() => {})
  const refresh = useCallback(() => {
    refreshRef.current()
  }, [])

  useEffect(() => {
    let disposed = false
    let hidden = document.visibilityState === "hidden"
    let socket: WebSocket | null = null
    /** 连接换代号：旧连接（以及它解压链上迟到的帧）一律作废。 */
    let generation = 0
    let pollTimer: number | null = null
    let retryTimer: number | null = null
    let watchdogTimer: number | null = null
    /** WS 连续失败次数；只有健康帧能把它归零。 */
    let attempt = 0
    /** 单飞的在途 /api/nodes 请求（页面隐藏时 abort）。 */
    let inflight: AbortController | null = null

    const apply = (event: ChannelEvent): ChannelState => {
      const next = advanceChannel(stateRef.current, event)
      if (next !== stateRef.current) {
        stateRef.current = next
        if (!disposed) setState(next)
      }
      return next
    }

    const acceptNodes = (list: Node[]): void => {
      if (disposed) return
      setNodes(list)
    }

    const ingest = (raw: unknown, source: "ws" | "poll"): boolean => {
      const list = normalizeNodes(raw)
      if (list === null) return false // 整帧形状不对：保留上一帧，等下一帧/看门狗
      acceptNodes(list)
      apply(source === "ws" ? { type: "frame", now: Date.now() } : { type: "poll-frame", now: Date.now() })
      return true
    }

    const stopPolling = (): void => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer)
        pollTimer = null
      }
    }

    const startPolling = (): void => {
      if (disposed || hidden || stateRef.current.closed || pollTimer !== null) return
      // 先立刻补一拉，再按 5 秒周期兜底：WS 挂掉那一瞬间就有一份数据垫着。
      void pollOnce()
      pollTimer = window.setInterval(() => {
        void pollOnce()
      }, POLL_MS)
    }

    const closeForAuth = (): void => {
      const next = apply({ type: "auth", now: Date.now() })
      if (next.closed) stopAll()
    }

    const pollOnce = (): Promise<boolean> => {
      if (disposed || hidden || stateRef.current.closed) return Promise.resolve(false)
      if (inflight) return Promise.resolve(false) // 单飞：重连/看门狗/手动刷新可能同时触发
      const controller = new AbortController()
      inflight = controller
      return api<unknown>("/nodes", { signal: controller.signal })
        .then((raw) => {
          if (controller.signal.aborted || disposed) return false
          if (!ingest(raw, "poll")) {
            apply({ type: "fetch-fail", now: Date.now(), error: "数据格式错误" })
            return false
          }
          return true
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || disposed) return false
          if (isAuthError(error)) {
            closeForAuth()
            return false
          }
          apply({ type: "fetch-fail", now: Date.now(), error: describeApiError(error) })
          return false
        })
        .finally(() => {
          if (inflight === controller) inflight = null
        })
    }

    const clearRetry = (): void => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
        retryTimer = null
      }
    }

    /** 丢弃当前连接并换代：onmessage 里排队的解压帧会因 generation 不匹配而作废。 */
    const teardownSocket = (): void => {
      generation += 1
      const current = socket
      socket = null
      if (!current) return
      current.onopen = null
      current.onmessage = null
      current.onerror = null
      current.onclose = null
      try {
        current.close()
      } catch {
        /* 已经断了 */
      }
    }

    const scheduleReconnect = (): void => {
      if (disposed || hidden || stateRef.current.closed || retryTimer !== null) return
      const delay = WS_BACKOFF_MS[Math.min(attempt, WS_BACKOFF_MS.length - 1)] ?? 30_000
      attempt += 1
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        connect()
      }, delay)
    }

    const connect = (): void => {
      if (disposed || hidden || stateRef.current.closed || socket) return
      clearRetry()
      const protocol = location.protocol === "https:" ? "wss" : "ws"
      const url = `${protocol}://${location.host}/api/ws${supportsGzip() ? "?gzip" : ""}`
      let ws: WebSocket
      try {
        ws = new WebSocket(url)
      } catch {
        // 环境没有 WebSocket（或被策略干掉）：纯轮询也能活。
        apply({ type: "ws-down", now: Date.now(), error: "实时通道不可用" })
        startPolling()
        scheduleReconnect()
        return
      }
      socket = ws
      const generationOfThis = ++generation
      const current = (): boolean => !disposed && generation === generationOfThis && socket === ws
      // gzip 帧按 blob 送达；旧 hub 或站长登录视图仍是文本帧，两种都要能收。
      ws.binaryType = "blob"
      // 解压是异步的：按到达顺序串一条 Promise 链，别让先后两帧乱序落进 state。
      let decoded: Promise<void> = Promise.resolve()

      const handleDown = (): void => {
        if (!current()) return
        generation += 1
        socket = null
        try {
          ws.close()
        } catch {
          /* 已经断了 */
        }
        const next = apply({ type: "ws-down", now: Date.now(), error: "实时链路中断" })
        if (next.closed) return
        startPolling()
        scheduleReconnect()
      }

      ws.onopen = () => {
        if (!current()) return
        apply({ type: "ws-open" })
      }
      ws.onmessage = (event: MessageEvent) => {
        if (!current()) return
        const data = event.data as unknown
        decoded = decoded
          .then(async () => {
            if (!current()) return
            const text = await decodeFrame(data)
            if (!current()) return
            let raw: unknown
            try {
              raw = JSON.parse(text)
            } catch {
              return // 坏帧丢掉；看门狗会在 12 秒后把通道降到 stale
            }
            if (!current()) return
            if (!ingest(raw, "ws")) return
            // 健康帧：实时链路确认可用，停掉兜底轮询、把重连失败计数归零。
            attempt = 0
            stopPolling()
          })
          .catch(() => {
            // 解压/解析失败的这一帧作废，链子继续 —— 不能让它打断后面的帧。
          })
      }
      ws.onerror = () => {
        handleDown()
      }
      ws.onclose = () => {
        handleDown()
      }
    }

    /** 30 秒无帧时的「立即重连」：不等退避（退避只约束失败后的下一次）。 */
    const reconnectNow = (): void => {
      if (disposed || hidden || stateRef.current.closed) return
      clearRetry()
      teardownSocket()
      connect()
    }

    const stopWatchdog = (): void => {
      if (watchdogTimer !== null) {
        window.clearInterval(watchdogTimer)
        watchdogTimer = null
      }
    }

    const watchdogTick = (): void => {
      if (disposed || hidden) return
      if (stateRef.current.closed) {
        stopWatchdog()
        return
      }
      const before = stateRef.current.channel
      const next = apply({ type: "watchdog", now: Date.now() })
      if (next.channel === "stale") startPolling()
      if (next.channel === "lost" && before !== "lost") {
        // 30 秒没有健康帧：轮询兜底 + 立刻重连，别让页面无限停在 LOST。
        startPolling()
        reconnectNow()
      }
    }

    const startWatchdog = (): void => {
      if (watchdogTimer !== null || disposed || hidden) return
      watchdogTimer = window.setInterval(watchdogTick, WATCHDOG_TICK_MS)
    }

    const stopAll = (): void => {
      stopWatchdog()
      clearRetry()
      stopPolling()
      teardownSocket()
      if (inflight) {
        inflight.abort()
        inflight = null
      }
    }

    const onVisibility = (): void => {
      const nextHidden = document.visibilityState === "hidden"
      if (nextHidden === hidden) return
      hidden = nextHidden
      if (hidden) {
        // 藏起来：连接让出去。反代按 IP 限并发 WS，后台标签页不该占着名额；
        // 在途请求也一起 abort（几秒后到的响应不该再改一次藏起来的页面）。
        stopAll()
        return
      }
      if (disposed || stateRef.current.closed) return
      startWatchdog()
      // 回前台：先把藏起来那段的数据补上，再立刻重连（不等退避）。
      void pollOnce().finally(() => {
        if (disposed || hidden || stateRef.current.closed) return
        connect()
      })
    }

    refreshRef.current = () => {
      if (disposed || hidden || stateRef.current.closed) return
      void pollOnce()
    }

    document.addEventListener("visibilitychange", onVisibility)
    if (!hidden) {
      startWatchdog()
      // 契约：先拉一帧 /api/nodes，再连 WS；首帧失败也照连 —— 两条腿各自可用。
      void pollOnce().finally(() => {
        if (disposed || hidden || stateRef.current.closed) return
        connect()
      })
    }

    return () => {
      disposed = true
      refreshRef.current = () => {}
      document.removeEventListener("visibilitychange", onVisibility)
      stopAll()
    }
  }, [])

  return {
    nodes,
    channel: state.channel,
    lastFrameAt: state.lastFrameAt,
    error: state.error,
    closed: state.closed,
    refresh,
  }
}
