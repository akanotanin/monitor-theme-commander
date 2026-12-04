/**
 * 历史指标客户端（/api/nodes/<id>/metrics?hours=&points=&series=）。
 *
 * 为什么要有队列：单机档案一打开就是 CPU/内存/磁盘/网络四张图 + 延迟一张图，hub 的
 * 历史窗口连接有并发上限（超了回 503）。所以本模块只认三条规矩：
 * - 最多 3 个请求在飞，其余 FIFO 排队；
 * - 同一 (id | series | hours) 的并发请求共享一个 Promise（去重），不重复打 hub；
 * - 60 秒缓存按同一个键复用；**失败不进缓存** —— 一次网络抖动不该把档案锁死一分钟。
 *
 * 时间档按 hub 的 history_days 生成（1 小时 / 6 小时 / 24 小时 / 7 天）：保留天数不够的
 * 档位直接不出现，免得按钮上的字与图上的窗口对不上。
 */
import { useEffect, useState } from "react"
import { api, normalizeHistory } from "./api.ts"
import type { History } from "./types.ts"

export type HistorySeries = "metrics" | "ping"

export type RangeId = "1h" | "6h" | "24h" | "7d"

export type RangeSpec = { id: RangeId; label: string; hours: number; points: number }

/** 历史缓存有效期：60 秒内反复开档案不重复拉 hub。 */
export const HISTORY_TTL_MS = 60_000
/** 同时在飞的历史请求上限（hub 并发窗口有限）。 */
export const HISTORY_MAX_CONCURRENT = 3

/**
 * 时间档阶梯。points 是画图采样密度（hub 会按 points 分桶）：
 * 窗口越长桶越稀，四张图的点数和阅读密度保持在同一个量级。
 */
const RANGE_LADDER: readonly RangeSpec[] = [
  { id: "1h", label: "1 小时", hours: 1, points: 60 },
  { id: "6h", label: "6 小时", hours: 6, points: 72 },
  { id: "24h", label: "24 小时", hours: 24, points: 96 },
  { id: "7d", label: "7 天", hours: 168, points: 84 },
]

/**
 * 按 hub 的保留天数给出可用的时间档。
 *
 * history_days 缺省按 7 天（老 hub 的契约上限就是 168 小时），并夹到 1–365（hub 自己的
 * 取值范围），最后只留下 hours ≤ 保留窗口的档位 —— 例如保留 1 天时只剩 1/6/24 小时。
 */
export function rangesFor(historyDays: number | undefined): RangeSpec[] {
  const days = typeof historyDays === "number" && Number.isFinite(historyDays) ? Math.floor(historyDays) : 7
  const maxHours = Math.max(1, Math.min(365, days)) * 24
  return RANGE_LADDER.filter((range) => range.hours <= maxHours).map((range) => ({ ...range }))
}

const positiveInt = (value: number, fallback = 1): number =>
  Number.isFinite(value) ? Math.max(1, Math.round(value)) : fallback

/** 请求路径（不带 /api 前缀，api() 负责拼）。导出给单测，不依赖网络。 */
export function historyPath(
  nodeId: number,
  range: Pick<RangeSpec, "hours" | "points">,
  series: HistorySeries,
): string {
  const hours = positiveInt(range.hours)
  const points = positiveInt(range.points)
  const id = Number.isFinite(nodeId) ? Math.max(0, Math.floor(nodeId)) : 0
  return `/nodes/${id}/metrics?hours=${hours}&points=${points}&series=${series}`
}

/** 缓存键 = (id | series | hours)；points 只决定采样密度，同一个窗口共用一个键。 */
export function historyCacheKey(nodeId: number, series: HistorySeries, hours: number): string {
  const id = Number.isFinite(nodeId) ? Math.max(0, Math.floor(nodeId)) : 0
  return `${id}|${series}|${positiveInt(hours)}`
}

/** 取历史原始 JSON 的注入点：生产环境走 api()，单测注入假数据统计并发。 */
export type HistoryFetcher = (path: string) => Promise<unknown>

export interface HistoryQueueOptions {
  maxConcurrent?: number
  ttlMs?: number
  fetcher?: HistoryFetcher
  /** 时钟注入点（单测用假时间验证 TTL）。 */
  now?: () => number
}

export interface HistoryQueue {
  fetch(nodeId: number, range: RangeSpec, series: HistorySeries): Promise<History | null>
  clear(): void
}

interface CacheEntry {
  at: number
  value: History
}

/** 建一条独立队列。模块级只有一条（见下方 loadNodeHistory），单测可另建。 */
export function createHistoryQueue(options: HistoryQueueOptions = {}): HistoryQueue {
  const maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? HISTORY_MAX_CONCURRENT))
  const ttlMs = Math.max(0, options.ttlMs ?? HISTORY_TTL_MS)
  const fetcher: HistoryFetcher = options.fetcher ?? ((path) => api<unknown>(path))
  const now = options.now ?? (() => Date.now())

  const cache = new Map<string, CacheEntry>()
  /** 同 key 在飞请求去重：档案里两张图同时要看同一个窗口，只该发一次。 */
  const inflight = new Map<string, Promise<History | null>>()
  let active = 0
  const waiters: Array<() => void> = []

  const acquire = (): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      waiters.push(() => {
        active += 1
        resolve()
      })
    })
  }

  const release = (): void => {
    active -= 1
    // 名额在 release 的同一个同步片段里交给下一个，保证队列不会空转。
    const next = waiters.shift()
    if (next) next()
  }

  const cacheGet = (key: string): History | null => {
    const hit = cache.get(key)
    if (!hit) return null
    if (now() - hit.at > ttlMs) {
      cache.delete(key)
      return null
    }
    return hit.value
  }

  return {
    fetch(nodeId: number, range: RangeSpec, series: HistorySeries): Promise<History | null> {
      const key = historyCacheKey(nodeId, series, range.hours)
      const cached = cacheGet(key)
      if (cached) return Promise.resolve(cached)
      const running = inflight.get(key)
      if (running) return running

      const task = (async (): Promise<History | null> => {
        await acquire()
        try {
          // 排队期间同 key 的请求可能已经完成并写进缓存，省一次网络。
          const rechecked = cacheGet(key)
          if (rechecked) return rechecked
          try {
            const raw = await fetcher(historyPath(nodeId, range, series))
            const value = normalizeHistory(raw)
            cache.set(key, { at: now(), value })
            return value
          } catch {
            // 失败不缓存：下一次进档案还能重试。
            return null
          }
        } finally {
          release()
          inflight.delete(key)
        }
      })()
      inflight.set(key, task)
      return task
    },

    clear(): void {
      cache.clear()
    },
  }
}

/** 模块级队列：整个档案（以及将来任何图表）共用 3 个并发名额与 60 秒缓存。 */
const sharedQueue = createHistoryQueue()

/** 取一台机器的一段历史；失败返回 null（视图只负责降级文案）。 */
export function loadNodeHistory(nodeId: number, range: RangeSpec, series: HistorySeries): Promise<History | null> {
  return sharedQueue.fetch(nodeId, range, series)
}

/** 清空共享缓存（手动刷新 / 数据源切换 / 单测）。 */
export function clearHistoryCache(): void {
  sharedQueue.clear()
}

/**
 * 单机档案的历史数据：nodeId 为 null（没选中阵地）时静止不动。
 *
 * 切换时间档/线路时保留上一份数据直到新数据到达 —— 骨架屏由 loading 控制，
 * 图表不至于先被清空再重画（那样每点一次时间档都会闪一下）。
 *
 * 实现上把「请求是否已结算」放进取回结果里、loading 在渲染期派生：effect 里只发请求、
 * 不在同步阶段 setState（避免级联渲染，也符合 react 的 effect 约束）。
 */
export function useNodeHistory(
  nodeId: number | null,
  range: RangeSpec,
  series: HistorySeries,
): { data: History | null; loading: boolean; error: boolean } {
  const hours = range.hours
  const points = range.points
  const id = range.id
  const label = range.label
  const requestKey = nodeId === null ? null : `${nodeId}|${series}|${hours}|${points}`

  const [result, setResult] = useState<{ key: string | null; data: History | null; error: boolean }>({
    key: null,
    data: null,
    error: false,
  })

  useEffect(() => {
    if (nodeId === null || requestKey === null) return
    let alive = true
    void loadNodeHistory(nodeId, { id, label, hours, points }, series).then((value) => {
      // 卸载/切档之后迟到的响应直接丢掉，别让旧窗口覆盖新窗口。
      if (!alive) return
      setResult({ key: requestKey, data: value, error: value === null })
    })
    return () => {
      alive = false
    }
  }, [nodeId, requestKey, series, id, label, hours, points])

  if (nodeId === null) return { data: null, loading: false, error: false }
  const settled = result.key === requestKey
  return { data: result.data, loading: !settled, error: settled && result.error }
}
