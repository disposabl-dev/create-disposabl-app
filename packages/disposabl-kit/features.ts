export type DisposablSeoConfig = {
  title?: string;
  tagline?: string;
  description?: string;
  keywords?: readonly string[];
  twitter?: string;
  locale?: string;
  themeColor?: string;
  darkThemeColor?: string;
  accentColor?: string;
  applicationCategory?: string;
  disallow?: readonly string[];
  llmsSummary?: string;
  ogImage?: string;
  ogTheme?: "light" | "dark";
};

export type DisposablProject = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  url?: string;
  description?: string;
  keywords?: readonly string[];
  icon?: string;
  iconDark?: string;
  iconBackgroundColor?: string;
  iconDarkBackgroundColor?: string;
  platforms?: readonly string[];
  features?: readonly string[];
  developerName?: string;
  supportEmail?: string;
  seo?: DisposablSeoConfig;
  [key: string]: unknown;
};

export type ResolvedSeoConfig = {
  title: string;
  tagline?: string;
  description: string;
  keywords: readonly string[];
  twitter?: string;
  locale: string;
  themeColor: string;
  darkThemeColor: string;
  accentColor: string;
  applicationCategory: string;
  disallow: readonly string[];
  llmsSummary?: string;
  ogImage?: string;
  ogTheme: "light" | "dark";
};

export type DisposablFeatures = {
  project: DisposablProject;
  apiEnabled: boolean;
  notificationsEnabled: boolean;
  paymentsEnabled: boolean;
  authenticationEnabled: boolean;
  billingEnabled: boolean;
  mobileCallback: string;
  iosBundleId: string;
  androidApplicationId: string;
  macosBundleId: string;
  appVersion: string;
  developerName: string;
  supportEmail?: string;
  siteUrl?: string;
  description: string;
  keywords: readonly string[];
  seo: ResolvedSeoConfig;
};

const str = (v: unknown, fb: string) => (typeof v === "string" && v.trim() ? v.trim() : fb);
const optStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strList = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean))]
    : [];

function normalizeOrigin(raw: unknown): string | undefined {
  const s = optStr(raw);
  if (!s) return undefined;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${path === "/" ? "" : path}`;
  } catch {
    return undefined;
  }
}

export function resolveSiteUrl(
  project?: Pick<DisposablProject, "url">,
  env?: Record<string, string | undefined>,
): string | undefined {
  const sourceEnv =
    env ??
    (typeof process !== "undefined" && process.env
      ? (process.env as Record<string, string | undefined>)
      : {});
  const explicit =
    normalizeOrigin(sourceEnv.DISPOSABL_SITE_URL) ??
    normalizeOrigin(project?.url) ??
    normalizeOrigin(sourceEnv.SITE_URL) ??
    normalizeOrigin(sourceEnv.CONVEX_SITE_URL);
  if (explicit) return explicit;
  const convexCloud = normalizeOrigin(sourceEnv.VITE_CONVEX_URL);
  if (convexCloud?.endsWith(".convex.cloud")) {
    return `${convexCloud.slice(0, -".convex.cloud".length)}.convex.site`;
  }
  return undefined;
}

export function resolveFeatures(project: DisposablProject): DisposablFeatures {
  const features = Array.isArray(project.features) ? project.features : [];
  const platforms = Array.isArray(project.platforms) ? project.platforms : [];
  const paymentsEnabled = features.includes("payments");
  const rawSeo = project.seo && typeof project.seo === "object" ? project.seo : {};
  const description =
    optStr(rawSeo.description) ?? optStr(project.description) ?? `${project.name} app.`;
  const keywords = strList(rawSeo.keywords ?? project.keywords);
  const tagline = optStr(rawSeo.tagline);
  const title = optStr(rawSeo.title) ?? (tagline ? `${project.name} — ${tagline}` : project.name);
  const seo: ResolvedSeoConfig = {
    title,
    ...(tagline ? { tagline } : {}),
    description,
    keywords,
    ...(optStr(rawSeo.twitter) ? { twitter: optStr(rawSeo.twitter) } : {}),
    locale: str(rawSeo.locale, "en_US"),
    themeColor: str(rawSeo.themeColor, optStr(project.iconBackgroundColor) ?? "#f8f5ef"),
    darkThemeColor: str(rawSeo.darkThemeColor, "#0b0c0e"),
    accentColor: str(rawSeo.accentColor, "#ff6b57"),
    applicationCategory: str(rawSeo.applicationCategory, "Application"),
    disallow: strList(rawSeo.disallow),
    ...(optStr(rawSeo.llmsSummary) ? { llmsSummary: optStr(rawSeo.llmsSummary) } : {}),
    ...(optStr(rawSeo.ogImage) ? { ogImage: optStr(rawSeo.ogImage) } : {}),
    ogTheme: rawSeo.ogTheme === "dark" ? "dark" : "light",
  };
  return {
    project,
    apiEnabled: platforms.includes("api"),
    notificationsEnabled: features.includes("notifications"),
    paymentsEnabled,
    authenticationEnabled: paymentsEnabled || features.includes("authentication"),
    billingEnabled: paymentsEnabled || features.includes("billing"),
    mobileCallback: project.scheme.toLowerCase() + "://auth/callback",
    iosBundleId: project.id,
    androidApplicationId: str(project.androidId, project.id),
    macosBundleId: str(project.macosId, project.id),
    appVersion: str(project.version, "1.0.0"),
    developerName: str(project.developerName, project.name),
    supportEmail: optStr(project.supportEmail),
    siteUrl: resolveSiteUrl(project),
    description,
    keywords,
    seo,
  };
}
