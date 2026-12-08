#!/usr/bin/env bash
# Shared helpers for deploy-all.sh and deploy-fallback.sh.
kv() { awk -F= -v k="$1" '$1==k {print substr($0, length(k)+2)}' "$2" | tail -n 1 || true; }
load_env() { local l; while IFS= read -r l || [[ -n "$l" ]]; do [[ "$l" == *=* ]] || continue; export "${l%%=*}=${l#*=}"; done < "$1"; }

report_platform() {
  local plat=$1 url=${2:-} status=$3 mode=${4:-build}
  [[ "$EVENT_NAME" == push ]] || return 0
  if [[ "$status" == done ]]; then
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode"
    echo "done" > "$STATUS_DIR/$plat.reported"
  else
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode" || true
    [[ "$status" != error ]] || echo "error" > "$STATUS_DIR/$plat.reported"
  fi
}

ensure_macos_frameworks() {
  [[ "$1" == macos ]] || return 0
  [[ ! -f macos/modules/Updates.swift || -d macos/modules/Sparkle.xcframework ]] || bun --no-env-file "$ci_dir/sparkle.mjs" ensure-xcframework macos/modules >/dev/null
  if [[ -f macos/modules/DesktopIosInstaller.swift && ! -d macos/modules/DesktopSigningEngine.xcframework && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
    local dl; dl=$(mktemp -d "$RUNNER_TEMP/xcfw.XXXXXX")
    gh release download desktop-signing-engine-v1 -p DesktopSigningEngine.xcframework.tar.gz -D "$dl" -R "$GITHUB_REPOSITORY" --clobber >/dev/null 2>&1 && tar -xzf "$dl/DesktopSigningEngine.xcframework.tar.gz" -C macos/modules || true
    rm -rf "$dl"
  fi
}

check_appdrop_superseded() {
  local plat=$1 url=$2 expected_pkg=$3 notice=$4 meta ver="" bundle="" label="" newer
  [[ "$EVENT_NAME" == push && "$plat" =~ ^(android|ios|macos)$ && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" && "$url" =~ ^https://appdrop\.app/d/[A-Za-z0-9]+$ && -n "$expected_pkg" ]] || return 1
  meta=$(curl -fsS --max-time 10 "https://appdrop.app/api/drops/${url##*/}" 2>/dev/null || true)
  { IFS= read -r ver; IFS= read -r bundle; IFS= read -r label; } < <(jq -r '(if (.version|type)=="string" and (.version|test("^[1-9][0-9]{0,9}$")) then .version else "" end), (.bundleId // ""), (.label // "")' <<< "$meta" 2>/dev/null || true) || true
  if [[ -n "$ver" && "$bundle" == "$expected_pkg" ]] && (( ver > EXACT_BUILD_NUMBER )) && \
     newer=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$ver" "$expected_pkg" "$bundle" "$plat" "$label" 2>/dev/null) && [[ "$newer" =~ ^[1-9][0-9]*$ ]]; then
    printf '::notice::%s\n' "${notice//\{NEWER\}/$newer}"; echo "superseded" > "$STATUS_DIR/$plat.reported"; return 0
  fi
  return 1
}

publish_and_seed() {
  local plat=$1 summary=${2:-"$STATUS_DIR/summary-$1.md"} json="$RUNNER_TEMP/installer-$1.json" url post_url="" post_pkg="" pid_env="" pid_seed="" rc_env=0 rc_seed=0
  bash "$ci_dir/native.sh" publish "$plat"
  if jq -e '.superseded == true' "$json" >/dev/null 2>&1; then
    echo "$plat: superseded by a newer verified main deployment; leaving live deployment status untouched."; echo "superseded" > "$STATUS_DIR/$plat.reported"; return 0
  fi
  { IFS= read -r post_url; IFS= read -r post_pkg; } < <(jq -r '(.url // ""), (.packageId // "")' "$json" 2>/dev/null || true) || true
  check_appdrop_superseded "$plat" "$post_url" "$post_pkg" "$plat build #${EXACT_BUILD_NUMBER} was superseded by build #{NEWER} after upload; skipping stale installer/OTA write." && return 0
  if jq -e '.notarizationPending == true' "$json" >/dev/null; then
    printf 'macOS package is ready for signing and notarization.\n' >> "$summary"
  else
    url=$(jq -er .url "$json"); printf '%s\n' "$url" > "$STATUS_DIR/$plat.url"; printf '[Install %s](%s)\n' "$plat" "$url" >> "$summary"
    (source "$ci_dir/convex-env.sh" && convex_env set "EXACT_INSTALL_$(tr '[:lower:]' '[:upper:]' <<< "$plat")" < "$json") & pid_env=$!
  fi
  if [[ "$IS_GAME" != true && "$plat" != windows ]]; then
    ! declare -F ensure_mac_ios_ota_tools >/dev/null || ensure_mac_ios_ota_tools
    bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" seed "$plat" & pid_seed=$!
  fi
  [[ -z "$pid_env" ]] || { wait "$pid_env" || rc_env=$?; }
  [[ -z "$pid_seed" ]] || { wait "$pid_seed" || rc_seed=$?; }
  (( rc_env == 0 )) || return "$rc_env"; (( rc_seed == 0 )) || return "$rc_seed"
}
