import { $ } from "bun";
import { join } from "node:path";
import { findRepoRoot, readProjectManifest, RUNTIME_PATTERN, sha256 } from "./_util";

const run = async (name: string, args = {}) =>
  JSON.parse(
    (
      await $`bunx convex run --component otaHosting lib:${name} ${JSON.stringify(args)}`.text()
    ).trim() || "null",
  );

const { siteUrl } = await run("getUrls");
if (siteUrl.replace(/\/$/, "") !== process.env.CONVEX_SITE_URL?.replace(/\/$/, "") + "/ota")
  throw new Error("The OTA host does not match the production site.");

const dist = process.argv[2]!,
  files = [...new Bun.Glob("**/*").scanSync({ cwd: dist, dot: true })],
  fileSet = new Set(files);
const project = readProjectManifest(findRepoRoot()),
  hash = (b: Uint8Array) => sha256(b, "base64url"),
  replace = new Set<string>();
const key = await crypto.subtle.importKey(
  "raw",
  Buffer.from(process.env.ONE_UPDATES_PUBLIC_KEY!, "base64"),
  "Ed25519",
  false,
  ["verify"],
);

for (const file of files) {
  const m = /^(ios|android)\/([^/]+)\/manifest\.json$/.exec(file);
  if (!m) continue;
  const scope = `${m[1]}/${m[2]}`,
    bytes = await Bun.file(join(dist, file)).bytes();
  const sig = await Bun.file(join(dist, scope, "assets", hash(bytes) + ".sig")).bytes(),
    manifest = JSON.parse(Buffer.from(bytes).toString());
  if (
    !(await crypto.subtle.verify("Ed25519", key, sig, bytes)) ||
    manifest.runtimeVersion !== m[2] ||
    manifest.format !== `one-${m[1]}-source-v1`
  )
    throw new Error(`Invalid OTA release for ${scope}`);
  const appId = m[1] === "android" ? manifest.applicationId : manifest.bundleIdentifier;
  if (!appId || appId !== (m[1] === "android" ? (project.androidId ?? project.id) : project.id))
    throw new Error(`Wrong OTA app for ${scope}`);
  if (process.env.GITHUB_SHA && manifest.metadata?.gitCommit !== process.env.GITHUB_SHA)
    throw new Error(`Wrong OTA commit for ${scope}`);
  for (const asset of [manifest.launchAsset, ...(manifest.assets ?? [])]) {
    const path = `${scope}/${asset.url}`;
    if (!fileSet.has(path) || hash(await Bun.file(join(dist, path)).bytes()) !== asset.hash)
      throw new Error(`Missing or corrupt OTA asset: ${path}`);
  }
  replace.add(scope);
}
if (!replace.size || !fileSet.has("index.html")) throw new Error("Incomplete OTA release");
for (const scope of project.updates?.retire ?? []) {
  const [plat, rt, extra] = scope.split("/");
  if (
    (plat !== "ios" && plat !== "android") ||
    !rt ||
    extra !== undefined ||
    !RUNTIME_PATTERN.test(rt) ||
    replace.has(scope)
  )
    throw new Error(`Invalid or active OTA retirement: ${scope}`);
  replace.add(scope);
}

type Asset = { path: string; contentType: string; storageId: string; deploymentId: string };
const deploymentId = crypto.randomUUID(),
  live: Asset[] = await run("listAssets", { limit: 1801 });
if (!Array.isArray(live) || live.length > 1800) throw new Error("Invalid OTA inventory");
const prefixes = [...replace].map((s) => `/${s}/`),
  assets: Asset[] = [];
for (const { path, contentType, storageId } of live) {
  if (path === "/index.html" || prefixes.some((p) => path.startsWith(p))) continue;
  if (!storageId) throw new Error(`Cannot retain OTA file ${path}`);
  assets.push({ path, contentType, storageId, deploymentId });
}
if (assets.length + files.length > 1800)
  throw new Error("OTA exceeds 1800 files. Retire unused runtimes in disposabl.json.");

for (let i = 0; i < files.length; i += 100) {
  const batch = files.slice(i, i + 100),
    urls = await run("generateUploadUrls", { count: batch.length }),
    uploaded: Asset[] = new Array(batch.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(16, batch.length) }, async () => {
      while (cursor < batch.length) {
        const idx = cursor++,
          path = batch[idx]!,
          body = Bun.file(join(dist, path)),
          contentType = path.includes("/assets/") ? "application/octet-stream" : body.type;
        const res = await fetch(urls[idx], {
          method: "POST",
          headers: { "Content-Type": contentType, "Content-Length": String(body.size) },
          body: body.stream(),
        });
        if (!res.ok) throw new Error(`Upload failed for ${path}: ${res.status}`);
        uploaded[idx] = {
          path: "/" + path,
          storageId: ((await res.json()) as { storageId: string }).storageId,
          contentType,
          deploymentId,
        };
      }
    }),
  );
  assets.push(...uploaded);
}

for (let i = 0; i < assets.length; i += 100)
  await run("stageAssets", { assets: assets.slice(i, i + 100) });
if ((await run("getCurrentDeployment"))?.currentDeploymentId !== live[0]?.deploymentId)
  throw new Error("The OTA deployment changed while staging. Retry this release.");
await run("publishDeployment", {
  currentDeploymentId: deploymentId,
  expectedAssetCount: assets.length,
  spaFallback: false,
});
console.log(
  `Published ${files.length} files and retained ${assets.length - files.length} at ${siteUrl}`,
);

try {
  while ((await run("cleanupPendingStorage")).needsAnotherPass) {}
  await run("cleanupAbandonedStaging");
  await run("cleanupUnreferencedStorage", { order: "desc" });
} catch (e) {
  console.warn("Updates are live. Storage cleanup will resume on the next release.", e);
}
