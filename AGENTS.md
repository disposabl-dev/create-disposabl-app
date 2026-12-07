# Skills, Publishing & Mobile Devices

- Repo skills live in `packages/skills/*/SKILL.md` (linked at `.agents/skills` and `.claude/skills`).
- First push of a new app goes to `main`; all subsequent changes use Preview PRs with a 5–30s verification video (`disposabl-verify-preview`), auto-publishing low-impact PRs and running a lite multi-agent council + `app.live` check for high-impact PRs (`disposabl-cicd`).
- Local dev works with cloud emulators on demand: start early in parallel with CI/builds via `disposabl devices start` (falling back immediately to local simulators/emulators + filing a bug if cloud 5xx), drive via `agent-device`, and run `disposabl devices stop` when done.
