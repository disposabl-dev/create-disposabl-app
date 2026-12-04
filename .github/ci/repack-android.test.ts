import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('./repack-android.mjs', import.meta.url).pathname;
test('split-bake base verification checks every requested ABI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'android-base-test-'));
  try {
    for (const abi of ['arm64-v8a', 'x86_64']) {
      const libs = join(dir, 'lib', abi);
      mkdirSync(libs, { recursive: true });
      writeFileSync(join(libs, 'libexactcanvas.so'), 'loads libexactbaked.so');
      writeFileSync(join(libs, 'libexactbaked.so'), 'payload');
    }
    const zip = (name, ...paths) => {
      const result = spawnSync('zip', ['-qr', join(dir, name), ...paths], { cwd: dir });
      expect(result.status).toBe(0);
    };
    zip('arm.apk', 'lib/arm64-v8a');
    zip('both.apk', 'lib');
    const split = spawnSync('bash', [new URL('./split-android-base.sh', import.meta.url).pathname, join(dir, 'both.apk'), join(dir, 'split')], { encoding: 'utf8' });
    expect(split.status).toBe(0);
    const verify = (file, abis) => spawnSync('bun', [script, '--verify-base', '--base', join(dir, file), '--abis', abis], { encoding: 'utf8' });
    expect(verify('arm.apk', 'arm64-v8a').status).toBe(0);
    const missing = verify('arm.apk', 'x86_64');
    expect(missing.status).toBe(3);
    expect(missing.stderr).toContain('ABI x86_64');
    expect(verify('both.apk', 'arm64-v8a,x86_64').status).toBe(0);
    expect(verify('split/android-repack-base.apk', 'arm64-v8a').status).toBe(0);
    expect(verify('split/android-repack-base.apk', 'x86_64').status).toBe(3);
    expect(verify('split/android-x86_64-repack-base.apk', 'x86_64').status).toBe(0);
    expect(verify('split/android-x86_64-repack-base.apk', 'arm64-v8a').status).toBe(3);
    const compat = join(dir, 'compat.json');
    writeFileSync(compat, JSON.stringify({ inputs: { platform: 'android', linked: ['sqlite'] }, embedded: { trust: 'production' } }));
    for (const [apk, abi, receipt] of [['android-repack-base.apk', 'arm64-v8a', 'android-base-compat.json'], ['android-x86_64-repack-base.apk', 'x86_64', 'android-x86_64-base-compat.json']]) {
      const result = spawnSync('bun', [script, '--verify-base', '--base', join(dir, 'split', apk), '--abis', abi, '--built-compat', compat], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      expect(JSON.parse(readFileSync(join(dir, 'split', receipt), 'utf8')).sha256).toHaveLength(64);
    }
    expect(JSON.parse(readFileSync(join(dir, 'split/android-base-compat.json'), 'utf8')).sha256).not.toBe(JSON.parse(readFileSync(join(dir, 'split/android-x86_64-base-compat.json'), 'utf8')).sha256);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
