import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, loadManifest, runCli } from "./commands.mjs";
import { maybeSelfUpdate } from "./update.mjs";

export * from "./auth.mjs";
export * from "./commands.mjs";
export * from "./dev.mjs";
export * from "./update.mjs";

export async function runCliMain(entryUrl, options = {}) {
  const entryPath = entryUrl.startsWith("file:") ? fileURLToPath(entryUrl) : entryUrl;
  const pkgDir = dirname(entryPath), pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const manifest = loadManifest(pkgDir), argv = options.argv ?? process.argv.slice(2);
  try {
    const flags = extractGlobalFlags(argv);
    if (!flags.version && !flags.help && flags.rest[0] !== "update" && flags.rest[0] !== "help") {
      const u = await maybeSelfUpdate({ pkg, pkgDir, entryPath, bin: manifest.bin, argv, flags });
      if (u.updated) process.exit(u.exitCode ?? 0);
    }
    await runCli({ manifest, pkg, pkgDir, entryPath, argv, ...options });
  } catch (err) { console.error(err instanceof Error ? err.message : String(err)); process.exitCode = 1; }
}
