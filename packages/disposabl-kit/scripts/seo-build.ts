import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { platformLabel } from "../client/changelog/helpers";
import type { ChangelogDocument, FullChangelogDocument } from "../client/changelog/types";
import {
  normalizeDescription,
  normalizeRoutePath,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../client/seo/schema";
import { resolveFeatures, resolveSiteUrl, type DisposablProject } from "../features";
import { emailFlowPaths, signupPaths, storeCompliancePages } from "../routes";
import {
  findRepoRoot,
  readProjectManifest,
  sha256,
  writeStaticFile,
  type ProjectManifest,
} from "./_util";
import { collectBlog, type CollectedBlog } from "./blog-build";
import { collectChangelogs } from "./changelog-build";
import { collectDocs, formatLlmsFullTxt, formatLlmsTxt, type CollectedDocs } from "./docs-build";
import { MONTHS } from "./markdown-utils";
import {
  buildIcoFromPng,
  rasterizeSquarePng,
  renderOgCardPng,
  type OgBrandContext,
  type OgCardSpec,
  type OgChangelogRow,
} from "./og-render";
import { collectOpenApiSpec, isApiPlatformEnabled } from "./openapi-build";

export interface ScannedHtmlRoute {
  filePath: string;
  relHtmlPath: string;
  routePath: string;
  canonicalPath: string;
  title: string;
  description: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  noindex: boolean;
  publishedTime?: string;
  author?: string;
  isAlias: boolean;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
  changefreq: "daily" | "weekly" | "monthly" | "yearly";
  priority: string;
}

const DEFAULT_ROBOTS_DISALLOW = [
  "/api/",
  "/auth/",
  "/_mcp-apps/",
  "/__one/",
  "/login",
  "/sign-in",
  "/signin",
  ...signupPaths,
  "/device",
  "/connect",
  "/download",
  ...emailFlowPaths,
];

const AI_SEARCH_BOTS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
];

const PLATFORM_DISPLAY: Record<string, string> = {
  ios: "iPhone & iPad",
  android: "Android",
  macos: "macOS",
  web: "Web",
  api: "API",
  mcp: "MCP",
  cli: "CLI",
};

const escXml = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const decodeEntities = (v: string) =>
  v
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&apos;", "'");

const escAttr = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

function extractHead(html: string): string {
  const m = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  return m ? m[1]! : "";
}

function readTagAttr(tag: string, attr: string): string | undefined {
  const re = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(tag);
  const raw = m?.[1] ?? m?.[2];
  return raw !== undefined ? decodeEntities(raw).trim() : undefined;
}

function readMetaContent(
  head: string,
  attrName: "name" | "property",
  key: string,
): string | undefined {
  const tags = head.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    if (readTagAttr(tag, attrName)?.toLowerCase() === key.toLowerCase()) {
      const content = readTagAttr(tag, "content");
      if (content !== undefined) return content;
    }
  }
  return undefined;
}

function readCanonicalHref(head: string): string | undefined {
  const tags = head.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    if (readTagAttr(tag, "rel")?.toLowerCase() === "canonical") {
      return readTagAttr(tag, "href");
    }
  }
  return undefined;
}

function readTitle(head: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  return m ? decodeEntities(m[1]!).replace(/\s+/g, " ").trim() : "";
}

function htmlRelToRoutePath(relHtml: string): string {
  const posixRel = relHtml.split(sep).join(posix.sep).replace(/^\/+/, "");
  if (posixRel === "index.html") return "/";
  if (posixRel.endsWith("/index.html")) return `/${posixRel.slice(0, -"/index.html".length)}`;
  if (posixRel.endsWith(".html")) return `/${posixRel.slice(0, -".html".length)}`;
  return `/${posixRel}`;
}

function extractPathFromHref(href: string): string | undefined {
  try {
    if (/^https?:\/\//i.test(href)) return normalizeRoutePath(new URL(href).pathname);
    if (href.startsWith("/")) return normalizeRoutePath(href);
  } catch {
    /* ignore invalid href */
  }
  return undefined;
}

export function scanStaticHtmlRoutes(distDir: string): ScannedHtmlRoute[] {
  if (!existsSync(distDir)) return [];
  const routes: ScannedHtmlRoute[] = [];
  const skipDirs = new Set(["__one", "_mcp-apps", "assets", "c", "og", "ota", "updates"]);

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (dir === distDir && skipDirs.has(entry)) continue;
        walk(full);
        continue;
      }
      if (!stat.isFile() || !entry.endsWith(".html")) continue;
      const rel = relative(distDir, full);
      if (rel === "404.html" || rel === "500.html") continue;
      const html = readFileSync(full, "utf8");
      const head = extractHead(html);
      const routePath = normalizeRoutePath(htmlRelToRoutePath(rel));
      const canonicalHref = readCanonicalHref(head);
      const canonicalPath = (canonicalHref && extractPathFromHref(canonicalHref)) || routePath;
      const robots = readMetaContent(head, "name", "robots") ?? "";
      const noindex = /\bnoindex\b/i.test(robots);
      routes.push({
        filePath: full,
        relHtmlPath: rel,
        routePath,
        canonicalPath,
        title: readTitle(head),
        description: readMetaContent(head, "name", "description") ?? "",
        ogTitle: readMetaContent(head, "property", "og:title"),
        ogDescription: readMetaContent(head, "property", "og:description"),
        ogImage: readMetaContent(head, "property", "og:image"),
        noindex,
        publishedTime: readMetaContent(head, "property", "article:published_time"),
        author: readMetaContent(head, "name", "author"),
        isAlias: canonicalPath !== routePath,
      });
    }
  };
  walk(distDir);
  return routes;
}

export function formatRobotsTxt(opts: {
  siteUrl?: string;
  disallow?: readonly string[];
  preview?: boolean;
}): string {
  if (opts.preview) {
    return [
      "# Preview deployment — search indexing disabled",
      "User-agent: *",
      "Allow: /og/",
      "Disallow: /",
      "",
    ].join("\n");
  }
  const disallow = [...new Set([...DEFAULT_ROBOTS_DISALLOW, ...(opts.disallow ?? [])])];
  const lines = [
    "User-agent: *",
    "Allow: /",
    ...disallow.map((p) => `Disallow: ${p}`),
    "",
    "# AI Search & Answer Engines",
    ...AI_SEARCH_BOTS.map((bot) => `User-agent: ${bot}`),
    "Allow: /",
    ...disallow.map((p) => `Disallow: ${p}`),
  ];
  if (opts.siteUrl) {
    lines.push("", `Sitemap: ${toAbsoluteUrl("/sitemap.xml", opts.siteUrl)}`);
  }
  return lines.join("\n").trimEnd() + "\n";
}

function routePriority(routePath: string): {
  priority: string;
  changefreq: SitemapEntry["changefreq"];
} {
  if (routePath === "/") return { priority: "1.0", changefreq: "weekly" };
  if (routePath === "/changelog") return { priority: "0.9", changefreq: "daily" };
  if (routePath === "/docs" || routePath === "/blog" || routePath === "/openapi")
    return { priority: "0.9", changefreq: "weekly" };
  if (routePath === "/pricing" || routePath === "/downloads" || routePath === "/showcase")
    return { priority: "0.8", changefreq: "weekly" };
  if (routePath.startsWith("/docs/") || routePath.startsWith("/blog/"))
    return { priority: "0.7", changefreq: "weekly" };
  if (routePath === "/changelog-full") return { priority: "0.5", changefreq: "daily" };
  if (routePath.startsWith("/legal/")) return { priority: "0.4", changefreq: "monthly" };
  return { priority: "0.7", changefreq: "weekly" };
}

export function formatSitemapXml(entries: readonly SitemapEntry[]): string {
  const body = entries
    .map((e) =>
      [
        "  <url>",
        `    <loc>${escXml(e.loc)}</loc>`,
        ...(e.lastmod ? [`    <lastmod>${escXml(e.lastmod)}</lastmod>`] : []),
        `    <changefreq>${e.changefreq}</changefreq>`,
        `    <priority>${e.priority}</priority>`,
        "  </url>",
      ].join("\n"),
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function formatChangelogRssXml(changelog: ChangelogDocument, siteUrl = ""): string {
  const base = siteUrl.replace(/\/+$/, "");
  const channelLink = `${base}/changelog`;
  const items = changelog.days
    .flatMap((day) => {
      const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(day.date)
        ? new Date(`${day.date}T00:00:00Z`).toUTCString()
        : new Date().toUTCString();
      return day.entries
        .filter((e) => !e.technical)
        .map((entry, idx) => {
          const title = entry.title || `${changelog.appName} update (${day.label})`;
          const link = `${channelLink}#${day.date}`;
          const guid = `${channelLink}#${day.date}-${idx + 1}`;
          const descParts = [
            entry.summary,
            ...(entry.bullets.length ? [entry.bullets.map((b) => `• ${b}`).join(" ")] : []),
          ].filter(Boolean);
          return [
            "    <item>",
            `      <title>${escXml(title)}</title>`,
            `      <link>${escXml(link)}</link>`,
            `      <guid isPermaLink="false">${escXml(guid)}</guid>`,
            `      <pubDate>${pubDate}</pubDate>`,
            `      <description>${escXml(descParts.join(" ") || title)}</description>`,
            "    </item>",
          ].join("\n");
        });
    })
    .slice(0, 50)
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escXml(changelog.appName)} — What’s new</title>`,
    `    <link>${escXml(channelLink)}</link>`,
    `    <description>${escXml(`Latest updates and improvements to ${changelog.appName}.`)}</description>`,
    ...(base
      ? [
          `    <atom:link href="${escXml(`${base}/changelog/rss.xml`)}" rel="self" type="application/rss+xml"/>`,
        ]
      : []),
    ...(items ? [items] : []),
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function formatWebManifest(manifest: ProjectManifest): string {
  const name = manifest.name?.trim() || "App";
  const features = resolveFeatures({
    name,
    id: manifest.id || "dev.disposabl.app",
    scheme: manifest.scheme || "app",
    ...manifest,
  } as DisposablProject);
  return (
    JSON.stringify(
      {
        name,
        short_name: name,
        description: features.seo.description,
        start_url: "/",
        display: "standalone",
        background_color: features.seo.themeColor,
        theme_color: features.seo.themeColor,
        icons: [
          { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
          { src: "/app-icon.png", sizes: "1024x1024", type: "image/png", purpose: "any" },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}

function formatShortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const monthIdx = Number(m[2]) - 1;
  return `${MONTHS[monthIdx] ?? m[2]} ${Number(m[3])}`;
}

function stripAppSuffix(title: string, appName: string): string {
  const escaped = appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title
    .replace(new RegExp(`\\s*[·|—-]\\s*${escaped}\\s*$`, "i"), "")
    .replace(/\s*[·|]\s*(?:Docs|Blog)\s*$/i, "")
    .trim();
}

function sectionForRoute(
  routePath: string,
  docs: CollectedDocs,
  blog: CollectedBlog,
): { section: string; metaLeft?: string } {
  if (routePath === "/docs" || routePath.startsWith("/docs/")) {
    const slug = routePath === "/docs" ? "" : routePath.slice("/docs/".length);
    const page = docs.pages.find((p) => p.slug === slug);
    return {
      section: page?.sectionTitle ? `Docs · ${page.sectionTitle}` : "Documentation",
      metaLeft: page?.badge || "Documentation",
    };
  }
  if (routePath === "/blog") {
    return {
      section: "Blog",
      metaLeft: `${blog.posts.length} ${blog.posts.length === 1 ? "article" : "articles"}`,
    };
  }
  if (routePath.startsWith("/blog/")) {
    const slug = routePath.slice("/blog/".length);
    const post = blog.posts.find((p) => p.slug === slug);
    return {
      section: "Blog",
      metaLeft:
        [post?.dateLabel, post?.readingTime, post?.author].filter(Boolean).join(" · ") || "Article",
    };
  }
  if (routePath === "/openapi") return { section: "API Reference", metaLeft: "OpenAPI 3.1" };
  if (routePath === "/pricing") return { section: "Pricing", metaLeft: "Plans & Credits" };
  if (routePath === "/downloads")
    return { section: "Downloads", metaLeft: "iPhone · Android · Mac · Web" };
  if (routePath === "/showcase") return { section: "Showcase", metaLeft: "Community Apps" };
  if (routePath.startsWith("/legal/")) {
    const legal = storeCompliancePages.find((p) => p.canonicalPath === routePath);
    return { section: legal?.id === "support" ? "Support" : "Legal", metaLeft: legal?.title };
  }
  return { section: routePath.slice(1).split("/")[0]?.replace(/-/g, " ") || "Page" };
}

function buildOgSpecForRoute(opts: {
  route: ScannedHtmlRoute;
  manifest: ProjectManifest;
  domain?: string;
  changelog: ChangelogDocument;
  fullChangelog: FullChangelogDocument;
  docs: CollectedDocs;
  blog: CollectedBlog;
}): OgCardSpec {
  const { route, manifest, domain, changelog, fullChangelog, docs, blog } = opts;
  const appName = manifest.name?.trim() || "App";
  const features = resolveFeatures({
    name: appName,
    id: manifest.id || "dev.disposabl.app",
    scheme: manifest.scheme || "app",
    ...manifest,
  } as DisposablProject);
  const pathLabel = domain
    ? route.canonicalPath === "/"
      ? domain
      : `${domain}${route.canonicalPath}`
    : route.canonicalPath;

  if (route.canonicalPath === "/") {
    const platforms = (manifest.platforms ?? ["web"])
      .map((p) => PLATFORM_DISPLAY[p.toLowerCase()] ?? p)
      .filter(Boolean);
    const headline =
      features.seo.tagline || stripAppSuffix(route.ogTitle || route.title, appName) || appName;
    return {
      kind: "home",
      title: headline,
      description: route.ogDescription || route.description || features.seo.description,
      platforms,
      pathLabel: domain || "",
    };
  }

  if (route.canonicalPath === "/changelog") {
    const rows: OgChangelogRow[] = [];
    for (const day of changelog.days) {
      for (const entry of day.entries) {
        if (entry.technical) continue;
        const plats = entry.platforms
          .filter((p) => p !== "general")
          .map(platformLabel)
          .slice(0, 4)
          .join(" · ");
        rows.push({
          title: entry.title || entry.summary || `Updates on ${day.label}`,
          dateLabel: day.label,
          shortDate: formatShortDate(day.date),
          meta: plats || normalizeDescription(entry.summary, 78),
        });
        if (rows.length >= 3) break;
      }
      if (rows.length >= 3) break;
    }
    const latestDay = changelog.days[0];
    const totalPublic = changelog.days.reduce(
      (sum, d) => sum + d.entries.filter((e) => !e.technical).length,
      0,
    );
    return {
      kind: "changelog",
      title: "What’s new",
      badge: "What’s new",
      latestDate: latestDay?.label,
      rows,
      footerLeft:
        totalPublic > 0
          ? `${totalPublic} ${totalPublic === 1 ? "release update" : "release updates"}`
          : `Changelog · ${appName}`,
      pathLabel,
      fallbackSubtitle: `Latest updates and improvements to ${appName}.`,
    };
  }

  if (route.canonicalPath === "/changelog-full") {
    const rows: OgChangelogRow[] = [];
    for (const day of fullChangelog.days) {
      for (const c of day.commits) {
        rows.push({
          title: c.subject,
          dateLabel: day.label,
          shortDate: formatShortDate(day.date),
          meta: `${c.hash} · ${c.type}${c.scope ? `(${c.scope})` : ""}`,
        });
        if (rows.length >= 3) break;
      }
      if (rows.length >= 3) break;
    }
    const latestDay = fullChangelog.days[0];
    return {
      kind: "changelog",
      title: "Full changelog",
      badge: fullChangelog.latestHash
        ? `Full changelog · ${fullChangelog.latestHash}`
        : "Full changelog",
      latestDate: latestDay?.label,
      rows,
      footerLeft:
        fullChangelog.totalCommits > 0
          ? `${fullChangelog.totalCommits} repository ${fullChangelog.totalCommits === 1 ? "commit" : "commits"}`
          : `Developer changelog · ${appName}`,
      pathLabel,
      fallbackSubtitle: `Complete developer and repository changelog for ${appName}.`,
    };
  }

  const { section, metaLeft } = sectionForRoute(route.canonicalPath, docs, blog);
  const rawTitle = route.ogTitle || route.title || section;
  const cleanPageTitle = stripAppSuffix(rawTitle, appName) || rawTitle;
  return {
    kind: "page",
    section: section.charAt(0).toUpperCase() + section.slice(1),
    title: cleanPageTitle,
    description: route.ogDescription || route.description || features.seo.description,
    metaLeft:
      metaLeft || [route.publishedTime, route.author].filter(Boolean).join(" · ") || appName,
    pathLabel,
  };
}

function updateMetaTag(
  html: string,
  attrName: "name" | "property",
  key: string,
  newValue: string,
): string {
  const re = new RegExp(
    `(<meta\\b[^>]*\\b${attrName}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*\\bcontent=)(["'])[^"']*\\2`,
    "i",
  );
  if (re.test(html)) {
    return html.replace(re, `$1"${escAttr(newValue)}"`);
  }
  const rev = new RegExp(
    `(<meta\\b[^>]*\\bcontent=)(["'])[^"']*\\2([^>]*\\b${attrName}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>)`,
    "i",
  );
  if (rev.test(html)) {
    return html.replace(rev, `$1"${escAttr(newValue)}"$3`);
  }
  return html;
}

function updateCanonicalTag(html: string, newHref: string): string {
  const re = /(<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=)(["'])[^"']*\2/i;
  if (re.test(html)) return html.replace(re, `$1"${escAttr(newHref)}"`);
  const rev = /(<link\b[^>]*\bhref=)(["'])[^"']*\2([^>]*\brel=["']canonical["'][^>]*>)/i;
  if (rev.test(html)) return html.replace(rev, `$1"${escAttr(newHref)}"$3`);
  return html;
}

function postProcessHtml(
  html: string,
  opts: {
    route: ScannedHtmlRoute;
    appName: string;
    siteUrl?: string;
    ogPath?: string;
    ogHash?: string;
    hasFaviconSvg: boolean;
    defaultDescription: string;
  },
): string {
  let out = html;
  const { route, appName, siteUrl, ogPath, ogHash, hasFaviconSvg, defaultDescription } = opts;

  if (!hasFaviconSvg) {
    out = out.replace(
      /<link\b[^>]*\bhref=["']\/favicon(?:-(?:light|dark))?\.svg["'][^>]*\/?>/gi,
      "",
    );
  }

  const canonicalAbs = toAbsoluteUrl(route.canonicalPath, siteUrl);
  const ogImageUrl = ogPath
    ? `${toAbsoluteUrl(ogPath, siteUrl)}${ogHash ? `?v=${ogHash}` : ""}`
    : route.ogImage
      ? toAbsoluteUrl(route.ogImage, siteUrl)
      : undefined;

  if (route.ogTitle) {
    if (siteUrl) {
      if (!route.noindex) out = updateCanonicalTag(out, canonicalAbs);
      out = updateMetaTag(out, "property", "og:url", canonicalAbs);
    }
    if (ogImageUrl) {
      out = updateMetaTag(out, "property", "og:image", ogImageUrl);
      out = updateMetaTag(out, "name", "twitter:image", ogImageUrl);
    }
    return out;
  }

  // Fallback injection for custom routes that didn't use <SeoHead /> directly.
  const title = route.title || appName;
  const description =
    normalizeDescription(route.description || defaultDescription, 160) || defaultDescription;
  const injected: string[] = [];
  if (!route.description)
    injected.push(`<meta name="description" content="${escAttr(description)}"/>`);
  if (!route.noindex) injected.push(`<link rel="canonical" href="${escAttr(canonicalAbs)}"/>`);
  injected.push(
    `<meta property="og:type" content="website"/>`,
    `<meta property="og:site_name" content="${escAttr(appName)}"/>`,
    `<meta property="og:url" content="${escAttr(canonicalAbs)}"/>`,
    `<meta property="og:title" content="${escAttr(title)}"/>`,
    `<meta property="og:description" content="${escAttr(description)}"/>`,
  );
  if (ogImageUrl) {
    injected.push(
      `<meta property="og:image" content="${escAttr(ogImageUrl)}"/>`,
      `<meta property="og:image:type" content="image/png"/>`,
      `<meta property="og:image:width" content="1200"/>`,
      `<meta property="og:image:height" content="630"/>`,
      `<meta property="og:image:alt" content="${escAttr(title)}"/>`,
    );
  }
  injected.push(
    `<meta name="twitter:card" content="${ogImageUrl ? "summary_large_image" : "summary"}"/>`,
    `<meta name="twitter:title" content="${escAttr(title)}"/>`,
    `<meta name="twitter:description" content="${escAttr(description)}"/>`,
  );
  if (ogImageUrl) {
    injected.push(
      `<meta name="twitter:image" content="${escAttr(ogImageUrl)}"/>`,
      `<meta name="twitter:image:alt" content="${escAttr(title)}"/>`,
    );
  }
  return out.replace(/<\/head>/i, `${injected.join("")}</head>`);
}

function readIconBuffer(rootDir: string, relOrDefault: string | undefined): Uint8Array | undefined {
  if (!relOrDefault) return undefined;
  const clean = relOrDefault.replace(/^\.\//, "");
  const candidates = [join(rootDir, "apps/app", clean), join(rootDir, clean)];
  for (const p of candidates) {
    if (existsSync(p) && statSync(p).isFile() && p.toLowerCase().endsWith(".png")) {
      return new Uint8Array(readFileSync(p));
    }
  }
  return undefined;
}

export interface WriteStaticSeoResult {
  siteUrl?: string;
  sitemapCount: number;
  ogCount: number;
  preview: boolean;
}

export async function writeStaticSeo(
  rootDir = findRepoRoot(),
  distDir = resolve(rootDir, "apps/app/dist/static"),
): Promise<WriteStaticSeoResult | null> {
  if (!existsSync(distDir)) return null;

  const manifest = readProjectManifest(rootDir);
  const appName = manifest.name?.trim() || "App";
  const features = resolveFeatures({
    name: appName,
    id: manifest.id || "dev.disposabl.app",
    scheme: manifest.scheme || "app",
    ...manifest,
  } as DisposablProject);
  const preview = Boolean(process.env.CONVEX_PREVIEW_NAME);
  const siteUrl = resolveSiteUrl(manifest);
  const domain = siteUrl ? new URL(siteUrl).host : undefined;

  const { changelog, fullChangelog } = collectChangelogs(rootDir);
  const docs = collectDocs(rootDir);
  const blog = collectBlog(rootDir);
  const openApi = isApiPlatformEnabled(rootDir) ? collectOpenApiSpec(rootDir) : null;

  const iconPng = readIconBuffer(rootDir, manifest.icon ?? "./public/app-icon.png");
  const iconDarkPng = readIconBuffer(rootDir, manifest.iconDark ?? "./public/app-icon-dark.png");

  // Auto-generate favicon.ico & apple-touch-icon.png if an app customized app-icon.png without committing them.
  if (iconPng && !existsSync(join(distDir, "favicon.ico"))) {
    const ico = await buildIcoFromPng(iconPng);
    mkdirSync(dirname(join(distDir, "favicon.ico")), { recursive: true });
    writeFileSync(join(distDir, "favicon.ico"), ico);
  }
  if (iconPng && !existsSync(join(distDir, "apple-touch-icon.png"))) {
    const apple = await rasterizeSquarePng(iconPng, 180, features.seo.themeColor);
    mkdirSync(dirname(join(distDir, "apple-touch-icon.png")), { recursive: true });
    writeFileSync(join(distDir, "apple-touch-icon.png"), apple);
  }

  const hasFaviconSvg = existsSync(join(distDir, "favicon.svg"));
  const routes = scanStaticHtmlRoutes(distDir);
  const brand: OgBrandContext = {
    appName,
    domain,
    theme: features.seo.ogTheme,
    accentColor: features.seo.accentColor,
    themeColor: features.seo.themeColor,
    darkThemeColor: features.seo.darkThemeColor,
    iconPng,
    iconDarkPng,
  };

  // Render automated 1200x630 OG PNG cards for every indexable canonical route referencing /og/...
  const ogHashes = new Map<string, string>();
  const renderedPaths = new Set<string>();

  for (const route of routes) {
    if (route.noindex || route.isAlias) continue;
    const explicitPath = route.ogImage ? extractPathFromHref(route.ogImage) : undefined;
    // Respect custom non-/og/ images (e.g., blog post cover photography)
    if (explicitPath && !explicitPath.startsWith("/og/")) continue;
    const targetOgPath = explicitPath || ogPathForRoute(route.canonicalPath);
    if (renderedPaths.has(targetOgPath)) continue;
    renderedPaths.add(targetOgPath);

    const outAbs = join(distDir, targetOgPath.replace(/^\/+/, ""));
    // If the app already committed a bespoke static image in apps/app/public/og/..., hash and keep it.
    if (existsSync(join(rootDir, "apps/app/public", targetOgPath.replace(/^\/+/, "")))) {
      const existing = readFileSync(outAbs);
      ogHashes.set(targetOgPath, sha256(existing).slice(0, 8));
      continue;
    }

    const spec = buildOgSpecForRoute({
      route,
      manifest,
      domain,
      changelog,
      fullChangelog,
      docs,
      blog,
    });
    const png = await renderOgCardPng(brand, spec);
    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, png);
    ogHashes.set(targetOgPath, sha256(png).slice(0, 8));
  }

  // Post-process HTML files: stamp ?v=<hash> onto OG images, resolve origin, inject fallback tags if missing.
  for (const route of routes) {
    const html = readFileSync(route.filePath, "utf8");
    const explicitPath = route.ogImage ? extractPathFromHref(route.ogImage) : undefined;
    const usesAutoOg = !route.noindex && (!explicitPath || explicitPath.startsWith("/og/"));
    const targetOgPath = usesAutoOg
      ? explicitPath || ogPathForRoute(route.canonicalPath)
      : undefined;
    const updated = postProcessHtml(html, {
      route,
      appName,
      siteUrl,
      ogPath: targetOgPath,
      ogHash: targetOgPath ? ogHashes.get(targetOgPath) : undefined,
      hasFaviconSvg,
      defaultDescription: features.seo.description,
    });
    if (updated !== html) writeFileSync(route.filePath, updated);
  }

  // Build sitemap.xml from indexable canonical routes
  const todayIso = new Date().toISOString().slice(0, 10);
  const latestChangelogDate = changelog.days[0]?.date;
  const sitemapRoutes = routes
    .filter((r) => !r.noindex && !r.isAlias)
    .sort((a, b) => {
      if (a.canonicalPath === "/") return -1;
      if (b.canonicalPath === "/") return 1;
      return a.canonicalPath.localeCompare(b.canonicalPath);
    });

  const sitemapEntries: SitemapEntry[] = sitemapRoutes.map((r) => {
    const { priority, changefreq } = routePriority(r.canonicalPath);
    const lastmod =
      r.publishedTime?.slice(0, 10) ||
      ((r.canonicalPath === "/changelog" || r.canonicalPath === "/changelog-full") &&
      latestChangelogDate
        ? latestChangelogDate
        : todayIso);
    return {
      loc: toAbsoluteUrl(r.canonicalPath, siteUrl),
      lastmod,
      changefreq,
      priority,
    };
  });

  writeStaticFile(distDir, "sitemap.xml", formatSitemapXml(sitemapEntries));
  writeStaticFile(
    distDir,
    "robots.txt",
    formatRobotsTxt({ siteUrl, disallow: features.seo.disallow, preview }),
  );
  writeStaticFile(distDir, "manifest.webmanifest", formatWebManifest(manifest));
  writeStaticFile(distDir, "changelog/rss.xml", formatChangelogRssXml(changelog, siteUrl ?? ""));

  // Generate AEO-ready llms.txt & llms-full.txt (always present for every app!)
  const extraPages = sitemapRoutes
    .filter(
      (r) =>
        r.canonicalPath !== "/" &&
        !r.canonicalPath.startsWith("/docs") &&
        !r.canonicalPath.startsWith("/blog") &&
        !r.canonicalPath.startsWith("/changelog") &&
        r.canonicalPath !== "/openapi" &&
        !r.canonicalPath.startsWith("/legal/"),
    )
    .map((r) => ({
      title: stripAppSuffix(r.title, appName) || r.canonicalPath,
      href: r.canonicalPath,
      description: r.description,
    }));

  const llms = formatLlmsTxt(appName, docs, openApi, blog, {
    siteUrl,
    description: features.seo.llmsSummary || features.seo.description,
    changelog,
    pages: extraPages,
  });
  const llmsFull = formatLlmsFullTxt(appName, docs, openApi, blog, {
    siteUrl,
    description: features.seo.llmsSummary || features.seo.description,
    changelog,
  });
  if (llms) writeStaticFile(distDir, "llms.txt", llms);
  if (llmsFull) writeStaticFile(distDir, "llms-full.txt", llmsFull);

  return {
    siteUrl,
    sitemapCount: sitemapEntries.length,
    ogCount: ogHashes.size,
    preview,
  };
}
