import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadVerifiedGhAsset, fetchWithRetry, isTransientError, oidcHandoff, requiredEnv } from "./repack-common.mjs";
import { findSupersedingIosRelease } from "./superseded-deploy.mjs";

const run = (cmd, args, opts = {}) => { const c = spawnSync(cmd, args, { stdio: "inherit", ...opts }); if (c.error) throw c.error; return c.status; };
const repository = process.env.GITHUB_REPOSITORY;
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw new Error("Invalid repository");
const bundle = requiredEnv("TESTFLIGHT_BUNDLE", /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/), head = requiredEnv("TESTFLIGHT_HEAD", /^[0-9a-f]{40}$/);
const version = requiredEnv("TESTFLIGHT_VERSION", /^\d+\.\d+\.\d+$/), number = requiredEnv("TESTFLIGHT_BUILD", /^\d+$/);
const assetId = requiredEnv("TESTFLIGHT_ASSET_ID", /^\d+$/), digest = requiredEnv("TESTFLIGHT_ASSET_DIGEST", /^sha256:[0-9a-f]{64}$/);
const deploymentRunId = requiredEnv("DEPLOY_RUN_ID", /^[1-9]\d*$/), signer = join(dirname(fileURLToPath(import.meta.url)), "testflight-sign.sh");
const appleOrigin = "https://api.appstoreconnect.apple.com", endpoint = "https://www.disposabl.dev/github/apple-production";

function appStoreApi({ keyId, issuerId, privateKey }) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return async (path, body) => {
    const url = new URL(path, appleOrigin);
    if (url.origin !== appleOrigin) throw new Error("Unexpected App Store Connect URL");
    const iat = Math.floor(Date.now() / 1000), input = `${b64({ alg: "ES256", kid: keyId, typ: "JWT" })}.${b64({ iss: issuerId, iat, exp: iat + 600, aud: "appstoreconnect-v1" })}`;
    const token = `${input}.${sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined }, { label: `App Store Connect ${url.pathname}` });
    if (!res.ok) throw new Error(`App Store Connect ${url.pathname}: HTTP ${res.status} ${(await res.json().catch(() => ({}))).errors?.[0]?.code ?? ""}`);
    return res.status === 204 ? null : res.json();
  };
}
const records = async (api, path) => { const all = []; for (; path; ) { const p = await api(path); all.push(...p.data); path = p.links?.next; } return all; };

async function findBuild(api, app) {
  const matches = [];
  for (let path = `/v1/builds?${new URLSearchParams({ "filter[app]": app, "filter[version]": number, include: "preReleaseVersion" })}`; path; ) {
    const page = await api(path);
    for (const build of page.data) {
      const rel = page.included?.find((i) => i.id === build.relationships?.preReleaseVersion?.data?.id);
      if (!rel) throw new Error("App Store Connect returned a build without its marketing version");
      if (rel.attributes.platform === "IOS" && rel.attributes.version === version && build.attributes.version === number) matches.push(build);
    }
    path = page.links?.next;
  }
  if (matches.length > 1) throw new Error("App Store Connect returned multiple matching iOS builds");
  return matches[0];
}

async function pollUntil(attempts, label, timeoutMsg, check) {
  for (let i = 0, errors = 0; i < attempts; i++) {
    try { const res = await check(); errors = 0; if (res !== undefined) return res; } catch (error) {
      if (!isTransientError(error) || ++errors >= 3) throw error;
      console.warn(`Transient App Store Connect poll error while ${label} (${error?.name || "network error"}); retrying...`);
    }
    await Bun.sleep(15_000);
  }
  throw new Error(timeoutMsg);
}

const handoff = (operation, extra = {}) => oidcHandoff(
  endpoint, { deploymentRunId, releaseAssetId: assetId, assetDigest: digest, bundleId: bundle, version, buildNumber: number, ...(operation ? { operation } : {}), ...extra },
  {
    label: "Apple production handoff", mismatchCode: "bundle_id_mismatch", errPrefix: "Apple production credential request failed",
    findNewer: () => findSupersedingIosRelease(repository, deploymentRunId, number),
    onSuperseded: (n) => { console.log(`Deployment run ${deploymentRunId} (build ${number}) was superseded by newer verified iOS release build #${n}; skipping stale TestFlight delivery.`); process.exit(0); },
  },
);

const credentials = await handoff();
if (credentials.status === "unlinked") { console.log("Apple production is not linked; skipping TestFlight delivery."); process.exit(0); }
if (credentials.status === "app_not_created") { console.log(`App Store Connect app for ${bundle} is not created yet; keeping IPA/AppDrop install and skipping TestFlight delivery.`); process.exit(0); }
if (credentials.status !== "ready" || credentials.bundleId !== bundle || typeof credentials.retry !== "boolean" || !["keyId", "issuerId", "privateKey", "p12", "password", "profile", "internalGroupId"].every((k) => typeof credentials[k] === "string" && credentials[k])) throw new Error("Invalid Apple production credential response");
const { keyId, issuerId, privateKey, internalGroupId: groupId } = credentials;
if (!/^[A-Z0-9]+$/.test(keyId) || !/^[0-9a-f-]{36}$/i.test(issuerId)) throw new Error("Invalid App Store Connect identity");

const api = appStoreApi({ keyId, issuerId, privateKey }), apps = await records(api, `/v1/apps?${new URLSearchParams({ "filter[bundleId]": bundle })}`);
if (apps.length !== 1 || apps[0].attributes.bundleId !== bundle) throw new Error(`The App Store Connect key must have access to ${bundle}`);
const app = apps[0].id, groups = (await records(api, `/v1/apps/${app}/betaGroups?limit=200`)).filter((i) => i.attributes.isInternalGroup);
const group = groupId ? groups.find((i) => i.id === groupId) : groups.length === 1 ? groups[0] : null;
if (!group) throw new Error("Set TESTFLIGHT_INTERNAL_GROUP_ID to an internal TestFlight group for Disposabl");

let existing = await findBuild(api, app);
if (existing && !credentials.retry) throw new Error("Apple already has this version and build without a matching upload reservation");
if (!existing && credentials.retry) for (let i = 0; i < 12 && !existing; i++) { await Bun.sleep(15_000); existing = await findBuild(api, app); }
if (!existing) {
  const scratch = mkdtempSync(join(tmpdir(), "disposabl-testflight-"));
  try {
    const ipa = join(scratch, "deploy.ipa"), signed = join(scratch, "app.ipa"), auth = join(scratch, `AuthKey_${keyId}.p8`);
    await downloadVerifiedGhAsset(["api", `repos/${repository}/releases/assets/${assetId}`, "-H", "Accept: application/octet-stream"], ipa, digest, "Could not fetch the iOS deploy IPA", "The iOS deploy artifact digest changed");
    if (run("bash", [signer, ipa, signed, scratch, bundle], { env: { ...process.env, IOS_DISTRIBUTION_P12: credentials.p12, IOS_DISTRIBUTION_PASSWORD: credentials.password, IOS_APP_STORE_PROFILE: credentials.profile } }) !== 0) throw new Error("The iOS deploy IPA could not be signed for the App Store");
    writeFileSync(auth, privateKey, { mode: 0o600 });
    if ((await handoff("upload")).status !== "reserved") throw new Error("Apple upload reservation failed");
    if (run("xcrun", ["altool", "--upload-package", signed, "--api-key", keyId, "--api-issuer", issuerId, "--p8-file-path", auth]) !== 0) console.log("The uploader returned an error. Checking whether Apple received the build.");
  } finally { rmSync(scratch, { recursive: true, force: true }); }
} else console.log(`Resuming the reserved iOS ${version} (${number}) upload.`);

const build = await pollUntil(48, `waiting for build ${number}`, "Apple has not processed the build yet. Rerun to check its status.", async () => {
  const b = await findBuild(api, app);
  if (b?.attributes.expired) throw new Error("The uploaded iOS build has expired in TestFlight");
  if (b?.attributes.processingState === "VALID") return b;
  if (["FAILED", "INVALID"].includes(b?.attributes.processingState)) throw new Error(`Apple rejected iOS build ${number} during processing`);
});
const hasGroup = async () => group.attributes.hasAccessToAllBuilds || (await records(api, `/v1/builds/${build.id}/betaGroups?limit=200`)).some((i) => i.id === group.id);
if (!(await hasGroup())) try { await api(`/v1/betaGroups/${group.id}/relationships/builds`, { data: [{ type: "builds", id: build.id }] }); } catch (e) { if (!(await hasGroup())) throw e; }
await pollUntil(20, "confirming beta detail", "Apple processed the build but has not confirmed internal testing. Check the internal group and rerun.", async () => {
  const state = (await api(`/v1/builds/${build.id}/buildBetaDetail`)).data.attributes.internalBuildState;
  if (state === "IN_BETA_TESTING" && await hasGroup()) return true;
  if (["MISSING_EXPORT_COMPLIANCE", "EXPIRED", "PROCESSING_EXCEPTION"].includes(state)) throw new Error(`TestFlight cannot distribute this build internally: ${state}`);
});

const finished = await handoff("finish", { appleAppId: app }).catch((e) => { console.warn(`::warning::TestFlight build confirmed, but could not record TestFlight update metadata: ${e?.message || e}`); return null; });
const summary = `Internal TestFlight confirmed for iOS ${version} (${number}) from ${head.slice(0, 12)}.${finished?.url ? ` Link: ${finished.url}.` : ""} Deploy IPA: ${digest}.`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
