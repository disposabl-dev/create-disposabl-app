import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
const isOrientation = (v: string): v is Orientation => orientations.some((a) => a === v);

type AppManifest = {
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
  platforms?: string[];
  features?: string[];
  updates?: { runtimeVersion: string };
};
export type ResolveAppExtras = { bunPlugins?: readonly unknown[] };

export function resolveApp(
  {
    name,
    id,
    androidId = id,
    macosId = id,
    version,
    scheme,
    icon = "./public/app-icon.png",
    iconDark,
    iconBackgroundColor = "#F8F5EF",
    iconDarkBackgroundColor,
    orientation = "default",
    platforms = [],
    features,
    updates,
  }: AppManifest,
  extras?: ResolveAppExtras,
) {
  if (!Array.isArray(platforms)) throw new Error("disposabl.json: platforms must be an array");
  for (const p of platforms)
    if (!supported.some((t) => t === p))
      throw new Error(`disposabl.json: unsupported platform "${p}"`);
  if (!isOrientation(orientation))
    throw new Error(
      `disposabl.json: unsupported orientation "${String(orientation)}" (expected ${orientations.join(", ")})`,
    );
  const resolvedOrientation: Orientation = orientation;

  const targets = nativeTargets.filter((p) => p === "web" || platforms.includes(p));
  const apple = targets.includes("ios") || targets.includes("macos"),
    android = targets.includes("android");
  const desktop = process.env.DISPOSABL_MACOS_BUILD === "1" || process.env.ONE_PLATFORM === "macos";
  const isOneDev =
    process.argv.slice(2).find((arg) => !arg.startsWith("-")) === "dev" &&
    process.env.NODE_ENV !== "production" &&
    !process.env.GITHUB_ACTIONS;
  const canvasDev = process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === "1";
  const nativeCanvasBridge = canvasDev || isOneDev;
  const disposablEnv = process.env.DISPOSABL_ENV?.trim().toLowerCase() ?? "";
  const convexDeployment = process.env.CONVEX_DEPLOYMENT?.trim().split(/\s+/)[0] ?? "";
  const isSimulatorBuild =
    process.env.ONE_PLATFORM === "ios-simulator" ||
    process.argv.some(
      (arg, i, arr) =>
        arg === "ios-simulator" ||
        arg === "--target=ios-simulator" ||
        (arg === "--target" && arr[i + 1] === "ios-simulator"),
    );
  const githubRef = process.env.GITHUB_REF?.trim() ?? "";
  const isNonMainCi =
    process.env.GITHUB_ACTIONS === "true" &&
    Boolean(githubRef) &&
    githubRef !== "refs/heads/main" &&
    !githubRef.startsWith("refs/tags/");
  const nonProductionEnv: string | null = process.env.CONVEX_PREVIEW_NAME?.trim()
    ? "preview"
    : disposablEnv && disposablEnv !== "production"
      ? disposablEnv
      : /^(dev|local):/i.test(convexDeployment) || isSimulatorBuild || nativeCanvasBridge
        ? "development"
        : isNonMainCi && disposablEnv !== "production"
          ? "preview"
          : null;
  const mobile = android || targets.includes("ios");
  const notifications = features?.includes("notifications") && mobile && !desktop;
  const googleServicesFile = process.env.DISPOSABL_GOOGLE_SERVICES_FILE,
    site = process.env.CONVEX_SITE_URL;
  if (updates && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(updates.runtimeVersion ?? ""))
    throw new Error("disposabl.json: invalid updates.runtimeVersion");
  const ota =
    mobile && updates && site && process.env.ONE_UPDATES_PUBLIC_KEY
      ? { url: new URL("/ota", site).href, runtimeVersion: updates.runtimeVersion }
      : undefined;
  if (ota && !ota.url.startsWith("https://"))
    throw new Error("Mobile updates require an HTTPS Convex site.");

  const resolvedScheme =
    canvasDev && desktop ? `${scheme.toLowerCase()}-canvas` : scheme.toLowerCase();
  const resolvedMacosId = canvasDev && desktop ? `${macosId}.canvas-dev` : macosId;

  return {
    targets,
    options: {
      ...(extras?.bunPlugins?.length ? { bun: { plugins: extras.bunPlugins as never } } : {}),
      app: {
        name,
        ...(version && { version }),
        scheme: resolvedScheme,
        ...(nonProductionEnv ? { meta: { environment: nonProductionEnv } } : {}),
        icon: {
          source: icon,
          backgroundColor: iconBackgroundColor,
          ...(iconDark && {
            dark: {
              source: iconDark,
              ...(iconDarkBackgroundColor && { backgroundColor: iconDarkBackgroundColor }),
            },
            tinted: { source: iconDark },
          }),
        },
      },
      ...(nativeCanvasBridge
        ? { router: { linking: { exclude: ["/__canvas", "/__canvas/control"] as string[] } } }
        : {}),
      nativeCompiler: {
        define: {
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV": JSON.stringify(
            nativeCanvasBridge ? "1" : "0",
          ),
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_EPHEMERAL": JSON.stringify(
            canvasDev && desktop ? "1" : "0",
          ),
          ...(nonProductionEnv
            ? { "process.env.DISPOSABL_ENV": JSON.stringify(nonProductionEnv) }
            : {}),
        } as Record<string, string>,
      },
      web: { defaultRenderMode: "ssg", linkPrefetch: "intent", skewProtection: true },
      build: { securityScan: { level: "error", safePatterns: ["phc_"] as string[] } },
      native:
        apple || android
          ? {
              reactNative: false,
              app: {
                orientation: resolvedOrientation,
                ...(notifications && {
                  notifications: {
                    push: true,
                    apsEnvironment:
                      process.env.DISPOSABL_APNS_ENV === "production"
                        ? ("production" as const)
                        : ("development" as const),
                  },
                }),
                ...(ota && { updates: ota }),
                ...(apple && { ios: { bundleId: desktop ? resolvedMacosId : id } }),
                ...(android && {
                  android: {
                    applicationId: androidId,
                    ...(notifications && googleServicesFile && { googleServicesFile }),
                  },
                }),
              },
            }
          : false,
    },
  } as const;
}

export function configurePayments(app: AppManifest, config: ImportMeta): ResolveAppExtras {
  const dir = join(config.dir, "generated"),
    billingDir = join(dir, "play-billing");
  mkdirSync(dir, { recursive: true });
  const sync = (path: string, content: string) => {
    if (existsSync(path) && readFileSync(path, "utf8") === content) return;
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, content);
    renameSync(tmp, path);
  };
  sync(
    join(dir, "push.ts"),
    `export const environment = "${process.env.DISPOSABL_APNS_ENV === "production" ? "production" : "sandbox"}" as const\n`,
  );
  const base = 'export { createStore } from "@disposabl/kit/client/payments"\n';
  sync(join(dir, "store.ts"), base);
  rmSync(join(dir, "PlayBilling.kt"), { force: true });
  rmSync(join(dir, "PlayBilling.d.kt.ts"), { force: true });
  if (!app.platforms?.includes("android") || !app.features?.includes("payments")) {
    sync(join(dir, "store.android.ts"), base);
    rmSync(billingDir, { recursive: true, force: true });
    return {};
  }
  mkdirSync(billingDir, { recursive: true });
  sync(
    join(billingDir, "PlayBilling.kt"),
    readFileSync(join(import.meta.dir, "client/payments/PlayBilling.kt"), "utf8"),
  );
  sync(
    join(billingDir, "one.android.json"),
    JSON.stringify({ dependencies: ["com.android.billingclient:billing:9.1.0"] }, null, 2) + "\n",
  );
  if (!existsSync(join(billingDir, "PlayBilling.d.kt.ts"))) {
    sync(
      join(billingDir, "PlayBilling.d.kt.ts"),
      'export declare const PlayBilling: import("@disposabl/kit/client/payments").PlayBillingBridge\n',
    );
  }
  sync(
    join(dir, "store.android.ts"),
    `import type { PaymentsCatalog } from "@disposabl/kit/payments"\nimport { createGoogleStore } from "@disposabl/kit/client/payments/google"\nimport { PlayBilling } from "./play-billing/PlayBilling.kt"\n\nexport function createStore(catalog: PaymentsCatalog) {\n  return createGoogleStore(catalog, PlayBilling)\n}\n`,
  );
  return {};
}
