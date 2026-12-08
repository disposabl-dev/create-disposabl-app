#!/usr/bin/env bash
set -euo pipefail
ci_dir=$(cd "$(dirname "$0")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}; cd "$root"
source "$ci_dir/convex-env.sh"
public_site=$(bun --no-env-file "$ci_dir/app-origin.mjs" "${PR_NUMBER:-}")

claim_preview() {
  [[ -n "${CONVEX_SELF_HOSTED_URL:-}" ]] && return 0
  [[ "${PR_NUMBER:-}" =~ ^[0-9]+$ && "${CONVEX_DEPLOY_KEY:-}" == preview:*:*\|* ]] || { echo 'A numeric PR and preview deploy key are required' >&2; exit 1; }
  local creds; creds=$(mktemp "${RUNNER_TEMP:-/tmp}/convex-preview.XXXXXXXX"); chmod 600 "$creds"
  bun -e 'const key=process.env.CONVEX_DEPLOY_KEY,[kind,teamSlug,projectSlug]=key.split("|")[0].split(":"); if(kind!=="preview"||!teamSlug||!projectSlug) throw Error("Invalid preview key"); const res=await fetch("https://api.convex.dev/api/claim_preview_deployment",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({projectSelection:{kind:"teamAndProjectSlugs",teamSlug,projectSlug},identifier:`pr-${process.env.PR_NUMBER}`,reuse:true})}); if(!res.ok) throw Error(`Preview claim failed: HTTP ${res.status}`); const {adminKey,instanceUrl}=await res.json(); if(typeof adminKey!=="string"||!adminKey.includes("|")||!/^https:\/\/[a-zA-Z0-9.-]+$/.test(instanceUrl)) throw Error("Invalid preview credentials"); await Bun.write(process.argv[1],JSON.stringify({adminKey,instanceUrl}))' "$creds"
  CONVEX_SELF_HOSTED_URL=$(jq -er .instanceUrl "$creds") CONVEX_SELF_HOSTED_ADMIN_KEY=$(jq -er .adminKey "$creds")
  rm -f "$creds"; export CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY
  [[ -z "${GITHUB_ACTIONS:-}" ]] || printf '::add-mask::%s\n' "$CONVEX_SELF_HOSTED_ADMIN_KEY"
  unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT
}

origins() {
  if [[ -n "${CONVEX_RELAY_CLOUD:-}" ]]; then url=$CONVEX_RELAY_CLOUD site=$CONVEX_RELAY_SITE
  elif [[ -n "${CONVEX_SELF_HOSTED_URL:-}" && "$CONVEX_SELF_HOSTED_URL" == https://*.convex.cloud ]]; then url=$CONVEX_SELF_HOSTED_URL site="${CONVEX_SELF_HOSTED_URL%.cloud}.site"
  elif [[ -n "${CONVEX_DEPLOY_KEY:-}" || -n "${CONVEX_SELF_HOSTED_URL:-}" ]]; then
    url=$(bun run convex env get CONVEX_CLOUD_URL 2>/dev/null || true); url=${url:-${CONVEX_SELF_HOSTED_URL:-}}
    site=$(bun run convex env get CONVEX_SITE_URL 2>/dev/null || true); [[ -z "$site" && "$url" == *.convex.cloud ]] && site="${url%.cloud}.site"
  else
    local t; t=$(bun --no-env-file "$ci_dir/convex-relay.mjs" origins); url=${t%%$'\n'*} site=${t#*$'\n'}
  fi
  [[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ && "$site" =~ ^https://[a-zA-Z0-9.-]+$ ]]
}

if [[ ${1:-} == origins ]]; then
  cd packages/backend; [[ "${EXACT_BACKEND_DEPS_READY:-0}" == 1 ]] || bun install --frozen-lockfile --silent
  if [[ -n "${PR_NUMBER:-}" && -n "${CONVEX_DEPLOY_KEY:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then
    claim_preview
    printf 'CONVEX_SELF_HOSTED_URL=%s\nCONVEX_SELF_HOSTED_ADMIN_KEY=%s\n' "$CONVEX_SELF_HOSTED_URL" "$CONVEX_SELF_HOSTED_ADMIN_KEY" >> "$GITHUB_ENV"
  fi
  origins
  printf 'CONVEX_ORIGIN=wss://%s\nCONVEX_SITE_ORIGIN=%s\n' "${url#https://}" "${public_site:-$site}" >> "$GITHUB_ENV"
  exit 0
fi

: "${WEB:?Set WEB to true or false}"
[[ "$WEB" == true || "$WEB" == false ]] || { echo 'Invalid WEB value' >&2; exit 1; }
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true && -z "${CONVEX_DEPLOY_KEY:-}" && -z "${CONVEX_SELF_HOSTED_URL:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then
  exec bun --no-env-file "$ci_dir/convex-relay.mjs" run bash "$ci_dir/web.sh"
fi
  if [[ "$WEB" == true ]]; then : "${EXACT:?Run setup.sh web first}"; mkdir -p apps/apps/.exact && ln -sfn "$EXACT" apps/apps/.exact/checkout; [[ "${EXACT_APP_DEPS_READY:-0}" == 1 ]] || (cd apps/apps && bun install --frozen-lockfile); fi
is_game=false; [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && is_game=true

prepare_game_web() {
  [[ "${EXACT_GAME_WEB_READY:-0}" == 1 ]] && return 0
  local pin d
  unset EXACT_REPACK_NO_RUST
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
  export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
  if [[ "${EXACT_GAME_CACHE_READY:-0}" != 1 && -x "$ci_dir/game-cache.sh" ]]; then
    if [[ "$CARGO_TARGET_DIR" != "$HOME/.cache/exact-native/cargo" && ! -d "$CARGO_TARGET_DIR/wasm32-unknown-unknown" ]]; then
      export CARGO_TARGET_DIR="$HOME/.cache/exact-native/cargo" CARGO_BUILD_BUILD_DIR="$HOME/.cache/exact-native/cargo"
    fi
    bash "$ci_dir/game-cache.sh" restore web || true
    [[ ! -d "$HOME/.cache/exact-native/cargo" ]] || export EXACT_GAME_CACHE_READY=1
  fi
  export PATH="$HOME/.cargo/bin:$PATH"
  for d in "$HOME/.cache/exact/binaryen"/*/bin; do [[ ! -d "$d" ]] || export PATH="$d:$PATH"; done
  bash "$ci_dir/game-cache.sh" toolchains web
  if [[ -f "$root/apps/apps/Cargo.lock" ]]; then
    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT+"/rust-toolchain.toml").text()).toolchain.channel)')
    bun --no-env-file "$EXACT/game/app/shells.mjs" "$root/apps/apps"
    cargo +"$pin" fetch --locked --offline --manifest-path "$root/apps/apps/.shells/Cargo.toml" >/dev/null 2>&1 || cargo +"$pin" fetch --locked --manifest-path "$root/apps/apps/.shells/Cargo.toml"
  fi
  export EXACT_GAME_WEB_READY=1
}

run_web_build() (
  set -euo pipefail
  local build_origin=$1 build_site=$2
  [[ -z "${EXACT:-}" ]] || python3 -c 'from pathlib import Path; import sys
for fp,o,n in [(sys.argv[1],"if (!ev.isPrimary || s.held !== null || !enabled()) return;","if ((!ev.isPrimary && ev.pointerType !== \"touch\") || s.held !== null || !enabled()) return;"),(sys.argv[2],"if (!e.isPrimary || held !== null || !el.isConnected || disabled()) return;","if ((!e.isPrimary && e.pointerType !== \"touch\") || held !== null || !el.isConnected || disabled()) return;")]:
 p=Path(fp)
 if p.exists() and o in (s:=p.read_text()): p.write_text(s.replace(o,n,1))' "$EXACT/host/web-js/pointer.js" "$EXACT/host/web/input-glue.js"
  cd "$root/apps/apps"; rm -rf dist/convex
  if [[ "$is_game" == true ]]; then
    prepare_game_web; mkdir -p dist
    env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL -u CONVEX_DEPLOYMENT -u EXACT_REPACK_NO_RUST \
      EXACT_WEB_DIST="$root/apps/apps/dist/convex" EXACT_UPDATE_TRUST=production CONVEX_ORIGIN="$build_origin" CONVEX_SITE_ORIGIN="$build_site" bun --no-env-file exact.mjs web-build
  else
    env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL -u CONVEX_DEPLOYMENT \
      CONVEX_ORIGIN="$build_origin" CONVEX_SITE_ORIGIN="$build_site" bun --no-env-file exact.mjs web-build --out dist/convex
  fi
  rm -f dist/convex/.exact-build.json
)

if [[ "${PREVIEW_BUILD_ONLY:-false}" == true ]]; then
  [[ "${PR_NUMBER:-}" =~ ^[0-9]+$ ]] || { echo 'Build-only mode requires a PR' >&2; exit 1; }
  url=https://example.convex.cloud site=https://example.convex.site
else
  cd "$root/packages/backend"
  [[ "${EXACT_BACKEND_DEPS_READY:-0}" == 1 ]] || bun install --frozen-lockfile --silent
  bun run generate:platforms
  upload_mode=--prod
  if [[ -n "${PR_NUMBER:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then claim_preview; upload_mode=--no-prod; fi
  [[ -z "${CONVEX_RELAY_CLOUD:-}" ]] || upload_mode=--no-prod
  pid_web_build="" pre_origin="${CONVEX_ORIGIN:-}" pre_site="${CONVEX_SITE_ORIGIN:-}"
  if [[ -z "$pre_origin" || -z "$pre_site" ]]; then
    if [[ -n "${CONVEX_RELAY_CLOUD:-}" && -n "${CONVEX_RELAY_SITE:-}" ]]; then pre_origin="wss://${CONVEX_RELAY_CLOUD#https://}" pre_site="${public_site:-$CONVEX_RELAY_SITE}"
    elif [[ -n "${CONVEX_SELF_HOSTED_URL:-}" && "$CONVEX_SELF_HOSTED_URL" == https://*.convex.cloud ]]; then pre_origin="wss://${CONVEX_SELF_HOSTED_URL#https://}" pre_site="${public_site:-${CONVEX_SELF_HOSTED_URL%.cloud}.site}"; fi
  fi
  if [[ "$WEB" == true && -n "$pre_origin" && -n "$pre_site" ]]; then run_web_build "$pre_origin" "$pre_site" & pid_web_build=$!; fi
  if [[ -n "${RUNNER_TEMP:-}" ]] && command -v flock >/dev/null 2>&1; then { flock -x 9; bun run convex deploy --yes; } 9>"$RUNNER_TEMP/convex-env-inner.lock"
  else bun run convex deploy --yes; fi
  origins
  [[ -z "$public_site" || "$public_site" == "$site" ]] || printf '%s' "$public_site" | convex_env set PUBLIC_SITE_URL
  [[ -z "${PR_NUMBER:-}" || "$url" == "${CONVEX_RELAY_CLOUD:-${CONVEX_SELF_HOSTED_URL:-}}" ]] || { echo 'Preview target mismatch' >&2; exit 1; }
fi
[[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ && "$site" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo 'Invalid Convex origins' >&2; exit 1; }
origin="wss://${url#https://}"
if [[ "$WEB" == true ]]; then
  if [[ -n "${pid_web_build:-}" && "$origin" == "$pre_origin" && "${public_site:-$site}" == "$pre_site" ]]; then wait "$pid_web_build"
  else [[ -z "${pid_web_build:-}" ]] || wait "$pid_web_build" || true; run_web_build "$origin" "${public_site:-$site}"; fi
  [[ "${PREVIEW_BUILD_ONLY:-false}" == true ]] || bun run static-hosting upload --dist ../../apps/apps/dist/convex "$upload_mode"
fi
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true ]]; then [[ -z "${GITHUB_OUTPUT:-}" ]] || printf 'url=%s\nsite=%s\n' "$site" "$site" >> "$GITHUB_OUTPUT"; [[ -z "${GITHUB_STEP_SUMMARY:-}" ]] || printf 'App site: %s\n' "${public_site:-$site}" >> "$GITHUB_STEP_SUMMARY"; fi
