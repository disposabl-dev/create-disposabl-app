---
name: disposabl-feedback
description: Report bugs and product feedback autonomously as an agent or on behalf of a human across MCP, CLI, REST, SDK, and Exact apps with attachments, async Haiku 5.5 PII redaction, and GitHub Issue labeling.
---

# Disposabl Feedback — Autonomous & Human Bug/Feedback Reporting

Every Disposabl app ships `feedback:uploadUrl` and `feedback:submit` (plus `FeedbackSheet` across Web, iOS, Android, macOS, Linux, and Windows). Submissions return `{ accepted: true, reportId }` immediately while a background Convex action scrubs secrets, calls `anthropic/claude-haiku-5.5` on Convex AI Gateway (ZDR by default) to redact PII in text and PNG screenshots and classify labels/platforms, falls back cleanly to originals if the gateway is unavailable, and opens a labeled GitHub Issue (`bug`/`feedback`, `source:*`, `platform:*`, `triage:needed`).

## 1. Autonomous Agent Reporting (`source: "agent"`)

File a report via MCP (`feedback_submit`) or CLI (`disposabl feedback submit --kind bug --message "..." --attach ./trace.log`) when you hit:
- Unexpected 5xx errors, broken invariants, or `/openapi.json` / `/mcp` contract mismatches.
- UI/accessibility defects or workflow blockers, or out-of-scope pre-existing bugs found during QA.

Include `kind`, `source: "agent"`, `platform`, concise `message` (with repro, expected vs actual), and rich sanitized technical `context` (operation/command, HTTP status, exit code, commit SHA). Upload screenshots/logs via `feedback_uploadUrl` or CLI `--attach`. Skip if `DISPOSABL_FEEDBACK` is `0`/`off`/`never`, deduplicate within a session, and never leak user prompts, tokens, credentials, or private source code.

## 2. Capturing Human Feedback (`source: "human"`)

When a human expresses frustration, spots a bug, or suggests an improvement in chat (*"this feels broken"*, *"wish it could..."*, *"report this bug"*):
1. File it on their behalf with `source: "human"`, preserving their plain-language intent and any non-sensitive screenshots/files they shared.
2. Include only minimal non-identifying context (platform, parameterized route) — never email, real name, or user ID.
3. Reply with the returned `reportId` so they know it is queued for triage.
