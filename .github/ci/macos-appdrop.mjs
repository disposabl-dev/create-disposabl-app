import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findSupersedingAppDropBuild, findSupersedingMacosCandidate } from "./superseded-deploy.mjs";

const endpoint = "https://www.disposabl.dev/github/macos-appdrop";
const origin = "https://appdrop.app";
const dropLink = /^https:\/\/appdrop\.app\/d\/([A-Za-z0-9]+)$/;
const retryBaseMs = Number.isFinite(Number(process.env.CI_RETRY_DELAY_MS)) ? Math.max(0, Number(process.env.CI_RETRY_DELAY_MS)) : 1500;
const retryableStatuses = new Set([408, 429, 500, 502, 503, 504]);

async function fetchWithRetry(url, init = {}, { attempts = 3, timeoutMs = 120_000, label = "Request" } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { redirect: "error", ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (retryableStatuses.has(response.status) && attempt < attempts) {
        const waitMs = retryBaseMs * attempt;
        console.warn(`${label} returned HTTP ${response.status} (attempt ${attempt}/${attempts}); retrying in ${waitMs}ms...`);
        await Bun.sleep(waitMs);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      const transient = error?.name === "TimeoutError" || error?.name === "AbortError" || error instanceof TypeError;
      if (!transient || attempt >= attempts) throw error;
      const waitMs = retryBaseMs * attempt;
      console.warn(`${label} failed (${error?.name || "network error"}, attempt ${attempt}/${attempts}); retrying in ${waitMs}ms...`);
      await Bun.sleep(waitMs);
    }
  }
  throw lastError;
}

async function request(body) {
  const oidc = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidc.searchParams.set("audience", endpoint);
  const auth = await fetchWithRetry(oidc, { headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } }, { timeoutMs: 30_000, label: "GitHub OIDC token" });
  if (!auth.ok) throw new Error("GitHub could not authorize Mac publication");
  const { value } = await auth.json();
  const response = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${value}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, { timeoutMs: 30_000, label: "Mac publication authorization" });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data?.message === "string" ? data.message.replace(/[\r\n]/g, " ").slice(0, 180) : "";
    if (response.status === 409 && data?.code !== "bundle_id_mismatch" &&
        (data?.status === "superseded" || /^(?:The binary does not match the latest Mac deployment|A newer Mac build is available)\.?$/i.test(message)) &&
        process.env.GITHUB_REPOSITORY && body.deploymentRunId && body.buildNumber) {
      const newer = findSupersedingMacosCandidate(process.env.GITHUB_REPOSITORY, body.deploymentRunId, body.buildNumber);
      if (newer !== null) {
        console.log(`Mac publication for deployment run ${body.deploymentRunId} (build ${body.buildNumber}) was superseded by newer build #${newer}; skipping.`);
        return { superseded: true };
      }
    }
    throw new Error(`Mac publication authorization failed (HTTP ${response.status})${message ? `: ${message}` : ""}`);
  }
  return data;
}

async function info(id) {
  const response = await fetchWithRetry(`${origin}/api/drops/${id}`, {}, { timeoutMs: 30_000, label: "AppDrop release info" });
  if (!response.ok) throw new Error(`Could not read AppDrop release (HTTP ${response.status})`);
  return response.json();
}

async function digest(id, revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("AppDrop returned an invalid revision");
  const response = await fetchWithRetry(`${origin}/api/drops/${id}/file?revision=${revision}`, {}, { timeoutMs: 120_000, label: "AppDrop archive verification" });
  if (!response.ok || !response.body) throw new Error(`Could not verify AppDrop download (HTTP ${response.status})`);
  const hash = createHash("sha256");
  for await (const chunk of response.body) hash.update(chunk);
  return hash.digest("hex");
}

const [operation, archive] = process.argv.slice(2);
if (operation === "policy") {
  const { enabled } = await request({ operation });
  if (typeof enabled !== "boolean") throw new Error("Invalid macOS release policy");
  console.log(enabled);
} else if (operation === "publish") {
  const { DEPLOY_RUN_ID: deploymentRunId, RELEASE_BUILD: buildNumber, RELEASE_BUNDLE: bundleId,
    RELEASE_HEAD: head, RELEASE_DIGEST: expected } = process.env;
  if (!archive || !/^[1-9]\d*$/.test(deploymentRunId ?? "") || !/^[1-9]\d*$/.test(buildNumber ?? "") ||
      !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId ?? "") || !/^[a-f0-9]{40}$/.test(head ?? "") ||
      !/^[a-f0-9]{64}$/.test(expected ?? "")) {
    throw new Error("Expected a verified notarized Mac archive and production build");
  }
  const candidate = { deploymentRunId, buildNumber, bundleId };
  const prepared = await request({ operation: "prepare", ...candidate });
  if (prepared?.superseded) process.exit(0);
  const { url: existingUrl, manageKey } = prepared;
  const existingId = dropLink.exec(existingUrl ?? "")?.[1];
  if (existingUrl && (!existingId || typeof manageKey !== "string" || !/^[!-~]+$/.test(manageKey))) {
    throw new Error("Invalid stable macOS AppDrop link");
  }
  let url = existingUrl;
  let createdKey;
  const current = existingId ? await info(existingId) : null;
  if (current && (current.bundleId !== bundleId || !/^[1-9]\d*$/.test(current.version ?? "") ||
      Number(current.version) > Number(buildNumber))) {
    if (current.bundleId === bundleId && /^[1-9]\d*$/.test(current.version ?? "") &&
        Number(current.version) > Number(buildNumber) && process.env.GITHUB_REPOSITORY &&
        findSupersedingAppDropBuild(process.env.GITHUB_REPOSITORY, buildNumber, current.version, {
          expectedBundleId: bundleId,
          liveBundleId: current.bundleId,
          platform: "macos",
        }) !== null) {
      console.log(`Mac AppDrop link already serves newer verified main build #${current.version} (superseded build #${buildNumber}); skipping.`);
      process.exit(0);
    }
    throw new Error("The Mac AppDrop link belongs to a different app or has a newer build");
  }
  if (!current || String(current.version) !== buildNumber || await digest(existingId, current.revision) !== expected) {
    const home = mkdtempSync(join(process.env.RUNNER_TEMP, "macos-appdrop-"));
    try {
      const updateArgs = existingUrl ? ["--update", existingUrl, ...(String(current.version) === buildNumber ? ["--force"] : [])] : [];
      // Keep CI authentication out of the AppDrop process.
      const env = { PATH: process.env.PATH, HOME: home, APPDROP_HOME: home, APPDROP_MANAGE_KEY: manageKey ?? "" };
      let result;
      for (let attempt = 1; attempt <= 2; attempt++) {
        result = spawnSync("bunx", ["--bun", "appdrop@0.12.0", archive, "--origin", origin, "--json",
          "--label", head.slice(0, 7), ...updateArgs], {
          encoding: "utf8", timeout: 240_000, env,
        });
        if (result.status === 0) break;
        if (attempt === 1) await Bun.sleep(retryBaseMs || 1500);
      }
      if (result.status !== 0) throw new Error("AppDrop could not upload the notarized Mac archive");
      const drop = JSON.parse(result.stdout);
      if (!dropLink.test(drop.url ?? "") || (existingUrl && drop.url !== existingUrl) ||
          drop.bundleId !== bundleId || String(drop.version) !== buildNumber) {
        throw new Error("AppDrop returned an unexpected release identity");
      }
      url = drop.url;
      if (!existingUrl) {
        if (typeof drop.manageKey !== "string" || !/^[!-~]+$/.test(drop.manageKey)) throw new Error("AppDrop did not return a management key");
        createdKey = drop.manageKey;
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }
  const id = dropLink.exec(url)?.[1];
  const accepted = await info(id);
  if (String(accepted.version) !== buildNumber || accepted.bundleId !== bundleId ||
      accepted.label !== head.slice(0, 7) || await digest(id, accepted.revision) !== expected) {
    throw new Error("AppDrop did not serve the verified notarized ZIP");
  }
  const finished = await request({ operation: "finish", ...candidate, url, ...(createdKey ? { manageKey: createdKey } : {}) });
  if (finished?.superseded) process.exit(0);
  console.log(`AppDrop is serving the notarized macOS build ${buildNumber} at ${url}`);
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, `[Download notarized macOS build ${buildNumber}](${url})\n`, { flag: "a" });
} else {
  throw new Error("Expected policy or publish");
}
