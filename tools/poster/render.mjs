#!/usr/bin/env node
/**
 * 生成主题面板缩略图 preview.png（1600×900 海报）。
 *
 * 为什么不用应用的整屏截图：主题卡片在 200px 宽的位置展示，整屏截图缩下去
 * 只剩一片暗色噪点；海报把字标、四个卖点、夜战/晨图/点名三张实拍裁切放进同一张纸，
 * 缩到缩略图大小也认得出这是「COMMANDER · 战情指挥所」。
 *
 * 前置：先 `npm run shot`（需要 shots/desktop-night.png、desktop-paper.png、rollcall.png）。
 * 用法：node tools/poster/render.mjs
 *
 * 依赖：sharp（devDependencies）做裁切；Chrome/Chromium 做渲染（scripts/lib/cdp.mjs 的 findChrome）。
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import sharp from "sharp"
import { findChrome } from "../../scripts/lib/cdp.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, "../..")
const CACHE = join(HERE, ".cache")
const SHOTS = join(ROOT, "shots")
const PREVIEW = join(ROOT, "preview.png")

/** 版本号从 theme.json 读，海报上不用再手写（2.0.0 → 2.0.4 曾漏改三处）。 */
const VERSION = JSON.parse(readFileSync(join(ROOT, "theme.json"), "utf8")).version ?? ""

function need(file) {
  if (!existsSync(file)) {
    console.error(`poster: 缺少 ${file}；先跑 npm run shot`)
    process.exit(1)
  }
}

need(join(SHOTS, "desktop-night.png"))
need(join(SHOTS, "desktop-paper.png"))
need(join(SHOTS, "rollcall.png"))
mkdirSync(CACHE, { recursive: true })

// 两张缩略图用实拍的关键区域裁切，而不是整屏缩放（缩到最后只剩噪点）
await sharp(join(SHOTS, "desktop-paper.png")).extract({ left: 16, top: 140, width: 1070, height: 590 }).toFile(join(CACHE, "paper-crop.png"))
await sharp(join(SHOTS, "rollcall.png")).extract({ left: 330, top: 300, width: 800, height: 460 }).toFile(join(CACHE, "roll-crop.png"))

const chrome = findChrome()
if (!chrome) {
  console.error("poster: 找不到 Chrome/Chromium（可用 CHROME_BIN 指定）")
  process.exit(1)
}

execFileSync(
  chrome,
  [
    "--headless=new",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--window-size=1600,900",
    "--virtual-time-budget=4000",
    `--screenshot=${PREVIEW}`,
    `${pathToFileURL(join(HERE, "poster.html")).href}${VERSION ? `?ver=${encodeURIComponent(VERSION)}` : ""}`,
  ],
  { stdio: ["ignore", "ignore", "pipe"], timeout: 60_000 },
)

const size = await sharp(PREVIEW).metadata()
if (size.width !== 1600 || size.height !== 900) {
  console.error(`poster: preview.png 尺寸异常 ${size.width}×${size.height}`)
  process.exit(1)
}
console.log(`poster: preview.png ${size.width}×${size.height} ${(readFileSync(PREVIEW).length / 1024).toFixed(0)}KB`)
