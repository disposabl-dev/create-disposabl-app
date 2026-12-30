import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, loadManifest, runCli } from "./commands.mjs";
import { maybeSelfUpdate } from "./update.mjs";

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

export async function runCliMain(entryUrl, options = {}) {
  const resolvedEntry =
    options.entryPath ?? (entryUrl.startsWith("file:") ? fileURLToPath(entryUrl) : entryUrl);
  const pkgDir = options.pkgDir ?? findPackageDir(dirname(resolvedEntry));
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const manifest = loadManifest(pkgDir),
    argv = options.argv ?? process.argv.slice(2);
  try {
    const flags = extractGlobalFlags(argv);
    if (flags.rest[0] !== "update") {
      const u = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath: resolvedEntry,
        bin: manifest.bin,
        argv,
        flags,
        cacheOnly: Boolean(flags.version || flags.help || flags.rest[0] === "help"),
      });
      if (u.updated) process.exit(u.exitCode ?? 0);
    }
    await runCli({ ...options, manifest, pkg, pkgDir, entryPath: resolvedEntry, argv });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
