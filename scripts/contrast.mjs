#!/usr/bin/env node
/**
 * 对比度门禁（DESIGN §7 / §2.2）。
 *
 * 为什么单独立一个脚本：主题的可读性几乎全押在 tokens.css 的十来个色上。有人「顺手」把
 * 晨图的 --ink-3 调淡一点、把 --offline 调成浅灰，肉眼一时看不出来，但低亮度屏/投影/读屏
 * 用户会直接读不到。这里把两套皮肤的每一对「文字色 × 背景色」都算一遍 WCAG 2.x 比值。
 *
 * 核对矩阵（DESIGN §2.2 的口径）：
 *   正文级 ≥ 4.5:1
 *     ink / ink-2 / ink-3  ×  bg / table / plate / plate-2
 *     ready / warn / alert / offline / brass  ×  bg / plate
 *     brass-ink on brass（黄铜底上的深字）
 *     seal（印章红作文字色）on bg / plate
 *   大字/装饰级 ≥ 3.0:1
 *     seal-ink on seal（印章上的字，字号大）
 *     map-label × map-ocean / map-land（沙盘上的小地名，装饰性标注）
 *
 * 为什么正文和装饰分两档：WCAG 对大字号（≥18.66px 粗体 / 24px）本来就只要 3:1；印章字和
 * 地图注记属于大字/装饰，拿 4.5 卡它们只会逼设计把印章调成死黑，丢掉「朱红章」的语义。
 *
 * 用法：
 *   node scripts/contrast.mjs              两套皮肤全查
 *   node scripts/contrast.mjs --css=file   指到别的 token 文件（自测用）
 *   node scripts/contrast.mjs --all        连参考色也逐行列出
 *
 * 退出码：有正文/装饰色不达标、缺 token、tokens.css 不存在 → 1。
 */
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const cssArg = process.argv.find((arg) => arg.startsWith("--css="))
const CSS_REL = cssArg ? cssArg.slice("--css=".length) : "src/styles/tokens.css"
const CSS = resolve(ROOT, CSS_REL)
const SHOW_ALL = process.argv.includes("--all")

const BODY_MIN = 4.5
const LARGE_MIN = 3.0

/* ────────────────────────────── 颜色解析 ────────────────────────────── */

const NAMED = {
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  transparent: [0, 0, 0, 0],
}

const clamp255 = (value) => Math.max(0, Math.min(255, value))

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/** 解析 CSS 颜色 → [r,g,b,a]（0–255 / 0–1）；认不出返回 null。 */
function parseColor(input) {
  if (typeof input !== "string") return null
  const value = input.trim().toLowerCase()
  if (value === "") return null
  if (value.startsWith("#")) {
    const hex = value.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const nums = [...hex].map((c) => Number.parseInt(c + c, 16))
      return [nums[0], nums[1], nums[2], (nums[3] ?? 255) / 255]
    }
    if (hex.length === 6 || hex.length === 8) {
      const nums = [0, 2, 4, 6].map((i) => (i + 2 <= hex.length ? Number.parseInt(hex.slice(i, i + 2), 16) : 255))
      if (nums.some((n) => !Number.isFinite(n))) return null
      return [nums[0], nums[1], nums[2], (nums[3] ?? 255) / 255]
    }
    return null
  }
  const fn = /^(rgba?|hsla?)\(([^)]+)\)$/u.exec(value)
  if (fn) {
    const parts = fn[2].replaceAll("/", " ").split(/[\s,]+/u).filter(Boolean)
    const alpha = (raw) => (raw === undefined ? 1 : raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw))
    if (fn[1].startsWith("rgb")) {
      const channel = (raw) => (raw.endsWith("%") ? (Number.parseFloat(raw) / 100) * 255 : Number.parseFloat(raw))
      if (parts.length < 3) return null
      const [r, g, b] = parts.slice(0, 3).map(channel)
      if ([r, g, b].some((n) => !Number.isFinite(n))) return null
      return [clamp255(Math.round(r)), clamp255(Math.round(g)), clamp255(Math.round(b)), Math.max(0, Math.min(1, alpha(parts[3])))]
    }
    if (parts.length < 3) return null
    const [h, s, l] = [Number.parseFloat(parts[0]), Number.parseFloat(parts[1]) / 100, Number.parseFloat(parts[2]) / 100]
    if ([h, s, l].some((n) => !Number.isFinite(n))) return null
    return [...hslToRgb(h, s, l), Math.max(0, Math.min(1, alpha(parts[3])))]
  }
  if (NAMED[value]) return NAMED[value]
  return null
}

/** 把可能带 alpha 的前景合成到（假定不透明的）背景上。 */
function composite(fg, bg) {
  const a = fg[3]
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]
}

function luminance([r, g, b]) {
  const lin = (v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(fg, bg) {
  const lf = luminance(composite(fg, bg))
  const lb = luminance(bg)
  const [hi, lo] = lf > lb ? [lf, lb] : [lb, lf]
  return (hi + 0.05) / (lo + 0.05)
}

const hexOf = (rgba) =>
  "#" +
  rgba
    .slice(0, 3)
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")

/* ────────────────────────────── CSS 解析 ────────────────────────────── */

/** 去掉注释（保留换行，报错行号不乱）。 */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "))
}

/**
 * 极简 CSS 块解析：返回顶层规则 { selector, body }，@media/@supports 递归拍平。
 * 只关心自定义属性声明，不追求完整 CSS 语法。
 */
function parseBlocks(css, out = []) {
  let depth = 0
  let selector = ""
  let body = ""
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]
    if (ch === "{") {
      if (depth === 0) {
        selector = body.trim()
        body = ""
      } else {
        body += ch
      }
      depth += 1
    } else if (ch === "}") {
      depth -= 1
      if (depth === 0) {
        out.push({ selector, body })
        body = ""
      } else if (depth < 0) {
        depth = 0
        body = ""
      } else {
        body += ch
      }
    } else {
      body += ch
    }
  }
  const flat = []
  for (const block of out) {
    if (block.selector.startsWith("@")) flat.push(...parseBlocks(block.body))
    else flat.push(block)
  }
  return flat
}

/** 从声明块里取 --token: value。 */
function tokensOf(body) {
  const tokens = new Map()
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/gu)) tokens.set(match[1], match[2].trim())
  return tokens
}

/** 选择器列表里是否包含某套皮肤（night 默认值也写在 :root 上）。 */
function skinOf(selector) {
  const list = selector.split(",").map((s) => s.trim().toLowerCase())
  const hasPaper = list.some((s) => /\[data-skin\s*=\s*["']?paper/u.test(s))
  if (hasPaper) return "paper"
  const hasNight = list.some((s) => /^:root$/u.test(s) || /\[data-skin\s*=\s*["']?night/u.test(s))
  if (hasNight) return "night"
  return null
}

/* ────────────────────────────── 核对矩阵 ────────────────────────────── */

/** 正文级：文字色 × 背景色，≥ 4.5。 */
const BODY_PAIRS = [
  ...["ink", "ink-2", "ink-3"].flatMap((fg) => ["bg", "table", "plate", "plate-2"].map((bg) => ({ fg, bg }))),
  ...["ready", "warn", "alert", "offline", "brass"].flatMap((fg) => ["bg", "plate"].map((bg) => ({ fg, bg }))),
  { fg: "brass-ink", bg: "brass" },
]
/** 大字/装饰级：印章字与地图注记，≥ 3.0。 */
const LARGE_PAIRS = [
  { fg: "seal-ink", bg: "seal" },
  { fg: "map-label", bg: "map-ocean" },
  { fg: "map-label", bg: "map-land" },
]
/** 参考色（不参与门禁，只在 --all 时列出，方便调色时看趋势）。 */
const INFO_PAIRS = [
  { fg: "ink-3", bg: "bg", note: "辅助标签在页面底色上的余量" },
  { fg: "offline", bg: "table", note: "失联灰在桌面色上" },
  { fg: "map-land-line", bg: "map-land", note: "海岸线（装饰线）" },
  { fg: "line", bg: "bg", note: "细分隔线（装饰线）" },
]

/* ────────────────────────────── 主流程 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const dim = paint(2)
const bold = paint(1)

if (!existsSync(CSS)) {
  process.stderr.write(red(`\ncontrast: ${CSS_REL} 还不存在（lead 负责，DESIGN §2.2 唯一颜色来源）\n\n`))
  process.exit(1)
}

const css = stripComments(readFileSync(CSS, "utf8"))
const blocks = parseBlocks(css)
const skins = { night: new Map(), paper: new Map() }
for (const block of blocks) {
  const skin = skinOf(block.selector)
  if (skin === null) continue
  for (const [name, value] of tokensOf(block.body)) skins[skin].set(name, value)
}

const REQUIRED = new Set([...BODY_PAIRS, ...LARGE_PAIRS, ...INFO_PAIRS].flatMap((pair) => [`--${pair.fg}`, `--${pair.bg}`]))
const failures = []
let checked = 0

process.stdout.write(bold(`\ncontrast · ${CSS_REL}`) + dim(` · 正文 ≥ ${BODY_MIN}:1 · 大字/装饰 ≥ ${LARGE_MIN}:1\n`))

for (const skinName of ["night", "paper"]) {
  const tokens = skins[skinName]
  if (tokens.size === 0) {
    failures.push({ skin: skinName, pair: "(皮肤)", detail: `没解析到 ${skinName} 皮肤的 token 块（期望 :root${skinName === "paper" ? '[data-skin="paper"]' : ', :root[data-skin="night"]'}）` })
    process.stdout.write(`\n${bold(`▌${skinName}`)} ${red("✗ 缺 token 块")}\n`)
    continue
  }
  const missing = [...REQUIRED].filter((name) => !tokens.has(name))
  process.stdout.write(`\n${bold(`▌${skinName}`)} ${dim(`${tokens.size} 个 token${missing.length > 0 ? `，缺 ${missing.join(" ")}` : ""}`)}\n`)
  for (const name of missing) {
    failures.push({ skin: skinName, pair: name, detail: "tokens.css 里没有这个 token" })
    process.stdout.write(`  ${red("✗")} ${name.padEnd(16)}缺 token\n`)
  }

  const header = `  ${"文字".padEnd(14)}${"背景".padEnd(12)}${"色值".padEnd(10)}${"对比度".padEnd(10)}${"最低".padEnd(8)}结果`
  process.stdout.write(dim(header + "\n"))

  const evaluate = (pair, min, tier) => {
    const fgRaw = tokens.get(`--${pair.fg}`)
    const bgRaw = tokens.get(`--${pair.bg}`)
    if (!fgRaw || !bgRaw) return // 缺 token 已经单独报过
    const fg = parseColor(fgRaw)
    const bg = parseColor(bgRaw)
    if (!fg || !bg) {
      failures.push({ skin: skinName, pair: `--${pair.fg} on --${pair.bg}`, detail: `认不出颜色：${!fg ? fgRaw : bgRaw}` })
      process.stdout.write(`  ${red("✗")} ${`--${pair.fg}`.padEnd(14)}${`--${pair.bg}`.padEnd(12)}${"—".padEnd(10)}${"—".padEnd(10)}${String(min).padEnd(8)}认不出颜色\n`)
      return
    }
    const ratio = contrastRatio(fg, bg)
    checked += 1
    const ok = ratio >= min
    if (!ok) failures.push({ skin: skinName, pair: `--${pair.fg} on --${pair.bg}`, detail: `${ratio.toFixed(2)}:1 < ${min}:1（${hexOf(fg)} on ${hexOf(bg)}）` })
    const ratioPlain = `${ratio.toFixed(2)}:1`
    const ratioCell = (ok ? green : red)(ratioPlain) + " ".repeat(Math.max(0, 10 - ratioPlain.length))
    const mark = ok ? green("✓") : red("✗")
    process.stdout.write(
      `  ${mark} ${`${tier === "body" ? "" : "▸"}--${pair.fg}`.padEnd(14)}${`--${pair.bg}`.padEnd(12)}${hexOf(fg).padEnd(10)}${ratioCell}${String(min).padEnd(8)}${ok ? "" : red("不达标")}\n`,
    )
  }

  process.stdout.write(dim(`  — 正文级（≥ ${BODY_MIN}）—\n`))
  for (const pair of BODY_PAIRS) evaluate(pair, BODY_MIN, "body")
  process.stdout.write(dim(`  — 大字/装饰级（≥ ${LARGE_MIN}）—\n`))
  for (const pair of LARGE_PAIRS) evaluate(pair, LARGE_MIN, "large")
  if (SHOW_ALL) {
    process.stdout.write(dim("  — 参考色（不参与门禁）—\n"))
    for (const pair of INFO_PAIRS) {
      const fg = parseColor(tokens.get(`--${pair.fg}`) ?? "")
      const bg = parseColor(tokens.get(`--${pair.bg}`) ?? "")
      if (!fg || !bg) continue
      const ratio = contrastRatio(fg, bg)
      process.stdout.write(dim(`    ${`--${pair.fg}`.padEnd(16)}on ${`--${pair.bg}`.padEnd(14)}${hexOf(fg)} / ${hexOf(bg)}  ${ratio.toFixed(2)}:1  ${pair.note ?? ""}\n`))
    }
  }
}

/* ────────────────────────────── 汇总 ────────────────────────────── */

process.stdout.write("\n")
if (failures.length === 0) {
  process.stdout.write(green(bold(`contrast: ${checked} 对颜色 × 2 套皮肤全部达标`)) + dim(`（正文 ${BODY_MIN}:1 / 大字装饰 ${LARGE_MIN}:1）`) + "\n\n")
  process.exit(0)
}
process.stdout.write(red(bold(`contrast: ${failures.length} 对不达标`)) + `（共计算 ${checked} 对）\n`)
for (const item of failures) {
  process.stdout.write(red(`  ✗ ${item.skin} ${item.pair}`) + dim(` — ${item.detail}`) + "\n")
}
process.stdout.write(dim("\n  调 token 时优先改「背景」一侧：同一文字色要同时压在 bg/table/plate/plate-2 上，\n  只把文字调亮/调暗会在另一套皮肤或另一层底色上翻车。\n\n"))
process.exit(1)
