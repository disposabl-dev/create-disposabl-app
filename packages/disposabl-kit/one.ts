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
  scheme: string;
  icon?: string;
  iconBackgroundColor?: string;
  orientation?: string;
  platforms?: string[];
  updates?: { runtimeVersion: string };
};

export function resolveApp({
  name,
  id,
  scheme,
  icon = "./public/app-icon.png",
  iconBackgroundColor = "#F8F5EF",
  orientation,
  platforms = [],
  updates,
}: Project) {
  if (!Array.isArray(platforms)) {
    throw new Error("disposabl.json: platforms must be an array");
  }
  for (const platform of platforms) {
    if (!supported.some((target) => target === platform)) {
      throw new Error(`disposabl.json: unsupported platform "${platform}"`);
    }
  }
  let resolvedOrientation: Orientation | undefined;
  if (orientation !== undefined) {
    if (!isOrientation(orientation)) {
      throw new Error(
        `disposabl.json: unsupported orientation "${String(orientation)}" (expected ${orientations.join(", ")})`,
      );
    }
    resolvedOrientation = orientation;
  }

  const targets = nativeTargets.filter((p) => p === "web" || platforms.includes(p));
  const apple = targets.includes("ios") || targets.includes("macos");
  const android = targets.includes("android");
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
      app: {
        name,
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
              app: {
                ...(resolvedOrientation && { orientation: resolvedOrientation }),
                ...(ota && { updates: ota }),
                ...(apple && { ios: { bundleId: id } }),
                ...(android && { android: { applicationId: id } }),
              },
            }
          : false,
    },
  } as const;
}
