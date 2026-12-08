#!/usr/bin/env bash
# Run in the app directory after setup.sh supplies EXACT.
set -euo pipefail
phase=${1:?expected prepare, build, repack, or publish} platform=${2:?expected android, ios, macos, linux, or windows}
: "${RUNNER_TEMP:?}"; [[ "$platform" =~ ^(android|ios|macos|linux|windows)$ ]] || exit 2
out="$RUNNER_TEMP/$platform-artifacts" ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

setup_android_signing() {
  : "${ANDROID_APK_SIGNING:?Missing the Android APK signing key}" "${ANDROID_HOME:?}"
  signing=$(mktemp -d "$RUNNER_TEMP/android-signing.XXXXXX"); trap 'rm -rf "$signing"' EXIT
  export EXACT_KEYSTORE="$signing/key.p12" EXACT_KEY_ALIAS=android EXACT_UPDATE_TRUST="$1"
  EXACT_KEYSTORE_PASSWORD=$(jq -er '.password | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING")
  echo "::add-mask::$EXACT_KEYSTORE_PASSWORD"; export EXACT_KEYSTORE_PASSWORD EXACT_KEY_PASSWORD="$EXACT_KEYSTORE_PASSWORD"
  jq -er '.keystore | select(type == "string" and length > 0)' <<< "$ANDROID_APK_SIGNING" | base64 --decode > "$EXACT_KEYSTORE"
  unset ANDROID_APK_SIGNING
}
verify_android_apk_and_aab() {
  local expected actual
  "$1" verify --print-certs "$out/app.apk" > "$signing/cert.txt"
  expected=$(keytool -exportcert -keystore "$EXACT_KEYSTORE" -storepass:env EXACT_KEYSTORE_PASSWORD -alias android | shasum -a 256 | cut -d ' ' -f 1)
  actual=$(awk -F 'certificate SHA-256 digest: ' '/certificate SHA-256 digest:/ {print tolower($NF)}' "$signing/cert.txt" | sort -u)
  [[ "$expected" =~ ^[0-9a-f]{64}$ && "$actual" == "$expected" ]] || { echo "APK signing key mismatch. Expected $expected. Found ${actual:-no certificate}." >&2; exit 1; }
  if [[ ( "${GITHUB_EVENT_NAME:-}" == push || "${EXACT_BUILD_AAB:-0}" == 1 ) && -f "$ci_dir/apk-to-aab.mjs" ]]; then
    bun --no-env-file "$ci_dir/apk-to-aab.mjs" --apk "$out/app.apk" --out "$out/app.aab" --keystore "$EXACT_KEYSTORE" --ks-pass-env EXACT_KEYSTORE_PASSWORD --ks-alias "$EXACT_KEY_ALIAS"
  fi
}
upsert_gh_release() {
  local tag=$1 title=$2 notes=$3 pre=$4 flags=(); shift 4; [[ "$pre" != 1 ]] || flags=(--prerelease)
  if gh release view "$tag" -R "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
    gh release upload "$tag" "$@" --clobber -R "$GITHUB_REPOSITORY"
    gh release edit "$tag" --title "$title" --notes "$notes" ${flags[@]+"${flags[@]}"} -R "$GITHUB_REPOSITORY"
  else gh release create "$tag" "$@" -R "$GITHUB_REPOSITORY" --target "$GITHUB_SHA" --title "$title" --notes "$notes" ${flags[@]+"${flags[@]}"}; fi
}
gh_release_meta() {
  local label=$1 ver=$2 arch=${3:+ $3}; pre=0
  if [[ "${GITHUB_EVENT_NAME:-}" == pull_request && -n "${PR_NUMBER:-}" ]]; then
    tag="exact-${platform}-pr-${PR_NUMBER}" title="${label} PR #${PR_NUMBER} (#${EXACT_BUILD_NUMBER})"
    notes="Automated ${label}${arch} PR #${PR_NUMBER} preview (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}." pre=1
  else
    tag="exact-${platform}-v${ver}-b${EXACT_BUILD_NUMBER}" title="${label} v${ver} (#${EXACT_BUILD_NUMBER})"
    notes="Automated ${label}${arch} release v${ver} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}."
  fi
}
check_superseded_drop() {
  local live_ver=$1 live_bundle=$2 live_label=$3 msg=$4 newer
  if [[ "${GITHUB_EVENT_NAME:-}" == push && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && -n "$package_id" && "$live_bundle" == "$package_id" ]] && \
     newer=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$live_ver" "$package_id" "$live_bundle" "$platform" "$live_label" 2>/dev/null) && [[ "$newer" =~ ^[1-9][0-9]*$ ]]; then
    printf '::notice::%s\n' "${msg//\{NEWER\}/$newer}"
    jq -cn --arg url "$url" --argjson live "$live_ver" '{url:$url,superseded:true,liveVersion:$live}' > "$installer"; exit 0
  fi
}

restore=""
if [[ "$phase" == prepare && ${3:-} == restore ]]; then
  bash "$(dirname "$0")/setup.sh" "$platform" restore & restore=$!; unset GH_TOKEN; trap 'wait "$restore" || true' EXIT
fi
if [[ ( "$platform" == ios || "$platform" == macos ) && "$phase" != publish && "$phase" != repack ]]; then
  source "$ci_dir/apple-linux.sh"
  if [[ "$(uname -s)" == Linux ]]; then
    apple_linux "$phase" "$platform" "$ci_dir"
    apple_root=${EXACT_APPLE_ROOT:-$RUNNER_TEMP/exact-apple}
    export EXACT_APPLE_SDK="$apple_root/$platform" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin PATH="$apple_root/bin:$apple_root/swift/usr/bin:/usr/lib/llvm-23/bin:$PATH"
    if [[ "$phase" == build && -f "$CARGO_TARGET_DIR/GeneratedBatch.swift" && -f "$EXACT/kernel/build/apple-batch.mjs" ]]; then
      bun "$EXACT/kernel/build/apple-batch.mjs"; gen="$EXACT/host/apple/Sources/ExactCore/GeneratedBatch.swift"
      cmp -s "$gen" "$CARGO_TARGET_DIR/GeneratedBatch.swift" && touch -r "$CARGO_TARGET_DIR/GeneratedBatch.swift" "$gen" || true
    fi
  fi
fi

case "$phase" in
  prepare)
    : "${EXACT:?}"
    case "$platform" in
      android) : "${ANDROID_HOME:?}"; sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"; yes | "$sdk" --licenses >/dev/null || true; "$sdk" 'platforms;android-37.2' 'build-tools;37.0.0' 'ndk;27.1.12297006'; bash "$(dirname "$0")/android-tools.sh" install >/dev/null; target=aarch64-linux-android ;;
      ios) target=aarch64-apple-ios ;; macos) target=aarch64-apple-darwin ;; windows) target=x86_64-pc-windows-msvc ;;
      linux) sudo apt-get -qq update && sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends pkg-config clang libudev-dev libinput-dev libdrm-dev libgbm-dev libxkbcommon-dev libfontconfig1-dev libfreetype-dev libwayland-dev >/dev/null; target=x86_64-unknown-linux-gnu ;;
    esac
    [[ -z "$restore" ]] || { wait "$restore"; trap - EXIT; }
    is_game=false; [[ -f app.json ]] && jq -e '.game != null' app.json >/dev/null 2>&1 && is_game=true
    if [[ "$is_game" == true ]]; then
      export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
      if [[ "${3:-}" == restore && "${EXACT_GAME_CACHE_READY:-0}" != 1 && -x "$ci_dir/game-cache.sh" ]]; then bash "$ci_dir/game-cache.sh" restore "$platform"; export EXACT_GAME_CACHE_READY=1; fi
      [[ -z "${GITHUB_ENV:-}" ]] || printf 'CARGO_BUILD_BUILD_DIR=%s\nEXACT_GAME_APP=1\n' "$CARGO_BUILD_BUILD_DIR" >> "$GITHUB_ENV"
    fi
    [[ "$platform" != windows ]] || { source "$ci_dir/windows-linux.sh"; windows_linux prepare; }
    cargo_check="$EXACT/scripts/cargo-check.mjs" android_profile="$CARGO_TARGET_DIR/.android-release-per-crate-v1" profile=""
    if [[ "$platform" == android && ( ${EXACT_ANDROID_CACHE_SEED:-} == 1 || -f "$android_profile" ) ]]; then profile=android
    elif [[ $(git hash-object "$cargo_check") == d7768e7b031d561b831ea64c08905887088d2f06 ]]; then profile=legacy; fi
    if [[ -n "$profile" ]]; then
      python3 -c 'from pathlib import Path; import sys; p,m=Path(sys.argv[1]),sys.argv[2]; s=p.read_text(); o,n=("export function wholeProgram(kind, profile) {\n","export function wholeProgram(kind, profile) {\n  if (kind === \x27android\x27 && profile === \x27release\x27) return [\x27--config\x27,\x27profile.release.lto=\"off\"\x27,\x27--config\x27,\x27profile.release.codegen-units=16\x27];\n") if m=="android" else ("profile === \x27release\x27 ? [\x27--config\x27,\x27profile.release.lto=\"fat\"\x27]","[\x27release\x27,\x27balanced\x27].includes(profile) ? [\x27--config\x27,`profile.${profile}.lto=\"off\"`,\x27--config\x27,`profile.${profile}.codegen-units=16`]"); n in s or (s.count(o)==1 and p.write_text(s.replace(o,n)) or sys.exit("Exact\x27s Cargo profile hook has changed"))' "$cargo_check" "$profile"
      [[ "$profile" != android ]] || { touch "$android_profile"; echo 'Android Rust release profile: LTO off, 16 codegen units'; }
    fi
    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT+"/rust-toolchain.toml").text()).toolchain.channel)')
    rust_targets=("$target"); [[ "$platform" != android ]] || rust_targets+=(x86_64-linux-android)
    if ! rustc +"$pin" --version >/dev/null 2>&1 || ! cargo +"$pin" --version >/dev/null 2>&1; then
      rustup toolchain uninstall "$pin" >/dev/null 2>&1 || true
      targs=(); for t in "${rust_targets[@]}"; do targs+=(--target "$t"); done
      rustup toolchain install "$pin" --profile minimal --component rustc --component cargo "${targs[@]}"
    else rustup target add --toolchain "$pin" "${rust_targets[@]}"; fi
    rustc +"$pin" --version >/dev/null && cargo +"$pin" --version >/dev/null
    hargs=(--target "$(rustc +"$pin" -vV | awk '/^host:/ {print $2}')"); for t in "${rust_targets[@]}"; do hargs+=(--target "$t"); done
    cargo +"$pin" run --locked --manifest-path "$EXACT/vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml" -- "${hargs[@]}"
    if [[ -f "$EXACT/Cargo.toml" ]] && ! cargo +"$pin" metadata --locked --offline --format-version 1 --manifest-path "$EXACT/Cargo.toml" >/dev/null 2>&1; then cargo +"$pin" fetch --locked --manifest-path "$EXACT/Cargo.toml"; fi
    if [[ "$is_game" == true ]]; then
      rustup component add --toolchain "$pin" rustfmt clippy && rustup target add --toolchain "$pin" wasm32-unknown-unknown
      if [[ -f Cargo.lock ]]; then
        bun --no-env-file "$EXACT/game/app/shells.mjs" "$PWD"
        cargo +"$pin" fetch --locked --offline --manifest-path .shells/Cargo.toml >/dev/null 2>&1 || cargo +"$pin" fetch --locked --manifest-path .shells/Cargo.toml
      else bun --no-env-file -e 'const {sdkFetch}=await import(process.env.EXACT+"/game/app/shells.mjs"); if(!sdkFetch({offline:true}).ok){const r=sdkFetch(); if(!r.ok){console.error(r.message);process.exit(1)}}'; fi
    fi ;;

  build)
    mkdir -p "$out"
    [[ ! -f app.json || ! -f "$ci_dir/app-icon-gen.mjs" ]] || bun --no-env-file "$ci_dir/app-icon-gen.mjs" --ensure "$PWD"
    case "$platform" in
      android)
        setup_android_signing production
        for attempt in 1 2; do
          if { bun exact.mjs android --release --no-install --json > "$out/build.json"; } 2>&1 | tee "$signing/build.log" >&2; then break; fi
          [[ "$attempt" == 1 ]] && grep -Fq 'Received status code 429 from server' "$signing/build.log" || exit 1
          echo 'Gradle dependency download was rate-limited. Retrying on this runner in 15 seconds.' >&2; sleep 15
        done
        cp "$(jq -er '.path' "$out/build.json")" "$out/app.apk"
        verify_android_apk_and_aab "$(bash "$(dirname "$0")/android-tools.sh" path)" ;;
      ios)
        bun exact.mjs ios --device --release --unsigned --archive "$out/app.ipa" --json > "$out/build.json"
        unzip -tq "$out/app.ipa" >/dev/null
        unpacked=$(mktemp -d "$RUNNER_TEMP/ios-archive.XXXXXX"); trap 'rm -rf -- "$unpacked"' EXIT
        unzip -q "$out/app.ipa" 'Payload/*' -d "$unpacked"
        bundles=("$unpacked"/Payload/*.app); [[ ${#bundles[@]} == 1 && -d "${bundles[0]}" ]]
        apple_verify_bundle "${bundles[0]}" ios "$out" ;;
      macos)
        [[ ! -f macos/modules/Updates.swift || -d macos/modules/Sparkle.xcframework ]] || bun --no-env-file "$ci_dir/sparkle.mjs" ensure-xcframework macos/modules >/dev/null
        if [[ -f macos/modules/DesktopIosInstaller.swift && ! -d macos/modules/DesktopSigningEngine.xcframework && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
          gh release download desktop-signing-engine-v1 -p DesktopSigningEngine.xcframework.tar.gz -D "$RUNNER_TEMP" -R "$GITHUB_REPOSITORY" --clobber
          tar -xzf "$RUNNER_TEMP/DesktopSigningEngine.xcframework.tar.gz" -C macos/modules && rm -f "$RUNNER_TEMP/DesktopSigningEngine.xcframework.tar.gz"
        fi
        EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$out/build.json"
        bundle=$(jq -er '.path | select(endswith(".app"))' "$out/build.json")
        apple_verify_bundle "$bundle" macos "$out"
        rm -f -- "$out/app.zip" && (cd "$(dirname "$bundle")" && zip -q -r -y "$out/app.zip" "$(basename "$bundle")") && unzip -tq "$out/app.zip" >/dev/null ;;
      linux)
        EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}" bun --no-env-file "$ci_dir/build-linux-release.mjs" --out "$out" --json > "$out/build.json"
        archive=$(jq -er '.path | select(endswith(".tar.gz"))' "$out/build.json"); test -s "$archive" && tar -tzf "$archive" >/dev/null ;;
      windows)
        source "$ci_dir/windows-linux.sh"; windows_linux env
        EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}" bun --no-env-file "$ci_dir/build-windows-release.mjs" --out "$out" --json > "$out/build.json"
        archive=$(jq -er '.path | select(endswith(".zip"))' "$out/build.json"); test -s "$archive" && unzip -tq "$archive" >/dev/null ;;
    esac ;;

  repack)
    : "${EXACT:?Run r2-kit.sh first}" "${EXACT_R2_KIT:?Run r2-kit.sh first}"; mkdir -p "$out"
    [[ ! -f app.json || ! -f "$ci_dir/app-icon-gen.mjs" ]] || bun --no-env-file "$ci_dir/app-icon-gen.mjs" --ensure "$PWD"
    app_id=$(jq -er '.app.id // .id' app.json); export EXACT_VERSION="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
    if [[ "${EXACT_SKIP_BEFORE_BUILD:-0}" != 1 ]] && jq -e '(.before_build | type == "array") and (.before_build | length > 0)' app.json >/dev/null 2>&1; then
      mapfile -t before_cmd < <(jq -r '.before_build[]' app.json); "${before_cmd[@]}"
    fi
    case "$platform" in
      android)
        : "${EXACT_BAKE_TOOL:?}"; setup_android_signing "${EXACT_UPDATE_TRUST:-development}"
        case "${EXACT_ANDROID_ABIS:-arm64-v8a}" in arm64-v8a) abase=android-repack-base.apk ;; x86_64) abase=android-x86_64-repack-base.apk ;; *) echo "EXACT_ANDROID_ABIS must be arm64-v8a or x86_64 for R2 repacks" >&2; exit 3 ;; esac
        bun "$ci_dir/repack-android.mjs" --base "$EXACT_R2_KIT/bases/$abase" --base-manifest "$EXACT_R2_KIT/bases/base-AndroidManifest.xml" --bake-bin "$EXACT_BAKE_TOOL" --abis "${EXACT_ANDROID_ABIS:-arm64-v8a}" --keystore "$EXACT_KEYSTORE" --ks-pass "$EXACT_KEYSTORE_PASSWORD" --ks-alias "$EXACT_KEY_ALIAS" --version-code "${EXACT_BUILD_NUMBER:-1}" --out "$out/app.apk" .
        verify_android_apk_and_aab "$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -n 1)" ;;
      ios|macos)
        export EXACT_APPLE_SDK="$EXACT_APPLE_ROOT/$platform" EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-development}"
        unpacked=$(mktemp -d "$RUNNER_TEMP/$platform-repack-verify.XXXXXX"); trap 'rm -rf -- "$unpacked"' EXIT
        if [[ "$platform" == ios ]]; then
          export EXACT_REPACK_ALLOW_PRODUCTION=1 EXACT_REPACK_FAST_RECEIPT=1 EXACT_REPACK_RECEIPT_HELPER="$ci_dir/repack-receipt.mjs"
          bun "$EXACT/host/apple/repack.mjs" --base "$EXACT_R2_KIT/bases/ios-repack-base.ipa" --archive "$out/app.ipa" .
          unzip -tq "$out/app.ipa" >/dev/null && unzip -q "$out/app.ipa" 'Payload/*' -d "$unpacked"
          python3 "$ci_dir/verify-apple-macho.py" "$unpacked"/Payload/*.app ios "$app_id"
        else
          bun "$ci_dir/repack-macos.mjs" --base "$EXACT_R2_KIT/bases/TemplateBase.app" --zip "$out/app.zip" .
          unzip -tq "$out/app.zip" >/dev/null && unzip -q "$out/app.zip" -d "$unpacked"
          python3 "$ci_dir/verify-apple-macho.py" "$unpacked"/*.app macos "$app_id"
        fi ;;
      linux|windows)
        export EXACT_UPDATE_TRUST="${EXACT_UPDATE_TRUST:-production}"
        if [[ "$platform" == linux ]]; then
          base_bin="$EXACT_R2_KIT/bases/linux-repack-base/TemplateBase-linux"; [[ -x "$base_bin" ]] || { echo 'repack refused: linux R2 SuperBase not yet published' >&2; exit 3; }
          bun "$ci_dir/repack-linux.mjs" --base "$base_bin" --bake-bin "$EXACT_BAKE_TOOL" --out "$out/app-linux-x64.tar.gz" .
          test -s "$out/app-linux-x64.tar.gz" && tar -tzf "$out/app-linux-x64.tar.gz" >/dev/null
        else
          base_dir="$EXACT_R2_KIT/bases/windows-repack-base"; [[ -s "$base_dir/TemplateBase-windows.exe" ]] || { echo 'repack refused: windows R2 SuperBase not yet published' >&2; exit 3; }
          bun "$ci_dir/repack-windows.mjs" --base-dir "$base_dir" --bake-bin "$EXACT_BAKE_TOOL" --out "$out/app-windows-x64.zip" .
          test -s "$out/app-windows-x64.zip" && unzip -tq "$out/app-windows-x64.zip" >/dev/null
        fi ;;
    esac ;;

  publish)
    case "$platform" in android) file="$out/app.apk" ;; ios) file="$out/app.ipa" ;; macos) file="$out/app.zip" ;; linux) file="$out/app-linux-x64.tar.gz" ;; windows) file="$out/app-windows-x64.zip" ;; esac
    [[ -s "$file" ]] || { echo "Missing $file" >&2; exit 1; }
    [[ ${EXACT_BUILD_NUMBER:-} =~ ^[1-9][0-9]{0,9}$ ]] || { echo '::error::Expected a numeric CI build number'; exit 1; }
    installer="$RUNNER_TEMP/installer-$platform.json" package_id="" app_ver="${EXACT_VERSION:-$(jq -er '.version // "0.1.0"' app.json)}"
    if [[ "$platform" == android ]]; then package_id=$(jq -er '.host.android.id // .app.id // .id' app.json 2>/dev/null || true)
    elif [[ "$platform" == ios || "$platform" == macos ]]; then package_id=$(jq -er '.app.id // .id' app.json 2>/dev/null || true); fi
    if [[ "$platform" == macos && "${GITHUB_EVENT_NAME:-}" == push && "${REPORT_ORIGIN:-}" == https://www.disposabl.dev && "$(bun --no-env-file "$ci_dir/macos-appdrop.mjs" policy)" == true ]]; then
      jq -cn --arg packageId "$package_id" --argjson buildNumber "$EXACT_BUILD_NUMBER" '{packageId:$packageId,buildNumber:$buildNumber,notarizationPending:true}' > "$installer"
      echo 'Mac archive is ready for Apple notarization. Publishing after Apple accepts it.'; exit 0
    fi
    if [[ "$platform" == android && "${GITHUB_EVENT_NAME:-}" == push && "${REPORT_ORIGIN:-}" == https://www.disposabl.dev && -s "$out/app.aab" && -f "$ci_dir/play-deliver.mjs" && "$(bun --no-env-file "$ci_dir/play-deliver.mjs" policy "$package_id" 2>/dev/null || echo false)" == true ]]; then
      : "${GH_TOKEN:?Missing GH_TOKEN for Google Play release publish}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
      tag="exact-android-v${app_ver}-b${EXACT_BUILD_NUMBER}" play_url="https://play.google.com/apps/testing/${package_id}"
      upsert_gh_release "$tag" "Android v${app_ver} (#${EXACT_BUILD_NUMBER})" "Automated Android App Bundle v${app_ver} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}." 0 "$out/app.aab"
      jq -cn --arg url "$play_url" --arg artifactUrl "https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/app.aab" --arg packageId "$package_id" --argjson buildNumber "$EXACT_BUILD_NUMBER" '{url:$url,artifactUrl:$artifactUrl,packageId:$packageId,buildNumber:$buildNumber,playPending:true}' > "$installer"
      echo "Android App Bundle is ready for Google Play internal testing ($play_url). Skipping AppDrop/APK publication."; exit 0
    fi
    if [[ "$platform" == linux || "$platform" == windows ]]; then
      : "${GH_TOKEN:?Missing GH_TOKEN for $platform GitHub release publish}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
      gh_release_meta "$([[ "$platform" == linux ]] && echo Linux || echo Windows)" "$app_ver" x64
      [[ "$platform" == windows && "$pre" == 0 && -n "${EXACT_WINDOWS_FINGERPRINT:-}" ]] && notes=$(printf '%s\n\nwindows-fingerprint:%s' "$notes" "$EXACT_WINDOWS_FINGERPRINT")
      upsert_gh_release "$tag" "$title" "$notes" "$pre" "$file"
      jq -cn --arg url "https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/$(basename "$file")" --argjson buildNumber "$EXACT_BUILD_NUMBER" '{url:$url,buildNumber:$buildNumber}' > "$installer"; exit 0
    fi
    private=$(mktemp -d "$RUNNER_TEMP/appdrop.XXXXXX"); trap 'rm -rf "$private"' EXIT
    export APPDROP_HOME="$private/home"; umask 077; source "$(dirname "${BASH_SOURCE[0]}")/convex-env.sh"
    name="APPDROP_$(tr '[:lower:]' '[:upper:]' <<< "$platform")" drop=$(convex_env get "$name")
    url_filter='.url | select(test("^https://appdrop\\.app/d/[A-Za-z0-9]+$"))' key_filter='.manageKey | select(type == "string" and test("^[!-~]+$"))'
    appdrop_args=(--origin https://appdrop.app --json); unset APPDROP_MANAGE_KEY; appdrop_skipped=0
    if [[ -n "$drop" ]]; then
      url=$(jq -er "$url_filter" <<< "$drop") key=$(jq -er "$key_filter" <<< "$drop")
      drop_meta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${url##*/}")
      version=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$drop_meta")
      if (( version >= EXACT_BUILD_NUMBER )); then
        if (( version > EXACT_BUILD_NUMBER )); then
          check_superseded_drop "$version" "$(jq -r '.bundleId // empty' <<< "$drop_meta")" "$(jq -r '.label // empty' <<< "$drop_meta")" \
            "AppDrop for $platform ($package_id) already has newer verified main build #{NEWER} (superseded build #${EXACT_BUILD_NUMBER}); skipping stale publish."
          echo '::error::AppDrop already has a newer build'; exit 1
        fi
        published="$url" appdrop_skipped=1
      else [[ "${GITHUB_ACTIONS:-}" != true ]] || printf '::add-mask::%s\n' "${key//%/%25}"; export APPDROP_MANAGE_KEY="$key"; appdrop_args+=(--update "$url"); fi
    fi
    if (( appdrop_skipped == 0 )); then
      appdrop_cmd=(bunx --bun appdrop@0.12.0); [[ -n "${EXACT_APPDROP_BIN:-}" && -x "${EXACT_APPDROP_BIN}" ]] && appdrop_cmd=("${EXACT_APPDROP_BIN}")
      appdrop_ok=0
      for attempt in 1 2; do
        if env -u GH_TOKEN -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL "${appdrop_cmd[@]}" "$file" "${appdrop_args[@]}" > "$private/result.json" 2> "$private/log"; then appdrop_ok=1; break; fi
        if [[ -n "$drop" ]]; then
          rmeta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${url##*/}" 2>/dev/null || true)
          rver=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$rmeta" 2>/dev/null || true)
          if [[ "$rver" == "$EXACT_BUILD_NUMBER" ]]; then published="$url" appdrop_ok=1 appdrop_skipped=1; break
          elif [[ -n "$rver" ]] && (( rver > EXACT_BUILD_NUMBER )); then
            check_superseded_drop "$rver" "$(jq -r '.bundleId // empty' <<< "$rmeta" 2>/dev/null || true)" "$(jq -r '.label // empty' <<< "$rmeta" 2>/dev/null || true)" \
              "AppDrop for $platform ($package_id) was updated to newer verified main build #{NEWER} during upload (superseded build #${EXACT_BUILD_NUMBER}); skipping stale publish."
          fi
        fi
        (( attempt != 1 )) || sleep 3
      done
      if (( appdrop_ok == 0 )); then
        if [[ -s "$private/log" ]]; then
          if [[ -n "${APPDROP_MANAGE_KEY:-}" ]]; then APPDROP_MANAGE_KEY="$APPDROP_MANAGE_KEY" python3 -c 'import os,sys; sys.stderr.write(sys.stdin.read().replace(os.environ["APPDROP_MANAGE_KEY"],"***"))' < "$private/log"
          else cat "$private/log" >&2; fi
        fi
        echo '::error::AppDrop upload failed'; exit 1
      fi
      if (( appdrop_skipped == 0 )); then
        published=$(jq -er "$url_filter" "$private/result.json")
        if [[ -z "$drop" ]]; then jq -ce "{url:($url_filter),manageKey:($key_filter)}" "$private/result.json" | convex_env set "$name"
        elif [[ "$published" != "$url" ]]; then echo '::error::AppDrop returned an unexpected install link'; exit 1; fi
      fi
    fi
    artifact_url=""
    if [[ ( "$platform" == android || "$platform" == ios ) && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && -n "${GITHUB_SHA:-}" ]]; then
      gh_release_meta "$([[ "$platform" == android ]] && echo Android || echo iOS)" "$app_ver"
      rfiles=("$file"); [[ "$platform" == android && "$pre" == 0 && -s "$out/app.aab" ]] && rfiles+=("$out/app.aab")
      upsert_gh_release "$tag" "$title" "$notes" "$pre" "${rfiles[@]}"
      artifact_url="https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/$(basename "$file")"
    fi
    sparkle_json='{}'
    if [[ "$platform" == macos && -f macos/modules/Updates.swift && -n "${GITHUB_REPOSITORY:-}" ]]; then
      drop_id="${published##*/}" drop_meta=$(curl -fsS --max-time 15 "https://appdrop.app/api/drops/${drop_id}" 2>/dev/null || true)
      drop_rev=$(jq -r '.revision | select(type == "number" and . >= 1)' <<< "$drop_meta" 2>/dev/null || true)
      drop_ver=$(jq -r '.shortVersion // empty' <<< "$drop_meta" 2>/dev/null || true)
      if [[ -n "$drop_rev" ]]; then
        rm -f "$private/sparkle.json"
        bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/sparkle.mjs" sign-archive "$file" "$package_id" --out "$private/sparkle.json" || true
        if [[ -s "$private/sparkle.json" ]] && jq -e '.edSignature and .length' "$private/sparkle.json" >/dev/null 2>&1; then
          sparkle_json=$(jq -cn --arg d "https://appdrop.app/api/drops/${drop_id}/file?revision=${drop_rev}" --arg v "${drop_ver:-$app_ver}" --slurpfile s "$private/sparkle.json" '{downloadUrl:$d,version:$v,length:$s[0].length,edSignature:$s[0].edSignature,pubDate:$s[0].pubDate}')
        fi
      fi
    fi
    jq -cn --arg url "$published" --arg artifactUrl "$artifact_url" --arg packageId "$package_id" --argjson buildNumber "$EXACT_BUILD_NUMBER" --argjson sparkle "$sparkle_json" \
      '{url:$url,buildNumber:$buildNumber}+(if $artifactUrl!="" then {artifactUrl:$artifactUrl} else {} end)+(if $packageId!="" then {packageId:$packageId} else {} end)+$sparkle' > "$installer" ;;
  *) exit 2 ;;
esac
