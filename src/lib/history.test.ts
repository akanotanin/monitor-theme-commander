/// <reference types="node" />
/**
 * history.ts 单测：时间档裁剪、请求路径/缓存键、3 并发队列、同键去重、60s 缓存、
 * 失败不缓存、响应归一化。
 * 跑法：node --experimental-strip-types src/lib/history.test.ts
 *
 * 队列的 fetcher 与时钟都是注入的：不碰网络、不等真实 60 秒。
 */
import assert from "node:assert/strict"
import {
  HISTORY_MAX_CONCURRENT,
  HISTORY_TTL_MS,
  createHistoryQueue,
  historyCacheKey,
  historyPath,
  rangesFor,
  type RangeSpec,
} from "./history.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const RANGE_24H: RangeSpec = { id: "24h", label: "24 小时", hours: 24, points: 48 }
const emptyBody = { metrics: [], ping: [], probes: {}, loss: {} }

/* ────────────────────────────── 时间档 ────────────────────────────── */

const week = rangesFor(7)
assert.deepEqual(
  week.map((range) => range.id),
  ["1h", "6h", "24h", "7d"],
)
assert.deepEqual(
  week.map((range) => range.hours),
  [1, 6, 24, 168],
)
assert.deepEqual(
  week.map((range) => range.label),
  ["1 小时", "6 小时", "24 小时", "7 天"],
)
assert.ok(week.every((range) => range.points > 0), "每档都要有采样密度")

// 老 hub 不给 history_days：按 7 天算（与旧契约的 168 小时上限一致）。
assert.deepEqual(
  rangesFor(undefined).map((range) => range.id),
  ["1h", "6h", "24h", "7d"],
)
assert.deepEqual(
  rangesFor(Number.NaN).map((range) => range.id),
  ["1h", "6h", "24h", "7d"],
)

// 保留 1 天：7 天档不能出现（hours 不得超过 history_days*24）。
assert.deepEqual(
  rangesFor(1).map((range) => range.id),
  ["1h", "6h", "24h"],
)
assert.ok(rangesFor(1).every((range) => range.hours <= 1 * 24))
assert.deepEqual(
  rangesFor(3).map((range) => range.id),
  ["1h", "6h", "24h"],
)
assert.deepEqual(
  rangesFor(0).map((range) => range.id),
  ["1h", "6h", "24h"],
  "非法/为 0 的保留天数按最小 1 天钳",
)
assert.deepEqual(
  rangesFor(30).map((range) => range.id),
  ["1h", "6h", "24h", "7d"],
  "保留更久不会凭空多出档位（契约只有四档）",
)
assert.deepEqual(
  rangesFor(365).map((range) => range.id),
  ["1h", "6h", "24h", "7d"],
)
// 返回值是副本：调用方排序/改写不会污染下一次解析。
const first = rangesFor(7)
first.pop()
assert.equal(rangesFor(7).length, 4)
console.log("rangesFor")

/* ────────────────────────────── 路径 / 缓存键 ────────────────────────────── */

assert.equal(
  historyPath(7, { hours: 24, points: 48 }, "metrics"),
  "/nodes/7/metrics?hours=24&points=48&series=metrics",
)
assert.equal(historyPath(3, { hours: 1, points: 12 }, "ping"), "/nodes/3/metrics?hours=1&points=12&series=ping")
// 非整数/0 取整并夹到 ≥1，别把 hub 打 400；负数节点编号夹成 0。
assert.equal(historyPath(1, { hours: 0, points: 0 }, "ping"), "/nodes/1/metrics?hours=1&points=1&series=ping")
assert.equal(historyPath(1, { hours: 24.4, points: 60.6 }, "metrics"), "/nodes/1/metrics?hours=24&points=61&series=metrics")
assert.equal(historyPath(-3, { hours: 6, points: 10 }, "metrics"), "/nodes/0/metrics?hours=6&points=10&series=metrics")

// 缓存键只认 (id | series | hours)：points 是采样密度，不影响可复用的那一帧。
assert.equal(historyCacheKey(1, "metrics", 24), historyCacheKey(1, "metrics", 24))
assert.notEqual(historyCacheKey(1, "metrics", 24), historyCacheKey(1, "ping", 24))
assert.notEqual(historyCacheKey(1, "metrics", 24), historyCacheKey(1, "metrics", 6))
assert.notEqual(historyCacheKey(1, "metrics", 24), historyCacheKey(2, "metrics", 24))
assert.equal(historyCacheKey(1, "metrics", 24.4), historyCacheKey(1, "metrics", 24), "与 path 用同一套取整")
console.log("historyPath / historyCacheKey")

/* ────────────────────────────── 队列：并发 / 去重 / 缓存 ────────────────────────────── */

// 1) 最多 3 个请求在飞，6 个同时来的请求会把名额用满但不越界。
{
  const calls: string[] = []
  let active = 0
  let peak = 0
  const queue = createHistoryQueue({
    fetcher: async (path) => {
      calls.push(path)
      active += 1
      peak = Math.max(peak, active)
      try {
        await sleep(15)
        return emptyBody
      } finally {
        active -= 1
      }
    },
  })
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map((id) => queue.fetch(id, RANGE_24H, "metrics")))
  assert.equal(results.length, 6)
  assert.ok(results.every((result) => result !== null))
  assert.equal(calls.length, 6)
  assert.equal(peak, HISTORY_MAX_CONCURRENT, `实际并发 ${peak}，应恰好用满 3 个名额`)
  assert.equal(calls[0], historyPath(1, RANGE_24H, "metrics"), "fetcher 收到的就是上面构造的路径")
  console.log("  · 最多 3 并发")
}

// 2) 同一 (id|series|hours) 的并发请求共享一个 Promise，只打一次 hub。
{
  let calls = 0
  const queue = createHistoryQueue({
    fetcher: async () => {
      calls += 1
      await sleep(10)
      return emptyBody
    },
  })
  const [a, b, c] = await Promise.all([
    queue.fetch(9, RANGE_24H, "metrics"),
    queue.fetch(9, RANGE_24H, "metrics"),
    queue.fetch(9, { ...RANGE_24H, points: 999 }, "metrics"), // points 不同、缓存键相同
  ])
  assert.equal(calls, 1, "同键并发只发一次")
  assert.equal(a, b)
  assert.equal(b, c, "共享同一个结果对象")
  console.log("  · 同键去重")
}

// 3) 60 秒缓存：TTL 边界内命中，过期后重新拉。时钟注入，不真等。
{
  let calls = 0
  let clock = 0
  const queue = createHistoryQueue({
    fetcher: async () => {
      calls += 1
      return emptyBody
    },
    now: () => clock,
  })
  await queue.fetch(1, RANGE_24H, "metrics")
  await queue.fetch(1, RANGE_24H, "metrics")
  assert.equal(calls, 1, "60 秒内命中缓存")
  clock = HISTORY_TTL_MS
  await queue.fetch(1, RANGE_24H, "metrics")
  assert.equal(calls, 1, "恰好 60 秒仍算命中（不用等 61 秒才有图）")
  clock = HISTORY_TTL_MS + 1
  await queue.fetch(1, RANGE_24H, "metrics")
  assert.equal(calls, 2, "超过 60 秒重新拉")
  // 不同 series / hours 各自成键，不串缓存。
  await queue.fetch(1, { ...RANGE_24H, hours: 6 }, "metrics")
  await queue.fetch(1, RANGE_24H, "ping")
  assert.equal(calls, 4)
  console.log("  · 60 秒缓存")
}

// 4) 失败不进缓存：下一次还能重试成功，绝不会把档案锁死一分钟。
{
  let calls = 0
  const queue = createHistoryQueue({
    fetcher: async () => {
      calls += 1
      if (calls === 1) throw new Error("hub 503")
      return { metrics: [{ ts: 100, cpu: 12.5, mem_used: 1, disk_used: 2, net_rx: 3, net_tx: 4 }], ping: [], probes: {} }
    },
  })
  assert.equal(await queue.fetch(2, RANGE_24H, "metrics"), null, "失败 → null（视图显示降级文案）")
  const recovered = await queue.fetch(2, RANGE_24H, "metrics")
  assert.ok(recovered !== null)
  assert.equal(calls, 2, "失败不写缓存，第二次真的重新请求")
  assert.equal(recovered.metrics.length, 1, "响应经过 normalizeHistory")
}

// 5) clear() 之后重新请求。
{
  let calls = 0
  const queue = createHistoryQueue({
    fetcher: async () => {
      calls += 1
      return emptyBody
    },
  })
  await queue.fetch(1, RANGE_24H, "metrics")
  queue.clear()
  await queue.fetch(1, RANGE_24H, "metrics")
  assert.equal(calls, 2)
  console.log("  · 失败不缓存 / clear")
}

// 6) 默认参数就是契约：3 并发 / 60 秒。
assert.equal(HISTORY_MAX_CONCURRENT, 3)
assert.equal(HISTORY_TTL_MS, 60_000)
console.log("createHistoryQueue")

console.log("\nhistory.test.ts：全部通过")
