import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildChangelogDocument, collectChangelog, parseChangelogFragment, writeChangelogGenerated } from "../../disposabl-kit/server/changelog-build.mjs";
import { resolveChangelogResponse, selectChangelogFormat } from "../../disposabl-kit/server/changelog-http";

describe("changelog build and HTTP endpoints", () => {
  test("groups same-day fragments cohesively by date and platform and omits empty platforms", () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-changelog-test-"));
    try {
      mkdirSync(join(dir, ".changelog"), { recursive: true });
      mkdirSync(join(dir, "apps/apps"), { recursive: true });
      const write = (rel: string, body: string) => writeFileSync(join(dir, rel), body);
      write("apps/apps/app.json", JSON.stringify({ name: "Acme" }));
      write("disposabl.json", JSON.stringify({ platforms: ["web", "ios", "android", "api"], features: [] }));
      write(".changelog/2026-12-07-pr-1.md", "---\ndate: 2026-12-07\nplatforms: [web, ios]\ntitle: Theme switcher\n---\n- Added light and dark mode toggle.\n");
      write(".changelog/2026-12-07-pr-2.md", "---\ndate: 2026-12-07\n---\n### web\n- Faster initial page load.\n\n### api\n- Added cursor pagination.\n");
      write(".changelog/2026-12-05-launch.md", "---\ndate: 2026-12-05\nplatforms: [web]\n---\n- Initial web launch.\n");

      const doc = collectChangelog(dir);
      expect(doc.appName).toBe("Acme");
      expect(doc.days.map(d => d.date)).toEqual(["2026-12-07", "2026-12-05"]);
      expect(doc.days[0].label).toBe("Dec 7, 2026");
      expect(doc.platforms.map(p => p.platform)).toEqual(["web", "ios", "api"]);
      expect(doc.platforms.some(p => p.platform === "android")).toBe(false);
      expect(doc.markdown).toContain("## Dec 7, 2026");
      expect(doc.markdown).toContain("### Web (`/changelog/2026-12-07#web`)");

      const genPath = join(dir, "packages/backend/changelog.generated.ts");
      writeChangelogGenerated(dir, { outputPath: genPath });
      expect(readFileSync(genPath, "utf8")).toContain('"appName": "Acme"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolves SPA HTML, Markdown, JSON, day routes, and 404s cleanly", async () => {
    const doc = buildChangelogDocument([
      { date: "2026-12-07", platform: "web", bullets: ["Added daily changelog."] },
      { date: "2026-12-07", platform: "ios", bullets: ["Refreshed sign-in sheet."] },
    ], { appName: "RouteApp" });
    const readSpa = async () => "<!doctype html><html><head><title>RouteApp</title></head><body><div id='exact-root'></div></body></html>";
    const get = (path: string, accept: string | null) => resolveChangelogResponse(path, accept, doc, readSpa);

    expect([selectChangelogFormat("text/html"), selectChangelogFormat("text/markdown"), selectChangelogFormat("application/json")]).toEqual(["html", "markdown", "json"]);

    const htmlRes = await get("/changelog", "text/html");
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("<title>RouteApp Changelog</title>");
    expect(html).toContain('href="/changelog.md"');

    const mdRes = await get("/changelog", "text/markdown");
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(await mdRes.text()).toContain("## Dec 7, 2026");

    const jsonRes = await get("/changelog.json", null);
    expect(jsonRes.status).toBe(200);
    expect((await jsonRes.json()).platforms.map((p: { platform: string }) => p.platform)).toEqual(["web", "ios"]);

    const dayHtmlRes = await get("/changelog/2026-12-07", "text/html");
    expect(dayHtmlRes.status).toBe(200);
    expect(await dayHtmlRes.text()).toContain("<title>Dec 7, 2026 — RouteApp Changelog</title>");

    const dayMdRes = await get("/changelog/2026-12-07.md", null);
    expect(dayMdRes.status).toBe(200);
    expect(await dayMdRes.text()).toContain("Refreshed sign-in sheet.");

    expect((await get("/changelog/2020-01-01", "text/html")).status).toBe(404);
    expect((await get("/changelog/../secret", "text/html")).status).toBe(404);
  });

  test("parses platform aliases and filename date fallback", () => {
    const entries = parseChangelogFragment("---\nplatforms: [mac, sdk, rest]\n---\n- Unified token refresh.\n", { filename: "2026-12-04-tokens.md", fallbackDate: "2026-12-01" });
    expect(entries.map(e => [e.date, e.platform])).toEqual([["2026-12-04", "macos"], ["2026-12-04", "typescript-sdk"], ["2026-12-04", "api"]]);
  });
});
