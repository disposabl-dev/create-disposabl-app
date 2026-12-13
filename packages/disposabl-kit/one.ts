const supported = ["web", "android", "ios", "macos"] as const;

type Project = {
  name: string;
  id: string;
  scheme: string;
  platforms?: string[];
};

export function resolveApp({ name, id, scheme, platforms = [] }: Project) {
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

  return {
    targets,
    options: {
      app: {
        name,
        scheme,
        icon: { source: "./public/app-icon.png", backgroundColor: "#F8F5EF" },
      },
      web: { defaultRenderMode: "ssg" },
      native:
        apple || android
          ? {
              reactNative: false,
              app: {
                ...(apple && { ios: { bundleId: id } }),
                ...(android && { android: { applicationId: id } }),
              },
            }
          : false,
    },
  } as const;
}
