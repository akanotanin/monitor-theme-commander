#!/usr/bin/env node
/**
 * 跑 src/ 下所有 *.test.ts —— 零框架、零依赖。
 *
 * 为什么不用测试框架：单测就是一个 `node --experimental-strip-types foo.test.ts`
 * （node:assert/strict + 纯函数）。框架只会给 CI 与依赖树添负担；这里只负责发现、
 * 逐个独立进程跑、限时、汇总 —— 每个文件一个进程，模块级状态互不污染。
 *
 * 关于 --experimental-strip-types：Node 22.6–22.17 必须显式开；22.18+ 默认开；24 上 flag
 * 已废弃。所以先探测 flag 是否可用（可用就带，保持 22.x 全系一致），不可用就自动降级成
 * 裸 `node`（24+ 不需要 flag）。这是「检测能力」而不是「猜版本号」。
 *
 * 用法：
 *   node scripts/test.mjs                 全部
 *   node scripts/test.mjs format status   只跑路径含这些词的文件（任一命中）
 *   node scripts/test.mjs --filter=format,status   同上（CI 友好的写法）
 *   node scripts/test.mjs --list          只列文件
 *   node scripts/test.mjs --bail          第一个失败就停
 *   node scripts/test.mjs --require       一个测试都没有时也返回 1（发布门禁用）
 *   node scripts/test.mjs --timeout=60000 单文件超时（默认 120s）
 *
 * 退出码：有失败 → 1；--require 且没有测试 → 1。
 */
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const DEFAULT_TIMEOUT = 120_000
const isWin = process.platform === "win32"

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = { dir: "src", filters: [], timeout: DEFAULT_TIMEOUT, bail: false, list: false, require: false, verbose: false }
  for (const arg of argv) {
    if (arg === "--list") opts.list = true
    else if (arg === "--bail") opts.bail = true
    else if (arg === "--require") opts.require = true
    else if (arg === "--verbose") opts.verbose = true
    else if (arg.startsWith("--timeout=")) opts.timeout = Math.max(1000, Number(arg.slice(10)) || DEFAULT_TIMEOUT)
    else if (arg.startsWith("--dir=")) opts.dir = arg.slice("--dir=".length)
    else if (arg.startsWith("--filter=")) {
      opts.filters.push(...arg.slice("--filter=".length).split(",").map((word) => word.trim().toLowerCase()).filter(Boolean))
    } else if (arg.startsWith("-")) {
      process.stderr.write(`test: 未知参数 ${arg}\n`)
      process.exit(2)
    } else opts.filters.push(arg.toLowerCase())
  }
  return opts
}

const opts = parseArgs(process.argv.slice(2))
const SRC = resolve(ROOT, opts.dir)
if (!existsSync(SRC)) {
  process.stderr.write(`test: 测试目录不存在：${SRC}\n`)
  process.exit(2)
}

/* ────────────────────────────── 颜色 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const yellow = paint(33)
const dim = paint(2)
const bold = paint(1)

/* ────────────────────────────── 发现测试 ────────────────────────────── */

/** 递归找 *.test.ts（跳过 node_modules/.git/dist）。 */
function findTests(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    process.stderr.write(`test: 读不了 ${dir}: ${error.message}\n`)
    return out
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...findTests(path))
    else if (entry.isFile() && entry.name.endsWith(".test.ts")) out.push(path)
  }
  return out
}

const all = findTests(SRC)
const picked = opts.filters.length === 0 ? all : all.filter((file) => opts.filters.some((word) => file.toLowerCase().includes(word)))

if (opts.list) {
  for (const file of picked) process.stdout.write(`${relative(ROOT, file).replaceAll("\\", "/")}\n`)
  process.exit(0)
}

if (all.length === 0) {
  process.stdout.write(yellow("test: src/ 下还没有 *.test.ts（源码仍在并行开发中）") + "\n")
  process.exit(opts.require ? 1 : 0)
}
if (picked.length === 0) {
  process.stderr.write(red(`test: 没有匹配 ${JSON.stringify(opts.filters)} 的测试文件\n`))
  process.exit(1)
}

/* ────────────────────────────── Node 版本 / flag 探测 ────────────────────────────── */

const [major, minor] = process.versions.node.split(".").map(Number)
if (major < 22 || (major === 22 && minor < 6)) {
  process.stderr.write(red(`test: 需要 Node ≥ 22.6（TS 类型剥离），当前 ${process.versions.node}\n`))
  process.exit(1)
}

/**
 * 探测 `node --experimental-strip-types` 是否可用：用 `-e "0"` 试跑一次。
 * 可用 → 带上（22.6–22.17 靠它，22.18+ 无害）；不可用 → 降级成裸 node（24+ 默认剥离）。
 */
function detectNodeArgs() {
  const candidates = [
    ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"],
    ["--experimental-strip-types"],
    [],
  ]
  for (const candidate of candidates) {
    const probe = spawnSync(process.execPath, [...candidate, "-e", "0"], { stdio: "ignore", windowsHide: true })
    if (probe.status === 0) return candidate
  }
  return []
}

const nodeArgs = detectNodeArgs()
if (opts.verbose) process.stdout.write(dim(`  运行参数：node ${nodeArgs.join(" ") || "(无)"}\n`))

/* ────────────────────────────── 执行 ────────────────────────────── */

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (isWin) {
    // Windows 上 kill() 杀不掉子进程树；测试文件本身不该起子进程，保险起见走 taskkill。
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
    } catch {
      child.kill("SIGKILL")
    }
    return
  }
  try {
    child.kill("SIGKILL")
  } catch {
    /* 已经退了 */
  }
}

function runFile(file) {
  return new Promise((resolvePromise) => {
    const started = Date.now()
    const rel = relative(ROOT, file).replaceAll("\\", "/")
    // 用 --dir 指向仓库外时（自测 test.mjs），相对路径会全是 ../，直接显示绝对路径更好读。
    const display = rel.startsWith("..") ? file.replaceAll("\\", "/") : rel
    const child = spawn(process.execPath, [...nodeArgs, file], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, NO_COLOR: useColor ? "" : "1" },
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, opts.timeout)

    child.on("error", (error) => {
      clearTimeout(timer)
      resolvePromise({ file, display, ok: false, ms: Date.now() - started, stdout: `${stdout}\nspawn 失败: ${error.message}`, stderr, timedOut })
    })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      const ok = code === 0 && !timedOut
      resolvePromise({ file, display, ok, ms: Date.now() - started, stdout, stderr, timedOut, code, signal })
    })
  })
}

/** 失败时只打尾部，避免一个 assert diff 刷满屏。 */
function tail(text, lines = 40) {
  const trimmed = text.replace(/\s+$/u, "")
  if (trimmed === "") return ""
  const allLines = trimmed.split(/\r?\n/u)
  const shown = allLines.slice(-lines)
  return (allLines.length > lines ? dim(`… 省略 ${allLines.length - lines} 行\n`) : "") + shown.join("\n")
}

const results = []
process.stdout.write(bold(`\ntest · ${picked.length} 个文件 · 超时 ${opts.timeout / 1000}s\n`) + "\n")

for (const [index, file] of picked.entries()) {
  const result = await runFile(file)
  results.push(result)
  const prefix = `[${String(index + 1).padStart(2, "0")}/${picked.length}]`
  const mark = result.ok ? green("✓") : red("✗")
  const ms = dim(`${result.ms}ms`)
  process.stdout.write(`${prefix} ${mark} ${result.display} ${ms}\n`)
  if (!result.ok) {
    const reason = result.timedOut ? `超时 ${opts.timeout / 1000}s` : `退出码 ${result.code}${result.signal ? ` / ${result.signal}` : ""}`
    process.stdout.write(red(`        ${reason}`) + "\n")
    const body = [tail(result.stdout), tail(result.stderr)].filter(Boolean).join("\n")
    if (body) process.stdout.write(body.replace(/^/gmu, "        ") + "\n")
    if (opts.bail) {
      process.stdout.write(yellow("\n--bail：已停在第一个失败\n"))
      break
    }
  }
}

/* ────────────────────────────── 汇总 ────────────────────────────── */

const passed = results.filter((result) => result.ok).length
const failed = results.length - passed
const skipped = picked.length - results.length
const totalMs = results.reduce((sum, result) => sum + result.ms, 0)
process.stdout.write("\n")
if (failed === 0 && skipped === 0) {
  process.stdout.write(green(bold(`test: ${passed} 个文件全过`)) + dim(` · ${totalMs}ms`) + "\n\n")
  process.exit(0)
}
process.stdout.write(red(bold(`test: ${failed} 个失败`)) + ` · ${passed} 个通过` + (skipped ? yellow(` · ${skipped} 个未跑`) : "") + "\n")
for (const result of results.filter((item) => !item.ok)) process.stdout.write(red(`  ✗ ${result.display}`) + "\n")
process.stdout.write("\n")
process.exit(1)
