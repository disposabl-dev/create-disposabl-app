#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { appendStepSummary, readProjectManifest, runCapture, runCmd } from "./_util";
import { embedNotificationService } from "./notification-extension";
import { ascRequest, bumpSemver, maxSemver, parseAppleRejectedVersion, resolveStoreVersion, type AppleCredentials } from "./store-version";

const STAMP_PY = `
import datetime, os, plistlib, subprocess, sys
from pathlib import Path
app, scratch, bundle, version, build, mode = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6]
info_p = app / "Info.plist"
info = plistlib.loads(info_p.read_bytes())
if info.get("CFBundleIdentifier") != bundle: raise SystemExit(f"IPA bundle ID {info.get('CFBundleIdentifier')} != expected {bundle}")
info.update(CFBundleShortVersionString=version, CFBundleVersion=build, ITSAppUsesNonExemptEncryption=False)
dev = Path(os.environ.get("DEVELOPER_DIR") or subprocess.check_output(["xcode-select", "-p"], text=True).strip())
xinfo, xver = plistlib.loads((dev.parent / "Info.plist").read_bytes()), plistlib.loads((dev.parent / "version.plist").read_bytes())
pinfo = plistlib.loads((dev / "Platforms/iPhoneOS.platform/Info.plist").read_bytes())
xc = lambda *a: subprocess.check_output(["xcrun", "--sdk", "iphoneos", *a], text=True).strip()
sdk_ver, sdk_build, plat_ver = xc("--show-sdk-version"), xc("--show-sdk-build-version"), xc("--show-sdk-platform-version")
dt = {"DTPlatformName": "iphoneos", "DTPlatformVersion": plat_ver, "DTPlatformBuild": sdk_build, "DTSDKName": f"iphoneos{sdk_ver}", "DTSDKBuild": sdk_build, "DTXcode": str(xinfo.get("DTXcode", "")), "DTXcodeBuild": str(xver.get("ProductBuildVersion") or xinfo.get("DTXcodeBuild", "")), "DTCompiler": str(pinfo.get("DefaultProperties", {}).get("DTCompiler", "com.apple.compilers.llvm.clang.1_0")), "BuildMachineOSBuild": subprocess.check_output(["sw_vers", "-buildVersion"], text=True).strip()}
print("Stamped TestFlight DT* metadata:", dt)
for k, v in dt.items():
    if v: info[k] = v
info_p.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
profile = plistlib.loads((scratch / "profile.plist").read_bytes())
allowed, team = profile["Entitlements"], profile["TeamIdentifier"][0]
app_id = allowed.get("application-identifier", "")
if app_id.split(".", 1)[-1] != bundle: raise SystemExit(f"App Store profile is for {app_id}, not {bundle}")
if "ProvisionedDevices" in profile or profile.get("ProvisionsAllDevices") or allowed.get("beta-reports-active") is not True: raise SystemExit("Provisioning profile must be an App Store Distribution profile (beta-reports-active=true)")
if profile["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None): raise SystemExit("Provisioning profile has expired")
orig_raw = (scratch / "original-entitlements.plist").read_bytes()
orig = plistlib.loads(orig_raw) if orig_raw.strip() else {}
ent = {"application-identifier": app_id, "com.apple.developer.team-identifier": team, "get-task-allow": False, "beta-reports-active": True, "keychain-access-groups": orig.get("keychain-access-groups", [app_id]), **{k: v for k, v in orig.items() if k in allowed and k not in {"application-identifier", "com.apple.developer.team-identifier", "get-task-allow", "beta-reports-active", "keychain-access-groups"}}}
if mode == "push":
    if allowed.get("aps-environment") != "production": raise SystemExit("The iOS distribution profile needs production push. Regenerate IOS_APP_STORE_PROFILE_BASE64 or remove the override.")
    ent["aps-environment"] = "production"
(scratch / "entitlements.plist").write_bytes(plistlib.dumps(ent))
`;

async function resolveAppStoreProfile(creds: AppleCredentials, bundleId: string, certSha1Hex: string, mode: "app" | "push" | "extension" = "app"): Promise<Buffer> {
  const explicit = process.env.IOS_APP_STORE_PROFILE_BASE64?.trim();
  if (explicit && mode !== "extension") return Buffer.from(explicit, "base64");
  const bundleRes = await ascRequest(creds, `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=10`);
  let bundleRecord = (bundleRes?.data ?? []).find((i: any) => i?.attributes?.identifier === bundleId);
  if (!bundleRecord && mode === "extension") {
    bundleRecord = (await ascRequest(creds, "/v1/bundleIds", { data: { type: "bundleIds", attributes: { platform: "IOS", identifier: bundleId, name: (`Notification Service ${bundleId}`).replace(/[^A-Za-z0-9 ]+/g, " ").trim() } } })).data;
  }
  if (!bundleRecord) throw new Error(`Bundle ID ${bundleId} not found in App Store Connect.`);
  if (mode === "push") {
    const caps = await ascRequest(creds, `/v1/bundleIds/${bundleRecord.id}/bundleIdCapabilities?limit=100`);
    if (!caps.data.some((c: any) => c.attributes.capabilityType === "PUSH_NOTIFICATIONS")) {
      await ascRequest(creds, "/v1/bundleIdCapabilities", { data: { type: "bundleIdCapabilities", attributes: { capabilityType: "PUSH_NOTIFICATIONS" }, relationships: { bundleId: { data: { type: "bundleIds", id: bundleRecord.id } } } } });
    }
  }
  const [profilesRes, certsRes] = await Promise.all([
    ascRequest(creds, `/v1/bundleIds/${bundleRecord.id}/profiles?limit=50`),
    ascRequest(creds, `/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=50`),
  ]);
  const matchedCertId = (certsRes?.data ?? []).find((c: any) => typeof c?.attributes?.certificateContent === "string" && createHash("sha1").update(Buffer.from(c.attributes.certificateContent, "base64")).digest("hex").toLowerCase() === certSha1Hex.toLowerCase())?.id ?? null;
  const now = Date.now();
  for (const profile of profilesRes?.data ?? []) {
    const attr = profile?.attributes;
    if (attr?.profileType !== "IOS_APP_STORE" || attr?.profileState !== "ACTIVE" || typeof attr?.profileContent !== "string" || Date.parse(attr.expirationDate) <= now) continue;
    if (matchedCertId) {
      const pCerts = await ascRequest(creds, `/v1/profiles/${profile.id}/certificates?limit=20`).catch(() => null);
      if (!(pCerts?.data ?? []).some((c: any) => c?.id === matchedCertId)) continue;
    }
    const bytes = Buffer.from(attr.profileContent, "base64");
    if (mode === "push") {
      const xml = runCapture("security", ["cms", "-D"], { input: bytes });
      if (spawnSync("plutil", ["-extract", "Entitlements.aps-environment", "raw", "-"], { input: xml, encoding: "utf8" }).stdout?.trim() !== "production") continue;
    }
    return bytes;
  }
  if (!matchedCertId) throw new Error(`No active App Store profile found for ${bundleId}, and the uploaded P12 certificate (${certSha1Hex}) was not found in App Store Connect.`);
  const created = await ascRequest(creds, "/v1/profiles", {
    data: { type: "profiles", attributes: { name: `Disposabl AppStore ${bundleId} ${Date.now()}`, profileType: "IOS_APP_STORE" }, relationships: { bundleId: { data: { type: "bundleIds", id: bundleRecord.id } }, certificates: { data: [{ type: "certificates", id: matchedCertId }] } } },
  });
  const content = created?.data?.attributes?.profileContent;
  if (typeof content !== "string" || !content) throw new Error("App Store Connect did not return profile content.");
  return Buffer.from(content, "base64");
}

export async function deliverIos(ipaArg: string): Promise<void> {
  const ipaPath = resolve(ipaArg);
  if (!existsSync(ipaPath)) throw new Error(`Missing IPA at ${ipaPath}`);
  const envVars = {
    APP_STORE_CONNECT_ISSUER_ID: process.env.APP_STORE_CONNECT_ISSUER_ID?.trim(),
    APP_STORE_CONNECT_KEY_ID: process.env.APP_STORE_CONNECT_KEY_ID?.trim(),
    APP_STORE_CONNECT_PRIVATE_KEY: process.env.APP_STORE_CONNECT_PRIVATE_KEY?.trim(),
    IOS_DISTRIBUTION_P12_BASE64: process.env.IOS_DISTRIBUTION_P12_BASE64?.trim(),
    IOS_DISTRIBUTION_P12_PASSWORD: process.env.IOS_DISTRIBUTION_P12_PASSWORD,
  };
  const missing = Object.entries(envVars).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    console.log(`::notice::Skipping automatic TestFlight upload (missing GitHub secrets: ${missing.join(", ")}).`);
    appendStepSummary(`- **TestFlight**: Skipped — configure GitHub secrets \`${missing.join("`, `")}\` to auto-deliver merges on \`main\` to TestFlight.`);
    return;
  }
  const project = readProjectManifest(process.cwd()), bundleId = project.id!;
  const floorVersion = maxSemver(project.version || "1.0.0", process.env.APP_VERSION);
  const buildNumber = process.env.APP_BUILD_NUMBER || String(30000 + Number(process.env.GITHUB_RUN_NUMBER || 1));
  const scratch = mkdtempSync(join(tmpdir(), "disposabl-testflight-")), keychain = join(scratch, "signing.keychain-db"), keychainPassword = randomBytes(24).toString("hex");
  const creds: AppleCredentials = { issuerId: envVars.APP_STORE_CONNECT_ISSUER_ID!, keyId: envVars.APP_STORE_CONNECT_KEY_ID!, privateKey: envVars.APP_STORE_CONNECT_PRIVATE_KEY! };
  const resolved = await resolveStoreVersion({ platform: "ios", floorVersion, bundleId, requestedBuildNumber: Number(buildNumber), cwd: process.cwd(), appleCreds: creds });
  let version = resolved.effectiveVersion, versionNote = `[${resolved.source}] ${resolved.reason}`;
  console.log(`Resolved TestFlight version ${version} (${buildNumber}) ${versionNote}`);

  try {
    const p12Path = join(scratch, "distribution.p12");
    writeFileSync(p12Path, Buffer.from(envVars.IOS_DISTRIBUTION_P12_BASE64!, "base64"), { mode: 0o600 });
    runCmd("security", ["create-keychain", "-p", keychainPassword, keychain]);
    runCmd("security", ["unlock-keychain", "-p", keychainPassword, keychain]);
    runCmd("security", ["import", p12Path, "-P", envVars.IOS_DISTRIBUTION_P12_PASSWORD!, "-k", keychain, "-T", "/usr/bin/codesign"]);
    runCmd("security", ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychain]);
    const identitySha1 = runCapture("security", ["find-identity", "-v", "-p", "codesigning", keychain]).match(/([A-Fa-f0-9]{40})\s+"Apple Distribution:[^"]+"/)?.[1];
    if (!identitySha1) throw new Error("Could not find a valid Apple Distribution signing identity inside IOS_DISTRIBUTION_P12_BASE64.");

    const push = Boolean(project.features?.includes("notifications")), extensionId = `${bundleId}.NotificationService`;
    const profileBytes = await resolveAppStoreProfile(creds, bundleId, identitySha1, push ? "push" : "app");
    const extension = push ? await resolveAppStoreProfile(creds, extensionId, identitySha1, "extension") : null;
    const profilePath = join(scratch, "profile.mobileprovision");
    writeFileSync(profilePath, profileBytes, { mode: 0o600 });
    writeFileSync(join(scratch, "profile.plist"), runCapture("security", ["cms", "-D", "-i", profilePath]), { mode: 0o600 });

    const unpackedDir = join(scratch, "unpacked"), payloadDir = join(unpackedDir, "Payload");
    let appDir: string;
    if (statSync(ipaPath).isDirectory() && ipaPath.endsWith(".app")) {
      runCmd("mkdir", ["-p", payloadDir]); appDir = join(payloadDir, basename(ipaPath)); runCmd("ditto", [ipaPath, appDir]);
    } else {
      runCmd("ditto", ["-x", "-k", ipaPath, unpackedDir]);
      const appName = runCapture("ls", [payloadDir]).trim().split("\n").find((e) => e.endsWith(".app"));
      if (!appName) throw new Error("No .app bundle found inside IPA Payload/");
      appDir = join(payloadDir, appName);
    }
    const origEnt = spawnSync("codesign", ["--display", "--entitlements", "-", "--xml", appDir], { encoding: "utf8" });
    writeFileSync(join(scratch, "original-entitlements.plist"), origEnt.status === 0 ? origEnt.stdout : "", { mode: 0o600 });

    const entitlementsPath = join(scratch, "entitlements.plist");
    const stampAndSign = (targetVersion: string) => {
      runCmd("python3", ["-c", STAMP_PY, appDir, scratch, bundleId, targetVersion, buildNumber, push ? "push" : "app"]);
      writeFileSync(join(appDir, "embedded.mobileprovision"), profileBytes);
      if (extension) embedNotificationService({ run: runCmd, runCapture, appDir, scratch, bundleId: extensionId, profile: extension, identity: identitySha1, keychain });
      const frameworksDir = join(appDir, "Frameworks");
      if (existsSync(frameworksDir)) {
        for (const item of runCapture("find", [frameworksDir, "-depth", "(", "-type", "f", "-name", "*.dylib", "-o", "-type", "d", "-name", "*.framework", ")"]).trim().split("\n").filter(Boolean)) {
          runCmd("codesign", ["--force", "--sign", identitySha1, "--keychain", keychain, item]);
        }
      }
      runCmd("codesign", ["--force", "--sign", identitySha1, "--keychain", keychain, "--entitlements", entitlementsPath, appDir]);
      runCmd("codesign", ["--verify", "--deep", "--strict", appDir]);
      if (push && runCapture("plutil", ["-extract", "aps-environment", "raw", "-"], { input: runCapture("codesign", ["--display", "--entitlements", "-", "--xml", appDir]) }).trim() !== "production") {
        throw new Error("Missing production push entitlement on signed TestFlight app");
      }
      const signedIpa = join(scratch, "App-TestFlight.ipa");
      rmSync(signedIpa, { force: true });
      runCmd("ditto", ["-c", "-k", "--norsrc", "--keepParent", payloadDir, signedIpa]);
      return signedIpa;
    };

    const keysDir = join(scratch, "private_keys");
    runCmd("mkdir", ["-p", keysDir]);
    writeFileSync(join(keysDir, `AuthKey_${creds.keyId}.p8`), creds.privateKey.includes("\\n") ? creds.privateKey.replaceAll("\\n", "\n") : creds.privateKey, { mode: 0o600 });

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = spawnSync("xcrun", ["altool", "--upload-app", "--type", "ios", "--file", stampAndSign(version), "--apiKey", creds.keyId, "--apiIssuer", creds.issuerId], { encoding: "utf8", env: { ...process.env, API_PRIVATE_KEYS_DIR: keysDir } });
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.error) throw res.error;
      if (res.status === 0) break;
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (/90062|90186|must be higher than previously approved/i.test(combined) && attempt < 3) {
        const rejectedFloor = parseAppleRejectedVersion(combined), nextVersion = bumpSemver(maxSemver(version, rejectedFloor), "patch");
        console.log(`::notice::Apple rejected ${version} as already approved (${rejectedFloor ?? "unknown"}); retrying TestFlight upload as ${nextVersion}.`);
        versionNote = `[retry-90062] bumped ${version} -> ${nextVersion} after Apple rejected ${rejectedFloor ?? version}`;
        version = nextVersion;
        continue;
      }
      throw new Error(`xcrun --upload-app exited with status ${res.status}`);
    }
    appendStepSummary(`- **TestFlight (iOS)**: Uploaded \`${bundleId}\` v${version} (${buildNumber}) to TestFlight internal testing — ${versionNote} (not submitted for App Store review).`);
  } finally {
    spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error("Usage: disposabl-kit deliver-ios <path-to-ipa-or-app>");
  await deliverIos(process.argv[2]);
}
