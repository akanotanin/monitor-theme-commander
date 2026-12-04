/**
 * 四个视图的身份：编号（01–04）、中文名、LATIN 标记。
 * 顶栏标签、手机底部导航、快捷键 1–4、战报里的「去某处看」都读这一份。
 */
import type { ViewId } from "../lib/settings.ts"

export interface ViewMeta {
  id: ViewId
  index: string
  zh: string
  en: string
  /** 快捷键（1–4）。 */
  key: string
}

export const VIEWS: ViewMeta[] = [
  { id: "sitmap", index: "01", zh: "沙盘", en: "SITMAP", key: "1" },
  { id: "oob", index: "02", zh: "编成", en: "OOB", key: "2" },
  { id: "roster", index: "03", zh: "花名册", en: "ROSTER", key: "3" },
  { id: "sitrep", index: "04", zh: "战报", en: "SITREP", key: "4" },
]

export const VIEW_IDS = VIEWS.map((view) => view.id)

export function viewMetaOf(id: ViewId): ViewMeta {
  return VIEWS.find((view) => view.id === id) ?? VIEWS[0]
}
