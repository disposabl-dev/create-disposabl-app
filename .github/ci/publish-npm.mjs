#!/usr/bin/env bun
/**
 * Automatic npm Trusted Publishing helper for Disposabl CLI & TypeScript SDK packages.
 *
 * Uses GitHub Actions OIDC Trusted Publishing (`id-token: write`, zero NPM_TOKEN secrets).
 * - Skips disabled targets or placeholder package names cleanly.
 * - Builds `packages/sdk` against the live `/openapi.json` and runs `packages/cli/*.test.mjs`.
 * - Compares packed content fingerprint against the currently published npm tarball so
 *   unchanged commits never spam duplicate patch versions.
 * - Auto-bumps patch version past the latest npm version when content changed.
 * - Reports published package URLs back to Disposabl via `report-publish.mjs` when configured.
 *
 * Usage:
 *   bun publish-npm.mjs --target cli|sdk [--origin https://...] [--strict] [--dry-run]
 *   bun publish-npm.mjs --all [--origin https://...] [--strict] [--dry-run]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLACEHOLDER_SDK_NAMES = new Set(["@disposabl/exact-sdk"]);

function parseArgs(argv) {
  const opts = {};
  const flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags.add(key);
    } else {
      opts[key] = next;
      i++;
    }
  }
  return { opts, flags };
}

function run(bin, args, options = {}) {
  const res = spawnSync(bin, args, { encoding: "utf8", ...options });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim().slice(-1500);
    throw new Error(`${bin} ${args.join(" ")} failed (exit ${res.status}): ${detail}`);
  }
  return (res.stdout || "").trim();
}

export function compareSemver(a, b) {
  const parse = (v) => String(v || "0.0.0").replace(/^v/, "").split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [a1, a2, a3] = parse(a);
  const [b1, b2, b3] = parse(b);
  if (a1 !== b1) return a1 - b1;
  if (a2 !== b2) return a2 - b2;
  return a3 - b3;
}

export function resolveNextVersion(manifestVersion, publishedVersion) {
  if (!publishedVersion) return manifestVersion || "0.1.0";
  if (compareSemver(manifestVersion, publishedVersion) > 0) return manifestVersion;
  const parts = String(publishedVersion).replace(/^v/, "").split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  return `${parts[0] || 0}.${parts[1] || 0}.${(parts[2] || 0) + 1}`;
}

export function normalizePackageJsonForHash(rawJson) {
  const parsed = JSON.parse(rawJson);
  const { version: _v, gitHead: _g, _id, _nodeVersion, _npmVersion, ...rest } = parsed;
  const sortKeys = (val) => {
    if (Array.isArray(val)) return val.map(sortKeys);
    if (val && typeof val === "object") {
      return Object.fromEntries(Object.keys(val).sort().map((k) => [k, sortKeys(val[k])]));
    }
    return val;
  };
  return JSON.stringify(sortKeys(rest));
}

export function hashTarballContents(tarballPath) {
  const stage = mkdtempSync(join(tmpdir(), "disposabl-npm-hash-"));
  try {
    run("tar", ["-xzf", resolve(tarballPath), "-C", stage]);
    const pkgDir = join(stage, "package");
    const root = existsSync(pkgDir) ? pkgDir : stage;
    const files = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) files.push(full);
      }
    };
    walk(root);
    const hash = createHash("sha256");
    for (const file of files) {
      const rel = relative(root, file).replaceAll("\\", "/");
      hash.update(`FILE:${rel}\0`);
      if (rel === "package.json") {
        hash.update(normalizePackageJsonForHash(readFileSync(file, "utf8")));
      } else {
        hash.update(readFileSync(file));
      }
      hash.update("\0");
    }
    return hash.digest("hex");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function isTrustedPublisherAuthError(output) {
  return /\b(E401|E403|ENEEDAUTH|ENOTFOUND|Access token expired|Two-factor authentication|You must be logged in|Unable to authenticate|need auth|404 Not Found - PUT)\b/i.test(String(output || ""));
}

export function resolveSdkOrigin(repoRoot, explicitOrigin) {
  if (explicitOrigin) return explicitOrigin.replace(/\/+$/, "");
  if (process.env.DISPOSABL_API_ORIGIN) return process.env.DISPOSABL_API_ORIGIN.replace(/\/+$/, "");
  const cfgPath = join(repoRoot, "disposabl.json");
  if (existsSync(cfgPath)) {
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    const raw = cfg.apiOrigin || (cfg.appSlug === "disposabl" ? cfg.serviceOrigin : "");
    const candidate = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
    if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(candidate)) {
      return candidate;
    }
  }
  return "";
}

function queryPublishedMeta(pkgName) {
  const res = spawnSync("npm", ["view", pkgName, "version", "dist.tarball", "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (res.status !== 0) return null;
  try {
    const data = JSON.parse((res.stdout || "").trim());
    if (typeof data === "string") return { version: data, tarball: null };
    return {
      version: typeof data?.version === "string" ? data.version : null,
      tarball: typeof data?.["dist.tarball"] === "string" ? data["dist.tarball"] : null,
    };
  } catch {
    return null;
  }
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
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function reportStatus(platform, url, status, mode) {
  if (!process.env.DISPOSABL_PUBLISH_KEY) return;
  const ciDir = dirname(fileURLToPath(import.meta.url));
  const reportScript = join(ciDir, "report-publish.mjs");
  if (!existsSync(reportScript)) return;
  spawnSync("bun", ["--no-env-file", reportScript, platform, url, status, mode], {
    stdio: "inherit",
    timeout: 30_000,
  });
}

function repositoryMatchesCurrentRepo(pkg) {
  const currentRepo = (process.env.GITHUB_REPOSITORY || "").toLowerCase();
  if (!currentRepo) return false;
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url || "";
  const m = raw.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
  return Boolean(m && m[1].toLowerCase() === currentRepo);
}

async function publishTarget({ target, repoRoot, origin, strict, dryRun }) {
  const cfgPath = join(repoRoot, "disposabl.json");
  const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : { platforms: [] };
  const enabledPlatforms = new Set(Array.isArray(cfg.platforms) ? cfg.platforms : []);
  const platformKey = target === "sdk" ? "typescript-sdk" : "cli";
  const pkgDir = join(repoRoot, target === "sdk" ? "packages/sdk" : "packages/cli");
  const pkgJsonPath = join(pkgDir, "package.json");

  if (!enabledPlatforms.has(platformKey)) {
    return { target, skipped: true, reason: `${platformKey}_disabled` };
  }
  if (!existsSync(pkgJsonPath)) {
    return { target, skipped: true, reason: `missing_${target}_package` };
  }

  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  if (!pkg.name || PLACEHOLDER_SDK_NAMES.has(pkg.name)) {
    console.log(`::notice::Skipping ${target} publish: set a unique package name in ${relative(repoRoot, pkgJsonPath)} (currently "${pkg.name || ""}") and link npm Trusted Publishing.`);
    return { target, skipped: true, reason: "placeholder_package_name" };
  }

  if (target === "cli") {
    const testFiles = readdirSync(pkgDir).filter((f) => f.endsWith(".test.mjs")).map((f) => join(pkgDir, f));
    if (testFiles.length > 0) {
      run("node", ["--test", ...testFiles], { cwd: repoRoot, stdio: "inherit" });
    }
  } else {
    const resolvedOrigin = resolveSdkOrigin(repoRoot, origin);
    if (!resolvedOrigin) {
      console.log("::notice::Skipping SDK build/publish: set apiOrigin in disposabl.json or DISPOSABL_API_ORIGIN after your first deploy.");
      return { target, skipped: true, reason: "missing_api_origin" };
    }
    run("bun", ["install", "--frozen-lockfile"], { cwd: pkgDir, stdio: "inherit" });
    run("bun", ["run", "build"], {
      cwd: pkgDir,
      stdio: "inherit",
      env: { ...process.env, DISPOSABL_API_ORIGIN: resolvedOrigin },
    });
    if (!existsSync(join(pkgDir, "dist/index.js")) || !existsSync(join(pkgDir, "dist/index.d.ts"))) {
      throw new Error(`SDK build in ${pkgDir} did not emit dist/index.js and dist/index.d.ts.`);
    }
  }

  const published = queryPublishedMeta(pkg.name);
  const nextVersion = resolveNextVersion(pkg.version, published?.version);

  // Stage a clean copy with the resolved version so we never dirty the git checkout
  const stageRoot = mkdtempSync(join(tmpdir(), `disposabl-publish-${target}-`));
  const stageDir = join(stageRoot, "pkg");
  try {
    cpSync(pkgDir, stageDir, {
      recursive: true,
      filter: (src) => !src.includes("/node_modules") && !src.endsWith("/.openapi.json"),
    });
    const stagedPkg = { ...pkg, version: nextVersion };
    writeFileSync(join(stageDir, "package.json"), JSON.stringify(stagedPkg, null, 2) + "\n", "utf8");

    const packOut = run("npm", ["pack", "--pack-destination", stageRoot], { cwd: stageDir });
    const tarballName = packOut.split(/\r?\n/).filter(Boolean).at(-1);
    const localTarball = join(stageRoot, tarballName);
    if (!existsSync(localTarball) || statSync(localTarball).size === 0) {
      throw new Error(`npm pack did not produce a valid tarball for ${pkg.name}.`);
    }

    const localHash = hashTarballContents(localTarball);
    const prevHash = published?.tarball ? await fetchPublishedHash(published.tarball) : null;
    if (prevHash && prevHash === localHash) {
      console.log(`Skipping ${pkg.name}: packed content is identical to published v${published.version}.`);
      reportStatus(platformKey, `https://www.npmjs.com/package/${pkg.name}`, "done", "update");
      return { target, package: pkg.name, skipped: true, reason: "unchanged", version: published.version };
    }

    if (dryRun) {
      return {
        target,
        package: pkg.name,
        dryRun: true,
        previousVersion: published?.version || null,
        nextVersion,
        tarballBytes: statSync(localTarball).size,
      };
    }

    const useProvenance = pkg.publishConfig?.provenance !== false && repositoryMatchesCurrentRepo(pkg);
    const publishArgs = ["publish", "--access", "public", useProvenance ? "--provenance" : "--provenance=false"];
    reportStatus(platformKey, "", "building", published ? "update" : "build");
    const pub = spawnSync("npm", publishArgs, { cwd: stageDir, encoding: "utf8", timeout: 120_000 });
    if (pub.status !== 0) {
      const combined = `${pub.stdout || ""}\n${pub.stderr || ""}`.trim();
      if (!strict && isTrustedPublisherAuthError(combined)) {
        const repoSlug = process.env.GITHUB_REPOSITORY || "<owner>/<repo>";
        const workflowName = process.env.GITHUB_WORKFLOW_REF?.match(/\.github\/workflows\/([^@]+)/)?.[1] || "publish-packages.yml";
        console.log(
          `::warning::npm Trusted Publishing is not configured yet for ${pkg.name}. ` +
          `Link GitHub Actions (${repoSlug}, workflow "${workflowName}") at https://www.npmjs.com/package/${encodeURIComponent(pkg.name)}/access (or publish the initial package once, then add Trusted Publisher).`,
        );
        return { target, package: pkg.name, skipped: true, reason: "trusted_publishing_unconfigured", nextVersion };
      }
      reportStatus(platformKey, "", "error", published ? "update" : "build");
      throw new Error(`npm publish failed for ${pkg.name}@${nextVersion}:\n${combined.slice(-1500)}`);
    }

    const pkgUrl = `https://www.npmjs.com/package/${pkg.name}`;
    reportStatus(platformKey, pkgUrl, "done", published ? "update" : "build");
    return {
      target,
      package: pkg.name,
      published: true,
      version: nextVersion,
      url: pkgUrl,
      provenance: useProvenance,
    };
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
}

const isMain = import.meta.url === `file://${resolve(process.argv[1] || "")}`;
if (isMain) {
  try {
    const { opts, flags } = parseArgs(process.argv.slice(2));
    const repoRoot = resolve(opts.repo || process.cwd());
    const targets = flags.has("all")
      ? ["cli", "sdk"]
      : opts.target
        ? [opts.target]
        : [];
    if (targets.length === 0 || targets.some((t) => t !== "cli" && t !== "sdk")) {
      console.error("Usage: publish-npm.mjs (--target cli|sdk | --all) [--origin https://...] [--strict] [--dry-run]");
      process.exit(1);
    }
    const results = [];
    for (const target of targets) {
      results.push(await publishTarget({
        target,
        repoRoot,
        origin: opts.origin || "",
        strict: flags.has("strict"),
        dryRun: flags.has("dry-run"),
      }));
    }
    console.log(JSON.stringify(results, null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
