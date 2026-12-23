# Setup, Identity & Theming

- **`disposabl.json`:** Set a real `name` (starts with a letter), unique lowercase reverse-DNS `id` (never `dev.disposabl.starter`), `scheme`, and `iconBackgroundColor` before writing features.
- **Icon (`apps/app/public/app-icon.png`):** Replace the starter icon with a **1024×1024 px opaque square PNG** (**hard cap: 1 MB**), ~18% centered padding, and no transparent rounded corners. One generates all platform icon sizes automatically.
- **Feature resolution:** Import `apiEnabled`, `authenticationEnabled`, `billingEnabled`, `developerName`, `mobileCallback`, `project`, and `supportEmail` from `apps/app/lib/features.ts` (app) or `packages/backend/convex/features.ts` (backend). Both wrap `resolveFeatures(project)` from `@disposabl/kit/features`.
- **Single stylesheet:** Edit `:root` `light-dark()` tokens and fonts in `apps/app/styles/globals.css` (imported once in `apps/app/layout.tsx`). Keep `@source '../../../node_modules/@disposabl/kit/client';` so Tailwind v4 scans kit classes.
- **App-owned UI:** Customize `apps/app/components/ui/*` (`cn` in `apps/app/lib/utils.ts`), `apps/app/components/AppLogo.tsx`, and the headless-backed Auth, Settings, Feedback, and MCP Consent screens inside `apps/app/components/`.
