#!/usr/bin/env node
/**
 * 打包：确定性 tar.gz（release/theme.tar.gz + .sha256）。
 *
 * 为什么手写 ustar：发布校验靠「同样的输入永远得到同一个 sha256」，而系统 tar / npm tar
 * 会把当前时间、用户名、文件顺序、gzip 头 mtime 带进去。这里全部固定：
 *   - mtime = 946684800（2000-01-01T00:00:00Z）
 *   - uid/gid = 0、uname/gname = ""、文件 mode 0644（目录 0755）
 *   - 条目顺序：归档路径字典序（目录条目在文件之前）
 *   - gzip level 9，gzip 头的 mtime=0、OS=255（Windows/Linux 的 zlib OS 字节不同，固定成 255）
 *
 * 包内容（DESIGN §7）：theme.json、dist/**（保留 dist 这一层）、preview.png、LICENSE、
 * THIRD-PARTY.md、FONTS.md。README 不进包（hub 后台展示用）。
 *
 * 为什么保留 dist/ 这一层：主题包解压后要能直接看出「哪些是构建产物」，且 hub 的主题
 * 安装约定是 dist/ 下的 index.html 为站点入口。
 *
 * 用法：
 *   node scripts/package.mjs                 写 release/theme.tar.gz + .sha256
 *   node scripts/package.mjs --twice         连打两次比对 sha256（确定性自测）
 *   node scripts/package.mjs --root=<dir>    打包别的目录（自测用）
 *   node scripts/package.mjs --out=<dir>     换输出目录（默认 release/）
 *   node scripts/package.mjs --quiet         不列清单
 *
 * 退出码：缺文件 / 产物过期 / 两次 sha256 不一致 / 打包失败 → 1。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"

const REAL_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = { root: REAL_ROOT, out: join(REAL_ROOT, "release"), twice: false, quiet: false }
  for (const arg of argv) {
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    switch (flag) {
      case "--out":
        opts.out = resolve(inline ?? "release")
        break
      case "--root":
        opts.root = resolve(inline ?? ".")
        break
      case "--twice":
        opts.twice = true
        break
      case "--quiet":
        opts.quiet = true
        break
      case "-h":
      case "--help":
        process.stdout.write("用法：node scripts/package.mjs [--out=release] [--root=.] [--twice] [--quiet]\n")
        process.exit(0)
        break
      default:
        if (flag.startsWith("-")) {
          process.stderr.write(`package: 未知参数 ${arg}\n`)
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

/* ────────────────────────────── 清单 ────────────────────────────── */

/** 归档内的固定条目（根目录文件）。preview.png / THIRD-PARTY.md 是硬要求。 */
const ROOT_FILES = ["theme.json", "preview.png", "LICENSE", "THIRD-PARTY.md", "FONTS.md"]
/** 构建输入：任何一个比 dist/index.html 新，都说明 dist 是旧产物。 */
const BUILD_INPUTS = ["index.html", "theme.json", "package.json", "vite.config.ts", "tsconfig.json", "tsconfig.app.json", "tsconfig.node.json"]

function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

function walkFiles(dir, prefix) {
  const out = []
  for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
    const full = join(dir, name)
    const stat = statSync(full)
    const archivePath = prefix === "" ? name : `${prefix}/${name}`
    if (stat.isDirectory()) out.push(...walkFiles(full, archivePath))
    else if (stat.isFile()) out.push({ path: archivePath, source: full, size: stat.size })
  }
  return out
}

/**
 * 收集要进包的文件：[{ path, source, size }]，path 是归档内路径（/ 分隔）。
 * 同时做「缺文件」与「产物过期」检查 —— 这两类错误在发布后才发现代价最大。
 */
function collectEntries(root) {
  const entries = []
  const warnings = []
  const missing = []

  for (const name of ROOT_FILES) {
    const full = join(root, name)
    if (!existsSync(full) || !statSync(full).isFile()) missing.push(name)
    else entries.push({ path: name, source: full, size: statSync(full).size })
  }

  const distDir = join(root, "dist")
  if (!existsSync(join(distDir, "index.html"))) {
    missing.push("dist/index.html")
  } else {
    entries.push(...walkFiles(distDir, "dist"))
  }

  // 产物过期：dist 是「发布物的最后一环」，比任何构建输入旧都说明忘了 rebuild。
  const distTime = mtimeOf(join(distDir, "index.html"))
  const stale = []
  const inputs = [
    ...BUILD_INPUTS.map((name) => join(root, name)),
    ...(existsSync(join(root, "src")) ? walkFiles(join(root, "src"), "src").map((file) => file.source) : []),
    ...(existsSync(join(root, "public")) ? walkFiles(join(root, "public"), "public").map((file) => file.source) : []),
  ]
  for (const input of inputs) {
    if (mtimeOf(input) > distTime) stale.push(relative(root, input).replaceAll("\\", "/"))
  }
  if (stale.length > 0) {
    return { entries, warnings, missing, stale: stale.slice(0, 8), staleTotal: stale.length }
  }

  // preview.png 是海报合成产物：比任何一张输入实拍或模板旧，就说明改完没重跑 poster。
  // （以前这里对着 dist 比，但 `npm run package` 自己会重建 dist，每次都会假报警；
  //  真正的链条是 dist → shots → preview，dist 那一环由上面的 stale 检查负责。）
  const previewTime = mtimeOf(join(root, "preview.png"))
  if (previewTime > 0) {
    const sources = [
      join(root, "shots/desktop-night.png"),
      join(root, "shots/desktop-paper.png"),
      join(root, "shots/rollcall.png"),
      join(root, "tools/poster/poster.html"),
      join(root, "tools/poster/render.mjs"),
    ].filter((file) => existsSync(file))
    const staleSources = sources.filter((file) => mtimeOf(file) > previewTime)
    if (staleSources.length > 0) {
      const names = staleSources.map((file) => relative(root, file).replaceAll("\\", "/"))
      warnings.push(`preview.png 比 ${names.join("、")} 旧：重跑 npm run poster 合成封面`)
    }
  }

  return { entries, warnings, missing, stale: [], staleTotal: 0 }
}

/* ────────────────────────────── ustar ────────────────────────────── */

const BLOCK = 512
const FIXED_MTIME = 946_684_800 // 2000-01-01T00:00:00Z
const FIXED_UID = 0
const FIXED_GID = 0

/** 把字符串写进固定长度的字段（NUL 结尾，超长抛出）。 */
function writeString(buffer, offset, length, value) {
  const bytes = Buffer.from(value, "utf8")
  if (bytes.length > length) throw new Error(`ustar 字段溢出（${length}B）：${value}`)
  bytes.copy(buffer, offset, 0, Math.min(bytes.length, length))
}

/** 八进制数字段：pad 到 length-1 位 + NUL 结尾。 */
function writeOctal(buffer, offset, length, value) {
  const text = Math.max(0, value).toString(8).padStart(length - 1, "0")
  if (text.length > length - 1) throw new Error(`ustar 八进制字段溢出（${length}B）：${value}`)
  buffer.write(text, offset, "ascii")
  buffer[offset + length - 1] = 0
}

/** 生成 512B 的 ustar 头。 */
function ustarHeader(name, { mode, size, typeflag, mtime = FIXED_MTIME }) {
  const header = Buffer.alloc(512)
  // name 100B：太长就拆成 prefix(155) + name(100)，在斜杠处切。
  let prefix = ""
  let base = name
  if (Buffer.byteLength(name, "utf8") > 100) {
    const parts = name.split("/")
    let best = -1
    for (let i = 1; i < parts.length; i++) {
      const candidatePrefix = parts.slice(0, i).join("/")
      const candidateBase = parts.slice(i).join("/")
      if (Buffer.byteLength(candidatePrefix, "utf8") <= 155 && Buffer.byteLength(candidateBase, "utf8") <= 100) best = i
    }
    if (best === -1) throw new Error(`归档路径太长，ustar 放不下：${name}`)
    prefix = parts.slice(0, best).join("/")
    base = parts.slice(best).join("/")
  }
  writeString(header, 0, 100, base)
  writeOctal(header, 100, 8, mode)
  writeOctal(header, 108, 8, FIXED_UID)
  writeOctal(header, 116, 8, FIXED_GID)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, mtime)
  header.fill(0x20, 148, 156) // chksum 先当空格
  header[156] = typeflag.charCodeAt(0)
  writeString(header, 157, 100, "") // linkname
  writeString(header, 257, 6, "ustar") // magic "ustar\0"
  header[263] = 0
  header.write("00", 264, "ascii") // version
  writeString(header, 265, 32, "") // uname：固定空
  writeString(header, 297, 32, "") // gname：固定空
  writeOctal(header, 329, 8, 0) // devmajor
  writeOctal(header, 337, 8, 0) // devminor
  writeString(header, 345, 155, prefix)
  // chksum：覆盖整个头（此时 chksum 字段是空格），按八进制 6 位 + NUL + 空格。
  let sum = 0
  for (const byte of header) sum += byte
  header.write(sum.toString(8).padStart(6, "0"), 148, "ascii")
  header[154] = 0
  header[155] = 0x20
  return header
}

/** 把条目列表写成 tar 字节流（目录条目在文件之前，全部字典序）。 */
function buildTar(files) {
  const chunks = []
  const dirs = new Set()
  for (const file of files) {
    const parts = file.path.split("/")
    for (let i = 1; i < parts.length; i++) dirs.add(`${parts.slice(0, i).join("/")}/`)
  }
  const entries = [
    ...[...dirs].map((path) => ({ path, kind: "dir", size: 0, source: null })),
    ...files.map((file) => ({ path: file.path, kind: "file", size: file.size, source: file.source })),
  ]
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  for (const entry of entries) {
    if (entry.kind === "dir") {
      chunks.push(ustarHeader(entry.path, { mode: 0o755, size: 0, typeflag: "5" }))
      continue
    }
    const data = readFileSync(entry.source)
    chunks.push(ustarHeader(entry.path, { mode: 0o644, size: data.length, typeflag: "0" }))
    chunks.push(data)
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK
    if (pad > 0) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024)) // 两个全零块收尾
  return Buffer.concat(chunks)
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

function human(bytes) {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(2)}MB`
}

function buildPackage(root) {
  const { entries, warnings, missing, stale, staleTotal } = collectEntries(root)
  if (missing.length > 0) {
    throw new Error(
      `打包缺少文件：${missing.join(", ")}\n` +
        `先跑 npm run build（dist/）、npm run shot && npm run poster（preview.png），并确认 theme.json / THIRD-PARTY.md / FONTS.md / LICENSE 已就位。`,
    )
  }
  if (stale.length > 0) {
    throw new Error(
      `dist/ 是旧产物：${staleTotal} 个构建输入比 dist/index.html 新\n` +
        `  例如：${stale.join(", ")}\n先跑 npm run build 再打包。`,
    )
  }
  const tar = buildTar(entries)
  const gz = gzipSync(tar, { level: 9 })
  // gzip 头的 OS 字节各平台 zlib 不同（Windows=10、Linux=3）；固定成 255，保证跨平台 sha256 一致。
  gz[9] = 0xff
  return { entries, warnings, tar, gz, sha256: createHash("sha256").update(gz).digest("hex") }
}

function main() {
  const started = Date.now()
  let first
  try {
    first = buildPackage(opts.root)
  } catch (error) {
    process.stderr.write(red(`\npackage: ${error instanceof Error ? error.message : String(error)}\n\n`))
    return 1
  }

  if (opts.twice) {
    const second = buildPackage(opts.root)
    if (second.sha256 !== first.sha256) {
      process.stderr.write(red(`\npackage: 两次打包 sha256 不一致！\n  ${first.sha256}\n  ${second.sha256}\n\n`))
      return 1
    }
    process.stdout.write(dim("  确定性自测：两次打包 sha256 一致\n"))
  }

  mkdirSync(opts.out, { recursive: true })
  const tarPath = join(opts.out, "theme.tar.gz")
  const shaPath = `${tarPath}.sha256`
  writeFileSync(tarPath, first.gz)
  writeFileSync(shaPath, `${first.sha256}  theme.tar.gz\n`)

  if (!opts.quiet) {
    process.stdout.write(bold("\npackage · 发布包\n\n"))
    process.stdout.write(dim(`  ${"归档路径".padEnd(40)}${"大小".padEnd(10)}来源\n`))
    for (const entry of first.entries) {
      const source = relative(opts.root, entry.source).replaceAll("\\", "/")
      process.stdout.write(`  ${entry.path.padEnd(40)}${human(entry.size).padEnd(10)}${source}\n`)
    }
    for (const warning of first.warnings) process.stdout.write(yellow(`  ! ${warning}\n`))
    process.stdout.write("\n")
  }
  process.stdout.write(`  ${green("✓")} ${tarPath}  ${human(first.gz.length)} gzip / ${human(first.tar.length)} tar\n`)
  process.stdout.write(`  ${green("✓")} ${shaPath}  ${first.sha256}\n`)
  process.stdout.write(dim(`  ${first.entries.length} 个文件 · ${((Date.now() - started) / 1000).toFixed(1)}s\n\n`))
  return 0
}

process.exit(main())
