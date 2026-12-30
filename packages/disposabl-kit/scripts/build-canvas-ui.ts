import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const kitDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultRepoRoot = resolve(kitDir, "..", "..");

function resolveRoots(explicitAppDir?: string) {
  const candidates = [
    ...(explicitAppDir ? [resolve(explicitAppDir), resolve(explicitAppDir, "..", "..")] : []),
    ...(existsSync(join(defaultRepoRoot, "apps", "app", "package.json"))
      ? [join(defaultRepoRoot, "apps", "app")]
      : []),
    defaultRepoRoot,
    kitDir,
  ];
  const withNodeModules = candidates.filter((d) => existsSync(join(d, "node_modules")));
  const fallback = candidates.filter((d) => existsSync(d));
  return [...new Set([...withNodeModules, ...fallback])];
}

async function compileCanvasCss(roots: string[]): Promise<string> {
  const cssPath = join(kitDir, "canvas", "ui", "canvas.css");
  const stylesPath = join(kitDir, "styles.css").replaceAll("\\", "/");
  const uiDir = join(kitDir, "client", "ui").replaceAll("\\", "/");
  const canvasUiDir = join(kitDir, "canvas", "ui").replaceAll("\\", "/");
  const raw = readFileSync(cssPath, "utf8")
    .replace('@import "../../styles.css";', `@import "${stylesPath}";`)
    .replace('@source "../../client/ui";', `@source "${uiDir}";`)
    .replace('@source ".";', `@source "${canvasUiDir}";`);

  let lastErr: unknown = null;
  for (const baseDir of roots) {
    try {
      const postcss = (
        (await import(pathToFileURL(Bun.resolveSync("postcss", baseDir)).href)) as {
          default?: (p: unknown[]) => {
            process(css: string, o: { from: string }): Promise<{ css: string }>;
          };
        }
      ).default;
      const tailwindcss = (
        (await import(pathToFileURL(Bun.resolveSync("@tailwindcss/postcss", baseDir)).href)) as {
          default?: (o?: { base?: string }) => unknown;
        }
      ).default;
      if (postcss && tailwindcss) {
        const compiled = (
          await postcss([tailwindcss({ base: kitDir })]).process(raw, {
            from: join(baseDir, "__disposabl_canvas__.css"),
          })
        ).css;
        if (compiled.includes('@import "tailwindcss"')) {
          throw new Error("Tailwind CSS directives were not compiled.");
        }
        return compiled;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Failed compiling Canvas Tailwind CSS: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

function createCanvasPlugins(roots: string[]): BunPlugin[] {
  const shimPath = join(kitDir, "client", "one-mcp-shim.web.tsx");
  const resolvePkg = (spec: string) => {
    for (const dir of roots) {
      try {
        return Bun.resolveSync(spec, dir);
      } catch {
        /* next */
      }
    }
    return Bun.resolveSync(spec, import.meta.dir);
  };
  return [
    {
      name: "canvas-single-react",
      setup(b) {
        b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
          path: resolvePkg(path),
        }));
      },
    },
    {
      name: "canvas-one-shim",
      setup(b) {
        b.onResolve({ filter: /^one(\/ui)?$/ }, () => ({ path: shimPath }));
        b.onResolve({ filter: /^one\/jsx(-dev)?-runtime$/ }, ({ path }) => ({
          path: resolvePkg(path.replace(/^one\//, "react/")),
        }));
      },
    },
  ];
}

export async function buildCanvasUi(opts?: { appDir?: string; outFile?: string }) {
  const roots = resolveRoots(opts?.appDir);
  const entry = join(kitDir, "canvas", "ui", "App.tsx");
  const outFile = opts?.outFile
    ? resolve(opts.outFile)
    : join(kitDir, "canvas", "dist", "index.html");
  const css = await compileCanvasCss(roots);
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    splitting: false,
    plugins: createCanvasPlugins(roots),
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "process.env.ONE_PLATFORM": JSON.stringify("web"),
    },
  });
  if (!result.success) {
    throw new Error(`Failed building Canvas UI:\n${result.logs.map((l) => l.message).join("\n")}`);
  }
  let js = "";
  for (const out of result.outputs) {
    if (out.kind === "entry-point") js = await out.text();
  }
  if (!js) throw new Error("Canvas UI build produced no JavaScript bundle.");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Disposabl Canvas</title>
<style>${css.replaceAll("</style", "<\\/style")}</style>
</head>
<body class="m-0 overflow-hidden bg-background text-foreground antialiased">
<div id="root"></div>
<script type="module">${js.replaceAll("</script", "<\\/script")}</script>
</body>
</html>
`;
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html, "utf8");
  return { outFile, bytes: Buffer.byteLength(html, "utf8") };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let appDir: string | undefined;
  let outFile: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--app-dir") appDir = argv[++i];
    else if (argv[i] === "--out") outFile = argv[++i];
  }
  const res = await buildCanvasUi({ appDir, outFile });
  console.log(`Built Disposabl Canvas UI → ${res.outFile} (${(res.bytes / 1024).toFixed(1)} KiB)`);
}
