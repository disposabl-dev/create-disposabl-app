import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v } from "convex/values";
import { collectOpenApiSpec } from "../scripts/openapi-build";
import {
  buildPlatformSpec,
  detectBreakingChanges,
  extractExposedOperations,
  formatBreakingReport,
  PLATFORM_SPEC_FILE,
  type ExposedDefinition,
} from "../scripts/platform-contract";
import { collectMcpUiSourcesFromSpec } from "../scripts/verify-mcp-apps";

describe("unified platform spec", () => {
  const exposedMap = new WeakMap<object, ExposedDefinition>();
  const listApps = { _fn: "listApps" };
  const deleteApp = { _fn: "deleteApp" };
  const secretMcpOnly = { _fn: "secretMcpOnly" };
  const privateHelper = { _fn: "privateHelper" };

  exposedMap.set(listApps, {
    kind: "query",
    platforms: true,
    description: "List apps.",
    ui: { component: "components/apps/AppsListView", title: "Apps" },
    args: { userId: v.id("users"), limit: v.optional(v.number()) },
    returns: v.array(v.object({ id: v.string(), name: v.string() })),
  });
  exposedMap.set(deleteApp, {
    kind: "mutation",
    platforms: { api: true, mcp: false },
    destructive: true,
    description: "Delete an app.",
    args: { userId: v.id("users"), appId: v.id("apps") },
    returns: v.object({ deleted: v.boolean() }),
  });
  exposedMap.set(secretMcpOnly, {
    kind: "action",
    platforms: { api: false, mcp: true },
    description: "MCP-only helper.",
    ui: "components/apps/AppsListView",
    args: { userId: v.id("users"), prompt: v.string() },
    returns: v.null(),
  });

  const modules = {
    "apps/internal": { list: listApps, delete: deleteApp, helper: privateHelper },
    "agent/tools": { run: secretMcpOnly },
  };

  test("extractExposedOperations captures API, MCP, schemas, and normalized UI bindings", () => {
    const ops = extractExposedOperations(modules, exposedMap);
    expect(ops.map((o) => o.path)).toEqual(["agent/tools/run", "apps/delete", "apps/list"]);

    const list = ops.find((o) => o.path === "apps/list")!;
    expect(list.name).toBe("apps_list");
    expect(list.method).toBe("GET");
    expect(list.platforms).toEqual({ api: true, mcp: true });
    expect(list.ui).toEqual({ slug: "apps-list-view", target: "components/apps/AppsListView", title: "Apps" });
    expect(list.inputSchema.properties).not.toHaveProperty("userId");

    const del = ops.find((o) => o.path === "apps/delete")!;
    expect(del.method).toBe("DELETE");
    expect(del.destructive).toBe(true);
    expect(del.platforms).toEqual({ api: true, mcp: false });
    expect(del.ui).toBeUndefined();

    const mcpOnly = ops.find((o) => o.path === "agent/tools/run")!;
    expect(mcpOnly.method).toBe("POST");
    expect(mcpOnly.platforms).toEqual({ api: false, mcp: true });
    expect(mcpOnly.ui).toEqual({ slug: "apps-list-view", target: "components/apps/AppsListView" });
  });

  test("buildPlatformSpec builds single source-of-truth spec with and without CLI", () => {
    const ops = extractExposedOperations(modules, exposedMap);
    const withCli = buildPlatformSpec({
      operations: ops,
      project: { name: "Orbit", version: "2.1.0", scheme: "orbit" },
      cliPkg: {
        name: "@orbit/cli",
        private: false,
        bin: { orbit: "./index.mjs" },
        disposabl: { origin: "https://orbit.app", cloudOrigin: "https://orbit.convex.cloud" },
      },
      hasCli: true,
    });

    expect(withCli.version).toBe(1);
    expect(withCli.app).toEqual({ name: "Orbit", version: "2.1.0", scheme: "orbit" });
    expect(withCli.cli).toEqual({
      name: "Orbit",
      packageName: "@orbit/cli",
      bin: "orbit",
      scheme: "orbit",
      private: false,
      defaultOrigin: "https://orbit.app",
      defaultCloudOrigin: "https://orbit.convex.cloud",
    });

    const withoutCli = buildPlatformSpec({
      operations: ops,
      project: { name: "Orbit" },
      cliPkg: null,
      hasCli: false,
    });
    expect(withoutCli.cli).toBeNull();
  });

  test("detectBreakingChanges works directly on PlatformSpec and ignores non-breaking metadata edits", () => {
    const ops = extractExposedOperations(modules, exposedMap);
    const baseline = buildPlatformSpec({
      operations: ops,
      project: { name: "Orbit", version: "1.0.0" },
      hasCli: true,
    });

    // Updating descriptions, app version, or adding an optional arg is non-breaking
    const nonBreaking = structuredClone(baseline);
    nonBreaking.app.version = "1.1.0";
    nonBreaking.operations[2]!.description = "Updated description.";
    nonBreaking.operations[2]!.inputSchema.properties!.cursor = { type: "string" };
    expect(detectBreakingChanges(baseline, nonBreaking, true)).toEqual([]);

    // Removing an operation or adding a required arg is breaking
    const breaking = structuredClone(baseline);
    breaking.operations = breaking.operations.filter((o) => o.path !== "apps/delete");
    breaking.operations[1]!.inputSchema.properties!.orgId = { type: "string" };
    breaking.operations[1]!.inputSchema.required = ["orgId"];

    const issues = detectBreakingChanges(baseline, breaking, true);
    expect(issues.length).toBe(2);
    const report = formatBreakingReport(issues, false);
    expect(report).toContain(`packages/backend/${PLATFORM_SPEC_FILE}`);
    expect(report).toContain("apps/delete");
    expect(report).toContain('added required argument "orgId"');
  });

  test("collectOpenApiSpec and collectMcpUiSourcesFromSpec derive purely from platforms.generated.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-unified-spec-"));
    try {
      mkdirSync(join(dir, "packages/backend"), { recursive: true });
      mkdirSync(join(dir, "apps/app/components/apps"), { recursive: true });
      writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ name: "Orbit", version: "2.1.0", platforms: ["web", "api"] }));
      writeFileSync(
        join(dir, "apps/app/components/apps/AppsListView.tsx"),
        "export function AppsListView() { return null; }\n",
      );

      const ops = extractExposedOperations(modules, exposedMap);
      const spec = buildPlatformSpec({
        operations: ops,
        project: { name: "Orbit", version: "2.1.0", scheme: "orbit" },
        hasCli: false,
      });
      writeFileSync(join(dir, "packages/backend", PLATFORM_SPEC_FILE), JSON.stringify(spec, null, 2));

      const openApi = collectOpenApiSpec(dir);
      expect(openApi.openapi).toBe("3.1.0");
      expect(openApi.info.title).toBe("Orbit API");
      expect(openApi.info.version).toBe("2.1.0");
      expect(Object.keys(openApi.paths)).toEqual(["/api/apps/delete", "/api/apps/list"]);

      const ui = collectMcpUiSourcesFromSpec(join(dir, "packages/backend"), spec);
      expect(ui.errors).toEqual([]);
      expect(ui.sources).toHaveLength(1);
      expect(ui.sources[0]).toMatchObject({
        slug: "apps-list-view",
        target: "components/apps/AppsListView",
        primaryTool: "apps_list",
        title: "Apps",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI manifest resolution prefers monorepo backend spec over stale staged copy", async () => {
    const { resolveManifestPath } = await import("../../cli/commands.mjs");
    const dir = mkdtempSync(join(tmpdir(), "disposabl-cli-resolve-"));
    try {
      const cliDir = join(dir, "packages/cli");
      const backendDir = join(dir, "packages/backend");
      mkdirSync(cliDir, { recursive: true });
      mkdirSync(backendDir, { recursive: true });
      const stagedPath = join(cliDir, PLATFORM_SPEC_FILE);
      const backendPath = join(backendDir, PLATFORM_SPEC_FILE);

      // Standalone install: only bundled copy exists
      writeFileSync(stagedPath, "{}");
      expect(resolveManifestPath(cliDir)).toBe(stagedPath);

      // Workspace checkout: backend spec wins even if a stale staged file remains
      writeFileSync(backendPath, "{}");
      expect(resolveManifestPath(cliDir)).toBe(backendPath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
