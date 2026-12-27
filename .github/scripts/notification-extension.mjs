import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// This extension has its own bundle identifier, profile and signature. It only
// reads the notification supplied by iOS, so it doesn't need its own APNs key.
export function embedNotificationService({
  run,
  runCapture,
  appDir,
  scratch,
  bundleId,
  profile,
  identity,
  keychain,
}) {
  const dir = join(appDir, "PlugIns", "NotificationService.appex");
  mkdirSync(dir, { recursive: true });
  const profilePath = join(dir, "embedded.mobileprovision");
  const entitlements = join(scratch, "extension-entitlements.plist");
  writeFileSync(profilePath, profile);
  run("python3", [
    "-c",
    `
import plistlib, sys, subprocess, datetime
from pathlib import Path
app, ext, bundle, ent = sys.argv[1:]
info = plistlib.loads((Path(app)/"Info.plist").read_bytes())
def profile(root):
    return plistlib.loads(subprocess.check_output(["security","cms","-D","-i",str(Path(root)/"embedded.mobileprovision")]))
main = profile(app)
sub = profile(ext)
allowed = sub["Entitlements"]
if sub["TeamIdentifier"] != main["TeamIdentifier"] or not allowed["application-identifier"].endswith("." + bundle) or allowed.get("get-task-allow"):
    raise SystemExit("Unexpected notification extension signing profile")
if sub["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
    raise SystemExit("Notification extension signing profile expired")
Path(ent).write_bytes(plistlib.dumps({key: allowed[key] for key in ["application-identifier", "com.apple.developer.team-identifier", "get-task-allow", "beta-reports-active"] if key in allowed}))
meta = {k:v for k,v in info.items() if k.startswith("DT") or k in ["CFBundleShortVersionString","CFBundleVersion","CFBundleSupportedPlatforms","UIDeviceFamily","MinimumOSVersion","BuildMachineOSBuild"]}
meta.update(CFBundleIdentifier=bundle, CFBundleExecutable="NotificationService", CFBundleName="NotificationService",
            CFBundleDisplayName="Notification Service", CFBundlePackageType="XPC!", CFBundleInfoDictionaryVersion="6.0",
            NSExtension={"NSExtensionPointIdentifier":"com.apple.usernotifications.service","NSExtensionPrincipalClass":"NotificationService"})
(Path(ext)/"Info.plist").write_bytes(plistlib.dumps(meta))
`,
    appDir,
    dir,
    bundleId,
    entitlements,
  ]);
  const minimum = runCapture("plutil", [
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
    "arm64-apple-ios" + minimum,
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
