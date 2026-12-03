#!/usr/bin/env bash
set -euo pipefail

state=${1:?Expected device state directory}
action=${2:?Expected start, status, or adb}
shift 2
bundle=$(cd "$(dirname "$0")" && pwd)
export ANDROID_HOME="$state/sdk" ANDROID_SDK_ROOT="$state/sdk"
export ANDROID_USER_HOME="$state/user" ANDROID_AVD_HOME="$state/avd"
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export PATH="$JAVA_HOME/bin:$PATH"
image='system-images;android-36;default;x86_64'
name=disposabl_android
serial=emulator-5558
adb="$ANDROID_HOME/platform-tools/adb"

ready() {
  [[ -x "$adb" ]] &&
    [[ $(timeout 5 "$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]] &&
    timeout 5 "$adb" -s "$serial" shell cmd package path android 2>/dev/null | grep -q '^package:'
}

case "$action" in
  status) ready && echo "$serial ready"; exit ;;
  adb) exec "$adb" -s "$serial" "$@" ;;
  start) ;;
  *) echo 'Usage: disposabl-device android start|status|adb' >&2; exit 2 ;;
esac

[[ -r /dev/kvm && -w /dev/kvm ]] || { echo 'Android requires an accessible /dev/kvm.' >&2; exit 1; }
mkdir -p "$state"
exec 9>"$state/start.lock"
flock 9
if ready; then exit 0; fi

tools="$ANDROID_HOME/cmdline-tools/latest"
if [[ ! -x "$JAVA_HOME/bin/java" ]] || ! command -v unzip >/dev/null; then
  sudo -n apt-get -qq update
  sudo -n apt-get -yqq install --no-install-recommends openjdk-21-jdk-headless unzip
fi
if [[ ! -x "$tools/bin/sdkmanager" ]]; then
  stage=$(mktemp -d "$state/tools.XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  curl -fsSL --retry 3 'https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip' -o "$stage/tools.zip"
  printf '%s  %s\n' e025545c62a8e64c7559119566a569fb1dec5f60 "$stage/tools.zip" | sha1sum -c -
  unzip -q "$stage/tools.zip" -d "$stage"
  mkdir -p "$(dirname "$tools")"
  mv -T "$stage/cmdline-tools" "$tools"
fi
if [[ ! -x "$adb" || ! -x "$ANDROID_HOME/emulator/emulator" || ! -s "$ANDROID_HOME/system-images/android-36/default/x86_64/system.img" ]]; then
  (set +o pipefail; yes | "$tools/bin/sdkmanager" --sdk_root="$ANDROID_HOME" --licenses >/dev/null)
  "$tools/bin/sdkmanager" --sdk_root="$ANDROID_HOME" 'platform-tools' 'emulator' "$image"
fi
mkdir -p "$ANDROID_AVD_HOME/$name.avd"
if [[ ! -f "$ANDROID_AVD_HOME/$name.avd/config.ini" ]]; then
  install -m 600 "$bundle/android.ini" "$ANDROID_AVD_HOME/$name.avd/config.ini"
fi
printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-36\n' "$ANDROID_AVD_HOME/$name.avd" > "$ANDROID_AVD_HOME/$name.ini"

if ! ps -p "$(cat "$state/emulator.pid" 2>/dev/null || true)" -o args= 2>/dev/null | grep -Eq -- "(@$name|-avd $name)( |$)"; then
  nohup "$ANDROID_HOME/emulator/emulator" "@$name" -port 5558 -no-window -no-audio -no-boot-anim -no-snapshot \
    </dev/null >"$state/emulator.log" 2>&1 9>&- &
  echo "$!" > "$state/emulator.pid"
fi
for ((attempt = 0; attempt < 120; attempt++)); do
  if ready; then echo "$serial ready"; exit 0; fi
  if ! kill -0 "$(cat "$state/emulator.pid")" 2>/dev/null; then break; fi
  sleep 2
done
echo "Android did not become ready. See $state/emulator.log." >&2
exit 1
