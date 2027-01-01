# Payments & Paywall Guide

_Apple App Store IAP, Google Play Billing, and Web + CLI Stripe checkout via Autumn with zero extra payment tables — plus store-compliant paywall requirements._

## 1. Minimum Setup (Env Vars + Catalog)

`@disposabl/kit` owns the billing backend, receipt verification, webhooks, CLI checkout links, and headless hooks. Your app declares its catalog and Convex env vars.

### Step 1 — Enable `"payments"` in `disposabl.json`

Pass `--features payments` when scaffolding or add `"payments"` to `features` in root `disposabl.json` (auto-enables `authentication` and `billing`):

```json
{
  "features": ["authentication", "payments"],
  "platforms": ["web", "android", "ios", "macos", "api"]
}
```

### Step 2 — Define your catalog in root `payments.ts`

```ts
import { definePaymentsCatalog } from '@disposabl/kit/payments'

export const catalog = definePaymentsCatalog({
  creditFeature: 'credits',
  plans: [
    {
      id: 'pro_monthly',
      kind: 'subscription',
      name: 'Pro Monthly',
      tagline: '1,000 credits every month',
      dollars: 10,
      credits: 1000,
      interval: 'month',
    },
    {
      id: 'pro_yearly',
      kind: 'subscription',
      name: 'Pro Annual',
      tagline: '1,000 credits every month · billed yearly',
      dollars: 96,
      credits: 1000,
      interval: 'year', // Play basePlanId defaults to "yearly" (override via basePlanId)
    },
  ],
  topups: [
    {
      id: 'credits_500',
      kind: 'topup',
      name: 'Credit pack',
      tagline: '500 non-expiring credits',
      dollars: 5,
      credits: 500,
    },
  ],
})
```

Match each product's `id`, price, interval, and `creditFeature` in Autumn (and App Store Connect / Play Console for mobile). Set `autumnPlanId` or `sandboxAutumnPlanId` only when Autumn's plan ID differs from the store SKU.

### Step 3 — Set Convex environment variables

Set only the variables for the rails you ship. Keep secrets on Convex (never in `apps/app/` or `disposabl.json`).

| Surface | Convex env vars | Notes |
| --- | --- | --- |
| **Web, macOS & CLI (Stripe via Autumn)** | `AUTUMN_SECRET_KEY` (`am_sk_test_*` or `am_sk_live_*`) | Required for all payments. Redirects return to `DISPOSABL_SITE_URL` (or `CONVEX_SITE_URL`). |
| **iOS IAP (StoreKit 2)** | `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, `APP_STORE_PRIVATE_KEY` | App Store Connect → Integrations → In-App Purchase API key (`.p8`). Bundle ID from `disposabl.json` (`id`). |
| **Android IAP (Play Billing)** | `GOOGLE_PLAY_SERVICE_ACCOUNT` | Google Cloud service account JSON with *View financial data* & *Manage orders and subscriptions* in Play Console. Package ID from `disposabl.json` (`androidId` or `id`). |
| **Store Webhooks** | `STORE_WEBHOOK_SECRET` | Random secret. Point **App Store Server Notifications V2** (Prod + Sandbox) and **Google Play RTDN (Pub/Sub push)** to `https://<your-convex-site>/payments/store?token=<STORE_WEBHOOK_SECRET>`. |

### Step 4 — Starter wiring (already configured)

- **Schema (`packages/backend/convex/schema.ts`):** Zero extra payment tables — `authTables.users` stores `storeToken: v.optional(v.string())` (`by_storeToken`), erased atomically on account deletion.
- **Backend (`packages/backend/convex/payments.ts`):** `paymentsApi({ env, features, catalog })` exports client actions (`current`, `open`, `prepare`, `sync`), internal V8 actions (`reconcile`, `checkCredits`, `deductCredits`), and CLI/HTTP/MCP commands (`balance`, `checkout`, `portal`).
- **Webhook (`packages/backend/convex/http.ts`):** Passing `{ payments: { env, catalog } }` to `createHttpRouter(...)` mounts `POST /payments/store` automatically.
- **Android bridge (`apps/app/one.config.ts`):** `configurePayments(app, import.meta)` generates `PlayBilling.kt`, `one.android.json`, and `store.android.ts` when `android` + `payments` are enabled. Rebuild native binaries after toggling `"payments"`.

### Step 5 — CLI & Web checkout

After `bun run --cwd packages/backend generate:platforms`:

```sh
<app> payments balance                           # Credits, active plan, source, catalog IDs
<app> payments checkout --product-id pro_monthly # Hosted Stripe checkout URL (defaults to first plan)
<app> payments portal                            # Hosted Stripe customer billing portal URL
```

On Web and macOS, `usePayments(...).buy(product)` calls `api.payments.open({ productId })` and redirects to Autumn's hosted Stripe Checkout; `manage()` opens the Customer Portal.

## 2. How `@disposabl/kit` Payments Logic Works

```mermaid
flowchart LR
  Web["Web / macOS / CLI"] -->|open / checkout / portal| API["Convex paymentsApi (V8)"]
  IOS["iOS (StoreKit 2)"] -->|prepare -> users.storeToken| API
  Android["Android (PlayBilling.kt)"] -->|prepare -> users.storeToken| API
  IOS -->|sync receipt| API
  Android -->|sync receipt| API
  Webhooks["Apple V2 / Play RTDN\nPOST /payments/store"] --> API
  API -->|Verify directly| Stores["Apple StoreKit API\n& Google Play API"]
  API -->|Single source of truth| Autumn["Autumn + Stripe"]
```

- **Zero-table binding (`users.storeToken`):** `prepare` stores a server-generated RFC 4122 UUID on `users.storeToken` (passed as StoreKit 2 `appAccountToken` / Play `obfuscatedAccountId`). Webhooks resolve the user via `.withIndex("by_storeToken")`; account deletion erases `storeToken` atomically so late webhooks fail closed.
- **Authoritative server verification:** `sync` and `POST /payments/store` verify transactions directly against Apple (`api.storekit.apple.com`) or Google (`androidpublisher.googleapis.com`). On Android, the server acknowledges subscriptions (avoiding Google's 3-day auto-refund) and consumes top-ups after crediting.
- **Sandbox & TestFlight isolation:** Test deployments (`am_sk_test_*`) reject live/unmarked receipts fail-closed. Production (`am_sk_live_*`) checks Apple Production first, falls back to Apple Sandbox on `404` (required by App Store Review/TestFlight), accepts Play License Testers, prefixes sandbox subs (`apple_sandbox_*` / `google_sandbox_*`), and blocks sandbox from replacing live paid subs. Point public TestFlight betas at staging (`am_sk_test_*`) since Autumn shares one credit balance per environment.
- **Integrity, cross-store guard & metering:** `autumn.ts` validates live Autumn prices/intervals/credits against `payments.ts`. Active subscribers on one store are routed to manage there instead of double-subscribing. Gate metered work with `internal.payments.checkCredits` and settle with `internal.payments.deductCredits` (`idempotencyKey`).

## 3. Paywall Requirements & Store Compliance

Start from `apps/app/components/PaymentsPanel.tsx` — a starter wrapper around `@disposabl/kit/client/payments/ui` (`headline`, `proof`, `featuredPlanId`, `site`, `disclosure`) — and either customize it or replace it with a bespoke paywall built directly on `PaymentsProvider` + `usePayments` / `usePaymentsSession()`. Follow [design-craft.md](./design-craft.md) (`tabular-nums`, `>= 44px` targets including Restore/Legal links, theme tokens).

### Platform & Recovery States
- **iOS & Android:** Render localized store prices from `offers?.[product.id]?.price` (never hardcoded USD), reserve skeleton space while loading, and purchase via native StoreKit 2 / Play Billing (`usePayments`) rather than external Stripe links unless store policy permits.
- **Web & macOS:** Show catalog prices with `tabular-nums`, open Autumn's hosted Stripe Checkout, and expose **Manage subscription**.
- **States:** Guard double-taps (`busy`, spin only `pendingProductId`); treat cancellation quietly (`{ status: "cancelled" }`); surface `One.Purchases.ConnectionError` with an offline retry message; handle `pending`/Ask-to-Buy; show errors inline with **Retry** / **Restore purchases**; rely on `usePayments` foreground refresh.

### Mandatory Store Review Checklist (Apple 3.1.2 & Google Play)
- [ ] **Plan name, billing duration, and localized store price** (`offers[product.id].price`) next to the purchase CTA.
- [ ] **Trial / intro terms** (if used): trial length, post-trial price, and frequency stated plainly before purchase.
- [ ] **Auto-renewal & cancellation disclosure** directly on the paywall (charged at confirmation; auto-renews unless canceled >= 24h before period end in store settings).
- [ ] **Working Terms of Use & Privacy Policy links** on the paywall (`/legal/terms-of-use`, `/legal/privacy` via `@disposabl/kit/routes`).
- [ ] **Working Restore Purchases** (`usePayments().restore`) on mobile and **Manage subscription** (`usePayments().manage`) for active subscribers.
- [ ] **In-app account deletion** wired (`api.users.deleteAccount`, erases `users.storeToken` atomically).

Verify light + dark layouts via [workflow.md](./workflow.md) and test live purchase, restore, renewal, and cancellation in TestFlight / Play Internal Testing before launch.
