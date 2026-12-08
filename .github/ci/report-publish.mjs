import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export async function reportPublish(platform, { site, status = "done", mode, key = process.env.DISPOSABL_PUBLISH_KEY } = {}) {
  const { GITHUB_SHA: commitSha, RUNNER_TEMP, GITHUB_WORKSPACE, GITHUB_REPOSITORY, GITHUB_RUN_ID, EXACT_BUILD_NUMBER, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, DISPOSABL_PUBLISH_ICON_FILE } = process.env;
  const { appSlug, serviceOrigin } = await Bun.file(resolve(GITHUB_WORKSPACE ?? process.cwd(), "disposabl.json")).json();
  if (!key) {
    if (appSlug && serviceOrigin && GITHUB_REPOSITORY !== "disposabl-dev/disposabl") throw new Error("This linked app is missing DISPOSABL_PUBLISH_KEY. Disposabl could not record the deployment.");
    return;
  }
  const origin = new URL(serviceOrigin);
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("Expected an HTTPS Disposabl service origin.");

  let url, artifactUrl, buildNumber, packageId;
  if (status === "done") {
    const installer = Bun.file(`${RUNNER_TEMP}/installer-${platform}.json`);
    const meta = platform !== "web" && await installer.exists() ? await installer.json() : undefined;
    url = site || meta?.url;
    if (typeof meta?.artifactUrl === "string" && meta.artifactUrl) artifactUrl = meta.artifactUrl;
    if (Number.isSafeInteger(meta?.buildNumber) && meta.buildNumber > 0) buildNumber = meta.buildNumber;
    if (typeof meta?.packageId === "string" && meta.packageId) packageId = meta.packageId;
    if (platform === "web" && !url) throw new Error("The web deployment did not return its URL.");
  }
  const run = { id: Number(GITHUB_RUN_ID), number: Number(EXACT_BUILD_NUMBER || GITHUB_RUN_NUMBER), attempt: Number(GITHUB_RUN_ATTEMPT) };
  const payload = { platform, commitSha, url, status, mode, ...(artifactUrl ? { artifactUrl } : {}), ...(buildNumber ? { buildNumber } : {}), ...(packageId ? { packageId } : {}), run: Object.values(run).every(v => Number.isSafeInteger(v) && v > 0) ? run : undefined };
  const iconPng = platform === "web" && status === "done" && payload.run && DISPOSABL_PUBLISH_ICON_FILE ? await Bun.file(DISPOSABL_PUBLISH_ICON_FILE).text() : undefined;
  const send = body => fetch(new URL("/api/apps/publish", origin), { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }).catch(() => null);

  for (const delay of [1_000, 3_000, 0]) {
    let res = await send(iconPng ? { ...payload, iconPng } : payload);
    if (status === "done" && res?.status === 400 && (await res.json().catch(() => null))?.error === "invalid_arguments") {
      res = await send(iconPng ? payload : { platform, commitSha, url });
      if (iconPng && res?.ok) console.warn("This receiver accepted the release but did not store the app icon.");
    }
    if (res?.ok) return;
    const code = res?.status;
    if (delay && (code === undefined || code === 408 || code === 429 || code >= 500)) { await Bun.sleep(delay); continue; }
    throw new Error(`Could not record the Disposabl release status (${code === undefined ? "service unreachable" : `HTTP ${code}`}).`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [platform, site, status, mode] = process.argv.slice(2);
  await reportPublish(platform, { site, status, mode: mode || undefined });
}
