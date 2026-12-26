# Design Craft, Motion & Anti-Slop Standard

_Separate what is **locked** (usability, native platform craft, zero slop) from what is **invented fresh** (surface architecture, typography voice, palette, bespoke visuals, signature motion) so every generated app, website, and game reaches Apple Design Award caliber across Web, iOS, Android, and macOS._

## 1. Choose the Surface Mode First

Match visual ambition to the **surface**, not generic SaaS defaults:

| Mode | Examples | Visual & Motion Law |
| --- | --- | --- |
| **Operate** | Mobile/Mac apps, productivity, finance, dashboards, forms, settings | Clarity, speed, scanability, OS-native chrome (`<Tabs>`, `<Stack>`, `iOS.Form`, M3). Restrained surfaces; color reserved for real data & status. Crisp `120–200ms` interruptible springs. |
| **Persuade** | Marketing websites, landing pages, pricing, onboarding | 3-second hero clarity (concrete headline + immediate proof + 1 unmistakable CTA), asymmetric editorial section cadence (never uniform 3-card icon grids), **one live/bespoke centerpiece visual** (interactive product preview, `UI.Shader`, `one/game` 3D scene, or generated artwork), plain concrete copy (zero AI hype), purposeful reveal choreography. |
| **Read** | Docs, articles, changelogs, feeds | `60–75ch` reading measure, crisp typographic hierarchy, zero decorative chrome. |
| **Experience** | 3D/2D games, camera AR, 3D visualizers, creative/meditation tools | The artifact fills `85–100%` of the frame; HUD recedes to `<= 15%`. Color-scripted atmosphere, sculpted silhouettes, continuous trails/wakes, spatial audio, multi-touch. |

## 2. Required Creative Space (Author Fresh Per App — Break Generic Card Convergence)

Before writing screens, commit to five deliberate choices (*"Was this chosen, or did it happen?"*):

1. **Study real references when available:** If a design reference MCP (e.g. Inspicado or Refero) or user inspiration image is available, inspect 2–3 real production screens before drafting layouts.
2. **Choose ONE Surface Architecture (stop putting 1px bordered rounded cards on every app!):**
   - **Borderless Tonal Depth** *(Apple / consumer mobile & desktop)* — stepped tonal background vs. elevated container (`border-0` on primary blocks, soft tonal fills + subtle shadow only on floating overlays, generous breathing room, `0.875rem–1rem` radii).
   - **Editorial Hairline Ink** *(almanac / finance / reading / publishing)* — flat paper-like canvas, **zero drop shadows**, crisp `1px` full-width or inset structural rules separating zones/rows instead of boxed cards, strong display-serif vs. crisp sans contrast, tight `0.25rem–0.5rem` radii.
   - **Tactile Layered Studio** *(creative tools / developer consoles / precision trackers)* — mineral or dark-graphite canvas, concentric nested radii, crisp hairline inner separators, high-contrast primary ink + single signature accent.
3. **Commit to 1 Cohesive `light-dark()` Material + Typography Pairing in `apps/app/styles/globals.css`:**

| Material | `--background` | `--card` | `--foreground` / `--primary` | `--muted` / `--border` | `--ring` | Typography & Surface Mood |
| --- | --- | --- | --- | --- | --- | --- |
| **Warm Paper** | `light-dark(#f8f5ef, #141210)` | `light-dark(#fffdf9, #1d1a16)` | `light-dark(#1d1a16, #f5f0e8)` | `light-dark(#efeae0, #25211c)` / `light-dark(#dfd7c8, #332d26)` | `light-dark(#9a4d2b, #e08d63)` | Humanist sans + warm editorial serif, Borderless or Hairline |
| **Ink Editorial** | `light-dark(#fcfcfa, #0d0d0f)` | `light-dark(#ffffff, #16161a)` | `light-dark(#111113, #f6f6f3)` | `light-dark(#f1f1ed, #1f1f24)` / `light-dark(#dcdcd6, #2d2d34)` | `light-dark(#111113, #e5e5e0)` | High-contrast display serif + tight sans, Editorial Hairline |
| **Cobalt API** | `light-dark(#f7f9fc, #0b101b)` | `light-dark(#ffffff, #121929)` | `light-dark(#0f172a, #f1f5f9)` | `light-dark(#edf2f9, #192236)` / `light-dark(#d7e1ef, #27334d)` | `light-dark(#2563eb, #60a5fa)` | Crisp grotesk + mono readouts, Tactile Studio |
| **Forest Fieldbook** | `light-dark(#f4f6f1, #0e1511)` | `light-dark(#fbfcf9, #16201a)` | `light-dark(#17261c, #edf2ea)` | `light-dark(#e7ede2, #1e2b23)` / `light-dark(#d0dbc9, #2d3e33)` | `light-dark(#2b6a46, #5ec288)` | Editorial serif + tabular sans, Editorial Hairline or Tonal |
| **Slate Operate** | `light-dark(#f5f7f9, #0e1116)` | `light-dark(#ffffff, #161b22)` | `light-dark(#111827, #f0f4f8)` | `light-dark(#eaedf2, #1e2530)` / `light-dark(#d5dce4, #2d3645)` | `light-dark(#475569, #94a3b8)` | Precision sans + mono, high-density Borderless Tonal |
| **Sand Studio** | `light-dark(#f7f3ec, #171411)` | `light-dark(#fdfbf7, #211c18)` | `light-dark(#231e19, #f5efe6)` | `light-dark(#ede5d9, #2b241f)` / `light-dark(#ddd2c2, #3c332b)` | `light-dark(#8c6239, #d4a373)` | Soft rounded display + warm sans, Borderless Tonal |
| **Graphite Console** | `light-dark(#f4f4f5, #101113)` | `light-dark(#ffffff, #18191d)` | `light-dark(#18181b, #f4f4f5)` | `light-dark(#e9e9ec, #22242a)` / `light-dark(#d4d4d8, #32353e)` | `light-dark(#d97706, #fbbf24)` | Technical mono + crisp sans, Tactile Layered Studio |
| **Terracotta Craft** | `light-dark(#faf5f0, #18110e)` | `light-dark(#fffcf9, #231814)` | `light-dark(#2b1812, #f7ede6)` | `light-dark(#f2e6dc, #2e201a)` / `light-dark(#e2cfc0, #422e25)` | `light-dark(#c2410c, #fb923c)` | Tactile serif + humanist sans, Borderless Tonal |
| **Indigo Almanac** | `light-dark(#f8f8fc, #0d0f1c)` | `light-dark(#ffffff, #15182b)` | `light-dark(#14172b, #f2f3fa)` | `light-dark(#ededf7, #1d2138)` / `light-dark(#d8daf0, #2c3152)` | `light-dark(#4f46e5, #818cf8)` | Calm structured display + sans, Borderless or Hairline |

Keep `--muted-foreground` at `>= 4.5:1` contrast, customize `--font-display` / `--font-sans` / `--font-mono` intentionally, and pair with the starter semantic tokens (`--destructive`, `--success`, `--warning`, `--info`). On mobile OLED dark mode, pure `#000000` canvas with `#111113` grouped surfaces feels native; on desktop/web dark mode, use stepped dark surfaces. Never hardcode light-only hex colors inside components.

4. **Custom 1024×1024 icon & bespoke visuals:** Replace `apps/app/public/app-icon.png` (`< 1 MB`, opaque). Use `generate_image` (when available) for authentic hero/editorial imagery, `ModelViewer` / `Scene.glb` for 3D objects, or `UI.Shader` / `UI.Canvas` for live procedural art — never empty gradient boxes or stock emoji icons.
5. **1 Signature Interaction & Real Data-Viz Craft:** Author one domain-meaningful moment (`resting → trigger → anchor → settle → reduced-motion`). For charts/metrics, never ship bare unlabeled gray bars — include clear baseline/scale labels, interactive selection with exact readouts, subtle gridlines or peak callouts, and `tabular-nums`.

## 3. Locked Craft Floor (Unified System Spec + Platform Slop Tests + Delete Pass)

### Unified Structural Spec (HIG + Material 3 + Fluent 2 + Atlassian + Carbon)
- **Single 4px spacing scale:** Use `4, 8, 12, 16, 20, 24, 32, 48` px (never mix arbitrary pixels). Tight inside groups (`4–8px`), generous between sections (`20–32px`), more space above headings than below.
- **Adaptive window classes:** Design responsively for **Compact (`< 600px`)** bottom `<Tabs>` / single column → **Medium (`600–839px`)** foldables/tablets → **Expanded (`840px+`)** rail/split or centered `max-w` workspace (avoid rigid 24-col admin grids outside dense enterprise panels). On `< 640px` mobile, keep KPI/summary strips compact (2-up row or a single condensed strip) so the primary workspace (calendar, list, chart, canvas) stays visible above the fold.
- **Touch, focus & CTA discipline:** `>= 44px` hit targets on iOS/Web (`48dp` on Android) including icon chips and legal links; `>= 4.5:1` body contrast, `>= 3:1` large text/controls; keyboard focus return on dialogs/menus; hide desktop shortcut hints on touch screens. Never duplicate the same primary CTA in both a persistent sidebar/topbar and the page header.
- **Typography & alignment:** Weights `400 / 500 / 600` across UI (`700` reserved for display headlines only); tight tracking (`-0.02em`) and `text-wrap: balance` on display headlines; `line-clamp` on variable-length card titles (avoid `leading-none` + `truncate`, which clips at 200% Dynamic Type); mandatory `tabular-nums` on every counter, price, timer, date, and KPI; concentric nested radii (`outerRadius = innerRadius + padding`).
- **Overlay, scrim & form precision:** Choose the exact overlay for the job — **Drawer** (desktop side detail keeping table context), **Bottom sheet** (`presentation: 'formSheet'` on mobile), **Popover** (anchored filter/short form), **Banner** (persistent urgent state like failed payment/expiring trial), **Toast** (transient confirmation only) — and never hide essential info in hover-only **Tooltips**. Place a dark gradient **scrim** (`60% → transparent`) behind white text over photos/3D/heroes, add **edge fades** on horizontal rails, validate forms **inline on blur** right under the field, use **progressive disclosure** (`Collapsible` for optional/advanced settings), and use a searchable combobox or `Mod+K` command palette for long lists (`> 12` items).

### iOS & Android Platform Slop Tests (Verify on Disposabl Canvas!)
- **iOS fails if:** web-styled HTML bottom bars instead of native `<Tabs>`, iPadOS floating top `<Tabs>` overlapping page headings (missing `<UI.SafeArea.View>` / `<Stack.Header>`), un-tinted system-blue tab bars/progress indicators clashing with brand palette (`tabBarActiveTintColor`), missing native `+ Add`/`Settings` actions trapped in a web-only sidebar, detached search icons, or clipped native `Select` controls.
- **Android fails if:** iOS-style blur/chevrons instead of M3 tonal surfaces, tap targets `< 48dp`, or broken back/navigation hierarchy.

### Delete-and-Simplify Anti-Slop Floor
1. **No eyebrow + coaching-paragraph sandwiches** — delete ALL-CAPS kickers above every heading and filler instructions that repeat the control label.
2. **Plain, functional copy** — write `Save`, `Files`, `Subscriptions`, not AI hype (`"Your workflow, reimagined"`, `"Let's go!"`, cute empty-state jokes).
3. **No colored left-border bars** (`border-l-4`), gradient text, neon glow halos, hard offset shadows, decorative sparklines, or emoji-as-icons.
4. **No nested bordered cards** — use grouped lists with 1px inset hairlines and dense scanability (`8` crisp rows beat `3` bloated cards).
5. **Never nest modals** — replace dialog-in-dialog confirmations with inline state or `HoldButton` (`components/ui/hold-button.tsx`).
6. **Badges are for exceptions only** — use `Badge` (`destructive`, `warning`, `info`, `success`) for errors, overdue items, unread counts, or real warnings; never for decorative `Active` or category clutter.
7. **Full-row tap targets + chevrons** — make whole list rows interactive instead of tiny corner `View` buttons.
8. **Reserve aspect-ratio slots & use one matching skeleton** — set explicit `aspect-*` or dimensions on media and skeletons for zero layout shift.
9. **Cover all 6 UI states** — `loading`, actionable `empty`, recoverable inline `error`, `success`, `disabled`, and `permission`.
10. **Optimistic Convex updates & web polish** — wire `withOptimisticUpdate` for toggles/creates/deletes; reflect web filters/tabs in URL state; format dates/currencies via `Intl`; keep AI/chat surfaces calm (streaming indicators, inline action pills, collapsible tool activity).
11. **Zero non-portable CSS in shared files** — never use `backdrop-filter` (use `UI.Glass`; pass an explicit `tint="rgba(...)"` prop when floating over bright/3D scenes because `UI.Glass` sets an inline background that overrides Tailwind `bg-*`), `-webkit-*`, `appearance`, `scroll-behavior`, `font-smoothing`, `loading="lazy"`, or HTML `title=` (use `aria-label`). Put pointer/hover-only rules in `*.web.css` or `@media (hover: hover)`. Keep `<Head><title>` in `.web.tsx` wrappers, pass `{ stiffness, damping, mass }` to `Values.spring`, pass `Date | null` to `UI.DateField`, and type `Tabs` `tabBarIcon` `color` as `unknown` (`typeof color === 'string' ? color : undefined`, since `ColorValue` is not exported from `'one'`).

## 4. Built-in Micro-Physics & One-Native Motion (One 3.26+)

- **Use starter micro-physics primitives first (already built into `apps/app/components/ui/` & `globals.css`):**
  - **`RollingNumber`** (`components/ui/rolling-number.tsx`) — directional odometer roll for live KPIs, totals, balances, and scores.
  - **`CheckmarkDraw`** (`components/ui/checkmark-draw.tsx`) — SVG stroke-drawn confirmation after payments, checkoffs, or form submits.
  - **`CopyButton`** (stroke-drawn copy→check feedback), **`HoldButton`** (hold-to-delete replacing confirm dialogs), gliding **`TabsIndicator`**, origin-aware **`DropdownMenu`/`Popover`/`Select`**, focus-staged **`Dialog`**, hover-expanding **`Toaster`**, warmup **`TooltipProvider`**, and **`animate-error-shake` / `animate-pulse-confirm` / `animate-row-collapse`**.
  - Add mobile **`Swipeable.Action`** (with desktop fallback) for quick row actions.
- **Keep motion fast, interruptible, and reduced-motion-safe:** `120–200ms` ease-out in Operate surfaces; gate all animations with `prefers-reduced-motion` (`motion-reduce:`); never animate main-thread `background-color` on scroll-hovered rows/cards (causes frame drops in `one verify --fps`).
- **One-native motion & graphics APIs (zero Framer Motion / web-only hacks):**
  - **UI-thread springs & gestures:** `one/values` (`useValue`, `Values.spring`, `Values.timing`, `Values.timeline`, `useInterpolate`, `useScrollOffset`, `motion` prop) + `one/gestures` (`pan`, `pinch`, `tap`) → read `apps/app/.one/docs/styling.md`.
  - **Shared-element & route transitions:** `document.startViewTransition` (`view-transition-name`) + `One.Zoom.Source` / `<Link zoom>` on iOS → read `apps/app/.one/docs/styling.md`.
  - **GPU motion graphics, ambient shaders & 2D Skia:** `UI.Shader` / `UI.ShaderEffect` (WGSL `shade(uv)`, `uniforms.time`/`pointer`, `sample_backdrop`, `sample_content`, **always with `fallback`**) and `UI.Canvas` / `UI.Drawing` driven by `one/values` `signals` → read `apps/app/.one/docs/graphics.md` and `guides-graphics-and-3d.md`.

## 5. 3-Tier Quality Gate (`Floor` → `Reflex` → `Finish`) & Cold Hero Test (`PASS / REVISE`)

Score every primary screen before shipping — fix every `REVISE` before opening a PR:

1. **Floor — Zero Slop & Completeness** (`PASS / REVISE`) — Real multi-screen flow + Convex persistence, all 6 UI states, reserved media slots, `>= 44px`/`48dp` targets, zero decorative badges/coaching blurbs/left borders/clipping.
2. **Reflex — Tactile Micro-Physics** (`PASS / REVISE`) — Instant optimistic updates, `RollingNumber` / `CheckmarkDraw` / `HoldButton` / haptics where earned, smooth 60 FPS motion, zero layout shift.
3. **Finish & Cold Hero Test** (`PASS / REVISE`) — *"Look at the first viewport cold for 3 seconds: is the visual world unmistakable, deliberate in surface architecture (not generic 1px SaaS cards), sharp in typography & data-viz, with one clear primary action?"*
4. **Native Disposabl Canvas Parity** (`PASS / REVISE`) — Whenever `ios` or `android` is enabled, visually verified on **Disposabl Canvas** (`ios-17-pro`, `and-pixel-10`, `ios-ipad-11`, `ios-duo-book`) in light & dark with zero overlaps, zero clipped controls, and full native navigation parity.
