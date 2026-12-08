#!/usr/bin/env bun
// Automatic npm Trusted Publishing helper for Disposabl CLI & TypeScript SDK packages (OIDC, zero NPM_TOKEN).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PLACEHOLDER_SDK_NAMES = new Set(["@disposabl/exact-sdk"]);
const parseVer = (v) => String(v || "0.0.0").replace(/^v/, "").split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
function run(bin, args, options = {}) {
  const res = spawnSync(bin, args, { encoding: "utf8", ...options });
  if (res.status !== 0) throw new Error(`${bin} ${args.join(" ")} failed (exit ${res.status}): ${(res.stderr || res.stdout || "").trim().slice(-1500)}`);
  return (res.stdout || "").trim();
}

export function compareSemver(a, b) {
  const [a1, a2, a3] = parseVer(a), [b1, b2, b3] = parseVer(b);
  return (a1 - b1) || (a2 - b2) || (a3 - b3);
}

export function resolveNextVersion(manifestVersion, publishedVersion) {
  if (!publishedVersion) return manifestVersion || "0.1.0";
  if (compareSemver(manifestVersion, publishedVersion) > 0) return manifestVersion;
  const [maj = 0, min = 0, pat = 0] = parseVer(publishedVersion);
  return `${maj}.${min}.${pat + 1}`;
}

export function normalizePackageJsonForHash(rawJson) {
  const { version: _v, gitHead: _g, _id, _nodeVersion, _npmVersion, ...rest } = JSON.parse(rawJson);
  const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === "object") ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
  return JSON.stringify(sortKeys(rest));
}

export function hashTarballContents(tarballPath) {
  const stage = mkdtempSync(join(tmpdir(), "disposabl-npm-hash-"));
  try {
    run("tar", ["-xzf", resolve(tarballPath), "-C", stage]);
    const root = existsSync(join(stage, "package")) ? join(stage, "package") : stage, files = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full); else if (e.isFile()) files.push(full);
      }
    };
    walk(root);
    const hash = createHash("sha256");
    for (const file of files) {
      const rel = relative(root, file).replaceAll("\\", "/");
      hash.update(`FILE:${rel}\0`).update(rel === "package.json" ? normalizePackageJsonForHash(readFileSync(file, "utf8")) : readFileSync(file)).update("\0");
    }
    return hash.digest("hex");
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export const isTrustedPublisherAuthError = (output) =>
  /\b(E401|E403|ENEEDAUTH|ENOTFOUND|Access token expired|Two-factor authentication|You must be logged in|Unable to authenticate|need auth|404 Not Found - PUT)\b/i.test(String(output || ""));

export function resolveSdkOrigin(repoRoot, explicitOrigin) {
  if (explicitOrigin) return explicitOrigin.replace(/\/+$/, "");
  if (process.env.DISPOSABL_API_ORIGIN) return process.env.DISPOSABL_API_ORIGIN.replace(/\/+$/, "");
  const cfgPath = join(repoRoot, "disposabl.json");
  if (!existsSync(cfgPath)) return "";
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  const raw = cfg.apiOrigin || (cfg.appSlug === "disposabl" ? cfg.serviceOrigin : "");
  const c = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  return /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(c) ? c : "";
}

function queryPublishedMeta(pkgName) {
  const res = spawnSync("npm", ["view", pkgName, "version", "dist.tarball", "--json"], { encoding: "utf8", timeout: 30_000 });
  if (res.status !== 0) return null;
  try {
    const d = JSON.parse((res.stdout || "").trim());
    return typeof d === "string" ? { version: d, tarball: null } : { version: typeof d?.version === "string" ? d.version : null, tarball: typeof d?.["dist.tarball"] === "string" ? d["dist.tarball"] : null };
  } catch { return null; }
}

async function fetchPublishedHash(tarballUrl) {
  if (!tarballUrl) return null;
  const dir = mkdtempSync(join(tmpdir(), "disposabl-npm-prev-"));
  try {
    const res = await fetch(tarballUrl, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const tgz = join(dir, "prev.tgz");
    writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
    return hashTarballContents(tgz);
  } catch { return null; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

async function publishTarget({ target, repoRoot, origin, strict, dryRun }) {
  const cfgPath = join(repoRoot, "disposabl.json"), cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : { platforms: [] };
  const platformKey = target === "sdk" ? "typescript-sdk" : "cli", pkgDir = join(repoRoot, target === "sdk" ? "packages/sdk" : "packages/cli"), pkgJsonPath = join(pkgDir, "package.json");
  if (!new Set(Array.isArray(cfg.platforms) ? cfg.platforms : []).has(platformKey)) return { target, skipped: true, reason: `${platformKey}_disabled` };
  if (!existsSync(pkgJsonPath)) return { target, skipped: true, reason: `missing_${target}_package` };
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  if (!pkg.name || PLACEHOLDER_SDK_NAMES.has(pkg.name)) {
    console.log(`::notice::Skipping ${target} publish: set a unique package name in ${relative(repoRoot, pkgJsonPath)} (currently "${pkg.name || ""}") and link npm Trusted Publishing.`);
    return { target, skipped: true, reason: "placeholder_package_name" };
  }

  if (target === "cli") {
    const testFiles = readdirSync(pkgDir).filter((f) => f.endsWith(".test.mjs")).map((f) => join(pkgDir, f));
    if (testFiles.length) {
      if (pkg.dependencies && Object.keys(pkg.dependencies).length && !existsSync(join(pkgDir, "node_modules"))) run("bun", ["install"], { cwd: pkgDir, stdio: "inherit" });
      run("node", ["--test", ...testFiles], { cwd: repoRoot, stdio: "inherit" });
    }
  } else {
    const resolvedOrigin = resolveSdkOrigin(repoRoot, origin);
    if (!resolvedOrigin) { console.log("::notice::Skipping SDK build/publish: set apiOrigin in disposabl.json or DISPOSABL_API_ORIGIN after your first deploy."); return { target, skipped: true, reason: "missing_api_origin" }; }
    run("bun", ["install", "--frozen-lockfile"], { cwd: pkgDir, stdio: "inherit" });
    run("bun", ["run", "build"], { cwd: pkgDir, stdio: "inherit", env: { ...process.env, DISPOSABL_API_ORIGIN: resolvedOrigin } });
    if (!existsSync(join(pkgDir, "dist/index.js")) || !existsSync(join(pkgDir, "dist/index.d.ts"))) throw new Error(`SDK build in ${pkgDir} did not emit dist/index.js and dist/index.d.ts.`);
  }

  const published = queryPublishedMeta(pkg.name), nextVersion = resolveNextVersion(pkg.version, published?.version);
  const stageRoot = mkdtempSync(join(tmpdir(), `disposabl-publish-${target}-`)), stageDir = join(stageRoot, "pkg");
  try {
    cpSync(pkgDir, stageDir, { recursive: true, filter: (s) => !s.includes("/node_modules") && !s.endsWith("/.openapi.json") });
    writeFileSync(join(stageDir, "package.json"), JSON.stringify({ ...pkg, version: nextVersion }, null, 2) + "\n", "utf8");
    const localTarball = join(stageRoot, run("npm", ["pack", "--pack-destination", stageRoot], { cwd: stageDir }).split(/\r?\n/).filter(Boolean).at(-1));
    if (!existsSync(localTarball) || statSync(localTarball).size === 0) throw new Error(`npm pack did not produce a valid tarball for ${pkg.name}.`);
    if (published?.tarball && await fetchPublishedHash(published.tarball) === hashTarballContents(localTarball)) {
      console.log(`Skipping ${pkg.name}: packed content is identical to published v${published.version}.`);
      return { target, package: pkg.name, skipped: true, reason: "unchanged", version: published.version };
    }
    if (dryRun) return { target, package: pkg.name, dryRun: true, previousVersion: published?.version || null, nextVersion, tarballBytes: statSync(localTarball).size };

    const curRepo = (process.env.GITHUB_REPOSITORY || "").toLowerCase();
    const repoMatch = (typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url || "").match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
    const useProvenance = pkg.publishConfig?.provenance !== false && Boolean(curRepo && repoMatch && repoMatch[1].toLowerCase() === curRepo);
    const pub = spawnSync("npm", ["publish", "--access", "public", useProvenance ? "--provenance" : "--provenance=false"], { cwd: stageDir, encoding: "utf8", timeout: 120_000 });
    if (pub.status !== 0) {
      const combined = `${pub.stdout || ""}\n${pub.stderr || ""}`.trim();
      if (!strict && isTrustedPublisherAuthError(combined)) {
        const wf = process.env.GITHUB_WORKFLOW_REF?.match(/\.github\/workflows\/([^@]+)/)?.[1] || "publish-packages.yml";
        console.log(`::warning::npm Trusted Publishing is not configured yet for ${pkg.name}. Link GitHub Actions (${process.env.GITHUB_REPOSITORY || "<owner>/<repo>"}, workflow "${wf}") at https://www.npmjs.com/package/${encodeURIComponent(pkg.name)}/access (or publish the initial package once, then add Trusted Publisher).`);
        return { target, package: pkg.name, skipped: true, reason: "trusted_publishing_unconfigured", nextVersion };
      }
      throw new Error(`npm publish failed for ${pkg.name}@${nextVersion}:\n${combined.slice(-1500)}`);
    }
    return { target, package: pkg.name, published: true, version: nextVersion, url: `https://www.npmjs.com/package/${pkg.name}`, provenance: useProvenance };
  } finally { rmSync(stageRoot, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const opts = {}, flags = new Set(), argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++) {
      if (!argv[i].startsWith("--")) continue;
      const k = argv[i].slice(2), next = argv[i + 1];
      if (!next || next.startsWith("--")) flags.add(k); else { opts[k] = next; i++; }
    }
    const targets = flags.has("all") ? ["cli", "sdk"] : opts.target ? [opts.target] : [];
    if (!targets.length || targets.some((t) => t !== "cli" && t !== "sdk")) { console.error("Usage: publish-npm.mjs (--target cli|sdk | --all) [--origin https://...] [--strict] [--dry-run]"); process.exit(1); }
    const results = [];
    for (const target of targets) results.push(await publishTarget({ target, repoRoot: resolve(opts.repo || process.cwd()), origin: opts.origin || "", strict: flags.has("strict"), dryRun: flags.has("dry-run") }));
    console.log(JSON.stringify(results, null, 2));
  } catch (err) { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); }
}
