#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { extract } from "tar";
import lockfile from "proper-lockfile";
import { writePersonalizedAppIcons } from "./app-icon-gen.mjs";
import { features, normalizePlatforms, platforms, readProjectConfig } from "./platform-config.mjs";
import { git, readJson, setup, writeJson } from "./setup.mjs";
import { createTerminal } from "./terminal.mjs";

const terminal = createTerminal(), cancel = new AbortController();
const nameError = "Provide an app name of up to 55 lowercase letters, numbers and hyphens.";
const validName = n => typeof n === "string" && n.length <= 55 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(n);
const parseSelection = v => (v = v.trim()) === "" || v === "none" ? [] : v.split(",").map(s => s.trim());
const help = `Usage: create-disposabl-app [app-name] [options]\n
Create an Exact and Convex project. Web is always enabled; CLI and authentication are enabled by default.
Setup signs you in to Disposabl, connects GitHub and Convex, then creates the app.\n
  --platforms  Comma-separated list of ${platforms.join(", ")} (web is always included).
  --features   Comma-separated list of ${features.join(", ")}.
  --skip-setup  Generate files and skip account and provider setup.
  --resume      Continue provider setup with the existing disposabl.json.
  --version     Show the generator version.
  --help        Show this message.`;

async function getName(positionals) {
  if (!positionals.length && terminal.interactive) return terminal.name(n => validName(n) ? undefined : nameError);
  if (positionals.length !== 1 || !validName(positionals[0])) throw new Error(nameError);
  return positionals[0];
}

async function selectConfig(path, options) {
  const config = await readJson(path);
  for (const [key, choices] of [["platforms", platforms], ["features", features]]) {
    if (options[key] !== undefined) config[key] = parseSelection(options[key]);
    else if (terminal.interactive) config[key] = await terminal.select(key, choices, config[key]);
  }
  readProjectConfig(config);
  config.platforms = normalizePlatforms(config.platforms);
  readProjectConfig(config);
  await writeJson(path, config);
}

async function createProject(directory, name, options) {
  await mkdir(directory);
  try {
    await extract({ cwd: directory, file: join(import.meta.dirname, "template.tar.gz"), strict: true });
    await selectConfig(join(directory, "disposabl.json"), options);
    const appPath = join(directory, "apps/apps/app.json"), app = await readJson(appPath);
    const id = `dev.disposabl.app.a${name.replaceAll("-", "")}${randomBytes(4).toString("hex")}`;
    app.id = app.app.id = app.host.android.id = id;
    app.name = app.short_name = app.app.name = name;
    app.variants.preview.name = `${name} Preview`;
    writePersonalizedAppIcons(join(directory, "apps/apps"), name, { manifest: app, seed: name, removeStarterSvgs: true });
    await writeJson(appPath, app);
    for (const file of ["apps/apps/auth.ts", "packages/disposabl-kit/server/authSettings.ts"]) {
      const p = join(directory, file), src = await readFile(p, "utf8");
      if (!src.includes("dev.disposabl.exact:/oauth/google")) throw new Error(`Missing native callback in ${file}`);
      await writeFile(p, src.replace("dev.disposabl.exact:/oauth/google", `${id}:/oauth/google`));
    }
    const sdkPkgPath = join(directory, "packages/sdk/package.json"), sdkReadme = join(directory, "packages/sdk/README.md");
    await writeJson(sdkPkgPath, Object.assign(await readJson(sdkPkgPath), { name: `${name}-sdk`, description: `Generated TypeScript SDK for ${name}` }));
    await writeFile(sdkReadme, (await readFile(sdkReadme, "utf8")).replaceAll("@disposabl/exact-sdk", `${name}-sdk`));
    git(directory, "init", "--quiet", "--initial-branch=main");
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "V" }, "skip-setup": { type: "boolean" }, resume: { type: "boolean" }, platforms: { type: "string" }, features: { type: "string" } },
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log((await readJson(new URL("./package.json", import.meta.url))).version);
  if (values.resume && values["skip-setup"]) throw new Error("Choose either --resume or --skip-setup.");
  if (values.resume && (values.platforms !== undefined || values.features !== undefined)) throw new Error("Edit disposabl.json before resuming setup.");
  terminal.intro(values.resume);
  const name = await getName(positionals), directory = resolve(name);
  if (!values.resume) await createProject(directory, name, values);
  const configPath = join(directory, "disposabl.json"), app = await readJson(join(directory, "apps/apps/app.json"));
  if (!app.id.startsWith("dev.disposabl.app.") || resolve(git(directory, "rev-parse", "--show-toplevel")) !== directory) throw new Error("Resume setup from the parent directory of a generated project.");
  const release = await lockfile.lock(configPath, { lockfilePath: join(git(directory, "rev-parse", "--absolute-git-dir"), "disposabl-setup.lock") });
  const interrupt = () => cancel.abort();
  process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt);
  try {
    const config = await readJson(configPath);
    readProjectConfig(config);
    await terminal.install(directory, config, cancel.signal);
    if (!values["skip-setup"]) await setup(directory, { appSlug: config.appSlug ?? name, appName: app.name }, config, terminal, cancel.signal);
  } catch (error) {
    throw new Error(`${cancel.signal.aborted ? "Setup paused." : error.message}\nProject files are in ${directory}.\nRun this command from ${dirname(directory)} to resume.\n  bunx create-disposabl-app@latest ${name} --resume`);
  } finally {
    process.off("SIGINT", interrupt); process.off("SIGTERM", interrupt); await release();
  }
  terminal.complete(directory, !values["skip-setup"]);
}

try { await main(); } catch (error) { const code = terminal.fail(error); process.exitCode = cancel.signal.aborted ? 130 : code; }
