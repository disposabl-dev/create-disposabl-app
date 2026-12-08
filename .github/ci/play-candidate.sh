#!/usr/bin/env bash
# The main deploy creates this release only when it builds a new Android binary.
set -euo pipefail
run_id=${DEPLOY_RUN_ID:?Missing Deploy app run ID}
[[ "$run_id" =~ ^[1-9][0-9]*$ ]] || { echo "Expected a numeric run ID" >&2; exit 1; }

run=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run_id")
read -r head run_num < <(jq -er --arg repo "$GITHUB_REPOSITORY" '
  select(.name == "Deploy app" and .event == "push" and .head_branch == "main" and .conclusion == "success" and .head_repository.full_name == $repo)
  | [(.head_sha | select(test("^[0-9a-f]{40}$"))), (.run_number | tostring)] | @tsv' <<< "$run")
manifest=$(gh api "repos/$GITHUB_REPOSITORY/contents/apps/apps/app.json?ref=$head" --jq '.content' | tr -d '\n' | openssl base64 -d -A)
read -r version package < <(jq -er '[
  (.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))),
  ((.host.android.id // .app.id // .id) | select(type == "string" and test("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")))
] | @tsv' <<< "$manifest")
offset=0; [[ "$GITHUB_REPOSITORY" == disposabl-dev/disposabl ]] && offset=200
number=$((run_num + offset)); tag="exact-android-v$version-b$number"

response=$(mktemp); trap 'rm -f "$response"' EXIT
status=$(curl -sS --output "$response" --write-out '%{http_code}' -H "Authorization: Bearer $GH_TOKEN" -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/$GITHUB_REPOSITORY/releases/tags/$tag")
[[ "$status" == 404 ]] && { echo "Deploy app run $run_id published no new Android binary."; exit 0; }
[[ "$status" == 200 ]] || { echo "GitHub returned HTTP $status for $tag" >&2; exit 1; }
asset=$(jq -er --arg tag "$tag" 'select(.tag_name == $tag and (.draft or .prerelease | not)) | [.assets[] | select(.name == "app.aab" and .state == "uploaded")] | select(length == 1) | first' "$response" 2>/dev/null) || {
  echo "Deploy app run $run_id published no Android App Bundle (app.aab)."; exit 0
}
read -r asset_id digest < <(jq -er '[(.id | select(type == "number" and . > 0) | tostring), (.digest | select(test("^sha256:[0-9a-f]{64}$")))] | @tsv' <<< "$asset")
[[ $(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$tag" --jq '.object | select(.type == "commit") | .sha') == "$head" ]] || { echo "Release tag does not name deploy commit" >&2; exit 1; }
printf 'head=%s\nversion=%s\nnumber=%s\nasset=%s\ndigest=%s\npackage=%s\n' "$head" "$version" "$number" "$asset_id" "$digest" "$package" >> "$GITHUB_OUTPUT"
