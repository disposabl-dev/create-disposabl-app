import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ContentPager,
  ContentTopbar,
  DrawerLayout,
  KC_BTN_CLASS,
  KC_HIDE_MOBILE_CLASS,
  KC_KBD_CLASS,
  KC_NAV_LINK_CLASS,
  KC_PAGE_CLASS,
  KC_PROSE_CLASS,
  SearchIcon,
  matchesQuery,
  useCopyFeedback,
  useKeyboardShortcuts,
  useOrigin,
} from "../content/Topbar.web";
import { DOCS_INLINE_BADGE_CLASS } from "./DocsComponents";
import type { DocPageData, DocSearchEntry, DocsSiteMetadata } from "./types";

const LLM_ITEM =
  "flex w-full cursor-pointer flex-col gap-px rounded-lg border-0 bg-transparent px-2.5 py-2 text-left font-sans text-foreground no-underline hover:bg-muted";
const SIDEBAR_LINK =
  "flex items-center justify-between gap-2 rounded-lg px-2.5 py-[7px] text-[13.5px] leading-[1.35] text-muted-foreground no-underline hover:bg-muted hover:text-foreground";
const tocDepth = (d: number) =>
  d >= 4 ? "pl-[30px] text-xs" : d === 3 ? "pl-[22px] text-[12.5px]" : "pl-3 text-[13px]";

const LlmItem = ({
  title,
  sub,
  href,
  external,
  onClick,
}: {
  title: string;
  sub: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
}) => {
  const inner = (
    <>
      <span className="text-[13px] font-semibold leading-[1.3]">{title}</span>
      <span className="text-[11.5px] leading-[1.3] text-muted-foreground">{sub}</span>
    </>
  );
  return href ? (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noreferrer" : undefined}
      className={LLM_ITEM}
      role="menuitem"
    >
      {inner}
    </a>
  ) : (
    <button type="button" className={LLM_ITEM} role="menuitem" onClick={onClick}>
      {inner}
    </button>
  );
};

export interface DocsPageProps {
  site: DocsSiteMetadata;
  page: DocPageData<ReactNode>;
  logo?: ReactNode;
  initialSearchIndex?: DocSearchEntry[];
}

export function DocsPage({ site, page, logo, initialSearchIndex = [] }: DocsPageProps) {
  const [drawerOpen, setDrawerOpen] = useState(false),
    [llmMenuOpen, setLlmMenuOpen] = useState(false),
    [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(""),
    [searchIndex, setSearchIndex] = useState<DocSearchEntry[]>(initialSearchIndex),
    [activeHit, setActiveHit] = useState(0);
  const [copied, copy] = useCopyFeedback(1700),
    origin = useOrigin(),
    searchInputRef = useRef<HTMLInputElement>(null),
    llmMenuRef = useRef<HTMLDivElement>(null);

  useKeyboardShortcuts({
    onCmdK: () => setSearchOpen((o) => !o),
    onEscape: () => {
      setSearchOpen(false);
      setLlmMenuOpen(false);
      setDrawerOpen(false);
    },
  });
  useEffect(() => {
    if (!llmMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (llmMenuRef.current && !llmMenuRef.current.contains(e.target as Node))
        setLlmMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [llmMenuOpen]);
  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    if (!searchIndex.length)
      fetch("/docs/search-index.json")
        .then((r) => (r.ok ? r.json() : []))
        .then((entries) => {
          if (Array.isArray(entries)) setSearchIndex(entries as DocSearchEntry[]);
        })
        .catch(() => {});
  }, [searchOpen, searchIndex.length]);

  const hits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return q
      ? searchIndex
          .filter((e) =>
            matchesQuery(q, [e.title, e.section, e.description, e.excerpt, ...e.headings]),
          )
          .slice(0, 12)
      : searchIndex.slice(0, 8);
  }, [searchIndex, searchQuery]);
  useEffect(() => setActiveHit(0), [searchQuery]);

  const copyMarkdown = async () => {
    if (await copy(page.markdown)) setLlmMenuOpen(false);
  };
  const appName = site.appName || "App",
    aiPrompt = encodeURIComponent(
      `Read ${origin ? `${origin}${page.mdHref}` : page.mdHref} and help me answer questions about ${page.title} in ${appName}.`,
    );

  return (
    <div className={KC_PAGE_CLASS} data-testid="docs-view">
      <ContentTopbar
        appName={appName}
        logo={logo}
        badge="Docs"
        onMenuToggle={() => setDrawerOpen((v) => !v)}
        menuLabel="Toggle documentation navigation"
        center={
          <button
            type="button"
            className="inline-flex h-9 w-[min(320px,34vw)] cursor-pointer items-center justify-between gap-3 rounded-[10px] border border-border bg-card pr-2.5 pl-3 font-sans text-[13.5px] text-muted-foreground hover:border-input hover:text-foreground max-[860px]:w-auto max-[860px]:px-2.5"
            onClick={() => setSearchOpen(true)}
            aria-label="Search documentation"
            data-testid="docs-search-trigger"
          >
            <span className="inline-flex min-w-0 items-center gap-2 whitespace-nowrap">
              <SearchIcon />
              <span className={KC_HIDE_MOBILE_CLASS}>Search docs…</span>
            </span>
            <span className={`${KC_KBD_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>⌘K</span>
          </button>
        }
        actions={
          <>
            {site.hasOpenApi && (
              <a href="/openapi" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                API Reference
              </a>
            )}
            <div className="relative" ref={llmMenuRef}>
              <button
                type="button"
                className={KC_BTN_CLASS}
                aria-expanded={llmMenuOpen}
                aria-haspopup="menu"
                onClick={() => setLlmMenuOpen((v) => !v)}
                data-testid="docs-llm-menu-btn"
              >
                <span>{copied ? "Copied" : "Copy for LLM"}</span>
                <svg
                  width={12}
                  height={12}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {llmMenuOpen && (
                <div
                  className="absolute top-[calc(100%+6px)] right-0 z-60 flex w-60 flex-col gap-0.5 rounded-xl border border-input bg-card p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.16)]"
                  role="menu"
                >
                  <LlmItem
                    title="Copy page as Markdown"
                    sub="Clean Markdown ready for any LLM"
                    onClick={() => void copyMarkdown()}
                  />
                  <LlmItem href={page.mdHref} title="View as Markdown" sub={page.mdHref} />
                  <LlmItem
                    href="/llms.txt"
                    title="Open llms.txt"
                    sub="Structured index for AI agents"
                  />
                  <LlmItem
                    href="/llms-full.txt"
                    title="Open llms-full.txt"
                    sub="Full docs in one Markdown file"
                  />
                  <div className="mx-1.5 my-1 h-px bg-border" />
                  <LlmItem
                    href={`https://chatgpt.com/?q=${aiPrompt}`}
                    title="Open in ChatGPT"
                    sub="Ask questions about this page"
                    external
                  />
                  <LlmItem
                    href={`https://claude.ai/new?q=${aiPrompt}`}
                    title="Open in Claude"
                    sub="Ask questions about this page"
                    external
                  />
                </div>
              )}
            </div>
          </>
        }
      />
      <DrawerLayout
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        gridClass="grid-cols-[260px_minmax(0,1fr)_224px] max-[1180px]:grid-cols-[248px_minmax(0,1fr)] max-[860px]:grid-cols-[minmax(0,1fr)]"
        asideClass="flex flex-col justify-between gap-6 pt-[22px] max-[860px]:w-[min(296px,84vw)]"
        asideLabel="Documentation sidebar"
        aside={
          <>
            <nav aria-label="Documentation sections">
              {site.sections.map((s) => (
                <div key={s.id} className="mb-5">
                  <h2 className="m-0 mb-1.5 px-2.5 text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground uppercase">
                    {s.title}
                  </h2>
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {s.items.map((item) => {
                      const active = item.href === page.href;
                      return (
                        <li key={item.href}>
                          <a
                            href={item.href}
                            className={`${SIDEBAR_LINK}${active ? " bg-muted font-semibold text-foreground" : ""}`}
                            aria-current={active ? "page" : undefined}
                            onClick={() => setDrawerOpen(false)}
                          >
                            <span>{item.title}</span>
                            {item.badge && (
                              <span className={DOCS_INLINE_BADGE_CLASS}>{item.badge}</span>
                            )}
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </nav>
            <div className="flex flex-col gap-1 border-t border-border pt-3.5">
              {site.hasOpenApi && (
                <a href="/openapi" className={SIDEBAR_LINK}>
                  <span>API Reference</span>
                  <span className={DOCS_INLINE_BADGE_CLASS}>OAS</span>
                </a>
              )}
              <a href="/changelog" className={SIDEBAR_LINK}>
                <span>Changelog</span>
              </a>
              <a href="/llms.txt" className={SIDEBAR_LINK}>
                <span>llms.txt</span>
              </a>
            </div>
          </>
        }
        right={
          <aside
            className="sticky top-[58px] h-[calc(100dvh-58px)] overflow-y-auto pt-9 pr-[18px] pb-8 pl-2.5 max-[1180px]:hidden"
            aria-label="On this page"
          >
            {page.headings.length > 0 && (
              <>
                <h2 className="m-0 mb-2.5 text-xs font-semibold text-foreground">On this page</h2>
                <ul className="m-0 flex list-none flex-col gap-1.5 border-l border-border p-0">
                  {page.headings.map((h) => (
                    <li key={h.id}>
                      <a
                        href={`#${h.id}`}
                        className={`block py-0.5 leading-[1.4] text-muted-foreground no-underline hover:text-foreground ${tocDepth(h.depth)}`}
                      >
                        {h.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="mt-[22px] flex flex-col gap-2 border-t border-border pt-4">
              {[
                [page.mdHref, `View Markdown (${page.mdHref})`],
                ["/llms.txt", "llms.txt"],
                ["/llms-full.txt", "llms-full.txt"],
              ].map(([href, label]) => (
                <a
                  key={href}
                  href={href}
                  className="text-[12.5px] text-muted-foreground no-underline hover:text-foreground"
                >
                  {label}
                </a>
              ))}
            </div>
          </aside>
        }
      >
        <main className="mx-auto w-full min-w-0 max-w-[52rem] px-[clamp(20px,4vw,48px)] pt-9 pb-[84px]">
          <header className="mb-7 border-b border-border pb-6">
            <div className="mb-2.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-muted-foreground">
              <span>Docs</span>
              <span aria-hidden="true">/</span>
              <span>{page.section}</span>
            </div>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <h1
                className="m-0 text-[clamp(1.9rem,3.8vw,2.55rem)] font-bold leading-[1.12] tracking-[-0.035em]"
                data-testid="docs-heading"
              >
                {page.title}
              </h1>
              <button
                type="button"
                className={KC_BTN_CLASS}
                onClick={() => void copyMarkdown()}
                data-testid="docs-copy-markdown"
              >
                {copied ? "Copied" : "Copy Markdown"}
              </button>
            </div>
            {page.description && (
              <p className="mt-3 mb-0 max-w-[64ch] text-base leading-[1.55] text-muted-foreground">
                {page.description}
              </p>
            )}
          </header>
          <article className={KC_PROSE_CLASS}>{page.content}</article>
          <ContentPager prev={page.prev} next={page.next} />
        </main>
      </DrawerLayout>

      {searchOpen && (
        <div
          className="fixed inset-0 z-80 flex items-start justify-center bg-black/50 px-4 pt-[min(12dvh,96px)] pb-6"
          onClick={() => setSearchOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Search documentation"
        >
          <div
            className="w-[min(580px,100%)] overflow-hidden rounded-2xl border border-input bg-card shadow-[0_24px_64px_rgba(0,0,0,0.28)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
              <SearchIcon size={16} />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActiveHit((i) => Math.min(Math.max(0, hits.length - 1), i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActiveHit((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && hits[activeHit])
                    window.location.href = hits[activeHit]!.href;
                }}
                placeholder="Search documentation…"
                aria-label="Search documentation"
                className="min-w-0 flex-1 border-0 bg-transparent font-sans text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
              />
              <span className={KC_KBD_CLASS}>Esc</span>
            </div>
            <div className="max-h-[min(60dvh,420px)] overflow-y-auto p-2">
              {hits.length > 0 ? (
                hits.map((hit, idx) => (
                  <a
                    key={hit.href}
                    href={hit.href}
                    className={`flex flex-col gap-0.5 rounded-[10px] px-3 py-2.5 text-foreground no-underline hover:bg-muted${idx === activeHit ? " bg-muted" : ""}`}
                    onMouseEnter={() => setActiveHit(idx)}
                    onClick={() => setSearchOpen(false)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{hit.title}</span>
                      <span className="text-[11.5px] text-muted-foreground">{hit.section}</span>
                    </div>
                    {hit.excerpt && (
                      <span className="text-[12.5px] leading-[1.4] text-muted-foreground wrap-anywhere">
                        {hit.excerpt}
                      </span>
                    )}
                  </a>
                ))
              ) : (
                <div className="px-4 py-7 text-center text-sm text-muted-foreground">
                  No matching documentation pages.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
