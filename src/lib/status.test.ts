/// <reference types="node" />
/**
 * status.ts 单测：战备分区必须完备（四个状态加起来 = 总数），筛选条的「未编组」项。
 * 跑法：node --experimental-strip-types src/lib/status.test.ts
 */
import assert from "node:assert/strict"
import { normalizeNodes } from "./api.ts"
import { UNGROUPED_LABEL, countsOf, defconOf, filterGroupsOf, groupsOf, unitStatus } from "./status.ts"

const mk = (id: number, name: string, online: boolean, cpu: number | null, group?: string) => ({
  id,
  name,
  online,
  group,
  metrics: cpu == null ? null : { uptime: 10, cpu, mem_total: 100, mem_used: 50, disk_total: 100, disk_used: 50, net_rx: 1, net_tx: 1 },
})
const nodes = normalizeNodes({
  nodes: [mk(1, "ready", true, 10, "东"), mk(2, "warn", true, 80, "东"), mk(3, "crit", true, 95, "北"), mk(4, "lost", false, null, "北"), mk(5, "crit2", true, 99, "东")],
})!
assert.equal(nodes.length, 5)

/* ────────────────────────────── 分区完备性 ────────────────────────────── */

const c = countsOf(nodes)
// 四个状态是「分区」而不是「重叠标签」：加起来必须等于总数，否则界面上的数字会自相矛盾。
assert.equal(c.total, 5)
assert.equal(c.ready + c.attention + c.critical + c.offline, c.total, "四个状态之和 = 总数")
assert.equal(c.online + c.offline, c.total, "在线 + 失联 = 总数")
assert.equal(c.ready + c.attention + c.critical, c.online, "在线里三种状态之和 = 在线数")
// 离线优先于一切：离线节点的 unitStatus 必须是 offline
assert.equal(unitStatus(nodes[3]), "offline")
assert.equal(c.offline, 1)

// 待处置 = 非在岗（不是「失联 + 危急」的相加）
const d = defconOf(nodes)
assert.equal(d.level, 1, "有危急/失联 → 一级战备")
assert.ok(
  d.summary.includes("1 处在岗") && d.summary.includes("4 处待处置"),
  `在岗应为 1（只有 ready）、待处置应为 4（2 危急 + 1 警戒 + 1 失联），实际：${d.summary}`,
)

/* ────────────────────────────── 筛选条 ────────────────────────────── */

// 没有未编组节点时不该凭空多出一项
assert.deepEqual(groupsOf(nodes), ["东", "北"])
assert.deepEqual(filterGroupsOf(nodes), ["东", "北"], "没有未编组就不补")

const withLoose = normalizeNodes({ nodes: [mk(6, "loose", true, 10), mk(7, "grouped", true, 10, "南")] })!
assert.deepEqual(groupsOf(withLoose), ["南"], "groupsOf 只认真实分组（战报堆叠条用）")
assert.deepEqual(filterGroupsOf(withLoose), ["南", UNGROUPED_LABEL], "筛选条要能选到未编组阵地")


/* ────────────────────────────── 空机群 ────────────────────────────── */

const emptySite = defconOf([])
assert.equal(emptySite.level, 3)
assert.equal(emptySite.summary, "暂无阵地入列", "0 台不许说「全部在岗」")
assert.ok(!emptySite.summary.includes("全部在岗"), "空站点不是就绪状态")
assert.notEqual(emptySite.tone, "ready", "空站点不该亮绿灯")
console.log("countsOf / defconOf / filterGroupsOf")
console.log("\nstatus.test.ts：全部通过")
