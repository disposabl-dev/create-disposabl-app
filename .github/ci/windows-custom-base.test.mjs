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
const tmp = (t, p) => { const d = mkdtempSync(resolve(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('generateAppIconSet produces deterministic, personalized 1024x1024 opaque RGB PNGs and SVGs', () => {
  for (const [i, want] of [['exact-demo', 'ED'], ['Daily Notes', 'DN'], ['pomodoro', 'P'], ['StarCatch', 'SC'], ['3d-chess', '3C']]) assert.equal(extractMonogram(i), want);
  const first = generateAppIconSet('exact-demo'), again = generateAppIconSet('exact-demo'), other = generateAppIconSet('star-catch');
  assert.deepEqual([first.lightPng, first.darkPng, first.lightSvg], [again.lightPng, again.darkPng, again.lightSvg]);
  assert.notDeepEqual(first.lightPng, other.lightPng); assert.notDeepEqual(first.lightPng, first.darkPng);
  for (const png of [first.lightPng, first.darkPng, other.lightPng]) assert.deepEqual([png.readUInt32BE(0), png.toString('latin1', 12, 16), png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [0x89504e47, 'IHDR', 1024, 1024, 8, 2]);
  assert.match(first.lightSvg, /^<svg\b[\s\S]*<\/svg>\n$/); assert.match(first.darkSvg, /^<svg\b[\s\S]*<\/svg>\n$/);
});
test('ensureAppIcons preserves existing PNG icons and auto-generates personalized icons when missing', t => {
  const dir = tmp(t, 'app-icon-ensure-');
  writeFileSync(resolve(dir, 'app.json'), JSON.stringify({ name: 'Pulse Studio', id: 'dev.disposabl.app.pulse' }, null, 2));
  const gen = ensureAppIcons(dir);
  assert.deepEqual([gen.generated, gen.lightSrc, gen.monogram], [true, 'assets/icon.png', 'PS']);
  assert.ok(existsSync(resolve(dir, 'assets/icon.png')) && existsSync(resolve(dir, 'assets/icon-dark.png')));
  const updated = JSON.parse(readFileSync(resolve(dir, 'app.json'), 'utf8'));
  assert.deepEqual([updated.icons[0].src, updated.color_scheme_dark.icons[0].src], ['assets/icon.png', 'assets/icon-dark.png']);
  const beforeBytes = readFileSync(resolve(dir, 'assets/icon.png'));
  assert.equal(ensureAppIcons(dir).generated, false); assert.deepEqual(readFileSync(resolve(dir, 'assets/icon.png')), beforeBytes);

  const dir2 = tmp(t, 'app-icon-preserve-'); mkdirSync(resolve(dir2, 'assets'), { recursive: true });
  writeFileSync(resolve(dir2, 'assets/icon.png'), Buffer.from('custom-unreferenced'));
  writeFileSync(resolve(dir2, 'app.json'), JSON.stringify({ name: 'Orbit', icons: [] }, null, 2));
  const res = ensureAppIcons(dir2);
  assert.deepEqual([res.generated, res.lightSrc], [true, 'assets/generated-icon.png']);
  assert.deepEqual(readFileSync(resolve(dir2, 'assets/icon.png')), Buffer.from('custom-unreferenced'));
  assert.ok(existsSync(resolve(dir2, 'assets/generated-icon.png')));
});
test('customWindowsBaseTag keys apps from manifest-selected icons without null workarounds', t => {
  const dir = tmp(t, 'win-base-tag-'), exactRef = 'd0d834631152a8351d7d505ce8d3013bf27aebc9';
  writePersonalizedAppIcons(dir, 'Demo App', { manifest: { name: 'Demo App' } });
  assert.equal(customWindowsBaseTag(dir, exactRef, []), null);
  const iconEntry = [{ side: 256, icon: { src: 'assets/icon.png' } }], darkEntry = { side: 48, icon: { src: 'assets/icon-dark.png' } };
  const tag1 = customWindowsBaseTag(dir, exactRef, [], iconEntry);
  assert.match(tag1, /^disposabl-windows-repack-base-[0-9a-f]{12}\.exe\.zst$/);
  assert.equal(customWindowsBaseTag(dir, exactRef, [], iconEntry), tag1);
  writeFileSync(resolve(dir, 'assets/icon.png'), Buffer.from('icon-v2'));
  const tag2 = customWindowsBaseTag(dir, exactRef, [], iconEntry); assert.notEqual(tag2, tag1);
  const a = customWindowsBaseTag(dir, exactRef, [], [iconEntry[0], darkEntry]), b = customWindowsBaseTag(dir, exactRef, [], [darkEntry, iconEntry[0]]);
  assert.equal(a, b); assert.notEqual(a, tag2);
  assert.notEqual(customWindowsBaseTag(dir, '1'.repeat(40), [], iconEntry), tag2);
});
test('CI cache & fallback shell scripts keep key invariants', () => {
  for (const [file, patterns] of [
    ['cache-build.sh', [/fixture_root="\$RUNNER_TEMP\/exact-cache-fixture"/, /app="\$fixture_root\/apps\/apps"/, /ln -sfn "\$GITHUB_WORKSPACE\/packages" "\$fixture_root\/packages"/]],
    ['macos-release-cache.sh', [/seed_root="\$work\/seed-repo"/, /app="\$seed_root\/apps\/apps"/, /\.deploy\.store\[\$platform\]="A"/, /EXACT_UPDATE_GENESIS=1/]],
    ['windows-linux.sh', [/mscoree,mshtml=/]], ['native.sh', [/app-icon-gen\.mjs" --ensure/]],
  ]) { const src = readFileSync(resolve(ciDir, file), 'utf8'); for (const re of patterns) assert.match(src, re); }
  const df = readFileSync(resolve(ciDir, 'deploy-fallback.sh'), 'utf8'), step3 = df.indexOf('# 3. Configure manifest');
  assert.ok(step3 > 0 && df.indexOf('ensure_mac_ios_ota_tools', step3) > step3 && df.indexOf('updates.mjs" plan', step3) > df.indexOf('ensure_mac_ios_ota_tools', step3));
  assert.equal(df.indexOf('updates.mjs" configure', step3), -1);
});
test('macos-release-cache patch_cargo_profile injects Swift -num-threads into current Exact swiftArgs', t => {
  const dir = tmp(t, 'mac-patch-'); mkdirSync(resolve(dir, 'scripts'), { recursive: true }); mkdirSync(resolve(dir, 'host/apple'), { recursive: true });
  const cargoCheck = resolve(dir, 'scripts/cargo-check.mjs'), appleBuild = resolve(dir, 'host/apple/build.mjs');
  writeFileSync(cargoCheck, "export function wholeProgram(kind, profile) {\n  return ['apple'].includes(kind) && profile === 'release' ? ['--config','profile.release.lto=\"fat\"'] : [];\n}\n");
  writeFileSync(appleBuild, "  const swiftArgs = ['build', '-c', swiftWhole ? 'release' : 'debug', ...(scaledJobs ? ['-j', String(scaledJobs)] : []), '--scratch-path', swiftBuildRoot, ...(swiftWhole ? ['-Xlinker', '-dead_strip_dylibs'] : ['-Xswiftc', '-O', ...appleDeadStrip]), ...swiftDebugInfo(process.env, args),\n");
  const match = readFileSync(resolve(ciDir, 'macos-release-cache.sh'), 'utf8').match(/patch_cargo_profile\(\) \{[\s\S]*?\n\}/); assert.ok(match);
  const call = `ci_dir=${JSON.stringify(ciDir)} EXACT=${JSON.stringify(dir)} patch_cargo_profile`;
  execFileSync('bash', ['-euo', 'pipefail', '-c', `${match[0]}\n${call}\n${call}`], { stdio: 'pipe' });
  assert.equal((readFileSync(cargoCheck, 'utf8').match(/codegen-units=16/g) ?? []).length, 1);
  const patchedApple = readFileSync(appleBuild, 'utf8');
  assert.match(patchedApple, /'-Xlinker', '-dead_strip_dylibs', '-Xswiftc', '-num-threads', '-Xswiftc', '4'/);
  assert.equal((patchedApple.match(/-num-threads/g) ?? []).length, 1);
});
