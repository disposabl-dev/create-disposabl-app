import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { downloadVerifiedGhAsset, oidcHandoff, sha256Stream } from "./repack-common.mjs";
import { findSupersedingMacosCandidate } from "./superseded-deploy.mjs";

const recover = process.env.RECOVER_EXISTING_MACOS === "true";
const endpoint = new URL(recover ? "/github/macos-appdrop" : "/github/apple-production", "https://www.disposabl.dev").href;
const { DEPLOY_RUN_ID: runId, GITHUB_REPOSITORY: repo, RUNNER_TEMP: runnerTemp } = process.env;
if (!/^\d+$/.test(runId ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !runnerTemp) throw new Error("Expected the originating Deploy app run and repository");

const command = (exe, args, { stdout, ...opts } = {}) => { const r = spawnSync(exe, args, { ...opts, stdio: [opts.input !== undefined ? "pipe" : "ignore", stdout ?? "pipe", "inherit"], encoding: "utf8" }); if (r.status !== 0) throw new Error(`${exe} failed (${r.status ?? r.error?.code ?? "spawn"})`); return r.stdout; };
const get = (path) => JSON.parse(command("gh", ["api", `repos/${repo}/${path}`]));

const run = get(`actions/runs/${runId}`);
if (String(run.id) !== runId || run.name !== "Deploy app" || run.path !== ".github/workflows/deploy.yml" || run.event !== "push" || run.head_branch !== "main" || run.head_repository.full_name !== repo || (run.conclusion !== "success" && !(recover && run.status === "in_progress")) || !/^[a-f0-9]{40}$/.test(run.head_sha ?? "")) {
  throw new Error("Expected a successful main Deploy app run");
}
const name = `exact-macos-candidate-${run.id}-${run.run_attempt}`, { artifacts } = recover ? { artifacts: [] } : get(`actions/runs/${runId}/artifacts?name=${name}`);
if (!recover && !artifacts.length) { console.log("This deployment did not build a new Mac binary."); process.exit(0); }
const [artifact] = artifacts;
if (!recover && (artifacts.length !== 1 || artifact.name !== name || artifact.expired || !Number.isSafeInteger(artifact.id) || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? ""))) throw new Error("The deployment's Mac artifact could not be verified");

const manifest = JSON.parse(Buffer.from(get(`contents/apps/apps/app.json?ref=${run.head_sha}`).content, "base64").toString("utf8"));
const version = manifest.version, bundleId = manifest.app?.id ?? manifest.id, build = String(run.run_number + (repo === "disposabl-dev/disposabl" ? 200 : 0));
if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId ?? "") || !/^[1-9]\d*$/.test(build)) throw new Error("Invalid version or bundle ID for the Mac release");

const credentials = (payload) => oidcHandoff(endpoint, payload, {
  label: "Mac signing credential request", mismatchCode: "bundle_id_mismatch", errPrefix: "Mac signing credential request failed", maxMsg: 180,
  findNewer: () => findSupersedingMacosCandidate(repo, runId, build),
  onSuperseded: (n) => { console.log(`Deployment run ${runId} (build ${build}) was superseded by newer main deployment build #${n}; skipping stale macOS notarization.`); return { status: "superseded" }; },
});

const work = mkdtempSync(join(runnerTemp, "apple-macos-")), keychain = join(work, "signing.keychain-db"), keychainPassword = randomBytes(24).toString("base64url");
let createdKeychain = false;
try {
  let signing;
  const input = join(work, "app.zip");
  if (recover) {
    signing = await credentials({ operation: "candidate", deploymentRunId: runId, bundleId, buildNumber: build });
    if (signing?.status !== "ready" || !/^https:\/\/appdrop\.app\/api\/drops\/[A-Za-z0-9]+\/file\?revision=[1-9][0-9]*$/.test(signing.downloadUrl ?? "")) throw new Error("The connected Mac build is unavailable on AppDrop");
    const dl = await fetch(signing.downloadUrl, { redirect: "error", signal: AbortSignal.timeout(180_000) });
    if (!dl.ok || !dl.body) throw new Error("Could not read the current AppDrop Mac archive");
    await Bun.write(input, dl);
  } else {
    const archive = join(work, "candidate.zip");
    await downloadVerifiedGhAsset(["api", `repos/${repo}/actions/artifacts/${artifact.id}/zip`], archive, artifact.digest, "gh failed", "The Mac archive digest changed");
    if (command("unzip", ["-Z1", archive]).trim() !== "app.zip") throw new Error("Unexpected files in the Mac artifact");
    command("unzip", ["-q", archive, "-d", work]);
  }

  const entries = command("unzip", ["-Z1", input]).trim().split("\n"), appRoot = entries[0]?.split("/")[0];
  if (!appRoot?.endsWith(".app") || !entries.every((e) => e.startsWith(`${appRoot}/`) && !e.split("/").some((p) => p === ".." || p === "."))) throw new Error("The Mac artifact must contain a single app bundle");
  const extracted = join(work, "unpacked");
  command("ditto", ["-x", "-k", input, extracted]);
  if (!readdirSync(extracted, { withFileTypes: true }).some((e) => e.name === appRoot && e.isDirectory())) throw new Error("The Mac app bundle did not extract correctly");
  const app = join(extracted, appRoot), appPath = realpathSync(app);
  (function checkBundle(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, item.name);
      if (item.isDirectory()) checkBundle(p);
      else if (item.isSymbolicLink() && !realpathSync(p).startsWith(appPath + sep)) throw new Error("The Mac app contains a link outside its bundle");
      else if (!item.isSymbolicLink() && !item.isFile()) throw new Error("The Mac app contains an unsupported file type");
    }
  })(app);
  const info = JSON.parse(command("plutil", ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")]));
  const receipt = JSON.parse(readFileSync(join(app, "Contents", "Resources", "receipt.json"), "utf8"));
  if (info.CFBundleIdentifier !== bundleId || info.CFBundleShortVersionString !== version || String(info.CFBundleVersion) !== build || !receipt.build?.compat) throw new Error("The Mac app's bundle ID, version, build, or Exact receipt does not match the deployment");

  if (!recover) signing = await credentials({ platform: "macos", deploymentRunId: runId, releaseAssetId: String(artifact.id), assetDigest: artifact.digest, bundleId, version, buildNumber: build });
  if (signing?.status === "unlinked" || signing?.status === "superseded") {
    if (signing.status === "unlinked") console.log("No macOS Developer ID certificate is connected for this app.");
    process.exitCode = 0;
  } else {
    if (signing?.status !== "ready" || signing.bundleId !== bundleId || !/^[A-F0-9]{40}$/.test(signing.identity ?? "") || !["p12", "password", "keyId", "issuerId", "privateKey"].every((k) => typeof signing[k] === "string" && signing[k])) throw new Error("Invalid Mac signing credential response");
    const p12 = join(work, "identity.p12"), p8 = join(work, "notary.p8");
    writeFileSync(p12, Buffer.from(signing.p12, "base64"), { mode: 0o600 }); writeFileSync(p8, signing.privateKey, { mode: 0o600 });
    command("security", ["create-keychain", "-p", keychainPassword, keychain]); createdKeychain = true;
    for (const a of [["unlock-keychain", "-p", keychainPassword, keychain], ["import", p12, "-P", signing.password, "-k", keychain, "-T", "/usr/bin/codesign"], ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychain]]) command("security", a);
    const searchList = command("security", ["list-keychains", "-d", "user"]).split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
    command("security", ["list-keychains", "-d", "user", "-s", keychain, ...searchList]);
    try {
      (await import(pathToFileURL(resolve(process.env.EXACT_SIGNER)).href)).signRelease(app, { compat: receipt.build.compat, manifest, identity: signing.identity, id: bundleId, scratch: work });
      if (!existsSync(join(app, "Contents", "embedded.provisionprofile"))) {
        const xml = command("codesign", ["--display", "--entitlements", "-", "--xml", app]);
        if (xml.includes("<plist")) {
          const ent = JSON.parse(command("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml })), restricted = Object.keys(ent).filter((k) => k.startsWith("com.apple.developer."));
          if (restricted.length) {
            restricted.forEach((k) => delete ent[k]);
            const resignArgs = ["--force", "--options", "runtime", "--timestamp", "--sign", signing.identity];
            if (Object.keys(ent).length) { const cleaned = join(work, "cleaned-entitlements.plist"); writeFileSync(cleaned, command("plutil", ["-convert", "xml1", "-o", "-", "-"], { input: JSON.stringify(ent) })); resignArgs.push("--entitlements", cleaned); }
            command("codesign", [...resignArgs, app]);
            console.log(`Stripped unprovisioned macOS Developer ID entitlements: ${restricted.join(", ")}`);
          }
        }
      }
      command("codesign", ["--verify", "--deep", "--strict", app]);
      const notarize = join(work, "for-notarization.zip"), filename = `macos-notarized-${version}-b${build}.zip`, out = join(runnerTemp, filename);
      command("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, notarize]);
      const sub = JSON.parse(command("xcrun", ["notarytool", "submit", notarize, "--key", p8, "--key-id", signing.keyId, "--issuer", signing.issuerId, "--output-format", "json", "--wait"]));
      if (sub.status !== "Accepted") throw new Error(`Apple notarization returned ${sub.status} for ${sub.id}`);
      for (const [cmd, a] of [["xcrun", ["stapler", "staple", app]], ["xcrun", ["stapler", "validate", app]], ["codesign", ["--verify", "--deep", "--strict", app]], ["spctl", ["--assess", "--type", "execute", "--verbose=2", app]], ["ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, out]]]) command(cmd, a);
      writeFileSync(process.env.GITHUB_OUTPUT, `filename=${filename}\nversion=${version}\nbuild=${build}\nbundle=${bundleId}\nhead=${run.head_sha}\ndigest=${await sha256Stream(out)}\n`, { flag: "a" });
      console.log(`Apple notarized macOS ${version} (${build}) from ${run.head_sha.slice(0, 12)}.`);
    } finally { command("security", ["list-keychains", "-d", "user", "-s", ...searchList]); }
  }
} finally {
  if (createdKeychain) spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  rmSync(work, { recursive: true, force: true });
}
