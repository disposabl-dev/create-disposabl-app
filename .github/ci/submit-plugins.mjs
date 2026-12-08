import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { buildCiPlugins } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "plugins.mjs")).href);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();

function upsertMarketplace(text, label, entry) {
  const doc = JSON.parse(text);
  if (!Array.isArray(doc.plugins)) throw new Error(`Target ${label} marketplace.json does not contain a plugins array.`);
  const idx = doc.plugins.findIndex(item => item?.name === entry.name);
  if (idx >= 0) doc.plugins[idx] = entry; else doc.plugins.push(entry);
  return JSON.stringify(doc, null, 2) + "\n";
}

export function upsertCodexMarketplace(marketplaceJsonText, { name, category, authentication }) {
  return upsertMarketplace(marketplaceJsonText, "Codex", {
    name, source: { source: "local", path: `./plugins/${name}` },
    policy: { installation: "AVAILABLE", authentication: authentication ? "ON_INSTALL" : "ON_USE" }, category,
  });
}

export function upsertClaudeMarketplace(marketplaceJsonText, e) {
  return upsertMarketplace(marketplaceJsonText, "Claude", {
    name: e.name, description: e.description,
    author: { name: e.author.name, ...(e.author.email ? { email: e.author.email } : {}) },
    category: e.category,
    source: { source: "git-subdir", url: e.repositoryUrl.endsWith(".git") ? e.repositoryUrl : `${e.repositoryUrl}.git`, path: e.pluginPath, ref: e.ref, ...(e.sha ? { sha: e.sha } : {}) },
    ...(e.homepage ? { homepage: e.homepage } : {}),
  });
}

function submitMarketplacePr({ repo, built, dryRun, token, tmpPrefix, patchPath, addArgs, prepareWork, prBody, tokenErr, warnPrefix, extraKey, extraVal }) {
  const env = token ? { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } : process.env;
  const work = mkdtempSync(join(tmpdir(), tmpPrefix));
  let prUrl;
  try {
    const cloneUrl = token ? `https://x-access-token:${token}@github.com/${repo}.git` : `https://github.com/${repo}.git`;
    run("git", ["clone", "--depth=1", cloneUrl, work], { env, stdio: ["ignore", "pipe", "pipe"] });
    const prBranch = `submit-plugin/${built.slug}`;
    run("git", ["checkout", "-B", prBranch], { cwd: work, env });
    prepareWork(work);
    run("git", ["add", ...addArgs], { cwd: work, env });
    const diff = run("git", ["diff", "--cached"], { cwd: work, env });
    writeFileSync(patchPath, diff ? diff + "\n" : "");
    if (!dryRun) {
      if (!token) throw new Error(tokenErr);
      if (!diff) return { skipped: false, unchanged: true, patchPath, [extraKey]: extraVal };
      run("git", ["config", "user.name", "github-actions[bot]"], { cwd: work, env });
      run("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], { cwd: work, env });
      run("git", ["commit", "-m", `feat(plugins): add ${built.slug} plugin v${built.version}`], { cwd: work, env });
      const actor = run("gh", ["api", "user", "--jq", ".login"], { env });
      const [owner, repoName] = repo.split("/");
      if (actor.toLowerCase() !== owner.toLowerCase()) run("gh", ["repo", "fork", repo, "--clone=false"], { env, stdio: "inherit" });
      run("git", ["remote", "set-url", "origin", `https://x-access-token:${token}@github.com/${actor}/${repoName}.git`], { cwd: work, env });
      run("git", ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${prBranch}`], { cwd: work, env });
      prUrl = run("gh", ["pr", "list", "--repo", repo, "--head", `${actor}:${prBranch}`, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"], { env }) ||
        run("gh", ["pr", "create", "--repo", repo, "--head", `${actor}:${prBranch}`, "--title", `Add ${built.displayName} plugin (${built.slug} v${built.version})`, "--body", prBody], { env });
    }
    return { skipped: false, dryRun, prUrl, patchPath, [extraKey]: extraVal };
  } catch (error) {
    if (!dryRun) throw error;
    return { skipped: false, dryRun: true, warning: `${warnPrefix} ${repo}: ${error.message}`, [extraKey]: extraVal };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function submitCodexPlugin({ built, distDir, outDir, upstreamRepo, dryRun, token }) {
  if (!built.codexEnabled || !built.slug) return { skipped: true, reason: "codex-plugin is not enabled in disposabl.json." };
  const pluginSrc = join(distDir, "plugins/codex", built.slug), submissionDir = join(outDir, "codex");
  mkdirSync(submissionDir, { recursive: true });
  cpSync(pluginSrc, join(submissionDir, built.slug), { recursive: true });
  const metadata = {
    target: "codex", upstreamRepository: upstreamRepo, pluginName: built.slug, version: built.version, mcpUrl: built.mcpUrl,
    category: built.category, authentication: built.authentication ? "ON_INSTALL" : "ON_USE",
    pluginPathInUpstream: `plugins/${built.slug}`, marketplacePathInUpstream: ".agents/plugins/marketplace.json",
  };
  writeFileSync(join(submissionDir, "codex-submission.json"), JSON.stringify(metadata, null, 2) + "\n");
  const prBody = [
    `Submits the **${built.displayName}** (\`${built.slug}\`) Codex plugin v${built.version}.`, "",
    `- **MCP Server**: \`${built.mcpUrl}\``, `- **Homepage**: ${built.homepage}`,
    ...(built.repository ? [`- **Source Repository**: ${built.repository}`] : []),
    `- **Skills**: ${built.skills.codex.map(s => `\`${s.name}\``).join(", ") || "None"}`,
  ].join("\n");
  return submitMarketplacePr({
    repo: upstreamRepo, built, dryRun, token, tmpPrefix: "disposabl-codex-submit-", patchPath: join(submissionDir, "codex-submission.patch"),
    addArgs: ["-A"], prBody, tokenErr: "SUBMISSION_GITHUB_TOKEN is required to open a Codex submission PR (dry_run=false).",
    warnPrefix: "Prepared local Codex bundle; could not diff against", extraKey: "metadata", extraVal: metadata,
    prepareWork: (work) => {
      const targetDir = join(work, "plugins", built.slug), mp = join(work, ".agents/plugins/marketplace.json");
      rmSync(targetDir, { recursive: true, force: true }); mkdirSync(dirname(targetDir), { recursive: true }); cpSync(pluginSrc, targetDir, { recursive: true });
      writeFileSync(mp, upsertCodexMarketplace(readFileSync(mp, "utf8"), { name: built.slug, category: built.category, authentication: built.authentication }));
    },
  });
}

export function submitClaudePlugin({ built, distDir, outDir, branch, pluginsSha, claudeRepo, dryRun, token }) {
  if (!built.claudeEnabled || !built.slug) return { skipped: true, reason: "claude-plugin is not enabled in disposabl.json." };
  const submissionDir = join(outDir, "claude-code");
  mkdirSync(submissionDir, { recursive: true });
  cpSync(join(distDir, "plugins/claude-code", built.slug), join(submissionDir, built.slug), { recursive: true });
  const submissionPayload = {
    portal: "https://claude.ai/directory/manage", name: built.slug, displayName: built.displayName, version: built.version,
    description: built.description, author: built.author, homepage: built.homepage, repository: built.repository,
    license: built.license, category: built.claudeCategory, mcpUrl: built.mcpUrl, skills: built.skills.claude,
    gitSource: built.repository ? { source: "git-subdir", url: `${built.repository}.git`, path: `plugins/claude-code/${built.slug}`, ref: branch, ...(pluginsSha ? { sha: pluginsSha } : {}) } : undefined,
  };
  writeFileSync(join(submissionDir, "claude-directory-submission.json"), JSON.stringify(submissionPayload, null, 2) + "\n");
  if (!claudeRepo || !built.repository) return { skipped: false, dryRun, prUrl: undefined, patchPath: undefined, submissionPayload };
  return submitMarketplacePr({
    repo: claudeRepo, built, dryRun, token, tmpPrefix: "disposabl-claude-submit-", patchPath: join(submissionDir, "claude-submission.patch"),
    addArgs: [".claude-plugin/marketplace.json"], tokenErr: "SUBMISSION_GITHUB_TOKEN is required to open a Claude marketplace PR (dry_run=false).",
    warnPrefix: "Prepared Claude directory bundle; could not diff against", extraKey: "submissionPayload", extraVal: submissionPayload,
    prBody: `Submits **${built.displayName}** (\`${built.slug}\` v${built.version}) pointing to \`${built.repository}\` (\`${branch}\` branch, \`plugins/claude-code/${built.slug}\`).`,
    prepareWork: (work) => {
      const mp = join(work, ".claude-plugin/marketplace.json");
      writeFileSync(mp, upsertClaudeMarketplace(readFileSync(mp, "utf8"), {
        name: built.slug, description: built.description, author: built.author, category: built.claudeCategory,
        repositoryUrl: built.repository, pluginPath: `plugins/claude-code/${built.slug}`, ref: branch, sha: pluginsSha, homepage: built.homepage,
      }));
    },
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2), flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const temp = process.env.RUNNER_TEMP ?? tmpdir();
  const root = resolve(flag("--root") ?? process.env.GITHUB_WORKSPACE ?? process.cwd());
  const outDir = resolve(flag("--out") ?? join(temp, "plugin-submissions"));
  const distDir = resolve(flag("--dist") ?? join(temp, "plugins-dist"));
  const archivesDir = resolve(flag("--archives") ?? join(temp, "plugin-archives"));
  const target = flag("--target") ?? "all", codexRepo = flag("--codex-repo") ?? "openai/plugins", claudeRepo = flag("--claude-repo") || undefined;
  const branch = flag("--branch") ?? "agent-plugins", pluginsSha = flag("--plugins-sha") || undefined, origin = flag("--origin") || undefined;
  const repository = flag("--repository") || process.env.GITHUB_REPOSITORY || undefined;
  const previousDir = flag("--previous") ? resolve(flag("--previous")) : undefined;
  const dryRun = (flag("--dry-run") ?? "true") !== "false", token = process.env.SUBMISSION_GITHUB_TOKEN || undefined;

  const built = buildCiPlugins({ root, outDir: distDir, archivesDir, origin, repository, previousDir, branch });
  if (!built.enabled) { console.log("No plugin platforms enabled in disposabl.json."); process.exit(0); }

  const summary = [`## Plugin Submission Summary (${built.slug} v${built.version})`, ""];
  if (target === "all" || target === "codex") {
    const c = submitCodexPlugin({ built, distDir, outDir, upstreamRepo: codexRepo, dryRun, token });
    summary.push("### Codex (`openai/plugins`)", c.skipped ? `- Skipped: ${c.reason}` : c.prUrl ? `- Opened/updated PR: ${c.prUrl}`
      : `- Dry run complete (${c.warning ?? `patch generated for ${codexRepo}`}). Re-run with \`dry_run=false\` and \`SUBMISSION_GITHUB_TOKEN\` to open a PR automatically.`, "");
  }
  if (target === "all" || target === "claude") {
    const c = submitClaudePlugin({ built, distDir, outDir, branch, pluginsSha, claudeRepo, dryRun, token });
    summary.push("### Claude Code (`claude.ai/directory/manage`)");
    if (c.skipped) summary.push(`- Skipped: ${c.reason}`);
    else {
      summary.push("- Submit official Claude directory listing at: https://claude.ai/directory/manage",
        `- Bundle & metadata written to \`claude-code/claude-directory-submission.json\` (\`plugins/claude-code/${built.slug}\` on branch \`${branch}\`).`);
      if (c.prUrl) summary.push(`- Marketplace PR: ${c.prUrl}`);
      else if (c.warning) summary.push(`- Note: ${c.warning}`);
    }
    summary.push("");
  }
  const text = summary.join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
  console.log(text);
}
