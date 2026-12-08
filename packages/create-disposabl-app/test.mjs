import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { list } from "tar";
import { parseDocument } from "yaml";

const exec = promisify(execFile), packageDir = import.meta.dirname;
const appId = "00000000-0000-4000-8000-000000000001", appUrl = "https://exact-demo.disposabl.xyz", repositoryUrl = "https://github.com/example/exact-demo.git";
const links = { github: "https://github.com/login/oauth/authorize?state=test", convex: "https://dashboard.convex.dev/oauth/authorize/team?state=test" };
const fields = { appSlug: { type: "string" }, appName: { type: "string" } };
const contract = {
  paths: {
    ...Object.fromEntries(Object.keys(links).flatMap(p => [[`/api/connections/${p}/status`, { get: {} }], [`/api/connections/${p}/connect`, { post: {} }]])),
    "/api/apps/create": { post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: fields, required: Object.keys(fields) } } } } } },
  },
};

test("the packed generator defaults to web and CLI and preserves selections through provider setup", async t => {
  const work = await mkdtemp(join(tmpdir(), "create-disposabl-app-test-")), archive = join(work, "generator.tgz");
  t.after(() => rm(work, { recursive: true, force: true }));
  execFileSync("bun", ["pm", "pack", "--ignore-scripts", "--filename", archive], { cwd: packageDir });
  const files = new Set();
  await list({ file: archive, onReadEntry: e => files.add(e.path) });
  for (const f of ["package/template.tar.gz", "package/platform-config.mjs", "package/app-icon-gen.mjs"]) assert.ok(files.has(f));
  for (const f of ["package/build.mjs", "package/bun.lock"]) assert.ok(!files.has(f));
  execFileSync("bun", ["add", "--ignore-scripts", archive], { cwd: work });
  const packed = JSON.parse(await readFile(join(work, "node_modules/create-disposabl-app/package.json"), "utf8"));
  const repo = "https://github.com/disposabl-dev/create-disposabl-app";
  assert.deepEqual([packed.dependencies["@disposabl/cli"], packed.repository.url, packed.repository.directory, packed.homepage, packed.bugs.url],
    [undefined, `git+${repo}.git`, "packages/create-disposabl-app", `${repo}/tree/main/packages/create-disposabl-app#readme`, `${repo}/issues`]);

  const cli = join(work, "node_modules/create-disposabl-app/index.mjs"), directory = join(work, "exact-demo");
  const scaffold = (name, flags, env = {}) => exec(process.execPath, [cli, name, ...flags], { cwd: work, env: { ...process.env, ...env } });
  const read = f => readFile(join(directory, f), "utf8"), readJson = async f => JSON.parse(await read(f)), config = () => readJson("disposabl.json");
  const missing = (base, ...paths) => Promise.all(paths.map(p => assert.rejects(access(join(base, p)), { code: "ENOENT" })));
  const git = (...a) => execFileSync("git", a, { cwd: directory, encoding: "utf8" }).trim();

  const connected = { github: false, convex: false }, calls = [], credentials = [];
  let failCreate = true, created = false, holdGitHubStatus, rejectSandbox = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), send = (v, code = 200) => { res.statusCode = code; res.end(JSON.stringify(v)); };
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/openapi.json") return send(contract);
    calls.push(url.pathname); credentials.push(req.headers.authorization);
    if (url.pathname === "/api/users/current") return rejectSandbox && req.headers.authorization?.startsWith("Bearer dsp_sandbox_") ? send({ error: "unauthorized" }, 401) : send({ id: "fake-user" });
    const readBody = async () => { let b = ""; for await (const c of req) b += c; return b; };
    const conn = /^\/api\/connections\/(github|convex)\/(status|connect)$/.exec(url.pathname);
    if (conn) {
      const [, provider, cmd] = conn;
      if (provider === "github" && cmd === "status" && holdGitHubStatus) return holdGitHubStatus();
      if (cmd === "status") return send({ connected: connected[provider] });
      return req.method === "POST" && req.headers["content-type"] === "application/json" && (await readBody()) === "{}" ? send({ url: links[provider] }) : send({ error: "expected_json_body" }, 415);
    }
    const input = JSON.parse(await readBody());
    if (url.pathname !== "/api/apps/create" || !connected.github || !connected.convex || input.appSlug !== "exact-demo" || input.appName !== "Exact Demo") return send({ error: "Expected both connections and the app slug and name" }, 400);
    if (failCreate) return send({ error: "Temporary test failure" }, 503);
    created = true;
    return send({ appId, appSlug: input.appSlug, url: appUrl, githubOwner: "example", githubRepoName: "exact-demo" });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const env = { DISPOSABL_API_ORIGIN: `http://127.0.0.1:${server.address().port}`, DISPOSABL_API_KEY: "fixture-key", DISPOSABL_CONFIG_DIR: join(work, "cli-config"), DO_NOT_TRACK: "1" };

  const selected = { platforms: ["web", "android", "ios", "mcp"], features: ["authentication", "payments"] };
  await assert.rejects(scaffold("exact-demo", ["--platforms", selected.platforms.join(","), "--features", selected.features.join(",")], env), e => e.stdout.includes(links.github) && e.stderr.includes("exact-demo --resume"));
  assert.deepEqual(await config(), selected);
  for (const f of ["gradle.lockfile", "gradle-verification.xml"]) assert.equal(await read(`apps/apps/${f}`), await readFile(join(packageDir, `../../apps/apps/${f}`), "utf8"));
  assert.equal((await config()).appSlug, undefined);
  assert.equal((await readJson("package.json")).devDependencies["@disposabl/cli"], "latest");
  await missing(directory, "packages/cli");
  const appCli = join(directory, "node_modules/.bin/disposabl"), cliLock = await read("bun.lock");
  assert.equal((await exec(appCli, ["--version"], { cwd: directory })).stdout.trim(), (await readJson("node_modules/@disposabl/cli/package.json")).version);
  for (const s of ["dev.mjs", "dev-web.mjs", "exact.mjs"]) await access(join(directory, "scripts", s));

  connected.github = true;
  await assert.rejects(scaffold("exact-demo", ["--resume"], env), e => e.stdout.includes(links.convex) && e.stderr.includes("exact-demo --resume"));
  assert.deepEqual([(await config()).appSlug, created], [undefined, false]);
  assert.deepEqual(calls, ["/api/users/current", "/api/connections/github/status", "/api/connections/github/connect", "/api/users/current", "/api/connections/github/status", "/api/connections/convex/status", "/api/connections/convex/connect"]);

  const appConfig = await readJson("apps/apps/app.json");
  assert.equal(appConfig.name, "exact-demo");
  assert.deepEqual([...appConfig.icons, ...appConfig.color_scheme_dark.icons].map(i => i.src), ["assets/icon.png", "assets/icon-light.svg", "assets/icon-dark.png", "assets/icon-dark.svg"]);
  await missing(directory, "apps/apps/assets/disposabl-light.svg", "apps/apps/assets/disposabl-dark.svg");
  const [starterIcon, lightIcon, darkIcon] = await Promise.all([readFile(new URL("../../apps/apps/assets/icon.png", import.meta.url)), readFile(join(directory, "apps/apps/assets/icon.png")), readFile(join(directory, "apps/apps/assets/icon-dark.png"))]);
  for (const png of [lightIcon, darkIcon]) assert.deepEqual([png.readUInt32BE(0), png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [0x89504e47, 1024, 1024, 2]);
  assert.notDeepEqual(lightIcon, starterIcon); assert.notDeepEqual(lightIcon, darkIcon);
  for (const svg of ["assets/icon-light.svg", "assets/icon-dark.svg"]) assert.match(await read(`apps/apps/${svg}`), /^<svg\b/);

  appConfig.name = "Exact Demo";
  await writeFile(join(directory, "apps/apps/app.json"), JSON.stringify(appConfig));
  connected.convex = true;
  const checking = new Promise(r => { holdGitHubStatus = r; });
  const interrupted = scaffold("exact-demo", ["--resume"], env), interruptedResult = assert.rejects(interrupted, e => e.code === 130 && e.stderr.includes("exact-demo --resume"));
  await checking; interrupted.child.kill("SIGINT"); await interruptedResult; holdGitHubStatus = undefined;
  assert.equal((await config()).appSlug, undefined);

  await assert.rejects(scaffold("exact-demo", ["--resume"], env), /exact-demo --resume/);
  assert.equal((await config()).appSlug, undefined);
  failCreate = false;
  assert.match((await scaffold("exact-demo", ["--resume"], env)).stdout, /App slug saved in disposabl.json/);
  assert.equal(await read("bun.lock"), cliLock);
  const linkedCfg = await config();
  assert.deepEqual([linkedCfg.appSlug, linkedCfg.appId, linkedCfg.apiOrigin, created], ["exact-demo", undefined, appUrl, true]);
  const callsBeforeRejected = calls.length;
  await assert.rejects(scaffold("exact-demo", ["--resume"], { ...env, DISPOSABL_API_ORIGIN: "http://127.0.0.1:1" }), /Set DISPOSABL_API_ORIGIN/);
  assert.equal(calls.length, callsBeforeRejected);
  assert.deepEqual({ platforms: linkedCfg.platforms, features: linkedCfg.features }, selected);
  assert.deepEqual(JSON.parse(execFileSync("bun", ["--print", 'JSON.stringify((await import("./packages/disposabl-kit/server/platform.ts")).platform.mobile)'], { cwd: directory, encoding: "utf8" })).sort(), ["android", "ios"]);
  assert.equal(git("remote", "get-url", "origin"), repositoryUrl);
  await missing(directory, "packages/backend/.env.local", "apps/apps/.env.local");

  assert.deepEqual([...(await read("packages/backend/convex/schema.ts")).matchAll(/^\s*(\w+): defineTable\(/gm)].map(m => m[1]), ["users"]);
  for (const f of ["packages/backend/convex/feedback.ts", "packages/backend/convex/feedbackNode.ts", "packages/disposabl-kit/server/feedback.ts", "packages/disposabl-kit/server/feedbackNode.ts", "packages/disposabl-kit/client/feedback.contract", "apps/apps/feedback.ts", ".agents/skills/disposabl-feedback/SKILL.md", ".agents/skills/disposabl-triage/SKILL.md", ".claude/skills/disposabl-feedback/SKILL.md", ".claude/skills/disposabl-triage/SKILL.md"]) await access(join(directory, f));
  assert.doesNotMatch(await read("apps/apps/app.contract"), /counter|convex-count|convex-increment/);
  assert.doesNotMatch(await read("apps/apps/app.ts"), /counter:/);
  assert.match(await read("apps/apps/app.contract"), /mcpConsent\.userCode/);
  assert.match(await read("apps/apps/assets/platform-web.js"), /Object\.entries\(\{ request, decision, userCode \}\)/);
  assert.equal(await read("packages/bun.lock"), await readFile(join(packageDir, "../bun.lock"), "utf8"));

  const app = await readJson("apps/apps/app.json");
  assert.equal(app.name, "Exact Demo");
  assert.match(app.host.web.head[0].script.src, /^\/assets\/platform-web\.js\?v=\d+$/);
  assert.match(app.host.android.id, /^dev\.disposabl\.app\.a[a-z0-9]+$/);
  assert.equal(app.app.id, app.host.android.id);
  for (const s of ["apps/apps/auth.ts", "packages/disposabl-kit/server/authSettings.ts"]) assert.ok((await read(s)).includes(`${app.app.id}:/oauth/google`));

  const sshOrigin = "git@github.com:Example/exact-demo.git";
  git("remote", "set-url", "origin", sshOrigin);
  const edited = { ...await config(), platforms: ["api", "claude-plugin", "codex-plugin"], features: ["authentication"] };
  await writeFile(join(directory, "disposabl.json"), JSON.stringify(edited));
  await scaffold("exact-demo", ["--resume"], env);
  assert.deepEqual(await config(), edited);
  assert.deepEqual([git("config", "--get", "remote.origin.url"), (await config()).appSlug], [sshOrigin, "exact-demo"]);
  for (const p of ["plugins/claude-code/exact-demo/.mcp.json", "plugins/codex/exact-demo/.mcp.json"]) assert.deepEqual(await readJson(p), { mcpServers: { "exact-demo": { type: "http", url: `${appUrl}/mcp` } } });
  for (const m of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) assert.equal((await readJson(m)).name, "exact-demo");

  const appEnv = join(directory, "packages/backend/.env.local");
  await writeFile(appEnv, "CONVEX_SITE_URL=http://127.0.0.1:1\n");
  const serviceCli = (...a) => exec(appCli, a, { cwd: directory, env: { ...process.env, ...env, DISPOSABL_API_ORIGIN: "" } });
  assert.deepEqual(JSON.parse((await serviceCli("connections", "github", "status")).stdout), { connected: true });
  assert.deepEqual(JSON.parse((await serviceCli("--service", "login", "status")).stdout).currentUser, { id: "fake-user" });
  await assert.rejects(serviceCli("status")); await rm(appEnv);

  const sandboxToken = `dsp_sandbox_${"f".repeat(64)}`, sandboxFixture = join(work, "sandbox-fixture.mjs");
  await writeFile(sandboxFixture, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const r = fs.readFileSync; fs.readFileSync = (f, ...a) => f === "/dev/shm/disposabl/session.json" ? process.env.TEST_SANDBOX_SESSION : r(f, ...a); syncBuiltinESMExports();`);
  const session = { origin: env.DISPOSABL_API_ORIGIN, token: sandboxToken, expiresAt: Date.now() + 300_000 };
  const managed = { ...env, DISPOSABL_API_ORIGIN: "http://127.0.0.1:1", DISPOSABL_SANDBOX_ORIGIN: session.origin, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${sandboxFixture}`].filter(Boolean).join(" "), TEST_SANDBOX_SESSION: JSON.stringify(session) };
  const runCli = (a, o = {}) => exec(appCli, a, { cwd: directory, env: { ...process.env, ...managed, ...o } });
  assert.deepEqual(JSON.parse((await runCli(["login", "status"])).stdout).currentUser, { id: "fake-user" });
  assert.equal(credentials.at(-1), `Bearer ${sandboxToken}`);
  const beforeManaged = calls.length;
  await scaffold("exact-demo", ["--resume"], managed);
  assert.deepEqual(calls.slice(beforeManaged), ["/api/users/current", "/api/connections/github/status", "/api/connections/convex/status", "/api/apps/create"]);
  assert.ok(credentials.slice(beforeManaged).every(tok => tok === `Bearer ${sandboxToken}`));
  rejectSandbox = true;
  await assert.rejects(runCli(["login", "--no-browser"]), /Disposabl session unavailable in Boat/);
  rejectSandbox = false;
  const beforeExpired = calls.length, expired = { TEST_SANDBOX_SESSION: JSON.stringify({ ...session, expiresAt: Date.now() - 1 }) };
  for (const fn of [() => runCli(["login", "status"], expired), () => runCli(["login", "--no-browser"], expired), () => scaffold("exact-demo", ["--resume"], { ...managed, ...expired })]) await assert.rejects(fn(), /Disposabl session unavailable in Boat/);
  assert.equal(calls.length, beforeExpired);

  const wf = async name => { const d = parseDocument(await read(`.github/workflows/${name}`)); assert.deepEqual(d.errors, []); return d; };
  const deploy = await wf("deploy.yml"), production = await wf("production.yml");
  assert.deepEqual(deploy.getIn(["on", "push", "branches"], true).toJSON(), ["main"]);
  assert.deepEqual([deploy.hasIn(["on", "pull_request"]), deploy.hasIn(["jobs", "publish"]), deploy.getIn(["jobs", "deploy", "uses"]), deploy.getIn(["jobs", "deploy", "permissions", "contents"]), deploy.getIn(["jobs", "deploy", "permissions", "id-token"])],
    [true, false, "disposabl-dev/create-disposabl-app/.github/workflows/deploy.yml@main", "write", "write"]);
  assert.deepEqual([production.getIn(["jobs", "apple", "uses"]), production.getIn(["permissions", "id-token"]), (await wf("submit-plugins.yml")).getIn(["jobs", "submit", "uses"])],
    ["disposabl-dev/create-disposabl-app/.github/workflows/production-apple.yml@main", "write", "disposabl-dev/create-disposabl-app/.github/workflows/submit-plugins.yml@main"]);
  await missing(directory, ".github/workflows/production-apple.yml", ".github/workflows/refresh.yml", ".github/ci/boat.sh", ".github/ci/cache-build.sh", ".github/ci/android-key.sh");
  await access(join(directory, "apps/apps/.gitignore"));

  const priorCalls = calls.length;
  await exec("npx", ["--yes", "--package", archive, "--", "create-disposabl-app", "offline-app", "--skip-setup"], { cwd: work, env: { ...process.env, ...env } });
  assert.equal(calls.length, priorCalls);
  assert.deepEqual(JSON.parse(await readFile(join(work, "offline-app/disposabl.json"), "utf8")), { platforms: ["web", "cli"], features: ["authentication"] });
  for (const [name, plat, feat, expected] of [
    ["headless-app", "mcp,cli", "", { platforms: ["web", "mcp", "cli"], features: [] }],
    ["web-only-app", "none", "", { platforms: ["web"], features: [] }],
    ["plugin-app", "claude-plugin,codex-plugin", "authentication", { platforms: ["web", "claude-plugin", "codex-plugin", "mcp"], features: ["authentication"] }],
    ["claude-only-app", "claude-plugin", "", { platforms: ["web", "claude-plugin", "mcp"], features: [] }],
    ["desktop-app", "linux,windows", "", { platforms: ["web", "linux", "windows"], features: [] }],
  ]) {
    await scaffold(name, ["--skip-setup", "--platforms", plat, "--features", feat], env);
    assert.deepEqual(JSON.parse(await readFile(join(work, name, "disposabl.json"), "utf8")), expected);
  }
  await assert.rejects(scaffold("invalid-app", ["--skip-setup", "--features", "payments"], env), /payments requires authentication/);
  await missing(work, "invalid-app");
  await assert.rejects(scaffold("offline-app", ["--skip-setup"], env), /EEXIST/);

  const offlineApp = join(work, "offline-app");
  assert.notDeepEqual(await readFile(join(offlineApp, "apps/apps/assets/icon.png")), lightIcon);
  for (const p of [".changelog/.gitkeep", ".agents/skills/.gitkeep", ".claude/skills/.gitkeep"]) {
    assert.equal(await readFile(join(offlineApp, p), "utf8"), "");
    execFileSync("git", ["add", "--dry-run", "--", p], { cwd: offlineApp });
  }
  for (const f of ["packages/disposabl-kit/server/changelog.ts", "packages/disposabl-kit/server/changelog-http.ts", "packages/disposabl-kit/server/changelog-build.mjs", "packages/disposabl-kit/client/changelog.contract", "packages/disposabl-kit/client/platform-icon.contract"]) await access(join(offlineApp, f));
  await missing(offlineApp, "packages/skills");
});
