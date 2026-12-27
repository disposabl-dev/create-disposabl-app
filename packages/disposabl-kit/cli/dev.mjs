import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeManifest } from "./commands.mjs";

export function runCliDev(entryUrlOrDir) {
  const cliDir = entryUrlOrDir.startsWith("file:")
    ? dirname(fileURLToPath(entryUrlOrDir))
    : resolve(entryUrlOrDir);
  const backendDir = resolve(cliDir, "../backend"),
    specPath = join(backendDir, "platforms.generated.json");
  if (
    !existsSync(specPath) &&
    spawnSync("bun", ["run", "--cwd", backendDir, "generate:platforms"], { stdio: "inherit" })
      .status !== 0
  )
    throw new Error("Failed to generate platforms.generated.json from packages/backend.");
  const read = () => {
    try {
      return normalizeManifest(JSON.parse(readFileSync(specPath, "utf8")));
    } catch {
      return null;
    }
  };
  const linked =
    !["1", "true"].includes(process.env.CI) &&
    spawnSync("bun", ["link"], { cwd: cliDir, stdio: "ignore" }).status === 0;
  const init = read();
  if (init)
    console.log(
      `[cli] ${init.bin} ready (${init.operations?.length ?? 0} operations) — run \`${linked ? "" : "bunx "}${init.bin} --help\``,
    );
  let last = existsSync(specPath) ? readFileSync(specPath, "utf8") : "";
  const watcher = watch(backendDir, (_, name) => {
    if (name !== "platforms.generated.json" || !existsSync(specPath)) return;
    const next = readFileSync(specPath, "utf8");
    if (next === last) return;
    last = next;
    const m = read();
    if (m) console.log(`[cli] reloaded ${m.bin} (${m.operations?.length ?? 0} operations)`);
  });
  const stop = () => {
    watcher.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
