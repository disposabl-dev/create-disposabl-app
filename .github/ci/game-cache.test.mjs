import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ciDir = resolve(fileURLToPath(new URL('.', import.meta.url))), repoRoot = resolve(ciDir, '../..'), gameCacheSh = join(ciDir, 'game-cache.sh');
const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('game-cache.sh is-game detects game manifests accurately', t => {
  const dir = tmp(t, 'game-cache-is-game-');
  for (const [name, data, ok] of [['game.json', { name: 'Game', game: { audio: true } }, true], ['null.json', { name: 'App', game: null }, false], ['app.json', { name: 'App' }, false], ['missing.json', null, false]]) {
    const f = join(dir, name); if (data) writeFileSync(f, JSON.stringify(data));
    assert.equal(spawnSync('bash', [gameCacheSh, 'is-game', f]).status === 0, ok, name);
  }
});

test('game-cache.sh restore extracts matching R2 game cache and skips mismatched refs cleanly', async t => {
  if (spawnSync('zstd', ['--version']).status !== 0) return t.skip('zstd not installed on test host');
  const work = tmp(t, 'game-cache-restore-'), srcHome = join(work, 'src-home'), archivePath = join(work, 'game-web.tar.zst');
  mkdirSync(join(srcHome, '.cargo/bin'), { recursive: true }); mkdirSync(join(srcHome, '.cache/exact-native/cargo/wasm32-unknown-unknown/web'), { recursive: true });
  writeFileSync(join(srcHome, '.cargo/bin/wasm-bindgen'), '#!/bin/sh\necho wasm-bindgen 0.2.130\n', { mode: 0o755 });
  writeFileSync(join(srcHome, '.cache/exact-native/cargo/wasm32-unknown-unknown/web/libexact_game.rlib'), 'rlib-bytes');
  execFileSync('bash', ['-euo', 'pipefail', '-c', 'tar -C "$1" -cf - .cargo .cache | zstd -q -o "$2"', '_', srcHome, archivePath]);
  const archiveBytes = readFileSync(archivePath), exactRef = 'a'.repeat(40), prefix = `versions/game-web/20261203000000-${exactRef.slice(0, 10)}`;
  const server = createServer((req, res) => {
    if (req.url === '/v2/current/game-web.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ slot: 'game-web', version: 'test', ref: exactRef, prefix }));
    if (req.url === `/v2/${prefix}/game-web.tar.zst`) return res.writeHead(200, { 'Content-Type': 'application/zstd' }).end(archiveBytes);
    res.writeHead(404).end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const runRestore = (slot, env) => execFileAsync('bash', [gameCacheSh, 'restore', slot], { env: { ...process.env, EXACT_R2_BASE_URL: `http://127.0.0.1:${server.address().port}/v2`, ...env }, encoding: 'utf8' });

  const dest = join(work, 'dest-home'), ghEnv = join(work, 'gh.env'), ghPath = join(work, 'gh.path');
  writeFileSync(ghEnv, ''); writeFileSync(ghPath, '');
  const ok = await runRestore('web', { EXACT_REF: exactRef, GAME_CACHE_DEST_HOME: dest, CARGO_TARGET_DIR: join(dest, '.cache/exact-native/cargo'), GITHUB_ENV: ghEnv, GITHUB_PATH: ghPath });
  assert.match(ok.stdout, /Restored R2 game-web game cache/);
  assert.equal(readFileSync(join(dest, '.cache/exact-native/cargo/wasm32-unknown-unknown/web/libexact_game.rlib'), 'utf8'), 'rlib-bytes');
  assert.equal(existsSync(join(dest, '.cargo/bin/wasm-bindgen')), true);
  const envOut = readFileSync(ghEnv, 'utf8');
  for (const re of [/CARGO_TARGET_DIR=/, /CARGO_BUILD_BUILD_DIR=/, /EXACT_GAME_CACHE_READY=1/]) assert.match(envOut, re);
  assert.match(readFileSync(ghPath, 'utf8'), /\.cargo\/bin/);

  const mmHome = join(work, 'mismatch-home'), mmEnv = join(work, 'mismatch.env'); writeFileSync(mmEnv, '');
  const skipped = await runRestore('web', { EXACT_REF: 'b'.repeat(40), GAME_CACHE_DEST_HOME: mmHome, GITHUB_ENV: mmEnv });
  assert.match(skipped.stdout, /does not match EXACT_REF/); assert.equal(existsSync(join(mmHome, '.cargo/bin/wasm-bindgen')), false); assert.equal(readFileSync(mmEnv, 'utf8'), '');

  assert.match((await runRestore('android', { EXACT_REF: exactRef, GAME_CACHE_DEST_HOME: join(work, 'missing-home') })).stdout, /No R2 game-android game cache published yet/);
});

test('r2-prune.sh registers all game cache slots so retention never purges them', () => {
  const pruneSrc = readFileSync(join(ciDir, 'r2-prune.sh'), 'utf8');
  for (const slot of ['game-web', 'game-android', 'game-ios', 'game-macos', 'game-linux', 'game-windows', 'macos-game-cache-ios', 'macos-game-cache-macos']) assert.ok(pruneSrc.includes(slot), slot);
});

test('Boat workspace bootstrap always pulls game-web cache and sets CARGO_BUILD_BUILD_DIR', () => {
  for (const [path, patterns, optional] of [
    [join(repoRoot, 'packages/backend/convex/agent/actions/workspace.ts'), [/current\/game-web\.json/, /game-web\.tar\.zst/, /CARGO_BUILD_BUILD_DIR=/], true],
    [join(ciDir, 'boat.sh'), [/CARGO_BUILD_BUILD_DIR=/, /game-cache\.sh" restore web/, /game_plats=\(web android\)/, /game_plats=\(web android ios macos\)/, /for game_plat in "\$\{game_plats\[@\]\}"; do/, /game-cache\.sh" warm "\$game_plat"/, /machine_type=\$\{BOAT_MACHINE_TYPE:-large\}/, /boat_env=\$\{BOAT_ENVIRONMENT:-disposabl-exact-production\}/, /restore_r2_game_cache "\$game_plat" "\$ref"/, /system-images\/android-37\.0\/google_apis\/x86_64\/system\.img/, /source_args=\(--from "\$name"\)/, /BOAT_FRESH:-0/]],
    [join(ciDir, 'native.sh'), [/x86_64-linux-android/]],
    [join(ciDir, 'r2-publish.sh'), [/rustup target add --toolchain "\$pin" aarch64-linux-android x86_64-linux-android/]],
  ]) {
    if (optional && !existsSync(path)) continue;
    const src = readFileSync(path, 'utf8'); for (const re of patterns) assert.match(src, re);
  }
});

test('game cache reads the pinned wasm-bindgen version in both Exact manifest layouts', t => {
  const manifest = join(tmp(t, 'exact-game-bindgen-'), 'Cargo.toml');
  for (const table of ['workspace.metadata.sdk-dependencies', 'workspace.dependencies']) {
    writeFileSync(manifest, `[${table}]\nwasm-bindgen = "=0.2.130"\n`);
    assert.equal(execFileSync('bash', [gameCacheSh, 'bindgen-version', manifest], { encoding: 'utf8' }).trim(), '0.2.130');
  }
});
