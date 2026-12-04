#!/usr/bin/env node
/**
 * 一条命令跑完全部门禁（DESIGN §7）：
 *
 *   lint → test → check → contrast → build → budget → smoke
 *
 * 本地与 CI 都只记这一个入口（.github/workflows/ci.yml 只跑 `npm run verify`），
 * 避免「CI 跑的是另一套命令」的漂移。每一步都是 npm script，输出原样透传；
 * 默认失败即停，最后给一张汇总表（--keep-going 可以继续收集）。
 *
 * 用法：
 *   node scripts/verify.mjs                  全跑
 *   node scripts/verify.mjs --skip=smoke     跳过某几步（逗号分隔）
 *   node scripts/verify.mjs --only=check,contrast
 *   node scripts/verify.mjs --from=build     从某一步开始
 *   node scripts/verify.mjs --keep-going     失败也继续跑后面的
 *   node scripts/verify.mjs --list           只列阶段
 *
 * 退出码：全过 0；任一阶段失败/未跑 1。
 */
import { spawn } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))

/** DESIGN §7 的固定顺序（不要在这里塞无关步骤，顺序本身是契约）。 */
const STAGES = [
  { name: "lint", script: "lint", desc: "oxlint（src/ scripts/ tools/）" },
  { name: "test", script: "test", desc: "src/**/*.test.ts（逐文件独立进程）" },
  { name: "check", script: "check", desc: "theme.json ↔ settings.ts ↔ version ↔ 图标 ↔ 文档" },
  { name: "contrast", script: "contrast", desc: "两套皮肤 WCAG 对比度（正文 4.5 / 大字 3.0）" },
  { name: "build", script: "build", desc: "tsc -b && vite build" },
  { name: "budget", script: "budget", desc: "JS ≤200KB gzip / CSS ≤40KB / 字体 ≤260KB / dist ≤1.3MB" },
  { name: "smoke", script: "smoke", desc: "mockhub + headless Chrome 走一遍体验脚本" },
]

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = { keepGoing: false, list: false, from: null, skip: [], only: [] }
  for (const arg of argv) {
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    switch (flag) {
      case "--list":
        opts.list = true
        break
      case "--keep-going":
        opts.keepGoing = true
        break
      case "--from":
        opts.from = inline
        break
      case "--skip":
        opts.skip = (inline ?? "").split(",").map((s) => s.trim()).filter(Boolean)
        break
      case "--only":
        opts.only = (inline ?? "").split(",").map((s) => s.trim()).filter(Boolean)
        break
      case "-h":
      case "--help":
        process.stdout.write("用法：node scripts/verify.mjs [--from=阶段] [--skip=a,b] [--only=a,b] [--keep-going] [--list]\n")
        process.exit(0)
        break
      default:
        if (flag.startsWith("-")) {
          process.stderr.write(`verify: 未知参数 ${arg}\n`)
          process.exit(2)
        }
    }
  }
  return opts
}

const opts = parseArgs(process.argv.slice(2))

/* ────────────────────────────── 颜色 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const yellow = paint(33)
const dim = paint(2)
const bold = paint(1)

/* ────────────────────────────── 选阶段 ────────────────────────────── */

const known = new Set(STAGES.map((stage) => stage.name))
for (const [flag, list] of [
  ["--only", opts.only],
  ["--skip", opts.skip],
]) {
  const unknown = list.filter((name) => !known.has(name))
  if (unknown.length > 0) {
    process.stderr.write(red(`verify: ${flag} 里有未知阶段：${unknown.join(", ")}（可选：${[...known].join(", ")}）\n`))
    process.exit(2)
  }
}

let stages = [...STAGES]
if (opts.only.length > 0) stages = stages.filter((stage) => opts.only.includes(stage.name))
if (opts.from) {
  const index = stages.findIndex((stage) => stage.name === opts.from)
  if (index === -1) {
    process.stderr.write(red(`verify: --from 阶段不存在：${opts.from}\n`))
    process.exit(2)
  }
  stages = stages.slice(index)
}
if (opts.skip.length > 0) stages = stages.filter((stage) => !opts.skip.includes(stage.name))
if (opts.list) {
  for (const stage of stages) process.stdout.write(`${stage.name.padEnd(10)} npm run ${stage.script.padEnd(10)} ${dim(stage.desc)}\n`)
  process.exit(0)
}
if (stages.length === 0) {
  process.stderr.write(red("verify: 没有要跑的阶段\n"))
  process.exit(2)
}

/* ────────────────────────────── 执行 ────────────────────────────── */

const isWin = process.platform === "win32"
const npm = isWin ? "npm.cmd" : "npm"

function runStage(stage) {
  return new Promise((resolvePromise) => {
    const started = Date.now()
    // 参数化 spawn：Linux 上 shell:false 时不能把整条命令塞成字符串（会 ENOENT），
    // 而 Windows 的 npm.cmd 又必须走 shell —— 两边只有这一种写法都成立。
    const child = spawn(npm, ["run", stage.script], {
      cwd: ROOT,
      stdio: "inherit",
      shell: isWin,
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? (useColor ? "1" : "0") },
    })
    child.on("error", (error) => resolvePromise({ ok: false, ms: Date.now() - started, detail: error.message }))
    child.on("close", (code, signal) => resolvePromise({ ok: code === 0, ms: Date.now() - started, detail: signal ?? `exit ${code}` }))
  })
}

process.stdout.write(bold(`\nverify · ${stages.length} 个阶段`) + dim(`  ${stages.map((stage) => stage.name).join(" → ")}`) + "\n")
process.stdout.write(dim("─".repeat(64)) + "\n")

const results = []
const started = Date.now()
for (const [index, stage] of stages.entries()) {
  process.stdout.write(`\n${bold(`[${index + 1}/${stages.length}] ${stage.name}`)} ${dim(stage.desc)}\n`)
  const result = await runStage(stage)
  results.push({ ...stage, ...result })
  const seconds = (result.ms / 1000).toFixed(1)
  if (result.ok) {
    process.stdout.write(`${green("✓")} ${stage.name} ${dim(`${seconds}s`)}\n`)
  } else {
    process.stdout.write(`${red("✗")} ${stage.name} ${dim(`${seconds}s · ${result.detail}`)}\n`)
    if (!opts.keepGoing) {
      for (const notRun of stages.slice(index + 1)) results.push({ ...notRun, ok: null, skipped: true })
      break
    }
  }
}

/* ────────────────────────────── 汇总表 ────────────────────────────── */

const total = ((Date.now() - started) / 1000).toFixed(1)
const failed = results.filter((result) => result.ok === false)
const skipped = results.filter((result) => result.skipped)
const passed = results.filter((result) => result.ok === true)

process.stdout.write("\n" + dim("─".repeat(64)) + "\n")
process.stdout.write(bold("汇总\n"))
process.stdout.write(dim(`  ${"阶段".padEnd(12)}${"结果".padEnd(8)}${"耗时".padEnd(8)}命令\n`))
for (const result of results) {
  const status = result.skipped ? yellow("未跑") : result.ok ? green("通过") : red("失败")
  const seconds = result.ok === null ? "" : `${(result.ms / 1000).toFixed(1)}s`
  process.stdout.write(`  ${result.name.padEnd(12)}${status}      ${seconds.padEnd(8)}${dim(`npm run ${result.script}`)}\n`)
}

process.stdout.write("\n")
if (failed.length === 0) {
  process.stdout.write(green(bold(`verify: ${passed.length} 个阶段全过`)) + dim(` · ${total}s`) + "\n\n")
  process.exit(0)
}
process.stdout.write(red(bold(`verify: ${failed.length} 个阶段失败`)) + ` · ${passed.length} 过` + (skipped.length ? yellow(` · ${skipped.length} 未跑`) : "") + dim(` · ${total}s`) + "\n")
for (const result of failed) process.stdout.write(red(`  ✗ ${result.name}`) + dim(` — ${result.desc}`) + "\n")
for (const result of skipped) process.stdout.write(yellow(`  - ${result.name}（未跑）`) + "\n")
process.stdout.write("\n")
process.exit(1)
