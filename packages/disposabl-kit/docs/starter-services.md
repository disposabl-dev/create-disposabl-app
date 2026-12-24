# Starter services

## Deployment URLs and feedback

Set server variables on each Convex deployment. Use `DISPOSABL_SITE_URL` for the app’s public HTTPS origin, for example `https://orbit.disposabl.xyz`. Give previews their own origin. Without this variable the kit uses the deployment’s built-in `CONVEX_SITE_URL`. Checkout and portal returns use the same origin. Keep credentials out of client variables and the project manifest.

Choose one delivery mode for GitHub feedback.

| Mode | Convex configuration |
| --- | --- |
| Managed relay (default) | Zero feedback env vars. The kit saves reports to `feedbackReports`, signs a short-lived ES256 deployment JWT via Convex’s built-in `signJwt()`, and POSTs to `/api/feedback` on the app origin (`DISPOSABL_SITE_URL` or `CONVEX_SITE_URL`). Route `/api/feedback` at the branded origin to Disposabl’s relay. |
| Direct (self-hosted) | Set `FEEDBACK_GITHUB_REPO=owner/repo` and a repository-scoped `GITHUB_TOKEN`. Reports publish straight to GitHub without calling the relay. Partial or invalid GitHub config fails closed and keeps reports `pending`. |
| Single-repo relay | Set the direct credentials and pass `allowedIssuers` (or `resolveIssuer`) to `feedbackRelay(env, opts)` on `/api/feedback`. |

Submitted reports and attachments are always saved in the app’s `feedbackReports` table first (with secrets scrubbed from text fields). A background action then forwards the scrubbed report to `/api/feedback` with `Authorization: Bearer <deployment-jwt>` (5-minute ES256 token bound to `aud`, `reportId`, and the SHA-256 `bodyHash`). The relay looks up the registered root `CONVEX_CLOUD_URL` issuer (rejecting unknown issuers and `/components/...` sub-issuers), verifies the JWT against that deployment’s `/.well-known/jwks.json`, runs Decision 2 triage, and publishes to GitHub with its GitHub App installation token without exposing the private key or requiring per-app AI Gateway access.

After delivery is confirmed, attachment blobs are deleted from `_storage` and the row is marked `forwarded` with any returned issue metadata. If delivery fails or no destination is configured yet, the report remains `pending` with its attachments intact so it can be retried.

The relay must accept authenticated POSTs without redirects and return JSON. Reports and attachments are visible to repository readers. Text redaction is best effort. Screenshots and other binary attachments are passed through. The starter reserves the root Convex storage namespace for feedback attachments. Use the files component for private app uploads.

## Payments

Use `--features payments` when generating an app, or add `"payments"` to `features` in `disposabl.json`. It enables authentication. The separate `billing` option keeps the lightweight iOS management and restore controls.

1. Edit the public catalog in root `payments.ts`. The sample uses a monthly `pro_monthly` plan and a prepaid `credits_500` add-on. Match the feature ID, product IDs, price, and credits in Autumn. Set `autumnPlanId` or `sandboxAutumnPlanId` when provider IDs differ.
2. Set `AUTUMN_SECRET_KEY` on Convex. Start with a test key and configure hosted checkout and customer portal access. Sign in and open Account to view credits, buy, or manage a subscription. Prices and credits are checked on the server. Your app decides when to consume credits using the kit’s server billing helper.
3. For iOS, register matching products and the bundle ID in App Store Connect. Configure `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, and `APP_STORE_PRIVATE_KEY`. For Android, register the same products for the application ID and use the `monthly` base plan. Set `GOOGLE_PLAY_SERVICE_ACCOUNT` to the service account JSON. Rebuild native apps after enabling payments. One generates the Android bridge in `apps/app/generated/`.
4. Set a random `STORE_WEBHOOK_SECRET`. Configure store notifications to POST to `/payments/store?token=<secret>` on the deployment. Keep the full URL private. Notifications trigger provider verification. New purchases are bound to the signed-in user’s store token. The starter rejects unbound legacy purchases and mismatched sandbox and live transactions.
5. Test checkout, restoration, renewal, cancellation, and refunds with provider sandboxes before switching to live keys. Web and macOS use hosted checkout. iOS and Android use their native stores.

## Deleting accounts

The starter revokes sessions and API grants, clears sign-in identities, deletes the password record and desktop approvals, removes store-account bindings and schedules file cleanup. Keep the starter’s `@convex-dev/auth@2.1.0` patch installed until the upstream component exposes password deletion. If upgrading an existing app, install the matching patch before wiring `authPassword`.

Extend `onDelete` in `packages/backend/convex/users.ts` for app-specific records and retain the store-account cleanup. Deleting an account does not cancel subscriptions or remove records held by external services such as Autumn or GitHub. Review retention and cancellation instructions before publishing the legal pages.
