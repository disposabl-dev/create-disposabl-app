import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { platformLabel } from "../client/changelog/helpers";
import type { ChangelogDocument, FullChangelogDocument } from "../client/changelog/types";
import {
  normalizeDescription,
  normalizeRoutePath,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../client/seo/schema";
import {
  normalizeAppleAppId,
  resolveAppleAppId,
  resolveFeatures,
  resolveSiteUrl,
  type DisposablApp,
} from "../features";
import { emailFlowPaths, signupPaths, storeCompliancePages } from "../routes";
import { findRepoRoot, readAppManifest, sha256, writeStaticFile, type AppManifest } from "./_util";
import { collectBlog, type CollectedBlog } from "./blog-build";
import { collectChangelogs } from "./changelog-build";
import { collectDocs, formatLlmsFullTxt, formatLlmsTxt, type CollectedDocs } from "./docs-build";
import { MONTHS } from "./markdown-utils";
import { renderOgCardPng, type OgBrandContext, type OgCardSpec, type OgRow } from "./og-render";
import { collectOpenApiSpec, isApiPlatformEnabled } from "./openapi-build";

export interface ScannedHtmlRoute {
  filePath: string;
  routePath: string;
  canonicalPath: string;
  hasCanonical: boolean;
  hasExternalCanonical: boolean;
  title: string;
  description: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  noindex: boolean;
  publishedTime?: string;
  isAlias: boolean;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
  changefreq: "daily" | "weekly" | "monthly" | "yearly";
  priority: string;
}

const DEFAULT_DISALLOW = [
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
  "/download$",
  "/download?",
  "/download/",
  ...emailFlowPaths,
];
const AI_BOTS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
];
const SKIP_DIRS = new Set(["__one", "_mcp-apps", "assets", "c", "og", "ota", "updates"]);

const escXml = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const escAttr = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const decodeEnt = (v: string) =>
  v
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&apos;", "'");

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  const v = m?.[1] ?? m?.[2];
  return v !== undefined ? decodeEnt(v).trim() : undefined;
};

// Last-match lookup so child <Head> always overrides root layout defaults.
function readMeta(head: string, attrName: "name" | "property", key: string): string | undefined {
  let found: string | undefined;
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    if (attr(tag, attrName)?.toLowerCase() === key.toLowerCase()) {
      const c = attr(tag, "content");
      if (c !== undefined) found = c;
    }
  }
  return found;
}

function readCanonical(head: string): string | undefined {
  let found: string | undefined;
  for (const tag of head.match(/<link\b[^>]*>/gi) ?? []) {
    if (attr(tag, "rel")?.toLowerCase() === "canonical") {
      const h = attr(tag, "href");
      if (h !== undefined) found = h;
    }
  }
  return found;
}

function parseSiteBase(siteUrl?: string) {
  if (!siteUrl) return null;
  try {
    const u = new URL(siteUrl);
    const basePath = u.pathname.replace(/\/+$/, "");
    return { origin: u.origin, basePath: basePath === "/" ? "" : basePath };
  } catch {
    return null;
  }
}

export function extractLocalPathFromHref(
  href: string,
  siteUrl?: string | readonly (string | undefined)[],
  preferredPath?: string,
): string | undefined {
  const t = href.trim();
  if (!t) return undefined;
  const sites = (Array.isArray(siteUrl) ? siteUrl : [siteUrl])
    .map(parseSiteBase)
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.basePath.length - a.basePath.length);
  const strip = (p: string, basePath?: string) => {
    const n = normalizeRoutePath(p);
    if (!basePath) return n;
    if (n === basePath) return "/";
    return n.startsWith(`${basePath}/`) ? normalizeRoutePath(n.slice(basePath.length)) : n;
  };
  const pick = (candidates: string[]) =>
    (preferredPath && candidates.includes(preferredPath) ? preferredPath : candidates[0]) ??
    undefined;
  if (t.startsWith("/") && !t.startsWith("//")) {
    const matched = sites.filter(
      (s) => s.basePath && (t === s.basePath || t.startsWith(`${s.basePath}/`)),
    );
    const candidates = [
      ...new Set([...matched.map((s) => strip(t, s.basePath)), normalizeRoutePath(t)]),
    ];
    return pick(candidates);
  }
  if (/^https?:\/\//i.test(t)) {
    try {
      const u = new URL(t);
      const matched = sites.filter(
        (s) =>
          u.origin === s.origin &&
          (!s.basePath || u.pathname === s.basePath || u.pathname.startsWith(`${s.basePath}/`)),
      );
      return pick(matched.map((s) => strip(u.pathname, s.basePath)));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function setTagAttr(
  html: string,
  tagName: "meta" | "link",
  matchAttr: string,
  matchVal: string,
  valAttr: string,
  value: string,
): string {
  const headEnd = html.search(/<\/head>/i);
  const limit = headEnd === -1 ? html.length : headEnd;
  const re = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  let last: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && m.index < limit) {
    if (attr(m[0], matchAttr)?.toLowerCase() === matchVal.toLowerCase()) last = m;
  }
  if (!last) return html;
  const v = escAttr(value);
  const attrRe = new RegExp(`(\\s${valAttr}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, "i");
  const updated = attrRe.test(last[0])
    ? last[0].replace(attrRe, (_, pre) => `${pre}"${v}"`)
    : last[0].replace(/\/?>$/, (end) => ` ${valAttr}="${v}"${end}`);
  return html.slice(0, last.index) + updated + html.slice(last.index + last[0].length);
}

export function scanStaticHtmlRoutes(
  distDir: string,
  siteUrl?: string | readonly (string | undefined)[],
): ScannedHtmlRoute[] {
  if (!existsSync(distDir)) return [];
  const routes: ScannedHtmlRoute[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        if (dir === distDir && SKIP_DIRS.has(entry)) continue;
        walk(full);
        continue;
      }
      if (!st.isFile() || !entry.endsWith(".html") || entry === "404.html" || entry === "500.html")
        continue;
      const rel = relative(distDir, full).split(sep).join(posix.sep);
      const routePath = normalizeRoutePath(
        rel === "index.html" ? "/" : `/${rel.replace(/(?:\/index)?\.html$/, "")}`,
      );
      const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(readFileSync(full, "utf8"))?.[1] ?? "";
      const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
      const title = titles.length
        ? decodeEnt(titles[titles.length - 1]![1]!)
            .replace(/\s+/g, " ")
            .trim()
        : "";
      const canonicalHref = readCanonical(head);
      const localCanonical = canonicalHref
        ? extractLocalPathFromHref(canonicalHref, siteUrl, routePath)
        : undefined;
      const canonicalPath = localCanonical ?? routePath;
      const hasExternalCanonical = Boolean(canonicalHref && !localCanonical);
      routes.push({
        filePath: full,
        routePath,
        canonicalPath,
        hasCanonical: Boolean(canonicalHref),
        hasExternalCanonical,
        title,
        description: readMeta(head, "name", "description") ?? "",
        ogTitle: readMeta(head, "property", "og:title"),
        ogDescription: readMeta(head, "property", "og:description"),
        ogImage: readMeta(head, "property", "og:image"),
        noindex: /\bnoindex\b/i.test(readMeta(head, "name", "robots") ?? ""),
        publishedTime: readMeta(head, "property", "article:published_time"),
        isAlias: hasExternalCanonical || canonicalPath !== routePath,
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
}) {
  if (opts.preview) {
    return [
      "# Preview deployment — pages emit meta robots noindex, nofollow",
      "User-agent: *",
      "Allow: /",
      "",
    ].join("\n");
  }
  const disallow = [...new Set([...DEFAULT_DISALLOW, ...(opts.disallow ?? [])])].map(
    (p) => `Disallow: ${p}`,
  );
  return [
    "User-agent: *",
    "Allow: /",
    ...disallow,
    "",
    "# AI Search & Answer Engines",
    ...AI_BOTS.map((b) => `User-agent: ${b}`),
    "Allow: /",
    ...disallow,
    ...(opts.siteUrl ? ["", `Sitemap: ${toAbsoluteUrl("/sitemap.xml", opts.siteUrl)}`] : []),
    "",
  ].join("\n");
}

export function formatSitemapXml(entries: readonly SitemapEntry[]) {
  const urls = entries
    .map(
      (e) =>
        `  <url>\n    <loc>${escXml(e.loc)}</loc>${e.lastmod ? `\n    <lastmod>${escXml(e.lastmod)}</lastmod>` : ""}\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function formatChangelogRssXml(changelog: ChangelogDocument, siteUrl = "") {
  const base = siteUrl.replace(/\/+$/, "");
  const link = `${base}/changelog`;
  const items = changelog.days
    .flatMap((day) => {
      const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(day.date)
        ? new Date(`${day.date}T00:00:00Z`).toUTCString()
        : new Date().toUTCString();
      return day.entries
        .filter((e) => !e.technical)
        .map((e, i) => {
          const title = e.title || `${changelog.appName} update (${day.label})`;
          const desc = [e.summary, ...e.bullets].filter(Boolean).join(" ") || title;
          return `    <item>\n      <title>${escXml(title)}</title>\n      <link>${escXml(`${link}#${day.date}`)}</link>\n      <guid isPermaLink="false">${escXml(`${link}#${day.date}-${i + 1}`)}</guid>\n      <pubDate>${pubDate}</pubDate>\n      <description>${escXml(desc)}</description>\n    </item>`;
        });
    })
    .slice(0, 50)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>${escXml(changelog.appName)} — What’s new</title>\n    <link>${escXml(link)}</link>\n    <description>${escXml(`Latest updates and improvements to ${changelog.appName}.`)}</description>${base ? `\n    <atom:link href="${escXml(`${base}/changelog/rss.xml`)}" rel="self" type="application/rss+xml"/>` : ""}${items ? `\n${items}` : ""}\n  </channel>\n</rss>\n`;
}

export function formatWebManifest(manifest: AppManifest, distDir?: string) {
  const name = manifest.name?.trim() || "App";
  const features = resolveFeatures({
    name,
    id: manifest.id || "dev.disposabl.app",
    scheme: manifest.scheme || "app",
    ...manifest,
  } as DisposablApp);
  const exists = (src: string) => !distDir || existsSync(join(distDir, src.slice(1)));
  const configured = manifest.icon
    ? `/${manifest.icon.replace(/^\.?\/?public\//, "").replace(/^\/+/, "")}`
    : "/app-icon.png";
  const candidates = [
    { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    configured.endsWith(".svg")
      ? { src: configured, sizes: "any", type: "image/svg+xml", purpose: "any" }
      : { src: configured, sizes: "1024x1024", type: "image/png", purpose: "any" },
    { src: "/app-icon.png", sizes: "1024x1024", type: "image/png", purpose: "any" },
    { src: "/app-icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
  ];
  const seen = new Set<string>();
  const icons = candidates.filter(
    (c) => !seen.has(c.src) && exists(c.src) && Boolean(seen.add(c.src)),
  );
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
        icons,
      },
      null,
      2,
    ) + "\n"
  );
}

const shortDate = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}` : iso;
};

const stripApp = (title: string, appName: string) =>
  title
    .replace(
      new RegExp(`\\s*[·|—-]\\s*${appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"),
      "",
    )
    .replace(/\s*[·|]\s*(?:Docs|Blog)\s*$/i, "")
    .trim();

function buildCardSpec(
  route: ScannedHtmlRoute,
  appName: string,
  features: ReturnType<typeof resolveFeatures>,
  domain: string | undefined,
  changelog: ChangelogDocument,
  fullChangelog: FullChangelogDocument,
  docs: CollectedDocs,
  blog: CollectedBlog,
): OgCardSpec {
  const footerRight = domain
    ? route.canonicalPath === "/"
      ? domain
      : `${domain}${route.canonicalPath}`
    : route.canonicalPath === "/"
      ? ""
      : route.canonicalPath;

  if (route.canonicalPath === "/changelog") {
    const rows: OgRow[] = changelog.days
      .flatMap((d) =>
        d.entries
          .filter((e) => !e.technical)
          .map((e) => ({
            title: e.title || e.summary || `Updates on ${d.label}`,
            date: shortDate(d.date),
            meta:
              e.platforms
                .filter((p) => p !== "general")
                .map(platformLabel)
                .slice(0, 4)
                .join(" · ") || normalizeDescription(e.summary, 76),
          })),
      )
      .slice(0, 3);
    const latest = changelog.days[0]?.label;
    return {
      badge: latest ? `What’s new · ${latest}` : "What’s new",
      title: "What’s new",
      description: `Latest updates and improvements to ${appName}.`,
      rows,
      footerLeft: rows.length
        ? `${changelog.totalEntries} release updates`
        : `Changelog · ${appName}`,
      footerRight,
    };
  }

  if (route.canonicalPath === "/changelog-full") {
    const rows: OgRow[] = fullChangelog.days
      .flatMap((d) =>
        d.commits.map((c) => ({
          title: c.subject,
          date: shortDate(d.date),
          meta: `${c.hash} · ${c.type}${c.scope ? `(${c.scope})` : ""}`,
        })),
      )
      .slice(0, 3);
    return {
      badge: fullChangelog.latestHash
        ? `Full changelog · ${fullChangelog.latestHash}`
        : "Full changelog",
      title: "Full changelog",
      description: `Complete repository changelog for ${appName}.`,
      rows,
      footerLeft: fullChangelog.totalCommits ? `${fullChangelog.totalCommits} commits` : appName,
      footerRight,
    };
  }

  const p = route.canonicalPath;
  const doc = p.startsWith("/docs") ? docs.pages.find((x) => x.href === p) : undefined;
  const post = p.startsWith("/blog/") ? blog.posts.find((x) => x.href === p) : undefined;
  const legal = p.startsWith("/legal/")
    ? storeCompliancePages.find((x) => x.canonicalPath === p)
    : undefined;
  const badge =
    p === "/"
      ? (features.app.platforms ?? ["web"])
          .slice(0, 4)
          .map((x) => x.toUpperCase())
          .join(" · ") || "APP"
      : doc?.sectionTitle
        ? `Docs · ${doc.sectionTitle}`
        : p === "/blog" || post
          ? "Blog"
          : p === "/openapi"
            ? "API Reference"
            : legal
              ? legal.id === "support"
                ? "Support"
                : "Legal"
              : (p.slice(1).split("/")[0] || "Page").replace(/^\w/, (c) => c.toUpperCase());

  const title =
    p === "/"
      ? features.seo.tagline || stripApp(route.ogTitle || route.title, appName) || appName
      : stripApp(route.ogTitle || route.title, appName) || badge;
  return {
    badge,
    title,
    description: route.ogDescription || route.description || features.seo.description,
    footerLeft: post
      ? [post.dateLabel, post.readingTime].filter(Boolean).join(" · ")
      : legal?.title || appName,
    footerRight,
  };
}

function rewriteHtml(
  html: string,
  route: ScannedHtmlRoute,
  opts: {
    appName: string;
    siteUrl?: string;
    ogUrl?: string;
    defaultDesc: string;
    preview: boolean;
    distDir: string;
    iconHref?: string;
    appleAppId?: string;
    appleAppIdOverride?: boolean;
  },
): string {
  let out = html;
  out = out.replace(
    /<link\b[^>]*\brel=["'](?:icon|shortcut icon|apple-touch-icon)["'][^>]*\/?>/gi,
    (tag) => {
      const href = attr(tag, "href");
      if (!href || !href.startsWith("/") || href.startsWith("//")) return tag;
      return existsSync(join(opts.distDir, href.slice(1).split(/[?#]/)[0]!)) ? tag : "";
    },
  );
  if (
    opts.iconHref &&
    !/<link\b[^>]*\brel=["'](?:icon|shortcut icon)["'][^>]*>/i.test(out) &&
    existsSync(join(opts.distDir, opts.iconHref.slice(1)))
  ) {
    const type = opts.iconHref.endsWith(".svg") ? ' type="image/svg+xml"' : "";
    out = out.replace(
      /<\/head>/i,
      (m) => `<link rel="icon" href="${escAttr(opts.iconHref!)}"${type}/>${m}`,
    );
  }
  const headEnd = out.search(/<\/head>/i);
  const headStartMatch = /<head\b[^>]*>/i.exec(out);
  if (headEnd !== -1 && headStartMatch && headStartMatch.index < headEnd) {
    const headStart = headStartMatch.index + headStartMatch[0].length;
    const headSection = out.slice(headStart, headEnd);
    const appleTags: Array<{ start: number; end: number; tag: string }> = [];
    const metaRe = /<meta\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = metaRe.exec(headSection)) !== null) {
      if (attr(m[0], "name")?.toLowerCase() === "apple-itunes-app") {
        appleTags.push({ start: m.index, end: m.index + m[0].length, tag: m[0] });
      }
    }
    if (appleTags.length === 0) {
      if (opts.appleAppId) {
        out =
          out.slice(0, headEnd) +
          `<meta name="apple-itunes-app" content="app-id=${escAttr(opts.appleAppId)}"/>` +
          out.slice(headEnd);
      }
    } else {
      let fallbackValidId = opts.appleAppId;
      if (!fallbackValidId) {
        for (let i = appleTags.length - 1; i >= 0; i--) {
          const content = attr(appleTags[i]!.tag, "content") ?? "";
          const candidate = /(?:^|,)\s*app-id\s*=\s*([^,]*)/i.exec(content)?.[1]?.trim();
          if (candidate && /^[1-9]\d*$/.test(candidate)) {
            fallbackValidId = candidate;
            break;
          }
        }
      }
      if (appleTags.length > 1) {
        let nextHead = headSection;
        for (let i = appleTags.length - 2; i >= 0; i--) {
          const t = appleTags[i]!;
          nextHead = nextHead.slice(0, t.start) + nextHead.slice(t.end);
        }
        out = out.slice(0, headStart) + nextHead + out.slice(headEnd);
      }
      const keptContent = attr(appleTags[appleTags.length - 1]!.tag, "content") ?? "";
      const existingMatch = /(?:^|,)\s*app-id\s*=\s*([^,]*)/i.exec(keptContent);
      const existingId = existingMatch?.[1]?.trim();
      const existingValid = Boolean(existingId && /^[1-9]\d*$/.test(existingId));
      const targetId = opts.appleAppIdOverride ? opts.appleAppId : fallbackValidId;
      if (targetId && (!existingValid || opts.appleAppIdOverride)) {
        const nextContent =
          existingMatch !== null
            ? keptContent.replace(
                /((?:^|,)\s*app-id\s*=\s*)[^,]*/i,
                (_, pre: string) => `${pre}${targetId}`,
              )
            : keptContent.trim()
              ? `app-id=${targetId}, ${keptContent.trim()}`
              : `app-id=${targetId}`;
        out = setTagAttr(out, "meta", "name", "apple-itunes-app", "content", nextContent);
      }
    }
  }
  if (opts.preview) {
    out = /<meta\b[^>]*\bname=["']robots["'][^>]*>/i.test(out)
      ? setTagAttr(out, "meta", "name", "robots", "content", "noindex, nofollow")
      : out.replace(/<\/head>/i, (m) => `<meta name="robots" content="noindex, nofollow"/>${m}`);
    out = out.replace(/<link\b[^>]*\brel=["']canonical["'][^>]*\/?>/gi, "");
  }

  const canonicalAbs = toAbsoluteUrl(route.canonicalPath, opts.siteUrl);
  if (
    opts.siteUrl &&
    !route.hasExternalCanonical &&
    !route.noindex &&
    !opts.preview &&
    route.hasCanonical
  ) {
    out = setTagAttr(out, "link", "rel", "canonical", "href", canonicalAbs);
  }
  if (route.ogTitle) {
    if (opts.siteUrl && !route.hasExternalCanonical) {
      out = setTagAttr(out, "meta", "property", "og:url", "content", canonicalAbs);
    }
    if (opts.ogUrl) {
      out = setTagAttr(out, "meta", "property", "og:image", "content", opts.ogUrl);
      out = setTagAttr(out, "meta", "name", "twitter:image", "content", opts.ogUrl);
    }
    return out;
  }

  const title = route.title || opts.appName;
  const desc = normalizeDescription(route.description || opts.defaultDesc, 160) || opts.defaultDesc;
  const tags = [
    ...(!route.description ? [`<meta name="description" content="${escAttr(desc)}"/>`] : []),
    ...(!route.noindex && !opts.preview && !route.hasCanonical
      ? [`<link rel="canonical" href="${escAttr(canonicalAbs)}"/>`]
      : []),
    `<meta property="og:type" content="website"/>`,
    `<meta property="og:site_name" content="${escAttr(opts.appName)}"/>`,
    `<meta property="og:url" content="${escAttr(canonicalAbs)}"/>`,
    `<meta property="og:title" content="${escAttr(title)}"/>`,
    `<meta property="og:description" content="${escAttr(desc)}"/>`,
    ...(opts.ogUrl
      ? [
          `<meta property="og:image" content="${escAttr(opts.ogUrl)}"/>`,
          `<meta property="og:image:type" content="image/png"/>`,
          `<meta property="og:image:width" content="1200"/>`,
          `<meta property="og:image:height" content="630"/>`,
          `<meta property="og:image:alt" content="${escAttr(title)}"/>`,
        ]
      : []),
    `<meta name="twitter:card" content="${opts.ogUrl ? "summary_large_image" : "summary"}"/>`,
    `<meta name="twitter:title" content="${escAttr(title)}"/>`,
    `<meta name="twitter:description" content="${escAttr(desc)}"/>`,
    ...(opts.ogUrl ? [`<meta name="twitter:image" content="${escAttr(opts.ogUrl)}"/>`] : []),
  ].join("");
  return out.replace(/<\/head>/i, (m) => `${tags}${m}`);
}

const readPng = (rootDir: string, rel?: string): Uint8Array | undefined => {
  if (!rel?.toLowerCase().endsWith(".png")) return undefined;
  const p = join(rootDir, "apps/app", rel.replace(/^\.\//, ""));
  return existsSync(p) && statSync(p).isFile() ? new Uint8Array(readFileSync(p)) : undefined;
};

export async function writeStaticSeo(
  rootDir = findRepoRoot(),
  distDir = resolve(rootDir, "apps/app/dist/static"),
) {
  if (!existsSync(distDir)) return null;
  const manifest = readAppManifest(rootDir);
  const appName = manifest.name?.trim() || "App";
  const features = resolveFeatures({
    name: appName,
    id: manifest.id || "dev.disposabl.app",
    scheme: manifest.scheme || "app",
    ...manifest,
  } as DisposablApp);
  const preview = Boolean(process.env.CONVEX_PREVIEW_NAME);
  const siteUrl = resolveSiteUrl(manifest);
  const appleAppId = resolveAppleAppId(manifest);
  const appleAppIdOverride = Boolean(normalizeAppleAppId(process.env.DISPOSABL_APPLE_APP_ID));
  const ownedUrls = [siteUrl, features.siteUrl];
  const site = parseSiteBase(siteUrl);
  const domain = site ? `${site.origin.replace(/^https?:\/\//i, "")}${site.basePath}` : undefined;

  const { changelog, fullChangelog } = collectChangelogs(rootDir);
  const docs = collectDocs(rootDir);
  const blog = collectBlog(rootDir);
  const openApi = isApiPlatformEnabled(rootDir) ? collectOpenApiSpec(rootDir) : null;

  const routes = scanStaticHtmlRoutes(distDir, ownedUrls);
  const brand: OgBrandContext = {
    appName,
    theme: features.seo.ogTheme,
    accentColor: features.seo.accentColor,
    themeColor: features.seo.themeColor,
    darkThemeColor: features.seo.darkThemeColor,
    iconPng: readPng(rootDir, manifest.icon ?? "./public/app-icon.png"),
    iconDarkPng: readPng(rootDir, manifest.iconDark),
  };

  const ogHashes = new Map<string, string>();
  for (const route of routes) {
    if (route.noindex || route.isAlias) continue;
    const localImg = route.ogImage
      ? extractLocalPathFromHref(route.ogImage, ownedUrls, ogPathForRoute(route.canonicalPath))
      : undefined;
    if ((route.ogImage && !localImg) || (localImg && !localImg.startsWith("/og/"))) continue;
    const ogPath = localImg || ogPathForRoute(route.canonicalPath);
    if (ogHashes.has(ogPath)) continue;

    const rel = ogPath.slice(1);
    const outAbs = join(distDir, rel);
    const bespoke = join(rootDir, "apps/app/public", rel);
    if (existsSync(bespoke) && statSync(bespoke).isFile()) {
      const bytes = readFileSync(bespoke);
      if (!existsSync(outAbs)) {
        mkdirSync(dirname(outAbs), { recursive: true });
        writeFileSync(outAbs, bytes);
      }
      ogHashes.set(ogPath, sha256(bytes).slice(0, 8));
      continue;
    }
    const png = await renderOgCardPng(
      brand,
      buildCardSpec(route, appName, features, domain, changelog, fullChangelog, docs, blog),
    );
    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, png);
    ogHashes.set(ogPath, sha256(png).slice(0, 8));
  }

  const iconHref = manifest.icon
    ? `/${manifest.icon.replace(/^\.?\/?public\//, "").replace(/^\/+/, "")}`
    : "/app-icon.png";
  for (const route of routes) {
    const localImg = route.ogImage
      ? extractLocalPathFromHref(route.ogImage, ownedUrls, ogPathForRoute(route.canonicalPath))
      : undefined;
    const autoOg =
      !route.noindex && !(route.ogImage && !localImg) && (!localImg || localImg.startsWith("/og/"));
    const ogPath = autoOg ? localImg || ogPathForRoute(route.canonicalPath) : undefined;
    const ogUrl = ogPath
      ? `${toAbsoluteUrl(ogPath, siteUrl)}${ogHashes.has(ogPath) ? `?v=${ogHashes.get(ogPath)}` : ""}`
      : route.ogImage
        ? toAbsoluteUrl(route.ogImage, siteUrl)
        : undefined;
    const html = readFileSync(route.filePath, "utf8");
    const next = rewriteHtml(html, route, {
      appName,
      siteUrl,
      ogUrl,
      defaultDesc: features.seo.description,
      preview,
      distDir,
      iconHref,
      appleAppId,
      appleAppIdOverride,
    });
    if (next !== html) writeFileSync(route.filePath, next);
  }

  const indexable = routes
    .filter((r) => !r.noindex && !r.isAlias)
    .sort((a, b) =>
      a.canonicalPath === "/"
        ? -1
        : b.canonicalPath === "/"
          ? 1
          : a.canonicalPath.localeCompare(b.canonicalPath),
    );

  const publishSitemap = Boolean(siteUrl && !preview);
  const today = new Date().toISOString().slice(0, 10);
  const sitemapEntries: SitemapEntry[] = publishSitemap
    ? indexable.map((r) => ({
        loc: toAbsoluteUrl(r.canonicalPath, siteUrl),
        lastmod:
          r.publishedTime?.slice(0, 10) ||
          (r.canonicalPath.startsWith("/changelog") && changelog.days[0]?.date) ||
          today,
        changefreq: r.canonicalPath.startsWith("/changelog")
          ? "daily"
          : r.canonicalPath.startsWith("/legal/")
            ? "monthly"
            : "weekly",
        priority:
          r.canonicalPath === "/"
            ? "1.0"
            : ["/changelog", "/docs", "/blog", "/openapi"].includes(r.canonicalPath)
              ? "0.9"
              : r.canonicalPath.startsWith("/legal/")
                ? "0.4"
                : "0.7",
      }))
    : [];

  if (publishSitemap) writeStaticFile(distDir, "sitemap.xml", formatSitemapXml(sitemapEntries));
  else rmSync(join(distDir, "sitemap.xml"), { force: true });

  writeStaticFile(
    distDir,
    "robots.txt",
    formatRobotsTxt({ siteUrl, disallow: features.seo.disallow, preview }),
  );
  writeStaticFile(distDir, "manifest.webmanifest", formatWebManifest(manifest, distDir));
  writeStaticFile(distDir, "changelog/rss.xml", formatChangelogRssXml(changelog, siteUrl ?? ""));

  const extraPages = indexable
    .filter((r) => !/^\/(?:$|docs|blog|changelog|openapi$|legal\/)/.test(r.canonicalPath))
    .map((r) => ({
      title: stripApp(r.title, appName) || r.canonicalPath,
      href: r.canonicalPath,
      description: r.description,
    }));
  const llmsOpts = {
    siteUrl,
    description: features.seo.llmsSummary || features.seo.description,
    changelog,
    pages: extraPages,
    includeSitemap: publishSitemap,
  };
  const llms = formatLlmsTxt(appName, docs, openApi, blog, llmsOpts);
  const llmsFull = formatLlmsFullTxt(appName, docs, openApi, blog, llmsOpts);
  if (llms) writeStaticFile(distDir, "llms.txt", llms);
  if (llmsFull) writeStaticFile(distDir, "llms-full.txt", llmsFull);

  return {
    siteUrl,
    ...(appleAppId ? { appleAppId } : {}),
    sitemapCount: sitemapEntries.length,
    ogCount: ogHashes.size,
    preview,
  };
}
