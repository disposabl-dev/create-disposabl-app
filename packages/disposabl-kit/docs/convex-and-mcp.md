# Convex State Machines & MCP Apps

_Backend lifecycle and AI-host UI patterns pre-installed in every Disposabl app. Pair with `packages/backend/node_modules/convex/docs/what-to-use-when.md`._

## 1. Convex State Machines (`@convex-dev/state-machines`)

Use a state machine for any table row that moves through stages over time where allowed actions, valid fields, or deadlines depend on the stage (orders, bookings, jobs, subscriptions, approvals, previews, deployments, lobbies). Keep non-lifecycle tables (profiles, settings, logs) as plain Convex tables; if a non-machine table has a `kind`-tagged `state` field, list `"table.field"` in `notMachines` in `convex/machines.ts` (and if you customize ESLint with a local `packages/backend/eslint.config.mjs` extending `@disposabl/kit/eslint.config`, also pass `-c eslint.config.mjs` instead of `-c "$(disposabl-kit eslint-config)"` in `packages/backend/package.json`'s `lint` script).

1. **Tagged union schema (`packages/backend/convex/schema.ts`):**
   - Put stage-specific fields inside a required `state: v.union(v.object({ kind: v.literal("..."), ... }), ...)`.
   - Avoid `v.optional(...)` beside `state` on a machine table (`machines/no-optional-on-machine-tables`).
   - Add compound indexes for timer deadlines: `.index("by_state_<field>", ["state.kind", "state.<field>"])`.
2. **Machine definition & guarded builders (`packages/backend/convex/functions.ts`):**
   - Write plain-sentence `description` fields on the machine, every state, every transition, and every timer (`diagrams:check` fails if missing). For self-transitions (including timer deadline refreshes), omit `to`.
   - Register machines in `packages/backend/convex/machines.ts` (`defineMachines`).
   - Import `mutation`, `internalMutation`, `internalQuery`, and `platform` from `./functions` — never call `ctx.db.insert`/`patch`/`replace`/`delete` directly on a machine table (`machines/no-direct-state-writes`). Use `machine.create`, `machine.send`, `machine.trySend`, `machine.purge`, and `machine.inspect(ctx, id)` for reactive UI action states.
3. **Timers, viewer security & migrations:**
   - Use `{ at: "deadlineField", after: MS }` (library-owned fixed deadline) or `{ at: "deadlineField" }` (effect-refreshed deadline) — never per-row `ctx.scheduler.runAt` loops for expiration.
   - Keep `viewer.ts` functions `internalQuery` (never expose `viewer.defineFunctions()` publicly without a verified admin check).
   - Run `bun run --cwd packages/backend diagrams` after changing machine rules (`bun run check` and `bun run lint` verify `diagrams:check`). Use widen → backfill → narrow (plus `machines.wakeTimerLoop`) for live migrations.

## 2. Optimistic Updates (Default for Interactive UI)

Wire Convex `withOptimisticUpdate` on toggles, creates, reorders, and deletes so user actions feel instantaneous and reconcile automatically on server response.

## 3. MCP Apps (`io.modelcontextprotocol/ui`)

Render any React component in `apps/app/components/` as an interactive MCP App inside Claude, ChatGPT, or VS Code by adding **one `ui` line** to an MCP-exposed `platform.internalQuery`, `internalMutation`, or `internalAction`:

```ts
export const list = platform.internalQuery({
  platforms: true,
  ui: "components/items/ItemsListView", // or { component, title, description }
  description: "List your items.",
  args: { userId: v.id("users") },
  returns: v.array(itemValidator),
  handler: ...,
});
```

Inside the shared `*View.tsx`, read tool data with `useMcpApp()` from `@disposabl/kit/client/mcp` (safe on Web/iOS/Android/macOS — returns `null` outside MCP hosts):

```tsx
import { useMcpApp } from '@disposabl/kit/client/mcp'

export function ItemsListView({ items: itemsProp, onToggle }: Props) {
  const mcp = useMcpApp<Item[]>()
  const items = itemsProp ?? (Array.isArray(mcp?.data) ? mcp.data : [])
  // Note: each `callTool` replaces `mcp.data` with its return payload — either return the
  // refreshed `Item[]` list or narrow `mcp.data` when mixing list and detail payloads.
  const handleToggle =
    onToggle ?? (mcp ? (item) => void mcp.callTool('items_toggle', { itemId: item._id }) : undefined)
  return (...)
}
```

- **Hard rule (`disposabl/valid-mcp-ui`):** Never import `convex/react` (directly or transitively) inside the shared `*View.tsx` — keep `useQuery`/`useMutation` in the outer `*Screen.tsx` wrapper so the view works with props in the app and `useMcpApp()` in MCP hosts.
- `bun run build` automatically runs `build-mcp-apps.ts`, bundling `/_mcp-apps/<slug>.html` into `apps/app/dist/static/` with host theme sync and `one`/`one/ui` shims.
