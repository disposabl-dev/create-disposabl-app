import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, openSync, closeSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const recover = process.env.RECOVER_EXISTING_MACOS === "true";
const endpoint = new URL(recover ? "/github/macos-appdrop" : "/github/apple-production", "https://www.disposabl.dev").href;
const { DEPLOY_RUN_ID: runId, GITHUB_REPOSITORY: repo, RUNNER_TEMP: runnerTemp } = process.env;
if (!/^\d+$/.test(runId ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !runnerTemp) {
  throw new Error("Expected the originating Deploy app run and repository");
}

function command(executable, args, { stdout, ...options } = {}) {
  const result = spawnSync(executable, args, { ...options, stdio: [options.input !== undefined ? "pipe" : "ignore", stdout ?? "pipe", "inherit"], encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${executable} failed (${result.status ?? result.error?.code ?? "spawn"})`);
  return result.stdout;
}
const get = path => JSON.parse(command("gh", ["api", `repos/${repo}/${path}`]));
const run = get(`actions/runs/${runId}`);
if (String(run.id) !== runId || run.name !== "Deploy app" || run.path !== ".github/workflows/deploy.yml" ||
    run.event !== "push" || run.head_branch !== "main" || run.head_repository.full_name !== repo ||
    (run.conclusion !== "success" && !(recover && run.status === "in_progress")) ||
    !/^[a-f0-9]{40}$/.test(run.head_sha ?? "")) {
  throw new Error("Expected a successful main Deploy app run");
}
const name = `exact-macos-candidate-${run.id}-${run.run_attempt}`;
const { artifacts } = recover ? { artifacts: [] } : get(`actions/runs/${runId}/artifacts?name=${name}`);
if (!recover && !artifacts.length) {
  console.log("This deployment did not build a new Mac binary.");
  process.exit(0);
}
const [artifact] = artifacts;
if (!recover && (artifacts.length !== 1 || artifact.name !== name || artifact.expired || !Number.isSafeInteger(artifact.id) ||
    !/^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? ""))) {
  throw new Error("The deployment's Mac artifact could not be verified");
}
const manifest = JSON.parse(Buffer.from(get(`contents/apps/apps/app.json?ref=${run.head_sha}`).content, "base64").toString("utf8"));
const version = manifest.version;
const bundleId = manifest.app?.id ?? manifest.id;
const build = String(run.run_number + (repo === "disposabl-dev/disposabl" ? 200 : 0));
if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId ?? "") ||
    !/^[1-9]\d*$/.test(build)) throw new Error("Invalid version or bundle ID for the Mac release");

const retryBaseMs = Number.isFinite(Number(process.env.CI_RETRY_DELAY_MS)) ? Math.max(0, Number(process.env.CI_RETRY_DELAY_MS)) : 1500;
const retryableStatuses = new Set([408, 429, 500, 502, 503, 504]);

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
      const transient = error?.name === "TimeoutError" || error?.name === "AbortError" || error instanceof TypeError;
      if (!transient || attempt >= attempts) throw error;
      const waitMs = retryBaseMs * attempt;
      console.warn(`${label} failed (${error?.name || "network error"}, attempt ${attempt}/${attempts}); retrying in ${waitMs}ms...`);
      await Bun.sleep(waitMs);
    }
  }
  throw lastError;
}

function findNewerMainDeploy() {
  try {
    const res = get(`actions/workflows/deploy.yml/runs?branch=main&event=push&status=completed&per_page=15`);
    const newerSuccess = (res?.workflow_runs ?? [])
      .filter(r => r && r.id !== run.id && r.conclusion === "success" && Number(r.run_number) > Number(run.run_number))
      .slice(0, 5);
    // Require concrete evidence that a newer successful main deploy actually built a newer Mac candidate artifact.
    for (const r of newerSuccess) {
      const artifactName = `exact-macos-candidate-${r.id}-${r.run_attempt}`;
      const found = get(`actions/runs/${r.id}/artifacts?name=${artifactName}`);
      if ((found?.artifacts ?? []).some(a => a && a.name === artifactName && !a.expired)) {
        return Number(r.run_number);
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function credentials(payload) {
  const oidcUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidcUrl.searchParams.set("audience", endpoint);
  const oidc = await fetchWithRetry(oidcUrl, { redirect: "error",
    headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } }, { attempts: 3, timeoutMs: 30_000, label: "GitHub OIDC token" });
  if (!oidc.ok) throw new Error("GitHub OIDC token request failed");
  const { value } = await oidc.json();
  const handoff = await fetchWithRetry(endpoint, {
    method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${value}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, { attempts: 3, timeoutMs: 30_000, label: "Mac signing credential request" });
  const signing = await handoff.json().catch(() => null);
  if (!handoff.ok) {
    const message = typeof signing?.message === "string" ? signing.message.replace(/[\r\n]/g, " ").slice(0, 180) : "";
    if (handoff.status === 409 && /does not match this app.s latest native deployment/i.test(message)) {
      const newer = findNewerMainDeploy();
      if (newer !== null) {
        console.log(`Deployment run ${runId} (build ${build}) was superseded by newer main deployment #${newer}; skipping stale macOS notarization.`);
        return { status: "superseded" };
      }
    }
    throw new Error(`Mac signing credential request failed (HTTP ${handoff.status})${message ? `: ${message}` : ""}`);
  }
  return signing;
}

const work = mkdtempSync(join(runnerTemp, "apple-macos-"));
const keychain = join(work, "signing.keychain-db");
const keychainPassword = randomBytes(24).toString("base64url");
let createdKeychain = false;
try {
  let signing;
  const input = join(work, "app.zip");
  if (recover) {
    signing = await credentials({ operation: "candidate", deploymentRunId: runId, bundleId, buildNumber: build });
    if (signing?.status !== "ready" ||
        !/^https:\/\/appdrop\.app\/api\/drops\/[A-Za-z0-9]+\/file\?revision=[1-9][0-9]*$/.test(signing.downloadUrl ?? "")) {
      throw new Error("The connected Mac build is unavailable on AppDrop");
    }
    const download = await fetch(signing.downloadUrl, { redirect: "error", signal: AbortSignal.timeout(180_000) });
    if (!download.ok || !download.body) throw new Error("Could not read the current AppDrop Mac archive");
    await Bun.write(input, download);
  } else {
    const archive = join(work, "candidate.zip");
    const fd = openSync(archive, "wx", 0o600);
    try {
      command("gh", ["api", `repos/${repo}/actions/artifacts/${artifact.id}/zip`], { stdout: fd });
    } finally {
      closeSync(fd);
    }
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(archive)) digest.update(chunk);
    if (`sha256:${digest.digest("hex")}` !== artifact.digest) throw new Error("The Mac archive digest changed");
    if (command("unzip", ["-Z1", archive]).trim() !== "app.zip") throw new Error("Unexpected files in the Mac artifact");
    command("unzip", ["-q", archive, "-d", work]);
  }

  const entries = command("unzip", ["-Z1", input]).trim().split("\n");
  const appRoot = entries[0]?.split("/")[0];
  if (!appRoot?.endsWith(".app") || !entries.every(entry =>
    entry.startsWith(`${appRoot}/`) && !entry.split("/").some(part => part === ".." || part === "."))) {
    throw new Error("The Mac artifact must contain a single app bundle");
  }
  const extracted = join(work, "unpacked");
  command("ditto", ["-x", "-k", input, extracted]);
  if (!readdirSync(extracted, { withFileTypes: true }).some(entry => entry.name === appRoot && entry.isDirectory())) {
    throw new Error("The Mac app bundle did not extract correctly");
  }
  const app = join(extracted, appRoot);
  const appPath = realpathSync(app);
  function checkBundle(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) checkBundle(path);
      else if (item.isSymbolicLink() && !realpathSync(path).startsWith(appPath + sep)) {
        throw new Error("The Mac app contains a link outside its bundle");
      } else if (!item.isSymbolicLink() && !item.isFile()) {
        throw new Error("The Mac app contains an unsupported file type");
      }
    }
  }
  checkBundle(app);
  const info = JSON.parse(command("plutil", ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")]));
  const receipt = JSON.parse(readFileSync(join(app, "Contents", "Resources", "receipt.json"), "utf8"));
  if (info.CFBundleIdentifier !== bundleId || info.CFBundleShortVersionString !== version ||
      String(info.CFBundleVersion) !== build || !receipt.build?.compat) {
    throw new Error("The Mac app's bundle ID, version, build, or Exact receipt does not match the deployment");
  }

  if (!recover) signing = await credentials({ platform: "macos", deploymentRunId: runId,
    releaseAssetId: String(artifact.id), assetDigest: artifact.digest, bundleId, version, buildNumber: build });
  if (signing?.status === "unlinked" || signing?.status === "superseded") {
    if (signing.status === "unlinked") console.log("No macOS Developer ID certificate is connected for this app.");
    process.exitCode = 0;
  } else {
    if (signing?.status !== "ready" || signing.bundleId !== bundleId || !/^[A-F0-9]{40}$/.test(signing.identity ?? "") ||
        !["p12", "password", "keyId", "issuerId", "privateKey"].every(key => typeof signing[key] === "string" && signing[key])) {
      throw new Error("Invalid Mac signing credential response");
    }
    // Use a separate directory for credentials and never execute code from the app ZIP.
    const p12 = join(work, "identity.p12");
    const p8 = join(work, "notary.p8");
    writeFileSync(p12, Buffer.from(signing.p12, "base64"), { mode: 0o600 });
    writeFileSync(p8, signing.privateKey, { mode: 0o600 });
    command("security", ["create-keychain", "-p", keychainPassword, keychain]);
    createdKeychain = true;
    command("security", ["unlock-keychain", "-p", keychainPassword, keychain]);
    command("security", ["import", p12, "-P", signing.password, "-k", keychain, "-T", "/usr/bin/codesign"]);
    command("security", ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychain]);
    const searchList = command("security", ["list-keychains", "-d", "user"]).split("\n")
      .map(line => line.trim().replace(/^"|"$/g, "")).filter(Boolean);
    command("security", ["list-keychains", "-d", "user", "-s", keychain, ...searchList]);
    try {
      const { signRelease } = await import(pathToFileURL(resolve(process.env.EXACT_SIGNER)).href);
      signRelease(app, { compat: receipt.build.compat, manifest, identity: signing.identity, id: bundleId, scratch: work });
      // Developer ID apps distributed without an embedded provisioning profile fail AMFI at launch
      // (NSPOSIXErrorDomain Code=163) if they retain restricted com.apple.developer.* entitlements.
      if (!existsSync(join(app, "Contents", "embedded.provisionprofile"))) {
        const xml = command("codesign", ["--display", "--entitlements", "-", "--xml", app]);
        if (xml.includes("<plist")) {
          const entitlements = JSON.parse(command("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml }));
          const restricted = Object.keys(entitlements).filter(key => key.startsWith("com.apple.developer."));
          if (restricted.length > 0) {
            for (const key of restricted) delete entitlements[key];
            const resignArgs = ["--force", "--options", "runtime", "--timestamp", "--sign", signing.identity];
            if (Object.keys(entitlements).length > 0) {
              const cleaned = join(work, "cleaned-entitlements.plist");
              writeFileSync(cleaned, command("plutil", ["-convert", "xml1", "-o", "-", "-"], { input: JSON.stringify(entitlements) }));
              resignArgs.push("--entitlements", cleaned);
            }
            command("codesign", [...resignArgs, app]);
            console.log(`Stripped unprovisioned macOS Developer ID entitlements: ${restricted.join(", ")}`);
          }
        }
      }
      command("codesign", ["--verify", "--deep", "--strict", app]);

      const notarize = join(work, "for-notarization.zip");
      command("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, notarize]);
      const auth = ["--key", p8, "--key-id", signing.keyId, "--issuer", signing.issuerId];
      const submission = JSON.parse(command("xcrun", ["notarytool", "submit", notarize, ...auth,
        "--output-format", "json", "--wait"]));
      if (submission.status !== "Accepted") throw new Error(`Apple notarization returned ${submission.status} for ${submission.id}`);
      command("xcrun", ["stapler", "staple", app]);
      command("xcrun", ["stapler", "validate", app]);
      command("codesign", ["--verify", "--deep", "--strict", app]);
      command("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);

      const filename = `macos-notarized-${version}-b${build}.zip`;
      const out = join(runnerTemp, filename);
      command("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, out]);
      const releaseDigest = createHash("sha256");
      for await (const chunk of createReadStream(out)) releaseDigest.update(chunk);
      writeFileSync(process.env.GITHUB_OUTPUT,
        `filename=${filename}\nversion=${version}\nbuild=${build}\nbundle=${bundleId}\nhead=${run.head_sha}\ndigest=${releaseDigest.digest("hex")}\n`,
        { flag: "a" });
      console.log(`Apple notarized macOS ${version} (${build}) from ${run.head_sha.slice(0, 12)}.`);
    } finally {
      command("security", ["list-keychains", "-d", "user", "-s", ...searchList]);
    }
  }
} finally {
  if (createdKeychain) spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  rmSync(work, { recursive: true, force: true });
}
