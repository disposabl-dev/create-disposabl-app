---
name: disposabl-taste-brand
description: Visual craft standards — calm chrome with real product depth, Hero H1 dominance, Dual-Polarity Asset Law, Apple Liquid Glass vs Android Material 3 fidelity, haptics, spring motion grammar, and app.forma tokens.
---

# Disposabl Taste & Brand — Calm Chrome & Authentic Craft

Great craft means **quiet chrome, unmistakable visual quality, and real domain depth**. Strip away card-in-card boilerplate, pill walls, and generic template clichés — while avoiding sterile, lifeless plain-text lists.

## 1. Visual Hierarchy, Polarity & OS Fidelity

1. **Pick a deliberate direction before coding:** Reject generic generated templates (default `#2563eb` blue, neon dark cards, boxed dashboard grids, sterile text rows). Commit to one coherent typography voice, surface warmth, accent, and visual focal point.
2. **Surface restraint & optical alignment:** Keep lists flat on hairline dividers (`1px` at ~8% ink) with generous spacing (`24 / 32 / 48`). Never nest bordered cards inside cards or stack chip walls. Use soft tinted shadows and concentric radii (`innerRadius = outerRadius - padding`) on focal surfaces, and optically align icons, avatars, and trailing actions.
3. **The Accent Law:**
   - Use the filled brand accent on the **primary CTA per viewport**, focus rings, and native control tint (`accent-color`).
   - Show **selection** with a neutral tonal fill (`3–6%` luminance shift) + weight/icon cue — never accent outlines around cards or chips.
   - Show **status** as a `6–8px` dot + plain ink text — never outlined pill clusters.
4. **Hero H1 & typography:** On `/`, hero `H1` is **`≥ 36px`** and **`≥ 1.6×` the navbar wordmark** (`15–18px`). Use `tabular-nums` on numbers, `≤ 60ch` reading measure, and sentence-case verb+noun labels with zero metadata/prices/latencies inside buttons.
5. **Dual-Polarity & OS-Native Material Law:**
   - Craft both light and dark modes (`≥ 4.5:1` body, `≥ 3:1` UI; prefer true pure black `#000000` dark grounds on OLED mobile & Disposabl surfaces) and inspect both on Web, iOS, and Android.
   - **iOS & macOS = Apple Liquid Glass:** Real `-exact-system-*` surfaces/typography, `listStyle="inset-grouped"`, `buttonStyle="glass"` / `"prominent-glass"`, untinted translucent sheets — never hand-drawn `appearance="none"` buttons or web-only `.css`/`.woff2`.
   - **Android = Material 3 Expressive (NEVER Glass):** Use native M3 `TopAppBar`, `NavigationBar`, `ModalBottomSheet`, and explicit tonal surface containers (`if android`). Never paint Liquid Glass bubbles onto Android.
   - **Never paste opaque light-background PNGs onto dark grounds:** Use semantic-token `<svg>`, paired light/dark assets, or premultiplied `@exact/shader`.
6. **Clean visual showcases & zero loading slop:**
   - Visual showcase/gallery cards stay clean and borderless (portrait on mobile, wide `16:9` landscape on Desktop/Web, hidden scrollbars `scrollbar-width="none"`, smooth auto-scroll where showcasing, zero arrow/pill clutter over artwork).
   - Never flash raw `"Loading..."` screens or flickering iframe skeletons — mount the real shell immediately and use a calm branded loader that cross-fades once settled.

## 2. Tactile Haptics & Motion Grammar

- **Haptics:** Put `-exact-press-haptic="impact-light"` (or `"selection"`, `"impact-medium"`) + `:active { -exact-press-scale = 0.97 }` on custom interactive cards/controls. Fire `haptic("selection")` on tab/filter/carousel steps, `"impact-light"` on navigation, `"impact-medium"` on primary actions, `"success"` on completion, `"warning"` on destructive actions, and `"error"` on validation failures.
- **Four-Question Motion Filter:** High-frequency actions (`⌘K`, typing, tab jumps) open **instantly**. Animations exist only for physical feedback or spatial continuity (never idle pulsing), stay **under `300ms`** (`ease-out` or Exact springs — never `ease-in`), never block input, and never double-bounce on server confirmation.
- **Compiler-verified Exact Motion (`resource viewport = exactViewport()` → `derive still = viewport.prefersReducedMotion`):**
  - Place `transition` **directly on elements** (not inside named `style` blocks): `transition=(still ? "none" : "translate -exact-spring(300, 30, 1), scale -exact-spring(320, 24, 1), opacity -exact-spring(260, 28, 1)")`.
  - Popovers/sheets enter from `scale(0.95)` + `opacity: 0` (never `scale(0)`). Use `-exact-layout-transition="300ms ease"` on reflowing rows/bars and `navigationSource` for native container zoom transitions.

## 3. Rubric-Echo Firewall & `app.forma`

- **Headings:** 2–5 words, sentence case, zero uppercase eyebrows, sounding like a human speaking to a friend — never UI component meta-labels (*calculator, specs, limits, features, comparison, summary*).
- **Complete `app.forma`:** Define full light/dark tokens (`ground`, `surface`, `ink`, `ink-muted`, `border`, `focus`, `selected`, `accent`, `accent-ink`, `danger`, `success`, spacing, radius, type scale, elevation) + 5–6 contrast-tested accent swatches; validate with `./exact.mjs forma check .`.
- Bind root `main accent-color` to a dual-polarity `light-dark(lightHex, darkHex)` pair or `-exact-system-*` role (never single-scheme hex or `var(--accent)`).
