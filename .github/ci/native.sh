#!/usr/bin/env bash
# Run in the app directory after setup.sh supplies EXACT.
set -euo pipefail
phase=${1:?expected prepare, build, repack, or publish}; platform=${2:?expected android, ios, macos, linux, or windows}
: "${RUNNER_TEMP:?}"
case "$platform" in android|ios|macos|linux|windows) ;; *) exit 2 ;; esac
out="$RUNNER_TEMP/$platform-artifacts"
ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
restore=
if [[ "$phase" == prepare && ${3:-} == restore ]]; then
  bash "$(dirname "$0")/setup.sh" "$platform" restore & restore=$!
  unset GH_TOKEN
  trap 'wait "$restore" || true' EXIT
fi
if [[ ( "$platform" == ios || "$platform" == macos ) && "$phase" != publish && "$phase" != repack ]]; then
  source "$ci_dir/apple-linux.sh"
  if [[ "$(uname -s)" == Linux ]]; then
    apple_linux "$phase" "$platform" "$ci_dir"
    apple_root=${EXACT_APPLE_ROOT:-$RUNNER_TEMP/exact-apple}
    export EXACT_APPLE_SDK="$apple_root/$platform" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin
    export PATH="$apple_root/bin:$apple_root/swift/usr/bin:$EXACT_APPLE_LLVM_BIN:$PATH"
    if [[ "$phase" == build && -f "$CARGO_TARGET_DIR/GeneratedBatch.swift" && -f "$EXACT/kernel/build/apple-batch.mjs" ]]; then
      bun "$EXACT/kernel/build/apple-batch.mjs"
      generated="$EXACT/host/apple/Sources/ExactCore/GeneratedBatch.swift"
      if cmp -s "$generated" "$CARGO_TARGET_DIR/GeneratedBatch.swift"; then
        touch -r "$CARGO_TARGET_DIR/GeneratedBatch.swift" "$generated"
      fi
    fi
  fi
fi
case "$phase" in
  prepare)
    : "${EXACT:?}"
    case "$platform" in
      android)
        : "${ANDROID_HOME:?}"
        sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
        yes | "$sdk" --licenses >/dev/null || true
        "$sdk" 'platforms;android-37.2' 'build-tools;37.0.0' 'ndk;27.1.12297006'
        bash "$(dirname "$0")/android-tools.sh" install >/dev/null
        target=aarch64-linux-android ;;
      ios) target=aarch64-apple-ios ;;
      macos) target=aarch64-apple-darwin ;;
      linux)
        sudo apt-get -qq update
        sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends \
          pkg-config clang libudev-dev libinput-dev libdrm-dev libgbm-dev \
          libxkbcommon-dev libfontconfig1-dev libfreetype-dev libwayland-dev >/dev/null
        target=x86_64-unknown-linux-gnu ;;
      windows)
        target=x86_64-pc-windows-msvc ;;
    esac
    # The SDK installers and cache transfer are independent. Rust uses the restored tree.
    if [[ -n "$restore" ]]; then wait "$restore"; trap - EXIT; fi
    if [[ -f app.json ]] && jq -e '.game != null' app.json >/dev/null 2>&1; then
      export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
      if [[ "${3:-}" == restore && "${EXACT_GAME_CACHE_READY:-0}" != 1 && -x "$ci_dir/game-cache.sh" ]]; then
        bash "$ci_dir/game-cache.sh" restore "$platform"
        export EXACT_GAME_CACHE_READY=1
      fi
      if [[ -n "${GITHUB_ENV:-}" ]]; then
        printf 'CARGO_BUILD_BUILD_DIR=%s\nEXACT_GAME_APP=1\n' "$CARGO_BUILD_BUILD_DIR" >> "$GITHUB_ENV"
      fi
    fi
    if [[ "$platform" == windows ]]; then
      source "$ci_dir/windows-linux.sh"
      windows_linux prepare
    fi
    cargo_check="$EXACT/scripts/cargo-check.mjs"
    android_profile="$CARGO_TARGET_DIR/.android-release-per-crate-v1"
    profile=
    # Switch Android builds when the refresh has qualified a matching Rust cache.
    if [[ "$platform" == android && ( ${EXACT_ANDROID_CACHE_SEED:-} == 1 || -f "$android_profile" ) ]]; then
      profile=android
    elif [[ $(git hash-object "$cargo_check") == d7768e7b031d561b831ea64c08905887088d2f06 ]]; then
      profile=legacy
    fi
    if [[ -n "$profile" ]]; then
      python3 - "$cargo_check" "$profile" <<'PYCODE'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
if sys.argv[2] == "android":
    old = "export function wholeProgram(kind, profile) {\n"
    new = old + """  if (kind === 'android' && profile === 'release') return ['--config','profile.release.lto="off"','--config','profile.release.codegen-units=16'];\n"""
else:
    old = """profile === 'release' ? ['--config','profile.release.lto="fat"']"""
    new = """['release','balanced'].includes(profile) ? ['--config',`profile.${profile}.lto="off"`,'--config',`profile.${profile}.codegen-units=16`]"""
if new in source:
    sys.exit(0)
if source.count(old) != 1:
    sys.exit("Exact's Cargo profile hook has changed")
path.write_text(source.replace(old, new))
PYCODE
      if [[ "$profile" == android ]]; then
        touch "$android_profile"
        echo 'Android Rust release profile: LTO off, 16 codegen units'
      fi
    fi
    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
    rust_targets=("$target")
    if [[ "$platform" == android ]]; then
      rust_targets+=(x86_64-linux-android)
    fi
    if ! rustc +"$pin" --version >/dev/null 2>&1 || ! cargo +"$pin" --version >/dev/null 2>&1; then
      rustup toolchain uninstall "$pin" >/dev/null 2>&1 || true
      rustup_target_args=()
      for t in "${rust_targets[@]}"; do rustup_target_args+=(--target "$t"); done
      rustup toolchain install "$pin" --profile minimal --component rustc --component cargo "${rustup_target_args[@]}"
    else
      rustup target add --toolchain "$pin" "${rust_targets[@]}"
    fi
    rustc +"$pin" --version >/dev/null
    cargo +"$pin" --version >/dev/null
    host=$(rustc +"$pin" -vV | awk '/^host:/ {print $2}')
    hermes_target_args=(--target "$host")
    for t in "${rust_targets[@]}"; do hermes_target_args+=(--target "$t"); done
    cargo +"$pin" run --locked --manifest-path "$EXACT/vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml" -- "${hermes_target_args[@]}"
    # Ensure Exact workspace crates are present in CARGO_HOME before offline builds (e.g. verify-heads.mjs).
    if [[ -f "$EXACT/Cargo.toml" ]] && ! cargo +"$pin" metadata --locked --offline --format-version 1 --manifest-path "$EXACT/Cargo.toml" >/dev/null 2>&1; then
      cargo +"$pin" fetch --locked --manifest-path "$EXACT/Cargo.toml"
    fi
    if [[ -f app.json ]] && jq -e '.game != null' app.json >/dev/null 2>&1; then
      rustup component add --toolchain "$pin" rustfmt clippy
      rustup target add --toolchain "$pin" wasm32-unknown-unknown
      if [[ -f Cargo.lock ]]; then
        bun --no-env-file "$EXACT/game/app/shells.mjs" "$PWD"
        if ! cargo +"$pin" fetch --locked --offline --manifest-path .shells/Cargo.toml >/dev/null 2>&1; then
          cargo +"$pin" fetch --locked --manifest-path .shells/Cargo.toml
        fi
      else
        bun --no-env-file -e '
          const { sdkFetch } = await import(process.env.EXACT + "/game/app/shells.mjs");
          if (!sdkFetch({ offline: true }).ok) {
            const res = sdkFetch();
            if (!res.ok) { console.error(res.message); process.exit(1); }
          }
        '
      fi
    fi
    ;;
  build)
    mkdir -p "$out"
    if [[ -f app.json && -f "$ci_dir/app-icon-gen.mjs" ]]; then
      bun --no-env-file "$ci_dir/app-icon-gen.mjs" --ensure "$PWD"
    fi
    case "$platform" in
      android)
        : "${ANDROID_APK_SIGNING:?Missing the Android APK signing key}" "${ANDROID_HOME:?}"
        signing=$(mktemp -d "$RUNNER_TEMP/android-signing.XXXXXX")
        trap 'rm -rf "$signing"' EXIT
        export EXACT_KEYSTORE="$signing/key.p12" EXACT_KEY_ALIAS=android EXACT_UPDATE_TRUST=production
        EXACT_KEYSTORE_PASSWORD=$(jq -er '.password | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING")
        echo "::add-mask::$EXACT_KEYSTORE_PASSWORD"
        export EXACT_KEYSTORE_PASSWORD EXACT_KEY_PASSWORD="$EXACT_KEYSTORE_PASSWORD"
        jq -er '.keystore | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING" | base64 --decode > "$EXACT_KEYSTORE"
        unset ANDROID_APK_SIGNING
        for attempt in 1 2; do
          if { bun exact.mjs android --release --no-install --json > "$out/build.json"; } 2>&1 | tee "$signing/build.log" >&2; then break; fi
          [[ "$attempt" == 1 ]] && grep -Fq 'Received status code 429 from server' "$signing/build.log" || exit 1
          echo 'Gradle dependency download was rate-limited. Retrying on this runner in 15 seconds.' >&2
          sleep 15
        done
        cp "$(jq -er '.path' "$out/build.json")" "$out/app.apk"
        apksigner=$(bash "$(dirname "$0")/android-tools.sh" path)
        "$apksigner" verify --print-certs "$out/app.apk" > "$signing/cert.txt"
        expected=$(keytool -exportcert -keystore "$EXACT_KEYSTORE" -storepass:env EXACT_KEYSTORE_PASSWORD -alias android | shasum -a 256 | cut -d ' ' -f 1)
        actual=$(awk -F 'certificate SHA-256 digest: ' '/certificate SHA-256 digest:/ {print tolower($NF)}' "$signing/cert.txt" | sort -u)
        [[ "$expected" =~ ^[0-9a-f]{64}$ && "$actual" == "$expected" ]] || {
          echo "APK signing key mismatch. Expected $expected. Found ${actual:-no certificate}." >&2; exit 1;
        }
        if [[ ( "${GITHUB_EVENT_NAME:-}" == push || "${EXACT_BUILD_AAB:-0}" == 1 ) && -f "$ci_dir/apk-to-aab.mjs" ]]; then
          bun --no-env-file "$ci_dir/apk-to-aab.mjs" \
            --apk "$out/app.apk" \
            --out "$out/app.aab" \
            --keystore "$EXACT_KEYSTORE" \
            --ks-pass-env EXACT_KEYSTORE_PASSWORD \
            --ks-alias "$EXACT_KEY_ALIAS"
        fi ;;
      ios)
        bun exact.mjs ios --device --release --unsigned --archive "$out/app.ipa" --json > "$out/build.json"
        unzip -tq "$out/app.ipa" >/dev/null
        unpacked=$(mktemp -d "$RUNNER_TEMP/ios-archive.XXXXXX")
        trap 'rm -rf -- "$unpacked"' EXIT
        unzip -q "$out/app.ipa" 'Payload/*' -d "$unpacked"
        bundles=("$unpacked"/Payload/*.app)
        [[ ${#bundles[@]} == 1 && -d "${bundles[0]}" ]]
        apple_verify_bundle "${bundles[0]}" ios "$out" ;;
      macos)
        if [[ -f macos/modules/Updates.swift && ! -d macos/modules/Sparkle.xcframework ]]; then
          bun --no-env-file "$ci_dir/sparkle.mjs" ensure-xcframework macos/modules >/dev/null
        fi
        if [[ -f macos/modules/DesktopIosInstaller.swift && ! -d macos/modules/DesktopSigningEngine.xcframework && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
          gh release download desktop-signing-engine-v1 -p DesktopSigningEngine.xcframework.tar.gz -D "$RUNNER_TEMP" -R "$GITHUB_REPOSITORY" --clobber
          tar -xzf "$RUNNER_TEMP/DesktopSigningEngine.xcframework.tar.gz" -C macos/modules
          rm -f "$RUNNER_TEMP/DesktopSigningEngine.xcframework.tar.gz"
        fi
        EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$out/build.json"
        bundle=$(jq -er '.path | select(endswith(".app"))' "$out/build.json")
        apple_verify_bundle "$bundle" macos "$out"
        rm -f -- "$out/app.zip"
        (cd "$(dirname "$bundle")" && zip -q -r -y "$out/app.zip" "$(basename "$bundle")")
        unzip -tq "$out/app.zip" >/dev/null ;;
      linux)
        EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}" \
          bun --no-env-file "$ci_dir/build-linux-release.mjs" --out "$out" --json > "$out/build.json"
        archive=$(jq -er '.path | select(endswith(".tar.gz"))' "$out/build.json")
        test -s "$archive"
        tar -tzf "$archive" >/dev/null ;;
      windows)
        source "$ci_dir/windows-linux.sh"
        windows_linux env
        EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}" \
          bun --no-env-file "$ci_dir/build-windows-release.mjs" --out "$out" --json > "$out/build.json"
        archive=$(jq -er '.path | select(endswith(".zip"))' "$out/build.json")
        test -s "$archive"
        unzip -tq "$archive" >/dev/null ;;
    esac ;;
  repack)
    # Fast zero-Cargo, zero-Swift, zero-Gradle repack using R2 Universal SuperBases.
    # Exits 3 when an app needs custom native/Rust/Swift/Kotlin/GPU/Widgets so deploy.yml falls back cleanly.
    : "${EXACT:?Run r2-kit.sh first}" "${EXACT_R2_KIT:?Run r2-kit.sh first}"
    mkdir -p "$out"
    if [[ -f app.json && -f "$ci_dir/app-icon-gen.mjs" ]]; then
      bun --no-env-file "$ci_dir/app-icon-gen.mjs" --ensure "$PWD"
    fi
    app_id=$(jq -er '.app.id // .id' app.json)
    export EXACT_VERSION="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
    # Run app.json before_build hook (e.g., scripts/locales.mjs) if present and not already run by deploy-all.sh
    if [[ "${EXACT_SKIP_BEFORE_BUILD:-0}" != "1" ]] && jq -e '(.before_build | type == "array") and (.before_build | length > 0)' app.json >/dev/null 2>&1; then
      mapfile -t before_cmd < <(jq -r '.before_build[]' app.json)
      "${before_cmd[@]}"
    fi
    case "$platform" in
      android)
        : "${ANDROID_APK_SIGNING:?Missing the Android APK signing key}" "${ANDROID_HOME:?}" "${EXACT_BAKE_TOOL:?}"
        signing=$(mktemp -d "$RUNNER_TEMP/android-signing.XXXXXX")
        trap 'rm -rf "$signing"' EXIT
        export EXACT_KEYSTORE="$signing/key.p12" EXACT_KEY_ALIAS=android EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-development}"
        EXACT_KEYSTORE_PASSWORD=$(jq -er '.password | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING")
        echo "::add-mask::$EXACT_KEYSTORE_PASSWORD"
        export EXACT_KEYSTORE_PASSWORD EXACT_KEY_PASSWORD="$EXACT_KEYSTORE_PASSWORD"
        jq -er '.keystore | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING" | base64 --decode > "$EXACT_KEYSTORE"
        unset ANDROID_APK_SIGNING
        case "${EXACT_ANDROID_ABIS:-arm64-v8a}" in
          arm64-v8a) android_base=android-repack-base.apk ;;
          x86_64) android_base=android-x86_64-repack-base.apk ;;
          *) echo "EXACT_ANDROID_ABIS must be arm64-v8a or x86_64 for R2 repacks" >&2; exit 3 ;;
        esac
        rc=0
        bun "$ci_dir/repack-android.mjs" \
          --base "$EXACT_R2_KIT/bases/$android_base" \
          --base-manifest "$EXACT_R2_KIT/bases/base-AndroidManifest.xml" \
          --bake-bin "$EXACT_BAKE_TOOL" \
          --abis "${EXACT_ANDROID_ABIS:-arm64-v8a}" \
          --keystore "$EXACT_KEYSTORE" --ks-pass "$EXACT_KEYSTORE_PASSWORD" --ks-alias "$EXACT_KEY_ALIAS" \
          --version-code "${EXACT_BUILD_NUMBER:-1}" \
          --out "$out/app.apk" . || rc=$?
        if (( rc != 0 )); then exit "$rc"; fi
        apksigner=$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -n 1)
        "$apksigner" verify --print-certs "$out/app.apk" > "$signing/cert.txt"
        expected=$(keytool -exportcert -keystore "$EXACT_KEYSTORE" -storepass:env EXACT_KEYSTORE_PASSWORD -alias android | shasum -a 256 | cut -d ' ' -f 1)
        actual=$(awk -F 'certificate SHA-256 digest: ' '/certificate SHA-256 digest:/ {print tolower($NF)}' "$signing/cert.txt" | sort -u)
        [[ "$expected" =~ ^[0-9a-f]{64}$ && "$actual" == "$expected" ]] || {
          echo "APK signing key mismatch. Expected $expected. Found ${actual:-no certificate}." >&2; exit 1;
        }
        if [[ ( "${GITHUB_EVENT_NAME:-}" == push || "${EXACT_BUILD_AAB:-0}" == 1 ) && -f "$ci_dir/apk-to-aab.mjs" ]]; then
          bun --no-env-file "$ci_dir/apk-to-aab.mjs" \
            --apk "$out/app.apk" \
            --out "$out/app.aab" \
            --keystore "$EXACT_KEYSTORE" \
            --ks-pass-env EXACT_KEYSTORE_PASSWORD \
            --ks-alias "$EXACT_KEY_ALIAS"
        fi ;;
      ios)
        export EXACT_APPLE_SDK="$EXACT_APPLE_ROOT/ios" EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-development}"
        export EXACT_REPACK_ALLOW_PRODUCTION=1 EXACT_REPACK_FAST_RECEIPT=1 EXACT_REPACK_RECEIPT_HELPER="$ci_dir/repack-receipt.mjs"
        rc=0
        bun "$EXACT/host/apple/repack.mjs" \
          --base "$EXACT_R2_KIT/bases/ios-repack-base.ipa" \
          --archive "$out/app.ipa" . || rc=$?
        if (( rc != 0 )); then exit "$rc"; fi
        unzip -tq "$out/app.ipa" >/dev/null
        unpacked=$(mktemp -d "$RUNNER_TEMP/ios-repack-verify.XXXXXX")
        trap 'rm -rf -- "$unpacked"' EXIT
        unzip -q "$out/app.ipa" 'Payload/*' -d "$unpacked"
        python3 "$ci_dir/verify-apple-macho.py" "$unpacked"/Payload/*.app ios "$app_id" ;;
      macos)
        export EXACT_APPLE_SDK="$EXACT_APPLE_ROOT/macos" EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-development}"
        rc=0
        bun "$ci_dir/repack-macos.mjs" \
          --base "$EXACT_R2_KIT/bases/TemplateBase.app" \
          --zip "$out/app.zip" . || rc=$?
        if (( rc != 0 )); then exit "$rc"; fi
        unzip -tq "$out/app.zip" >/dev/null
        unpacked=$(mktemp -d "$RUNNER_TEMP/mac-repack-verify.XXXXXX")
        trap 'rm -rf -- "$unpacked"' EXIT
        unzip -q "$out/app.zip" -d "$unpacked"
        python3 "$ci_dir/verify-apple-macho.py" "$unpacked"/*.app macos "$app_id" ;;
      linux)
        base_bin="$EXACT_R2_KIT/bases/linux-repack-base/TemplateBase-linux"
        [[ -x "$base_bin" ]] || { echo 'repack refused: linux R2 SuperBase not yet published' >&2; exit 3; }
        export EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}"
        rc=0
        bun "$ci_dir/repack-linux.mjs" \
          --base "$base_bin" \
          --bake-bin "$EXACT_BAKE_TOOL" \
          --out "$out/app-linux-x64.tar.gz" . || rc=$?
        if (( rc != 0 )); then exit "$rc"; fi
        test -s "$out/app-linux-x64.tar.gz"
        tar -tzf "$out/app-linux-x64.tar.gz" >/dev/null ;;
      windows)
        base_dir="$EXACT_R2_KIT/bases/windows-repack-base"
        [[ -s "$base_dir/TemplateBase-windows.exe" ]] || { echo 'repack refused: windows R2 SuperBase not yet published' >&2; exit 3; }
        export EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}"
        rc=0
        bun "$ci_dir/repack-windows.mjs" \
          --base-dir "$base_dir" \
          --bake-bin "$EXACT_BAKE_TOOL" \
          --out "$out/app-windows-x64.zip" . || rc=$?
        if (( rc != 0 )); then exit "$rc"; fi
        test -s "$out/app-windows-x64.zip"
        unzip -tq "$out/app-windows-x64.zip" >/dev/null ;;
    esac ;;
  publish)
    case "$platform" in
      android) file="$out/app.apk" ;;
      ios) file="$out/app.ipa" ;;
      macos) file="$out/app.zip" ;;
      linux) file="$out/app-linux-x64.tar.gz" ;;
      windows) file="$out/app-windows-x64.zip" ;;
    esac
    [[ -s "$file" ]] || { echo "Missing $file" >&2; exit 1; }
    [[ ${EXACT_BUILD_NUMBER:-} =~ ^[1-9][0-9]{0,9}$ ]] || { echo '::error::Expected a numeric CI build number'; exit 1; }
    installer="$RUNNER_TEMP/installer-$platform.json"
    if [[ "$platform" == macos && "${GITHUB_EVENT_NAME:-}" == push && "${REPORT_ORIGIN:-}" == https://www.disposabl.dev ]]; then
      notarize=$(bun --no-env-file "$ci_dir/macos-appdrop.mjs" policy)
      if [[ "$notarize" == true ]]; then
        package_id=$(jq -er '.app.id // .id' app.json)
        jq -cn --arg packageId "$package_id" --argjson buildNumber "$EXACT_BUILD_NUMBER" \
          '{packageId: $packageId, buildNumber: $buildNumber, notarizationPending: true}' > "$installer"
        echo 'Mac archive is ready for Apple notarization. Publishing after Apple accepts it.'
        exit 0
      fi
    fi
    if [[ "$platform" == android && "${GITHUB_EVENT_NAME:-}" == push && "${REPORT_ORIGIN:-}" == https://www.disposabl.dev && -s "$out/app.aab" && -f "$ci_dir/play-deliver.mjs" ]]; then
      package_id=$(jq -er '.host.android.id // .app.id // .id' app.json)
      play_enabled=$(bun --no-env-file "$ci_dir/play-deliver.mjs" policy "$package_id" 2>/dev/null || echo false)
      if [[ "$play_enabled" == true ]]; then
        : "${GH_TOKEN:?Missing GH_TOKEN for Google Play release publish}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
        app_ver="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
        tag="exact-android-v${app_ver}-b${EXACT_BUILD_NUMBER}"
        title="Android v${app_ver} (#${EXACT_BUILD_NUMBER})"
        notes="Automated Android App Bundle v${app_ver} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
        if gh release view "$tag" -R "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
          gh release upload "$tag" "$out/app.aab" --clobber -R "$GITHUB_REPOSITORY"
          gh release edit "$tag" --title "$title" --notes "$notes" -R "$GITHUB_REPOSITORY"
        else
          gh release create "$tag" "$out/app.aab" \
            -R "$GITHUB_REPOSITORY" \
            --target "$GITHUB_SHA" \
            --title "$title" \
            --notes "$notes"
        fi
        play_url="https://play.google.com/apps/testing/${package_id}"
        artifact_url="https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/app.aab"
        jq -cn \
          --arg url "$play_url" \
          --arg artifactUrl "$artifact_url" \
          --arg packageId "$package_id" \
          --argjson buildNumber "$EXACT_BUILD_NUMBER" \
          '{url: $url, artifactUrl: $artifactUrl, packageId: $packageId, buildNumber: $buildNumber, playPending: true}' > "$installer"
        echo "Android App Bundle is ready for Google Play internal testing ($play_url). Skipping AppDrop/APK publication."
        exit 0
      fi
    fi
    if [[ "$platform" == linux || "$platform" == windows ]]; then
      : "${GH_TOKEN:?Missing GH_TOKEN for $platform GitHub release publish}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
      version="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
      asset_name=$(basename "$file")
      label=$([[ "$platform" == linux ]] && echo Linux || echo Windows)
      release_flags=()
      if [[ "${GITHUB_EVENT_NAME:-}" == pull_request && -n "${PR_NUMBER:-}" ]]; then
        tag="exact-${platform}-pr-${PR_NUMBER}"
        title="${label} PR #${PR_NUMBER} (#${EXACT_BUILD_NUMBER})"
        notes="Automated ${label} x64 PR #${PR_NUMBER} preview (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
        release_flags=(--prerelease)
      else
        tag="exact-${platform}-v${version}-b${EXACT_BUILD_NUMBER}"
        title="${label} v${version} (#${EXACT_BUILD_NUMBER})"
        notes="Automated ${label} x64 release v${version} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
        if [[ "$platform" == windows && -n "${EXACT_WINDOWS_FINGERPRINT:-}" ]]; then
          notes=$(printf '%s\n\nwindows-fingerprint:%s' "$notes" "$EXACT_WINDOWS_FINGERPRINT")
        fi
      fi
      if gh release view "$tag" -R "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
        gh release upload "$tag" "$file" --clobber -R "$GITHUB_REPOSITORY"
        gh release edit "$tag" --title "$title" --notes "$notes" ${release_flags[@]+"${release_flags[@]}"} -R "$GITHUB_REPOSITORY"
      else
        gh release create "$tag" "$file" \
          -R "$GITHUB_REPOSITORY" \
          --target "$GITHUB_SHA" \
          --title "$title" \
          --notes "$notes" \
          ${release_flags[@]+"${release_flags[@]}"}
      fi
      published="https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/${asset_name}"
      jq -cn --arg url "$published" '{url: $url}' > "$installer"
      exit 0
    fi
    private=$(mktemp -d "$RUNNER_TEMP/appdrop.XXXXXX"); trap 'rm -rf "$private"' EXIT
    export APPDROP_HOME="$private/home"; umask 077
    source "$(dirname "${BASH_SOURCE[0]}")/convex-env.sh"
    name="APPDROP_$(tr '[:lower:]' '[:upper:]' <<< "$platform")"
    drop=$(convex_env get "$name")
    url_filter='.url | select(test("^https://appdrop\\.app/d/[A-Za-z0-9]+$"))'
    key_filter='.manageKey | select(type == "string" and test("^[!-~]+$"))'
    installer="$RUNNER_TEMP/installer-$platform.json"
    appdrop_args=(--origin https://appdrop.app --json)
    unset APPDROP_MANAGE_KEY
    expected_bundle_id=""
    if [[ "$platform" == android ]]; then
      expected_bundle_id=$(jq -er '.host.android.id // .app.id // .id' app.json 2>/dev/null || true)
    elif [[ "$platform" == ios || "$platform" == macos ]]; then
      expected_bundle_id=$(jq -er '.app.id // .id' app.json 2>/dev/null || true)
    fi
    if [[ -n "$drop" ]]; then
      url=$(jq -er "$url_filter" <<< "$drop")
      key=$(jq -er "$key_filter" <<< "$drop")
      drop_meta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${url##*/}")
      version=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$drop_meta")
      live_bundle=$(jq -r '.bundleId // empty' <<< "$drop_meta")
      live_label=$(jq -r '.label // empty' <<< "$drop_meta")
      # A rerun can resume after the binary upload without creating another version.
      if (( version >= EXACT_BUILD_NUMBER )); then
        if (( version > EXACT_BUILD_NUMBER )); then
          if [[ "${GITHUB_EVENT_NAME:-}" == push && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && -n "$expected_bundle_id" && "$live_bundle" == "$expected_bundle_id" ]] && \
             newer_build=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$version" "$expected_bundle_id" "$live_bundle" "$platform" "$live_label" 2>/dev/null) && \
             [[ "$newer_build" =~ ^[1-9][0-9]*$ ]]; then
            echo "::notice::AppDrop for $platform ($expected_bundle_id) already has newer verified main build #${newer_build} (superseded build #${EXACT_BUILD_NUMBER}); skipping stale publish."
            jq -cn --arg url "$url" --argjson live "$version" '{url: $url, superseded: true, liveVersion: $live}' > "$installer"
            exit 0
          fi
          echo '::error::AppDrop already has a newer build'; exit 1
        fi
        published="$url"
        appdrop_skipped=1
      fi
      if [[ "${appdrop_skipped:-0}" != "1" ]]; then
        if [[ "${GITHUB_ACTIONS:-}" == true ]]; then printf '::add-mask::%s\n' "${key//%/%25}"; fi
        export APPDROP_MANAGE_KEY="$key"
        appdrop_args+=(--update "$url")
      fi
    fi
    if [[ "${appdrop_skipped:-0}" != "1" ]]; then
      # AppDrop returns management credentials in JSON, including on updates.
      appdrop_cmd=(bunx --bun appdrop@0.12.0)
      if [[ -n "${EXACT_APPDROP_BIN:-}" && -x "${EXACT_APPDROP_BIN}" ]]; then
        appdrop_cmd=("${EXACT_APPDROP_BIN}")
      fi
      appdrop_ok=0
      for attempt in 1 2; do
        if env -u GH_TOKEN -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL "${appdrop_cmd[@]}" "$file" "${appdrop_args[@]}" > "$private/result.json" 2> "$private/log"; then
          appdrop_ok=1
          break
        fi
        # Attempt 1 can commit the new build on AppDrop before returning an error; avoid a 409 on retry.
        if [[ -n "$drop" ]]; then
          retry_meta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${url##*/}" 2>/dev/null || true)
          retry_version=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$retry_meta" 2>/dev/null || true)
          retry_bundle=$(jq -r '.bundleId // empty' <<< "$retry_meta" 2>/dev/null || true)
          retry_label=$(jq -r '.label // empty' <<< "$retry_meta" 2>/dev/null || true)
          if [[ "$retry_version" == "$EXACT_BUILD_NUMBER" ]]; then
            published="$url"
            appdrop_ok=1
            appdrop_skipped=1
            break
          elif [[ -n "$retry_version" ]] && (( retry_version > EXACT_BUILD_NUMBER )) && \
               [[ "${GITHUB_EVENT_NAME:-}" == push && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && -n "$expected_bundle_id" && "$retry_bundle" == "$expected_bundle_id" ]] && \
               newer_build=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$retry_version" "$expected_bundle_id" "$retry_bundle" "$platform" "$retry_label" 2>/dev/null) && \
               [[ "$newer_build" =~ ^[1-9][0-9]*$ ]]; then
            echo "::notice::AppDrop for $platform ($expected_bundle_id) was updated to newer verified main build #${newer_build} during upload (superseded build #${EXACT_BUILD_NUMBER}); skipping stale publish."
            jq -cn --arg url "$url" --argjson live "$retry_version" '{url: $url, superseded: true, liveVersion: $live}' > "$installer"
            exit 0
          fi
        fi
        (( attempt == 1 )) && sleep 3
      done
      if (( appdrop_ok == 0 )); then
        if [[ -s "$private/log" ]]; then
          if [[ -n "${APPDROP_MANAGE_KEY:-}" ]]; then
            APPDROP_MANAGE_KEY="$APPDROP_MANAGE_KEY" python3 -c 'import os,sys; k=os.environ["APPDROP_MANAGE_KEY"]; sys.stderr.write(sys.stdin.read().replace(k,"***"))' < "$private/log"
          else
            cat "$private/log" >&2
          fi
        fi
        echo '::error::AppDrop upload failed'; exit 1
      fi
      if [[ "${appdrop_skipped:-0}" != "1" ]]; then
        published=$(jq -er "$url_filter" "$private/result.json")
        if [[ -z "$drop" ]]; then
          jq -ce "{url: ($url_filter), manageKey: ($key_filter)}" "$private/result.json" | convex_env set "$name"
        elif [[ "$published" != "$url" ]]; then
          echo '::error::AppDrop returned an unexpected install link'; exit 1
        fi
      fi
    fi
    artifact_url=""
    package_id=""
    if [[ "$platform" == android ]]; then
      package_id=$(jq -er '.host.android.id // .app.id // .id' app.json 2>/dev/null || true)
    elif [[ "$platform" == ios || "$platform" == macos ]]; then
      package_id=$(jq -er '.app.id // .id' app.json 2>/dev/null || true)
    fi
    if [[ ( "$platform" == android || "$platform" == ios ) && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && -n "${GITHUB_SHA:-}" ]]; then
      app_ver="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
      asset_name=$(basename "$file")
      label=$([[ "$platform" == android ]] && echo Android || echo iOS)
      release_flags=()
        if [[ "${GITHUB_EVENT_NAME:-}" == pull_request && -n "${PR_NUMBER:-}" ]]; then
          tag="exact-${platform}-pr-${PR_NUMBER}"
          title="${label} PR #${PR_NUMBER} (#${EXACT_BUILD_NUMBER})"
          notes="Automated ${label} PR #${PR_NUMBER} preview (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
          release_flags=(--prerelease)
        else
          tag="exact-${platform}-v${app_ver}-b${EXACT_BUILD_NUMBER}"
          title="${label} v${app_ver} (#${EXACT_BUILD_NUMBER})"
          notes="Automated ${label} release v${app_ver} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
        fi
        release_files=("$file")
        if [[ "$platform" == android && "${GITHUB_EVENT_NAME:-}" != pull_request && -s "$out/app.aab" ]]; then
          release_files+=("$out/app.aab")
        fi
        if gh release view "$tag" -R "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
          gh release upload "$tag" "${release_files[@]}" --clobber -R "$GITHUB_REPOSITORY"
          gh release edit "$tag" --title "$title" --notes "$notes" ${release_flags[@]+"${release_flags[@]}"} -R "$GITHUB_REPOSITORY"
        else
          gh release create "$tag" "${release_files[@]}" \
            -R "$GITHUB_REPOSITORY" \
            --target "$GITHUB_SHA" \
            --title "$title" \
            --notes "$notes" \
            ${release_flags[@]+"${release_flags[@]}"}
        fi
      artifact_url="https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/${asset_name}"
    fi
    sparkle_json='{}'
    if [[ "$platform" == macos && -f macos/modules/Updates.swift && -n "${GITHUB_REPOSITORY:-}" ]]; then
      drop_id="${published##*/}"
      drop_meta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${drop_id}" 2>/dev/null || true)
      drop_rev=$(jq -r '.revision | select(type == "number" and . >= 1)' <<< "$drop_meta" 2>/dev/null || true)
      drop_ver=$(jq -r '.shortVersion // empty' <<< "$drop_meta" 2>/dev/null || true)
      app_ver="${drop_ver:-${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}}"
      if [[ -n "$drop_rev" ]]; then
        rm -f "$private/sparkle.json"
        bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/sparkle.mjs" sign-archive "$file" "$package_id" --out "$private/sparkle.json" || true
        if [[ -s "$private/sparkle.json" ]] && jq -e '.edSignature and .length' "$private/sparkle.json" >/dev/null 2>&1; then
          sparkle_json=$(jq -cn \
            --arg downloadUrl "https://appdrop.app/api/drops/${drop_id}/file?revision=${drop_rev}" \
            --arg version "$app_ver" \
            --slurpfile sig "$private/sparkle.json" \
            '{downloadUrl: $downloadUrl, version: $version, length: $sig[0].length, edSignature: $sig[0].edSignature, pubDate: $sig[0].pubDate}')
        fi
      fi
    fi
    jq -cn \
      --arg url "$published" \
      --arg artifactUrl "$artifact_url" \
      --arg packageId "$package_id" \
      --argjson buildNumber "$EXACT_BUILD_NUMBER" \
      --argjson sparkle "$sparkle_json" \
      '{url: $url, buildNumber: $buildNumber}
       + (if $artifactUrl != "" then {artifactUrl: $artifactUrl} else {} end)
       + (if $packageId != "" then {packageId: $packageId} else {} end)
       + $sparkle' > "$installer" ;;
  *) exit 2 ;;
esac
