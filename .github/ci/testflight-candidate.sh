#!/usr/bin/env bash
# The main deploy creates this release only when it builds a new iOS binary.
set -euo pipefail

run_id=${DEPLOY_RUN_ID:?Missing Deploy app run ID}
[[ "$run_id" =~ ^[1-9][0-9]*$ ]] || { echo "Expected a numeric run ID" >&2; exit 1; }

run=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run_id")
head=$(jq -er --arg repo "$GITHUB_REPOSITORY" '
  select(.name == "Deploy app" and .event == "push" and .head_branch == "main" and
    .conclusion == "success" and .head_repository.full_name == $repo)
  | .head_sha | select(test("^[0-9a-f]{40}$"))
' <<< "$run")
manifest=$(gh api "repos/$GITHUB_REPOSITORY/contents/apps/apps/app.json?ref=$head" --jq '.content' | tr -d '\n' | openssl base64 -d -A)
version=$(jq -er '.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))' <<< "$manifest")
bundle=$(jq -er '(.host.ios.id // .app.id // .id) | select(type == "string" and test("^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$"))' <<< "$manifest")
offset=0
[[ "$GITHUB_REPOSITORY" == disposabl-dev/disposabl ]] && offset=200
number=$(( $(jq -er '.run_number' <<< "$run") + offset ))
tag="exact-ios-v$version-b$number"

response=$(mktemp)
trap 'rm -f "$response"' EXIT
status=$(curl --silent --show-error --output "$response" --write-out '%{http_code}' \
  --header "Authorization: Bearer $GH_TOKEN" \
  --header 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/$GITHUB_REPOSITORY/releases/tags/$tag")
if [[ "$status" == 404 ]]; then
  echo "Deploy app run $run_id published no new iOS binary."
  exit 0
fi
[[ "$status" == 200 ]] || { echo "GitHub returned HTTP $status for $tag" >&2; exit 1; }
asset=$(jq -er --arg tag "$tag" --arg head "$head" '
  select(.tag_name == $tag and (.draft or .prerelease | not))
  | [.assets[] | select(.name == "app.ipa" and .state == "uploaded")]
  | select(length == 1) | first
' "$response")
digest=$(jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$asset")
asset_id=$(jq -er '.id | select(type == "number" and . > 0)' <<< "$asset")
tag_sha=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$tag" --jq '.object | select(.type == "commit") | .sha')
[[ "$tag_sha" == "$head" ]] || { echo "Release tag does not name deploy commit" >&2; exit 1; }
printf 'head=%s\nversion=%s\nnumber=%s\nasset=%s\ndigest=%s\nbundle=%s\n' \
  "$head" "$version" "$number" "$asset_id" "$digest" "$bundle" >> "$GITHUB_OUTPUT"
