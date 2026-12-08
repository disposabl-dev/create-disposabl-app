#!/usr/bin/env bun
// Cross-compile a production Windows x64 executable on Ubuntu and package app-windows-x64.zip.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { ensureAppIcons } from './app-icon-gen.mjs';
import { buildAndUploadCustomWindowsBase, downloadCachedReleaseAsset, windowsHelperTag } from './windows-custom-base.mjs';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');
const args = process.argv.slice(2), TARGET = 'x86_64-pc-windows-msvc', at = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const outDir = resolve(at('--out') ?? 'dist-windows'), wantJson = args.includes('--json');
const appArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out') ?? process.cwd();
const run = (cmd, a, opts = {}, errMsg) => { const r = spawnSync(cmd, a, { encoding: 'utf8', ...opts }); if (r.status !== 0) throw new Error(errMsg ?? `${cmd} failed: ${r.stderr || r.stdout}`); return r; };

const [{ bakeWatchEnv, buildBake, copyShaders, resolveApp, windowsFile }, { pickWindowsIcons }, { assertNoVcRuntimeImports, peImports, prepareShaders, prepareWindowsIcon, windowsRuntime, writeAtomic, writePackagedReceipt }, { syncStaticTree }] = await Promise.all(
  ['scripts/app.mjs', 'scripts/app-icons.mjs', 'host/windows/build.mjs', 'host/web/serve.mjs'].map((p) => import(resolve(EXACT, p))),
);

const resolvedAppDir = resolve(appArg);
ensureAppIcons(resolvedAppDir);
const app = resolveApp(resolvedAppDir), trust = process.env.EXACT_UPDATE_TRUST ?? 'production';
if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && app.manifest?.before_build?.length) run(app.manifest.before_build[0], app.manifest.before_build.slice(1), { cwd: app.dir, env: process.env });

prepareShaders(app.manifest);
const iconRes = prepareWindowsIcon(app), stageDir = mkdtempSync(resolve(tmpdir(), 'exact-windows-release-'));
try {
  const distDir = resolve(stageDir, 'dist');
  mkdirSync(distDir, { recursive: true });
  let runtime = [], useStaticCrt = false;
  const build = buildBake(app, 'windows', TARGET, {
    profile: 'release', env: { ...bakeWatchEnv(app), EXACT_UPDATE_TRUST: trust, EXACT_WINDOWS_ICON_RES: iconRes },
    beforeBuild({ staticCrt }) { useStaticCrt = staticCrt; runtime = staticCrt ? [] : windowsRuntime(TARGET); },
  });

  const exe = build.products.find((p) => p.path.endsWith(`${app.crate('windows')}.exe`));
  if (!exe || !existsSync(exe.path)) throw new Error(`Windows cross-bake produced no executable (${app.crate('windows')}.exe)`);
  for (const product of build.products.filter((p) => /\.(exe|dll)$/i.test(p.path)).concat(runtime)) {
    const bytes = readFileSync(product.path), name = windowsFile(app, product.path);
    if (createHash('sha256').update(bytes).digest('hex') !== product.sha256) throw new Error(`Product digest mismatch before Windows packaging: ${product.path}`);
    if (name.toLowerCase().endsWith('.exe') && peImports(bytes) === null) throw new Error(`Invalid Windows PE executable: ${product.path}`);
    if (useStaticCrt) assertNoVcRuntimeImports(name, bytes);
    copyFileSync(product.path, resolve(distDir, name));
  }

  for (const tree of ['assets', 'deck']) syncStaticTree(resolve(app.dir, tree), resolve(distDir, tree));
  copyShaders(app, resolve(distDir, 'shaders'), { replace: true });
  writeAtomic(resolve(distDir, 'compat.json'), JSON.stringify(build.compat, null, 2) + '\n');
  writePackagedReceipt(app, build, distDir, runtime);

  const helperTag = windowsHelperTag(app.dir);
  if (helperTag) {
    const engineDir = resolve(app.dir, 'scripts/signing-engine'), stagedHelper = resolve(distDir, 'disposabl-ios-helper.exe');
    if (downloadCachedReleaseAsset(helperTag, stagedHelper)) console.error(`Restored cached Windows helper ${helperTag}`);
    else {
      const helperTargetDir = resolve(engineDir, 'target'), pin = Bun.TOML.parse(await Bun.file(resolve(EXACT, 'rust-toolchain.toml')).text()).toolchain.channel;
      run('cargo', [`+${pin}`, 'build', '--release', '--target', TARGET, '--bin', 'disposabl-ios-helper', '--manifest-path', resolve(engineDir, 'Cargo.toml'), '--target-dir', helperTargetDir], { cwd: app.dir, env: { ...process.env, CARGO_TARGET_DIR: helperTargetDir }, stdio: ['ignore', 'pipe', 'inherit'] }, 'Building disposabl-ios-helper.exe for Windows failed');
      copyFileSync(resolve(helperTargetDir, TARGET, 'release', 'disposabl-ios-helper.exe'), stagedHelper);
      if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY && process.env.GITHUB_EVENT_NAME === 'push') {
        const upDir = mkdtempSync(resolve(tmpdir(), 'helper-up-'));
        try { const p = resolve(upDir, helperTag); copyFileSync(stagedHelper, p); spawnSync('gh', ['release', 'upload', 'desktop-signing-engine-v1', p, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' }); } finally { rmSync(upDir, { recursive: true, force: true }); }
      }
      rmSync(helperTargetDir, { recursive: true, force: true });
    }
  }

  mkdirSync(outDir, { recursive: true });
  const archive = resolve(outDir, 'app-windows-x64.zip');
  rmSync(archive, { force: true });
  run('zip', ['-q', '-r', archive, '.'], { cwd: distDir }); run('unzip', ['-tq', archive]);
  try { await buildAndUploadCustomWindowsBase({ appDir: app.dir, exactDir: EXACT, exactRef: process.env.EXACT_REF, iconRes, icons: pickWindowsIcons(app.manifest, app.dir), peImports }); }
  catch (err) { console.error(`Warning: skipping custom Windows repack base seed: ${err?.message ?? err}`); }
  console.log(wantJson ? JSON.stringify({ path: archive, executable: exe.path, target: TARGET, trust: build.trust }) : `Windows x64 release: ${archive}`);
} finally { rmSync(stageDir, { recursive: true, force: true }); }
