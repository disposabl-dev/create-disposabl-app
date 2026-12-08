#!/usr/bin/env bun
// Convert a verified release Android APK into a signed, bundletool-validated Android App Bundle (.aab).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BUNDLETOOL_VERSION = "1.18.3";
export const BUNDLETOOL_URL = `https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar`;
export const BUNDLETOOL_SHA256 = "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29";
const APK_SIG = /^(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC|MF))$/i;
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function classifyApkEntry(relPath) {
  const n = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!n || n.endsWith("/") || n === "stamp-cert-sha256") return null;
  if (n === "AndroidManifest.xml") return "manifest/AndroidManifest.xml";
  if (n === "resources.pb" || /^(res|assets|lib)\//.test(n)) return n;
  if (/^classes\d*\.dex$/.test(n)) return `dex/${n}`;
  return n.startsWith("META-INF/") && !n.slice(9).includes("/") && APK_SIG.test(n.slice(9)) ? null : `root/${n}`;
}

export const bundleConfigJson = () => JSON.stringify({
  optimizations: { uncompressNativeLibraries: { enabled: true }, uncompressDexFiles: { enabled: true }, splitsConfig: { splitDimension: ["ABI", "SCREEN_DENSITY", "LANGUAGE"].map((value) => ({ value, negate: false })) } },
}, null, 2) + "\n";

const highestStableTool = (androidHome, tool) => {
  const dir = resolve(androidHome, "build-tools"), v = existsSync(dir) ? readdirSync(dir).filter((x) => /^\d+\.\d+\.\d+$/.test(x) && existsSync(resolve(dir, x, tool))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  return v.length ? resolve(dir, v.at(-1), tool) : null;
};
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args[0] ?? ""} failed (exit ${r.status}):\n${r.stderr || r.stdout || ""}`.trim());
  return r;
};
const walkFiles = (root, cur = root, out = []) => {
  for (const e of readdirSync(cur, { withFileTypes: true })) { const p = join(cur, e.name); if (e.isDirectory()) walkFiles(root, p, out); else if (e.isFile()) out.push(p.slice(root.length + 1)); }
  return out;
};

export async function ensureBundletool(explicitPath) {
  if (explicitPath) { const resolved = resolve(explicitPath); if (!existsSync(resolved)) throw new Error(`Missing bundletool jar: ${resolved}`); return resolved; }
  const cacheDir = process.env.RUNNER_TEMP ? resolve(process.env.RUNNER_TEMP, "bundletool") : resolve(homedir(), ".cache", "exact-native", "bundletool");
  const jarPath = resolve(cacheDir, `bundletool-all-${BUNDLETOOL_VERSION}.jar`);
  if (existsSync(jarPath) && sha256(readFileSync(jarPath)) === BUNDLETOOL_SHA256) return jarPath;
  mkdirSync(cacheDir, { recursive: true });
  const tmpPath = `${jarPath}.${process.pid}.tmp`;
  try {
    const res = await fetch(BUNDLETOOL_URL, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Could not download bundletool ${BUNDLETOOL_VERSION} (HTTP ${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer()), actual = sha256(bytes);
    if (actual !== BUNDLETOOL_SHA256) throw new Error(`bundletool SHA-256 mismatch: expected ${BUNDLETOOL_SHA256}, got ${actual}`);
    writeFileSync(tmpPath, bytes); renameSync(tmpPath, jarPath);
    return jarPath;
  } finally { rmSync(tmpPath, { force: true }); }
}

export async function convertApkToAab({ apkPath, outPath, keystorePath, ksPassEnv = "EXACT_KEYSTORE_PASSWORD", ksAlias = "android", aapt2Path, bundletoolPath }) {
  const apk = resolve(apkPath), out = resolve(outPath), keystore = resolve(keystorePath);
  if (!existsSync(apk)) throw new Error(`Missing APK: ${apk}`);
  if (!existsSync(keystore)) throw new Error(`Missing keystore: ${keystore}`);
  if (!process.env[ksPassEnv]) throw new Error(`Missing keystore password env var ${ksPassEnv}`);
  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const aapt2 = aapt2Path ? resolve(aapt2Path) : (androidHome && highestStableTool(androidHome, "aapt2"));
  if (!aapt2 || !existsSync(aapt2)) throw new Error("Missing Android build-tools aapt2");

  const bundletool = await ensureBundletool(bundletoolPath), work = mkdtempSync(resolve(tmpdir(), "exact-apk-to-aab-")), t0 = Date.now();
  try {
    const protoApk = resolve(work, "proto.apk"), protoDir = resolve(work, "proto"), baseDir = resolve(work, "base");
    run(aapt2, ["convert", "--output-format", "proto", "-o", protoApk, apk]);
    mkdirSync(protoDir, { recursive: true }); mkdirSync(baseDir, { recursive: true });
    run("unzip", ["-q", "-o", protoApk, "-d", protoDir]);

    let hasManifest = false, hasResources = false;
    for (const rel of walkFiles(protoDir)) {
      const destRel = classifyApkEntry(rel);
      if (!destRel) continue;
      if (destRel === "manifest/AndroidManifest.xml") hasManifest = true;
      if (destRel === "resources.pb") hasResources = true;
      const dest = resolve(baseDir, destRel);
      mkdirSync(dirname(dest), { recursive: true }); cpSync(resolve(protoDir, rel), dest);
    }
    if (!hasManifest || !hasResources) throw new Error("Converted proto APK is missing manifest or resources.pb");

    const baseZip = resolve(work, "base.zip"), configPath = resolve(work, "BundleConfig.json"), unsignedAab = resolve(work, "unsigned.aab"), signedTmp = resolve(work, "signed.aab");
    run("zip", ["-q", "-1", "-r", baseZip, "."], { cwd: baseDir });
    writeFileSync(configPath, bundleConfigJson());
    run("java", ["-jar", bundletool, "build-bundle", `--modules=${baseZip}`, `--config=${configPath}`, `--output=${unsignedAab}`]);
    run("java", ["-jar", bundletool, "validate", `--bundle=${unsignedAab}`]);
    mkdirSync(dirname(out), { recursive: true });
    run("jarsigner", ["-sigalg", "SHA256withRSA", "-digestalg", "SHA-256", "-keystore", keystore, "-storepass:env", ksPassEnv, "-keypass:env", ksPassEnv, "-signedjar", signedTmp, unsignedAab, ksAlias]);
    run("jarsigner", ["-verify", signedTmp]);
    cpSync(signedTmp, out);
    console.log(`android aab: ${out} (${(statSync(out).size / (1024 * 1024)).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(2)}s, bundletool ${BUNDLETOOL_VERSION} validated)`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), at = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
  const apkPath = at("--apk"), outPath = at("--out"), keystorePath = at("--keystore") ?? process.env.EXACT_KEYSTORE;
  if (!apkPath || !outPath || !keystorePath) { console.error("Usage: apk-to-aab.mjs --apk <in.apk> --out <out.aab> --keystore <key.p12> [--ks-pass-env VAR] [--ks-alias alias]"); process.exit(2); }
  await convertApkToAab({ apkPath, outPath, keystorePath, ksPassEnv: at("--ks-pass-env") ?? "EXACT_KEYSTORE_PASSWORD", ksAlias: at("--ks-alias") ?? process.env.EXACT_KEY_ALIAS ?? "android", aapt2Path: at("--aapt2"), bundletoolPath: at("--bundletool") });
}
