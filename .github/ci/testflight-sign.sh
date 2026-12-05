#!/usr/bin/env bash
set -euo pipefail
input=$1
output=$2
scratch=$3
bundle_id=$4

umask 077
mkdir -p "$scratch/unpacked"
printf %s "${IOS_DISTRIBUTION_P12:?Missing Apple Distribution P12}" | base64 -D > "$scratch/identity.p12"
printf %s "${IOS_APP_STORE_PROFILE:?Missing App Store provisioning profile}" | base64 -D > "$scratch/profile.mobileprovision"
security cms -D -i "$scratch/profile.mobileprovision" > "$scratch/profile.plist"
ditto -x -k "$input" "$scratch/unpacked"
bundles=("$scratch"/unpacked/Payload/*.app)
[[ "${#bundles[@]}" == 1 && -d "${bundles[0]}" ]] || { echo "Expected one iOS bundle" >&2; exit 1; }
app=${bundles[0]}
if [[ -n "$(find "$app" -mindepth 1 \( -name '*.appex' -o -name '*.app' \) -print -quit)" ]]; then
  echo "The archive has an extension or companion app that requires its own App Store profile" >&2
  exit 1
fi
codesign --display --entitlements - --xml "$app" > "$scratch/original-entitlements.plist"
python3 - "$app" "$scratch" "$bundle_id" <<'PY'
import datetime
import fnmatch
import os
import plistlib
import sys
from pathlib import Path

app, scratch = map(Path, sys.argv[1:3])
bundle = sys.argv[3]

def plist(path):
    with path.open("rb") as handle:
        return plistlib.load(handle)

info = plist(app / "Info.plist")
if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"], info["CFBundleVersion"]) != (
    bundle, os.environ["TESTFLIGHT_VERSION"], os.environ["TESTFLIGHT_BUILD"],
):
    raise SystemExit("IPA bundle identifier or version does not match the deploy record")

profile = plist(scratch / "profile.plist")
allowed = profile["Entitlements"]
team, = profile["TeamIdentifier"]
app_id = allowed.get("application-identifier", "")
if (
    profile["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    or "ProvisionedDevices" in profile or profile.get("ProvisionsAllDevices")
    or allowed.get("get-task-allow") is not False or allowed.get("beta-reports-active") is not True
    or allowed.get("com.apple.developer.team-identifier") != team
    or app_id.split(".", 1)[-1] != bundle
):
    raise SystemExit("Use a current App Store distribution profile for " + bundle)

original_file = scratch / "original-entitlements.plist"
original = plist(original_file) if original_file.stat().st_size else {}
out = {
    "application-identifier": app_id,
    "com.apple.developer.team-identifier": team,
    "get-task-allow": False,
    "beta-reports-active": True,
    "keychain-access-groups": original.get("keychain-access-groups", [app_id]),
}

def permitted(value, grant):
    if isinstance(value, str) and isinstance(grant, str):
        return fnmatch.fnmatchcase(value, grant)
    if isinstance(value, list) and isinstance(grant, list):
        return all(any(permitted(item, pattern) for pattern in grant) for item in value)
    return type(value) is type(grant) and value == grant

for key, value in original.items():
    if key not in out:
        out[key] = value
for key, value in out.items():
    grant = allowed.get(key)
    # Apple can grant Associated Domains with a scalar wildcard even though
    # the app entitlement is an array of domain strings.
    if key == "com.apple.developer.associated-domains" and grant == "*" and isinstance(value, list):
        grant = [grant]
    if not permitted(value, grant):
        raise SystemExit("App Store profile does not authorize entitlement " + key)
with (scratch / "entitlements.plist").open("wb") as handle:
    plistlib.dump(out, handle)
encryption_key = "ITSAppUsesNonExemptEncryption"
configured = os.environ.get("TESTFLIGHT_USES_NON_EXEMPT_ENCRYPTION", "")
if configured and configured not in ("true", "false"):
    raise SystemExit("uses_non_exempt_encryption must be true or false")
if encryption_key in info:
    if type(info[encryption_key]) is not bool:
        raise SystemExit("ITSAppUsesNonExemptEncryption must be a boolean")
    if configured and info[encryption_key] != (configured == "true"):
        raise SystemExit("The workflow's export declaration conflicts with the IPA")
elif configured:
    info[encryption_key] = configured == "true"
    with (app / "Info.plist").open("wb") as handle:
        plistlib.dump(info, handle, fmt=plistlib.FMT_BINARY)
else:
    raise SystemExit("Declare ITSAppUsesNonExemptEncryption in the IPA or in the production workflow")
PY

keychain="$scratch/signing.keychain-db"
password=$(openssl rand -hex 24)
trap 'security delete-keychain "$keychain" >/dev/null 2>&1 || true' EXIT
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$scratch/identity.p12" -P "${IOS_DISTRIBUTION_PASSWORD:?Missing P12 password}" \
  -k "$keychain" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
identity=$(security find-identity -v -p codesigning "$keychain" |
  awk '/"Apple Distribution:/{print $2}')
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]] || { echo "Expected one valid Apple Distribution identity" >&2; exit 1; }

# A profile can name more than one distribution certificate. The certificate
# with the private key must be among the profiles Apple's portal authorized.
python3 - "$scratch/profile.plist" "$identity" <<'PY'
import hashlib
import plistlib
import sys

with open(sys.argv[1], "rb") as handle:
    profile = plistlib.load(handle)
if sys.argv[2].lower() not in {hashlib.sha1(cert).hexdigest() for cert in profile["DeveloperCertificates"]}:
    raise SystemExit("The Apple Distribution certificate does not belong to the App Store profile")
PY
cp "$scratch/profile.mobileprovision" "$app/embedded.mobileprovision"
if [[ -d "$app/Frameworks" ]]; then
  while IFS= read -r -d '' target; do
    codesign --force --sign "$identity" --keychain "$keychain" "$target"
  done < <(find "$app/Frameworks" -depth \( -type d -name '*.framework' -o -type f -name '*.dylib' \) -print0)
fi
codesign --force --sign "$identity" --keychain "$keychain" --entitlements "$scratch/entitlements.plist" "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$scratch/unpacked/Payload" "$output"
unzip -tq "$output" >/dev/null
