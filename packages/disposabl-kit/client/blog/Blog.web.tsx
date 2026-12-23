import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ContentTopbar,
  KC_BTN_CLASS,
  KC_HIDE_MOBILE_CLASS,
  KC_NAV_LINK_CLASS,
  KC_PAGE_CLASS,
  KC_PAGER_CARD_CLASS,
  KC_PAGER_CLASS,
  KC_PAGER_LABEL_CLASS,
  KC_PAGER_NEXT_CLASS,
  KC_PAGER_TITLE_CLASS,
  KC_PROSE_CLASS,
  SearchIcon,
} from '../content/Topbar.web'
import type { BlogIndexDocument, BlogPostData } from './types'

const TAG_PILL_BASE =
  'inline-flex h-8 cursor-pointer items-center rounded-full border px-3 font-sans text-[12.5px] font-medium'
const TAG_PILL_INACTIVE = `${TAG_PILL_BASE} border-border bg-transparent text-muted-foreground hover:border-input hover:text-foreground`
const TAG_PILL_ACTIVE = `${TAG_PILL_BASE} border-transparent bg-primary text-primary-foreground`
const BLOG_CHIP_CLASS =
  'inline-flex h-[22px] items-center rounded-full bg-muted px-2 text-[11.5px] font-medium text-muted-foreground'
const BLOG_META_ROW_CLASS =
  'flex flex-wrap items-center gap-2 text-[12.5px] tabular-nums text-muted-foreground'

export function BlogIndexPage({
  document: doc,
  logo,
}: {
  document: BlogIndexDocument
  logo?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState('')
  const deferredQuery = useDeferredValue(query)

  const filteredPosts = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return doc.posts.filter((post) => {
      if (selectedTag && !post.tags.includes(selectedTag)) return false
      if (!q) return true
      return (
        post.title.toLowerCase().includes(q) ||
        post.description.toLowerCase().includes(q) ||
        (post.author ?? '').toLowerCase().includes(q) ||
        post.tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [doc.posts, deferredQuery, selectedTag])

  const featured =
    !query && !selectedTag ? filteredPosts.find((p) => p.featured) ?? filteredPosts[0] ?? null : null
  const remaining = featured ? filteredPosts.filter((p) => p.slug !== featured.slug) : filteredPosts
  const appName = doc.appName || 'App'

  return (
    <div className={KC_PAGE_CLASS} data-testid="blog-index-view">
      <ContentTopbar
        appName={appName}
        logo={logo}
        badge="Blog"
        narrow
        actions={
          <>
            {doc.hasDocs ? (
              <a href="/docs" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                Docs
              </a>
            ) : null}
            {doc.hasOpenApi ? (
              <a href="/openapi" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                API
              </a>
            ) : null}
            <a href="/blog/rss.xml" className={KC_BTN_CLASS}>
              RSS
            </a>
            <a href="/blog.md" className={`${KC_BTN_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
              Markdown
            </a>
          </>
        }
      />

      <main className="mx-auto w-full max-w-[1080px] pt-11 pr-[max(20px,env(safe-area-inset-right,0px))] pb-[84px] pl-[max(20px,env(safe-area-inset-left,0px))]">
        <section className="mb-8">
          <h1
            className="m-0 text-[clamp(2rem,4.8vw,3rem)] font-bold leading-[1.08] tracking-[-0.04em]"
            data-testid="blog-heading"
          >
            Blog
          </h1>
          <p className="mt-2.5 mb-0 max-w-[56ch] text-[16.5px] leading-normal text-muted-foreground">
            Stories, releases, and engineering notes from {appName}.
          </p>
        </section>

        <section
          className="mb-8 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-6"
          aria-label="Filter articles"
        >
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
            <button
              type="button"
              className={selectedTag === '' ? TAG_PILL_ACTIVE : TAG_PILL_INACTIVE}
              onClick={() => setSelectedTag('')}
            >
              All ({doc.posts.length})
            </button>
            {doc.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={selectedTag === tag ? TAG_PILL_ACTIVE : TAG_PILL_INACTIVE}
                onClick={() => setSelectedTag(selectedTag === tag ? '' : tag)}
              >
                {tag}
              </button>
            ))}
          </div>

          <div className="flex h-[38px] w-[min(260px,100%)] items-center gap-2 rounded-[10px] border border-border bg-card px-3 focus-within:border-foreground">
            <SearchIcon />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search articles…"
              aria-label="Search blog articles"
              className="h-full min-w-0 flex-1 border-0 bg-transparent font-sans text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
        </section>

        {featured ? (
          <a
            href={featured.href}
            className={`mb-8 grid gap-5 rounded-[18px] border border-border bg-card p-7 text-foreground no-underline hover:border-input ${
              featured.cover
                ? 'grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] items-center max-[780px]:grid-cols-[minmax(0,1fr)]'
                : 'grid-cols-[minmax(0,1fr)]'
            }`}
          >
            <div>
              <div className={BLOG_META_ROW_CLASS}>
                <time dateTime={featured.date}>{featured.dateLabel}</time>
                <span aria-hidden="true">·</span>
                <span>{featured.readingTime}</span>
                {featured.author ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{featured.author}</span>
                  </>
                ) : null}
              </div>
              <h2 className="mt-2.5 mb-2 text-[clamp(1.45rem,2.8vw,2rem)] font-bold leading-[1.16] tracking-[-0.03em]">
                {featured.title}
              </h2>
              <p className="m-0 text-sm leading-[1.55] text-muted-foreground">
                {featured.description}
              </p>
              {featured.tags.length > 0 ? (
                <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5">
                  {featured.tags.map((tag) => (
                    <span key={tag} className={BLOG_CHIP_CLASS}>
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            {featured.cover ? (
              <img
                src={featured.cover}
                alt=""
                className="aspect-[16/10] w-full rounded-xl border border-border object-cover"
              />
            ) : null}
          </a>
        ) : null}

        {remaining.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-[18px]">
            {remaining.map((post) => (
              <a
                key={post.slug}
                href={post.href}
                className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-5 text-foreground no-underline hover:border-input"
              >
                {post.cover ? (
                  <img
                    src={post.cover}
                    alt=""
                    className="aspect-video w-full rounded-[10px] border border-border object-cover"
                  />
                ) : null}
                <div className={BLOG_META_ROW_CLASS}>
                  <time dateTime={post.date}>{post.dateLabel}</time>
                  <span aria-hidden="true">·</span>
                  <span>{post.readingTime}</span>
                </div>
                <h2 className="m-0 text-lg font-semibold leading-[1.3] tracking-[-0.02em]">
                  {post.title}
                </h2>
                <p className="m-0 text-sm leading-[1.55] text-muted-foreground">
                  {post.description}
                </p>
                {post.tags.length > 0 ? (
                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1.5">
                    {post.tags.map((tag) => (
                      <span key={tag} className={BLOG_CHIP_CLASS}>
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}
              </a>
            ))}
          </div>
        ) : !featured ? (
          <div className="py-12 text-muted-foreground">
            <p>No matching articles found.</p>
          </div>
        ) : null}
      </main>
    </div>
  )
}

export function BlogPostPage({
  appName,
  post,
  logo,
  hasDocs = false,
  hasOpenApi = false,
}: {
  appName: string
  post: BlogPostData<ReactNode>
  logo?: ReactNode
  hasDocs?: boolean
  hasOpenApi?: boolean
}) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1700)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(post.markdown)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  return (
    <div className={KC_PAGE_CLASS} data-testid="blog-post-view">
      <ContentTopbar
        appName={appName || 'App'}
        logo={logo}
        badge="Blog"
        narrow
        actions={
          <>
            {hasDocs ? (
              <a href="/docs" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                Docs
              </a>
            ) : null}
            {hasOpenApi ? (
              <a href="/openapi" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                API
              </a>
            ) : null}
            <a href={post.mdHref} className={`${KC_BTN_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
              View .md
            </a>
            <button type="button" className={KC_BTN_CLASS} onClick={() => void copyMarkdown()}>
              {copied ? 'Copied' : 'Copy for LLM'}
            </button>
          </>
        }
      />

      <main className="mx-auto w-full max-w-[48rem] pt-9 pr-[max(20px,env(safe-area-inset-right,0px))] pb-[88px] pl-[max(20px,env(safe-area-inset-left,0px))]">
        <a
          href="/blog"
          className="mb-[18px] inline-flex min-h-[34px] items-center gap-1.5 text-[13.5px] font-medium text-muted-foreground no-underline hover:text-foreground"
        >
          ← All articles
        </a>

        <header className="mb-7 border-b border-border pb-6">
          <div className={BLOG_META_ROW_CLASS}>
            <time dateTime={post.date}>{post.dateLabel}</time>
            <span aria-hidden="true">·</span>
            <span>{post.readingTime}</span>
            {post.tags.map((tag) => (
              <span key={tag} className={BLOG_CHIP_CLASS}>
                {tag}
              </span>
            ))}
          </div>
          <h1
            className="my-3 text-[clamp(1.9rem,4.4vw,2.75rem)] font-bold leading-[1.1] tracking-[-0.038em]"
            data-testid="blog-post-heading"
          >
            {post.title}
          </h1>
          {post.description ? (
            <p className="mt-0 mb-[18px] text-[17px] leading-[1.55] text-muted-foreground">
              {post.description}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {post.author ? (
              <div className="text-sm font-semibold text-foreground">
                {post.author}
                {post.authorRole ? (
                  <span className="font-normal text-muted-foreground"> · {post.authorRole}</span>
                ) : null}
              </div>
            ) : (
              <span />
            )}
            <a href="/llms.txt" className={KC_BTN_CLASS}>
              llms.txt
            </a>
          </div>
        </header>

        {post.cover ? (
          <img
            src={post.cover}
            alt=""
            className="mb-7 max-h-[440px] w-full rounded-2xl border border-border object-cover"
          />
        ) : null}

        <article className={KC_PROSE_CLASS}>{post.content}</article>

        {post.prev || post.next ? (
          <nav className={KC_PAGER_CLASS} aria-label="More articles">
            {post.prev ? (
              <a href={post.prev.href} className={KC_PAGER_CARD_CLASS}>
                <span className={KC_PAGER_LABEL_CLASS}>Older</span>
                <span className={KC_PAGER_TITLE_CLASS}>← {post.prev.title}</span>
              </a>
            ) : null}
            {post.next ? (
              <a
                href={post.next.href}
                className={`${KC_PAGER_CARD_CLASS} ${KC_PAGER_NEXT_CLASS}`}
              >
                <span className={KC_PAGER_LABEL_CLASS}>Newer</span>
                <span className={KC_PAGER_TITLE_CLASS}>{post.next.title} →</span>
              </a>
            ) : null}
          </nav>
        ) : null}
      </main>
    </div>
  )
}
