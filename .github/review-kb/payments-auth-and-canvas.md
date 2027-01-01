---
paths:
  - packages/disposabl-kit/server/**
  - packages/disposabl-kit/client/payments/**
  - packages/disposabl-kit/client/auth/**
  - packages/disposabl-kit/canvas/**
  - scripts/dev.ts
---
# Payments, Auth & Disposabl Canvas Invariants

- **Payments upgrade & billing isolation:** Preserve legacy `storeAccounts` lookup/migration fallback (`users.storeToken`) with cursor pagination (`.paginate()`). Pass explicit `basePlanId`/`interval` through StoreKit & `PlayBilling.kt`. Fail closed on sandbox vs. live (`if (sandbox && !purchase.sandbox)`), never let sandbox receipts overwrite active live subscriptions, and expose an inline retry path when `store.load()` fails.
- **Convex Auth (`@convex-dev/auth` 2.1.0+):** `identity.subject` is passed directly (do not split legacy `userId|sessionId` unless verified in pinned `node_modules/`). Never bypass refresh-token TTL or drop returned expiry timestamps when persisting snapshots.
- **Canvas HTTP/security contract:** Always require per-instance `authToken` (including non-loopback `GET /` — unauthenticated `0.0.0.0` bind is `P0`), use port-namespaced `HttpOnly; SameSite=Strict` cookies (`canvas_token_<port>`) scoped strictly to asset fetches, block cross-port loopback CSRF (`parsed.host !== host`), never leak upstream `token`/`cookie` in `/api/state`, and flush HTTP `413` over `Connection: close` without synchronous `req.destroy()`.
- **Canvas state, concurrency & poll-window invariants:**
  - Serialize `/api/interact` with `syncQueue` and protect `comments.json` / store files with a cross-process lock (atomic rename alone loses concurrent CLI + server writes).
  - `/api/view` updates arrive faster than the UI's 2s poll: preserve unread changes without overwriting omitted fields to `null`, and keep `live: true` scoped to its own route when merging queued updates.
  - Clear hidden incompatible filters when switching targets (e.g., signed-in web `sessionId` → mobile), preserve `extraRoutes` on unscoped syncs, include session fingerprint in failed-attempt retry/dedup keys so re-login recovers, hold `warmRuntime` idle eviction leases *across* active work (start timer on release, not acquire), check `AbortSignal` per route, and memoize in-flight `closePromise` on re-entrant `SIGINT`/`SIGTERM`.
  - Match `planner.mjs` route extraction against helper-built routes in `routes.ts`, match CLI comment `screenId`/dimensions against UI pin filters, and reject unsupported `--orientation` flags for portrait-only mobile targets rather than silently capturing portrait as landscape.
  - Watch config parent directories (not single file inodes, which atomic rename breaks) and keep dynamic route-directory watchers and source fingerprints in sync as routes change.
  - Resolve child process stdout/stderr captures on `'close'` (not `'exit'`) and signal `-pid` process groups on timeout or teardown so spawned process trees do not leak.
  - Enforce a shared mobile concurrency cap across parallel capture lanes, and re-check `isDeferredForLive()` and `/health` *after* acquiring locks or permits before launching capture work.
  - Distinguish an explicit CLI `--session` from an inherited board `activeSessionId` on native/macOS targets so incompatible web session state never leaks into native captures while explicit session requests are honored or rejected cleanly.
