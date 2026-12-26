import { useEffect, useRef, useState } from 'react'
import { cn, type HostProps } from '../../lib/utils'

export type RollingNumberProps = Omit<HostProps<'span'>, 'children'> & {
  /** Numeric value to display and roll smoothly when updated. */
  value: number
  /** Optional custom formatter (e.g. `Intl.NumberFormat`). */
  format?: (value: number) => string
  /** Optional prefix rendered before the formatted digits (e.g. `$`). */
  prefix?: string
  /** Optional suffix rendered after the formatted digits (e.g. `/mo`). */
  suffix?: string
}

/**
 * Directional odometer counter for live KPIs, totals, timers, and scores.
 * Uses `tabular-nums` so layout width stays rock-solid while values roll,
 * and clips overflow only during the brief roll transition so 200% Dynamic Type never clips at rest.
 */
export function RollingNumber({
  value,
  format,
  prefix,
  suffix,
  className,
  ...props
}: RollingNumberProps) {
  const prevValueRef = useRef(value)
  const [roll, setRoll] = useState<{ direction: 'up' | 'down' | null; tick: number }>({
    direction: null,
    tick: 0,
  })

  useEffect(() => {
    const previous = prevValueRef.current
    if (previous === value) return
    prevValueRef.current = value
    setRoll((current) => ({
      direction: value > previous ? 'up' : 'down',
      tick: current.tick + 1,
    }))
    const timer = setTimeout(() => {
      setRoll((current) => (current.direction ? { ...current, direction: null } : current))
    }, 220)
    return () => clearTimeout(timer)
  }, [value])

  const formatted = format ? format(value) : String(value)

  return (
    <span
      className={cn(
        'inline-flex items-baseline tabular-nums',
        roll.direction && 'overflow-hidden',
        className,
      )}
      {...props}
    >
      {prefix ? <span>{prefix}</span> : null}
      <span
        key={roll.tick}
        className={cn(
          'inline-block',
          roll.direction === 'up' && 'animate-digit-roll-up',
          roll.direction === 'down' && 'animate-digit-roll-down',
        )}
      >
        {formatted}
      </span>
      {suffix ? <span>{suffix}</span> : null}
    </span>
  )
}
