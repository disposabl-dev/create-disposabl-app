# Design Craft & Anti-Slop Rules

_Keep every app visually distinct, fast to scan, and native on Web, iOS, Android, and macOS._

## 1. Upstream visual uniqueness (theme material + icon)

Before building screens, give the app its own visual identity in two files:

1. **Custom app icon (`apps/app/public/app-icon.png`)** — replace the starter icon with a **1024×1024 px opaque square PNG** (**< 1 MB**, ~18% padding, no transparent rounded corners).
2. **One cohesive `light-dark()` material in `apps/app/styles/globals.css`** — pick or author one token palette and corner radius below (tokens only; never force a canned layout).

| Material | `--background` | `--card` | `--foreground` / `--primary` | `--muted` / `--border` | `--ring` | `--radius` / type feel |
| --- | --- | --- | --- | --- | --- | --- |
| **Warm Paper** | `light-dark(#f8f5ef, #141210)` | `light-dark(#fffdf9, #1d1a16)` | `light-dark(#1d1a16, #f5f0e8)` | `light-dark(#efeae0, #25211c)` / `light-dark(#dfd7c8, #332d26)` | `light-dark(#9a4d2b, #e08d63)` | `0.75rem`, humanist sans |
| **Ink Editorial** | `light-dark(#fcfcfa, #0d0d0f)` | `light-dark(#ffffff, #16161a)` | `light-dark(#111113, #f6f6f3)` | `light-dark(#f1f1ed, #1f1f24)` / `light-dark(#dcdcd6, #2d2d34)` | `light-dark(#111113, #e5e5e0)` | `0.375rem`, editorial display |
| **Cobalt API** | `light-dark(#f7f9fc, #0b101b)` | `light-dark(#ffffff, #121929)` | `light-dark(#0f172a, #f1f5f9)` | `light-dark(#edf2f9, #192236)` / `light-dark(#d7e1ef, #27334d)` | `light-dark(#2563eb, #60a5fa)` | `0.625rem`, crisp sans + mono |
| **Forest Fieldbook** | `light-dark(#f4f6f1, #0e1511)` | `light-dark(#fbfcf9, #16201a)` | `light-dark(#17261c, #edf2ea)` | `light-dark(#e7ede2, #1e2b23)` / `light-dark(#d0dbc9, #2d3e33)` | `light-dark(#2b6a46, #5ec288)` | `0.75rem`, warm utilitarian |
| **Slate Operate** | `light-dark(#f5f7f9, #0e1116)` | `light-dark(#ffffff, #161b22)` | `light-dark(#111827, #f0f4f8)` | `light-dark(#eaedf2, #1e2530)` / `light-dark(#d5dce4, #2d3645)` | `light-dark(#475569, #94a3b8)` | `0.5rem`, high-density UI |
| **Sand Studio** | `light-dark(#f7f3ec, #171411)` | `light-dark(#fdfbf7, #211c18)` | `light-dark(#231e19, #f5efe6)` | `light-dark(#ede5d9, #2b241f)` / `light-dark(#ddd2c2, #3c332b)` | `light-dark(#8c6239, #d4a373)` | `0.875rem`, studio softness |
| **Graphite Console** | `light-dark(#f4f4f5, #101113)` | `light-dark(#ffffff, #18191d)` | `light-dark(#18181b, #f4f4f5)` | `light-dark(#e9e9ec, #22242a)` / `light-dark(#d4d4d8, #32353e)` | `light-dark(#d97706, #fbbf24)` | `0.5rem`, tight precision |
| **Terracotta Craft** | `light-dark(#faf5f0, #18110e)` | `light-dark(#fffcf9, #231814)` | `light-dark(#2b1812, #f7ede6)` | `light-dark(#f2e6dc, #2e201a)` / `light-dark(#e2cfc0, #422e25)` | `light-dark(#c2410c, #fb923c)` | `0.75rem`, tactile craft |
| **Indigo Almanac** | `light-dark(#f8f8fc, #0d0f1c)` | `light-dark(#ffffff, #15182b)` | `light-dark(#14172b, #f2f3fa)` | `light-dark(#ededf7, #1d2138)` / `light-dark(#d8daf0, #2c3152)` | `light-dark(#4f46e5, #818cf8)` | `0.75rem`, calm structured |

Pair any material with matching `--muted-foreground` (>= 4.5:1 contrast against `--background` and `--card`) and `--primary-foreground` / `--destructive` tokens. Never hardcode light-only hex colors inside components.

## 2. Delete-and-simplify anti-slop floor

1. **No colored left-border bars** — skip `border-l-4` accent stripes on cards, alerts, or list items.
2. **Delete coaching blurbs** — cut onboarding fluff, filler subtitles, and instructions that repeat the control label.
3. **Plain, functional copy** — write "Save", "Delete", "Sign in", not marketing slogans or cute empty-state jokes.
4. **Never nest modals** — replace dialog-inside-dialog confirmations with inline confirmation states or `HoldButton` (`components/ui/hold-button.tsx`).
5. **Badges are for exceptions only** — use `Badge` for errors, overdue states, unread counts, or genuine warnings; never for decorative "Active" or category pills.
6. **Full-row tap targets** — make the entire row interactive (`>= 44px` tall on mobile) instead of tiny corner buttons.
7. **Reserve aspect-ratio slots** — set explicit `aspect-*` or `width`/`height` on media and skeletons so content never shifts on load.
8. **Dense scanability over bloated cards** — prefer tight grouped lists and clear hierarchy over nested card-in-card grids with giant padding.
9. **Optimistic updates by default** — wire Convex `withOptimisticUpdate` for toggles, creates, reorders, and deletes so actions feel instant.
10. **Concentric corner discipline** — match nested radii (`outerRadius = innerRadius + padding`, e.g. `rounded-lg p-1` wrapping `rounded-sm`).
11. **Align numbers with `tabular-nums`** — apply `tabular-nums` to counters, prices, dates, timers, and metric columns.
12. **Built-in micro-interactions** — use `CopyButton` for copyable values, `Tabs` (auto-gliding indicator), and `TooltipProvider` warmup on icon toolbars.
13. **Brief, reduced-motion-safe animation** — keep transitions `120–200ms` ease-out, never use non-portable CSS (`backdrop-filter`, `-webkit-*`, `appearance`, `scroll-behavior`) in shared files, and gate all motion with `prefers-reduced-motion`.
14. **Semantic tokens everywhere** — style with `bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border` so light/dark switching works natively.
15. **Delete before adding** — when a view feels busy, remove redundant borders, headings, pills, and wrappers before adding new chrome.

## 3. Task-first self-critique pass (before `one verify`)

Score every primary screen **`PASS`** or **`REVISE`** before running `one verify`:

1. **Primary flow** (`PASS / REVISE`) — Can a first-time user complete the core job in minimal taps/clicks with immediate optimistic feedback?
2. **Native controls & hit targets** (`PASS / REVISE`) — Do mobile screens use route-level `<Tabs>` / `<Stack>`, app-owned `components/ui/*`, keyboard navigation, and `>= 44px` touch targets?
3. **Rotation, foldables & safe areas** (`PASS / REVISE`) — Does the layout hold up in portrait, landscape, foldable widths, and notch/home-indicator safe areas with zero clipping or horizontal scroll?
4. **Loading, empty & error recovery** (`PASS / REVISE`) — Are media slots reserved (zero layout shift), empty states actionable, and inline errors recoverable without nested modals?
5. **Delete redundant chrome** (`PASS / REVISE`) — Are decorative badges, filler subtitles, left-border callouts, and extra card wrappers removed?
