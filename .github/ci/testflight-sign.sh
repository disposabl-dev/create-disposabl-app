#!/usr/bin/env bash
set -euo pipefail
input=$1 output=$2 scratch=$3 bundle_id=$4
umask 077
mkdir -p "$scratch/unpacked"
printf %s "${IOS_DISTRIBUTION_P12:?Missing Apple Distribution P12}" | base64 -D > "$scratch/identity.p12"
printf %s "${IOS_APP_STORE_PROFILE:?Missing App Store provisioning profile}" | base64 -D > "$scratch/profile.mobileprovision"
security cms -D -i "$scratch/profile.mobileprovision" > "$scratch/profile.plist"
ditto -x -k "$input" "$scratch/unpacked"
bundles=("$scratch"/unpacked/Payload/*.app)
[[ "${#bundles[@]}" == 1 && -d "${bundles[0]}" ]] || { echo "Expected one iOS bundle" >&2; exit 1; }
app=${bundles[0]}
[[ -z "$(find "$app" -mindepth 1 \( -name '*.appex' -o -name '*.app' \) -print -quit)" ]] || { echo "The archive has an extension or companion app that requires its own App Store profile" >&2; exit 1; }
codesign --display --entitlements - --xml "$app" > "$scratch/original-entitlements.plist"
python3 - "$app" "$scratch" "$bundle_id" <<'PY'
import datetime, fnmatch, os, plistlib, sys
from pathlib import Path
app, scratch, bundle = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
pl = lambda p: plistlib.loads(p.read_bytes())
info = pl(app / "Info.plist")
if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"], info["CFBundleVersion"]) != (bundle, os.environ["TESTFLIGHT_VERSION"], os.environ["TESTFLIGHT_BUILD"]):
    raise SystemExit("IPA bundle identifier or version does not match the deploy record")
profile = pl(scratch / "profile.plist")
allowed, (team,) = profile["Entitlements"], profile["TeamIdentifier"]
app_id = allowed.get("application-identifier", "")
if (profile["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    or "ProvisionedDevices" in profile or profile.get("ProvisionsAllDevices")
    or allowed.get("get-task-allow") is not False or allowed.get("beta-reports-active") is not True
    or allowed.get("com.apple.developer.team-identifier") != team or app_id.split(".", 1)[-1] != bundle):
    raise SystemExit("Use a current App Store distribution profile for " + bundle)
orig_f = scratch / "original-entitlements.plist"
orig = pl(orig_f) if orig_f.stat().st_size else {}
out = {**orig, "application-identifier": app_id, "com.apple.developer.team-identifier": team,
       "get-task-allow": False, "beta-reports-active": True,
       "keychain-access-groups": orig.get("keychain-access-groups", [app_id])}
def permitted(v, g):
    if isinstance(v, str) and isinstance(g, str): return fnmatch.fnmatchcase(v, g)
    if isinstance(v, list) and isinstance(g, list): return all(any(permitted(i, p) for p in g) for i in v)
    return type(v) is type(g) and v == g
for k, v in out.items():
    g = allowed.get(k)
    if k == "com.apple.developer.associated-domains" and g == "*" and isinstance(v, list): g = [g]
    if not permitted(v, g): raise SystemExit("App Store profile does not authorize entitlement " + k)
(scratch / "entitlements.plist").write_bytes(plistlib.dumps(out))
ek, cfg = "ITSAppUsesNonExemptEncryption", os.environ.get("TESTFLIGHT_USES_NON_EXEMPT_ENCRYPTION", "")
if cfg and cfg not in ("true", "false"): raise SystemExit("uses_non_exempt_encryption must be true or false")
if ek in info:
    if type(info[ek]) is not bool: raise SystemExit("ITSAppUsesNonExemptEncryption must be a boolean")
    if cfg and info[ek] != (cfg == "true"): raise SystemExit("The workflow's export declaration conflicts with the IPA")
elif cfg:
    info[ek] = cfg == "true"
    (app / "Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
else:
    raise SystemExit("Declare ITSAppUsesNonExemptEncryption in the IPA or in the production workflow")
PY

keychain="$scratch/signing.keychain-db" password=$(openssl rand -hex 24)
trap 'security delete-keychain "$keychain" >/dev/null 2>&1 || true' EXIT
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$scratch/identity.p12" -P "${IOS_DISTRIBUTION_PASSWORD:?Missing P12 password}" -k "$keychain" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/"Apple Distribution:/{print $2}')
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]] || { echo "Expected one valid Apple Distribution identity" >&2; exit 1; }
python3 -c 'import hashlib,plistlib,sys; p=plistlib.loads(open(sys.argv[1],"rb").read()); sys.argv[2].lower() in {hashlib.sha1(c).hexdigest() for c in p["DeveloperCertificates"]} or sys.exit("The Apple Distribution certificate does not belong to the App Store profile")' "$scratch/profile.plist" "$identity"
cp "$scratch/profile.mobileprovision" "$app/embedded.mobileprovision"
if [[ -d "$app/Frameworks" ]]; then
  while IFS= read -r -d '' target; do codesign --force --sign "$identity" --keychain "$keychain" "$target"; done < <(find "$app/Frameworks" -depth \( -type d -name '*.framework' -o -type f -name '*.dylib' \) -print0)
fi
codesign --force --sign "$identity" --keychain "$keychain" --entitlements "$scratch/entitlements.plist" "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$scratch/unpacked/Payload" "$output"
unzip -tq "$output" >/dev/null
