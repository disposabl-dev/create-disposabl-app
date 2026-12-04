#!/usr/bin/env bash
# The repacker extracts and re-signs the APK, so these ABI-specific inputs do not
# need to retain the combined APK's signature. Preserve all non-native entries.
set -euo pipefail
input=${1:?Expected combined APK}
out_dir=${2:?Expected output directory}
mkdir -p "$out_dir"
cp "$input" "$out_dir/android-repack-base.apk"
cp "$input" "$out_dir/android-x86_64-repack-base.apk"
zip -dq "$out_dir/android-repack-base.apk" 'lib/x86_64/*'
zip -dq "$out_dir/android-x86_64-repack-base.apk" 'lib/arm64-v8a/*'
unzip -tq "$out_dir/android-repack-base.apk" >/dev/null
unzip -tq "$out_dir/android-x86_64-repack-base.apk" >/dev/null
