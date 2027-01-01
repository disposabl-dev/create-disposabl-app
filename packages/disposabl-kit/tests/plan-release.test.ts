import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../scripts/_util";
import {
  computeNativeDepsHash,
  detectNativeChanges,
  getFilePlatformScope,
  NATIVE_BASELINE_REF_PREFIX,
  planRelease,
  type ProjectConfig,
} from "../scripts/plan-release";

const baseProject: ProjectConfig = {
  name: "Test App",
  id: "dev.example.testapp",
  scheme: "testapp",
  platforms: ["web", "android", "ios", "macos"],
  features: ["authentication"],
  updates: { runtimeVersion: "1.0" },
};

const { publicKey: edPub, privateKey: edPriv } = generateKeyPairSync("ed25519");
const rawPubBase64 = edPub.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");

function makeRepo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "plan-release-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  const writeFiles = (map: Record<string, string>) => {
    for (const [rel, content] of Object.entries(map)) {
      const p = join(dir, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    }
  };
  const commit = (msg: string, updates: Record<string, string>) => {
    writeFiles(updates);
    git("add", "-A");
    git("commit", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  const sha = commit("init", files);
  return {
    dir,
    git,
    writeFiles,
    commit,
    initialSha: sha,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function makeSignedOtaFetch(
  entries: Record<string, { gitCommit: string; nativeDepsHash?: string }>,
  macos?: { gitCommit: string; nativeDepsHash?: string },
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/updates/macos/release-meta.json")) {
      return macos
        ? new Response(JSON.stringify(macos), { status: 200 })
        : new Response("not found", { status: 404 });
    }
    for (const [platform, meta] of Object.entries(entries)) {
      const prefix = `/ota/${platform}/1.0`;
      const manifest = JSON.stringify({
        runtimeVersion: "1.0",
        format: `one-${platform}-source-v1`,
        ...(platform === "android"
          ? { applicationId: baseProject.id }
          : { bundleIdentifier: baseProject.id }),
        metadata: meta,
      });
      const manifestBytes = Buffer.from(manifest, "utf8");
      if (url.endsWith(`${prefix}/manifest.json`))
        return new Response(manifestBytes, { status: 200 });
      const sigPath = `${prefix}/assets/${sha256(manifestBytes, "base64url")}.sig`;
      if (url.endsWith(sigPath))
        return new Response(sign(null, manifestBytes, edPriv), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

describe("plan-release regressions & fixes", () => {
  test("probe.nativeDepsHash from parallel OTA never masks failed native rebuild", async () => {
    const kitLock = (v: string) =>
      `{\n  "packages": {\n    "@disposabl/kit": ["@disposabl/kit@${v}", "", {}, "sha512-x"]\n  }\n}\n`;
    const oneTs = readFileSync(join(import.meta.dir, "../one.ts"), "utf8");
    const deliverIos = readFileSync(join(import.meta.dir, "../scripts/deliver-ios.ts"), "utf8");
    const repo = makeRepo({
      "disposabl.json": JSON.stringify(baseProject, null, 2),
      "bun.lock": kitLock("1.0.0"),
      "apps/app/routes/index.tsx": "export default () => 1\n",
      "node_modules/@disposabl/kit/one.ts": oneTs,
      "node_modules/@disposabl/kit/scripts/deliver-ios.ts": deliverIos,
    });
    try {
      const shaA = repo.initialSha;
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}ios`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}android`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}macos`, shaA);

      // Commit B upgrades @disposabl/kit (changing native code); OTA succeeds stamping new hash, native fails (ref stays at A).
      const shaB = repo.commit("upgrade kit", { "bun.lock": kitLock("1.1.0") });
      const shaC = repo.commit("js edit", {
        "apps/app/routes/index.tsx": "export default () => 2\n",
      });
      expect(shaC).not.toBe(shaB);

      const headIosHash = computeNativeDepsHash(repo.dir, "ios", baseProject)!;
      const headAndroidHash = computeNativeDepsHash(repo.dir, "android", baseProject)!;
      const headMacosHash = computeNativeDepsHash(repo.dir, "macos", baseProject)!;
      const plan = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch(
          {
            ios: { gitCommit: shaB, nativeDepsHash: headIosHash },
            android: { gitCommit: shaB, nativeDepsHash: headAndroidHash },
          },
          { gitCommit: shaA, nativeDepsHash: headMacosHash },
        ),
      });

      expect(plan.nativeRequired).toContain("ios");
      expect(plan.nativeRequired).toContain("android");
      expect(plan.decisions.find((d) => d.platform === "ios")?.strategy).toBe("native-and-ota");
      expect(plan.decisions.find((d) => d.platform === "android")?.strategy).toBe("native-and-ota");
    } finally {
      repo.cleanup();
    }
  });

  test("probe.nativeDepsHash still allows genuine OTA when kit version at nativeBase matches otaBase", async () => {
    const kitLock = (v: string) =>
      `{\n  "packages": {\n    "@disposabl/kit": ["@disposabl/kit@${v}", "", {}, "sha512-x"]\n  }\n}\n`;
    const oneTs = readFileSync(join(import.meta.dir, "../one.ts"), "utf8");
    const deliverIos = readFileSync(join(import.meta.dir, "../scripts/deliver-ios.ts"), "utf8");
    const repo = makeRepo({
      "disposabl.json": JSON.stringify(baseProject, null, 2),
      "bun.lock": kitLock("1.0.0"),
      "apps/app/routes/index.tsx": "export default () => 1\n",
      "node_modules/@disposabl/kit/one.ts": oneTs,
      "node_modules/@disposabl/kit/scripts/deliver-ios.ts": deliverIos,
    });
    try {
      const shaA = repo.initialSha;
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}ios`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}android`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}macos`, shaA);

      // Commit B is JS-only OTA (same kit 1.0.0), Commit C bumps kit 1.0.0 -> 1.0.1 with identical native deps hash.
      const shaB = repo.commit("js edit", {
        "apps/app/routes/index.tsx": "export default () => 2\n",
      });
      repo.commit("js-only kit bump", { "bun.lock": kitLock("1.0.1") });

      const headIosHash = computeNativeDepsHash(repo.dir, "ios", baseProject)!;
      const headAndroidHash = computeNativeDepsHash(repo.dir, "android", baseProject)!;
      const headMacosHash = computeNativeDepsHash(repo.dir, "macos", baseProject)!;
      const plan = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch(
          {
            ios: { gitCommit: shaB, nativeDepsHash: headIosHash },
            android: { gitCommit: shaB, nativeDepsHash: headAndroidHash },
          },
          { gitCommit: shaA, nativeDepsHash: headMacosHash },
        ),
      });

      expect(plan.nativeRequired).toEqual([]);
      expect(plan.otaPlatforms).toEqual(["android", "ios"]);
      expect(plan.decisions.find((d) => d.platform === "macos")?.strategy).toBe("skip");
    } finally {
      repo.cleanup();
    }
  });

  test("macos-v* tag ref restricts planRelease to macos only", async () => {
    const repo = makeRepo({
      "disposabl.json": JSON.stringify(baseProject, null, 2),
      "apps/app/routes/index.tsx": "export default () => 1\n",
      "apps/app/native/ios/App.swift": "// v1\n",
      "apps/app/native/android/App.kt": "// v1\n",
    });
    const prevRef = process.env.GITHUB_REF;
    const prevRefName = process.env.GITHUB_REF_NAME;
    try {
      const shaA = repo.initialSha;
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}ios`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}android`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}macos`, shaA);
      repo.commit("mobile native + frontend edit", {
        "apps/app/native/ios/App.swift": "// v2\n",
        "apps/app/native/android/App.kt": "// v2\n",
        "apps/app/routes/index.tsx": "export default () => 2\n",
      });

      process.env.GITHUB_REF = "refs/tags/macos-v1.0.0";
      process.env.GITHUB_REF_NAME = "macos-v1.0.0";
      const plan = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        includeMacosFrontend: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch({}, { gitCommit: shaA }),
      });

      expect(plan.native).toEqual(["macos"]);
      expect(plan.nativeRequired).toEqual(["macos"]);
      expect(plan.mobile).toEqual([]);
      expect(plan.otaPlatforms).toEqual([]);
      expect(plan.decisions.map((d) => d.platform)).toEqual(["macos"]);
    } finally {
      if (prevRef === undefined) delete process.env.GITHUB_REF;
      else process.env.GITHUB_REF = prevRef;
      if (prevRefName === undefined) delete process.env.GITHUB_REF_NAME;
      else process.env.GITHUB_REF_NAME = prevRefName;
      repo.cleanup();
    }
  });

  test("deliver-ios.ts STAMP_PY is hashed and detected for iOS even without notifications", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-release-stamp-"));
    try {
      const oneTs = readFileSync(join(import.meta.dir, "../one.ts"), "utf8");
      const makeDeliver = (body: string) =>
        `const STAMP_PY = \`\n${body}\n\`;\nexport const x = 1;\n`;
      mkdirSync(join(dir, "packages/disposabl-kit/scripts"), { recursive: true });
      writeFileSync(join(dir, "packages/disposabl-kit/one.ts"), oneTs);
      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/deliver-ios.ts"),
        makeDeliver("print('v1')"),
      );
      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/NotificationService.swift"),
        "// swift v1",
      );

      const noNotif: ProjectConfig = { ...baseProject, features: ["authentication"] };
      const withNotif: ProjectConfig = {
        ...baseProject,
        features: ["authentication", "notifications"],
      };

      const h1 = computeNativeDepsHash(dir, "ios", noNotif);
      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/NotificationService.swift"),
        "// swift v2",
      );
      const h2 = computeNativeDepsHash(dir, "ios", noNotif);
      expect(h2).toBe(h1); // NotificationService.swift still gated on notifications

      const n1 = computeNativeDepsHash(dir, "ios", withNotif);
      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/NotificationService.swift"),
        "// swift v3",
      );
      const n2 = computeNativeDepsHash(dir, "ios", withNotif);
      expect(n2).not.toBe(n1);

      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/deliver-ios.ts"),
        makeDeliver("print('v2')"),
      );
      const h3 = computeNativeDepsHash(dir, "ios", noNotif);
      expect(h3).not.toBe(h1); // STAMP_PY change MUST change hash without notifications!

      writeFileSync(
        join(dir, "packages/disposabl-kit/scripts/deliver-ios.ts"),
        `const STAMP_PY = \`\nprint('v2')\n\`;\nexport const x = 2;\n`,
      );
      const h4 = computeNativeDepsHash(dir, "ios", noNotif);
      expect(h4).not.toBe(h3); // TypeScript signing/entitlement changes outside STAMP_PY MUST also bust hash!

      expect(
        detectNativeChanges({
          platform: "ios",
          changedFiles: ["packages/disposabl-kit/scripts/deliver-ios.ts"],
          headProject: noNotif,
        }),
      ).toEqual(["packages/disposabl-kit/scripts/deliver-ios.ts"]);
      expect(
        detectNativeChanges({
          platform: "android",
          changedFiles: ["packages/disposabl-kit/scripts/deliver-ios.ts"],
          headProject: noNotif,
        }),
      ).toEqual([]);
      expect(
        detectNativeChanges({
          platform: "macos",
          changedFiles: ["packages/disposabl-kit/scripts/deliver-ios.ts"],
          headProject: noNotif,
        }),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("web-only changes skip mobile/macos and macOS batches shared frontend", async () => {
    const repo = makeRepo({
      "disposabl.json": JSON.stringify(baseProject, null, 2),
      "apps/app/routes/index.tsx": "export default () => 1\n",
      "apps/app/public/robots.txt": "User-agent: *\n",
    });
    try {
      const shaA = repo.initialSha;
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}ios`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}android`, shaA);
      repo.git("update-ref", `${NATIVE_BASELINE_REF_PREFIX}macos`, shaA);

      // Web-only public file change -> skip all native & OTA
      repo.commit("web robots edit", {
        "apps/app/public/robots.txt": "User-agent: *\nDisallow:\n",
      });
      const webOnly = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch(
          { ios: { gitCommit: shaA }, android: { gitCommit: shaA } },
          { gitCommit: shaA },
        ),
      });
      expect(webOnly.nativeRequired).toEqual([]);
      expect(webOnly.otaPlatforms).toEqual([]);
      expect(webOnly.skipped).toEqual(["android", "ios", "macos"]);

      // Shared frontend edit -> mobile gets OTA-only, macOS skips on normal push, builds with includeMacosFrontend
      repo.commit("shared ui edit", { "apps/app/routes/index.tsx": "export default () => 2\n" });
      const normalPush = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch(
          { ios: { gitCommit: shaA }, android: { gitCommit: shaA } },
          { gitCommit: shaA },
        ),
      });
      expect(normalPush.nativeRequired).toEqual([]);
      expect(normalPush.otaPlatforms).toEqual(["android", "ios"]);
      expect(normalPush.decisions.find((d) => d.platform === "macos")?.strategy).toBe("skip");

      const dispatched = await planRelease({
        cwd: repo.dir,
        project: baseProject,
        siteUrl: "https://example.convex.site",
        publicKey: rawPubBase64,
        signAndroid: true,
        includeMacosFrontend: true,
        retryDelaysMs: [],
        fetchImpl: makeSignedOtaFetch(
          { ios: { gitCommit: shaA }, android: { gitCommit: shaA } },
          { gitCommit: shaA },
        ),
      });
      expect(dispatched.nativeRequired).toEqual(["macos"]);
      expect(dispatched.otaPlatforms).toEqual(["android", "ios"]);
      expect(getFilePlatformScope("apps/app/_desktop.ts")).toBe("macos");
      expect(getFilePlatformScope("apps/app/_commands.ts")).toBe("macos");
      expect(getFilePlatformScope("apps/app/routes/_desktop.ts")).toBe("macos");
      expect(getFilePlatformScope("apps/app/routes/_commands.ts")).toBe("macos");
    } finally {
      repo.cleanup();
    }
  });
});
