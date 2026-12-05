#!/usr/bin/env node
/**
 * 端到端冒烟：mockhub + headless Chrome（CDP）把 DESIGN §0 的体验脚本走一遍。
 *
 * 断言覆盖（选择器契约见 scripts/lib/selectors.mjs）：
 *   - 首屏无 console error / pageerror；document.title 含站名；app-rail / site-name 渲染
 *   - 默认视图：图钉数 === /api/nodes 的实际节点数（不写死 16）；链路灯显示 LIVE
 *   - 四个 tab 都能切到对应视图；键盘 1/2/3/4 同样生效
 *   - 点图钉 → 态势简报；双击 → 单机档案（含 ≥3 张图）；Esc 关闭
 *   - 点名 → 15s 内出结果印章
 *   - 桩 hub 控制端点：关 WS → 链路灯 POLL/STALE；/__close → 刷新出「作战室已关闭」
 *   - 390×844：scrollWidth ≤ clientWidth + 2（无横向溢出）
 *   - 两套皮肤各截一张到系统临时目录（排查用），失败截图落 shots/_smoke-*.png
 *
 * 依赖：先 npm run build（dist/）；联调阶段可用 --url 指 vite dev（但控制端点只有
 * 自起 mockhub 时可用，此时相关两项记 SKIP 而不是 FAIL）。
 *
 * 用法：
 *   node scripts/smoke.mjs
 *   node scripts/smoke.mjs --url=http://127.0.0.1:5183
 *   node scripts/smoke.mjs --keep --headed          看得见窗口，失败时保留现场
 *   node scripts/smoke.mjs --mock-args="--nodes=16 --live"
 *
 * 退出码：全过 0；有 FAIL / dist 缺失 1。
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openPage, ROOT, sleep } from "./lib/cdp.mjs"
import { startMockHub } from "./lib/mockhub.mjs"
import { distStaleness } from "./lib/build-info.mjs"
import { SEL, TID, VIEWS, textExpr, visibleExpr } from "./lib/selectors.mjs"

/* ────────────────────────────── 参数 ────────────────────────────── */

function parseArgs(argv) {
  const opts = {
    url: null,
    keep: false,
    headed: false,
    verbose: false,
    mockArgs: [],
    bootTimeout: 30_000,
    stepTimeout: 15_000,
  }
  for (const arg of argv) {
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    switch (flag) {
      case "--url":
        opts.url = inline
        break
      case "--keep":
        opts.keep = true
        break
      case "--headed":
        opts.headed = true
        break
      case "--verbose":
        opts.verbose = true
        break
      case "--mock-args":
        opts.mockArgs = (inline ?? "").split(/\s+/u).filter(Boolean)
        break
      case "--boot-timeout":
        opts.bootTimeout = Number(inline) || opts.bootTimeout
        break
      case "--timeout":
        opts.stepTimeout = Number(inline) || opts.stepTimeout
        break
      case "-h":
      case "--help":
        process.stdout.write("用法：node scripts/smoke.mjs [--url=http://…] [--keep] [--headed] [--mock-args=\"…\"] [--verbose]\n")
        process.exit(0)
        break
      default:
        if (flag.startsWith("-")) {
          process.stderr.write(`smoke: 未知参数 ${arg}\n`)
          process.exit(2)
        }
    }
  }
  return opts
}

const opts = parseArgs(process.argv.slice(2))

/* ────────────────────────────── 颜色 / 结果 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const yellow = paint(33)
const dim = paint(2)
const bold = paint(1)

const checks = []

function record(name, status, detail = "") {
  checks.push({ name, status, detail })
  const mark = status === "pass" ? green("✓") : status === "fail" ? red("✗") : yellow("-")
  process.stdout.write(`  ${mark} ${name}${detail ? dim(`  ${detail}`) : ""}\n`)
}

/** 跑一个断言；抛错 = FAIL（detail 是错误信息）。返回 true/false。 */
async function check(name, fn) {
  try {
    const detail = await fn()
    record(name, "pass", typeof detail === "string" ? detail : "")
    return true
  } catch (error) {
    record(name, "fail", error instanceof Error ? error.message : String(error))
    return false
  }
}

function skip(name, why) {
  record(name, "skip", why)
}

/* ────────────────────────────── 页面小工具 ────────────────────────────── */

const shotsDir = join(ROOT, "shots")
let page = null
let failedShots = 0

/** 生成页面里的元素查找表达式。 */
const q = (selector) => JSON.stringify(selector)

async function count(selector) {
  return page.evaluate(`document.querySelectorAll(${q(selector)}).length`)
}

async function textOf(selector) {
  return page.evaluate(textExpr(selector))
}

async function visible(selector) {
  return page.evaluate(visibleExpr(selector))
}

/** 元素中心坐标；不存在返回 null。 */
async function centerOf(pageRef, selector) {
  return pageRef.evaluate(`(() => {
    const el = document.querySelector(${q(selector)})
    if (!el) return null
    el.scrollIntoView({ block: "center", inline: "center" })
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })()`)
}

/** 真鼠标点一下（CDP Input 域，和真人同路径）。 */
async function click(pageRef, selector) {
  const box = await centerOf(pageRef, selector)
  if (!box) throw new Error(`找不到可点击元素：${selector}`)
  await pageRef.click(box.x, box.y)
  await sleep(120)
}

/** 双击：按 clickCount 1 → 2 的顺序派发两轮按下/抬起（浏览器据此合成 dblclick）。 */
async function doubleClick(pageRef, selector) {
  const box = await centerOf(pageRef, selector)
  if (!box) throw new Error(`找不到可双击元素：${selector}`)
  const base = { x: box.x, y: box.y, button: "left" }
  await pageRef.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, clickCount: 1 })
  await pageRef.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, clickCount: 1 })
  await sleep(40)
  await pageRef.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, clickCount: 2 })
  await pageRef.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, clickCount: 2 })
  await sleep(150)
}

/** 键盘：用 text 事件走 keydown，React 的 event.key 能拿到 "r"/"2"/"/"。 */
async function pressChar(pageRef, char) {
  await pageRef.evaluate("document.activeElement && document.activeElement.blur ? document.activeElement.blur() : null")
  await pageRef.typeText(char)
  await sleep(80)
}

/** 失败截图：shots/_smoke-<slug>.png（最多 6 张，避免刷屏）。 */
async function failShot(label) {
  if (!page || failedShots >= 6) return
  try {
    if (!existsSync(shotsDir)) mkdirSync(shotsDir, { recursive: true })
    const slug = String(label).replace(/[^\w\u4e00-\u9fa5-]+/gu, "_").slice(0, 40) || "fail"
    const file = join(shotsDir, `_smoke-${slug}.png`)
    writeFileSync(file, await page.screenshot())
    failedShots += 1
    process.stdout.write(dim(`      截图：${file}\n`))
  } catch {
    /* 截图失败不影响断言 */
  }
}

/** 截一张图到指定路径；返回 PNG 尺寸。 */
async function saveShot(file) {
  const png = await page.screenshot()
  writeFileSync(file, png)
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length }
}

/** 等页面数据就绪：图钉数 === 节点数 且 链路灯 LIVE。 */
async function waitReady(nodeCount, timeoutMs) {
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

/** 等待元素出现（存在且可见）。 */
function waitVisible(selector, timeoutMs, description = selector) {
  return page.waitFor(visibleExpr(selector), { timeoutMs, description: `可见 ${description}` })
}

/** 等待元素消失。 */
function waitGone(selector, timeoutMs, description = selector) {
  return page.waitFor(`!document.querySelector(${q(selector)})`, { timeoutMs, description: `消失 ${description}` })
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

async function main() {
  const distIndex = join(ROOT, "dist", "index.html")
  if (!opts.url && !existsSync(distIndex)) {
    process.stderr.write(red(`\nsmoke: dist/ 还没构建（缺 ${distIndex}）\n先跑：npm run build\n只验接口可以先跑：npm run mock\n\n`))
    return 1
  }

  let mockhub = null
  let chrome = null
  const started = Date.now()

  // 跑的是 dist/，改的是 src/：忘了 build 时先提示，否则失败全是假线索。
  if (!opts.url) {
    const staleness = distStaleness(ROOT)
    if (staleness.stale) {
      process.stdout.write(yellow(`\n  ! dist/ 是旧产物：${staleness.newest?.path ?? "src/"} 比 dist/index.html 新\n    先 npm run build 再跑 smoke，否则断言的是上一版站点。\n`))
    }
  }

  try {
    let baseUrl = opts.url
    let hubUrl = null
    let nodeCount = 16
    if (baseUrl) {
      process.stdout.write(bold(`\nsmoke · ${baseUrl}`) + dim("（外部站点；控制端点相关两项会 SKIP）\n"))
    } else {
      mockhub = await startMockHub({ args: opts.mockArgs })
      baseUrl = mockhub.url
      hubUrl = mockhub.url
      nodeCount = mockhub.hub.runtime.nodes.length
      process.stdout.write(bold(`\nsmoke · ${mockhub.url}`) + dim(`（mockhub，${nodeCount} 台）\n`))
    }

    // 从接口读站名与节点数：断言不写死 mock 数据，换成 --nodes=8 也成立。
    let siteName = "远东指挥所"
    /** id → 节点名：点图钉后核对 unit-brief 是否真的切到该阵地。 */
    const nodeNames = new Map()
    try {
      const meRes = await fetch(`${baseUrl}/api/me`)
      if (meRes.ok) {
        const me = await meRes.json()
        if (typeof me.site_name === "string" && me.site_name) siteName = me.site_name
      }
      const nodesRes = await fetch(`${baseUrl}/api/nodes`)
      if (nodesRes.ok) {
        const nodes = await nodesRes.json()
        if (Array.isArray(nodes.nodes)) {
          nodeCount = nodes.nodes.length
          for (const node of nodes.nodes) nodeNames.set(Number(node.id), String(node.name))
        }
      }
    } catch (error) {
      process.stdout.write(yellow(`  ! 接口预取失败（${error instanceof Error ? error.message : error}），用默认站名/节点数\n`))
    }
    process.stdout.write(dim(`  站名「${siteName}」 · 期望图钉 ${nodeCount} 枚\n\n`))

    const opened = await openPage({ url: baseUrl, width: 1440, height: 900, headless: !opts.headed })
    chrome = opened.chrome
    page = opened.page
    /**
     * 焦点仿真：`Input.dispatchKeyEvent` 发的是**真实**按键，只有在页面/窗口有焦点时才会
     * 被派发到 document。headless Chrome 在 CI runner（Xvfb / 非活动标签）上不保证有焦点，
     * 于是「按 R 点名」「Esc 收起」这类断言会偶发超时 —— 同一个 commit 本地过、CI 挂。
     *
     * 两件事都要做：把目标页提到前台，再打开焦点仿真（后者让 document.hasFocus() 恒为 true）。
     * 失败不致命（老版本 Chrome 没有这个域），只是退化成原来的「碰运气」。
     */
    try {
      await page.send("Page.bringToFront")
      await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
    } catch {
      process.stdout.write(yellow("  ! 焦点仿真不可用（老版本 Chrome），键盘类断言可能偶发失败\n"))
    }
    process.stdout.write(dim(`  Chrome ${chrome.browser} · CDP :${chrome.port}\n\n`))

    /* ── 1. 首屏骨架 ── */
    let railReady = false
    railReady = await check("首屏：app-rail 渲染", async () => {
      await waitVisible(SEL.appRail, opts.bootTimeout, "app-rail")
      return "出现"
    })
    if (!railReady) {
      await failShot("boot")
      process.stdout.write(yellow("\n  ! UI 还没按选择器契约实现（app-rail 未出现）；后续断言快速记 FAIL，不空等。\n\n"))
    }
    const contractGuard = () => {
      if (!railReady) throw new Error(`app-rail 未出现：UI 尚未实现 data-testid="${TID.appRail}"`)
    }

    await check("document.title 含站名", async () => {
      contractGuard()
      await page.waitFor(`document.title.includes(${JSON.stringify(siteName)})`, { timeoutMs: 8000, description: `标题含「${siteName}」` })
      return await page.evaluate("document.title")
    })

    await check(`${TID.siteName} 文本非空`, async () => {
      contractGuard()
      await waitVisible(SEL.siteName, opts.stepTimeout, TID.siteName)
      const text = (await textOf(SEL.siteName)).trim()
      if (!text) throw new Error(`${TID.siteName} 是空文本`)
      return text.slice(0, 40)
    })

    /* ── 2. 默认视图：图钉数 = 节点数，链路 LIVE ── */
    await check(`默认沙盘：图钉数 = ${nodeCount}`, async () => {
      contractGuard()
      await page.waitFor(`document.querySelectorAll(${q(SEL.pin)}).length === ${nodeCount}`, {
        timeoutMs: opts.stepTimeout,
        description: `${nodeCount} 枚图钉`,
      })
      return `${nodeCount} 枚`
    })

    await check(`链路灯含 LIVE`, async () => {
      contractGuard()
      await waitVisible(SEL.channel, opts.stepTimeout, TID.channel)
      // 不能读一眼就算：首帧 WS 建链/解压有几百 ms，早读到的是 CONNECTING/POLL。
      await page.waitFor(
        `(() => {
          const el = document.querySelector(${q(SEL.channel)})
          const text = el ? (el.innerText || el.textContent || "") : ""
          return /LIVE/u.test(text)
        })()`,
        { timeoutMs: 10_000, description: "链路灯进入 LIVE" },
      )
      const text = (await textOf(SEL.channel)).trim()
      if (!/LIVE/u.test(text)) throw new Error(`链路灯文本="${text}"，不含 LIVE`)
      return text.slice(0, 30)
    })

    await check("默认视图 = 沙盘 view-sitmap", async () => {
      contractGuard()
      await waitVisible(SEL.viewSitmap, opts.stepTimeout, "view-sitmap")
      return "可见"
    })

    /* ── 3. 四个 tab ── */
    for (const view of VIEWS) {
      await check(`tab ${view.id.toUpperCase()} → ${view.id} 视图`, async () => {
        contractGuard()
        await click(page, view.tab)
        await waitVisible(view.view, opts.stepTimeout, `view-${view.id}`)
        return "切换成功"
      })
    }

    /* ── 4. 图钉 → 简报 / 双击 → 档案 ── */
    await check("点第一枚图钉 → 态势简报 unit-brief", async () => {
      contractGuard()
      await click(page, SEL.tabSitmap)
      await waitVisible(SEL.viewSitmap, opts.stepTimeout, "view-sitmap")
      await page.waitFor(`document.querySelectorAll(${q(SEL.pin)}).length > 0`, { timeoutMs: opts.stepTimeout, description: "图钉出现" })
      // 先记下第一枚图钉对应的阵地：只断言「unit-brief 出现」会被默认摘要骗过，
      // 必须确认这张卡真的切到了被点中的阵地（data-selected + 呼号）。
      const pinInfo = await page.evaluate(`(() => {
        const el = document.querySelector(${q(SEL.pin)})
        if (!el) return null
        return { id: el.getAttribute("data-node-id"), status: el.getAttribute("data-status") }
      })()`)
      if (!pinInfo || !pinInfo.id) throw new Error("图钉上没有 data-node-id（选择器契约）")
      await click(page, SEL.pin)
      await page.waitFor(
        `(() => {
          const el = document.querySelector(${q(SEL.pin)} + '[data-selected="true"]')
          return el !== null && el.getAttribute("data-node-id") === ${q(String(pinInfo.id))}
        })()`,
        { timeoutMs: 8000, description: `图钉 ${pinInfo.id} 进入 data-selected 状态` },
      )
      await waitVisible(SEL.unitBrief, opts.stepTimeout, TID.unitBrief)
      const text = (await textOf(SEL.unitBrief)).trim()
      if (!text) throw new Error("unit-brief 是空文本")
      const selectedName = nodeNames.get(Number(pinInfo.id))
      if (selectedName && !text.includes(selectedName)) {
        throw new Error(`unit-brief 没切到被选中的阵地「${selectedName}」：${text.replace(/\s+/gu, " ").slice(0, 50)}`)
      }
      return text.replace(/\s+/gu, " ").slice(0, 60)
    })

    await check("双击图钉 → 单机档案 dossier", async () => {
      contractGuard()
      await doubleClick(page, SEL.pin)
      await waitVisible(SEL.dossier, opts.stepTimeout, TID.dossier)
      return "档案打开"
    })

    await check("档案内图表 dossier-chart ≥ 3", async () => {
      contractGuard()
      await page.waitFor(`document.querySelectorAll(${q(SEL.dossierChart)}).length >= 3`, {
        timeoutMs: 20_000,
        description: "档案里至少 3 张图",
      })
      return `${await count(SEL.dossierChart)} 张`
    })

    await check("Esc 关闭档案", async () => {
      contractGuard()
      await page.pressKey("Escape")
      await waitGone(SEL.dossier, 5000, "dossier")
      return "已关闭"
    })

    /* ── 5. 点名 ── */
    await check("点名 → 15s 内出结果 rollcall-result", async () => {
      contractGuard()
      // 点名按钮在沙盘命令条上；若当前不在沙盘先切回。
      if (!(await visible(SEL.viewSitmap))) {
        await click(page, SEL.tabSitmap)
        await waitVisible(SEL.viewSitmap, opts.stepTimeout, "view-sitmap")
      }
      await click(page, SEL.rollcallButton)
      await waitVisible(SEL.rollcallResult, 15_000, TID.rollcallResult)
      const text = (await textOf(SEL.rollcallResult)).trim()
      if (!text) throw new Error("rollcall-result 是空文本")
      return text.replace(/\s+/gu, " ").slice(0, 60)
    })

    /* ── 6. 键盘 1/2/3/4 + R + Esc ── */
    for (const view of VIEWS) {
      await check(`键盘 ${view.key} → ${view.id} 视图`, async () => {
        contractGuard()
        await pressChar(page, view.key)
        await waitVisible(view.view, opts.stepTimeout, `view-${view.id}`)
        return "切换成功"
      })
    }

    await check("键盘 R → 点名结果出现", async () => {
      contractGuard()
      await pressChar(page, "1")
      await waitVisible(SEL.viewSitmap, opts.stepTimeout, "view-sitmap")
      await pressChar(page, "r")
      await waitVisible(SEL.rollcallResult, 15_000, TID.rollcallResult)
      return "点名完成"
    })

    await check("Esc 收起点名结果", async () => {
      contractGuard()
      await page.pressKey("Escape")
      await waitGone(SEL.rollcallResult, 6000, "rollcall-result")
      return "已收起"
    })

    /* ── 7. 无 console error / pageerror（故障注入之前检查）── */
    await check("首屏流程无 console error / pageerror", async () => {
      await sleep(400)
      const errors = page.errorSummary()
      if (errors !== null) throw new Error(errors)
      return "干净"
    })

    /* ── 8. 两套皮肤截图（/tmp 供排查）── */
    const skinDir = tmpdir()
    for (const skin of ["night", "paper"]) {
      await check(`皮肤 ${skin}：切换并截图`, async () => {
        contractGuard()
        // 两个键都写：commander.skin 是「上次解析后的实际皮肤」，首帧脚本只读它；
        // commander.pref.skin 是访客偏好，React 侧解析皮肤时的权威来源（站点默认值不该覆盖它）。
        await page.evaluate(
          `(() => {
            localStorage.setItem("commander.skin", ${JSON.stringify(skin)})
            localStorage.setItem("commander.pref.skin", ${JSON.stringify(skin)})
          })()`,
        )
        await page.reload({ timeoutMs: opts.bootTimeout })
        await page.waitFor(`document.documentElement.dataset.skin === ${JSON.stringify(skin)}`, {
          timeoutMs: opts.stepTimeout,
          description: `html[data-skin=${skin}]`,
        })
        await waitReady(nodeCount, opts.stepTimeout)
        const file = join(skinDir, `commander-smoke-${skin}.png`)
        const meta = await saveShot(file)
        return `${file}（${meta.width}x${meta.height}）`
      })
    }

    /* ── 9. 手机 390×844：无横向溢出 ── */
    await check("390×844 无横向溢出", async () => {
      contractGuard()
      await page.setViewport(390, 844, { mobile: true, touch: true })
      await page.reload({ timeoutMs: opts.bootTimeout })
      await waitVisible(SEL.appRail, opts.stepTimeout, "app-rail")
      // 连续采样 2.5s：滚动条/图表/表格的渐入可能晚一帧才把布局撑开。
      const samples = []
      for (let i = 0; i < 10; i++) {
        samples.push(
          await page.evaluate(`(() => {
            const el = document.scrollingElement || document.documentElement
            return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
          })()`),
        )
        await sleep(250)
      }
      const worst = samples.reduce((acc, item) => Math.max(acc, item.scrollWidth - item.clientWidth), 0)
      if (worst > 2) {
        const bad = samples.filter((item) => item.scrollWidth - item.clientWidth > 2).length
        throw new Error(`横向溢出 ${worst}px（${bad}/10 次采样超限）`)
      }
      const file = join(shotsDir, "_smoke-mobile.png")
      if (!existsSync(shotsDir)) mkdirSync(shotsDir, { recursive: true })
      await saveShot(file)
      return `无溢出（${file}）`
    })

    /* ── 10. 控制端点：关 WS → POLL/STALE ── */
    /* ── 9b. 站点设置：默认视图必须真的生效（异步拉取后才决定，容易被钉死在 DEFAULTS）── */
    if (hubUrl) {
      const res = await fetch(`${hubUrl}/__settings?default_view=sitrep`)
      if (!res.ok) {
        skip("站点默认视图生效（default_view=sitrep）", "__settings 控制端点不可用")
      } else {
        await check("站点默认视图生效（default_view=sitrep）", async () => {
          // 设置是异步拉的：必须重新开一页，才能验证「首帧落点」而不是访客已选的视图
          await page.navigate(`${baseUrl}/?smoke=default-view`, { timeoutMs: opts.stepTimeout })
          await page.waitFor(visibleExpr(SEL.viewSitrep), { timeoutMs: opts.bootTimeout, description: "默认落在战报" })
          const text = (await page.evaluate(textExpr(SEL.viewSitrep))).trim()
          if (!text) throw new Error("view-sitrep 是空文本")
          return "落在 SITREP"
        })
        await fetch(`${hubUrl}/__settings?default_view=sitmap`)
      }
    } else {
      skip("站点默认视图生效（default_view=sitrep）", "--url 模式：没有控制端点")
    }

    if (hubUrl) {
      await check("桩 hub 关 WS → 链路灯 POLL/STALE/LOST", async () => {
        contractGuard()
        await page.setViewport(1440, 900)
        await page.reload({ timeoutMs: opts.bootTimeout })
        await waitVisible(SEL.channel, opts.stepTimeout, TID.channel)
        const res = await fetch(`${hubUrl}/__ws?mode=off`)
        if (!res.ok) throw new Error(`__ws?mode=off 返回 ${res.status}`)
        await page.waitFor(
          `(() => {
            const el = document.querySelector(${q(SEL.channel)})
            const text = el ? (el.innerText || el.textContent || "") : ""
            return /POLL|STALE|LOST/u.test(text)
          })()`,
          { timeoutMs: 25_000, description: "链路状态退化为 POLL/STALE/LOST" },
        )
        return (await textOf(SEL.channel)).trim().slice(0, 30)
      })

      await check("桩 hub /__close 后刷新 → 关闭文书 closed-notice", async () => {
        contractGuard()
        const res = await fetch(`${hubUrl}/__close`)
        if (!res.ok) throw new Error(`__close 返回 ${res.status}`)
        await page.reload({ timeoutMs: opts.bootTimeout })
        await waitVisible(SEL.closedNotice, 20_000, TID.closedNotice)
        const text = (await textOf(SEL.closedNotice)).trim()
        if (!text) throw new Error("closed-notice 是空文本")
        return text.replace(/\s+/gu, " ").slice(0, 50)
      })

      await check("故障注入期间无 pageerror/console error", async () => {
        const errors = page.events.exceptions.length + page.events.consoleErrors.length
        if (errors > 0) {
          throw new Error(
            `pageerror ${page.events.exceptions.length} 个 / console.error ${page.events.consoleErrors.length} 个：` +
              [...page.events.exceptions, ...page.events.consoleErrors].slice(0, 3).join(" | "),
          )
        }
        return "干净（401/WS 断开不算 error）"
      })
    } else {
      skip("桩 hub 关 WS → 链路灯 POLL/STALE/LOST", "--url 模式：没有控制端点")
      skip("桩 hub /__close 后刷新 → 关闭文书 closed-notice", "--url 模式：没有控制端点")
    }

    /* ── 汇总 ── */
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    const failed = checks.filter((item) => item.status === "fail")
    const skipped = checks.filter((item) => item.status === "skip")
    process.stdout.write("\n")
    if (failed.length === 0) {
      process.stdout.write(green(bold(`smoke: ${checks.length - skipped.length} 项全过`)) + (skipped.length ? yellow(` · ${skipped.length} 项跳过`) : "") + dim(` · ${seconds}s`) + "\n\n")
      if (skipped.length > 0) for (const item of skipped) process.stdout.write(yellow(`  - ${item.name}（${item.detail}）\n`))
      return 0
    }
    process.stdout.write(red(bold(`smoke: ${failed.length}/${checks.length} 项失败`)) + (skipped.length ? yellow(` · ${skipped.length} 跳过`) : "") + dim(` · ${seconds}s`) + "\n")
    for (const item of failed) process.stdout.write(red(`  ✗ ${item.name}`) + (item.detail ? dim(` — ${item.detail}`) : "") + "\n")
    await dumpDiagnostics()
    return 1
  } catch (error) {
    process.stdout.write("\n" + red(bold("smoke: 执行中断")) + " " + (error instanceof Error ? error.message : String(error)) + "\n")
    await dumpDiagnostics()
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

/* ────────────────────────────── 诊断 ────────────────────────────── */

async function dumpDiagnostics() {
  if (!page) return
  try {
    if (!existsSync(shotsDir)) mkdirSync(shotsDir, { recursive: true })
    const shot = join(shotsDir, "_smoke-fail.png")
    writeFileSync(shot, await page.screenshot())
    const text = await page.evaluate("(document.body?.innerText || document.body?.textContent || '').slice(0, 20000)")
    const dump = join(shotsDir, "_smoke-page.txt")
    writeFileSync(dump, text)
    process.stdout.write(dim(`\n失败截图：${shot}\n页面文本：${dump}\n`))
    process.stdout.write(dim("\n--- 页面末尾 12 行 ---\n"))
    process.stdout.write(
      String(text)
        .split(/\r?\n/u)
        .filter((line) => line.trim() !== "")
        .slice(-12)
        .map((line) => dim(`| ${line}`))
        .join("\n") + "\n",
    )
    const errors = page.errorSummary()
    if (errors !== null) process.stdout.write(red("\n浏览器错误：\n") + dim(errors) + "\n")
  } catch {
    /* 诊断本身失败就算了 */
  }
}

const exitCode = await main()
process.exit(exitCode)
