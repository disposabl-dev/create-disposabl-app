import { createPrivateKey, createPublicKey } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveApp } from "../one";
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
  /** @deprecated Equals `otaPlatforms`. */ otaFirst: MobilePlatform[];
  /** @deprecated Always empty — OTA runs in parallel with native. */ otaPostNative: MobilePlatform[];
  skipped: NativePlatform[]; runtime?: string; nativeDepsHashes?: Partial<Record<NativePlatform, string>>; decisions: PlatformDecision[];
};
export type PlanReleaseOptions = {
  cwd?: string; project?: ProjectConfig; siteUrl?: string; publicKey?: string;
  signAndroid?: boolean; forceNative?: boolean; includeMacosFrontend?: boolean;
  platforms?: readonly NativePlatform[];
  headRef?: string; fetchImpl?: typeof fetch; retryDelaysMs?: readonly number[];
};

export const NATIVE_BASELINE_REF_PREFIX = "refs/notes/disposabl-native-baseline-";

const NATIVE_PLATFORMS: readonly NativePlatform[] = ["android", "ios", "macos"];
const SHA_RE = /^[0-9a-f]{40}$/i;
const PLATFORM_FILE_RE = /\.(ios|android|macos|web)\.(?:[cm]?[jt]sx?|css|json)$/i;
const ANDROID_NATIVE_EXT_RE = /\.(?:kt|d\.kt\.ts|java|aidl|gradle(?:\.kts)?|pro)$/i;
const APPLE_NATIVE_EXT_RE = /\.(?:swift|d\.swift\.ts|mm?|h|pch|storyboard|xib|xcassets|entitlements|plist)$/i;
const IOS_DELIVER_FILES = new Set(["packages/disposabl-kit/scripts/deliver-ios.ts", ".github/scripts/deliver-testflight.mjs"]);
const IOS_NOTIFICATION_EXT_FILES = new Set([
  ".github/scripts/NotificationService.swift", ".github/scripts/notification-extension.mjs",
  "packages/disposabl-kit/scripts/NotificationService.swift", "packages/disposabl-kit/scripts/notification-extension.ts",
]);
const isMacosTagRef = (ref?: string, refName?: string) =>
  Boolean(ref?.startsWith("refs/tags/macos-v") || refName?.startsWith("macos-v"));
const extractDeliverIosStampPy = (source: string | null | undefined) =>
  source ? /const STAMP_PY\s*=\s*`([\s\S]*?)`;/.exec(source)?.[1] ?? null : null;
const SHARED_NATIVE_FILES = new Set(["apps/app/public/app-icon.png", "apps/app/public/app-icon.svg"]);
const FRONTEND_SKIP_PREFIXES = [
  "packages/backend/", "packages/disposabl-kit/server/", "packages/disposabl-kit/scripts/",
  "packages/disposabl-kit/tests/", "packages/disposabl-kit/docs/", "packages/disposabl-kit/macos/",
  "packages/disposabl-kit/cli/", "packages/cli/", "packages/create-disposabl-app/",
  ".agents/", ".github/", "docs/", "blog/", "scripts/", "apps/app/tests/", "apps/app/native/",
];
const KIT_FRONTEND_FILES = new Set(["packages/disposabl-kit/features.ts", "payments.ts", "packages/disposabl-kit/payments.ts", "packages/disposabl-kit/routes.ts", "packages/disposabl-kit/styles.css"]);
const WEB_PUBLIC_RE = /^apps\/app\/public\/(?:robots\.txt|docs\/|blog\/|changelog|openapi|llms|sitemap|favicon[^/]*|og(?:[^/]*|\/.*)|manifest\.webmanifest|apple-touch-icon[^/]*|images\/web\/)/i;
const TS_TRANSPILER = new Bun.Transpiler({ loader: "ts" });

const MANIFEST_NATIVE_FIELDS: readonly [string, (p: ProjectConfig) => unknown, "all" | "mobile" | "android"][] = [
  ["name", (p) => p.name, "all"], ["scheme", (p) => p.scheme, "all"], ["version", (p) => p.version ?? null, "all"],
  ["icon", (p) => p.icon ?? null, "all"], ["iconBackgroundColor", (p) => p.iconBackgroundColor ?? null, "all"],
  ["orientation", (p) => p.orientation ?? "default", "mobile"],
  ["features.notifications", (p) => Boolean(p.features?.includes("notifications")), "mobile"],
  ["features.payments", (p) => Boolean(p.features?.includes("payments")), "android"],
  ["updates.runtimeVersion", (p) => p.updates?.runtimeVersion ?? null, "mobile"],
];

const parseJsonSafe = <T>(text: string): { ok: true; data: T } | { ok: false } => {
  try { return { ok: true, data: JSON.parse(text) as T }; } catch { return { ok: false }; }
};
const workflowEnv = (text: string): { ok: true; oneVersion: string | null; apnsEnv: string | null } | { ok: false } => {
  try {
    const env = (Bun.YAML.parse(text) as { env?: Record<string, unknown> } | null)?.env;
    const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : null);
    return { ok: true, oneVersion: str(env?.ONE_VERSION), apnsEnv: str(env?.DISPOSABL_APNS_ENV) };
  } catch { return { ok: false }; }
};
const packageOneVersion = (text: string): { ok: true; version: string | null } | { ok: false } => {
  const p = parseJsonSafe<{ devDependencies?: Record<string, unknown>; dependencies?: Record<string, unknown> }>(text);
  if (!p.ok) return p;
  const spec = p.data?.devDependencies?.one ?? p.data?.dependencies?.one;
  return { ok: true, version: typeof spec === "string" ? spec.trim() : null };
};
const packageDepsFingerprint = (text: string) => {
  const p = parseJsonSafe<{ dependencies?: unknown; peerDependencies?: unknown }>(text);
  return p.ok ? JSON.stringify({ dependencies: p.data?.dependencies ?? null, peerDependencies: p.data?.peerDependencies ?? null }) : null;
};
const formatTriggers = (t: string[]) => (t.length <= 5 ? t.join(", ") : `${t.slice(0, 5).join(", ")} (+${t.length - 5} more)`);

export function getFilePlatformScope(file: string): "ios" | "android" | "macos" | "web" | "shared" {
  const m = PLATFORM_FILE_RE.exec(file);
  if (m) return m[1]!.toLowerCase() as "ios" | "android" | "macos" | "web";
  if (file === "apps/app/routes/_desktop.ts" || file === "apps/app/routes/_commands.ts") return "macos";
  return WEB_PUBLIC_RE.test(file) ? "web" : "shared";
}

const stableStringify = (v: unknown): string => JSON.stringify(v, (_, x) => (typeof x === "function" ? x.toString() : x));

const resolveProjectIconPath = (icon: string | undefined): string | null => {
  if (!icon?.trim()) return null;
  const norm = icon.trim().replace(/^\.\//, "");
  return norm.startsWith("apps/app/") ? norm : `apps/app/${norm}`;
};

function pickNativeSubtree(options: Record<string, any> | null | undefined, platform: NativePlatform) {
  if (!options || typeof options !== "object") return null;
  const { web: _web, build: _build, native, ...rest } = options;
  let filteredNative = native ?? null;
  if (native && typeof native === "object") {
    const nApp = native.app;
    if (nApp && typeof nApp === "object") {
      const { ios, android, orientation, notifications, updates, ...sharedApp } = nApp;
      filteredNative = {
        ...native,
        app: {
          ...sharedApp,
          ...(platform === "macos" ? {} : { orientation: orientation ?? null, notifications: notifications ?? null, updates: updates ?? null }),
          ...(platform === "android" ? { android: android ?? null } : { ios: ios ?? null }),
        },
      };
    }
  }
  return { ...rest, native: filteredNative };
}

function evalResolveAppFromOneTs(source: string, project: ProjectConfig, platform: NativePlatform): { subtree: unknown; paymentsBody: string } | null {
  try {
    const js = TS_TRANSPILER.transformSync(source);
    const imports = TS_TRANSPILER.scanImports(source);
    if (imports.some((i) => i.path !== "node:fs" && i.path !== "node:path")) return null;
    const body = js
      .replace(/^\s*import\s+[\s\S]*?from\s+["']node:(?:fs|path)["'];?/gm, "")
      .replace(/\bimport\.meta\b/g, "({ dir: '' })")
      .replace(/\bexport\s+function\b/g, "function");
    const noop = () => {};
    const prevEnv = { DISPOSABL_MACOS_BUILD: process.env.DISPOSABL_MACOS_BUILD, ONE_PLATFORM: process.env.ONE_PLATFORM, CONVEX_SITE_URL: process.env.CONVEX_SITE_URL, ONE_UPDATES_PUBLIC_KEY: process.env.ONE_UPDATES_PUBLIC_KEY, DISPOSABL_GOOGLE_SERVICES_FILE: process.env.DISPOSABL_GOOGLE_SERVICES_FILE, DISPOSABL_APNS_ENV: process.env.DISPOSABL_APNS_ENV };
    Object.assign(process.env, { DISPOSABL_MACOS_BUILD: platform === "macos" ? "1" : "", ONE_PLATFORM: platform, CONVEX_SITE_URL: "https://example.convex.site", ONE_UPDATES_PUBLIC_KEY: "test", DISPOSABL_GOOGLE_SERVICES_FILE: "google-services.json", DISPOSABL_APNS_ENV: "production" });
    try {
      const fn = new Function("existsSync", "mkdirSync", "readFileSync", "renameSync", "rmSync", "writeFileSync", "join", `${body}\nreturn { resolveApp, configurePayments };`);
      const mod = fn(() => false, noop, () => "", noop, noop, noop, (...p: string[]) => p.join("/")) as { resolveApp?: (p: ProjectConfig) => { options: Record<string, any> }; configurePayments?: unknown };
      if (typeof mod?.resolveApp !== "function") return null;
      return { subtree: pickNativeSubtree(mod.resolveApp(project).options, platform), paymentsBody: typeof mod.configurePayments === "function" ? mod.configurePayments.toString().replace(/\s+/g, " ") : "" };
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  } catch { return null; }
}

function evalOneConfig(source: string, project: ProjectConfig, platform: NativePlatform): Record<string, any> | null {
  try {
    const js = TS_TRANSPILER.transformSync(source);
    const imports = TS_TRANSPILER.scanImports(js);
    if (imports.some((i) => i.path !== "@disposabl/kit/one" && !i.path.endsWith("disposabl.json"))) return null;
    const projVar = /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+["'][^"']*disposabl\.json["']/m.exec(js)?.[1] ?? "project";
    const stripped = js
      .replace(/^\s*import\s+[\s\S]*?from\s+["'](?:@disposabl\/kit\/one|[^"']*disposabl\.json)["'];?/gm, "")
      .replace(/\bimport\.meta\b/g, "({ dir: '' })")
      .replace(/\bexport\s+default\b/, "return ");
    const prevEnv = { DISPOSABL_MACOS_BUILD: process.env.DISPOSABL_MACOS_BUILD, ONE_PLATFORM: process.env.ONE_PLATFORM, CONVEX_SITE_URL: process.env.CONVEX_SITE_URL, ONE_UPDATES_PUBLIC_KEY: process.env.ONE_UPDATES_PUBLIC_KEY, DISPOSABL_GOOGLE_SERVICES_FILE: process.env.DISPOSABL_GOOGLE_SERVICES_FILE, DISPOSABL_APNS_ENV: process.env.DISPOSABL_APNS_ENV };
    Object.assign(process.env, { DISPOSABL_MACOS_BUILD: platform === "macos" ? "1" : "", ONE_PLATFORM: platform, CONVEX_SITE_URL: "https://example.convex.site", ONE_UPDATES_PUBLIC_KEY: "test", DISPOSABL_GOOGLE_SERVICES_FILE: "google-services.json", DISPOSABL_APNS_ENV: "production" });
    try {
      const fn = new Function("resolveApp", "configurePayments", projVar, stripped);
      const out = fn(resolveApp, () => ({}), project) as Record<string, any>;
      return out && typeof out === "object" ? out : null;
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  } catch { return null; }
}

export function extractKitLockVersion(lockText: string | null | undefined): string | null {
  if (!lockText) return null;
  return /"@disposabl\/kit"\s*:\s*\[\s*"@disposabl\/kit@([^"]+)"/.exec(lockText)?.[1]
    ?? /"@disposabl\/kit@([^"]+)"/.exec(lockText)?.[1] ?? null;
}

export function computeNativeDepsHash(cwd: string, platform: NativePlatform, project: ProjectConfig): string | null {
  const readKit = (rel: string) => {
    for (const base of ["packages/disposabl-kit", "node_modules/@disposabl/kit"]) {
      const p = join(cwd, base, rel);
      if (existsSync(p)) return readFileSync(p, "utf8");
    }
    return null;
  };
  const parts: string[] = [];
  const oneTs = readKit("one.ts");
  if (oneTs) {
    const evaluated = evalResolveAppFromOneTs(oneTs, project, platform);
    if (evaluated) {
      parts.push(`one.ts:subtree:${stableStringify(evaluated.subtree)}`);
      if (platform === "android" && project.features?.includes("payments")) parts.push(`one.ts:payments:${evaluated.paymentsBody}`);
    } else {
      parts.push(`one.ts:raw:${oneTs}`);
    }
  }
  if (platform === "android" && project.features?.includes("payments")) {
    const kt = readKit("client/payments/PlayBilling.kt");
    const billingDep = oneTs ? /com\.android\.billingclient:billing:[^"']+/.exec(oneTs)?.[0] ?? "" : "";
    if (kt) parts.push(`PlayBilling.kt:${kt}`, `billing:${billingDep}`);
  } else if (platform === "ios") {
    const stampPy = extractDeliverIosStampPy(readKit("scripts/deliver-ios.ts"));
    if (stampPy) parts.push(`deliver-ios:STAMP_PY:${stampPy}`);
    if (project.features?.includes("notifications")) {
      const swift = readKit("scripts/NotificationService.swift") ?? (existsSync(join(cwd, ".github/scripts/NotificationService.swift")) ? readFileSync(join(cwd, ".github/scripts/NotificationService.swift"), "utf8") : null);
      const ext = readKit("scripts/notification-extension.ts") ?? (existsSync(join(cwd, ".github/scripts/notification-extension.mjs")) ? readFileSync(join(cwd, ".github/scripts/notification-extension.mjs"), "utf8") : null);
      if (swift) parts.push(`NotificationService.swift:${swift}`);
      if (ext) parts.push(`notification-extension:${ext}`);
    }
  } else if (platform === "macos") {
    const menu = readKit("macos/AppMenu/Menu.swift"), build = readKit("macos/build.mjs"), appMenu = readKit("macos/app-menu.mjs");
    if (menu) parts.push(`Menu.swift:${menu}`);
    if (build) parts.push(`macos/build.mjs:${build}`);
    if (appMenu) parts.push(`macos/app-menu.mjs:${appMenu}`);
  }
  return parts.length ? sha256(parts.join("\0")).slice(0, 16) : null;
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
  basePackageText?: string | null; headPackageText?: string | null; baseWorkflowText?: string | null; headWorkflowText?: string | null;
  baseOneConfigText?: string | null; headOneConfigText?: string | null; baseOneTsText?: string | null; headOneTsText?: string | null;
  baseLockText?: string | null; headLockText?: string | null; baseNativeDepsHash?: string | null; headNativeDepsHash?: string | null;
  readFile?: (path: string) => string | null;
}): string[] {
  const { platform, changedFiles, baseManifestText, headProject, basePackageText, headPackageText, baseWorkflowText, headWorkflowText, baseOneConfigText, headOneConfigText, baseOneTsText, headOneTsText, baseLockText, headLockText, baseNativeDepsHash, headNativeDepsHash, readFile } = options;
  const triggers: string[] = [];
  const add = (item: string) => { if (!triggers.includes(item)) triggers.push(item); };
  const iconFiles = new Set(SHARED_NATIVE_FILES);
  const headIcon = resolveProjectIconPath(headProject.icon);
  if (headIcon) iconFiles.add(headIcon);

  if (baseNativeDepsHash && headNativeDepsHash && baseNativeDepsHash !== headNativeDepsHash) add("@disposabl/kit (nativeDepsHash changed)");

  for (const file of changedFiles) {
    if (IOS_DELIVER_FILES.has(file)) { if (platform === "ios") add(file); continue; }
    if (IOS_NOTIFICATION_EXT_FILES.has(file)) { if (platform === "ios" && headProject.features?.includes("notifications")) add(file); continue; }
    if (file.startsWith("apps/app/native/") || (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file))) {
      if (nativeSourcePlatforms(file, readFile).includes(platform)) add(file);
      continue;
    }
    if (file.startsWith("packages/disposabl-kit/macos/")) { if (platform === "macos") add(file); continue; }
    if (iconFiles.has(file)) { add(file); continue; }
    if (file === "apps/app/one.config.ts") {
      const b = baseOneConfigText ? evalOneConfig(baseOneConfigText, headProject, platform) : null;
      const h = headOneConfigText ? evalOneConfig(headOneConfigText, headProject, platform) : null;
      if (!b || !h || stableStringify(pickNativeSubtree(b, platform)) !== stableStringify(pickNativeSubtree(h, platform))) add(file);
      continue;
    }
    if (file === "packages/disposabl-kit/one.ts") {
      const b = baseOneTsText ? evalResolveAppFromOneTs(baseOneTsText, headProject, platform) : null;
      const h = headOneTsText ? evalResolveAppFromOneTs(headOneTsText, headProject, platform) : null;
      const paymentsChanged = platform === "android" && headProject.features?.includes("payments") && b?.paymentsBody !== h?.paymentsBody;
      if (!b || !h || stableStringify(b.subtree) !== stableStringify(h.subtree) || paymentsChanged) add(file);
      continue;
    }
    if (file === "bun.lock") {
      const bVer = extractKitLockVersion(baseLockText), hVer = extractKitLockVersion(headLockText);
      if (bVer !== hVer && headNativeDepsHash && !baseNativeDepsHash) add("bun.lock (@disposabl/kit native deps)");
      continue;
    }
    if (file === "disposabl.json") {
      const parsed = baseManifestText ? parseJsonSafe<ProjectConfig>(baseManifestText) : null;
      if (!parsed?.ok) { add("disposabl.json"); continue; }
      const base = parsed.data;
      const pid = (p: ProjectConfig) => (platform === "android" ? p.androidId ?? p.id : platform === "macos" ? p.macosId ?? p.id : p.id);
      if (pid(base) !== pid(headProject)) add(`disposabl.json (${platform === "android" ? "androidId" : platform === "macos" ? "macosId" : "id"})`);
      for (const [label, get, scope] of MANIFEST_NATIVE_FIELDS) {
        const applies = scope === "all" || (scope === "mobile" && platform !== "macos") || (scope === "android" && platform === "android");
        if (applies && get(base) !== get(headProject)) add(`disposabl.json (${label})`);
      }
      if (!Array.isArray(base.platforms) || !base.platforms.includes(platform)) add(`disposabl.json (added ${platform})`);
      continue;
    }
    if (file === "package.json") {
      const b = basePackageText ? packageOneVersion(basePackageText) : null, h = headPackageText ? packageOneVersion(headPackageText) : null;
      if (!b?.ok || !h?.ok || b.version !== h.version) add("package.json (one)");
      continue;
    }
    if (file === ".github/workflows/pipeline.yml" && baseWorkflowText && headWorkflowText) {
      const b = workflowEnv(baseWorkflowText), h = workflowEnv(headWorkflowText);
      if (b.ok && h.ok) {
        if (b.oneVersion && h.oneVersion && b.oneVersion !== h.oneVersion) add(".github/workflows/pipeline.yml (ONE_VERSION)");
        if (platform === "ios" && headProject.features?.includes("notifications") && b.apnsEnv !== h.apnsEnv) add(".github/workflows/pipeline.yml (DISPOSABL_APNS_ENV)");
      }
    }
  }
  return triggers;
}

export function detectFrontendChanges(options: {
  platform: NativePlatform; changedFiles: string[]; baseAppPackageText?: string | null; headAppPackageText?: string | null;
  baseManifestText?: string | null; headProject: ProjectConfig; baseLockText?: string | null; headLockText?: string | null;
  baseOneConfigText?: string | null; headOneConfigText?: string | null;
}): string[] {
  const { platform, changedFiles, baseAppPackageText, headAppPackageText, baseManifestText, headProject, baseLockText, headLockText, baseOneConfigText, headOneConfigText } = options;
  const triggers: string[] = [];
  const add = (item: string) => { if (!triggers.includes(item)) triggers.push(item); };

  for (const file of changedFiles) {
    if (FRONTEND_SKIP_PREFIXES.some((p) => file.startsWith(p)) || (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file)) || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) || /\.md$/i.test(file)) continue;
    if (file === "apps/app/one.config.ts") {
      const b = baseOneConfigText ? evalOneConfig(baseOneConfigText, headProject, platform) : null;
      const h = headOneConfigText ? evalOneConfig(headOneConfigText, headProject, platform) : null;
      if (!b || !h || stableStringify({ ...b, web: null }) !== stableStringify({ ...h, web: null })) add(file);
      continue;
    }
    if (file === "apps/app/package.json") {
      const b = baseAppPackageText ? packageDepsFingerprint(baseAppPackageText) : null, h = headAppPackageText ? packageDepsFingerprint(headAppPackageText) : null;
      if (!baseAppPackageText || !headAppPackageText) add(file);
      else if (!b || !h || b !== h) add("apps/app/package.json (dependencies)");
      continue;
    }
    if (file === "bun.lock") {
      if (extractKitLockVersion(baseLockText) !== extractKitLockVersion(headLockText)) add("bun.lock (@disposabl/kit)");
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
      if (b.name !== headProject.name || b.scheme !== headProject.scheme || JSON.stringify(b.features ?? []) !== JSON.stringify(headProject.features ?? []) || (b.version ?? null) !== (headProject.version ?? null)) add("disposabl.json");
    }
  }
  return triggers;
}

async function fetchWithRetry(fetchImpl: typeof fetch, url: string, delays: readonly number[] = [250, 750, 1500]): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i <= delays.length; i++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (res.status < 500 || i === delays.length) return res;
    } catch (e) {
      lastError = e;
      if (i === delays.length) throw lastError;
    }
    await new Promise((r) => setTimeout(r, delays[i]!));
  }
  throw lastError;
}

async function probeLiveManifest(opts: {
  platform: MobilePlatform; runtime: string; projectId: string; siteUrl: string; publicKey: string; fetchImpl: typeof fetch; retryDelays?: readonly number[];
}): Promise<{ ok: true; baseCommit: string; nativeDepsHash?: string } | { ok: false; reason: string }> {
  const { platform, runtime, projectId, siteUrl, publicKey, fetchImpl, retryDelays } = opts;
  const base = `${siteUrl.replace(/\/$/, "")}/ota/${platform}/${runtime}`;
  const manifestRes = await fetchWithRetry(fetchImpl, `${base}/manifest.json`, retryDelays);
  if (manifestRes.status === 404) return { ok: false, reason: `No live OTA manifest for ${platform}/${runtime} (first deploy, new platform, or runtimeVersion bump)` };
  if (manifestRes.status >= 500) throw new Error(`Live OTA manifest probe returned HTTP ${manifestRes.status} for ${platform}/${runtime}`);
  if (!manifestRes.ok) return { ok: false, reason: `Live OTA manifest probe returned HTTP ${manifestRes.status} for ${platform}/${runtime}` };

  const manifestBytes = new Uint8Array(await manifestRes.arrayBuffer());
  const parsed = parseJsonSafe<Record<string, unknown>>(Buffer.from(manifestBytes).toString("utf8"));
  if (!parsed.ok) return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} is not valid JSON` };
  const m = parsed.data, appId = platform === "android" ? m.applicationId : m.bundleIdentifier;
  if (m.runtimeVersion !== runtime || m.format !== `one-${platform}-source-v1` || appId !== projectId) {
    return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} does not match current app ID or runtime` };
  }

  const sigRes = await fetchWithRetry(fetchImpl, `${base}/assets/${sha256(manifestBytes, "base64url")}.sig`, retryDelays);
  if (sigRes.status >= 500) throw new Error(`Live OTA signature probe returned HTTP ${sigRes.status} for ${platform}/${runtime}`);
  if (!sigRes.ok) return { ok: false, reason: `Missing detached signature for live ${platform}/${runtime} manifest (HTTP ${sigRes.status})` };
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64"), "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, new Uint8Array(await sigRes.arrayBuffer()), manifestBytes))) {
      return { ok: false, reason: `OTA signing key changed vs deployed ${platform}/${runtime} manifest` };
    }
  } catch { return { ok: false, reason: `Could not verify live ${platform}/${runtime} manifest signature with current OTA key` }; }

  const meta = m.metadata as { gitCommit?: unknown; nativeDepsHash?: unknown } | undefined;
  const baseCommit = typeof meta?.gitCommit === "string" ? meta.gitCommit : "";
  const nativeDepsHash = typeof meta?.nativeDepsHash === "string" && meta.nativeDepsHash ? meta.nativeDepsHash : undefined;
  return SHA_RE.test(baseCommit) ? { ok: true, baseCommit, nativeDepsHash } : { ok: false, reason: `Live ${platform}/${runtime} manifest has no valid gitCommit metadata` };
}

async function probeMacosBaseline(siteUrl: string | undefined, fetchImpl: typeof fetch, retryDelays?: readonly number[]): Promise<{ gitCommit: string; nativeDepsHash?: string } | null> {
  if (!siteUrl) return null;
  const res = await fetchWithRetry(fetchImpl, `${siteUrl.replace(/\/$/, "")}/updates/macos/release-meta.json`, retryDelays);
  if (res.status === 404) return null;
  if (res.status >= 500) throw new Error(`macOS release-meta.json probe returned HTTP ${res.status}`);
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { gitCommit?: unknown; nativeDepsHash?: unknown } | null;
  if (typeof data?.gitCommit !== "string" || !SHA_RE.test(data.gitCommit)) return null;
  const nativeDepsHash = typeof data.nativeDepsHash === "string" && data.nativeDepsHash ? data.nativeDepsHash : undefined;
  return { gitCommit: data.gitCommit, nativeDepsHash };
}

export async function planRelease(options: PlanReleaseOptions = {}): Promise<ReleasePlan> {
  const cwd = options.cwd ?? process.cwd(), fetchImpl = options.fetchImpl ?? fetch, headRef = options.headRef ?? "HEAD";
  const project = options.project ?? (JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig);
  const allowed = options.platforms ?? (isMacosTagRef(process.env.GITHUB_REF, process.env.GITHUB_REF_NAME) ? (["macos"] as const) : NATIVE_PLATFORMS);
  const native = NATIVE_PLATFORMS.filter((p) => allowed.includes(p) && Array.isArray(project.platforms) && project.platforms.includes(p));
  const runtimeRaw = project.updates?.runtimeVersion;
  const runtime = typeof runtimeRaw === "string" && RUNTIME_PATTERN.test(runtimeRaw) ? runtimeRaw : undefined;
  const decisions: PlatformDecision[] = [], nativeRequired: NativePlatform[] = [], nativeFallback: NativePlatform[] = [];
  const mobile: MobilePlatform[] = [], otaPlatforms: MobilePlatform[] = [], skipped: NativePlatform[] = [];
  const nativeDepsHashes: Partial<Record<NativePlatform, string>> = {};
  for (const p of native) { const h = computeNativeDepsHash(cwd, p, project); if (h) nativeDepsHashes[p] = h; }

  const readOpt = (rel: string) => { const p = join(cwd, rel); return existsSync(p) ? readFileSync(p, "utf8") : null; };
  const [headPackageText, headAppPackageText, headWorkflowText, headOneConfigText, headOneTsText, headLockText] =
    ["package.json", "apps/app/package.json", ".github/workflows/pipeline.yml", "apps/app/one.config.ts", "packages/disposabl-kit/one.ts", "bun.lock"].map(readOpt);
  const diffCache = new Map<string, { ok: boolean; files: string[] }>(), fileCache = new Map<string, string | null>();
  const getChangedFiles = (base: string) => {
    const hit = diffCache.get(base); if (hit) return hit;
    if (!runGit(cwd, ["cat-file", "-e", `${base}^{commit}`]).ok) { const r = { ok: false, files: [] as string[] }; diffCache.set(base, r); return r; }
    const diff = runGit(cwd, ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", base, headRef]);
    const r = { ok: diff.ok, files: diff.ok ? diff.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [] };
    diffCache.set(base, r); return r;
  };
  const getFileAt = (commit: string, rel: string) => {
    const key = `${commit}:${rel}`; if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const shown = runGit(cwd, ["show", `${commit}:${rel}`]); const val = shown.ok ? shown.stdout : null;
    fileCache.set(key, val); return val;
  };
  const readHeadFile = (rel: string) => {
    const key = `HEAD:${rel}`; if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const val = readOpt(rel) ?? getFileAt(headRef, rel); fileCache.set(key, val); return val;
  };
  const classify = (platform: NativePlatform, nativeBase: string, otaBase = nativeBase, baseNativeDepsHash?: string) => {
    const nDiff = getChangedFiles(nativeBase), oDiff = otaBase === nativeBase ? nDiff : getChangedFiles(otaBase);
    if (!nDiff.ok || !oDiff.ok) return { ok: false as const, missing: !nDiff.ok ? nativeBase : otaBase };
    const at = (base: string, files: string[], rel: string) => (files.includes(rel) ? getFileAt(base, rel) : null);
    return {
      ok: true as const,
      nativeTriggers: detectNativeChanges({
        platform, changedFiles: nDiff.files, headProject: project, headPackageText, headWorkflowText, headOneConfigText, headOneTsText, headLockText,
        baseNativeDepsHash, headNativeDepsHash: nativeDepsHashes[platform] ?? null, readFile: readHeadFile,
        baseManifestText: at(nativeBase, nDiff.files, "disposabl.json"), basePackageText: at(nativeBase, nDiff.files, "package.json"),
        baseWorkflowText: at(nativeBase, nDiff.files, ".github/workflows/pipeline.yml"), baseOneConfigText: at(nativeBase, nDiff.files, "apps/app/one.config.ts"),
        baseOneTsText: at(nativeBase, nDiff.files, "packages/disposabl-kit/one.ts"), baseLockText: at(nativeBase, nDiff.files, "bun.lock"),
      }),
      frontendTriggers: detectFrontendChanges({
        platform, changedFiles: oDiff.files, headProject: project, headAppPackageText, headLockText, headOneConfigText,
        baseAppPackageText: at(otaBase, oDiff.files, "apps/app/package.json"), baseManifestText: at(otaBase, oDiff.files, "disposabl.json"),
        baseLockText: at(otaBase, oDiff.files, "bun.lock"), baseOneConfigText: at(otaBase, oDiff.files, "apps/app/one.config.ts"),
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
      const macProbe = await probeMacosBaseline(options.siteUrl, fetchImpl, options.retryDelaysMs);
      const macBase = gitNativeBase ?? macProbe?.gitCommit ?? null;
      if (!macBase) { push({ platform, strategy: "native-only", reason: "No macOS release baseline yet (first build or baseline missing)" }); continue; }
      const baseMacHash = macProbe?.gitCommit === macBase ? macProbe.nativeDepsHash : undefined;
      const short = macBase.slice(0, 7), res = classify("macos", macBase, macBase, baseMacHash);
      if (!res.ok) { push({ platform, strategy: "native-only", reason: `macOS baseline commit ${short} not found in git history`, nativeBaseCommit: macBase }); continue; }
      const macNative = [...new Set([...res.nativeTriggers, ...res.frontendTriggers.filter((f) => getFilePlatformScope(f) === "macos")])];
      if (macNative.length) push({ platform, strategy: "native-only", reason: `macOS native/desktop changes since ${short}: ${formatTriggers(macNative)}`, baseCommit: macBase, nativeBaseCommit: macBase });
      else if (res.frontendTriggers.length && options.includeMacosFrontend) push({ platform, strategy: "native-only", reason: `macOS dispatched/tagged build since ${short}: ${formatTriggers(res.frontendTriggers)}`, baseCommit: macBase, nativeBaseCommit: macBase });
      else if (res.frontendTriggers.length) push({ platform, strategy: "skip", reason: "batched macOS build (shared frontend changes ship on dispatch/tag/native change)", baseCommit: macBase, nativeBaseCommit: macBase });
      else push({ platform, strategy: "skip", reason: `No macOS or frontend changes since ${short} (backend/docs/web-only change)`, baseCommit: macBase, nativeBaseCommit: macBase });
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
      siteUrl: options.siteUrl, publicKey: options.publicKey!, fetchImpl, retryDelays: options.retryDelaysMs,
    });
    if (!probe.ok) { push({ platform, strategy: "native-and-ota", reason: probe.reason }); continue; }

    const otaBaseCommit = probe.baseCommit, nativeBaseCommit = gitNativeBase ?? otaBaseCommit;
    const reuseProbeHash = nativeBaseCommit === otaBaseCommit || (() => {
      const nVer = extractKitLockVersion(getFileAt(nativeBaseCommit, "bun.lock"));
      const oVer = extractKitLockVersion(getFileAt(otaBaseCommit, "bun.lock"));
      return Boolean(nVer && !nVer.startsWith("workspace:") && nVer === oVer);
    })();
    const res = classify(platform, nativeBaseCommit, otaBaseCommit, reuseProbeHash ? probe.nativeDepsHash : undefined);
    if (!res.ok) push({ platform, strategy: "native-and-ota", reason: `Deployed commit ${res.missing.slice(0, 7)} not found in git history`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else if (res.nativeTriggers.length) push({ platform, strategy: "native-and-ota", reason: `Native changes since ${nativeBaseCommit.slice(0, 7)}: ${formatTriggers(res.nativeTriggers)} (OTA runs in parallel)`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else if (!res.frontendTriggers.length) push({ platform, strategy: "skip", reason: `No ${platform} native or frontend changes since ${otaBaseCommit.slice(0, 7)} (backend/docs/web-only change)`, baseCommit: otaBaseCommit, nativeBaseCommit });
    else push({ platform, strategy: "ota-only", reason: `Frontend changes since ${otaBaseCommit.slice(0, 7)}: ${formatTriggers(res.frontendTriggers)} (skip native)`, baseCommit: otaBaseCommit, nativeBaseCommit });
  }

  return { native, nativeRequired, nativeFallback, mobile, otaPlatforms, otaFirst: otaPlatforms, otaPostNative: [], skipped, runtime: mobile.length ? runtime : undefined, nativeDepsHashes, decisions };
}

export function formatStepSummary(plan: ReleasePlan): string {
  const labels: Record<PlatformStrategy, string> = { skip: "Skip", "ota-only": "OTA-only (skip native)", "native-and-ota": "Native + OTA (in parallel)", "native-only": "Native build" };
  return ["### Mobile & Native Delivery Plan", "", "| Platform | Strategy | Reason |", "| --- | --- | --- |",
    ...plan.decisions.map(({ platform, strategy, reason }) => `| \`${platform}\` | ${labels[strategy]} | ${reason.replace(/\|/g, "\\|")} |`), ""].join("\n");
}

export const formatGithubOutputs = (plan: ReleasePlan, extra: Record<string, string> = {}): string => [
  ...Object.entries(extra).filter(([, v]) => v !== "").map(([k, v]) => `${k}=${v}`),
  `native=${JSON.stringify(plan.native)}`, `mobile=${plan.mobile.join(" ")}`, `runtime=${plan.runtime ?? ""}`,
  `native_required=${JSON.stringify(plan.nativeRequired)}`, `native_fallback=${JSON.stringify(plan.nativeFallback)}`,
  `ota_platforms=${plan.otaPlatforms.join(" ")}`, `ota_first=${plan.otaPlatforms.join(" ")}`, "ota_post_native=",
  `android_native_deps_hash=${plan.nativeDepsHashes?.android ?? ""}`, `ios_native_deps_hash=${plan.nativeDepsHashes?.ios ?? ""}`, `macos_native_deps_hash=${plan.nativeDepsHashes?.macos ?? ""}`,
].join("\n") + "\n";

if (import.meta.main) {
  const cwd = process.cwd(), deployKey = process.env.CONVEX_DEPLOY_KEY?.trim() || "";
  let convexUrl = process.env.CONVEX_URL?.trim() || "", siteUrl = process.env.CONVEX_SITE_URL?.trim() || "", hasProd = Boolean(siteUrl);
  if (deployKey) {
    const m = /^prod:([a-z0-9-]+)\|[^\s|]+$/.exec(deployKey);
    const isDisposablProd = process.env.GITHUB_REPOSITORY === "disposabl-dev/disposabl";
    if (!m || (!isDisposablProd && deployKey.startsWith("prod:patient-giraffe-483|"))) { console.error("::error::Use this app's own Convex production key"); process.exit(1); }
    hasProd = true; convexUrl ||= `https://${m[1]}.convex.cloud`;
    siteUrl ||= isDisposablProd && m[1] === "patient-giraffe-483" ? "https://www.disposabl.dev" : `https://${m[1]}.convex.site`;
  }
  let publicKey = process.env.ONE_UPDATES_PUBLIC_KEY?.trim() || "";
  if (!publicKey && process.env.OTA_SIGNING_KEY_PEM?.trim()) {
    const key = createPrivateKey(process.env.OTA_SIGNING_KEY_PEM);
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 OTA private key");
    publicKey = createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  }
  const project = JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig;
  const isMacosTag = isMacosTagRef(process.env.GITHUB_REF, process.env.GITHUB_REF_NAME);
  const { targets } = resolveApp({ ...project, updates: project.updates ? { runtimeVersion: project.updates.runtimeVersion ?? "" } : undefined });
  const nativeTargets = targets.filter((p): p is NativePlatform => p !== "web" && (!isMacosTag || p === "macos"));
  const baseExtra = { has_prod: hasProd ? "true" : "", convex_url: convexUrl, site_url: siteUrl, public_key: publicKey };
  if (!hasProd || !nativeTargets.length) {
    const empty: ReleasePlan = { native: nativeTargets, nativeRequired: [], nativeFallback: [], mobile: [], otaPlatforms: [], otaFirst: [], otaPostNative: [], skipped: [], decisions: [] };
    const out = formatGithubOutputs(empty, baseExtra);
    if (process.env.GITHUB_OUTPUT) appendGithubOutput(process.env.GITHUB_OUTPUT, out.trimEnd().split("\n")); else process.stdout.write(out);
    process.exit(0);
  }
  const plan = await planRelease({
    cwd, project, siteUrl, publicKey: publicKey || undefined, signAndroid: process.env.SIGN_ANDROID === "true",
    forceNative: process.env.FORCE_NATIVE === "true",
    platforms: isMacosTag ? ["macos"] : undefined,
    includeMacosFrontend: process.env.FORCE_MACOS_FRONTEND === "true" || process.env.INCLUDE_MACOS_FRONTEND === "true" || process.env.GITHUB_EVENT_NAME === "schedule" || isMacosTag,
  });
  const outputs = formatGithubOutputs(plan, baseExtra);
  if (process.env.GITHUB_OUTPUT) appendGithubOutput(process.env.GITHUB_OUTPUT, outputs.trimEnd().split("\n")); else process.stdout.write(outputs);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatStepSummary(plan));
  for (const d of plan.decisions) console.log(`[${d.platform}] ${d.strategy}: ${d.reason}`);
}
