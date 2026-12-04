#!/usr/bin/env bash
# Measure the published R2 kit on a clean Linux worker with a newly generated app.
set -euo pipefail
platform=${1:?Expected android or ios}
case "$platform" in android|ios) ;; *) exit 2 ;; esac
ci_dir=$(cd "$(dirname "$0")" && pwd)
export RUNNER_TEMP=${RUNNER_TEMP:?}
work=$(mktemp -d "$RUNNER_TEMP/r2-build-benchmark.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

started=$SECONDS
bash "$ci_dir/r2-kit.sh" "$platform" "$work/kit"
source "$work/kit/env.sh"
test -x "$EXACT_BAKE_TOOL"
case "$platform" in
  android) test -s "$EXACT_R2_KIT/bases/android-repack-base.apk" ;;
  ios) test -s "$EXACT_R2_KIT/bases/ios-repack-base.ipa" ;;
esac
printf 'R2 %s kit for Exact %s ready in %ss.\n' "$platform" "$EXACT_REF" "$((SECONDS - started))" \
  | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

bun "$EXACT/scripts/exact.mjs" new "$work/app" --with ios,mac,android,windows --name BoatSmoke --bundle-id dev.boat.exact.smoke
cd "$work/app"
mkdir -p assets
cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
public_key=$(bun -e 'const { generateKeyPairSync } = require("node:crypto"); console.log(generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"));')
jq --arg key "$public_key" '
  .icons = [{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}]
  | .deploy = {
      activate: "immediate", store: {ios:"A",android:"A",macos:"A"},
      channel: "base", channels: {base:"appdrop"},
      signing: {key:"ci",keys:{ci:$key}}
    }
' app.json > "$work/manifest"
mv "$work/manifest" app.json
if [[ "$platform" == android ]]; then
  keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$work/android.p12" -storepass benchmarkonly \
    -keypass benchmarkonly -alias android -keyalg RSA -dname CN=BoatBenchmark -validity 2
  export ANDROID_APK_SIGNING
  ANDROID_APK_SIGNING=$(jq -n --arg key "$(base64 -w0 "$work/android.p12")" '{password:"benchmarkonly",keystore:$key}')
fi

build_started=$SECONDS
RUNNER_TEMP="$work" EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 bash "$ci_dir/native.sh" repack "$platform"
printf 'R2 %s artifact verified in %ss repack time, %ss from kit request.\n' \
  "$platform" "$((SECONDS - build_started))" "$((SECONDS - started))" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
