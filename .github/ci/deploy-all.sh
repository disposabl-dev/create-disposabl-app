#!/usr/bin/env bash
# Single-runner orchestrator for all enabled Disposabl platforms (web/api/mcp + android/ios/macos/linux/windows).
set -euo pipefail
ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}; cd "$root"
: "${RUNNER_TEMP:?}"
WEB=${WEB:?} NATIVE_JSON=${NATIVE_JSON:-'[]'} EVENT_NAME=${GITHUB_EVENT_NAME:?}
STATUS_DIR="$RUNNER_TEMP/deploy-status"; mkdir -p "$STATUS_DIR"
source "$ci_dir/deploy-common.sh"

NATIVE_PLATFORMS=() WORKTREES=() DEFERRED_FALLBACKS_READY=0 pid_web_start="" pids_native_start=()
has_plat() { local p; for p in "$@"; do [[ " ${NATIVE_PLATFORMS[*]:-} " == *" $p "* ]] && return 0; done; return 1; }
wait_for_start_reports() { local p; [[ -z "$pid_web_start" ]] || wait "$pid_web_start" || true; for p in ${pids_native_start[@]+"${pids_native_start[@]}"}; do wait "$p" || true; done; pid_web_start="" pids_native_start=(); }
finalize_unreported_errors() {
  wait_for_start_reports
  local plat mode site
  for plat in web ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    [[ -f "$STATUS_DIR/$plat.reported" ]] && continue
    [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 && "${DEFERRED_FALLBACKS_READY:-0}" == 1 && "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || true)" == fallback ]] && continue
    mode="" site=""
    if [[ -f "$STATUS_DIR/$plat-plan.out" && "$(kv mode "$STATUS_DIR/$plat-plan.out")" == update ]]; then mode=update
    elif [[ -f "$STATUS_DIR/$plat.started" ]]; then mode=$(cat "$STATUS_DIR/$plat.started" 2>/dev/null || echo build); fi
    [[ -n "$mode" ]] || continue
    [[ "$plat" == web ]] && site=$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)
    report_platform "$plat" "$site" error "$mode"
  done
}
cleanup_on_exit() {
  finalize_unreported_errors
  local wt; for wt in ${WORKTREES[@]+"${WORKTREES[@]}"}; do git -C "$root" worktree remove --force "$wt" >/dev/null 2>&1 || rm -rf "$wt" || true; done
  git -C "$root" worktree prune >/dev/null 2>&1 || true
}
trap cleanup_on_exit EXIT

[[ "$EVENT_NAME" != push ]] || mapfile -t NATIVE_PLATFORMS < <(jq -r '.[]' <<< "$NATIVE_JSON")
IS_PR=false;      [[ "$EVENT_NAME" == pull_request ]] && IS_PR=true
IS_GAME=false;    [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && IS_GAME=true
export EXACT_GAME_APP=$([[ "$IS_GAME" == true ]] && echo 1 || echo 0)
RUN_WEB=false;    [[ "$EVENT_NAME" == push || "$WEB" == true ]] && RUN_WEB=true
RUN_NATIVE=false; (( ${#NATIVE_PLATFORMS[@]} > 0 )) && RUN_NATIVE=true

# 1. Pull compact R2 kit + backend deps/Convex origins + appdrop CLI + building notice in parallel
pid_appdrop="" pid_pr_start="" pid_be_origins="" ORIGINS_ENV=""
if [[ "$RUN_NATIVE" == true ]] && has_plat android ios macos; then (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 & pid_appdrop=$!; fi
if [[ "$EVENT_NAME" == push && "$RUN_WEB" == true && "$WEB" == true ]]; then
  echo "build" > "$STATUS_DIR/web.started"; report_platform web '' building build & pid_web_start=$!
elif [[ "$IS_PR" == true && "${REPORT_PR:-false}" == true && -n "${REPORT_ORIGIN:-}" ]]; then
  PR_ORIGINS_FILE="$STATUS_DIR/pr-origins" bash "$ci_dir/report-pr.sh" >/dev/null 2>&1 & pid_pr_start=$!
fi
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true && ( "$RUN_WEB" == true || "$RUN_NATIVE" == true ) ]]; then
  if [[ "$RUN_NATIVE" == true ]]; then
    ORIGINS_ENV=$(mktemp "$RUNNER_TEMP/origins.XXXXXX"); chmod 600 "$ORIGINS_ENV"
    (cd "$root/packages/backend" && bun install --frozen-lockfile --silent && EXACT_BACKEND_DEPS_READY=1 GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins) &
  else (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) & fi
  pid_be_origins=$!
fi

KIT_READY=false
if [[ "${EXACT_FAST_REPACK:-1}" == 1 ]]; then
  targets=()
  if [[ "$IS_GAME" == true ]]; then
    if [[ "$WEB" == true ]]; then targets+=(web game-web); elif [[ "$RUN_NATIVE" == true ]]; then targets+=(web); fi
  else [[ "$WEB" == true ]] && targets+=(web); [[ "$RUN_NATIVE" == true ]] && targets+=(${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}); fi
  if (( ${#targets[@]} > 0 )); then
    if bash "$ci_dir/r2-kit.sh" "$(IFS=,; echo "${targets[*]}")"; then source "${RUNNER_TEMP}/exact-r2-kit/env.sh"; KIT_READY=true
    else echo "::notice::Fast R2 kit unavailable; falling back to setup.sh"; fi
  fi
fi
[[ -n "$pid_appdrop" ]] && wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]] && export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" || true
wait_for_start_reports
if [[ -n "$pid_pr_start" ]] && wait "$pid_pr_start" && [[ -s "$STATUS_DIR/pr-origins" ]]; then
  preview_origin=$(sort -u "$STATUS_DIR/pr-origins")
  [[ "$preview_origin" =~ ^https://[a-z0-9][a-z0-9-]{0,62}\.disposabl\.xyz$ ]] && export PREVIEW_PUBLIC_ORIGIN="$preview_origin" || true
fi

ensure_fallback_cache_meta() {
  [[ -n "${EXACT_CACHE_TAGS:-}" && -n "${FALLBACK_EXACT_REF:-}" ]] && return 0
  local meta; meta=$(gh api --paginate --slurp "repos/disposabl-dev/create-disposabl-app/releases?per_page=100" | jq -f "$ci_dir/cache-sets.jq" | jq -er 'first // error("No four-platform Exact cache has passed refresh")')
  export FALLBACK_EXACT_REF=$(jq -er '.exact' <<< "$meta") EXACT_CACHE_TAGS=$(jq -er '.tags | tojson' <<< "$meta")
}

if [[ "$KIT_READY" != true && ( "$WEB" == true || "$RUN_NATIVE" == true ) ]]; then
  ensure_fallback_cache_meta; FB_WEB_ENV="$RUNNER_TEMP/web-fb.env"; : > "$FB_WEB_ENV"
  EXACT_REF="$FALLBACK_EXACT_REF" GITHUB_ENV="$FB_WEB_ENV" bash "$ci_dir/setup.sh" web all
  load_env "$FB_WEB_ENV"; export EXACT_OTA_TOOLS_READY=1
fi
if [[ "$WEB" == true || "$RUN_NATIVE" == true ]]; then
  bun --no-env-file "$ci_dir/app-icon.mjs" "$root/apps/apps" "$STATUS_DIR/app-icon.base64" ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}
  [[ ! -f "$STATUS_DIR/app-icon.base64" ]] || export DISPOSABL_PUBLISH_ICON_FILE="$STATUS_DIR/app-icon.base64"
fi

# 2. Finish app deps + Convex origins + shared Apple compat patches once before fan-out
pid_app=""
if [[ "$WEB" == true || "$RUN_NATIVE" == true ]]; then
  [[ -z "${EXACT:-}" ]] || { mkdir -p "$root/apps/apps/.exact" && ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"; }
  (cd "$root/apps/apps" && bun install --frozen-lockfile --silent) & pid_app=$!
fi
[[ -z "$pid_be_origins" ]] || { wait "$pid_be_origins" && export EXACT_BACKEND_DEPS_READY=1; }
[[ -z "$pid_app" ]] || { wait "$pid_app" && export EXACT_APP_DEPS_READY=1; }
if [[ "$RUN_NATIVE" == true ]]; then
  [[ -n "$ORIGINS_ENV" && -f "$ORIGINS_ENV" ]] && { load_env "$ORIGINS_ENV"; rm -f "$ORIGINS_ENV"; }
  [[ -z "${CONVEX_SELF_HOSTED_URL:-}" ]] || unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT
  [[ "$IS_GAME" != true ]] && has_plat android ios macos linux && bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED
  has_plat android && bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING
  if has_plat ios macos; then
    [[ -f "$EXACT/kernel/build/apple-batch.mjs" ]] && bun --no-env-file "$EXACT/kernel/build/apple-batch.mjs"
    python3 "$ci_dir/apple-linux-compat.py" "$EXACT" shared
  fi
fi

# 3. Fan out web AND all enabled native platforms concurrently
pids=() names=()
if [[ "$RUN_WEB" == true ]]; then
  (
    set -euo pipefail
    WEB_OUT="$RUNNER_TEMP/web-outputs.env"; : > "$WEB_OUT"; rc=0
    GITHUB_OUTPUT="$WEB_OUT" bash "$ci_dir/web.sh" || rc=$?
    site=$(kv site "$WEB_OUT") url=$(kv url "$WEB_OUT")
    printf '%s\n' "$site" > "$STATUS_DIR/web.site"; printf '%s\n' "$url" > "$STATUS_DIR/web.url"
    if (( rc == 0 )); then [[ "$WEB" == true ]] && report_platform web "$site" done build; echo "ok" > "$STATUS_DIR/web.result"
    else [[ "$WEB" == true ]] && report_platform web "$site" error build; echo "fail" > "$STATUS_DIR/web.result"; exit "$rc"; fi
  ) >"$STATUS_DIR/web.log" 2>&1 &
  pids+=("$!"); names+=("web")
fi

mark_building() { echo "build" > "$STATUS_DIR/$1.started"; report_platform "$1" '' building build; }
run_native_platform() {
  local plat=$1 wt=$2 need_native mode rc
  export PLATFORM="$plat" CARGO_TARGET_DIR="$RUNNER_TEMP/target-$plat"; cd "$wt/apps/apps"
  PLAN_OUT="$STATUS_DIR/$plat-plan.out" PLAN_ENV="$STATUS_DIR/$plat-plan.env"; : > "$PLAN_OUT"; : > "$PLAN_ENV"
  if [[ "$IS_GAME" == true ]]; then
    if [[ "$plat" == windows ]]; then
      GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" bun --no-env-file "$ci_dir/windows-deploy.mjs" plan
      [[ "$(kv native "$PLAN_OUT")" == true ]] || { echo "ok" > "$STATUS_DIR/$plat.result"; return 0; }
      load_env "$PLAN_ENV"
    else
      export EXACT_UPDATE_TRUST=production EXACT_GAME_APP=1 EXACT_VERSION=$(jq -er '.version // "0.1.0"' app.json)
      printf 'EXACT_UPDATE_TRUST=%s\nEXACT_VERSION=%s\nEXACT_GAME_APP=1\n' "$EXACT_UPDATE_TRUST" "$EXACT_VERSION" > "$PLAN_ENV"
    fi
    jq -e '(.deploy.store // {}) | to_entries | any(.value != "0")' app.json >/dev/null 2>&1 && { jq '.deploy.store |= with_entries(.value = "0")' app.json > app.json.tmp && mv app.json.tmp app.json; }
    [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]] || mark_building "$plat"
    echo "$plat: game app skips repack; queued for full native build"; echo "fallback" > "$STATUS_DIR/$plat.result"; return 0
  fi
  if [[ "$plat" == windows ]]; then GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" bun --no-env-file "$ci_dir/windows-deploy.mjs" plan
  else ensure_macos_frameworks "$plat"; GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"; fi
  need_native=$(kv native "$PLAN_OUT") mode=$(kv mode "$PLAN_OUT")
  if [[ "$need_native" != true ]]; then
    [[ "$mode" != update ]] || { echo "update" > "$STATUS_DIR/$plat.started"; report_platform "$plat" '' done update; }
    echo "ok" > "$STATUS_DIR/$plat.result"; return 0
  fi
  load_env "$PLAN_ENV"
  [[ "$plat" == ios && "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]] && { echo "fallback" > "$STATUS_DIR/$plat.result"; return 0; }
  [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]] || mark_building "$plat"
  [[ "$KIT_READY" == true ]] || { echo "fallback" > "$STATUS_DIR/$plat.result"; return 0; }
  rc=0
  if [[ "$plat" == android ]]; then bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" repack "$plat" || rc=$?
  else env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL bash "$ci_dir/native.sh" repack "$plat" || rc=$?; fi
  if (( rc == 0 )); then
    [[ -f "$STATUS_DIR/$plat.started" ]] || mark_building "$plat"
    publish_and_seed "$plat"
    [[ "$(cat "$STATUS_DIR/$plat.reported" 2>/dev/null || true)" == superseded ]] || report_platform "$plat" '' done build
    echo "ok" > "$STATUS_DIR/$plat.result"
  elif (( rc == 3 )); then echo "fallback" > "$STATUS_DIR/$plat.result"
  else echo "build" > "$STATUS_DIR/$plat.started"; report_platform "$plat" '' error build; echo "fail" > "$STATUS_DIR/$plat.result"; return "$rc"; fi
}

APPLE_PLATFORMS=()
if [[ "$RUN_NATIVE" == true ]]; then
  root_phys=$(cd "$root" && pwd -P) wt_parent=$(dirname "$root_phys") root_name=$(basename "$root_phys") ios_wt="" macos_wt=""
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    if [[ "$root_phys" != "/" && -w "$wt_parent" ]]; then wt=$(mktemp -d "$wt_parent/.exact-wt-${root_name}-${plat}.XXXXXX")
    else wt=$(mktemp -d "$RUNNER_TEMP/wt-${plat}.XXXXXX"); fi
    git worktree add --quiet --detach "$wt" HEAD; WORKTREES+=("$wt")
    ln -sfn "$root/apps/apps/node_modules" "$wt/apps/apps/node_modules"
    mkdir -p "$wt/apps/apps/.exact" && ln -sfn "$EXACT" "$wt/apps/apps/.exact/checkout"
    if [[ "$plat" == ios ]]; then ios_wt="$wt"
    elif [[ "$plat" == macos ]]; then macos_wt="$wt"
    else (set -euo pipefail; run_native_platform "$plat" "$wt") >"$STATUS_DIR/$plat.log" 2>&1 & pids+=("$!"); names+=("$plat"); fi
  done
  [[ -n "$ios_wt" ]] && APPLE_PLATFORMS+=(ios); [[ -n "$macos_wt" ]] && APPLE_PLATFORMS+=(macos)
  if (( ${#APPLE_PLATFORMS[@]} > 0 )); then
    (
      set -euo pipefail
      apple_sdk_backup=$(mktemp -d "$RUNNER_TEMP/orig-apple-sdk.XXXXXX")
      apple_compat_files=(packages/contacts/apple/ContactStore.swift host/apple/build.mjs host/apple/bundle.mjs host/apple/assets.mjs)
      backup_apple_sdk() { local r; for r in "${apple_compat_files[@]}"; do if [[ -f "$EXACT/$r" ]]; then mkdir -p "$apple_sdk_backup/$(dirname "$r")"; cp -p "$EXACT/$r" "$apple_sdk_backup/$r"; fi; done; }
      restore_apple_sdk() { local r t; for r in "${apple_compat_files[@]}"; do if [[ -f "$apple_sdk_backup/$r" ]]; then t="$EXACT/$r.restore.$$.tmp"; cp -p "$apple_sdk_backup/$r" "$t" && mv -f "$t" "$EXACT/$r"; fi; done; }
      backup_apple_sdk
      trap 'restore_apple_sdk; rm -rf "$apple_sdk_backup"' EXIT
      if [[ -n "$ios_wt" ]]; then
        ios_rc=0 ios_compat=ios; [[ "$IS_GAME" != true && "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]] && ios_compat=ios-xcode
        (set -euo pipefail; python3 "$ci_dir/apple-linux-compat.py" "$EXACT" "$ios_compat"; EXACT_APPLE_COMPAT_READY=1 run_native_platform ios "$ios_wt") >"$STATUS_DIR/ios.log" 2>&1 &
        ios_sub=$!; wait "$ios_sub" || ios_rc=$?; printf '%s\n' "$ios_rc" > "$STATUS_DIR/ios.rc"; restore_apple_sdk
      fi
      if [[ -n "$macos_wt" ]]; then
        macos_rc=0
        (set -euo pipefail; python3 "$ci_dir/apple-linux-compat.py" "$EXACT" macos; EXACT_APPLE_COMPAT_READY=1 run_native_platform macos "$macos_wt") >"$STATUS_DIR/macos.log" 2>&1 &
        macos_sub=$!; wait "$macos_sub" || macos_rc=$?; printf '%s\n' "$macos_rc" > "$STATUS_DIR/macos.rc"
      fi
    ) &
    pids+=("$!"); names+=("apple")
  fi
fi

overall_rc=0
for i in "${!pids[@]}"; do
  name=${names[$i]} rc=0; wait "${pids[$i]}" || rc=$?
  if [[ "$name" == apple ]]; then
    for ap in "${APPLE_PLATFORMS[@]}"; do
      ap_rc=$(cat "$STATUS_DIR/$ap.rc" 2>/dev/null || echo 1)
      echo "::group::Platform: $ap (exit $ap_rc)"; cat "$STATUS_DIR/$ap.log" 2>/dev/null || true; echo "::endgroup::"
      (( ap_rc == 0 )) || overall_rc=1
    done
    (( rc == 0 )) || { echo "::error::Apple platform lane exited with status $rc (e.g. SDK backup/restore failure)."; overall_rc=1; }
  else
    echo "::group::Platform: $name (exit $rc)"; cat "$STATUS_DIR/$name.log" || true; echo "::endgroup::"
    (( rc == 0 )) || overall_rc=1
  fi
done

# 4. Full-build fallback ONLY for native platforms that exited 3
fallback_platforms_json='[]' fallback_plans_json='{}'
if [[ "$RUN_NATIVE" == true ]]; then
  fallback_plats=()
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do [[ "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || true)" != fallback ]] || fallback_plats+=("$plat"); done
  if (( ${#fallback_plats[@]} > 0 )); then
    if (( overall_rc == 0 )); then
      ensure_fallback_cache_meta
      fallback_platforms_json=$(printf '%s\n' "${fallback_plats[@]}" | jq -R . | jq -cs .)
      for plat in "${fallback_plats[@]}"; do
        pe="$STATUS_DIR/$plat-plan.env" ch="" ver="" trust="production" genesis="" win_fp=""
        [[ ! -f "$pe" ]] || { ch=$(kv EXACT_UPDATE_CHANNEL "$pe"); ver=$(kv EXACT_VERSION "$pe"); genesis=$(kv EXACT_UPDATE_GENESIS "$pe"); win_fp=$(kv EXACT_WINDOWS_FINGERPRINT "$pe"); trust=$(kv EXACT_UPDATE_TRUST "$pe"); trust=${trust:-production}; }
        fallback_plans_json=$(jq -cn --argjson acc "$fallback_plans_json" --arg p "$plat" --arg channel "$ch" --arg version "$ver" --arg trust "$trust" --arg genesis "$genesis" --arg windowsFingerprint "$win_fp" --arg game "$IS_GAME" \
          '$acc + {($p): {channel:$channel,version:$version,trust:$trust,genesis:$genesis,windowsFingerprint:$windowsFingerprint,game:($game=="true")}}')
      done
      if [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]]; then
        for plat in "${fallback_plats[@]}"; do echo "::notice::Deferring full native build for $plat to a dedicated parallel runner."; done
        DEFERRED_FALLBACKS_READY=1
      else
        [[ ! -d "$RUNNER_TEMP/exact-r2-kit" ]] || rm -rf "$RUNNER_TEMP/exact-r2-kit"/{bases,apple,sdk,target} 2>/dev/null || true
        for plat in "${fallback_plats[@]}"; do
          echo "::group::Fallback full build: $plat"; rc=0
          env -u HERMES_LEAN_SYS_DIR -u EXACT_REPACK_NO_RUST -u EXACT_APPLE_COMPAT_READY -u EXACT_APPLE_ROOT -u EXACT_R2_KIT EXACT_REF="$FALLBACK_EXACT_REF" EXACT_CACHE_TAGS="$EXACT_CACHE_TAGS" FALLBACK_PLANS_JSON="$fallback_plans_json" bash "$ci_dir/deploy-fallback.sh" "$plat" || rc=$?
          echo "::endgroup::"
          if (( rc == 0 )); then echo "ok" > "$STATUS_DIR/$plat.result"; echo "done" > "$STATUS_DIR/$plat.reported"
          else echo "fail" > "$STATUS_DIR/$plat.result"; echo "error" > "$STATUS_DIR/$plat.reported"; overall_rc=1; fi
        done
      fi
    else echo "::warning::Skipping fallback builds because the primary deploy job failed."; fi
  fi
fi

for f in "$STATUS_DIR"/summary-*.md; do [[ ! -f "$f" ]] || cat "$f" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; done
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  native_results='{}'
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    native_results=$(jq -cn --argjson acc "$native_results" --arg p "$plat" --arg r "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || echo skipped)" --arg u "$(cat "$STATUS_DIR/$plat.url" 2>/dev/null || true)" '$acc + {($p): {result:$r,url:$u}}')
  done
  printf 'web_site=%s\nweb_url=%s\npreview_origin=%s\nweb_result=%s\nnative_results=%s\nexact_ref=%s\nr2_common_prefix=%s\nfallback_platforms=%s\nfallback_plans=%s\nfallback_exact_ref=%s\nfallback_cache_tags=%s\nconvex_origin=%s\nconvex_site_origin=%s\n' \
    "$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)" "$(cat "$STATUS_DIR/web.url" 2>/dev/null || true)" "${PREVIEW_PUBLIC_ORIGIN:-}" "$(cat "$STATUS_DIR/web.result" 2>/dev/null || echo skipped)" \
    "$native_results" "${EXACT_REF:-${FALLBACK_EXACT_REF:-}}" "${EXACT_R2_COMMON_PREFIX:-}" "$fallback_platforms_json" "$fallback_plans_json" "${FALLBACK_EXACT_REF:-}" "${EXACT_CACHE_TAGS:-}" "${CONVEX_ORIGIN:-}" "${CONVEX_SITE_ORIGIN:-}" >> "$GITHUB_OUTPUT"
fi
exit "$overall_rc"
