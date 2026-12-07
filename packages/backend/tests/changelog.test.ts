import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectChangelog,
  parseChangelogFragment,
  writeChangelogGenerated,
  writeChangelogStatic,
} from "../../disposabl-kit/server/changelog-build.mjs";
import {
  buildChangelogDocument,
  renderChangelogDayHtml,
  renderChangelogHtml,
  renderInlineMarkdown,
} from "../../disposabl-kit/server/changelog-core";
import { resolveChangelogRequest, selectChangelogFormat } from "../../disposabl-kit/server/changelog";

describe("changelog grouping, rendering, and HTTP routing", () => {
  test("groups multiple same-day fragments cohesively by date and platform and hides empty platforms", () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-changelog-test-"));
    try {
      mkdirSync(join(dir, ".changelog"), { recursive: true });
      mkdirSync(join(dir, "apps/apps"), { recursive: true });
      writeFileSync(join(dir, "apps/apps/app.json"), JSON.stringify({ name: "Acme", version: "1.2.0" }));
      writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ platforms: ["web", "ios", "android", "api"], features: [] }));

      writeFileSync(
        join(dir, ".changelog/2026-12-07-pr-1.md"),
        [
          "---",
          "date: 2026-12-07",
          "platforms: [web, ios]",
          "title: Theme switcher",
          "---",
          "- Added light and dark mode toggle.",
          "- Persisted theme preference.",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-07-pr-2.md"),
        [
          "---",
          "date: 2026-12-07",
          "---",
          "### web",
          "- Faster initial page load.",
          "- Added light and dark mode toggle.", // duplicate bullet across untitled vs titled stays clean
          "",
          "### api",
          "- Added cursor pagination to `GET /items`.",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-05-launch.md"),
        [
          "---",
          "date: 2026-12-05",
          "platforms: [web]",
          "---",
          "- Initial web launch.",
        ].join("\n"),
      );

      const doc = collectChangelog(dir, { origin: "https://acme.example" });
      expect(doc.appName).toBe("Acme");
      expect(doc.days.map(day => day.date)).toEqual(["2026-12-07", "2026-12-05"]);

      // Only non-empty platforms appear (android has 0 entries and must be excluded)
      expect(doc.platforms.map(p => p.platform)).toEqual(["web", "ios", "api"]);
      expect(doc.platforms.some(p => p.platform === "android")).toBe(false);

      const dec7 = doc.days[0];
      expect(dec7.platforms.map(p => p.platform)).toEqual(["web", "ios", "api"]);
      expect(dec7.label).toBe("Dec 7, 2026");

      const html = renderChangelogHtml(doc);
      expect(html).toContain("What’s new in Acme.");
      expect(html).not.toContain("Daily product updates grouped by platform");
      expect(html).not.toContain("Preview · PR");
      expect(html).not.toContain("cl-day-iso");
      expect(html).toContain('type="search"');
      expect(html).toContain("Copy Markdown");
      expect(html).toContain('<svg class="cl-icon"');
      expect(html).toContain('data-filter-platform="web"');
      expect(html).toContain('data-filter-platform="ios"');
      expect(html).toContain('data-filter-platform="api"');
      expect(html).not.toContain('data-filter-platform="android"');
      expect(html).toContain('href="/changelog/2026-12-07#web"');
      expect(html).toContain('href="/changelog/2026-12-07#ios"');

      const dayHtml = renderChangelogDayHtml(doc, dec7, { older: "2026-12-05" });
      expect(dayHtml).toContain('id="web"');
      expect(dayHtml).toContain('id="ios"');
      expect(dayHtml).toContain('id="api"');
      expect(dayHtml).not.toContain("cl-day-iso");
      expect(dayHtml).toContain('type="search"');
      expect(dayHtml).toContain("Copy Markdown");
      expect(dayHtml).toContain('href="/changelog/2026-12-05"');
      expect(dayHtml).toContain('<link rel="canonical" href="https://acme.example/changelog/2026-12-07">');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("condenses high-volume single-day platform updates on index while keeping full day page expanded", () => {
    const bullets = Array.from({ length: 12 }, (_, idx) => `Shipped improvement #${idx + 1}.`);
    const doc = buildChangelogDocument(
      [{ date: "2026-12-07", platform: "web", bullets }],
      { appName: "BusyApp" },
    );

    const indexHtml = renderChangelogHtml(doc);
    expect(indexHtml).toContain("Show 6 more updates");
    const dayHtml = renderChangelogDayHtml(doc, doc.days[0]);
    expect(dayHtml).not.toContain("Show 6 more updates");
    expect(dayHtml).toContain("Shipped improvement #12.");
  });

  test("escapes HTML and blocks unsafe links in inline markdown", () => {
    const rendered = renderInlineMarkdown(
      'Fixed `<script>` and **bold** with [good](https://example.com) and [bad](javascript:alert(1)) <img onerror=alert(1)>',
    );
    expect(rendered).toContain("<code>&lt;script&gt;</code>");
    expect(rendered).toContain("<strong>bold</strong>");
    expect(rendered).toContain('<a href="https://example.com/" target="_blank" rel="noopener noreferrer">good</a>');
    expect(rendered).not.toContain("javascript:");
    expect(rendered).not.toContain("<img");
  });

  test("writes static files and generated module cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-changelog-static-"));
    try {
      mkdirSync(join(dir, ".changelog"), { recursive: true });
      mkdirSync(join(dir, "apps/apps"), { recursive: true });
      mkdirSync(join(dir, "packages/backend"), { recursive: true });
      writeFileSync(
        join(dir, "apps/apps/app.json"),
        JSON.stringify({
          name: "StaticApp",
          icons: [{ src: "assets/logo-light.svg" }],
          color_scheme_dark: { icons: [{ src: "assets/logo-dark.svg" }] },
        }),
      );
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ platforms: ["web", "macos"], features: ["authentication"] }),
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-07-hello.md"),
        "---\ndate: 2026-12-07\nplatforms: [web, macos]\n---\n- Shipped static changelog.\n",
      );

      const distDir = join(dir, "dist");
      const doc = writeChangelogStatic(dir, distDir, {
        origin: "https://static.example",
      });
      expect(doc.header?.brandIconLight).toBe("/assets/logo-light.svg");
      expect(doc.header?.brandIconDark).toBe("/assets/logo-dark.svg");
      expect(doc.header?.hasDownloads).toBe(true);
      expect(doc.header?.hasAuthentication).toBe(true);
      expect(existsSync(join(distDir, ".disposabl/changelog/index.html"))).toBe(true);
      expect(existsSync(join(distDir, ".disposabl/changelog/changelog.md"))).toBe(true);
      expect(existsSync(join(distDir, ".disposabl/changelog/changelog.json"))).toBe(true);
      expect(existsSync(join(distDir, ".disposabl/changelog/days/2026-12-07.html"))).toBe(true);
      expect(existsSync(join(distDir, ".disposabl/changelog/days/2026-12-07.md"))).toBe(true);

      const indexHtml = readFileSync(join(distDir, ".disposabl/changelog/index.html"), "utf8");
      expect(indexHtml).toContain('src="/assets/logo-light.svg"');
      expect(indexHtml).toContain('href="/downloads"');
      expect(indexHtml).toContain('href="/sign-in"');
      expect(indexHtml).not.toContain("Preview · PR");

      const genPath = join(dir, "packages/backend/changelog.generated.ts");
      writeChangelogGenerated(dir, { outputPath: genPath });
      const genSource = readFileSync(genPath, "utf8");
      expect(genSource).toContain("// Generated by bun run generate:platforms.");
      expect(genSource).toContain('"appName": "StaticApp"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("HTTP resolver handles content negotiation, static precedence, day routes, and 404s", async () => {
    const doc = buildChangelogDocument(
      [
        { date: "2026-12-07", platform: "web", bullets: ["Added daily changelog."] },
        { date: "2026-12-07", platform: "ios", bullets: ["Refreshed sign-in sheet."] },
      ],
      { appName: "RouteApp" },
    );

    expect(selectChangelogFormat("text/html,application/xhtml+xml")).toBe("html");
    expect(selectChangelogFormat("text/markdown")).toBe("markdown");
    expect(selectChangelogFormat("application/json")).toBe("json");
    expect(selectChangelogFormat("text/plain")).toBe("markdown");
    expect(selectChangelogFormat("*/*")).toBe("html");

    const htmlRes = await resolveChangelogRequest("/changelog", "text/html", { fallbackDoc: doc });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Content-Type")).toContain("text/html");
    expect(await htmlRes.text()).toContain("What’s new in RouteApp.");

    const mdRes = await resolveChangelogRequest("/changelog", "text/markdown", { fallbackDoc: doc });
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(await mdRes.text()).toContain("## 2026-12-07");

    const jsonRes = await resolveChangelogRequest("/changelog.json", null, { fallbackDoc: doc });
    expect(jsonRes.status).toBe(200);
    const parsed = await jsonRes.json();
    expect(parsed.platforms.map((p: { platform: string }) => p.platform)).toEqual(["web", "ios"]);

    const dayRes = await resolveChangelogRequest("/changelog/2026-12-07", "text/html", { fallbackDoc: doc });
    expect(dayRes.status).toBe(200);
    const dayHtml = await dayRes.text();
    expect(dayHtml).toContain('id="web"');
    expect(dayHtml).toContain('id="ios"');

    const dayMdRes = await resolveChangelogRequest("/changelog/2026-12-07.md", null, { fallbackDoc: doc });
    expect(dayMdRes.status).toBe(200);
    expect(await dayMdRes.text()).toContain("Refreshed sign-in sheet.");

    // Static hosting takes precedence when available
    const staticRes = await resolveChangelogRequest("/changelog", "text/html", {
      fallbackDoc: doc,
      readStatic: async assetPath => (assetPath === "/.disposabl/changelog/index.html" ? "<h1>STATIC</h1>" : null),
    });
    expect(await staticRes.text()).toBe("<h1>STATIC</h1>");

    // Unknown dates and invalid paths return 404
    expect((await resolveChangelogRequest("/changelog/2020-01-01", "text/html", { fallbackDoc: doc })).status).toBe(404);
    expect((await resolveChangelogRequest("/changelog/9999-99-99", "text/html", { fallbackDoc: doc })).status).toBe(404);
    expect((await resolveChangelogRequest("/changelog/../etc/passwd", "text/html", { fallbackDoc: doc })).status).toBe(404);
  });

  test("parses fragment platform aliases and filename date fallback", () => {
    const entries = parseChangelogFragment(
      [
        "---",
        "platforms: [mac, sdk, rest]",
        "---",
        "- Unified token refresh.",
      ].join("\n"),
      { filename: "2026-12-04-tokens.md", fallbackDate: "2026-12-01" },
    );
    expect(entries.map(e => [e.date, e.platform])).toEqual([
      ["2026-12-04", "macos"],
      ["2026-12-04", "typescript-sdk"],
      ["2026-12-04", "api"],
    ]);
  });
});
