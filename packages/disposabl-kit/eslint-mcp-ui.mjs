import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";

const TARGET_PATH_RE = /^[a-z0-9][a-z0-9/_-]*$/i;
const FORBIDDEN_MCP_IMPORTS = new Set(["convex/react", "@convex-dev/auth/react"]);
const COMPONENT_SUFFIXES = [".web.tsx", ".tsx", ".web.ts", ".ts", "/index.web.tsx", "/index.tsx"];
const LOCAL_IMPORT_SUFFIXES = [
  "", ".web.tsx", ".tsx", ".web.ts", ".ts", ".web.jsx", ".jsx", ".web.js", ".js",
  "/index.web.tsx", "/index.tsx", "/index.web.ts", "/index.ts",
];
const TRANSPILERS = new Map();

function scanModule(filePath, source) {
  const ext = extname(filePath).toLowerCase();
  const loader = ext === ".tsx" ? "tsx" : ext === ".jsx" ? "jsx" : ext === ".ts" || ext === ".mts" || ext === ".cts" ? "ts" : "js";
  let transpiler = TRANSPILERS.get(loader);
  if (!transpiler) {
    transpiler = new Bun.Transpiler({ loader });
    TRANSPILERS.set(loader, transpiler);
  }
  const { exports, imports } = transpiler.scan(source);
  return {
    exports: new Set(exports),
    imports: imports.filter((i) => i.kind !== "internal").map((i) => i.path),
  };
}

const toKebab = (s) =>
  s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/_+/g, "-").toLowerCase();

export function normalizeUiTarget(raw) {
  const trimmed = String(raw).trim().replace(/^\.\//, "").replace(/^\/+|\/+$/g, "").replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");
  if (!trimmed || trimmed.includes("..") || !TARGET_PATH_RE.test(trimmed)) return null;
  const deduped = [];
  for (const part of trimmed.replace(/^components\//i, "").split("/").filter(Boolean).map(toKebab)) {
    const prev = deduped[deduped.length - 1];
    if (prev && (part === prev || part.startsWith(`${prev}-`))) deduped[deduped.length - 1] = part;
    else deduped.push(part);
  }
  return { slug: deduped.join("-").replace(/-+/g, "-"), target: trimmed };
}

export function resolveMcpUiFile(appDir, target, slug) {
  for (const ext of ["tsx", "ts"]) {
    const custom = join(appDir, "mcp-apps", `${slug}.web.${ext}`);
    if (existsSync(custom)) return { filePath: custom, mode: "custom-entry" };
  }
  const bases = target.startsWith("components/") ? [target] : [target, `components/${target}`];
  for (const base of bases) {
    for (const suffix of COMPONENT_SUFFIXES) {
      const candidate = join(appDir, `${base}${suffix}`);
      if (existsSync(candidate)) return { filePath: candidate, mode: "auto-component" };
    }
  }
  return null;
}

function resolveLocalImport(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  for (const suffix of LOCAL_IMPORT_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate) && /\.(?:tsx?|jsx?|mjs|cjs)$/.test(candidate)) return candidate;
  }
  return null;
}

function findForbiddenImportChain(entryFile, maxFiles = 200) {
  const visited = new Set([entryFile]);
  const queue = [{ file: entryFile, chain: [basename(entryFile)] }];
  while (queue.length > 0 && visited.size <= maxFiles) {
    const { file, chain } = queue.shift();
    let scanned;
    try {
      scanned = scanModule(file, readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    for (const spec of scanned.imports) {
      if (FORBIDDEN_MCP_IMPORTS.has(spec)) return [...chain, spec];
      if (!spec.startsWith(".")) continue;
      const next = resolveLocalImport(file, spec);
      if (!next || visited.has(next)) continue;
      visited.add(next);
      queue.push({ file: next, chain: [...chain, basename(next)] });
    }
  }
  return null;
}

function suggestNearbyComponents(appDir, target) {
  const dir = resolve(appDir, dirname(target.startsWith("components/") ? target : `components/${target}`));
  if (!existsSync(dir)) return [];
  try {
    const relDir = relative(appDir, dir).replaceAll("\\", "/");
    return readdirSync(dir)
      .filter((f) => /\.(?:web\.)?tsx$/.test(f))
      .map((f) => `${relDir ? `${relDir}/` : ""}${f.replace(/(?:\.web)?\.tsx$/, "")}`)
      .sort()
      .slice(0, 5);
  } catch {
    return [];
  }
}

export function validateMcpUiTarget({ appDir, rawTarget, exportName }) {
  if (!existsSync(appDir)) return [];
  const normalized = normalizeUiTarget(rawTarget);
  if (!normalized) {
    return [`Invalid MCP App ui target "${rawTarget}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`];
  }
  const resolved = resolveMcpUiFile(appDir, normalized.target, normalized.slug);
  if (!resolved) {
    const suggestions = suggestNearbyComponents(appDir, normalized.target);
    const hint = suggestions.length ? ` Available in that folder: ${suggestions.join(", ")}.` : "";
    return [`MCP App ui target "${rawTarget}" was not found under apps/app/${normalized.target}.tsx (or apps/app/components/${normalized.target}.tsx).${hint}`];
  }

  const relFile = relative(appDir, resolved.filePath).replaceAll("\\", "/");
  let source;
  try {
    source = readFileSync(resolved.filePath, "utf8");
  } catch (err) {
    return [`Unable to read MCP App component "apps/app/${relFile}": ${err.message}`];
  }

  const errors = [];
  if (resolved.mode === "auto-component") {
    const stem = basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, "");
    const { exports } = scanModule(resolved.filePath, source);
    if (exportName) {
      if (!exports.has(exportName)) {
        errors.push(`MCP App component "apps/app/${relFile}" does not export "${exportName}" (found exports: ${[...exports].join(", ") || "none"}).`);
      }
    } else if (!exports.has("default") && !exports.has(stem) && ![...exports].some((n) => /^[A-Z]/.test(n))) {
      errors.push(`MCP App target "apps/app/${relFile}" has no React component export (expected default export, "${stem}", or a PascalCase component export).`);
    }
  }

  const forbiddenChain = findForbiddenImportChain(resolved.filePath);
  if (forbiddenChain) {
    errors.push(
      `MCP App component "apps/app/${relFile}" depends on "${forbiddenChain[forbiddenChain.length - 1]}" (${forbiddenChain.join(" → ")}), which cannot run inside a sandboxed MCP iframe without ConvexProvider. Use a shared *View component reading useMcpApp() from "@disposabl/kit/client/mcp".`,
    );
  }
  return errors;
}

const getProp = (obj, key) =>
  obj?.type === "ObjectExpression"
    ? obj.properties.find(
        (p) => p.type === "Property" && !p.computed && ((p.key.type === "Identifier" && p.key.name === key) || (p.key.type === "Literal" && p.key.value === key)),
      ) ?? null
    : null;

const readString = (node) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? (node.quasis[0]?.value?.cooked ?? null)
      : null;

function isMcpEnabledNode(prop) {
  if (!prop) return false;
  if (prop.value.type === "Literal") return prop.value.value === true;
  if (prop.value.type === "ObjectExpression") {
    const mcp = getProp(prop.value, "mcp");
    return mcp ? (mcp.value.type === "Literal" ? mcp.value.value === true : true) : false;
  }
  return true;
}

function findAppDir(filename) {
  let dir = dirname(resolve(filename));
  for (let i = 0; i < 10; i++) {
    const candidate = join(dir, "apps/app");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const BUILDER_NAMES = new Set(["internalQuery", "internalMutation", "internalAction"]);
const isExposedBuilderCall = (callee) =>
  (callee.type === "Identifier" && BUILDER_NAMES.has(callee.name)) ||
  (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && BUILDER_NAMES.has(callee.property.name));

export const disposablMcpUiPlugin = {
  meta: { name: "disposabl", version: "1.0.0" },
  rules: {
    "valid-mcp-ui": {
      meta: {
        type: "problem",
        docs: { description: "Validate that Convex MCP `ui` metadata points to an existing, valid, MCP-compatible React component under apps/app/." },
        schema: [],
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.();
        const appDir = filename && filename !== "<input>" ? findAppDir(filename) : null;
        return {
          CallExpression(node) {
            if (!isExposedBuilderCall(node.callee)) return;
            const arg = node.arguments[0];
            const uiProp = getProp(arg, "ui");
            if (!uiProp) return;
            if (!isMcpEnabledNode(getProp(arg, "platforms"))) {
              context.report({ node: uiProp, message: 'Cannot set `ui` without enabling MCP (`platforms: true` or `platforms: { mcp: true }`).' });
              return;
            }
            let rawTarget = readString(uiProp.value);
            let reportNode = uiProp.value;
            let exportName;
            if (rawTarget === null) {
              if (uiProp.value.type !== "ObjectExpression") {
                context.report({ node: uiProp.value, message: 'MCP `ui` must be a static component path string (e.g. `ui: "components/apps/AppsListView"`) or an object with `{ component: "..." }`.' });
                return;
              }
              const compProp = getProp(uiProp.value, "component") ?? getProp(uiProp.value, "resource");
              if (!compProp) {
                context.report({ node: uiProp.value, message: 'MCP `ui` object must specify a `component` path (e.g. `ui: { component: "components/apps/AppsListView" }`).' });
                return;
              }
              rawTarget = readString(compProp.value);
              if (rawTarget === null) {
                context.report({ node: compProp.value, message: "MCP `ui.component` must be a static string literal so it can be validated and bundled at build time." });
                return;
              }
              reportNode = compProp.value;
              const exportProp = getProp(uiProp.value, "export");
              if (exportProp) {
                const expStr = readString(exportProp.value);
                if (!expStr?.trim()) {
                  context.report({ node: exportProp.value, message: "MCP `ui.export` must be a non-empty static string literal." });
                  return;
                }
                exportName = expStr.trim();
              }
            }
            if (!appDir) return;
            for (const message of validateMcpUiTarget({ appDir, rawTarget, exportName })) {
              context.report({ node: reportNode, message });
            }
          },
        };
      },
    },
  },
};
