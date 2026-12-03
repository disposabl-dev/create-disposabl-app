---
name: disposabl-pricing-monetization
description: Clear product pricing, enforced plan bullets, product charges separated from personal finance domain data, and honest native in-app purchase and web checkout wiring.
---

# Disposabl Pricing & Monetization — Plain Prices & Enforced Truth

A good price is one number a person can repeat to a friend. Pricing should lower anxiety, not show off math, and every plan bullet published on `/pricing` must be genuinely enforced in code.

## 1. Value Metric & Simple Packaging

Pick one value metric aligned with customer value (per seat, per active project, per hour running, or a one-time unlock):

- **Consumer products:** Free + **one** paid plan. A family or household option is a toggle inside that plan, not a third card.
- **Pro / B2B / developer products:** At most **3** tiers (e.g., Free/Starter · Pro · Team/Scale).
- **Games:** Free playable experience + **one** clear one-time unlock or optional pass. Never show upsells on the title screen.
- **Quiet product charges:** Show product currency with **at most 2 decimals** (`$0.04/hr`, `$29/mo`). If compute bills per second, state that in one plain phrase (*"billed by the second; paused is free"*) — never display 6-decimal per-second columns.
- Never invent ROI, hours saved, health %, DAU, or revenue figures unless computed directly from the user's own real recorded activity.

## 2. Dedicated `/pricing` Route & Enforced Bullets (P0)

- Create `/pricing` only for paid products. On `/`, mention pricing in at most one quiet line linking to `/pricing`.
- Follow `disposabl-taste-brand` §0 (`≤ 220` words, `≤ 4` crisp bullets per plan, real caps stated inline, optional Monthly/Annual toggle).
- **Estimator restraint:** Only usage-billed developer infrastructure may include a simple estimator on `/pricing` (1–2 clean controls outputting one plain sentence such as *"About $26 a month"* — zero multi-button steppers or sub-cards).
- **Every `/pricing` bullet must be enforced or removed (P0):**
  - If a plan promises *"Up to 5 active items"*, the server must allow the 5th creation and reject the 6th across every entry point (including concurrent races).
  - If a paid tier promises a capability (such as yearly archive, export, or household sharing), either build and gate it on verified entitlement or remove the bullet from `/pricing` and `/plan`. A hidden button or unavailable-store message is not proof of entitlement enforcement.

## 3. Product Charges vs Domain Financial Data

Product billing charges appear in exactly two places inside the app:
1. **Once, quietly, at the moment of commitment** (e.g., one muted footer line in a resource creation sheet: *"About $26/mo if left running"*).
2. **In the dedicated Plan / Usage view.**

Everywhere else, omit product billing clutter (no neon hourly burn capsules in headers, no prices inside action button labels, no ticking spend counters). **Important distinction:** User-owned personal finance, net worth, budgets, holdings, and investment tracking inside Wealth or Finance apps are **core domain data**, not product billing noise — render them clearly with proper units, charts, and interactive breakdowns.

## 4. Honest Native & Web Commerce (P0 — Zero Fake Unlocks)

Never flip a local boolean, overwrite a backend plan tier without verified checkout, or claim purchases were synced without checking a real store receipt. Never leak background session-refresh errors onto a cold Plan screen — keep the page and any verified entitlement visible while status resolves, and place recovery beside the affected action.

- **Native mobile & desktop IAP (`@exact/purchases`):**
  - Import `purchasesStatus`, `getDetails`, `listPurchases`, `purchase`, `restorePurchases`, `acknowledge`, `consume` from `@exact/purchases`.
  - Gate purchase actions on `purchasesStatus().available && canMakePayments` and show localized `displayPrice` from `getDetails()`.
  - Trigger `purchase()` only on explicit user action; grant durable entitlements only from verified current entries in `listPurchases()`. Deliver consumables once per purchase token before finishing.
  - Wire **Restore Purchases** to `restorePurchases()` followed by `listPurchases()`. Empty restore displays **"No purchases to restore."** Failure displays **"Couldn't check purchases."** Neither changes the active tier, and canceling the native sign-in sheet must return cleanly with the app responsive.
- **Web billing (`POST /api/billing/web`):**
  - Support `status`, signed-in `checkout` (with supported `offer` and `requestId`), and signed-in `portal`. Follow the returned `https:` URL at top level; after return, re-read server `status` before granting access. Abandoning checkout or opening a return URL directly must grant nothing.
  - Handle `401`, `503 BILLING_UNAVAILABLE`, and `mode: "off"` distinctly and truthfully.
- **Honest unavailable state:** When `purchasesStatus().available == false` or billing returns `503`, show a calm truthful message (*"Purchases aren't available on this device yet"*) and leave the tier unchanged.
