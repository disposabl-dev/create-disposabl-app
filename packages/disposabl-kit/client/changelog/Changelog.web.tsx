import { useRouter } from 'one'
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import { filterChangelogDays, filterFullChangelogDays, platformLabel } from './helpers'
import { PlatformIcon } from './PlatformIcon.web'
import type { ChangelogDocument, ChangelogEntry, FullChangelogDocument } from './types'

const ENTRY_MD_CLASS =
  'text-[15.5px] leading-[1.65] text-muted-foreground [&_p]:mt-0 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:m-0 [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-[7px] [&_ul]:pl-[18px] [&_li]:leading-[1.6] [&_li>p]:m-0 [&_strong]:font-semibold [&_strong]:text-foreground [&_code]:rounded-[5px] [&_code]:bg-muted [&_code]:px-[5px] [&_code]:py-px [&_code]:font-mono [&_code]:text-[0.88em] [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2'

const PILL_BASE_CLASS =
  'box-border inline-flex h-[33px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-[13px] font-sans text-[13px] no-underline transition-colors'
const PILL_INACTIVE_CLASS = `${PILL_BASE_CLASS} border-border bg-transparent font-medium text-muted-foreground hover:border-foreground hover:text-foreground`
const PILL_ACTIVE_CLASS = `${PILL_BASE_CLASS} border-foreground bg-muted font-semibold text-foreground`

function EntryCard({ entry }: { entry: ChangelogEntry<ReactNode> }) {
  const badges = entry.platforms.filter((p) => p !== 'general')
  return (
    <div className="flex flex-col gap-2.5">
      {entry.title ? (
        <h2 className="m-0 text-[19px] font-semibold leading-[1.3] tracking-[-0.02em] text-foreground">
          {entry.title}
        </h2>
      ) : null}
      {badges.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Platforms">
          {badges.map((platform) => (
            <span
              key={platform}
              className="inline-flex h-6 items-center gap-[5px] rounded-full bg-muted px-[9px] text-xs font-medium leading-none text-muted-foreground"
            >
              <PlatformIcon platform={platform} size={13} />
              <span>{platformLabel(platform)}</span>
            </span>
          ))}
        </div>
      ) : null}
      {entry.body ? (
        <div className={ENTRY_MD_CLASS}>{entry.body}</div>
      ) : (
        <>
          {entry.summary ? <p className={ENTRY_MD_CLASS}>{entry.summary}</p> : null}
          {entry.bullets.length > 0 ? (
            <div className={ENTRY_MD_CLASS}>
              <ul>
                {entry.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

function DayRail({ date, label }: { date: string; label: string }) {
  return (
    <aside className="relative">
      <div className="sticky top-6 max-[720px]:static">
        <a
          className="inline-flex items-center gap-[9px] text-sm font-semibold tabular-nums tracking-[-0.01em] text-muted-foreground no-underline hover:text-foreground"
          href={`#${date}`}
        >
          <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-foreground" aria-hidden="true" />
          <time dateTime={date}>{label}</time>
        </a>
      </div>
    </aside>
  )
}

export interface ChangelogPageProps {
  defaultTechnical?: boolean
  document: ChangelogDocument<ReactNode>
  fullDocument?: FullChangelogDocument<ReactNode> | null
  hasFullCommits?: boolean
  fullMarkdown?: string
}

export function ChangelogPage({
  defaultTechnical = false,
  document,
  fullDocument,
  hasFullCommits = false,
  fullMarkdown,
}: ChangelogPageProps) {
  const router = useRouter()
  const showTechnical = defaultTechnical
  const [query, setQuery] = useState('')
  const [selectedPlatform, setSelectedPlatform] = useState('')
  const [selectedType, setSelectedType] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  const deferredQuery = useDeferredValue(query)
  const visiblePlatforms = useMemo(
    () => (showTechnical ? document.platforms : document.platforms.filter((o) => !o.technical)),
    [showTechnical, document.platforms],
  )
  const filteredCleanDays = useMemo(
    () => (showTechnical ? [] : filterChangelogDays(document.days, selectedPlatform, deferredQuery, false)),
    [showTechnical, document.days, selectedPlatform, deferredQuery],
  )
  const filteredFullDays = useMemo(
    () =>
      showTechnical && fullDocument
        ? filterFullChangelogDays(fullDocument.days, selectedPlatform, selectedType, deferredQuery)
        : [],
    [showTechnical, fullDocument, selectedPlatform, selectedType, deferredQuery],
  )
  const hasCleanUpdates = useMemo(
    () => document.days.some((d) => d.entries.some((e) => !e.technical)),
    [document.days],
  )
  const hasTechnicalData =
    hasFullCommits || (fullDocument?.totalCommits ?? 0) > 0 || document.platforms.some((o) => o.technical)

  const clearFilters = () => {
    setQuery('')
    setSelectedPlatform('')
    setSelectedType('')
  }

  const copyMarkdown = async () => {
    try {
      const text =
        fullMarkdown ?? (await fetch('/changelog-full.md').then((r) => (r.ok ? r.text() : '')))
      if (!text) return
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  }

  const appName = document.appName || fullDocument?.appName || project.name

  return (
    <main
      className="min-h-dvh bg-background font-sans text-[15px] leading-[1.65] text-foreground wrap-anywhere"
      data-testid={showTechnical ? 'changelog-full-view' : 'changelog-view'}
    >
      <div className="mx-auto box-border w-full max-w-[50rem] pt-[calc(28px+env(safe-area-inset-top,0px))] pr-[calc(24px+env(safe-area-inset-right,0px))] pb-[calc(64px+env(safe-area-inset-bottom,0px))] pl-[calc(24px+env(safe-area-inset-left,0px))] max-[720px]:pt-[calc(20px+env(safe-area-inset-top,0px))] max-[720px]:pr-[calc(18px+env(safe-area-inset-right,0px))] max-[720px]:pb-[calc(48px+env(safe-area-inset-bottom,0px))] max-[720px]:pl-[calc(18px+env(safe-area-inset-left,0px))]">
        <header className="flex items-center justify-between gap-3">
          <a
            href="/"
            className="inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-inherit no-underline hover:opacity-80"
          >
            <AppLogo size={26} />
            <span>{appName}</span>
          </a>
          {showTechnical && (fullDocument?.days.length ?? 0) > 0 ? (
            <button
              type="button"
              className="inline-flex h-[34px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-[13px] font-sans text-[13px] font-medium text-foreground hover:border-foreground"
              onClick={() => void copyMarkdown()}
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
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
          ) : null}
        </header>

        <section className="mt-11 mb-7 max-[720px]:mt-7 max-[720px]:mb-5">
          <h1
            className="m-0 text-[clamp(2rem,5vw,2.75rem)] font-bold leading-[1.08] tracking-[-0.035em]"
            data-testid="changelog-heading"
          >
            {showTechnical ? 'Full changelog' : 'What’s new'}
          </h1>
          <p className="mt-2.5 mb-0 text-base leading-normal text-muted-foreground">
            {showTechnical
              ? (fullDocument?.totalCommits ?? 0) > 0
                ? `${fullDocument!.totalCommits} repository ${fullDocument!.totalCommits === 1 ? 'change' : 'changes'}${fullDocument!.latestHash ? ` · latest ${fullDocument!.latestHash}` : ''}.`
                : `Developer updates and repository changes for ${appName}.`
              : `Latest updates and improvements to ${appName}.`}
          </p>
        </section>

        {hasCleanUpdates || hasTechnicalData ? (
          <section
            className="flex flex-col gap-3 border-b border-border pb-6"
            aria-label="Filter updates"
            data-testid="changelog-controls"
          >
            <div className="flex items-center gap-3">
              <div className="relative box-border flex h-[42px] min-w-0 flex-1 items-center rounded-xl border border-border bg-card pr-3 pl-3.5 focus-within:border-foreground">
                <svg
                  className="mr-2.5 shrink-0 text-muted-foreground"
                  width={15}
                  height={15}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.85}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx={11} cy={11} r={7.5} />
                  <path d="m20 20-3.8-3.8" />
                </svg>
                <input
                  type="search"
                  className="h-full min-w-0 flex-1 border-0 bg-transparent font-sans text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
                  value={query}
                  onChange={(e) => setQuery(e.currentTarget.value)}
                  placeholder={showTechnical ? 'Search commits, API, updates…' : 'Search updates…'}
                  aria-label="Search updates"
                  data-testid="changelog-search"
                />
                {query ? (
                  <button
                    type="button"
                    className="ml-1.5 inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-lg leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                  >
                    ×
                  </button>
                ) : null}
              </div>

              {hasTechnicalData ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={showTechnical}
                  className={`box-border inline-flex h-[42px] shrink-0 cursor-pointer items-center gap-[9px] whitespace-nowrap rounded-xl border bg-card pr-3 pl-3.5 font-sans text-[13.5px] font-medium hover:border-foreground hover:text-foreground ${
                    showTechnical
                      ? 'border-foreground text-foreground'
                      : 'border-border text-muted-foreground'
                  }`}
                  onClick={() => router.navigate(showTechnical ? '/changelog' : '/changelog-full')}
                  data-testid="changelog-developer-toggle"
                >
                  <span>Developer</span>
                  <span
                    className={`relative box-border inline-flex h-[18px] w-8 items-center rounded-full p-0.5 ${
                      showTechnical ? 'bg-foreground' : 'bg-border'
                    }`}
                    aria-hidden="true"
                  >
                    <span
                      className={`h-3.5 w-3.5 rounded-full bg-card transition-transform ${
                        showTechnical ? 'translate-x-3.5' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              ) : null}
            </div>

            {visiblePlatforms.length >= 2 || (showTechnical && (fullDocument?.types.length ?? 0) > 1) ? (
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label="Filter updates"
                data-testid="changelog-filters"
              >
                <button
                  type="button"
                  className={!selectedPlatform && !selectedType ? PILL_ACTIVE_CLASS : PILL_INACTIVE_CLASS}
                  aria-pressed={!selectedPlatform && !selectedType}
                  onClick={() => {
                    setSelectedPlatform('')
                    setSelectedType('')
                  }}
                  data-testid="changelog-filter-all"
                >
                  <span>All</span>
                </button>
                {visiblePlatforms.map((option) => {
                  const active = selectedPlatform === option.platform
                  return (
                    <button
                      key={option.platform}
                      type="button"
                      className={active ? PILL_ACTIVE_CLASS : PILL_INACTIVE_CLASS}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedPlatform((prev) =>
                          prev === option.platform ? '' : option.platform,
                        )
                        setSelectedType('')
                      }}
                      data-testid={`changelog-filter-${option.platform}`}
                    >
                      <PlatformIcon platform={option.platform} size={14} />
                      <span>{option.label}</span>
                    </button>
                  )
                })}
                {showTechnical && fullDocument
                  ? fullDocument.types.map((type) => {
                      const active = selectedType === type
                      return (
                        <button
                          key={`type-${type}`}
                          type="button"
                          className={active ? PILL_ACTIVE_CLASS : PILL_INACTIVE_CLASS}
                          aria-pressed={active}
                          onClick={() => {
                            setSelectedType((prev) => (prev === type ? '' : type))
                            setSelectedPlatform('')
                          }}
                        >
                          <span>{type}</span>
                        </button>
                      )
                    })
                  : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {!showTechnical ? (
          !hasCleanUpdates ? (
            <section className="flex flex-col items-start gap-2.5 py-14" data-testid="changelog-empty">
              <h2 className="m-0 text-xl font-semibold tracking-[-0.02em]">No updates yet</h2>
              <p className="m-0 text-muted-foreground">
                New improvements will show up here as they ship.
              </p>
            </section>
          ) : filteredCleanDays.length === 0 ? (
            <section
              className="flex flex-col items-start gap-2.5 py-14"
              data-testid="changelog-no-results"
            >
              <h2 className="m-0 text-xl font-semibold tracking-[-0.02em]">No matching updates</h2>
              <p className="m-0 text-muted-foreground">
                Try a different search term or clear your filter.
              </p>
              <button type="button" className={PILL_ACTIVE_CLASS} onClick={clearFilters}>
                Clear filters
              </button>
            </section>
          ) : (
            <section className="flex flex-col" data-testid="changelog-timeline">
              {filteredCleanDays.map(({ day, entries }) => (
                <article
                  key={day.date}
                  id={day.date}
                  className="grid grid-cols-[156px_minmax(0,1fr)] gap-8 border-b border-border py-9 last:border-b-0 max-[720px]:grid-cols-[minmax(0,1fr)] max-[720px]:gap-4 max-[720px]:py-[26px]"
                  data-testid={`changelog-day-${day.date}`}
                >
                  <DayRail date={day.date} label={day.label} />
                  <div className="flex min-w-0 flex-col gap-7">
                    {entries.map((entry, i) => (
                      <EntryCard key={`${day.date}-${entry.title}-${i}`} entry={entry} />
                    ))}
                  </div>
                </article>
              ))}
            </section>
          )
        ) : !fullDocument?.days.length ? (
          <section
            className="flex flex-col items-start gap-2.5 py-14"
            data-testid="changelog-full-empty"
          >
            <h2 className="m-0 text-xl font-semibold tracking-[-0.02em]">No changes recorded yet</h2>
            <p className="m-0 text-muted-foreground">
              Repository commits will appear here automatically.
            </p>
          </section>
        ) : filteredFullDays.length === 0 ? (
          <section
            className="flex flex-col items-start gap-2.5 py-14"
            data-testid="changelog-no-results"
          >
            <h2 className="m-0 text-xl font-semibold tracking-[-0.02em]">No matching changes</h2>
            <p className="m-0 text-muted-foreground">
              Try a different search term or clear your filter.
            </p>
            <button type="button" className={PILL_ACTIVE_CLASS} onClick={clearFilters}>
              Clear filters
            </button>
          </section>
        ) : (
          <section className="flex flex-col" data-testid="changelog-full-timeline">
            {filteredFullDays.map(({ day, commits, entries }) => (
              <article
                key={day.date}
                id={day.date}
                className="grid grid-cols-[156px_minmax(0,1fr)] gap-8 border-b border-border py-9 last:border-b-0 max-[720px]:grid-cols-[minmax(0,1fr)] max-[720px]:gap-4 max-[720px]:py-[26px]"
              >
                <DayRail date={day.date} label={day.label} />
                <div className="flex min-w-0 flex-col gap-7">
                  {entries.length > 0 ? (
                    <div className="flex flex-col gap-5 rounded-[14px] border border-border bg-card px-[18px] py-4">
                      {entries.map((entry, i) => (
                        <EntryCard key={`${day.date}-entry-${i}`} entry={entry} />
                      ))}
                    </div>
                  ) : null}
                  {commits.length > 0 ? (
                    <ul className="m-0 flex list-none flex-col gap-3 p-0">
                      {commits.map((commit) => (
                        <li key={commit.hash} className="flex flex-col gap-1">
                          <div className="flex flex-wrap items-baseline gap-2 leading-normal">
                            <code className="rounded-md bg-muted px-1.5 py-px font-mono text-[12.5px] tabular-nums text-muted-foreground">
                              {commit.hash}
                            </code>
                            <span className="text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
                              {commit.type}
                            </span>
                            {commit.scope ? (
                              <span className="text-xs text-muted-foreground">{commit.scope}</span>
                            ) : null}
                            <span className="text-[14.5px] text-foreground">{commit.subject}</span>
                          </div>
                          {commit.body?.length ? (
                            <p className="m-0 pl-1 text-[13.5px] leading-[1.55] text-muted-foreground">
                              {commit.body.join(' ')}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </article>
            ))}
          </section>
        )}

        <footer className="mt-14 border-t border-border pt-6">
          <nav className="flex flex-wrap items-center gap-[18px]" aria-label="Footer links">
            <a href="/" className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground">
              Home
            </a>
            <a
              href="/legal/privacy"
              className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
            >
              Privacy Policy
            </a>
            <a
              href="/legal/terms-of-use"
              className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
            >
              Terms of Use
            </a>
            <a
              href="/legal/delete-account"
              className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
            >
              Delete Account
            </a>
            <a
              href="/legal/support"
              className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
            >
              Support
            </a>
            {showTechnical ? (
              <>
                <a
                  href="/changelog.md"
                  className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
                >
                  Markdown
                </a>
                <a
                  href="/changelog-full.md"
                  className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
                >
                  Full Markdown
                </a>
                <a
                  href="/changelog-full.json"
                  className="text-[13.5px] text-muted-foreground no-underline hover:text-foreground"
                >
                  JSON
                </a>
              </>
            ) : null}
          </nav>
        </footer>
      </div>
    </main>
  )
}
