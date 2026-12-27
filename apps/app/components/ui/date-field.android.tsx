import { Button as OneButton, type DateField as OneDateField } from 'one/ui'
import { useState, type ComponentProps } from 'react'
import { cn } from '../../lib/utils'
import { Button } from './button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './dialog'

export type DateFieldProps = ComponentProps<typeof OneDateField>

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function isDayDisabled(year: number, month: number, day: number, min?: Date, max?: Date): boolean {
  const ts = new Date(year, month, day).getTime()
  if (min && !Number.isNaN(min.getTime()) && ts < startOfDay(min)) return true
  if (max && !Number.isNaN(max.getTime()) && ts > startOfDay(max)) return true
  return false
}

function formatDisplay(date: Date | null, type: DateFieldProps['type']): string {
  if (!date || Number.isNaN(date.getTime())) {
    if (type === 'time') return 'Select time'
    if (type === 'datetime-local') return 'Select date & time'
    return 'Select date'
  }
  if (type === 'time') {
    return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date)
  }
  if (type === 'datetime-local') {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      date,
    )
  }
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
}

function formatMonthYear(year: number, month: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(
    new Date(year, month, 1),
  )
}

export function DateField({
  type = 'date',
  value,
  defaultValue = null,
  onValueChange,
  min,
  max,
  disabled,
  readOnly,
  className,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  id,
}: DateFieldProps) {
  const [uncontrolled, setUncontrolled] = useState<Date | null>(defaultValue ?? null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Date>(() => value ?? defaultValue ?? new Date())
  const [viewYear, setViewYear] = useState(() => draft.getFullYear())
  const [viewMonth, setViewMonth] = useState(() => draft.getMonth())

  const current = value !== undefined ? value : uncontrolled
  const resolvedClass =
    typeof className === 'function'
      ? className({
          disabled: Boolean(disabled),
          readOnly: Boolean(readOnly),
          required: false,
          focused: open,
          filled: current !== null,
        })
      : className

  const commit = (next: Date) => {
    let canceled = false
    onValueChange?.(next, {
      reason: 'input',
      event: undefined,
      cancel: () => {
        canceled = true
      },
      get canceled() {
        return canceled
      },
    })
    if (!canceled && value === undefined) setUncontrolled(next)
  }

  const openPicker = () => {
    if (disabled || readOnly) return
    const seed =
      current && !Number.isNaN(current.getTime()) ? new Date(current.getTime()) : new Date()
    setDraft(seed)
    setViewYear(seed.getFullYear())
    setViewMonth(seed.getMonth())
    setOpen(true)
  }

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  const adjustTime = (field: 'hour' | 'minute', delta: number) => {
    setDraft((prev) => {
      const next = new Date(prev.getTime())
      if (field === 'hour') next.setHours((prev.getHours() + delta + 24) % 24)
      else next.setMinutes((prev.getMinutes() + delta + 60) % 60)
      next.setSeconds(0, 0)
      return next
    })
  }

  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay()
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const showCalendar = type !== 'time'
  const showTime = type === 'time' || type === 'datetime-local'

  return (
    <>
      <OneButton
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        onClick={openPicker}
        className={cn(
          'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left text-sm text-foreground tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-[invalid=true]:border-destructive motion-reduce:transition-none',
          !current && 'text-muted-foreground',
          resolvedClass,
        )}
      >
        <span className="truncate">{formatDisplay(current, type)}</span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className="shrink-0 text-muted-foreground"
        >
          {type === 'time' ? (
            <>
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M8 4.75V8l2.25 1.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <rect
                x="2.25"
                y="3.25"
                width="11.5"
                height="10.5"
                rx="1.75"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <path
                d="M5.25 1.75v2.5M10.75 1.75v2.5M2.25 6.5h11.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </>
          )}
        </svg>
      </OneButton>

      <Dialog open={open} onOpenChange={setOpen} presentation="sheet">
        <DialogContent showCloseButton={false}>
          <DialogHeader className="pr-0">
            <DialogTitle>
              {type === 'time'
                ? 'Select time'
                : type === 'datetime-local'
                  ? 'Select date & time'
                  : 'Select date'}
            </DialogTitle>
          </DialogHeader>

          {showCalendar ? (
            <div className="flex flex-col gap-3">
              <div dir="ltr" className="flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Previous month"
                  onClick={() => shiftMonth(-1)}
                >
                  ‹
                </Button>
                <span className="text-sm font-medium text-foreground">
                  {formatMonthYear(viewYear, viewMonth)}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Next month"
                  onClick={() => shiftMonth(1)}
                >
                  ›
                </Button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center">
                {WEEKDAYS.map((wd, idx) => (
                  <span
                    key={`${wd}-${idx}`}
                    className="py-1 text-xs font-medium text-muted-foreground"
                  >
                    {wd}
                  </span>
                ))}
                {Array.from({ length: firstWeekday }, (_, idx) => (
                  <span key={`pad-${idx}`} aria-hidden="true" />
                ))}
                {Array.from({ length: daysInMonth }, (_, idx) => {
                  const day = idx + 1
                  const selected =
                    draft.getFullYear() === viewYear &&
                    draft.getMonth() === viewMonth &&
                    draft.getDate() === day
                  const dayDisabled = isDayDisabled(viewYear, viewMonth, day, min, max)
                  return (
                    <OneButton
                      key={day}
                      disabled={dayDisabled}
                      aria-pressed={selected}
                      onClick={() =>
                        setDraft((prev) => {
                          const next = new Date(prev.getTime())
                          next.setFullYear(viewYear, viewMonth, day)
                          return next
                        })
                      }
                      className={cn(
                        'mx-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border-0 text-sm tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none',
                        selected
                          ? 'bg-primary font-semibold text-primary-foreground'
                          : 'bg-transparent text-foreground hover:bg-accent',
                      )}
                    >
                      {day}
                    </OneButton>
                  )
                })}
              </div>
            </div>
          ) : null}

          {showTime ? (
            <div className="flex items-center justify-center gap-4 py-2">
              <div className="flex flex-col items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Increase hour"
                  onClick={() => adjustTime('hour', 1)}
                >
                  +
                </Button>
                <span className="text-lg font-semibold text-foreground tabular-nums">
                  {String(draft.getHours()).padStart(2, '0')}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Decrease hour"
                  onClick={() => adjustTime('hour', -1)}
                >
                  −
                </Button>
              </div>
              <span className="text-lg font-semibold text-muted-foreground">:</span>
              <div className="flex flex-col items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Increase minute"
                  onClick={() => adjustTime('minute', 5)}
                >
                  +
                </Button>
                <span className="text-lg font-semibold text-foreground tabular-nums">
                  {String(draft.getMinutes()).padStart(2, '0')}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Decrease minute"
                  onClick={() => adjustTime('minute', -5)}
                >
                  −
                </Button>
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setOpen(false)
                commit(draft)
              }}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
