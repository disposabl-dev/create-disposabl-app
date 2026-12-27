import { readFileSync, statSync } from "node:fs";
import { extname, join, posix, relative, sep } from "node:path";
import type { BlogPostSummary } from "../client/blog/types";
import { readProjectManifest } from "./_util";
import {
  buildExcerpt,
  extractFirstHeading,
  extractHeadings,
  formatContentMarkdown,
  formatIsoDate,
  humanizeSlug,
  isHiddenFrontmatter,
  scanMarkdownFiles,
  splitFrontmatter,
  stripLeadingH1,
  stripQuotes,
  strMeta,
} from "./markdown-utils";

export interface RawBlogPost extends BlogPostSummary {
  filePath: string;
  relPath: string;
  body: string;
  markdown: string;
  headings: Array<{ depth: number; title: string; id: string }>;
}
export interface CollectedBlog {
  appName: string;
  hasBlog: boolean;
  posts: RawBlogPost[];
  tags: string[];
}

const estimateReadingTime = (body: string) =>
  `${Math.max(
    1,
    Math.ceil(
      body
        .replace(/```[\s\S]*?```/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean).length / 220,
    ),
  )} min read`;
const parseTags = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? [...new Set(raw.map((i) => stripQuotes(String(i))).filter(Boolean))]
    : typeof raw === "string"
      ? [...new Set(raw.split(/[,|]+/).map(stripQuotes).filter(Boolean))]
      : [];

export const formatBlogPostMarkdown = (
  appName: string,
  post: Pick<RawBlogPost, "title" | "description" | "date" | "author" | "tags" | "body" | "href">,
): string =>
  formatContentMarkdown({
    title: post.title,
    metaLine:
      [
        post.date,
        post.author ? `By ${post.author}` : "",
        post.tags.length ? `Tags: ${post.tags.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || undefined,
    description: post.description,
    body: post.body,
    source: `${appName} Blog (${post.href})`,
  });

export const formatBlogIndexMarkdown = (blog: CollectedBlog): string =>
  [
    `# ${blog.appName} Blog`,
    "",
    ...blog.posts.map((p) => `- [${p.title}](${p.mdHref}) (${p.dateLabel}) — ${p.description}`),
  ]
    .join("\n")
    .trimEnd() + "\n";

const esc = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function formatBlogRssXml(blog: CollectedBlog, siteUrl = ""): string {
  const base = siteUrl.replace(/\/+$/, "");
  const items = blog.posts
    .map((p) => {
      const link = `${base}${p.href}`,
        pubDate = /^\d{4}-\d{2}-\d{2}$/.test(p.date)
          ? new Date(`${p.date}T00:00:00Z`).toUTCString()
          : new Date().toUTCString();
      return `    <item>\n      <title>${esc(p.title)}</title>\n      <link>${esc(link)}</link>\n      <guid isPermaLink="true">${esc(link)}</guid>\n      <pubDate>${pubDate}</pubDate>\n      <description>${esc(p.description)}</description>\n    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>${esc(blog.appName)} Blog</title>\n    <link>${esc(`${base}/blog`)}</link>\n    <description>${esc(`Articles and updates from ${blog.appName}.`)}</description>\n${items}\n  </channel>\n</rss>\n`;
}

export function collectBlog(rootDir: string): CollectedBlog {
  const appName = readProjectManifest(rootDir).name?.trim() || "App",
    blogDir = join(rootDir, "blog"),
    files = scanMarkdownFiles(blogDir);
  if (!files.length) return { appName, hasBlog: false, posts: [], tags: [] };
  const posts: RawBlogPost[] = [],
    tagSet = new Set<string>();
  for (const filePath of files) {
    const { meta, body } = splitFrontmatter(readFileSync(filePath, "utf8"));
    if (isHiddenFrontmatter(meta)) continue;
    const relPath = relative(blogDir, filePath).split(sep).join(posix.sep),
      segments = relPath.slice(0, -extname(relPath).length).split("/").filter(Boolean);
    const rawFile = segments[segments.length - 1] || "post",
      datePrefix = /^(\d{4}-\d{2}-\d{2})[-_]+(.+)$/.exec(rawFile),
      slugLeaf = datePrefix ? datePrefix[2]! : rawFile;
    const slug = (
      slugLeaf.toLowerCase() === "index" && segments.length > 1
        ? segments.slice(0, -1)
        : [...segments.slice(0, -1), slugLeaf]
    ).join("/");
    if (!slug) continue;
    const date =
      typeof meta.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(meta.date.trim())
        ? meta.date.trim().slice(0, 10)
        : datePrefix
          ? datePrefix[1]!
          : statSync(filePath).mtime.toISOString().slice(0, 10);
    const title = strMeta(meta.title) || extractFirstHeading(body) || humanizeSlug(slugLeaf),
      cleanBody = stripLeadingH1(body, title);
    const description =
      strMeta(meta.description) || strMeta(meta.summary) || buildExcerpt(cleanBody, 220);
    const author = strMeta(meta.author),
      authorRole = strMeta(meta.authorrole),
      cover = strMeta(meta.cover) || strMeta(meta.image),
      tags = parseTags(meta.tags ?? meta.tag);
    for (const t of tags) tagSet.add(t);
    const href = `/blog/${slug}`;
    posts.push({
      slug,
      href,
      mdHref: `/blog/${slug}.md`,
      filePath,
      relPath,
      title,
      description,
      date,
      dateLabel: formatIsoDate(date),
      ...(author ? { author } : {}),
      ...(authorRole ? { authorRole } : {}),
      tags,
      readingTime: estimateReadingTime(cleanBody),
      ...(cover ? { cover } : {}),
      ...(meta.featured === true ? { featured: true } : {}),
      body: cleanBody,
      markdown: formatBlogPostMarkdown(appName, {
        title,
        description,
        date,
        author,
        tags,
        body: cleanBody,
        href,
      }),
      headings: extractHeadings(cleanBody),
    });
  }
  if (!posts.length) return { appName, hasBlog: false, posts: [], tags: [] };
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  return { appName, hasBlog: true, posts, tags: [...tagSet].sort((a, b) => a.localeCompare(b)) };
}

export const discoverBlogPaths = (rootDir: string): string[] => {
  const b = collectBlog(rootDir);
  return b.hasBlog ? ["/blog", ...b.posts.map((p) => p.href)] : [];
};

export function resolveBlogByPath(blog: CollectedBlog, pathname: string) {
  const empty = { isIndex: false, post: null, prev: null, next: null };
  if (!blog.hasBlog) return empty;
  const normalized = pathname.replace(/\/+$/, "") || "/blog";
  if (normalized === "/blog") return { ...empty, isIndex: true };
  const index = blog.posts.findIndex((p) => p.slug === normalized.replace(/^\/blog\//, ""));
  if (index < 0) return empty;
  const link = (i: number) =>
    blog.posts[i] ? { title: blog.posts[i]!.title, href: blog.posts[i]!.href } : null;
  return { isIndex: false, post: blog.posts[index]!, prev: link(index + 1), next: link(index - 1) };
}
