#!/usr/bin/env bash
# Manages versioned Cloudflare R2 caches and enforces strict per-platform retention (default: keep 2 versions).
# Usage: bash .github/ci/r2-prune.sh <slot <slot> [keep=2]|all [--migrate] [keep=2]>
set -euo pipefail
CMD=${1:?Expected slot|all}; shift || true
: "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
R2_PREFIX=${R2_PREFIX:-v2}
KNOWN_SLOTS=(common android ios macos linux windows macos-cache-ios macos-cache-macos game-web game-android game-ios game-macos game-linux game-windows macos-game-cache-ios macos-game-cache-macos)

r2_rclone() {
  RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone "$@"
}
is_known_slot() { [[ " ${KNOWN_SLOTS[*]} " == *" $1 "* ]]; }
read_active_version() { r2_rclone cat "r2:${R2_BUCKET}/${R2_PREFIX}/current/${1}.json" 2>/dev/null | jq -r '.version // empty' 2>/dev/null || true; }

prune_slot() {
  local slot=$1 keep=${2:-2} active versions_raw kept=() to_delete=() v
  [[ "$keep" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid keep count: $keep" >&2; exit 2; }
  active=$(read_active_version "$slot")
  versions_raw=$(r2_rclone lsf --dirs-only "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}" 2>/dev/null | sed 's:/$::' | sort -r || true)
  [[ -n "$versions_raw" ]] || { echo "r2-prune: ${slot}: no versioned directories yet"; return 0; }
  [[ -n "$active" ]] && grep -Fxq "$active" <<< "$versions_raw" && kept+=("$active")
  while IFS= read -r v; do
    [[ -n "$v" && "$v" != "$active" ]] || continue
    if (( ${#kept[@]} < keep )); then kept+=("$v"); else to_delete+=("$v"); fi
  done <<< "$versions_raw"
  echo "r2-prune: ${slot}: keeping ${#kept[@]}/${keep} (${kept[*]:-none}), pruning ${#to_delete[@]}"
  for v in ${to_delete[@]+"${to_delete[@]}"}; do
    echo "  purging ${R2_PREFIX}/versions/${slot}/${v}"
    r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}/${v}"
  done
}

migrate_legacy_slot() {
  local slot=$1 files=() src="" ref="legacy" ver f tmp
  [[ -z "$(read_active_version "$slot")" ]] || return 0
  case "$slot" in
    common)  files=(repack-kit-common.tar.zst web-tools.tar.zst) ;;
    android) src="bases/" files=(android-repack-base.apk base-AndroidManifest.xml android-base-extensions.json) ;;
    ios)     src="bases/" files=(ios-repack-base.ipa ios-base-extensions.json) ;;
    macos)   src="bases/" files=(macos-repack-base.tar.zst macos-base-extensions.json) ;;
    linux)   src="bases/" files=(linux-repack-base.tar.zst) ;;
    windows) src="bases/" files=(windows-repack-base.tar.zst) ;;
    macos-cache-ios|macos-cache-macos)
      files=("${slot}.tar.zst" "${slot}.ref")
      ref=$(r2_rclone cat "r2:${R2_BUCKET}/${R2_PREFIX}/${slot}.ref" 2>/dev/null | tr -d '[:space:]' || echo "legacy") ;;
    *) return 0 ;;
  esac
  r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}/${src}${files[0]}" 2>/dev/null | grep -q . || return 0
  ver="$(date -u +%Y%m%d%H%M%S)-${ref:0:10}"
  echo "r2-prune: migrating legacy ${slot} -> ${R2_PREFIX}/versions/${slot}/${ver}"
  for f in "${files[@]}"; do
    if r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}/${src}${f}" 2>/dev/null | grep -q .; then
      r2_rclone copyto --s3-disable-checksum "r2:${R2_BUCKET}/${R2_PREFIX}/${src}${f}" "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}/${ver}/${f}"
    fi
  done
  tmp=$(mktemp)
  jq -n --arg slot "$slot" --arg ver "$ver" --arg ref "$ref" --arg prefix "versions/${slot}/${ver}" '{slot:$slot,version:$ver,ref:$ref,prefix:$prefix}' > "$tmp"
  r2_rclone copyto --s3-disable-checksum "$tmp" "r2:${R2_BUCKET}/${R2_PREFIX}/current/${slot}.json"
  rm -f "$tmp"
  for f in "${files[@]}"; do r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/${src}${f}" 2>/dev/null || true; done
}

delete_if_migrated() {
  local target_slot=$1 path=$2
  if [[ "$target_slot" == "__unknown__" || -n "$(read_active_version "$target_slot")" ]]; then
    echo "  deleting legacy file: ${R2_PREFIX}/${path}"
    r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/${path}"
  fi
}

cleanup_legacy_and_orphans() {
  echo "r2-prune: auditing bucket root and ${R2_PREFIX}/ for stale/unreferenced objects..."
  local entry clean slot bf ts
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue; clean="${entry%/}"
    [[ "$clean" != "$R2_PREFIX" ]] || continue
    if [[ "$entry" == */ ]]; then echo "  purging stale top-level prefix: ${clean}/"; r2_rclone purge "r2:${R2_BUCKET}/${clean}"
    else echo "  deleting stale top-level file: ${clean}"; r2_rclone deletefile "r2:${R2_BUCKET}/${clean}"; fi
  done < <(r2_rclone lsf "r2:${R2_BUCKET}" 2>/dev/null || true)

  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue; slot="${entry%/}"
    is_known_slot "$slot" || { echo "  purging unknown slot directory: ${R2_PREFIX}/versions/${slot}/"; r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}"; }
  done < <(r2_rclone lsf --dirs-only "r2:${R2_BUCKET}/${R2_PREFIX}/versions" 2>/dev/null || true)

  while IFS= read -r entry; do
    [[ -n "$entry" && ! "$entry" =~ ^boat-(devices|exact-dev|disposabl-dev-environment)\.json$ ]] || continue
    [[ "$entry" == *.json ]] && is_known_slot "${entry%.json}" || { echo "  deleting unknown pointer file: ${R2_PREFIX}/current/${entry}"; r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/current/${entry}"; }
  done < <(r2_rclone lsf --files-only "r2:${R2_BUCKET}/${R2_PREFIX}/current" 2>/dev/null || true)

  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue; clean="${entry%/}"
    [[ "$clean" != current && "$clean" != versions ]] || continue
    if [[ "$clean" == bases && "$entry" == */ ]]; then
      while IFS= read -r bf; do
        [[ -n "$bf" ]] || continue
        case "$bf" in
          android-*|base-AndroidManifest.xml) ts=android ;; ios-*) ts=ios ;; macos-*) ts=macos ;; linux-*) ts=linux ;; windows-*) ts=windows ;; *) ts=__unknown__ ;;
        esac
        delete_if_migrated "$ts" "bases/${bf}"
      done < <(r2_rclone lsf --files-only "r2:${R2_BUCKET}/${R2_PREFIX}/bases" 2>/dev/null || true)
    elif [[ "$entry" == */ ]]; then
      echo "  purging stale prefix under ${R2_PREFIX}/: ${clean}/"
      r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/${clean}"
    else
      case "$clean" in
        repack-kit-common.tar.zst|web-tools.tar.zst) ts=common ;; macos-cache-ios.*) ts=macos-cache-ios ;; macos-cache-macos.*) ts=macos-cache-macos ;; *) ts=__unknown__ ;;
      esac
      delete_if_migrated "$ts" "$clean"
    fi
  done < <(r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}" 2>/dev/null || true)
}

case "$CMD" in
  slot) prune_slot "${1:?Expected slot name}" "${2:-2}" ;;
  all)
    MIGRATE=0 KEEP=2
    while (( $# )); do case "$1" in --migrate) MIGRATE=1 ;; *) KEEP=$1 ;; esac; shift; done
    echo "=== R2 bucket size BEFORE prune ==="; r2_rclone size "r2:${R2_BUCKET}" || true
    if (( MIGRATE )); then for s in "${KNOWN_SLOTS[@]}"; do migrate_legacy_slot "$s"; done; fi
    for s in "${KNOWN_SLOTS[@]}"; do prune_slot "$s" "$KEEP"; done
    cleanup_legacy_and_orphans
    echo "=== R2 bucket size AFTER prune ==="; r2_rclone size "r2:${R2_BUCKET}" || true
    echo "=== Remaining R2 objects ==="; r2_rclone lsf -R --files-only "r2:${R2_BUCKET}" | sort || true ;;
  *) echo "Usage: r2-prune.sh <slot <slot> [keep]|all [--migrate] [keep]>" >&2; exit 2 ;;
esac
