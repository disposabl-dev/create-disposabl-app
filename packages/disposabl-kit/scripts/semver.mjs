import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const major = Number(m[1]), minor = Number(m[2]), patch = m[3] !== undefined ? Number(m[3]) : 0;
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) && Number.isSafeInteger(patch)
    ? { major, minor, patch } : null;
}

const parsePre = (raw) => {
  const m = typeof raw === "string" ? SEMVER_RE.exec(raw.trim()) : null;
  return m?.[4] ? m[4].split(".") : [];
};

export const formatSemver = (v) => `${v.major}.${v.minor}.${v.patch}`;
export const normalizeSemver = (raw) => { const v = parseSemver(raw); return v ? formatSemver(v) : null; };

export function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa) throw new Error(`Invalid semantic version: ${a}`);
  if (!pb) throw new Error(`Invalid semantic version: ${b}`);
  const core = Math.sign(pa.major - pb.major || pa.minor - pb.minor || pa.patch - pb.patch);
  if (core !== 0) return core;
  const la = parsePre(a), lb = parsePre(b);
  if (!la.length && !lb.length) return 0;
  if (!la.length || !lb.length) return la.length ? -1 : 1;
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    const x = la[i], y = lb[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x) ? +x : null, yn = /^\d+$/.test(y) ? +y : null;
    if (xn !== null && yn !== null) { if (xn !== yn) return xn > yn ? 1 : -1; }
    else if (xn !== null || yn !== null) return xn !== null ? -1 : 1;
    else if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function maxSemver(...versions) {
  let best = null;
  for (const c of versions) {
    const n = normalizeSemver(c);
    if (n && (!best || compareSemver(n, best) > 0)) best = n;
  }
  return best ?? "1.0.0";
}

export function bumpSemver(version, bump) {
  const v = parseSemver(version);
  if (!v) throw new Error(`Invalid semantic version: ${version}`);
  return bump === "major" ? `${v.major + 1}.0.0` : bump === "minor" ? `${v.major}.${v.minor + 1}.0` : `${v.major}.${v.minor}.${v.patch + 1}`;
}

/** @param {string[]} messages @param {"major"|"minor"|"patch"|null} [fallback] @returns {"major"|"minor"|"patch"|null} */
export function classifyCommitBump(messages, fallback = "patch") {
  let hasMinor = false, hasPatch = false;
  for (const raw of messages) {
    const m = raw.trim();
    if (!m) continue;
    if (/^\w+(\([^)]+\))?!:/.test(m) || /^BREAKING[ -]CHANGE:/m.test(m)) return "major";
    if (/^feat(\([^)]+\))?:/.test(m)) hasMinor = true;
    else if (/^(fix|perf)(\([^)]+\))?:/.test(m)) hasPatch = true;
  }
  return hasMinor ? "minor" : hasPatch ? "patch" : fallback;
}

// CLI mode: bump package.json version from `npm view <pkg>@latest --json` on stdin.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let legacyVersion = null, allowUnrelated = false;
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--legacy-version") legacyVersion = args[++i] ?? null;
    else if (args[i] === "--allow-unrelated") allowUnrelated = true;
    else if (args[i] === "--paths") { paths.push(...args.slice(i + 1)); break; }
  }
  const run = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
  const isAncestor = (c) => Boolean(c) && spawnSync("git", ["merge-base", "--is-ancestor", c, "HEAD"], { stdio: "ignore" }).status === 0;
  const raw = readFileSync(0, "utf8").trim();
  const published = raw ? JSON.parse(raw) : null;
  const version = published?.version, gitHead = published?.gitHead;
  let bump = null;
  if (!version) bump = "initial";
  else if ((legacyVersion && version === legacyVersion) || (allowUnrelated && !isAncestor(gitHead))) bump = "major";
  else {
    if (!gitHead) throw new Error(`Missing gitHead for ${version}`);
    const logArgs = ["log", "-z", "--format=%B", `${gitHead}..HEAD`, ...(paths.length ? ["--", ...paths] : [])];
    const messages = run(...logArgs).split("\0").filter(Boolean);
    if (messages.length) bump = classifyCommitBump(messages);
  }
  if (bump) {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const next = bump === "initial" ? pkg.version : bumpSemver(version, bump);
    writeFileSync("package.json", JSON.stringify({ ...pkg, version: next, gitHead: run("rev-parse", "HEAD") }, null, 2) + "\n");
    console.log(`v${next}`);
  }
}
