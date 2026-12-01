#!/usr/bin/env bash
# Builds and restores the shared 6-hour Windows (windows-latest) Rust + Hermes release cache on Cloudflare R2
# so Windows release builds (`bun exact.mjs windows --release`) finish in ~1-2 minutes for any generated app.
# Usage: bash .github/ci/windows-release-cache.sh <publish|restore>
set -euo pipefail

PHASE=${1:?Expected publish|restore}
: "${EXACT_REF:?Expected EXACT_REF}"
[[ "$EXACT_REF" =~ ^[0-9a-f]{40}$ ]]

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
R2_PREFIX=${R2_PREFIX:-v2}

export EXACT="$HOME/work/_temp/exact-sdk"
export CARGO_TARGET_DIR="$HOME/.cache/exact-release/cargo"
mkdir -p "$CARGO_TARGET_DIR"

ensure_zstd() {
  command -v zstd >/dev/null 2>&1 && return 0
  if command -v choco >/dev/null 2>&1; then
    choco install zstandard -y --no-progress >/dev/null
  fi
}

ensure_rclone() {
  command -v rclone >/dev/null 2>&1 && return 0
  if command -v choco >/dev/null 2>&1; then
    choco install rclone -y --no-progress >/dev/null
  fi
}

setup_sdk_and_rust() {
  bash "$ci_dir/checkout.sh" "$EXACT_REF" "$EXACT"
  (cd "$EXACT" && bun install --frozen-lockfile && git ls-tree -rtz --name-only HEAD | xargs -0 touch -ch -t 202001010000)
  local pin target
  pin=$(EXACT="$EXACT" bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
  target=x86_64-pc-windows-msvc
  rustup toolchain install "$pin" --profile minimal --target "$target"
  cargo +"$pin" run --locked --manifest-path "$EXACT/vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml" -- --target "$target"
  if [[ -n "${GITHUB_ENV:-}" ]]; then
    local exact_win target_win
    exact_win=$(cygpath -w "$EXACT" 2>/dev/null || echo "$EXACT")
    target_win=$(cygpath -w "$CARGO_TARGET_DIR" 2>/dev/null || echo "$CARGO_TARGET_DIR")
    printf 'EXACT=%s\nCARGO_TARGET_DIR=%s\n' "$exact_win" "$target_win" >> "$GITHUB_ENV"
  fi
}

r2_upload() {
  local src=$1 dst=$2
  RCLONE_CONFIG_R2_TYPE=s3 \
  RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" \
  RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone copyto --s3-disable-checksum --s3-upload-cutoff 200M --s3-chunk-size 100M "$src" "r2:${R2_BUCKET}/${R2_PREFIX}/${dst}"
}

case "$PHASE" in
  restore)
    ensure_zstd
    remote_ref=$(curl -fsSL --max-time 8 "${R2_BASE}/windows-cache.ref" 2>/dev/null | tr -d '[:space:]' || true)
    if [[ "$remote_ref" == "$EXACT_REF" ]] && command -v zstd >/dev/null 2>&1; then
      echo "Restoring warm Windows release cache from R2 (ref ${EXACT_REF:0:10})..."
      t0=$(date +%s)
      if curl -fsSL --retry 3 --connect-timeout 10 "${R2_BASE}/windows-cache.tar.zst" | zstd -dc | tar -xf - -C "$HOME"; then
        echo "Restored Windows R2 cache in $(( $(date +%s) - t0 ))s"
      else
        echo "::notice::Windows R2 cache restore failed; falling back to cold build."
      fi
    else
      echo "::notice::No matching Windows R2 release cache for ${EXACT_REF:0:10} (found: ${remote_ref:-none}); building cold."
    fi
    setup_sdk_and_rust ;;

  publish)
    : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
    ensure_zstd
    ensure_rclone
    setup_sdk_and_rust

    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/windows-cache.XXXXXX")
    trap 'rm -rf "$work"' EXIT
    app="$work/fixture"
    mkdir -p "$app"
    git -C "$GITHUB_WORKSPACE" archive HEAD:apps/apps | tar -x -C "$app"
    (cd "$app" && jq '.id="dev.disposabl.exactcacheseed" | .app.id=.id | .app.name="ExactCacheSeed" | .name=.app.name | .short_name=.name | .deploy.store.windows="0"' app.json > manifest.tmp && mv manifest.tmp app.json)
    mkdir -p "$app/.exact"
    exact_win=$(cygpath -w "$EXACT" 2>/dev/null || echo "$EXACT")
    link_win=$(cygpath -w "$app/.exact/checkout" 2>/dev/null || echo "$app/.exact/checkout")
    bun -e '
      import { rmSync, symlinkSync } from "node:fs";
      rmSync(process.argv[2], { recursive: true, force: true });
      symlinkSync(process.argv[1], process.argv[2], process.platform === "win32" ? "junction" : "dir");
    ' "$exact_win" "$link_win"
    (cd "$app" && bun install --frozen-lockfile)

    echo "Warming Windows release cache for ${EXACT_REF:0:10}..."
    t0=$(date +%s)
    (
      cd "$app"
      export CONVEX_ORIGIN=wss://cache-check.invalid CONVEX_SITE_ORIGIN=https://cache-check.invalid
      export EXACT_UPDATE_TRUST=production EXACT_VERSION=0.1.0 EXACT_BUILD_NUMBER=1
      bun exact.mjs windows --release --out "$work/dist-windows" --json > "$work/build.json"
      exe=$(jq -er '.path | select(endswith(".exe"))' "$work/build.json")
      test -s "$exe"
    )
    echo "Warm Windows fixture build succeeded in $(( $(date +%s) - t0 ))s"

    # Strip fixture-specific final artifacts while preserving all compiled dependency rlibs, shaders, and Hermes libs.
    rm -rf "$CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/apps-windows"* \
           "$CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/deps/apps_windows"* \
           "$CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/.fingerprint/apps-windows"* 2>/dev/null || true

    paths=()
    for p in .cargo/registry/cache .cargo/registry/index .cargo/registry/src .cargo/git/db .cargo/hermes-lean-sys .cache/exact-release/cargo; do
      [[ -e "$HOME/$p" ]] && paths+=("$p")
    done
    archive="$work/windows-cache.tar.zst"
    echo "Packing Windows release cache (${paths[*]})..."
    tar -cf - -C "$HOME" "${paths[@]}" | zstd -T0 -3 -o "$archive"
    echo "Uploading windows-cache.tar.zst ($(du -h "$archive" | cut -f1)) to R2..."
    r2_upload "$archive" "windows-cache.tar.zst"
    printf '%s\n' "$EXACT_REF" > "$work/ref.txt"
    r2_upload "$work/ref.txt" "windows-cache.ref"
    echo "Published Windows R2 release cache for ${EXACT_REF:0:10}" ;;

  *)
    echo "Unknown phase: $PHASE" >&2; exit 2 ;;
esac
