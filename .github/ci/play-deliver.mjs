import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSupersedingAndroidRelease } from "./superseded-deploy.mjs";

const endpoint = "https://www.disposabl.dev/github/play-production";
const playOrigin = "https://androidpublisher.googleapis.com";
const track = "internal";
const retryBaseMs = Number.isFinite(Number(process.env.CI_RETRY_DELAY_MS)) ? Math.max(0, Number(process.env.CI_RETRY_DELAY_MS)) : 1500;
const retryableStatuses = new Set([408, 429, 500, 502, 503, 504]);

function required(name, pattern) {
  const value = process.env[name];
  if (!value || (pattern && !pattern.test(value))) throw new Error(`Missing or invalid ${name}`);
  return value;
}

function run(command, args, options = {}) {
  const child = spawnSync(command, args, { stdio: "inherit", ...options });
  if (child.error) throw child.error;
  return child.status;
}

function isTransientError(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError" || error instanceof TypeError;
}

async function fetchWithRetry(url, init, { attempts = 3, timeoutMs = 45_000, label = "Request" } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (retryableStatuses.has(response.status) && attempt < attempts) {
        const waitMs = retryBaseMs * attempt;
        console.warn(`${label} returned HTTP ${response.status} (attempt ${attempt}/${attempts}); retrying in ${waitMs}ms...`);
        await Bun.sleep(waitMs);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (!isTransientError(error) || attempt >= attempts) throw error;
      const waitMs = retryBaseMs * attempt;
      console.warn(`${label} failed (${error?.name || "network error"}, attempt ${attempt}/${attempts}); retrying in ${waitMs}ms...`);
      await Bun.sleep(waitMs);
    }
  }
  throw lastError;
}

async function fetchOidcToken() {
  const oidcUrl = new URL(required("ACTIONS_ID_TOKEN_REQUEST_URL"));
  oidcUrl.searchParams.set("audience", endpoint);
  const oidcResponse = await fetchWithRetry(oidcUrl, {
    headers: { Authorization: `Bearer ${required("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}` },
    redirect: "error",
  }, { attempts: 3, timeoutMs: 30_000, label: "GitHub OIDC token" });
  if (!oidcResponse.ok) throw new Error("GitHub OIDC token request failed");
  const oidc = await oidcResponse.json();
  if (typeof oidc.value !== "string" || !oidc.value) throw new Error("GitHub OIDC response missing token");
  return oidc.value;
}

if (process.argv[2] === "policy") {
  const pkg = process.argv[3];
  if (!pkg || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) {
    throw new Error("Missing or invalid Android package name for Google Play policy");
  }
  const token = await fetchOidcToken();
  const response = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    redirect: "error",
    body: JSON.stringify({ operation: "policy", packageName: pkg }),
  }, { attempts: 3, timeoutMs: 30_000, label: "Google Play policy" });
  if (!response.ok) throw new Error(`Google Play policy request failed (HTTP ${response.status})`);
  const data = await response.json();
  if (typeof data?.enabled !== "boolean") throw new Error("Invalid Google Play policy response");
  console.log(data.enabled && data.state === "ready");
  process.exit(0);
}

const repository = process.env.GITHUB_REPOSITORY;
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw new Error("Invalid repository");
const packageName = required("PLAY_PACKAGE", /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/);
const head = required("PLAY_HEAD", /^[0-9a-f]{40}$/);
const version = required("PLAY_VERSION", /^\d+\.\d+\.\d+$/);
const versionCode = required("PLAY_VERSION_CODE", /^[1-9]\d*$/);
const assetId = required("PLAY_ASSET_ID", /^[1-9]\d*$/);
const digest = required("PLAY_ASSET_DIGEST", /^sha256:[0-9a-f]{64}$/);
const deploymentRunId = required("DEPLOY_RUN_ID", /^[1-9]\d*$/);

async function handoff(operation, extra = {}) {
  const token = await fetchOidcToken();
  const body = {
    deploymentRunId,
    releaseAssetId: assetId,
    assetDigest: digest,
    packageName,
    version,
    versionCode,
    ...(operation ? { operation } : {}),
    ...extra,
  };
  const response = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    redirect: "error",
    body: JSON.stringify(body),
  }, { attempts: 3, timeoutMs: 30_000, label: "Google Play production handoff" });
  if (!response.ok) {
    const parsed = await response.json().catch(() => null);
    const message = typeof parsed?.message === "string" ? parsed.message.replace(/[\r\n]/g, " ").slice(0, 240) : "";
    if (response.status === 409 && parsed?.code !== "package_name_mismatch" &&
        (parsed?.status === "superseded" || /^The binary does not match this app.s latest native deployment\.?$/i.test(message))) {
      const newerBuild = findSupersedingAndroidRelease(repository, deploymentRunId, versionCode);
      if (newerBuild !== null) {
        console.log(`Deployment run ${deploymentRunId} (versionCode ${versionCode}) was superseded by newer verified Android release build #${newerBuild}; skipping stale Google Play delivery.`);
        process.exit(0);
      }
    }
    throw new Error(`Google Play production credential request failed (HTTP ${response.status})${message ? `: ${message}` : ""}`);
  }
  return response.json();
}

function playApi(accessToken) {
  const basePath = `/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;
  return async function call(method, subPath, { body, contentType = "application/json", upload = false, timeoutMs = 60_000 } = {}) {
    const path = `${upload ? "/upload" : ""}${basePath}${subPath}`;
    const url = new URL(path, playOrigin);
    if (url.origin !== playOrigin) throw new Error("Unexpected Google Play API URL");
    const headers = { Authorization: `Bearer ${accessToken}` };
    if (body !== undefined) headers["Content-Type"] = contentType;
    const response = await fetchWithRetry(url, {
      method,
      headers,
      redirect: "error",
      body: body === undefined ? undefined : (contentType === "application/json" ? JSON.stringify(body) : body),
    }, { attempts: upload ? 2 : 3, timeoutMs, label: `Google Play ${method} ${subPath}` });
    if (!response.ok) {
      const errBody = await response.json().catch(() => null);
      const errMsg = typeof errBody?.error?.message === "string" ? errBody.error.message : "";
      const err = new Error(`Google Play ${method} ${subPath}: HTTP ${response.status}${errMsg ? ` ${errMsg}` : ""}`);
      err.status = response.status;
      err.apiMessage = errMsg;
      throw err;
    }
    return response.status === 204 ? null : response.json().catch(() => null);
  };
}

function isDraftAppError(error) {
  return (error?.status === 400 || error?.status === 403) &&
    /only releases with status draft may be created on draft app/i.test(error?.apiMessage || error?.message || "");
}

function downloadVerifiedAab(scratch) {
  const aab = join(scratch, "app.aab");
  const descriptor = openSync(aab, "wx", 0o600);
  try {
    if (run("gh", ["api", `repos/${repository}/releases/assets/${assetId}`, "-H", "Accept: application/octet-stream"],
      { stdio: ["ignore", descriptor, "inherit"] }) !== 0) {
      throw new Error("Could not fetch the Android App Bundle (.aab)");
    }
  } finally {
    closeSync(descriptor);
  }
  const bytes = readFileSync(aab);
  const actual = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  if (actual !== digest) throw new Error("The Android App Bundle digest changed");
  return bytes;
}

const credentials = await handoff();
if (credentials.status === "unlinked") {
  console.log("Google Play production is not linked; skipping Google Play delivery.");
  process.exit(0);
}
if (credentials.status !== "ready" || credentials.packageName !== packageName ||
    typeof credentials.retry !== "boolean" || typeof credentials.accessToken !== "string" || !credentials.accessToken) {
  throw new Error("Invalid Google Play production credential response");
}

const hasApkFallback = credentials.hasApkFallback === true;
const api = playApi(credentials.accessToken);
let edit;
try {
  edit = await api("POST", "/edits", { body: {} });
} catch (error) {
  if (hasApkFallback && (error?.status === 404 || error?.status === 403)) {
    console.log(`Google Play app ${packageName} is not created or accessible yet (HTTP ${error.status}); keeping APK/AppDrop install.`);
    process.exit(0);
  }
  throw error;
}
const editId = edit?.id;
if (typeof editId !== "string" || !editId) throw new Error("Google Play did not return an edit ID");

const scratch = mkdtempSync(join(tmpdir(), "disposabl-play-"));
let committed = false;
try {
  const listed = await api("GET", `/edits/${encodeURIComponent(editId)}/bundles`);
  const existing = (listed?.bundles ?? []).find(bundle => Number(bundle?.versionCode) === Number(versionCode));
  if (existing && !credentials.retry) {
    throw new Error(`Google Play already has versionCode ${versionCode} without a matching upload reservation`);
  }

  if (!existing) {
    const aabBytes = downloadVerifiedAab(scratch);
    const reservation = await handoff("upload");
    if (reservation.status !== "reserved") throw new Error("Google Play upload reservation failed");
    const uploaded = await api("POST", `/edits/${encodeURIComponent(editId)}/bundles?uploadType=media`, {
      body: aabBytes,
      contentType: "application/octet-stream",
      upload: true,
      timeoutMs: 180_000,
    });
    if (Number(uploaded?.versionCode) !== Number(versionCode)) {
      throw new Error(`Google Play returned unexpected versionCode ${uploaded?.versionCode} (expected ${versionCode})`);
    }
  } else {
    console.log(`Resuming the reserved Android ${version} (${versionCode}) upload.`);
  }

  const releaseName = `${version} (${versionCode})`;
  let releaseStatus = "completed";
  async function assignAndCommit(status) {
    await api("PUT", `/edits/${encodeURIComponent(editId)}/tracks/${track}`, {
      body: {
        track,
        releases: [{
          name: releaseName,
          versionCodes: [String(versionCode)],
          status,
        }],
      },
    });
    await api("POST", `/edits/${encodeURIComponent(editId)}:commit`);
  }

  try {
    await assignAndCommit("completed");
  } catch (error) {
    if (!isDraftAppError(error) || !hasApkFallback) throw error;
    console.warn("Google Play app is still in draft state; uploading to internal testing track as a draft release.");
    releaseStatus = "draft";
    await assignAndCommit("draft");
  }
  committed = true;

  let summary;
  if (releaseStatus === "completed") {
    const finished = await handoff("finish", { releaseStatus: "completed" });
    if (finished?.status !== "recorded" || typeof finished?.url !== "string" || !finished.url) {
      throw new Error("Google Play delivery succeeded, but Disposabl could not record the Play testing URL.");
    }
    summary = `Google Play internal testing confirmed for Android ${version} (${versionCode}) from ${head.slice(0, 12)}. Link: ${finished.url}. Bundle: ${digest}.`;
  } else {
    summary = `Google Play internal testing draft uploaded for Android ${version} (${versionCode}) from ${head.slice(0, 12)} (complete first rollout in Play Console to switch from APK fallback to Google Play internal testing link). Bundle: ${digest}.`;
  }
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
} finally {
  if (!committed) {
    await api("DELETE", `/edits/${encodeURIComponent(editId)}`).catch(() => {});
  }
  rmSync(scratch, { recursive: true, force: true });
}
