const supported = ["web", "android", "ios", "macos"] as const;

type Project = {
  name: string;
  id: string;
  scheme: string;
  platforms?: string[];
  updates?: { url: string; runtimeVersion: string };
};

export function resolveApp({
  name,
  id,
  scheme,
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

  const targets = supported.filter((p) => p === "web" || platforms.includes(p));
  const apple = targets.includes("ios") || targets.includes("macos");
  const android = targets.includes("android");
  const ota =
    (android || targets.includes("ios")) && updates?.url ? updates : undefined;
  if (ota && !/^https:\/\/[^/\s?#]+\/ota$/.test(ota.url)) {
    throw new Error("disposabl.json: updates.url must be https://<site>/ota");
  }
  if (ota && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(ota.runtimeVersion ?? "")) {
    throw new Error("disposabl.json: invalid updates.runtimeVersion");
  }

  return {
    targets,
    options: {
      app: {
        name,
        scheme,
        icon: { source: "./public/app-icon.png", backgroundColor: "#F8F5EF" },
      },
      web: { defaultRenderMode: "ssg", hydrate: "load", linkPrefetch: "viewport" },
      native:
        apple || android
          ? {
              reactNative: false,
              app: {
                ...(ota && { updates: ota }),
                ...(apple && { ios: { bundleId: id } }),
                ...(android && { android: { applicationId: id } }),
              },
            }
          : false,
    },
  } as const;
}
