import { Head } from "one";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

export const KC_PAGE_CLASS =
  "box-border min-h-dvh bg-background font-sans text-[15px] leading-[1.65] text-foreground wrap-anywhere";
export const KC_BADGE_CLASS =
  "inline-flex h-[22px] items-center whitespace-nowrap rounded-full border border-border bg-muted px-2 text-[11.5px] font-semibold text-muted-foreground";
export const KC_NAV_LINK_CLASS =
  "inline-flex h-8 items-center whitespace-nowrap rounded-full px-[11px] text-[13px] font-medium text-muted-foreground no-underline hover:bg-muted hover:text-foreground";
export const KC_BTN_CLASS =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-3 font-sans text-[12.5px] font-medium text-foreground no-underline hover:border-input hover:bg-muted";
export const KC_BTN_PRIMARY_CLASS =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-transparent bg-primary px-3 font-sans text-[12.5px] font-medium text-primary-foreground no-underline hover:opacity-90 disabled:cursor-default disabled:opacity-55";
export const KC_KBD_CLASS =
  "shrink-0 rounded-[5px] border border-border bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground";
export const KC_HIDE_MOBILE_CLASS = "max-[860px]:hidden";
export const KC_DRAWER_BACKDROP_CLASS =
  "hidden max-[860px]:fixed max-[860px]:inset-x-0 max-[860px]:top-[58px] max-[860px]:bottom-0 max-[860px]:z-45 max-[860px]:block max-[860px]:bg-black/45";
export const KC_PROSE_CLASS =
  "text-[15.5px] leading-[1.72] text-foreground [&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-[1.75rem] [&_h1]:font-bold [&_h1]:leading-[1.2] [&_h1]:tracking-[-0.03em] [&_h2]:mt-9 [&_h2]:mb-3 [&_h2]:scroll-mt-[76px] [&_h2]:border-t [&_h2]:border-border [&_h2]:pt-3 [&_h2]:text-[1.35rem] [&_h2]:font-semibold [&_h2]:leading-[1.25] [&_h2]:tracking-[-0.025em] [&_h3]:mt-[26px] [&_h3]:mb-2 [&_h3]:scroll-mt-[76px] [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_h3]:tracking-[-0.015em] [&_p]:mt-0 [&_p]:mb-3.5 [&_a]:text-foreground [&_a]:underline [&_a]:decoration-input [&_a]:underline-offset-[3px] [&_a:hover]:decoration-foreground [&_ul]:mt-0 [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-[22px] [&_ol]:mt-0 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-[22px] [&_li]:mb-1.5 [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:border [&_:not(pre)>code]:border-border [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.87em] [&_pre]:my-[18px] [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--radius,12px)] [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted [&_pre]:px-[18px] [&_pre]:py-[15px] [&_pre]:font-mono [&_pre]:text-[13px] [&_pre]:leading-[1.6] [&_blockquote]:my-[18px] [&_blockquote]:border-l-[3px] [&_blockquote]:border-input [&_blockquote]:py-1 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_table]:my-5 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_th]:border-b [&_th]:border-border [&_th]:bg-muted [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:align-top [&_th]:font-semibold [&_th]:text-foreground [&_td]:border-b [&_td]:border-border [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-left [&_td]:align-top [&_hr]:my-7 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-border";
export const KC_PAGER_CLASS =
  "mt-12 grid grid-cols-2 gap-3 border-t border-border pt-6 max-[860px]:grid-cols-1";
export const KC_PAGER_CARD_CLASS =
  "flex flex-col gap-[3px] rounded-[var(--radius,12px)] border border-border bg-card px-4 py-3.5 text-foreground no-underline hover:border-input hover:bg-muted";
export const KC_PAGER_NEXT_CLASS =
  "col-start-2 text-right max-[860px]:col-auto max-[860px]:text-left";
export const KC_PAGER_LABEL_CLASS = "text-[11.5px] font-semibold text-muted-foreground";
export const KC_PAGER_TITLE_CLASS = "text-[14.5px] font-semibold";

const PILL = {
  primary: [
    "inline-flex h-8 cursor-pointer items-center rounded-full border px-2.5 font-sans text-xs font-semibold",
    "border-transparent bg-primary text-primary-foreground",
    "border-border bg-transparent text-muted-foreground hover:border-input hover:text-foreground",
  ],
  muted: [
    "box-border inline-flex h-[33px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-[13px] font-sans text-[13px] no-underline transition-colors",
    "border-foreground bg-muted font-semibold text-foreground",
    "border-border bg-transparent font-medium text-muted-foreground hover:border-foreground hover:text-foreground",
  ],
} as const;

export const matchesQuery = (q: string, values: ReadonlyArray<string | undefined>) =>
  !q || values.some((v) => v?.toLowerCase().includes(q));

export function useOrigin() {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      window.location.origin &&
      window.location.origin !== "null"
    )
      setOrigin(window.location.origin);
  }, []);
  return origin;
}

export function useCopyFeedback(ms = 1600) {
  const [copied, setCopied] = useState(false),
    timerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const copy = async (source: string | (() => Promise<string | null | undefined>)) => {
    try {
      const text = typeof source === "function" ? await source() : source;
      if (!text) return false;
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), ms);
      return true;
    } catch {
      return false;
    }
  };
  return [copied, copy] as const;
}

export function useKeyboardShortcuts(handlers: { onCmdK?: () => void; onEscape?: () => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && ref.current.onCmdK) {
        e.preventDefault();
        ref.current.onCmdK();
      } else if (e.key === "Escape") ref.current.onEscape?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export const SearchIcon = ({ size = 14, className }: { size?: number; className?: string }) => (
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
);

export const ContentHead = ({
  title,
  description,
  links,
}: {
  title: string;
  description: string;
  links?: ReadonlyArray<readonly [string, string]>;
}) => (
  <Head>
    <title>{title}</title>
    <meta name="description" content={description} />
    {links?.map(([type, href]) => (
      <link key={`${type}:${href}`} rel="alternate" type={type} href={href} />
    ))}
  </Head>
);

export function ContentTopbar({
  appName,
  logo,
  badge,
  extraBadges,
  narrow = false,
  onMenuToggle,
  menuLabel,
  center,
  actions,
}: {
  appName: string;
  logo?: ReactNode;
  badge: string;
  extraBadges?: ReactNode;
  narrow?: boolean;
  onMenuToggle?: () => void;
  menuLabel?: string;
  center?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-40 min-h-[58px] border-b border-border bg-background py-2 pr-[max(16px,env(safe-area-inset-right,0px))] pl-[max(16px,env(safe-area-inset-left,0px))]">
      <div
        className={`mx-auto flex min-h-[42px] flex-wrap items-center justify-between gap-x-3 gap-y-2 ${narrow ? "max-w-[1080px]" : "max-w-[1440px]"}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {onMenuToggle && (
            <button
              type="button"
              className="hidden h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-border bg-card text-foreground max-[860px]:inline-flex"
              aria-label={menuLabel || "Toggle navigation"}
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
          )}
          <a
            href="/"
            className="inline-flex min-h-[36px] items-center gap-[9px] whitespace-nowrap text-[15px] font-semibold tracking-[-0.02em] text-foreground no-underline hover:opacity-80"
          >
            {logo}
            <span>{appName}</span>
          </a>
          <span className={`${KC_BADGE_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>{badge}</span>
          {extraBadges}
        </div>
        {center}
        <div className="flex min-w-0 items-center gap-2">{actions}</div>
      </div>
    </header>
  );
}

export function DrawerLayout({
  open,
  onClose,
  gridClass,
  asideClass = "",
  asideLabel,
  aside,
  children,
  right,
}: {
  open: boolean;
  onClose: () => void;
  gridClass: string;
  asideClass?: string;
  asideLabel: string;
  aside: ReactNode;
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className={`mx-auto grid min-h-[calc(100dvh-58px)] max-w-[1440px] ${gridClass}`}>
      {open && <div className={KC_DRAWER_BACKDROP_CLASS} onClick={onClose} aria-hidden="true" />}
      <aside
        className={`sticky top-[58px] h-[calc(100dvh-58px)] overflow-y-auto border-r border-border bg-background px-3.5 pb-8 max-[860px]:fixed max-[860px]:top-[58px] max-[860px]:bottom-0 max-[860px]:left-0 max-[860px]:z-50 max-[860px]:w-[min(300px,85vw)] max-[860px]:shadow-[0_12px_36px_rgba(0,0,0,0.25)] max-[860px]:transition-transform max-[860px]:duration-150 ${open ? "max-[860px]:translate-x-0" : "max-[860px]:-translate-x-full"} ${asideClass}`}
        aria-label={asideLabel}
      >
        {aside}
      </aside>
      {children}
      {right}
    </div>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputRef,
  suffix,
  className,
  inputClassName = "text-[13.5px]",
  testId,
  clearable,
  iconSize = 14,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  suffix?: ReactNode;
  className?: string;
  inputClassName?: string;
  testId?: string;
  clearable?: boolean;
  iconSize?: number;
}) {
  return (
    <div
      className={
        className ??
        "flex h-[38px] items-center gap-2 rounded-[10px] border border-border bg-card px-2.5 focus-within:border-foreground"
      }
    >
      <SearchIcon size={iconSize} className="shrink-0 text-muted-foreground" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={`h-full min-w-0 flex-1 border-0 bg-transparent font-sans text-foreground outline-none placeholder:text-muted-foreground ${inputClassName}`}
        data-testid={testId}
      />
      {clearable && value && (
        <button
          type="button"
          className="inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-lg leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onChange("")}
          aria-label="Clear search"
        >
          ×
        </button>
      )}
      {suffix}
    </div>
  );
}

export interface FilterPillItem {
  key: string;
  label: ReactNode;
  active: boolean;
  onClick: () => void;
  testId?: string;
  ariaPressed?: boolean;
}

export function FilterPills({
  items,
  ariaLabel,
  variant = "primary",
  className = "flex flex-wrap items-center gap-1.5",
  testId,
}: {
  items: readonly FilterPillItem[];
  ariaLabel: string;
  variant?: "primary" | "muted";
  className?: string;
  testId?: string;
}) {
  const [base, active, inactive] = PILL[variant];
  return (
    <div className={className} role="group" aria-label={ariaLabel} data-testid={testId}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className={`${base} ${item.active ? active : inactive}`}
          aria-pressed={item.ariaPressed}
          onClick={item.onClick}
          data-testid={item.testId}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function ContentPager({
  prev,
  next,
  prevLabel = "Previous",
  nextLabel = "Next",
  ariaLabel = "Pagination",
}: {
  prev?: { title: string; href: string } | null;
  next?: { title: string; href: string } | null;
  prevLabel?: string;
  nextLabel?: string;
  ariaLabel?: string;
}) {
  if (!prev && !next) return null;
  return (
    <nav className={KC_PAGER_CLASS} aria-label={ariaLabel}>
      {prev && (
        <a href={prev.href} className={KC_PAGER_CARD_CLASS}>
          <span className={KC_PAGER_LABEL_CLASS}>{prevLabel}</span>
          <span className={KC_PAGER_TITLE_CLASS}>← {prev.title}</span>
        </a>
      )}
      {next && (
        <a href={next.href} className={`${KC_PAGER_CARD_CLASS} ${KC_PAGER_NEXT_CLASS}`}>
          <span className={KC_PAGER_LABEL_CLASS}>{nextLabel}</span>
          <span className={KC_PAGER_TITLE_CLASS}>{next.title} →</span>
        </a>
      )}
    </nav>
  );
}
