# Design Craft, Motion & Visual QA

_Separate what is **locked** (usability, native platform craft, portability, zero slop) from what is **invented fresh** (surface language, palette, typography, bespoke visuals, motion)._

## 1. Choose the Surface Mode First

| Mode | Examples | Visual & Motion Law |
| --- | --- | --- |
| **Operate** | Mobile/Mac apps, productivity, finance, health, social, commerce, dashboards, settings | Clarity, speed, scanability, OS-native chrome (`<Tabs>`, `<Stack>`, `iOS.Form`, M3). Fast, interruptible transitions (`120–200ms`). |
| **Persuade** | Marketing sites, landing pages, pricing, onboarding | Immediate hero clarity (concrete headline, proof, one primary CTA), varied editorial cadence (not uniform 3-card grids), one bespoke centerpiece visual (live preview, `UI.Shader`, `one/game` 3D scene, or artwork), plain copy. |
| **Read** | Docs, articles, changelogs, feeds | `60–75ch` reading measure, crisp typographic hierarchy, minimal chrome. |
| **Experience** | 3D/2D games, camera AR, visualizers, creative tools | Canvas fills `85–100%` of frame; HUD `<= 15%`. Strong figure-ground contrast, responsive multi-touch + desktop controls, grounded audio/haptics. |

## 2. Ground-Up Visual Identity

Design the product's own visual system rather than shipping untouched starter defaults:

- **Surface & shape:** Choose how planes separate (tonal steps, hairlines, translucent glass, full-bleed media with scrims, or flat whitespace) and a consistent size-scaled radius hierarchy with concentric nested radii (`outer = inner + padding`).
- **Palette & typography (`apps/app/styles/globals.css`):** Replace starter defaults with a domain-appropriate `light-dark()` surface ramp and `--primary` tuned independently for light and dark (`>= 4.5:1` contrast on `--primary-foreground` and `--muted-foreground`). Harmonize semantic tokens (`--destructive`, `--success`, `--warning`, `--info`) and pair `--font-display`, `--font-sans`, and `--font-mono`. Never hardcode light-only hex colors in components.
- **Icon & domain visuals:** Replace `apps/app/public/app-icon.png` per [setup-and-theme.md](./setup-and-theme.md). Anchor primary screens with real visuals (generated art, photography, custom SVG, `ModelViewer`/`Scene.glb`, or `UI.Shader`/`UI.Canvas`) — never placeholder boxes or emoji-as-icons.
- **Data visualization:** Build One-portable pure-SVG charts with Tailwind v4 semantic tokens (no web-only chart deps). Label domain measures directly, include clear scales, exact readouts, and `tabular-nums`, and vary hierarchy when one figure dominates.

## 3. Structural & Accessibility Craft Floor

### Layout, Spacing & Alignment
- **4px spacing scale:** Use `4, 8, 12, 16, 20, 24, 32, 48` px — tighter inside groups (`4–8px`), wider between sections (`20–32px`), more space above headings than below. Keep card content inset (`p-4`–`p-6`, never flush) with no dead voids.
- **Logical RTL properties:** Prefer `ps-`/`pe-`/`ms-`/`me-`/`start-`/`end-`/`text-start` over `pl-`/`pr-`/`ml-`/`mr-`.
- **Alignment & icons:** Align headings, copy, icons, and buttons on shared axes; standardize icon size, stroke weight, and text gap; indent nested menus (`12–16px`).
- **Adaptive window classes:** Design for **Compact (`< 600px`)** single-column/bottom-nav → **Medium (`600–839px`)** foldables/tablets → **Expanded (`840px+`)** split/rail or centered `max-w`. On `< 640px`, keep summary strips compact and put `5+` filter chips in one horizontally scrollable edge-faded rail.
- **Hierarchy over uniform boxes:** Avoid nested bordered cards or equal-sized box grids everywhere; use grouped inset-hairline lists and full-row tap targets instead of tiny corner `View` buttons.

### Typography, Controls & Overlays
- **Focal point & restraint:** One focal point per section; restrain bold weights to headings and key figures. Keep secondary text `>= 4.5:1`, use `-0.02em` tracking + `text-wrap: balance` on display headlines, `tabular-nums` on numbers/prices/timers/tables, and monospace for code/commands/IDs.
- **Dynamic Type safety:** Avoid `leading-none` + `truncate` and fixed-height CSS `line-clamp` traps — verify text wraps/truncates cleanly at 100% and 200% scale (`one verify --fps --json` flags `clipped-text`).
- **Touch, focus & state cues:** `>= 44px` hit targets on iOS/Web (`48dp` on Android) including icons and legal links; `2px` focus ring (`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`) + focus return on modal/menu close; hide desktop shortcut hints on touch; pair color states with an icon, label, or shape.
- **Overlays & forms:** Match overlay to job — **Drawer** (desktop side detail), **Sheet** (`presentation: 'formSheet'` mobile), **Popover** (anchored filter/form), **Banner** (persistent urgent notice), **Toast** (transient confirmation or **Undo** for reversible deletes instead of `"Are you sure?"` modals). Never hide essential info in hover-only tooltips or duplicate the same primary CTA in sidebar and header. Move secondary row actions to `DropdownMenu` (+ `Swipeable.Action` on mobile). Validate forms inline on blur; normalize formatted inputs on paste; put dark gradient scrims (`60% → transparent`) behind white text over media/3D; reserve `aspect-*` slots for zero CLS; wire all 6 UI states (`loading`, `empty`, `error`, `success`, `disabled`, `permission`), `withOptimisticUpdate`, and `Intl` formatting.

### Copy & Anti-Slop Discipline
- **Cut boilerplate chrome:** Skip ALL-CAPS eyebrows above every heading, `01 //` numbering, leaked notes (`"(updates in real time)"`), decorative `border-l-4` stripes, tinted boxes behind every icon, unearned glow gradients, and fake `animate-pulse` dots on static data.
- **Grounded copy:** Use concrete action labels (`Save draft`, `Export CSV`) backed by real features — never fabricate stats/testimonials or ship AI clichés (`"Your workflow, reimagined"`, `"Oops"`, raw enums like `PENDING_REVIEW`).
- **Intentional badges & native parity:** Use `Badge` for meaningful status, exceptions, warnings, or counts — not row clutter. On iOS, never hand-roll HTML bottom bars, let iPadOS floating tabs overlap headings, leave system-blue tabs clashing with `--primary`, or trap actions in a web-only sidebar. On Android, use M3 tonal surfaces and `>= 48dp` targets.

## 4. Concrete One & Tailwind Portability Traps

- **No non-portable CSS in shared files:** Never use `backdrop-filter`, `-webkit-*`, `appearance`, `scroll-behavior`, `font-smoothing`, `loading="lazy"`, or HTML `title=` (use `aria-label`). Put hover-only rules in `*.web.css` or `@media (hover: hover)`.
- **`UI.Glass` gotchas:** `UI.Glass` sets an inline background overriding Tailwind `bg-*` — pass explicit `tint="rgba(...)"` over bright/3D scenes. On Android light mode `UI.Glass` renders opaque white, so use dark translucent tonal fills over 3D/dark HUDs.
- **Hit-test-safe press scale:** `Button` (`@disposabl/kit/client/ui`) uses `active:opacity-80`. When adding press-shrink scale (`group-active:scale-[0.97]`), scale an **inner visual layer** rather than the outer button so hit bounds never shrink or drop edge clicks/`pointerleave`.
- **No jitter transitions:** Avoid `transition-all`, `hover:scale-*` on cards, `font-weight` swaps on tab selection, and animated main-thread `background-color` on scroll-hovered rows.
- **Exact One API types & wrappers:**
  - Keep `<Head><title>` in `.web.tsx` files.
  - Pass `{ stiffness, damping, mass }` to `Values.spring`; pass `Date | null` to `UI.DateField`.
  - Type `<Tabs>` `tabBarIcon` `color` as `unknown` (`typeof color === 'string' ? color : undefined` — `ColorValue` is not exported from `'one'`).
  - Use `@disposabl/kit/client/ui` wrappers (19 primitives + `cn`, including `AlertDialogAction`/`AlertDialogCancel`) instead of fixed web dimensions (`w-11 h-6`) on native `Switch`/`Slider` (styling track/thumb switches away from the OS control).
  - Use `RollingNumber` only for live updates (never count from `0` on initial load).

## 5. One-Native Motion & Graphics

Prefer One's native primitives over web-only libraries (no Framer Motion):

- **Behavior:** Fast, directional, interruptible from current state (cancel stale timers), crossfaded (`opacity`), and gated with `prefers-reduced-motion` (`motion-reduce:`).
- **Springs, gestures & transitions:** `one/values` (`useValue`, `Values.spring`, `Values.timing`, `Values.timeline`, `useInterpolate`, `useScrollOffset`, `motion`), `one/gestures` (`pan`, `pinch`, `tap`), native `VirtualList` row `motion`, `document.startViewTransition`, and `One.Zoom.Source` / `<Link zoom>` on iOS (`apps/app/.one/docs/styling.md`).
- **Shaders & 2D Skia:** `UI.Shader`/`UI.ShaderEffect` (always with `fallback`) and `UI.Canvas`/`UI.Drawing` (`apps/app/.one/docs/graphics.md`, `guides-graphics-and-3d.md`).

## 6. Visual & Interactive Ship Audit (`PASS / REVISE`)

Audit rendered **Disposabl Canvas** frames (`web-desktop`, `web-mobile`, and affected native targets in `light` + `dark`, plus `signed-in` where auth-gated — see [verify-and-ship.md](./verify-and-ship.md)) and fix every `REVISE` before shipping:

1. **Identity & craft:** Domain-specific visual system (not untouched starter defaults), clear focal point, varied density, grounded content, zero decorative slop.
2. **Spacing, alignment & radii:** 4px rhythm, inset padding, no dead voids, axis alignment, uniform icon strokes/gaps, concentric radii.
3. **Color, typography & a11y:** `>= 4.5:1` contrast (light + dark), non-color state cues, `>= 44px`/`48dp` targets, visible focus rings, `overflowX: false`, zero clipping.
4. **Interactive states:** Actively open/close every affected dropdown, menu, popover, select, dialog, sheet, drawer, and tab — checking clipping, backdrop/z-index, focus return, Escape/outside-click dismissal, and all 6 UI states.
5. **Multi-device & native parity:** Clean adaptation across desktop, mobile web, tablet/iPad, foldable, and enabled native targets (`ios`, `ios-duo`, `android`, `macos`) with zero overlaps or runtime errors.
