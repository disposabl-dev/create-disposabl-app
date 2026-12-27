import type { ReactNode } from "react";

const CALLOUTS = {
  note: ["Note", "border-border bg-muted", "text-foreground"],
  info: [
    "Info",
    "border-transparent bg-[light-dark(#eef4ff,#11203a)]",
    "text-[light-dark(#1d4ed8,#60a5fa)]",
  ],
  tip: [
    "Tip",
    "border-transparent bg-[light-dark(#e9f5ee,#0f261b)]",
    "text-[light-dark(#146c43,#34d399)]",
  ],
  warning: [
    "Warning",
    "border-transparent bg-[light-dark(#fef6e4,#30220b)]",
    "text-[light-dark(#9a4d04,#fbbf24)]",
  ],
  danger: ["Caution", "border-transparent bg-[light-dark(#fef1f2,#311519)]", "text-destructive"],
} as const;

export function Callout({
  type = "note",
  title,
  children,
}: {
  type?: keyof typeof CALLOUTS;
  title?: string;
  children?: ReactNode;
}) {
  const [defaultLabel, box, titleClass] = CALLOUTS[type in CALLOUTS ? type : "note"];
  return (
    <aside
      className={`my-[18px] rounded-[var(--radius,12px)] border px-4 py-3.5 ${box}`}
      role="note"
    >
      <div className={`mb-1 text-[13px] font-semibold ${titleClass}`}>{title || defaultLabel}</div>
      <div className="text-sm leading-[1.55] text-muted-foreground [&_p:last-child]:mb-0">
        {children}
      </div>
    </aside>
  );
}

export const Cards = ({ children }: { children?: ReactNode }) => (
  <div className="my-5 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">{children}</div>
);

export function Card({
  title,
  description,
  href,
  children,
}: {
  title: string;
  description?: string;
  href?: string;
  children?: ReactNode;
}) {
  const cls =
    "flex flex-col gap-1.5 rounded-[var(--radius,12px)] border border-border bg-card p-4 text-foreground no-underline";
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold">{title}</span>
        {href && (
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
        )}
      </div>
      {description && (
        <p className="m-0 text-[13.5px] leading-[1.45] text-muted-foreground">{description}</p>
      )}
      {children && <div>{children}</div>}
    </>
  );
  return href ? (
    <a className={`${cls} hover:border-input hover:bg-muted`} href={href}>
      {inner}
    </a>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

export const Steps = ({ children }: { children?: ReactNode }) => (
  <div className="my-5 flex flex-col gap-[18px] border-l border-border pl-5 [counter-reset:doc-step]">
    {children}
  </div>
);
export const Step = ({ title, children }: { title?: string; children?: ReactNode }) => (
  <div className="relative [counter-increment:doc-step] before:absolute before:top-0 before:-left-8 before:inline-flex before:h-6 before:w-6 before:items-center before:justify-center before:rounded-full before:border before:border-input before:bg-muted before:text-xs before:font-semibold before:tabular-nums before:text-foreground before:[content:counter(doc-step)]">
    {title && <div className="mb-1 text-[15px] font-semibold">{title}</div>}
    <div>{children}</div>
  </div>
);

export const DOCS_INLINE_BADGE_CLASS =
  "inline-flex items-center rounded-full border border-border bg-muted px-[7px] py-px text-[11.5px] font-semibold text-muted-foreground";
export const Badge = ({ children }: { children?: ReactNode }) => (
  <span className={DOCS_INLINE_BADGE_CLASS}>{children}</span>
);
export const docsMarkdownComponents = { Callout, Notice: Callout, Cards, Card, Steps, Step, Badge };
