# Convex backend

Run `bun install` at the repository root. From `packages/backend`, run the
following commands to select a development deployment and refresh `convex/_generated/`.

```sh
bun run generate:platforms
bunx convex dev --once
```

Commit the generated files and keep `.env.local` private. For local development,
use the [root environment file](../../.env.example). Copy the deployment name
from Convex’s `CONVEX_DEPLOYMENT` and use its `CONVEX_URL` value for
`VITE_CONVEX_URL`. Run `bun run dev` from the project root.

To check the backend
without creating an account, run the auth query. It should return `false`.

```sh
bunx convex run auth:isAuthenticated '{}'
```

## Authentication

The app and Convex read the same [disposabl.json](../../disposabl.json).

```json
{
  "name": "Disposabl",
  "id": "dev.disposabl.starter",
  "scheme": "disposabl-starter",
  "features": ["authentication"]
}
```

Remove `"authentication"` or omit `features` to hide the account UI and stop
sign-in, refresh, desktop approvals and the authenticated HTTP API and MCP
routes. Protected functions still require a user. The component registrations
and tables stay in place so adding the feature again preserves existing accounts.
Disabling the feature does not delete credentials or revoke existing sessions.
Still-valid sessions and keys may work again when the feature returns.
After either change, push the backend and rebuild the web and native apps.

Convex hosting and the pipeline supply the deployment URL automatically
for web, native and over-the-air builds. Set `SITE_URL`
on Convex to the web app's HTTPS origin if it differs from `CONVEX_SITE_URL`.
HTTP loopback is for local testing. A second device needs a reachable URL.

The homepage opens under the sign-up dialog at `/get-started`, `/signup` and
`/sign-up`. The sign-in dialog opens at `/login`, `/signin` and `/sign-in`,
including when returning to a pending MCP request.
Username and password work without extra provider credentials. Password
changes require the current password and sign out other sessions. There is
no email recovery or automatic linking of accounts by email.

### Optional providers

Set these variables only on the Convex deployment. Each button requires a
complete configuration and a supported browser or native system auth session.
For browser sign-in, the current origin must match `SITE_URL` or its default.

| Provider | Convex environment variables | Registered return URL |
| --- | --- | --- |
| Google web client | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | `$CONVEX_SITE_URL/oauth/google/callback` |
| Apple Services ID | `AUTH_APPLE_CLIENT_ID`, `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_PRIVATE_KEY` (PEM from the .p8 file) | `$CONVEX_SITE_URL/oauth/apple/callback` |

Apple requires a public HTTPS domain for its callback. iOS and Android use a
system browser session. The backend passes only a one-time code from
`/auth/mobile` to the fixed app callback. The initiating app keeps the matching
state. Before distributing an app, set a unique `scheme` and `id` in
[disposabl.json](../../disposabl.json). The app and backend both use
`<scheme>://auth/callback`. The Android application ID and Apple bundle ID
come from `id`. Rebuild and redeploy after changing either setting.

### Desktop sign-in

Choose **Continue in browser** or copy the sign-in link to a trusted browser
on another device. Sign in, check the account, then enter the eight-character
code from the requesting computer. Only approve a computer you intend to give
account access to. Anyone controlling that computer can use the resulting session.

The link contains a request ID. A fresh browser session is encrypted to the
requesting app's temporary public key. The desktop proves possession of a
separate secret to collect the result once, decrypts it and rotates the refresh
token. The request expires after five minutes or five incorrect attempts.
Native clients use the OS secure store where available and memory otherwise.

Shared [client](../disposabl-kit/client/auth) and [server](../disposabl-kit/server/auth)
code lives in the kit. Convex entry points and component imports stay in the
backend for discovery and code generation. The [Bun patch](../../patches/convex-auth.patch)
for Convex Auth 2.1.0 makes the provider environment declarations optional so
password-only deployments can start. It also sets the shared minimum for new
passwords to 8 characters. Existing passwords still work for sign-in.
Check both settings when updating the dependency.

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

## Web previews

The [pipeline](../../.github/workflows/pipeline.yml) uses a preview key to deploy the backend with `convex deploy --preview-name <branch>-<number>` and upload the web app to that same deployment. The [static hosting patch](../../patches/convex-static-hosting-preview.patch) passes `CONVEX_PREVIEW_NAME` to each Convex command during upload. Remove it when the hosting CLI supports named previews. The production key and OTA signing key are only used on pushes to `main`.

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
2. Set `VITE_CONVEX_URL` to the matching Convex client URL
   when running or building the web app. Use origins reachable from the
   browser, including when opening the link on a phone.
3. Serve `/connect` and `/login` from the web app with `Content-Security-Policy: frame-ancestors 'none'`.
   The static export includes `_headers` for hosts that support it.

The consent page uses the app's name, theme, and current Convex Auth session.
For a pending request, signed-out users go to `/login` with the original
`/connect?request=…` path encoded in `redirectTo`. Signing in returns them to
that request for an explicit decision. Only local consent requests are accepted
as return paths. The agent receives the decision through its registered redirect URI.
