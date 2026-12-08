// Shared app-specific Windows SuperBase + iOS helper caching for fast zero-Cargo Windows repacks.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

const TARGET = 'x86_64-pc-windows-msvc';
const SIGNING_ENGINE_RELEASE_TAG = 'desktop-signing-engine-v1', GENERIC_BASE_RELEASE_TAG = 'exact-windows-repack-base-v1';
const gh = (args, env) => spawnSync('gh', args, { env, encoding: 'utf8' });
export const cacheReleaseTag = (appDir) => existsSync(resolve(appDir, 'scripts/signing-engine')) ? SIGNING_ENGINE_RELEASE_TAG : GENERIC_BASE_RELEASE_TAG;

function walkRustFiles(dir, onFile) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = resolve(dir, e.name);
    if (e.isDirectory()) walkRustFiles(full, onFile);
    else if (e.name.endsWith('.rs')) onFile(full);
  }
}

export function discoverCustomWindowsPackages(appDir) {
  const pkgsRoot = resolve(appDir, 'packages');
  if (!existsSync(pkgsRoot)) return [];
  const out = [];
  for (const e of readdirSync(pkgsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory()) continue;
    const winDir = resolve(pkgsRoot, e.name, 'windows'), manifestPath = resolve(winDir, 'exact.json');
    if (!existsSync(manifestPath)) continue;
    const meta = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!meta?.sources?.rust?.[0] || !meta?.class) continue;
    const spec = typeof meta.implements === 'string' ? meta.implements.trim() : '';
    const after = spec.slice(spec.lastIndexOf('/') + 1);
    const extension = (after.includes('@') ? after.slice(0, after.indexOf('@')) : after).trim() || e.name;
    out.push({ dirName: e.name, extension, className: String(meta.class), manifestPath, root: realpathSync(resolve(winDir, meta.sources.rust[0])) });
  }
  return out;
}

function resolveWindowsIconEntries(appDir, icons) {
  if (!Array.isArray(icons) || !icons.length) return [];
  const entries = [], seen = new Set();
  for (const item of icons) {
    const src = typeof item === 'string' ? item : (typeof item?.icon?.src === 'string' ? item.icon.src : (typeof item?.src === 'string' ? item.src : ''));
    if (!src) continue;
    const key = `${Number.isFinite(item?.side) ? String(item.side) : ''}:${src}`, fullPath = resolve(appDir, src);
    if (!seen.has(key) && existsSync(fullPath)) { seen.add(key); entries.push({ key, src, fullPath }); }
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}

export function customWindowsBaseTag(appDir, exactRef, customPkgs = discoverCustomWindowsPackages(appDir), icons = []) {
  const iconEntries = resolveWindowsIconEntries(appDir, icons);
  if (!exactRef || !iconEntries.length) return null;
  const hash = createHash('sha256').update('windows-custom-base-v2\0').update(String(exactRef)).update('\0');
  for (const pkg of [...customPkgs].sort((a, b) => a.extension.localeCompare(b.extension))) {
    hash.update(pkg.extension).update('\0').update(pkg.className).update('\0').update(readFileSync(pkg.manifestPath)).update('\0');
    const srcRoot = dirname(pkg.root);
    walkRustFiles(srcRoot, (f) => hash.update(f.slice(srcRoot.length)).update('\0').update(readFileSync(f)).update('\0'));
  }
  for (const icon of iconEntries) hash.update(`icon:${icon.key}\0`).update(readFileSync(icon.fullPath)).update('\0');
  return `disposabl-windows-repack-base-${hash.digest('hex').slice(0, 12)}.exe.zst`;
}

export function windowsHelperTag(appDir) {
  const engineDir = resolve(appDir, 'scripts/signing-engine');
  if (!existsSync(resolve(engineDir, 'src/bin/disposabl-ios-helper.rs'))) return null;
  const hash = createHash('sha256');
  for (const f of ['Cargo.toml', 'Cargo.lock']) { const p = resolve(engineDir, f); if (existsSync(p)) hash.update(f).update(readFileSync(p)); }
  walkRustFiles(resolve(engineDir, 'src'), (f) => hash.update(f.slice(engineDir.length)).update(readFileSync(f)));
  return `disposabl-ios-helper-windows-x64-${hash.digest('hex').slice(0, 12)}.exe`;
}

export function downloadCachedReleaseAsset(assetName, destPath, env = process.env, releaseTag = SIGNING_ENGINE_RELEASE_TAG) {
  if (!assetName || !env.GH_TOKEN || !env.GITHUB_REPOSITORY) return false;
  const dlDir = mkdtempSync(resolve(tmpdir(), 'win-cache-dl-'));
  try {
    const dl = gh(['release', 'download', releaseTag, '-p', assetName, '-D', dlDir, '-R', env.GITHUB_REPOSITORY, '--clobber'], env);
    const downloaded = resolve(dlDir, assetName);
    if (dl.status === 0 && existsSync(downloaded)) { copyFileSync(downloaded, destPath); return true; }
    return false;
  } finally { rmSync(dlDir, { recursive: true, force: true }); }
}

export function downloadCustomWindowsBase(appDir, exactRef, destExePath, env = process.env, icons = []) {
  const customPkgs = discoverCustomWindowsPackages(appDir), tag = customWindowsBaseTag(appDir, exactRef, customPkgs, icons);
  if (!tag) return null;
  const work = mkdtempSync(resolve(tmpdir(), 'win-custom-base-dl-'));
  try {
    const zstPath = resolve(work, tag);
    if (!downloadCachedReleaseAsset(tag, zstPath, env, cacheReleaseTag(appDir))) return null;
    const dec = spawnSync('zstd', ['-dc', zstPath, '-o', destExePath], { env, encoding: 'utf8' });
    return dec.status === 0 && existsSync(destExePath) ? { tag, extensions: customPkgs.map((p) => p.extension) } : null;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function getReleaseAssets(releaseTag, env = process.env) {
  const r = gh(['release', 'view', releaseTag, '-R', env.GITHUB_REPOSITORY, '--json', 'assets'], env);
  if (r.status !== 0) return null;
  try { const parsed = JSON.parse(r.stdout); return Array.isArray(parsed.assets) ? parsed.assets : []; } catch { return []; }
}

function ensureCacheRelease(releaseTag, env = process.env) {
  const existing = getReleaseAssets(releaseTag, env);
  if (existing !== null) return existing;
  const r = gh(['release', 'create', releaseTag, '-R', env.GITHUB_REPOSITORY, '--title', 'Exact Windows Custom Repack Base Cache',
    '--notes', 'Automated cache of custom Windows EXACT_REPACK_V1 base executables for fast CI repacking.', '--prerelease', '--latest=false'], env);
  if (r.status !== 0) throw new Error(`gh release create ${releaseTag} failed: ${r.stderr}`);
  return [];
}

function pruneOldCustomBases(releaseTag, keepAssetName, env = process.env) {
  const assets = getReleaseAssets(releaseTag, env);
  if (!assets) return;
  const bases = assets.filter((a) => typeof a?.name === 'string' && /^disposabl-windows-repack-base-[a-f0-9]+\.exe\.zst$/.test(a.name))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  const keep = new Set([keepAssetName, ...bases.slice(0, 2).map((a) => a.name)]);
  for (const a of bases) if (!keep.has(a.name)) gh(['release', 'delete-asset', releaseTag, a.name, '-R', env.GITHUB_REPOSITORY, '--yes'], env);
}

const SUPERBASE_MAIN_HEAD = `#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
use std::io::{Read, Seek, SeekFrom};
use std::sync::OnceLock;
const MAGIC: &[u8; 16] = b"EXACT_REPACK_V1\\0";
struct Payload { plan: Vec<u8>, compat: String, hbc: Vec<u8>, app_id: String, title: String, worker: bool, window: [f32; 4], keep_running: bool, surfaces: Vec<(String, usize)>, grants: String }
static PAYLOAD: OnceLock<Payload> = OnceLock::new();
fn read_u64(b: &[u8]) -> u64 { u64::from_le_bytes(b.try_into().expect("u64")) }
fn load_payload() -> Payload {
    let mut f = std::fs::File::open(std::env::current_exe().expect("current_exe")).expect("open executable");
    let total = f.metadata().expect("exe metadata").len();
    assert!(total >= 48, "exact repack: missing trailer");
    f.seek(SeekFrom::End(-48)).expect("seek footer");
    let mut ft = [0u8; 48]; f.read_exact(&mut ft).expect("read footer");
    assert_eq!(&ft[32..48], MAGIC, "exact repack: invalid trailer magic");
    let (pl, cl, hl, ml) = (read_u64(&ft[0..8]), read_u64(&ft[8..16]), read_u64(&ft[16..24]), read_u64(&ft[24..32]));
    let payload_len = pl + cl + hl + ml;
    assert!(total >= payload_len + 48, "exact repack: truncated payload");
    f.seek(SeekFrom::Start(total - 48 - payload_len)).expect("seek payload");
    let (mut plan, mut cb, mut hbc, mut mb) = (vec![0u8; pl as usize], vec![0u8; cl as usize], vec![0u8; hl as usize], vec![0u8; ml as usize]);
    f.read_exact(&mut plan).expect("read plan"); f.read_exact(&mut cb).expect("read compat"); f.read_exact(&mut hbc).expect("read hbc"); f.read_exact(&mut mb).expect("read meta");
    let (compat, meta) = (String::from_utf8(cb).expect("compat utf8"), String::from_utf8(mb).expect("meta utf8"));
    let mut lines = meta.splitn(6, '\\n');
    let app_id = lines.next().unwrap_or("app").to_owned();
    let title = lines.next().unwrap_or(&app_id).to_owned();
    let worker = lines.next().unwrap_or("0") == "1";
    let wp: Vec<&str> = lines.next().unwrap_or("1280,720,0,0,0").split(',').collect();
    let w = |i, d| wp.get(i).and_then(|s| s.parse().ok()).unwrap_or(d);
    let surfaces = lines.next().unwrap_or("").split(',').filter(|s| !s.is_empty()).filter_map(|i| { let (n, a) = i.rsplit_once(':')?; Some((n.to_owned(), a.parse::<usize>().ok()?)) }).collect();
    Payload { plan, compat, hbc, app_id, title, worker, window: [w(0, 1280.0), w(1, 720.0), w(2, 0.0), w(3, 0.0)], keep_running: wp.get(4).copied().unwrap_or("0") == "1", surfaces, grants: lines.next().unwrap_or("").to_owned() }
}
type ExactEmbeddedData = exact_js::Placed<exact_js::Module>;
fn embedded_data() -> ExactEmbeddedData {
    let p = PAYLOAD.get().expect("payload loaded");
    let placement = if p.worker { exact_logic::exact_runner::Placement::Worker } else { exact_logic::exact_runner::Placement::Main };
    let refs: Vec<(&str, usize)> = p.surfaces.iter().map(|(n, a)| (n.as_str(), *a)).collect();
    exact_js::Module::new(p.hbc.clone(), p.app_id.as_str(), p.grants.as_str()).with_canvas_surfaces(refs.as_slice()).placed(placement)
}
exact_logic::configured!(AppData, ExactEmbeddedData, || { ibex2_sqlite::link(); exact_logic::Swappable::off(embedded_data()).named(&PAYLOAD.get().expect("payload loaded").app_id) });
`;
const SUPERBASE_MAIN_TAIL = `fn main() {
    let p = PAYLOAD.get_or_init(load_payload);
    let win = exact_windows::Window { width: p.window[0], height: p.window[1], min_width: p.window[2], min_height: p.window[3], keep_running: p.keep_running };
    std::process::exit(exact_windows::run_baked::<AppData, false>(&p.title, win, &p.plan, &p.compat, exact_painted::Composed { packages: exact_packages(), hatches: None }, exact_windows::Services::default()));
}
`;

export async function buildAndUploadCustomWindowsBase({ appDir, exactDir, exactRef, iconRes, icons = [], peImports, env = process.env }) {
  if (!exactRef || !iconRes || !env.GH_TOKEN || !env.GITHUB_REPOSITORY || env.GITHUB_EVENT_NAME !== 'push') return false;
  const customPkgs = discoverCustomWindowsPackages(appDir), tag = customWindowsBaseTag(appDir, exactRef, customPkgs, icons);
  if (!tag) return false;
  const releaseTag = cacheReleaseTag(appDir);
  if (getReleaseAssets(releaseTag, env)?.some((a) => a?.name === tag)) { console.error(`Custom Windows repack base ${tag} already cached on ${releaseTag}`); return true; }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-custom-win-base-'));
  try {
    const sbDir = resolve(work, 'superbase-windows');
    mkdirSync(resolve(sbDir, 'src'), { recursive: true });
    if (existsSync(resolve(exactDir, 'Cargo.lock'))) copyFileSync(resolve(exactDir, 'Cargo.lock'), resolve(sbDir, 'Cargo.lock'));
    const exactToml = readFileSync(resolve(exactDir, 'Cargo.toml'), 'utf8'), patchStart = exactToml.search(/^\[patch\.crates-io\]\s*$/m);
    let patchBlock = '';
    if (patchStart >= 0) {
      const rest = exactToml.slice(patchStart), next = rest.slice(1).search(/^\[/m);
      patchBlock = (next >= 0 ? rest.slice(0, next + 1) : rest).replace(/path\s*=\s*"([^"]+)"/g, (_, rel) => `path = "${resolve(exactDir, rel)}"`).trim();
    }
    writeFileSync(resolve(sbDir, 'Cargo.toml'), `[workspace]\n\n[package]\nname = "exact-custom-superbase-windows"\nversion = "0.1.0"\nedition = "2021"\nbuild = "build.rs"\n\n[[bin]]\nname = "CustomBase-windows"\npath = "src/main.rs"\n\n[dependencies]\nibex2-sqlite = { path = "${resolve(exactDir, 'vendor/ibex/crates/ibex2-sqlite')}" }\nexact-logic = { path = "${resolve(exactDir, 'logic')}" }\nexact-windows = { path = "${resolve(exactDir, 'host/windows')}" }\nexact-painted = { path = "${resolve(exactDir, 'host/painted')}" }\nexact-js = { path = "${resolve(exactDir, 'js')}" }\n\n[profile.release]\nopt-level = 3\nlto = "thin"\ncodegen-units = 1\nstrip = true\npanic = "abort"\n\n[profile.release.build-override]\nstrip = false\n\n${patchBlock}\n`);
    writeFileSync(resolve(sbDir, 'build.rs'), 'fn main() {\n    println!("cargo:rerun-if-env-changed=EXACT_WINDOWS_ICON_RES");\n    if let Ok(res) = std::env::var("EXACT_WINDOWS_ICON_RES") { if !res.is_empty() { println!("cargo:rustc-link-arg-bins={res}"); } }\n}\n');

    const seen = new Set();
    let pkgsRs = '\n', entriesRs = '';
    const addPkg = (prefix, name, root, className) => {
      if (seen.has(name)) return;
      const modName = prefix + name.replace(/[^a-zA-Z0-9]/g, '_');
      pkgsRs += `#[path = ${JSON.stringify(root)}]\n#[allow(dead_code, missing_docs, unused_imports, clippy::all)]\nmod ${modName};\n`;
      entriesRs += `        exact_painted::package::Entry::of::<${modName}::${className}>(${JSON.stringify(name)}),\n`;
      seen.add(name);
    };
    const exactPkgsDir = resolve(exactDir, 'packages');
    if (existsSync(exactPkgsDir)) for (const name of readdirSync(exactPkgsDir).sort()) {
      const f = resolve(exactPkgsDir, name, 'windows', 'exact.json');
      if (!existsSync(f)) continue;
      const meta = JSON.parse(readFileSync(f, 'utf8'));
      if (meta?.sources?.rust?.[0] && meta?.class) addPkg('exact_package_', name, realpathSync(resolve(exactPkgsDir, name, 'windows', meta.sources.rust[0])), meta.class);
    }
    for (const pkg of customPkgs) addPkg('custom_package_', pkg.extension, pkg.root, pkg.className);
    writeFileSync(resolve(sbDir, 'src/main.rs'), `${SUPERBASE_MAIN_HEAD}${pkgsRs}fn exact_packages() -> Vec<exact_painted::package::Entry> {\n    vec![\n${entriesRs}    ]\n}\n${SUPERBASE_MAIN_TAIL}`);

    const pin = Bun.TOML.parse(await Bun.file(resolve(exactDir, 'rust-toolchain.toml')).text()).toolchain.channel;
    const targetDir = env.CARGO_TARGET_DIR || resolve(sbDir, 'target');
    console.error(`Building custom Windows repack base ${tag} (${customPkgs.length ? customPkgs.map((p) => p.extension).join(', ') : 'icon-keyed base'})...`);
    const built = spawnSync('cargo', [`+${pin}`, 'build', '--release', '--manifest-path', resolve(sbDir, 'Cargo.toml'), '--target', TARGET], {
      cwd: sbDir, env: { ...env, CARGO_TARGET_DIR: targetDir, HERMES_LEAN_SYS_OFFLINE: '1', ...(iconRes ? { EXACT_WINDOWS_ICON_RES: iconRes } : {}) },
      stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 15 * 60 * 1000,
    });
    if (built.error?.code === 'ETIMEDOUT') throw new Error('cargo build for custom Windows repack base timed out after 15m');
    if (built.status !== 0) throw new Error(`cargo build for custom Windows repack base failed (exit ${built.status})`);

    const builtExe = resolve(targetDir, TARGET, 'release', 'CustomBase-windows.exe');
    if (!existsSync(builtExe)) throw new Error(`Missing built custom base executable at ${builtExe}`);
    const bytes = readFileSync(builtExe);
    if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('Custom Windows base missing MZ header');
    if (bytes.toString('ascii', bytes.readUInt32LE(0x3c), bytes.readUInt32LE(0x3c) + 4) !== 'PE\0\0') throw new Error('Custom Windows base missing PE header');
    if (typeof peImports === 'function' && peImports(bytes) === null) throw new Error('Custom Windows base failed PE import verification');

    const zstOut = resolve(work, tag), comp = spawnSync('zstd', ['-T0', '-3', '-f', builtExe, '-o', zstOut], { env, encoding: 'utf8' });
    if (comp.status !== 0 || !existsSync(zstOut)) throw new Error(`zstd compression failed: ${comp.stderr}`);
    ensureCacheRelease(releaseTag, env);
    const up = gh(['release', 'upload', releaseTag, zstOut, '-R', env.GITHUB_REPOSITORY, '--clobber'], env);
    if (up.status !== 0) throw new Error(`gh release upload failed: ${up.stderr}`);
    pruneOldCustomBases(releaseTag, tag, env);
    console.error(`Uploaded custom Windows repack base ${tag} to ${releaseTag}`);
    return true;
  } finally { rmSync(work, { recursive: true, force: true }); }
}
