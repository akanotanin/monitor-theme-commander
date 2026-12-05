/** 极小的 class 名拼接器：避免为一行三元表达式引一个依赖。 */
export type ClassPart = string | false | null | undefined

export function cx(...parts: ClassPart[]): string {
  let out = ""
  for (const part of parts) {
    if (!part) continue
    out = out ? `${out} ${part}` : part
  }
  return out
}

/** 键盘事件是否发生在输入控件里（全局快捷键要先让路给输入）。 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  return target.isContentEditable
}
