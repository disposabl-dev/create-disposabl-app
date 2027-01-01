import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deliverAndroid,
  isPlayFirstUploadRequiredError,
  preflightAndroidStoreDelivery,
} from "../scripts/deliver-android";
import {
  createPlayClient,
  isPlayPackageNotFoundError,
  resolveStoreVersion,
} from "../scripts/store-version";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeFakeServiceAccountJson(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "test-project",
    client_email: "ci@test-project.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

describe("Play package-not-found and first-upload error classification", () => {
  test("classifies 404 package/application not found errors accurately", () => {
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package not found: com.example.offx.",
        message: "Google Play POST /edits: HTTP 404 Package not found: com.example.offx.",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package not found: com.example.track",
        message: "Google Play POST /edits: HTTP 404 Package not found: com.example.track",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "",
        message:
          "Google Play POST /edits/edit-1/bundles: HTTP 404 Package not found: com.example.release",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package com.example.track not found",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package 'com.example.app' was not found.",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "No application was found for the given package name.",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Application not found",
      }),
    ).toBe(true);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Track not found: beta",
      }),
    ).toBe(false);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Edit not found",
      }),
    ).toBe(false);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package edit 123 not found",
      }),
    ).toBe(false);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Package track internal not found",
      }),
    ).toBe(false);
    expect(
      isPlayPackageNotFoundError({
        status: 404,
        apiMessage: "Edit not found for package com.example.app",
      }),
    ).toBe(false);
    expect(
      isPlayPackageNotFoundError({
        status: 403,
        apiMessage: "The caller does not have permission",
      }),
    ).toBe(false);
  });

  test("classifies first manual Play Console upload errors without matching unrelated 400/403 errors", () => {
    expect(
      isPlayFirstUploadRequiredError({
        status: 403,
        apiMessage: "You must upload an APK or App Bundle through the Google Play Console first.",
      }),
    ).toBe(true);
    expect(
      isPlayFirstUploadRequiredError({
        status: 400,
        apiMessage: "Version code 30001 has already been used.",
      }),
    ).toBe(false);
    expect(
      isPlayFirstUploadRequiredError({
        status: 403,
        apiMessage: "The caller does not have permission",
      }),
    ).toBe(false);
  });
});

describe("preflightAndroidStoreDelivery and deliverAndroid", () => {
  const serviceAccountJson = makeFakeServiceAccountJson();

  test("preflight returns setup_required on HTTP 404 Package not found", async () => {
    const api = createPlayClient("com.example.offx", "access-token", (async () =>
      Response.json(
        { error: { code: 404, message: "Package not found: com.example.offx." } },
        { status: 404 },
      )) as unknown as typeof fetch);

    const res = await preflightAndroidStoreDelivery(api, "com.example.offx");
    expect(res).toEqual({
      status: "setup_required",
      reason: "package_not_found",
      message: 'Package "com.example.offx" was not found in Google Play Console (HTTP 404).',
    });
  });

  test("preflight rethrows HTTP 403 permission errors", async () => {
    const api = createPlayClient("com.example.offx", "access-token", (async () =>
      Response.json(
        { error: { code: 403, message: "The caller does not have permission" } },
        { status: 403 },
      )) as unknown as typeof fetch);

    await expect(preflightAndroidStoreDelivery(api, "com.example.offx")).rejects.toThrow(
      /HTTP 403/,
    );
  });

  test("deliverAndroid returns skipped when credentials are not configured", async () => {
    const dir = makeTempDir("deliver-android-skip-");
    try {
      const aabPath = join(dir, "app.aab");
      writeFileSync(aabPath, "fake-aab");
      const logs: string[] = [];
      const summaries: string[] = [];

      const res = await deliverAndroid(aabPath, {
        cwd: dir,
        env: {},
        log: (l) => logs.push(l),
        summary: (s) => summaries.push(s),
      });
      expect(res).toEqual({ status: "skipped", reason: "missing_credentials" });
      expect(logs.some((l) => l.includes("Skipping automatic Google Play"))).toBe(true);
      expect(summaries.some((s) => s.includes("Skipped"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deliverAndroid marks setup_required without failing CI on 404 Package not found", async () => {
    const dir = makeTempDir("deliver-android-404-");
    try {
      const aabPath = join(dir, "app.aab");
      writeFileSync(aabPath, "fake-aab");
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "OffX", id: "com.example.offx", version: "1.0.0" }),
      );

      const requestedUrls: string[] = [];
      const logs: string[] = [];
      const summaries: string[] = [];
      const fetchImpl = (async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requestedUrls.push(url);
        if (url === "https://oauth2.googleapis.com/token") {
          return Response.json({ access_token: "play-token" });
        }
        if (url.endsWith("/applications/com.example.offx/edits")) {
          return Response.json(
            { error: { code: 404, message: "Package not found: com.example.offx." } },
            { status: 404 },
          );
        }
        return Response.json({}, { status: 500 });
      }) as unknown as typeof fetch;

      const res = await deliverAndroid(aabPath, {
        cwd: dir,
        env: {
          GOOGLE_PLAY_SERVICE_ACCOUNT: serviceAccountJson,
          APP_BUILD_NUMBER: "30010",
        },
        fetchImpl,
        log: (l) => logs.push(l),
        summary: (s) => summaries.push(s),
      });

      expect(res).toEqual({
        status: "setup_required",
        packageName: "com.example.offx",
        reason: "package_not_found",
        message: 'Package "com.example.offx" was not found in Google Play Console (HTTP 404).',
      });
      expect(requestedUrls.some((u) => u.includes("/bundles"))).toBe(false);
      expect(logs.some((l) => l.includes("Setup required") && l.includes("com.example.offx"))).toBe(
        true,
      );
      expect(
        summaries.some(
          (s) =>
            s.includes("Google Play Testing") &&
            s.includes("Setup required") &&
            s.includes("com.example.offx"),
        ),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deliverAndroid deletes uncommitted edit and returns setup_required when Play requires first console upload", async () => {
    const dir = makeTempDir("deliver-android-first-upload-");
    try {
      const aabPath = join(dir, "app.aab");
      writeFileSync(aabPath, "fake-aab");
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "OffX", id: "com.example.offx", version: "1.0.0" }),
      );

      let deletedEdit = false;
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://oauth2.googleapis.com/token") {
          return Response.json({ access_token: "play-token" });
        }
        if (url.endsWith("/edits") && init?.method === "POST") {
          return Response.json({ id: "edit_123" });
        }
        if (url.endsWith("/edits/edit_123/tracks")) return Response.json({ tracks: [] });
        if (url.endsWith("/edits/edit_123/bundles") && init?.method === "GET") {
          return Response.json({ bundles: [] });
        }
        if (url.includes("/edits/edit_123/bundles?uploadType=media") && init?.method === "POST") {
          return Response.json(
            {
              error: {
                code: 403,
                message:
                  "You must upload an APK or App Bundle through the Google Play Console first.",
              },
            },
            { status: 403 },
          );
        }
        if (url.endsWith("/edits/edit_123") && init?.method === "DELETE") {
          deletedEdit = true;
          return new Response(null, { status: 204 });
        }
        return Response.json({}, { status: 500 });
      }) as unknown as typeof fetch;

      const res = await deliverAndroid(aabPath, {
        cwd: dir,
        env: {
          GOOGLE_PLAY_SERVICE_ACCOUNT: serviceAccountJson,
          APP_BUILD_NUMBER: "30011",
        },
        fetchImpl,
        log: () => {},
        summary: () => {},
      });

      expect(res.status).toBe("setup_required");
      if (res.status === "setup_required") {
        expect(res.reason).toBe("first_upload_required");
      }
      expect(deletedEdit).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deliverAndroid uploads and falls back to draft status on draft apps when app exists", async () => {
    const dir = makeTempDir("deliver-android-draft-");
    try {
      const aabPath = join(dir, "app.aab");
      writeFileSync(aabPath, "fake-aab");
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "OffX", id: "com.example.offx", version: "1.0.0" }),
      );

      let commitAttempts = 0;
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://oauth2.googleapis.com/token") {
          return Response.json({ access_token: "play-token" });
        }
        if (url.endsWith("/edits") && init?.method === "POST") {
          return Response.json({ id: "edit_ok" });
        }
        if (url.endsWith("/edits/edit_ok/tracks")) return Response.json({ tracks: [] });
        if (url.endsWith("/edits/edit_ok/bundles") && init?.method === "GET") {
          return Response.json({ bundles: [] });
        }
        if (url.includes("/edits/edit_ok/bundles?uploadType=media") && init?.method === "POST") {
          return Response.json({ versionCode: 30012 });
        }
        if (url.endsWith("/edits/edit_ok/tracks/internal") && init?.method === "PUT") {
          return Response.json({ track: "internal" });
        }
        if (url.endsWith("/edits/edit_ok:commit") && init?.method === "POST") {
          commitAttempts++;
          if (commitAttempts === 1) {
            return Response.json(
              {
                error: {
                  code: 400,
                  message: "Only releases with status draft may be created on draft app.",
                },
              },
              { status: 400 },
            );
          }
          return Response.json({ id: "edit_ok" });
        }
        return Response.json({}, { status: 500 });
      }) as unknown as typeof fetch;

      const res = await deliverAndroid(aabPath, {
        cwd: dir,
        env: {
          GOOGLE_PLAY_SERVICE_ACCOUNT: serviceAccountJson,
          APP_BUILD_NUMBER: "30012",
        },
        fetchImpl,
        log: () => {},
        summary: () => {},
      });

      expect(res).toEqual({
        status: "uploaded",
        packageName: "com.example.offx",
        version: "1.0.0",
        versionCode: 30012,
        track: "internal",
        releaseStatus: "draft",
      });
      expect(commitAttempts).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveStoreVersion on Android falls back quietly on 404 Package not found unless strict", async () => {
    const dir = makeTempDir("store-version-404-");
    try {
      const warnings: string[] = [];
      const fetchImpl = (async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://oauth2.googleapis.com/token") {
          return Response.json({ access_token: "play-token" });
        }
        return Response.json(
          { error: { code: 404, message: "Package not found: com.example.offx." } },
          { status: 404 },
        );
      }) as unknown as typeof fetch;

      const resolved = await resolveStoreVersion({
        platform: "android",
        floorVersion: "1.0.0",
        bundleId: "com.example.offx",
        requestedBuildNumber: 30010,
        cwd: dir,
        playServiceAccountJson: serviceAccountJson,
        fetchImpl,
        onWarning: (m) => warnings.push(m),
      });
      expect(resolved.effectiveVersion).toBe("1.0.0");
      expect(resolved.effectiveBuildNumber).toBe(30010);
      expect(resolved.source).toBe("floor");
      expect(warnings).toEqual([]);

      await expect(
        resolveStoreVersion({
          platform: "android",
          floorVersion: "1.0.0",
          bundleId: "com.example.offx",
          requestedBuildNumber: 30010,
          cwd: dir,
          playServiceAccountJson: serviceAccountJson,
          strict: true,
          fetchImpl,
        }),
      ).rejects.toThrow(/HTTP 404/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("deliver-android CLI entrypoint", () => {
  test("requires an AAB path when invoked directly", () => {
    const res = spawnSync("bun", [join(import.meta.dir, "../scripts/deliver-android.ts")], {
      encoding: "utf8",
    });
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain(
      "Usage: disposabl-kit deliver-android <path-to-aab>",
    );
  });
});
