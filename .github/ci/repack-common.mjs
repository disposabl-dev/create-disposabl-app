import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, cpSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export class RepackRefused extends Error { constructor(why) { super(`repack refused: ${why}`); } }
export const refuse = (why) => { throw new RepackRefused(why); };
export const REPACK_TRAILER_MAGIC = Buffer.from('EXACT_REPACK_V1\0', 'ascii');
export const isTransientError = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;
export const requiredEnv = (name, pattern) => { const v = process.env[name]; if (!v || (pattern && !pattern.test(v))) throw new Error(`Missing or invalid ${name}`); return v; };
export const sha256Stream = async (p) => { const h = createHash('sha256'); for await (const c of createReadStream(p)) h.update(c); return h.digest('hex'); };
export const copyAppTrees = (appDir, destDir, trees = ['assets', 'deck']) => { for (const t of trees) if (existsSync(resolve(appDir, t))) cpSync(resolve(appDir, t), resolve(destDir, t), { recursive: true }); };
export const writeReceipt = async (opts) => (await import(new URL('./repack-receipt.mjs', import.meta.url).href)).writeRepackBuildReceipt(opts);
export const runRepackMain = async (fn) => { try { await fn(); } catch (e) { console.error(e instanceof RepackRefused ? e.message : (e.stack ?? String(e))); process.exit(e instanceof RepackRefused ? 3 : 1); } };

export const parseRepackArgs = (argv, valueFlags) => {
  const s = new Set(valueFlags);
  return { at: (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null), appArg: argv.find((a, i) => !a.startsWith('--') && !s.has(argv[i - 1])) };
};
export const exec = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args[0] ?? ''} failed:\n${r.stderr || r.stdout || ''}`.trim());
  return r;
};
export const makeTimer = () => {
  const t0 = Date.now(), times = {};
  return { mark: (k) => { times[k] = ((Date.now() - t0) / 1000).toFixed(2); }, summary: () => Object.entries(times).map(([k, v]) => `${k}=${v}s`).join(', ') };
};
export const checkBaseRefusals = (app, gpuModules, label) => {
  if (app.manifest.game) refuse('a game builds in full');
  if (app.hasGpu || gpuModules(app.manifest).length) refuse(`GPU crates require a full ${label} build`);
  if (existsSync(resolve(app.dir, 'data/Cargo.toml'))) refuse(`a Rust data crate requires a full ${label} build`);
};
export const runBeforeBuild = (app) => {
  if (process.env.EXACT_SKIP_BEFORE_BUILD === '1' || !app.manifest?.before_build?.length) return;
  const [cmd, ...a] = app.manifest.before_build;
  const r = spawnSync(cmd, a, { cwd: app.dir, env: process.env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`before_build failed: ${r.stderr || r.stdout}`);
};

export function appendRepackTrailer(basePath, destPath, { plan, compat, hbc, meta }, { chmod, verifyPe = false } = {}) {
  const base = readFileSync(basePath);
  if (verifyPe && (base.length < 0x40 || base[0] !== 0x4d || base[1] !== 0x5a)) throw new Error(`Base Windows executable missing MZ header: ${basePath}`);
  const footer = Buffer.alloc(48);
  [plan, compat, hbc, meta].forEach((b, i) => footer.writeBigUInt64LE(BigInt(b.length), i * 8));
  REPACK_TRAILER_MAGIC.copy(footer, 32);
  writeFileSync(destPath, Buffer.concat([base, plan, compat, hbc, meta, footer]));
  if (chmod !== undefined) chmodSync(destPath, chmod);
}

export const buildRepackMeta = (app, compat, modMeta, windowSpec = '1280,720,0,0,0') => Buffer.from([
  modMeta.appId ?? app.id, app.displayName ?? app.id, compat.inputs?.typescriptPlacement === 'worker' ? '1' : '0',
  windowSpec, Object.entries(modMeta.surfaces ?? {}).map(([k, v]) => `${k}:${Number(v) || 0}`).join(','), modMeta.grants ?? '',
].map(String).join('\n'), 'utf8');

export function findUnsupportedBaseExtensions(packagesRs, extPaths) {
  if (!packagesRs || /vec!\[\s*\]/.test(packagesRs)) return [];
  const extFile = extPaths.find((p) => existsSync(p)), baseExts = new Set(extFile ? JSON.parse(readFileSync(extFile, 'utf8')) : []);
  const needed = [...packagesRs.matchAll(/Entry::of::<[^>]+>\("([^"]+)"\)/g)].map((m) => m[1]);
  return needed.length ? needed.filter((ext) => !baseExts.has(ext)) : ['unknown'];
}

export function bakeDesktop({ bakeBin, exactDir, appDir, os, target, bakeOut, extPaths, label }) {
  mkdirSync(bakeOut, { recursive: true });
  const bakeEnv = { ...process.env, EXACT_UPDATE_TRUST: process.env.EXACT_UPDATE_TRUST ?? 'production' };
  exec(bakeBin, [appDir, '--cargo', os, target, bakeOut], { cwd: exactDir, env: bakeEnv, maxBuffer: 32 * 1024 * 1024 });
  const opt = (f) => (existsSync(resolve(bakeOut, f)) ? readFileSync(resolve(bakeOut, f), 'utf8') : '');
  const unsupported = findUnsupportedBaseExtensions(opt('packages.rs'), extPaths), hatches = opt('hatches.rs'), mod = opt('module.rs');
  if (hatches && !hatches.includes('None')) refuse(`custom ${label} hatches require a full build`);
  if (mod.includes('pub const PRELOAD') || mod.includes('exact_native_shim')) refuse(`preloads or native module shims require a full ${label} build`);
  return {
    bakeEnv, unsupported,
    readOutputs: () => {
      const compatBytes = readFileSync(resolve(bakeOut, 'compat.json'));
      return { plan: readFileSync(resolve(bakeOut, 'app.plan')), compatBytes, compat: JSON.parse(compatBytes.toString('utf8')), hbc: existsSync(resolve(bakeOut, 'app.hbc')) ? readFileSync(resolve(bakeOut, 'app.hbc')) : refuse('bake produced no app.hbc'), modMeta: JSON.parse(readFileSync(resolve(bakeOut, 'app.module.json'), 'utf8')) };
    },
  };
}

const retryable = new Set([408, 429, 500, 502, 503, 504]);
export async function fetchWithRetry(url, init, { attempts = 3, timeoutMs = 45_000, label = 'Request' } = {}) {
  const base = Number.isFinite(Number(process.env.CI_RETRY_DELAY_MS)) ? Math.max(0, Number(process.env.CI_RETRY_DELAY_MS)) : 1500;
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (!retryable.has(res.status) || i >= attempts) return res;
      console.warn(`${label} returned HTTP ${res.status} (attempt ${i}/${attempts}); retrying in ${base * i}ms...`);
    } catch (e) {
      if (!isTransientError(e) || i >= attempts) throw e;
      console.warn(`${label} failed (${e?.name || 'network error'}, attempt ${i}/${attempts}); retrying in ${base * i}ms...`);
    }
    await Bun.sleep(base * i);
  }
}

export async function oidcPost(endpoint, body, label) {
  const oidcUrl = new URL(requiredEnv('ACTIONS_ID_TOKEN_REQUEST_URL'));
  oidcUrl.searchParams.set('audience', endpoint);
  const oidcRes = await fetchWithRetry(oidcUrl, { headers: { Authorization: `Bearer ${requiredEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN')}` }, redirect: 'error' }, { timeoutMs: 30_000, label: 'GitHub OIDC token' });
  if (!oidcRes.ok) throw new Error('GitHub OIDC token request failed');
  const oidc = await oidcRes.json();
  if (typeof oidc.value !== 'string' || !oidc.value) throw new Error('GitHub OIDC response missing token');
  return fetchWithRetry(endpoint, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${oidc.value}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { timeoutMs: 30_000, label });
}

export async function oidcHandoff(endpoint, body, { label, mismatchCode, findNewer, onSuperseded, errPrefix, maxMsg = 240 }) {
  const res = await oidcPost(endpoint, body, label);
  if (res.ok) return res.json();
  const data = await res.json().catch(() => null), msg = typeof data?.message === 'string' ? data.message.replace(/[\r\n]/g, ' ').slice(0, maxMsg) : '';
  if (res.status === 409 && data?.code !== mismatchCode && (data?.status === 'superseded' || /^The binary does not match this app.s latest native deployment\.?$/i.test(msg))) {
    const newer = findNewer();
    if (newer !== null) return onSuperseded(newer);
  }
  throw new Error(`${errPrefix} (HTTP ${res.status})${msg ? `: ${msg}` : ''}`);
}

export async function downloadVerifiedGhAsset(ghArgs, destPath, expectedDigest, fetchErr, digestErr) {
  const fd = openSync(destPath, 'wx', 0o600);
  try {
    const r = spawnSync('gh', ghArgs, { stdio: ['ignore', fd, 'inherit'] });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(fetchErr);
  } finally { closeSync(fd); }
  if (`sha256:${await sha256Stream(destPath)}` !== expectedDigest) throw new Error(digestErr);
}
