#!/usr/bin/env bun
// Convert a verified release Android APK into a signed, bundletool-validated Android App Bundle (.aab).
//
// Usage:
//   bun .github/ci/apk-to-aab.mjs --apk <in.apk> --out <out.aab> \
//     --keystore <key.p12> --ks-pass-env EXACT_KEYSTORE_PASSWORD --ks-alias android

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BUNDLETOOL_VERSION = "1.18.3";
export const BUNDLETOOL_URL = `https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar`;
export const BUNDLETOOL_SHA256 = "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29";

const APK_SIGNATURE_ENTRY = /^(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC|MF))$/i;

export function classifyApkEntry(relPath) {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized.endsWith("/")) return null;
  if (normalized === "AndroidManifest.xml") return "manifest/AndroidManifest.xml";
  if (normalized === "resources.pb") return "resources.pb";
  if (/^classes\d*\.dex$/.test(normalized)) return `dex/${normalized}`;
  if (normalized.startsWith("res/") || normalized.startsWith("assets/") || normalized.startsWith("lib/")) {
    return normalized;
  }
  if (normalized === "stamp-cert-sha256") return null;
  if (normalized.startsWith("META-INF/")) {
    const rest = normalized.slice("META-INF/".length);
    if (!rest.includes("/") && APK_SIGNATURE_ENTRY.test(rest)) return null;
  }
  return `root/${normalized}`;
}

export function bundleConfigJson() {
  return JSON.stringify({
    optimizations: {
      uncompressNativeLibraries: { enabled: true },
      uncompressDexFiles: { enabled: true },
      splitsConfig: {
        splitDimension: [
          { value: "ABI", negate: false },
          { value: "SCREEN_DENSITY", negate: false },
          { value: "LANGUAGE", negate: false },
        ],
      },
    },
  }, null, 2) + "\n";
}

function highestStableTool(androidHome, tool) {
  const dir = resolve(androidHome, "build-tools");
  if (!existsSync(dir)) return null;
  const versions = readdirSync(dir)
    .filter(v => /^\d+\.\d+\.\d+$/.test(v) && existsSync(resolve(dir, v, tool)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return versions.length ? resolve(dir, versions.at(-1), tool) : null;
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args[0] ?? ""} failed (exit ${res.status}):\n${res.stderr || res.stdout || ""}`.trim());
  }
  return res;
}

export async function ensureBundletool(explicitPath) {
  if (explicitPath) {
    const resolved = resolve(explicitPath);
    if (!existsSync(resolved)) throw new Error(`Missing bundletool jar: ${resolved}`);
    return resolved;
  }
  const cacheDir = process.env.RUNNER_TEMP
    ? resolve(process.env.RUNNER_TEMP, "bundletool")
    : resolve(homedir(), ".cache", "exact-native", "bundletool");
  const jarPath = resolve(cacheDir, `bundletool-all-${BUNDLETOOL_VERSION}.jar`);
  if (existsSync(jarPath) && sha256File(jarPath) === BUNDLETOOL_SHA256) {
    return jarPath;
  }
  mkdirSync(cacheDir, { recursive: true });
  const tmpPath = `${jarPath}.${process.pid}.tmp`;
  try {
    const response = await fetch(BUNDLETOOL_URL, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`Could not download bundletool ${BUNDLETOOL_VERSION} (HTTP ${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== BUNDLETOOL_SHA256) {
      throw new Error(`bundletool SHA-256 mismatch: expected ${BUNDLETOOL_SHA256}, got ${actual}`);
    }
    writeFileSync(tmpPath, bytes);
    renameSync(tmpPath, jarPath);
    return jarPath;
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

function walkFiles(rootDir, current = rootDir, results = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      walkFiles(rootDir, full, results);
    } else if (entry.isFile()) {
      results.push(full.slice(rootDir.length + 1));
    }
  }
  return results;
}

export async function convertApkToAab({
  apkPath,
  outPath,
  keystorePath,
  ksPassEnv = "EXACT_KEYSTORE_PASSWORD",
  ksAlias = "android",
  aapt2Path,
  bundletoolPath,
}) {
  const apk = resolve(apkPath);
  const out = resolve(outPath);
  const keystore = resolve(keystorePath);
  if (!existsSync(apk)) throw new Error(`Missing APK: ${apk}`);
  if (!existsSync(keystore)) throw new Error(`Missing keystore: ${keystore}`);
  if (!process.env[ksPassEnv]) throw new Error(`Missing keystore password env var ${ksPassEnv}`);

  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const aapt2 = aapt2Path ? resolve(aapt2Path) : (androidHome && highestStableTool(androidHome, "aapt2"));
  if (!aapt2 || !existsSync(aapt2)) throw new Error("Missing Android build-tools aapt2");

  const bundletool = await ensureBundletool(bundletoolPath);
  const work = mkdtempSync(resolve(tmpdir(), "exact-apk-to-aab-"));
  const t0 = Date.now();
  try {
    const protoApk = resolve(work, "proto.apk");
    run(aapt2, ["convert", "--output-format", "proto", "-o", protoApk, apk]);

    const protoDir = resolve(work, "proto");
    mkdirSync(protoDir, { recursive: true });
    run("unzip", ["-q", "-o", protoApk, "-d", protoDir]);

    const baseDir = resolve(work, "base");
    mkdirSync(baseDir, { recursive: true });
    let hasManifest = false;
    let hasResources = false;
    for (const rel of walkFiles(protoDir)) {
      const destRel = classifyApkEntry(rel);
      if (!destRel) continue;
      if (destRel === "manifest/AndroidManifest.xml") hasManifest = true;
      if (destRel === "resources.pb") hasResources = true;
      const dest = resolve(baseDir, destRel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(resolve(protoDir, rel), dest);
    }
    if (!hasManifest || !hasResources) {
      throw new Error("Converted proto APK is missing manifest or resources.pb");
    }

    const baseZip = resolve(work, "base.zip");
    run("zip", ["-q", "-1", "-r", baseZip, "."], { cwd: baseDir });

    const configPath = resolve(work, "BundleConfig.json");
    writeFileSync(configPath, bundleConfigJson());

    const unsignedAab = resolve(work, "unsigned.aab");
    run("java", [
      "-jar", bundletool,
      "build-bundle",
      `--modules=${baseZip}`,
      `--config=${configPath}`,
      `--output=${unsignedAab}`,
    ]);

    run("java", ["-jar", bundletool, "validate", `--bundle=${unsignedAab}`]);

    mkdirSync(dirname(out), { recursive: true });
    const signedTmp = resolve(work, "signed.aab");
    run("jarsigner", [
      "-sigalg", "SHA256withRSA",
      "-digestalg", "SHA-256",
      "-keystore", keystore,
      "-storepass:env", ksPassEnv,
      "-keypass:env", ksPassEnv,
      "-signedjar", signedTmp,
      unsignedAab,
      ksAlias,
    ]);
    run("jarsigner", ["-verify", signedTmp]);
    cpSync(signedTmp, out);

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const mb = (statSync(out).size / (1024 * 1024)).toFixed(1);
    console.log(`android aab: ${out} (${mb} MB in ${elapsed}s, bundletool ${BUNDLETOOL_VERSION} validated)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const at = flag => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const apkPath = at("--apk");
  const outPath = at("--out");
  const keystorePath = at("--keystore") ?? process.env.EXACT_KEYSTORE;
  const ksPassEnv = at("--ks-pass-env") ?? "EXACT_KEYSTORE_PASSWORD";
  const ksAlias = at("--ks-alias") ?? process.env.EXACT_KEY_ALIAS ?? "android";
  const aapt2Path = at("--aapt2");
  const bundletoolPath = at("--bundletool");
  if (!apkPath || !outPath || !keystorePath) {
    console.error("Usage: apk-to-aab.mjs --apk <in.apk> --out <out.aab> --keystore <key.p12> [--ks-pass-env VAR] [--ks-alias alias]");
    process.exit(2);
  }
  await convertApkToAab({ apkPath, outPath, keystorePath, ksPassEnv, ksAlias, aapt2Path, bundletoolPath });
}
