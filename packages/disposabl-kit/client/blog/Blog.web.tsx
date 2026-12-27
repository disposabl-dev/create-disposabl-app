import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import {
  ContentPager,
  ContentTopbar,
  FilterPills,
  KC_BTN_CLASS,
  KC_HIDE_MOBILE_CLASS,
  KC_NAV_LINK_CLASS,
  KC_PAGE_CLASS,
  KC_PROSE_CLASS,
  SearchField,
  matchesQuery,
  useCopyFeedback,
} from "../content/Topbar.web";
import type { BlogIndexDocument, BlogPostData } from "./types";

const CHIP =
  "inline-flex h-[22px] items-center rounded-full bg-muted px-2 text-[11.5px] font-medium text-muted-foreground";
const BlogNav = ({
  hasDocs,
  hasOpenApi,
  extra,
}: {
  hasDocs?: boolean;
  hasOpenApi?: boolean;
  extra: ReactNode;
}) => (
  <>
    {hasDocs && (
      <a href="/docs" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
        Docs
      </a>
    )}
    {hasOpenApi && (
      <a href="/openapi" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
        API
      </a>
    )}
    {extra}
  </>
);
const PostMeta = ({
  date,
  dateLabel,
  readingTime,
  author,
  tags,
}: {
  date: string;
  dateLabel: string;
  readingTime: string;
  author?: string;
  tags?: string[];
}) => (
  <div className="flex flex-wrap items-center gap-2 text-[12.5px] tabular-nums text-muted-foreground">
    <time dateTime={date}>{dateLabel}</time>
    <span aria-hidden="true">·</span>
    <span>{readingTime}</span>
    {author && (
      <>
        <span aria-hidden="true">·</span>
        <span>{author}</span>
      </>
    )}
    {tags?.map((tag) => (
      <span key={tag} className={CHIP}>
        {tag}
      </span>
    ))}
  </div>
);
const TagList = ({ tags, className }: { tags: string[]; className: string }) =>
  tags.length > 0 ? (
    <div className={`mt-auto flex flex-wrap items-center gap-1.5 ${className}`}>
      {tags.map((t) => (
        <span key={t} className={CHIP}>
          {t}
        </span>
      ))}
    </div>
  ) : null;

export function BlogIndexPage({
  document: doc,
  logo,
}: {
  document: BlogIndexDocument;
  logo?: ReactNode;
}) {
  const [query, setQuery] = useState(""),
    [selectedTag, setSelectedTag] = useState(""),
    deferredQuery = useDeferredValue(query);
  const filteredPosts = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return doc.posts.filter(
      (p) =>
        (!selectedTag || p.tags.includes(selectedTag)) &&
        matchesQuery(q, [p.title, p.description, p.author, ...p.tags]),
    );
  }, [doc.posts, deferredQuery, selectedTag]);
  const featured =
    !query && !selectedTag
      ? (filteredPosts.find((p) => p.featured) ?? filteredPosts[0] ?? null)
      : null;
  const remaining = featured
      ? filteredPosts.filter((p) => p.slug !== featured.slug)
      : filteredPosts,
    appName = doc.appName || "App";
  const tagPills = [
    {
      key: "all",
      label: `All (${doc.posts.length})`,
      active: !selectedTag,
      onClick: () => setSelectedTag(""),
    },
    ...doc.tags.map((tag) => ({
      key: tag,
      label: tag,
      active: selectedTag === tag,
      onClick: () => setSelectedTag(selectedTag === tag ? "" : tag),
    })),
  ];

  return (
    <div className={KC_PAGE_CLASS} data-testid="blog-index-view">
      <ContentTopbar
        appName={appName}
        logo={logo}
        badge="Blog"
        narrow
        actions={
          <BlogNav
            hasDocs={doc.hasDocs}
            hasOpenApi={doc.hasOpenApi}
            extra={
              <>
                <a href="/blog/rss.xml" className={KC_BTN_CLASS}>
                  RSS
                </a>
                <a href="/blog.md" className={`${KC_BTN_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                  Markdown
                </a>
              </>
            }
          />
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
          <FilterPills items={tagPills} ariaLabel="Filter by tag" />
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="Search articles…"
            ariaLabel="Search blog articles"
            className="flex h-[38px] w-[min(260px,100%)] items-center gap-2 rounded-[10px] border border-border bg-card px-3 focus-within:border-foreground"
          />
        </section>
        {featured && (
          <a
            href={featured.href}
            className={`mb-8 grid gap-5 rounded-[18px] border border-border bg-card p-7 text-foreground no-underline hover:border-input ${featured.cover ? "grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] items-center max-[780px]:grid-cols-[minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)]"}`}
          >
            <div>
              <PostMeta
                date={featured.date}
                dateLabel={featured.dateLabel}
                readingTime={featured.readingTime}
                author={featured.author}
              />
              <h2 className="mt-2.5 mb-2 text-[clamp(1.45rem,2.8vw,2rem)] font-bold leading-[1.16] tracking-[-0.03em]">
                {featured.title}
              </h2>
              <p className="m-0 text-sm leading-[1.55] text-muted-foreground">
                {featured.description}
              </p>
              <TagList tags={featured.tags} className="pt-2.5" />
            </div>
            {featured.cover && (
              <img
                src={featured.cover}
                alt=""
                className="aspect-[16/10] w-full rounded-xl border border-border object-cover"
              />
            )}
          </a>
        )}
        {remaining.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-[18px]">
            {remaining.map((post) => (
              <a
                key={post.slug}
                href={post.href}
                className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-5 text-foreground no-underline hover:border-input"
              >
                {post.cover && (
                  <img
                    src={post.cover}
                    alt=""
                    className="aspect-video w-full rounded-[10px] border border-border object-cover"
                  />
                )}
                <PostMeta
                  date={post.date}
                  dateLabel={post.dateLabel}
                  readingTime={post.readingTime}
                />
                <h2 className="m-0 text-lg font-semibold leading-[1.3] tracking-[-0.02em]">
                  {post.title}
                </h2>
                <p className="m-0 text-sm leading-[1.55] text-muted-foreground">
                  {post.description}
                </p>
                <TagList tags={post.tags} className="pt-1.5" />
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
  );
}

export function BlogPostPage({
  appName,
  post,
  logo,
  hasDocs = false,
  hasOpenApi = false,
}: {
  appName: string;
  post: BlogPostData<ReactNode>;
  logo?: ReactNode;
  hasDocs?: boolean;
  hasOpenApi?: boolean;
}) {
  const [copied, copy] = useCopyFeedback(1700);
  return (
    <div className={KC_PAGE_CLASS} data-testid="blog-post-view">
      <ContentTopbar
        appName={appName || "App"}
        logo={logo}
        badge="Blog"
        narrow
        actions={
          <BlogNav
            hasDocs={hasDocs}
            hasOpenApi={hasOpenApi}
            extra={
              <>
                <a href={post.mdHref} className={`${KC_BTN_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                  View .md
                </a>
                <button
                  type="button"
                  className={KC_BTN_CLASS}
                  onClick={() => void copy(post.markdown)}
                >
                  {copied ? "Copied" : "Copy for LLM"}
                </button>
              </>
            }
          />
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
          <PostMeta
            date={post.date}
            dateLabel={post.dateLabel}
            readingTime={post.readingTime}
            tags={post.tags}
          />
          <h1
            className="my-3 text-[clamp(1.9rem,4.4vw,2.75rem)] font-bold leading-[1.1] tracking-[-0.038em]"
            data-testid="blog-post-heading"
          >
            {post.title}
          </h1>
          {post.description && (
            <p className="mt-0 mb-[18px] text-[17px] leading-[1.55] text-muted-foreground">
              {post.description}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {post.author ? (
              <div className="text-sm font-semibold text-foreground">
                {post.author}
                {post.authorRole && (
                  <span className="font-normal text-muted-foreground"> · {post.authorRole}</span>
                )}
              </div>
            ) : (
              <span />
            )}
            <a href="/llms.txt" className={KC_BTN_CLASS}>
              llms.txt
            </a>
          </div>
        </header>
        {post.cover && (
          <img
            src={post.cover}
            alt=""
            className="mb-7 max-h-[440px] w-full rounded-2xl border border-border object-cover"
          />
        )}
        <article className={KC_PROSE_CLASS}>{post.content}</article>
        <ContentPager
          prev={post.prev}
          next={post.next}
          prevLabel="Older"
          nextLabel="Newer"
          ariaLabel="More articles"
        />
      </main>
    </div>
  );
}
