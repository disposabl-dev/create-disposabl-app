#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, runCapture, runCmd } from "./_util";

const EXT_PY = `
import datetime, plistlib, subprocess, sys
from pathlib import Path
app, ext, bundle, ent = sys.argv[1:]
info = plistlib.loads((Path(app) / "Info.plist").read_bytes())
prof = lambda root: plistlib.loads(subprocess.check_output(["security", "cms", "-D", "-i", str(Path(root) / "embedded.mobileprovision")]))
main, sub = prof(app), prof(ext)
allowed = sub["Entitlements"]
if sub["TeamIdentifier"] != main["TeamIdentifier"] or not allowed["application-identifier"].endswith("." + bundle) or allowed.get("get-task-allow"): raise SystemExit("Unexpected notification extension signing profile")
if sub["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None): raise SystemExit("Notification extension signing profile expired")
Path(ent).write_bytes(plistlib.dumps({k: allowed[k] for k in ["application-identifier", "com.apple.developer.team-identifier", "get-task-allow", "beta-reports-active"] if k in allowed}))
meta = {k: v for k, v in info.items() if k.startswith("DT") or k in ["CFBundleShortVersionString", "CFBundleVersion", "CFBundleSupportedPlatforms", "UIDeviceFamily", "MinimumOSVersion", "BuildMachineOSBuild"]}
meta.update(CFBundleIdentifier=bundle, CFBundleExecutable="NotificationService", CFBundleName="NotificationService", CFBundleDisplayName="Notification Service", CFBundlePackageType="XPC!", CFBundleInfoDictionaryVersion="6.0", NSExtension={"NSExtensionPointIdentifier": "com.apple.usernotifications.service", "NSExtensionPrincipalClass": "NotificationService"})
(Path(ext) / "Info.plist").write_bytes(plistlib.dumps(meta))
`;

export function embedNotificationService({
  run,
  runCapture: cap,
  appDir,
  scratch,
  bundleId,
  profile,
  identity,
  keychain,
}: {
  run: typeof runCmd;
  runCapture: typeof runCapture;
  appDir: string;
  scratch: string;
  bundleId: string;
  profile: Buffer;
  identity: string;
  keychain: string;
}): void {
  const dir = join(appDir, "PlugIns", "NotificationService.appex"),
    entitlements = join(scratch, "extension-entitlements.plist");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "embedded.mobileprovision"), profile);
  run("python3", ["-c", EXT_PY, appDir, dir, bundleId, entitlements]);
  const minimum = cap("plutil", [
    "-extract",
    "MinimumOSVersion",
    "raw",
    join(appDir, "Info.plist"),
  ]).trim();
  run("xcrun", [
    "--sdk",
    "iphoneos",
    "swiftc",
    "-O",
    "-application-extension",
    "-parse-as-library",
    "-target",
    `arm64-apple-ios${minimum}`,
    "-Xlinker",
    "-e",
    "-Xlinker",
    "_NSExtensionMain",
    "-Xlinker",
    "-rpath",
    "-Xlinker",
    "@executable_path/../../Frameworks",
    fileURLToPath(new URL("./NotificationService.swift", import.meta.url)),
    "-o",
    join(dir, "NotificationService"),
  ]);
  run("codesign", [
    "--force",
    "--sign",
    identity,
    "--keychain",
    keychain,
    "--entitlements",
    entitlements,
    dir,
  ]);
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2)),
    req = (k: string) => {
      const v = args.get(k);
      if (typeof v !== "string" || !v) throw new Error(`Missing required ${k}`);
      return v;
    };
  embedNotificationService({
    run: runCmd,
    runCapture,
    appDir: req("--app-dir"),
    scratch: req("--scratch"),
    bundleId: req("--bundle-id"),
    profile: readFileSync(req("--profile")),
    identity: req("--identity"),
    keychain: req("--keychain"),
  });
}
