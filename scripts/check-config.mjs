#!/usr/bin/env node
/**
 * 配置一致性门禁（DESIGN §7）。
 *
 * 主题的「设置」在五个地方各存一份，任何一处漂移都会变成「后台开了、页面没变，两边都不报错」：
 *   1. theme.json            站长在 hub 后台看到的表（name/short/version/url/config 定义与默认值）
 *   2. src/lib/settings.ts   运行时兜底 DEFAULTS + normalizeConfig（snake_case → camelCase）
 *   3. src/lib/version.ts    THEME_VERSION / THEME_SHORT / THEME_URL
 *   4. package.json          版本、仓库名、脚本
 *   5. index.html            首帧内联脚本（皮肤/标题缓存必须先于网络生效，防闪白）
 *
 * 另外核对：六个设置项的键/类型/默认值、title 分节不相邻、图标四件套 + 三档 PNG、
 * 随包字体 5 个 woff2、地图数据文件、localStorage 收口、无 innerHTML、文档与 workflow。
 *
 * 用法：
 *   node scripts/check-config.mjs            常规门禁（preview.png 缺失只提示）
 *   node scripts/check-config.mjs --package  打包前门禁（preview.png 缺失 = FAIL）
 *   node scripts/check-config.mjs --verbose  打印解析到的原始值
 *
 * 退出码：有 FAIL → 1（WARN 不拦）。README / preview.png 未产出时明确 FAIL，
 * 因为它们是发布物的一部分，不能悄悄放过。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const VERBOSE = process.argv.includes("--verbose")
const PACKAGE_MODE = process.argv.includes("--package")

/* ────────────────────────────── 结果收集 ────────────────────────────── */

const useColor = (process.stdout.isTTY || process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") && !process.env.NO_COLOR
const paint = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s)
const green = paint(32)
const red = paint(31)
const yellow = paint(33)
const dim = paint(2)
const bold = paint(1)

const results = []
let group = ""

function section(title) {
  group = title
  results.push({ group: title, section: true })
}
function pass(name, detail = "") {
  results.push({ group, name, ok: true, level: "pass", detail })
}
function fail(name, detail = "") {
  results.push({ group, name, ok: false, level: "fail", detail })
}
function warn(name, detail = "") {
  results.push({ group, name, ok: true, level: "warn", detail })
}

/* ────────────────────────────── 读文件 ────────────────────────────── */

const abs = (rel) => join(ROOT, rel)
const readText = (rel) => readFileSync(abs(rel), "utf8")
const exists = (rel) => existsSync(abs(rel))

/** 读 JSON，失败给人话。 */
function readJson(rel) {
  try {
    return { ok: true, value: JSON.parse(readText(rel)) }
  } catch (error) {
    return { ok: false, error: `${rel}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "node_modules" || entry.name === ".git") continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

/* ────────────────────────────── 形状常量 ────────────────────────────── */

/** theme.json 的 6 个非 title 设置项 → settings.ts 的 camelCase 键。 */
const SETTINGS_MAP = [
  { key: "default_view", field: "defaultView", type: "select" },
  { key: "hub_node", field: "hubNode", type: "text" },
  { key: "default_skin", field: "defaultSkin", type: "select" },
  { key: "motion", field: "motion", type: "select" },
  { key: "ping_lines", field: "pingLines", type: "text" },
  { key: "privacy_mode", field: "privacy", type: "boolean" },
]
const LEGAL_TYPES = new Set(["select", "text", "boolean", "textarea", "number"])

/** 图标清单（DESIGN §7 的「四件套」+ 三档 PNG；check-config 逐件核对尺寸）。 */
const ICON_FILES = [
  { rel: "public/favicon.svg", kind: "svg" },
  { rel: "public/favicon-16.png", kind: "png", size: 16 },
  { rel: "public/favicon-32.png", kind: "png", size: 32 },
  { rel: "public/favicon-48.png", kind: "png", size: 48 },
  { rel: "public/favicon.ico", kind: "ico" },
  { rel: "public/apple-touch-icon.png", kind: "png", size: 180 },
  { rel: "public/apple-touch-icon-precomposed.png", kind: "png", size: 180 },
]

/** 随包字体（5 个 woff2；顺序无关，只核对存在与引用）。 */
const FONT_FILES = [
  "barlow-condensed-latin-500-normal.woff2",
  "barlow-condensed-latin-600-normal.woff2",
  "barlow-condensed-latin-700-normal.woff2",
  "space-mono-latin-400-normal.woff2",
  "space-mono-latin-700-normal.woff2",
]

/** DESIGN §7 要求存在的 npm scripts。 */
const REQUIRED_SCRIPTS = ["dev", "build", "lint", "test", "check", "contrast", "budget", "smoke", "shot", "package", "verify", "mock", "icons"]

/* ────────────────────────────── 图片解析 ────────────────────────────── */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** 读 PNG 的 IHDR 宽高；不是 PNG 返回 null。 */
function pngSize(rel) {
  const buf = readFileSync(abs(rel))
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG) || buf.toString("ascii", 12, 16) !== "IHDR") return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** 读 ICO 里登记的尺寸。 */
function icoSizes(rel) {
  const buf = readFileSync(abs(rel))
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null
  const count = buf.readUInt16LE(4)
  const sizes = []
  for (let i = 0; i < count; i++) {
    const offset = 6 + i * 16
    if (offset + 16 > buf.length) break
    sizes.push(buf[offset] === 0 ? 256 : buf[offset])
  }
  return sizes
}

/** 只取没有 src 的内联 <script>。 */
function inlineScripts(html) {
  const out = []
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)) {
    if (/\bsrc\s*=/iu.test(match[1])) continue
    out.push({ attrs: match[1], code: match[2] })
  }
  return out
}

/* ────────────────────────────── 1. theme.json ────────────────────────────── */

section("theme.json")
let theme = null
if (!exists("theme.json")) {
  fail("存在", "theme.json 还不存在（lead 负责，DESIGN §5.2）")
} else {
  const parsed = readJson("theme.json")
  if (!parsed.ok) {
    fail("是合法 JSON", parsed.error)
  } else {
    theme = parsed.value
    pass("是合法 JSON")
    for (const field of ["name", "short", "description", "version", "url", "author"]) {
      const value = theme[field]
      if (typeof value !== "string" || value.trim() === "") fail(`必填字段 ${field}`, `缺 ${field} 或不是非空字符串`)
      else pass(`必填字段 ${field}`, String(value).slice(0, 80))
    }
    if (theme.short !== undefined && theme.short !== "commander") {
      fail(`short = "${theme.short}"`, '必须是 "commander"（= 仓库名后缀 / 主题设置接口路径 / 存储键前缀）')
    } else if (theme.short === "commander") {
      pass('short = "commander"')
    }
    if (typeof theme.url === "string") {
      const match = /^https:\/\/github\.com\/[^/]+\/([^/#?]+)\/?$/u.exec(theme.url)
      if (!match) {
        fail("url 形如仓库地址", `当前 "${theme.url}"：必须是 https://github.com/<owner>/<repo>（hub 主题页链接）`)
      } else {
        pass("url 形如仓库地址", theme.url)
        globalThis.__repoName = match[1]
      }
    }
  }
}

/* ────────────────────────────── 2. 版本三处一致 ────────────────────────────── */

section("版本三处一致（theme.json / package.json / version.ts）")
let versionTs = null
if (!exists("src/lib/version.ts")) {
  fail("src/lib/version.ts 存在", "版本常量文件还没产出（lead 负责，DESIGN §6 文件所有权）")
} else {
  const src = readText("src/lib/version.ts")
  versionTs = {
    version: /export\s+const\s+THEME_VERSION\s*=\s*["']([^"']+)["']/u.exec(src)?.[1] ?? null,
    short: /export\s+const\s+THEME_SHORT\s*=\s*["']([^"']+)["']/u.exec(src)?.[1] ?? null,
    url: /export\s+const\s+THEME_URL\s*=\s*["']([^"']+)["']/u.exec(src)?.[1] ?? null,
  }
  if (!versionTs.version) fail("THEME_VERSION", "src/lib/version.ts 里缺 export const THEME_VERSION")
  else pass(`THEME_VERSION = "${versionTs.version}"`)
  if (versionTs.short !== null && versionTs.short !== "commander") fail(`THEME_SHORT = "${versionTs.short}"`, '必须是 "commander"')
  else if (versionTs.short === "commander") pass('THEME_SHORT = "commander"')
}

const pkgJson = exists("package.json") ? readJson("package.json") : { ok: false, error: "package.json 不存在" }
let pkg = null
if (!pkgJson.ok) {
  fail("package.json 可读", pkgJson.error)
} else {
  pkg = pkgJson.value
  if (pkg.type !== "module") fail("package.json type", `当前 ${JSON.stringify(pkg.type)}，Vite 项目应为 "module"`)
  else pass('package.json type = "module"')
  const repoName = globalThis.__repoName
  if (repoName && pkg.name !== repoName) fail(`package.json name = "${pkg.name}"`, `与主题 url 的仓库名 "${repoName}" 不一致（打包/发布脚本按仓库名走）`)
  else if (repoName) pass(`package.json name = "${pkg.name}"（= 仓库名）`)
  const missing = REQUIRED_SCRIPTS.filter((name) => typeof pkg.scripts?.[name] !== "string")
  if (missing.length > 0) fail("npm scripts", `缺 ${missing.join(", ")}（DESIGN §7 的 verify 链要用）`)
  else pass(`npm scripts ${REQUIRED_SCRIPTS.length} 个齐全`)
  const deps = Object.keys(pkg.dependencies ?? {})
  const illegalRuntime = deps.filter((name) => !["react", "react-dom"].includes(name))
  if (illegalRuntime.length > 0) fail("运行时依赖", `只允许 react/react-dom（DESIGN §1 禁 UI/图表/3D 库），多出：${illegalRuntime.join(", ")}`)
  else pass(`运行时依赖只有 React（${deps.join(", ") || "无"}）`)
}

if (theme && typeof theme.version === "string" && versionTs?.version && pkg?.version) {
  const versions = { "theme.json": theme.version, "package.json": pkg.version, "version.ts": versionTs.version }
  const unique = [...new Set(Object.values(versions))]
  if (unique.length === 1) pass(`version 三处一致 = "${unique[0]}"`)
  else fail("version 三处一致", Object.entries(versions).map(([k, v]) => `${k}=${v}`).join(" / ") + "（必须完全一致，否则 hub 会提示版本不匹配）")
}
if (theme && versionTs?.url && typeof theme.url === "string" && theme.url !== versionTs.url) {
  fail("THEME_URL 与 theme.json url", `${versionTs.url} ≠ ${theme.url}`)
} else if (theme && versionTs?.url) {
  pass("THEME_URL 与 theme.json url 一致")
}

/* ────────────────────────────── 3. 六个设置项 ↔ DEFAULTS ────────────────────────────── */

section("设置项（theme.json ↔ src/lib/settings.ts）")

/** 从 settings.ts 的 DEFAULTS 里正则抽值（不 import：settings.ts 可能带 React/别的前缀副作用）。 */
function parseDefaults(src) {
  const block = /export\s+const\s+DEFAULTS\s*(?::\s*[^=]+)?=\s*\{([\s\S]*?)\}/u.exec(src)
  if (!block) return null
  const values = {}
  for (const match of block[1].matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(\[[^\]]*\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|true|false|-?\d+(?:\.\d+)?)/gu)) {
    const key = match[1]
    const raw = match[2].trim()
    if (raw === "true") values[key] = true
    else if (raw === "false") values[key] = false
    else if (raw.startsWith("[")) values[key] = [...raw.matchAll(/["']([^"']*)["']/gu)].map((m) => m[1])
    else if (/^-?\d/u.test(raw)) values[key] = Number(raw)
    else values[key] = raw.slice(1, -1)
  }
  return values
}

/** 归一化 ping_lines：theme.json 里是「每行一条」的字符串，settings.ts 里是数组。 */
function normalizeLines(value) {
  if (Array.isArray(value)) return value.map((s) => String(s).trim()).filter(Boolean)
  if (typeof value === "string") {
    return value
      .split(/[\r\n,，]+/u)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return []
}

let settingsSrc = null
if (!exists("src/lib/settings.ts")) {
  fail("src/lib/settings.ts 存在", "运行时设置兜底还没产出（data agent 负责，DESIGN §6.1 的 DEFAULTS / useSettings）")
} else {
  settingsSrc = readText("src/lib/settings.ts")
  pass("src/lib/settings.ts 存在")
  const defaults = parseDefaults(settingsSrc)
  if (!defaults) {
    fail("DEFAULTS", "正则找不到 `export const DEFAULTS … = { … }`（DESIGN §6.1 要求导出）")
  } else if (VERBOSE) {
    process.stdout.write(dim(`  DEFAULTS = ${JSON.stringify(defaults)}\n`))
  }

  const hasNormalize = /export\s+(?:async\s+)?(?:function|const)\s+normalizeConfig\b/u.exec(settingsSrc) !== null
  if (!hasNormalize) fail("normalizeConfig", "src/lib/settings.ts 缺 normalizeConfig（把 hub 的 snake_case 设置归一成 Settings）")

  if (theme && Array.isArray(theme.config)) {
    const entries = theme.config
    const titles = entries.filter((entry) => entry?.type === "title")
    const normal = entries.filter((entry) => entry?.type !== "title")
    if (normal.length !== 6) fail("6 个非 title 设置项", `当前 ${normal.length} 个（DESIGN §5.2 要求 6 项）`)
    else pass("6 个非 title 设置项")

    // title 分节不能相邻（相邻 = 后台出现一个空的空行分组）。
    let adjacent = false
    for (let i = 1; i < entries.length; i++) {
      if (entries[i]?.type === "title" && entries[i - 1]?.type === "title") adjacent = true
    }
    if (adjacent) fail("title 不相邻", "theme.json 里有两段 title 挨在一起（后台会出现空分组）")
    else pass("title 分节不相邻")
    for (const title of titles) {
      if (typeof title.label !== "string" || title.label.trim() === "") fail("title.label", "某个 title 分节缺 label")
    }
    if (titles.length > 0 && titles.every((t) => typeof t.label === "string" && t.label.trim() !== "")) {
      pass(`title 分节 ${titles.length} 个都有 label`, titles.map((t) => t.label).join(" / "))
    }

    // 键集合必须与 DEFAULTS 的字段一一对应。
    const byKey = new Map()
    for (const entry of normal) {
      if (typeof entry?.key !== "string") {
        fail("设置项 key", `有一项没有 key：${JSON.stringify(entry).slice(0, 80)}`)
        continue
      }
      byKey.set(entry.key, entry)
    }
    const expectedKeys = SETTINGS_MAP.map((item) => item.key)
    const missingKeys = expectedKeys.filter((key) => !byKey.has(key))
    const extraKeys = [...byKey.keys()].filter((key) => !expectedKeys.includes(key))
    if (missingKeys.length > 0) fail("设置项键", `缺 ${missingKeys.join(", ")}`)
    if (extraKeys.length > 0) fail("设置项键", `多出 ${extraKeys.join(", ")}（DESIGN §5.2 只有 6 项）`)
    if (missingKeys.length === 0 && extraKeys.length === 0) pass("设置项键 = DESIGN §5.2 的 6 项")

    for (const { key, field, type } of SETTINGS_MAP) {
      const entry = byKey.get(key)
      if (!entry) continue
      // 类型合法
      if (typeof entry.type !== "string" || !LEGAL_TYPES.has(entry.type)) {
        fail(`${key}.type`, `类型 ${JSON.stringify(entry.type)} 不合法（允许 select/text/boolean/textarea/number）`)
      } else if (entry.type !== type) {
        fail(`${key}.type`, `是 "${entry.type}"，DESIGN §5.2 要求 "${type}"`)
      } else {
        pass(`${key}.type = "${entry.type}"`)
      }
      // label / help 是 hub 后台上要显示的文案
      if (typeof entry.label !== "string" || entry.label.trim() === "") fail(`${key}.label`, "缺 label（后台显示的中文标签）")
      if (typeof entry.help !== "string" || entry.help.trim() === "") warn(`${key}.help`, "建议补 help（后台的说明文案）")
      // select 必须有 options 且 default 在 options 里
      if (type === "select") {
        const options = Array.isArray(entry.options) ? entry.options : null
        if (!options) {
          fail(`${key}.options`, "select 类型必须给 options")
        } else {
          const values = options.map((option) => (typeof option === "string" ? option : option?.value)).filter((v) => typeof v === "string")
          if (values.length !== options.length) fail(`${key}.options`, "有 option 缺 value")
          else if (!values.includes(entry.default)) fail(`${key}.default 不在 options`, `default=${JSON.stringify(entry.default)}，options=${JSON.stringify(values)}`)
          else pass(`${key}.options`, values.join(" / "))
        }
      }
      // 默认值对拍 DEFAULTS
      if (defaults) {
        const want = defaults[field]
        const same =
          field === "pingLines" ? JSON.stringify(normalizeLines(entry.default)) === JSON.stringify(normalizeLines(want)) : JSON.stringify(entry.default) === JSON.stringify(want)
        if (!same) {
          fail(`${key}.default ↔ DEFAULTS.${field}`, `theme.json=${JSON.stringify(entry.default)}，settings.ts=${JSON.stringify(want)}（必须逐项一致）`)
        } else {
          pass(`${key}.default ↔ DEFAULTS.${field}`, JSON.stringify(entry.default))
        }
      }
      // normalizeConfig 必须认识这个 snake_case 键（否则 hub 下发的值会被丢掉）
      if (hasNormalize && settingsSrc && !settingsSrc.includes(key)) {
        fail(`normalizeConfig 处理 ${key}`, `src/lib/settings.ts 里没有出现 "${key}"，hub 下发的这个设置会被忽略`)
      }
    }

    const defaultsFields = defaults ? Object.keys(defaults) : []
    const expectedFields = SETTINGS_MAP.map((item) => item.field)
    const missingFields = expectedFields.filter((field) => !defaultsFields.includes(field))
    const extraFields = defaultsFields.filter((field) => !expectedFields.includes(field))
    if (defaults && (missingFields.length > 0 || extraFields.length > 0)) {
      fail("DEFAULTS 字段", `缺 ${missingFields.join(",") || "无"}；多 ${extraFields.join(",") || "无"}`)
    } else if (defaults) {
      pass("DEFAULTS 字段 = Settings 的 6 项")
    }
  } else if (theme) {
    fail("config 数组", "theme.json 的 config 不是数组（hub 后台无法渲染设置项）")
  }
}

/* ────────────────────────────── 4. 图标 ────────────────────────────── */

section("站点图标（public/）")
for (const icon of ICON_FILES) {
  if (!exists(icon.rel)) {
    fail(icon.rel, "文件不存在（跑 npm run icons）")
    continue
  }
  try {
    if (icon.kind === "svg") {
      const svg = readText(icon.rel)
      if (!/<svg[\s>]/u.test(svg)) fail(icon.rel, "不是 SVG")
      else if (!/viewBox=["']/u.test(svg)) warn(icon.rel, "缺 viewBox（缩放会变）")
      else pass(icon.rel)
    } else if (icon.kind === "ico") {
      const sizes = icoSizes(icon.rel)
      if (!sizes || sizes.length === 0) fail(icon.rel, "不是合法 ICO")
      else if (!sizes.includes(16) || !sizes.includes(32)) fail(icon.rel, `尺寸 ${sizes.join("+")}，至少要有 16 + 32`)
      else pass(`${icon.rel}（${sizes.join("+")}）`)
    } else {
      const size = pngSize(icon.rel)
      if (!size) fail(icon.rel, "不是合法 PNG")
      else if (size.width !== icon.size || size.height !== icon.size) fail(icon.rel, `尺寸 ${size.width}x${size.height}，必须是 ${icon.size}x${icon.size}`)
      else pass(`${icon.rel}（${size.width}x${size.height}）`)
    }
  } catch (error) {
    fail(icon.rel, error instanceof Error ? error.message : String(error))
  }
}

/* ────────────────────────────── 5. index.html 首帧 ────────────────────────────── */

section("index.html（首帧内联 + 标题探针）")
if (!exists("index.html")) {
  fail("存在", "index.html 还不存在（lead 负责）")
} else {
  const html = readText("index.html")
  const inline = inlineScripts(html)
  if (inline.length === 0) {
    fail("首帧内联脚本", "没有内联 <script>：会先闪一帧默认皮肤、标签页标题晚到")
  } else {
    const code = inline.map((item) => item.code).join("\n")
    pass(`首帧内联脚本 ${inline.length} 段`)
    if (code.includes("commander.skin")) pass("读 commander.skin（防闪白）")
    else fail("commander.skin", "首帧脚本必须读 localStorage 的 commander.skin，先挂 data-skin")
    if (/\bdata-skin\b/u.test(code) || /dataset\.skin/u.test(code)) pass("设置 data-skin")
    else fail("data-skin", "首帧脚本必须把皮肤落到 <html data-skin>（CSS 唯一入口）")
    if (/colorScheme|color-scheme/u.test(code) || /name=["']color-scheme["']/iu.test(html)) pass("同步 color-scheme")
    else fail("color-scheme", "首帧脚本/HTML 必须同步 color-scheme（滚动条与表单控件配色）")
    if (/theme-color/u.test(code) || /name=["']theme-color["']/iu.test(html)) pass("同步 theme-color")
    else fail("theme-color", "首帧脚本必须同步 <meta name=theme-color>（移动端状态栏）")
    if (/commander\.site/u.test(code)) pass("缓存站名（commander.site）")
    else warn("commander.site", "首帧脚本建议缓存站名，标题才不会「Commander → 站名」跳变")
  }

  // async 外部 title-probe：CSP 挡内联时的兜底。
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>/giu)].map((match) => match[1])
  const probeTag = scriptTags.find((attrs) => /title-probe\.js/u.test(attrs))
  if (!probeTag) fail("title-probe.js", "缺 <script async src=/title-probe.js> 兜底（CSP 挡内联时标题晚到）")
  else if (!/\basync\b/u.test(probeTag)) fail("title-probe.js async", "title-probe.js 必须带 async（不能阻塞首屏）")
  else pass("async title-probe.js")

  if (/<title>[^<]*<\/title>/u.test(html)) pass("<title> 占位")
  else warn("<title>", "缺标题占位")
  if (/rel=["']stylesheet["'][^>]*fonts\.css/iu.test(html)) pass("引用 /fonts/fonts.css")
  else warn("fonts.css 引用", "index.html 没引用 /fonts/fonts.css（首屏字体可能晚到）")
  if (/<meta[^>]+name=["']viewport["']/iu.test(html) && /viewport-fit=cover/u.test(html)) pass("viewport（含 safe-area）")
  else warn("viewport", "手机安全区需要 viewport-fit=cover")
  if (/id=["']root["']/u.test(html)) pass("#root 挂载点")
  else fail("#root", "缺 React 挂载点 #root")
}

/* ────────────────────────────── 6. 字体 ────────────────────────────── */

section("随包字体（public/fonts/）")
if (!exists("public/fonts/fonts.css")) {
  fail("public/fonts/fonts.css", "字体声明文件不存在（@font-face 全部在这里）")
} else {
  const css = readText("public/fonts/fonts.css")
  for (const name of FONT_FILES) {
    const rel = `public/fonts/${name}`
    if (!exists(rel)) {
      fail(rel, "字体文件不存在")
      continue
    }
    const buf = readFileSync(abs(rel))
    if (buf.length < 4 || buf.toString("ascii", 0, 4) !== "wOF2") {
      fail(rel, "不是 woff2（magic 应为 wOF2）")
      continue
    }
    if (!css.includes(name)) fail(rel, "fonts.css 里没有 @font-face 引用它（字体不会被加载）")
    else pass(`${name}（${(buf.length / 1024).toFixed(1)}KB，fonts.css 已引用）`)
  }
  const faceCount = [...css.matchAll(/@font-face\s*\{/gu)].length
  if (faceCount < FONT_FILES.length) fail("fonts.css @font-face 数量", `当前 ${faceCount}，至少要 ${FONT_FILES.length}`)
  else pass(`fonts.css @font-face ${faceCount} 个`)
}

/* ────────────────────────────── 7. 地图数据 ────────────────────────────── */

section("地图数据（src/data/）")
for (const rel of ["src/data/world.ts", "src/data/countries.ts"]) {
  if (!exists(rel)) {
    fail(rel, "不存在（map agent 生成，DESIGN §6：projection 的底图数据）")
    continue
  }
  const text = readText(rel)
  if (text.trim().length === 0) fail(rel, "是空文件")
  else if (!/export\s+/u.test(text)) fail(rel, "没有任何 export（生成物应导出数据供 projection/MapCanvas 使用）")
  else pass(`${rel}（${(text.length / 1024).toFixed(1)}KB）`)
}

/* ────────────────────────────── 8. 源码卫生 ────────────────────────────── */

section("源码卫生（src/）")
if (!exists("src")) {
  fail("src/", "不存在")
} else {
  const sources = walk(abs("src")).filter((file) => /\.(?:tsx?|jsx?|css)$/u.test(file))

  /** 去掉注释再扫：`// localStorage 键约定` 这种文档注释不该算「直接使用」。 */
  const stripComments = (text) =>
    text
      .replace(/\/\*[\s\S]*?\*\//gu, "")
      .replace(/(^|[^:])\/\/.*$/gmu, "$1")

  // localStorage 只能出现在 storage.ts：否则读写在两个地方各有一套 try/catch，隐私/皮肤会互相打架。
  // *.test.ts 豁免：单测要注入/删除 globalThis.localStorage 来模拟「存储被禁」，那不是运行时路径。
  const offender = sources.filter((file) => {
    const rel = relative(ROOT, file).replaceAll("\\", "/")
    if (rel === "src/lib/storage.ts" || rel.endsWith(".test.ts")) return false
    return stripComments(readFileSync(file, "utf8")).includes("localStorage")
  })
  if (offender.length > 0) {
    fail("localStorage 只出现在 src/lib/storage.ts", offender.map((file) => relative(ROOT, file).replaceAll("\\", "/")).join(", "))
  } else if (!exists("src/lib/storage.ts")) {
    warn("src/lib/storage.ts", "还没产出（localStorage 的 try/catch 收口文件）")
  } else {
    pass("localStorage 只出现在 src/lib/storage.ts")
  }

  // 禁止 innerHTML：hub 的节点名/备注是外部字符串，走 HTML 解析就是 XSS 口子。
  const unsafe = sources.filter((file) => {
    const text = stripComments(readFileSync(file, "utf8"))
    return /\binnerHTML\b|dangerouslySetInnerHTML/u.test(text)
  })
  if (unsafe.length > 0) {
    fail("无 innerHTML / dangerouslySetInnerHTML", unsafe.map((file) => relative(ROOT, file).replaceAll("\\", "/")).join(", "))
  } else {
    pass("无 innerHTML / dangerouslySetInnerHTML")
  }
}

/* ────────────────────────────── 9. 文档与发布物 ────────────────────────────── */

section("文档与发布物")
for (const rel of ["README.md", "THIRD-PARTY.md", "FONTS.md", "LICENSE"]) {
  if (!exists(rel)) fail(rel, "不存在（发布物的一部分，不能漏）")
  else if (readText(rel).trim().length < 20) fail(rel, "内容过短（≤20 字符，像是占位）")
  else pass(rel)
}
if (!exists("preview.png")) {
  if (PACKAGE_MODE) fail("preview.png", "打包前必须产出根目录 preview.png（npm run shot && npm run poster）")
  else warn("preview.png", "还没产出（UI 完成后 npm run shot && npm run poster 生成；--package 模式会 FAIL）")
} else {
  const size = pngSize("preview.png")
  if (!size) fail("preview.png", "不是合法 PNG")
  else if (size.width < 1200) warn("preview.png", `${size.width}x${size.height} 偏小（建议 1600x900）`)
  else pass(`preview.png（${size.width}x${size.height}）`)
}

/* ────────────────────────────── 10. workflow ────────────────────────────── */

section(".github/workflows/")
for (const rel of [".github/workflows/ci.yml", ".github/workflows/release.yml"]) {
  if (!exists(rel)) {
    fail(rel, "不存在（DESIGN §7：CI 跑 verify、tag 触发 release）")
    continue
  }
  const text = readText(rel)
  pass(rel)
  if (rel.endsWith("ci.yml") && !text.includes("npm run verify")) warn("ci.yml 内容", "没出现 `npm run verify`（CI 应只记一个入口）")
  if (rel.endsWith("release.yml")) {
    if (!text.includes("npm run package")) warn("release.yml 内容", "没出现 `npm run package`")
    if (!/(RELEASE_NOTES|notes-file|generate-notes)/u.test(text)) warn("release.yml 内容", "没看到发布说明的来路（RELEASE_NOTES-<tag>.md / --notes-file）")
    if (!/(=~|\^\d|X\.Y\.Z)/u.test(text)) warn("release.yml 内容", "没看到 tag 形如 X.Y.Z 的校验")
  }
}

/* ────────────────────────────── 输出 ────────────────────────────── */

const fails = results.filter((item) => item.level === "fail")
const warns = results.filter((item) => item.level === "warn")
const total = results.filter((item) => !item.section).length

process.stdout.write(bold("\ncheck-config") + dim(`（${PACKAGE_MODE ? "打包前" : "常规"}模式）\n`))
for (const item of results) {
  if (item.section) {
    process.stdout.write(bold(`\n▌${item.group}\n`))
    continue
  }
  const mark = item.level === "pass" ? green("✓") : item.level === "warn" ? yellow("!") : red("✗")
  process.stdout.write(`  ${mark} ${item.name}`)
  if (item.detail) process.stdout.write(dim(`  ${item.detail}`))
  process.stdout.write("\n")
}

process.stdout.write("\n")
if (fails.length === 0) {
  process.stdout.write(green(bold(`check-config: ${total} 项全过`)) + (warns.length ? yellow(`（${warns.length} 条建议）`) : "") + "\n\n")
  process.exit(0)
}
process.stdout.write(red(bold(`check-config: ${fails.length} 项失败`)) + `，${total - fails.length - warns.length} 项通过` + (warns.length ? yellow(`，${warns.length} 条建议`) : "") + "\n")
for (const item of fails) {
  process.stdout.write(red(`  ✗ ${item.group} / ${item.name}`) + (item.detail ? dim(` — ${item.detail}`) : "") + "\n")
}
process.stdout.write("\n")
process.exit(1)
