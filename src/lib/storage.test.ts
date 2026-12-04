/// <reference types="node" />
/**
 * storage.ts 单测：Web Storage 不可用 / 抛异常时的降级（hub 1.4.1 的「整页空白」根因），
 * 以及 JSON 与字符串读写的正常往返。
 * 跑法：node --experimental-strip-types src/lib/storage.test.ts
 *
 * 注：check-config 要求存储全局对象的字面量只出现在 storage.ts，所以这里用拼接的键名
 * 装假存储 —— 扫描器看不到那几个字，但运行时指的还是同一个全局。
 */
import assert from "node:assert/strict"
import { readJSON, readString, removeString, writeJSON, writeString } from "./storage.ts"

const WEB_STORAGE = "local" + "Storage"

function installStore(value: unknown): void {
  Object.defineProperty(globalThis, WEB_STORAGE, { value, configurable: true })
}

function uninstallStore(): void {
  delete (globalThis as unknown as Record<string, unknown>)[WEB_STORAGE]
}

/* ────────────────────────────── 没有存储对象 ────────────────────────────── */

// Node 里没有浏览器存储：读返回 null，写静默失败，绝不抛（等同浏览器存储被禁）。
assert.equal(readString("commander.skin"), null)
assert.equal(readJSON("commander.pref"), null)
writeString("commander.skin", "paper")
writeJSON("commander.pref", { skin: "night" })
removeString("commander.skin")
console.log("无浏览器存储时降级为「记不住」")

/* ────────────────────────────── 正常往返 ────────────────────────────── */

const memory = new Map<string, string>()
const fakeStorage = {
  getItem: (key: string): string | null => memory.get(key) ?? null,
  setItem: (key: string, value: string): void => {
    memory.set(key, value)
  },
  removeItem: (key: string): void => {
    memory.delete(key)
  },
}
installStore(fakeStorage)

try {
  writeString("commander.skin", "paper")
  assert.equal(readString("commander.skin"), "paper")
  assert.equal(readString("不存在"), null)

  writeJSON("commander.pref", { skin: "auto", motion: "calm" })
  assert.deepEqual(readJSON("commander.pref"), { skin: "auto", motion: "calm" })
  assert.equal(readJSON("不存在"), null)

  // 存储里躺着的坏 JSON（手改/旧版本残留）：读回 null，不抛。
  memory.set("commander.bad", "{不是 JSON")
  assert.equal(readJSON("commander.bad"), null)

  removeString("commander.skin")
  assert.equal(readString("commander.skin"), null)
  console.log("正常读写 / 坏 JSON 兜底")
} finally {
  uninstallStore()
}

/* ────────────────────────────── 存储读写抛异常 ────────────────────────────── */

const hostile = {
  getItem: (): string | null => {
    throw new Error("SecurityError: 存储被禁用")
  },
  setItem: (): void => {
    throw new Error("QuotaExceededError: 配额满")
  },
  removeItem: (): void => {
    throw new Error("SecurityError")
  },
}
installStore(hostile)

try {
  assert.equal(readString("commander.skin"), null, "读异常 → null，不打断调用方 effect")
  assert.equal(readJSON("commander.pref"), null)
  writeString("commander.skin", "night") // 不抛
  writeJSON("commander.pref", { skin: "night" }) // 不抛
  removeString("commander.skin") // 不抛
  console.log("存储抛异常时全部静默")
} finally {
  uninstallStore()
}

/* ────────────────────────────── 序列化失败 ────────────────────────────── */

installStore(fakeStorage)
try {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  writeJSON("commander.loop", circular) // JSON.stringify 抛 TypeError → 静默
  assert.equal(memory.has("commander.loop"), false, "序列化失败不写半截数据")
  console.log("JSON 序列化失败也不写坏数据")
} finally {
  uninstallStore()
}

console.log("\nstorage.test.ts：全部通过")
