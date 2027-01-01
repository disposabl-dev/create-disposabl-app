#!/usr/bin/env bun
import { sign } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  appendGithubOutput,
  findRepoRoot,
  parseArgs,
  readJson,
  readAppManifest,
  runGit,
} from "./_util";
import {
  bumpSemver as rawBump,
  classifyCommitBump as rawClassify,
  compareSemver as rawCompare,
  formatSemver as rawFormat,
  maxSemver as rawMax,
  normalizeSemver as rawNorm,
  parseSemver as rawParse,
} from "./_semver.mjs";

export type BumpType = "major" | "minor" | "patch";
export type StorePlatform = "ios" | "android";
export type ParsedSemver = { major: number; minor: number; patch: number };
export type ReleaseTag = { name: string; version: string; platformScoped: boolean };
export type VersionSource = "floor" | "store-patch" | "commits" | "floor-over-store";
export type CommitVersionResult = {
  tag: ReleaseTag | null;
  bump: BumpType | null;
  version: string | null;
  commitsInspected: number;
  staleTag: boolean;
};
export type PlayStoreVersionInfo = {
  highestLiveVersion: string | null;
  highestVersionCode: number | null;
};
export type AppleCredentials = { issuerId: string; keyId: string; privateKey: string };
export type ResolvedStoreVersion = {
  platform: StorePlatform;
  floorVersion: string;
  highestLiveVersion: string | null;
  highestVersionCode: number | null;
  tag: ReleaseTag | null;
  commitBump: BumpType | null;
  semverFromCommits: string | null;
  effectiveVersion: string;
  effectiveBuildNumber: number | null;
  staleTag: boolean;
  source: VersionSource;
  reason: string;
};
export type PlayClient = (
  method: string,
  subPath: string,
  opts?: { body?: unknown; contentType?: string; upload?: boolean },
) => Promise<any>;

export const APPLE_ORIGIN = "https://api.appstoreconnect.apple.com";
export const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const PLAY_API_BASE =
  "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
export const APPLE_LOCKED_VERSION_STATES = new Set([
  "READY_FOR_SALE",
  "READY_FOR_DISTRIBUTION",
  "PENDING_DEVELOPER_RELEASE",
  "PENDING_APPLE_RELEASE",
  "PROCESSING_FOR_APP_STORE",
  "PROCESSING_FOR_DISTRIBUTION",
  "ACCEPTED",
  "REPLACED_WITH_NEW_VERSION",
  "REMOVED_FROM_SALE",
  "DEVELOPER_REMOVED_FROM_SALE",
]);
export const PLAY_LIVE_RELEASE_STATUSES = new Set(["completed", "inProgress", "halted"]);

export function isPlayPackageNotFoundError(err: unknown): boolean {
  const e = err as { status?: number; apiMessage?: string; message?: string } | null;
  if (e?.status !== 404) return false;
  const raw =
    (typeof e.apiMessage === "string" && e.apiMessage.trim()) ||
    (typeof e.message === "string"
      ? e.message.replace(/^Google Play [A-Z]+ \S+: HTTP \d+\s*/i, "").trim()
      : "");
  if (!raw) return false;
  if (/^(?:the\s+)?(?:edit|track|bundle|apk|release)\b[^\n]*\bnot found\b/i.test(raw)) return false;
  return /(?<!\b(?:for|in|of)\s+)\b(?:package|application)(?:\s+['"`]?[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+['"`]?)?(?:\s+was)?\s+not found\b|\bno application was found\b/i.test(
    raw,
  );
}

const EXACT_TAG_SEMVER_RE = /^(\d+\.\d+(?:\.\d+)?)$/;
const isNonNegInt = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0;

export const parseSemver = (raw: string | null | undefined): ParsedSemver | null => rawParse(raw);
export const formatSemver = (v: ParsedSemver): string => rawFormat(v);
export const normalizeSemver = (raw: string | null | undefined): string | null => rawNorm(raw);
export const compareSemver = (a: string, b: string): number => rawCompare(a, b);
export const bumpSemver = (current: string, type: BumpType): string => rawBump(current, type);
export const maxSemver = (...versions: Array<string | null | undefined>): string =>
  rawMax(...versions);
export const classifyCommitBump = (messages: string[]): BumpType | null =>
  rawClassify(messages, null);

export function parseAppleRejectedVersion(output: string): string | null {
  for (const re of [
    /previously approved version \[([^\]]+)\]/i,
    /must be higher than previously approved version[^\d]*(\d+\.\d+(?:\.\d+)?)/i,
    /must be greater than[^\d]*(\d+\.\d+(?:\.\d+)?)/i,
  ]) {
    const n = normalizeSemver(re.exec(output)?.[1]);
    if (n) return n;
  }
  return null;
}

export function resolveEffectiveStoreVersion(input: {
  platform: StorePlatform;
  floorVersion: string;
  highestLiveVersion?: string | null;
  highestVersionCode?: number | null;
  requestedBuildNumber?: number | null;
  tag?: ReleaseTag | null;
  commitBump?: BumpType | null;
}): ResolvedStoreVersion {
  const floorVersion = normalizeSemver(input.floorVersion) ?? "1.0.0",
    highestLiveVersion = normalizeSemver(input.highestLiveVersion);
  const tag =
    input.tag && parseSemver(input.tag.version)
      ? { ...input.tag, version: normalizeSemver(input.tag.version)! }
      : null;
  const highestVersionCode = isNonNegInt(input.highestVersionCode)
    ? input.highestVersionCode
    : null;
  const staleTag = Boolean(
    tag && highestLiveVersion && compareSemver(tag.version, highestLiveVersion) < 0,
  );
  const minAfterLive = highestLiveVersion ? bumpSemver(highestLiveVersion, "patch") : null;
  const semverFromCommits =
    tag && input.commitBump && !staleTag ? bumpSemver(tag.version, input.commitBump) : null;
  const effectiveVersion = maxSemver(floorVersion, minAfterLive, semverFromCommits);
  const [source, reason]: [VersionSource, string] =
    semverFromCommits &&
    effectiveVersion === semverFromCommits &&
    (!minAfterLive || compareSemver(semverFromCommits, minAfterLive) >= 0) &&
    compareSemver(semverFromCommits, floorVersion) > 0
      ? [
          "commits",
          `${input.commitBump} bump from ${tag!.name} (${tag!.version}) -> ${effectiveVersion}`,
        ]
      : minAfterLive &&
          effectiveVersion === minAfterLive &&
          compareSemver(minAfterLive, floorVersion) > 0
        ? [
            "store-patch",
            staleTag
              ? `store live ${highestLiveVersion} is ahead of ${tag!.name}; patch-bumping to ${effectiveVersion}`
              : `store live ${highestLiveVersion} already consumed; patch-bumping to ${effectiveVersion}`,
          ]
        : minAfterLive && compareSemver(floorVersion, minAfterLive) >= 0
          ? [
              "floor-over-store",
              `configured version ${floorVersion} exceeds store live ${highestLiveVersion}`,
            ]
          : [
              "floor",
              highestLiveVersion
                ? `using configured version ${floorVersion}`
                : `no live store version yet; using ${floorVersion}`,
            ];
  const effectiveBuildNumber = isNonNegInt(input.requestedBuildNumber)
    ? highestVersionCode !== null
      ? Math.max(input.requestedBuildNumber, highestVersionCode + 1)
      : input.requestedBuildNumber
    : null;
  return {
    platform: input.platform,
    floorVersion,
    highestLiveVersion,
    highestVersionCode,
    tag,
    commitBump: staleTag ? null : (input.commitBump ?? null),
    semverFromCommits,
    effectiveVersion,
    effectiveBuildNumber,
    staleTag,
    source,
    reason,
  };
}

export function findLatestReleaseTag(cwd: string, platform: StorePlatform): ReleaseTag | null {
  for (const [prefix, platformScoped] of [
    [`${platform}-v`, true],
    ["v", false],
  ] as const) {
    const res = runGit(cwd, ["tag", "--merged", "HEAD", "--list", `${prefix}*`]);
    if (!res.ok) continue;
    let best: ReleaseTag | null = null;
    for (const name of res.stdout.split("\n").map((s) => s.trim())) {
      const suffix = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      const version = EXACT_TAG_SEMVER_RE.test(suffix) ? normalizeSemver(suffix) : null;
      if (version && (!best || compareSemver(version, best.version) > 0))
        best = { name, version, platformScoped };
    }
    if (best) return best;
  }
  return null;
}

export function computeVersionFromCommits(
  cwd: string,
  platform: StorePlatform,
  highestLiveVersion?: string | null,
): CommitVersionResult {
  const tag = findLatestReleaseTag(cwd, platform),
    validLive = normalizeSemver(highestLiveVersion);
  const empty = { tag, bump: null, version: null, commitsInspected: 0, staleTag: false };
  if (!tag) return empty;
  if (validLive && compareSemver(tag.version, validLive) < 0) return { ...empty, staleTag: true };
  const log = runGit(cwd, ["log", "-z", "--format=%B", `${tag.name}..HEAD`]);
  if (!log.ok) return empty;
  const messages = log.stdout
      .split("\0")
      .map((m) => m.trim())
      .filter(Boolean),
    bump = classifyCommitBump(messages);
  return {
    tag,
    bump,
    version: bump ? bumpSemver(tag.version, bump) : null,
    commitsInspected: messages.length,
    staleTag: false,
  };
}

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  rawKey: string,
  ieeeP1363 = false,
): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const input = `${b64(header)}.${b64(payload)}`,
    key = rawKey.replaceAll("\\n", "\n");
  return `${input}.${sign("sha256", Buffer.from(input), ieeeP1363 ? { key, dsaEncoding: "ieee-p1363" } : key).toString("base64url")}`;
}

async function fetchJsonOrThrow(
  fetchImpl: typeof fetch,
  url: string | URL,
  init: RequestInit,
  formatError: (status: number, errBody: any) => Error,
): Promise<any> {
  const res = await fetchImpl(url, { ...init, redirect: "error" });
  if (!res.ok) throw formatError(res.status, await res.json().catch(() => null));
  return res.status === 204 ? null : res.json().catch(() => null);
}

export const createAscToken = (creds: AppleCredentials): string => {
  const iat = Math.floor(Date.now() / 1000);
  return signJwt(
    { alg: "ES256", kid: creds.keyId, typ: "JWT" },
    { iss: creds.issuerId, iat, exp: iat + 600, aud: "appstoreconnect-v1" },
    creds.privateKey,
    true,
  );
};

export async function ascRequest(
  creds: AppleCredentials,
  pathOrUrl: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<any> {
  const url = new URL(pathOrUrl, APPLE_ORIGIN);
  if (url.origin !== APPLE_ORIGIN) throw new Error("Unexpected App Store Connect URL");
  return fetchJsonOrThrow(
    fetchImpl,
    url,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${createAscToken(creds)}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    },
    (status, err) =>
      new Error(
        `App Store Connect ${url.pathname} HTTP ${status} ${err?.errors?.[0]?.code ?? ""} ${err?.errors?.[0]?.detail ?? ""}`.trim(),
      ),
  );
}

export async function fetchAppleHighestLockedVersion(
  creds: AppleCredentials,
  bundleId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const appsRes = await ascRequest(
    creds,
    `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=10&fields[apps]=bundleId`,
    undefined,
    fetchImpl,
  );
  const appId = (appsRes?.data ?? []).find(
    (item: any) => item?.attributes?.bundleId === bundleId,
  )?.id;
  if (!appId) return null;
  let nextPath: string | null =
    `/v1/apps/${encodeURIComponent(String(appId))}/appStoreVersions?filter[platform]=IOS&limit=50&fields[appStoreVersions]=versionString,appVersionState,appStoreState`;
  let highest: string | null = null;
  for (let pages = 0; nextPath && pages < 5; pages++) {
    const res = await ascRequest(creds, nextPath, undefined, fetchImpl);
    for (const item of res?.data ?? []) {
      const a = item?.attributes ?? {},
        v = APPLE_LOCKED_VERSION_STATES.has(String(a.appVersionState ?? a.appStoreState ?? ""))
          ? normalizeSemver(a.versionString)
          : null;
      if (v && (!highest || compareSemver(v, highest) > 0)) highest = v;
    }
    nextPath = typeof res?.links?.next === "string" && res.links.next ? res.links.next : null;
  }
  return highest;
}

export async function mintPlayAccessToken(
  serviceAccountJson: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const parsed = JSON.parse(serviceAccountJson) as {
    client_email?: unknown;
    private_key?: unknown;
    token_uri?: unknown;
  };
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "",
    privateKey = typeof parsed.private_key === "string" ? parsed.private_key : "";
  if (!clientEmail || !privateKey)
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT is missing client_email or private_key.");
  const tokenEndpoint =
    typeof parsed.token_uri === "string" && parsed.token_uri.startsWith("https://")
      ? parsed.token_uri
      : GOOGLE_TOKEN_ENDPOINT;
  const now = Math.floor(Date.now() / 1000);
  const assertion = signJwt(
    { alg: "RS256", typ: "JWT" },
    { iss: clientEmail, scope: PLAY_SCOPE, aud: tokenEndpoint, iat: now, exp: now + 300 },
    privateKey,
  );
  const data = await fetchJsonOrThrow(
    fetchImpl,
    tokenEndpoint,
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    },
    (status) => new Error(`Google OAuth token request failed (HTTP ${status}).`),
  );
  if (typeof data?.access_token !== "string" || !data.access_token)
    throw new Error("Google OAuth did not return an access_token.");
  return data.access_token;
}

export function createPlayClient(
  packageName: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): PlayClient {
  const pkg = encodeURIComponent(packageName);
  return (method, subPath, { body, contentType = "application/json", upload = false } = {}) => {
    const base = upload
      ? `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}`
      : `${PLAY_API_BASE}/${pkg}`;
    return fetchJsonOrThrow(
      fetchImpl,
      `${base}${subPath}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body !== undefined ? { "Content-Type": contentType } : {}),
        },
        body:
          body === undefined
            ? undefined
            : contentType === "application/json"
              ? JSON.stringify(body)
              : (body as Buffer | Uint8Array | string),
      },
      (status, errBody) => {
        const apiMessage = errBody?.error?.message ?? "";
        return Object.assign(
          new Error(`Google Play ${method} ${subPath}: HTTP ${status} ${apiMessage}`.trim()),
          { status, apiMessage },
        );
      },
    );
  };
}

export const extractPlayVersionName = (releaseName: string | null | undefined): string | null =>
  typeof releaseName === "string"
    ? normalizeSemver(/(\d+\.\d+(?:\.\d+)?)/.exec(releaseName)?.[1])
    : null;

export function extractPlayVersionInfoFromData(
  tracks?: Array<{ track?: unknown; releases?: Array<Record<string, unknown>> }>,
  bundles?: Array<{ versionCode?: unknown }>,
): PlayStoreVersionInfo {
  let highestLiveVersion: string | null = null,
    highestVersionCode: number | null = null;
  const recordCode = (raw: unknown) => {
    const c = Number(raw);
    if (
      Number.isSafeInteger(c) &&
      c >= 0 &&
      (highestVersionCode === null || c > highestVersionCode)
    )
      highestVersionCode = c;
  };
  for (const track of tracks ?? []) {
    for (const rel of track?.releases ?? []) {
      for (const code of Array.isArray(rel?.versionCodes) ? rel.versionCodes : []) recordCode(code);
      if (
        String(track?.track ?? "") !== "production" ||
        !PLAY_LIVE_RELEASE_STATUSES.has(String(rel?.status ?? ""))
      )
        continue;
      const v = extractPlayVersionName(typeof rel?.name === "string" ? rel.name : undefined);
      if (v && (!highestLiveVersion || compareSemver(v, highestLiveVersion) > 0))
        highestLiveVersion = v;
    }
  }
  for (const b of bundles ?? []) recordCode(b?.versionCode);
  return { highestLiveVersion, highestVersionCode };
}

export async function readPlayStoreVersionInfoFromEdit(
  api: PlayClient,
  editPath: string,
): Promise<PlayStoreVersionInfo> {
  const [tracksRes, bundlesRes] = await Promise.all([
    api("GET", `${editPath}/tracks`),
    api("GET", `${editPath}/bundles`).catch(() => null),
  ]);
  return extractPlayVersionInfoFromData(tracksRes?.tracks, bundlesRes?.bundles);
}

export async function fetchPlayStoreVersionInfo(
  serviceAccountJson: string,
  packageName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PlayStoreVersionInfo> {
  const api = createPlayClient(
    packageName,
    await mintPlayAccessToken(serviceAccountJson, fetchImpl),
    fetchImpl,
  );
  const edit = await api("POST", "/edits", { body: {} });
  if (typeof edit?.id !== "string" || !edit.id)
    throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  try {
    return await readPlayStoreVersionInfoFromEdit(api, editPath);
  } finally {
    await api("DELETE", editPath).catch(() => {});
  }
}

export async function resolveStoreVersion(opts: {
  platform: StorePlatform;
  floorVersion: string;
  bundleId?: string;
  requestedBuildNumber?: number | null;
  cwd?: string;
  appleCreds?: AppleCredentials | null;
  playServiceAccountJson?: string | null;
  playVersionInfo?: PlayStoreVersionInfo | null;
  highestLiveVersion?: string | null;
  strict?: boolean;
  fetchImpl?: typeof fetch;
  onWarning?: (message: string) => void;
}): Promise<ResolvedStoreVersion> {
  const cwd = opts.cwd ?? process.cwd(),
    warn = opts.onWarning ?? ((m: string) => console.error(`::warning::${m}`));
  const hasStore =
    opts.platform === "ios"
      ? Boolean(opts.appleCreds || opts.highestLiveVersion)
      : Boolean(opts.playServiceAccountJson || opts.playVersionInfo || opts.highestLiveVersion);
  if (!hasStore) {
    return {
      ...resolveEffectiveStoreVersion({
        platform: opts.platform,
        floorVersion: opts.floorVersion,
        requestedBuildNumber: opts.requestedBuildNumber,
      }),
      reason: "store credentials not set; skipping automatic versioning",
    };
  }
  let highestLiveVersion =
      opts.highestLiveVersion ?? opts.playVersionInfo?.highestLiveVersion ?? null,
    highestVersionCode = opts.playVersionInfo?.highestVersionCode ?? null;
  if (highestLiveVersion === null && opts.bundleId) {
    try {
      if (opts.platform === "ios" && opts.appleCreds)
        highestLiveVersion = await fetchAppleHighestLockedVersion(
          opts.appleCreds,
          opts.bundleId,
          opts.fetchImpl,
        );
      else if (opts.platform === "android" && !opts.playVersionInfo && opts.playServiceAccountJson)
        ({ highestLiveVersion, highestVersionCode } = await fetchPlayStoreVersionInfo(
          opts.playServiceAccountJson,
          opts.bundleId,
          opts.fetchImpl,
        ));
    } catch (e) {
      if (opts.strict) throw e;
      if (opts.platform === "android" && isPlayPackageNotFoundError(e)) {
        // App has not been created in Google Play Console yet; treat as no live version.
      } else {
        warn(
          `Could not query ${opts.platform === "ios" ? "App Store Connect" : "Google Play"} versions for ${opts.bundleId}; falling back to local floor/commits (${e instanceof Error ? e.message : String(e)}).`,
        );
      }
    }
  }
  const commitInfo = computeVersionFromCommits(cwd, opts.platform, highestLiveVersion);
  if (commitInfo.staleTag && commitInfo.tag)
    warn(
      `Store live version ${highestLiveVersion} is ahead of latest git tag ${commitInfo.tag.name}; skipping stale Conventional Commits. Tag releases with \`disposabl publish submit\` or \`git tag ${opts.platform}-v${highestLiveVersion}\`.`,
    );
  return resolveEffectiveStoreVersion({
    platform: opts.platform,
    floorVersion: opts.floorVersion,
    highestLiveVersion,
    highestVersionCode,
    requestedBuildNumber: opts.requestedBuildNumber,
    tag: commitInfo.tag,
    commitBump: commitInfo.bump,
  });
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2), ["--json", "--strict"]),
    str = (k: string) => (typeof args.get(k) === "string" ? String(args.get(k)) : undefined);
  const rawPlatform = (str("--platform") ?? "").trim().toLowerCase();
  if (rawPlatform !== "ios" && rawPlatform !== "android")
    throw new Error(
      "Usage: store-version.ts --platform <ios|android> [--floor x.y.z] [--build-number n] [--app path] [--bundle-id id] [--github-output path] [--json] [--strict]",
    );
  const cwd = str("--cwd") ? resolve(str("--cwd")!) : process.cwd(),
    rawAppPath = str("--app") ?? str("--project"),
    appPath = rawAppPath ? resolve(cwd, rawAppPath) : null;
  const app = appPath
    ? existsSync(appPath)
      ? (readJson<{ id?: string; androidId?: string; version?: string }>(appPath) ?? {})
      : {}
    : readAppManifest(findRepoRoot(cwd, 4));
  const rawBuild = str("--build-number"),
    requestedBuildNumber = rawBuild?.trim()
      ? Number(rawBuild)
      : process.env.GITHUB_RUN_NUMBER
        ? 30000 + Number(process.env.GITHUB_RUN_NUMBER)
        : null;
  const [issuerId, keyId, privateKey] = [
    process.env.APP_STORE_CONNECT_ISSUER_ID,
    process.env.APP_STORE_CONNECT_KEY_ID,
    process.env.APP_STORE_CONNECT_PRIVATE_KEY,
  ].map((v) => v?.trim());
  const resolved = await resolveStoreVersion({
    platform: rawPlatform,
    floorVersion: str("--floor") || app.version || "1.0.0",
    bundleId: str("--bundle-id") || (rawPlatform === "android" ? app.androidId || app.id : app.id),
    cwd,
    strict: args.get("--strict") === true,
    requestedBuildNumber,
    appleCreds: issuerId && keyId && privateKey ? { issuerId, keyId, privateKey } : null,
    playServiceAccountJson: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim() || null,
  });
  appendGithubOutput(str("--github-output") ?? process.env.GITHUB_OUTPUT, [
    `version=${resolved.effectiveVersion}`,
    `version_source=${resolved.source}`,
    ...(resolved.highestLiveVersion ? [`live_version=${resolved.highestLiveVersion}`] : []),
    ...(resolved.effectiveBuildNumber !== null
      ? [`build_number=${resolved.effectiveBuildNumber}`]
      : []),
  ]);
  console.log(
    args.get("--json") === true
      ? JSON.stringify(resolved)
      : `Resolved ${rawPlatform} version ${resolved.effectiveVersion}${resolved.effectiveBuildNumber !== null ? ` (${resolved.effectiveBuildNumber})` : ""} [${resolved.source}]: ${resolved.reason}`,
  );
}
