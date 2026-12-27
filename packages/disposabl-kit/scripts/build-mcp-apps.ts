import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findRepoRoot } from "./_util";
import { PLATFORM_SPEC_FILE, type PlatformSpec } from "./platform-contract";
import { collectMcpUiSources, collectMcpUiSourcesFromSpec, type ResolvedUiSource } from "./verify-mcp-apps";

const CUSTOM_ENTRY_GLOB = new Bun.Glob("*.web.{ts,tsx}");
const DATAURL_LOADERS = { ".jpg": "dataurl", ".jpeg": "dataurl", ".png": "dataurl", ".webp": "dataurl", ".gif": "dataurl", ".svg": "dataurl", ".woff2": "dataurl" } as const;
const humanizeTitle = (name: string) => name.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
const MCP_IFRAME_BASE_CSS = `:root{color-scheme:light dark;--background:var(--color-background-primary,light-dark(#faf9f6,#0c1220));--foreground:var(--color-text-primary,light-dark(#101a32,#faf9f6));--card:var(--color-background-primary,light-dark(#ffffff,#141c2e));--secondary:var(--color-background-secondary,light-dark(#eae9e6,#1f293d));--border:var(--color-border-primary,light-dark(#dedee1,#2a3447));--muted-foreground:var(--color-text-tertiary,light-dark(#535a68,#a9b3c7));--destructive:light-dark(#b42318,#f97066);--radius:var(--border-radius-md,0.75rem);--font-sans:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;height:auto!important;min-height:0!important;background-color:var(--background);color:var(--foreground);font-family:var(--font-sans)}`;

async function compileGlobalsCss(appDir: string): Promise<string> {
  const globalsCssPath = join(appDir, "styles/globals.css");
  if (!existsSync(globalsCssPath)) return "";
  const source = readFileSync(globalsCssPath, "utf8");
  try {
    const postcss = ((await import(pathToFileURL(Bun.resolveSync("postcss", appDir)).href)) as { default?: (p: unknown[]) => { process(css: string, o: { from: string }): Promise<{ css: string }> } }).default;
    const tailwindcss = ((await import(pathToFileURL(Bun.resolveSync("@tailwindcss/postcss", appDir)).href)) as { default?: (o?: { base?: string }) => unknown }).default;
    if (postcss && tailwindcss) return (await postcss([tailwindcss({ base: appDir })]).process(source, { from: globalsCssPath })).css;
  } catch { /* fall back to raw CSS */ }
  return source;
}

function createMcpAppPlugins(opts: { appDir: string; kitDir: string; virtualEntryId?: string; virtualEntryCode?: string }): BunPlugin[] {
  const shimPath = join(opts.kitDir, "client/one-mcp-shim.web.tsx");
  const plugins: BunPlugin[] = [
    { name: "mcp-apps-single-react", setup(b) { b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({ path: Bun.resolveSync(path, opts.appDir) })); } },
    {
      name: "mcp-apps-one-shim",
      setup(b) {
        b.onResolve({ filter: /^one(\/ui)?$/ }, () => ({ path: shimPath }));
        b.onResolve({ filter: /^one\/jsx(-dev)?-runtime$/ }, ({ path }) => ({ path: Bun.resolveSync(path.replace(/^one\//, "react/"), opts.appDir) }));
      },
    },
  ];
  if (opts.virtualEntryId && opts.virtualEntryCode) {
    const { virtualEntryId: id, virtualEntryCode: code } = opts;
    plugins.unshift({
      name: "mcp-apps-virtual-entry",
      setup(b) {
        b.onResolve({ filter: new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }, () => ({ path: id, namespace: "mcp-app-entry" }));
        b.onLoad({ filter: /.*/, namespace: "mcp-app-entry" }, () => ({ contents: code, loader: "tsx", resolveDir: opts.appDir }));
      },
    });
  }
  return plugins;
}

export type BuiltMcpApp = { name: string; entryPath: string; outputPath: string; bytes: number };

async function discoverAutoSources(appDir: string, refresh: boolean): Promise<ResolvedUiSource[]> {
  const backendDir = join(findRepoRoot(appDir), "packages/backend");
  const specPath = join(backendDir, PLATFORM_SPEC_FILE), platformsScript = join(import.meta.dir, "platforms.ts");
  if (refresh && existsSync(join(backendDir, "convex")) && existsSync(join(backendDir, "package.json")) && existsSync(platformsScript)) {
    const res = Bun.spawnSync([process.execPath, platformsScript], { cwd: backendDir, stdout: "inherit", stderr: "inherit" });
    if (res.exitCode !== 0) throw new Error(`Failed to refresh ${PLATFORM_SPEC_FILE} before building MCP Apps (exit ${res.exitCode}).`);
  }
  if (existsSync(specPath)) {
    const { sources, errors } = collectMcpUiSourcesFromSpec(backendDir, JSON.parse(readFileSync(specPath, "utf8")) as PlatformSpec);
    if (errors.length) throw new Error(errors.join("\n"));
    return sources;
  }
  const platformsPath = join(backendDir, "platforms.generated.ts");
  if (!existsSync(platformsPath)) return [];
  const imported = (await import(pathToFileURL(platformsPath).href)) as { default?: Record<string, Record<string, unknown>> };
  const { sources, errors } = collectMcpUiSources(backendDir, imported.default ?? {});
  if (errors.length) throw new Error(errors.join("\n"));
  return sources;
}

export async function buildMcpApps(options?: { appDir?: string; outDir?: string; refresh?: boolean }): Promise<BuiltMcpApp[]> {
  const appDir = resolve(options?.appDir ?? process.cwd()), kitDir = resolve(import.meta.dir, "..");
  const outDir = resolve(options?.outDir ?? join(appDir, "dist/static/_mcp-apps")), hostModulePath = join(kitDir, "client/mcp-app-host.web.tsx");
  const targets = new Map<string, ResolvedUiSource>();
  for (const s of await discoverAutoSources(appDir, options?.refresh ?? true)) targets.set(s.slug, s);

  const customDir = join(appDir, "mcp-apps");
  if (existsSync(customDir)) {
    for (const file of [...CUSTOM_ENTRY_GLOB.scanSync({ cwd: customDir })].sort()) {
      const slug = basename(file).replace(/\.web\.tsx?$/, "");
      if (!targets.has(slug)) targets.set(slug, { slug, target: `mcp-apps/${slug}`, filePath: join(customDir, file), mode: "custom-entry", defaultExportHint: slug, primaryTool: slug });
    }
  }

  rmSync(outDir, { recursive: true, force: true });
  if (!targets.size) return [];
  mkdirSync(outDir, { recursive: true });
  const sharedCss = await compileGlobalsCss(appDir);

  return Promise.all([...targets.values()].map(async (target) => {
    const title = target.title ?? humanizeTitle(target.slug);
    let entrypoint = target.filePath, virtualEntryId: string | undefined, virtualEntryCode: string | undefined;
    if (target.mode === "auto-component") {
      virtualEntryId = `__mcp_app_entry_${target.slug.replace(/[^a-z0-9]/gi, "_")}.tsx`;
      entrypoint = virtualEntryId;
      const exportName = target.exportName ?? target.defaultExportHint;
      virtualEntryCode = [
        `import { mountAutoMcpApp } from ${JSON.stringify(hostModulePath)};`,
        `import * as TargetMod from ${JSON.stringify(target.filePath)};`,
        `const Component = TargetMod[${JSON.stringify(exportName)}] ?? TargetMod.default ?? Object.values(TargetMod).find((v) => typeof v === "function");`,
        `if (!Component) throw new Error(${JSON.stringify(`No React component export found in ${target.filePath}`)});`,
        `mountAutoMcpApp({ Component, appName: ${JSON.stringify(title)}, primaryTool: ${JSON.stringify(target.primaryTool)} });`,
      ].join("\n");
    }

    const result = await Bun.build({
      entrypoints: [entrypoint], target: "browser", format: "esm", minify: true, splitting: false, loader: DATAURL_LOADERS,
      plugins: createMcpAppPlugins({ appDir, kitDir, virtualEntryId, virtualEntryCode }),
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
    if (!result.success) throw new Error(`Failed to build MCP App "${target.slug}" (${target.filePath}):\n${result.logs.map((l) => l.message).join("\n")}`);

    const cssChunks: string[] = target.mode === "auto-component" ? [MCP_IFRAME_BASE_CSS, ...(sharedCss ? [sharedCss] : [])] : [];
    let jsCode = "";
    for (const out of result.outputs) {
      if (out.kind === "entry-point") jsCode = await out.text();
      else if (out.path.endsWith(".css")) cssChunks.push(await out.text());
    }
    if (!jsCode) throw new Error(`MCP App "${target.slug}" produced no JavaScript bundle.`);

    const inlineCss = cssChunks.join("\n").replaceAll("</style", "<\\/style");
    const html = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${Bun.escapeHTML(title)}</title>\n${inlineCss ? `<style>${inlineCss}</style>\n` : ""}</head>\n<body>\n<div id="root"></div>\n<script type="module">${jsCode.replaceAll("</script", "<\\/script")}</script>\n</body>\n</html>\n`;
    const outputPath = join(outDir, `${target.slug}.html`);
    writeFileSync(outputPath, html, "utf8");
    return { name: target.slug, entryPath: target.filePath, outputPath, bytes: Buffer.byteLength(html, "utf8") };
  }));
}

if (import.meta.main) {
  for (const item of await buildMcpApps({ refresh: !process.argv.slice(2).includes("--no-refresh") })) {
    console.log(`Built MCP App "${item.name}" → ${item.outputPath} (${(item.bytes / 1024).toFixed(1)} KiB)`);
  }
}
