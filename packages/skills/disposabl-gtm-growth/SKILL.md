---
name: disposabl-gtm-growth
description: Unforgettable front door with Hero H1 dominance, one share moment built where pride peaks, verified SSR social metadata, real CLI command-to-operation checks, truthful off-screen launch-kit files, and invisible discovery.
---

# Disposabl GTM & Growth — Unforgettable Front Door, One Share & Verified Claims

People share products they are proud of and remember before they sleep. Build one clear share moment where pride peaks; everything else about growth happens off-screen in launch files and metadata.

## 1. Unforgettable Front Door (`/`)

Follow `disposabl-taste-brand` §0 & §1:
- **Hero (immediately above the fold, top `< 160px`):** Quiet nav (`≤ 3` links, `15–18px` wordmark), 3–6 word sentence-case **H1 (`≥ 36px` and `≥ 1.6×` navbar wordmark)**, one crisp sentence (`≤ 12` words), one primary CTA, and one full-bleed **dual-polarity signature visual** (never a raw opaque light PNG pasted onto dark mode).
- **One clear hero proof:** a living visual · one interactive input that produces a real working preview · one real copyable CLI command (developer infrastructure only, backed by actual `/openapi.json` operations).
- **`≤ 2` quiet editorial bands** (`≤ 4`-word heading, `≤ 12`-word sentence, one visual each) and a minimal footer (`≤ 4` links).
- **Route discipline:** Create `/pricing` only for paid products. Create `/docs` only for developer products. Create `/developers` (linked only from the footer) if a non-technical consumer product also exposes API/CLI/SDK/agent-plugin targets.
- **Audience fluency:** Speak strictly in the everyday language of the buyer (`disposabl-product-craft` §3 Leak Ban).

## 2. One Share Moment & Verified Public Unfurls

Where sharing serves the product, place **exactly one** `Share` action on the user's finished artifact (never stack Copy / Create Permalink / Share Card piles, and never print raw permalink paths as body copy):

1. On tap, call `createShare` to persist an immutable public snapshot (`slug` + allowlisted public fields) and receive `{ slug, url }` on the configured public origin.
2. Invoke native `share(title=..., url=url, files=["#share-card"])` where supported, or copy `url` via `copyText(url)` with a quiet 2-second confirmation toast on web.
3. Opening the copied URL in a clean browser must render the sender's exact frozen presentation (HTTP `200`, never the viewer's own workspace or seeded data). For live interactive shares (such as event bookings), presentation stays frozen while capacity resolves against the single canonical server event ledger. An unknown slug returns HTTP `404` and a clean missing-record state.
4. **Verified SSR `1200×630` Social Preview (`assets/og-share.png`):** Show the product or game title paired with a crisp real product or 2.5D/3D gameplay frame — never code diffs, raw logos on empty fields, or stretched screenshots. Wire `<meta property="og:image" content="https://<origin>/assets/og-share.png">` (and `og:title`, `og:description`) directly into `apps/apps/app.json` → `host.web.head`. Verify by fetching raw HTML without executing scripts that `<head>` contains `og:image` and its public URL decodes as a `1200×630` PNG (`HTTP 200`).

## 3. Command-to-Operation & Truthful Launch Kit (`.exact/launch-kit/`)

Author launch materials strictly as files in `.exact/launch-kit/launch-posts.md` (never rendered inside the app):

- **Short-post thread** (4–6 concise posts leading with the problem and real outcome).
- **Launch-directory pack** (60-character tagline, plain description, maker note, gallery captions).
- **Community forum post** & **professional network post** tailored to the actual audience.
- **30–45s demo script** (widescreen 16:9 and vertical 9:16 storyboard).
- **Command-to-operation gate (developer products):** Every CLI command advertised on `/`, `/docs`, or launch posts must install cleanly in a fresh shell and map to real operations in live `/openapi.json` (an empty `paths: {}` fails any advertised service command). Verify one real execution with persisted effect and one invalid input returning a nonzero exit.
- **Claim-by-claim truthfulness gate (P0):** Every factual claim in launch copy, captions, pricing, and discovery files (platforms, export codecs, dimensions, capacity limits, undo flows, native tabs, purchase restore, live URLs) must map to a `PASS` row in `.exact/studio-qa.md` on the published build. Narrow unsupported wording to the observed host or delete the claim.

## 4. Invisible Search & Agent Discovery

- Serve `/robots.txt`, `/sitemap.xml`, and `/llms.txt` as HTTP files whose listed routes match actual live routes in the app. Never link, mention, or render `/llms.txt` or a plain-text spec summary box inside visible UI or the footer.
- Add structured JSON-LD (`SoftwareApplication` or `VideoGame`) in `apps/apps/app.json` → `host.web.head`.
- Register real domain `tool` declarations and `intents.tools` silently for agent interoperability; never mention agent protocols in visible copy.
