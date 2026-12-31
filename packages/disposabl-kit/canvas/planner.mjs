import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import {
  DEFAULT_SESSION_ID,
  makeVariantKey,
  normalizeRoutePath,
  routeToScreenId,
  sha256String,
} from "./store.mjs";

export { normalizeRoutePath, routeToScreenId };

export const TARGET_SPECS = {
  "web-desktop": {
    id: "web-desktop",
    label: "Web",
    shortLabel: "Web",
    engine: "web",
    orientations: ["landscape"],
    viewports: { landscape: { width: 1440, height: 900, dpr: 1 } },
  },
  "web-mobile": {
    id: "web-mobile",
    label: "Mobile Web",
    shortLabel: "Mobile Web",
    engine: "web",
    orientations: ["portrait", "landscape"],
    viewports: {
      portrait: { width: 390, height: 844, dpr: 2 },
      landscape: { width: 844, height: 390, dpr: 2 },
    },
  },
  ios: {
    id: "ios",
    label: "iPhone",
    shortLabel: "iPhone",
    engine: "peach",
    device: "iphone-17-pro",
    slotId: "ios-17-pro",
    orientations: ["portrait"],
    viewports: {
      portrait: { width: 402, height: 874, dpr: 2, ptW: 402, ptH: 874 },
    },
  },
  "ios-duo": {
    id: "ios-duo",
    label: "iPhone Duo",
    shortLabel: "Duo",
    engine: "peach",
    device: "iphone-duo",
    slotId: "ios-duo-book",
    orientations: ["closed", "open", "laptop"],
    viewports: {
      closed: { width: 420, height: 611, dpr: 2, ptW: 466, ptH: 678 },
      open: { width: 860, height: 605, dpr: 2, ptW: 951, ptH: 669 },
      laptop: { width: 860, height: 605, dpr: 2, ptW: 951, ptH: 669 },
    },
  },
  android: {
    id: "android",
    label: "Android",
    shortLabel: "Android",
    engine: "peach",
    device: "pixel-10",
    slotId: "and-pixel-10",
    orientations: ["portrait"],
    viewports: {
      portrait: { width: 390, height: 875, dpr: 2, ptW: 360, ptH: 808 },
    },
  },
};

export function findAppDir(worktreeRoot, invocationDir = null) {
  const candidates = [
    ...(invocationDir ? [invocationDir] : []),
    join(worktreeRoot, "apps", "app"),
    worktreeRoot,
  ];
  const hasRoutes = (dir) =>
    existsSync(join(dir, "routes")) ||
    existsSync(join(dir, "routes.ts")) ||
    existsSync(join(dir, "app")) ||
    existsSync(join(dir, "src", "app"));
  for (const dir of candidates) {
    if (hasRoutes(dir)) return dir;
  }
  for (const dir of candidates) {
    if (existsSync(join(dir, "disposabl.json"))) return dir;
  }
  return worktreeRoot;
}

export function readDisposablConfig(worktreeRoot, appDir) {
  for (const f of [join(worktreeRoot, "disposabl.json"), join(appDir, "disposabl.json")]) {
    if (!existsSync(f)) continue;
    try {
      const cfg = JSON.parse(readFileSync(f, "utf8"));
      if (cfg && typeof cfg === "object") return { config: cfg, configPath: f };
    } catch {
      /* ignore invalid json */
    }
  }
  return { config: {}, configPath: null };
}

export function resolveEnabledTargets(config) {
  const raw = Array.isArray(config?.platforms) ? config.platforms : ["web"];
  const set = new Set(raw.map((p) => String(p).toLowerCase()));
  const targets = ["web-desktop", "web-mobile"];
  if (set.has("ios")) targets.push("ios", "ios-duo");
  if (set.has("android")) targets.push("android");
  return targets;
}

function humanizeRoute(route) {
  const qIdx = route.indexOf("?");
  const pathOnly = qIdx >= 0 ? route.slice(0, qIdx) : route;
  const query = qIdx >= 0 ? route.slice(qIdx) : "";
  const base =
    pathOnly === "/"
      ? "Home"
      : pathOnly
          .replace(/^\/+/, "")
          .split("/")
          .map((seg) => seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()))
          .join(" / ");
  return query ? `${base} (${query})` : base;
}

const WEB_ONLY_ROUTE_RE =
  /^\/(?:changelog(?:-full)?|legal|openapi|docs|blog|sign-in|get-started|mcp-consent)(?:[/?#]|$)/i;

function scanRouteDir(rootDir, prefix = "", out = []) {
  if (!existsSync(rootDir)) return out;
  for (const entry of readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_") || entry.name === "api")
        continue;
      const seg = entry.name.startsWith("(") && entry.name.endsWith(")") ? "" : entry.name;
      scanRouteDir(full, seg ? `${prefix}/${seg}` : prefix, out);
      continue;
    }
    if (!/\.(tsx|ts|jsx|js)$/.test(entry.name)) continue;
    if (/\+(api|middleware)\./.test(entry.name) || /\.(test|spec|d)\./.test(entry.name)) continue;
    if (/\.macos\.(tsx|ts|jsx|js)$/.test(entry.name)) continue;
    const isWebOnly = /\.web\.(tsx|ts|jsx|js)$/.test(entry.name);
    const isNativeOnly = /\.(ios|android)\.(tsx|ts|jsx|js)$/.test(entry.name);
    const stem = entry.name
      .replace(/\.(web|ios|android)\.(tsx|ts|jsx|js)$/, "")
      .replace(/\.(tsx|ts|jsx|js)$/, "");
    if (stem.startsWith("_") || stem === "layout" || stem === "loading" || stem === "error")
      continue;
    const isIndex = stem === "index" || stem === "page";
    const rawRoute = isIndex ? prefix || "/" : `${prefix}/${stem}`;
    if (rawRoute.includes("[") || rawRoute.includes(":") || rawRoute.includes("*")) continue;
    const route = rawRoute.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
    out.push({
      route,
      sourceFile: full,
      web: !isNativeOnly,
      native: !isWebOnly,
    });
  }
  return out;
}

export function discoverScreens(worktreeRoot, appDir, config = {}) {
  const byRoute = new Map();
  const add = (
    route,
    sourceFile,
    { web = true, native = true, keepQuery = false, mergeFlags = true } = {},
  ) => {
    let clean;
    if (keepQuery) {
      try {
        clean = normalizeRoutePath(route);
      } catch {
        return;
      }
    } else {
      clean =
        String(route || "/")
          .split(/[?#]/)[0]
          .replace(/\/+$/, "") || "/";
    }
    if (clean.includes("[") || clean.includes(":") || clean.includes("*")) return;
    const existing = byRoute.get(clean);
    if (!existing) {
      byRoute.set(clean, {
        id: routeToScreenId(clean),
        label: humanizeRoute(clean),
        route: clean,
        sourceFile: sourceFile ? relative(worktreeRoot, sourceFile).replaceAll("\\", "/") : null,
        web: Boolean(web),
        native: Boolean(native),
      });
    } else if (mergeFlags) {
      if (web) existing.web = true;
      if (native) existing.native = true;
      if (!existing.sourceFile && sourceFile) {
        existing.sourceFile = relative(worktreeRoot, sourceFile).replaceAll("\\", "/");
      }
    }
  };

  for (const dir of [join(appDir, "routes"), join(appDir, "app"), join(appDir, "src", "app")]) {
    for (const hit of scanRouteDir(dir)) {
      add(hit.route, hit.sourceFile, { web: hit.web, native: hit.native });
    }
  }

  // Prefer One's generated resolved StaticRoutes union (`routes.d.ts`) so routes built from imported
  // helpers (changelog, legal, docs, blog, account, openapi, custom arrays) are discovered accurately.
  const ALIAS_ROUTES = new Set([
    "/privacy",
    "/privacy-policy",
    "/legal/terms",
    "/terms",
    "/terms-of-use",
    "/terms-of-service",
    "/delete-account",
    "/account-deletion",
    "/account/delete",
    "/legal/privacy-request",
    "/privacy-request",
    "/legal/data-deletion",
    "/data-deletion",
    "/support",
    "/help",
    "/contact",
    "/signin",
    "/login",
    "/signup",
    "/sign-up",
    "/device",
    "/connect",
  ]);
  const routesDirFound = byRoute.size > 0;
  const routesTs = join(appDir, "routes.ts");
  const routesTsTxt = existsSync(routesTs) ? readFileSync(routesTs, "utf8") : "";
  const webOnlyRoutesFromConfig = new Set();
  const nativeRoutesFromConfig = new Set();
  let extraRoutesAreWebOnly = false;
  if (routesTsTxt) {
    const normalizeCfgPath = (raw) =>
      "/" +
      String(raw || "")
        .trim()
        .replace(/^\/+|\/+$/g, "");
    for (const m of routesTsTxt.matchAll(
      /\{[^{}]*?\bpath\s*:\s*["']([^"']+)["'][^{}]*?\bfile\s*:\s*["']([^"']+)["'][^{}]*?\}|\{[^{}]*?\bfile\s*:\s*["']([^"']+)["'][^{}]*?\bpath\s*:\s*["']([^"']+)["'][^{}]*?\}/g,
    )) {
      const p = normalizeCfgPath(m[1] ?? m[4]);
      const f = String(m[2] ?? m[3] ?? "");
      if (!p || p.includes(":") || p.includes("[") || p.includes("*")) continue;
      if (/\.web\.[jt]sx?$/i.test(f)) {
        webOnlyRoutesFromConfig.add(p);
      } else {
        nativeRoutesFromConfig.add(p);
      }
    }
    if (routesDirFound && nativeRoutesFromConfig.size === 0) {
      // If `routes/` already supplies native routes and `routes.ts` references no non-layout,
      // non-`.web.` static route files outside `routes/`, any route that only appears in
      // `routes.d.ts` (e.g. `webRoutes(accountPaths, './web/account.web.tsx')`) is web-only.
      const nonWebExtraFiles = [...routesTsTxt.matchAll(/["'](\.[^"']+\.[jt]sx?)["']/g)]
        .map((m) => m[1])
        .filter(
          (f) =>
            !/\.web\.[jt]sx?$/i.test(f) &&
            !/(?:^|\/)_?layout\.[jt]sx?$/i.test(f) &&
            !/^\.\/routes\//.test(f),
        );
      extraRoutesAreWebOnly = nonWebExtraFiles.length === 0;
    }
  }

  const routesDts = join(appDir, "routes.d.ts");
  if (existsSync(routesDts)) {
    const dts = readFileSync(routesDts, "utf8");
    const block = dts.match(/StaticRoutes:\s*([\s\S]*?)(?:\n\s*DynamicRoutes:|\n\s*\})/)?.[1] || "";
    for (const m of block.matchAll(/`(\/[^`]*)`/g)) {
      const p = m[1];
      if (
        !ALIAS_ROUTES.has(p) &&
        !p.startsWith("/api/") &&
        !p.startsWith("/_") &&
        !/\/\([^/]+\)/.test(p)
      ) {
        const isNative =
          nativeRoutesFromConfig.has(p) ||
          (!WEB_ONLY_ROUTE_RE.test(p) &&
            !webOnlyRoutesFromConfig.has(p) &&
            !extraRoutesAreWebOnly);
        add(p, routesDts, { web: true, native: isNative, mergeFlags: false });
      }
    }
  }

  // Fallback for repos without generated routes.d.ts: scan routes.ts literal paths & kit route helpers
  if (routesTsTxt) {
    const txt = routesTsTxt;
    for (const m of txt.matchAll(/["'](\/[a-zA-Z0-9/_-]+)["']/g)) {
      const p = m[1];
      if (!p.startsWith("/api/") && !p.startsWith("/_")) {
        const isNative =
          nativeRoutesFromConfig.has(p) ||
          (!WEB_ONLY_ROUTE_RE.test(p) &&
            !webOnlyRoutesFromConfig.has(p) &&
            !extraRoutesAreWebOnly);
        add(p, routesTs, { web: true, native: isNative, mergeFlags: false });
      }
    }
    const features = new Set(
      (Array.isArray(config?.features) ? config.features : []).map((f) => String(f).toLowerCase()),
    );
    const hasWebPaths = /\bgetWebPaths\b/.test(txt);
    if (hasWebPaths || /\bchangelogPaths\b/.test(txt)) {
      add("/changelog", routesTs, { web: true, native: false, mergeFlags: false });
      add("/changelog-full", routesTs, { web: true, native: false, mergeFlags: false });
    }
    if (hasWebPaths || /\blegalPaths\b/.test(txt) || /\bstoreCompliancePages\b/.test(txt)) {
      add("/legal/privacy", routesTs, { web: true, native: false, mergeFlags: false });
      add("/legal/terms-of-use", routesTs, { web: true, native: false, mergeFlags: false });
      add("/legal/delete-account", routesTs, { web: true, native: false, mergeFlags: false });
      add("/legal/support", routesTs, { web: true, native: false, mergeFlags: false });
    }
    if (
      features.has("authentication") &&
      (hasWebPaths || /\bgetAccountPaths\b/.test(txt) || /\bsignupPaths\b/.test(txt))
    ) {
      add("/sign-in", routesTs, { web: true, native: false, mergeFlags: false });
      add("/get-started", routesTs, { web: true, native: false, mergeFlags: false });
    }
    if (features.has("api") && (hasWebPaths || /\bgetOpenApiPaths\b/.test(txt))) {
      add("/openapi", routesTs, { web: true, native: false, mergeFlags: false });
    }
  }

  // Respect optional explicit canvas.routes list in disposabl.json (e.g. concrete sample [id] URLs)
  if (Array.isArray(config?.canvas?.routes)) {
    for (const r of config.canvas.routes) {
      if (typeof r === "string" && r.startsWith("/")) {
        add(r, null, { web: true, native: !WEB_ONLY_ROUTE_RE.test(r), keepQuery: true });
      }
    }
  }

  if (byRoute.size === 0) add("/", null, { web: true, native: true });
  const sorted = [...byRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route),
  );
  if (!sorted.some((s) => s.native) && sorted[0]) sorted[0].native = true;
  return sorted;
}

/**
 * Extracts the user's personalized design tokens from `styles/globals.css`
 * (color palette, typography, radii) so the Canvas UI matches their app's design schema.
 */
export function extractAppThemeCss(worktreeRoot, appDir) {
  const candidates = [
    join(appDir, "styles", "globals.css"),
    join(appDir, "src", "app", "globals.css"),
    join(appDir, "app", "globals.css"),
    join(worktreeRoot, "apps", "app", "styles", "globals.css"),
  ];
  const file = candidates.find((p) => existsSync(p));
  if (!file) return "";
  const raw = readFileSync(file, "utf8");
  const ALLOWED_VAR =
    /^--(background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|success|success-foreground|warning|warning-foreground|info|info-foreground|border|input|ring|radius|font-sans|font-mono|font-display|surface|ink)[a-z0-9-]*$/i;

  const isSafeVal = (val) => val.length <= 200 && !/[<>]/.test(val) && !/url\s*\(/i.test(val);
  const parseBlock = (block, into) => {
    const cleaned = block.replace(/\/\*[\s\S]*?\*\//g, "");
    const recordStmt = (stmt) => {
      const m = /^(--[a-zA-Z0-9_-]+)\s*:\s*([\s\S]+)$/.exec(stmt.trim());
      if (!m) return;
      const name = m[1].trim();
      const val = m[2].trim();
      if (isSafeVal(val)) into.set(name, val);
    };
    let braceDepth = 0;
    let parenDepth = 0;
    let quote = null;
    let stmt = "";
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (quote) {
        if (braceDepth === 0) stmt += ch;
        if (ch === "\\" && i + 1 < cleaned.length) {
          i++;
          if (braceDepth === 0) stmt += cleaned[i];
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        if (braceDepth === 0) stmt += ch;
      } else if (ch === "{") {
        // Discard accumulated prelude for nested rules/at-rules (e.g. `@supports (--x: ...)`, `&.dark`)
        if (braceDepth === 0) {
          stmt = "";
          parenDepth = 0;
        }
        braceDepth++;
      } else if (ch === "}") {
        if (braceDepth > 0) braceDepth--;
      } else if (braceDepth === 0) {
        if (ch === "(") {
          parenDepth++;
          stmt += ch;
        } else if (ch === ")") {
          if (parenDepth > 0) parenDepth--;
          stmt += ch;
        } else if (ch === ";" && parenDepth === 0) {
          recordStmt(stmt);
          stmt = "";
        } else {
          stmt += ch;
        }
      }
    }
    if (braceDepth === 0 && parenDepth === 0 && stmt.trim()) {
      recordStmt(stmt);
    }
  };
  const collectVarNames = (val) => {
    const names = [];
    for (const m of val.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      names.push(m[1]);
    }
    return names;
  };
  const isValueResolvable = (val, definedKeys) => {
    let pos = 0;
    while (pos < val.length) {
      const idx = val.indexOf("var(", pos);
      if (idx === -1) return true;
      let cur = idx + 4;
      let depth = 1;
      let quote = null;
      let commaIdx = -1;
      while (cur < val.length && depth > 0) {
        const ch = val[cur];
        if (quote) {
          if (ch === "\\" && cur + 1 < val.length) {
            cur += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          depth--;
        } else if (ch === "," && depth === 1 && commaIdx === -1) {
          commaIdx = cur;
        }
        cur++;
      }
      if (depth !== 0) return false;
      const closeIdx = cur - 1;
      const name = val.slice(idx + 4, commaIdx >= 0 ? commaIdx : closeIdx).trim();
      if (!/^--[a-zA-Z0-9_-]+$/.test(name)) return false;
      if (!definedKeys.has(name)) {
        if (commaIdx === -1) return false;
        const fallback = val.slice(commaIdx + 1, closeIdx).trim();
        if (!fallback || !isValueResolvable(fallback, definedKeys)) return false;
      }
      pos = cur;
    }
    return true;
  };
  const resolveScope = (scopeMap, seedKeys, inheritedKeys = new Set()) => {
    const wanted = new Set(seedKeys);
    let grew = true;
    while (grew) {
      grew = false;
      for (const name of [...wanted]) {
        const val = scopeMap.get(name);
        if (!val) continue;
        for (const refName of collectVarNames(val)) {
          if (scopeMap.has(refName) && !wanted.has(refName)) {
            wanted.add(refName);
            grew = true;
          }
        }
      }
    }
    // Prune any variable whose var(...) expressions cannot resolve (respecting valid fallback branches)
    // so we never emit guaranteed-invalid overrides.
    let pruned = true;
    while (pruned) {
      pruned = false;
      const available = new Set([...inheritedKeys, ...wanted]);
      for (const name of [...wanted]) {
        const val = scopeMap.get(name);
        if (!val) continue;
        if (!isValueResolvable(val, available)) {
          wanted.delete(name);
          pruned = true;
        }
      }
    }
    const lines = [];
    for (const [name, val] of scopeMap) {
      if (wanted.has(name)) lines.push(`  ${name}: ${val};`);
    }
    return { wanted, lines };
  };

  const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  const rootAll = new Map();
  const darkAll = new Map();
  const scanTopBlocks = (cssText) => {
    let idx = 0;
    while (idx < cssText.length) {
      const open = cssText.indexOf("{", idx);
      if (open === -1) break;
      const rawHeader = cssText.slice(idx, open);
      const selector = (
        rawHeader.includes(";") ? rawHeader.slice(rawHeader.lastIndexOf(";") + 1) : rawHeader
      ).trim();
      let depth = 1;
      let cur = open + 1;
      let quote = null;
      while (cur < cssText.length && depth > 0) {
        const ch = cssText[cur];
        if (quote) {
          if (ch === "\\" && cur + 1 < cssText.length) {
            cur += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "{") {
          depth++;
        } else if (ch === "}") {
          depth--;
        }
        cur++;
      }
      const body = cssText.slice(open + 1, cur - 1);
      idx = cur;
      if (/^@layer\b/i.test(selector)) {
        scanTopBlocks(body);
      } else if (/^(?::root(?:\s*,\s*:host)?|@theme(?:\s+inline)?)$/i.test(selector)) {
        parseBlock(body, rootAll);
      } else if (/^(?:\.dark|(?::root|html)\.dark)$/i.test(selector)) {
        parseBlock(body, darkAll);
      }
    }
  };
  scanTopBlocks(stripped);

  const chunks = [];
  const rootSeeds = [...rootAll.keys()].filter((k) => ALLOWED_VAR.test(k));
  const rootResolved = resolveScope(rootAll, rootSeeds);
  if (rootResolved.lines.length) {
    chunks.push(`:root {\n${rootResolved.lines.join("\n")}\n}`);
  }
  const darkSeeds = [...darkAll.keys()].filter(
    (k) => ALLOWED_VAR.test(k) || rootResolved.wanted.has(k),
  );
  const darkResolved = resolveScope(darkAll, darkSeeds, rootResolved.wanted);
  if (darkResolved.lines.length) {
    chunks.push(`.dark {\n${darkResolved.lines.join("\n")}\n}`);
  }
  return chunks.join("\n");
}

function fingerprintTree(dirs) {
  const entries = [];
  const walk = (dir, depth = 0) => {
    if (depth > 6 || !existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (
        ent.name.startsWith(".") ||
        ent.name === "node_modules" ||
        ent.name === "_generated" ||
        ent.name === "dist"
      ) {
        continue;
      }
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else {
        try {
          const st = statSync(full);
          entries.push(`${full}:${st.size}:${Math.trunc(st.mtimeMs)}`);
        } catch {
          /* ignore */
        }
      }
    }
  };
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    try {
      const st = statSync(d);
      if (st.isDirectory()) walk(d);
      else entries.push(`${d}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      /* ignore */
    }
  }
  return sha256String(entries.join("\n")).slice(0, 16);
}

export function buildSyncPlan(worktreeRoot, opts = {}) {
  const appDir = findAppDir(worktreeRoot, opts.invocationDir ?? null);
  const { config } = readDisposablConfig(worktreeRoot, appDir);
  const appName =
    (typeof config?.name === "string" && config.name.trim()) || basename(worktreeRoot) || "App";
  const enabledTargets = resolveEnabledTargets(config);
  const selectedTargets =
    Array.isArray(opts.targets) && opts.targets.length
      ? opts.targets.filter((t) => TARGET_SPECS[t])
      : enabledTargets;
  const themes = Array.isArray(opts.themes) && opts.themes.length ? opts.themes : ["light", "dark"];
  const allScreens = discoverScreens(worktreeRoot, appDir, config);
  const byRoute = new Map(allScreens.map((s) => [s.route, s]));
  if (Array.isArray(opts.extraRoutes)) {
    for (const raw of opts.extraRoutes) {
      if (typeof raw !== "string") continue;
      let clean;
      try {
        clean = normalizeRoutePath(raw);
      } catch {
        continue;
      }
      if (!byRoute.has(clean)) {
        const pathOnly = clean.split("?")[0];
        const baseScreen = byRoute.get(pathOnly);
        byRoute.set(clean, {
          id: routeToScreenId(clean),
          label: humanizeRoute(clean),
          route: clean,
          sourceFile: baseScreen?.sourceFile ?? null,
          web: baseScreen ? baseScreen.web : true,
          native: baseScreen ? baseScreen.native : !WEB_ONLY_ROUTE_RE.test(clean),
        });
      }
    }
  }
  const mergedScreens = [...byRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route),
  );
  let screens = mergedScreens;
  const hasExplicitRoutes = Array.isArray(opts.routes) && opts.routes.length > 0;
  if (hasExplicitRoutes) {
    const requested = [];
    const seen = new Set();
    for (const raw of opts.routes) {
      const clean = normalizeRoutePath(raw);
      if (seen.has(clean)) continue;
      seen.add(clean);
      const pathOnly = clean.split("?")[0];
      const baseScreen = byRoute.get(pathOnly);
      requested.push(
        byRoute.get(clean) ?? {
          id: routeToScreenId(clean),
          label: humanizeRoute(clean),
          route: clean,
          sourceFile: baseScreen?.sourceFile ?? null,
          web: true,
          native: true,
        },
      );
    }
    screens = requested;
  }

  const appFingerprint = fingerprintTree([
    join(appDir, "routes"),
    join(appDir, "routes.ts"),
    join(appDir, "layout.tsx"),
    join(appDir, "app"),
    join(appDir, "src"),
    join(appDir, "components"),
    join(appDir, "web"),
    join(appDir, "lib"),
    join(appDir, "styles"),
    join(appDir, "disposabl.json"),
    join(worktreeRoot, "disposabl.json"),
    join(worktreeRoot, "packages", "backend", "convex"),
  ]);

  const sessionId = opts.sessionId || DEFAULT_SESSION_ID;
  const sessionFingerprint = opts.sessionFingerprint || DEFAULT_SESSION_ID;
  const sourceKey = opts.sourceKey || "local";

  const jobs = [];
  for (const target of selectedTargets) {
    const spec = TARGET_SPECS[target];
    const orientations =
      Array.isArray(opts.orientations) && opts.orientations.length
        ? spec.orientations.filter((o) => opts.orientations.includes(o))
        : spec.orientations;
    const filteredScreens = hasExplicitRoutes
      ? screens
      : spec.engine === "peach"
        ? screens.filter((s) => s.native !== false)
        : screens.filter((s) => s.web !== false);
    const screenList = filteredScreens.length > 0 ? filteredScreens : screens.slice(0, 1);
    for (const screen of screenList) {
      for (const theme of themes) {
        for (const orientation of orientations) {
          const viewport = spec.viewports[orientation] || Object.values(spec.viewports)[0];
          const variantKey = makeVariantKey(target, theme, orientation, sessionId);
          const inputHash = sha256String(
            [screen.route, appFingerprint, variantKey, sessionFingerprint, sourceKey].join("|"),
          ).slice(0, 24);
          jobs.push({
            screenId: screen.id,
            route: screen.route,
            target,
            engine: spec.engine,
            device: spec.device ?? null,
            slotId: spec.slotId ?? null,
            theme,
            orientation,
            viewport,
            sessionId,
            sessionFingerprint,
            variantKey,
            inputHash,
          });
        }
      }
    }
  }

  return {
    appDir,
    appName,
    appFingerprint,
    targets: enabledTargets,
    screens,
    themeCss: extractAppThemeCss(worktreeRoot, appDir),
    jobs,
  };
}
