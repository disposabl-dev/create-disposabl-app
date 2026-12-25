import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectMcpUiSources, collectMcpUiSourcesFromSpec, type ResolvedUiSource } from "./verify-mcp-apps";
import { findRepoRoot } from "./markdown-utils";
import { PLATFORM_SPEC_FILE, type PlatformSpec } from "./platform-contract";

const CUSTOM_ENTRY_GLOB = new Bun.Glob("*.web.{ts,tsx}");
const DATAURL_LOADERS = {
  ".jpg": "dataurl",
  ".jpeg": "dataurl",
  ".png": "dataurl",
  ".webp": "dataurl",
  ".gif": "dataurl",
  ".svg": "dataurl",
  ".woff2": "dataurl",
} as const;

const humanizeTitle = (name: string) =>
  name.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());

const sanitizeCssForMcpIframe = (css: string) =>
  css.replace(/\b(?:min-|max-)?height\s*:\s*[^;{}]*\b\d+(?:\.\d+)?[dsl]?vh\b[^;{}]*;?/gi, "");

const MCP_IFRAME_BASE_CSS = `:root{color-scheme:light dark;--background:var(--color-background-primary,light-dark(#faf9f6,#0c1220));--foreground:var(--color-text-primary,light-dark(#101a32,#faf9f6));--card:var(--color-background-primary,light-dark(#ffffff,#141c2e));--secondary:var(--color-background-secondary,light-dark(#eae9e6,#1f293d));--border:var(--color-border-primary,light-dark(#dedee1,#2a3447));--muted-foreground:var(--color-text-tertiary,light-dark(#535a68,#a9b3c7));--destructive:light-dark(#b42318,#f97066);--radius:var(--border-radius-md,0.75rem);--font-sans:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;background-color:var(--background);color:var(--foreground);font-family:var(--font-sans)}`;

async function compileGlobalsCss(appDir: string): Promise<string> {
  const globalsCssPath = join(appDir, "styles/globals.css");
  if (!existsSync(globalsCssPath)) return "";
  const source = readFileSync(globalsCssPath, "utf8");
  try {
    type PostcssPlugin = unknown;
    type PostcssFn = (plugins: PostcssPlugin[]) => {
      process(css: string, opts: { from: string }): Promise<{ css: string }>;
    };
    type TailwindPluginFn = (opts?: { base?: string }) => PostcssPlugin;
    const postcssMod = (await import(pathToFileURL(Bun.resolveSync("postcss", appDir)).href)) as {
      default?: PostcssFn;
    };
    const tailwindMod = (await import(
      pathToFileURL(Bun.resolveSync("@tailwindcss/postcss", appDir)).href
    )) as { default?: TailwindPluginFn };
    const postcss = postcssMod.default;
    const tailwindcss = tailwindMod.default;
    if (postcss && tailwindcss) {
      const processed = await postcss([tailwindcss({ base: appDir })]).process(source, {
        from: globalsCssPath,
      });
      return sanitizeCssForMcpIframe(processed.css);
    }
  } catch {
    // Fall back to raw CSS if PostCSS or Tailwind cannot be resolved from appDir.
  }
  return sanitizeCssForMcpIframe(source);
}

function createMcpAppPlugins(options: {
  appDir: string;
  kitDir: string;
  virtualEntryId?: string;
  virtualEntryCode?: string;
}): BunPlugin[] {
  const shimPath = join(options.kitDir, "client/one-mcp-shim.web.tsx");
  const plugins: BunPlugin[] = [
    {
      name: "mcp-apps-single-react",
      setup(build) {
        build.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
          path: Bun.resolveSync(path, options.appDir),
        }));
      },
    },
    {
      name: "mcp-apps-one-shim",
      setup(build) {
        build.onResolve({ filter: /^one(\/ui)?$/ }, () => ({ path: shimPath }));
        build.onResolve({ filter: /^one\/jsx(-dev)?-runtime$/ }, ({ path }) => ({
          path: Bun.resolveSync(path.replace(/^one\//, "react/"), options.appDir),
        }));
      },
    },
  ];
  if (options.virtualEntryId && options.virtualEntryCode) {
    const { virtualEntryId: id, virtualEntryCode: code } = options;
    plugins.unshift({
      name: "mcp-apps-virtual-entry",
      setup(build) {
        build.onResolve({ filter: new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }, () => ({
          path: id,
          namespace: "mcp-app-entry",
        }));
        build.onLoad({ filter: /.*/, namespace: "mcp-app-entry" }, () => ({
          contents: code,
          loader: "tsx",
          resolveDir: options.appDir,
        }));
      },
    });
  }
  return plugins;
}

export type BuiltMcpApp = {
  name: string;
  entryPath: string;
  outputPath: string;
  bytes: number;
};

async function discoverAutoSources(appDir: string, refresh: boolean): Promise<ResolvedUiSource[]> {
  const backendDir = join(findRepoRoot(appDir), "packages/backend");
  const specPath = join(backendDir, PLATFORM_SPEC_FILE);
  const convexDir = join(backendDir, "convex");
  const platformsScript = join(import.meta.dir, "platforms.ts");
  if (refresh && existsSync(convexDir) && existsSync(join(backendDir, "package.json")) && existsSync(platformsScript)) {
    const result = Bun.spawnSync([process.execPath, platformsScript], {
      cwd: backendDir,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `Failed to refresh ${PLATFORM_SPEC_FILE} before building MCP Apps (exit ${result.exitCode}).`,
      );
    }
  }
  if (existsSync(specPath)) {
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as PlatformSpec;
    const { sources, errors } = collectMcpUiSourcesFromSpec(backendDir, spec);
    if (errors.length > 0) throw new Error(errors.join("\n"));
    return sources;
  }
  const platformsPath = join(backendDir, "platforms.generated.ts");
  if (!existsSync(platformsPath)) return [];
  const imported = (await import(pathToFileURL(platformsPath).href)) as {
    default?: Record<string, Record<string, unknown>>;
  };
  const { sources, errors } = collectMcpUiSources(backendDir, imported.default ?? {});
  if (errors.length > 0) throw new Error(errors.join("\n"));
  return sources;
}

export async function buildMcpApps(options?: {
  appDir?: string;
  outDir?: string;
  refresh?: boolean;
}): Promise<BuiltMcpApp[]> {
  const appDir = resolve(options?.appDir ?? process.cwd());
  const kitDir = resolve(import.meta.dir, "..");
  const outDir = resolve(options?.outDir ?? join(appDir, "dist/static/_mcp-apps"));
  const hostModulePath = join(kitDir, "client/mcp-app-host.web.tsx");

  const targets = new Map<string, ResolvedUiSource>();
  for (const source of await discoverAutoSources(appDir, options?.refresh ?? true)) targets.set(source.slug, source);

  const customDir = join(appDir, "mcp-apps");
  if (existsSync(customDir)) {
    for (const file of [...CUSTOM_ENTRY_GLOB.scanSync({ cwd: customDir })].sort()) {
      const slug = basename(file).replace(/\.web\.tsx?$/, "");
      if (!targets.has(slug)) {
        targets.set(slug, {
          slug,
          target: `mcp-apps/${slug}`,
          filePath: join(customDir, file),
          mode: "custom-entry",
          defaultExportHint: slug,
          primaryTool: slug,
        });
      }
    }
  }

  rmSync(outDir, { recursive: true, force: true });
  if (targets.size === 0) return [];
  mkdirSync(outDir, { recursive: true });

  const sharedThemeCss = await compileGlobalsCss(appDir);
  const baseKitCss = MCP_IFRAME_BASE_CSS;

  return Promise.all(
    [...targets.values()].map(async (target) => {
      const title = target.title ?? humanizeTitle(target.slug);
      let entrypoint = target.filePath;
      let virtualEntryId: string | undefined;
      let virtualEntryCode: string | undefined;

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
        entrypoints: [entrypoint],
        target: "browser",
        format: "esm",
        minify: true,
        splitting: false,
        loader: DATAURL_LOADERS,
        plugins: createMcpAppPlugins({ appDir, kitDir, virtualEntryId, virtualEntryCode }),
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
      });

      if (!result.success) {
        const details = result.logs.map((log) => log.message).join("\n");
        throw new Error(`Failed to build MCP App "${target.slug}" (${target.filePath}):\n${details}`);
      }

      const cssChunks: string[] = [];
      if (target.mode === "auto-component") {
        if (baseKitCss) cssChunks.push(baseKitCss);
        if (sharedThemeCss) cssChunks.push(sharedThemeCss);
      }
      let jsCode = "";
      for (const output of result.outputs) {
        if (output.kind === "entry-point") jsCode = await output.text();
        else if (output.path.endsWith(".css")) cssChunks.push(sanitizeCssForMcpIframe(await output.text()));
      }
      if (!jsCode) throw new Error(`MCP App "${target.slug}" produced no JavaScript bundle.`);

      const inlineCss = cssChunks.join("\n").replaceAll("</style", "<\\/style");
      const inlineJs = jsCode.replaceAll("</script", "<\\/script");
      const html = [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<title>${Bun.escapeHTML(title)}</title>`,
        ...(inlineCss ? [`<style>${inlineCss}</style>`] : []),
        "</head>",
        "<body>",
        '<div id="root"></div>',
        `<script type="module">${inlineJs}</script>`,
        "</body>",
        "</html>",
        "",
      ].join("\n");

      const outputPath = join(outDir, `${target.slug}.html`);
      writeFileSync(outputPath, html, "utf8");
      return { name: target.slug, entryPath: target.filePath, outputPath, bytes: Buffer.byteLength(html, "utf8") };
    }),
  );
}

if (import.meta.main) {
  const refresh = !process.argv.slice(2).includes("--no-refresh");
  for (const item of await buildMcpApps({ refresh })) {
    console.log(`Built MCP App "${item.name}" → ${item.outputPath} (${(item.bytes / 1024).toFixed(1)} KiB)`);
  }
}
