# Starter services

## Deployment URLs and feedback

Set server variables on each Convex deployment. Use `DISPOSABL_SITE_URL` for the app’s public HTTPS origin, for example `https://orbit.disposabl.xyz`. Give previews their own origin. Without this variable the kit uses the deployment’s built-in `CONVEX_SITE_URL`. Checkout and portal returns use the same origin. Keep credentials out of client variables and the project manifest.

Choose one delivery mode for GitHub feedback.

| Mode | Convex configuration |
| --- | --- |
| Managed relay (default) | Zero feedback env vars. The kit saves reports to `feedbackReports`, signs a short-lived ES256 deployment JWT via Convex’s built-in `signJwt()`, and POSTs to `/api/feedback` on the app origin (`DISPOSABL_SITE_URL` or `CONVEX_SITE_URL`). Route `/api/feedback` at the branded origin to Disposabl’s relay. |
| Direct (self-hosted) | Set `FEEDBACK_GITHUB_REPO=owner/repo` and a repository-scoped `GITHUB_TOKEN`. Reports publish straight to GitHub without calling the relay. Partial or invalid GitHub config fails closed and keeps reports `pending`. |
| Single-repo relay | Set the direct credentials and pass `allowedIssuers` (or `resolveIssuer`) to `feedbackRelay(env, opts)` on `/api/feedback`. |

Submitted reports and attachments are always saved in the app’s `feedbackReports` table first (with secrets scrubbed from text fields). A background action then forwards the scrubbed report to `/api/feedback` with `Authorization: Bearer <deployment-jwt>` (5-minute ES256 token bound to `aud`, `reportId`, and the SHA-256 `bodyHash`). The relay looks up the registered root `CONVEX_CLOUD_URL` issuer (rejecting unknown issuers and `/components/...` sub-issuers), verifies the JWT against that deployment’s `/.well-known/jwks.json`, runs automated triage, and publishes to GitHub with its GitHub App installation token without exposing the private key or requiring per-app AI Gateway access.

After delivery is confirmed, attachment blobs are deleted from `_storage` and the row is marked `forwarded` with any returned issue metadata. If delivery fails or no destination is configured yet, the report remains `pending` with its attachments intact so it can be retried.

The relay must accept authenticated POSTs without redirects and return JSON. Reports and attachments are visible to repository readers. Text redaction is best effort. Screenshots and other binary attachments are passed through. The starter reserves the root Convex storage namespace for feedback attachments. Use the files component for private app uploads.

### Reporting bugs, improvements, feature requests & RFCs

Both humans and coding agents can file bugs, UX improvements, feature proposals, or RFCs:

- **Your app's own bugs & feedback:** Use your app's in-app `FeedbackDialog`, generated CLI (`<your-cli> feedback report` — `disposabl-starter` in the starter repo), or MCP (`feedback_report` / `feedback_createUploadUrlForAgent`).
- **Disposabl platform, `@disposabl/kit`, or `create-disposabl-app` bugs, features & RFCs:** Use the `disposabl` CLI directly (`disposabl feedback report --kind bug|feedback --title "[RFC] ..."`).

```sh
# Report a bug against your app (replace `disposabl-starter` with your app's CLI bin name)
disposabl-starter feedback report --kind bug --title "Crash on empty list" --platform ios --message "Steps to reproduce..."

# Report a Disposabl / @disposabl/kit / create-disposabl-app bug, feature request, or RFC
disposabl feedback report --kind feedback --title "[RFC] Offline draft sync" --message "## Problem
...

## Proposal
...

## Alternatives
..."

# Attach files or screenshots (max 5 files, 10 MB each)
disposabl-starter feedback create-upload-url-for-agent
# POST bytes to uploadUrl -> { storageId }, then pass:
# --attachments '[{"storageId":"<id>","filename":"screen.png","contentType":"image/png"}]'
```

Optional flags: `--context '<json>'`, `--platform <web|ios|android|macos|cli|backend|ci>`, and `--fingerprint <8-64 hex>` (deduplicates recurring reports onto the existing open GitHub issue). Reports are scrubbed best-effort and auto-labeled (`bug`/`feedback`, `enhancement`, `ux`, `docs`, `priority:*`, `source:*`, `platform:*`).

## Payments

Read [payments.md](./payments.md) for the complete minimum-setup env var table, Apple StoreKit 2 + Google Play Billing + Autumn Stripe (Web & CLI) architecture, zero-table `users.storeToken` binding, and paywall design + App Store / Play Store review checklist.

Quick start: enable `"payments"` in `disposabl.json`, match your products in root `payments.ts`, set `AUTUMN_SECRET_KEY` (plus Apple/Play keys and `STORE_WEBHOOK_SECRET` for mobile), and customize `apps/app/components/PaymentsPanel.tsx`.

## Deleting accounts

The starter revokes sessions and API grants, clears sign-in identities, deletes the password record and desktop approvals, erases the user document (including its `storeToken` binding atomically) and schedules file cleanup. Keep the starter’s `@convex-dev/auth@2.1.0` patch installed until the upstream component exposes password deletion. If upgrading an existing app, install the matching patch before wiring `authPassword`.

Extend `onDelete` in `packages/backend/convex/users.ts` for app-specific records. Deleting an account does not cancel subscriptions or remove records held by external services such as Autumn or GitHub. Review retention and cancellation instructions before publishing the legal pages.
