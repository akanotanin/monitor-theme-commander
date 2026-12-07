#!/usr/bin/env node
/**
 * 取景：mockhub + headless Chrome（CDP）截 DESIGN §7 要的那几张图。
 *
 * 产出（默认 shots/）：
 *   desktop-night.png  1440×900  夜色沙盘（默认视图首屏）
 *   desktop-paper.png  1440×900  晨图皮肤（同一版式）
 *   roster.png         1440×900  花名册
 *   sitrep.png         1440×900  战报
 *   dossier.png        1440×900  单机档案（含历史图表）
 *   mobile.png         390×844   手机竖屏
 *   rollcall.png       1440×900  点名完成瞬间（结果印章）
 *   --preview          额外写 1600×900 首屏裸截（默认 shots/preview-raw.png，**不是**根目录
 *                      preview.png）。封面 preview.png 由 `npm run poster` 合成海报产出；
 *                      前台再接受 `--preview-out=` 指定路径，但别指到根目录（会覆盖海报）。
 *
 * 截图前一律等「数据就绪」：图钉数 = /api/nodes 的节点数 且 链路灯 LIVE；再等
 * document.fonts.ready，避免字体没换上就截（截出来是回退字体）。
 *
 * 依赖：先 npm run build（或用 --url 指 vite dev）。
 * 用法：
 *   node scripts/shot.mjs
 *   node scripts/shot.mjs --preview
 *   node scripts/shot.mjs --url=http://127.0.0.1:5183 --out=shots
 *   node scripts/shot.mjs --keep --headed     截完保持浏览器（手点复核）
 *
 * 退出码：截图全成功 0；dist 缺失 / 元素等不到 / 写入失败 1。
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { openPage, ROOT, sleep } from "./lib/cdp.mjs"
import { startMockHub } from "./lib/mockhub.mjs"
import { distStaleness } from "./lib/build-info.mjs"
import { SEL, visibleExpr } from "./lib/selectors.mjs"

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = {
    url: null,
    out: join(ROOT, "shots"),
    keep: false,
    headed: false,
    preview: false,
    previewOut: join(ROOT, "shots", "preview-raw.png"),
    mockArgs: [],
    timeout: 30_000,
  }
  for (const arg of argv) {
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    switch (flag) {
      case "--url":
        opts.url = inline
        break
      case "--out":
        opts.out = resolve(ROOT, inline ?? "shots")
        break
      case "--keep":
        opts.keep = true
        break
      case "--headed":
        opts.headed = true
        break
      case "--preview":
        opts.preview = true
        break
      case "--preview-out": {
        opts.preview = true
        const target = resolve(ROOT, inline ?? "shots/preview-raw.png")
        // 根目录 preview.png 是打包进 theme.tar.gz 的封面海报（npm run poster 产出，
        // 左侧字标 + 四卖点 + 三张实拍拼图）。用裸截覆盖它 = 封面退化成一张糊掉的
        // 整屏截图，2.0.1–2.0.4 就是这么丢的。这里直接拒写。
        if (target === join(ROOT, "preview.png")) {
          process.stderr.write(
            "shot: --preview-out 不能指向根目录 preview.png（那是 npm run poster 的封面海报）；\n" +
              "裸截请用 shots/preview-raw.png，需要封面请跑 npm run poster。\n",
          )
          process.exit(2)
        }
        opts.previewOut = target
        break
      }
      case "--mock-args":
        opts.mockArgs = (inline ?? "").split(/\s+/u).filter(Boolean)
        break
      case "--timeout":
        opts.timeout = Number(inline) || opts.timeout
        break
      case "-h":
      case "--help":
        process.stdout.write("用法：node scripts/shot.mjs [--url=http://…] [--out=shots] [--preview] [--keep] [--headed]\n")
        process.exit(0)
        break
      default:
        if (flag.startsWith("-")) {
          process.stderr.write(`shot: 未知参数 ${arg}\n`)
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
const yellow = paint(33)
const red = paint(31)
const dim = paint(2)
const bold = paint(1)

/* ────────────────────────────── 页面小工具 ────────────────────────────── */

const q = (selector) => JSON.stringify(selector)
let page = null
let written = []

async function click(selector) {
  const box = await page.evaluate(`(() => {
    const el = document.querySelector(${q(selector)})
    if (!el) return null
    el.scrollIntoView({ block: "center", inline: "center" })
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })()`)
  if (!box) throw new Error(`找不到可点击元素：${selector}`)
  await page.click(box.x, box.y)
  await sleep(150)
}

async function doubleClick(selector) {
  const box = await page.evaluate(`(() => {
    const el = document.querySelector(${q(selector)})
    if (!el) return null
    el.scrollIntoView({ block: "center", inline: "center" })
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })()`)
  if (!box) throw new Error(`找不到可双击元素：${selector}`)
  const base = { x: box.x, y: box.y, button: "left" }
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, clickCount: 1 })
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, clickCount: 1 })
  await sleep(40)
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, clickCount: 2 })
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, clickCount: 2 })
  await sleep(200)
}

function waitVisible(selector, timeoutMs = opts.timeout, description = selector) {
  return page.waitFor(visibleExpr(selector), { timeoutMs, description: `可见 ${description}` })
}

/** 等数据就绪：图钉数 = 节点数 且 链路 LIVE。 */
function waitReady(nodeCount, timeoutMs = opts.timeout) {
  return page.waitFor(
    `(() => {
      const pins = document.querySelectorAll(${q(SEL.pin)}).length
      const channel = document.querySelector(${q(SEL.channel)})
      const text = channel ? (channel.innerText || channel.textContent || "") : ""
      return pins === ${nodeCount} && /LIVE/u.test(text)
    })()`,
    { timeoutMs, description: `图钉 ${nodeCount} 枚 + 链路 LIVE` },
  )
}

/** 等字体加载完（否则截到回退字体，图看起来「不像设计」）。 */
async function waitFonts() {
  try {
    await page.evaluate("document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true", { awaitPromise: true })
  } catch {
    /* 字体 API 不可用就算了 */
  }
}

/** 截一张图并记录尺寸/字节。 */
async function saveShot(file, note = "") {
  await waitFonts()
  await sleep(250)
  const png = await page.screenshot()
  writeFileSync(file, png)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  written.push({ file, width, height, bytes: png.length, note })
  process.stdout.write(
    `  ${green("✓")} ${relative(ROOT, file).replaceAll("\\", "/")}  ${width}x${height}  ${(png.length / 1024).toFixed(0)}KB${note ? dim(`  ${note}`) : ""}\n`,
  )
}

/** 访客状态清空后 reload：保证「默认视图首屏」是真正的默认（hub default_view + 夜战）。 */
async function resetVisitor({ skin = null } = {}) {
  await page.evaluate("localStorage.clear()")
  if (skin) {
    // commander.skin 给首帧脚本用；commander.pref.skin 是访客偏好的权威来源（不被站点默认覆盖）。
    await page.evaluate(
      `(() => {
        localStorage.setItem("commander.skin", ${q(skin)})
        localStorage.setItem("commander.pref.skin", ${q(skin)})
      })()`,
    )
  }
  await page.reload({ timeoutMs: opts.timeout })
  await page.waitFor(`document.documentElement.dataset.skin === ${q(skin ?? "night")}`, {
    timeoutMs: opts.timeout,
    description: `html[data-skin=${skin ?? "night"}]`,
  })
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

async function main() {
  const distIndex = join(ROOT, "dist", "index.html")
  if (!opts.url && !existsSync(distIndex)) {
    process.stderr.write(red(`\nshot: dist/ 还没构建（缺 ${distIndex}）\n先跑：npm run build\n或用 --url 指向 vite dev\n\n`))
    return 1
  }
  mkdirSync(opts.out, { recursive: true })

  // 截图拍的是 dist/：先提示旧产物，免得拍出一版过时 UI 还当成「设计现状」。
  if (!opts.url) {
    const staleness = distStaleness(ROOT)
    if (staleness.stale) {
      process.stdout.write(yellow(`\n  ! dist/ 是旧产物：${staleness.newest?.path ?? "src/"} 比 dist/index.html 新\n    先 npm run build 再截图。\n`))
    }
  }

  let mockhub = null
  let chrome = null
  const started = Date.now()

  try {
    let baseUrl = opts.url
    let nodeCount = 16
    if (baseUrl) {
      process.stdout.write(bold(`\nshot · ${baseUrl}`) + "\n")
    } else {
      mockhub = await startMockHub({ args: opts.mockArgs })
      baseUrl = mockhub.url
      nodeCount = mockhub.hub.runtime.nodes.length
      process.stdout.write(bold(`\nshot · ${mockhub.url}`) + dim("（mockhub）\n"))
    }
    try {
      const res = await fetch(`${baseUrl}/api/nodes`)
      if (res.ok) {
        const body = await res.json()
        if (Array.isArray(body.nodes)) nodeCount = body.nodes.length
      }
    } catch {
      /* 用默认节点数 */
    }
    process.stdout.write(dim(`  输出 ${relative(ROOT, opts.out).replaceAll("\\", "/") || "."}/ · 期望图钉 ${nodeCount} 枚\n\n`))

    const opened = await openPage({ url: baseUrl, width: 1440, height: 900, headless: !opts.headed })
    chrome = opened.chrome
    page = opened.page
    // 截图与键盘交互都要求页面在前台（见 smoke.mjs 里同一段注释）。
    try {
      await page.send("Page.bringToFront")
      await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
    } catch {
      /* 老版本 Chrome 没有这个域，退化成原来的行为 */
    }
    process.stdout.write(dim(`  Chrome ${chrome.browser} · CDP :${chrome.port}\n\n`))

    /* ── 0. 先确认 UI 与数据都在 ── */
    await waitVisible(SEL.appRail, opts.timeout, "app-rail")
    await waitReady(nodeCount, opts.timeout)
    process.stdout.write(dim("  数据就绪：图钉齐 + LIVE\n\n"))

    /* ── 1. 桌面夜战 ── */
    await resetVisitor({ skin: "night" })
    await waitReady(nodeCount, opts.timeout)
    await saveShot(join(opts.out, "desktop-night.png"), "1440×900 夜色沙盘")

    /* ── 2. 桌面晨图 ── */
    await resetVisitor({ skin: "paper" })
    await waitReady(nodeCount, opts.timeout)
    await saveShot(join(opts.out, "desktop-paper.png"), "1440×900 晨图")

    // 其余取景回到默认夜战：roster/sitrep/dossier/rollcall 是「同一套版式」的代表图，
    // 默认皮肤是夜战（theme.json default_skin=night）。
    await resetVisitor({ skin: "night" })
    await waitReady(nodeCount, opts.timeout)

    /* ── 3. 花名册 ── */
    await click(SEL.tabRoster)
    await waitVisible(SEL.viewRoster, opts.timeout, "view-roster")
    await saveShot(join(opts.out, "roster.png"), "花名册")

    /* ── 4. 战报 ── */
    await click(SEL.tabSitrep)
    await waitVisible(SEL.viewSitrep, opts.timeout, "view-sitrep")
    await sleep(400) // 汇总图表用当前数据即时绘制，留一帧
    await saveShot(join(opts.out, "sitrep.png"), "战报")

    /* ── 5. 单机档案 ── */
    await click(SEL.tabSitmap)
    await waitVisible(SEL.viewSitmap, opts.timeout, "view-sitmap")
    await page.waitFor(`document.querySelectorAll(${q(SEL.pin)}).length >= ${nodeCount}`, { timeoutMs: opts.timeout, description: "图钉齐" })
    await doubleClick(SEL.pin)
    await waitVisible(SEL.dossier, opts.timeout, "dossier")
    await page.waitFor(`document.querySelectorAll(${q(SEL.dossierChart)}).length >= 3`, { timeoutMs: 20_000, description: "档案图表 ≥3" })
    await saveShot(join(opts.out, "dossier.png"), "单机档案")

    /* ── 6. 点名完成瞬间 ── */
    await page.pressKey("Escape")
    await page.waitFor(`!document.querySelector(${q(SEL.dossier)})`, { timeoutMs: 6000, description: "档案关闭" })
    await click(SEL.rollcallButton)
    await waitVisible(SEL.rollcallResult, 15_000, "rollcall-result")
    await saveShot(join(opts.out, "rollcall.png"), "点名完成瞬间")

    /* ── 7. 手机 390×844 ── */
    await page.setViewport(390, 844, { mobile: true, touch: true })
    await page.reload({ timeoutMs: opts.timeout })
    await waitVisible(SEL.appRail, opts.timeout, "app-rail")
    await waitReady(nodeCount, opts.timeout)
    // 手机端底部导航是另一套 testid（nav-*），桌面 tab-* 可能被 CSS 隐藏；
    // 用键盘 1 切回沙盘最稳（键盘是 DESIGN 里的契约），也避免依赖手机导航结构。
    if (await page.evaluate(`Boolean(document.querySelector(${q(SEL.rollcallResult)}))`)) {
      await page.pressKey("Escape")
      await sleep(250)
    }
    if (!(await page.evaluate(visibleExpr(SEL.viewSitmap)))) {
      await page.evaluate("document.activeElement && document.activeElement.blur ? document.activeElement.blur() : null")
      await page.typeText("1")
      await sleep(250)
    }
    await waitVisible(SEL.viewSitmap, opts.timeout, "view-sitmap")
    await saveShot(join(opts.out, "mobile.png"), "390×844 手机")

    /* ── 8. --preview 根目录 1600×900 ── */
    if (opts.preview) {
      await page.setViewport(1600, 900)
      await resetVisitor({ skin: "night" })
      await waitReady(nodeCount, opts.timeout)
      const file = opts.previewOut
      mkdirSync(dirname(file), { recursive: true })
      const png = { bytes: 0 }
      await waitFonts()
      await sleep(300)
      const buffer = await page.screenshot()
      writeFileSync(file, buffer)
      png.bytes = buffer.length
      written.push({ file, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length, note: "1600×900 首屏（打包用）" })
      process.stdout.write(
        `  ${green("✓")} ${relative(ROOT, file).replaceAll("\\", "/")}  ${buffer.readUInt32BE(16)}x${buffer.readUInt32BE(20)}  ${(buffer.length / 1024).toFixed(0)}KB\n`,
      )
    }

    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    process.stdout.write("\n" + green(bold(`shot: ${written.length} 张图`)) + dim(` · ${seconds}s · ${relative(ROOT, opts.out).replaceAll("\\", "/") || "."}/`) + "\n\n")
    return 0
  } catch (error) {
    process.stdout.write("\n" + red(bold("shot: 失败")) + " " + (error instanceof Error ? error.message : String(error)) + "\n")
    if (page) {
      try {
        mkdirSync(opts.out, { recursive: true })
        const failFile = join(opts.out, "_shot-fail.png")
        writeFileSync(failFile, await page.screenshot())
        process.stdout.write(dim(`失败截图：${failFile}\n`))
        const text = await page.evaluate("(document.body?.innerText || document.body?.textContent || '').slice(0, 20000)")
        writeFileSync(join(opts.out, "_shot-page.txt"), text)
        process.stdout.write(dim("--- 页面末尾 10 行 ---\n"))
        process.stdout.write(
          String(text)
            .split(/\r?\n/u)
            .filter((line) => line.trim() !== "")
            .slice(-10)
            .map((line) => dim(`| ${line}`))
            .join("\n") + "\n",
        )
      } catch {
        /* 诊断失败就算了 */
      }
    }
    return 1
  } finally {
    if (opts.keep) {
      process.stdout.write(dim("\n--keep：浏览器保持打开，Ctrl+C 结束\n"))
      await new Promise(() => undefined)
    }
    page?.close()
    await chrome?.close()
    await mockhub?.close()
  }
}

const exitCode = await main()
process.exit(exitCode)
