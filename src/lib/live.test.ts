/// <reference types="node" />
/**
 * live.ts 单测：通道状态机（connecting/poll/live/stale/lost/closed）与 WS 帧解码
 * （文本 / gzip 二进制 / ArrayBuffer）。
 * 跑法：node --experimental-strip-types src/lib/live.test.ts
 *
 * 状态推进是导出纯函数，直接喂事件序列；不解压整条 WS 连接，只测帧解码本身。
 */
import assert from "node:assert/strict"
import { gzipSync } from "node:zlib"
import {
  LOST_MS,
  POLL_MS,
  STALE_MS,
  WS_BACKOFF_MS,
  advanceChannel,
  decodeFrame,
  initialChannelState,
  type ChannelEvent,
  type ChannelState,
} from "./live.ts"

/* ────────────────────────────── 常量契约 ────────────────────────────── */

assert.equal(STALE_MS, 12_000)
assert.equal(LOST_MS, 30_000)
assert.equal(POLL_MS, 5_000)
assert.deepEqual([...WS_BACKOFF_MS], [5_000, 10_000, 30_000])
console.log("时间常量与 DESIGN §5.1 一致")

/* ────────────────────────────── 初始态 ────────────────────────────── */

const initial = initialChannelState(1_000)
assert.deepEqual(initial, { channel: "connecting", lastFrameAt: 0, startedAt: 1_000, error: null, closed: false })
console.log("initialChannelState")

/* ────────────────────────────── 正向迁移 ────────────────────────────── */

// 握手成功不算健康：等第一帧。
assert.equal(advanceChannel(initial, { type: "ws-open" }).channel, "connecting")
// 首帧从轮询来：先落到 POLL（数据有了，但实时链路还没证实）。
const polled = advanceChannel(initial, { type: "poll-frame", now: 2_000 })
assert.equal(polled.channel, "poll")
assert.equal(polled.lastFrameAt, 2_000)
// WS 健康帧：POLL → LIVE。
const live = advanceChannel(polled, { type: "frame", now: 4_000 })
assert.equal(live.channel, "live")
assert.equal(live.lastFrameAt, 4_000)
// LIVE 期间手动刷新（轮询帧）不该把灯打回 POLL。
assert.equal(advanceChannel(live, { type: "poll-frame", now: 5_000 }).channel, "live")
// 12 秒无健康帧 → STALE。
const stale = advanceChannel(live, { type: "watchdog", now: 4_000 + STALE_MS })
assert.equal(stale.channel, "stale")
// 30 秒无健康帧 → LOST。
const lost = advanceChannel(stale, { type: "watchdog", now: 4_000 + LOST_MS })
assert.equal(lost.channel, "lost")
// LOST 期间轮询恢复 → POLL（实时链路还没回来，不能直接冒充 LIVE）。
const recoveredPoll = advanceChannel(lost, { type: "poll-frame", now: 4_000 + LOST_MS + 1_000 })
assert.equal(recoveredPoll.channel, "poll")
assert.equal(recoveredPoll.lastFrameAt, 4_000 + LOST_MS + 1_000)
// 健康帧恢复 → LIVE。
assert.equal(advanceChannel(recoveredPoll, { type: "frame", now: 4_000 + LOST_MS + 2_000 }).channel, "live")
console.log("connecting → poll → live → stale → lost → poll → live")

// LIVE 时 WS 断开 → 立刻落到轮询兜底（数据还在，不闪空表）。
const dropped = advanceChannel(live, { type: "ws-down", now: 6_000, error: "实时链路中断" })
assert.equal(dropped.channel, "poll")
assert.equal(dropped.error, "实时链路中断")
assert.equal(dropped.lastFrameAt, 4_000, "断链不清空上一帧时刻")
// 从没拿到过数据时 WS 断开：还是 connecting（数据层自己在重试）。
const earlyDown = advanceChannel(initial, { type: "ws-down", now: 1_500 })
assert.equal(earlyDown.channel, "connecting")
// 已处于 stale 时 WS 断开：保持 stale，等健康帧/看门狗。
assert.equal(advanceChannel(stale, { type: "ws-down", now: 6_000 }).channel, "stale")
// lost 时 WS 断开：保持 lost（重连循环里别退回 poll 造成灯闪）。
assert.equal(advanceChannel(lost, { type: "ws-down", now: 6_000 }).channel, "lost")
// ws-open 只是握手：哪一档都不变。
assert.equal(advanceChannel(stale, { type: "ws-open" }), stale)
assert.equal(advanceChannel(lost, { type: "ws-open" }), lost)
console.log("ws-down / ws-open 的边界")

// 看门狗阈值：不足 12s 不动；恰好 12s 进 stale；达到 30s 直接 lost（不是先 stale 再等下一跳）。
const atPoll = initialChannelState(0)
const pollAt5 = advanceChannel(advanceChannel(atPoll, { type: "poll-frame", now: 5_000 }), { type: "ws-open" })
assert.equal(advanceChannel(pollAt5, { type: "watchdog", now: 5_000 + STALE_MS - 1 }).channel, "poll")
assert.equal(advanceChannel(pollAt5, { type: "watchdog", now: 5_000 + STALE_MS }).channel, "stale")
assert.equal(advanceChannel(pollAt5, { type: "watchdog", now: 5_000 + LOST_MS }).channel, "lost")
// 从未收到帧：用挂载时刻做基线，同样按 12s/30s 降级（界面先「正在建立指挥链路」，再说实话）。
const never = initialChannelState(0)
assert.equal(advanceChannel(never, { type: "watchdog", now: STALE_MS - 1 }).channel, "connecting")
assert.equal(advanceChannel(never, { type: "watchdog", now: STALE_MS }).channel, "stale")
assert.equal(advanceChannel(never, { type: "watchdog", now: LOST_MS }).channel, "lost")
console.log("看门狗基线（最后一帧 / 挂载时刻）")

// 错误文案：失败播种、健康帧清空；降级/恢复不允许留着旧错误。
const failed = advanceChannel(initial, { type: "fetch-fail", now: 1_200, error: "网络不可达" })
assert.equal(failed.channel, "connecting", "一次失败不跳灯，交给看门狗")
assert.equal(failed.error, "网络不可达")
assert.equal(advanceChannel(failed, { type: "frame", now: 2_000 }).error, null)
assert.equal(advanceChannel(failed, { type: "poll-frame", now: 2_000 }).error, null)
console.log("错误文案的播种与清空")

/* ────────────────────────────── closed 终态 ────────────────────────────── */

const authed = advanceChannel(live, { type: "auth", now: 7_000 })
assert.equal(authed.channel, "closed")
assert.equal(authed.closed, true)
assert.equal(authed.error, null)
const afterClosed: ChannelEvent[] = [
  { type: "frame", now: 8_000 },
  { type: "poll-frame", now: 8_000 },
  { type: "ws-open" },
  { type: "ws-down", now: 8_000, error: "x" },
  { type: "fetch-fail", now: 8_000, error: "x" },
  { type: "auth", now: 8_000 },
  { type: "watchdog", now: 99_000 },
]
for (const event of afterClosed) {
  assert.equal(advanceChannel(authed, event), authed, `closed 是终态，${event.type} 不得复活通道`)
}
assert.equal(advanceChannel(initial, { type: "auth", now: 0 }).closed, true, "任何阶段 401/403 都直接终态")
console.log("closed 终态")

/* ────────────────────────────── 帧解码 ────────────────────────────── */

const payload = JSON.stringify({ nodes: [{ id: 1, name: "东京-01" }] })

// 文本帧（旧 hub / 站长登录视图）原样返回。
assert.equal(await decodeFrame(payload), payload)
// gzip 二进制帧（hub 1.4.0 的 ?gzip 通道，binaryType=blob）。
const gzipped = new Blob([new Uint8Array(gzipSync(Buffer.from(payload, "utf8")))])
const decoded = await decodeFrame(gzipped)
assert.equal(decoded, payload)
assert.deepEqual((JSON.parse(decoded) as { nodes: { name: string }[] }).nodes[0]?.name, "东京-01")
// 裸 ArrayBuffer（个别环境把二进制按 arraybuffer 交付）也要能读。
const buffer = new TextEncoder().encode(payload).buffer
assert.equal(await decodeFrame(buffer), payload)

// ★ 关键：gzip 帧如果被交付成 ArrayBuffer（扩展注入 / 被 polyfill 的 WebSocket /
// 部分 WebView 会无视 binaryType），必须按魔数解压 —— 直接 TextDecoder 会得到乱码，
// JSON.parse 失败后整条实时链路静默只剩轮询。
const gzBytes = new Uint8Array(gzipSync(Buffer.from(payload, "utf8")))
const gzBuffer = gzBytes.buffer.slice(gzBytes.byteOffset, gzBytes.byteOffset + gzBytes.byteLength)
assert.equal(await decodeFrame(gzBuffer), payload, "gzip 的 ArrayBuffer 也要解压")
assert.equal(await decodeFrame(new DataView(gzBuffer)), payload, "DataView 形态同样解压")
// 未压缩的二进制不许误判成 gzip（魔数 0x1f 0x8b 才会解压）
assert.equal(await decodeFrame(new DataView(new TextEncoder().encode(payload).buffer)), payload)
// 认不出的帧类型直接失败，由解压链丢掉并等下一帧。
await assert.rejects(() => decodeFrame(123), /无法识别/u)
console.log("decodeFrame（文本 / gzip / ArrayBuffer）")

/* ────────────────────────────── 状态对象不可变 ────────────────────────────── */

// 纯函数不原地改传入状态（React 依赖引用变化重渲染）。
const snapshot: ChannelState = { ...live }
advanceChannel(snapshot, { type: "watchdog", now: 99_000 })
assert.deepEqual(snapshot, live, "advanceChannel 不得原地修改入参")
console.log("advanceChannel 保持入参不可变")

console.log("\nlive.test.ts：全部通过")
