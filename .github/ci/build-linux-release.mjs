#!/usr/bin/env bun
// Build a production Linux release executable and package it as a portable .tar.gz archive.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');
const args = process.argv.slice(2), at = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const outDir = resolve(at('--out') ?? 'dist-linux'), wantJson = args.includes('--json');
const appArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out') ?? process.cwd();
const run = (cmd, a, opts = {}, errMsg) => { const r = spawnSync(cmd, a, { encoding: 'utf8', ...opts }); if (r.status !== 0) throw new Error(errMsg ?? `${cmd} failed: ${r.stderr || r.stdout}`); return r; };

const [{ bakeTarget, bakeWatchEnv, buildBake, copyShaders, executableName, resolveApp }, { desktopEntry }, { placeLibrary, prepareLibrary }, { recordBuiltSettings }] = await Promise.all(
  ['scripts/app.mjs', 'scripts/desktop-entry.mjs', 'scripts/package-libraries.mjs', 'js/bake/src/__exact_env.mjs'].map((p) => import(resolve(EXACT, p))),
);

const app = resolveApp(resolve(appArg)), target = bakeTarget('linux'), trust = process.env.EXACT_UPDATE_TRUST ?? 'production';
if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && app.manifest?.before_build?.length) run(app.manifest.before_build[0], app.manifest.before_build.slice(1), { cwd: app.dir, env: process.env });

const library = prepareLibrary(app.dir, target);
const build = buildBake(app, 'linux', target, { profile: 'release', env: { ...bakeWatchEnv(app), EXACT_UPDATE_TRUST: trust } });
const crateBin = app.crate('linux'), product = build.products.find((p) => basename(p.path) === crateBin);
if (!product || !existsSync(product.path)) throw new Error(`Linux release bake produced no executable (${crateBin})`);
recordBuiltSettings(product.path, app);

const stageRoot = mkdtempSync(resolve(tmpdir(), 'exact-linux-release-'));
try {
  const exeName = executableName(app).replace(/\s+/g, '-').toLowerCase() || crateBin;
  const bundleDir = resolve(stageRoot, exeName), stagedBinary = resolve(bundleDir, exeName);
  mkdirSync(bundleDir, { recursive: true });
  copyFileSync(product.path, stagedBinary); chmodSync(stagedBinary, 0o755);
  if (library) placeLibrary(library, bundleDir);

  if (existsSync(resolve(app.dir, 'scripts/signing-engine/src/bin/disposabl-ios-helper.rs'))) {
    const engineDir = resolve(app.dir, 'scripts/signing-engine'), hash = createHash('sha256');
    for (const f of ['Cargo.toml', 'Cargo.lock']) if (existsSync(resolve(engineDir, f))) hash.update(f).update(readFileSync(resolve(engineDir, f)));
    (function walk(dir) {
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = resolve(dir, e.name);
        if (e.isDirectory()) walk(full); else if (e.name.endsWith('.rs')) hash.update(full.slice(engineDir.length)).update(readFileSync(full));
      }
    })(resolve(engineDir, 'src'));
    const helperTag = `disposabl-ios-helper-linux-x64-${hash.digest('hex').slice(0, 12)}`, stagedHelper = resolve(bundleDir, 'disposabl-ios-helper');
    let restored = false;
    if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
      const dlDir = mkdtempSync(resolve(tmpdir(), 'helper-dl-'));
      try {
        const dl = spawnSync('gh', ['release', 'download', 'desktop-signing-engine-v1', '-p', helperTag, '-D', dlDir, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' });
        if (dl.status === 0 && existsSync(resolve(dlDir, helperTag))) { copyFileSync(resolve(dlDir, helperTag), stagedHelper); chmodSync(stagedHelper, 0o755); restored = true; console.error(`Restored cached Linux helper ${helperTag}`); }
      } finally { rmSync(dlDir, { recursive: true, force: true }); }
    }
    if (!restored) {
      const helperTargetDir = resolve(engineDir, 'target'), pin = Bun.TOML.parse(await Bun.file(resolve(EXACT, 'rust-toolchain.toml')).text()).toolchain.channel;
      run('cargo', [`+${pin}`, 'build', '--release', '--target', target, '--bin', 'disposabl-ios-helper', '--manifest-path', resolve(engineDir, 'Cargo.toml'), '--target-dir', helperTargetDir], { cwd: app.dir, env: { ...process.env, CARGO_TARGET_DIR: helperTargetDir }, stdio: ['ignore', 'pipe', 'inherit'] }, 'Building disposabl-ios-helper for Linux failed');
      copyFileSync(resolve(helperTargetDir, target, 'release', 'disposabl-ios-helper'), stagedHelper); chmodSync(stagedHelper, 0o755);
      if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY && process.env.GITHUB_EVENT_NAME === 'push') {
        const upDir = mkdtempSync(resolve(tmpdir(), 'helper-up-'));
        try { const p = resolve(upDir, helperTag); copyFileSync(stagedHelper, p); spawnSync('gh', ['release', 'upload', 'desktop-signing-engine-v1', p, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' }); } finally { rmSync(upDir, { recursive: true, force: true }); }
      }
      rmSync(helperTargetDir, { recursive: true, force: true });
    }
  }

  for (const extra of build.products) if (extra.path !== product.path && /\.(so|so\.\d.*)$/.test(extra.path) && existsSync(extra.path)) copyFileSync(extra.path, resolve(bundleDir, basename(extra.path)));
  for (const tree of ['assets', 'deck']) if (existsSync(resolve(app.dir, tree))) cpSync(resolve(app.dir, tree), resolve(bundleDir, tree), { recursive: true });
  copyShaders(app, resolve(bundleDir, 'shaders'), { replace: true });
  writeFileSync(resolve(bundleDir, 'compat.json'), JSON.stringify(build.compat, null, 2) + '\n');
  writeFileSync(resolve(bundleDir, `${app.id}.desktop`), desktopEntry(app, `./${exeName}`));
  mkdirSync(outDir, { recursive: true });
  const archive = resolve(outDir, 'app-linux-x64.tar.gz');
  rmSync(archive, { force: true });
  run('tar', ['-czf', archive, '-C', stageRoot, exeName]); run('tar', ['-tzf', archive]);
  console.log(wantJson ? JSON.stringify({ path: archive, binary: product.path, target, trust: build.trust }) : `Linux release: ${archive}`);
} finally { rmSync(stageRoot, { recursive: true, force: true }); }
