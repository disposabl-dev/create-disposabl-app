import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const DEV_DEPLOYMENT_RE = /^(dev|local):([a-zA-Z0-9._-]+)$/;
const SAFE_ENV_LINE_RE = /^[^\r\n\x00-\x1f]+$/;
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const TEAM_COMMENT_RE = /\bteam:\s*([a-zA-Z0-9][a-zA-Z0-9_-]*)/;
const PROJECT_COMMENT_RE = /\bproject:\s*([a-zA-Z0-9][a-zA-Z0-9_-]*)/;

const OWN_CONVEX_KEYS = [
  "CONVEX_DEPLOYMENT",
  "CONVEX_URL",
  "VITE_CONVEX_URL",
  "CONVEX_SITE_URL",
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOYMENT_TOKEN",
  "CONVEX_DEPLOY_CONFIG",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
] as const;

const RESTRICTED_CONVEX_KEYS = [
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOYMENT_TOKEN",
  "CONVEX_DEPLOY_CONFIG",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
] as const;

const SCRUBBED_CLI_KEYS = [
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOYMENT_TOKEN",
  "CONVEX_DEPLOY_CONFIG",
  "VERCEL_OIDC_TOKEN",
] as const;

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export type ConvexCommandRunner = (
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number },
) => { status: number | null; stdout: string; stderr: string };

export interface SeedWorktreeConvexEnvOptions {
  /** Override Convex CLI execution (primarily for deterministic unit tests). */
  runConvex?: ConvexCommandRunner;
  /** Override deployment expiration passed to `convex deployment create` (default: "in 5 days"). */
  expiration?: string;
  /** Override cross-process lock wait timeout in milliseconds (default: 90_000). */
  lockWaitMs?: number;
}

function safeRealpath(dir: string): string {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      const hashIdx = val.indexOf(" #");
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    if (key) out[key] = val;
  }
  return out;
}

function parseTeamAndProjectFromEnvFile(
  filePath: string,
): { team: string; project: string; deployment: string } | null {
  if (!existsSync(filePath)) return null;
  for (const raw of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#") || !line.startsWith("CONVEX_DEPLOYMENT=")) continue;
    const rhs = line.slice("CONVEX_DEPLOYMENT=".length).trim();
    const hashIdx = rhs.indexOf("#");
    if (hashIdx < 0) continue;
    const deployment = rhs
      .slice(0, hashIdx)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!DEV_DEPLOYMENT_RE.test(deployment)) return null;
    const comment = rhs.slice(hashIdx + 1);
    const team = TEAM_COMMENT_RE.exec(comment)?.[1] ?? "";
    const project = PROJECT_COMMENT_RE.exec(comment)?.[1] ?? "";
    if (SLUG_RE.test(team) && SLUG_RE.test(project)) {
      return { team, project, deployment };
    }
  }
  return null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

export function isUrlForDevDeployment(
  rawUrl: string | undefined,
  deployment: string,
  kind: "cloud" | "site",
): rawUrl is string {
  if (!rawUrl || !SAFE_ENV_LINE_RE.test(rawUrl)) return false;
  const match = DEV_DEPLOYMENT_RE.exec(deployment);
  if (!match) return false;
  const [, mode, slug] = match;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (mode === "local") {
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      isLoopbackHost(parsed.hostname)
    );
  }
  const suffix = kind === "site" ? ".convex.site" : ".convex.cloud";
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === `${slug.toLowerCase()}${suffix}`
  );
}

function hasAnyNonEmptyKey(
  src: Record<string, string | undefined> | undefined,
  keys: readonly string[],
): boolean {
  if (!src) return false;
  return keys.some((k) => Boolean(String(src[k] ?? "").trim()));
}

function isTruthyFlag(val: string | undefined): boolean {
  const normalized = String(val ?? "")
    .trim()
    .toLowerCase();
  return Boolean(normalized && normalized !== "0" && normalized !== "false");
}

function sanitizeRefSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

function readCurrentBranchName(worktreeRoot: string): string {
  try {
    return execFileSync("git", ["branch", "--show-current"], {
      cwd: worktreeRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function buildWorktreeDeploymentRef(
  worktreeRoot: string,
  baseEnv: Record<string, string | undefined> = process.env,
): string {
  const userSlug = sanitizeRefSegment(baseEnv.USER || baseEnv.USERNAME || "dev", "dev").slice(
    0,
    24,
  );
  const pathHash = createHash("sha256")
    .update(safeRealpath(worktreeRoot))
    .digest("hex")
    .slice(0, 8);
  const branchName = readCurrentBranchName(worktreeRoot);
  const rawName = branchName || basename(resolve(worktreeRoot)).replace(/^t3code-/, "");
  const labelSlug = sanitizeRefSegment(rawName, "wt");
  const prefix = `dev/${userSlug}/`;
  const hashSuffix = `-${pathHash}`;
  const maxLabelLen = Math.max(2, 100 - prefix.length - hashSuffix.length);
  const clippedLabel = labelSlug.slice(0, maxLabelLen).replace(/-+$/g, "") || "wt";
  return `${prefix}${clippedLabel}${hashSuffix}`;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

const LOCK_WAIT_MS = 90_000;

function withWorktreeLock<T>(
  root: string,
  fn: () => T,
  onUnavailable: () => T,
  waitMs = LOCK_WAIT_MS,
): T {
  const hash = createHash("sha256").update(safeRealpath(root)).digest("hex").slice(0, 16);
  const lockPath = join(tmpdir(), `disposabl-worktree-env-${hash}.lock`);
  const deadline = Date.now() + waitMs;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, `${process.pid}\n`, "utf8");
      } finally {
        closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") break;
      try {
        const st = statSync(lockPath);
        const holderPid = Number(readFileSync(lockPath, "utf8").trim());
        const ageMs = Date.now() - st.mtimeMs;
        if (
          ageMs > 120_000 ||
          (Number.isInteger(holderPid) && holderPid > 0 && !isPidAlive(holderPid))
        ) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        /* lock released concurrently */
      }
      Atomics.wait(LOCK_SLEEP_BUF, 0, 0, Math.min(50, Math.max(1, deadline - Date.now())));
    }
  }
  if (!acquired) return onUnavailable();
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Resolves the main checkout root ONLY when `worktreeRoot` itself is the top-level
 * directory of a real linked git worktree backed by a non-bare main checkout.
 * Rejects main checkouts, subdirectories inside repos, and bare repositories (even
 * a bare repository directory literally named `.git`).
 */
export function resolveMainWorktreeRoot(worktreeRoot: string): string | null {
  try {
    const out = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir", "--is-bare-repository"],
      {
        cwd: worktreeRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
      .trim()
      .split(/\r?\n/);
    if (out.length < 4) return null;
    const [toplevel, gitDir, commonDir, isBare] = out;
    if (!toplevel || !gitDir || !commonDir || isBare !== "false") return null;
    const realRoot = safeRealpath(worktreeRoot);
    if (safeRealpath(toplevel) !== realRoot) return null;

    const absGitDir = resolve(worktreeRoot, gitDir);
    const absCommon = resolve(worktreeRoot, commonDir);
    if (safeRealpath(absGitDir) === safeRealpath(absCommon)) return null;
    if (basename(absCommon) !== ".git") return null;

    const parent = dirname(absCommon);
    if (safeRealpath(parent) === realRoot) return null;

    const mainIsBare = execFileSync("git", ["rev-parse", "--is-bare-repository"], {
      cwd: parent,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return mainIsBare === "false" ? parent : null;
  } catch {
    return null;
  }
}

/**
 * Merges `fallback` env vars into `baseEnv`, filling keys that are missing OR blank
 * (`""` / whitespace-only placeholders loaded from `.env`), while preserving all
 * non-empty explicit values from `baseEnv`.
 */
export function mergeEnvWithFallback(
  fallback: Record<string, string>,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...baseEnv };
  for (const [key, value] of Object.entries(fallback)) {
    if (!String(merged[key] ?? "").trim() && String(value ?? "").trim()) {
      merged[key] = value;
    }
  }
  return merged;
}

function writeExclusiveEnvFile(filePath: string, entries: Array<[string, string | undefined]>) {
  const lines = entries
    .filter(([, v]) => Boolean(v && SAFE_ENV_LINE_RE.test(v)))
    .map(([k, v]) => `${k}=${v}`);
  if (!lines.length || existsSync(filePath)) return false;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${lines.join("\n")}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return false;
    return false;
  }
}

function defaultRunConvex(
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number },
): { status: number | null; stdout: string; stderr: string } {
  const localBin = [
    join(opts.cwd, "node_modules", ".bin", "convex"),
    join(opts.cwd, "..", "..", "node_modules", ".bin", "convex"),
  ].find((p) => existsSync(p));
  const cmd = localBin ? localBin : "bunx";
  const fullArgs = localBin ? args : ["convex", ...args];
  const res = spawnSync(cmd, fullArgs, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: opts.timeoutMs,
  });
  const errorDetail = res.error ? res.error.message : "";
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr || errorDetail,
  };
}

const ALREADY_EXISTS_ERROR_RE =
  /already\s+exists|already\s+in\s+use|duplicate|reference.*(?:exists|taken)|conflict/i;

function extractValidatedLocalDevCoords(
  localFiles: Array<{ kind: "backend" | "root" | "app"; env: Record<string, string> }>,
): Record<string, string> {
  // Inspect every file individually BEFORE combining so a blank placeholder or stale
  // `dev:` value in a later file can never override a `prod:` deployment or deploy key.
  for (const { env } of localFiles) {
    if (hasAnyNonEmptyKey(env, RESTRICTED_CONVEX_KEYS)) return {};
    const rawDep = (env.CONVEX_DEPLOYMENT || "").trim().split(/\s+/)[0] || "";
    if (rawDep && !DEV_DEPLOYMENT_RE.test(rawDep)) return {};
  }

  const pickFirstNonEmpty = (
    order: Array<"backend" | "root" | "app">,
    key: string,
  ): string | undefined => {
    for (const kind of order) {
      for (let i = localFiles.length - 1; i >= 0; i--) {
        const entry = localFiles[i]!;
        if (entry.kind !== kind) continue;
        const val = (entry.env[key] ?? "").trim();
        if (val) return val;
      }
    }
    return undefined;
  };

  const deployment = (
    pickFirstNonEmpty(["backend", "root", "app"], "CONVEX_DEPLOYMENT") || ""
  ).split(/\s+/)[0];
  if (!deployment || !DEV_DEPLOYMENT_RE.test(deployment)) return {};

  const out: Record<string, string> = { CONVEX_DEPLOYMENT: deployment };
  const rawCloudUrl = pickFirstNonEmpty(["backend", "root", "app"], "CONVEX_URL");
  const rawViteUrl = pickFirstNonEmpty(["root", "app", "backend"], "VITE_CONVEX_URL");
  const rawSiteUrl = pickFirstNonEmpty(["backend", "root", "app"], "CONVEX_SITE_URL");

  const validCloudUrl = isUrlForDevDeployment(rawCloudUrl, deployment, "cloud")
    ? rawCloudUrl
    : undefined;
  const validViteUrl = isUrlForDevDeployment(rawViteUrl, deployment, "cloud")
    ? rawViteUrl
    : validCloudUrl;
  const validSiteUrl = isUrlForDevDeployment(rawSiteUrl, deployment, "site")
    ? rawSiteUrl
    : undefined;

  if (validCloudUrl) out.CONVEX_URL = validCloudUrl;
  if (validViteUrl) out.VITE_CONVEX_URL = validViteUrl;
  if (validSiteUrl) out.CONVEX_SITE_URL = validSiteUrl;
  return out;
}

/**
 * Inside a linked git worktree, ensures the worktree has its own isolated expiring
 * Convex dev deployment using Convex CLI's native `convex deployment create --type dev --select`
 * (reading only the team/project slugs from the main checkout's dev `.env.local`), and
 * mirrors ONLY `VITE_CONVEX_URL` to the worktree root `.env.local` so `bun run dev` and
 * `one dev` connect cleanly without prompting or sharing/stomping on `main`'s deployment.
 * Never copies `main`'s deployment, production/preview keys, or secrets.
 */
export function seedWorktreeConvexEnv(
  worktreeRoot: string,
  baseEnv: Record<string, string | undefined> = process.env,
  opts: SeedWorktreeConvexEnvOptions = {},
): Record<string, string> {
  const root = resolve(worktreeRoot);
  const mainRoot = resolveMainWorktreeRoot(root);
  if (!mainRoot) return {};
  if (hasAnyNonEmptyKey(baseEnv, OWN_CONVEX_KEYS)) return {};

  return withWorktreeLock(
    root,
    () => {
      const readLocalFiles = () => [
        { kind: "backend" as const, env: parseEnvFile(join(root, "packages", "backend", ".env")) },
        {
          kind: "backend" as const,
          env: parseEnvFile(join(root, "packages", "backend", ".env.local")),
        },
        { kind: "root" as const, env: parseEnvFile(join(root, ".env")) },
        { kind: "root" as const, env: parseEnvFile(join(root, ".env.local")) },
        { kind: "app" as const, env: parseEnvFile(join(root, "apps", "app", ".env")) },
        { kind: "app" as const, env: parseEnvFile(join(root, "apps", "app", ".env.local")) },
      ];

      const initialLocal = readLocalFiles();
      if (initialLocal.some(({ env }) => hasAnyNonEmptyKey(env, OWN_CONVEX_KEYS))) {
        // Worktree already has its own Convex config (e.g., created by T3 Code's worktree
        // action or a sibling `turbo run dev` task). Never touch `mainRoot`; mirror only
        // `VITE_CONVEX_URL` to root `.env.local` if missing so `one dev` sees it too.
        const coords = extractValidatedLocalDevCoords(initialLocal);
        if (coords.VITE_CONVEX_URL) {
          writeExclusiveEnvFile(join(root, ".env.local"), [
            ["VITE_CONVEX_URL", coords.VITE_CONVEX_URL],
          ]);
        }
        return coords;
      }

      if (isTruthyFlag(baseEnv.CI)) return {};

      // Read ONLY the `# team: <team>, project: <project>` slugs from the main checkout's
      // dev `packages/backend/.env.local` so we can provision an isolated per-worktree
      // Convex dev deployment (never sharing main's deployment or copying secrets).
      const mainBackendDotEnv = parseEnvFile(join(mainRoot, "packages", "backend", ".env"));
      const mainBackendEnvPath = join(mainRoot, "packages", "backend", ".env.local");
      const mainBackendEnv = parseEnvFile(mainBackendEnvPath);
      if (
        hasAnyNonEmptyKey(mainBackendDotEnv, RESTRICTED_CONVEX_KEYS) ||
        hasAnyNonEmptyKey(mainBackendEnv, RESTRICTED_CONVEX_KEYS)
      ) {
        return {};
      }
      const dotEnvDep = (mainBackendDotEnv.CONVEX_DEPLOYMENT || "").trim().split(/\s+/)[0] || "";
      if (dotEnvDep && !DEV_DEPLOYMENT_RE.test(dotEnvDep)) return {};
      const projectInfo = parseTeamAndProjectFromEnvFile(mainBackendEnvPath);
      if (!projectInfo) return {};

      const backendDir = join(root, "packages", "backend");
      const convexCwd = existsSync(backendDir) ? backendDir : root;
      const ref = buildWorktreeDeploymentRef(root, baseEnv);
      const selector = `${projectInfo.team}:${projectInfo.project}:${ref}`;
      const expiration = opts.expiration ?? "in 5 days";
      const runConvex = opts.runConvex ?? defaultRunConvex;

      const cliEnv: Record<string, string | undefined> = { ...baseEnv };
      for (const k of OWN_CONVEX_KEYS) {
        if (!String(cliEnv[k] ?? "").trim()) delete cliEnv[k];
      }
      for (const k of SCRUBBED_CLI_KEYS) cliEnv[k] = "";

      const createResult = runConvex(
        ["deployment", "create", selector, "--type", "dev", "--expiration", expiration, "--select"],
        { cwd: convexCwd, env: cliEnv, timeoutMs: 45_000 },
      );

      let provisioned = createResult.status === 0;
      if (!provisioned) {
        const createCombined = `${createResult.stdout}\n${createResult.stderr}`;
        if (ALREADY_EXISTS_ERROR_RE.test(createCombined)) {
          const selectResult = runConvex(["deployment", "select", selector], {
            cwd: convexCwd,
            env: cliEnv,
            timeoutMs: 30_000,
          });
          provisioned = selectResult.status === 0;
        }
      }

      if (!provisioned) {
        const detail = (createResult.stderr || createResult.stdout || "").trim().split(/\r?\n/)[0];
        console.error(
          `[disposabl] Could not auto-provision isolated Convex dev deployment (${selector})${detail ? `: ${detail}` : ""}; continuing with default convex dev.`,
        );
        return {};
      }

      const provisionedLocal = readLocalFiles();
      const coords = extractValidatedLocalDevCoords(provisionedLocal);
      if (coords.VITE_CONVEX_URL) {
        // Keep `CONVEX_DEPLOYMENT` exclusively in `packages/backend/.env.local` (written by
        // Convex `--select`) so root `bun --env-file=.env.local` never shadows backend changes.
        writeExclusiveEnvFile(join(root, ".env.local"), [
          ["VITE_CONVEX_URL", coords.VITE_CONVEX_URL],
        ]);
      }
      return coords;
    },
    () => {
      console.error(
        `[disposabl] Timed out waiting for worktree Convex provisioning lock; continuing with default convex dev.`,
      );
      return {};
    },
    opts.lockWaitMs,
  );
}
