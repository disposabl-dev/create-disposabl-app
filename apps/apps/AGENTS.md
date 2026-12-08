<!-- exact:begin (exact new writes this block; bun exact.mjs update rewrites it) -->
# apps: an Exact app

Run `bun exact.mjs --help` first to create `.exact/checkout` (override with `EXACT=<checkout>`).
Files: `app.contract` (view), `app.ts` (data module), `app.test.contract` (tests), `app.json` (manifest — set `app.name` and `app.id` before building).
Docs: `.exact/checkout/docs/start-here.md` (or `start-here-site.md`), `bun exact.mjs pattern [name]`, `bun exact.mjs contract vocab [name]`, `bun exact.mjs docs <words>`.
Commands: `bun exact.mjs verify [ios|android]`, `bun exact.mjs share` (iPhone link), `bun exact.mjs update [--without <platform>]`, `bun exact.mjs help`.
Native setup check: `bun .exact/checkout/scripts/exact.mjs setup --check` (`--platform ios --device` for phone).
Generated, so don't edit: `exact.mjs` and this block.

## Feedback (required)

Record doc gaps, workarounds, or confusing commands via `bun exact.mjs feedback note "<what happened>"` (check `bun exact.mjs feedback status`; skip under `never`).
<!-- exact:end -->

## Translations

- Use `t("key")` for all app-authored UI copy in Contract and keep every catalog under `strings/` in sync.
- Use `{name}` placeholders with `t("key", name=value)` and identical placeholder names across languages.
- Render user content as data and map error codes to literal `t()` keys. The locale picker is generated from `strings/*.json`.
