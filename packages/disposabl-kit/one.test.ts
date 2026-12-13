import { expect, test } from "bun:test";
import project from "../../disposabl.json";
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
  });
  expect(targets).toEqual(platforms);
  expect(options.native).toEqual(app && { reactNative: false, app });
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
