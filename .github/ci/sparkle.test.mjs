import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { test } from 'node:test';
import { applySparkleManifest, deriveSparkleKeyPair, signSparkleBytes } from './sparkle.mjs';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

test('deriveSparkleKeyPair is deterministic, case-insensitive on repo, and signs raw archive bytes cleanly', () => {
  const seed = randomBytes(32).toString('base64');
  const first = deriveSparkleKeyPair(seed, 'Disposabl-Dev/Disposabl', 'dev.disposabl.mobile');
  const second = deriveSparkleKeyPair(seed, 'disposabl-dev/disposabl', 'dev.disposabl.mobile');
  const other = deriveSparkleKeyPair(seed, 'disposabl-dev/other', 'dev.disposabl.other');

  assert.equal(first.publicKey, second.publicKey);
  assert.notEqual(first.publicKey, other.publicKey);
  assert.equal(Buffer.from(first.publicKey, 'base64').length, 32);

  const payload = Buffer.from('fake-macos-notarized-archive-bytes');
  const sig = signSparkleBytes(payload, first.privateKey);
  const pubKeyObj = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(first.publicKey, 'base64')]),
    format: 'der',
    type: 'spki',
  });
  assert.equal(verify(null, payload, pubKeyObj, Buffer.from(sig, 'base64')), true);
  assert.equal(verify(null, Buffer.from('tampered'), pubKeyObj, Buffer.from(sig, 'base64')), false);
});

test('applySparkleManifest injects SUFeedURL and SUPublicEDKey while preserving author overrides', () => {
  const seed = randomBytes(32).toString('base64');
  const manifest = {
    id: 'dev.disposabl.mobile',
    app: { id: 'dev.disposabl.mobile', name: 'Disposabl' },
    host: { macos: { minimumOS: '14.0' } },
  };
  assert.equal(applySparkleManifest(manifest, {
    seed,
    repository: 'disposabl-dev/disposabl',
    siteOrigin: 'https://example.convex.site',
  }), true);
  assert.equal(manifest.host.macos.infoPlist.SUFeedURL, 'https://example.convex.site/api/updates/appcast.xml');
  assert.equal(manifest.host.macos.infoPlist.SUPublicEDKey, deriveSparkleKeyPair(seed, 'disposabl-dev/disposabl', 'dev.disposabl.mobile').publicKey);
  assert.equal(manifest.host.macos.infoPlist.SUEnableAutomaticChecks, true);
  assert.equal(manifest.host.macos.infoPlist.SUAutomaticallyUpdate, true);

  const custom = {
    id: 'dev.disposabl.custom',
    host: { macos: { infoPlist: { SUFeedURL: 'https://custom.example.com/feed.xml', SUAutomaticallyUpdate: false } } },
  };
  applySparkleManifest(custom, {
    seed,
    repository: 'disposabl-dev/custom',
    siteOrigin: 'https://example.convex.site',
  });
  assert.equal(custom.host.macos.infoPlist.SUFeedURL, 'https://custom.example.com/feed.xml');
  assert.equal(custom.host.macos.infoPlist.SUAutomaticallyUpdate, false);
});
