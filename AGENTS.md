# Disposabl At-a-Glance (`packages/skills/*/SKILL.md` → `.agents/skills`, `.claude/skills`)

## Publishing & Previews (`disposabl-cicd`, `disposabl-verify-preview`)
- **First push** (no published code / `app.prod == null && app.live == null`) → push directly to `main`.
- **All follow-up changes** → isolated worktree + Preview PR (`disposabl previews`) + 5–30s embedded `## Verification` video.
- **Low-impact PR** → auto-publish when green. **High-impact PR** → lite council review (2–3 diverse available frontier models/harnesses) + check `app.live` (`disposabl apps get`): auto-publish if `app.live` is absent or human review isn't needed; else ask human.

## Local Dev & Cloud Emulators (`disposabl devices`)
- Code locally; warm cloud iOS/Android/Duo emulators in parallel with CI via `disposabl devices start`, drive via `agent-device`, run `disposabl devices stop` when done. On cloud 5xx: file `disposabl feedback submit` and fall back to local simulators/emulators.

## Native & Engineering Guardrails (`disposabl-product-craft`, `disposabl-build-app`)
- **OS parity:** Apple = Liquid Glass; Android = Material 3 (never glass; explicit `if android` surface fill on custom `<dialog>`). Never fake native `<header>`/`×` buttons with `appearance="none"` or `navigationBar="none"`.
- **Mobile web file input:** Overlay button (`position="absolute" inset=0 opacity=0`), never `display="none"` + `showPicker()`. Zero unnecessary manual env vars.
