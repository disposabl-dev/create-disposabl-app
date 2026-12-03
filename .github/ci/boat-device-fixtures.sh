#!/usr/bin/env bash
# Build ephemeral device qualification apps from the separately verified Exact revision.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${GITHUB_WORKSPACE:?}" "${PLATFORM:?}"
ref=b2faef1f203915b864aed27e201d32c6fe66d6e4
export EXACT="$RUNNER_TEMP/boat-fixture-exact"
bash "$GITHUB_WORKSPACE/.github/ci/checkout.sh" "$ref" "$EXACT"
(cd "$EXACT" && bun install --frozen-lockfile)
command -v rustup >/dev/null || { curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal; export PATH="$HOME/.cargo/bin:$PATH"; }
case "$PLATFORM" in
  android)
    : "${ANDROID_HOME:?}"
    sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
    yes | "$sdk" --licenses >/dev/null || true
    "$sdk" 'platforms;android-37.2' 'build-tools;37.0.0' 'ndk;27.3.13750724'
    (cd "$EXACT" && rustup target add x86_64-linux-android)
    ;;
  ios)
    [[ $(uname -m) == arm64 ]] || { echo 'iOS fixture requires Apple Silicon' >&2; exit 1; }
    (cd "$EXACT" && rustup target add aarch64-apple-ios-sim)
    ;;
  *) echo "Unsupported fixture platform: $PLATFORM" >&2; exit 1 ;;
esac
out="$RUNNER_TEMP/boat-mobile-fixtures"
mkdir -p "$out"
for name in paperstack star-catch; do
  app="$GITHUB_WORKSPACE/fixture-source/packages/backend/boat/fixtures/$name"
  (cd "$app" && bun install --frozen-lockfile)
  if [[ "$PLATFORM" == android ]]; then
    (cd "$app" && bun "$EXACT/scripts/exact.mjs" android --abis x86_64 --no-install --json > "$RUNNER_TEMP/$name.json")
    cp "$(jq -er '.path' "$RUNNER_TEMP/$name.json")" "$out/$name.apk"
  else
    (cd "$EXACT" && EXACT_APP_DIR="$app" bun host/apple/build.mjs --ios --no-install --json > "$RUNNER_TEMP/$name.json")
    built=$(jq -er '.path' "$RUNNER_TEMP/$name.json")
    case "$name" in paperstack) label=Paperstack;; star-catch) label=StarCatch;; esac
    [[ -d "$built" && $(basename "$built") == "$label.app" ]]
    COPYFILE_DISABLE=1 tar -czf "$out/$label.app.tar.gz" -C "$(dirname "$built")" "$label.app"
  fi
done
