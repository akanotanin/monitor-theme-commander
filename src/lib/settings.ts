/**
 * 站点设置（hub 下发的 6 项）+ 访客本地的皮肤/动效覆盖 + 首帧皮肤解析。
 *
 * 两层来源，优先级从低到高：
 * 1. hub 的站点默认（GET /api/themes/commander/config，见 theme.json 的 6 项）；
 * 2. 访客在本机切过的偏好（localStorage 的 `commander.pref.skin` / `commander.pref.motion`）。
 *
 * localStorage 的四条键约定（首帧脚本 / title-probe.js / 本模块共用，check-config 盯着）：
 * - `commander.skin`     最近一次**解析后的实际皮肤**（night|paper）。index.html 首帧只读它。
 * - `commander.pref.skin`    访客原始偏好（night|paper|auto），没选过就没有这个键。
 * - `commander.pref.motion`  访客原始偏好（full|calm|system）。
 * - `commander.site`         站名缓存（纯站名，index.html 与 title-probe.js 自己拼标题）。
 *
 * 所有读写都走 storage.ts（那里统一 try/catch，存储被禁时不白屏）。
 */
import { useEffect, useState } from "react"
import { api } from "./api.ts"
import { readString, removeString, writeString } from "./storage.ts"
import { THEME_SHORT } from "./version.ts"

/* ────────────────────────────── 类型与默认值 ────────────────────────────── */

export type ViewId = "sitmap" | "oob" | "roster" | "sitrep"

/** 实际落盘的皮肤：首帧只能二选一。 */
export type Skin = "night" | "paper"

/** 皮肤偏好：auto = 跟随系统（浅色系统用晨图、深色系统用夜战）。 */
export type SkinMode = Skin | "auto"

/** 动效偏好：system = 跟随系统的「减少动效」。 */
export type MotionMode = "full" | "calm" | "system"

/** 解析后的动效：真正的开关只有开/关。 */
export type Motion = "full" | "calm"

export interface Settings {
  defaultView: ViewId
  hubNode: string
  defaultSkin: SkinMode
  motion: MotionMode
  pingLines: string[]
  privacy: boolean
}

/** 必须与 theme.json 逐项一致（npm run check 对拍；改这里就要改 theme.json）。 */
export const DEFAULTS: Settings = {
  defaultView: "sitmap",
  hubNode: "",
  defaultSkin: "night",
  motion: "system",
  pingLines: [],
  privacy: false,
}

/** localStorage 键约定：四个键都在这里，别再散落到组件里。 */
export const STORAGE_KEYS = {
  /** 首帧脚本读的「实际皮肤」。 */
  skin: "commander.skin",
  /** 访客的皮肤原始偏好。 */
  prefSkin: "commander.pref.skin",
  /** 访客的动效原始偏好。 */
  prefMotion: "commander.pref.motion",
  /** 站名缓存（纯站名）。 */
  site: "commander.site",
} as const

const VIEWS: readonly ViewId[] = ["sitmap", "oob", "roster", "sitrep"]
const SKIN_MODES: readonly SkinMode[] = ["night", "paper", "auto"]
const MOTION_MODES: readonly MotionMode[] = ["full", "calm", "system"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/* ────────────────────────────── 站点设置归一化 ────────────────────────────── */

/** 六个 snake_case 配置键：normalizeConfig 必须逐个认（check-config 会扫描源码）。 */
const CONFIG_KEYS = ["default_view", "hub_node", "default_skin", "motion", "ping_lines", "privacy_mode"] as const

/**
 * 老 hub 直接回保存的设置对象（扁平）；桩 hub 与个别版本会包一层 config / settings。
 * 先认扁平键，认不出才拆一层 —— 两种形状都不许丢设置。
 */
function configSource(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {}
  if (CONFIG_KEYS.some((key) => key in raw)) return raw
  if (isRecord(raw.config)) return raw.config
  if (isRecord(raw.settings)) return raw.settings
  return raw
}

/**
 * 「每行一条」的线路设置 → 数组。换行/逗号/顿号/分号都当分隔符（站长可能从表格里
 * 整段粘过来），trim、去空、按首次出现顺序去重。
 */
function parsePingLines(value: unknown): string[] {
  if (typeof value !== "string") return []
  const lines: string[] = []
  const seen = new Set<string>()
  for (const part of value.split(/[\n\r,，、;；]+/u)) {
    const line = part.trim()
    if (line === "" || seen.has(line)) continue
    seen.add(line)
    lines.push(line)
  }
  return lines
}

/**
 * 把 hub 下发的设置收窄成 Settings：select 越界回落默认、boolean 只认真布尔、
 * text 只认字符串 —— hub 允许站长改配置文件的类型，脏配置不能让页面崩或半真半假。
 */
export function normalizeConfig(raw: unknown): Settings {
  const source = configSource(raw)
  const view = source.default_view
  const skin = source.default_skin
  const motion = source.motion
  const hub = source.hub_node
  const privacy = source.privacy_mode
  return {
    defaultView: VIEWS.includes(view as ViewId) ? (view as ViewId) : DEFAULTS.defaultView,
    hubNode: typeof hub === "string" ? hub.trim() : DEFAULTS.hubNode,
    defaultSkin: SKIN_MODES.includes(skin as SkinMode) ? (skin as SkinMode) : DEFAULTS.defaultSkin,
    motion: MOTION_MODES.includes(motion as MotionMode) ? (motion as MotionMode) : DEFAULTS.motion,
    pingLines: parsePingLines(source.ping_lines),
    privacy: typeof privacy === "boolean" ? privacy : DEFAULTS.privacy,
  }
}

/* ────────────────────────────── 站点设置读取 ────────────────────────────── */

/**
 * 读站点设置。失败一律回落到 DEFAULTS（source = "fallback"）——
 * 主题的设置接口坏了也不许白屏，指挥所照常开门。
 */
export function useSettings(): { settings: Settings; loading: boolean; source: "hub" | "fallback" } {
  const [settings, setSettings] = useState<Settings>(DEFAULTS)
  const [loading, setLoading] = useState(true)
  const [source, setSource] = useState<"hub" | "fallback">("fallback")

  useEffect(() => {
    let alive = true
    /** 成功过一次之后，再失败就保留上一次的设置（站长重启 hub 时不该把全站打回默认）。 */
    let everLoaded = false
    const load = async (): Promise<void> => {
      try {
        const raw = await api<unknown>(`/themes/${THEME_SHORT}/config`)
        if (!alive) return
        setSettings(normalizeConfig(raw))
        setSource("hub")
        everLoaded = true
      } catch {
        if (!alive) return
        if (!everLoaded) setSettings(DEFAULTS)
        setSource(everLoaded ? "hub" : "fallback")
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()

    // 「改完对访客即时生效」：访客切回这个标签页时再拉一次（不轮询，只跟随可见性）。
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void load()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      alive = false
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  return { settings, loading, source }
}

/* ────────────────────────────── 访客偏好 ────────────────────────────── */

export interface VisitorPrefs {
  /** 访客显式选的皮肤偏好；没选过 = null（交给站点默认）。 */
  skin: SkinMode | null
  /** 访客显式选的动效偏好；没选过 = null。 */
  motion: MotionMode | null
}

const isSkinMode = (value: string | null): value is SkinMode =>
  value === "night" || value === "paper" || value === "auto"

const isMotionMode = (value: string | null): value is MotionMode =>
  value === "full" || value === "calm" || value === "system"

/** 读访客偏好；值被手改坏/旧版本残留时按「没选过」处理。 */
export function readVisitorPrefs(): VisitorPrefs {
  const skin = readString(STORAGE_KEYS.prefSkin)
  const motion = readString(STORAGE_KEYS.prefMotion)
  return {
    skin: isSkinMode(skin) ? skin : null,
    motion: isMotionMode(motion) ? motion : null,
  }
}

/**
 * 写访客偏好。partial 里没给的键保持原样；显式传 null = 清除（设置面板的「恢复默认」）。
 * 只落合法值，非法值忽略（别把存储写坏，下次读到还要再校验一遍）。
 */
export function writeVisitorPrefs(partial: Partial<VisitorPrefs>): void {
  if (partial.skin !== undefined) {
    if (partial.skin === null) removeString(STORAGE_KEYS.prefSkin)
    else if (isSkinMode(partial.skin)) writeString(STORAGE_KEYS.prefSkin, partial.skin)
  }
  if (partial.motion !== undefined) {
    if (partial.motion === null) removeString(STORAGE_KEYS.prefMotion)
    else if (isMotionMode(partial.motion)) writeString(STORAGE_KEYS.prefMotion, partial.motion)
  }
}

/* ────────────────────────────── 皮肤/动效解析 ────────────────────────────── */

/**
 * 皮肤解析：访客的显式选择（含「跟随系统」）优先，没选过才用站点默认；
 * 两种「跟随系统」都落到浅色=晨图、深色=夜战。
 */
export function resolveSkin(
  site: SkinMode | null | undefined,
  visitor: SkinMode | null | undefined,
  systemLight: boolean,
): Skin {
  const picked = visitor ?? site
  if (picked === "night" || picked === "paper") return picked
  return systemLight ? "paper" : "night"
}

/** 动效解析：与皮肤同一条优先级；system 落到「减少动效」偏好。 */
export function resolveMotion(
  site: MotionMode | null | undefined,
  visitor: MotionMode | null | undefined,
  systemReduced: boolean,
): Motion {
  const picked = visitor ?? site
  if (picked === "full" || picked === "calm") return picked
  return systemReduced ? "calm" : "full"
}

const THEME_COLOR: Record<Skin, string> = {
  night: "#0a0d0a",
  paper: "#d9cfb4",
}

/**
 * 把解析后的皮肤落到 DOM（React 每次解析变化后调用）。
 *
 * 三件事必须同步，否则会出现「晨图里滚动条还是黑的」这类半换肤：
 * data-skin（CSS 唯一入口）、color-scheme（原生控件/滚动条）、theme-color（手机状态栏）。
 * 另外把实际值写回 `commander.skin`：那是 index.html 首帧脚本下次启动唯一信任的键，
 * 写访客原始偏好（可能是 auto）进去会让首帧无从判断。
 */
export function applySkinToDom(skin: Skin): void {
  const root = document.documentElement
  root.setAttribute("data-skin", skin)
  root.style.colorScheme = skin === "paper" ? "light" : "dark"
  const meta = document.getElementById("theme-color")
  if (meta) meta.setAttribute("content", THEME_COLOR[skin])
  writeString(STORAGE_KEYS.skin, skin)
  // 地图 canvas 与自绘图表不经过 React 也想在换肤时重绘：发一个无副作用的事件，
  // 没有监听者也不影响任何东西（首帧内联脚本不走这里，它自己挂 data-skin）。
  try {
    window.dispatchEvent(new CustomEvent("commander:skin", { detail: { skin } }))
  } catch {
    /* 极老浏览器不支持 CustomEvent 构造：换肤已经落盘，不影响功能。 */
  }
}

/** 订阅一个 matchMedia 查询；初始值在首帧就取好，避免「先夜战后晨图」抖一下。 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const list = window.matchMedia(query)
    const sync = (): void => {
      setMatches(list.matches)
    }
    // 首帧到 effect 之间系统偏好可能已经变了，补一次同步。
    sync()
    list.addEventListener("change", sync)
    return () => {
      list.removeEventListener("change", sync)
    }
  }, [query])

  return matches
}

/** 解析后的皮肤；监听系统明暗切换（stay-in-sync 的 auto 皮肤要靠它）。 */
export function useResolvedSkin(
  site: SkinMode | null | undefined,
  visitor: SkinMode | null | undefined,
): Skin {
  const systemLight = useMediaQuery("(prefers-color-scheme: light)")
  return resolveSkin(site, visitor, systemLight)
}

/** 解析后的动效；监听系统「减少动效」切换。 */
export function useResolvedMotion(
  site: MotionMode | null | undefined,
  visitor: MotionMode | null | undefined,
): Motion {
  const systemReduced = useMediaQuery("(prefers-reduced-motion: reduce)")
  return resolveMotion(site, visitor, systemReduced)
}
