import { existsSync, readFileSync } from "node:fs";
import { extname, join, posix, relative, resolve, sep } from "node:path";
import { formatChangelogMd } from "../client/changelog/helpers";
import type { ChangelogDocument } from "../client/changelog/types";
import type { DocNavSection, DocSearchEntry } from "../client/docs/types";
import { formatOpenApiMarkdown } from "../client/openapi/helpers";
import type { OpenApiSpec } from "../client/openapi/types";
import { toAbsoluteUrl } from "../client/seo/schema";
import { resolveSiteUrl } from "../features";
import { findRepoRoot, readJson, readProjectManifest, writeAtomic, writeStaticFile } from "./_util";
import {
  collectBlog,
  formatBlogIndexMarkdown,
  formatBlogRssXml,
  type CollectedBlog,
} from "./blog-build";
import {
  buildExcerpt,
  extractFirstHeading,
  extractHeadings,
  formatContentMarkdown,
  humanizeSlug,
  isHiddenFrontmatter,
  scanMarkdownFiles,
  splitFrontmatter,
  stripLeadingH1,
  strMeta,
} from "./markdown-utils";
import { collectOpenApiSpec, isApiPlatformEnabled } from "./openapi-build";

export { discoverBlogPaths } from "./blog-build";
export { findRepoRoot };

export interface RawDocPage {
  slug: string;
  href: string;
  mdHref: string;
  filePath: string;
  relPath: string;
  title: string;
  description?: string;
  sectionId: string;
  sectionTitle: string;
  sectionOrder: number;
  order: number;
  badge?: string;
  body: string;
  markdown: string;
  headings: Array<{ depth: number; title: string; id: string }>;
  excerpt: string;
}
export interface CollectedDocs {
  appName: string;
  hasDocs: boolean;
  pages: RawDocPage[];
  sections: DocNavSection[];
  searchIndex: DocSearchEntry[];
}
interface FolderMeta {
  title?: string;
  order?: number;
  pages?: string[];
}

const parseOrder = (v: unknown, fb: number) =>
  typeof v === "number" && Number.isFinite(v)
    ? v
    : typeof v === "string" && /^\d+$/.test(v.trim())
      ? Number(v.trim())
      : fb;

export const formatDocMarkdown = (
  appName: string,
  page: Pick<RawDocPage, "title" | "description" | "body" | "href">,
): string =>
  formatContentMarkdown({
    title: page.title,
    description: page.description,
    body: page.body,
    source: `${appName} Documentation (${page.href})`,
  });

export function collectDocs(rootDir: string): CollectedDocs {
  const appName = readProjectManifest(rootDir).name?.trim() || "App",
    docsDir = join(rootDir, "docs"),
    files = scanMarkdownFiles(docsDir);
  if (!files.length) return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };
  const folderCache = new Map<string, FolderMeta>();
  const getFolderMeta = (folder: string) =>
    folderCache.get(folder) ??
    (folderCache.set(folder, readJson<FolderMeta>(join(docsDir, folder, "_meta.json")) ?? {}),
    folderCache.get(folder)!);

  const pages: RawDocPage[] = [];
  for (const filePath of files) {
    const { meta, body } = splitFrontmatter(readFileSync(filePath, "utf8"));
    if (isHiddenFrontmatter(meta)) continue;
    const relPath = relative(docsDir, filePath).split(sep).join(posix.sep),
      withoutExt = relPath.slice(0, -extname(relPath).length);
    const segments = withoutExt.split("/").filter(Boolean),
      fileName = segments[segments.length - 1] || "index";
    const folder = segments.length > 1 ? segments.slice(0, -1).join("/") : "",
      slugSegments = fileName.toLowerCase() === "index" ? segments.slice(0, -1) : segments;
    const slug = slugSegments.join("/"),
      href = slug ? `/docs/${slug}` : "/docs",
      mdHref = slug ? `/docs/${slug}.md` : "/docs.md";
    const folderMeta = getFolderMeta(folder),
      title =
        strMeta(meta.title) ||
        extractFirstHeading(body) ||
        (slug ? humanizeSlug(slugSegments[slugSegments.length - 1]!) : "Introduction");
    const description = strMeta(meta.description),
      badge = strMeta(meta.badge),
      sectionFromMeta = strMeta(meta.section);
    const sectionId = sectionFromMeta
      ? sectionFromMeta.toLowerCase().replace(/[^a-z0-9]+/g, "-")
      : folder || "getting-started";
    const sectionTitle =
      sectionFromMeta ||
      folderMeta.title ||
      (folder ? humanizeSlug(folder.split("/")[0]!) : "Getting Started");
    const metaIndex = (Array.isArray(folderMeta.pages) ? folderMeta.pages : []).findIndex(
      (p) => p === fileName || p === slug || p === withoutExt,
    );
    const order = parseOrder(
      meta.order,
      fileName.toLowerCase() === "index" && !folder ? -1000 : metaIndex >= 0 ? metaIndex : 500,
    );
    const sectionOrder = parseOrder(
      meta.sectionorder,
      typeof folderMeta.order === "number" ? folderMeta.order : folder ? 20 : 0,
    );
    const cleanBody = stripLeadingH1(body, title);
    pages.push({
      slug,
      href,
      mdHref,
      filePath,
      relPath,
      title,
      description,
      sectionId,
      sectionTitle,
      sectionOrder,
      order,
      badge,
      body: cleanBody,
      markdown: formatDocMarkdown(appName, { title, description, body: cleanBody, href }),
      headings: extractHeadings(cleanBody),
      excerpt: description || buildExcerpt(cleanBody),
    });
  }
  if (!pages.length) return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };

  const sectionMap = new Map<
    string,
    { id: string; title: string; order: number; pages: RawDocPage[] }
  >();
  for (const page of pages) {
    const existing = sectionMap.get(page.sectionId);
    if (existing) {
      existing.pages.push(page);
      existing.order = Math.min(existing.order, page.sectionOrder);
    } else
      sectionMap.set(page.sectionId, {
        id: page.sectionId,
        title: page.sectionTitle,
        order: page.sectionOrder,
        pages: [page],
      });
  }
  const orderedPages: RawDocPage[] = [];
  const sections: DocNavSection[] = [...sectionMap.values()]
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
    .map((sec) => {
      sec.pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
      orderedPages.push(...sec.pages);
      return {
        id: sec.id,
        title: sec.title,
        order: sec.order,
        items: sec.pages.map((p) => ({
          slug: p.slug,
          href: p.href,
          title: p.title,
          ...(p.description ? { description: p.description } : {}),
          ...(p.badge ? { badge: p.badge } : {}),
          order: p.order,
        })),
      };
    });
  return {
    appName,
    hasDocs: true,
    pages: orderedPages,
    sections,
    searchIndex: orderedPages.map((p) => ({
      slug: p.slug,
      href: p.href,
      title: p.title,
      section: p.sectionTitle,
      description: p.description || "",
      headings: p.headings.map((h) => h.title),
      excerpt: p.excerpt,
    })),
  };
}

const writeContentFlags = (rootDir: string, hasDocs: boolean, hasBlog: boolean) => {
  if (existsSync(join(rootDir, "apps/app")))
    writeAtomic(
      join(rootDir, "apps/app/content.generated.ts"),
      `// Generated by @disposabl/kit. Do not edit.\nexport const hasDocs = ${hasDocs}\nexport const hasBlog = ${hasBlog}\n`,
    );
};

export function discoverContentPaths(rootDir = findRepoRoot()) {
  const docs = collectDocs(rootDir),
    blog = collectBlog(rootDir);
  writeContentFlags(rootDir, docs.hasDocs, blog.hasBlog);
  return {
    hasDocs: docs.hasDocs,
    hasBlog: blog.hasBlog,
    docsPaths: docs.hasDocs ? [...new Set(["/docs", ...docs.pages.map((p) => p.href)])] : [],
    blogPaths: blog.hasBlog ? ["/blog", ...blog.posts.map((p) => p.href)] : [],
  };
}
export const syncContentFlags = (rootDir: string) => {
  const { hasDocs, hasBlog } = discoverContentPaths(rootDir);
  return { hasDocs, hasBlog };
};
export const discoverDocsPaths = (rootDir: string): string[] =>
  discoverContentPaths(rootDir).docsPaths;

export function resolveDocByPath(docs: CollectedDocs, pathname: string) {
  if (!docs.hasDocs || !docs.pages.length) return { page: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/docs",
    slug = normalized === "/docs" ? "" : normalized.replace(/^\/docs\//, "");
  let index = docs.pages.findIndex((p) => p.slug === slug);
  if (index < 0 && slug === "") index = 0;
  if (index < 0) return { page: null, prev: null, next: null };
  const link = (i: number) =>
    docs.pages[i] ? { title: docs.pages[i]!.title, href: docs.pages[i]!.href } : null;
  return { page: docs.pages[index]!, prev: link(index - 1), next: link(index + 1) };
}

export interface LlmsTxtOptions {
  siteUrl?: string;
  description?: string;
  changelog?: ChangelogDocument | null;
  pages?: ReadonlyArray<{ title: string; href: string; description?: string }>;
  includeSitemap?: boolean;
}

export function formatLlmsTxt(
  appName: string,
  docs: CollectedDocs,
  openApiSpec: OpenApiSpec | null,
  blog: CollectedBlog | null = null,
  options: LlmsTxtOptions = {},
): string | null {
  const {
    siteUrl,
    description,
    changelog,
    pages = [],
    includeSitemap = Boolean(siteUrl),
  } = options;
  const hasChangelog = Boolean(changelog && changelog.days.length > 0);
  if (
    !docs.hasDocs &&
    !openApiSpec &&
    !blog?.hasBlog &&
    !hasChangelog &&
    !pages.length &&
    !description
  )
    return null;

  const url = (p: string) => toAbsoluteUrl(p, siteUrl);
  const lines = [
    `# ${appName}`,
    "",
    `> ${description || `Documentation, releases, and machine-readable references for ${appName}.`}`,
    "",
  ];
  if (siteUrl || pages.length) {
    lines.push("## Site", "");
    if (siteUrl)
      lines.push(`- [${appName} Home](${url("/")}): Primary web application and overview.`);
    for (const p of pages) {
      lines.push(`- [${p.title}](${url(p.href)})${p.description ? `: ${p.description}` : ""}`);
    }
    lines.push("");
  }
  if (docs.hasDocs)
    for (const sec of docs.sections)
      lines.push(
        `## ${sec.title}`,
        "",
        ...sec.items.map(
          (i) =>
            `- [${i.title}](${url(i.slug ? `/docs/${i.slug}.md` : "/docs.md")})${i.description ? `: ${i.description}` : ""}`,
        ),
        "",
      );
  if (blog?.hasBlog)
    lines.push(
      "## Blog",
      "",
      `- [Blog Index](${url("/blog.md")}): All published articles and updates.`,
      ...blog.posts.map(
        (p) => `- [${p.title}](${url(p.mdHref)})${p.description ? `: ${p.description}` : ""}`,
      ),
      "",
    );
  if (hasChangelog) {
    const latest = changelog!.days[0];
    lines.push(
      "## Changelog",
      "",
      `- [What’s New (Markdown)](${url("/changelog.md")}): Release notes${latest ? ` (latest: ${latest.label})` : ""}.`,
      `- [Changelog JSON](${url("/changelog.json")}): Structured release history.`,
      `- [Changelog RSS](${url("/changelog/rss.xml")}): RSS 2.0 release feed.`,
      `- [Full Repository Changelog (Markdown)](${url("/changelog-full.md")}): Complete developer commit history.`,
      "",
    );
  }
  if (openApiSpec)
    lines.push(
      "## API Reference",
      "",
      `- [Interactive OpenAPI Explorer](${url("/openapi")}): Visual API reference and interactive playground.`,
      `- [OpenAPI 3.1 Specification (JSON)](${url("/openapi.json")}): Machine-readable OpenAPI 3.1.0 schema.`,
      `- [API Reference (Markdown)](${url("/openapi.md")}): Complete LLM-friendly API reference.`,
      "",
    );
  lines.push(
    "## Optional",
    "",
    `- [Full Documentation Context](${url("/llms-full.txt")}): Complete single-file Markdown export for LLMs.`,
    ...(includeSitemap
      ? [`- [XML Sitemap](${url("/sitemap.xml")}): Canonical indexable URLs.`]
      : []),
    `- [Privacy Policy](${url("/legal/privacy")}): Data handling and privacy commitments.`,
    `- [Terms of Use](${url("/legal/terms-of-use")}): Terms of service.`,
    `- [Support](${url("/legal/support")}): Help and contact details.`,
  );
  return lines.join("\n").trimEnd() + "\n";
}

export function formatLlmsFullTxt(
  appName: string,
  docs: CollectedDocs,
  openApiSpec: OpenApiSpec | null,
  blog: CollectedBlog | null = null,
  options: LlmsTxtOptions = {},
): string | null {
  const { description, changelog } = options;
  const hasChangelog = Boolean(changelog && changelog.days.length > 0);
  if (!docs.hasDocs && !openApiSpec && !blog?.hasBlog && !hasChangelog && !description) return null;
  const parts = [`# ${appName} — Complete Documentation`, ""];
  if (description) parts.push(`> ${description}`, "");
  if (docs.hasDocs) for (const p of docs.pages) parts.push(p.markdown.trimEnd(), "");
  if (blog?.hasBlog) for (const p of blog.posts) parts.push(p.markdown.trimEnd(), "");
  if (hasChangelog) parts.push(formatChangelogMd(changelog!).trimEnd(), "");
  if (openApiSpec) parts.push(formatOpenApiMarkdown(openApiSpec).trimEnd(), "");
  return parts.join("\n").trimEnd() + "\n";
}

export function writeStaticDocsAndOpenApi(
  rootDir: string,
  distDir = resolve(rootDir, "apps/app/dist/static"),
) {
  const docs = collectDocs(rootDir),
    blog = collectBlog(rootDir);
  const manifest = readProjectManifest(rootDir);
  const siteUrl = resolveSiteUrl(manifest);
  writeContentFlags(rootDir, docs.hasDocs, blog.hasBlog);
  if (!existsSync(distDir)) return null;
  const openApi = isApiPlatformEnabled(rootDir) ? collectOpenApiSpec(rootDir) : null;
  if (openApi) {
    writeStaticFile(distDir, "openapi.json", JSON.stringify(openApi, null, 2) + "\n");
    writeStaticFile(distDir, "openapi.md", formatOpenApiMarkdown(openApi));
  }
  if (docs.hasDocs) {
    writeStaticFile(
      distDir,
      "docs.md",
      (docs.pages.find((p) => p.slug === "") ?? docs.pages[0]!).markdown,
    );
    writeStaticFile(
      distDir,
      "docs/search-index.json",
      JSON.stringify(docs.searchIndex, null, 2) + "\n",
    );
    for (const p of docs.pages)
      if (p.slug) writeStaticFile(distDir, `docs/${p.slug}.md`, p.markdown);
  }
  if (blog.hasBlog) {
    writeStaticFile(distDir, "blog.md", formatBlogIndexMarkdown(blog));
    writeStaticFile(
      distDir,
      "blog.json",
      JSON.stringify(
        {
          appName: blog.appName,
          tags: blog.tags,
          posts: blog.posts.map(
            ({ body: _b, markdown: _m, filePath: _f, relPath: _r, headings: _h, ...summary }) =>
              summary,
          ),
        },
        null,
        2,
      ) + "\n",
    );
    writeStaticFile(distDir, "blog/rss.xml", formatBlogRssXml(blog, siteUrl ?? ""));
    for (const p of blog.posts) writeStaticFile(distDir, `blog/${p.slug}.md`, p.markdown);
  }
  const llms = formatLlmsTxt(docs.appName, docs, openApi, blog, { siteUrl }),
    llmsFull = formatLlmsFullTxt(docs.appName, docs, openApi, blog, { siteUrl });
  if (llms) writeStaticFile(distDir, "llms.txt", llms);
  if (llmsFull) writeStaticFile(distDir, "llms-full.txt", llmsFull);
  return { docs, blog, openApi };
}
