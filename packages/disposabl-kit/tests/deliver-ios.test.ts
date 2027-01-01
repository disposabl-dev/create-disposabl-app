import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildEntitlements,
  deliverIos,
  discoverAppExtensions,
  DT_METADATA_KEYS,
  extractBundleEntitlements,
  findEmbeddedFrameworks,
  isAppleMissingAppRecordOutput,
  parseExtensionProfilesJson,
  preflightIosStoreDelivery,
  readBundleIdentifier,
  readPlistFile,
  resolveAppStoreProfile,
  serializeXmlPlist,
  stampAndPrepareBundles,
  stampBundleInfoPlist,
  validateExtensionBundleId,
  validateProvisioningProfile,
  type ProvisioningProfile,
} from "../scripts/deliver-ios";

const HAS_PYTHON3 = spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeProfile(
  overrides: Partial<ProvisioningProfile> = {},
  entitlementsOverrides: Record<string, unknown> = {},
): ProvisioningProfile {
  return {
    Name: "Disposabl AppStore Profile",
    TeamIdentifier: ["TEAM123456"],
    ExpirationDate: "2030-01-01T00:00:00Z",
    Entitlements: {
      "application-identifier": "TEAM123456.com.example.app",
      "com.apple.developer.team-identifier": "TEAM123456",
      "get-task-allow": false,
      "beta-reports-active": true,
      "keychain-access-groups": ["TEAM123456.*"],
      ...entitlementsOverrides,
    },
    ...overrides,
  };
}

describe("discoverAppExtensions and findEmbeddedFrameworks", () => {
  test("handles missing, non-directory, empty PlugIns/ and non-.appex entries", () => {
    const dir = makeTempDir("deliver-ios-discover-");
    try {
      const noPlugIns = join(dir, "NoPlugIns.app");
      mkdirSync(noPlugIns, { recursive: true });
      expect(discoverAppExtensions(noPlugIns)).toEqual([]);

      const filePlugIns = join(dir, "FilePlugIns.app");
      mkdirSync(filePlugIns, { recursive: true });
      writeFileSync(join(filePlugIns, "PlugIns"), "not a directory");
      expect(discoverAppExtensions(filePlugIns)).toEqual([]);

      const emptyPlugIns = join(dir, "EmptyPlugIns.app");
      mkdirSync(join(emptyPlugIns, "PlugIns"), { recursive: true });
      writeFileSync(join(emptyPlugIns, "PlugIns", "Fake.appex"), "file, not dir");
      mkdirSync(join(emptyPlugIns, "PlugIns", "Helper.bundle"));
      expect(discoverAppExtensions(emptyPlugIns)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns sorted .appex bundles and skips NotificationService.appex only when managed by push", () => {
    const dir = makeTempDir("deliver-ios-sorted-");
    try {
      const appDir = join(dir, "Sample.app");
      const plugInsDir = join(appDir, "PlugIns");
      mkdirSync(join(plugInsDir, "Widget.appex"), { recursive: true });
      mkdirSync(join(plugInsDir, "ActionExtension.appex"), { recursive: true });
      mkdirSync(join(plugInsDir, "NotificationService.appex"), { recursive: true });

      expect(discoverAppExtensions(appDir)).toEqual([
        join(plugInsDir, "ActionExtension.appex"),
        join(plugInsDir, "NotificationService.appex"),
        join(plugInsDir, "Widget.appex"),
      ]);
      expect(discoverAppExtensions(appDir, { skipNotificationService: true })).toEqual([
        join(plugInsDir, "ActionExtension.appex"),
        join(plugInsDir, "Widget.appex"),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("finds embedded Frameworks/*.dylib and *.framework depth-first", () => {
    const dir = makeTempDir("deliver-ios-frameworks-");
    try {
      const extDir = join(dir, "Widget.appex");
      mkdirSync(join(extDir, "Frameworks", "Outer.framework", "Frameworks", "Inner.framework"), {
        recursive: true,
      });
      writeFileSync(join(extDir, "Frameworks", "Outer.framework", "libhelper.dylib"), "bin");
      writeFileSync(join(extDir, "Frameworks", "libroot.dylib"), "bin");

      const items = findEmbeddedFrameworks(extDir);
      const innerIdx = items.indexOf(
        join(extDir, "Frameworks", "Outer.framework", "Frameworks", "Inner.framework"),
      );
      const helperIdx = items.indexOf(
        join(extDir, "Frameworks", "Outer.framework", "libhelper.dylib"),
      );
      const outerIdx = items.indexOf(join(extDir, "Frameworks", "Outer.framework"));
      const rootIdx = items.indexOf(join(extDir, "Frameworks", "libroot.dylib"));

      expect(innerIdx).toBeGreaterThanOrEqual(0);
      expect(helperIdx).toBeGreaterThanOrEqual(0);
      expect(outerIdx).toBeGreaterThan(innerIdx);
      expect(outerIdx).toBeGreaterThan(helperIdx);
      expect(rootIdx).toBeGreaterThanOrEqual(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("validateExtensionBundleId", () => {
  test("accepts valid prefixed extension bundle IDs and rejects invalid ones", () => {
    expect(
      validateExtensionBundleId("com.example.app.widget", "com.example.app", "Widget.appex"),
    ).toBe("com.example.app.widget");
    expect(validateExtensionBundleId("com.example.app.sub.share", "com.example.app")).toBe(
      "com.example.app.sub.share",
    );

    const invalid = [
      "",
      "   ",
      null,
      undefined,
      "com.other.widget",
      "com.example.app",
      "com.example.app.",
      "com.example.app2.widget",
      "com.example.app..widget",
      "com.example.app.widget.",
      " com.example.app.widget",
      "com.example.app.my widget",
    ];
    for (const candidate of invalid) {
      expect(() =>
        validateExtensionBundleId(candidate, "com.example.app", "Widget.appex"),
      ).toThrow();
    }
  });

  test("rejects duplicate extension bundle IDs when tracking seen set", () => {
    const seen = new Set<string>(["com.example.app.NotificationService"]);
    expect(
      validateExtensionBundleId("com.example.app.widget", "com.example.app", "Widget.appex", seen),
    ).toBe("com.example.app.widget");
    expect(() =>
      validateExtensionBundleId("com.example.app.widget", "com.example.app", "Widget2.appex", seen),
    ).toThrow(/Duplicate embedded app extension bundle ID/);
    expect(() =>
      validateExtensionBundleId(
        "com.example.app.NotificationService",
        "com.example.app",
        "CustomPush.appex",
        seen,
      ),
    ).toThrow(/Duplicate embedded app extension bundle ID/);
  });
});

describe("parseExtensionProfilesJson", () => {
  test("returns empty object for unset/blank values and parses valid base64 map", () => {
    expect(parseExtensionProfilesJson(undefined)).toEqual({});
    expect(parseExtensionProfilesJson(null)).toEqual({});
    expect(parseExtensionProfilesJson("")).toEqual({});
    expect(parseExtensionProfilesJson("   ")).toEqual({});
    expect(parseExtensionProfilesJson("{}")).toEqual({});

    const widgetB64 = Buffer.from("widget-profile-bytes").toString("base64");
    const rawShare = Buffer.from("share-extension-profile-content").toString("base64");
    const multilineShare = `${rawShare.slice(0, 12)}\n${rawShare.slice(12)}`;
    const parsed = parseExtensionProfilesJson(
      JSON.stringify({
        "com.example.app.widget": widgetB64,
        "com.example.app.share": multilineShare,
      }),
    );
    expect(parsed).toEqual({
      "com.example.app.widget": widgetB64,
      "com.example.app.share": multilineShare,
    });
    expect(Buffer.from(parsed["com.example.app.share"]!, "base64").toString("utf8")).toBe(
      "share-extension-profile-content",
    );
  });

  test("rejects invalid JSON, non-objects, bad base64, and reserved keys", () => {
    expect(() => parseExtensionProfilesJson("{not valid json")).toThrow(
      /Invalid IOS_EXTENSION_PROFILES_JSON/,
    );
    expect(() => parseExtensionProfilesJson("[]")).toThrow(/JSON object/);
    expect(() => parseExtensionProfilesJson('"string"')).toThrow(/JSON object/);
    expect(() => parseExtensionProfilesJson("123")).toThrow(/JSON object/);
    expect(() => parseExtensionProfilesJson("null")).toThrow(/JSON object/);
    expect(() =>
      parseExtensionProfilesJson(JSON.stringify({ "com.example.app.widget": "" })),
    ).toThrow(/non-empty base64 string/);
    expect(() =>
      parseExtensionProfilesJson(JSON.stringify({ "com.example.app.widget": 42 })),
    ).toThrow(/non-empty base64 string/);
    expect(() =>
      parseExtensionProfilesJson(JSON.stringify({ "com.example.app.widget": "not!base64" })),
    ).toThrow(/not valid base64/);
    expect(() =>
      parseExtensionProfilesJson(JSON.stringify({ "com.example.app.widget": "====" })),
    ).toThrow(/not valid base64/);
    expect(() => parseExtensionProfilesJson('{"__proto__":"AAAA"}')).toThrow(
      /Invalid extension bundle ID key/,
    );
    expect(() => parseExtensionProfilesJson('{"constructor":"AAAA"}')).toThrow(
      /Invalid extension bundle ID key/,
    );
  });
});

describe("validateProvisioningProfile and buildEntitlements", () => {
  const fixedNow = new Date("2026-06-01T00:00:00Z");

  test("preserves allowed app groups & keychain groups while stripping disallowed keys", () => {
    const extProfile = makeProfile(
      {},
      {
        "application-identifier": "TEAM123456.com.example.app.widget",
        "com.apple.security.application-groups": [
          "group.com.example.app",
          "group.com.example.unused",
        ],
        "com.apple.developer.associated-domains": "*",
        "aps-environment": "production",
      },
    );
    const orig = {
      "application-identifier": "OLDTEAM999.com.example.app.widget",
      "com.apple.developer.team-identifier": "OLDTEAM999",
      "get-task-allow": true,
      "keychain-access-groups": ["TEAM123456.com.example.shared", "OLDTEAM999.stale"],
      "com.apple.security.application-groups": [
        "group.com.example.app",
        "group.com.disallowed.other",
      ],
      "com.apple.developer.associated-domains": ["applinks:example.com"],
      "aps-environment": "development",
      "com.apple.developer.unprovisioned-capability": true,
    };

    const ent = buildEntitlements(extProfile, orig, {
      expectedBundleId: "com.example.app.widget",
      expectedTeamId: "TEAM123456",
      isExtension: true,
      now: fixedNow,
    });

    expect(ent).toEqual({
      "application-identifier": "TEAM123456.com.example.app.widget",
      "com.apple.developer.team-identifier": "TEAM123456",
      "get-task-allow": false,
      "beta-reports-active": true,
      "keychain-access-groups": ["TEAM123456.com.example.shared"],
      "com.apple.security.application-groups": ["group.com.example.app"],
      "com.apple.developer.associated-domains": ["applinks:example.com"],
      "aps-environment": "production",
    });
  });

  test("handles beta-reports-active and keychain-access-groups properly for app vs extension and push", () => {
    const minimalExtProfile: ProvisioningProfile = {
      TeamIdentifier: ["TEAM123456"],
      ExpirationDate: "2030-01-01T00:00:00Z",
      Entitlements: {
        "application-identifier": "TEAM123456.com.example.app.share",
        "com.apple.developer.team-identifier": "TEAM123456",
        "get-task-allow": false,
      },
    };
    const extEnt = buildEntitlements(
      minimalExtProfile,
      {
        "beta-reports-active": true,
        "keychain-access-groups": ["TEAM123456.com.example.app.share"],
      },
      {
        expectedBundleId: "com.example.app.share",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      },
    );
    expect(extEnt).toEqual({
      "application-identifier": "TEAM123456.com.example.app.share",
      "com.apple.developer.team-identifier": "TEAM123456",
      "get-task-allow": false,
    });

    // Main app requires beta-reports-active=true
    const mainMissingBeta = makeProfile({}, { "beta-reports-active": false });
    expect(() =>
      validateProvisioningProfile(mainMissingBeta, {
        expectedBundleId: "com.example.app",
        isExtension: false,
        now: fixedNow,
      }),
    ).toThrow(/beta-reports-active=true/);

    // Main app with push requires aps-environment=production and sets it even if absent in origEntitlements
    const mainNoPush = makeProfile();
    expect(() =>
      validateProvisioningProfile(mainNoPush, {
        expectedBundleId: "com.example.app",
        isExtension: false,
        requirePush: true,
        now: fixedNow,
      }),
    ).toThrow(/needs production push/);

    const mainWithPush = makeProfile({}, { "aps-environment": "production" });
    const pushEnt = buildEntitlements(
      mainWithPush,
      {},
      { expectedBundleId: "com.example.app", isExtension: false, requirePush: true, now: fixedNow },
    );
    expect(pushEnt["aps-environment"]).toBe("production");
    expect(pushEnt["beta-reports-active"]).toBe(true);
    expect(pushEnt["keychain-access-groups"]).toEqual(["TEAM123456.com.example.app"]);
  });

  test("rejects team mismatch, expired profiles, wrong bundle ID, and non-App-Store profiles", () => {
    const validExt = makeProfile(
      {},
      { "application-identifier": "TEAM123456.com.example.app.widget" },
    );
    expect(() =>
      validateProvisioningProfile(validExt, {
        expectedBundleId: "com.example.app.widget",
        expectedTeamId: "OTHERTEAM9",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/does not match main app team/);
    expect(() =>
      validateProvisioningProfile(validExt, {
        expectedBundleId: "com.example.app.share",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/App Store profile is for/);

    const expiredExt = makeProfile(
      { ExpirationDate: "2026-01-01T00:00:00Z" },
      { "application-identifier": "TEAM123456.com.example.app.widget" },
    );
    expect(() =>
      validateProvisioningProfile(expiredExt, {
        expectedBundleId: "com.example.app.widget",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/has expired/);

    const adHocExt = makeProfile(
      { ProvisionedDevices: ["00008120-0011223344556677"] },
      { "application-identifier": "TEAM123456.com.example.app.widget" },
    );
    expect(() =>
      validateProvisioningProfile(adHocExt, {
        expectedBundleId: "com.example.app.widget",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/ProvisionedDevices/);

    const enterpriseExt = makeProfile(
      { ProvisionsAllDevices: true },
      { "application-identifier": "TEAM123456.com.example.app.widget" },
    );
    expect(() =>
      validateProvisioningProfile(enterpriseExt, {
        expectedBundleId: "com.example.app.widget",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/ProvisionsAllDevices/);

    const debugExt = makeProfile(
      {},
      { "application-identifier": "TEAM123456.com.example.app.widget", "get-task-allow": true },
    );
    expect(() =>
      validateProvisioningProfile(debugExt, {
        expectedBundleId: "com.example.app.widget",
        expectedTeamId: "TEAM123456",
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/get-task-allow=true/);
  });
});

describe("resolveAppStoreProfile override, ASC lookup/auto-creation, and caching", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const creds = {
    issuerId: "issuer-test",
    keyId: "KEYID12345",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };

  test("uses explicitBase64 without hitting ASC, caches per bundleId, and ignores main app env var", async () => {
    const prevEnv = process.env.IOS_APP_STORE_PROFILE_BASE64;
    process.env.IOS_APP_STORE_PROFILE_BASE64 =
      Buffer.from("wrong-main-app-profile").toString("base64");
    let calls = 0;
    const cache = new Map<string, Buffer>();
    try {
      const expected = Buffer.from("explicit-widget-profile");
      const resolved = await resolveAppStoreProfile(
        creds,
        "com.example.app.widget",
        "a".repeat(40),
        {
          mode: "extension",
          explicitBase64: expected.toString("base64"),
          cache,
          fetchImpl: (async () => {
            calls++;
            return new Response("{}", { status: 500 });
          }) as unknown as typeof fetch,
        },
      );
      expect(resolved.equals(expected)).toBe(true);
      expect(calls).toBe(0);
      expect(cache.get("com.example.app.widget")?.equals(expected)).toBe(true);
    } finally {
      if (prevEnv === undefined) delete process.env.IOS_APP_STORE_PROFILE_BASE64;
      else process.env.IOS_APP_STORE_PROFILE_BASE64 = prevEnv;
    }
  });

  test("resolves active extension profile from ASC and serves subsequent retries from cache", async () => {
    const certDer = Buffer.from("dist-cert-der");
    const certSha1 = createHash("sha1").update(certDer).digest("hex");
    const profileBytes = Buffer.from("asc-widget-profile");
    let calls = 0;

    const fetchImpl = (async (input: string | URL | Request) => {
      calls++;
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/bundleIds") {
        return Response.json({
          data: [{ id: "bid_widget", attributes: { identifier: "com.example.app.widget" } }],
        });
      }
      if (url.pathname === "/v1/bundleIds/bid_widget/profiles") {
        return Response.json({
          data: [
            {
              id: "prof_1",
              attributes: {
                profileType: "IOS_APP_STORE",
                profileState: "ACTIVE",
                expirationDate: "2030-01-01T00:00:00Z",
                profileContent: profileBytes.toString("base64"),
              },
            },
          ],
        });
      }
      if (url.pathname === "/v1/certificates") {
        return Response.json({
          data: [{ id: "cert_1", attributes: { certificateContent: certDer.toString("base64") } }],
        });
      }
      if (url.pathname === "/v1/profiles/prof_1/certificates") {
        return Response.json({ data: [{ id: "cert_1" }] });
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const cache = new Map<string, Buffer>();
    const first = await resolveAppStoreProfile(creds, "com.example.app.widget", certSha1, {
      mode: "extension",
      cache,
      fetchImpl,
    });
    expect(first.equals(profileBytes)).toBe(true);
    expect(calls).toBe(4);

    const second = await resolveAppStoreProfile(creds, "com.example.app.widget", certSha1, {
      mode: "extension",
      cache,
      fetchImpl,
    });
    expect(second.equals(profileBytes)).toBe(true);
    expect(calls).toBe(4);
  });

  test("auto-creates IOS_APP_STORE profile when none matches in ASC", async () => {
    const certDer = Buffer.from("dist-cert-der-2");
    const certSha1 = createHash("sha1").update(certDer).digest("hex");
    const createdBytes = Buffer.from("created-widget-profile");
    let createdBody: unknown = null;

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/bundleIds") {
        return Response.json({
          data: [{ id: "bid_widget", attributes: { identifier: "com.example.app.widget" } }],
        });
      }
      if (url.pathname === "/v1/bundleIds/bid_widget/profiles") return Response.json({ data: [] });
      if (url.pathname === "/v1/certificates") {
        return Response.json({
          data: [{ id: "cert_2", attributes: { certificateContent: certDer.toString("base64") } }],
        });
      }
      if (url.pathname === "/v1/profiles" && init?.method === "POST") {
        createdBody = JSON.parse(String(init.body));
        return Response.json({
          data: { id: "prof_new", attributes: { profileContent: createdBytes.toString("base64") } },
        });
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const resolved = await resolveAppStoreProfile(creds, "com.example.app.widget", certSha1, {
      mode: "extension",
      cache: new Map(),
      fetchImpl,
    });
    expect(resolved.equals(createdBytes)).toBe(true);
    expect(createdBody).toMatchObject({
      data: {
        type: "profiles",
        attributes: { profileType: "IOS_APP_STORE" },
        relationships: {
          bundleId: { data: { type: "bundleIds", id: "bid_widget" } },
          certificates: { data: [{ type: "certificates", id: "cert_2" }] },
        },
      },
    });
  });
});

describe.if(HAS_PYTHON3)("Info.plist stamping on .app + PlugIns/Widget.appex fixture", () => {
  test("stamps version, build, DT* metadata, and generates intersected entitlements", () => {
    const dir = makeTempDir("deliver-ios-stamp-");
    try {
      const appDir = join(dir, "Sample.app");
      const widgetDir = join(appDir, "PlugIns", "Widget.appex");
      mkdirSync(widgetDir, { recursive: true });

      writeFileSync(
        join(appDir, "Info.plist"),
        serializeXmlPlist({
          CFBundleIdentifier: "com.example.app",
          CFBundleName: "Sample",
          CFBundleShortVersionString: "1.0.0",
          CFBundleVersion: "1",
        }),
      );
      writeFileSync(
        join(widgetDir, "Info.plist"),
        serializeXmlPlist({
          CFBundleIdentifier: "com.example.app.widget",
          CFBundleDisplayName: "Sample Widget",
          CFBundleShortVersionString: "1.0.0",
          CFBundleVersion: "1",
          NSExtension: { NSExtensionPointIdentifier: "com.apple.widgetkit-extension" },
        }),
      );

      expect(readBundleIdentifier(appDir)).toBe("com.example.app");
      expect(readBundleIdentifier(widgetDir)).toBe("com.example.app.widget");

      const dtMetadata: Record<string, string> = {
        DTPlatformName: "iphoneos",
        DTPlatformVersion: "18.2",
        DTPlatformBuild: "22C146",
        DTSDKName: "iphoneos18.2",
        DTSDKBuild: "22C146",
        DTXcode: "1620",
        DTXcodeBuild: "16C5032a",
        DTCompiler: "com.apple.compilers.llvm.clang.1_0",
        BuildMachineOSBuild: "24C101",
      };

      const mainProfile = makeProfile(
        {},
        {
          "application-identifier": "TEAM123456.com.example.app",
          "aps-environment": "production",
          "com.apple.security.application-groups": ["group.com.example.app"],
        },
      );
      const widgetProfile = makeProfile(
        {},
        {
          "application-identifier": "TEAM123456.com.example.app.widget",
          "com.apple.security.application-groups": ["group.com.example.app"],
        },
      );
      const mainEntPath = join(dir, "main.entitlements.plist");
      const widgetEntPath = join(dir, "widget.entitlements.plist");

      stampAndPrepareBundles({
        appDir,
        bundleId: "com.example.app",
        version: "2.4.1",
        buildNumber: "30042",
        dtMetadata,
        mainProfile,
        mainOriginalEntitlements: {
          "get-task-allow": true,
          "com.apple.security.application-groups": ["group.com.example.app", "group.com.blocked"],
        },
        mainEntitlementsPath: mainEntPath,
        requirePush: true,
        extensions: [
          {
            appexDir: widgetDir,
            extBundleId: "com.example.app.widget",
            profile: widgetProfile,
            originalEntitlements: {
              "get-task-allow": true,
              "com.apple.security.application-groups": ["group.com.example.app", "group.com.other"],
              "com.apple.developer.blocked": true,
            },
            entitlementsPath: widgetEntPath,
          },
        ],
        now: new Date("2026-06-01T00:00:00Z"),
      });

      expect(readFileSync(join(appDir, "Info.plist")).subarray(0, 6).toString("ascii")).toBe(
        "bplist",
      );
      expect(readFileSync(join(widgetDir, "Info.plist")).subarray(0, 6).toString("ascii")).toBe(
        "bplist",
      );

      const mainInfo = readPlistFile(join(appDir, "Info.plist"));
      const widgetInfo = readPlistFile(join(widgetDir, "Info.plist"));
      expect(mainInfo.CFBundleShortVersionString).toBe("2.4.1");
      expect(mainInfo.CFBundleVersion).toBe("30042");
      expect(mainInfo.ITSAppUsesNonExemptEncryption).toBe(false);

      expect(widgetInfo.CFBundleShortVersionString).toBe("2.4.1");
      expect(widgetInfo.CFBundleVersion).toBe("30042");
      expect(widgetInfo.NSExtension).toEqual({
        NSExtensionPointIdentifier: "com.apple.widgetkit-extension",
      });
      expect("ITSAppUsesNonExemptEncryption" in widgetInfo).toBe(false);

      for (const key of DT_METADATA_KEYS) {
        expect(mainInfo[key]).toBe(dtMetadata[key]);
        expect(widgetInfo[key]).toBe(dtMetadata[key]);
      }

      expect(readPlistFile(mainEntPath)).toEqual({
        "application-identifier": "TEAM123456.com.example.app",
        "com.apple.developer.team-identifier": "TEAM123456",
        "get-task-allow": false,
        "beta-reports-active": true,
        "aps-environment": "production",
        "keychain-access-groups": ["TEAM123456.com.example.app"],
        "com.apple.security.application-groups": ["group.com.example.app"],
      });
      expect(readPlistFile(widgetEntPath)).toEqual({
        "application-identifier": "TEAM123456.com.example.app.widget",
        "com.apple.developer.team-identifier": "TEAM123456",
        "get-task-allow": false,
        "beta-reports-active": true,
        "keychain-access-groups": ["TEAM123456.com.example.app.widget"],
        "com.apple.security.application-groups": ["group.com.example.app"],
      });

      // Re-stamping for version retry and failing loudly on bundle ID mismatch
      stampBundleInfoPlist(widgetDir, {
        expectedBundleId: "com.example.app.widget",
        version: "2.4.2",
        buildNumber: "30042",
        dtMetadata,
      });
      expect(readPlistFile(join(widgetDir, "Info.plist")).CFBundleShortVersionString).toBe("2.4.2");
      expect(() =>
        stampBundleInfoPlist(widgetDir, {
          expectedBundleId: "com.example.app.wrong",
          version: "2.4.2",
          buildNumber: "30042",
        }),
      ).toThrow(/Bundle ID/);

      // Rejects duplicate extension bundle IDs across multiple extensions
      expect(() =>
        stampAndPrepareBundles({
          appDir,
          bundleId: "com.example.app",
          version: "2.4.2",
          buildNumber: "30042",
          dtMetadata,
          mainProfile,
          extensions: [
            { appexDir: widgetDir, extBundleId: "com.example.app.widget", profile: widgetProfile },
            { appexDir: widgetDir, extBundleId: "com.example.app.widget", profile: widgetProfile },
          ],
          now: new Date("2026-06-01T00:00:00Z"),
        }),
      ).toThrow(/Duplicate embedded app extension bundle ID/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("extractBundleEntitlements", () => {
  test("returns {} for genuinely unsigned bundles and throws on unexpected codesign failures", () => {
    const unsigned = extractBundleEntitlements("/tmp/Unsigned.appex", (() => ({
      status: 1,
      stdout: "",
      stderr: "/tmp/Unsigned.appex: code object is not signed at all\n",
    })) as unknown as typeof spawnSync);
    expect(unsigned).toEqual({});

    const noEnts = extractBundleEntitlements("/tmp/SignedNoEnts.appex", (() => ({
      status: 0,
      stdout: "",
      stderr: "",
    })) as unknown as typeof spawnSync);
    expect(noEnts).toEqual({});

    expect(() =>
      extractBundleEntitlements("/tmp/Broken.appex", (() => ({
        status: 1,
        stdout: "",
        stderr: "codesign: CSSMERR_TP_NOT_TRUSTED",
      })) as unknown as typeof spawnSync),
    ).toThrow(/CSSMERR_TP_NOT_TRUSTED/);
  });

  if (HAS_PYTHON3) {
    test("preserves XML header starting at byte 0 even when a comment precedes <plist", () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<!-- comment mentioning <plist before root -->\n<plist version="1.0"><dict><key>com.apple.security.application-groups</key><array><string>group.com.example.app</string></array></dict></plist>`;
      const parsed = extractBundleEntitlements("/tmp/Widget.appex", (() => ({
        status: 0,
        stdout: xml,
        stderr: "",
      })) as unknown as typeof spawnSync);
      expect(parsed).toEqual({
        "com.apple.security.application-groups": ["group.com.example.app"],
      });
    });
  }
});

describe("preflightIosStoreDelivery and setup-required delivery", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const creds = {
    issuerId: "issuer-test",
    keyId: "KEYID12345",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };

  test("marks setup_required when neither Bundle ID nor App Store Connect app record exists", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/apps") return Response.json({ data: [] });
      if (url.pathname === "/v1/bundleIds") return Response.json({ data: [] });
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl });
    expect(result).toEqual({
      status: "setup_required",
      reason: "missing_bundle_id_and_app",
      missingBundleId: true,
      missingAppRecord: true,
      message:
        'Bundle ID "com.example.offx" is not registered and no App Store Connect app record exists yet.',
    });
  });

  test("marks setup_required when Bundle ID exists but App Store Connect app record does not", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/apps") return Response.json({ data: [] });
      if (url.pathname === "/v1/bundleIds") {
        return Response.json({
          data: [{ id: "bid_1", attributes: { identifier: "com.example.offx" } }],
        });
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl });
    expect(result).toEqual({
      status: "setup_required",
      reason: "missing_app_record",
      missingBundleId: false,
      missingAppRecord: true,
      message: 'No App Store Connect app record exists yet for "com.example.offx".',
    });
  });

  test("marks setup_required when app record exists but Bundle ID is not registered (without explicit profile)", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/apps") {
        return Response.json({
          data: [{ id: "app_1", attributes: { bundleId: "com.example.offx", name: "OffX" } }],
        });
      }
      if (url.pathname === "/v1/bundleIds") return Response.json({ data: [] });
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl });
    expect(result).toEqual({
      status: "setup_required",
      reason: "missing_bundle_id",
      missingBundleId: true,
      missingAppRecord: false,
      message: 'Bundle ID "com.example.offx" is not registered in App Store Connect.',
    });
  });

  test("skips bundleIds check when explicit profile is provided and returns ready if app exists", async () => {
    const paths: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      paths.push(url.pathname);
      if (url.pathname === "/v1/apps") {
        return Response.json({
          data: [{ id: "app_1", attributes: { bundleId: "com.example.offx", name: "OffX" } }],
        });
      }
      return Response.json({}, { status: 500 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", {
      hasExplicitProfile: true,
      fetchImpl,
    });
    expect(result).toEqual({
      status: "ready",
      appId: "app_1",
      appName: "OffX",
      bundleRecordId: null,
    });
    expect(paths).toEqual(["/v1/apps"]);
  });

  test("paginates /v1/bundleIds when prefix matches span multiple pages", async () => {
    let pageCalls = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/apps") {
        return Response.json({
          data: [{ id: "app_1", attributes: { bundleId: "com.example.offx", name: "OffX" } }],
        });
      }
      if (url.pathname === "/v1/bundleIds") {
        pageCalls++;
        if (pageCalls === 1) {
          return Response.json({
            data: [{ id: "bid_ext", attributes: { identifier: "com.example.offx.widget" } }],
            links: { next: "https://api.appstoreconnect.apple.com/v1/bundleIds?cursor=page2" },
          });
        }
        return Response.json({
          data: [{ id: "bid_main", attributes: { identifier: "com.example.offx" } }],
        });
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl });
    expect(result).toEqual({
      status: "ready",
      appId: "app_1",
      appName: "OffX",
      bundleRecordId: "bid_main",
    });
    expect(pageCalls).toBe(2);
  });

  test("still reports setup_required for missing app record if restricted key fails bundleIds lookup", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/v1/apps") return Response.json({ data: [] });
      if (url.pathname === "/v1/bundleIds") {
        return Response.json(
          { errors: [{ code: "FORBIDDEN_ERROR", detail: "Not allowed to list bundleIds" }] },
          { status: 403 },
        );
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const result = await preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl });
    expect(result.status).toBe("setup_required");
    if (result.status === "setup_required") {
      expect(result.reason).toBe("missing_app_record");
    }
  });

  test("throws on genuine ASC auth/server errors so bad credentials are not hidden", async () => {
    const fetchImpl = (async () =>
      Response.json(
        { errors: [{ code: "NOT_AUTHORIZED", detail: "Invalid API key" }] },
        { status: 401 },
      )) as unknown as typeof fetch;

    await expect(
      preflightIosStoreDelivery(creds, "com.example.offx", { fetchImpl }),
    ).rejects.toThrow(/HTTP 401/);
  });

  test("deliverIos returns setup_required without failing CI when app is not created yet", async () => {
    const dir = makeTempDir("deliver-ios-preflight-");
    try {
      const ipaPath = join(dir, "app.ipa");
      writeFileSync(ipaPath, "fake-ipa");
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "OffX", id: "com.example.offx", version: "1.0.0" }),
      );

      const logs: string[] = [];
      const summaries: string[] = [];
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname === "/v1/apps") return Response.json({ data: [] });
        if (url.pathname === "/v1/bundleIds") return Response.json({ data: [] });
        return Response.json({}, { status: 500 });
      }) as unknown as typeof fetch;

      const res = await deliverIos(ipaPath, {
        cwd: dir,
        env: {
          APP_STORE_CONNECT_ISSUER_ID: creds.issuerId,
          APP_STORE_CONNECT_KEY_ID: creds.keyId,
          APP_STORE_CONNECT_PRIVATE_KEY: creds.privateKey,
          IOS_DISTRIBUTION_P12_BASE64: Buffer.from("unused-before-preflight").toString("base64"),
          IOS_DISTRIBUTION_P12_PASSWORD: "secret",
        },
        fetchImpl,
        log: (line) => logs.push(line),
        summary: (line) => summaries.push(line),
      });

      expect(res).toEqual({
        status: "setup_required",
        bundleId: "com.example.offx",
        reason: "missing_bundle_id_and_app",
        message:
          'Bundle ID "com.example.offx" is not registered and no App Store Connect app record exists yet.',
      });
      expect(logs.some((l) => l.includes("Setup required") && l.includes("com.example.offx"))).toBe(
        true,
      );
      expect(
        summaries.some(
          (s) =>
            s.includes("TestFlight (iOS)") &&
            s.includes("Setup required") &&
            s.includes("com.example.offx"),
        ),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("detects altool missing app record error text", () => {
    expect(
      isAppleMissingAppRecordOutput(
        "ERROR: Asset validation failed: No suitable application records were found. Verify your bundle identifier 'com.example.offx' is correct.",
      ),
    ).toBe(true);
    expect(isAppleMissingAppRecordOutput("ERROR: Invalid provisioning profile signature.")).toBe(
      false,
    );
  });
});

describe("CLI entrypoint", () => {
  test("requires an IPA or .app path when invoked directly", () => {
    const res = spawnSync("bun", [join(import.meta.dir, "../scripts/deliver-ios.ts")], {
      encoding: "utf8",
    });
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain(
      "Usage: disposabl-kit deliver-ios <path-to-ipa-or-app>",
    );
  });
});
