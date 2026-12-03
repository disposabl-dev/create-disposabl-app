#!/usr/bin/env bash
# Assemble an empty device profile and the redistributable launcher files.
set -euo pipefail

slot=${1:?Expected device-android or device-iphone-duo}
archive=${2:?Expected output archive}
script_dir=$(cd "$(dirname "$0")" && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/bundle"
case "$slot" in
  device-android)
    install -m 755 "$script_dir/boat-devices/android.sh" "$stage/bundle/run.sh"
    install -m 644 "$script_dir/boat-devices/android.ini" "$stage/bundle/android.ini"
    ;;
  device-iphone-duo)
    install -m 755 "$script_dir/boat-devices/iphone-duo.sh" "$stage/bundle/run.sh"
    curl -fsSL --retry 3 --max-time 60 \
      'https://github.com/Developing-Gamer/agent-sim/releases/download/v0.1.0/agent-sim-x86_64-linux.tar.gz' -o "$stage/agent-sim.tar.gz"
    printf '%s  %s\n' 7417da971cc120250caca7ca611fe7540e923bb0a3a0ce595b99d01e5a7f7359 "$stage/agent-sim.tar.gz" | sha256sum -c -
    mkdir "$stage/bundle/agent-sim"
    tar -xzf "$stage/agent-sim.tar.gz" --no-same-owner --strip-components=1 -C "$stage/bundle/agent-sim"
    test -x "$stage/bundle/agent-sim/bin/agent-sim"
    test -s "$stage/bundle/agent-sim/LICENSE"
    bash -n "$stage/bundle/agent-sim/scripts/setup-vm.sh"
    bash -n "$stage/bundle/agent-sim/scripts/phone.sh"
    ;;
  *) echo "Unknown device cache: $slot" >&2; exit 2 ;;
esac

bash -n "$stage/bundle/run.sh"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - -C "$stage/bundle" . | zstd -T0 -3 -o "$archive"
