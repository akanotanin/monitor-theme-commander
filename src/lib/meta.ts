/**
 * 站点身份（GET /api/me）：顶栏的「值守：<站名>」、页脚署名与标签页标题都从这里来。
 *
 * 标题有三处竞争者，先后顺序是设计好的：
 * 1) index.html 的首帧内联脚本：拿 `commander.site` 缓存先填上，避免「Commander → 站名」跳变；
 * 2) public/title-probe.js：CSP 挡内联时的 async 兜底，同样读缓存/接口；
 * 3) 本模块：接口拿到站名后写缓存并接管标题，置 `window.__commanderTitleOwned = true`
 *    让前两者停手（title-probe.js 只在这之前改标题）。
 *
 * 失败保留 meta = null 并把一句话错误交给上层（顶栏留空/显示兜底），绝不编一个假站名。
 */
import { useEffect, useState } from "react"
import { api, describeApiError, normalizeMe } from "./api.ts"
import { STORAGE_KEYS } from "./settings.ts"
import { writeString } from "./storage.ts"
import type { Me } from "./types.ts"

/** 标题后缀；与 index.html / title-probe.js 里拼的字符串保持一致。 */
export const TITLE_SUFFIX = " · COMMANDER"

export interface SiteMeta {
  meta: Me | null
  error: string | null
}

export function useSiteMeta(): SiteMeta {
  const [meta, setMeta] = useState<Me | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const raw = await api<unknown>("/me")
        if (!alive) return
        const site = normalizeMe(raw)
        setMeta(site)
        setError(null)
        // 缓存纯站名（不带后缀）：index.html 与 title-probe.js 都按这个格式读。
        writeString(STORAGE_KEYS.site, site.site_name)
        document.title = `${site.site_name}${TITLE_SUFFIX}`
        // 接管标签页标题：title-probe.js 之后不再抢（见 public/title-probe.js 的 owned()）。
        ;(window as Window & { __commanderTitleOwned?: boolean }).__commanderTitleOwned = true
      } catch (caught) {
        if (!alive) return
        // 站名拿不到就空着：标题保持首帧脚本填的缓存或占位，不把错误当成站名。
        setError(describeApiError(caught))
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  return { meta, error }
}
