import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { DEFAULT_SESSION_ID, makeVariantKey } from "./store.mjs";

export const CAPTURE_ENGINE_VERSION = "v3.4";

export const VARIANT_GROUPS = [
  { id: "light:portrait", theme: "light", orientation: "portrait", label: "Light · Portrait" },
  { id: "dark:portrait", theme: "dark", orientation: "portrait", label: "Dark · Portrait" },
  { id: "light:landscape", theme: "light", orientation: "landscape", label: "Light · Landscape" },
  { id: "dark:landscape", theme: "dark", orientation: "landscape", label: "Dark · Landscape" },
  { id: "light:closed", theme: "light", orientation: "closed", label: "Light · Closed" },
  { id: "dark:closed", theme: "dark", orientation: "closed", label: "Dark · Closed" },
  { id: "light:book", theme: "light", orientation: "book", label: "Light · Book" },
  { id: "dark:book", theme: "dark", orientation: "book", label: "Dark · Book" },
  { id: "light:laptop", theme: "light", orientation: "laptop", label: "Light · Laptop" },
  { id: "dark:laptop", theme: "dark", orientation: "laptop", label: "Dark · Laptop" },
];

export const TARGET_SPECS = {
  "web-desktop": {
    id: "web-desktop",
    label: "Web",
    engine: "web",
    device: "desktop",
    orientations: ["landscape"],
    viewport: {
      landscape: { width: 1440, height: 900, dpr: 1 },
    },
  },
  "web-mobile": {
    id: "web-mobile",
    label: "Web (Mobile)",
    engine: "web",
    device: "mobile-web",
    orientations: ["portrait", "landscape"],
    viewport: {
      portrait: { width: 390, height: 844, dpr: 2 },
      landscape: { width: 844, height: 390, dpr: 2 },
    },
  },
  ios: {
    id: "ios",
    label: "iPhone",
    engine: "peach",
    device: "iphone-17-pro",
    slotId: "ios-17-pro",
    orientations: ["portrait", "landscape"],
    viewport: {
      portrait: { width: 402, height: 874, dpr: 2 },
      landscape: { width: 874, height: 402, dpr: 2 },
    },
  },
  "ios-duo": {
    id: "ios-duo",
    label: "iPhone Duo",
    engine: "peach",
    device: "iphone-duo",
    slotId: "ios-duo-book",
    orientations: ["closed", "book", "laptop"],
    viewport: {
      closed: { width: 466, height: 678, dpr: 2 },
      book: { width: 951, height: 669, dpr: 2 },
      laptop: { width: 951, height: 669, dpr: 2 },
    },
  },
  android: {
    id: "android",
    label: "Android",
    engine: "peach",
    device: "pixel-10",
    slotId: "and-pixel-10",
    orientations: ["portrait", "landscape"],
    viewport: {
      portrait: { width: 360, height: 808, dpr: 2 },
      landscape: { width: 808, height: 360, dpr: 2 },
    },
  },
};

const normPosix = (p) => p.split("\\").join("/");

export function readDisposablConfig(repoRoot, appDir = null) {
  const candidates = [
    ...(appDir ? [join(appDir, "disposabl.json")] : []),
    join(repoRoot, "disposabl.json"),
    join(repoRoot, "apps", "app", "disposabl.json"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      return { file, config: JSON.parse(readFileSync(file, "utf8")) };
    } catch {
      return { file, config: {} };
    }
  }
  return { file: null, config: {} };
}

const ALLOWED_THEME_VARS = new Set([
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--success",
  "--success-foreground",
  "--warning",
  "--warning-foreground",
  "--info",
  "--info-foreground",
  "--border",
  "--input",
  "--ring",
  "--radius",
  "--font-sans",
  "--font-display",
  "--font-mono",
]);

function isSafeCssValue(val) {
  if (!val || val.length > 260) return false;
  if (/[{};<>\\]|url\s*\(|expression\s*\(|@import/i.test(val)) return false;
  return true;
}

/**
 * Extract the app's own CSS design tokens from styles/globals.css so the Canvas UI
 * feels personalized to the user's design system while staying standardized.
 */
export function extractAppDesignTokens(repoRoot, appDir = null) {
  const candidates = [
    ...(appDir
      ? [
          join(appDir, "styles", "globals.css"),
          join(appDir, "src", "styles", "globals.css"),
          join(appDir, "app", "globals.css"),
        ]
      : []),
    join(repoRoot, "apps", "app", "styles", "globals.css"),
    join(repoRoot, "styles", "globals.css"),
  ];
  const tokens = {};
  let sourceFile = null;
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const declRe = /(--[a-z0-9-]+)\s*:\s*([^;\n{}]+);/gi;
      let m;
      while ((m = declRe.exec(css)) !== null) {
        const name = m[1].trim().toLowerCase();
        const value = m[2].trim();
        if (ALLOWED_THEME_VARS.has(name) && isSafeCssValue(value)) {
          tokens[name] = value;
        }
      }
      sourceFile = normPosix(relative(repoRoot, file));
      break;
    } catch {
      /* ignore unreadable css */
    }
  }
  return { sourceFile, tokens };
}

export function resolveAppIconPath(repoRoot, appDir, config, preferDark = false) {
  const raw = preferDark && config?.iconDark ? config.iconDark : config?.icon;
  const rels = [raw, "./public/app-icon.png", "./public/icon.png"].filter(Boolean);
  for (const rel of rels) {
    for (const base of [appDir, repoRoot].filter(Boolean)) {
      const full = resolve(base, rel);
      if (existsSync(full) && statSync(full).isFile()) return full;
    }
  }
  return null;
}

export function resolveActiveTargets(config, requestedTargets = null) {
  const declared = Array.isArray(config?.platforms)
    ? config.platforms.map((p) => String(p).toLowerCase())
    : [];
  const active = ["web-desktop", "web-mobile"];
  if (declared.includes("ios")) {
    active.push("ios", "ios-duo");
  }
  if (declared.includes("android")) active.push("android");

  if (!requestedTargets || !requestedTargets.length) return active;
  const wanted = new Set(requestedTargets.map((t) => t.toLowerCase()));
  if (wanted.has("web")) {
    wanted.add("web-desktop");
    wanted.add("web-mobile");
  }
  if (wanted.has("ios")) {
    wanted.add("ios");
    wanted.add("ios-duo");
  }
  return active.filter((t) => wanted.has(t));
}

function isStandaloneAppDir(dir) {
  return (
    existsSync(join(dir, "one.config.ts")) ||
    existsSync(join(dir, "disposabl.json")) ||
    existsSync(join(dir, "next.config.mjs")) ||
    existsSync(join(dir, "next.config.ts")) ||
    existsSync(join(dir, "next.config.js")) ||
    existsSync(join(dir, "vite.config.ts")) ||
    existsSync(join(dir, "vite.config.js")) ||
    existsSync(join(dir, "app.json")) ||
    existsSync(join(dir, "routes"))
  );
}

export function findAppDir(repoRoot, invocationDir = null) {
  if (invocationDir && invocationDir !== repoRoot && isStandaloneAppDir(invocationDir)) {
    return invocationDir;
  }
  const monorepoApp = join(repoRoot, "apps", "app");
  if (existsSync(join(monorepoApp, "one.config.ts")) || existsSync(join(monorepoApp, "routes"))) {
    return monorepoApp;
  }
  return repoRoot;
}

const ROUTE_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".mjs"]);
const SKIP_ROUTE_PREFIXES = ["_", "+"];
const IGNORED_FILE_RE = /\.(test|spec|stories|story|d)\.(tsx|ts|jsx|js|mjs)$/i;

function fileToRouteInfo(relFile, mode = "one") {
  if (IGNORED_FILE_RE.test(relFile)) return null;
  const noExt = relFile
    .replace(/\.(web|ios|android|macos|native)\.(tsx|ts|jsx|js|mjs)$/, "")
    .replace(/\.(tsx|ts|jsx|js|mjs)$/, "");
  const segments = noExt.split("/").filter(Boolean);
  if (!segments.length) return null;

  if (mode === "next-app") {
    const leaf = segments[segments.length - 1];
    if (leaf !== "page") return null;
    segments.pop();
  }

  const out = [];
  let dynamic = false;
  for (const seg of segments) {
    if (SKIP_ROUTE_PREFIXES.some((p) => seg.startsWith(p))) return null;
    if (seg === "api") return null;
    if (seg.startsWith("(") && seg.endsWith(")")) continue;
    if (seg === "index") continue;
    if (seg.startsWith(":") || (seg.startsWith("[") && seg.endsWith("]"))) {
      dynamic = true;
      const inner = seg.startsWith("[") ? seg.slice(1, -1) : seg.slice(1);
      if (inner.startsWith("...")) out.push(`*${inner.slice(3) || "slug"}`);
      else out.push(`:${inner}`);
      continue;
    }
    out.push(seg);
  }
  return { route: `/${out.join("/")}`, dynamic };
}

export function compileDynamicPatternRegex(pattern) {
  const parts = String(pattern || "")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  if (!parts.length) return null;
  const expr = parts
    .map((p) => {
      if (p.startsWith("*")) return "(.+)";
      if (p.startsWith(":")) return "([^/]+)";
      return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^/${expr}$`);
}

export function matchDynamicRoute(pathname, dynamicPatterns) {
  if (!pathname || !Array.isArray(dynamicPatterns) || !dynamicPatterns.length) return null;
  const clean = String(pathname).split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  for (const dp of dynamicPatterns) {
    const re = dp.regex || compileDynamicPatternRegex(dp.pattern);
    if (re && re.test(clean)) return dp;
  }
  return null;
}

function isWebOnlyFile(filePath) {
  return /\.web\.(tsx|ts|jsx|js|mjs)$/i.test(filePath);
}

function walkRouteFiles(dir, baseDir, acc, dynAcc, mode = "one") {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      walkRouteFiles(full, baseDir, acc, dynAcc, mode);
    } else if (entry.isFile() && ROUTE_EXTS.has(extname(entry.name))) {
      const rel = normPosix(relative(baseDir, full));
      const info = fileToRouteInfo(rel, mode);
      if (!info) continue;
      if (info.dynamic) {
        dynAcc?.push({ pattern: info.route, fullPath: full, webOnly: isWebOnlyFile(full) });
      } else {
        acc.push({ route: info.route, fullPath: full, webOnly: isWebOnlyFile(full) });
      }
    }
  }
}

function parseExplicitRoutesTs(routesTsPath, appDir) {
  if (!existsSync(routesTsPath)) return { staticRoutes: [], dynamicRoutes: [] };
  const src = readFileSync(routesTsPath, "utf8");
  const staticRoutes = [];
  const dynamicRoutes = [];
  const re =
    /kind\s*:\s*['"]route['"][^}]*?path\s*:\s*['"]([^'"]+)['"][^}]*?file\s*:\s*['"]([^'"]+)['"]/gs;
  let m;
  while ((m = re.exec(src)) !== null) {
    const rawPath = m[1].trim();
    const rawFile = m[2].trim();
    if (!rawPath) continue;
    const route = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const fullPath = resolve(appDir, rawFile);
    const resolved = existsSync(fullPath) ? fullPath : routesTsPath;
    if (rawPath.includes(":") || rawPath.includes("*") || rawPath.includes("[")) {
      const normalized = route
        .split("/")
        .map((seg) =>
          seg.startsWith("[") && seg.endsWith("]")
            ? seg.startsWith("[...")
              ? `*${seg.slice(4, -1) || "slug"}`
              : `:${seg.slice(1, -1)}`
            : seg,
        )
        .join("/");
      dynamicRoutes.push({
        pattern: normalized,
        fullPath: resolved,
        webOnly: isWebOnlyFile(resolved),
      });
    } else {
      staticRoutes.push({ route, fullPath: resolved, webOnly: isWebOnlyFile(resolved) });
    }
  }
  return { staticRoutes, dynamicRoutes };
}

export function routeToScreenId(route) {
  if (route === "/") return "home";
  const slug =
    route
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "page";
  const suffix = createHash("sha256").update(route).digest("hex").slice(0, 6);
  return `${slug}_${suffix}`;
}

function collectFallbackEntryFiles(appDir) {
  const candidates = [
    join(appDir, "index.html"),
    join(appDir, "package.json"),
    join(appDir, "routes.ts"),
    join(appDir, "src", "App.tsx"),
    join(appDir, "src", "App.jsx"),
    join(appDir, "src", "main.tsx"),
    join(appDir, "src", "main.ts"),
    join(appDir, "src", "index.tsx"),
    join(appDir, "App.tsx"),
    join(appDir, "App.js"),
  ];
  return candidates.filter((f) => existsSync(f) && statSync(f).isFile());
}

function usesDisposablKit(appDir) {
  const oneCfg = join(appDir, "one.config.ts");
  if (!existsSync(oneCfg)) return null;
  try {
    const src = readFileSync(oneCfg, "utf8");
    return /@disposabl\/kit/.test(src) ? oneCfg : null;
  } catch {
    return null;
  }
}

function resolveKitRouteFiles(repoRoot, appDir, oneCfg, route) {
  const files = [oneCfg];
  const { file: configFile } = readDisposablConfig(repoRoot, appDir);
  if (configFile && existsSync(configFile)) files.push(configFile);

  const tryAdd = (...relParts) => {
    const p = join(...relParts);
    if (existsSync(p) && statSync(p).isFile() && !files.includes(p)) files.push(p);
  };

  if (route.startsWith("/legal/")) {
    tryAdd(appDir, "web", "legal.web.tsx");
    tryAdd(appDir, "web", "legal.tsx");
  } else if (route.startsWith("/changelog")) {
    tryAdd(appDir, "web", "changelog.web.tsx");
    tryAdd(appDir, "web", "changelog.tsx");
    tryAdd(repoRoot, "CHANGELOG.md");
    tryAdd(appDir, "CHANGELOG.md");
  } else if (route === "/openapi") {
    tryAdd(appDir, "web", "openapi.web.tsx");
    tryAdd(appDir, "web", "openapi.tsx");
    tryAdd(repoRoot, "packages", "backend", "convex", "platforms.generated.json");
  } else if (["/sign-in", "/get-started", "/device", "/connect"].includes(route)) {
    tryAdd(appDir, "web", "auth.web.tsx");
    tryAdd(appDir, "web", "account.web.tsx");
    tryAdd(appDir, "components", "AuthView.tsx");
  }
  return files;
}

function discoverDisposablKitRoutes(repoRoot, appDir) {
  const oneCfg = usesDisposablKit(appDir);
  if (!oneCfg) return [];
  const { config } = readDisposablConfig(repoRoot, appDir);
  const features = Array.isArray(config?.features)
    ? config.features.map((f) => String(f).toLowerCase())
    : [];
  const routes = [];
  if (features.includes("authentication")) {
    routes.push("/sign-in", "/get-started", "/device", "/connect");
  }
  routes.push(
    "/changelog",
    "/changelog-full",
    "/legal/privacy",
    "/legal/terms-of-use",
    "/legal/delete-account",
    "/legal/support",
  );
  if (features.includes("api")) {
    routes.push("/openapi");
  }
  return routes.map((route) => ({
    route,
    files: resolveKitRouteFiles(repoRoot, appDir, oneCfg, route),
    webOnly: true,
  }));
}

export function discoverScreens(
  repoRoot,
  routeFilter = null,
  invocationDir = null,
  discoveredRoutes = [],
) {
  const appDir = findAppDir(repoRoot, invocationDir);
  const byRoute = new Map();
  const byPattern = new Map();

  const addEntry = (item) => {
    const itemFiles = Array.isArray(item.files) ? item.files : [item.fullPath];
    const cur = byRoute.get(item.route);
    if (!cur) {
      byRoute.set(item.route, {
        files: [...new Set(itemFiles)],
        webOnly: item.webOnly,
        dynamicPattern: item.dynamicPattern || null,
        discoveredFrom: item.discoveredFrom || null,
      });
    } else {
      for (const f of itemFiles) {
        if (!cur.files.includes(f)) cur.files.push(f);
      }
      cur.webOnly = cur.webOnly && item.webOnly;
    }
  };

  const addDynamic = (item) => {
    const itemFiles = Array.isArray(item.files) ? item.files : [item.fullPath];
    const cur = byPattern.get(item.pattern);
    if (!cur) {
      byPattern.set(item.pattern, {
        pattern: item.pattern,
        files: [...new Set(itemFiles)],
        webOnly: item.webOnly,
      });
    } else {
      for (const f of itemFiles) {
        if (!cur.files.includes(f)) cur.files.push(f);
      }
      cur.webOnly = cur.webOnly && item.webOnly;
    }
  };

  // 1. One framework conventions
  const fileEntries = [];
  const dynEntries = [];
  walkRouteFiles(join(appDir, "routes"), join(appDir, "routes"), fileEntries, dynEntries, "one");
  for (const item of fileEntries) addEntry(item);
  for (const item of dynEntries) addDynamic(item);
  const explicit = parseExplicitRoutesTs(join(appDir, "routes.ts"), appDir);
  for (const item of explicit.staticRoutes) addEntry(item);
  for (const item of explicit.dynamicRoutes) addDynamic(item);

  // 2. Standalone Next.js / Expo Router / Vite conventions when no One routes exist
  if (byRoute.size === 0) {
    const altEntries = [];
    const altDyn = [];
    if (existsSync(join(appDir, "src", "routes"))) {
      walkRouteFiles(
        join(appDir, "src", "routes"),
        join(appDir, "src", "routes"),
        altEntries,
        altDyn,
        "one",
      );
    }
    if (existsSync(join(appDir, "src", "pages"))) {
      walkRouteFiles(
        join(appDir, "src", "pages"),
        join(appDir, "src", "pages"),
        altEntries,
        altDyn,
        "one",
      );
    }
    if (existsSync(join(appDir, "pages"))) {
      walkRouteFiles(join(appDir, "pages"), join(appDir, "pages"), altEntries, altDyn, "one");
    }
    for (const appRoot of [join(appDir, "src", "app"), join(appDir, "app")]) {
      if (!existsSync(appRoot)) continue;
      const nextEntries = [];
      const nextDyn = [];
      walkRouteFiles(appRoot, appRoot, nextEntries, nextDyn, "next-app");
      if (nextEntries.length || nextDyn.length) {
        altEntries.push(...nextEntries);
        altDyn.push(...nextDyn);
      } else {
        walkRouteFiles(appRoot, appRoot, altEntries, altDyn, "one");
      }
    }
    for (const item of altEntries) addEntry(item);
    for (const item of altDyn) addDynamic(item);
  }

  // 3. Fallback single-screen app / game
  if (byRoute.size === 0) {
    const fallbacks = collectFallbackEntryFiles(appDir);
    byRoute.set("/", {
      files: fallbacks.length ? fallbacks : [appDir],
      webOnly: false,
      dynamicPattern: null,
      discoveredFrom: null,
    });
  }

  // 4. Supplement with canonical @disposabl/kit plugin routes AFTER normal page discovery
  for (const item of discoverDisposablKitRoutes(repoRoot, appDir)) {
    if (!byRoute.has(item.route)) addEntry(item);
  }

  const dynamicPatterns = [...byPattern.values()].map((dp) => ({
    pattern: dp.pattern,
    regex: compileDynamicPatternRegex(dp.pattern),
    files: [...dp.files].sort(),
    sourceFile: normPosix(relative(repoRoot, dp.files[0])) || ".",
    webOnly: dp.webOnly,
  }));

  // 5. Materialize any crawled concrete dynamic URLs matching active dynamic patterns
  for (const d of Array.isArray(discoveredRoutes) ? discoveredRoutes : []) {
    if (!d?.route || byRoute.has(d.route)) continue;
    const matched = matchDynamicRoute(d.route, dynamicPatterns);
    if (!matched) continue;
    addEntry({
      route: d.route,
      files: matched.files,
      webOnly: matched.webOnly,
      dynamicPattern: matched.pattern,
      discoveredFrom: d.fromRoute || null,
    });
  }

  const filterSet =
    routeFilter && routeFilter.length
      ? new Set(routeFilter.map((r) => (r.startsWith("/") ? r : `/${r}`)))
      : null;

  const screens = [...byRoute.entries()]
    .filter(([route]) => !filterSet || filterSet.has(route))
    .sort(([a], [b]) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)))
    .map(([route, info]) => {
      const files = [...info.files].sort();
      const primary = files[0];
      const sourceFile = normPosix(relative(repoRoot, primary)) || ".";
      const id = routeToScreenId(route);
      const label =
        route === "/"
          ? "Home"
          : route
              .replace(/^\//, "")
              .split("/")
              .map((seg) =>
                seg
                  .split("-")
                  .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                  .join(" "),
              )
              .join(" / ");
      return {
        id,
        label,
        route,
        sourceFile,
        files,
        webOnly: info.webOnly,
        ...(info.dynamicPattern ? { dynamicPattern: info.dynamicPattern } : {}),
        ...(info.discoveredFrom ? { discoveredFrom: info.discoveredFrom } : {}),
        states: [{ id: "default", label: "Default" }],
      };
    });

  return { appDir, screens, dynamicPatterns };
}

const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+(?:[^\n]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const CSS_IMPORT_RE = /@import\s+(?:url\()?['"]([^'"]+)['"]\)?/g;
const RESOLVE_EXTS = [
  "",
  ".tsx",
  ".ts",
  ".web.tsx",
  ".ios.tsx",
  ".android.tsx",
  ".native.tsx",
  ".jsx",
  ".js",
  ".mjs",
  ".css",
  ".scss",
  "/index.tsx",
  "/index.web.tsx",
  "/index.ios.tsx",
  "/index.android.tsx",
  "/index.ts",
  "/index.js",
];

function stripJsonCommentsAndCommas(raw) {
  let out = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      if (i < raw.length) out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function loadLocalPathAliases(repoRoot, appDir) {
  const aliases = [];
  const seen = new Set();
  for (const dir of [appDir, repoRoot]) {
    if (!dir) continue;
    for (const cfgName of ["tsconfig.json", "jsconfig.json"]) {
      const cfgPath = join(dir, cfgName);
      if (!existsSync(cfgPath) || seen.has(cfgPath)) continue;
      seen.add(cfgPath);
      try {
        const parsed = JSON.parse(stripJsonCommentsAndCommas(readFileSync(cfgPath, "utf8")));
        const co = parsed?.compilerOptions;
        if (!co || typeof co !== "object") continue;
        const baseDir = co.baseUrl ? resolve(dir, co.baseUrl) : dir;
        if (co.paths && typeof co.paths === "object") {
          for (const [pattern, targets] of Object.entries(co.paths)) {
            if (!Array.isArray(targets)) continue;
            const starIdx = pattern.indexOf("*");
            const prefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
            const suffix = starIdx >= 0 ? pattern.slice(starIdx + 1) : "";
            aliases.push({
              prefix,
              suffix,
              hasWildcard: starIdx >= 0,
              baseDir,
              targets: targets.filter((t) => typeof t === "string"),
            });
          }
        }
      } catch {
        /* ignore malformed tsconfig */
      }
    }
  }
  return aliases;
}

function resolveFileCandidates(basePath) {
  const cleanBase = basePath.replace(/\.(js|mjs|jsx)$/, "");
  const bases = cleanBase !== basePath ? [basePath, cleanBase] : [basePath];
  const hits = new Set();
  for (const base of bases) {
    for (const ext of RESOLVE_EXTS) {
      const candidate = `${base}${ext}`;
      if (existsSync(candidate) && statSync(candidate).isFile()) hits.add(candidate);
    }
  }
  return [...hits];
}

function resolveLocalImportsAll(fromFile, spec, aliases = []) {
  if (spec.startsWith(".")) {
    return resolveFileCandidates(resolve(dirname(fromFile), spec));
  }
  if (!aliases.length) return [];
  const hits = new Set();
  for (const alias of aliases) {
    if (alias.hasWildcard) {
      if (!spec.startsWith(alias.prefix) || (alias.suffix && !spec.endsWith(alias.suffix))) {
        continue;
      }
      const matched = spec.slice(
        alias.prefix.length,
        alias.suffix ? spec.length - alias.suffix.length : undefined,
      );
      for (const t of alias.targets) {
        const replaced = t.includes("*") ? t.replace("*", matched) : t;
        for (const f of resolveFileCandidates(resolve(alias.baseDir, replaced))) hits.add(f);
      }
    } else if (spec === alias.prefix) {
      for (const t of alias.targets) {
        for (const f of resolveFileCandidates(resolve(alias.baseDir, t))) hits.add(f);
      }
    }
  }
  return [...hits];
}

function collectAncestorLayouts(appDir, entryFile) {
  const out = [];
  if (!entryFile || !existsSync(entryFile)) return out;
  let cur = statSync(entryFile).isDirectory() ? entryFile : dirname(entryFile);
  const stopAt = resolve(appDir);
  for (let i = 0; i < 12; i++) {
    for (const name of [
      "_layout.tsx",
      "_layout.web.tsx",
      "_layout.ios.tsx",
      "_layout.android.tsx",
      "layout.tsx",
      "layout.web.tsx",
    ]) {
      const f = join(cur, name);
      if (existsSync(f) && statSync(f).isFile()) out.push(f);
    }
    if (resolve(cur) === stopAt) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return out;
}

export function collectTransitiveLocalFiles(entryFiles, maxFiles = 400, aliases = []) {
  const visited = new Set();
  const queue = [];
  for (const f of entryFiles) {
    if (f && existsSync(f) && statSync(f).isFile()) queue.push(resolve(f));
  }
  while (queue.length && visited.size < maxFiles) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    let src = "";
    try {
      src = readFileSync(cur, "utf8");
    } catch {
      continue;
    }
    for (const re of [IMPORT_RE, CSS_IMPORT_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src)) !== null) {
        const spec = m[1] || m[2];
        if (!spec) continue;
        for (const resolved of resolveLocalImportsAll(cur, spec, aliases)) {
          if (!visited.has(resolved)) queue.push(resolved);
        }
      }
    }
  }
  return [...visited].sort();
}

export function computeScreenBaseHash(repoRoot, appDir, screen) {
  const h = createHash("sha256");
  h.update(`canvas-kit-plan-${CAPTURE_ENGINE_VERSION}\0`);
  h.update(`${screen.route}\0${screen.sourceFile}\0`);

  const aliases = loadLocalPathAliases(repoRoot, appDir);
  const sharedRoots = [
    join(repoRoot, "disposabl.json"),
    join(appDir, "disposabl.json"),
    join(appDir, "package.json"),
    join(appDir, "styles", "globals.css"),
    join(appDir, "layout.tsx"),
    join(appDir, "layout.web.tsx"),
    join(appDir, "routes.ts"),
    ...screen.files.flatMap((f) => collectAncestorLayouts(appDir, f)),
    ...screen.files,
  ];
  const deps = collectTransitiveLocalFiles(sharedRoots, 400, aliases);

  for (const file of deps) {
    try {
      h.update(normPosix(relative(repoRoot, file)));
      h.update("\0");
      h.update(readFileSync(file));
      h.update("\0");
    } catch {
      /* ignore unreadable file */
    }
  }
  return h.digest("hex");
}

export function readDeclaredCanvasUsers(config, env = process.env) {
  const fromConfig = Array.isArray(config?.canvas?.users) ? config.canvas.users : [];
  let fromEnv = [];
  if (typeof env?.DISPOSABL_CANVAS_USERS === "string" && env.DISPOSABL_CANVAS_USERS.trim()) {
    try {
      const parsed = JSON.parse(env.DISPOSABL_CANVAS_USERS);
      if (Array.isArray(parsed)) fromEnv = parsed;
    } catch {
      /* ignore malformed env JSON */
    }
  }
  return [...fromConfig, ...fromEnv];
}

export function computeVariantInputHash({
  appId = "",
  baseHash,
  target,
  device = "",
  viewport = null,
  theme,
  orientation,
  sessionId = DEFAULT_SESSION_ID,
  sessionFingerprint = DEFAULT_SESSION_ID,
  sourceKey = "local",
  stateId = "default",
}) {
  const vpStr = viewport ? `${viewport.width}x${viewport.height}@${viewport.dpr ?? 1}` : "";
  const authPart =
    !sessionId || sessionId === DEFAULT_SESSION_ID
      ? ""
      : `|${sessionId}:${sessionFingerprint || "unauth"}`;
  const srcPart = !sourceKey || sourceKey === "local" ? "" : `|src:${sourceKey}`;
  return createHash("sha256")
    .update(
      `${CAPTURE_ENGINE_VERSION}|${appId}|${baseHash}|${target}|${device}|${vpStr}|${theme}|${orientation}|${stateId}${authPart}${srcPart}`,
    )
    .digest("hex")
    .slice(0, 32);
}

export function buildSyncPlan(repoRoot, opts = {}) {
  const { appDir, screens, dynamicPatterns } = discoverScreens(
    repoRoot,
    opts.routes ?? null,
    opts.invocationDir ?? null,
    opts.discoveredRoutes ?? [],
  );
  const { config } = readDisposablConfig(repoRoot, appDir);
  const targets = resolveActiveTargets(config, opts.targets ?? null);
  const themes = opts.themes?.length ? opts.themes : ["light", "dark"];
  const orientations = opts.orientations?.length ? opts.orientations : null;
  const sourceKey = typeof opts.sourceKey === "string" && opts.sourceKey ? opts.sourceKey : "local";
  const sessionList =
    Array.isArray(opts.sessions) && opts.sessions.length
      ? opts.sessions.map((s) =>
          typeof s === "string"
            ? {
                id: s,
                fingerprint: s === DEFAULT_SESSION_ID ? DEFAULT_SESSION_ID : `unauth:${s}`,
              }
            : {
                id: s.id || DEFAULT_SESSION_ID,
                fingerprint:
                  s.fingerprint ||
                  (s.id === DEFAULT_SESSION_ID ? DEFAULT_SESSION_ID : `unauth:${s.id}`),
              },
        )
      : [
          {
            id: opts.sessionId || DEFAULT_SESSION_ID,
            fingerprint:
              opts.sessionFingerprint ||
              (!opts.sessionId || opts.sessionId === DEFAULT_SESSION_ID
                ? DEFAULT_SESSION_ID
                : `unauth:${opts.sessionId}`),
          },
        ];
  const appId = opts.appId || config?.id || basename(repoRoot);
  const declaredUsers = readDeclaredCanvasUsers(config);
  const features = Array.isArray(config?.features)
    ? config.features.map((f) => String(f).toLowerCase())
    : [];
  const hasLoginRoute =
    features.includes("authentication") ||
    screens.some((s) => /^\/(login|signin|sign-in|auth|get-started|sign-up)(\/|$)/i.test(s.route));
  const defaultLoginPath =
    screens.find((s) => /^\/(sign-in|login|signin|auth)(\/|$)/i.test(s.route))?.route ||
    (features.includes("authentication") ? "/sign-in" : "/login");
  const defaultSignupPath =
    screens.find((s) => /^\/(get-started|sign-up|signup)(\/|$)/i.test(s.route))?.route ||
    (features.includes("authentication") ? "/get-started" : "/sign-up");
  const designTokens = extractAppDesignTokens(repoRoot, appDir);

  const jobs = [];
  const plannedScreens = screens.map((screen) => {
    const baseHash = computeScreenBaseHash(repoRoot, appDir, screen);
    for (const session of sessionList) {
      for (const target of targets) {
        const spec = TARGET_SPECS[target];
        if (!spec) continue;
        if (spec.engine === "peach" && (screen.webOnly || screen.route !== "/")) continue;
        for (const theme of themes) {
          for (const orientation of spec.orientations) {
            if (target !== "web-desktop" && orientations && !orientations.includes(orientation)) {
              continue;
            }
            const variantKey = makeVariantKey(target, theme, orientation, session.id);
            const groupId = `${theme}:${orientation}`;
            const viewport = spec.viewport[orientation];
            const inputHash = computeVariantInputHash({
              appId,
              baseHash,
              target,
              device: spec.device,
              viewport,
              theme,
              orientation,
              sessionId: session.id,
              sessionFingerprint: session.fingerprint,
              sourceKey,
              stateId: "default",
            });
            jobs.push({
              screenId: screen.id,
              stateId: "default",
              route: screen.route,
              sourceFile: screen.sourceFile,
              target,
              engine: spec.engine,
              device: spec.device,
              theme,
              orientation,
              sessionId: session.id,
              sessionFingerprint: session.fingerprint,
              variantKey,
              groupId,
              viewport,
              inputHash,
            });
          }
        }
      }
    }
    return {
      id: screen.id,
      label: screen.label,
      route: screen.route,
      sourceFile: screen.sourceFile,
      webOnly: screen.webOnly,
      ...(screen.dynamicPattern ? { dynamicPattern: screen.dynamicPattern } : {}),
      ...(screen.discoveredFrom ? { discoveredFrom: screen.discoveredFrom } : {}),
      baseHash,
      states: screen.states,
    };
  });

  jobs.sort(
    (a, b) =>
      a.engine.localeCompare(b.engine) ||
      a.sessionId.localeCompare(b.sessionId) ||
      a.target.localeCompare(b.target) ||
      a.theme.localeCompare(b.theme) ||
      a.orientation.localeCompare(b.orientation) ||
      a.route.localeCompare(b.route),
  );

  return {
    appName: config?.name || basename(repoRoot),
    scheme: config?.scheme || null,
    appDir,
    config,
    designTokens,
    targets,
    declaredUsers,
    hasLoginRoute,
    defaultLoginPath,
    defaultSignupPath,
    screens: plannedScreens,
    dynamicPatterns,
    jobs,
  };
}
