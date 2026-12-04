/**
 * 手写图标集：只有指挥所用得上的十几个符号，统一 16×16 视框 + currentColor 描边。
 * 引图标库会把几千个用不到的图标塞进包里，这套主题不需要。
 */
import type { SVGProps } from "react"

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function Icon({ size = 16, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

/** 罗盘星徽记：与 favicon 同源。 */
export function Sigil({ size = 26, ...rest }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" {...rest}>
      <circle cx="16" cy="16" r="14" stroke="currentColor" strokeOpacity="0.28" />
      <circle cx="16" cy="16" r="10.5" stroke="currentColor" strokeOpacity="0.16" />
      <path d="M16 2.6 18.4 13.6 29.4 16 18.4 18.4 16 29.4 13.6 18.4 2.6 16 13.6 13.6Z" fill="currentColor" />
      <circle cx="16" cy="16" r="1.6" fill="var(--bg, #0a0d0a)" />
      <g stroke="currentColor" strokeWidth="1.2" opacity="0.7">
        <path d="M16 0.8v2.6M16 28.6v2.6M0.8 16h2.6M28.6 16h2.6" />
      </g>
    </svg>
  )
}

export function Gear(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2.4" />
      <path d="M8 1.6v2.1M8 12.3v2.1M14.4 8h-2.1M3.7 8H1.6M12.5 3.5l-1.5 1.5M5 11l-1.5 1.5M12.5 12.5 11 11M5 5 3.5 3.5" />
    </Icon>
  )
}

export function Search(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="7" cy="7" r="4.4" />
      <path d="m10.4 10.4 3.4 3.4" />
    </Icon>
  )
}

export function Close(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
    </Icon>
  )
}

export function Plus(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 3v10M3 8h10" />
    </Icon>
  )
}

export function Minus(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 8h10" />
    </Icon>
  )
}

export function Target(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.2" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
      <path d="M8 0.8v2.4M8 12.8v2.4M0.8 8h2.4M12.8 8h2.4" />
    </Icon>
  )
}

export function Flag(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.6 14V2.2M3.6 2.6h8.6l-1.9 2.9 1.9 2.9H3.6" />
    </Icon>
  )
}

export function Chevron({ dir = "down", ...props }: IconProps & { dir?: "down" | "up" | "left" | "right" }) {
  const rotate = dir === "up" ? 180 : dir === "left" ? 90 : dir === "right" ? -90 : 0
  return (
    <Icon {...props} style={{ transform: `rotate(${rotate}deg)`, ...((props as { style?: object }).style ?? {}) }}>
      <path d="m3.5 6 4.5 4.5L12.5 6" />
    </Icon>
  )
}

export function AlertTriangle(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.2 14.6 13.4H1.4Z" />
      <path d="M8 6.2v3" />
      <circle cx="8" cy="11.3" r="0.55" fill="currentColor" stroke="none" />
    </Icon>
  )
}

export function ArrowRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 8h10.4M8.8 3.9 12.9 8l-4.1 4.1" />
    </Icon>
  )
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.4 9.6a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-1 1" />
      <path d="M9.6 6.4a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l1-1" />
    </Icon>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.4V8l2.4 1.6" />
    </Icon>
  )
}

/** 沙盘图钉的形状变体（在 Pin 组件里直接用 SVG，不再二次封装）。 */
export function Star(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m8 1.4 1.9 4.2 4.6.5-3.4 3.2.9 4.6L8 11.7 4 13.9l.9-4.6L1.5 6.1l4.6-.5Z" />
    </Icon>
  )
}

export function PinCross(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 1.5v4M8 10.5v4M1.5 8h4M10.5 8h4" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </Icon>
  )
}

export function ListIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 4h10M3 8h10M3 12h10" />
    </Icon>
  )
}
