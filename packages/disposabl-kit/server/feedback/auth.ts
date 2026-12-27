import { signJwt } from "convex/server";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import { boundedCache } from "../lib/cache";
import { requireRootOrigin } from "../lib/deployment";
import { constantTimeEqual, sha256Base64Url } from "../lib/encoding";

export { sha256Base64Url };
export const FEEDBACK_JWT_TTL_SECONDS = 300;
const jwksCache = boundedCache<string, JSONWebKeySet>(64, 5 * 60_000);

export const extractBearerToken = (header: string | null): string | null =>
  header?.startsWith("Bearer ") ? header.slice(7).trim() || null : null;

// Only root deployment origins are accepted; component sub-issuers cannot impersonate the app deployment.
export function normalizeIssuerOrigin(issuer: string): string | null {
  try {
    return requireRootOrigin(issuer).origin;
  } catch {
    return null;
  }
}

export function readUnverifiedFeedbackIssuer(token: string): string | null {
  try {
    const { iss } = decodeJwt(token);
    return typeof iss === "string" ? normalizeIssuerOrigin(iss) : null;
  } catch {
    return null;
  }
}

export function requestAudience(url: string): string {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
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
  return opts.signTokenFn
    ? opts.signTokenFn({ audience: opts.audience, reportId: opts.reportId, bodyHash })
    : signJwt({
        claims: { aud: opts.audience, reportId: opts.reportId, bodyHash },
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
  const cached = !forceRefresh ? jwksCache.get(origin) : undefined;
  if (cached) return cached;
  const res = await fetchImpl(new URL("/.well-known/jwks.json", origin), {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`JWKS fetch failed (HTTP ${res.status}).`);
  const jwks = (await res.json().catch(() => null)) as JSONWebKeySet | null;
  if (!jwks || !Array.isArray(jwks.keys)) throw new Error("Invalid JWKS response.");
  return jwksCache.set(origin, jwks);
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
  if (!expectedIssuer || !opts.expectedAudiences.length)
    throw new Error("Invalid feedback JWT verification config.");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const verifyWith = (jwks: JSONWebKeySet) =>
    jwtVerify(token, createLocalJWKSet(jwks), {
      algorithms: ["ES256"],
      issuer: expectedIssuer,
      audience: [...opts.expectedAudiences],
      clockTolerance: 30,
    });

  let verified;
  if (opts.jwks) verified = await verifyWith(opts.jwks);
  else {
    try {
      verified = await verifyWith(await fetchIssuerJwks(expectedIssuer, fetchImpl));
    } catch (err) {
      if ((err as { code?: string })?.code !== "ERR_JWKS_NO_MATCHING_KEY") throw err;
      verified = await verifyWith(await fetchIssuerJwks(expectedIssuer, fetchImpl, true));
    }
  }
  const { payload } = verified;
  if (typeof payload.reportId !== "string" || !payload.reportId)
    throw new Error("Missing feedback reportId claim.");
  if (typeof payload.bodyHash !== "string") throw new Error("Missing feedback bodyHash claim.");
  if (!constantTimeEqual(payload.bodyHash, await sha256Base64Url(opts.rawBody)))
    throw new Error("Feedback body hash mismatch.");
  return {
    issuer: expectedIssuer,
    reportId: payload.reportId,
    ...(typeof payload.jti === "string" ? { jti: payload.jti } : {}),
  };
}
