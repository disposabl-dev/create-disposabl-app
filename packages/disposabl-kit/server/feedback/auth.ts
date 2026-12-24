import { signJwt } from "convex/server";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import { deploymentUrl } from "../lib/deployment";
import { enc, toBase64 } from "./format";

export const FEEDBACK_JWT_TTL_SECONDS = 300;
const JWKS_CACHE_TTL_MS = 5 * 60_000;
const JWKS_CACHE_MAX = 64;

const jwksCache = new Map<string, { jwks: JSONWebKeySet; expiresAt: number }>();

const b64u = (bytes: Uint8Array) =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(input)));
  return b64u(digest);
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export function extractBearerToken(header: string | null): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

// Only root deployment origins are accepted; component sub-issuers like
// `<cloudUrl>/components/<name>` cannot impersonate the app deployment.
export function normalizeIssuerOrigin(issuer: string): string | null {
  try {
    const url = deploymentUrl(issuer.trim());
    if (url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function readUnverifiedFeedbackIssuer(token: string): string | null {
  try {
    const claims = decodeJwt(token);
    return typeof claims.iss === "string" ? normalizeIssuerOrigin(claims.iss) : null;
  } catch {
    return null;
  }
}

export function requestAudience(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

export type SignFeedbackTokenFn = (args: {
  audience: string;
  reportId: string;
  bodyHash: string;
}) => Promise<string>;

export async function signFeedbackToken(opts: {
  audience: string;
  reportId: string;
  body: string;
  signTokenFn?: SignFeedbackTokenFn;
}): Promise<string> {
  const bodyHash = await sha256Base64Url(opts.body);
  if (opts.signTokenFn) {
    return opts.signTokenFn({ audience: opts.audience, reportId: opts.reportId, bodyHash });
  }
  return signJwt({
    claims: {
      aud: opts.audience,
      reportId: opts.reportId,
      bodyHash,
    },
    expiresInSeconds: FEEDBACK_JWT_TTL_SECONDS,
  });
}

async function fetchIssuerJwks(
  issuer: string,
  fetchImpl: typeof fetch,
  forceRefresh = false,
): Promise<JSONWebKeySet> {
  const origin = normalizeIssuerOrigin(issuer);
  if (!origin) throw new Error("Invalid feedback JWT issuer.");
  const now = Date.now();
  const cached = !forceRefresh ? jwksCache.get(origin) : undefined;
  if (cached && cached.expiresAt > now) return cached.jwks;

  const res = await fetchImpl(new URL("/.well-known/jwks.json", origin), {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`JWKS fetch failed (HTTP ${res.status}).`);
  const jwks = (await res.json().catch(() => null)) as JSONWebKeySet | null;
  if (!jwks || !Array.isArray(jwks.keys)) throw new Error("Invalid JWKS response.");
  if (jwksCache.size >= JWKS_CACHE_MAX) {
    const oldest = jwksCache.keys().next().value;
    if (oldest !== undefined) jwksCache.delete(oldest);
  }
  jwksCache.set(origin, { jwks, expiresAt: now + JWKS_CACHE_TTL_MS });
  return jwks;
}

export type VerifyFeedbackJwtOptions = {
  issuer: string;
  expectedAudiences: readonly string[];
  rawBody: string;
  jwks?: JSONWebKeySet;
  fetchImpl?: typeof fetch;
};

export async function verifyFeedbackJwt(
  token: string,
  opts: VerifyFeedbackJwtOptions,
): Promise<{ issuer: string; reportId: string; jti?: string }> {
  const expectedIssuer = normalizeIssuerOrigin(opts.issuer);
  if (!expectedIssuer || !opts.expectedAudiences.length) {
    throw new Error("Invalid feedback JWT verification config.");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const verifyWith = async (jwks: JSONWebKeySet) =>
    jwtVerify(token, createLocalJWKSet(jwks), {
      algorithms: ["ES256"],
      issuer: expectedIssuer,
      audience: [...opts.expectedAudiences],
      clockTolerance: 30,
    });

  let verified;
  if (opts.jwks) {
    verified = await verifyWith(opts.jwks);
  } else {
    try {
      verified = await verifyWith(await fetchIssuerJwks(expectedIssuer, fetchImpl));
    } catch (err) {
      if ((err as { code?: string })?.code !== "ERR_JWKS_NO_MATCHING_KEY") throw err;
      verified = await verifyWith(await fetchIssuerJwks(expectedIssuer, fetchImpl, true));
    }
  }

  const { payload } = verified;
  if (typeof payload.reportId !== "string" || !payload.reportId) {
    throw new Error("Missing feedback reportId claim.");
  }
  if (typeof payload.bodyHash !== "string") {
    throw new Error("Missing feedback bodyHash claim.");
  }
  const expectedHash = await sha256Base64Url(opts.rawBody);
  if (!constantTimeEqual(payload.bodyHash, expectedHash)) {
    throw new Error("Feedback body hash mismatch.");
  }
  return {
    issuer: expectedIssuer,
    reportId: payload.reportId,
    ...(typeof payload.jti === "string" ? { jti: payload.jti } : {}),
  };
}
