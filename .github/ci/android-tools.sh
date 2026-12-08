#!/usr/bin/env bash
# Install or locate the highest stable Android SDK Build Tools version.
set -euo pipefail
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK root}"
case "${1:-path}" in
  install)
    sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
    [[ -x "$sdk" ]] || { echo "Missing sdkmanager: $sdk" >&2; exit 1; }
    version=$("$sdk" --sdk_root="$ANDROID_HOME" --list | awk '$1 ~ /^build-tools[;\/][0-9]+\.[0-9]+\.[0-9]+$/ { sub(/^build-tools[;\/]/, "", $1); print $1 }' | sort -Vu | tail -n 1)
    [[ -n "$version" ]] || { echo 'No stable Android Build Tools found in SDK repository' >&2; exit 1; }
    "$sdk" --sdk_root="$ANDROID_HOME" "build-tools;$version" >&2 ;;
  path)
    version=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; 2>/dev/null | awk '/^[0-9]+\.[0-9]+\.[0-9]+$/' | sort -V | tail -n 1) ;;
  *) echo "Usage: $0 [install|path]" >&2; exit 2 ;;
esac
[[ -n "$version" && -x "$ANDROID_HOME/build-tools/$version/apksigner" ]] || { echo "Missing apksigner in Build Tools ${version:-none}" >&2; exit 1; }
printf '%s\n' "$ANDROID_HOME/build-tools/$version/apksigner"
