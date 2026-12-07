---
name: disposabl-changelog
description: Concise, conflict-free daily changelog workflow for Disposabl apps using .changelog/*.md fragments grouped by date and platform, served statically at /changelog, /changelog/<YYYY-MM-DD>#<platform>, /changelog.md, and /changelog.json.
---

# Disposabl Changelog — Daily & Platform-Grouped Updates

Every Disposabl app serves a public, SEO-friendly changelog automatically from `packages/disposabl-kit/server` with no database tables and no CI write-back commits:

- **`/changelog`** — Customer-facing daily timeline with platform filters (empty platforms are hidden automatically).
- **`/changelog/<YYYY-MM-DD>#<platform>`** — Static SEO-friendly day page with direct platform anchors (e.g. `/changelog/2026-12-07#web`, `/changelog/2026-12-07#ios`).
- **`/changelog.md`** & **`/changelog/<YYYY-MM-DD>.md`** — Plain Markdown for agents (`Accept: text/markdown` also works on `/changelog`).
- **`/changelog.json`** — Structured JSON for tools, CLI, MCP, and in-app "What's new?" surfaces.

## 1. Read History First

Before implementing a task, scan `.changelog/*.md` (and root `CHANGELOG.md` if present) to check what has already shipped or is in flight so you avoid duplicating or undoing recent work.

## 2. Add One Fragment per PR / Preview

Never edit a shared top-of-file changelog on parallel preview branches. Instead, add one small file per PR/preview in `.changelog/<YYYY-MM-DD>-<short-slug>.md` so concurrent previews merge without conflicts and coalesce automatically by day and platform.

### Single or shared platforms

```markdown
---
date: 2026-12-07
platforms: [web, ios]
title: Dark mode toggle
---

- Added system-aware light and dark theme switching in the header.
- Persisted theme choice across reloads.
```

### Multiple platforms with distinct notes

```markdown
---
date: 2026-12-07
title: Mobile navigation polish
---

### web
- Single-row mobile header with slide-over menu.

### ios
- Streamlined native sign-in sheet from the welcome screen.

### api
- Added pagination cursor support on list endpoints.
```

## 3. Canonical Platform Tags

Use canonical platform IDs from `disposabl.json`: `web`, `ios`, `android`, `macos`, `linux`, `windows`, `api`, `mcp`, `cli`, `typescript-sdk` (alias `sdk`), `claude-plugin`, `codex-plugin` (or omit for `general`).

## 4. Writing Rules

- **Keep it short:** 1–4 scannable bullets per platform, plain customer language, no essays.
- **No implementation leaks:** Describe what changed for the user, never internal file paths, database names, or test scaffolding.
- **One day, never spammed:** All fragments sharing the same `date` merge into a single day grouped by platform automatically.
- **Skip internal-only chores:** Only add a fragment for user-visible or API-visible changes.
