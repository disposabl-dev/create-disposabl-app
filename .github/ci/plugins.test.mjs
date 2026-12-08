import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { buildPlugins, writePlugins } from "../../packages/disposabl-kit/server/plugins-build.mjs";
import { buildCiPlugins, publishPluginsBranch } from "./plugins.mjs";
import { submitClaudePlugin, upsertClaudeMarketplace, upsertCodexMarketplace } from "./submit-plugins.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const writeFile = (r, rel, b) => { const f = join(r, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); };
const readJson = p => JSON.parse(readFileSync(p, "utf8"));

function createFixture(t, { platforms = ["claude-plugin", "codex-plugin"], features = ["authentication"], appSlug = "demo-app", apiOrigin = "https://demo-app.disposabl.xyz" } = {}) {
  const dir = tmp(t, "disposabl-plugins-test-");
  writeFile(dir, "disposabl.json", JSON.stringify({ appSlug, apiOrigin, platforms, features }, null, 2) + "\n");
  writeFile(dir, "apps/apps/app.json", JSON.stringify({ name: "Demo App", version: "0.1.0", icons: [{ src: "assets/icon.png" }] }, null, 2) + "\n");
  mkdirSync(join(dir, "apps/apps/assets"), { recursive: true });
  cpSync(join(repoRoot, "apps/apps/assets/icon.png"), join(dir, "apps/apps/assets/icon.png"));
  for (const [rel, name, desc] of [[".claude/skills/claude-only/SKILL.md", "claude-only", "Claude-specific workflow."], [".agents/skills/codex-only/SKILL.md", "codex-only", "Codex-specific workflow."], ["packages/skills/shared-skill/SKILL.md", "shared-skill", "Shared workflow for both hosts."]]) writeFile(dir, rel, `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n`);
  return dir;
}

test("generates host-specific Claude Code and Codex plugins, merges skills, and cleans up disabled outputs", t => {
  const dir = createFixture(t), first = writePlugins(dir, { repository: "example/demo-app" });
  assert.deepEqual([first.enabled, first.claudeEnabled, first.codexEnabled, first.version, first.mcpUrl], [true, true, true, "0.1.0", "https://demo-app.disposabl.xyz/mcp"]);
  assert.doesNotThrow(() => writePlugins(dir, { repository: "example/demo-app", check: true }));
  for (const rel of [".claude-plugin/marketplace.json", "plugins/claude-code/demo-app/skills/shared-skill/SKILL.md", "plugins/claude-code/demo-app/skills/claude-only/SKILL.md", ".agents/plugins/marketplace.json", "plugins/codex/demo-app/skills/shared-skill/SKILL.md", "plugins/codex/demo-app/skills/codex-only/SKILL.md", "plugins/codex/demo-app/assets/icon.png"]) assert.ok(existsSync(join(dir, rel)), rel);
  for (const rel of ["plugins/claude-code/demo-app/skills/codex-only/SKILL.md", "plugins/codex/demo-app/skills/claude-only/SKILL.md"]) assert.ok(!existsSync(join(dir, rel)), rel);
  assert.deepEqual(readJson(join(dir, "plugins/claude-code/demo-app/.mcp.json")), { mcpServers: { "demo-app": { type: "http", url: "https://demo-app.disposabl.xyz/mcp" } } });
  assert.equal(readJson(join(dir, ".agents/plugins/marketplace.json")).plugins[0].policy.authentication, "ON_INSTALL");
  const cfg = readJson(join(dir, "disposabl.json")); cfg.platforms = ["claude-plugin"]; cfg.features = [];
  writeFileSync(join(dir, "disposabl.json"), JSON.stringify(cfg, null, 2) + "\n");
  writePlugins(dir, { repository: "example/demo-app" });
  assert.deepEqual([existsSync(join(dir, ".claude-plugin/marketplace.json")), existsSync(join(dir, ".agents/plugins/marketplace.json")), existsSync(join(dir, "plugins/codex")), existsSync(join(dir, ".agents/skills/codex-only/SKILL.md"))], [true, false, false, true]);
});

test("automatically bumps plugin versions only when substantive content changes and publishes to plugins branch", t => {
  const dir = createFixture(t), work = tmp(t, "disposabl-plugins-ci-"), remote = join(work, "remote.git");
  execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir, stdio: "ignore" });
  const runBuild = (n, previousDir) => buildCiPlugins({ root: dir, outDir: join(work, `dist${n}`), archivesDir: join(work, `arch${n}`), repository: "example/demo-app", ...(previousDir ? { previousDir } : {}) });
  const clonePrev = n => { const p = join(work, `prev${n}`); execFileSync("git", ["clone", "--branch", "agent-plugins", remote, p], { stdio: "ignore" }); return p; };

  const b1 = runBuild(1); assert.deepEqual([b1.version, b1.changed, b1.archives.length], ["0.1.0", true, 2]);
  const p1 = publishPluginsBranch({ repoDir: dir, distDir: join(work, "dist1"), version: b1.version, sourceSha: "a".repeat(40) });
  assert.equal(p1.pushed, true); assert.match(p1.commitSha, /^[0-9a-f]{40}$/);

  const prev1 = clonePrev(1), b2 = runBuild(2, prev1); assert.deepEqual([b2.version, b2.changed], ["0.1.0", false]);
  assert.equal(publishPluginsBranch({ repoDir: dir, distDir: join(work, "dist2"), version: b2.version }).pushed, false);

  writeFileSync(join(dir, "packages/skills/shared-skill/SKILL.md"), "---\nname: shared-skill\ndescription: Updated shared workflow.\n---\n\n# Updated\n");
  const b3 = runBuild(3, prev1); assert.deepEqual([b3.version, b3.changed], ["0.1.1", true]);
  const p3 = publishPluginsBranch({ repoDir: dir, distDir: join(work, "dist3"), version: b3.version, sourceSha: "b".repeat(40) });
  assert.equal(p3.pushed, true); assert.notEqual(p3.commitSha, p1.commitSha);

  const prev2 = clonePrev(2), appJson = readJson(join(dir, "apps/apps/app.json")); appJson.version = "1.0.0";
  writeFileSync(join(dir, "apps/apps/app.json"), JSON.stringify(appJson, null, 2) + "\n");
  const b4 = runBuild(4, prev2); assert.deepEqual([b4.version, b4.changed], ["1.0.0", true]);
});

test("rejects invalid origins, missing skill frontmatter, and symlinked skills", t => {
  const dir = createFixture(t);
  for (const origin of ["http://public.example", "https://example.com/nested"]) assert.throws(() => buildPlugins(dir, { origin }), /HTTPS origin/);
  writeFileSync(join(dir, "packages/skills/shared-skill/SKILL.md"), "# No frontmatter\n");
  assert.throws(() => buildPlugins(dir), /missing YAML frontmatter/);
  const symDir = createFixture(t);
  symlinkSync(join(symDir, "disposabl.json"), join(symDir, "packages/skills/shared-skill/leak.json"));
  assert.throws(() => buildPlugins(symDir), /cannot be symlinks/);
});

test("marketplace submission helpers upsert entries cleanly and generate Claude directory payload", t => {
  const codexBase = JSON.stringify({ name: "openai-curated", plugins: [{ name: "linear", source: { source: "local", path: "./plugins/linear" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }] });
  const codexAdded = JSON.parse(upsertCodexMarketplace(codexBase, { name: "disposabl", category: "Developer Tools", authentication: true }));
  assert.equal(codexAdded.plugins.length, 2);
  assert.deepEqual(codexAdded.plugins[1], { name: "disposabl", source: { source: "local", path: "./plugins/disposabl" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Developer Tools" });
  const codexUpdated = JSON.parse(upsertCodexMarketplace(JSON.stringify(codexAdded), { name: "disposabl", category: "Productivity", authentication: false }));
  assert.deepEqual([codexUpdated.plugins.length, codexUpdated.plugins[1].policy.authentication, codexUpdated.plugins[1].category], [2, "ON_USE", "Productivity"]);

  const claudeAdded = JSON.parse(upsertClaudeMarketplace(JSON.stringify({ name: "team-marketplace", owner: { name: "Team" }, plugins: [] }), { name: "disposabl", description: "Build apps", author: { name: "Disposabl" }, category: "development", repositoryUrl: "https://github.com/disposabl-dev/disposabl", pluginPath: "plugins/claude-code/disposabl", ref: "plugins", sha: "c".repeat(40), homepage: "https://www.disposabl.dev" }));
  assert.equal(claudeAdded.plugins.length, 1);
  assert.deepEqual(claudeAdded.plugins[0].source, { source: "git-subdir", url: "https://github.com/disposabl-dev/disposabl.git", path: "plugins/claude-code/disposabl", ref: "plugins", sha: "c".repeat(40) });

  const dir = createFixture(t), work = tmp(t, "disposabl-submit-test-");
  const built = buildCiPlugins({ root: dir, outDir: join(work, "dist"), archivesDir: join(work, "arch"), repository: "example/demo-app" });
  assert.equal(submitClaudePlugin({ built, distDir: join(work, "dist"), outDir: join(work, "sub"), branch: "plugins", pluginsSha: "d".repeat(40), dryRun: true }).skipped, false);
  const saved = readJson(join(work, "sub/claude-code/claude-directory-submission.json"));
  assert.deepEqual([saved.portal, saved.gitSource.path, saved.gitSource.sha], ["https://claude.ai/directory/manage", "plugins/claude-code/demo-app", "d".repeat(40)]);
});

test("root repository plugin manifests stay up to date whenever plugin platforms are enabled", () => {
  const cfg = readJson(join(repoRoot, "disposabl.json")), has = Array.isArray(cfg.platforms) && cfg.platforms.some(n => n === "claude-plugin" || n === "codex-plugin");
  const r = writePlugins(repoRoot, { check: true });
  assert.equal(r.enabled, has);
  if (has && cfg.appSlug === "disposabl") {
    assert.deepEqual([r.claudeEnabled, r.codexEnabled, r.slug, r.mcpUrl], [true, true, "disposabl", "https://www.disposabl.dev/mcp"]);
    assert.ok(r.skills.claude.some(s => s.name === "disposabl-apps") && r.skills.codex.some(s => s.name === "disposabl-apps"));
  }
});
