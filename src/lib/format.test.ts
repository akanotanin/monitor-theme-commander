/// <reference types="node" />
/**
 * format.ts 单测：字节/速率/百分比/时长/时刻/金额/派生读数的显示口径与兜底。
 * 跑法：node --experimental-strip-types src/lib/format.test.ts
 *
 * 断言直接写死期望字符串：这些是「指挥所里所有读数长什么样」的唯一事实来源，
 * 改口径就该在这里改，而不是在某个组件里悄悄漂移。
 */
import assert from "node:assert/strict"
import {
  expiresInDays,
  fmtAgo,
  fmtBytes,
  fmtClock,
  fmtDate,
  fmtDuration,
  fmtMoney,
  fmtNumber,
  fmtPct,
  fmtRate,
  fmtUptime,
  trafficRatio,
  trafficUsed,
} from "./format.ts"
import type { Node } from "./types.ts"

const KIB = 1024
const GIB = KIB ** 3

const makeNode = (over: Partial<Node> = {}): Node => ({
  id: 1,
  name: "东京-01",
  sort: 10,
  public: true,
  online: true,
  country: "JP",
  last_seen: 0,
  metrics: null,
  os: "",
  kernel: "",
  arch: "x86_64",
  virt: "",
  cpu_name: "",
  cpu_cores: 2,
  mem_total: 0,
  swap_total: 0,
  disk_total: 0,
  agent_version: "",
  price: 0,
  currency: "CNY",
  billing_cycle: "month",
  expires_at: null,
  traffic_limit: 0,
  traffic_mode: "sum",
  traffic_reset_day: 1,
  total_rx: 0,
  total_tx: 0,
  month_rx: 0,
  month_tx: 0,
  month_start: "",
  day_rx: 0,
  day_tx: 0,
  ...over,
})

/* ────────────────────────────── 字节 / 速率 / 百分比 ────────────────────────────── */

assert.equal(fmtBytes(0), "0 B")
assert.equal(fmtBytes(1023), "1023 B")
assert.equal(fmtBytes(1024), "1.0 KB")
assert.equal(fmtBytes(1536), "1.5 KB") // 1.5 KiB
assert.equal(fmtBytes(512 * KIB), "512 KB", "≥100 取整，不带小数")
assert.equal(fmtBytes(1.5 * KIB ** 2), "1.5 MB")
assert.equal(fmtBytes(2 * GIB), "2.0 GB")
assert.equal(fmtBytes(3.25 * GIB, 1024), "3.3 GB", "默认一位小数")
assert.equal(fmtBytes(1536, 1024, 2), "1.50 KB", "显式小数位优先")
// 四舍五入把 999.6 KB 抬到 1024 KB 时进位成 1.0 MB，别印出「1024 KB」这种非规范读数。
assert.equal(fmtBytes(1023.6 * KIB), "1.0 MB")
assert.equal(fmtBytes(1_500_000, 1000), "1.5 MB", "base=1000 时按千进位")
assert.equal(fmtBytes(1_500_000_000, 1000), "1.5 GB")
assert.equal(fmtBytes(999, 1000), "999 B")
assert.equal(fmtBytes(Number.NaN), "—")
assert.equal(fmtBytes(Number.POSITIVE_INFINITY), "—")
assert.equal(fmtBytes(-1), "—", "负字节没有意义，显示 —")
console.log("fmtBytes")

assert.equal(fmtRate(0), "0 B/s")
assert.equal(fmtRate(1536), "1.5 KB/s")
assert.equal(fmtRate(21.2 * KIB ** 2), "21.2 MB/s")
assert.equal(fmtRate(Number.NaN), "—")
assert.equal(fmtRate(-1), "—")
assert.equal(fmtRate(1000, 1000), "1.0 KB/s")
// 单位上限：流量累计字段在老 hub 上可能超过 PB，绝不能显示成「1024 PB」这种不存在的单位。
assert.equal(fmtBytes(1024 ** 5), "1.0 PB")
assert.equal(fmtBytes(1024 ** 6), "1.0 EB")
assert.equal(fmtBytes(1024 ** 7), "1.0 ZB")
assert.equal(fmtBytes(1000 ** 6, 1000), "1.0 EB", "1000 进制同样到 EB")
assert.ok(!fmtBytes(1024 ** 6).includes("1024"), "超 PB 不再显示 1024 PB")
console.log("fmtRate")

assert.equal(fmtPct(75.4), "75%")
assert.equal(fmtPct(8.53), "8.5%", "个位数保留一位，小读数不被抹平")
assert.equal(fmtPct(100), "100%")
assert.equal(fmtPct(0), "0.0%")
assert.equal(fmtPct(75.4, 2), "75.40%")
assert.equal(fmtPct(Number.NaN), "—")
assert.equal(fmtPct(Number.NEGATIVE_INFINITY), "—")
console.log("fmtPct")

/* ────────────────────────────── 时长 ────────────────────────────── */

assert.equal(fmtDuration(0), "0 秒")
assert.equal(fmtDuration(59), "59 秒")
assert.equal(fmtDuration(60), "1 分")
assert.equal(fmtDuration(2 * 3600 + 14 * 60), "2 小时 14 分", "DESIGN §3.2 的「联络中断 2 小时 14 分」")
assert.equal(fmtDuration(3 * 86400 + 4 * 3600), "3 天 4 小时")
assert.equal(fmtDuration(3 * 86400), "3 天")
assert.equal(fmtDuration(-1), "—")
assert.equal(fmtDuration(Number.NaN), "—")
console.log("fmtDuration")

assert.equal(fmtUptime(0), "0 秒")
assert.equal(fmtUptime(90), "1 分")
assert.equal(fmtUptime(3600 + 5 * 60), "1 时 05 分", "小时/分钟补零对齐")
assert.equal(fmtUptime(37 * 86400 + 4 * 3600 + 33 * 60), "37 天 04 时", "DESIGN §6.1 的例子")
assert.equal(fmtUptime(Number.POSITIVE_INFINITY), "—")
console.log("fmtUptime")

/* ────────────────────────────── 时刻 / 日期 ────────────────────────────── */

// 同一瞬：UTC 12-04 19:41:22 = 北京 12-05 03:41:22。站点时钟按北京时间（DESIGN §4.1）。
assert.deepEqual(fmtClock(new Date("2026-12-04T19:41:22Z")), {
  local: "03:41:22",
  utc: "19:41:22Z",
  date: "2026-12-05",
})
// 北京午夜：hourCycle h23 不能印成 24:00:00。
assert.equal(fmtClock(new Date("2026-12-04T16:00:00Z")).local, "00:00:00")
assert.deepEqual(fmtClock(new Date("invalid")), { local: "--:--:--", utc: "--:--:--Z", date: "—" })
const clockNow = fmtClock()
assert.match(clockNow.local, /^\d{2}:\d{2}:\d{2}$/u)
assert.match(clockNow.utc, /^\d{2}:\d{2}:\d{2}Z$/u)
assert.match(clockNow.date, /^\d{4}-\d{2}-\d{2}$/u)
console.log("fmtClock")

assert.equal(fmtAgo(0), "刚刚")
assert.equal(fmtAgo(9), "刚刚")
assert.equal(fmtAgo(12), "12 秒前")
assert.equal(fmtAgo(120), "2 分钟前")
assert.equal(fmtAgo(3 * 3600), "3 小时前")
assert.equal(fmtAgo(4 * 86400), "4 天前")
assert.equal(fmtAgo(-5), "刚刚", "时钟偏差导致的负数按刚刚算")
assert.equal(fmtAgo(Number.NaN), "—")
console.log("fmtAgo")

assert.equal(fmtDate("2026-12-05"), "2026-12-05")
assert.equal(fmtDate("2026-12-05T00:00:00Z"), "2026-12-05")
assert.equal(fmtDate("2026-12-04T19:41:22Z"), "2026-12-05", "按北京日历日")
assert.equal(fmtDate("not-a-date"), "—")
assert.equal(fmtDate(null), "—")
console.log("fmtDate")

/* ────────────────────────────── 金额 / 数字 ────────────────────────────── */

assert.equal(fmtMoney(47, "CNY"), "¥47.00")
assert.equal(fmtMoney(5.99, "USD"), "$5.99")
assert.equal(fmtMoney(0, "cny"), "¥0.00", "币种大小写不敏感")
assert.equal(fmtMoney(12.5, "NOTACURRENCY"), "NOTACURRENCY 12.5", "Intl 不认识的币种：代码 + 金额，不抛")
assert.equal(fmtMoney(12.5, ""), "¥12.50", "空币种按 CNY")
assert.equal(fmtMoney(Number.NaN, "CNY"), "—")
console.log("fmtMoney")

assert.equal(fmtNumber(1_234_567), "1,234,567")
assert.equal(fmtNumber(12.34, 1), "12.3")
assert.equal(fmtNumber(-1_234.5, 1), "-1,234.5")
assert.equal(fmtNumber(0), "0")
assert.equal(fmtNumber(Number.NaN), "—")
assert.equal(fmtNumber(Number.POSITIVE_INFINITY), "—")
console.log("fmtNumber")

/* ────────────────────────────── 派生读数 ────────────────────────────── */

// 到期天数：hub 的 expires_in 是权威值（按 hub 日历算），优先直接用。
const nowAt = Date.parse("2026-12-05T03:00:00+08:00") // 北京 2026-12-05 03:00
assert.equal(expiresInDays({ expires_in: 26, expires_at: "2020-01-01T00:00:00Z" }, nowAt), 26, "expires_in 优先于自算")
assert.equal(expiresInDays({ expires_in: -3, expires_at: null }, nowAt), -3, "hub 说已过期就是负数")
assert.equal(expiresInDays({ expires_in: Number.NaN, expires_at: "2026-12-08T00:00:00Z" }, nowAt), 3, "坏 expires_in 回退自算")
// 老 hub 没有 expires_in：按北京日历日求整天差（与 fmtDate 同口径）。
assert.equal(expiresInDays({ expires_in: null, expires_at: "2026-12-08T00:00:00Z" }, nowAt), 3)
assert.equal(expiresInDays({ expires_at: "2026-12-05T00:00:00Z" }, nowAt), 0, "今天到期 = 0")
assert.equal(expiresInDays({ expires_at: "2026-12-01T00:00:00Z" }, nowAt), -4, "已过期 = 负数")
// 日历日而不是小时差：北京 12-06 00:30 距 12-06 00:00Z（北京 08:00）只差 7.5 小时，同一天 → 0。
assert.equal(expiresInDays({ expires_at: "2026-12-06T00:00:00Z" }, Date.parse("2026-12-05T16:30:00Z")), 0)
// 没有日期 / 非法日期 → null（界面隐藏到期一块）。
assert.equal(expiresInDays({ expires_in: null, expires_at: null }, nowAt), null)
assert.equal(expiresInDays({ expires_at: "not-a-date" }, nowAt), null)
assert.equal(expiresInDays({ expires_at: "" }, nowAt), null)
// nowMs 传坏值就回退真实时钟（只验不崩且给出数字）。
const fallbackNow = expiresInDays({ expires_at: "2000-01-01T00:00:00Z" }, Number.NaN)
assert.ok(fallbackNow !== null && fallbackNow < 0)
console.log("expiresInDays")

// month_used 是 hub 1.6.0 的权威口径（按 plan 的 traffic_mode 算），优先。
assert.equal(trafficUsed(makeNode({ month_used: 100, month_rx: 30, month_tx: 20 })), 100)
// 老 hub 没有 month_used：退回收发相加。
assert.equal(trafficUsed(makeNode({ month_used: null, month_rx: 30, month_tx: 20 })), 50)
assert.equal(trafficUsed(makeNode({ month_rx: Number.NaN, month_tx: 20 })), 20, "坏字段按 0 计")
assert.equal(trafficUsed(makeNode({ month_used: -5 })), 0, "负用量夹成 0")

assert.equal(trafficRatio(makeNode({ traffic_limit: 0 })), null, "没配额限制 → null（不画配额条）")
assert.equal(trafficRatio(makeNode({ traffic_limit: -1 })), null)
const half = makeNode({ traffic_limit: 1000, month_used: 500 })
assert.equal(trafficRatio(half), 50)
const over = makeNode({ traffic_limit: 1000, month_used: 1500 })
assert.equal(trafficRatio(over), 150, "超额可以 >100（档案要能显示已超额）")
assert.equal(trafficRatio(makeNode({ traffic_limit: 1000, month_used: null, month_rx: 300, month_tx: 200 })), 50)
console.log("trafficUsed / trafficRatio")

console.log("\nformat.test.ts：全部通过")
