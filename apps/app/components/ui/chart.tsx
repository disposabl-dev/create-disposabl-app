import { useState, type ReactNode } from 'react'
import { cn, type HostProps } from '../../lib/utils'

export type ChartTone = 'primary' | 'info' | 'success' | 'warning' | 'destructive' | 'muted'

const TONE_TEXT_CLASSES: Record<ChartTone, string> = {
  primary: 'text-primary',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground',
}

const TONE_BG_CLASSES: Record<ChartTone, string> = {
  primary: 'bg-primary',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  muted: 'bg-muted-foreground',
}

export const CHART_TONES: readonly ChartTone[] = [
  'primary',
  'info',
  'success',
  'warning',
  'destructive',
]

function resolveTone(tone: ChartTone | undefined, index: number): ChartTone {
  return tone ?? CHART_TONES[index % CHART_TONES.length]!
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0
}

function niceStep(roughStep: number): number {
  if (!Number.isFinite(roughStep) || roughStep <= 0) return 1
  const exponent = Math.floor(Math.log10(roughStep))
  const fraction = roughStep / 10 ** exponent
  let niceFraction: number
  if (fraction <= 1) niceFraction = 1
  else if (fraction <= 2) niceFraction = 2
  else if (fraction <= 2.5) niceFraction = 2.5
  else if (fraction <= 5) niceFraction = 5
  else niceFraction = 10
  return niceFraction * 10 ** exponent
}

export type ChartScale = {
  min: number
  max: number
  ticks: number[]
}

/**
 * Computes clean, evenly spaced axis bounds and tick values ("nice numbers")
 * across positive, negative, zero, constant, or empty value sets.
 */
export function computeScale(
  values: readonly number[],
  { ticks = 4, includeZero = true }: { ticks?: number; includeZero?: boolean } = {},
): ChartScale {
  const safeCount = Math.max(2, Math.floor(ticks))
  const finite = values.filter((v) => Number.isFinite(v))
  if (finite.length === 0) {
    return { min: 0, max: 1, ticks: [0, 1] }
  }

  let rawMin = Math.min(...finite)
  let rawMax = Math.max(...finite)
  if (includeZero) {
    rawMin = Math.min(0, rawMin)
    rawMax = Math.max(0, rawMax)
  }

  if (rawMin === rawMax) {
    if (rawMax === 0) return { min: 0, max: 1, ticks: [0, 1] }
    const pad = Math.abs(rawMax) * 0.25 || 1
    rawMin = includeZero && rawMax > 0 ? 0 : rawMin - pad
    rawMax = includeZero && rawMax < 0 ? 0 : rawMax + pad
  }

  const step = niceStep((rawMax - rawMin) / (safeCount - 1))
  const min = Math.floor(rawMin / step) * step
  const max = Math.ceil(rawMax / step) * step
  const precision = Math.max(0, Math.ceil(-Math.log10(step)) + 1)
  const round = (n: number) => {
    const rounded = Number(n.toFixed(precision))
    return Object.is(rounded, -0) ? 0 : rounded
  }

  const out: number[] = []
  const steps = Math.max(1, Math.round((max - min) / step))
  for (let i = 0; i <= steps; i++) {
    out.push(round(min + i * step))
  }
  return { min: out[0]!, max: out[out.length - 1]!, ticks: out }
}

export type ChartPoint = { x: number; y: number }

/** Builds an honest straight-segment SVG polyline path (`M x y L x y ...`). */
export function buildLinePath(points: ReadonlyArray<ChartPoint>): string {
  if (points.length === 0) return ''
  return points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
    .join(' ')
}

/** Builds a closed SVG area path anchored cleanly to `baselineY`. */
export function buildAreaPath(points: ReadonlyArray<ChartPoint>, baselineY: number): string {
  if (points.length === 0) return ''
  const line = buildLinePath(points)
  const first = points[0]!
  const last = points[points.length - 1]!
  return `${line} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${first.x.toFixed(2)} ${baselineY.toFixed(2)} Z`
}

export type DonutArc = {
  index: number
  share: number
  length: number
  offset: number
  empty: boolean
}

/**
 * Computes stroke-dasharray lengths and offsets for a circular SVG ring with
 * optional air gaps between positive slices.
 */
export function buildDonutArcs(
  segments: ReadonlyArray<{ value: number }>,
  radius: number,
  gapDegrees = 4,
): DonutArc[] {
  const circumference = 2 * Math.PI * Math.max(1, radius)
  const sanitized = segments.map((s) => Math.max(0, finiteOrZero(s.value)))
  const total = sanitized.reduce((sum, v) => sum + v, 0)
  if (total <= 0) {
    return segments.map((_, index) => ({
      index,
      share: 0,
      length: 0,
      offset: 0,
      empty: true,
    }))
  }

  const positiveCount = sanitized.filter((v) => v > 0).length
  const effectiveGapDeg = positiveCount > 1 ? Math.max(0, Math.min(gapDegrees, 18)) : 0
  const gapLen = (effectiveGapDeg / 360) * circumference
  let cursor = 0

  return sanitized.map((val, index) => {
    const share = val / total
    const rawLen = share * circumference
    if (rawLen <= 0) {
      return { index, share: 0, length: 0, offset: -cursor, empty: true }
    }
    const visibleLen = Math.max(1.5, rawLen - gapLen)
    const arc: DonutArc = {
      index,
      share,
      length: visibleLen,
      offset: -(cursor + gapLen / 2),
      empty: false,
    }
    cursor += rawLen
    return arc
  })
}

/** Quantizes numeric heatmap activity counts into 5 discrete intensity tiers (`0..4`). */
export function computeHeatmapLevels(cells: ReadonlyArray<{ value: number }>): number[] {
  const sanitized = cells.map((c) => Math.max(0, finiteOrZero(c.value)))
  const max = sanitized.reduce((acc, v) => Math.max(acc, v), 0)
  if (max <= 0) return sanitized.map(() => 0)
  return sanitized.map((v) => {
    if (v <= 0) return 0
    const ratio = v / max
    if (ratio <= 0.25) return 1
    if (ratio <= 0.5) return 2
    if (ratio <= 0.75) return 3
    return 4
  })
}

function defaultFormatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

export type ChartLegendItem = {
  label: string
  tone?: ChartTone
}

export type ChartFrameProps = HostProps<'section'> & {
  /** Name the measure (e.g. "Weekly active users"), not the chart type. */
  title: string
  /** Optional primary or currently selected metric readout. */
  value?: ReactNode
  /** Optional secondary context line (e.g. selected period or comparison). */
  detail?: ReactNode
  /** Optional inline series key integrated into the header. */
  legend?: readonly ChartLegendItem[]
  children: ReactNode
}

/** Shared accessible chart wrapper with measure header, tabular readout, and inline legend. */
export function ChartFrame({
  title,
  value,
  detail,
  legend,
  className,
  children,
  ...props
}: ChartFrameProps) {
  return (
    <section className={cn('flex flex-col gap-4', className)} {...props}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-sm font-medium text-muted-foreground">{title}</h3>
          {value !== undefined ? (
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {value}
              </span>
              {detail ? (
                <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>
              ) : null}
            </div>
          ) : detail ? (
            <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>
          ) : null}
        </div>
        {legend && legend.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            {legend.map((item, idx) => (
              <span
                key={`${item.label}-${idx}`}
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    TONE_BG_CLASSES[resolveTone(item.tone, idx)],
                  )}
                />
                <span>{item.label}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  )
}

export type ChartDatum = {
  label: string
  value: number
  tone?: ChartTone
}

export type BarChartProps = HostProps<'section'> & {
  title: string
  data: readonly ChartDatum[]
  tone?: ChartTone
  formatValue?: (value: number) => string
  target?: { value: number; label?: string }
  emptyMessage?: string
}

/**
 * One-portable pure-SVG bar chart with hairline gridlines, nice-number Y ticks,
 * optional target reference line, and tap-to-inspect selection.
 */
export function BarChart({
  title,
  data,
  tone = 'primary',
  formatValue = defaultFormatNumber,
  target,
  emptyMessage = 'No data available yet.',
  className,
  ...props
}: BarChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const activeIndex = selectedIndex !== null && selectedIndex < data.length ? selectedIndex : null

  if (data.length === 0) {
    return (
      <ChartFrame title={title} className={className} {...props}>
        <p className="m-0 py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      </ChartFrame>
    )
  }

  const values = data.map((d) => finiteOrZero(d.value))
  const scaleValues = target ? [...values, finiteOrZero(target.value)] : values
  const scale = computeScale(scaleValues, { ticks: 4, includeZero: true })
  const span = scale.max - scale.min || 1

  const vbW = 480
  const vbH = 180
  const padX = 0
  const padY = 8
  const plotW = vbW - padX * 2
  const plotH = vbH - padY * 2

  const yFor = (v: number) => padY + plotH - ((finiteOrZero(v) - scale.min) / span) * plotH
  const baselineY = yFor(Math.max(scale.min, Math.min(0, scale.max)))
  const slotW = plotW / data.length
  const barW = Math.max(8, Math.min(40, slotW * 0.58))
  const labelStep = data.length > 7 ? Math.ceil(data.length / 6) : 1
  const descendingTicks = [...scale.ticks].reverse()

  const total = values.reduce((sum, v) => sum + v, 0)
  const activeDatum = activeIndex !== null ? data[activeIndex] : null
  const legend: ChartLegendItem[] | undefined = target
    ? [{ label: target.label ?? `Target ${formatValue(target.value)}`, tone: 'warning' }]
    : undefined

  return (
    <ChartFrame
      title={title}
      value={activeDatum ? formatValue(finiteOrZero(activeDatum.value)) : formatValue(total)}
      detail={activeDatum ? activeDatum.label : `${data.length} periods`}
      legend={legend}
      className={className}
      {...props}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-stretch gap-2.5">
          <div
            aria-hidden="true"
            className="flex w-12 shrink-0 flex-col justify-between py-1 text-end text-xs leading-tight text-muted-foreground tabular-nums"
          >
            {descendingTicks.map((tick) => (
              <span key={tick}>{formatValue(tick)}</span>
            ))}
          </div>

          <svg
            viewBox={`0 0 ${vbW} ${vbH}`}
            role="img"
            aria-label={`${title} bar chart`}
            className="block h-auto min-w-0 flex-1 select-none"
          >
            {scale.ticks.map((tick) => {
              const y = yFor(tick)
              return (
                <line
                  key={tick}
                  x1={padX}
                  x2={vbW - padX}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeWidth="1"
                  className="text-border"
                />
              )
            })}

            {target ? (
              <line
                x1={padX}
                x2={vbW - padX}
                y1={yFor(target.value)}
                y2={yFor(target.value)}
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="4 4"
                className="text-warning"
              />
            ) : null}

            {data.map((datum, idx) => {
              const val = finiteOrZero(datum.value)
              const cx = padX + idx * slotW + slotW / 2
              const valY = yFor(val)
              const topY = Math.min(valY, baselineY)
              const height = Math.max(2, Math.abs(baselineY - valY))
              const barTone = datum.tone ?? tone
              const isSelected = activeIndex === idx
              const dimmed = activeIndex !== null && !isSelected

              return (
                <rect
                  key={`${datum.label}-${idx}`}
                  x={cx - barW / 2}
                  y={topY}
                  width={barW}
                  height={height}
                  rx="4"
                  fill="currentColor"
                  fillOpacity={dimmed ? 0.28 : 1}
                  onClick={() => setSelectedIndex((prev) => (prev === idx ? null : idx))}
                  className={cn(
                    TONE_TEXT_CLASSES[barTone],
                    'cursor-pointer transition-opacity duration-150 motion-reduce:transition-none',
                  )}
                />
              )
            })}
          </svg>
        </div>

        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="w-12 shrink-0" />
          <div className="flex min-w-0 flex-1 items-center">
            {data.map((datum, idx) => {
              const showLabel = idx === 0 || idx === data.length - 1 || idx % labelStep === 0
              const isSelected = activeIndex === idx
              return (
                <span
                  key={`${datum.label}-${idx}`}
                  className={cn(
                    'min-w-0 flex-1 text-center text-xs leading-tight',
                    isSelected ? 'font-medium text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {showLabel ? datum.label : ''}
                </span>
              )
            })}
          </div>
        </div>
      </div>
    </ChartFrame>
  )
}

export type LineChartSeries = {
  id: string
  label: string
  values: readonly number[]
  tone?: ChartTone
}

export type LineChartProps = HostProps<'section'> & {
  title: string
  labels: readonly string[]
  series: readonly LineChartSeries[]
  showArea?: boolean
  formatValue?: (value: number) => string
  emptyMessage?: string
}

/**
 * One-portable pure-SVG multi-series line chart using honest straight segments,
 * subtle single-series area fill, and tap-to-inspect vertical guide.
 */
export function LineChart({
  title,
  labels,
  series,
  showArea,
  formatValue = defaultFormatNumber,
  emptyMessage = 'No data available yet.',
  className,
  ...props
}: LineChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const count = labels.length
  const activeIndex = selectedIndex !== null && selectedIndex < count ? selectedIndex : null

  if (count === 0 || series.length === 0) {
    return (
      <ChartFrame title={title} className={className} {...props}>
        <p className="m-0 py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      </ChartFrame>
    )
  }

  const allValues = series.flatMap((s) => s.values.slice(0, count).map(finiteOrZero))
  const scale = computeScale(allValues, { ticks: 4, includeZero: true })
  const span = scale.max - scale.min || 1

  const vbW = 480
  const vbH = 180
  const padX = 8
  const padY = 8
  const plotW = vbW - padX * 2
  const plotH = vbH - padY * 2

  const xFor = (idx: number) =>
    count === 1 ? padX + plotW / 2 : padX + (idx / (count - 1)) * plotW
  const yFor = (v: number) => padY + plotH - ((finiteOrZero(v) - scale.min) / span) * plotH
  const baselineY = padY + plotH
  const shouldFillArea = showArea ?? series.length === 1
  const descendingTicks = [...scale.ticks].reverse()
  const axisLabelIndices =
    count <= 5 ? labels.map((_, i) => i) : [0, Math.floor((count - 1) / 2), count - 1]

  const primarySeries = series[0]!
  const readoutIdx = activeIndex ?? count - 1
  const primaryVal = finiteOrZero(primarySeries.values[readoutIdx] ?? 0)
  const readoutDetail =
    series.length > 1
      ? `${labels[readoutIdx]} (${series.map((s) => `${s.label} ${formatValue(finiteOrZero(s.values[readoutIdx] ?? 0))}`).join(', ')})`
      : labels[readoutIdx]

  return (
    <ChartFrame
      title={title}
      value={formatValue(primaryVal)}
      detail={readoutDetail}
      legend={
        series.length > 1
          ? series.map((s, idx) => ({ label: s.label, tone: resolveTone(s.tone, idx) }))
          : undefined
      }
      className={className}
      {...props}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-stretch gap-2.5">
          <div
            aria-hidden="true"
            className="flex w-12 shrink-0 flex-col justify-between py-1 text-end text-xs leading-tight text-muted-foreground tabular-nums"
          >
            {descendingTicks.map((tick) => (
              <span key={tick}>{formatValue(tick)}</span>
            ))}
          </div>

          <svg
            viewBox={`0 0 ${vbW} ${vbH}`}
            role="img"
            aria-label={`${title} line chart`}
            className="block h-auto min-w-0 flex-1 select-none"
          >
            {scale.ticks.map((tick) => {
              const y = yFor(tick)
              return (
                <line
                  key={tick}
                  x1={padX}
                  x2={vbW - padX}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeWidth="1"
                  className="text-border"
                />
              )
            })}

            {activeIndex !== null ? (
              <line
                x1={xFor(activeIndex)}
                x2={xFor(activeIndex)}
                y1={padY}
                y2={baselineY}
                stroke="currentColor"
                strokeWidth="1"
                strokeDasharray="3 3"
                className="text-muted-foreground"
              />
            ) : null}

            {series.map((s, sIdx) => {
              const resolvedTone = resolveTone(s.tone, sIdx)
              const points: ChartPoint[] = labels.map((_, idx) => ({
                x: xFor(idx),
                y: yFor(s.values[idx] ?? 0),
              }))
              const linePath = buildLinePath(points)
              const areaPath = shouldFillArea ? buildAreaPath(points, baselineY) : ''
              const focusPoint = points[readoutIdx]

              return (
                <g key={s.id} className={TONE_TEXT_CLASSES[resolvedTone]}>
                  {shouldFillArea && areaPath ? (
                    <path d={areaPath} fill="currentColor" fillOpacity="0.12" />
                  ) : null}
                  <path
                    d={linePath}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {focusPoint ? (
                    <circle
                      cx={focusPoint.x}
                      cy={focusPoint.y}
                      r="4"
                      fill="currentColor"
                      stroke="var(--background)"
                      strokeWidth="2"
                    />
                  ) : null}
                </g>
              )
            })}

            {labels.map((label, idx) => {
              const cx = xFor(idx)
              const hitW = count === 1 ? plotW : plotW / count
              return (
                <rect
                  key={`${label}-${idx}`}
                  x={Math.max(padX, cx - hitW / 2)}
                  y={padY}
                  width={hitW}
                  height={plotH}
                  fill="transparent"
                  onClick={() => setSelectedIndex((prev) => (prev === idx ? null : idx))}
                  className="cursor-pointer"
                />
              )
            })}
          </svg>
        </div>

        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="w-12 shrink-0" />
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-xs leading-tight text-muted-foreground">
            {axisLabelIndices.map((idx) => (
              <span
                key={`${labels[idx]}-${idx}`}
                className={cn(activeIndex === idx && 'font-medium text-foreground')}
              >
                {labels[idx]}
              </span>
            ))}
          </div>
        </div>
      </div>
    </ChartFrame>
  )
}

export type DonutChartProps = HostProps<'section'> & {
  title: string
  data: readonly ChartDatum[]
  totalLabel?: string
  formatValue?: (value: number) => string
  emptyMessage?: string
}

/**
 * One-portable pure-SVG donut chart with air-gapped rounded slices, centered
 * tabular total readout, and accessible interactive category breakdown rows.
 */
export function DonutChart({
  title,
  data,
  totalLabel = 'Total',
  formatValue = defaultFormatNumber,
  emptyMessage = 'No breakdown data yet.',
  className,
  ...props
}: DonutChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const activeIndex = selectedIndex !== null && selectedIndex < data.length ? selectedIndex : null

  const total = data.reduce((sum, d) => sum + Math.max(0, finiteOrZero(d.value)), 0)
  if (data.length === 0 || total <= 0) {
    return (
      <ChartFrame title={title} className={className} {...props}>
        <p className="m-0 py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      </ChartFrame>
    )
  }

  const size = 176
  const center = size / 2
  const radius = 66
  const strokeWidth = 18
  const circumference = 2 * Math.PI * radius
  const arcs = buildDonutArcs(data, radius, 4)

  const activeDatum = activeIndex !== null ? data[activeIndex] : null
  const activeArc = activeIndex !== null ? arcs[activeIndex] : null
  const centerPrimary = activeDatum
    ? formatValue(Math.max(0, finiteOrZero(activeDatum.value)))
    : formatValue(total)
  const centerSecondary =
    activeDatum && activeArc
      ? `${activeDatum.label} (${Math.round(activeArc.share * 100)}%)`
      : totalLabel

  return (
    <ChartFrame title={title} className={className} {...props}>
      <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
        <div className="relative h-44 w-44 shrink-0">
          <svg
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={`${title} donut chart`}
            className="h-full w-full -rotate-90 select-none"
          >
            <circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              className="text-muted"
            />
            {arcs.map((arc) => {
              if (arc.empty) return null
              const datum = data[arc.index]!
              const resolvedTone = resolveTone(datum.tone, arc.index)
              const dimmed = activeIndex !== null && activeIndex !== arc.index
              return (
                <circle
                  key={`${datum.label}-${arc.index}`}
                  cx={center}
                  cy={center}
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={`${arc.length.toFixed(2)} ${circumference.toFixed(2)}`}
                  strokeDashoffset={arc.offset.toFixed(2)}
                  strokeOpacity={dimmed ? 0.28 : 1}
                  onClick={() =>
                    setSelectedIndex((prev) => (prev === arc.index ? null : arc.index))
                  }
                  className={cn(
                    TONE_TEXT_CLASSES[resolvedTone],
                    'cursor-pointer transition-opacity duration-150 motion-reduce:transition-none',
                  )}
                />
              )
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
            <span className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
              {centerPrimary}
            </span>
            <span className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">
              {centerSecondary}
            </span>
          </div>
        </div>

        <div className="flex w-full min-w-0 flex-1 flex-col divide-y divide-border">
          {data.map((datum, idx) => {
            const arc = arcs[idx]!
            const resolvedTone = resolveTone(datum.tone, idx)
            const isSelected = activeIndex === idx
            return (
              <button
                key={`${datum.label}-${idx}`}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedIndex((prev) => (prev === idx ? null : idx))}
                className={cn(
                  'flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-2 text-start text-sm transition-opacity duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none',
                  activeIndex !== null && !isSelected && 'opacity-50',
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-2.5 w-2.5 shrink-0 rounded-full',
                      TONE_BG_CLASSES[resolvedTone],
                    )}
                  />
                  <span className="text-foreground wrap-anywhere">{datum.label}</span>
                </span>
                <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                  <span className="font-medium text-foreground">
                    {formatValue(Math.max(0, finiteOrZero(datum.value)))}
                  </span>
                  <span className="w-9 text-end text-xs text-muted-foreground">
                    {Math.round(arc.share * 100)}%
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </ChartFrame>
  )
}

export type HeatmapCell = {
  label: string
  value: number
}

export type HeatmapChartProps = HostProps<'section'> & {
  title: string
  cells: readonly HeatmapCell[]
  rows?: number
  tone?: ChartTone
  formatValue?: (value: number) => string
  emptyMessage?: string
}

const HEATMAP_OPACITIES = [0.08, 0.24, 0.46, 0.72, 1] as const

/**
 * One-portable pure-SVG activity heatmap (e.g. daily contribution or habit grid)
 * with 5 semantic intensity tiers and tap-to-inspect cell readout.
 */
export function HeatmapChart({
  title,
  cells,
  rows = 7,
  tone = 'success',
  formatValue = defaultFormatNumber,
  emptyMessage = 'No activity recorded yet.',
  className,
  ...props
}: HeatmapChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const activeIndex = selectedIndex !== null && selectedIndex < cells.length ? selectedIndex : null

  if (cells.length === 0) {
    return (
      <ChartFrame title={title} className={className} {...props}>
        <p className="m-0 py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      </ChartFrame>
    )
  }

  const safeRows = Math.max(1, Math.min(14, Math.floor(rows)))
  const cols = Math.ceil(cells.length / safeRows)
  const levels = computeHeatmapLevels(cells)
  const total = cells.reduce((sum, c) => sum + Math.max(0, finiteOrZero(c.value)), 0)
  const activeCell = activeIndex !== null ? cells[activeIndex] : null

  const tile = 14
  const gap = 4
  const pad = 2
  const vbW = pad * 2 + cols * tile + Math.max(0, cols - 1) * gap
  const vbH = pad * 2 + safeRows * tile + Math.max(0, safeRows - 1) * gap

  return (
    <ChartFrame
      title={title}
      value={
        activeCell ? formatValue(Math.max(0, finiteOrZero(activeCell.value))) : formatValue(total)
      }
      detail={activeCell ? activeCell.label : `${cells.length} days`}
      className={className}
      {...props}
    >
      <div className="flex flex-col gap-2">
        <svg
          viewBox={`0 0 ${vbW} ${vbH}`}
          role="img"
          aria-label={`${title} heatmap`}
          className={cn('block h-auto w-full select-none', TONE_TEXT_CLASSES[tone])}
        >
          {cells.map((cell, idx) => {
            const col = Math.floor(idx / safeRows)
            const row = idx % safeRows
            const x = pad + col * (tile + gap)
            const y = pad + row * (tile + gap)
            const level = levels[idx] ?? 0
            const isSelected = activeIndex === idx

            return (
              <rect
                key={`${cell.label}-${idx}`}
                x={x}
                y={y}
                width={tile}
                height={tile}
                rx="3"
                fill="currentColor"
                fillOpacity={HEATMAP_OPACITIES[level]}
                stroke={isSelected ? 'var(--foreground)' : 'none'}
                strokeWidth={isSelected ? '1.5' : '0'}
                onClick={() => setSelectedIndex((prev) => (prev === idx ? null : idx))}
                className="cursor-pointer"
              />
            )
          })}
        </svg>

        <div className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
          <span>Less</span>
          <svg
            width="66"
            height="10"
            viewBox="0 0 66 10"
            aria-hidden="true"
            className={TONE_TEXT_CLASSES[tone]}
          >
            {HEATMAP_OPACITIES.map((opacity, idx) => (
              <rect
                key={idx}
                x={idx * 14}
                y={0}
                width="10"
                height="10"
                rx="2.5"
                fill="currentColor"
                fillOpacity={opacity}
              />
            ))}
          </svg>
          <span>More</span>
        </div>
      </div>
    </ChartFrame>
  )
}
