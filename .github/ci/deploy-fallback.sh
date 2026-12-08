#!/usr/bin/env bash
# Dedicated single-platform fallback runner invoked in parallel by deploy.yml's `native-fallback` matrix.
set -euo pipefail
[[ "${GITHUB_EVENT_NAME:?}" == push ]] || exit 0
plat=${1:?Expected android, ios, macos, linux, or windows}
[[ "$plat" =~ ^(android|ios|macos|linux|windows)$ ]] || { echo "Unsupported fallback platform: $plat" >&2; exit 2; }
ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}; cd "$root"
: "${RUNNER_TEMP:?}" "${EXACT_REF:?}" "${EXACT_CACHE_TAGS:?}"
EVENT_NAME=${GITHUB_EVENT_NAME:?}
MAC_IOS=false; [[ "$plat" == ios && "$(uname -s)" == Darwin ]] && MAC_IOS=true
IS_GAME=false; [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && IS_GAME=true
export PLATFORM="$plat" EXACT_GAME_APP=$([[ "$IS_GAME" == true ]] && echo 1 || echo 0)
STATUS_DIR="$RUNNER_TEMP/fallback-status"; mkdir -p "$STATUS_DIR"
source "$ci_dir/deploy-common.sh"
trap '[[ -f "$STATUS_DIR/$plat.reported" ]] || report_platform "$plat" "" error' EXIT

# 1. Reclaim disk + bootstrap SDK, backend deps, appdrop CLI, and OTA tools in parallel
pid_disk="" pid_checkout="" pid_backend="" pid_app="" pid_appdrop="" pid_ota="" ORIGINS_ENV=""
if [[ "${GITHUB_ACTIONS:-}" == true && "$MAC_IOS" != true ]]; then
  free_dirs=(/usr/share/dotnet /opt/ghc /usr/local/share/boost)
  [[ "$plat" != android ]] && free_dirs+=(/usr/local/lib/android)
  (sudo rm -rf "${free_dirs[@]}" 2>/dev/null || true) & pid_disk=$!
fi
FB_ENV="$RUNNER_TEMP/fb-$plat.env"; : > "$FB_ENV"
if [[ "$MAC_IOS" == true ]]; then (GITHUB_ENV="$FB_ENV" bash "$ci_dir/macos-release-cache.sh" restore ios) &
else (GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout) & fi
pid_checkout=$!
if [[ -z "${CONVEX_ORIGIN:-}" || -z "${CONVEX_SITE_ORIGIN:-}" ]]; then
  ORIGINS_ENV=$(mktemp "$RUNNER_TEMP/origins.XXXXXX"); chmod 600 "$ORIGINS_ENV"
  (cd "$root/packages/backend" && bun install --frozen-lockfile --silent && EXACT_BACKEND_DEPS_READY=1 GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins) &
else (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) & fi
pid_backend=$!
if [[ "$plat" =~ ^(android|ios|macos)$ ]]; then (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 & pid_appdrop=$!; fi
if [[ "$IS_GAME" != true && "$plat" != windows && "$MAC_IOS" != true ]]; then
  OTA_ENV="$RUNNER_TEMP/ota-$plat.env"; : > "$OTA_ENV"
  (GITHUB_ENV="$OTA_ENV" bash "$ci_dir/setup.sh" web ota) & pid_ota=$!
fi

wait "$pid_checkout"; load_env "$FB_ENV"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
[[ "$IS_GAME" != true ]] || export CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR"
mkdir -p "$root/apps/apps/.exact" && ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"
(cd "$root/apps/apps" && bun install --frozen-lockfile --silent) & pid_app=$!
[[ -z "$pid_backend" ]] || { wait "$pid_backend" && export EXACT_BACKEND_DEPS_READY=1; }
[[ -z "$pid_app" ]] || { wait "$pid_app" && export EXACT_APP_DEPS_READY=1; }
[[ -n "$pid_appdrop" ]] && wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]] && export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" || true
[[ -z "$pid_ota" ]] || { wait "$pid_ota" && [[ -f "${OTA_ENV:-}" ]] && load_env "$OTA_ENV"; }
[[ -z "$pid_disk" ]] || wait "$pid_disk" || true
[[ -n "$ORIGINS_ENV" && -f "$ORIGINS_ENV" ]] && { load_env "$ORIGINS_ENV"; rm -f "$ORIGINS_ENV"; }
[[ -z "${CONVEX_SELF_HOSTED_URL:-}" ]] || unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT
cd "$root/apps/apps"

# 2. Prepare toolchain + restore cached Cargo/SDK tree BEFORE updates.mjs
if [[ "$MAC_IOS" == true ]]; then bash "$ci_dir/native.sh" prepare ios
else bash "$ci_dir/native.sh" prepare "$plat" restore; fi

ensure_mac_ios_ota_tools() {
  [[ "$MAC_IOS" == true ]] || return 0
  local ota="$HOME/.cache/exact/ota-tools/$EXACT_REF" tool cand missing=() pin
  mkdir -p "$ota"
  for tool in exact-bake exact-js-bake; do
    if [[ ! -x "$ota/$tool" ]]; then
      for cand in "$CARGO_TARGET_DIR"/{release,balanced,host-dev,debug}/"$tool"; do
        [[ -x "$cand" ]] && { ln -sfn "$cand" "$ota/$tool"; break; }
      done
    fi
    [[ -x "$ota/$tool" ]] || missing+=(-p "$tool")
  done
  if (( ${#missing[@]} > 0 )); then
    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT+"/rust-toolchain.toml").text()).toolchain.channel)')
    cargo +"$pin" build -q --release --locked --manifest-path "$EXACT/Cargo.toml" "${missing[@]}"
    for tool in exact-bake exact-js-bake; do [[ -x "$ota/$tool" || ! -x "$CARGO_TARGET_DIR/release/$tool" ]] || ln -sfn "$CARGO_TARGET_DIR/release/$tool" "$ota/$tool"; done
  fi
  export EXACT_OTA_TOOLS_READY=1
}

# 3. Configure manifest and build env for this platform
plan_json=$(jq -c --arg p "$plat" '.[$p] // {}' <<< "${FALLBACK_PLANS_JSON:-'{}'}")
{ IFS= read -r plan_version; IFS= read -r plan_trust; IFS= read -r plan_win_fp; } < <(
  jq -r '(.version // ""), (.trust // "production"), (.windowsFingerprint // "")' <<< "$plan_json"
)
if [[ "$IS_GAME" == true ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust" EXACT_GAME_APP=1 EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -z "$plan_win_fp" ]] || export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  jq -e '(.deploy.store // {}) | to_entries | any(.value != "0")' app.json >/dev/null 2>&1 && { jq '.deploy.store |= with_entries(.value = "0")' app.json > app.json.tmp && mv app.json.tmp app.json; }
  report_platform "$plat" '' building build
elif [[ "$plat" == windows ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust" EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -z "$plan_win_fp" ]] || export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  UPDATES_MJS="$ci_dir/updates.mjs" bun --no-env-file -e 'import {readFileSync} from "node:fs"; (await import(process.env.UPDATES_MJS)).ensureAppEntry(process.cwd(), JSON.parse(readFileSync("app.json","utf8")))'
  report_platform "$plat" '' building build
else
  ensure_mac_ios_ota_tools
  ensure_macos_frameworks "$plat"
  if [[ "$plat" =~ ^(android|ios|macos)$ && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
    expected_id=$(jq -er "$([[ "$plat" == android ]] && echo '.host.android.id // .app.id // .id' || echo '.app.id // .id')" app.json 2>/dev/null || true)
    drop=$(source "$ci_dir/convex-env.sh" && convex_env get "APPDROP_$(tr '[:lower:]' '[:upper:]' <<< "$plat")" 2>/dev/null || true)
    drop_url=$(jq -r '.url // empty' <<< "$drop" 2>/dev/null || true)
    if jq -e '.manageKey | type == "string" and test("^[!-~]+$")' <<< "$drop" >/dev/null 2>&1 && \
       check_appdrop_superseded "$plat" "$drop_url" "$expected_id" \
         "$plat fallback build #${EXACT_BUILD_NUMBER} ($expected_id) was already superseded by verified main build #{NEWER} on AppDrop; skipping stale OTA and build."; then
      exit 0
    fi
  fi
  PLAN_OUT="$RUNNER_TEMP/plan-$plat.out" PLAN_ENV="$RUNNER_TEMP/plan-$plat.env"; : > "$PLAN_OUT"; : > "$PLAN_ENV"
  GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"
  need_native=$(kv native "$PLAN_OUT") need_tools=$(kv tools "$PLAN_OUT") mode=$(kv mode "$PLAN_OUT")
  [[ "$need_tools" != true ]] || { echo "$plat: fallback OTA re-plan unexpectedly requested tools=true; aborting instead of silently skipping." >&2; exit 1; }
  if [[ "$need_native" != true ]]; then
    if [[ "$mode" == update ]]; then report_platform "$plat" '' done update; else echo "done" > "$STATUS_DIR/$plat.reported"; fi
    echo "$plat: resolved cleanly via OTA (${mode:-current}) under serialized lock; skipping native rebuild."; exit 0
  fi
  load_env "$PLAN_ENV"; report_platform "$plat" '' building build
fi

# 4. Build, publish, and seed OTA
if [[ "$plat" == android ]]; then bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
else env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL bash "$ci_dir/native.sh" build "$plat"; fi
publish_and_seed "$plat" "${GITHUB_STEP_SUMMARY:-/dev/null}"
[[ "$(cat "$STATUS_DIR/$plat.reported" 2>/dev/null || true)" != superseded ]] || exit 0
report_platform "$plat" '' done
[[ "$plat" == macos && -s "$RUNNER_TEMP/macos-artifacts/app.zip" && -n "${GITHUB_OUTPUT:-}" ]] && echo "macos_built=true" >> "$GITHUB_OUTPUT" || true
