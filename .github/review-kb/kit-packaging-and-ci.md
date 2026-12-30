---
paths:
  - packages/disposabl-kit/**
  - packages/create-disposabl-app/**
  - .github/workflows/**
  - scripts/**
---
# Kit Packaging, Release Planner & CI Invariants

- **Starter archive exclusions (`pack.mjs`):** Keep repo-only tooling/config (`.greptile`, `.github/review-kb`, kit workflows, `bun.lock`, `packages/disposabl-kit`, `packages/create-disposabl-app`) excluded from `starter.tar`. Verify `npm pack --dry-run` and `git archive` contain zero leaked repo-only files or staged files shadowing workspace specs.
- **Release planner & OTA safety (`plan-release.ts`):** Any new `disposabl.json` field (`orientation`, `locales`, `seo`, etc.) or shared kit runtime module must be wired into `detectNativeChanges` / `detectFrontendChanges` across **all platforms including Android**, and `resolveApp()` must widen JSON strings before runtime narrowing. Any change to native bridge signatures (`PlayBilling.kt`, Swift/Kotlin bridges) requires a `updates.runtimeVersion` bump.
- **Platform spec ordering:** Regenerate `platforms.generated.json` before its first build consumer (`one export`, `static-docs`, `build:mcp-apps`).
- **Changelog gate (`check-changelog.ts`):** Watch `git diff --no-renames` — moving or deleting `CHANGELOG.md` must never exempt a PR from the changelog gate.
- **CI secret scoping & npm registry lookups:** Never share `CONVEX_DEPLOY_KEY`, npm publish tokens, or store/signing keys with `one check`, `lint`, `test`, or `one updates publish`. `npm view` checks must have bounded timeouts/retries and treat only explicit `E404` as unpublished (never `2>/dev/null || true` into a `1.0.1` version reset).
- **Zero-dep bundling & multi-arg checks:** Import pure submodules (`_semver.mjs`) when bundling CLI code so top-level `process.argv`/`readFileSync(0)` never execute on import. Run `node --check` per file (not multiple positional args in one invocation).
- **Native compiler verification:** Before deleting any `*.android.tsx`/`*.ios.tsx`/`*.macos.tsx` override, verify `@one/native-compiler` ships a runtime file for that target (not just `one check` types).
