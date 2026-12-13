set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
destination=${1:-$tmp}
package="$destination/$(npm pack --silent --pack-destination "$destination")"

# Exercise the same version command CI runs, with an isolated release history.
mkdir "$tmp/release"
cp package.json version.mjs "$tmp/release"
(
  cd "$tmp/release"
  git init -q
  git config user.name Test
  git config user.email test@example.com
  git commit -qm 'Initial starter' --allow-empty
  test "$(echo '{"version":"2.0.0"}' | node version.mjs)" = v3.0.0
  cp package.json published.json
  retry=$(node version.mjs < published.json)
  test -z "$retry"
  git commit -qm 'Fix the starter' --allow-empty
  test "$(node version.mjs < published.json)" = v3.0.1
  git commit -qm 'feat(web): add a route' --allow-empty
  test "$(node version.mjs < published.json)" = v3.1.0
  git commit -qm 'feat!: replace the CLI' --allow-empty
  test "$(node version.mjs < published.json)" = v4.0.0
)

# Compare the published CLI's output with a clean checkout, including dotfiles.
mkdir "$tmp/expected"
git -C ../.. archive HEAD | tar -xf - -C "$tmp/expected"
rm -r "$tmp/expected/packages/create-disposabl-app" \
      "$tmp/expected/.github/workflows/create-disposabl-app.yml"

cd "$tmp"
npx --offline --yes --package="$package" create-disposabl-app "my project"
diff -r expected "my project"

tar -xzf "$package"
bun package/index.mjs
diff -r expected my-app
if node package/index.mjs my-app; then
  echo 'Expected a non-empty directory to be rejected' >&2
  exit 1
fi
diff -r expected my-app
cd my-app
bun install --frozen-lockfile
