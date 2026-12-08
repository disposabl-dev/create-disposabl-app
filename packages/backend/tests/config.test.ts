import { expect, test } from "bun:test";
import { platform } from "@disposabl-kit/server/platforms.ts";
import { normalizePlatforms } from "../../disposabl-kit/server/platform-config.mjs";

test("payments requires authentication", () => {
  for (const platforms of [["web"], ["cli"], ["typescript-sdk"], ["cli", "typescript-sdk"]]) {
    expect(() => platform.read({ platforms, features: ["payments"] })).toThrow('Add "authentication" to "features" or remove "payments".');
  }
});

test("read enables only selected clients", () => {
  expect(platform.read({ platforms: ["web", "android", "mcp"], features: [] })).toMatchObject({ web: true, frontend: true, mobile: ["android"], macos: false, linux: false, windows: false });
  expect(platform.read({ platforms: ["web", "linux", "windows"], features: [] })).toMatchObject({ native: true, desktop: ["linux", "windows"] });
});

test("CLI and TypeScript SDK enable their packages and the API while keeping web enabled", () => {
  for (const [platforms, packages] of [[["cli"], ["cli"]], [["typescript-sdk"], ["sdk"]], [["cli", "typescript-sdk"], ["cli", "sdk"]], [["api"], []]] as const) {
    expect(platform.read({ platforms, features: [] })).toMatchObject({ packages: [...packages], api: true, mcp: false, web: true, frontend: true });
  }
});

test("web cannot be disabled and Claude Code / Codex plugins automatically enable MCP and OAuth", () => {
  expect(platform.read({ platforms: [], features: [] })).toMatchObject({ web: true, frontend: true });
  expect(normalizePlatforms([])).toEqual(["web"]);
  for (const [platforms, plugins] of [
    [["claude-plugin"], ["claude-plugin"]],
    [["codex-plugin"], ["codex-plugin"]],
    [["claude-plugin", "codex-plugin"], ["claude-plugin", "codex-plugin"]],
  ] as const) {
    expect(platform.read({ platforms, features: ["authentication"] })).toMatchObject({
      web: true, plugins: [...plugins], claudePlugin: platforms.includes("claude-plugin"),
      codexPlugin: platforms.includes("codex-plugin"), mcp: true, oauth: true,
    });
    expect(normalizePlatforms(platforms)).toEqual(["web", ...platforms, "mcp"]);
  }
  expect(normalizePlatforms(["mcp", "claude-plugin"])).toEqual(["web", "mcp", "claude-plugin"]);
  expect(normalizePlatforms(["web", "cli"])).toEqual(["web", "cli"]);
});
