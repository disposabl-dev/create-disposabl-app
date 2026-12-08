import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureAppIcons } from "./app-icon-gen.mjs";

export async function prepareAppIcon(appDir, exactDir, platforms) {
  const dir = realpathSync(appDir);
  ensureAppIcons(dir);
  const manifest = JSON.parse(readFileSync(resolve(dir, "app.json"), "utf8"));
  const [{ alternateIcons, appIconProblems, pickIcon, pickWindowsIcons, readPng, resize }, { encodePng }] = await Promise.all([
    import(`${exactDir}/scripts/app-icons.mjs`), import(`${exactDir}/scripts/png.mjs`),
  ]);
  const fragments = [manifest, ...alternateIcons(manifest).map(o => o.manifest)], assetsPrefix = resolve(dir, "assets") + sep;
  for (const f of fragments) for (const { src } of [...(f.icons ?? []), ...(f.color_scheme_dark?.icons ?? [])]) {
    const p = resolve(dir, src);
    if (!existsSync(p) || !statSync(p).isFile() || !realpathSync(p).startsWith(assetsPrefix)) throw new Error(`Icon "${src}" must be a bundled file inside assets/.`);
  }
  const problems = appIconProblems(manifest, dir);
  if (problems.length) throw new Error(problems.join("\n"));
  const scratch = mkdtempSync(resolve(tmpdir(), "disposabl-icon-"));
  try {
    if (platforms.includes("ios")) {
      const [{ appIcon }, { compileCatalogCommand }] = await Promise.all([import(`${exactDir}/host/apple/assets.mjs`), import(`${exactDir}/host/apple/car.mjs`)]);
      for (const [i, f] of fragments.entries()) {
        if (f.host?.ios?.icon) continue;
        const output = resolve(scratch, String(i)), catalog = resolve(output, "Generated.xcassets");
        mkdirSync(output);
        appIcon({ dir, manifest: f }, output, "ios", { catalog });
        if (!existsSync(catalog)) continue;
        try { compileCatalogCommand([catalog, "--compile", output, "--platform", "iphoneos", "--minimum-deployment-target", manifest.host?.ios?.minimumOS ?? "17.0", "--target-device", "iphone", "--target-device", "ipad", "--app-icon", "AppIcon"]); }
        catch (error) { throw new Error(`The hosted iOS compiler could not prepare ${i === 0 ? "icons and color_scheme_dark.icons" : `alternate_icons[${i - 1}]`} in app.json: ${error.message}`, { cause: error }); }
      }
    }
    if (platforms.includes("android")) (await import(`${exactDir}/scripts/agent-android.mjs`)).androidIcons(manifest, dir, resolve(scratch, "android"));
    if (platforms.includes("windows")) pickWindowsIcons(manifest, dir);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  const selected = pickIcon(manifest, dir, { purposes: ["maskable", "any"], px: 192, formats: ["png"], name: "the app library icon" });
  if (!selected) return undefined;
  const preview = resize(readPng(selected.path), 192, 192), px = preview.data;
  if (!px.some((b, i) => b !== px[i % 4]) || !px.some((b, i) => i % 4 === 3 && b !== 0)) throw new Error(`Icon "${selected.src}" must contain visible artwork.`);
  return encodePng(preview).toString("base64");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [appDir, output, ...platforms] = process.argv.slice(2);
  if (!process.env.EXACT || !appDir || !output) throw new Error("Set EXACT and pass an app directory and output file.");
  const icon = await prepareAppIcon(appDir, process.env.EXACT, platforms);
  if (icon !== undefined) writeFileSync(output, icon, { mode: 0o600 });
}
