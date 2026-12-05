/**
 * 显示设置：访客只能改「看什么皮肤、动不动」两件事，且只进 localStorage。
 * 站点级设置（默认视图、指挥中枢、延迟线路、隐私模式）由站长在 hub 后台改，
 * 这里只展示一条说明，不做假开关。
 */
import { Sheet } from "../components/Sheet.tsx"
import { Seal } from "../components/Seal.tsx"
import { THEME_NAME, THEME_URL, THEME_VERSION } from "../lib/version.ts"
import type { MotionMode, SkinMode } from "../lib/settings.ts"

const SKIN_CHOICES: Array<{ value: SkinMode; label: string; hint: string }> = [
  { value: "night", label: "夜战 NIGHT", hint: "墨绿桌面与黄铜" },
  { value: "paper", label: "晨图 PAPER", hint: "米色纸与墨线" },
  { value: "auto", label: "跟随系统", hint: "浅色系统用晨图" },
]

const MOTION_CHOICES: Array<{ value: MotionMode; label: string; hint: string }> = [
  { value: "full", label: "完整", hint: "链路流动、告警呼吸、点名逐针" },
  { value: "calm", label: "克制", hint: "全部即时呈现" },
  { value: "system", label: "跟随系统", hint: "按「减少动效」偏好" },
]

export interface SettingsSheetProps {
  open: boolean
  onClose: () => void
  siteName: string
  /** 手动重连指挥链路（数据层已有 refresh()，这里给它一个可见入口）。 */
  onRefreshLink: () => void
  /** 访客原始偏好（含 auto/system）；null = 没改过，跟随站点。 */
  visitorSkin: SkinMode
  visitorMotion: MotionMode
  onSkin: (mode: SkinMode) => void
  onMotion: (mode: MotionMode) => void
  onReset: () => void
  siteDefaultSkin: string
  siteDefaultMotion: string
  privacyOn: boolean
  hubNode: string
}

export function SettingsSheet({
  open,
  onClose,
  siteName,
  onRefreshLink,
  visitorSkin,
  visitorMotion,
  onSkin,
  onMotion,
  onReset,
  siteDefaultSkin,
  siteDefaultMotion,
  privacyOn,
  hubNode,
}: SettingsSheetProps) {
  return (
    <Sheet open={open} onClose={onClose} label="显示设置" side="right" className="settings-sheet" testId="settings-sheet">
      <div className="settings">
        <div className="settings-head">
          <div>
            <span className="kicker">DISPLAY ORDERS / 显示设置</span>
            <h2>显示设置</h2>
          </div>
          <Seal tone="ink" size="xs" rotate={-3}>
            访客可改
          </Seal>
        </div>

        <div className="settings-body">
          <section className="settings-group" aria-labelledby="settings-skin">
            <div className="settings-group-title">
              <span id="settings-skin">外观</span>
              <span className="kicker">SKIN</span>
            </div>
            <div className="choice-row" role="group" aria-labelledby="settings-skin">
              {SKIN_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  className="choice"
                  aria-pressed={visitorSkin === choice.value}
                  title={choice.hint}
                  onClick={() => onSkin(choice.value)}
                >
                  <i className="choice-dot" aria-hidden="true" />
                  {choice.label}
                </button>
              ))}
            </div>
            <p className="settings-note">
              站长默认：{siteDefaultSkin === "night" ? "夜战" : siteDefaultSkin === "paper" ? "晨图" : "跟随系统"}。你选的只存在这台设备上。
            </p>
          </section>

          <section className="settings-group" aria-labelledby="settings-motion">
            <div className="settings-group-title">
              <span id="settings-motion">动效</span>
              <span className="kicker">MOTION</span>
            </div>
            <div className="choice-row" role="group" aria-labelledby="settings-motion">
              {MOTION_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  className="choice"
                  aria-pressed={visitorMotion === choice.value}
                  title={choice.hint}
                  onClick={() => onMotion(choice.value)}
                >
                  <i className="choice-dot" aria-hidden="true" />
                  {choice.label}
                </button>
              ))}
            </div>
            <p className="settings-note">站长默认：{siteDefaultMotion === "full" ? "完整" : siteDefaultMotion === "calm" ? "克制" : "跟随系统"}。</p>
          </section>

          <section className="settings-group" aria-labelledby="settings-site">
            <div className="settings-group-title">
              <span id="settings-site">指挥所设置</span>
              <span className="kicker">SITE ORDERS</span>
            </div>
            <p className="settings-note">
              默认视图、指挥中枢、延迟线路、隐私模式由站长在 hub 后台「主题设置」里管理，改完对访客即时生效。
              当前：指挥中枢 {hubNode ? `「${hubNode}」` : "未指定"}；隐私模式 {privacyOn ? "已开启" : "关闭"}。
            </p>
            <div className="choice-row">
              <button type="button" className="btn" data-size="sm" onClick={onRefreshLink}>
                重新联络
              </button>
            </div>
            <p className="settings-note">链路看起来停了（STALE / LOST）时按一下：立刻补拉一帧并重连。</p>
          </section>

          <section className="settings-group">
            <div className="choice-row">
              <button type="button" className="btn" data-size="sm" onClick={onReset}>
                恢复跟随站点
              </button>
              <button type="button" className="btn" data-size="sm" onClick={onClose}>
                收起
              </button>
            </div>
          </section>

          <section className="settings-group" aria-labelledby="settings-keys">
            <div className="settings-group-title">
              <span id="settings-keys">快捷键</span>
              <span className="kicker">KEYS</span>
            </div>
            <dl className="settings-keys">
              <dt>
                <kbd className="kbd">1</kbd>–<kbd className="kbd">4</kbd>
              </dt>
              <dd>切换 沙盘 / 编成 / 花名册 / 战报</dd>
              <dt>
                <kbd className="kbd">R</kbd>
              </dt>
              <dd>发起点名</dd>
              <dt>
                <kbd className="kbd">/</kbd>
              </dt>
              <dd>聚焦搜索</dd>
              <dt>
                <kbd className="kbd">Esc</kbd>
              </dt>
              <dd>关闭档案 / 取消选中 / 收起点名结果</dd>
              <dt>
                <kbd className="kbd">Enter</kbd>
              </dt>
              <dd>选中图钉后再按一次 = 调阅档案</dd>
            </dl>
          </section>

          <div className="settings-about">
            <p>
              {THEME_NAME} {THEME_VERSION} · 极简探针主题 · 值守 {siteName}
            </p>
            <p>
              <a href={THEME_URL} target="_blank" rel="noreferrer">
                {THEME_URL.replace(/^https:\/\//, "")}
              </a>
            </p>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
