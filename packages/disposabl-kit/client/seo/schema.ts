export function normalizeRoutePath(pathname: string): string {
  const clean = pathname
    .trim()
    .split(/[?#]/)[0]!
    .replace(/\.html$/i, "")
    .replace(/\/index$/i, "")
    .replace(/\/+$/, "");
  if (!clean || clean === "/") return "/";
  return clean.startsWith("/") ? clean : `/${clean}`;
}

export function ogPathForRoute(pathname: string): string {
  const normalized = normalizeRoutePath(pathname);
  if (normalized === "/") return "/og/home.png";
  const segments = normalized
    .slice(1)
    .split("/")
    .map((s) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, ""),
    )
    .filter((s) => s && s !== "." && s !== "..");
  return segments.length ? `/og/${segments.join("/")}.png` : "/og/home.png";
}

export function toAbsoluteUrl(pathOrUrl: string, siteUrl?: string): string {
  const trimmed = pathOrUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (!siteUrl) return normalizedPath;
  const base = siteUrl.replace(/\/+$/, "");
  return normalizedPath === "/" ? `${base}/` : `${base}${normalizedPath}`;
}

export function normalizeDescription(text: string | undefined, maxLen = 160): string | undefined {
  if (!text) return undefined;
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  if (flat.length <= maxLen) return flat;
  const slice = flat.slice(0, maxLen - 1);
  const breakAt = slice.lastIndexOf(" ");
  return `${(breakAt > maxLen * 0.6 ? slice.slice(0, breakAt) : slice).replace(/[.,;:!?-]+$/, "")}…`;
}

export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function buildOrganizationLd(opts: {
  name: string;
  url?: string;
  logo?: string;
  email?: string;
  sameAs?: readonly string[];
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    ...(opts.url ? { "@id": `${opts.url.replace(/\/+$/, "")}/#organization`, url: opts.url } : {}),
    name: opts.name,
    ...(opts.logo ? { logo: opts.logo } : {}),
    ...(opts.email ? { email: opts.email } : {}),
    ...(opts.sameAs?.length ? { sameAs: [...opts.sameAs] } : {}),
  };
}

export function buildWebSiteLd(opts: {
  name: string;
  description?: string;
  url?: string;
  publisherName?: string;
}): Record<string, unknown> {
  const base = opts.url?.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    ...(base ? { "@id": `${base}/#website`, url: `${base}/` } : {}),
    name: opts.name,
    ...(opts.description ? { description: opts.description } : {}),
    ...(base && opts.publisherName
      ? {
          publisher: {
            "@type": "Organization",
            "@id": `${base}/#organization`,
            name: opts.publisherName,
          },
        }
      : opts.publisherName
        ? { publisher: { "@type": "Organization", name: opts.publisherName } }
        : {}),
  };
}

export function buildSoftwareApplicationLd(opts: {
  name: string;
  description?: string;
  url?: string;
  image?: string;
  applicationCategory?: string;
  operatingSystem?: string;
  version?: string;
  developerName?: string;
  offers?: ReadonlyArray<{
    name: string;
    price: number | string;
    priceCurrency?: string;
    description?: string;
    url?: string;
  }>;
  downloadUrls?: readonly string[];
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: opts.name,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.image ? { image: opts.image } : {}),
    applicationCategory: opts.applicationCategory || "Application",
    ...(opts.operatingSystem ? { operatingSystem: opts.operatingSystem } : {}),
    ...(opts.version ? { softwareVersion: opts.version } : {}),
    ...(opts.developerName
      ? { author: { "@type": "Organization", name: opts.developerName } }
      : {}),
    ...(opts.downloadUrls?.length
      ? { downloadUrl: opts.downloadUrls[0], sameAs: [...opts.downloadUrls] }
      : {}),
    ...(opts.offers?.length
      ? {
          offers: opts.offers.map((o) => ({
            "@type": "Offer",
            name: o.name,
            price: String(o.price),
            priceCurrency: o.priceCurrency || "USD",
            ...(o.description ? { description: o.description } : {}),
            ...(o.url ? { url: o.url } : {}),
          })),
        }
      : {}),
  };
}

export function buildBreadcrumbLd(
  items: ReadonlyArray<{ name: string; path: string }>,
  siteUrl?: string,
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: toAbsoluteUrl(item.path, siteUrl),
    })),
  };
}

export function buildWebPageLd(opts: {
  name: string;
  description?: string;
  url?: string;
  image?: string;
  type?: "WebPage" | "CollectionPage" | "AboutPage" | "ContactPage";
  dateModified?: string;
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": opts.type ?? "WebPage",
    name: opts.name,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.image ? { primaryImageOfPage: opts.image } : {}),
    ...(opts.dateModified ? { dateModified: opts.dateModified } : {}),
  };
}

export function buildTechArticleLd(opts: {
  headline: string;
  description?: string;
  url?: string;
  image?: string;
  appName: string;
  section?: string;
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: opts.headline,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.url ? { url: opts.url, mainEntityOfPage: opts.url } : {}),
    ...(opts.image ? { image: opts.image } : {}),
    ...(opts.section ? { articleSection: opts.section } : {}),
    publisher: { "@type": "Organization", name: opts.appName },
  };
}

export function buildBlogPostingLd(opts: {
  headline: string;
  description?: string;
  url?: string;
  image?: string;
  datePublished?: string;
  author?: string;
  appName: string;
  keywords?: readonly string[];
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: opts.headline,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.url ? { url: opts.url, mainEntityOfPage: opts.url } : {}),
    ...(opts.image ? { image: opts.image } : {}),
    ...(opts.datePublished ? { datePublished: opts.datePublished } : {}),
    ...(opts.author ? { author: { "@type": "Person", name: opts.author } } : {}),
    ...(opts.keywords?.length ? { keywords: opts.keywords.join(", ") } : {}),
    publisher: { "@type": "Organization", name: opts.appName },
  };
}

export function buildChangelogLd(opts: {
  name: string;
  description?: string;
  url?: string;
  image?: string;
  entries: ReadonlyArray<{ date: string; title: string; summary?: string }>;
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: opts.name,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.image ? { primaryImageOfPage: opts.image } : {}),
    ...(opts.entries[0]?.date ? { dateModified: opts.entries[0].date } : {}),
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: opts.entries.length,
      itemListElement: opts.entries.slice(0, 12).map((entry, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        name: entry.title || entry.date,
        ...(entry.summary ? { description: entry.summary } : {}),
        ...(opts.url ? { url: `${opts.url.replace(/\/+$/, "")}#${entry.date}` } : {}),
      })),
    },
  };
}
