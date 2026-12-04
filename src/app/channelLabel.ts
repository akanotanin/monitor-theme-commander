/**
 * 链路状态的语言：顶栏、战况条、读屏播报共用一份映射。
 * 英文用大写军用标记，中文用一句话说明（指挥的人不关心 TCP 细节，只关心「还在不在」）。
 */
import type { Channel } from "../lib/live.ts"

export const CHANNEL_LATIN: Record<Channel, string> = {
  connecting: "SYNC",
  live: "LIVE",
  poll: "POLL",
  stale: "STALE",
  lost: "LOST",
  closed: "CLOSED",
}

export const CHANNEL_ZH: Record<Channel, string> = {
  connecting: "建立中",
  live: "实时联通",
  poll: "轮询降级",
  stale: "数据停滞",
  lost: "链路丢失",
  closed: "指挥链路关闭",
}

/** 读屏播报用的一句话（只在状态迁移时播报，不随每帧重复）。 */
export function channelAnnouncement(channel: Channel): string | null {
  switch (channel) {
    case "live":
      return "指挥链路已恢复实时"
    case "poll":
      return "实时推送不可用，已切换轮询"
    case "stale":
      return "遥测停滞，正在等待下一帧"
    case "lost":
      return "指挥链路丢失，正在重连"
    case "closed":
      return "指挥链路已被关闭"
    default:
      return null
  }
}
