#!/usr/bin/env bun
// Fast zero-Cargo/xwin/Wine Windows x64 release repacker using the R2 Universal SuperBase (exit 3 = fallback).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { ensureAppIcons } from './app-icon-gen.mjs';
import { REPACK_TRAILER_MAGIC, appendRepackTrailer, bakeDesktop, buildRepackMeta, checkBaseRefusals, copyAppTrees, exec, makeTimer, parseRepackArgs, refuse, runBeforeBuild, runRepackMain } from './repack-common.mjs';
import { downloadCachedReleaseAsset, downloadCustomWindowsBase, windowsHelperTag } from './windows-custom-base.mjs';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');
const { at, appArg: rawAppArg } = parseRepackArgs(process.argv.slice(2), ['--base-dir', '--bake-bin', '--out']);
const baseDir = at('--base-dir') && resolve(at('--base-dir')), outArchive = at('--out') && resolve(at('--out'));
const bakeBin = at('--bake-bin') ? resolve(at('--bake-bin')) : (process.env.EXACT_BAKE_TOOL && resolve(process.env.EXACT_BAKE_TOOL));
if (!baseDir || !bakeBin || !outArchive) throw new Error('usage: repack-windows.mjs --base-dir <windows-repack-base> --bake-bin <exact-js-bake> --out <app-windows-x64.zip> <app-dir>');

const [{ copyShaders, gpuModules, resolveApp }, { pickWindowsIcons }] = await Promise.all([import(`${EXACT}/scripts/app.mjs`), import(`${EXACT}/scripts/app-icons.mjs`)]);
const TARGET = 'x86_64-pc-windows-msvc';

await runRepackMain(async () => {
  const timer = makeTimer(), resolvedAppDir = resolve(rawAppArg ?? process.cwd());
  ensureAppIcons(resolvedAppDir);
  const app = resolveApp(resolvedAppDir), baseExe = resolve(baseDir, 'TemplateBase-windows.exe');
  checkBaseRefusals(app, gpuModules, 'Windows');
  if (existsSync(resolve(app.dir, 'modules/windows')) || existsSync(resolve(app.dir, 'modules/linux'))) refuse('custom Windows hatches require a full build');
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package library requires a full build');
  if (app.manifest.launch?.length) refuse('launch modules require a full Windows build');
  if (app.manifest?.host?.windows?.painter === 'cpu') refuse('CPU Windows painter requires a full build');
  if (!existsSync(baseExe)) throw new Error(`Missing Windows SuperBase executable at ${baseExe}`);
  runBeforeBuild(app);

  const work = mkdtempSync(resolve(tmpdir(), 'exact-windows-repack-'));
  try {
    const { unsupported, readOutputs } = bakeDesktop({
      bakeBin, exactDir: EXACT, appDir: app.dir, os: 'windows', target: TARGET, bakeOut: resolve(work, 'baked'), label: 'Windows',
      extPaths: [resolve(baseDir, 'windows-base-extensions.json'), resolve(baseDir, '../windows-base-extensions.json')],
    });
    timer.mark('bake');

    const icons = pickWindowsIcons(app.manifest, app.dir);
    if (!icons?.length) throw new Error('Windows app icon missing after ensureAppIcons()');
    const customBasePath = resolve(work, 'CustomBase-windows.exe');
    const custom = !unsupported.includes('unknown') ? downloadCustomWindowsBase(app.dir, process.env.EXACT_REF, customBasePath, process.env, icons) : null;
    let selectedBaseExe = baseExe, customBaseUsed = null;
    if (custom && unsupported.every((ext) => custom.extensions.includes(ext))) { selectedBaseExe = customBasePath; customBaseUsed = custom.tag; timer.mark('customBase'); }
    else if (unsupported.length) refuse(`native Windows @exact/* packages (${unsupported.join(', ')}) are not in the universal base; falling back to full Cargo build`);
    else refuse('no cached Windows repack base for this app’s icon yet; falling back to full build to seed it');

    const { plan, compatBytes, compat, hbc, modMeta } = readOutputs(), w = app.manifest?.host?.windows?.window ?? {};
    const windowSpec = [Number(w.width ?? 1280), Number(w.height ?? 720), Number(w.minWidth ?? w.min_width ?? 0), Number(w.minHeight ?? w.min_height ?? 0), w.keepRunning ? 1 : 0].join(',');
    const distDir = resolve(work, 'dist'), exeName = String(app.displayName || app.id).replace(/[^a-zA-Z0-9._ -]+/g, '').trim() || 'App', stagedExe = resolve(distDir, `${exeName}.exe`);
    mkdirSync(distDir, { recursive: true });
    appendRepackTrailer(selectedBaseExe, stagedExe, { plan, compat: compatBytes, hbc, meta: buildRepackMeta(app, compat, modMeta, windowSpec) }, { verifyPe: true });
    timer.mark('append');

    const helperTag = windowsHelperTag(app.dir);
    if (helperTag) {
      if (!downloadCachedReleaseAsset(helperTag, resolve(distDir, 'disposabl-ios-helper.exe'))) refuse(`cached Windows helper ${helperTag} not found; falling back to full build`);
      timer.mark('helper');
    }

    const outBytes = readFileSync(stagedExe), peOff = outBytes.readUInt32LE(0x3c);
    if (outBytes.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('Invalid Windows PE header');
    if (!outBytes.subarray(-16).equals(REPACK_TRAILER_MAGIC)) throw new Error('Windows trailer verification failed');
    timer.mark('verify');

    const redistDir = resolve(baseDir, 'redist');
    if (existsSync(redistDir)) for (const f of readdirSync(redistDir)) if (/\.dll$/i.test(f)) copyFileSync(resolve(redistDir, f), resolve(distDir, f));
    copyAppTrees(app.dir, distDir);
    copyShaders(app, resolve(distDir, 'shaders'), { replace: true });
    writeFileSync(resolve(distDir, 'compat.json'), JSON.stringify(compat, null, 2) + '\n');
    mkdirSync(resolve(outArchive, '..'), { recursive: true }); rmSync(outArchive, { force: true });
    exec('zip', ['-q', process.env.GITHUB_EVENT_NAME === 'pull_request' ? '-0' : '-1', '-r', outArchive, '.'], { cwd: distDir });
    timer.mark('zip');
    console.log(`windows repack: ${outArchive} (id=${app.id}, exe=${exeName}.exe${customBaseUsed ? `, customBase=${customBaseUsed}` : ''}, ${timer.summary()})`);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
