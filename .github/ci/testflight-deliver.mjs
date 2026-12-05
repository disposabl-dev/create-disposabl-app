import { spawnSync } from "node:child_process";
import { createHash, sign } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repository = process.env.GITHUB_REPOSITORY;
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw new Error("Invalid repository");
const bundle = required("TESTFLIGHT_BUNDLE", /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);
const signer = join(dirname(fileURLToPath(import.meta.url)), "testflight-sign.sh");
const appleOrigin = "https://api.appstoreconnect.apple.com";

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

function appStoreApi({ keyId, issuerId, privateKey }) {
  return async (path, body) => {
    const url = new URL(path, appleOrigin);
    if (url.origin !== appleOrigin) throw new Error("Unexpected App Store Connect URL");
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const iat = Math.floor(Date.now() / 1000);
    const input = encode({ alg: "ES256", kid: keyId, typ: "JWT" }) + "." +
      encode({ iss: issuerId, iat, exp: iat + 600, aud: "appstoreconnect-v1" });
    const token = input + "." + sign("sha256", Buffer.from(input), {
      key: privateKey, dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`App Store Connect ${url.pathname}: HTTP ${response.status} ${error.errors?.[0]?.code ?? ""}`);
    }
    return response.status === 204 ? null : response.json();
  };
}

async function records(api, path) {
  const all = [];
  while (path) {
    const page = await api(path);
    all.push(...page.data);
    path = page.links?.next;
  }
  return all;
}

async function findBuild(api, app, version, number) {
  const params = new URLSearchParams({ "filter[app]": app, "filter[version]": number, include: "preReleaseVersion" });
  let path = `/v1/builds?${params}`;
  const matches = [];
  while (path) {
    const page = await api(path);
    for (const build of page.data) {
      const release = page.included?.find(item => item.id === build.relationships?.preReleaseVersion?.data?.id);
      if (!release) throw new Error("App Store Connect returned a build without its marketing version");
      if (release.attributes.platform === "IOS" && release.attributes.version === version && build.attributes.version === number) {
        matches.push(build);
      }
    }
    path = page.links?.next;
  }
  if (matches.length > 1) throw new Error("App Store Connect returned multiple matching iOS builds");
  return matches[0];
}

async function waitForBuild(api, app, version, number) {
  for (let attempt = 0; attempt < 48; attempt++) {
    const build = await findBuild(api, app, version, number);
    if (build?.attributes.expired) throw new Error("The uploaded iOS build has expired in TestFlight");
    if (build?.attributes.processingState === "VALID") return build;
    if (["FAILED", "INVALID"].includes(build?.attributes.processingState)) {
      throw new Error(`Apple rejected iOS build ${number} during processing`);
    }
    await Bun.sleep(15_000);
  }
  throw new Error("Apple has not processed the build yet. Rerun to check its status.");
}

async function assignBuild(api, group, build) {
  const groups = () => records(api, `/v1/builds/${build}/betaGroups?limit=200`);
  if (!group.attributes.hasAccessToAllBuilds && !(await groups()).some(item => item.id === group.id)) {
    try {
      await api(`/v1/betaGroups/${group.id}/relationships/builds`, { data: [{ type: "builds", id: build }] });
    } catch (error) {
      if (!(await groups()).some(item => item.id === group.id)) throw error;
    }
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await api(`/v1/builds/${build}/buildBetaDetail`);
    const state = result.data.attributes.internalBuildState;
    if (state === "IN_BETA_TESTING" &&
        (group.attributes.hasAccessToAllBuilds || (await groups()).some(item => item.id === group.id))) return;
    if (["MISSING_EXPORT_COMPLIANCE", "EXPIRED", "PROCESSING_EXCEPTION"].includes(state)) {
      throw new Error(`TestFlight cannot distribute this build internally: ${state}`);
    }
    await Bun.sleep(15_000);
  }
  throw new Error("Apple processed the build but has not confirmed internal testing. Check the internal group and rerun.");
}

async function uploadCandidate({ keyId, issuerId, privateKey, assetId, digest, signing, reserve }) {
  const scratch = mkdtempSync(join(tmpdir(), "disposabl-testflight-"));
  try {
    const ipa = join(scratch, "deploy.ipa");
    const descriptor = openSync(ipa, "wx", 0o600);
    try {
      if (run("gh", ["api", `repos/${repository}/releases/assets/${assetId}`, "-H", "Accept: application/octet-stream"],
        { stdio: ["ignore", descriptor, "inherit"] }) !== 0) throw new Error("Could not fetch the iOS deploy IPA");
    } finally {
      closeSync(descriptor);
    }
    const actual = "sha256:" + createHash("sha256").update(readFileSync(ipa)).digest("hex");
    if (actual !== digest) throw new Error("The iOS deploy artifact digest changed");
    const signed = join(scratch, "app.ipa");
    if (run("bash", [signer, ipa, signed, scratch, bundle], { env: { ...process.env, IOS_DISTRIBUTION_P12: signing.p12, IOS_DISTRIBUTION_PASSWORD: signing.password, IOS_APP_STORE_PROFILE: signing.profile } }) !== 0) {
      throw new Error("The iOS deploy IPA could not be signed for the App Store");
    }
    const auth = join(scratch, `AuthKey_${keyId}.p8`);
    writeFileSync(auth, privateKey, { mode: 0o600 });
    await reserve();
    return run("xcrun", ["altool", "--upload-package", signed, "--api-key", keyId, "--api-issuer", issuerId,
      "--p8-file-path", auth]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const head = required("TESTFLIGHT_HEAD", /^[0-9a-f]{40}$/);
const version = required("TESTFLIGHT_VERSION", /^\d+\.\d+\.\d+$/);
const number = required("TESTFLIGHT_BUILD", /^\d+$/);
const assetId = required("TESTFLIGHT_ASSET_ID", /^\d+$/);
const digest = required("TESTFLIGHT_ASSET_DIGEST", /^sha256:[0-9a-f]{64}$/);
const deploymentRunId = required("DEPLOY_RUN_ID", /^[1-9]\d*$/);
const endpoint = "https://www.disposabl.dev/github/apple-production";
async function handoff(operation) {
  const oidcUrl = new URL(required("ACTIONS_ID_TOKEN_REQUEST_URL"));
  oidcUrl.searchParams.set("audience", endpoint);
  const oidcResponse = await fetch(oidcUrl, { headers: { Authorization: `Bearer ${required("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}` }, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!oidcResponse.ok) throw new Error("GitHub OIDC token request failed");
  const oidc = await oidcResponse.json();
  if (typeof oidc.value !== "string" || !oidc.value) throw new Error("GitHub OIDC response missing token");
  const body = { deploymentRunId, releaseAssetId: assetId, assetDigest: digest, bundleId: bundle, version, buildNumber: number, ...(operation ? { operation } : {}) };
  const response = await fetch(endpoint, { method: "POST", headers: { Authorization: `Bearer ${oidc.value}`, "Content-Type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(30000), body: JSON.stringify(body) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = typeof body?.message === "string" ? body.message.replace(/[\r\n]/g, " ").slice(0, 240) : "";
    throw new Error(`Apple production credential request failed (HTTP ${response.status})${message ? `: ${message}` : ""}`);
  }
  return response.json();
}
const credentials = await handoff();
if (credentials.status === "unlinked") { console.log("Apple production is not linked; skipping TestFlight delivery."); process.exit(0); }
if (credentials.status !== "ready" || credentials.bundleId !== bundle || typeof credentials.retry !== "boolean" || !["keyId", "issuerId", "privateKey", "p12", "password", "profile", "internalGroupId"].every(k => typeof credentials[k] === "string" && credentials[k])) throw new Error("Invalid Apple production credential response");
const { keyId, issuerId, privateKey, internalGroupId: groupId } = credentials;
if (!/^[A-Z0-9]+$/.test(keyId) || !/^[0-9a-f-]{36}$/i.test(issuerId)) throw new Error("Invalid App Store Connect identity");
const api = appStoreApi({ keyId, issuerId, privateKey });
const apps = await records(api, `/v1/apps?${new URLSearchParams({ "filter[bundleId]": bundle })}`);
if (apps.length !== 1 || apps[0].attributes.bundleId !== bundle) {
  throw new Error(`The App Store Connect key must have access to ${bundle}`);
}
const app = apps[0].id;
const groups = (await records(api, `/v1/apps/${app}/betaGroups?limit=200`))
  .filter(item => item.attributes.isInternalGroup);
const group = groupId ? groups.find(item => item.id === groupId) : groups.length === 1 ? groups[0] : null;
if (!group) throw new Error("Set TESTFLIGHT_INTERNAL_GROUP_ID to an internal TestFlight group for Disposabl");

let existing = await findBuild(api, app, version, number);
if (existing && !credentials.retry) throw new Error("Apple already has this version and build without a matching upload reservation");
if (!existing && credentials.retry) {
  // An earlier upload may have reached Apple before its response was lost.
  for (let attempt = 0; attempt < 12 && !existing; attempt++) {
    await Bun.sleep(15_000);
    existing = await findBuild(api, app, version, number);
  }
}
if (!existing) {
  const reserve = async () => {
    const result = await handoff("upload");
    if (result.status !== "reserved") throw new Error("Apple upload reservation failed");
  };
  const result = await uploadCandidate({ keyId, issuerId, privateKey, assetId, digest, signing: credentials, reserve });
  if (result !== 0) console.log("The uploader returned an error. Checking whether Apple received the build.");
} else {
  console.log(`Resuming the reserved iOS ${version} (${number}) upload.`);
}
const build = await waitForBuild(api, app, version, number);
await assignBuild(api, group, build.id);
const summary = `Internal TestFlight confirmed for iOS ${version} (${number}) from ${head.slice(0, 12)}. Deploy IPA: ${digest}.`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
