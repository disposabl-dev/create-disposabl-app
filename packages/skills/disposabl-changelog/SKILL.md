---
name: disposabl-changelog
description: Concise, conflict-free daily changelog workflow for Disposabl apps using .changelog/*.md fragments grouped by date and platform, statically pre-rendered at /changelog, /changelog/<YYYY-MM-DD>#<platform>, /changelog.md, and /changelog.json.
---

# Disposabl Changelog — Daily & Platform-Grouped Updates

Every Disposabl app serves a public, SEO-friendly, statically pre-rendered changelog automatically from `packages/disposabl-kit/server` with no database tables and no CI write-back commits:

- **`/changelog`** — Statically pre-rendered HTML with embedded JSON hydration (`#disposabl-changelog-data`) so first load renders immediately with zero client-fetch flash; empty platforms are hidden automatically.
- **`/changelog/<YYYY-MM-DD>#<platform>`** — Static SEO-friendly day page with day-scoped platform pills (hiding platforms with no updates on that day while keeping `All`) and direct anchors (e.g. `/changelog/2026-12-07#web`).
- **`/changelog.md`** & **`/changelog/<YYYY-MM-DD>.md`** — Plain Markdown for agents (`Accept: text/markdown` also works on `/changelog`).
- **`/changelog.json`** — Structured JSON for tools, CLI, MCP, and in-app "What's new" surfaces.

## 1. Read History First

Before implementing a task, scan `.changelog/*.md` (and root `CHANGELOG.md` if present) to check what has already shipped or is in flight so you avoid duplicating or undoing recent work.

## 2. Add One Fragment per PR / Preview

Never edit a shared changelog file on parallel preview branches. Add one small file per PR in `.changelog/<YYYY-MM-DD>-<short-slug>.md` so concurrent previews merge conflict-free and coalesce automatically by day and platform.

```markdown
---
date: 2026-12-07
platforms: [web, ios]
title: Dark mode toggle
---

- Added system-aware light and dark theme switching in the header.
- Persisted theme choice across reloads.
```

For distinct notes per platform, omit `platforms:` and use `### <platform>` headings (`### web`, `### ios`, `### api`).

## 3. Canonical Platform Tags & Writing Rules

- **Tags:** `web`, `ios`, `android`, `macos`, `linux`, `windows`, `api`, `mcp`, `cli`, `typescript-sdk` (alias `sdk`), `claude-plugin`, `codex-plugin` (or omit for `general`).
- **Keep it short:** 1–4 scannable bullets per platform in plain customer language, zero implementation leaks (no file paths, DB names, or test scaffolding). Skip internal-only chores.
