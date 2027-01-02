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
  ogTheme?: string;
  appleAppId?: string | number;
};

export type DisposablApp = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  appleAppId?: string | number;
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

/** @deprecated Use `DisposablApp`. */
export type DisposablProject = DisposablApp;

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
  appleAppId?: string;
};

export type DisposablFeatures = {
  app: DisposablApp;
  /** @deprecated Use `app`. */
  project: DisposablApp;
  apiEnabled: boolean;
  /** Manifest provisioning flag (`features: ["analytics"]`, passed via `disposabl apps create --features ...`); runtime activation remains dynamically driven by `POSTHOG_PROJECT_TOKEN` so apps can also enable/disable analytics post-launch without rebuilding. */
  analyticsEnabled: boolean;
  notificationsEnabled: boolean;
  paymentsEnabled: boolean;
  authenticationEnabled: boolean;
  billingEnabled: boolean;
  mobileCallback: string;
  iosBundleId: string;
  androidApplicationId: string;
  macosBundleId: string;
  appleAppId?: string;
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

const APPLE_APP_ID_RE = /^[1-9]\d*$/;
const UNSAFE_URL_SCHEME_RE = /^(?:javascript|data|vbscript):/i;

export function normalizeAppleAppId(raw: unknown): string | undefined {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : undefined;
  }
  const s = optStr(raw);
  if (!s) return undefined;
  if (APPLE_APP_ID_RE.test(s)) return s;
  const prefixed = /^(?:app-id\s*=\s*)?(?:id)?([1-9]\d*)$/i.exec(s);
  if (prefixed && !/^\d+$/.test(s)) return prefixed[1];
  try {
    const parsed = new URL(s);
    if (
      parsed.protocol === "https:" &&
      (parsed.hostname === "apps.apple.com" || parsed.hostname === "itunes.apple.com")
    ) {
      const m = /\/id([1-9]\d*)(?:\/|$)/i.exec(parsed.pathname);
      if (m) return m[1];
    }
  } catch {
    /* not a URL */
  }
  return undefined;
}

export function formatAppleItunesAppContent(
  appleAppId: unknown,
  appArgument?: string,
): string | undefined {
  const id = normalizeAppleAppId(appleAppId);
  if (!id) return undefined;
  const rawArg = optStr(appArgument);
  if (rawArg && !/[\x00-\x1f\x7f]/.test(rawArg)) {
    try {
      const parsed = new URL(rawArg);
      if (!UNSAFE_URL_SCHEME_RE.test(parsed.protocol)) {
        const safeHref = parsed.href
          .replaceAll(",", "%2C")
          .replace(/\s/g, (ch) => encodeURIComponent(ch));
        return `app-id=${id}, app-argument=${safeHref}`;
      }
    } catch {
      /* ignore invalid app-argument */
    }
  }
  return `app-id=${id}`;
}

export function resolveAppleAppId(
  app?: Pick<DisposablApp, "appleAppId" | "seo">,
  env?: Record<string, string | undefined>,
): string | undefined {
  const sourceEnv =
    env ??
    (typeof process !== "undefined" && process.env
      ? (process.env as Record<string, string | undefined>)
      : {});
  return (
    normalizeAppleAppId(sourceEnv.DISPOSABL_APPLE_APP_ID) ??
    normalizeAppleAppId(app?.seo?.appleAppId) ??
    normalizeAppleAppId(app?.appleAppId) ??
    normalizeAppleAppId(sourceEnv.APPLE_APP_ID)
  );
}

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
  app?: Pick<DisposablApp, "url">,
  env?: Record<string, string | undefined>,
): string | undefined {
  const sourceEnv =
    env ??
    (typeof process !== "undefined" && process.env
      ? (process.env as Record<string, string | undefined>)
      : {});
  const explicit =
    normalizeOrigin(sourceEnv.DISPOSABL_SITE_URL) ??
    normalizeOrigin(app?.url) ??
    normalizeOrigin(sourceEnv.SITE_URL) ??
    normalizeOrigin(sourceEnv.CONVEX_SITE_URL);
  if (explicit) return explicit;
  const convexCloud = normalizeOrigin(sourceEnv.VITE_CONVEX_URL);
  if (convexCloud?.endsWith(".convex.cloud")) {
    return `${convexCloud.slice(0, -".convex.cloud".length)}.convex.site`;
  }
  return undefined;
}

export function resolveFeatures(app: DisposablApp): DisposablFeatures {
  const features = Array.isArray(app.features) ? app.features : [];
  const platforms = Array.isArray(app.platforms) ? app.platforms : [];
  const paymentsEnabled = features.includes("payments");
  const rawSeo = app.seo && typeof app.seo === "object" ? app.seo : {};
  const description = optStr(rawSeo.description) ?? optStr(app.description) ?? `${app.name} app.`;
  const keywords = strList(rawSeo.keywords ?? app.keywords);
  const tagline = optStr(rawSeo.tagline);
  const title = optStr(rawSeo.title) ?? (tagline ? `${app.name} — ${tagline}` : app.name);
  const appleAppId = normalizeAppleAppId(rawSeo.appleAppId) ?? normalizeAppleAppId(app.appleAppId);
  const seo: ResolvedSeoConfig = {
    title,
    ...(tagline ? { tagline } : {}),
    description,
    keywords,
    ...(optStr(rawSeo.twitter) ? { twitter: optStr(rawSeo.twitter) } : {}),
    locale: str(rawSeo.locale, "en_US"),
    themeColor: str(rawSeo.themeColor, optStr(app.iconBackgroundColor) ?? "#f8f5ef"),
    darkThemeColor: str(rawSeo.darkThemeColor, "#0b0c0e"),
    accentColor: str(rawSeo.accentColor, "#ff6b57"),
    applicationCategory: str(rawSeo.applicationCategory, "Application"),
    disallow: strList(rawSeo.disallow),
    ...(optStr(rawSeo.llmsSummary) ? { llmsSummary: optStr(rawSeo.llmsSummary) } : {}),
    ...(optStr(rawSeo.ogImage) ? { ogImage: optStr(rawSeo.ogImage) } : {}),
    ogTheme: rawSeo.ogTheme === "dark" ? "dark" : "light",
    ...(appleAppId ? { appleAppId } : {}),
  };
  return {
    app,
    project: app,
    apiEnabled: platforms.includes("api"),
    analyticsEnabled: features.includes("analytics"),
    notificationsEnabled: features.includes("notifications"),
    paymentsEnabled,
    authenticationEnabled: paymentsEnabled || features.includes("authentication"),
    billingEnabled: paymentsEnabled || features.includes("billing"),
    mobileCallback: app.scheme.toLowerCase() + "://auth/callback",
    iosBundleId: app.id,
    androidApplicationId: str(app.androidId, app.id),
    macosBundleId: str(app.macosId, app.id),
    ...(appleAppId ? { appleAppId } : {}),
    appVersion: str(app.version, "1.0.0"),
    developerName: str(app.developerName, app.name),
    supportEmail: optStr(app.supportEmail),
    siteUrl: normalizeOrigin(app.url),
    description,
    keywords,
    seo,
  };
}
