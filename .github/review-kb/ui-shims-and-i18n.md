---
paths:
  - packages/disposabl-kit/client/ui/**
  - packages/disposabl-kit/client/one-mcp-shim.web.tsx
  - packages/disposabl-kit/i18n.ts
  - packages/disposabl-kit/scripts/seo-build.ts
  - apps/app/**
---
# UI Primitives, Web/MCP Shims, SEO & i18n Invariants

- **Web/MCP overlay & form a11y (`one-mcp-shim.web.tsx`, `client/ui/**`):** Every dialog/sheet/menu/tablist shim must implement focus entry/trap/restore, `aria-labelledby`/`aria-describedby`, `Field.Label` `htmlFor` ↔ input `id`, `tablist` arrow-key nav, every prop-enum branch (`inline-start`/`inline-end`), and nested layer stacking (`openLayerStack`) where opening a `MenuRoot` inside a modal neither lets `Escape` close the parent dialog nor disables the containing modal's `Tab` focus trap. Strip non-DOM props before rendering and forward `...rest`/`aria-*`.
- **Native AlertDialog identity:** `extractNativeAlertParts` checks `child.type === Button` — never wrap direct kit `<Button>` children in helper components inside native alert footers without verifying extraction parity.
- **Tailwind v4 & RTL:** Declare variant-bearing custom utilities with `@utility` (not `@layer utilities`, which drops `data-[...]:` variants). Use `calc(var(--dir, 1) * ...)` instead of physical `translate-x-*` or `rtl:`. Keep `active:scale-*` off `<button>` hit targets. Pair `sm:min-h-*` with `min-h-11`/`min-h-12` so `tailwind-merge` doesn't shrink tablet rows.
- **SEO & subpath routing (`seo-build.ts`):** When matching/stripping `basePath` prefixes, test inverse collisions (e.g., `/docs` vs `/docs/start`, `/app/changelog`, `/download` vs `/downloads` in `robots.txt`), Sitemap absolute URLs, `Disallow` vs `noindex`, and OFL 1.1 full license text when bundling fonts.
- **i18n validator (`i18n.ts`):** Validate placeholder and rich-tag parity per plural form (not union), handle `=n` exact overrides including translator-added overrides where `baseExact` is `undefined`, parse rich tags *before* interpolating untrusted params, format fallbacks with `defaultLocale` plural rules (verify against Japanese/non-English CLDR), and never re-subscribe native `One.Network`/`One.AppState` listeners in a loop.
