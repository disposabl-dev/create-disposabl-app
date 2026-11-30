# Read or write a deployment environment value. Values for set arrive on stdin.
convex_env() (
  if [[ -n "${CONVEX_DEPLOY_KEY:-}" ]]; then
    cd "${GITHUB_WORKSPACE:?}/packages/backend" && bun run --silent convex env "$@"
  else
    bun --no-env-file "$(dirname "${BASH_SOURCE[0]}")/convex-relay.mjs" env "$@"
  fi
)
