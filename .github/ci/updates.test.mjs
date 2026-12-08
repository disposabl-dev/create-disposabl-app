import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { appInputs, deliver, ensureAppEntry, isGameManifest, latestChannel, normalizeGameStore, releaseDelivery, signerScope, updateSigner } from './updates.mjs';
import { extractWindowsFingerprint, findMatchingWindowsRelease, windowsFingerprint } from './windows-deploy.mjs';

const key = Buffer.alloc(32, 9).toString('base64'), SHA = 'a'.repeat(40), PLATFORMS = ['android', 'ios', 'macos', 'linux', 'windows'];
const canonical = h => Buffer.from(JSON.stringify(h)), signer = updateSigner(key, ['fixture', 'ios'], canonical);
const baseEnv = { ...process.env, GITHUB_REPOSITORY: 'owner/repo', CONVEX_ORIGIN: 'wss://example.invalid', CONVEX_SITE_ORIGIN: 'https://example.invalid' };
const tmpDir = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const writeRel = (r, rel, b) => { const f = join(r, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); };
function gitRepo(t, prefix, sub = '') {
  const dir = tmpDir(t, prefix), appDir = sub ? join(dir, sub) : dir;
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
  git('init', '--quiet');
  return { dir, appDir, git, write: (rel, b) => writeRel(appDir, rel, b), commit: m => { git('add', '-A'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', m); } };
}
function fixture(platform, seed = false) {
  const channel = `base-${platform}-1`, fingerprint = 'a'.repeat(64);
  const deploy = releaseDelivery({ store: { web: '0', ios: '0', macos: '0' } }, platform, signer.publicKey);
  const app = { dir: '.', workspace: '.', target: '.', manifest: { deploy } }, evidence = d => ({ bytes: Buffer.from(JSON.stringify({ metadata: { delivery: d } })) });
  const compat = { id: 'cohort', inputs: { platform, keys: { ci: signer.publicKey }, store: { L: 'A' } } };
  const build = { trust: 'production', compat, pendingInputs: [] }, cohort = { compat, binaryInputs: { sha256: 'evidence' } };
  const found = [{ stream: { channel, compatibilityId: compat.id }, platform, cohort, head: seed ? null : { release: 'earlier' } }];
  const candidate = { build, row: { platform, channel, compatibilityId: compat.id, receipt: cohort } };
  let publishes = 0, bakes = 0, preparations = 0;
  const sdk = {
    preparePublisher: () => { preparations++; }, cachedPublisherTools: () => null, readBuilds: () => [build],
    streams: async (_o, _a, w, opts) => { assert.equal(w, channel); assert.deepEqual(opts.platforms, [platform]); assert.equal(opts.builds.length, seed ? 1 : 0); return found; },
    readBinaryInputFile: async () => evidence({ activate: deploy.activate }), streamCandidates: async () => { bakes++; return [candidate]; },
    classifyArtifacts: () => ({ bundle: true }), defaultRelease: () => 'fixture',
    publishStream: async a => { publishes++; assert.equal(a.release, 'fixture-src-' + fingerprint.slice(0, 32)); return { action: 'published', seq: 1 }; },
  };
  return { sdk, found, build, candidate, evidence, counts: () => [bakes, publishes], preparations: () => preparations,
    run: (beforePublish, toolsReady = '1', extra = {}) => deliver({ sdk, app, origin: {}, platform, channel, signer, fingerprint, seed, beforePublish, env: { GITHUB_SHA: SHA, EXACT_OTA_TOOLS_READY: toolsReady }, ...extra }) };
}

test('scope controls the Ed25519 key and directory parsing fails closed', () => {
  const head = { seq: 2 }, pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(signer.publicKey, 'base64')]), format: 'der', type: 'spki' });
  assert(verify(null, canonical(head), pub, Buffer.from(signer.sign(head).ed25519, 'base64')));
  assert.equal(updateSigner(key, ['fixture', 'ios'], canonical).publicKey, signer.publicKey);
  assert.notEqual(updateSigner(key, ['fixture', 'android'], canonical).publicKey, signer.publicKey);
  assert.throws(() => updateSigner('invalid', [], canonical));
  for (const [arr, p, want] of [[[], 'ios', 0], [['base-ios-2', 'base-ios-10', 'base-android-20', 'base-linux-4', 'blobs'], 'ios', 10], [['base-ios-2', 'base-linux-4', 'base-linux-12', 'blobs'], 'linux', 12]]) assert.equal(latestChannel(arr, p), want);
  for (const names of [null, {}, ['broken'], ['base-0']]) assert.throws(() => latestChannel(names, 'ios'));
});
for (const platform of ['android', 'ios', 'macos', 'linux']) {
  test(platform + ' enables signed foreground updates for an app using starter defaults', () => {
    const r = releaseDelivery({ store: { web: '0', ios: '0', macos: '0', linux: '0', windows: '0' } }, platform, signer.publicKey);
    assert.deepEqual([r.store[platform], r.store.web, r.store.windows, r.activate, r.check, r.signing], ['A', '0', '0', 'immediate', undefined, { key: 'ci', keys: { ci: signer.publicKey } }]);
  });
  test(platform + ' seeds its production receipt and delivers changed compatible content', async () => {
    for (const seed of [true, false]) { const s = fixture(platform, seed); assert.equal(await s.run(), 'published'); assert.deepEqual([s.counts(), s.preparations()], [[1, 1], 1]); }
  });
}
test('an app can supply its own activation and cadence', () => {
  const d = releaseDelivery({ activate: 'app-decides', check: { interval: 240 } }, 'macos', signer.publicKey);
  assert.deepEqual([d.activate, d.check.interval], ['app-decides', 240]);
});
test('OTA reports its start after compatibility is known and before publishing', async () => {
  const s = fixture('android'); let reported = false;
  await s.run(() => { assert.deepEqual(s.counts(), [1, 0]); reported = true; }); assert(reported); assert.deepEqual(s.counts(), [1, 1]);
});
test('same authenticated source skips the bake and still checks native evidence', async () => {
  const s = fixture('ios'); s.found[0].head.release = 'fixture-src-' + 'a'.repeat(64);
  assert.equal(await s.run(() => assert.fail('No update should be reported')), 'current'); assert.deepEqual([s.counts(), s.preparations()], [[0, 0], 0]);
  s.sdk.readBinaryInputFile = async () => { throw Error('corrupt evidence'); }; await assert.rejects(s.run, /corrupt evidence/);
});
test('a signed binary with an older update policy is rebuilt before restoring OTA tools', async () => {
  const s = fixture('macos');
  for (const prev of ['earlier', 'fixture-src-' + 'a'.repeat(64)]) {
    s.found[0].head.release = prev;
    for (const older of [{ activate: 'next-launch' }, { activate: 'immediate', checkInterval: 60 }]) {
      s.sdk.readBinaryInputFile = async () => s.evidence(older);
      assert.equal(await s.run(() => assert.fail('No update should be published'), '0'), 'native'); assert.deepEqual([s.counts(), s.preparations()], [[0, 0], 0]);
    }
  }
});
test('only a proven incompatibility requests a new native base', async () => {
  const s = fixture('android'); s.build.pendingInputs = ['native file'];
  assert.equal(await s.run(), 'native'); assert.deepEqual(s.counts(), [1, 0]);
  s.candidate.reason = 'invalid module'; await assert.rejects(s.run, /invalid module/); assert.deepEqual(s.counts(), [2, 0]);
  s.sdk.streams = async () => { throw Error('invalid signature'); }; await assert.rejects(s.run, /invalid signature/); assert.deepEqual(s.counts(), [2, 0]);
});
test('seed rejects an existing head, a missing receipt, and an incompatible fresh build', async () => {
  const s = fixture('macos', true);
  s.found[0].head = {}; await assert.rejects(s.run, /exact new production receipt/);
  s.found[0].head = null; s.build.pendingInputs = ['unexpected input']; await assert.rejects(s.run, /rejected its seed bundle/);
  s.sdk.readBuilds = () => []; await assert.rejects(s.run, /one matching production build receipt/); assert.deepEqual(s.counts(), [1, 0]);
});
test('an interrupted authenticated seed retries the same base and recovers its receipt', async () => {
  const err = 'the head is missing with authenticated release history; run deploy to recover it';
  const plan = fixture('ios'); plan.sdk.streams = async () => { throw Error(err); }; assert.equal(await plan.run(), 'retry');
  const seed = fixture('ios', true), normal = seed.sdk.streams;
  seed.sdk.streams = async (...a) => { if (!a[3].deploying) throw Error(err); return normal(...a); }; assert.equal(await seed.run(), 'published');
});
test('a changed stream requests cached tools before baking', async () => {
  const s = fixture('ios'); assert.equal(await s.run(undefined, '0'), 'tools'); assert.deepEqual([s.counts(), s.preparations()], [[0, 0], 0]);
});
test('restored publisher tools are passed to Exact without rebuilding', async () => {
  const s = fixture('ios'), cached = { graph: '/cache/exact-bake', typescript: '/cache/exact-js-bake' }, orig = s.sdk.streamCandidates;
  s.sdk.cachedPublisherTools = () => cached; s.sdk.streamCandidates = async (...a) => { assert.deepEqual(a[4], { tools: cached }); return orig(...a); };
  assert.equal(await s.run(), 'published'); assert.equal(s.preparations(), 0);
});
test('an upstream SDK revision never rotates the signing key or forces rebuilds when app sources are unchanged', () => {
  for (const p of PLATFORMS) {
    const a = appInputs(baseEnv, SHA, { platform: p }), b = appInputs(baseEnv, 'b'.repeat(40), { platform: p });
    assert.deepEqual([a.fingerprint, a.binaryTag, a.native], [b.fingerprint, b.binaryTag, b.native]);
    assert.equal(updateSigner(key, signerScope({ ...baseEnv, EXACT_REF: SHA }, p), canonical).publicKey, updateSigner(key, signerScope({ ...baseEnv, EXACT_REF: 'b'.repeat(40) }, p), canonical).publicKey);
  }
  assert.equal(windowsFingerprint(baseEnv, SHA), windowsFingerprint(baseEnv, 'b'.repeat(40)));
});
test('web-only assets, other-platform files, and OTA assets stay off native rebuilds while launcher icons and version bump binaryTag', async t => {
  const { dir, write, commit } = gitRepo(t, 'exact-platform-inputs-');
  const manifest = { id: 'dev.example.app', version: '1.0.0', icons: [{ src: 'assets/icon.png', type: 'image/png', sizes: '1024x1024' }], host: { web: { head: [{ link: { rel: 'stylesheet', href: '/assets/landing/landing.css?v=1' } }] }, ios: { minimumOS: '17.0' }, macos: { minimumOS: '14.0', window: { width: 900, height: 700 } } } };
  const put = (files, msg) => { for (const [f, b] of files) write(f, b); commit(msg); return Object.fromEntries(PLATFORMS.map(p => [p, appInputs(baseEnv, SHA, { dir, platform: p })])); };
  const sameFp = (a, b, ps) => ps.forEach(p => assert.equal(a[p].fingerprint, b[p].fingerprint));
  const base = put([['app.json', JSON.stringify(manifest, null, 2) + '\n'], ['app.contract', 'component App\n  view\n    text "Hi"\n'], ['assets/icon.png', 'png-v1'], ['assets/landing/landing.css', 'body { color: #000; }\n'], ['assets/platform-web.js', 'console.log(1);\n'], ['gradle.lockfile', 'lock-v1\n'], ['macos/modules/Updates.swift', 'let v = 1\n']], 'initial');
  const baseIosKey = updateSigner(key, signerScope(baseEnv, 'ios'), canonical).publicKey;

  manifest.host.web.head[0].link.href = '/assets/landing/landing.css?v=2';
  const afterWeb = put([['app.json', JSON.stringify(manifest, null, 2) + '\n'], ['assets/landing/landing.css', 'body { color: #111; }\n'], ['assets/platform-web.js', 'console.log(2);\n'], ['app.test.contract', 'test "ok"\n'], ['NOTES.md', 'docs\n']], 'web-only');
  for (const p of PLATFORMS) assert.deepEqual([afterWeb[p].fingerprint, afterWeb[p].binaryTag], [base[p].fingerprint, base[p].binaryTag]);

  const afterAsset = put([['assets/convex-dashboard.html', '<html></html>\n']], 'ota asset');
  for (const p of PLATFORMS) { assert.notEqual(afterAsset[p].fingerprint, base[p].fingerprint); assert.deepEqual([afterAsset[p].binaryTag, afterAsset[p].native], [base[p].binaryTag, base[p].native]); }
  assert.equal(updateSigner(key, signerScope(baseEnv, 'ios'), canonical).publicKey, baseIosKey);

  const afterMac = put([['macos/modules/Updates.swift', 'let v = 2\n']], 'mac swift');
  assert.notEqual(afterMac.macos.fingerprint, afterAsset.macos.fingerprint); sameFp(afterMac, afterAsset, ['android', 'ios', 'linux', 'windows']);
  const afterGradle = put([['gradle.lockfile', 'lock-v2\n']], 'gradle');
  assert.notEqual(afterGradle.android.fingerprint, afterMac.android.fingerprint); sameFp(afterGradle, afterMac, ['ios', 'macos', 'linux', 'windows']);
  const afterIcon = put([['assets/icon.png', 'png-v2']], 'icon');
  assert.notEqual(afterIcon.ios.binaryTag, afterGradle.ios.binaryTag); assert.equal(updateSigner(key, signerScope(baseEnv, 'ios'), canonical).publicKey, baseIosKey);

  const mkApp = p => ({ dir: '.', workspace: '.', target: '.', manifest: { deploy: releaseDelivery({}, p, signer.publicKey) } });
  const s = fixture('ios'); s.found[0].head.release = `fixture-bin-${afterGradle.ios.binaryTag}-src-${afterGradle.ios.fingerprint.slice(0, 32)}`;
  assert.equal(await s.run(undefined, '1', { app: mkApp('ios'), fingerprint: afterIcon.ios.fingerprint, binaryTag: afterIcon.ios.binaryTag }), 'native'); assert.deepEqual(s.counts(), [0, 0]);
  const pub = fixture('android'); let publishedRelease = '';
  pub.sdk.defaultRelease = () => 'r-20261208T062821.530Z-2ea8ad2-fa11e8b71f90d58c';
  pub.sdk.publishStream = async a => { publishedRelease = a.release; return { action: 'published', seq: 2 }; };
  assert.equal(await pub.run(undefined, '1', { app: mkApp('android'), fingerprint: afterIcon.android.fingerprint, binaryTag: afterIcon.android.binaryTag }), 'published');
  assert.ok(`${publishedRelease}.json`.length <= 120); assert.match(publishedRelease, /-bin-[a-f0-9]{12}-src-[a-f0-9]{32}$/);
});
test('native planning materializes an offline entry and fingerprints it consistently through seeding', t => {
  const { dir, write, commit } = gitRepo(t, 'exact-offline-entry-'), entry = join(dir, 'app.ts');
  assert.equal(ensureAppEntry(dir, {}), false); write('app.contract', 'component App\n  view\n    text "Offline"\n');
  for (const m of [{ rust: { data: {} } }, { rust: { module: { package: 'game' } } }, { game: {} }]) { assert.equal(ensureAppEntry(dir, m), false); assert.equal(existsSync(entry), false); }
  commit('fixture');
  const orig = appInputs(process.env, SHA, { dir }), inputs = () => appInputs(process.env, SHA, { dir, generatedEntry: ensureAppEntry(dir, {}) }), planned = inputs();
  assert.notEqual(planned.fingerprint, orig.fingerprint); assert.deepEqual(planned.native, orig.native); assert.deepEqual(inputs(), planned);
  assert.match(readFileSync(entry, 'utf8'), /const sources = \{\} satisfies Sources/);
  const authored = 'export const grants = "fs.read app:/";';
  writeFileSync(entry, authored); assert.equal(ensureAppEntry(dir, {}), false); assert.equal(readFileSync(entry, 'utf8'), authored);
});
test('windows fingerprint tracks source + origins and matches published GitHub releases', () => {
  const env = { ...process.env, CONVEX_ORIGIN: 'wss://a.convex.cloud', CONVEX_SITE_ORIGIN: 'https://a.convex.site' };
  const fp1 = windowsFingerprint(env, SHA), fp2 = windowsFingerprint({ ...env, CONVEX_ORIGIN: 'wss://b.convex.cloud' }, SHA);
  assert.match(fp1, /^[a-f0-9]{64}$/); assert.notEqual(fp1, fp2);
  assert.equal(extractWindowsFingerprint(`Release notes\n\nwindows-fingerprint:${fp1}\n`), fp1); assert.equal(extractWindowsFingerprint('No marker here'), null);
  const rel = (draft, tag, url) => ({ draft, prerelease: false, tag_name: tag, body: `Release\nwindows-fingerprint:${fp1}`, assets: [{ name: 'app-windows-x64.zip', browser_download_url: url }] });
  const releases = [rel(true, 'exact-windows-v0.1.0-b3', 'https://example.invalid/draft.zip'), rel(false, 'exact-linux-v0.1.0-b2', 'https://example.invalid/linux.zip'), rel(false, 'exact-windows-v0.1.0-b1', 'https://example.invalid/win.zip')];
  assert.deepEqual(findMatchingWindowsRelease(releases, fp1), { tag: 'exact-windows-v0.1.0-b1', url: 'https://example.invalid/win.zip' });
  assert.equal(findMatchingWindowsRelease(releases, fp2), null);
});
test('game apps plan as native-only without forcing store A and skip seed cleanly', t => {
  assert.deepEqual([isGameManifest({ game: { crate: 'alloy-logic', type: 'Game' } }), isGameManifest({ game: null }), isGameManifest({})], [true, false, false]);
  const clean = { version: '1.2.3', game: { crate: 'alloy-logic' }, deploy: { store: { android: '0', ios: '0' } } }, dirty = { version: '1.2.3', game: { crate: 'alloy-logic' }, deploy: { store: { android: 'A', ios: '0' } } };
  assert.deepEqual([normalizeGameStore(clean), normalizeGameStore(dirty), clean.deploy.store, dirty.deploy.store], [false, true, { android: '0', ios: '0' }, { android: '0', ios: '0' }]);
  const { dir, git, write, commit } = gitRepo(t, 'exact-game-updates-'), initialJson = JSON.stringify({ id: 'dev.disposabl.alloy', version: '0.2.0', game: { crate: 'alloy-logic', type: 'AlloyGame' } }, null, 2) + '\n';
  write('app.json', initialJson); commit('game fixture');
  const ghEnv = join(dir, 'github.env'), ghOut = join(dir, 'github.out'); writeFileSync(ghEnv, ''); writeFileSync(ghOut, '');
  const env = { ...process.env, EXACT: dir, EXACT_REF: SHA, CONVEX_ORIGIN: 'wss://example.convex.cloud', CONVEX_SITE_ORIGIN: 'https://example.convex.site', GITHUB_REPOSITORY: 'disposabl-dev/alloy-game', GITHUB_SHA: git('rev-parse', 'HEAD').trim(), GITHUB_ENV: ghEnv, GITHUB_OUTPUT: ghOut };
  const runU = (...a) => execFileSync(process.execPath, [...(process.versions.bun ? ['--no-env-file'] : []), resolve(fileURLToPath(new URL('./updates.mjs', import.meta.url))), ...a], { cwd: dir, env, encoding: 'utf8' });
  assert.match(runU('plan', 'android'), /android game builds as a native binary/);
  assert.deepEqual([readFileSync(join(dir, 'app.json'), 'utf8'), readFileSync(ghEnv, 'utf8'), readFileSync(ghOut, 'utf8')], [initialJson, 'EXACT_UPDATE_TRUST=production\nEXACT_VERSION=0.2.0\nEXACT_GAME_APP=1\n', 'tools=false\nnative=true\nmode=build\n']);
  assert.match(runU('seed', 'android'), /skipping seed/); assert.equal(readFileSync(join(dir, 'app.json'), 'utf8'), initialJson);
});
test('appInputs reads HEAD:./app.json from nested apps/apps subdirectory for binaryTag and manifest normalization', t => {
  const { appDir, write, commit } = gitRepo(t, 'exact-nested-app-', 'apps/apps');
  const m = { id: 'dev.example.nested', version: '1.1.1', icons: [{ src: 'assets/icon.png', type: 'image/png', sizes: '1024x1024' }], host: { web: { head: [{ link: { rel: 'stylesheet', href: '/assets/landing/landing.css?v=1' } }] }, ios: { minimumOS: '17.0' }, macos: { minimumOS: '14.0' } } };
  write('app.json', JSON.stringify(m, null, 2) + '\n'); write('app.contract', 'component App\n  view\n    text "Hi"\n'); write('assets/icon.png', 'icon-v1'); commit('initial');
  const first = appInputs(baseEnv, SHA, { dir: appDir, platform: 'ios' }); assert.match(first.binaryTag ?? '', /^[a-f0-9]{12}$/);
  m.host.web.head[0].link.href = '/assets/landing/landing.css?v=2'; write('app.json', JSON.stringify(m, null, 2) + '\n'); commit('web-head-only');
  const afterWeb = appInputs(baseEnv, SHA, { dir: appDir, platform: 'ios' }); assert.deepEqual([afterWeb.fingerprint, afterWeb.binaryTag], [first.fingerprint, first.binaryTag]);
  m.version = '1.1.2'; write('app.json', JSON.stringify(m, null, 2) + '\n'); commit('version-bump');
  assert.notEqual(appInputs(baseEnv, SHA, { dir: appDir, platform: 'ios' }).binaryTag, first.binaryTag);
});
test('apple-linux-compat ios-xcode patches only host/apple/build.mjs (and linked-plan when OTA tools ready) while leaving other Apple files pristine', t => {
  const sdk = tmpDir(t, 'exact-apple-compat-'), orig = {
    'host/apple/build.mjs': "export const macTriple = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx`;\n  const macArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';\n  const simulatorArch = \"arm64\";\n    webArgs.push('-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos${targets.macos}`);\n  const swiftArgs = ['build', '-c', swiftWhole ? 'release' : 'debug', ...(scaledJobs ? ['-j', String(scaledJobs)] : []), '--scratch-path', swiftBuildRoot, ...(swiftWhole ? ['-Xlinker', '-dead_strip_dylibs'] : ['-Xswiftc', '-O', ...appleDeadStrip])];\n",
    'host/apple/assets.mjs': "    run('iconutil', ['-c', 'icns', set, '-o', resolve(dir, 'AppIcon.icns')], { stdio: 'ignore' });\n",
    'host/apple/bundle.mjs': "  target: process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'\n",
    'packages/contacts/apple/ContactStore.swift': '    @State private var shown = true\n',
    'scripts/app.mjs': "  if (platform === 'ios') return 'aarch64-apple-ios';\n  // Ask the pinned toolchain\n",
    'scripts/linked-plan.mjs': 'export function appleBakeTool(env, cargoArgs) {\n  return "default";\n}\n',
  };
  const reset = (ks = Object.keys(orig)) => ks.forEach(k => writeRel(sdk, k, orig[k])), read = k => readFileSync(join(sdk, k), 'utf8');
  const pristine = ks => ks.forEach(k => assert.equal(read(k), orig[k])), cleanEnv = { ...process.env }; delete cleanEnv.EXACT_OTA_TOOLS_READY;
  const runC = (mode, ready) => execFileSync('python3', [resolve(fileURLToPath(new URL('./apple-linux-compat.py', import.meta.url))), sdk, mode], { env: ready ? { ...cleanEnv, EXACT_OTA_TOOLS_READY: '1' } : cleanEnv, stdio: 'pipe' });
  const untouched = ['host/apple/assets.mjs', 'host/apple/bundle.mjs', 'packages/contacts/apple/ContactStore.swift'];
  reset(); runC('shared', true); assert.match(read('scripts/app.mjs'), /aarch64-apple-darwin/); assert.match(read('scripts/linked-plan.mjs'), /exact-js-bake/); pristine(['host/apple/build.mjs', ...untouched]);
  reset(['scripts/app.mjs', 'scripts/linked-plan.mjs']); runC('ios-xcode', false);
  const patchedOnce = read('host/apple/build.mjs'); assert.match(patchedOnce, /'-Xlinker', '-dead_strip_dylibs', '-Xswiftc', '-num-threads', '-Xswiftc', '4'/); pristine([...untouched, 'scripts/app.mjs', 'scripts/linked-plan.mjs']);
  runC('ios-xcode', true); assert.equal(read('host/apple/build.mjs'), patchedOnce); assert.match(read('scripts/linked-plan.mjs'), /exact-js-bake/); pristine(untouched);
  reset(['host/apple/build.mjs', 'scripts/linked-plan.mjs']); runC('macos', true);
  assert.doesNotMatch(read('host/apple/build.mjs'), /'-num-threads'/); assert.match(read('host/apple/assets.mjs'), /process\.platform === 'linux'/); assert.match(read('host/apple/bundle.mjs'), /process\.platform === 'linux'/); assert.match(read('scripts/linked-plan.mjs'), /exact-js-bake/);
  const exactSdk = '/home/runner/work/_temp/exact-sdk', sib = '/home/runner/work/disposabl/.exact-wt-disposabl-ios.Ab12Cd/apps/apps/.exact/shells';
  assert.deepEqual([relative(sib, exactSdk), relative(sib, exactSdk)], [relative('/home/runner/work/disposabl/disposabl/apps/apps/.exact/shells', exactSdk), '../../../../../../_temp/exact-sdk']);
});
test('deploy-all.sh preserves errexit in Apple subshells, uses unique sibling worktrees, and restores all Apple compat files', t => {
  const src = readFileSync(resolve(fileURLToPath(new URL('./deploy-all.sh', import.meta.url))), 'utf8');
  assert.doesNotMatch(src, /\)\s*>"\$STATUS_DIR\/(?:ios|macos)\.log"\s*2>&1\s*\|\|/);
  for (const re of [/wait "\$ios_sub" \|\| ios_rc=\$\?/, /wait "\$macos_sub" \|\| macos_rc=\$\?/, /mktemp -d "\$wt_parent\/\.exact-wt-\$\{root_name\}-\$\{plat\}\.XXXXXX"/, /apple-linux-compat\.py" "\$EXACT" shared/, /trap 'restore_apple_sdk; rm -rf "\$apple_sdk_backup"' EXIT/, /Apple platform lane exited with status \$rc/]) assert.match(src, re);
  const dir = tmpDir(t, 'exact-errexit-'), res = join(dir, 'ios.result'), rc = join(dir, 'ios.rc');
  execFileSync('bash', ['-euo', 'pipefail', '-c', `run_fake() { false; echo ok > ${JSON.stringify(res)}; }; ios_rc=0; (set -euo pipefail; run_fake) >/dev/null 2>&1 & ios_sub=$!; wait "$ios_sub" || ios_rc=$?; printf '%s\\n' "$ios_rc" > ${JSON.stringify(rc)}`], { stdio: 'pipe' });
  assert.equal(readFileSync(rc, 'utf8').trim(), '1'); assert.equal(existsSync(res), false);
});
