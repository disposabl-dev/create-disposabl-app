# Payments & Paywall Guide

_How `@disposabl/kit` handles Apple App Store IAP, Google Play Billing, and Web + CLI Stripe checkout via Autumn with zero extra payment tables — and how to design high-converting, store-compliant custom paywalls._

---

## 1. Minimum Setup (Env Vars + Catalog)

`@disposabl/kit` owns the entire billing backend, store receipt verification, webhooks, CLI checkout links, and headless mobile/web hooks. Your app only declares its products and sets deployment environment variables.

### Step 1 — Enable `"payments"` in `disposabl.json`

Pass `--features payments` when creating an app, or add `"payments"` to `features` in root `disposabl.json` (this automatically enables `authentication` and `billing`):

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
      interval: 'year', // Play Console basePlanId defaults to "yearly" (override with basePlanId)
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

Match each product's `id`, price, billing interval, and `creditFeature` in Autumn (and in App Store Connect / Google Play Console when shipping mobile). Use `autumnPlanId` or `sandboxAutumnPlanId` only when Autumn's plan ID differs from the store SKU.

### Step 3 — Set Convex environment variables

Set only the variables for the payment rails you ship. Keep every secret strictly on the Convex deployment (never in `apps/app/` or `disposabl.json`).

| Surface | Convex env vars | Notes |
| --- | --- | --- |
| **Web, macOS & CLI (Stripe via Autumn)** | `AUTUMN_SECRET_KEY` (`am_sk_test_*` or `am_sk_live_*`) | Required for all payments. Start with `am_sk_test_*`; configure Stripe Checkout & Customer Portal in Autumn. Checkout/portal redirects return to `DISPOSABL_SITE_URL` (or `CONVEX_SITE_URL`). |
| **iOS In-App Purchases (StoreKit 2)** | `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, `APP_STORE_PRIVATE_KEY` | App Store Connect → Users & Access → Integrations → In-App Purchase API key (`.p8`). Bundle ID comes automatically from `disposabl.json` (`id`). |
| **Android In-App Purchases (Google Play Billing)** | `GOOGLE_PLAY_SERVICE_ACCOUNT` | Full JSON of a Google Cloud service account granted *View financial data* & *Manage orders and subscriptions* in Play Console. Package ID comes from `disposabl.json` (`androidId` or `id`). |
| **Store Webhooks (Renewals, Refunds, Cancellations)** | `STORE_WEBHOOK_SECRET` | Random secret string. Point **App Store Server Notifications V2** (Production + Sandbox) and **Google Play RTDN (Pub/Sub push)** to `https://<your-convex-site>/payments/store?token=<STORE_WEBHOOK_SECRET>`. |

### Step 4 — Minimal backend & native wiring (already wired in the starter)

- **Schema (`packages/backend/convex/schema.ts`):** **Zero separate payment tables.** `authTables.users` already includes `storeToken: v.optional(v.string())` indexed by `by_storeToken`, so deleting a user atomically erases their store binding too.
- **Backend (`packages/backend/convex/payments.ts`):** One `paymentsApi({ env, features, catalog })` call exports:
  - Client actions: `current`, `open` (Stripe Checkout & Customer Portal), `prepare`, `sync`
  - Internal V8 actions (no `"use node"`): `reconcile`, `checkCredits`, `deductCredits`
  - Exposed CLI / HTTP API / MCP commands (auto-discovered by `disposabl-kit platforms` when `payments` is enabled): `balance`, `checkout`, `portal`
- **Webhook (`packages/backend/convex/http.ts`):** One route — `http.route({ path: "/payments/store", method: "POST", handler: storeWebhook({ env, features, catalog }) })`.
- **Android bridge (`apps/app/one.config.ts`):** `configurePayments(project, import.meta)` auto-generates `apps/app/generated/PlayBilling.kt` (Google Play Billing Library 9.1.0) and `store.android.ts` whenever `android` + `payments` are enabled. Rebuild native binaries after toggling `"payments"`.

### Step 5 — CLI & Web Stripe links out of the box

When `"payments"` is enabled and `bun run --cwd packages/backend generate:platforms` has been run, your app's CLI automatically gets Stripe checkout and billing portal commands backed by Autumn:

```sh
<app> payments balance                         # Credits, active plan, source, and all catalog product IDs
<app> payments checkout --product-id pro_monthly  # Returns { url, productId } Stripe hosted checkout link
<app> payments checkout                        # Defaults to the first plan in catalog.plans
<app> payments portal                          # Returns { url } Stripe customer billing portal link
```

On Web and macOS, `usePayments(...).buy(product)` calls `api.payments.open({ productId })` and redirects straight to Autumn's hosted Stripe Checkout link; `manage()` opens the Stripe Customer Portal link.

---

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

### Account binding without extra tables (`users.storeToken`)

1. Apple StoreKit 2's `Product.PurchaseOption.appAccountToken` strictly requires a 128-bit RFC 4122 UUID, so a Convex `Id<"users">` cannot be passed directly.
2. When a signed-in mobile user taps Buy, `prepare` validates the offer in Autumn and returns a server-generated UUID stored on `users.storeToken` (created once via `crypto.randomUUID()`).
3. iOS passes that UUID as `appAccountToken` (Apple persists it automatically across renewals, upgrades, and Server Notifications V2). Android passes the same opaque UUID as `obfuscatedAccountId` (Play requires non-PII obfuscated IDs and returns it on `SubscriptionPurchaseV2` and RTDN).
4. On unauthenticated store webhooks (`POST /payments/store`), `owner` looks up `users` via `.withIndex("by_storeToken")` in one read. When a user deletes their account (Apple 5.1.1(v) / Google Play / GDPR), deleting the `users` document erases `storeToken` atomically so late webhooks fail closed.
5. **Upgrading an existing app from `storeAccounts`:** Keep `...paymentTables` in `schema.ts` during rollout — `storeAccount` and `owner` preserve and read legacy `storeAccounts` rows automatically while copying tokens onto `users.storeToken`. Run `migrateStoreAccounts` repeatedly with `continueCursor` while `hasMore` is `true`, then remove `...paymentTables` / `storeAccounts` from `schema.ts`. New apps start with zero payment tables.

### Server verification, sandboxes & metering

- **Never trust client receipts or webhooks:** Both `sync` and `/payments/store` treat incoming payloads as lookup hints only, then fetch the authoritative transaction directly from Apple (`api.storekit.apple.com`) or Google (`androidpublisher.googleapis.com`).
- **Play acknowledgment & consumption:** After Autumn records the purchase, the server acknowledges subscriptions (required within 3 days or Google auto-refunds) and consumes one-time top-ups.
- **TestFlight, App Store Review & Play License Testers:**
  - Test deployments (`am_sk_test_*`) **reject** live or unmarked receipts fail-closed (`if (sandbox && !purchase.sandbox)`).
  - Production deployments (`am_sk_live_*`) check Apple Production first and fall back to Apple Sandbox on `404` (required by Apple App Store Review and TestFlight), and accept Play Console License Tester purchases. Sandbox subscriptions are prefixed as `apple_sandbox_<order>` / `google_sandbox_<order>` and are blocked from replacing an active live paid subscription. Note that Autumn shares one credit balance per environment, so point public TestFlight betas at a staging deployment using `am_sk_test_*` and reserve production sandbox fallback for App Store Review and internal Play License Testers.
- **Price & credit integrity:** Before checkout or crediting, `autumn.ts` verifies that Autumn's live plan price, interval, credit feature, and credit grant match `payments.ts`.
- **Cross-store guard:** Users with an active subscription on one store (e.g., Apple) are directed to manage it in that store rather than accidentally double-subscribing on Web or Google Play.
- **Server-side credit metering:** Gate metered work with `internal.payments.checkCredits` and settle usage idempotently with `internal.payments.deductCredits` (using a stable `idempotencyKey` per request/job).

---

## 3. Paywall Design & Conversion Craft

Paywalls are the highest-leverage screen in any app. Generic AI slop, missing proof, flashing placeholder prices, or broken purchase/restore flows destroy user trust before anyone taps Buy. Instead of locking you into a rigid remote template builder, Disposabl gives you headless hooks (`usePayments`, `PaymentsProvider`) plus an app-owned, customizable `apps/app/components/PaymentsPanel.tsx` built on your own theme tokens and `components/ui/*`.

### Core principles (distilled from subscription conversion research, Apple HIG, and Google Play policy)

1. **Earn the ask on Day 0 with concrete proof, not slogans:** Most trials and subscriptions (~80%+) happen on Day 0 while intent is highest — right after onboarding or the first real moment of value, not buried three menus deep. Before listing prices, show **verifiable evidence** of what unlocks: real output/preview of the user's work, concrete quota math (e.g., `"1,000 credits / mo ≈ 100 generations"`), or real ratings/outcomes. Never ship vague filler copy like `"Unlock unlimited possibilities"`.
2. **Design structure beats panic discounting:** Research consistently shows clear paywall hierarchy and outcome-led framing lift starts far more sustainably than slashing prices (which hurts renewal retention). Lead with:
   - **Outcome headline** — what the user accomplishes, in plain words.
   - **3–4 concrete proof points** — specific capabilities or measurable results included.
   - **Clear tier comparison** — keep to 2–3 options max (e.g., Monthly vs. Annual with exact savings math, or Lite vs. Pro + optional one-off Top-Up). Give one recommended option clear primary visual emphasis.
   - **Single decisive CTA** — action-oriented label (`"Start Pro · $9.99/mo"`, `"Buy 500 credits"`), never ambiguous `"Submit"` or `"Continue"` without context.
3. **Eliminate billing anxiety with a transparent timeline:** Whenever offering a trial or recurring plan, show clearly what happens on Day 1, when renewal occurs, and that cancellation takes seconds in store settings / billing portal. Transparency lowers refund rates and increases conversions.
4. **Respect every platform's native expectations:**
   - **iOS & Android:** Always render **localized store prices** from `offers?.[product.id]?.price` (never hardcode `$` USD amounts on mobile). Reserve skeleton space while `offers` load so prices never flash or jump. Route checkout through the native StoreKit 2 / Play Billing sheet (`usePayments`), never external Stripe links inside iOS/Android apps unless explicitly allowed by store policy.
   - **Web & macOS:** Show crisp catalog prices with `tabular-nums`, open Autumn's hosted Stripe Checkout link directly, and expose **Manage subscription** for the Stripe Customer Portal.
   - **CLI:** Expose `payments balance`, `payments checkout`, and `payments portal` returning clean clickable HTTPS links.
5. **Bulletproof interaction & recovery states:**
   - Lock double-taps with `busy` and show a spinner only on the active CTA using `pendingProductId`.
   - Treat user cancellation quietly (no scary red error when someone dismisses the Apple/Play sheet).
   - Handle `pending` / Ask-to-Buy clearly (`"Waiting for store approval."`).
   - Show failures inline in a calm, recoverable status message with **Retry** or **Restore purchases** — never strand the user in a dead modal.
   - Refresh balances automatically when returning to the app (`usePayments` subscribes to foreground resume).
6. **Hold the anti-slop craft floor ([design-craft.md](./design-craft.md)):**
   - Use `tabular-nums` on every price, credit count, and savings figure.
   - No nested bordered cards inside cards, no `border-l-4` accent stripes, no fake countdown timers, no decorative `"Active"` pills, and no hardcoded light-only hex colors.
   - Keep mobile touch targets `>= 44px` (`min-h-11`), including **Restore purchases**, **Terms of Use**, and **Privacy Policy** links.

### Mandatory Store Review Compliance Checklist (iOS 3.1.2 & Google Play)

Verify every item on your paywall before submitting to App Store Connect or Google Play — missing any single item is a common rejection trigger:

- [ ] **Plan name, exact billing duration, and localized store price** displayed clearly adjacent to the purchase CTA (from `offers[product.id].price`, never hardcoded USD on mobile).
- [ ] **Trial / introductory conversion terms** (if used): trial length, full post-trial price, and billing frequency stated plainly before purchase.
- [ ] **Auto-renewal & cancellation disclosure** visible directly on the paywall without extra taps (charged at confirmation, auto-renews unless canceled at least 24 hours before period end in Apple/Google account settings).
- [ ] **Working Terms of Use (EULA) and Privacy Policy links** directly accessible from the paywall (`@disposabl/kit/routes` serves `/legal/terms-of-use` and `/legal/privacy`).
- [ ] **Working Restore Purchases button** on iOS and Android (`usePayments().restore`), plus **Manage subscription** (`usePayments().manage`) for active subscribers.
- [ ] **Account deletion** wired (`api.users.deleteAccount`) and accessible in-app (erases `users.storeToken` atomically).

### Customizing your paywall

Start from `apps/app/components/PaymentsPanel.tsx` — it wraps `usePayments` with customizable `headline`, `proof`, `featuredPlanId`, `site`, and `disclosure` props, or build a full-screen paywall route/sheet directly on top of `PaymentsProvider` + `usePaymentsSession()`.

Before shipping any paywall change, follow [workflow.md](./workflow.md) and [design-craft.md](./design-craft.md): check light + dark layouts on mobile and desktop viewports, verify real store product loading in TestFlight / Play Internal Testing (or `disposabl canvas` for layout/states), and test checkout, restore, renewal, and cancellation end-to-end.
