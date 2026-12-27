import { importPKCS8, SignJWT } from "jose";
import { normalizePem } from "./encoding";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export type SignPkcs8JwtOptions = {
  privateKey: string;
  alg: "RS256" | "ES256";
  kid?: string;
  typ?: string;
  iss: string;
  aud?: string;
  iat?: number;
  exp?: string | number;
  claims?: Record<string, unknown>;
};

export async function signPkcs8Jwt(opts: SignPkcs8JwtOptions): Promise<string> {
  const jwt = new SignJWT(opts.claims ?? {})
    .setProtectedHeader({
      alg: opts.alg,
      ...(opts.kid ? { kid: opts.kid } : {}),
      ...(opts.typ ? { typ: opts.typ } : {}),
    })
    .setIssuer(opts.iss)
    .setIssuedAt(opts.iat);
  if (opts.aud !== undefined) jwt.setAudience(opts.aud);
  if (opts.exp !== undefined) jwt.setExpirationTime(opts.exp);
  return jwt.sign(await importPKCS8(normalizePem(opts.privateKey), opts.alg));
}

export async function googleOAuthToken(
  creds: { client_email: string; private_key: string },
  scope: string,
  timeoutMs = 10_000,
): Promise<string> {
  const assertion = await signPkcs8Jwt({
    privateKey: creds.private_key,
    alg: "RS256",
    iss: creds.client_email,
    aud: GOOGLE_TOKEN_URL,
    exp: "10m",
    claims: { scope },
  });
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) throw new Error(`Google OAuth token failed (${res.status})`);
  const data = (await res.json()) as { access_token?: unknown };
  if (typeof data?.access_token !== "string" || !data.access_token)
    throw new Error("Google OAuth token missing access_token");
  return data.access_token;
}
