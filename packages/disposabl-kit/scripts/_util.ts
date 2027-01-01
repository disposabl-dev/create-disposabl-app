import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

export const RUNTIME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export interface AppManifest {
  name?: string;
  developerName?: string;
  supportEmail?: string;
  id?: string;
  androidId?: string;
  macosId?: string;
  appleAppId?: string | number;
  version?: string;
  scheme?: string;
  url?: string;
  description?: string;
  keywords?: string[];
  icon?: string;
  iconDark?: string;
  iconBackgroundColor?: string;
  iconDarkBackgroundColor?: string;
  orientation?: string;
  features?: string[];
  platforms?: string[];
  seo?: {
    title?: string;
    tagline?: string;
    description?: string;
    keywords?: string[];
    twitter?: string;
    locale?: string;
    themeColor?: string;
    darkThemeColor?: string;
    accentColor?: string;
    applicationCategory?: string;
    disallow?: string[];
    llmsSummary?: string;
    ogImage?: string;
    ogTheme?: string;
    appleAppId?: string | number;
  };
  updates?: { runtimeVersion?: string; retire?: string[] };
}

export function runGit(cwd: string, args: string[]) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    ok: !res.error && res.status === 0,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
    stderr: typeof res.stderr === "string" ? res.stderr : "",
    status: res.status ?? 1,
  };
}

export function runCmd(cmd: string, args: string[], opts: SpawnSyncOptions = {}): void {
  const res = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${cmd} ${args[0] ?? ""} exited with status ${res.status}`);
}

export function runCapture(cmd: string, args: string[], opts: SpawnSyncOptions = {}): string {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0)
    throw new Error(
      `${cmd} ${args[0] ?? ""} failed (${res.status}): ${res.stderr || res.stdout || ""}`,
    );
  return String(res.stdout ?? "");
}

export const sha256 = (data: string | Uint8Array, encoding: "hex" | "base64url" = "hex"): string =>
  createHash("sha256").update(data).digest(encoding);

export function writeAtomic(file: string, content: string): void {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

export function writeStaticFile(distDir: string, rel: string, content: string): void {
  const out = join(distDir, rel);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, content);
}

export function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** @deprecated Use `AppManifest`. */
export type ProjectManifest = AppManifest;

export const readAppManifest = (rootDir: string): AppManifest =>
  readJson<AppManifest>(join(rootDir, "disposabl.json")) ?? {};

/** @deprecated Use `readAppManifest`. */
export const readProjectManifest = readAppManifest;

export function findRepoRoot(startDir = process.cwd(), maxDepth = 8): string {
  let dir = resolve(startDir);
  for (let i = 0; i < maxDepth; i++) {
    if (existsSync(join(dir, "disposabl.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(startDir);
}

export function parseArgs(
  argv: string[],
  boolFlags: readonly string[] = [],
): Map<string, string | boolean> {
  const out = new Map<string, string | boolean>(),
    bools = new Set(boolFlags);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) out.set(arg.slice(0, eq), arg.slice(eq + 1));
    else if (bools.has(arg)) out.set(arg, true);
    else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) out.set(arg, argv[++i]!);
    else out.set(arg, true);
  }
  return out;
}

export function parseListFlag(raw: string | undefined, lower = false): string[] {
  if (!raw?.trim()) return [];
  const norm = (v: unknown) => (lower ? String(v).trim().toLowerCase() : String(v).trim());
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map(norm).filter(Boolean);
  } catch {
    /* CSV */
  }
  return raw.split(",").map(norm).filter(Boolean);
}

export const appendGithubOutput = (
  filePath: string | undefined,
  lines: readonly string[],
): void => {
  if (filePath) appendFileSync(filePath, `${lines.join("\n")}\n`);
};

export const appendStepSummary = (line: string): void => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};
