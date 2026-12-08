import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadVerifiedGhAsset, fetchWithRetry, oidcHandoff, oidcPost, requiredEnv } from "./repack-common.mjs";
import { findSupersedingAndroidRelease } from "./superseded-deploy.mjs";

const endpoint = "https://www.disposabl.dev/github/play-production", playOrigin = "https://androidpublisher.googleapis.com", track = "internal";

if (process.argv[2] === "policy") {
  const pkg = process.argv[3];
  if (!pkg || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) throw new Error("Missing or invalid Android package name for Google Play policy");
  const res = await oidcPost(endpoint, { operation: "policy", packageName: pkg }, "Google Play policy");
  if (!res.ok) throw new Error(`Google Play policy request failed (HTTP ${res.status})`);
  const data = await res.json();
  if (typeof data?.enabled !== "boolean") throw new Error("Invalid Google Play policy response");
  console.log(data.enabled && data.state === "ready");
  process.exit(0);
}

const repository = process.env.GITHUB_REPOSITORY;
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw new Error("Invalid repository");
const packageName = requiredEnv("PLAY_PACKAGE", /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/);
const head = requiredEnv("PLAY_HEAD", /^[0-9a-f]{40}$/), version = requiredEnv("PLAY_VERSION", /^\d+\.\d+\.\d+$/);
const versionCode = requiredEnv("PLAY_VERSION_CODE", /^[1-9]\d*$/), assetId = requiredEnv("PLAY_ASSET_ID", /^[1-9]\d*$/);
const digest = requiredEnv("PLAY_ASSET_DIGEST", /^sha256:[0-9a-f]{64}$/), deploymentRunId = requiredEnv("DEPLOY_RUN_ID", /^[1-9]\d*$/);

const handoff = (operation, extra = {}) => oidcHandoff(
  endpoint,
  { deploymentRunId, releaseAssetId: assetId, assetDigest: digest, packageName, version, versionCode, ...(operation ? { operation } : {}), ...extra },
  {
    label: "Google Play production handoff", mismatchCode: "package_name_mismatch", errPrefix: "Google Play production credential request failed",
    findNewer: () => findSupersedingAndroidRelease(repository, deploymentRunId, versionCode),
    onSuperseded: (n) => { console.log(`Deployment run ${deploymentRunId} (versionCode ${versionCode}) was superseded by newer verified Android release build #${n}; skipping stale Google Play delivery.`); process.exit(0); },
  },
);

function playApi(accessToken) {
  const basePath = `/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;
  return async (method, subPath, { body, contentType = "application/json", upload = false, timeoutMs = 60_000 } = {}) => {
    const url = new URL(`${upload ? "/upload" : ""}${basePath}${subPath}`, playOrigin);
    if (url.origin !== playOrigin) throw new Error("Unexpected Google Play API URL");
    const res = await fetchWithRetry(url, {
      method, redirect: "error",
      headers: { Authorization: `Bearer ${accessToken}`, ...(body !== undefined ? { "Content-Type": contentType } : {}) },
      body: body === undefined ? undefined : (contentType === "application/json" ? JSON.stringify(body) : body),
    }, { attempts: upload ? 2 : 3, timeoutMs, label: `Google Play ${method} ${subPath}` });
    if (!res.ok) {
      const errMsg = (await res.json().catch(() => null))?.error?.message, msg = typeof errMsg === "string" ? errMsg : "";
      throw Object.assign(new Error(`Google Play ${method} ${subPath}: HTTP ${res.status}${msg ? ` ${msg}` : ""}`), { status: res.status, apiMessage: msg });
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  };
}

const credentials = await handoff();
if (credentials.status === "unlinked") { console.log("Google Play production is not linked; skipping Google Play delivery."); process.exit(0); }
if (credentials.status !== "ready" || credentials.packageName !== packageName || typeof credentials.retry !== "boolean" || typeof credentials.accessToken !== "string" || !credentials.accessToken) throw new Error("Invalid Google Play production credential response");

const hasApkFallback = credentials.hasApkFallback === true, api = playApi(credentials.accessToken);
let edit;
try { edit = await api("POST", "/edits", { body: {} }); } catch (error) {
  if (hasApkFallback && (error?.status === 404 || error?.status === 403)) { console.log(`Google Play app ${packageName} is not created or accessible yet (HTTP ${error.status}); keeping APK/AppDrop install.`); process.exit(0); }
  throw error;
}
if (typeof edit?.id !== "string" || !edit.id) throw new Error("Google Play did not return an edit ID");
const editPath = `/edits/${encodeURIComponent(edit.id)}`, scratch = mkdtempSync(join(tmpdir(), "disposabl-play-"));
let committed = false;
try {
  const existing = ((await api("GET", `${editPath}/bundles`))?.bundles ?? []).find((b) => Number(b?.versionCode) === Number(versionCode));
  if (existing && !credentials.retry) throw new Error(`Google Play already has versionCode ${versionCode} without a matching upload reservation`);
  if (!existing) {
    const aab = join(scratch, "app.aab");
    await downloadVerifiedGhAsset(["api", `repos/${repository}/releases/assets/${assetId}`, "-H", "Accept: application/octet-stream"], aab, digest, "Could not fetch the Android App Bundle (.aab)", "The Android App Bundle digest changed");
    if ((await handoff("upload")).status !== "reserved") throw new Error("Google Play upload reservation failed");
    const uploaded = await api("POST", `${editPath}/bundles?uploadType=media`, { body: readFileSync(aab), contentType: "application/octet-stream", upload: true, timeoutMs: 180_000 });
    if (Number(uploaded?.versionCode) !== Number(versionCode)) throw new Error(`Google Play returned unexpected versionCode ${uploaded?.versionCode} (expected ${versionCode})`);
  } else console.log(`Resuming the reserved Android ${version} (${versionCode}) upload.`);

  const assignAndCommit = async (status) => {
    await api("PUT", `${editPath}/tracks/${track}`, { body: { track, releases: [{ name: `${version} (${versionCode})`, versionCodes: [String(versionCode)], status }] } });
    await api("POST", `${editPath}:commit`);
  };
  let releaseStatus = "completed";
  try { await assignAndCommit("completed"); } catch (error) {
    if (!((error?.status === 400 || error?.status === 403) && /only releases with status draft may be created on draft app/i.test(error?.apiMessage || error?.message || "")) || !hasApkFallback) throw error;
    console.warn("Google Play app is still in draft state; uploading to internal testing track as a draft release.");
    releaseStatus = "draft";
    await assignAndCommit("draft");
  }
  committed = true;

  let summary;
  if (releaseStatus === "completed") {
    const finished = await handoff("finish", { releaseStatus: "completed" });
    if (finished?.status !== "recorded" || typeof finished?.url !== "string" || !finished.url) throw new Error("Google Play delivery succeeded, but Disposabl could not record the Play testing URL.");
    summary = `Google Play internal testing confirmed for Android ${version} (${versionCode}) from ${head.slice(0, 12)}. Link: ${finished.url}. Bundle: ${digest}.`;
  } else {
    summary = `Google Play internal testing draft uploaded for Android ${version} (${versionCode}) from ${head.slice(0, 12)} (complete first rollout in Play Console to switch from APK fallback to Google Play internal testing link). Bundle: ${digest}.`;
  }
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
} finally {
  if (!committed) await api("DELETE", editPath).catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
}
