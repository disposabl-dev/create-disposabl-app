import {
  ErrorTracking,
  PostHogCore,
  PostHogLogs,
  PostHogMetrics,
  PostHogTraces,
  resolveMetricsConfig,
  resolveTracesConfig,
  SyncSpanContextManager,
} from "@posthog/core";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_HOST = "https://us.i.posthog.com";
const REMOTE_CONFIG_TTL_MS = 15 * 60_000;
const REMOTE_CONFIG_TIMEOUT_MS = 1_500;
const DEFAULT_DEPLOYMENT_KEY = "__default__";
const RESET_KEEP_KEYS = new Set(["queue", "ai_queue", "ai_capture_queue", "logs_queue"]);

export function redactCliSecrets(text) {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[redacted]",
    )
    .replace(/(https?:\/\/)([^/\s:@"'`]+:[^/\s@"'`]+)@/gi, "$1[redacted]@")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (match) =>
      match.toLowerCase().startsWith("basic") ? "Basic [redacted]" : "Bearer [redacted]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(
      /\b(?:phx_[A-Za-z0-9_-]{12,}|phs_[A-Za-z0-9_-]{12,}|mcp_(?:sk|at|rt|ac)_[A-Za-z0-9_-]{12,}|am_sk_(?:test|live)_[A-Za-z0-9_-]+|sk_(?:test|live)_[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_-]{12,}|dsp_(?:(?:publish|feedback|api)_)?[A-Za-z0-9_-]{12,}|dsk_(?:(?:live|test)_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|(?:prod|preview|dev):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g,
      "[redacted]",
    )
    .replace(
      /([?&](?:token|access_token|refresh_token|id_token|key|api_key|apikey|secret|client_secret|password|passwd|pwd|code|state|request|session|session_id|sig|signature|redirectTo|redirect_to|returnTo|return_to|callback|callbackUrl|callback_url|auth|authorization|nonce|verifier|code_verifier|otp|pin|ticket|jwt)=)[^&#\s"'`]+/gi,
      "$1[redacted]",
    )
    .replace(
      /(\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)(?!Bearer \[redacted\]|Basic \[redacted\]|\[redacted\])([^\s,"'&;}\]]+)/gi,
      "$1[redacted]",
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]")
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "/[redacted]");
}

function sanitizeCliValue(value, depth = 0, seen = new WeakSet()) {
  if (typeof value === "string") return redactCliSecrets(value);
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  if (depth >= 8) return "[truncated]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => sanitizeCliValue(item, depth + 1, seen));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeCliValue(v, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

const SAFE_CLI_ARG_TOKENS = new Set([
  "--help",
  "-h",
  "--version",
  "-v",
  "--json",
  "--no-update",
  "--origin",
  "--start",
  "--wait",
  "--no-browser",
  "--status",
  "--logout",
  "--yes",
  "-y",
  "--force",
  "--all",
  "--quiet",
  "-q",
  "--verbose",
  "on",
  "off",
  "status",
  "list",
  "create",
  "revoke",
  "rotate",
]);

const PARSER_PREFIX_RE =
  /\b(?:Unexpected\s+argument|Unknown\s+(?:option|command|(?:[a-z0-9_-]+\s+)?subcommand)|Invalid\s+(?:number|boolean|value|target\s+version)(?:\s+for\s+--?[A-Za-z0-9_-]+)?|Expected\s+an?\s+integer\s+for\s+--?[A-Za-z0-9_-]+)\s*:?\s*(["'])/gi;

function findParserEchoClosingQuote(text, valueStart, quote, exhaustedBoundaryQuotes) {
  if (exhaustedBoundaryQuotes.has(quote)) {
    return text.indexOf(quote, valueStart);
  }
  let firstQuote = -1;
  for (let i = valueStart; i < text.length; i++) {
    if (text[i] !== quote) continue;
    if (firstQuote === -1) firstQuote = i;
    const after = text.slice(i + 1);
    if (
      after.length === 0 ||
      /^\.(?:\s|$)/.test(after) ||
      /^\s+for\s+["']/.test(after) ||
      /^\r?\n\s+at\s/.test(after)
    ) {
      return i;
    }
  }
  exhaustedBoundaryQuotes.add(quote);
  return firstQuote;
}

function redactCliParserEchoes(text) {
  if (typeof text !== "string" || !text) return "";
  PARSER_PREFIX_RE.lastIndex = 0;
  const exhaustedBoundaryQuotes = new Set();
  let out = "";
  let cursor = 0;
  let match;
  while ((match = PARSER_PREFIX_RE.exec(text)) !== null) {
    const quote = match[1];
    const valueStart = match.index + match[0].length;
    const closeIdx = findParserEchoClosingQuote(text, valueStart, quote, exhaustedBoundaryQuotes);
    if (closeIdx === -1) continue;
    out += text.slice(cursor, valueStart) + "[redacted-arg]" + quote;
    cursor = closeIdx + 1;
    PARSER_PREFIX_RE.lastIndex = cursor;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectRedactParts(raw, safe, target) {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed || safe.has(trimmed)) return;
  target.add(trimmed);
  for (const part of trimmed.split(/[,\s]+/)) {
    const clean = part.trim();
    if (clean && !safe.has(clean)) target.add(clean);
  }
}

export function sanitizeCliError(err, argv = [], knownCommands = [], knownOptions = []) {
  const safe = new Set(SAFE_CLI_ARG_TOKENS);
  if (knownCommands) {
    for (const cmd of knownCommands) {
      if (typeof cmd === "string" && cmd) safe.add(cmd);
    }
  }
  if (knownOptions) {
    for (const opt of knownOptions) {
      if (typeof opt === "string" && opt) safe.add(opt);
    }
  }
  const redactTokens = new Set();
  if (Array.isArray(argv)) {
    for (const raw of argv) {
      if (typeof raw !== "string" || !raw) continue;
      const eqIdx = raw.indexOf("=");
      if (eqIdx > 0) {
        const flagPart = raw.slice(0, eqIdx);
        const valPart = raw.slice(eqIdx + 1);
        collectRedactParts(valPart, safe, redactTokens);
        if (flagPart && !safe.has(flagPart)) redactTokens.add(flagPart);
      } else {
        collectRedactParts(raw, safe, redactTokens);
      }
    }
  }
  const longTokens = [...redactTokens]
    .filter((t) => t.length >= 3)
    .sort((a, b) => b.length - a.length);
  const shortTokens = [...redactTokens]
    .filter((t) => t.length > 0 && t.length < 3)
    .sort((a, b) => b.length - a.length);
  const longArgRe = longTokens.length
    ? new RegExp(longTokens.map(escapeRegExp).join("|"), "g")
    : null;
  const shortArgRe = shortTokens.length
    ? new RegExp(
        `(?<![A-Za-z0-9_-])(?:${shortTokens.map(escapeRegExp).join("|")})(?![A-Za-z0-9_-])`,
        "g",
      )
    : null;
  const scrub = (text) => {
    if (typeof text !== "string" || !text) return "";
    let out = text;
    if (longArgRe) out = out.replace(longArgRe, "[redacted-arg]");
    out = redactCliParserEchoes(out);
    if (shortArgRe) out = out.replace(shortArgRe, "[redacted-arg]");
    return redactCliSecrets(out);
  };
  const rawMessage = err instanceof Error ? err.message : String(err ?? "CLI error");
  const clean = new Error(scrub(rawMessage));
  clean.name = err instanceof Error && err.name ? scrub(err.name) : "Error";
  if (err instanceof Error && typeof err.stack === "string") {
    clean.stack = scrub(err.stack);
  }
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") {
    clean.code = scrub(err.code);
  }
  return clean;
}

function isIdentifiedSdkState(sdkState) {
  if (!sdkState || typeof sdkState !== "object") return false;
  if (sdkState.person_mode === "identified") return true;
  const distinctId = typeof sdkState.distinct_id === "string" ? sdkState.distinct_id : "";
  const anonId = typeof sdkState.anonymous_id === "string" ? sdkState.anonymous_id : "";
  return Boolean(distinctId && distinctId !== anonId);
}

function scrubIdentifiedSdkState(sdkState) {
  const kept = {};
  if (sdkState && typeof sdkState === "object") {
    for (const [k, v] of Object.entries(sdkState)) {
      if (RESET_KEEP_KEYS.has(k)) kept[k] = v;
    }
  }
  return kept;
}

const SILENT_INTERNAL_LOGGER = {
  critical: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  createLogger() {
    return SILENT_INTERNAL_LOGGER;
  },
};

function isTruthyFlag(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function isHttpsOrigin(raw) {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

function unrefDelay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function deploymentKeyFor(cloudOrigin) {
  const clean = String(cloudOrigin ?? "").trim().replace(/\/+$/, "");
  return clean || DEFAULT_DEPLOYMENT_KEY;
}

function projectStateKeyFor(host, projectToken) {
  const cleanHost = String(host ?? DEFAULT_HOST).trim().replace(/\/+$/, "") || DEFAULT_HOST;
  const cleanToken = String(projectToken ?? "").trim();
  return createHash("sha256").update(`${cleanHost}|${cleanToken}`).digest("hex").slice(0, 16);
}

function getProjectSdkState(bucket, projectKey) {
  if (!bucket || typeof bucket !== "object") return {};
  const map = bucket.sdkStates;
  if (map && typeof map === "object") {
    const entry = map[projectKey];
    if (entry && typeof entry === "object") return { ...entry };
  }
  return {};
}

export function getCliAnalyticsStatePath(scheme, env = process.env) {
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  const safe = String(scheme || "disposabl").replace(/[^a-z0-9._-]/gi, "-");
  return join(base, safe, "analytics.json");
}

function readStateFile(path) {
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const STATE_LOCK_WAIT_MS = 1_500;
const STATE_LOCK_STALE_MS = 10_000;
const STATE_LOCK_MIN_RECLAIM_AGE_MS = 50;

function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    if (typeof SharedArrayBuffer === "function" && typeof Atomics?.wait === "function") {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      return;
    }
  } catch {
    /* fall through */
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* bounded fallback */
  }
}

function isPidDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === "ESRCH";
  }
}

function inspectStaleLock(lockPath) {
  try {
    const st = lstatSync(lockPath);
    if (!st.isFile()) return { stale: false, notFile: true, id: null };
    const ageMs = Date.now() - st.mtimeMs;
    const baseId = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`;
    let raw = null;
    try {
      raw = readFileSync(lockPath, "utf8");
    } catch {
      /* unreadable (e.g. root-owned 0600 lock in user-writable dir): fall back to file identity */
    }
    const id = `${baseId}:${raw ?? ""}`;
    if (ageMs >= STATE_LOCK_STALE_MS) return { stale: true, notFile: false, id };
    if (ageMs < STATE_LOCK_MIN_RECLAIM_AGE_MS || raw === null) {
      return { stale: false, notFile: false, id };
    }
    const pid = Number.parseInt((raw.trim().split(":")[0] ?? ""), 10);
    return {
      stale: Number.isInteger(pid) && pid > 0 && isPidDead(pid),
      notFile: false,
      id,
    };
  } catch {
    return { stale: false, notFile: false, id: null };
  }
}

function tryCreateLockFile(path, token) {
  try {
    const fd = openSync(path, "wx", 0o600);
    try {
      writeSync(fd, token);
    } finally {
      closeSync(fd);
    }
    return "acquired";
  } catch (err) {
    return err?.code === "EEXIST" ? "exists" : "fatal";
  }
}

function releaseOwnedLockFile(path, expectedToken) {
  try {
    const st = lstatSync(path);
    if (st.isFile() && readFileSync(path, "utf8") === expectedToken) {
      unlinkSync(path);
    }
  } catch {
    /* ignore */
  }
}

function tryReclaimAndAcquireLock(lockPath, lockToken, observedId) {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = `${lockToken.trim()}:reclaim\n`;
  let reclaimStatus = tryCreateLockFile(reclaimPath, reclaimToken);
  if (reclaimStatus === "fatal") {
    return { acquired: false, fatal: true };
  }
  if (reclaimStatus === "exists") {
    const reclaimInfo = inspectStaleLock(reclaimPath);
    if (reclaimInfo.notFile) {
      return { acquired: false, fatal: true };
    }
    if (!reclaimInfo.stale) {
      return { acquired: false, fatal: false };
    }
    try {
      const freshReclaim = inspectStaleLock(reclaimPath);
      if (freshReclaim.notFile) return { acquired: false, fatal: true };
      if (!freshReclaim.stale || freshReclaim.id !== reclaimInfo.id) {
        return { acquired: false, fatal: false };
      }
      unlinkSync(reclaimPath);
    } catch (err) {
      if (err?.code !== "ENOENT") {
        return { acquired: false, fatal: true };
      }
    }
    reclaimStatus = tryCreateLockFile(reclaimPath, reclaimToken);
    if (reclaimStatus !== "acquired") {
      return { acquired: false, fatal: reclaimStatus === "fatal" };
    }
  }

  try {
    const fresh = inspectStaleLock(lockPath);
    if (fresh.notFile) return { acquired: false, fatal: true };
    if (!fresh.stale) return { acquired: false, fatal: false };
    if (observedId !== null && fresh.id !== observedId) {
      return { acquired: false, fatal: false };
    }
    try {
      unlinkSync(lockPath);
    } catch (err) {
      if (err?.code !== "ENOENT") {
        return { acquired: false, fatal: true };
      }
    }
    const created = tryCreateLockFile(lockPath, lockToken);
    if (created === "acquired") return { acquired: true, fatal: false };
    return { acquired: false, fatal: created === "fatal" };
  } finally {
    releaseOwnedLockFile(reclaimPath, reclaimToken);
  }
}

function withStateLock(statePath, fn, waitMs = STATE_LOCK_WAIT_MS) {
  const lockPath = `${statePath}.lock`;
  try {
    mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  } catch {
    return { locked: false, result: undefined };
  }
  const lockToken = `${process.pid}:${randomBytes(6).toString("hex")}\n`;
  const deadline = Date.now() + waitMs;
  let acquired = false;
  while (true) {
    const status = tryCreateLockFile(lockPath, lockToken);
    if (status === "acquired") {
      acquired = true;
      break;
    }
    if (status === "fatal") {
      return { locked: false, result: undefined };
    }
    const staleInfo = inspectStaleLock(lockPath);
    if (staleInfo.notFile) {
      return { locked: false, result: undefined };
    }
    if (staleInfo.stale) {
      const reclaim = tryReclaimAndAcquireLock(lockPath, lockToken, staleInfo.id);
      if (reclaim.acquired) {
        acquired = true;
        break;
      }
      if (reclaim.fatal) {
        return { locked: false, result: undefined };
      }
    }
    if (Date.now() >= deadline) {
      return { locked: false, result: undefined };
    }
    sleepSync(5);
  }
  try {
    return { locked: true, result: fn() };
  } finally {
    if (acquired) {
      releaseOwnedLockFile(lockPath, lockToken);
    }
  }
}

function writeStateFile(path, state) {
  const tmpPath = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tmpPath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmpPath, path);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function getDeploymentBucket(state, depKey) {
  const deployments =
    state.deployments && typeof state.deployments === "object" ? state.deployments : {};
  const bucket = deployments[depKey];
  return bucket && typeof bucket === "object" ? bucket : {};
}

function mergeDeploymentBucket(statePath, depKey, updater) {
  // Serialize all cross-process reads/writes under a shared lockfile with atomic rename so
  // concurrent CLI invocations can never overwrite a user's `telemetry off` opt-out.
  const { locked, result } = withStateLock(statePath, () => {
    const latest = readStateFile(statePath);
    if (!latest.deployments || typeof latest.deployments !== "object") {
      latest.deployments = {};
    }
    const current = getDeploymentBucket(latest, depKey);
    const next = updater({ ...current }, latest);
    if (next === null) return latest;
    latest.deployments[depKey] = next;
    writeStateFile(statePath, latest);
    return latest;
  });
  return locked ? result : readStateFile(statePath);
}

function isLoopbackUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

function isNonProductionCliEnv(env = process.env, { origin, cloudOrigin, host } = {}) {
  if (isTruthyFlag(env.POSTHOG_DISABLED)) return true;
  if (String(env.NODE_ENV ?? "").trim().toLowerCase() === "development") return true;
  const disposablEnv = String(env.DISPOSABL_ENV ?? "").trim().toLowerCase();
  if (disposablEnv && disposablEnv !== "production") return true;
  if (String(env.CONVEX_PREVIEW_NAME ?? "").trim()) return true;
  const targetIsLoopback = isLoopbackUrl(origin) || isLoopbackUrl(cloudOrigin);
  if (targetIsLoopback && !isLoopbackUrl(host)) return true;
  return false;
}

export function isCliTelemetryOptedOut(
  env = process.env,
  configState = null,
  scheme = null,
  context = {},
) {
  if (isTruthyFlag(env.DO_NOT_TRACK)) return true;
  if (isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED)) return true;
  if (isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED)) return true;
  if (isNonProductionCliEnv(env, context)) return true;
  const state =
    configState ?? (scheme ? readStateFile(getCliAnalyticsStatePath(scheme, env)) : null);
  if (state && state.telemetryDisabled === true) return true;
  return false;
}

export function setCliTelemetryOptOut(scheme, disabled, env = process.env) {
  const statePath = getCliAnalyticsStatePath(scheme, env);
  const nextDisabled = Boolean(disabled);
  const { locked, result } = withStateLock(
    statePath,
    () => {
      const state = readStateFile(statePath);
      state.telemetryDisabled = nextDisabled;
      writeStateFile(statePath, state);
      return state.telemetryDisabled;
    },
    STATE_LOCK_WAIT_MS * 2,
  );
  return {
    statePath,
    telemetryDisabled: locked ? result : Boolean(readStateFile(statePath).telemetryDisabled),
  };
}

export function getCliTelemetryStatus({
  scheme,
  bin,
  projectToken,
  host,
  origin,
  cloudOrigin,
  env = process.env,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const state = readStateFile(statePath);
  const depKey = deploymentKeyFor(cloudOrigin);
  const bucket = getDeploymentBucket(state, depKey);
  const cached =
    bucket.remoteConfig && typeof bucket.remoteConfig === "object"
      ? bucket.remoteConfig
      : !cloudOrigin && state.deployments && typeof state.deployments === "object"
        ? Object.values(state.deployments).find(
            (b) => b && typeof b === "object" && b.remoteConfig?.enabled && b.remoteConfig?.projectToken,
          )?.remoteConfig ?? null
        : null;

  const configuredToken = (
    projectToken ??
    env.POSTHOG_PROJECT_TOKEN ??
    env.ONE_PUBLIC_POSTHOG_KEY ??
    (cached?.enabled && typeof cached.projectToken === "string" ? cached.projectToken : "")
  ).trim();
  const resolvedHost =
    (
      host ??
      env.POSTHOG_HOST ??
      env.ONE_PUBLIC_POSTHOG_HOST ??
      (typeof cached?.host === "string" ? cached.host : "") ??
      DEFAULT_HOST
    )
      .trim()
      .replace(/\/+$/, "") || DEFAULT_HOST;
  const envOptOut =
    isTruthyFlag(env.DO_NOT_TRACK) ||
    isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED) ||
    isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED) ||
    isNonProductionCliEnv(env, { origin, cloudOrigin, host: resolvedHost });
  const fileOptOut = state.telemetryDisabled === true;
  const optedOut = envOptOut || fileOptOut;
  return {
    enabled: Boolean(configuredToken) && !optedOut,
    optedOut,
    optedOutBy: envOptOut ? "environment" : fileOptOut ? "config" : null,
    configured: Boolean(configuredToken),
    host: configuredToken ? resolvedHost : null,
    statePath,
  };
}

export function readSavedSessionUserId(origin, scheme, env = process.env) {
  if (!origin) return null;
  try {
    const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
    const safe = String(scheme || "disposabl").replace(/[^a-z0-9._-]/gi, "-");
    const sessionPath = join(base, safe, `session-${Buffer.from(origin).toString("hex")}.json`);
    if (!existsSync(sessionPath)) return null;
    const parsed = JSON.parse(readFileSync(sessionPath, "utf8"));
    return typeof parsed?.userId === "string" && parsed.userId.trim() ? parsed.userId.trim() : null;
  } catch {
    return null;
  }
}

export async function fetchRemoteAnalyticsConfig(cloudOrigin, fetchImpl = fetch, signal) {
  const clean = String(cloudOrigin ?? "").trim().replace(/\/+$/, "");
  if (!clean) return null;
  try {
    const timeoutSignal = AbortSignal.timeout(REMOTE_CONFIG_TIMEOUT_MS);
    const combinedSignal =
      signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([signal, timeoutSignal])
        : signal ?? timeoutSignal;
    const res = await fetchImpl(`${clean}/api/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "analytics:config", args: {} }),
      signal: combinedSignal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const val = json?.status === "success" ? json.value : json;
    if (!val || typeof val !== "object") return null;
    const enabled =
      Boolean(val.enabled) &&
      typeof val.projectToken === "string" &&
      val.projectToken.trim().length > 0;
    return {
      enabled,
      projectToken: enabled ? val.projectToken.trim() : null,
      host:
        typeof val.host === "string" && val.host.trim()
          ? val.host.trim().replace(/\/+$/, "")
          : DEFAULT_HOST,
      fetchedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

class CliPostHogClient extends PostHogCore {
  constructor(projectToken, host, statePath, depKey, initialSdkState, meta, isOptedOutFn) {
    super(projectToken, {
      host,
      flushAt: 10,
      flushInterval: 10_000,
      fetchRetryCount: 0,
      requestTimeout: 1_500,
      sendFeatureFlagEvent: true,
    });
    // Suppress PostHogCore internal console/stderr warnings (e.g. shutdown drain timeout) on CLI exit.
    this._logger = SILENT_INTERNAL_LOGGER;
    this._statePath = statePath;
    this._depKey = depKey;
    this._projectKey = projectStateKeyFor(host, projectToken);
    this._sdkState = { ...(initialSdkState || {}) };
    this._meta = meta;
    this._isOptedOutFn = isOptedOutFn;
    this._detached = false;
    this._inflightControllers = new Set();
    this._errorBuilder = new ErrorTracking.ErrorPropertiesBuilder(
      [
        new ErrorTracking.ErrorCoercer(),
        new ErrorTracking.ObjectCoercer(),
        new ErrorTracking.StringCoercer(),
        new ErrorTracking.PrimitiveCoercer(),
      ],
      ErrorTracking.createDefaultStackParser(),
    );

    const serviceName = `${meta.bin || "disposabl"}-cli`;
    const serviceVersion = meta.version || "0.0.0";
    const resourceAttributes = {
      "service.name": serviceName,
      "service.version": serviceVersion,
      "os.type": platform(),
      "host.arch": arch(),
      "process.runtime.name": "node",
      "process.runtime.version": process.version,
    };

    // Match @posthog/core PostHogLogs signature: (host, config, logger, getContext, onReady, store, libraryId, isOptedOut)
    const logsConfig = {
      serviceName,
      environment: meta.isCi ? "ci" : "production",
      serviceVersion,
      resourceAttributes,
      maxBufferSize: 50,
      maxQueueSize: 100,
      flushIntervalMs: 5_000,
      maxBatchRecordsPerPost: 50,
      maxLogsPerInterval: 500,
      rateCapWindowMs: 60_000,
      backgroundFlushBudgetMs: 1_000,
      terminationFlushBudgetMs: 800,
      beforeSend: [
        (record) => {
          if (this._detached || this._isOptedOutFn()) return null;
          return {
            ...record,
            body: typeof record.body === "string" ? redactCliSecrets(record.body) : record.body,
            ...(record.attributes ? { attributes: sanitizeCliValue(record.attributes) } : {}),
          };
        },
      ],
    };
    this._logs = new PostHogLogs(
      this,
      logsConfig,
      SILENT_INTERNAL_LOGGER,
      () => ({
        distinctId: this.getDistinctId(),
        sessionId: undefined,
      }),
      (fn) => fn(),
      undefined,
      "disposabl-cli",
      () => this._detached || this._isOptedOutFn(),
    );

    const metricsConfig = resolveMetricsConfig({
      serviceName,
      serviceVersion,
      resourceAttributes,
    });
    this._metrics = new PostHogMetrics(this, metricsConfig, SILENT_INTERNAL_LOGGER);

    const tracesConfig = resolveTracesConfig(
      {
        serviceName,
        serviceVersion,
        beforeSpanSend: [
          (span) => {
            if (this._detached || this._isOptedOutFn()) return null;
            const currentDistinctId = this.getDistinctId?.();
            const sanitizedAttrs = span.attributes
              ? sanitizeCliValue(span.attributes)
              : span.attributes;
            const nextAttrs = currentDistinctId
              ? {
                  ...(sanitizedAttrs && typeof sanitizedAttrs === "object" ? sanitizedAttrs : {}),
                  posthogDistinctId: currentDistinctId,
                }
              : sanitizedAttrs;
            return {
              ...span,
              name:
                typeof span.name === "string"
                  ? redactCliSecrets(redactCliParserEchoes(span.name))
                  : span.name,
              ...(span.status
                ? {
                    status: {
                      ...span.status,
                      ...(typeof span.status.message === "string"
                        ? { message: redactCliSecrets(redactCliParserEchoes(span.status.message)) }
                        : {}),
                    },
                  }
                : {}),
              attributes: nextAttrs,
              events: Array.isArray(span.events)
                ? span.events.map((ev) => ({
                    ...ev,
                    name:
                      typeof ev.name === "string"
                        ? redactCliSecrets(redactCliParserEchoes(ev.name))
                        : ev.name,
                    ...(ev.attributes
                      ? {
                          attributes: sanitizeCliValue(
                            Object.fromEntries(
                              Object.entries(ev.attributes).map(([k, v]) => [
                                k,
                                typeof v === "string" ? redactCliParserEchoes(v) : v,
                              ]),
                            ),
                          ),
                        }
                      : {}),
                  }))
                : span.events,
            };
          },
        ],
      },
      resourceAttributes,
      SILENT_INTERNAL_LOGGER,
    );
    this._traces = new PostHogTraces(
      this,
      tracesConfig,
      SILENT_INTERNAL_LOGGER,
      () => ({
        distinctId: this.getDistinctId(),
        sessionId: undefined,
      }),
      new SyncSpanContextManager(),
    );
  }

  async fetch(url, options) {
    if (this._detached || this._isOptedOutFn()) {
      return {
        status: 204,
        text: async () => "",
        json: async () => ({}),
        headers: { get: () => null },
      };
    }
    const ctrl = new AbortController();
    this._inflightControllers.add(ctrl);
    const timeoutSignal = AbortSignal.timeout(1_500);
    const signals = [ctrl.signal, timeoutSignal];
    if (options.signal) signals.push(options.signal);
    const combinedSignal =
      typeof AbortSignal.any === "function" ? AbortSignal.any(signals) : ctrl.signal;
    const isIngest = /\/(?:batch|capture|i\/v1\/(?:logs|metrics|traces))\/?(?:\?|$)/i.test(url);
    try {
      const res = await fetch(url, {
        method: options.method,
        headers: options.headers,
        body: options.body,
        signal: combinedSignal,
      });
      if (!res.ok && isIngest) {
        // Best-effort CLI telemetry must never pollute stderr via PostHogCore's logFlushError().
        return {
          status: 204,
          text: async () => "",
          json: async () => ({}),
          headers: res.headers,
        };
      }
      return {
        status: res.status,
        text: () => res.text(),
        json: () => res.json(),
        headers: res.headers,
      };
    } catch (err) {
      // Only synthesize a silent 204 for ingest routes or intentional shutdown/detach aborts.
      // Non-ingest routes (like /flags) re-throw so @posthog/core preserves cached flag_details.
      if (isIngest || this._detached || ctrl.signal.aborted) {
        return {
          status: 204,
          text: async () => "",
          json: async () => ({}),
          headers: { get: () => null },
        };
      }
      throw err;
    } finally {
      this._inflightControllers.delete(ctrl);
    }
  }

  getLibraryId() {
    return "disposabl-cli";
  }

  getLibraryVersion() {
    return this._meta.version || "0.0.0";
  }

  getCustomUserAgent() {
    return `${this._meta.bin || "disposabl"}-cli/${this._meta.version || "0.0.0"}`;
  }

  getPersistedProperty(key) {
    return this._sdkState[String(key)];
  }

  setPersistedProperty(key, value) {
    if (this._detached) return;
    if (value === null || value === undefined) {
      delete this._sdkState[String(key)];
    } else {
      this._sdkState[String(key)] = value;
    }
    mergeDeploymentBucket(this._statePath, this._depKey, (bucket) => ({
      ...bucket,
      sdkStates: {
        ...(bucket.sdkStates && typeof bucket.sdkStates === "object" ? bucket.sdkStates : {}),
        [this._projectKey]: { ...this._sdkState },
      },
    }));
  }

  resetIfIdentified() {
    if (this._detached || !isIdentifiedSdkState(this._sdkState)) return false;
    this.reset();
    return true;
  }

  identifyUser(distinctId, properties) {
    if (this._detached || !distinctId) return;
    const currentId = this.getDistinctId?.();
    if (isIdentifiedSdkState(this._sdkState) && currentId && currentId !== distinctId) {
      // Switching directly between two signed-in accounts: reset first so PostHog never aliases them.
      this.reset();
    }
    this.identify(distinctId, properties);
  }

  abortInflight() {
    for (const ctrl of this._inflightControllers) {
      try {
        ctrl.abort();
      } catch {
        /* ignore */
      }
    }
    this._inflightControllers.clear();
    try {
      this.clearFlushTimer?.();
      this.cancelOtlpSends?.();
    } catch {
      /* ignore */
    }
  }

  detach() {
    if (this._detached) return;
    this._detached = true;
    try {
      this._logs?.clearQueue?.();
      this._logs?.reset?.();
    } catch {
      /* ignore */
    }
    try {
      this._metrics?.reset?.();
    } catch {
      /* ignore */
    }
    try {
      this._traces?.reset?.();
    } catch {
      /* ignore */
    }
    this.abortInflight();
  }

  getCommonEventProperties() {
    return {
      ...super.getCommonEventProperties(),
      platform: "cli",
      cli_bin: this._meta.bin,
      cli_version: this._meta.version,
      os_platform: platform(),
      os_arch: arch(),
      os_release: release(),
      node_version: process.version,
      is_ci: Boolean(this._meta.isCi),
      is_tty: Boolean(process.stdout?.isTTY),
    };
  }

  captureCliException(err, extra = {}) {
    const safeExtra = sanitizeCliValue(extra);
    try {
      const built = this._errorBuilder.buildFromUnknown(err, {
        mechanism: { handled: false, type: "cli" },
      });
      this.capture("$exception", { ...sanitizeCliValue(built), ...safeExtra });
    } catch {
      this.capture("$exception", {
        $exception_type: err instanceof Error ? err.name : "Error",
        $exception_message: redactCliSecrets(err instanceof Error ? err.message : String(err)),
        ...(err instanceof Error && err.stack
          ? { $exception_stack_trace_raw: redactCliSecrets(err.stack) }
          : {}),
        ...safeExtra,
      });
    }
  }

  log(level, message, attributes) {
    try {
      this._logs?.captureLog({
        body: redactCliSecrets(typeof message === "string" ? message : String(message ?? "")),
        level,
        ...(attributes ? { attributes: sanitizeCliValue(attributes) } : {}),
      });
    } catch {
      /* ignore */
    }
  }

  count(name, value = 1, attributes) {
    try {
      this._metrics?.count(name, value, attributes ? { attributes } : undefined);
    } catch {
      /* ignore */
    }
  }

  histogram(name, value, attributes) {
    try {
      this._metrics?.histogram(name, value, attributes ? { attributes } : undefined);
    } catch {
      /* ignore */
    }
  }

  startSpan(name, options) {
    try {
      return this._traces?.startSpan(name, options) ?? null;
    } catch {
      return null;
    }
  }

  async flushAll(timeoutMs = 800) {
    if (this._detached || this._isOptedOutFn()) {
      this.detach();
      return;
    }
    try {
      await Promise.race([
        Promise.allSettled([
          this._logs?.flush?.(),
          this._metrics?.flush?.(),
          this._traces?.flush?.(),
          this.shutdown(timeoutMs),
        ]),
        unrefDelay(timeoutMs),
      ]);
    } finally {
      // Abort any still-pending sockets and clear timers immediately so CLI exit never hangs.
      this.detach();
    }
  }
}

export function createCliAnalytics({
  scheme,
  bin,
  version,
  projectToken,
  host,
  origin,
  cloudOrigin,
  skipRemoteDiscovery = false,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const depKey = deploymentKeyFor(cloudOrigin);
  const state = readStateFile(statePath);

  const explicitToken = (
    projectToken ??
    env.POSTHOG_PROJECT_TOKEN ??
    env.ONE_PUBLIC_POSTHOG_KEY ??
    ""
  ).trim();
  const explicitHost = (
    host ??
    env.POSTHOG_HOST ??
    env.ONE_PUBLIC_POSTHOG_HOST ??
    ""
  ).trim();

  const depBucket = getDeploymentBucket(state, depKey);
  const cached =
    depBucket.remoteConfig && typeof depBucket.remoteConfig === "object"
      ? depBucket.remoteConfig
      : null;
  const cachedToken =
    !explicitToken && cached?.enabled && typeof cached.projectToken === "string"
      ? cached.projectToken.trim()
      : "";
  const cachedHost =
    !explicitHost && typeof cached?.host === "string" ? cached.host.trim() : "";

  const initialToken = explicitToken || cachedToken;
  const initialHost =
    (explicitHost || cachedHost || DEFAULT_HOST).replace(/\/+$/, "") || DEFAULT_HOST;
  let activeToken = null;
  let activeHost = null;
  const getEnvContext = (hostOverride = null) => ({
    origin,
    cloudOrigin,
    host: hostOverride || activeHost || initialHost,
  });
  const optedOut = isCliTelemetryOptedOut(env, state, null, getEnvContext(initialHost));

  const isCurrentlyOptedOut = () =>
    optedOut || isCliTelemetryOptedOut(env, readStateFile(statePath), null, getEnvContext());

  activeToken = !optedOut && initialToken ? initialToken : null;
  activeHost = !optedOut && initialToken ? initialHost : null;
  let closed = false;
  let shutdownPromise = null;
  let discoveryController = null;
  let lastIdentify = null;

  let client =
    !optedOut && initialToken
      ? new CliPostHogClient(
          initialToken,
          initialHost,
          statePath,
          depKey,
          getProjectSdkState(depBucket, projectStateKeyFor(initialHost, initialToken)),
          {
            bin,
            version,
            isCi: isTruthyFlag(env.CI),
          },
          isCurrentlyOptedOut,
        )
      : null;

  const pendingOps = [];
  let remoteRefreshPromise = null;

  const shouldRefreshRemote =
    !optedOut &&
    !skipRemoteDiscovery &&
    !explicitToken &&
    Boolean(cloudOrigin) &&
    isHttpsOrigin(cloudOrigin) &&
    (!cached ||
      typeof cached.fetchedAt !== "number" ||
      Date.now() - cached.fetchedAt > REMOTE_CONFIG_TTL_MS);

  if (shouldRefreshRemote) {
    discoveryController = new AbortController();
    remoteRefreshPromise = fetchRemoteAnalyticsConfig(
      cloudOrigin,
      fetchImpl,
      discoveryController.signal,
    )
      .then((remote) => {
        if (closed || !remote) return;
        const latest = mergeDeploymentBucket(statePath, depKey, (bucket) => ({
          ...bucket,
          remoteConfig: remote,
        }));
        if (
          closed ||
          isCliTelemetryOptedOut(env, latest, null, getEnvContext(remote.host)) ||
          !remote.enabled ||
          !remote.projectToken
        ) {
          client?.detach();
          client = null;
          activeToken = null;
          activeHost = null;
          pendingOps.length = 0;
          return;
        }
        const configChanged =
          !client || activeToken !== remote.projectToken || activeHost !== remote.host;
        if (configChanged) {
          const previousClient = client;
          const freshBucket = getDeploymentBucket(latest, depKey);
          activeToken = remote.projectToken;
          activeHost = remote.host;
          client = new CliPostHogClient(
            remote.projectToken,
            remote.host,
            statePath,
            depKey,
            getProjectSdkState(freshBucket, projectStateKeyFor(remote.host, remote.projectToken)),
            {
              bin,
              version,
              isCi: isTruthyFlag(env.CI),
            },
            isCurrentlyOptedOut,
          );
          // Detach the replaced client locally without calling optOut() so we never persist
          // opted_out: true into the shared deployment sdkState bucket on disk.
          previousClient?.detach();
          if (lastIdentify) {
            try {
              client.identifyUser(lastIdentify.distinctId, lastIdentify.properties);
            } catch {
              /* ignore */
            }
          }
          for (const op of pendingOps.splice(0, pendingOps.length)) {
            try {
              op(client);
            } catch {
              /* ignore */
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        remoteRefreshPromise = null;
      });
  }

  const runOrQueue = (fn) => {
    if (optedOut || closed) return;
    if (client) {
      try {
        fn(client);
      } catch {
        /* never break CLI commands */
      }
      return;
    }
    if (remoteRefreshPromise && pendingOps.length < 32) {
      pendingOps.push(fn);
    }
  };

  return {
    get enabled() {
      return !optedOut && (Boolean(client) || Boolean(remoteRefreshPromise));
    },
    get configured() {
      return !optedOut && Boolean(client);
    },
    optedOut,
    capture(event, properties) {
      runOrQueue((c) => c.capture(event, properties));
    },
    captureException(err, properties) {
      runOrQueue((c) => {
        const safeErr = sanitizeCliError(err);
        c.captureCliException(safeErr, properties);
        c.log("error", redactCliSecrets(safeErr.message), {
          cli_command: String(properties?.cli_command ?? "unknown"),
        });
      });
    },
    identify(distinctId, properties) {
      if (!distinctId) return;
      const token = { distinctId, properties };
      lastIdentify = token;
      runOrQueue((c) => {
        if (lastIdentify === token) c.identifyUser(distinctId, properties);
      });
    },
    resetIdentity() {
      lastIdentify = null;
      if (optedOut || closed) return;
      if (client) {
        try {
          client.resetIfIdentified();
        } catch {
          /* ignore */
        }
      }
      const latest = readStateFile(statePath);
      if (isCliTelemetryOptedOut(env, latest, null, getEnvContext())) return;
      const bucket = getDeploymentBucket(latest, depKey);
      const hasLegacyIdentified = isIdentifiedSdkState(bucket.sdkState);
      const hasScopedIdentified =
        bucket.sdkStates &&
        typeof bucket.sdkStates === "object" &&
        Object.values(bucket.sdkStates).some((s) => isIdentifiedSdkState(s));
      if (hasLegacyIdentified || hasScopedIdentified) {
        mergeDeploymentBucket(statePath, depKey, (curr) => {
          const next = { ...curr };
          if (isIdentifiedSdkState(curr.sdkState)) {
            next.sdkState = scrubIdentifiedSdkState(curr.sdkState);
          }
          if (curr.sdkStates && typeof curr.sdkStates === "object") {
            const nextStates = { ...curr.sdkStates };
            for (const [pk, s] of Object.entries(curr.sdkStates)) {
              if (isIdentifiedSdkState(s)) {
                nextStates[pk] = scrubIdentifiedSdkState(s);
              }
            }
            next.sdkStates = nextStates;
          }
          return next;
        });
      }
    },
    log(level, message, attributes) {
      runOrQueue((c) => c.log(level, message, attributes));
    },
    count(name, value = 1, attributes) {
      runOrQueue((c) => c.count(name, value, attributes));
    },
    histogram(name, value, attributes) {
      runOrQueue((c) => c.histogram(name, value, attributes));
    },
    startSpan(name, options) {
      if (optedOut || !client) return null;
      return client.startSpan(name, options);
    },
    getFeatureFlag(key) {
      try {
        return client?.getFeatureFlag(key);
      } catch {
        return undefined;
      }
    },
    isFeatureEnabled(key) {
      try {
        return client?.isFeatureEnabled(key);
      } catch {
        return undefined;
      }
    },
    async reloadFeatureFlags() {
      if (optedOut) return;
      if (remoteRefreshPromise) await remoteRefreshPromise;
      try {
        await client?.reloadFeatureFlagsAsync();
      } catch {
        /* ignore */
      }
    },
    shutdown(timeoutMs = 800) {
      if (optedOut) return Promise.resolve();
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        const deadline = Date.now() + timeoutMs;
        if (remoteRefreshPromise) {
          const remainingBudget = deadline - Date.now();
          // When cold-starting without a cached client, give discovery most of the shutdown budget
          // (reserving 250 ms to flush queued events) so short commands populate the cache cleanly.
          const discoveryWait = client
            ? Math.max(50, Math.min(200, remainingBudget))
            : Math.max(50, remainingBudget - 250);
          await Promise.race([remoteRefreshPromise, unrefDelay(discoveryWait)]);
        }
        closed = true;
        discoveryController?.abort();
        pendingOps.length = 0;
        if (!client) return;
        const remaining = Math.max(50, deadline - Date.now());
        try {
          await client.flushAll(remaining);
        } catch {
          /* ignore */
        }
      })();
      return shutdownPromise;
    },
  };
}

export async function runTelemetryCommand({
  bin,
  scheme,
  tail,
  showHelp,
  output = (v) => console.log(JSON.stringify(v, null, 2)),
  env = process.env,
  projectToken,
  host,
  origin,
  cloudOrigin,
}) {
  if (showHelp) {
    return console.log(
      [
        `Usage: ${bin} telemetry [status|on|off]`,
        "",
        "Manage anonymous CLI usage analytics and crash reports.",
        "You can also disable telemetry anytime via DO_NOT_TRACK=1 or DISPOSABL_TELEMETRY_DISABLED=1.",
        "",
        "Subcommands:",
        "  status                 Show current CLI telemetry status (default)",
        "  on                     Enable anonymous CLI analytics and crash reports",
        "  off                    Disable anonymous CLI analytics and crash reports",
      ].join("\n"),
    );
  }
  const sub = tail[0] ?? "status";
  if (tail.length > 1) throw new Error(`Unexpected argument "${tail[1]}".`);
  const resolvedScheme = scheme || bin || "disposabl";
  if (sub === "status") {
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, origin, cloudOrigin, env }),
    );
  }
  if (sub === "off" || sub === "disable") {
    setCliTelemetryOptOut(resolvedScheme, true, env);
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, origin, cloudOrigin, env }),
    );
  }
  if (sub === "on" || sub === "enable") {
    setCliTelemetryOptOut(resolvedScheme, false, env);
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, origin, cloudOrigin, env }),
    );
  }
  throw new Error(`Unknown telemetry subcommand "${sub}". Choose status, on or off.`);
}
