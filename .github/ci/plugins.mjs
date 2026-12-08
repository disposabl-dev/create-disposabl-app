import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { writePlugins } = await import(pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/disposabl-kit/server/plugins-build.mjs")).href);
const git = (cwd, args, opts = {}) => execFileSync("git", args, { cwd, encoding: "utf8", ...opts }).trim();

function writeOutputs(file, values) {
  if (!file) return;
  const lines = Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${String(v)}`);
  if (lines.length) appendFileSync(file, lines.join("\n") + "\n");
}

function packTarGz(sourceDir, archivePath) {
  mkdirSync(dirname(archivePath), { recursive: true });
  execFileSync("tar", ["-czf", archivePath, "-C", sourceDir, "."], { stdio: "inherit" });
}

export function buildCiPlugins(opts) {
  const branch = opts.branch ?? "agent-plugins";
  mkdirSync(opts.outDir, { recursive: true });
  mkdirSync(opts.archivesDir, { recursive: true });
  const r = writePlugins(opts.root, { outputDir: opts.outDir, origin: opts.origin, repository: opts.repository, previousDir: opts.previousDir, version: opts.version });
  if (!r.enabled) return { ...r, archives: [], claudeUrl: "", codexUrl: "" };

  const repoSlug = r.repositorySlug ?? opts.repository ?? "";
  const urlFor = (enabled, sub) => enabled && repoSlug ? `https://github.com/${repoSlug}/tree/${branch}/plugins/${sub}/${r.slug}` : "";
  const claudeUrl = urlFor(r.claudeEnabled, "claude-code"), codexUrl = urlFor(r.codexEnabled, "codex");
  const archives = [];
  const packHost = (enabled, sub, suffix, mp, url, skills) => {
    if (!enabled) return null;
    const archiveName = `${r.slug}-${suffix}-plugin-v${r.version}.tar.gz`, archivePath = join(opts.archivesDir, archiveName);
    packTarGz(join(opts.outDir, "plugins", sub, r.slug), archivePath);
    archives.push(archivePath);
    return { path: `plugins/${sub}/${r.slug}`, marketplacePath: mp, url: url || undefined, archive: archiveName, skills };
  };

  const manifest = {
    slug: r.slug, displayName: r.displayName, version: r.version, changed: r.changed, branch, marketplaceName: r.marketplaceName,
    mcpUrl: r.mcpUrl, homepage: r.homepage, repository: r.repository, repositorySlug: repoSlug || undefined, description: r.description,
    author: r.author, license: r.license, category: r.category, claudeCategory: r.claudeCategory, authentication: r.authentication,
    claude: packHost(r.claudeEnabled, "claude-code", "claude", ".claude-plugin/marketplace.json", claudeUrl, r.skills.claude),
    codex: packHost(r.codexEnabled, "codex", "codex", ".agents/plugins/marketplace.json", codexUrl, r.skills.codex),
  };
  writeFileSync(join(opts.archivesDir, "submission-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { ...r, archives, claudeUrl, codexUrl, manifest };
}

export function publishPluginsBranch(opts) {
  const branch = opts.branch ?? "agent-plugins", remote = opts.remote ?? "origin";
  const work = mkdtempSync(join(tmpdir(), "disposabl-plugins-branch-"));
  try {
    const remoteUrl = git(opts.repoDir, ["config", "--get", `remote.${remote}.url`]);
    let hasRemoteBranch = false;
    try { hasRemoteBranch = git(opts.repoDir, ["ls-remote", "--heads", remote, branch]).length > 0; } catch {}
    git(work, ["init", "--quiet", `--initial-branch=${branch}`]);
    git(work, ["remote", "add", "origin", remoteUrl]);
    git(work, ["config", "user.name", "github-actions[bot]"]);
    git(work, ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
    if (hasRemoteBranch) {
      git(work, ["fetch", "--depth=1", "origin", branch]);
      git(work, ["checkout", "-B", branch, "FETCH_HEAD"]);
      for (const e of readdirSync(work)) if (e !== ".git") rmSync(join(work, e), { recursive: true, force: true });
    }
    cpSync(opts.distDir, work, { recursive: true });
    git(work, ["add", "-A"]);
    if (!git(work, ["status", "--porcelain"])) return { pushed: false, commitSha: hasRemoteBranch ? git(work, ["rev-parse", "HEAD"]) : "" };
    git(work, ["commit", "-m", `chore(plugins): publish v${opts.version}${opts.sourceSha ? ` (from ${opts.sourceSha.slice(0, 7)})` : ""}`]);
    const commitSha = git(work, ["rev-parse", "HEAD"]);
    git(work, ["push", "origin", `HEAD:refs/heads/${branch}`]);
    return { pushed: true, commitSha };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function formatSummary(b, branch) {
  const repoRef = b.repositorySlug ?? "<owner>/<repo>";
  const lines = [`### Agent Plugins (v${b.version})`, "", `- **MCP endpoint**: \`${b.mcpUrl}\``, `- **Branch**: \`${branch}\`${b.changed ? " (updated)" : " (unchanged)"}`, ""];
  if (b.claudeEnabled) lines.push("#### Claude Code", "```sh", `claude plugin marketplace add https://github.com/${repoRef}.git#${branch}`, `claude plugin install ${b.slug}@${b.marketplaceName}`, "```", "");
  if (b.codexEnabled) lines.push("#### Codex", "```sh", `codex plugin marketplace add ${repoRef} --ref ${branch}`, `codex plugin add ${b.slug}@${b.marketplaceName}`, "```", "");
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...rest] = process.argv.slice(2), flag = (f) => { const i = rest.indexOf(f); return i >= 0 ? rest[i + 1] : undefined; };
  const temp = process.env.RUNNER_TEMP ?? tmpdir(), ws = process.env.GITHUB_WORKSPACE ?? process.cwd();
  if (cmd === "build") {
    const branch = flag("--branch") || "agent-plugins";
    const b = buildCiPlugins({
      root: resolve(flag("--root") ?? ws), outDir: resolve(flag("--out") ?? join(temp, "plugins-dist")),
      archivesDir: resolve(flag("--archives") ?? join(temp, "plugin-archives")), origin: flag("--origin") || undefined,
      repository: flag("--repository") || process.env.GITHUB_REPOSITORY || undefined,
      previousDir: flag("--previous") ? resolve(flag("--previous")) : undefined, version: flag("--version") || undefined, branch,
    });
    writeOutputs(process.env.GITHUB_OUTPUT ?? "", {
      enabled: b.enabled, changed: b.changed, version: b.version ?? "", slug: b.slug ?? "", marketplace: b.marketplaceName ?? "",
      mcp_url: b.mcpUrl ?? "", claude_enabled: b.claudeEnabled, codex_enabled: b.codexEnabled, claude_url: b.claudeUrl, codex_url: b.codexUrl,
    });
    if (b.enabled && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatSummary(b, branch));
    console.log(b.enabled ? `Built plugins v${b.version} (changed=${b.changed}) for ${b.slug} -> ${b.mcpUrl}` : "No plugins enabled.");
  } else if (cmd === "publish") {
    const version = flag("--version"), branch = flag("--branch") ?? "agent-plugins";
    if (!version) throw new Error("--version is required for publish.");
    const res = publishPluginsBranch({ repoDir: resolve(flag("--repo") ?? ws), distDir: resolve(flag("--dist") ?? join(temp, "plugins-dist")), branch, version, sourceSha: flag("--sha") ?? process.env.GITHUB_SHA });
    writeOutputs(process.env.GITHUB_OUTPUT ?? "", { pushed: res.pushed, commit_sha: res.commitSha });
    console.log(res.pushed ? `Published plugins v${version} to branch ${branch} (${res.commitSha})` : `Branch ${branch} is already up to date (${res.commitSha})`);
  } else {
    throw new Error("Usage: bun .github/ci/plugins.mjs <build|publish> [options]");
  }
}
