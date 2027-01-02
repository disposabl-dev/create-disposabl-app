import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, loadManifest, runCli } from "./commands.mjs";
import { BG_UPDATE_ARG, maybeSelfUpdate } from "./update.mjs";

export * from "./auth.mjs";
export * from "./commands.mjs";
export * from "./dev.mjs";
export * from "./update.mjs";

function findPackageDir(startDir) {
  for (let dir = startDir, i = 0; i < 4; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

function fallbackBinName(pkg) {
  if (typeof pkg?.bin === "string") return pkg.name?.split("/").pop() || "disposabl";
  if (pkg?.bin && typeof pkg.bin === "object") {
    const first = Object.keys(pkg.bin)[0];
    if (first) return first;
  }
  return "disposabl";
}

export async function runCliMain(entryUrl, options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const isBgUpdate = argv[0] === BG_UPDATE_ARG && env.DISPOSABL_BG_UPDATE === "1";
  try {
    const resolvedEntry =
      options.entryPath ?? (entryUrl.startsWith("file:") ? fileURLToPath(entryUrl) : entryUrl);
    const pkgDir = options.pkgDir ?? findPackageDir(dirname(resolvedEntry));
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    if (isBgUpdate) {
      let bin = options.manifest?.bin;
      if (!bin) {
        try {
          bin = loadManifest(pkgDir).bin;
        } catch {
          bin = fallbackBinName(pkg);
        }
      }
      const u = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath: resolvedEntry,
        bin,
        argv,
        env,
        flags: {},
        cacheOnly: false,
      });
      if (u.updated) process.exit(u.exitCode ?? 0);
      process.exit(0);
    }
    const manifest = options.manifest ?? loadManifest(pkgDir);
    const flags = extractGlobalFlags(argv);
    if (flags.rest[0] !== "update") {
      const u = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath: resolvedEntry,
        bin: manifest.bin,
        argv,
        env,
        flags,
        cacheOnly: Boolean(flags.version || flags.help || flags.rest[0] === "help"),
      });
      if (u.updated) process.exit(u.exitCode ?? 0);
    }
    await runCli({ ...options, manifest, pkg, pkgDir, entryPath: resolvedEntry, argv, env });
  } catch (err) {
    if (isBgUpdate) process.exit(0);
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
