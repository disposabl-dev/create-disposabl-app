import { ConvexError } from "convex/values";
import {
  notificationReceiptPath,
  type Content,
  type Endpoint,
  type Result,
} from "./schema";

export type ReceiptContext = {
  deliveryId: string;
  receiptToken?: string;
  receiptUrl?: string;
};

export function validateReceipt(receiptToken?: string, receiptUrl?: string) {
  if (receiptToken !== undefined && !/^[A-Za-z0-9_-]{16,64}$/.test(receiptToken))
    throw new ConvexError("Invalid receipt token.");
  if (receiptUrl !== undefined) {
    const url = parseUrl(receiptUrl, "Invalid receipt URL.");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== notificationReceiptPath
    )
      throw new ConvexError("Invalid receipt URL.");
  }
}

function parseUrl(raw: string, message: string) {
  try {
    return new URL(raw);
  } catch {
    throw new ConvexError(message);
  }
}

export function validateEndpoint(e: Endpoint) {
  if (e.platform === "web") {
    const url = parseUrl(e.endpoint, "Unsupported Web Push subscription.");
    // Never let a registration turn the delivery worker into an arbitrary HTTP client.
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      !/^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/.test(
        url.hostname,
      ) ||
      e.endpoint.length > 2048 ||
      !/^[\w-]{22}$/.test(e.keys.auth) ||
      !/^[\w-]{87}$/.test(e.keys.p256dh)
    )
      throw new ConvexError("Unsupported Web Push subscription.");
  } else if (
    !(
      e.platform === "ios" ? /^[a-fA-F0-9]{64,256}$/ : /^[\w:-]{16,2048}$/
    ).test(e.token)
  ) {
    throw new ConvexError("Invalid push token.");
  }
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
export function validateContent(c: Content) {
  if (!c.title.trim() || !c.body.trim() || bytes(JSON.stringify(c)) > 3500)
    throw new ConvexError("Provide a title and body within 3500 UTF-8 bytes.");
  for (const path of [c.url, ...(c.web?.actions ?? []).map((a) => a.url)]) {
    if (
      path !== undefined &&
      (!/^\/(?!\/)/.test(path) ||
        /%2f|%5c/i.test(path) ||
        path.includes("\\") ||
        Array.from(path).some((c) => c.charCodeAt(0) < 32))
    )
      throw new ConvexError("Use an app-relative route starting with /.");
  }
  for (const asset of [c.image, c.web?.icon, c.web?.badge]) {
    if (asset !== undefined) {
      const url = parseUrl(asset, "Media requires a public HTTPS URL.");
      if (url.protocol !== "https:" || url.username || url.password)
        throw new ConvexError("Media requires a public HTTPS URL.");
    }
  }
  if (
    (c.web?.actions?.length ?? 0) > 2 ||
    (c.collapseId !== undefined && !/^[\w.-]{1,64}$/.test(c.collapseId)) ||
    (c.badge !== undefined &&
      (!Number.isSafeInteger(c.badge) || c.badge < 0)) ||
    (c.ios?.relevance !== undefined &&
      !(c.ios.relevance >= 0 && c.ios.relevance <= 1)) ||
    (c.android?.color && !/^#[a-f0-9]{6}$/i.test(c.android.color))
  )
    throw new ConvexError("Invalid notification options.");
}
export function payload(
  id: string,
  c: Content,
  e: Endpoint,
  ttl: number,
  packageName?: string,
  receipt?: ReceiptContext,
) {
  const { title, body, image, url, sound, badge, group, category, data } = c;
  const tag = c.collapseId ?? id;
  const deliveryId = receipt?.deliveryId;
  const custom = { notificationId: id, deliveryId, url, image, data };
  if (e.platform === "ios") {
    const hasReceipt = Boolean(receipt?.receiptToken && receipt?.receiptUrl);
    return JSON.stringify({
      aps: {
        alert: { title, subtitle: c.subtitle, body },
        sound,
        badge,
        category,
        "thread-id": group,
        "mutable-content": image || hasReceipt ? 1 : undefined,
        "interruption-level": c.ios?.interruption,
        "relevance-score": c.ios?.relevance,
      },
      ...custom,
      ...(hasReceipt
        ? { receiptToken: receipt!.receiptToken, receiptUrl: receipt!.receiptUrl }
        : {}),
    });
  }
  if (e.platform === "android")
    return JSON.stringify({
      message: {
        token: e.token,
        notification: { title, body, image },
        data: {
          notificationId: id,
          deliveryId,
          url,
          image,
          data: data && JSON.stringify(data),
          title,
          body,
          channelId: c.android?.channel,
        },
        android: {
          priority: c.priority === "high" ? "HIGH" : "NORMAL",
          ttl: ttl + "s",
          restricted_package_name: packageName,
          collapse_key: c.collapseId,
          notification: {
            tag,
            sound,
            channel_id: c.android?.channel ?? "default",
            color: c.android?.color,
            icon: c.android?.icon,
            notification_count: badge,
            sticky: c.android?.sticky,
          },
        },
      },
    });
  return JSON.stringify({
    title,
    body,
    tag,
    ...custom,
    ...(receipt?.receiptToken ? { receiptToken: receipt.receiptToken } : {}),
    ...c.web,
  });
}

export function classify(
  status: number,
  code: string,
  retryAfter?: string | null,
): Result {
  if (status >= 200 && status < 300) return { status: "accepted", code };
  if (["Unregistered", "UNREGISTERED", "web_gone"].includes(code))
    return { status: "expired", code };
  if (
    status === 429 ||
    status >= 500 ||
    status === 408 ||
    code === "ExpiredProviderToken"
  ) {
    const delay =
      retryAfter &&
      (/^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now());
    return {
      status: "retry",
      code,
      retryAfterMs: Math.max(
        status === 429 ? 60000 : 0,
        delay && Number.isFinite(delay) ? delay : 0,
      ),
    };
  }
  return { status: "failed", code };
}
