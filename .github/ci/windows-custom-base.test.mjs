import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureAppIcons, extractMonogram, generateAppIconSet, writePersonalizedAppIcons } from './app-icon-gen.mjs';
import { customWindowsBaseTag } from './windows-custom-base.mjs';

const ciDir = resolve(fileURLToPath(new URL('.', import.meta.url)));

test('generateAppIconSet produces deterministic, personalized 1024x1024 opaque RGB PNGs and SVGs', () => {
  assert.equal(extractMonogram('exact-demo'), 'ED');
  assert.equal(extractMonogram('Daily Notes'), 'DN');
  assert.equal(extractMonogram('pomodoro'), 'P');
  assert.equal(extractMonogram('StarCatch'), 'SC');
  assert.equal(extractMonogram('3d-chess'), '3C');

  const first = generateAppIconSet('exact-demo');
  const again = generateAppIconSet('exact-demo');
  const other = generateAppIconSet('star-catch');

  assert.deepEqual(first.lightPng, again.lightPng, 'light PNG is deterministic');
  assert.deepEqual(first.darkPng, again.darkPng, 'dark PNG is deterministic');
  assert.equal(first.lightSvg, again.lightSvg, 'light SVG is deterministic');
  assert.notDeepEqual(first.lightPng, other.lightPng, 'different apps get personalized icons');
  assert.notDeepEqual(first.lightPng, first.darkPng, 'dark icon differs from light icon');

  for (const png of [first.lightPng, first.darkPng, other.lightPng]) {
    assert.equal(png.readUInt32BE(0), 0x89504e47, 'valid PNG signature');
    assert.equal(png.toString('latin1', 12, 16), 'IHDR');
    assert.equal(png.readUInt32BE(16), 1024);
    assert.equal(png.readUInt32BE(20), 1024);
    assert.equal(png[24], 8, '8-bit depth');
    assert.equal(png[25], 2, 'opaque RGB colorType=2 (no alpha)');
  }
  assert.match(first.lightSvg, /^<svg\b[\s\S]*<\/svg>\n$/);
  assert.match(first.darkSvg, /^<svg\b[\s\S]*<\/svg>\n$/);
});

test('ensureAppIcons preserves existing PNG icons and auto-generates personalized icons when missing', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'app-icon-ensure-'));
  try {
    // 1. Missing icons field -> generates personalized icon.png + icon-dark.png and updates app.json
    writeFileSync(resolve(dir, 'app.json'), JSON.stringify({ name: 'Pulse Studio', id: 'dev.disposabl.app.pulse' }, null, 2));
    const gen = ensureAppIcons(dir);
    assert.equal(gen.generated, true);
    assert.equal(gen.lightSrc, 'assets/icon.png');
    assert.equal(gen.monogram, 'PS');
    assert.ok(existsSync(resolve(dir, 'assets/icon.png')));
    assert.ok(existsSync(resolve(dir, 'assets/icon-dark.png')));
    const updated = JSON.parse(readFileSync(resolve(dir, 'app.json'), 'utf8'));
    assert.equal(updated.icons[0].src, 'assets/icon.png');
    assert.equal(updated.color_scheme_dark.icons[0].src, 'assets/icon-dark.png');

    // 2. Subsequent call is a no-op once a valid PNG icon is present
    const beforeBytes = readFileSync(resolve(dir, 'assets/icon.png'));
    const noop = ensureAppIcons(dir);
    assert.equal(noop.generated, false);
    assert.deepEqual(readFileSync(resolve(dir, 'assets/icon.png')), beforeBytes);

    // 3. Unreferenced assets/icon.png on disk + manifest without icons -> writes assets/generated-icon.png without clobbering
    const dir2 = mkdtempSync(resolve(tmpdir(), 'app-icon-preserve-'));
    try {
      mkdirSync(resolve(dir2, 'assets'), { recursive: true });
      writeFileSync(resolve(dir2, 'assets/icon.png'), Buffer.from('custom-unreferenced'));
      writeFileSync(resolve(dir2, 'app.json'), JSON.stringify({ name: 'Orbit', icons: [] }, null, 2));
      const res = ensureAppIcons(dir2);
      assert.equal(res.generated, true);
      assert.equal(res.lightSrc, 'assets/generated-icon.png');
      assert.deepEqual(readFileSync(resolve(dir2, 'assets/icon.png')), Buffer.from('custom-unreferenced'));
      assert.ok(existsSync(resolve(dir2, 'assets/generated-icon.png')));
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('customWindowsBaseTag keys apps from manifest-selected icons without null workarounds', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'win-base-tag-'));
  try {
    const exactRef = 'd0d834631152a8351d7d505ce8d3013bf27aebc9';
    const manifest = { name: 'Demo App' };
    writePersonalizedAppIcons(dir, 'Demo App', { manifest });

    // No blind on-disk fallback when icons array is omitted/empty
    assert.equal(customWindowsBaseTag(dir, exactRef, []), null);

    const iconEntry = [{ side: 256, icon: { src: 'assets/icon.png' } }];
    const tag1 = customWindowsBaseTag(dir, exactRef, [], iconEntry);
    assert.match(tag1, /^disposabl-windows-repack-base-[0-9a-f]{12}\.exe\.zst$/);

    // Same inputs produce identical tag
    assert.equal(customWindowsBaseTag(dir, exactRef, [], iconEntry), tag1);

    // Changing icon bytes invalidates tag
    writeFileSync(resolve(dir, 'assets/icon.png'), Buffer.from('icon-v2'));
    const tag2 = customWindowsBaseTag(dir, exactRef, [], iconEntry);
    assert.notEqual(tag2, tag1);

    // Multi-icon array hashes deterministically regardless of order
    const a = customWindowsBaseTag(dir, exactRef, [], [
      { side: 256, icon: { src: 'assets/icon.png' } },
      { side: 48, icon: { src: 'assets/icon-dark.png' } },
    ]);
    const b = customWindowsBaseTag(dir, exactRef, [], [
      { side: 48, icon: { src: 'assets/icon-dark.png' } },
      { side: 256, icon: { src: 'assets/icon.png' } },
    ]);
    assert.equal(a, b);
    assert.notEqual(a, tag2);

    // Changing EXACT_REF invalidates tag
    const tagRef2 = customWindowsBaseTag(dir, '1111111111111111111111111111111111111111', [], iconEntry);
    assert.notEqual(tagRef2, tag2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CI cache & fallback shell scripts pass syntax checks and keep key invariants', () => {
  for (const name of ['cache-build.sh', 'macos-release-cache.sh', 'deploy-fallback.sh', 'windows-linux.sh', 'native.sh', 'boat.sh']) {
    execFileSync('bash', ['-n', resolve(ciDir, name)], { stdio: 'pipe' });
  }

  const cacheBuild = readFileSync(resolve(ciDir, 'cache-build.sh'), 'utf8');
  assert.match(cacheBuild, /fixture_root="\$RUNNER_TEMP\/exact-cache-fixture"/);
  assert.match(cacheBuild, /app="\$fixture_root\/apps\/apps"/);
  assert.match(cacheBuild, /ln -sfn "\$GITHUB_WORKSPACE\/packages" "\$fixture_root\/packages"/);

  const macosCache = readFileSync(resolve(ciDir, 'macos-release-cache.sh'), 'utf8');
  assert.match(macosCache, /seed_root="\$work\/seed-repo"/);
  assert.match(macosCache, /app="\$seed_root\/apps\/apps"/);
  assert.match(macosCache, /\.deploy\.store\[\$platform\]="A"/);
  assert.match(macosCache, /EXACT_UPDATE_GENESIS=1/);

  const deployFallback = readFileSync(resolve(ciDir, 'deploy-fallback.sh'), 'utf8');
  const step3Start = deployFallback.indexOf('# 3. Configure manifest');
  assert.ok(step3Start > 0, 'step 3 marker found');
  const earlyCall = deployFallback.indexOf('ensure_mac_ios_ota_tools', step3Start);
  const planCall = deployFallback.indexOf('updates.mjs" plan', step3Start);
  assert.ok(earlyCall > step3Start && planCall > earlyCall, 'ensure_mac_ios_ota_tools must be called in step 3 before serialized updates.mjs plan');
  assert.equal(deployFallback.indexOf('updates.mjs" configure', step3Start), -1, 'deploy-fallback.sh must re-plan under the serialized lock instead of reusing stale configure channels');

  const winLinux = readFileSync(resolve(ciDir, 'windows-linux.sh'), 'utf8');
  assert.match(winLinux, /mscoree,mshtml=/);

  const nativeSh = readFileSync(resolve(ciDir, 'native.sh'), 'utf8');
  assert.match(nativeSh, /app-icon-gen\.mjs" --ensure/);
});

test('macos-release-cache patch_cargo_profile injects Swift -num-threads into current Exact swiftArgs', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mac-patch-'));
  try {
    mkdirSync(resolve(dir, 'scripts'), { recursive: true });
    mkdirSync(resolve(dir, 'host/apple'), { recursive: true });
    const cargoCheck = resolve(dir, 'scripts/cargo-check.mjs');
    const appleBuild = resolve(dir, 'host/apple/build.mjs');
    writeFileSync(
      cargoCheck,
      "export function wholeProgram(kind, profile) {\n  return ['apple'].includes(kind) && profile === 'release' ? ['--config','profile.release.lto=\"fat\"'] : [];\n}\n",
    );
    writeFileSync(
      appleBuild,
      "  const swiftArgs = ['build', '-c', swiftWhole ? 'release' : 'debug', ...(scaledJobs ? ['-j', String(scaledJobs)] : []), '--scratch-path', swiftBuildRoot, ...(swiftWhole ? ['-Xlinker', '-dead_strip_dylibs'] : ['-Xswiftc', '-O', ...appleDeadStrip]), ...swiftDebugInfo(process.env, args),\n",
    );

    const script = readFileSync(resolve(ciDir, 'macos-release-cache.sh'), 'utf8');
    const match = script.match(/patch_cargo_profile\(\) \{[\s\S]*?\n\}/);
    assert.ok(match, 'patch_cargo_profile function found');
    execFileSync('bash', ['-euo', 'pipefail', '-c', `${match[0]}\nci_dir=${JSON.stringify(ciDir)} EXACT=${JSON.stringify(dir)} patch_cargo_profile\nci_dir=${JSON.stringify(ciDir)} EXACT=${JSON.stringify(dir)} patch_cargo_profile`], { stdio: 'pipe' });

    const patchedCargo = readFileSync(cargoCheck, 'utf8');
    assert.equal((patchedCargo.match(/codegen-units=16/g) ?? []).length, 1, 'Cargo profile patch is idempotent');

    const patchedApple = readFileSync(appleBuild, 'utf8');
    assert.match(patchedApple, /'-Xlinker', '-dead_strip_dylibs', '-Xswiftc', '-num-threads', '-Xswiftc', '4'/);
    assert.equal((patchedApple.match(/-num-threads/g) ?? []).length, 1, 'Swift threads patch is idempotent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
