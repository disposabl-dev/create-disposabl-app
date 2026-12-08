#!/usr/bin/env bash
# Reports PR preview deployment status (building / done / error) for all platforms in parallel via GitHub OIDC.
set -euo pipefail
endpoint="${REPORT_ORIGIN:?}/github/deployments"
token=$(curl -fsS --max-time 10 --get -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  --data-urlencode "audience=https://www.disposabl.dev/github/deployments" "$ACTIONS_ID_TOKEN_REQUEST_URL" | jq -er .value)
printf '::add-mask::%s\n' "$token"

send() {
  local payload response
  payload=$(jq -cn --arg p "$1" --arg s "$2" --arg u "${3:-}" --arg o "${4:-}" \
    '{platform:$p,status:$s}+(if $u=="" then {} else {url:$u} end)+(if $o=="" then {} else {publicOrigin:$o} end)')
  response=$(curl -fsS --max-time 15 --retry 1 -H "Authorization: Bearer $token" -H 'Content-Type: application/json' --data "$payload" "$endpoint") || return 1
  [[ -n "${PR_ORIGINS_FILE:-}" && "$2" == building ]] && jq -r '.previewOrigin // empty' <<< "$response" >> "$PR_ORIGINS_FILE"
  return 0
}

pids=() failed=0
for platform in $(jq -r '.[]' <<< "${WEB_PLATFORMS:-[]}"); do
  [[ "$platform" =~ ^(web|api|mcp)$ ]] || { failed=1; continue; }
  status=building url="" origin=""
  if [[ "${REPORT_FINISHED:-}" == true ]]; then
    if [[ "${WEB_RESULT:-}" == ok && -n "${WEB_URL:-}" ]]; then
      status=done url="$WEB_URL" origin="${PREVIEW_PUBLIC_ORIGIN:-}"
      [[ "$platform" == api ]] && url="${url%/}/openapi.json"
      [[ "$platform" == mcp ]] && url="${url%/}/mcp"
    else status=error; fi
  fi
  send "$platform" "$status" "$url" "$origin" & pids+=("$!")
done
for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid" || failed=1; done
(( failed == 0 )) || { echo '::warning::One or more platform statuses could not be sent to Disposabl.'; exit 1; }
