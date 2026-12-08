import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { applySparkleManifest, deriveSparkleKeyPair, signSparkleBytes } from './sparkle.mjs';

const verifyEd = (pubB64, data, sigB64) => verify(null, data, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pubB64, 'base64')]), format: 'der', type: 'spki' }), Buffer.from(sigB64, 'base64'));

test('deriveSparkleKeyPair is deterministic, case-insensitive on repo, and signs raw archive bytes cleanly', () => {
  const seed = randomBytes(32).toString('base64');
  const first = deriveSparkleKeyPair(seed, 'Disposabl-Dev/Disposabl', 'dev.disposabl.mobile');
  const second = deriveSparkleKeyPair(seed, 'disposabl-dev/disposabl', 'dev.disposabl.mobile');
  const other = deriveSparkleKeyPair(seed, 'disposabl-dev/other', 'dev.disposabl.other');
  assert.equal(first.publicKey, second.publicKey); assert.notEqual(first.publicKey, other.publicKey);
  assert.equal(Buffer.from(first.publicKey, 'base64').length, 32);
  const payload = Buffer.from('fake-macos-notarized-archive-bytes'), sig = signSparkleBytes(payload, first.privateKey);
  assert.equal(verifyEd(first.publicKey, payload, sig), true);
  assert.equal(verifyEd(first.publicKey, Buffer.from('tampered'), sig), false);
});

test('applySparkleManifest injects SUFeedURL and SUPublicEDKey while preserving author overrides', () => {
  const seed = randomBytes(32).toString('base64');
  const manifest = { id: 'dev.disposabl.mobile', app: { id: 'dev.disposabl.mobile', name: 'Disposabl' }, host: { macos: { minimumOS: '14.0' } } };
  assert.equal(applySparkleManifest(manifest, { seed, repository: 'disposabl-dev/disposabl', siteOrigin: 'https://example.convex.site' }), true);
  assert.deepEqual(manifest.host.macos.infoPlist, { SUFeedURL: 'https://example.convex.site/api/updates/appcast.xml', SUPublicEDKey: deriveSparkleKeyPair(seed, 'disposabl-dev/disposabl', 'dev.disposabl.mobile').publicKey, SUEnableAutomaticChecks: true, SUAutomaticallyUpdate: true });
  const custom = { id: 'dev.disposabl.custom', host: { macos: { infoPlist: { SUFeedURL: 'https://custom.example.com/feed.xml', SUAutomaticallyUpdate: false } } } };
  applySparkleManifest(custom, { seed, repository: 'disposabl-dev/custom', siteOrigin: 'https://example.convex.site' });
  assert.deepEqual([custom.host.macos.infoPlist.SUFeedURL, custom.host.macos.infoPlist.SUAutomaticallyUpdate], ['https://custom.example.com/feed.xml', false]);
});

test('sign-archive --out writes clean JSON without polluting stdout', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'sparkle-cli-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = resolve(dir, 'app.zip'), out = resolve(dir, 'sig.json'), payload = Buffer.from('unnotarized-macos-archive-bytes'), seed = randomBytes(32).toString('base64');
  writeFileSync(zip, payload);
  const res = spawnSync(process.execPath, [resolve(import.meta.dirname, 'sparkle.mjs'), 'sign-archive', zip, 'dev.disposabl.demo', '--out', out], { env: { ...process.env, EXACT_UPDATE_SEED: seed, GITHUB_REPOSITORY: 'disposabl-dev/demo' }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr); assert.equal(res.stdout, '');
  const parsed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(parsed.length, payload.length);
  assert.equal(verifyEd(deriveSparkleKeyPair(seed, 'disposabl-dev/demo', 'dev.disposabl.demo').publicKey, payload, parsed.edSignature), true);
});
