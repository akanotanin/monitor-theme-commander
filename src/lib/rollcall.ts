/**
 * 点名（ROLL CALL）：指挥所唯一的「仪式性」交互，也是全站签名时刻。
 *
 * 它不改变服务端状态，只做一次读数盘点：地图上的图钉按顺序逐一点亮，
 * 值更簿记录应答，最后盖章「实到/应到/缺勤」。判定口径和战备状态一致：
 * 离线 = 缺勤；在线 = 应答（即便在警戒/危急，人也在岗）。
 *
 * 动画调度跟「减弱动效」设置走：instant 时一次算完，只留下结果印章。
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type { Node } from "./types.ts"
import { unitStatus, type UnitStatus } from "./status.ts"

export type RollCallPhase = "idle" | "running" | "done" | "cancelled"

export interface RollCallEntry {
  id: number
  name: string
  status: UnitStatus
  /** 应答 = true；缺勤 = false。 */
  present: boolean
}

export interface RollCallState {
  phase: RollCallPhase
  /** 正在点到的下标；-1 表示还没开始。 */
  cursor: number
  total: number
  /** 当前被点到的阵地 id（地图高亮用）。 */
  currentId: number | null
  present: number
  entries: RollCallEntry[]
  /** 开始时刻（epoch ms）；0 = 未开始。 */
  startedAt: number
}

export const ROLL_CALL_STEP_MS = 105
export const ROLL_CALL_SETTLE_MS = 420

/** 点名名单：按传入顺序（就是当前筛选后的顺序）逐个判定。 */
export function planRollCall(nodes: Node[], nameOf: (node: Node) => string): RollCallEntry[] {
  return nodes.map((node) => ({
    id: node.id,
    name: nameOf(node),
    status: unitStatus(node),
    present: node.online,
  }))
}

const IDLE: RollCallState = {
  phase: "idle",
  cursor: -1,
  total: 0,
  currentId: null,
  present: 0,
  entries: [],
  startedAt: 0,
}

export interface RollCallOptions {
  nameOf: (node: Node) => string
  /** true = 不播逐针动画（减弱动效），直接出结果。 */
  instant: boolean
}

export interface RollCall {
  state: RollCallState
  start(): void
  cancel(): void
  /** 收起结果印章 / 中止章，回到 idle。 */
  dismiss(): void
}

export function useRollCall(nodes: Node[], options: RollCallOptions): RollCall {
  const [state, setState] = useState<RollCallState>(IDLE)
  const timers = useRef<number[]>([])
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const nameRef = useRef(options.nameOf)
  nameRef.current = options.nameOf
  const instantRef = useRef(options.instant)
  instantRef.current = options.instant

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) window.clearTimeout(timer)
    timers.current = []
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  const finish = useCallback((entries: RollCallEntry[], startedAt: number) => {
    setState({
      phase: "done",
      cursor: entries.length,
      total: entries.length,
      currentId: null,
      present: entries.filter((entry) => entry.present).length,
      entries,
      startedAt,
    })
  }, [])

  const start = useCallback(() => {
    clearTimers()
    const entries = planRollCall(nodesRef.current, nameRef.current)
    const startedAt = Date.now()
    if (entries.length === 0) {
      finish(entries, startedAt)
      return
    }
    if (instantRef.current) {
      finish(entries, startedAt)
      return
    }
    setState({
      phase: "running",
      cursor: 0,
      total: entries.length,
      currentId: entries[0]?.id ?? null,
      present: 0,
      entries,
      startedAt,
    })
    entries.forEach((entry, index) => {
      if (index === 0) return
      timers.current.push(
        window.setTimeout(() => {
          setState((prev) =>
            prev.phase !== "running"
              ? prev
              : { ...prev, cursor: index, currentId: entry.id, present: entries.slice(0, index).filter((item) => item.present).length },
          )
        }, index * ROLL_CALL_STEP_MS),
      )
    })
    timers.current.push(
      window.setTimeout(() => {
        setState((prev) => (prev.phase !== "running" ? prev : { ...prev }))
      }, entries.length * ROLL_CALL_STEP_MS + ROLL_CALL_SETTLE_MS),
    )
    timers.current.push(
      window.setTimeout(() => {
        finish(entries, startedAt)
      }, entries.length * ROLL_CALL_STEP_MS + ROLL_CALL_SETTLE_MS + 60),
    )
  }, [clearTimers, finish])

  const cancel = useCallback(() => {
    clearTimers()
    setState((prev) => (prev.phase === "running" ? { ...prev, phase: "cancelled", currentId: null } : prev))
  }, [clearTimers])

  const dismiss = useCallback(() => {
    clearTimers()
    setState(IDLE)
  }, [clearTimers])

  return { state, start, cancel, dismiss }
}
