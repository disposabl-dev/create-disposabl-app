# Setup, Identity & Theming

## Identity & Manifest (`disposabl.json`)
- Source of truth for `name` (ASCII letter start), unique lowercase reverse-DNS `id` (never `dev.disposabl.starter`), `scheme`, `platforms` (`web`, `android`, `ios`, `macos`, `api`), `features`, `iconBackgroundColor`, and `orientation` (`"default"` unless fixed orientation is needed).
- Game platform defaults: [native-and-games.md](./native-and-games.md#platform-split-default-heuristic-single-source-of-truth).

## Icon & Logos
- Replace `apps/app/public/app-icon.png` with a bespoke **1024×1024 px square PNG** (`< 1 MB`, ~18% padding, opaque ground or clean mark over `iconBackgroundColor`, never pre-rounded transparent corners).
- Optional: `iconDark` (`./public/app-icon-dark.png`) for iOS dark/tinted icons and light/dark `favicon*.svg`. One generates all platform icon assets automatically.

## Feature Exports
Both wrap `resolveFeatures(app)` from `@disposabl/kit/features`, with different exports:
- **`apps/app/lib/features.ts`:** `features`, `app`, `apiEnabled`, `appleAppId`, `authenticationEnabled`, `billingEnabled`, `description`, `developerName`, `keywords`, `mobileCallback`, `seo`, `siteUrl`, `supportEmail`.
- **`packages/backend/convex/features.ts`:** `features`, `app`, `apiEnabled`, `authenticationEnabled`, `billingEnabled`, `developerName`, `mobileCallback`, `supportEmail`.

## SEO, AEO & Open Graph
- Set `url`, `description`, `keywords`, optional `appleAppId` (numeric App Store ID for the iOS Safari Smart App Banner `<meta name="apple-itunes-app" content="app-id=...">`), and optional `seo` (`title`, `tagline`, `twitter`, `accentColor`, `themeColor`, `darkThemeColor`, `disallow`, `llmsSummary`, `ogTheme`) in `disposabl.json`.
- Use `<SeoHead>` (`@disposabl/kit/client/seo`, JSON-LD from `@disposabl/kit/client/seo/schema`) per web route — never put page-specific `<meta name="description">` or `og:*` tags in `apps/app/layout.tsx` or `apps/app/routes/_layout.web.tsx` (One appends child `<Head>` tags without deduplicating).
- `disposabl-kit static-docs` / `disposabl-kit seo` generates `robots.txt`, `sitemap.xml`, `llms.txt`, `llms-full.txt`, `changelog/rss.xml`, `manifest.webmanifest`, and 1200×630 `/og/*.png` cards automatically, and injects `<meta name="apple-itunes-app" content="app-id=...">` across exported HTML whenever `appleAppId` is set in `disposabl.json` or synced via `APPLE_APP_ID` (`disposabl publish connect --store apple`).

## Theme Tokens & Browser Chrome
- Edit `:root` `light-dark()` tokens, `--radius`, and `@theme` fonts in `apps/app/styles/globals.css` (imported once in `apps/app/layout.tsx`). Keep `color-scheme: light dark;`, `@import '@disposabl/kit/styles.css';`, and `@source '../node_modules/@disposabl/kit/client';`.
- To match `<MetaTheme>` browser chrome to your palette or configure the iOS Smart App Banner, pass `lightColor`, `darkColor`, and `appleAppId={features.appleAppId}` directly to `<RootShell />` in `apps/app/layout.tsx` (no custom shell required).

## Native Root Layouts & Offline Convex Guard
- **Custom native root:** Passing custom `children` to `NativeAuthProvider` bypasses `NativeRootLayout`, so wrap your navigator in `<SchemeProvider>` explicitly.
- **Offline / iframe Convex guard:** Gate components calling `useConvexAuth()` or Convex hooks behind `useConvexAvailable()` from `@disposabl/kit/client/auth` (accurate both when `VITE_CONVEX_URL` is unset and inside embedded iframes where `WebAuthProvider` omits `<ConvexProvider>`).

## App-Owned UI
Compose from the 19 `@disposabl/kit/client/ui` primitives (barrel or subpaths like `@disposabl/kit/client/ui/button`, MCP-App safe; `cn` in `apps/app/lib/utils.ts`) + custom `one/ui`/Tailwind components in `apps/app/components/`. Customize `AppLogo.tsx` and replace starter layouts per [design-craft.md](./design-craft.md).
