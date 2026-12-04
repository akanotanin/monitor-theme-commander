/**
 * 值更簿：数据差分产出的「真实事件」，不是装饰性假日志。
 *
 * 事件来源只有三类：
 *   1) 阵地状态迁移（在线↔失联、在岗↔警戒↔危急）；
 *   2) 链路状态迁移（LIVE / POLL / STALE / LOST / CLOSED）；
 *   3) 用户动作（点名开始/结果、切皮肤、改设置、调阅档案不记录，避免噪音）。
 *
 * detectChanges 是纯函数，方便单测；useWatchLog 负责累计与裁剪。
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type { Node } from "./types.ts"
import { STATUS_LABEL, reasonOf, unitStatus, type UnitStatus } from "./status.ts"

export type LogKind = "system" | "up" | "down" | "warn" | "recover" | "rollcall" | "link"

export interface LogEntry {
  id: number
  /** epoch 毫秒。 */
  at: number
  kind: LogKind
  text: string
  nodeId?: number
}

export const LOG_LABEL: Record<LogKind, string> = {
  system: "系统",
  up: "归队",
  down: "失联",
  warn: "警戒",
  recover: "恢复",
  rollcall: "点名",
  link: "链路",
}

/** 事件严重度：决定值更簿里的颜色。 */
export const LOG_TONE: Record<LogKind, "alert" | "warn" | "ready" | "dim" | "brass"> = {
  system: "dim",
  up: "ready",
  down: "alert",
  warn: "warn",
  recover: "ready",
  rollcall: "brass",
  link: "dim",
}

export interface DetectedEvent {
  kind: Exclude<LogKind, "system" | "rollcall">
  nodeId: number
  text: string
}

const SEVERITY: Record<UnitStatus, number> = { ready: 0, attention: 1, critical: 2, offline: 3 }

/**
 * 上一帧 → 这一帧的状态迁移。
 *
 * 只记「档位变了」：警戒里 CPU 从 76% 跳到 79% 不该刷屏；中心态迁移才值得写进值更簿。
 * 新出现的阵地（首帧/新上线）记归队；消失的阵地不记（那是一次重新编成，不是失联）。
 */
export function detectChanges(previous: Map<number, UnitStatus>, nodes: Node[], nameOf: (node: Node) => string): DetectedEvent[] {
  const events: DetectedEvent[] = []
  for (const node of nodes) {
    const next = unitStatus(node)
    const prev = previous.get(node.id)
    const name = nameOf(node)
    if (prev === undefined) {
      if (next === "ready" || next === "attention" || next === "critical") {
        events.push({ kind: "up", nodeId: node.id, text: `${name} 联络建立` })
      }
      continue
    }
    if (prev === next) continue
    if (next === "offline") {
      events.push({ kind: "down", nodeId: node.id, text: `${name} 失联` })
      continue
    }
    if (prev === "offline") {
      events.push({ kind: "up", nodeId: node.id, text: `${name} 联络恢复` })
      continue
    }
    if (next === "ready") {
      events.push({ kind: "recover", nodeId: node.id, text: `${name} 回到${STATUS_LABEL.ready}` })
      continue
    }
    // 档位上升（或从危急降到警戒）：带上主因，值班的人一眼知道在等什么
    const rising = SEVERITY[next] > SEVERITY[prev]
    events.push({
      kind: rising ? "warn" : "recover",
      nodeId: node.id,
      text: rising ? `${name} 进入${STATUS_LABEL[next]}（${reasonOf(node)}）` : `${name} 降为${STATUS_LABEL[next]}`,
    })
  }
  return events
}

/** 当前帧的状态表（下一帧做差分用）。 */
export function statusSnapshot(nodes: Node[]): Map<number, UnitStatus> {
  const map = new Map<number, UnitStatus>()
  for (const node of nodes) map.set(node.id, unitStatus(node))
  return map
}

const MAX_ENTRIES = 120
const MAX_AGE_MS = 6 * 60 * 60 * 1000

let nextId = 1

export interface WatchLog {
  entries: LogEntry[]
  /** 最新在前。 */
  latest: LogEntry | null
  append(entry: Omit<LogEntry, "id" | "at"> & { at?: number }): void
  clear(): void
}

/**
 * 值更簿状态：接受显式的 append；数据差分由 useFleetLog 在数据帧到来时喂进来。
 * 这里不做时间格式化 —— 组件用 format.fmtClock 自己取本地时刻。
 */
export function useWatchLog(): WatchLog {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const append = useCallback((entry: Omit<LogEntry, "id" | "at"> & { at?: number }) => {
    const at = entry.at ?? Date.now()
    const record: LogEntry = { id: nextId++, at, kind: entry.kind, text: entry.text, nodeId: entry.nodeId }
    setEntries((prev) => {
      // 同样一句在 1.5 秒内重复出现（两路数据几乎同时到达）只留一条
      const last = prev[0]
      if (last && last.text === record.text && record.at - last.at < 1500) return prev
      const next = [record, ...prev]
      const cutoff = Date.now() - MAX_AGE_MS
      return next.filter((item) => item.at >= cutoff).slice(0, MAX_ENTRIES)
    })
  }, [])
  const clear = useCallback(() => setEntries([]), [])
  return { entries, latest: entries[0] ?? null, append, clear }
}

/**
 * 把节点帧转成日志事件。内部记住上一帧状态；第一次看到整批节点时写一条系统消息，
 * 而不是一口气写 16 条「归队」。
 */
export function useFleetLog(nodes: Node[] | null, nameOf: (node: Node) => string, append: WatchLog["append"]): void {
  const previous = useRef<Map<number, UnitStatus> | null>(null)
  const nameRef = useRef(nameOf)
  nameRef.current = nameOf
  useEffect(() => {
    if (!nodes) return
    if (previous.current === null) {
      const initial = statusSnapshot(nodes)
      previous.current = initial
      if (nodes.length > 0) {
        const offline = nodes.filter((node) => !node.online).length
        append({
          kind: "system",
          text: offline > 0 ? `指挥链路建立 · 接收 ${nodes.length} 处阵地遥测（${offline} 处失联）` : `指挥链路建立 · 接收 ${nodes.length} 处阵地遥测`,
        })
      }
      return
    }
    const events = detectChanges(previous.current, nodes, nameRef.current)
    previous.current = statusSnapshot(nodes)
    for (const event of events) append({ kind: event.kind, text: event.text, nodeId: event.nodeId })
  }, [nodes, append])
}
