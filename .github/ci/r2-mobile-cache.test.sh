#!/usr/bin/env bash
set -euo pipefail
ci_dir=$(cd "$(dirname "$0")" && pwd)
test_dir=$(mktemp -d)
trap 'rm -rf -- "$test_dir"' EXIT
KIT_DIR="$test_dir/kit" R2_BASE=fixture common_ref=exact-ref
mkdir -p "$KIT_DIR/bases" "$test_dir/remote/versions/android/v1" "$test_dir/remote/versions/ios/v1"
for file in android-repack-base.apk android-x86_64-repack-base.apk android-base-compat.json android-x86_64-base-compat.json base-AndroidManifest.xml android-base-extensions.json; do
  printf '%s\n' "$file" > "$test_dir/remote/versions/android/v1/$file"
done
printf 'ios\n' > "$test_dir/remote/versions/ios/v1/ios-repack-base.ipa"
printf 'ios extensions\n' > "$test_dir/remote/versions/ios/v1/ios-base-extensions.json"
printf '{"ref":"exact-ref","prefix":"versions/android/v1","splitBake":true}' > "$test_dir/android.json"
printf '{"ref":"exact-ref","prefix":"versions/ios/v1"}' > "$test_dir/ios.json"
curl() { local url=${@: -1}; cat "$test_dir/${url##*/}"; }
fetch_stream() { local relative=${1#fixture/}; cp "$test_dir/remote/$relative" "$2"; }
eval "$(sed -n '/^fetch_mobile_base() (/,/^)/p' "$ci_dir/r2-kit.sh")"
load_arm() { EXACT_ANDROID_ABIS=arm64-v8a fetch_mobile_base android android-repack-base.apk base-AndroidManifest.xml android-base-extensions.json; }
load_x86() { EXACT_ANDROID_ABIS=x86_64 fetch_mobile_base android android-x86_64-repack-base.apk base-AndroidManifest.xml android-base-extensions.json; }
load_arm
load_x86
for file in android-base-compat.json android-x86_64-base-compat.json android-repack-base.apk android-x86_64-repack-base.apk base-AndroidManifest.xml android-base-extensions.json .android-base-prefix .android-x86_64-base-prefix; do test -s "$KIT_DIR/bases/$file"; done
# A pointer advance and rollback must refresh the shared files even if an old ABI stamp survives.
cp -R "$test_dir/remote/versions/android/v1" "$test_dir/remote/versions/android/v2"
printf "v2 manifest\n" > "$test_dir/remote/versions/android/v2/base-AndroidManifest.xml"
printf '{"ref":"exact-ref","prefix":"versions/android/v2","splitBake":true}' > "$test_dir/android.json"
load_x86
test "$(cat "$KIT_DIR/bases/base-AndroidManifest.xml")" = "v2 manifest"
printf '{"ref":"exact-ref","prefix":"versions/android/v1","splitBake":true}' > "$test_dir/android.json"
load_arm
test "$(cat "$KIT_DIR/bases/base-AndroidManifest.xml")" = "base-AndroidManifest.xml"
# A warmed arm cache should not fetch or lose either variant after switching back.
rm -rf "$test_dir/remote/versions/android/v1"
load_arm
test -s "$KIT_DIR/bases/android-x86_64-base-compat.json"
EXACT_ANDROID_ABIS=x86_64 fetch_mobile_base ios ios-repack-base.ipa ios-base-extensions.json
test -s "$KIT_DIR/bases/.ios-base-prefix"
# A legacy pointer lacks x86 support; it must not disturb the valid arm files.
printf '{"ref":"exact-ref","prefix":"versions/android/v1"}' > "$test_dir/android.json"
if load_x86; then echo 'legacy pointer incorrectly accepted x86' >&2; exit 1; fi
test -s "$KIT_DIR/bases/android-base-compat.json"
test -s "$KIT_DIR/bases/android-repack-base.apk"
test -s "$KIT_DIR/bases/base-AndroidManifest.xml"
test -s "$KIT_DIR/bases/android-base-extensions.json"
load_arm
echo 'Mobile cache ABI switch and legacy pointer checks passed.'
