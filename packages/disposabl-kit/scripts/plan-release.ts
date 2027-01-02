import { createPrivateKey, createPublicKey } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveApp } from "../one";
import { appendGithubOutput, RUNTIME_PATTERN, runGit, sha256 } from "./_util";

export type NativePlatform = "android" | "ios" | "macos";
export type MobilePlatform = "android" | "ios";
export type PlatformStrategy = "skip" | "ota-only" | "native-and-ota" | "native-only";
export type ProjectConfig = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  icon?: string;
  iconDark?: string;
  iconBackgroundColor?: string;
  iconDarkBackgroundColor?: string;
  orientation?: string;
  features?: string[];
  platforms?: string[];
  updates?: { runtimeVersion?: string; retire?: string[] };
};
export type PlatformDecision = {
  platform: NativePlatform;
  strategy: PlatformStrategy;
  reason: string;
  baseCommit?: string;
  nativeBaseCommit?: string;
};
export type ReleasePlan = {
  native: NativePlatform[];
  nativeRequired: NativePlatform[];
  nativeFallback: NativePlatform[];
  mobile: MobilePlatform[];
  otaPlatforms: MobilePlatform[];
  /** @deprecated Equals `otaPlatforms`. */ otaFirst: MobilePlatform[];
  /** @deprecated Always empty — OTA runs in parallel with native. */ otaPostNative: MobilePlatform[];
  skipped: NativePlatform[];
  runtime?: string;
  nativeDepsHashes?: Partial<Record<NativePlatform, string>>;
  decisions: PlatformDecision[];
};
export type PlanReleaseOptions = {
  cwd?: string;
  project?: ProjectConfig;
  siteUrl?: string;
  publicKey?: string;
  signAndroid?: boolean;
  forceNative?: boolean;
  includeMacosFrontend?: boolean;
  platforms?: readonly NativePlatform[];
  headRef?: string;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: readonly number[];
};

export const NATIVE_BASELINE_REF_PREFIX = "refs/notes/disposabl-native-baseline-";

const NATIVE_PLATFORMS: readonly NativePlatform[] = ["android", "ios", "macos"];
const SHA_RE = /^[0-9a-f]{40}$/i;
const PLATFORM_FILE_RE = /\.(ios|android|macos|web)\.(?:[cm]?[jt]sx?|css|json)$/i;
const ANDROID_NATIVE_EXT_RE = /\.(?:kt|d\.kt\.ts|java|aidl|gradle(?:\.kts)?|pro)$/i;
const APPLE_NATIVE_EXT_RE =
  /\.(?:swift|d\.swift\.ts|mm?|h|pch|storyboard|xib|xcassets|entitlements|plist)$/i;
const IOS_DELIVER_FILES = new Set([
  "packages/disposabl-kit/scripts/deliver-ios.ts",
  ".github/scripts/deliver-testflight.mjs",
]);
const IOS_NOTIFICATION_EXT_FILES = new Set([
  ".github/scripts/NotificationService.swift",
  ".github/scripts/notification-extension.mjs",
  "packages/disposabl-kit/scripts/NotificationService.swift",
  "packages/disposabl-kit/scripts/notification-extension.ts",
]);
const SHARED_NATIVE_FILES = new Set([
  "apps/app/public/app-icon.png",
  "apps/app/public/app-icon-dark.png",
  "apps/app/public/app-icon.svg",
]);
const FRONTEND_SKIP_PREFIXES = [
  "packages/backend/",
  "packages/disposabl-kit/server/",
  "packages/disposabl-kit/scripts/",
  "packages/disposabl-kit/tests/",
  "packages/disposabl-kit/docs/",
  "packages/disposabl-kit/macos/",
  "packages/disposabl-kit/cli/",
  "packages/cli/",
  "packages/create-disposabl-app/",
  ".agents/",
  ".github/",
  "docs/",
  "blog/",
  "scripts/",
  "apps/app/tests/",
  "apps/app/native/",
];
const KIT_FRONTEND_FILES = new Set([
  "packages/disposabl-kit/features.ts",
  "payments.ts",
  "packages/disposabl-kit/payments.ts",
  "packages/disposabl-kit/routes.ts",
  "packages/disposabl-kit/styles.css",
]);
const WEB_PUBLIC_RE =
  /^apps\/app\/public\/(?:robots\.txt|docs\/|blog\/|changelog|openapi|llms|sitemap|favicon[^/]*|og(?:[^/]*|\/.*)|manifest\.webmanifest|apple-touch-icon[^/]*|images\/web\/)/i;
const TS_TRANSPILER = new Bun.Transpiler({ loader: "ts" });
const MANIFEST_NATIVE_FIELDS: readonly [
  string,
  (p: ProjectConfig) => unknown,
  "all" | "mobile" | "android",
][] = [
  ["name", (p) => p.name, "all"],
  ["scheme", (p) => p.scheme, "all"],
  ["version", (p) => p.version ?? null, "all"],
  ["icon", (p) => p.icon ?? null, "all"],
  ["iconDark", (p) => p.iconDark ?? null, "all"],
  ["iconBackgroundColor", (p) => p.iconBackgroundColor ?? null, "all"],
  ["iconDarkBackgroundColor", (p) => p.iconDarkBackgroundColor ?? null, "all"],
  ["orientation", (p) => p.orientation ?? "default", "mobile"],
  ["features.notifications", (p) => Boolean(p.features?.includes("notifications")), "mobile"],
  ["features.payments", (p) => Boolean(p.features?.includes("payments")), "android"],
  ["updates.runtimeVersion", (p) => p.updates?.runtimeVersion ?? null, "mobile"],
];
const FAKE_ENV_KEYS = [
  "DISPOSABL_MACOS_BUILD",
  "ONE_PLATFORM",
  "CONVEX_SITE_URL",
  "ONE_UPDATES_PUBLIC_KEY",
  "DISPOSABL_GOOGLE_SERVICES_FILE",
  "DISPOSABL_APNS_ENV",
  "DISPOSABL_ENV",
  "CONVEX_DEPLOYMENT",
  "CONVEX_PREVIEW_NAME",
  "GITHUB_ACTIONS",
  "GITHUB_REF",
  "ONE_PUBLIC_DISPOSABL_CANVAS_DEV",
] as const;

const isMacosTagRef = (ref?: string, refName?: string) =>
  Boolean(ref?.startsWith("refs/tags/macos-v") || refName?.startsWith("macos-v"));
const parseJsonSafe = <T>(text: string): { ok: true; data: T } | { ok: false } => {
  try {
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false };
  }
};
const stableStringify = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "function" ? x.toString() : x));
const formatTriggers = (t: string[]) =>
  t.length <= 5 ? t.join(", ") : `${t.slice(0, 5).join(", ")} (+${t.length - 5} more)`;
const resolveProjectIconPath = (icon: string | undefined) => {
  const norm = icon?.trim().replace(/^\.\//, "");
  return norm ? (norm.startsWith("apps/app/") ? norm : `apps/app/${norm}`) : null;
};

const workflowEnv = (
  text: string,
): { ok: true; oneVersion: string | null; apnsEnv: string | null } | { ok: false } => {
  try {
    const env = (Bun.YAML.parse(text) as { env?: Record<string, unknown> } | null)?.env;
    const str = (v: unknown) =>
      typeof v === "string" || typeof v === "number" ? String(v).trim() : null;
    return { ok: true, oneVersion: str(env?.ONE_VERSION), apnsEnv: str(env?.DISPOSABL_APNS_ENV) };
  } catch {
    return { ok: false };
  }
};
const packageOneVersion = (text: string): { version: string | null } | null => {
  const p = parseJsonSafe<{
    devDependencies?: Record<string, unknown>;
    dependencies?: Record<string, unknown>;
  }>(text);
  if (!p.ok) return null;
  const spec = p.data?.devDependencies?.one ?? p.data?.dependencies?.one;
  return { version: typeof spec === "string" ? spec.trim() : null };
};
const packageDepsFingerprint = (text: string) => {
  const p = parseJsonSafe<{ dependencies?: unknown; peerDependencies?: unknown }>(text);
  return p.ok
    ? JSON.stringify({
        dependencies: p.data?.dependencies ?? null,
        peerDependencies: p.data?.peerDependencies ?? null,
      })
    : null;
};

const platformProjectId = (p: ProjectConfig, platform: NativePlatform) =>
  platform === "android"
    ? (p.androidId ?? p.id)
    : platform === "macos"
      ? (p.macosId ?? p.id)
      : p.id;

export function getFilePlatformScope(file: string): "ios" | "android" | "macos" | "web" | "shared" {
  const m = PLATFORM_FILE_RE.exec(file);
  if (m) return m[1]!.toLowerCase() as "ios" | "android" | "macos" | "web";
  if (
    file === "apps/app/_desktop.ts" ||
    file === "apps/app/_commands.ts" ||
    file === "apps/app/routes/_desktop.ts" ||
    file === "apps/app/routes/_commands.ts"
  )
    return "macos";
  return WEB_PUBLIC_RE.test(file) ? "web" : "shared";
}

function pickNativeSubtree(
  options: Record<string, any> | null | undefined,
  platform: NativePlatform,
) {
  if (!options || typeof options !== "object") return null;
  const { web: _web, build: _build, native, ...rest } = options;
  let filteredNative = native ?? null;
  if (native && typeof native === "object" && native.app && typeof native.app === "object") {
    const { ios, android, orientation, notifications, updates, ...sharedApp } = native.app;
    filteredNative = {
      ...native,
      app: {
        ...sharedApp,
        ...(platform === "macos"
          ? {}
          : {
              orientation: orientation ?? null,
              notifications: notifications ?? null,
              updates: updates ?? null,
            }),
        ...(platform === "android" ? { android: android ?? null } : { ios: ios ?? null }),
      },
    };
  }
  return { ...rest, native: filteredNative };
}

function evalSandboxedTs<T>(
  source: string,
  platform: NativePlatform,
  allowImport: (path: string) => boolean,
  run: (strippedJs: string, rawJs: string) => T | null,
): T | null {
  let prev: Record<string, string | undefined> | undefined;
  try {
    const js = TS_TRANSPILER.transformSync(source);
    if (TS_TRANSPILER.scanImports(js).some((i) => !allowImport(i.path))) return null;
    const stripped = js
      .replace(/^\s*import\s+[\s\S]*?from\s+["']([^"']+)["'];?/gm, (match, path) =>
        allowImport(path) ? "" : match,
      )
      .replace(/\bimport\.meta\b/g, "({ dir: '' })");
    prev = Object.fromEntries(FAKE_ENV_KEYS.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
      DISPOSABL_MACOS_BUILD: platform === "macos" ? "1" : "",
      ONE_PLATFORM: platform,
      CONVEX_SITE_URL: "https://example.convex.site",
      ONE_UPDATES_PUBLIC_KEY: "test",
      DISPOSABL_GOOGLE_SERVICES_FILE: "google-services.json",
      DISPOSABL_APNS_ENV: "production",
      DISPOSABL_ENV: "",
      CONVEX_DEPLOYMENT: "",
      CONVEX_PREVIEW_NAME: "",
      GITHUB_ACTIONS: "",
      GITHUB_REF: "",
      ONE_PUBLIC_DISPOSABL_CANVAS_DEV: "",
    });
    return run(stripped, js);
  } catch {
    return null;
  } finally {
    if (prev) {
      for (const k of FAKE_ENV_KEYS) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  }
}

function evalResolveAppFromOneTs(
  source: string,
  project: ProjectConfig,
  platform: NativePlatform,
): { subtree: string; paymentsBody: string } | null {
  const noop = () => {};
  return evalSandboxedTs(
    source,
    platform,
    (path) => path === "node:fs" || path === "node:path",
    (stripped) => {
      const body = stripped.replace(/\bexport\s+function\b/g, "function");
      const mod = new Function(
        "existsSync",
        "mkdirSync",
        "readFileSync",
        "renameSync",
        "rmSync",
        "writeFileSync",
        "join",
        `${body}\nreturn { resolveApp, configurePayments };`,
      )(
        () => false,
        noop,
        () => "",
        noop,
        noop,
        noop,
        (...p: string[]) => p.join("/"),
      ) as {
        resolveApp?: (p: ProjectConfig) => { options: Record<string, any> };
        configurePayments?: unknown;
      };
      if (typeof mod?.resolveApp !== "function") return null;
      return {
        subtree: stableStringify(pickNativeSubtree(mod.resolveApp(project).options, platform)),
        paymentsBody:
          typeof mod.configurePayments === "function"
            ? mod.configurePayments.toString().replace(/\s+/g, " ")
            : "",
      };
    },
  );
}

function evalOneConfig(
  source: string,
  project: ProjectConfig,
  platform: NativePlatform,
  slice: (config: Record<string, any>) => unknown,
): string | null {
  return evalSandboxedTs(
    source,
    platform,
    (path) => path === "@disposabl/kit/one" || path.endsWith("disposabl.json"),
    (stripped, rawJs) => {
      const projVar =
        /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+["'][^"']*disposabl\.json["']/m.exec(
          rawJs,
        )?.[1] ?? "project";
      const out = new Function(
        "resolveApp",
        "configurePayments",
        projVar,
        stripped.replace(/\bexport\s+default\b/, "return "),
      )(resolveApp, () => ({}), project) as Record<string, any>;
      return out && typeof out === "object" ? stableStringify(slice(out)) : null;
    },
  );
}

function pairChanged<T>(
  baseText: string | null | undefined,
  headText: string | null | undefined,
  parse: (text: string) => T | null,
  same: (base: T, head: T) => boolean = (b, h) => b === h,
): boolean {
  const b = baseText ? parse(baseText) : null;
  const h = headText ? parse(headText) : null;
  return !b || !h || !same(b, h);
}

export function extractKitLockVersion(lockText: string | null | undefined): string | null {
  if (!lockText) return null;
  return (
    /"@disposabl\/kit"\s*:\s*\[\s*"@disposabl\/kit@([^"]+)"/.exec(lockText)?.[1] ??
    /"@disposabl\/kit@([^"]+)"/.exec(lockText)?.[1] ??
    null
  );
}

export function computeNativeDepsHash(
  cwd: string,
  platform: NativePlatform,
  project: ProjectConfig,
): string | null {
  const readAny = (...rels: string[]) => {
    for (const rel of rels) {
      const p = join(cwd, rel);
      if (existsSync(p)) return readFileSync(p, "utf8");
    }
    return null;
  };
  const readKit = (rel: string) =>
    readAny(`packages/disposabl-kit/${rel}`, `node_modules/@disposabl/kit/${rel}`);
  const parts: string[] = [];
  const push = (prefix: string, val: string | null) => {
    if (val) parts.push(`${prefix}:${val}`);
  };
  const oneTs = readKit("one.ts");
  if (oneTs) {
    const evaluated = evalResolveAppFromOneTs(oneTs, project, platform);
    if (evaluated) {
      parts.push(`one.ts:subtree:${evaluated.subtree}`);
      if (platform === "android" && project.features?.includes("payments"))
        parts.push(`one.ts:payments:${evaluated.paymentsBody}`);
    } else parts.push(`one.ts:raw:${oneTs}`);
  }
  if (platform === "android" && project.features?.includes("payments")) {
    const kt = readKit("client/payments/PlayBilling.kt");
    if (kt)
      parts.push(
        `PlayBilling.kt:${kt}`,
        `billing:${oneTs ? (/com\.android\.billingclient:billing:[^"']+/.exec(oneTs)?.[0] ?? "") : ""}`,
      );
  } else if (platform === "ios") {
    push("deliver-ios", readKit("scripts/deliver-ios.ts"));
    if (project.features?.includes("notifications")) {
      push(
        "NotificationService.swift",
        readKit("scripts/NotificationService.swift") ??
          readAny(".github/scripts/NotificationService.swift"),
      );
      push(
        "notification-extension",
        readKit("scripts/notification-extension.ts") ??
          readAny(".github/scripts/notification-extension.mjs"),
      );
    }
  } else if (platform === "macos") {
    push("Menu.swift", readKit("macos/AppMenu/Menu.swift"));
    push("macos/build.mjs", readKit("macos/build.mjs"));
    push("macos/app-menu.mjs", readKit("macos/app-menu.mjs"));
  }
  return parts.length ? sha256(parts.join("\0")).slice(0, 16) : null;
}

function nativeSourcePlatforms(
  file: string,
  readFile?: (path: string) => string | null,
): NativePlatform[] {
  for (const p of NATIVE_PLATFORMS) if (file.startsWith(`apps/app/native/${p}/`)) return [p];
  const name = file.split("/").pop() ?? file;
  if (ANDROID_NATIVE_EXT_RE.test(name) || name === "AndroidManifest.xml") return ["android"];
  const parts = file.split("/");
  if (
    readFile &&
    parts.length >= 5 &&
    parts[0] === "apps" &&
    parts[1] === "app" &&
    parts[2] === "native"
  ) {
    const text = readFile(`apps/app/native/${parts[3]}/Package.swift`);
    if (text) {
      const res: NativePlatform[] = [
        ...(/\.iOS\s*\(/i.test(text) ? (["ios"] as const) : []),
        ...(/\.macOS\s*\(/i.test(text) ? (["macos"] as const) : []),
      ];
      if (res.length) return res;
    }
  }
  return APPLE_NATIVE_EXT_RE.test(name) || name === "Package.swift"
    ? ["ios", "macos"]
    : ["android", "ios", "macos"];
}

export function detectNativeChanges(options: {
  platform: NativePlatform;
  changedFiles: string[];
  baseManifestText?: string | null;
  headProject: ProjectConfig;
  basePackageText?: string | null;
  headPackageText?: string | null;
  baseWorkflowText?: string | null;
  headWorkflowText?: string | null;
  baseOneConfigText?: string | null;
  headOneConfigText?: string | null;
  baseOneTsText?: string | null;
  headOneTsText?: string | null;
  baseLockText?: string | null;
  headLockText?: string | null;
  baseNativeDepsHash?: string | null;
  headNativeDepsHash?: string | null;
  readFile?: (path: string) => string | null;
}): string[] {
  const {
    platform,
    changedFiles,
    baseManifestText,
    headProject,
    basePackageText,
    headPackageText,
    baseWorkflowText,
    headWorkflowText,
    baseOneConfigText,
    headOneConfigText,
    baseOneTsText,
    headOneTsText,
    baseLockText,
    headLockText,
    baseNativeDepsHash,
    headNativeDepsHash,
    readFile,
  } = options;
  const triggers = new Set<string>();
  const iconFiles = new Set(SHARED_NATIVE_FILES);
  const projectIcon = resolveProjectIconPath(headProject.icon);
  if (projectIcon) iconFiles.add(projectIcon);
  const projectIconDark = resolveProjectIconPath(headProject.iconDark);
  if (projectIconDark) iconFiles.add(projectIconDark);
  if (baseNativeDepsHash && headNativeDepsHash && baseNativeDepsHash !== headNativeDepsHash)
    triggers.add("@disposabl/kit (nativeDepsHash changed)");

  const exactRules: Record<string, () => void> = {
    "apps/app/one.config.ts": () => {
      if (
        pairChanged(baseOneConfigText, headOneConfigText, (t) =>
          evalOneConfig(t, headProject, platform, (c) => pickNativeSubtree(c, platform)),
        )
      )
        triggers.add("apps/app/one.config.ts");
    },
    "packages/disposabl-kit/one.ts": () => {
      if (
        pairChanged(
          baseOneTsText,
          headOneTsText,
          (t) => evalResolveAppFromOneTs(t, headProject, platform),
          (b, h) =>
            b.subtree === h.subtree &&
            !(
              platform === "android" &&
              headProject.features?.includes("payments") &&
              b.paymentsBody !== h.paymentsBody
            ),
        )
      )
        triggers.add("packages/disposabl-kit/one.ts");
    },
    "bun.lock": () => {
      if (
        extractKitLockVersion(baseLockText) !== extractKitLockVersion(headLockText) &&
        headNativeDepsHash &&
        !baseNativeDepsHash
      )
        triggers.add("bun.lock (@disposabl/kit native deps)");
    },
    "disposabl.json": () => {
      const parsed = baseManifestText ? parseJsonSafe<ProjectConfig>(baseManifestText) : null;
      if (!parsed?.ok) {
        triggers.add("disposabl.json");
        return;
      }
      const base = parsed.data;
      if (platformProjectId(base, platform) !== platformProjectId(headProject, platform))
        triggers.add(
          `disposabl.json (${platform === "android" ? "androidId" : platform === "macos" ? "macosId" : "id"})`,
        );
      for (const [label, get, scope] of MANIFEST_NATIVE_FIELDS) {
        if (
          (scope === "all" ||
            (scope === "mobile" && platform !== "macos") ||
            (scope === "android" && platform === "android")) &&
          get(base) !== get(headProject)
        )
          triggers.add(`disposabl.json (${label})`);
      }
      if (!Array.isArray(base.platforms) || !base.platforms.includes(platform))
        triggers.add(`disposabl.json (added ${platform})`);
    },
    "package.json": () => {
      if (
        pairChanged(
          basePackageText,
          headPackageText,
          packageOneVersion,
          (b, h) => b.version === h.version,
        )
      )
        triggers.add("package.json (one)");
    },
    ".github/workflows/pipeline.yml": () => {
      if (!baseWorkflowText || !headWorkflowText) return;
      const b = workflowEnv(baseWorkflowText),
        h = workflowEnv(headWorkflowText);
      if (!b.ok || !h.ok) return;
      if (b.oneVersion && h.oneVersion && b.oneVersion !== h.oneVersion)
        triggers.add(".github/workflows/pipeline.yml (ONE_VERSION)");
      if (
        platform === "ios" &&
        headProject.features?.includes("notifications") &&
        b.apnsEnv !== h.apnsEnv
      )
        triggers.add(".github/workflows/pipeline.yml (DISPOSABL_APNS_ENV)");
    },
  };

  for (const file of changedFiles) {
    if (IOS_DELIVER_FILES.has(file)) {
      if (platform === "ios") triggers.add(file);
    } else if (IOS_NOTIFICATION_EXT_FILES.has(file)) {
      if (platform === "ios" && headProject.features?.includes("notifications")) triggers.add(file);
    } else if (
      file.startsWith("apps/app/native/") ||
      (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file))
    ) {
      if (nativeSourcePlatforms(file, readFile).includes(platform)) triggers.add(file);
    } else if (file.startsWith("packages/disposabl-kit/macos/")) {
      if (platform === "macos") triggers.add(file);
    } else if (iconFiles.has(file)) triggers.add(file);
    else exactRules[file]?.();
  }
  return [...triggers];
}

export function detectFrontendChanges(options: {
  platform: NativePlatform;
  changedFiles: string[];
  baseAppPackageText?: string | null;
  headAppPackageText?: string | null;
  baseManifestText?: string | null;
  headProject: ProjectConfig;
  baseLockText?: string | null;
  headLockText?: string | null;
  baseOneConfigText?: string | null;
  headOneConfigText?: string | null;
}): string[] {
  const {
    platform,
    changedFiles,
    baseAppPackageText,
    headAppPackageText,
    baseManifestText,
    headProject,
    baseLockText,
    headLockText,
    baseOneConfigText,
    headOneConfigText,
  } = options;
  const triggers = new Set<string>();

  const exactRules: Record<string, () => void> = {
    "apps/app/one.config.ts": () => {
      if (
        pairChanged(baseOneConfigText, headOneConfigText, (t) =>
          evalOneConfig(t, headProject, platform, (c) => ({ ...c, web: null })),
        )
      )
        triggers.add("apps/app/one.config.ts");
    },
    "apps/app/package.json": () => {
      if (!baseAppPackageText || !headAppPackageText) triggers.add("apps/app/package.json");
      else if (pairChanged(baseAppPackageText, headAppPackageText, packageDepsFingerprint))
        triggers.add("apps/app/package.json (dependencies)");
    },
    "bun.lock": () => {
      if (extractKitLockVersion(baseLockText) !== extractKitLockVersion(headLockText))
        triggers.add("bun.lock (@disposabl/kit)");
    },
    "disposabl.json": () => {
      const p = baseManifestText ? parseJsonSafe<ProjectConfig>(baseManifestText) : null;
      if (!p?.ok) {
        triggers.add("disposabl.json");
        return;
      }
      const b = p.data;
      if (
        b.name !== headProject.name ||
        b.scheme !== headProject.scheme ||
        JSON.stringify(b.features ?? []) !== JSON.stringify(headProject.features ?? []) ||
        (b.version ?? null) !== (headProject.version ?? null)
      )
        triggers.add("disposabl.json");
    },
  };

  for (const file of changedFiles) {
    if (
      FRONTEND_SKIP_PREFIXES.some((p) => file.startsWith(p)) ||
      (file.startsWith("packages/disposabl-kit/client/") && ANDROID_NATIVE_EXT_RE.test(file)) ||
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) ||
      /\.md$/i.test(file)
    )
      continue;
    if (exactRules[file]) exactRules[file]();
    else if (file.startsWith("apps/app/") || file.startsWith("packages/disposabl-kit/client/")) {
      const scope = getFilePlatformScope(file);
      if (scope === "shared" || scope === platform) triggers.add(file);
    } else if (KIT_FRONTEND_FILES.has(file)) triggers.add(file);
  }
  return [...triggers];
}

async function fetchProbe(
  fetchImpl: typeof fetch,
  url: string,
  label: string,
  delays: readonly number[] = [250, 750, 1500],
): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i <= delays.length; i++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (res.status < 500) return res;
      if (i === delays.length) throw new Error(`${label} returned HTTP ${res.status}`);
    } catch (e) {
      lastError = e;
      if (i === delays.length) throw lastError;
    }
    await new Promise((r) => setTimeout(r, delays[i]!));
  }
  throw lastError;
}

async function probeLiveManifest(opts: {
  platform: MobilePlatform;
  runtime: string;
  projectId: string;
  siteUrl: string;
  publicKey: string;
  fetchImpl: typeof fetch;
  retryDelays?: readonly number[];
}): Promise<
  { ok: true; baseCommit: string; nativeDepsHash?: string } | { ok: false; reason: string }
> {
  const { platform, runtime, projectId, siteUrl, publicKey, fetchImpl, retryDelays } = opts;
  const base = `${siteUrl.replace(/\/$/, "")}/ota/${platform}/${runtime}`;
  const res = await fetchProbe(
    fetchImpl,
    `${base}/manifest.json`,
    `Live OTA manifest probe for ${platform}/${runtime}`,
    retryDelays,
  );
  if (res.status === 404)
    return {
      ok: false,
      reason: `No live OTA manifest for ${platform}/${runtime} (first deploy, new platform, or runtimeVersion bump)`,
    };
  if (!res.ok)
    return {
      ok: false,
      reason: `Live OTA manifest probe returned HTTP ${res.status} for ${platform}/${runtime}`,
    };

  const bytes = new Uint8Array(await res.arrayBuffer());
  const parsed = parseJsonSafe<Record<string, unknown>>(Buffer.from(bytes).toString("utf8"));
  if (!parsed.ok)
    return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} is not valid JSON` };
  const m = parsed.data,
    appId = platform === "android" ? m.applicationId : m.bundleIdentifier;
  if (
    m.runtimeVersion !== runtime ||
    m.format !== `one-${platform}-source-v1` ||
    appId !== projectId
  ) {
    return {
      ok: false,
      reason: `Live OTA manifest for ${platform}/${runtime} does not match current app ID or runtime`,
    };
  }

  const sigRes = await fetchProbe(
    fetchImpl,
    `${base}/assets/${sha256(bytes, "base64url")}.sig`,
    `Live OTA signature probe for ${platform}/${runtime}`,
    retryDelays,
  );
  if (!sigRes.ok)
    return {
      ok: false,
      reason: `Missing detached signature for live ${platform}/${runtime} manifest (HTTP ${sigRes.status})`,
    };
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Buffer.from(publicKey, "base64"),
      "Ed25519",
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "Ed25519",
        key,
        new Uint8Array(await sigRes.arrayBuffer()),
        bytes,
      ))
    ) {
      return {
        ok: false,
        reason: `OTA signing key changed vs deployed ${platform}/${runtime} manifest`,
      };
    }
  } catch {
    return {
      ok: false,
      reason: `Could not verify live ${platform}/${runtime} manifest signature with current OTA key`,
    };
  }

  const meta = parseBaselineMeta(m.metadata);
  return meta
    ? { ok: true, baseCommit: meta.gitCommit, nativeDepsHash: meta.nativeDepsHash }
    : { ok: false, reason: `Live ${platform}/${runtime} manifest has no valid gitCommit metadata` };
}

function parseBaselineMeta(raw: unknown): { gitCommit: string; nativeDepsHash?: string } | null {
  const meta = raw as { gitCommit?: unknown; nativeDepsHash?: unknown } | null | undefined;
  if (typeof meta?.gitCommit !== "string" || !SHA_RE.test(meta.gitCommit)) return null;
  return {
    gitCommit: meta.gitCommit,
    nativeDepsHash:
      typeof meta.nativeDepsHash === "string" && meta.nativeDepsHash
        ? meta.nativeDepsHash
        : undefined,
  };
}

async function probeMacosBaseline(
  siteUrl: string | undefined,
  fetchImpl: typeof fetch,
  retryDelays?: readonly number[],
): Promise<{ gitCommit: string; nativeDepsHash?: string } | null> {
  if (!siteUrl) return null;
  const res = await fetchProbe(
    fetchImpl,
    `${siteUrl.replace(/\/$/, "")}/updates/macos/release-meta.json`,
    "macOS release-meta.json probe",
    retryDelays,
  );
  return res.ok ? parseBaselineMeta(await res.json().catch(() => null)) : null;
}

export async function planRelease(options: PlanReleaseOptions = {}): Promise<ReleasePlan> {
  const cwd = options.cwd ?? process.cwd(),
    fetchImpl = options.fetchImpl ?? fetch,
    headRef = options.headRef ?? "HEAD";
  const project =
    options.project ??
    (JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig);
  const allowed =
    options.platforms ??
    (isMacosTagRef(process.env.GITHUB_REF, process.env.GITHUB_REF_NAME)
      ? (["macos"] as const)
      : NATIVE_PLATFORMS);
  const native = NATIVE_PLATFORMS.filter(
    (p) => allowed.includes(p) && Array.isArray(project.platforms) && project.platforms.includes(p),
  );
  const runtime =
    typeof project.updates?.runtimeVersion === "string" &&
    RUNTIME_PATTERN.test(project.updates.runtimeVersion)
      ? project.updates.runtimeVersion
      : undefined;
  const decisions: PlatformDecision[] = [],
    nativeRequired: NativePlatform[] = [],
    nativeFallback: NativePlatform[] = [];
  const mobile: MobilePlatform[] = [],
    otaPlatforms: MobilePlatform[] = [],
    skipped: NativePlatform[] = [];
  const nativeDepsHashes: Partial<Record<NativePlatform, string>> = {};
  for (const p of native) {
    const h = computeNativeDepsHash(cwd, p, project);
    if (h) nativeDepsHashes[p] = h;
  }

  const readOpt = (rel: string) => {
    const p = join(cwd, rel);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  const [
    headPackageText,
    headAppPackageText,
    headWorkflowText,
    headOneConfigText,
    headOneTsText,
    headLockText,
  ] = [
    "package.json",
    "apps/app/package.json",
    ".github/workflows/pipeline.yml",
    "apps/app/one.config.ts",
    "packages/disposabl-kit/one.ts",
    "bun.lock",
  ].map(readOpt);
  const diffCache = new Map<string, { ok: boolean; files: string[] }>(),
    fileCache = new Map<string, string | null>();
  const cached = <V>(map: Map<string, V>, key: string, load: () => V): V => {
    if (map.has(key)) return map.get(key)!;
    const val = load();
    map.set(key, val);
    return val;
  };
  const getChangedFiles = (base: string) =>
    cached(diffCache, base, () => {
      const diff = runGit(cwd, ["cat-file", "-e", `${base}^{commit}`]).ok
        ? runGit(cwd, [
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-only",
            "--no-renames",
            base,
            headRef,
          ])
        : { ok: false, stdout: "" };
      return {
        ok: diff.ok,
        files: diff.ok
          ? diff.stdout
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
          : [],
      };
    });
  const getFileAt = (commit: string, rel: string) =>
    cached(fileCache, `${commit}:${rel}`, () => {
      const val = runGit(cwd, ["show", `${commit}:${rel}`]);
      return val.ok ? val.stdout : null;
    });
  const readHeadFile = (rel: string) =>
    cached(fileCache, `HEAD:${rel}`, () => readOpt(rel) ?? getFileAt(headRef, rel));
  const classify = (
    platform: NativePlatform,
    nativeBase: string,
    otaBase = nativeBase,
    baseNativeDepsHash?: string,
  ) => {
    const nDiff = getChangedFiles(nativeBase),
      oDiff = otaBase === nativeBase ? nDiff : getChangedFiles(otaBase);
    if (!nDiff.ok || !oDiff.ok)
      return { ok: false as const, missing: !nDiff.ok ? nativeBase : otaBase };
    const at = (base: string, files: string[], rel: string) =>
      files.includes(rel) ? getFileAt(base, rel) : null;
    return {
      ok: true as const,
      nativeTriggers: detectNativeChanges({
        platform,
        changedFiles: nDiff.files,
        headProject: project,
        headPackageText,
        headWorkflowText,
        headOneConfigText,
        headOneTsText,
        headLockText,
        baseNativeDepsHash,
        headNativeDepsHash: nativeDepsHashes[platform] ?? null,
        readFile: readHeadFile,
        baseManifestText: at(nativeBase, nDiff.files, "disposabl.json"),
        basePackageText: at(nativeBase, nDiff.files, "package.json"),
        baseWorkflowText: at(nativeBase, nDiff.files, ".github/workflows/pipeline.yml"),
        baseOneConfigText: at(nativeBase, nDiff.files, "apps/app/one.config.ts"),
        baseOneTsText: at(nativeBase, nDiff.files, "packages/disposabl-kit/one.ts"),
        baseLockText: at(nativeBase, nDiff.files, "bun.lock"),
      }),
      frontendTriggers: detectFrontendChanges({
        platform,
        changedFiles: oDiff.files,
        headProject: project,
        headAppPackageText,
        headLockText,
        headOneConfigText,
        baseAppPackageText: at(otaBase, oDiff.files, "apps/app/package.json"),
        baseManifestText: at(otaBase, oDiff.files, "disposabl.json"),
        baseLockText: at(otaBase, oDiff.files, "bun.lock"),
        baseOneConfigText: at(otaBase, oDiff.files, "apps/app/one.config.ts"),
      }),
    };
  };
  const decide = (
    platform: NativePlatform,
    strategy: PlatformStrategy,
    reason: string,
    baseCommit?: string,
    nativeBaseCommit?: string,
  ) => {
    decisions.push({
      platform,
      strategy,
      reason,
      ...(baseCommit ? { baseCommit } : {}),
      ...(nativeBaseCommit ? { nativeBaseCommit } : {}),
    });
    if (strategy === "skip") skipped.push(platform);
    else if (strategy === "native-only") nativeRequired.push(platform);
    else if (strategy === "native-and-ota") {
      nativeRequired.push(platform);
      otaPlatforms.push(platform as MobilePlatform);
    } else {
      otaPlatforms.push(platform as MobilePlatform);
      nativeFallback.push(platform);
    }
  };

  for (const platform of native) {
    const refRes = runGit(cwd, [
      "rev-parse",
      "--verify",
      `${NATIVE_BASELINE_REF_PREFIX}${platform}^{commit}`,
    ]);
    const gitNativeBase =
      refRes.ok && SHA_RE.test(refRes.stdout.trim()) ? refRes.stdout.trim() : null;

    if (platform === "macos") {
      if (options.forceNative) {
        decide(platform, "native-only", "Native build forced via workflow_dispatch");
        continue;
      }
      const macProbe = await probeMacosBaseline(options.siteUrl, fetchImpl, options.retryDelaysMs);
      const macBase = gitNativeBase ?? macProbe?.gitCommit ?? null;
      if (!macBase) {
        decide(
          platform,
          "native-only",
          "No macOS release baseline yet (first build or baseline missing)",
        );
        continue;
      }
      const short = macBase.slice(0, 7),
        res = classify(
          "macos",
          macBase,
          macBase,
          macProbe?.gitCommit === macBase ? macProbe.nativeDepsHash : undefined,
        );
      if (!res.ok) {
        decide(
          platform,
          "native-only",
          `macOS baseline commit ${short} not found in git history`,
          undefined,
          macBase,
        );
        continue;
      }
      const macNative = [
        ...new Set([
          ...res.nativeTriggers,
          ...res.frontendTriggers.filter((f) => getFilePlatformScope(f) === "macos"),
        ]),
      ];
      if (macNative.length)
        decide(
          platform,
          "native-only",
          `macOS native/desktop changes since ${short}: ${formatTriggers(macNative)}`,
          macBase,
          macBase,
        );
      else if (res.frontendTriggers.length && options.includeMacosFrontend)
        decide(
          platform,
          "native-only",
          `macOS dispatched/tagged build since ${short}: ${formatTriggers(res.frontendTriggers)}`,
          macBase,
          macBase,
        );
      else if (res.frontendTriggers.length)
        decide(
          platform,
          "skip",
          "batched macOS build (shared frontend changes ship on dispatch/tag/native change)",
          macBase,
          macBase,
        );
      else
        decide(
          platform,
          "skip",
          `No macOS or frontend changes since ${short} (backend/docs/web-only change)`,
          macBase,
          macBase,
        );
      continue;
    }

    if (!runtime || !options.publicKey || (platform === "android" && !options.signAndroid)) {
      const res = !options.forceNative && gitNativeBase ? classify(platform, gitNativeBase) : null;
      if (res?.ok && !res.nativeTriggers.length && !res.frontendTriggers.length) {
        decide(
          platform,
          "skip",
          `No ${platform} native or frontend changes since ${gitNativeBase!.slice(0, 7)}`,
          gitNativeBase!,
          gitNativeBase!,
        );
      } else {
        const reason = !runtime
          ? "OTA disabled (updates omitted from disposabl.json)"
          : platform === "android" && !options.signAndroid
            ? "Android release signing not configured (debug APKs cannot receive OTA)"
            : "OTA_SIGNING_KEY_PEM not configured";
        decide(platform, "native-only", reason);
      }
      continue;
    }

    mobile.push(platform);
    if (options.forceNative) {
      decide(
        platform,
        "native-and-ota",
        "Native build forced via workflow_dispatch (OTA runs in parallel)",
      );
      continue;
    }
    if (!options.siteUrl) {
      decide(
        platform,
        "native-and-ota",
        "Production site URL unavailable to verify live OTA baseline",
      );
      continue;
    }

    const probe = await probeLiveManifest({
      platform,
      runtime,
      projectId: platformProjectId(project, platform),
      siteUrl: options.siteUrl,
      publicKey: options.publicKey,
      fetchImpl,
      retryDelays: options.retryDelaysMs,
    });
    if (!probe.ok) {
      decide(platform, "native-and-ota", probe.reason);
      continue;
    }

    const otaBase = probe.baseCommit,
      nativeBase = gitNativeBase ?? otaBase;
    const nVer =
      nativeBase !== otaBase ? extractKitLockVersion(getFileAt(nativeBase, "bun.lock")) : null;
    const reuseHash =
      nativeBase === otaBase ||
      Boolean(
        nVer &&
        !nVer.startsWith("workspace:") &&
        nVer === extractKitLockVersion(getFileAt(otaBase, "bun.lock")),
      );
    const res = classify(
      platform,
      nativeBase,
      otaBase,
      reuseHash ? probe.nativeDepsHash : undefined,
    );
    if (!res.ok)
      decide(
        platform,
        "native-and-ota",
        `Deployed commit ${res.missing.slice(0, 7)} not found in git history`,
        otaBase,
        nativeBase,
      );
    else if (res.nativeTriggers.length)
      decide(
        platform,
        "native-and-ota",
        `Native changes since ${nativeBase.slice(0, 7)}: ${formatTriggers(res.nativeTriggers)} (OTA runs in parallel)`,
        otaBase,
        nativeBase,
      );
    else if (!res.frontendTriggers.length)
      decide(
        platform,
        "skip",
        `No ${platform} native or frontend changes since ${otaBase.slice(0, 7)} (backend/docs/web-only change)`,
        otaBase,
        nativeBase,
      );
    else
      decide(
        platform,
        "ota-only",
        `Frontend changes since ${otaBase.slice(0, 7)}: ${formatTriggers(res.frontendTriggers)} (skip native)`,
        otaBase,
        nativeBase,
      );
  }

  return {
    native,
    nativeRequired,
    nativeFallback,
    mobile,
    otaPlatforms,
    otaFirst: otaPlatforms,
    otaPostNative: [],
    skipped,
    runtime: mobile.length ? runtime : undefined,
    nativeDepsHashes,
    decisions,
  };
}

export function formatStepSummary(plan: ReleasePlan): string {
  const labels: Record<PlatformStrategy, string> = {
    skip: "Skip",
    "ota-only": "OTA-only (skip native)",
    "native-and-ota": "Native + OTA (in parallel)",
    "native-only": "Native build",
  };
  return [
    "### Mobile & Native Delivery Plan",
    "",
    "| Platform | Strategy | Reason |",
    "| --- | --- | --- |",
    ...plan.decisions.map(
      ({ platform, strategy, reason }) =>
        `| \`${platform}\` | ${labels[strategy]} | ${reason.replace(/\|/g, "\\|")} |`,
    ),
    "",
  ].join("\n");
}

export const formatGithubOutputs = (
  plan: ReleasePlan,
  extra: Record<string, string> = {},
): string =>
  [
    ...Object.entries(extra)
      .filter(([, v]) => v !== "")
      .map(([k, v]) => `${k}=${v}`),
    `native=${JSON.stringify(plan.native)}`,
    `mobile=${plan.mobile.join(" ")}`,
    `runtime=${plan.runtime ?? ""}`,
    `native_required=${JSON.stringify(plan.nativeRequired)}`,
    `native_fallback=${JSON.stringify(plan.nativeFallback)}`,
    `ota_platforms=${plan.otaPlatforms.join(" ")}`,
    `ota_first=${plan.otaPlatforms.join(" ")}`,
    "ota_post_native=",
    ...NATIVE_PLATFORMS.map((p) => `${p}_native_deps_hash=${plan.nativeDepsHashes?.[p] ?? ""}`),
  ].join("\n") + "\n";

if (import.meta.main) {
  const cwd = process.cwd(),
    deployKey = process.env.CONVEX_DEPLOY_KEY?.trim() || "";
  let convexUrl = process.env.CONVEX_URL?.trim() || "",
    siteUrl = process.env.CONVEX_SITE_URL?.trim() || "",
    hasProd = Boolean(siteUrl);
  if (deployKey) {
    const m = /^prod:([a-z0-9-]+)\|[^\s|]+$/.exec(deployKey),
      isDisposablProd = process.env.GITHUB_REPOSITORY === "disposabl-dev/disposabl";
    if (!m || (!isDisposablProd && deployKey.startsWith("prod:patient-giraffe-483|"))) {
      console.error("::error::Use this app's own Convex production key");
      process.exit(1);
    }
    hasProd = true;
    convexUrl ||= `https://${m[1]}.convex.cloud`;
    siteUrl ||=
      isDisposablProd && m[1] === "patient-giraffe-483"
        ? "https://www.disposabl.dev"
        : `https://${m[1]}.convex.site`;
  }
  let publicKey = process.env.ONE_UPDATES_PUBLIC_KEY?.trim() || "";
  if (!publicKey && process.env.OTA_SIGNING_KEY_PEM?.trim()) {
    const key = createPrivateKey(process.env.OTA_SIGNING_KEY_PEM);
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 OTA private key");
    publicKey = createPublicKey(key)
      .export({ type: "spki", format: "der" })
      .subarray(-32)
      .toString("base64");
  }
  const project = JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig;
  const isMacosTag = isMacosTagRef(process.env.GITHUB_REF, process.env.GITHUB_REF_NAME);
  const { targets } = resolveApp({
    ...project,
    updates: project.updates ? { runtimeVersion: project.updates.runtimeVersion ?? "" } : undefined,
  });
  const nativeTargets = targets.filter(
    (p): p is NativePlatform => p !== "web" && (!isMacosTag || p === "macos"),
  );
  const baseExtra = {
    has_prod: hasProd ? "true" : "",
    convex_url: convexUrl,
    site_url: siteUrl,
    public_key: publicKey,
  };
  const emit = (plan: ReleasePlan) => {
    const out = formatGithubOutputs(plan, baseExtra);
    if (process.env.GITHUB_OUTPUT)
      appendGithubOutput(process.env.GITHUB_OUTPUT, out.trimEnd().split("\n"));
    else process.stdout.write(out);
  };
  if (!hasProd || !nativeTargets.length) {
    emit({
      native: nativeTargets,
      nativeRequired: [],
      nativeFallback: [],
      mobile: [],
      otaPlatforms: [],
      otaFirst: [],
      otaPostNative: [],
      skipped: [],
      decisions: [],
    });
    process.exit(0);
  }
  const plan = await planRelease({
    cwd,
    project,
    siteUrl,
    publicKey: publicKey || undefined,
    signAndroid: process.env.SIGN_ANDROID === "true",
    forceNative: process.env.FORCE_NATIVE === "true",
    platforms: isMacosTag ? ["macos"] : undefined,
    includeMacosFrontend:
      process.env.FORCE_MACOS_FRONTEND === "true" ||
      process.env.INCLUDE_MACOS_FRONTEND === "true" ||
      process.env.GITHUB_EVENT_NAME === "schedule" ||
      isMacosTag,
  });
  emit(plan);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatStepSummary(plan));
  for (const d of plan.decisions) console.log(`[${d.platform}] ${d.strategy}: ${d.reason}`);
}
