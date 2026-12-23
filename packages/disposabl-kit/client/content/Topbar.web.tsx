import type { ReactNode } from 'react'
import { AppLogo } from '../AppLogo'

export const KC_PAGE_CLASS =
  'box-border min-h-dvh bg-background font-sans text-[15px] leading-[1.65] text-foreground wrap-anywhere'
export const KC_BADGE_CLASS =
  'inline-flex h-[22px] items-center whitespace-nowrap rounded-full border border-border bg-muted px-2 text-[11.5px] font-semibold text-muted-foreground'
export const KC_NAV_LINK_CLASS =
  'inline-flex h-8 items-center whitespace-nowrap rounded-full px-[11px] text-[13px] font-medium text-muted-foreground no-underline hover:bg-muted hover:text-foreground'
export const KC_BTN_CLASS =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-3 font-sans text-[12.5px] font-medium text-foreground no-underline hover:border-input hover:bg-muted'
export const KC_BTN_PRIMARY_CLASS =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-transparent bg-primary px-3 font-sans text-[12.5px] font-medium text-primary-foreground no-underline hover:opacity-90 disabled:cursor-default disabled:opacity-55'
export const KC_KBD_CLASS =
  'shrink-0 rounded-[5px] border border-border bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground'
export const KC_HIDE_MOBILE_CLASS = 'max-[860px]:hidden'
export const KC_DRAWER_BACKDROP_CLASS =
  'hidden max-[860px]:fixed max-[860px]:inset-x-0 max-[860px]:top-[58px] max-[860px]:bottom-0 max-[860px]:z-45 max-[860px]:block max-[860px]:bg-black/45'

export const KC_PROSE_CLASS =
  'text-[15.5px] leading-[1.72] text-foreground [&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-[1.75rem] [&_h1]:font-bold [&_h1]:leading-[1.2] [&_h1]:tracking-[-0.03em] [&_h2]:mt-9 [&_h2]:mb-3 [&_h2]:scroll-mt-[76px] [&_h2]:border-t [&_h2]:border-border [&_h2]:pt-3 [&_h2]:text-[1.35rem] [&_h2]:font-semibold [&_h2]:leading-[1.25] [&_h2]:tracking-[-0.025em] [&_h3]:mt-[26px] [&_h3]:mb-2 [&_h3]:scroll-mt-[76px] [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_h3]:tracking-[-0.015em] [&_p]:mt-0 [&_p]:mb-3.5 [&_a]:text-foreground [&_a]:underline [&_a]:decoration-input [&_a]:underline-offset-[3px] [&_a:hover]:decoration-foreground [&_ul]:mt-0 [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-[22px] [&_ol]:mt-0 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-[22px] [&_li]:mb-1.5 [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:border [&_:not(pre)>code]:border-border [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.87em] [&_pre]:my-[18px] [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--radius,12px)] [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted [&_pre]:px-[18px] [&_pre]:py-[15px] [&_pre]:font-mono [&_pre]:text-[13px] [&_pre]:leading-[1.6] [&_blockquote]:my-[18px] [&_blockquote]:border-l-[3px] [&_blockquote]:border-input [&_blockquote]:py-1 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_table]:my-5 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_th]:border-b [&_th]:border-border [&_th]:bg-muted [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:align-top [&_th]:font-semibold [&_th]:text-foreground [&_td]:border-b [&_td]:border-border [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-left [&_td]:align-top [&_hr]:my-7 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-border'

export const KC_PAGER_CLASS =
  'mt-12 grid grid-cols-2 gap-3 border-t border-border pt-6 max-[860px]:grid-cols-1'
export const KC_PAGER_CARD_CLASS =
  'flex flex-col gap-[3px] rounded-[var(--radius,12px)] border border-border bg-card px-4 py-3.5 text-foreground no-underline hover:border-input hover:bg-muted'
export const KC_PAGER_NEXT_CLASS = 'col-start-2 text-right max-[860px]:col-auto max-[860px]:text-left'
export const KC_PAGER_LABEL_CLASS = 'text-[11.5px] font-semibold text-muted-foreground'
export const KC_PAGER_TITLE_CLASS = 'text-[14.5px] font-semibold'

export function SearchIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx={11} cy={11} r={7} />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function ContentTopbar({
  appName,
  badge,
  extraBadges,
  narrow = false,
  onMenuToggle,
  menuLabel,
  center,
  actions,
}: {
  appName: string
  badge: string
  extraBadges?: ReactNode
  narrow?: boolean
  onMenuToggle?: () => void
  menuLabel?: string
  center?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="sticky top-0 z-40 min-h-[58px] border-b border-border bg-background py-2 pr-[max(16px,env(safe-area-inset-right,0px))] pl-[max(16px,env(safe-area-inset-left,0px))]">
      <div
        className={`mx-auto flex min-h-[42px] flex-wrap items-center justify-between gap-x-3 gap-y-2 ${narrow ? 'max-w-[1080px]' : 'max-w-[1440px]'}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {onMenuToggle ? (
            <button
              type="button"
              className="hidden h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-border bg-card text-foreground max-[860px]:inline-flex"
              aria-label={menuLabel || 'Toggle navigation'}
              onClick={onMenuToggle}
            >
              <svg
                width={18}
                height={18}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.85}
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
          ) : null}
          <a
            href="/"
            className="inline-flex min-h-[36px] items-center gap-[9px] whitespace-nowrap text-[15px] font-semibold tracking-[-0.02em] text-foreground no-underline hover:opacity-80"
          >
            <AppLogo size={24} />
            <span>{appName}</span>
          </a>
          <span className={`${KC_BADGE_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>{badge}</span>
          {extraBadges}
        </div>
        {center}
        <div className="flex min-w-0 items-center gap-2">{actions}</div>
      </div>
    </header>
  )
}
