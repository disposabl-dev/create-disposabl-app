import { getAuthUserId } from "@convex-dev/auth/server";
import {
  sha256Base64Url,
  signFeedbackToken,
} from "@disposabl/kit/server/feedback";
import { notificationDelivery } from "@disposabl/kit/server/notifications/machine";
import {
  validateContent,
  validateEndpoint,
} from "@disposabl/kit/server/notifications/message";
import {
  content,
  deliveryReceiptSource,
  endpoint,
  notificationReceiptPath,
  platformKind,
  result,
  relayUrl,
  type DeliveryReceiptSource,
  type PlatformKind,
} from "@disposabl/kit/server/notifications/schema";
import { v, ConvexError } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction, type QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery, mutation, query } from "./functions";
import { features } from "./features";

const installation = v.string();
const notificationId = v.id("notifications");
const delivery = { id: v.id("notificationDeliveries"), attempt: v.number() };
const platformsFilter = v.optional(v.array(platformKind));
const RECEIPT_GRACE_MS = 7 * 86400 * 1000;

function randomReceiptToken() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sanitizeActionId(actionId?: string) {
  if (!actionId) return undefined;
  const trimmed = actionId.trim();
  return trimmed ? trimmed.slice(0, 64) : undefined;
}

async function identity(ctx: QueryCtx, secret: string) {
  if (!features.notificationsEnabled || !/^[\w-]{32,128}$/.test(secret))
    throw new ConvexError("Notifications unavailable.");
  const key = await sha256Base64Url(secret);
  const user = await getAuthUserId(ctx);
  return {
    owner: user ?? "guest:" + key,
    installation: key,
    session: user ? (await ctx.auth.getUserIdentity())?.subject : undefined,
  };
}

export const register = mutation({
  args: { installation, endpoint, refreshOnly: v.optional(v.boolean()) },
  returns: v.id("notificationDevices"),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    validateEndpoint(args.endpoint);
    const e = args.endpoint;
    const fingerprint = await sha256Base64Url(
      e.platform === "web" ? e.endpoint : e.platform + ":" + e.token,
    );
    const record = { ...who, endpoint: e, fingerprint, updatedAt: Date.now() };
    const previous = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    // A token refresh that finishes after opt-out or account switch must never
    // recreate a subscription or transfer it to a new owner.
    if (
      args.refreshOnly &&
      (previous?.owner !== who.owner || previous.session !== who.session)
    )
      throw new ConvexError(
        "Subscription changed. Enable notifications again.",
      );
    const duplicate = await ctx.db
      .query("notificationDevices")
      .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
      .unique();
    if (duplicate && duplicate._id !== previous?._id)
      await ctx.db.delete("notificationDevices", duplicate._id);
    if (previous && previous.owner === who.owner) {
      await ctx.db.replace("notificationDevices", previous._id, record);
      return previous._id;
    }
    if (previous) await ctx.db.delete("notificationDevices", previous._id);
    const devices = await ctx.db
      .query("notificationDevices")
      .withIndex("by_owner", (q) => q.eq("owner", who.owner))
      .order("desc")
      .take(32);
    if (devices.length === 32)
      await ctx.db.delete("notificationDevices", devices[31]._id);
    return ctx.db.insert("notificationDevices", record);
  },
});

export const unregister = mutation({
  args: { installation },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    const row = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    if (row) await ctx.db.delete("notificationDevices", row._id);
    return null;
  },
});

export const preference = mutation({
  args: { installation, category: v.string(), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { installation, category, enabled }) => {
    const { owner } = await identity(ctx, installation);
    if (!category || category.length > 100)
      throw new ConvexError("Invalid category.");
    const row = await preferenceFor(ctx, owner, category);
    if (row)
      await ctx.db.patch("notificationPreferences", row._id, { enabled });
    else
      await ctx.db.insert("notificationPreferences", {
        owner,
        category,
        enabled,
      });
    return null;
  },
});
const preferenceFor = (ctx: QueryCtx, owner: string, category: string) =>
  ctx.db
    .query("notificationPreferences")
    .withIndex("by_category", (q) =>
      q.eq("owner", owner).eq("category", category),
    )
    .unique();

// Invoke from an authorized domain mutation. Never expose arbitrary recipients to clients.
export const send = internalMutation({
  args: {
    to: v.union(
      v.object({ userId: v.id("users") }),
      v.object({ deviceId: v.id("notificationDevices") }),
    ),
    dedupeKey: v.string(),
    content,
    sendAt: v.optional(v.number()),
    ttlSeconds: v.optional(v.number()),
    platforms: platformsFilter,
  },
  returns: notificationId,
  handler: async (
    ctx,
    {
      to,
      dedupeKey,
      content,
      sendAt = Date.now(),
      ttlSeconds = 86400,
      platforms,
    },
  ) => {
    if (!features.notificationsEnabled)
      throw new ConvexError("Enable notifications in disposabl.json.");
    validateContent(content);
    if (
      !dedupeKey.trim() ||
      dedupeKey.length > 200 ||
      !Number.isSafeInteger(sendAt) ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > 2419200 ||
      !Number.isSafeInteger(sendAt + ttlSeconds * 1000)
    )
      throw new ConvexError("Invalid notification key, schedule or TTL.");
    const target =
      "deviceId" in to
        ? await ctx.db.get("notificationDevices", to.deviceId)
        : null;
    const owner = "userId" in to ? to.userId : target?.owner;
    if (!owner || ("userId" in to && !(await ctx.db.get("users", to.userId))))
      throw new ConvexError("Unknown notification recipient.");
    const prior = await ctx.db
      .query("notifications")
      .withIndex("by_key", (q) =>
        q.eq("owner", owner).eq("dedupeKey", dedupeKey),
      )
      .unique();
    if (prior) return prior._id;
    const devices = target
      ? [target]
      : await ctx.db
          .query("notificationDevices")
          .withIndex("by_owner", (q) => q.eq("owner", owner))
          .order("desc")
          .take(32);
    const id = await ctx.db.insert("notifications", {
      owner,
      dedupeKey,
      content,
      sendAt,
      expiresAt: sendAt + ttlSeconds * 1000,
      cancelled: false,
      visible: sendAt <= Date.now(),
    });
    if (sendAt > Date.now())
      await ctx.scheduler.runAt(sendAt, internal.notifications.publish, {
        notificationId: id,
      });
    for (const device of devices) {
      if (!platforms || platforms.includes(device.endpoint.platform)) {
        await notificationDelivery.create(
          ctx,
          {
            deviceId: device._id,
            notificationId: id,
            platform: device.endpoint.platform,
          },
          { type: "QUEUE", dueAt: sendAt },
        );
      }
    }
    return id;
  },
});

export const publish = internalMutation({
  args: { notificationId },
  returns: v.null(),
  handler: async (ctx, { notificationId }) => {
    const n = await ctx.db.get("notifications", notificationId);
    if (n && !n.cancelled)
      await ctx.db.patch("notifications", notificationId, { visible: true });
    return null;
  },
});

export const cancel = internalMutation({
  args: { notificationId },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("notifications", args.notificationId, {
      cancelled: true,
    });
    return null;
  },
});

export const inbox = query({
  args: { installation },
  returns: v.array(
    v.object({
      id: notificationId,
      content,
      sendAt: v.number(),
      readAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const { owner } = await identity(ctx, args.installation);
    return (
      await ctx.db
        .query("notifications")
        .withIndex("by_inbox", (q) =>
          q.eq("owner", owner).eq("cancelled", false).eq("visible", true),
        )
        .order("desc")
        .take(50)
    ).map(({ _id: id, content, sendAt, readAt }) => ({
      id,
      content,
      sendAt,
      readAt,
    }));
  },
});

async function findReceiptForCaller(
  ctx: QueryCtx,
  owner: string,
  installationHash: string,
  notifId: Id<"notifications">,
  rawDeliveryId?: string,
) {
  if (rawDeliveryId) {
    const normalized = ctx.db.normalizeId(
      "notificationDeliveries",
      rawDeliveryId,
    );
    if (normalized) {
      const byDelivery = await ctx.db
        .query("notificationReceipts")
        .withIndex("by_delivery", (q) => q.eq("deliveryId", normalized))
        .unique();
      if (
        byDelivery &&
        byDelivery.notificationId === notifId &&
        byDelivery.owner === owner
      )
        return byDelivery;
    }
  }
  const device = await ctx.db
    .query("notificationDevices")
    .withIndex("by_installation", (q) => q.eq("installation", installationHash))
    .unique();
  if (!device || device.owner !== owner) return null;
  return ctx.db
    .query("notificationReceipts")
    .withIndex("by_notification_device", (q) =>
      q.eq("notificationId", notifId).eq("deviceId", device._id),
    )
    .unique();
}

export const confirmDelivery = mutation({
  args: {
    installation,
    notificationId,
    deliveryId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { owner, installation: installationHash } = await identity(
      ctx,
      args.installation,
    );
    const row = await ctx.db.get("notifications", args.notificationId);
    if (row?.owner !== owner) return null;
    const receipt = await findReceiptForCaller(
      ctx,
      owner,
      installationHash,
      row._id,
      args.deliveryId,
    );
    if (receipt && !receipt.deliveredAt) {
      await ctx.db.patch("notificationReceipts", receipt._id, {
        deliveredAt: Date.now(),
        deliveredVia: "foreground",
      });
    }
    return null;
  },
});

export const markRead = mutation({
  args: {
    installation,
    notificationId,
    deliveryId: v.optional(v.string()),
    actionId: v.optional(v.string()),
    opened: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { owner, installation: installationHash } = await identity(
      ctx,
      args.installation,
    );
    const row = await ctx.db.get("notifications", args.notificationId);
    const now = Date.now();
    if (row?.owner === owner && !row.readAt && row.sendAt <= now)
      await ctx.db.patch("notifications", row._id, { readAt: now });
    if (
      row?.owner === owner &&
      (args.opened ||
        args.deliveryId !== undefined ||
        args.actionId !== undefined)
    ) {
      const receipt = await findReceiptForCaller(
        ctx,
        owner,
        installationHash,
        row._id,
        args.deliveryId,
      );
      if (receipt) {
        const actionId = sanitizeActionId(args.actionId);
        const patch: {
          openedAt?: number;
          deliveredAt?: number;
          deliveredVia?: DeliveryReceiptSource;
          actionId?: string;
        } = {};
        if (!receipt.openedAt) patch.openedAt = now;
        if (!receipt.deliveredAt) {
          patch.deliveredAt = now;
          patch.deliveredVia = "open";
        }
        if (actionId && !receipt.actionId) patch.actionId = actionId;
        if (Object.keys(patch).length)
          await ctx.db.patch("notificationReceipts", receipt._id, patch);
      }
    }
    return null;
  },
});

export const recordReceipt = internalMutation({
  args: {
    deliveryId: v.string(),
    receiptToken: v.string(),
    source: v.union(v.literal("web_push"), v.literal("ios_extension")),
  },
  returns: v.boolean(),
  handler: async (ctx, { deliveryId, receiptToken, source }) => {
    if (!features.notificationsEnabled) return false;
    const normalized = ctx.db.normalizeId("notificationDeliveries", deliveryId);
    if (!normalized) return false;
    const receipt = await ctx.db
      .query("notificationReceipts")
      .withIndex("by_delivery", (q) => q.eq("deliveryId", normalized))
      .unique();
    if (!receipt) return false;
    const hash = await sha256Base64Url(receiptToken);
    if (!receipt.tokenHashes.includes(hash)) return false;
    const notification = await ctx.db.get(
      "notifications",
      receipt.notificationId,
    );
    const now = Date.now();
    if (!notification || now > notification.expiresAt + RECEIPT_GRACE_MS)
      return false;
    if (!receipt.deliveredAt) {
      await ctx.db.patch("notificationReceipts", receipt._id, {
        deliveredAt: now,
        deliveredVia: source,
      });
    }
    return true;
  },
});

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const len = request.headers.get("content-length");
  if (len !== null && (!/^\d+$/.test(len.trim()) || Number(len) > maxBytes))
    return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export const receipt = httpAction(async (ctx, request): Promise<Response> => {
  if (!features.notificationsEnabled)
    return new Response(null, { status: 404 });
  const raw = await readBoundedText(request, 1024);
  if (raw === null) return new Response(null, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!parsed || typeof parsed !== "object")
    return new Response(null, { status: 400 });
  const { deliveryId, receiptToken, source } = parsed as {
    deliveryId?: unknown;
    receiptToken?: unknown;
    source?: unknown;
  };
  if (
    typeof deliveryId !== "string" ||
    !deliveryId ||
    deliveryId.length > 64 ||
    typeof receiptToken !== "string" ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(receiptToken) ||
    (source !== "web_push" && source !== "ios_extension")
  )
    return new Response(null, { status: 400 });
  const accepted = await ctx.runMutation(internal.notifications.recordReceipt, {
    deliveryId,
    receiptToken,
    source,
  });
  return new Response(null, {
    status: accepted ? 204 : 401,
    headers: { "Cache-Control": "no-store" },
  });
});

export const prepare = internalMutation({
  args: delivery,
  returns: v.union(
    v.null(),
    v.object({ code: v.string() }),
    v.object({
      endpoint,
      fingerprint: v.string(),
      content,
      notificationId,
      expiresAt: v.number(),
      receiptToken: v.string(),
    }),
  ),
  handler: async (ctx, { id, attempt }) => {
    const row = await ctx.db.get("notificationDeliveries", id);
    if (row?.state.kind !== "sending" || row.state.attempt !== attempt)
      return null;
    const n = await ctx.db.get("notifications", row.notificationId);
    const d = await ctx.db.get("notificationDevices", row.deviceId);
    if (!features.notificationsEnabled || !n || n.cancelled)
      return { code: "cancelled" };
    if (n.expiresAt <= Date.now()) return { code: "ttl_expired" };
    if (
      !d ||
      d.owner !== n.owner ||
      (d.session &&
        (
          await ctx.runQuery(components.auth.public.getSession, {
            sessionId: d.session,
          })
        )?.userId !== d.owner)
    )
      return { code: "signed_out" };
    if (
      (await preferenceFor(ctx, n.owner, n.content.category ?? "default"))
        ?.enabled === false
    )
      return { code: "opted_out" };
    const receiptToken = randomReceiptToken();
    const tokenHash = await sha256Base64Url(receiptToken);
    const existingReceipt = await ctx.db
      .query("notificationReceipts")
      .withIndex("by_delivery", (q) => q.eq("deliveryId", row._id))
      .unique();
    if (existingReceipt) {
      const nextHashes = existingReceipt.tokenHashes.includes(tokenHash)
        ? existingReceipt.tokenHashes
        : [...existingReceipt.tokenHashes.slice(-5), tokenHash];
      await ctx.db.patch("notificationReceipts", existingReceipt._id, {
        tokenHashes: nextHashes,
      });
    } else {
      await ctx.db.insert("notificationReceipts", {
        notificationId: n._id,
        deliveryId: row._id,
        deviceId: d._id,
        owner: n.owner,
        platform: row.platform,
        tokenHashes: [tokenHash],
      });
    }
    return {
      endpoint: d.endpoint,
      fingerprint: d.fingerprint,
      content: n.content,
      notificationId: n._id,
      expiresAt: n.expiresAt,
      receiptToken,
    };
  },
});

export const finish = internalMutation({
  args: { ...delivery, result, fingerprint: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { id, attempt, result, fingerprint }) => {
    const row = await ctx.db.get("notificationDeliveries", id);
    if (row?.state.kind !== "sending" || row.state.attempt !== attempt)
      return null;
    if (result.status === "expired") {
      const device = await ctx.db.get("notificationDevices", row.deviceId);
      if (device && device.fingerprint === fingerprint)
        await ctx.db.delete("notificationDevices", device._id);
    }
    await notificationDelivery.send(ctx, id, {
      type: "RESULT",
      attempt,
      result,
    });
    return null;
  },
});

export const sign = internalMutation({
  args: { reportId: v.string(), body: v.string() },
  returns: v.string(),
  handler: (_, args) => signFeedbackToken({ ...args, audience: relayUrl }),
});

const keys = { publicKey: v.string(), privateKey: v.string() };
export const ensureKeys = internalMutation({
  args: keys,
  returns: v.string(),
  handler: async (ctx, pair) => {
    const current = await ctx.db.query("notificationKeys").unique();
    if (current) return current.publicKey;
    await ctx.db.insert("notificationKeys", pair);
    return pair.publicKey;
  },
});
export const webKeys = internalQuery({
  args: {},
  returns: v.union(v.null(), v.object(keys)),
  handler: async (ctx) => {
    const pair = await ctx.db.query("notificationKeys").unique();
    return pair
      ? { publicKey: pair.publicKey, privateKey: pair.privateKey }
      : null;
  },
});

export const purge = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }): Promise<null> => {
    const devices = await ctx.db
      .query("notificationDevices")
      .withIndex("by_owner", (q) => q.eq("owner", userId))
      .take(100);
    const prefs = await ctx.db
      .query("notificationPreferences")
      .withIndex("by_category", (q) => q.eq("owner", userId))
      .take(100);
    for (const d of devices) await ctx.db.delete("notificationDevices", d._id);
    for (const p of prefs)
      await ctx.db.delete("notificationPreferences", p._id);
    const receipts = await ctx.db
      .query("notificationReceipts")
      .withIndex("by_owner", (q) => q.eq("owner", userId))
      .take(100);
    for (const r of receipts)
      await ctx.db.delete("notificationReceipts", r._id);
    const batch = await ctx.db
      .query("notifications")
      .withIndex("by_key", (q) => q.eq("owner", userId))
      .take(10);
    for (const n of batch) {
      for (const rec of await ctx.db
        .query("notificationReceipts")
        .withIndex("by_notification_device", (q) =>
          q.eq("notificationId", n._id),
        )
        .collect())
        await ctx.db.delete("notificationReceipts", rec._id);
      for (const row of await ctx.db
        .query("notificationDeliveries")
        .withIndex("by_notification", (q) => q.eq("notificationId", n._id))
        .collect())
        await notificationDelivery.purge(ctx, row._id, { force: true });
      await ctx.db.delete("notifications", n._id);
    }
    if (
      batch.length === 10 ||
      prefs.length === 100 ||
      devices.length === 100 ||
      receipts.length === 100
    )
      await ctx.scheduler.runAfter(0, internal.notifications.purge, { userId });
    return null;
  },
});

const deliveryView = v.object({
  deliveryId: v.id("notificationDeliveries"),
  deviceId: v.id("notificationDevices"),
  platform: platformKind,
  state: v.union(
    v.literal("queued"),
    v.literal("sending"),
    v.literal("accepted"),
    v.literal("failed"),
  ),
  attempt: v.number(),
  code: v.string(),
  dueAt: v.optional(v.number()),
  acceptedAt: v.optional(v.number()),
  failedAt: v.optional(v.number()),
  providerId: v.optional(v.string()),
  deliveredAt: v.optional(v.number()),
  deliveredVia: v.optional(deliveryReceiptSource),
  openedAt: v.optional(v.number()),
  actionId: v.optional(v.string()),
});

const statusCounts = v.object({
  total: v.number(),
  queued: v.number(),
  sending: v.number(),
  accepted: v.number(),
  failed: v.number(),
  delivered: v.number(),
  opened: v.number(),
});

const notificationStatusSummary = v.union(
  v.literal("cancelled"),
  v.literal("scheduled"),
  v.literal("sending"),
  v.literal("delivered"),
  v.literal("accepted"),
  v.literal("partially_failed"),
  v.literal("failed"),
  v.literal("no_devices"),
);

export const status = internalQuery({
  args: { notificationId },
  returns: v.union(
    v.null(),
    v.object({
      notificationId,
      owner: v.string(),
      dedupeKey: v.string(),
      category: v.string(),
      status: notificationStatusSummary,
      sendAt: v.number(),
      expiresAt: v.number(),
      cancelled: v.boolean(),
      readAt: v.optional(v.number()),
      firstAcceptedAt: v.optional(v.number()),
      firstDeliveredAt: v.optional(v.number()),
      firstOpenedAt: v.optional(v.number()),
      counts: statusCounts,
      deliveries: v.array(deliveryView),
    }),
  ),
  handler: async (ctx, args) => {
    const n = await ctx.db.get("notifications", args.notificationId);
    if (!n) return null;
    const [deliveries, receipts] = await Promise.all([
      ctx.db
        .query("notificationDeliveries")
        .withIndex("by_notification", (q) => q.eq("notificationId", n._id))
        .collect(),
      ctx.db
        .query("notificationReceipts")
        .withIndex("by_notification_device", (q) =>
          q.eq("notificationId", n._id),
        )
        .collect(),
    ]);
    const receiptByDelivery = new Map(receipts.map((r) => [r.deliveryId, r]));
    const counts = {
      total: deliveries.length,
      queued: 0,
      sending: 0,
      accepted: 0,
      failed: 0,
      delivered: 0,
      opened: 0,
    };
    let firstAcceptedAt: number | undefined;
    let firstDeliveredAt: number | undefined;
    let firstOpenedAt: number | undefined;
    const minTime = (prev: number | undefined, next: number | undefined) =>
      next === undefined ? prev : prev === undefined ? next : Math.min(prev, next);

    const items = deliveries.map((d) => {
      const r = receiptByDelivery.get(d._id);
      const s = d.state;
      counts[s.kind]++;
      if (r?.deliveredAt !== undefined) {
        counts.delivered++;
        firstDeliveredAt = minTime(firstDeliveredAt, r.deliveredAt);
      }
      if (r?.openedAt !== undefined) {
        counts.opened++;
        firstOpenedAt = minTime(firstOpenedAt, r.openedAt);
      }
      if (s.kind === "accepted") firstAcceptedAt = minTime(firstAcceptedAt, s.at);
      return {
        deliveryId: d._id,
        deviceId: d.deviceId,
        platform: d.platform,
        state: s.kind,
        attempt: s.attempt,
        code: "code" in s ? s.code : "sending",
        ...(s.kind === "queued" ? { dueAt: s.dueAt } : {}),
        ...(s.kind === "accepted"
          ? {
              acceptedAt: s.at,
              ...(s.providerId ? { providerId: s.providerId } : {}),
            }
          : {}),
        ...(s.kind === "failed" ? { failedAt: s.at } : {}),
        ...(r?.deliveredAt !== undefined ? { deliveredAt: r.deliveredAt } : {}),
        ...(r?.deliveredVia !== undefined
          ? { deliveredVia: r.deliveredVia }
          : {}),
        ...(r?.openedAt !== undefined ? { openedAt: r.openedAt } : {}),
        ...(r?.actionId !== undefined ? { actionId: r.actionId } : {}),
      };
    });

    const summary = n.cancelled
      ? ("cancelled" as const)
      : counts.total === 0
        ? ("no_devices" as const)
        : counts.sending > 0
          ? ("sending" as const)
          : counts.queued > 0
            ? counts.accepted === 0 && counts.failed === 0
              ? ("scheduled" as const)
              : ("sending" as const)
            : counts.failed === 0
              ? counts.delivered > 0
                ? ("delivered" as const)
                : ("accepted" as const)
              : counts.accepted > 0
                ? ("partially_failed" as const)
                : ("failed" as const);

    return {
      notificationId: n._id,
      owner: n.owner,
      dedupeKey: n.dedupeKey,
      category: n.content.category ?? "default",
      status: summary,
      sendAt: n.sendAt,
      expiresAt: n.expiresAt,
      cancelled: n.cancelled,
      ...(n.readAt !== undefined ? { readAt: n.readAt } : {}),
      ...(firstAcceptedAt !== undefined ? { firstAcceptedAt } : {}),
      ...(firstDeliveredAt !== undefined ? { firstDeliveredAt } : {}),
      ...(firstOpenedAt !== undefined ? { firstOpenedAt } : {}),
      counts,
      deliveries: items,
    };
  },
});

const platformBreakdown = v.object({
  total: v.number(),
  accepted: v.number(),
  failed: v.number(),
  delivered: v.number(),
  opened: v.number(),
});

// Bounded analytics rollup over recent notifications (pure DB query; pass explicit since/until bounds).
export const insights = internalQuery({
  args: {
    since: v.optional(v.number()),
    until: v.optional(v.number()),
    category: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    sampledNotifications: v.number(),
    truncated: v.boolean(),
    notifications: v.object({
      total: v.number(),
      cancelled: v.number(),
      read: v.number(),
    }),
    deliveries: statusCounts,
    byPlatform: v.object({
      ios: platformBreakdown,
      android: platformBreakdown,
      web: platformBreakdown,
    }),
    deliverySources: v.object({
      web_push: v.number(),
      ios_extension: v.number(),
      foreground: v.number(),
      open: v.number(),
    }),
    failureCodes: v.array(v.object({ code: v.string(), count: v.number() })),
    latencyMs: v.object({
      acceptedAvg: v.optional(v.number()),
      deliveredAvg: v.optional(v.number()),
      openedAvg: v.optional(v.number()),
    }),
  }),
  handler: async (ctx, { since, until, category, limit }) => {
    const capped = Math.min(Math.max(1, Math.floor(limit ?? 50)), 100);
    const scanned = await ctx.db
      .query("notifications")
      .withIndex("by_creation_time", (q) => {
        const lower = since !== undefined ? q.gte("_creationTime", since) : q;
        return until !== undefined ? lower.lte("_creationTime", until) : lower;
      })
      .order("desc")
      .take(capped + 1);
    const truncated = scanned.length > capped;
    const rows = scanned.slice(0, capped);
    const matched =
      category !== undefined
        ? rows.filter((n) => (n.content.category ?? "default") === category)
        : rows;

    const notifications = {
      total: matched.length,
      cancelled: 0,
      read: 0,
    };
    const deliveries = {
      total: 0,
      queued: 0,
      sending: 0,
      accepted: 0,
      failed: 0,
      delivered: 0,
      opened: 0,
    };
    const byPlatform: Record<
      PlatformKind,
      { total: number; accepted: number; failed: number; delivered: number; opened: number }
    > = {
      ios: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
      android: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
      web: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
    };
    const deliverySources: Record<DeliveryReceiptSource, number> = {
      web_push: 0,
      ios_extension: 0,
      foreground: 0,
      open: 0,
    };
    const failureCounts = new Map<string, number>();
    let acceptedSum = 0;
    let acceptedSamples = 0;
    let deliveredSum = 0;
    let deliveredSamples = 0;
    let openedSum = 0;
    let openedSamples = 0;

    for (const n of matched) {
      if (n.cancelled) notifications.cancelled++;
      if (n.readAt !== undefined) notifications.read++;
      const [nDeliveries, nReceipts] = await Promise.all([
        ctx.db
          .query("notificationDeliveries")
          .withIndex("by_notification", (q) => q.eq("notificationId", n._id))
          .collect(),
        ctx.db
          .query("notificationReceipts")
          .withIndex("by_notification_device", (q) =>
            q.eq("notificationId", n._id),
          )
          .collect(),
      ]);
      const byDelivery = new Map(nReceipts.map((r) => [r.deliveryId, r]));
      for (const d of nDeliveries) {
        const p = byPlatform[d.platform];
        const r = byDelivery.get(d._id);
        deliveries.total++;
        p.total++;
        deliveries[d.state.kind]++;
        if (d.state.kind === "accepted") {
          p.accepted++;
          if (d.state.at >= n.sendAt) {
            acceptedSum += d.state.at - n.sendAt;
            acceptedSamples++;
          }
        } else if (d.state.kind === "failed") {
          p.failed++;
          failureCounts.set(
            d.state.code,
            (failureCounts.get(d.state.code) ?? 0) + 1,
          );
        }
        if (r?.deliveredAt !== undefined) {
          deliveries.delivered++;
          p.delivered++;
          if (r.deliveredVia) deliverySources[r.deliveredVia]++;
          // Exclude open-inferred fallbacks (deliveredVia === "open") from delivery latency
          // so human time-to-open never distorts device delivery speed.
          if (
            r.deliveredVia !== "open" &&
            d.state.kind === "accepted" &&
            r.deliveredAt >= d.state.at
          ) {
            deliveredSum += r.deliveredAt - d.state.at;
            deliveredSamples++;
          }
        }
        if (r?.openedAt !== undefined) {
          deliveries.opened++;
          p.opened++;
          const base =
            r.deliveredVia !== "open" && r.deliveredAt !== undefined
              ? r.deliveredAt
              : d.state.kind === "accepted"
                ? d.state.at
                : undefined;
          if (base !== undefined && r.openedAt >= base) {
            openedSum += r.openedAt - base;
            openedSamples++;
          }
        }
      }
    }

    const failureCodes = [...failureCounts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

    return {
      sampledNotifications: matched.length,
      truncated,
      notifications,
      deliveries,
      byPlatform,
      deliverySources,
      failureCodes,
      latencyMs: {
        ...(acceptedSamples
          ? { acceptedAvg: Math.round(acceptedSum / acceptedSamples) }
          : {}),
        ...(deliveredSamples
          ? { deliveredAvg: Math.round(deliveredSum / deliveredSamples) }
          : {}),
        ...(openedSamples
          ? { openedAvg: Math.round(openedSum / openedSamples) }
          : {}),
      },
    };
  },
});

export const notificationReceiptRoute = notificationReceiptPath;

export const registered = query({
  args: { installation },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    const d = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    return d?.owner === who.owner && d.session === who.session;
  },
});

// A bounded server-side fan-out. A larger audience can be paged by the caller
// with the same dedupe key, including when resuming an interrupted campaign.
export const sendMany = internalMutation({
  args: {
    users: v.array(v.id("users")),
    dedupeKey: v.string(),
    content,
    sendAt: v.optional(v.number()),
    ttlSeconds: v.optional(v.number()),
    platforms: platformsFilter,
  },
  returns: v.array(notificationId),
  handler: async (ctx, { users, ...args }): Promise<Id<"notifications">[]> => {
    const recipients = new Set(users);
    if (!recipients.size || recipients.size > 20)
      throw new ConvexError("Send to 1–20 users per batch.");
    const ids = [];
    for (const userId of recipients)
      ids.push(
        await ctx.runMutation(internal.notifications.send, {
          ...args,
          to: { userId },
        }),
      );
    return ids;
  },
});
