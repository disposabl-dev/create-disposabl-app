import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { DEFAULT_SESSION_ID, makeVariantKey, sha256String } from "./store.mjs";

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
    orientations: ["portrait", "landscape"],
    viewports: {
      portrait: { width: 393, height: 852, dpr: 2 },
      landscape: { width: 852, height: 393, dpr: 2 },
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
      closed: { width: 393, height: 852, dpr: 2 },
      open: { width: 840, height: 900, dpr: 2 },
      laptop: { width: 840, height: 900, dpr: 2 },
    },
  },
  android: {
    id: "android",
    label: "Android",
    shortLabel: "Android",
    engine: "peach",
    device: "pixel-10",
    slotId: "and-pixel-10",
    orientations: ["portrait", "landscape"],
    viewports: {
      portrait: { width: 412, height: 915, dpr: 2 },
      landscape: { width: 915, height: 412, dpr: 2 },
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

export function normalizeRoutePath(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "/";
  if (!/^\/(?!\/)/.test(trimmed)) {
    throw new Error(`Invalid route "${trimmed}"; expected a relative path starting with "/".`);
  }
  const qIdx = trimmed.search(/[?#]/);
  const pathPart = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const suffix = qIdx >= 0 ? trimmed.slice(qIdx) : "";
  const cleanPath = pathPart.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return `${cleanPath}${suffix}`;
}

export function routeToScreenId(route) {
  const pathOnly = String(route || "/").split(/[?#]/)[0];
  const clean = pathOnly.replace(/^\/+|\/+$/g, "");
  return clean ? clean.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase() : "home";
}

function humanizeRoute(route) {
  if (route === "/") return "Home";
  return route
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(" / ");
}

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
    if (/\.(ios|android|macos)\.(tsx|ts|jsx|js)$/.test(entry.name)) continue;
    const stem = entry.name
      .replace(/\.web\.(tsx|ts|jsx|js)$/, "")
      .replace(/\.(tsx|ts|jsx|js)$/, "");
    if (stem.startsWith("_") || stem === "layout" || stem === "loading" || stem === "error")
      continue;
    const isIndex = stem === "index" || stem === "page";
    const rawRoute = isIndex ? prefix || "/" : `${prefix}/${stem}`;
    if (rawRoute.includes("[") || rawRoute.includes(":") || rawRoute.includes("*")) continue;
    const route = rawRoute.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
    out.push({ route, sourceFile: full });
  }
  return out;
}

export function discoverScreens(worktreeRoot, appDir, config = {}) {
  const byRoute = new Map();
  const add = (route, sourceFile) => {
    const clean =
      String(route || "/")
        .split(/[?#]/)[0]
        .replace(/\/+$/, "") || "/";
    if (clean.includes("[") || clean.includes(":") || clean.includes("*")) return;
    if (!byRoute.has(clean)) {
      byRoute.set(clean, {
        id: routeToScreenId(clean),
        label: humanizeRoute(clean),
        route: clean,
        sourceFile: sourceFile ? relative(worktreeRoot, sourceFile).replaceAll("\\", "/") : null,
      });
    }
  };

  for (const dir of [join(appDir, "routes"), join(appDir, "app"), join(appDir, "src", "app")]) {
    for (const hit of scanRouteDir(dir)) add(hit.route, hit.sourceFile);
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
        add(p, routesDts);
      }
    }
  }

  // Fallback for repos without generated routes.d.ts: scan routes.ts literal paths & kit route helpers
  const routesTs = join(appDir, "routes.ts");
  if (existsSync(routesTs)) {
    const txt = readFileSync(routesTs, "utf8");
    for (const m of txt.matchAll(/["'](\/[a-zA-Z0-9/_-]+)["']/g)) {
      const p = m[1];
      if (!p.startsWith("/api/") && !p.startsWith("/_")) add(p, routesTs);
    }
    const features = new Set(
      (Array.isArray(config?.features) ? config.features : []).map((f) => String(f).toLowerCase()),
    );
    const hasWebPaths = /\bgetWebPaths\b/.test(txt);
    if (hasWebPaths || /\bchangelogPaths\b/.test(txt)) {
      add("/changelog", routesTs);
      add("/changelog-full", routesTs);
    }
    if (hasWebPaths || /\blegalPaths\b/.test(txt) || /\bstoreCompliancePages\b/.test(txt)) {
      add("/legal/privacy", routesTs);
      add("/legal/terms-of-use", routesTs);
      add("/legal/delete-account", routesTs);
      add("/legal/support", routesTs);
    }
    if (
      features.has("authentication") &&
      (hasWebPaths || /\bgetAccountPaths\b/.test(txt) || /\bsignupPaths\b/.test(txt))
    ) {
      add("/sign-in", routesTs);
      add("/get-started", routesTs);
    }
    if (features.has("api") && (hasWebPaths || /\bgetOpenApiPaths\b/.test(txt))) {
      add("/openapi", routesTs);
    }
  }

  // Respect optional explicit canvas.routes list in disposabl.json (e.g. concrete sample [id] URLs)
  if (Array.isArray(config?.canvas?.routes)) {
    for (const r of config.canvas.routes) {
      if (typeof r === "string" && r.startsWith("/")) add(r, null);
    }
  }

  if (byRoute.size === 0) add("/", null);
  return [...byRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route),
  );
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

  const extractVars = (block) => {
    const out = [];
    for (const m of block.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g)) {
      const name = m[1].trim();
      const val = m[2].trim();
      if (ALLOWED_VAR.test(name) && val.length <= 200 && !/[<>]/.test(val)) {
        out.push(`  ${name}: ${val};`);
      }
    }
    return out;
  };

  const chunks = [];
  for (const m of raw.matchAll(/(?::root|@theme(?:\s+inline)?)\s*\{([^}]*)\}/g)) {
    const vars = extractVars(m[1]);
    if (vars.length) chunks.push(`:root {\n${vars.join("\n")}\n}`);
  }
  for (const m of raw.matchAll(/\.dark\s*\{([^}]*)\}/g)) {
    const vars = extractVars(m[1]);
    if (vars.length) chunks.push(`.dark {\n${vars.join("\n")}\n}`);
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
      if (typeof raw !== "string" || !/^\/(?!\/)/.test(raw.trim())) continue;
      const clean = normalizeRoutePath(raw);
      if (!byRoute.has(clean)) {
        const pathOnly = clean.split(/[?#]/)[0];
        byRoute.set(clean, {
          id: routeToScreenId(pathOnly),
          label: humanizeRoute(pathOnly),
          route: clean,
          sourceFile: null,
        });
      }
    }
  }
  const mergedScreens = [...byRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route),
  );
  let screens = mergedScreens;
  if (Array.isArray(opts.routes) && opts.routes.length) {
    const requested = [];
    const seen = new Set();
    for (const raw of opts.routes) {
      const clean = normalizeRoutePath(raw);
      if (seen.has(clean)) continue;
      seen.add(clean);
      const pathOnly = clean.split(/[?#]/)[0];
      requested.push(
        byRoute.get(clean) ??
          byRoute.get(pathOnly) ?? {
            id: routeToScreenId(pathOnly),
            label: humanizeRoute(pathOnly),
            route: clean,
            sourceFile: null,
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
    const screenList = spec.engine === "peach" ? [screens[0]] : screens;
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
