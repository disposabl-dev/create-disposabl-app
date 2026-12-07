import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureAppIcons } from "./app-icon-gen.mjs";

export async function prepareAppIcon(appDir, exactDir, platforms) {
  const dir = realpathSync(appDir);
  ensureAppIcons(dir);
  const manifest = JSON.parse(readFileSync(resolve(dir, "app.json"), "utf8"));
  const { alternateIcons, appIconProblems, pickIcon, pickWindowsIcons, readPng, resize } = await import(`${exactDir}/scripts/app-icons.mjs`);
  const { encodePng } = await import(`${exactDir}/scripts/png.mjs`);
  const alternates = alternateIcons(manifest);

  for (const fragment of [manifest, ...alternates.map(option => option.manifest)]) {
    for (const { src } of [...(fragment.icons ?? []), ...(fragment.color_scheme_dark?.icons ?? [])]) {
      const path = resolve(dir, src);
      if (!existsSync(path) || !statSync(path).isFile() || !realpathSync(path).startsWith(resolve(dir, "assets") + sep)) {
        throw new Error(`Icon "${src}" must be a bundled file inside assets/.`);
      }
    }
  }
  const problems = appIconProblems(manifest, dir);
  if (problems.length) throw new Error(problems.join("\n"));

  const scratch = mkdtempSync(resolve(tmpdir(), "disposabl-icon-"));
  try {
    if (platforms.includes("ios")) {
      const [{ appIcon }, { compileCatalogCommand }] = await Promise.all([
        import(`${exactDir}/host/apple/assets.mjs`), import(`${exactDir}/host/apple/car.mjs`),
      ]);
      for (const [index, fragment] of [manifest, ...alternates.map(option => option.manifest)].entries()) {
        if (fragment.host?.ios?.icon) continue;
        const output = resolve(scratch, String(index));
        const catalog = resolve(output, "Generated.xcassets");
        mkdirSync(output);
        appIcon({ dir, manifest: fragment }, output, "ios", { catalog });
        if (existsSync(catalog)) {
          try {
            compileCatalogCommand([catalog, "--compile", output, "--platform", "iphoneos",
              "--minimum-deployment-target", manifest.host?.ios?.minimumOS ?? "17.0",
              "--target-device", "iphone", "--target-device", "ipad", "--app-icon", "AppIcon"]);
          } catch (error) {
            const field = index === 0 ? "icons and color_scheme_dark.icons" : `alternate_icons[${index - 1}]`;
            throw new Error(`The hosted iOS compiler could not prepare ${field} in app.json: ${error.message}`, { cause: error });
          }
        }
      }
    }
    if (platforms.includes("android")) {
      const { androidIcons } = await import(`${exactDir}/scripts/agent-android.mjs`);
      androidIcons(manifest, dir, resolve(scratch, "android"));
    }
    if (platforms.includes("windows")) pickWindowsIcons(manifest, dir);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const selected = pickIcon(manifest, dir, {
    purposes: ["maskable", "any"], px: 192, formats: ["png"], name: "the app library icon",
  });
  if (!selected) return undefined;
  const preview = resize(readPng(selected.path), 192, 192);
  const pixels = preview.data;
  const hasArtwork = pixels.some((byte, index) => byte !== pixels[index % 4]);
  if (!hasArtwork || !pixels.some((byte, index) => index % 4 === 3 && byte !== 0)) {
    throw new Error(`Icon "${selected.src}" must contain visible artwork.`);
  }
  return encodePng(preview).toString("base64");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [appDir, output, ...platforms] = process.argv.slice(2);
  if (!process.env.EXACT || !appDir || !output) throw new Error("Set EXACT and pass an app directory and output file.");
  const icon = await prepareAppIcon(appDir, process.env.EXACT, platforms);
  if (icon !== undefined) writeFileSync(output, icon, { mode: 0o600 });
}
