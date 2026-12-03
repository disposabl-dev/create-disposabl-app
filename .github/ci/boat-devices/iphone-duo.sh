#!/usr/bin/env bash
set -euo pipefail

state=${1:?Expected device state directory}
action=${2:?Expected start, status, or sim}
shift 2
bundle=$(cd "$(dirname "$0")" && pwd)
export AGENT_SIM_HOME="$state/agent-sim" AGENT_SIM_SCRIPTS="$bundle/agent-sim/scripts"
export XDG_DATA_HOME="$state/data"
export X86SIM_DH="$XDG_DATA_HOME/x86sim"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
export X86SIM_VERSION=0.5.2 RUNTIME_BUILD=24B91016s
export DEVICE=disposabl-duo MODEL='iPhone Duo'
export A64_DPREFIX="/var/tmp/disposabl-ios-$(id -u)" LP_NUM_THREADS=2
sim="$bundle/agent-sim/bin/agent-sim"
phone="$AGENT_SIM_SCRIPTS/phone.sh"

case "$action" in
  status) exec bash "$phone" status "$DEVICE" ;;
  sim) exec "$sim" --device "$DEVICE" "$@" ;;
  start) ;;
  *) echo 'Usage: disposabl-device iphone-duo start|status|sim' >&2; exit 2 ;;
esac

mkdir -p "$state"
exec 9>"$state/start.lock"
flock 9
if [[ ! -f "$state/.prepared" ]]; then
  bash "$AGENT_SIM_SCRIPTS/setup-vm.sh"
  touch "$state/.prepared"
fi
# Reuse the same phone if this VM was retained by Boat.
if ! systemctl --user is-active --quiet "agent-sim-phone-$DEVICE"; then
  bash "$phone" start "$DEVICE"
fi
TIMEOUT=240 bash "$phone" wait "$DEVICE"
