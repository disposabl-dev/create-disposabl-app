import { connect } from "node:http2";
import {
  classify,
  payload,
  validateContent,
  validateEndpoint,
  validateReceipt,
} from "./message";
import type { PushRequest, Result } from "./schema";

export type Credential =
  | { platform: "ios"; bundleId: string; jwt: string }
  | {
      platform: "android";
      projectId: string;
      packageName: string;
      accessToken: string;
    };

export async function sendNative(
  req: PushRequest,
  auth: Credential,
): Promise<Result> {
  const { endpoint: e, content: c, expiresAt, notificationId } = req;
  validateEndpoint(e);
  validateContent(c);
  validateReceipt(req.receiptToken, req.receiptUrl);
  const ttl = Math.ceil((expiresAt - Date.now()) / 1000);
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 2419200)
    return { status: "failed", code: "invalid_ttl" };
  const body = payload(
    notificationId,
    c,
    e,
    ttl,
    auth.platform === "android" ? auth.packageName : undefined,
    {
      deliveryId: req.deliveryId,
      receiptToken: req.receiptToken,
      receiptUrl: req.receiptUrl,
    },
  );
  if (Buffer.byteLength(body) > 4096)
    return { status: "failed", code: "payload_too_large" };
  if (e.platform === "android" && auth.platform === "android") {
    const res = await fetch(
      "https://fcm.googleapis.com/v1/projects/" +
        encodeURIComponent(auth.projectId) +
        "/messages:send",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + auth.accessToken,
          "Content-Type": "application/json",
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    const data = (await res.json().catch(() => null)) as {
      name?: string;
      error?: { details?: { errorCode?: string }[]; status?: string };
    } | null;
    if (res.ok)
      return data?.name
        ? { status: "accepted", code: "fcm", providerId: data.name }
        : { status: "retry", code: "invalid_fcm_response" };
    return classify(
      res.status,
      data?.error?.details?.find((d) => d.errorCode)?.errorCode ??
        data?.error?.status ??
        "fcm_" + res.status,
      res.headers.get("retry-after"),
    );
  }
  if (e.platform !== "ios" || auth.platform !== "ios")
    return { status: "failed", code: "provider_mismatch" };
  const client = connect(
    e.environment === "sandbox"
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com",
  );
  try {
    return await new Promise<Result>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      client.on("error", (err) => done(() => reject(err)));
      client.setTimeout(15000, () =>
        done(() => reject(new Error("APNs timeout"))),
      );
      const stream = client.request({
        ":method": "POST",
        ":path": "/3/device/" + e.token,
        authorization: "bearer " + auth.jwt,
        "apns-topic": auth.bundleId,
        "apns-push-type": "alert",
        "apns-priority": c.priority === "normal" ? "5" : "10",
        "apns-expiration": String(Math.floor(expiresAt / 1000)),
        "apns-collapse-id": c.collapseId ?? req.deliveryId,
      });
      let status = 0,
        response = "",
        providerId = "",
        retryAfter = "";
      stream.on("error", (err) => done(() => reject(err)));
      stream.on("close", () =>
        done(() => reject(new Error("APNs stream closed"))),
      );
      stream.on("response", (h) => {
        status = Number(h[":status"]);
        providerId = String(h["apns-id"] ?? "");
        retryAfter = String(h["retry-after"] ?? "");
      });
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        response += chunk;
      });
      stream.on("end", () => {
        if (status === 200)
          return done(() =>
            resolve({ status: "accepted", code: "apns", providerId }),
          );
        let reason = "apns_" + status;
        try {
          reason = JSON.parse(response).reason ?? reason;
        } catch {
          /* empty response */
        }
        done(() => resolve(classify(status || 503, reason, retryAfter)));
      });
      stream.end(body);
    });
  } finally {
    client.destroy();
  }
}
