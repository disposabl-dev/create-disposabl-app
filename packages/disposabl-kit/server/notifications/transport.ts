import { importPKCS8, SignJWT } from "jose";
import { generateVAPIDKeys, sendNotification } from "web-push";
import type { Infer } from "convex/values";
import {
  classify,
  payload,
  validateEndpoint,
  validateReceipt,
} from "./message";
import { sendNative } from "./native";
import {
  relayUrl,
  type pushEnv,
  type PushRequest,
  type Result,
} from "./schema";

export { generateVAPIDKeys };

type Env = { [K in keyof typeof pushEnv]?: Infer<(typeof pushEnv)[K]> };

const normalizePem = (raw: string) =>
  raw.includes("\\n") ? raw.replaceAll("\\n", "\n") : raw;

async function googleToken(service: {
  client_email: string;
  private_key: string;
}) {
  const url = "https://oauth2.googleapis.com/token";
  const assertion = await new SignJWT({
    scope: "https://www.googleapis.com/auth/firebase.messaging",
  })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(service.client_email)
    .setAudience(url)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(await importPKCS8(normalizePem(service.private_key), "RS256"));
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) throw new Error("FCM credentials rejected");
  return ((await response.json()) as { access_token: string }).access_token;
}

export async function deliver(
  req: PushRequest,
  env: Env,
  options: {
    bundleId: string;
    packageName: string;
    origin: string;
    webKeys: () => Promise<{ publicKey: string; privateKey: string } | null>;
    sign: (body: string) => Promise<string>;
  },
): Promise<Result> {
  const { endpoint: e, content: c } = req;
  validateEndpoint(e);
  validateReceipt(req.receiptToken, req.receiptUrl);
  if (e.platform === "web") {
    const keys = await options.webKeys();
    if (!keys) return { status: "failed", code: "missing_vapid" };
    const TTL = Math.ceil((req.expiresAt - Date.now()) / 1000);
    if (TTL < 1) return { status: "failed", code: "ttl_expired" };
    try {
      const body = payload(req.notificationId, c, e, TTL, undefined, {
        deliveryId: req.deliveryId,
        receiptToken: req.receiptToken,
      });
      if (Buffer.byteLength(body) > 3900)
        return { status: "failed", code: "payload_too_large" };
      const response = await sendNotification(e, body, {
        TTL,
        urgency: c.priority ?? "normal",
        timeout: 15000,
        vapidDetails: { subject: options.origin, ...keys },
      });
      return classify(response.statusCode, "web");
    } catch (error) {
      const { statusCode, headers } = error as {
        statusCode?: number;
        headers?: Record<string, string>;
      };
      return classify(
        statusCode ?? 503,
        statusCode === 410 || statusCode === 404
          ? "web_gone"
          : "web_" + (statusCode ?? "network"),
        headers?.["retry-after"],
      );
    }
  }
  if (
    e.platform === "ios" &&
    (env.PUSH_APNS_KEY_ID ||
      env.PUSH_APNS_TEAM_ID ||
      env.PUSH_APNS_PRIVATE_KEY ||
      env.PUSH_APNS_ENVIRONMENT)
  ) {
    if (
      !env.PUSH_APNS_PRIVATE_KEY ||
      !env.PUSH_APNS_TEAM_ID ||
      !env.PUSH_APNS_KEY_ID ||
      env.PUSH_APNS_ENVIRONMENT !== e.environment
    )
      return {
        status: "failed",
        code: "check_apns_credentials_and_environment",
      };
    let jwt: string;
    try {
      jwt = await new SignJWT({})
        .setProtectedHeader({ alg: "ES256", kid: env.PUSH_APNS_KEY_ID })
        .setIssuer(env.PUSH_APNS_TEAM_ID)
        .setIssuedAt()
        .sign(
          await importPKCS8(normalizePem(env.PUSH_APNS_PRIVATE_KEY), "ES256"),
        );
    } catch {
      return { status: "failed", code: "invalid_apns_credentials" };
    }
    return sendNative(req, {
      platform: "ios",
      bundleId: options.bundleId,
      jwt,
    });
  }
  if (e.platform === "android" && env.PUSH_FCM_SERVICE_ACCOUNT) {
    let account: {
      project_id?: string;
      client_email?: string;
      private_key?: string;
    };
    try {
      account = JSON.parse(env.PUSH_FCM_SERVICE_ACCOUNT);
    } catch {
      return { status: "failed", code: "invalid_fcm_credentials" };
    }
    if (!account.project_id || !account.client_email || !account.private_key)
      return { status: "failed", code: "invalid_fcm_credentials" };
    return sendNative(req, {
      platform: "android",
      projectId: account.project_id,
      packageName: options.packageName,
      accessToken: await googleToken({
        client_email: account.client_email,
        private_key: account.private_key,
      }),
    });
  }
  const body = JSON.stringify(req);
  const token = await options.sign(body);
  const res = await fetch(relayUrl, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(35000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok)
    return classify(
      res.status,
      "relay_" + res.status,
      res.headers.get("retry-after"),
    );
  const result = (await res.json()) as Result;
  if (
    !["accepted", "retry", "failed", "expired"].includes(result.status) ||
    typeof result.code !== "string"
  )
    throw new Error("Invalid delivery result");
  return result;
}
