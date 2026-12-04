/**
 * 构建产物新鲜度：smoke / shot 用来判断「dist 是不是旧的」。
 *
 * 为什么要有这个：门禁脚本跑的是 dist/，但开发者改的是 src/。忘了 npm run build 时，
 * smoke 会拿旧包去断言新契约，报出来的失败全是假线索（或者旧 bug 已经修了却还在报）。
 * 这里只做「有没有比 dist/index.html 更新的构建输入」，不负责修。
 */
import { readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/** 构建输入里「一改就必须重建」的部分。 */
const CONFIG_INPUTS = ["index.html", "theme.json", "package.json", "vite.config.ts"]
/** 构建产物入口。 */
export const DIST_INDEX = "dist/index.html"

function mtime(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

function newestIn(dir, root, current) {
  let newest = current
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return newest
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      newest = newestIn(full, root, newest)
      continue
    }
    const time = mtime(full)
    if (time > newest.time) newest = { time, path: relative(root, full).replaceAll("\\", "/") }
  }
  return newest
}

/**
 * 返回 { exists, stale, distTime, newest: { path, time } | null }。
 * 不存在 dist 时 exists=false（调用方自己决定怎么报错）。
 */
export function distStaleness(root) {
  const distTime = mtime(join(root, DIST_INDEX))
  if (distTime === 0) return { exists: false, stale: false, distTime: 0, newest: null }
  let newest = { time: 0, path: "" }
  for (const rel of CONFIG_INPUTS) {
    const time = mtime(join(root, rel))
    if (time > newest.time) newest = { time, path: rel }
  }
  newest = newestIn(join(root, "src"), root, newest)
  newest = newestIn(join(root, "public"), root, newest)
  return { exists: true, stale: newest.time > distTime, distTime, newest: newest.time > 0 ? newest : null }
}
