/**
 * data-testid 选择器契约 —— smoke / shot 与 UI 之间唯一的「约定面」。
 *
 * 为什么集中在一处：smoke 断言、shot 取景、以及 lead 实现 UI 时都要按同一份名字来。
 * 选择器散落在两个脚本里，改一个名字就会一边过一边挂；这里 export 一份常量，
 * UI 侧照抄 data-testid 即可（DESIGN §7 的 smoke/shot 门禁）。
 *
 * 命名约定：
 *   - 视图/导航用 tab-* 与 view-*，一一对应：tab-sitmap ↔ view-sitmap，以此类推；
 *   - 浮层用业务名（dossier / unit-brief / rollcall-result / closed-notice …）；
 *   - pin 上额外带 data-node-id / data-status / data-selected（lead 确认的口径），
 *     `[data-testid="pin"]` 的数量 = 当前筛选后的图钉数。
 *
 * 只放选择器，不放断言逻辑 —— 断言在 smoke.mjs，取景在 shot.mjs。
 */

/** data-testid 的值（UI 侧照抄）。 */
export const TID = {
  // 外壳 / 顶栏
  appRail: "app-rail",
  siteName: "site-name",
  channel: "channel",
  ticker: "ticker",
  defcon: "defcon",
  settingsButton: "settings-button",
  settingsSheet: "settings-sheet",

  // 导航与四个视图
  tabSitmap: "tab-sitmap",
  tabOob: "tab-oob",
  tabRoster: "tab-roster",
  tabSitrep: "tab-sitrep",
  viewSitmap: "view-sitmap",
  viewOob: "view-oob",
  viewRoster: "view-roster",
  viewSitrep: "view-sitrep",

  // 沙盘
  commandBar: "command-bar",
  mapTable: "map-table",
  mapCanvas: "sitmap-canvas",
  pin: "pin",
  pinTag: "pin-tag",
  unitBrief: "unit-brief",
  brief: "brief",
  emptyState: "empty-state",
  loading: "loading",

  // 花名册 / 战报里的渐入
  watchlog: "watchlog",
  watchlogToggle: "watchlog-toggle",

  // 浮层
  dossier: "dossier",
  dossierChart: "dossier-chart",
  rollcallButton: "rollcall-button",
  rollcallResult: "rollcall-result",
  closedNotice: "closed-notice",
}

/** CSS 选择器（smoke/shot 的 querySelector 用）。 */
export const SEL = {
  appRail: `[data-testid="${TID.appRail}"]`,
  siteName: `[data-testid="${TID.siteName}"]`,
  channel: `[data-testid="${TID.channel}"]`,
  ticker: `[data-testid="${TID.ticker}"]`,
  defcon: `[data-testid="${TID.defcon}"]`,
  settingsButton: `[data-testid="${TID.settingsButton}"]`,
  settingsSheet: `[data-testid="${TID.settingsSheet}"]`,
  tabSitmap: `[data-testid="${TID.tabSitmap}"]`,
  tabOob: `[data-testid="${TID.tabOob}"]`,
  tabRoster: `[data-testid="${TID.tabRoster}"]`,
  tabSitrep: `[data-testid="${TID.tabSitrep}"]`,
  viewSitmap: `[data-testid="${TID.viewSitmap}"]`,
  viewOob: `[data-testid="${TID.viewOob}"]`,
  viewRoster: `[data-testid="${TID.viewRoster}"]`,
  viewSitrep: `[data-testid="${TID.viewSitrep}"]`,
  commandBar: `[data-testid="${TID.commandBar}"]`,
  mapTable: `[data-testid="${TID.mapTable}"]`,
  mapCanvas: `[data-testid="${TID.mapCanvas}"]`,
  pin: `[data-testid="${TID.pin}"]`,
  pinTag: `[data-testid="${TID.pinTag}"]`,
  unitBrief: `[data-testid="${TID.unitBrief}"]`,
  brief: `[data-testid="${TID.brief}"]`,
  emptyState: `[data-testid="${TID.emptyState}"]`,
  loading: `[data-testid="${TID.loading}"]`,
  watchlog: `[data-testid="${TID.watchlog}"]`,
  watchlogToggle: `[data-testid="${TID.watchlogToggle}"]`,
  dossier: `[data-testid="${TID.dossier}"]`,
  dossierChart: `[data-testid="${TID.dossierChart}"]`,
  rollcallButton: `[data-testid="${TID.rollcallButton}"]`,
  rollcallResult: `[data-testid="${TID.rollcallResult}"]`,
  closedNotice: `[data-testid="${TID.closedNotice}"]`,
}

/** 四个视图：smoke 的 tab/键盘切换与 shot 的取景共用。 */
export const VIEWS = [
  { id: "sitmap", tab: SEL.tabSitmap, view: SEL.viewSitmap, key: "1" },
  { id: "oob", tab: SEL.tabOob, view: SEL.viewOob, key: "2" },
  { id: "roster", tab: SEL.tabRoster, view: SEL.viewRoster, key: "3" },
  { id: "sitrep", tab: SEL.tabSitrep, view: SEL.viewSitrep, key: "4" },
]

/** 生成「元素可见」判断表达式（display:none / 零尺寸 / visibility:hidden 都算不可见）。 */
export function visibleExpr(selector) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    const style = getComputedStyle(el)
    return style.visibility !== "hidden" && style.display !== "none"
  })()`
}

/** 生成「元素存在且文本非空」判断表达式。 */
export function textExpr(selector) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    return el ? (el.innerText || el.textContent || "").trim() : ""
  })()`
}
