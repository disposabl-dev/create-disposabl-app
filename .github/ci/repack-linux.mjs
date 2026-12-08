#!/usr/bin/env bun
// Fast zero-Cargo Linux x64 release repacker using the R2 Universal SuperBase (exit 3 = fallback).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { appendRepackTrailer, bakeDesktop, buildRepackMeta, checkBaseRefusals, copyAppTrees, exec, makeTimer, parseRepackArgs, refuse, runBeforeBuild, runRepackMain, writeReceipt } from './repack-common.mjs';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');
const { at, appArg: rawAppArg } = parseRepackArgs(process.argv.slice(2), ['--base', '--bake-bin', '--out']);
const baseBin = at('--base') && resolve(at('--base')), outArchive = at('--out') && resolve(at('--out'));
const bakeBin = at('--bake-bin') ? resolve(at('--bake-bin')) : (process.env.EXACT_BAKE_TOOL && resolve(process.env.EXACT_BAKE_TOOL));
if (!baseBin || !bakeBin || !outArchive) throw new Error('usage: repack-linux.mjs --base <TemplateBase-linux> --bake-bin <exact-js-bake> --out <app-linux-x64.tar.gz> <app-dir>');

const [{ copyShaders, executableName, gpuModules, resolveApp }, { desktopEntry }] = await Promise.all([import(`${EXACT}/scripts/app.mjs`), import(`${EXACT}/scripts/desktop-entry.mjs`)]);
const TARGET = 'x86_64-unknown-linux-gnu';

await runRepackMain(async () => {
  const timer = makeTimer(), app = resolveApp(resolve(rawAppArg ?? process.cwd()));
  checkBaseRefusals(app, gpuModules, 'Linux');
  if (existsSync(resolve(app.dir, 'modules/linux'))) refuse('custom Linux hatches require a full build');
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package library requires a full build');
  if (app.manifest.launch?.length) refuse('launch modules require a full Linux build');
  runBeforeBuild(app);

  const work = mkdtempSync(resolve(tmpdir(), 'exact-linux-repack-'));
  try {
    const bakeOut = resolve(work, 'baked');
    const { bakeEnv, unsupported, readOutputs } = bakeDesktop({
      bakeBin, exactDir: EXACT, appDir: app.dir, os: 'linux', target: TARGET, bakeOut, label: 'Linux',
      extPaths: [resolve(baseBin, '../linux-base-extensions.json'), resolve(baseBin, '../../linux-base-extensions.json')],
    });
    timer.mark('bake');
    if (unsupported.length) refuse(`native Linux @exact/* packages (${unsupported.join(', ')}) are not in the universal base; falling back to full Cargo build`);

    const { plan, compatBytes, compat, hbc, modMeta } = readOutputs();
    const exeName = executableName(app).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'app';
    const stageRoot = resolve(work, 'stage'), bundleDir = resolve(stageRoot, exeName), stagedBinary = resolve(bundleDir, exeName);
    mkdirSync(bundleDir, { recursive: true });
    appendRepackTrailer(baseBin, stagedBinary, { plan, compat: compatBytes, hbc, meta: buildRepackMeta(app, compat, modMeta) }, { chmod: 0o755 });
    timer.mark('append');

    const printed = JSON.parse(exec(stagedBinary, ['--exact-receipt'], { maxBuffer: 8 * 1024 * 1024 }).stdout);
    if (printed.id !== compat.id || printed.inputs?.app !== app.id) throw new Error(`repacked Linux binary compat mismatch (expected ${app.id}/${compat.id}, got ${printed.inputs?.app}/${printed.id})`);
    timer.mark('verify');

    copyAppTrees(app.dir, bundleDir);
    copyShaders(app, resolve(bundleDir, 'shaders'), { replace: true });
    writeFileSync(resolve(bundleDir, 'compat.json'), JSON.stringify(compat, null, 2) + '\n');
    writeFileSync(resolve(bundleDir, `${app.id}.desktop`), desktopEntry(app, `./${exeName}`));
    mkdirSync(resolve(outArchive, '..'), { recursive: true }); rmSync(outArchive, { force: true });
    exec('tar', ['-czf', outArchive, '-C', stageRoot, exeName], { env: { ...process.env, GZIP: '-1' } });
    timer.mark('pack');

    if (bakeEnv.EXACT_UPDATE_TRUST === 'production') await writeReceipt({ app, platform: 'linux', target: TARGET, bakedDir: bakeOut, artifactPath: stagedBinary, env: bakeEnv });
    console.log(`linux repack: ${outArchive} (id=${app.id}, ${timer.summary()})`);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
