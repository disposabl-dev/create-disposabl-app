import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { customWindowsBaseTag } from './windows-custom-base.mjs';

const ciDir = resolve(fileURLToPath(new URL('.', import.meta.url)));

test('customWindowsBaseTag keys icon-only apps without custom Rust packages', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'win-base-tag-'));
  try {
    const exactRef = 'd0d834631152a8351d7d505ce8d3013bf27aebc9';
    assert.equal(customWindowsBaseTag(dir, exactRef, []), null);

    mkdirSync(resolve(dir, 'assets'), { recursive: true });
    writeFileSync(resolve(dir, 'assets/icon.png'), Buffer.from('icon-v1'));
    const tag1 = customWindowsBaseTag(dir, exactRef, []);
    assert.match(tag1, /^disposabl-windows-repack-base-[0-9a-f]{12}\.exe\.zst$/);

    // Same inputs produce identical tag
    assert.equal(customWindowsBaseTag(dir, exactRef, []), tag1);

    // Changing icon bytes invalidates tag
    writeFileSync(resolve(dir, 'assets/icon.png'), Buffer.from('icon-v2'));
    const tag2 = customWindowsBaseTag(dir, exactRef, []);
    assert.notEqual(tag2, tag1);

    // Explicit multi-icon array (including non-default icon paths) hashes deterministically regardless of order
    writeFileSync(resolve(dir, 'assets/icon-dark.png'), Buffer.from('dark-icon'));
    const a = customWindowsBaseTag(dir, exactRef, [], [{ icon: { src: 'assets/icon.png' } }, { icon: { src: 'assets/icon-dark.png' } }]);
    const b = customWindowsBaseTag(dir, exactRef, [], [{ icon: { src: 'assets/icon-dark.png' } }, { icon: { src: 'assets/icon.png' } }]);
    assert.equal(a, b);
    assert.notEqual(a, tag2);

    // Explicit null icons (manifest has no Windows icon even though assets/icon.png exists on disk)
    assert.equal(customWindowsBaseTag(dir, exactRef, [], null), null);
    const pkgDir = resolve(dir, 'packages/demo/windows');
    mkdirSync(resolve(pkgDir, 'src'), { recursive: true });
    const manifestPath = resolve(pkgDir, 'exact.json');
    const rootRs = resolve(pkgDir, 'src/lib.rs');
    writeFileSync(manifestPath, JSON.stringify({ class: 'Demo', sources: { rust: ['src/lib.rs'] } }));
    writeFileSync(rootRs, 'pub struct Demo;\n');
    const fakePkg = [{ dirName: 'demo', extension: 'demo', className: 'Demo', manifestPath, root: rootRs }];
    const withIcon = customWindowsBaseTag(dir, exactRef, fakePkg, [{ side: 256, icon: { src: 'assets/icon.png' } }]);
    const withoutIcon = customWindowsBaseTag(dir, exactRef, fakePkg, null);
    assert.ok(withIcon && withoutIcon && withIcon !== withoutIcon, 'explicit null icons must not collide with on-disk icon.png');

    // Changing EXACT_REF invalidates tag
    const tagRef2 = customWindowsBaseTag(dir, '1111111111111111111111111111111111111111', []);
    assert.notEqual(tagRef2, tag2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CI cache & fallback shell scripts pass syntax checks and keep key invariants', () => {
  for (const name of ['cache-build.sh', 'macos-release-cache.sh', 'deploy-fallback.sh', 'windows-linux.sh']) {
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
  const configureCall = deployFallback.indexOf('updates.mjs" configure', step3Start);
  assert.ok(earlyCall > step3Start && configureCall > earlyCall, 'ensure_mac_ios_ota_tools must be called in step 3 before updates.mjs configure');

  const winLinux = readFileSync(resolve(ciDir, 'windows-linux.sh'), 'utf8');
  assert.match(winLinux, /mscoree,mshtml=/);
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
    execFileSync('bash', ['-euo', 'pipefail', '-c', `${match[0]}\nEXACT=${JSON.stringify(dir)} patch_cargo_profile\nEXACT=${JSON.stringify(dir)} patch_cargo_profile`], { stdio: 'pipe' });

    const patchedCargo = readFileSync(cargoCheck, 'utf8');
    assert.equal((patchedCargo.match(/codegen-units=16/g) ?? []).length, 1, 'Cargo profile patch is idempotent');

    const patchedApple = readFileSync(appleBuild, 'utf8');
    assert.match(patchedApple, /'-Xlinker', '-dead_strip_dylibs', '-Xswiftc', '-num-threads', '-Xswiftc', '4'/);
    assert.equal((patchedApple.match(/-num-threads/g) ?? []).length, 1, 'Swift threads patch is idempotent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
