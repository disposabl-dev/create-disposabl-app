import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { appInputs, deliver, ensureAppEntry, isGameManifest, latestChannel, normalizeGameStore, releaseDelivery, signerScope, updateSigner } from './updates.mjs';
import { extractWindowsFingerprint, findMatchingWindowsRelease, windowsFingerprint } from './windows-deploy.mjs';

const key = Buffer.alloc(32, 9).toString('base64');
const canonical = head => Buffer.from(JSON.stringify(head));
const signer = updateSigner(key, ['fixture', 'ios'], canonical);

test('scope controls the Ed25519 key and directory parsing fails closed', () => {
  const head = { seq: 2 };
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(signer.publicKey, 'base64')]),
    format: 'der', type: 'spki',
  });
  assert(verify(null, canonical(head), publicKey, Buffer.from(signer.sign(head).ed25519, 'base64')));
  assert.equal(updateSigner(key, ['fixture', 'ios'], canonical).publicKey, signer.publicKey);
  assert.notEqual(updateSigner(key, ['fixture', 'android'], canonical).publicKey, signer.publicKey);
  assert.throws(() => updateSigner('invalid', [], canonical));
  assert.equal(latestChannel([], 'ios'), 0);
  assert.equal(latestChannel(['base-ios-2', 'base-ios-10', 'base-android-20', 'base-linux-4', 'blobs'], 'ios'), 10);
  assert.equal(latestChannel(['base-ios-2', 'base-linux-4', 'base-linux-12', 'blobs'], 'linux'), 12);
  for (const names of [null, {}, ['broken'], ['base-0']]) assert.throws(() => latestChannel(names, 'ios'));
});

function fixture(platform, seed = false) {
  const channel = `base-${platform}-1`;
  const fingerprint = 'a'.repeat(64);
  const deploy = releaseDelivery({ store: { web: '0', ios: '0', macos: '0' } }, platform, signer.publicKey);
  const app = { dir: '.', workspace: '.', target: '.', manifest: { deploy } };
  const evidence = delivery => ({ bytes: Buffer.from(JSON.stringify({ metadata: { delivery } })) });
  const compat = { id: 'cohort', inputs: { platform, keys: { ci: signer.publicKey }, store: { L: 'A' } } };
  const build = { trust: 'production', compat, pendingInputs: [] };
  const cohort = { compat, binaryInputs: { sha256: 'evidence' } };
  const stream = { channel, compatibilityId: compat.id };
  const row = { platform, channel, compatibilityId: compat.id, receipt: cohort };
  const found = [{ stream, platform, cohort, head: seed ? null : { release: 'earlier' } }];
  const candidate = { build, row };
  let publishes = 0;
  let bakes = 0;
  let preparations = 0;
  const sdk = {
    preparePublisher: () => { preparations++; },
    cachedPublisherTools: () => null,
    streams: async (_origin, _app, wantedChannel, opts) => {
      assert.equal(wantedChannel, channel);
      assert.deepEqual(opts.platforms, [platform]);
      assert.equal(opts.builds.length, seed ? 1 : 0);
      return found;
    },
    readBuilds: () => [build],
    readBinaryInputFile: async () => evidence({ activate: deploy.activate }),
    streamCandidates: async () => { bakes++; return [candidate]; },
    classifyArtifacts: () => ({ bundle: true }),
    defaultRelease: () => 'fixture',
    publishStream: async args => {
      publishes++;
      assert.equal(args.release, 'fixture-src-' + fingerprint);
      return { action: 'published', seq: 1 };
    },
  };
  return { sdk, found, build, candidate, evidence, counts: () => [bakes, publishes], preparations: () => preparations,
    run: (beforePublish, toolsReady = '1') => deliver({ sdk, app, origin: {}, platform, channel, signer, fingerprint, seed, beforePublish,
      env: { GITHUB_SHA: 'a'.repeat(40), EXACT_OTA_TOOLS_READY: toolsReady } }) };
}

for (const platform of ['android', 'ios', 'macos', 'linux']) {
  test(platform + ' enables signed foreground updates for an app using starter defaults', () => {
    const release = releaseDelivery({ store: { web: '0', ios: '0', macos: '0', linux: '0', windows: '0' } }, platform, signer.publicKey);
    assert.equal(release.store[platform], 'A');
    assert.equal(release.store.web, '0');
    assert.equal(release.store.windows, '0');
    assert.equal(release.activate, 'immediate');
    assert.equal(release.check, undefined);
    assert.deepEqual(release.signing, { key: 'ci', keys: { ci: signer.publicKey } });
  });
  test(platform + ' seeds its production receipt and delivers changed compatible content', async () => {
    for (const seed of [true, false]) {
      const state = fixture(platform, seed);
      assert.equal(await state.run(), 'published');
      assert.deepEqual(state.counts(), [1, 1]);
      assert.equal(state.preparations(), 1);
    }
  });
}

test('an app can supply its own activation and cadence', () => {
  const deploy = releaseDelivery({ activate: 'app-decides', check: { interval: 240 } }, 'macos', signer.publicKey);
  assert.equal(deploy.activate, 'app-decides');
  assert.equal(deploy.check.interval, 240);
});

test('OTA reports its start after compatibility is known and before publishing', async () => {
  const state = fixture('android');
  let reported = false;
  await state.run(() => {
    assert.deepEqual(state.counts(), [1, 0]);
    reported = true;
  });
  assert(reported);
  assert.deepEqual(state.counts(), [1, 1]);
});

test('same authenticated source skips the bake and still checks native evidence', async () => {
  const state = fixture('ios');
  state.found[0].head.release = 'fixture-src-' + 'a'.repeat(64);
  assert.equal(await state.run(() => assert.fail('No update should be reported')), 'current');
  assert.deepEqual(state.counts(), [0, 0]);
  assert.equal(state.preparations(), 0);
  state.sdk.readBinaryInputFile = async () => { throw Error('corrupt evidence'); };
  await assert.rejects(state.run, /corrupt evidence/);
});

test('a signed binary with an older update policy is rebuilt before restoring OTA tools', async () => {
  const state = fixture('macos');
  for (const previous of ['earlier', 'fixture-src-' + 'a'.repeat(64)]) {
    state.found[0].head.release = previous;
    for (const older of [{ activate: 'next-launch' }, { activate: 'immediate', checkInterval: 60 }]) {
      state.sdk.readBinaryInputFile = async () => state.evidence(older);
      assert.equal(await state.run(() => assert.fail('No update should be published'), '0'), 'native');
      assert.deepEqual(state.counts(), [0, 0]);
      assert.equal(state.preparations(), 0);
    }
  }
});

test('only a proven incompatibility requests a new native base', async () => {
  const state = fixture('android');
  state.build.pendingInputs = ['native file'];
  assert.equal(await state.run(), 'native');
  assert.deepEqual(state.counts(), [1, 0]);
  state.candidate.reason = 'invalid module';
  await assert.rejects(state.run, /invalid module/);
  assert.deepEqual(state.counts(), [2, 0]);
  state.sdk.streams = async () => { throw Error('invalid signature'); };
  await assert.rejects(state.run, /invalid signature/);
  assert.deepEqual(state.counts(), [2, 0]);
});

test('seed rejects an existing head, a missing receipt, and an incompatible fresh build', async () => {
  const state = fixture('macos', true);
  state.found[0].head = {};
  await assert.rejects(state.run, /exact new production receipt/);
  state.found[0].head = null;
  state.build.pendingInputs = ['unexpected input'];
  await assert.rejects(state.run, /rejected its seed bundle/);
  state.sdk.readBuilds = () => [];
  await assert.rejects(state.run, /one matching production build receipt/);
  assert.deepEqual(state.counts(), [1, 0]);
});

test('an interrupted authenticated seed retries the same base and recovers its receipt', async () => {
  const plan = fixture('ios');
  plan.sdk.streams = async () => { throw Error('the head is missing with authenticated release history; run deploy to recover it'); };
  assert.equal(await plan.run(), 'retry');
  const seed = fixture('ios', true);
  const normal = seed.sdk.streams;
  seed.sdk.streams = async (...args) => {
    if (!args[3].deploying) throw Error('the head is missing with authenticated release history; run deploy to recover it');
    return normal(...args);
  };
  assert.equal(await seed.run(), 'published');
});

test('a changed stream requests cached tools before baking', async () => {
  const state = fixture('ios');
  const outcome = await state.run(undefined, '0');
  assert.equal(outcome, 'tools');
  assert.deepEqual(state.counts(), [0, 0]);
  assert.equal(state.preparations(), 0);
});

test('restored publisher tools are passed to Exact without rebuilding', async () => {
  const state = fixture('ios');
  const cached = { graph: '/cache/exact-bake', typescript: '/cache/exact-js-bake' };
  state.sdk.cachedPublisherTools = () => cached;
  const candidates = state.sdk.streamCandidates;
  state.sdk.streamCandidates = async (...args) => {
    assert.deepEqual(args[4], { tools: cached });
    return candidates(...args);
  };
  assert.equal(await state.run(), 'published');
  assert.equal(state.preparations(), 0);
});

test('an upstream SDK revision never rotates the signing key or forces rebuilds when app sources are unchanged', () => {
  const env = { ...process.env, GITHUB_REPOSITORY: 'owner/repo', CONVEX_ORIGIN: 'wss://example.invalid', CONVEX_SITE_ORIGIN: 'https://example.invalid' };
  for (const platform of ['android', 'ios', 'macos', 'linux', 'windows']) {
    const first = appInputs(env, 'a'.repeat(40), { platform });
    const second = appInputs(env, 'b'.repeat(40), { platform });
    assert.equal(first.fingerprint, second.fingerprint);
    assert.equal(first.binaryTag, second.binaryTag);
    assert.deepEqual(first.native, second.native);
    assert.equal(updateSigner(key, signerScope({ ...env, EXACT_REF: 'a'.repeat(40) }, platform), canonical).publicKey,
      updateSigner(key, signerScope({ ...env, EXACT_REF: 'b'.repeat(40) }, platform), canonical).publicKey);
  }
  assert.equal(windowsFingerprint(env, 'a'.repeat(40)), windowsFingerprint(env, 'b'.repeat(40)));
});

test('web-only assets, other-platform files, and OTA assets stay off native rebuilds while launcher icons and version bump binaryTag', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-platform-inputs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  const write = (rel, body) => {
    const full = join(dir, rel);
    execFileSync('mkdir', ['-p', join(full, '..')]);
    writeFileSync(full, body);
  };
  const commit = msg => {
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', msg);
  };
  git('init', '--quiet');
  const manifest = {
    id: 'dev.example.app',
    version: '1.0.0',
    icons: [{ src: 'assets/icon.png', type: 'image/png', sizes: '1024x1024' }],
    host: {
      web: { head: [{ link: { rel: 'stylesheet', href: '/assets/landing/landing.css?v=1' } }] },
      ios: { minimumOS: '17.0' },
      macos: { minimumOS: '14.0', window: { width: 900, height: 700 } },
    },
  };
  write('app.json', JSON.stringify(manifest, null, 2) + '\n');
  write('app.contract', 'component App\n  view\n    text "Hi"\n');
  write('assets/icon.png', 'png-v1');
  write('assets/landing/landing.css', 'body { color: #000; }\n');
  write('assets/platform-web.js', 'console.log(1);\n');
  write('gradle.lockfile', 'lock-v1\n');
  write('macos/modules/Updates.swift', 'let v = 1\n');
  commit('initial');

  const env = { ...process.env, GITHUB_REPOSITORY: 'owner/repo', CONVEX_ORIGIN: 'wss://example.invalid', CONVEX_SITE_ORIGIN: 'https://example.invalid' };
  const exact = 'a'.repeat(40);
  const snap = () => Object.fromEntries(['android', 'ios', 'macos', 'linux', 'windows'].map(p => [p, appInputs(env, exact, { dir, platform: p })]));
  const base = snap();
  const baseIosKey = updateSigner(key, signerScope(env, 'ios'), canonical).publicKey;

  // 1. Web-only CSS, host.web.head cache buster, tests, and docs must not change ANY native fingerprint or binaryTag.
  manifest.host.web.head[0].link.href = '/assets/landing/landing.css?v=2';
  write('app.json', JSON.stringify(manifest, null, 2) + '\n');
  write('assets/landing/landing.css', 'body { color: #111; }\n');
  write('assets/platform-web.js', 'console.log(2);\n');
  write('app.test.contract', 'test "ok"\n');
  write('NOTES.md', 'docs\n');
  commit('web-only tweak');
  const afterWeb = snap();
  for (const p of ['android', 'ios', 'macos', 'linux', 'windows']) {
    assert.equal(afterWeb[p].fingerprint, base[p].fingerprint, `${p} should ignore web-only changes`);
    assert.equal(afterWeb[p].binaryTag, base[p].binaryTag);
  }

  // 2. Non-icon assets (carried by Exact OTA) change fingerprint without changing native inputs, binaryTag, or signing key.
  write('assets/convex-dashboard.html', '<html></html>\n');
  commit('add ota asset');
  const afterAsset = snap();
  for (const p of ['android', 'ios', 'macos', 'linux', 'windows']) {
    assert.notEqual(afterAsset[p].fingerprint, base[p].fingerprint);
    assert.equal(afterAsset[p].binaryTag, base[p].binaryTag);
    assert.deepEqual(afterAsset[p].native, base[p].native);
  }
  assert.equal(updateSigner(key, signerScope(env, 'ios'), canonical).publicKey, baseIosKey);

  // 3. Platform-specific native edits only affect their own platform.
  write('macos/modules/Updates.swift', 'let v = 2\n');
  commit('macos swift edit');
  const afterMac = snap();
  assert.notEqual(afterMac.macos.fingerprint, afterAsset.macos.fingerprint);
  for (const p of ['android', 'ios', 'linux', 'windows']) {
    assert.equal(afterMac[p].fingerprint, afterAsset[p].fingerprint, `${p} should ignore macos Swift edits`);
  }

  write('gradle.lockfile', 'lock-v2\n');
  commit('android gradle edit');
  const afterGradle = snap();
  assert.notEqual(afterGradle.android.fingerprint, afterMac.android.fingerprint);
  for (const p of ['ios', 'macos', 'linux', 'windows']) {
    assert.equal(afterGradle[p].fingerprint, afterMac[p].fingerprint, `${p} should ignore gradle.lockfile`);
  }

  // 4. Replacing launcher icon bytes or bumping version updates binaryTag and forces a new native binary via deliver().
  write('assets/icon.png', 'png-v2');
  commit('update launcher icon');
  const afterIcon = snap();
  assert.notEqual(afterIcon.ios.binaryTag, afterGradle.ios.binaryTag);
  assert.equal(updateSigner(key, signerScope(env, 'ios'), canonical).publicKey, baseIosKey);

  const state = fixture('ios');
  state.found[0].head.release = `fixture-bin-${afterGradle.ios.binaryTag}-src-${afterGradle.ios.fingerprint}`;
  const iconOutcome = await deliver({
    sdk: state.sdk, app: { dir: '.', workspace: '.', target: '.', manifest: { deploy: releaseDelivery({}, 'ios', signer.publicKey) } },
    origin: {}, platform: 'ios', channel: 'base-ios-1', signer,
    fingerprint: afterIcon.ios.fingerprint, binaryTag: afterIcon.ios.binaryTag, seed: false,
    env: { GITHUB_SHA: 'a'.repeat(40), EXACT_OTA_TOOLS_READY: '1' },
  });
  assert.equal(iconOutcome, 'native');
  assert.deepEqual(state.counts(), [0, 0]);
});

test('native planning materializes an offline entry and fingerprints it consistently through seeding', t => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-offline-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, 'app.ts');
  assert.equal(ensureAppEntry(dir, {}), false);
  writeFileSync(join(dir, 'app.contract'), 'component App\n  view\n    text "Offline"\n');
  for (const manifest of [{ rust: { data: {} } }, { rust: { module: { package: 'game' } } }, { game: {} }]) {
    assert.equal(ensureAppEntry(dir, manifest), false);
    assert.equal(existsSync(entry), false);
  }

  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '--quiet');
  git('add', 'app.contract');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
  const exact = 'a'.repeat(40);
  const original = appInputs(process.env, exact, { dir });
  const inputs = () => appInputs(process.env, exact, { dir, generatedEntry: ensureAppEntry(dir, {}) });
  const planned = inputs();
  assert.notEqual(planned.fingerprint, original.fingerprint);
  assert.deepEqual(planned.native, original.native);
  assert.deepEqual(inputs(), planned);
  assert.match(readFileSync(entry, 'utf8'), /const sources = \{\} satisfies Sources/);

  const authored = 'export const grants = "fs.read app:/";';
  writeFileSync(entry, authored);
  assert.equal(ensureAppEntry(dir, {}), false);
  assert.equal(readFileSync(entry, 'utf8'), authored);
});

test('windows fingerprint tracks source + origins and matches published GitHub releases', () => {
  const env = { ...process.env, CONVEX_ORIGIN: 'wss://a.convex.cloud', CONVEX_SITE_ORIGIN: 'https://a.convex.site' };
  const fp1 = windowsFingerprint(env, 'a'.repeat(40));
  const fp2 = windowsFingerprint({ ...env, CONVEX_ORIGIN: 'wss://b.convex.cloud' }, 'a'.repeat(40));
  assert.match(fp1, /^[a-f0-9]{64}$/);
  assert.notEqual(fp1, fp2);
  assert.equal(extractWindowsFingerprint(`Release notes\n\nwindows-fingerprint:${fp1}\n`), fp1);
  assert.equal(extractWindowsFingerprint('No marker here'), null);

  const releases = [
    { draft: true, prerelease: false, tag_name: 'exact-windows-v0.1.0-b3', body: `windows-fingerprint:${fp1}`, assets: [{ name: 'app-windows-x64.zip', browser_download_url: 'https://example.invalid/draft.zip' }] },
    { draft: false, prerelease: false, tag_name: 'exact-linux-v0.1.0-b2', body: `windows-fingerprint:${fp1}`, assets: [{ name: 'app-windows-x64.zip', browser_download_url: 'https://example.invalid/linux.zip' }] },
    { draft: false, prerelease: false, tag_name: 'exact-windows-v0.1.0-b1', body: `Release\nwindows-fingerprint:${fp1}`, assets: [{ name: 'app-windows-x64.zip', browser_download_url: 'https://example.invalid/win.zip' }] },
  ];
  assert.deepEqual(findMatchingWindowsRelease(releases, fp1), {
    tag: 'exact-windows-v0.1.0-b1',
    url: 'https://example.invalid/win.zip',
  });
  assert.equal(findMatchingWindowsRelease(releases, fp2), null);
});

test('game apps plan as native-only without forcing store A and skip seed cleanly', t => {
  assert.equal(isGameManifest({ game: { crate: 'alloy-logic', type: 'Game' } }), true);
  assert.equal(isGameManifest({ game: null }), false);
  assert.equal(isGameManifest({}), false);

  const cleanManifest = { version: '1.2.3', game: { crate: 'alloy-logic' }, deploy: { store: { android: '0', ios: '0' } } };
  assert.equal(normalizeGameStore(cleanManifest), false);
  assert.deepEqual(cleanManifest.deploy.store, { android: '0', ios: '0' });

  const dirtyManifest = { version: '1.2.3', game: { crate: 'alloy-logic' }, deploy: { store: { android: 'A', ios: '0' } } };
  assert.equal(normalizeGameStore(dirtyManifest), true);
  assert.deepEqual(dirtyManifest.deploy.store, { android: '0', ios: '0' });

  const dir = mkdtempSync(join(tmpdir(), 'exact-game-updates-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const appJsonPath = join(dir, 'app.json');
  const initialJson = JSON.stringify({ id: 'dev.disposabl.alloy', version: '0.2.0', game: { crate: 'alloy-logic', type: 'AlloyGame' } }, null, 2) + '\n';
  writeFileSync(appJsonPath, initialJson);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
  git('init', '--quiet');
  git('add', 'app.json');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'game fixture');
  const sha = git('rev-parse', 'HEAD').trim();

  const ghEnv = join(dir, 'github.env');
  const ghOut = join(dir, 'github.out');
  writeFileSync(ghEnv, '');
  writeFileSync(ghOut, '');
  const script = resolve(fileURLToPath(new URL('./updates.mjs', import.meta.url)));
  const env = {
    ...process.env,
    EXACT: dir,
    EXACT_REF: 'a'.repeat(40),
    CONVEX_ORIGIN: 'wss://example.convex.cloud',
    CONVEX_SITE_ORIGIN: 'https://example.convex.site',
    GITHUB_REPOSITORY: 'disposabl-dev/alloy-game',
    GITHUB_SHA: sha,
    GITHUB_ENV: ghEnv,
    GITHUB_OUTPUT: ghOut,
  };

  const runUpdates = (...args) => execFileSync(
    process.execPath,
    [...(process.versions.bun ? ['--no-env-file'] : []), script, ...args],
    { cwd: dir, env, encoding: 'utf8' },
  );

  const planStdout = runUpdates('plan', 'android');
  assert.match(planStdout, /android game builds as a native binary/);
  assert.equal(readFileSync(appJsonPath, 'utf8'), initialJson);
  assert.equal(readFileSync(ghEnv, 'utf8'), 'EXACT_UPDATE_TRUST=production\nEXACT_VERSION=0.2.0\nEXACT_GAME_APP=1\n');
  assert.equal(readFileSync(ghOut, 'utf8'), 'tools=false\nnative=true\nmode=build\n');

  const seedStdout = runUpdates('seed', 'android');
  assert.match(seedStdout, /skipping seed/);
  assert.equal(readFileSync(appJsonPath, 'utf8'), initialJson);
});
