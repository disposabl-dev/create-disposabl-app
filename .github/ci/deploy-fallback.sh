#!/usr/bin/env bash
# Dedicated single-platform fallback runner invoked in parallel by deploy.yml's `native-fallback` matrix.
# Each platform that required full native compilation (custom Rust/Swift/Kotlin/GPU/Widgets/Games)
# runs on a dedicated runner. Production iOS uses Xcode to compile its asset catalog.
set -euo pipefail

[[ "${GITHUB_EVENT_NAME:?}" == push ]] || exit 0
plat=${1:?Expected android, ios, macos, linux, or windows}
case "$plat" in android|ios|macos|linux|windows) ;; *) echo "Unsupported fallback platform: $plat" >&2; exit 2 ;; esac

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}
cd "$root"

: "${RUNNER_TEMP:?}" "${EXACT_REF:?}" "${EXACT_CACHE_TAGS:?}"
EVENT_NAME=${GITHUB_EVENT_NAME:?}
IS_PR=false; [[ "$EVENT_NAME" == pull_request ]] && IS_PR=true
MAC_IOS=false; [[ "$plat" == ios && "$(uname -s)" == Darwin ]] && MAC_IOS=true
IS_GAME=false; [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && IS_GAME=true
export PLATFORM="$plat" EXACT_GAME_APP=$([[ "$IS_GAME" == true ]] && echo 1 || echo 0)

STATUS_DIR="$RUNNER_TEMP/fallback-status"
mkdir -p "$STATUS_DIR"

report_platform() {
  local url=${1:-} status=$2 mode=${3:-build}
  [[ "$EVENT_NAME" == push ]] || return 0
  if [[ "$status" == done ]]; then
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode"
    echo "done" > "$STATUS_DIR/$plat.reported"
  else
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode" || true
    if [[ "$status" == error ]]; then echo "error" > "$STATUS_DIR/$plat.reported"; fi
  fi
}

kv() { awk -F= -v k="$1" '$1==k{sub(/^[^=]*=/,""); v=$0} END{print v}' "$2"; }

report_pr_result() {
  local res=$1 url=${2:-}
  [[ "$IS_PR" == true && "${REPORT_PR:-false}" == true && -n "${REPORT_ORIGIN:-}" ]] || return 0
  local native_results
  native_results=$(jq -cn --arg p "$plat" --arg r "$res" --arg u "$url" '{($p): {result: $r, url: $u}}')
  WEB_PLATFORMS='[]' \
  NATIVE_PLATFORMS=$(jq -cn --arg p "$plat" '[$p]') \
  REPORT_FINISHED=true \
  NATIVE_RESULTS="$native_results" \
    bash "$ci_dir/report-pr.sh" || true
  echo "$res" > "$STATUS_DIR/$plat.pr-reported"
}

finalize_on_exit() {
  if [[ "$EVENT_NAME" == push && ! -f "$STATUS_DIR/$plat.reported" ]]; then
    report_platform '' error
  fi
  if [[ "$IS_PR" == true && ! -f "$STATUS_DIR/$plat.pr-reported" ]]; then
    report_pr_result fail ''
  fi
}
trap finalize_on_exit EXIT

load_env() {
  local line k v
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == *=* ]] || continue
    k=${line%%=*} v=${line#*=}
    export "$k=$v"
  done < "$1"
}

prepare_pr_manifest() {
  bun -e '
    import { generateKeyPairSync } from "node:crypto";
    import { readFileSync, writeFileSync } from "node:fs";
    const pr = process.env.PR_NUMBER;
    if (!/^[1-9][0-9]*$/.test(pr ?? "")) throw new Error("Numeric PR_NUMBER required");
    const m = JSON.parse(readFileSync("app.json", "utf8"));
    const suffix = `.pr${pr}`, tag = ` #${pr}`;
    const addSuffix = (v) => typeof v === "string" && !v.endsWith(suffix) ? v + suffix : v;
    const addTag = (v) => typeof v === "string" && !v.endsWith(tag) ? v + tag : v;
    m.id = addSuffix(m.id);
    if (m.app?.id) m.app.id = addSuffix(m.app.id);
    if (m.host?.android?.id) m.host.android.id = addSuffix(m.host.android.id);
    m.name = addTag(m.name);
    if (m.short_name) m.short_name = addTag(m.short_name);
    if (m.app?.name) m.app.name = addTag(m.app.name);
    if (m.game !== undefined && m.game !== null) {
      const store = { ...m.deploy?.store };
      for (const k of Object.keys(store)) store[k] = "0";
      m.deploy = {
        ...m.deploy,
        store: { ...store, ios: "0", macos: "0", android: "0", linux: "0", windows: "0" },
      };
      delete m.deploy.channel;
      delete m.deploy.channels;
      delete m.deploy.signing;
    } else {
      const pk = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
      const ch = `pr-${pr}`;
      m.deploy = {
        activate: "immediate", ...m.deploy,
        store: { ...m.deploy?.store, ios: "A", macos: "A", android: "A", linux: "A", windows: "0" },
        channel: ch, channels: { [ch]: "appdrop" },
        signing: { key: "ci", keys: { ci: pk } },
      };
    }
    writeFileSync("app.json", JSON.stringify(m, null, 2) + "\n");
  '
  export EXACT_UPDATE_TRUST=production
  if [[ "$IS_GAME" != true ]]; then export EXACT_UPDATE_GENESIS=1; fi
  export EXACT_VERSION=$(jq -er '.version // "0.1.0"' app.json)
}

# 1. Reclaim runner disk bloat + bootstrap SDK checkout, backend deps, app deps, appdrop CLI, and OTA tools in parallel
pid_disk="" pid_checkout="" pid_backend="" pid_app="" pid_appdrop="" pid_ota=""
ORIGINS_ENV=""

if [[ "${GITHUB_ACTIONS:-}" == true && "$MAC_IOS" != true ]]; then
  free_dirs=(/usr/share/dotnet /opt/ghc /usr/local/share/boost)
  [[ "$plat" != android ]] && free_dirs+=(/usr/local/lib/android)
  (sudo rm -rf "${free_dirs[@]}" 2>/dev/null || true) &
  pid_disk=$!
fi

FB_ENV="$RUNNER_TEMP/fb-$plat.env"; : > "$FB_ENV"
if [[ "$MAC_IOS" == true ]]; then
  (GITHUB_ENV="$FB_ENV" bash "$ci_dir/macos-release-cache.sh" restore ios) &
else
  (GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout) &
fi
pid_checkout=$!

if [[ -z "${CONVEX_ORIGIN:-}" || -z "${CONVEX_SITE_ORIGIN:-}" ]]; then
  ORIGINS_ENV=$(mktemp "$RUNNER_TEMP/origins.XXXXXX"); chmod 600 "$ORIGINS_ENV"
  (cd "$root/packages/backend" && bun install --frozen-lockfile --silent && EXACT_BACKEND_DEPS_READY=1 GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins) &
  pid_backend=$!
else
  (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) &
  pid_backend=$!
fi

if [[ "$plat" == android || "$plat" == ios || "$plat" == macos ]]; then
  (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 &
  pid_appdrop=$!
fi

if [[ "$IS_PR" != true && "$IS_GAME" != true && "$plat" != windows && "$MAC_IOS" != true ]]; then
  OTA_ENV="$RUNNER_TEMP/ota-$plat.env"; : > "$OTA_ENV"
  (GITHUB_ENV="$OTA_ENV" bash "$ci_dir/setup.sh" web ota) &
  pid_ota=$!
fi

wait "$pid_checkout"
load_env "$FB_ENV"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
if [[ "$IS_GAME" == true ]]; then
  export CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR"
fi
mkdir -p "$root/apps/apps/.exact"
ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"
(cd "$root/apps/apps" && bun install --frozen-lockfile --silent) &
pid_app=$!

[[ -n "$pid_backend" ]] && wait "$pid_backend" && export EXACT_BACKEND_DEPS_READY=1
[[ -n "$pid_app" ]] && wait "$pid_app" && export EXACT_APP_DEPS_READY=1
[[ -n "$pid_appdrop" ]] && wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]] && \
  export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" || true
[[ -n "$pid_ota" ]] && wait "$pid_ota" && [[ -f "${OTA_ENV:-}" ]] && load_env "$OTA_ENV"
[[ -n "$pid_disk" ]] && wait "$pid_disk" || true

if [[ -n "$ORIGINS_ENV" && -f "$ORIGINS_ENV" ]]; then
  load_env "$ORIGINS_ENV"
  rm -f "$ORIGINS_ENV"
fi
if [[ -n "${CONVEX_SELF_HOSTED_URL:-}" ]]; then unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT; fi

cd "$root/apps/apps"

# 2. Prepare toolchain + restore cached Cargo/SDK tree BEFORE updates.mjs
# (Exact's verify-heads.mjs builds exact-bake with `cargo --offline` during configure/plan.)
if [[ "$MAC_IOS" == true ]]; then
  bash "$ci_dir/native.sh" prepare ios
else
  bash "$ci_dir/native.sh" prepare "$plat" restore
fi

# Wire cached (or just-built) macOS OTA publisher binaries into $HOME/.cache/exact/ota-tools/$EXACT_REF
# before `updates.mjs configure`/`plan`/`seed` so Exact never recompiles exact-bake/exact-js-bake from scratch.
ensure_mac_ios_ota_tools() {
  [[ "$MAC_IOS" == true ]] || return 0
  local ota_dir="$HOME/.cache/exact/ota-tools/$EXACT_REF"
  mkdir -p "$ota_dir"
  local tool cand
  for tool in exact-bake exact-js-bake; do
    if [[ ! -x "$ota_dir/$tool" ]]; then
      for cand in "$CARGO_TARGET_DIR/release/$tool" "$CARGO_TARGET_DIR/balanced/$tool" "$CARGO_TARGET_DIR/host-dev/$tool" "$CARGO_TARGET_DIR/debug/$tool"; do
        if [[ -x "$cand" ]]; then
          ln -sfn "$cand" "$ota_dir/$tool"
          break
        fi
      done
    fi
  done
  local missing_tools=()
  for tool in exact-bake exact-js-bake; do
    [[ -x "$ota_dir/$tool" ]] || missing_tools+=(-p "$tool")
  done
  if (( ${#missing_tools[@]} > 0 )); then
    local pin
    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
    cargo +"$pin" build -q --release --locked --manifest-path "$EXACT/Cargo.toml" "${missing_tools[@]}"
    for tool in exact-bake exact-js-bake; do
      [[ -x "$ota_dir/$tool" ]] || [[ ! -x "$CARGO_TARGET_DIR/release/$tool" ]] || ln -sfn "$CARGO_TARGET_DIR/release/$tool" "$ota_dir/$tool"
    done
  fi
  export EXACT_OTA_TOOLS_READY=1
}

# 3. Configure manifest and build env for this platform
plans_raw=${FALLBACK_PLANS_JSON:-'{}'}
plan_json=$(jq -c --arg p "$plat" '.[$p] // {}' <<< "$plans_raw")
plan_channel=$(jq -r '.channel // empty' <<< "$plan_json")
plan_version=$(jq -r '.version // empty' <<< "$plan_json")
plan_trust=$(jq -r '.trust // "production"' <<< "$plan_json")
plan_genesis=$(jq -r '.genesis // empty' <<< "$plan_json")
plan_win_fp=$(jq -r '.windowsFingerprint // empty' <<< "$plan_json")

if [[ "$IS_PR" == true ]]; then
  prepare_pr_manifest
elif [[ "$IS_GAME" == true ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust" EXACT_GAME_APP=1
  export EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -n "$plan_win_fp" ]] && export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  if jq -e '(.deploy.store // {}) | to_entries | any(.value != "0")' app.json >/dev/null 2>&1; then
    jq '.deploy.store |= with_entries(.value = "0")' app.json > app.json.tmp && mv app.json.tmp app.json
  fi
  report_platform '' building build
elif [[ "$plat" == windows ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust"
  export EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -n "$plan_win_fp" ]] && export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  UPDATES_MJS="$ci_dir/updates.mjs" bun --no-env-file -e '
    import { readFileSync } from "node:fs";
    const { ensureAppEntry } = await import(process.env.UPDATES_MJS);
    ensureAppEntry(process.cwd(), JSON.parse(readFileSync("app.json", "utf8")));
  '
  report_platform '' building build
else
  ensure_mac_ios_ota_tools
  if [[ "$plat" == macos && -f macos/modules/Updates.swift && ! -d macos/modules/Sparkle.xcframework ]]; then
    bun --no-env-file "$ci_dir/sparkle.mjs" ensure-xcframework macos/modules >/dev/null
  fi
  if [[ "$plat" == macos && -f macos/modules/DesktopIosInstaller.swift && ! -d macos/modules/DesktopSigningEngine.xcframework && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
    xcfw_dl=$(mktemp -d "$RUNNER_TEMP/xcfw-fb.XXXXXX")
    if gh release download desktop-signing-engine-v1 -p DesktopSigningEngine.xcframework.tar.gz -D "$xcfw_dl" -R "$GITHUB_REPOSITORY" --clobber >/dev/null 2>&1; then
      tar -xzf "$xcfw_dl/DesktopSigningEngine.xcframework.tar.gz" -C macos/modules
    fi
    rm -rf "$xcfw_dl"
  fi
  # Fast pre-flight BEFORE OTA re-plan: if a newer verified main deploy already uploaded a higher
  # build number to the same AppDrop link while this fallback job was queued, skip both stale OTA
  # publication and wasting 15-30m compiling a stale binary.
  if [[ "$EVENT_NAME" == push && ( "$plat" == android || "$plat" == ios || "$plat" == macos ) && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
    expected_bundle_id=""
    if [[ "$plat" == android ]]; then
      expected_bundle_id=$(jq -er '.host.android.id // .app.id // .id' app.json 2>/dev/null || true)
    else
      expected_bundle_id=$(jq -er '.app.id // .id' app.json 2>/dev/null || true)
    fi
    appdrop_name="APPDROP_$(tr '[:lower:]' '[:upper:]' <<< "$plat")"
    appdrop_drop=$(source "$ci_dir/convex-env.sh" && convex_env get "$appdrop_name" 2>/dev/null || true)
    appdrop_url=$(jq -r '.url // empty' <<< "$appdrop_drop" 2>/dev/null || true)
    appdrop_key_ok=$(jq -e '.manageKey | type == "string" and test("^[!-~]+$")' <<< "$appdrop_drop" >/dev/null 2>&1 && echo 1 || echo 0)
    if [[ "$appdrop_key_ok" == 1 && "$appdrop_url" =~ ^https://appdrop\.app/d/[A-Za-z0-9]+$ && -n "$expected_bundle_id" ]]; then
      appdrop_meta=$(curl -fsS --max-time 10 "https://appdrop.app/api/drops/${appdrop_url##*/}" 2>/dev/null || true)
      appdrop_ver=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$appdrop_meta" 2>/dev/null || true)
      appdrop_bundle=$(jq -r '.bundleId // empty' <<< "$appdrop_meta" 2>/dev/null || true)
      appdrop_label=$(jq -r '.label // empty' <<< "$appdrop_meta" 2>/dev/null || true)
      if [[ -n "$appdrop_ver" && "$appdrop_bundle" == "$expected_bundle_id" ]] && (( appdrop_ver > EXACT_BUILD_NUMBER )) && \
         newer_build=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$appdrop_ver" "$expected_bundle_id" "$appdrop_bundle" "$plat" "$appdrop_label" 2>/dev/null) && \
         [[ "$newer_build" =~ ^[1-9][0-9]*$ ]]; then
        echo "::notice::$plat fallback build #${EXACT_BUILD_NUMBER} ($expected_bundle_id) was already superseded by verified main build #${newer_build} on AppDrop; skipping stale OTA and build."
        echo "superseded" > "$STATUS_DIR/$plat.reported"
        exit 0
      fi
    fi
  fi
  # Always re-plan under the serialized per-platform concurrency lock rather than reusing a
  # stale channel planned by the unserialized fast-lane job. If a preceding build already seeded
  # a compatible native base, this ships via fast OTA and avoids both a 25-minute rebuild and
  # channel collisions in updates.mjs seed.
  PLAN_OUT="$RUNNER_TEMP/plan-$plat.out"; PLAN_ENV="$RUNNER_TEMP/plan-$plat.env"
  : > "$PLAN_OUT"; : > "$PLAN_ENV"
  GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
    bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED \
    bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"
  need_native=$(kv native "$PLAN_OUT")
  need_tools=$(kv tools "$PLAN_OUT")
  mode=$(kv mode "$PLAN_OUT")
  if [[ "$need_tools" == true ]]; then
    echo "$plat: fallback OTA re-plan unexpectedly requested tools=true; aborting instead of silently skipping." >&2
    exit 1
  fi
  if [[ "$need_native" != true ]]; then
    if [[ "$mode" == update ]]; then
      report_platform '' done update
    else
      echo "done" > "$STATUS_DIR/$plat.reported"
    fi
    echo "$plat: resolved cleanly via OTA (${mode:-current}) under serialized lock; skipping native rebuild."
    exit 0
  fi
  load_env "$PLAN_ENV"
  report_platform '' building build
fi

# 4. Build, publish, and seed OTA
if [[ "$plat" == android ]]; then
  bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
else
  env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL \
    bash "$ci_dir/native.sh" build "$plat"
fi

bash "$ci_dir/native.sh" publish "$plat"
if jq -e '.superseded == true' "$RUNNER_TEMP/installer-$plat.json" >/dev/null 2>&1; then
  echo "$plat: superseded by a newer verified main deployment; leaving live deployment status untouched."
  echo "superseded" > "$STATUS_DIR/$plat.reported"
  exit 0
fi
# Monotonic post-upload guard: if a newer verified main build superseded AppDrop right after our upload,
# skip overwriting EXACT_INSTALL_* and skip seeding this older base.
if [[ "$EVENT_NAME" == push && ( "$plat" == android || "$plat" == ios || "$plat" == macos ) && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
  post_url=$(jq -r '.url // empty' "$RUNNER_TEMP/installer-$plat.json" 2>/dev/null || true)
  post_pkg=$(jq -r '.packageId // empty' "$RUNNER_TEMP/installer-$plat.json" 2>/dev/null || true)
  if [[ "$post_url" =~ ^https://appdrop\.app/d/[A-Za-z0-9]+$ && -n "$post_pkg" ]]; then
    post_meta=$(curl -fsS --max-time 10 "https://appdrop.app/api/drops/${post_url##*/}" 2>/dev/null || true)
    post_ver=$(jq -er '.version | select(test("^[1-9][0-9]{0,9}$"))' <<< "$post_meta" 2>/dev/null || true)
    post_bundle=$(jq -r '.bundleId // empty' <<< "$post_meta" 2>/dev/null || true)
    post_label=$(jq -r '.label // empty' <<< "$post_meta" 2>/dev/null || true)
    if [[ -n "$post_ver" && "$post_bundle" == "$post_pkg" ]] && (( post_ver > EXACT_BUILD_NUMBER )) && \
       newer_build=$(bun --no-env-file "$ci_dir/superseded-deploy.mjs" appdrop "$EXACT_BUILD_NUMBER" "$post_ver" "$post_pkg" "$post_bundle" "$plat" "$post_label" 2>/dev/null) && \
       [[ "$newer_build" =~ ^[1-9][0-9]*$ ]]; then
      echo "::notice::$plat build #${EXACT_BUILD_NUMBER} was superseded by build #${newer_build} after upload; skipping stale installer/OTA write."
      echo "superseded" > "$STATUS_DIR/$plat.reported"
      exit 0
    fi
  fi
fi
url=""
pid_env="" pid_seed="" rc_env=0 rc_seed=0
if jq -e '.notarizationPending == true' "$RUNNER_TEMP/installer-$plat.json" >/dev/null; then
  printf 'macOS package is ready for signing and notarization.\n' >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
else
  url=$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")
  label="$plat"; if [[ "$IS_PR" == true ]]; then label="$plat (PR #$PR_NUMBER)"; fi
  printf '[Install %s](%s)\n' "$label" "$url" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
  (source "$ci_dir/convex-env.sh" && convex_env set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json") &
  pid_env=$!
fi
if [[ "$IS_PR" != true && "$IS_GAME" != true && "$plat" != windows ]]; then
  ensure_mac_ios_ota_tools
  bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" seed "$plat" &
  pid_seed=$!
fi
if [[ -n "$pid_env" ]]; then wait "$pid_env" || rc_env=$?; fi
if [[ -n "$pid_seed" ]]; then wait "$pid_seed" || rc_seed=$?; fi
if (( rc_env != 0 )); then exit "$rc_env"; fi
if (( rc_seed != 0 )); then exit "$rc_seed"; fi

report_platform '' done
report_pr_result ok "$url"
if [[ "$plat" == macos && -s "$RUNNER_TEMP/macos-artifacts/app.zip" && -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "macos_built=true" >> "$GITHUB_OUTPUT"
fi
