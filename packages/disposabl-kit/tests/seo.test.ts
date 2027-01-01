import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import zlib from "node:zlib";
import {
  buildBreadcrumbLd,
  buildChangelogLd,
  normalizeDescription,
  ogPathForRoute,
  serializeJsonLd,
  toAbsoluteUrl,
} from "../client/seo/schema";
import {
  formatAppleItunesAppContent,
  normalizeAppleAppId,
  resolveAppleAppId,
  resolveFeatures,
  resolveSiteUrl,
} from "../features";
import { resolveApp } from "../one";
import { formatLlmsFullTxt, formatLlmsTxt } from "../scripts/docs-build";
import { OG_HEIGHT, OG_WIDTH, renderOgCardPng, resolveOgPalette } from "../scripts/og-render";
import {
  extractLocalPathFromHref,
  formatChangelogRssXml,
  formatRobotsTxt,
  formatSitemapXml,
  formatWebManifest,
  writeStaticSeo,
} from "../scripts/seo-build";
import { resolveChangelogStaticRoute } from "../server/lib/changelog";

const PNG_SIG = "89504e470d0a1a0a";

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const buf = Buffer.from(bytes);
  expect(buf.subarray(0, 8).toString("hex")).toBe(PNG_SIG);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function readPngCornerAlpha(filePath: string): number {
  const buf = readFileSync(filePath);
  expect(buf.subarray(0, 8).toString("hex")).toBe(PNG_SIG);
  let pos = 8;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    if (type === "IDAT") idat.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  return raw[4]!; // row0 filter byte at [0], RGBA pixel (0,0) at [1..4]
}

describe("SEO, AEO, OG image generation, and light/dark logos", () => {
  test("resolveSiteUrl prioritizes explicit origin and derives convex.site fallback", () => {
    expect(
      resolveSiteUrl(
        { url: "https://www.disposabl.dev/" },
        { DISPOSABL_SITE_URL: "https://override.disposabl.dev/" },
      ),
    ).toBe("https://override.disposabl.dev");
    expect(resolveSiteUrl({ url: "https://www.disposabl.dev/" }, {})).toBe(
      "https://www.disposabl.dev",
    );
    expect(
      resolveSiteUrl({}, { VITE_CONVEX_URL: "https://patient-giraffe-483.convex.cloud" }),
    ).toBe("https://patient-giraffe-483.convex.site");
    expect(resolveSiteUrl({ url: "javascript:alert(1)" }, {})).toBeUndefined();
  });

  test("normalizeAppleAppId, formatAppleItunesAppContent, and resolveAppleAppId validate and prioritize Apple App Store IDs", () => {
    expect(normalizeAppleAppId("6805446871")).toBe("6805446871");
    expect(normalizeAppleAppId(" 6805446871 ")).toBe("6805446871");
    expect(normalizeAppleAppId(6805446871)).toBe("6805446871");
    expect(normalizeAppleAppId("id6805446871")).toBe("6805446871");
    expect(normalizeAppleAppId("app-id=6805446871")).toBe("6805446871");
    expect(
      normalizeAppleAppId("https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871"),
    ).toBe("6805446871");
    expect(normalizeAppleAppId("https://itunes.apple.com/us/app/foo/id6805446871?mt=8")).toBe(
      "6805446871",
    );
    expect(normalizeAppleAppId("YOUR_APP_ID")).toBeUndefined();
    expect(normalizeAppleAppId("dev.disposabl.mobile")).toBeUndefined();
    expect(normalizeAppleAppId("0")).toBeUndefined();
    expect(normalizeAppleAppId("012345")).toBeUndefined();
    expect(normalizeAppleAppId("https://evil.example.com/id6805446871")).toBeUndefined();

    expect(formatAppleItunesAppContent("6805446871")).toBe("app-id=6805446871");
    expect(formatAppleItunesAppContent("6805446871", "https://www.disposabl.dev/apps/a,b")).toBe(
      "app-id=6805446871, app-argument=https://www.disposabl.dev/apps/a%2Cb",
    );
    expect(
      formatAppleItunesAppContent("6805446871", "https://www.disposabl.dev/items/my item?q=1 2"),
    ).toBe("app-id=6805446871, app-argument=https://www.disposabl.dev/items/my%20item?q=1%202");
    expect(formatAppleItunesAppContent("6805446871", "https://www.disposabl.dev/items/\tfoo")).toBe(
      "app-id=6805446871",
    );
    expect(formatAppleItunesAppContent("6805446871", "javascript:alert(1)")).toBe(
      "app-id=6805446871",
    );
    expect(formatAppleItunesAppContent("YOUR_APP_ID")).toBeUndefined();

    // Numeric appleAppId in disposabl.json typechecks and normalizes cleanly
    const numericFeatures = resolveFeatures({
      name: "Orbit",
      id: "dev.example.orbit",
      scheme: "orbit",
      appleAppId: 6805446871,
    });
    expect(numericFeatures.appleAppId).toBe("6805446871");
    expect(numericFeatures.seo.appleAppId).toBe("6805446871");

    expect(
      resolveAppleAppId(
        { appleAppId: "111111111", seo: { appleAppId: "222222222" } },
        { DISPOSABL_APPLE_APP_ID: "333333333", APPLE_APP_ID: "444444444" },
      ),
    ).toBe("333333333");
    expect(
      resolveAppleAppId(
        { appleAppId: "111111111", seo: { appleAppId: "222222222" } },
        { APPLE_APP_ID: "444444444" },
      ),
    ).toBe("222222222");
    expect(resolveAppleAppId({ appleAppId: "111111111" }, { APPLE_APP_ID: "444444444" })).toBe(
      "111111111",
    );
    expect(resolveAppleAppId({}, { APPLE_APP_ID: "444444444" })).toBe("444444444");
    expect(resolveAppleAppId({ appleAppId: "YOUR_APP_ID" }, {})).toBeUndefined();
  });

  test("resolveFeatures and resolveApp wire SEO defaults and dark/tinted native icons", () => {
    const features = resolveFeatures({
      name: "Orbit",
      id: "dev.example.orbit",
      scheme: "orbit",
      url: "https://orbit.example.com/",
      appleAppId: "6805446871",
      description: "Fast team planner.",
      keywords: ["planner", "calendar"],
      platforms: ["web", "ios"],
      seo: {
        tagline: "Plan together.",
        accentColor: "#2563eb",
        disallow: ["/internal"],
      },
    });
    expect(features.siteUrl).toBe("https://orbit.example.com");
    expect(features.appleAppId).toBe("6805446871");
    expect(features.seo.appleAppId).toBe("6805446871");
    expect(features.seo.title).toBe("Orbit — Plan together.");
    expect(features.seo.description).toBe("Fast team planner.");
    expect(features.seo.keywords).toEqual(["planner", "calendar"]);
    expect(features.seo.disallow).toEqual(["/internal"]);

    const app = resolveApp({
      name: "Orbit",
      id: "dev.example.orbit",
      scheme: "orbit",
      icon: "./public/app-icon.png",
      iconDark: "./public/app-icon-dark.png",
      iconBackgroundColor: "#F8F5EF",
      platforms: ["web", "ios"],
    });
    expect(app.options.app.icon).toEqual({
      source: "./public/app-icon.png",
      backgroundColor: "#F8F5EF",
      dark: { source: "./public/app-icon-dark.png" },
      tinted: { source: "./public/app-icon-dark.png" },
    });
  });

  test("schema helpers normalize paths, OG paths, descriptions, and escape JSON-LD safely", () => {
    expect(ogPathForRoute("/")).toBe("/og/home.png");
    expect(ogPathForRoute("/changelog/")).toBe("/og/changelog.png");
    expect(ogPathForRoute("/docs/agent/design-craft.html")).toBe("/og/docs/agent/design-craft.png");
    expect(toAbsoluteUrl("/changelog", "https://www.disposabl.dev/")).toBe(
      "https://www.disposabl.dev/changelog",
    );
    expect(toAbsoluteUrl("https://cdn.example.com/a.png", "https://www.disposabl.dev")).toBe(
      "https://cdn.example.com/a.png",
    );

    const trimmed = normalizeDescription("word ".repeat(60), 80);
    expect(trimmed!.length).toBeLessThanOrEqual(80);
    expect(trimmed!.endsWith("…")).toBe(true);

    const ld = serializeJsonLd({
      "@type": "WebPage",
      name: "</script><script>alert(1)</script>",
    });
    expect(ld).not.toContain("</script>");
    expect(ld).toContain("\\u003c/script\\u003e");

    const crumbs = buildBreadcrumbLd(
      [
        { name: "Disposabl", path: "/" },
        { name: "Changelog", path: "/changelog" },
      ],
      "https://www.disposabl.dev",
    );
    expect((crumbs.itemListElement as Array<{ item: string }>)[1]!.item).toBe(
      "https://www.disposabl.dev/changelog",
    );

    const cl = buildChangelogLd({
      name: "What’s new · Disposabl",
      url: "https://www.disposabl.dev/changelog",
      entries: [{ date: "2026-12-27", title: "Credit breakdown", summary: "Detailed usage." }],
    });
    expect(cl["@type"]).toBe("CollectionPage");
    expect(cl.dateModified).toBe("2026-12-27");
  });

  test("robots.txt switches between production AI-friendly rules and preview noindex", () => {
    const prod = formatRobotsTxt({
      siteUrl: "https://www.disposabl.dev",
      disallow: ["/settings", "/apps/"],
    });
    expect(prod).toContain("User-agent: *");
    expect(prod).toContain("User-agent: OAI-SearchBot");
    expect(prod).toContain("User-agent: PerplexityBot");
    expect(prod).toContain("Disallow: /login");
    expect(prod).toContain("Disallow: /download$");
    expect(prod).toContain("Disallow: /download?");
    expect(prod).toContain("Disallow: /download/");
    expect(prod).not.toMatch(/Disallow: \/download\r?\n/);
    expect(prod).toContain("Disallow: /settings");
    expect(prod).toContain("Sitemap: https://www.disposabl.dev/sitemap.xml");

    const preview = formatRobotsTxt({ siteUrl: "https://pr-1.convex.site", preview: true });
    expect(preview).toContain("Allow: /");
    expect(preview).not.toContain("Disallow: /");
    expect(preview).not.toContain("Sitemap:");
  });

  test("handles base paths, siteUrl overrides, external /og/* URLs, last-match meta overrides, icon pruning, previews, and dynamic manifests", async () => {
    const ogThemeFromJson: string = "dark";
    const pure = resolveFeatures({
      name: "Orbit",
      id: "dev.example.orbit",
      scheme: "orbit",
      seo: { ogTheme: ogThemeFromJson },
    });
    expect(pure.siteUrl).toBeUndefined();
    expect(pure.seo.ogTheme).toBe("dark");

    expect(
      extractLocalPathFromHref(
        "https://example.com/app/changelog",
        ["https://example.com", "https://example.com/app"],
        "/changelog",
      ),
    ).toBe("/changelog");
    expect(
      extractLocalPathFromHref(
        "https://example.com/docs/start",
        ["https://example.com", "https://example.com/docs"],
        "/docs/start",
      ),
    ).toBe("/docs/start");
    expect(
      extractLocalPathFromHref("https://cdn.other.com/og/cover.png", "https://example.com/app"),
    ).toBeUndefined();

    const bluePalette = resolveOgPalette({
      appName: "BlueApp",
      theme: "light",
      accentColor: "#2563eb",
    });
    expect(bluePalette.accent).toBe("#2563eb");
    expect(bluePalette.ink).toBe("#101A32");

    const tmp = mkdtempSync(join(tmpdir(), "disposabl-seo-edge-"));
    try {
      const distDir = join(tmp, "apps/app/dist/static");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, "app-icon.svg"), "<svg/>");

      writeFileSync(
        join(tmp, "disposabl.json"),
        JSON.stringify({
          name: "Orbit",
          id: "dev.example.orbit",
          scheme: "orbit",
          url: "https://example.com/app",
          icon: "./public/app-icon.svg",
          platforms: ["web"],
        }),
      );
      writeFileSync(
        join(distDir, "changelog.html"),
        `<!doctype html><html><head><title>What’s new</title><link rel="icon" href="/favicon.ico"/><link rel="apple-touch-icon" href="/apple-touch-icon.png"/><meta property="og:image" content="/app-icon.png"/><meta property="og:title" content="What’s new · Orbit"/><meta property="og:image" content="https://example.com/app/og/changelog.png"/><link rel="canonical" href="https://example.com/app/changelog"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "blog.html"),
        `<!doctype html><html><head><title>Blog</title><meta property="og:title" content="Blog · Orbit"/><meta property="og:image" content="https://cdn.other.com/og/hero.png"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "pricing.html"),
        `<!doctype html><html><head><title>Plans from $5 &amp; $'special'</title><link rel="canonical" href="https://example.com/app/pricing"/></head><body><main>BODY_SENTINEL</main></body></html>`,
      );

      const res = await writeStaticSeo(tmp, distDir);
      expect(res!.sitemapCount).toBe(3);
      expect(existsSync(join(distDir, "og/changelog.png"))).toBe(true);
      expect(existsSync(join(distDir, "og/hero.png"))).toBe(false);

      const changelogHtml = readFileSync(join(distDir, "changelog.html"), "utf8");
      expect(changelogHtml).not.toContain("/favicon.ico");
      expect(changelogHtml).not.toContain("/apple-touch-icon.png");
      expect(changelogHtml).toContain(
        '<link rel="icon" href="/app-icon.svg" type="image/svg+xml"/>',
      );

      const blogHtml = readFileSync(join(distDir, "blog.html"), "utf8");
      expect(blogHtml).toContain("https://cdn.other.com/og/hero.png");

      const pricingHtml = readFileSync(join(distDir, "pricing.html"), "utf8");
      expect(pricingHtml.match(/rel="canonical"/g)?.length).toBe(1);
      expect(pricingHtml.match(/BODY_SENTINEL/g)?.length).toBe(1);

      const manifest = JSON.parse(readFileSync(join(distDir, "manifest.webmanifest"), "utf8"));
      expect(manifest.icons.map((i: { src: string }) => i.src)).toEqual(["/app-icon.svg"]);

      const sitemap = readFileSync(join(distDir, "sitemap.xml"), "utf8");
      expect(sitemap).toContain("https://example.com/app/changelog");
      expect(sitemap).not.toContain("/app/app/");

      const prevSiteOverride = process.env.DISPOSABL_SITE_URL;
      process.env.DISPOSABL_SITE_URL = "https://staging.example.com";
      try {
        writeFileSync(
          join(distDir, "pricing.html"),
          `<!doctype html><html><head><title>Plans from $5 &amp; $'special'</title><link rel="canonical" href="https://example.com/app/pricing"/></head><body><main>BODY_SENTINEL</main></body></html>`,
        );
        const overrideRes = await writeStaticSeo(tmp, distDir);
        expect(overrideRes!.sitemapCount).toBe(3);
        const stagingSitemap = readFileSync(join(distDir, "sitemap.xml"), "utf8");
        expect(stagingSitemap).toContain("https://staging.example.com/changelog");
        const stagingChangelog = readFileSync(join(distDir, "changelog.html"), "utf8");
        expect(stagingChangelog).toContain('href="https://staging.example.com/changelog"');
        expect(stagingChangelog).toMatch(
          /https:\/\/staging\.example\.com\/og\/changelog\.png\?v=[0-9a-f]{8}/,
        );
        const stagingPricing = readFileSync(join(distDir, "pricing.html"), "utf8");
        expect(stagingPricing).toContain(
          'rel="canonical" href="https://staging.example.com/pricing"',
        );
      } finally {
        if (prevSiteOverride === undefined) delete process.env.DISPOSABL_SITE_URL;
        else process.env.DISPOSABL_SITE_URL = prevSiteOverride;
      }

      const prevPreview = process.env.CONVEX_PREVIEW_NAME;
      process.env.CONVEX_PREVIEW_NAME = "pr-145";
      try {
        const previewRes = await writeStaticSeo(tmp, distDir);
        expect(previewRes!.preview).toBe(true);
        expect(previewRes!.sitemapCount).toBe(0);
        expect(existsSync(join(distDir, "sitemap.xml"))).toBe(false);
        const previewChangelog = readFileSync(join(distDir, "changelog.html"), "utf8");
        expect(previewChangelog).toContain('content="noindex, nofollow"');
        expect(previewChangelog).not.toContain('rel="canonical"');
      } finally {
        if (prevPreview === undefined) delete process.env.CONVEX_PREVIEW_NAME;
        else process.env.CONVEX_PREVIEW_NAME = prevPreview;
      }

      writeFileSync(
        join(tmp, "disposabl.json"),
        JSON.stringify({
          name: "Orbit",
          id: "dev.example.orbit",
          scheme: "orbit",
          platforms: ["web"],
        }),
      );
      const noOriginRes = await writeStaticSeo(tmp, distDir);
      expect(noOriginRes!.sitemapCount).toBe(0);
      expect(existsSync(join(distDir, "sitemap.xml"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("sitemap.xml, changelog RSS, manifest, and AEO llms.txt format cleanly", () => {
    const sitemap = formatSitemapXml([
      {
        loc: "https://www.disposabl.dev/",
        lastmod: "2026-12-28",
        changefreq: "weekly",
        priority: "1.0",
      },
      {
        loc: "https://www.disposabl.dev/changelog",
        lastmod: "2026-12-27",
        changefreq: "daily",
        priority: "0.9",
      },
    ]);
    expect(sitemap).toContain("<loc>https://www.disposabl.dev/changelog</loc>");
    expect(sitemap).toContain("<lastmod>2026-12-27</lastmod>");

    const rss = formatChangelogRssXml(
      {
        appName: "Disposabl",
        platforms: [],
        totalEntries: 2,
        days: [
          {
            date: "2026-12-27",
            label: "Dec 27, 2026",
            platforms: ["web"],
            entries: [
              {
                title: "Public launch",
                summary: "Shipped faster builds.",
                bullets: [],
                platforms: ["web"],
                technical: false,
              },
              {
                title: "Internal CLI flag",
                summary: "Dev only.",
                bullets: [],
                platforms: ["cli"],
                technical: true,
              },
            ],
          },
        ],
      },
      "https://www.disposabl.dev",
    );
    expect(rss).toContain("Public launch");
    expect(rss).not.toContain("Internal CLI flag");
    expect(rss).toContain("https://www.disposabl.dev/changelog/rss.xml");

    const manifest = JSON.parse(
      formatWebManifest({ name: "Disposabl", description: "Build everywhere." }),
    );
    expect(manifest.name).toBe("Disposabl");
    expect(manifest.start_url).toBe("/");

    const llms = formatLlmsTxt(
      "Disposabl",
      { appName: "Disposabl", hasDocs: false, pages: [], sections: [], searchIndex: [] },
      null,
      null,
      {
        siteUrl: "https://www.disposabl.dev",
        description: "Turn a plain sentence into a native app.",
        pages: [{ title: "Pricing", href: "/pricing", description: "Simple credit plans." }],
        changelog: {
          appName: "Disposabl",
          platforms: [],
          totalEntries: 1,
          days: [{ date: "2026-12-27", label: "Dec 27, 2026", platforms: ["web"], entries: [] }],
        },
      },
    );
    expect(llms).toContain("https://www.disposabl.dev/pricing");
    expect(llms).toContain("https://www.disposabl.dev/changelog.md");
    expect(llms).toContain("https://www.disposabl.dev/sitemap.xml");

    const llmsFull = formatLlmsFullTxt(
      "Disposabl",
      { appName: "Disposabl", hasDocs: false, pages: [], sections: [], searchIndex: [] },
      null,
      null,
      { description: "Turn a plain sentence into a native app." },
    );
    expect(llmsFull).toContain("Disposabl — Complete Documentation");
  });

  test("renderOgCardPng generates valid 1200x630 PNGs for changelog, home, and page cards", async () => {
    const brand = {
      appName: "Disposabl",
      theme: "light" as const,
      accentColor: "#FF6B57",
      themeColor: "#F8F5EF",
    };
    const changelogPng = await renderOgCardPng(brand, {
      badge: "What’s new · Dec 27, 2026",
      title: "What’s new",
      rows: [
        {
          title: "Credit breakdown for AI inference and cloud sandboxes 🚀",
          date: "Dec 27",
          meta: "Web · iOS · Android · Mac",
        },
        {
          title: "Managed push delivery for connected apps",
          date: "Dec 27",
          meta: "iOS · Android · API",
        },
      ],
      footerLeft: "12 release updates",
      footerRight: "www.disposabl.dev/changelog",
    });
    expect(readPngDimensions(changelogPng)).toEqual({ width: OG_WIDTH, height: OG_HEIGHT });

    const homePng = await renderOgCardPng(brand, {
      badge: "IOS · ANDROID · MACOS · WEB",
      title: "Describe it. Build it everywhere.",
      description: "Turn a plain sentence into a native app, game, or agent.",
      footerLeft: "Disposabl",
      footerRight: "www.disposabl.dev",
    });
    expect(readPngDimensions(homePng)).toEqual({ width: OG_WIDTH, height: OG_HEIGHT });

    const darkPagePng = await renderOgCardPng(
      { ...brand, theme: "dark" },
      {
        badge: "Docs · Design Craft",
        title: "Design Craft, Motion & Anti-Slop Standard",
        description: "Surface modes, typography, and native motion guidance.",
        footerLeft: "Documentation",
        footerRight: "www.disposabl.dev/docs/agent/design-craft",
      },
    );
    expect(readPngDimensions(darkPagePng)).toEqual({ width: OG_WIDTH, height: OG_HEIGHT });
  });

  test("writeStaticSeo generates OG PNGs, stamps cache hashes, filters sitemap, and builds robots/llms/rss", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "disposabl-seo-test-"));
    try {
      const distDir = join(tmp, "apps/app/dist/static");
      mkdirSync(join(distDir, "legal"), { recursive: true });
      mkdirSync(join(tmp, "apps/app/public"), { recursive: true });

      writeFileSync(
        join(tmp, "disposabl.json"),
        JSON.stringify({
          name: "Orbit",
          id: "dev.example.orbit",
          scheme: "orbit",
          url: "https://orbit.example.com",
          description: "Calm workspace for teams.",
          platforms: ["web", "ios"],
        }),
      );
      writeFileSync(
        join(tmp, "CHANGELOG.md"),
        `# Changelog\n\n## 2026-12-27\n\n### Faster live previews\nPlatforms: Web, iOS\n\nPreviews now boot in under a second.\n`,
      );
      writeFileSync(
        join(distDir, "index.html"),
        `<!doctype html><html><head><title>Orbit</title><meta name="description" content="Calm workspace."/><link rel="canonical" href="https://orbit.example.com/"/><meta property="og:title" content="Orbit"/><meta property="og:image" content="https://orbit.example.com/og/home.png"/><meta name="twitter:image" content="https://orbit.example.com/og/home.png"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "changelog.html"),
        `<!doctype html><html><head><title>What’s new · Orbit</title><meta name="description" content="Latest updates."/><link rel="canonical" href="https://orbit.example.com/changelog"/><meta property="og:title" content="What’s new · Orbit"/><meta property="og:image" content="https://orbit.example.com/og/changelog.png"/><meta name="twitter:image" content="https://orbit.example.com/og/changelog.png"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "pricing.html"),
        `<!doctype html><html><head><title>Pricing · Orbit</title><meta name="description" content="Simple pricing."/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "legal/privacy.html"),
        `<!doctype html><html><head><title>Privacy Policy · Orbit</title><link rel="canonical" href="https://orbit.example.com/legal/privacy"/><meta property="og:title" content="Privacy Policy · Orbit"/><meta property="og:image" content="https://orbit.example.com/og/legal/privacy.png"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "privacy.html"),
        `<!doctype html><html><head><title>Privacy Policy · Orbit</title><link rel="canonical" href="/legal/privacy"/><meta property="og:title" content="Privacy Policy · Orbit"/><meta property="og:image" content="/root-fallback.png"/><meta content="/og/legal/privacy.png" property="og:image"/></head><body></body></html>`,
      );
      writeFileSync(
        join(distDir, "login.html"),
        `<!doctype html><html><head><title>Sign in · Orbit</title><meta name="robots" content="noindex, nofollow"/></head><body></body></html>`,
      );

      const res = await writeStaticSeo(tmp, distDir);
      expect(res).not.toBeNull();
      expect(res!.siteUrl).toBe("https://orbit.example.com");
      expect(res!.sitemapCount).toBe(4); // /, /changelog, /pricing, /legal/privacy
      expect(res!.ogCount).toBe(4);

      expect(existsSync(join(distDir, "robots.txt"))).toBe(true);
      expect(existsSync(join(distDir, "sitemap.xml"))).toBe(true);
      expect(existsSync(join(distDir, "llms.txt"))).toBe(true);
      expect(existsSync(join(distDir, "llms-full.txt"))).toBe(true);
      expect(existsSync(join(distDir, "manifest.webmanifest"))).toBe(true);
      expect(existsSync(join(distDir, "changelog/rss.xml"))).toBe(true);
      expect(existsSync(join(distDir, "og/changelog.png"))).toBe(true);
      expect(existsSync(join(distDir, "og/pricing.png"))).toBe(true);
      expect(existsSync(join(distDir, "og/login.png"))).toBe(false);

      const sitemap = readFileSync(join(distDir, "sitemap.xml"), "utf8");
      expect(sitemap).toContain("https://orbit.example.com/changelog");
      expect(sitemap).toContain("https://orbit.example.com/pricing");
      expect(sitemap).toContain("https://orbit.example.com/legal/privacy");
      expect(sitemap).not.toContain("/login");
      expect(sitemap).not.toContain(">https://orbit.example.com/privacy<");

      const changelogHtml = readFileSync(join(distDir, "changelog.html"), "utf8");
      expect(changelogHtml).toMatch(
        /https:\/\/orbit\.example\.com\/og\/changelog\.png\?v=[0-9a-f]{8}/,
      );

      const pricingHtml = readFileSync(join(distDir, "pricing.html"), "utf8");
      expect(pricingHtml).toContain('property="og:title" content="Pricing · Orbit"');
      expect(pricingHtml).toMatch(/https:\/\/orbit\.example\.com\/og\/pricing\.png\?v=[0-9a-f]{8}/);
      expect(pricingHtml).toContain('rel="canonical" href="https://orbit.example.com/pricing"');

      const privacyAliasHtml = readFileSync(join(distDir, "privacy.html"), "utf8");
      expect(privacyAliasHtml).toContain(
        'rel="canonical" href="https://orbit.example.com/legal/privacy"',
      );
      expect(privacyAliasHtml).toMatch(
        /<meta content="https:\/\/orbit\.example\.com\/og\/legal\/privacy\.png\?v=[0-9a-f]{8}" property="og:image"\/>/,
      );

      const llms = readFileSync(join(distDir, "llms.txt"), "utf8");
      expect(llms).toContain("https://orbit.example.com/pricing");
      expect(llms).toContain("https://orbit.example.com/changelog.md");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("writeStaticSeo injects, preserves, replaces placeholders, and overrides apple-itunes-app Smart App Banner meta tag", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "disposabl-apple-banner-"));
    const prevAppleId = process.env.APPLE_APP_ID;
    const prevOverride = process.env.DISPOSABL_APPLE_APP_ID;
    delete process.env.APPLE_APP_ID;
    delete process.env.DISPOSABL_APPLE_APP_ID;
    try {
      const distDir = join(tmp, "apps/app/dist/static");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        join(tmp, "disposabl.json"),
        JSON.stringify({
          name: "Orbit",
          id: "dev.example.orbit",
          scheme: "orbit",
          url: "https://orbit.example.com",
          platforms: ["web", "ios"],
        }),
      );
      const seedHtml = () => {
        // Route with SeoHead (og:title present) — hits early-return branch in rewriteHtml
        writeFileSync(
          join(distDir, "index.html"),
          `<!doctype html><html><head><title>Orbit</title><meta property="og:title" content="Orbit"/></head><body></body></html>`,
        );
        // Route without og:title — hits fallback branch in rewriteHtml
        writeFileSync(
          join(distDir, "pricing.html"),
          `<!doctype html><html><head><title>Pricing</title></head><body></body></html>`,
        );
        // Route already emitting valid tag with app-argument (e.g. from RootShell)
        writeFileSync(
          join(distDir, "docs.html"),
          `<!doctype html><html><head><title>Docs</title><meta name="apple-itunes-app" content="app-id=6805446871, app-argument=https://orbit.example.com/docs"/></head><body></body></html>`,
        );
        // Route with placeholder tag and apostrophe in app-argument
        writeFileSync(
          join(distDir, "placeholder.html"),
          `<!doctype html><html><head><title>Placeholder</title><meta name="apple-itunes-app" content="app-id=YOUR_APP_ID, app-argument=https://orbit.example.com/o'brien"/></head><body></body></html>`,
        );
        // Route where RootShell emitted a generic banner and a child <Head> emitted a route-specific banner
        writeFileSync(
          join(distDir, "dedup.html"),
          `<!doctype html><html><head><title>Item</title><meta name="apple-itunes-app" content="app-id=6805446871"/><meta name="apple-itunes-app" content="app-id=6805446871, app-argument=https://orbit.example.com/o'brien/42"/></head><body></body></html>`,
        );
      };

      // 1. Unset -> does not emit broken apple-itunes-app tag, still deduplicates explicit duplicate tags
      seedHtml();
      const emptyRes = await writeStaticSeo(tmp, distDir);
      expect(emptyRes!.appleAppId).toBeUndefined();
      expect(readFileSync(join(distDir, "index.html"), "utf8")).not.toContain("apple-itunes-app");
      expect(readFileSync(join(distDir, "pricing.html"), "utf8")).not.toContain("apple-itunes-app");
      const emptyDedupHtml = readFileSync(join(distDir, "dedup.html"), "utf8");
      expect(emptyDedupHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(emptyDedupHtml).toContain(
        `content="app-id=6805446871, app-argument=https://orbit.example.com/o'brien/42"`,
      );

      // 2. Synced via APPLE_APP_ID env (default CI path from `disposabl publish connect --store apple`)
      seedHtml();
      process.env.APPLE_APP_ID = "6805446871";
      const envRes = await writeStaticSeo(tmp, distDir);
      expect(envRes!.appleAppId).toBe("6805446871");
      const indexHtml = readFileSync(join(distDir, "index.html"), "utf8");
      expect(indexHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(indexHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"/>');
      const pricingHtml = readFileSync(join(distDir, "pricing.html"), "utf8");
      expect(pricingHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(pricingHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"/>');
      const docsHtml = readFileSync(join(distDir, "docs.html"), "utf8");
      expect(docsHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(docsHtml).toContain(
        'content="app-id=6805446871, app-argument=https://orbit.example.com/docs"',
      );
      const placeholderHtml = readFileSync(join(distDir, "placeholder.html"), "utf8");
      const placeholderTags = placeholderHtml.match(/<meta\b[^>]*name="apple-itunes-app"[^>]*>/gi);
      expect(placeholderTags).toHaveLength(1);
      expect(placeholderTags![0]!.match(/\bcontent=/gi)).toHaveLength(1);
      expect(placeholderTags![0]).toBe(
        `<meta name="apple-itunes-app" content="app-id=6805446871, app-argument=https://orbit.example.com/o'brien"/>`,
      );
      const dedupHtml = readFileSync(join(distDir, "dedup.html"), "utf8");
      expect(dedupHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(dedupHtml).toContain(
        `content="app-id=6805446871, app-argument=https://orbit.example.com/o'brien/42"`,
      );

      // 3. Explicit DISPOSABL_APPLE_APP_ID overrides existing app-id while preserving app-argument (including apostrophes) and deduplicating
      seedHtml();
      process.env.DISPOSABL_APPLE_APP_ID = "999888777";
      const overrideRes = await writeStaticSeo(tmp, distDir);
      expect(overrideRes!.appleAppId).toBe("999888777");
      const overrideDocs = readFileSync(join(distDir, "docs.html"), "utf8");
      expect(overrideDocs.match(/name="apple-itunes-app"/g)?.length).toBe(1);
      expect(overrideDocs).toContain(
        'content="app-id=999888777, app-argument=https://orbit.example.com/docs"',
      );
      const overrideDedup = readFileSync(join(distDir, "dedup.html"), "utf8");
      const overrideDedupTags = overrideDedup.match(/<meta\b[^>]*name="apple-itunes-app"[^>]*>/gi);
      expect(overrideDedupTags).toHaveLength(1);
      expect(overrideDedupTags![0]!.match(/\bcontent=/gi)).toHaveLength(1);
      expect(overrideDedupTags![0]).toBe(
        `<meta name="apple-itunes-app" content="app-id=999888777, app-argument=https://orbit.example.com/o'brien/42"/>`,
      );
    } finally {
      if (prevAppleId === undefined) delete process.env.APPLE_APP_ID;
      else process.env.APPLE_APP_ID = prevAppleId;
      if (prevOverride === undefined) delete process.env.DISPOSABL_APPLE_APP_ID;
      else process.env.DISPOSABL_APPLE_APP_ID = prevOverride;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("starter app-icon.png and app-icon-dark.png have transparent corners", () => {
    const publicDir = resolve(import.meta.dir, "../../../apps/app/public");
    expect(readPngCornerAlpha(join(publicDir, "app-icon.png"))).toBe(0);
    expect(readPngCornerAlpha(join(publicDir, "app-icon-dark.png"))).toBe(0);
    expect(existsSync(join(publicDir, "favicon.svg"))).toBe(true);
    expect(existsSync(join(publicDir, "favicon-light.svg"))).toBe(true);
    expect(existsSync(join(publicDir, "favicon-dark.svg"))).toBe(true);
    expect(existsSync(join(publicDir, "favicon.ico"))).toBe(true);
    expect(existsSync(join(publicDir, "apple-touch-icon.png"))).toBe(true);
  });

  test("resolveChangelogStaticRoute serves /changelog/rss.xml with RSS MIME and CORS", async () => {
    const calls: Array<{ path: string; ct: string; cors?: boolean }> = [];
    const res = await resolveChangelogStaticRoute(
      "/changelog",
      "/changelog/rss.xml",
      "*/*",
      async (assetPath, contentType, _vary, cors) => {
        calls.push({ path: assetPath, ct: contentType, cors });
        return new Response("<rss/>", { status: 200, headers: { "Content-Type": contentType } });
      },
    );
    expect(res.status).toBe(200);
    expect(calls[0]).toEqual({
      path: "/changelog/rss.xml",
      ct: "application/rss+xml; charset=utf-8",
      cors: true,
    });
  });
});
