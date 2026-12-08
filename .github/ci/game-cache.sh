#!/usr/bin/env bash
# Builds, publishes, and restores pre-warmed Exact game engine caches (all exact/game* crates) on Cloudflare R2.
# Usage: bash .github/ci/game-cache.sh <seed|bindgen-version|toolchains|warm|publish|restore|is-game> ...
set -euo pipefail
CMD=${1:?Expected seed|toolchains|warm|publish|restore|is-game}; shift || true
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
R2_PREFIX=${R2_PREFIX:-v2} R2_KEEP_VERSIONS=${R2_KEEP_VERSIONS:-2}

validate_platform() { [[ "$1" =~ ^(web|android|ios|macos|linux|windows)$ ]] || { echo "Unknown game cache platform: $1" >&2; exit 2; }; }
rust_pin() { bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT+"/rust-toolchain.toml").text()).toolchain.channel)'; }
add_binaryen_path() { local d; for d in "$HOME/.cache/exact/binaryen"/*/bin; do [[ ! -d "$d" ]] || export PATH="$d:$PATH"; done; }

r2_upload() {
  RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone copyto --s3-disable-checksum --s3-upload-cutoff 200M --s3-chunk-size 100M "$1" "r2:${R2_BUCKET}/${R2_PREFIX}/${2}"
}

ensure_game_toolchains() {
  local platform=$1 pin web_tc bindgen bg_tmp bg_url cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  : "${EXACT:?Expected EXACT}"
  export PATH="$cargo_home/bin:$PATH"; add_binaryen_path
  pin=$(rust_pin)
  rustup toolchain install "$pin" --profile minimal --component rustfmt --component clippy >/dev/null 2>&1 || \
    rustup component add --toolchain "$pin" rustfmt clippy >/dev/null 2>&1 || true
  case "$platform" in
    web)
      web_tc=$(bun -e 'console.log((await import(process.env.EXACT+"/scripts/cargo-check.mjs")).WEB_TOOLCHAIN)')
      bindgen=$(bash "$SCRIPT_DIR/game-cache.sh" bindgen-version "$EXACT/game/Cargo.toml")
      rustup target add --toolchain "$pin" wasm32-unknown-unknown >/dev/null 2>&1 || true
      rustup toolchain install "$web_tc" --profile minimal --component rust-src --component llvm-tools --component clippy --target wasm32-unknown-unknown
      if [[ "$(wasm-bindgen --version 2>/dev/null || true)" != "wasm-bindgen $bindgen" ]]; then
        mkdir -p "$cargo_home/bin" "${RUNNER_TEMP:-/tmp}"
        bg_tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/wasm-bindgen.XXXXXXXX")
        bg_url="https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${bindgen}/wasm-bindgen-${bindgen}-x86_64-unknown-linux-musl.tar.gz"
        if [[ "$(uname -s):$(uname -m)" == "Linux:x86_64" ]] && curl -fsSL --retry 3 --connect-timeout 10 "$bg_url" | tar -xz -C "$bg_tmp" --strip-components=1 && [[ -x "$bg_tmp/wasm-bindgen" ]]; then
          mv "$bg_tmp/wasm-bindgen" "$cargo_home/bin/wasm-bindgen" && chmod +x "$cargo_home/bin/wasm-bindgen" && rm -rf "$bg_tmp"
        else
          rm -rf "$bg_tmp"; cargo +"$pin" install wasm-bindgen-cli --version "$bindgen" --locked --force
        fi
      fi ;;
    android) rustup target add --toolchain "$pin" aarch64-linux-android x86_64-linux-android >/dev/null 2>&1 || true ;;
    ios)     rustup target add --toolchain "$pin" aarch64-apple-ios >/dev/null 2>&1 || true ;;
    macos)   rustup target add --toolchain "$pin" aarch64-apple-darwin >/dev/null 2>&1 || true ;;
    linux)   rustup target add --toolchain "$pin" x86_64-unknown-linux-gnu >/dev/null 2>&1 || true ;;
    windows) rustup target add --toolchain "$pin" x86_64-pc-windows-msvc >/dev/null 2>&1 || true ;;
  esac
  cargo +"$pin" fetch --locked --offline --manifest-path "$EXACT/Cargo.toml" >/dev/null 2>&1 || cargo +"$pin" fetch --locked --manifest-path "$EXACT/Cargo.toml"
  bun --no-env-file -e 'const {sdkFetch}=await import(process.env.EXACT+"/game/app/shells.mjs"); if(!sdkFetch({offline:true}).ok){const r=sdkFetch(); if(!r.ok){console.error(r.message);process.exit(1)}}'
}

create_game_seed() {
  local dest=$1 seed_dir="$1/exact-game-seed"
  : "${EXACT:?Expected EXACT}"
  rm -rf "$dest" && mkdir -p "$(dirname "$dest")"
  bun --no-env-file "$EXACT/game/new.mjs" "$seed_dir" --assets --render >/dev/null
  cat > "$seed_dir/logic/Cargo.toml" <<'TOML'
[package]
name = "exact-game-seed-logic"
version = "0.1.0"
edition = "2021"
license = "MIT"
workspace = "../.shells"

[dependencies]
exact-game.workspace = true
exact-game-physics.workspace = true

[dev-dependencies]
exact-game-bake.workspace = true
TOML
  python3 -c 'from pathlib import Path; import sys; p=Path(sys.argv[1]); s=p.read_text(); m="use exact_game_physics as _;\n"; m in s or p.write_text(m+s)' "$seed_dir/logic/src/lib.rs"
  mkdir -p "$seed_dir/assets"
  [[ ! -f "$EXACT/apps/spark/assets/icon.png" ]] || cp "$EXACT/apps/spark/assets/icon.png" "$seed_dir/assets/icon.png"
  jq '.name="ExactGameSeed" | .short_name="ExactGameSeed" | .id="dev.disposabl.exactgameseed" | .app={id:"dev.disposabl.exactgameseed",name:"ExactGameSeed"} | .game.audio=true | .game.assets=true | .icons=[{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}] | .deploy={store:{web:"0",android:"0",ios:"0",macos:"0",linux:"0",windows:"0"}}' "$seed_dir/app.json" > "$seed_dir/app.json.tmp" && mv "$seed_dir/app.json.tmp" "$seed_dir/app.json"
  bun --no-env-file "$EXACT/game/app/shells.mjs" "$seed_dir" >/dev/null
  printf '%s\n' "$seed_dir"
}

warm_game_platform() (
  local platform=$1 work seed_dir t0
  validate_platform "$platform"; : "${EXACT:?Expected EXACT}"
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
  export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
  mkdir -p "$CARGO_TARGET_DIR" "$CARGO_BUILD_BUILD_DIR" "${RUNNER_TEMP:-/tmp}"
  ensure_game_toolchains "$platform"
  work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-game-seed.XXXXXX"); trap 'rm -rf -- "$work"' EXIT
  seed_dir=$(create_game_seed "$work")
  echo "game-cache: warming all exact/game* crates for ${platform} (CARGO_TARGET_DIR=${CARGO_TARGET_DIR}, CARGO_BUILD_BUILD_DIR=${CARGO_BUILD_BUILD_DIR})..."
  t0=$(date +%s)
  (
    cd "$seed_dir"; unset EXACT_REPACK_NO_RUST
    export EXACT_UPDATE_TRUST=production EXACT_GAME_APP=1 EXACT_VERSION=0.1.0 EXACT_BUILD_NUMBER=1
    export CONVEX_ORIGIN=wss://cache-check.invalid CONVEX_SITE_ORIGIN=https://cache-check.invalid
    export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"; add_binaryen_path
    case "$platform" in
      web)
        bun --no-env-file exact.mjs test-rust
        EXACT_WEB_DIST="$work/dist-web" bun --no-env-file exact.mjs web-build && test -s "$work/dist-web/index.html"
        EXACT_GAME_PROOF_PROFILE=gpu-dev EXACT_WEB_DIST="$work/dist-web-dev" bun --no-env-file exact.mjs web-build && test -s "$work/dist-web-dev/index.html" ;;
      android)
        keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$work/ephemeral.p12" -storepass android -keypass android -alias android -keyalg RSA -keysize 2048 -dname "CN=ExactGameSeed" -validity 2 >/dev/null 2>&1
        EXACT_KEYSTORE="$work/ephemeral.p12" EXACT_KEYSTORE_PASSWORD=android EXACT_KEY_ALIAS=android EXACT_KEY_PASSWORD=android bun --no-env-file exact.mjs android --release --no-install --json > "$work/android.json"
        test -s "$(jq -er '.path' "$work/android.json")" ;;
      ios)
        bun --no-env-file exact.mjs ios --device --release --unsigned --archive "$work/seed.ipa" --json > "$work/ios.json"
        unzip -tq "$work/seed.ipa" >/dev/null ;;
      macos)
        EXACT_IDENTITY=- bun --no-env-file exact.mjs mac --release --json > "$work/mac.json"
        test -d "$(jq -er '.path' "$work/mac.json")" ;;
      linux)
        bun --no-env-file "$SCRIPT_DIR/build-linux-release.mjs" --out "$work/dist-linux" --json > "$work/linux.json"
        test -s "$(jq -er '.path' "$work/linux.json")" ;;
      windows)
        if [[ -z "${VCToolsRedistDir:-}" && -f "$SCRIPT_DIR/windows-linux.sh" ]]; then source "$SCRIPT_DIR/windows-linux.sh"; windows_linux env; fi
        bun --no-env-file "$SCRIPT_DIR/build-windows-release.mjs" --out "$work/dist-windows" --json > "$work/windows.json"
        test -s "$(jq -er '.path' "$work/windows.json")" ;;
    esac
  )
  find "$CARGO_TARGET_DIR" -maxdepth 5 \( -name '*exactgameseed*' -o -name '*exact_game_seed*' -o -name '*exact-game-seed*' \) -exec rm -rf {} + 2>/dev/null || true
  echo "game-cache: warmed ${platform} in $(( $(date +%s) - t0 ))s"
)

publish_game_cache() (
  local platform=$1 slot=${2:-"game-$1"} work archive rel_target paths=() p ver ver_prefix ptr
  validate_platform "$platform"
  : "${EXACT:?Expected EXACT}" "${EXACT_REF:?Expected EXACT_REF}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
  export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
  warm_game_platform "$platform"
  mkdir -p "${RUNNER_TEMP:-/tmp}"
  work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/game-cache-pub.XXXXXX"); trap 'rm -rf "$work"' EXIT
  rel_target="${CARGO_TARGET_DIR#"$HOME/"}"
  for p in .cargo/registry/cache .cargo/registry/index .cargo/registry/src .cargo/git/db "$rel_target"; do [[ ! -e "$HOME/$p" ]] || paths+=("$p"); done
  [[ "$platform" == web && -x "$HOME/.cargo/bin/wasm-bindgen" ]] && paths+=(".cargo/bin/wasm-bindgen")
  if [[ "$platform" == android ]]; then for p in .gradle/caches/modules-2 .gradle/caches/build-cache-1 .gradle/wrapper/dists; do [[ ! -e "$HOME/$p" ]] || paths+=("$p"); done; fi
  (( ${#paths[@]} > 0 )) || { echo "game-cache: no cache paths found to archive for ${platform}" >&2; exit 1; }
  archive="$work/${slot}.tar.zst"
  tar --format pax -C "$HOME" -cf - --exclude=incremental --exclude='.gradle/*.lock' --exclude=.cargo-lock --exclude='*.lck' --exclude='*.part' --exclude='*.sdk' --exclude='ModuleCache*' --exclude='*-module-cache' --exclude='*.dSYM' --exclude='.cache/exact-windows/wineprefix' --exclude='*/release/ExactIOS' --exclude='*/release/ExactMac' --exclude='*/release/apps-linux' --exclude='*/release/apps-windows*' --exclude='*.linked' --exclude='*.ipa' --exclude='*.apk' --exclude='*.aab' --exclude='*.app' --exclude='*.tar.gz' --exclude='*.zip' --exclude='*.receipt.json' --exclude='*.build.json' --exclude='*exactcacheseed*' --exclude='*exact-cache-seed*' --exclude='*exactgameseed*' --exclude='*exact_game_seed*' --exclude='*exact-game-seed*' --exclude='bake-*' "${paths[@]}" | zstd -T0 -3 -o "$archive"
  ver="$(date -u +%Y%m%d%H%M%S)-${EXACT_REF:0:10}" ver_prefix="versions/${slot}/${ver}"
  echo "game-cache: uploading ${slot} ($(du -h "$archive" | cut -f1)) to R2 (${ver_prefix})..."
  r2_upload "$archive" "${ver_prefix}/${slot}.tar.zst"
  printf '%s\n' "$EXACT_REF" > "$work/${slot}.ref"; r2_upload "$work/${slot}.ref" "${ver_prefix}/${slot}.ref"
  ptr="$work/current-${slot}.json"
  jq -n --arg slot "$slot" --arg ver "$ver" --arg ref "$EXACT_REF" --arg prefix "$ver_prefix" '{slot:$slot,version:$ver,ref:$ref,prefix:$prefix}' > "$ptr"
  r2_upload "$ptr" "current/${slot}.json"
  bash "$SCRIPT_DIR/r2-prune.sh" slot "$slot" "$R2_KEEP_VERSIONS"
  echo "game-cache: published ${slot} for ${EXACT_REF:0:10}"
)

restore_game_cache() {
  local platform=$1 slot=${2:-"game-$1"} dest_home="${GAME_CACHE_DEST_HOME:-$HOME}" target_dir ptr prefix remote_ref t0
  validate_platform "$platform"
  target_dir="${CARGO_TARGET_DIR:-$dest_home/.cache/exact-native/cargo}"
  if ! command -v zstd >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      sudo -n apt-get -qq update >/dev/null 2>&1 || true
      sudo -n DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends zstd >/dev/null 2>&1 || true
    elif command -v brew >/dev/null 2>&1; then
      HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install zstd >/dev/null
    fi
  fi
  ptr=$(curl -fsSL --max-time 8 "${R2_BASE}/current/${slot}.json" 2>/dev/null || true)
  prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
  remote_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
  [[ -n "$prefix" ]] || { echo "::notice::No R2 ${slot} game cache published yet; building game crates cold."; return 0; }
  if [[ -n "${EXACT_REF:-}" && -n "$remote_ref" && "$remote_ref" != "$EXACT_REF" ]]; then
    echo "::notice::R2 ${slot} game cache ref (${remote_ref:0:10}) does not match EXACT_REF (${EXACT_REF:0:10}); building game crates cold."; return 0
  fi
  mkdir -p "$dest_home"; echo "Restoring warm R2 ${slot} game cache (ref ${remote_ref:0:10})..."; t0=$(date +%s)
  if ! curl -fsSL --retry 3 --connect-timeout 10 "${R2_BASE}/${prefix}/${slot}.tar.zst" | zstd -dc | tar -xf - -C "$dest_home"; then
    echo "::notice::Failed to restore R2 ${slot} game cache; continuing with cold build."; return 0
  fi
  echo "Restored R2 ${slot} game cache in $(( $(date +%s) - t0 ))s"
  [[ -z "${GITHUB_ENV:-}" ]] || printf 'CARGO_TARGET_DIR=%s\nCARGO_BUILD_BUILD_DIR=%s\nEXACT_GAME_CACHE_READY=1\n' "$target_dir" "$target_dir" >> "$GITHUB_ENV"
  [[ -n "${GITHUB_PATH:-}" && -d "$dest_home/.cargo/bin" ]] && echo "$dest_home/.cargo/bin" >> "$GITHUB_PATH" || true
}

case "$CMD" in
  is-game) [[ -f "${1:-apps/apps/app.json}" ]] && jq -e '.game != null' "${1:-apps/apps/app.json}" >/dev/null 2>&1 ;;
  seed) create_game_seed "${1:?Expected destination directory}" ;;
  bindgen-version)
    bun -e 'const {workspace}=Bun.TOML.parse(await Bun.file(process.argv[1]).text()); const req=workspace?.metadata?.["sdk-dependencies"]?.["wasm-bindgen"]??workspace?.dependencies?.["wasm-bindgen"]; const v=typeof req==="string"?req:req?.version; if(!/^=?[0-9]+\.[0-9]+\.[0-9]+$/.test(v??"")) throw new Error("Expected a pinned wasm-bindgen version in Exact game/Cargo.toml"); console.log(v.replace(/^=/,""))' "${1:?Expected Exact game Cargo.toml}" ;;
  toolchains) validate_platform "${1:?Expected platform}"; ensure_game_toolchains "$1" ;;
  warm) warm_game_platform "${1:?Expected platform}" ;;
  publish) publish_game_cache "${1:?Expected platform}" "${2:-}" ;;
  restore) restore_game_cache "${1:?Expected platform}" "${2:-}" ;;
  *) echo "Usage: game-cache.sh <seed|toolchains|warm|publish|restore|is-game> ..." >&2; exit 2 ;;
esac
