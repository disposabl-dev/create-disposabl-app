#!/usr/bin/env bash
# Fast Cloudflare R2 repack-kit bootstrapper for GitHub Actions & Boat CI.
# Usage: bash .github/ci/r2-kit.sh <all|web|android|ios|macos|linux|windows|game-web> [kit-dir]
set -euo pipefail
TARGET=${1:?Expected all|web|android|ios|macos|linux|windows|game-web}
KIT_DIR=${2:-${RUNNER_TEMP:-/tmp}/exact-r2-kit}
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mkdir -p "$KIT_DIR/bases"

r2_slot_base() {
  local p rel; p=$(curl -fsSL --max-time 5 "$R2_BASE/current/${1}.json" 2>/dev/null | jq -r '.prefix // empty' 2>/dev/null || true)
  rel=${p:-${2:-}}; echo "$R2_BASE${rel:+/$rel}"
}
need() { [[ "$TARGET" == all || "$TARGET" == *"$1"* ]]; }
pids=()

common_ref="" common_prefix=${EXACT_R2_COMMON_PREFIX:-}
[[ -f "$KIT_DIR/.common-ready" && -s "$KIT_DIR/EXACT_REF" ]] && common_ref=$(<"$KIT_DIR/EXACT_REF")
if [[ ! -f "$KIT_DIR/.common-ready" || ! -f "$KIT_DIR/.web-tools-ready" ]]; then
  if [[ "$common_prefix" == versions/common/* && "$common_prefix" != *..* ]]; then COMMON_BASE="$R2_BASE/$common_prefix"
  else
    ptr=$(curl -fsSL --max-time 8 "$R2_BASE/current/common.json" 2>/dev/null || true)
    common_prefix=$(jq -r '.prefix // empty' <<< "$ptr"); COMMON_BASE="$R2_BASE${common_prefix:+/$common_prefix}"
    [[ -f "$KIT_DIR/.common-ready" ]] || common_ref=$(jq -r '.ref // empty' <<< "$ptr")
  fi
fi
[[ -f "$KIT_DIR/.common-ready" ]] || { (curl -fsSL --retry 3 --connect-timeout 10 "$COMMON_BASE/repack-kit-common.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR" && touch "$KIT_DIR/.common-ready") & pids+=("$!"); }
[[ -f "$KIT_DIR/.web-tools-ready" ]] || { (mkdir -p "$KIT_DIR/web-tools" && curl -fsSL --retry 2 --connect-timeout 8 "$COMMON_BASE/web-tools.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/web-tools" 2>/dev/null && touch "$KIT_DIR/.web-tools-ready" || true) & pids+=("$!"); }

if [[ ( "$TARGET" == *"game-web"* || "${EXACT_GAME_CACHE:-0}" == 1 ) && ! -f "$KIT_DIR/.game-web-ready" ]]; then
  (
    ptr=$(curl -fsSL --max-time 8 "$R2_BASE/current/game-web.json" 2>/dev/null || true)
    prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true) game_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
    cref=$(curl -fsSL --max-time 5 "$R2_BASE/current/common.json" 2>/dev/null | jq -r '.ref // empty' 2>/dev/null || true)
    if [[ -n "$prefix" && ( -z "$cref" || -z "$game_ref" || "$game_ref" == "$cref" ) ]]; then
      curl -fsSL --retry 3 --connect-timeout 10 "$R2_BASE/$prefix/game-web.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$HOME" 2>/dev/null && touch "$KIT_DIR/.game-web-ready" || true
    fi
  ) & pids+=("$!")
fi

fetch_mobile_base() (
  local platform=$1 ptr ref prefix stage file pid failed=0 variant=${EXACT_ANDROID_ABIS:-arm64-v8a} jobs=()
  shift
  local stamp="$KIT_DIR/bases/.$platform-base-prefix" compat="$KIT_DIR/bases/$platform-base-compat.json"
  [[ "$platform" != android || "$variant" != x86_64 ]] || { stamp="$KIT_DIR/bases/.android-x86_64-base-prefix"; compat="$KIT_DIR/bases/android-x86_64-base-compat.json"; }
  ptr=$(curl -fsSL --max-time 8 "$R2_BASE/current/$platform.json" 2>/dev/null || true)
  ref=$(jq -r '.ref // empty' <<< "$ptr") prefix=$(jq -r '.prefix // empty' <<< "$ptr")
  if [[ "$platform" == android ]]; then
    if jq -e '.splitBake == true' <<< "$ptr" >/dev/null; then set -- "$@" "$([[ "$variant" == x86_64 ]] && echo android-x86_64-base-compat.json || echo android-base-compat.json)"
    elif [[ "$variant" == x86_64 ]]; then echo "No x86_64 Android repack base is available for this kit." >&2; rm -f -- "$stamp" "$compat" "$KIT_DIR/bases/$1"; return 1; fi
  fi
  if [[ -z "$common_ref" || "$ref" != "$common_ref" || "$prefix" != versions/"$platform"/* ]]; then
    printf 'No %s repack base is available for Exact %s.\n' "$platform" "${common_ref:-unknown}" >&2
    rm -f -- "$stamp" "$compat" "$KIT_DIR/bases/$1"; return 0
  fi
  if [[ -r "$stamp" && $(<"$stamp") == "$prefix" ]]; then
    [[ "$platform" != android ]] || { [[ -r "$KIT_DIR/bases/.android-shared-base-prefix" && $(<"$KIT_DIR/bases/.android-shared-base-prefix") == "$prefix" ]]; } || failed=1
    for file; do [[ -s "$KIT_DIR/bases/$file" ]] || failed=1; done
    (( failed == 0 )) && return 0
  fi
  failed=0; rm -f -- "$stamp"
  stage=$(mktemp -d "$KIT_DIR/bases/.$platform.XXXXXX"); trap 'rm -rf -- "$stage"' EXIT
  for file; do curl -fsSL --retry 3 --connect-timeout 10 "$R2_BASE/$prefix/$file" -o "$stage/$file" & jobs+=("$!"); done
  for pid in "${jobs[@]}"; do wait "$pid" || failed=1; done
  (( failed == 0 )) || return 1
  for file; do test -s "$stage/$file"; mv -f -- "$stage/$file" "$KIT_DIR/bases/$file"; done
  [[ "$platform" != android ]] || { printf '%s\n' "$prefix" > "$stage/shared-stamp" && mv -f -- "$stage/shared-stamp" "$KIT_DIR/bases/.android-shared-base-prefix"; }
  printf '%s\n' "$prefix" > "$stage/stamp" && mv -f -- "$stage/stamp" "$stamp"
)

fetch_desktop_base() {
  local plat=$1 check=$2 required=${3:-0}
  need "$plat" && [[ ! -e "$KIT_DIR/bases/$check" ]] || return 0
  (
    base=$(r2_slot_base "$plat" bases)
    if (( required )); then
      (curl -fsSL --retry 3 --connect-timeout 10 "$base/${plat}-repack-base.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR/bases") & p1=$!
      (curl -fsSL --max-time 5 "$base/${plat}-base-extensions.json" -o "$KIT_DIR/bases/${plat}-base-extensions.json" 2>/dev/null || echo '[]' > "$KIT_DIR/bases/${plat}-base-extensions.json") & p2=$!
      wait "$p1" "$p2"
    else
      curl -fsSL --retry 2 --connect-timeout 8 "$base/${plat}-repack-base.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/bases" 2>/dev/null || true
      curl -fsSL --max-time 5 "$base/${plat}-base-extensions.json" -o "$KIT_DIR/bases/${plat}-base-extensions.json" 2>/dev/null || true
    fi
  ) & pids+=("$!")
}

if need android; then
  case "${EXACT_ANDROID_ABIS:-arm64-v8a}" in
    arm64-v8a) ab=android-repack-base.apk ;; x86_64) ab=android-x86_64-repack-base.apk ;;
    *) echo "EXACT_ANDROID_ABIS must be arm64-v8a or x86_64 for R2 repacks" >&2; exit 1 ;;
  esac
  fetch_mobile_base android "$ab" base-AndroidManifest.xml android-base-extensions.json & pids+=("$!")
fi
need ios && { fetch_mobile_base ios ios-repack-base.ipa ios-base-extensions.json & pids+=("$!"); }
fetch_desktop_base macos TemplateBase.app 1
fetch_desktop_base linux linux-repack-base/TemplateBase-linux 0
fetch_desktop_base windows windows-repack-base/TemplateBase-windows.exe 0
for pid in "${pids[@]}"; do wait "$pid"; done

EXACT_CANONICAL="$HOME/work/_temp/exact-sdk"
if [[ -d "$KIT_DIR/sdk" && ! -L "$KIT_DIR/sdk" && ! -d "$EXACT_CANONICAL/.git" ]]; then
  mkdir -p "$HOME/work/_temp" && rm -rf "$EXACT_CANONICAL" && mv "$KIT_DIR/sdk" "$EXACT_CANONICAL" && ln -sfn "$EXACT_CANONICAL" "$KIT_DIR/sdk"
fi
EXACT_EXPORT="$KIT_DIR/sdk"; [[ -d "$EXACT_CANONICAL" && ! -d "$EXACT_CANONICAL/.git" ]] && EXACT_EXPORT="$EXACT_CANONICAL"
if [[ -d "$KIT_DIR/sdk" ]]; then
  PATCH_ARGS=("$SCRIPT_DIR/patch-exact-sdk.mjs" "$KIT_DIR/sdk" --ios-base-extensions "$KIT_DIR/bases/ios-base-extensions.json")
  [[ -x "$KIT_DIR/tools/exact-bake" ]] || PATCH_ARGS+=(--no-verify-heads)
  if command -v bun >/dev/null 2>&1; then bun "${PATCH_ARGS[@]}"; else node "${PATCH_ARGS[@]}"; fi
fi

mkdir -p "$HOME/.cache/exact" "$HOME/.cargo"
ensure_apple_stub() {
  local plat=$1 sys=$2 ver=$3 triple=$4 build=$5 rel="Developer/Platforms/$2.platform/Developer/SDKs/$2$3.sdk"
  mkdir -p "$KIT_DIR/apple/$plat/$rel/System/Library/CoreServices"
  [[ -f "$KIT_DIR/apple/$plat/swift-sdk.json" ]] || printf '{"targetTriples":{"%s":{"sdkRootPath":"%s","swiftResourcesPath":"swift"}}}\n' "$triple" "$rel" > "$KIT_DIR/apple/$plat/swift-sdk.json"
  [[ -f "$KIT_DIR/apple/$plat/$rel/SDKSettings.json" ]] || printf '{"Version":"%s"}\n' "$ver" > "$KIT_DIR/apple/$plat/$rel/SDKSettings.json"
  [[ -f "$KIT_DIR/apple/$plat/$rel/System/Library/CoreServices/SystemVersion.plist" ]] || printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProductBuildVersion</key><string>%s</string></dict></plist>\n' "$build" > "$KIT_DIR/apple/$plat/$rel/System/Library/CoreServices/SystemVersion.plist"
}
ensure_apple_stub ios iPhoneOS 27.1 arm64-apple-ios 24B75
ensure_apple_stub macos MacOSX 27.0 arm64-apple-macosx 26A340

bind_boat_path() { [[ ! -d "${3:-$2}" ]] || return 0; sudo mkdir -p "$2" 2>/dev/null || true; sudo mount --bind "$1" "$2" 2>/dev/null || ln -sfn "$1" "$2" 2>/dev/null || true; }
bind_boat_path "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk /home/user/.local/share/exact-boat/sdk/node_modules
[[ -e "$HOME/work/_temp/exact-sdk" ]] || { mkdir -p "$HOME/work/_temp" && ln -sfn "$KIT_DIR/sdk" "$HOME/work/_temp/exact-sdk"; }
[[ ! -d "$KIT_DIR/hermes" ]] || bind_boat_path "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys
if [[ -d "$KIT_DIR/web-tools/tools" ]]; then ln -sfn "$KIT_DIR/web-tools/tools" "$HOME/.cache/exact/tools"
elif [[ -d "$KIT_DIR/web-tools/x86_64-unknown-linux-gnu" ]]; then ln -sfn "$KIT_DIR/web-tools" "$HOME/.cache/exact/tools"; fi
[[ ! -d "$KIT_DIR/web-tools/binaryen" ]] || ln -sfn "$KIT_DIR/web-tools/binaryen" "$HOME/.cache/exact/binaryen"
[[ ! -d "$KIT_DIR/hermes" ]] || ln -sfn "$KIT_DIR/hermes" "$HOME/.cargo/hermes-lean-sys"
if [[ -n "${BOAT_ID:-${BOX_ID:-}}" ]]; then
  for rel in work/_temp/exact-sdk .cargo/hermes-lean-sys; do
    kp="$HOME/$rel" dp="/home/runner/$rel"
    if [[ -e "$kp" && ! -e "$dp" && ! -L "$dp" ]]; then sudo -n mkdir -p "$(dirname "$dp")" && { sudo -n ln -s -T "$kp" "$dp" || [[ $(readlink "$dp") == "$kp" ]]; }; fi
  done
fi

EXACT_REF=$(cat "$KIT_DIR/EXACT_REF" 2>/dev/null || echo "")
if [[ -n "$EXACT_REF" && -x "$KIT_DIR/tools/exact-bake" && -x "$KIT_DIR/tools/exact-js-bake" ]]; then
  mkdir -p "$HOME/.cache/exact/ota-tools/$EXACT_REF"
  ln -sfn "$KIT_DIR/tools/exact-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-bake"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-js-bake"
fi
HERMES_DIR=$(dirname "$(find "$KIT_DIR/hermes" -type f -name hermesc -print -quit 2>/dev/null || true)" 2>/dev/null || true)
[[ -n "$HERMES_DIR" && "$(basename "$HERMES_DIR")" == bin ]] && HERMES_DIR=$(dirname "$HERMES_DIR")
CARGO_DIR_EXPORT="$KIT_DIR/target" GAME_CACHE_READY=0
if [[ -f "$KIT_DIR/.game-web-ready" && -d "$HOME/.cache/exact-native/cargo" ]]; then CARGO_DIR_EXPORT="$HOME/.cache/exact-native/cargo" GAME_CACHE_READY=1; fi
if [[ -x "$KIT_DIR/tools/exact-js-bake" && ! -x "$CARGO_DIR_EXPORT/host-dev/exact-js-bake" ]]; then
  mkdir -p "$CARGO_DIR_EXPORT/host-dev" && ln -sfn "$KIT_DIR/tools/exact-js-bake" "$CARGO_DIR_EXPORT/host-dev/exact-js-bake"
fi

emit_env() {
  local pfx=$1 q="" kv; [[ -z "$pfx" ]] || q='"'
  for kv in "EXACT=$EXACT_EXPORT" "EXACT_REF=$EXACT_REF" "EXACT_R2_COMMON_PREFIX=$common_prefix" "EXACT_R2_KIT=$KIT_DIR" \
    "EXACT_BAKE_TOOL=$KIT_DIR/tools/exact-js-bake" "EXACT_GRAPH_TOOL=$KIT_DIR/tools/exact-bake" \
    "EXACT_OTA_TOOLS_READY=1" "EXACT_REPACK_NO_RUST=1" "EXACT_APPLE_ROOT=$KIT_DIR/apple" "CARGO_TARGET_DIR=$CARGO_DIR_EXPORT"; do
    printf '%s%s=%s%s%s\n' "$pfx" "${kv%%=*}" "$q" "${kv#*=}" "$q"
  done
  [[ -z "$pfx" && ! -x "$KIT_DIR/tools/exact-filesystem" ]] || printf '%sEXACT_FS_TOOL=%s%s%s\n' "$pfx" "$q" "$KIT_DIR/tools/exact-filesystem" "$q"
  [[ "$GAME_CACHE_READY" != 1 ]] || printf '%sCARGO_BUILD_BUILD_DIR=%s%s%s\n%sEXACT_GAME_CACHE_READY=1\n' "$pfx" "$q" "$CARGO_DIR_EXPORT" "$q" "$pfx"
  [[ -z "$HERMES_DIR" ]] || printf '%sHERMES_LEAN_SYS_DIR=%s%s%s\n' "$pfx" "$q" "$HERMES_DIR" "$q"
}
[[ -z "${GITHUB_ENV:-}" ]] || emit_env "" >> "$GITHUB_ENV"
if [[ -n "${GITHUB_PATH:-}" ]]; then
  printf '%s\n%s\n' "$KIT_DIR/apple/bin" "$KIT_DIR/tools" >> "$GITHUB_PATH"
  [[ "$GAME_CACHE_READY" == 1 && -d "$HOME/.cargo/bin" ]] && echo "$HOME/.cargo/bin" >> "$GITHUB_PATH" || true
fi
extra_path=""; [[ "$GAME_CACHE_READY" == 1 ]] && extra_path="$HOME/.cargo/bin:"
{ emit_env "export "; printf 'export PATH="%s:%s:%s$PATH"\n' "$KIT_DIR/apple/bin" "$KIT_DIR/tools" "$extra_path"; } > "$KIT_DIR/env.sh"
echo "R2 kit ready at $KIT_DIR (EXACT_REF=${EXACT_REF:0:10})"
