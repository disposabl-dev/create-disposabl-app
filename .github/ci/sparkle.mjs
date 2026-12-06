import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SPARKLE_VERSION = '2.10.1';
export const SPARKLE_URL = `https://github.com/sparkle-project/Sparkle/releases/download/${SPARKLE_VERSION}/Sparkle-for-Swift-Package-Manager.zip`;
export const SPARKLE_ZIP_SHA256 = '4c2e48a3e50ebcc2c88a58a4c7264a1a99c3c31857ce754357afb9cdb323022a';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Deterministically derive a per-app Sparkle Ed25519 keypair from EXACT_UPDATE_SEED. */
export function deriveSparkleKeyPair(seed, repository, bundleId) {
  const secret = Buffer.from(seed ?? '', 'base64');
  if (secret.length !== 32 || secret.toString('base64') !== seed) {
    secret.fill(0);
    throw new Error('Set EXACT_UPDATE_SEED to a base64-encoded 32-byte key');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId ?? '')) {
    secret.fill(0);
    throw new Error('Invalid repository or macOS bundle identifier for Sparkle key derivation');
  }
  const salt = JSON.stringify([repository.toLowerCase(), 'sparkle', bundleId]);
  const raw = Buffer.from(hkdfSync('sha256', secret, salt, 'exact-sparkle-eddsa-v1', 32));
  secret.fill(0);
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, raw]);
  const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  raw.fill(0);
  der.fill(0);
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  return { privateKey, publicKey };
}

/** Pure Ed25519 signature over raw archive bytes, matching Sparkle 2's sparkle:edSignature. */
export function signSparkleBytes(bytes, privateKey) {
  return sign(null, bytes, privateKey).toString('base64');
}

/** Inject automatic Sparkle Info.plist defaults into a macOS app manifest. */
export function applySparkleManifest(manifest, { seed, repository, siteOrigin }) {
  const bundleId = manifest?.app?.id ?? manifest?.id;
  if (!bundleId || !/^https:\/\/[a-z0-9.-]+$/i.test(siteOrigin ?? '')) return false;
  const { publicKey } = deriveSparkleKeyPair(seed, repository, bundleId);
  const macHost = manifest.host?.macos ?? {};
  manifest.host = {
    ...manifest.host,
    macos: {
      ...macHost,
      infoPlist: {
        SUFeedURL: `${siteOrigin.replace(/\/+$/, '')}/api/updates/appcast.xml`,
        SUPublicEDKey: publicKey,
        SUEnableAutomaticChecks: true,
        SUAutomaticallyUpdate: true,
        ...macHost.infoPlist,
      },
    },
  };
  return true;
}

/** Download, SHA-256 verify, and extract Sparkle.xcframework into targetDir/Sparkle.xcframework. */
export async function ensureSparkleFramework(targetDir, { cacheDir = resolve(process.env.RUNNER_TEMP ?? tmpdir(), 'sparkle-cache') } = {}) {
  const dest = resolve(targetDir, 'Sparkle.xcframework');
  if (existsSync(resolve(dest, 'Info.plist')) && existsSync(resolve(dest, 'macos-arm64_x86_64/Sparkle.framework/Sparkle'))) {
    return dest;
  }
  mkdirSync(cacheDir, { recursive: true });
  const zipPath = resolve(cacheDir, `Sparkle-${SPARKLE_VERSION}.zip`);
  const verifyZip = () => existsSync(zipPath) && createHash('sha256').update(readFileSync(zipPath)).digest('hex') === SPARKLE_ZIP_SHA256;
  if (!verifyZip()) {
    const tmpZip = `${zipPath}.${process.pid}.tmp`;
    const res = await fetch(SPARKLE_URL, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`Failed to download Sparkle ${SPARKLE_VERSION} (HTTP ${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== SPARKLE_ZIP_SHA256) {
      throw new Error(`Sparkle ${SPARKLE_VERSION} SHA-256 mismatch: expected ${SPARKLE_ZIP_SHA256}, got ${digest}`);
    }
    writeFileSync(tmpZip, bytes);
    renameSync(tmpZip, zipPath);
  }
  const work = mkdtempSync(resolve(tmpdir(), 'sparkle-unpack-'));
  try {
    const unzip = spawnSync('unzip', ['-q', zipPath, 'Sparkle.xcframework/*', '-d', work], { encoding: 'utf8' });
    if (unzip.status !== 0) throw new Error(`unzip Sparkle.xcframework failed: ${unzip.stderr || unzip.stdout}`);
    const unpacked = resolve(work, 'Sparkle.xcframework');
    if (!existsSync(resolve(unpacked, 'Info.plist'))) throw new Error('Sparkle archive did not contain Sparkle.xcframework');
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { recursive: true, force: true });
    const mv = spawnSync('mv', [unpacked, dest], { encoding: 'utf8' });
    if (mv.status !== 0) throw new Error(`Failed to place Sparkle.xcframework: ${mv.stderr || mv.stdout}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return dest;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'ensure-xcframework') {
    const dir = args[0] ?? 'macos/modules';
    const placed = await ensureSparkleFramework(dir);
    console.log(placed);
    return;
  }
  if (command === 'sign-archive') {
    let outPath;
    const positional = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--out') {
        outPath = args[++i];
        if (!outPath) throw new Error('Expected a file path after --out');
      } else {
        positional.push(args[i]);
      }
    }
    const [archivePath, bundleIdArg] = positional;
    const seed = process.env.EXACT_UPDATE_SEED;
    const repository = process.env.GITHUB_REPOSITORY;
    delete process.env.EXACT_UPDATE_SEED;
    if (!archivePath || !existsSync(archivePath)) throw new Error('Expected path to macOS archive');
    let bundleId = bundleIdArg;
    if (!bundleId && existsSync('app.json')) {
      const m = JSON.parse(readFileSync('app.json', 'utf8'));
      bundleId = m.app?.id ?? m.id;
    }
    const { privateKey } = deriveSparkleKeyPair(seed, repository, bundleId);
    const bytes = readFileSync(archivePath);
    const edSignature = signSparkleBytes(bytes, privateKey);
    const payload = JSON.stringify({
      length: bytes.length,
      edSignature,
      pubDate: new Date().toUTCString(),
    });
    if (outPath) {
      mkdirSync(dirname(resolve(outPath)), { recursive: true });
      writeFileSync(outPath, payload + '\n');
    } else {
      console.log(payload);
    }
    return;
  }
  if (command === 'public-key') {
    const [bundleIdArg] = args;
    const seed = process.env.EXACT_UPDATE_SEED;
    const repository = process.env.GITHUB_REPOSITORY;
    delete process.env.EXACT_UPDATE_SEED;
    let bundleId = bundleIdArg;
    if (!bundleId && existsSync('app.json')) {
      const m = JSON.parse(readFileSync('app.json', 'utf8'));
      bundleId = m.app?.id ?? m.id;
    }
    const { publicKey } = deriveSparkleKeyPair(seed, repository, bundleId);
    console.log(publicKey);
    return;
  }
  throw new Error('Expected ensure-xcframework <dir>, sign-archive <zip> [bundleId], or public-key [bundleId]');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
