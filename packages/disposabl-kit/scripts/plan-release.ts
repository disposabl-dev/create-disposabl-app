import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appendGithubOutput, RUNTIME_PATTERN, runGit, sha256 } from "./_util";

export type NativePlatform = "android" | "ios" | "macos";
export type MobilePlatform = "android" | "ios";
export type PlatformStrategy = "skip" | "ota-only" | "native-and-ota" | "native-only";

export type ProjectConfig = {
  name: string; id: string; androidId?: string; macosId?: string; version?: string; scheme: string;
  icon?: string; iconBackgroundColor?: string; orientation?: string; features?: string[]; platforms?: string[];
  updates?: { runtimeVersion?: string; retire?: string[] };
};
export type PlatformDecision = { platform: NativePlatform; strategy: PlatformStrategy; reason: string; baseCommit?: string; nativeBaseCommit?: string };
export type ReleasePlan = {
  native: NativePlatform[]; nativeRequired: NativePlatform[]; nativeFallback: NativePlatform[];
  mobile: MobilePlatform[]; otaPlatforms: MobilePlatform[];
  /** @deprecated Equals `otaPlatforms`. */
  otaFirst: MobilePlatform[];
  /** @deprecated Always empty — OTA runs in parallel with native. */
  otaPostNative: MobilePlatform[];
  skipped: NativePlatform[]; runtime?: string; decisions: PlatformDecision[];
};
export type PlanReleaseOptions = {
  cwd?: string; project?: ProjectConfig; siteUrl?: string; publicKey?: string;
  signAndroid?: boolean; forceNative?: boolean; headRef?: string; fetchImpl?: typeof fetch;
};

export const NATIVE_BASELINE_REF_PREFIX = "refs/notes/disposabl-native-baseline-";

const NATIVE_PLATFORMS: readonly NativePlatform[] = ["android", "ios", "macos"];
const SHA_RE = /^[0-9a-f]{40}$/i;
const PLATFORM_FILE_RE = /\.(ios|android|macos|web)\.(?:[cm]?[jt]sx?|css|json)$/i;
const ANDROID_NATIVE_EXT_RE = /\.(?:kt|d\.kt\.ts|java|aidl|gradle(?:\.kts)?|pro)$/i;
const APPLE_NATIVE_EXT_RE = /\.(?:swift|d\.swift\.ts|mm?|h|pch|storyboard|xib|xcassets|entitlements|plist)$/i;
const IOS_DELIVERY_FILES = new Set([".github/scripts/NotificationService.swift", ".github/scripts/notification-extension.mjs", ".github/scripts/deliver-testflight.mjs"]);
const SHARED_NATIVE_FILES = new Set(["apps/app/public/app-icon.png", "apps/app/public/app-icon.svg", "apps/app/one.config.ts", "packages/disposabl-kit/one.ts"]);
const FRONTEND_SKIP_PREFIXES = [
  "packages/backend/", "packages/disposabl-kit/server/", "packages/disposabl-kit/scripts/",
  "packages/disposabl-kit/tests/", "packages/disposabl-kit/docs/", "packages/disposabl-kit/macos/",
  "packages/cli/", "packages/create-disposabl-app/", ".agents/", ".github/", "docs/", "blog/", "scripts/",
  "apps/app/tests/", "apps/app/native/",
];
const KIT_FRONTEND_FILES = new Set(["packages/disposabl-kit/features.ts", "payments.ts", "packages/disposabl-kit/payments.ts", "packages/disposabl-kit/routes.ts", "packages/disposabl-kit/one.ts"]);
const WEB_PUBLIC_PREFIXES = ["apps/app/public/docs/", "apps/app/public/blog/", "apps/app/public/changelog", "apps/app/public/openapi", "apps/app/public/llms", "apps/app/public/sitemap"];

const MANIFEST_NATIVE_FIELDS: readonly [string, (p: ProjectConfig) => unknown, boolean?][] = [
  ["name", (p) => p.name],
  ["scheme", (p) => p.scheme],
  ["version", (p) => p.version ?? null],
  ["icon", (p) => p.icon ?? null],
  ["iconBackgroundColor", (p) => p.iconBackgroundColor ?? null],
  ["orientation", (p) => p.orientation ?? "default", true],
  ["features.notifications", (p) => Boolean(p.features?.includes("notifications")), true],
  ["features.payments", (p) => Array.isArray(p.features) && p.features.includes("payments"), true],
  ["updates.runtimeVersion", (p) => p.updates?.runtimeVersion ?? null, true],
];

const parseJsonSafe = <T>(text: string): { ok: true; data: T } | { ok: false } => {
  try { return { ok: true, data: JSON.parse(text) as T }; } catch { return { ok: false }; }
};

function workflowOneVersion(text: string): { ok: true; version: string | null } | { ok: false } {
  try {
    const raw = (Bun.YAML.parse(text) as { env?: Record<string, unknown> } | null)?.env?.ONE_VERSION;
    return { ok: true, version: typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : null };
  } catch { return { ok: false }; }
}

function packageOneVersion(text: string): { ok: true; version: string | null } | { ok: false } {
  const p = parseJsonSafe<{ devDependencies?: Record<string, unknown>; dependencies?: Record<string, unknown> }>(text);
  if (!p.ok) return p;
  const spec = p.data?.devDependencies?.one ?? p.data?.dependencies?.one;
  return { ok: true, version: typeof spec === "string" ? spec.trim() : null };
}

const packageDepsFingerprint = (text: string) => {
  const p = parseJsonSafe<{ dependencies?: unknown; peerDependencies?: unknown }>(text);
  return p.ok ? JSON.stringify({ dependencies: p.data?.dependencies ?? null, peerDependencies: p.data?.peerDependencies ?? null }) : null;
};

const formatTriggers = (t: string[]) => (t.length <= 5 ? t.join(", ") : `${t.slice(0, 5).join(", ")} (+${t.length - 5} more)`);

function getFilePlatformScope(file: string): "ios" | "android" | "macos" | "web" | "shared" {
  const m = PLATFORM_FILE_RE.exec(file);
  if (m) return m[1]!.toLowerCase() as "ios" | "android" | "macos" | "web";
  if (file === "apps/app/routes/_desktop.ts" || file === "apps/app/routes/_commands.ts") return "macos";
  return file === "apps/app/public/robots.txt" || WEB_PUBLIC_PREFIXES.some((p) => file.startsWith(p)) ? "web" : "shared";
}

function nativeSourcePlatforms(file: string, readFile?: (path: string) => string | null): NativePlatform[] {
  for (const p of NATIVE_PLATFORMS) if (file.startsWith(`apps/app/native/${p}/`)) return [p];
  const name = file.split("/").pop() ?? file;
  if (ANDROID_NATIVE_EXT_RE.test(name) || name === "AndroidManifest.xml") return ["android"];
  const parts = file.split("/");
  if (readFile && parts.length >= 5 && parts[0] === "apps" && parts[1] === "app" && parts[2] === "native") {
    const text = readFile(`apps/app/native/${parts[3]}/Package.swift`);
    if (text) {
      const hasMac = /\.macOS\s*\(/i.test(text), hasIos = /\.iOS\s*\(/i.test(text);
      if (hasMac || hasIos) return [...(hasIos ? (["ios"] as const) : []), ...(hasMac ? (["macos"] as const) : [])];
    }
  }
  return APPLE_NATIVE_EXT_RE.test(name) || name === "Package.swift" ? ["ios", "macos"] : ["android", "ios", "macos"];
}

export function detectNativeChanges(options: {
  platform: NativePlatform; changedFiles: string[]; baseManifestText?: string | null; headProject: ProjectConfig;
  basePackageText?: string | null; headPackageText?: string | null; baseWorkflowText?: string | null;
  headWorkflowText?: string | null; readFile?: (path: string) => string | null;
}): string[] {
  const { platform, changedFiles, baseManifestText, headProject, basePackageText, headPackageText, baseWorkflowText, headWorkflowText, readFile } = options;
  const triggers: string[] = [];
  const add = (item: string) => { if (!triggers.includes(item)) triggers.push(item); };

  for (const file of changedFiles) {
    if (platform === "ios" && IOS_DELIVERY_FILES.has(file)) { add(file); continue; }
    if (file.startsWith("apps/app/native/") || (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file))) {
      if (nativeSourcePlatforms(file, readFile).includes(platform)) add(file);
      continue;
    }
    if (file.startsWith("packages/disposabl-kit/macos/")) { if (platform === "macos") add(file); continue; }
    if (SHARED_NATIVE_FILES.has(file)) { add(file); continue; }
    if (file === "disposabl.json") {
      const parsed = baseManifestText ? parseJsonSafe<ProjectConfig>(baseManifestText) : null;
      if (!parsed?.ok) { add("disposabl.json"); continue; }
      const base = parsed.data;
      const pid = (p: ProjectConfig) => (platform === "android" ? p.androidId ?? p.id : platform === "macos" ? p.macosId ?? p.id : p.id);
      if (pid(base) !== pid(headProject)) add(`disposabl.json (${platform === "android" ? "androidId" : platform === "macos" ? "macosId" : "id"})`);
      for (const [label, get, mobileOnly] of MANIFEST_NATIVE_FIELDS) {
        if ((!mobileOnly || platform !== "macos") && get(base) !== get(headProject)) add(`disposabl.json (${label})`);
      }
      if (!Array.isArray(base.platforms) || !base.platforms.includes(platform)) add(`disposabl.json (added ${platform})`);
      continue;
    }
    if (file === "package.json") {
      const b = basePackageText ? packageOneVersion(basePackageText) : null;
      const h = headPackageText ? packageOneVersion(headPackageText) : null;
      if (!b?.ok || !h?.ok || b.version !== h.version) add("package.json (one)");
      continue;
    }
    if (file === ".github/workflows/pipeline.yml" && baseWorkflowText && headWorkflowText) {
      const b = workflowOneVersion(baseWorkflowText), h = workflowOneVersion(headWorkflowText);
      if (b.ok && h.ok && b.version && h.version && b.version !== h.version) add(".github/workflows/pipeline.yml (ONE_VERSION)");
    }
  }
  return triggers;
}

export function detectFrontendChanges(options: {
  platform: NativePlatform; changedFiles: string[]; baseAppPackageText?: string | null;
  headAppPackageText?: string | null; baseManifestText?: string | null; headProject: ProjectConfig;
}): string[] {
  const { platform, changedFiles, baseAppPackageText, headAppPackageText, baseManifestText, headProject } = options;
  const triggers: string[] = [];
  const add = (item: string) => { if (!triggers.includes(item)) triggers.push(item); };

  for (const file of changedFiles) {
    if (
      FRONTEND_SKIP_PREFIXES.some((p) => file.startsWith(p)) ||
      (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file)) ||
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) || /\.md$/i.test(file)
    ) continue;
    if (file === "apps/app/package.json") {
      const b = baseAppPackageText ? packageDepsFingerprint(baseAppPackageText) : null;
      const h = headAppPackageText ? packageDepsFingerprint(headAppPackageText) : null;
      if (!baseAppPackageText || !headAppPackageText) add(file);
      else if (!b || !h || b !== h) add("apps/app/package.json (dependencies)");
      continue;
    }
    if (file.startsWith("apps/app/") || file.startsWith("packages/disposabl-kit/client/")) {
      const scope = getFilePlatformScope(file);
      if (scope === "shared" || scope === platform) add(file);
      continue;
    }
    if (KIT_FRONTEND_FILES.has(file)) { add(file); continue; }
    if (file === "disposabl.json") {
      const parsed = baseManifestText ? parseJsonSafe<ProjectConfig>(baseManifestText) : null;
      if (!parsed?.ok) { add("disposabl.json"); continue; }
      const b = parsed.data;
      if (b.name !== headProject.name || b.scheme !== headProject.scheme || JSON.stringify(b.features ?? []) !== JSON.stringify(headProject.features ?? []) || (b.version ?? null) !== (headProject.version ?? null)) {
        add("disposabl.json");
      }
    }
  }
  return triggers;
}

async function fetchWithRetry(fetchImpl: typeof fetch, url: string): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (res.status >= 500 && i === 0) continue;
      return res;
    } catch (e) { lastError = e; }
  }
  throw lastError;
}

async function probeLiveManifest(opts: {
  platform: MobilePlatform; runtime: string; projectId: string; siteUrl: string; publicKey: string; fetchImpl: typeof fetch;
}): Promise<{ ok: true; baseCommit: string } | { ok: false; reason: string }> {
  const { platform, runtime, projectId, siteUrl, publicKey, fetchImpl } = opts;
  const base = `${siteUrl.replace(/\/$/, "")}/ota/${platform}/${runtime}`;
  let manifestRes: Response;
  try { manifestRes = await fetchWithRetry(fetchImpl, `${base}/manifest.json`); }
  catch (e) { return { ok: false, reason: `Could not probe live OTA manifest (${e instanceof Error ? e.message : String(e)})` }; }
  if (manifestRes.status === 404) return { ok: false, reason: `No live OTA manifest for ${platform}/${runtime} (first deploy, new platform, or runtimeVersion bump)` };
  if (!manifestRes.ok) return { ok: false, reason: `Live OTA manifest probe returned HTTP ${manifestRes.status} for ${platform}/${runtime}` };

  const manifestBytes = new Uint8Array(await manifestRes.arrayBuffer());
  const parsed = parseJsonSafe<Record<string, unknown>>(Buffer.from(manifestBytes).toString("utf8"));
  if (!parsed.ok) return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} is not valid JSON` };
  const m = parsed.data;
  const appId = platform === "android" ? m.applicationId : m.bundleIdentifier;
  if (m.runtimeVersion !== runtime || m.format !== `one-${platform}-source-v1` || appId !== projectId) {
    return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} does not match current app ID or runtime` };
  }

  let sigRes: Response;
  try { sigRes = await fetchWithRetry(fetchImpl, `${base}/assets/${sha256(manifestBytes, "base64url")}.sig`); }
  catch (e) { return { ok: false, reason: `Could not fetch live OTA signature (${e instanceof Error ? e.message : String(e)})` }; }
  if (!sigRes.ok) return { ok: false, reason: `Missing detached signature for live ${platform}/${runtime} manifest (HTTP ${sigRes.status})` };
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64"), "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, new Uint8Array(await sigRes.arrayBuffer()), manifestBytes))) {
      return { ok: false, reason: `OTA signing key changed vs deployed ${platform}/${runtime} manifest` };
    }
  } catch { return { ok: false, reason: `Could not verify live ${platform}/${runtime} manifest signature with current OTA key` }; }

  const baseCommit = typeof (m.metadata as { gitCommit?: unknown } | undefined)?.gitCommit === "string"
    ? (m.metadata as { gitCommit: string }).gitCommit : "";
  return SHA_RE.test(baseCommit) ? { ok: true, baseCommit } : { ok: false, reason: `Live ${platform}/${runtime} manifest has no valid gitCommit metadata` };
}

async function probeMacosBaseline(siteUrl: string | undefined, fetchImpl: typeof fetch): Promise<string | null> {
  if (!siteUrl) return null;
  try {
    const res = await fetchWithRetry(fetchImpl, `${siteUrl.replace(/\/$/, "")}/updates/macos/release-meta.json`);
    if (!res.ok) return null;
    const data = (await res.json()) as { gitCommit?: unknown } | null;
    return typeof data?.gitCommit === "string" && SHA_RE.test(data.gitCommit) ? data.gitCommit : null;
  } catch { return null; }
}

export async function planRelease(options: PlanReleaseOptions = {}): Promise<ReleasePlan> {
  const cwd = options.cwd ?? process.cwd();
  const project = options.project ?? (JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headRef = options.headRef ?? "HEAD";
  const native = NATIVE_PLATFORMS.filter((p) => Array.isArray(project.platforms) && project.platforms.includes(p));
  const runtimeRaw = project.updates?.runtimeVersion;
  const runtime = typeof runtimeRaw === "string" && RUNTIME_PATTERN.test(runtimeRaw) ? runtimeRaw : undefined;

  const decisions: PlatformDecision[] = [], nativeRequired: NativePlatform[] = [], nativeFallback: NativePlatform[] = [];
  const mobile: MobilePlatform[] = [], otaPlatforms: MobilePlatform[] = [], skipped: NativePlatform[] = [];

  const readOpt = (rel: string) => { const p = join(cwd, rel); return existsSync(p) ? readFileSync(p, "utf8") : null; };
  const headPackageText = readOpt("package.json"), headAppPackageText = readOpt("apps/app/package.json"), headWorkflowText = readOpt(".github/workflows/pipeline.yml");
  const diffCache = new Map<string, { ok: boolean; files: string[] }>(), fileCache = new Map<string, string | null>();

  const getChangedFiles = (base: string) => {
    const hit = diffCache.get(base);
    if (hit) return hit;
    if (!runGit(cwd, ["cat-file", "-e", `${base}^{commit}`]).ok) { const r = { ok: false, files: [] as string[] }; diffCache.set(base, r); return r; }
    const diff = runGit(cwd, ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", base, headRef]);
    const r = { ok: diff.ok, files: diff.ok ? diff.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [] };
    diffCache.set(base, r);
    return r;
  };
  const getFileAt = (commit: string, rel: string) => {
    const key = `${commit}:${rel}`;
    if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const shown = runGit(cwd, ["show", `${commit}:${rel}`]);
    const val = shown.ok ? shown.stdout : null;
    fileCache.set(key, val);
    return val;
  };
  const readHeadFile = (rel: string) => {
    const key = `HEAD:${rel}`;
    if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const val = readOpt(rel) ?? getFileAt(headRef, rel);
    fileCache.set(key, val);
    return val;
  };
  const classify = (platform: NativePlatform, nativeBase: string, otaBase = nativeBase) => {
    const nDiff = getChangedFiles(nativeBase), oDiff = otaBase === nativeBase ? nDiff : getChangedFiles(otaBase);
    if (!nDiff.ok || !oDiff.ok) return { ok: false as const, missing: !nDiff.ok ? nativeBase : otaBase };
    const at = (base: string, files: string[], rel: string) => (files.includes(rel) ? getFileAt(base, rel) : null);
    return {
      ok: true as const,
      nativeTriggers: detectNativeChanges({
        platform, changedFiles: nDiff.files, headProject: project, headPackageText, headWorkflowText, readFile: readHeadFile,
        baseManifestText: at(nativeBase, nDiff.files, "disposabl.json"),
        basePackageText: at(nativeBase, nDiff.files, "package.json"),
        baseWorkflowText: at(nativeBase, nDiff.files, ".github/workflows/pipeline.yml"),
      }),
      frontendTriggers: detectFrontendChanges({
        platform, changedFiles: oDiff.files, headProject: project, headAppPackageText,
        baseAppPackageText: at(otaBase, oDiff.files, "apps/app/package.json"),
        baseManifestText: at(otaBase, oDiff.files, "disposabl.json"),
      }),
    };
  };
  const push = (d: PlatformDecision) => {
    decisions.push(d);
    if (d.strategy === "skip") skipped.push(d.platform);
    else if (d.strategy === "native-only") nativeRequired.push(d.platform);
    else if (d.strategy === "native-and-ota") { nativeRequired.push(d.platform); otaPlatforms.push(d.platform as MobilePlatform); }
    else { otaPlatforms.push(d.platform as MobilePlatform); nativeFallback.push(d.platform); }
  };

  for (const platform of native) {
    const refRes = runGit(cwd, ["rev-parse", "--verify", `${NATIVE_BASELINE_REF_PREFIX}${platform}^{commit}`]);
    const gitNativeBase = refRes.ok && SHA_RE.test(refRes.stdout.trim()) ? refRes.stdout.trim() : null;

    if (platform === "macos") {
      if (options.forceNative) { push({ platform, strategy: "native-only", reason: "Native build forced via workflow_dispatch" }); continue; }
      const macBase = gitNativeBase ?? (await probeMacosBaseline(options.siteUrl, fetchImpl));
      if (!macBase) { push({ platform, strategy: "native-only", reason: "No macOS release baseline yet (first build or baseline missing)" }); continue; }
      const short = macBase.slice(0, 7), res = classify("macos", macBase);
      if (!res.ok) { push({ platform, strategy: "native-only", reason: `macOS baseline commit ${short} not found in git history`, nativeBaseCommit: macBase }); continue; }
      const all = [...new Set([...res.nativeTriggers, ...res.frontendTriggers])];
      push(all.length === 0
        ? { platform, strategy: "skip", reason: `No macOS or frontend changes since ${short} (backend/docs/web-only change)`, baseCommit: macBase, nativeBaseCommit: macBase }
        : { platform, strategy: "native-only", reason: `macOS app changes since ${short}: ${formatTriggers(all)}`, baseCommit: macBase, nativeBaseCommit: macBase });
      continue;
    }

    const otaSupported = Boolean(runtime) && Boolean(options.publicKey) && !(platform === "android" && !options.signAndroid);
    if (!otaSupported) {
      if (!options.forceNative && gitNativeBase) {
        const res = classify(platform, gitNativeBase);
        if (res.ok && !res.nativeTriggers.length && !res.frontendTriggers.length) {
          push({ platform, strategy: "skip", reason: `No ${platform} native or frontend changes since ${gitNativeBase.slice(0, 7)}`, baseCommit: gitNativeBase, nativeBaseCommit: gitNativeBase });
          continue;
        }
      }
      const reason = !runtime ? "OTA disabled (updates omitted from disposabl.json)" : platform === "android" && !options.signAndroid ? "Android release signing not configured (debug APKs cannot receive OTA)" : "OTA_SIGNING_KEY_PEM not configured";
      push({ platform, strategy: "native-only", reason });
      continue;
    }

    mobile.push(platform);
    if (options.forceNative) { push({ platform, strategy: "native-and-ota", reason: "Native build forced via workflow_dispatch (OTA runs in parallel)" }); continue; }
    if (!options.siteUrl) { push({ platform, strategy: "native-and-ota", reason: "Production site URL unavailable to verify live OTA baseline" }); continue; }

    const probe = await probeLiveManifest({
      platform, runtime: runtime!, projectId: platform === "android" ? project.androidId ?? project.id : project.id,
      siteUrl: options.siteUrl, publicKey: options.publicKey!, fetchImpl,
    });
    if (!probe.ok) { push({ platform, strategy: "native-and-ota", reason: probe.reason }); continue; }

    const otaBaseCommit = probe.baseCommit, nativeBaseCommit = gitNativeBase ?? otaBaseCommit;
    const res = classify(platform, nativeBaseCommit, otaBaseCommit);
    if (!res.ok) push({ platform, strategy: "native-and-ota", reason: `Deployed commit ${res.missing.slice(0, 7)} not found in git history`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else if (res.nativeTriggers.length) push({ platform, strategy: "native-and-ota", reason: `Native changes since ${nativeBaseCommit.slice(0, 7)}: ${formatTriggers(res.nativeTriggers)} (OTA runs in parallel)`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else if (!res.frontendTriggers.length) push({ platform, strategy: "skip", reason: `No ${platform} native or frontend changes since ${otaBaseCommit.slice(0, 7)} (backend/docs/web-only change)`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else push({ platform, strategy: "ota-only", reason: `Frontend changes since ${otaBaseCommit.slice(0, 7)}: ${formatTriggers(res.frontendTriggers)} (skip native)`, baseCommit: otaBaseCommit, nativeBaseCommit });
  }

  return { native, nativeRequired, nativeFallback, mobile, otaPlatforms, otaFirst: otaPlatforms, otaPostNative: [], skipped, runtime: mobile.length ? runtime : undefined, decisions };
}

export function formatStepSummary(plan: ReleasePlan): string {
  const labels: Record<PlatformStrategy, string> = { skip: "Skip (no frontend/native changes)", "ota-only": "OTA-only (skip native)", "native-and-ota": "Native + OTA (in parallel)", "native-only": "Native build" };
  return ["### Mobile & Native Delivery Plan", "", "| Platform | Strategy | Reason |", "| --- | --- | --- |",
    ...plan.decisions.map(({ platform, strategy, reason }) => `| \`${platform}\` | ${labels[strategy]} | ${reason.replace(/\|/g, "\\|")} |`), ""].join("\n");
}

export const formatGithubOutputs = (plan: ReleasePlan): string => [
  `native_required=${JSON.stringify(plan.nativeRequired)}`, `native_fallback=${JSON.stringify(plan.nativeFallback)}`,
  `ota_platforms=${plan.otaPlatforms.join(" ")}`, `ota_first=${plan.otaPlatforms.join(" ")}`, "ota_post_native=",
].join("\n") + "\n";

if (import.meta.main) {
  const plan = await planRelease({
    cwd: process.cwd(), siteUrl: process.env.CONVEX_SITE_URL || undefined,
    publicKey: process.env.ONE_UPDATES_PUBLIC_KEY || undefined,
    signAndroid: process.env.SIGN_ANDROID === "true", forceNative: process.env.FORCE_NATIVE === "true",
  });
  const outputs = formatGithubOutputs(plan);
  if (process.env.GITHUB_OUTPUT) appendGithubOutput(process.env.GITHUB_OUTPUT, outputs.trimEnd().split("\n"));
  else process.stdout.write(outputs);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatStepSummary(plan));
  for (const d of plan.decisions) console.log(`[${d.platform}] ${d.strategy}: ${d.reason}`);
}
