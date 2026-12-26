import type { ReactNode } from 'react'

const CALLOUT_STYLES = {
  note: {
    box: 'border-border bg-muted',
    title: 'text-foreground',
  },
  info: {
    box: 'border-transparent bg-[light-dark(#eef4ff,#11203a)]',
    title: 'text-[light-dark(#1d4ed8,#60a5fa)]',
  },
  tip: {
    box: 'border-transparent bg-[light-dark(#e9f5ee,#0f261b)]',
    title: 'text-[light-dark(#146c43,#34d399)]',
  },
  warning: {
    box: 'border-transparent bg-[light-dark(#fef6e4,#30220b)]',
    title: 'text-[light-dark(#9a4d04,#fbbf24)]',
  },
  danger: {
    box: 'border-transparent bg-[light-dark(#fef1f2,#311519)]',
    title: 'text-destructive',
  },
} as const

export function Callout({
  type = 'note',
  title,
  children,
}: {
  type?: 'note' | 'tip' | 'info' | 'warning' | 'danger'
  title?: string
  children?: ReactNode
}) {
  const kind = type in CALLOUT_STYLES ? type : 'note'
  const label =
    title ||
    (kind === 'tip'
      ? 'Tip'
      : kind === 'warning'
        ? 'Warning'
        : kind === 'danger'
          ? 'Caution'
          : kind === 'info'
            ? 'Info'
            : 'Note')
  const style = CALLOUT_STYLES[kind]
  return (
    <aside
      className={`my-[18px] rounded-[var(--radius,12px)] border px-4 py-3.5 ${style.box}`}
      role="note"
    >
      <div className={`mb-1 text-[13px] font-semibold ${style.title}`}>{label}</div>
      <div className="text-sm leading-[1.55] text-muted-foreground [&_p:last-child]:mb-0">
        {children}
      </div>
    </aside>
  )
}

export function Cards({ children }: { children?: ReactNode }) {
  return (
    <div className="my-5 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">{children}</div>
  )
}

export function Card({
  title,
  description,
  href,
  children,
}: {
  title: string
  description?: string
  href?: string
  children?: ReactNode
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold">{title}</span>
        {href ? (
          <svg
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="shrink-0 text-muted-foreground"
          >
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
        ) : null}
      </div>
      {description ? (
        <p className="m-0 text-[13.5px] leading-[1.45] text-muted-foreground">{description}</p>
      ) : null}
      {children ? <div>{children}</div> : null}
    </>
  )
  const baseClass =
    'flex flex-col gap-1.5 rounded-[var(--radius,12px)] border border-border bg-card p-4 text-foreground no-underline'
  if (href) {
    return (
      <a className={`${baseClass} hover:border-input hover:bg-muted`} href={href}>
        {inner}
      </a>
    )
  }
  return <div className={baseClass}>{inner}</div>
}

export function Steps({ children }: { children?: ReactNode }) {
  return (
    <div className="my-5 flex flex-col gap-[18px] border-s border-border ps-5 [counter-reset:doc-step]">
      {children}
    </div>
  )
}

export function Step({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="relative [counter-increment:doc-step] before:absolute before:top-0 before:-left-8 before:inline-flex before:h-6 before:w-6 before:items-center before:justify-center before:rounded-full before:border before:border-input before:bg-muted before:text-xs before:font-semibold before:tabular-nums before:text-foreground before:[content:counter(doc-step)]">
      {title ? <div className="mb-1 text-[15px] font-semibold">{title}</div> : null}
      <div>{children}</div>
    </div>
  )
}

export const DOCS_INLINE_BADGE_CLASS =
  'inline-flex items-center rounded-full border border-border bg-muted px-[7px] py-px text-[11.5px] font-semibold text-muted-foreground'

export function Badge({ children }: { children?: ReactNode }) {
  return <span className={DOCS_INLINE_BADGE_CLASS}>{children}</span>
}

export const docsMarkdownComponents = {
  Callout,
  Notice: Callout,
  Cards,
  Card,
  Steps,
  Step,
  Badge,
}
