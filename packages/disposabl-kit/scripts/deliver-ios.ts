#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { appendStepSummary, readProjectManifest, runCapture, runCmd } from "./_util";
import { embedNotificationService } from "./notification-extension";
import {
  ascRequest,
  bumpSemver,
  maxSemver,
  parseAppleRejectedVersion,
  resolveStoreVersion,
  type AppleCredentials,
} from "./store-version";

export const DT_METADATA_KEYS = [
  "DTPlatformName",
  "DTPlatformVersion",
  "DTPlatformBuild",
  "DTSDKName",
  "DTSDKBuild",
  "DTXcode",
  "DTXcodeBuild",
  "DTCompiler",
  "BuildMachineOSBuild",
] as const;

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PY_READ_PLIST = `
import base64, datetime, json, plistlib, sys
from pathlib import Path

raw = sys.stdin.buffer.read() if len(sys.argv) < 2 else Path(sys.argv[1]).read_bytes()
if not raw.strip():
    print("null")
    sys.exit(0)

if not raw.startswith(b"bplist"):
    for marker in (b"<?xml", b"<plist"):
        idx = raw.find(marker)
        if idx >= 0:
            raw = raw[idx:]
            break

def encode(obj):
    if isinstance(obj, datetime.datetime):
        dt = obj.replace(tzinfo=datetime.timezone.utc) if obj.tzinfo is None else obj.astimezone(datetime.timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(obj, bytes):
        return {"__plistDataBase64": base64.b64encode(obj).decode("ascii")}
    if isinstance(obj, dict):
        return {str(k): encode(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [encode(v) for v in obj]
    return obj

print(json.dumps(encode(plistlib.loads(raw))))
`;

const PY_WRITE_XML_PLIST = `
import base64, json, plistlib, sys

def decode(obj):
    if isinstance(obj, dict):
        if set(obj.keys()) == {"__plistDataBase64"} and isinstance(obj["__plistDataBase64"], str):
            return base64.b64decode(obj["__plistDataBase64"])
        return {str(k): decode(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [decode(v) for v in obj]
    return obj

sys.stdout.buffer.write(plistlib.dumps(decode(json.loads(sys.stdin.read())), fmt=plistlib.FMT_XML))
`;

const STAMP_PY = `
import json, plistlib, sys
from pathlib import Path

info_p = Path(sys.argv[1])
expected_bundle, version, build = sys.argv[2], sys.argv[3], sys.argv[4]
set_non_exempt = sys.argv[5] == "1"
dt_meta = json.loads(sys.argv[6])

info = plistlib.loads(info_p.read_bytes())
actual_bundle = info.get("CFBundleIdentifier")
if actual_bundle != expected_bundle:
    raise SystemExit(f"Bundle ID {actual_bundle} != expected {expected_bundle} ({info_p})")
info["CFBundleShortVersionString"] = version
info["CFBundleVersion"] = build
if set_non_exempt:
    info["ITSAppUsesNonExemptEncryption"] = False
for k, v in dt_meta.items():
    if isinstance(v, str) and v:
        info[k] = v
info_p.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
`;

export interface ProvisioningProfile {
  Name?: string;
  TeamIdentifier?: unknown;
  ExpirationDate?: unknown;
  ProvisionedDevices?: unknown;
  ProvisionsAllDevices?: unknown;
  Entitlements?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ValidateProfileOptions {
  expectedBundleId: string;
  expectedTeamId?: string;
  isExtension?: boolean;
  requirePush?: boolean;
  now?: Date | string | number;
}

export interface ValidatedProfile {
  appId: string;
  team: string;
  allowed: Record<string, unknown>;
  expirationDate: Date;
}

export interface ResolveProfileOptions {
  mode?: "app" | "push" | "extension";
  explicitBase64?: string;
  autoCreateBundleId?: boolean;
  cache?: Map<string, Buffer>;
  fetchImpl?: typeof fetch;
}

export interface ExtensionBundleInput {
  appexDir: string;
  extBundleId: string;
  profile: ProvisioningProfile;
  originalEntitlements?: Record<string, unknown>;
  entitlementsPath?: string;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const uniqueValues = <T>(items: T[]): T[] => [...new Set(items)];

function runPython(script: string, args: string[] = [], input?: string): string {
  const res = spawnSync("python3", ["-c", script, ...args], { encoding: "utf8", input });
  if (res.error) throw res.error;
  if (res.status !== 0)
    throw new Error(`python3 failed (${res.status}): ${(res.stderr || res.stdout || "").trim()}`);
  return res.stdout;
}

export function readPlistFile(plistPath: string): Record<string, unknown> {
  if (!existsSync(plistPath)) throw new Error(`Missing plist file at ${plistPath}`);
  const parsed: unknown = JSON.parse(runPython(PY_READ_PLIST, [plistPath]));
  return isPlainObject(parsed) ? parsed : {};
}

export function parsePlistXml(xmlText: string): Record<string, unknown> {
  if (typeof xmlText !== "string" || !xmlText.trim()) return {};
  const parsed: unknown = JSON.parse(runPython(PY_READ_PLIST, [], xmlText));
  return isPlainObject(parsed) ? parsed : {};
}

export function serializeXmlPlist(data: unknown): string {
  return runPython(PY_WRITE_XML_PLIST, [], JSON.stringify(data));
}

export function writeEntitlementsPlist(
  filePath: string,
  entitlements: Record<string, unknown>,
): string {
  const xml = serializeXmlPlist(entitlements);
  writeFileSync(filePath, xml, { mode: 0o600 });
  return xml;
}

export function readBundleIdentifier(bundleDir: string): string | null {
  const infoPath = join(bundleDir, "Info.plist");
  if (!existsSync(infoPath)) throw new Error(`Missing Info.plist in bundle ${bundleDir}`);
  const info = readPlistFile(infoPath);
  return typeof info.CFBundleIdentifier === "string" ? info.CFBundleIdentifier : null;
}

export function discoverAppExtensions(
  appDir: string,
  opts: { skipNotificationService?: boolean } = {},
): string[] {
  const plugInsDir = join(appDir, "PlugIns");
  if (!existsSync(plugInsDir)) return [];
  try {
    if (!statSync(plugInsDir).isDirectory()) return [];
  } catch {
    return [];
  }
  return readdirSync(plugInsDir, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isDirectory() || !entry.name.endsWith(".appex")) return false;
      if (opts.skipNotificationService && entry.name === "NotificationService.appex") return false;
      return true;
    })
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => join(plugInsDir, name));
}

export function findEmbeddedFrameworks(bundleDir: string): string[] {
  const frameworksDir = join(bundleDir, "Frameworks");
  if (!existsSync(frameworksDir)) return [];
  try {
    if (!statSync(frameworksDir).isDirectory()) return [];
  } catch {
    return [];
  }
  const results: string[] = [];
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        if (entry.name.endsWith(".framework")) results.push(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".dylib")) {
        results.push(fullPath);
      }
    }
  };
  walk(frameworksDir);
  return results;
}

export function validateExtensionBundleId(
  extBundleId: unknown,
  appBundleId: string,
  appexName = "",
  seen?: Set<string>,
): string {
  const label = appexName ? ` (${appexName})` : "";
  if (
    typeof appBundleId !== "string" ||
    !appBundleId.trim() ||
    appBundleId !== appBundleId.trim()
  ) {
    throw new Error("Main app bundle ID must be a non-empty string.");
  }
  if (
    typeof extBundleId !== "string" ||
    !extBundleId.trim() ||
    extBundleId !== extBundleId.trim()
  ) {
    throw new Error(`App extension${label} Info.plist is missing a valid CFBundleIdentifier.`);
  }
  const requiredPrefix = `${appBundleId}.`;
  if (!extBundleId.startsWith(requiredPrefix) || extBundleId.length <= requiredPrefix.length) {
    throw new Error(
      `App extension${label} CFBundleIdentifier "${extBundleId}" must start with "${requiredPrefix}" (required by App Store Connect for embedded PlugIns/*.appex bundles).`,
    );
  }
  const suffix = extBundleId.slice(requiredPrefix.length);
  if (
    suffix.startsWith(".") ||
    suffix.endsWith(".") ||
    suffix.includes("..") ||
    /\s/.test(extBundleId)
  ) {
    throw new Error(`App extension${label} CFBundleIdentifier "${extBundleId}" is malformed.`);
  }
  if (seen) {
    if (seen.has(extBundleId)) {
      throw new Error(`Duplicate embedded app extension bundle ID "${extBundleId}"${label}.`);
    }
    seen.add(extBundleId);
  }
  return extBundleId;
}

export function parseExtensionProfilesJson(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "string") {
    throw new Error(
      'IOS_EXTENSION_PROFILES_JSON must be a JSON object string mapping "<extBundleId>" to "<base64-mobileprovision>".',
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid IOS_EXTENSION_PROFILES_JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      'IOS_EXTENSION_PROFILES_JSON must be a JSON object mapping "<extBundleId>" to "<base64-mobileprovision>".',
    );
  }

  const profiles: Record<string, string> = {};
  for (const [bundleId, value] of Object.entries(parsed)) {
    if (!bundleId || bundleId !== bundleId.trim() || RESERVED_KEYS.has(bundleId)) {
      throw new Error(
        `Invalid extension bundle ID key "${bundleId}" in IOS_EXTENSION_PROFILES_JSON.`,
      );
    }
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(
        `IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" must be a non-empty base64 string.`,
      );
    }
    const compact = value.replace(/\s+/g, "");
    if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
      throw new Error(`IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" is not valid base64.`);
    }
    if (Buffer.from(compact, "base64").length === 0) {
      throw new Error(
        `IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" decoded to empty bytes.`,
      );
    }
    profiles[bundleId] = value.trim();
  }
  return profiles;
}

export function matchEntitlementPattern(value: unknown, pattern: unknown): boolean {
  if (typeof value !== "string" || typeof pattern !== "string") return value === pattern;
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) return value.startsWith(pattern.slice(0, -1));
  return value === pattern;
}

export function intersectEntitlementValue(
  origVal: unknown,
  allowedVal: unknown,
  key = "",
): unknown {
  if (origVal === undefined || origVal === null || allowedVal === undefined || allowedVal === null)
    return undefined;
  if (
    key === "aps-environment" &&
    typeof origVal === "string" &&
    allowedVal === "production" &&
    (origVal === "production" || origVal === "development")
  ) {
    return "production";
  }
  if (allowedVal === "*") return structuredClone(origVal);
  if (typeof allowedVal === "boolean") {
    if (typeof origVal !== "boolean") return undefined;
    return allowedVal ? origVal : origVal === false ? false : undefined;
  }
  if (typeof allowedVal === "number") return origVal === allowedVal ? origVal : undefined;
  if (typeof allowedVal === "string") {
    if (typeof origVal === "string")
      return matchEntitlementPattern(origVal, allowedVal) ? origVal : undefined;
    if (Array.isArray(origVal)) {
      const kept = uniqueValues(
        origVal.filter(
          (item) => typeof item === "string" && matchEntitlementPattern(item, allowedVal),
        ),
      );
      return kept.length ? kept : undefined;
    }
    return undefined;
  }
  if (Array.isArray(allowedVal)) {
    if (Array.isArray(origVal)) {
      const kept = uniqueValues(
        origVal.filter((item) =>
          allowedVal.some((pattern) => matchEntitlementPattern(item, pattern)),
        ),
      );
      return kept.length ? kept : undefined;
    }
    if (typeof origVal === "string")
      return allowedVal.some((pattern) => matchEntitlementPattern(origVal, pattern))
        ? origVal
        : undefined;
    return undefined;
  }
  if (isPlainObject(allowedVal) && isPlainObject(origVal)) {
    const out: Record<string, unknown> = {};
    for (const [subKey, subOrig] of Object.entries(origVal)) {
      if (!Object.prototype.hasOwnProperty.call(allowedVal, subKey)) continue;
      const intersected = intersectEntitlementValue(subOrig, allowedVal[subKey], subKey);
      if (intersected !== undefined) out[subKey] = intersected;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function parseExpirationDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === "string" || typeof raw === "number") {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function validateProvisioningProfile(
  profile: unknown,
  opts: ValidateProfileOptions,
): ValidatedProfile {
  const {
    expectedBundleId,
    expectedTeamId,
    isExtension = false,
    requirePush = false,
    now = new Date(),
  } = opts;
  if (!isPlainObject(profile))
    throw new Error(`Invalid provisioning profile object for ${expectedBundleId || "bundle"}.`);
  const allowed = profile.Entitlements;
  if (!isPlainObject(allowed))
    throw new Error(
      `Provisioning profile for ${expectedBundleId || "bundle"} is missing Entitlements.`,
    );
  const teamIds = profile.TeamIdentifier;
  const team = Array.isArray(teamIds) && typeof teamIds[0] === "string" ? teamIds[0].trim() : "";
  if (!team)
    throw new Error(
      `Provisioning profile for ${expectedBundleId || "bundle"} is missing TeamIdentifier.`,
    );
  if (expectedTeamId && team !== expectedTeamId) {
    throw new Error(
      `Extension provisioning profile team "${team}" does not match main app team "${expectedTeamId}" (for ${expectedBundleId}).`,
    );
  }
  const entTeam = allowed["com.apple.developer.team-identifier"];
  if (typeof entTeam === "string" && entTeam.trim() && entTeam.trim() !== team) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} has inconsistent team identifiers ("${team}" vs "${entTeam}").`,
    );
  }

  const appId =
    typeof allowed["application-identifier"] === "string" ? allowed["application-identifier"] : "";
  const dotIndex = appId.indexOf(".");
  const bundleSuffix = dotIndex > 0 ? appId.slice(dotIndex + 1) : "";
  if (!expectedBundleId || bundleSuffix !== expectedBundleId) {
    throw new Error(
      `App Store profile is for ${appId || "(missing application-identifier)"}, not ${expectedBundleId}`,
    );
  }
  if (profile.ProvisionedDevices !== undefined && profile.ProvisionedDevices !== null) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (found ProvisionedDevices).`,
    );
  }
  if (profile.ProvisionsAllDevices) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (found ProvisionsAllDevices).`,
    );
  }
  if (allowed["get-task-allow"] === true) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (get-task-allow=true is not allowed).`,
    );
  }
  if (!isExtension && allowed["beta-reports-active"] !== true) {
    throw new Error(
      "Provisioning profile must be an App Store Distribution profile (beta-reports-active=true)",
    );
  }
  if (requirePush && allowed["aps-environment"] !== "production") {
    throw new Error(
      "The iOS distribution profile needs production push. Regenerate IOS_APP_STORE_PROFILE_BASE64 or remove the override.",
    );
  }

  const expirationDate = parseExpirationDate(profile.ExpirationDate);
  if (!expirationDate)
    throw new Error(
      `Provisioning profile for ${expectedBundleId} is missing a valid ExpirationDate.`,
    );
  const nowDate = now instanceof Date ? now : new Date(now);
  if (expirationDate.getTime() <= nowDate.getTime()) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} has expired (${expirationDate.toISOString()}).`,
    );
  }
  return { appId, team, allowed, expirationDate };
}

export function buildEntitlements(
  profile: unknown,
  origEntitlements: Record<string, unknown> = {},
  options: ValidateProfileOptions,
): Record<string, unknown> {
  const { appId, team, allowed } = validateProvisioningProfile(profile, options);
  const orig = isPlainObject(origEntitlements) ? origEntitlements : {};

  const ent: Record<string, unknown> = {
    "application-identifier": appId,
    "com.apple.developer.team-identifier": team,
    "get-task-allow": false,
  };
  if (allowed["beta-reports-active"] === true) ent["beta-reports-active"] = true;
  if (options.requirePush) ent["aps-environment"] = "production";

  if (Object.prototype.hasOwnProperty.call(allowed, "keychain-access-groups")) {
    const allowedKeychain = allowed["keychain-access-groups"];
    const intersected =
      orig["keychain-access-groups"] !== undefined
        ? intersectEntitlementValue(
            orig["keychain-access-groups"],
            allowedKeychain,
            "keychain-access-groups",
          )
        : undefined;
    if (Array.isArray(intersected) && intersected.length > 0) {
      ent["keychain-access-groups"] = intersected;
    } else {
      const fallback = intersectEntitlementValue(
        [appId],
        allowedKeychain,
        "keychain-access-groups",
      );
      if (Array.isArray(fallback) && fallback.length > 0) ent["keychain-access-groups"] = fallback;
    }
  }

  for (const [key, origVal] of Object.entries(orig)) {
    if (
      Object.prototype.hasOwnProperty.call(ent, key) ||
      key === "beta-reports-active" ||
      key === "keychain-access-groups"
    )
      continue;
    if (!Object.prototype.hasOwnProperty.call(allowed, key)) continue;
    const intersected = intersectEntitlementValue(origVal, allowed[key], key);
    if (intersected !== undefined) ent[key] = intersected;
  }
  return ent;
}

export function collectAppleDtMetadata(): Record<string, string> {
  const devDir = process.env.DEVELOPER_DIR?.trim() || runCapture("xcode-select", ["-p"]).trim();
  const xcodeContents = resolve(devDir, "..");
  const xcodeInfo = readPlistFile(join(xcodeContents, "Info.plist"));
  const xcodeVer = readPlistFile(join(xcodeContents, "version.plist"));
  const platInfo = readPlistFile(join(devDir, "Platforms/iPhoneOS.platform/Info.plist"));
  const defaultProps = isPlainObject(platInfo.DefaultProperties) ? platInfo.DefaultProperties : {};
  const sdkVer = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-version"]).trim();
  const sdkBuild = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-build-version"]).trim();
  const platVer = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-platform-version"]).trim();
  const hostBuild = runCapture("sw_vers", ["-buildVersion"]).trim();
  return {
    DTPlatformName: "iphoneos",
    DTPlatformVersion: platVer,
    DTPlatformBuild: sdkBuild,
    DTSDKName: `iphoneos${sdkVer}`,
    DTSDKBuild: sdkBuild,
    DTXcode: String(xcodeInfo.DTXcode ?? ""),
    DTXcodeBuild: String(xcodeVer.ProductBuildVersion || xcodeInfo.DTXcodeBuild || ""),
    DTCompiler: String(defaultProps.DTCompiler || "com.apple.compilers.llvm.clang.1_0"),
    BuildMachineOSBuild: hostBuild,
  };
}

export function stampBundleInfoPlist(
  bundleDir: string,
  opts: {
    expectedBundleId: string;
    version: string;
    buildNumber: string;
    dtMetadata?: Record<string, string>;
    setNonExemptEncryption?: boolean;
  },
): void {
  const infoPlistPath = join(bundleDir, "Info.plist");
  if (!existsSync(infoPlistPath)) throw new Error(`Missing Info.plist in bundle ${bundleDir}`);
  const filteredDtMeta: Record<string, string> = {};
  for (const key of DT_METADATA_KEYS) {
    const val = opts.dtMetadata?.[key];
    if (typeof val === "string" && val) filteredDtMeta[key] = val;
  }
  runPython(STAMP_PY, [
    infoPlistPath,
    opts.expectedBundleId,
    String(opts.version),
    String(opts.buildNumber),
    opts.setNonExemptEncryption ? "1" : "0",
    JSON.stringify(filteredDtMeta),
  ]);
}

export function stampAndPrepareBundles(opts: {
  appDir: string;
  bundleId: string;
  version: string;
  buildNumber: string;
  dtMetadata?: Record<string, string>;
  mainProfile: ProvisioningProfile;
  mainOriginalEntitlements?: Record<string, unknown>;
  mainEntitlementsPath?: string;
  requirePush?: boolean;
  extensions?: ExtensionBundleInput[];
  now?: Date | string | number;
}) {
  const {
    appDir,
    bundleId,
    version,
    buildNumber,
    dtMetadata = {},
    mainProfile,
    mainOriginalEntitlements = {},
    mainEntitlementsPath,
    requirePush = false,
    extensions = [],
    now = new Date(),
  } = opts;
  const mainValidation = validateProvisioningProfile(mainProfile, {
    expectedBundleId: bundleId,
    isExtension: false,
    requirePush,
    now,
  });
  const mainEntitlements = buildEntitlements(mainProfile, mainOriginalEntitlements, {
    expectedBundleId: bundleId,
    isExtension: false,
    requirePush,
    now,
  });

  stampBundleInfoPlist(appDir, {
    expectedBundleId: bundleId,
    version,
    buildNumber,
    dtMetadata,
    setNonExemptEncryption: true,
  });
  if (mainEntitlementsPath) writeEntitlementsPlist(mainEntitlementsPath, mainEntitlements);

  const seenExtBundleIds = new Set<string>();
  const extensionResults: Array<{
    appexDir: string;
    extBundleId: string;
    entitlements: Record<string, unknown>;
    entitlementsPath?: string;
  }> = [];
  for (const ext of extensions) {
    const extBundleId = validateExtensionBundleId(
      ext.extBundleId,
      bundleId,
      basename(ext.appexDir),
      seenExtBundleIds,
    );
    const extEntitlements = buildEntitlements(ext.profile, ext.originalEntitlements ?? {}, {
      expectedBundleId: extBundleId,
      expectedTeamId: mainValidation.team,
      isExtension: true,
      now,
    });
    stampBundleInfoPlist(ext.appexDir, {
      expectedBundleId: extBundleId,
      version,
      buildNumber,
      dtMetadata,
      setNonExemptEncryption: false,
    });
    if (ext.entitlementsPath) writeEntitlementsPlist(ext.entitlementsPath, extEntitlements);
    extensionResults.push({
      appexDir: ext.appexDir,
      extBundleId,
      entitlements: extEntitlements,
      entitlementsPath: ext.entitlementsPath,
    });
  }
  return { mainTeamId: mainValidation.team, mainEntitlements, extensions: extensionResults };
}

export function extractBundleEntitlements(
  bundleDir: string,
  spawnImpl: typeof spawnSync = spawnSync,
): Record<string, unknown> {
  const res = spawnImpl("codesign", ["--display", "--entitlements", "-", "--xml", bundleDir], {
    encoding: "utf8",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
    if (/code object is not signed at all/i.test(detail)) return {};
    throw new Error(
      `codesign failed reading entitlements for ${bundleDir} (status ${res.status}): ${detail || "unknown error"}`,
    );
  }
  const stdout = typeof res.stdout === "string" ? res.stdout : "";
  if (!stdout.includes("<plist")) return {};
  return parsePlistXml(stdout);
}

function decodeMobileProvisionPlist(
  profileBytes: Buffer,
  scratch: string,
  prefix: string,
): ProvisioningProfile {
  const profilePath = join(scratch, `${prefix}.mobileprovision`);
  const profilePlistPath = join(scratch, `${prefix}.plist`);
  writeFileSync(profilePath, profileBytes, { mode: 0o600 });
  writeFileSync(profilePlistPath, runCapture("security", ["cms", "-D", "-i", profilePath]), {
    mode: 0o600,
  });
  return readPlistFile(profilePlistPath);
}

function signEmbeddedFrameworks(bundleDir: string, identitySha1: string, keychain: string): void {
  for (const item of findEmbeddedFrameworks(bundleDir)) {
    runCmd("codesign", ["--force", "--sign", identitySha1, "--keychain", keychain, item]);
  }
}

export async function resolveAppStoreProfile(
  creds: AppleCredentials,
  bundleId: string,
  certSha1Hex: string,
  opts: ResolveProfileOptions = {},
): Promise<Buffer> {
  const {
    mode = "app",
    explicitBase64,
    autoCreateBundleId = false,
    cache,
    fetchImpl = fetch,
  } = opts;
  if (cache?.has(bundleId)) return cache.get(bundleId)!;

  const explicit = typeof explicitBase64 === "string" ? explicitBase64.trim() : "";
  if (explicit) {
    const buf = Buffer.from(explicit, "base64");
    cache?.set(bundleId, buf);
    return buf;
  }

  const bundleRes = await ascRequest(
    creds,
    `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=50`,
    undefined,
    fetchImpl,
  );
  let bundleRecord = (bundleRes?.data ?? []).find(
    (i: any) => i?.attributes?.identifier === bundleId,
  );
  if (!bundleRecord && autoCreateBundleId) {
    bundleRecord = (
      await ascRequest(
        creds,
        "/v1/bundleIds",
        {
          data: {
            type: "bundleIds",
            attributes: {
              platform: "IOS",
              identifier: bundleId,
              name: `Notification Service ${bundleId}`.replace(/[^A-Za-z0-9 ]+/g, " ").trim(),
            },
          },
        },
        fetchImpl,
      )
    ).data;
  }
  if (!bundleRecord) throw new Error(`Bundle ID ${bundleId} not found in App Store Connect.`);

  if (mode === "push") {
    const caps = await ascRequest(
      creds,
      `/v1/bundleIds/${bundleRecord.id}/bundleIdCapabilities?limit=100`,
      undefined,
      fetchImpl,
    );
    if (
      !(caps?.data ?? []).some((c: any) => c?.attributes?.capabilityType === "PUSH_NOTIFICATIONS")
    ) {
      await ascRequest(
        creds,
        "/v1/bundleIdCapabilities",
        {
          data: {
            type: "bundleIdCapabilities",
            attributes: { capabilityType: "PUSH_NOTIFICATIONS" },
            relationships: { bundleId: { data: { type: "bundleIds", id: bundleRecord.id } } },
          },
        },
        fetchImpl,
      );
    }
  }

  const [profilesRes, certsRes] = await Promise.all([
    ascRequest(creds, `/v1/bundleIds/${bundleRecord.id}/profiles?limit=50`, undefined, fetchImpl),
    ascRequest(
      creds,
      `/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=50`,
      undefined,
      fetchImpl,
    ),
  ]);
  const matchedCertId =
    (certsRes?.data ?? []).find(
      (c: any) =>
        typeof c?.attributes?.certificateContent === "string" &&
        createHash("sha1")
          .update(Buffer.from(c.attributes.certificateContent, "base64"))
          .digest("hex")
          .toLowerCase() === certSha1Hex.toLowerCase(),
    )?.id ?? null;

  const now = Date.now();
  for (const profile of profilesRes?.data ?? []) {
    const attr = profile?.attributes;
    if (
      attr?.profileType !== "IOS_APP_STORE" ||
      attr?.profileState !== "ACTIVE" ||
      typeof attr?.profileContent !== "string" ||
      Date.parse(attr.expirationDate) <= now
    ) {
      continue;
    }
    if (matchedCertId) {
      const pCerts = await ascRequest(
        creds,
        `/v1/profiles/${profile.id}/certificates?limit=20`,
        undefined,
        fetchImpl,
      ).catch(() => null);
      if (!(pCerts?.data ?? []).some((c: any) => c?.id === matchedCertId)) continue;
    }
    const bytes = Buffer.from(attr.profileContent, "base64");
    if (mode === "push") {
      const xml = runCapture("security", ["cms", "-D"], { input: bytes });
      if (
        spawnSync("plutil", ["-extract", "Entitlements.aps-environment", "raw", "-"], {
          input: xml,
          encoding: "utf8",
        }).stdout?.trim() !== "production"
      ) {
        continue;
      }
    }
    cache?.set(bundleId, bytes);
    return bytes;
  }

  if (!matchedCertId) {
    throw new Error(
      `No active App Store profile found for ${bundleId}, and the uploaded P12 certificate (${certSha1Hex}) was not found in App Store Connect.`,
    );
  }
  const created = await ascRequest(
    creds,
    "/v1/profiles",
    {
      data: {
        type: "profiles",
        attributes: {
          name: `Disposabl AppStore ${bundleId} ${Date.now()}`,
          profileType: "IOS_APP_STORE",
        },
        relationships: {
          bundleId: { data: { type: "bundleIds", id: bundleRecord.id } },
          certificates: { data: [{ type: "certificates", id: matchedCertId }] },
        },
      },
    },
    fetchImpl,
  );
  const content = created?.data?.attributes?.profileContent;
  if (typeof content !== "string" || !content)
    throw new Error("App Store Connect did not return profile content.");
  const buf = Buffer.from(content, "base64");
  cache?.set(bundleId, buf);
  return buf;
}

export async function deliverIos(ipaArg: string): Promise<void> {
  const ipaPath = resolve(ipaArg);
  if (!existsSync(ipaPath)) throw new Error(`Missing IPA at ${ipaPath}`);
  const envVars = {
    APP_STORE_CONNECT_ISSUER_ID: process.env.APP_STORE_CONNECT_ISSUER_ID?.trim(),
    APP_STORE_CONNECT_KEY_ID: process.env.APP_STORE_CONNECT_KEY_ID?.trim(),
    APP_STORE_CONNECT_PRIVATE_KEY: process.env.APP_STORE_CONNECT_PRIVATE_KEY?.trim(),
    IOS_DISTRIBUTION_P12_BASE64: process.env.IOS_DISTRIBUTION_P12_BASE64?.trim(),
    IOS_DISTRIBUTION_P12_PASSWORD: process.env.IOS_DISTRIBUTION_P12_PASSWORD,
  };
  const missing = Object.entries(envVars)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    console.log(
      `::notice::Skipping automatic TestFlight upload (missing GitHub secrets: ${missing.join(", ")}).`,
    );
    appendStepSummary(
      `- **TestFlight**: Skipped — configure GitHub secrets \`${missing.join("`, `")}\` to auto-deliver merges on \`main\` to TestFlight.`,
    );
    return;
  }

  const explicitExtensionProfiles = parseExtensionProfilesJson(
    process.env.IOS_EXTENSION_PROFILES_JSON,
  );

  const project = readProjectManifest(process.cwd()),
    bundleId = project.id!;
  const floorVersion = maxSemver(project.version || "1.0.0", process.env.APP_VERSION);
  const buildNumber =
    process.env.APP_BUILD_NUMBER || String(30000 + Number(process.env.GITHUB_RUN_NUMBER || 1));
  const scratch = mkdtempSync(join(tmpdir(), "disposabl-testflight-")),
    keychain = join(scratch, "signing.keychain-db"),
    keychainPassword = randomBytes(24).toString("hex");
  const creds: AppleCredentials = {
    issuerId: envVars.APP_STORE_CONNECT_ISSUER_ID!,
    keyId: envVars.APP_STORE_CONNECT_KEY_ID!,
    privateKey: envVars.APP_STORE_CONNECT_PRIVATE_KEY!,
  };
  const resolved = await resolveStoreVersion({
    platform: "ios",
    floorVersion,
    bundleId,
    requestedBuildNumber: Number(buildNumber),
    cwd: process.cwd(),
    appleCreds: creds,
  });
  let version = resolved.effectiveVersion,
    versionNote = `[${resolved.source}] ${resolved.reason}`;
  console.log(`Resolved TestFlight version ${version} (${buildNumber}) ${versionNote}`);

  try {
    const p12Path = join(scratch, "distribution.p12");
    writeFileSync(p12Path, Buffer.from(envVars.IOS_DISTRIBUTION_P12_BASE64!, "base64"), {
      mode: 0o600,
    });
    runCmd("security", ["create-keychain", "-p", keychainPassword, keychain]);
    runCmd("security", ["unlock-keychain", "-p", keychainPassword, keychain]);
    runCmd("security", [
      "import",
      p12Path,
      "-P",
      envVars.IOS_DISTRIBUTION_P12_PASSWORD!,
      "-k",
      keychain,
      "-T",
      "/usr/bin/codesign",
    ]);
    runCmd("security", [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:",
      "-s",
      "-k",
      keychainPassword,
      keychain,
    ]);
    const identitySha1 = runCapture("security", [
      "find-identity",
      "-v",
      "-p",
      "codesigning",
      keychain,
    ]).match(/([A-Fa-f0-9]{40})\s+"Apple Distribution:[^"]+"/)?.[1];
    if (!identitySha1)
      throw new Error(
        "Could not find a valid Apple Distribution signing identity inside IOS_DISTRIBUTION_P12_BASE64.",
      );

    const push = Boolean(project.features?.includes("notifications")),
      extensionId = `${bundleId}.NotificationService`;
    const profileCache = new Map<string, Buffer>();
    const profileBytes = await resolveAppStoreProfile(creds, bundleId, identitySha1, {
      mode: push ? "push" : "app",
      explicitBase64: process.env.IOS_APP_STORE_PROFILE_BASE64,
      cache: profileCache,
    });
    const mainProfile = decodeMobileProvisionPlist(profileBytes, scratch, "profile");
    const mainValidation = validateProvisioningProfile(mainProfile, {
      expectedBundleId: bundleId,
      isExtension: false,
      requirePush: push,
    });
    const notificationProfile = push
      ? await resolveAppStoreProfile(creds, extensionId, identitySha1, {
          mode: "extension",
          explicitBase64: explicitExtensionProfiles[extensionId],
          autoCreateBundleId: true,
          cache: profileCache,
        })
      : null;
    if (notificationProfile) {
      validateProvisioningProfile(
        decodeMobileProvisionPlist(notificationProfile, scratch, "notification-ext-profile"),
        {
          expectedBundleId: extensionId,
          expectedTeamId: mainValidation.team,
          isExtension: true,
        },
      );
    }

    const unpackedDir = join(scratch, "unpacked"),
      payloadDir = join(unpackedDir, "Payload");
    let appDir: string;
    if (statSync(ipaPath).isDirectory() && ipaPath.endsWith(".app")) {
      runCmd("mkdir", ["-p", payloadDir]);
      appDir = join(payloadDir, basename(ipaPath));
      runCmd("ditto", [ipaPath, appDir]);
    } else {
      runCmd("ditto", ["-x", "-k", ipaPath, unpackedDir]);
      const appName = runCapture("ls", [payloadDir])
        .trim()
        .split("\n")
        .find((e) => e.endsWith(".app"));
      if (!appName) throw new Error("No .app bundle found inside IPA Payload/");
      appDir = join(payloadDir, appName);
    }

    const mainOriginalEntitlements = extractBundleEntitlements(appDir);

    // Discover and prepare any pre-existing PlugIns/*.appex extensions once before version retries.
    const appexDirs = discoverAppExtensions(appDir, { skipNotificationService: push });
    const seenExtBundleIds = new Set<string>(push ? [extensionId] : []);
    const preparedExtensions: Array<
      ExtensionBundleInput & { profileBytes: Buffer; entitlementsPath: string }
    > = [];
    for (let i = 0; i < appexDirs.length; i++) {
      const appexDir = appexDirs[i]!;
      const appexName = basename(appexDir);
      const extBundleId = validateExtensionBundleId(
        readBundleIdentifier(appexDir),
        bundleId,
        appexName,
        seenExtBundleIds,
      );
      const safeName = appexName.replace(/[^A-Za-z0-9._-]/g, "_");
      const extProfileBytes = await resolveAppStoreProfile(creds, extBundleId, identitySha1, {
        mode: "extension",
        explicitBase64: explicitExtensionProfiles[extBundleId],
        cache: profileCache,
      });
      const extProfile = decodeMobileProvisionPlist(
        extProfileBytes,
        scratch,
        `ext-${i}-${safeName}-profile`,
      );
      validateProvisioningProfile(extProfile, {
        expectedBundleId: extBundleId,
        expectedTeamId: mainValidation.team,
        isExtension: true,
      });
      preparedExtensions.push({
        appexDir,
        extBundleId,
        profileBytes: extProfileBytes,
        profile: extProfile,
        originalEntitlements: extractBundleEntitlements(appexDir),
        entitlementsPath: join(scratch, `ext-${i}-${safeName}-entitlements.plist`),
      });
    }

    const dtMetadata = collectAppleDtMetadata();
    console.log("Stamped TestFlight DT* metadata:", dtMetadata);

    const entitlementsPath = join(scratch, "entitlements.plist");
    const stampAndSign = (targetVersion: string) => {
      stampAndPrepareBundles({
        appDir,
        bundleId,
        version: targetVersion,
        buildNumber,
        dtMetadata,
        mainProfile,
        mainOriginalEntitlements,
        mainEntitlementsPath: entitlementsPath,
        requirePush: push,
        extensions: preparedExtensions,
      });

      writeFileSync(join(appDir, "embedded.mobileprovision"), profileBytes);
      if (notificationProfile) {
        embedNotificationService({
          run: runCmd,
          runCapture,
          appDir,
          scratch,
          bundleId: extensionId,
          profile: notificationProfile,
          identity: identitySha1,
          keychain,
        });
      }

      for (const ext of preparedExtensions) {
        writeFileSync(join(ext.appexDir, "embedded.mobileprovision"), ext.profileBytes);
        signEmbeddedFrameworks(ext.appexDir, identitySha1, keychain);
        runCmd("codesign", [
          "--force",
          "--sign",
          identitySha1,
          "--keychain",
          keychain,
          "--entitlements",
          ext.entitlementsPath,
          ext.appexDir,
        ]);
        runCmd("codesign", ["--verify", "--deep", "--strict", ext.appexDir]);
      }

      signEmbeddedFrameworks(appDir, identitySha1, keychain);
      runCmd("codesign", [
        "--force",
        "--sign",
        identitySha1,
        "--keychain",
        keychain,
        "--entitlements",
        entitlementsPath,
        appDir,
      ]);
      runCmd("codesign", ["--verify", "--deep", "--strict", appDir]);
      if (
        push &&
        runCapture("plutil", ["-extract", "aps-environment", "raw", "-"], {
          input: runCapture("codesign", ["--display", "--entitlements", "-", "--xml", appDir]),
        }).trim() !== "production"
      ) {
        throw new Error("Missing production push entitlement on signed TestFlight app");
      }
      const signedIpa = join(scratch, "App-TestFlight.ipa");
      rmSync(signedIpa, { force: true });
      runCmd("ditto", ["-c", "-k", "--norsrc", "--keepParent", payloadDir, signedIpa]);
      return signedIpa;
    };

    const keysDir = join(scratch, "private_keys");
    runCmd("mkdir", ["-p", keysDir]);
    writeFileSync(
      join(keysDir, `AuthKey_${creds.keyId}.p8`),
      creds.privateKey.includes("\\n")
        ? creds.privateKey.replaceAll("\\n", "\n")
        : creds.privateKey,
      { mode: 0o600 },
    );

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = spawnSync(
        "xcrun",
        [
          "altool",
          "--upload-app",
          "--type",
          "ios",
          "--file",
          stampAndSign(version),
          "--apiKey",
          creds.keyId,
          "--apiIssuer",
          creds.issuerId,
        ],
        { encoding: "utf8", env: { ...process.env, API_PRIVATE_KEYS_DIR: keysDir } },
      );
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.error) throw res.error;
      if (res.status === 0) break;
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (/90062|90186|must be higher than previously approved/i.test(combined) && attempt < 3) {
        const rejectedFloor = parseAppleRejectedVersion(combined),
          nextVersion = bumpSemver(maxSemver(version, rejectedFloor), "patch");
        console.log(
          `::notice::Apple rejected ${version} as already approved (${rejectedFloor ?? "unknown"}); retrying TestFlight upload as ${nextVersion}.`,
        );
        versionNote = `[retry-90062] bumped ${version} -> ${nextVersion} after Apple rejected ${rejectedFloor ?? version}`;
        version = nextVersion;
        continue;
      }
      throw new Error(`xcrun --upload-app exited with status ${res.status}`);
    }
    if (preparedExtensions.length > 0) {
      console.log(
        `Signed ${preparedExtensions.length} embedded app extension(s): ${preparedExtensions.map((ext) => ext.extBundleId).join(", ")}`,
      );
    }
    appendStepSummary(
      `- **TestFlight (iOS)**: Uploaded \`${bundleId}\` v${version} (${buildNumber}) to TestFlight internal testing — ${versionNote} (not submitted for App Store review).`,
    );
  } finally {
    spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error("Usage: disposabl-kit deliver-ios <path-to-ipa-or-app>");
  await deliverIos(process.argv[2]);
}
