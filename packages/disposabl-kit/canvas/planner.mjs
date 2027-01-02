import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  DEFAULT_SESSION_ID,
  makeVariantKey,
  normalizeRoutePath,
  routeToScreenId,
  sha256Buffer,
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
  macos: {
    id: "macos",
    label: "macOS",
    shortLabel: "macOS",
    engine: "macos",
    interactive: false,
    orientations: ["landscape"],
    viewports: {
      landscape: { width: 1280, height: 840, dpr: 2 },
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

export function isMacosHostSupported(platform = process.platform, arch = process.arch) {
  return platform === "darwin" && arch === "arm64";
}

export function readDesktopWindowSize(appDir) {
  const candidates = [
    join(appDir, "_desktop.ts"),
    join(appDir, "_desktop.tsx"),
    join(appDir, "_desktop.js"),
    join(appDir, "_desktop.mjs"),
    join(appDir, "src", "_desktop.ts"),
    join(appDir, "src", "_desktop.tsx"),
    join(appDir, "routes", "_desktop.ts"),
    join(appDir, "routes", "_desktop.tsx"),
    join(appDir, "routes", "_desktop.js"),
    join(appDir, "routes", "_desktop.mjs"),
    join(appDir, "app", "_desktop.ts"),
    join(appDir, "src", "app", "_desktop.ts"),
  ];
  const file = candidates.find((p) => existsSync(p));
  if (!file) return null;
  try {
    const src = stripJsComments(readFileSync(file, "utf8"));
    let scope = src;
    const mainKey = /\bmain\s*:\s*\{/m.exec(src);
    if (mainKey) {
      let depth = 1;
      let cur = mainKey.index + mainKey[0].length;
      let quote = null;
      while (cur < src.length && depth > 0) {
        const ch = src[cur];
        if (quote) {
          if (ch === "\\" && cur + 1 < src.length) cur++;
          else if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"' || ch === "`") {
          quote = ch;
        } else if (ch === "{") {
          depth++;
        } else if (ch === "}") {
          depth--;
        }
        cur++;
      }
      if (depth === 0) scope = src.slice(mainKey.index + mainKey[0].length, cur - 1);
    }
    const sizeMatch = /\bsize\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/.exec(scope);
    if (!sizeMatch) return null;
    const width = Number(sizeMatch[1]);
    const height = Number(sizeMatch[2]);
    if (
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width >= 320 &&
      width <= 3840 &&
      height >= 240 &&
      height <= 2400
    ) {
      return { width, height };
    }
  } catch {
    /* ignore unreadable desktop config */
  }
  return null;
}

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

export function resolveEnabledTargets(config, opts = {}) {
  const raw = Array.isArray(config?.platforms) ? config.platforms : ["web"];
  const set = new Set(raw.map((p) => String(p).toLowerCase()));
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const targets = ["web-desktop", "web-mobile"];
  if (set.has("macos") && isMacosHostSupported(platform, arch)) targets.push("macos");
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
  /^\/(?:changelog(?:-full)?|legal|openapi|docs|blog|sign-in|get-started|mcp-consent|connect|device)(?:[/?#]|$)/i;

function normalizeExcludePattern(raw) {
  if (typeof raw !== "string") return null;
  let pat = raw.trim();
  if (!pat) return null;
  if (!pat.startsWith("/")) pat = `/${pat}`;
  pat = pat.replace(/\/+/g, "/");
  if (pat.length > 1) pat = pat.replace(/\/+$/, "");
  return pat;
}

function globToRegExp(pattern) {
  if (pattern.endsWith("/**") && !pattern.slice(0, -3).includes("*") && !pattern.includes("?")) {
    const prefix = pattern.slice(0, -3).replace(/[.+^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${prefix}/.+$`);
  }
  if (pattern.endsWith("/*") && !pattern.slice(0, -2).includes("*") && !pattern.includes("?")) {
    const prefix = pattern.slice(0, -2).replace(/[.+^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${prefix}/.+$`);
  }
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i++;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

export function matchesCanvasExclude(route, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const routePath =
    String(route || "/")
      .split(/[?#]/)[0]
      .replace(/\/+/g, "/")
      .replace(/\/+$/, "") || "/";
  for (const raw of patterns) {
    const pat = normalizeExcludePattern(raw);
    if (!pat) continue;
    if (pat.includes("*") || pat.includes("?")) {
      if (globToRegExp(pat).test(routePath)) return true;
    } else if (pat === "/") {
      if (routePath === "/") return true;
    } else if (routePath === pat || routePath.startsWith(`${pat}/`)) {
      return true;
    }
  }
  return false;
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
    if (/\.(linux|windows)\.(tsx|ts|jsx|js)$/.test(entry.name)) continue;
    const isWebOnly = /\.web\.(tsx|ts|jsx|js)$/.test(entry.name);
    const isMobileOnly = /\.(ios|android)\.(tsx|ts|jsx|js)$/.test(entry.name);
    const isNativeShared = /\.native\.(tsx|ts|jsx|js)$/.test(entry.name);
    const isMacosOnly = /\.(macos|desktop)\.(tsx|ts|jsx|js)$/.test(entry.name);
    const stem = entry.name
      .replace(/\.(web|ios|android|native|macos|desktop)\.(tsx|ts|jsx|js)$/, "")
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
      web: !isMobileOnly && !isNativeShared && !isMacosOnly,
      native: !isWebOnly && !isMacosOnly,
      macos: !isWebOnly && !isMobileOnly,
    });
  }
  return out;
}

function stripJsComments(src) {
  let out = "";
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      if (i < src.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

function splitTopLevelCommas(src) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\" && i + 1 < src.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
    } else if (ch === "}" || ch === "]" || ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(src.slice(start));
  return parts;
}

function extractTopLevelStringProps(objInner) {
  const props = {};
  for (const part of splitTopLevelCommas(objInner)) {
    const m = part
      .trim()
      .match(
        /^(?:["']?([A-Za-z_$][\w$]*)["']?)\s*:\s*(['"])((?:\\.|(?!\2)[^\\])*)\2(?:\s+as\s+\w+)?$/,
      );
    if (m) props[m[1]] = m[3];
  }
  return props;
}

function parseRoutesTsConfig(routesTsTxt) {
  const clean = stripJsComments(routesTsTxt);
  const dirs = [];
  const routeFlags = new Map();
  const markRouteFlag = (p, { web = false, native = false, macos = false }) => {
    const cur = routeFlags.get(p) ?? { web: false, native: false, macos: false };
    if (web) cur.web = true;
    if (native) cur.native = true;
    if (macos) cur.macos = true;
    routeFlags.set(p, cur);
  };
  const normalizeCfgPath = (raw) => {
    const trimmed = String(raw || "")
      .trim()
      .replace(/^\/+|\/+$/g, "");
    return trimmed ? `/${trimmed}` : "/";
  };

  // Walk balanced `{ ... }` object literals so nested `options: { ... }` or `children: [...]`
  // never break extraction of depth-1 `kind`, `path`, `file`, `directory`, `prefix` properties.
  const stack = [];
  let quote = null;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quote) {
      if (ch === "\\" && i + 1 < clean.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      stack.push(i);
    } else if (ch === "}" && stack.length > 0) {
      const openIdx = stack.pop();
      const props = extractTopLevelStringProps(clean.slice(openIdx + 1, i));
      if (props.kind === "dir" && props.directory) {
        dirs.push({ directory: props.directory, prefix: props.prefix || "" });
      } else if (
        props.path !== undefined &&
        props.file &&
        props.kind !== "api" &&
        props.kind !== "layout" &&
        props.kind !== "notFound" &&
        props.kind !== "middleware" &&
        props.kind !== "document"
      ) {
        const p = normalizeCfgPath(props.path);
        if (!p.includes(":") && !p.includes("[") && !p.includes("*")) {
          if (/\.web\.[jt]sx?$/i.test(props.file)) {
            markRouteFlag(p, { web: true, native: false, macos: false });
          } else if (/\.(macos|desktop)\.[jt]sx?$/i.test(props.file)) {
            markRouteFlag(p, { web: false, native: false, macos: true });
          } else if (/\.(ios|android)\.[jt]sx?$/i.test(props.file)) {
            markRouteFlag(p, { web: false, native: true, macos: false });
          } else if (/\.native\.[jt]sx?$/i.test(props.file)) {
            markRouteFlag(p, { web: false, native: true, macos: true });
          } else if (/\.(linux|windows)\.[jt]sx?$/i.test(props.file)) {
            markRouteFlag(p, { web: false, native: false, macos: false });
          } else {
            markRouteFlag(p, { web: true, native: true, macos: true });
          }
        }
      }
    }
  }

  // Resolve simple `const <name>[: Type] = <expr>` bindings (including multi-line calls/ternaries)
  // so `webRoutes(accountPaths, './web/account.web.tsx')` classifies helper-built web path arrays
  // accurately without guessing about unrelated native routes.
  const constBindings = new Map();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/g)) {
    let idx = m.index + m[0].length;
    let depth = 0;
    let q = null;
    while (idx < clean.length) {
      const ch = clean[idx];
      if (q) {
        if (ch === "\\" && idx + 1 < clean.length) idx++;
        else if (ch === q) q = null;
      } else if (ch === "'" || ch === '"' || ch === "`") {
        q = ch;
      } else if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && ch === "=" && clean[idx + 1] !== "=" && clean[idx + 1] !== ">") {
        idx++;
        break;
      } else if (depth === 0 && ch === ";") {
        idx = -1;
        break;
      }
      idx++;
    }
    if (idx < 0 || idx >= clean.length) continue;
    let end = idx;
    depth = 0;
    q = null;
    for (; end < clean.length; end++) {
      const ch = clean[end];
      if (q) {
        if (ch === "\\" && end + 1 < clean.length) end++;
        else if (ch === q) q = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        q = ch;
      } else if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && ch === ";") {
        break;
      } else if (depth === 0 && ch === "\n") {
        const before = clean.slice(idx, end).trimEnd();
        const rest = clean.slice(end + 1).trimStart();
        const prevContinues = /(?:[?:.+&=|,]|\?\?|&&|\|\|)$/.test(before);
        const nextContinues = /^(?:[?:.+]|&&|\|\||\?\?)/.test(rest);
        if (before.length > 0 && !prevContinues && !nextContinues) break;
      }
    }
    constBindings.set(m[1], clean.slice(idx, end).trim());
  }
  const addWebPathsFromExpr = (expr, depth = 0) => {
    if (!expr || depth > 2) return;
    if (/\bemailFlowPaths\b/.test(expr)) {
      markRouteFlag("/validate-email", { web: true });
      markRouteFlag("/reset-password", { web: true });
      markRouteFlag("/confirm-email-change", { web: true });
    }
    if (/\b(?:signupPaths|getAccountPaths|getWebPaths)\b/.test(expr)) {
      markRouteFlag("/sign-up", { web: true });
      markRouteFlag("/signup", { web: true });
      markRouteFlag("/get-started", { web: true });
      markRouteFlag("/sign-in", { web: true });
      markRouteFlag("/connect", { web: true });
      markRouteFlag("/device", { web: true });
    }
    if (/\b(?:changelogPaths|getWebPaths)\b/.test(expr)) {
      markRouteFlag("/changelog", { web: true });
      markRouteFlag("/changelog-full", { web: true });
    }
    if (/\b(?:openApiPaths|getOpenApiPaths|getWebPaths)\b/.test(expr)) {
      markRouteFlag("/openapi", { web: true });
    }
    const bareLiteral = expr.trim().match(/^(['"])([a-zA-Z0-9/_-]+)\1$/);
    if (bareLiteral && !bareLiteral[2].includes(".")) {
      const p = normalizeCfgPath(bareLiteral[2]);
      if (!p.includes(":") && !p.includes("[") && !p.includes("*")) {
        markRouteFlag(p, { web: true });
      }
      return;
    }
    for (const lit of expr.matchAll(/["'](\/[a-zA-Z0-9/_-]+)["']/g)) {
      markRouteFlag(normalizeCfgPath(lit[1]), { web: true });
    }
    for (const ident of expr.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      const bound = constBindings.get(ident[1]);
      if (bound) addWebPathsFromExpr(bound, depth + 1);
    }
  };
  // Walk balanced call argument lists `fn(arg1, './...web.tsx')`
  for (const m of clean.matchAll(/\b[A-Za-z_$][\w$]*\s*\(/g)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let q = null;
    let end = start;
    for (; end < clean.length && depth > 0; end++) {
      const ch = clean[end];
      if (q) {
        if (ch === "\\" && end + 1 < clean.length) end++;
        else if (ch === q) q = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") q = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    if (depth !== 0) continue;
    const args = splitTopLevelCommas(clean.slice(start, end - 1)).map((s) => s.trim());
    if (args.length >= 2 && /^(['"])[^'"]+\.web\.[jt]sx?\1$/i.test(args[1])) {
      addWebPathsFromExpr(args[0]);
    }
  }

  return { dirs, routeFlags };
}

export function resolveConfiguredRouteDirs(worktreeRoot, appDir) {
  const routesTs = join(appDir, "routes.ts");
  if (!existsSync(routesTs)) return [];
  const cfg = parseRoutesTsConfig(readFileSync(routesTs, "utf8"));
  const resolvedRoot = resolve(worktreeRoot);
  const out = [];
  for (const dirEntry of cfg.dirs) {
    const resolvedDir = resolve(appDir, dirEntry.directory);
    const rel = relative(resolvedRoot, resolvedDir);
    if (rel.startsWith("..") || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) continue;
    const prefix = dirEntry.prefix ? `/${String(dirEntry.prefix).replace(/^\/+|\/+$/g, "")}` : "";
    out.push({ dir: resolvedDir, prefix });
  }
  return out;
}

export function discoverScreens(worktreeRoot, appDir, config = {}) {
  const byRoute = new Map();
  const add = (
    route,
    sourceFile,
    { web = true, native = true, macos = native, keepQuery = false, mergeFlags = true } = {},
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
        macos: Boolean(macos),
      });
    } else if (mergeFlags) {
      if (web) existing.web = true;
      if (native) existing.native = true;
      if (macos) existing.macos = true;
      if (!existing.sourceFile && sourceFile) {
        existing.sourceFile = relative(worktreeRoot, sourceFile).replaceAll("\\", "/");
      }
    }
  };

  const routesTs = join(appDir, "routes.ts");
  const routesTsTxt = existsSync(routesTs) ? readFileSync(routesTs, "utf8") : "";
  const cfg = routesTsTxt ? parseRoutesTsConfig(routesTsTxt) : { dirs: [], routeFlags: new Map() };
  const configuredDirs = routesTsTxt ? resolveConfiguredRouteDirs(worktreeRoot, appDir) : [];

  if (configuredDirs.length > 0) {
    for (const dirEntry of configuredDirs) {
      for (const hit of scanRouteDir(dirEntry.dir, dirEntry.prefix)) {
        add(hit.route, hit.sourceFile, { web: hit.web, native: hit.native, macos: hit.macos });
      }
    }
  } else {
    for (const dir of [join(appDir, "routes"), join(appDir, "app"), join(appDir, "src", "app")]) {
      for (const hit of scanRouteDir(dir)) {
        add(hit.route, hit.sourceFile, { web: hit.web, native: hit.native, macos: hit.macos });
      }
    }
  }

  for (const [p, flags] of cfg.routeFlags.entries()) {
    if (flags.native || flags.macos) {
      add(p, routesTs, {
        web: flags.web,
        native: flags.native,
        macos: flags.macos,
        mergeFlags: true,
      });
    } else if (flags.web && byRoute.has(p)) {
      add(p, routesTs, { web: true, native: false, macos: false, mergeFlags: true });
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
        const cfgFlag = cfg.routeFlags.get(p);
        if (cfgFlag && !cfgFlag.web && !cfgFlag.native && !cfgFlag.macos) continue;
        const isNative = cfgFlag ? cfgFlag.native : !WEB_ONLY_ROUTE_RE.test(p);
        const isMacos = cfgFlag ? cfgFlag.macos : !WEB_ONLY_ROUTE_RE.test(p);
        const isWeb = cfgFlag ? cfgFlag.web : true;
        add(p, routesDts, { web: isWeb, native: isNative, macos: isMacos, mergeFlags: false });
      }
    }
  }

  // Fallback for repos without generated routes.d.ts: scan routes.ts literal paths & kit route helpers
  if (routesTsTxt) {
    const txt = routesTsTxt;
    for (const m of txt.matchAll(/["'](\/[a-zA-Z0-9/_-]+)["']/g)) {
      const p = m[1];
      if (!p.startsWith("/api/") && !p.startsWith("/_")) {
        const cfgFlag = cfg.routeFlags.get(p);
        if (cfgFlag && !cfgFlag.web && !cfgFlag.native && !cfgFlag.macos) continue;
        const isNative = cfgFlag ? cfgFlag.native : !WEB_ONLY_ROUTE_RE.test(p);
        const isMacos = cfgFlag ? cfgFlag.macos : !WEB_ONLY_ROUTE_RE.test(p);
        const isWeb = cfgFlag ? cfgFlag.web : true;
        add(p, routesTs, { web: isWeb, native: isNative, macos: isMacos, mergeFlags: false });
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
  const explicitCanvasRoutes = new Set();
  if (Array.isArray(config?.canvas?.routes)) {
    for (const r of config.canvas.routes) {
      if (typeof r === "string" && r.startsWith("/")) {
        try {
          explicitCanvasRoutes.add(normalizeRoutePath(r));
        } catch {
          /* ignore invalid route */
        }
        add(r, null, { web: true, native: !WEB_ONLY_ROUTE_RE.test(r), keepQuery: true });
      }
    }
  }

  // Filter out routes matching `canvas.exclude` patterns in disposabl.json (unless explicitly pinned in `canvas.routes`)
  const excludePatterns = Array.isArray(config?.canvas?.exclude) ? config.canvas.exclude : [];
  if (excludePatterns.length > 0) {
    for (const route of [...byRoute.keys()]) {
      if (!explicitCanvasRoutes.has(route) && matchesCanvasExclude(route, excludePatterns)) {
        byRoute.delete(route);
      }
    }
  }

  if (byRoute.size === 0) add("/", null, { web: true, native: true, macos: true });
  const sorted = [...byRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route),
  );
  if (!sorted.some((s) => s.native) && sorted[0]) sorted[0].native = true;
  if (!sorted.some((s) => s.macos) && sorted[0]) sorted[0].macos = true;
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

const FILE_HASH_CACHE = new Map();
const MAX_FILE_HASH_CACHE = 16_384;

export function clearFingerprintCache() {
  FILE_HASH_CACHE.clear();
}

function hashFileContentMemoized(absPath, st) {
  const mtime = Math.trunc(st.mtimeMs);
  const cached = FILE_HASH_CACHE.get(absPath);
  if (cached && cached.size === st.size && cached.mtimeMs === mtime) {
    return cached.hash;
  }
  const hash = sha256Buffer(readFileSync(absPath)).slice(0, 16);
  if (FILE_HASH_CACHE.size >= MAX_FILE_HASH_CACHE) FILE_HASH_CACHE.clear();
  FILE_HASH_CACHE.set(absPath, { size: st.size, mtimeMs: mtime, hash });
  return hash;
}

export function classifySurfaceForPath(relPath) {
  const norm = String(relPath || "")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .toLowerCase();
  const base = basename(norm);
  if (/\.(?:linux|windows)\.[cm]?[jt]sx?$/.test(base)) {
    return { web: false, mobile: false, macos: false };
  }
  if (/\.web\.[cm]?[jt]sx?$/.test(base) || /(?:^|\/)web\//.test(norm)) {
    return { web: true, mobile: false, macos: false };
  }
  if (
    /\.(?:macos|desktop)\.[cm]?[jt]sx?$/.test(base) ||
    /^_(?:desktop|commands)\.[cm]?[jt]sx?$/.test(base) ||
    /(?:^|\/)macos\//.test(norm)
  ) {
    return { web: false, mobile: false, macos: true };
  }
  if (/\.(?:ios|android)\.[cm]?[jt]sx?$/.test(base)) {
    return { web: false, mobile: true, macos: false };
  }
  if (/\.native\.[cm]?[jt]sx?$/.test(base)) {
    return { web: false, mobile: true, macos: true };
  }
  return { web: true, mobile: true, macos: true };
}

function collectFileHashes(dirs, worktreeRoot, filterFn = null) {
  const seen = new Map();
  const root = worktreeRoot ? resolve(worktreeRoot) : null;
  const recordFile = (full, st) => {
    const rel = root
      ? relative(root, full).replaceAll("\\", "/")
      : resolve(full).replaceAll("\\", "/");
    if (seen.has(rel)) return;
    if (filterFn && !filterFn(rel)) return;
    seen.set(rel, hashFileContentMemoized(full, st));
  };
  const walk = (dir, depth = 0) => {
    if (depth > 6 || !existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (
        ent.name.startsWith(".") ||
        ent.name === "node_modules" ||
        ent.name === "_generated" ||
        ent.name === "dist" ||
        ent.name === "routes.d.ts" ||
        ent.name.endsWith(".d.swift.ts") ||
        ent.name.endsWith(".d.kt.ts")
      ) {
        continue;
      }
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else {
        try {
          recordFile(full, statSync(full));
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
      else recordFile(d, st);
    } catch {
      /* ignore */
    }
  }
  return seen;
}

export function fingerprintTree(dirs, worktreeRoot = null, filterFn = null) {
  const seen = collectFileHashes(dirs, worktreeRoot, filterFn);
  const entries = [...seen.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rel, hash]) => `${rel}:${hash}`);
  return sha256String(entries.join("\n")).slice(0, 16);
}

function fingerprintTreeBySurface(dirs, worktreeRoot) {
  const seen = collectFileHashes(dirs, worktreeRoot);
  const allEntries = [];
  const webEntries = [];
  const mobileEntries = [];
  const macosEntries = [];
  for (const [rel, hash] of [...seen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const entry = `${rel}:${hash}`;
    const surfaces = classifySurfaceForPath(rel);
    if (surfaces.web || surfaces.mobile || surfaces.macos) allEntries.push(entry);
    if (surfaces.web) webEntries.push(entry);
    if (surfaces.mobile) mobileEntries.push(entry);
    if (surfaces.macos) macosEntries.push(entry);
  }
  return {
    appFingerprint: sha256String(allEntries.join("\n")).slice(0, 16),
    webFingerprint: sha256String(webEntries.join("\n")).slice(0, 16),
    mobileFingerprint: sha256String(mobileEntries.join("\n")).slice(0, 16),
    macosFingerprint: sha256String(macosEntries.join("\n")).slice(0, 16),
  };
}

export function buildSyncPlan(worktreeRoot, opts = {}) {
  const appDir = findAppDir(worktreeRoot, opts.invocationDir ?? null);
  const { config } = readDisposablConfig(worktreeRoot, appDir);
  const appName =
    (typeof config?.name === "string" && config.name.trim()) || basename(worktreeRoot) || "App";
  const scheme =
    typeof config?.scheme === "string" && config.scheme.trim()
      ? config.scheme.trim().toLowerCase()
      : null;
  const desktopWindowSize = readDesktopWindowSize(appDir);
  const enabledTargets = resolveEnabledTargets(config, {
    platform: opts.platform,
    arch: opts.arch,
  });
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
          macos: baseScreen ? baseScreen.macos : !WEB_ONLY_ROUTE_RE.test(clean),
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
          macos: true,
        },
      );
    }
    screens = requested;
  }

  const extraDirs = resolveConfiguredRouteDirs(worktreeRoot, appDir).map((d) => d.dir);
  const { appFingerprint, webFingerprint, mobileFingerprint, macosFingerprint } =
    fingerprintTreeBySurface(
      [
        join(appDir, "routes"),
        ...extraDirs,
        join(appDir, "routes.ts"),
        join(appDir, "_desktop.ts"),
        join(appDir, "_desktop.tsx"),
        join(appDir, "_desktop.js"),
        join(appDir, "_desktop.mjs"),
        join(appDir, "_commands.ts"),
        join(appDir, "_commands.tsx"),
        join(appDir, "layout.tsx"),
        join(appDir, "one.config.ts"),
        join(appDir, "package.json"),
        join(appDir, "app"),
        join(appDir, "src"),
        join(appDir, "components"),
        join(appDir, "web"),
        join(appDir, "macos"),
        join(appDir, "lib"),
        join(appDir, "styles"),
        join(appDir, "disposabl.json"),
        join(worktreeRoot, "disposabl.json"),
        join(worktreeRoot, "packages", "backend", "convex"),
      ],
      worktreeRoot,
    );

  const sessionSpecs = (() => {
    if (Array.isArray(opts.sessions) && opts.sessions.length > 0) {
      const seen = new Set();
      const out = [];
      for (const raw of opts.sessions) {
        const id =
          typeof raw === "string"
            ? raw
            : raw && typeof raw === "object"
              ? raw.id || raw.sessionId || DEFAULT_SESSION_ID
              : null;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const fp =
          (raw && typeof raw === "object" ? raw.fingerprint || raw.sessionFingerprint : null) ||
          (opts.sessionFingerprints && typeof opts.sessionFingerprints === "object"
            ? opts.sessionFingerprints[id]
            : null) ||
          (id === opts.sessionId && opts.sessionFingerprint ? opts.sessionFingerprint : null) ||
          id;
        out.push({ id, fingerprint: fp });
      }
      if (out.length > 0) return out;
    }
    const sid = opts.sessionId || DEFAULT_SESSION_ID;
    return [{ id: sid, fingerprint: opts.sessionFingerprint || DEFAULT_SESSION_ID }];
  })();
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
      : spec.engine === "macos"
        ? screens.filter((s) => s.macos !== false)
        : spec.engine === "peach"
          ? screens.filter((s) => s.native !== false)
          : screens.filter((s) => s.web !== false);
    const screenList = filteredScreens.length > 0 ? filteredScreens : screens.slice(0, 1);
    const surfaceFingerprint =
      spec.engine === "macos"
        ? macosFingerprint
        : spec.engine === "peach"
          ? mobileFingerprint
          : webFingerprint;
    for (const sess of sessionSpecs) {
      for (const screen of screenList) {
        for (const theme of themes) {
          for (const orientation of orientations) {
            const baseViewport = spec.viewports[orientation] || Object.values(spec.viewports)[0];
            const viewport =
              spec.engine === "macos" && desktopWindowSize
                ? {
                    ...baseViewport,
                    width: desktopWindowSize.width,
                    height: desktopWindowSize.height,
                  }
                : baseViewport;
            const variantKey = makeVariantKey(target, theme, orientation, sess.id);
            const inputHash = sha256String(
              [
                screen.route,
                surfaceFingerprint,
                variantKey,
                sess.fingerprint,
                sourceKey,
                ...(spec.engine === "peach" ? ["peach-frameless-v2"] : []),
              ].join("|"),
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
              sessionId: sess.id,
              sessionFingerprint: sess.fingerprint,
              variantKey,
              inputHash,
            });
          }
        }
      }
    }
  }

  return {
    appDir,
    appName,
    scheme,
    desktopWindowSize,
    appFingerprint,
    webFingerprint,
    mobileFingerprint,
    macosFingerprint,
    targets: enabledTargets,
    screens,
    themeCss: extractAppThemeCss(worktreeRoot, appDir),
    jobs,
  };
}
