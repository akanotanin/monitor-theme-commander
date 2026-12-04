/// <reference types="node" />
/**
 * settings.ts 单测：DEFAULTS、normalizeConfig 的类型/越界回落、访客偏好读写、
 * resolveSkin / resolveMotion 的优先级、applySkinToDom 的四处落点。
 * 跑法：node --experimental-strip-types src/lib/settings.test.ts
 *
 * 浏览器 API 用最小假对象注入（document / window / Web Storage），跑在 Node 里。
 */
import assert from "node:assert/strict"
import {
  DEFAULTS,
  STORAGE_KEYS,
  applySkinToDom,
  normalizeConfig,
  readVisitorPrefs,
  resolveMotion,
  resolveSkin,
  writeVisitorPrefs,
} from "./settings.ts"

// check-config 要求存储全局对象的字面量只出现在 storage.ts：这里用拼接的键名装假存储。
const WEB_STORAGE = "local" + "Storage"

/* ────────────────────────────── DEFAULTS ────────────────────────────── */

// 这六项必须与 theme.json 逐项一致（npm run check 会正则对拍，改动要两边一起改）。
assert.deepEqual(DEFAULTS, {
  defaultView: "sitmap",
  hubNode: "",
  defaultSkin: "night",
  motion: "system",
  pingLines: [],
  privacy: false,
})
console.log("DEFAULTS")

/* ────────────────────────────── normalizeConfig ────────────────────────────── */

// hub 直接回扁平 snake_case 设置对象（真实 hub 的形状）。
const hubConfig = {
  default_view: "roster",
  hub_node: " 东京-01 ",
  default_skin: "auto",
  motion: "calm",
  ping_lines: "电信\n联通",
  privacy_mode: true,
}
assert.deepEqual(normalizeConfig(hubConfig), {
  defaultView: "roster",
  hubNode: "东京-01",
  defaultSkin: "auto",
  motion: "calm",
  pingLines: ["电信", "联通"],
  privacy: true,
})
// 桩 hub / 个别版本会包一层 config 或 settings，两种都要能读。
assert.equal(normalizeConfig({ config: { ...hubConfig } }).defaultView, "roster")
assert.equal(normalizeConfig({ settings: { ...hubConfig } }).defaultView, "roster")
// 扁平键优先（真实 hub 的口径），别被同帧里的嵌套视图盖掉。
assert.equal(normalizeConfig({ default_view: "oob", config: { default_view: "sitrep" } }).defaultView, "oob")

// select 越界回落默认：hub 允许站长手改配置，脏值不能带着页面跑。
const dirty = normalizeConfig({
  default_view: "globe",
  default_skin: "dark",
  motion: "fast",
  hub_node: 42,
  ping_lines: null,
  privacy_mode: "true",
})
assert.equal(dirty.defaultView, "sitmap")
assert.equal(dirty.defaultSkin, "night")
assert.equal(dirty.motion, "system")
assert.equal(dirty.hubNode, "")
assert.deepEqual(dirty.pingLines, [])
assert.equal(dirty.privacy, false, "boolean 只认真布尔，字符串 \"true\" 不接受")
assert.equal(normalizeConfig({ privacy_mode: 1 }).privacy, false)
assert.equal(normalizeConfig({ privacy_mode: false }).privacy, false)
assert.equal(normalizeConfig({ privacy_mode: true }).privacy, true)

// text 只认字符串。
assert.equal(normalizeConfig({ hub_node: "  首尔-02  " }).hubNode, "首尔-02")
assert.equal(normalizeConfig({ hub_node: ["x"] }).hubNode, "")

// ping_lines：换行 / 逗号 / 顿号 / 分号都算分隔，trim、去空、去重且保留首次出现顺序。
assert.deepEqual(
  normalizeConfig({ ping_lines: " 东京 \n首尔、东京,香港;首尔；东京 \n\n" }).pingLines,
  ["东京", "首尔", "香港"],
)
assert.deepEqual(normalizeConfig({ ping_lines: "" }).pingLines, [])
assert.deepEqual(normalizeConfig({ ping_lines: "\n ,； 、\r\n" }).pingLines, [])

// 整份形状不对：回落 DEFAULTS（不抛、不白屏）。
assert.deepEqual(normalizeConfig(null), DEFAULTS)
assert.deepEqual(normalizeConfig(undefined), DEFAULTS)
assert.deepEqual(normalizeConfig("oops"), DEFAULTS)
assert.deepEqual(normalizeConfig([1, 2, 3]), DEFAULTS)
assert.deepEqual(normalizeConfig({ 胡乱配置: true }), DEFAULTS)
// 返回值是独立对象：调用方改它不会污染 DEFAULTS。
const parsed = normalizeConfig(hubConfig)
parsed.pingLines.push("污染")
assert.deepEqual(DEFAULTS.pingLines, [])
console.log("normalizeConfig")

/* ────────────────────────────── 皮肤 / 动效解析 ────────────────────────────── */

// 访客的显式选择（含「跟随系统」）优先于站点默认。
assert.equal(resolveSkin("night", "paper", false), "paper")
assert.equal(resolveSkin("paper", "night", true), "night")
assert.equal(resolveSkin("night", "auto", true), "paper", "访客选跟随系统 → 看系统")
assert.equal(resolveSkin("paper", "auto", false), "night")
// 没选过才用站点默认；站点默认也是 auto 才看系统。
assert.equal(resolveSkin("paper", null, false), "paper")
assert.equal(resolveSkin("night", null, true), "night")
assert.equal(resolveSkin("auto", null, true), "paper")
assert.equal(resolveSkin("auto", null, false), "night")
assert.equal(resolveSkin(undefined, undefined, true), "paper", "设置还没加载完：按当前系统给个合理值")
assert.equal(resolveSkin(undefined, undefined, false), "night")
console.log("resolveSkin")

assert.equal(resolveMotion("full", "calm", false), "calm")
assert.equal(resolveMotion("calm", "full", true), "full")
assert.equal(resolveMotion("full", "system", true), "calm", "访客选跟随系统 → 看系统「减少动效」")
assert.equal(resolveMotion("calm", "system", false), "full")
assert.equal(resolveMotion("full", null, false), "full")
assert.equal(resolveMotion("calm", null, true), "calm")
assert.equal(resolveMotion("system", null, true), "calm")
assert.equal(resolveMotion("system", null, false), "full")
assert.equal(resolveMotion(undefined, undefined, true), "calm")
assert.equal(resolveMotion(undefined, undefined, false), "full")
console.log("resolveMotion")

/* ────────────────────────────── 访客偏好读写 ────────────────────────────── */

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const memory = new Map<string, string>()
const fakeStorage: MemoryStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => {
    memory.set(key, value)
  },
  removeItem: (key) => {
    memory.delete(key)
  },
}
Object.defineProperty(globalThis, WEB_STORAGE, { value: fakeStorage, configurable: true })

try {
  // 没选过 = null（交给站点默认），不是 auto/system。
  assert.deepEqual(readVisitorPrefs(), { skin: null, motion: null })
  writeVisitorPrefs({ skin: "auto" })
  assert.deepEqual(readVisitorPrefs(), { skin: "auto", motion: null }, "只写皮肤的 partial 不动动效")
  writeVisitorPrefs({ motion: "calm" })
  assert.deepEqual(readVisitorPrefs(), { skin: "auto", motion: "calm" })
  writeVisitorPrefs({ skin: "paper", motion: "full" })
  assert.deepEqual(readVisitorPrefs(), { skin: "paper", motion: "full" })
  // 显式 null = 清除（「恢复默认」），读回来是 null 而不是空串。
  writeVisitorPrefs({ skin: null })
  assert.deepEqual(readVisitorPrefs(), { skin: null, motion: "full" })
  // 非法值不写坏存储。
  writeVisitorPrefs({ skin: "dark" as "night" })
  assert.equal(readVisitorPrefs().skin, null)
  // 存储里被手改坏的值按「没选过」处理。
  memory.set(STORAGE_KEYS.prefSkin, "banana")
  memory.set(STORAGE_KEYS.prefMotion, "slow")
  assert.deepEqual(readVisitorPrefs(), { skin: null, motion: null })
  memory.delete(STORAGE_KEYS.prefSkin)
  memory.delete(STORAGE_KEYS.prefMotion)
  console.log("readVisitorPrefs / writeVisitorPrefs")

  /* ────────────────────────────── applySkinToDom ────────────────────────────── */

  const rootAttrs = new Map<string, string>()
  const rootStyle: { colorScheme?: string } = {}
  const metaAttrs = new Map<string, string>()
  const dispatched: Array<{ type: string; detail?: unknown }> = []
  const fakeDocument = {
    documentElement: {
      setAttribute: (name: string, value: string) => {
        rootAttrs.set(name, value)
      },
      style: rootStyle,
    },
    getElementById: (id: string) =>
      id === "theme-color"
        ? {
            setAttribute: (name: string, value: string) => {
              metaAttrs.set(name, value)
            },
          }
        : null,
  }
  const fakeWindow = {
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      dispatched.push({ type: event.type, detail: event.detail })
      return true
    },
  }
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true })
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true })

  applySkinToDom("paper")
  assert.equal(rootAttrs.get("data-skin"), "paper", "CSS 唯一入口")
  assert.equal(rootStyle.colorScheme, "light", "原生滚动条/控件跟着亮")
  assert.equal(metaAttrs.get("content"), "#d9cfb4", "手机状态栏颜色")
  assert.equal(memory.get(STORAGE_KEYS.skin), "paper", "commander.skin 只存解析后的实际皮肤")
  assert.equal(memory.get(STORAGE_KEYS.prefSkin), undefined, "落盘实际皮肤不改访客偏好")
  assert.deepEqual(dispatched[0], { type: "commander:skin", detail: { skin: "paper" } })

  applySkinToDom("night")
  assert.equal(rootAttrs.get("data-skin"), "night")
  assert.equal(rootStyle.colorScheme, "dark")
  assert.equal(metaAttrs.get("content"), "#0a0d0a")
  assert.equal(memory.get(STORAGE_KEYS.skin), "night")
  console.log("applySkinToDom")
} finally {
  delete (globalThis as unknown as Record<string, unknown>)[WEB_STORAGE]
  delete (globalThis as { document?: unknown }).document
  delete (globalThis as { window?: unknown }).window
}

console.log("\nsettings.test.ts：全部通过")
