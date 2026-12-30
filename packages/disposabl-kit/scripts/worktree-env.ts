import { execFileSync } from "node:child_process";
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

const DEV_DEPLOYMENT_RE = /^(dev|local):[a-zA-Z0-9._-]+$/;
const SAFE_ENV_LINE_RE = /^[^\r\n\x00-\x1f]+$/;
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

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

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

function isSafeHttpUrl(raw: string | undefined): raw is string {
  if (!raw || !SAFE_ENV_LINE_RE.test(raw)) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function hasAnyKey(
  src: Record<string, string | undefined> | undefined,
  keys: readonly string[],
): boolean {
  if (!src) return false;
  return keys.some((k) => Boolean(String(src[k] ?? "").trim()));
}

function extractDevConvexCoords(src: Record<string, string>): Record<string, string> {
  if (hasAnyKey(src, RESTRICTED_CONVEX_KEYS)) return {};
  const rawDeployment = (src.CONVEX_DEPLOYMENT || "").trim().split(/\s+/)[0] || "";
  if (rawDeployment && !DEV_DEPLOYMENT_RE.test(rawDeployment)) return {};

  const out: Record<string, string> = {};
  if (rawDeployment) out.CONVEX_DEPLOYMENT = rawDeployment;
  const convexUrl = src.CONVEX_URL || src.VITE_CONVEX_URL;
  const viteConvexUrl = src.VITE_CONVEX_URL || convexUrl;
  const convexSiteUrl = src.CONVEX_SITE_URL;
  if (isSafeHttpUrl(convexUrl)) out.CONVEX_URL = convexUrl;
  if (isSafeHttpUrl(viteConvexUrl)) out.VITE_CONVEX_URL = viteConvexUrl;
  if (isSafeHttpUrl(convexSiteUrl)) out.CONVEX_SITE_URL = convexSiteUrl;
  return out;
}

function withSeedLock<T>(root: string, fn: () => T): T {
  const hash = createHash("sha256").update(safeRealpath(root)).digest("hex").slice(0, 16);
  const lockPath = join(tmpdir(), `disposabl-worktree-env-${hash}.lock`);
  const deadline = Date.now() + 2000;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      closeSync(fd);
      acquired = true;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") break;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10_000) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        /* lock released concurrently */
      }
      Atomics.wait(LOCK_SLEEP_BUF, 0, 0, 15);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        unlinkSync(lockPath);
      } catch {
        /* ignore */
      }
    }
  }
}

export function resolveMainWorktreeRoot(worktreeRoot: string): string | null {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: worktreeRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!common) return null;
    const absCommon = resolve(worktreeRoot, common);
    // Only treat standard non-bare `<main>/.git` common dirs as a main checkout.
    if (basename(absCommon) !== ".git") return null;
    const parent = dirname(absCommon);
    return safeRealpath(parent) !== safeRealpath(worktreeRoot) ? parent : null;
  } catch {
    return null;
  }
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

/**
 * Inside a linked git worktree, seeds gitignored dev-only Convex coordinates
 * (`CONVEX_DEPLOYMENT`, `CONVEX_URL`, `VITE_CONVEX_URL`, `CONVEX_SITE_URL`) from the
 * main checkout when the worktree has no Convex env of its own, so `bun run dev` and
 * `convex dev` start with defaults instead of prompting to create a new project.
 * Never copies production/preview deployments, deploy keys, or secrets.
 */
export function seedWorktreeConvexEnv(
  worktreeRoot: string,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const root = resolve(worktreeRoot);
  const mainRoot = resolveMainWorktreeRoot(root);
  if (!mainRoot) return {};
  if (hasAnyKey(baseEnv, OWN_CONVEX_KEYS)) return {};

  return withSeedLock(root, () => {
    const localFiles = [
      parseEnvFile(join(root, "packages", "backend", ".env")),
      parseEnvFile(join(root, "packages", "backend", ".env.local")),
      parseEnvFile(join(root, ".env")),
      parseEnvFile(join(root, ".env.local")),
      parseEnvFile(join(root, "apps", "app", ".env")),
      parseEnvFile(join(root, "apps", "app", ".env.local")),
    ];
    if (localFiles.some((src) => hasAnyKey(src, OWN_CONVEX_KEYS))) {
      // Already configured (or just seeded by a sibling `turbo run dev` task); never
      // read from `mainRoot`, but still return the worktree's own safe dev coordinates
      // so parallel dev tasks receive `VITE_CONVEX_URL` on the first run.
      const localMerged = Object.assign({}, ...localFiles) as Record<string, string>;
      return extractDevConvexCoords(localMerged);
    }

    const mainBackendEnv = parseEnvFile(join(mainRoot, "packages", "backend", ".env.local"));
    const mainRootEnv = parseEnvFile(join(mainRoot, ".env.local"));
    const mainAppEnv = parseEnvFile(join(mainRoot, "apps", "app", ".env.local"));
    const deployment = (mainBackendEnv.CONVEX_DEPLOYMENT || mainRootEnv.CONVEX_DEPLOYMENT || "")
      .trim()
      .split(/\s+/)[0];
    if (!deployment || !DEV_DEPLOYMENT_RE.test(deployment)) return {};

    const convexUrl =
      mainBackendEnv.CONVEX_URL ||
      mainRootEnv.CONVEX_URL ||
      mainRootEnv.VITE_CONVEX_URL ||
      mainAppEnv.VITE_CONVEX_URL;
    const viteConvexUrl = mainRootEnv.VITE_CONVEX_URL || mainAppEnv.VITE_CONVEX_URL || convexUrl;
    const convexSiteUrl = mainBackendEnv.CONVEX_SITE_URL || mainRootEnv.CONVEX_SITE_URL;

    const seeded: Record<string, string> = { CONVEX_DEPLOYMENT: deployment };
    if (isSafeHttpUrl(convexUrl)) seeded.CONVEX_URL = convexUrl;
    if (isSafeHttpUrl(viteConvexUrl)) seeded.VITE_CONVEX_URL = viteConvexUrl;
    if (isSafeHttpUrl(convexSiteUrl)) seeded.CONVEX_SITE_URL = convexSiteUrl;

    const backendDir = join(root, "packages", "backend");
    if (existsSync(backendDir)) {
      writeExclusiveEnvFile(join(backendDir, ".env.local"), [
        ["CONVEX_DEPLOYMENT", seeded.CONVEX_DEPLOYMENT],
        ["CONVEX_URL", seeded.CONVEX_URL],
        ["CONVEX_SITE_URL", seeded.CONVEX_SITE_URL],
      ]);
    }
    writeExclusiveEnvFile(join(root, ".env.local"), [
      ["CONVEX_DEPLOYMENT", seeded.CONVEX_DEPLOYMENT],
      ["VITE_CONVEX_URL", seeded.VITE_CONVEX_URL],
    ]);

    return seeded;
  });
}
