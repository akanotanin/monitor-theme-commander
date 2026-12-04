#!/usr/bin/env node
/**
 * 构建产物预算（DESIGN §7）。
 *
 *   dist 入口 JS   gzip ≤ 200 KB   —— React 19 + 数据层 + 手写 SVG 图表，实际 ~150KB
 *   dist CSS       gzip ≤ 40 KB    —— 全部手写 CSS（无 UI 库）
 *   public/fonts   raw  ≤ 260 KB   —— 5 个 woff2（Barlow Condensed ×3 + Space Mono ×2）
 *   dist 合计      raw  ≤ 1.3 MB   —— 整个 dist/ 落盘体积（含字体、图标、sourcemap 之外的一切）
 *
 * 为什么 JS/CSS 用 gzip：线上基本都压；raw 里大量中文注释/字符串会把人吓到，但真实传输
 * 只有 gzip 后那点。字体按 raw 算（woff2 已自带压缩，服务端不会再压）。
 *
 * 用法：
 *   node scripts/budget.mjs               人读表格
 *   node scripts/budget.mjs --json        CI/脚本可解析
 *   node scripts/budget.mjs --dir=dist    别的产物目录
 *
 * 退出码：dist 不存在 / 任一超预算 → 1。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { extname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const KIB = 1024
const MIB = 1024 * KIB
const LIMITS = {
  js: 200 * KIB,
  css: 40 * KIB,
  fonts: 260 * KIB,
  total: 1.3 * MIB,
}

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = { dir: "dist", json: false }
  for (const arg of argv) {
    if (arg === "--json") opts.json = true
    else if (arg.startsWith("--dir=")) opts.dir = arg.slice("--dir=".length)
    else if (arg === "-h" || arg === "--help") {
      process.stdout.write("用法：node scripts/budget.mjs [--dir=dist] [--json]\n")
      process.exit(0)
    }
  }
  return opts
}

const opts = parseArgs(process.argv.slice(2))
const DIST = resolve(ROOT, opts.dir)

/* ────────────────────────────── 颜色 / 工具 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const yellow = paint(33)
const dim = paint(2)
const bold = paint(1)

const gzipSize = (buf) => gzipSync(buf, { level: 9 }).length

function human(bytes) {
  if (bytes < KIB) return `${bytes}B`
  if (bytes < MIB) return `${(bytes / KIB).toFixed(1)}KB`
  return `${(bytes / MIB).toFixed(2)}MB`
}

function walk(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else if (entry.isFile()) out.push(path)
  }
  return out
}

/**
 * 入口 JS / CSS 只算 dist/assets/ 下 Vite 构建出来的 chunk（DESIGN §7 的字面口径）。
 * public/ 拷进来的 static 资源（title-probe.js、fonts.css）不算入口，它们在 dist 合计里另算。
 */
function entryAssets(dist) {
  const files = walk(join(dist, "assets"))
  return {
    js: files.filter((file) => [".js", ".mjs"].includes(extname(file).toLowerCase())),
    css: files.filter((file) => extname(file).toLowerCase() === ".css"),
  }
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

const failures = []
const rows = []

function measure(kind, paths, limit, { unit = "gzip" } = {}) {
  const existing = paths.filter((path) => existsSync(path) && statSync(path).isFile())
  const unique = [...new Set(existing)]
  let raw = 0
  let gz = 0
  const parts = []
  for (const file of unique) {
    const buf = readFileSync(file)
    raw += buf.length
    const gzipped = gzipSize(buf)
    gz += gzipped
    parts.push({ name: relative(DIST, file).replaceAll("\\", "/"), raw: buf.length, gzip: gzipped })
  }
  const measured = unit === "raw" ? raw : gz
  const row = { kind, measured, limit, unit, parts, raw, gzip: gz }
  rows.push(row)
  if (unique.length === 0 || measured > limit) failures.push(row)
  return row
}

if (!existsSync(DIST)) {
  process.stderr.write(red(`\nbudget: ${relative(ROOT, DIST) || "dist"}/ 不存在，先 npm run build\n\n`))
  process.exit(1)
}
if (!existsSync(join(DIST, "index.html"))) {
  process.stderr.write(red(`\nbudget: ${relative(ROOT, DIST)}/index.html 不存在，先 npm run build\n\n`))
  process.exit(1)
}

const { js, css } = entryAssets(DIST)
measure("js", js, LIMITS.js)
measure("css", css, LIMITS.css)
measure("fonts", walk(join(ROOT, "public/fonts")).filter((file) => [".woff2", ".woff", ".ttf", ".otf"].includes(extname(file).toLowerCase())), LIMITS.fonts, { unit: "raw" })
// dist 合计：walk 出所有文件，估算「上传体积」= raw（含字体/图标/HTML）。
const distFiles = walk(DIST).filter((file) => statSync(file).isFile())
measure("total", distFiles, LIMITS.total, { unit: "raw" })

const pct = (value, limit) => `${((value / limit) * 100).toFixed(0)}%`
const labels = {
  js: ["入口 JS", "gzip"],
  css: ["CSS", "gzip"],
  fonts: ["字体", "raw"],
  total: ["dist 合计", "raw"],
}

/** 终端里中文占两列；按显示宽度补空格，表格才对得齐。 */
function displayWidth(text) {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    const wide =
      (code >= 0x11_00 && code <= 0x11_5f) ||
      (code >= 0x2e_80 && code <= 0xa4_cf) ||
      (code >= 0xac_00 && code <= 0xd7_a3) ||
      (code >= 0xf9_00 && code <= 0xfa_ff) ||
      (code >= 0xfe_30 && code <= 0xfe_6f) ||
      (code >= 0xff_00 && code <= 0xff_60) ||
      (code >= 0xff_e0 && code <= 0xff_e6)
    width += wide ? 2 : 1
  }
  return width
}

function padDisplay(text, width) {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)))
}

if (opts.json) {
  process.stdout.write(
    JSON.stringify(
      {
        ok: failures.length === 0,
        rows: rows.map((row) => ({
          kind: row.kind,
          measured: row.measured,
          limit: row.limit,
          unit: row.unit,
          files: row.parts.map((part) => ({ name: part.name, raw: part.raw, gzip: part.gzip })),
        })),
        failures: failures.map((row) => row.kind),
      },
      null,
      2,
    ) + "\n",
  )
  process.exit(failures.length === 0 ? 0 : 1)
}

process.stdout.write(bold("\nbudget · 构建产物体积 ") + dim(`(${relative(ROOT, DIST) || "dist"})\n\n`))
process.stdout.write(dim(`  ${padDisplay("项目", 10)}${padDisplay("文件", 40)}${padDisplay("实测", 14)}${padDisplay("预算", 10)}${padDisplay("用量", 8)}结果\n`))

for (const row of rows) {
  const [label, unit] = labels[row.kind]
  const ok = row.measured <= row.limit
  let files = row.parts.length > 0 ? row.parts.map((part) => part.name).join(", ") : "(没有文件)"
  if (displayWidth(files) > 38) files = `${row.parts.length} 个文件`
  const measured = `${human(row.measured)} ${unit}`
  const limit = human(row.limit)
  const mark = ok ? green("✓") : red("✗")
  const usage = ok ? warnColor(pct(row.measured, row.limit)) : red(pct(row.measured, row.limit))
  process.stdout.write(`  ${padDisplay(label, 10)}${padDisplay(files, 40)}${padDisplay(measured, 14)}${padDisplay(limit, 10)}${padDisplay(usage, 8)}${mark}\n`)
}

/** 用量 ≥95% 标黄（快撞线了），否则绿。 */
function warnColor(text) {
  const ratio = Number.parseFloat(text)
  if (ratio >= 95) return yellow(text)
  return green(text)
}

if (failures.length > 0) {
  process.stdout.write("\n" + red(bold(`budget: ${failures.length} 项超预算`)) + "\n")
  for (const failure of failures) {
    const [label] = labels[failure.kind]
    process.stdout.write(red(`  ✗ ${label}`) + `：${human(failure.measured)} > ${human(failure.limit)}\n`)
    for (const part of failure.parts.slice(0, 12)) {
      process.stdout.write(dim(`      ${part.name}  ${human(part.raw)} raw / ${human(part.gzip)} gzip\n`))
    }
    if (failure.parts.length === 0) process.stdout.write(dim("      没有找到对应产物（入口没构建出来？）\n"))
  }
  process.stdout.write("\n")
  process.exit(1)
}
process.stdout.write("\n" + green(bold("budget: 全部在预算内")) + "\n\n")
process.exit(0)
