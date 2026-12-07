#!/usr/bin/env bash
# Fast Cloudflare R2 repack-kit bootstrapper for GitHub Actions & Boat CI.
# Downloads the compact common kit (~100 MB) + requested platform base(s) in parallel (~3-5s on GHA).
# Usage: bash .github/ci/r2-kit.sh <all|web|android|ios|macos|linux|windows|game-web> [kit-dir]
set -euo pipefail

TARGET=${1:?Expected all|web|android|ios|macos|linux|windows|game-web}
KIT_DIR=${2:-${RUNNER_TEMP:-/tmp}/exact-r2-kit}
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

mkdir -p "$KIT_DIR" "$KIT_DIR/bases"

fetch_stream() {
  local url=$1 dest=$2
  curl -fsSL --retry 3 --connect-timeout 10 "$url" -o "$dest"
}

# Resolve the immutable versioned base URL for a slot via current/<slot>.json (falling back to legacy flat paths).
r2_slot_base() {
  local slot=$1 legacy=${2:-} ptr prefix
  ptr=$(curl -fsSL --max-time 5 "$R2_BASE/current/${slot}.json" 2>/dev/null || true)
  prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
  if [[ -n "$prefix" ]]; then
    echo "$R2_BASE/$prefix"
  elif [[ -n "$legacy" ]]; then
    echo "$R2_BASE/$legacy"
  else
    echo "$R2_BASE"
  fi
}

pids=()

# 1. Common repack kit + prebuilt web tools (share the same `common` version pointer)
common_ref=
common_prefix=${EXACT_R2_COMMON_PREFIX:-}
if [[ -f "$KIT_DIR/.common-ready" && -s "$KIT_DIR/EXACT_REF" ]]; then
  common_ref=$(<"$KIT_DIR/EXACT_REF")
fi
if [[ ! -f "$KIT_DIR/.common-ready" || ! -f "$KIT_DIR/.web-tools-ready" ]]; then
  if [[ "$common_prefix" == versions/common/* && "$common_prefix" != *..* ]]; then
    COMMON_BASE="$R2_BASE/$common_prefix"
  else
    common_pointer=$(curl -fsSL --max-time 8 "$R2_BASE/current/common.json" 2>/dev/null || true)
    common_prefix=$(jq -r '.prefix // empty' <<<"$common_pointer")
    COMMON_BASE="$R2_BASE${common_prefix:+/$common_prefix}"
    if [[ ! -f "$KIT_DIR/.common-ready" ]]; then
      common_ref=$(jq -r '.ref // empty' <<<"$common_pointer")
    fi
  fi
fi

if [[ ! -f "$KIT_DIR/.common-ready" ]]; then
  (
    curl -fsSL --retry 3 --connect-timeout 10 "$COMMON_BASE/repack-kit-common.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR"
    touch "$KIT_DIR/.common-ready"
  ) &
  pids+=("$!")
fi

# 1b. Web prebuilt tools (contract/wasm/binaryen -> ~/.cache/exact/tools)
if [[ ! -f "$KIT_DIR/.web-tools-ready" ]]; then
  (
    mkdir -p "$KIT_DIR/web-tools"
    if curl -fsSL --retry 2 --connect-timeout 8 "$COMMON_BASE/web-tools.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/web-tools" 2>/dev/null; then
      touch "$KIT_DIR/.web-tools-ready"
    fi
  ) &
  pids+=("$!")
fi

# 2. Platform repack bases in parallel
need() { [[ "$TARGET" == all || "$TARGET" == *"$1"* ]]; }

# 2a. Pre-warmed Exact game-web cache (pulled when `game` is in app.json or requested explicitly)
if ( [[ "$TARGET" == *"game-web"* || "${EXACT_GAME_CACHE:-0}" == 1 ]] ) && [[ ! -f "$KIT_DIR/.game-web-ready" ]]; then
  (
    ptr=$(curl -fsSL --max-time 8 "$R2_BASE/current/game-web.json" 2>/dev/null || true)
    prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
    game_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
    common_ref=$(curl -fsSL --max-time 5 "$R2_BASE/current/common.json" 2>/dev/null | jq -r '.ref // empty' 2>/dev/null || true)
    if [[ -n "$prefix" && ( -z "$common_ref" || -z "$game_ref" || "$game_ref" == "$common_ref" ) ]]; then
      if curl -fsSL --retry 3 --connect-timeout 10 "$R2_BASE/$prefix/game-web.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$HOME" 2>/dev/null; then
        touch "$KIT_DIR/.game-web-ready"
      fi
    fi
  ) &
  pids+=("$!")
fi

# The mobile archives must match the common kit even while R2 pointers roll forward.
fetch_mobile_base() (
  local platform=$1 pointer ref prefix stage file pid failed=0 variant=${EXACT_ANDROID_ABIS:-arm64-v8a}
  shift
  local -a jobs=()
  local stamp="$KIT_DIR/bases/.$platform-base-prefix"
  local compat_file="$KIT_DIR/bases/$platform-base-compat.json"
  if [[ "$platform" == android && "$variant" == x86_64 ]]; then
    stamp="$KIT_DIR/bases/.android-x86_64-base-prefix"
    compat_file="$KIT_DIR/bases/android-x86_64-base-compat.json"
  fi
  pointer=$(curl -fsSL --max-time 8 "$R2_BASE/current/$platform.json" 2>/dev/null || true)
  ref=$(jq -r '.ref // empty' <<<"$pointer")
  prefix=$(jq -r '.prefix // empty' <<<"$pointer")
  if [[ "$platform" == android && "$variant" == x86_64 ]] && ! jq -e '.splitBake == true' <<<"$pointer" >/dev/null; then
    echo "No x86_64 Android repack base is available for this kit." >&2
    rm -f -- "$stamp" "$compat_file" "$KIT_DIR/bases/$1"
    return 1
  fi
  if [[ "$platform" == android ]] && jq -e '.splitBake == true' <<<"$pointer" >/dev/null; then
    if [[ "$variant" == x86_64 ]]; then
      set -- "$@" android-x86_64-base-compat.json
    else
      set -- "$@" android-base-compat.json
    fi
  fi
  if [[ -z "$common_ref" || "$ref" != "$common_ref" || "$prefix" != versions/"$platform"/* ]]; then
    printf '%s\n' "No $platform repack base is available for Exact ${common_ref:-unknown}." >&2
    rm -f -- "$stamp" "$compat_file"
    rm -f -- "$KIT_DIR/bases/$1"
    return 0
  fi
  if [[ -r "$stamp" && $(<"$stamp") == "$prefix" ]]; then
    if [[ "$platform" == android ]] && { [[ ! -r "$KIT_DIR/bases/.android-shared-base-prefix" ]] || [[ $(<"$KIT_DIR/bases/.android-shared-base-prefix") != "$prefix" ]]; }; then
      failed=1
    fi
    for file; do [[ -s "$KIT_DIR/bases/$file" ]] || failed=1; done
    if ((failed == 0)); then return 0; fi
  fi
  failed=0
  rm -f -- "$stamp"
  stage=$(mktemp -d "$KIT_DIR/bases/.$platform.XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  for file; do
    fetch_stream "$R2_BASE/$prefix/$file" "$stage/$file" &
    jobs+=("$!")
  done
  for pid in "${jobs[@]}"; do wait "$pid" || failed=1; done
  if ((failed)); then return 1; fi
  for file; do test -s "$stage/$file"; done
  for file; do mv -f -- "$stage/$file" "$KIT_DIR/bases/$file"; done
  if [[ "$platform" == android ]]; then
    printf '%s\n' "$prefix" > "$stage/shared-stamp"
    mv -f -- "$stage/shared-stamp" "$KIT_DIR/bases/.android-shared-base-prefix"
  fi
  printf '%s\n' "$prefix" > "$stage/stamp"
  mv -f -- "$stage/stamp" "$stamp"
)

if need android; then
  case "${EXACT_ANDROID_ABIS:-arm64-v8a}" in
    arm64-v8a) android_base=android-repack-base.apk ;;
    x86_64) android_base=android-x86_64-repack-base.apk ;;
    *) echo "EXACT_ANDROID_ABIS must be arm64-v8a or x86_64 for R2 repacks" >&2; exit 1 ;;
  esac
  fetch_mobile_base android "$android_base" base-AndroidManifest.xml android-base-extensions.json &
  pids+=("$!")
fi

if need ios; then
  fetch_mobile_base ios ios-repack-base.ipa ios-base-extensions.json &
  pids+=("$!")
fi

if need macos && [[ ! -d "$KIT_DIR/bases/TemplateBase.app" ]]; then
  (
    base=$(r2_slot_base macos bases)
    (curl -fsSL --retry 3 --connect-timeout 10 "$base/macos-repack-base.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR/bases") & p1=$!
    (curl -fsSL --max-time 5 "$base/macos-base-extensions.json" -o "$KIT_DIR/bases/macos-base-extensions.json" 2>/dev/null || echo '[]' > "$KIT_DIR/bases/macos-base-extensions.json") & p2=$!
    wait "$p1" "$p2"
  ) &
  pids+=("$!")
fi

if need linux && [[ ! -x "$KIT_DIR/bases/linux-repack-base/TemplateBase-linux" ]]; then
  (
    base=$(r2_slot_base linux bases)
    curl -fsSL --retry 2 --connect-timeout 8 "$base/linux-repack-base.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/bases" 2>/dev/null || true
    curl -fsSL --max-time 5 "$base/linux-base-extensions.json" -o "$KIT_DIR/bases/linux-base-extensions.json" 2>/dev/null || true
  ) &
  pids+=("$!")
fi

if need windows && [[ ! -s "$KIT_DIR/bases/windows-repack-base/TemplateBase-windows.exe" ]]; then
  (
    base=$(r2_slot_base windows bases)
    curl -fsSL --retry 2 --connect-timeout 8 "$base/windows-repack-base.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/bases" 2>/dev/null || true
    curl -fsSL --max-time 5 "$base/windows-base-extensions.json" -o "$KIT_DIR/bases/windows-base-extensions.json" 2>/dev/null || true
  ) &
  pids+=("$!")
fi

for pid in "${pids[@]}"; do wait "$pid"; done

# Unify the SDK realpath with setup.sh ($HOME/work/_temp/exact-sdk) so generated
# .exact/shells/Cargo.toml paths are byte-identical between fast OTA plans and fallback builds.
EXACT_CANONICAL="$HOME/work/_temp/exact-sdk"
if [[ -d "$KIT_DIR/sdk" && ! -L "$KIT_DIR/sdk" && ! -d "$EXACT_CANONICAL/.git" ]]; then
  mkdir -p "$HOME/work/_temp"
  rm -rf "$EXACT_CANONICAL"
  mv "$KIT_DIR/sdk" "$EXACT_CANONICAL"
  ln -sfn "$EXACT_CANONICAL" "$KIT_DIR/sdk"
fi
EXACT_EXPORT="$KIT_DIR/sdk"
[[ -d "$EXACT_CANONICAL" && ! -d "$EXACT_CANONICAL/.git" ]] && EXACT_EXPORT="$EXACT_CANONICAL"

# Apply idempotent, syntax-verified Exact SDK patches (web multi-touch, Apple repack,
# zero-Rust settleLock guard, and prebuilt exact-bake override).
if [[ -d "$KIT_DIR/sdk" ]]; then
  PATCH_ARGS=("$SCRIPT_DIR/patch-exact-sdk.mjs" "$KIT_DIR/sdk" --ios-base-extensions "$KIT_DIR/bases/ios-base-extensions.json")
  [[ -x "$KIT_DIR/tools/exact-bake" ]] || PATCH_ARGS+=(--no-verify-heads)
  if command -v bun >/dev/null 2>&1; then
    bun "${PATCH_ARGS[@]}"
  else
    node "${PATCH_ARGS[@]}"
  fi
fi

# Wire web tools & hermesc into standard Exact cache paths (fast symlinks)
mkdir -p "$HOME/.cache/exact" "$HOME/.cargo"
# Ensure Apple SDK stub swift-sdk.json + SDKSettings.json + SystemVersion.plist exist for crossSdk()/distributionToolchain()
mkdir -p "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices" \
         "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices"
[[ -f "$KIT_DIR/apple/ios/swift-sdk.json" ]] || \
  printf '{"targetTriples":{"arm64-apple-ios":{"sdkRootPath":"Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk","swiftResourcesPath":"swift"}}}\n' > "$KIT_DIR/apple/ios/swift-sdk.json"
[[ -f "$KIT_DIR/apple/macos/swift-sdk.json" ]] || \
  printf '{"targetTriples":{"arm64-apple-macosx":{"sdkRootPath":"Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk","swiftResourcesPath":"swift"}}}\n' > "$KIT_DIR/apple/macos/swift-sdk.json"
[[ -f "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/SDKSettings.json" ]] || \
  printf '{"Version":"27.1"}\n' > "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/SDKSettings.json"
[[ -f "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/SDKSettings.json" ]] || \
  printf '{"Version":"27.0"}\n' > "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/SDKSettings.json"
[[ -f "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices/SystemVersion.plist" ]] || \
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProductBuildVersion</key><string>24B75</string></dict></plist>\n' > "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices/SystemVersion.plist"
[[ -f "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices/SystemVersion.plist" ]] || \
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProductBuildVersion</key><string>26A340</string></dict></plist>\n' > "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices/SystemVersion.plist"
# exact-js-bake records its build-time CARGO_MANIFEST_DIR and CARGO_HOME/hermes-lean-sys; bind-mount/symlink both so tsc and hermesc resolve cleanly
if [[ ! -d /home/user/.local/share/exact-boat/sdk/node_modules ]]; then
  sudo mkdir -p /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
  sudo mount --bind "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || ln -sfn "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
fi
if [[ ! -e "$HOME/work/_temp/exact-sdk" ]]; then
  mkdir -p "$HOME/work/_temp"
  ln -sfn "$KIT_DIR/sdk" "$HOME/work/_temp/exact-sdk"
fi
if [[ -d "$KIT_DIR/hermes" && ! -d /home/user/.local/share/exact-boat/cargo/hermes-lean-sys ]]; then
  sudo mkdir -p /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
  sudo mount --bind "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || ln -sfn "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
fi
if [[ -d "$KIT_DIR/web-tools/tools" ]]; then
  ln -sfn "$KIT_DIR/web-tools/tools" "$HOME/.cache/exact/tools"
elif [[ -d "$KIT_DIR/web-tools/x86_64-unknown-linux-gnu" ]]; then
  ln -sfn "$KIT_DIR/web-tools" "$HOME/.cache/exact/tools"
fi
if [[ -d "$KIT_DIR/web-tools/binaryen" ]]; then
  ln -sfn "$KIT_DIR/web-tools/binaryen" "$HOME/.cache/exact/binaryen"
fi
if [[ -d "$KIT_DIR/hermes" ]]; then
  ln -sfn "$KIT_DIR/hermes" "$HOME/.cargo/hermes-lean-sys"
fi
if [[ -n "${BOAT_ID:-${BOX_ID:-}}" ]]; then
  # GitHub's prebuilt baker resolves some tools and JS dependencies from its
  # build-time directories. Retain those names on a fresh Boat VM too.
  for relative in work/_temp/exact-sdk .cargo/hermes-lean-sys; do
    kit_path="$HOME/$relative"
    destination="/home/runner/$relative"
    if [[ -e "$kit_path" && ! -e "$destination" && ! -L "$destination" ]]; then
      sudo -n mkdir -p "$(dirname "$destination")"
      sudo -n ln -s -T "$kit_path" "$destination" || [[ $(readlink "$destination") == "$kit_path" ]]
    fi
  done
fi

EXACT_REF=$(cat "$KIT_DIR/EXACT_REF" 2>/dev/null || echo "")
# Expose prebuilt baker tools for Exact's OTA publisher (updates.mjs) so zero Rust is needed for OTA checks either
if [[ -n "$EXACT_REF" && -x "$KIT_DIR/tools/exact-bake" && -x "$KIT_DIR/tools/exact-js-bake" ]]; then
  mkdir -p "$HOME/.cache/exact/ota-tools/$EXACT_REF"
  ln -sfn "$KIT_DIR/tools/exact-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-bake"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-js-bake"
fi
HERMES_DIR=$(dirname "$(find "$KIT_DIR/hermes" -type f -name hermesc -print -quit 2>/dev/null || true)" 2>/dev/null || true)
# hermesc is inside <bundle>/bin/hermesc -> HERMES_LEAN_SYS_DIR is <bundle>
if [[ -n "$HERMES_DIR" && "$(basename "$HERMES_DIR")" == bin ]]; then
  HERMES_DIR=$(dirname "$HERMES_DIR")
fi

CARGO_DIR_EXPORT="$KIT_DIR/target"
GAME_CACHE_READY=0
if [[ -f "$KIT_DIR/.game-web-ready" && -d "$HOME/.cache/exact-native/cargo" ]]; then
  CARGO_DIR_EXPORT="$HOME/.cache/exact-native/cargo"
  GAME_CACHE_READY=1
fi

# Linked Apple repacks look for the prebuilt baker in Cargo's host-dev directory.
if [[ -x "$KIT_DIR/tools/exact-js-bake" && ! -x "$CARGO_DIR_EXPORT/host-dev/exact-js-bake" ]]; then
  mkdir -p "$CARGO_DIR_EXPORT/host-dev"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$CARGO_DIR_EXPORT/host-dev/exact-js-bake"
fi

# Export for GitHub Actions and/or eval in shell
if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    echo "EXACT=$EXACT_EXPORT"
    echo "EXACT_REF=$EXACT_REF"
    echo "EXACT_R2_COMMON_PREFIX=$common_prefix"
    echo "EXACT_R2_KIT=$KIT_DIR"
    echo "EXACT_BAKE_TOOL=$KIT_DIR/tools/exact-js-bake"
    echo "EXACT_GRAPH_TOOL=$KIT_DIR/tools/exact-bake"
    echo "EXACT_OTA_TOOLS_READY=1"
    echo "EXACT_REPACK_NO_RUST=1"
    if [[ -x "$KIT_DIR/tools/exact-filesystem" ]]; then echo "EXACT_FS_TOOL=$KIT_DIR/tools/exact-filesystem"; fi
    echo "EXACT_APPLE_ROOT=$KIT_DIR/apple"
    echo "CARGO_TARGET_DIR=$CARGO_DIR_EXPORT"
    if [[ "$GAME_CACHE_READY" == 1 ]]; then
      echo "CARGO_BUILD_BUILD_DIR=$CARGO_DIR_EXPORT"
      echo "EXACT_GAME_CACHE_READY=1"
    fi
    if [[ -n "$HERMES_DIR" ]]; then echo "HERMES_LEAN_SYS_DIR=$HERMES_DIR"; fi
  } >> "$GITHUB_ENV"
fi

if [[ -n "${GITHUB_PATH:-}" ]]; then
  {
    echo "$KIT_DIR/apple/bin"
    echo "$KIT_DIR/tools"
    if [[ "$GAME_CACHE_READY" == 1 && -d "$HOME/.cargo/bin" ]]; then echo "$HOME/.cargo/bin"; fi
  } >> "$GITHUB_PATH"
fi

cat > "$KIT_DIR/env.sh" <<EOF
export EXACT="$EXACT_EXPORT"
export EXACT_REF="$EXACT_REF"
export EXACT_R2_COMMON_PREFIX="$common_prefix"
export EXACT_R2_KIT="$KIT_DIR"
export EXACT_BAKE_TOOL="$KIT_DIR/tools/exact-js-bake"
export EXACT_GRAPH_TOOL="$KIT_DIR/tools/exact-bake"
export EXACT_OTA_TOOLS_READY=1
export EXACT_REPACK_NO_RUST=1
${KIT_DIR:+export EXACT_FS_TOOL="$KIT_DIR/tools/exact-filesystem"}
export EXACT_APPLE_ROOT="$KIT_DIR/apple"
export CARGO_TARGET_DIR="$CARGO_DIR_EXPORT"
${HERMES_DIR:+export HERMES_LEAN_SYS_DIR="$HERMES_DIR"}
export PATH="$KIT_DIR/apple/bin:$KIT_DIR/tools:$(if [[ "$GAME_CACHE_READY" == 1 ]]; then printf '%s:' "$HOME/.cargo/bin"; fi)\$PATH"
EOF
if [[ "$GAME_CACHE_READY" == 1 ]]; then
  printf 'export CARGO_BUILD_BUILD_DIR="%s"\nexport EXACT_GAME_CACHE_READY=1\n' "$CARGO_DIR_EXPORT" >> "$KIT_DIR/env.sh"
fi

echo "R2 kit ready at $KIT_DIR (EXACT_REF=${EXACT_REF:0:10})"
