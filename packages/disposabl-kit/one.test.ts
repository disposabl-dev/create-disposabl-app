import { expect, test } from "bun:test";
import project from "../../disposabl.json";
import { mobileCallback } from "./features";
import { resolveApp } from "./one";

const apple = { ios: { bundleId: project.id } };
const android = { android: { applicationId: project.id } };

test.each([
  [[], false],
  [["android"], android],
  [["ios"], apple],
  [["macos"], apple],
  [["android", "ios"], { ...android, ...apple }],
  [["android", "macos"], { ...android, ...apple }],
  [["ios", "macos"], apple],
  [["android", "ios", "macos"], { ...android, ...apple }],
] as const)("web plus %j", (native, app) => {
  const platforms = ["web", ...native];
  const { targets, options } = resolveApp({
    ...project,
    platforms: [...native].reverse(),
    updates: undefined,
  });
  expect(targets).toEqual(platforms);
  expect(options.native).toEqual(app && { reactNative: false, app });
});

const updates = {
  url: "https://example.convex.site/ota",
  runtimeVersion: "1.0",
};

test.each(["ios", "android", "macos"])("OTA settings for %s", (platform) => {
  const { native } = resolveApp({
    ...project,
    platforms: [platform],
    updates,
  }).options;
  expect(native && native.app.updates).toEqual(
    platform === "macos" ? undefined : updates,
  );
});

test("an empty update URL disables OTA", () => {
  const { native } = resolveApp({
    ...project,
    platforms: ["ios"],
    updates: { ...updates, url: "" },
  }).options;
  expect(native && native.app.updates).toBeUndefined();
});

test("reject insecure update hosts and unsafe runtime paths", () => {
  const app = { ...project, platforms: ["android"] };
  expect(() =>
    resolveApp({
      ...app,
      updates: { ...updates, url: "http://example.org/ota" },
    }),
  ).toThrow("updates.url");
  expect(() =>
    resolveApp({ ...app, updates: { ...updates, runtimeVersion: "../other" } }),
  ).toThrow("runtimeVersion");
});

test("mobile sign-in returns to the scheme registered by One", () => {
  const { app } = resolveApp(project).options;
  expect(mobileCallback).toBe(app.scheme + "://auth/callback");
});

test("the starter includes the configured app icon", async () => {
  const { icon } = resolveApp(project).options.app;
  const file = Bun.file(
    new URL(`../../apps/app/${icon.source}`, import.meta.url),
  );
  expect(await file.exists()).toBe(true);
});

test("web is the default and duplicate selections are ignored", () => {
  expect(resolveApp({ ...project, platforms: ["web", "web"] })).toEqual(
    resolveApp({ ...project, platforms: undefined }),
  );
});

test("reject unsupported platforms", () => {
  expect(() => resolveApp({ ...project, platforms: ["andriod"] })).toThrow(
    "andriod",
  );
});
