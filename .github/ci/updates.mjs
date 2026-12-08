// Run from apps/apps on the same runner that will build and seed the native package.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from 'node:crypto';
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reportPublish } from './report-publish.mjs';
import { applySparkleManifest } from './sparkle.mjs';

const keyId = 'ci', channelPattern = /^base-(android|ios|macos|linux)-([1-9][0-9]{0,8})$/, defaultInterval = 900;
const nativePlatforms = new Set(['android', 'ios', 'macos', 'linux', 'windows']);
const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const offlineEntry = `import type { Sources } from './app.contract.d.ts';\n\nexport const grants = '';\nconst sources = {} satisfies Sources;\n\nexport function answer(source: keyof typeof sources): never {\n  throw new Error(\`No app.ts implementation for data source \${source}\`);\n}\n`;

export function ensureAppEntry(dir, manifest) {
  if (manifest.rust?.data !== undefined || manifest.rust?.module?.package || manifest.game || !existsSync(resolve(dir, 'app.contract'))) return false;
  const file = resolve(dir, 'app.ts');
  try { writeFileSync(file, offlineEntry, { flag: 'wx' }); console.log('Generated an offline app.ts for native packaging. Contracts with data sources need an authored app.ts.'); return true; }
  catch (e) { if (e.code !== 'EEXIST') throw e; return lstatSync(file).isFile() && readFileSync(file, 'utf8') === offlineEntry; }
}

const ignored = (p) => /\.md$/i.test(p) || /\.test\.[^/]+$/.test(p) || p === '.gitignore' || p.startsWith('.vscode/');
const webOnly = (p) => p === 'assets/platform-web.js' || /^assets\/landing\/[^/]+\.(?:css|js)$/.test(p) || /\.css$/i.test(p);
const otaDelivered = (p) => /^(?:[^/]+\.(?:ts|contract)|strings\/[^/]+\.json|(?:assets|deck)\/.+)$/.test(p);

function belongsToOtherPlatform(fp, platform) {
  if (!nativePlatforms.has(platform)) return false;
  if (platform !== 'android' && (fp === 'gradle.lockfile' || fp === 'gradle-verification.xml')) return true;
  if (platform !== 'ios' && platform !== 'macos' && fp.startsWith('modules/apple/')) return true;
  for (const o of nativePlatforms) if (o !== platform && (fp.startsWith(`${o}/`) || fp.startsWith(`modules/${o}/`))) return true;
  return false;
}

function normalizeNativeManifest(raw, platform) {
  try {
    const m = JSON.parse(raw);
    if (!m || typeof m !== 'object') return raw;
    const { deploy: _, ...norm } = m;
    if (norm.host && typeof norm.host === 'object') {
      norm.host = nativePlatforms.has(platform) ? (norm.host[platform] !== undefined ? { [platform]: norm.host[platform] } : {}) : (({ web: _w, ...r }) => r)(norm.host);
    }
    return JSON.stringify(norm);
  } catch { return raw; }
}

function launcherIconPaths(manifest, platform) {
  const paths = new Set(), add = (s) => { if (typeof s === 'string' && s) paths.add(s.replace(/^\.?\//, '')); };
  for (const list of [manifest?.icons, manifest?.color_scheme_dark?.icons, ...(manifest?.alternate_icons ?? []).map(a => a?.icons)]) for (const icon of list ?? []) add(icon?.src);
  const launch = platform === 'android' ? manifest?.host?.android?.launchImage : manifest?.host?.ios?.launchImage;
  add(launch?.src); add(launch?.color_scheme_dark?.src);
  return paths;
}

export function appInputs(env, _exactRef, { dir = process.cwd(), generatedEntry = false, platform } = {}) {
  const rows = execFileSync('git', ['ls-tree', '-rz', 'HEAD', '--', '.'], { cwd: dir, env, encoding: 'utf8' }).split('\0').filter(Boolean);
  const pathOf = (row) => row.slice(row.indexOf('\t') + 1), isNative = nativePlatforms.has(platform);
  let manifest = null, manifestRaw = null;
  if (rows.some((r) => pathOf(r) === 'app.json')) {
    try { manifestRaw = execFileSync('git', ['show', 'HEAD:./app.json'], { cwd: dir, env, encoding: 'utf8' }); manifest = JSON.parse(manifestRaw); } catch {}
  }
  const iconPaths = launcherIconPaths(manifest, platform), sources = [], iconRows = [];
  for (const row of rows) {
    const fp = pathOf(row);
    if (ignored(fp) || (isNative && (webOnly(fp) || belongsToOtherPlatform(fp, platform)))) continue;
    if (iconPaths.has(fp)) iconRows.push(row);
    sources.push(fp === 'app.json' && manifestRaw !== null ? `app.json\t${sha256(normalizeNativeManifest(manifestRaw, platform))}` : row);
  }
  const fpInputs = [sources, ...(generatedEntry && !rows.some((r) => pathOf(r) === 'app.ts') ? [['app.ts', sha256(offlineEntry)]] : [])];
  return {
    native: sources.filter((r) => { const fp = r.startsWith('app.json\t') ? 'app.json' : pathOf(r); return iconPaths.has(fp) || !otaDelivered(fp); }),
    fingerprint: sha256(JSON.stringify(fpInputs)),
    binaryTag: manifest ? sha256(JSON.stringify([manifest.version ?? '', iconRows])).slice(0, 12) : null,
  };
}

export const signerScope = (env, platform) => [env.GITHUB_REPOSITORY, platform, env.CONVEX_ORIGIN, env.CONVEX_SITE_ORIGIN, ...(platform === 'ios' ? ['xcode-asset-catalog'] : [])];
export const isGameManifest = (manifest) => manifest?.game !== undefined && manifest?.game !== null;
export const releaseDelivery = (deploy, platform, publicKey) => ({ activate: 'immediate', ...deploy, store: { ...deploy?.store, [platform]: 'A' }, signing: { key: keyId, keys: { [keyId]: publicKey } } });

export function normalizeGameStore(manifest) {
  const store = manifest?.deploy?.store;
  if (!store || typeof store !== 'object') return false;
  let changed = false;
  for (const [p, level] of Object.entries(store)) if (level !== '0') { store[p] = '0'; changed = true; }
  return changed;
}

export function updateSigner(seed, scope, canonicalBytes) {
  const secret = Buffer.from(seed ?? '', 'base64');
  if (secret.length !== 32 || secret.toString('base64') !== seed) { secret.fill(0); throw Error('Set EXACT_UPDATE_SEED to a base64-encoded 32-byte key'); }
  const bytes = Buffer.from(hkdfSync('sha256', secret, JSON.stringify(scope), 'exact-ci-updates-v1', 32));
  secret.fill(0);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes]);
  const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  bytes.fill(0); der.fill(0);
  return {
    keyId, publicKey: createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
    signBytes: (msg) => sign(null, msg, privateKey), sign: (head) => ({ keyId, ed25519: sign(null, canonicalBytes(head), privateKey).toString('base64') }),
  };
}

export function latestChannel(names, platform) {
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || (n !== 'blobs' && !channelPattern.test(n)))) throw Error('Unexpected listing in the dedicated CI update origin');
  return Math.max(0, ...names.map((n) => channelPattern.exec(n)).filter((m) => m?.[1] === platform).map((m) => Number(m[2])));
}

export function preparePublisher(env) {
  const pin = /^channel\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"/m.exec(readFileSync(resolve(env.EXACT, 'rust-toolchain.toml'), 'utf8'))?.[1];
  if (!pin) throw Error('Missing pinned Rust toolchain');
  try { execFileSync('rustc', [`+${pin}`, '--version'], { env, stdio: 'ignore' }); execFileSync('cargo', [`+${pin}`, '--version'], { env, stdio: 'ignore' }); }
  catch {
    try { execFileSync('rustup', ['toolchain', 'uninstall', pin], { env, stdio: 'ignore' }); } catch {}
    execFileSync('rustup', ['toolchain', 'install', pin, '--profile', 'minimal', '--component', 'rustc', '--component', 'cargo'], { env, stdio: 'inherit' });
  }
  const host = /^host: (\S+)$/m.exec(execFileSync('rustc', [`+${pin}`, '-vV'], { env, encoding: 'utf8' }))?.[1];
  if (!host) throw Error('Cannot determine Rust host target');
  execFileSync('cargo', [`+${pin}`, 'run', '--locked', '--manifest-path', resolve(env.EXACT, 'vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml'), '--', '--target', host], { env, cwd: env.EXACT, stdio: 'inherit' });
}

export function cachedPublisherTools(env) {
  const root = resolve(env.HOME, '.cache/exact/ota-tools', env.EXACT_REF), tools = { graph: resolve(root, 'exact-bake'), typescript: resolve(root, 'exact-js-bake') };
  try { for (const f of Object.values(tools)) accessSync(f, constants.X_OK); return tools; }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

export async function deliver({ origin, sdk, app, platform, channel, signer, env, fingerprint, binaryTag = null, seed, beforePublish }) {
  const builds = seed ? sdk.readBuilds(app, env).filter((b) => b.trust === 'production' && b.compat.inputs.platform === platform && b.compat.inputs.keys?.[keyId] === signer.publicKey && b.compat.inputs.store?.L === 'A') : [];
  if (seed && builds.length !== 1) throw Error('Expected exactly one matching production build receipt');
  let found;
  try { found = await sdk.streams(origin, app, channel, { platforms: [platform], builds }); }
  catch (err) {
    if (!String(err.message).includes('the head is missing with authenticated release history')) throw err;
    if (!seed) return 'retry';
    found = await sdk.streams(origin, app, channel, { deploying: true, platforms: [platform], builds });
  }
  if (found.length !== 1 || found[0].platform !== platform || found[0].cohort.compat.inputs.keys?.[keyId] !== signer.publicKey ||
      found[0].cohort.compat.inputs.store?.L !== 'A' || (seed && (found[0].head || found[0].stream.compatibilityId !== builds[0].compat.id)) || (!seed && !found[0].head)) {
    throw Error('Expected one authenticated CI stream or the exact new production receipt');
  }
  if (!found[0].cohort.binaryInputs) throw Error('Update stream lacks signed native input evidence');

  const srcTag = fingerprint.slice(0, 32), releaseSuffix = binaryTag ? `-bin-${binaryTag}-src-${srcTag}` : `-src-${srcTag}`;
  if (!seed) {
    const { metadata } = JSON.parse((await sdk.readBinaryInputFile(origin, found[0].cohort)).bytes), deploy = app.manifest.deploy;
    if (metadata.delivery?.activate !== deploy.activate || (metadata.delivery?.checkInterval ?? defaultInterval) !== (deploy.check?.interval ?? defaultInterval)) {
      console.log(platform, 'update requires a new binary for the configured activation and check interval'); return 'native';
    }
    const binMatch = binaryTag && /-bin-([a-f0-9]{12})-src-/.exec(found[0].head.release ?? '');
    if (binMatch && binMatch[1] !== binaryTag) { console.log(platform, 'update requires a new binary for changed version or launcher icons'); return 'native'; }
    const rel = found[0].head.release ?? '', legacy = binaryTag ? `-bin-${binaryTag}-src-${fingerprint}` : `-src-${fingerprint}`;
    if (rel.endsWith(releaseSuffix) || rel.endsWith(legacy) || (!binaryTag && rel.endsWith(`-src-${fingerprint}`))) { console.log(platform, 'already serves this source and update policy'); return 'current'; }
    if (env.EXACT_OTA_TOOLS_READY !== '1') return 'tools';
  }

  const candidateApp = Object.create(app, { dir: { value: app.dir, enumerable: true }, workspace: { value: app.workspace, enumerable: true } });
  mkdirSync(app.target, { recursive: true });
  const tools = sdk.cachedPublisherTools(env);
  if (!tools) await sdk.preparePublisher(env);
  const [candidate] = await sdk.streamCandidates(candidateApp, origin, found, env, { tools });
  if (candidate.note) throw Error(candidate.note);
  if (candidate.reason && !candidate.needsBinary) throw Error(candidate.reason);

  const filterPending = (list) => (env.EXACT_REPACK_NO_RUST === '1' && !existsSync(resolve(app.dir, 'Cargo.lock'))) ? list.filter((p) => p !== 'app/.exact/shells/Cargo.lock') : list;
  let incompatible = candidate.needsBinary;
  if (!candidate.reason) {
    const checked = sdk.classifyArtifacts(candidate.build, candidate.row.receipt, { id: keyId, public: signer.publicKey });
    if (!checked.bundle && (!checked.missing.length || checked.missing.some((r) => !checked.needsBinary?.includes(r)))) throw Error(checked.missing.join('; ') || 'Candidate lacks an admissible bundle');
    incompatible = !checked.bundle || filterPending(candidate.build.pendingInputs).length > 0;
  }
  if (incompatible) {
    const reason = candidate.reason ?? (filterPending(candidate.build?.pendingInputs ?? []).join(', ') || 'incompatible update bundle');
    if (seed) throw Error('New production binary rejected its seed bundle: ' + reason);
    console.log(platform, 'update requires native inputs:', reason); return 'native';
  }
  await beforePublish?.();
  const result = await sdk.publishStream({ origin, ...candidate, app, signer, release: `${sdk.defaultRelease(env.GITHUB_SHA)}${releaseSuffix}`, snapshot: { id: env.GITHUB_SHA, commit: env.GITHUB_SHA, dirty: false }, opts: {}, log: console.log });
  if (!['current', 'published'].includes(result.action)) throw Error('Unexpected publisher result');
  console.log(platform, result.action, 'sequence', result.seq);
  return result.action;
}

async function main() {
  const [phase, platform, ...extra] = process.argv.slice(2);
  if ((!['plan', 'seed'].includes(phase) || extra.length) && !(phase === 'configure' && extra.length === 1)) throw Error('Expected plan|seed <platform> or configure <platform> <channel>');
  if (!['android', 'ios', 'macos', 'linux'].includes(platform)) throw Error('Expected platform android|ios|macos|linux');
  const seed = process.env.EXACT_UPDATE_SEED, publishKey = process.env.DISPOSABL_PUBLISH_KEY;
  delete process.env.DISPOSABL_PUBLISH_KEY; delete process.env.EXACT_UPDATE_SEED;
  const env = process.env, { EXACT, EXACT_REF, CONVEX_ORIGIN, CONVEX_SITE_ORIGIN, GITHUB_REPOSITORY, GITHUB_SHA } = env;
  if (!EXACT || !/^[a-f0-9]{40}$/.test(EXACT_REF) || !/^[a-f0-9]{40}$/.test(GITHUB_SHA) || !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY) ||
      !/^wss:\/\/[a-z0-9.-]+$/.test(CONVEX_ORIGIN) || !/^https:\/\/[a-z0-9.-]+$/.test(CONVEX_SITE_ORIGIN)) throw Error('Missing pinned SDK, commit, repository or Convex origins');
  if (execFileSync('git', ['rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim() !== GITHUB_SHA) throw Error('Update source does not match GITHUB_SHA');
  if (phase === 'plan' && platform === 'macos' && env.EXACT_OTA_TOOLS_READY === '1' && env.EXACT_APPLE_COMPAT_READY !== '1') {
    execFileSync('python3', [fileURLToPath(new URL('./apple-linux-compat.py', import.meta.url)), EXACT, platform], { env, stdio: 'inherit' });
  }
  const manifest = JSON.parse(readFileSync('app.json', 'utf8'));
  if (!/^\d+(?:\.\d+){1,2}$/.test(manifest.version)) throw Error('Set a numeric version in app.json');
  if (isGameManifest(manifest)) {
    if (phase === 'seed') { console.log(platform, 'game takes no over-the-air updates; skipping seed'); return; }
    if (normalizeGameStore(manifest)) writeFileSync('app.json', JSON.stringify(manifest, null, 2) + '\n');
    if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_GAME_APP=1\n`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
    console.log(platform, 'game builds as a native binary (OTA unsupported)'); return;
  }

  const inputs = appInputs(env, EXACT_REF, { generatedEntry: ensureAppEntry(process.cwd(), manifest), platform });
  const [appApi, publisher, { openOrigin, appdropOrigin }, { canonicalBytes }] = await Promise.all(['app', 'publisher', 'origin', 'deploy-signing'].map((n) => import(resolve(EXACT, 'scripts', `${n}.mjs`))));
  const signer = updateSigner(seed, signerScope(env, platform), canonicalBytes);
  manifest.deploy = releaseDelivery(manifest.deploy, platform, signer.publicKey);
  if (platform === 'macos' && existsSync(resolve('macos/modules/Updates.swift'))) applySparkleManifest(manifest, { seed, repository: GITHUB_REPOSITORY, siteOrigin: CONVEX_SITE_ORIGIN });
  const origin = openOrigin(appdropOrigin(manifest)).useSigner(signer), candidateEnv = { ...env, EXACT_UPDATE_TRUST: 'production', EXACT_VERSION: manifest.version };
  const configure = (ch) => { manifest.deploy.channel = ch; manifest.deploy.channels = { [ch]: 'appdrop' }; return JSON.stringify(manifest, null, 2) + '\n'; };
  const run = (ch, beforePublish) => {
    const appleBatch = resolve(EXACT, 'kernel/build/apple-batch.mjs');
    if (phase === 'plan' && ['ios', 'macos'].includes(platform) && env.EXACT_OTA_TOOLS_READY === '1' && env.EXACT_APPLE_COMPAT_READY !== '1' && existsSync(appleBatch)) execFileSync(process.execPath, ['--no-env-file', appleBatch], { env: candidateEnv, stdio: 'inherit' });
    if (existsSync(resolve('scripts/locales.mjs'))) execFileSync(process.execPath, ['--no-env-file', resolve('scripts/locales.mjs')], { env: candidateEnv, stdio: 'inherit' });
    return deliver({ origin, sdk: { ...appApi, ...publisher, preparePublisher, cachedPublisherTools }, app: appApi.resolveApp(process.cwd()), platform, channel: ch, signer, env: candidateEnv, fingerprint: inputs.fingerprint, binaryTag: inputs.binaryTag, seed: phase === 'seed', beforePublish });
  };

  if (phase === 'configure') {
    const ch = extra[0];
    if (channelPattern.exec(ch ?? '')?.[1] !== platform) throw Error(`Invalid CI update channel for ${platform}: ${ch}`);
    writeFileSync('app.json', configure(ch));
    if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_CHANNEL=${ch}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_UPDATE_GENESIS=1\n`);
    console.log(platform, 'configured native base', ch); return;
  }
  if (phase === 'seed') {
    const ch = env.EXACT_UPDATE_CHANNEL;
    if (channelPattern.exec(ch ?? '')?.[1] !== platform || readFileSync('app.json', 'utf8') !== configure(ch)) throw Error('Seed requires the native build’s configured manifest and channel');
    await run(ch); return;
  }

  const latest = latestChannel(await origin.list('.exact'), platform);
  let retry = false;
  if (latest) {
    const ch = `base-${platform}-${latest}`;
    writeFileSync('app.json', configure(ch));
    const outcome = await run(ch, async () => {
      appendFileSync(env.GITHUB_OUTPUT, 'mode=update\n');
      await reportPublish(platform, { status: 'updating', mode: 'update', key: publishKey }).catch((e) => console.warn('::warning::' + e.message));
    });
    if (outcome === 'tools') { appendFileSync(env.GITHUB_OUTPUT, 'tools=true\nnative=false\n'); return; }
    retry = outcome === 'retry';
    if (outcome !== 'native' && !retry) { appendFileSync(env.GITHUB_OUTPUT, `tools=false\nnative=false\n${outcome === 'current' ? 'mode=current\n' : ''}`); return; }
  }
  const ch = `base-${platform}-${retry ? latest : latest + 1}`;
  if (!channelPattern.test(ch)) throw Error('CI update channel number exhausted');
  writeFileSync('app.json', configure(ch));
  appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_CHANNEL=${ch}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_UPDATE_GENESIS=1\n`);
  appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
  console.log(platform, 'requires a native base', ch);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
