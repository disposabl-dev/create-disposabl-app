<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

`node_modules/convex/docs/index.md` lists every page.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->

## Native State Machines

This backend uses `@convex-dev/state-machines` natively (`convex/machines.ts`, `convex/functions.ts`, `convex/viewer.ts`, and `docs/diagrams.md`).
- Model multi-stage entity lifecycles with `defineMachine` and tagged `state: v.union(...)` schemas; register every machine in `convex/machines.ts`.
- Use the guarded builders from `convex/functions.ts` (`mutation`, `internalMutation`, `internalQuery`, `platform`) instead of raw `_generated/server` mutation builders.
- Run `bun run diagrams` after changing machine rules so `docs/diagrams.md` stays in sync (`diagrams:check` runs in `lint` and `check`).
- Read `.agents/skills/convex-state-machines/SKILL.md` for full conventions and testing patterns.
