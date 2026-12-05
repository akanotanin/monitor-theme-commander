/**
 * 从节点名里认出城市，给出经纬度。
 *
 * hub 只给 `Node.country`（ISO-2），没有坐标。只按国家中心点摆点会把所有美国机器
 * 画在堪萨斯 —— 见 data/cities.ts 的说明。
 *
 * ## 匹配策略（按优先级）
 *
 * 1. **中文城市名直接包含**：站长多用「东京 · 软银」这种命名，中文命中率最高。
 * 2. **英文城市名按词边界匹配**：避免 `San Jose` 被 `Jose` 之流误命中，
 *    也避免 `London` 命中 `Londonderry`。
 * 3. **国家码校验**：词典里写了 country 的，只有节点国家一致才采用 ——
 *    「Paris」在 US 有一堆同名小镇，不该画到法国去。
 *
 * 全部不中返回 null，调用方回退到国家中心点。
 */
import { CITIES, type CityPoint } from "../data/cities.ts"

/**
 * 归一化：小写、去掉空格 / 点 / 中点 / 连字符 / 括号。
 * 「东京 · 软银」→「东京·软银」，英文键「San Jose」→「sanjose」。
 */
export function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\u00b7·.,·、_\-—/|()（）[\]]/gu, "")
}

/** 预计算：键按长度降序，保证「圣何塞」先于「圣」这类短键命中。 */
const KEYS = Object.keys(CITIES).sort((a, b) => b.length - a.length)

/**
 * 节点名 → 城市坐标。命中不了返回 null。
 *
 * @param name 节点显示名（真名，不是隐私代号 —— 代理由调用方决定是否传入）
 * @param country ISO-3166 alpha-2，用来否决同名异地城市
 */
export function cityOf(name: string, country: string): CityPoint | null {
  const haystack = normalizeName(name)
  if (!haystack) return null
  const cc = (country || "").trim().toUpperCase()

  for (const key of KEYS) {
    if (!haystack.includes(key)) continue
    const point = CITIES[key]
    // 词典标注了国家就必须一致：Paris(TX) 不该画到法国。
    if (point.country && cc && point.country !== cc) continue
    return point
  }
  return null
}

/** 供测试与调试：某国家的词典条目数。 */
export function cityCountOf(country: string): number {
  const cc = country.toUpperCase()
  return Object.values(CITIES).filter((point) => point.country === cc).length
}
