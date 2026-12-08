import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readProjectConfig } from "./platform-config.mjs";

const CLAUDE_MARKETPLACE_SCHEMA = "https://anthropic.com/claude-code/marketplace.schema.json";
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CODEX_TO_CLAUDE_CATEGORY = {
  "Business & Operations": "operations", Communication: "communication", Creativity: "design",
  "Data & Analytics": "data", "Developer Tools": "development", "Education & Research": "learning",
  Finance: "finance", Productivity: "productivity", "Scientific Research": "learning", Security: "security",
};

export function compareSemver(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

function bumpPatch(v) {
  if (!SEMVER_RE.test(v)) throw new Error(`Invalid semantic version: ${v}`);
  const [maj, min, pat] = v.split(".").map(Number);
  return `${maj}.${min}.${pat + 1}`;
}

function validateOrigin(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A plugin origin URL is required.");
  let u;
  try { u = new URL(value.trim()); } catch { throw new Error(`Invalid plugin origin URL: ${value}`); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/" || (u.protocol !== "https:" && !(local && u.protocol === "http:"))) {
    throw new Error("Plugin origin must be an HTTPS origin (or HTTP localhost for local development).");
  }
  return u.origin;
}

function normalizeGitHubRepository(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const m = /^(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(raw.trim());
  return m ? { slug: m[1], url: `https://github.com/${m[1]}` } : undefined;
}

function detectGitRepository(root) {
  try {
    return normalizeGitHubRepository(execFileSync("git", ["config", "--get", "remote.origin.url"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch { return undefined; }
}

const slugify = v => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
const readJsonIfExists = p => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined);
const nonEmpty = v => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function parseSkillFrontmatter(md, label) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(md);
  if (!match) throw new Error(`Skill ${label} is missing YAML frontmatter (--- ... ---).`);
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    fields[kv[1]] = val.trim();
  }
  if (!fields.name) throw new Error(`Skill ${label} frontmatter must include a non-empty "name".`);
  if (!fields.description) throw new Error(`Skill ${label} frontmatter must include a non-empty "description".`);
  return { name: fields.name, description: fields.description };
}

function walkRegularFiles(dir, prefix, out) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === ".DS_Store" || e.name === ".gitkeep") continue;
    const full = join(dir, e.name), stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`Plugin resources cannot be symlinks: ${posix.join(prefix, e.name)}`);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (stat.isDirectory()) walkRegularFiles(full, rel, out);
    else if (stat.isFile()) out.set(rel, readFileSync(full));
  }
}

function collectSkills(root, host) {
  const byDir = new Map(), seen = new Set();
  for (const relRoot of ["packages/skills", "packages/plugins/skills", host === "claude-plugin" ? ".claude/skills" : ".agents/skills"]) {
    const absRoot = join(root, relRoot);
    if (!existsSync(absRoot)) continue;
    const real = realpathSync(absRoot);
    if (seen.has(real)) continue;
    seen.add(real);
    for (const e of readdirSync(absRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".")) continue;
      const skillAbs = join(absRoot, e.name), stat = lstatSync(skillAbs);
      if (stat.isSymbolicLink()) throw new Error(`Skill directory cannot be a symlink: ${relRoot}/${e.name}`);
      if (!stat.isDirectory()) continue;
      const skillMd = join(skillAbs, "SKILL.md");
      if (!existsSync(skillMd)) continue;
      if (lstatSync(skillMd).isSymbolicLink()) throw new Error(`Skill file cannot be a symlink: ${relRoot}/${e.name}/SKILL.md`);
      const fm = parseSkillFrontmatter(readFileSync(skillMd, "utf8"), `${relRoot}/${e.name}/SKILL.md`);
      const files = new Map();
      walkRegularFiles(skillAbs, "", files);
      byDir.set(e.name, { files, ...fm });
    }
  }
  const files = new Map(), skills = [];
  for (const dir of [...byDir.keys()].sort()) {
    const s = byDir.get(dir);
    skills.push({ dir, name: s.name, description: s.description });
    for (const [p, b] of s.files) files.set(`${dir}/${p}`, b);
  }
  return { files, skills };
}

export function resolvePluginOrigin(cfg, opts = {}) {
  for (const c of [opts.origin, cfg.apiOrigin, cfg.appSlug === "disposabl" ? cfg.serviceOrigin : undefined, process.env.PLUGIN_ORIGIN, process.env.PUBLIC_SITE_URL, process.env.CONVEX_SITE_URL]) {
    if (typeof c === "string" && c.trim()) return validateOrigin(c);
  }
}

function readPreviousVersion(prevDir, slug) {
  if (!prevDir || !existsSync(prevDir)) return undefined;
  for (const rel of [`plugins/claude-code/${slug}/.claude-plugin/plugin.json`, `plugins/codex/${slug}/.codex-plugin/plugin.json`]) {
    const v = readJsonIfExists(join(prevDir, rel))?.version;
    if (typeof v === "string" && SEMVER_RE.test(v)) return v;
  }
}

const stripVersions = v => Array.isArray(v) ? v.map(stripVersions) : v && typeof v === "object"
  ? Object.fromEntries(Object.keys(v).sort().filter(k => k !== "version").map(k => [k, stripVersions(v[k])])) : v;

function computePluginFingerprint(files) {
  const hash = createHash("sha256");
  for (const p of [...files.keys()].sort()) {
    const buf = files.get(p);
    hash.update(p).update("\0");
    if (p.endsWith(".json")) {
      try { hash.update(JSON.stringify(stripVersions(JSON.parse(buf.toString("utf8"))))); } catch { hash.update(buf); }
    } else hash.update(buf);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function readManagedPluginFiles(dir) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  for (const f of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) {
    const abs = join(dir, f);
    if (existsSync(abs) && lstatSync(abs).isFile()) out.set(f, readFileSync(abs));
  }
  for (const sub of ["plugins/claude-code", "plugins/codex"]) {
    const abs = join(dir, sub);
    if (existsSync(abs) && lstatSync(abs).isDirectory()) walkRegularFiles(abs, sub, out);
  }
  return out;
}

function buildPluginReadme({ host, slug, displayName, description, marketplaceName, mcpUrl, homepage, repository, repositorySlug, skills }) {
  const isClaude = host === "claude-plugin", repoRef = repositorySlug ?? "<owner>/<repo>";
  const install = isClaude
    ? [`claude plugin marketplace add https://github.com/${repoRef}.git#agent-plugins`, `claude plugin install ${slug}@${marketplaceName}`]
    : [`codex plugin marketplace add ${repoRef} --ref agent-plugins`, `codex plugin add ${slug}@${marketplaceName}`];
  const update = isClaude
    ? [`claude plugin marketplace update ${marketplaceName}`, `claude plugin update ${slug}@${marketplaceName}`]
    : [`codex plugin marketplace upgrade ${marketplaceName}`, `codex plugin add ${slug}@${marketplaceName}`];
  return [
    `# ${displayName} (${isClaude ? "Claude Code" : "Codex"} Plugin)`, "", description, "",
    `- **MCP Server**: \`${mcpUrl}\``, `- **Homepage**: ${homepage}`, ...(repository ? [`- **Repository**: ${repository}`] : []), "",
    "## Skills", "", skills.length ? skills.map(s => `- \`${s.name}\`: ${s.description}`).join("\n") : "- Connects directly to the MCP server.", "",
    "## Install", "", "```sh", ...install, "```", "", "## Update", "", "```sh", ...update, "```", "",
  ].join("\n");
}

export function buildPlugins(root, options = {}) {
  const cfgPath = join(root, "disposabl.json");
  if (!existsSync(cfgPath)) throw new Error(`Missing disposabl.json at ${cfgPath}`);
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  const { selected, enabled: features } = readProjectConfig(cfg);
  const claudeEnabled = selected.has("claude-plugin"), codexEnabled = selected.has("codex-plugin");
  if (!claudeEnabled && !codexEnabled) {
    return { enabled: false, claudeEnabled: false, codexEnabled: false, changed: false, version: undefined, slug: undefined, marketplaceName: undefined, mcpUrl: undefined, files: new Map(), skills: { claude: [], codex: [] } };
  }
  const origin = resolvePluginOrigin(cfg, options);
  if (!origin) throw new Error("Could not determine plugin MCP origin. Pass --origin <https-url> or set apiOrigin in disposabl.json.");
  const mcpUrl = new URL("/mcp", origin).href;
  const appJson = readJsonIfExists(join(root, "apps/apps/app.json")) ?? {};
  const ov = readJsonIfExists(join(root, "packages/plugins/plugin.json")) ?? {};

  const rawSlug = nonEmpty(ov.name) || nonEmpty(cfg.appSlug) || (nonEmpty(appJson.name) && slugify(appJson.name)) || slugify(basename(resolve(root)));
  const slug = rawSlug.toLowerCase();
  if (!slug || slug.length > 63 || !SLUG_RE.test(slug)) throw new Error(`Invalid plugin slug: ${rawSlug}`);
  const displayName = nonEmpty(ov.displayName) || nonEmpty(appJson.name) || slug;
  const baseVersion = nonEmpty(ov.version) || nonEmpty(appJson.version) || "0.1.0";
  if (!SEMVER_RE.test(baseVersion)) throw new Error(`Plugin base version must be semantic (X.Y.Z): ${baseVersion}`);

  const repoInfo = normalizeGitHubRepository(options.repository) ?? normalizeGitHubRepository(ov.repository) ?? detectGitRepository(root);
  const homepage = nonEmpty(ov.homepage) || origin;
  const description = nonEmpty(ov.description) || `Connect to ${displayName} via MCP and bundled skills.`;
  const author = { name: nonEmpty(ov.author?.name) || displayName, ...(nonEmpty(ov.author?.email) ? { email: nonEmpty(ov.author.email) } : {}), url: nonEmpty(ov.author?.url) || homepage };
  const license = nonEmpty(ov.license) || "MIT";
  const keywords = Array.isArray(ov.keywords) ? ov.keywords.filter(nonEmpty) : [slug, "mcp", "disposabl"];
  const category = typeof ov.category === "string" && ov.category in CODEX_TO_CLAUDE_CATEGORY ? ov.category : "Developer Tools";
  const claudeCategory = nonEmpty(ov.claudeCategory) || CODEX_TO_CLAUDE_CATEGORY[category] || "development";
  const capabilities = Array.isArray(ov.capabilities) ? ov.capabilities.filter(nonEmpty) : ["Interactive", "Read", "Write"];
  const defaultPrompt = Array.isArray(ov.defaultPrompt) ? ov.defaultPrompt.filter(nonEmpty) : nonEmpty(ov.defaultPrompt) ? [ov.defaultPrompt.trim()] : [`Use ${displayName} to inspect and manage your app`];
  const marketplaceName = typeof ov.marketplaceName === "string" && SLUG_RE.test(ov.marketplaceName) ? ov.marketplaceName : slug;
  const hex = v => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : undefined);
  const brandColor = hex(ov.brandColor), brandColorDark = hex(ov.brandColorDark);

  const claudeSkills = claudeEnabled ? collectSkills(root, "claude-plugin") : { files: new Map(), skills: [] };
  const codexSkills = codexEnabled ? collectSkills(root, "codex-plugin") : { files: new Map(), skills: [] };

  let iconBuffer, iconFilename;
  for (const c of [nonEmpty(ov.icon) && join(root, ov.icon), nonEmpty(appJson?.icons?.[0]?.src) && join(root, "apps/apps", appJson.icons[0].src), join(root, "apps/apps/assets/icon.png")]) {
    if (c && existsSync(c) && lstatSync(c).isFile()) { iconBuffer = readFileSync(c); iconFilename = `icon${extname(c).toLowerCase() || ".png"}`; break; }
  }

  const render = version => {
    const files = new Map();
    const putJson = (p, v) => files.set(p, Buffer.from(JSON.stringify(v, null, 2) + "\n"));
    const mcpConfig = { mcpServers: { [slug]: { type: "http", url: mcpUrl } } };
    const sharedMeta = { name: slug, version, description, author, homepage, ...(repoInfo ? { repository: repoInfo.url } : {}), license, keywords };
    const readmeBase = { slug, displayName, description, marketplaceName, mcpUrl, homepage, repository: repoInfo?.url, repositorySlug: repoInfo?.slug };

    if (claudeEnabled) {
      const rootDir = `plugins/claude-code/${slug}`;
      putJson(`${rootDir}/.claude-plugin/plugin.json`, sharedMeta);
      putJson(`${rootDir}/.mcp.json`, mcpConfig);
      for (const [p, b] of claudeSkills.files) files.set(`${rootDir}/skills/${p}`, b);
      files.set(`${rootDir}/README.md`, Buffer.from(buildPluginReadme({ ...readmeBase, host: "claude-plugin", skills: claudeSkills.skills })));
      putJson(".claude-plugin/marketplace.json", {
        $schema: CLAUDE_MARKETPLACE_SCHEMA, name: marketplaceName,
        owner: { name: author.name, ...(author.email ? { email: author.email } : {}) },
        metadata: { description, version },
        plugins: [{ ...sharedMeta, source: `./${rootDir}`, category: claudeCategory }],
      });
    }
    if (codexEnabled) {
      const rootDir = `plugins/codex/${slug}`;
      putJson(`${rootDir}/.codex-plugin/plugin.json`, {
        ...sharedMeta, ...(codexSkills.skills.length ? { skills: "./skills/" } : {}), mcpServers: "./.mcp.json",
        interface: {
          displayName, shortDescription: nonEmpty(ov.shortDescription) || description.slice(0, 100), longDescription: nonEmpty(ov.longDescription) || description,
          developerName: author.name, category, capabilities, websiteURL: homepage, defaultPrompt, screenshots: [],
          ...(nonEmpty(ov.privacyPolicyURL) ? { privacyPolicyURL: ov.privacyPolicyURL } : {}),
          ...(nonEmpty(ov.termsOfServiceURL) ? { termsOfServiceURL: ov.termsOfServiceURL } : {}),
          ...(nonEmpty(ov.supportURL) ? { supportURL: ov.supportURL } : {}),
          ...(iconFilename ? { composerIcon: `./assets/${iconFilename}`, logo: `./assets/${iconFilename}` } : {}),
          ...(brandColor ? { brandColor } : {}), ...(brandColorDark ? { brandColorDark } : {}),
        },
      });
      putJson(`${rootDir}/.mcp.json`, mcpConfig);
      if (iconBuffer && iconFilename) files.set(`${rootDir}/assets/${iconFilename}`, iconBuffer);
      for (const [p, b] of codexSkills.files) files.set(`${rootDir}/skills/${p}`, b);
      files.set(`${rootDir}/README.md`, Buffer.from(buildPluginReadme({ ...readmeBase, host: "codex-plugin", skills: codexSkills.skills })));
      putJson(".agents/plugins/marketplace.json", {
        name: marketplaceName, interface: { displayName },
        plugins: [{ name: slug, source: { source: "local", path: `./${rootDir}` }, policy: { installation: "AVAILABLE", authentication: features.has("authentication") ? "ON_INSTALL" : "ON_USE" }, category }],
      });
    }
    return files;
  };

  let version = baseVersion, changed = true;
  if (options.version) {
    if (!SEMVER_RE.test(options.version)) throw new Error(`Invalid explicit plugin version: ${options.version}`);
    version = options.version;
  } else if (options.previousDir) {
    const prevVer = readPreviousVersion(options.previousDir, slug), prevFiles = readManagedPluginFiles(options.previousDir);
    if (prevVer && prevFiles.size > 0) {
      if (computePluginFingerprint(render("0.0.0")) === computePluginFingerprint(prevFiles) && compareSemver(baseVersion, prevVer) <= 0) {
        version = prevVer; changed = false;
      } else version = compareSemver(baseVersion, prevVer) > 0 ? baseVersion : bumpPatch(prevVer);
    }
  }
  return {
    enabled: true, claudeEnabled, codexEnabled, changed, version, slug, displayName, description, author, homepage,
    repository: repoInfo?.url, repositorySlug: repoInfo?.slug, license, keywords, category, claudeCategory,
    authentication: features.has("authentication"), marketplaceName, mcpUrl, files: render(version),
    skills: { claude: claudeSkills.skills, codex: codexSkills.skills },
  };
}

function removeEmptyDirs(dir, stopAt) {
  if (!existsSync(dir) || resolve(dir) === resolve(stopAt)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) removeEmptyDirs(join(dir, e.name), stopAt);
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
}

export function writePlugins(root, options = {}) {
  const outputDir = resolve(options.outputDir ?? root), built = buildPlugins(root, options);
  const existing = readManagedPluginFiles(outputDir);
  const stale = [...existing.keys()].filter(p => !built.files.has(p));
  const modified = [...built.files].filter(([p, d]) => !existing.get(p)?.equals(d));
  if (options.check) {
    if (stale.length || modified.length) throw new Error(`Generated plugin files are out of date (${modified.length} changed, ${stale.length} stale).`);
    return { ...built, written: 0, removed: 0 };
  }
  for (const p of stale) rmSync(join(outputDir, p), { force: true });
  for (const d of ["plugins/claude-code", "plugins/codex", "plugins", ".claude-plugin", ".agents/plugins"]) removeEmptyDirs(join(outputDir, d), outputDir);
  for (const [p, d] of modified) {
    const target = join(outputDir, p);
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, d);
    renameSync(tmp, target);
  }
  return { ...built, written: modified.length, removed: stale.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  let root = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), outputDir, origin, version, repository, previousDir, check = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--root") root = resolve(args[++i]);
    else if (a === "--out") outputDir = resolve(args[++i]);
    else if (a === "--origin") origin = args[++i];
    else if (a === "--version") version = args[++i];
    else if (a === "--repository") repository = args[++i];
    else if (a === "--previous") previousDir = resolve(args[++i]);
    else if (a === "--check") check = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  const r = writePlugins(root, { outputDir, origin, version, repository, previousDir, check });
  console.log(r.enabled ? `${check ? "Verified" : "Generated"} plugins (${[r.claudeEnabled && "claude-plugin", r.codexEnabled && "codex-plugin"].filter(Boolean).join(", ")}) v${r.version} -> ${r.mcpUrl}` : "No plugin platforms enabled in disposabl.json.");
}
