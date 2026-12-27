import { useRouter } from "one";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import {
  FilterPills,
  SearchField,
  useCopyFeedback,
  type FilterPillItem,
} from "../content/Topbar.web";
import { filterChangelogDays, filterFullChangelogDays, platformLabel } from "./helpers";
import { PlatformIcon } from "./PlatformIcon.web";
import type { ChangelogDocument, ChangelogEntry, FullChangelogDocument } from "./types";

const ENTRY_MD =
  "text-[15.5px] leading-[1.65] text-muted-foreground [&_p]:mt-0 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:m-0 [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-[7px] [&_ul]:pl-[18px] [&_li]:leading-[1.6] [&_li>p]:m-0 [&_strong]:font-semibold [&_strong]:text-foreground [&_code]:rounded-[5px] [&_code]:bg-muted [&_code]:px-[5px] [&_code]:py-px [&_code]:font-mono [&_code]:text-[0.88em] [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2";
const BASE_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/", "Home"],
  ["/legal/privacy", "Privacy Policy"],
  ["/legal/terms-of-use", "Terms of Use"],
  ["/legal/delete-account", "Delete Account"],
  ["/legal/support", "Support"],
];
const TECH_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/changelog.md", "Markdown"],
  ["/changelog-full.md", "Full Markdown"],
  ["/changelog-full.json", "JSON"],
];

function EntryCard({ entry }: { entry: ChangelogEntry<ReactNode> }) {
  const badges = entry.platforms.filter((p) => p !== "general");
  return (
    <div className="flex flex-col gap-2.5">
      {entry.title && (
        <h2 className="m-0 text-[19px] font-semibold leading-[1.3] tracking-[-0.02em] text-foreground">
          {entry.title}
        </h2>
      )}
      {badges.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Platforms">
          {badges.map((p) => (
            <span
              key={p}
              className="inline-flex h-6 items-center gap-[5px] rounded-full bg-muted px-[9px] text-xs font-medium leading-none text-muted-foreground"
            >
              <PlatformIcon platform={p} size={13} />
              <span>{platformLabel(p)}</span>
            </span>
          ))}
        </div>
      )}
      {entry.body ? (
        <div className={ENTRY_MD}>{entry.body}</div>
      ) : (
        <>
          {entry.summary && <p className={ENTRY_MD}>{entry.summary}</p>}
          {entry.bullets.length > 0 && (
            <div className={ENTRY_MD}>
              <ul>
                {entry.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const TimelineDay = ({
  date,
  label,
  testId,
  children,
}: {
  date: string;
  label: string;
  testId?: string;
  children: ReactNode;
}) => (
  <article
    id={date}
    className="grid grid-cols-[156px_minmax(0,1fr)] gap-8 border-b border-border py-9 last:border-b-0 max-[720px]:grid-cols-[minmax(0,1fr)] max-[720px]:gap-4 max-[720px]:py-[26px]"
    data-testid={testId}
  >
    <aside className="relative">
      <div className="sticky top-6 max-[720px]:static">
        <a
          className="inline-flex items-center gap-[9px] text-sm font-semibold tabular-nums tracking-[-0.01em] text-muted-foreground no-underline hover:text-foreground"
          href={`#${date}`}
        >
          <span
            className="h-[7px] w-[7px] shrink-0 rounded-full bg-foreground"
            aria-hidden="true"
          />
          <time dateTime={date}>{label}</time>
        </a>
      </div>
    </aside>
    <div className="flex min-w-0 flex-col gap-7">{children}</div>
  </article>
);

const EmptyState = ({
  testId,
  title,
  body,
  onClear,
}: {
  testId: string;
  title: string;
  body: string;
  onClear?: () => void;
}) => (
  <section className="flex flex-col items-start gap-2.5 py-14" data-testid={testId}>
    <h2 className="m-0 text-xl font-semibold tracking-[-0.02em]">{title}</h2>
    <p className="m-0 text-muted-foreground">{body}</p>
    {onClear && (
      <button
        type="button"
        className="box-border inline-flex h-[33px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground bg-muted px-[13px] font-sans text-[13px] font-semibold text-foreground no-underline transition-colors"
        onClick={onClear}
      >
        Clear filters
      </button>
    )}
  </section>
);

export interface ChangelogPageProps {
  defaultTechnical?: boolean;
  document: ChangelogDocument<ReactNode>;
  fullDocument?: FullChangelogDocument<ReactNode> | null;
  hasFullCommits?: boolean;
  fullMarkdown?: string;
  logo?: ReactNode;
}

export function ChangelogPage({
  defaultTechnical = false,
  document,
  fullDocument,
  hasFullCommits = false,
  fullMarkdown,
  logo,
}: ChangelogPageProps) {
  const router = useRouter(),
    showTechnical = defaultTechnical;
  const [query, setQuery] = useState(""),
    [selectedPlatform, setSelectedPlatform] = useState(""),
    [selectedType, setSelectedType] = useState("");
  const [copied, copy] = useCopyFeedback(1800),
    deferredQuery = useDeferredValue(query);

  const visiblePlatforms = useMemo(
    () => (showTechnical ? document.platforms : document.platforms.filter((o) => !o.technical)),
    [showTechnical, document.platforms],
  );
  const filteredCleanDays = useMemo(
    () =>
      showTechnical
        ? []
        : filterChangelogDays(document.days, selectedPlatform, deferredQuery, false),
    [showTechnical, document.days, selectedPlatform, deferredQuery],
  );
  const filteredFullDays = useMemo(
    () =>
      showTechnical && fullDocument
        ? filterFullChangelogDays(fullDocument.days, selectedPlatform, selectedType, deferredQuery)
        : [],
    [showTechnical, fullDocument, selectedPlatform, selectedType, deferredQuery],
  );
  const hasCleanUpdates = useMemo(
    () => document.days.some((d) => d.entries.some((e) => !e.technical)),
    [document.days],
  );
  const hasTechnicalData =
    hasFullCommits ||
    (fullDocument?.totalCommits ?? 0) > 0 ||
    document.platforms.some((o) => o.technical);
  const clearFilters = () => {
    setQuery("");
    setSelectedPlatform("");
    setSelectedType("");
  };
  const appName = document.appName || fullDocument?.appName || "App";

  const filterItems: FilterPillItem[] = [
    {
      key: "all",
      label: <span>All</span>,
      active: !selectedPlatform && !selectedType,
      ariaPressed: !selectedPlatform && !selectedType,
      onClick: () => {
        setSelectedPlatform("");
        setSelectedType("");
      },
      testId: "changelog-filter-all",
    },
    ...visiblePlatforms.map((o) => ({
      key: o.platform,
      label: (
        <>
          <PlatformIcon platform={o.platform} size={14} />
          <span>{o.label}</span>
        </>
      ),
      active: selectedPlatform === o.platform,
      ariaPressed: selectedPlatform === o.platform,
      testId: `changelog-filter-${o.platform}`,
      onClick: () => {
        setSelectedPlatform((p) => (p === o.platform ? "" : o.platform));
        setSelectedType("");
      },
    })),
    ...(showTechnical && fullDocument
      ? fullDocument.types.map((t) => ({
          key: `type-${t}`,
          label: <span>{t}</span>,
          active: selectedType === t,
          ariaPressed: selectedType === t,
          onClick: () => {
            setSelectedType((p) => (p === t ? "" : t));
            setSelectedPlatform("");
          },
        }))
      : []),
  ];

  return (
    <main
      className="min-h-dvh bg-background font-sans text-[15px] leading-[1.65] text-foreground wrap-anywhere"
      data-testid={showTechnical ? "changelog-full-view" : "changelog-view"}
    >
      <div className="mx-auto box-border w-full max-w-[50rem] pt-[calc(28px+env(safe-area-inset-top,0px))] pr-[calc(24px+env(safe-area-inset-right,0px))] pb-[calc(64px+env(safe-area-inset-bottom,0px))] pl-[calc(24px+env(safe-area-inset-left,0px))] max-[720px]:pt-[calc(20px+env(safe-area-inset-top,0px))] max-[720px]:pr-[calc(18px+env(safe-area-inset-right,0px))] max-[720px]:pb-[calc(48px+env(safe-area-inset-bottom,0px))] max-[720px]:pl-[calc(18px+env(safe-area-inset-left,0px))]">
        <header className="flex items-center justify-between gap-3">
          <a
            href="/"
            className="inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-inherit no-underline hover:opacity-80"
          >
            {logo}
            <span>{appName}</span>
          </a>
          {showTechnical && (fullDocument?.days.length ?? 0) > 0 && (
            <button
              type="button"
              className="inline-flex h-[34px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-[13px] font-sans text-[13px] font-medium text-foreground hover:border-foreground"
              onClick={() =>
                void copy(() =>
                  fullMarkdown
                    ? Promise.resolve(fullMarkdown)
                    : fetch("/changelog-full.md").then((r) => (r.ok ? r.text() : "")),
                )
              }
              data-testid="changelog-full-copy-markdown"
            >
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={copied ? 2 : 1.85}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {copied ? (
                  <path d="M20 6 9 17l-5-5" />
                ) : (
                  <>
                    <rect x={9} y={9} width={11} height={11} rx={2} />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </>
                )}
              </svg>
              <span>{copied ? "Copied" : "Copy Markdown"}</span>
            </button>
          )}
        </header>

        <section className="mt-11 mb-7 max-[720px]:mt-7 max-[720px]:mb-5">
          <h1
            className="m-0 text-[clamp(2rem,5vw,2.75rem)] font-bold leading-[1.08] tracking-[-0.035em]"
            data-testid="changelog-heading"
          >
            {showTechnical ? "Full changelog" : "What’s new"}
          </h1>
          <p className="mt-2.5 mb-0 text-base leading-normal text-muted-foreground">
            {showTechnical
              ? (fullDocument?.totalCommits ?? 0) > 0
                ? `${fullDocument!.totalCommits} repository ${fullDocument!.totalCommits === 1 ? "change" : "changes"}${fullDocument!.latestHash ? ` · latest ${fullDocument!.latestHash}` : ""}.`
                : `Developer updates and repository changes for ${appName}.`
              : `Latest updates and improvements to ${appName}.`}
          </p>
        </section>

        {(hasCleanUpdates || hasTechnicalData) && (
          <section
            className="flex flex-col gap-3 border-b border-border pb-6"
            aria-label="Filter updates"
            data-testid="changelog-controls"
          >
            <div className="flex items-center gap-3">
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder={showTechnical ? "Search commits, API, updates…" : "Search updates…"}
                ariaLabel="Search updates"
                iconSize={15}
                clearable
                testId="changelog-search"
                inputClassName="text-[15px]"
                className="relative box-border flex h-[42px] min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-border bg-card pr-3 pl-3.5 focus-within:border-foreground"
              />
              {hasTechnicalData && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={showTechnical}
                  className={`box-border inline-flex h-[42px] shrink-0 cursor-pointer items-center gap-[9px] whitespace-nowrap rounded-xl border bg-card pr-3 pl-3.5 font-sans text-[13.5px] font-medium hover:border-foreground hover:text-foreground ${showTechnical ? "border-foreground text-foreground" : "border-border text-muted-foreground"}`}
                  onClick={() => router.navigate(showTechnical ? "/changelog" : "/changelog-full")}
                  data-testid="changelog-developer-toggle"
                >
                  <span>Developer</span>
                  <span
                    className={`relative box-border inline-flex h-[18px] w-8 items-center rounded-full p-0.5 ${showTechnical ? "bg-foreground" : "bg-border"}`}
                    aria-hidden="true"
                  >
                    <span
                      className={`h-3.5 w-3.5 rounded-full bg-card transition-transform ${showTechnical ? "translate-x-3.5" : "translate-x-0"}`}
                    />
                  </span>
                </button>
              )}
            </div>
            {(visiblePlatforms.length >= 2 ||
              (showTechnical && (fullDocument?.types.length ?? 0) > 1)) && (
              <FilterPills
                items={filterItems}
                ariaLabel="Filter updates"
                variant="muted"
                className="flex flex-wrap items-center gap-2"
                testId="changelog-filters"
              />
            )}
          </section>
        )}

        {!showTechnical ? (
          !hasCleanUpdates ? (
            <EmptyState
              testId="changelog-empty"
              title="No updates yet"
              body="New improvements will show up here as they ship."
            />
          ) : !filteredCleanDays.length ? (
            <EmptyState
              testId="changelog-no-results"
              title="No matching updates"
              body="Try a different search term or clear your filter."
              onClear={clearFilters}
            />
          ) : (
            <section className="flex flex-col" data-testid="changelog-timeline">
              {filteredCleanDays.map(({ day, entries }) => (
                <TimelineDay
                  key={day.date}
                  date={day.date}
                  label={day.label}
                  testId={`changelog-day-${day.date}`}
                >
                  {entries.map((entry, i) => (
                    <EntryCard key={`${day.date}-${entry.title}-${i}`} entry={entry} />
                  ))}
                </TimelineDay>
              ))}
            </section>
          )
        ) : !fullDocument?.days.length ? (
          <EmptyState
            testId="changelog-full-empty"
            title="No changes recorded yet"
            body="Repository commits will appear here automatically."
          />
        ) : !filteredFullDays.length ? (
          <EmptyState
            testId="changelog-no-results"
            title="No matching changes"
            body="Try a different search term or clear your filter."
            onClear={clearFilters}
          />
        ) : (
          <section className="flex flex-col" data-testid="changelog-full-timeline">
            {filteredFullDays.map(({ day, commits, entries }) => (
              <TimelineDay key={day.date} date={day.date} label={day.label}>
                {entries.length > 0 && (
                  <div className="flex flex-col gap-5 rounded-[14px] border border-border bg-card px-[18px] py-4">
                    {entries.map((entry, i) => (
                      <EntryCard key={`${day.date}-entry-${i}`} entry={entry} />
                    ))}
                  </div>
                )}
                {commits.length > 0 && (
                  <ul className="m-0 flex list-none flex-col gap-3 p-0">
                    {commits.map((c) => (
                      <li key={c.hash} className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-baseline gap-2 leading-normal">
                          <code className="rounded-md bg-muted px-1.5 py-px font-mono text-[12.5px] tabular-nums text-muted-foreground">
                            {c.hash}
                          </code>
                          <span className="text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
                            {c.type}
                          </span>
                          {c.scope && (
                            <span className="text-xs text-muted-foreground">{c.scope}</span>
                          )}
                          <span className="text-[14.5px] text-foreground">{c.subject}</span>
                        </div>
                        {c.body?.length ? (
                          <p className="m-0 pl-1 text-[13.5px] leading-[1.55] text-muted-foreground">
                            {c.body.join(" ")}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </TimelineDay>
            ))}
          </section>
        )}

        <footer className="mt-14 border-t border-border pt-6">
          <nav className="flex flex-wrap items-center gap-[18px]" aria-label="Footer links">
            {[...BASE_LINKS, ...(showTechnical ? TECH_LINKS : [])].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
              >
                {label}
              </a>
            ))}
          </nav>
        </footer>
      </div>
    </main>
  );
}
