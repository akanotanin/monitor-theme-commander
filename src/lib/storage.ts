/**
 * 全站唯一碰 Web Storage 的地方（src 里别处不许直接写 localStorage）。
 *
 * 为什么：浏览器对站点禁用数据（隐私设置、内嵌 iframe 的第三方存储策略）时，访问
 * `localStorage` 会抛 SecurityError —— hub 1.4.1 的 release note 里点名的「整页空白」
 * 就是这么来的：不处理时那个异常会把调用方的整段脚本打断（React 里是 effect 抛错
 * → 整棵树被卸载）。读写各包一层，坏掉时退化成「记不住」。
 *
 * 键名由调用方给全（本模块不拼前缀）：`commander.skin` / `commander.pref.skin` /
 * `commander.pref.motion` / `commander.site` 四个键的约定见 settings.ts 的 STORAGE_KEYS。
 * index.html 的首帧内联脚本与 public/title-probe.js 是另外两个上下文（普通脚本，不能
 * import 这个模块），它们各自带着同一套 try/catch；check-config 会盯着这条约定。
 */

/** 读 JSON；键缺失、内容不是 JSON、或存储被禁 → null（调用方自己兜默认值）。 */
export function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** 写 JSON；配额满 / 存储被禁时静默失败 —— 记不住不影响这一页。 */
export function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 隐私模式 / 配额满 / 被策略禁掉：这次记不住，页面照常。 */
  }
}

/** 读字符串；存储被禁 → null。 */
export function readString(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** 写字符串；失败静默。 */
export function writeString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* 同上。 */
  }
}

/** 删一个键（访客「恢复默认」用）；失败静默。 */
export function removeString(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* 删不掉就留着，读到旧值的逻辑自己校验合法性。 */
  }
}
