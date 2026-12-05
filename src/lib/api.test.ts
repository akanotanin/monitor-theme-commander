/// <reference types="node" />
/**
 * api.ts 单测：错误归类、/api/me、/api/nodes（含坏帧/缺字段/可选字段降级）、
 * 历史归一化、离线秒数的 hub 时钟优先。
 * 跑法：node --experimental-strip-types src/lib/api.test.ts
 *
 * 网络用 globalThis.fetch 假实现（api() 直接调全局 fetch），与真实 hub 无关。
 */
import assert from "node:assert/strict"
import {
  ApiError,
  api,
  describeApiError,
  normalizeHistory,
  normalizeMe,
  normalizeNodes,
  offlineSeconds,
} from "./api.ts"
import type { Node } from "./types.ts"

/* ────────────────────────────── /api/me ────────────────────────────── */

assert.deepEqual(normalizeMe({ authed: true, github: true, site_name: "远东指挥所", public_page: true, history_days: 7 }), {
  authed: true,
  github: true,
  site_name: "远东指挥所",
  public_page: true,
  history_days: 7,
})
// 老 hub / 坏响应：字段类型不对就回默认，不抛。
const fallbackMe = normalizeMe({ authed: "yes", site_name: "", public_page: 0, history_days: "7" })
assert.equal(fallbackMe.authed, false, "authed 只认真布尔")
assert.equal(fallbackMe.site_name, "Monitor", "空站名兜底平台名")
assert.equal(fallbackMe.public_page, true, "只有明确 false 才算关站")
assert.equal(fallbackMe.history_days, undefined, "字符串天数不接受")
assert.equal(normalizeMe(null).site_name, "Monitor")
// hub 契约是 1–365 天：超界夹回，别把时间档排成几百个。
assert.equal(normalizeMe({ history_days: 9999 }).history_days, 365)
assert.equal(normalizeMe({ history_days: 0 }).history_days, 1)
assert.equal(normalizeMe({ history_days: 7.9 }).history_days, 7)
console.log("normalizeMe")

/* ────────────────────────────── /api/nodes ────────────────────────────── */

const metrics = {
  uptime: 1000,
  cpu: 42.5,
  load: [0.5, 0.4, 0.3],
  mem_total: 2048,
  mem_used: 1024,
  swap_total: 512,
  swap_used: 128,
  disk_total: 4096,
  disk_used: 2048,
  net_rx: 10,
  net_tx: 20,
  total_rx: 100,
  total_tx: 200,
  month_rx: 300,
  month_tx: 400,
  day_rx: 5,
  day_tx: 6,
  tcp: 7,
  udp: 8,
  procs: 9,
}
const node = {
  id: 1,
  name: "东京-01",
  sort: 10,
  public: true,
  online: true,
  country: "jp",
  group: " 东瀛战区 ",
  public_remark: "第一岛链",
  last_seen: 1700000000,
  last_seen_ago: 12,
  metrics,
  os: "Debian",
  kernel: "6.1",
  arch: "x86_64",
  virt: "kvm",
  cpu_name: "EPYC",
  cpu_cores: 4,
  mem_total: 2048,
  swap_total: 512,
  disk_total: 4096,
  agent_version: "1.6.3",
  price: 5,
  currency: "usd",
  billing_cycle: "monthly",
  expires_at: "2026-12-31T00:00:00Z",
  expires_in: 26,
  traffic_limit: 1000,
  traffic_mode: "sum",
  traffic_reset_day: 1,
  traffic_base: 1000,
  total_rx: 100,
  total_tx: 200,
  month_rx: 300,
  month_tx: 400,
  month_used: 700,
  month_start: "2026-12-01",
  day_rx: 5,
  day_tx: 6,
}

// 两种帧形状都收：{nodes:[…]} 与裸数组。
const wrapped = normalizeNodes({ nodes: [node] })
assert.ok(wrapped && wrapped.length === 1)
assert.equal(wrapped[0]?.name, "东京-01")
assert.equal(wrapped[0]?.country, "JP", "国家码统一大写（地图/旗帜按它查表）")
assert.equal(wrapped[0]?.group, "东瀛战区", "分组去首尾空格")
assert.equal(wrapped[0]?.currency, "USD", "币种统一大写")
assert.equal(wrapped[0]?.month_used, 700)
assert.equal(wrapped[0]?.traffic_base, 1000)
assert.equal(normalizeNodes([node])?.length, 1, "裸数组形状可用")
assert.deepEqual(normalizeNodes([]), [], "空数组是合法的「暂无阵地」")
assert.equal(normalizeNodes({ error: "boom" }), null, "整帧形状不对 → null（保留上一帧）")
assert.equal(normalizeNodes("nope"), null)
assert.equal(normalizeNodes(null), null)

// 单条缺 id/name 只丢这一条，其余照收。
const mixed = normalizeNodes({
  nodes: [node, { id: 2 }, { name: "无编号" }, { id: "3", name: "字符串编号" }, { id: 4, name: "   " }, null, 42],
})
assert.ok(mixed)
assert.deepEqual(
  mixed.map((n) => n.id),
  [1],
  "缺 id/name 的条目逐条丢弃",
)

// metrics 的 REQUIRED 缺一项：整块读数置 null，但节点留下（仍可显示在岗/失联）。
for (const missing of ["uptime", "cpu", "mem_total", "mem_used", "disk_total", "disk_used", "net_rx", "net_tx"]) {
  const raw = { ...node, metrics: { ...metrics, [missing]: undefined } }
  const parsed = normalizeNodes({ nodes: [raw] })?.[0]
  assert.equal(parsed?.metrics, null, `缺 ${missing} 时整块读数作废`)
  assert.equal(parsed?.name, "东京-01", "读数坏了不能把节点也丢了")
}
// 坏数值（NaN / Infinity / 字符串）与缺项同罪。
for (const patch of [{ cpu: Number.NaN }, { net_rx: Number.POSITIVE_INFINITY }, { mem_used: "1" }, { net_tx: null }]) {
  const raw = { ...node, metrics: { ...metrics, ...patch } }
  assert.equal(normalizeNodes({ nodes: [raw] })?.[0]?.metrics, null)
}
// 可选字段缺了只是少一列：补 null，绝不连累整块读数。
const oldAgent = normalizeNodes({
  nodes: [{ ...node, metrics: { ...metrics, load: null, tcp: undefined, udp: null, procs: "x", month_rx: null, total_rx: undefined } }],
})?.[0]
assert.ok(oldAgent?.metrics)
assert.equal(oldAgent.metrics.load, null)
assert.equal(oldAgent.metrics.tcp, null)
assert.equal(oldAgent.metrics.udp, null)
assert.equal(oldAgent.metrics.procs, null)
assert.equal(oldAgent.metrics.month_rx, null)
assert.equal(oldAgent.metrics.total_rx, null)
assert.equal(oldAgent.metrics.cpu, 42.5, "可选字段缺失不影响必填读数")
// load 必须是三个有限数，否则按「不报」处理。
const badLoad = normalizeNodes({ nodes: [{ ...node, metrics: { ...metrics, load: [1, 2] } }] })?.[0]
assert.equal(badLoad?.metrics?.load, null)
const goodLoad = normalizeNodes({ nodes: [{ ...node, metrics: { ...metrics, load: [1, "2", 3] } }] })?.[0]
assert.equal(goodLoad?.metrics?.load, null)
// metrics 整个是 null（老 agent 只报存活）：保留节点，读数为 null。
assert.equal(normalizeNodes({ nodes: [{ ...node, metrics: null }] })?.[0]?.metrics, null)

// 可选字段的类型校验与默认值。
const sparse = normalizeNodes({
  nodes: [
    {
      id: 9,
      name: "首尔-02",
      metrics: null,
      group: "",
      public_remark: 123,
      last_seen_ago: null,
      expires_at: "",
      expires_in: Number.NaN,
      traffic_base: null,
      currency: "",
      billing_cycle: "",
      public: 0,
      hostname: 42,
    },
  ],
})?.[0]
assert.ok(sparse)
assert.equal(sparse.group, undefined, "空分组 = 未编组")
assert.equal(sparse.public_remark, null)
assert.equal(sparse.last_seen_ago, null)
assert.equal(sparse.expires_at, null)
assert.equal(sparse.expires_in, null)
assert.equal(sparse.traffic_base, null)
assert.equal(sparse.currency, "CNY", "没币种按人民币")
assert.equal(sparse.billing_cycle, "month")
assert.equal(sparse.traffic_mode, "sum")
assert.equal(sparse.public, true, "只有明确 false 才是不公开")
assert.equal(sparse.hostname, undefined)
assert.equal(sparse.sort, 0)
assert.equal(sparse.last_seen, 0)
console.log("normalizeNodes")

/* ────────────────────────────── 流量口径（traffic_base） ────────────────────────────── */

// hub 1.6.0 起直接下发 traffic_base；缺失时要能从配额量级推断，且宁可不猜也不猜错。
const trafficBaseOf = (over: Record<string, unknown>): number | null =>
  normalizeNodes({ nodes: [{ id: 1, name: "x", ...over }] })?.[0]?.traffic_base ?? null
const TiB = 1024 ** 4
const TB = 1000 ** 4
assert.equal(trafficBaseOf({ traffic_base: 1000, traffic_limit: TB }), 1000, "显式值优先")
assert.equal(trafficBaseOf({ traffic_base: 1024, traffic_limit: TiB }), 1024)
assert.equal(trafficBaseOf({ traffic_base: 333 }), null, "非法显式值不当真")
assert.equal(trafficBaseOf({ traffic_limit: TiB }), 1024, "1 TiB 规整数 → 1024 进制")
assert.equal(trafficBaseOf({ traffic_limit: TB }), 1000, "1 TB 规整数 → 1000 进制")
assert.equal(trafficBaseOf({ traffic_limit: 2 * TiB }), 1024)
assert.equal(trafficBaseOf({ traffic_limit: 3 * TB }), 1000)
assert.equal(trafficBaseOf({ traffic_limit: 512 * 1024 ** 3 }), null, "512 GiB 在两种进制下都不干净 → 不猜")
assert.equal(trafficBaseOf({ traffic_limit: 500 * 1000 ** 3 }), null, "500 GB 同理 → 不猜")
assert.equal(trafficBaseOf({ traffic_limit: 500 }), null, "配额太小无法推断")
assert.equal(trafficBaseOf({}), null, "没有任何线索 → null（调用方按 1024 显示）")
console.log("trafficBase")

/* ────────────────────────────── 历史 ────────────────────────────── */

// 时间戳用真实量级的 epoch 秒（hub 就是这个单位，见 api.ts 的 toEpochMs）
const S = 1_796_428_140
const history = normalizeHistory({
  metrics: [
    { ts: S, cpu: 12.5, mem_used: 1, disk_used: 2, net_rx: 3, net_tx: 4, swap_used: 5 },
    { ts: S + 60, cpu: 13 }, // 缺必填读数 → 丢点
    { ts: "坏", cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1 },
    { cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1 }, // 缺 ts
    null,
    "nope",
  ],
  ping: [
    { task_id: 1, ts: S, latency: 8, band: [7, 9], loss: 0 },
    { task_id: 2, ts: S + 60, latency: null },
    { task_id: 3, ts: S + 120, latency: 5, band: [1] },
    { task_id: 4 }, // 缺 ts
    { ts: S }, // 缺 task_id
    { task_id: 5, ts: S + 180, latency: "8" }, // latency 坏 → null
  ],
  probes: { telecom: "电信", unicom: "联通", bad: 7 },
  loss: { telecom: 0.5, bad: "x" },
  extra: "ignored",
})
assert.equal(history.metrics.length, 1, "坏点逐条丢弃，不整帧作废")
assert.deepEqual(history.metrics[0], {
  ts: S * 1000, // 秒 → 毫秒
  cpu: 12.5,
  mem_used: 1,
  disk_used: 2,
  net_rx: 3,
  net_tx: 4,
  swap_used: 5,
})
assert.equal(history.ping.length, 4)
assert.equal(history.ping[0]?.latency, 8)
assert.deepEqual(history.ping[0]?.band, [7, 9])
assert.equal(history.ping[1]?.latency, null, "超时点保留，latency=null（画断线）")
assert.equal(history.ping[2]?.band, undefined, "band 不是两个数就不带")
assert.equal(history.ping[3]?.latency, null)
assert.deepEqual(history.probes, { telecom: "电信", unicom: "联通" }, "线路名只认字符串")
assert.deepEqual(history.loss, { telecom: 0.5 }, "丢包率只认数字")
// 整帧坏 / 缺键：给空表，不抛。
const empty = normalizeHistory(null)
assert.deepEqual(empty, { metrics: [], ping: [], probes: {}, loss: {} })
assert.deepEqual(normalizeHistory({ metrics: "x", ping: 7 }).metrics, [])

// ★ hub 的历史接口下发 **epoch 秒**（真实样本 1796428140），不是毫秒。
// 不换算会让所有历史曲线的时间轴回到 1970 年 —— 差三个数量级，图看起来还"正常"。
{
  const sec = 1_796_428_140
  const fromSec = normalizeHistory({
    metrics: [{ ts: sec, cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1 }],
    ping: [{ task_id: 1, ts: sec, latency: 8 }],
  })
  assert.equal(fromSec.metrics[0]?.ts, sec * 1000, "秒 → 毫秒")
  assert.equal(fromSec.ping[0]?.ts, sec * 1000, "ping 的 ts 同样换算")
  assert.ok(new Date(fromSec.metrics[0]!.ts).getFullYear() > 2000, "换算后不该落在 1970 年")

  // 已经是毫秒的输入（自建代理/未来 hub）不许再乘一次
  const fromMs = normalizeHistory({
    metrics: [{ ts: sec * 1000, cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1 }],
    ping: [],
  })
  assert.equal(fromMs.metrics[0]?.ts, sec * 1000, "毫秒输入保值，不重复换算")
}
console.log("normalizeHistory")

/* ────────────────────────────── 离线秒数 ────────────────────────────── */

const offlineNode = (over: Record<string, unknown>): Node => {
  const parsed = normalizeNodes({ nodes: [{ id: 1, name: "x", metrics: null, ...over }] })
  assert.ok(parsed?.[0])
  return parsed[0]
}
// hub 1.4.0 的 last_seen_ago 是按 hub 时钟算的：访客时钟离谱也不影响。
assert.equal(offlineSeconds(offlineNode({ last_seen: 999, last_seen_ago: 120 }), 1e12), 120)
assert.equal(offlineSeconds(offlineNode({ last_seen: 0, last_seen_ago: 0 })), 0)
// 老 hub 没有 last_seen_ago：退回「现在 − last_seen」，只在访客时钟准的时候对。
assert.equal(offlineSeconds(offlineNode({ last_seen: 1000, last_seen_ago: null }), 1_005_000), 5)
assert.equal(offlineSeconds(offlineNode({ last_seen: 1000, last_seen_ago: null }), 995_000), 0, "访客时钟偏快也不出负数")
// 从未上报 → null（界面显示 — / 首次）。
assert.equal(offlineSeconds(offlineNode({ last_seen: 0, last_seen_ago: null })), null)
assert.equal(offlineSeconds(offlineNode({ last_seen: -1, last_seen_ago: null })), null)
console.log("offlineSeconds")

/* ────────────────────────────── 错误归类 ────────────────────────────── */

assert.equal(describeApiError(new ApiError(0, "x", "timeout")), "连接超时")
assert.equal(describeApiError(new ApiError(0, "x", "net")), "网络不可达")
assert.equal(describeApiError(new ApiError(200, "x", "parse")), "数据格式错误")
assert.equal(describeApiError(new ApiError(0, "x", "abort")), "请求已取消")
assert.equal(describeApiError(new ApiError(401, "x")), "权限不足")
assert.equal(describeApiError(new ApiError(403, "x")), "权限不足")
assert.equal(describeApiError(new ApiError(404, "x")), "接口不存在")
assert.equal(describeApiError(new ApiError(503, "x")), "服务繁忙")
assert.equal(describeApiError(new ApiError(500, "x")), "HTTP 500")
assert.equal(describeApiError(new Error("炸了")), "炸了")
assert.equal(describeApiError("字符串异常"), "未知错误")
console.log("describeApiError")

/* ────────────────────────────── api() 封装 ────────────────────────────── */

const realFetch = globalThis.fetch
interface FetchStub {
  calls: string[]
  restore(): void
}

function stubFetch(handler: (init?: RequestInit) => Response | Promise<Response>): FetchStub {
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url
    calls.push(url)
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError")
    return handler(init)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = realFetch
    },
  }
}

{
  const net = stubFetch(() => new Response(JSON.stringify({ nodes: [] }), { status: 200, headers: { "content-type": "application/json" } }))
  try {
    const data = await api<{ nodes: unknown[] }>("/nodes", { signal: new AbortController().signal })
    assert.deepEqual(data, { nodes: [] })
    assert.equal(net.calls[0], "/api/nodes", "统一拼 /api 前缀")
  } finally {
    net.restore()
  }
}
{
  const net = stubFetch(() => new Response(null, { status: 204 }))
  try {
    assert.equal(await api<undefined>("/nodes"), undefined, "204 无正文")
  } finally {
    net.restore()
  }
}
{
  const net = stubFetch(() => new Response("不是 JSON", { status: 200 }))
  try {
    await assert.rejects(
      () => api("/nodes"),
      (error: unknown) => error instanceof ApiError && error.code === "parse" && error.status === 200,
      "200 但不是 JSON → parse",
    )
  } finally {
    net.restore()
  }
}
{
  const net = stubFetch(() => new Response("nope", { status: 500, statusText: "Internal Server Error" }))
  try {
    await assert.rejects(
      () => api("/nodes"),
      (error: unknown) => error instanceof ApiError && error.code === "http" && error.status === 500,
      "非 2xx → http",
    )
  } finally {
    net.restore()
  }
}
{
  const net = stubFetch(() => {
    throw new TypeError("Failed to fetch")
  })
  try {
    await assert.rejects(
      () => api("/nodes"),
      (error: unknown) => error instanceof ApiError && error.code === "net" && error.status === 0,
      "网络层异常 → net",
    )
  } finally {
    net.restore()
  }
}
{
  const net = stubFetch(() => new Response("{}", { status: 200 }))
  try {
    const aborted = new AbortController()
    aborted.abort()
    await assert.rejects(
      () => api("/nodes", { signal: aborted.signal }),
      (error: unknown) => error instanceof ApiError && error.code === "abort",
      "调用方主动取消 → abort（上层静默）",
    )
  } finally {
    net.restore()
  }
}
{
  // 老浏览器（无 AbortSignal.any）：超时不许被调用方 signal 顶掉 —— 否则请求永远挂着。
  const realAny = AbortSignal.any
  Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true })
  const slowly = stubFetch(
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
      }) as unknown as Response,
  )
  try {
    const started = Date.now()
    await assert.rejects(
      () => api("/nodes", { signal: new AbortController().signal }),
      (error: unknown) => error instanceof ApiError && error.code === "timeout",
      "没有 AbortSignal.any 时仍要在 12 秒超时",
    )
    const waited = Date.now() - started
    assert.ok(waited >= 11_000 && waited < 20_000, `超时应在 12s 左右触发，实际 ${waited}ms`)
  } finally {
    Object.defineProperty(AbortSignal, "any", { value: realAny, configurable: true })
    slowly.restore()
  }
}
console.log("api()")

console.log("\napi.test.ts：全部通过")
