#!/usr/bin/env node
/**
 * 站点图标生成器：从 public/favicon.svg 光栅化出浏览器/手机要的那几件。
 *
 * 为什么要生成而不是手放 PNG：
 *   - favicon.svg 是唯一设计源（黄铜罗盘星 + 刻度环），改设计只需重跑本脚本；
 *   - html 引用的是 favicon-32.png，iOS 要 180 的不透明 apple-touch；
 *   - favicon.ico 仍被部分老环境（Windows 快捷方式、旧书签栏、某些论坛抓取器）需要，
 *     而它必须是把多尺寸 PNG 包进 ICO 容器（Vista+ 认 PNG-in-ICO，省得自己写 BMP）。
 *
 * 光栅化用 devDependency 里的 sharp（仅构建期）；ICO 容器是 28 行字节拼接，
 * 不引第三方库。产物是确定性的（同输入 → 同字节），check-config 会核对尺寸，
 * 重跑 `npm run icons` 得到完全相同的文件。
 *
 * 用法：
 *   npm run icons              生成全部（可重复执行）
 *   node tools/gen-icons.mjs --check   只核对现有文件是否与重新生成的一致
 *
 * 产出（public/）：
 *   favicon-16.png / favicon-32.png / favicon-48.png   透明角、PNG
 *   favicon.ico                                        16/32/48 三尺寸 PNG-in-ICO
 *   apple-touch-icon.png                               180，深色底不透明（iOS 自己切圆角）
 *   apple-touch-icon-precomposed.png                   与上同字节（旧 iOS）
 * 不动 public/favicon.svg —— 它是设计源，由 lead 维护。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const PUBLIC = join(ROOT, "public")
const SOURCE = join(PUBLIC, "favicon.svg")
const CHECK = process.argv.includes("--check")

/** apple-touch 的深色底：与 favicon.svg 的砖底同色（#0d120c）。 */
const APPLE_BG = { r: 0x0d, g: 0x12, b: 0x0c, alpha: 1 }
const ICO_SIZES = [16, 32, 48]
const PNG_SIZES = [16, 32, 48]

/* ────────────────────────────── sharp ────────────────────────────── */

/** 动态 import sharp：缺依赖时给人话，而不是一堆 ERR_MODULE_NOT_FOUND。 */
async function loadSharp() {
  try {
    const mod = await import("sharp")
    return mod.default ?? mod
  } catch (error) {
    process.stderr.write(
      `gen-icons: 需要 devDependency sharp（npm ci 会装）。\n` +
        `  当前加载失败：${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exit(1)
  }
}

/* ────────────────────────────── ICO 容器 ────────────────────────────── */

/**
 * ICO 文件 = 6 字节头 + N×16 字节目录 + 各图片字节。
 * 每张图用 PNG 直存（width=0 表示 256，这里最大 48 不需要）。
 * 字段：width, height, palette(0), reserved(0), planes(1), bitCount(32),
 *       bytesInRes, imageOffset —— 全部小端。
 */
function encodeIco(items) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(items.length, 4)
  let offset = 6 + items.length * 16
  const entries = []
  const blobs = []
  for (const item of items) {
    const entry = Buffer.alloc(16)
    entry[0] = item.size >= 256 ? 0 : item.size
    entry[1] = item.size >= 256 ? 0 : item.size
    entry[2] = 0 // palette
    entry[3] = 0 // reserved
    entry.writeUInt16LE(1, 4) // color planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(item.png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += item.png.length
    entries.push(entry)
    blobs.push(item.png)
  }
  return Buffer.concat([header, ...entries, ...blobs])
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

async function build() {
  if (!existsSync(SOURCE)) {
    process.stderr.write(`gen-icons: 找不到设计源 ${SOURCE}（favicon.svg 由 lead 维护）\n`)
    process.exit(1)
  }
  const sharp = await loadSharp()
  const svg = readFileSync(SOURCE)
  const outputs = []

  /** 透明角 + 普通缩放（favicon 的圆角由设计稿的 rx 决定）。 */
  const renderPng = async (size) => {
    const png = await sharp(svg, { density: Math.max(72, Math.ceil((size / 64) * 72)) })
      .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer()
    return png
  }

  for (const size of PNG_SIZES) {
    outputs.push({ rel: `favicon-${size}.png`, what: `png ${size}`, bytes: await renderPng(size) })
  }

  // ICO 里放 16/32/48 三档；全部用 PNG 载荷，Windows/现代浏览器都认。
  const icoItems = []
  for (const size of ICO_SIZES) icoItems.push({ size, png: await renderPng(size) })
  outputs.push({ rel: "favicon.ico", what: `ico ${ICO_SIZES.join("+")}`, bytes: encodeIco(icoItems) })

  // apple-touch：180，必须不透明（iOS 会在上方加黑色状态栏，透明像素会变黑边）。
  const apple = await sharp(svg, { density: 288 })
    .resize(180, 180, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .flatten({ background: APPLE_BG })
    .png({ compressionLevel: 9 })
    .toBuffer()
  outputs.push({ rel: "apple-touch-icon.png", what: "png 180（深色底不透明）", bytes: apple })
  outputs.push({ rel: "apple-touch-icon-precomposed.png", what: "png 180（同字节）", bytes: apple })

  return outputs
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString("ascii", 12, 16) !== "IHDR") return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function icoSizes(buffer) {
  const count = buffer.readUInt16LE(4)
  const sizes = []
  for (let i = 0; i < count; i++) {
    const offset = 6 + i * 16
    if (offset + 16 > buffer.length) break
    sizes.push(buffer[offset] === 0 ? 256 : buffer[offset])
  }
  return sizes
}

const outputs = await build()

if (CHECK) {
  let failed = 0
  for (const output of outputs) {
    const file = join(PUBLIC, output.rel)
    if (!existsSync(file)) {
      process.stdout.write(`✗ ${output.rel} 不存在（先 npm run icons）\n`)
      failed += 1
      continue
    }
    const have = readFileSync(file)
    if (!have.equals(output.bytes)) {
      process.stdout.write(`✗ ${output.rel} 与 favicon.svg 不一致（重跑 npm run icons）\n`)
      failed += 1
      continue
    }
    const extra = output.rel.endsWith(".ico")
      ? ` 尺寸 ${icoSizes(have).join("+")}`
      : output.rel.endsWith(".png")
        ? ` ${pngSize(have)?.width ?? "?"}px`
        : ""
    process.stdout.write(`✓ ${output.rel}${extra}\n`)
  }
  process.exit(failed === 0 ? 0 : 1)
}

if (!existsSync(PUBLIC)) {
  process.stderr.write(`gen-icons: public/ 不存在：${PUBLIC}\n`)
  process.exit(1)
}
for (const output of outputs) {
  writeFileSync(join(PUBLIC, output.rel), output.bytes)
  process.stdout.write(`✓ public/${output.rel}  ${output.bytes.length}B  (${output.what})\n`)
}
process.stdout.write(`\n图标已生成（设计源 public/favicon.svg，重跑结果字节一致）\n`)
