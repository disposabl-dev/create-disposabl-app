// Writes Exact's production .build.json receipt after a fast R2 repack for `updates.mjs seed`.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function writeRepackBuildReceipt({ app, platform, target, bakedDir, artifactPath, env = process.env }) {
  const EXACT = env.EXACT;
  if (!EXACT) throw new Error('EXACT is required to write repack build receipt');
  const [{ bakeOutput, nativeManifestMetadata }, { appleAssetCatalogInventory, launchImageInventory, nativeResourceInventory }, { swiftPackageInventories }, { appleImplementations }] = await Promise.all(
    ['scripts/app.mjs', 'host/apple/assets.mjs', 'scripts/package-libraries.mjs', 'js/bake/src/typescript.mjs'].map((p) => import(`${EXACT}/${p}`)),
  );
  const [compatBytes, planBytes, graphBytes] = ['compat.json', 'app.plan', 'artifacts.json'].map((f) => readFileSync(resolve(bakedDir, f)));
  const [compat, graph] = [compatBytes, graphBytes].map((b) => JSON.parse(b.toString('utf8')));
  const trust = env.EXACT_UPDATE_TRUST ?? 'development', apple = platform === 'ios' || platform === 'macos';
  const appleAssetCatalogs = apple ? appleAssetCatalogInventory({ dir: app.dir, platform, appleIcons: graph.appleIcons ?? [], manifest: { host: app.manifest.host, alternate_icons: app.manifest.alternate_icons } }, platform) : [];
  const launchImage = platform === 'ios' ? launchImageInventory(app) : null;
  const nativeResources = apple ? nativeResourceInventory(app, null, platform) : [];
  const inventories = apple ? swiftPackageInventories(app, appleImplementations(app.dir, platform, graph.extensions ?? {}, graph.contractSources ?? []), platform).map((row) => ({ root: 'app', path: relative(app.dir, row.path) || '.', kind: row.kind, identity: row.identity })) : [];

  const files = [], absent = [];
  const recordFile = (relPath) => {
    const abs = resolve(app.dir, relPath);
    (existsSync(abs) ? files : absent).push(existsSync(abs) ? { root: 'app', path: relPath, sha256: sha256(readFileSync(abs)) } : { root: 'app', path: relPath });
  };
  const iconSrcs = new Set([...(app.manifest.icons ?? []), ...(app.manifest.color_scheme_dark?.icons ?? []), ...(app.manifest.alternate_icons ?? []).flatMap((a) => a?.icons ?? [])].map((i) => i?.src).filter((s) => typeof s === 'string' && s));
  const picture = platform === 'android' ? app.manifest.host?.android?.launchImage : launchImage;
  for (const p of ['.exact/backend-origin', ...appleAssetCatalogs.map((e) => e.path), ...iconSrcs, picture?.src, picture?.color_scheme_dark?.src, ...(app.manifest?.env?.length ? ['.env.local', '.env'] : [])]) if (p) recordFile(p);
  for (const dir of apple ? ['modules/apple', `${platform}/modules`, 'data/Cargo.toml'] : [`modules/${platform}`, 'data/Cargo.toml']) if (!existsSync(resolve(app.dir, dir))) absent.push({ root: 'app', path: dir });

  const metadata = {
    ...(appleAssetCatalogs.length ? { appleAssetCatalogs } : {}), ...(launchImage ? { launchImage } : {}), ...(nativeResources.length ? { nativeResources } : {}),
    ...nativeManifestMetadata(app.manifest, platform, target, env, trust !== 'production'),
    delivery: compat.delivery, store: compat.inputs.store, keys: compat.inputs.keys,
  };
  const receipt = { version: 1, trust, compat, graph, binary: { sha256: sha256(readFileSync(artifactPath)), sourceInputs: { version: 1, metadata, files, directories: [], absent, links: [], inventories } } };
  const outDir = bakeOutput(app, env), stem = `${platform}-${target}`;
  mkdirSync(outDir, { recursive: true });
  for (const [ext, data] of [['.json', compatBytes], ['.plan', planBytes], ['.artifacts.json', graphBytes], ['.build.json', JSON.stringify(receipt) + '\n']]) writeFileSync(resolve(outDir, `${stem}${ext}`), data);
}
