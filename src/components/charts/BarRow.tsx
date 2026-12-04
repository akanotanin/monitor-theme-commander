/**
 * 单条横条：标签 + 数值 + 一条 1px 轨道上的填充 + 可选的配额占用条。
 *
 * 战报的「配额与流量 Top 5」和将来任何排行都用它；颜色只走 token。
 */
import { TONE_COLOR, clamp, type ChartTone } from "./chartUtils.ts"

export interface BarRowDatum {
  /** 稳定键（点击回调用）。 */
  id: string
  label: string
  valueText: string
  /** 条形占轨道比例 0–1（调用方按 Top N 的最大值归一）。 */
  fraction: number
  tone?: ChartTone
  /** 配额占用百分比 0–100+；null = 不画配额条（未设配额）。 */
  quota?: number | null
  quotaText?: string
  title?: string
}

export interface BarRowProps {
  datum: BarRowDatum
  onActivate?: (id: string) => void
}

export function BarRow({ datum, onActivate }: BarRowProps) {
  const body = (
    <>
      <span className="bar-row-head">
        <span className="bar-row-label">{datum.label}</span>
        <span className="bar-row-value tnum">{datum.valueText}</span>
      </span>
      <span className="bar-row-track" aria-hidden="true">
        <i
          style={{
            width: `${clamp(datum.fraction, 0, 1) * 100}%`,
            background: TONE_COLOR[datum.tone ?? "brass"],
          }}
        />
      </span>
      {datum.quota == null ? null : (
        <span className="bar-row-quota">
          <span className="bar-row-quota-label">{datum.quotaText ?? `配额占用 ${Math.round(datum.quota)}%`}</span>
          <span className="bar-row-quota-track" aria-hidden="true">
            <i
              style={{
                width: `${clamp(datum.quota, 0, 100)}%`,
                background: datum.quota >= 90 ? "var(--alert)" : datum.quota >= 75 ? "var(--warn)" : "var(--brass)",
              }}
            />
          </span>
        </span>
      )}
    </>
  )

  if (onActivate) {
    return (
      <button type="button" className="bar-row bar-row-action" onClick={() => onActivate(datum.id)} title={datum.title}>
        {body}
      </button>
    )
  }
  return (
    <div className="bar-row" title={datum.title}>
      {body}
    </div>
  )
}
