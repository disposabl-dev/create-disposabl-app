import { readFileSync, statSync } from "node:fs";
import { extname, join, posix, relative, sep } from "node:path";
import type { BlogPostSummary } from "../client/blog/types";
import { readProjectManifest } from "./_util";
import {
  buildExcerpt, extractFirstHeading, extractHeadings, formatIsoDate, humanizeSlug,
  isHiddenFrontmatter, scanMarkdownFiles, splitFrontmatter, stripLeadingH1, stripQuotes,
} from "./markdown-utils";

export interface RawBlogPost extends BlogPostSummary {
  filePath: string; relPath: string; body: string; markdown: string; headings: Array<{ depth: number; title: string; id: string }>;
}
export interface CollectedBlog { appName: string; hasBlog: boolean; posts: RawBlogPost[]; tags: string[] }

const estimateReadingTime = (body: string) =>
  `${Math.max(1, Math.ceil(body.replace(/```[\s\S]*?```/g, " ").trim().split(/\s+/).filter(Boolean).length / 220))} min read`;

const parseTags = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.map((i) => stripQuotes(String(i))).filter(Boolean))]
    : typeof raw === "string" ? [...new Set(raw.split(/[,|]+/).map(stripQuotes).filter(Boolean))] : [];

export function formatBlogPostMarkdown(appName: string, post: Pick<RawBlogPost, "title" | "description" | "date" | "author" | "tags" | "body" | "href">): string {
  const lines = [`# ${post.title}`];
  const meta = [post.date, post.author ? `By ${post.author}` : "", post.tags.length ? `Tags: ${post.tags.join(", ")}` : ""].filter(Boolean);
  if (meta.length) lines.push("", `*${meta.join(" · ")}*`);
  if (post.description) lines.push("", `> ${post.description}`);
  const cleanBody = stripLeadingH1(post.body, post.title).trim();
  if (cleanBody) lines.push("", cleanBody);
  lines.push("", "---", `Source: ${appName} Blog (${post.href})`);
  return lines.join("\n").trimEnd() + "\n";
}

export const formatBlogIndexMarkdown = (blog: CollectedBlog): string =>
  [`# ${blog.appName} Blog`, "", ...blog.posts.map((p) => `- [${p.title}](${p.mdHref}) (${p.dateLabel}) — ${p.description}`)].join("\n").trimEnd() + "\n";

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

export function formatBlogRssXml(blog: CollectedBlog, siteUrl = ""): string {
  const base = siteUrl.replace(/\/+$/, "");
  const items = blog.posts.map((post) => {
    const link = `${base}${post.href}`;
    const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(post.date) ? new Date(`${post.date}T00:00:00Z`).toUTCString() : new Date().toUTCString();
    return `    <item>\n      <title>${esc(post.title)}</title>\n      <link>${esc(link)}</link>\n      <guid isPermaLink="true">${esc(link)}</guid>\n      <pubDate>${pubDate}</pubDate>\n      <description>${esc(post.description)}</description>\n    </item>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>${esc(blog.appName)} Blog</title>\n    <link>${esc(`${base}/blog`)}</link>\n    <description>${esc(`Articles and updates from ${blog.appName}.`)}</description>\n${items}\n  </channel>\n</rss>\n`;
}

const strMeta = (v: unknown) => (typeof v === "string" && v.trim() ? stripQuotes(v) : undefined);

export function collectBlog(rootDir: string): CollectedBlog {
  const appName = readProjectManifest(rootDir).name?.trim() || "App";
  const blogDir = join(rootDir, "blog"), files = scanMarkdownFiles(blogDir);
  if (!files.length) return { appName, hasBlog: false, posts: [], tags: [] };

  const posts: RawBlogPost[] = [], tagSet = new Set<string>();
  for (const filePath of files) {
    const { meta, body } = splitFrontmatter(readFileSync(filePath, "utf8"));
    if (isHiddenFrontmatter(meta)) continue;
    const relPath = relative(blogDir, filePath).split(sep).join(posix.sep);
    const segments = relPath.slice(0, -extname(relPath).length).split("/").filter(Boolean);
    const rawFile = segments[segments.length - 1] || "post";
    const datePrefix = /^(\d{4}-\d{2}-\d{2})[-_]+(.+)$/.exec(rawFile);
    const slugLeaf = datePrefix ? datePrefix[2]! : rawFile;
    const slug = (slugLeaf.toLowerCase() === "index" && segments.length > 1 ? segments.slice(0, -1) : [...segments.slice(0, -1), slugLeaf]).join("/");
    if (!slug) continue;

    const date = typeof meta.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(meta.date.trim())
      ? meta.date.trim().slice(0, 10) : datePrefix ? datePrefix[1]! : statSync(filePath).mtime.toISOString().slice(0, 10);
    const title = strMeta(meta.title) || extractFirstHeading(body) || humanizeSlug(slugLeaf);
    const cleanBody = stripLeadingH1(body, title);
    const description = strMeta(meta.description) || strMeta(meta.summary) || buildExcerpt(cleanBody, 220);
    const author = strMeta(meta.author), authorRole = strMeta(meta.authorrole), cover = strMeta(meta.cover) || strMeta(meta.image);
    const tags = parseTags(meta.tags ?? meta.tag);
    for (const t of tags) tagSet.add(t);

    const href = `/blog/${slug}`;
    posts.push({
      slug, href, mdHref: `/blog/${slug}.md`, filePath, relPath, title, description, date, dateLabel: formatIsoDate(date),
      ...(author ? { author } : {}), ...(authorRole ? { authorRole } : {}), tags, readingTime: estimateReadingTime(cleanBody),
      ...(cover ? { cover } : {}), ...(meta.featured === true ? { featured: true } : {}),
      body: cleanBody, markdown: formatBlogPostMarkdown(appName, { title, description, date, author, tags, body: cleanBody, href }), headings: extractHeadings(cleanBody),
    });
  }
  if (!posts.length) return { appName, hasBlog: false, posts: [], tags: [] };
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  return { appName, hasBlog: true, posts, tags: [...tagSet].sort((a, b) => a.localeCompare(b)) };
}

export function discoverBlogPaths(rootDir: string): string[] {
  const blog = collectBlog(rootDir);
  return blog.hasBlog ? ["/blog", ...blog.posts.map((p) => p.href)] : [];
}

export function resolveBlogByPath(blog: CollectedBlog, pathname: string) {
  if (!blog.hasBlog) return { isIndex: false, post: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/blog";
  if (normalized === "/blog") return { isIndex: true, post: null, prev: null, next: null };
  const index = blog.posts.findIndex((p) => p.slug === normalized.replace(/^\/blog\//, ""));
  if (index < 0) return { isIndex: false, post: null, prev: null, next: null };
  const prevPost = blog.posts[index + 1] ?? null, nextPost = blog.posts[index - 1] ?? null;
  return {
    isIndex: false, post: blog.posts[index]!,
    prev: prevPost ? { title: prevPost.title, href: prevPost.href } : null,
    next: nextPost ? { title: nextPost.title, href: nextPost.href } : null,
  };
}
