import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveLocales } from "./i18n";
import { syncI18n } from "./scripts/i18n";

const nativeTargets = ["web", "android", "ios", "macos"] as const;
const orientations = ["default", "portrait", "landscape"] as const;
const supported = [
  ...nativeTargets,
  "api",
  "mcp",
  "cli",
  "sdk",
  "claude-plugin",
  "codex-plugin",
] as const;

type Orientation = (typeof orientations)[number];

function isOrientation(value: string): value is Orientation {
  return orientations.some((allowed) => allowed === value);
}

type Project = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  icon?: string;
  iconBackgroundColor?: string;
  orientation?: string;
  locales?: string[];
  platforms?: string[];
  features?: string[];
  updates?: { runtimeVersion: string };
};

export type ResolveAppExtras = {
  androidModules?: {
    sources: readonly string[];
    dependencies?: readonly string[];
  };
  bunPlugins?: readonly unknown[];
  nativePublic?: boolean | readonly string[];
};

export function resolveApp(
  {
    name,
    id,
    androidId = id,
    macosId = id,
    version,
    scheme,
    icon = "./public/app-icon.png",
    iconBackgroundColor = "#F8F5EF",
    orientation = "default",
    locales,
    platforms = [],
    updates,
  }: Project,
  extras?: ResolveAppExtras,
) {
  if (!Array.isArray(platforms)) {
    throw new Error("disposabl.json: platforms must be an array");
  }
  for (const platform of platforms) {
    if (!supported.some((target) => target === platform)) {
      throw new Error(`disposabl.json: unsupported platform "${platform}"`);
    }
  }
  if (!isOrientation(orientation)) {
    throw new Error(
      `disposabl.json: unsupported orientation "${String(orientation)}" (expected ${orientations.join(", ")})`,
    );
  }
  const resolvedOrientation: Orientation = orientation;
  const resolvedLocales = locales !== undefined ? resolveLocales(locales) : undefined;
  const iosInfoPlist = resolvedLocales
    ? {
        CFBundleLocalizations: resolvedLocales,
        ...(resolvedLocales[0] !== "en" ? { CFBundleDevelopmentRegion: resolvedLocales[0] } : {}),
      }
    : undefined;

  const targets = nativeTargets.filter((p) => p === "web" || platforms.includes(p));
  const apple = targets.includes("ios") || targets.includes("macos");
  const android = targets.includes("android");
  const desktop =
    process.env.DISPOSABL_MACOS_BUILD === "1" || process.env.ONE_PLATFORM === "macos";
  const mobile = android || targets.includes("ios");
  const site = process.env.CONVEX_SITE_URL;
  if (updates && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(updates.runtimeVersion ?? "")) {
    throw new Error("disposabl.json: invalid updates.runtimeVersion");
  }
  const ota =
    mobile && updates && site && process.env.ONE_UPDATES_PUBLIC_KEY
      ? { url: new URL("/ota", site).href, runtimeVersion: updates.runtimeVersion }
      : undefined;
  if (ota && !ota.url.startsWith("https://")) {
    throw new Error("Mobile updates require an HTTPS Convex site.");
  }

  return {
    targets,
    options: {
      ...(extras?.bunPlugins?.length ? { bun: { plugins: extras.bunPlugins as never } } : {}),
      app: {
        name,
        ...(version && { version }),
        scheme: scheme.toLowerCase(),
        icon: { source: icon, backgroundColor: iconBackgroundColor },
      },
      web: {
        defaultRenderMode: "ssg",
      },
      native:
        apple || android
          ? {
              reactNative: false,
              ...(extras?.nativePublic !== undefined ? { public: extras.nativePublic as never } : {}),
              ...(android && extras?.androidModules ? { androidModules: extras.androidModules } : {}),
              app: {
                orientation: resolvedOrientation,
                ...(ota && { updates: ota }),
                ...(apple && {
                  ios: {
                    bundleId: desktop ? macosId : id,
                    ...(iosInfoPlist ? { infoPlist: iosInfoPlist } : {}),
                  },
                }),
                ...(android && { android: { applicationId: androidId } }),
              },
            }
          : false,
    },
  } as const;
}

/**
 * Validate `disposabl.json` locales against `apps/app/locales/*.json`, emit typed
 * `apps/app/generated/i18n.ts` (bundling only the default locale inline), write
 * content-hashed `apps/app/public/locales/<locale>.<hash>.json` for lazy per-user caching,
 * and exclude `public/locales/` from native binaries so 50+ locales never bloat app size.
 */
export function configureI18n(project: Project, config: ImportMeta): ResolveAppExtras {
  const result = syncI18n(project, config.dir);
  return {
    nativePublic: result.nativePublic,
  };
}

// One compiles Kotlin from the app source tree. Keep Play Billing and its Gradle
// dependency out of builds that don't use it, including after a feature toggle.
export function configurePayments(project: Project, config: ImportMeta): ResolveAppExtras {
  const dir = join(config.dir, "generated");
  mkdirSync(dir, { recursive: true });
  const sync = (name: string, content: string) => {
    const path = join(dir, name);
    if (!existsSync(path) || readFileSync(path, "utf8") !== content) writeFileSync(path, content);
  };
  const base = 'export { createStore } from "@disposabl/kit/client/payments"\n';
  sync("store.ts", base);
  if (!project.platforms?.includes("android") || !project.features?.includes("payments")) {
    sync("store.android.ts", base);
    return {};
  }
  sync("PlayBilling.kt", readFileSync(join(import.meta.dir, "client/payments/PlayBilling.kt"), "utf8"));
  // One replaces this initial declaration with its own bindings during native builds.
  if (!existsSync(join(dir, "PlayBilling.d.kt.ts"))) {
    sync("PlayBilling.d.kt.ts", 'export declare const PlayBilling: import("@disposabl/kit/client/payments").PlayBillingBridge\n');
  }
  sync("store.android.ts", `import type { PaymentsCatalog } from "@disposabl/kit/payments"
import { createGoogleStore } from "@disposabl/kit/client/payments/google"
import { PlayBilling } from "./PlayBilling.kt"

export function createStore(catalog: PaymentsCatalog) {
  return createGoogleStore(catalog, PlayBilling)
}
`);
  return {
    androidModules: {
      sources: ["generated/PlayBilling.kt"],
      dependencies: ["com.android.billingclient:billing:9.1.0"],
    },
  };
}
