#!/usr/bin/env bash
# Build ephemeral device qualification apps from the separately verified Exact revision.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${GITHUB_WORKSPACE:?}" "${PLATFORM:?}"
ref=b2faef1f203915b864aed27e201d32c6fe66d6e4
export EXACT="$RUNNER_TEMP/boat-fixture-exact"
export EXACT_FEEDBACK=0 CONVEX_ORIGIN=ws://127.0.0.1:3210
bash "$GITHUB_WORKSPACE/.github/ci/checkout.sh" "$ref" "$EXACT"
(cd "$EXACT" && bun install --frozen-lockfile)
command -v rustup >/dev/null || { curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal; export PATH="$HOME/.cargo/bin:$PATH"; }
case "$PLATFORM" in
  android)
    : "${ANDROID_HOME:?}"
    sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
    yes | "$sdk" --licenses >/dev/null || true
    "$sdk" 'platforms;android-37.2' 'build-tools;37.0.0' 'ndk;27.3.13750724'
    target=x86_64-linux-android
    ;;
  ios)
    [[ $(uname -m) == arm64 ]] || { echo 'iOS fixture requires Apple Silicon' >&2; exit 1; }
    target=aarch64-apple-ios-sim
    ;;
  *) echo "Unsupported fixture platform: $PLATFORM" >&2; exit 1 ;;
esac
(
  cd "$EXACT"
  rustup target add "$target"
  host=$(rustc -vV | awk '/^host:/ {print $2}')
  cargo run --locked --manifest-path vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml -- \
    --target "$host" --target "$target"
)
out="$RUNNER_TEMP/boat-mobile-fixtures"
apps="$RUNNER_TEMP/boat-fixture-apps"
mkdir -p "$out" "$apps"
for name in paperstack star-catch; do
  app="$apps/$name"
  cp -a "$GITHUB_WORKSPACE/fixture-source/packages/backend/boat/fixtures/$name" "$app"
  mkdir -p "$app/.exact"
  ln -s "$EXACT" "$app/.exact/checkout"
  if [[ -f "$app/bun.lock" ]]; then (cd "$app" && bun install --frozen-lockfile); fi
  if [[ "$PLATFORM" == android ]]; then
    (cd "$app" && bun exact.mjs android --abis x86_64 --no-install --json | tee "$RUNNER_TEMP/$name.log")
    built=$(jq -Rer 'fromjson? | .path // empty' "$RUNNER_TEMP/$name.log" | tail -1)
    cp "$built" "$out/$name.apk"
  else
    (cd "$EXACT" && EXACT_APP_DIR="$app" bun host/apple/build.mjs --ios --no-install --json | tee "$RUNNER_TEMP/$name.log")
    built=$(jq -Rer 'fromjson? | .path // empty' "$RUNNER_TEMP/$name.log" | tail -1)
    case "$name" in paperstack) label=Paperstack;; star-catch) label=StarCatch;; esac
    [[ -d "$built" && "$built" == *.app ]]
    COPYFILE_DISABLE=1 tar -czf "$out/$label.app.tar.gz" -C "$(dirname "$built")" "$(basename "$built")"
  fi
done
