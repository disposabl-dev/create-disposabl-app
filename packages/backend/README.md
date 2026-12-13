# Convex backend

Run `bun install` at the repository root. From `packages/backend`, run the
following commands to select a development deployment and refresh `convex/_generated/`.

```sh
bun run generate:platforms
bunx convex dev --once
```

Commit the generated files and keep `.env.local` private. To check the backend
without creating an account, run the auth query. It should return `false`.

```sh
bunx convex run auth:isAuthenticated '{}'
```

## Exposing an internal function

Use the kit builders in a TypeScript module under `convex/`. For example,
`convex/users.ts` exposes this query at `GET /api/users/me` and as the
`users_me` MCP tool.

```ts
import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import { components } from "./_generated/api";

export const me = internalQuery({
  platforms: true,
  description: "Read your username.",
  args: { userId: v.id("users") },
  returns: v.object({ username: v.union(v.string(), v.null()) }),
  handler: async (ctx, { userId }) => ({
    username: await ctx.runQuery(components.authUsername.public.getUsername, { userId }),
  }),
});
```

Omit `platforms` or set it to `false` to keep a function private. Set it to
`true` for both platforms, or select them individually with
`{ api: true, mcp: false }` or `{ api: false, mcp: true }`. Exposed functions
must declare `userId: v.id("users")`. The kit supplies it from the credential.
Check ownership of each resource in the handler.

| Definition | HTTP method | Arguments |
| --- | --- | --- |
| `internalQuery` | GET | Query parameters or one URL-encoded JSON object in `?args=` |
| `internalMutation`, `internalAction` | POST | JSON object in the body |
| Any of these with `destructive: true` | DELETE | JSON object in the body |

Routes follow `/api/<module>/<export>`. A trailing `internal` module segment
is omitted, so `convex/items/internal.ts` exporting `save` becomes
`/api/items/save`. Tool and scope names use underscores, such as `items_save`.
Use `description` to explain the operation in the tool listing and consent page.

Run `bun run dev` in this package for automatic module discovery. Commit
`platforms.generated.ts` with the Convex generated files. `bun run deploy`
refreshes it before deployment. If running the Convex CLI directly, run
`bun run generate:platforms` first. Keep exposed definitions in the Convex
runtime. For Node dependencies, call a separate Node action from the handler.

## Keys and requests

From a signed-in Convex client, call
`client.action(api.platformKeys.createApiKey, { name: "CLI" })` and save the
returned `apiKey` once. The optional `scopes` array limits the key to named
operations. By default the key grants all currently exposed operations.
Use the `platformKeys.listConnections` query and `platformKeys.revokeConnection`
mutation with `{ id }` to manage access.

Use the HTTP actions origin (`CONVEX_SITE_URL`) with a bearer key. Send the
arguments directly. The kit validates them and handles Convex serialization.
The second example assumes a `save` mutation accepting `title` and `tags`.

```sh
curl "$CONVEX_SITE_URL/api/users/me" -H "Authorization: Bearer $API_KEY"
curl "$CONVEX_SITE_URL/api/items/save" -H "Authorization: Bearer $API_KEY" \
  --json '{"title":"Draft","tags":["work"]}'
```

## MCP and browser consent

Point the MCP client at `$CONVEX_SITE_URL/mcp`. It accepts a personal
key or OAuth. OAuth grants apply only to the requested MCP tools.

For Convex hosting, push the backend to your selected development or preview
deployment first. Then run `bun run upload:web` from `packages/backend`.
The hosting CLI supplies the deployment's `VITE_CONVEX_URL` to the web build.
Consent defaults to `$CONVEX_SITE_URL/connect`, so no extra variables are
needed when the app and the HTTP actions share an origin. The backend serves
`/connect` and `/login` with framing disabled. The `bun run deploy`
command deploys the backend and web app together and targets production by
default.

For a separately hosted web app, configure both origins explicitly.

1. Set `SITE_URL` on the Convex deployment to the web app origin, for example
   `bunx convex env set SITE_URL https://app.example.com`.
2. Set `VITE_CONVEX_URL` (or `CONVEX_URL`) to the matching Convex client URL
   when running or building the web app. Use origins reachable from the
   browser, including when opening the link on a phone.
3. Serve `/connect` and `/login` from the web app with `Content-Security-Policy: frame-ancestors 'none'`.
   The static export includes `_headers` for hosts that support it.

The consent page uses the app's name, theme, and current Convex Auth session.
For a pending request, signed-out users go to `/login` with the original
`/connect?request=…` path encoded in `redirectTo`. Signing in returns them to
that request for an explicit decision. Only local consent requests are accepted
as return paths. The agent receives the decision through its registered redirect URI.
